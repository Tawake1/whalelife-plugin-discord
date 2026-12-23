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
  const client={user:{globalName:'小小鱼',setPresence:p=>updates.push(p)},guilds:{cache:new Map([[guild,{stickers:{
    cache:new Map([[other,{id:other,name:'早安'}]])}}]])},rest:{put:async path=>reactions.push(path)}};
  const run={client,account:bot,calls:{connected:()=>state.connected},turns:{busy:()=>false},handle:{
    context:async()=>({id:state.session}),send:async m=>{posts.push(m);return {status:'sent'};}
  }};
  const social=createSocial({ctx,run,signal:controller.signal,config:()=>config,online:()=>true});
  let n=0n;
  const line=(fields={})=>({id:String((BigInt(Date.now()-1420070400000)<<22n)+(++n)),
    type:0,channel_id:room,guild_id:guild,author:{id:owner,username:'甲'},content:'大家好',...fields});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(r=>setImmediate(r));};
  return {social,config,ctx,state,prompts,posts,reactions,updates,line,tick,controller,run};
}

function messages(prompt) {
  return prompt.task.data.发言.map(row=>[row.昵称,row.内容]);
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
  assert.deepEqual(messages(prompts[0]),[['甲','大家好'],['甲','第二句']]);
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

function replyTo(original) {
  return {type:19,message_reference:{channel_id:room,guild_id:guild,message_id:original.id},
    referenced_message:original};
}

test('同名成员互聊可分清提及、回复对象和对应轮次，不将回复附带的通知误认为点名',async t=>{
  const {social,line,tick,prompts,posts,state}=setup(t,{channels:[room]});
  state.answer={action:'silent'};
  const first=line({content:'<@!'+other+'> 今天打吗？',mentions:[{id:other}]});
  const second=line({...replyTo(first),author:{id:other,username:'甲'},content:'你几点有空？',mentions:[{id:owner}]});
  social.observe(first);
  social.observe(second);
  social.observe(line({...replyTo(second),content:'八点怎么样'}));
  await tick(2500);
  assert.equal(prompts.length,1);
  const {text,task:{data}}=prompts[0];
  assert.match(text,/不替别人作答/);
  assert.equal(data.你的群昵称,'小小鱼');
  assert.deepEqual(data.发言,[
    {发言人:'成员1',昵称:'甲',内容:'@成员2 今天打吗？',序号:1,距今秒数:2},
    {发言人:'成员2',昵称:'甲',回复对象:'成员1',回复第几条:1,内容:'你几点有空？',序号:2,距今秒数:2},
    {发言人:'成员1',昵称:'甲',回复对象:'成员2',回复第几条:2,内容:'八点怎么样',序号:3,距今秒数:2}
  ]);
  assert.doesNotMatch(JSON.stringify(data),/\d{17,20}/);
  assert.deepEqual(posts,[]);
});

test('随口感叹、问大家、无人点名的共同兴趣都只做一次判断，允许旁听或自愿加入',async t=>{
  const {social,line,tick,prompts,posts,state}=setup(t,{channels:[room]});
  for (const [content,value] of [['笑死我了',''],['大家觉得这个怎么样？',''],['今晚又开了一局星露谷','我也想种草莓！']]) {
    state.answer=value ? {action:'text',value} : {action:'silent'};
    social.observe(line({content}));
    await tick(2500);
    assert.match(prompts.at(-1).text,/问大家也包括你.*没人点名时/);
    assert.equal(prompts.at(-1).task.data.发言.at(-1).内容,content);
    await tick(minute);
  }
  assert.equal(prompts.length,3);
  assert.deepEqual(posts.map(m=>m.text),['我也想种草莓！']);
});

test('回复其他人的“你别看”不会被当作向机器人提出的禁看请求',async t=>{
  const {social,line,tick,prompts,state}=setup(t,{channels:[room]});
  state.answer={action:'silent'};
  const original=line({author:{id:other},content:'未纳入窗口的引用正文'});
  social.observe(line({...replyTo(original),content:'你别看'}));
  social.observe(line({content:'https://example.org'}));
  await tick(2500);
  const {data}=prompts[0].task;
  assert.equal(data.发言[0].回复对象,'成员2');
  assert.equal(data.发言[1].内容,'https://example.org');
  assert.doesNotMatch(JSON.stringify(data),/未纳入窗口|\d{17,20}/);
});

test('跨频道或缺失的引用只标未知，普通成员、身份组和未核实的提及不暴露原始标识',async t=>{
  const {social,line,tick,prompts,state}=setup(t,{channels:[room]});
  state.answer={action:'silent'};
  const invalid=line({channel_id:other,author:{id:bot},content:'其他频道的内容'});
  social.observe(line({...replyTo(invalid),content:'<@'+other+'> 你觉得呢？'}));
  social.observe(line({...replyTo(invalid),referenced_message:null,content:'<@&'+guild+'> <@'+other+'> 看这里',mentions:[{id:other}]}));
  await tick(2500);
  const {data}=prompts[0].task;
  assert.deepEqual(data.发言.map(row=>row.回复对象),['未知','未知']);
  assert.equal(data.发言[0].内容,'〔未确认的提及〕 你觉得呢？');
  assert.equal(data.发言[1].内容,'@身份组 @成员2 看这里');
  assert.doesNotMatch(JSON.stringify(data),/其他频道的内容|\d{17,20}/);
});

test('回复机器人仍交给普通对话，引用源撤回时中止该轮判断',async t=>{
  const {social,line,tick,prompts,posts,state}=setup(t,{channels:[room]});
  social.observe(line());
  social.observe(line({...replyTo(line({author:{id:bot}})),content:'你呢？'}));
  await tick(2500);
  assert.equal(prompts.length,0);
  const source=line({author:{id:other}});
  const gate=Promise.withResolvers();
  state.answer=gate.promise;
  social.observe(line({...replyTo(source),content:'你觉得呢？'}));
  await tick(2500);
  social.revise(room,source.id);
  assert.equal(prompts[0].signal.aborted,true);
  gate.resolve({action:'text',value:'我试试'});
  await tick(0);
  assert.deepEqual(posts,[]);
});

test('发言窗口只留近两分钟六条，成员编号随窗口重建，不跨讨论串追踪',async t=>{
  const {social,line,tick,prompts,state,config}=setup(t,{channels:[room,other]});
  config.channels.push(other);
  state.answer={action:'silent'};
  social.observe(line({content:'最早一条'}));
  for (let i=1;i<=6;i++) social.observe(line({author:{id:other,username:'乙'},content:String(i)}));
  await tick(2500);
  assert.deepEqual(prompts[0].task.data.发言.map(row=>row.内容),['1','2','3','4','5','6']);
  assert.equal(prompts[0].task.data.发言[0].发言人,'成员1');
  await tick(10000);
  social.observe(line({channel_id:other}));
  await tick(2500);
  await tick(2*minute);
  social.observe(line());
  await tick(2500);
  for (const prompt of prompts.slice(1))
    assert.deepEqual(prompt.task.data.发言,[{发言人:'成员1',昵称:'甲',内容:'大家好',序号:1,距今秒数:2}]);
  assert.equal(prompts.length,3);
});

test('分享链接后不定时补回，同一讨论串能记住已发出的提问并拦住近似追问',async t=>{
  const {social,line,tick,prompts,posts,state}=setup(t,{channels:[room]});
  const url='https://example.org/a';
  state.answer={action:'text',value:'这链接我打不开，是什么？'};
  social.observe(line({content:url}));
  await tick(2500);
  assert.match(prompts[0].text,/分享链接本身不是向你提问/);
  assert.equal(posts.length,1);
  social.confirmed(peer,room,line().id,posts[0].text);
  await tick(minute);
  social.observe(line({content:'https://example.org/b'}));
  await tick(2500);
  await tick(3*minute);
  assert.equal(prompts.length,1);
  assert.equal(posts.length,1);
  state.answer={action:'text',value:'这链接我点不开，是什么？'};
  social.observe(line({content:url}));
  await tick(2500);
  assert.deepEqual(prompts[1].task.data.你近期的发言,[posts[0].text]);
  assert.equal(posts.length,1);
  await tick(minute);
  state.answer={action:'text',value:'我喜欢第二个配色'};
  social.observe(line({content:'蓝色还是绿色，大家觉得呢？ '+url}));
  await tick(2500);
  assert.equal(posts[1].text,state.answer.value);
});

test('明确拒绝与两条链接同发，或分开发，都不触发判断、表情、贴纸或延迟补回',async t=>{
  const {social,line,tick,prompts,posts,state,reactions}=setup(t,{channels:[room],stickers:true});
  const links='https://example.org/a\n<https://example.org/b>';
  state.answer={action:'react',value:'🎉'};
  social.observe(line({content:'鱼你别看\n'+links}));
  await tick(3000);
  social.observe(line({content:links}));
  await tick(4*minute);
  social.observe(line({content:'你先别看'}));
  social.observe(line({content:links}));
  await tick(119999);
  assert.deepEqual([prompts,posts,reactions],[[],[],[]]);
  await tick(1);
  social.observe(line({content:links}));
  await tick(2500);
  assert.equal(prompts.length,1);
  assert.deepEqual(messages(prompts[0]),[['甲',links]]);
});

test('别回仅约束同一人同一讨论串的后续纯链接，换话题、撤回或其他人发言可继续',async t=>{
  const {social,line,tick,prompts,config,state}=setup(t,{channels:[room,other]});
  config.channels.push(other);
  state.answer={action:'silent'};
  const url='https://example.org';
  social.observe(line({content:'不用回复'}));
  social.observe(line({content:url,author:{id:other,username:'乙'}}));
  await tick(2500);
  assert.deepEqual(messages(prompts[0]),[['乙',url]]);
  await tick(10000);
  social.observe(line({content:url,channel_id:other}));
  await tick(2500);
  assert.equal(prompts.length,2);
  await tick(minute);
  social.observe(line({content:'别看它小，声音很大'}));
  social.observe(line({content:url}));
  await tick(2500);
  assert.deepEqual(messages(prompts[2]).slice(-2),[['甲','别看它小，声音很大'],['甲',url]]);
  await tick(minute);
  const stop=line({content:'小小鱼，别回啦！'});
  social.observe(stop);
  social.revise(room,stop.id);
  social.observe(line({content:url}));
  await tick(2500);
  assert.deepEqual(messages(prompts[3]),[['甲',url]]);
});

test('先发链接再说别看会取消尚未完成的主动判断，不影响直接点名',async t=>{
  const {social,line,tick,state,prompts,posts}=setup(t,{channels:[room]});
  const gate=Promise.withResolvers();
  state.answer=gate.promise;
  social.observe(line({content:'https://example.org'}));
  await tick(2500);
  social.observe(line({content:'鱼你别看'}));
  assert.equal(prompts[0].signal.aborted,true);
  gate.resolve({action:'text',value:'是什么？'});
  await tick(4*minute);
  social.observe(line({mentions:[{id:bot}],content:'<@'+bot+'> 你看看 https://example.org'}));
  await tick(3000);
  assert.equal(prompts.length,1);
  assert.deepEqual(posts,[]);
});

test('近期发言只取同一频道的三条已确认公开消息，撤回与十分钟过期生效',async t=>{
  const {social,line,tick,prompts,state,config}=setup(t,{channels:[room,other]});
  config.channels.push(other);
  state.answer={action:'silent'};
  const ids=[];
  for (const text of ['一','二','三','四']) {
    ids.push(line().id);
    social.confirmed(peer,room,ids.at(-1),text);
  }
  social.confirmed('dm:'+owner,room,line().id,'私信');
  social.confirmed('guild:'+guild+':'+other,other,line().id,'另一个讨论串');
  social.observe(line());
  await tick(2500);
  assert.deepEqual(prompts[0].task.data.你近期的发言,['二','三','四']);
  social.revise(room,ids[2]);
  await tick(minute);
  social.observe(line());
  await tick(2500);
  assert.deepEqual(prompts[1].task.data.你近期的发言,['二','四']);
  await tick(9*minute);
  social.observe(line());
  await tick(2500);
  assert.deepEqual(prompts[2].task.data.你近期的发言,[]);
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

test('群聊可附和、参与、引导、开启话题，冷却、重复拦截和无消息不唤醒仍有效',async t=>{
  const {social,line,tick,posts,prompts,state}=setup(t,{channels:[room]});
  for (const [action,value] of [['ack','哈哈哈'],['text','我喜欢海边'],['guide','那你们都喜欢什么时候去海边？'],['start','周末想吃点什么？']]) {
    state.answer={action,value};
    const count=posts.length;
    social.observe(line());
    await tick(2500);
    assert.equal(posts.length,count+1);
    assert.equal(posts.at(-1).text,value);
    assert.match(prompts.at(-1).text,/guide.*start/);
    social.confirmed(peer,room,line().id,value);
    social.observe(line());
    await tick(2500);
    assert.equal(posts.length,count+1);
    await tick(4*minute);
    assert.equal(prompts.length,count+1);
  }
  social.observe(line());
  await tick(2500);
  assert.equal(posts.length,4);
  await tick(30*minute);
  assert.equal(prompts.length,5);
});

test('群聊主动引导仍受发送内容限制和撤回约束',async t=>{
  const {social,line,tick,posts,state}=setup(t,{channels:[room]});
  for (const value of ['@everyone 出来玩','https://example.org','[[贴纸:海獭]]','字'.repeat(601)]) {
    state.answer={action:'guide',value};
    social.observe(line());
    await tick(2500);
    await tick(minute);
  }
  const gate=Promise.withResolvers();
  state.answer=gate.promise;
  const original=line();
  social.observe(original);
  await tick(2500);
  social.revise(room,original.id);
  gate.resolve({action:'start',value:'想吃什么？'});
  await tick(0);
  assert.deepEqual(posts,[]);
});

test('群聊冷却期保留紧随已确认消息的发言及可用表情，等新话题才判断，不消费个人反馈',async t=>{
  const {social,line,tick,state,prompts,posts}=setup(t,{channels:[room],feedback:true});
  state.answer={action:'text',value:'我最喜欢第一关。'};
  social.observe(line({content:'游戏真不错'}));
  await tick(2500);
  const msg=line().id;
  social.confirmed(peer,room,msg,posts[0].text);
  await tick(10000);
  social.observe(line({content:'我不同意，后半段才好玩'}));
  const reaction={message_id:msg,channel_id:room,guild_id:guild,user_id:owner,emoji:{name:'👍'}};
  social.reaction('MESSAGE_REACTION_ADD',reaction);
  social.reaction('MESSAGE_REACTION_ADD',{...reaction,user_id:other});
  social.reaction('MESSAGE_REACTION_REMOVE',{...reaction,user_id:other});
  await tick(2500);
  await tick(170000);
  assert.equal(prompts.length,1);
  state.answer={action:'silent'};
  social.observe(line({content:'那我们接着聊？'}));
  await tick(2500);
  const data=prompts.at(-1).task.data;
  assert.deepEqual(data.发言.map(row=>row.内容),['我不同意，后半段才好玩','那我们接着聊？']);
  assert.equal(data.发言[0].仅作背景,true);
  assert.equal(data.发言[0].在你近期第几条发言之后,1);
  assert.deepEqual(data.收到的表情,[{你的第几条发言:1,表情:'👍',来自:'成员1'}]);
  assert.doesNotMatch(JSON.stringify(data),/\d{17,20}/);
  assert.match(social.takeFeedback(peer,owner),/👍/);
  await tick(2*minute);
  social.observe(line({content:'下一局'}));
  await tick(2500);
  assert.deepEqual(messages(prompts.at(-1)),[['甲','下一局']]);
  assert.equal(prompts.at(-1).task.data.收到的表情,undefined);
});

test('撤回发言和未开启的表情反馈不进入冷却后的判断',async t=>{
  const {social,line,tick,state,prompts,posts}=setup(t,{channels:[room],feedback:false});
  social.observe(line());
  await tick(2500);
  const msg=line().id, reply=line({content:'已撤回'});
  social.confirmed(peer,room,msg,posts[0].text);
  social.observe(reply);
  social.reaction('MESSAGE_REACTION_ADD',{message_id:msg,channel_id:room,guild_id:guild,user_id:owner,emoji:{name:'👍'}});
  await tick(2*minute+1);
  social.revise(room,reply.id);
  await tick(minute);
  state.answer={action:'silent'};
  social.observe(line());
  await tick(2500);
  assert.equal(prompts.length,2);
  assert.doesNotMatch(JSON.stringify(prompts.at(-1).task.data),/已撤回|👍/);
});

test('群聊判断保留拒绝、隐私和链接边界，只列出已开启的表情和贴纸动作',async t=>{
  const {social,config,line,tick,prompts,posts,state}=setup(t,{channels:[room]});
  state.answer={action:'silent'};
  for (const enabled of [false,true]) {
    config.reactions=config.social.stickers=enabled;
    social.observe(line({content:'大家周末要一起玩吗？'}));
    await tick(2500);
    const {text,permission,task}=prompts.at(-1);
    assert.equal(permission,'off');
    assert.match(text,/JSON.*公开对话.*不透露私人资料/);
    assert.match(text,/别猜网页内容.*别看、别回或别参与.*silent.*不用表情或贴纸代替/);
    assert.match(text,/silent.*ack.*text.*guide.*start.*value.*600/);
    assert.equal(text.includes('可选 react'),enabled);
    assert.equal(text.includes('可选 sticker'),enabled);
    assert.deepEqual(task.data.贴纸,enabled?['早安']:[]);
    await tick(minute);
  }
  assert.equal(prompts.length,2);
  assert.deepEqual(posts,[]);
});

test('区分时间先后、直接引用、表情与不同发言人数，直接回复不额外唤醒，撤回清除关系',async t=>{
  const {social,line,tick,prompts,state}=setup(t,{channels:[room],feedback:true});
  state.answer={action:'silent'};
  const sent=line({author:{id:bot}});
  social.confirmed(peer,room,sent.id,'周末去哪？');
  await tick(5000);
  const direct=line({...replyTo(sent),content:'仅在直接会话里处理'});
  social.observe(direct);
  await tick(5000);
  assert.equal(prompts.length,0);
  social.reaction('MESSAGE_REACTION_ADD',{channel_id:room,guild_id:guild,message_id:sent.id,user_id:owner,emoji:{name:'👍'}});
  social.observe(line({author:{id:other,username:'甲'},content:'换个话题'}));
  await tick(1500);
  social.observe(line({content:'你看过这个吗？'}));
  social.observe(line({content:'对了'}));
  await tick(2500);
  const data=prompts[0].task.data;
  assert.deepEqual(data.发言.map(row=>row.距今秒数),[4,2,2]);
  assert.deepEqual(data.你的发言动态,[{第几条:1,距今秒数:14,此后窗口内发言人数:2}]);
  assert.deepEqual(data.明确回复,[{你的第几条发言:1,回复者:'成员2',距今秒数:9}]);
  assert.equal(data.收到的表情[0].来自,'成员2');
  assert.doesNotMatch(JSON.stringify(data),/仅在直接会话里处理|\d{17,20}/);
  social.revise(room,direct.id);
  await tick(minute);
  social.observe(line());
  await tick(2500);
  assert.equal(prompts.at(-1).task.data.明确回复,undefined);
});

test('点表情可选第一条，不选时仍点最后一条，越界、伪造 ID、非整数不执行',async t=>{
  const {social,line,tick,reactions,state,prompts}=setup(t,{channels:[room]});
  for (const target of [1,undefined,0,-1,3,1.5,'1',null,owner]) {
    const first=line({content:'考过啦！'}),last=line({content:'晚上吃什么？'});
    const before=reactions.length;
    state.answer={action:'react',value:'🎉',target};
    social.observe(first);social.observe(last);
    await tick(2500);
    if (target===1 || target===undefined) {
      assert.equal(reactions.length,before+1);
      assert.ok(reactions.at(-1).includes('/messages/'+(target===1?first:last).id+'/reactions/'));
    } else assert.equal(reactions.length,before);
    if (target===undefined) assert.match(prompts.at(-1).task.data.上次操作结果,/点表情.*Discord 确认/);
    await tick(4*minute);
  }
  assert.equal(prompts.length,9);
});

test('自主引用仅绑定正在投递的同会话，不触发普通表情解析，引用失败不转发到频道',async t=>{
  const {social,line,tick,run,state,config,controller,prompts}=setup(t,{channels:[room]});
  const bodies=[],otherMatches=[];
  let failure;
  run.handle.send=async msg=>{
    const m={...msg,account:bot,sessionId:state.session,deliveryId:'out'};
    for (const patch of [{sessionId:'other'},{peer:'dm:'+owner},{replyTo:room},{transient:true},{text:'其他'}])
      otherMatches.push(social.delivery({...m,...patch})?.reference);
    try {
      await deliver({post:async(path,{body})=>{
        bodies.push(body);
        if (failure) throw failure;
        return {id:line().id,channel_id:room};
      }},m,config,bot,controller.signal,undefined,undefined,
      {...social.delivery(m),reactions:true,confirmed:social.confirmed});
      return {status:'sent'};
    } catch {return {status:'delivery_failed'};}
  };
  state.answer={action:'text',target:1,value:'🎉'};
  for (const status of [0,404,503]) {
    failure=status?Object.assign(Error('private-provider-message'),{status}):undefined;
    const first=line({content:'考过啦！'});
    const before=bodies.length;
    social.observe(first);social.observe(line());
    await tick(2500);
    assert.equal(bodies.length,before+1);
    assert.deepEqual(bodies.at(-1).message_reference,{message_id:first.id,fail_if_not_exists:true});
    assert.deepEqual(bodies.at(-1).allowed_mentions,{parse:[],replied_user:false});
    assert.equal(bodies.at(-1).content,'🎉');
    assert.equal(social.notice(),status===404?'自主群聊投递失败':status?'自主群聊投递结果未知':'已自主参与群聊');
    await tick(4*minute);
  }
  assert.ok(otherMatches.every(v=>v===undefined));
  assert.match(prompts[1].task.data.上次操作结果,/文字已获 Discord 确认/);
  assert.equal(prompts[2].task.data.上次操作结果,'文字失败');
  assert.equal(social.takeResult(peer,state.session),'文字结果未知');
  assert.equal(social.takeResult(peer,state.session),undefined);
  assert.doesNotMatch(JSON.stringify(prompts),/private-provider-message/);
});

test('过期背景、撤回及失效的引用编号不能改回最新一条',async t=>{
  const {social,line,tick,run,state,posts,reactions}=setup(t,{channels:[room]});
  state.answer={action:'text',value:'我也想去'};
  social.observe(line());
  await tick(2500);
  social.confirmed(peer,room,line().id,'我也想去');
  await tick(1000);
  social.observe(line());
  await tick(3*minute);
  state.answer={action:'react',value:'👍',target:1};
  social.observe(line());
  await tick(2500);
  assert.equal(reactions.length,0);
  await tick(3*minute);
  const first=line();
  let reference;
  run.handle.send=async msg=>{
    const options=social.delivery({...msg,sessionId:state.session});
    social.revise(room,first.id);
    reference=options.reference;
    return {status:'delivery_failed'};
  };
  state.answer={action:'text',target:1,value:'恭喜'};
  social.observe(first);social.observe(line());
  await tick(2500);
  assert.equal(typeof reference,'function');
  assert.equal(reference(),undefined);
  assert.equal(posts.length,1);
  assert.equal(social.notice(),'自主群聊投递结果未知');
});

test('投递摘要限原会话、取一次、十分钟到期，换绑和断线清空，临时消息不产生摘要',async t=>{
  const {social,state,tick,controller}=setup(t);
  const m={peer,sessionId:state.session};
  const record=()=>social.delivery(m).outcome({format:'text',state:'sent',stickerFallback:true});
  assert.equal(social.delivery({...m,transient:true}),undefined);
  record();
  assert.equal(social.takeResult('dm:'+owner,state.session),undefined);
  assert.equal(social.takeResult(peer,'other'),undefined);
  assert.match(social.takeResult(peer,state.session),/贴纸未发送，改发文字.*确认/);
  assert.equal(social.takeResult(peer,state.session),undefined);
  record();await tick(10*minute);
  assert.equal(social.takeResult(peer,state.session),undefined);
  record();social.rebound();
  assert.equal(social.takeResult(peer,state.session),undefined);
  record();controller.abort();
  assert.equal(social.takeResult(peer,state.session),undefined);
});

test('主动点表情遭拒和网络异常分开记录，不发送错误详情或自动重试',async t=>{
  const {social,line,run,state,tick}=setup(t,{channels:[room]});
  state.answer={action:'react',value:'🎉'};
  let attempts=0;
  for (const status of [403,502]) {
    run.client.rest.put=async()=>{attempts++;throw Object.assign(Error('secret'),{status});};
    social.observe(line());
    await tick(2500);
    assert.equal(social.takeResult(peer,state.session),status===403?'点表情失败':'点表情结果未知');
    await tick(4*minute);
  }
  assert.equal(attempts,2);
});

test('关闭连接时正在判断的群聊任务也要收到取消信号',async t=>{
  const {social,state,controller,line,tick,prompts,posts}=setup(t,{channels:[room]});
  const gate=Promise.withResolvers();
  state.answer=gate.promise;
  social.observe(line());
  await tick(2500);
  controller.abort();
  gate.resolve({action:'text',value:'晚到的回复'});
  await tick(10);
  assert.equal(prompts[0].signal.aborted,true);
  assert.deepEqual(posts,[]);
});

test('网关恢复后不补发断线前的决定，不带旧投递结果，同时保留冷却和去重',async t=>{
  const {social,state,line,tick,prompts,posts}=setup(t,{channels:[room],feedback:true});
  const gate=Promise.withResolvers();
  const original=line({content:'旧话题'});
  social.confirmed(peer,room,line().id,'旧回复');
  const delivery=social.delivery({peer,sessionId:state.session});
  state.answer=gate.promise;
  social.observe(original);
  await tick(2500);
  social.disconnect();
  delivery.outcome({state:'sent',format:'text'});
  gate.resolve({action:'text',value:'不应补发'});
  await tick(10);
  assert.equal(prompts[0].signal.aborted,true);
  assert.equal(social.takeResult(peer,state.session),undefined);
  assert.deepEqual(posts,[]);
  social.observe(original);
  social.observe(line({content:'恢复后'}));
  await tick(2500);
  assert.equal(prompts.length,1);
  await tick(minute);
  state.answer={action:'silent'};
  social.observe(line({content:'现在呢'}));
  await tick(2500);
  assert.deepEqual(messages(prompts[1]),[['甲','恢复后'],['甲','现在呢']]);
  assert.deepEqual(prompts[1].task.data.你近期的发言,[]);
});

test('晚到的主动投递返回值不会在重连后写回状态或回执',async t=>{
  const {social,state,line,tick,run}=setup(t,{channels:[room]});
  const gate=Promise.withResolvers();
  let outbound;
  run.handle.send=async(msg,options)=>{outbound=options;return gate.promise;};
  social.observe(line());
  await tick(2500);
  social.disconnect();
  gate.resolve({status:'sent'});
  await tick(1);
  assert.equal(outbound.signal.aborted,true);
  assert.equal(social.notice(),'');
  assert.equal(social.takeResult(peer,state.session),undefined);
});
