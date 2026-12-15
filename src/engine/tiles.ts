/** 牌种 0–33：0–8 万，9–17 条，18–26 筒，27–30 东南西北，31–33 中发白 */
export type Kind = number;
/** 实体牌 0–135，牌种 = id >> 2，所以按 id 排序就是按牌种排序 */
export type TileId = number;

export const KINDS = 34;

export const kindOf = (id: TileId): Kind => id >> 2;
export const isSuitKind = (k: Kind) => k < 27;
export const suitOf = (k: Kind) => Math.floor(k / 9);
export const rankOf = (k: Kind) => (k % 9) + 1;
export const isHonorKind = (k: Kind) => k >= 27;

/** "下一张"：数牌 9→1，东→南→西→北→东，中→发→白→中 */
export function nextKind(k: Kind): Kind {
  if (k < 27) return k % 9 === 8 ? k - 8 : k + 1;
  if (k <= 30) return k === 30 ? 27 : k + 1;
  return k === 33 ? 31 : k + 1;
}

const SUIT_NAMES = ['万', '条', '筒'];
const HONOR_NAMES = ['东', '南', '西', '北', '中', '发', '白'];

export function kindName(k: Kind): string {
  return k < 27 ? `${rankOf(k)}${SUIT_NAMES[suitOf(k)]}` : HONOR_NAMES[k - 27];
}

export function emptyCounts(): number[] {
  return new Array(KINDS).fill(0);
}

export function countKinds(kinds: Iterable<Kind>): number[] {
  const c = emptyCounts();
  for (const k of kinds) c[k]++;
  return c;
}

/** 测试用写法：数字 + 花色字母，m 万、s 条、p 筒、z 字（1–7 = 东南西北中发白），如 "123m55z" */
export function parseKinds(s: string): Kind[] {
  const bases: Record<string, number> = { m: 0, s: 9, p: 18, z: 27 };
  const out: Kind[] = [];
  let digits: number[] = [];
  for (const ch of s.replace(/\s+/g, '')) {
    if (ch >= '1' && ch <= '9') digits.push(Number(ch));
    else {
      const base = bases[ch];
      if (base === undefined) throw new Error(`未知花色 ${ch}`);
      for (const d of digits) out.push(base + d - 1);
      digits = [];
    }
  }
  if (digits.length) throw new Error('缺少花色字母');
  return out;
}
