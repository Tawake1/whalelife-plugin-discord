import test from 'node:test';
import assert from 'node:assert/strict';
import { deliver, incoming, resolveReply, splitText } from '../transport.mjs';
import { validate } from '../plugin.mjs';

const bot = '100000000000000001', owner = '100000000000000002', room = '100000000000000003';
const server = '100000000000000004', other = '100000000000000005', mid = '100000000000000006';
const config = { enabled: true, token: 'fake', owner, channels: [room], persona: 'whale' };
const dm = { type: 0, author: { id: owner, username: '青' }, mentions: [], content: '晚上好', id: mid, channel_id: room };
const guild = { ...dm, guild_id: server, mentions: [{ id: bot }], content: '<@!' + bot + '> 你好' };
const signal = new AbortController().signal;

test('私信用户、频道、真实提及与发件人过滤', () => {
  assert.equal(incoming(dm, bot, config).peer, 'dm:' + owner);
  assert.deepEqual(incoming(guild, bot, config), { peer: 'guild:' + server + ':' + room, sender: owner, messageId: mid,
    text: '你好', senderProfile: { nickname: '青' } });
  for (const event of [{ ...dm, author: { id: other } }, { ...dm, author: { id: bot } },
    { ...dm, author: { id: owner, bot: true } }, { ...dm, webhook_id: mid }, { ...dm, type: 7 },
    { ...guild, channel_id: other }, { ...guild, mentions: [] }, { ...guild, content: '随便聊聊' },
    { ...guild, content: '<@' + bot + '>' }, { ...guild, guild_id: null }]) assert.equal(incoming(event, bot, config), undefined);
});

test('限制空配置与非字符串 ID', () => {
  for (const fields of [{ token: '' }, { owner: '', channels: [] }, { channels: [123] }, { owner: 'abc' }])
    assert.throws(() => validate({ ...config, ...fields }));
  assert.equal(validate(config), config);
});

test('长消息准确分段并保持 emoji 完整', () => {
  const text = '鲸'.repeat(1999) + '🐋' + '星 星\n'.repeat(1200) + '。';
  const parts = splitText(text);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(p => p.length <= 2000 && p.isWellFormed()));
  assert.deepEqual(splitText('   '), []);
});

test('分段确认、稳定 nonce、禁止群体提及、失败后停止', async () => {
  const sent = [];
  const msg = { account: bot, peer: 'guild:' + server + ':' + room, text: '鲸'.repeat(4900), deliveryId: 'delivery', replyTo: mid };
  const rest = { async post(path, { body }) {
    assert.equal(path, '/channels/' + room + '/messages');
    sent.push(body);
    return { id: mid, channel_id: room };
  } };
  await deliver(rest, msg, config, bot, signal);
  assert.equal(sent.length, 3);
  const first = sent.splice(0);
  assert.equal(new Set(first.map(p => p.nonce)).size, 3);
  assert.ok(first.every(p => p.enforce_nonce && !p.allowed_mentions.parse.length));
  assert.ok(first[0].message_reference);
  assert.equal(first[1].message_reference, undefined);
  await deliver(rest, msg, config, bot, signal);
  assert.deepEqual(sent, first);
  let calls = 0;
  await assert.rejects(deliver({ post: async () => {
    if (++calls === 2) throw Error('network');
    return { id: mid, channel_id: room };
  } }, msg, config, bot, signal), /已确认 1 段/);
  assert.equal(calls, 2);
  await assert.rejects(deliver(rest, msg, { ...config, channels: [] }, bot, signal), /允许范围/);
  await assert.rejects(deliver(rest, msg, config, bot, AbortSignal.abort()));
});

test('确认私信收件人后才投递', async () => {
  const msg = { account: bot, peer: 'dm:' + owner, text: '你好', deliveryId: '1' };
  let calls = 0;
  await assert.rejects(deliver({ post: async () => {
    calls++; return { id: room, type: 1, recipients: [{ id: other }] };
  } }, msg, config, bot, signal), /收件人/);
  assert.equal(calls, 1);
});

const reference = { type: 0, message_id: other, channel_id: room };
const original = { id: other, channel_id: room, author: { id: bot, username: '鲸鲸' }, content: '原句：天快亮了。' };
const reply = { ...guild, type: 19, message_reference: reference, referenced_message: original };

