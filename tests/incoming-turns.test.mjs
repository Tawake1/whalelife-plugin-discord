import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settled} from 'node:timers/promises';
import {incomingTurns, defaultQuietMs} from '../incoming-turns.mjs';

function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const controller = new AbortController();
  const groups = [], questions = [], errors = [];
  const host = {
    async openTurn(input) {
      const row = {inputs:[input.messageId]};
      groups.push(row);
      const receipt = Promise.withResolvers();
      row.finish = () => receipt.resolve({status:'sent'});
      return {
        result: () => receipt.promise,
        async append(value) {
          if (row.closed) return {status:'closed'};
          row.inputs.push(value.messageId);
          return {status:'accepted'};
        },
        async closeInput() { row.closed = true; }
      };
    }
  };
  const scheduler = incomingTurns(() => host, controller.signal, error => errors.push(error));
  function add(id, {mode='quiet', delay=defaultQuietMs, peer='dm:owner', sender='owner', prepare}={}) {
    scheduler.add({input:{peer,sender,messageId:id,text:id}, question:id,
      prepare:async question => {questions.push(question); await prepare?.(); return true;},
      finished:() => {}, cleanup:() => {}}, mode, delay);
  }
  t.after(() => { controller.abort(); for (const row of groups) row.finish(); assert.deepEqual(errors,[]); });
  return {add,groups,questions,controller,busy:scheduler.busy};
}

test('按到达时间重置私信窗口；重复包不延长等待，慢图不拆开追问', async t => {
  const f = fixture(t);
  const download = Promise.withResolvers();
  f.add('图片',{delay:1200, prepare:() => download.promise});
  t.mock.timers.tick(1150);
  f.add('只看右下角',{delay:1200});
  t.mock.timers.tick(1100);
  f.add('只看右下角',{delay:1200});
  await settled();
  assert.deepEqual(f.questions,[]);
  t.mock.timers.tick(100);
  await settled();
  assert.deepEqual(f.questions,['图片\n只看右下角']);
  f.add('之后的新问题',{delay:1200});
  t.mock.timers.tick(1200);
  await settled();
  assert.equal(f.groups.length,0);
  download.resolve();
  await settled();
  assert.deepEqual(f.groups.map(g => g.inputs),[['图片','只看右下角'],['之后的新问题']]);
});

test('频道立即接纳；不同发言人、不同讨论串和已关闭的轮次分别回复', async t => {
  const f = fixture(t);
  const channel = (id, sender='a', peer='guild:a') => f.add(id, {sender,peer,mode:'live'});
  channel('1'); channel('2'); channel('3','b'); channel('4','a'); channel('5','a','guild:thread');
  await settled();
  assert.deepEqual(f.groups.map(g => g.inputs),[['1','2'],['5'],['3'],['4']]);
  f.groups.at(-1).closed = true;
  channel('6');
  await settled();
  assert.deepEqual(f.groups.at(-1).inputs,['6']);
});

test('停用连接取消尚未到期的私信定时器',async t => {
  const f = fixture(t);
  f.add('等待');
  f.controller.abort();
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(f.questions,[]);
  assert.deepEqual(f.groups,[]);
});

test('更新保持原位并重置私信计时，撤回时跳过旧消息，过期更新不再接收',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const controller = new AbortController(), heard=[];
  const turns = incomingTurns(()=>({receive(input){heard.push(input.text);return {status:'sent'};}}),controller.signal,assert.fail);
  function item(id,text) {
    return {channel:'c', input:{messageId:id,text,peer:'p'}, edit:p=>item(id,p.content),
      prepare:()=>true, cleanup(){}, finished(){}};
  }
  for (const id of ['first','second','last']) turns.add(item(id,id),'quiet',1000);
  t.mock.timers.tick(900);
  turns.revise('second','c',undefined,{content:'new'});
  turns.revise('second','wrong',undefined);
  turns.revise('first','c',undefined);
  turns.add(item('first','replay'),'quiet',1000);
  t.mock.timers.tick(999);
  await settled();
  assert.deepEqual(heard,[]);
  t.mock.timers.tick(1);
  await settled();
  turns.revise('second','c',undefined,{content:'late'});
  assert.deepEqual(heard,['new','last']);
  turns.add(item('removed','old'),'quiet',1000);
  turns.revise('removed','c',undefined);
  assert.equal(turns.busy('p'),false);
  controller.abort();
});

test('频道逐条计时，编辑不延长，删除不会卡住同一频道的下一条',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const controller = new AbortController(), heard=[];
  const turns = incomingTurns(()=>({receive(input){heard.push(input.text);return {status:'sent'};}}),controller.signal,assert.fail);
  function item(id,text=id) {
    return {channel:'c',guild:'g',input:{messageId:id,text,peer:'p'},edit:p=>item(id,p.content),
      prepare:()=>true,cleanup(){},finished(){}};
  }
  turns.add(item('a'),'single',500);
  turns.add(item('b'),'single',500);
  t.mock.timers.tick(400);
  turns.revise('a','c','g');
  turns.revise('b','c','g',{content:'new'});
  turns.add(item('c'),'single',500);
  t.mock.timers.tick(100);
  await settled();
  assert.deepEqual(heard,['new']);
  controller.abort();
  t.mock.timers.tick(1000);
  await settled();
  assert.deepEqual(heard,['new']);
});

test('主动互动等待同一会话全部回执，期间追发照常入队，其他频道空闲',async t=>{
  const f=fixture(t);
  const peer='guild:g:r';
  for (const [id,sender] of [['1','a'],['2','a'],['3','b']]) f.add(id,{mode:'live',peer,sender});
  await settled();
  assert.deepEqual(f.groups.map(g=>g.inputs),[['1','2'],['3']]);
  assert.ok(f.busy(peer));
  assert.equal(f.busy('other'),false);
  f.groups[0].finish();
  await settled();
  assert.ok(f.busy(peer));
  f.groups[1].finish();
  await settled();
  assert.equal(f.busy(peer),false);
});

test('持续私信每 15 秒或 32 条按先到的边界提交，后续私信另起一批',async t=>{
  const f=fixture(t);
  for(let i=0;i<15;i++){
    f.add('m'+i);
    t.mock.timers.tick(1000);
  }
  await settled();
  assert.equal(f.groups[0].inputs.length,15);
  for(let i=0;i<33;i++) f.add('n'+i);
  await settled();
  assert.deepEqual(f.groups[1].inputs,Array.from({length:32},(_,i)=>'n'+i));
  assert.equal(f.groups.length,2);
  t.mock.timers.tick(1500);
  await settled();
  assert.deepEqual(f.groups[2].inputs,['n32']);
});

test('单条回复失败或连接中止时释放忙碌标志',async()=>{
  const results=[Promise.withResolvers(),Promise.withResolvers()];
  const c=new AbortController(),errors=[];
  const turns=incomingTurns(()=>({receive(input){return results[input.messageId].promise;}}),c.signal,e=>errors.push(e));
  const send=i=>turns.add({input:{messageId:i,peer:'dm:1'},prepare:()=>true,cleanup(){},finished(){}},'single',0);
  send(0);
  await settled();
  assert.ok(turns.busy('dm:1'));
  results[0].reject(Error('delivery'));
  await settled();
  assert.equal(errors.length,1);
  assert.equal(turns.busy('dm:1'),false);
  send(1);
  await settled();
  assert.ok(turns.busy('dm:1'));
  c.abort();
  assert.equal(turns.busy('dm:1'),false);
  results[1].resolve({});
});
