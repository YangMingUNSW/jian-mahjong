import { expect, it } from 'vitest';
import { Room } from '../src/room';
import { cycleEffects, getEffects } from '../src/ui/sound';

it('演出音量可以关闭并切回原档位', () => {
  const initial = getEffects();
  const values = new Set<number>();
  for (let i=0; i<4; i++) {
    cycleEffects();
    values.add(getEffects());
  }
  expect(values).toEqual(new Set([0,35,65,100]));
  expect(getEffects()).toBe(initial);
});

it.each(['bojing','fanjing'] as const)('%s 四人审批、隐藏信息、整局和续局', mode => {
  const room = new Room('0', mode);
  const keys = ['0','1','2','3'];
  const update = (key:string,op:string,index=0) => room.update(key,room.version,op,index);
  expect(() => update('0','start')).toThrow();
  room.join('x');
  update('0','reject',1);
  expect(() => update('x','move')).toThrow();
  for (let i=1;i<4;i++) {
    room.join(keys[i]);
    expect(() => update(keys[i],'accept',i+1)).toThrow();
    update('0','accept',i+1);
  }
  expect(() => room.join('extra')).toThrow();
  update('0','start');
  expect(room.view('x')).not.toHaveProperty('players');
  for (let n=0;n<500;n++) {
    const states = keys.map(k => room.view(k));
    const first = states[0];
    if (!('players' in first)) throw Error('未开局');
    if (first.end) {
      expect(first.players.reduce((sum,p)=>sum+p.score,0)).toBe(0);
      update('0','start');
      expect(room.view('0')).toMatchObject({round:2});
      return;
    }
    const seat = states.findIndex(s => 'moves' in s && s.moves.length > 0);
    const state = states[seat];
    if (!state || !('moves' in state)) throw Error('无人可行动');
    expect(state.players.filter(p => p.hand)).toHaveLength(1);
    expect(state.players[seat].hand).toBeDefined();
    expect(state).not.toHaveProperty('wall');
    expect(room.view(keys[seat])).toEqual(state);
    const version = room.version;
    update(keys[seat],'move');
    expect(() => room.update(keys[seat],version,'move',0)).toThrow();
  }
  throw Error('未能结算');
});
