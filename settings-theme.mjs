/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { voiceChannelIds } from './voice-channels.mjs';
import { createHash } from 'node:crypto';

// Use the current gateway state, not the last historical error or a channel name.
export function connectionMood(state) {
  if (!state) return {id:'unknown',label:'状态未知'};
  if (state.online) return state.voiceDiagnostics?.inCall
    ? {id:'call',label:'通话中'} : {id:'online',label:'已连接'};
  if (!state.enabled) return {id:'sleep',label:'已关闭'};
  if (state.status?.startsWith('正在')) return {id:'connecting',label:'连接中'};
  return {id:'error',label:'连接异常'};
}

function setupNavigation() {
  const settings = document.querySelector('.settings');
  if (!settings) return;
  const nav = settings.querySelector('nav');
  const menu = settings.querySelector('.menu');
  const access = nav.querySelector('[href="#access"]');
  const children = document.getElementById('access-children');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const emojiSettings = document.getElementById('emoji-settings');
  function countEnabled() {
    const enabled = emojiSettings.querySelectorAll('input:checked').length;
    document.getElementById('emoji-count').textContent = '已开启 ' + enabled + '/3';
  }
  emojiSettings.addEventListener('change',countEnabled);
  window.addEventListener('pageshow',countEnabled);
  const formSection = settings.querySelector('input[name="section"]');
  const links = [...settings.querySelectorAll('nav a:not(.live), .subnav a')];
  const sections = [...settings.querySelectorAll('section[id]')];
  const panes = [...settings.querySelectorAll('[data-pane]')];
  const findPane = route => panes.find(p => p.dataset.pane === route);
  const title = section => section.querySelector('h2').textContent.trim();
  const menuOpen = open => {
    nav.classList.toggle('open',open);
    menu.setAttribute('aria-expanded',String(open));
  };
  // The marker lives inside the active link, so resizing and edit dots need no coordinates.
  // Read its current animated position first to allow rapid reversals without a jump.
  function moveMarker(link) {
    const sidebar = link.closest('nav');
    const strip = sidebar || link.parentElement;
    const className = sidebar ? 'nav-marker' : 'tab-marker';
    const marker = strip.querySelector('.'+className) || document.createElement('span');
    if (marker.parentElement === link) return;
    marker.className = className;
    marker.setAttribute('aria-hidden','true');
    const start = marker.getBoundingClientRect();
    marker.getAnimations?.().forEach(animation => animation.cancel());
    link.append(marker);
    if (reduced.matches || !start.width || !marker.animate || (sidebar && menu.offsetWidth)) return;
    const end = marker.getBoundingClientRect();
    if (!end.width) return;
    const from = 'translate(' + (start.left-end.left) + 'px,' + (start.top-end.top) + 'px) scale(' + start.width/end.width + ',' + start.height/end.height + ')';
    const duration = link === access || children.contains(link) ? 160 : 310;
    marker.animate([{transform:from},{transform:'none'}],{duration,easing:'cubic-bezier(.42,0,.22,1)'});
  }
  function showSection(route, {fold = false, keepMenu = false} = {}) {
    const pane = findPane(route);
    const section = pane?.closest('section') || sections.find(s => s.id === (route === 'binding' ? 'dm' : route))
      || document.getElementById(settings.dataset.start);
    const current = section.id;
    const expanded = !fold && ['access','dm','guild'].includes(current);
    children.inert = !expanded;
    access.setAttribute('aria-expanded', String(expanded));
    formSection.value = current;
    document.getElementById('current-page').textContent = title(section);
    for (const s of sections) s.classList.toggle('inactive', s !== section && !(current === 'dm' && s.id === 'binding'));
    for (const p of panes) {
      if (p.hidden !== (p !== pane)) p.hidden = p !== pane;
    }
    for (const link of links) {
      const selected = link.closest('nav') ? current : pane?.dataset.pane;
      if (link.hash.slice(1) === selected) {
        link.setAttribute('aria-current','location');
        moveMarker(link);
      } else link.removeAttribute('aria-current');
    }
    if (!keepMenu) menuOpen(false);
    return section;
  }
  function navigate(route, options) {
    if (location.hash !== '#' + route) history.pushState(null,'','#' + route);
    const section = showSection(route,options);
    if (!options?.keepMenu && !options?.tab) section.querySelector('h2').focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  menu.addEventListener('click', () => {
    menuOpen(!nav.classList.contains('open'));
    window.scrollTo(0,0);
  });
  settings.addEventListener('click',event => {
    const link = event.target.closest('a[href^="#"]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const parent = link === access;
    const fold = parent && access.hasAttribute('aria-current') && !children.inert;
    navigate(link.hash.slice(1),{fold,keepMenu:parent,tab:link.closest('.subnav')});
  });
  const restore = () => showSection(location.hash.slice(1));
  window.addEventListener('popstate',restore);
  window.addEventListener('hashchange',restore);
  const routeFor = el => el.closest('[data-pane]')?.dataset.pane || el.closest('section').id;
  // All pages share a form. Reveal the first failing field before native focus.
  let revealing = false;
  settings.addEventListener('invalid',event => {
    if (revealing || !event.target.closest('section')) return;
    revealing = true;
    setTimeout(() => { revealing = false; },0);
    const route = routeFor(event.target);
    const detail = event.target.closest('details');
    if (detail) detail.open = true;
    history.replaceState(null,'','#' + route);
    showSection(route);
  },true);
  restore();
  document.documentElement.classList.add('interactive');
  setupSearch(settings,routeFor,navigate);
}

function setupSearch(settings,routeFor,navigate) {
  const dialog = document.getElementById('search-dialog');
  const query = document.getElementById('query');
  const matches = document.getElementById('matches');
  const trigger = document.getElementById('find-setting');
  const aliases = {
    dmQuietMs:'防抖 等待', channelWaitMs:'防抖 等待', owner:'本人 ID 用户 私聊 私信',
    callAliases:'昵称 唤醒词 喊停',callVolume:'声音大小 音量',callNoiseFilter:'降噪 VAD',
    ttsModel:'TTS 合成', sttModel:'STT 转写',voiceMode:'直听 转写 STT',replyIntent:'Message Content Intent',
    social_activity:'Presence Intent',social_textVoice:'闭麦 文字回复',social_voiceSignals:'静音 共享屏幕',
    social_feedback:'表情反馈 感知',social_stickers:'发送贴纸 发贴纸', reactions:'表情回应',
    social_whisper:'悄悄话 私信',socialFrom:'免打扰 DND',callInterrupt:'判断模型 打断 喊停',
    bubbleRule:'分段 换行 正则',callGuest:'多人通话 好友 白名单',token:'令牌 登录'
  };
  // Only index static headings and labels, never user input, tokens or diagnostics.
  const entries = [...settings.querySelectorAll('section h2,section h3, .field > label,.check,section summary,section button:not(.limit button)')]
    .map(el => {
      const section = el.closest('section');
      const route = routeFor(el);
      const tab = [...section.querySelectorAll('.subnav a')].find(a=>a.hash === '#'+route);
      const label = (el.querySelector(':scope > span:first-child') || el).textContent.trim();
      const group = section.querySelector('h2').textContent.trim();
      const path = tab && label !== tab.textContent ? group+' / '+tab.textContent : group;
      const key = el.control?.name;
      const keywords = [aliases[key],key].filter(Boolean);
      return {el,label,route,path,keywords,index:[label,path,...keywords].join(' ').toLowerCase()};
    });
  // Match literal substrings only. Both the query and the indexed text stay out of HTML.
  function highlight(parent,text,words) {
    const lower = text.toLowerCase();
    let start = 0;
    for (let i = 0; i < text.length;) {
      const word = words.find(w=>lower.startsWith(w,i));
      if (!word) { i++; continue; }
      const mark = document.createElement('mark');
      mark.textContent = text.slice(i,i+word.length);
      parent.append(text.slice(start,i),mark);
      i += word.length;
      start = i;
    }
    parent.append(text.slice(start));
  }
  function search() {
    const term = query.value.trim().toLowerCase();
    const words = term ? term.split(/\s+/).sort((a,b)=>b.length-a.length) : [];
    const rows = entries.filter(e => !e.el.closest('.field[hidden]') && (term
      ? words.every(t=>e.index.includes(t))
      : e.el.matches('h2') || ['callVolume','social_textVoice','socialFrom'].includes(e.el.control?.name)));
    rows.sort((a,b) => Number(b.label.toLowerCase().includes(term))-Number(a.label.toLowerCase().includes(term)));
    matches.replaceChildren(...rows.map(({el,label,route,path,keywords}) => {
      const button = document.createElement('button');
      button.type = 'button';
      const hint = document.createElement('small');
      const title = document.createElement('span');
      highlight(title,label,words);
      const extra = keywords.filter(k=>words.some(w=>!(label+' '+path).toLowerCase().includes(w) && k.toLowerCase().includes(w)));
      highlight(hint,[label === path ? '打开设置页' : path,...extra].join(' · '),words);
      button.append(title,hint);
      button.addEventListener('click',() => {
        dialog.close();
        navigate(route);
        const detail = el.closest('details');
        if (detail && !detail.open) {
          // Search needs the destination to be visible and focusable immediately.
          detail.classList.add('reveal-now');
          detail.open = true;
          requestAnimationFrame(()=>detail.classList.remove('reveal-now'));
        }
        const target = el.control || el;
        if (!target.matches('input,textarea,select,button,summary')) target.tabIndex = -1;
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'center'});
        const row = el.closest('.field,.social-rule') || el;
        row.classList.add('located');
        setTimeout(()=>row.classList.remove('located'),1800);
      });
      return button;
    }));
    if (!rows.length) matches.textContent = '没找到相关设置，请换个关键词。';
    matches.scrollTop = 0;
  }
  trigger.addEventListener('click',() => {
    query.value = '';
    search();
    dialog.showModal();
    query.focus();
  });
  document.getElementById('cancel-search').addEventListener('click',()=>dialog.close());
  query.addEventListener('input',search);
  document.addEventListener('keydown',event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (!dialog.open) trigger.click();
      else query.select();
    }
  });
  dialog.addEventListener('keydown',event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && event.target === query) {
      event.preventDefault();
      matches.querySelector('button')?.click();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const buttons = [query,...matches.children];
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(buttons.indexOf(event.target)+delta+buttons.length)%buttons.length].focus();
    }
  });
}
function revealField(row, visible, previousHeight = 0) {
  if (row.hidden === !visible) return;
  row.getAnimations?.().filter(a => a.id === 'reveal-field').forEach(a => a.cancel());
  row.hidden = !visible;
  if (!visible || !row.animate || !row.offsetHeight || !document.documentElement.classList.contains('interactive') ||
      matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const height = row.offsetHeight;
  row.animate([
    {opacity:0, height:previousHeight+'px', paddingBlock:previousHeight ? getComputedStyle(row).paddingBlock : '0px', overflow:'hidden'},
    {opacity:1, height:height+'px', paddingBlock:getComputedStyle(row).paddingBlock, overflow:'hidden'}
  ], {id:'reveal-field',duration:240,easing:'cubic-bezier(.25,.65,.3,1)'});
}

function setupPickerMotion() {
  if (!CSS.supports('selector(select::picker(select))') || !CSS.supports('selector(select:open)')) return;
  // Native positioning may flip the picker above its button. Keep that edge through closing.
  document.addEventListener('focusin',event=>{
    if (!event.target.matches('option')) return;
    const select = event.target.closest('select:open');
    if (!select || event.relatedTarget?.parentElement === select) return;
    const area = getComputedStyle(select,'::picker(select)').positionArea || '';
    select.toggleAttribute('data-picker-above',/^(?:top|(?:self-|block-)?start)(?:\s|$)/.test(area));
  });
}

function setupHints() {
  // Leave the text inline without JS. Keep the trigger outside the label to avoid toggling a switch.
  const tips = document.querySelectorAll('[data-tip]');
  if (!tips.length) return;
  let active, pinned, timer;
  function close() {
    clearTimeout(timer);
    if (!active) return;
    active.button.setAttribute('aria-expanded','false');
    active.tip.hidden = true;
    active = null;
    pinned = false;
  }
  function show(button,tip) {
    clearTimeout(timer);
    if (active?.button === button) return;
    close();
    active = {button,tip};
    button.setAttribute('aria-expanded','true');
    tip.hidden = false;
    const rect = button.getBoundingClientRect();
    const left = Math.min(rect.left - 12,document.documentElement.clientWidth - tip.offsetWidth - 12);
    const top = rect.bottom + 8 + tip.offsetHeight <= window.innerHeight - 12
      ? rect.bottom + 8 : rect.top - 8 - tip.offsetHeight;
    tip.style.left = Math.max(12,left)+'px';
    tip.style.top = Math.max(12,top)+'px';
  }
  tips.forEach((tip,i)=>{
    const check = tip.previousElementSibling?.matches('label.check');
    const label = check ? tip.previousElementSibling : tip.closest('.field')?.querySelector(':scope>label');
    const input = label?.control;
    if (!input) return;
    const title = document.createElement('div');
    const button = document.createElement('button');
    title.className = check ? 'check hint-title' : 'hint-title';
    label.before(title);
    if (check) {
      input.id ||= 'setting-'+i;
      label.htmlFor = input.id;
      label.classList.remove('check');
      title.append(label,button,input);
    } else title.append(label,button);
    tip.id ||= 'tip-'+i;
    tip.className = 'setting-tip';
    tip.hidden = true;
    tip.setAttribute('role','tooltip');
    document.body.append(tip);
    const ids = new Set((input.getAttribute('aria-describedby') || '').split(' ').filter(Boolean));
    ids.add(tip.id);
    input.setAttribute('aria-describedby',[...ids].join(' '));
    button.className = 'info-button';
    button.type = 'button';
    button.setAttribute('aria-label',label.textContent.trim()+'说明');
    button.setAttribute('aria-controls',tip.id);
    button.setAttribute('aria-describedby',tip.id);
    button.setAttribute('aria-expanded','false');
    button.addEventListener('click',()=>{
      if (active?.button === button && pinned) return close();
      show(button,tip);
      pinned = true;
    });
    button.addEventListener('focus',()=>{ if (button.matches(':focus-visible')) show(button,tip); });
    button.addEventListener('pointerenter',event=>{
      if (event.pointerType === 'mouse' && !pinned) show(button,tip);
    });
    tip.addEventListener('pointerenter',()=>clearTimeout(timer));
    for (const el of [button,tip]) el.addEventListener('pointerleave',()=>{
      if (!pinned && active?.button === button) timer = setTimeout(close,160);
    });
  });
  for (const event of ['pointerdown','focusin']) document.addEventListener(event,e=>{
    if (active && !active.button.contains(e.target) && !active.tip.contains(e.target)) close();
  });
  document.addEventListener('keydown',e=>{ if (e.key === 'Escape') close(); });
  document.addEventListener('scroll',e=>{ if (e.target !== active?.tip) close(); },true);
  window.addEventListener('resize',close);
  window.addEventListener('hashchange',close);
}

function setupVoiceSettings() {
  const form = document.getElementById('discord-settings-form');
  if (!form) return;
  const {voiceMode, callChannel, callVolume, callInterrupt, callJudge, owner, sttModel, listeningModel, ttsModel} = form.elements;
  function showVolume() {
    const hot = callVolume.valueAsNumber > 100;
    const fill = (callVolume.valueAsNumber - callVolume.min) / (callVolume.max - callVolume.min);
    callVolume.style.setProperty('--fill',fill * 100 + '%');
    callVolume.toggleAttribute('data-hot',hot);
    document.getElementById('volume-warning').hidden = !hot;
    callVolume.setAttribute('aria-describedby',hot ? 'volume-help volume-warning' : 'volume-help');
    const value = callVolume.value + '%';
    document.getElementById('volume-value').value = value;
    callVolume.setAttribute('aria-valuetext',value);
    document.getElementById('volume-reset').disabled = callVolume.value === '100';
  }
  callVolume.addEventListener('input',showVolume);
  document.getElementById('volume-reset').addEventListener('click',() => {
    callVolume.value = '100';
    callVolume.dispatchEvent(new Event('input',{bubbles:true}));
  });
  showVolume();
  const error = document.getElementById('call-channel-error');
  function update() {
    let message = '';
    let rooms = [];
    try { rooms = voiceChannelIds(callChannel.value); }
    catch (cause) { message = cause.message; }
    callChannel.setCustomValidity(message);
    callChannel.setAttribute('aria-invalid', String(Boolean(message)));
    error.textContent = message;
    const smart = callInterrupt.value === 'auto';
    revealField(callJudge.closest('.field'),smart);
    callJudge.required = smart;
    const direct = voiceMode.value === 'direct';
    const show = (direct ? listeningModel : sttModel).closest('.field');
    const hide = (direct ? sttModel : listeningModel).closest('.field');
    if (!hide.hidden || show.hidden) {
      const previousHeight = hide.getBoundingClientRect().height;
      revealField(hide,false);
      revealField(show,true,previousHeight);
    }
    listeningModel.required = direct;
    sttModel.required = !direct && rooms.length > 0;
    ttsModel.required = owner.required = rooms.length > 0;
    document.getElementById('call-owner').textContent = owner.value.trim() || '尚未设置';
  }
  for (const field of [voiceMode, callChannel, callInterrupt, owner]) {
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
    if (!input.value.trim() || !input.validity.valid || document.hidden || input.closest('.inactive,[data-pane][hidden]')) return;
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
  new MutationObserver(() => refresh()).observe(input.closest('[data-pane]'),{attributes:true,attributeFilter:['hidden']});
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
  const button = bar.querySelector('.primary');
  const discard = document.getElementById('discard-edits');
  let restoring = false;
  // Keep the last field reachable even with a wrapped error message on a phone.
  const reserve = () => document.documentElement.style.setProperty('--save-height', bar.offsetHeight+'px');
  if (window.ResizeObserver) new ResizeObserver(reserve).observe(bar);
  const status = document.getElementById('save-status');
  const fields = [...form.elements].filter(el => el.name && el.type !== 'hidden' &&
    el.matches('input, select, textarea'));
  let sending = false;
  let timer;

  function originalIndex(el) {
    const index = [...el.options].findIndex(option => option.defaultSelected);
    return el.options.length ? Math.max(index,0) : -1;
  }
  function changed(el) {
    if (el.type === 'checkbox') return el.checked !== el.defaultChecked;
    if (el.tagName === 'SELECT') return el.selectedIndex !== originalIndex(el);
    return el.value !== el.defaultValue || Boolean(el.validity.badInput);
  }
  const check=document.getElementById('check-autonomy');
  check?.addEventListener('click',async()=>{
    const output=document.getElementById('autonomy-status');
    if (fields.some(changed)) { output.textContent='请先保存更改，再检查联动。'; return; }
    check.disabled=true;
    output.textContent='正在检查…';
    try {
      const response=await fetch(check.dataset.url,{method:'POST',signal:AbortSignal.timeout(10000),
        body:new URLSearchParams({revision:form.elements.revision.value})});
      output.textContent=(await response.json()).message;
    } catch { output.textContent='检查未完成，请刷新后重试。'; }
    finally { check.disabled=false; }
  });
  function render(note = '', kind = 'dirty') {
    const edits = fields.filter(changed);
    const dirty = edits.length > 0;
    const marked = new Set(), modifiedTabs = new Set();
    for (const el of edits) {
      const section = el.closest('section').id;
      marked.add(section);
      if (section === 'dm' || section === 'guild') marked.add('access');
      const pane = el.closest('[data-pane]');
      if (pane) modifiedTabs.add(pane.dataset.pane);
    }
    for (const link of document.querySelectorAll('nav a:not(.live),.subnav a')) {
      const id = link.hash.slice(1);
      const hasEdit = link.closest('nav') ? marked.has(id) : modifiedTabs.has(id);
      link.classList.toggle('edited',hasEdit);
    }
    const visible = dirty || Boolean(note);
    if (!visible) {
      bar.hidden = true;
      bar.inert = true;
      return;
    }
    bar.dataset.kind = kind;
    bar.inert = false;
    button.hidden = discard.hidden = !dirty;
    button.disabled = discard.disabled = sending || !dirty;
    status.textContent = note || edits.length + ' 项未保存';
    bar.hidden = false;
    reserve();
  }
  function update(event) {
    if (!sending && !restoring && fields.includes(event.target)) {
      clearTimeout(timer);
      render();
    }
  }
  discard.addEventListener('click', () => {
    if (sending) return;
    clearTimeout(timer);
    // Only the named controls belong to this draft. Leave route, revision,
    // preview text, independent limit forms and session bindings untouched.
    const edits = fields.filter(changed);
    restoring = true;
    try {
      for (const el of edits) {
        if (el.type === 'checkbox') el.checked = el.defaultChecked;
        else if (el.tagName === 'SELECT') el.selectedIndex = originalIndex(el);
        else el.value = el.defaultValue;
      }
      for (const el of edits) {
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
      }
    } finally { restoring = false; }
    render('已撤销本次更改','reset');
    timer = setTimeout(()=>render(),1300);
  });
  // These actions navigate away from the shared form and would discard its draft.
  for (const other of document.querySelectorAll('.limit, #binding form')) {
    other.addEventListener('submit',event => {
      if (sending || fields.some(changed)) {
        event.preventDefault();
        if (!sending) render('请先保存或重置其他更改。','error');
      }
    });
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
    render('正在保存…','pending');
    try {
      const response = await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body,signal:AbortSignal.timeout(30000)});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || '保存失败，请重试。');
      const next = new URL(result.location,location.href);
      next.hash = location.hash || next.hash;
      location.replace(next);
    } catch (error) {
      sending = false;
      form.inert = false;
      render(error.name === 'TimeoutError' ? '未确认保存结果，请刷新核对。' : (error.message || '未能确认保存结果。'),'error');
    }
  });
  const url = new URL(location.href);
  if (url.searchParams.get('saved') === '1') {
    url.searchParams.delete('saved');
    history.replaceState(history.state,'',url);
    render('已保存','saved');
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

export function roomPermissions(room) {
  if (room.kind === 'offline') return {checks:[],note:'连接 Bot 后可检查权限。'};
  if (room.kind === 'unknown') return {checks:[],warning:true,note:'找不到这个频道。请核对 ID，并确认 Bot 已加入服务器且能查看频道。'};
  if (room.kind !== 'voice') return {checks:[],warning:true,note:'请改填普通语音频道。'};
  const names = ['查看频道','连接','说话'];
  if (names.some(name=>typeof room.permissions?.[name] !== 'boolean'))
    return {checks:[],note:'权限暂时无法确认。'};
  const checks = names.map(name=>({name,ok:room.permissions[name]}));
  const missing = names.filter(name=>!room.permissions[name]);
  return {checks, warning:missing.length > 0, note:missing.length ?
    '请在 Discord 的频道权限中为 Bot 开启「' + missing.join('」「') + '」。' : ''};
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

  let lastRooms;
  function renderRooms(rooms = []) {
    const key = JSON.stringify(rooms);
    if (key === lastRooms) return;
    lastRooms = key;
    const list = document.getElementById('diag-rooms');
    function node(tag, className, text) {
      const el = document.createElement(tag);
      el.className = className;
      el.textContent = text;
      return el;
    }
    if (!rooms.length) {
      list.replaceChildren(node('li','help','尚无已保存的语音房。'));
      return;
    }
    list.replaceChildren(...rooms.map(room => {
      const row = document.createElement('li');
      row.className = 'room-check';
      const title = document.createElement('div');
      title.className = 'room-title';
      if (room.server) title.append(node('span','room-server',room.server + ' / '));
      title.append(node('strong','room-name',room.name || '语音频道'));
      row.append(title,node('code','room-id','ID ' + room.id));
      const {checks, note, warning} = roomPermissions(room);
      if (checks.length) {
        const badges = document.createElement('div');
        badges.className = 'room-permissions';
        for (const {name,ok} of checks) {
          const badge = node('span',ok ? 'allowed' : 'denied',name);
          const mark = node('b','permission-mark',ok ? '✓' : '✕');
          mark.setAttribute('aria-hidden','true');
          badge.prepend(mark);
          badge.append(node('span','sr-only',ok ? '，已允许' : '，缺少权限'));
          badges.append(badge);
        }
        row.append(badges);
      }
      if (note) row.append(node('small',warning ? 'room-warning' : 'room-note',note));
      return row;
    }));
  }

  let lastDeliveries;
  function renderDeliveries(rows = []) {
    const key = JSON.stringify(rows);
    if (key === lastDeliveries) return;
    lastDeliveries = key;
    document.getElementById('delivery-empty').hidden = rows.length > 0;
    document.getElementById('delivery-log').replaceChildren(...rows.map(row => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const result = document.createElement('strong');
      const {at, scope, format, state, confirmed, total, http, code} = row;
      const mode = {sticker:'贴纸',audio:'语音留言', fallback:'语音改发文字', reaction:'表情回应',
        text:row.reaction === 'sent' ? '表情和文字' : '文字'}[format];
      label.textContent = [new Date(at).toLocaleTimeString(), scope === 'dm' ? '私聊' : '群聊', mode].join(' · ');
      const count = total ? ' · 已确认 ' + confirmed + '/' + total + ' 段' : '';
      const complete = total > 0 && confirmed === total;
      result.textContent = {preparing:'准备中', sending:'发送中', sent:'已发送',
        failed:complete ? '回执保存失败' : '发送失败', uncertain:'结果待核对'}[state] + count;
      item.dataset.state = state;
      item.append(label, result);
      if (row.reaction === 'denied' || row.reaction === 'unconfirmed') {
        const notice = document.createElement('small');
        notice.textContent = row.reaction === 'denied' && scope === 'guild'
          ? '无法点表情，已改用文字。请检查「添加反应」和「读取消息历史」权限。'
          : '表情回应未确认，已改用文字。';
        item.append(notice);
      }
      if (state === 'failed' || state === 'uncertain') {
        const hint = document.createElement('small');
        const advice = state === 'uncertain' ? '请先到 Discord 核对，避免重复发送。'
          : complete ? '消息已发出，请检查本地存储。'
          : code === 50007 ? '请检查私信隐私设置，以及你和 Bot 是否仍在同一个服务器。'
          : http === 403 ? '请检查 Bot 能否查看频道并在此发言。'
          : http === 429 ? 'Discord 暂时限制了发送频率，请稍后再试。'
          : '请核对 Discord 中的消息和 WhaleLife 运行日志。';
        hint.textContent = [http && 'HTTP ' + http, code && '错误码 ' + code, advice].filter(Boolean).join(' · ');
        item.append(hint);
      }
      return item;
    }));
  }

  const welcome = document.querySelector('.welcome');
  function updateMood(state) {
    const {id,label} = connectionMood(state);
    if (welcome.dataset.mood !== id) {
      welcome.dataset.mood = id;
      document.getElementById('bot-mood').textContent = label;
    }
  }
  function render(state) {
    updateMood(state);
    if (status.textContent !== state.status) status.textContent = state.status;
    status.classList.toggle('online', state.online);
    const live = document.getElementById('live-status');
    live.textContent = state.online ? '已连接' : state.enabled ? '未连接' : '已关闭';
    document.querySelector('.live-dot').dataset.online = String(Boolean(state.online));
    diagnostic.querySelector('small').textContent = state.lastError ? '最近一次 · ' + state.lastError : '';
    diagnostic.hidden = !state.lastError;
    account.querySelector('code').textContent = state.account;
    account.hidden = !state.account;
    binding.form.elements.account.value = state.account;
    binding.disabled = !state.canBind;
    document.getElementById('binding-help').textContent = state.canBind ? '查看后可确认更改。' : '先连接 Bot，并保存允许私信的用户 ID。';
    renderDeliveries(state.deliveries);
    const voice = state.voiceDiagnostics || {rooms:[]};
    const show = (id, text) => {
      const el = document.getElementById(id);
      if (el.textContent !== text) el.textContent = text;
    };
    show('diag-call', voice.roomStatus || '');
    renderRooms(voice.rooms);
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
      if ((state.online || !state.enabled) && location.hash !== '#diagnostics') {
        delay = state.online && state.voiceDiagnostics && !welcome.closest('.inactive') ? 2500 : 10000;
      }
    } catch {
      if (!request.signal.aborted) {
        updateMood(null);
        document.getElementById('live-status').textContent = '状态未知';
        document.querySelector('.live-dot').dataset.online = 'false';
        if (!feedback.textContent) message(unavailable);
      }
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
  for (const id of ['diagnostics','connection']) {
    const section = document.getElementById(id);
    new MutationObserver(() => {
      if (!section.classList.contains('inactive')) schedule(0);
    }).observe(section,{attributes:true,attributeFilter:['class']});
  }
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
  const toggle = () => revealField(document.getElementById('bubble-pattern-field'),rule.value === 'custom');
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

export const appearanceScript = [voiceChannelIds,setupSearch,roomPermissions,connectionMood,revealField].map(fn=>fn.toString()+';').join('') +
  [setupVoiceSettings,setupNavigation,setupPickerMotion,setupHints,previewRoomNames,previewVoice,watchConnection,previewQuietTime,previewBubbles,watchSettingsEdits]
    .map(fn=>'document.addEventListener("DOMContentLoaded",'+fn.toString()+');').join('');
export const scriptHash = createHash('sha256').update(appearanceScript).digest('base64');

export const themeStyles = `
.topbar { display:flex; align-items:center; justify-content:space-between; gap:.7rem; padding:.55rem 0 }
.crumb { font-size:.85rem; color:var(--muted) }
.menu { display:none }
.unit input { flex:1 }
.unit span { white-space:nowrap }
:root {
  font:15px/1.6 "Inter","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif;
  color-scheme:dark; --paper:#22232b; --ink:#f3f4fa; --muted:#b4b7c8; --line:#40424f;
  --field:#1d1e26; --edge:#525564; --on:#6de0ab; --panel:#2c2e38; --sidebar:#191a21;
  --accent:#b3b5ff; --selected:#353555; --primary:#5958d6; --pressed:#4745b5;
  --toggle:#6968ec; --banner:#43447c; --banner-edge:#5e5e9b;
}
[hidden] { display:none!important }
* { scrollbar-width:thin; scrollbar-color:#525564 transparent }
::-webkit-scrollbar { width:7px; height:7px }
::-webkit-scrollbar-thumb { background:#525564; border-radius:1rem }
::-webkit-scrollbar-thumb:hover { background:#737789 }
.sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
.settings { --rail:clamp(14rem,20vw,16.5rem); display:grid; grid-template-columns:var(--rail) minmax(0,1fr);
  grid-template-rows:auto 1fr; min-height:100vh; align-items:start }
.layout { display:contents }
nav { grid-column:1; grid-row:1/3; height:100vh; height:100dvh; overflow:auto; top:0; background:var(--sidebar);
  border-right:1px solid #343641; padding:1.5rem 1rem 1rem; display:flex; flex-direction:column }
.brand { display:flex; align-items:center; gap:.82rem; padding:0 .45rem 1.4rem; border-bottom:1px solid #343641 }
.brand b { display:block; font-size:1.2rem; line-height:1.32; letter-spacing:-.02em }
.brand svg { width:2.9rem; height:2.9rem; flex:none; border-radius:1rem; padding:.25rem; background:linear-gradient(145deg,var(--toggle),var(--primary)); color:white }
.nav-title { font-size:.8rem; letter-spacing:.06em; margin:1.6rem .72rem .48rem; color:#989eb4 }
nav a { display:flex; align-items:center; gap:.8rem; width:100%; padding:.62rem .75rem; margin:.08rem 0; min-height:2.85rem;
  text-decoration:none; border-radius:.56rem; color:#c8cadd; flex:none }
nav a:hover { background:#2a2c37; color:white; text-decoration:none }
nav a { position:relative; isolation:isolate }
nav a[aria-current] { background:transparent; color:#f1f2ff; font-weight:600 }
.nav-marker { position:absolute; inset:0; border-radius:inherit; pointer-events:none; z-index:-1; transform-origin:left top; background:var(--selected) }
nav a[aria-current] svg { color:var(--accent) }
.disclosure { margin-left:auto; width:.5rem; height:.5rem; border:solid currentColor;
  border-width:0 1.5px 1.5px 0; transform:rotate(-45deg); margin-right:.25rem }
[aria-expanded=true] .disclosure { transform:rotate(45deg) }
#access-children { display:grid; grid-template-rows:1fr; flex:none; margin-left:1.3rem }
#access-children>div { min-height:0; overflow:hidden; padding-left:.55rem; border-left:1px solid var(--line) }
#access-children[inert] { grid-template-rows:0fr; opacity:0; pointer-events:none }
#access-children a:focus-visible { outline-offset:-3px }
#emoji-settings summary { display:flex; align-items:center; gap:.7rem; font-weight:650; font-size:1.08rem; list-style:none; margin:0; padding:.85rem 0 }
#emoji-settings summary::-webkit-details-marker { display:none }
#emoji-count { margin-left:auto; font-weight:500; font-size:.87rem; white-space:nowrap; font-variant-numeric:tabular-nums; color:var(--accent) }
#emoji-settings .disclosure { margin-left:0; color:var(--muted) }
#emoji-settings[open] .disclosure { transform:rotate(45deg) }
.interaction-options { border-top:1px solid var(--line) }
#diag-call { color:var(--muted); font-size:.92rem }
#diag-rooms { list-style:none; margin:.95rem 0 .5rem; padding:0 }
.room-check { border-top:1px solid var(--line); padding:1rem 0; display:grid; align-items:center; gap:.25rem 1rem; grid-template-columns:minmax(0,1fr) auto }
.room-check:last-child { padding-bottom:.5rem }
.room-title { font-size:1.04rem }
.room-server { color:#c8cbdb }
.room-name { font-weight:650 }
.room-id { grid-column:1; color:#a8aec3; font-size:.84rem; user-select:all }
.room-permissions { grid-column:2; grid-row:1/3; display:flex; flex-wrap:wrap; gap:.5rem }
.room-permissions>span { display:inline-flex; align-items:center; gap:.36rem; border-radius:.45rem; font-size:.88rem; font-weight:550; padding:.26rem .6rem }
.permission-mark { font-size:1rem; line-height:1; font-family:system-ui,sans-serif }
.allowed { color:#81e5b5; background:#213e39 }
.denied { color:#ffadae; background:#512f3a }
.room-note,.room-warning { grid-column:1/-1; margin-top:.26rem }
.room-warning { color:#ffc28c }
@media(max-width:68rem) {
  .room-check { grid-template-columns:minmax(0,1fr) }
  .room-permissions { grid-column:1; grid-row:auto; margin-top:.45rem }
}
@media(max-width:30rem) {
  .room-permissions { gap:.35rem }
  .room-permissions>span { padding:.24rem .4rem; gap:.25rem }
}
@media(prefers-reduced-motion:no-preference) {
  .interactive #access-children {
    --submenu-time:160ms;
    transition:grid-template-rows var(--submenu-time) cubic-bezier(.2,.7,.25,1), opacity 100ms ease }
  .interactive #access-children[inert] { --submenu-time:130ms }
  .interactive #access-children>div { transition:transform var(--submenu-time) cubic-bezier(.2,.7,.25,1) }
  .interactive #access-children[inert]>div { transform:translateY(-.55rem) }
  .disclosure { transition:transform 130ms ease-in-out }
  .subnav a { transition:color .2s ease-in-out }
  @supports (interpolate-size:allow-keywords) and selector(details::details-content) {
    .card::details-content, .card details::details-content {
      interpolate-size:allow-keywords; height:0; overflow:clip;
      transition:height .26s cubic-bezier(.42,0,.22,1), content-visibility .26s allow-discrete;
    }
    .card[open]::details-content, .card details[open]::details-content { height:auto }
    details.card.reveal-now::details-content, .card details.reveal-now::details-content { transition:none }
  }
}
#access-children a { font-size:.95rem; min-height:2.5rem; padding-block:.4rem }
.nav-icon { display:inline-block; width:1.25rem; height:1.25rem; flex:none; vertical-align:-.24em }
/* Animate the drawing, never its link, hit area or shortcut tile. */
.nav-icon { overflow:visible }
.nav-icon .glyph { transform-origin:12px 12px; transform-box:view-box }
.nav-icon .socket { --gesture:dc-connect .52s ease-in-out; --travel:3px }
.nav-icon .plug { --gesture:dc-connect .52s ease-in-out; --travel:-3px }
.nav-icon .pins { --gesture:dc-pins .52s ease-in-out; transform-origin:12px 15px }
.nav-icon .letter { --gesture:dc-letter .55s ease-in-out }
.nav-icon .flap { --gesture:dc-open .55s ease-in-out; transform-origin:12px 7px }
.nav-icon .dot { --gesture:dc-type .4s ease-in-out }
.nav-icon .dot:nth-child(2) { --delay:80ms }
.nav-icon .dot:nth-child(3) { --delay:160ms }
.nav-icon .hash { --gesture:dc-rock .5s ease-in-out }
.nav-icon .heart { --gesture:dc-beat .58s ease-in-out; fill:currentColor; fill-opacity:0 }
.nav-icon .echo { --gesture:dc-echo .54s ease-out; transform-origin:12px 9px }
.nav-icon .lens { --gesture:dc-scan .56s ease-in-out }
/* Keep the sky fixed to the inside of the frame and the mountain ridge. */
.nav-icon .sky {
  clip-path:polygon(4px 7px,4.6px 5.6px,6px 5px,18px 5px,19.4px 5.6px,20px 7px,
    20px 17px,16px 13px,13px 16px,9px 12px,4px 17px) view-box;
}
.nav-icon .sun { --gesture:dc-sun .88s ease-in-out; color:#ffd17c; pointer-events:none }
@supports not (clip-path:polygon(0 0,100% 0,0 100%) view-box) {
  .nav-icon .sun { --gesture:none }
}
.nav-icon .frame { --gesture:dc-expand .5s ease-in-out }
.nav-icon .chain { --gesture:dc-link .46s ease-in-out }
@keyframes dc-connect {
  36%,53% { transform:translateY(var(--travel)) }
  78% { transform:translateY(calc(var(--travel) * -.2)) }
}
@keyframes dc-pins { 10%,78% { transform:scaleY(1) } 34%,55% { transform:scaleY(0) } }
@keyframes dc-letter { 15%,74% { opacity:0 } 36%,55% { opacity:1 } }
@keyframes dc-open { 40%,53% { transform:scaleY(-.78) } 80% { transform:scaleY(1.12) } }
@keyframes dc-type { 37% { transform:translateY(-3px) } 70% { transform:translateY(.6px) } }
@keyframes dc-rock { 25% { transform:rotate(-13deg) } 57% { transform:rotate(10deg) } 80% { transform:rotate(-4deg) } }
@keyframes dc-beat {
  22% { transform:scale(1.17); fill-opacity:.35 }
  44% { transform:scale(.96); fill-opacity:0 }
  66% { transform:scale(1.12); fill-opacity:.24 }
}
@keyframes dc-echo {
  0% { transform:scale(.92,.55); opacity:0 }
  28% { opacity:1 }
  65% { opacity:.8 }
  100% { transform:scale(1.42,1.65); opacity:0 }
}
@keyframes dc-scan {
  24% { transform:translate(-1.8px,1px) rotate(-9deg) }
  60% { transform:translate(2.2px,-1px) rotate(8deg) }
  84% { transform:translateX(-.45px) }
}
@keyframes dc-sun {
  0%,100% { transform:translate(0,0); opacity:1 }
  0% { animation-timing-function:cubic-bezier(.42,0,.68,.6) }
  40% { transform:translate(12px,-5px); opacity:1 }
  44% { transform:translate(13px,-5.8px); opacity:0 }
  /* Reposition only while invisible. Both visible legs travel up and right. */
  48% { transform:translate(-4px,9px); opacity:0 }
  56% { transform:translate(-3.6px,6.5px); opacity:1; animation-timing-function:cubic-bezier(.25,.4,.28,1) }
}
@keyframes dc-expand { 38% { transform:scale(1.29) } 72% { transform:scale(.94) } }
@keyframes dc-link { 36% { transform:rotate(-14deg) scale(.84) } 68% { transform:rotate(5deg) scale(1.06) } }
@media (prefers-reduced-motion:no-preference) {
  :is(a,button):focus-visible > .nav-icon .glyph { animation:var(--gesture); animation-delay:var(--delay,0s) }
  @media (hover:hover) {
    :is(a,button):hover > .nav-icon .glyph, h2 .nav-icon:hover .glyph { animation:var(--gesture); animation-delay:var(--delay,0s) }
  }
}
.live { margin-top:auto; position:relative; font-size:.92rem; background:#25262f }
nav a:has(+.live) { margin-bottom:1.4rem }
.live b { font-weight:500 }
.live .nav-icon { margin-left:auto; width:1rem }
.live-dot { width:.63rem; height:.63rem; border-radius:50%; background:#9196ad; box-shadow:0 0 0 4px #9196ad18 }
.live-dot[data-online=true] { background:var(--on); box-shadow:0 0 0 4px #6de0ab19 }
.topbar,.panels { grid-column:2; width:100%; padding-inline:clamp(1.6rem,4.7vw,5rem) }
.topbar { position:sticky; top:0; z-index:3; background:var(--paper); grid-row:1; border-bottom:1px solid #383945;
  gap:1rem; min-height:4.2rem; justify-content:flex-start; flex-wrap:wrap }
.crumb { font-size:.95rem; white-space:nowrap }
.crumb span { color:#777d90; padding:0 .45rem }
.crumb b { color:var(--ink); font-weight:550 }
#find-setting { display:none; align-items:center; gap:.62rem; margin-left:auto; background:var(--field); border:1px solid var(--line);
  color:var(--muted); font-size:.92rem; font-weight:400; padding:.38rem .72rem; min-height:2.35rem; min-width:14rem }
.interactive #find-setting { display:flex }
#find-setting:hover { border-color:var(--accent); color:white }
kbd { margin-left:auto; font:inherit; font-size:.77rem; border:1px solid var(--line); padding:.04rem .37rem; border-radius:.3rem }
.edited::after { content:""; width:.4rem; height:.4rem; border-radius:100%; background:#f7bc70; flex:none }
.panels { grid-row:2; padding-bottom:2rem; margin-inline:auto; max-width:71rem }
section { border:0; padding:2rem 0 0 }
h2,:target>h2 { font-size:1.58rem; color:var(--ink); margin:0 0 1.35rem; letter-spacing:0; display:flex; align-items:center; gap:.65rem }
h2 .nav-icon { color:var(--accent); width:1.55rem; height:1.55rem }
h2:focus { outline:none }
.inactive { display:none }
.welcome { background:linear-gradient(105deg,var(--selected),var(--banner) 65%,var(--primary)); border:1px solid var(--banner-edge);
  display:flex; position:relative; overflow:hidden; border-radius:1rem; margin-bottom:1.25rem; padding:1.55rem 1.65rem }
.welcome>div { z-index:1; max-width:60% }
.welcome h2 { margin-bottom:.54rem }
.welcome h2 svg { display:none }
.welcome p { color:#dadbf6; font-size:.97rem }
.welcome a { color:white; display:inline-flex; gap:.4rem; align-items:center; margin-top:.88rem; text-decoration:none; font-size:.9rem }
.welcome a:hover { text-decoration:underline }
.welcome a svg { width:1.05rem }
.ocean { position:absolute; right:0; bottom:0; height:auto; width:min(47%,25rem) }
.shortcuts-title { margin:1.7rem 0 .8rem; font-size:1.05rem }
.shortcuts { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:.85rem }
.shortcuts a { text-decoration:none; color:var(--ink); background:var(--panel); border:1px solid var(--line); display:flex;
  gap:.85rem; align-items:center; padding:1.05rem; border-radius:.8rem; font-weight:600 }
.shortcuts a:hover { border-color:var(--accent); background:#323443 }
.shortcuts svg:first-child { background:#414165; color:#c6c9ff; padding:.55rem; width:2.52rem; height:2.52rem; border-radius:.67rem }
.shortcuts a:nth-child(2) svg:first-child { color:#85dcd4; background:#254744 }
.shortcuts a:nth-child(3) svg:first-child { color:#f1b2d3; background:#50374f }
.shortcuts svg:last-child { width:1rem; color:var(--muted); margin-left:auto }
.shortcuts small { display:block; font-weight:400; font-size:.84rem; margin-top:.08rem }
.subnav { display:none; border-bottom:1px solid var(--line); margin:-.45rem 0 1.25rem; gap:1.75rem }
.interactive .subnav { display:flex }
.subnav a { display:flex; align-items:center; gap:.3rem; padding:.5rem .15rem .73rem; font-weight:550; font-size:1rem;
  color:var(--muted); text-decoration:none; border-bottom:3px solid transparent; margin-bottom:-1px }
.subnav a:hover { color:white }
.subnav a { position:relative; isolation:isolate }
.subnav a[aria-current] { color:var(--accent) }
.tab-marker { position:absolute; inset:auto 0 -3px; height:3px; background:var(--accent); border-radius:2px;
  transform-origin:left center; pointer-events:none; z-index:-1 }
.notice { color:#c7cbdf; background:#303245; border-radius:.65rem; display:flex; gap:.6rem; padding:.8rem 1rem; font-size:.92rem; margin-bottom:1rem }
.notice svg { color:var(--accent); margin-top:.1rem }
.card,.limit { background:var(--panel); border:1px solid var(--line); border-radius:.88rem; padding:.4rem 1.45rem }
.card h3 { font-size:1.12rem; margin:.72rem 0 .52rem }
.card+.card, [data-pane]+[data-pane]:not([hidden]) { margin-top:1rem }
.card>.help,.card>p { margin:.55rem 0 }
.card>p:last-child,.card>div.actions:last-child { margin-bottom:.85rem }
.card>a { display:inline-block; margin:.35rem 0 .8rem; font-size:.93rem }
.check { width:100%; align-items:center; font-weight:550; padding:.74rem 0 .28rem; justify-content:space-between }
.check input { order:1; appearance:none; width:2.62rem; height:1.46rem; border-radius:1rem; margin:0; background:#64697e; padding:.19rem; cursor:pointer }
.check input::before { content:""; display:block; width:1.08rem; height:1.08rem; background:white; border-radius:50% }
.check input:checked { background:var(--toggle) }
.check input:checked::before { transform:translateX(1.16rem) }
@media(forced-colors:active) { .check input { appearance:auto } .check input::before { display:none } }
.check+.help,.check+small { display:block; margin:0 3.5rem .85rem 0; font-size:.92rem; line-height:1.65 }
.check+.help+.check,.check+.check,.help+.social-rule,.check+.field,.check+small+.field,#connection .field:first-of-type { border-top:1px solid var(--line) }
.check:last-child { padding-bottom:.85rem }
.social-rule { padding:.35rem 0 .12rem }
.social-rule+.social-rule, .social-rule+.field { border-top:1px solid var(--line) }
dialog { color:var(--ink); background:var(--panel); padding:1rem; width:min(36rem,95vw); border:1px solid var(--edge); border-radius:1rem;
  box-shadow:0 16px 56px #0007; margin:10vh auto auto; max-height:80dvh }
dialog::backdrop { background:#090a12b0 }
.query { display:flex; gap:.7rem }
.query button { flex:none }
#matches { margin-top:.8rem; overflow:auto; max-height:53dvh; font-size:.94rem }
#matches button { text-align:left; display:flex; align-items:center; justify-content:space-between; width:100%; gap:.5rem; padding:.64rem .7rem; background:transparent; font-weight:500 }
#matches button:is(:hover,:focus-visible) { background:var(--selected); outline-offset:-3px }
#matches small { font-weight:400; font-size:.83rem; text-align:right }
.located { outline:2px solid var(--accent); outline-offset:3px; border-radius:.32rem }
  #delivery-log { list-style:none; padding:0; margin:0; font-size:.92rem; font-variant-numeric:tabular-nums }
  #delivery-log li { display:flex; flex-wrap:wrap; justify-content:space-between; gap:.2rem 1rem; padding:.6rem 0; border-top:1px solid var(--line) }
  #delivery-log small { width:100%; overflow-wrap:anywhere }
  #delivery-log strong { color:var(--accent); font-weight:550 }
  #delivery-log [data-state=sent] strong { color:var(--on) }
  #delivery-log :is([data-state=failed],[data-state=uncertain]) strong { color:#ffc483 }
.field { align-items:start; grid-template-columns:minmax(7rem,1fr) minmax(0,2.2fr); margin:0; padding:1.15rem 0 }
  .quiet-hours { display:grid; gap:.45rem; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center }
  .quiet-hours input[type=time] { padding-inline:.3rem }
  .field+.field { border-top:1px solid var(--line) }
  button { border-color:transparent; border-radius:.4rem; background:#444550; color:var(--ink) }
  button:hover:enabled { background:#515361; color:white }
  button.primary { color:white; background:var(--primary) }
  button.primary:hover:enabled { background:var(--pressed) }
  section, input, select, textarea { scroll-margin-top:4.5rem }
  .limit { padding:.8rem 1rem; margin:.5rem 0 }
  .detail { margin:clamp(1rem,5vw,4rem) auto; border:1px solid var(--line); background:var(--panel); padding:1.5rem; border-radius:.7rem }
input:not([type=checkbox],[type=hidden],[type=range]),textarea,select { border-radius:.5rem }
@property --dc-retract {
  syntax:"<percentage>";
  inherits:false;
  initial-value:100%;
}
/* Keep the native form control, keyboard handling and fallback picker. */
@supports (appearance:base-select) and selector(select::picker(select)) and selector(select:open) {
  select,select::picker(select) { appearance:base-select }
  .field select { display:flex; align-items:center; justify-content:space-between; gap:.6rem; cursor:pointer; overflow-wrap:anywhere }
  select::picker-icon { content:""; width:.55rem; height:.55rem; border:solid var(--muted); border-width:0 2px 2px 0;
    transform:rotate(45deg); margin:0 .25rem .22rem 0; flex:none }
  select:open::picker-icon { transform:rotate(225deg) translate(-.14rem,-.14rem) }
  select:open { border-color:var(--accent) }
  select::picker(select) { background:#22232e; color:var(--ink); border:1px solid var(--edge); border-radius:.7rem;
    padding:.35rem; margin-block:.28rem; box-shadow:0 12px 32px #10111c70; max-height:min(20rem,50dvh);
    max-width:calc(100vw - 2rem); width:anchor-size(width); overscroll-behavior:contain }
  select option { padding:.6rem .7rem; gap:.7rem; border-radius:.43rem; font:inherit; color:#dadcec;
    white-space:normal; overflow-wrap:anywhere; cursor:pointer }
  option::checkmark { order:1; margin-left:auto; color:var(--accent); font-weight:700 }
  select option:checked { color:white; background:var(--selected) }
  select option:hover { background:#373947 }
  select option:focus-visible { outline:2px solid var(--accent); outline-offset:-2px }
  @media(prefers-reduced-motion:no-preference) {
    select::picker-icon { transition:transform .2s ease-in-out }
    /* Slide the whole drawer behind the control edge. A single distance keeps the
       mask aligned with the text on short, scrollable and interrupted transitions. */
    select::picker(select) {
      --dc-retract:100%;
      --shadow-edge:min(0px,calc(8 * var(--dc-retract) - 3rem));
      translate:0 calc(-1 * var(--dc-retract));
      clip-path:inset(calc(var(--dc-retract) + var(--shadow-edge)) var(--shadow-edge) var(--shadow-edge) round .7rem);
      transition:--dc-retract .2s cubic-bezier(.4,0,.5,1),display .2s allow-discrete,overlay .2s allow-discrete;
    }
    select[data-picker-above]::picker(select) {
      translate:0 var(--dc-retract);
      clip-path:inset(var(--shadow-edge) var(--shadow-edge) calc(var(--dc-retract) + var(--shadow-edge)) round .7rem);
    }
    select:not(:open)::picker(select) { pointer-events:none }
    select:open::picker(select) {
      --dc-retract:0%;
      transition-duration:.25s;
      transition-timing-function:cubic-bezier(.22,.68,.25,1);
    }
    @starting-style { select:open::picker(select) { --dc-retract:100% } }
  }
}
  summary { cursor:pointer; margin:.6rem 0 }
  .field>div { min-width:0 }
  .field small { line-height:1.65 }
  .field:has(+.check), .field:has(+.actions) { border-bottom:1px solid var(--line) }
  .online::before { content:""; display:inline-block; width:.55rem; height:.55rem; margin-right:.45rem; border-radius:100%; background:var(--on) }
  @media(max-width:72rem) {
    .shortcuts a { padding:.85rem; gap:.58rem }
    .shortcuts svg:last-child { display:none }
  }
  @media(max-width:67rem) {
    .shortcuts { grid-template-columns:minmax(0,1fr); gap:.55rem }
    .shortcuts svg:last-child { display:block }
    .shortcuts a { gap:.9rem }
    .field { grid-template-columns:minmax(0,1fr) }
    .field>label { padding:0 }
  }
  @media(max-width:48rem) {
    .settings { display:block }
    .topbar,.panels { padding-inline:1rem }
    .topbar { min-height:3.6rem; gap:.55rem }
    html.interactive .menu { display:inline-flex; align-items:center; font-size:.9rem; padding:.2rem .7rem; min-height:2.35rem }
    nav { position:static; height:auto; padding:.6rem 1rem; border-bottom:1px solid var(--line) }
    html.interactive nav:not(.open) { display:none }
    .brand,.nav-title { display:none }
    nav a:has(+.live) { margin-bottom:.4rem }
    .welcome { padding:1.15rem }
    section { padding-top:1.4rem }
    .card,.limit { padding:.45rem 1rem }
    .subnav { gap:1.25rem }
    .check+.help,.check+small { margin-right:0 }
  }
  @media(max-width:35rem) {
    .detail { margin:1rem }
    #find-setting { min-width:auto; padding:.4rem .55rem }
    #find-setting kbd { display:none }
    .subnav { flex-wrap:wrap; column-gap:1rem }
    .subnav a { font-size:.92rem; padding-inline:0 }
    #social .subnav { display:grid; grid-template-columns:repeat(2,1fr); gap:.35rem; border:none }
    #social .subnav a { justify-content:center; border:0; border-radius:.4rem; background:var(--panel); padding:.48rem 0 }
    #social .subnav a[aria-current] { color:white }
    #social .subnav { position:relative; isolation:isolate }
    #social .subnav a { isolation:auto; background:transparent }
    #social .subnav a::before { content:""; position:absolute; inset:0; background:var(--panel); border-radius:.4rem; z-index:-2 }
    #social .tab-marker { inset:0; height:auto; border-radius:.4rem; background:var(--selected) }
    .welcome>div { max-width:100% }
    .welcome p { max-width:11em }
    .ocean { width:58%; right:-4%; bottom:12% }
    .check input { font-size:1rem }
    h2 { font-size:1.38rem }
    .field,.limit,.card { min-width:0 }
    .volume-control button { white-space:nowrap }
    .quiet-hours { grid-template-columns:minmax(0,1fr); gap:.18rem }
    #matches button { flex-direction:column; align-items:flex-start; gap:0 }
    #matches small { text-align:left }
  }
  @media(max-width:26rem) {
    #find-setting span { display:none }
    .welcome p { display:none }
    .welcome a { font-size:.8rem }
    .welcome a svg { display:none }
    .ocean { width:51%; bottom:0 }
    .panels,.topbar { padding-inline:.8rem }
    .subnav { gap:.78rem }
    .subnav a { font-size:.86rem }
  }
/* The whale follows the last confirmed gateway and voice states. */
.welcome-title { display:flex; align-items:center; gap:.75rem; flex-wrap:wrap; margin-bottom:.54rem }
.welcome-title h2 { margin:0 }
#bot-mood { display:inline-flex; align-items:center; gap:.42rem; border-radius:1rem; font-weight:550;
  color:#dbdafa; background:#16193769; font-size:.82rem; padding:.15rem .6rem; white-space:nowrap }
#bot-mood::before { content:""; width:.46rem; height:.46rem; border-radius:50%; background:currentColor }
[data-mood=online] #bot-mood,[data-mood=call] #bot-mood { color:#8aefc0 }
[data-mood=error] #bot-mood { color:#ffca9b }
[data-mood=connecting] #bot-mood { color:#c6e6ff }
.ocean :is(.zzz,.foam,.sleep-eyes,.alert-sign) { display:none }
.ocean .signal { opacity:.68 }
[data-mood=sleep] :is(.whale-eyes,.signal), [data-mood=error] .signal, [data-mood=connecting] .signal { display:none }
[data-mood=sleep] :is(.sleep-eyes,.zzz),[data-mood=connecting] .foam,[data-mood=error] .alert-sign { display:inline }
[data-mood=sleep] .swimmer { transform:translateY(5px) rotate(4deg); transform-origin:226px 80px }
[data-mood=call] .signal { opacity:1; stroke:#a9ffde }
@keyframes swim {
  0%,100% { transform:translate(0,2px) rotate(0deg) }
  46% { transform:translate(-2px,-4px) rotate(-1.7deg) }
  83% { transform:translate(.7px,1px) rotate(.8deg) }
}
@keyframes blink { 0%,42%,47%,100% { transform:scaleY(1) } 44%,45% { transform:scaleY(.13) } }
@keyframes rise { 0% { transform:translateY(8px) scale(.6); opacity:0 } 18%,60% { opacity:1 } 100% { transform:translate(5px,-38px) scale(1.15); opacity:0 } }
@keyframes wave { 0%,100% { transform:scaleY(.38) } 35% { transform:scaleY(1.12) } 68% { transform:scaleY(.65) } }
@keyframes doze { 0%,100% { opacity:.6; transform:translateY(2px) } 50% { opacity:1; transform:translateY(-4px) } }
@media(prefers-reduced-motion:no-preference) {
  [data-mood=online] .swimmer,[data-mood=call] .swimmer,[data-mood=connecting] .swimmer { transform-origin:226px 80px; animation:swim 4.6s ease-in-out infinite }
  [data-mood=online] .whale-eyes,[data-mood=call] .whale-eyes { transform-origin:199px 78px; animation:blink 5.3s ease-in-out infinite }
  .zzz { animation:doze 3.5s ease-in-out infinite }
  .foam circle { transform-origin:center; transform-box:fill-box; animation:rise 2.65s ease-in-out infinite }
  .foam circle:nth-child(2) { animation-delay:-1.65s }
  .foam circle:nth-child(3) { animation-delay:-.85s }
  [data-mood=call] .signal path { transform-origin:0 80px; animation:wave 1.1s ease-in-out infinite }
  [data-mood=call] .signal path:nth-child(even) { animation-delay:-.43s; animation-duration:.92s }
  [data-mood=call] .signal path:nth-child(3n) { animation-delay:-.75s; animation-duration:1.32s }
  [data-mood=call] .signal path:nth-child(5) { animation-delay:-.26s }
}
/* Save controls stay in the content column, outside the sticky header. */
.save-bar { display:flex; align-items:center; gap:.7rem; position:fixed; z-index:6; left:var(--rail);
  right:0; margin-inline:auto; bottom:calc(1.15rem + env(safe-area-inset-bottom));
  width:min(calc(100% - var(--rail) - 3rem),57rem); border:1px solid #505261; border-radius:.88rem;
  background:#17181f; color:var(--ink); padding:.7rem .8rem .7rem 1.1rem; box-shadow:0 9px 30px #0f101768,0 1px 5px #0003 }
#save-status { flex:1; font-size:.95rem; max-height:30dvh; overflow:auto; overflow-wrap:anywhere }
.save-bar button { flex:none; white-space:nowrap; min-height:2.6rem; padding:.4rem .98rem; border-radius:.55rem }
#discard-edits { background:transparent; color:#cdd0e2 }
#discard-edits:hover:enabled { background:#313341; color:white }
.save-bar .primary:disabled { background:#383953; color:#c3c5da }
.save-symbol { flex:none; width:.6rem; height:.6rem; border-radius:50%; background:#f5bc76; box-shadow:0 0 0 4px #f5bc761a; margin:.2rem .16rem }
[data-kind=pending] .save-symbol { width:1.12rem; height:1.12rem; background:none; box-shadow:none; border:2px solid #515270; border-top-color:#d4d4ff }
[data-kind=error] .save-symbol { background:#ff838b; box-shadow:0 0 0 4px #ff838b1a }
[data-kind=error] #save-status { color:#ffbabe }
.save-bar:is([data-kind=saved],[data-kind=reset]) { width:fit-content; padding:.8rem 1.3rem; border-color:#436455; color:#9ef1cb }
.save-bar:is([data-kind=saved],[data-kind=reset]) .save-symbol { margin:0; width:1.25rem; height:1.25rem; background:var(--on); box-shadow:none; display:grid; place-items:center }
.save-bar:is([data-kind=saved],[data-kind=reset]) .save-symbol::before { content:""; width:.58rem; height:.3rem; border:solid #173d32; border-width:0 0 2px 2px; transform:translateY(-1px) rotate(-45deg) }
html { scroll-padding-bottom:calc(var(--save-height,0px) + 2rem) }
.settings .panels { padding-bottom:calc(2.6rem + env(safe-area-inset-bottom) + var(--save-height,0px)) }
@keyframes spin { to { transform:rotate(1turn) } }
@keyframes panel-enter { from { opacity:.25; transform:translateY(7px) } to { opacity:1; transform:translateY(0) } }
@keyframes tick { from { transform:scale(.65) } 65% { transform:scale(1.13) } to { transform:scale(1) } }
@media(prefers-reduced-motion:no-preference) {
  [data-kind=pending] .save-symbol { animation:spin .85s linear infinite }
  [data-kind=saved] .save-symbol { animation:tick .35s ease-out }
  .save-bar { transition:transform .28s cubic-bezier(.2,.7,.25,1),opacity .2s ease,display .28s allow-discrete }
  .save-bar[hidden] { opacity:0; transform:translateY(calc(100% + 2rem)) }
  @starting-style { .save-bar:not([hidden]) { opacity:0; transform:translateY(calc(100% + 2rem)) } }
  .interactive section:not(.inactive):not(:has([data-pane])), .interactive [data-pane]:not([hidden]) { animation:panel-enter .23s cubic-bezier(.2,.7,.25,1) }
  .check input { transition:background-color .18s ease }
  .check input::before { transition:transform .21s cubic-bezier(.24,.75,.26,1.24),width .13s ease }
  .check:active input:enabled::before { width:1.35rem; border-radius:2rem }
  .check:active input:checked:enabled::before { transform:translateX(.89rem) }
  button { transition:scale .14s ease-out,background-color .16s ease-out }
  button:enabled:active { scale:.965 }
  .field :is(input:not([type=range]),textarea,select),.limit input,#query { transition:border-color .18s,box-shadow .18s }
}
.field :is(input:not([type=range]),textarea,select):focus,.limit input:focus,#query:focus {
  border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent); outline:1px solid var(--accent); outline-offset:0 }
@media(max-width:48rem) {
  .settings { --rail:0px }
  .save-bar { width:calc(100% - 1.5rem); gap:.45rem; padding:.6rem .65rem; bottom:calc(.65rem + env(safe-area-inset-bottom)) }
  .save-bar button { padding:.4rem .75rem }
}
@media(max-width:30rem) {
  #save-status { font-size:.88rem }
  .save-bar button { padding:.36rem .62rem; font-size:.9rem }
  .save-bar[data-kind=error] { flex-wrap:wrap; justify-content:flex-end }
  .save-bar[data-kind=error] #save-status { min-width:calc(100% - 2rem) }
  .welcome-title { gap:.35rem }
  .welcome-title h2 { font-size:1.25rem }
  #bot-mood { padding:.1rem .4rem; font-size:.77rem }
}

#matches mark { background:var(--accent); color:#171821; border-radius:.19rem }
.hint-title { display:flex; gap:.2rem; align-items:center; justify-content:flex-start }
.field .hint-title { font-weight:600; min-height:2.75rem }
.check.hint-title { cursor:default }
.check.hint-title input { margin-left:auto }
.check.hint-title label { cursor:pointer }
button.info-button { flex:none; display:grid; place-items:center; width:1.9rem; min-height:1.9rem;
  padding:0; border:none; background:transparent; border-radius:50%; color:var(--muted) }
button.info-button::before { content:"i"; font:bold .79rem/1.04 Arial,sans-serif; border:1.4px solid;
  border-radius:50%; width:.85rem; height:.85rem; text-align:center }
button.info-button:is(:hover:enabled,[aria-expanded=true]) { color:var(--accent); background:var(--selected) }
.setting-tip { position:fixed; z-index:12; width:min(21rem,calc(100vw - 24px)); margin:0; padding:.74rem .9rem;
  max-height:45dvh; overflow:auto; font-size:.92rem; line-height:1.65; color:var(--ink); background:#15161e;
  border:1px solid var(--edge); border-radius:.68rem; box-shadow:0 6px 22px #08081066 }
#volume-warning,#callVolume[data-hot]+output { color:#ffb474 }
@media(forced-colors:none) {
  .interactive #callVolume { appearance:none; border:0; padding:0; --thumb:var(--accent);
    --track:linear-gradient(to right,var(--accent) var(--fill),var(--edge) var(--fill));
    background:var(--track) center/100% .42rem no-repeat }
  .interactive #callVolume[data-hot] { --thumb:#ffad66;
    --track:linear-gradient(to right,var(--accent) 37%,var(--thumb) var(--fill),var(--edge) var(--fill)) }
  #callVolume::-webkit-slider-thumb { appearance:none; width:1.12rem; height:1.12rem; border-radius:50%;
    background:var(--thumb); box-shadow:0 1px 4px #1116 }
  #callVolume::-moz-range-thumb { width:1.12rem; height:1.12rem; border-radius:50%; border:none;
    background:var(--thumb); box-shadow:0 1px 4px #1116 }
}
@media(prefers-reduced-motion:no-preference) {
  .live-dot[data-online=true],.online::before,:is([data-mood=online],[data-mood=call]) #bot-mood::before {
    animation:dc-breathe 3.6s ease-in-out infinite }
}
@keyframes dc-breathe {
  0%,100% { box-shadow:0 0 0 2px #6de0ab14 }
  50% { box-shadow:0 0 10px 5px #6de0ab38 }
}
@media(max-width:67rem) { .field .hint-title { min-height:0 } }
@media(max-width:35rem) {
  .crumb { font-size:0; overflow:hidden; text-overflow:ellipsis }
  .crumb span { display:none }
  .crumb b { font-size:.93rem }
}
@media(pointer:coarse) { button.info-button { width:2.32rem; min-height:2.32rem } }
`;
