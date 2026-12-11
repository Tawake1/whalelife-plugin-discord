/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { voiceChannelIds } from './voice-channels.mjs';
import { createHash } from 'node:crypto';

function setupNavigation() {
  const settings = document.querySelector('.settings');
  if (!settings) return;
  const nav = settings.querySelector('nav');
  const menu = settings.querySelector('.menu');
  const access = nav.querySelector('[href="#access"]');
  const children = document.getElementById('access-children');
  const formSection = settings.querySelector('input[name="section"]');
  const links = [...nav.querySelectorAll('a')];
  const sections = [...settings.querySelectorAll('section[id]')];
  function closeMenu() {
    nav.classList.remove('open');
    menu.setAttribute('aria-expanded', 'false');
  }
  function showSection(id, {fold = false, keepMenu = false} = {}) {
    // Old bookmarks to the binding panel now open the private chat settings.
    const route = id === 'binding' ? 'dm' : id;
    const current = sections.some(s => s.id === route) ? route : settings.dataset.start;
    const expanded = !fold && ['access','dm','guild'].includes(current);
    children.hidden = !expanded;
    access.setAttribute('aria-expanded', String(expanded));
    formSection.value = current;
    for (const section of sections) {
      section.classList.toggle('inactive', section.id !== current && !(current === 'vision' && section.id === 'image-limits') &&
        !(current === 'dm' && section.id === 'binding'));
    }
    for (const link of links) {
      if (link.hash.slice(1) === current) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (!keepMenu) closeMenu();
  }
  const showCurrentSection = () => showSection(location.hash.slice(1));
  menu.addEventListener('click', () => menu.setAttribute('aria-expanded', String(nav.classList.toggle('open'))));
  for (const link of links) link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const parent = link === access;
    const fold = parent && link.hasAttribute('aria-current') && !children.hidden;
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    showSection(link.hash.slice(1), {fold, keepMenu:parent});
    if (parent) return;
    document.querySelector(link.hash + ' h2').focus({preventScroll:true});
    window.scrollTo(0, 0);
  });
  window.addEventListener('popstate', showCurrentSection);
  window.addEventListener('hashchange', showCurrentSection);
  // Reveal a hidden invalid field before the browser focuses it.
  settings.addEventListener('invalid', event => {
    const section = event.target.closest('section.inactive');
    if (section) {
      history.replaceState(null, '', '#' + section.id);
      showSection(section.id);
    }
  }, true);
  showCurrentSection();
  document.documentElement.classList.add('interactive');
}
function setupVoiceSettings() {
  const form = document.getElementById('discord-settings-form');
  if (!form) return;
  const {voiceMode, callChannel, owner, sttModel, listeningModel, ttsModel} = form.elements;
  const error = document.getElementById('call-channel-error');
  function update() {
    let message = '';
    let rooms = [];
    try { rooms = voiceChannelIds(callChannel.value); }
    catch (cause) { message = cause.message; }
    callChannel.setCustomValidity(message);
    callChannel.setAttribute('aria-invalid', String(Boolean(message)));
    error.textContent = message;
    const direct = voiceMode.value === 'direct';
    listeningModel.closest('.field').hidden = !direct;
    sttModel.closest('.field').hidden = direct;
    listeningModel.required = direct;
    sttModel.required = !direct && rooms.length > 0;
    ttsModel.required = owner.required = rooms.length > 0;
    document.getElementById('call-owner').textContent = owner.value.trim() || '尚未设置';
  }
  for (const field of [voiceMode, callChannel, owner]) {
    field.addEventListener('input', update);
    field.addEventListener('change', update);
  }
  update();
}

