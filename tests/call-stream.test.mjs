import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import OpusScript from 'opusscript';
import { recordSpeech } from '../call-media.mjs';
import { createCalls } from '../calls.mjs';
import { hearAudio } from '../voice.mjs';

const owner='100000000000000001', friend='100000000000000002', roomId='100000000000000010';
const guests=[friend,'100000000000000003','100000000000000004','100000000000000005'];

// Encode deterministic mixtures, including a continuously voiced track with no
// break in the Discord packet stream. Time advances by 20 ms per packet.
function microphone(t) {
  const codec=new OpusScript(16000,1,OpusScript.Application.VOIP);
  t.after(()=>codec.delete());
  let n=0,seed=5;
  return (count,voice=false,fan=true)=>Array.from({length:count},()=>{
    const pcm=Buffer.alloc(640);
    for (let i=0;i<320;i++,n++) {
      const a=n*Math.PI*2/16000;
      const noise=600*Math.sin(94*a)+200*((seed=seed*16807%2147483647)/2147483647*2-1)+240*Math.sin(188*a);
      const speech=Math.abs(Math.sin(n*Math.PI/(14*320)))*(2700*Math.sin(168*a)+1600*Math.sin(336*a)+1500*Math.sin(504*a));
      pcm.writeInt16LE(Math.round((fan?noise:0)+(voice?speech:0)),i*2);
    }
    return codec.encode(pcm,320);
  });
}

async function until(check) {
  for(let i=0;i<100;i++) { if(check()) return; await tick(); }
  assert.fail('未收到预期的通话事件');
}

function monitoring(pause=1600,mode='balanced') {
  const events={started:0,noise:0,audio:[],fallback:false};
  return {events,hooks:{mode,onVoice(){events.started++;return pause;},
    onAudio(wav){events.audio.push(wav);},onNoise(){events.noise++;},onFallback(){events.fallback=true;}}};
}

test('持续风噪 60 秒后同一订阅两次开口，停顿收句、裁剪长尾，不等 Discord 断流',async t=>{
  for (const [pause,mode] of [[800,'balanced'],[1600,'strong'],[2400,'balanced'],[3500,'strong']]) {
    const mic=microphone(t);
    const {hooks,events}=monitoring(pause,mode);
    const stream=new Readable({objectMode:true,read(){}});
    const job=recordSpeech(stream,new AbortController().signal,hooks);
    const feed=async packets=>{for(const p of packets) stream.push(p); await until(()=>!stream.readableLength);await tick();};
    await feed(mic(3000));
    assert.equal(events.started,0);
    assert.equal(events.noise,17);
    for(let i=0;i<2;i++){
      await feed(mic(28,true));
      assert.equal(events.started,i+1);
      await feed(mic(pause/20-3));
      assert.equal(events.audio.length,i);
      await feed(mic(18));
      assert.equal(events.audio.length,i+1);
      assert.ok(events.audio[i].length>3200 && events.audio[i].length<32000*1.5);
    }
    stream.push(null);
    await job;
    assert.equal(events.fallback,false);
  }
});

test('45 秒 PCM 上限截断连续人声，有效部分仍然交付',async t=>{
  const mic=microphone(t);
  const {hooks,events}=monitoring();
  await recordSpeech(Readable.from(mic(2300,true)),new AbortController().signal,hooks);
  assert.equal(events.audio.length,2);
  assert.equal(events.audio[0].length,45*32000+44);
  assert.equal(events.started,2);
});

test('关闭过滤与本地检测器缺失仍按原样交付录音，缺失时标记降级',async t=>{
  const packets=microphone(t)(35);
  const raw=await recordSpeech(Readable.from(packets),new AbortController().signal);
  for (const mode of ['off','balanced']) {
    const {hooks,events}=monitoring(1600,mode);
    hooks.detector=async()=>{throw Error('unavailable');};
    assert.deepEqual(await recordSpeech(Readable.from(packets),new AbortController().signal,hooks),raw);
    assert.equal(events.fallback,mode!=='off');
    assert.equal(events.started,0);
  }
});

