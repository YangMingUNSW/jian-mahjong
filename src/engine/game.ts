import { observe } from './publicHistory';
import { DEFAULT_CONFIG, RuleConfig } from './config';
import {
  chiOptions, isJingDiaoReady, SHAPE_BASE, Shape, winOptions, WinOption,
} from './hand';
import { mulberry32, randInt, Rng, shuffle } from './rng';
import {
  HuFactors, huPay, JingSettlement, payDelta, settleGang, settleJing, settleJingGang,
} from './scoring';
import { emptyCounts, Kind, kindOf, nextKind, TileId } from './tiles';

/** 座位 0–3，逆时针轮流：s 的下家是 (s + 1) % 4 */
export type Seat = number;

export type MeldType = 'chi' | 'peng' | 'minggang' | 'bugang' | 'angang';

export interface Meld {
  type: MeldType;
  tiles: TileId[];
  /** 吃碰明杠时，牌是谁打的 */
  from: Seat | null;
  /** 拿来的那张 */
  claimed: TileId | null;
}

export interface PlayerState {
  hand: TileId[];
  melds: Meld[];
  /** 打出去、还留在牌河的牌 */
  river: TileId[];
  boZheng: number;
  boFu: number;
  /** 过胡：到下次摸牌前不能胡别人打的牌 */
  passedHu: boolean;
  /** 本局摸了几次牌（地胡判定） */
  draws: number;
  score: number;
}

export type Action =
  | { type: 'discard'; tile: TileId }
  | { type: 'zimo'; shape?: Shape }
  | { type: 'angang'; kind: Kind }
  | { type: 'bugang'; kind: Kind }
  | { type: 'hu'; shape?: Shape }
  | { type: 'peng' }
  | { type: 'minggang' }
  | { type: 'chi'; kinds: [Kind, Kind] }
  | { type: 'pass' };

export interface TurnOptions {
  canZimo: boolean;
  angang: Kind[];
  bugang: Kind[];
}

export interface ClaimOptions {
  tile: TileId;
  from: Seat;
  /** 抢杠阶段：只能胡或过 */
  rob: boolean;
  canHu: boolean;
  canPeng: boolean;
  canGang: boolean;
  chi: [Kind, Kind][];
}

export interface HuInfo extends HuFactors {
  tile: TileId;
  shape: Shape;
  zimo: boolean;
  pay: number[];
}

/** 听牌时等的一种牌 */
export interface TingWait {
  kind: Kind;
  /** 自己看得见的牌之外还剩几张 */
  left: number;
  /** 摸到这张自摸的结果；不能自摸时为 null */
  zimo: HuInfo | null;
  /** 别人打出这张、点炮胡的结果（按闲家放炮算）；不能点炮胡时为 null */
  dianpao: HuInfo | null;
  /** 同一张牌的所有合法胡法，按得分降序。上面的快捷字段供概览和电脑使用。 */
  zimoChoices: HuInfo[];
  dianpaoChoices: HuInfo[];
}

/** 听牌：等哪些牌、各能胡成什么 */
export interface Ting {
  waits: TingWait[];
  /** 精钓：摸到什么都能胡，只能自摸 */
  jingDiao: boolean;
}

export interface HandResult {
  handNo: number;
  dealer: Seat;
  /** null = 荒庄 */
  hu: HuInfo | null;
  upper: JingSettlement;
  lower: JingSettlement;
  gang: number[];
  huDelta: number[];
  /** 本局合计（含开局已结算的上精分） */
  total: number[];
  scores: number[];
  nextDealer: Seat;
}

export type GameEvent =
  | { type: 'start'; dealer: Seat; dice: [number, number]; handNo: number }
  | { type: 'flipUpper'; tile: TileId; jing: [Kind, Kind] }
  | { type: 'upperSettle'; settle: JingSettlement }
  | { type: 'flipLower'; tile: TileId; jing: [Kind, Kind] }
  | { type: 'draw'; seat: Seat; tile: TileId; fromBack: boolean }
  | { type: 'discard'; seat: Seat; tile: TileId; bo: boolean }
  | { type: 'meld'; seat: Seat; meld: Meld }
  | { type: 'hu'; seat: Seat; from: Seat | null; tile: TileId; zimo: boolean; qiangGang: boolean }
  | { type: 'end'; result: HandResult };

