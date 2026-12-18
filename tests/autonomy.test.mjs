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

async function inviteFixture(t) {
  const s=setup(t,{callInvite:true,whisper:false,autoReact:false});
  const {run,room,integration,call,owner,line}=s;
  const actions=[],edits=[],callbacks=[];
  run.calls.voiceStatus=()=>s.status??'未通话';
  run.calls.control=async(input,command)=>{actions.push([input,command]);return '已接通';};
  run.client.rest.post=async(path,options)=>callbacks.push(options.body);
  run.client.rest.patch=async(path,options)=>edits.push(options.body);
  run.handle.send=async message=>{
    assert.equal(message.peer,'dm:'+owner);
    const outbound={...message,sessionId:'web'};
    assert(!integration.invitations.delivery({...outbound,replyTo:room}));
    assert(!integration.invitations.delivery({...outbound,sessionId:'wrong'}));
    const card=integration.invitations.delivery(outbound);
    s.buttons=card.components()[0].components;
    const buttons=s.buttons.filter(button=>button.custom_id);
    const messageId=line(400);
    card.confirmed(room,messageId);
    s.click=(index,patch={})=>integration.invitations.respond({type:3,id:line(10),application_id:run.account,
      channel_id:room,user:{id:owner},token:'sample',data:{component_type:2,custom_id:buttons[index].custom_id},
      message:{id:messageId,author:{id:run.account},content:message.text},...patch},run);
    s.posts.push(message);
    return {status:'sent',sessionId:'web'};
  };
  return Object.assign(s,{actions,edits,callbacks,invite:()=>call('invite_call',{text:'要不要聊会儿呀？'})});
}

test('通话邀请独立授权，不能指定对象或在通话中邀请，沿用 QQ 避重',async t=>{
  const s=await inviteFixture(t);
  for (const args of [{text:'你好',peer:'x'},{text:' '},{text:'www.example.com'},{text:'好'.repeat(161)}])
    assert.equal((await s.call('invite_call',args)).content.ok,false);
  for(const status of ['正在连接','一对一通话','多人通话']){
    s.status=status;
    assert.equal((await s.invite()).content.ok,false);
  }
  s.status='未通话';
  s.qq();
  assert.equal((await s.invite()).content.ok,false);
  assert.equal(s.posts.length,0);
});

test('邀请只由本人在同一条私信接听一次，普通来信不会触发，等待期间不重复邀请',async t=>{
  const s=await inviteFixture(t);
  assert.equal((await s.invite()).content.ok,true);
  s.integration.incoming();
  s.storage.clear();
  assert.equal((await s.invite()).content.ok,false);
  assert.equal(s.posts.length,1);
  for(const patch of [{user:{id:s.room}},{guild_id:s.room},{channel_id:s.owner},{message:{id:s.owner,author:{id:s.run.account}}}])
    await s.click(0,patch);
  assert.equal(s.actions.length,0);
  await Promise.all([s.click(0),s.click(0)]);
  await s.click(0);
  assert.equal(s.actions.length,1);
  assert.equal(s.actions[0][0].sender,s.owner);
  assert.equal(s.actions[0][1],'鲸鲸通话');
  assert.ok(s.edits.some(edit=>edit.content?.includes('已接通') && !edit.components.length));
});

test('拒绝、超时、手动通话、撤权、免打扰、断线、换绑、切换会话或人格后旧邀请失效',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  for (const mode of ['decline','expired','manual','disabled','quiet','reset','unplug','binding','session','persona','active']) {
    const s=await inviteFixture(t);
    assert.equal((await s.invite()).content.ok,true);
    if (mode==='decline') { await s.click(1); assert.match(s.edits[0].content,/先不接/); }
    if (mode==='expired') t.mock.timers.tick(600000);
    if (mode==='manual') s.integration.invitations.clear();
    if (mode==='disabled') s.cfg.social.callInvite=false;
    if (mode==='quiet') Object.assign(s.cfg.social,new Date().getHours()===23?{from:'23:00',to:'01:00'}:{from:'00:00',to:'23:59'});
    if (mode==='reset') s.integration.reset();
    if (mode==='unplug') s.unplug();
    if (mode==='binding') s.run.handle.context=async()=>({id:'other'});
    if (mode==='session') s.current.session='other';
    if (mode==='persona') s.ctx.sessions.currentPersona=async()=>'other';
    if (mode==='active') s.status='正在连接';
    await s.click(0);
    assert.equal(s.actions.length,0,mode);
  }
});

