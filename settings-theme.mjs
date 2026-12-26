/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { setupSupport, connectionSummary } from './support.mjs';
import { setupGuests, guestStyles } from './settings-guests.mjs';
import { ui, browserLabels } from './locale.mjs';
import { channelIds, channelEdits, setupChannelPicker, setupReview, suggestedChanges, setupSuggestions, dialogStyles } from './settings-dialogs.mjs';
import { setupChannelHub, channelRows, channelStyles } from './settings-channels.mjs';
import { voiceChannelIds } from './voice-channels.mjs';
import { createHash } from 'node:crypto';

// Use the current gateway state, not the last historical error or a channel name.
export function connectionMood(state) {
  if (!state) return {id:'unknown',label:ui('状态未知')};
  if (state.online) return state.voiceDiagnostics?.inCall
    ? {id:'call',label:ui('通话中')} : {id:'online',label:ui('已连接')};
  if (!state.enabled) return {id:'sleep',label:ui('已关闭')};
  if (state.status?.startsWith('正在') || /^(Connecting|Retrying|Reconnecting)/.test(state.status)) return {id:'connecting',label:ui('连接中')};
  return {id:'error',label:ui('连接异常')};
}

function setupWhale() {
  const whale = document.querySelector('.brand-whale');
  if (!whale) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // Finish a short pass over the logo even when the pointer has already left.
  whale.addEventListener('pointerenter', () => {
    if (!reduced.matches) whale.setAttribute('data-splash','');
  });
  function finish(event) {
    if (event.animationName === 'dc-surface') whale.removeAttribute('data-splash');
  }
  whale.addEventListener('animationend',finish);
  whale.addEventListener('animationcancel',finish);
  // A preference change before the first frame may not emit animationcancel.
  reduced.addEventListener('change', () => {
    if (reduced.matches) whale.removeAttribute('data-splash');
  });
}

function setupNavigation() {
  const settings = document.querySelector('.settings');
  if (!settings) return;
  const nav = settings.querySelector('nav');
  const menu = settings.querySelector('.menu');
  const access = nav.querySelector('[href="#access"]');
  const children = document.getElementById('access-children');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  for (const id of ['emoji-settings','call-tools']) {
    const group = document.getElementById(id);
    const count = group.querySelector('summary small');
    if (count.hasAttribute('data-unavailable')) continue;
    const items = [...group.querySelectorAll('input[type=checkbox]')];
    const update = ()=>{ count.textContent = ui('已开启 ')+items.filter(item=>item.checked).length+'/'+items.length; };
    group.addEventListener('change',update);
    window.addEventListener('pageshow',update);
    update();
  }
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
  let activePane;
  function showSection(route, {fold = false, keepMenu = false} = {}) {
    const pane = findPane(route === 'channel-check' ? 'channel-hub' : route);
    const section = pane?.closest('section') || sections.find(s => s.id === (route === 'binding' ? 'dm' : route))
      || document.getElementById(settings.dataset.start);
    const current = section.id;
    const expanded = !fold && ['access','dm','guild'].includes(current);
    children.inert = !expanded;
    access.setAttribute('aria-expanded', String(expanded));
    formSection.value = current;
    // Each model has an independent POST form, kept outside the shared settings form.
    document.getElementById('image-limits').hidden = route !== 'image-limits';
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
    const destination = pane || section;
    if (destination !== activePane) {
      activePane = destination;
      document.dispatchEvent(new Event('discord-pane'));
    }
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
    const key = link.dataset.setupLink;
    if (key && key !== 'callChannel') {
      const fields = document.getElementById('discord-settings-form').elements;
      const target = key === 'input' ? (fields.voiceMode.value === 'direct' ? fields.listeningModel : fields.sttModel) : fields[key];
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'center'});
    }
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

// Do not switch a user's mode or consent in order to reveal a search result.
function searchPrerequisite(el) {
  const fields = document.getElementById('discord-settings-form').elements;
  const needs = (target,note)=>({target,note});
  if (el.closest('#presence-options') && !fields.social_presenceEnabled.checked)
    return needs(fields.social_presenceEnabled,ui('需先开启状态感知'));
  if (el.control?.name==='social_groupActivity' && !fields.social_activity.checked)
    return needs(fields.social_activity,ui('需先开启我的在线状态和游戏'));
  if (el.closest('#listening-options') && fields.companionMode.value === 'quiet')
    return needs(fields.companionMode,ui('当前为安静陪伴，切换到正常聊天或主动陪伴后可用'));
  if (el.closest('#listening-gestures') && !fields.social_naturalListening.checked && fields.groupResponse.value!=='natural')
    return needs(fields.social_naturalListening,ui('需先开启自然倾听'));
  if (el.closest('#topic-delay') && fields.companionMode.value !== 'active')
    return needs(fields.companionMode,ui('选择主动陪伴后可设置等待时间'));
  if (el.closest('#vision-options,#vision-extra') && fields.imageMode.value === 'off')
    return needs(fields.imageMode,ui('图片识别已关闭，请先选择处理方式'));
  if (el.closest('#dm-timing') && !fields.dmDebounce.checked)
    return needs(fields.dmDebounce,ui('需先开启「等我说完再回」'));
  if (el.closest('.field[hidden],.field[inert]')) {
    switch (el.control?.name) {
      case 'callJudge': return needs(fields.callInterrupt,ui('选择自主判断后可用'));
      case 'listeningModel': return needs(fields.voiceMode,ui('选择原声直听后可用'));
      case 'sttModel': return needs(fields.voiceMode,ui('选择语音转写后可用'));
      case 'bubblePattern': return needs(fields.bubbleRule,ui('选择自定义正则后可用'));
    }
  }
}

