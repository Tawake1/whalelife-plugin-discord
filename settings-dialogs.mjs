/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { ui } from './locale.mjs';
export const settingsDialogs = `
  <dialog id="edit-review" class="draft-dialog" aria-labelledby="review-title">
    <div class="draft-head"><h2 id="review-title">未保存的更改</h2>
      <button type="button" data-close>关闭</button></div>
    <div id="review-rows" class="draft-scroll"></div>
    <small>撤销只影响这一项。关闭后，点「保存更改」才会生效。</small>
  </dialog>
  <dialog id="channel-picker" class="draft-dialog" aria-labelledby="picker-title">
    <div class="draft-head"><h2 id="picker-title">选择频道</h2>
      <button type="button" id="picker-refresh">刷新</button></div>
    <div class="picker-filter">
      <select id="picker-server" aria-label="按服务器筛选"></select>
      <input type="search" id="picker-query" aria-label="搜索频道" placeholder="搜服务器、频道名或 ID" autocomplete="off" maxlength="120" autofocus>
    </div>
    <small id="picker-help" role="status"></small>
    <div id="picker-rows" class="draft-scroll"></div>
    <div class="draft-foot">
      <button type="button" id="picker-selected" aria-pressed="false">只看已选</button>
      <button type="button" data-close>取消</button>
      <button type="button" id="picker-apply" class="primary">填入设置</button>
    </div>
  </dialog>`;

// Both dialogs operate on the unsaved form. Only the existing Save button submits it.
export function channelIds(value) {
  return new Set(value.split(/[\s,，]+/u).filter(Boolean));
}

export function channelEdits(el, labels) {
  if (!['channels','callChannel','socialChannels'].includes(el.name)) return [];
  const before = channelIds(el.defaultValue);
  const after = channelIds(el.value);
  const describe = (from,to,action) => [...from].filter(id=>!to.has(id))
    .map(id=>action+' '+(labels.get(id) || id)).join('\n');
  return [describe(before,after,ui('移除')),describe(after,before,ui('新增'))];
}

export function setupReview(trigger, edits, originalIndex, restore, labels) {
  const dialog = document.getElementById('edit-review');
  const rows = document.getElementById('review-rows');
  function value(el, before) {
    if (el.type === 'checkbox') return (before ? el.defaultChecked : el.checked) ? ui('开启') : ui('关闭');
    if (el.tagName === 'SELECT') return el.options[before ? originalIndex(el) : el.selectedIndex]?.textContent || ui('未选择');
    const text = before ? el.defaultValue : el.value;
    if (!text) return ui('未填写');
    if (el.name === 'callVolume') return text + '%';
    return text;
  }
  function show() {
    const changes = edits();
    if (!changes.length) { dialog.close(); return; }
    document.getElementById('review-title').textContent = ui('未保存的更改 · ') + changes.length;
    rows.replaceChildren(...changes.map((el,index)=>{
      const row = document.createElement('div');
      row.className = 'review-row';
      const info = document.createElement('div');
      const path = document.createElement('small');
      const section = el.closest('section');
      const pane = el.closest('[data-pane]')?.dataset.pane;
      const tab = [...section.querySelectorAll('.subnav a')].find(a=>a.hash.slice(1)===pane);
      path.textContent = [section.querySelector('h2').textContent.trim(),tab?.textContent.trim()].filter(Boolean).join(' / ');
      const label = document.createElement('strong');
      label.textContent = el.getAttribute('aria-label') || el.labels?.[0]?.textContent.trim() || el.name;
      const diff = document.createElement('div');
      diff.className = 'review-diff';
      if (el.type === 'password' || el.name === 'token') {
        diff.textContent = ui('已输入新令牌，内容已隐藏');
      } else {
        const from = document.createElement('del');
        const to = document.createElement('ins');
        const [removed,added] = channelEdits(el,labels);
        if (removed || added) {
          diff.classList.add('channel-edits');
          if (removed) { from.textContent = removed; diff.append(from); }
          if (added) { to.textContent = added; diff.append(to); }
        } else {
          from.textContent = value(el,true);
          to.textContent = value(el,false);
          diff.append(from,' → ',to);
        }
      }
      info.append(path,label,diff);
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.textContent = ui('撤销');
      undo.setAttribute('aria-label',ui('撤销「')+label.textContent+ui('」的更改'));
      undo.addEventListener('click',()=>{
        restore([el]);
        show();
        const buttons = rows.querySelectorAll('button');
        (buttons[index] || buttons[index-1])?.focus();
      });
      row.append(info,undo);
      return row;
    }));
  }
  trigger.addEventListener('click',()=>{
    if (!edits().length) return;
    show();
    dialog.showModal();
    rows.scrollTop = 0;
  });
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>rows.replaceChildren());
}

