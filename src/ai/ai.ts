import { Action, ClaimOptions, Game, PlayerState, Seat } from '../engine/game';
import { shanten } from '../engine/hand';
import { isHonorKind, Kind, kindOf, rankOf, TileId } from '../engine/tiles';

// 电脑对手：按"离听牌还差几步（向听数）+ 能进张的牌有多少"选牌，
// 博精按简单的规矩来：手里有两张以上精就博一张，只有一张精时，不影响牌型才博。

/** 自己看得到的牌之外，每种牌还剩几张 */
function unseen(g: Game, seat: Seat): number[] {
  const c = new Array(34).fill(4);
  const see = (t: TileId) => { c[kindOf(t)]--; };
  for (const p of g.players) {
    p.river.forEach(see);
    p.melds.forEach(m => m.tiles.forEach(see));
  }
  g.players[seat].hand.forEach(see);
  see(g.upperTile);
  see(g.lowerTile);
  return c.map(x => Math.max(0, x));
}

function shantenOf(g: Game, tiles: TileId[], slots: number): number {
  const { c, w } = g.split(tiles);
  return shanten(c, w, slots, slots === 4);
}

interface DiscardChoice { tile: TileId; shanten: number; score: number }

/** 从 3n+2 张里挑一张打出去 */
function bestDiscard(g: Game, p: PlayerState, hand: TileId[], slots: number, seat: Seat): DiscardChoice {
  const left = unseen(g, seat);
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
    let uke = 0;
    for (let d = 0; d < 34; d++) {
      if (left[d] <= 0) continue;
      if (g.isWildKind(d)) { uke += left[d]; continue; }
      c[d]++;
      if (shanten(c, w, slots, special) < sh) uke += left[d];
      c[d]--;
    }
    let score = -sh * 1000 + uke * 5;
    if (g.isWildKind(k) && g.config.mode === 'fanjing') {
      score -= 300; // 上下翻精打精没好处，精留着当万能牌
    } else if (g.isWildKind(k)) {
      if (bo === 0 && g.config.noBoJing === 'none') score += 1500;
      else if (bo === 0 && wildCount >= 2) score += 1100 + (k === g.jing[0] ? 100 : 0);
      else if (bo === 0) score += 600;
      else score -= 300;
    } else {
      // 同样好时，先打孤张字牌、幺九
      const same = hand.filter(x => kindOf(x) === k).length;
      if (isHonorKind(k) && same === 1) score += 3;
      else if (!isHonorKind(k) && (rankOf(k) === 1 || rankOf(k) === 9)) score += 1;
    }
    if (!best || score > best.score) best = { tile: t, shanten: sh, score };
  }
  return best!;
}

export function aiTurn(g: Game, seat: Seat): Action {
  const p = g.players[seat];
  const o = g.turnOptions();
  if (o.canZimo) return { type: 'zimo' };
  if (o.bugang.length) return { type: 'bugang', kind: o.bugang[0] };
  // 杠精分高，但 4 张精当万能更好用，电脑不杠精
  const an = o.angang.find(k => !g.isWildKind(k));
  if (an !== undefined) return { type: 'angang', kind: an };
  return { type: 'discard', tile: bestDiscard(g, p, p.hand, 4 - p.melds.length, seat).tile };
}

export function aiClaim(g: Game, seat: Seat, o: ClaimOptions): Action {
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
  if (o.canPeng) {
    const rest = without([k, k]);
    const after = bestDiscard(g, p, rest, slots - 1, seat).shanten;
    // 碰别人打的精：精分归自己，牌型不变差就碰
    if (after < now || (g.isWildKind(k) && after <= now)) return { type: 'peng' };
  }
  for (const kinds of o.chi) {
    // 不拿手里的精去吃
    if (kinds.some(kk => g.isWildKind(kk))) continue;
    const rest = without(kinds);
    if (bestDiscard(g, p, rest, slots - 1, seat).shanten < now) return { type: 'chi', kinds };
  }
  return { type: 'pass' };
}

/** 现在需要电脑做的决定（给测试和画面用） */
export function aiDecide(g: Game, seat: Seat): Action {
  if (g.phase === 'turn') return aiTurn(g, seat);
  const o = g.claimOptionsFor(seat);
  if (!o) throw new Error('这家现在不用决定');
  return aiClaim(g, seat, o);
}
