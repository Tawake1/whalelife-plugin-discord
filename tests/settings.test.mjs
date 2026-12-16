import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { connectionMood } from '../settings-theme.mjs';
import { setupPage } from '../settings.mjs';
import { socialDefaults } from '../social.mjs';

function render() {
  const paths = new Map();
  setupPage({web:{page:(route, handler)=>paths.set(route,handler),api(){}}}, {
    state:()=>({
      config:{enabled:true,token:'example-secret',social:socialDefaults,imageModel:'demo',imageLimitsMiB:{}},
      personas:[],imageModels:[{id:'demo',name:'<example>'}],online:true
    })
  });
  let html,policy;
  paths.get('/plugins/discord/settings')({}, {
    writeHead(status, headers) { assert.equal(status,200); policy=headers['Content-Security-Policy']; },
    end(value) { html=value; }
  });
  return {html,policy};
}

test('设置搜索与导航脚本受 CSP 保护，已保存的令牌不进入页面',()=>{
  const {html,policy}=render();
  const script=html.match(/<script>([\s\S]+?)<\/script>/)[1];
  const hash=createHash('sha256').update(script).digest('base64');
  assert.ok(policy.includes("script-src 'sha256-"+hash+"'"));
  assert.doesNotMatch(html,/example-secret|<example>/);
  assert.match(html,/data-start="connection"/);
  assert.match(html,/id="search-dialog"/);
});

