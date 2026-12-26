/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import OpusScript from 'opusscript';
import { MPEGDecoder } from 'mpg123-decoder';
import { frameBytes, speechDetector } from './voice-activity.mjs';

const maxBytes=45*32000;

function wav(chunks) {
  const bytes=chunks.reduce((total,chunk)=>total+chunk.length,0);
  if (bytes<3200) return;
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(bytes+36,4); header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16); header.writeUInt16LE(1,20); header.writeUInt16LE(1,22);
  header.writeUInt32LE(16000,24); header.writeUInt32LE(32000,28);
  header.writeUInt16LE(2,32); header.writeUInt16LE(16,34); header.write('data',36);
  header.writeUInt32LE(bytes,40);
  return Buffer.concat([header,...chunks],44+bytes);
}

// One Discord subscription can contain many utterances. Never wait for the
// network or the reply queue here: speaking.start may not fire again for hours.
function segmenter(vad, hooks, signal) {
  let frames=[], pending=Buffer.alloc(0), idle=0, quiet=0, pause=0, tail, limit;
  let lastVoice,lastPacket,preview,tried=false,speculating=false;
  function snapshot() {
    return wav(frames.slice(0,frames.length-Math.max(0,quiet-10)));
  }
  // Discord can stop sending packets altogether, or keep streaming a fan.
  // Use the wall clock and PCM duration, but speculate only once per utterance.
  function probe() {
    if (tried || !pause || signal.aborted || !hooks.onPreview) return;
    tried=speculating=true;
    hooks.onPreview(snapshot());
  }
  function clear() {
    clearTimeout(preview);
    preview=undefined;
    clearTimeout(tail);
    tail=undefined;
    clearTimeout(limit);
  }
  function finish() {
    clear();
    if (!pause || signal.aborted) return;
    const audio=snapshot();
    tried=speculating=false;
    frames=[];
    pause=quiet=idle=0;
    vad.reset();
    hooks.onAudio(audio,lastVoice);
  }
  function frame(pcm) {
    const now=performance.now();
    // Packet gaps have no silent PCM frames. Don't join scattered clicks
    // into an onset, or keep unrelated audio in the pre-roll.
    if (!pause && lastPacket!==undefined && now-lastPacket>120) {
      vad.reset();
      frames=[];
    }
    lastPacket=now;
    const voiced=vad.push(pcm,Boolean(pause));
    frames.push(pcm);
    if (!pause) {
      // Keep only the last 300 ms before confirmation. Do not reset VAD
      // adaptation at a noise boundary or lose a word spanning that boundary.
      if (frames.length>15) frames.shift();
      // Only a sustained onset can create a turn. No speculative STT,
      // capture slot or interruption exists for a rejected candidate.
      if (!voiced) {
        if (++idle===175) { hooks.onNoise(); idle=0; }
        return;
      }
      idle=0;
      pause=hooks.onVoice();
      limit=setTimeout(finish,45000);
    }
    if (voiced) {
      lastVoice=now;
      if (speculating) {
        speculating=false;
        hooks.onResume?.();
      } else if (!tried && hooks.onPreview && pause===800) {
        if (preview) preview.refresh();
        else preview=setTimeout(probe,400);
      }
      quiet=0;
      if (tail) tail.refresh();
      else tail=setTimeout(finish,pause);
    } else if (++quiet===20 && pause===800) probe();
    if (quiet*20>=pause || frames.length*frameBytes>=maxBytes) finish();
  }
  return {
    push(pcm) {
      const data=pending.length ? Buffer.concat([pending,pcm]) : pcm;
      let pos=0;
      for (;pos+frameBytes<=data.length;pos+=frameBytes) frame(data.subarray(pos,pos+frameBytes));
      pending=data.subarray(pos);
    },
    end() {
      if (pause) finish();
      else if (idle) hooks.onNoise();
    },
    close:clear
  };
}

// Without a detector, preserve the original AfterSilence recording path.
export async function recordSpeech(stream,signal,hooks) {
  const decoder=new OpusScript(16000,1,OpusScript.Application.VOIP);
  const abort=()=>stream.destroy();
  signal.addEventListener('abort',abort,{once:true});
  let vad,segments,timer;
  try {
    signal.throwIfAborted();
    if (hooks && hooks.mode!=='off') {
      try { vad=await speechDetector(hooks.mode,hooks.detector); }
      catch { hooks.onFallback(); }
      signal.throwIfAborted();
      if (vad) segments=segmenter(vad,hooks,signal);
    }
    const chunks=[];
    let bytes=0;
    if (!segments) timer=setTimeout(()=>stream.destroy(Error('单次发言超过 45 秒。')),45000);
    for await (const packet of stream) {
      signal.throwIfAborted();
      if (!packet.length || packet.length>3828) throw Error('无效的 Opus 语音帧');
      const pcm=decoder.decode(packet);
      if (segments) segments.push(pcm);
      else {
        bytes+=pcm.length;
        if (bytes>maxBytes) throw Error('单次发言超过 45 秒。');
        chunks.push(pcm);
      }
    }
    signal.throwIfAborted();
    if (segments) segments.end();
    else return wav(chunks);
  } catch (error) {
    // Destroying a pending Node stream can surface ERR_STREAM_PREMATURE_CLOSE.
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    segments?.close();
    vad?.destroy();
    signal.removeEventListener('abort',abort);
    decoder.delete();
    stream.destroy();
  }
}

// Decode incrementally. The Discord player consumes 48 kHz signed stereo PCM with backpressure.
async function* mp3Chunks(audio,signal) {
  const input=audio instanceof Uint8Array ? [audio] : audio;
  for await (const bytes of input) {
    for (let pos=0;pos<bytes.length;pos+=4096) {
      signal.throwIfAborted();
      yield bytes.subarray(pos,pos+4096);
    }
  }
}

export async function* playbackPcm(mp3, signal, volume = 100, timing) {
  signal.throwIfAborted();
  const scale = 32768 * (volume / 100);
  const decoder = new MPEGDecoder();
  let frames = 0, remainder = 0;
  try {
    await decoder.ready;
    for await (const chunk of mp3Chunks(mp3,signal)) {
      signal.throwIfAborted();
      const {channelData,samplesDecoded,sampleRate} = decoder.decode(chunk);
      if (!samplesDecoded) continue;
      if (!frames) timing?.decoded();
      // Network packet boundaries must not accumulate rounding drift at 44.1 kHz.
      const exact = samplesDecoded * 48000 / sampleRate + remainder;
      const count = Math.round(exact);
      remainder = exact-count;
      frames += count;
      if (frames > 48000*240) throw Error('语音回复超过四分钟。');
      const out = Buffer.allocUnsafe(count*4);
      for (let i=0;i<count;i++) {
        const at = Math.min(i*sampleRate/48000,samplesDecoded-1);
        const left = Math.floor(at), right = Math.min(left+1,samplesDecoded-1);
        for (let ch=0;ch<2;ch++) {
          const data = channelData[ch] ?? channelData[0];
          const value = data[left]+(data[right]-data[left])*(at-left);
          out.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(value*scale))),4*i+2*ch);
        }
      }
      yield out;
    }
    if (!frames) throw Error('语音回复无法解码。');
  } finally { decoder.free(); }
}
