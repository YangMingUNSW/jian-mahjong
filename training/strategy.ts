import { adaptiveDecision, choices, readFeatures, sameAction, type Adaptive, type Choice } from './adaptive';
import { mulberry32, shuffle } from '../src/engine/rng';
import { shanten } from '../src/engine/hand';
export {forward} from './adaptive';
import { aiDecide } from '../src/ai/ai';
import { Game, type Action } from '../src/engine/game';
import type { Mode } from '../src/engine/config';
import { kindOf } from '../src/engine/tiles';
import { options, type Strategy } from '../src/ai/strategy';
export { decide, jingRisk, options, score, type Strategy } from '../src/ai/strategy';

// The full wall is shuffled at deal time. Replay the public action prefix from the
// same seed to restore even simultaneous claims without exposing the wall to decide().
function deal(seed:number, mode:Mode) {
  const g = new Game({seed, dealer:0, config:{mode}});
  g.startHand();
  return g;
}

function finish(g:Game, policy?:Adaptive, seat?:number, stress=false, opponent?:Adaptive) {
  const counts = {discard:0, hu:0, zimo:0, rewait:0, retreat:0, calls:0};
  for (let i=0; !g.result; i++) {
    if (i>2000) throw new Error('Hand stalled');
    const s = g.pendingSeats()[0];
    const o = stress && g.claimOptionsFor(s);
    if (o && o.canGang && !o.canHu && g.isWild(o.tile)) {
      g.act(s,{type:'minggang'});
    } else if (policy && (seat === undefined || s === seat)) {
      const {action,changed,base} = adaptiveDecision(g,s,policy);
      if (changed && (base.type==='discard'||base.type==='hu'||base.type==='zimo')) counts[base.type]++;
      if (changed && base.type==='discard' && action.type==='discard') {
        const waits=(t:number)=>g.tingFor(s,t)?.waits.filter(w=>w.left>0).map(w=>w.kind).join()??'';
        const before=waits(base.tile), after=waits(action.tile);
        if (before && after!==before) counts[after?'rewait':'retreat']++;
      } else if (changed && g.phase==='claim') counts.calls++;
      g.act(s,action);
    } else g.act(s, opponent ? adaptiveDecision(g,s,opponent).action : aiDecide(g,s));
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
    const action = policy ? adaptiveDecision(g,s,policy).action : base;
    prefix.push(action);
    g.act(s,action);
  }
  return rows;
}

export function arena(seed:number, mode:Mode, model:Strategy, opponent?:Strategy) {
  return [0,1,2,3].map(s => {
    const {result,counts} = finish(deal(seed,mode),model,s,false,opponent);
    return [result.total[s], Number(result.hu?.winner===s), Number(result.hu?.from===s),
      counts.discard,counts.hu,counts.zimo,counts.rewait,counts.retreat,counts.calls];
  });
}

// Hidden hands supply labels only. They never enter choices(), readFeatures() or inference.
function labels(g:Game, seat:number, tile:number, extended:boolean) {
  const k=kindOf(tile), left=g.unseenCounts(seat);
  return [1,2,3].map(d=>{
    const target=(seat+d)%4, p=g.players[target], slots=4-p.melds.length;
    const {c,w}=g.split(p.hand);
    const sh=shanten(c,w,slots,slots===4);
    c[k]++;
    const improves=g.isWild(tile)||shanten(c,w,slots,slots===4)<sh;
    const ron=sh===0 && !(g.config.mode==='bojing'&&g.isWild(tile)) && g.huAllowed(target,false)
      && g.winOptionsFor(p,[...p.hand,tile],tile).length>0;
    return [readFeatures(g,seat,target,k,left,extended),[+(sh===0),+improves,+ron]];
  });
}

