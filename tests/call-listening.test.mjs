import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallContext } from '../call-address.mjs';
import { createDialogue } from '../call-dialogue.mjs';
import { listeningChoice, naturalListening } from '../call-listening.mjs';
import { socialDefaults } from '../social.mjs';

const sticker='100000000000000001';
function setup() {
  const sender='100000000000000002';
  const dialogue=createDialogue([sender]);
  const roster={context:createCallContext(dialogue),dialogue,capturing:new Set()};
  const posts=[],steps=[];
  const state={current:true,paused:false,send:true};
  const client={user:{},rest:{post:async(path,{body})=>{
    posts.push({path,body});
    if (state.failure) throw state.failure;
    return {id:sticker,channel_id:state.destination??'room'};
  }}};
  const channel={id:'room',permissionsFor:()=>({has:()=>state.send}),
    guild:{stickers:{cache:new Map([[sticker,{id:sticker,name:'海獭'}]])}}};
  const turn={sender,roster,at:Date.now(),signal:new AbortController().signal};
  const config={social:{...socialDefaults,naturalListening:true,stickers:true}};
  const call={channel,queue:[],roster};
  const run=(ask,heard='今天好多事',names=[],lead)=>naturalListening({turn,call,config,client,heard,names,ask,lead,
    current:()=>state.current,paused:()=>state.paused,step:s=>steps.push(s)});
  return {roster,turn,config,run,posts,state,steps,call};
}

test('轻声短句由人格生成，拒绝动作标记、多行、长段、链接和任意频道文字',()=>{
  const allow=new Map([['海獭',sticker]]);
  for (const value of ['哎哟喂','这么巧呀！','噗哈哈','唔……'])
    assert.deepEqual(listeningChoice({action:'ack',value}),{action:'ack',text:value});
  for (const value of ['','[笑]','（叹气）','嗯\n哼','<@123>','https://a','长'.repeat(17),{}])
    assert.equal(listeningChoice({action:'ack',value}),undefined);
  for (const value of ['🐾🐾','<@123>','你好','@everyone'])
    assert.equal(listeningChoice({action:'emoji',value},true,allow),undefined);
  assert.equal(listeningChoice({action:'emoji',value:'🐾'},false,allow),undefined);
  assert.equal(listeningChoice({action:'sticker',value:'未知'},true,allow),undefined);
  assert.equal(listeningChoice({action:'sticker',value:'海獭'},true,allow).sticker,sticker);
});

test('沉默不触发发言，短背景只取一次，隔离判断使用成员编号，失效返回正常聊天',async()=>{
  const {roster,turn,run,posts}=setup();
  assert.equal(await run(()=>({action:'silent'})),true);
  assert.equal(posts.length,0);
  const recent=roster.dialogue.listening(turn.sender,'继续');
  assert.deepEqual(recent.近期发言,[['成员1','今天好多事']]);
  assert.ok(!JSON.stringify(recent).includes(turn.sender));
  assert.match(roster.context.take('然后呢'),/今天好多事/);
  assert.doesNotMatch(roster.context.take('再然后呢'),/今天好多事/);
  for (const ask of [()=>({action:'reply'}),()=>null,()=>({action:'???'}),()=>{throw Error();}])
    assert.equal(await run(ask),false);
});

test('有人继续开口或换人时立刻放弃未决判断，模型不响应取消也不阻塞、不补发',async()=>{
  for (const changed of [false,true]) {
    const {run,state,turn,posts,roster,config}=setup();
    config.social.callGestures=true;
    const gate=Promise.withResolvers();
    const pending=run(()=>gate.promise);
    state.current=!changed;
    turn.listening.abort();
    assert.equal(await pending,true);
    gate.resolve({action:'emoji',value:'🐾'});
    await Promise.resolve();
    assert.equal(posts.length,0);
    assert.equal(roster.context.take('继续').includes('今天好多事'),!changed);
  }
});

test('文字区手势需额外授权，暂停、缺权限、关闭贴纸和免打扰都不能绕过',async()=>{
  for (const mode of ['off','paused','permission','stickers','quiet','midway','ok']) {
    const {run,config,state,posts}=setup();
    config.social.callGestures=mode!=='off';
    state.paused=mode==='paused';
    state.send=mode!=='permission';
    config.social.stickers=mode!=='stickers';
    if (mode==='quiet') {
      const h=new Date().getHours();
      config.social.from=h<12?'00:00':'12:00';
      config.social.to=h<12?'12:00':'00:00';
    }
    await run((peer,prompt,data)=>{
      if (mode==='midway') state.paused=true;
      assert.equal(data.贴纸.length,Number(['ok','midway'].includes(mode)));
      return {action:'sticker',value:'海獭'};
    });
    assert.equal(posts.length,Number(mode==='ok'),mode);
    if (posts.length) {
      assert.equal(posts[0].path,'/channels/room/messages');
      assert.deepEqual(posts[0].body.sticker_ids,[sticker]);
      assert.equal(posts[0].body.content,undefined);
    }
  }
});