function setupSearch(settings,routeFor,navigate) {
  const dialog = document.getElementById('search-dialog');
  const query = document.getElementById('query');
  const matches = document.getElementById('matches');
  const trigger = document.getElementById('find-setting');
  const aliases = {
    'reconnect-form':ui('重新登录 重连 重登 断线'), 'image-limits':ui('各模型单图上限 图片大小 图片限制 超限 MiB'),
    'proactive-heading':ui('主动参与 自主参与 主动搭话 群聊 气泡'),
    'voice-rooms':ui('语音房 语音通话 通话准备'), 'channel-voice':ui('语音房 语音频道 房间 白名单'),
    imageTimeout:ui('识图超时 图片超时'), imageReasoning:ui('思考模式 推理'), imageModel:ui('识图模型 看图'),
    social_callHistory:ui('查聊天记录 翻历史'),social_callWait:ui('等候 等我'),social_callLeave:ui('道别 离开 挂断'),
    channels:ui('群聊 文字频道 白名单 服务器'), socialChannels:ui('自主参与'),callChannel:ui('语音房 白名单'),
    groupResponse:ui('自然参与 自然倾听 叫我再回应 叫名字 叫到她的名字才回应 点名 每句都回应'),
    social_naturalListening:ui('附和 接话 倾听'),
    companionMode:ui('语音陪伴模式 主动找话题 安静时主动搭话 主动陪伴 等待时间 安静陪伴 正常聊天'),
    dmQuietMs:ui('防抖 等待'), channelWaitMs:ui('防抖 等待'), owner:ui('本人 ID 用户 私聊 私信'),
    callAliases:ui('昵称 唤醒词 喊停'),callVolume:ui('声音大小 音量'),callNoiseFilter:ui('降噪 VAD'),
    ttsModel:ui('TTS 合成'), sttModel:ui('STT 转写'),voiceMode:ui('直听 转写 STT'),replyIntent:'Message Content Intent',
    social_presenceEnabled:'Presence Intent',social_activity:'Presence Intent',social_groupActivity:'Presence Intent',social_publicGuestGames:'Presence Intent',social_textVoice:ui('闭麦 文字回复'),social_voiceSignals:ui('静音 共享屏幕'),
    social_feedback:ui('表情反馈 感知'),social_stickers:ui('发送贴纸 发贴纸'), reactions:ui('表情回应'),
    social_callInvite:ui('通话邀请 语音邀请 邀请 接听 私信 打电话'),social_callWrite:ui('打字 文字 链接 代码'),social_whisper:ui('悄悄话 私信'),socialFrom:ui('免打扰 DND'),callInterrupt:ui('判断模型 打断 喊停'),
    bubbleRule:ui('分段 换行 正则'),callGuest:ui('多人通话 好友 白名单'),token:ui('令牌 登录')
  };
  // Only index static headings and labels, never user input, tokens or diagnostics.
  const entries = [...settings.querySelectorAll('section h2,section h3,section .subnav a, .field > label,.check,section summary,section button:not(.limit button)')]
    .filter(el=>!el.closest('#first-guide,#voice-suggestion,#response-tabs'))
    .map(el => {
      const section = el.closest('section');
      const isTab = el.matches('.subnav a');
      const route = isTab ? el.hash.slice(1) : routeFor(el);
      const tab = [...section.querySelectorAll('.subnav a')].find(a=>a.hash === '#'+route);
      const label = (el.querySelector(':scope > span:first-child') || el).textContent.trim() || el.getAttribute('aria-label') || '';
      const group = section.querySelector('h2').textContent.trim();
      const path = tab && label !== tab.textContent ? group+' / '+tab.textContent : group;
      const key = el.control?.name;
      const alias = aliases[key || (isTab ? route : el.id || el.form?.id)];
      const navLabel = el.matches('h2') ? settings.querySelector('nav a[href="#'+section.id+'"]')?.textContent.trim() : '';
      const keywords = [alias,key,navLabel].filter(Boolean);
      return {el,label,route,path,alias,index:[label,path,...keywords].join(' ').toLowerCase()};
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
    const rows = entries.filter(e => !e.el.hidden && (term
      ? words.every(t=>e.index.includes(t))
      : e.el.matches('h2') || ['callVolume','social_textVoice','socialFrom'].includes(e.el.control?.name)));
    function rank(entry) {
      const label = entry.label.toLowerCase();
      const order = label === term ? 0 : label.includes(term) ? 1 : entry.alias?.toLowerCase().includes(term) ? 2 : 3;
      return order + (entry.el.closest('.hub-manual') ? 4 : 0);
    }
    if (term) rows.sort((a,b)=>rank(a)-rank(b));
    matches.replaceChildren(...rows.map(({el,label,route,path,alias}) => {
      const prerequisite = searchPrerequisite(el);
      const button = document.createElement('button');
      button.type = 'button';
      const hint = document.createElement('small');
      const title = document.createElement('span');
      highlight(title,label,words);
      const extra = (alias || '').split(' ').filter(k=>words.some(w=>!(label+' '+path).toLowerCase().includes(w) && k.toLowerCase().includes(w)));
      highlight(hint,[label === path ? ui('打开设置页') : path,...extra].join(' · '),words);
      if (prerequisite) {
        const why = document.createElement('small');
        why.className = 'search-condition';
        why.textContent = prerequisite.note;
        title.append(why);
      }
      button.append(title,hint);
      button.addEventListener('click',() => {
        dialog.close();
        navigate(route);
        const destination = prerequisite?.target || el;
        const detail = destination.closest('details');
        if (detail && !detail.open) {
          // Search needs the destination to be visible and focusable immediately.
          detail.classList.add('reveal-now');
          detail.open = true;
          requestAnimationFrame(()=>detail.classList.remove('reveal-now'));
        }
        const control = destination.control || destination;
        const target = control.id==='groupResponse' && control.hidden
          ? document.querySelector('#response-tabs [aria-checked=true]') : control;
        if (!target.matches('input,textarea,select,button,summary,a')) target.tabIndex = -1;
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'center'});
        const row = destination.closest('.field,.social-rule') || destination;
        row.classList.add('located');
        setTimeout(()=>row.classList.remove('located'),1800);
      });
      return button;
    }));
    if (!rows.length) matches.textContent = ui('没找到相关设置，请换个关键词。');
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
      if (!dialog.open && document.querySelector('dialog[open]')) return;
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
  let active, pinned, timer, leaving;
  function finishExit() {
    if (!leaving) return;
    const {tip,animation} = leaving;
    leaving = null;
    animation.onfinish = null;
    animation.cancel();
    tip.hidden = true;
    tip.inert = false;
  }
  function close() {
    clearTimeout(timer);
    if (!active) return;
    const {button,tip} = active;
    button.setAttribute('aria-expanded','false');
    active = null;
    pinned = false;
    if (!tip.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      tip.hidden = true;
      return;
    }
    // Let the bubble contract toward its trigger before it fades. It no longer blocks clicks.
    const {opacity,transform} = getComputedStyle(tip);
    tip.inert = true;
    const animation = tip.animate([
      {opacity,transform}, {opacity,offset:.32}, {opacity:0,transform:'scale(.94)'}
    ],{id:'tip-exit',duration:120,easing:'ease-out',fill:'both'});
    leaving = {tip,animation};
    animation.onfinish = ()=>{ if (leaving?.animation === animation) finishExit(); };
  }
  function show(button,tip) {
    clearTimeout(timer);
    if (active?.button === button) return;
    close();
    // A new hint supersedes the old one, even during its exit animation.
    finishExit();
    active = {button,tip};
    button.setAttribute('aria-expanded','true');
    tip.hidden = false;
    const rect = button.getBoundingClientRect();
    const left = Math.max(12,Math.min(rect.left - 12,document.documentElement.clientWidth - tip.offsetWidth - 12));
    const below = rect.bottom + 8 + tip.offsetHeight <= window.innerHeight - 12;
    const top = below ? rect.bottom + 8 : rect.top - 8 - tip.offsetHeight;
    tip.style.left = left+'px';
    tip.style.top = Math.max(12,top)+'px';
    tip.style.transformOrigin = (rect.left + rect.width / 2 - left)+'px '+(below ? 'top' : 'bottom');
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
    button.setAttribute('aria-label',label.textContent.trim()+ui('说明'));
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

function setupVolume(callVolume) {
  const slider = callVolume.parentElement;
  const readout = slider.querySelector('#volume-value');
  const min = Number(callVolume.min), max = Number(callVolume.max);
  slider.style.setProperty('--unity',String((100 - min) / (max - min)));
  // Keep the native range in control of dragging, keyboard input and form submission.
  // The thumb travels between two half-diameter insets, even at the endpoints.
  let dragging = null;
  function hover(event) {
    if (event.pointerType === 'touch' || dragging !== null) return;
    const box = callVolume.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(slider).getPropertyValue('--knob')) / 2;
    const center = box.left + radius + (box.width - 2 * radius) * Number(slider.style.getPropertyValue('--ratio'));
    const distance = Math.hypot(event.clientX - center, event.clientY - box.top - box.height / 2);
    slider.toggleAttribute('data-thumb',distance <= radius + 2);
  }
  function clear() {
    dragging = null;
    slider.removeAttribute('data-drag');
    slider.removeAttribute('data-thumb');
  }
  callVolume.addEventListener('pointerenter',hover);
  callVolume.addEventListener('pointermove',hover);
  callVolume.addEventListener('pointerleave',() => slider.removeAttribute('data-thumb'));
  callVolume.addEventListener('pointerdown',event => {
    if (!event.isPrimary || event.button !== 0) return;
    dragging = event.pointerId;
    slider.setAttribute('data-drag','');
  });
  window.addEventListener('pointerup',event => {
    if (dragging !== event.pointerId) return;
    clear();
    hover(event);
  });
  window.addEventListener('pointercancel',event => {
    if (dragging === event.pointerId) clear();
  });
  window.addEventListener('blur',clear);
  callVolume.addEventListener('blur',clear);
  function showVolume() {
    const volume = callVolume.valueAsNumber;
    const hot = volume > 100;
    // The pink stop is halfway between unity and maximum, just like the CSS gradient.
    const boost = 2 * Math.max(0, volume - 100) / (max - 100);
    const mix = boost > 1 ? boost - 1 : boost;
    slider.style.setProperty('--ratio',String((volume - min) / (max - min)));
    slider.style.setProperty('--mix',mix * 100 + '%');
    callVolume.toggleAttribute('data-upper',boost > 1);
    document.getElementById('volume-warning').hidden = !hot;
    callVolume.setAttribute('aria-describedby',hot ? 'volume-help volume-warning' : 'volume-help');
    const value = callVolume.value + '%';
    readout.value = value;
    callVolume.setAttribute('aria-valuetext',value);
    document.getElementById('volume-reset').disabled = callVolume.value === '100';
  }
  callVolume.addEventListener('input',showVolume);
  document.getElementById('volume-reset').addEventListener('click',() => {
    callVolume.value = '100';
    callVolume.dispatchEvent(new Event('input',{bubbles:true}));
  });
  showVolume();
}

// Keep the select as the source of truth for draft review, undo and form submission.
function responseTabs(select) {
  const tabs=document.getElementById('response-tabs');
  const buttons=[...select.options].map((option,i)=>{
    const button=document.createElement('button');
    button.type='button';
    button.textContent=option.textContent;
    button.setAttribute('role','radio');
    button.addEventListener('click',()=>{
      if (select.selectedIndex===i) return;
      select.selectedIndex=i;
      select.dispatchEvent(new Event('input',{bubbles:true}));
      select.dispatchEvent(new Event('change',{bubbles:true}));
    });
    button.addEventListener('keydown',event=>{
      const index={Home:0,End:buttons.length-1,ArrowLeft:i-1,ArrowUp:i-1,ArrowRight:i+1,ArrowDown:i+1}[event.key];
      if (!Number.isInteger(index)) return;
      event.preventDefault();
      const next=buttons[(index+buttons.length)%buttons.length];
      next.focus();
      next.click();
    });
    return button;
  });
  tabs.replaceChildren(...buttons);
  select.hidden=true;
  tabs.hidden=false;
  document.getElementById('response-label').addEventListener('click',()=>buttons[select.selectedIndex].focus());
  function sync() {
    tabs.style.setProperty('--choice',select.selectedIndex);
    buttons.forEach((button,i)=>{
      button.tabIndex=i===select.selectedIndex ? 0 : -1;
      button.setAttribute('aria-checked',String(i===select.selectedIndex));
    });
  }
  select.addEventListener('input',sync);
  sync();
}

export function setupCompanionMode() {
  const mode = document.getElementById('companionMode');
  if (!mode) return;
  const delay = document.getElementById('callTopicSeconds');
  const help = document.getElementById('companion-help');
  const listening = document.querySelector('[name="social_naturalListening"]');
  const gestures = document.querySelector('[name="social_callGestures"]');
  const response=document.getElementById('groupResponse');
  responseTabs(response);
  const summaries = document.querySelectorAll('[data-group-response]');
  const cost = document.getElementById('listening-cost');
  const presence = document.querySelector('[name="social_presenceEnabled"]');
  const options = document.getElementById('presence-options');
  presence.setAttribute('aria-controls',options.id);
  function syncPresence() {
    presence.setAttribute('aria-expanded',String(presence.checked));
    foldOptions(options,presence.checked);
  }
  presence.addEventListener('input',syncPresence);
  syncPresence();
  const activity = document.querySelector('[name="social_activity"]');
  const group = document.querySelector('[name="social_groupActivity"]');
  function syncActivity() {
    group.disabled=!activity.checked;
    if (!activity.checked) group.checked=false;
  }
  activity.addEventListener('input',syncActivity);
  syncActivity();
  const descriptions = {
    quiet:ui('等你叫她的名字再回应，也能接着回答短时追问。仍会识别语音，不会主动找话题。'),
    normal:ui('你说话时她可以回应。安静下来后，她会等你再开口。'),
    active:ui('聊天中可以自然接话。普通回复结束后，大家都安静下来时，她还可以考虑要不要再聊一句。')
  };
  function update() {
    const active = mode.value === 'active';
    const quiet = mode.value === 'quiet';
    const natural=response.value==='natural' || listening.checked;
    const summary = quiet ? ui('安静陪伴优先，等你叫她或接着追问。')
      : response.value==='name' ? ui('多人通话时优先等点名，也能接着追问。')
      : response.value==='natural' ? ui('多人通话时，她会按人格和现场情况决定是否接话。')
      : ui('多人通话时，每轮有效发言都会尝试触发回复。');
    for (const el of summaries) el.textContent = summary;
    document.getElementById('response-help').textContent = {
      natural:ui('推荐。她会按人格和现场情况决定旁听、附和或接话。直接叫她就能得到回应。'),
      name:ui('句首先叫她的名字或昵称。她答完后，刚才提问的人可以在 15 秒内直接追问。'),
      always:ui('每句有效发言都会尝试回复，包括朋友之间的对话。')
    }[response.value];
    document.getElementById('quiet-override').hidden=!quiet;
    cost.hidden = quiet || !natural;
    document.getElementById('voice-listening-cost').hidden=cost.hidden;
    help.textContent = descriptions[mode.value];
    foldOptions(document.getElementById('listening-options'),mode.value !== 'quiet');
    if (!natural) gestures.checked=false;
    foldOptions(document.getElementById('listening-gestures'),natural);
    delay.disabled = !active;
    foldOptions(document.getElementById('topic-delay'),active);
  }
  listening.addEventListener('input',update);
  response.addEventListener('input',update);
  mode.addEventListener('input',update);
  mode.addEventListener('change',update);
  update();
}

// Configuration only. Live channel permissions are checked separately on the diagnostics page.
export function callSetupChecks(owner,rooms,message,input,output) {
  const person = owner.trim();
  const valid = /^[1-9]\d{16,19}$/.test(person);
  const model = field=>[Boolean(field.value),field.value ? field.selectedOptions[0].textContent : ui('尚未选择')];
  return {
    owner:[valid,valid ? person : person ? ui('请核对用户 ID') : ui('尚未填写')],
    callChannel:[rooms.length>0 && !message,message || (rooms.length ? ui('已选 ')+rooms.length+ui(' 个频道') : ui('尚未选择'))],
    input:model(input),ttsModel:model(output)
  };
}

function setupVoiceSettings() {
  const form = document.getElementById('discord-settings-form');
  if (!form) return;
  const {voiceMode, callChannel, callEarlyStt, callPauseMs, callNoiseFilter, callVolume, callInterrupt, callJudge, owner, sttModel, listeningModel, ttsModel} = form.elements;
  setupVolume(callVolume);
  const error = document.getElementById('call-channel-error');
  function update() {
    let message = '';
    let rooms = [];
    try { rooms = voiceChannelIds(callChannel.value); }
    catch (cause) { message = ui(cause.message); }
    callChannel.setCustomValidity(message);
    callChannel.setAttribute('aria-invalid', String(Boolean(message)));
    error.textContent = message;
    const smart = callInterrupt.value === 'auto';
    foldOptions(callJudge.closest('.field'),smart);
    callJudge.required = smart;
    const direct = voiceMode.value === 'direct';
    document.getElementById('early-inactive').hidden=!callEarlyStt.checked ||
      (!direct && sttModel.value && callPauseMs.value==='800' && callNoiseFilter.value==='balanced');
    const show = (direct ? listeningModel : sttModel).closest('.field');
    const hide = (direct ? sttModel : listeningModel).closest('.field');
    // Swap both model rows in the same time span to keep the fields below steady.
    foldOptions(hide,false,200);
    foldOptions(show,true,200);
    listeningModel.required = direct;
    sttModel.required = !direct && rooms.length > 0;
    ttsModel.required = owner.required = rooms.length > 0;
    const checks = callSetupChecks(owner.value,rooms,message,direct ? listeningModel : sttModel,ttsModel);
    const card = document.getElementById('call-setup');
    const count = document.getElementById('setup-count');
    let ready = 0;
    for (const row of card.querySelectorAll('[data-setup]')) {
      const [ok,value] = checks[row.dataset.setup];
      if (ok) ready++;
      row.dataset.ready = String(ok);
      row.querySelector('small').textContent = value;
      row.querySelector('a').textContent = ok ? ui('修改 →') : ui('去设置 →');
    }
    const complete = ready === 4;
    if (card.dataset.ready !== String(complete)) card.open = !complete;
    card.dataset.ready = String(complete);
    const text = complete ? ui('配置齐全 · 4/4') : ui('已配置 ')+ready+'/4';
    if (count.textContent !== text) count.textContent = text;
  }
  for (const field of [voiceMode, callEarlyStt, callPauseMs, callNoiseFilter, callChannel, callInterrupt, owner,sttModel,listeningModel,ttsModel]) {
    field.addEventListener('input', update);
    field.addEventListener('change', update);
  }
  update();
}

function previewRoomNames() {
  const input = document.getElementById('callChannel');
  if (!input) return;
  const output = document.getElementById('room-names');
  const manual = input.closest('details');
  let timer, pending;
  function refresh(clear = false) {
    clearTimeout(timer);
    pending?.abort();
    if (clear) output.textContent = '';
    if ((manual && !manual.open) || !input.value.trim() || !input.validity.valid || document.hidden || input.closest('.inactive,[data-pane][hidden]')) return;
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
          if (room.kind === 'unknown') return room.id+ui(' · Bot 暂时无法确认这个频道。');
          const label = room.id+' · '+room.server+' / '+room.name;
          if (room.kind === 'text') return label+ui('（这是文字频道，请选择语音频道）');
          const missing = Object.entries(room.permissions || {}).filter(([,ok]) => !ok).map(([name]) => ui(name));
          if (missing.length) return label+ui('（缺少')+missing.join(ui('、'))+ui('权限）');
          return room.kind === 'voice' ? label : label+ui('（请选择普通语音频道）');
        }).join('\n') : ui('Bot 离线，连接后会显示频道名称。');
        if (output.textContent !== text) output.textContent = text;
      } catch {
        if (!request.signal.aborted) output.textContent = ui('暂时无法核对频道名称。');
      }
    },clear ? 300 : 0);
  }
  input.addEventListener('input',() => refresh(true));
  manual?.addEventListener('toggle',()=>refresh());
  document.addEventListener('discord-status',() => refresh());
  new MutationObserver(() => refresh()).observe(input.closest('[data-pane]'),{attributes:true,attributeFilter:['hidden']});
  window.addEventListener('pagehide',() => { clearTimeout(timer); pending?.abort(); });
  refresh();
}

