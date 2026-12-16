import { readLocal, writeLocal } from '../storage';

// 音效全部用 Web Audio 现场合成，不带音频文件。
// 牌声、骰子这类短促的声音直接出；锣、鼓、钹、古筝、钟、鞭炮按真乐器的发声方式合成，再加一点混响。

let ctx: AudioContext | null = null;
let muted = readLocal('jian-mahjong-muted') === '1';

export const isMuted = () => muted;

export function setMuted(m: boolean) {
  muted = m;
  writeLocal('jian-mahjong-muted', m ? '1' : '0');
}

/** 浏览器要求在用户点击后才能出声，开局时调一次 */
export function unlockAudio() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
}

// ---------------- 总线：干声 + 混响，最后过压缩器防爆音 ----------------

interface Bus { dry: AudioNode; rev: AudioNode }
let bus: Bus | null = null;

/** 混响的脉冲响应：两个声道各自衰减的噪声，越往后越闷 */
function impulse(a: BaseAudioContext, sec: number) {
  const n = Math.floor(a.sampleRate * sec);
  const b = a.createBuffer(2, n, a.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const k = i / n;
      lp += (Math.random() * 2 - 1 - lp) * (0.85 - 0.7 * k);
      d[i] = lp * (1 - k) ** 2.4;
    }
  }
  return b;
}

function getBus(a: BaseAudioContext): Bus {
  if (bus) return bus;
  const comp = a.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.knee.value = 8;
  comp.ratio.value = 4;
  comp.attack.value = 0.003;
  comp.release.value = 0.25;
  // 最后压一点总音量，再软削波：锣鼓镲叠在一起时也不爆音（0.7 以下原样通过，曲线的输入范围是 -1..1）
  const trim = a.createGain();
  trim.gain.value = 0.85;
  const clip = a.createWaveShaper();
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = i / 1024 - 1;
    const ax = Math.abs(x);
    curve[i] = Math.sign(x) * (ax <= 0.7 ? ax : 0.7 + 0.3 * Math.tanh((ax - 0.7) / 0.3));
  }
  clip.curve = curve;
  comp.connect(trim).connect(clip).connect(a.destination);
  const dry = a.createGain();
  dry.connect(comp);
  const conv = a.createConvolver();
  conv.buffer = impulse(a, 2.6);
  const rev = a.createGain();
  rev.gain.value = 0.5;
  rev.connect(conv).connect(comp);
  bus = { dry, rev };
  return bus;
}

/** 接到总线上：send 是送进混响的比例，pan 是左右（-1..1） */
function route(a: BaseAudioContext, node: AudioNode, send = 0, pan = 0) {
  const b = getBus(a);
  let n = node;
  if (pan) {
    const p = a.createStereoPanner();
    p.pan.value = pan;
    node.connect(p);
    n = p;
  }
  n.connect(b.dry);
  if (send > 0) {
    const s = a.createGain();
    s.gain.value = send;
    n.connect(s).connect(b.rev);
  }
}

// ---------------- 基本发声 ----------------

let white: AudioBuffer | null = null;

interface NoiseOpts {
  f: number;
  /** 滤波频率在这段时间里滑到 f2 */
  f2?: number;
  q?: number;
  type?: BiquadFilterType;
  gain: number;
  attack?: number;
  send?: number;
  pan?: number;
}

