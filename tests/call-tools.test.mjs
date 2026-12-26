import test from 'node:test';
import assert from 'node:assert/strict';
import { callTools, memberSnapshot, readRecent, readableRooms, writeInRoom } from '../call-tools.mjs';
import { socialDefaults,validateSocial } from '../social.mjs';

const owner='100000000000000001',guest='100000000000000002',bot='100000000000000003';
const id='100000000000000004',guildId='100000000000000005';
const fresh=(ms=0)=>String(BigInt(Date.now()-1420070400000-ms)<<22n);
function fixture(write=false){
  const guild={id:guildId,available:true,members:{cache:new Map([[owner,{nickname:'小鱼'}],[guest,{nickname:'蓝鲸'}]])},
    voiceStates:{cache:new Map([[owner,{mute:true,streaming:false}]])}};
  const room={id,name:'闲聊',type:0,guild,permissionsFor:user=>({has:()=>user!==state.blocked})};
  const controller=new AbortController();
  const roster={speakers:new Set([owner,guest]),peer:'call:123'};
  const call={guildId,roster,channel:{...room,type:2}};
  const turn={sender:owner,roster,signal:controller.signal};
  const state={room,call,turn,controller,rows:[],registry:new Map(),requests:[],
    config:{persona:'whale',owner,replyIntent:true,channels:[id],stickers:true,lookupReplies:true,imageMode:'auto',
      social:{...socialDefaults,callMembers:true,callWrite:write,callHistory:true,callWait:true,callLeave:true,pictures:true}},
    client:{user:{id:bot},channels:{cache:new Map([[id,room]])},rest:{get:async(path,options)=>{
      state.requests.push([path,options.query.get('limit')]);return state.rows;
    }}}
  };
  const ctx={sessions:{isolatedContext:true,transientTaskData:true,registerContextProvider(){},
    async runTransient(opts) {
      assert.equal(opts.permission,'ask');
      assert.equal(opts.context.mode,'isolated');
      const session={permission:'ask',channel:'plugin',account:'discord',id:'session',peer:'session',origin:{plugin:'discord',...opts.origin},
        contextScope:'isolated',contextScopeId:'current',allowedTools:opts.context.tools,personaId:'whale',signal:opts.signal};
      await state.choose(session,opts);
      return '{"action":"reply"}';
    }},tools:{registerTransient(tool){state.registry.set(tool.name,tool.run);return ()=>state.registry.delete(tool.name);}}};
  state.prepare=callTools({ctx,client:state.client,signal:controller.signal,config:()=>state.config,sessionFor:async()=>'session'});
  state.run=()=>state.prepare(call,turn)(roster.peer,'正常回应',{},controller.signal);
  return state;
}

test('通话工具单独授权，状态受在场感限制，近期进出只保留一分钟',()=>{
  for (const key of ['callHistory','callWait','callLeave','callMembers','callInvite','callWrite']) assert.equal(socialDefaults[key],false);
  const s=fixture();
  assert.throws(()=>validateSocial({...s.config,replyIntent:false}),/消息内容/);
  s.call.changes=[{at:Date.now()-61000,data:{离开:['旧成员']}},{at:Date.now(),data:{加入:['蓝鲸']}}];
  const view=memberSnapshot(s.call,s.turn,false);
  assert.deepEqual(view.最近进出,[{加入:['蓝鲸']}]);
  assert.deepEqual(view.在场[0],{称呼:'小鱼',当前发言人:true});
  assert.equal(memberSnapshot(s.call,s.turn,true).在场[0].闭麦,true);
  assert.ok(!JSON.stringify(view).includes(owner));
});

test('只给本轮隔离任务选择一次工具，其他插件、旧任务、网页与任意频道参数均被拒绝',async()=>{
  const s=fixture();
  let previous;
  const run=s.registry.get('discord_recent_messages');
  s.choose=async session=>{
    for (const patch of [{channel:'web'},{id:'wrong'},{account:'qq'},{personaId:'wrong'},{contextScope:'task'},
      {origin:{plugin:'discord',action:'old'}},{allowedTools:[]},{contextScopeId:''}])
      assert.equal(run({channel:1},{...session,...patch}).content,'当前不可用');
    for (const args of [{channel:id},{channel:0},{channel:1,picture:1},{channel:1,room:id}])
      assert.equal(run(args,session).content,'当前不可用');
    assert.match(run({channel:1,picture:true},session).content,/已选择/);
    assert.equal(s.registry.get('discord_leave_voice')({},session).content,'当前不可用');
    previous=session;
  };
  await s.run();
  assert.equal(s.turn.choice.room,s.room);
  assert.equal(s.turn.choice.picture,true);
  assert.equal(s.requests.length,0);
  assert.equal(run({channel:1},previous).content,'当前不可用');
  s.controller.abort();
  assert.equal(s.registry.size,0);
});

