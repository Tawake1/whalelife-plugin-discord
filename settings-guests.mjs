/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import { callGuestIds } from './calls.mjs';

// Only the ID list grants access. Never feed display names or private notes back into calls.
export function guestNotes(value, guests, owner) {
  let ids;
  try { ids = callGuestIds(guests,owner); }
  catch { return {}; } // Keep the original editor accessible for repairing invalid legacy data.
  const result = {};
  for (const id of ids) {
    const note = value?.[id];
    if (typeof note === 'string') {
      const clean = note.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,'').trim();
      if (clean) result[id] = Array.from(clean).slice(0,32).join('');
    }
  }
  return result;
}

async function avatarData(id, hash, signal, download) {
  if (!/^(?:a_)?[a-f0-9]{32}$/.test(hash)) return '';
  const response = await download('https://cdn.discordapp.com/avatars/'+id+'/'+hash+'.png?size=64',
    {signal,redirect:'error',credentials:'omit'});
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') {
    await response.body?.cancel();
    return '';
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 24576) return '';
    chunks.push(chunk);
  }
  const png = Buffer.concat(chunks);
  return png.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    ? 'data:image/png;base64,'+png.toString('base64') : '';
}

// Lazy, settings-only lookup. Keep previews in memory, persist at most the four
// saved users. Recheck membership after every network request and on removal.
export function createGuestProfiles(ctx, config, client, download = fetch) {
  const file = 'guest-profiles.json';
  const previews = new Map();
  let stored, pending = Promise.resolve(), version = 0;
  function sync() {
    pending = pending.then(async()=>{
      const ids = callGuestIds(config().callGuest,config().owner);
      stored ??= await ctx.config.read(file) || {};
      const next = {};
      for (const id of ids) {
        const profile = previews.get(id) || stored[id];
        if (profile?.name) next[id] = profile;
      }
      if (JSON.stringify(next) !== JSON.stringify(stored)) await ctx.config.save(file,next);
      stored = next;
    }).catch(()=>{}); // A failed cache write must never block a settings save.
    return pending;
  }
  async function lookup(value) {
    const ids = callGuestIds(value,config().owner);
    await sync();
    const bot = client(), startVersion = version;
    const signal = AbortSignal.any([ctx.signal,AbortSignal.timeout(4500)]);
    const rows = await Promise.all(ids.map(async id=>{
      const old = previews.get(id) || stored?.[id];
      if (bot && id !== bot.user?.id) {
        try {
          const user = await bot.rest.get('/users/'+id,{signal});
          if (user.id !== id || typeof user.username !== 'string' || !user.username) throw Error();
          const name = (user.global_name || user.username).slice(0,80);
          const hash = typeof user.avatar === 'string' ? user.avatar : '';
          const avatar = (hash && old?.hash === hash && old.avatar) ||
            await avatarData(id,hash,signal,download).catch(()=>'');
          if (bot === client() && startVersion === version) {
            const profile = {name,username:user.username.slice(0,80),hash,avatar};
            if (previews.size >= 4 && !previews.has(id)) previews.delete(previews.keys().next().value);
            previews.set(id,profile);
            return {id,name,username:profile.username,avatar};
          }
        } catch { /* Offline, unknown user or restricted bot. Keep the ID editable. */ }
      }
      return {id,name:old?.name,username:old?.username,avatar:old?.avatar,cached:Boolean(old?.name)};
    }));
    await sync();
    return rows;
  }
  return {lookup, saved:async()=>{
    version++;
    const ids = callGuestIds(config().callGuest,config().owner);
    for (const id of previews.keys()) if (!ids.includes(id)) previews.delete(id);
    await sync();
  }};
}

