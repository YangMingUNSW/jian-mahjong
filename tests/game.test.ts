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

describe('选牌型', () => {
  function selfDraw() {
    const g = setup(['1122334455667m5s', '', '', ''], ['5s', '6s'], 'fanjing');
    g.discards = 4;
    return g;
  }

  it('听牌时保留用精自摸的全部牌型，预估分和实际可选分一致', () => {
    const g = selfDraw();
    const tile = g.lastDrawn!;
    const wait = g.tingFor(0, tile)!.waits.find(w => w.kind === K('5s'))!;
    const scores = (h: { shape: string; pay: number[] }) => [h.shape, h.pay];
    expect(wait.zimoChoices.map(scores)).toEqual(g.huChoices(0).map(scores));
    expect(wait.zimoChoices).toHaveLength(2);
    expect(wait.zimo).toBe(wait.zimoChoices[0]);
  });

  it('点炮预览保留两种牌型，过胡后全部隐藏，自摸不受影响', () => {
    const g = setup(['1122334455667m', '', '', ''], ['5p', '6p'], 'fanjing');
    const seven = () => g.tingFor(0)!.waits.find(w => w.kind === K('7m'))!;
    expect(seven().dianpaoChoices.map(h => h.shape)).toEqual(['xiaoqidui', 'pinghu']);
    g.players[0].passedHu = true;
    expect(seven().dianpaoChoices).toEqual([]);
    expect(seven().zimoChoices).toHaveLength(2);
  });

  it('用精自摸可选小七对或平胡，默认取最高，手选按预览结算', () => {
    const g = selfDraw();
    const choices = g.huChoices(0);
    expect(choices.map(h => h.shape)).toEqual(['xiaoqidui', 'pinghu']);
    expect(choices[0].pay[1]).toBeGreaterThan(choices[1].pay[1]);
    expect(g.previewHu(0)).toEqual(choices[0]);
    g.act(0, { type: 'zimo', shape: 'pinghu' });
    expect(g.result!.hu).toEqual(choices[1]);
    const auto = selfDraw();
    auto.act(0, { type: 'zimo' });
    expect(auto.result!.hu).toEqual(choices[0]);
  });

  it('拒绝胡不成的自摸牌型，仍能正常出牌', () => {
    const g = selfDraw();
    expect(() => g.act(0, { type: 'zimo', shape: 'qixing' })).toThrow('不能胡这个牌型');
    expect(g.result).toBeNull();
    expect(g.act(0, { type: 'discard', tile: g.lastDrawn! })[0].type).toBe('discard');
  });

  it('点炮时选错牌型不拿牌，重新选择后按选中的结果结算', () => {
    const g = setup(['7m123456789s1234z', '1122334455667m', '', ''], ['5p', '6p'], 'fanjing');
    const tile = g.players[0].hand[0];
    g.act(0, { type: 'discard', tile });
    const choices = g.huChoices(1, g.claimOptionsFor(1)!);
    expect(choices.map(h => h.shape)).toEqual(['xiaoqidui', 'pinghu']);
    expect(() => g.act(1, { type: 'hu', shape: 'daqidui' })).toThrow('不能胡这个牌型');
    expect(g.players[0].river).toEqual([tile]);
    expect(g.pendingSeats()).toEqual([1]);
    g.act(1, { type: 'hu', shape: 'pinghu' });
    expect(g.result!.hu).toEqual(choices[1]);
    expect(g.players[0].river).toEqual([]);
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

describe('听牌提示', () => {
  it('电脑和玩家都只数明牌、自己的暗杠和手牌', () => {
    const g = new Game();
    g.upperTile = 0;
    g.lowerTile = 1;
    g.players[0].hand = [2, 8];
    g.players[1].river = [3, 9];
    g.players[1].melds = [
      { type: 'angang', tiles: [4, 5, 6, 7], from: null, claimed: null },
      { type: 'peng', tiles: [12, 13, 14], from: 2, claimed: 14 },
    ];
    expect(g.unseenCounts(0).slice(0, 4)).toEqual([0, 4, 2, 1]);
    expect(g.unseenCounts(1).slice(0, 4)).toEqual([1, 0, 3, 1]);
  });

  it('过胡期间不再预报能点炮胡，摸牌后恢复', () => {
    const g = setup(['1z234m678m34p69p45z1s', '', '123m456p789p234m1z', ''], ['9s', '1s'], 'fanjing');
    g.act(0, { type: 'discard', tile: g.players[0].hand[0] });
    g.act(2, { type: 'pass' });
    const east = (discard?: number) => g.tingFor(2, discard)!.waits.find(w => w.kind === K('1z'))!;
    expect(east().dianpao).toBeNull();
    expect(east().zimo).not.toBeNull();
    g.act(1, { type: 'discard', tile: g.lastDrawn! });
    for (const seat of g.phase === 'claim' ? g.pendingSeats() : []) g.act(seat, { type: 'pass' });
    expect(g.turn).toBe(2);
    expect(east(g.lastDrawn!).dianpao).not.toBeNull();
  });

  it('打掉 3筒 听 2万、5万、8万，摸到精也胡；剩几张只算看得见的牌', () => {
    const g = setup([
      '2s34m67m11p567z3p', // 东（庄）：2s 是正精；另外吃了 5-6-7 筒
      '19m19s9p1234z888s',
      '258m258p9m9p67z',
      '147m147s4z99s',
    ], ['2s', '3s'], 'fanjing');
    g.upperTile = g.lowerTile = -1;
    const p = g.players[0];
    const meld = [K('5p'), K('6p'), K('7p')].map(k => k * 4 + 3);
    p.melds = [{ type: 'chi', tiles: meld, from: 3, claimed: meld[1] }];
    // 南打过一张 5万
    g.players[1].river = [K('5m') * 4 + 3];
    const three = p.hand.find(t => t >> 2 === K('3p'))!;
    const ting = g.tingFor(0, three)!;
    const kinds = ting.waits.map(w => w.kind);
    expect(kinds).toEqual([K('2m'), K('5m'), K('8m'), K('2s'), K('3s')]);
    expect(ting.jingDiao).toBe(false);
    const w5 = ting.waits.find(w => w.kind === K('5m'))!;
    expect(w5.left).toBe(3);
    expect(w5.zimo).toMatchObject({ shape: 'pinghu', deguo: false, jingDiao: false });
    // 庄家自摸平胡：每家 1 × 2 × 2 = 4
    expect(w5.zimo!.pay).toEqual([0, 4, 4, 4]);
    // 闲家放炮：放炮的 1 × 2 × 2 = 4，另两家 1 × 2 = 2
    expect(w5.dianpao!.pay).toEqual([0, 4, 2, 2]);
    // 手里那张 2条 也算看得见
    expect(ting.waits.find(w => w.kind === K('2s'))!.left).toBe(3);
    // 打别的牌就没听牌
    expect(g.tingFor(0, p.hand.find(t => t >> 2 === K('3m'))!)).toBeNull();
  });

  it('精钓：摸到什么都胡，只能自摸', () => {
    const g = setup([
      '5s123m456m789m123p4z', // 东：5s 是精，打掉 4z 就精钓
      '19m19s9p1234z888s',
      '258m258p9m9p67z',
      '147m147s99s',
    ], ['5s', '6s'], 'fanjing');
    const ting = g.tingFor(0, g.players[0].hand[13])!;
    expect(ting.jingDiao).toBe(true);
    expect(ting.waits.length).toBe(34);
    expect(ting.waits.every(w => w.dianpao === null && w.zimo?.jingDiao)).toBe(true);
  });

  it('博精玩法：打出精就算博了精，听牌按博过的倍数估', () => {
    const g = setup([
      '5s123m456m789m11p44z', // 东：打掉 5s（正精）博精，剩下听 4z、1p 的对倒
      '19m19s9p1234z888s',
      '258m258p9m9p67z',
      '147m147s99s',
    ], ['5s', '6s'], 'bojing');
    const ting = g.tingFor(0, g.players[0].hand[0])!;
    const w = ting.waits.find(x => x.kind === K('4z'))!;
    // 庄家自摸平胡 1 × 2 × 2 × 德国 2 × 博正精 4 = 32，+5
    expect(w.zimo!.pay).toEqual([0, 37, 37, 37]);
    expect(w.dianpao).not.toBeNull();
  });

  it('按钮上显示的胡牌结果和真胡的一样', () => {
    const g = setup([
      '123m456m789m11p44z5z', // 东：摸到 5z 前听 4z、1p 的对倒
      '19m19s9p1234z888s',
      '258m258p9m9p67z',
      '147m147s99s',
    ], ['5s', '6s'], 'fanjing');
    const p = g.players[0];
    p.hand[13] = K('4z') * 4 + 3;
    g.lastDrawn = p.hand[13];
    const pre = g.previewHu(0)!;
    g.act(0, { type: 'zimo' });
    expect(g.result!.hu).toEqual(pre);
  });
});



it.each(['peng','minggang'] as const)('同张精有人胡时取消 %s 和吃，立即结算且不再摸打', call => {
  const g = setup([
    '5s234m678m34p69p45z1s',
    '34s147m258p12367z',
    '555s147m147p1234z',
    '34s123m456m789m11p',
  ], ['5s','6s'], 'fanjing');
  const tile = g.players[0].hand[0];
  const wall = g.wall.slice();
  g.act(0,{type:'discard',tile});
  g.act(1,{type:'chi',kinds:[K('3s'),K('4s')]});
  g.act(2,{type:call});
  g.act(3,{type:'hu'});
  expect(g.phase).toBe('end');
  expect(g.pendingSeats()).toEqual([]);
  expect(g.wall).toEqual(wall);
  expect(g.players.every(p=>p.melds.length===0)).toBe(true);
  expect(g.result?.hu).toMatchObject({winner:3,tile});
  expect(g.result?.lower.raw).toEqual([0,0,6,2]);
  expect(g.result?.gang).toEqual([0,0,0,0]);
  expect(g.players[0].river).not.toContain(tile);
});
