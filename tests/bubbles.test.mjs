import test from 'node:test';
import assert from 'node:assert/strict';
import { bubbleDefaults, replyBubbles, validateBubbles } from '../bubbles.mjs';
import { deliver } from '../transport.mjs';

const options = {...bubbleDefaults,scope:'dm',minMs:0,maxMs:0};

test('短文按句或换行，保留格式、超长回复和群聊原样', () => {
  const parts = text => replyBubbles(text,'dm',options);
  assert.deepEqual(parts('「好吗？」好呀！\nSee you. Good night!'),['「好吗？」','好呀！','See you.','Good night!']);
  for (const text of ['看 https://example.org/a?b！好呀。','第一行\n- 一项\n- 两项','看 `f()?`。好！','鲸'.repeat(151)+'。好！'])
    assert.deepEqual(parts(text),[text]);
  assert.deepEqual(replyBubbles('好呀。走吧！','guild',options),['好呀。走吧！']);
  assert.deepEqual(replyBubbles('好呀。走吧！\n等我','dm',{...options,rule:'line'}),['好呀。走吧！','等我']);
  assert.deepEqual(replyBubbles('前面【中间】后面','dm',{...options,rule:'custom',pattern:'【.*?】'}),['前面','【中间】','后面']);
  const many = '好！'.repeat(12);
  assert.equal(parts(many).length,8);
  assert.equal(parts(many).join(''),many);
  assert.throws(()=>validateBubbles({...options,rule:'custom',pattern:'['}));
  assert.throws(()=>validateBubbles({...options,maxMs:-1}));
});

test('部分成功后沿用原分段继续，未确认的投递不会重复发送',async () => {
  const account='100000000000000001', owner='100000000000000002', channel='100000000000000003';
  const message={account,peer:'dm:'+owner,replyTo:'100000000000000004',deliveryId:'one',text:'好呀！想吃什么？我陪你去。'};
  let record={}, failure=403;
  const store={read:async()=>structuredClone(record),save:async(_,value)=>{record=structuredClone(value);}};
  const sent=[], history=[];
  const rest={async post(path,{body}) {
    if(path==='/users/@me/channels') return {id:channel,type:1,recipients:[{id:owner}]};
    if(sent.length===1 && failure) throw Object.assign(Error('failed'),{status:failure});
    sent.push(body); return {id:owner,channel_id:channel};
  }};
  const send = scope => deliver(rest,message,{owner},account,new AbortController().signal,null,null,{options:{...options,scope},store,history});
  await assert.rejects(send('dm'),/已确认 1 段/);
  assert.deepEqual(sent.map(m=>m.content),['好呀！']);
  assert.deepEqual(history[0],{at:history[0].at,scope:'dm',state:'failed',format:'text',confirmed:1,total:3,http:403});
  failure=0;
  await send('off'); await send('dm');
  assert.deepEqual(sent.map(m=>m.content),['好呀！','想吃什么？','我陪你去。']);
  assert.equal(history[1].confirmed,3);
  assert.equal(history[1].state,'sent');
  assert.ok(!JSON.stringify(record).includes('想吃'));
  sent.length=0; record={}; failure=503;
  await assert.rejects(send('dm'),/已确认 1 段/);
  await assert.rejects(send('dm'),/状态未确认/);
  assert.equal(sent.length,1);
  assert.equal(history[1].state,'uncertain');
  assert.equal(history[1].http,503);
  assert.equal(history[0].confirmed,1);
  assert.equal(history[0].total,3);
  assert.equal(history[0].state,'uncertain');
  assert.doesNotMatch(JSON.stringify(history),/想吃|10000000000000000/);
});
