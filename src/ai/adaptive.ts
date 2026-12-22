import { publicHistory } from '../engine/publicHistory';
import type { Action, Game } from '../engine/game';
import { kindOf, isHonorKind, suitOf } from '../engine/tiles';
import { shanten } from '../engine/hand';
import { bestDiscard, type Candidate } from './ai';
import { decide, jingRisk, type Strategy } from './strategy';

type Layers = Strategy['win'];
export type Adaptive = Strategy & { reader?: Layers; routes?: Layers; generation?: number;
  lesson?: 'basic' | 'pivot' | 'defense' | 'mixed'; mode?: Game["config"]["mode"]; ablation?: "reader" | "rewait"; calibration?: [number[],number[]] };
// 牌型距离按还需换入几张到听牌估计，8 表示该方向已不合法。
// 大七对分别尝试每种将，剩余选能保留最多牌的刻子。四张相同可做一刻加将的一张。
export function routes(g: Game, hand: number[], slots: number, allPeng: boolean) {
  const {c,w} = g.split(hand);
  const normal = shanten(c,w,slots,false);
  const counts = c.filter(n => n).sort((a,b) => b-a);
  let big = 8;
  if (allPeng) {
    let best = 0;
    for (const pair of [0,...new Set(counts)]) {
      let keep = Math.min(pair,2), left = slots, skip = pair > 0;
      for (const n of counts) {
        if (!left) break;
        if (skip && n===pair) {skip=false; continue;}
        keep+=Math.min(n,3);
        left--;
      }
      if (pair===4 && slots>0) {
        const others=counts.slice(1,slots).reduce((v,n)=>v+Math.min(3,n),0);
        keep=Math.max(keep,others+4);
      }
      best=Math.max(best,keep);
    }
    big=slots*3+1-w-best;
  }
  if (slots!==4) return [normal,8,big,8,8];
  const pairs=counts.reduce((n,k)=>n+(k>>1),0);
  const singles=counts.filter(n=>n%2).length;
  const small=13-w-2*pairs-Math.min(7-pairs,singles);
  let spread=0;
  for (let start=0;start<27;start+=9) {
    for (let k=start;k<start+9;k++) if (c[k]) {spread++; k+=2;}
  }
  const honors=c.slice(27).filter(Boolean).length;
  const natural=new Set(hand.map(kindOf).filter(isHonorKind)).size;
  const seven=13-natural-Math.min(7,spread+w-(natural-honors));
  return [normal,small,big,13-w-spread-honors,seven];
}

export function forward(layers: Layers, input: number[]) {
  let x=input;
  for (let l=0;l<layers.length;l++) {
    const {weight,bias}=layers[l];
    const next=bias.slice();
    for (let j=0;j<next.length;j++) {
      const row=weight[j];
      if (row.length!==x.length) throw Error('V4 feature size mismatch');
      let v=next[j];
      for (let i=0;i<x.length;i++) v+=row[i]*x[i];
      next[j]=l===layers.length-1 ? v : Math.max(0,v);
    }
    x=next;
  }
  if (!x.every(Number.isFinite)) throw Error('Nonfinite prediction');
  return x;
}

const nearby=(k:number,t:number)=>!isHonorKind(k) && suitOf(k)===suitOf(t) && Math.abs(k-t)<=2;
export function readFeatures(g:Game, seat:number, target:number, k:number, left:number[], extended=false) {
  const p=g.players[target];
  const stages=[0,0,0], seenSuit=[0,0,0];
  let sinceSuit=0, afterSuit=0, honors=0, calls=0;
  let total=0, suit=0, same=0, local=0, recent=0, runs=0, call=0, after=0;
  for (const e of publicHistory(g)) {
    if (e.seat!==target) continue;
    if (e.call) {
      call+=e.tiles.filter(t=>t===k||nearby(k,t)).length;
      after=0; afterSuit=0; calls++;
    } else {
      if (extended) {
        const phase=Math.min(2,Math.floor(total/6));
        const matching=suitOf(k)===suitOf(e.kind);
        stages[phase]++;
        if (matching) {seenSuit[phase]++; sinceSuit=0; afterSuit++;}
        else sinceSuit++;
        if (isHonorKind(e.kind)) honors++;
      }
      total++; after++;
      suit+=Number(suitOf(k)===suitOf(e.kind));
      same+=Number(e.kind===k);
      local+=Number(nearby(k,e.kind));
      recent=recent*.7+Number(e.kind===k);
      runs=runs*.75+Number(nearby(k,e.kind));
    }
  }
  const x=[+(g.config.mode==='bojing'),g.wall.length/81,+(target===g.dealer),
    ((target-seat+4)%4)/3,p.melds.length/4,p.boZheng,p.boFu,total/20,after/15,suit/8,
    same/4,local/6,recent,runs/4,call/6,left[k]/4,+isHonorKind(k),+g.isWildKind(k),
    ...[-2,-1,1,2].map(d=>nearby(k,k+d)?(left[k+d]??0)/4:0)];
  if (extended) {
    const exposed=p.melds.filter(m=>m.type!=='angang');
    x.push(...seenSuit.map((n,i)=>n/Math.max(1,stages[i])), Math.min(1,sinceSuit/10),
      afterSuit/Math.max(1,after), honors/Math.max(1,total), calls/4,
      exposed.filter(m=>m.type==='chi').length/4,
      exposed.filter(m=>m.type!=='chi').length/4,
      exposed.filter(m=>m.tiles.some(t=>suitOf(kindOf(t))===suitOf(k))).length/4,
      +(g.jing[0]===k),+(g.jing[1]===k));
  }
  return x;
}

