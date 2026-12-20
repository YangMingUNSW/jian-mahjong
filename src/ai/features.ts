import type { Candidate } from './ai';
import type { Game } from '../engine/game';
import { isHonorKind, kindOf, rankOf, suitOf } from '../engine/tiles';

export const FEATURES = 24;
/** 一行对应一种合法弃牌。只从本家视角提取特征，不输入牌的实体编号、种子或结算。 */
export function features(g: Game, seat: number, choices: Candidate[]) {
  const p = g.players[seat];
  const hand = p.hand.map(kindOf);
  const bo = g.config.mode === 'bojing';
  const unseen = g.unseenCounts(seat);
  const wild = hand.filter(k => g.isWildKind(k)).length;
  const min = Math.min(...choices.map(c => c.shanten));
  const bestWait = Math.max(...choices.map(c => c.wait));
  const bestUke = Math.max(...choices.filter(c => c.shanten === min).map(c => c.uke));
  return choices.map(c => {
    const k = kindOf(c.tile);
    const honor = isHonorKind(k);
    const same = hand.filter(v => v === k).length;
    const neighbors = (d: number) => honor ? 0 :
      hand.filter(v => suitOf(v) === suitOf(k) && Math.abs(v - k) === d).length / 4;
    return [
      c.shanten / 6, c.shanten - min, c.uke / 60, (c.uke - bestUke) / 20,
      Math.log1p(c.wait) / 8, bestWait ? c.wait / bestWait : 0,
      Number(c.shanten === 0 && !c.wait), c.danger / 60,
      Number(k === g.jing[0]), Number(k === g.jing[1]), wild / 4,
      Number(bo), Number(p.boFu + p.boZheng > 0), Number(wild >= 2),
      g.wall.length / 81, Number(g.wall.length > 42), Number(c.shanten >= 2),
      same / 4, unseen[k] / 4, Number(honor), Number(!honor && [1, 9].includes(rankOf(k))),
      neighbors(1), neighbors(2), Number(g.dealer === seat),
    ];
  });
}