interface ClaimState {
  tile: TileId;
  from: Seat;
  rob: boolean;
  options: Map<Seat, ClaimOptions>;
  decisions: Map<Seat, Action>;
}

function newPlayer(score: number): PlayerState {
  return {
    hand: [], melds: [], river: [], boZheng: 0, boFu: 0,
    passedHu: false, draws: 0, score,
  };
}

export interface GameOptions {
  config?: Partial<RuleConfig>;
  seed?: number;
  scores?: number[];
  dealer?: Seat;
}

export class Game {
  readonly config: RuleConfig;
  private rng: Rng;
  players: PlayerState[];
  dealer: Seat;
  handNo = 0;
  wall: TileId[] = [];
  dice: [number, number] = [1, 1];
  upperTile: TileId = -1;
  lowerTile: TileId = -1;
  /** 上正精、上副精：只在开局结算一次 */
  upperJing: [Kind, Kind] = [0, 1];
  /** 正精、副精：本局的万能牌 */
  jing: [Kind, Kind] = [0, 1];
  phase: 'idle' | 'turn' | 'claim' | 'end' = 'idle';
  turn: Seat = 0;
  /** 本回合刚摸的牌；吃碰后为 null */
  lastDrawn: TileId | null = null;
  /** 当前这张是杠后补的（杠开） */
  afterKong = false;
  discards = 0;
  anyCall = false;
  claim: ClaimState | null = null;
  pendingBugang: { seat: Seat; tile: TileId } | null = null;
  upperSettle: JingSettlement | null = null;
  result: HandResult | null = null;
  private ev: GameEvent[] = [];

  constructor(opts: GameOptions = {}) {
    this.config = { ...DEFAULT_CONFIG, ...opts.config };
    this.rng = mulberry32(opts.seed ?? Math.floor(Math.random() * 2 ** 31));
    this.players = [0, 1, 2, 3].map(i => newPlayer(opts.scores?.[i] ?? 0));
    this.dealer = opts.dealer ?? randInt(this.rng, 4);
  }

  // ---------------- 查询 ----------------

  isWildKind(k: Kind): boolean {
    return k === this.jing[0] || k === this.jing[1];
  }

  isWild(t: TileId): boolean {
    return this.isWildKind(kindOf(t));
  }

  /** 拆成"不当万能的牌种计数"和"万能张数"；natural 这张即使是精也当本牌 */
  split(tiles: TileId[], natural: TileId | null = null): { c: number[]; w: number } {
    const c = emptyCounts();
    let w = 0;
    for (const t of tiles) {
      if (t !== natural && this.isWild(t)) w++;
      else c[kindOf(t)]++;
    }
    return { c, w };
  }

  /** tiles 是完整的 14 张暗手（含刚拿到的那张） */
  winOptionsFor(p: PlayerState, tiles: TileId[], natural: TileId | null): WinOption[] {
    return winOptions(
      tiles.map(kindOf),
      tiles.map(t => t !== natural && this.isWild(t)),
      4 - p.melds.length,
      p.melds.every(m => m.type !== 'chi'),
      p.melds.length > 0,
    );
  }

  isJingDiao(p: PlayerState): boolean {
    const { c, w } = this.split(p.hand);
    return isJingDiaoReady(c, w, 4 - p.melds.length);
  }

  /** 能不能胡：博精玩法有博精的限制，上下翻精没有 */
  huAllowed(s: Seat, zimo: boolean): boolean {
    const p = this.players[s];
    if (this.config.mode === 'bojing') {
      const bo = p.boZheng + p.boFu;
      if (zimo) return !(this.config.noBoJing === 'none' && bo === 0);
      if (this.config.noBoJing !== 'any' && bo === 0) return false;
    } else if (zimo) {
      return true;
    }
    if (p.passedHu) return false;
    if (this.isJingDiao(p)) return false; // 精钓只能自摸
    return true;
  }