const types=['discard','chi','peng','minggang','angang','bugang','pass','hu','zimo'];
function actions(g:Game,s:number) {
  const list:Action[]=[];
  if (g.phase==='turn') {
    const o=g.turnOptions();
    const seen=new Set<number>();
    for (const tile of g.players[s].hand) {
      if (!seen.has(kindOf(tile))) list.push({type:'discard',tile});
      seen.add(kindOf(tile));
    }
    for (const type of ['angang','bugang'] as const) for (const kind of o[type]) list.push({type,kind});
    if (o.canZimo) list.push({type:'zimo'});
  } else {
    const o=g.claimOptionsFor(s)!;
    list.push({type:'pass'});
    if (o.canHu) list.push({type:'hu'});
    if (o.canPeng) list.push({type:'peng'});
    if (o.canGang) list.push({type:'minggang'});
    for (const kinds of o.chi) list.push({type:'chi',kinds});
  }
  return list;
}

// 从本人可见余牌估算接下来最多三次自摸的命中率。其他人可能提前胡牌，
// 所以这里只作为特征，训练标签仍来自完整对局。不会读取实际牌墙内容。
export function hitChance(unseen:number, outs:number, draws:number) {
  let miss=1;
  for (let i=0;i<Math.min(unseen,draws);i++) {
    miss*=Math.max(0,1-outs/(unseen-i));
  }
  return 1-miss;
}

function switchCost(g:Game, ref:Choice, opt:Choice, retreat:number) {
  const late=1-Math.min(1,g.wall.length/36);
  const bo=g.config.mode==='bojing';
  const refWin=ref.a.type==='hu'||ref.a.type==='zimo';
  const lostWait=ref.waits.length>0 && opt.a.type==='discard' && !opt.waits.length;
  // A live, valuable wait and a guaranteed win cost more to abandon late in a hand.
  // A dead wait is never protected. A credible reduction in ron risk offsets some cost.
  const cost=(bo ? .85 : 1.05) + retreat*(1.1+late)
    + (lostWait ? (1+late)*Math.min(6,ref.drawValue+.25*ref.supply) : 0)
    + (refWin ? 3+ref.winValue*(.35+.55*late) : 0)
    + (opt.a.type==='discard'&&ref.a.type==='discard'
      ? Math.max(0,ref.drawValue-opt.drawValue)*.5 : .6);
  const danger=opt.a.type==='discard'&&ref.a.type==='discard'
    ? Math.max(-1.5,Math.min(1.5,(opt.risk-ref.risk)*(bo?45:20))) : 0;
  return Math.max(.25,cost+danger);
}