test('自然倾听记录谁接谁的话、已播出的部分和时间，换人或过期不沿用',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const a='100000000000000011',b='100000000000000012';
  const dialogue=createDialogue([a,b]);
  dialogue.remember(a,'你今晚玩吗？');
  t.mock.timers.tick(2000);
  dialogue.remember(b,'今晚要加班。');
  dialogue.ended({sender:b,parts:['辛苦啦。','还没播出'],completed:1,index:1});
  t.mock.timers.tick(1500);
  const data=dialogue.listening(a,'那大家周日呢？',['小小鱼','鱼宝']);
  assert.equal(data.通话类型,'多人');
  assert.equal(data.开口者,'成员1');
  assert.deepEqual(data.你的称呼,['小小鱼','鱼宝']);
  assert.deepEqual(data.近期发言,[
    {发言人:'成员1',内容:'你今晚玩吗？',距今秒数:3},
    {发言人:'成员2',内容:'今晚要加班。',距今秒数:1},
    {发言人:'你',内容:'辛苦啦。',距今秒数:1,接续谁的发言:'成员2'}
  ]);
  assert.doesNotMatch(JSON.stringify(data),/\d{17,20}|还没播出/);
  assert.deepEqual(dialogue.listening(a,'继续').近期发言.at(-1),['鲸鲸','辛苦啦。']);
  t.mock.timers.tick(90000);
  assert.deepEqual(dialogue.listening(a,'继续',[]).近期发言,[]);
  dialogue.remember(a,'旧话题');
  dialogue.clear();
  assert.deepEqual(dialogue.listening(a,'继续',[]).近期发言,[]);
});

test('朋友互聊、报点、打趣、开放邀请和一对一自语仍由同一次自然倾听判断',async()=>{
  for (const [group,heard,action] of [
    [true,'你今晚玩吗？','silent'],[true,'左边两个，别出去！','silent'],
    [true,'你这波是在给对面送礼吧','silent'],[true,'大家觉得接下来去哪？','reply'],
    [true,'大家觉得接下来去哪？','silent'],[true,'刚才那局太有意思了','reply'],
    [false,'我钥匙放哪来着……','silent'],[false,'那你觉得明天呢？','reply']
  ]) {
    const {run,roster,turn,posts}=setup();
    const friend='100000000000000033';
    if (group) {
      roster.dialogue=createDialogue([turn.sender,friend]);
      roster.dialogue.remember(friend,'我刚下班。');
    }
    const tasks=[];
    const handled=await run((peer,prompt,data)=>{tasks.push({prompt,data});return {action};},heard,['鱼宝']);
    assert.equal(tasks.length,1);
    assert.equal(handled,action==='silent');
    const [{prompt,data}]=tasks;
    assert.equal(data.通话类型,group?'多人':'一对一');
    assert.deepEqual(data.你的称呼,['鱼宝']);
    assert.equal(data.刚听到,heard);
    assert.match(prompt,/不替人回答/);
    assert.match(prompt,/游戏报点/);
    assert.match(prompt,/问大家也包括你/);
    assert.match(prompt,/自言自语/);
    assert.equal(posts.length,0);
    assert.doesNotMatch(JSON.stringify(data),/\d{17,20}/);
  }
});

test('自然倾听发出的文字区反馈也保留接续对象，发起的主动话题没有指定受众',async()=>{
  const {run,roster,turn,config}=setup();
  config.social.callGestures=true;
  await run(()=>({action:'emoji',value:'🐾'}));
  const snapshot=()=>roster.dialogue.listening(turn.sender,'然后呢',[]).近期发言.at(-1);
  assert.equal(snapshot().接续谁的发言,'成员1');
  roster.dialogue.ended({parts:['今天聊什么？'],completed:1,index:0});
  assert.equal(snapshot().发言人,'你');
  assert.ok(!Object.hasOwn(snapshot(),'接续谁的发言'));
});