test('好友只能查看成员，不能指定翻历史、离场或等候',async()=>{
  const s=fixture();s.turn.sender=guest;
  s.choose=async(session,opts)=>{
    assert.deepEqual(opts.context.tools,['discord_call_members']);
    assert.deepEqual(opts.task.data.文字频道,[]);
    for(const name of ['discord_wait_here','discord_leave_voice','discord_recent_messages'])
      assert.equal(s.registry.get(name)({},session).content,'当前不可用');
  };
  await s.run();
  assert.equal(s.turn.choice,undefined);
});

test('全体在场成员和机器人都可读、同服显式授权、频道未暂停时才给出候选',()=>{
  const s=fixture();
  const rooms=()=>readableRooms(s.client,s.config,s.call);
  assert.deepEqual(rooms(),[s.room]);
  for (const user of [s.client.user,owner,guest]) { s.blocked=user;assert.deepEqual(rooms(),[]); }
  s.blocked=null;
  s.config.pausedRoutes=[bot+':'+id];assert.deepEqual(rooms(),[]);
  s.config.pausedRoutes=[];s.config.channels=[];assert.deepEqual(rooms(),[]);
  s.config.channels=[id];s.room.type=12;assert.deepEqual(rooms(),[]);
  s.room.type=0;s.room.guild.id='other';assert.deepEqual(rooms(),[]);
  s.room.guild.id=guildId;s.room.guild.members.cache.delete(guest);assert.deepEqual(rooms(),[]);
});

test('只读最新六条中的近期内容，过滤跨频道、过期和剧透图，不随引用跳转',async()=>{
  const s=fixture(),author={id:guest,username:'好友'};
  const file={id:bot,filename:'photo.png',content_type:'image/png'};
  const row={channel_id:id,guild_id:guildId,type:0,content:'集合 https://example.com/',author,id:fresh()};
  const quoted={...row,id:fresh(3000),content:'十点'};
  s.rows=[{...row,type:19,message_reference:{message_id:quoted.id,channel_id:id},referenced_message:quoted,
    attachments:[{...file,spoiler:true},file],sticker_items:[{name:'海星',id:guest,format_type:1}]},
    {...row,id:fresh(605000),content:'过期'},{...row,channel_id:guest,content:'串频道'},
    {...row,guild_id:bot,content:'异服'}, {...row,author:{...author,bot:true},content:'机器人'},
    {...row,flags:64,content:'临时'}, {...row,content:'第七条'}];
  const result=await readRecent({...s,picture:true,valid:()=>true});
  assert.deepEqual(s.requests,[['/channels/'+id+'/messages','6']]);
  assert.match(result.note,/集合.*海星.*十点/);
  assert.doesNotMatch(result.note,/example|过期|串频道|异服|机器人|临时|第七条/);
  assert.deepEqual(result.media.files.images,[file]);
  assert.ok(s.turn.readIds.has(quoted.id));
  s.config.social.pictures=false;
  assert.equal((await readRecent({...s,picture:true,valid:()=>true})).media,undefined);
  let valid=true;
  s.client.rest.get=async()=>{valid=false;return s.rows};
  assert.doesNotMatch((await readRecent({...s,picture:true,valid:()=>valid})).note,/集合/);
});

test('打字仅接受纯文字参数，保留换行和代码，只能发往当前语音房一次',async()=>{
  const s=fixture(true);
  assert.throws(()=>validateSocial({...s.config,social:{...s.config.social,callInvite:true}}),/语音频道/);
  const text='示例\nconst greeting = "hi";';
  s.choose=async session=>{
    const pick=s.registry.get('discord_call_write');
    for(const args of [{text,channel:id},{text:123},{text:' '},{text:'x'.repeat(1801)},{text:'<@123>'},
      {text:'@everyone'},{text:'[a](https://bad.invalid)'},{text:'x\u0000y'}])
      assert.equal(pick(args,session).content,'当前不可用');
    assert.match(pick({text},session).content,/已选择/);
    assert.equal(pick({text},session).content,'当前不可用');
  };
  await s.run();
  assert.equal(s.requests.length,0);
  s.client.rest.post=async(path,{body})=>{
    assert.equal(path,'/channels/'+id+'/messages');
    assert.equal(body.content,text);
    assert.equal(body.flags,4);
    assert.deepEqual(body.allowed_mentions,{parse:[],replied_user:false});
    assert.equal(body.enforce_nonce,true);
    s.requests.push(body);
    return {channel_id:id,id:fresh()};
  };
  assert.equal(await writeInRoom(s.client,s.config,s.call,s.turn),'已发送');
  assert.equal(s.requests.length,1);
});

