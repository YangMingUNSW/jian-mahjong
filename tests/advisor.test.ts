import { expect, it } from 'vitest';
import { choose, advise } from '../src/ai/advisor';
import { Game } from '../src/engine/game';
import { kindName, kindOf } from '../src/engine/tiles';

it.each(['bojing', 'fanjing'] as const)('%s 正式权重能打完整局，建议和电脑决策一致，查看提示不改变牌局', mode => {
  const game = new Game({seed: 251, dealer: 0, config: {mode}});
  game.startHand();
  let claims = 0, discards = 0;
  while (!game.result) {
    const s = game.pendingSeats()[0];
    const before = JSON.stringify(game, (_,v) => v instanceof Map ? [...v] : v);
    const advice = advise(game,s);
    const action = choose(game,s);
    expect(JSON.stringify(game, (_,v) => v instanceof Map ? [...v] : v)).toEqual(before);
    if (game.phase === 'claim') claims++;
    if (action.type === 'discard') {
      discards++;
      expect(advice.tile).toBe(action.tile);
      expect(advice.title).toContain(kindName(kindOf(action.tile)));
    } else {
      expect(advice.tile).toBeUndefined();
      expect(advice.title.length).toBeGreaterThan(0);
    }
    game.act(s,action);
  }
  expect(claims).toBeGreaterThan(0);
  expect(discards).toBeGreaterThan(0);
  expect(game.result.total.reduce((a,b) => a+b, 0)).toBe(0);
});

it('点过不胡只建议可打的手牌，未知牌顺序不影响建议', () => {
  const g = new Game({seed:4,dealer:0});
  g.startHand();
  g.players[0].hand = [0,1,4,5,8,9,12,13,16,17,20,21,24,25];
  g.jing = [29,30];
  g.lastDrawn = 25;
  expect(g.turnOptions().canZimo).toBe(true);
  const advice = advise(g,0,true);
  expect(g.players[0].hand).toContain(advice.tile);
  expect(advice.title).toMatch(/^打 /);
  const regular = advise(g,0);
  g.wall.reverse();
  g.players[1].hand = [];
  expect(advise(g,0)).toEqual(regular);
});
