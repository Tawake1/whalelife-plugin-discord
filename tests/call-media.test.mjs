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

// 120 ms synthetic stereo tone, 440 Hz left (0.75), 660 Hz right (0.30), 24 kHz.
const mp3=Buffer.from('SUQzBAAAAAAAIlRTU0UAAAAOAAADTGF2ZjYxLjcuMTAzAAAAAAAAAAAAAAD/82RkAAkYM1Qfp4wACGA+0HlJAAILtkloBpmmW8nZOydoWvC2ALYC2BDBVg5w1YuZCzLOhDEMUCsePAQB8HwfD+CAYy4P8EHTnBN+Xd0+7p93T/KAMH8mCDsBh/hgOW78Cc5znPaQAmCYJisnbKAmfTxOfD9QIOy4f4IbuXfl1S8wBBN1PumJtB8BsKHZ9ob/82REEAe0dVQAzagAD4i2oAGbiAABTg+g5MxFAEBObfbPeANAEgFfxBA3A3EP+PRVIh8Pv/NNITga/EoSBpv5U6DTSlhv//LrLA/Afv6YMTm5KwUKjeEUGhx1oeBGhcyIKg3RG2wEMRJiHDnECMf8ukyZF4vfKgqIj31gqIj38FVgTjQ+YAABoGAJMAwAUwT/82REDwdwLSgA7wAAD3hyOAHeSAHw2jDMJWMGIP0wtRTD8Jk2NKAUcwywzjBpBiMHEDQwBAGTACADCACU5mXQNZ///6BnSmUFt4YB4ChgTgzGEGAwYQQZ5i5HinMIYYfwKAhlfl0GO0LaYmxJZgCh/mDoBGYBwAKdysUPQCPAqomsIXDMIMMynOBiMCzBTTH/82REEAc4LRYAa/wSDyh6LADX+GQgRu0wWoAxMFNEkTpHtOUxgcJ7OdNIz+YzHw0MQh0wkDjBIHLbp0P3Y7f///J3UVjBATHFzHrDKTTAJwIgwFQEXMDnDRjFcIW4y6sROMC+A7zMYsOkas0ClzOIYAw5DgMrC805Uq5VaAw8GgAZfIwBQAoMBYAtDA8AIgz/82REFAgYLSgAr4AADph2QAFeMAAY4F2MDQBnjC2QlcyYlNWMNGD/jCtAUgwJoBmBgCiYCqAUmAJgB6cbP1N2v3///+vNOgWwMAsAktuAgDjBaCCMGIIoxOBGDSp+cNi4oYw2AQjAjA6MLYNwwLwejAHAXLXlo4ejEOAkKvZMO0BROHmCBMHbAgfXVIaRP8H/82REEwewiWoAyhwADjDSxAGZgADA0If4ljc8af+YYTPP//IGAMP/wQAYfOf5QBh8EAH/+HwQAZ8EC///vOF///wpPu/yxD6UggFi42cKhhYAnT8aiobeTZv/k4XEC//6aZoGPwfAgY/g+BAwf/y4EOA+U//n0Xoq0BAAEGGGGGEAYAAAwcLwMhIGlg26f8X/82RkFwhIeWsbypwBD1jyseuUUACaLJ8IgdA+/CEBoDRV/g+B8OjUa/+PDYko1N/EQVDTPyzzpb/wlaq3/9VqswAAABIAAIPAz02lgYgyOcvlET14lAFgK34xBtC9Iv8RQtEI9Hv/oPiZR6b+Ih4a/lnnSzf+q1UJf/loSLVMQU1FMy4xMDBVVVVVVVVVVVU=','base64');

test('通话音量按比例调节双声道，默认保持原音量和时长',async()=>{
  const decode = async volume => {
    const chunks = await Array.fromAsync(playbackPcm(mp3,new AbortController().signal,volume));
    return Buffer.concat(chunks);
  };
  const original = await decode();
  assert.deepEqual(await decode(100),original);
  assert.ok(original.some(byte=>byte !== 0));
  for (const volume of [10,65,200]) {
    const adjusted = await decode(volume);
    assert.equal(adjusted.length,original.length);
    if (volume === 200) {
      const samples = new Int16Array(adjusted.buffer,adjusted.byteOffset,adjusted.length/2);
      assert.ok(samples.includes(-32768) && samples.includes(32767));
    }
    for(let i=0;i<original.length;i+=2) {
      const expected = Math.max(-32768,Math.min(32767,original.readInt16LE(i)*volume/100));
      assert.ok(Math.abs(adjusted.readInt16LE(i)-expected) <= 1);
    }
  }
});

