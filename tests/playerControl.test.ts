import { afterEach, expect, it, vi } from 'vitest';
import { playerDecision } from '../src/playerControl';
import type { Action } from '../src/engine/game';

afterEach(() => { vi.useRealTimers(); });

const planned = { action: {type:'discard', tile:8} as Action, advice:{title:'打 3万',tile:8} };

function setup(auto: boolean, load = async () => planned) {
  vi.useFakeTimers();
  const controls = {
    takeover: auto,
    watchDelay: 1500,
    onControlChange: undefined as (() => void) | undefined,
    previewAction: vi.fn(),
  };
  const toggle = () => {
    controls.takeover = !controls.takeover;
    controls.onControlChange?.();
  };
  const buttons: ((action: Action) => void)[] = [];
  const clear = vi.fn();
  const pending = playerDecision(controls, done => buttons.push(done), load, clear, toggle);
  return { controls, pending, buttons, toggle, clear };
}

it('接管后原按钮失效，先预览再打出同一张牌', async () => {
  const { pending, buttons, toggle, controls, clear } = setup(false);
  toggle();
  buttons[0]({type:'pass'});
  await vi.advanceTimersByTimeAsync(1499);
  expect(controls.previewAction).toHaveBeenCalledWith(planned.advice);
  expect(clear).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual(planned.action);
  expect(controls.onControlChange).toBeUndefined();
});

it('抬牌时取消，原定出牌作废，玩家可改打别的牌', async () => {
  const { pending, buttons, toggle, controls } = setup(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(controls.previewAction).toHaveBeenCalledOnce();
  toggle();
  await vi.advanceTimersByTimeAsync(3000);
  buttons[0]({type:'discard',tile:3});
  expect(await pending).toEqual({type:'discard',tile:3});
});

it('模型加载期间切换多次，旧结果不覆盖新决定', async () => {
  let release!: (v: typeof planned) => void;
  const delayed = new Promise<typeof planned>(resolve => { release = resolve; });
  const load = vi.fn().mockReturnValueOnce(delayed)
    .mockResolvedValue({action:{type:'hu'}, advice:{title:'胡牌'}});
  const { pending, controls, toggle } = setup(true,load);
  toggle();
  toggle();
  release(planned);
  await vi.advanceTimersByTimeAsync(1500);
  expect(controls.previewAction).toHaveBeenCalledOnce();
  expect(await pending).toEqual({type:'hu'});
});

it('模型不可用时交还控制权，不能偷偷切换成其他电脑', async () => {
  const { controls, buttons, pending } = setup(true,async () => { throw Error('offline'); });
  await vi.advanceTimersByTimeAsync(0);
  expect(controls.takeover).toBe(false);
  buttons[0]({type:'peng'});
  expect(await pending).toEqual({type:'peng'});
});
