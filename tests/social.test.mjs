import test from 'node:test';
import assert from 'node:assert/strict';
import {createSocial, quietHours, socialDefaults, socialFields, stickerCatalog, validateSocial} from '../social.mjs';
import {deliver} from '../transport.mjs';
import {bubbleDefaults} from '../bubbles.mjs';

const bot='100000000000000001', owner='100000000000000002', room='100000000000000003';
const guild='100000000000000004', other='100000000000000005';
const peer='guild:'+guild+':'+room;
const minute=60000;
function setup(t, flags={}) {
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'], now:1800000000000});
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const config={owner,persona:'p',channels:[room],pausedRoutes:[],channelWaitMs:0,replyIntent:true,
    reactions:true,social:{...socialDefaults,...flags}};
  const prompts=[],posts=[],reactions=[],updates=[];
  const state={answer:{action:'text',value:'在呢'},session:'ch_test',connected:false};
  const ctx={sessions:{isolatedContext:true,transientTaskData:true,runTransient:async input=>{
    prompts.push(input);
    return JSON.stringify(await state.answer);
  }}};
  const client={user:{setPresence:p=>updates.push(p)},guilds:{cache:new Map([[guild,{stickers:{
    cache:new Map([[other,{id:other,name:'早安'}]])}}]])},rest:{put:async path=>reactions.push(path)}};
  const run={client,account:bot,calls:{connected:()=>state.connected},turns:{busy:()=>false},handle:{
    context:async()=>({id:state.session}),send:async m=>{posts.push(m);return {status:'sent'};}
  }};
  const social=createSocial({ctx,run,signal:controller.signal,config:()=>config,online:()=>true});
  let n=0n;
  const line=(fields={})=>({id:String((BigInt(Date.now()-1420070400000)<<22n)+(++n)),
    type:0,channel_id:room,guild_id:guild,author:{id:owner,username:'甲'},content:'大家好',...fields});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
  return {social,config,ctx,state,prompts,posts,reactions,updates,line,tick,controller};
}

test('默认关闭，表单兼容旧版，频道逐个授权，免打扰支持跨午夜',()=>{
  assert.equal(socialFields({},socialDefaults),socialDefaults);
  const social=socialFields({socialSettings:'1',socialChannels:room+'，'+room,socialFrom:'23:30',socialTo:'07:00'});
  assert.deepEqual(social.channels,[room]);
  assert.throws(()=>validateSocial({social,channels:[]}),/自主参与/);
  assert.throws(()=>validateSocial({social,channels:[room]}),/Message Content/);
  validateSocial({social,channels:[room],replyIntent:true});
  for (const [h,m,quiet] of [[23,29,false],[23,30,true],[0,0,true],[7,0,false]])
    assert.equal(quietHours(social,new Date(2026,1,1,h,m)),quiet);
  for (const to of ['','23:30','24:00']) assert.throws(()=>validateSocial({social:{...social,to},channels:[room],replyIntent:true}));
  for (const key of ['whisper','autoReact','voiceStatus','publicStatus','share']) assert.throws(()=>validateSocial({social:{...socialDefaults,[key]:true}}),/私信/);
});

test('群聊只处理明确授权的近期人类发言，隔离上下文并限制频率',async t=>{
  const {social,line,tick,prompts,posts,config}=setup(t,{channels:[room]});
  for(const field of [{author:{id:other,bot:true}},{webhook_id:owner},{id:other},{channel_id:other}])
    social.observe(line(field));
  await tick(4000);
  assert.equal(prompts.length,0);
  const first=line();
  social.observe(first); social.observe(first);
  social.observe(line({content:'第二句'}));
  await tick(2499);
  assert.equal(prompts.length,0);
  await tick(1);
  assert.equal(prompts[0].persona,config.persona);
  assert.equal(prompts[0].permission,'off');
  assert.deepEqual(prompts[0].context,{mode:'isolated'});
  assert.deepEqual(prompts[0].task.data.发言,[['甲','大家好'],['甲','第二句']]);
  assert.equal(posts[0].peer,peer);
  social.observe(line());
  await tick(3000);
  assert.equal(prompts.length,1);
  config.pausedRoutes=[bot+':'+room];
  await tick(4*minute);
  social.observe(line());
  await tick(3000);
  assert.equal(prompts.length,1);
});

test('群聊撤回、直接点名和判断途中暂停会取消主动参与',async t=>{
  const {social,line,tick,prompts,posts,state}=setup(t,{channels:[room]});
  const first=line();
  social.observe(first);
  social.revise(room,first.id);
  await tick(3000);
  social.observe(line());
  social.observe(line({mentions:[{id:bot}],content:'<@'+bot+'> 你呢'}));
  await tick(3000);
  assert.equal(prompts.length,0);
  const gate=Promise.withResolvers();
  state.answer=gate.promise;
  social.observe(line());
  await tick(3000);
  social.clearGroup(room);
  gate.resolve({action:'text',value:'稍等'});
  await tick(0);
  assert.equal(posts.length,0);
  assert.equal(prompts[0].signal.aborted,true);
});