async function setup(t,{natural=true,consider,mode='balanced',playback=false,smart=false,topic=false,early=false,pause=1600,voiceMode='stt',transcribe}={}) {
  const lifetime=new AbortController();
  const states=new Map([owner,...guests].map(id=>[id,{id,channelId:roomId}]));
  const guild={id:'g',available:true,voiceStates:{cache:states}};
  const room={id:roomId,guild,type:2,permissionsFor:()=>({has:()=>true})};
  const client=Object.assign(new EventEmitter(),{user:{id:'100000000000000099'},channels:{fetch:async()=>room}});
  let start;
  const streams=new Map(),notices=[],replies=[],requests=[],decisions=[],jobs=[];
  const ctx={personas:{list:()=>[{id:'p',name:'小鱼'}]},models:{connection:type=>({
    type:type==='tts'?'tts':'stt',protocol:'openai-compatible',model:'speech',base_url:'https://speech.invalid'})}};
  const state={text:'一起吃饭吗',status:200,plays:0,stopped:0,judged:0,topics:0};
  ctx.llm={chat:async()=>{state.judged++;return {text:'YIELD'};}};
  ctx.sessions={transientTaskData:true,runTransient:async()=>{state.topics++;return 'SKIP';}};
  t.mock.method(globalThis,'fetch',async(url,{body,signal})=>{
    if (url.pathname.endsWith('/speech')) return new Response(Buffer.from([255,251,1,1]));
    requests.push(body.get('file').size);
    if (transcribe) return transcribe(signal,requests.length);
    return Response.json({text:state.text},{status:state.status});
  });
  const calls=createCalls({ctx,client,signal:lifetime.signal,
    config:{owner,persona:'p',callChannel:roomId,callGuest:guests.join(','),callNoiseFilter:mode,
      callInterrupt:smart?'auto':'explicit',callJudge:smart?'judge':'',callTopicSeconds:topic?5:0,
      sttModel:'speech',ttsModel:'tts',voiceMode,callEarlyStt:early,callPauseMs:pause,social:{naturalListening:natural}},
    notify:async text=>{notices.push(text);},
    considerListening:async(...args)=>{decisions.push(args); return consider ? consider(...args) : {action:'reply'};},
    receive:async({sender,peer,messageId},{signal})=>{
      replies.push(sender);
      if (playback || topic) await calls.send({text:'故事开始了。',peer,replyTo:messageId,sessionId:'story'},signal);
      return {status:'sent'};
    },
    driver:async()=>({connectRoom(){return {
      async play(audio,signal) {
        state.plays++;
        if (!playback || state.plays>1) return;
        await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>{
          state.stopped++;
          reject(signal.reason);
        },{once:true}));
      },
      ready:async()=>{},onSpeaker(fn){start=fn;},capture(id,signal,pause,hooks) {
        const stream=new Readable({objectMode:true,read(){}});
        streams.set(id,stream);
        const job=recordSpeech(stream,signal,hooks);
        jobs.push(job);
        return job;
      }
    };}})});
  t.after(async()=>{lifetime.abort();await Promise.allSettled(jobs);});
  assert.match(await calls.control({sender:owner,messageId:'join'},'鲸鲸组队通话'),/5 人/);
  function feed(id,packets,end=false) {
    start(id);
    const stream=streams.get(id);
    for(const packet of packets) stream.push(packet);
    if(end) stream.push(null);
    return stream;
  }
  return {calls,feed,streams,notices,replies,requests,decisions,state,client,states,guild,ctx};
}