export function setupChannelPicker(labels) {
  const dialog = document.getElementById('channel-picker');
  if (!dialog) return;
  const rows = document.getElementById('picker-rows');
  const server = document.getElementById('picker-server');
  const query = document.getElementById('picker-query');
  const selected = document.getElementById('picker-selected');
  const apply = document.getElementById('picker-apply');
  const help = document.getElementById('picker-help');
  const refresh = document.getElementById('picker-refresh');
  const names = {channels:ui('群聊频道与讨论串'),callChannel:ui('语音频道'),socialChannels:ui('允许自主参与的频道')};
  const kinds = {text:ui('文字频道'),thread:ui('讨论串'),voice:ui('语音频道')};
  let guidance = '';
  let field, chosen, entries, request, onlySelected, limit;
  function updateCount() {
    selected.textContent = (onlySelected ? ui('显示全部') : ui('只看已选')) + ' · ' + chosen.size;
    selected.setAttribute('aria-pressed',String(onlySelected));
    apply.disabled = refresh.disabled || chosen.size > limit;
    if (refresh.disabled) return;
    help.textContent = chosen.size > limit ? ui('最多可选 ')+limit+ui(' 个频道，请减少选择。') : guidance;
  }
  function channelRow(item) {
    const label = document.createElement('label');
    label.className = 'picker-row';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = item.id;
    input.checked = chosen.has(item.id);
    const text = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = item.name || ui('手动填写或暂不可见');
    const meta = document.createElement('small');
    meta.textContent = [item.server,kinds[item.kind],item.id].filter(Boolean).join(' · ');
    text.append(title,meta);
    if (item.warning || item.allowed === false) {
      const hint = document.createElement('small');
      hint.className = 'picker-warning';
      hint.textContent = item.warning || (item.kind === 'voice' ? ui('缺少连接或说话权限') : ui('缺少发送消息权限'));
      text.append(hint);
    }
    input.addEventListener('change',()=>{
      if (input.checked) chosen.add(item.id);
      else chosen.delete(item.id);
      updateCount();
      if (onlySelected) {
        const next = label.nextElementSibling || label.previousElementSibling;
        label.remove();
        if (!chosen.size) { onlySelected=false; filter(); selected.focus(); }
        else if (!next) { filter(); selected.focus(); }
        else (next.querySelector('input') || next).focus();
      }
    });
    label.append(input,text);
    return label;
  }
  function filter() {
    const term = query.value.trim().toLowerCase();
    const matches = entries.filter(item=>(!onlySelected || chosen.has(item.id)) &&
      (!server.value || item.serverId===server.value) &&
      [item.server,item.name,item.id].join(' ').toLowerCase().includes(term));
    rows.replaceChildren();
    rows.scrollTop = 0;
    if (!matches.length) rows.textContent = onlySelected ? ui('没有符合条件的已选频道。') : ui('没有找到频道，可更换筛选条件或手动填写 ID。');
    // Keep large servers responsive, including when filtering by a thread ID.
    let offset = 0;
    function more() {
      const batch = matches.slice(offset,offset+80);
      offset += batch.length;
      rows.append(...batch.map(channelRow));
      if (offset < matches.length) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = ui('显示更多（剩余 ')+(matches.length-offset)+'）';
        button.addEventListener('click',()=>{ button.remove(); more(); });
        rows.append(button);
      }
    }
    more();
    updateCount();
  }
  function populate(data) {
    const voice = field.name === 'callChannel';
    const social = field.name === 'socialChannels';
    const allowed = channelIds(field.form.elements.channels.value);
    const map = new Map();
    if (data.online) labels.clear();
    for (const item of data.channels) {
      labels.set(item.id,item.server+' / '+item.name+' · '+item.id);
      if ((item.kind === 'voice') !== voice || (social && !allowed.has(item.id))) continue;
      map.set(item.id,item);
    }
    // Preserve IDs entered by hand, uncached threads and selections outside a filter.
    for (const id of chosen) {
      if (!map.has(id)) map.set(id,{id,warning:social && !allowed.has(id) ? ui('已不在文字频道名单中，请核对') : ''});
    }
    entries = [...map.values()].sort((a,b)=>(a.server||'').localeCompare(b.server||'','zh-CN') ||
      (a.name||'').localeCompare(b.name||'','zh-CN'));
    const servers = new Map(entries.filter(item=>item.serverId).map(item=>[item.serverId,item.server]));
    const previous = server.value;
    server.replaceChildren(new Option(ui('全部服务器'),''));
    for (const [id,name] of servers) server.add(new Option(name,id));
    if (servers.has(previous)) server.value = previous;
    guidance = data.error || (!data.online ? ui('Bot 尚未连接。先保存连接设置，或返回手动填写 ID。') :
      social ? ui('只列出已开启的文字频道和讨论串，包括未保存的选择。') :
      ui('只列出当前 Bot 可见的')+(voice ? ui('普通语音频道。') : ui('文字频道和已缓存的活跃讨论串。'))+ui('找不到时可手填 ID。'));
    filter();
  }
  async function load() {
    request?.abort();
    const current = new AbortController();
    request = current;
    refresh.disabled = apply.disabled = true;
    help.textContent = ui('正在读取频道…');
    try {
      const res = await fetch('/plugins/discord/channel-list',{cache:'no-store',
        signal:AbortSignal.any([current.signal,AbortSignal.timeout(8000)])});
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!current.signal.aborted) populate(data);
    } catch {
      if (!current.signal.aborted) populate({channels:[],error:ui('暂时无法读取频道。可刷新重试或手动填写 ID。')});
    } finally {
      if (request === current) {
        refresh.disabled = false;
        updateCount();
      }
    }
  }
  for (const button of document.querySelectorAll('[data-picker]')) {
    button.hidden = false;
    button.addEventListener('click',()=>{
      field = document.getElementById(button.dataset.picker);
      chosen = channelIds(field.value);
      limit = field.name === 'socialChannels' ? 32 : field.name === 'channels' ? 256 : Infinity;
      document.getElementById('picker-title').textContent = names[field.name];
      onlySelected = false;
      query.value = '';
      entries = [];
      rows.replaceChildren();
      server.replaceChildren(new Option(ui('全部服务器'),''));
      updateCount();
      dialog.showModal();
      load();
    });
  }
  selected.addEventListener('click',()=>{
    onlySelected = !onlySelected;
    server.value = query.value = '';
    filter();
  });
  query.addEventListener('input',filter);
  server.addEventListener('change',filter);
  refresh.addEventListener('click',load);
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    request?.abort();
    rows.replaceChildren();
    entries = [];
  });
  apply.addEventListener('click',()=>{
    const previous = channelIds(field.value);
    if (previous.size !== chosen.size || [...chosen].some(id=>!previous.has(id))) {
      field.value = [...chosen].join('\n');
      field.dispatchEvent(new Event('input',{bubbles:true}));
      field.dispatchEvent(new Event('change',{bubbles:true}));
    }
    dialog.close();
  });
}

