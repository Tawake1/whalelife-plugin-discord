import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType as Type, PermissionFlagsBits as Flags } from 'discord.js';
import { channelChoices } from '../plugin.mjs';
import { channelRows } from '../settings-channels.mjs';
import { channelEdits } from '../settings-dialogs.mjs';

test('只返回当前 Bot 可见的可选频道元数据，区分发言和通话权限',()=>{
  const guild = {id:'100000000000000001',name:'蓝鲸湾',available:true};
  const cache = new Map();
  const client = {channels:{cache},user:{id:'100000000000000002'}};
  function add(type,except,options={}) {
    const id = String(200000000000000000n + BigInt(cache.size));
    cache.set(id,{guild,type,name:'闲聊',permissionsFor(user) {
      assert.equal(user,client.user);
      return {has:flag=>flag!==except};
    },get messages() { throw Error('不应读取消息'); },...options});
    return id;
  }
  const text = add(Type.GuildText,Flags.ReadMessageHistory);
  const news = add(Type.GuildAnnouncement,Flags.SendMessages);
  const room = add(Type.GuildVoice,Flags.Speak);
  const closed = add(Type.GuildVoice,Flags.Connect);
  const open = add(Type.GuildVoice);
  const thread = add(Type.PublicThread,Flags.SendMessagesInThreads,{parentId:text});
  const joined = add(Type.PrivateThread,null,{joined:true});
  add(Type.PrivateThread,null,{joined:false});
  add(Type.PublicThread,null,{archived:true});
  add(Type.GuildText,Flags.ViewChannel);
  add(Type.GuildText,null,{guild:{...guild,available:false}});
  add(Type.GuildText,null,{permissionsFor:()=>null});
  add(Type.DM,null,{guild:null});
  add(Type.GuildStageVoice);
  add(Type.GuildForum);
  const rows = channelChoices(client);
  assert.deepEqual(rows,[
    [text,'text',true],[news,'text',false],[room,'voice',false],[closed,'voice',false],
    [open,'voice',true],[thread,'thread',false],[joined,'thread',true]
  ].map(([id,kind,allowed])=>({id,kind,allowed,name:'闲聊',server:guild.name,serverId:guild.id,
    ...(id===thread?{parentId:text}:{}),
    permissions:kind==='voice' ? {查看频道:true,连接:id!==closed,说话:id!==room} :
      {查看频道:true,发送消息:allowed,读取历史:id!==text}})));
});

test('频道变更忽略重复项和排序，显示服务器名或手填 ID',()=>{
  const labels = new Map([['2','星光岛 / 闲聊 · 2']]);
  for (const name of ['channels','callChannel','socialChannels']) {
    assert.deepEqual(channelEdits({name,defaultValue:'1,3',value:'3，2\n2'},labels),['移除 1','新增 星光岛 / 闲聊 · 2']);
    assert.deepEqual(channelEdits({name,defaultValue:'1,3',value:'3\n1'},labels),['','']);
  }
  assert.deepEqual(channelEdits({name:'token',value:'secret'},labels),[]);
});

test('频道页按类型分组，父频道继承不扩大自主参与，保留无法匹配的 ID',()=>{
  const list=[{id:'1',kind:'text'},{id:'2',kind:'thread',parentId:'1'},{id:'3',kind:'voice'}];
  const text=new Set(['1','4']),voice=new Set(['3','5']),social=new Set(['1']);
  const rows=(tab,inherit=true)=>channelRows(list,text,voice,social,inherit,tab);
  assert.deepEqual(rows('channel-hub').map(r=>r.id),['1','2','4']);
  assert.deepEqual(rows('channel-voice').map(r=>r.id),['3','5']);
  const check=rows('channel-hub');
  assert.equal(check.length,3);
  assert.equal(check[1].explicit,false);
  assert.equal(check[1].inherited,true);
  assert.equal(check[1].participate,false);
  assert.equal(rows('channel-hub',false)[1].inherited,false);
  assert.equal(check[2].permissions,undefined);
  assert.deepEqual([...text],['1','4']);
  assert.deepEqual([...voice],['3','5']);
  assert.deepEqual([...social],['1']);
});

test('离线、手填类型错误或单项撤销后仍能发现需要核对的频道',()=>{
  const text=new Set(['3']),voice=new Set(['1']),social=new Set(['2']);
  const list=[{id:'1',kind:'text'},{id:'2',kind:'text'},{id:'3',kind:'voice'}];
  const audit=['channel-voice','channel-hub'].flatMap(tab=>channelRows(list,text,voice,social,false,tab));
  assert.deepEqual(audit.filter(r=>r.wrongKind).map(r=>r.id),['1','3']);
  const offline=channelRows([],text,voice,social,false,'channel-hub');
  assert.deepEqual(offline.map(r=>r.id),['3','2']);
  assert.equal(offline[1].explicit,false);
  assert.equal(offline[1].participate,true);
});
