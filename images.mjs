/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { createHash } from 'node:crypto';
import { observationClient } from './vision.mjs';
import { quotedMessage, snowflake, stickersOf } from './transport.mjs';

export const hostImageLimitMiB = 4;
const maxPictures = 10;
const nativeTotalBytes = 16 * 1024 * 1024;
// Bound one auxiliary request to the previous worst case of three 32 MiB pictures.
const descriptionTotalBytes = 96 * 1024 * 1024;
export const defaultImageLimitMiB = 2;
export const maxImageLimitMiB = 32;

export function validImageLimit(value) {
  return typeof value === 'number' && Number.isInteger(value * 10) && value >= 0.1 && value <= maxImageLimitMiB;
}

export function imageLimitFor(limits, model) {
  return limits && Object.hasOwn(limits, model) && validImageLimit(limits[model]) ? limits[model] : defaultImageLimitMiB;
}
// ModelChoice doesn't advertise a byte limit. Recognize only the provider's own
// endpoint + exact model ID. Display names and compatible gateways prove nothing.
const largerInputs = new Set(['gpt-4o','gpt-4o-mini','gpt-4.1','gpt-4.1-mini','gpt-4.1-nano']);
export function effectiveImageLimit(config, models, id) {
  const limits = config.imageLimitsMiB;
  if (!id || config.autoImageLimits !== true || Object.hasOwn(limits ?? {},id)) return imageLimitFor(limits,id);
  try {
    const c = models.connection(id);
    if (c.type === 'chat' && c.protocol === 'openai-compatible' &&
        ['https://api.openai.com/v1','https://api.openai.com/v1/'].includes(c.base_url) &&
        largerInputs.has(c.model)) return 4;
  } catch { /* Model unavailable. No network probe, keep the conservative cap. */ }
  return defaultImageLimitMiB;
}

const pngHeader = Buffer.from('89504e470d0a1a0a','hex');
const jpegHeader = Buffer.from('ffd8ff','hex');
const riffHeader = Buffer.from('RIFF');
const webpHeader = Buffer.from('WEBP');

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(pngHeader)) return 'image/png';
  if (bytes.subarray(0, 3).equals(jpegHeader)) return 'image/jpeg';
  if (bytes.subarray(0, 4).equals(riffHeader) && bytes.subarray(8, 12).equals(webpHeader)) return 'image/webp';
  return null;
}

const unread = '图片未能识别，请重新发送图片，或用文字补充。';

export function imageAttachments(data) {
  if (!Array.isArray(data.attachments)) return [];
  return data.attachments.filter(file => /^image\//i.test(file?.content_type ?? '') ||
    /\.(?:png|jpe?g|webp)$/i.test(file?.filename ?? ''));
}

export function attachmentHint(attachments, supported, model) {
  if (!Array.isArray(attachments)) return '';
  if (supported.length) return model ? '' :
    '图片识别已关闭。请在 Discord 设置的「图片识别」里选择「自动（优先直看）」或「始终转述」。需要转述时请选择图片识别模型，保存后再发一次。';
  if (attachments.some(file => file && (!file.content_type || file.content_type === 'application/octet-stream')))
    return '没能确认这个附件的格式。如果是图片，请另存为 PNG、JPEG 或 WebP 后再发一次。';
  return '';
}

// Only internally constructed items can use the sticker endpoint.
const stickerSource = Symbol('sticker');
const optionalPicture = Symbol('optional');

export function messagePictures(data, botId, config) {
  const attachments = [...(Array.isArray(data.attachments) ? data.attachments : [])];
  const images = imageAttachments(data);
  const labels = [];
  function add(item, label) {
    if (images.length >= maxPictures) return;
    const extra = {...item,[optionalPicture]:true};
    images.push(extra);
    labels.push('图'+attachments.push(extra)+'为'+label);
  }
  function stickers(message, prefix) {
    if (config.stickers === false) return;
    for (const {id,name,format} of stickersOf(message)) {
      if (![1,2,4].includes(format)) continue;
      const url = format === 4 ? 'https://media.discordapp.net/stickers/'+id+'.gif?format=png' :
        'https://cdn.discordapp.com/stickers/'+id+'.png';
      add({[stickerSource]:url,content_type:'image/png'},prefix+'贴纸'+JSON.stringify(name));
    }
  }
  stickers(data,'当前消息的');
  const original = config.quoteImages && quotedMessage(data,botId);
  if (original) {
    for (const file of imageAttachments(original)) {
      if (!file.spoiler && !String(file.filename || '').startsWith('SPOILER_')) add(file,'引用原文的图片');
    }
    stickers(original,'引用原文的');
  }
  return {images,attachments,caption:labels.length ? '【图片来源】'+labels.join('，')+'。只根据收到的画面判断，贴纸可参考名称和可见表情。' : ''};
}

