import { Game, type GameEvent } from './engine/game';
import { kindOf } from './engine/tiles';

// 明牌和本家的手牌保留编号。暗牌统一用 -1，占位数量公开。
export function project(g: Game, seat: number, events: GameEvent[], lastDiscard: number | null) {
  const claim = g.claimOptionsFor(seat);
  const players = g.players.map((p,i) => {
    const open = i === seat || !!g.result;
    return {
      hand:open ? [...p.hand] : p.hand.map(() => -1),
      melds:p.melds.map(m => !open && m.type === 'angang' ? {...m, tiles:m.tiles.map(() => -1)} : m),
      river:p.river, score:p.score, boZheng:p.boZheng, boFu:p.boFu,
      passedHu:open && p.passedHu, draws:p.draws,
    };
  });
  const visibleEvents = events.filter(e =>
    !(e.type === 'draw' && e.seat !== seat) &&
    !(e.type === 'meld' && e.seat !== seat && e.meld.type === 'angang'));
  const {config, dealer, handNo, dice, upperTile, lowerTile, upperJing, jing, phase,
    turn, afterKong, discards, anyCall, upperSettle, result} = g;
  // 只传开局亮精时公开的数量，不发他家手牌编号、顺序或摸牌位。
  const upperCounts = phase === 'turn' && !discards && !anyCall
    ? players.map((_,i) => upperJing.map(k => g.players[i].hand.filter(t => kindOf(t) === k).length))
    : null;
  return {upperCounts, fields:{config, dealer, handNo, dice, upperTile, lowerTile, upperJing, jing,
    phase, turn, afterKong, discards, anyCall, upperSettle, result, players},
    remaining:g.wall.length, claim, lastDiscard, events:visibleEvents,
    drawn:g.lastDrawn === null ? null : turn === seat ? g.lastDrawn : -1};
}

export type Projection = ReturnType<typeof project>;

// 3D 场景有 136 枚固定模型。只在本机给不可见的牌背分配剩余模型。
export function restoreTable(data: Projection, seat: number, previous?: Game) {
  const g = Object.assign(new Game(), data.fields);
  const pool = new Set(Array.from({length:136}, (_,i) => i));
  pool.delete(g.upperTile);
  pool.delete(g.lowerTile);
  for (const p of g.players) {
    for (const id of [...p.hand, ...p.river, ...p.melds.flatMap(m=>m.tiles)]) pool.delete(id);
  }
  const old = previous?.handNo === g.handNo ? previous : undefined;
  const backs: number[][] = [];
  for (const [i,p] of g.players.entries()) {
    if (p.hand.includes(-1)) {
      const kept = data.upperCounts
        ? g.upperJing.flatMap((kind,j) => [...pool].filter(t => kindOf(t) === kind).slice(0,data.upperCounts![i][j]))
        : old?.players[i].hand.filter(t=>pool.has(t)).slice(0,p.hand.length) ?? [];
      kept.forEach(t=>pool.delete(t));
      p.hand.fill(-1);
      p.hand.splice(0,kept.length,...kept);
      backs.push(p.hand);
    }
    for (const m of p.melds) if (m.tiles.includes(-1)) backs.push(m.tiles);
  }
  const spare = [...pool];
  // 未亮出的上精留在牌墙，不能把随机牌背误当成他家的上精。
  if (data.upperCounts) {
    const upper = (id: number) => Number(g.upperJing.includes(kindOf(id)));
    spare.sort((a,b) => upper(b)-upper(a));
  }
  for (const ids of backs) for (let i=0;i<ids.length;i++) {
    if (ids[i] === -1) ids[i] = spare.pop()!;
  }
  g.wall = spare.slice(0,data.remaining);
  g.lastDrawn = data.drawn === -1 ? g.players[g.turn].hand.at(-1) ?? null : data.drawn;
  const c = data.claim;
  if (c) g.claim = {tile:c.tile, from:c.from, rob:c.rob, options:new Map([[seat,c]]), decisions:new Map()};
  return g;
}