function cacheRooms(s) {
  const guild={id:'100000000000000004',available:true,voiceStates:{cache:new Map()},members:{cache:new Map()}};
  const rooms=['100000000000000005','100000000000000006'].map(id=>({
    id,guild,type:2,permissionsFor:()=>({has:()=>true})
  }));
  s.run.client.channels={cache:new Map(rooms.map(room=>[room.id,room]))};
  s.cfg.callChannel=rooms.map(room=>room.id).join('\n');
  return rooms;
}

test('前往语音房只提供配置内的 Discord 频道链接，既不接通也不消耗邀请',async t=>{
  const s=await inviteFixture(t);
  const [first]=cacheRooms(s);
  assert.equal((await s.call('invite_call',{text:'来聊天吗',url:'https://example.org'})).content.ok,false);
  assert.equal((await s.invite()).content.ok,true);
  const [link]=s.buttons;
  assert.deepEqual(link,{type:2,style:5,label:'前往语音房',url:'https://discord.com/channels/'+first.guild.id+'/'+first.id});
  assert.equal(s.actions.length,0);
  await s.click(0,{data:{component_type:2,url:link.url}});
  assert.equal(s.callbacks.length,0);
  assert.equal(s.actions.length,0);
  await s.click(0);
  assert.equal(s.actions.length,1);
  assert.deepEqual(s.edits[0].components,[]);
});

test('多个房间优先本人独处，跳过他人所在、非语音、无权限或不可用房间',async t=>{
  for (const mode of ['solo','occupied','text','offline','bot','owner','missing','invalid']){
    const s=await inviteFixture(t);
    const [first,second]=cacheRooms(s);
    if (mode==='solo') second.guild.voiceStates.cache.set(s.owner,{id:s.owner,channelId:second.id});
    if (mode==='occupied') first.guild.voiceStates.cache.set(s.room,{id:s.room,channelId:first.id});
    if (mode==='text') first.type=0;
    if (mode==='offline') first.guild={...first.guild,available:false};
    if (mode==='invalid') first.guild={...first.guild,id:'not-a-guild'};
    if (mode==='bot') first.permissionsFor=()=>({has:()=>false});
    if (mode==='owner') {
      first.guild.members.cache.set(s.owner,{id:s.owner});
      first.permissionsFor=user=>({has:()=>user.id!==s.owner});
    }
    if (mode==='missing') s.run.client.channels.cache.delete(first.id);
    await s.invite();
    assert.equal(s.buttons[0].url,'https://discord.com/channels/'+second.guild.id+'/'+second.id,mode);
  }
});

test('无可推荐的语音房时保留原私信操作，不能跳到未配置的房间',async t=>{
  const s=await inviteFixture(t);
  const [first]=cacheRooms(s);
  s.cfg.callChannel=first.id;
  first.guild.voiceStates.cache.set(s.room,{id:s.room,channelId:first.id});
  await s.invite();
  assert.deepEqual(s.buttons.map(button=>button.label),['接听','暂不']);
  await s.click(1);
  assert.match(s.edits[0].content,/先不接/);
  assert.equal(s.actions.length,0);
});

test('英文邀请保留原文，按钮与过期说明使用英文，切换语言后仍可拒绝',async t=>{
  const s=await inviteFixture(t);
  s.cfg.language='en';
  assert.ok((await s.invite()).content.ok);
  assert.match(s.posts[0].text,/^要不要聊会儿呀？[\s\S]*expires in 10 minutes/);
  assert.deepEqual(s.buttons.filter(b=>b.custom_id).map(b=>b.label),['Answer','Not now']);
  s.cfg.language='zh-CN';
  await s.click(1);
  assert.match(s.edits[0].content,/^要不要聊会儿呀？[\s\S]*这次先不接/);
  assert.doesNotMatch(s.edits[0].content,/expires/);
  assert.equal(s.actions.length,0);
});