// Serialized into the CSP-hashed settings script. Both textareas participate
// in the standard save, review and undo flow, including without JavaScript.
export function setupGuests() {
  const raw = document.getElementById('callGuest');
  if (!raw) return;
  const notes = document.getElementById('callGuestNotes');
  const root = document.getElementById('guest-roster');
  const input = document.getElementById('guest-id');
  const list = document.getElementById('guest-list');
  const feedback = document.getElementById('guest-feedback');
  const count = document.getElementById('guest-count');
  const owner = document.getElementById('owner');
  const profiles = new Map();
  const parse = text=>[...new Set(text.split(/[\s,，]+/).filter(Boolean))];
  const saved = parse(raw.defaultValue);
  if (saved.length > 4 || saved.some(id=>!/^[1-9]\d{16,19}$/.test(id) || id === owner.value.trim())) return;
  let ids, labels, updating = false, request;
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function action(title, cls, path) {
    const button = el('button',cls);
    button.type = 'button';
    button.setAttribute('aria-label',title);
    button.title = title;
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const line = document.createElementNS(svg.namespaceURI,'path');
    line.setAttribute('d',path);
    svg.append(line);
    button.append(svg);
    return button;
  }
  function write(field,value) {
    if (field.value === value) return;
    updating = true;
    field.value = value;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    updating = false;
  }
  function change(next) {
    // A removed draft must not leave an invisible note in the edits list.
    const original = JSON.parse(notes.defaultValue);
    for (const id of ids) if (!next.includes(id)) {
      if (original[id]) labels[id] = original[id];
      else delete labels[id];
    }
    writeNotes();
    ids = next;
    write(raw,ids.join() === saved.join() ? raw.defaultValue : ids.join('\n'));
    render();
    refresh();
    input.focus();
  }
  function writeNotes() {
    const keys = [...new Set([...saved,...ids])].filter(id=>labels[id]);
    write(notes,JSON.stringify(Object.fromEntries(keys.map(id=>[id,labels[id]]))));
  }
  function describe(row,id) {
    const profile = profiles.get(id);
    const name = profile?.name || (profiles.has(id) ? ui('暂未获取昵称') : ui('正在获取昵称…'));
    const main = labels[id] || name;
    const face = row.querySelector('.guest-face');
    face.textContent = Array.from(labels[id] || profile?.name || '?')[0];
    if (profile?.avatar?.startsWith('data:image/png;base64,')) {
      const img = el('img','');
      img.alt = '';
      img.onerror = ()=>img.remove();
      img.src = profile.avatar;
      face.append(img);
    }
    const title = row.querySelector('.guest-title');
    title.replaceChildren(el('bdi','guest-name',main));
    if (labels[id] && profile?.name) title.append(el('bdi','guest-alias',name));
    else if (!labels[id] && profile?.username && profile.username !== name)
      title.append(el('bdi','guest-alias','@'+profile.username));
    if (profile?.cached) title.append(el('span','guest-cached',ui('上次同步')));
    title.title = [main,profile?.name,profile?.username].filter(Boolean).join(' · ');
  }
  function render() {
    feedback.textContent = '';
    count.textContent = ids.length+' / 4';
    list.replaceChildren();
    for (const id of ids) {
      const row = el('li','guest-line');
      row.dataset.id = id;
      const details = el('div','guest-details');
      details.append(el('div','guest-title'),el('div','guest-number',id));
      const edit = action(ui('编辑备注'),'guest-edit','M4 16 16 4a2.83 2.83 0 0 1 4 4L8 20l-5 1z M14 6l4 4');
      const remove = action(ui('移除好友'),'guest-remove','M6 6l12 12M18 6 6 18');
      row.append(el('span','guest-face'),details,edit,remove);
      list.append(row);
      describe(row,id);
      remove.onclick = ()=>change(ids.filter(key=>key!==id));
      edit.onclick = ()=>{
        const open = row.querySelector('input');
        if (open) { open.remove(); edit.focus(); return; }
        const field = el('input','guest-note');
        field.placeholder = ui('仅在设置中显示的备注');
        field.setAttribute('aria-label',field.placeholder);
        field.maxLength = 32;
        field.autocomplete = 'off';
        const original = labels[id] || '';
        field.value = original;
        field.oninput = ()=>{
          if (field.value.trim()) labels[id] = field.value.trim();
          else delete labels[id];
          writeNotes();
          describe(row,id);
        };
        field.onkeydown = event=>{
          if (event.isComposing || !['Enter','Escape'].includes(event.key)) return;
          event.preventDefault();
          if (event.key === 'Escape') { field.value = original; field.oninput(); }
          edit.click();
        };
        row.append(field);
        field.focus();
        field.select();
      };
    }
  }
  async function refresh() {
    if (root.closest('.inactive,[data-pane][hidden]')) return;
    const missing = ids.filter(id=>!profiles.has(id));
    if (!missing.length) return;
    request?.abort();
    const current = request = new AbortController();
    let rows = [];
    try {
      const response = await fetch(root.dataset.url,{method:'POST',
        body:new URLSearchParams({ids:missing.join(',')}),
        signal:AbortSignal.any([current.signal,AbortSignal.timeout(6500)])});
      if (response.ok) rows = (await response.json()).profiles;
    } catch { /* Names are optional. */ }
    if (current.signal.aborted) return;
    for (const id of missing) profiles.set(id,rows.find(p=>p.id===id));
    for (const row of list.children) describe(row,row.dataset.id);
  }
  function add() {
    const incoming = parse(input.value);
    const next = [...new Set([...ids,...incoming])];
    const duplicate = incoming.find(id=>ids.includes(id));
    if (!incoming.length || incoming.some(id=>!/^[1-9]\d{16,19}$/.test(id) || id === owner.value.trim()))
      feedback.textContent = ui('请填写好友的 Discord 用户 ID，并移除你自己的 ID。');
    else if (duplicate) {
      feedback.textContent = ui('这位好友已在名单中。');
      const row = list.children[ids.indexOf(duplicate)];
      row.scrollIntoView({block:'nearest'});
      row.classList.add('guest-match');
    } else if (next.length > 4) feedback.textContent = ui('最多添加 4 位好友，请先移除一位。');
    else {
      input.value = '';
      return change(next);
    }
    input.focus({preventScroll:true});
    input.select();
  }
  input.oninput = ()=>{
    feedback.textContent = '';
    for (const row of list.children) row.classList.remove('guest-match');
  };
  input.onpaste = event=>{
    const text = event.clipboardData?.getData('text');
    if (text && /[\r\n]/.test(text)) {
      event.preventDefault();
      input.value = parse(text).join(', ');
      input.oninput();
    }
  };
  input.onkeydown = event=>{
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add(); }
  };
  document.getElementById('guest-add').onclick = add;
  function restore() {
    if (updating) return;
    ids = parse(raw.value);
    labels = JSON.parse(notes.value);
    render();
    refresh();
  }
  raw.addEventListener('input',restore);
  notes.addEventListener('input',restore);
  document.addEventListener('discord-pane',()=>{
    for (const [id,p] of profiles) if (!ids.includes(id) || p?.cached || !p?.name) profiles.delete(id);
    refresh();
  });
  window.addEventListener('pagehide',()=>request?.abort());
  raw.labels[0].htmlFor = input.id;
  raw.hidden = true;
  root.hidden = false;
  document.getElementById('guest-format').hidden = true;
  restore();
}

