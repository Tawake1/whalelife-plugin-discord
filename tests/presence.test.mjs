import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {GatewayIntentBits} from 'discord.js';
import {makeClient} from '../index.ts';
import {guestActivities,ownerActivity,roomReference,listeningEnvironment} from '../presence.mjs';
import {createCalls} from '../calls.mjs';
import {createDialogue} from '../call-dialogue.mjs';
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
  const ctx={personas:{list:()=>[]},sessions:{registerContextProvider(){}}};
  const state={};
  const calls=createCalls({ctx,client,config,signal:controller.signal,
    driver:async()=>({connectRoom:()=>({ready:async()=>{},onSpeaker(fn){state.speak=fn;},capture:async(id,signal,pause,hooks)=>{
      if (state.noise) hooks.onNoise();
      else hooks.onVoice();
    }})}),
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

test('仅检测到风噪时，仍能判断好友进出',async t=>{
  const {changes,move,tick,state,calls}=await setup(t);
  state.noise=true;
  move(room);
  state.speak(owner);
  await tick(3000);
  assert.equal(changes.length,1);
  assert.equal(calls.diagnostics().filtered,1);
  assert.equal(calls.diagnostics().lastSpeech,undefined);
});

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

test('倾听状态独立授权，成员按通话编号，只有本人独处时读取本服游戏',()=>{
  const cache=new Map([[owner,{channelId:room,mute:false,deaf:true,streaming:true,sessionId:'密钥'}],
    [guest,{channelId:room,mute:true,deaf:null,streaming:false}], [bot,{channelId:room,deaf:true}]]);
  const channel={id:room,guild:{id:'当前服务器',voiceStates:{cache},members:{cache:new Map([[guest,{nickname:'朋友昵称'}]])}}};
  const reads=[];
  const activity={read:id=>{reads.push(id);return {status:'在线',game:'游戏名',details:'私密资料'};}};
  const one=new Set([owner]),group=new Set([guest,owner]);
  function check(speakers,voiceSignals,showActivity){
    return listeningEnvironment(channel,{speakers,dialogue:createDialogue(speakers)},
      {owner,social:{voiceSignals,activity:showActivity}},activity);
  }
  const ownerState={成员:'成员1',闭麦:false,耳聋:true,正在共享屏幕:true};
  const status={状态:'在线',游戏名:'游戏名'};
  assert.equal(check(one,false,false),undefined);
  assert.deepEqual(check(one,true,false),{在场:[ownerState]});
  assert.equal(check(group,false,true),undefined);
  assert.equal(check(new Set([guest]),true,true),undefined);
  assert.deepEqual(check(group,true,true),{在场:[
    {成员:'成员1',闭麦:true,正在共享屏幕:false},{...ownerState,成员:'成员2'}]});
  assert.deepEqual(reads,[]);
  assert.deepEqual(check(one,false,true),{本人的公开状态:status});
  assert.deepEqual(check(one,true,true),{本人的公开状态:status,在场:[ownerState]});
  assert.deepEqual(reads,['当前服务器','当前服务器']);
});

test('缺失、失效或其他房间的语音状态不复用，查询不到活动时不编造状态',()=>{
  const speakers=new Set([owner]),roster={speakers,dialogue:createDialogue(speakers)};
  const cache=new Map();
  const channel={id:room,guild:{id:'当前服务器',voiceStates:{cache}}};
  const data=()=>listeningEnvironment(channel,roster,{owner,social:{activity:true,voiceSignals:true}},{read:()=>undefined});
  for(const values of [null,{channelId:room},{channelId:room,streaming:null},{channelId:'另一间',mute:true}]){
    cache.set(owner,values);
    assert.equal(data(),undefined);
  }
  cache.set(owner,{channelId:room,mute:false});
  assert.deepEqual(data(),{在场:[{成员:'成员1',闭麦:false}]});
  channel.guild.available=false;
  assert.equal(data(),undefined);
});

test('名单好友进房前的公开游戏可以自动使用，换游戏、结束、隐藏、换房和重连及时更新',async()=>{
  const social={...socialDefaults,publicGuestGames:true};
  const client=makeClient({social,callChannel:room});
  assert.ok(client.options.intents.has(GatewayIntentBits.GuildPresences));
  assert.equal(client.options.intents.has(GatewayIntentBits.GuildMembers),false);
  await client.destroy();
  const speakers=new Set([guest,owner]);
  const states=new Map([[owner,{channelId:room}]]);
  const channel={id:room,guild:{id:'g',available:true,voiceStates:{cache:states},members:{cache:new Map([[guest,{nickname:'小鱼'}]])}}};
  const games=guestActivities({channels:{cache:new Map([[room,channel]])}},[room],[guest]);
  const guestTitles=identify=>games.titles(channel,speakers,identify);
  const roster={speakers,guestTitles,dialogue:createDialogue(speakers)};
  const tracker={read:()=>{throw Error('未授权本人状态');}};
  const listen=()=>listeningEnvironment(channel,roster,{social,owner},tracker);
  const playing=(id=guest,name='公\n开',status='online')=>({user:{id},status,activities:[
    {type:2,name:'歌单'},{type:0,name,details:'秘密'},{type:0,name:'第二个'}]});
  const emit=(presence,guild_id='g')=>games.observe({t:'PRESENCE_UPDATE',d:{guild_id,...presence}});
  games.observe({t:'GUILD_CREATE',d:{id:'g',channels:[{id:room}],presences:[playing(),playing(owner,'本人游戏'),playing(bot,'陌生人游戏')]}});
  assert.equal(listen(),undefined);
  states.set(guest,{channelId:room});
  assert.deepEqual(listen(),{好友公开的游戏:[{成员:'成员1',游戏名:'公 开'}]});
  const note=roomReference(channel.guild,speakers,owner,social,tracker,guestTitles,owner);
  assert.match(note,/小鱼.*公 开/);
  assert.doesNotMatch(note,/秘密|歌单|第二个|在线|本人游戏|陌生人游戏/);
  emit(playing(guest,'跨服'),'elsewhere');
  assert.equal(listen().好友公开的游戏[0].游戏名,'公 开');
  emit(playing(guest,'新游戏'));
  assert.equal(listen().好友公开的游戏[0].游戏名,'新游戏');
  states.set(guest,{channelId:'其他房间'});
  assert.equal(listen(),undefined);
  states.set(guest,{channelId:room});
  for(const status of ['invisible','offline','invalid']) {
    emit(playing(guest,'不展示',status));
    assert.equal(listen(),undefined);
    emit(playing());
  }
  emit({user:{id:guest},status:'online',activities:[]});
  assert.equal(listen(),undefined);
  for(const packet of [{t:'GUILD_MEMBER_REMOVE',d:{guild_id:'g',user:{id:guest}}},
                        {t:'GUILD_DELETE',d:{id:'g'}},{t:'READY'}]) {
    emit(playing());
    assert.ok(listen());
    games.observe(packet);
    assert.equal(listen(),undefined);
  }
  emit(playing());
  social.publicGuestGames=false;
  assert.equal(listen(),undefined);
  assert.equal(roomReference(channel.guild,speakers,owner,social,tracker,guestTitles,owner),'');
  social.activity=true;
  const activity={read:id=>{assert.equal(id,'g');return {status:'在线',game:'星图',details:'机密'};}};
  assert.equal(listeningEnvironment(channel,roster,{social,owner},activity),undefined);
  social.groupActivity=true;
  assert.deepEqual(listeningEnvironment(channel,roster,{social,owner},activity),
    {本人的公开状态:{成员:'成员2',状态:'在线',游戏名:'星图'}});
  assert.doesNotMatch(roomReference(channel.guild,speakers,guest,social,activity,guestTitles,owner),/机密/);
});

test('只有旧版确认式授权时不为好友自动申请 Presence Intent',async()=>{
  const client=makeClient({social:{guestGames:true},callChannel:room});
  assert.equal(client.options.intents.has(GatewayIntentBits.GuildPresences),false);
  await client.destroy();
});

test('收到本人离服事件后不沿用离服前的状态和游戏',()=>{
  const tracker=ownerActivity({channels:{cache:new Map([[room,{guild:{id:'g'}}]])}},{callChannel:room,channels:[],owner});
  tracker.observe({t:'PRESENCE_UPDATE',d:{guild_id:'g',user:{id:owner},status:'online',activities:[{type:0,name:'纸牌'}]}});
  tracker.observe({t:'GUILD_MEMBER_REMOVE',d:{guild_id:'g',user:{id:guest}}});
  assert.equal(tracker.read('g').game,'纸牌');
  tracker.observe({t:'GUILD_MEMBER_REMOVE',d:{guild_id:'g',user:{id:owner}}});
  assert.equal(tracker.read('g'),undefined);
});
