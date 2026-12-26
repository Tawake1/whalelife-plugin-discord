import test from 'node:test';
import assert from 'node:assert/strict';
import {ProxyAgent} from 'undici';
import {synthesizeReply, synthesizeReplyStream, VoiceNotice, hearAudio, closeVoiceDispatchers} from '../voice.mjs';

const frame=Buffer.from([255,251,144,100]);
function connection(proxy_url) {
  return {models:{connection:()=>({type:'tts',protocol:'openai-compatible',base_url:'https://example.invalid/v1',
    model:'test',parameters:{stream:true,stream_format:'audio',speed:1},proxy_url})}};
}
function open(signal=new AbortController().signal,proxy) {
  return synthesizeReplyStream(connection(proxy),'tts','a','你好',signal);
}

test('跨包 ID3v2 与可选尾标完整保留，收到帧头后无需等待末包，私信仍返回 Buffer',async t=>{
  const tag=Buffer.from([73,68,51,4,0,16,0,0,0,3,1,2,3,...Array(10).fill(0)]);
  const first=Buffer.concat([tag,frame]);
  const tail=Buffer.from([7,8,9]);
  let writer;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url.pathname,'/v1/audio/speech');
    assert.deepEqual(JSON.parse(options.body),{speed:1,model:'test',voice:'a',input:'你好',response_format:'mp3'});
    return new Response(new ReadableStream({start(controller){
      writer=controller;
      for (const byte of first) controller.enqueue(Uint8Array.of(byte));
    }}));
  });
  const audio=await open();
  assert.deepEqual((await audio.stream.next()).value,first);
  writer.enqueue(tail);
  writer.close();
  assert.deepEqual(await Array.fromAsync(audio.stream),[tail]);
  await audio.close();
  const file=synthesizeReply(connection(),'tts','a','你好',new AbortController().signal);
  writer.enqueue(tail);
  writer.close();
  assert.deepEqual(await file,{name:'whale-reply.mp3',contentType:'audio/mpeg',data:Buffer.concat([first,tail])});
});

test('合成出错、非 MP3、声明过大、截断 ID3 在播放前拒绝',async t=>{
  let response;
  const fetch=t.mock.method(globalThis,'fetch',async()=>response);
  for (response of [
    new Response('bad',{status:503}),new Response('{"error":1}'),new Response('ID3'),
    new Response(frame,{headers:{'content-length':8*1024*1024+1}}),
    new Response(Buffer.from([73,68,51,4,0,0,127,127,127,127])),
    new Response(Buffer.from([255,255,255,255]))
  ]) {
    await assert.rejects(open(),VoiceNotice);
    assert.equal(response.body.locked,false);
  }
  await assert.rejects(synthesizeReplyStream(connection(),'tts','a','长'.repeat(4097),new AbortController().signal),VoiceNotice);
  assert.equal(fetch.mock.callCount(),6);
});

test('下载期间超过上限立刻取消，断流和声明长度不完整不能报成功',async t=>{
  let writer,cancelled=0;
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({
    start(c){ writer=c;c.enqueue(frame); },cancel(){cancelled++;}
  }),{headers:{'content-length':100}}));
  for (const mode of ['large','error','early']) {
    const audio=await open();
    await audio.stream.next();
    if (mode==='large') writer.enqueue(new Uint8Array(8*1024*1024));
    if (mode==='error') writer.error(Error('network'));
    if (mode==='early') writer.close();
    await assert.rejects(audio.stream.next(),/8 MiB|network|不完整/);
    await audio.close();
  }
  assert.equal(cancelled,1);
});