function previewVoice() {
  const button = document.getElementById('voice-sample');
  const audition = document.getElementById('volume-sample');
  if (!button || !audition) return;
  const {ttsModel,ttsVoice,callVolume} = button.form.elements;
  const player = document.getElementById('sample-player');
  const status = document.getElementById('sample-status');
  const note = document.getElementById('volume-status');
  let pending, sample, url, context, gain, loop;
  const available = () => Boolean(ttsModel.value);
  function controls() {
    const live = Boolean(loop);
    audition.setAttribute('aria-pressed',String(live));
    audition.textContent = live ? ui('停止试听') : ui('循环试听');
    audition.disabled = !available() || !window.AudioContext || Boolean(pending);
    button.disabled = !available() || Boolean(pending);
    button.textContent = sample ? ui('重播音色') : ui('试听音色');
    status.textContent = !available() ? ui('选好语音回复模型后即可试听。') : sample ?
      ui('可重复播放这段问候，不再调用 TTS。') : ui('首次合成会调用 TTS，可能产生费用。');
    note.textContent = !window.AudioContext ? ui('此浏览器不支持实时试听。') :
      !available() ? ui('先在「听与说」选择语音回复模型。') :
      live ? ui('拖动滑块即可听到变化。仅在本机播放。') :
      sample ? ui('复用刚才的问候，仅在本机播放。') : ui('仅在本机播放。首次试听会调用 TTS，可能产生费用。');
  }
  function stop() {
    pending?.abort();
    pending = undefined;
    if (loop) {
      loop.stop();
      loop.disconnect();
      loop = undefined;
    }
    player.pause();
    controls();
  }
  function reset() {
    stop();
    if (url) {
      player.removeAttribute('src');
      player.load();
      URL.revokeObjectURL(url);
    }
    url = sample = undefined;
    player.hidden = true;
    controls();
  }
  function adjust() {
    if (loop) gain.gain.setTargetAtTime(callVolume.valueAsNumber / 100,context.currentTime,.012);
  }
  async function play(localVolume) {
    if (loop || (localVolume && pending)) { stop(); return; }
    if (pending || !available()) return;
    if (sample && (sample.model !== ttsModel.value || sample.voice !== ttsVoice.value)) reset();
    const request = new AbortController();
    const {signal} = request;
    const hint = localVolume ? note : status;
    pending = request;
    controls();
    if (localVolume) {
      audition.textContent = ui('取消试听');
      audition.disabled = false;
    }
    hint.textContent = sample ? ui('准备播放…') : ui('正在合成试听…');
    try {
      if (localVolume) {
        // Unlock audio during the gesture. The gain node only drives this local loop.
        if (!context) {
          context = new AudioContext();
          gain = context.createGain();
          gain.connect(context.destination);
        }
        await context.resume();
        signal.throwIfAborted();
      }
      if (!sample) {
        const response = await fetch(button.dataset.url,{method:'POST',headers:{'X-Discord-Preview':'1'},
          body:new URLSearchParams({model:ttsModel.value,voice:ttsVoice.value}),signal});
        if (!response.ok) throw Error((await response.json()).error || ui('试听失败，请重试。'));
        const blob = await response.blob();
        signal.throwIfAborted();
        sample = {model:ttsModel.value,voice:ttsVoice.value,blob};
        url = URL.createObjectURL(blob);
        player.src = url;
        player.hidden = false;
      }
      if (localVolume) {
        player.pause();
        const buffer = sample.buffer || await context.decodeAudioData(await sample.blob.arrayBuffer());
        signal.throwIfAborted();
        sample.buffer = buffer;
        gain.gain.setValueAtTime(callVolume.valueAsNumber / 100,context.currentTime);
        loop = context.createBufferSource();
        loop.buffer = buffer;
        loop.loop = true;
        loop.connect(gain);
        loop.start();
      } else {
        player.currentTime = 0;
        await player.play();
      }
      pending = undefined;
      controls();
    } catch (error) {
      if (signal.aborted) return;
      if (sample && ['EncodingError','NotSupportedError'].includes(error.name)) reset();
      else stop();
      hint.textContent = error.name === 'NotAllowedError' ? ui('浏览器阻止了播放，请允许此页播放音频。') :
        error.name === 'Error' ? error.message : ui('无法播放试听音频，请检查音色和浏览器后重试。');
    }
  }
  button.addEventListener('click',()=>play(false));
  audition.addEventListener('click',()=>play(true));
  callVolume.addEventListener('input',adjust);
  ttsVoice.addEventListener('input',reset);
  ttsModel.addEventListener('change',reset);
  document.addEventListener('discord-pane',()=>{ if (pending || loop || !player.paused) stop(); });
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) stop(); });
  window.addEventListener('pagehide',()=>{
    reset();
    context?.close();
    context = gain = undefined;
  });
  controls();
}

// Shared by the save handler and the browser's unsaved changes warning.
export function liveSetting(key) {
  return ['dmQuietMs','dmDebounce','channelMerge','bubbles','typing','reactions','customEmojis',
    'channelWaitMs','callNoiseFilter','callVolume','callJudge','callInterrupt','callPauseMs',
    'callGuestNotes','callTopicSeconds','stickers','lookupReplies','quoteImages'].includes(key);
}

export function requiresReconnect(el) {
  if (el.name === 'companionMode')
    return el.value === 'quiet' || [...el.options].some(o=>o.defaultSelected && o.value === 'quiet');
  return !liveSetting(el.name.startsWith('bubble') ? 'bubbles' : el.name);
}

function watchSettingsEdits() {
  const form = document.getElementById('discord-settings-form');
  if (!form) return;
  const bar = document.getElementById('save-bar');
  const button = bar.querySelector('.primary');
  const discard = document.getElementById('discard-edits');
  const review = document.getElementById('review-edits');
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
    if (el.name === 'callTopicSeconds' && el.disabled) return false;
    if (el.type === 'checkbox') return el.checked !== el.defaultChecked;
    if (el.tagName === 'SELECT') return el.selectedIndex !== originalIndex(el);
    return el.value !== el.defaultValue || Boolean(el.validity.badInput);
  }
  const check=document.getElementById('check-autonomy');
  check?.addEventListener('click',async()=>{
    const output=document.getElementById('autonomy-status');
    if (fields.some(changed)) { output.textContent=ui('请先保存更改，再检查联动。'); return; }
    check.disabled=true;
    output.textContent=ui('正在检查…');
    try {
      const response=await fetch(check.dataset.url,{method:'POST',signal:AbortSignal.timeout(10000),
        body:new URLSearchParams({revision:form.elements.revision.value})});
      output.textContent=(await response.json()).message;
    } catch { output.textContent=ui('检查未完成，请刷新后重试。'); }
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
    button.hidden = !dirty && kind !== 'saved';
    if (kind === 'saved') button.setAttribute('aria-label',note);
    else button.removeAttribute('aria-label');
    discard.hidden = review.hidden = !dirty;
    button.disabled = discard.disabled = review.disabled = sending || !dirty;
    const warn = !note && form.elements.enabled.checked && form.elements.enabled.defaultChecked && edits.some(requiresReconnect);
    bar.classList.toggle('reconnect-hint',warn);
    status.textContent = note || edits.length + ui(' 项未保存') + (warn ? ui(' · 保存会重连，请先结束通话') : '');
    bar.hidden = false;
    reserve();
  }
  function update(event) {
    if (!sending && !restoring && fields.includes(event.target)) {
      clearTimeout(timer);
      render();
    }
  }
  function restore(edits) {
    if (sending) return;
    // Undoing only the child must never stash a grant behind a closed parent.
    const {social_naturalListening:listening,social_callGestures:gestures}=form.elements;
    const {social_activity:activity,social_groupActivity:group}=form.elements;
    if (edits.includes(group) && group.defaultChecked && !activity.checked && !edits.includes(activity))
      edits=[activity,...edits];
    const response=form.elements.groupResponse;
    if (edits.includes(gestures) && gestures.defaultChecked && !listening.checked && response.value!=='natural') {
      const parent=listening.defaultChecked ? listening : response;
      if (!edits.includes(parent)) edits=[parent,...edits];
    }
    clearTimeout(timer);
    // Only the named controls belong to this draft. Leave route, revision,
    // preview text, independent limit forms and session bindings untouched.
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
    if (fields.some(changed)) return render();
    render(ui('已撤销本次更改'),'reset');
    timer = setTimeout(()=>render(),1300);
  }
  discard.addEventListener('click',()=>restore(fields.filter(el=>changed(el) || el.name === 'callTopicSeconds')));
  const language=document.querySelector('.language');
  language.addEventListener('click',async event=>{
    const target=event.target.closest('[data-language]');
    if (!target || target.disabled || sending) return;
    const en=document.documentElement.lang==='en';
    const dirtyLimit=[...document.querySelectorAll('.limit input[type=number]')].some(changed);
    if (fields.some(changed) || dirtyLimit) {
      render(en?'Save or reset your edits before switching languages.':'请先保存或重置更改，再切换语言。','error');
      if (dirtyLimit) location.hash='image-limits';
      return;
    }
    sending=true;
    document.querySelector('.settings').inert=true;
    try {
      const body=new URLSearchParams({language:target.dataset.language,revision:form.elements.revision.value});
      const response=await fetch(language.dataset.url,{method:'POST',body,signal:AbortSignal.timeout(15000)});
      const result=await response.json();
      if (!response.ok || !result.ok) throw Error(result.error || 'Language');
      location.reload();
    } catch {
      sending=false;
      document.querySelector('.settings').inert=false;
      render(en?'Language change not confirmed. Refresh and retry.':'未确认语言切换结果，请刷新后再试。','error');
    }
  });
  const channelLabels = new Map();
  setupChannelPicker(channelLabels);
  setupSuggestions(form,changed);
  setupChannelHub(channelLabels);
  setupReview(review,()=>fields.filter(changed),originalIndex,restore,channelLabels);
  // These actions navigate away from the shared form and would discard its draft.
  for (const other of document.querySelectorAll('.limit, #binding form')) {
    other.addEventListener('submit',event => {
      if (sending || fields.some(changed)) {
        event.preventDefault();
        if (!sending) render(ui('请先保存或重置其他更改。'),'error');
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
    render(ui('正在保存…'),'pending');
    try {
      const response = await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body,signal:AbortSignal.timeout(30000)});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || ui('保存失败，请重试。'));
      const next = new URL(result.location,location.href);
      if (next.origin !== location.origin || next.searchParams.get('saved') !== '1')
        throw Error(ui('未确认保存结果，请刷新核对。'));
      next.hash = location.hash || next.hash;
      location.replace(next);
    } catch (error) {
      sending = false;
      form.inert = false;
      render(error.name === 'TimeoutError' ? ui('未确认保存结果，请刷新核对。') : (error.message || ui('未能确认保存结果。')),'error');
    }
  });
  const url = new URL(location.href);
  if (url.searchParams.get('saved') === '1') {
    url.searchParams.delete('saved');
    history.replaceState(history.state,'',url);
    render(ui('已保存'),'saved');
    timer = setTimeout(() => render(),1350);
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
  if (room.kind === 'offline') return {checks:[],note:ui('连接 Bot 后可检查权限。')};
  if (room.kind === 'unknown') return {checks:[],warning:true,note:ui('找不到这个频道。请核对 ID，并确认 Bot 已加入服务器且能查看频道。')};
  if (room.kind !== 'voice') return {checks:[],warning:true,note:ui('请改填普通语音频道。')};
  const names = ['查看频道','连接','说话'];
  if (names.some(name=>typeof room.permissions?.[name] !== 'boolean'))
    return {checks:[],note:ui('权限暂时无法确认。')};
  const checks = names.map(name=>({name:ui(name),ok:room.permissions[name]}));
  const missing = names.filter(name=>!room.permissions[name]);
  return {checks, warning:missing.length > 0, note:missing.length ?
    ui('请在 Discord 的频道权限中为 Bot 开启「') + missing.map(ui).join(ui('」「')) + ui('」。') : ''};
}