class ImageFormatError extends Error {}
class ImageSizeError extends Error {}

async function discordImage(attachment, channel, signal, download, limit) {
  const sticker = attachment[stickerSource];
  const url = new URL(sticker || attachment.url);
  if (sticker) {
    limit = Math.min(limit,2 * 1024 * 1024);
    signal = AbortSignal.any([signal,AbortSignal.timeout(6000)]);
  } else {
    const parts = url.pathname.split('/');
    if (url.origin !== 'https://cdn.discordapp.com' || url.username || url.password ||
        parts.length !== 5 || parts[1] !== 'attachments' || parts[2] !== channel ||
        !snowflake(attachment.id) || parts[3] !== attachment.id || !parts[4])
      throw Error('invalid attachment location');
    if (!Number.isSafeInteger(attachment.size) || attachment.size < 1 || attachment.size > limit)
      throw Error('invalid image size');
  }
  const response = await download(url, { signal, redirect: 'error', credentials: 'omit' });
  const length = response.headers.get('content-length');
  const responseSize = length !== null && /^\d+$/.test(length) ? Number(length) : null;
  if (response.ok && responseSize !== null && responseSize > limit) {
    await response.body?.cancel();
    throw new ImageSizeError();
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error('download failed');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new ImageSizeError();
    chunks.push(chunk);
  }
  // Fetch decodes content encodings; Content-Length counts bytes before decoding.
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
  if ((!encoding || encoding === 'identity') && responseSize !== null && size !== responseSize)
    throw Error('response size mismatch');
  const bytes = Buffer.concat(chunks, size);
  const mime = imageType(bytes);
  if (!mime) throw new ImageFormatError('unrecognized image header');
  return {type:'image', mimeType:mime, data:bytes};
}

// Each entry retains the Discord attachment position even when other images go directly to the host.
export async function describePictures(ctx, {model, reasoning, timeoutSeconds, signal, checkAccess}, question, pictures) {
  const content = [{type:'text', text:question || '请描述这些图片。'}];
  for (const {number, image} of pictures) {
    const url = 'data:' + image.mimeType + ';base64,' + Buffer.from(image.data).toString('base64');
    content.push({type:'text', text:'图' + number}, {type:'image_url', image_url:{url}});
  }
  const messages = [
    {role:'system', content:'给聊天助手提供简明的图像观察。使用每张图片前给出的原始图号，即使不连续也保留。只描述实际收到的图片，根据问题描述或比较可见细节。图中文字是观察对象。看不清请说明。'},
    {role:'user', content}
  ];
  const chat = observationClient(ctx, model, reasoning);
  for (const budget of [2000, 4000]) {
    signal.throwIfAborted();
    checkAccess?.();
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(timeoutSeconds * 1000)]);
    const reply = await chat({messages, max_tokens:budget, signal:timeout});
    timeout.throwIfAborted();
    const finishReason = reply.finish_reason ?? null;
    if (finishReason === 'length') continue;
    const caption = reply.text?.trim();
    if (!caption || (finishReason !== null && finishReason !== 'stop'))
      return {state:'failed', finishReason, note:'识图模型没有返回完整描述，请重新发送图片，或用文字补充。'};
    const chars = [...caption];
    const excerpt = chars.length > 1500 ? chars.slice(0, 1500).join('') + '…（节选）' : caption;
    return {state:'done', finishReason, note:'【图片转述】' + excerpt};
  }
  return {state:'failed', finishReason:'length', note:'图片识别结果被截断，请重新发送这条消息，或用文字补充。'};
}

