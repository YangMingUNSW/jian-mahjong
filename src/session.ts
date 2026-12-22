import type { Mode } from './engine/config';
import { type Action, Game, type HandResult, type Seat } from './engine/game';
import type { TileId } from './engine/tiles';

export interface TableStats {
  hands: number;
  wins: number[];
  selfDraws: number[];
  losses: number[];
}

function emptyStats(): TableStats {
  return { hands: 0, wins: [0,0,0,0], selfDraws: [0,0,0,0], losses: [0,0,0,0] };
}

function validStats(stats: TableStats, handNo: number) {
  if (!stats || !Number.isSafeInteger(stats.hands) || stats.hands < 0 || stats.hands > handNo) return false;
  const { wins, selfDraws, losses } = stats;
  if (![wins, selfDraws, losses].every(row => Array.isArray(row) && row.length === 4 &&
    row.every(n => Number.isSafeInteger(n) && n >= 0 && n <= stats.hands))) return false;
  const sum = (row: number[]) => row.reduce((a,b) => a+b, 0);
  return sum(wins) <= stats.hands && wins.every((n,i) => n >= selfDraws[i])
    && sum(wins) === sum(losses) + sum(selfDraws);
}

// 只在整局已结算时调用。荒庄也计入胡牌率的分母。
export function recordHand(previous: TableStats | undefined, hu: HandResult['hu']): TableStats {
  const { hands, wins, selfDraws, losses } = previous ?? emptyStats();
  const stats = { hands: hands + 1, wins: wins.slice(), selfDraws: selfDraws.slice(), losses: losses.slice() };
  if (hu) {
    stats.wins[hu.winner]++;
    if (hu.from === null) stats.selfDraws[hu.winner]++;
    else stats.losses[hu.from]++;
  }
  return stats;
}

/** 分数和局数只记已结算的局。未结束的这一局用洗牌种子和实际操作还原。 */
export interface Saved {
  scores: number[];
  handNo: number;
  dealer: Seat;
  mode: Mode;
  stats?: TableStats;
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
    // 旧存档没有逐局历史，保留总分，从下一次结算开始计数。
    if (!validStats(s.stats, s.handNo)) delete s.stats;
    return s;
  } catch {
    return null;
  }
}

export function nextHand(g: Game, previous?: TableStats): Saved {
  return {
    scores: g.players.map(p => p.score), dealer: g.result?.nextDealer ?? g.dealer,
    handNo: g.handNo, mode: g.config.mode,
    stats: g.result ? recordHand(previous, g.result.hu) : emptyStats(),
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
