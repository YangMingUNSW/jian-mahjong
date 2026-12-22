import type { Action, Game } from '../engine/game';
import { kindName, kindOf } from '../engine/tiles';
import { bestDiscard } from './ai';
import { decide, type Strategy } from './strategy';
import weights from './jian-v3.json';

export const v3 = weights as Strategy;

export interface Advice {
  title: string;
  detail?: string;
  tile?: number;
}

type PickAction = (g: Game, seat: number, declined: boolean) => Action;

// 提示和接管共用同一个动作，文字只展示能从牌面或规则直接核对的信息。
export function createAdvisor(pick: PickAction) {
  function choose(g: Game, seat: number, declined = false) {
    return pick(g, seat, declined);
  }
  function plan(g: Game, seat: number, declined = false) {
    const action = choose(g, seat, declined);
    return { action, advice: describe(g, seat, action, declined) };
  }
  function advise(g: Game, seat: number, declined = false) {
    return plan(g, seat, declined).advice;
  }
  return { choose, plan, advise };
}

export const { choose, plan, advise } = createAdvisor((g, seat, declined) => {
  if (!declined) return decide(g, seat, v3).action;
  const p = g.players[seat];
  return { type: 'discard', tile: bestDiscard(g, p, p.hand, 4 - p.melds.length, seat, 'smart').tile };
});

function describe(g: Game, seat: number, a: Action, declined: boolean): Advice {
  const claim = g.claimOptionsFor(seat);
  switch (a.type) {
    case 'discard': {
      const tile = a.tile;
      const bo = g.isWild(tile) && g.config.mode === 'bojing';
      const name = kindName(kindOf(tile));
      const pass = !declined && g.turnOptions().canZimo ? '不胡，' : '';
      const title = pass + (bo ? '博出 ' : '打 ') + name;
      const waits = g.tingFor(seat, tile)?.waits.filter(w => w.left > 0 && (w.zimo || w.dianpao)) ?? [];
      const facts = [];
      if (waits.length) facts.push('听' + (waits.length <= 2
        ? waits.map(w => kindName(w.kind)).join('、') : waits.length + '种') +
        ' · 未见' + waits.reduce((sum,w) => sum + w.left, 0) + '张');
      if (g.isWild(tile)) facts.push(bo ? '被碰杠后精分归对方' : '被拿走后精分归对方');
      return { tile, title, detail: facts.join(' · ') };
    }
    case 'hu': case 'zimo': {
      const hu = g.previewHu(seat, claim ?? undefined)!;
      return { title: a.type === 'zimo' ? '自摸' : claim?.rob ? '抢杠胡' : '胡牌',
        detail: '胡牌分 +' + hu.pay.reduce((sum,n) => sum+n, 0) };
    }
    case 'chi': return { title: '吃', detail: '用 ' + a.kinds.map(kindName).join('、') };
    case 'peng': return { title: '碰 ' + kindName(kindOf(claim!.tile)) };
    case 'minggang': return { title: '明杠 ' + kindName(kindOf(claim!.tile)) };
    case 'angang': case 'bugang': return { title: (a.type === 'angang' ? '暗杠 ' : '补杠 ') + kindName(a.kind) };
    case 'pass': return { title: '过', detail: claim?.canHu ? '摸牌前不能再接炮' : undefined };
  }
}
