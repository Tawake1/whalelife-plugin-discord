import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { connectionMood, requiresReconnect, callSetupChecks } from '../settings-theme.mjs';
import { setupPage, companionMode, companionFields } from '../settings.mjs';
import { presenceControls, socialDefaults, groupResponse, callListening } from '../social.mjs';

function render(firstRun=false) {
  const paths = new Map();
  setupPage({web:{page:(route, handler)=>paths.set(route,handler),api(){}}}, {
    state:()=>({
      firstRun,config:{enabled:true,token:'example-secret',social:socialDefaults,imageModel:'demo',imageLimitsMiB:{}},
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
  assert.deepEqual(fresh.social,{...socialDefaults,stickers:true,feedback:true,naturalListening:true,groupListening:true});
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
  assert.doesNotMatch(nav,/href="#image-limits"/);
  const motions=new Set();
  for (const [,id,icon] of entries) {
    assert.match(icon,/aria-hidden="true"/);
    assert.ok(html.includes('<h2 tabindex="-1">'+icon));
    if (['voice','dm','social'].includes(id)) assert.ok(html.includes('href="#'+id+'">'+icon+'<span>'));
    const parts=[...icon.matchAll(/class="glyph (\w+)"/g)];
    assert.ok(parts.length,id);
    for (const [,part] of parts) {
      const rule=html.split('.nav-icon .'+part+' { --gesture:')[1]?.split(';')[0].split('}')[0].trim();
      if (part==='sun') assert.equal(rule,'dc-sun .88s ease-in-out');
      else if (part==='shield') assert.equal(rule,'hub-lift .42s ease');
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

test('频道与权限整枚盾牌沿用工具栏的抬升，内部井号仍独立摇摆',()=>{
  const {html}=render();
  const icon=html.match(/<a href="#channel-hub"[^>]*>(<svg class="nav-icon".*?<\/svg>)/)[1];
  assert.match(icon,/<g class="glyph shield"><path [^>]*\/><path class="glyph hash" [^>]*\/><\/g>/);
  assert.match(html,/#hub-permissions svg,\.nav-icon \.shield \{ --gesture:hub-lift \.42s ease \}/);
  assert.match(html,/\.nav-icon \.hash \{ --gesture:dc-rock \.5s ease-in-out \}/);
});

test('侧栏小鲸鱼在指针移入时播放一次，减少动效时保持静止',()=>{
  const {html}=render();
  const logo=html.match(/<svg class="brand-whale"[^>]*>[\s\S]*?<\/svg>/)[0];
  assert.match(logo,/aria-hidden="true"/);
  assert.equal(logo.split('class="whale-bubbles"')[1].match(/<circle /g).length,2);
  const motion=html.split('@media (prefers-reduced-motion:no-preference) {\n  .brand-whale[data-splash]')[1].split('\n}')[0];
  for (const part of ['surface','tail','spout','blink','bubble']) assert.ok(motion.includes('animation:dc-'+part));
  assert.doesNotMatch(motion,/infinite/);
  assert.match(html,/whale.addEventListener\('pointerenter',[^}]+if \(!reduced.matches\)/);
  assert.match(html,/whale.addEventListener\('animationend',finish\)/);
  assert.match(html,/whale.addEventListener\('animationcancel',finish\)/);
});

test('鲸鱼上浮时保持水平，尾尖上下摆动且尾根固定',()=>{
  const {html}=render();
  const lift=html.split('@keyframes dc-surface {')[1].split('\n  }')[0];
  assert.match(lift,/translateY/);
  assert.doesNotMatch(lift,/rotate/);
  const tail=html.split('@keyframes dc-tail {')[1].split('\n  }')[0];
  const idle=html.match(/class="whale-tail"[^>]* d="([^"]+)"/)[1];
  const frames=[...tail.matchAll(/d:path\("([^"]+)"\)/g)].map(m=>m[1]);
  for (const path of [idle,...frames]) {
    assert.match(path,/^M8 23C.* 11 20L14 23Z$/);
    assert.equal(path.replace(/[^A-Z]/g,''),'MCLCLZ');
  }
  const tipY=path=>Number(path.split('L')[0].split(' ').at(-1));
  assert.ok(frames.some(p=>tipY(p)>tipY(idle)) && frames.some(p=>tipY(p)<tipY(idle)));
});

test('喷水口随鲸鱼上浮，两股水柱先收拢再错峰喷开',()=>{
  const {html}=render();
  const idle=html.match(/class="whale-spout" d="([^"]+)"/)[1];
  const spout=html.split('@keyframes dc-spout {')[1].split('\n  }')[0];
  const frames=[...spout.matchAll(/d:path\("([^"]+)"\)/g)].map(m=>m[1]);
  const tips=[idle,...frames].map(path=>{
    const jets=path.split('M').slice(1);
    assert.deepEqual(jets.map(j=>j.split('C')[0]),['21 9','20 9']);
    return jets.map(j=>Number(j.split(' ').at(-1)));
  });
  const peaks=tips[0].map((_,i)=>{
    const y=tips.map(pair=>pair[i]);
    assert.ok(y[1]>y[0] && Math.min(...y)<y[0]);
    return y.indexOf(Math.min(...y));
  });
  assert.ok(peaks[0]<peaks[1]);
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

test('通话音量沿用原生滑块，百分比浮层跟随圆点、拖动和键盘焦点',()=>{
  const {html}=render();
  assert.match(html,/<div class="volume-slider">\s*<input id="callVolume" name="callVolume" type="range" min="10" max="200"/);
  assert.match(html,/<output id="volume-value" for="callVolume">100%<\/output>/);
  assert.match(html,/\.volume-slider:is\(\[data-thumb\],\[data-drag\],:has\(:focus-visible\)\) #volume-value/);
  assert.match(html,/\.volume-slider\[data-drag\] #callVolume \{ cursor:grabbing/);
  const motion=html.split('@media(forced-colors:none) and (prefers-reduced-motion:no-preference) {')[1].split('\n}')[0];
  assert.match(motion,/\.interactive \.volume-slider::before \{ transition:height/);
});

test('100% 以内音量读数采用主题浅色，轨道保留原蓝紫色，超过后渐变到紫粉和暖橙',()=>{
  const {html}=render();
  const css=html.split('@media(forced-colors:none) {').at(-1).split('@media(forced-colors:none) and')[0];
  assert.match(css,/transparent var\(--point\),var\(--edge\) var\(--point\)/);
  assert.match(css,/--blurple:#5865f2/);
  assert.match(css,/var\(--blurple\) var\(--normal-point\),var\(--pink\),var\(--high\)/);
  assert.doesNotMatch(css,/background-clip:text|\[data-upper\][^{]*\{[^}]*linear-gradient/);
  assert.match(css,/#volume-value \{[^}]*color:var\(--accent\)/);
  assert.match(css,/#volume-value \{ color:color-mix\(in srgb,var\(--accent\),var\(--pink\) var\(--mix\)\)/);
  assert.match(css,/color-mix\(in srgb,var\(--pink\),var\(--high\) var\(--mix\)\)/);
  assert.match(html,/readout.value = value;\s*callVolume.setAttribute\('aria-valuetext',value\)/);
});

test('连接状态只改变 Bot 连接页的鲸鱼插画，侧栏图标保持原样',()=>{
  const {html}=render();
  assert.match(html,/<div class="brand"><svg class="brand-whale"/);
  assert.doesNotMatch(html,/whale-headset|whale-wait|whale-sleep|querySelector\('\.brand'\)\.dataset\.mood/);
  assert.match(html,/<div class="welcome" data-mood="online">/);
  assert.match(html,/welcome\.dataset\.mood = id/);
  assert.match(html,/\[data-mood=call\] \.signal/);
});

test('分段模拟和音量试听的操作不提交表单，示例内容只写入纯文本',()=>{
  const {html}=render();
  for (const id of ['preview-bubbles','bubble-skip','volume-sample'])
    assert.match(html,new RegExp('<button [^>]*type="button" id="'+id+'"'));
  const chat=html.split('function previewBubbles()')[1].split('</script>')[0];
  assert.match(chat,/row\.textContent = parts\[list\.childElementCount\]/);
  assert.doesNotMatch(chat,/innerHTML/);
  assert.match(html,/首次试听会调用 TTS，可能产生费用/);
});

test('三处频道选择与逐项撤销使用独立弹窗，不触发表单提交',()=>{
  const {html}=render();
  for (const id of ['channels','callChannel','socialChannels']) {
    assert.ok(html.includes('data-picker="'+id+'"'));
    assert.ok(html.includes('id="'+id+'" name="'+id+'"'));
  }
  assert.match(html,/<button id="review-edits" type="button"/);
  assert.match(html,/<button type="button" id="picker-apply"/);
  assert.match(html,/<dialog id="edit-review"/);
  assert.match(html,/<dialog id="channel-picker"/);
});

test('开关双向拉伸和保存对勾尊重减少动态效果，静态模式仍保留对勾',()=>{
  const {html}=render();
  const styles=html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const motion=styles.split('@media(prefers-reduced-motion:no-preference) {')
    .find(block=>block.includes('@keyframes draw-check'))?.split('\n}')[0];
  assert.ok(motion);
  assert.match(motion,/transition-property:left,right/);
  assert.match(motion,/transition-delay:0s,\.036s/);
  assert.match(motion,/input:checked::before \{ transition-delay:\.036s,0s/);
  assert.match(motion,/animation:draw-check/);
  assert.match(html,/保存更改<svg class="save-check" aria-hidden="true"/);
  assert.match(styles,/\[data-kind=saved\] \.save-check \{ display:block/);
  assert.match(styles,/@media\(forced-colors:active\) \{ \.check input \{ appearance:auto/);
});

test('频道与权限紧邻 Bot 连接，名单仍共用原字段，语音好友与聊天行为留在原页',()=>{
  const {html}=render();
  const body=html.slice(html.indexOf('<main>'));
  const nav=body.match(/<nav id="settings-nav"[\s\S]+?<\/nav>/)[0];
  assert.match(nav,/<a href="#channel-hub"><svg[^]*?<\/svg>频道与权限<\/a>/);
  assert.match(nav,/#connection"[\s\S]+?#channel-hub"[\s\S]+?#access"/);
  const hub=body.match(/<section id="channel-hub">[\s\S]+?<\/section>/)[0];
  for (const name of ['channels','socialChannels','callChannel','replyIntent','inheritThreads']) {
    assert.ok(hub.includes('name="'+name+'"'));
    assert.equal(body.split('name="'+name+'"').length,2);
  }
  for (const tab of ['channel-hub','channel-voice']) assert.ok(hub.includes('data-pane="'+tab+'"'));
  assert.doesNotMatch(hub,/name="(?:callGuest|channelMerge|callVolume)"/);
  assert.match(hub,/可能产生费用/);
});

test('旧语音配置映射三种陪伴模式，安静优先，保存其他选项保留原延时',()=>{
  const old={social:{...socialDefaults,quietCall:true},callTopicSeconds:60};
  assert.equal(companionMode(old),'quiet');
  assert.deepEqual(companionFields({companionMode:'quiet'},old),old);
  assert.equal(companionMode({social:socialDefaults,callTopicSeconds:60}),'active');
  assert.equal(companionMode({social:socialDefaults,callTopicSeconds:0}),'normal');
  assert.equal(companionMode({}),'normal');
  assert.equal(companionFields({socialSettings:'1',social_quietCall:'on',callTopicSeconds:'30'},old).social.quietCall,true);
  assert.equal(companionFields({callTopicSeconds:'15'},old).callTopicSeconds,15);
});

test('主动陪伴仅接受已有时间档位，其余模式忽略隐藏的等待值',()=>{
  const previous={social:socialDefaults,callTopicSeconds:30};
  for (const seconds of [15,30,60,120,300]) {
    const saved=companionFields({companionMode:'active',callTopicSeconds:String(seconds),socialSettings:'1',social_quietCall:'on'},previous);
    assert.equal(saved.social.quietCall,false);
    assert.equal(saved.callTopicSeconds,seconds);
  }
  for (const value of [undefined,'0','12','-1','NaN'])
    assert.throws(()=>companionFields({companionMode:'active',callTopicSeconds:value},previous),/等待时间/);
  assert.throws(()=>companionFields({companionMode:'invalid'},previous),/陪伴模式/);
  for (const mode of ['quiet','normal']) {
    const saved=companionFields({companionMode:mode,callTopicSeconds:'15'},previous);
    assert.equal(saved.callTopicSeconds,0);
    assert.equal(saved.social.quietCall,mode==='quiet');
  }
});

test('语音模式取代安静开关，频道列表内直接筛选异常',()=>{
  const body=render().html.split('<main>')[1];
  assert.doesNotMatch(body,/name="social_quietCall"|data-pane="channel-check"/);
  assert.match(body,/id="companionMode" name="companionMode"/);
  assert.match(body,/value="normal" selected>正常聊天/);
  assert.match(body,/value="300" selected>安静 5 分钟后/);
  assert.match(body,/id="hub-issues" aria-pressed="false">仅看异常/);
});

test('主动搭话气泡保留原轮廓，直接开关并保留首次确认，三个点按顺序亮起',()=>{
  const {html}=render();
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const body=html.slice(html.indexOf('<main>'));
  assert.match(body,/id="social-channel-count" role="status"/);
  assert.match(body,/href="#channel-hub">管理频道/);
  assert.match(script,/voice \? null : el\('button','hub-bubble'\)/);
  assert.match(script,/bubble\.setAttribute\('role','switch'\)/);
  assert.match(script,/bubble\.setAttribute\('aria-checked',String\(enabled\)\)/);
  assert.match(script,/if \(on && bubble\.getAttribute\('aria-disabled'\) === 'true'\)/);
  assert.match(script,/consent\.querySelector\('\.primary'\)\.onclick/);
  assert.match(body,/id="hub-consent-info"[^>]*>.*?可能产生费用。请先告知频道成员/);
  assert.doesNotMatch(html,/hub-gear|hub-drawer|hub-copy|navigator\.clipboard\.writeText\(row\.id\)/);
  const svg=script.match(/bubble\.innerHTML = ([\s\S]+?)<\/svg>/)[1];
  assert.ok(svg.includes('M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 1-2Z'));
  assert.deepEqual([...svg.matchAll(/<circle cx="(\d+)"/g)].map(match=>match[1]),['8','12','16']);
  const motion=html.split('@media(prefers-reduced-motion:no-preference) {').find(block=>block.includes('@keyframes hub-wiggle'));
  assert.ok(motion);
  for (const action of ['hover','focus-visible']) {
    assert.ok(motion.includes('[data-enabled=false]:'+action+' svg { animation:hub-wiggle'));
    assert.ok(motion.includes('[data-enabled=true]:'+action+' circle { animation:hub-pulse'));
  }
  assert.match(motion,/circle:nth-of-type\(2\) \{ --phase:\.17s/);
  assert.match(motion,/circle:nth-of-type\(3\) \{ --phase:\.34s/);
});

test('权限明细默认收起，支持按异常行查看或整页核对',()=>{
  const {html}=render();
  assert.match(html,/id="hub-permissions" aria-expanded="false" aria-controls="hub-list" aria-label="查看权限"/);
  assert.match(html,/let showPermissions = false/);
  assert.match(html,/warning\.hidden = !reason \|\| showPermissions/);
  assert.match(html,/warning\.addEventListener\('click',\(\)=>expand\(details\.inert\)\)/);
  assert.match(html,/for \(const ref of displayed\.values\(\)\) ref\.expand\(showPermissions\)/);
  assert.match(html,/在讨论串中发送消息/);
});

test('权限与刷新图标有可搜索的名称，切换权限时保留图标，动效遵循系统偏好',()=>{
  const {html}=render();
  assert.match(html,/id="hub-refresh" aria-label="刷新频道列表">\s*<svg[^>]*aria-hidden="true"/);
  assert.match(html,/permissionsButton\.setAttribute\('aria-label',showPermissions \? ui\('收起权限'\) : ui\('查看权限'\)\)/);
  assert.doesNotMatch(html,/permissionsButton\.textContent\s*=/);
  assert.match(html,/textContent\.trim\(\) \|\| el\.getAttribute\('aria-label'\)/);
  assert.match(html,/@media\(prefers-reduced-motion:no-preference\) \{\s*@keyframes hub-lift/);
  assert.match(html,/\.hub-tool:hover :is\(svg,\.hub-tick\)/);
  assert.match(html,/matchMedia\('\(prefers-reduced-motion: no-preference\)'\)\.matches\) \{\s*refresh\.querySelector\('svg'\)\.animate/);
});

test('新安装一对一自然倾听、多人自然参与，首次切换语言与升级不覆盖选择',async()=>{
  const {configFromSaved}=await import('../plugin.mjs');
  for (const saved of [{},{setupPending:true,language:'en',revision:'first'}]) {
    const config=configFromSaved(saved);
    assert.equal(companionMode(config),'normal');
    assert.equal(config.callOnName,false);
    assert.equal(config.social.naturalListening,true);
    assert.equal(config.social.groupListening,true);
    assert.equal(groupResponse(config),'natural');
    assert.equal(callListening(config.social,false),true);
    const reopened=configFromSaved(JSON.parse(JSON.stringify(config)));
    assert.equal(groupResponse(reopened),'natural');
    assert.equal(callListening(reopened.social,false),true);
    assert.equal(config.social.callGestures,false);
    assert.equal(config.social.publicGuestGames,false);
  }
  for (const callOnName of [true,false]) for (const naturalListening of [true,false]) {
    const config=configFromSaved({callOnName,social:{naturalListening}});
    assert.equal(config.callOnName,callOnName);
    assert.equal(config.social.naturalListening,naturalListening);
  }
  for (const saved of [{enabled:false},{social:{stickers:true,textVoice:true}}]) {
    const {social}=configFromSaved(saved);
    assert.equal(social.naturalListening,false);
    assert.equal(social.groupListening,undefined);
    assert.equal(callListening(social,true),false);
    assert.equal(social.callGestures,false);
  }
  const enabled=companionFields({socialSettings:'1',social_naturalListening:'on',companionMode:'normal'},{}).social;
  assert.equal(enabled.naturalListening,true);
  assert.equal(enabled.callGestures,false);
  const {html}=render();
  assert.match(html,/name="social_naturalListening" type="checkbox"/);
  assert.match(html,/for="callTopicSeconds">安静时主动搭话/);
  assert.match(html,/她也可以保持安静/);
  assert.match(html,/name="social_callGestures" type="checkbox"/);
  assert.match(html,/能查看文字区的人即使没进通话也可能看到/);
});

test('多人接话方式映射旧值，三种模式与一对一倾听独立往返，不改变授权范围',async()=>{
  const {configFromSaved}=await import('../plugin.mjs');
  for (const callOnName of [true,false]) for (const naturalListening of [true,false]) {
    const old=configFromSaved({callOnName,social:{naturalListening}});
    assert.equal(groupResponse(old),callOnName?'name':naturalListening?'natural':'always');
    assert.equal(callListening(old.social,false),naturalListening);
  }
  for (const choice of ['natural','name','always']) for (const solo of [true,false]) {
    const fields={socialSettings:'2',groupResponse:choice,companionMode:'normal',social_callGestures:'on'};
    if (solo) fields.social_naturalListening='on';
    const config=configFromSaved({...companionFields(fields,{}),callOnName:choice==='name'});
    assert.equal(groupResponse(config),choice);
    assert.equal(callListening(config.social,false),solo);
    assert.equal(callListening(config.social,true),choice==='natural');
    assert.equal(config.social.callGestures,solo || choice==='natural');
  }
  assert.throws(()=>companionFields({socialSettings:'2',groupResponse:'invalid'},{}),/多人接话方式/);
  const {html}=render();
  const pane=html.split('<div data-pane="voice-controls">')[1].split('</section>')[0];
  assert.match(pane,/id="groupResponse"[\s\S]*自然参与[\s\S]*叫我再回应[\s\S]*每句都回应/);
  assert.match(pane,/name="social_naturalListening"/);
  assert.match(pane,/name="social_callGestures"/);
  assert.doesNotMatch(html,/name="callOnName"/);
});

test('多人选择同步中英提示、费用和授权，安静陪伴保留两个选择',async()=>{
  const {runInNewContext}=await import('node:vm');
  const {appearanceScript,englishScript}=await import('../settings-theme.mjs');
  for (const [script,en] of [[appearanceScript,false],[englishScript,true]]) {
    const controls=new Map(), summary={};
    function field(id) {
      if (!controls.has(id)) controls.set(id,Object.assign(new EventTarget(),{
        id,checked:false,querySelector:()=>null,setAttribute(){},replaceChildren(){},style:{setProperty(){}}
      }));
      return controls.get(id);
    }
    const mode=field('companionMode'),solo=field('social_naturalListening'),choice=field('groupResponse');
    const cost=field('listening-cost'),gestures=field('social_callGestures');
    mode.value='normal';
    choice.value='natural';
    choice.options=['natural','name','always'].map(value=>({value}));
    const document={
      createElement:()=>field(Symbol()),getElementById:field,querySelector:selector=>field(selector.split('"')[1]),
      querySelectorAll:selector=>selector==='[data-group-response]'?[summary]:[],
      addEventListener(event,fn){if(fn.name==='setupCompanionMode') fn();}
    };
    runInNewContext(script,{document});
    const update=el=>el.dispatchEvent(new Event('input'));
    assert.match(summary.textContent,en?/persona/:/按人格/);
    assert.equal(cost.hidden,false);
    gestures.checked=true;
    solo.checked=true;
    update(solo);
    choice.value='name';
    update(choice);
    assert.match(summary.textContent,en?/name first/:/等点名/);
    assert.equal(gestures.checked,true);
    mode.value='quiet';
    update(mode);
    assert.equal(field('quiet-override').hidden,false);
    assert.equal(cost.hidden,true);
    assert.equal(gestures.checked,true);
    mode.value='active';
    update(mode);
    assert.equal(choice.value,'name');
    assert.equal(solo.checked,true);
    choice.value='always';
    update(choice);
    assert.match(summary.textContent,en?/each recognized turn/:/有效发言/);
    solo.checked=false;
    update(solo);
    assert.equal(cost.hidden,true);
    assert.equal(gestures.checked,false);
  }
});

test('连接与排查只用一个面板，初始不展示发言轨迹和空列表，也不在社交子页常驻横幅',()=>{
  const {html}=render();
  const diag=html.match(/<section id="diagnostics">([\s\S]*?)<\/section>/)[1];
  assert.equal(diag.match(/class="card\b/g).length,1);
  assert.equal(diag.match(/class="diag-row"/g).length,3);
  assert.match(diag,/id="diag-trace" hidden/);
  assert.match(diag,/id="delivery-details" hidden/);
  assert.match(diag,/aria-expanded="false" aria-controls="delivery-details" hidden/);
  assert.doesNotMatch(html,/她进来了，但没回我|class="notice"/);
  assert.match(html,/判断可能产生模型费用/);
});

test('社交权限和切入、切出安静陪伴需要重连提示，普通与主动互切、调节延时等无需提示',()=>{
  for (const name of ['socialFrom','socialTo','socialChannels','social_naturalListening','social_callInvite'])
    assert.ok(requiresReconnect({name}),name);
  for (const name of ['callVolume','reactions','callJudge','callTopicSeconds','callInterrupt'])
    assert.equal(requiresReconnect({name}),false,name);
  const mode=(before,value)=>requiresReconnect({name:'companionMode',value,
    options:['quiet','normal','active'].map(v=>({value:v,defaultSelected:v===before}))});
  assert.ok(mode('quiet','active'));
  assert.ok(mode('normal','quiet'));
  assert.equal(mode('normal','active'),false);
  assert.equal(mode('active','normal'),false);
});

test('单图上限与识图共用子导航，每个模型仍有独立保存表单',()=>{
  const {html}=render();
  const vision=html.match(/<section id="vision">([\s\S]*?)<\/section>/)[1];
  assert.match(vision,/href="#image-limits">单图上限/);
  assert.match(vision,/class="card image-report" hidden/);
  assert.match(vision,/<details class="card interactions" id="vision-advanced">[\s\S]*name="imageReasoning"[\s\S]*name="imageTimeout"/);
  assert.doesNotMatch(vision,/<form/);
  assert.match(html,/<\/section><\/form>\s*<div id="image-limits"[^>]*>\s*<form class="limit" method="post" action="\/plugins\/discord\/image-limit">/);
});

test('通话准备核对四项配置，格式错误和缺失模型不能标成齐全',()=>{
  const owner='100000000000000001';
  const model={value:'ok',selectedOptions:[{textContent:'示例模型'}]};
  const empty={value:''};
  const full=callSetupChecks(' '+owner+' ',['a','b'],'',model,model);
  assert.deepEqual(Object.values(full).map(x=>x[0]),[true,true,true,true]);
  assert.deepEqual(full.owner,[true,owner]);
  assert.deepEqual(full.callChannel,[true,'已选 2 个频道']);
  assert.deepEqual(full.input,[true,'示例模型']);
  const missing=callSetupChecks('123',[],'请核对 ID',empty,empty);
  assert.deepEqual(Object.values(missing).map(x=>x[0]),[false,false,false,false]);
  assert.equal(missing.callChannel[1],'请核对 ID');
  assert.deepEqual(callSetupChecks(owner,[],'',empty,model).callChannel,[false,'尚未选择']);
});

test('通话工具折叠时保留五项授权和费用提醒，私聊计时控件保持表单字段',()=>{
  const {html}=render();
  const tools=html.match(/<details class="card interactions" id="call-tools">([\s\S]*?)<\/details>/)[1];
  assert.match(tools,/已开启 0\/5/);
  assert.match(html,/未开启深度思考/);
  assert.match(html,/自然倾听或通话工具可能在回复前增加一次判断/);
  assert.match(tools,/可能增加费用。回复全房可听/);
  assert.deepEqual([...tools.matchAll(/name="social_(call\w+)"/g)].map(m=>m[1]),
    ['callMembers','callHistory','callWrite','callLeave','callWait']);
  assert.match(html,/<div id="dm-timing">[\s\S]*?name="dmQuietMs"[\s\S]*?id="try-quiet"/);
});

test('新装私聊只按换行分段，组队默认不要求叫名，升级保留旧值和显式选择',async()=>{
  const {configFromSaved,validate}=await import('../plugin.mjs');
  const {bubbleDefaults,replyBubbles}=await import('../bubbles.mjs');
  const fresh=validate(configFromSaved({}));
  assert.deepEqual(fresh.bubbles,{scope:'dm',rule:'line',pattern:'',limit:150,minMs:800,maxMs:1600});
  const reply='好呀！一起去吗？\n我等你。';
  assert.deepEqual(replyBubbles(reply,'dm',fresh.bubbles),['好呀！一起去吗？','我等你。']);
  assert.deepEqual(replyBubbles(reply,'guild',fresh.bubbles),[reply]);
  assert.equal(fresh.callOnName,false);
  assert.equal(fresh.callPauseMs,1600);
  assert.equal(fresh.callEarlyStt,false);
  assert.equal(configFromSaved({enabled:true}).callEarlyStt,false);
  assert.equal(configFromSaved({callEarlyStt:'true'}).callEarlyStt,false);
  assert.equal(configFromSaved({callEarlyStt:true}).callEarlyStt,true);
  assert.equal(configFromSaved({enabled:false}).callPauseMs,2400);
  assert.equal(configFromSaved({callPauseMs:3500}).callPauseMs,3500);
  assert.equal(fresh.dmQuietMs,1500);
  assert.equal(fresh.autoImageLimits,true);
  assert.equal(fresh.sttModel+fresh.ttsModel,'');
  assert.deepEqual(configFromSaved(JSON.parse(JSON.stringify(fresh))),fresh);
  const legacy=configFromSaved({enabled:false});
  assert.equal(legacy.callOnName,false);
  assert.deepEqual(legacy.bubbles,bubbleDefaults);
  assert.equal(legacy.bubbles.scope,'off');
  const custom={...bubbleDefaults,scope:'guild',limit:88,minMs:50};
  const upgraded=configFromSaved({bubbles:custom,callOnName:false,dmQuietMs:400});
  assert.deepEqual(upgraded.bubbles,custom);
  assert.equal(upgraded.callOnName,false);
  assert.equal(upgraded.dmQuietMs,400);
});

test('语音建议逐项检查可用接口，跳过已选、多选、无效配置，不返回密钥',async()=>{
  const {voiceSuggestions}=await import('../plugin.mjs');
  const ctx={models:{connection(id){
    if(id==='missing') throw Error('unavailable');
    return {type:id.slice(0,3),protocol:id==='ttsOld'?'other':'openai-compatible',api_key:'private'};
  }}};
  const stt=[{id:'missing'},{id:'stt1'}],tts=[{id:'ttsOld'},{id:'tts1'}];
  assert.deepEqual(voiceSuggestions(ctx,{},stt,tts),{sttModel:'stt1',ttsModel:'tts1'});
  assert.deepEqual(voiceSuggestions(ctx,{sttModel:'stale'},stt,tts),{sttModel:'',ttsModel:'tts1'});
  assert.deepEqual(voiceSuggestions(ctx,{ttsModel:'tts1'},[...stt,{id:'stt2'}],tts),{sttModel:'',ttsModel:''});
  assert.deepEqual(voiceSuggestions(ctx,{},[],[...tts,{id:'tts2'}]),{sttModel:'',ttsModel:''});
});

test('新装单图上限只认官方接口和确定的模型，手动、旧配置及未知模型各自独立',async()=>{
  const {effectiveImageLimit}=await import('../images.mjs');
  const {configFromSaved}=await import('../plugin.mjs');
  const fresh=configFromSaved({});
  const base={model:'gpt-4o',type:'chat',protocol:'openai-compatible',base_url:'https://api.openai.com/v1'};
  const limit=(config,changes={})=>effectiveImageLimit(config,{connection:()=>({...base,...changes})},'vision');
  assert.equal(limit(fresh),4);
  assert.equal(limit(fresh,{model:'gpt-4.1-mini',base_url:base.base_url+'/'}),4);
  assert.equal(limit(fresh,{model:'unknown',name:'gpt-4o'}),2);
  assert.equal(limit(fresh,{base_url:'https://api.openai.com.example/v1'}),2);
  assert.equal(limit(configFromSaved({imageModel:'vision'})),2);
  assert.equal(limit({...fresh,imageLimitsMiB:{vision:1.5}}),1.5);
  assert.equal(effectiveImageLimit(fresh,{},'missing'),2);
});

test('使用指南只渲染一份，新装置顶展开，升级后在常用设置下收起且不假定用户配置',()=>{
  for (const firstRun of [true,false]) {
    const {html}=render(firstRun);
    assert.equal(html.match(/id="first-guide"/g)?.length,1);
    const connection=html.match(/<section id="connection">([\s\S]+?)<\/section>/)[1];
    const guide=connection.match(/<details [^>]*id="first-guide"[^>]*>[\s\S]*?<\/details>/)[0];
    if (firstRun) {
      assert.ok(connection.indexOf(guide)<connection.indexOf('id="token"'));
      assert.match(guide,/id="first-guide" open>/);
      assert.match(guide,/想先了解哪些功能？/);
    } else {
      assert.ok(connection.indexOf(guide)>connection.indexOf('class="shortcuts"'));
      assert.match(guide,/id="first-guide">/);
      assert.match(guide,/使用指南/);
      assert.doesNotMatch(guide,/默认|已开启|先在下方/);
    }
    assert.match(guide,/<strong>所有功能随时都能在设置中开启。<\/strong>/);
    assert.doesNotMatch(guide,/初次设置|<input|<select|<textarea|type="submit"| name=/);
    assert.equal(guide.match(/<button /g)?.length,4);
    for (const key of ['daily','voice','proactive','presence']) {
      const step='step-'+key;
      assert.ok(guide.includes('type="button" aria-controls="'+step+'" aria-pressed="'+(key==='daily')+'"'));
      assert.ok(guide.includes('id="'+step+'"'+(key==='daily'?'':' hidden')+'>'));
    }
    assert.match(guide,/语音会交给模型处理，可能收费/);
    assert.match(guide,/判断可能收费/);
    assert.match(guide,/Presence Intent/);
  }
});

test('自然倾听的反馈抽屉收起后才隐藏，关闭时立即清除子项授权',()=>{
  const {html}=render();
  assert.match(html,/foldOptions\(document\.getElementById\('listening-gestures'\),natural\)/);
  assert.match(html,/if \(!natural\) gestures\.checked=false/);
  assert.match(html,/#listening-gestures \{[^}]*justify-content:flex-end/);
  const fold=html.slice(html.indexOf('function foldOptions('),html.indexOf('function setupRecommendations('));
  assert.match(fold,/box\.inert = !open/);
  assert.match(fold,/prefers-reduced-motion: no-preference/);
  assert.match(fold,/animation\.onfinish = \(\)=>\{\s*box\.hidden = box\.inert/);
});

test('说明气泡从按钮一侧弹出，减少动态效果时保持静止',()=>{
  const {html}=render();
  assert.match(html,/tip\.style\.transformOrigin = .*below \? 'top' : 'bottom'/);
  assert.match(html,/@media\(prefers-reduced-motion:no-preference\) \{\s*\.setting-tip:not\(\[hidden\]\) \{ animation:dc-tip-pop/);
  assert.match(html,/@keyframes dc-tip-pop [\s\S]*?scale\(\.9\)[\s\S]*?scale\(1\.025\)[\s\S]*?scale\(1\)/);
});

test('联动字段和详情沿用双向抽屉，语音模型两行同时切换',()=>{
  const {html}=render();
  for (const id of ['listening-options','topic-delay','bubble-pattern-field','dm-timing'])
    assert.ok(html.includes("foldOptions(document.getElementById('"+id+"')"));
  assert.match(html,/foldOptions\(callJudge\.closest\('\.field'\),smart\)/);
  assert.match(html,/foldOptions\(hide,false,200\);\s*foldOptions\(show,true,200\)/);
  assert.match(html,/foldOptions\(details,open\)/);
  assert.match(html,/foldOptions\(step,show\)/);
  assert.match(html,/\.hub-fold\[inert\] \{ grid-template-rows:0fr/);
  assert.match(html,/expand\(details\.inert\)/);
});

test('说明气泡先缩小再淡出，重新悬停会取消上一次收起',()=>{
  const {html}=render();
  const hints=html.slice(html.indexOf('function setupHints('));
  assert.match(hints,/prefers-reduced-motion: reduce[\s\S]*?tip\.hidden = true;\s*return/);
  assert.match(hints,/tip\.inert = true;[\s\S]*?\{opacity,offset:\.32\}[\s\S]*?scale\(\.94\)[\s\S]*?id:'tip-exit',duration:120/);
  assert.match(hints,/leaving\?\.animation === animation\) finishExit\(\)/);
  assert.match(hints,/finishExit\(\);\s*active = \{button,tip\}/);
});

test('撤销和旧配置不能在自然倾听关闭时单独留下表情授权',async()=>{
  const {configFromSaved}=await import('../plugin.mjs');
  assert.equal(configFromSaved({social:{callGestures:true}}).social.callGestures,false);
  const f={socialSettings:'1',companionMode:'normal',social_callGestures:'on'};
  assert.equal(companionFields(f,{}).social.callGestures,false);
  const quiet=companionFields({...f,social_naturalListening:'on',companionMode:'quiet'},{}).social;
  assert.ok(quiet.naturalListening && quiet.callGestures);
});

test('模型、频道和身份变更提示重连，分段、延时、音量等在线调整',()=>{
  for(const name of ['token','persona','imageMode','imageModel','voiceMode','sttModel','ttsModel','callChannel','channels','owner','replyIntent'])
    assert.ok(requiresReconnect({name}),name);
  for(const name of ['bubbleScope','bubbleRule','bubbleMinMs','dmQuietMs','dmDebounce','channelWaitMs','callNoiseFilter','callPauseMs','stickers'])
    assert.equal(requiresReconnect({name}),false,name);
});

test('反馈入口使用单手挥手，保留社交爱心，减少动效时不播放',()=>{
  const {html}=render();
  const feedback=html.match(/<button [^>]*id="support-open"[\s\S]*?<\/button>/)[0];
  assert.match(feedback,/aria-haspopup="dialog"/);
  assert.match(feedback,/aria-hidden="true"/);
  assert.equal(feedback.match(/<path /g).length,1);
  assert.match(feedback,/class="wave-palm"/);
  assert.match(html,/#support-open \.wave-palm \{[^}]*transform-origin:12px 19\.5px; transform:rotate\(-17deg\)/);
  assert.match(html,/<a href="#social"><svg[^>]*><path class="glyph heart"/);
  const motion=html.split('@media (prefers-reduced-motion:no-preference) {').find(block=>block.includes('@keyframes dc-wave')).split('\n}')[0];
  assert.ok(motion.includes('#support-open:is(:hover,:focus-visible) .wave-palm { animation:dc-wave 840ms'));
  assert.equal(motion.match(/transform:rotate\(\d+deg\)/g).length,2);
  assert.match(motion,/0%,100% \{ transform:rotate\(-17deg\)/);
  assert.doesNotMatch(motion,/infinite/);
});

test('旧配置默认不扩展多人状态，取消本人授权同时关闭多人使用，好友授权独立',async()=>{
  const {configFromSaved}=await import('../plugin.mjs');
  for (const saved of [{},{social:{activity:true}},{social:{groupActivity:true,activity:false}}]) {
    const {social}=configFromSaved(saved);
    assert.equal(social.groupActivity,false);
    assert.equal(social.publicGuestGames,false);
  }
  const fields={socialSettings:'1',social_groupActivity:'on',social_publicGuestGames:'on'};
  assert.equal(companionFields(fields,{}).social.groupActivity,false);
  assert.equal(companionFields(fields,{}).social.publicGuestGames,true);
  assert.equal(companionFields({...fields,social_activity:'on'},{}).social.groupActivity,true);
  const {html}=render();
  assert.match(html,/多人通话也使用我的状态和游戏/);
  assert.ok(html.includes('自动留意通话好友的公开游戏') && !html.includes('/鲸鲸 游戏'));
  assert.equal(configFromSaved({social:{guestGames:true}}).social.publicGuestGames,false);
  assert.equal(configFromSaved({social:{publicGuestGames:true}}).social.publicGuestGames,true);
  assert.ok(html.includes("el.control?.name==='social_groupActivity'"));
});

test('状态感知初始不申请权限，打开一次采用预选项，关闭总开关保留各组合且不扩大旧版范围',async()=>{
  const {configFromSaved}=await import('../plugin.mjs');
  const {makeClient}=await import('../index.ts');
  const {GatewayIntentBits}=await import('discord.js');
  const {html}=render();
  assert.match(html,/name="socialSettings" value="2"/);
  assert.match(html,/name="social_presenceEnabled" type="checkbox" >/);
  assert.match(html,/id="presence-options" hidden/);
  const keys=['activity','groupActivity','publicGuestGames'];
  for (const key of keys) assert.ok(html.includes('name="social_'+key+'" type="checkbox" checked'));
  const submit=(social,on)=>{
    const choices=presenceControls(social);
    const f={socialSettings:'2',social_voiceSignals:'on'};
    if (on) f.social_presenceEnabled='on';
    for (const key of keys) if (choices[key]) f['social_'+key]='on';
    const saved=companionFields(f,{social}).social;
    return configFromSaved(JSON.parse(JSON.stringify({social:saved}))).social;
  };
  const fresh=configFromSaved({}).social;
  assert.equal(presenceControls(fresh).presenceEnabled,false);
  assert.deepEqual(keys.map(k=>submit(fresh,true)[k]),[true,true,true]);
  for(const [activity,groupActivity,publicGuestGames] of [[true,false,false],[true,true,false],[false,false,true],[true,false,true],[true,true,true]]){
    const old=configFromSaved({social:{activity,groupActivity,publicGuestGames}}).social;
    assert.deepEqual(presenceControls(old),{presenceEnabled:true,activity,groupActivity,publicGuestGames});
    const off=submit(old,false);
    assert.equal(off.voiceSignals,true);
    assert.deepEqual(keys.map(k=>off[k]),[false,false,false]);
    const client=makeClient({social:off});
    assert.equal(client.options.intents.has(GatewayIntentBits.GuildPresences),false);
    await client.destroy();
    const again=submit(submit(off,false),true);
    assert.deepEqual(keys.map(k=>again[k]),keys.map(k=>old[k]));
  }
  assert.throws(()=>companionFields({socialSettings:'2',social_presenceEnabled:'on'},{}),/至少选择/);
});

test('推荐设置只预览允许调整的字段，缺少私信用户或工具支持时不提供对应授权',async()=>{
  const {suggestedChanges}=await import('../settings-dialogs.mjs');
  const toggle=checked=>({type:'checkbox',checked});
  const fields={owner:{value:''},dmDebounce:toggle(true),dmQuietMs:{value:'1500'},channelMerge:toggle(true),
    callPauseMs:{value:'2400'},groupResponse:{value:'name'},companionMode:{value:'quiet'},
    social_naturalListening:toggle(false),social_share:toggle(false),social_memberChanges:toggle(false),
    social_voiceSignals:toggle(false),social_callLeave:{...toggle(false),disabled:true},social_callWait:toggle(false)};
  const before=structuredClone(fields);
  const choices=suggestedChanges(fields);
  assert.deepEqual(fields,before);
  const find=name=>choices.find(row=>row.changes.some(([key])=>name===key));
  assert.deepEqual(choices.filter(r=>!r.detail).flatMap(r=>r.changes),[['callPauseMs','1600']]);
  assert.match(find('social_share').blocked,/私信用户/);
  assert.match(find('social_callLeave').blocked,/宿主/);
  assert.deepEqual(Object.fromEntries(find('groupResponse').changes),
    {groupResponse:'natural',companionMode:'normal'});
  assert.ok(choices.filter(r=>r.detail).every(r=>r.detail.length>0));
  fields.owner.value='100000000000000001';
  fields.companionMode.value='active';
  fields.social_naturalListening.checked=true;
  fields.groupResponse.value='natural';
  const active=suggestedChanges(fields);
  assert.ok(!active.find(r=>r.changes.some(([key])=>key==='social_share')).blocked);
  assert.ok(!active.some(r=>r.changes.some(([key])=>['groupResponse','companionMode','social_naturalListening'].includes(key))));
});

test('推荐面板在表单外，频道气泡说明脱离列表裁剪并跟随滚动',()=>{
  const {html}=render();
  const body=html.split('<main>')[1];
  assert.ok(body.indexOf('<dialog id="suggest-dialog"')>=0 &&
    body.indexOf('<dialog id="suggest-dialog"')<body.indexOf('<form id="discord-settings-form"'));
  assert.match(body,/id="suggest-open" aria-haspopup="dialog"/);
  assert.match(html,/document.body.append\(tip\)/);
  assert.match(html,/\.hub-bubble-tip \{[^}]*position:fixed/);
  assert.doesNotMatch(html,/\.hub-bubble::after/);
  assert.match(html,/addEventListener\('scroll',followHint,true\)/);
});