function previewRoomNames() {
  const input = document.getElementById('callChannel');
  if (!input) return;
  const output = document.getElementById('room-names');
  let timer, pending;
  function refresh(clear = false) {
    clearTimeout(timer);
    pending?.abort();
    if (clear) output.textContent = '';
    if (!input.value.trim() || !input.validity.valid || document.hidden || input.closest('.inactive')) return;
    const request = new AbortController();
    pending = request;
    timer = setTimeout(async () => {
      try {
        const response = await fetch(output.dataset.url,{method:'POST',body:new URLSearchParams({rooms:input.value}),
          signal:AbortSignal.any([request.signal,AbortSignal.timeout(6000)])});
        if (!response.ok) throw Error();
        const result = await response.json();
        if (request.signal.aborted) return;
        const text = result.online ? result.rooms.map(room => {
          if (room.kind === 'unknown') return room.id+' · Bot 暂时无法确认这个频道。';
          const label = room.id+' · '+room.server+' / '+room.name;
          if (room.kind === 'text') return label+'（这是文字频道，请选择语音频道）';
          const missing = Object.entries(room.permissions || {}).filter(([,ok]) => !ok).map(([name]) => name);
          if (missing.length) return label+'（缺少'+missing.join('、')+'权限）';
          return room.kind === 'voice' ? label : label+'（请选择普通语音频道）';
        }).join('\n') : 'Bot 离线，连接后会显示频道名称。';
        if (output.textContent !== text) output.textContent = text;
      } catch {
        if (!request.signal.aborted) output.textContent = '暂时无法核对频道名称。';
      }
    },clear ? 300 : 0);
  }
  input.addEventListener('input',() => refresh(true));
  document.addEventListener('discord-status',() => refresh());
  new MutationObserver(() => refresh()).observe(document.getElementById('voice'),{attributes:true,attributeFilter:['class']});
  window.addEventListener('pagehide',() => { clearTimeout(timer); pending?.abort(); });
  refresh();
}

function previewVoice() {
  const button = document.getElementById('voice-sample');
  if (!button) return;
  const {ttsModel,ttsVoice} = button.form.elements;
  const player = document.getElementById('sample-player');
  const status = document.getElementById('sample-status');
  let pending, source;
  function reset() {
    pending?.abort();
    pending = undefined;
    if (source) {
      player.pause();
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(source);
      source = undefined;
    }
    player.hidden = true;
    button.disabled = !ttsModel.value;
    status.textContent = ttsModel.value ? '点试听，用当前音色朗读一句问候。' : '选好语音回复模型后即可试听。';
  }
  button.addEventListener('click',async () => {
    if (pending || !ttsModel.value) return;
    reset();
    const request = new AbortController();
    pending = request;
    button.disabled = true;
    status.textContent = '正在合成试听…';
    try {
      const response = await fetch(button.dataset.url,{method:'POST',headers:{'X-Discord-Preview':'1'},
        body:new URLSearchParams({model:ttsModel.value,voice:ttsVoice.value}),signal:request.signal});
      if (!response.ok) throw Error((await response.json()).error || '试听失败，请重试。');
      const audio = await response.blob();
      if (request.signal.aborted) return;
      source = URL.createObjectURL(audio);
      player.src = source;
      player.hidden = false;
      status.textContent = '可以用播放器重复试听。';
      try { await player.play(); }
      catch { if (!request.signal.aborted) status.textContent = '请点播放器试听。'; }
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message || '试听失败，请重试。';
    } finally {
      if (pending === request) { pending = undefined; button.disabled = !ttsModel.value; }
    }
  });
  ttsVoice.addEventListener('input',reset);
  ttsModel.addEventListener('change',reset);
  window.addEventListener('pagehide',reset);
  reset();
}

