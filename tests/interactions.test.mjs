import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {typingIndicators, reactionReply, deliver} from '../transport.mjs';
import {bubbleDefaults} from '../bubbles.mjs';

const account='100000000000000001', guild='100000000000000002', channel='100000000000000003', id='100000000000000004';

test('只把单独占首行的标准 Emoji 解析为回应，保留行内表情、代码和自定义表情', () => {
  for (const emoji of ['👍','❤️','👩🏽‍💻','🎉','🐋','🤝']) {
    assert.deepEqual(reactionReply(emoji),{emoji, body:''});
    assert.deepEqual(reactionReply('  '+emoji+'\r\n\n好呀！  '),{emoji,body:'好呀！'});
  }
  for (const text of ['收到 👍','🎉 太好了！','🎉🎉','<:fish:123>','1','✅ /@me','\x60🎉\x60','下一行\n🎉'])
    assert.equal(reactionReply(text),undefined);
});

function fixture() {
  const controller = new AbortController();
  const history=[], puts=[], posts=[];
  const store={data:{},async read(){return structuredClone(this.data);},async save(_,value){this.data=structuredClone(value);}};
  const rest={async put(path){puts.push(path);}, async post(path,{body}) {
    posts.push(body.content);
    return {id,channel_id:channel};
  }};
  const policy={history,store,options:{...bubbleDefaults,scope:'all',minMs:0,maxMs:0},reactions:true};
  const send=(text,extra={}) => deliver(rest,{account,peer:'guild:'+guild+':'+channel,deliveryId:'d',replyTo:id,text,...extra},
    {channels:[channel]},account,controller.signal,null,null,policy);
  return {controller,history,puts,posts,rest,policy,send};
}

test('纯表情只点一次，带文字时分段，重复投递沿用分段收据',async () => {
  const {send,puts,posts,history} = fixture();
  await send('🎉');
  assert.deepEqual(puts,['/channels/'+channel+'/messages/'+id+'/reactions/'+encodeURIComponent('🎉')+'/@me']);
  assert.deepEqual(posts,[]);
  assert.equal(history[0].format,'reaction');
  const text='  🎉  \n 好呀！走吧！  ';
  await send(text);
  await send(text);
  assert.deepEqual(posts,['好呀！','走吧！']);
  assert.equal(puts.length,2);
  assert.equal(history[1].reaction,'sent');
  assert.equal(history[1].confirmed,2);
});

test('权限不足时不丢回复，关闭开关、临时消息、主动发送均不点表情',async () => {
  const {send,puts,posts,rest,history,policy} = fixture();
  rest.put=async path=>{puts.push(path);throw Object.assign(Error('secret'),{status:403});};
  await send('🎉');
  assert.equal(history[0].reaction,'denied');
  assert.ok(!JSON.stringify(history).includes('secret'));
  await send('🎉',{transient:true});
  await send('🎉',{replyTo:undefined});
  policy.reactions=false;
  await send('🎉');
  assert.equal(puts.length,1);
  assert.deepEqual(posts,Array(4).fill('🎉'));
});

test('取消表情请求不会改发文字，目标未获准时不发出任何请求',async () => {
  const {send,puts,posts,rest,controller} = fixture();
  await assert.rejects(send('🎉',{peer:'guild:'+guild+':'+id}),/允许范围/);
  assert.equal(puts.length,0);
  rest.put=async ()=>{controller.abort();throw Error('cancelled');};
  await assert.rejects(send('🎉\n好耶'),{name:'AbortError'});
  assert.deepEqual(posts,[]);
});

test('同一频道共用输入提示，短回复不闪烁，最后一项结束或断线即停止续期',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const controller=new AbortController(), pulses=[];
  t.after(()=>controller.abort());
  const acquire=typingIndicators({post:async path=>{pulses.push(path);}},controller.signal);
  const tick=async ms=>{t.mock.timers.tick(ms);await flush();};
  const quick=acquire(id);
  quick();
  const a=acquire(channel), b=acquire(channel);
  await tick(299);
  assert.deepEqual(pulses,[]);
  await tick(1);
  assert.deepEqual(pulses,['/channels/'+channel+'/typing']);
  a(); a();
  await tick(8000);
  assert.equal(pulses.length,2);
  b();
  await tick(8000);
  assert.equal(pulses.length,2);
  acquire(channel,true);
  acquire(id,true);
  await flush();
  assert.equal(pulses.length,4);
  controller.abort();
  await tick(8000);
  assert.equal(pulses.length,4);
});
