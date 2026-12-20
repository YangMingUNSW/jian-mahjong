import { Action, ClaimOptions, Game, PlayerState, Seat } from '../engine/game';
import { shanten } from '../engine/hand';
import { isHonorKind, Kind, kindOf, rankOf, TileId } from '../engine/tiles';

/** 经典按向听数和进张选牌，进阶还考虑分数和对手的公开信息。 */
export type Level = 'classic' | 'smart';

function shantenOf(g: Game, tiles: TileId[], slots: number): number {
  const { c, w } = g.split(tiles);
  return shanten(c, w, slots, slots === 4);
}

/** 只在训练、评测时收集，候选中不包含老师的评分或对手暗牌。 */
export interface Candidate {
  tile: TileId;
  shanten: number;
  uke: number;
  wait: number;
  danger: number;
}

interface DiscardChoice { tile: TileId; shanten: number; score: number }

/** 按剩余张数加权，兼顾胡牌机会和胡分。接炮机会低于自摸，活口越多越值得保留。 */
function waitValue(g: Game, seat: Seat, discard: TileId): number {
  const ting = g.tingFor(seat, discard);
  if (!ting) return 0;
  let value = 0;
  for (const w of ting.waits) {
    const zimo = w.zimo?.pay.reduce((a, b) => a + b, 0) ?? 0;
    const ron = w.dianpao?.pay.reduce((a, b) => a + b, 0) ?? 0;
    value += w.left * (zimo ** 0.75 + 0.7 * ron ** 0.75);
  }
  return value;
}

/** 只根据牌河、明牌、博精次数和牌墙长度估算。吉安麻将没有现物绝对安全的规则。 */
function danger(g: Game, seat: Seat, k: Kind, unseen: number): number {
  const bo = g.config.mode === 'bojing';
  if (bo && g.isWildKind(k)) return 0;
  const late = Math.max(0, 1 - g.wall.length / 44);
  let risk = 0;
  g.players.forEach((p, i) => {
    if (seat === i) return;
    const multiplier = 2 * p.boZheng + p.boFu;
    if (bo && !multiplier && g.config.noBoJing !== 'any') return;
    const exposed = p.melds.length;
    const pressure = late + Math.max(0, exposed - 1) * 0.45 + multiplier * 0.45;
    const recentlyDiscarded = p.river.slice(-4).some(t => kindOf(t) === k);
    risk += pressure * (recentlyDiscarded ? 0.25 : 1) * (i === g.dealer ? 1.5 : 1);
  });
  const middle = !isHonorKind(k) && rankOf(k) >= 3 && rankOf(k) <= 7;
  return risk * (2 + 2 * unseen + (middle ? 3 : 0));
}

/** 从 3n+2 张里挑一张打出去 */
export function bestDiscard(g: Game, p: PlayerState, hand: TileId[], slots: number, seat: Seat, level: Level, candidates?: Candidate[]): DiscardChoice {
  const left = g.unseenCounts(seat);
  const special = slots === 4;
  const wildCount = hand.filter(t => g.isWild(t)).length;
  const bo = p.boZheng + p.boFu;
  const tried = new Set<Kind>();
  let best: DiscardChoice | null = null;
  for (const t of hand) {
    const k = kindOf(t);
    if (tried.has(k)) continue;
    tried.add(k);
    const rest = hand.filter(x => x !== t);
    const { c, w } = g.split(rest);
    const sh = shanten(c, w, slots, special);
    const dangerCost = level === 'smart' ? danger(g, seat, k, left[k]) : 0;
    // 真正轮到自己时才能用完整牌型算分，试吃碰时手牌和副露还没变。
    if (level === 'smart' && sh === 0 && hand === p.hand) {
      const value = waitValue(g, seat, t);
      candidates?.push({ tile: t, shanten: sh, uke: 0, wait: value, danger: dangerCost });
      const score = (value > 0 ? 100 * Math.log1p(value) : -1500) - dangerCost;
      if (!best || score > best.score) best = { tile: t, shanten: sh, score };
      continue;
    }
    let uke = 0;
    for (let d = 0; d < 34; d++) {
      if (left[d] <= 0) continue;
      if (g.isWildKind(d)) { uke += left[d]; continue; }
      c[d]++;
      if (shanten(c, w, slots, special) < sh) uke += left[d];
      c[d]--;
    }
    candidates?.push({ tile: t, shanten: sh, uke, wait: 0, danger: dangerCost });
    let score = -sh * 1000 + uke * 5;
    if (g.isWildKind(k) && g.config.mode === 'fanjing') {
      score -= 300; // 上下翻精打精没好处，精留着当万能牌
    } else if (g.isWildKind(k)) {
      if (bo === 0 && g.config.noBoJing === 'none') score += 1500;
      else if (bo === 0 && wildCount >= 2) score += 1100 + (k === g.jing[0] ? 100 : 0);
      else if (bo === 0 && level === 'smart' && g.wall.length > 42 && sh >= 2) {
        // 早博正精可把胡分翻四倍，也能接炮。临近听牌时留精更灵活。
        score += k === g.jing[0] ? 1160 : 960;
      } else if (bo === 0) score += 600;
      else score -= 300;
    } else {
      // 同样好时，先打孤张字牌、幺九
      const same = hand.filter(x => kindOf(x) === k).length;
      if (isHonorKind(k) && same === 1) score += 3;
      else if (!isHonorKind(k) && (rankOf(k) === 1 || rankOf(k) === 9)) score += 1;
    }
    score -= dangerCost;
    if (!best || score > best.score) best = { tile: t, shanten: sh, score };
  }
  return best!;
}

