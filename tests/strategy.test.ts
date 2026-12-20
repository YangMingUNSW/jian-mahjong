import { expect,it } from 'vitest';
import { aiDecide } from '../src/ai/ai';
import { Game } from '../src/engine/game';
import { arena, decide, jingRisk, kongSample, options, sample, type Strategy } from '../training/strategy';

function constant(n:number, bias:number) {
  return [{weight:[Array(n).fill(0)],bias:[bias]}];
}
const policy:Strategy = {version:2,margin:1,win:constant(28,2),discard:constant(73,0)};

it('v2 does not read private cards or future draws', () => {
  const g = new Game({seed:22,dealer:0});
  g.startHand();
  const before = options(g,0);
  expect(before.alternatives.length).toBeGreaterThan(0);
  g.players[1].hand = [];
  g.wall.reverse();
  expect(options(g,0)).toEqual(before);
  expect(decide(g,0,{...policy,discard:constant(73,2)}).changed).toBe(true);
});

it('can decline a discard win or self-draw while respecting the engine', () => {
  const found = new Set<string>();
  for (let seed=1;seed<100 && found.size<2;seed++) {
    const g = new Game({seed,dealer:0});
    g.startHand();
    while (!g.result) {
      const seat = g.pendingSeats()[0];
      const base = aiDecide(g,seat);
      if (base.type==='hu'||base.type==='zimo') {
        const {action} = decide(g,seat,policy);
        expect(action.type).toBe(base.type==='hu'?'pass':'discard');
        expect(decide(g,seat,{...policy,margin:3}).action).toEqual(base);
        found.add(base.type);
        g.act(seat,action);
        break;
      }
      g.act(seat,base);
    }
  }
  expect(found.size).toBe(2);
});

it.each(['bojing','fanjing'] as const)('paired scores and rotated baseline %s', mode => {
  const baseline = {...policy,margin:3};
  const games = arena(111,mode,baseline);
  expect(games.reduce((a,r)=>a+r[0],0)).toBe(0);
  const rows = sample(112,mode,baseline);
  expect(rows.length).toBeGreaterThan(0);
  expect(rows).toEqual(sample(112,mode));
  expect(rows.every(r=>Number.isFinite(r[2]))).toBe(true);
});

it('conservative policy cannot substitute a worse shanten or a dead wait', () => {
  const aggressive = {...policy,discard:constant(73,2)};
  let vetoed = 0;
  for (let seed=0;seed<12;seed++) {
    const g = new Game({seed,dealer:0,config:{mode:'bojing'}});
    g.startHand();
    while (!g.result) {
      const s = g.pendingSeats()[0];
      const {base,alternatives} = options(g,s,2);
      const action = decide(g,s,{...aggressive,conservative:true}).action;
      expect(action).toEqual(alternatives.find(a=>a.eligible)?.action ?? base);
      for (const alt of alternatives) {
        if (!alt.eligible) vetoed++;
        if (alt.head==='discard' && alt.eligible) {
          expect(alt.x[43]).toBeLessThanOrEqual(alt.x[19]);
          if (alt.x[43]===0 && alt.x[19]===0) expect(alt.x[47]).toBeGreaterThan(0);
        }
      }
      g.act(s,base);
    }
  }
  expect(vetoed).toBeGreaterThan(0);
});

it('v3 distinguishes a wild transfer from an unclaimed discard and tracks visible exposure', () => {
  const g = new Game({seed:6,dealer:0});
  g.startHand();
  g.jing=[4,5];
  g.lowerTile=19;
  g.upperTile=100;
  g.players[0].hand=[16,17,20]; // five points before the transfer
  g.players[1].river=[18,21];
  const risk = jingRisk(g,0,16);
  expect(risk).toMatchObject({visible:[5,3,0,0],loss:2,drop:7,bao:true,peng:false,gang:false});
  expect(risk.chi).toBeGreaterThan(0);
  expect(jingRisk(g,0,null).drop).toBe(0);
  g.config.mode='bojing';
  g.players[1].river=[];
  expect(jingRisk(g,0,20)).toMatchObject({chi:0,canRon:false,peng:true,gang:true,bao:false});
  g.wall=[];
  expect(jingRisk(g,0,20).gang).toBe(false);
});

it.each(['bojing','fanjing'] as const)('targeted %s hands actually resolve a wild open kong', mode => {
  const rows = kongSample(0,mode);
  expect(rows.some(row => row.slice(4).includes('minggang'))).toBe(true);
  expect(rows.every(row => row[1].length===97 && Number.isFinite(row[2]))).toBe(true);
});
