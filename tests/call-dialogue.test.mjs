import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AudioReceiveStream,EndBehaviorType } from '@discordjs/voice';
import { createDialogue,judgeFloor,playReply,speechParts,validateDialogue,topicTimer,suggestTopic } from '../call-dialogue.mjs';

const owner='100000000000000001',friend='100000000000000002';
const dialogue=()=>createDialogue(new Set([owner,friend]));

test('连续发言在各自的 Discord 音轨上等待，停两秒仍为同一轮',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const mic = duration => {
    const stream=new AudioReceiveStream({end:{behavior:EndBehaviorType.AfterSilence,duration}});
    const packets=[];
    stream.on('data',packet=>packets.push(packet[0]));
    stream.push(Buffer.from([1]));
    return {stream,packets};
  };
  const first=mic(2400),second=mic(2400),stop=mic(800);
  t.mock.timers.tick(2000);
  await tick();
  assert.equal(stop.stream.readableEnded,true);
  first.stream.push(Buffer.from([3]));
  t.mock.timers.tick(500);
  await tick();
  assert.equal(second.stream.readableEnded,true);
  assert.equal(first.stream.readableEnded,false);
  t.mock.timers.tick(2000);
  await tick();
  assert.equal(first.stream.readableEnded,true);
  assert.deepEqual(first.packets,[1,3]);
  assert.deepEqual(second.packets,[1]);
});

test('打断配置向后兼容，拒绝未选择模型和异常停顿值',()=>{
  validateDialogue({});
  validateDialogue({callInterrupt:'auto',callJudge:'ds',callPauseMs:3500});
  assert.throws(()=>validateDialogue({callInterrupt:'auto'}),/判断模型/);
  assert.throws(()=>validateDialogue({callInterrupt:'yes'}),/打断方式/);
  assert.throws(()=>validateDialogue({callPauseMs:90000}),/间隔/);
});

test('判定只接受三个完整结果，超时、调用失败、工具请求、过期结果均不让话',async()=>{
  const controller=new AbortController();
  const ask=(chat,ms)=>judgeFloor({llm:{chat}},'ds',{},controller.signal,ms);
  for(const action of ['YIELD','FINISH','KEEP'])
    assert.equal(await ask(async input=>{
      assert.equal(input.model,'ds');
      assert.equal(input.tools,undefined);
      return {text:' '+action+' '};
    }),action);
  for (const result of [{text:'YIELD because'},{text:'YIELD',finish_reason:'length'},{text:'FINISH',toolCalls:[{}]},{}])
    assert.equal(await ask(async()=>result),undefined);
  assert.equal(await ask(async()=>{throw Error('offline');}),undefined);
  assert.equal(await ask(async()=>{await delay(50);return {text:'YIELD'};},5),undefined);
  const late=Promise.withResolvers();
  const pending=ask(()=>late.promise);
  controller.abort();
  late.resolve({text:'YIELD'});
  assert.equal(await pending,undefined);
});

test('多人判断按阵容内编号区分成员，不传账号，限制上下文长度和时间',t=>{
  t.mock.timers.enable({apis:['Date'],now:100});
  const chat=dialogue();
  for(let i=0;i<10;i++) chat.remember(owner,'第'+i+'句');
  const state={parts:['好。','昨天去散步。','然后呢？'],index:1,sender:owner};
  const snapshot=()=>chat.snapshot(state,friend,'小王，你来吗？',['鱼宝']);
  const details=snapshot();
  assert.equal(details.正在回答,'成员1');
  assert.equal(details.开口者,'成员2');
  assert.equal(details.当前句,'昨天去散步。');
  assert.equal(details.近期发言.length,6);
  assert.ok(!JSON.stringify(details).includes(owner));
  t.mock.timers.tick(91000);
  assert.equal(snapshot().近期发言.length,0);
  chat.ended({...state,completed:1});
  t.mock.timers.tick(301000);
  assert.equal(chat.annotate('新话题'),'新话题');
});

function fixture() {
  const turn={sender:owner,roster:{dialogue:dialogue()},trace:{}};
  const played=[];
  const args={turn,text:'我去散步了。看到了一只小狗！你猜怎么了？',model:'ds',
    signal:new AbortController().signal,step(){},synthesize:async data=>({data}),
    play:async data=>{played.push(data);}};
  return {turn,played,args};
}

