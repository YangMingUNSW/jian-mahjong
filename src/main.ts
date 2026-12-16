import './style.css';
import { aiClaim, aiTurn } from './ai/ai';
import { MODE_NAME, Mode } from './engine/config';
import { Action, ClaimOptions, Game, GameEvent } from './engine/game';
import { kindName, kindOf } from './engine/tiles';
import { isMuted, setMuted, sfx, unlockAudio } from './ui/sound';
import { Btn, sleep, View } from './ui/view';

// 对局控制：电脑按顺序出牌，轮到你时等你点

const HUMAN = 0;
const SAVE_KEY = 'jian-mahjong-v1';
/** 地址后面加 ?auto 是观战模式：四家都由电脑打 */
const params = new URLSearchParams(location.search);
const AUTO = params.has('auto');
/** ?auto&hold：观战时结算弹窗不自动关（调试画面用） */
const HOLD = params.has('hold');
const AI_DELAY = 650;

interface Saved { scores: number[]; dealer: number; handNo: number; mode?: Mode }

const view = new View(document.getElementById('app')!);
view.human = HUMAN;
let game: Game;

function load(): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null');
    if (s && Array.isArray(s.scores) && s.scores.length === 4) return s as Saved;
  } catch {
    // 存档坏了就当没有
  }
  return null;
}

function save() {
  const dealer = game.result ? game.result.nextDealer : game.dealer;
  const s: Saved = { scores: game.players.map(p => p.score), dealer, handNo: game.handNo, mode: game.config.mode };
  localStorage.setItem(SAVE_KEY, JSON.stringify(s));
}

const MELD_LABEL = { chi: '吃', peng: '碰', minggang: '杠', bugang: '杠', angang: '暗杠' } as const;

async function show(events: GameEvent[]) {
  for (const e of events) if (e.type === 'discard') view.lastDiscard = e.tile;
  view.render(game);
  let wait = 0;
  for (const e of events) {
    switch (e.type) {
      case 'discard':
        if (e.bo) {
          view.callout(e.seat, '博精', 'bo');
          sfx('bo');
          view.fxBo(e.tile);
          wait = Math.max(wait, 800);
        } else {
          wait = Math.max(wait, 340);
        }
        break;
      case 'draw':
        if (e.seat === HUMAN) sfx('draw');
        break;
      case 'meld': {
        const jingGang = e.meld.type === 'angang' && game.isWild(e.meld.tiles[0]);
        const cls = e.meld.type === 'chi' ? 'chi' : e.meld.type === 'peng' ? 'peng' : 'gang';
        view.callout(e.seat, jingGang ? '杠精' : MELD_LABEL[e.meld.type], cls);
        view.fxMeld(e.meld);
        sfx('call');
        wait = Math.max(wait, 850);
        break;
      }
      case 'hu':
        view.callout(e.seat, e.zimo ? '自摸' : e.qiangGang ? '抢杠' : '胡', 'hu');
        view.fxHu(e.tile);
        sfx('hu');
        // 镜头推到胡牌那家时就摊牌，特写里能看到胡的那手牌
        setTimeout(() => {
          view.lastDiscard = null;
          view.render(game, { reveal: true });
        }, 450);
        wait = Math.max(wait, 2400);
        break;
      case 'end':
        if (!e.result.hu) {
          view.callout(null, '荒庄', 'small');
          wait = Math.max(wait, 1200);
        }
        break;
      default:
        break;
    }
  }
  if (wait) await sleep(wait);
}

async function play(seat: number, a: Action) {
  await show(game.act(seat, a));
}

function humanTurn(): Promise<Action> {
  return new Promise(resolve => {
    const o = game.turnOptions();
    const p = game.players[HUMAN];
    const done = (a: Action) => {
      view.onTileClick = null;
      view.selected = null;
      view.setActions([]);
      view.setHint('');
      resolve(a);
    };
    const btns: Btn[] = [];
    if (o.canZimo) btns.push({ label: '自摸', cls: 'hu', onClick: () => done({ type: 'zimo' }) });
    for (const k of o.angang) {
      btns.push({ label: game.isWildKind(k) ? '杠精' : '暗杠', cls: 'gang', tiles: [k], onClick: () => done({ type: 'angang', kind: k }) });
    }
    for (const k of o.bugang) btns.push({ label: '补杠', cls: 'gang', tiles: [k], onClick: () => done({ type: 'bugang', kind: k }) });
    view.setActions(btns);
    const bo = p.boZheng + p.boFu;
    view.setHint(o.canZimo ? '可以自摸了！' : bo || game.config.mode === 'fanjing' || game.config.noBoJing === 'any'
      ? '点一张牌选中，再点一次打出'
      : '点一张牌选中，再点一次打出 · 还没博精，只能自摸');
    view.onTileClick = t => {
      if (view.selected === t) {
        done({ type: 'discard', tile: t });
        return;
      }
      view.selected = t;
      view.render(game);
      if (game.isWild(t) && game.config.mode === 'bojing') {
        const z = kindOf(t) === game.jing[0];
        view.setHint(`再点一次打出 = 博精（${z ? '正精：胡牌分 ×4' : '副精：胡牌分 ×2'}）`);
      } else if (game.isWild(t)) {
        view.setHint(`再点一次打出 ${kindName(kindOf(t))}（精，打出去没有加成；被吃碰杠走就算对方的精分）`);
      } else {
        view.setHint(`再点一次打出 ${kindName(kindOf(t))}`);
      }
    };
  });
}