  turnOptions(): TurnOptions {
    const p = this.players[this.turn];
    const drew = this.lastDrawn !== null;
    const canZimo = drew && this.huAllowed(this.turn, true)
      && this.winOptionsFor(p, p.hand, null).length > 0;
    const angang: Kind[] = [];
    const bugang: Kind[] = [];
    if (drew && this.wall.length > 0) {
      const c = emptyCounts();
      for (const t of p.hand) c[kindOf(t)]++;
      for (let k = 0; k < 34; k++) if (c[k] === 4) angang.push(k);
      for (const m of p.melds) {
        const k = kindOf(m.tiles[0]);
        if (m.type === 'peng' && c[k] > 0) bugang.push(k);
      }
    }
    return { canZimo, angang, bugang };
  }

  claimOptionsFor(s: Seat): ClaimOptions | null {
    if (this.phase !== 'claim' || !this.claim || this.claim.decisions.has(s)) return null;
    return this.claim.options.get(s) ?? null;
  }

  /** 现在等谁做决定 */
  pendingSeats(): Seat[] {
    if (this.phase === 'turn') return [this.turn];
    if (this.phase === 'claim' && this.claim) {
      return [...this.claim.options.keys()].filter(s => !this.claim!.decisions.has(s));
    }
    return [];
  }

  // ---------------- 流程 ----------------

  startHand(): GameEvent[] {
    this.ev = [];
    if (this.result) this.dealer = this.result.nextDealer;
    this.handNo++;
    this.players = this.players.map(p => newPlayer(p.score));
    const wall = shuffle(Array.from({ length: 136 }, (_, i) => i), this.rng);
    for (let i = 0; i < 4; i++) this.players[(this.dealer + i) % 4].hand = wall.splice(0, 13);
    const dealerHand = this.players[this.dealer].hand;
    dealerHand.push(wall.shift()!);

    // 从牌墙尾数到第 N 墩：上面那张是上精，下面那张是下精
    this.dice = [randInt(this.rng, 6) + 1, randInt(this.rng, 6) + 1];
    const n = this.dice[0] + this.dice[1];
    const [bottom, top] = wall.splice(wall.length - 2 * n, 2);
    this.wall = wall;
    this.upperTile = top;
    this.lowerTile = bottom;
    this.upperJing = [kindOf(top), nextKind(kindOf(top))];
    this.jing = [kindOf(bottom), nextKind(kindOf(bottom))];

    this.phase = 'turn';
    this.turn = this.dealer;
    this.lastDrawn = dealerHand[13];
    this.afterKong = false;
    this.discards = 0;
    this.anyCall = false;
    this.claim = null;
    this.pendingBugang = null;
    this.result = null;

    this.ev.push({ type: 'start', dealer: this.dealer, dice: this.dice, handNo: this.handNo });
    this.ev.push({ type: 'flipUpper', tile: top, jing: this.upperJing });
    const [uz, uf] = this.upperJing;
    const raw = this.players.map(p => p.hand.reduce(
      (s, t) => s + (kindOf(t) === uz ? 2 : kindOf(t) === uf ? 1 : 0), 0));
    this.upperSettle = settleJing(raw);
    this.players.forEach((p, i) => (p.score += this.upperSettle!.delta[i]));
    this.ev.push({ type: 'upperSettle', settle: this.upperSettle });
    this.ev.push({ type: 'flipLower', tile: bottom, jing: this.jing });
    return this.flush();
  }

  act(seat: Seat, a: Action): GameEvent[] {
    this.ev = [];
    if (this.phase === 'turn') {
      if (seat !== this.turn) throw new Error('还没轮到这家');
      this.actTurn(a);
    } else if (this.phase === 'claim') {
      this.actClaim(seat, a);
    } else {
      throw new Error(`现在不能操作（${this.phase}）`);
    }
    return this.flush();
  }

  private flush(): GameEvent[] {
    const ev = this.ev;
    this.ev = [];
    observe(this, ev);
    return ev;
  }