test('五人通话：一人持续底噪，其他四人按收句顺序回复，噪声不抢占状态或调用模型',async t=>{
  const {calls,feed,notices,replies,requests,decisions}=await setup(t,{natural:false});
  const fan=microphone(t);
  const open=feed(friend,fan(300));
  await until(()=>calls.diagnostics().filtered>=1);
  assert.equal(calls.diagnostics().lastSpeech,undefined);
  const others=[owner,...guests.slice(1)];
  const mics=others.map(()=>microphone(t));
  others.forEach((id,i)=>feed(id,mics[i](20,true)));
  await tick();
  for (const i of [3,2,0,1]) {
    feed(others[i],mics[i](100));
    await until(()=>replies.includes(others[i]));
  }
  assert.deepEqual(replies,[others[3],others[2],owner,others[1]]);
  const trace=structuredClone(calls.diagnostics().lastSpeech);
  assert.equal(feed(friend,fan(2200)),open);
  await until(()=>!open.readableLength);
  assert.deepEqual(calls.diagnostics().lastSpeech,trace);
  assert.equal(requests.length,4);
  assert.equal(decisions.length,0);
  assert.deepEqual(notices,[]);
});

test('另一路持续视频式人声时，后来开口者仍能经过自然倾听并回复',async t=>{
  const {feed,replies,requests,decisions,notices}=await setup(t);
  const video=feed(friend,microphone(t)(400,true));
  await until(()=>!video.readableLength);
  const mic=microphone(t);
  feed(owner,[...mic(22,true),...mic(105)]);
  await until(()=>replies.length);
  assert.equal(decisions.length,1);
  assert.deepEqual(replies,[owner]);
  assert.equal(requests.length,1);
  assert.deepEqual(notices,[]);
});

test('底噪不取消自然倾听，阵容变化后旧收音立即失效',async t=>{
  const answer=Promise.withResolvers();
  const {feed,decisions,replies,states,client,guild,notices,calls}=await setup(t,{consider:()=>answer.promise});
  feed(owner,microphone(t)(24,true),true);
  await until(()=>decisions.length);
  const stream=feed(friend,microphone(t)(280));
  await until(()=>calls.diagnostics().filtered>0);
  answer.resolve({action:'reply'});
  await until(()=>replies.length);
  assert.deepEqual(replies,[owner]);
  states.delete(friend);
  client.emit('voiceStateUpdate',{channelId:roomId},{id:friend,channelId:null,guild});
  assert.ok(stream.destroyed);
  assert.deepEqual(notices,[]);
});

test('通话 STT 空白静默跳过，私信提示保留，重复服务异常只通知一次',async t=>{
  const {calls,feed,state,requests,notices,replies,ctx}=await setup(t,{mode:'off'});
  state.text=' ';
  feed(owner,microphone(t)(20),true);
  await until(()=>calls.diagnostics().lastSpeech?.steps.at(-1)?.includes('已跳过'));
  assert.deepEqual(notices,[]);
  await assert.rejects(hearAudio(ctx,{model:'speech',signal:new AbortController().signal,loadAudio:()=>Buffer.alloc(100)}),/没听清/);
  state.status=503;
  for(const id of guests.slice(0,2)) {
    const previous=calls.diagnostics().lastSpeech;
    feed(id,microphone(t)(21),true);
    await until(()=>calls.diagnostics().lastSpeech!==previous && calls.diagnostics().lastSpeech?.failed);
  }
  assert.equal(requests.length,4);
  assert.equal(notices.length,1);
  assert.match(notices[0],/503/);
  assert.deepEqual(replies,[]);
});

for (const smart of [false,true]) test('持续开麦中的风噪不打断播报，转为说话后按 800 ms 收句 · '+(smart?'自主判断':'明确喊停'),async t=>{
  const {state,feed,calls,requests,replies,notices}=await setup(t,{natural:false,playback:true,smart,early:true,pause:800});
  const mic=microphone(t);
  feed(friend,mic(185));
  await until(()=>calls.diagnostics().filtered===1);
  feed(owner,microphone(t)(28,true),true);
  await until(()=>state.plays===1);
  feed(friend,mic(175));
  await until(()=>calls.diagnostics().filtered===2);
  assert.equal(requests.length,1);
  assert.equal(state.stopped,0);
  state.text=smart?'让我先来讲。':'小鱼，停一下';
  feed(friend,[...mic(26,true),...mic(58)]);
  await until(()=>state.stopped);
  if(smart) await until(()=>state.plays===2);
  assert.equal(state.judged,Number(smart));
  assert.equal(calls.diagnostics().timings.early.sent,0);
  if (smart) assert.equal(calls.diagnostics().lastSpeech.timing.floor,'YIELD');
  assert.equal(requests.length,2);
  assert.deepEqual(replies,smart?[owner,friend]:[owner]);
  assert.deepEqual(notices,[]);
});

