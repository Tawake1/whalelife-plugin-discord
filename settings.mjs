/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { defaultImageLimitMiB, hostImageLimitMiB, imageLimitFor, maxImageLimitMiB } from './images.mjs';

import { bubbleDefaults, replyBubbles, validateBubbles } from './bubbles.mjs';
import { VoiceNotice } from './voice.mjs';
import { socialFields } from './social.mjs';
import { pauseChoices, topicChoices } from './call-dialogue.mjs';
import { voiceChannelIds } from './voice-channels.mjs';
import { appearanceScript, scriptHash, themeStyles, connectionMood } from './settings-theme.mjs';

const base = '/plugins/discord';
import { defaultQuietMs, minQuietMs, maxQuietMs } from './incoming-turns.mjs';
const sections = [
  ['connection', 'Bot 连接', '<g transform="rotate(45 12 12)">'+
    '<path class="glyph socket" d="M12 1v3M6 9V8a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1Z"/>'+
    '<g class="glyph plug"><path d="M12 23v-3m-6-5v1a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4v-1Z"/><path class="glyph pins" d="M9.5 15v-3m5 3v-3"/></g></g>'],
  ['access', '消息接收', '<rect x="2" y="6" width="20" height="14" rx="2.5"/>'+
    '<path class="glyph letter" opacity="0" d="m3 18 6-5h6l6 5M8 9h8"/>'+
    '<path class="glyph flap" d="m3 7 7.8 5.8a2 2 0 0 0 2.4 0L21 7"/>'],
  ['dm', '私聊', '<path d="M21 15a3 3 0 0 1-3 3H9l-6 3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3z"/>'+
    '<g fill="currentColor" stroke="none"><circle class="glyph dot" cx="8" cy="11" r="1.15"/>'+
    '<circle class="glyph dot" cx="12" cy="11" r="1.15"/><circle class="glyph dot" cx="16" cy="11" r="1.15"/></g>'],
  ['guild', '群聊', '<path class="glyph hash" d="m10 3-3 18M17 3l-3 18M4 9h16M3 15h16"/>'],
  ['social', '社交与陪伴', '<path class="glyph heart" d="M20.5 5.5a5 5 0 0 0-7.1 0L12 7l-1.4-1.5a5 5 0 1 0-7.1 7.1L12 21l8.5-8.4a5 5 0 0 0 0-7.1Z"/>'],
  ['voice', '语音', '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/>'+
    '<path class="glyph echo" opacity="0" d="M5 6q-2 3 0 6M19 6q2 3 0 6"/>'],
  ['diagnostics', '连接与排查', '<g class="glyph lens"><circle cx="10" cy="10" r="7"/>'+
    '<path d="m15 15 6 6M6 10h2l1.5-3 2 6 1.5-3h1"/></g>'],
  ['vision', '图片识别', '<g class="sky"><g class="glyph sun">'+
    '<circle cx="8" cy="9" r="1.65" fill="currentColor" stroke="none"/></g></g>'+
    '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m4 17 5-5 4 4 3-3 4 4"/>'],
  ['image-limits', '各模型单图上限', '<path class="glyph frame" d="M4 9V5h5m6 0h5v4m0 6v4h-5m-6 0H4v-4"/>'+
    '<path d="M8 12h8m-8 0 2-2m-2 2 2 2m6-2-2-2m2 2-2 2"/>'],
  ['binding', '私信会话绑定', '<path class="glyph chain" d="m10 14 4-4m-5 6-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m0 8a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1"/>'],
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
    '<div id="access-children"><div>' + navigationLink('dm') + navigationLink('guild') + '</div></div>';
  return '<a href="#' + id + '">' + icon(path) + label + '</a>';
}
function subnav(title, entries) {
  return '<div class="subnav" role="navigation" aria-label="'+title+'">'+
    entries.map(([route,name])=>'<a href="#'+route+'">'+name+'</a>').join('')+'</div>';
}

