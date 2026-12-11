/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { ProxyAgent } from 'undici';
import { snowflake } from './transport.mjs';

const maxAudioBytes = 16 * 1024 * 1024;
const maxResultBytes = 128 * 1024;
export class VoiceNotice extends Error {}

async function readBounded(response, limit, tooLarge) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error('request failed');
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new VoiceNotice(tooLarge);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new VoiceNotice(tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function speechConnection(ctx, model) {
  const connection = ctx.models.connection(model);
  if (connection.type !== 'stt' || connection.protocol !== 'openai-compatible')
    throw new VoiceNotice('请选择使用 OpenAI 兼容转写接口的 STT 模型。');
  return connection;
}

async function downloadVoice(attachment, channel, download, signal) {
  const tooLarge = '这条语音超过 16 MiB，请分成几条短留言重发。';
  if (attachment?.size > maxAudioBytes) throw new VoiceNotice(tooLarge);
  const url = new URL(attachment.url);
  const parts = url.pathname.split('/');
  if (url.origin !== 'https://cdn.discordapp.com' || url.username || url.password ||
      parts.length !== 5 || parts[1] !== 'attachments' || parts[2] !== channel ||
      !snowflake(attachment.id) || parts[3] !== attachment.id || !parts[4])
    throw Error('invalid attachment');
  const timed = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  const audio = await readBounded(await download(url, {signal:timed, redirect:'error', credentials:'omit'}), maxAudioBytes, tooLarge);
  if (audio.toString('ascii',0,4) !== 'OggS' || !audio.subarray(0,512).includes('OpusHead'))
    throw new VoiceNotice('这条留言不是可识别的 Ogg Opus 语音，请用 Discord 的录音按钮重发。');
  return audio;
}

// WhaleLife v0.1.6 lists chat models without input-modality metadata.
export function acceptsVoice(model) {
  return model.type === 'chat' && /^(?:Qwen\/)?Qwen3-Omni-30B-A3B-Instruct$/i.test(model.model);
}

export function listeningConnection(ctx, model) {
  if (!model) throw new VoiceNotice('请先选择支持音频输入的直听模型。');
  const connection = ctx.models.connection(model);
  if (connection.protocol !== 'openai-compatible' || !acceptsVoice(connection))
    throw new VoiceNotice('直听需要支持 audio_url 的 Qwen3-Omni-30B-A3B-Instruct 对话模型。');
  return connection;
}

function transcriptionForm(connection, audio, mime) {
  const form = new FormData();
  for (const [key,value] of Object.entries(connection.parameters || {})) {
    if (!['model','file','response_format','stream'].includes(key) && ['string','number','boolean'].includes(typeof value))
      form.set(key,String(value));
  }
  form.set('model',connection.model);
  form.set('response_format','json');
  form.set('file',new Blob([audio], {type:mime}),mime === 'audio/wav' ? 'message.wav' : 'message.ogg');
  return form;
}

function listeningBody(connection, audio, mime, addressedOnly) {
  return JSON.stringify({
    ...connection.parameters,
    model:connection.model, stream:false,
    messages:[
      {role:'system',content:addressedOnly
        ? '首行只写说话人的原话，保留称呼和停顿的标点。不要加说话人或引号。听到明确的语气、环境音时，可另起一行以【听感】开头简述。没有人声就只写【听感】。不要代替助手回答。'
        : '你是聊天助手的听觉输入。用简短中文保留发言人的原话及明确可听见的语气、停顿或环境声。听不清时说明不确定。不要代替聊天助手回答，不要猜测身份或未说出的意图。'},
      {role:'user',content:[{type:'audio_url',audio_url:{url:'data:'+mime+';base64,'+audio.toString('base64')}}]}
    ]
  });
}

function modelEndpoint(connection, path) {
  const endpoint = new URL(connection.base_url);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash)
    throw Error('invalid model endpoint');
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + path;
  return endpoint;
}

export function synthesisConnection(ctx, model) {
  const connection = ctx.models.connection(model);
  if (connection.type !== 'tts' || connection.protocol !== 'openai-compatible')
    throw new VoiceNotice('请选择使用 OpenAI 兼容语音合成接口的 TTS 模型。');
  return connection;
}