test('有效回复后的主动话题不被持续风噪取消',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {state,feed,calls}=await setup(t,{natural:false,topic:true});
  feed(owner,microphone(t)(28,true),true);
  await until(()=>calls.diagnostics().lastSpeech?.steps.at(-1)==='播放完成');
  await tick();
  feed(friend,microphone(t)(200));
  await until(()=>calls.diagnostics().filtered===1);
  t.mock.timers.tick(5100);
  await tick();
  assert.equal(state.topics,1);
});

test('没有后续音频包时也能按墙钟收句，取消时不会补交旧音频',async t=>{
  const mic=microphone(t);
  const stream=new Readable({objectMode:true,read(){}});
  const {hooks,events}=monitoring(800);
  const controller=new AbortController();
  t.mock.timers.enable({apis:['setTimeout']});
  const job=recordSpeech(stream,controller.signal,hooks);
  const feed=async()=>{
    for(const p of mic(28,true)) stream.push(p);
    await until(()=>!stream.readableLength);
    await tick();
  };
  await feed();
  t.mock.timers.tick(799);
  assert.equal(events.audio.length,0);
  t.mock.timers.tick(1);
  assert.equal(events.audio.length,1);
  await feed();
  assert.equal(events.started,2);
  controller.abort();
  await assert.rejects(job,{name:'AbortError'});
  t.mock.timers.tick(46000);
  assert.equal(events.audio.length,1);
});

async function drained(stream) {
  await until(()=>!stream.readableLength);
  await tick();
}

test('提前转写 · 停包 400 ms 试探，800 ms 前不触发倾听、历史或回复',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {feed,requests,replies,decisions,calls,notices}=await setup(t,{early:true,pause:800});
  await drained(feed(owner,microphone(t)(28,true)));
  t.mock.timers.tick(399);
  await tick();
  assert.equal(requests.length,0);
  t.mock.timers.tick(1);
  await until(()=>requests.length===1);
  t.mock.timers.tick(399);
  await tick();
  assert.equal(decisions.length+replies.length,0);
  assert.equal(calls.diagnostics().lastSpeech,undefined);
  t.mock.timers.tick(1);
  await until(()=>replies.length===1);
  await tick();
  const {lastSpeech,timings}=calls.diagnostics();
  assert.equal(lastSpeech.timing.early,'reused');
  assert.equal(lastSpeech.timing.decision,'ok');
  assert.equal(lastSpeech.timing.kind,'natural');
  assert.ok(lastSpeech.timing.overlap<=lastSpeech.timing.stt);
  assert.deepEqual(timings.early,{sent:1,reused:1,extra:0});
  assert.equal(requests.length,1);
  assert.deepEqual(notices,[]);
});

test('提前转写 · 持续风声下即使旧结果已就绪，续说也只交付完整新句，限一次试探',async t=>{
  const {feed,requests,replies,decisions,calls,state,notices}=await setup(t,{early:true,pause:800});
  const mic=microphone(t);
  state.text='旧句不应出现';
  await drained(feed(friend,[...mic(28,true),...mic(33)]));
  await until(()=>requests.length===1);
  assert.equal(decisions.length,0);
  state.text='完整新句';
  await drained(feed(friend,[...mic(24,true),...mic(33)]));
  assert.equal(requests.length,1);
  feed(friend,mic(30));
  await until(()=>replies.length===1);
  assert.ok(requests[1]>requests[0]);
  assert.match(JSON.stringify(decisions),/完整新句/);
  assert.doesNotMatch(JSON.stringify(decisions),/旧句不应出现/);
  assert.equal(calls.diagnostics().lastSpeech.timing.early,'resumed');
  assert.deepEqual(calls.diagnostics().timings.early,{sent:1,reused:0,extra:1});
  assert.deepEqual(notices,[]);
});