// Inline vector artwork keeps the settings page offline and within the host CSP.
const ocean = `<svg class="ocean" viewBox="0 0 360 148" aria-hidden="true" fill="none">
  <defs><linearGradient id="sea" x2="0" y2="1"><stop stop-color="#a69bff"/><stop offset="1" stop-color="#6655cd"/></linearGradient></defs>
  <circle cx="240" cy="93" r="86" fill="#9995ff" opacity=".09"/>
  <circle cx="240" cy="93" r="69" fill="#9995ff" opacity=".12"/>
  <path d="M0 144Q58 92 121 115T251 110T360 91V148H0" fill="#9387ff" opacity=".31"/>
  <path d="M21 148Q86 101 154 128T286 120T360 117V148" fill="#9789ff" opacity=".48"/>
  <g class="signal" stroke="#d5d0ff" stroke-width="3.5" stroke-linecap="round">
    <path d="M49 77v6"/><path d="M58 71v18"/><path d="M67 62v36"/><path d="M76 73v14"/>
    <path d="M85 57v46"/><path d="M94 66v28"/><path d="M103 73v14"/><path d="M112 77v6"/>
  </g>
  <g class="foam" fill="#d3dfff" fill-opacity=".22" stroke="#e3e5ff" stroke-width="1.6">
    <circle cx="131" cy="92" r="6"/><circle cx="114" cy="84" r="4"/><circle cx="139" cy="75" r="3"/>
  </g>
  <g class="zzz" stroke="#e8ebff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M128 70h9l-9 10h9"/><path d="M104 54h12l-12 13h12"/><path d="M78 32h16L78 49h16"/>
  </g>
  <g class="alert-sign">
    <circle cx="125" cy="70" r="14" fill="#ffc38e" stroke="#3a305c" stroke-width="3"/>
    <path d="M125 62v9m0 6v.1" stroke="#4c3545" stroke-width="4" stroke-linecap="round"/>
  </g>
  <g fill="#fff"><path d="M147 21q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9M322 55q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9"/>
    <circle cx="119" cy="55" r="2"/><circle cx="300" cy="27" r="2"/><circle cx="176" cy="13" r="1.5"/><circle cx="74" cy="31" r="1.5"/></g>
  <g class="swimmer"><g transform="rotate(-9 225 80)">
    <rect x="162" y="63" width="19" height="28" rx="9" fill="#ada6f0" stroke="#34305f" stroke-width="3"/>
    <path d="M171 78C177 36 243 28 263 78Q271 97 285 89Q283 64 308 66Q308 77 301 82Q312 79 320 87Q315 101 294 98C279 132 221 136 192 121Q163 108 171 78" fill="url(#sea)" stroke="#34305f" stroke-width="3"/>
    <path d="M172 96Q199 102 226 111T287 103Q265 131 212 125Q180 122 172 96" fill="#e4e5ff"/>
    <path d="M225 93q10 1 18 16-17 5-25-10" fill="#8275ea" stroke="#494099" stroke-width="2"/>
    <g stroke="#27213e" stroke-linecap="round" stroke-width="3.5">
      <path class="whale-eyes" d="M184 78q3-6 8-1m14 1q3-6 8-1"/>
      <path class="sleep-eyes" d="M184 77q4 4 8 0m14 0q4 4 8 0"/>
      <path d="M194 86q5 6 10 0"/>
    </g>
    <path d="M182 85h6m23 0h6" stroke="#f9abcc" stroke-width="4" stroke-linecap="round"/>
    <path d="M170 65C175 48 191 40 211 40C229 40 241 52 244 68" stroke="#34305f" stroke-width="11"/>
    <path d="M170 65C175 48 191 40 211 40C229 40 241 52 244 68" stroke="#eeeaff" stroke-width="5"/>
    <path d="M165 66Q169 62 174 64" stroke="#34305f" stroke-width="3"/>
    <g transform="rotate(-4 246 79)" stroke="#34305f" stroke-width="3">
      <rect x="230" y="63" width="26" height="32" rx="12" fill="#7466be"/>
      <rect x="236" y="63" width="22" height="32" rx="11" fill="#eeeaff"/>
      <rect x="243" y="70" width="9" height="18" rx="4.5" fill="#6658ca" stroke="none"/>
    </g>
  </g></g>
  <path d="M0 148Q92 121 161 134T295 133T360 131V148" fill="#8d83ff"/>
  <path d="M123 132q13-1 28 1m158-7 25-1m-146 14 14 1" stroke="#d3ceff" stroke-width="2" stroke-linecap="round"/>
</svg>`;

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
dt,.nav-title,small,.help { color:var(--muted); font-size:.9rem }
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
input:not([type=checkbox],[type=hidden],[type=range]),select,textarea { display:block; width:100%; min-width:0; min-height:2.8rem;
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
  .field { grid-template-columns:minmax(0,1fr) }
  .field>label { padding:0 }
  .limit { grid-template-columns:minmax(0,1fr) auto }
  .limit label { grid-column:1/-1 }
  .unit { max-width:9rem }
}
${themeStyles}
#reconnect-form {margin:.5rem 0 .85rem}
#room-names { white-space:pre-line; font-size:.9rem; margin-block:.35rem }
#sample-player { max-width:100%; margin-top:.5rem }
.field[hidden] { display:none }
#call-channel-error:not(:empty) { color:#ffb4ab }
.volume-control { display:grid; grid-template-columns:minmax(0,1fr) 3.25rem auto; align-items:center; gap:.75rem }
.volume-control input { width:100%; min-width:0; height:2.75rem; margin:0; accent-color:var(--accent); cursor:pointer }
.volume-control output { white-space:nowrap; text-align:right; font-variant-numeric:tabular-nums }
.volume-control button { padding:.4rem .7rem; font-size:.9rem }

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
    <div class="field" id="bubble-pattern-field"><label for="bubblePattern">自定义正则</label><div><input id="bubblePattern" name="bubblePattern" maxlength="500" spellcheck="false" value="${escape(c.pattern)}"><small data-tip>每个完整匹配单独发送，匹配之间的文字也会保留。填写 JavaScript 正则正文，无需两端的斜杠。</small></div></div>
    <div class="field"><label for="bubbleLimit">短回复上限（字）</label><div><input id="bubbleLimit" name="bubbleLimit" type="number" min="1" max="2000" required value="${escape(c.limit)}"><small data-tip>超过此长度时按普通长文发送。含代码、链接等格式的回复也按长文处理。</small></div></div>
    <div class="field"><label for="bubbleMinMs">最短段间等待（毫秒）</label><input id="bubbleMinMs" name="bubbleMinMs" type="number" min="0" max="5000" required value="${escape(c.minMs)}"></div>
    <div class="field"><label for="bubbleMaxMs">最长段间等待（毫秒）</label><input id="bubbleMaxMs" name="bubbleMaxMs" type="number" min="0" max="5000" required value="${escape(c.maxMs)}"></div>
    <details><summary>预览分段效果</summary><label for="bubble-sample">示例回复</label><textarea id="bubble-sample" maxlength="2000">好呀！你想吃什么？我陪你去。</textarea>
    <button type="button" id="preview-bubbles">预览</button><small id="bubble-notice" role="status"></small><ol id="bubble-preview-list" style="white-space:pre-wrap"></ol></details></div>`;
}

export function setupPage(ctx, api) {
  ctx.web.page(base + '/status', (_req, res) => json(res, api.connectionState()));
  ctx.web.page(base + '/settings', (_req, res) => {
    const state = api.state();
    const mood = connectionMood(state);
    const { config: c, autonomyStatus, status, lastError, online, personas, account, ttsModels = [], speechModels = [], listeningModels = [], imageModels, imageReport } = state;
    const allow = (key,label,help,detail='') => '<div class="social-rule"><label class="check"><input name="social_'+key+'" type="checkbox" '+
      (c.social[key] ? 'checked':'')+'>'+label+'</label>'+
      (detail ? '<small data-tip>'+detail+'</small>' : '')+(help ? '<small>'+help+'</small>' : '')+'</div>';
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
    <span class="crumb">Discord <span aria-hidden="true">/</span> <b id="current-page">插件设置</b></span>
    <button type="button" id="find-setting" aria-label="搜索设置" aria-haspopup="dialog">${icon('<g class="glyph lens"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></g>')}<span>搜索设置</span><kbd>Ctrl K</kbd></button></div>
    <div id="save-bar" class="save-bar" aria-label="设置更改" role="group">
      <span class="save-symbol" aria-hidden="true"></span><span id="save-status" role="status"></span>
      <button id="discard-edits" type="button" title="撤销所有页面尚未保存的设置" hidden>重置</button>
      <button class="primary" type="submit" form="discord-settings-form">保存更改</button>
    </div>
    <dialog id="search-dialog" aria-label="搜索设置">
      <div class="query"><input type="search" id="query" aria-label="查找设置项" placeholder="搜索设置，如 音量、免打扰、TTS" autocomplete="off" maxlength="80">
      <button type="button" id="cancel-search">关闭</button></div>
      <div id="matches" aria-label="匹配的设置"></div>
    </dialog>
    <h1 class="sr-only">Discord 设置</h1>
    <div class="layout"><nav id="settings-nav" aria-label="本页设置"><div class="brand"><svg viewBox="0 0 40 40" aria-hidden="true"><path fill="currentColor" d="M6 18c1 1 2 2 5 2 2-5 6-8 12-8 7 0 11 5 11 11 0 5-5 9-13 9-7 0-13-4-13-9-4-1-5-4-5-7l3 2Z"/><circle cx="27" cy="20" r="1.5" fill="#4b48ad"/><path d="M21 9c0-3 2-4 3-5m-4 5c-1-2-2-3-4-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><div><b>WhaleLife</b><small>Discord 插件</small></div></div>
      <p class="nav-title">基础设置</p>${['connection','access'].map(navigationLink).join('')}
      <p class="nav-title">互动与感知</p>${['social','voice','vision','image-limits'].map(navigationLink).join('')}
      <p class="nav-title">运行状态</p>${navigationLink('diagnostics')}
      <a class="live" href="#diagnostics" title="查看实时连接状态"><span class="live-dot" data-online="${Boolean(online)}"></span><span>Bot <b id="live-status">${online?'已连接':c.enabled?'未连接':'已关闭'}</b></span>${icon('<path d="m9 6 6 6-6 6"/>')}</a></nav>
    <div class="panels"><form id="discord-settings-form" method="post" action="${base}/save">${stamp}${hidden('section','')}
    <section id="connection"><div class="welcome" data-mood="${mood.id}"><div>
    <div class="welcome-title">${heading('connection')}<span id="bot-mood" role="status">${mood.label}</span></div>
    <p>连接 Discord，选择与你聊天的人格。</p>
    <a href="#diagnostics">查看连接状态与错误记录 ${icon('<path d="M4 12h16m-6-6 6 6-6 6"/>')}</a></div>${ocean}</div>
    <div class="card">
    <label class="check"><input name="enabled" type="checkbox" ${c.enabled ? 'checked' : ''}>启用 Discord 连接</label>
    <p class="help">在<a href="#dm">私聊</a>或<a href="#guild">群聊</a>中，至少填写一个私信用户或文字频道 ID。</p>
    <p class="help" id="bot-account" ${account ? '' : 'hidden'}>Bot ID · <code>${escape(account)}</code></p>
    <div class="field"><label for="token">Bot Token</label><div><input id="token" type="password" name="token" maxlength="512" autocomplete="new-password" aria-describedby="token-help">
    <small id="token-help">${c.token ? '已保存 Token。留空可继续使用，填写新值会替换。' : '从 Discord Developer Portal 的 Bot 页面复制 Token。'}</small></div></div>
    <div class="field"><label for="persona">聊天人格</label><select id="persona" name="persona">${options}</select></div></div>
    <h3 class="shortcuts-title">常用设置</h3><div class="shortcuts">
    ${[['dm','设置私聊','用户 ID 与会话绑定'],['voice','设置语音','输入模型与音色'],['social','社交与陪伴','互动方式与权限']].map(([id,title,desc])=>
      '<a href="#'+id+'">'+icon(sections.find(row=>row[0]===id)[2])+'<span>'+title+'<small>'+desc+'</small></span>'+icon('<path d="m9 6 6 6-6 6"/>')+'</a>').join('')}</div></section>
    <section id="access">${heading('access')}
    ${subnav('消息接收',[['access','聊天互动'],['access-bubbles','文字回复分段']])}
    <div data-pane="access"><div class="card"><h3>聊天互动</h3>${hidden('interactionSettings','1')}
    <label class="check"><input name="typing" type="checkbox" ${c.typing ? 'checked':''}>显示「正在输入」</label>
    <p class="help" data-tip>私聊和频道里，处理消息时显示输入提示。很快发出的回复会跳过提示。</p>
    <a href="#social">设置表情回应和自主互动</a></div>
    <div class="card"><h3>引用与贴纸</h3>${hidden('mediaSettings','1')}
    <label class="check"><input name="lookupReplies" type="checkbox" ${c.lookupReplies ? 'checked':''}>补查缺失的引用原文</label>
    <p class="help">仅在同一频道或私信中读取被回复的那一条。已删除的消息不会补查。服务器里需要「读取消息历史」权限。</p>
    <label class="check"><input name="quoteImages" type="checkbox" ${c.quoteImages ? 'checked':''}>看引用里的图片和贴纸</label>
    <p class="help">开启后，原作者附带的图片也会按「图片识别」设置发给模型。默认只带原文、作者和附件说明。</p>
    <label class="check"><input name="stickers" type="checkbox" ${c.stickers ? 'checked':''}>识别 Discord 贴纸</label>
    <p class="help" data-tip>参考贴纸名称和可用画面。关闭图片识别或无法读取画面时，只参考名称。</p></div>
    </div><div data-pane="access-bubbles">${bubbleSettings(c.bubbles)}</div></section>
    <section id="dm">${heading('dm')}<div class="card">
    <div class="field"><label for="owner">允许私信的用户 ID</label><div><input id="owner" name="owner" value="${escape(c.owner)}" inputmode="numeric" aria-describedby="owner-help">
    <small id="owner-help">留空关闭私信。</small><small data-tip>在 Discord 开启开发者模式后，右键用户头像即可复制 ID。</small></div></div>
    <label class="check"><input name="dmDebounce" type="checkbox" ${c.dmDebounce ? 'checked':''}>私信：等我说完再回</label>
    <div class="field"><label for="dmQuietMs">私信等待时间（毫秒）</label><div><input id="dmQuietMs" name="dmQuietMs" type="number" required min="${minQuietMs}" max="${maxQuietMs}" step="1" value="${escape(c.dmQuietMs)}" aria-describedby="quiet-help">
    <small data-tip id="quiet-help">默认 ${defaultQuietMs} 毫秒。新私信或修改文字会重新计时。等待时撤回的消息不会送给她。关闭后逐条处理。</small></div></div>
    <div class="actions quiet-preview" hidden><button type="button" id="try-quiet">模拟发一条私信</button>
    <small id="quiet-preview-status" role="status">可连续点几次，预览当前表单的等待时间。</small></div>
    </div></section>
    <section id="guild">${heading('guild')}<div class="card"><h3>文字频道</h3>
    <div class="field"><label for="channels">频道或讨论串 ID</label><div><textarea id="channels" name="channels" rows="3" aria-describedby="channels-help">${escape(Array.isArray(c.channels) ? c.channels.join('\n') : '')}</textarea>
    <small id="channels-help">每行一个 ID。在允许的频道中，@ Bot 或回复它的消息即可对话。</small></div></div>
    <label class="check"><input name="channelMerge" type="checkbox" ${c.channelMerge ? 'checked':''}>频道与讨论串：合并同一人的追发</label>
    <small data-tip>后续消息仍须 @ Bot 或回复 Bot。</small>
    <div class="field"><label for="channelWaitMs">频道等待时间（毫秒）</label><div><input id="channelWaitMs" name="channelWaitMs" type="number" required min="0" max="${maxQuietMs}" step="1" value="${escape(c.channelWaitMs ?? 0)}" aria-describedby="channel-wait-help">
    <small data-tip id="channel-wait-help">默认 0，收到就处理。填 1000 可留出 1 秒改字或撤回。每条消息单独计时，编辑不会延长等待。</small></div></div>
    <label class="check"><input name="customEmojis" type="checkbox" ${c.customEmojis ? 'checked':''}>使用本服务器的自定义表情</label>
    <p class="help" data-tip>她能按名称在正文里使用静态和动态表情。打开「社交与陪伴」里的表情回应后，也可以直接点在消息上。</p>
    <label class="check"><input name="inheritThreads" type="checkbox" ${c.inheritThreads ? 'checked':''}>允许上述频道下的讨论串</label>
    <label class="check"><input name="replyIntent" type="checkbox" aria-describedby="reply-help" ${c.replyIntent ? 'checked':''}>接收消息内容（含未 @ 的回复）</label>
    <p class="help" id="reply-help">使用此选项前，请在 Discord Developer Portal → Bot 开启 Message Content Intent。</p></div>
    </section>
    <section id="social">${heading('social')}${hidden('socialSettings','1')}
    ${subnav('社交与陪伴',[['social','日常互动'],['social-auto','自主性插件'],['social-presence','在场感'],['social-call','语音陪伴']])}
    <p class="notice">${icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.2"/>')}<span>自主判断可能产生模型费用。修改权限或免打扰时段会重连，请在通话结束后保存。</span></p>
    <div data-pane="social">
    <div class="card"><h3>群聊参与</h3>
    <p class="help">你决定她可以参与哪些场合。要不要开口、怎么回应，都跟随当前人格。</p>
    <div class="field"><label for="socialChannels">允许自主参与的频道</label><div>
    <textarea id="socialChannels" name="socialChannels" rows="2" spellcheck="false" placeholder="每行一个频道 ID，留空关闭" aria-describedby="social-rooms">${escape(c.social.channels.join('\n'))}</textarea>
    <small id="social-rooms">只填已在<a href="#guild">群聊</a>中允许的 ID，需开启消息内容权限。即使没人 @ 她，也会把这里近期的文字交给人格判断。请提前告知成员。不会自动包含子讨论串。</small></div></div>
    </div>
    <details class="card interactions" id="emoji-settings">
    <summary><span>表情与贴纸</span><small id="emoji-count">已开启 ${[c.reactions,c.social.stickers,c.social.feedback].filter(Boolean).length}/3</small><span class="disclosure" aria-hidden="true"></span></summary>
    <div class="interaction-options">
    <label class="check"><input name="reactions" type="checkbox" ${c.reactions ? 'checked':''}>允许她给消息点表情</label>
    <p class="help">她可以只点一个表情，也可以点完再回复。服务器里请给 Bot「添加反应」和「读取消息历史」权限。点不了时会改发原文。</p>
    ${allow('stickers','允许她发送 Discord 贴纸','','使用当前服务器的可用贴纸，私信使用 Discord 提供的标准贴纸。')}
    ${allow('feedback','让她留意你点的表情','会接收表情事件。仅在半小时内的同一会话参考最近三项反馈。','你给她的回复点表情后，再次聊天时她能看到。点表情不会单独触发回复。')}
    </div></details>
    <div class="card"><h3>私聊与通话</h3>
    ${allow('share','私聊与一对一通话接着聊','切换时带上半小时内最近一轮的文字节选。不会带入多人通话。此时好友加入会停止一对一播报。')}
    <div class="field"><label for="socialFrom">免打扰时段</label><div>
    <div class="quiet-hours"><input aria-label="免打扰开始" id="socialFrom" type="time" name="socialFrom" value="${escape(c.social.from)}"><span>至</span>
    <input aria-label="免打扰结束" id="socialTo" type="time" name="socialTo" value="${escape(c.social.to)}"></div>
    <small data-tip>按宿主时区（${escape(Intl.DateTimeFormat().resolvedOptions().timeZone)}），支持跨午夜。两项留空关闭。暂停主动发言和状态更新，直接找她仍会回应。</small></div></div>
    </div>
    </div><div data-pane="social-auto">
    <div class="card"><h3>自主性插件 · 悄悄话与通话</h3>
    <div class="actions"><button type="button" id="check-autonomy" data-url="${base}/autonomy-check">检查联动</button>
    <small id="autonomy-status" role="status">${escape(autonomyStatus)}</small></div>
    <p class="help">在<a href="#dm">私聊</a>中绑定当前网页会话，两个入口选择同一人格。由「自主性」插件决定何时考虑联系你，Discord 不再单独定时发信或更新状态。</p>
    ${allow('voiceStatus','让她知道你们是否在通话','只提供未通话、连接中、一对一或多人通话，不提供房间名、成员或谈话内容。')}
    ${allow('whisper','允许她私下捎句话','只发给已绑定的本人，不在语音房播报。','开启「日常互动」里的「允许她发送 Discord 贴纸」后，她也可以选择一张标准贴纸。')}
    ${allow('autoReact','允许她给最近的私信点表情','需同时允许表情回应。只对本次连接近半小时内处理过的最近一条本人私信生效。')}
    ${allow('publicStatus','允许她调整公开在线状态','可选在线、闲置或请勿打扰。不会把聊天文字写进公开活动栏。')}
    <p class="help">检查联动不会发消息。每轮最多一种私下互动。若刚收到同一会话的 QQ 发信记录，Discord 会先等一分钟。</p>
    </div>
    </div><div data-pane="social-presence">
    <div class="card"><h3>在场感</h3>
    <p class="help">通话前请先告知好友，语音回复全房可听。切换游戏、闭麦或共享屏幕不会触发播报。</p>
    ${allow('activity','留意我的在线状态和游戏','先在 Discord Developer Portal → Bot 打开 Presence Intent。仅将本人公开状态和游戏名用于一对一通话和已绑定的自主性判断。','只使用已设置频道所在服务器的状态。隐身和离线无法区分。')}
    ${allow('voiceSignals','留意闭麦、耳聋和屏幕共享','每轮通话时可参考在场成员的当前状态，看不到共享画面。以上两项通话参考需要 WhaleLife v0.1.22 或更新版本。')}
    ${allow('memberChanges','留意好友进出语音房','仅限通话好友。','她可以开口，也可以安静。有人先说话、开启安静陪伴、多人叫名或免打扰时不主动接话。')}
    ${allow('textVoice','我打字，她用语音回','仅在当前语音房接收在场成员的纯文字。开启<a href="#guild">消息内容权限</a>后可直接打字。','在语音房文字区 @ 她即可。仍遵守叫名规则，好友加入会中止当前文字的播报。')}
    </div>
    </div><div data-pane="social-call"><div class="card"><h3>语音陪伴</h3>
    ${allow('quietCall','安静陪伴','一对一和组队时都等你叫她，仍会识别语音和短时追问。不会主动找话题。')}
    ${allow('pictures','通话时一起看图','需开启消息内容权限和图片识别。多人通话时全房都能听到回复。','将图发在语音房的文字区或同服已允许的文字频道。她会根据发图人 60 秒内接下来的话判断是否看图。')}
    <div class="field"><label for="callTopicSeconds">主动找话题</label><div>
    <select id="callTopicSeconds" name="callTopicSeconds" aria-describedby="topic-help">
    ${topicChoices.map(([seconds,label])=>'<option value="'+seconds+'" '+(seconds===(c.callTopicSeconds ?? 0)?'selected':'')+'>'+label+'</option>').join('')}
    </select><small data-tip id="topic-help">聊过一轮后，她会在安静时考虑要不要接着聊。没人接话就不再追问，两次尝试至少间隔 3 分钟。</small>
    <small>会额外调用聊天模型。多人通话开启「叫到她的名字才回应」时，她会等你叫她。</small></div></div>
    <div class="field"><label for="callInterrupt">通话打断方式</label><div>
    <select id="callInterrupt" name="callInterrupt" aria-describedby="interrupt-help">
    <option value="explicit" ${c.callInterrupt !== 'auto' ? 'selected':''}>明确喊停（默认）</option>
    <option value="auto" ${c.callInterrupt === 'auto' ? 'selected':''}>自主判断</option>
    </select><small data-tip id="interrupt-help">两种模式都可以叫她的名字说「先听我说」。被打断后，她能在接下来的对话里决定要不要接着讲。</small></div></div>
    <div class="field"><label for="callJudge">判断模型</label><div>
    <select id="callJudge" name="callJudge" aria-describedby="judge-help">
    <option value="">请选择对话模型</option>${imageModels.map(m=>'<option value="'+escape(m.id)+'"'+(m.id===c.callJudge?' selected':'')+'>'+escape(m.name)+'</option>').join('')}
    </select><small data-tip id="judge-help">建议选响应快的模型，如 DeepSeek Flash。她播报时，模型会根据刚听到的话、近期对话和播报进度决定继续讲、说完这句或立即让话。判断超时就继续讲。</small>
    <small>判断会将发言、近期对话和播报进度发给所选模型，并分句合成语音，可能增加费用。组队前请告知好友。</small></div></div>
    <p class="help"><a href="#voice-rooms">设置语音频道</a> · <a href="#voice-controls">调节音量和通话昵称</a></p>
    </div></div></section>
    <section id="voice">${heading('voice')}
    ${subnav('语音',[['voice','听与说'],['voice-rooms','频道通话'],['voice-controls','通话互动']])}
    <div class="card" data-pane="voice">
    <h3>听与说</h3><p class="help">以下设置用于私聊语音留言和服务器语音通话。</p>
    <div class="field"><label for="voiceMode">语音输入方式</label><select id="voiceMode" name="voiceMode">
    <option value="stt" ${c.voiceMode === 'direct' ? '' : 'selected'}>语音转写（默认）</option>
    <option value="direct" ${c.voiceMode === 'direct' ? 'selected' : ''}>原声直听（辅助模型）</option></select></div>
    <div class="field"><label for="listeningModel">原声直听模型</label><div><select id="listeningModel" name="listeningModel" aria-describedby="listening-help">
    <option value="">请选择模型</option>${listeningModels.map(m => '<option value="'+escape(m.id)+'"'+(m.id===c.listeningModel?' selected':'')+'>'+escape(m.name)+'</option>').join('')}</select>
    <small id="listening-help">直听模式仅向所选模型发送原声。</small><small data-tip>鲸鲸根据听到的内容与语气回复。请先在 WhaleLife 添加 Qwen/Qwen3-Omni-30B-A3B-Instruct 对话模型。请求失败时会提示重发。</small></div></div>
    <div class="field"><label for="sttModel">语音转写模型</label><div><select id="sttModel" name="sttModel" aria-describedby="stt-help">
    <option value="">关闭语音转写</option>${speechModels.map(m => '<option value="'+escape(m.id)+'"'+(m.id===c.sttModel?' selected':'')+'>'+escape(m.name)+'</option>').join('')}</select>
    <small id="stt-help">私聊留言或频道发言会交给所选服务转写。</small><small data-tip>STT 服务需支持 OpenAI 兼容接口，留言使用 Ogg Opus，通话使用 WAV。</small></div></div>
    <div class="field"><label for="ttsModel">语音回复模型</label><div><select id="ttsModel" name="ttsModel" aria-describedby="tts-help">
    <option value="">关闭（文字回复）</option>${ttsModels.map(m => '<option value="'+escape(m.id)+'"'+(m.id===c.ttsModel?' selected':'')+'>'+escape(m.name)+'</option>').join('')}</select>
    <small data-tip id="tts-help">私聊中，以语音留言开头的一轮会收到 MP3，合成失败时回文字。频道通话会播放合成的回复。</small></div></div>
    <div class="field"><label for="ttsVoice">回复音色 ID</label><div><input id="ttsVoice" name="ttsVoice" maxlength="256" value="${escape(c.ttsVoice || '')}">
    <small data-tip>填写服务商提供的音色 ID，或留空沿用模型参数里的 voice。</small></div></div>
    <div class="actions"><button type="button" id="voice-sample" data-url="${base}/voice-sample" disabled>试听音色</button>
    <small id="sample-status" role="status">使用当前模型和音色朗读一句问候。</small></div>
    <audio id="sample-player" controls hidden aria-label="音色试听"></audio>
    </div>
    <div class="card" data-pane="voice-rooms"><h3>频道通话</h3>
    <p class="help">通话发起人 · <span id="call-owner">${escape(c.owner || '尚未设置')}</span>　<a href="#dm">去私聊设置修改</a></p>
    <div class="field"><label for="callChannel">语音频道 ID</label><div><textarea id="callChannel" name="callChannel" rows="3" spellcheck="false" aria-describedby="call-help call-channel-error room-names">${escape(c.callChannel)}</textarea>
    <div id="room-names" data-url="${base}/voice-rooms" role="status"></div>
    <a href="#diagnostics">查看连接与排查</a>
    <small id="call-channel-error" role="status"></small>
    <small id="call-help">每行一个频道 ID，留空关闭通话。只有允许私信的用户可操作。</small><small data-tip>也可以用逗号分隔频道 ID。进入其中一个频道后，在同一服务器的文字频道使用 /鲸鲸 加入，使用 /鲸鲸 离开 即可挂断。你先离开时通话结束，空房时她会静默离开。</small></div></div>
    <div class="field"><label for="callGuest">通话好友 ID（最多 4 位）</label><div><textarea id="callGuest" name="callGuest" rows="4" aria-describedby="guest-help">${escape(c.callGuest || '')}</textarea>
    <small id="guest-help">每行一位好友的用户 ID，留空仅限一对一。请告知到场好友，语音会交给模型处理。</small><small data-tip>你和 1 至 4 位好友到场后，/鲸鲸 加入 会按在场成员开启组队通话。五人满组时请给鲸鲸留第六个频道位置。</small></div></div>
    </div><div class="card call-interaction" data-pane="voice-controls"><h3>通话互动</h3>
    <div class="field"><label for="callVolume">通话音量</label><div>
    <div class="volume-control">
    <input id="callVolume" name="callVolume" type="range" min="10" max="200" value="${escape(c.callVolume ?? 100)}" aria-describedby="volume-help volume-warning">
    <output id="volume-value" for="callVolume">${escape(c.callVolume ?? 100)}%</output>
    <button id="volume-reset" type="button">恢复默认</button>
    </div><small data-tip id="volume-help">调节房间里所有人听到的鲸鲸音量（10%～200%，默认 100%）。单独调整并保存后，下一句生效。</small><small id="volume-warning" hidden>超过 100% 可能破音。</small></div></div>

    <div class="field"><label for="callPauseMs">连续发言合并</label><div>
    <select id="callPauseMs" name="callPauseMs" aria-describedby="pause-help">
    ${pauseChoices.map(([ms,label])=>'<option value="'+ms+'" '+(ms===(c.callPauseMs ?? 2400)?'selected':'')+'>'+label+'</option>').join('')}
    </select><small data-tip id="pause-help">同一个人在这段时间内继续说，会合成一轮。时间越长，鲸鲸等得越久。她说话时仍按 0.8 秒识别，方便喊停。</small></div></div>
    <div class="field"><label for="callNoiseFilter">环境噪声过滤</label><div>
    <select id="callNoiseFilter" name="callNoiseFilter" aria-describedby="noise-help">
    ${[['off','关闭'],['balanced','均衡（默认）'],['strong','加强']].map(([v,label]) => '<option value="'+v+'" '+(v === c.callNoiseFilter ? 'selected':'')+'>'+label+'</option>').join('')}
    </select><small data-tip id="noise-help">通话时先在本地检测人声，跳过纯噪声片段。键盘声仍会触发时可选「加强」。如果轻声或短句被漏掉，请调回「均衡」或关闭。</small></div></div>

    <label class="check"><input name="callOnName" type="checkbox" aria-describedby="wake-help" ${c.callOnName ? 'checked' : ''}>多人通话时，叫到她的名字才回应</label>
    <p class="help" data-tip>默认使用所选聊天人格的名字。把名字放在句首，例如「鱼宝，你觉得呢？」。她答完后，刚才提问的人可在 15 秒内直接追问。一对一时照常回应。</p><p class="help" id="wake-help">朋友互聊时仍会经过语音模型。</p>
    <div class="field"><label for="callAliases">也可以这样叫她</label><div><textarea id="callAliases" name="callAliases" rows="2" aria-describedby="alias-help">${escape(c.callAliases || '')}</textarea>
    <small data-tip id="alias-help">可选，每行一个昵称。播报中叫她的名字或昵称说「等一下」或「我先说两句」即可喊停。人格没有名字时，请至少填一个。</small></div></div>
    <label class="check"><input name="finishReplyOnJoin" type="checkbox" aria-describedby="playback-help" ${c.finishReplyOnJoin ? 'checked' : ''}>让新加入的好友听完当前回复</label>
    <p class="help" data-tip>默认在好友加入时停止当前播报。好友离开时，鲸鲸会对留在房里的人说完。</p><p class="help" id="playback-help">勾选后，新进房的好友可能听到上一段对话的回复结尾。</p>
    <a href="#social-call">设置主动话题、安静陪伴、看图与打断方式</a>
    </div></section>
    <section id="vision">${heading('vision')}<div class="card">
    <div class="image-report"><strong>最近一条图片消息</strong>
    <p class="help" id="report-empty" ${imageReport ? 'hidden' : ''}>本次连接还没有处理图片。</p>
    <dl id="image-report" ${imageReport ? '' : 'hidden'}>${[['original','原图输入'],['described','已转述'],['skipped','未处理成功']].map(([key,label]) =>
      '<div><dt>'+label+'</dt><dd id="report-'+key+'">'+escape((key === 'skipped' && imageReport?.skippedText) || imageReport?.[key]?.map(n=>'图'+Number(n)).join('、') || '—')+'</dd></div>').join('')}</dl></div>
    <div class="field"><label for="imageMode">图片处理方式</label><select id="imageMode" name="imageMode">
    ${[['auto','自动（优先直看）'],['describe','始终转述'],['off','关闭']].map(([v,label]) => '<option value="'+v+'" '+(c.imageMode === v ? 'selected':'')+'>'+label+'</option>').join('')}</select></div>
    <div class="field"><label for="imageModel">辅助识图模型</label><div><select id="imageModel" name="imageModel" aria-describedby="vision-help"><option value="">不使用辅助模型</option>${imageOptions}</select>
    <small id="saved-image-limit">当前已保存的单图上限 · ${c.imageMode === 'off' ? '未启用' : (activeModel ? imageLimitFor(c.imageLimitsMiB, activeModel.id) : hostImageLimitMiB) + ' MiB'}</small>
    <small id="vision-help">自动模式优先将原图交给主模型，必要时由所选辅助模型转述。</small><small data-tip>每条最多处理 10 张 PNG、JPEG 或 WebP。WhaleLife v0.1.5 起支持直传，每张最多 4 MiB、合计最多 16 MiB。旧宿主、直传超限或主模型明确拒绝图片时，可用辅助模型转述。</small></div></div>
    <div class="field"><label for="imageReasoning">识图思考模式</label><select id="imageReasoning" name="imageReasoning">
    ${[['auto','自动（DeepSeek Flash 尝试关闭）'],['none','尝试关闭'],['model','跟随模型设置']].map(([value,label]) => '<option value="'+value+'" '+(c.imageReasoning === value ? 'selected':'')+'>'+label+'</option>').join('')}</select></div>
    <div class="field"><label for="imageTimeout">每轮超时（秒）</label><input id="imageTimeout" name="imageTimeout" type="number" min="30" max="300" required value="${escape(c.imageTimeout)}"></div>
    <p class="help"><a href="#image-limits">设置各模型单图上限</a></p>
    </div></section></form>
    <section id="diagnostics">${heading('diagnostics')}
    <div class="card"><h3>Bot 连接状态</h3>
    <p id="connection-status" role="status" class="${online ? 'online' : ''}">${escape(status)}</p>
    <p id="connection-diagnostic" ${lastError ? '' : 'hidden'}><small>${lastError ? '最近一次 · ' + escape(lastError) : ''}</small></p>
    <p id="connection-feedback" role="status" hidden></p>
    <form id="reconnect-form" class="actions" data-status-url="${base}/status" method="post" action="${base}/reconnect">${hidden('revision', c.revision)}
    <a id="refresh-connection" href="${base}/settings#diagnostics">刷新状态</a>
    <button type="submit" title="使用已保存的设置重新登录 Discord" ${c.enabled ? '' : 'disabled'}>重新连接</button></form></div>
    <div class="card"><h3>最近回复</h3>
    <p class="help">本次连接最近 5 次发送，最新的在上面。只显示 Discord 的确认情况，不记录正文。</p>
    <p id="delivery-empty">本次连接还没有发送记录。</p>
    <ol id="delivery-log" aria-label="最近回复" aria-live="polite"></ol></div>
    <div class="card"><h3>她没进语音房</h3>
    <p id="diag-call"></p><ul id="diag-rooms" aria-label="语音房权限"></ul>
    <a href="#voice-rooms">修改语音房设置</a></div>
    <div class="card"><h3>她进来了，但没回我</h3>
    <p id="diag-time"></p><div id="diag-speech" role="status" style="overflow-wrap:anywhere">正在读取最近一次发言…</div>
    <p class="help" id="diag-tts-help" hidden>去<a href="#voice">语音 → 听与说</a>点「试听音色」，检查当前语音合成服务。</p></div></section>
    <section id="image-limits">${heading('image-limits')}
    <p class="help" id="limits-info"><a href="#vision">选择辅助模型</a>后，此上限也适用于直传。每个模型单独保存，立即对新消息生效。默认 ${defaultImageLimitMiB} MiB，可设 0.1 至 ${maxImageLimitMiB} MiB。</p>
    ${limitForms || '<p>请先在 WhaleLife 添加并启用识图模型。</p>'}</section>
    <section id="binding">${heading('binding')}<div class="card">
    <p>可将获准用户的私信接到当前网页会话，或为私信新建独立会话。绑定网页会话后，对方可以和鲸鲸聊到这段会话里的内容。</p>
    <form method="post" action="${base}/binding">${stamp}${hidden('action','preview')}
    <div class="actions"><button id="binding-preview" ${!account || !c.owner ? 'disabled' : ''}>查看当前绑定</button>
    <small id="binding-help">${!account || !c.owner ? '先连接 Bot，并保存允许私信的用户 ID。' : '查看后可确认更改。'}</small></div></form></div></section></div></div>`, 200, false, 'connection');
  }, { title: 'Discord 设置', settings: true, navigation: true });

  ctx.web.api(base + '/reconnect', async (req, res) => {
    try {
      if (req.method !== 'POST') throw Error('请使用设置页上的重新连接按钮。');
      const f = await fields(req);
      await api.reconnect(f.revision);
      if (req.headers.accept === 'application/json') return json(res, api.connectionState());
      res.writeHead(303, { Location: base + '/settings#diagnostics', 'Cache-Control': 'no-store' }); res.end();
    } catch (error) {
      if (req.headers.accept === 'application/json') return json(res, {error:error.message}, 409);
      page(res, '<h1>重新连接失败</h1><p>' + escape(error.message) + '</p>' + back, 409); }
  });
  ctx.web.api(base + '/autonomy-check', async (req,res) => {
    try { const f=await fields(req); json(res,{message:await api.checkAutonomy(f.revision)}); }
    catch { json(res,{message:'暂时无法核对，请确认 Discord 和自主性插件都已启用。'},400); }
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
        social:socialFields(f,api.state().config.social),
        channelWaitMs:Number(f.channelWaitMs ?? api.state().config.channelWaitMs ?? 0),
        customEmojis:f.channelWaitMs === undefined ? api.state().config.customEmojis : f.customEmojis === 'on',
        typing:f.interactionSettings === '1' ? f.typing === 'on' : api.state().config.typing,
        reactions:f.interactionSettings === '1' ? f.reactions === 'on' : api.state().config.reactions,
        bubbles:f.bubbleScope === undefined ? (api.state().config.bubbles ?? bubbleDefaults) : bubbleFields(f),
        stickers:f.mediaSettings === '1' ? f.stickers === 'on' : api.state().config.stickers,
        lookupReplies:f.mediaSettings === '1' ? f.lookupReplies === 'on' : api.state().config.lookupReplies,
        quoteImages:f.mediaSettings === '1' ? f.quoteImages === 'on' : api.state().config.quoteImages,
        callTopicSeconds:Number(f.callTopicSeconds ?? api.state().config.callTopicSeconds ?? 0),
        callPauseMs:Number(f.callPauseMs ?? api.state().config.callPauseMs ?? 2400),
        callInterrupt:f.callInterrupt ?? api.state().config.callInterrupt ?? 'explicit',
        callJudge:f.callJudge ?? api.state().config.callJudge ?? '',
        callVolume:Number(f.callVolume ?? api.state().config.callVolume ?? 100),
        callNoiseFilter:f.callNoiseFilter ?? api.state().config.callNoiseFilter ?? 'balanced',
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
      const location = base + '/settings?saved=1' + (['connection','access','dm','guild','social','voice','vision','image-limits'].includes(f.section) ? '#' + f.section : '');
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