function watchSettingsEdits() {
  const form = document.getElementById('discord-settings-form');
  if (!form) return;
  const bar = document.getElementById('save-bar');
  const button = bar.querySelector('button');
  const status = document.getElementById('save-status');
  const fields = [...form.elements].filter(el => el.name && el.type !== 'hidden' &&
    el.matches('input, select, textarea'));
  let sending = false;
  let timer;

  function changed(el) {
    if (el.type === 'checkbox') return el.checked !== el.defaultChecked;
    if (el.tagName === 'SELECT') {
      const original = [...el.options].findIndex(option => option.defaultSelected);
      return el.options.length > 0 && el.selectedIndex !== Math.max(original,0);
    }
    return el.value !== el.defaultValue || Boolean(el.validity.badInput);
  }
  function render(note = '') {
    const dirty = fields.some(changed);
    bar.hidden = !dirty && !note;
    button.hidden = !dirty;
    button.disabled = sending || !dirty;
    status.textContent = note || (dirty ? '有未保存的更改' : '');
  }
  function update(event) {
    if (!sending && fields.includes(event.target)) {
      clearTimeout(timer);
      render();
    }
  }
  form.addEventListener('input',update);
  form.addEventListener('change',update);
  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (sending || !fields.some(changed)) return;
    sending = true;
    clearTimeout(timer);
    const body = new URLSearchParams(new FormData(form));
    form.inert = true;
    render('正在保存…');
    try {
      const response = await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || '保存失败，请重试。');
      const next = new URL(result.location,location.href);
      next.hash = location.hash || next.hash;
      location.replace(next);
    } catch (error) {
      sending = false;
      form.inert = false;
      render(error.message || '未能确认保存结果。');
    }
  });
  const url = new URL(location.href);
  if (url.searchParams.get('saved') === '1') {
    url.searchParams.delete('saved');
    history.replaceState(history.state,'',url);
    render('已保存');
    timer = setTimeout(() => render(),2200);
  } else render();
  window.addEventListener('pageshow',event => {
    if (event.persisted) {
      sending = false;
      form.inert = false;
      render();
    }
  });
}