test('同一位置回复当前机器人可省略提及，其他引用仍需提及', () => {
  const result = incoming(reply, bot, config);
  assert.equal(result.sender, owner);
  assert.ok(result.text.includes(original.content));
  assert.ok(result.text.includes('"作者ID":"' + bot + '"'));
  assert.ok(result.text.endsWith('【当前发言】你好'));
  assert.ok(incoming({ ...reply, mentions:[], content:'这句什么意思？' }, bot, config));
  for (const change of [{referenced_message:null},{referenced_message:{...original, author:{id:other}}},
      {message_reference:{...reference,type:1}}, {message_reference:{...reference,channel_id:other}}])
    assert.equal(incoming({...reply, ...change, mentions:[], content:'这句什么意思？'}, bot, config), undefined);
  assert.equal(incoming({ ...reply, channel_id: other }, bot, config), undefined);
  const dmReply = { ...dm, type: 19, message_reference: reference, referenced_message: original };
  assert.ok(incoming(dmReply, bot, config).text.includes(original.content));
  assert.ok(!incoming({ ...dmReply, referenced_message: { ...original, author: {id: other} } }, bot, config).text.includes(original.content));
});

test('缺失原文、跨频道、错误引用 ID、转发均不会带入引用文字', () => {
  for (const change of [{ referenced_message: null }, { referenced_message: undefined },
    { referenced_message: { ...original, content: '' } }, { referenced_message: { ...original, channel_id: other } },
    { referenced_message: { ...original, guild_id: other } }, { message_reference: { ...reference, channel_id: other } },
    { message_reference: { ...reference, type: 1 } }, { message_reference: { ...reference, message_id: mid } }]) {
    const result = incoming({ ...reply, ...change }, bot, config);
    assert.match(result.text, /原消息文字不可用/);
    assert.ok(result.text.endsWith('你好'));
    assert.ok(!result.text.includes(original.content));
  }
});

test('引用只读取一层，长文本在完整 Unicode 字符处截断', () => {
  const long = { ...original, content: '🐋'.repeat(1501), referenced_message: { content: 'nested-secret' } };
  const result = incoming({ ...reply, referenced_message: long }, bot, config);
  assert.equal(result.text.match(/🐋/gu).length, 1500);
  assert.match(result.text, /已截断/);
  assert.doesNotMatch(result.text, /nested-secret/);
});

test('音频被 Discord 明确拒绝才改发文字，发送结果未知时停止', async () => {
  const msg = {account:bot,peer:'dm:'+owner,text:'原回复',deliveryId:'voice-test',replyTo:mid};
  for (const status of [413,502]) {
    const sent = [];
    const rest = {post:async (path,options) => {
      if (path === '/users/@me/channels') return {type:1,id:room,recipients:[{id:owner}]};
      sent.push(options);
      if (options.files) throw Object.assign(Error(),{status});
      return {id:mid,channel_id:room};
    }};
    const result = deliver(rest,msg,config,bot,signal,null,async()=>({name:'reply.mp3',data:Buffer.alloc(5)}));
    if (status === 413) {
      await result;
      assert.equal(sent.length,2);
      assert.equal(sent[1].body.content,msg.text);
      assert.equal(sent[0].body.nonce,sent[1].body.nonce);
    } else {
      await assert.rejects(result,/未确认语音/);
      assert.equal(sent.length,1);
    }
  }
});