test('提前转写 · 试探失败按原路径收句，额外请求单独计数',async t=>{
  const {feed,requests,replies,calls,notices}=await setup(t,{early:true,pause:800,
    transcribe:async(_,n)=>n===1 ? new Response(null,{status:503}) : Response.json({text:'正常转写'})});
  const mic=microphone(t);
  feed(friend,[...mic(28,true),...mic(60)]);
  await until(()=>replies.length===1);
  assert.equal(requests.length,2);
  assert.equal(calls.diagnostics().lastSpeech.timing.early,'fallback');
  assert.deepEqual(calls.diagnostics().timings.early,{sent:1,reused:0,extra:1});
  assert.deepEqual(notices,[]);
});

for (const action of ['换人','挂断','续说']) test('提前转写 · '+action+'取消在途请求，迟到结果无效',async t=>{
  const pending=Promise.withResolvers();
  let signal;
  const {feed,calls,states,client,guild,decisions,replies,requests}=await setup(t,{early:true,pause:800,
    transcribe:async(s,n)=>{if(n===1) {signal=s;return pending.promise;} return Response.json({text:'继续'});}});
  const mic=microphone(t);
  await drained(feed(owner,[...mic(28,true),...mic(33)]));
  await until(()=>signal);
  if (action==='换人') {
    states.delete(friend);
    client.emit('voiceStateUpdate',{channelId:roomId},{id:friend,channelId:null,guild});
  } else if (action==='挂断') calls.disconnect();
  else await drained(feed(owner,mic(28,true)));
  assert.ok(signal.aborted);
  pending.resolve(Response.json({text:'不能采用'}));
  await tick();
  assert.equal(decisions.length+replies.length,0);
  if (action==='续说') {
    feed(owner,mic(60));
    await until(()=>replies.length===1);
    assert.equal(requests.length,2);
    assert.doesNotMatch(JSON.stringify(decisions),/不能采用/);
  }
});

test('提前转写 · 试探未完成不占队头，另一人先收句先答',async t=>{
  const pending=Promise.withResolvers();
  const {feed,requests,replies,notices}=await setup(t,{early:true,pause:800,natural:false,
    transcribe:async(_,n)=>n===1 ? pending.promise : Response.json({text:'先说完'})});
  const mic=microphone(t);
  await drained(feed(friend,[...mic(28,true),...mic(33)]));
  await until(()=>requests.length===1);
  feed(owner,microphone(t)(24,true),true);
  await until(()=>replies.length===1);
  assert.deepEqual(replies,[owner]);
  feed(friend,mic(30));
  pending.resolve(Response.json({text:'后说完'}));
  await until(()=>replies.length===2);
  assert.deepEqual(replies,[owner,friend]);
  assert.deepEqual(notices,[]);
});

test('默认关闭、强降噪、无降噪、较长停顿、直听不发试探请求',async t=>{
  for (const cfg of [{early:false},{mode:'strong'},{mode:'off'},{pause:1600},{voiceMode:'direct'}]) {
    const {feed,requests,calls}=await setup(t,{early:true,pause:800,...cfg});
    const mic=microphone(t);
    await drained(feed(owner,[...mic(28,true),...mic(33)]));
    assert.equal(requests.length,0);
    assert.equal(calls.diagnostics().timings.early.sent,0);
    calls.disconnect();
  }
});

test('提前转写 · 服务忽略超时信号也能回退，迟到结果不重复答复',async t=>{
  const expired=new AbortController(),pending=Promise.withResolvers();
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>ms===3500 ? expired.signal : timeout(ms));
  const {feed,replies,notices,requests,calls,decisions}=await setup(t,{early:true,pause:800,
    transcribe:async(_,n)=>n===1 ? pending.promise : Response.json({text:'按时交付'})});
  const mic=microphone(t);
  await drained(feed(friend,[...mic(28,true),...mic(60)]));
  await until(()=>requests.length===1);
  expired.abort();
  await until(()=>replies.length===1);
  pending.resolve(Response.json({text:'已超时'}));
  await tick();
  assert.equal(requests.length,2);
  assert.equal(decisions.length,1);
  assert.doesNotMatch(JSON.stringify(decisions),/已超时/);
  assert.deepEqual(calls.diagnostics().timings.early,{sent:1,reused:0,extra:1});
  assert.deepEqual(notices,[]);
});

