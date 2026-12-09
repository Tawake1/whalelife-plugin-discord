import test from 'node:test';
import assert from 'node:assert/strict';
import { asksToStop, isFollowUp, callAliases, directlyAddressed, createCallContext } from '../call-address.mjs';

test('人格和昵称可以用作句首称呼，转述和相似名称不会叫醒她', () => {
  const names = ['小小鱼', ...callAliases('鱼宝，Mina\n鱼宝')];
  for (const text of ['鱼宝','小小鱼，你觉得呢？','小小鱼你怎么想','嘿，鱼宝，在吗','Hey Mina, are you there?'])
    assert.equal(directlyAddressed(text, names), true, text);
  for (const text of ['鲸鲸，你好','刚才和小小鱼聊过','小小鱼喜欢火锅','Minal，你好','小小鱼的声音','朋友说：“鱼宝，你呢？”'])
    assert.equal(directlyAddressed(text, names), false, text);
  assert.throws(() => callAliases('!!!'));
  assert.deepEqual(callAliases(''), []);
});
test('短上下文限制句数、长度和时间，使用一次后清空', t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:1000});
  const ctx = createCallContext();
  const remember = text => ctx.remember({sender:'123',nickname:'阿明',at:Date.now()},text);
  remember('过期');
  t.mock.timers.tick(60001);
  assert.doesNotMatch(ctx.take('嗨'), /过期/);
  for (const text of ['更早的话','火锅','饭团','可乐','鱼'.repeat(420)]) remember(text);
  const first = ctx.take('鱼宝，你呢？');
  assert.match(first,/阿明.*火锅/s);
  assert.doesNotMatch(first,/更早的话/);
  assert.ok(!first.includes('鱼'.repeat(401)));
  assert.equal(ctx.take('第二次'),'【语音通话】第二次');
  remember('超长问题时舍弃背景');
  assert.ok(ctx.take('问'.repeat(15993)).length <= 16000);
});

test('喊停需要直接称呼和独立的控制词，也接受无标点的转写', () => {
  const names = ['小小鱼','鱼宝'];
  for (const phrase of ['鱼宝，等一下！','小小鱼停一下','嘿，鱼宝，请等等吧。'])
    assert.equal(asksToStop(phrase,names), true, phrase);
  for (const phrase of ['鲸鲸，等一下','等一下','我对鱼宝说等一下','鱼宝，等一下再去买菜','鱼宝，我没叫你停下'])
    assert.equal(asksToStop(phrase,names), false, phrase);
});
test('让出话头的多种说法须组成完整请求', () => {
  const names = ['小小鱼','鱼宝'];
  for (const line of ['鱼宝，我先说两句','鱼宝，我可以插一句吗？','鱼宝，我有句话想说','小小鱼，先让我说完好吗？','鱼宝你能不能先听我把话讲完',
    '嘿，鱼宝，我想插一句话','鱼宝，稍等一下，我还没说完。','鱼宝，能让我补充一下吗？',
    '鱼宝，请不要继续念了','鱼宝，等一下我想先说两句','鱼宝，不好意思，我还没有讲完'])
    assert.equal(asksToStop(line,names),true,line);
  for (const line of ['我先说两句','昨天我跟鱼宝说让我先说完','小小鱼说她还没说完',
    '鱼宝，等一下我们去哪吃饭？','鱼宝，等一下，我们去哪吃饭？','鱼宝，别停，接着说',
    '鱼宝，我想补充一句，明天改时间','鱼宝，能不能等我把饭吃完？','鱼宝，她想先说两句',
    '鱼宝，为什么要让我说完？','鱼宝，我还没说完吗？你继续吧','鱼宝，我说的是“等一下”'])
    assert.equal(asksToStop(line,names),false,line);
});

test('追问以开口时间和上次提问者为准，支持省略问号', () => {
  const invitation = {sender:'甲',from:5000};
  assert.ok(isFollowUp('那明天呢。',invitation,'甲',19999));
  assert.ok(isFollowUp('那明天呢？',invitation,'甲',5000));
  assert.ok(!isFollowUp('那明天呢？',invitation,'乙',6000));
  assert.ok(!isFollowUp('那明天呢？',invitation,'甲',20000));
  assert.ok(!isFollowUp('那明天呢？',invitation,'甲',4999));
  assert.ok(!isFollowUp('我去拿杯水',invitation,'甲',6000));
  assert.ok(!isFollowUp('为什么',undefined,'甲',6000));
});
