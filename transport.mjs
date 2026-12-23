/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import timers from 'node:timers/promises';
import { emojiReaction, renderEmojis } from './guild-emoji.mjs';
import { bubbleDelay, replyBubbles } from './bubbles.mjs';
import { createHash } from 'node:crypto';

export const snowflake = value => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value);

function validReference(data) {
  const ref = data.message_reference;
  return data.type === 19 && ref && (ref.type === undefined || ref.type === 0) &&
    snowflake(ref.message_id) && ref.message_id !== data.id && snowflake(data.channel_id) &&
    (ref.channel_id === undefined || ref.channel_id === data.channel_id) &&
    (ref.guild_id === undefined || ref.guild_id === data.guild_id);
}

function replySnapshot(data) {
  const original = data.referenced_message;
  if (!validReference(data) || original?.id !== data.message_reference.message_id ||
      original.channel_id !== data.channel_id ||
      (original.guild_id !== undefined && original.guild_id !== data.guild_id)) return;
  return original;
}

export function quotedMessage(data, botId) {
  const original = replySnapshot(data);
  const author = original?.author;
  if (snowflake(author?.id) && (data.guild_id || author.id === data.author.id || author.id === botId)) return original;
}

// Only invoked after the current message has passed sender, channel and mention checks.
// Discord uses null for a deleted message. Only an omitted snapshot can be looked up.
export async function resolveReply(data, botId, rest, signal) {
  const ref = data.message_reference;
  if (data.referenced_message !== undefined || !validReference(data) || ref.channel_id !== data.channel_id) return data;
  const timeout = AbortSignal.any([signal,AbortSignal.timeout(3500)]);
  try {
    timeout.throwIfAborted();
    const original = await rest.get('/channels/'+data.channel_id+'/messages/'+ref.message_id,{signal:timeout});
    timeout.throwIfAborted();
    const resolved = {...data,referenced_message:original};
    if (quotedMessage(resolved,botId)) return resolved;
  } catch { signal.throwIfAborted(); }
  return data;
}

export function stickersOf(data) {
  if (!Array.isArray(data?.sticker_items)) return [];
  return data.sticker_items.slice(0,3).filter(item=>snowflake(item?.id) && typeof item.name === 'string' && item.name.trim())
    .map(item=>({id:item.id,name:[...item.name.trim()].slice(0,80).join(''),format:item.format_type}));
}

function emojiText(value,config) {
  return config.customEmojis ? value.replace(/<a?:([a-zA-Z0-9_]{2,32}):[0-9]{17,20}>/gu, ':$1:') : value;
}

export function addressesBot(data, botId) {
  return replySnapshot(data)?.author?.id === botId ||
    (data.mentions?.some(user => user.id === botId) && new RegExp('<@!?' + botId + '>').test(data.content));
}

export async function allowedChannel(config, guild, id, channels) {
  if (!snowflake(guild) || !snowflake(id)) return false;
  if (config.channels.includes(id)) return true;
  if (!config.inheritThreads || !config.channels.length) return false;
  try {
    const channel = channels.cache.get(id) ?? await channels.fetch(id);
    return channel?.id === id && channel.guildId === guild && channel.isThread() &&
      config.channels.includes(channel.parentId);
  } catch { return false; }
}

// Quote a single message. Never traverse replies, fetch embeds, or expose signed attachment URLs.
function replyText(data, question, botId, config) {
  if (data.type !== 19) return question;
  const original = quotedMessage(data,botId);
  const author = original?.author;
  const raw = typeof original?.content === 'string' ? original.content.trim() : '';
  const content = [...(data.guild_id ? emojiText(raw,config) : raw)];
  const stickers = config.stickers === false ? [] : stickersOf(original).map(item=>item.name);
  const files = Array.isArray(original?.attachments) ? original.attachments.slice(0,10).map(file=>{
    const type = String(file?.content_type || '').split('/')[0];
    const kind = type === 'image' ? '图片' : type === 'audio' ? '音频' : type === 'video' ? '视频' : '附件';
    if (file?.spoiler || String(file?.filename || '').startsWith('SPOILER_')) return {类型:'剧透附件'};
    const alt = typeof file?.description === 'string' ? [...file.description.trim()].slice(0,120).join('') : '';
    return alt ? {类型:kind,附带说明:alt} : {类型:kind};
  }) : [];
  if (!author || (!content.length && !stickers.length && !files.length))
    return '【Discord 回复：原消息文字不可用】\n' + question;
  const quote = {
    作者: String(original.member?.nick || author.global_name || author.username || author.id).slice(0,80),
    作者ID: author.id,
    ...(author.id === botId && {作者身份:'当前 Discord Bot'}),
    ...(author.id === data.author.id && {作者身份:'当前发言人'}),
    ...(typeof original.timestamp === 'string' && Number.isFinite(Date.parse(original.timestamp)) &&
      {发送时间:new Date(original.timestamp).toISOString()}),
    ...(content.length && {正文:content.slice(0,1500).join('') + (content.length > 1500 ? '…（已截断）' : '')}),
    ...(stickers.length && {贴纸名称:stickers}),
    ...(files.length && {附件:files})
  };
  return '【Discord 引用原文】' + JSON.stringify(quote) + '\n【当前发言】' + question;
}