test('引导讨论和另起话题使用同一次判断，已播内容可接续，没播完不当作已说',async()=>{
  for (const action of ['guide','start']) for (const done of [true,false]) {
    const {roster,run,steps}=setup();
    const value='如果有一张免费机票，你们想去哪？';
    const played=[],prompts=[];
    const handled=await run((peer,prompt)=>{
      prompts.push(prompt);
      return {action,value};
    },'好久没旅行了',[],text=>{
      played.push(text);
      roster.dialogue.ended({aside:true,parts:[text],completed:Number(done),index:0});
      return done;
    });
    assert.equal(handled,true);
    assert.equal(prompts.length,1);
    assert.match(prompts[0],/guide.*start/);
    assert.deepEqual(played,[value]);
    assert.ok(steps.includes(action==='guide'?'自然倾听 · 引导讨论':'自然倾听 · 开启话题'));
    const context=roster.context.take('冰岛');
    assert.equal(context.includes(value),done);
    assert.match(context,/好久没旅行了/);
  }
});

test('主动带话题不绕过暂停、等待、免打扰或新发言，也不重复已说过的话',async()=>{
  for(const mode of ['paused','waiting','quiet','abort','midway','repeat','failure']) {
    const {roster,turn,call,run,state,config}=setup();
    const value='大家平时都玩什么？';
    const played=[];
    if(mode==='paused') state.paused=true;
    if(mode==='waiting') call.waiting=true;
    if(mode==='quiet') {
      const early=new Date().getHours()<12;
      config.social.from=early?'00:00':'12:00';
      config.social.to=early?'12:00':'00:00';
    }
    if(mode==='repeat') roster.dialogue.remember(null,value);
    const handled=await run(()=>{
      if(mode==='abort') turn.listening.abort();
      if(mode==='midway') state.paused=true;
      return {action:'start',value};
    },'下班咯',[],text=>{
      if(mode==='failure') throw Error('TTS');
      played.push(text);
      return true;
    });
    assert.equal(handled,true);
    assert.deepEqual(played,[],mode);
    assert.doesNotMatch(roster.context.take('然后'),/大家平时/);
  }
});

test('只接受短口语作为引导或开场，异常格式不转成正式回复',()=>{
  for(const action of ['guide','start']) {
    for (const value of [null,'',{},'鲸'.repeat(121),'两行\n语音','<@123>','@everyone','https://example.org','成员2来聊聊','[[贴纸:你好]]'])
      assert.deepEqual(listeningChoice({action,value}),{action:'silent'});
    assert.deepEqual(listeningChoice({action,value:'  聊聊周末吧  '}),{action,text:'聊聊周末吧'});
  }
});

test('正式回应沿用判断时的发言窗口，跨过期边界也能接上她的提问，仅携带一次',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1800000000000});
  const {run,turn,roster}=setup();
  const value='你们最喜欢哪一关？';
  await run(()=>({action:'guide',value}),'游戏通关啦',[],text=>{
    roster.dialogue.ended({aside:true,sender:turn.sender,parts:[text],completed:1,index:0});
    return true;
  });
  t.mock.timers.tick(70000);
  assert.match(JSON.stringify(roster.dialogue.background()),/游戏通关啦.*你们最喜欢/);
  t.mock.timers.tick(19000);
  let judged;
  assert.equal(await run((peer,prompt,data)=>{
    judged=data;
    t.mock.timers.tick(1500);
    return {action:'reply'};
  },'最后一关！'),false);
  assert.deepEqual(judged.近期发言.map(line=>line.内容),['游戏通关啦',value]);
  assert.doesNotMatch(JSON.stringify(judged),/\d{17,20}/);
  assert.match(roster.context.take('最后一关！',undefined,turn.listeningBackground),/游戏通关啦.*你们最喜欢.*最后一关/s);
  assert.deepEqual(roster.dialogue.listening(turn.sender,'继续').近期发言,[]);
  assert.equal(roster.context.take('第二次'),'【语音通话】第二次');
});

test('同一窗口只保留六个片段和每条末尾四百字，正式历史不重复灌入',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1800000000000});
  const {run,turn,roster,config}=setup();
  config.social.callGestures=true;
  for (let i=0;i<6;i++) await run(()=>({action:'silent'}),'第'+i+'句');
  await run(()=>({action:'emoji',value:'🐾'}),'旧开头'+'哈'.repeat(400)+'句尾');
  const recent=roster.dialogue.listening(turn.sender,'然后呢').近期发言;
  const pending=roster.dialogue.background();
  assert.equal(recent.length,6);
  assert.deepEqual(recent.map(([,text])=>text),pending.map(line=>line.原话??line.你当时的回应));
  const first=roster.context.take('然后呢');
  assert.match(first,/第2句.*第5句.*句尾.*🐾/s);
  assert.doesNotMatch(first,/第1句|旧开头/);
  assert.equal(roster.context.take('再然后呢'),'【语音通话】再然后呢');
  assert.equal(roster.dialogue.listening(turn.sender,'继续').近期发言.length,6);
  await run(()=>({action:'silent'}),'已过期');
  t.mock.timers.tick(90000);
  assert.equal(roster.context.take('现在'),'【语音通话】现在');
});

