/*! Copyright (c) 2026 WhaleLife Discord plugin contributors.
 * SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL.
 */
import { ProxyAgent } from 'undici';
import { snowflake } from './transport.mjs';

// Keep credentials and sockets scoped to one plugin instance. A channel
// reconnect can keep using the pool, but a plugin reload cannot inherit it.
const pools=new WeakMap();
const maxProxies=4;
function retire(pool,agent) {
  // close() drains active requests, including a first sentence still playing.
  const task=agent.close().catch(()=>agent.destroy()).catch(()=>{}).finally(()=>pool.retiring.delete(task));
  pool.retiring.add(task);
}

export function closeVoiceDispatchers(ctx) {
  const pool=pools.get(ctx);
  if (!pool) return;
  if (!pool.closing) {
    ctx.signal.removeEventListener('abort',pool.shutdown);
    for (const agent of pool.agents.values()) retire(pool,agent);
    pool.agents.clear();
    pool.closing=Promise.allSettled([...pool.retiring]).then(()=>pools.delete(ctx));
  }
  return pool.closing;
}

function voiceDispatcher(ctx,url) {
  if (!url) return;
  // Standalone callers without an unload signal own a single-use dispatcher.
  if (!ctx.signal) return new ProxyAgent(url);
  ctx.signal.throwIfAborted();
  let pool=pools.get(ctx);
  if (!pool) {
    pool={agents:new Map(),retiring:new Set(),shutdown:()=>closeVoiceDispatchers(ctx)};
    pools.set(ctx,pool);
    ctx.signal.addEventListener('abort',pool.shutdown,{once:true});
  }
  if (pool.closing) throw Error('Voice service stopped');
  const {agents}=pool;
  const agent=agents.get(url) ?? new ProxyAgent(url);
  agents.delete(url);
  agents.set(url,agent);
  if (agents.size>maxProxies) {
    const oldest=agents.keys().next().value;
    retire(pool,agents.get(oldest));
    agents.delete(oldest);
  }
  return agent;
}

function requestLifetime(ctx,signal,connection) {
  const timeout=AbortSignal.timeout((connection.timeout_seconds || 120)*1000);
  return AbortSignal.any(ctx.signal ? [ctx.signal,signal,timeout] : [signal,timeout]);
}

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

const maxReplyBytes = 8 * 1024 * 1024;
const invalidMp3 = () => new VoiceNotice('语音服务未返回 MP3');

// Read only through the first Layer III header. Preserve ID3 and any extra
// bytes in the same network packet for both the decoder and file consumers.
async function mp3Prefix(read) {
  let chunk, pos=0;
  async function take(count) {
    const out=Buffer.allocUnsafe(count);
    let filled=0;
    while (filled<count) {
      if (!chunk || pos===chunk.length) {
        chunk=await read();
        if (!chunk) throw invalidMp3();
        pos=0;
      }
      const size=Math.min(count-filled,chunk.length-pos);
      out.set(chunk.subarray(pos,pos+size),filled);
      pos+=size;
      filled+=size;
    }
    return out;
  }
  const prefix=[];
  let frame=await take(4);
  if (frame.toString('latin1',0,3)==='ID3') {
    const header=await take(6);
    let size=0;
    for (const byte of header.subarray(2)) {
      if (byte>127) throw invalidMp3();
      size=size*128+byte;
    }
    if (frame[3]===4 && (header[1]&0x10)) size+=10;
    if (size+14>maxReplyBytes) throw invalidMp3();
    prefix.push(frame,header,await take(size));
    frame=await take(4);
  }
  if (frame[0]!==0xff || (frame[1]&0xe6)!==0xe2 || (frame[1]&0x18)===0x08 ||
      (frame[2]&0xf0)===0xf0 || (frame[2]&0x0c)===0x0c) throw invalidMp3();
  prefix.push(frame,chunk.subarray(pos));
  return Buffer.concat(prefix);
}

