import type { Game, GameEvent } from './game';
import { kindOf } from './tiles';

type PublicEvent = { seat: number; kind: number; call: boolean; tiles: number[] };
const logs = new WeakMap<Game, PublicEvent[]>();

// 只记录公开事件。被吃碰的弃牌也留在时间线，暗杠不记录牌种。
export function observe(g: Game, events: GameEvent[]) {
  let log = logs.get(g);
  if (!log) logs.set(g, log = []);
  for (const e of events) {
    if (e.type === 'start') log.length=0;
    if (e.type === 'discard') log.push({seat:e.seat, kind:kindOf(e.tile), call:false, tiles:[]});
    if (e.type === 'meld') {
      const tiles = e.meld.type === 'angang' ? [] : e.meld.tiles.map(kindOf);
      log.push({seat:e.seat, kind:-1, call:true, tiles});
    }
  }
}

export function publicHistory(g: Game): readonly PublicEvent[] {
  return logs.get(g) ?? [];
}