test('多人判断异常、无结果、未知动作或超时都旁听，明确 reply 正常通过',async t=>{
  const deadline=new AbortController();
  t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,2500);return deadline.signal;});
  const {turn,run,steps,roster,posts}=setup();
  roster.dialogue=createDialogue([turn.sender,'100000000000000033']);
  roster.context=createCallContext(roster.dialogue);
  assert.equal(await run(()=>({action:'reply'})),false);
  const late=Promise.withResolvers();
  for (const ask of [()=>{throw Error();},()=>null,()=>({action:'unknown'}),()=>{deadline.abort();return late.promise;}]) {
    assert.equal(await run(ask,'往右走'),true);
    assert.equal(steps.at(-1),'自然倾听 · 判断不可用，继续听');
  }
  late.resolve({action:'reply'});
  await Promise.resolve();
  assert.equal(posts.length,0);
  assert.equal(roster.context.take('接着').match(/往右走/g).length,4);
});

test('游戏报点时旁听或发文字区反馈均保留提示，下一次正式回答只拿一次',async()=>{
  const {turn,roster,run,config,posts}=setup();
  config.social.callGestures=true;
  roster.dialogue.ended({parts:['暂停的故事'],completed:0,index:0,sender:turn.sender});
  const tasks=[];
  for(const action of ['silent','emoji','reply']){
    const handled=await run((peer,prompt,data)=>{
      tasks.push({prompt,data});
      return {action,value:'🐾'};
    },action==='reply'?'刚才讲到哪了':'左边有人');
    assert.equal(handled,action!=='reply');
  }
  assert.equal(tasks.length,3);
  assert.equal(posts.length,1);
  for(const {prompt,data} of tasks){
    assert.match(prompt,/话题变了可以放下/);
    assert.equal(data.你有未说完的话.原先回答,'成员1');
    assert.doesNotMatch(JSON.stringify(data),/暂停的故事/);
  }
  assert.match(roster.dialogue.annotate('继续'),/暂停的故事/);
  assert.equal(roster.dialogue.annotate('继续'),'继续');
  roster.dialogue.clear();
});

test('自然倾听只判断一次，暂停时收起引导、表情和贴纸，保留语音与隐私限制',async()=>{
  for (const paused of [true,false]) {
    const {run,state,config,posts}=setup();
    state.paused=paused;
    config.social.callGestures=true;
    const tasks=[];
    await run((peer,prompt,data)=>{
      tasks.push({prompt,data});
      return {action:'silent'};
    },'大家想去哪？',[],()=>true);
    assert.equal(tasks.length,1);
    const [{prompt,data}]=tasks;
    assert.match(prompt,/全房可听.*不透露私人信息.*不念成员编号.*不假装看见画面/);
    assert.match(prompt,/JSON.*silent.*reply.*ack.*value.*16/);
    for (const action of ['guide','start','emoji','sticker']) assert.equal(prompt.includes(action),!paused);
    if (!paused) assert.match(prompt,/120.*不用工具.*未入通话的人也可能看到/);
    assert.deepEqual(data.贴纸,paused?[]:['海獭']);
    assert.deepEqual(posts,[]);
  }
});

test('文字区手势按本房回执记录，拒绝或未确认不写成成功，只在下一次倾听反馈',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  for (const mode of ['ok','wrong','timeout','denied','expired']) {
    const {state,run,config,roster,posts}=setup();
    config.social.callGestures=true;
    if (mode==='wrong') state.destination='different';
    if (mode==='denied' || mode==='timeout') state.failure=Object.assign(Error('secret'),{status:mode==='denied'?403:504});
    await run(()=>({action:'emoji',value:'🐾'}));
    const ok=mode==='ok'||mode==='expired';
    assert.equal(roster.context.take('继续').includes('🐾'),ok);
    if (mode==='expired') t.mock.timers.tick(90000);
    const results=[];
    for (let i=0;i<2;i++) await run((peer,text,data)=>{
      results.push(data.上次文字区操作结果);
      return {action:'silent'};
    });
    assert.deepEqual(results,[mode==='expired'?undefined:mode==='ok'?'表情已获 Discord 确认':
      mode==='denied'?'表情失败':'表情结果未知',undefined]);
    assert.equal(posts.length,1);
  }
});