  private actTurn(a: Action) {
    const s = this.turn;
    const p = this.players[s];
    const o = this.turnOptions();
    switch (a.type) {
      case 'zimo':
        if (!o.canZimo) throw new Error('不能自摸');
        this.win(s, null, this.lastDrawn!, false, a.shape);
        return;
      case 'discard': {
        const i = p.hand.indexOf(a.tile);
        if (i < 0) throw new Error('手里没有这张');
        p.hand.splice(i, 1);
        p.river.push(a.tile);
        const bo = this.config.mode === 'bojing' && this.isWild(a.tile);
        if (bo) {
          if (kindOf(a.tile) === this.jing[0]) p.boZheng++;
          else p.boFu++;
        }
        this.discards++;
        this.lastDrawn = null;
        this.afterKong = false;
        this.ev.push({ type: 'discard', seat: s, tile: a.tile, bo });
        this.openClaims(a.tile, s, false);
        return;
      }
      case 'angang': {
        if (!o.angang.includes(a.kind)) throw new Error('不能暗杠');
        const tiles = p.hand.filter(t => kindOf(t) === a.kind);
        p.hand = p.hand.filter(t => kindOf(t) !== a.kind);
        const meld: Meld = { type: 'angang', tiles, from: null, claimed: null };
        p.melds.push(meld);
        this.anyCall = true;
        this.ev.push({ type: 'meld', seat: s, meld });
        this.drawTile(s, true);
        return;
      }
      case 'bugang': {
        if (!o.bugang.includes(a.kind)) throw new Error('不能补杠');
        const t = p.hand.find(x => kindOf(x) === a.kind)!;
        p.hand.splice(p.hand.indexOf(t), 1);
        this.lastDrawn = null;
        this.pendingBugang = { seat: s, tile: t };
        this.openClaims(t, s, true);
        return;
      }
      default:
        throw new Error(`轮到自己时不能 ${a.type}`);
    }
  }

  private computeClaim(s: Seat, tile: TileId, from: Seat, rob: boolean): ClaimOptions | null {
    const p = this.players[s];
    const k = kindOf(tile);
    // 别人打的精：上下翻精里能吃、碰、明杠、胡；博精玩法里谁博出来的精都不能吃、不能胡，能碰、能明杠
    const boJing = !rob && this.config.mode === 'bojing' && this.isWildKind(k);
    const canHu = !boJing && this.huAllowed(s, false)
      && this.winOptionsFor(p, [...p.hand, tile], tile).length > 0;
    if (rob) return canHu ? { tile, from, rob, canHu, canPeng: false, canGang: false, chi: [] } : null;
    const n = p.hand.filter(t => kindOf(t) === k).length;
    const canPeng = n >= 2;
    const canGang = n >= 3 && this.wall.length > 0;
    const chi = !boJing && s === (from + 1) % 4 ? chiOptions(p.hand.map(kindOf), k) : [];
    if (!canHu && !canPeng && !canGang && chi.length === 0) return null;
    return { tile, from, rob, canHu, canPeng, canGang, chi };
  }

  private openClaims(tile: TileId, from: Seat, rob: boolean) {
    const options = new Map<Seat, ClaimOptions>();
    for (let d = 1; d <= 3; d++) {
      const s = (from + d) % 4;
      const o = this.computeClaim(s, tile, from, rob);
      if (o) options.set(s, o);
    }
    if (options.size === 0) {
      if (rob) this.completeBugang();
      else this.drawTile((from + 1) % 4, false);
      return;
    }
    this.phase = 'claim';
    this.claim = { tile, from, rob, options, decisions: new Map() };
  }

  private actClaim(seat: Seat, a: Action) {
    const cl = this.claim!;
    const o = cl.options.get(seat);
    if (!o || cl.decisions.has(seat)) throw new Error('这家现在不用决定');
    const ok =
      a.type === 'pass'
      || (a.type === 'hu' && o.canHu)
      || (a.type === 'peng' && o.canPeng)
      || (a.type === 'minggang' && o.canGang)
      || (a.type === 'chi' && o.chi.some(([x, y]) => x === a.kinds[0] && y === a.kinds[1]));
    if (!ok) throw new Error(`不能 ${a.type}`);
    // 在记录决定和拿走牌河里的牌之前验证，选错牌型仍可重新选择。
    if (a.type === 'hu' && a.shape !== undefined && !this.huChoices(seat, o).some(h => h.shape === a.shape)) {
      throw new Error('不能胡这个牌型');
    }
    cl.decisions.set(seat, a);
    if (cl.decisions.size === cl.options.size) this.resolveClaims();
  }

