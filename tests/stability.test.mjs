/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as settle} from 'node:timers/promises';
import {startPlugin} from '../plugin.mjs';

const owner='100000000000000001', guest='100000000000000002', bot='100000000000000003';
const room='100000000000000004', voice='100000000000000005', server='100000000000000006';
const dm='100000000000000007';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
let sequence=0n;
const id=()=>String((BigInt(Date.now()-1420070400000)<<22n)+(++sequence));

async function fixture(t) {
  const life=new AbortController(),clean=[],pages=new Map(),client=new EventEmitter();
  const guild={id:server,available:true,members:{cache:new Map([[owner,{}],[guest,{}]])},
    voiceStates:{cache:new Map([[owner,{id:owner,channelId:voice}]])}};
  const state={downloads:0,judgments:0,inputs:[],notices:[],allowed:true};
  const vc={id:voice,type:2,guild,permissionsFor:()=>({has:()=>true})};
  const tc={id:room,type:0,guild,permissionsFor:user=>({has:()=>user!==guest || state.allowed})};
  const saved={enabled:true,token:'mock',owner,persona:'whale',channels:[room],callChannel:voice,callGuest:guest,
    replyIntent:true,imageMode:'auto',sttModel:'stt',ttsModel:'tts',social:{textVoice:true,pictures:true}};
  Object.assign(client,{user:{id:bot},login:async()=>{},destroy:async()=>{},
    channels:{cache:new Map([[room,tc],[voice,vc]]),fetch:async()=>vc},
    rest:{get:async()=>[],post:async(path,{body})=>{
      if(path==='/users/@me/channels') return {id:dm,type:1,recipients:[{id:owner}]};
      if(path==='/channels/'+dm+'/messages') state.notices.push(body.content);
      return {id:id(),channel_id:dm};
    }}});
  const ctx={web:{page:(path,handler)=>pages.set(path,handler),api(){}},
    config:{read:async path=>path?{}:saved,save:async()=>{}},signal:life.signal,effect:f=>clean.push(f()),
    logger:{warn(){}},personas:{list:()=>[{name:'鲸鲸',id:'whale'}]},
    sessions:{isolatedContext:true,transientTaskData:true,async runTransient(){
      state.judgments++;
      state.afterJudge?.();
      return '{"view":true}';
    }},
    channels:{register:()=>({dispose(){},supportsImageInput:true,context:async()=>({id:'group'}),
      async receive(input,{signal}){
        state.inputs.push({input,signal});
        await state.reply;
        return {status:'sent'};
      }})}};
  t.after(async()=>{
    life.abort();
    for(const cleanUp of clean.reverse()) await cleanUp();
  });
  await startPlugin(ctx,()=>client,async()=>{
    state.downloads++;
    state.afterDownload?.();
    return new Response(png);
  },async()=>({connectRoom:()=>({ready:()=>state.connecting,onSpeaker(){},isPlaying:()=>false})}));
  state.status=()=>{
    let data;
    pages.get('/plugins/discord/status')({},{writeHead(){},end(text){data=JSON.parse(text)}});
    return data;
  };
  state.enter=()=>{
    guild.voiceStates.cache.set(guest,{id:guest,channelId:voice});
    client.emit('voiceStateUpdate',{channelId:null},{guild,id:guest,channelId:voice});
  };
  const raw=(t,d)=>client.emit('raw',{t,d});
  state.message=(content,extra={})=>{
    const data={type:0,author:{id:owner},id:id(),guild_id:server,channel_id:voice,content,...extra};
    raw('MESSAGE_CREATE',data);
    return data.id;
  };
  state.dial=async(group=true)=>{
    if(group) state.enter();
    state.message(group?'鲸鲸组队通话':'鲸鲸通话',{channel_id:dm,guild_id:undefined});
    await settle();
  };
  state.picture=(channel_id=room)=>{
    const attachment=id();
    state.message('附言水彩',{channel_id,attachments:[{id:attachment,filename:'photo.png',
      content_type:'image/png',size:png.length,url:'https://cdn.discordapp.com/attachments/'+channel_id+'/'+attachment+'/photo.png'}]});
  };
  state.raw=raw;
  state.client=client;
  state.guild=guild;
  raw('READY',{user:{id:bot,bot:true}});
  await settle();
  return state;
}