// The short pulse sits between padding on both sides. In particular, neither
// the 300 ms pre-roll nor the 200 ms kept after speech is evidence of speech.
function shortClip(t,type,count,amplitude,{before=25,after=55,fan=0}={}) {
  const codec=new OpusScript(16000,1,OpusScript.Application.VOIP);
  t.after(()=>codec.delete());
  let seed=5;
  const random=()=>2*(seed=seed*16807%2147483647)/2147483647-1;
  const packets=[];
  for(let frame=-before;frame<count+after;frame++){
    const pcm=Buffer.alloc(640);
    for(let i=0;i<320;i++){
      const n=frame*320+i,a=n*2*Math.PI/16000;
      let value=fan*(600*Math.sin(94*a)+200*random()+240*Math.sin(188*a));
      if(frame>=0 && frame<count){
        const envelope=Math.sin(n*Math.PI/(count*320));
        if(type==='click') value+=amplitude*random()*Math.exp(-n/220);
        if(type==='taps') value+=amplitude*random()*Math.exp(-(n%3200)/90);
        if(type==='breath') value+=amplitude*(1.7*random()+.5*Math.sin(180*a))*envelope;
        if(type==='speech') value+=amplitude*envelope*(1.55*Math.sin(168*a)+.9*Math.sin(336*a)+.85*Math.sin(504*a));
      }
      pcm.writeInt16LE(Math.round(value),2*i);
    }
    packets.push(codec.encode(pcm,320));
  }
  return packets;
}

for(const mode of ['balanced','strong']){
  test(mode+' · 微弱呼吸、点击、连续敲键和轻微漏音都不占用轮次或触发试探',async t=>{
    const {containsSpeech}=await import('../voice-activity.mjs');
    for(const [type,count,level,options] of [
      ['breath',4,35,{before:0,after:0}],['breath',5,45],['breath',6,55],
      ['speech',15,40],['click',6,12000],['click',6,12000,{fan:1}],
      ['taps',30,10000],['taps',30,10000,{fan:.35}]
    ]){
      const packets=shortClip(t,type,count,level,options);
      const {hooks,events}=monitoring(800,mode);
      let previews=0;
      hooks.onPreview=()=>previews++;
      const signal=new AbortController().signal;
      await recordSpeech(Readable.from(packets),signal,hooks);
      assert.deepEqual(events,{started:0,noise:1,audio:[],fallback:false},type);
      assert.equal(previews,0);
      const raw=await recordSpeech(Readable.from(packets),signal);
      if(raw) assert.equal(await containsSpeech(raw,mode),false,type);
    }
  });

  test(mode+' · 极短强脉冲即使被 VAD 误报也不能靠前后缓冲或断续累积开口',async t=>{
    const {hooks,events}=monitoring(800,mode);
    let i=0,previews=0;
    hooks.detector=async()=>({push:()=>[11,12,28,29,30,31,32].includes(i++),destroy(){}});
    hooks.onPreview=()=>previews++;
    await recordSpeech(Readable.from(microphone(t)(98,true)),new AbortController().signal,hooks);
    assert.deepEqual(events,{started:0,noise:1,audio:[],fallback:false});
    assert.equal(previews,0);
  });

  test(mode+' · 轻声短句和清晰短词仍能收句，检测不改变交付的原始 PCM',async t=>{
    const {containsSpeech}=await import('../voice-activity.mjs');
    for (const [count,level] of [[13,100],[15,120],[20,100],[8,400]]){
      const packets=shortClip(t,'speech',count,level);
      const {hooks,events}=monitoring(800,mode);
      const previews=[];
      hooks.onPreview=wav=>previews.push(wav);
      const signal=new AbortController().signal;
      const raw=await recordSpeech(Readable.from(packets),signal);
      assert.equal(await containsSpeech(raw,mode),true);
      await recordSpeech(Readable.from(packets),signal,hooks);
      assert.equal(events.started,1);
      assert.equal(events.audio.length,1);
      assert.equal(previews.length,1);
      const pcm=events.audio[0].subarray(44);
      assert.ok(raw.subarray(44).includes(pcm));
      assert.ok(pcm.includes(raw.subarray(44+25*640,44+(25+count)*640)));
      assert.deepEqual(previews[0],events.audio[0]);
    }
  });
}