test('人格可以不回应，贴纸与表情只能使用获准的动作和资源',async t=>{
  const {social,line,tick,posts,state,reactions}=setup(t,{channels:[room],stickers:true});
  for (const [action,value] of [['silent','好的'],['sticker','无效'],['text','@everyone'],['react','不是表情'],['react','🎉'],['sticker','早安']]) {
    state.answer={action,value};
    social.observe(line());
    await tick(3000);
    await tick(4*minute);
  }
  assert.equal(reactions.length,1);
  assert.ok(reactions[0].endsWith('/reactions/'+encodeURIComponent('🎉')+'/@me'));
  assert.deepEqual(posts.map(m=>m.text),['[[贴纸:早安]]']);
});

test('旧版主动开关不会授权新工具，也不会定时唤醒',async t=>{
  const {social,tick,prompts,posts,updates}=setup(t,{dm:true,presence:true});
  social.ready();
  await tick(24*60*minute);
  assert.deepEqual([prompts,posts,updates],[[],[],[]]);
});

test('表情反馈绑定发送确认、位置和用户，移除后失效，私密续接只带一次',async t=>{
  const {social,tick}=setup(t,{feedback:true,share:true});
  const event={message_id:other,channel_id:room,guild_id:guild,user_id:owner,emoji:{name:'🥳'}};
  const add=()=>social.reaction('MESSAGE_REACTION_ADD',event);
  add();
  assert.equal(social.takeFeedback(peer,owner),'');
  social.confirmed(peer,room,other,'上句话');
  add();
  social.reaction('MESSAGE_REACTION_REMOVE',event);
  assert.equal(social.takeFeedback(peer,owner),'');
  add();
  assert.equal(social.takeFeedback('dm:'+owner,owner),'');
  assert.equal(social.takeFeedback(peer,other),'');
  assert.match(social.takeFeedback(peer,owner),/上句话.*🥳/);
  assert.equal(social.takeFeedback(peer,owner),'');
  social.bridge.remember('dm','月亮','星星');
  assert.match(social.bridge.take('solo'),/月亮.*星星/);
  assert.equal(social.bridge.take('solo'),'');
  social.bridge.remember('solo','船','港口');
  await tick(30*minute);
  assert.equal(social.bridge.take('dm'),'');
  social.bridge.remember('dm','旧会话','回复');
  social.rebound();
  assert.equal(social.bridge.take('solo'),'');
});

test('真实贴纸字段只接受可用且不重名的条目，明确拒绝才回退文字',async()=>{
  const stickers=stickerCatalog([{id:owner,name:'早安'},{id:other,name:'重复'},{id:owner,name:'重复'},{id:room,name:'停用',available:false}]);
  assert.deepEqual([...stickers],[['早安',owner]]);
  for (const status of [0,403,500]) {
    const posts=[],history=[];
    const rest={post:async(path,{body})=>{
      posts.push(body);
      if (status && body.sticker_ids) throw Object.assign(Error(),{status});
      return {id:other,channel_id:room};
    }};
    const sending=deliver(rest,{peer,account:bot,replyTo:other,text:'[[贴纸:早安]]',deliveryId:'once'},
      {channels:[room]},bot,new AbortController().signal,null,null,
      {stickers,history,options:bubbleDefaults,store:{read:async()=>({})}});
    if (status===500) await assert.rejects(sending);
    else await sending;
    assert.deepEqual(posts[0].sticker_ids,[owner]);
    assert.equal(posts[0].content,undefined);
    assert.equal(posts.length,status===403?2:1);
    if (status===403) assert.equal(posts[1].content,'[贴纸：早安]');
    if (status===500) assert.equal(history[0].state,'uncertain');
  }
});

test('进出判断只接受隔离任务中明确选择的短句，允许沉默且没有投递工具',async t=>{
  const {social,state,prompts,ctx,controller}=setup(t,{memberChanges:true});
  const change={加入:['甲'],离开:[],现在人数:2};
  const decide=()=>social.considerMembers('call:test',change,controller.signal);
  for (const answer of [{action:'silent',value:'无效'}, {action:'text',value:'@everyone'},
      {action:'text',value:'a'.repeat(141)},{action:'other',value:'无效'}]) {
    state.answer=answer;
    assert.equal(await decide(),undefined);
  }
  assert.deepEqual(prompts[0].context,{mode:'isolated'});
  assert.deepEqual(prompts[0].task.data,change);
  assert.equal(prompts[0].permission,'off');
  ctx.sessions.isolatedContext=false;
  state.answer={action:'text',value:'不会说'};
  assert.equal(await decide(),undefined);
  assert.equal(prompts.length,4);
});
