import { expect, it, vi } from 'vitest';
import { Game } from '../src/engine/game';
import * as v3 from '../src/ai/v3';

it('博精不加载扩展包，上下翻精加载失败后复用 V3', async () => {
  const fail = vi.fn(() => { throw Error('missing chunk'); });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.doMock('../src/ai/advisor', fail);
  try {
    const { loadAdvisor } = await import('../src/ai/loadAdvisor');
    expect((await loadAdvisor('bojing')).choose).toBe(v3.choose);
    expect(fail).not.toHaveBeenCalled();
    expect((await loadAdvisor('fanjing')).plan).toBe(v3.plan);
    expect((await loadAdvisor('fanjing')).advise).toBe(v3.advise);
    expect(fail).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('../src/ai/advisor');
    warn.mockRestore();
  }
});

it('V5.1 推理异常时三种操作都能用 V3 继续', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.doMock('../src/ai/adaptive', () => ({
    adaptiveDecision: () => { throw Error('invalid prediction'); },
  }));
  try {
    const advisor = await import('../src/ai/advisor');
    const g = new Game({seed:1, dealer:0, config:{mode:'fanjing'}});
    g.startHand();
    expect(advisor.choose(g,0)).toEqual(v3.choose(g,0));
    expect(advisor.plan(g,0)).toEqual(v3.plan(g,0));
    expect(advisor.advise(g,0)).toEqual(v3.advise(g,0));
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('../src/ai/adaptive');
    warn.mockRestore();
  }
});
