/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { replyBubbles } from './bubbles.mjs';
import { createHash } from 'node:crypto';

export const snowflake = value => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value);

function replySnapshot(data) {
  const ref = data.message_reference;
  const original = data.referenced_message;
  if (data.type !== 19 || !ref || (ref.type !== undefined && ref.type !== 0) ||
      !snowflake(ref.message_id) || original?.id !== ref.message_id || original.channel_id !== data.channel_id ||
      (ref.channel_id !== undefined && ref.channel_id !== data.channel_id) ||
      [ref, original].some(item => item.guild_id !== undefined && item.guild_id !== data.guild_id)) return;
  return original;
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

// Only the immediate reply snapshot delivered by Discord belongs to this turn.
function replyText(data, question, botId) {
  if (data.type !== 19) return question;
  const original = replySnapshot(data);
  const author = original?.author;
  const available = snowflake(author?.id) && (data.guild_id || author.id === data.author.id || author.id === botId) &&
    typeof original.content === 'string' && original.content.trim();
  if (!available) return '【Discord 回复：原消息文字不可用】\n' + question;

  const content = [...original.content.trim()];
  const quote = {
    作者: String(original.member?.nick || author.global_name || author.username || author.id).slice(0, 80),
    作者ID: author.id,
    正文: content.slice(0, 1500).join('') + (content.length > 1500 ? '…（已截断）' : '')
  };
  if (author.id === botId) quote.作者身份 = '当前 Discord Bot';
  return '【Discord 引用原文】' + JSON.stringify(quote) + '\n【当前发言】' + question;
}

export function incoming(data, botId, config, attachmentText = '', allowed = config.channels.includes(data.channel_id)) {
  if (![0, 19].includes(data.type) || data.webhook_id || data.author?.bot ||
      data.author?.system || data.author?.id === botId || !snowflake(data.author?.id) ||
      !snowflake(data.id) || !snowflake(data.channel_id) || typeof data.content !== 'string') return;
  let text = data.content.trim();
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
  if (!text) text = attachmentText;
  if (!text) return;
  const nickname = data.member?.nick || data.author.global_name || data.author.username;
  return { peer, sender: data.author.id, messageId: data.id, text: replyText(data, text, botId),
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

export function startImageTyping(rest, channel, parentSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([parentSignal, controller.signal]);
  async function indicate() {
    while (!signal.aborted) {
      await rest.post('/channels/' + channel + '/typing', {signal});
      await delay(8000, undefined, {signal});
    }
  }
  // The optional indicator must never delay recognition or its reply.
  void indicate().catch(() => {});
  return () => controller.abort();
}

export async function deliver(rest, message, config, account, signal, channels, makeAudio, bubbles) {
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
  let parts = splitText(message.text);
  let receipt, receiptPath;
  // Persist only offsets, progress and a fingerprint, never a second copy of the conversation.
  if (bubbles && snowflake(message.replyTo)) {
    receiptPath = 'bubble-receipts/'+account+'/'+channelId+'/'+message.replyTo+'.json';
    const saved = await bubbles.store.read(receiptPath);
    const fingerprint = createHash('sha256').update(JSON.stringify([message.deliveryId,message.text])).digest('hex');
    if (Object.keys(saved).length) {
      if (saved.fingerprint !== fingerprint || saved.pending) throw Error('上次分段投递的内容或状态未确认，请核对实际消息。');
      receipt = saved;
      parts = saved.spans.map(([start,end]) => message.text.slice(start,end));
    } else if (!makeAudio) {
      const natural = replyBubbles(message.text,kind,bubbles.options);
      if (natural.length > 1) {
        parts = natural.flatMap(splitText);
        let cursor = 0;
        const spans = parts.map(part => {
          const start = message.text.indexOf(part,cursor);
          cursor = start + part.length;
          return [start,cursor];
        });
        receipt = {fingerprint,spans,confirmed:0,pending:false,minMs:bubbles.options.minMs,maxMs:bubbles.options.maxMs};
      }
    }
  }
  if (!parts.length) throw Error('没有可发送的文字');
  const path = '/channels/' + channelId + '/messages';
  function envelope(index) {
    const nonce = createHash('sha256').update(JSON.stringify([message.deliveryId, index])).digest('hex').slice(0, 24);
    const body = {nonce, enforce_nonce:true, allowed_mentions:{parse:[], replied_user:false}};
    if (!index && snowflake(message.replyTo)) body.message_reference = {message_id:message.replyTo, fail_if_not_exists:false};
    return body;
  }
  async function post(options) {
    signal.throwIfAborted();
    const result = await rest.post(path, {...options, signal});
    if (!snowflake(result?.id) || result.channel_id !== channelId) throw Error('Discord 投递未确认');
  }
  if (!receipt && kind === 'dm' && makeAudio) {
    const file = await makeAudio();
    if (file) {
      try {
        await post({body:{...envelope(0), attachments:[{id:0, filename:file.name}]}, files:[file]});
        return;
      } catch (error) {
        signal.throwIfAborted();
        // Only retry as text when Discord explicitly rejected this upload.
        if (![400,403,413,415].includes(error?.status)) throw Error('Discord 未确认语音回复，请核对实际消息');
      }
    }
  }
  for (let index = receipt?.confirmed ?? 0; index < parts.length; index++) {
    if (receipt) {
      if (index) await delay(receipt.minMs + Math.random() * (receipt.maxMs - receipt.minMs),undefined,{signal});
      signal.throwIfAborted();
      await bubbles.store.save(receiptPath,{...receipt,pending:true});
    }
    try { await post({body:{...envelope(index), content:parts[index]}}); }
    catch (error) {
      if (receipt && [400,401,403,404,413,415,429].includes(error?.status))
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