export interface Choice { a:Action; x:number[]; distance:number[]; waits:number[]; risk:number; supply:number; drawValue:number; winValue:number }
export function choices(g:Game, s:number, model:Adaptive) {
  const extended=model.generation===5.1;
  const v5=extended || model.generation===5;
  if (extended && g.config.mode!=='fanjing') throw Error('V5.1 requires fanjing');
  if (v5 && model.mode!==g.config.mode) throw Error('V5 mode mismatch');
  const p=g.players[s], left=g.unseenCounts(s), slots=4-p.melds.length;
  const claim=g.claimOptionsFor(s);
  const cards:Candidate[]=[];
  if (!claim) bestDiscard(g,p,p.hand,slots,s,'smart',cards);
  const odds=new Map<number,number[]>();
  function predict(k:number) {
    if (k<0 || !model.reader || model.ablation==='reader') return [0,0,0,0];
    const cached=odds.get(k);
    if (cached) return cached;
    const opponents=[1,2,3].map(d=>forward(model.reader!,readFeatures(g,s,(s+d)%4,k,left,extended))
      .map(v=>1/(1+Math.exp(-v))));
    const cal=model.calibration;
    if (cal) for (const row of opponents) {
      for (let i=0;i<3;i++) row[i]=Math.max(0,Math.min(1,cal[0][i]*row[i]+cal[1][i]));
    }
    if (v5 && g.config.mode==='bojing') opponents.forEach((row,i)=>{
      const q=g.players[(s+i+1)%4];
      if (g.isWildKind(k) || (!q.boZheng&&!q.boFu&&g.config.noBoJing!=='any')) row[2]=0;
    });
    const result=[0,1,2].map(i=>Math.max(...opponents.map(a=>a[i])));
    result.push(opponents.reduce((n,row)=>n+row[1],0)/3);
    odds.set(k,result);
    return result;
  }
  const hu=g.previewHu(s,claim??undefined);
  const value=hu?.pay.reduce((n,v)=>n+v,0)??0;
  return actions(g,s).map((a):Choice=>{
    let remaining=p.hand.slice(), groups=slots;
    const k=a.type==='discard'?kindOf(a.tile):'kind' in a?a.kind:claim?kindOf(claim.tile):-1;
    const take=a.type==='chi'?a.kinds:a.type==='peng'?[k,k]:a.type==='minggang'?[k,k,k]:
      a.type==='angang'?[k,k,k,k]:a.type==='bugang'||a.type==='discard'?[k]:[];
    for (const t of take) remaining.splice(remaining.findIndex(id=>kindOf(id)===t),1);
    if (['chi','peng','minggang','angang'].includes(a.type)) groups--;
    const allPeng=a.type!=='chi' && p.melds.every(m=>m.type!=='chi');
    const lines=routes(g,remaining,groups,allPeng);
    const sh=Math.min(...lines);
    const card=a.type==='discard'?cards.find(c=>c.tile===a.tile):undefined;
    const waits=a.type==='discard' && card?.shanten===0 ? g.tingFor(s,a.tile)?.waits??[]:
      v5 && a.type==='pass' ? g.tingFor(s)?.waits??[]:[];
    const alive=waits.filter(w=>w.left>0 && (w.zimo||w.dianpao));
    const supply=alive.reduce((n,w)=>n+w.left,0);
    const demand=alive.reduce((n,w)=>n+predict(w.kind)[3]*w.left,0)/Math.max(1,supply);
    const risk=jingRisk(g,s,a.type==='discard'?a.tile:null);
    const pressure=predict(k);
    const {c,w}=g.split(remaining);
    const naturalPairs=c.filter(n=>n===2).length, triples=c.filter(n=>n>=3).length;
    const tripSupply=c.reduce((n,v,i)=>n+(v===2?left[i]:0),0);
    const blocked=c.filter((v,i)=>v===2&&!left[i]).length;
    const x=[
      ...types.map(t=>+(t===a.type)),+(g.config.mode==='bojing'),g.wall.length/81,+(s===g.dealer),
      p.boZheng,p.boFu,+p.passedHu,groups/4,w/4,value/60,+(!!claim?.rob),
      ...lines.map(n=>n/6),sh/4,naturalPairs/6,triples/4,tripSupply/12,blocked/4,
      (card?.uke??0)/50,Math.log1p(card?.wait??0)/7,(card?.danger??0)/40,
      alive.length/8,supply/16,demand,+(sh===0&&!supply&&!!card),
      ...pressure,...risk.visible.map(n=>n/5),risk.loss/2,risk.chi/3,+risk.peng,+risk.gang,+risk.bao,risk.drop/10,
      +(k===g.jing[0]),+(k===g.jing[1]),(left[k]??0)/4,
      ...[1,2,3].flatMap(d=>{const q=g.players[(s+d)%4];return [q.boZheng,q.boFu,q.melds.length/4];}),
      ...c.map(n=>n/4),
    ];
    let drawValue=0;
    if (v5) {
      const unseen=left.reduce((n,v)=>n+v,0);
      const draws=Math.min(3,Math.floor(g.wall.length/4));
      const outs=alive.reduce((n,t)=>n+(t.zimo?t.left:0),0);
      const hit=hitChance(unseen,outs,draws);
      const payout=alive.reduce((n,t)=>n+t.left*(t.zimo?.pay.reduce((m,v)=>m+v,0)??0),0);
      drawValue=hit*payout/Math.max(1,outs);
      const ron=alive.reduce((n,t)=>n+(t.dianpao?t.left:0),0);
      x.push(hit,drawValue/30,ron/16,hitChance(unseen,card?.uke??0,draws),
        hit*(1-demand),pressure[2]*(1-g.wall.length/81),+(a.type==='hu'||a.type==='zimo')*value/60);
    }
    if (extended) {
      // Value real scoring opportunities, including natural uses of a jing.
      const premium=[0,0,0,0,0];
      for (const t of alive) {
        const win=t.zimo??t.dianpao!;
        if (win.deguo) premium[0]+=t.left;
        if (win.jingDiao) premium[1]+=t.left;
        if (win.shape==='qixing') premium[2]+=t.left;
        if (win.shape==='xiaoqidui') premium[3]+=t.left;
        if (win.shape==='daqidui') premium[4]+=t.left;
      }
      const own=risk.visible[0], others=risk.visible.slice(1);
      const exposed=others.some(n=>n>0);
      const contested=c.reduce((n,v,i)=>n+(v===2&&left[i]?predict(i)[3]*left[i]:0),0);
      const taken=claim && ['peng','minggang','chi'].includes(a.type) && g.isWildKind(k)
        ? (k===g.jing[0]?2:1) : 0;
      x.push(...premium.map(v=>v/Math.max(1,supply)),+(own>=5),
        +(own>0&&!exposed),+(own>=5&&own-risk.loss<5),+(own<5&&own+taken>=5),
        +(risk.loss>0&&others.some(v=>v<5&&v+risk.loss>=5)),
        contested/Math.max(1,tripSupply),+(!!hu?.deguo),+(!!hu?.jingDiao),
        +(a.type==='discard'&&!!risk.loss&&risk.gang),+(a.type==='pass'&&!!claim?.canHu));
    }
    return {a,x,distance:lines,waits:alive.map(w=>w.kind),risk:pressure[2],supply,drawValue,winValue:value};
  });
}