/** 一段滤过的噪声：拍击、沙沙声、爆竹 */
function noise(a: BaseAudioContext, at: number, dur: number, o: NoiseOpts) {
  if (!white || white.sampleRate !== a.sampleRate) {
    white = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
    const d = white.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const src = a.createBufferSource();
  src.buffer = white;
  src.loop = true;
  const f = a.createBiquadFilter();
  f.type = o.type ?? 'bandpass';
  f.frequency.setValueAtTime(o.f, at);
  if (o.f2) f.frequency.exponentialRampToValueAtTime(o.f2, at + dur);
  f.Q.value = o.q ?? 1;
  const g = a.createGain();
  const atk = o.attack ?? 0.001;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(o.gain, at + atk);
  g.gain.setTargetAtTime(0, at + atk, Math.max(0.004, (dur - atk) / 4));
  src.connect(f).connect(g);
  route(a, g, o.send, o.pan);
  src.start(at, Math.random() * 1.8);
  src.stop(at + dur + 0.05);
}

interface ToneOpts {
  f: number;
  /** 音高在 glide 秒内滑到 f2 */
  f2?: number;
  glide?: number;
  type?: OscillatorType;
  gain: number;
  attack?: number;
  send?: number;
  pan?: number;
}

function tone(a: BaseAudioContext, at: number, dur: number, o: ToneOpts) {
  const osc = a.createOscillator();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.f, at);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, at + (o.glide ?? dur));
  const g = a.createGain();
  const atk = o.attack ?? 0.004;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(o.gain, at + atk);
  g.gain.setTargetAtTime(0, at + atk, Math.max(0.004, (dur - atk) / 5));
  osc.connect(g);
  route(a, g, o.send, o.pan);
  osc.start(at);
  osc.stop(at + dur + 0.05);
}

const plucks = new Map<number, AudioBuffer>();

/** 拨弦（Karplus–Strong）：一小段噪声在延迟线里来回，每圈磨掉一点高频，就是琴弦的声音 */
function pluckBuffer(a: BaseAudioContext, f: number) {
  const key = Math.round(f * 10) * 100000 + a.sampleRate;
  const hit = plucks.get(key);
  if (hit) return hit;
  const sr = a.sampleRate;
  const len = Math.floor(sr * 2.4);
  const b = a.createBuffer(1, len, sr);
  const d = b.getChannelData(0);
  const n = Math.max(2, Math.round(sr / f));
  const ring = new Float32Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    lp += (Math.random() * 2 - 1 - lp) * 0.6;
    ring[i] = lp;
  }
  let i0 = 0;
  for (let i = 0; i < len; i++) {
    const i1 = (i0 + 1) % n;
    const v = ring[i0];
    d[i] = v;
    ring[i0] = (v + ring[i1]) * 0.4985;
    i0 = i1;
  }
  plucks.set(key, b);
  return b;
}

/** 古筝的一根弦：拨弦再过一个琴身共鸣 */
function pluck(a: BaseAudioContext, at: number, f: number, gain: number, pan = 0) {
  const src = a.createBufferSource();
  src.buffer = pluckBuffer(a, f);
  const body = a.createBiquadFilter();
  body.type = 'peaking';
  body.frequency.value = 420;
  body.Q.value = 1.1;
  body.gain.value = 5;
  const air = a.createBiquadFilter();
  air.type = 'lowpass';
  air.frequency.value = Math.min(10000, f * 9);
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(body).connect(air).connect(g);
  route(a, g, 0.32, pan);
  src.start(at);
}

/** 五声音阶（宫商角徵羽），从 D 起，step 每 5 级升一个八度 */
const PENTA = [0, 2, 4, 7, 9];
function penta(step: number, base = 293.66) {
  const o = Math.floor(step / 5);
  return base * 2 ** ((PENTA[step - o * 5] + 12 * o) / 12);
}

// ---------------- 乐器 ----------------

/** 大锣：一堆不成谐波的泛音，一敲下去音高往下沉，余音很长 */
function bigGong(a: BaseAudioContext, at: number, f0: number, gain: number) {
  const parts = [1, 1.47, 1.98, 2.44, 2.93, 3.48, 4.07, 4.71, 5.38, 6.12];
  parts.forEach((r, i) => {
    const amp = (gain * 0.3) / (1 + i * 0.5);
    const len = 4.6 * (1 - i * 0.07);
    const pan = ((i % 3) - 1) * 0.2;
    tone(a, at, len, { f: f0 * r * 1.02, f2: f0 * r * 0.985, glide: 0.8, gain: amp, attack: 0.008 + i * 0.004, send: 0.55, pan });
    // 两个靠得很近的音一起响，余音里会嗡嗡地起伏
    tone(a, at, len * 0.75, {
      f: f0 * r * 1.02 + 1.3, f2: f0 * r * 0.985 + 1.3, glide: 0.8, gain: amp * 0.4, attack: 0.03, send: 0.55, pan: -pan,
    });
  });
  noise(a, at, 0.35, { f: 260, q: 0.8, gain: gain * 0.9, send: 0.3 });
  noise(a, at + 0.04, 3, { f: 3000, type: 'highpass', gain: gain * 0.08, attack: 0.6, send: 0.7 });
}