export const dialogStyles = `
button.choose-channel { margin-top:.6rem; padding:.32rem .8rem; min-height:2.25rem;
  color:#cccdff; background:#3a3a58; font-size:.92rem; border-radius:.48rem }
.choose-channel::before { content:"＋"; margin-right:.38rem }
#review-edits { background:#393b49 }
#review-edits:hover:enabled,button.choose-channel:hover:enabled { background:#50516b }
.draft-dialog { width:min(38rem,calc(100vw - 1.4rem)); max-height:min(80dvh,46rem); margin:auto;
  border-radius:1rem; padding:1.2rem; overflow:auto; box-shadow:0 20px 75px #08091480 }
.draft-dialog[open] { display:flex; flex-direction:column; gap:.9rem }
.draft-dialog h2 { font-size:1.2rem; letter-spacing:0 }
.draft-head,.draft-foot { display:flex; gap:.6rem; align-items:center; flex-wrap:wrap }
.draft-head { justify-content:space-between }
.draft-dialog button { min-height:2.35rem; padding:.35rem .78rem; font-size:.95rem; border-radius:.5rem }
.draft-dialog .draft-head button,.draft-dialog [data-close] { color:#d2d4e2; background:transparent }
.draft-dialog [data-close]:hover,.draft-dialog .draft-head button:hover { background:#424452 }
.draft-scroll { min-height:4rem; overflow:auto; overscroll-behavior:contain; background:var(--paper);
  border:1px solid var(--line); border-radius:.72rem; padding:.34rem; scrollbar-gutter:stable }
.draft-dialog small { display:block; font-size:.87rem; line-height:1.52 }
.review-row,.picker-row { display:flex; align-items:center; gap:.82rem; padding:.72rem .8rem; border-radius:.45rem }
.review-row+ .review-row { border-top:1px solid var(--line) }
.review-row { justify-content:space-between }
.review-row>div,.picker-row>span { min-width:0; overflow-wrap:anywhere; unicode-bidi:plaintext }
.review-row strong,.picker-row strong { display:block; font-weight:600 }
.review-row button { flex:none }
.review-diff { display:flex; align-items:center; flex-wrap:wrap; gap:.25rem .6rem; margin-top:.36rem;
  font-size:.94rem; color:var(--muted); font-variant-numeric:tabular-nums }
.review-diff :is(del,ins) { min-width:0; max-height:7.5rem; white-space:pre-wrap; overflow:auto; overflow-wrap:anywhere }
.review-diff del { color:#c2c4d3; text-decoration-color:#9799ae }
.review-diff.channel-edits { flex-direction:column; align-items:stretch }
.review-diff.channel-edits del { color:#ffc2b1; text-decoration:none }
.review-diff ins { color:#8ae4b9; text-decoration:none }
.picker-filter { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,3fr); gap:.65rem }
.picker-filter select,.picker-filter input { min-width:0; font-size:.94rem }
.picker-row { cursor:pointer; padding-block:.52rem }
.picker-row:hover { background:#30313d }
.picker-row:has(:checked) { background:var(--selected) }
.picker-row input { flex:none; margin:0; accent-color:var(--toggle); width:1.14rem; height:1.14rem }
.picker-row small { font-variant-numeric:tabular-nums }
.picker-warning { color:#ffca9b }
#picker-selected { margin-right:auto; color:var(--accent); background:transparent }
#picker-selected[aria-pressed=true],#picker-selected:hover:enabled { background:var(--selected) }
.draft-foot { justify-content:flex-end }
@media(max-width:38rem) {
  .draft-dialog { max-height:92dvh; padding:.92rem; gap:.65rem }
  .picker-filter { grid-template-columns:minmax(0,1fr) }
  .draft-head h2 { font-size:1.04rem }
  .draft-dialog button { padding:.42rem .6rem; font-size:.89rem }
  .draft-foot { gap:.25rem }
  .picker-row,.review-row { gap:.6rem; padding:.58rem }
  .save-bar { flex-wrap:wrap; justify-content:flex-end }
  .save-bar #save-status { min-width:6rem }
  .save-bar .save-symbol { margin-left:.32rem }
}
@media(max-width:25rem) {
  .save-bar[data-kind=dirty] #save-status { min-width:calc(100% - 2.3rem) }
  #review-edits { margin-right:auto }
  .draft-dialog .draft-foot button { padding-inline:.45rem }
}
@media(prefers-reduced-motion:no-preference) {
  .draft-dialog[open] { animation:panel-enter .2s ease-out }
  .picker-row { transition:background-color .15s ease }
}
`;