test('每个导航目标有对应页面，所有页签共用一个设置表单',()=>{
  const {html}=render();
  const body=html.slice(html.indexOf('<main>'));
  const tabs=[...body.matchAll(/data-pane="([^"]+)"/g)].map(m=>m[1]);
  const sections=[...body.matchAll(/<section id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(tabs).size,tabs.length);
  const form=body.match(/<form id="discord-settings-form"[\s\S]+?<\/form>/)[0];
  for (const [,hash] of body.matchAll(/href="#([^"]+)"/g))
    assert.ok(tabs.includes(hash)||sections.includes(hash),hash);
  for (const key of tabs) {
    assert.ok(form.includes('data-pane="'+key+'"'),key);
    assert.ok(body.includes('href="#'+key+'"'),key);
  }
  for (const name of ['callVolume','social_textVoice','bubbleRule','token','owner','callChannel'])
    assert.equal(form.split('name="'+name+'"').length,2,name);
});

test('首次配置开启三种表情互动，升级保留明确设置及旧版缺省值', async () => {
  const {configFromSaved} = await import('../plugin.mjs');
  const flags = saved => {
    const {reactions,social} = configFromSaved(saved);
    return [reactions,social.stickers,social.feedback];
  };
  assert.deepEqual(flags({}),[true,true,true]);
  assert.deepEqual(flags({enabled:false}),[true,false,false]);
  assert.deepEqual(flags({reactions:false,social:{feedback:true}}),[false,false,true]);
  assert.deepEqual(flags({social:{stickers:true,feedback:false}}),[true,true,false]);
  const fresh=configFromSaved({});
  assert.deepEqual(fresh.social,{...socialDefaults,stickers:true,feedback:true});
  assert.equal(fresh.enabled,false);
  assert.equal(fresh.replyIntent,false);
  assert.equal(socialDefaults.stickers,false);
  assert.equal(socialDefaults.feedback,false);
});

test('排查区仅在语音频道权限已确认时显示对勾，缺项给出对应建议',async()=>{
  const {roomPermissions} = await import('../settings-theme.mjs');
  const room={kind:'voice',permissions:{查看频道:true,连接:true,说话:true}};
  assert.deepEqual(roomPermissions(room).checks.map(c=>c.ok),[true,true,true]);
  assert.equal(roomPermissions(room).note,'');
  room.permissions.说话=false;
  const missing=roomPermissions(room);
  assert.equal(missing.warning,true);
  assert.match(missing.note,/「说话」/);
  assert.doesNotMatch(missing.note,/「连接」/);
  for (const kind of ['offline','unknown','text','other'])
    assert.deepEqual(roomPermissions({...room,kind}).checks,[]);
  delete room.permissions.说话;
  assert.deepEqual(roomPermissions(room).checks,[]);
  assert.deepEqual(roomPermissions({kind:'voice'}).checks,[]);
});

test('鲸鱼状态以当前连接和已接通的通话为准，忽略历史错误和频道名',()=>{
  const on = {enabled:true, online:true, lastError:'旧错误'};
  const off = {enabled:true, online:false};
  assert.equal(connectionMood(null).id,'unknown');
  assert.equal(connectionMood({enabled:false,online:false}).id,'sleep');
  assert.equal(connectionMood({...off,status:'正在重试登录（1/3）'}).id,'connecting');
  assert.equal(connectionMood({...off,status:'登录失败',voiceDiagnostics:{inCall:true}}).id,'error');
  assert.equal(connectionMood({...on,voiceDiagnostics:{roomStatus:'已接通'}}).id,'online');
  assert.equal(connectionMood({...on,voiceDiagnostics:{inCall:true}}).id,'call');
});

test('浮栏仅保存共享表单，重置不触发表单提交',()=>{
  const {html}=render();
  assert.match(html,/<button id="discard-edits" type="button"/);
  assert.match(html,/<button class="primary" type="submit" form="discord-settings-form">保存更改/);
  assert.match(html,/id="save-status" role="status"/);
  assert.match(html,/data-mood="online"/);
});

test('侧栏、标题和常用设置复用装饰图标，动效仅限允许动态效果时单次播放',()=>{
  const {html}=render();
  const nav=html.match(/<nav id="settings-nav"[\s\S]*?<\/nav>/)[0];
  const entries=[...nav.matchAll(/<a href="#([\w-]+)"[^>]*>(<svg class="nav-icon"[\s\S]*?<\/svg>)/g)];
  assert.equal(entries.length,9);
  const motions=new Set();
  for (const [,id,icon] of entries) {
    assert.match(icon,/aria-hidden="true"/);
    assert.ok(html.includes('<h2 tabindex="-1">'+icon));
    if (['voice','dm','social'].includes(id)) assert.ok(html.includes('href="#'+id+'">'+icon+'<span>'));
    const parts=[...icon.matchAll(/class="glyph (\w+)"/g)];
    assert.ok(parts.length,id);
    for (const [,part] of parts) {
      const rule=html.split('.nav-icon .'+part+' { --gesture:')[1]?.split(';')[0].split('}')[0];
      if (part==='sun') assert.equal(rule,'dc-sun .88s ease-in-out');
      else assert.match(rule,/^dc-\w+ \.[456]\d?s ease-(in-)?out\s*$/);
      const name=rule.split(' ')[0];
      motions.add(name);
      assert.ok(html.includes('@keyframes '+name+' '));
    }
  }
  assert.ok(motions.size>=9);
  assert.match(html,/@media \(prefers-reduced-motion:no-preference\) \{\s*:is\(a,button\):focus-visible > \.nav-icon \.glyph/);
  assert.match(html,/@media \(hover:hover\) \{\s*:is\(a,button\):hover > \.nav-icon \.glyph/);
});

test('图片识别的太阳在框内斜向右上移动，隐藏换位后再从山后斜升',()=>{
  const {html}=render();
  const suns=[...html.matchAll(/<g class="sky"><g class="glyph sun">(.+?)<\/g><\/g>/g)];
  assert.equal(suns.length,2);
  for (const [,sun] of suns) {
    assert.equal(sun,'<circle cx="8" cy="9" r="1.65" fill="currentColor" stroke="none"/>');
  }
  assert.match(html,/\.nav-icon \.sun \{[^}]*color:#ffd17c/);
  const mask=html.match(/\.nav-icon \.sky \{\s*clip-path:polygon\(([^)]+)\) view-box/)[1];
  const points=[...mask.matchAll(/(-?[\d.]+)px (-?[\d.]+)px/g)].map(([,x,y])=>[+x,+y]);
  assert.ok(points.every(([x,y])=>x>=4 && x<=20 && y>=5 && y<=17));
  assert.deepEqual(points.slice(-5),[[20,17],[16,13],[13,16],[9,12],[4,17]]);
  const flight=html.split('@keyframes dc-sun {')[1].split('@keyframes')[0];
  assert.match(flight,/0%,100% \{ transform:translate\(0,0\); opacity:1/);
  const stages=[...flight.matchAll(/translate\((-?[\d.]+)px,(-?[\d.]+)px\); opacity:(\d)/g)];
  const [[,outX,outY],[,,,exit],[,,,reset],[,riseX,riseY]]=stages;
  assert.ok(+outX>0 && +outY<0 && +riseX<0 && +riseY>0);
  assert.equal(exit+reset,'00');
});

test('帮助说明可渐进增强，费用、传输范围和权限仍直接显示',()=>{
  const {html}=render();
  const body=html.slice(html.indexOf('<main>'));
  const tips=[...body.matchAll(/<(small|p)[^>]* data-tip[^>]*>(.*?)<\/\1>/gs)];
  assert.ok(tips.length>=20);
  for (const [, ,text] of tips) assert.doesNotMatch(text,/<(?:a |button|input)|可能增加费用|请告知好友|需开启消息内容权限/);
  const visible=body.replace(/<(small|p)[^>]* data-tip[^>]*>.*?<\/\1>/gs,'');
  assert.match(visible,/判断会将发言、近期对话和播报进度发给所选模型.*可能增加费用/);
  assert.match(visible,/语音会交给模型处理/);
  assert.match(visible,/需开启消息内容权限和图片识别/);
  assert.match(body,/data-tip id="volume-help"/);
  assert.match(body,/id="callVolume"[^>]*min="10" max="200" value="100"/);
});

test('固定 Discord 蓝紫配色，不再读取旧偏好，在线灯尊重减少动态效果',()=>{
  const {html}=render();
  assert.match(html,/:root \{[^}]*--accent:#b3b5ff;/);
  assert.doesNotMatch(html,/choose-theme|theme-dialog|data-swatch|data-theme|whalelife\.discord\.theme|setupTheme/);
  assert.match(html,/@media\(prefers-reduced-motion:no-preference\)\s*\{\s*\.live-dot\[data-online=true\][^{]*\{\s*animation:dc-breathe/);
  assert.match(html,/#callVolume\[data-hot\][^{]*\{[^}]*linear-gradient/);
});

test('原生下拉菜单从控件边缘滑出，向上打开时翻转，文字始终不透明',()=>{
  const {html}=render();
  const picker=html.split('/* Keep the native form control')[1].split('summary {')[0];
  assert.match(picker,/appearance:base-select/);
  assert.match(picker,/@media\(prefers-reduced-motion:no-preference\)[\s\S]*transition:--dc-retract/);
  assert.match(picker,/translate:0 calc\(-1 \* var\(--dc-retract\)\)/);
  assert.match(picker,/select\[data-picker-above\]::picker\(select\) \{\s*translate:0 var\(--dc-retract\)/);
  assert.equal(picker.match(/clip-path:inset\([^\n]+var\(--dc-retract\)/g)?.length,2);
  assert.match(picker,/select:open::picker\(select\) \{\s*--dc-retract:0%/);
  assert.match(picker,/@starting-style \{ select:open::picker\(select\) \{ --dc-retract:100%/);
  assert.doesNotMatch(picker,/opacity|scaleY/);
});