export function aiTurn(g: Game, seat: Seat, level: Level = 'smart', candidates?: Candidate[]): Action {
  const p = g.players[seat];
  const o = g.turnOptions();
  if (o.canZimo) return { type: 'zimo' };
  const slots = 4 - p.melds.length;
  const discard = bestDiscard(g, p, p.hand, slots, seat, level, candidates);
  for (const type of ['bugang', 'angang'] as const) {
    for (const kind of o[type]) {
      if (type === 'angang' && g.isWildKind(kind)) {
        if (level === 'smart' && discard.shanten > 0) return { type, kind };
        continue;
      }
      const rest = p.hand.filter(t => kindOf(t) !== kind);
      const after = shantenOf(g, rest, type === 'angang' ? slots - 1 : slots);
      if (level === 'classic' || after <= discard.shanten) return { type, kind };
    }
  }
  return { type: 'discard', tile: discard.tile };
}

export function aiClaim(g: Game, seat: Seat, o: ClaimOptions, level: Level = 'smart'): Action {
  if (o.canHu) return { type: 'hu' };
  if (o.rob) return { type: 'pass' };
  const p = g.players[seat];
  const slots = 4 - p.melds.length;
  const now = shantenOf(g, p.hand, slots);
  const k = kindOf(o.tile);
  const without = (kinds: Kind[]) => {
    const rest = [...p.hand];
    for (const kk of kinds) rest.splice(rest.findIndex(x => kindOf(x) === kk), 1);
    return rest;
  };
  if (o.canGang) {
    const rest = without([k, k, k]);
    if (shantenOf(g, rest, slots - 1) <= now) return { type: 'minggang' };
  }
  let choice: Action = { type: 'pass' };
  let best = -Infinity;
  const consider = (mine: Kind[], action: Action) => {
    const after = bestDiscard(g, p, without(mine), slots - 1, seat, level);
    const takeJing = g.isWildKind(k) && (action.type === 'peng' || level === 'smart');
    if (after.shanten > now || (after.shanten === now && !takeJing)) return;
    if (after.score > best) {
      choice = action;
      best = after.score;
    }
  };
  if (o.canPeng) consider([k, k], { type: 'peng' });
  for (const kinds of o.chi) {
    if (level === 'classic' && best > -Infinity) break;
    if (kinds.some(kk => g.isWildKind(kk))) continue;
    consider(kinds, { type: 'chi', kinds });
  }
  return choice;
}

/** 现在需要电脑做的决定（给测试和画面用） */
export function aiDecide(g: Game, seat: Seat, level: Level = 'smart'): Action {
  if (g.phase === 'turn') return aiTurn(g, seat, level);
  const o = g.claimOptionsFor(seat);
  if (!o) throw new Error('这家现在不用决定');
  return aiClaim(g, seat, o, level);
}
