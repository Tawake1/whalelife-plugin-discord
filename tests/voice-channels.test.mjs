import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { voiceChannelIds } from '../voice-channels.mjs';
import { createCalls } from '../calls.mjs';

const first = '100000000000000001', second = '100000000000000002';
test('语音频道兼容旧 ID、换行及中英文逗号，提示粘连的 ID', () => {
  assert.deepEqual(voiceChannelIds(''), []);
  assert.deepEqual(voiceChannelIds(first), [first]);
  assert.deepEqual(voiceChannelIds(first+'，'+second+'\n'+first+','), [first,second]);
  assert.throws(() => voiceChannelIds(first+second), /逗号或换行/);
  assert.throws(() => voiceChannelIds('abc'), /17 至 20/);
});

test('第二个许可房间可由私信及服务器命令接通，其他服务器不能挂断', async () => {
  const owner = '100000000000000003';
  const guild = id => ({id, available:true, voiceStates:{cache:new Map()}, channels:{cache:new Map()}});
  const a = guild('a'), b = guild('b');
  b.voiceStates.cache.set(owner,{id:owner,channelId:second});
  const room = (id,guild) => ({id,guild,type:2,permissionsFor:()=>({has:()=>true})});
  a.channels.cache.set(first, room(first,a));
  b.channels.cache.set(second, room(second,b));
  const client = Object.assign(new EventEmitter(), {user:{id:'bot'},guilds:{cache:new Map([[a.id,a],[b.id,b]])},
    channels:{fetch:async id=>b.channels.cache.get(id)}});
  const joined = [];
  const calls = createCalls({ctx:{}, client,config:{owner,callChannel:first+'\n'+second},signal:new AbortController().signal,
    driver:async()=>({connectRoom(channel){ joined.push(channel.id); return {ready:async()=>{},onSpeaker(){}}; }})});
  const input = messageId => ({messageId,sender:owner});
  const wrongServer = await calls.serverControl(input('wrong-guild'),'elsewhere','加入');
  assert.match(wrongServer,/所属服务器/);
  assert.equal(calls.diagnostics().roomStatus,wrongServer);
  assert.match(await calls.control(input('dm'),'鲸鲸通话'),/已接通/);
  await calls.serverControl(input('wrong-while-connected'),'elsewhere','加入');
  assert.ok(calls.diagnostics().roomStatus.startsWith('已接通'));
  assert.ok(calls.diagnostics().roomStatus.endsWith(wrongServer));
  assert.match(await calls.serverControl(input('wrong'),'a','离开'),/当前服务器没有/);
  assert.match(await calls.serverControl(input('leave'),'b','离开'),/已挂断/);
  assert.match(await calls.serverControl(input('join'),'b','加入'),/已接通/);
  await calls.control(input('end'),'鲸鲸挂断');
  b.voiceStates.cache.get(owner).channelId = 'other';
  assert.match(await calls.serverControl(input('outside'),'b','加入'),/请先进入/);
  assert.match(await calls.control(input('outside-dm'),'鲸鲸通话'),/请进入已设置/);
  assert.deepEqual(joined,[second,second]);
});
