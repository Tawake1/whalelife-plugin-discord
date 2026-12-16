import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {GatewayIntentBits} from 'discord.js';
import {makeClient} from '../index.ts';
import {ownerActivity,roomReference} from '../presence.mjs';
import {createCalls} from '../calls.mjs';
import {socialDefaults,validateSocial} from '../social.mjs';

const room='100000000000000001',owner='100000000000000002',guest='100000000000000003',bot='100000000000000004';
test('四项感知均需明确授权，只有公开活动申请 GuildPresences',async()=>{
  for (const flag of ['activity','voiceSignals','memberChanges','textVoice']) assert.equal(socialDefaults[flag],false);
  const social={...socialDefaults,activity:true};
  assert.throws(()=>validateSocial({social,channels:[],owner}),/语音频道/);
  for (const activity of [false,true]) {
    const client=makeClient({social:{activity,voiceSignals:true,memberChanges:true,textVoice:true},callChannel:room});
    assert.equal(client.options.intents.has(GatewayIntentBits.GuildPresences),activity);
    assert.equal(client.options.intents.has(GatewayIntentBits.GuildMembers),false);
    assert.equal(client.options.intents.has(GatewayIntentBits.MessageContent),false);
    await client.destroy();
  }
});

test('在线状态按已设置服务器和本人筛选，忽略富信息、其他活动和隐身游戏，重连清空',()=>{
  const guild={id:'g',voiceStates:{cache:new Map([[owner,{mute:true,deaf:true,streaming:false}]])}};
  const client={channels:{cache:new Map([[room,{guild}]])}};
  const tracker=ownerActivity(client,{callChannel:room,channels:[],owner});
  const p={user:{id:owner},status:'online',activities:[{type:2,name:'私人歌单'},{type:0,name:'游戏\n一',details:'房间密码'}]};
  const packet=(extra={})=>tracker.observe({t:'PRESENCE_UPDATE',d:{guild_id:'g',...p,...extra}});
  tracker.observe({t:'GUILD_CREATE',d:{id:'g',channels:[{id:room}],presences:[p]}});
  packet({guild_id:'陌生服务器',status:'idle'});
  packet({user:{id:guest},status:'dnd'});
  assert.deepEqual(tracker.read(),{status:'在线',game:'游戏 一'});
  assert.equal(tracker.read('陌生服务器'),undefined);
  const ref=(ids,options)=>roomReference(guild,new Set(ids),owner,options,tracker);
  assert.equal(ref([owner],{}),'');
  assert.match(ref([owner],{activity:true}),/游戏 一/);
  assert.doesNotMatch(ref([owner,guest],{activity:true,voiceSignals:true}),/游戏|房间密码|歌单/);
  assert.match(ref([owner],{voiceSignals:true}),/"耳聋":true.*"正在共享屏幕":false/);
  packet({status:'offline'});
  assert.deepEqual(tracker.read(),{status:'离线或隐身'});
  tracker.observe({t:'GUILD_DELETE',d:{id:'g'}});
  assert.equal(tracker.read(),undefined);
  packet({status:'idle'});
  assert.equal(tracker.read().status,'闲置');
  tracker.observe({t:'READY'});
  assert.equal(tracker.read(),undefined);
});

