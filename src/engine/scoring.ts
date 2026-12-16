// 算分，见 docs/scoring.md

/** 冲关：精分满 5 分按 n × (n − 3) 放大 */
export function chongGuan(n: number): number {
  return n >= 5 ? n * (n - 3) : n;
}

export interface JingSettlement {
  /** 每家原始精分（正精 2、副精 1） */
  raw: number[];
  /** 冲关、霸王之后的精分 */
  value: number[];
  /** 霸王座位，没有为 −1 */
  bawang: number;
  /** bao[i] = 包 i 家冲关的人，没有为 −1 */
  bao: number[];
  /** 每家输赢 */
  delta: number[];
}

export function settleJing(raw: number[], bao: number[] = [-1, -1, -1, -1]): JingSettlement {
  const value = raw.map(chongGuan);
  const holders = raw.flatMap((r, i) => (r > 0 ? [i] : []));
  const bawang = holders.length === 1 ? holders[0] : -1;
  if (bawang >= 0) value[bawang] *= 2;
  const delta = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    if (value[i] <= 0) continue;
    if (bao[i] >= 0) {
      delta[i] += 3 * value[i];
      delta[bao[i]] -= 3 * value[i];
    } else {
      for (let j = 0; j < 4; j++) {
        if (j === i) continue;
        delta[i] += value[i];
        delta[j] -= value[i];
      }
    }
  }
  return { raw, value, bawang, bao, delta };
}

/** 杠分：points[i] 是 i 家向其他每家收的分，输赢 = 3p − 别人之和 */
export function settleGang(points: number[]): number[] {
  const sum = points.reduce((a, b) => a + b, 0);
  return points.map(p => 4 * p - sum);
}

/** 杠精：其他三家每家付 10，庄家杠精或者付分的是庄家 ×2。kongers 里每个杠精记一次杠的人 */
export function settleJingGang(kongers: number[], dealer: number): number[] {
  const d = [0, 0, 0, 0];
  for (const s of kongers) {
    for (let j = 0; j < 4; j++) {
      if (j === s) continue;
      const a = s === dealer || j === dealer ? 20 : 10;
      d[s] += a;
      d[j] -= a;
    }
  }
  return d;
}

export interface HuFactors {
  winner: number;
  /** 放炮或被抢杠的人；自摸为 null */
  from: number | null;
  dealer: number;
  base: number;
  deguo: boolean;
  jingDiao: boolean;
  gangKai: boolean;
  qiangGang: boolean;
  tianHu: boolean;
  diHu: boolean;
  boZheng: number;
  boFu: number;
}

/** 每家付的胡牌分（胡家那格为 0） */
export function huPay(f: HuFactors, cap: number): number[] {
  const pay = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) {
    if (j === f.winner) continue;
    let a: number;
    if (f.tianHu || f.diHu) {
      a = f.jingDiao ? 40 : 20;
    } else {
      a = f.base;
      a *= f.from === null ? 2 : j === f.from ? 2 : 1;
      if (f.winner === f.dealer || j === f.dealer) a *= 2;
      if (f.deguo) a *= 2;
      if (f.jingDiao) a *= 2;
      if (f.gangKai) a *= 2;
      if (f.qiangGang) a *= 2;
      a *= 4 ** f.boZheng * 2 ** f.boFu;
      if (f.deguo) a += 5;
    }
    if (cap > 0) a = Math.min(a, cap);
    pay[j] = a;
  }
  return pay;
}

export function payDelta(pay: number[], winner: number): number[] {
  const d = pay.map(x => -x);
  d[winner] = pay.reduce((a, b) => a + b, 0);
  return d;
}

/** 结算面板上列的胡牌加成 */
export function huLabels(f: HuFactors): string[] {
  if (f.tianHu || f.diHu) {
    return [f.tianHu ? '天胡 20' : '地胡 20', ...(f.jingDiao ? ['精钓 ×2'] : [])];
  }
  const out: string[] = [];
  out.push(f.from === null ? '自摸 ×2' : f.qiangGang ? '抢杠（被抢的人 ×2）' : '点炮（放炮的人 ×2）');
  if (f.qiangGang) out.push('抢杠 ×2');
  if (f.winner === f.dealer) out.push('庄家胡 ×2');
  else out.push('庄家付 ×2');
  if (f.deguo) out.push('德国 ×2 +5');
  if (f.jingDiao) out.push('精钓 ×2');
  if (f.gangKai) out.push('杠开 ×2');
  if (f.boZheng) out.push(`博正精 ${f.boZheng} 张 ×${4 ** f.boZheng}`);
  if (f.boFu) out.push(`博副精 ${f.boFu} 张 ×${2 ** f.boFu}`);
  return out;
}