  private resolveClaims() {
    const cl = this.claim!;
    this.claim = null;
    const order = [1, 2, 3].map(d => (cl.from + d) % 4).filter(s => cl.options.has(s));
    const dec = (s: Seat) => cl.decisions.get(s)!;
    for (const s of order) {
      if (cl.options.get(s)!.canHu && dec(s).type !== 'hu') this.players[s].passedHu = true;
    }

    const huSeat = order.find(s => dec(s).type === 'hu');
    if (huSeat !== undefined) {
      if (cl.rob) this.pendingBugang = null;
      else this.takeFromRiver(cl.from, cl.tile);
      const action = dec(huSeat) as Extract<Action, { type: 'hu' }>;
      this.win(huSeat, cl.from, cl.tile, cl.rob, action.shape);
      return;
    }
    if (cl.rob) {
      this.completeBugang();
      return;
    }

    const k = kindOf(cl.tile);
    const pg = order.find(s => dec(s).type === 'peng' || dec(s).type === 'minggang');
    if (pg !== undefined) {
      const gang = dec(pg).type === 'minggang';
      const p = this.players[pg];
      this.takeFromRiver(cl.from, cl.tile);
      const mine = p.hand.filter(t => kindOf(t) === k).slice(0, gang ? 3 : 2);
      p.hand = p.hand.filter(t => !mine.includes(t));
      const meld: Meld = {
        type: gang ? 'minggang' : 'peng', tiles: [...mine, cl.tile], from: cl.from, claimed: cl.tile,
      };
      p.melds.push(meld);
      this.anyCall = true;
      this.ev.push({ type: 'meld', seat: pg, meld });
      if (gang) this.drawTile(pg, true);
      else this.beginTurnAfterCall(pg);
      return;
    }

    const cs = order.find(s => dec(s).type === 'chi');
    if (cs !== undefined) {
      const a = dec(cs) as Extract<Action, { type: 'chi' }>;
      const p = this.players[cs];
      this.takeFromRiver(cl.from, cl.tile);
      const used: TileId[] = [];
      for (const kk of a.kinds) used.push(p.hand.find(x => kindOf(x) === kk && !used.includes(x))!);
      p.hand = p.hand.filter(t => !used.includes(t));
      const meld: Meld = {
        type: 'chi', tiles: [...used, cl.tile].sort((x, y) => x - y), from: cl.from, claimed: cl.tile,
      };
      p.melds.push(meld);
      this.anyCall = true;
      this.ev.push({ type: 'meld', seat: cs, meld });
      this.beginTurnAfterCall(cs);
      return;
    }

    this.drawTile((cl.from + 1) % 4, false);
  }

  private takeFromRiver(from: Seat, tile: TileId) {
    const r = this.players[from].river;
    const i = r.lastIndexOf(tile);
    if (i >= 0) r.splice(i, 1);
  }

  private beginTurnAfterCall(s: Seat) {
    this.phase = 'turn';
    this.turn = s;
    this.lastDrawn = null;
    this.afterKong = false;
  }

  private drawTile(s: Seat, fromBack: boolean) {
    if (this.wall.length === 0) {
      this.finish(null);
      return;
    }
    const t = fromBack ? this.wall.pop()! : this.wall.shift()!;
    const p = this.players[s];
    p.hand.push(t);
    p.draws++;
    p.passedHu = false;
    this.phase = 'turn';
    this.turn = s;
    this.lastDrawn = t;
    this.afterKong = fromBack;
    this.ev.push({ type: 'draw', seat: s, tile: t, fromBack });
  }

  private completeBugang() {
    const { seat, tile } = this.pendingBugang!;
    this.pendingBugang = null;
    const m = this.players[seat].melds.find(
      x => x.type === 'peng' && kindOf(x.tiles[0]) === kindOf(tile))!;
    m.type = 'bugang';
    m.tiles.push(tile);
    this.anyCall = true;
    this.ev.push({ type: 'meld', seat, meld: m });
    this.drawTile(seat, true);
  }

  private win(s: Seat, from: Seat | null, tile: TileId, rob: boolean, shape?: Shape) {
    const p = this.players[s];
    const hand = from === null ? p.hand : [...p.hand, tile];
    const choices = this.scoreChoices(s, hand, from, tile, rob);
    const chosen = shape === undefined ? choices[0] : choices.find(h => h.shape === shape);
    if (!chosen) throw new Error('不能胡这个牌型');
    if (from !== null) p.hand.push(tile);
    this.ev.push({ type: 'hu', seat: s, from, tile, zimo: from === null, qiangGang: rob });
    this.finish(chosen);
  }