function watchConnection() {
  const form = document.getElementById('reconnect-form');
  if (!form) return;
  const button = form.querySelector('button');
  const status = document.getElementById('connection-status');
  const diagnostic = document.getElementById('connection-diagnostic');
  const feedback = document.getElementById('connection-feedback');
  const account = document.getElementById('bot-account');
  const binding = document.getElementById('binding-preview');
  let timer, reading, posting = false;

  function render(state) {
    if (status.textContent !== state.status) status.textContent = state.status;
    status.classList.toggle('online', state.online);
    diagnostic.querySelector('small').textContent = state.lastError ? '最近一次 · ' + state.lastError : '';
    diagnostic.hidden = !state.lastError;
    account.querySelector('code').textContent = state.account;
    account.hidden = !state.account;
    binding.form.elements.account.value = state.account;
    binding.disabled = !state.canBind;
    document.getElementById('binding-help').textContent = state.canBind ? '查看后可确认更改。' : '先连接 Bot，并保存允许私信的用户 ID。';
    const voice = state.voiceDiagnostics || {rooms:[]};
    const show = (id, text) => {
      const el = document.getElementById(id);
      if (el.textContent !== text) el.textContent = text;
    };
    show('diag-call', voice.roomStatus || '');
    show('diag-rooms', voice.rooms.map(room => {
      if (room.kind === 'offline') return room.id + ' · 连接 Bot 后可检查权限。';
      if (room.kind === 'unknown') return room.id + ' · 找不到这个频道。请核对 ID，并确认 Bot 已加入服务器且能查看频道。';
      const label = room.server + ' / ' + room.name + ' · ' + room.id;
      if (room.kind !== 'voice') return label + ' · 请改填普通语音频道。';
      if (!room.permissions) return label + ' · 权限暂时无法确认。';
      const entries = Object.entries(room.permissions);
      const missing = entries.filter(([,ok]) => !ok).map(([name]) => name);
      const summary = entries.map(([name,ok]) => name + (ok ? ' ✓' : ' ✗')).join('　');
      const action = missing.length ? '在 Discord 的此频道权限设置中，为 Bot 开启「' + missing.join('」「') + '」。' : '';
      return [label,summary,action].filter(Boolean).join('\n');
    }).join('\n\n') || '尚无已保存的语音房。');
    const speech = voice.lastSpeech;
    document.getElementById('diag-tts-help').hidden = speech?.failedStage !== 'tts';
    show('diag-time', speech ? new Date(speech.at).toLocaleString() + ' · 频道 ' + speech.room : '');
    show('diag-speech', speech ? speech.steps.join(' → ') : '还没收到你的声音。接通后请说一句话。');
    const report = state.imageReport;
    document.getElementById('report-empty').hidden = Boolean(report);
    document.getElementById('image-report').hidden = !report;
    for (const key of ['original','described','skipped']) {
      const el = document.getElementById('report-'+key);
      const value = (key === 'skipped' && report?.skippedText) || report?.[key]?.map(n => '图'+n).join('、') || '—';
      if (el.textContent !== value) el.textContent = value;
    }
    button.disabled = !state.enabled || posting;
    document.dispatchEvent(new Event('discord-status'));
  }

  function message(text) {
    feedback.textContent = text;
    feedback.hidden = !text;
  }
  function pause() {
    clearTimeout(timer);
    reading?.abort();
  }
  function schedule(ms) {
    clearTimeout(timer);
    if (!posting && !document.hidden) timer = setTimeout(read, ms);
  }
  const unavailable = '暂时无法读取连接状态，正在等待恢复。';
  const unconfirmed = '未能确认重连请求，正在核对连接状态。';
  async function read() {
    if (posting || document.hidden) return;
    pause();
    const request = new AbortController();
    reading = request;
    let delay = 2000;
    try {
      const response = await fetch(form.dataset.statusUrl, {cache:'no-store',
        signal:AbortSignal.any([request.signal, AbortSignal.timeout(8000)])});
      if (!response.ok) throw Error();
      const state = await response.json();
      if (request.signal.aborted) return;
      render(state);
      if (feedback.textContent === unavailable || feedback.textContent === unconfirmed) message('');
      if ((state.online || !state.enabled) && location.hash !== '#diagnostics') delay = 10000;
    } catch {
      if (!request.signal.aborted && !feedback.textContent) message(unavailable);
    } finally {
      if (!request.signal.aborted) schedule(delay);
    }
  }
  document.getElementById('refresh-connection').addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void read();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (posting) return;
    posting = true;
    pause();
    button.disabled = true;
    message('正在请求重新连接…');
    try {
      const response = await fetch(form.action, {method:'POST', headers:{Accept:'application/json'},
        body:new URLSearchParams(new FormData(form)), signal:AbortSignal.timeout(15000)});
      const state = await response.json();
      if (!response.ok) { message(state.error || '重新连接请求失败。'); return; }
      render(state);
      message('');
    } catch {
      message(unconfirmed);
    } finally {
      posting = false;
      button.disabled = false;
      schedule(0);
    }
  });
  document.addEventListener('visibilitychange', () => document.hidden ? pause() : schedule(0));
  window.addEventListener('pagehide', pause);
  new MutationObserver(() => {
    if (!document.getElementById('diagnostics').classList.contains('inactive')) schedule(0);
  }).observe(document.getElementById('diagnostics'),{attributes:true,attributeFilter:['class']});
  window.addEventListener('pageshow', () => schedule(0));
  schedule(0);
}

function previewQuietTime() {
  const button = document.getElementById('try-quiet');
  if (!button) return;
  const input = document.getElementById('dmQuietMs');
  const enabled = button.form.elements.dmDebounce;
  const status = document.getElementById('quiet-preview-status');
  const hint = status.textContent;
  let timer, count = 0;
  function reset() {
    clearTimeout(timer);
    count = 0;
    status.textContent = hint;
  }
  button.addEventListener('click', () => {
    clearTimeout(timer);
    if (!enabled.checked) { count = 0; status.textContent = '等待已关闭，每条私信立即处理。'; return; }
    if (!input.reportValidity()) { reset(); return; }
    const ms = input.valueAsNumber;
    count++;
    status.textContent = '已模拟 ' + count + ' 条，从这一条起等 ' + ms + ' 毫秒…';
    timer = setTimeout(() => {
      status.textContent = '等待结束，这 ' + count + ' 条私信现在会一起处理。';
      count = 0;
    }, ms);
  });
  input.addEventListener('input', reset);
  enabled.addEventListener('change', reset);
  window.addEventListener('pagehide', reset);
  button.closest('.quiet-preview').hidden = false;
}