test('最近回复最多五次，并发发送各自更新，临时消息和错误原文不外泄', async () => {
  const history = [];
  const msg = {account:bot, peer:'guild:'+server+':'+room, text:'不能出现在状态里', deliveryId:'d'};
  const send = (post, extra={}) => deliver({post},{...msg,...extra},config,bot,signal,null,null,{history});
  const ok = () => ({id:mid,channel_id:room});
  for (let i=0; i<5; i++) await send(ok);
  const oldest = history.at(-1);
  const gate = Promise.withResolvers();
  const slow = send(() => gate.promise, {text:'鲸'.repeat(4300)});
  await assert.rejects(send(async () => { throw Object.assign(Error('私密错误'),{status:403,code:50013}); }), /未确认/);
  await send(ok, {transient:true});
  assert.equal(history.length,5);
  assert.ok(!history.includes(oldest));
  assert.deepEqual(history[0],{at:history[0].at,scope:'guild',format:'text',state:'failed',confirmed:0,total:1,http:403,code:50013});
  assert.equal(history[1].state,'sending');
  gate.resolve(ok());
  await slow;
  assert.deepEqual(history[1],{at:history[1].at,scope:'guild',format:'text',state:'sent',confirmed:3,total:3});
  assert.doesNotMatch(JSON.stringify(history),/鲸|不能出现|私密错误|10000000000000000/);
  await assert.rejects(send(async () => { throw Object.assign(Error('创建私信失败'),{status:403,code:50007}); },{peer:'dm:'+owner}));
  assert.deepEqual(history[0],{at:history[0].at,scope:'dm',format:'text',state:'failed',confirmed:0,total:0,http:403,code:50007});
});

test('语音、拒绝后改发文字和未确认的语音在排查页分别标记',async () => {
  for (const status of [0,413,502]) {
    const history = [];
    const msg = {account:bot,peer:'dm:'+owner,text:'鲸'.repeat(2400),deliveryId:'voice-test'};
    const rest = {async post(path,options) {
      if (path === '/users/@me/channels') return {type:1,id:room,recipients:[{id:owner}]};
      if (status && options.files) throw Object.assign(Error(),{status});
      return {id:mid,channel_id:room};
    }};
    const result = deliver(rest,msg,config,bot,signal,null,async()=>({name:'reply.mp3'}),{history});
    if (status === 502) await assert.rejects(result,/未确认语音/);
    else await result;
    const row = history[0];
    assert.equal(row.format,status === 413 ? 'fallback' : 'audio');
    assert.equal(row.state,status === 502 ? 'uncertain' : 'sent');
    assert.equal(row.confirmed,status === 502 ? 0 : status === 413 ? 2 : 1);
    assert.equal(row.http,status === 502 ? 502 : undefined);
  }
});

test('只补查同位置缺失的一层回复，不读取已删除、转发或跨频道原文',async()=>{
  const missing={...reply,referenced_message:undefined};
  const paths=[];
  const rest={get:async path=>{paths.push(path);return original;}};
  const resolved=await resolveReply(missing,bot,rest,signal);
  assert.match(incoming(resolved,bot,config).text,/原句：天快亮了/);
  for(const invalid of [reply,{...missing,referenced_message:null}, ...[
    {channel_id:undefined},{channel_id:other},{guild_id:other},{type:1},{message_id:mid},{message_id:'bad'}
  ].map(change=>({...missing,message_reference:{...reference,...change}}))]) {
    assert.equal(await resolveReply(invalid,bot,rest,signal),invalid);
  }
  assert.deepEqual(paths,['/channels/'+room+'/messages/'+other]);
  for(const get of [async()=>{throw Error('forbidden');},async()=>({...original,channel_id:other}),
    async()=>({...original,id:mid}),async()=>({...original,guild_id:other})])
    assert.equal(await resolveReply(missing,bot,{get},signal),missing);
  await assert.rejects(resolveReply(missing,bot,rest,AbortSignal.abort()),{name:'AbortError'});
});

test('引用保留作者、时间、附件说明和贴纸，不把地址、嵌套引用或旧命令当成本轮消息',()=>{
  const quoted={...original,content:'<a:hello:'+mid+'>',timestamp:'2025-04-02T14:22:00Z',
    attachments:[{content_type:'image/png',description:'蓝色的猫',url:'secret-url'}],
    sticker_items:[{id:other,name:'晚安'}],referenced_message:{content:'secret-nested'}};
  const text=incoming({...reply,referenced_message:quoted},bot,{...config,customEmojis:true}).text;
  assert.match(text,/2025-04-02.*:hello:.*晚安.*蓝色的猫/);
  assert.doesNotMatch(text,/secret/);
  assert.match(text,/【当前发言】你好$/);
  const packet={...dm,content:'',sticker_items:[{id:other,format_type:3,name:'挥手'}]};
  assert.match(incoming(packet,bot,config).text,/挥手/);
  assert.equal(incoming(packet,bot,{...config,stickers:false}),undefined);
  assert.equal(incoming({...packet,guild_id:server},bot,config),undefined);
});