export const guestStyles = `
#guest-roster { container-type:inline-size }
#guest-list { margin:0; padding:0; list-style:none; border-radius:.65rem; background:var(--paper) }
#guest-list:not(:empty) { margin-bottom:.72rem }
.guest-line { display:grid; grid-template-columns:2.35rem minmax(0,1fr) auto auto; align-items:center; gap:.25rem; padding:.65rem .64rem }
.guest-line+.guest-line { border-top:1px solid var(--line) }
.guest-match { background:var(--selected); box-shadow:inset 3px 0 var(--accent) }
.guest-face { position:relative; overflow:hidden; display:grid; place-items:center; width:100%; aspect-ratio:1; border-radius:50%; background:var(--banner); font-weight:700 }
.guest-line:nth-child(2n) .guest-face { background:#365a60 }
.guest-face img { position:absolute; inset:0; width:100%; height:100% }
.guest-details { margin-inline:.5rem; line-height:1.42 }
.guest-title,.guest-entry { display:flex; gap:.5rem; align-items:center }
.guest-name,.guest-alias { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.guest-name { font-weight:650; flex-shrink:1 }
.guest-number,.guest-alias,.guest-cached,#guest-count { color:var(--muted); font-size:.85rem }
.guest-number { font-variant-numeric:tabular-nums; user-select:all }
.guest-alias { flex-shrink:2 }
.guest-cached,#guest-count { flex:none; white-space:nowrap }
.guest-cached { font-size:.76rem }
#guest-list button { display:grid; place-items:center; padding:0; min-height:2.2rem; width:2.2rem; color:var(--muted); background:transparent; border:0; border-radius:.5rem }
#guest-list svg { width:1.2rem; fill:none; stroke:currentColor; stroke-width:1.9; stroke-linecap:round; stroke-linejoin:round }
#guest-list button:hover { color:var(--ink); background:var(--line) }
#guest-list .guest-remove:hover { color:#ffabb0; background:#52353e }
#guest-list .guest-note { grid-column:1/-1; margin-top:.4rem; min-height:2.35rem }
#guest-add { flex:none; min-height:2.8rem; padding-inline:.95rem }
#guest-feedback { color:#ffb8bc }
#guest-feedback:empty { display:none }
@container (max-width:330px) {
  .guest-line { grid-template-columns:1.8rem minmax(0,1fr) auto auto; padding:.5rem .25rem; gap:0 }
  .guest-title { flex-wrap:wrap; gap:0 .3rem }
  .guest-number { font-size:.75rem }
  #guest-count { font-size:.75rem }
  #guest-roster #guest-id { padding-inline:.45rem; font-size:.9rem }
  #guest-add { padding-inline:.5rem }
}
@media (prefers-reduced-motion:no-preference) {
  #guest-list button svg { transition:transform .16s ease }
  #guest-list .guest-edit:hover svg { transform:translateY(-2px) rotate(-8deg) }
  #guest-list .guest-remove:hover svg { transform:rotate(90deg) }
}
`;
