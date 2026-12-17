import { project } from './roomTable';
import { Game, type GameEvent, type Action } from './engine/game';
import { type Mode, MODE_NAME } from './engine/config';
import { SHAPE_NAME } from './engine/hand';
import { kindName, kindOf } from './engine/tiles';

const tile = (id: number) => kindName(kindOf(id));

function choices(g: Game, seat: number) {
  const moves: {label: string; action: Action}[] = [];
  function add(label: string, action: Action) { moves.push({label, action}); }
  if (!g.pendingSeats().includes(seat)) return moves;
  const claim = g.claimOptionsFor(seat);
  for (const h of g.huChoices(seat, claim ?? undefined)) {
    add((claim ? '胡 ' : '自摸 ') + SHAPE_NAME[h.shape] + (h.deguo ? ' 德国' : ''),
      {type: claim ? 'hu' : 'zimo', shape: h.shape});
  }
  if (claim) {
    if (claim.canGang) add('明杠', {type:'minggang'});
    if (claim.canPeng) add('碰', {type:'peng'});
    for (const kinds of claim.chi) add('吃 ' + kinds.map(kindName).join(' '), {type:'chi', kinds});
    add('过', {type:'pass'});
  } else {
    const o = g.turnOptions();
    for (const kind of o.angang) add('暗杠 ' + kindName(kind), {type:'angang', kind});
    for (const kind of o.bugang) add('补杠 ' + kindName(kind), {type:'bugang', kind});
    for (const id of hand(g, seat)) add(tile(id), {type:'discard', tile:id});
  }
  return moves;
}

function hand(g: Game, seat: number) {
  return [...g.players[seat].hand].sort((a,b) => a-b);
}

export class Room {
  private game: Game;
  private lastDiscard: number | null = null;
  private events: GameEvent[] = [];
  private seats: string[];
  private waiting = new Map<string, number>();
  private serial = 0;
  version = 0;

  constructor(host: string, mode: Mode) {
    this.seats = [host];
    this.game = new Game({config:{mode}, seed: crypto.getRandomValues(new Uint32Array(1))[0]});
  }

  join(key: string) {
    if (this.seats.includes(key) || this.waiting.has(key)) return;
    if (this.seats.length >= 4 || this.waiting.size >= 8) throw Error('房间已满');
    this.waiting.set(key, ++this.serial);
    this.version++;
  }

  update(key: string, version: number, op: string, index: number) {
    const s = this.seats.indexOf(key);
    const g = this.game;
    if (s < 0 || version !== this.version) throw Error('请刷新牌桌');
    if (s === 0 && g.phase === 'idle' && (op === 'accept' || op === 'reject')) {
      const guest = [...this.waiting].find(([,id]) => id === index)?.[0];
      if (!guest) throw Error('申请已失效');
      this.waiting.delete(guest);
      if (op === 'accept') this.seats.push(guest);
      if (this.seats.length === 4) this.waiting.clear();
    } else if (s === 0 && this.seats.length === 4 && op === 'start'
      && (g.phase === 'idle' || g.phase === 'end')) {
      g.startHand();
      this.events = [];
      this.lastDiscard = null;
    } else if (op === 'move' && Number.isInteger(index)) {
      const move = choices(g,s)[index];
      if (!move) throw Error('无效动作');
      this.events = g.act(s,move.action);
      for (const e of this.events) {
        if (e.type === 'discard') this.lastDiscard = e.tile;
        if (e.type === 'meld' || e.type === 'end') this.lastDiscard = null;
      }
    } else throw Error('无权操作');
    this.version++;
  }

  view(key: string) {
    const seat = this.seats.indexOf(key);
    const g = this.game;
    const base = {seat, version:this.version, mode:MODE_NAME[g.config.mode], count:this.seats.length};
    if (seat < 0) return {...base, request:this.waiting.get(key)};
    if (g.phase === 'idle') return {...base, requests:seat === 0 ? [...this.waiting.values()] : []};
    // 只有入座后才提供本家视图。
    const hu = g.result?.hu;
    return {...base, table:project(g,seat,this.events,this.lastDiscard), phase:g.phase, round:g.handNo, dealer:g.dealer, turn:g.turn,
      left:g.wall.length, upper:g.upperJing.map(kindName), jing:g.jing.map(kindName),
      upperDelta:g.upperSettle?.delta, claim:g.claim && (g.claim.from+1)+'号 '+tile(g.claim.tile),
      end:g.result && {title:hu ? (hu.winner+1)+'号 '+(hu.zimo?'自摸 ':'胡 ')+SHAPE_NAME[hu.shape]+(hu.deguo?' 德国':'') : '流局', delta:g.result.total},
      players:g.players.map((p,i) => ({score:p.score, river:p.river.map(tile),
        melds:p.melds.map(m => m.type === 'angang' && i !== seat && !g.result ? '暗杠' : m.tiles.map(tile).join('')),
        hand:i === seat || g.result ? hand(g,i).map(tile) : undefined})),
      moves:choices(g,seat).map(m => ({action:m.action, label:m.label, discard:m.action.type === 'discard'}))};
  }
}
