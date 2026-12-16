/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */

// Use the guild cache only. Never resolve names against the bot's other servers.
export function guildEmojis(guild) {
  const result = new Map();
  if (!guild || guild.available === false) return result;
  const duplicates = new Set();
  for (const emoji of guild.emojis?.cache?.values() ?? []) {
    const {name, id, animated} = emoji;
    if (emoji.available === false || !/^[a-zA-Z0-9_]{2,32}$/.test(name ?? '') ||
        !/^[1-9]\d{16,19}$/.test(id) || duplicates.has(name)) continue;
    const roles = emoji.roles?.cache;
    if (roles?.size && ![...roles.keys()].some(role => guild.members?.me?.roles.cache.has(role))) continue;
    if (result.has(name)) {
      result.delete(name);
      duplicates.add(name);
    } else result.set(name,{id, identifier:(animated?'a:':'')+name+':'+id, markup:'<'+(animated?'a':'')+':'+name+':'+id+'>'});
  }
  return result;
}

export function emojiReference(catalog, text) {
  const names = [...catalog.keys()].map(name => ':'+name+':');
  const mentioned = new Set(text.match(/:[a-zA-Z0-9_]{2,32}:/gu));
  names.sort((a,b) => Number(mentioned.has(b)) - Number(mentioned.has(a)));
  const listed = [];
  let left = 580;
  for (const name of names) {
    if (listed.length >= 32 || name.length + 1 > left) break;
    listed.push(name);
    left -= name.length+1;
  }
  return listed.length ? '本服务器可用的自定义表情名称包括 '+listed.join(' ')+'。使用 :名称: 可在正文插入对应表情。' : '';
}

// Leave URLs, inline code, fenced code and escaped names alone.
const tokens = /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|https?:\/\/\S+|\\:[a-zA-Z0-9_]{2,32}:|<a?:([a-zA-Z0-9_]{2,32}):([0-9]{17,20})>|:([a-zA-Z0-9_]{2,32}):/gu;
export function renderEmojis(text, catalog) {
  if (!catalog) return text;
  let remaining = 2000 - text.length;
  return text.replace(tokens,(token, name, id, alias) => {
    if (!alias && !name) return token;
    const found = catalog.get(alias ?? name);
    if (!found || (id && found.id !== id)) return name ? ':'+name+':' : token;
    const extra = found.markup.length-token.length;
    if (extra > remaining) return token;
    remaining -= extra;
    return found.markup;
  });
}

export function emojiReaction(token, catalog) {
  const match = /^(?::([a-zA-Z0-9_]{2,32}):|<a?:([a-zA-Z0-9_]{2,32}):([0-9]{17,20})>)$/u.exec(token);
  if (!match) return;
  const found = catalog?.get(match[1] ?? match[2]);
  if (found && (!match[3] || match[3] === found.id)) return found.identifier;
}