export async function synthesizeReply(ctx, model, voice, text, signal) {
  signal.throwIfAborted();
  if (text.length > 4096) throw new VoiceNotice('回复超过 4096 字符');
  const connection = synthesisConnection(ctx, model);
  const endpoint = modelEndpoint(connection, '/audio/speech');
  const dispatcher = connection.proxy_url ? new ProxyAgent(connection.proxy_url) : undefined;
  try {
    const parameters = {...connection.parameters};
    delete parameters.stream;
    delete parameters.stream_format;
    const response = await fetch(endpoint, {
      method:'POST', redirect:'error', dispatcher,
      signal:AbortSignal.any([signal, AbortSignal.timeout((connection.timeout_seconds || 120) * 1000)]),
      headers:{'Content-Type':'application/json', ...(connection.api_key && {Authorization:'Bearer '+connection.api_key})},
      body:JSON.stringify({...parameters, model:connection.model, input:text,
        ...(voice && {voice}), response_format:'mp3'})
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new VoiceNotice('语音合成服务返回 HTTP '+response.status);
    }
    const data = await readBounded(response,8 * 1024 * 1024,'音频超过 8 MiB');
    // Skip the optional ID3v2 header before checking for an MPEG Layer III frame.
    let offset = 0;
    if (data.length >= 10 && data.toString('ascii',0,3) === 'ID3') {
      const tagSize = data.subarray(6,10).reduce((size,byte) => size * 128 + byte, 0);
      offset = 10 + tagSize + (data[3] === 4 && (data[5] & 0x10) ? 10 : 0);
    }
    if (data.length < offset + 4 || data[offset] !== 0xff || (data[offset + 1] & 0xe6) !== 0xe2) throw new VoiceNotice('语音服务未返回 MP3');
    return {name:'whale-reply.mp3', contentType:'audio/mpeg', data};
  } finally { await dispatcher?.close(); }
}

export async function readVoice(ctx, {mode = 'stt', model, account, channel, messageId, attachment, download, signal}) {
  const path = 'voice-receipts/' + account + '/' + channel + '/' + messageId + '.json';
  const saved = await ctx.config.read(path);
  // Keep the original input fingerprint even if a replay follows a settings change.
  if (typeof saved.text === 'string' && saved.text) return {mode:saved.mode ?? 'stt', text:saved.text};
  const text = await hearAudio(ctx, {mode, model, signal, mime:'audio/ogg',
    loadAudio:() => downloadVoice(attachment, channel, download, signal)});
  signal.throwIfAborted();
  const receipt = {mode, text};
  await ctx.config.save(path,receipt);
  return receipt;
}

export async function hearAudio(ctx, {mode, model, signal, mime, loadAudio, addressedOnly = false}) {
  const direct = mode === 'direct';
  if (!direct && !model) throw new VoiceNotice('私信语音转写已关闭。请在 Discord 设置的「语音 → 听与说」里选择语音转写模型。');
  let stage = '读取语音模型配置';
  let dispatcher;
  try {
    const connection = direct ? listeningConnection(ctx, model) : speechConnection(ctx, model);
    const endpoint = modelEndpoint(connection, direct ? '/chat/completions' : '/audio/transcriptions');
    stage = '下载语音';
    const audio = await loadAudio();
    stage = direct ? '原声直听' : '语音转写';
    if (connection.proxy_url) dispatcher = new ProxyAgent(connection.proxy_url);
    const response = await fetch(endpoint, {
      method:'POST', body:direct ? listeningBody(connection, audio, mime, addressedOnly) : transcriptionForm(connection, audio, mime), redirect:'error', dispatcher,
      signal:AbortSignal.any([signal, AbortSignal.timeout((connection.timeout_seconds || 120)*1000)]),
      headers:{...(direct && {'Content-Type':'application/json'}), ...(connection.api_key && {Authorization:'Bearer '+connection.api_key})}
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new VoiceNotice('语音服务返回 HTTP '+response.status+'，请检查模型配置或改用文字。');
    }
    const raw = await readBounded(response,maxResultBytes,'转写结果太长，请分成几条短留言重发。');
    const result = JSON.parse(raw);
    const choice = direct ? result.choices?.[0] : null;
    if (direct && choice?.finish_reason && choice.finish_reason !== 'stop')
      throw new VoiceNotice('直听模型没有返回完整结果，请分条重发。');
    const text = direct ? choice?.message?.content : result.text;
    if (typeof text !== 'string' || !text.trim()) throw new VoiceNotice('这条语音没听清，请重发或用文字补充。');
    if (text.trim().length + '【语音转写】'.length > 16000) throw new VoiceNotice('转写结果太长，请分成几条短留言重发。');
    return text.trim();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof VoiceNotice) throw error;
    throw new VoiceNotice(stage + (error?.name === 'TimeoutError' ? '超时' : '失败') + '，请稍后重发或用文字补充。');
  } finally {
    await dispatcher?.close();
  }
}
