import type { Action } from './engine/game';
import type { Advice } from './ai/advisor';

interface Controls {
  readonly takeover: boolean;
  readonly watchDelay: number;
  onControlChange?: () => void;
  previewAction(advice: Advice): void;
}

// 每次切换使上一套按钮、加载中的模型和定时器失效。只有最终选定的动作交给引擎。
export function playerDecision(
  controls: Controls,
  manual: (done: (a: Action) => void) => void,
  plan: () => Promise<{ action: Action; advice: Advice }>,
  clear: () => void,
  unavailable: () => void,
): Promise<Action> {
  return new Promise(resolve => {
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function reset() {
      revision++;
      clearTimeout(timer);
      clear();
    }
    function start() {
      const current = revision;
      const done = (a: Action) => {
        if (current !== revision) return;
        controls.onControlChange = undefined;
        reset();
        resolve(a);
      };
      if (!controls.takeover) {
        manual(done);
        return;
      }
      plan().then(({ action, advice }) => {
        if (current !== revision) return;
        controls.previewAction(advice);
        timer = setTimeout(() => done(action), controls.watchDelay);
      }).catch(() => {
        if (current === revision) unavailable();
      });
    }
    controls.onControlChange = () => {
      reset();
      start();
    };
    start();
  });
}
