import { emptyCounts, countKinds, Kind, isSuitKind } from './tiles';

// 这里的函数都只看牌种计数：
//   c    —— 不当万能用的牌，按牌种计数（长度 34）
//   wild —— 当万能用的精有几张
//   slots —— 暗手还要凑几副面子（4 − 副露数）

const total = (c: number[]) => c.reduce((a, b) => a + b, 0);

// ---------------- 标准型（4 副 + 将）----------------
// 面子不会跨组（万、条、筒、风、箭），所以每组单独算一张表 T[b*2+p]：
// 最多用 b 副面子、p 个将时，这一组最多能"留下"几张真牌。
// 面子可以只留 1–3 张、将可以只留 1–2 张，缺的部分以后靠精或摸牌补上。

const GROUPS: [number, number, 0 | 1 | 2][] = [
  [0, 9, 0], [9, 18, 0], [18, 27, 0], // 万 条 筒
  [27, 31, 1], // 风：任意三张不同的风牌成顺子
  [31, 34, 2], // 箭：中发白成顺子
];
const ZERO: readonly number[] = new Array(10).fill(0);
const cache = new Map<string, number[]>();

function table(c: number[], type: 0 | 1 | 2): readonly number[] {
  let i = 0;
  while (i < c.length && c[i] === 0) i++;
  if (i === c.length) return ZERO;
  const key = type + c.join('');
  const hit = cache.get(key);
  if (hit) return hit;

  const res = ZERO.slice();
  const merge = (db: number, dp: number, add: number) => {
    const sub = table(c, type);
    for (let b = db; b <= 4; b++) {
      for (let p = dp; p <= 1; p++) {
        const v = sub[(b - db) * 2 + (p - dp)] + add;
        if (v > res[b * 2 + p]) res[b * 2 + p] = v;
      }
    }
  };

  // 第 i 种是这组里最小的牌，它要么不要，要么做将、刻子或顺子的一部分
  c[i]--;
  merge(0, 0, 0); // 不要
  merge(0, 1, 1); // 单张当将
  merge(1, 0, 1); // 单张当面子
  c[i]++;
  if (c[i] >= 2) { c[i] -= 2; merge(0, 1, 2); merge(1, 0, 2); c[i] += 2; }
  if (c[i] >= 3) { c[i] -= 3; merge(1, 0, 3); c[i] += 3; }
  if (type === 0) {
    const a = i + 1 < 9 && c[i + 1] > 0;
    const b = i + 2 < 9 && c[i + 2] > 0;
    if (a) {
      c[i]--; c[i + 1]--;
      merge(1, 0, 2);
      if (b) { c[i + 2]--; merge(1, 0, 3); c[i + 2]++; }
      c[i]++; c[i + 1]++;
    }
    if (b) { c[i]--; c[i + 2]--; merge(1, 0, 2); c[i]++; c[i + 2]++; }
  } else {
    const others: number[] = [];
    for (let j = i + 1; j < c.length; j++) if (c[j] > 0) others.push(j);
    c[i]--;
    for (let x = 0; x < others.length; x++) {
      c[others[x]]--;
      merge(1, 0, 2);
      for (let y = x + 1; y < others.length; y++) {
        c[others[y]]--; merge(1, 0, 3); c[others[y]]++;
      }
      c[others[x]]++;
    }
    c[i]++;
  }

  if (cache.size > 200_000) cache.clear();
  cache.set(key, res);
  return res;
}

function combine(c: number[]): number[] {
  let dp = ZERO.slice();
  for (const [s, e, type] of GROUPS) {
    const t = table(c.slice(s, e), type);
    if (t === ZERO) continue;
    const nd = ZERO.slice();
    for (let b = 0; b <= 4; b++) {
      for (let p = 0; p <= 1; p++) {
        let best = 0;
        for (let b1 = 0; b1 <= b; b1++) {
          for (let p1 = 0; p1 <= p; p1++) {
            const v = dp[(b - b1) * 2 + (p - p1)] + t[b1 * 2 + p1];
            if (v > best) best = v;
          }
        }
        nd[b * 2 + p] = best;
      }
    }
    dp = nd;
  }
  return dp;
}

/** 标准型骨架最多能留几张真牌 */
export function stdKeep(c: number[], slots: number, pair: boolean): number {
  return combine(c)[slots * 2 + (pair ? 1 : 0)];
}

/** 标准型胡牌：所有真牌都用上，精刚好补齐 */
export function isStdWin(c: number[], wild: number, slots: number): boolean {
  const n = total(c);
  return n + wild === slots * 3 + 2 && stdKeep(c, slots, true) === n;
}