function humanClaim(o: ClaimOptions): Promise<Action> {
  return new Promise(resolve => {
    const done = (a: Action) => {
      view.setActions([]);
      view.setHint('');
      resolve(a);
    };
    const k = kindOf(o.tile);
    const btns: Btn[] = [];
    if (o.canHu) btns.push({ label: o.rob ? '抢杠' : '胡', cls: 'hu', tiles: [k], onClick: () => done({ type: 'hu' }) });
    if (o.canGang) btns.push({ label: '杠', cls: 'gang', tiles: [k], onClick: () => done({ type: 'minggang' }) });
    if (o.canPeng) btns.push({ label: '碰', cls: 'peng', tiles: [k], onClick: () => done({ type: 'peng' }) });
    for (const c of o.chi) {
      btns.push({ label: '吃', cls: 'chi', tiles: [...c, k].sort((a, b) => a - b), onClick: () => done({ type: 'chi', kinds: c }) });
    }
    btns.push({ label: '过', cls: 'pass', onClick: () => done({ type: 'pass' }) });
    view.setActions(btns);
    const who = view.seatLabel(game, o.from);
    view.setHint(o.rob ? `${who}补杠 ${kindName(k)}，可以抢杠胡` : `${who}打出 ${kindName(k)}`);
  });
}

async function step() {
  if (game.phase === 'turn') {
    const s = game.turn;
    if (s === HUMAN && !AUTO) {
      await play(s, await humanTurn());
    } else {
      await sleep(AI_DELAY);
      await play(s, aiTurn(game, s));
    }
    return;
  }
  if (game.phase === 'claim') {
    for (const s of game.pendingSeats()) {
      if (s === HUMAN && !AUTO) continue;
      await play(s, aiClaim(game, s, game.claimOptionsFor(s)!));
      if (game.phase !== 'claim') return;
    }
    const o = game.claimOptionsFor(HUMAN);
    if (o) await play(HUMAN, await humanClaim(o));
  }
}

async function handLoop() {
  for (;;) {
    view.lastDiscard = null;
    view.selected = null;
    game.startHand();
    view.render(game, { stage: 'wall', scoreAdjust: game.upperSettle!.delta, hideJing: true, jingShown: 0 });
    view.table.sweepIn();
    sfx('rise');
    await sleep(2200);
    await view.intro(game);
    view.render(game);
    while (game.phase !== 'end') await step();

    const r = game.result!;
    if (!AUTO) save();
    view.lastDiscard = null;
    view.render(game, { reveal: true });
    view.floatDeltas(r.total.map((t, i) => t - r.upper.delta[i]));
    await sleep(1800);
    await view.showResult(game, r, AUTO && !HOLD ? 4000 : 0);
  }
}

view.onMenu = async what => {
  if (what === 'rules') {
    await view.showRules(game?.config.mode);
  } else if (what === 'sound') {
    setMuted(!isMuted());
    view.callout(null, isMuted() ? '音效关' : '音效开', 'small');
  } else if (what === 'quality') {
    view.table.setQuality(!view.table.high);
    view.callout(null, view.table.high ? '画质：高' : '画质：省电', 'small');
  } else if (what === 'restart') {
    if (await view.confirm('重新开始会把总分清零，确定吗？')) {
      localStorage.removeItem(SAVE_KEY);
      location.reload();
    }
  }
};

async function boot() {
  const saved = load();
  // 早期的存档没记玩法，那时只有博精规则
  const savedMode = saved?.mode ?? 'bojing';
  const autoMode: Mode = params.get('mode') === 'bojing' ? 'bojing' : 'fanjing';
  const startInfo = saved ? { scores: saved.scores, mode: MODE_NAME[savedMode] } : null;
  const [choice] = await Promise.all([AUTO ? autoMode : view.showStart(startInfo), view.table.ready]);
  unlockAudio();
  if (choice === 'continue' && saved) {
    game = new Game({ scores: saved.scores, dealer: saved.dealer, config: { mode: savedMode } });
    game.handNo = saved.handNo;
  } else {
    if (!AUTO) localStorage.removeItem(SAVE_KEY);
    game = new Game({ config: { mode: choice === 'bojing' ? 'bojing' : 'fanjing' } });
  }
  await handLoop();
}

if (import.meta.env.DEV) Object.assign(window, { __jm: { view, game: () => game } });

void boot();