test('TTS MP3 → Discord 播放器产生 Opus 帧',async()=>{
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

test('本地人声检测经过 Opus 编解码后跳过敲击、静音和稳定风噪，保留短句原音',async()=>{
  const {containsSpeech}=await import('../voice-activity.mjs');
  const controller=new AbortController();
  let seed=5;
  function random(){ seed=seed*16807%2147483647; return seed/2147483647*2-1; }
  async function encode(count,sample){
    const packets=[],codec=new OpusScript(16000,1,OpusScript.Application.VOIP);
    try{
      for(let frame=0;frame<count;frame++){
        const raw=Buffer.alloc(640);
        for(let i=0;i<320;i++) {
          const n=320*frame+i;
          raw.writeInt16LE(Math.round(sample(n,n*Math.PI*2/16000)),i*2);
        }
        packets.push(codec.encode(raw,320));
      }
    } finally { codec.delete(); }
    return recordSpeech(Readable.from(packets),controller.signal);
  }
  const silence=await encode(60,()=>0);
  const fan=await encode(60,(i,t)=>600*Math.sin(94*t)+200*random()+240*Math.sin(188*t));
  const clicks=await encode(60,i=>15000*random()*Math.exp(-(i%2839)/70));
  const voiced=await encode(14,(i,t)=>Math.sin(i*Math.PI/(14*320))*(2700*Math.sin(168*t)+1600*Math.sin(336*t)+1500*Math.sin(504*t)));
  const copy=Buffer.from(voiced);
  for(const mode of ['balanced','strong']) {
    for(const clip of [silence,fan,clicks]) assert.equal(await containsSpeech(clip,mode),false);
    assert.equal(await containsSpeech(voiced,mode),true);
    assert.deepEqual(voiced,copy);
  }
  assert.equal(await containsSpeech(silence,'off'),true);
});

test('零散 MP3 包可以增量解码，末包到达前就有双声道 PCM，取消时退出上游',async()=>{
  const signal=new AbortController().signal;
  const expected=Buffer.concat(await Array.fromAsync(playbackPcm(mp3,signal)));
  async function* split() {
    for (let i=0;i<mp3.length;i+=7) {
      if (i%70===0) await new Promise(r=>setImmediate(r));
      yield mp3.subarray(i,i+7);
    }
  }
  const output=Buffer.concat(await Array.fromAsync(playbackPcm(split(),signal)));
  assert.equal(output.length,expected.length);
  assert.equal(output.length%4,0);
  assert.ok(output.some(byte=>byte!==0));
  const cancel=new AbortController();
  let released=false;
  async function* source() {
    try { yield mp3; yield mp3; } finally { released=true; }
  }
  const pcm=playbackPcm(source(),cancel.signal);
  assert.ok((await pcm.next()).value.length);
  cancel.abort();
  await assert.rejects(pcm.next(),{name:'AbortError'});
  assert.ok(released);
  await assert.rejects(Array.fromAsync(playbackPcm([Buffer.alloc(8)],signal)),/无法解码/);
});

test('实际 Discord 播放器在首包后开始消费，长于五帧的网络间隔可恢复，断流报错',{timeout:8000},async()=>{
  const {callPlayer,playAudio}=await import('../call-driver.mjs');
  const {setTimeout:delay}=await import('node:timers/promises');
  for (const failure of [false,true]) {
    const player=callPlayer();
    const packets=[];
    const client={prepareAudioPacket:p=>{if(p.length>3) packets.push(p);},dispatchAudio(){}};
    Object.defineProperty(player,'playable',{get:()=>[client]});
    const gate=Promise.withResolvers();
    async function* source() {
      yield mp3;
      await gate.promise;
      if (failure) throw Error('network lost');
      yield mp3.subarray(44);
    }
    const signal=AbortSignal.timeout(3500);
    const events=[];
    const playback=playAudio(player,source(),signal,100,{decoded:()=>events.push('decoded'),packet:()=>events.push('packet')});
    const expected=failure ? assert.rejects(playback,/network lost|提前结束/) : playback;
    try {
      for(let i=0;i<100 && !packets.length;i++) await delay(15);
      assert.ok(packets.length);
      assert.deepEqual(events,['decoded','packet']);
      await delay(400);
      assert.equal(player.state.status,'playing');
      const count=packets.length;
      gate.resolve();
      await expected;
      assert.deepEqual(events,['decoded','packet']);
      if (!failure) assert.ok(packets.length>count);
      assert.equal(player.state.status,'idle');
    } finally { gate.resolve();player.stop(true); }
  }
});