/** 只有面子、没有将（精钓判定用） */
export function isMeldsOnly(c: number[], wild: number, slots: number): boolean {
  const n = total(c);
  return n + wild === slots * 3 && stdKeep(c, slots, false) === n;
}

// ---------------- 大七对（碰碰胡）----------------

export function isPengPengWin(c: number[], wild: number, slots: number): boolean {
  if (total(c) + wild !== slots * 3 + 2) return false;
  const kinds: Kind[] = [];
  for (let k = 0; k < 34; k++) if (c[k] > 0) kinds.push(k);
  for (const pk of [-1, ...kinds]) {
    let need = pk === -1 ? 2 : 0;
    let trips = 0;
    let ok = true;
    for (const k of kinds) {
      let n = c[k];
      if (k === pk) {
        if (n >= 2) n -= 2;
        else { need += 2 - n; n = 0; }
      }
      if (n === 0) continue;
      if (n > 3) { ok = false; break; }
      need += 3 - n;
      trips++;
    }
    if (!ok || trips > slots) continue;
    need += 3 * (slots - trips);
    if (need === wild) return true;
  }
  return false;
}

// ---------------- 小七对 ----------------

export function isSevenPairs(c: number[], wild: number): boolean {
  if (total(c) + wild !== 14) return false;
  let singles = 0;
  for (let k = 0; k < 34; k++) singles += c[k] & 1;
  return singles <= wild;
}

// ---------------- 十三烂 ----------------
// 一门花色的牌用 9 位掩码表示；合法 = 两两至少差 3

const popcount = (m: number) => {
  let n = 0;
  while (m) { n += m & 1; m >>= 1; }
  return n;
};
const VALID = new Uint8Array(512);
const BEST_SUB = new Uint8Array(512); // 子集里最大的合法组合
const BEST_SUPER = new Uint8Array(512); // 合法组合最多能扩到几张
for (let m = 0; m < 512; m++) {
  let ok = true;
  let last = -10;
  for (let r = 0; r < 9; r++) {
    if (m & (1 << r)) {
      if (r - last < 3) { ok = false; break; }
      last = r;
    }
  }
  VALID[m] = ok ? 1 : 0;
}
for (let m = 0; m < 512; m++) {
  let bestSub = 0;
  let bestSuper = 0;
  for (let s = 0; s < 512; s++) {
    if (!VALID[s]) continue;
    const n = popcount(s);
    if ((s & m) === s && n > bestSub) bestSub = n;
    if ((s & m) === m && n > bestSuper) bestSuper = n;
  }
  BEST_SUB[m] = bestSub;
  BEST_SUPER[m] = bestSuper;
}

function suitMask(c: number[], s: number): number {
  let m = 0;
  for (let r = 0; r < 9; r++) if (c[s * 9 + r] > 0) m |= 1 << r;
  return m;
}

/** 0 不成，1 十三烂，2 七星十三烂（7 张字牌必须在 c 里，精不能代替） */
export function thirteenLan(c: number[], wild: number): 0 | 1 | 2 {
  if (total(c) + wild !== 14) return 0;
  for (let k = 0; k < 34; k++) if (c[k] > 1) return 0;
  let room = 0;
  for (let s = 0; s < 3; s++) {
    const m = suitMask(c, s);
    if (!VALID[m]) return 0;
    room += BEST_SUPER[m] - popcount(m);
  }
  let honors = 0;
  for (let k = 27; k < 34; k++) honors += c[k];
  room += 7 - honors;
  if (room < wild) return 0;
  return honors === 7 ? 2 : 1;
}

// ---------------- 向听数（电脑对手用）----------------

/**
 * 13 张时还差几张听牌：0 = 听牌；14 张时 −1 = 已经胡了。
 * special：没有副露时也考虑小七对和十三烂。
 */
export function shanten(c: number[], wild: number, slots: number, special: boolean): number {
  let best = slots * 3 + 2 - stdKeep(c, slots, true) - wild - 1;
  if (special && slots === 4) {
    let twos = 0;
    let ones = 0;
    for (let k = 0; k < 34; k++) { twos += c[k] >> 1; ones += c[k] & 1; }
    const pairs = Math.min(twos, 7);
    const keep7 = pairs * 2 + Math.min(ones, 7 - pairs);
    best = Math.min(best, 14 - keep7 - wild - 1);
    let keep13 = 0;
    for (let s = 0; s < 3; s++) keep13 += BEST_SUB[suitMask(c, s)];
    for (let k = 27; k < 34; k++) if (c[k] > 0) keep13++;
    best = Math.min(best, 14 - keep13 - wild - 1);
  }
  return best;
}

