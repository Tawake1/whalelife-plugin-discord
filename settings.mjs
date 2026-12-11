/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { defaultImageLimitMiB, hostImageLimitMiB, imageLimitFor, maxImageLimitMiB } from './images.mjs';

import { bubbleDefaults, replyBubbles, validateBubbles } from './bubbles.mjs';
import { VoiceNotice } from './voice.mjs';
import { voiceChannelIds } from './voice-channels.mjs';
import { appearanceScript, scriptHash, themeStyles } from './settings-theme.mjs';

const base = '/plugins/discord';
import { defaultQuietMs, minQuietMs, maxQuietMs } from './incoming-turns.mjs';
const sections = [
  ['connection', 'Bot 连接', '<rect x="4" y="6" width="16" height="13" rx="4"/><path d="M12 6V3M8 12h.01M16 12h.01M9 15h6"/>'],
  ['access', '消息接收', '<path d="M20 11a8 8 0 0 1-8 8H8l-5 2 1.5-5A8 8 0 1 1 20 11Z"/>'],
  ['dm', '私聊', '<path d="M20 15a3 3 0 0 1-3 3H8l-5 3V7a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3z"/>'],
  ['guild', '群聊', '<path d="m10 3-3 18M17 3l-3 18M4 9h16M3 15h16"/>'],
  ['voice', '语音', '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/>'],
  ['vision', '图片识别', '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8" cy="9" r="1.4"/><path d="m4 17 5-5 4 4 3-3 4 4"/>'],
  ['image-limits', '各模型单图上限', '<path d="M4 7h16M4 17h16"/><rect x="8" y="4" width="3" height="6" rx="1"/><rect x="14" y="14" width="3" height="6" rx="1"/>'],
  ['binding', '私信会话绑定', '<path d="m10 14 4-4m-5 6-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m0 8a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1"/>'],
];
function icon(path) {
  return '<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + path + '</svg>';
}
function heading(id) {
  const [, label, path] = sections.find(section => section[0] === id);
  return '<h2 tabindex="-1">' + icon(path) + label + '</h2>';
}
function navigationLink(id) {
  const [,label,path] = sections.find(section => section[0] === id);
  if (id === 'access') return '<a href="#access" aria-controls="access-children" aria-expanded="true">' +
    icon(path) + label + '<span class="disclosure" aria-hidden="true"></span></a>' +
    '<div id="access-children">' + navigationLink('dm') + navigationLink('guild') + '</div>';
  return '<a href="#' + id + '">' + icon(path) + label + '</a>';
}
function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function hidden(name, value) {
  return '<input type="hidden" name="' + name + '" value="' + escape(value) + '">';
}
function page(res, content, status = 200, detail = true, start = 'connection') {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; connect-src 'self'; media-src blob:; form-action 'self'; base-uri 'none'` });
  res.end(`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Discord 设置</title><script>${appearanceScript}</script><style>
* { box-sizing:border-box }
body { margin:0; background:var(--paper); color:var(--ink); overflow-wrap:anywhere }
main { margin:auto }
h1,h2,p,dl,dd { margin:0 }
h1,h2 { line-height:1.18; letter-spacing:-.045em; text-wrap:balance }
h1 { font-weight:800 }
a { color:var(--accent); text-underline-offset:.22em }
a:hover { text-decoration-thickness:2px }
:focus-visible { outline:3px solid var(--accent); outline-offset:3px }
.hero { display:flex; align-items:center; justify-content:space-between; gap:1rem; padding:1.65rem 0 }
dt,.nav-title,small,.help { color:var(--muted); font-size:.9rem }
.summary { border-block:1px solid var(--ink); display:grid; grid-template-columns:1.3fr 1fr .65fr; }
.summary>div { padding:1rem 1.2rem; min-width:0; border-inline-start:1px solid var(--line) }
.summary>div:first-child { border:0; padding-inline-start:0 }
.summary dd { font-size:1.12rem; font-weight:700; margin-top:.18rem }
.online { color:var(--on) }
nav { align-self:start; position:sticky; top:1rem }
.nav-title { font-weight:650; margin-bottom:.55rem }
nav a { display:block; width:fit-content; padding:.32rem 0; color:var(--ink); text-decoration:none }
nav a:hover { color:var(--accent); text-decoration:underline }
section { border-top:2px solid var(--ink); padding:1.35rem 0 2rem; scroll-margin-top:1rem }
:target>h2 { color:var(--accent) }
.field { display:grid; grid-template-columns:minmax(8rem,1fr) minmax(0,2fr); gap:.35rem 1.25rem; margin:1rem 0 }
.field>label { font-weight:600; padding-top:.48rem }
.field small { display:block; margin-top:.4rem }
input:not([type=checkbox],[type=hidden]),select,textarea { display:block; width:100%; min-width:0; min-height:2.8rem;
  font:inherit; color:var(--ink); background:var(--field); border:1px solid var(--edge); border-radius:2px; padding:.45rem .65rem }
input::placeholder { color:var(--muted); opacity:1 }
textarea { resize:vertical }
.check { display:flex; gap:.65rem; align-items:flex-start; width:fit-content; padding:.4rem 0; cursor:pointer }
.check input { width:1.15rem; height:1.15rem; margin:.22rem 0 0; flex:none; accent-color:var(--accent) }
button { font:inherit; font-weight:650; min-height:2.75rem; border:1px solid var(--ink); background:transparent; color:var(--ink); padding:.45rem 1rem; cursor:pointer; border-radius:2px }
button:hover:enabled { background:var(--ink); color:var(--paper) }
button.primary { color:var(--paper); background:var(--ink) }
button.primary:hover { background:var(--accent); border-color:var(--accent) }
button:disabled { color:var(--muted); border-color:var(--line); cursor:default }
.actions { display:flex; align-items:center; flex-wrap:wrap; gap:.7rem 1rem; margin:1rem 0 .25rem }
#limits-info { margin-bottom:.7rem }
.limit { display:grid; grid-template-columns:minmax(0,1fr) 7rem auto; align-items:center; gap:.65rem 1rem; border-top:1px solid var(--line); padding:.8rem 0 }
.limit small,.limit code { display:block; font-size:.85rem }
code { font-family:"IBM Plex Mono",ui-monospace,monospace; overflow-wrap:anywhere }
.limit small { color:var(--accent); font-weight:650 }
.unit { display:flex; align-items:center; gap:.4rem; font-size:.9rem }
.detail { max-width:46rem; border-top:4px solid var(--ink); padding-top:1.6rem }
.detail h1 { font-size:clamp(2rem,4vw,3rem); margin-bottom:1rem }
.detail p+p { margin-top:1rem }
@media (max-width:35rem) {
  .hero { padding:1.25rem 0 }
  .summary { grid-template-columns:1fr 1fr }
  .summary>div { padding:.6rem .7rem }
  .summary>div:first-child { grid-column:1/-1; border-bottom:1px solid var(--line) }
  .summary>div:nth-child(2) { border-left:0; padding-left:0 }
  .field { grid-template-columns:minmax(0,1fr) }
  .field>label { padding:0 }
  .limit { grid-template-columns:minmax(0,1fr) auto }
  .limit label { grid-column:1/-1 }
  .unit { max-width:9rem }
}
${themeStyles}
.summary .reconnect { font-size:.85rem; min-height:2rem; margin-top:.3rem; padding:.2rem .55rem }
.summary .diagnostic { font-weight:400; line-height:1.35; margin-top:.3rem }
#room-names { white-space:pre-line; font-size:.9rem; margin-block:.35rem }
#sample-player { max-width:100%; margin-top:.5rem }
.field[hidden] { display:none }
#call-channel-error:not(:empty) { color:#ffb4ab }
.call-interaction summary { cursor:pointer; font-weight:700 }
#bubble-pattern-field[hidden],.quiet-preview[hidden],#image-report[hidden],#report-empty[hidden] {display:none}
.image-report {border-bottom:1px solid var(--line);padding-bottom:1rem;margin-bottom:1rem}
#report-skipped {white-space:pre-line}
#image-report>div {display:grid;grid-template-columns:minmax(6rem,auto) 1fr;gap:.8rem;margin-top:.3rem}
</style><main><div data-start="${start}" class="${detail ? 'detail' : 'settings'}">` + content + '</div></main></html>');
}
async function fields(req) {
  const type = req.headers['content-type']?.split(';')[0];
  if (type !== 'application/x-www-form-urlencoded') throw Error('不支持的表单格式。');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw Error('表单太大。');
    chunks.push(chunk);
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
}
const back = '<p><a href="' + base + '/settings">返回 Discord 设置</a></p>';

function json(res, payload, status = 200) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
  res.end(JSON.stringify(payload));
}

function bubbleFields(f) {
  return validateBubbles({scope:f.bubbleScope,rule:f.bubbleRule,pattern:f.bubblePattern ?? '',
    limit:Number(f.bubbleLimit),minMs:Number(f.bubbleMinMs),maxMs:Number(f.bubbleMaxMs)});
}

function bubbleSettings(c = bubbleDefaults) {
  const choices = (values, current) => values.map(([value,label]) =>
    '<option value="'+value+'"'+(value === current ? ' selected' : '')+'>'+label+'</option>').join('');
  return `<div class="card"><h3>文字回复分段</h3>
    <div class="field"><label for="bubbleScope">在哪些地方分段</label><select id="bubbleScope" name="bubbleScope">${choices([['off','关闭'],['dm','仅私聊'],['guild','仅群聊'],['all','私聊和群聊']],c.scope)}</select></div>
    <div class="field"><label for="bubbleRule">分段规则</label><select id="bubbleRule" name="bubbleRule">${choices([['sentence','按句末标点和换行'],['line','仅按换行'],['custom','自定义正则']],c.rule)}</select></div>
    <div class="field" id="bubble-pattern-field"><label for="bubblePattern">自定义正则</label><div><input id="bubblePattern" name="bubblePattern" maxlength="500" spellcheck="false" value="${escape(c.pattern)}"><small>每个完整匹配单独发送，匹配之间的文字也会保留。填写 JavaScript 正则正文，无需两端的斜杠。</small></div></div>
    <div class="field"><label for="bubbleLimit">短回复上限（字）</label><div><input id="bubbleLimit" name="bubbleLimit" type="number" min="1" max="2000" required value="${escape(c.limit)}"><small>超过此长度时按普通长文发送。含代码、链接等格式的回复也按长文处理。</small></div></div>
    <div class="field"><label for="bubbleMinMs">最短段间等待（毫秒）</label><input id="bubbleMinMs" name="bubbleMinMs" type="number" min="0" max="5000" required value="${escape(c.minMs)}"></div>
    <div class="field"><label for="bubbleMaxMs">最长段间等待（毫秒）</label><input id="bubbleMaxMs" name="bubbleMaxMs" type="number" min="0" max="5000" required value="${escape(c.maxMs)}"></div>
    <details><summary>预览分段效果</summary><label for="bubble-sample">示例回复</label><textarea id="bubble-sample" maxlength="2000">好呀！你想吃什么？我陪你去。</textarea>
    <button type="button" id="preview-bubbles">预览</button><small id="bubble-notice" role="status"></small><ol id="bubble-preview-list" style="white-space:pre-wrap"></ol></details></div>`;
}

export function setupPage(ctx, api) {
  ctx.web.page(base + '/status', (_req, res) => json(res, api.connectionState()));
  ctx.web.page(base + '/settings', (_req, res) => {
    const { config: c, status, lastError, online, personas, account, ttsModels = [], speechModels = [], listeningModels = [], imageModels, imageReport } = api.state();
    const options = personas.map(p => '<option value="' + escape(p.id) + '"' +
      (p.id === c.persona ? ' selected' : '') + '>' + escape(p.name) + '</option>').join('');
    const imageOptions = imageModels.map(m => '<option value="' + escape(m.id) + '"' +
      (m.id === c.imageModel ? ' selected' : '') + '>' + escape(m.name) + '</option>').join('');
    const stamp = hidden('revision', c.revision) + hidden('account', account);
    const activeModel = imageModels.find(m => m.id === c.imageModel);
    const models = activeModel ? [activeModel, ...imageModels.filter(m => m !== activeModel)] : imageModels;
    const limitForms = models.map((m, i) => `<form class="limit" method="post" action="${base}/image-limit">
      ${stamp}${hidden('model', m.id)}
      <label for="limit-${i}">${m === activeModel ? '<small>当前识图模型</small>' : ''}<strong>${escape(m.name)}</strong>
        <code>${escape(m.id)}</code></label>
      <div class="unit"><input id="limit-${i}" aria-describedby="limit-unit-${i}" type="number" name="limitMiB" min="0.1" max="${maxImageLimitMiB}" step="0.1" required value="${imageLimitFor(c.imageLimitsMiB, m.id)}"><span id="limit-unit-${i}">MiB</span></div>
      <button aria-label="保存 ${escape(m.name)} 的单图上限">保存上限</button></form>`).join('');
    page(res, `<div class="topbar"><button class="menu" type="button" aria-expanded="false" aria-controls="settings-nav">导航</button>
    <span class="crumb">插件管理 › Discord</span>
    <div id="save-bar" class="save-bar"><span id="save-status" role="status"></span>
    <button class="primary" type="submit" form="discord-settings-form">保存更改</button></div></div><header><div class="hero"><h1>Discord 设置</h1></div>
    <dl class="summary"><div><dt>连接状态 · <a href="${base}/settings">刷新</a></dt><dd id="connection-status" role="status" class="${online ? 'online' : ''}">${escape(status)}</dd>
    <dd class="diagnostic" id="connection-diagnostic" ${lastError ? '' : 'hidden'}><small>${lastError ? '最近一次 · ' + escape(lastError) : ''}</small></dd>
    <dd class="diagnostic" id="connection-feedback" role="status" hidden></dd>
    <dd><form id="reconnect-form" data-status-url="${base}/status" method="post" action="${base}/reconnect">${hidden('revision', c.revision)}
    <button type="submit" class="reconnect" title="使用已保存的设置重新登录 Discord" ${c.enabled ? '' : 'disabled'}>重新连接</button></form></dd></div>
    <div><dt>图片处理</dt><dd>${c.imageMode === 'auto' ? '自动（优先直看）' : c.imageMode === 'off' ? '已关闭' : '始终转述'}</dd>
    ${activeModel && c.imageMode !== 'off' ? '<dd><small>辅助模型 · '+escape(activeModel.name)+'</small></dd>' : ''}</div>
    <div><dt>单图上限</dt><dd>${c.imageMode === 'off' ? '未启用' : activeModel ? imageLimitFor(c.imageLimitsMiB, activeModel.id) + ' MiB' : hostImageLimitMiB + ' MiB'}</dd></div></dl></header>
    <div class="layout"><nav id="settings-nav" aria-label="本页设置"><div class="brand"><svg viewBox="0 0 40 40" aria-hidden="true"><path fill="currentColor" d="M6 18c1 1 2 2 5 2 2-5 6-8 12-8 7 0 11 5 11 11 0 5-5 9-13 9-7 0-13-4-13-9-4-1-5-4-5-7l3 2Z"/><circle cx="27" cy="20" r="1.5" fill="#4b48ad"/><path d="M21 9c0-3 2-4 3-5m-4 5c-1-2-2-3-4-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><div><b>WhaleLife</b><small>插件设置</small></div></div><p class="nav-title">本页设置</p>
      ${['connection','access','voice','vision','image-limits'].map(navigationLink).join('')}</nav>
    <div class="panels"><form id="discord-settings-form" method="post" action="${base}/save">${stamp}${hidden('section','')}
    <section id="connection">${heading('connection')}<div class="card">
    <label class="check"><input name="enabled" type="checkbox" ${c.enabled ? 'checked' : ''}>启用 Discord 连接</label>
    <p class="help">在「消息接收」的私聊或群聊中，至少填写一个私信用户或文字频道 ID。</p>
    <p class="help" id="bot-account" ${account ? '' : 'hidden'}>Bot ID · <code>${escape(account)}</code></p>
    <div class="field"><label for="token">Bot Token</label><div><input id="token" type="password" name="token" maxlength="512" autocomplete="new-password" aria-describedby="token-help">
    <small id="token-help">${c.token ? '已保存 Token。留空可继续使用，填写新值会替换。' : '从 Discord Developer Portal 的 Bot 页面复制 Token。'}</small></div></div>
    <div class="field"><label for="persona">聊天人格</label><select id="persona" name="persona">${options}</select></div></div></section>
    <section id="access">${heading('access')}${bubbleSettings(c.bubbles)}</section>
    <section id="dm">${heading('dm')}<div class="card">
    <div class="field"><label for="owner">允许私信的用户 ID</label><div><input id="owner" name="owner" value="${escape(c.owner)}" inputmode="numeric" aria-describedby="owner-help">
    <small id="owner-help">留空关闭私信。在 Discord 开启开发者模式后，右键用户头像即可复制 ID。</small></div></div>
    <label class="check"><input name="dmDebounce" type="checkbox" ${c.dmDebounce ? 'checked':''}>私信：等我说完再回</label>
    <div class="field"><label for="dmQuietMs">私信等待时间（毫秒）</label><div><input id="dmQuietMs" name="dmQuietMs" type="number" required min="${minQuietMs}" max="${maxQuietMs}" step="1" value="${escape(c.dmQuietMs)}" aria-describedby="quiet-help">
    <small id="quiet-help">默认 ${defaultQuietMs} 毫秒。每条新私信都会重新计时，关闭后逐条回复。</small></div></div>
    <div class="actions quiet-preview" hidden><button type="button" id="try-quiet">模拟发一条私信</button>
    <small id="quiet-preview-status" role="status">可连续点几次，预览当前表单的等待时间。</small></div>
    </div></section>
    <section id="guild">${heading('guild')}<div class="card"><h3>文字频道</h3>
    <div class="field"><label for="channels">频道或讨论串 ID</label><div><textarea id="channels" name="channels" rows="3" aria-describedby="channels-help">${escape(Array.isArray(c.channels) ? c.channels.join('\n') : '')}</textarea>
    <small id="channels-help">每行一个 ID。在允许的频道中，@ Bot 或回复它的消息即可对话。</small></div></div>
    <label class="check"><input name="channelMerge" type="checkbox" ${c.channelMerge ? 'checked':''}>频道与讨论串：合并同一人的追发</label>
    <small>首条立即处理；后续消息仍须 @ Bot 或回复 Bot。</small>
    <label class="check"><input name="inheritThreads" type="checkbox" ${c.inheritThreads ? 'checked':''}>允许上述频道下的讨论串</label>
    <label class="check"><input name="replyIntent" type="checkbox" aria-describedby="reply-help" ${c.replyIntent ? 'checked':''}>接收回复 Bot 时未 @ 它的消息</label>
    <p class="help" id="reply-help">使用此选项前，请在 Discord Developer Portal → Bot 开启 Message Content Intent。</p></div>
    </section>
    <section id="voice">${heading('voice')}<div class="card">
    <h3>听与说</h3><p class="help">以下设置用于私聊语音留言和服务器语音通话。</p>
    <div class="field"><label for="voiceMode">语音输入方式</label><select id="voiceMode" name="voiceMode">
    <option value="stt" ${c.voiceMode === 'direct' ? '' : 'selected'}>语音转写（默认）</option>
    <option value="direct" ${c.voiceMode === 'direct' ? 'selected' : ''}>原声直听（辅助模型）</option></select></div>
    <div class="field"><label for="listeningModel">原声直听模型</label><div><select id="listeningModel" name="listeningModel" aria-describedby="listening-help">
    <option value="">请选择模型</option>${listeningModels.map(m => '<option value="'+escape(m.id)+'"'+(m.id===c.listeningModel?' selected':'')+'>'+escape(m.name)+'</option>').join('')}</select>
    <small id="listening-help">直听模式仅向所选模型发送原声，鲸鲸根据它听到的内容与语气回复。请先在 WhaleLife 添加 Qwen/Qwen3-Omni-30B-A3B-Instruct 对话模型。请求失败时会提示重发。</small></div></div>
    <div class="field"><label for="sttModel">语音转写模型</label><div><select id="sttModel" name="sttModel" aria-describedby="stt-help">
    <option value="">关闭语音转写</option>${speechModels.map(m => '<option value="'+escape(m.id)+'"'+(m.id===c.sttModel?' selected':'')+'>'+escape(m.name)+'</option>').join('')}</select>
    <small id="stt-help">将私聊留言或频道发言转成文字。STT 服务需支持 OpenAI 兼容接口，留言使用 Ogg Opus，通话使用 WAV。</small></div></div>
    <div class="field"><label for="ttsModel">语音回复模型</label><div><select id="ttsModel" name="ttsModel" aria-describedby="tts-help">
    <option value="">关闭（文字回复）</option>${ttsModels.map(m => '<option value="'+escape(m.id)+'"'+(m.id===c.ttsModel?' selected':'')+'>'+escape(m.name)+'</option>').join('')}</select>
    <small id="tts-help">私聊中，以语音留言开头的一轮会收到 MP3，合成失败时回文字。频道通话会播放合成的回复。</small></div></div>
    <div class="field"><label for="ttsVoice">回复音色 ID</label><div><input id="ttsVoice" name="ttsVoice" maxlength="256" value="${escape(c.ttsVoice || '')}">
    <small>填写服务商提供的音色 ID，或留空沿用模型参数里的 voice。</small></div></div>
    <div class="actions"><button type="button" id="voice-sample" data-url="${base}/voice-sample" disabled>试听音色</button>
    <small id="sample-status" role="status">使用当前模型和音色朗读一句问候。</small></div>
    <audio id="sample-player" controls hidden aria-label="音色试听"></audio>
    </div>
    <div class="card"><h3>频道通话</h3>
    <p class="help">通话发起人 · <span id="call-owner">${escape(c.owner || '尚未设置')}</span>　<a href="#dm">去私聊设置修改</a></p>
    <div class="field"><label for="callChannel">语音频道 ID</label><div><textarea id="callChannel" name="callChannel" rows="3" spellcheck="false" aria-describedby="call-help call-channel-error room-names">${escape(c.callChannel)}</textarea>
    <div id="room-names" data-url="${base}/voice-rooms" role="status"></div>
    <small id="call-channel-error" role="status"></small>
    <small id="call-help">每行一个频道 ID，也可以用逗号分隔。留空关闭通话。进入其中一个频道后，在同一服务器的文字频道使用 /鲸鲸 加入，使用 /鲸鲸 离开 即可挂断。只有允许私信的用户可操作。</small></div></div>
    <div class="field"><label for="callGuest">通话好友 ID（最多 4 位）</label><div><textarea id="callGuest" name="callGuest" rows="4" aria-describedby="guest-help">${escape(c.callGuest || '')}</textarea>
    <small id="guest-help">每行填一位好友的 Discord 用户 ID。告诉到场的好友语音会交给模型处理。你和 1 至 4 位好友到场后，/鲸鲸 加入 会按在场成员开启组队通话。五人满组时请给鲸鲸留第六个频道位置。留空仅可一对一通话。</small></div></div>
    </div><details class="card call-interaction"><summary>通话互动</summary>
    <label class="check"><input name="callOnName" type="checkbox" aria-describedby="wake-help" ${c.callOnName ? 'checked' : ''}>多人通话时，叫到她的名字才回应</label>
    <p class="help" id="wake-help">默认使用所选聊天人格的名字。把名字放在句首，例如「鱼宝，你觉得呢？」。她答完后，刚才提问的人可在 15 秒内直接追问。朋友互聊时仍会经过语音模型。一对一时照常回应。</p>
    <div class="field"><label for="callAliases">也可以这样叫她</label><div><textarea id="callAliases" name="callAliases" rows="2" aria-describedby="alias-help">${escape(c.callAliases || '')}</textarea>
    <small id="alias-help">可选，每行一个昵称。播报中叫她的名字或昵称说「等一下」或「我先说两句」即可喊停。人格没有名字时，请至少填一个。</small></div></div>
    <label class="check"><input name="finishReplyOnJoin" type="checkbox" aria-describedby="playback-help" ${c.finishReplyOnJoin ? 'checked' : ''}>让新加入的好友听完当前回复</label>
    <p class="help" id="playback-help">默认在好友加入时停止当前播报。勾选后，新进房的好友也会听到上一段对话的回复结尾。好友离开时，鲸鲸会对留在房里的人说完。</p>
    </details></section>
    <section id="vision">${heading('vision')}<div class="card">
    <div class="image-report"><strong>最近一条图片消息</strong>
    <p class="help" id="report-empty" ${imageReport ? 'hidden' : ''}>本次连接还没有处理图片。</p>
    <dl id="image-report" ${imageReport ? '' : 'hidden'}>${[['original','原图输入'],['described','已转述'],['skipped','未处理成功']].map(([key,label]) =>
      '<div><dt>'+label+'</dt><dd id="report-'+key+'">'+escape((key === 'skipped' && imageReport?.skippedText) || imageReport?.[key]?.map(n=>'图'+Number(n)).join('、') || '—')+'</dd></div>').join('')}</dl></div>
    <div class="field"><label for="imageMode">图片处理方式</label><select id="imageMode" name="imageMode">
    ${[['auto','自动（优先直看）'],['describe','始终转述'],['off','关闭']].map(([v,label]) => '<option value="'+v+'" '+(c.imageMode === v ? 'selected':'')+'>'+label+'</option>').join('')}</select></div>
    <div class="field"><label for="imageModel">辅助识图模型</label><div><select id="imageModel" name="imageModel" aria-describedby="vision-help"><option value="">不使用辅助模型</option>${imageOptions}</select>
    <small id="vision-help">每条最多处理 10 张 PNG、JPEG 或 WebP。自动模式在 WhaleLife v0.1.5 起优先把原图交给主模型，直传每张最多 4 MiB、合计最多 16 MiB。旧宿主、直传超限或主模型明确拒绝图片时，可用所选辅助模型转述。</small></div></div>
    <div class="field"><label for="imageReasoning">识图思考模式</label><select id="imageReasoning" name="imageReasoning">
    ${[['auto','自动（DeepSeek Flash 尝试关闭）'],['none','尝试关闭'],['model','跟随模型设置']].map(([value,label]) => '<option value="'+value+'" '+(c.imageReasoning === value ? 'selected':'')+'>'+label+'</option>').join('')}</select></div>
    <div class="field"><label for="imageTimeout">每轮超时（秒）</label><input id="imageTimeout" name="imageTimeout" type="number" min="30" max="300" required value="${escape(c.imageTimeout)}"></div>
    </div></section></form>
    <section id="image-limits">${heading('image-limits')}
    <p class="help" id="limits-info">选择辅助模型后，此上限也适用于直传。每个模型单独保存，立即对新消息生效。默认 ${defaultImageLimitMiB} MiB，可设 0.1 至 ${maxImageLimitMiB} MiB。</p>
    ${limitForms || '<p>请先在 WhaleLife 添加并启用识图模型。</p>'}</section>
    <section id="binding">${heading('binding')}<div class="card">
    <p>可将获准用户的私信接到当前网页会话，或为私信新建独立会话。绑定网页会话后，对方可以和鲸鲸聊到这段会话里的内容。</p>
    <form method="post" action="${base}/binding">${stamp}${hidden('action','preview')}
    <div class="actions"><button id="binding-preview" ${!account || !c.owner ? 'disabled' : ''}>查看当前绑定</button>
    <small id="binding-help">${!account || !c.owner ? '先连接 Bot，并保存允许私信的用户 ID。' : '查看后可确认更改。'}</small></div></form></div></section></div></div>`, 200, false, activeModel && c.enabled ? 'vision' : 'connection');
  }, { title: 'Discord 设置', settings: true, navigation: true });

  ctx.web.api(base + '/reconnect', async (req, res) => {
    try {
      if (req.method !== 'POST') throw Error('请使用设置页上的重新连接按钮。');
      const f = await fields(req);
      await api.reconnect(f.revision);
      if (req.headers.accept === 'application/json') return json(res, api.connectionState());
      res.writeHead(303, { Location: base + '/settings', 'Cache-Control': 'no-store' }); res.end();
    } catch (error) {
      if (req.headers.accept === 'application/json') return json(res, {error:error.message}, 409);
      page(res, '<h1>重新连接失败</h1><p>' + escape(error.message) + '</p>' + back, 409); }
  });
  ctx.web.api(base + '/voice-rooms', async (req,res) => {
    try { const f = await fields(req); json(res,api.voiceRooms(f.rooms)); }
    catch (error) { json(res,{error:error.message},400); }
  });
  ctx.web.api(base + '/voice-sample', async (req,res) => {
    if (req.method !== 'POST' || req.headers['x-discord-preview'] !== '1')
      return json(res,{error:'请使用语音设置页的试听按钮。'},400);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close',cancel);
    try {
      const f = await fields(req);
      const audio = await api.sampleVoice(f.model,(f.voice || '').trim(),controller.signal);
      res.writeHead(200,{'Content-Type':audio.contentType,'Cache-Control':'no-store'});
      res.end(audio.data);
    } catch (error) {
      if (!controller.signal.aborted) json(res,{error:error.name === 'TimeoutError' ? '语音合成超时，请重试。' :
        error instanceof VoiceNotice ? error.message : '试听失败，请检查语音模型服务后重试。'},400);
    } finally { res.off('close',cancel); }
  });
  ctx.web.api(base + '/bubble-preview', async (req,res) => {
    try {
      const f = await fields(req);
      const options = bubbleFields(f);
      if (!f.sample?.trim() || [...f.sample].length > 2000) throw Error('请输入 1 至 2000 个字的示例。');
      json(res,{parts:replyBubbles(f.sample,options.scope === 'guild' ? 'guild' : 'dm',options)});
    } catch (error) { json(res,{error:error.message},400); }
  });
  ctx.web.api(base + '/save', async (req, res) => {
    try {
      const f = await fields(req);
      await api.save(f.revision, { enabled: f.enabled === 'on', persona: f.persona,
        bubbles:f.bubbleScope === undefined ? (api.state().config.bubbles ?? bubbleDefaults) : bubbleFields(f),
        callOnName:f.callAliases === undefined ? Boolean(api.state().config.callOnName) : f.callOnName === 'on',
        callAliases:(f.callAliases ?? api.state().config.callAliases ?? '').trim(),
        finishReplyOnJoin:f.callGuest === undefined ? Boolean(api.state().config.finishReplyOnJoin) : f.finishReplyOnJoin === 'on',
        callGuest:(f.callGuest ?? api.state().config.callGuest ?? '').trim(),
        callChannel:voiceChannelIds(f.callChannel ?? api.state().config.callChannel).join('\n'),
        ttsModel:f.ttsModel ?? api.state().config.ttsModel ?? '', ttsVoice:(f.ttsVoice ?? api.state().config.ttsVoice ?? '').trim(),
        voiceMode:f.voiceMode ?? api.state().config.voiceMode ?? 'stt', listeningModel:f.listeningModel ?? api.state().config.listeningModel ?? '',
        sttModel: f.sttModel ?? api.state().config.sttModel ?? '', imageModel: f.imageModel || '',
        imageMode: f.imageMode ?? (f.imageModel ? 'describe' : 'off'),
        imageTimeout: Number(f.imageTimeout ?? 120), imageReasoning: f.imageReasoning || 'auto',
        dmQuietMs: Number(f.dmQuietMs ?? api.state().config.dmQuietMs ?? defaultQuietMs),
        dmDebounce: f.dmQuietMs === undefined ? api.state().config.dmDebounce : f.dmDebounce === 'on',
        channelMerge: f.dmQuietMs === undefined ? api.state().config.channelMerge : f.channelMerge === 'on',
        replyIntent: f.replyIntent === 'on', inheritThreads: f.inheritThreads === 'on',
        owner: (f.owner || '').trim(), channels: [...new Set((f.channels || '').trim().split(/[\s,，]+/).filter(Boolean))],
        token: (f.token || '').trim() });
      const location = base + '/settings?saved=1' + (['connection','access','dm','guild','voice','vision','image-limits'].includes(f.section) ? '#' + f.section : '');
      if (req.headers.accept === 'application/json') return json(res,{location});
      res.writeHead(303, { Location:location, 'Cache-Control': 'no-store' }); res.end();
    } catch (error) {
      if (req.headers.accept === 'application/json') return json(res,{error:error.message},400);
      page(res, '<h1>保存失败</h1><p>' + escape(error.message) + '</p>' + back, 400);
    }
  });
  ctx.web.api(base + '/image-limit', async (req, res) => {
    try {
      const f = await fields(req);
      await api.saveImageLimit(f.revision, f.model, Number(f.limitMiB));
      res.writeHead(303, { Location: base + '/settings#image-limits', 'Cache-Control': 'no-store' }); res.end();
    } catch (error) { page(res, '<h1>保存上限失败</h1><p>' + escape(error.message) + '</p>' + back, 400); }
  });
  ctx.web.api(base + '/binding', async (req, res) => {
    const backToDm = '<p><a href="' + base + '/settings#dm">返回私聊设置</a></p>';
    try {
      const f = await fields(req);
      if (!['preview','bind','independent'].includes(f.action)) throw Error('未知的绑定操作。');
      const result = await api.binding(f.action, f);
      if (f.action !== 'preview') {
        page(res, '<h1>私信绑定已更新</h1><p>后续私信使用会话 <code>' + escape(result) + '</code>。</p>' + backToDm);
        return;
      }
      page(res, `<h1>确认私信会话</h1><p>Discord 用户 <code>${escape(api.state().config.owner)}</code></p>
        <p>当前绑定 <code>${escape(result.old)}</code><br>网页选中的会话 <code>${escape(result.target)}</code></p>
        <form method="post" action="${base}/binding">${hidden('account',f.account)}${hidden('revision',f.revision)}${hidden('old', result.old)}${hidden('target', result.target)}
        <div class="actions"><button name="action" value="bind">绑定此网页会话</button>
        <button name="action" value="independent">新建独立私信会话</button></div></form>${backToDm}`);
    } catch (error) { page(res, '<h1>绑定未完成</h1><p>' + escape(error.message) + '</p>' + backToDm, 409); }
  });
}
