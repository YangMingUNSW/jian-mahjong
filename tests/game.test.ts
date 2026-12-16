import { describe, expect, it } from 'vitest';
import { aiDecide } from '../src/ai/ai';
import { DEFAULT_CONFIG, Mode } from '../src/engine/config';
import { Game } from '../src/engine/game';
import type { JingSettlement } from '../src/engine/scoring';
import { parseKinds } from '../src/engine/tiles';

const K = (s: string) => parseKinds(s)[0];

/** 摆好四家的手牌，东家（0）先出 */
function setup(hands: string[], jing: [string, string], mode: Mode = 'bojing') {
  const g = new Game({ seed: 1, dealer: 0, config: { ...DEFAULT_CONFIG, mode } });
  g.startHand();
  const used = new Map<number, number>();
  const ids = (s: string) => parseKinds(s).map(k => {
    const n = used.get(k) ?? 0;
    if (n >= 4) throw new Error('同一种牌超过 4 张');
    used.set(k, n + 1);
    return k * 4 + n;
  });
  g.players.forEach((p, i) => {
    p.hand = ids(hands[i]);
    p.score = 0;
  });
  const taken = new Set(g.players.flatMap(p => p.hand));
  g.wall = Array.from({ length: 136 }, (_, i) => i).filter(i => !taken.has(i));
  g.jing = [K(jing[0]), K(jing[1])];
  g.turn = 0;
  g.lastDrawn = g.players[0].hand[13];
  return g;
}

describe('博精', () => {
  it('博出来的精不能吃、不能胡，能碰能明杠', () => {
    const g = setup([
      '5s234m678m34p69p45z1s', // 东：先博 5s（正精）
      '34s123m456m789m11p', // 南：听 2s、5s，也博过精，但博出来的精不能胡、不能吃
      '555s147m147p1234z', // 西：三张 5s，能碰能杠
      '258m258p9m9p67z189s', // 北
    ], ['5s', '6s']);
    g.players[1].boZheng = 1;
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.players[0].boZheng).toBe(1);
    expect(g.claimOptionsFor(1)).toBeNull();
    expect(g.claimOptionsFor(2)).toMatchObject({ canHu: false, canPeng: true, canGang: true, chi: [] });
    g.act(2, { type: 'minggang' });
    expect(g.players[2].melds[0]).toMatchObject({ type: 'minggang', from: 0 });
    expect(g.players[0].boZheng).toBe(1);
    // 明杠的精也是杠精：东是庄家付 20，南、北各付 10
    expect((g as unknown as { gangDelta(): number[] }).gangDelta()).toEqual([-20, -10, 40, -10]);
  });

  it('没人要的博精留在牌河里，轮到下家摸牌', () => {
    const g = setup([
      '5s234m678m34p69p45z1s', // 东：先博 5s
      '34s147m258p12367z', // 南：有 3s4s 也不能吃
      '99s147m147p12345z', // 西：没有 5s
      '258m258p9m9p67z189s', // 北
    ], ['5s', '6s']);
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.phase).toBe('turn');
    expect(g.turn).toBe(1);
    expect(g.players[0].river).toHaveLength(1);
  });

  const ron = [
    '1z234m678m34p69p45z1s', // 东：打 1z（东风）
    '123m456p789p234m1z', // 南：单钓东风
    '147m147p12345z99s', // 西
    '258m258p9m9p67z189s', // 北
  ];

  it('没博过精不能胡别人打的牌', () => {
    const g = setup(ron, ['9s', '1s']);
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.claimOptionsFor(1)).toBeNull();
    expect(g.phase).toBe('turn');
    expect(g.turn).toBe(1);
  });

  it('博过精可以点炮胡，博精翻倍', () => {
    const g = setup(ron, ['9s', '1s']);
    g.players[1].boFu = 1;
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.claimOptionsFor(1)?.canHu).toBe(true);
    g.act(1, { type: 'hu' });
    const r = g.result!;
    expect(r.hu?.winner).toBe(1);
    expect(r.hu?.deguo).toBe(true);
    // 放炮的东也是庄家：1 × 2 × 2 × 2（德国）× 2（博副精）+ 5 = 21；西、北：1 × 2 × 2 + 5 = 9
    expect(r.huDelta).toEqual([-21, 39, -9, -9]);
  });

  it('过胡后到下次摸牌前不能再胡', () => {
    // 西单钓东风，南不是听牌的人
    const g = setup([ron[0], ron[2], ron[1], ron[3]], ['9s', '1s']);
    g.players[2].boFu = 1;
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.claimOptionsFor(2)?.canHu).toBe(true);
    for (const s of g.pendingSeats()) g.act(s, { type: 'pass' });
    expect(g.players[2].passedHu).toBe(true);
    expect(g.turn).toBe(1);
  });
});