async function setup(t,options={}) {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:1800000000000});
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const states=new Map([[owner,{id:owner,channelId:room}]]);
  const guild={id:'g',available:true,voiceStates:{cache:states},members:{cache:new Map([[guest,{nickname:'小鸭'}]])}};
  const channel={id:room,guild,type:2,permissionsFor:()=>({has:()=>true})};
  const client=Object.assign(new EventEmitter(),{user:{id:bot},channels:{fetch:async()=>channel}});
  const config={owner,callAliases:'鲸鲸',callChannel:room,callGuest:guest,pausedRoutes:[],
    social:{...socialDefaults,textVoice:true,memberChanges:true},...options};
  const changes=[],received=[];
  const ctx={personas:{list:()=>[]}};
  const state={};
  const calls=createCalls({ctx,client,config,signal:controller.signal,
    driver:async()=>({connectRoom:()=>({ready:async()=>{},onSpeaker(fn){state.speak=fn;},capture:async()=>{}})}),
    notify:async()=>{},considerMembers:async(peer,data,signal)=>{changes.push({data,signal});await state.wait;},
    receive:async(input,{signal})=>{received.push({input,signal});await state.hold;return {status:'sent'};}});
  assert.match(await calls.control({sender:owner,messageId:'dial'},'鲸鲸通话'),/已接通/);
  function move(channelId,id=guest) {
    const before=states.get(id) ?? {channelId:null};
    const after={id,channelId,guild};
    states.set(id,after);
    client.emit('voiceStateUpdate',before,after);
  }
  let n=0n;
  const line=(extra={})=>({id:String((BigInt(Date.now()-1420070400000)<<22n)+(++n)),type:0,
    guild_id:'g',channel_id:room,author:{id:owner},content:'<@'+bot+'> 打字',mentions:[{id:bot}],...extra});
  const tick=async(ms=0)=>{t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
  return {calls,changes,received,config,move,tick,line,state};
}

test('进出只判断净变化，先开口、换人、频繁进出和非名单访客均会抑制播报',async t=>{
  const {changes,move,tick,state,calls}=await setup(t);
  move(room);move(null);
  await tick(3000);
  assert.equal(changes.length,0);
  move(room);state.speak(owner);
  await tick(3000);
  assert.equal(changes.length,0);
  const gate=Promise.withResolvers();
  state.wait=gate.promise;
  move(null);
  await tick(2500);
  assert.deepEqual(changes[0].data,{加入:[],离开:['小鸭'],现在人数:1});
  move(room);
  assert.ok(changes[0].signal.aborted);
  gate.resolve();
  await tick(3000);
  assert.equal(changes.length,1);
  await tick(60000);
  move(null);
  await tick(2500);
  assert.equal(changes.length,2);
  move(room,'unknown');
  await tick(2500);
  assert.equal(calls.voiceStatus(),'未通话');
  assert.equal(changes.length,2);
});

test('安静陪伴与多人叫名不触发问候，显式 @ 仍可由文字接入',async t=>{
  const {config,changes,received,move,tick,calls,line}=await setup(t,{callOnName:true,replyIntent:true});
  move(room);
  await tick(3000);
  config.social.quietCall=true;
  move(null);
  await tick(3000);
  assert.equal(changes.length,0);
  calls.offerText(line({content:'聊些别的',mentions:[]}));
  await tick();
  assert.equal(received.length,0);
  calls.offerText(line());
  await tick();
  assert.match(received[0].input.text,/语音房文字.*打字/);
  assert.doesNotMatch(received[0].input.text,/聊些别的|<@/);
});

test('文字仅限实时在场者，重复事件不转两次，撤回和成员变化取消排队或生成中的答复',async t=>{
  const {config,calls,line,received,tick,move,state}=await setup(t);
  for (const extra of [{channel_id:guest},{guild_id:'x'},{author:{id:guest}},{webhook_id:guest},
    {author:{id:owner,bot:true}},{attachments:[{}]},{mentions:[]},{content:''}])
    assert.equal(calls.offerText(line(extra)),false);
  config.pausedRoutes=[bot+':'+room];
  assert.equal(calls.offerText(line()),false);
  config.pausedRoutes=[];
  const gate=Promise.withResolvers();
  state.hold=gate.promise;
  const msg=line(),later=line();
  for (const item of [line({id:owner}),msg,msg,later]) assert.ok(calls.offerText(item));
  await tick();
  assert.equal(received.length,1);
  calls.cancelText(room,later.id);
  calls.cancelText(room,msg.id);
  assert.ok(received[0].signal.aborted);
  gate.resolve();
  await tick();
  assert.equal(received.length,1);
  const hold=Promise.withResolvers();
  state.hold=hold.promise;
  calls.offerText(line());
  await tick();
  move(room);
  assert.ok(received[1].signal.aborted);
  hold.resolve();
  await tick();
  calls.offerText(line({author:{id:guest}}));
  await tick();
  assert.equal(received.length,3);
});
