import { expect, it } from 'vitest';
import { aiTurn, Candidate } from '../src/ai/ai';
import { Game } from '../src/engine/game';
import { features, FEATURES, MAX_ACTIONS, Policy, predict, simulate, trainedTurn } from '../training/simulator';

const policy: Policy = {
  version: 1, mode: 'both',
  layers: [{ weight: [Array.from({ length: FEATURES }, (_, i) => i === 0 ? -1 : 0)], bias: [0] }],
};

it('训练特征不依赖对手暗手、暗杠牌种或牌墙顺序', () => {
  const g = new Game({ seed: 22, dealer: 0 });
  g.startHand();
  const p = g.players[2];
  p.melds.push({ type:'angang', tiles:[0,1,2,3], claimed:null, from:null });
  const sample = () => {
    const candidates: Candidate[] = [];
    const teacher = aiTurn(g, 0, 'smart', candidates);
    expect(candidates.length).toBeGreaterThan(1);
    expect(teacher).toEqual(aiTurn(g, 0));
    return { teacher, x: features(g, 0, candidates) };
  };
  const first = sample();
  g.wall.reverse();
  p.hand = g.players[1].hand.slice();
  p.melds[0].tiles = [72,73,74,75];
  expect(sample()).toEqual(first);
});

it.each(['fanjing','bojing'] as const)('%s 示范可复现，样本只对应合法候选，轮换座位可正常结算', mode => {
  const data = simulate(127, mode);
  expect(data).toEqual(simulate(127, mode));
  expect(data.samples.length).toBeGreaterThan(0);
  for (const { label, x } of data.samples) {
    expect(x.length).toBeLessThanOrEqual(MAX_ACTIONS);
    expect(x.every(v => v.length === FEATURES && v.every(Number.isFinite))).toBe(true);
    expect(label >= 0 && label < x.length).toBe(true);
    expect(x[predict(policy, x)][0]).toBe(Math.min(...x.map(row => row[0])));
  }
  for (let seat = 0; seat < 4; seat++) {
    const result = simulate(711, mode, seat, policy);
    expect(result.samples).toEqual([]);
    expect(result.total.reduce((a,b) => a+b, 0)).toBe(0);
  }
});

it('单玩法模型不跨玩法出牌', () => {
  const g = new Game({seed: 9, dealer: 0, config: {mode:'bojing'}});
  g.startHand();
  expect(() => trainedTurn(g, 0, {...policy, mode:'fanjing'})).toThrow('模型玩法不匹配');
});