test('好友发言、房间暂停、权限变化或中止均不能打字，投递未确认不重发',async()=>{
  for (const mode of ['guest','pause','revoke','block','abort','unknown','forbidden']){
    const s=fixture(true);
    s.turn.choice={key:'callWrite',text:'发个拼写'};
    if (mode==='guest') s.turn.sender=guest;
    if (mode==='pause') s.config.pausedRoutes=[bot+':'+id];
    if (mode==='revoke') s.config.social.callWrite=false;
    if (mode==='block') s.blocked=s.client.user;
    if (mode==='abort') s.controller.abort();
    s.client.rest.post=async()=>{s.requests.push(mode);if(mode==='forbidden')throw {status:403};return {};};
    if (!['unknown','forbidden'].includes(mode)) {
      s.choose=async session=>assert(!session.allowedTools.includes('discord_call_write'));
      await s.run();
    }
    assert.equal(await writeInRoom(s.client,s.config,s.call,s.turn),mode==='unknown'?'未确认':'未发送');
    assert.equal(s.requests.length,['unknown','forbidden'].includes(mode)?1:0);
  }
});

test('自然倾听与通话工具共用任务，先判断受众，不因本人正在说话就替队友操作',async()=>{
  const s=fixture();
  let request;
  s.choose=async(session,opts)=>{request=opts;};
  const ask=s.prepare(s.call,s.turn);
  await ask(s.turn.roster.peer,'自然倾听',{通话类型:'多人',开口者:'成员1',刚听到:'队友帮我看看左边'},s.controller.signal);
  assert.match(request.text,/选工具前先判断发言对象.*对象不清时不要代为操作/);
  assert.equal(request.task.data.本人发言,true);
  assert.equal(request.task.data.通话类型,'多人');
  assert.equal(s.turn.choice,undefined);
  assert.deepEqual(s.requests,[]);
  await s.run();
  assert.doesNotMatch(request.text,/选工具前先判断发言对象/);
});

test('单独选择工具时只跳过整句高置信闲聊，合并倾听判断和不确定表达保留',async()=>{
  const s=fixture(true);
  const check=speech=>s.prepare(s.call,s.turn,{speech,names:['鱼宝','Fish']});
  let calls=0;
  s.choose=async()=>{calls++;};
  for (const text of ['鱼宝，能听清吗？','为什么延迟高？','你好！','你今天怎么样','鱼宝，你在干嘛？',
    'Fish, can you hear me now?', 'Hello!', '聞こえますか？','안녕하세요']) {
    assert.equal(check(text),undefined,text);
  }
  assert.equal(calls,0);
  assert.equal(s.turn.choice,undefined);
  assert.deepEqual(s.requests,[]);
  const chances=['我先拿个外卖','鱼宝，先挂了','拜拜','明天见吧','等我一下','我离开一小会','先这样吧',
    '能听清吗？能的话把代码打出来','你看下刚才群里那张图','在房间的还有谁','发过来吧','好','嗯嗯',
    'I’ll be right back','gotta go','またね','我去楼下取点东西','鱼宝，说到这里就行啦'];
  for (const text of chances) {
    const ask=check(text);
    assert.equal(typeof ask,'function',text);
    await ask(s.turn.roster.peer,'reply',{刚听到:text},s.turn.signal);
  }
  assert.equal(calls,chances.length);
  assert.equal(s.turn.choice,undefined);
  // The same phrase still gets one combined listening + tools decision.
  await s.prepare(s.call,s.turn)(s.turn.roster.peer,'listen',{刚听到:'你好',通话类型:'多人'},s.turn.signal);
  assert.equal(calls,chances.length+1);
  s.controller.abort();
});

test('待选工具仍按本轮权限过滤，隔离输入隐去提及、历史和频道名中的原始账号',async()=>{
  const s=fixture(true);
  s.room.name='聊天'+guest;
  s.config.social.callWait=false;
  const choose=s.prepare(s.call,s.turn,{speech:'看看刚才的消息',names:[]});
  s.choose=async(session,opts)=>{
    assert.ok(!opts.context.tools.includes('discord_wait_here'));
    assert.doesNotMatch(JSON.stringify(opts.task.data),/\d{17,20}/);
    assert.equal(s.registry.get('discord_wait_here')({},session).content,'当前不可用');
    s.config.social.callHistory=false;
    assert.equal(s.registry.get('discord_recent_messages')({channel:1},session).content,'当前不可用');
  };
  await choose(s.turn.roster.peer,'reply',{刚听到:'<@!'+owner+'> 看看',近期发言:[['成员1',guest]]},s.turn.signal);
  assert.equal(s.turn.choice,undefined);
  assert.deepEqual(s.requests,[]);
  s.controller.abort();
});
