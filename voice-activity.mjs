/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */

// libfvad adapts to the signal. Share its module, never the state of two microphones.
let detector;
export const frameBytes = 640; // 20 ms, 16 kHz mono PCM16
const minFrames=6;

async function createVAD(mode) {
  detector ??= import('@ozymandiasthegreat/vad').then(module=>module.default());
  const VAD = await detector;
  return new VAD(mode==='strong' ? 3 : 2,16000);
}

// The opening gate is shared by streaming and complete-WAV drivers. Count
// actual VAD-positive 20 ms frames, including the onset used for contrast.
// Once open, use the original continuation window for responsive end timing.
export async function speechDetector(mode,create) {
  const strong=mode==='strong';
  const vad=await (create ?? createVAD)(mode);
  const frame = new Int16Array(320);
  let peak=0, dips=0;
  const levels = [];
  return {
    destroy:()=>vad.destroy(),
    reset() {
      levels.length=0;
      dips=peak=0;
      if (create) vad.reset?.();
    },
    push(pcm,active=false) {
      let energy=0;
      for (let i=0; i<frame.length; i++) {
        const sample=pcm.readInt16LE(2*i);
        frame[i]=sample;
        energy+=sample*sample;
      }
      const level=Math.sqrt(energy/frame.length);
      // Give libfvad mode 3 some headroom for soft consonants. At RMS <280
      // even a single full-energy sample times this gain fits in PCM16.
      // Both the energy checks and the audio sent upstream stay unscaled.
      if (strong && level>0 && level<280) {
        const gain=Math.min(3,280/level);
        for (let i=0;i<frame.length;i++) frame[i]*=gain;
      }
      // Injected detectors use the original PCM buffer contract.
      const speech=create ? vad.push(pcm) : vad.processFrame(frame);
      if (speech<0) throw Error('无法检测语音帧');
      peak=Math.max(level,peak*0.82);
      // Require sustained energy, then check contrast locally. A steady voiced
      // fan must neither open a turn nor keep a real utterance open forever.
      if (!speech || level<(strong ? 56 : 44) || level<peak/(strong ? 6 : 10)) {
        // Bridge up to 60 ms of weak syllable transitions, without counting
        // those frames. A negative VAD result always breaks the run.
        if (!speech || active || (levels.length && ++dips>3)) {
          levels.length=0;
          dips=0;
        }
        return false;
      }
      levels.push(level);
      if (levels.length>12) levels.shift();
      const voicedFrames=levels.length;
      if (voicedFrames<(active && !strong ? 4 : minFrames)) return false;
      const sorted=levels.toSorted((a,b)=>a-b);
      if (!active) {
        // A single loud click and its faint decay cannot qualify a turn.
        // A clear short word may open after 120 ms in either mode.
        const sustainedPeak=sorted.at(-2);
        if (sustainedPeak<(strong ? 108 : 88)) return false;
        if (strong && voicedFrames<7 && sustainedPeak<140) return false;
        if (sorted.at(-4)<sorted.at(-1)*0.30) return false;
      }
      const margin=Math.floor(sorted.length*0.15);
      const contrast=sorted.length<=6 ? 1.5 : (strong ? 1.26 : 1.18);
      return sorted.at(-1-margin)>sorted[margin]*contrast;
    }
  };
}

// Compatibility path for drivers returning a complete WAV.
export async function containsSpeech(wav,mode) {
  if (mode==='off') return true;
  if (wav.length<44+minFrames*frameBytes) return false;
  const vad=await speechDetector(mode);
  try {
    for (let pos=44;pos+frameBytes<=wav.length;pos+=frameBytes)
      if (vad.push(wav.subarray(pos,pos+frameBytes))) return true;
    return false;
  } finally { vad.destroy(); }
}
