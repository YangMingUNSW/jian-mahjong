import { describe, expect, it } from 'vitest';
import { chongGuan, HuFactors, huPay, payDelta, settleGang, settleJing, settleJingGang } from '../src/engine/scoring';

// 座位 0 东（庄）、1 南、2 西、3 北；例子对应 docs/scoring.md 第 4 节和 docs/bojing.md 第 4 节

const f = (x: Partial<HuFactors>): HuFactors => ({
  winner: 0, from: null, dealer: 0, base: 1, deguo: false, jingDiao: false, gangKai: false,
  qiangGang: false, tianHu: false, diHu: false, boZheng: 0, boFu: 0, ...x,
});

describe('冲关表', () => {
  it('5→10 … 10→70', () => {
    expect([4, 5, 6, 7, 8, 9, 10].map(chongGuan)).toEqual([4, 10, 18, 28, 40, 54, 70]);
  });
});

describe('scoring.md 的例子', () => {
  it('例 1：上精分，冲关', () => {
    expect(settleJing([5, 1, 0, 0]).delta).toEqual([29, -7, -11, -11]);
  });
  it('例 2：下精分，霸王', () => {
    const s = settleJing([0, 4, 0, 0]);
    expect(s.bawang).toBe(1);
    expect(s.delta).toEqual([-8, 24, -8, -8]);
  });
  it('例 3：包冲关', () => {
    expect(settleJing([0, 5, 1, 0], [-1, 0, -1, -1]).delta).toEqual([-31, 29, 3, -1]);
  });
  it('例 4：闲家自摸', () => {
    const pay = huPay(f({ winner: 1, base: 2 }), 200);
    expect(pay).toEqual([8, 0, 4, 4]);
    expect(payDelta(pay, 1)).toEqual([-8, 16, -4, -4]);
  });
  it('例 5：庄家胡点炮，德国', () => {
    const pay = huPay(f({ winner: 0, from: 2, deguo: true }), 200);
    expect(pay).toEqual([0, 9, 13, 9]);
    expect(payDelta(pay, 0)[0]).toBe(31);
  });
  it('例 6：杠分', () => {
    expect(settleGang([0, 2, 0, 1])).toEqual([-3, 5, -3, 1]);
  });
  it('例 7：明杠精', () => {
    expect(settleJingGang([2], 0)).toEqual([-20, -10, 40, -10]);
    expect(settleJingGang([0], 0)).toEqual([60, -20, -20, -20]);
    expect(chongGuan(8)).toBe(40);
  });
});

describe('bojing.md 的例子', () => {
  it('例 1：闲家自摸，博过副精', () => {
    const pay = huPay(f({ winner: 1, base: 2, boFu: 1 }), 200);
    expect(pay).toEqual([16, 0, 8, 8]);
    expect(payDelta(pay, 1)).toEqual([-16, 32, -8, -8]);
  });
  it('例 2：庄家胡点炮，德国，博过正精', () => {
    const pay = huPay(f({ winner: 0, from: 2, deguo: true, boZheng: 1 }), 200);
    expect(pay).toEqual([0, 21, 37, 21]);
    expect(payDelta(pay, 0)[0]).toBe(79);
  });
  it('例 3：连乘', () => {
    const pay = huPay(f({ winner: 1, boZheng: 2 }), 200);
    expect(pay).toEqual([64, 0, 32, 32]);
    expect(payDelta(pay, 1)).toEqual([-64, 128, -32, -32]);
  });
  it('例 4：封顶', () => {
    const x = f({ base: 4, deguo: true, boZheng: 1, boFu: 1 });
    expect(huPay(x, 0)).toEqual([0, 261, 261, 261]);
    expect(huPay(x, 200)).toEqual([0, 200, 200, 200]);
  });
});

describe('其他', () => {
  it('天胡地胡固定 20，精钓 40', () => {
    expect(huPay(f({ tianHu: true }), 200)).toEqual([0, 20, 20, 20]);
    expect(huPay(f({ winner: 2, diHu: true, jingDiao: true }), 200)).toEqual([40, 40, 0, 40]);
  });
});
