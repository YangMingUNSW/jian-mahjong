import type { Mode } from './engine/config';
import { type Action, Game, type Seat } from './engine/game';
import type { TileId } from './engine/tiles';

/** 分数和局数只记已结算的局。未结束的这一局用洗牌种子和实际操作还原。 */
export interface Saved {
  scores: number[];
  handNo: number;
  dealer: Seat;
  mode: Mode;
  active?: { seed: number; moves: [Seat, Action][] };
}

export function readSave(raw: string | null): Saved | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (!s || !Array.isArray(s.scores) || s.scores.length !== 4 || !s.scores.every(Number.isSafeInteger)
      || !Number.isInteger(s.dealer) || s.dealer < 0 || s.dealer > 3
      || !Number.isSafeInteger(s.handNo) || s.handNo < 0) return null;
    // 早期的存档没记玩法，那时只有博精。
    if (s.mode === undefined) s.mode = 'bojing';
    if (s.mode !== 'fanjing' && s.mode !== 'bojing') return null;
    return s;
  } catch {
    return null;
  }
}

export function nextHand(g: Game): Saved {
  return {
    scores: g.players.map(p => p.score), dealer: g.result?.nextDealer ?? g.dealer,
    handNo: g.handNo, mode: g.config.mode,
  };
}

export function beginHand(base: Saved, onDeal?: (g: Game) => void) {
  const active = base.active ?? { seed: Math.floor(Math.random() * 2 ** 32), moves: [] };
  if (!Number.isInteger(active.seed) || active.seed < 0 || active.seed >= 2 ** 32
    || !Array.isArray(active.moves) || active.moves.length > 512) throw new Error('牌局记录无效');
  const game = new Game({ seed: active.seed, dealer: base.dealer, scores: base.scores, config: { mode: base.mode } });
  game.handNo = base.handNo;
  game.startHand();
  // 复原时也要按最初的牌墙安排墩位，包括杠后从牌尾补摸的牌。
  onDeal?.(game);
  let lastDiscard: TileId | null = null;
  for (const [seat, action] of active.moves) {
    game.act(seat, action);
    if (action.type === 'discard') lastDiscard = action.tile;
  }
  if (game.result) throw new Error('这局已经结算');
  return { game, active, lastDiscard };
}