  /**
   * 按三家合计付分从高到低列出所有牌型。听牌估算传入打牌后的博精张数，不算天胡、地胡、杠开。
   */
  private scoreChoices(s: Seat, hand: TileId[], from: Seat | null, tile: TileId, rob: boolean,
    bo: [number, number] | null = null): HuInfo[] {
    const p = this.players[s];
    const zimo = from === null;
    const options = this.winOptionsFor(p, hand, zimo ? null : tile);
    if (!options.length) return [];

    let jingDiao = false;
    if (zimo) {
      // 天胡没有"刚摸的牌"，任意拿掉一张试
      const candidates = !bo && this.discards === 0 && s === this.dealer ? [...new Set(hand)] : [tile];
      jingDiao = candidates.some(x => {
        const { c, w } = this.split(hand.filter(y => y !== x));
        return isJingDiaoReady(c, w, 4 - p.melds.length);
      });
    }
    const tianHu = !bo && zimo && s === this.dealer && this.discards === 0 && !this.anyCall;
    const diHu = !bo && zimo && s !== this.dealer && p.draws === 1 && !this.anyCall;
    const [boZheng, boFu] = bo ?? [p.boZheng, p.boFu];

    const sum = (h: HuInfo) => h.pay.reduce((a, b) => a + b, 0);
    return options.map(o => {
      const f: HuFactors = {
        winner: s, from, dealer: this.dealer, base: SHAPE_BASE[o.shape], deguo: o.deguo,
        // 十三烂、七星十三烂没有精钓
        jingDiao: jingDiao && o.shape !== 'shisanlan' && o.shape !== 'qixing',
        gangKai: !bo && zimo && this.afterKong, qiangGang: rob, tianHu, diHu,
        boZheng, boFu,
      };
      const pay = huPay(f, this.config.cap);
      return { ...f, tile, shape: o.shape, zimo, pay };
    }).sort((a, b) => sum(b) - sum(a) || b.base - a.base);
  }

  /** 当前可选的胡牌结果，第一项是直接胡牌的默认选择。 */
  huChoices(s: Seat, claim?: ClaimOptions): HuInfo[] {
    const p = this.players[s];
    if (claim) {
      if (!claim.canHu) return [];
      return this.scoreChoices(s, [...p.hand, claim.tile], claim.from, claim.tile, claim.rob);
    }
    if (this.phase !== 'turn' || this.turn !== s || this.lastDrawn === null || !this.huAllowed(s, true)) return [];
    return this.scoreChoices(s, p.hand, null, this.lastDrawn, false);
  }

  previewHu(s: Seat, claim?: ClaimOptions): HuInfo | null {
    return this.huChoices(s, claim)[0] ?? null;
  }

  /** 听牌提示和电脑对手共用同一份可见信息，不能偷看别家的暗杠。 */
  unseenCounts(s: Seat): number[] {
    const p = this.players[s];
    const seen = emptyCounts();
    for (const t of p.hand) seen[kindOf(t)]++;
    for (const q of this.players) {
      for (const t of q.river) seen[kindOf(t)]++;
      for (const m of q.melds) {
        if (m.type === 'angang' && q !== p) continue; // 别人的暗杠扣着
        for (const t of m.tiles) seen[kindOf(t)]++;
      }
    }
    for (const t of [this.upperTile, this.lowerTile]) if (t >= 0) seen[kindOf(t)]++;
    return seen.map(n => Math.max(0, 4 - n));
  }

