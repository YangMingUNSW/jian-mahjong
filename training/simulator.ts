import { aiDecide, aiTurn, Candidate } from '../src/ai/ai';
import { Game, Action } from '../src/engine/game';
import type { Mode } from '../src/engine/config';
import { features } from '../src/ai/features';
export { features, FEATURES } from '../src/ai/features';

export const MAX_ACTIONS = 14;
export interface Sample { x: number[][]; label: number }
interface Layer { weight: number[][]; bias: number[] }
export interface Policy { version: number; mode: Mode | "both"; layers: Layer[] }

/** 与 PyTorch 的 Linear + ReLU 一致，便于在 Node 中独立跑整局评测。 */
export function predict(policy: Policy, x: number[][]) {
  if (policy.version !== 1) throw new Error('模型版本不兼容');
  let best = -Infinity, idx = -1;
  x.forEach((row, index) => {
    let y: ArrayLike<number> = row;
    for (const { weight, bias } of policy.layers) {
      const out = new Float32Array(bias.length);
      for (let j = 0; j < out.length; j++) {
        let v = bias[j];
        for (let i = 0; i < y.length; i++) v += y[i] * weight[j][i];
        out[j] = out.length === 1 ? v : Math.max(0, v);
      }
      y = out;
    }
    if (y[0] > best) { best = y[0]; idx = index; }
  });
  if (idx < 0) throw new Error('模型未返回有效出牌');
  return idx;
}

export function trainedTurn(g: Game, seat: number, model: Policy): Action {
  if (model.mode !== 'both' && model.mode !== g.config.mode) throw new Error('模型玩法不匹配');
  const choices: Candidate[] = [];
  const action = aiTurn(g, seat, 'smart', choices);
  if (action.type === 'discard' && choices.length > 1) {
    action.tile = choices[predict(model, features(g, seat, choices))].tile;
  }
  return action;
}

/** 训练由四家进阶电脑示范，评测只替换一个座位的弃牌决策。 */
export function simulate(seed: number, mode: Mode, seat = -1, model?: Policy) {
  const g = new Game({ seed, dealer: 0, config: { mode } });
  g.startHand();
  const samples: Sample[] = [];
  let moves = 0;
  while (!g.result) {
    if (++moves > 2000) throw new Error('牌局未结束 ' + seed);
    const s = g.pendingSeats()[0];
    if (g.phase !== 'turn' || model) {
      g.act(s, model && seat === s && g.phase === 'turn' ? trainedTurn(g, s, model) : aiDecide(g, s));
      continue;
    }
    const choices: Candidate[] = [];
    const action = aiTurn(g, s, 'smart', choices);
    if (action.type === 'discard' && choices.length > 1) {
      const x = features(g, s, choices);
      samples.push({ x, label: choices.findIndex(c => c.tile === action.tile) });
    }
    g.act(s, action);
  }
  const { total, hu } = g.result;
  if (total.reduce((a, b) => a + b) !== 0) throw new Error('分数不守恒');
  return { samples, total, winner: hu?.winner ?? -1, from: hu?.from ?? -1 };
}