export function latencyView(t={},stats={}) {
  const label={
    natural:ui('自然接话'),
    named:ui('叫名回应'),
    reply:ui('普通回应'),
    typed:ui('文字转语音'),
    lead:ui('引导话题'),
    ack:ui('轻声附和'),
    gesture:ui('文字区反馈'),
    silent:ui('保持倾听'),
    skipped:ui('跳过发言'),
    interrupt:ui('打断检测'),
    interrupted:ui('已被打断'),
    cancelled:ui('已取消'),
    error:ui('处理失败'),
    timeout:ui('判断超时'),
    truncated:ui('输出截断'),
    invalid:ui('无效结果'),
    ok:ui('判断有效'),
    reused:ui('已复用'),
    resumed:ui('续说重转'),
    fallback:ui('回退重转'),
    KEEP:ui('继续播报'),
    YIELD:ui('立即让话'),
    FINISH:ui('说完这句')
  };
  const stages={
    pause:ui('等待收句'),
    queue:ui('队列等待'),
    stt:ui('语音转写'),
    direct:ui('原声直听'),
    overlap:ui('与收句重叠'),
    choice:ui('倾听与工具判断'),
    judge:ui('打断判断'),
    host:ui('宿主回复'),
    tts:ui('合成至解码'),
    output:ui('解码至首包')
  };
  const title=[ui('首声耗时'),label[t.kind],label[t.outcome]];
  if (t.first!==undefined)
    title.push((t.pause===undefined ? ui('收句后至首包') : ui('末帧至首包'))+' '+t.first+' ms');
  const turn=Object.keys(stages).filter(k=>t[k]!==undefined).map(k=>stages[k]+' '+t[k]+' ms');
  if (t.early) turn.push(ui('提前转写')+' · '+label[t.early]);
  if (t.decision) turn.push(ui('自然倾听')+' · '+label[t.decision]);
  if (t.floor) turn.push(ui('打断裁判')+' · '+label[t.floor]);
  const lines=(stats.rows||[]).map(row=>{
    const summary=label[row.kind]+' × '+row.count;
    return row.n ? summary+' · '+ui('有效样本')+' '+row.n+' · '+ui('中位数')+' '+row.median+' ms · P95 '+row.p95+' ms' : summary;
  });
  if (stats.floors || stats.decisions) lines.push(ui('判断失败次数')+' · '+ui('自然倾听')+' '+
    stats.missed+'/'+stats.decisions+' · '+ui('打断裁判')+' '+stats.failed+'/'+stats.floors);
  const early=stats.early;
  if (early?.sent) lines.push(ui('本次通话')+' · '+ui('提前转写')+' '+early.sent+' '+ui('次试探')+
    ' / '+early.reused+' '+ui('次复用')+' / '+early.extra+' '+ui('次额外请求'));
  return {title:title.filter(Boolean).join(' · '),turn,stats:lines.join('\n')};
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

  function node(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  }
  let lastRooms;
  function renderRooms(rooms = []) {
    const key = JSON.stringify(rooms);
    if (key === lastRooms) return;
    lastRooms = key;
    const list = document.getElementById('diag-rooms');
    if (!rooms.length) {
      list.replaceChildren(node('li','help',ui('尚无已保存的语音房。')));
      return;
    }
    const problems = rooms.map(room=>({room,...roomPermissions(room)})).filter(item=>item.note);
    if (!problems.length) {
      list.replaceChildren(node('li','room-ok',rooms.length+ui(' 个语音频道权限正常')));
      return;
    }
    if (rooms.every(room=>room.kind==='offline')) {
      list.replaceChildren(node('li','help',ui('Bot 离线，连接后可核对已保存的语音频道。')));
      return;
    }
    const summary = node('li','room-warning',problems.length+ui(' 个语音频道需要核对'));
    list.replaceChildren(summary,...problems.map(({room,note})=>{
      const row = node('li','room-check','');
      const body = node('div','','');
      body.append(node('strong','',room.name ? [room.server,room.name].filter(Boolean).join(' / ') : room.id),
        node('small','',note));
      const link = node('a','',ui('前往处理 →'));
      link.href = '#channel-voice';
      link.dataset.focusRoom = room.id;
      row.append(body,link);
      return row;
    }));
  }

  const toggle = document.getElementById('delivery-toggle');
  const details = document.getElementById('delivery-details');
  const summary = document.getElementById('delivery-summary');
  function expandLog(open) {
    foldOptions(details,open);
    toggle.setAttribute('aria-expanded',String(open));
    toggle.firstChild.textContent = open ? ui('收起记录') : ui('查看记录');
  }
  toggle.addEventListener('click',()=>expandLog(toggle.getAttribute('aria-expanded') !== 'true'));
  let lastDeliveries, previousIssues = new Set();
  function renderDeliveries(rows = []) {
    const key = JSON.stringify(rows);
    if (key === lastDeliveries) return;
    lastDeliveries = key;
    const issues = rows.filter(row=>row.state === 'failed' || row.state === 'uncertain');
    const pending = rows.filter(row=>row.state === 'preparing' || row.state === 'sending');
    const sent = rows.filter(row=>row.state === 'sent');
    const fallback = sent.some(row=>row.reaction === 'denied' || row.reaction === 'unconfirmed');
    summary.textContent = rows.length ? [
      sent.length && sent.length+ui(' 次已发送'), pending.length && pending.length+ui(' 次处理中'),
      issues.length && issues.length+ui(' 次需核对'), fallback && ui('有表情改发文字')
    ].filter(Boolean).join(' · ') : ui('本次连接还没有发送记录');
    summary.classList.toggle('needs-check',issues.length > 0 || fallback);
    toggle.hidden = !rows.length;
    document.getElementById('delivery-log').replaceChildren(...rows.map(row => {
      const item = document.createElement('li');
      const label = document.createElement('span');
      const result = document.createElement('strong');
      const {at, scope, format, state, confirmed, total, http, code} = row;
      const mode = {sticker:ui('贴纸'),audio:ui('语音留言'), fallback:ui('语音改发文字'), reaction:ui('表情回应'),
        text:row.reaction === 'sent' ? ui('表情和文字') : ui('文字')}[format];
      label.textContent = [new Date(at).toLocaleTimeString(), scope === 'dm' ? ui('私聊') : ui('群聊'), mode].join(' · ');
      const count = total ? ui(' · 已确认 ') + confirmed + '/' + total + ui(' 段') : '';
      const complete = total > 0 && confirmed === total;
      result.textContent = {preparing:ui('准备中'), sending:ui('发送中'), sent:ui('已发送'),
        failed:complete ? ui('回执保存失败') : ui('发送失败'), uncertain:ui('结果待核对')}[state] + count;
      item.dataset.state = state;
      item.append(label, result);
      if (row.reaction === 'denied' || row.reaction === 'unconfirmed') {
        const notice = document.createElement('small');
        notice.textContent = row.reaction === 'denied' && scope === 'guild'
          ? ui('无法点表情，已改用文字。请检查「添加反应」和「读取消息历史」权限。')
          : ui('表情回应未确认，已改用文字。');
        item.append(notice);
      }
      if (state === 'failed' || state === 'uncertain') {
        const hint = document.createElement('small');
        const advice = state === 'uncertain' ? ui('请先到 Discord 核对，避免重复发送。')
          : complete ? ui('消息已发出，请检查本地存储。')
          : code === 50007 ? ui('请检查私信隐私设置，以及你和 Bot 是否仍在同一个服务器。')
          : http === 403 ? ui('请检查 Bot 能否查看频道并在此发言。')
          : http === 429 ? ui('Discord 暂时限制了发送频率，请稍后再试。')
          : ui('请核对 Discord 中的消息和 WhaleLife 运行日志。');
        hint.textContent = [http && 'HTTP ' + http, code && ui('错误码 ') + code, advice].filter(Boolean).join(' · ');
        item.append(hint);
      }
      return item;
    }));
    // A manual collapse survives status polling and unrelated successful sends.
    const issueKeys = issues.map(row=>row.at+':'+row.state);
    if (!rows.length) expandLog(false);
    else if (issueKeys.some(key=>!previousIssues.has(key))) expandLog(true);
    previousIssues = new Set(issueKeys);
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
    const preview=document.getElementById('support-data');
    if (preview) {
      const summary=preview.textContent.replace(/\nBot [\s\S]*$/,'\n'+connectionSummary(state));
      if (summary!==preview.textContent) {
        preview.textContent=summary;
        document.getElementById('copy-result').textContent='';
      }
    }
    if (status.textContent !== state.status) status.textContent = state.status;
    status.classList.toggle('online', state.online);
    const live = document.getElementById('live-status');
    live.textContent = state.online ? ui('已连接') : state.enabled ? ui('未连接') : ui('已关闭');
    document.querySelector('.live-dot').dataset.online = String(Boolean(state.online));
    diagnostic.querySelector('small').textContent = state.lastError ? ui('最近一次 · ') + state.lastError : '';
    diagnostic.hidden = !state.lastError;
    account.querySelector('code').textContent = state.account;
    account.hidden = !state.account;
    binding.form.elements.account.value = state.account;
    binding.disabled = !state.canBind;
    document.getElementById('binding-help').textContent = state.canBind ? ui('查看后可确认更改。') : ui('先连接 Bot，并保存允许私信的用户 ID。');
    renderDeliveries(state.deliveries);
    const voice = state.voiceDiagnostics || {rooms:[]};
    const show = (id, text) => {
      const el = document.getElementById(id);
      if (el.textContent !== text) el.textContent = text;
    };
    const filtered = voice.filtered ? ' · ' + ui('本次通话已过滤环境噪声') + ' × ' + voice.filtered : '';
    show('diag-call', (voice.roomStatus || (voice.rooms?.length ? ui('尚未接通') : '')) + filtered);
    renderRooms(voice.rooms);
    const speech = voice.lastSpeech;
    document.getElementById('diag-trace').hidden = !speech && !voice.inCall;
    document.getElementById('diag-tts-help').hidden = speech?.failedStage !== 'tts';
    show('diag-time', speech ? ui('最近发言 · ') + new Date(speech.at).toLocaleString() + ui(' · 频道 ') + speech.room : '');
    show('diag-speech', speech ? speech.steps.join(' → ') : voice.inCall ? ui('正在等你说话，开口后这里会显示处理进度。') : '');
    const view=latencyView(speech?.timing,voice.timings);
    document.getElementById('diag-latency').hidden=!speech?.timing && !view.stats;
    show('latency-title',view.title);
    const stages=document.getElementById('latency-turn');
    if (stages.textContent!==view.turn.join(''))
      stages.replaceChildren(...view.turn.map(text=>node('span','latency-stage',text)));
    show('latency-stats',view.stats);
    const report = state.imageReport;
    document.querySelector('.image-report').hidden = !report;
    document.getElementById('image-report').hidden = !report;
    for (const key of ['original','described','skipped']) {
      const el = document.getElementById('report-'+key);
      const value = (key === 'skipped' && report?.skippedText) || report?.[key]?.map(n => ui('图')+n).join('、') || '—';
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
  const unavailable = ui('暂时无法读取连接状态，正在等待恢复。');
  const unconfirmed = ui('未能确认重连请求，正在核对连接状态。');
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
        status.textContent = ui('状态未知');
        status.classList.remove('online');
        if (lastDeliveries === undefined) summary.textContent = ui('暂时无法读取发送记录');
        if (lastRooms === undefined) document.getElementById('diag-call').textContent = ui('暂时无法读取通话状态');
        document.getElementById('live-status').textContent = ui('状态未知');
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
    message(ui('正在请求重新连接…'));
    try {
      const response = await fetch(form.action, {method:'POST', headers:{Accept:'application/json'},
        body:new URLSearchParams(new FormData(form)), signal:AbortSignal.timeout(15000)});
      const state = await response.json();
      if (!response.ok) { message(state.error || ui('重新连接请求失败。')); return; }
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

// Hidden controls still submit their saved values. An unfinished number must
// not block another page's save with an invisible native validation message.
function foldOptions(box,open,duration = open ? 230 : 180) {
  const number = box.querySelector('input[type=number]');
  if (!open && number && !number.validity.valid) number.value = number.defaultValue;
  if (open === !(box.inert || box.hidden)) return;

  // Include the row's spacing so the last frame meets the next field without a jump.
  function frame() {
    const style = getComputedStyle(box);
    return {height:box.getBoundingClientRect().height+'px',opacity:style.opacity,
      paddingTop:style.paddingTop,paddingBottom:style.paddingBottom,
      marginTop:style.marginTop,marginBottom:style.marginBottom,alignContent:'end',overflow:'hidden'};
  }
  const folded = {height:'0px',opacity:0,paddingTop:'0px',paddingBottom:'0px',
    marginTop:'0px',marginBottom:'0px',alignContent:'end',overflow:'hidden'};
  const motion = box.animate && document.documentElement.classList.contains('interactive') &&
    matchMedia('(prefers-reduced-motion: no-preference)').matches;
  // Read the current frame before cancelling a slide that is reversing direction.
  const before = motion && !box.hidden ? frame() : folded;
  box.getAnimations?.().filter(a=>a.id === 'options-fold').forEach(a=>a.cancel());
  box.inert = !open;
  if (open) box.hidden = false;
  if (!motion || !box.offsetHeight) {
    box.hidden = !open;
    return;
  }
  const animation = box.animate([before,open ? frame() : folded],
    {id:'options-fold',duration,easing:'cubic-bezier(.4,0,.2,1)',fill:'both'});
  animation.onfinish = ()=>{
    box.hidden = box.inert;
    animation.cancel();
  };
}

function setupRecommendations() {
  const guide = document.getElementById('first-guide');
  if (guide) {
    // Only the new-install guide starts open. Never restore that state after saving.
    if (guide.hasAttribute('open')) {
      const key = 'discord-guide-closed:' + location.pathname;
      try { guide.open = sessionStorage.getItem(key) !== 'yes'; } catch {}
      guide.addEventListener('toggle',()=>{
        try { sessionStorage.setItem(key,guide.open ? 'no' : 'yes'); } catch {}
      });
    }
    for (const button of guide.querySelectorAll('button[aria-controls]')) {
      const step = document.getElementById(button.getAttribute('aria-controls'));
      button.addEventListener('click',()=>{
        const show = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed',String(show));
        foldOptions(step,show);
      });
    }
  }

  const box = document.getElementById('voice-suggestion');
  if (!box) return;
  const mode = document.getElementById('voiceMode');
  const fields = [
    [document.getElementById('sttModel'),box.dataset.stt,ui('转写')],
    [document.getElementById('ttsModel'),box.dataset.tts,ui('回复')]
  ];
  function candidates() {
    return fields.filter(([field,id])=>id && !field.value &&
      (field.id !== 'sttModel' || mode.value === 'stt') && [...field.options].some(o=>o.value===id));
  }
  function update() {
    const choices = candidates();
    if (choices.length) document.getElementById('voice-pair').textContent = choices.map(([field,id,label])=>
      label+' · '+[...field.options].find(o=>o.value===id).textContent).join('　');
    foldOptions(box,choices.length>0);
  }
  document.getElementById('use-voice').addEventListener('click',()=>{
    const choices = candidates();
    for (const [field,id] of choices) {
      field.value = id;
      field.dispatchEvent(new Event('input',{bubbles:true}));
      field.dispatchEvent(new Event('change',{bubbles:true}));
    }
    choices[0]?.[0].focus();
  });
  for (const field of [mode,...fields.map(([field])=>field)]) {
    field.addEventListener('input',update);
    field.addEventListener('change',update);
  }
  window.addEventListener('pageshow',update);
  update();
}

function setupVision() {
  const mode = document.getElementById('imageMode');
  if (!mode) return;
  const model = document.getElementById('imageModel');
  const limit = document.getElementById('saved-image-limit');
  function update() {
    const enabled = mode.value !== 'off';
    for (const id of ['vision-options','vision-extra']) foldOptions(document.getElementById(id),enabled);
    model.required = mode.value === 'describe';
    const max = model.selectedOptions[0]?.dataset.limit || limit.dataset.direct;
    limit.textContent = model.value ? ui('该模型单图上限 · ')+max+' MiB' : ui('原图输入上限 · ')+max+' MiB';
    document.getElementById('vision-help').textContent = model.required
      ? ui('辅助模型将图片转述成文字，主模型只收到转述。')
      : model.value ? ui('优先交给主模型直看，必要时由辅助模型转述。') : ui('仅尝试原图输入，需要主模型支持图片。');
  }
  for (const field of [mode,model]) {
    field.addEventListener('input',update);
    field.addEventListener('change',update);
  }
  window.addEventListener('pageshow',update);
  update();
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
    if (!enabled.checked) { count = 0; status.textContent = ui('等待已关闭，每条私信立即处理。'); return; }
    if (!input.reportValidity()) { reset(); return; }
    const ms = input.valueAsNumber;
    count++;
    status.textContent = ui('已模拟 ') + count + ui(' 条，从这一条起等 ') + ms + ui(' 毫秒…');
    timer = setTimeout(() => {
      status.textContent = ui('等待结束，这 ') + count + ui(' 条私信现在会一起处理。');
      count = 0;
    }, ms);
  });
  input.addEventListener('input', reset);
  function update() {
    reset();
    foldOptions(document.getElementById('dm-timing'),enabled.checked);
  }
  enabled.addEventListener('input',update);
  enabled.addEventListener('change',update);
  window.addEventListener('pageshow',update);
  update();
  window.addEventListener('pagehide', reset);
  button.closest('.quiet-preview').hidden = false;
}

function previewBubbles() {
  const button = document.getElementById('preview-bubbles');
  if (!button) return;
  const fields = button.form.elements;
  const rule = fields.bubbleRule;
  const toggle = () => foldOptions(document.getElementById('bubble-pattern-field'),rule.value === 'custom');
  rule.addEventListener('change',toggle);
  toggle();
  const details = button.closest('details');
  const stage = details.querySelector('.chat-stage');
  const status = document.getElementById('bubble-notice');
  const list = document.getElementById('bubble-preview-list');
  const skip = document.getElementById('bubble-skip');
  const sample = document.getElementById('bubble-sample');
  const typing = stage.querySelector('.chat-typing');
  const keys = ['bubbleScope','bubbleRule','bubblePattern','bubbleLimit','bubbleMinMs','bubbleMaxMs'];
  let pending, timer, parts = [], delays = [];
  function done() {
    clearTimeout(timer);
    skip.hidden = typing.hidden = true;
    status.textContent = fields.bubbleScope.value === 'off' ? ui('分段已关闭，整条显示。') : ui('共 ') + parts.length + ui(' 条。');
  }
  function append() {
    const row = document.createElement('li');
    row.textContent = parts[list.childElementCount];
    list.append(row);
    list.scrollTop = list.scrollHeight;
  }
  function next() {
    append();
    if (list.childElementCount === parts.length) return done();
    const ms = delays[list.childElementCount-1];
    typing.hidden = !fields.typing.checked || ms < 150;
    skip.hidden = false;
    status.textContent = ui('第 ') + list.childElementCount + ' / ' + parts.length + ui(' 条');
    timer = setTimeout(next,ms);
  }
  function clear() {
    pending?.abort();
    pending = undefined;
    clearTimeout(timer);
    stage.hidden = skip.hidden = typing.hidden = true;
    list.replaceChildren();
    parts = delays = [];
    status.textContent = '';
    button.textContent = ui('播放预览');
    button.disabled = false;
  }
  skip.addEventListener('click',()=>{
    while (list.childElementCount < parts.length) append();
    done();
    button.focus({preventScroll:true});
  });
  button.addEventListener('click',async()=>{
    clear();
    if (![fields.bubbleLimit,fields.bubbleMinMs,fields.bubbleMaxMs].every(input=>input.reportValidity())) return;
    const request = new AbortController();
    pending = request;
    button.disabled = true;
    try {
      const body = new URLSearchParams({sample:sample.value});
      for (const key of keys) body.set(key,fields[key].value);
      const res = await fetch('/plugins/discord/bubble-preview',{method:'POST',body,signal:request.signal});
      const result = await res.json();
      if (request.signal.aborted) return;
      if (!res.ok) throw Error(result.error);
      ({parts,delays} = result);
      const name = fields.persona.selectedOptions[0]?.textContent || 'Bot';
      stage.querySelector('strong').textContent = name;
      stage.querySelector('time').textContent = new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
      typing.querySelector('span').textContent = name + ui(' 正在输入…');
      button.textContent = ui('重新播放');
      stage.hidden = false;
      next();
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message || ui('预览失败，请重试。');
    } finally {
      if (pending === request) { pending = undefined; button.disabled = false; }
    }
  });
  for (const el of [sample,fields.persona,fields.typing,...keys.map(k=>fields[k])]) el.addEventListener('input',clear);
  details.addEventListener('toggle',()=>{ if (!details.open) clear(); });
  document.addEventListener('discord-pane',clear);
  window.addEventListener('pagehide',clear);
}

export const appearanceScript = [ui,latencyView,connectionSummary,channelRows,setupChannelHub,channelIds,channelEdits,setupChannelPicker,setupReview,suggestedChanges,setupSuggestions,voiceChannelIds,callSetupChecks,responseTabs,searchPrerequisite,setupSearch,roomPermissions,foldOptions,liveSetting,requiresReconnect,connectionMood,setupVolume].map(fn=>fn.toString()+';').join('') +
  [setupCompanionMode,setupVoiceSettings,setupVision,setupNavigation,setupWhale,setupPickerMotion,setupHints,setupGuests,previewRoomNames,previewVoice,watchConnection,previewQuietTime,previewBubbles,watchSettingsEdits,setupRecommendations,setupSupport]
    .map(fn=>'document.addEventListener("DOMContentLoaded",'+fn.toString()+');').join('');
export const englishScript='const discordLabels='+browserLabels+';'+appearanceScript;
export const englishHash = createHash('sha256').update(englishScript).digest('base64');
export const scriptHash = createHash('sha256').update(appearanceScript).digest('base64');

export const themeStyles = guestStyles + `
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
.brand-whale { overflow:visible }
.brand-whale * { pointer-events:none }
.whale-bubbles circle { opacity:0 }
@media (prefers-reduced-motion:no-preference) {
  .brand-whale[data-splash] .whale-body {
    animation:dc-surface 1.08s ease-in-out }
  .brand-whale[data-splash] .whale-tail { animation:dc-tail 1.08s ease-in-out }
  .brand-whale[data-splash] .whale-spout { animation:dc-spout 1.08s ease-in-out }
  .brand-whale[data-splash] .whale-eye {
    transform-origin:27px 20px; animation:dc-blink .2s .28s ease-in-out }
  .brand-whale[data-splash] .whale-bubbles circle {
    transform-box:fill-box; transform-origin:center; animation:dc-bubble .65s .36s ease-out }
  .brand-whale[data-splash] .whale-bubbles circle + circle {
    --drift:-4px; animation-delay:.45s; animation-duration:.59s }
  @keyframes dc-surface {
    0%,100% { transform:none }
    14% { transform:translateY(1.3px) }
    41% { transform:translateY(-3.5px) }
    72% { transform:translateY(.6px) }
  }
  /* Keep both roots fixed inside the silhouette. The downstroke leads the rise. */
  @keyframes dc-tail {
    11% { d:path("M8 23C4 21 3 17 5 12L7 16C8 18 9 19 11 20L14 23Z") }
    27% { d:path("M8 23C5 23 4 25 1.5 26.5L2.5 23C4 20 7 19 11 20L14 23Z") }
    47% { d:path("M8 23C4 21 3 17 4 13L6 16C7 18 9 20 11 20L14 23Z") }
    64% { d:path("M8 23C5 23 3 23 1 22L4 20C6 19 8 20 11 20L14 23Z") }
    82% { d:path("M8 23C4 22 3 18 3.5 14.5L6 17C7 19 8 20 11 20L14 23Z") }
  }
  /* Fixed blowhole, staggered crests. Bubbles leave the tips at 360 and 450 ms. */
  @keyframes dc-spout {
    16% { d:path("M21 9C21 8 22 7 22.5 7M20 9C19.5 8 19 8 18 8") }
    33% { d:path("M21 9C21 2 24 -2 27.5 -2M20 9C19 5 17 3 15 3") }
    42% { d:path("M21 9C21 2 26 -2 29 0M20 9C20 3 16 0 13 0") }
    53% { d:path("M21 9C21 5 25 2 27 4M20 9C19 4 15 1 12 3") }
    66% { d:path("M21 9C21 7 22 6 23 6M20 9C19 8 18 7 17 7") }
    80% { d:path("M21 9C21 5 23 4 25 3.5M20 9C19 7 18 5 15.5 5.5") }
  }
  @keyframes dc-blink {
    0%,100% { transform:scaleY(1) }
    42%,58% { transform:scaleY(.24) }
  }
  @keyframes dc-bubble {
    0% { opacity:0; transform:scale(.3) }
    22% { opacity:1 }
    70% { opacity:1; transform:translate(var(--drift,4px),-11px) scale(1) }
    100% { opacity:0; transform:translate(var(--drift,4px),-16px) scale(.7) }
  }
}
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
.interactions>summary { display:flex; align-items:center; gap:.7rem; font-weight:650; font-size:1.08rem; list-style:none; margin:0; padding:.85rem 0 }
.interactions>summary::-webkit-details-marker { display:none }
.interactions>summary small { margin-left:auto; font-weight:500; font-size:.87rem; white-space:nowrap; font-variant-numeric:tabular-nums; color:var(--accent) }
.interactions>summary .disclosure { margin-left:0; color:var(--muted) }
.interactions[open]>summary .disclosure { transform:rotate(45deg) }
.interaction-options { border-top:1px solid var(--line) }
.interactions>summary .disclosure { flex:none }
.interaction-options>.help { margin:.82rem 0 }
#setup-list { padding:0; margin:0; list-style:none }
#setup-list li { display:grid; grid-template-columns:1.25rem minmax(0,1fr) auto; align-items:center;
  border-top:1px solid var(--line); gap:.68rem; padding:.75rem 0 }
#setup-list li::before { display:grid; place-items:center; border-radius:50%; font-size:.86rem; font-weight:750;
  width:1.25rem; height:1.25rem; background:color-mix(in srgb,currentColor 12%,transparent) }
#setup-list li[data-ready=true]::before { content:"✓"; color:var(--on) }
#setup-list li[data-ready=false]::before { content:"!"; color:#ffca9b }
#setup-list li div { display:flex; gap:.16rem 1.2rem; flex-wrap:wrap; align-items:baseline; min-width:0 }
#setup-list strong { font-size:.96rem; font-weight:550; min-width:7.5rem }
#setup-list small { min-width:0; overflow-wrap:anywhere }
#setup-list a,.related-links a { text-decoration:none; font-size:.93rem; white-space:nowrap }
#setup-list a:hover,.related-links a:hover { text-decoration:underline }
#call-setup[data-ready=true] #setup-count { color:var(--on) }
#call-setup[data-ready=false] #setup-count { color:#ffca9b }
.related-links { display:flex; flex-wrap:wrap; gap:.5rem 1.35rem; margin:1rem 0 }
#dm-timing,#vision-options,#vision-extra,#delivery-details { display:flow-root }
#dm-timing .quiet-preview { margin:.25rem 0 .8rem }
#dm-timing .field { margin-top:.65rem }
#vision-extra { padding-top:1rem }
#vision-options { border-top:1px solid var(--line) }
#vision .image-report+.card { margin-top:0 }
#vision .image-report strong { font-size:1rem }
#matches .search-condition { display:block; margin-top:.18rem; text-align:left; color:#ffd09f }
#matches button>span { min-width:0 }
#matches button>small { flex-shrink:0; max-width:48% }
#matches button:has(.search-condition) { align-items:baseline }
@media(max-width:35rem) {
  #matches button>small { max-width:100% }
  #setup-list li div { flex-direction:column }
  #setup-list strong { min-width:0 }
  #setup-list small { max-width:100% }
  #setup-list li { gap:.5rem }
  .interactions>summary { column-gap:.5rem }
  .related-links { flex-direction:column; align-items:start }
  .card>a,.help a,.social-rule small a { display:inline-block; max-width:100%; text-wrap:balance }
  #channel-hub a[href="#voice-rooms"] { display:block; width:fit-content; margin-top:.5rem }
}
/* Keep idle diagnostics to three rows. Extra detail sits under the relevant row. */
#diagnostics .diag-panel { padding-block:0; --diag-indent:2.25rem }
.diag-row { padding:1.08rem 0; font-size:.93rem; color:var(--muted) }
.diag-row+.diag-row { border-top:1px solid var(--line) }
.diag-line { display:grid; grid-template-columns:1.35rem minmax(0,1fr) auto; gap:.45rem .9rem; align-items:center }
.diag-line>.nav-icon { align-self:start; margin-top:.18rem; color:var(--accent); width:1.35rem; height:1.35rem }
.diag-panel .diag-line h3 { color:var(--ink); margin:0; font-size:1.04rem }
.diag-line h3+p:not(:empty) { margin-top:.22rem }
.diag-line .actions { margin:0 }
.diag-line a { text-decoration:none }
.diag-line a:hover { text-decoration:underline }
.diag-line button { min-height:2.35rem; padding:.35rem .85rem }
#delivery-toggle { display:flex; align-items:center; gap:.62rem; color:var(--accent); background:none; border:0; font-weight:500; padding-inline:.5rem .2rem }
#delivery-toggle:hover { text-decoration:underline; text-underline-offset:.25rem }
#delivery-toggle .disclosure { margin:0 .2rem 0 0 }
.diag-row>:not(.diag-line) { margin-left:var(--diag-indent); margin-top:.52rem }
#diag-rooms { list-style:none; margin-bottom:0; padding:0 }
#delivery-details .help { margin-bottom:.6rem }
#diag-trace { padding-left:.88rem; border-left:2px solid var(--edge) }
#diag-latency { margin-top:.5rem; font-size:.9rem; overflow-wrap:anywhere; font-variant-numeric:tabular-nums }
#diag-latency summary { cursor:pointer; color:var(--ink); font-weight:600 }
#diag-latency p { margin:.5rem 0 0; white-space:pre-line; line-height:1.65 }
#diag-latency p:empty { display:none }
#latency-turn { display:flex; flex-wrap:wrap; gap:.25rem .55rem }
.latency-stage { background:var(--edge); border-radius:.35rem; padding:.13rem .4rem; max-width:100% }
#early-inactive { color:#ffca9b }
#diag-speech { color:var(--ink); margin-top:.18rem; overflow-wrap:anywhere }
#diag-tts-help { margin-top:.35rem }
#delivery-summary.needs-check,#connection-diagnostic small { color:#ffca9b }
@media(max-width:38rem) {
  #diagnostics .diag-panel { --diag-indent:1.97rem; padding-inline:1rem }
  .diag-line { grid-template-columns:1.35rem minmax(0,1fr); column-gap:.62rem }
  .diag-line>:last-child { grid-column:2; justify-self:start }
  .diag-row #delivery-details,.diag-row #diag-trace { margin-left:0 }
  .diag-line .actions { gap:.8rem }
  #delivery-toggle { padding-left:0 }
  .diag-row .room-check { align-items:start; flex-direction:column; gap:.3rem }
}
@media(max-width:42rem) {
  .save-bar.reconnect-hint { flex-wrap:wrap; justify-content:flex-end }
  .save-bar.reconnect-hint #save-status { min-width:calc(100% - 2rem) }
}
.room-check { border-top:1px solid var(--line); padding:.85rem 0; display:flex; align-items:center; gap:1rem; justify-content:space-between }
.room-check div { min-width:0; overflow-wrap:anywhere }
.room-check small { display:block; margin-top:.24rem }
.room-check a { flex:none; font-size:.92rem }
.room-warning,.room-ok { display:flex; align-items:center; gap:.48rem; font-weight:550 }
.room-warning { color:#ffca9b; margin-bottom:.55rem }
.room-ok { color:var(--on) }
.room-warning::before,.room-ok::before { content:""; width:.58rem; height:.58rem; border-radius:50%; background:currentColor }
#companion-help { font-size:.94rem; line-height:1.65 }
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
    details::details-content {
      interpolate-size:allow-keywords; height:0; overflow:clip;
      transition:height .26s cubic-bezier(.42,0,.22,1), content-visibility .26s allow-discrete;
    }
    details[open]::details-content { height:auto }
    details.reveal-now::details-content { transition:none }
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
.shortcut-head { margin:1.35rem 0 .65rem; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.5rem }
.shortcuts-title { margin:0; font-size:1.05rem }
#suggest-open { display:inline-flex; align-items:center; gap:.45rem; min-height:2.3rem; font-size:.92rem; color:var(--accent); background:var(--selected); border:1px solid transparent; padding:.35rem .72rem; border-radius:.62rem }
#suggest-open:hover { border-color:var(--accent) }
#suggest-open svg { width:1.12rem; height:1.12rem }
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
.card,.limit { background:var(--panel); border:1px solid var(--line); border-radius:.88rem; padding:.4rem 1.45rem }
.card h3 { font-size:1.12rem; margin:.72rem 0 .52rem }
.card+.card, [data-pane]+[data-pane]:not([hidden]) { margin-top:1rem }
.card>.help,.card>p { margin:.55rem 0 }
.card>p:last-child,.card>div.actions:last-child { margin-bottom:.85rem }
.card>a { display:inline-block; margin:.35rem 0 .8rem; font-size:.93rem }
.check { width:100%; align-items:center; font-weight:550; padding:.74rem 0 .28rem; justify-content:space-between }
.check input { order:1; position:relative; appearance:none; border:0; width:2.62rem; height:1.46rem; border-radius:1rem; margin:0; background:#64697e; padding:0; cursor:pointer }
.check input::before { content:""; position:absolute; inset:.19rem 1.35rem .19rem .19rem; background:white; border-radius:1rem }
.check input:checked { background:var(--toggle) }
.check input:checked::before { left:1.35rem; right:.19rem }
@media(forced-colors:active) { .check input { appearance:auto } .check input::before { display:none } }
.check+.help,.check+small { display:block; margin:0 3.5rem .85rem 0; font-size:.92rem; line-height:1.65 }
.check+.help+.check,.check+.check,.help+.social-rule,.check+.field,.check+small+.field,#connection .field:first-of-type { border-top:1px solid var(--line) }
.check:last-child { padding-bottom:.85rem }
.response-card .response-field { display:block; padding:1rem 0 .85rem; border-bottom:1px solid var(--line) }
.response-field>label { display:block; padding:0; margin-bottom:.65rem }
#response-tabs {
  display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); isolation:isolate;
  background:var(--field); border-radius:.72rem; padding:.25rem;
}
#response-tabs::before {
  content:""; grid-area:1 / 1; border-radius:.52rem; background:var(--selected);
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent) 55%,transparent);
  transform:translateX(calc(var(--choice)*100%)); z-index:-1
}
#response-tabs button {
  grid-row:1; color:var(--muted); background:transparent; font-weight:600; padding:.55rem .3rem;
  border:0; border-radius:.52rem; font-size:.95rem; white-space:normal; line-height:1.4; min-width:0;
}
#response-tabs button:first-child { grid-column:1 }
#response-tabs button:hover { color:var(--ink); background:color-mix(in srgb,var(--ink) 5%,transparent) }
#response-tabs [aria-checked=true] { color:var(--accent) }
#response-tabs [aria-checked=true]::before { content:"✓"; margin-right:.35em }
#response-tabs button:focus-visible { outline:2px solid var(--accent); outline-offset:-2px }
@media(prefers-reduced-motion:no-preference) {
  #response-tabs::before { transition:transform .26s cubic-bezier(.6,0,.28,1) }
  #response-tabs button { transition:color .18s,background .18s }
}
@media(max-width:34rem) {
  #response-tabs { grid-template-columns:1fr; grid-template-rows:repeat(3,1fr) }
  #response-tabs button { grid-row:auto; grid-column:1; text-align:left; padding-inline:.85rem }
  #response-tabs button:first-child { grid-row:1 }
  #response-tabs::before { transform:translateY(calc(var(--choice)*100%)) }
}
#quiet-override { color:var(--accent) }
#response-help { margin-top:.65rem }
.response-card #listening-gestures>.social-rule { border-top:1px solid var(--line) }
.response-card #voice-privacy { border-top:1px solid var(--line); padding-top:.9rem }
.response-card #voice-listening-cost { margin-top:.3rem }
#listening-gestures { display:flex; flex-direction:column; justify-content:flex-end }
#listening-gestures>.social-rule { flex:none }
.social-rule { padding:.35rem 0 .12rem }
#presence-options { padding-inline-start:clamp(.6rem,2vw,1.3rem); border-inline-start:2px solid var(--selected); margin-block:.35rem .8rem }
#presence-options+.social-rule, .social-rule+.social-rule, .social-rule+.field { border-top:1px solid var(--line) }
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
.save-bar .primary { position:relative }
.save-bar .primary:disabled { background:#383953; color:#c3c5da }
.save-check { display:none; position:absolute; inset:0; margin:auto; width:1.56rem; height:1.56rem; color:var(--on) }
.save-bar[data-kind=saved] { color:#9ef1cb; border-color:#436455 }
.save-bar[data-kind=saved] .save-symbol { display:none }
.save-bar[data-kind=saved] .primary { background:#20483d; color:transparent }
.save-bar[data-kind=saved] .save-check { display:block }
@media(forced-colors:active) {
  .save-bar[data-kind=saved] .primary { forced-color-adjust:none; color:transparent; background:Canvas; border:1px solid ButtonText }
  .save-check { color:ButtonText }
}
.save-symbol { flex:none; width:.6rem; height:.6rem; border-radius:50%; background:#f5bc76; box-shadow:0 0 0 4px #f5bc761a; margin:.2rem .16rem }
[data-kind=pending] .save-symbol { width:1.12rem; height:1.12rem; background:none; box-shadow:none; border:2px solid #515270; border-top-color:#d4d4ff }
[data-kind=error] .save-symbol { background:#ff838b; box-shadow:0 0 0 4px #ff838b1a }
[data-kind=error] #save-status { color:#ffbabe }
.save-bar[data-kind=reset] { width:fit-content; padding:.8rem 1.3rem; border-color:#436455; color:#9ef1cb }
.save-bar[data-kind=reset] .save-symbol { margin:0; width:1.25rem; height:1.25rem; background:var(--on); box-shadow:none; display:grid; place-items:center }
.save-bar[data-kind=reset] .save-symbol::before { content:""; width:.58rem; height:.3rem; border:solid #173d32; border-width:0 0 2px 2px; transform:translateY(-1px) rotate(-45deg) }
html { scroll-padding-bottom:calc(var(--save-height,0px) + 2rem) }
.settings .panels { padding-bottom:calc(2.6rem + env(safe-area-inset-bottom) + var(--save-height,0px)) }
@keyframes spin { to { transform:rotate(1turn) } }
@keyframes panel-enter { from { opacity:.25; transform:translateY(7px) } to { opacity:1; transform:translateY(0) } }
@keyframes tick { from { transform:scale(.65) } 65% { transform:scale(1.13) } to { transform:scale(1) } }
@media(prefers-reduced-motion:no-preference) {
  [data-kind=pending] .save-symbol { animation:spin .85s linear infinite }
  @keyframes save-confirm { from { background-color:#383953 } }
  @keyframes draw-check { from { stroke-dashoffset:1 } to { stroke-dashoffset:0 } }
  .save-bar[data-kind=saved] .primary { animation:save-confirm .24s ease-out }
  .save-bar[data-kind=saved] .save-check { animation:tick .4s ease-out }
  .save-bar[data-kind=saved] .save-check path { stroke-dasharray:1; animation:draw-check .29s .04s ease-out both }
  .save-bar[data-kind=saved]:not([hidden]) { transition:none }
  .save-bar[data-kind=saved][hidden] { transition-timing-function:cubic-bezier(.55,0,.8,.55),ease-in,linear }
  .save-bar { transition:transform .28s cubic-bezier(.2,.7,.25,1),opacity .2s ease,display .28s allow-discrete }
  .save-bar[hidden] { opacity:0; transform:translateY(calc(100% + 2rem)) }
  @starting-style { .save-bar:not([hidden],[data-kind=saved]) { opacity:0; transform:translateY(calc(100% + 2rem)) } }
  .interactive section:not(.inactive):not(:has([data-pane])), .interactive [data-pane]:not([hidden]) { animation:panel-enter .23s cubic-bezier(.2,.7,.25,1) }
  .check input { transition:background-color .18s ease }
  /* The leading edge sets off first in either direction. The trailing edge catches up after release. */
  .check input::before {
    transition-property:left,right;
    transition-duration:.27s;
    transition-timing-function:cubic-bezier(.32,.45,.34,1.23);
    transition-delay:0s,.036s;
  }
  .check input:checked::before { transition-delay:.036s,0s }
  .check:active input:enabled:not(:checked)::before { right:1.12rem }
  .check:active input:enabled:checked::before { left:1.12rem }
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

${dialogStyles}
${channelStyles}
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
@media(prefers-reduced-motion:no-preference) {
  .setting-tip:not([hidden]) { animation:dc-tip-pop 165ms ease-out }
  @keyframes dc-tip-pop {
    from { opacity:0; transform:scale(.9) }
    65% { opacity:1; transform:scale(1.025) }
    to { opacity:1; transform:scale(1) }
  }
}
.chat-preview { border-top:1px solid var(--line); padding:.4rem 0 .8rem }
.chat-preview summary { font-weight:600; color:var(--accent); display:flex; align-items:center; list-style:none }
.chat-preview summary::-webkit-details-marker { display:none }
.chat-preview[open] .disclosure { transform:rotate(45deg) }
.chat-preview textarea { margin-top:.45rem }
.chat-preview .actions { gap:.6rem; margin:.8rem 0 }
.chat-preview .actions small { flex:1 1 15rem }
.chat-stage { display:grid; grid-template-columns:2.6rem minmax(0,1fr); gap:.85rem; background:var(--paper);
  border:1px solid var(--line); padding:1rem; border-radius:.75rem; min-width:0 }
.chat-avatar { background:linear-gradient(145deg,var(--toggle),var(--primary)); width:2.6rem; height:2.6rem;
  padding:.23rem; border-radius:50%; color:white }
.chat-avatar svg { display:block; width:100% }
.chat-author { display:flex; gap:.46rem; align-items:center; flex-wrap:wrap }
.chat-author strong { color:#c2c3ff; overflow-wrap:anywhere }
.chat-author span { color:white; background:var(--primary); border-radius:.25rem; padding:0 .29rem;
  font-size:.7rem; font-weight:700; letter-spacing:.04em }
.chat-author time { color:var(--muted); font-size:.83rem }
#bubble-preview-list { list-style:none; padding:0; margin:.16rem 0 0; max-height:15rem; overflow:auto;
  white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.65 }
#bubble-preview-list li+li { margin-top:.22rem }
.chat-typing { display:flex; gap:.55rem; align-items:center; margin-top:.56rem; color:var(--muted); font-size:.85rem }
.chat-typing i,.chat-typing i::before,.chat-typing i::after { display:block; width:.33rem; height:.33rem;
  background:var(--accent); border-radius:50%; flex:none }
.chat-typing i { position:relative; margin-inline:.51rem }
.chat-typing i::before,.chat-typing i::after { content:""; position:absolute; left:-.51rem }
.chat-typing i::after { left:.51rem }
#bubble-notice:not(:empty) { display:block; margin-top:.55rem; font-variant-numeric:tabular-nums }
.volume-audition { display:flex; align-items:center; flex-wrap:wrap; gap:.6rem .85rem; margin-top:.6rem }
.volume-audition small { margin:0; flex:1 1 13rem }
#volume-sample { font-size:.92rem; min-height:2.4rem; padding:.35rem .75rem; display:inline-flex; align-items:center; gap:.55rem }
#volume-sample::before { content:""; width:.72rem; height:.78rem; background:currentColor; clip-path:polygon(8% 0,100% 50%,8% 100%) }
#volume-sample[aria-pressed=true] { color:white; background:var(--primary) }
#volume-sample[aria-pressed=true]::before { clip-path:none; border-radius:.14rem; height:.72rem }
@media (prefers-reduced-motion:no-preference) {
  #bubble-preview-list li { animation:dc-message .18s ease-out }
  @keyframes dc-message { from { opacity:.15; transform:translateY(4px) } }
  .chat-typing i,.chat-typing i::before,.chat-typing i::after { animation:dc-dots 1.15s ease-in-out infinite }
  .chat-typing i::before { animation-delay:-.16s }
  .chat-typing i::after { animation-delay:.16s }
  @keyframes dc-dots { 0%,65%,100% { background:#8486a8 } 32% { background:#e1e2ff } }
}
#volume-warning { color:#ffb474 }
@media(forced-colors:none) {
  .interactive .volume-slider {
    --knob:16px; --rail-height:4px; --zoom:1;
    --blurple:#5865f2; --pink:#e08ade; --high:#ffad66; --bubble:#010106;
    --start:calc(var(--knob)/2); --travel:calc(100% - var(--knob));
    --point:calc(var(--start) + var(--travel)*var(--ratio));
    --normal-point:calc(var(--start) + var(--travel)*var(--unity));
  }
  .interactive .volume-slider:is([data-thumb],[data-drag],:has(:focus-visible)) {
    --rail-height:6px; --zoom:1.25;
  }
  @media(hover:hover) {
    .interactive .volume-slider:hover { --rail-height:6px; --zoom:1.25 }
  }
  @media(max-width:67rem) {
    .interactive .volume-control { padding-top:1.45rem }
  }
  .interactive #callVolume {
    appearance:none; border:0; padding:0; touch-action:pan-y; background:transparent; position:relative;
  }
  .interactive .volume-slider::before {
    content:""; position:absolute; inset-inline:0; height:var(--rail-height); border-radius:4px; pointer-events:none;
    /* Only the grey mask moves. A fixed volume always has the same colour. */
    background:linear-gradient(to right,transparent var(--point),var(--edge) var(--point)),
      linear-gradient(to right,var(--blurple) var(--normal-point),var(--pink),var(--high) calc(100% - var(--start)));
  }
  .volume-slider[data-thumb] #callVolume { cursor:grab }
  .volume-slider[data-drag] #callVolume { cursor:grabbing }
  .interactive #callVolume::-webkit-slider-thumb { appearance:none; width:var(--knob); height:var(--knob);
    border-radius:50%; background:#fff; box-shadow:0 1px 4px #1116; transform:scale(var(--zoom)) }
  .interactive #callVolume::-moz-range-thumb { width:var(--knob); height:var(--knob); border:0;
    border-radius:50%; background:#fff; box-shadow:0 1px 4px #1116; transform:scale(var(--zoom)) }
  .interactive #volume-value {
    position:absolute; z-index:2; bottom:calc(50% + 19px); pointer-events:none;
    --half:1.9rem; left:clamp(1.4rem,var(--point),100% - 1.4rem); width:calc(2 * var(--half));
    visibility:hidden; opacity:0; transform:translate(-50%,4px); text-align:center;
    background:var(--bubble); color:var(--accent); font-size:.9rem; font-weight:650; line-height:2.1rem;
    border:1px solid #393b44; border-radius:.55rem; box-shadow:0 5px 14px #1113;
  }
  .interactive #volume-value { color:color-mix(in srgb,var(--accent),var(--pink) var(--mix)) }
  .interactive #callVolume[data-upper]+output { color:color-mix(in srgb,var(--pink),var(--high) var(--mix)) }
  .interactive .volume-slider::after {
    content:""; position:absolute; z-index:2; pointer-events:none; bottom:calc(50% + 19px);
    left:var(--point); width:9px; height:9px; background:var(--bubble);
    border:solid #393b44; border-width:0 1px 1px 0; visibility:hidden; opacity:0;
    transform:translate(-50%,calc(50% + 3px)) rotate(45deg);
  }
  .interactive .volume-slider:is([data-thumb],[data-drag],:has(:focus-visible)) #volume-value {
    visibility:visible; opacity:1; transform:translate(-50%,0);
  }
  .interactive .volume-slider:is([data-thumb],[data-drag],:has(:focus-visible))::after {
    visibility:visible; opacity:1; transform:translate(-50%,calc(50% - 1px)) rotate(45deg);
  }
}
@media(forced-colors:none) and (prefers-reduced-motion:no-preference) {
  .interactive .volume-slider::before { transition:height .16s ease-in-out }
  .interactive #callVolume::-webkit-slider-thumb { transition:transform .16s ease-in-out }
  .interactive #callVolume::-moz-range-thumb { transition:transform .16s ease-in-out }
  .interactive #volume-value,.interactive .volume-slider::after {
    transition:opacity .13s ease,transform .15s ease,visibility .15s }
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
.guide-choices,#voice-suggestion { display:flex; align-items:center; gap:.55rem; flex-wrap:wrap }
.guide-choices button { border-radius:2rem; min-height:2.2rem; font-size:.92rem; padding:.28rem .92rem; border:1px solid var(--edge); background:var(--field); font-weight:550 }
.guide-choices button[aria-pressed=true] { border-color:var(--accent); background:var(--selected); color:var(--accent) }
.guide-choices button::before { content:"✓ "; font-weight:700; visibility:hidden }
.guide-choices button[aria-pressed=true]::before { visibility:visible }
@media(max-width:560px) {
  .guide-choices { display:grid; grid-template-columns:1fr 1fr }
  .guide-choices button { padding-inline:.25rem }
  #first-guide summary { flex-wrap:wrap }
  #first-guide summary small { display:none }
  #first-guide summary .disclosure { margin-left:auto }
}
.shortcuts + #first-guide { margin-top:1rem }
#first-guide .help { font-size:.9rem }
#first-guide summary + .help { margin:0 0 .85rem }
#first-guide strong { color:var(--accent) }
.guide-steps { border-top:1px solid var(--line); padding:.65rem 0 .8rem; display:grid; font-size:.94rem }
.guide-steps div+div { margin-top:.42rem }
.guide-steps div { padding-left:1.15rem; position:relative }
.guide-steps div::before { position:absolute; content:""; left:.15rem; top:.62em; width:.43rem; height:.43rem; border-radius:50%; background:var(--accent) }
.guide-steps a { margin:0 .18em; white-space:nowrap }
#voice-suggestion { margin:.9rem 0; background:var(--selected); padding:.9rem 1rem; border-radius:.7rem; gap:1rem }
#voice-suggestion>div { flex:1 1 19rem; min-width:0; overflow-wrap:anywhere }
#voice-pair { display:block; color:var(--accent); margin:.12rem 0 }
#voice-suggestion button { background:var(--primary); color:white }
#voice-suggestion button:hover:enabled { background:var(--pressed) }
@media(prefers-reduced-motion:no-preference) {
  .guide-choices button { transition:color .16s, background .16s, border-color .16s }
}

.language { display:inline-flex; margin-left:auto; gap:.15rem; padding:.18rem; background:var(--field); border:1px solid var(--line); border-radius:.6rem }
.language button { min-height:1.9rem; padding:.15rem .66rem; background:none; border:0; border-radius:.42rem; font-size:.86rem; font-weight:500; color:var(--muted) }
.language button[aria-pressed=true] { color:#f4f5ff; background:var(--selected) }
.language button:enabled:hover { color:white; background:var(--edge) }
.language+#find-setting { margin-left:0 }
#support-open { display:flex; align-items:center; gap:.8rem; margin: auto 0 .48rem; min-height:2.85rem; background:none; border:0; color:var(--muted); font-weight:500; padding:.62rem .75rem; width:100% }
#support-open:hover,#support-open:focus-visible { color:#fff; background:#2a2c37 }
#support-open .nav-icon { color:#f699be; width:1.35rem; height:1.35rem; margin-inline:-.05rem }
#support-open .wave-palm { transform-box:view-box; transform-origin:12px 19.5px; transform:rotate(-17deg) }
#support-open+.live { margin-top:0 }
#support-dialog { padding:1.35rem; width:min(35rem,94vw); max-height:90dvh; overflow:auto }
#support-dialog h2 { margin:0; font-size:1.3rem }
#support-dialog .draft-head { display:flex; justify-content:space-between; align-items:center }
#support-dialog .support-links { display:grid; grid-template-columns:1fr 1fr; gap:.6rem; margin:1rem 0 }
#support-dialog .support-links a { display:flex; justify-content:space-between; gap:.3rem; padding:.7rem; color:var(--ink); border:1px solid var(--edge); background:var(--field); border-radius:.6rem; text-decoration:none }
#support-dialog a span { color:var(--accent) }
#support-dialog a:hover { border-color:var(--accent); background:var(--selected) }
#support-dialog .contacts { font-size:.92rem; margin-block:.8rem }
#support-dialog .contacts>div { display:flex; align-items:center; gap:.2rem .95rem; flex-wrap:wrap }
#contact-result { color:var(--on) }
#support-dialog .contacts button { display:inline-flex; min-width:0; max-width:100%; gap:.6rem; background:none; padding:0; min-height:1.8rem; font-size:inherit; align-items:center; font-weight:400; color:var(--ink) }
#support-dialog .contacts button span { color:var(--accent); flex:none }
#support-dialog .contacts button:hover span { text-decoration:underline }
#support-dialog .contacts b { user-select:text; min-width:0; overflow-wrap:anywhere; text-align:left }
#support-dialog .contacts a { display:inline-flex; gap:.25rem; align-items:center }
#support-dialog p,#support-dialog footer { color:var(--muted); font-size:.92rem }
#support-dialog footer { border-top:1px solid var(--line); margin-top:1.1rem; padding-top:.9rem; font-size:.84rem }
#support-dialog summary { color:var(--accent); cursor:pointer }
#support-data { border-radius:.6rem; margin:.5rem 0; padding:.9rem; background:var(--field); font-size:.9rem; white-space:pre-wrap; user-select:all }
#copy-result { margin-left:.6rem; color:var(--on) }
html[lang=en] .guide-steps a { margin:0 }
html[lang=en] .check { gap:1rem }
html[lang=en] .check input { flex:none }
html[lang=en] .subnav a { white-space:normal; line-height:1.35 }
html[lang=en] .interactions>summary { flex-wrap:wrap }
html[lang=en] .shortcuts a { min-width:0 }
@media (prefers-reduced-motion:no-preference) {
  #support-open:is(:hover,:focus-visible) .wave-palm { animation:dc-wave 840ms cubic-bezier(.42,0,.36,1) }
  @keyframes dc-wave {
    0%,100% { transform:rotate(-17deg); color:#f699be }
    13% { transform:rotate(-28deg) }
    32% { transform:rotate(9deg); color:#ffc4dd }
    51% { transform:rotate(-26deg) }
    69% { transform:rotate(4deg); color:#ffb5d3 }
    88% { transform:rotate(-19.5deg) }
  }
  .language button { transition:background .2s,color .2s }
}
@media(max-width:1000px) { .language+#find-setting { min-width:0 } .language+#find-setting kbd { display:none } }
@media(max-width:740px) { .topbar .crumb { display:none } .topbar { gap:.5rem } }
@media(max-width:500px) {
  #support-dialog .support-links { grid-template-columns:1fr }
  .language button { padding:.15rem .43rem }
  .language+#find-setting { font-size:0; gap:0; padding:.42rem; width:2.5rem; justify-content:center }
  .language+#find-setting svg { width:18px; height:18px }
  html[lang=en] .subnav { flex-wrap:wrap; gap:.5rem .9rem }
}

`;
