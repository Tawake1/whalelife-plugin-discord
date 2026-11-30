import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import OpusScript from 'opusscript';
import { createAudioResource,StreamType } from '@discordjs/voice';
import { recordSpeech,playbackPcm } from '../call-media.mjs';
import { connectRoom } from '../call-driver.mjs';
import { makeClient } from '../index.ts';
import { GatewayIntentBits } from 'discord.js';

test('Discord Opus → WAV，包括可听信号、取消以及过短输入',async()=>{
  const codec = new OpusScript(48000,2,OpusScript.Application.VOIP);
  const frame = Buffer.alloc(960*4);
  for(let i=0;i<960;i++){
    const tone = Math.round(15000*Math.sin(i*Math.PI/48));
    frame.writeInt16LE(tone,i*4);frame.writeInt16LE(tone,i*4+2);
  }
  let packets;
  try { packets=Array.from({length:15},()=>codec.encode(frame,960)); }
  finally { codec.delete(); }
  const signal=new AbortController().signal;
  const wav=await recordSpeech(Readable.from(packets),signal);
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.readUInt32LE(40),15*320*2);
  assert.ok(wav.subarray(44).some(x=>x!==0));
  assert.equal(await recordSpeech(Readable.from(packets.slice(0,1)),signal),undefined);
  await assert.rejects(recordSpeech(Readable.from(packets),AbortSignal.abort()),{name:'AbortError'});
});

test('TTS MP3 → Discord 播放器产生 Opus 帧',async()=>{
  const mp3=Buffer.from('SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYxLjcuMTAzAAAAAAAAAAAAAAD/8yjEAAAAA0gAAAAATEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVX/8yjEOwAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/8yjEdgAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/8yjEsQAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/8yjExAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVU=','base64');
  const resource=createAudioResource(Readable.from(playbackPcm(mp3,new AbortController().signal),{objectMode:false}),{inputType:StreamType.Raw});
  await once(resource.playStream,'readable');
  let frames=0;
  for await(const packet of resource.playStream){ assert.ok(packet.length); frames++; }
  assert.ok(frames>1);
});

test('启用通话才订阅语音状态，实际 SDK 发出加入和离开信令',async()=>{
  for(const [room,enabled] of [['',false],['123',true]]){
    const client=makeClient({callChannel:room});
    assert.equal(client.options.intents.has(GatewayIntentBits.GuildVoiceStates),enabled);
    await client.destroy();
  }
  const packets=[],abort=new AbortController();
  const guild={id:'100000000000000001',voiceAdapterCreator:()=>({
    sendPayload:packet=>{packets.push(packet);return true;},destroy(){}
  })};
  const room={id:'100000000000000002',guild};
  const driver=connectRoom(room,'voice-test',abort.signal,()=>{});
  assert.equal(packets[0].d.channel_id,room.id);
  assert.equal(packets[0].d.self_deaf,false);
  const ready=driver.ready();
  abort.abort();
  await assert.rejects(ready);
  assert.equal(packets.at(-1).d.channel_id,null);
});
