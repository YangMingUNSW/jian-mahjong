import { describe, expect, it } from 'vitest';
import {
  chiOptions, isJingDiaoReady, isPengPengWin, isSevenPairs, isStdWin, shanten, thirteenLan, winOptions,
} from '../src/engine/hand';
import { countKinds, parseKinds } from '../src/engine/tiles';

const c = (s: string) => countKinds(parseKinds(s));
const K = (s: string) => parseKinds(s)[0];

describe('标准型', () => {
  it('四副加将', () => {
    expect(isStdWin(c('123m456s789p234m11z'), 0, 4)).toBe(true);
    expect(isStdWin(c('123m456s789p234m12z'), 0, 4)).toBe(false);
  });
  it('字牌顺子：任意三张风牌、中发白', () => {
    expect(isStdWin(c('123m456s789p123z55z'), 0, 4)).toBe(true);
    expect(isStdWin(c('123m456s789p124z55z'), 0, 4)).toBe(true);
    expect(isStdWin(c('123m456s789p567z11z'), 0, 4)).toBe(true);
    expect(isStdWin(c('123m456s789p125z66z'), 0, 4)).toBe(false);
  });
  it('精补缺', () => {
    expect(isStdWin(c('123m456s789p12z55z'), 1, 4)).toBe(true);
    expect(isStdWin(c('123m456s789p12z56z'), 1, 4)).toBe(false);
    expect(isStdWin(c('13m456s789p55z'), 1, 3)).toBe(true);
  });
});

describe('特殊牌型', () => {
  it('小七对', () => {
    expect(isSevenPairs(c('1122m3344s5566p77z'), 0)).toBe(true);
    expect(isSevenPairs(c('1122m3344s5566p7z'), 1)).toBe(true);
    expect(isSevenPairs(c('1111m3344s5566p77z'), 0)).toBe(true);
  });
  it('大七对', () => {
    expect(isPengPengWin(c('111m222s333p444z55z'), 0, 4)).toBe(true);
    expect(isPengPengWin(c('111m222s333p44z55z'), 1, 4)).toBe(true);
    expect(isPengPengWin(c('123m222s333p444z55z'), 0, 4)).toBe(false);
  });
  it('十三烂、七星十三烂', () => {
    expect(thirteenLan(c('147m258s369p12345z'), 0)).toBe(1);
    expect(thirteenLan(c('147m25s36p1234567z'), 0)).toBe(2);
    expect(thirteenLan(c('124m258s369p12345z'), 0)).toBe(0);
    expect(thirteenLan(c('147m258s369p1234z'), 1)).toBe(1);
    // 七星的字牌不能用精补
    expect(thirteenLan(c('147m25s36p123456z'), 1)).toBe(1);
  });
});

describe('精钓', () => {
  it('拿掉一张精其余成型', () => {
    expect(isJingDiaoReady(c('123m456s789p234m'), 1, 4)).toBe(true);
    expect(isJingDiaoReady(c('1122m3344s5566p'), 1, 4)).toBe(true);
    expect(isJingDiaoReady(c('123m456s789p23m5z'), 1, 4)).toBe(false);
    expect(isJingDiaoReady(c('123m456s789p2345m'), 0, 4)).toBe(false);
  });
});

describe('牌型和德国', () => {
  it('没用精是德国', () => {
    const k = parseKinds('123m456s789p234m11z');
    expect(winOptions(k, k.map(() => false), 4, true, false))
      .toContainEqual({ shape: 'pinghu', deguo: true });
  });
  it('精当万能就不是德国', () => {
    const k = [...parseKinds('123m456s789p234m1z'), K('9s')];
    const opts = winOptions(k, k.map((_, i) => i === 13), 4, true, false);
    expect(opts).toContainEqual({ shape: 'pinghu', deguo: false });
  });
  it('精按本牌用也算德国', () => {
    // 9s 是精，但刚好凑成 789s
    const k = parseKinds('123m456s789s234p11z');
    const opts = winOptions(k, k.map(x => x === K('9s')), 4, true, false);
    expect(opts).toContainEqual({ shape: 'pinghu', deguo: true });
  });
  it('精本身是字牌时可以当七星的字牌', () => {
    const k = parseKinds('147m25s36p1234567z');
    const opts = winOptions(k, k.map(x => x === K('1z')), 4, true, false);
    expect(opts.map(o => o.shape)).toContain('qixing');
  });
});

describe('向听数', () => {
  it('听牌为 0，一向听为 1', () => {
    expect(shanten(c('123m456s789p234m1z'), 0, 4, true)).toBe(0);
    expect(shanten(c('123m456s789p23m1z'), 0, 4, true)).toBe(1);
    expect(shanten(c('123m456s789p23m5z'), 1, 4, true)).toBe(0);
  });
  it('七对、十三烂也算', () => {
    expect(shanten(c('1122m3344s5566p7z'), 0, 4, true)).toBe(0);
    expect(shanten(c('147m258s369p1234z'), 0, 4, true)).toBe(0);
  });
});

describe('吃', () => {
  it('数牌和风牌', () => {
    expect(chiOptions(parseKinds('45m'), K('3m'))).toEqual([[K('4m'), K('5m')]]);
    expect(chiOptions(parseKinds('124z'), K('3z'))).toHaveLength(3);
    expect(chiOptions(parseKinds('67z'), K('5z'))).toEqual([[K('6z'), K('7z')]]);
  });
});
