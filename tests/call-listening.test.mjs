import test from 'node:test';
import assert from 'node:assert/strict';
import { createCallContext } from '../call-address.mjs';
import { createDialogue } from '../call-dialogue.mjs';
import { listeningChoice, naturalListening } from '../call-listening.mjs';
import { socialDefaults } from '../social.mjs';

const sticker='100000000000000001';
function setup() {
  const sender='100000000000000002';
  const roster={context:createCallContext(),dialogue:createDialogue([sender]),capturing:new Set()};
  const posts=[],steps=[];
  const state={current:true,paused:false,send:true};
  const client={user:{},rest:{post:async(path,{body})=>posts.push({path,body})}};
  const channel={id:'room',permissionsFor:()=>({has:()=>state.send}),
    guild:{stickers:{cache:new Map([[sticker,{id:sticker,name:'海獭'}]])}}};
  const turn={sender,roster,at:Date.now(),signal:new AbortController().signal};
  const config={social:{...socialDefaults,naturalListening:true,stickers:true}};
  const call={channel,queue:[],roster};
  const run=ask=>naturalListening({turn,call,config,client,heard:'今天好多事',ask,
    current:()=>state.current,paused:()=>state.paused,step:s=>steps.push(s)});
  return {roster,turn,config,run,posts,state,steps};
}

test('轻声短句由人格生成，拒绝动作标记、多行、长段、链接和任意频道文字',()=>{
  const allow=new Map([['海獭',sticker]]);
  for (const value of ['哎哟喂','这么巧呀！','噗哈哈','唔……'])
    assert.deepEqual(listeningChoice({action:'ack',value}),{action:'ack',text:value});
  for (const value of ['','[笑]','（叹气）','嗯\n哼','<@123>','https://a','长'.repeat(17),{}])
    assert.equal(listeningChoice({action:'ack',value}),undefined);
  for (const value of ['🐾🐾','<@123>','你好','@everyone'])
    assert.equal(listeningChoice({action:'emoji',value},true,allow),undefined);
  assert.equal(listeningChoice({action:'emoji',value:'🐾'},false,allow),undefined);
  assert.equal(listeningChoice({action:'sticker',value:'未知'},true,allow),undefined);
  assert.equal(listeningChoice({action:'sticker',value:'海獭'},true,allow).sticker,sticker);
});

test('沉默不触发发言，短背景只取一次，隔离判断使用成员编号，失效返回正常聊天',async()=>{
  const {roster,turn,run,posts}=setup();
  assert.equal(await run(()=>({action:'silent'})),true);
  assert.equal(posts.length,0);
  const recent=roster.dialogue.listening(turn.sender,'继续');
  assert.deepEqual(recent.近期发言,[['成员1','今天好多事']]);
  assert.ok(!JSON.stringify(recent).includes(turn.sender));
  assert.match(roster.context.take('然后呢'),/今天好多事/);
  assert.doesNotMatch(roster.context.take('再然后呢'),/今天好多事/);
  for (const ask of [()=>({action:'reply'}),()=>null,()=>({action:'???'}),()=>{throw Error();}])
    assert.equal(await run(ask),false);
});

test('有人继续开口或换人时立刻放弃未决判断，模型不响应取消也不阻塞、不补发',async()=>{
  for (const changed of [false,true]) {
    const {run,state,turn,posts,roster,config}=setup();
    config.social.callGestures=true;
    const gate=Promise.withResolvers();
    const pending=run(()=>gate.promise);
    state.current=!changed;
    turn.listening.abort();
    assert.equal(await pending,true);
    gate.resolve({action:'emoji',value:'🐾'});
    await Promise.resolve();
    assert.equal(posts.length,0);
    assert.equal(roster.context.take('继续').includes('今天好多事'),!changed);
  }
});

test('文字区手势需额外授权，暂停、缺权限、关闭贴纸和免打扰都不能绕过',async()=>{
  for (const mode of ['off','paused','permission','stickers','quiet','midway','ok']) {
    const {run,config,state,posts}=setup();
    config.social.callGestures=mode!=='off';
    state.paused=mode==='paused';
    state.send=mode!=='permission';
    config.social.stickers=mode!=='stickers';
    if (mode==='quiet') {
      const h=new Date().getHours();
      config.social.from=h<12?'00:00':'12:00';
      config.social.to=h<12?'12:00':'00:00';
    }
    await run((peer,prompt,data)=>{
      if (mode==='midway') state.paused=true;
      assert.equal(data.贴纸.length,Number(['ok','midway'].includes(mode)));
      return {action:'sticker',value:'海獭'};
    });
    assert.equal(posts.length,Number(mode==='ok'),mode);
    if (posts.length) {
      assert.equal(posts[0].path,'/channels/room/messages');
      assert.deepEqual(posts[0].body.sticker_ids,[sticker]);
      assert.equal(posts[0].body.content,undefined);
    }
  }
});
