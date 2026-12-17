import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup() {
  const hits: [number, number][] = [];
  const cancel = vi.fn();
  const param = { value: 0, setTargetAtTime() {}, linearRampToValueAtTime() {},
    setValueAtTime() {}, cancelScheduledValues: cancel };
  const node = { connect() { return node; }, disconnect() {}, gain: param, pan: param,
    threshold: param, knee: param, ratio: param, attack: param, release: param };
  const a = { currentTime: 1, createGain: () => node, createStereoPanner: () => node,
    createWaveShaper: () => node, createDynamicsCompressor: () => node,
    decodeAudioData: async () => ({ duration: 0.86 }),
    createBufferSource: () => ({ ...node, start(t: number, offset?: number) {
      hits.push([Math.round(1000 * t), offset === undefined ? -1 : Math.floor(offset / 0.4 + 0.001)]);
    } }) };
  vi.stubGlobal('localStorage', undefined);
  vi.stubGlobal('AudioContext', class { constructor() { return a; } });
  vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) }));
  const sound = await import('../src/ui/sound');
  sound.unlockAudio();
  await new Promise(resolve => setTimeout(resolve, 0));
  return { a, hits, cancel, ...sound };
}

it('同帧落牌不后移，紧跟的摸牌让出起音，连点不会重叠', async () => {
  const { sfx, a, hits, cancel } = await setup();
  sfx('tile');
  a.currentTime += 0.04;
  sfx('draw');
  sfx('draw');
  sfx('tile');
  expect(hits).toEqual([[1000,0],[1006,1],[1145,6]]);
  a.currentTime = 1.2;
  sfx('draw');
  sfx('tile');
  expect(cancel).toHaveBeenCalledWith(1.2);
  expect(hits.at(-2)?.[0]).toBe(1200);
});

it('吃推拢、碰双击、明杠三段，保持各自节奏', async () => {
  const { sfx, a, hits, gangSound } = await setup();
  sfx('chi');
  a.currentTime++;
  sfx('peng');
  a.currentTime++;
  gangSound('ming');
  expect(hits).toEqual([[1000,5],[1224,0],[2000,0],[2130,2],[3000,7],[3093,0],[3255,1]]);
});

it('胡牌期间摊牌静音，计分一次，静音后无新增声音', async () => {
  const { a, hits, winSound, sfx, snd, setMuted } = await setup();
  winSound(1);
  winSound(1);
  for (const time of [1.02,1.8,2.14]) { a.currentTime = time; sfx('clack'); }
  a.currentTime = 5;
  snd.score();
  snd.score();
  expect(hits).toEqual([[1260,-1],[5000,13]]);
  a.currentTime = 7;
  setMuted(true);
  winSound(1);
  snd.score();
  sfx('tile');
  expect(hits).toHaveLength(2);
});