// Paired rollouts share the initial shuffle and exact action prefix. Continue to
// actual settlement so a change of plan also pays for lost jing and later calls.
export function adaptiveSample(seed:number, mode:Mode, champ:Adaptive, student:Adaptive) {
  const g=deal(seed,mode), prefix:Action[]=[];
  const samples=[];
  let random=seed^0x9e3779b9, turns=0, claims=0, explored=false, wild=false;
  const pick=(n:number)=>{random=(Math.imul(random,1664525)+1013904223)>>>0;return Math.floor(random/4294967296*n);};
  const extended=student.generation===5.1;
  if (extended && mode!=='fanjing') throw Error('V5.1 requires fanjing');
  const lesson=extended ? student.lesson : undefined;
  const offset=pick(13);
  let focused=false;
  while (!g.result) {
    if (prefix.length>2000) throw Error('Hand stalled');
    const s=g.pendingSeats()[0], p=g.players[s];
    const base=adaptiveDecision(g,s,champ).action;
    const discard=base.type==='discard';
    const takeFocus=discard&&!wild&&p.hand.some(t=>g.isWild(t));
    const open=g.claimOptionsFor(s);
    const targeted=extended && !focused && discard && (
      (lesson==='pivot' && (p.hand.length===14 && g.split(p.hand).c.filter(v=>v>=2).length>=3 || turns>=16)) ||
      (lesson==='defense' && (g.wall.length<=36 || g.players.some((q,i)=>i!==s&&q.melds.length>=2))));
    const sampleHere=targeted || (discard ? (turns++%17===offset || takeFocus || g.turnOptions().canZimo)
      : !open || open.canHu || open.canGang || claims++===0 || pick(5)===0);
    if (sampleHere) {
      const list=choices(g,s,student);
      const ref=list.find(o=>sameAction(o.a,base))!;
      const others=list.filter(o=>o!==ref);
      const report=(a:Action, fork=0)=>{
        const copy=deal(seed,mode);
        for (const move of prefix) copy.act(copy.pendingSeats()[0],move);
        // Both actions see the same shuffled continuation. The wall never enters the features.
        if (fork) shuffle(copy.wall,mulberry32(fork));
        copy.act(s,a);
        const {result}=lesson==='mixed' ? finish(copy,student,s,false,champ) : finish(copy,champ);
        let jing='';
        if (a.type==='discard'&&copy.isWild(a.tile)) {
          const m=copy.players.flatMap(q=>q.melds).find(v=>v.claimed===a.tile);
          jing=result.hu?.tile===a.tile?'hu':m?.type==='bugang'?'peng':m?.type??'river';
        }
        return {net:result.total[s]-result.upper.delta[s],jing};
      };
      if (others.length) {
        const distance=(o:Choice)=>Math.min(...o.distance);
        const diff=(o:Choice)=>o.waits.join()!==ref.waits.join();
        const options=others.filter(o=>o.a.type!=='discard' || (o.a.type==='discard' &&
          ((takeFocus&&g.isWild(o.a.tile)) || (diff(o)&&o.waits.length) ||
            distance(o)<=distance(ref)+1)));
        const pool=options.length&&pick(5)!==0 ? options : others;
        let alt=pool[pick(pool.length)];
        if (takeFocus) {
          wild=true;
          const opposite=others.find(o=>o.a.type==='discard'&&base.type==='discard'&&g.isWild(o.a.tile)!==g.isWild(base.tile));
          if (opposite) alt=opposite;
        }
        // Seek a live re-wait or a competing route even if the baseline already listens.
        if (discard&&!explored && !(extended&&takeFocus)) {
          const change=others.find(o=>o.waits.length&&ref.waits.length&&diff(o)) ??
            others.find(o=>o.distance.some((n,i)=>i>0 && n<ref.distance[i] && n<=2));
          if (change) {alt=change;explored=true;}
        }
        if (extended && !takeFocus && discard) {
          const legal=others.filter(o=>o.a.type==='discard');
          if (targeted) {
            focused=true;
            if (lesson==='defense') {
              const close=[ref,...legal.filter(o=>distance(o)<=distance(ref)+1)];
              const byRisk=close.sort((a,b)=>a.risk-b.risk);
              const safer=byRisk[0]===ref ? byRisk.at(-1)! : byRisk[0];
              if (safer!==ref) alt=safer;
            } else {
              const pivot=legal.filter(o=>o.distance.some((n,i)=>i>0 && n<=2 && n<ref.distance[i])
                || (ref.waits.length&&diff(o)&&distance(o)<=1));
              if (pivot.length) alt=pivot[pick(pivot.length)];
            }
          } else if (lesson==='mixed' && pick(2)===0) {
            // Test the student's proposed deviation against the historical play.
            const proposal=adaptiveDecision(g,s,student,list).action;
            alt=legal.find(o=>sameAction(o.a,proposal))??alt;
          } else if (lesson==='basic' && !ref.waits.length && legal.length && pick(2)===0) {
            alt=legal.sort((a,b)=>distance(a)-distance(b))[0];
          }
        }
        const a=report(base), b=report(alt.a);
        const reads=[];
        if (base.type==='discard') reads.push(...labels(g,s,base.tile,extended));
        if (alt.a.type==='discard') reads.push(...labels(g,s,alt.a.tile,extended));
        const tag=open ? 'claim' : ref.waits.length&&alt.waits.length&&diff(alt) ? 'rewait'
          : ref.waits.length&&!alt.waits.length&&alt.a.type==='discard'?'retreat'
          : alt.distance[2]!==ref.distance[2]?'triples':'other';
        let delta=b.net-a.net, paths=1;
        const critical=tag==='rewait'||tag==='retreat'||tag==='triples'||takeFocus||open?.canHu||base.type==='zimo';
        if ((student.generation===5 && critical) || (extended && (critical || targeted))) {
          const count=!extended ? 3 : open?.canHu||base.type==='zimo' ? 8
            : targeted || tag==='retreat' || takeFocus ? 5 : 3;
          for (let i=1;i<count;i++) {
            const fork=(seed^Math.imul(prefix.length+1,0x85ebca6b)^Math.imul(i,0x27d4eb2d))>>>0 || 1;
            delta+=report(alt.a,fork).net-report(base,fork).net;
            paths++;
          }
        }
        samples.push([ref.x,alt.x,delta/paths,reads,a.jing,b.jing,tag,base.type,alt.a.type,paths]);
      }
    }
    prefix.push(base);
    g.act(s,base);
  }
  return samples;
}
