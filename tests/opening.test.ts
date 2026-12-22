import { afterEach, expect, it, vi } from 'vitest';
import { Game } from '../src/engine/game';
import { kindOf } from '../src/engine/tiles';
import { playOpening, roomOpening, singleOpening } from '../src/opening';
import { project, restoreTable } from '../src/roomTable';
vi.hoisted(() => {
  vi.stubGlobal('FontFace', class { async load() {} });
  vi.stubGlobal('document', {fonts:{add:vi.fn()}, documentElement:{style:{setProperty:vi.fn()}}});
});
import { View } from '../src/ui/view';
vi.unstubAllGlobals();

vi.mock('../src/ui/table3d', () => ({Table3D: class {}}));
vi.mock('../src/ui/ceremony', () => ({Ceremony: class {}}));
afterEach(() => { vi.useRealTimers(); });

it('默认手动开局逐局选择，旧设置不代选，续局和观战免选', async () => {
  const choose = vi.fn<() => Promise<'quick' | 'full'>>().mockResolvedValueOnce('quick').mockResolvedValueOnce('full');
  vi.stubGlobal('localStorage', { getItem: () => '1' });
  try {
    expect(await singleOpening(false, false, choose)).toBe('quick');
    expect(await singleOpening(false, false, choose)).toBe('full');
    expect(await singleOpening(true, false, choose)).toBe('resume');
    expect(await singleOpening(false, true, choose)).toBe('full');
    expect(choose).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

function tabStorage() {
  const values = new Map<string,string>();
  return {
    getItem:(k:string) => values.get(k) ?? null,
    setItem:(k:string,v:string) => { values.set(k,v); },
  };
}

it('新局只播一次，未出牌就刷新、首张牌后加入都直接恢复', async () => {
  const g = new Game({seed:8});
  g.startHand();
  const tab = tabStorage();
  const choose = vi.fn(async () => 'full' as const);
  expect(await roomOpening(tab,'a',g,choose)).toBe('full');
  expect(await roomOpening(tab,'a',g,choose)).toBe('resume');
  g.act(g.turn,{type:'discard',tile:g.players[g.turn].hand[0]});
  expect(await roomOpening(tabStorage(),'a',g,choose)).toBe('resume');
  g.startHand();
  expect(await roomOpening(tab,'a',g,choose)).toBe('full');
  expect(await roomOpening(tab,'b',g,choose)).toBe('full');
  expect(choose).toHaveBeenCalledTimes(3);
  expect(await roomOpening(tabStorage(),'a',g,async () => 'quick')).toBe('quick');
});

it.each(['fanjing','bojing'] as const)('%s 原开局按掷骰、发牌、数墩、上精、结算、下精顺序执行一次',async mode=>{
  vi.useFakeTimers();
  const g = new Game({seed:8,config:{mode}});
  g.startHand();
  const log:string[]=[];
  const view:View = Object.assign(Object.create(View.prototype),{
    human:0, jingBox:{classList:{add:vi.fn()}},
    table:{
      sweepIn:vi.fn(), camHome:vi.fn(), lookAtJing:vi.fn(), sparkleJing:vi.fn(),
      rollDice:(dice:number[])=>{expect(dice).toEqual(g.dice);log.push('dice');},
      countStacks:()=>log.push('count'),
      fxFlip:(id:number,lower:boolean)=>{
        expect(id).toBe(lower?g.lowerTile:g.upperTile);
        log.push(lower?'lower':'upper');
      },
      hideDice:()=>log.push('hide'),
    },
    ceremony:{jing:()=>log.push('score')},
    render:(_:Game, opts?:{stage?:string})=>{if(opts?.stage)log.push(opts.stage);},
    setBanner:vi.fn(),rerender:vi.fn(),setTing:vi.fn(),seatLabel:vi.fn(),floatDeltas:vi.fn(),
  });
  const start=playOpening(view,g,'full');
  await vi.runAllTimersAsync();
  await start;
  expect(log).toEqual(['wall','dice','deal','count','upper','score','lower','hide']);
  log.length=0;
  const before = JSON.stringify(g);
  const quick = playOpening(view,g,'quick');
  await vi.runAllTimersAsync();
  await quick;
  expect(log).toEqual(['quick']);
  expect(view.floatDeltas).toHaveBeenCalledWith(g.upperSettle!.delta);
  expect(JSON.stringify(g)).toBe(before);
  log.length=0;
  const resume=playOpening(view,g,'resume');
  await vi.runAllTimersAsync();
  await resume;
  expect(log).toEqual(['quick']);
});

it('公开上精与原始起手牌逐家相符，暗手和牌墙没有泄露或重复',()=>{
  for(let seed=0;seed<32;seed++){
    const g=new Game({seed});
    g.startHand();
    for(let seat=0;seat<4;seat++){
      const data=structuredClone(project(g,seat,[],null));
      expect(data.fields).not.toHaveProperty('wall');
      data.fields.players.forEach((p,i)=>{
        if(i!==seat)expect(p.hand.every(id=>id===-1)).toBe(true);
      });
      const table=restoreTable(data,seat);
      const counts=(state:Game)=>state.players.map(p=>state.upperJing.map(k=>p.hand.filter(t=>kindOf(t)===k).length));
      expect(counts(table)).toEqual(counts(g));
      const ids=[table.lowerTile,table.upperTile,...table.wall,...table.players.flatMap(p=>p.hand)];
      expect(new Set(ids).size).toBe(136);
    }
  }
});


it('跳过开局优先于自动观看，恢复存档始终不重新开局', async () => {
  const choose = vi.fn(async () => 'full' as const);
  expect(await singleOpening(false, false, choose, true)).toBe('instant');
  expect(await singleOpening(false, true, choose, true)).toBe('instant');
  expect(await singleOpening(true, true, choose, true)).toBe('resume');
  expect(choose).not.toHaveBeenCalled();
  const g = new Game({seed:8});
  g.startHand();
  const view: View = Object.assign(Object.create(View.prototype), {
    render:vi.fn(), setBanner:vi.fn(), table:{camHome:vi.fn()},
    quickIntro:vi.fn(), fullIntro:vi.fn(),
  });
  const scores = g.players.map(p => p.score);
  await playOpening(view, g, 'instant');
  expect(view.render).toHaveBeenCalledWith(g, {stage:'instant'});
  expect(view.table.camHome).toHaveBeenCalledWith(0);
  expect(view.scoreHold).toBeNull();
  expect(g.players.map(p => p.score)).toEqual(scores);
});

it('自动续局只对开启选项的 AI 接管生效，查看统计后可取消接管', async () => {
  const g = new Game({seed:8});
  g.startHand();
  const modal = vi.fn().mockResolvedValueOnce('stats').mockResolvedValueOnce('cancel').mockResolvedValue('next');
  const view: View = Object.assign(Object.create(View.prototype), {
    singlePlayer:true, controlled:false, autoNext:true, syncSettings:vi.fn(), human:0,
    modal, showStats:vi.fn(), seatLabel:vi.fn(),
  });
  expect(view.continuous).toBe(false);
  view.setTakeover(true);
  expect(view.continuous).toBe(true);
  const result = {hu:null, upper:g.upperSettle, lower:g.upperSettle, dealer:0, nextDealer:0,
    total:[0,0,0,0], scores:[0,0,0,0], gang:[0,0,0,0], huDelta:[0,0,0,0]} as NonNullable<Game['result']>;
  const saved = {dealer:0, handNo:1, mode:'fanjing' as const, scores:result.scores};
  await view.showResult(g, result, 0, saved);
  expect(view.showStats).toHaveBeenCalledWith(saved);
  expect(modal.mock.calls.map(args => args[2])).toEqual([3000,3000,0]);
  expect(view.takeover).toBe(false);
  Object.assign(view, {autoNext:false});
  view.setTakeover(true);
  expect(view.continuous).toBe(false);
});