export function incoming(data, botId, config, attachmentText = '', allowed = config.channels.includes(data.channel_id)) {
  if (![0, 19].includes(data.type) || data.webhook_id || data.author?.bot ||
      data.author?.system || data.author?.id === botId || !snowflake(data.author?.id) ||
      !snowflake(data.id) || !snowflake(data.channel_id) || typeof data.content !== 'string') return;
  let text = data.content.trim();
  if (data.guild_id) text = emojiText(text,config);
  let peer;
  if (data.guild_id === undefined) {
    if (data.author.id !== config.owner) return;
    peer = 'dm:' + data.author.id;
  } else {
    if (!snowflake(data.guild_id) || !allowed || !addressesBot(data, botId)) return;
    const mention = new RegExp('<@!?' + botId + '>', 'g');
    text = text.replace(mention, '').trim();
    peer = 'guild:' + data.guild_id + ':' + data.channel_id;
  }
  const stickers = config.stickers === false ? [] : stickersOf(data);
  if (stickers.length) text = [text,'【Discord 贴纸】'+JSON.stringify(stickers.map(item=>item.name))].filter(Boolean).join('\n');
  if (!text) text = attachmentText;
  if (!text) return;
  const nickname = data.member?.nick || data.author.global_name || data.author.username;
  return { peer, sender: data.author.id, messageId: data.id, text: replyText(data, text, botId, config),
    ...(nickname && { senderProfile: { nickname } }) };
}

// Discord measures the maximum message length in UTF-16 units. Keep surrogate pairs intact.
export function splitText(text) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > 2000) {
    let end = 2000;
    if (/[\uD800-\uDBFF]/u.test(rest[end - 1])) end--;
    const window = rest.slice(0, end);
    const boundary = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
    if (boundary >= end / 2) end = boundary + 1;
    const part = rest.slice(0, end);
    if (part.trim()) parts.push(part);
    rest = rest.slice(end);
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

// Share one heartbeat per channel across simultaneous turns and merged messages.
export function typingIndicators(rest, parentSignal) {
  const active = new Map();
  parentSignal.addEventListener('abort', () => active.clear(), {once:true});
  return function acquire(channel, immediate = false) {
    if (parentSignal.aborted || !snowflake(channel)) return;
    let entry = active.get(channel);
    if (!entry) {
      const controller = new AbortController();
      const signal = AbortSignal.any([parentSignal,controller.signal]);
      entry = {controller, count:0};
      active.set(channel,entry);
      async function indicate() {
        // Avoid flashing for fast text replies and duplicate receipts.
        if (!immediate) await timers.setTimeout(300, undefined, {signal});
        while (!signal.aborted) {
          await rest.post('/channels/' + channel + '/typing', {signal});
          await timers.setTimeout(8000, undefined, {signal});
        }
      }
      void indicate().catch(() => {}); // Best effort. Never block a reply.
    }
    entry.count++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--entry.count === 0) {
        active.delete(channel);
        entry.controller.abort();
      }
    };
  };
}

// Only a single, standalone emoji on line one. Keep inline emoji as written.
export function reactionReply(text, catalog) {
  const value = text.trim();
  const boundary = value.indexOf('\n');
  const emoji = (boundary < 0 ? value : value.slice(0,boundary)).trim();
  const identifier = /^\p{RGI_Emoji}$/v.test(emoji) ? emoji : emojiReaction(emoji,catalog);
  if (!identifier) return;
  return {emoji:identifier, body:boundary < 0 ? '' : value.slice(boundary+1).trim()};
}

const stickerReply = text => /^\[\[贴纸:([^\]\n]{1,40})\]\]$/u.exec(text.trim());
export const rejected = error => [400,401,403,404,413,415,429].includes(error?.status);
function recordStatus(trace, error) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) trace.http = error.status;
  if (Number.isSafeInteger(error?.code)) trace.code = error.code;
}