// Callers own close() even if playback is cancelled before the first next().
export async function synthesizeReplyStream(ctx, model, voice, text, signal, timing) {
  signal.throwIfAborted();
  if (text.length > 4096) throw new VoiceNotice('回复超过 4096 字符');
  const connection = synthesisConnection(ctx, model);
  const endpoint = modelEndpoint(connection, '/audio/speech');
  const lifetime=requestLifetime(ctx,signal,connection);
  lifetime.throwIfAborted();
  const dispatcher = voiceDispatcher(ctx,connection.proxy_url);
  let reader, closing;
  function close() {
    return closing ??= (async()=>{
      lifetime.removeEventListener('abort',close);
      try { await reader?.cancel(); } catch { /* Already failed or aborted. */ }
      finally {
        reader?.releaseLock();
        if (!ctx.signal) await dispatcher?.close();
      }
    })();
  }
  try {
    const parameters = {...connection.parameters};
    delete parameters.stream;
    delete parameters.stream_format;
    timing?.requesting();
    const response = await fetch(endpoint, {
      method:'POST', redirect:'error', dispatcher, signal:lifetime,
      headers:{'Content-Type':'application/json', ...(connection.api_key && {Authorization:'Bearer '+connection.api_key})},
      body:JSON.stringify({...parameters, model:connection.model, input:text,
        ...(voice && {voice}), response_format:'mp3'})
    });
    reader=response.body?.getReader();
    lifetime.throwIfAborted();
    lifetime.addEventListener('abort',close,{once:true});
    if (!response.ok) throw new VoiceNotice('语音合成服务返回 HTTP '+response.status);
    if (!reader) throw invalidMp3();
    const length=Number(response.headers.get('content-length'));
    if (length>maxReplyBytes) throw new VoiceNotice('音频超过 8 MiB');
    const checkLength=length>0 && !response.headers.has('content-encoding');
    let bytes=0;
    async function read() {
      lifetime.throwIfAborted();
      const {done,value}=await reader.read();
      lifetime.throwIfAborted();
      if (done) {
        if (checkLength && bytes<length)
          throw new VoiceNotice('语音合成服务返回的音频不完整');
        return;
      }
      bytes+=value.length;
      if (bytes>maxReplyBytes) throw new VoiceNotice('音频超过 8 MiB');
      return value;
    }
    const first=await mp3Prefix(read);
    async function* chunks() {
      try {
        lifetime.throwIfAborted();
        yield first;
        for (let chunk; (chunk=await read());) yield chunk;
      } finally { await close(); }
    }
    return {stream:chunks(),close};
  } catch (error) {
    await close();
    throw error;
  }
}

// Private messages, settings preview and speculative synthesis need a complete file.
export async function synthesizeReply(ctx, model, voice, text, signal) {
  const {stream}=await synthesizeReplyStream(ctx,model,voice,text,signal);
  const data=Buffer.concat(await Array.fromAsync(stream));
  return {name:'whale-reply.mp3',contentType:'audio/mpeg',data};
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

export async function hearAudio(ctx, {mode, model, signal, mime, loadAudio, allowEmpty = false, addressedOnly = false, onRequest}) {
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
    const lifetime=requestLifetime(ctx,signal,connection);
    lifetime.throwIfAborted();
    dispatcher=voiceDispatcher(ctx,connection.proxy_url);
    onRequest?.();
    const response = await fetch(endpoint, {
      method:'POST', body:direct ? listeningBody(connection, audio, mime, addressedOnly) : transcriptionForm(connection, audio, mime), redirect:'error', dispatcher,
      signal:lifetime,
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
    if (allowEmpty && typeof text==='string' && !text.trim()) return '';
    if (typeof text !== 'string' || !text.trim()) throw new VoiceNotice('这条语音没听清，请重发或用文字补充。');
    if (text.trim().length + '【语音转写】'.length > 16000) throw new VoiceNotice('转写结果太长，请分成几条短留言重发。');
    return text.trim();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof VoiceNotice) throw error;
    throw new VoiceNotice(stage + (error?.name === 'TimeoutError' ? '超时' : '失败') + '，请稍后重发或用文字补充。');
  } finally {
    if (!ctx.signal) await dispatcher?.close();
  }
}
