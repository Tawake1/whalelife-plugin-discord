/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { ui } from './locale.mjs';

// Include draft-only IDs without guessing their permissions or dropping them on refresh.
export function channelRows(channels, text, voice, social, inherit, tab) {
  const rows = [];
  const audio = tab === 'channel-voice';
  const requested = new Set(audio ? voice : [...text,...social]);
  const wrong = new Map();
  for (const item of channels) {
    if ((item.kind === 'voice') !== audio) {
      if (requested.has(item.id)) wrong.set(item.id,item);
      continue;
    }
    const explicit = (audio ? voice : text).has(item.id);
    const inherited = !audio && item.kind === 'thread' && inherit && text.has(item.parentId);
    rows.push({...item,explicit,inherited,participate:!audio && social.has(item.id)});
    requested.delete(item.id);
  }
  for (const id of requested) {
    const mismatch = wrong.get(id);
    rows.push({id,kind:'unknown',name:mismatch?.name,server:mismatch?.server,serverId:mismatch?.serverId,
      explicit:(audio ? voice : text).has(id),participate:!audio && social.has(id),wrongKind:Boolean(mismatch)});
  }
  return rows;
}

export function setupChannelHub(labels) {
  const root = document.getElementById('channel-hub');
  if (!root) return;
  const form = root.closest('form');
  const {channels,callChannel,socialChannels,replyIntent,inheritThreads} = form.elements;
  const list = document.getElementById('hub-list');
  const count = document.getElementById('hub-count');
  const notice = document.getElementById('hub-notice');
  const search = document.getElementById('hub-search');
  const filter = document.getElementById('hub-filter');
  const refresh = document.getElementById('hub-refresh');
  const issues = document.getElementById('hub-issues');
  const permissionsButton = document.getElementById('hub-permissions');
  const consent = document.getElementById('hub-consent');
  const closed = new Set();
  let showPermissions = false;
  let informed = channelIds(socialChannels.defaultValue).size > 0;
  consent.querySelector('[data-close]').onclick = ()=>consent.close();

  let tab, onlyEnabled, onlyIssues, data = [], state = '', pending, writing = false, limit = 60;
  const el = (tag,style,text) => {
    const node = document.createElement(tag);
    node.className = style;
    if (text !== undefined) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  };
  // Keep one hint outside the animated, clipped channel groups.
  const tip = el('div','hub-bubble-tip');
  tip.hidden = true;
  tip.setAttribute('aria-hidden','true'); // aria-description on each switch carries the same text.
  document.body.append(tip);
  const header = document.querySelector('.topbar');
  const saveBar = document.getElementById('save-bar');
  let anchor, hintTimer;
  function hideHint() {
    clearTimeout(hintTimer);
    anchor = null;
    tip.hidden = true;
  }
  function positionHint() {
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const top = Math.max(0,header?.getBoundingClientRect().bottom || 0);
    const bottom = saveBar && !saveBar.hidden ? saveBar.getBoundingClientRect().top : innerHeight;
    if (!rect.width || rect.bottom <= top || rect.top >= bottom) return hideHint();
    tip.textContent = anchor.dataset.hint;
    tip.hidden = false;
    const x = rect.left + (rect.width - tip.offsetWidth) / 2;
    const y = rect.top - tip.offsetHeight - 7;
    const below = rect.bottom + 7;
    const flip = y < top + 4 && bottom - rect.bottom > rect.top - top;
    tip.style.left = Math.max(8,Math.min(x,document.documentElement.clientWidth-tip.offsetWidth-8))+'px';
    tip.style.top = Math.max(4,Math.min(flip ? below : y,innerHeight-tip.offsetHeight-4))+'px';
  }
  function showHint(button,delay) {
    hideHint();
    anchor = button;
    if (delay) hintTimer = setTimeout(positionHint,320);
    else positionHint();
  }
  function followHint() { if (!tip.hidden) positionHint(); }
  window.addEventListener('resize',followHint);
  document.addEventListener('scroll',followHint,true);
  document.addEventListener('keydown',event=>{ if (event.key==='Escape') hideHint(); });
  const selected = row => row.explicit || row.inherited || row.participate;
  function write(field,id,on) {
    const ids = channelIds(field.value);
    if (on) ids.add(id); else ids.delete(id);
    field.value = [...ids].join('\n');
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function change(field,row,input,on) {
    const {id} = row;
    const max = field === channels ? 256 : field === socialChannels ? 32 : Infinity;
    if (on && channelIds(field.value).size >= max) {
      if (input.type === 'checkbox') input.checked = false;
      notice.textContent = ui('最多允许 ')+max+ui(' 个频道，请先关闭其他频道。');
      return;
    }
    if (field === socialChannels && on && !informed) {
      document.getElementById('hub-consent-room').textContent = [row.server,row.name || id].filter(Boolean).join(' / ');
      // Commit only the current prompt. A previous dialog's deferred close event may still be queued.
      consent.querySelector('.primary').onclick = ()=>{
        consent.close();
        if (!input.isConnected || tab !== 'channel-hub' || !replyIntent.checked || !channelIds(channels.value).has(id)) return;
        informed = true;
        change(field,row,input,true);
      };
      consent.showModal();
      return;
    }
    const removeSocial = field === channels && !on && channelIds(socialChannels.value).has(id);
    writing = true;
    try {
      if (removeSocial) write(socialChannels,id,false);
      write(field,id,on);
    } finally { writing = false; }
    draw();
    if (removeSocial) notice.textContent = ui('该频道的自主参与也已关闭，可在「查看更改」中核对。');
    if (!input.isConnected) filter.focus({preventScroll:true});
  }
  function toggleBubble(row,bubble) {
    const on = !channelIds(socialChannels.value).has(row.id);
    if (on && bubble.getAttribute('aria-disabled') === 'true') {
      notice.textContent = bubble.dataset.hint;
      return;
    }
    change(socialChannels,row,bubble,on);
  }
  function toggle(row,field,label) {
    const wrap = el('label','check hub-switch');
    wrap.title = label;
    const input = el('input','');
    input.type = 'checkbox';
    input.setAttribute('role','switch');
    input.setAttribute('aria-label',label+' · '+(row.server || '')+' / '+(row.name || row.id));
    input.addEventListener('change',()=>change(field,row,input,input.checked));
    wrap.append(input);
    return wrap;
  }
  let counter = 0;
  function permissions(row,box,actions) {
    // Animate many permission rows in one CSS layout pass, without measuring each row.
    const details = el('div','hub-details hub-fold');
    const content = el('div','hub-content');
    details.id = 'hub-perms-'+(++counter);
    const warning = el('button','hub-warning');
    warning.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M10.3 4a2 2 0 0 1 3.4 0l8.1 14A2 2 0 0 1 20 21H4a2 2 0 0 1-1.8-3Z"/><path d="M12 9v5m0 3v.1"/></svg>';
    warning.setAttribute('aria-controls',details.id);
    const missing = Object.entries(row.permissions || {}).filter(([,ok])=>!ok).map(([name])=>ui(name));
    const config = el('small','hub-fix');
    const hints = el('div','hub-perms');
    const guide = el('div','hub-fold');
    const explanation = el('small','hub-fix');
    const guideContent = el('div','hub-content');
    guideContent.append(explanation);
    guide.append(guideContent);
    guide.inert = true;
    if (!row.permissions) {
      hints.append(el('span','hub-unknown',row.wrongKind ?
        (tab === 'channel-voice' ? ui('类型不符，请改填语音频道 ID') : ui('这是语音频道，请检查文字频道 ID')) :
        ui('待核对 · 请检查 ID 和 Bot 的查看频道权限')));
    }
    for (const [name,ok] of Object.entries(row.permissions || {})) {
      if (ok) {
        const badge = el('span','hub-pass',ui(name));
        badge.append(el('span','sr-only',ui('，已允许')));
        hints.append(badge);
      }
      else {
        const button = el('button','hub-missing',ui(name));
        button.setAttribute('aria-expanded','false');
        button.setAttribute('aria-label',ui('缺少')+ui(name)+ui('权限，查看解决方法'));
        button.addEventListener('click',()=>{
          const hide = button.getAttribute('aria-expanded') === 'true';
          for (const other of hints.querySelectorAll('button')) other.setAttribute('aria-expanded','false');
          button.setAttribute('aria-expanded',String(!hide));
          const permission = name === '读取历史' ? ui('读取消息历史') :
            name === '发送消息' && row.kind === 'thread' ? ui('在讨论串中发送消息') : ui(name);
          explanation.textContent = ui('在 Discord 右键')+(row.kind === 'thread' ? ui('该讨论串的父频道') : ui('该频道'))+
            ui(' → 编辑频道 → 权限，选中 Bot 或它的角色，允许「')+permission+ui('」，保存后回来点「刷新」。');
          guide.inert = hide;
        });
        hints.append(button);
      }
    }
    content.append(hints,guide,config);
    details.append(content);
    box.append(details);
    actions.append(warning);
    function expand(open) {
      details.inert = !open;
      warning.setAttribute('aria-expanded',String(open));
      if (!open) {
        guide.inert = true;
        for (const button of hints.querySelectorAll('button')) button.setAttribute('aria-expanded','false');
      }
    }
    warning.addEventListener('click',()=>expand(details.inert));
    expand(showPermissions);
    function update(next) {
      const invalid = next.participate && (!next.explicit || !replyIntent.checked);
      config.hidden = !invalid;
      config.textContent = invalid ? ui('主动搭话需要独立开启接收和消息内容权限。') : '';
      const reason = !next.permissions ? hints.textContent : missing.length ? ui('缺少权限：')+missing.join(ui('、')) : config.textContent;
      warning.hidden = !reason || showPermissions;
      warning.title = reason;
      warning.setAttribute('aria-label',(next.name || next.id)+' · '+reason);
      if (!showPermissions && !reason) expand(false);
    }
    return {update,expand};
  }
  function makeRow(row) {
    const audio = row.kind === 'voice';
    const box = el('div','hub-row');
    const body = el('div','hub-body');
    const heading = el('div','hub-name');
    const icon = el('span','hub-icon',row.kind === 'unknown' ? '?' : '#');
    if (row.kind === 'thread') icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4v7q0 4 4 4h10m-5-5 5 5-5 5"/></svg>';
    if (audio) icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8M19 5q7 7 0 14"/></svg>';
    icon.setAttribute('aria-hidden','true');
    const voice = tab === 'channel-voice';
    const bubble = voice ? null : el('button','hub-bubble');
    if (bubble) {
      // Keep the original outline and tail. Each dot has its own phase on hover.
      bubble.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 1-2Z"/>'+
        '<circle cx="8" cy="10" r="1.2"/><circle cx="12" cy="10" r="1.2"/><circle cx="16" cy="10" r="1.2"/></svg>';
    }
    const inherited = el('small','hub-inherit',ui('随父频道'));
    heading.append(icon,el('strong','',row.name || row.id),inherited);
    body.append(heading);
    const actions = el('div','hub-actions');
    const checks = permissions(row,body,actions);
    if (bubble) {
      bubble.setAttribute('role','switch');
      bubble.setAttribute('aria-label',ui('允许主动搭话 · ')+[row.server,row.name || row.id].filter(Boolean).join(' / '));
      bubble.addEventListener('pointerenter',event=>{
        if (event.pointerType==='mouse') showHint(bubble,!matchMedia('(prefers-reduced-motion: reduce)').matches);
      });
      bubble.addEventListener('focus',()=>{ if (bubble.matches(':focus-visible')) showHint(bubble,false); });
      for (const event of ['pointerleave','blur','pointercancel']) bubble.addEventListener(event,()=>{
        if (anchor===bubble) hideHint();
      });
      bubble.addEventListener('click',()=>{ hideHint();toggleBubble(row,bubble); });
      actions.append(bubble);
    }
    const main = toggle(row,voice ? callChannel : channels,
      voice ? ui('允许通话') : row.kind === 'thread' ? ui('独立允许此讨论串') : ui('接收消息'));
    actions.append(main);
    box.append(body,actions);
    function update(next) {
      main.control.checked = next.explicit;
      inherited.hidden = !next.inherited;
      checks.update(next);
      if (bubble) {
        const enabled = Boolean(next.participate);
        if (enabled && bubble.dataset.enabled === 'false' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          bubble.animate?.([{scale:1},{scale:1.14,offset:.45},{scale:1}],{duration:270,easing:'ease-out'});
        }
        bubble.dataset.enabled = String(enabled);
        bubble.setAttribute('aria-checked',String(enabled));
        const blocked = !next.explicit ? (next.kind === 'thread' ? ui('请先独立允许此讨论串') : ui('请先开启频道接收')) :
          !replyIntent.checked ? ui('请先开启接收消息内容') : '';
        bubble.setAttribute('aria-disabled',String(!enabled && Boolean(blocked)));
        bubble.dataset.hint = enabled ? ui('关闭主动搭话') : blocked || ui('允许主动搭话');
        bubble.setAttribute('aria-description',bubble.dataset.hint);
        if (anchor===bubble) followHint();
      }
    }
    return {box,update,expand:checks.expand};
  }
  let displayed = new Map();
  function draw() {
    if (!tab || writing) return;
    const text = channelIds(channels.value), audio = channelIds(callChannel.value);
    const social = channelIds(socialChannels.value);
    const all = channelRows(data,text,audio,social,inheritThreads.checked,tab);
    const term = search.value.trim().toLowerCase();
    const abnormal = row=>!row.permissions || Object.values(row.permissions).includes(false) ||
      (row.participate && (!row.explicit || !replyIntent.checked));
    const matches = all.filter(row=>(!onlyEnabled || selected(row)) && (!onlyIssues || abnormal(row)) &&
      [row.server,row.name,row.id].join(' ').toLowerCase().includes(term));
    const enabled = all.filter(selected).length;
    filter.setAttribute('aria-pressed',String(onlyEnabled));
    issues.setAttribute('aria-pressed',String(onlyIssues));
    count.textContent = ui('已开启 ')+enabled+' / '+all.length+ui(' 个频道')+
      (term || onlyIssues ? ui('　找到 ')+matches.length+ui(' 个') : '');
    const warn = social.size && (!replyIntent.checked || [...social].some(id=>!text.has(id)));
    notice.textContent = state || (warn ? ui('请核对文字频道。自主参与需要单独开启接收和消息内容权限。') : '');
    const page = matches.slice(0,limit);
    // Keep switches mounted on normal toggles so keyboard focus and the spring animation survive.
    if (displayed.size && displayed.size === page.length &&
        page.every(row=>displayed.has(row.id))) {
      for (const row of page) displayed.get(row.id).update(row);
      return;
    }
    const groups = new Map();
    displayed = new Map();
    hideHint();
    list.replaceChildren();
    for (const row of page) {
      const key = row.serverId || '';
      if (!groups.has(key)) {
        const group = el('details','hub-group');
        group.open = Boolean(term) || !closed.has(key);
        const summary = el('summary','');
        const title = row.server || ui('未能匹配的频道');
        const total = el('small','');
        summary.append(el('strong','',title),total);
        group.append(summary);
        group.addEventListener('toggle',()=>{
          if (group.isConnected && !search.value.trim()) {
            if (group.open) closed.delete(key); else closed.add(key);
          }
        });
        groups.set(key,{group,total,n:0});
        list.append(group);
      }
      const entry = groups.get(key);
      entry.total.textContent = ++entry.n+ui(' 个频道');
      const ref = makeRow(row);
      ref.update(row);
      displayed.set(row.id,ref);
      entry.group.append(ref.box);
    }
    if (matches.length > limit) {
      const more = el('button','hub-more',ui('显示更多 · 剩余 ')+(matches.length-limit));
      more.addEventListener('click',()=>{ limit+=60; draw(); });
      list.append(more);
    } else if (!matches.length && !pending) {
      const hint = term ? ui('没有找到频道，试试服务器名或频道 ID。') : onlyIssues ? ui('当前筛选范围内没有发现异常。') : onlyEnabled ? ui('当前没有开启的频道。取消「仅看已开启」可查看全部。') :
        ui('没有可列出的频道。确认 Bot 已加入服务器，也可以展开高级设置手填 ID。');
      list.append(el('p','hub-empty',hint));
    }
  }
  async function load() {
    pending?.abort();
    const current = new AbortController();
    pending = current;
    refresh.disabled = true;
    state = ui('正在读取频道…');
    notice.textContent = state;
    try {
      const res = await fetch('/plugins/discord/channel-list',{cache:'no-store',
        signal:AbortSignal.any([current.signal,AbortSignal.timeout(8000)])});
      if (!res.ok) throw Error();
      const result = await res.json();
      if (current.signal.aborted) return;
      state = result.online ? '' : ui('Bot 尚未连接。可先手动填写 ID，连接后再刷新。');
      data = result.channels.sort((a,b)=>a.server.localeCompare(b.server,'zh-CN') ||
        a.serverId.localeCompare(b.serverId) || a.name.localeCompare(b.name,'zh-CN'));
      labels.clear();
      for (const row of data) labels.set(row.id,row.server+' / '+row.name+' · '+row.id);
    } catch {
      if (current.signal.aborted) return;
      data = [];
      state = ui('暂时无法读取频道，请刷新重试。已填写的 ID 保留在草稿中。');
    } finally {
      if (pending === current) {
        pending = undefined;
        refresh.disabled = false;
        displayed.clear();
        draw();
      }
    }
  }
  function navigate() {
    const next = root.classList.contains('inactive') ? null : root.querySelector('[data-pane]:not([hidden])')?.dataset.pane;
    if (tab === next) return;
    const entering = !tab;
    hideHint();
    tab = next;
    displayed.clear();
    if (!tab) { pending?.abort(); return; }
    onlyEnabled = onlyIssues = false;
    search.value = '';
    limit = 60;
    if (entering) load();
    draw();
  }
  for (const field of [channels,callChannel,socialChannels,inheritThreads,replyIntent])
    field.addEventListener('input',draw);
  const summary = document.getElementById('social-channel-count');
  if (summary) {
    const summarize = ()=>{
      const ids = channelIds(socialChannels.value);
      const allowed = channelIds(channels.value);
      const pending = ids.size && (!replyIntent.checked || [...ids].some(id=>!allowed.has(id)));
      const edited = socialChannels.value !== socialChannels.defaultValue;
      summary.textContent = pending ? ui('请核对接收和消息内容权限') :
        edited ? ui('已选 ')+ids.size+ui(' 个频道 · 未保存') : ids.size ? ui('已在 ')+ids.size+ui(' 个频道开启') : ui('尚未开启');
    };
    for (const field of [channels,socialChannels,replyIntent]) field.addEventListener('input',summarize);
    summarize();
  }
  search.addEventListener('input',()=>{ limit=60; displayed.clear(); draw(); });
  search.addEventListener('keydown',event=>{ if (event.key === 'Enter') event.preventDefault(); });
  filter.addEventListener('click',()=>{ onlyEnabled=!onlyEnabled; limit=60; displayed.clear(); draw(); });
  permissionsButton.addEventListener('click',()=>{
    showPermissions = !showPermissions;
    permissionsButton.setAttribute('aria-expanded',String(showPermissions));
    permissionsButton.setAttribute('aria-label',showPermissions ? ui('收起权限') : ui('查看权限'));
    for (const ref of displayed.values()) ref.expand(showPermissions);
    draw();
  });
  issues.addEventListener('click',()=>{ onlyIssues=!onlyIssues; limit=60; displayed.clear(); draw(); });
  document.addEventListener('click',event=>{
    const link = event.target.closest('a[data-focus-room]');
    if (!link || tab !== 'channel-voice' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    search.value = link.dataset.focusRoom;
    onlyEnabled = onlyIssues = false;
    displayed.clear();
    draw();
    search.focus({preventScroll:true});
  });
  refresh.addEventListener('click',()=>{
    if (matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      refresh.querySelector('svg').animate([{transform:'rotate(0deg)'},{transform:'rotate(360deg)'}],
        {duration:480,easing:'cubic-bezier(.22,.65,.32,1)'});
    }
    load();
  });
  document.addEventListener('discord-pane',navigate);
  const live = document.querySelector('.live-dot');
  let online = live?.dataset.online;
  document.addEventListener('discord-status',()=>{
    if (online === live?.dataset.online) return;
    online = live?.dataset.online;
    if (tab) load();
  });
  document.getElementById('hub-board').hidden = false;
  navigate();
}

export const channelStyles = `
#channel-hub .hub-options { display:grid; grid-template-columns:1fr 1fr; gap:.32rem 1.8rem; padding:.9rem 1.15rem }
.hub-options .check { padding:0; gap:.85rem; border:none; font-size:.96rem }
.hub-options p.help { grid-column:1/-1; margin:0; font-size:.88rem }
.hub-options #reply-help { margin-top:.3rem }
#channel-hub .hub-manual { padding:0 1.15rem; margin:.8rem 0; background:transparent }
.hub-group>summary,.hub-manual>summary { display:flex; align-items:center; gap:.8rem; cursor:pointer;
  margin:0; padding:.78rem 0; font-size:.94rem; font-weight:550; color:var(--accent); list-style:none }
.hub-group>summary::before,.hub-manual>summary::after { content:""; width:.43rem; height:.43rem;
  border:solid currentColor; border-width:0 2px 2px 0; transform:rotate(-45deg); margin:0 .14rem; flex:none }
.hub-group[open]>summary::before,.hub-manual[open]>summary::after { transform:rotate(45deg) translate(-1px,-1px) }
.hub-manual>summary::after { margin-left:auto }
.hub-group summary::-webkit-details-marker,.hub-manual summary::-webkit-details-marker { display:none }
.hub-controls,.hub-tools { display:flex; align-items:center }
.hub-controls { flex-wrap:wrap; gap:.55rem; margin-top:.85rem }
#hub-search { flex:1 1 14rem; min-width:0 }
.hub-tools { gap:.24rem; margin-left:auto }
.hub-tools button { color:var(--muted); background:transparent; font-size:.94rem; min-height:2.5rem; padding:.4rem .7rem; border-radius:.55rem }
.hub-tools button:is(:hover:enabled,:focus-visible) { background:#3b3d49; color:white }
#hub-permissions[aria-expanded=true],:is(#hub-filter,#hub-issues)[aria-pressed=true] { color:#dcdcff; background:var(--selected); border-color:#7b7cd1 }
.hub-divider { width:1px; height:1.35rem; background:var(--edge); margin:0 .38rem }
.hub-tools .hub-tool { position:relative; display:grid; place-items:center; width:2.5rem; padding:0 }
.hub-tool svg { width:1.35rem; height:1.35rem; fill:none; stroke:currentColor; stroke-width:2; stroke-linejoin:round; stroke-linecap:round }
.hub-tool::after { content:attr(aria-label); position:absolute; z-index:4; bottom:calc(100% + .38rem); right:0;
  white-space:nowrap; pointer-events:none; visibility:hidden; font-size:.85rem; font-weight:500; color:white;
  background:#14151b; padding:.4rem .64rem; border-radius:.4rem; box-shadow:0 .18rem .55rem #0004 }
.hub-tool:focus-visible::after { visibility:visible }
@media(hover:hover) {
  .hub-tool:hover::after { visibility:visible }
}
#hub-count,#hub-notice { font-size:.9rem; line-height:1.45; margin-top:.7rem; color:var(--muted) }
#hub-notice { color:#ffca9b }
#hub-notice:empty { display:none }
.hub-group { border:1px solid var(--line); background:var(--panel); border-radius:.9rem; margin-top:.8rem; overflow:hidden }
.hub-group>summary { padding:.86rem 1.15rem; background:#282a34; color:var(--ink); font-size:1.04rem }
.hub-group>summary:hover { background:#32343f }
.hub-group>summary strong { overflow-wrap:anywhere; unicode-bidi:plaintext }
.hub-group>summary small { margin-left:auto; white-space:nowrap; font-weight:450 }
.hub-row { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; padding:.42rem 1.15rem; border-top:1px solid var(--line) }
.hub-row:hover,.hub-row:focus-within { background:#30323d }
.hub-body { min-width:0; padding-right:.5rem }
.hub-name,.hub-perms,.hub-actions { display:flex; align-items:center; flex-wrap:wrap; gap:.4rem .55rem }
.hub-name strong { font-size:1.03rem; font-weight:600; overflow-wrap:anywhere; unicode-bidi:plaintext }
.hub-icon { font-weight:600; font-size:1.25rem; color:var(--accent); line-height:1; width:1rem }
.hub-icon svg { display:block; width:1.15rem; height:1.15rem }
button.hub-bubble { display:grid; place-items:center; position:relative; padding:0; width:2.4rem; min-height:2.4rem;
  background:transparent; color:#b3b6c8; border-radius:.55rem }
.hub-bubble svg { display:block; width:1.42rem; height:1.42rem; overflow:visible; pointer-events:none }
.hub-bubble path { fill:none; stroke:currentColor; stroke-width:1.8; stroke-linejoin:round }
.hub-bubble circle { fill:currentColor }
.hub-bubble[data-enabled=true] { color:var(--on) }
.hub-bubble[data-enabled=true] path { fill:currentColor; stroke-width:0 }
.hub-bubble[data-enabled=true] circle { fill:#213e39 }
button.hub-bubble[aria-disabled=true] { color:#777c8f; cursor:not-allowed }
button.hub-bubble[aria-disabled=false]:hover { background:#414452; color:#d6daee }
.hub-bubble[data-enabled=true]:is(:hover:enabled,:focus-visible) { color:var(--on); background:#213e39 }
.hub-bubble-tip { pointer-events:none; position:fixed; z-index:12; text-align:center;
  padding:.37rem .7rem; border:1px solid #4a4c5b; color:var(--ink);
  background:#17181f; box-shadow:0 4px 14px #0004; font-size:.85rem; font-weight:500; border-radius:.5rem;
  width:max-content; max-width:min(21rem,calc(100vw - 16px)) }
@media(prefers-reduced-motion:no-preference) {
  @keyframes hub-wiggle {
    0%,100% { transform:translateX(0) }
    18% { transform:translateX(-2.3px) }
    38% { transform:translateX(2.3px) }
    58% { transform:translateX(-1.3px) }
    78% { transform:translateX(1.3px) }
  }
  @keyframes hub-pulse {
    0%,46%,100% { fill:#62ad8a; transform:scale(1) }
    22% { fill:#9affcc; transform:scale(1.3) }
  }
  .hub-bubble[data-enabled=true] path { transition:fill .16s,stroke-width .16s }
  .hub-bubble[data-enabled=true] circle { transform-box:fill-box; transform-origin:center }
  .hub-bubble circle:nth-of-type(2) { --phase:.17s }
  .hub-bubble circle:nth-of-type(3) { --phase:.34s }
  .hub-bubble[aria-disabled=false][data-enabled=false]:focus-visible svg { animation:hub-wiggle .49s ease-in-out }
  .hub-bubble[data-enabled=true]:focus-visible path { fill:#317957; stroke-width:1.3 }
  .hub-bubble[data-enabled=true]:focus-visible circle { animation:hub-pulse 1.08s var(--phase,0s) ease-in-out infinite both }
  @media(hover:hover) {
    .hub-bubble[aria-disabled=false][data-enabled=false]:hover svg { animation:hub-wiggle .49s ease-in-out }
    .hub-bubble[data-enabled=true]:hover path { fill:#317957; stroke-width:1.3 }
    .hub-bubble[data-enabled=true]:hover circle { animation:hub-pulse 1.08s var(--phase,0s) ease-in-out infinite both }
  }
}
@media(forced-colors:active) {
  .hub-bubble[data-enabled=true] path { fill:ButtonText!important }
  .hub-bubble[data-enabled=true] circle { fill:ButtonFace!important }
}
.social-channel-entry { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:.5rem; padding:.55rem 0 }
.social-channel-entry a { font-weight:550; font-size:.94rem }
#social-channel-count { color:var(--accent); font-size:.92rem }
.hub-inherit { color:var(--accent); font-size:.81rem }
.hub-fold { display:grid; grid-template-rows:1fr }
.hub-fold[inert] { grid-template-rows:0fr; opacity:0; pointer-events:none }
.hub-content { min-height:0; overflow:clip; display:flex; flex-direction:column; justify-content:flex-end }
.hub-content>* { flex:none }
@media(prefers-reduced-motion:no-preference) {
  .hub-fold { transition:grid-template-rows 230ms cubic-bezier(.4,0,.2,1),opacity 150ms ease }
  .hub-fold[inert] { transition-duration:180ms,150ms }
}
.hub-perms { margin-top:.4rem; font-size:.82rem; gap:.36rem }
.hub-pass,button.hub-missing { padding:.13rem .48rem; font-weight:550; color:#84e7b9; background:#213e39; border-radius:.4rem }
.hub-pass::before,.hub-missing::before { content:"✓"; font-weight:700; margin-right:.32em }
button.hub-missing { border:0; min-height:0; background:#512f3a; color:#ffabae; font-size:inherit }
button.hub-missing::before { content:"✕" }
button.hub-missing:hover:enabled,button.hub-missing[aria-expanded=true] { background:#713844; color:#ffd0cf }
.hub-fix,.hub-unknown { color:#ffca9b }
.hub-fix { display:block; font-size:.86rem; margin-top:.4rem }

.hub-actions { flex-wrap:nowrap; gap:.32rem }
.hub-row .hub-switch { display:flex; padding:0; margin:0; border:0; gap:.8rem; color:#dcdeec; font-size:.94rem; font-weight:500 }
.hub-actions .hub-switch { width:auto; min-height:2.6rem }
button.hub-warning { display:grid; place-items:center; color:#ffc180; background:transparent; width:2.1rem; min-height:2.4rem; padding:0 }
.hub-warning svg { width:1.16rem; height:1.16rem }
button.hub-warning:is(:hover:enabled,[aria-expanded=true]) { color:#ffcb8a; background:#503b30 }
#hub-consent .draft-foot { justify-content:flex-end }
#hub-consent-room { unicode-bidi:isolate; overflow-wrap:anywhere }
.hub-more,.hub-empty { width:100%; margin:1rem 0 }
.hub-empty { padding:1.55rem; text-align:center; border:1px dashed var(--edge); border-radius:.85rem; color:var(--muted); font-size:.96rem }
@media(max-width:65rem) {
  #channel-hub .hub-options { grid-template-columns:1fr; gap:.6rem }
}
@media(max-width:39rem) {
  .hub-row { padding:.44rem .72rem }
  .hub-actions { gap:.25rem; align-self:start }
  button.hub-bubble { width:2.25rem }
  .hub-perms { gap:.3rem; font-size:.79rem }
  .hub-body { display:contents }
  .hub-body>.hub-name { padding-right:.45rem }
  .hub-details { grid-column:1/-1 }
  .hub-actions { grid-column:2; grid-row:1 }
  #hub-search { flex-basis:100% }
  .hub-tools { width:100%; gap:.12rem }
  .hub-divider { margin:0 .24rem 0 auto }
  .hub-tools button { padding-inline:.35rem; font-size:.87rem; min-height:2.75rem }
  .hub-tools .hub-tool { width:2.75rem }
  .hub-group>summary { padding:.8rem .9rem }
}
@media(prefers-reduced-motion:no-preference) {
  @keyframes hub-lift { 42% { transform:translateY(-2px) } }
  @keyframes hub-check { from { stroke-dashoffset:1 } to { stroke-dashoffset:0 } }
  @keyframes hub-turn { 45% { rotate:50deg } }
  #hub-permissions svg,.nav-icon .shield { --gesture:hub-lift .42s ease }
  .hub-tick { --gesture:hub-check .36s .05s ease-out backwards; stroke-dasharray:1 }
  #hub-refresh svg { --gesture:hub-turn .44s ease }
  .hub-tool:focus-visible :is(svg,.hub-tick) { animation:var(--gesture) }
  @media(hover:hover) {
    .hub-tool:hover :is(svg,.hub-tick) { animation:var(--gesture) }
  }
  .hub-group>summary::before,.hub-manual>summary::after { transition:transform .2s ease }
  .hub-group[open]>.hub-row { animation:panel-enter .18s ease-out }
}
`;