test('跨频道看图在判断、下载和提交前核验全员权限，本房图片与翻历史授权独立',async t=>{
  for (const mode of ['denied','missing','judge','download','allowed','same']){
    await t.test(mode,async t=>{
      const s=await fixture(t);
      await s.dial();
      if(mode==='denied'||mode==='same') s.allowed=false;
      if(mode==='missing') s.guild.members.cache.delete(guest);
      if(mode==='judge') s.afterJudge=()=>{s.allowed=false;};
      if(mode==='download') s.afterDownload=()=>{s.allowed=false;};
      s.picture(mode==='same'?voice:room);
      s.message('看看刚才这张');
      await settle();
      const [{input}]=s.inputs;
      assert.match(input.peer,/:guest:/);
      assert.equal(s.judgments,['denied','missing'].includes(mode)?0:1);
      assert.equal(s.downloads,['denied','missing','judge'].includes(mode)?0:1);
      if (mode==='allowed'||mode==='same'){
        assert.ok(png.equals(input.images[0].data));
        assert.match(input.text,/附言水彩/);
      } else {
        assert.equal(input.images,undefined);
        assert.doesNotMatch(input.text,/附言水彩/);
      }
    });
  }
});

test('一对一呼叫就绪前好友加入不会转为组队，接通后仍允许名单内好友进入',async t=>{
  const s=await fixture(t);
  const gate=Promise.withResolvers();
  s.connecting=gate.promise;
  await s.dial(false);
  assert.equal(s.status().voiceDiagnostics.inCall,false);
  s.enter();
  gate.resolve();
  await settle();
  assert.match(s.notices.at(-1),/已取消一对一通话/);
  assert.equal(s.status().voiceDiagnostics.inCall,false);
  s.guild.voiceStates.cache.delete(guest);
  await s.dial(false);
  s.enter();
  assert.ok(s.status().voiceDiagnostics.inCall);
});

test('仅链接预览与置顶变动不取消语音房文字回复，编辑或撤回仍取消',async t=>{
  const s=await fixture(t);
  await s.dial();
  for(const type of ['MESSAGE_UPDATE','MESSAGE_DELETE']){
    const gate=Promise.withResolvers();
    s.reply=gate.promise;
    const ref={id:s.message('看看 https://example.org'),channel_id:voice,guild_id:server};
    await settle();
    const {signal}=s.inputs.at(-1);
    s.raw('MESSAGE_UPDATE',{...ref,embeds:[{type:'link'}],pinned:true});
    s.raw('MESSAGE_UPDATE',{...ref,content:'看看 https://example.org',attachments:[],embeds:[{type:'link'}]});
    assert.equal(signal.aborted,false);
    s.raw(type,{...ref,content:'我改了'});
    assert.ok(signal.aborted);
    gate.resolve();
    await settle();
  }
});

test('错误诊断与网关状态分开，断线、恢复和重新就绪同步状态',async t=>{
  const s=await fixture(t);
  const error=Object.assign(Error(),{code:'TEMP'});
  s.client.emit('error',error);
  s.client.emit('shardError',error);
  assert.ok(s.status().online);
  assert.match(s.status().lastError,/TEMP/);
  s.client.emit('shardReconnecting',0);
  assert.equal(s.status().online,false);
  s.client.emit('shardResume',0);
  assert.ok(s.status().online);
  s.client.emit('shardDisconnect',{code:1006});
  assert.equal(s.status().online,false);
  s.raw('READY',{user:{id:bot,bot:true}});
  assert.ok(s.status().online);
});
