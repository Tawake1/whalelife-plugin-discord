/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */
import OpusScript from 'opusscript';
import { MPEGDecoder } from 'mpg123-decoder';

// Discord delivers decrypted Opus packets. Decode straight to a 16 kHz mono WAV for the speech service.
export async function recordSpeech(stream, signal) {
  const decoder = new OpusScript(16000,1,OpusScript.Application.VOIP);
  const chunks = [];
  let bytes = 0;
  const abort = () => stream.destroy();
  signal.addEventListener('abort', abort, {once:true});
  const timer = setTimeout(() => stream.destroy(Error('单次发言超过 45 秒。')), 45000);
  try {
    signal.throwIfAborted();
    for await (const packet of stream) {
      signal.throwIfAborted();
      if (!packet.length || packet.length > 3828) throw Error('无效的 Opus 语音帧');
      const pcm = decoder.decode(packet);
      bytes += pcm.length;
      if (bytes > 45 * 32000) throw Error('单次发言超过 45 秒。');
      chunks.push(pcm);
    }
    signal.throwIfAborted();
    if (bytes < 3200) return;
    const header = Buffer.alloc(44);
    header.write('RIFF'); header.writeUInt32LE(bytes+36,4); header.write('WAVEfmt ',8);
    header.writeUInt32LE(16,16); header.writeUInt16LE(1,20); header.writeUInt16LE(1,22);
    header.writeUInt32LE(16000,24); header.writeUInt32LE(32000,28);
    header.writeUInt16LE(2,32); header.writeUInt16LE(16,34); header.write('data',36);
    header.writeUInt32LE(bytes,40);
    return Buffer.concat([header,...chunks],44+bytes);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
    decoder.delete();
    stream.destroy();
  }
}

// Decode incrementally. The Discord player consumes 48 kHz signed stereo PCM with backpressure.
export async function* playbackPcm(mp3, signal, volume = 100) {
  const scale = 32768 * (volume / 100);
  const decoder = new MPEGDecoder();
  await decoder.ready;
  let frames = 0;
  try {
    for (let pos=0; pos<mp3.length; pos+=4096) {
      signal.throwIfAborted();
      const {channelData,samplesDecoded,sampleRate} = decoder.decode(mp3.subarray(pos,pos+4096));
      if (!samplesDecoded) continue;
      const count = Math.round(samplesDecoded * 48000 / sampleRate);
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