function previewBubbles() {
  const button = document.getElementById('preview-bubbles');
  if (!button) return;
  const fields = button.form.elements;
  const rule = fields.bubbleRule;
  const toggle = () => { document.getElementById('bubble-pattern-field').hidden = rule.value !== 'custom'; };
  rule.addEventListener('change',toggle);
  toggle();
  button.addEventListener('click', async () => {
    const status = document.getElementById('bubble-notice');
    const list = document.getElementById('bubble-preview-list');
    list.replaceChildren();
    button.disabled = true;
    try {
      const body = new URLSearchParams({sample:document.getElementById('bubble-sample').value});
      for (const key of ['bubbleScope','bubbleRule','bubblePattern','bubbleLimit','bubbleMinMs','bubbleMaxMs'])
        body.set(key,fields[key].value);
      const res = await fetch('/plugins/discord/bubble-preview',{method:'POST',body});
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      for (const text of result.parts) {
        const row = document.createElement('li');
        row.textContent = text;
        list.append(row);
      }
      status.textContent = '共 '+result.parts.length+' 条。';
    } catch (error) { status.textContent = error.message || '预览失败，请重试。'; }
    finally { button.disabled = false; }
  });
}

export const appearanceScript = voiceChannelIds.toString() + ';document.addEventListener("DOMContentLoaded",' + setupVoiceSettings.toString() + ');document.addEventListener("DOMContentLoaded",' + setupNavigation.toString() + ');document.addEventListener("DOMContentLoaded",' + previewRoomNames.toString() + ');document.addEventListener("DOMContentLoaded",' + previewVoice.toString() + ');document.addEventListener("DOMContentLoaded",' + watchConnection.toString() + ');document.addEventListener("DOMContentLoaded",' + previewQuietTime.toString() + ');document.addEventListener("DOMContentLoaded",' + previewBubbles.toString() + ');document.addEventListener("DOMContentLoaded",' + watchSettingsEdits.toString() + ');';
export const scriptHash = createHash('sha256').update(appearanceScript).digest('base64');