  /**
   * 听牌提示：s 打掉 discard 以后（不传就是现在手里的牌）等哪些牌、各能胡成什么；没听牌返回 null。
   * 剩几张只按 s 自己看得见的牌算：自己的手牌、各家牌河和明牌、翻开的精。
   */
  tingFor(s: Seat, discard: TileId | null = null): Ting | null {
    const p = this.players[s];
    const hand = discard === null ? p.hand.slice() : p.hand.filter(t => t !== discard);
    if (hand.length % 3 !== 1) return null;
    const bojing = this.config.mode === 'bojing';
    const bo: [number, number] = [p.boZheng, p.boFu];
    if (discard !== null && bojing && this.isWild(discard)) bo[kindOf(discard) === this.jing[0] ? 0 : 1]++;
    const boCount = bo[0] + bo[1];
    const zimoOk = !(bojing && this.config.noBoJing === 'none' && boCount === 0);
    const { c, w } = this.split(hand);
    const jingDiao = isJingDiaoReady(c, w, 4 - p.melds.length);
    // 精钓只能自摸；博精玩法里没博过精只能自摸
    const dianOk = !p.passedHu && !jingDiao && !(bojing && this.config.noBoJing !== 'any' && boCount === 0);

    const left = this.unseenCounts(s);

    // 点炮按闲家放炮估算
    const shooter = [1, 2, 3].map(d => (s + d) % 4).find(x => x !== this.dealer)!;
    const waits: TingWait[] = [];
    for (let k = 0; k < 34; k++) {
      const id = [0, 1, 2, 3].map(i => k * 4 + i).find(t => !hand.includes(t));
      if (id === undefined) continue;
      const full = [...hand, id];
      const draws = this.scoreChoices(s, full, null, id, false, bo);
      if (!draws.length) continue;
      const zimoChoices = zimoOk ? draws : [];
      // 博精玩法里别人博出来的精不能胡。过胡等限制也必须作用到全部备选牌型。
      const dianpaoChoices = dianOk && !(bojing && this.isWildKind(k))
        ? this.scoreChoices(s, full, shooter, id, false, bo) : [];
      waits.push({
        kind: k, left: left[k], zimoChoices, dianpaoChoices,
        zimo: zimoChoices[0] ?? null, dianpao: dianpaoChoices[0] ?? null,
      });
    }
    return waits.length ? { waits, jingDiao } : null;
  }

  private lowerSettlement(): JingSettlement {
    const val = (t: TileId) => {
      const k = kindOf(t);
      return k === this.jing[0] ? 2 : k === this.jing[1] ? 1 : 0;
    };
    const raw = this.players.map(p =>
      [...p.hand, ...p.river, ...p.melds.flatMap(m => m.tiles)].reduce((s, t) => s + val(t), 0));
    const bao = [-1, -1, -1, -1];
    if (this.config.baoChongGuan) {
      this.players.forEach((p, i) => {
        if (raw[i] < 5) return;
        const taken = new Map<Seat, number>();
        for (const m of p.melds) {
          if (m.type === 'chi' && m.claimed !== null && m.from !== null && val(m.claimed) > 0) {
            taken.set(m.from, (taken.get(m.from) ?? 0) + val(m.claimed));
          }
        }
        for (const [k, v] of taken) {
          if (raw[i] - v < 5) { bao[i] = k; break; }
        }
      });
    }
    return settleJing(raw, bao);
  }

  /** 杠分：普通杠每家付一样多；4 张精开杠就是杠精（暗杠、明杠、补杠都算），庄家参与翻倍 */
  private gangDelta(): number[] {
    const kongs = this.players.map(p => p.melds.filter(m => m.type === 'angang' || m.type === 'minggang' || m.type === 'bugang'));
    const points = kongs.map(ms => ms.reduce((s, m) => (this.isWild(m.tiles[0]) ? s : s + (m.type === 'angang' ? 2 : 1)), 0));
    const jingKongers = kongs.flatMap((ms, i) => ms.filter(m => this.isWild(m.tiles[0])).map(() => i));
    const jg = settleJingGang(jingKongers, this.dealer);
    return settleGang(points).map((v, i) => v + jg[i]);
  }

  private finish(hu: HuInfo | null) {
    const lower = this.lowerSettlement();
    const gang = this.gangDelta();
    const huDelta = hu ? payDelta(hu.pay, hu.winner) : [0, 0, 0, 0];
    this.players.forEach((p, i) => (p.score += lower.delta[i] + gang[i] + huDelta[i]));
    const upper = this.upperSettle!;
    const nextDealer = hu && hu.winner !== this.dealer ? (this.dealer + 1) % 4 : this.dealer;
    this.result = {
      handNo: this.handNo,
      dealer: this.dealer,
      hu,
      upper,
      lower,
      gang,
      huDelta,
      total: [0, 1, 2, 3].map(i => upper.delta[i] + lower.delta[i] + gang[i] + huDelta[i]),
      scores: this.players.map(p => p.score),
      nextDealer,
    };
    this.phase = 'end';
    this.lastDrawn = null;
    this.ev.push({ type: 'end', result: this.result });
  }
}
