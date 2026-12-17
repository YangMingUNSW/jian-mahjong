import type { Tier } from './huStyle';
import { HU_HIT_MS } from './motion';
import { readLocal, writeLocal } from '../storage';

let ctx: AudioContext | null = null;
let muted = readLocal('jian-mahjong-muted') === '1';

const savedVolume = Number(readLocal('jian-mahjong-volume'));
let volume = savedVolume >= 1 && savedVolume <= 100 ? Math.round(savedVolume) : 80;

export const isMuted = () => muted;
export const getVolume = () => muted ? 0 : volume;

// 总输出也要一起关掉，已经排好的延时音效才能立刻静下来。
function updateVolume() {
  if (ctx && bus) bus.output.gain.setTargetAtTime(getVolume() / 100, ctx.currentTime, 0.008);
}

export function setMuted(m: boolean) {
  muted = m;
  updateVolume();
  if (m && bus) {
    // 重新开声时走新总线，旧总线上的延时牌声不会跟着恢复。
    const previous = bus.output;
    bus = null;
    setTimeout(() => previous.disconnect(), 80);
  }
  writeLocal('jian-mahjong-muted', m ? '1' : '0');
}

/** 拖到零和点静音一样，重新打开时恢复上次的非零音量。 */
export function setVolume(percent: number) {
  if (!Number.isFinite(percent)) return;
  const v = Math.round(Math.min(100, Math.max(0, percent)));
  if (v > 0) {
    volume = v;
    writeLocal('jian-mahjong-volume', String(volume));
  }
  if (muted !== (v === 0)) setMuted(!v);
  else updateVolume();
}

/** 浏览器要求在用户点击后才能出声，开局时调一次 */
export function unlockAudio() {
  if (!ctx) ctx = new AudioContext();
  void loadSamples(ctx);
  if (ctx.state === 'suspended') void ctx.resume();
}


const effectKey = 'jian-mahjong-effects';
const savedEffects = Number(readLocal(effectKey) ?? 65);
let effects = [0, 35, 65, 100].includes(savedEffects) ? savedEffects : 65;
export const getEffects = () => effects;

export function cycleEffects() {
  effects = effects === 100 ? 0 : effects === 0 ? 35 : effects === 35 ? 65 : 100;
  writeLocal(effectKey, String(effects));
  if (ctx && bus) {
    bus.music.gain.setTargetAtTime(effects / 100, ctx.currentTime, 0.012);
  }
}

// 实录切片、授权和作者见 CREDITS.md。每格 400ms，留白隔离相邻切片。
const CLIPS = {
  face:0, edge:1, body:2, snap:3, slide:5, brush:6, pair:7,
  group:8, shuffle:9, dice:10, bounce:11, roll:12, settle:13,
} as const;
type Clip = keyof typeof CLIPS;
let samples: AudioBuffer | undefined;
let huSample: AudioBuffer | undefined;
let loading: Promise<void> | undefined;
function loadSamples(a: BaseAudioContext) {
  async function decode(name: string) {
    const r = await fetch(import.meta.env.BASE_URL + 'audio/' + name);
    if (!r.ok) throw Error('音效加载失败');
    return a.decodeAudioData(await r.arrayBuffer());
  }
  return loading ??= Promise.all([
    decode('table-v5.wav').then(buffer => { samples = buffer; }),
    decode('hu.wav').then(buffer => { huSample = buffer; }),
  ]).then(() => {}).catch(() => { loading = undefined; });
}

interface Bus {
  music: GainNode;
  output: GainNode;
  dry: GainNode;
  table: GainNode;
  next: Map<string,number>;
  cursor: Map<string,number>;
  draw?: { gain: GainNode; end: number };
  tileAt?: number;
  quietUntil?: number;
}
let bus: Bus | null = null;

function getBus(a: BaseAudioContext): Bus {
  if (bus) return bus;
  const dry = a.createGain();
  const music = a.createGain();
  music.gain.value = effects / 100;
  music.connect(dry);
  const table = a.createGain();
  table.connect(dry);
  const limiter = a.createDynamicsCompressor();
  limiter.threshold.value = -9;
  limiter.knee.value = 6;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.085;
  const output = a.createGain();
  output.gain.value = getVolume() / 100;
  const guard = a.createWaveShaper();
  guard.curve = Float32Array.from({length:2049}, (_,i) => {
    const x = i/1024 - 1;
    return Math.abs(x) < 0.6 ? x : Math.sign(x) * (0.6 + 0.28 * Math.tanh((Math.abs(x)-0.6)/0.28));
  });
  dry.connect(limiter).connect(guard).connect(output).connect(a.destination);
  return bus = {music, dry, table, output, next:new Map(), cursor:new Map()};
}