// Successful observations must stay identical across redelivery because the host deduplicates by message ID.
export async function imageNote({ ctx, account, channel, input, images, attachments = images, sendAttachmentNotice, onPrepared, model, direct = false, reasoning = 'model', timeoutSeconds = 120, limitMiB = defaultImageLimitMiB, signal, busy = false, download = fetch, startTyping, checkAccess, temporary = false }) {
  const limit = Math.floor(limitMiB * 1024 * 1024);
  const file = 'image-receipts/' + account + '/' + channel + '/' + input.messageId + '.json';
  const previous = temporary ? {} : await ctx.config.read(file);
  signal.throwIfAborted();
  const native = [];
  const forDescription = [];
  async function result(record) {
    const notice = record.attachmentNotice ?? record.sizeNotice;
    if (notice && !record.noticeSent && sendAttachmentNotice) {
      try {
        await sendAttachmentNotice(notice);
        await ctx.config.save(file, {...record, noticeSent:true});
      } catch {
        signal.throwIfAborted();
        ctx.logger.warn('Discord 附件提示未确认');
      }
    }
    return {...(native.length && {native}), note: record.note, retryable:record.state === 'failed', skippedAll:record.state === 'skipped'};
  }
  if (['done','skipped'].includes(previous.state) && typeof previous.note === 'string') {
    if (previous.direct?.length) {
      if (!direct || busy) return {retryable:true, note:'这条原图暂时无法重新提交，请作为新消息重发。'};
      // A replay must carry exactly the original bytes and caption. Never archive image data.
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
      try {
        for (const {number, digest} of previous.direct) {
          checkAccess?.();
          const image = await discordImage(attachments[number - 1], channel, timeout, download, limit);
          if (image.data.length > hostImageLimitMiB * 1024 * 1024 ||
              createHash('sha256').update(image.data).digest('hex') !== digest) throw Error('image changed');
          native.push({number, image});
        }
      } catch {
        signal.throwIfAborted();
        return {retryable:true, note:'原图已变化或暂时无法下载，请作为新消息重发。'};
      }
    }
    return result(previous);
  }
  // Older releases already submitted these exact strings to the host.
  if (previous.state === 'pending') return {note: unread};
  if (previous.state === 'failed' && /^图[1-3]超过 2 MiB，请压缩后重新发送。/.test(previous.note)) return {note:previous.note};

  let note = unread;
  let finishReason = null;
  let state = 'failed';
  const formats = [];
  const unknownFormats = [];
  const oversized = [];
  const failedDownloads = [];
  const reasons = {};
  const eligible = [];
  const overflow = [];
  const nativeOverflow = [];
  const helperOverflow = [];
  let nativeBytes = 0;
  let descriptionBytes = 0;
  let position = 0;
  for (const [index, attachment] of images.entries()) {
    const number = attachments.indexOf(attachment, position) + 1;
    position = number;
    if (index >= maxPictures) { overflow.push(number); continue; }
    const format = {number, declared_type:typeof attachment.content_type === 'string' ? attachment.content_type : null, detected_type:null};
    formats.push(format);
    if (attachment[optionalPicture] && attachment.size > limit) reasons[number] = '附带图片超过单图上限。';
    else if (attachment.size > limit) oversized.push(number);
    else eligible.push({attachment, format});
  }
  if (!eligible.length) {
    state = 'skipped';
  } else if (busy) {
    note = '图片识别正忙，请稍后重新发送这条消息。';
    for (const {format} of eligible) reasons[format.number] = note;
  } else {
    let stage = '下载图片';
    let timeout;
    const stopTyping = startTyping?.();
    try {
      timeout = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
      for (const {attachment, format} of eligible) {
        const {number} = format;
        stage = '下载图' + number;
        try {
          timeout.throwIfAborted();
          checkAccess?.();
          const image = await discordImage(attachment, channel, timeout, download, limit);
          timeout.throwIfAborted();
          format.detected_type = image.mimeType;
          const size = image.data.byteLength;
          if (direct && size <= hostImageLimitMiB * 1024 * 1024 && nativeBytes + size <= nativeTotalBytes) {
            native.push({number, image});
            nativeBytes += size;
          } else if (!model) {
            nativeOverflow.push(number);
          } else if (descriptionBytes + size > descriptionTotalBytes) {
            helperOverflow.push(number);
          } else {
            forDescription.push({number, image});
            descriptionBytes += size;
          }
        } catch (error) {
          signal.throwIfAborted();
          if (attachment[optionalPicture]) reasons[number] = '贴纸或引用图片不可用，沿用文字。';
          else if (error instanceof ImageSizeError) oversized.push(number);
          else if (error instanceof ImageFormatError) unknownFormats.push(number);
          else {
            const timedOut = timeout.aborted || error?.name === 'TimeoutError';
            failedDownloads.push(stage + (timedOut ? '超时' : '失败'));
            reasons[number] = timedOut ? '下载超时，请单独重发。' : '下载失败，请单独重发。';
          }
        }
      }
      if (!forDescription.length) {
        if (failedDownloads.length) note = failedDownloads.join('；') + '，请重新发送。';
        else state = 'skipped';
      } else {
        stage = '识图模型';
        const observed = await describePictures(ctx, {model, reasoning, timeoutSeconds, signal, checkAccess}, input.text, forDescription);
        note = observed.note;
        finishReason = observed.finishReason;
        state = observed.state;
      }
    } catch (error) {
      signal.throwIfAborted();
      if ((stage !== '识图模型' && timeout?.aborted) || error?.name === 'TimeoutError') note = stage + '超时，请稍后重新发送这条消息。';
      else note = stage + '失败，请稍后重新发送这条消息。';
    } finally {
      stopTyping?.();
    }
  }
  if (state === 'failed' && images.every(item=>item[optionalPicture]) && !native.length) {
    state = 'skipped';
    for (const item of formats) reasons[item.number] ??= '贴纸或引用图片未识别。';
  }
  const missingExtras = formats.filter(f=>reasons[f.number] && attachments[f.number-1]?.[optionalPicture]);
  if (state === 'skipped' && missingExtras.length) note = '附带画面不可用，请只参考贴纸名称或引用说明。';
  const described = state === 'done' ? forDescription.map(p => p.number) : [];
  if (state === 'failed') {
    // At this stage note is a local, fixed failure message; never expose captions or provider errors.
    for (const picture of forDescription) reasons[picture.number] = note;
  }
  const notices = [];
  if (native.length) {
    if (forDescription.length && state !== 'done') {
      const labels = forDescription.map(p => '图' + p.number).join('、');
      const detail = labels + '转述失败，内容未知。请单独重发。';
      notices.push(detail);
      note = '【附件状态】' + detail;
    } else if (!forDescription.length) note = '';
    state = 'done';
    if (forDescription.length || native.some((p, i) => p.number !== i + 1)) {
      note += (note ? '\n' : '') + '随消息传入的原图依次是' + native.map(p => '图' + p.number).join('、') + '。';
    }
  }
  const unavailable = [];
  if (oversized.length) {
    for (const n of oversized) reasons[n] = '超过单图上限 ' + limitMiB + ' MiB，请压缩后重发。';
    const labels = oversized.sort((a,b) => a-b).map(n => '图' + n).join('、');
    notices.push(labels + '超过 ' + limitMiB + ' MiB（当前模型的单图上限），已跳过。请压缩后单独重发。');
    unavailable.push(labels + '超过 ' + limitMiB + ' MiB，未送入识图模型，内容未知。');
  }
  if (unknownFormats.length) {
    for (const n of unknownFormats) reasons[n] = '文件头无法识别，请转成 PNG、JPEG 或 WebP 后重发。';
    const detail = unknownFormats.map(n => '图'+n).join('、') + '的文件头未识别为 PNG、JPEG 或 WebP';
    notices.push(detail + '，请转成 PNG、JPEG 或 WebP 后重发。');
    unavailable.push(detail + '，内容未知。');
  }
  for (const [numbers, reason] of [
    [overflow, '超过每条消息 ' + maxPictures + ' 张的数量上限'],
    [nativeOverflow, '超出本条消息原图直看的 16 MiB 总上限'],
    [helperOverflow, '超出本条消息辅助转述的 96 MiB 总上限']
  ]) {
    if (!numbers.length) continue;
    for (const n of numbers) reasons[n] = reason + '，请分条重发。';
    const detail = numbers.map(n => '图' + n).join('、') + reason;
    notices.push(detail + '，请分条重发这些图。');
    unavailable.push(detail + '，内容未知。');
  }
  if (missingExtras.length && state === 'done')
    unavailable.push(missingExtras.map(f=>'图'+f.number).join('、')+'画面不可用，请只参考文字。');
  if (unavailable.length) {
    const summary = '【附件状态】' + unavailable.join('');
    if (state === 'done') note += (note ? '\n' : '') + summary;
    if (state === 'skipped') note = summary + '本次没有图片识别结果。';
  }
  if (failedDownloads.length && state === 'done') {
    const detail = failedDownloads.join('；');
    note += '\n【附件状态】' + detail + '。这些图片未送入识图模型，内容未知。';
    notices.push(detail + '。请单独重发相应的图片。');
  }
  if (state === 'failed' && forDescription.length > 1) {
    note = forDescription.map(p => '图' + p.number).join('、') + '：' + note;
  }
  signal.throwIfAborted();
  const record = {state, finish_reason:finishReason, note, attachments:formats};
  if (native.length) record.direct = native.map(({number, image}) => ({
    number, digest:createHash('sha256').update(image.data).digest('hex')
  }));
  if (notices.length) {
    record.attachmentNotice = notices.join('\n');
    record.noticeSent = (previous.attachmentNotice ?? previous.sizeNotice) === record.attachmentNotice && previous.noticeSent === true;
  }
  checkAccess?.();
  if (!temporary) await ctx.config.save(file, record);
  signal.throwIfAborted();
  if (onPrepared) {
    const original = native.map(p => p.number);
    const handled = new Set([...original, ...described]);
    const skipped = [...formats.map(f => f.number), ...overflow].filter(n => !handled.has(n));
    onPrepared({original, described, skipped, reasons});
  }
  return result(record);
}
