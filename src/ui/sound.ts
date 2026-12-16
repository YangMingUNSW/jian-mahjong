// 音效全部用 Web Audio 现场合成，不带音频文件

let ctx: AudioContext | null = null;
let muted = localStorage.getItem('jian-mahjong-muted') === '1';

export const isMuted = () => muted;

export function setMuted(m: boolean) {
  muted = m;
  localStorage.setItem('jian-mahjong-muted', m ? '1' : '0');
}

/** 浏览器要求在用户点击后才能出声，开局时调一次 */
export function unlockAudio() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

function noise(a: AudioContext, at: number, dur: number, freq: number, gain: number, type: BiquadFilterType = 'bandpass') {
  const buf = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(a.destination);
  src.start(at);
}

function tone(a: AudioContext, at: number, dur: number, freq: number, gain: number, type: OscillatorType = 'sine') {
  const o = a.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  const g = a.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(a.destination);
  o.start(at);
  o.stop(at + dur + 0.02);
}

export type Sfx = 'tile' | 'draw' | 'call' | 'hu' | 'flip' | 'dice' | 'bo' | 'clack' | 'rise';

export function sfx(name: Sfx) {
  if (muted || !ctx) return;
  const a = ctx;
  const t = a.currentTime;
  switch (name) {
    case 'tile':
      noise(a, t, 0.05, 2400, 0.9);
      tone(a, t, 0.08, 170, 0.35);
      break;
    case 'draw':
      noise(a, t, 0.03, 3500, 0.25, 'highpass');
      break;
    case 'call':
      tone(a, t, 0.12, 660, 0.18, 'triangle');
      tone(a, t + 0.09, 0.16, 990, 0.18, 'triangle');
      break;
    case 'bo':
      [784, 988, 1175].forEach((f, i) => tone(a, t + i * 0.06, 0.25, f, 0.14, 'triangle'));
      break;
    case 'hu':
      [523, 659, 784, 1047, 1319].forEach((f, i) => tone(a, t + i * 0.09, 0.5, f, 0.16, 'triangle'));
      noise(a, t, 0.4, 6000, 0.15, 'highpass');
      break;
    case 'flip':
      noise(a, t, 0.04, 1800, 0.6);
      break;
    case 'dice':
      for (let i = 0; i < 6; i++) noise(a, t + i * 0.07 + Math.random() * 0.03, 0.03, 2800, 0.5);
      break;
    case 'clack':
      noise(a, t, 0.03, 3000 + Math.random() * 800, 0.45);
      tone(a, t, 0.05, 380 + Math.random() * 120, 0.07);
      break;
    case 'rise':
      noise(a, t, 0.9, 320, 0.5, 'lowpass');
      tone(a, t, 0.8, 70, 0.12);
      for (let i = 0; i < 10; i++) noise(a, t + 0.15 + i * 0.06 + Math.random() * 0.03, 0.025, 2600, 0.18);
      break;
  }
}