/** 小锣：京剧里"台"的那一声，音高往上挑 */
function smallGong(a: BaseAudioContext, at: number, f0: number, gain: number) {
  [1, 1.58, 2.21, 2.93].forEach((r, i) => tone(a, at, 1.4 - i * 0.22, {
    f: f0 * r * 0.92, f2: f0 * r * 1.04, glide: 0.24, gain: gain / (1 + i), attack: 0.003, send: 0.4,
  }));
  noise(a, at, 0.05, { f: 2600, q: 1.4, gain: gain * 0.6 });
}

/** 钹：几个不成比例的方波混出金属声，再加一大片高频噪声 */
function cymbal(a: BaseAudioContext, at: number, gain: number, len = 1.8) {
  const mix = a.createGain();
  mix.gain.value = 0.16;
  for (const f of [263, 400, 421, 474, 587, 845]) {
    const o = a.createOscillator();
    o.type = 'square';
    o.frequency.value = f * 1.7;
    o.connect(mix);
    o.start(at);
    o.stop(at + len + 0.1);
  }
  const hp = a.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 4500;
  const g = a.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.002);
  g.gain.setTargetAtTime(0, at + 0.002, len / 5);
  mix.connect(hp).connect(g);
  route(a, g, 0.45);
  noise(a, at, len, { f: 5500, type: 'highpass', gain: gain * 0.8, send: 0.5 });
  noise(a, at, 0.07, { f: 1600, q: 0.9, gain: gain * 0.9 });
}

/** 鼓：皮一敲音高往下掉，加上鼓槌的一下 */
function drum(a: BaseAudioContext, at: number, gain: number, f0 = 58, len = 0.75) {
  tone(a, at, len, { f: f0 * 2.3, f2: f0, glide: 0.07, gain, attack: 0.002, send: 0.22 });
  tone(a, at, len * 0.35, { f: f0 * 3.4, f2: f0 * 1.6, glide: 0.05, type: 'triangle', gain: gain * 0.22, attack: 0.002, send: 0.15 });
  noise(a, at, 0.05, { f: 1400, type: 'lowpass', gain: gain * 0.8, send: 0.1 });
}

/** 木鱼、梆子：短促的"笃" */
function woodblock(a: BaseAudioContext, at: number, f: number, gain: number) {
  tone(a, at, 0.12, { f, gain, attack: 0.001, send: 0.15 });
  tone(a, at, 0.04, { f: f * 2.71, gain: gain * 0.25, attack: 0.001 });
  noise(a, at, 0.018, { f: f * 1.6, q: 2.5, gain: gain * 0.7 });
}

/** 钟、磬：清亮的金属泛音 */
function bell(a: BaseAudioContext, at: number, f: number, gain: number, len = 2.6) {
  ([[1, 1], [2, 0.3], [2.76, 0.45], [5.4, 0.22], [8.93, 0.1]] as const).forEach(([r, k], i) =>
    tone(a, at, len * (1 - i * 0.17), { f: f * r, gain: gain * k, attack: 0.002, send: 0.5 }));
}

/** 一挂鞭炮：随机间隔的爆响，偶尔一声大的 */
function crackers(a: BaseAudioContext, at: number, dur: number, rate: number, gain: number) {
  let t = at;
  while (t < at + dur) {
    const big = Math.random() < 0.12;
    const pan = Math.random() * 1.6 - 0.8;
    noise(a, t, big ? 0.07 : 0.025 + Math.random() * 0.02, {
      f: 900 + Math.random() * 2600, q: 0.6, gain: gain * (big ? 1.3 : 0.45 + Math.random() * 0.5), send: 0.4, pan,
    });
    if (big) tone(a, t, 0.1, { f: 150, f2: 55, glide: 0.07, gain: gain * 0.6, send: 0.25, pan });
    t += -Math.log(1 - Math.random()) / rate;
  }
}

