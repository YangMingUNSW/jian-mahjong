import { afterEach, expect, it, vi } from 'vitest';
import { CONTACT_MS, DISCARD_MS, discardMotion } from '../src/ui/motion';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('出牌在交出操作权前触桌，回弹时不滑动，最后落稳', () => {
  expect(CONTACT_MS).toBeLessThan(DISCARD_MS);
  expect(discardMotion(0)).toMatchObject({ travel: 0, turn: 0, lift: 0, landed: false });
  expect(discardMotion((CONTACT_MS - 1) / DISCARD_MS).landed).toBe(false);
  const flat = { travel: 1, turn: 1, lift: 0, rock: 0, landed: true };
  expect(discardMotion(CONTACT_MS / DISCARD_MS)).toEqual(flat);
  const rebound = discardMotion((CONTACT_MS + DISCARD_MS) / (2 * DISCARD_MS));
  expect(rebound.rock).toBeGreaterThan(0);
  expect(rebound.travel).toBe(1);
  expect(discardMotion(1)).toEqual(flat);
});

it('拖到零后刷新仍静音，取消静音恢复上一次的非零音量', async () => {
  const prefs = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: prefs.get.bind(prefs), setItem: prefs.set.bind(prefs) });
  const sound = await import('../src/ui/sound');
  sound.setVolume(35);
  sound.setVolume(0);
  vi.resetModules();
  const restored = await import('../src/ui/sound');
  expect(restored.isMuted()).toBe(true);
  expect(restored.getVolume()).toBe(0);
  restored.setMuted(false);
  expect(restored.getVolume()).toBe(35);
});

it('存储不可用时仍能从静音调回正常音量，并限制异常输入', async () => {
  vi.stubGlobal('localStorage', undefined);
  const sound = await import('../src/ui/sound');
  sound.setMuted(true);
  sound.setVolume(110);
  expect(sound.isMuted()).toBe(false);
  expect(sound.getVolume()).toBe(100);
  sound.setVolume(NaN);
  expect(sound.getVolume()).toBe(100);
});
