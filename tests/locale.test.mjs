import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {configFromSaved} from '../plugin.mjs';
import {setupPage} from '../settings.mjs';
import {notice} from '../locale.mjs';
import {diagnosticSummary,supportPanel} from '../support.mjs';
import {registerCommand,handleCommand,voiceCommand} from '../commands.mjs';

test('语言兼容旧配置、英文引导保留用户数据和脚本 CSP，反馈链接不带配置',()=>{
  for (const language of [undefined,'fr',null]) assert.equal(configFromSaved({language}).language,'zh-CN');
  const config=configFromSaved({language:'en',token:'SECRET-DO-NOT-SEND',persona:'p'});
  const routes=new Map();
  setupPage({web:{page:(path,fn)=>routes.set(path,fn),api(){}}},{
    state:()=>({config,firstRun:true,personas:[{id:'p',name:'连接<测试>'}],imageModels:[]})
  });
  let html,policy;
  routes.get('/plugins/discord/settings')({},{
    writeHead(code,headers){assert.equal(code,200);policy=headers['Content-Security-Policy'];},
    end(content){html=content;}
  });
  assert.ok(html.includes('<html lang="en">') && html.includes('Everyday chat'));
  assert.ok(html.includes('&#36830;&#25509;&lt;') && !html.includes('SECRET-DO-NOT-SEND'));
  assert.match(html,/for="callTopicSeconds">After a pause/);
  assert.match(html,/speak or stay quiet/);
  assert.match(html,/Group call responses/);
  assert.match(html,/fast model with reasoning turned off/);
  assert.match(html,/Natural listening or call tools may add a decision/);
  assert.match(html,/Natural listening in one-on-one calls/);
  assert.match(html,/Join naturally[\s\S]*When addressed[\s\S]*Reply every time/);
  assert.match(html,/Use my status and game in group calls/);
  assert.ok(html.includes('Presence sensing') && html.includes('id="presence-options" hidden'));
  assert.match(notice('请在「在场感」中至少选择一种状态，或关闭「状态感知」。','en'),/^Select at least one/);
  assert.ok(html.includes('Notice guests’ public games automatically') && !html.includes('/voice game'));
  const nav=html.match(/<nav id="settings-nav"[\s\S]+?<\/nav>/)[0];
  assert.match(nav,/<a href="#channel-hub"><svg[^]*?<\/svg>Channel Access<\/a>/);
  assert.match(html,/<section id="channel-hub"><h2[^>]*><svg[^]*?<\/svg>Channels & permissions<\/h2>/);
  const script=html.match(/<script>([\s\S]+?)<\/script>/)[1];
  assert.ok(policy.includes(createHash('sha256').update(script).digest('base64')));
  const links=[...html.matchAll(/href="([^"]+\/issues\/new\?[^"]+)"/g)];
  assert.equal(links.length,2);
  for(const [,href] of links){
    const url=new URL(href.replaceAll('&amp;','&'));
    assert.equal(url.origin+url.pathname,'https://github.com/Tawake1/whalelife-plugin-discord/issues/new');
    assert.match(url.searchParams.get('body'),/Public issue/);
    assert.doesNotMatch(href,/gmail|SECRET|3269141406|Connection%20error/);
  }
});

test('诊断只提取允许的错误码，排除账号、报错原文和其他配置',()=>{
  for(const code of ['ECONNRESET','4004','SECRET','12345678901234567']){
    const state={enabled:true,account:'12345678901234567',token:'SECRET',lastError:'Host SECRET · 错误码 '+code};
    const summary=diagnosticSummary(state);
    assert.doesNotMatch(summary,/SECRET|12345678901234567/);
    assert.ok(summary.endsWith(['ECONNRESET','4004'].includes(code)?code:'N/A'));
    assert.equal(diagnosticSummary({...state,lastError:notice(state.lastError,'en')}),summary);
  }
  const image='图3超过 2 MiB（当前模型的单图上限），已跳过。请压缩后单独重发。';
  assert.equal(notice(image,'zh-CN'),image);
  assert.match(notice(image,'en'),/^Image 3 exceeds 2 MiB[^一-龥]+$/);
});

test('命令注册仅补齐本插件的本地化，保留原名和其他翻译，英文交互使用原名分发',async()=>{
  const account='100000000000000001',id='100000000000000002',member='100000000000000003';
  const signal=new AbortController().signal;
  const command={...voiceCommand,id,name_localizations:{fr:'appel'},options:voiceCommand.options.map(({name,type,description})=>({name,type,description}))};
  let patches=0;
  const rest={get:async()=>[command],patch:async(path,{body})=>{patches++;Object.assign(command,body);}};
  let failure;
  const conflict={...rest,patch:async()=>{throw Error('conflict');}};
  assert.equal(await registerCommand(conflict,account,signal,voiceCommand,true,e=>failure=e.message),id);
  assert.equal(failure,'conflict');
  for(const enabled of [false,true,true])assert.equal(await registerCommand(rest,account,signal,voiceCommand,enabled),id);
  assert.equal(patches,1);
  assert.equal(command.name,'鲸鲸');
  assert.equal(command.name_localizations.fr,'appel');
  assert.equal(command.name_localizations['en-GB'],'voice');
  assert.deepEqual(command.options.map(o=>o.name_localizations['en-US']),['join','leave']);
  let reply;
  await handleCommand({id:member,application_id:account,guild_id:member,token:'test',type:2,
    member:{user:{id:member}},data:{id,name:'鲸鲸',type:1,options:[{name:'加入',type:1}]}},
    {account,voiceCommandId:id,signal,getConfig:()=>({language:'en'}),rest:{
      async post(path,{body}){assert.equal(body.data.flags,64);},async patch(path,{body}){reply=body.content;}
    }});
  assert.match(reply,/Only the configured DM user/);
});

test('反馈草稿区分问题与建议，邮箱可复制，Gmail 只预填收件人',()=>{
  for(const en of [false,true]) {
    const html=supportPanel({},en);
    assert.doesNotMatch(html,/mailto:/i);
    const address=html.match(/id="copy-email"[^>]*><b>([^<]+)<\/b>/)[1];
    const links=[...html.matchAll(/<a target="_blank" rel="noopener noreferrer" href="([^"]+)"/g)]
      .map(([,href])=>new URL(href.replaceAll('&amp;','&')));
    const drafts=links.filter(u=>u.pathname.endsWith('/issues/new'));
    assert.deepEqual(drafts.map(u=>u.searchParams.get('title').trim()),['[Bug]','[Feature]']);
    assert.ok(drafts[0].searchParams.get('body').includes(en?'Steps to reproduce':'复现步骤'));
    assert.ok(drafts[1].searchParams.get('body').includes(en?'Use case':'使用场景'));
    const mail=links.find(u=>u.origin==='https://mail.google.com');
    assert.deepEqual(Object.fromEntries(mail.searchParams),{view:'cm',fs:'1',to:address});
  }
});
