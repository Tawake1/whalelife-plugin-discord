import test from 'node:test';
import assert from 'node:assert/strict';
import {connectAutonomy} from '../autonomy.mjs';
import {socialDefaults} from '../social.mjs';

function setup(t,flags={},storage=new Map()) {
  const owner='100000000000000001', account='100000000000000002', room='100000000000000003';
  const cfg={owner,persona:'p',reactions:true,social:{...socialDefaults,whisper:true,autoReact:true,
    voiceStatus:true,stickers:true,publicStatus:true,...flags}};
  const session={id:'web',channel:'plugin',peer:'web',account:'autonomy',personaId:'p',permission:'full',
    origin:{plugin:'autonomy',action:'自主唤起'}};
  const current={session:'web',running:{id:'wake',session:'web'},runs:[]};
  const tools=new Map(),posts=[],presence=[],reactions=[];
  let join,leave,observe;
  const ctx={optional:(name,fn)=>{assert.equal(name,'autonomy');join=fn;},
    sessions:{current:async()=>current.session},on:(name,fn)=>{observe=fn;},
    tools:{registerTransient(def){assert(!tools.has(def.name));tools.set(def.name,def);return ()=>tools.delete(def.name);}},
    config:{read:async path=>storage.get(path)??{},save:async(path,value)=>storage.set(path,value)}};
  const run={controller:new AbortController(),account,turns:{busy:()=>false},
    handle:{context:async()=>({id:'web'}),send:async m=>{posts.push(m);return {status:'sent',sessionId:'web'};}},
    client:{user:{setPresence:p=>presence.push(p)},rest:{put:async path=>reactions.push(path)}},
    calls:{voiceStatus:()=>'多人通话'},social:{stickers:()=>new Map([['打招呼',room]])}};
  const link=new AbortController();
  const integration=connectAutonomy(ctx,()=>run,()=>cfg);
  const service={apiVersion:'1.0.0',status:async()=>current};
  assert.equal(tools.size,0);
  join({service,signal:link.signal,effect:fn=>{leave=fn();}});
  t.after(()=>run.controller.abort());
  const call=(key,args={},extra={})=>tools.get('discord_'+key).run(args,{...session,...extra});
  const line=age=>String(BigInt(Date.now()-1420070400000-age)<<22n);
  return {call,posts,presence,reactions,room,line,owner,tools,run,cfg,service,storage,current,ctx,integration,
    qq:()=>observe({name:'qq_send_message',session:'web',origin:{plugin:'qq'}}),
    unplug(){link.abort();leave();}};
}

test('仅在可选服务可用且有相应许可时注册工具，服务下线取消注册',t=>{
  const {cfg,integration,tools,unplug}=setup(t,{whisper:false,publicStatus:false});
  assert.deepEqual([...tools.keys()],['discord_get_voice_status','discord_react']);
  cfg.reactions=false;
  integration.refresh();
  assert.equal(tools.size,1);
  unplug();
  assert.equal(tools.size,0);
});

test('普通网页、其他插件、其他会话、其他人格和 QQ 续说不能借用 Discord',async t=>{
  const {call,posts,current,run}=setup(t);
  const trySend=async extra=>assert.equal((await call('send_message',{text:'测试'},extra)).content.ok,false);
  for(const row of [{permission:'off'},{personaId:'other'},{channel:'web'},{account:'qq'},{peer:'else'},
    {origin:{plugin:'qq',action:'自主唤起'}},{contextScope:'isolated'}])await trySend(row);
  current.runs=[{id:'wake',trigger:'qq_resume'}];
  await trySend();
  current.runs=[];
  current.running.session='another';
  await trySend();
  current.running.session='web';
  run.handle.context=async()=>({id:'unbound'});
  await trySend();
  assert.equal(posts.length,0);
});