// Only provider-confirmed facts. Never forward message bodies, identifiers or raw errors.
export function deliverySummary(trace) {
  const result=trace.state==='sent'?'已获 Discord 确认':trace.state==='failed'?'失败':'结果未知';
  const format={text:'文字',audio:'语音消息',sticker:'贴纸',fallback:'语音改发文字',reaction:'点表情'}[trace.format];
  const parts=[];
  if (trace.reaction && trace.format!=='reaction')
    parts.push('点表情'+({sent:'已确认',denied:'被拒绝',unconfirmed:'结果未知'}[trace.reaction]));
  if (trace.stickerFallback) parts.push('贴纸未发送，改发文字');
  parts.push(format+result);
  if (trace.total>1) parts.push('已确认 '+trace.confirmed+'/'+trace.total+' 段');
  return parts.join('，');
}

export async function deliver(rest, message, config, account, signal, channels, makeAudio, bubbles) {
  // One entry per attempt, including concurrent sends. Never retain payloads or raw errors.
  const trace = {at:Date.now(), scope:message.peer.startsWith('dm:') ? 'dm' : 'guild',
    state:'preparing', format:'text', confirmed:0, total:0};
  if (bubbles?.history && !message.transient) {
    bubbles.history.unshift(trace);
    bubbles.history.splice(5);
  }
  try {
    await sendParts(rest, message, config, account, signal, channels, makeAudio, bubbles, trace);
    trace.state = 'sent';
  } catch (error) {
    if (trace.state === 'preparing') recordStatus(trace, error);
    if (trace.state !== 'uncertain') trace.state = 'failed';
    throw error;
  } finally {
    if (!message.transient) bubbles?.outcome?.(trace);
  }
}

