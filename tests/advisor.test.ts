import { expect, it } from 'vitest';
import { loadAdvisor } from '../src/ai/loadAdvisor';
import { beginHand, type Saved } from '../src/session';
import { publicHistory, observe } from '../src/engine/publicHistory';
import { choose, advise, plan } from '../src/ai/advisor';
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

// 来自正式训练快照。前 19 个动作与 V3 一致，第 20 个动作只有带公开牌序的 V5.1 选择一条。
it('上下翻精读档恢复被吃碰的弃牌，提示、接管和智能对手都按 V5.1 改打一条', async () => {
  const active: NonNullable<Saved['active']> = { seed: 1, moves: [] };
  const saved: Saved = { mode: 'fanjing', dealer: 0, handNo: 0, scores: [0,0,0,0], active };
  const { game } = beginHand(saved);
  const v3 = await loadAdvisor('bojing');
  const smart = await loadAdvisor('fanjing');
  for (let i = 0; i < 19; i++) {
    const seat = game.pendingSeats()[0];
    const action = v3.choose(game, seat);
    active.moves.push([seat, action]);
    game.act(seat, action);
  }
  expect(game.pendingSeats()).toEqual([0]);
  expect(v3.choose(game, 0)).toEqual({type:'discard', tile:16});
  const resumed = beginHand(saved).game;
  expect(publicHistory(resumed)).toEqual(publicHistory(game));
  expect(publicHistory(game).filter(e => !e.call)).toHaveLength(15);
  expect(game.players.flatMap(p => p.river)).toHaveLength(13);
  const expected = {type:'discard', tile:38};
  for (const current of [game, resumed]) {
    expect(smart.choose(current, 0)).toEqual(expected);
    expect(smart.plan(current, 0).action).toEqual(expected);
    expect(smart.advise(current, 0).tile).toBe(38);
    current.wall.reverse();
    current.players[1].hand = [];
    expect(choose(current, 0)).toEqual(expected);
  }
  game.startHand();
  expect(publicHistory(game)).toHaveLength(0);
});

it('公开记录隐藏暗杠牌种和摸牌', () => {
  const g = new Game({seed:1});
  g.startHand();
  observe(g, [
    {type:'draw', seat:2, tile:7, fromBack:false},
    {type:'meld', seat:2, meld:{type:'angang', tiles:[4,5,6,7], from:null, claimed:null}},
  ]);
  expect(publicHistory(g)).toEqual([{seat:2, kind:-1, call:true, tiles:[]}]);
});

it('博精仍由 V3 决策，强制传入上下翻精入口也不会切到新权重', async () => {
  const g = new Game({seed:1, dealer:0, config:{ mode:'bojing' }});
  g.startHand();
  const v3 = await loadAdvisor(g.config.mode);
  while (!g.result) {
    const seat = g.pendingSeats()[0];
    const action = v3.choose(g, seat);
    expect(plan(g, seat).action).toEqual(action);
    g.act(seat, action);
  }
});