/** 闷雷：先一声炸裂，再滚很久的低频 */
function thunder(a: BaseAudioContext, at: number, gain: number) {
  noise(a, at, 0.12, { f: 2500, type: 'highpass', gain: gain * 0.6, send: 0.5 });
  noise(a, at + 0.05, 2.8, { f: 140, type: 'lowpass', q: 0.7, gain: gain * 1.6, attack: 0.15, send: 0.6 });
  noise(a, at + 0.4, 2.2, { f: 90, type: 'lowpass', q: 0.7, gain: gain * 1.2, attack: 0.3, send: 0.6 });
}

// ---------------- 对外 ----------------

/** 在 delay 秒后响；静音或还没解锁时什么都不做 */
function later(delay: number, f: (a: BaseAudioContext, t: number) => void) {
  if (muted || !ctx) return;
  f(ctx, ctx.currentTime + Math.max(0, delay));
}

/** 胡牌、冲关这些演出用的乐器，第一个参数都是延后几秒 */
export const snd = {
  gong: (d = 0, low = false, g = 0.5) => later(d, (a, t) => bigGong(a, t, low ? 66 : 92, g)),
  smallGong: (d = 0, g = 0.3) => later(d, (a, t) => smallGong(a, t, 540, g)),
  cymbal: (d = 0, g = 0.3, len = 1.8) => later(d, (a, t) => cymbal(a, t, g, len)),
  drum: (d = 0, g = 0.7, f0 = 58) => later(d, (a, t) => drum(a, t, g, f0)),
  /** 鼓点越来越密、越来越重 */
  roll: (d = 0, n = 8, dur = 0.8) => later(d, (a, t) => {
    for (let i = 0; i < n; i++) {
      const k = i / n;
      drum(a, t + dur * (1 - (1 - k) ** 1.7), 0.22 + 0.4 * k, 72);
    }
  }),
  wood: (d = 0, f = 1150, g = 0.3) => later(d, (a, t) => woodblock(a, t, f, g)),
  /** 古筝刮奏：五声音阶一串，dir 1 往上、-1 往下 */
  gliss: (d = 0, n = 10, from = 0, dir = 1, dt = 0.055, g = 0.22) => later(d, (a, t) => {
    for (let i = 0; i < n; i++) pluck(a, t + i * dt, penta(from + dir * i), g * (0.75 + (0.25 * i) / n), -0.5 + i / n);
  }),
  pluck: (d = 0, step = 5, g = 0.25) => later(d, (a, t) => pluck(a, t, penta(step), g)),
  bell: (d = 0, step = 10, g = 0.16) => later(d, (a, t) => bell(a, t, penta(step), g)),
  crackers: (d = 0, dur = 3, rate = 26) => later(d, (a, t) => crackers(a, t, dur, rate, 0.4)),
  thunder: (d = 0) => later(d, (a, t) => thunder(a, t, 0.5)),
  /** 东西飞过去的风声 */
  whoosh: (d = 0, g = 0.35, dur = 0.4) => later(d, (a, t) =>
    noise(a, t, dur, { f: 380, f2: 3600, q: 1.2, gain: g, attack: dur * 0.6, send: 0.25 })),
  /** 盖印章：一声闷响 */
  stamp: (d = 0, g = 0.6) => later(d, (a, t) => {
    drum(a, t, g, 70, 0.3);
    noise(a, t, 0.09, { f: 520, type: 'lowpass', gain: g, send: 0.2 });
    woodblock(a, t, 420, g * 0.4);
  }),
  /** 铜钱碰在一起 */
  coin: (d = 0, g = 0.12) => later(d, (a, t) => {
    const f = 2500 + Math.random() * 700;
    [1, 1.34, 1.83, 2.4].forEach((r, i) => tone(a, t, 0.4 - i * 0.07, { f: f * r, gain: g / (1 + i), attack: 0.001, send: 0.2 }));
  }),
  /** 烟花炸开：一声闷响，过一会儿噼里啪啦 */
  boom: (d = 0, g = 0.4) => later(d, (a, t) => {
    tone(a, t, 0.7, { f: 95, f2: 36, glide: 0.3, gain: g, attack: 0.003, send: 0.55 });
    noise(a, t, 0.5, { f: 320, type: 'lowpass', gain: g * 1.1, send: 0.55 });
    crackers(a, t + 0.55, 0.7, 34, 0.1);
  }),
  /** 水滴：音高往上一挑 */
  drop: (d = 0, g = 0.3) => later(d, (a, t) => tone(a, t, 0.22, { f: 620, f2: 1500, glide: 0.06, gain: g, attack: 0.002, send: 0.45 })),
};

