import { adaptiveDecision, choices, rankChoices, type Adaptive } from './adaptive';
import { choose as chooseV3, createAdvisor, v3 } from './v3';
import extra from './jian-v51.json';

export type { Advice } from './v3';

const model = { ...v3, ...extra } as Adaptive;
let warned = false;

export const { choose, plan, advise } = createAdvisor((g, seat, declined) => {
  if (g.config.mode === 'fanjing') {
    try {
      if (!declined) return adaptiveDecision(g, seat, model).action;
      const discards = choices(g, seat, model).filter(o => o.a.type === 'discard');
      return rankChoices(g, model, discards, chooseV3(g, seat, true)).action;
    } catch (error) {
      if (!warned) console.warn('V5.1 推理失败，本次使用 V3', error);
      warned = true;
    }
  }
  return chooseV3(g, seat, declined);
});
