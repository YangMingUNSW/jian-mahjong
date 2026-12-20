import { aiDecide } from '../src/ai/ai';
import { Game, type Action } from '../src/engine/game';
import type { Mode } from '../src/engine/config';
import { kindOf } from '../src/engine/tiles';
import { decide, options, type Strategy } from '../src/ai/strategy';
export { decide, jingRisk, options, score, type Strategy } from '../src/ai/strategy';

// The full wall is shuffled at deal time. Replay the public action prefix from the
// same seed to restore even simultaneous claims without exposing the wall to decide().
function deal(seed:number, mode:Mode) {
  const g = new Game({seed, dealer:0, config:{mode}});
  g.startHand();
  return g;
}

// Only used for targeted training. Never change the baseline arena opponents.
function finish(g:Game, policy?:Strategy, seat?:number, stress=false) {
  const counts = {discard:0, hu:0, zimo:0};
  for (let i=0; !g.result; i++) {
    if (i>2000) throw new Error('Hand stalled');
    const s = g.pendingSeats()[0];
    const o = stress && g.claimOptionsFor(s);
    if (o && o.canGang && !o.canHu && g.isWild(o.tile)) {
      g.act(s,{type:'minggang'});
    } else if (policy && (seat === undefined || s === seat)) {
      const {action,changed,base} = decide(g,s,policy);
      if (changed && (base.type==='discard'||base.type==='hu'||base.type==='zimo')) counts[base.type]++;
      g.act(s,action);
    } else g.act(s,aiDecide(g,s));
  }
  return {result:g.result, counts};
}

// Mine legal deals in a separate seed range. Use only the first decision so
// the extra sampling weight is confined to the intended wild discard.
export function kongSample(index:number, mode:Mode, policy?:Strategy) {
  for (let n=0;n<50000;n++) {
    const seed=1500000000+index*50000+n;
    const g=deal(seed,mode);
    const isFu=(t:number)=>kindOf(t)===g.jing[1];
    if (g.players[0].hand.some(isFu) && g.players.slice(1).some(p=>p.hand.filter(isFu).length===3)) {
      const rows=sample(seed,mode,policy,true);
      if (rows.some(r=>r[4]==='minggang'||r[5]==='minggang')) return rows;
    }
  }
  throw Error('No legal kong sample found');
}

export function sample(seed:number, mode:Mode, policy?:Strategy, stress=false) {
  const g = deal(seed,mode);
  const prefix: Action[] = [];
  const rows: [string,number[],number,string,string,string][] = [];
  let discarded = 0, sampledWild = false;
  while (!g.result) {
    if (prefix.length>2000) throw new Error('Hand stalled');
    const s = g.pendingSeats()[0];
    const {base,alternatives} = options(g,s);
    // Schedule depends only on the seed and past moves, never on future decisions.
    const focus:boolean = !sampledWild && base.type==='discard' && (g.isWild(base.tile) ||
      alternatives.some(a => a.action.type==='discard' && g.isWild(a.action.tile)));
    if (alternatives.length && (base.type !== 'discard' || discarded++ % 16 === seed % 16 || focus)) {
      sampledWild ||= focus;
      const branch = (a:Action) => {
        const copy = deal(seed,mode);
        for (const move of prefix) copy.act(copy.pendingSeats()[0],move);
        copy.act(s,a);
        const {result} = finish(copy,policy,undefined,stress);
        // Trace only after resolution. A winning claim cancels competing calls.
        let outcome = '';
        if (a.type==='discard' && copy.isWild(a.tile)) {
          const meld = copy.players.flatMap(p=>p.melds).find(m=>m.claimed===a.tile);
          outcome = result.hu?.tile===a.tile ? 'hu' : meld?.type==='bugang' ? 'peng' : meld?.type ?? 'river';
          if ((outcome==='river') !== copy.players[s].river.includes(a.tile)) throw Error('Lost jing');
        }
        return {net:result.total[s]-result.upper.delta[s],outcome};
      };
      const ref = branch(base);
      alternatives.forEach((alt,i) => {
        const other = branch(alt.action);
        rows.push([alt.head,alt.x,other.net-ref.net,base.type,i===0 ? ref.outcome : '',other.outcome]);
      });
    }
    if (stress) break;
    const action = policy ? decide(g,s,policy).action : base;
    prefix.push(action);
    g.act(s,action);
  }
  return rows;
}

export function arena(seed:number, mode:Mode, model:Strategy) {
  return [0,1,2,3].map(s => {
    const {result,counts} = finish(deal(seed,mode),model,s);
    return [result.total[s], Number(result.hu?.winner===s), Number(result.hu?.from===s),
      counts.discard,counts.hu,counts.zimo];
  });
}
