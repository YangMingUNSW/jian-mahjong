import { aiDecide, aiTurn, bestDiscard, type Candidate } from './ai';
import { Game, type Action } from '../engine/game';
import { chiOptions } from '../engine/hand';
import { chongGuan } from '../engine/scoring';
import { kindOf } from '../engine/tiles';
import { features } from './features';

type Layers = {weight: number[][]; bias: number[]}[];

export interface Strategy {
  version: 2 | 3;
  discard: Layers;
  win: Layers;
  margin: number;
  conservative?: boolean;
}

interface Option {
  head: 'win' | 'discard';
  action: Action;
  x: number[];
  eligible: boolean;
}

// Visible lower-jing ownership. Opponents' concealed kongs and hands stay private.
// Possibility flags are upper bounds, not claims that somebody holds those tiles.
export function jingRisk(g: Game, s: number, tile: number | null) {
  const k = tile === null ? -1 : kindOf(tile);
  const unit = (v:number) => v === g.jing[0] ? 2 : v === g.jing[1] ? 1 : 0;
  const loss = unit(k);
  const visible = [0,1,2,3].map(d => {
    const p = g.players[(s+d)%4];
    const melds = p.melds.flatMap(m => d && m.type === 'angang' ? [] : m.tiles);
    return [...(d ? [] : p.hand), ...p.river, ...melds].reduce((n,t)=>n+unit(kindOf(t)),0);
  });
  const own = visible[0];
  const unseen = g.unseenCounts(s);
  const left = loss ? unseen[k] : 0;
  const canRon = !!loss && g.config.mode==='fanjing';
  const chi = canRon ? chiOptions(unseen.flatMap((n,i)=>n ? [i] : []),k).length : 0;
  return {visible, loss, left, chi, canRon, peng:left>=2, gang:left>=3 && !!g.wall.length,
    drop: chongGuan(own)-chongGuan(own-loss),
    bao: !!chi && g.config.baoChongGuan && visible[1]<5 && visible[1]+loss>=5};
}

function riskFeatures(g:Game,s:number,a:Action) {
  const r = jingRisk(g,s,a.type==='discard' ? a.tile : null);
  return [...r.visible.map(n=>n/5), r.loss/2, r.left/3, r.chi/3, +r.canRon,
    +r.peng, +r.gang, r.drop/10, +r.bao];
}

/** Only own cards and public information. No access to other players' pending responses. */
export function options(g: Game, s: number, version: 2 | 3 = 3) {
  const p = g.players[s], cards: Candidate[] = [];
  const base = g.phase === 'turn' ? aiTurn(g, s, 'smart', cards) : aiDecide(g, s);
  const alternatives: Option[] = [];
  const common = [Number(g.config.mode === 'bojing'), g.wall.length / 81, Number(s === g.dealer),
    p.boZheng, p.boFu, Number(p.passedHu), p.melds.length / 4,
    ...[1, 2, 3].flatMap(d => {
      const q = g.players[(s + d) % 4];
      return [q.boZheng, q.boFu, q.melds.length / 4, q.river.length / 20];
    })];
  if (base.type === 'hu' || base.type === 'zimo') {
    const claim = g.claimOptionsFor(s) ?? undefined;
    const hu = g.previewHu(s, claim)!;
    const tile = claim ? null : bestDiscard(g, p, p.hand, 4 - p.melds.length, s, 'smart').tile;
    const waits = g.tingFor(s, tile)?.waits ?? [];
    const points = (pay?: number[]) => pay?.reduce((a,b) => a+b, 0) ?? 0;
    const alive = waits.reduce((n,w) => n + (w.zimo ? w.left : 0), 0);
    const value = waits.reduce((n,w) => n + w.left * points(w.zimo?.pay), 0);
    const x = [...common, Number(hu.zimo), Number(claim?.rob ?? false),
      points(hu.pay)/40, Math.log1p(points(hu.pay))/5, alive/20, value/500,
      Math.max(0, ...waits.filter(w => w.left).map(w => points(w.zimo?.pay)))/80,
      p.hand.filter(t => g.isWild(t)).length/4, Number(tile !== null && g.isWild(tile))];
    // Passing must leave a live, more valuable self-draw opportunity.
    const eligible = g.wall.length >= 12 && alive >= 4 && value > alive * points(hu.pay)
      && !claim?.rob;
    alternatives.push({head:'win', eligible, action: tile === null ? {type:'pass'} : {type:'discard', tile}, x});
  } else if (base.type === 'discard' && cards.length > 1) {
    const i = cards.findIndex(c => c.tile === base.tile);
    const rows = features(g, s, cards);
    // Compare close alternatives and explicitly explore keeping vs throwing wild cards.
    const ranked = cards.map((c,j) => ({...c,j})).filter(c => c.j !== i)
      .sort((a,b) => a.shanten-b.shanten || b.wait-a.wait || b.uke-a.uke || a.danger-b.danger);
    const best = ranked[0];
    const ordinary = ranked.find(v => !g.isWild(v.tile));
    for (const c of ranked) {
      if (c !== best && !g.isWild(c.tile) && !(g.isWild(best.tile) && c === ordinary)) continue;
      const recent = (t:number) => [1,2,3].map(d =>
        Number(g.players[(s+d)%4].river.slice(-4).some(v => kindOf(v) === kindOf(t))));
      const ref = cards[i];
      const eligible = c.shanten < ref.shanten || (c.shanten === ref.shanten &&
        (c.shanten === 0 ? c.wait > 0 && c.wait >= ref.wait * .95 : c.uke >= ref.uke - 2));
      alternatives.push({head:'discard', eligible, action:{type:'discard', tile:c.tile},
        x:[...common, ...rows[i], ...rows[c.j], ...recent(base.tile), ...recent(c.tile)]});
    }
  }
  if (version===3 && alternatives.length) {
    const before = riskFeatures(g,s,base);
    for (const alt of alternatives) alt.x.push(...before,...riskFeatures(g,s,alt.action));
  }
  return {base, alternatives};
}

export function score(layers: Strategy['win'], x: number[]) {
  for (const {weight,bias} of layers) {
    x = weight.map((row,j) => {
      if (row.length !== x.length) throw new Error('Feature size mismatch');
      const v = row.reduce((n,w,i) => n+w*x[i], bias[j]);
      return weight.length === 1 ? v : Math.max(0,v);
    });
  }
  if (x.length !== 1 || !Number.isFinite(x[0])) throw new Error('Invalid prediction');
  return x[0];
}

export function decide(g: Game, s: number, model: Strategy) {
  if (model.version !== 2 && model.version !== 3) throw new Error('Expected strategy v2 or v3');
  const {base, alternatives} = options(g,s,model.version);
  let action = base, gain = model.margin;
  for (const alt of alternatives) {
    if (model.conservative && !alt.eligible) continue;
    const v = score(model[alt.head], alt.x);
    if (v > gain) { gain = v; action = alt.action; }
  }
  return {action, changed: action !== base, base};
}
