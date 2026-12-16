import test from 'node:test';
import assert from 'node:assert/strict';
import {guildEmojis, emojiReference, renderEmojis} from '../guild-emoji.mjs';
import {reactionReply} from '../transport.mjs';

const id='100000000000000001', other='100000000000000002';
const guild = entries => ({emojis:{cache:entries},members:{me:{roles:{cache:new Map([['allowed',{}]])}}}});
const fish = {id,name:'fish',available:true};
const wave = {id:other,name:'wave',animated:true};
const catalog = guildEmojis(guild([fish,wave]));

test('只用当前服务器能使用的表情，跳过角色限制、重名和停用项', () => {
  const restricted = {cache:new Map([['private',{}]])};
  const allowed = {cache:new Map([['allowed',{}]])};
  for (const entries of [[{...fish,roles:restricted}],[{...wave,available:false}],[fish,{...fish,id:other}],[{...fish,name:'bad :name:'}]])
    assert.equal(guildEmojis(guild(entries)).size,0);
  assert.equal(guildEmojis(guild([{...fish,roles:allowed}])).size,1);
  assert.equal(guildEmojis(undefined).size,0);
  assert.equal(reactionReply(':fish:',guildEmojis(guild([wave]))),undefined);
  assert.equal(reactionReply('<:fish:'+other+'>',catalog),undefined);
  assert.equal(renderEmojis('<:fish:'+other+'>',catalog),':fish:');
});

test('静态及动态表情可单独回应或插入正文，保护代码、链接和长度上限', () => {
  assert.equal(renderEmojis(':fish::wave:',catalog),'<:fish:'+id+'><a:wave:'+other+'>');
  assert.equal(reactionReply(':fish:',catalog).emoji,'fish:'+id);
  assert.equal(reactionReply(':wave:\n晚安！',catalog).body,'晚安！');
  for (const source of ['https://example.org/:wave:', '`:wave:`', '```\n:fish:\n```', ':unknown:', '鲸'.repeat(1994)+':fish:'])
    assert.equal(renderEmojis(source,catalog),source);
});

test('大服务器优先提供本轮点到的表情，参考资料只含有限个名称', () => {
  const entries=Array.from({length:100},(_,i)=>({name:'whale_'+i,id:String(BigInt(id)+BigInt(i))}));
  const note=emojiReference(guildEmojis(guild(entries)),'你好 :whale_99:');
  assert.match(note, /:whale_99:/);
  assert.doesNotMatch(note, /:whale_98:|1000000000000/);
  assert.ok(note.length < 700);
});