// ---------------- 精钓 ----------------

/** 13 张暗手是否单钓一张精：拿掉一张精，其余已经成型（面子或六对） */
export function isJingDiaoReady(c: number[], wild: number, slots: number): boolean {
  if (wild < 1) return false;
  if (isMeldsOnly(c, wild - 1, slots)) return true;
  if (slots === 4 && total(c) + wild - 1 === 12) {
    let singles = 0;
    for (let k = 0; k < 34; k++) singles += c[k] & 1;
    return singles <= wild - 1;
  }
  return false;
}

// ---------------- 胡牌牌型 ----------------

export type Shape = 'pinghu' | 'xiaoqidui' | 'daqidui' | 'shisanlan' | 'qixing';

export const SHAPE_BASE: Record<Shape, number> = {
  pinghu: 1, xiaoqidui: 2, shisanlan: 2, daqidui: 4, qixing: 4,
};

export const SHAPE_NAME: Record<Shape, string> = {
  pinghu: '平胡', xiaoqidui: '小七对', daqidui: '大七对', shisanlan: '十三烂', qixing: '七星十三烂',
};

function shapesOf(c: number[], wild: number, slots: number, allPeng: boolean, open: boolean): Set<Shape> {
  const out = new Set<Shape>();
  if (isStdWin(c, wild, slots)) out.add('pinghu');
  if (allPeng && isPengPengWin(c, wild, slots)) out.add('daqidui');
  if (!open) {
    if (isSevenPairs(c, wild)) out.add('xiaoqidui');
    const l = thirteenLan(c, wild);
    if (l === 2) out.add('qixing');
    if (l >= 1) out.add('shisanlan');
  }
  return out;
}

export interface WinOption {
  shape: Shape;
  /** 德国：不用精当万能也能胡成这个牌型 */
  deguo: boolean;
}

/**
 * 一手 14 张（含副露外的暗手）能胡成哪些牌型。
 * kinds: 暗手每张牌的牌种；canWild: 这张能不能当万能（精，且不是别人打出来的那张）
 */
export function winOptions(
  kinds: Kind[], canWild: boolean[], slots: number, allPeng: boolean, open: boolean,
): WinOption[] {
  const base = emptyCounts();
  let wild = 0;
  kinds.forEach((k, i) => (canWild[i] ? wild++ : base[k]++));
  const wildShapes = shapesOf(base, wild, slots, allPeng, open);

  // 七星十三烂的字牌不能用精代替，但精本身是字牌时可以当它自己
  if (!open && wild > 0 && !wildShapes.has('qixing')) {
    const distinct = [...new Set(kinds.filter((_, i) => canWild[i]))];
    for (let mask = 1; mask < 1 << distinct.length; mask++) {
      const c = base.slice();
      let w = wild;
      distinct.forEach((k, j) => {
        if (mask & (1 << j)) { c[k]++; w--; }
      });
      if (thirteenLan(c, w) === 2) { wildShapes.add('qixing'); break; }
    }
  }

  const natural = shapesOf(countKinds(kinds), 0, slots, allPeng, open);
  for (const s of natural) wildShapes.add(s);
  return [...wildShapes].map(shape => ({ shape, deguo: natural.has(shape) }));
}

// ---------------- 吃 ----------------

/** 吃上家打的牌 k 时，手里可以拿出来的两张（按牌种） */
export function chiOptions(hand: Kind[], k: Kind): [Kind, Kind][] {
  const has = new Set(hand);
  const out: [Kind, Kind][] = [];
  if (isSuitKind(k)) {
    const r = k % 9;
    if (r >= 2 && has.has(k - 2) && has.has(k - 1)) out.push([k - 2, k - 1]);
    if (r >= 1 && r <= 7 && has.has(k - 1) && has.has(k + 1)) out.push([k - 1, k + 1]);
    if (r <= 6 && has.has(k + 1) && has.has(k + 2)) out.push([k + 1, k + 2]);
  } else {
    const group = k <= 30 ? [27, 28, 29, 30] : [31, 32, 33];
    const others = group.filter(x => x !== k && has.has(x));
    for (let i = 0; i < others.length; i++) {
      for (let j = i + 1; j < others.length; j++) out.push([others[i], others[j]]);
    }
  }
  return out;
}
