import { expect, it } from 'vitest';
import { aiDecide } from '../src/ai/ai';
import { beginHand, nextHand, readSave, recordHand, Saved } from '../src/session';

const base: Saved = { scores: [12, -8, -6, 2], handNo: 3, dealer: 2, mode: 'fanjing' };

it('旧总分存档照常开下一局，早期没写玩法的存档按博精读', () => {
  const saved = readSave(JSON.stringify({ ...base, mode: undefined }))!;
  const { game } = beginHand(saved);
  expect(game.handNo).toBe(4);
  expect(game.dealer).toBe(2);
  expect(game.config.mode).toBe('bojing');
  expect(readSave('{')).toBeNull();
  expect(readSave(JSON.stringify({ ...base, dealer: 4 }))).toBeNull();
});

it('损坏的牌局不能篡改已结算的总分', () => {
  const saved: Saved = { ...base, active: { seed: 4, moves: [[0, { type: 'discard', tile: 136 }]] } };
  expect(() => beginHand(saved)).toThrow();
  expect(saved.scores).toEqual([12, -8, -6, 2]);
});

it('两家同时响应时，恢复后只等尚未决定的玩家', () => {
  const saved: Saved = {
    ...base, dealer: 3,
    active: { seed: 4, moves: [[3, { type: 'discard', tile: 12 }], [2, { type: 'pass' }]] },
  };
  const { game, lastDiscard } = beginHand(saved);
  expect(lastDiscard).toBe(12);
  expect(game.pendingSeats()).toEqual([0]);
  const o = game.claimOptionsFor(0)!;
  game.act(0, { type: 'chi', kinds: o.chi[0] });
  expect(game.players[0].melds[0].claimed).toBe(12);
  expect(game.players[3].river).toEqual([]);
  expect(game.turn).toBe(0);
});

it.each(['fanjing', 'bojing'] as const)('%s 每一步都能续玩，含等吃碰和杠后补摸，结算只记一次', mode => {
  let pending = false;
  let kong = false;
  for (let seed = 1; seed <= 24; seed++) {
    const saved: Saved = { ...base, mode, active: { seed, moves: [] } };
    const { game, active } = beginHand(saved);
    const wall = game.wall.slice();
    let lastDiscard = null;
    while (!game.result) {
      const loaded = readSave(JSON.stringify(saved))!;
      const restored = beginHand(loaded, g => expect(g.wall).toEqual(wall));
      expect(restored.lastDiscard).toBe(lastDiscard);
      const copy = restored.game;
      expect(copy.players).toEqual(game.players);
      expect(copy.wall).toEqual(game.wall);
      expect(copy.claim).toEqual(game.claim);
      expect(copy.lastDrawn).toBe(game.lastDrawn);
      expect(copy.pendingSeats()).toEqual(game.pendingSeats());
      pending ||= game.phase === 'claim';
      kong ||= game.afterKong;
      const s = game.pendingSeats()[0];
      const action = aiDecide(game, s, 'classic');
      game.act(s, action);
      copy.act(s, action);
      expect(copy.result).toEqual(game.result);
      if (action.type === 'discard') lastDiscard = action.tile;
      active.moves.push([s, action]);
    }
    const next = nextHand(game);
    expect(next.active).toBeUndefined();
    expect(next.handNo).toBe(4);
    expect(next.scores).toEqual(game.result.scores);
    expect(next.dealer).toBe(game.result.nextDealer);
    expect(() => beginHand(saved)).toThrow();
  }
  expect(pending).toBe(true);
  expect(kong).toBe(true);
}, 30_000);


it('观战统计按座位累计，自摸不记放炮，荒庄计局数，读档不重复结算', () => {
  const won = (winner: number, from: number | null) =>
    ({winner, from, zimo: from === null} as NonNullable<Parameters<typeof recordHand>[1]>);
  const a = recordHand(undefined, won(1, null));
  const b = recordHand(a, won(3, 0));
  const stats = recordHand(b, null);
  expect(stats).toEqual({hands:3, wins:[0,1,0,1], selfDraws:[0,1,0,0], losses:[1,0,0,0]});
  expect(a.wins).toEqual([0,1,0,0]);
  const saved = readSave(JSON.stringify({...base, stats}))!;
  const { game, active } = beginHand(saved);
  const restored = beginHand(readSave(JSON.stringify({...saved, active}))!).game;
  expect(saved.stats).toEqual(stats);
  expect(restored.handNo).toBe(game.handNo);
  while (!restored.result) {
    const seat = restored.pendingSeats()[0];
    restored.act(seat, aiDecide(restored, seat));
  }
  const next = nextHand(restored, saved.stats);
  expect(next.stats?.hands).toBe(4);
  expect(readSave(JSON.stringify(next))?.stats).toEqual(next.stats);
  expect(saved.stats).toEqual(stats);
});

it('旧存档及损坏的统计不会破坏总分或本局恢复', () => {
  for (const stats of [undefined, null, {hands:7}, {hands:1,wins:[1,2,3,4]}, 'bad']) {
    const saved = readSave(JSON.stringify({...base, stats}))!;
    expect(saved.stats).toBeUndefined();
    expect(saved.scores).toEqual(base.scores);
    expect(beginHand(saved).game.handNo).toBe(4);
  }
});