describe('上下翻精', () => {
  const ron = [
    '1z234m678m34p69p45z1s', // 东：打 1z（东风）
    '123m456p789p234m1z', // 南：单钓东风
    '147m147p12345z99s', // 西
    '258m258p9m9p67z189s', // 北
  ];

  it('没打过精也能点炮胡，没有博精翻倍', () => {
    const g = setup(ron, ['9s', '1s'], 'fanjing');
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.claimOptionsFor(1)?.canHu).toBe(true);
    g.act(1, { type: 'hu' });
    // 东（放炮、庄家）：1 × 2 × 2 × 2（德国）+ 5 = 13；西、北：1 × 2（德国）+ 5 = 7
    expect(g.result!.huDelta).toEqual([-13, 27, -7, -7]);
  });

  it('打出精不算博精，别人能吃', () => {
    const hands = [
      '5s234m678m34p69p45z1s',
      '34s147m258p12367z',
      '55s147m147p12345z',
      '258m258p9m9p67z189s',
    ];
    const g = setup(hands, ['5s', '6s'], 'fanjing');
    const ev = g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(ev.find(e => e.type === 'discard')).toMatchObject({ bo: false });
    expect(g.players[0].boZheng).toBe(0);
    g.act(1, { type: 'chi', kinds: [K('3s'), K('4s')] });
    g.act(2, { type: 'pass' });
    expect(g.players[1].melds).toHaveLength(1);
  });

  it('别人打的精能碰，碰走的精分算碰的人', () => {
    const hands = [
      '5s234m678m34p69p45z1s', // 东：先打 5s（正精）
      '34s147m258p12367z', // 南：能吃
      '55s147m147p12345z', // 西：两张 5s，能碰
      '258m258p9m9p67z189s', // 北
    ];
    const g = setup(hands, ['5s', '6s'], 'fanjing');
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.claimOptionsFor(2)?.canPeng).toBe(true);
    expect(g.claimOptionsFor(2)?.canGang).toBe(false);
    g.act(1, { type: 'chi', kinds: [K('3s'), K('4s')] });
    g.act(2, { type: 'peng' });
    expect(g.players[2].melds[0]).toMatchObject({ type: 'peng', from: 0 });
    expect(g.players[0].river).toHaveLength(0);
    // 三张正精都算西的：2 × 3 = 6；东打出的那张不再算东的
    const lower = (g as unknown as { lowerSettlement(): JingSettlement }).lowerSettlement();
    expect(lower.raw).toEqual([0, 0, 6, 0]);
  });

  it('别人打的精能明杠，算杠精（scoring.md 例 7）', () => {
    const hands = [
      '5s234m678m34p69p45z1s', // 东：先打 5s（正精）
      '34s147m258p12367z', // 南：能吃
      '555s147m147p1234z', // 西：三张 5s，能明杠
      '258m258p9m9p67z189s', // 北
    ];
    const g = setup(hands, ['5s', '6s'], 'fanjing');
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    expect(g.claimOptionsFor(2)?.canGang).toBe(true);
    g.act(1, { type: 'pass' });
    g.act(2, { type: 'minggang' });
    expect(g.players[2].melds[0]).toMatchObject({ type: 'minggang', from: 0 });
    const x = g as unknown as { gangDelta(): number[]; lowerSettlement(): JingSettlement };
    // 东是庄家：东付 20，南、北各付 10
    expect(x.gangDelta()).toEqual([-20, -10, 40, -10]);
    expect(x.lowerSettlement().raw[2]).toBe(8);
  });
});

describe('电脑对打', () => {
  it('打 300 局（两种玩法各一半）：每局输赢加起来为 0，牌数对得上', () => {
    let hu = 0;
    let draws = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const g = new Game({ seed, config: { mode: seed % 2 ? 'fanjing' : 'bojing' } });
      g.startHand();
      let guard = 0;
      while (g.phase !== 'end') {
        for (const s of g.pendingSeats()) {
          if (g.result) break;
          g.act(s, aiDecide(g, s));
        }
        if (++guard > 2000) throw new Error('卡住了');
      }
      const r = g.result!;
      expect(r.total.reduce((a, b) => a + b, 0)).toBe(0);
      expect(r.scores.reduce((a, b) => a + b, 0)).toBe(0);
      const tiles = g.wall.length + 2 + g.players.reduce(
        (n, p) => n + p.hand.length + p.river.length + p.melds.reduce((m, x) => m + x.tiles.length, 0), 0);
      expect(tiles).toBe(136);
      if (r.hu) hu++;
      else draws++;
    }
    expect(hu).toBeGreaterThan(100);
    console.log(`300 局：胡 ${hu}，荒庄 ${draws}`);
  }, 60_000); // 慢机器上要跑好几秒，默认 5 秒不够
});
