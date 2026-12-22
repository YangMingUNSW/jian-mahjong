import { expect, it } from 'vitest';
import { Game } from '../src/engine/game';
import { kindOf, parseKinds } from '../src/engine/tiles';
import { adaptiveDecision, choices, hitChance, observe, readFeatures, routes, type Adaptive } from '../training/adaptive';
import { adaptiveSample, arena } from '../training/strategy';

const constant=(width:number,count=1)=>[{
  weight:Array.from({length:count},()=>Array(width).fill(0)),bias:Array(count).fill(0)
}];
const v3:Adaptive={version:3,discard:constant(97),win:constant(52),margin:1};
const v5:Adaptive={...v3,generation:5,mode:'fanjing',reader:constant(22,3)};
function ids(hand:string) {
  return parseKinds(hand).map((k,i,arr)=>4*k+arr.slice(0,i).filter(t=>t===k).length);
}
function deal(){
  const g=new Game({seed:9,dealer:0});
  g.startHand();
  g.jing=[32,33];
  return g;
}

it('重新评估小七对与大七对，吃牌后不再追碰碰胡',()=>{
  const g=deal();
  const a=routes(g,ids('11m44p77s1122334z'),4,true);
  const b=routes(g,ids('111m444p777s1122z'),4,true);
  expect(a[1]).toBe(0);
  expect(a[2]).toBeGreaterThan(a[1]);
  expect(b[2]).toBe(0);
  expect(b[1]).toBeGreaterThan(b[2]);
  expect(routes(g,ids('444p777s1122z'),3,false).slice(1)).toEqual([8,8,8,8]);
});

it('三摸估算按不放回抽牌计算，不能把死张算成活张',()=>{
  expect(hitChance(10,2,3)).toBeCloseTo(1-8/10*7/9*6/8);
  expect(hitChance(10,0,3)).toBe(0);
  expect(hitChance(10,8,0)).toBe(0);
  expect(hitChance(10,10,1)).toBe(1);
});

it('V5 仅读取公开信息，切换玩法必须切换权重',()=>{
  const g=deal(), left=g.unseenCounts(0);
  const before=choices(g,0,v5);
  g.wall.reverse();
  g.players[1].hand=[];
  observe(g,[{type:'draw',seat:2,tile:1,fromBack:false}]);
  expect(choices(g,0,v5)).toEqual(before);
  expect(before.filter(o=>o.a.type==='discard')).toHaveLength(new Set(g.players[0].hand.map(kindOf)).size);
  const features=readFeatures(g,0,2,0,left);
  observe(g,[{type:'discard',seat:2,tile:1,bo:false}]);
  expect(readFeatures(g,0,2,0,left)).not.toEqual(features);
  expect(()=>choices(g,0,{...v5,mode:'bojing'})).toThrow('mode mismatch');
  expect(choices(g,0,v3)[0].x.length+7).toBe(before[0].x.length);
});

it('V5 可以放弃已有听口，关闭改口对照时保留原听口',()=>{
  const g=deal();
  g.players[0].hand=ids('11m44p77s11223345z');
  g.lastDrawn=g.players[0].hand.at(-1)!;
  const list=choices(g,0,v5);
  const model={...v5,routes:constant(list[0].x.length)};
  const before=adaptiveDecision(g,0,model,list);
  expect(before.action.type).toBe('discard');
  const target=list.find(o=>o.a.type==='discard'&&!o.waits.length)!;
  // A synthetic scorer that forces a specific otherwise unattractive discard.
  if(target.a.type!=='discard') throw Error('No discard');
  model.routes[0].weight[0][target.x.length-7-34+kindOf(target.a.tile)]=-100;
  expect(adaptiveDecision(g,0,model,list).action).toEqual(target.a);
  expect(adaptiveDecision(g,0,{...model,ablation:'rewait'},list).action).toEqual(before.action);
});

it('V5 训练有可复现的多条后续牌路，同模型四座轮换为零和',()=>{
  const rows=adaptiveSample(115,'fanjing',v3,v5);
  expect(rows.some(r=>r[9]===3)).toBe(true);
  expect(adaptiveSample(115,'fanjing',v3,v5)).toEqual(rows);
  const model={...v5,routes:constant(choices(deal(),0,v5)[0].x.length)};
  expect(arena(116,'fanjing',model,model).reduce((n,r)=>n+r[0],0)).toBe(0);
});

const fan51:Adaptive={...v5,generation:5.1,reader:constant(34,3),routes:constant(118)};

it('V5.1 只接受上下翻精，明牌和弃牌历史与暗手严格分开',()=>{
  const g=deal();
  const initial=choices(g,0,fan51);
  expect(initial.every(o=>o.x.length===118&&o.x.every(Number.isFinite))).toBe(true);
  const before=readFeatures(g,0,1,2,g.unseenCounts(0),true);
  expect(before).toHaveLength(34);
  observe(g,[{type:'discard',seat:1,tile:8,bo:false}]);
  expect(readFeatures(g,0,1,2,g.unseenCounts(0),true).slice(22)).not.toEqual(before.slice(22));
  g.players[2].hand=[];
  g.wall.reverse();
  expect(choices(g,0,fan51)).toEqual(initial);
  expect(()=>adaptiveSample(80,'bojing',v3,fan51)).toThrow('requires fanjing');
  const bo=new Game({seed:9,dealer:0,config:{mode:'bojing'}});
  bo.startHand();
  expect(()=>choices(bo,0,fan51)).toThrow('requires fanjing');
});

it('V5.1 四阶段采样格式相同，结算对照保留多条后续牌路',()=>{
  const paths=new Set();
  for(const lesson of ['basic','pivot','defense','mixed'] as const) {
    const rows=adaptiveSample(115,'fanjing',v3,{...fan51,lesson});
    expect(rows.length).toBeGreaterThan(0);
    for(const row of rows) {
      expect(row[0]).toHaveLength(118);
      expect(row[1]).toHaveLength(118);
      expect(Number.isFinite(row[2])).toBe(true);
      for(const [x,y] of row[3] as number[][][]) {
        expect(x).toHaveLength(34);
        expect(y).toHaveLength(3);
      }
      paths.add(row[9]);
    }
  }
  expect(paths.has(5)).toBe(true);
  expect(paths.has(8)).toBe(true);
});
