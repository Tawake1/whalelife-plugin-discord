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
  assert.equal(calls.diagnostics().inCall,true);
  await calls.serverControl(input('wrong-while-connected'),'elsewhere','加入');
  assert.ok(calls.diagnostics().roomStatus.startsWith('已接通'));
  assert.ok(calls.diagnostics().roomStatus.endsWith(wrongServer));
  assert.match(await calls.serverControl(input('wrong'),'a','离开'),/当前服务器没有/);
  assert.match(await calls.serverControl(input('leave'),'b','离开'),/已挂断/);
  assert.equal(calls.diagnostics().inCall,false);
  assert.match(await calls.serverControl(input('join'),'b','加入'),/已接通/);
  await calls.control(input('end'),'鲸鲸挂断');
  b.voiceStates.cache.get(owner).channelId = 'other';
  assert.match(await calls.serverControl(input('outside'),'b','加入'),/请先进入/);
  assert.match(await calls.control(input('outside-dm'),'鲸鲸通话'),/请进入已设置/);
  assert.deepEqual(joined,[second,second]);
});

test('最后一位离开时立即中断录音并静默退房，缓存更新也能兜底',async t => {
  t.mock.timers.enable({apis:['setInterval']});
  const owner='100000000000000003', bot='100000000000000004', friend='100000000000000005';
  const lifetime=new AbortController();
  t.after(()=>lifetime.abort());
  const states=new Map([[bot,{id:bot,channelId:first}]]);
  const guild={id:'g',available:true,voiceStates:{cache:states}};
  const room={id:first,guild,type:2,permissionsFor:()=>({has:()=>true})};
  const client=Object.assign(new EventEmitter(),{user:{id:bot},channels:{fetch:async()=>room}});
  let left=0, onSpeaker, recording;
  const notices=[];
  const calls=createCalls({ctx:{},client,signal:lifetime.signal,config:{owner,callChannel:first,callGuest:friend},
    notify:async message=>{notices.push(message);},
    driver:async()=>({connectRoom(channel,group,signal) {
      signal.addEventListener('abort',()=>left++);
      return {ready:async()=>{},onSpeaker(fn){onSpeaker=fn;},capture(id,signal) {
        recording=signal;
        return new Promise(resolve=>signal.addEventListener('abort',()=>resolve()));
      }};
    }})});
  const enter = async messageId => {
    states.set(owner,{id:owner,channelId:first});
    assert.match(await calls.control({sender:owner,messageId},'鲸鲸通话'),/已接通/);
  };
  const leave = id => {
    states.delete(id);
    client.emit('voiceStateUpdate',{channelId:first},{id,guild,channelId:null});
  };
  await enter('one');
  onSpeaker(owner);
  assert.equal(recording.aborted,false);
  leave(owner);
  assert.equal(recording.aborted,true);
  assert.match(calls.diagnostics().roomStatus,/已自动离开/);
  assert.equal(left,1);
  await enter('two');
  t.mock.timers.tick(5000);
  assert.equal(left,1);
  states.delete(owner);
  t.mock.timers.tick(5000);
  assert.equal(left,2);
  assert.deepEqual(notices,[]);
  await enter('three');
  states.set(friend,{id:friend,channelId:first});
  client.emit('voiceStateUpdate',{channelId:null},{id:friend,channelId:first,guild});
  assert.equal(left,2);
  leave(owner);
  assert.equal(left,3);
  assert.match(notices[0],/你已离开/);
  leave(friend);
  t.mock.timers.tick(10000);
  assert.equal(left,3);
});
