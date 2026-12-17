import { expect, it } from 'vitest';
import { Game } from '../src/engine/game';
import { project, restoreTable } from '../src/roomTable';
import { aiClaim, aiTurn } from '../src/ai/ai';

it.each(['bojing','fanjing'] as const)('%s 四家各自重建 3D 牌桌并核对可见信息',mode=>{
  const g=new Game({seed:1234,config:{mode}});
  g.startHand();
  const prior: Game[]=[];
  let events: ReturnType<Game['act']>=[];
  for(let i=0;i<500;i++){
    for(let seat=0;seat<4;seat++){
      const data=structuredClone(project(g,seat,events,null));
      expect(data.fields).not.toHaveProperty('wall');
      expect(data.fields).not.toHaveProperty('rng');
      if(!g.result) {
        data.fields.players.forEach((p,j)=>{
          if(j!==seat) {
            expect(p.hand.every(t=>t===-1)).toBe(true);
            for(const m of p.melds) if(m.type==='angang')expect(m.tiles).toEqual([-1,-1,-1,-1]);
          }
        });
        expect(data.events.some(e=>e.type==='draw'&&e.seat!==seat)).toBe(false);
      }
      const local=restoreTable(data,seat,prior[seat]);
      prior[seat]=local;
      const ids=[local.upperTile,local.lowerTile,...local.wall,...local.players.flatMap(p=>[...p.hand,...p.river,...p.melds.flatMap(m=>m.tiles)])];
      expect(new Set(ids).size).toBe(ids.length);
      expect(local.wall).toHaveLength(g.wall.length);
      expect(local.players[seat].hand).toEqual(g.players[seat].hand);
      expect(local.claimOptionsFor(seat)).toEqual(g.claimOptionsFor(seat));
      if(g.phase==='turn'&&seat===g.turn)expect(local.turnOptions()).toEqual(g.turnOptions());
      if(g.result)expect(local.result).toEqual(g.result);
    }
    if(g.result)return;
    const s=g.pendingSeats()[0];
    events=g.act(s,g.phase==='turn'?aiTurn(g,s,'classic'):aiClaim(g,s,g.claimOptionsFor(s)!,'classic'));
  }
  throw Error('未能完成整局');
},15000);