test('只向指定私信发一次，拒绝外部指定目标，回执与防重记录不含原文',async t=>{
  const {call,posts,storage,owner}=setup(t);
  for(const bad of [{text:'hi',peer:'guild:1:2'},{text:'@everyone'},{text:'[[贴纸:名字]]'},{text:' '}])
    assert.equal((await call('send_message',bad)).content.ok,false);
  const response=await call('send_message',{text:'悄悄说给你'});
  assert.equal(response.content.status,'sent');
  assert.equal(posts[0].peer,'dm:'+owner);
  assert.doesNotMatch(JSON.stringify([response,[...storage.values()]]),/悄悄说给你/);
  assert.equal((await call('send_sticker',{name:'打招呼'})).content.ok,false);
  const restarted=setup(t,{},storage);
  assert.equal((await restarted.call('send_message',{text:'换个说法'})).content.ok,false);
  assert.equal(posts.length+restarted.posts.length,1);
});

test('在线状态只接收枚举，通话只返回类型，私信贴纸只用标准包内名称',async t=>{
  const {call,presence,posts}=setup(t);
  assert.deepEqual((await call('get_voice_status')).content,{ok:true,voice:'多人通话'});
  assert.equal((await call('set_presence',{status:'idle',activity:'私事'})).content.ok,false);
  assert.equal((await call('set_presence',{status:'idle'})).content.status,'submitted');
  assert.deepEqual(presence,[{status:'idle',activities:[]}]);
  assert.deepEqual((await call('send_sticker')).content.names,['打招呼']);
  assert.equal((await call('send_sticker',{name:'未知'})).content.ok,false);
  assert.equal((await call('send_sticker',{name:'打招呼'})).content.ok,true);
  assert.equal(posts[0].text,'[[贴纸:打招呼]]');
});

test('表情只给本轮绑定中最近一条有效私信，编辑、过期和换绑失效',async t=>{
  const {call,room,reactions,line,integration}=setup(t);
  const react=async()=> (await call('react',{emoji:'🎉'})).content.ok;
  const id=line(2000);
  for (const [message,session] of [[line(31*60000),'web'],[id,'other']]){
    integration.remember(room,message,session);
    assert.equal(await react(),false);
  }
  integration.remember(room,id,'web');
  integration.changed(room,id);
  assert.equal(await react(),false);
  integration.remember(room,id,'web');
  integration.reset();
  assert.equal(await react(),false);
  integration.remember(room,id,'web');
  assert.equal(await react(),true);
  assert.ok(reactions[0].includes('/'+room+'/messages/'+id+'/reactions/'));
});

test('免打扰、QQ 已尝试、来信打断和自主服务失联均阻止投递',async t=>{
  for(const mode of ['quiet','qq','incoming','disconnect']) {
    const {call,posts,cfg,qq,integration,service,current,unplug}=setup(t);
    if(mode==='quiet')Object.assign(cfg.social,{from:'00:00',to:'23:59'});
    if(mode==='quiet' && new Date().getHours()===23)Object.assign(cfg.social,{from:'23:00',to:'01:00'});
    if(mode==='qq')qq();
    if(mode==='incoming'||mode==='disconnect')service.status=async()=>{
      if(mode==='incoming')integration.incoming();else unplug();
      return current;
    };
    assert.equal((await call('send_message',{text:'你好'})).content.ok,false);
    assert.equal(posts.length,0);
  }
});

test('并发时只尝试一次，投递结果未知时不换内容重发',async t=>{
  const {call,run}=setup(t);
  let n=0;
  run.handle.send=async()=>{n++;throw Error('敏感网络错误');};
  const send=()=>call('send_message',{text:'第一条'});
  const outputs=await Promise.all([send(),send()]);
  assert.deepEqual(outputs.map(row=>row.content.status).sort(),['skipped','uncertain']);
  assert.doesNotMatch(JSON.stringify(outputs),/敏感网络错误/);
  assert.equal((await call('send_message',{text:'第二条'})).content.ok,false);
  assert.equal(n,1);
});