export function adaptiveDecision(g:Game,s:number,model:Adaptive,all?:Choice[]) {
  const prior=decide(g,s,model);
  if (!model.routes) return prior;
  return rankChoices(g,model,all??choices(g,s,model),prior.action);
}

// 玩家已拒绝自摸时，使用同一套评分，只在可打的牌里选。
export function rankChoices(g:Game,model:Adaptive,list:Choice[],base:Action) {
  const ref=list.find(o=>sameAction(o.a,base));
  if (!ref || !model.routes) throw Error('Missing reference action or route network');
  const refSh=Math.min(...ref.distance);
  let best=ref, gain=0;
  const start=forward(model.routes,ref.x)[0];
  for (const opt of list) {
    if (opt===ref) continue;
    // Soft preference, never discard a legal option because of shanten or ukeire.
    const retreat=Math.max(0,Math.min(...opt.distance)-refSh);
    if (model.ablation==='rewait' && ref.a.type==='discard' && opt.a.type==='discard' &&
        ref.waits.length && opt.waits.join()!==ref.waits.join()) continue;
    let penalty=.45+.55*retreat;
    if (model.generation===5 || model.generation===5.1) {
      penalty=switchCost(g,ref,opt,retreat);
      if (model.generation===5.1 && ref.a.type==='discard' && opt.a.type==='discard') {
        // More freedom early or when the current wait has few live copies.
        const early=Math.min(1,g.wall.length/64);
        const thin=ref.supply<=2 || !ref.waits.length;
        const pivot=opt.distance.some((n,i)=>i>0 && n<=2 && n<ref.distance[i]);
        const safer=opt.risk+.015<ref.risk;
        penalty*=1-early*(thin ? .24 : .08)-(pivot && thin ? .15 : 0)-(safer ? .2 : 0);
      }
    }
    const delta=20*(forward(model.routes,opt.x)[0]-start)-penalty;
    if (delta>gain) {best=opt;gain=delta;}
  }
  return {base,action:best.a,changed:best!==ref};
}

export function sameAction(a:Action,b:Action) {
  return a.type===b.type && (a.type==='discard' ? b.type==='discard' && kindOf(a.tile)===kindOf(b.tile)
    : a.type==='chi' ? b.type==='chi' && a.kinds.join()===b.kinds.join()
    : 'kind' in a ? 'kind' in b && a.kind===b.kind : true);
}