test('说完当前句后停，只提示一次未说完的部分，不自动重播',async()=>{
  const {args,played,turn}=fixture();
  const done=await playReply({...args,play:async data=>{
    played.push(data);
    turn.playback.finish=true;
  }});
  assert.equal(done,false);
  assert.deepEqual(played,['我去散步了。']);
  const text=turn.roster.dialogue.annotate('你说');
  assert.match(text,/尚未开讲":"看到了一只小狗！你猜怎么了？/);
  assert.equal(turn.roster.dialogue.annotate('继续'),'继续');
  assert.equal(dialogue().annotate('继续'),'继续');
});

test('立即让话取消预合成，标记中断位置，未开启自主判断时仍整段合成',async()=>{
  const {args,turn}=fixture();
  let synthCount=0,cancelled=false;
  assert.equal(await playReply({...args,synthesize:async (data,signal)=>{
    if (++synthCount===2) return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{
      cancelled=true;reject(signal.reason);
    }));
    return {data};
  },play:async (_,signal)=>{turn.playback.stop.abort();signal.throwIfAborted();}}),false);
  assert.equal(cancelled,true);
  assert.match(turn.roster.dialogue.annotate('回来啦'),/中途停下的片段":"我去散步了。/);
  assert.deepEqual(speechParts(args.text,false),[args.text]);
  assert.equal(speechParts('嗯。'.repeat(1000),true).length,24);
});

test('合成失败不会重播已经播出的句子，挂断期间不保留续接提示',async()=>{
  const {args,turn,played}=fixture();
  await assert.rejects(playReply({...args,synthesize:async data=>{
    if(data.startsWith('看到')) throw Error('TTS');
    return {data};
  }}),/TTS/);
  assert.equal(turn.trace.failedStage,'tts');
  assert.deepEqual(played,['我去散步了。']);
  const controller=new AbortController();
  await assert.rejects(playReply({...args,signal:controller.signal,play:async(_,signal)=>{
    controller.abort();signal.throwIfAborted();
  }}),{name:'AbortError'});
  assert.equal(turn.roster.dialogue.annotate('回来了'),'回来了');
});

test('主动话题只在聊过后尝试一次，任意发言、换人或挂机取消等待，连续尝试有冷却期',t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const fired=[];
  const timer=topicTimer(item=>fired.push(item));
  const tick=ms=>t.mock.timers.tick(ms);
  timer.schedule(15);
  tick(100000);
  assert.deepEqual(fired,[]);
  timer.afterReply('a',15);
  tick(14999);
  timer.cancel();
  tick(15000);
  assert.deepEqual(fired,[]);
  timer.afterReply('b',15);
  tick(15000);
  assert.deepEqual(fired,['b']);
  timer.afterReply('c',15);
  tick(179999);
  assert.deepEqual(fired,['b']);
  tick(1);
  tick(900000);
  assert.deepEqual(fired,['b','c']);
  timer.afterReply('d',30);
  timer.schedule(0);
  timer.schedule(15);
  tick(900000);
  assert.deepEqual(fired,['b','c']);
  validateDialogue({callTopicSeconds:0});
  assert.throws(()=>validateDialogue({callTopicSeconds:1}),/等待时间/);
});

test('主动话题使用明确的通话会话和人格，关闭工具权限，允许安静，取消后不播',async()=>{
  const controller=new AbortController();
  let answer='你喜欢夏天吗？';
  const sessions={transientTaskData:true,runTransient:async input=>{
    assert.equal(input.permission,'off');
    assert.equal(input.sessionId,'call-session');
    assert.equal(input.persona,'鲸鲸');
    assert.equal(input.task.data.在场人数,2);
    return answer;
  }};
  const run=()=>suggestTopic({sessions},'call-session','鲸鲸',2,controller.signal);
  assert.equal(await run(),answer);
  for (answer of ['SKIP',' skip。','', '过长'.repeat(122),'第一句\n第二句']) assert.equal(await run(),undefined);
  answer='迟到的话题';
  const late=run();
  controller.abort();
  await assert.rejects(late,{name:'AbortError'});
});