export type Sfx = 'tile' | 'draw' | 'call' | 'hu' | 'flip' | 'dice' | 'bo' | 'clack' | 'rise';

export function sfx(name: Sfx) {
  later(0, (a, t) => {
    switch (name) {
      case 'tile': {
        // 牌拍在桌上：两处硬塑料的共鸣，加桌面的一下闷响，再轻轻弹一下
        const r = 0.9 + Math.random() * 0.2;
        noise(a, t, 0.045, { f: 3100 * r, q: 5, gain: 1.1, send: 0.06 });
        noise(a, t, 0.03, { f: 5200 * r, q: 7, gain: 0.45 });
        tone(a, t, 0.07, { f: 190 * r, f2: 120, gain: 0.3 });
        noise(a, t + 0.018 + Math.random() * 0.01, 0.02, { f: 3600 * r, q: 6, gain: 0.3 });
        break;
      }
      case 'draw':
        noise(a, t, 0.03, { f: 3500, type: 'highpass', gain: 0.25 });
        break;
      case 'call':
        // 吃碰：轻轻一声木鱼
        woodblock(a, t, 1250, 0.2);
        noise(a, t, 0.03, { f: 3000, q: 1, gain: 0.35 });
        break;
      case 'bo':
        [12, 14, 17].forEach((s, i) => bell(a, t + i * 0.07, penta(s), 0.12, 1.6));
        smallGong(a, t, 560, 0.18);
        break;
      case 'hu':
        for (let i = 0; i < 8; i++) pluck(a, t + i * 0.05, penta(5 + i), 0.2);
        smallGong(a, t, 540, 0.25);
        break;
      case 'flip':
        noise(a, t, 0.04, { f: 1800, q: 1, gain: 0.6, send: 0.1 });
        break;
      case 'dice':
        for (let i = 0; i < 6; i++) noise(a, t + i * 0.07 + Math.random() * 0.03, 0.03, { f: 2800, gain: 0.5 });
        break;
      case 'clack':
        noise(a, t, 0.03, { f: 3000 + Math.random() * 800, q: 1, gain: 0.45 });
        tone(a, t, 0.05, { f: 380 + Math.random() * 120, gain: 0.07 });
        break;
      case 'rise':
        noise(a, t, 0.9, { f: 320, type: 'lowpass', gain: 0.5 });
        tone(a, t, 0.8, { f: 70, gain: 0.12 });
        for (let i = 0; i < 10; i++) noise(a, t + 0.15 + i * 0.06 + Math.random() * 0.03, 0.025, { f: 2600, gain: 0.18 });
        break;
    }
  });
}

/** 离线把一段声音渲染出来（调音量、看波形用） */
export async function renderOffline(sec: number, f: (s: typeof snd, play: typeof sfx) => void): Promise<AudioBuffer> {
  const off = new OfflineAudioContext(2, Math.ceil(44100 * sec), 44100);
  const keep = { ctx, bus, muted };
  ctx = off as unknown as AudioContext;
  bus = null;
  muted = false;
  try {
    f(snd, sfx);
  } finally {
    ctx = keep.ctx;
    bus = keep.bus;
    muted = keep.muted;
  }
  return off.startRendering();
}
