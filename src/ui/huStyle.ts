import type { HuInfo } from '../engine/game';
import { SHAPE_NAME } from '../engine/hand';

// 胡牌和精分演出分档：牌型越难、名堂越多、赢得越多，特效越大；不同的名堂各有自己的一段特效。

export type Tier = 1 | 2 | 3 | 4;
export type Motif = 'tian' | 'di' | 'qixing' | 'daqidui' | 'shisanlan' | 'xiaoqidui' | 'deguo' | 'jingdiao' | 'gangkai' | 'qianggang';

export interface HuStyle {
  tier: Tier;
  /** 大字：天胡、地胡、牌型；平胡就拿第一个名堂（德国、精钓……），什么都没有就是平胡 */
  title: string;
  /** 大字后面一个个盖上去的印章 */
  seals: string[];
  motifs: Motif[];
  /** 三家一共付多少 */
  sum: number;
  /** 有人付到了封顶 */
  capped: boolean;
}

export function huStyle(h: HuInfo, cap: number): HuStyle {
  const sum = h.pay.reduce((a, b) => a + b, 0);
  const capped = cap > 0 && h.pay.some(x => x >= cap);
  const motifs: Motif[] = [];
  if (h.tianHu) motifs.push('tian');
  if (h.diHu) motifs.push('di');
  if (h.shape !== 'pinghu') motifs.push(h.shape);
  if (h.deguo) motifs.push('deguo');
  if (h.jingDiao) motifs.push('jingdiao');
  if (h.gangKai) motifs.push('gangkai');
  if (h.qiangGang) motifs.push('qianggang');

  let title: string;
  let seals: string[];
  if (h.tianHu || h.diHu) {
    // 天胡、地胡只看有没有精钓
    title = h.tianHu ? '天胡' : '地胡';
    seals = h.jingDiao ? ['精钓'] : [];
  } else {
    const names = [h.deguo && '德国', h.jingDiao && '精钓', h.gangKai && '杠开', h.qiangGang && '抢杠']
      .filter((x): x is string => !!x);
    title = h.shape !== 'pinghu' ? SHAPE_NAME[h.shape] : names.shift() ?? '平胡';
    seals = names;
  }

  const specials = [h.deguo, h.jingDiao, h.gangKai, h.qiangGang].filter(Boolean).length;
  const big = h.shape === 'daqidui' || h.shape === 'qixing';
  const mid = h.shape === 'xiaoqidui' || h.shape === 'shisanlan';
  let tier: Tier = 1;
  if (mid || specials >= 1 || sum >= 24) tier = 2;
  if (big || specials >= 2 || (mid && specials >= 1) || sum >= 64) tier = 3;
  if (h.tianHu || h.diHu || capped || (big && specials >= 1) || specials >= 3 || sum >= 240) tier = 4;
  return { tier, title, seals, motifs, sum, capped };
}

/** 胡的那一下在牌桌上演多久（毫秒），演完再出结算 */
export function huMoment(s: HuStyle): number {
  let ms = [0, 2400, 2800, 3500, 4300][s.tier];
  if (s.motifs.includes('qixing')) ms += 2200;
  if (s.motifs.includes('daqidui')) ms += 400;
  return ms;
}

/** 精分演出的档次：0 没冲关；冲关 1（5、6 分）、2（7、8 分）、3（9 分以上） */
export function jingLevel(raw: number): 0 | 1 | 2 | 3 {
  if (raw < 5) return 0;
  if (raw <= 6) return 1;
  if (raw <= 8) return 2;
  return 3;
}

/** 毛笔字（喊字、胡牌大字、印章）写繁体 */
const FAN: Record<string, string> = {
  杠: '槓', 抢: '搶', 庄: '莊', 对: '對', 烂: '爛', 国: '國', 钓: '釣', 开: '開',
  顶: '頂', 冲: '衝', 关: '關', 赢: '贏', 点: '點', 听: '聽', 碰: '碰',
};
export const fan = (s: string) => s.replace(/./gu, c => FAN[c] ?? c);