test('首帧前取消、未消费即丢弃、中途退出、等待网络时挂断都只关闭一次代理和响应体',async t=>{
  let cancelled=0,closed=0,ready;
  const close=ProxyAgent.prototype.close;
  t.mock.method(ProxyAgent.prototype,'close',async function(callback){
    if (callback) return close.call(this,callback);
    await close.call(this);
    closed++;
  });
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({
    start(c){if(ready)c.enqueue(frame);},cancel(){cancelled++;}
  })));
  for (const mode of ['before','unused','break','during','abort']) {
    ready=mode!=='before';
    const control=new AbortController();
    const pending=open(control.signal,'http://127.0.0.1:9');
    if (!ready) {
      await new Promise(resolve=>setImmediate(resolve));
      control.abort();
      await assert.rejects(pending,{name:'AbortError'});
      continue;
    }
    const audio=await pending;
    if (mode==='break') { for await (const chunk of audio.stream) { assert.ok(chunk.length); break; } }
    if (mode==='during') {
      await audio.stream.next();
      const next=audio.stream.next();
      control.abort();
      await assert.rejects(next,{name:'AbortError'});
    }
    if (mode==='abort') control.abort();
    await audio.close();
    await audio.close();
  }
  assert.equal(cancelled,5);
  assert.equal(closed,5);
});

function pooledContext() {
  const lifetime=new AbortController();
  const ctx={signal:lifetime.signal,proxy:'http://127.0.0.1:9',models:{
    connection:model=>({type:model,protocol:'openai-compatible',base_url:'https://test.invalid/v1',
      model,proxy_url:ctx.proxy})
  }};
  return {ctx,lifetime};
}
const speak=ctx=>synthesizeReply(ctx,'tts','a','你好',new AbortController().signal);
const hear=ctx=>hearAudio(ctx,{mode:'stt',model:'stt',mime:'audio/wav',
  loadAudio:async()=>Buffer.alloc(10),signal:new AbortController().signal});

test('同实例同代理跨转写和合成复用，实例隔离，卸载后关闭且不再创建连接',async t=>{
  const a=pooledContext(),b=pooledContext();
  const agents=[];
  t.mock.method(globalThis,'fetch',async(url,{dispatcher})=>{
    agents.push(dispatcher);
    return url.pathname.endsWith('speech')?new Response(frame):Response.json({text:'测试'});
  });
  await hear(a.ctx);
  await speak(a.ctx);
  await speak(b.ctx);
  assert.ok(agents[0] instanceof ProxyAgent);
  assert.equal(agents[0],agents[1]);
  assert.notEqual(agents[0],agents[2]);
  assert.equal(agents[0].closed,false);
  a.lifetime.abort();
  await closeVoiceDispatchers(a.ctx);
  assert.equal(agents[0].closed,true);
  assert.equal(agents[2].closed,false);
  await assert.rejects(speak(a.ctx),{name:'AbortError'});
  assert.equal(agents.length,3);
  b.lifetime.abort();
  await closeVoiceDispatchers(b.ctx);
  assert.equal(agents[2].closed,true);
});

test('代理缓存按最近使用淘汰，直连不分配代理，卸载取消未消费的流',async t=>{
  const {ctx,lifetime}=pooledContext();
  const agents=[];
  let cancelled=0;
  t.mock.method(globalThis,'fetch',async(url,{dispatcher})=>{
    agents.push(dispatcher);
    if (agents.length===8) return new Response(new ReadableStream({
      start(controller){controller.enqueue(frame);},cancel(){cancelled++;}
    }));
    return new Response(frame);
  });
  for (const port of [1,2,3,4,1,5,null]) {
    ctx.proxy=port ? 'http://127.0.0.1:'+port : undefined;
    await speak(ctx);
  }
  assert.equal(agents[6],undefined);
  assert.equal(agents[0],agents[4]);
  assert.equal(agents[1].closed,true);
  assert.equal(agents[0].closed,false);
  ctx.proxy='http://127.0.0.1:1';
  const audio=await synthesizeReplyStream(ctx,'tts','a','你好',new AbortController().signal);
  assert.equal(agents[7],agents[0]);
  lifetime.abort();
  await closeVoiceDispatchers(ctx);
  assert.equal(cancelled,1);
  await assert.rejects(audio.stream.next(),{name:'AbortError'});
  assert.ok(agents.filter(Boolean).every(agent=>agent.closed));
});
