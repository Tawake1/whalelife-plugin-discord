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
  const reasons=[];
  const ask=(chat,ms)=>judgeFloor({llm:{chat}},'ds',{},controller.signal,ms,r=>reasons.push(r));
  for(const action of ['YIELD','FINISH','KEEP'])
    assert.equal(await ask(async input=>{
      assert.equal(input.model,'ds');
      assert.equal(input.max_tokens,512);
      assert.equal(input.tools,undefined);
      return {text:' '+action+' '};
    }),action);
  for (const result of [{text:'',finish_reason:'length'},{text:'YIELD because'},{text:'YIELD',finish_reason:'length'},{text:'FINISH',toolCalls:[{}]},{}])
    assert.equal(await ask(async()=>result),undefined);
  assert.equal(await ask(async()=>{throw Error('offline');}),undefined);
  assert.equal(await ask(async()=>{await delay(50);return {text:'YIELD'};},5),undefined);
  const late=Promise.withResolvers();
  const pending=ask(()=>late.promise);
  controller.abort();
  late.resolve({text:'YIELD'});
  assert.equal(await pending,undefined);
  assert.deepEqual(reasons,['YIELD','FINISH','KEEP','truncated','invalid','truncated','invalid','invalid','error','timeout','cancelled']);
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

test('立即让话取消预合成，标记中断位置，明确喊停的短回复仍整段合成',async()=>{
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

test('自然倾听只读打断时间与原回答对象，不泄露未播原文或消耗正式提示',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const chat=dialogue();
  t.after(()=>chat.clear());
  const state={sender:friend,parts:['播完的开头','停在这句','未播结局'],completed:1,index:1};
  const listen=()=>chat.listening(owner,'接着呢？',['鱼宝']);
  chat.ended(state);
  t.mock.timers.tick(3100);
  const data=listen();
  assert.deepEqual(data.你有未说完的话,{原先回答:'成员2',距今秒数:3});
  assert.doesNotMatch(JSON.stringify(data),/停在这句|未播结局|\d{17,20}/);
  assert.equal(data.近期发言.at(-1).内容,'播完的开头');
  data.你有未说完的话.原先回答='已改写';
  assert.equal(chat.listening(owner,'只选工具').你有未说完的话,undefined);
  assert.equal(chat.snapshot(state,owner,'接话',[]).你有未说完的话,undefined);
  t.mock.timers.tick(90000);
  assert.deepEqual(listen().近期发言,[]);
  assert.equal(listen().你有未说完的话.原先回答,'成员2');
  const text=chat.annotate('刚才讲到哪了？',owner);
  assert.match(text,/成员2.*停在这句.*未播结局/);
  assert.equal(chat.annotate('下一轮'),'下一轮');
  assert.equal(listen().你有未说完的话,undefined);
});

test('说完、恰好五分钟、换人或挂断，均不再提示未播内容',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const chat=dialogue();
  const state={parts:['故事'],sender:owner,index:0,completed:0};
  const peek=()=>chat.listening(friend,'问句',[]).你有未说完的话;
  chat.ended({...state,completed:1});
  assert.equal(peek(),undefined);
  chat.ended(state);
  t.mock.timers.tick(299999);
  assert.equal(peek().距今秒数,299);
  t.mock.timers.tick(1);
  assert.equal(peek(),undefined);
  assert.equal(chat.annotate('新话题'),'新话题');
  chat.ended(state);
  chat.clear();
  chat.ended(state);
  assert.equal(peek(),undefined);
  assert.equal(chat.annotate('换人'),'换人');
});

test('安静后只判断一次，提示跳过无人回应的邀请或问题，限制多人话题范围',async()=>{
  const requests=[];
  const ctx={sessions:{transientTaskData:true,runTransient:async input=>{
    requests.push(input);
    return 'SKIP';
  }}};
  assert.equal(await suggestTopic(ctx,'session','quiet',2,new AbortController().signal),undefined);
  assert.equal(requests.length,1);
  const [{text,permission,persona,task}]=requests;
  assert.equal(permission,'off');
  assert.equal(persona,'quiet');
  assert.equal(task.data.在场人数,2);
  assert.match(text,/单行.*240.*离开.*安静.*正忙.*SKIP/);
  assert.match(text,/提问或邀请还没人回应.*SKIP.*共同谈过.*不透露私聊内容/);
});

test('长回复在两种模式下都能提早出声，只细分第一个长句，保留数字和短句',()=>{
  const start='说起来我有个新发现：';
  const rest='那家店周末也开始营业了，我们这次终于不用特意请假过去啦。';
  const another='还有个特别重要的消息，之前限量发售的小饼干这次也能买到了！';
  for (const smart of [true,false]) {
    assert.deepEqual(speechParts(start+rest+another,smart),[start,rest,another]);
    assert.deepEqual(speechParts('嗯，好的！',smart),['嗯，好的！']);
    for (const text of ['嗯，'+'好'.repeat(40),'出发时间暂定明天上午10:35'+'左右'.repeat(13),'不'.repeat(100)]) {
      assert.deepEqual(speechParts(text,smart),[text]);
    }
    const long=start+rest+'你好。'.repeat(100);
    const parts=speechParts(long,smart);
    assert.equal(parts.length,24);
    assert.equal(parts.join(''),long);
  }
});

test('首段边播边取下一段，最多提前一段，播放结束或打断都清理流',async()=>{
  for (const mode of ['done','FINISH','YIELD','hangup','failure']) {
    const {args,turn,played}=fixture();
    const prepared=[];
    const parent=new AbortController();
    let closed=0;
    const run=playReply({...args,signal:parent.signal,
      synthesizeFirst:async (text,signal)=>({
        stream:(async function*(){yield text;signal.throwIfAborted();})(),
        close:async()=>{closed++;}
      }),
      synthesize:async (data,signal)=>{
        prepared.push({data,signal});
        if (mode!=='done') return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
        return {data};
      },
      play:async (data,signal)=>{
        if (typeof data==='string') return played.push(data);
        assert.equal(prepared.length,1);
        assert.equal(prepared[0].data,'看到了一只小狗！');
        for await (const chunk of data) {
          played.push(chunk);
          if (mode==='FINISH') {
            turn.playback.finish=true;
            assert.equal(prepared[0].signal.aborted,true);
            assert.equal(signal.aborted,false);
          }
          if (mode==='YIELD') turn.playback.stop.abort();
          if (mode==='hangup') parent.abort();
          if (mode==='failure') throw Error('lost');
        }
      }
    });
    if (mode==='hangup') await assert.rejects(run,{name:'AbortError'});
    else if (mode==='failure') await assert.rejects(run,/lost/);
    else assert.equal(await run,mode==='done');
    assert.equal(closed,1);
    assert.equal(prepared.length,mode==='done'?2:1);
    assert.equal(prepared[0].signal.aborted,true);
    assert.equal(played.join(''),mode==='done'?args.text:'我去散步了。');
  }
});

test('首包无效时不启动播放器，不预取，合成错误标记不变',async()=>{
  const {args,turn,played}=fixture();
  await assert.rejects(playReply({...args,synthesizeFirst:async()=>{throw Error('invalid MP3');},
    synthesize:()=>assert.fail('prefetch')}),/invalid MP3/);
  assert.equal(turn.trace.failedStage,'tts');
  assert.deepEqual(played,[]);
});