// 按同类动作限频，防止低帧率时一帧补放整排牌声。只轮换实录，不变调。
function cue(name: string, gap: number, pan: number, strength: number, effect: boolean,
  play: (hit: (clip: Clip | Clip[], delay: number, level: number, trim?: number) => void) => void) {
  if (!ctx || muted || !samples || (effect && !effects)) return;
  const a = ctx;
  const b = getBus(a);
  const now = a.currentTime;
  if ((b.next.get(name) ?? 0) > now) return;
  if (!effect && now < (b.quietUntil ?? 0)) return;
  // 落桌始终跟画面走，摸牌让出起音。
  const tileAt = b.tileAt ?? -Infinity;
  const wait = name === 'draw' ? Math.max(0, tileAt + 0.145 - now) : 0;
  if (name === 'tile') {
    b.tileAt = now;
    if (b.draw && now < b.draw.end) {
      b.draw.gain.gain.cancelScheduledValues(now);
      b.draw.gain.gain.setTargetAtTime(0, now, 0.005);
      b.draw = undefined;
    }
  }
  b.next.set(name,now+gap);
  const index = b.cursor.get(name) ?? 0;
  b.cursor.set(name,index+1);
  play((clip,delay,level,trim = 0) => {
    const source = a.createBufferSource();
    source.buffer = samples!;
    const gain = a.createGain();
    gain.gain.value = level * Math.min(1.15,Math.max(0,strength));
    const pos = a.createStereoPanner();
    pos.pan.value = pan * 0.75;
    source.connect(gain).connect(pos).connect(effect ? b.music : b.table);
    const take = Array.isArray(clip) ? clip[index % clip.length] : clip;
    const at = now + wait + delay;
    if (name === 'draw') {
      // 从手指擦过牌面的实录中段淡入，省掉第二声硬碰。
      const peak = gain.gain.value;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(peak, at + 0.009);
      b.draw = { gain, end: at + 0.395 - trim };
    }
    source.start(at,CLIPS[take]*0.4 + trim,0.395 - trim);
  });
}

export const snd = {
  // 分数停稳时一记短促的收拢声，独立于胡牌与每一枚印章。
  score: () => cue('score', 0.8, 0, 1, true, hit => {
    hit('settle', 0, 0.32);
  }),
  stamp: (delay=0, level=0.42) => cue('stamp',0.22,0,1,true, hit => {
    hit('face',delay,level*0.68);
    hit('body',delay+0.009,level*0.38);
  }),
};

export function winSound(tier: Tier) {
  if (!ctx || !huSample || muted || !effects) return;
  const a = ctx;
  const b = getBus(a);
  const now = a.currentTime;
  if ((b.next.get('win') ?? 0) > now) return;
  const at = now + HU_HIT_MS / 1000;
  b.next.set('win', at + huSample.duration);
  // 胡牌前短暂留白，摊牌的连击在尾音结束后再放行。
  const level = b.table.gain;
  b.quietUntil = at + huSample.duration + 0.4;
  level.cancelScheduledValues(now);
  level.setValueAtTime(1, now);
  level.linearRampToValueAtTime(0, now + 0.05);
  level.setValueAtTime(0, b.quietUntil);
  level.linearRampToValueAtTime(1, b.quietUntil + 0.08);
  const source = a.createBufferSource();
  source.buffer = huSample;
  const gain = a.createGain();
  gain.gain.value = tier >= 3 ? 0.52 : 0.45;
  source.connect(gain).connect(b.music);
  source.start(at);
}

export function gangSound(kind: 'ming' | 'an' | 'jing') {
  cue('gang',0.24,0,1,false,hit => {
    hit('pair',0,0.25);
    hit('face',0.093,0.26);
    hit(kind === 'an' ? 'body' : 'edge',0.255,0.43);
    if (kind === 'jing') hit('snap',0.335,0.17);
  });
}

export type Sfx = 'tile' | 'select' | 'draw' | 'deal' | 'chi' | 'peng' | 'flip' | 'dice' | 'bo' | 'clack' | 'rise';

export function sfx(name: Sfx, pan = 0, strength = 1) {
  if (name === 'select') return;
  const gap = name === 'dice' ? 0.16 : name === 'clack' ? 0.105
    : name === 'tile' || name === 'draw' ? 0.115
    : name === 'chi' || name === 'peng' ? 0.24 : 0.065;
  cue(name,gap,pan,strength,name === 'bo' || name === 'rise',hit => {
    switch (name) {
      case 'tile':
        hit(['face','face','pair','face'],0,0.39);
        hit(['edge','body','body','snap'],0.006,0.125);
        break;
      case 'draw':
        hit(['brush','slide'],0,0.135,0.085);
        break;
      case 'deal': hit(['pair','snap','face'],0,0.18); break;
      case 'chi':
        hit('slide',0,0.215);
        hit('face',0.224,0.24);
        break;
      case 'peng':
        hit('face',0,0.32);
        hit('body',0.13,0.42);
        break;
      case 'bo': hit('pair',0.122,0.26); break;
      case 'flip': hit('snap',0,0.26); break;
      case 'dice': hit(['dice','bounce','roll'],0,0.27); break;
      case 'clack': hit(['face','snap','pair'],0,0.19); break;
      case 'rise': hit('shuffle',0,0.28); break;
    }
  });
}

/** 离线把一段声音渲染出来（调音量、看波形用） */
export async function renderOffline(sec: number, f: (s: typeof snd, play: typeof sfx) => void): Promise<AudioBuffer> {
  const off = new OfflineAudioContext(2, Math.ceil(44100 * sec), 44100);
  await loadSamples(off);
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
