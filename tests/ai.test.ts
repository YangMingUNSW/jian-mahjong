import { expect, it } from 'vitest';
import { aiClaim, aiTurn } from '../src/ai/ai';
import { ClaimOptions, Game } from '../src/engine/game';
import { parseKinds } from '../src/engine/tiles';

function withHand(hand: string) {
  const g = new Game({ seed: 2, dealer: 0 });
  g.startHand();
  const kinds = parseKinds(hand);
  g.players[0].hand = kinds.map((k, i) => k * 4 + kinds.slice(0, i).filter(x => x === k).length);
  g.lastDrawn = g.players[0].hand.at(-1)!;
  g.upperTile = 35;
  g.lowerTile = 128;
  g.jing = [32, 33];
  g.discards = 5;
  return g;
}

it('进阶电脑会比较两种吃法，留下 4 万和 6 万的嵌张', () => {
  const g = withHand('6479m2468s2348p4z');
  const o: ClaimOptions = {
    from: 3, tile: 29, rob: false, canHu: false, canGang: false, canPeng: false,
    chi: [[5, 6], [6, 8]],
  };
  expect(aiClaim(g, 0, o, 'classic')).toEqual({ type: 'chi', kinds: [5, 6] });
  expect(aiClaim(g, 0, o, 'smart')).toEqual({ type: 'chi', kinds: [6, 8] });
  expect(aiClaim(g, 0, { ...o, chi: [...o.chi].reverse() }, 'smart')).toEqual({ type: 'chi', kinds: [6, 8] });
});

it('有四张一万时，进阶电脑不会为了暗杠拆掉小七对的听牌', () => {
  const g = withHand('1111m3377s2288p14z');
  expect(aiTurn(g, 0, 'classic')).toEqual({ type: 'angang', kind: 0 });
  const a = aiTurn(g, 0, 'smart');
  expect(a.type).toBe('discard');
  if (a.type === 'discard') expect(g.tingFor(0, a.tile)?.waits[0].zimo?.shape).toBe('xiaoqidui');
});

it('不读取别家的暗手、暗杠或牌墙顺序，试算也不改动牌局', () => {
  const g = withHand('1111m3377s2288p14z');
  const p = g.players[1];
  p.melds.push({ type: 'angang', tiles: [112, 113, 114, 115], from: null, claimed: null });
  const before = JSON.stringify(g.players);
  const decision = aiTurn(g, 0, 'smart');
  expect(JSON.stringify(g.players)).toBe(before);
  p.hand = g.players[2].hand.slice();
  p.melds[0].tiles = [116, 117, 118, 119];
  g.wall.reverse();
  expect(aiTurn(g, 0, 'smart')).toEqual(decision);
});
