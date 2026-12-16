/*! SPDX-License-Identifier: AGPL-3.0-only. See LICENSE-ADDITIONAL. */

// The decoder produces 16 kHz mono PCM16 with a fixed 44-byte WAV header.
// Classify the utterance locally, preserving the entire original recording if accepted.
let detector;
export async function containsSpeech(wav, mode) {
  if (mode === 'off') return true;
  const strong = mode === 'strong';
  const frame = new Int16Array(320); // 20 ms, dedicated backing buffer for libfvad
  const frameBytes = frame.byteLength;
  if (wav.length < 44 + 5*frameBytes) return false;
  detector ??= import('@ozymandiasthegreat/vad').then(module => module.default());
  const VAD = await detector;
  // libfvad adapts to the signal. Do not carry state across speakers or recordings.
  const vad = new VAD(strong ? 3 : 2, 16000);
  try {
    let peak = 0, run = 0, longest = 0;
    const levels = [];
    for (let pos=44; pos+frameBytes<=wav.length; pos+=frameBytes) {
      let energy = 0;
      for (let i=0; i<frame.length; i++) {
        const sample = wav.readInt16LE(pos+2*i);
        frame[i] = sample;
        energy += sample*sample;
      }
      const speech = vad.processFrame(frame);
      if (speech < 0) throw Error('无法检测语音帧');
      // VAD can stay positive briefly after a click. Require real sustained energy.
      const level = Math.sqrt(energy/frame.length);
      peak = Math.max(level,peak*0.82);
      if (speech && level >= (strong ? 50 : 22) && level >= peak/(strong ? 6 : 10)) {
        levels.push(level);
        longest = Math.max(longest,++run);
      } else run = 0;
    }
    if (longest < (strong ? 6 : 4)) return false;
    // A steady fan tone can be voiced for the whole clip. Ignore isolated outliers.
    levels.sort((a,b) => a-b);
    const margin = Math.floor(levels.length*0.15);
    // Initial background adaptation can flag the first ~100 ms even in a quiet room.
    const contrast = levels.length <= 6 ? 1.5 : (strong ? 1.26 : 1.18);
    return levels[levels.length-1-margin] > levels[margin]*contrast;
  } finally {
    vad.destroy();
  }
}