async function sendParts(rest, message, config, account, signal, channels, makeAudio, bubbles, trace) {
  signal.throwIfAborted();
  if (account !== message.account) throw Error('Bot 账号已变更');
  const [kind, first, second, extra] = message.peer.split(':');
  let channelId;
  if (kind === 'dm' && snowflake(first) && first === config.owner && second === undefined) {
    const dm = await rest.post('/users/@me/channels', { body: { recipient_id: first }, signal });
    if (dm.type !== 1 || !snowflake(dm.id) || !dm.recipients?.some(user => user.id === first))
      throw Error('未确认私信收件人');
    channelId = dm.id;
  } else if (kind === 'guild' && snowflake(first) && snowflake(second) &&
             extra === undefined && await allowedChannel(config, first, second, channels)) {
    channelId = second;
  } else throw Error('目的地不在当前允许范围内');
  const catalog = kind === 'guild' ? bubbles?.catalog : undefined;
  let bodyText = message.text;
  let parts;
  let receipt, receiptPath;
  // Persist only offsets, progress and a fingerprint, never a second copy of the conversation.
  if (bubbles && snowflake(message.replyTo)) {
    receiptPath = 'bubble-receipts/'+account+'/'+channelId+'/'+message.replyTo+'.json';
    const saved = await bubbles.store.read(receiptPath);
    const fingerprint = createHash('sha256').update(JSON.stringify([message.deliveryId,message.text])).digest('hex');
    if (Object.keys(saved).length) {
      if (saved.fingerprint !== fingerprint || saved.pending) {
        trace.state = 'uncertain';
        if (saved.fingerprint === fingerprint && Array.isArray(saved.spans) && Number.isInteger(saved.confirmed)) {
          trace.total = saved.spans.length;
          trace.confirmed = saved.confirmed;
        }
        throw Error('上次分段投递的内容或状态未确认，请核对实际消息。');
      }
      receipt = saved;
      parts = saved.spans.map(([start,end]) => message.text.slice(start,end));
    } else if (!makeAudio) {
      if (bubbles.reactions && !message.transient) {
        const reaction = reactionReply(message.text, catalog);
        if (reaction) {
          signal.throwIfAborted();
          const path = '/channels/'+channelId+'/messages/'+message.replyTo+'/reactions/'+encodeURIComponent(reaction.emoji)+'/@me';
          try {
            await rest.put(path, {signal:AbortSignal.any([signal,AbortSignal.timeout(3500)])});
            trace.reaction = 'sent';
            bodyText = reaction.body;
            if (!bodyText) {
              trace.format = 'reaction';
              return;
            }
          } catch (error) {
            signal.throwIfAborted();
            // A denied reaction must never swallow the reply. Preserve the original emoji.
            trace.reaction = error?.status === 403 ? 'denied' : 'unconfirmed';
          }
        }
      }
      const natural = stickerReply(bodyText) ? [bodyText] : replyBubbles(bodyText,kind,bubbles.options);
      if (natural.length > 1) {
        parts = natural.flatMap(splitText);
        let cursor = message.text.lastIndexOf(bodyText);
        const spans = parts.map(part => {
          const start = message.text.indexOf(part,cursor);
          cursor = start + part.length;
          return [start,cursor];
        });
        receipt = {fingerprint,spans,confirmed:0,pending:false,minMs:bubbles.options.minMs,maxMs:bubbles.options.maxMs};
      }
    }
  }
  parts ??= splitText(bodyText);
  if (!parts.length) throw Error('没有可发送的文字');
  const path = '/channels/' + channelId + '/messages';
  function envelope(index) {
    const nonce = createHash('sha256').update(JSON.stringify([message.deliveryId, index])).digest('hex').slice(0, 24);
    const body = {nonce, enforce_nonce:true, allowed_mentions:{parse:[], replied_user:false}};
    // Proactive references are bound to the live decision, separate from inbound
    // replyTo (which also controls reaction parsing and durable bubble receipts).
    if (!index && bubbles?.reference) {
      const target=bubbles.reference();
      if (!snowflake(target)) throw Error('自主回复目标已失效');
      body.message_reference={message_id:target,fail_if_not_exists:true};
    } else if (!index && snowflake(message.replyTo)) body.message_reference = {message_id:message.replyTo, fail_if_not_exists:false};
    return body;
  }
  async function post(options) {
    signal.throwIfAborted();
    try {
      const result = await rest.post(path, {...options, signal});
      if (!snowflake(result?.id) || result.channel_id !== channelId) throw Error('Discord 投递未确认');
      trace.confirmed++;
      bubbles?.invitation?.confirmed(channelId,result.id);
      bubbles?.confirmed?.(message.peer,channelId,result.id,options.body.content ?? message.text);
    } catch (error) {
      if (!rejected(error)) trace.state = 'uncertain';
      recordStatus(trace, error);
      throw error;
    }
  }
  const sticker = !receipt && !message.transient && !makeAudio && stickerReply(bodyText);
  if (sticker) parts=[(bubbles?.language==='en'?'[Sticker: ':'[贴纸：')+sticker[1]+']'];
  if (bubbles?.invitation) {
    trace.state='sending';
    trace.total=1;
    await post({body:{...envelope(0),content:message.text,components:bubbles.invitation.components()}});
    return;
  }
  if (sticker && bubbles?.stickers?.has(sticker[1])) {
    trace.format='sticker';
    trace.total=1;
    trace.state='sending';
    try {
      await post({body:{...envelope(0),sticker_ids:[bubbles.stickers.get(sticker[1])]}});
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (![400,403,404].includes(error?.status)) throw error;
      trace.format='text';
    }
  }
  if (sticker) trace.stickerFallback=true;
  if (!receipt && kind === 'dm' && makeAudio) {
    trace.format = 'audio';
    const file = await makeAudio();
    if (file) {
      trace.state = 'sending';
      trace.total = 1;
      try {
        await post({body:{...envelope(0), attachments:[{id:0, filename:file.name}]}, files:[file]});
        return;
      } catch (error) {
        signal.throwIfAborted();
        // Only retry as text when Discord explicitly rejected this upload.
        if (![400,403,413,415].includes(error?.status)) throw Error('Discord 未确认语音回复，请核对实际消息');
      }
    }
    trace.format = 'fallback';
    delete trace.http;
    delete trace.code;
  }
  trace.state = 'sending';
  trace.total = parts.length;
  trace.confirmed = receipt?.confirmed ?? 0;
  for (let index = receipt?.confirmed ?? 0; index < parts.length; index++) {
    if (receipt) {
      if (index) await timers.setTimeout(bubbleDelay(receipt),undefined,{signal});
      signal.throwIfAborted();
      await bubbles.store.save(receiptPath,{...receipt,pending:true});
    }
    try { await post({body:{...envelope(index), content:renderEmojis(parts[index], catalog)}}); }
    catch (error) {
      if (receipt && rejected(error))
        await bubbles.store.save(receiptPath,receipt);
      signal.throwIfAborted();
      throw Error('Discord 未确认第 ' + (index + 1) + '/' + parts.length + ' 段，已确认 ' + index + ' 段；请核对实际消息');
    }
    if (receipt) {
      receipt.confirmed = index + 1;
      await bubbles.store.save(receiptPath,receipt);
    }
  }
}