test('敲键不打断正在判断的自然倾听，且不触发普通或提前转写',async t=>{
  const decision=Promise.withResolvers();
  const {calls,feed,requests,decisions,replies,notices}=await setup(t,{early:true,pause:800,consider:()=>decision.promise});
  feed(owner,microphone(t)(26,true),true);
  await until(()=>decisions.length===1);
  const before=structuredClone(calls.diagnostics().lastSpeech);
  feed(friend,shortClip(t,'click',6,12000,{fan:1}),true);
  await until(()=>calls.diagnostics().filtered===1);
  assert.equal(decisions[0][3].aborted,false);
  assert.deepEqual(calls.diagnostics().lastSpeech,before);
  assert.equal(requests.length,1);
  assert.equal(calls.diagnostics().timings.early.sent,0);
  decision.resolve({action:'reply'});
  await until(()=>replies.length===1);
  assert.deepEqual(replies,[owner]);
  assert.deepEqual(notices,[]);
});

test('同一路先敲键再轻声开口，未确认时不触发收音，400/800 ms 仍从末帧算起',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {calls,feed,requests,replies,notices}=await setup(t,{early:true,pause:800});
  await drained(feed(owner,shortClip(t,'click',6,12000,{fan:1})));
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(calls.diagnostics().lastSpeech,undefined);
  assert.equal(requests.length,0);
  await drained(feed(owner,shortClip(t,'speech',15,180,{after:0})));
  t.mock.timers.tick(399);
  await tick();
  assert.equal(requests.length,0);
  t.mock.timers.tick(1);
  await until(()=>requests.length===1);
  t.mock.timers.tick(399);
  await tick();
  assert.deepEqual(replies,[]);
  t.mock.timers.tick(1);
  await until(()=>replies.length===1);
  assert.deepEqual(replies,[owner]);
  assert.deepEqual(calls.diagnostics().timings.early,{sent:1,reused:1,extra:0});
  assert.deepEqual(notices,[]);
});

test('播报中轻微漏音不会送去转写，短促喊停仍走原有指令检查',async t=>{
  const {feed,calls,requests,state,notices}=await setup(t,{playback:true,smart:true,early:true,pause:800});
  feed(owner,microphone(t)(28,true),true);
  await until(()=>state.plays===1);
  await drained(feed(friend,shortClip(t,'speech',15,40)));
  assert.equal(requests.length,1);
  assert.equal(state.stopped,0);
  state.text='小鱼，停一下';
  feed(friend,shortClip(t,'speech',10,400));
  await until(()=>state.stopped===1);
  assert.equal(requests.length,2);
  assert.equal(state.judged,0);
  assert.equal(calls.diagnostics().timings.early.sent,0);
  assert.deepEqual(notices,[]);
});

test('Discord 停包时多个短脉冲不会拼成一轮发言',async t=>{
  let now=0,resets=0;
  t.mock.method(performance,'now',()=>now);
  const mic=microphone(t);
  const {hooks,events}=monitoring(800);
  hooks.detector=async()=>({push:()=>true,reset(){resets++;},destroy(){}});
  const stream=new Readable({objectMode:true,read(){}});
  const task=recordSpeech(stream,new AbortController().signal,hooks);
  for(let i=0;i<3;i++) {
    for(const packet of mic(4,true,false)) stream.push(packet);
    await drained(stream);
    now+=500;
  }
  stream.push(null);
  await task;
  assert.equal(resets,2);
  assert.deepEqual(events,{started:0,noise:1,audio:[],fallback:false});
});
