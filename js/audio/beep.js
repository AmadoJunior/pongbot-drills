// Short alert tones made with Web Audio (no sound files).
// Browsers only let a page play sound after the user has tapped it, so
// unlockAudio() runs on every tap (main.js) and the context is reused.
let ctx = null;

function context() {
  const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AC) return null;
  ctx ??= new AC();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

export function unlockAudio() {
  try { context(); } catch { /* no audio */ }
}

/** `count` beeps of `ms` each at `freq` Hz. */
export function beep({ freq = 1320, ms = 110, count = 2, volume = 0.3 } = {}) {
  let ac;
  try { ac = context(); } catch { return; }
  if (!ac) return;
  const start = ac.currentTime + 0.02;
  for (let i = 0; i < count; i++) {
    const t = start + i * (ms + 70) / 1000, end = t + ms / 1000;
    const osc = ac.createOscillator(), gain = ac.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + 0.01);
    gain.gain.setValueAtTime(volume, end - 0.02);
    gain.gain.linearRampToValueAtTime(0, end);
    osc.connect(gain).connect(ac.destination);
    osc.start(t);
    osc.stop(end + 0.02);
  }
}