export const themeStyles = `
.topbar { display:flex; align-items:center; justify-content:space-between; gap:.7rem; padding:.55rem 0 }
.crumb { font-size:.85rem; color:var(--muted) }
.menu { display:none }
.save-bar { margin-inline-start:auto; display:flex; align-items:center; gap:.65rem; min-width:0 }
.save-bar[hidden],.save-bar button[hidden] { display:none }
.save-bar button { flex:none; min-height:2.2rem; padding:.3rem .75rem }
#save-status { font-size:.9rem; overflow-wrap:anywhere }
.unit input { flex:1 }
.unit span { white-space:nowrap }
:root {
  font:16px/1.6 Inter, "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif;
  color-scheme:dark;
  --paper:#25262b; --ink:#f1f1f5; --muted:#c2c3ce; --line:#43444e; --field:#212228;
  --edge:#646570; --accent:#c3c1ff; --on:#75dfae; --panel:#2d2e36; --sidebar:#1b1c21;
  main { max-width:none; padding:0 }
  .settings { display:grid; grid-template-columns:clamp(12rem,20vw,15rem) minmax(0,1fr);
    grid-template-rows:auto auto 1fr; min-height:100vh; align-items:start }
  .layout { display:contents }
  nav { grid-column:1; grid-row:1/4; height:100vh; overflow:auto; top:0; background:var(--sidebar);
    border-right:1px solid var(--line); padding:1.8rem 1rem; display:block }
  .brand { display:flex; align-items:center; gap:.7rem; border-bottom:1px solid var(--line); padding:0 .4rem 1.4rem; margin-bottom:1.2rem }
  .brand b { display:block; font-size:1.2rem; line-height:1.3 }
  .brand svg { width:2.65rem; height:2.65rem; flex:none; border-radius:.7rem; padding:.2rem; background:#5c58cf; color:white }
  .nav-title { font-size:.84rem; margin:.25rem .6rem .5rem }
  nav a { display:flex; align-items:center; gap:.6rem; width:100%; padding:.52rem .65rem;
    text-decoration:none; border-radius:.4rem; color:var(--muted) }
  nav a:hover,nav a[aria-current] { background:#393952; color:#eeedff; text-decoration:none }
  .disclosure { margin-inline-start:auto; width:.5rem; height:.5rem; border:solid currentColor;
    border-width:0 1.5px 1.5px 0; transform:rotate(-45deg); margin-inline-end:.25rem }
  [aria-expanded=true] .disclosure { transform:rotate(45deg) }
  #access-children { margin:.2rem 0 .4rem 1.2rem; padding-left:.55rem; border-left:1px solid var(--line) }
  #access-children a { font-size:.95rem }
  .card h3 { font-size:1rem; margin:.65rem 0 .25rem }
  .card+.card { margin-top:.85rem }
  .nav-icon { display:inline-block; width:1.15rem; height:1.15rem; flex:none; vertical-align:-.15em }
  .topbar,header,.panels { grid-column:2; width:100%; padding-inline:clamp(1.4rem,5vw,4rem) }
  .topbar { position:sticky; top:0; z-index:3; background:var(--paper); grid-row:1; min-height:3.9rem; border-bottom:1px solid var(--line) }
  header,.panels { max-width:65rem; margin-inline:auto }
  header { grid-row:2; border:0 }
  .hero { padding:1.7rem 0 1rem }
  h1 { font-size:clamp(1.75rem,3vw,2.25rem); letter-spacing:-.035em }
  .online::before { content:""; display:inline-block; width:.55rem; height:.55rem; margin-right:.45rem; border-radius:100%; background:var(--on) }
  .panels { grid-row:3; padding-bottom:2rem }
  section { border:0; padding:1.45rem 0 0 }
  h2 { font-size:1.35rem; margin:0 0 .75rem; letter-spacing:-.02em }
  h2 .nav-icon { color:var(--accent); margin-right:.45rem }
  .inactive { display:none }
  .card,.limit { background:var(--panel); border:1px solid var(--line); border-radius:.7rem; padding:.25rem 1rem }
  .card>.help,.card>p { margin:.55rem 0 }
  .field { align-items:start; grid-template-columns:minmax(7rem,1fr) minmax(0,1.5fr); margin:0; padding:.8rem 0 }
  .field+.field { border-top:1px solid var(--line) }
  input:not([type=checkbox],[type=hidden]),textarea,select { border-radius:.4rem }
  button { border-color:transparent; border-radius:.4rem; background:#444550; color:var(--ink) }
  button:hover:enabled { background:#515361; color:white }
  button.primary { color:white; background:#5653cf }
  button.primary:hover:enabled { background:#4745b5 }
  section, input, select, textarea { scroll-margin-top:4.5rem }
  .limit { padding:.8rem 1rem; margin:.5rem 0 }
  .detail { margin:clamp(1rem,5vw,4rem) auto; border:1px solid var(--line); background:var(--panel); padding:1.5rem; border-radius:.7rem }
  @media(max-width:48rem) {
    .settings { display:block }
    .topbar,header,.panels { padding-inline:1rem }
    .topbar { min-height:3.4rem }
    nav { position:static; height:auto; padding:.6rem 1rem; border-bottom:1px solid var(--line) }
    &.interactive nav:not(.open) { display:none }
    .brand,.nav-title { display:none }
    .topbar .menu { font-size:.88rem; padding:.2rem .5rem; min-height:2.1rem }
    .crumb { margin-right:auto }
    .topbar:has(.save-bar:not([hidden])) .crumb { display:none }
  }
  @media(max-width:35rem) {
    .field { grid-template-columns:minmax(0,1fr) }
    .detail { margin:1rem }
  }
}
@media(max-width:48rem) { html.interactive .menu { display:inline-flex } }
@media(max-width:23rem) { .crumb { display:none }  }
`;
