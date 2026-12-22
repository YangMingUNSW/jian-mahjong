import './style.css';
import { playerDecision } from './playerControl';
import { playOpening, roomOpening, singleOpening } from './opening';
import { readLocal, writeLocal } from './storage';
import { loadAdvisor } from './ai/loadAdvisor';
import { aiDecide } from './ai/ai';
import { MODE_NAME, Mode } from './engine/config';
import { beginHand, nextHand, readSave, Saved } from './session';
import { Action, ClaimOptions, Game, GameEvent, Ting } from './engine/game';
import { Kind, kindName, kindOf, TileId } from './engine/tiles';
import { huMoment, huStyle } from './ui/huStyle';
import { DISCARD_MS, DRAW_DELAY_MS, DRAW_MS, SEAT_PAN } from './ui/motion';
import { sfx, unlockAudio } from './ui/sound';
import { Btn, huSub, sleep, View } from './ui/view';

// 对局控制：电脑按顺序出牌，轮到你时等你点

let HUMAN = 0;
const SAVE_KEY = 'jian-mahjong-v1';
/** 地址后面加 ?auto 是观战模式：四家都由电脑打 */
const params = new URLSearchParams(location.search);
const roomId = import.meta.env.VITE_ROOMS && params.get('room');
const AUTO = !roomId && params.has('auto');
/** ?auto&hold：观战时结算弹窗不自动关（调试画面用） */
const HOLD = params.has('hold');
const AI_DELAY = 650;
/** 打开游戏后的头几次出牌给操作提示，会了就不再挡画面（选精、过胡这类要紧的提醒照旧） */
const TEACH = 2;
let taught = 0;

const view = new View(document.getElementById('app')!, !roomId && !AUTO);
view.human = HUMAN;
let game: Game;
// 仅本机试训入口加载，正常发布和好友房沿用原来的对手。
let trialTurn: ((g: Game, seat: number) => Action) | undefined;
let saved: Saved;
let saveFailed = false;

function save() {
  if (AUTO) return;
  const ok = writeLocal(SAVE_KEY, JSON.stringify(saved));
  if (!ok && !saveFailed) view.callout(null, '本局无法保存', 'small');
  saveFailed = !ok;
}

const MELD_LABEL = { chi: '吃', peng: '碰', minggang: '杠', bugang: '杠', angang: '暗杠' } as const;

// 查看统计或调整动画时，先让当前动作播完，不在弹窗下继续出牌。
let panel: Promise<void> | undefined;
let instantResult = false;

async function show(events: GameEvent[]) {
  if (game.result && !roomId && !AUTO) {
    instantResult = view.skipSettlement;
    if (instantResult) {
      view.lastDiscard = null;
      view.scoreHold = null;
      view.setTing(null);
      view.render(game, { reveal: true, stage: 'instant' });
      return;
    }
  }
  for (const e of events) {
    if (e.type === 'discard') view.lastDiscard = e.tile;
    // 一局打完：名牌上的分先停在上精结算以后，结算演出里再一笔笔到账
    if (e.type === 'end') view.scoreHold = e.result.total.map((t, i) => t - e.result.upper.delta[i]);
  }
  view.render(game);
  // 听牌以后常驻的"听"：剩几张跟着别人打的牌更新
  if (!AUTO) view.setTing(game.phase === 'end' ? null : game.tingFor(HUMAN));
  let wait = 0;
  for (const e of events) {
    switch (e.type) {
      case 'discard':
        if (e.bo) {
          view.callout(e.seat, '博精', 'bo');
          view.fxBo(e.tile);
          wait = Math.max(wait, 800);
        } else {
          wait = Math.max(wait, DISCARD_MS);
        }
        break;
      case 'draw':
        // 电脑会先思考一会儿。轮到本人时，等新牌进手再开放点击。
        if (e.seat === HUMAN && !AUTO) wait = Math.max(wait, DRAW_DELAY_MS + DRAW_MS);
        break;
      case 'meld': {
        const t = e.meld.type;
        if (t === 'chi' || t === 'peng') {
          // 吃碰只报个字，不放特效
          view.callout(e.seat, MELD_LABEL[t], 'plain');
          sfx(t, SEAT_PAN[view.posOf(e.seat)]);
          wait = Math.max(wait, 600);
        } else {
          // 杠：明杠（含补杠）金色，暗杠紫色，杠精更亮
          const jingGang = game.isWild(e.meld.tiles[0]);
          const kind = jingGang ? 'jing' : t === 'angang' ? 'an' : 'ming';
          view.callout(e.seat, jingGang ? '杠精' : MELD_LABEL[t], `gang ${kind}`);
          view.fxGang(e.meld.tiles, kind);
          wait = Math.max(wait, 1000);
        }
        break;
      }
      case 'hu': {
        // 胡牌演出按牌型难度和分数分档，不同名堂各有特效
        const st = huStyle(game.result!.hu!, game.config.cap);
        view.callout(e.seat, e.zimo ? '自摸' : e.qiangGang ? '抢杠' : '胡', `hu t${st.tier}`);
        view.fxHu(e.tile, st, e.from);
        // 镜头推到胡牌那家时就摊牌，特写里能看到胡的那手牌
        setTimeout(() => {
          view.lastDiscard = null;
          view.render(game, { reveal: true });
        }, 450);
        wait = Math.max(wait, huMoment(st));
        break;
      }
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
  if (panel) await panel;
  const events = game.act(seat, a);
  if (game.result) saved = nextHand(game, saved.stats);
  else saved.active!.moves.push([seat, a]);
  save();
  await show(events);
}

function huButtons(done: (a: Action) => void, claim?: ClaimOptions): Btn[] {
  const choices = game.huChoices(HUMAN, claim);
  const type = claim ? 'hu' : 'zimo';
  const buttons: Btn[] = [{
    label: !claim ? '自摸' : claim.rob ? '抢杠' : '胡',
    cls: 'hu',
    tiles: claim ? [kindOf(claim.tile)] : undefined,
    sub: huSub(choices[0]),
    onClick: () => done({ type }),
  }];
  if (choices.length > 1) {
    buttons.push({
      label: '选牌型',
      onClick: async () => {
        const chosen = await view.chooseHu(choices);
        if (chosen) done({ type, shape: chosen.shape });
      },
    });
  }
  return buttons;
}

// 仅单机决策需要模型。动态导入让好友房和关闭提示的普通电脑跳过权重下载。
function offerAdvice(declined = false) {
  if (roomId || AUTO) return;
  const current = game;
  const seat = HUMAN;
  view.setAdvisor(async () => {
    const { advise } = await loadAdvisor(current.config.mode);
    if (current !== game || !current.pendingSeats().includes(seat)) throw Error('该决定已结束');
    return advise(current, seat, declined);
  });
}

let modelWarning = false;
async function computerAction(s: number): Promise<Action> {
  if (trialTurn && view.useTrial && game.phase === 'turn') return trialTurn(game, s);
  if (view.level !== 'neural') return aiDecide(game, s, view.level);
  try {
    return (await loadAdvisor(game.config.mode)).choose(game, s);
  } catch {
    if (!modelWarning) view.callout(null, '智能 AI 不可用，改用进阶', 'small');
    modelWarning = true;
    return aiDecide(game, s, 'smart');
  }
}

function playerAction(claim?: ClaimOptions): Promise<Action> {
  let declined = false;
  return playerDecision(view, done => {
    if (claim) humanClaim(claim, done);
    else humanTurn(done, declined, () => { declined = true; });
  }, async () => {
    const current = game;
    const { plan } = await loadAdvisor(current.config.mode);
    if (current !== game || !current.pendingSeats().includes(HUMAN)) throw Error('该决定已结束');
    return plan(current, HUMAN, declined);
  }, () => {
    view.setAdvisor();
    view.onTileClick = null;
    view.selected = null;
    view.setActions([]);
    view.setHint('');
    view.setTingMarks([]);
    view.showTing(null);
    if (view.onControlChange) view.render(game);
  }, () => {
    view.setTakeover(false);
    view.callout(null, 'AI 暂不可用，请自己打', 'small');
  });
}

function humanTurn(done: (a: Action) => void, declined: boolean, decline: () => void) {
  const o = game.turnOptions();
  const p = game.players[HUMAN];
  // 打掉哪张能听牌、听什么：同一种牌结果一样，按牌种记下来
  const tings = new Map<Kind, Ting | null>();
  const tingOf = (t: TileId) => {
    const k = kindOf(t);
    if (!tings.has(k)) tings.set(k, game.tingFor(HUMAN, t));
    return tings.get(k)!;
  };
  const btns: Btn[] = [];
  for (const k of o.angang) {
    btns.push({ label: game.isWildKind(k) ? '杠精' : '暗杠', cls: 'gang', tiles: [k], onClick: () => done({ type: 'angang', kind: k }) });
  }
  for (const k of o.bugang) btns.push({ label: game.isWildKind(k) ? '杠精' : '补杠', cls: 'gang', tiles: [k], onClick: () => done({ type: 'bugang', kind: k }) });
  if (o.canZimo && !declined) {
    // 能自摸也可以不胡：打一张出去接着等更大的
    const pass: Btn = {
      label: '不胡',
      cls: 'pass',
      onClick: () => {
        decline();
        view.setActions(btns);
        offerAdvice(true);
        view.setHint('不胡：选一张牌打出去，接着等');
      },
    };
    view.setActions([...huButtons(done), ...btns, pass]);
  } else {
    view.setActions(btns);
  }
  view.setTing(null);
  view.setTingMarks(p.hand.filter(t => tingOf(t)));
  const bo = p.boZheng + p.boFu;
  const teach = taught < TEACH;
  view.setHint(declined ? '不胡：选一张牌打出去，接着等' : !teach ? '' : o.canZimo ? '可以自摸了！' : bo || game.config.mode === 'fanjing' || game.config.noBoJing === 'any'
    ? '点一张牌选中，再点一次打出'
    : '点一张牌选中，再点一次打出 · 还没博精，只能自摸');
  offerAdvice(declined);
  view.onTileClick = t => {
    if (view.selected === t) {
      taught++;
      done({ type: 'discard', tile: t });
      return;
    }
    view.selected = t;
    sfx('select', Math.max(-0.4, Math.min(0.4, view.table.tilePos(t).x / 24)));
    view.render(game);
    view.showTing(tingOf(t), `打 ${kindName(kindOf(t))}`);
    if (game.isWild(t) && game.config.mode === 'bojing') {
      const z = kindOf(t) === game.jing[0];
      view.setHint(`再点一次打出 = 博精（${z ? '正精：胡牌分 ×4' : '副精：胡牌分 ×2'}）`);
    } else if (game.isWild(t)) {
      view.setHint(`再点一次打出 ${kindName(kindOf(t))}（精，打出去没有加成；被吃碰杠走就算对方的精分）`);
    } else {
      view.setHint(teach ? `再点一次打出 ${kindName(kindOf(t))}` : '');
    }
  };
}

function humanClaim(o: ClaimOptions, done: (a: Action) => void) {
  const k = kindOf(o.tile);
  const btns: Btn[] = [];
  if (o.canHu) btns.push(...huButtons(done, o));
  if (o.canGang) btns.push({ label: game.isWildKind(k) ? '杠精' : '杠', cls: 'gang', tiles: [k], onClick: () => done({ type: 'minggang' }) });
  if (o.canPeng) btns.push({ label: '碰', cls: 'peng', tiles: [k], onClick: () => done({ type: 'peng' }) });
  for (const c of o.chi) {
    btns.push({ label: '吃', cls: 'chi', tiles: [...c, k].sort((a, b) => a - b), onClick: () => done({ type: 'chi', kinds: c }) });
  }
  btns.push({ label: '过', cls: 'pass', onClick: () => done({ type: 'pass' }) });
  view.setActions(btns);
  offerAdvice();
  const who = view.seatLabel(game, o.from);
  // 谁打了什么桌上看得见，熟了以后只提要紧的：抢杠；过了胡就是过胡，自己摸牌之前不能再胡别人打的牌
  const what = o.rob ? `${who}补杠 ${kindName(k)}，可以抢杠胡` : taught < TEACH ? `${who}打出 ${kindName(k)}` : '';
  const pass = o.canHu ? '过了就是过胡，摸牌前不能再胡别人打的' : '';
  view.setHint([what, pass].filter(Boolean).join(' · '));
}

async function step() {
  if (game.phase === 'turn') {
    const s = game.turn;
    if (s === HUMAN && !AUTO) {
      await play(s, await playerAction());
    } else {
      await sleep(view.takeover ? view.watchDelay : AI_DELAY);
      await play(s, await computerAction(s));
    }
    return;
  }
  if (game.phase === 'claim') {
    for (const s of game.pendingSeats()) {
      if (s === HUMAN && !AUTO) continue;
      await play(s, await computerAction(s));
      if (game.phase !== 'claim') return;
    }
    const o = game.claimOptionsFor(HUMAN);
    if (o) await play(HUMAN, await playerAction(o));
  }
}

async function handLoop() {
  for (;;) {
    view.selected = null;
    view.setTing(null);
    const resume = !!saved.active;
    const opening = await singleOpening(resume, AUTO || view.continuous,
      () => view.chooseOpening(saved.mode, saved.handNo + 1), view.skipOpening);
    let hand;
    try {
      hand = beginHand(saved, g => view.table.prepareHand(g));
    } catch (err) {
      if (!resume) throw err;
      if (!await view.confirm('这局没法恢复。保留上局总分，重新发牌吗？')) {
        location.reload();
        return;
      }
      delete saved.active;
      continue;
    }
    game = hand.game;
    saved.active = hand.active;
    save();
    view.lastDiscard = hand.lastDiscard;
    if (resume) {
      taught = hand.active.moves.filter(([seat, a]) => seat === HUMAN && a.type === 'discard').length;
    }
    await playOpening(view, game, opening);
    view.render(game);
    while (game.phase !== 'end') {
      if (panel) await panel;
      await step();
    }

    const r = game.result!;
    view.lastDiscard = null;
    if (panel) await panel;
    if (!instantResult) {
      view.render(game, { reveal: true });
      await view.settle(game, r, (AUTO && !HOLD) || view.continuous ? 2500 : 0);
    }
    if (panel) await panel;
    await view.showResult(game, r, AUTO && !HOLD ? 4000 : 0, AUTO ? undefined : saved);
  }
}

view.onMenu = async what => {
  if (what === 'watch' || what === 'stats') {
    if (panel || roomId || AUTO) return;
    panel = what === 'watch' ? view.watchSettings() : view.showStats(saved);
    try { await panel; } finally { panel = undefined; }
  } else if (what === 'rules') {
    await view.showRules(game?.config.mode);
  } else if (what === 'quality') {
    view.table.setQuality(!view.table.high);
    view.callout(null, view.table.high ? '画质：高' : '画质：省电', 'small');
  } else if (what === 'restart') {
    if (roomId) {
      if (await view.confirm('返回首页会暂停你的操作。可用原邀请链接在本标签页恢复，确定返回？')) location.assign('/');
      return;
    }
    if (AUTO || await view.confirm('重新开始会清除当前牌局和总分，确定吗？')) {
      if (!AUTO) writeLocal(SAVE_KEY, null);
      location.reload();
    }
  }
};

async function roomLoop(id: string) {
  const {requestRoom,actionIndex} = await import('./online');
  const {restoreTable} = await import('./roomTable');
  for (const selector of ['level', 'advice']) {
    document.querySelector<HTMLElement>(`[data-m="${selector}"]`)!.hidden = true;
  }
  const restart = document.querySelector<HTMLElement>('[data-m="restart"]');
  if (restart) restart.textContent = '返回首页';
  const sound = () => unlockAudio();
  document.addEventListener('pointerdown',sound,{once:true});
  let version = -1;
  let previousHand = -1;
  let finished = -1;
  for (;;) {
    try {
      // 先收首帧，避免较慢的 3D 初始化错过新开局。
      const state = await requestRoom(id);
      await view.table.ready;
      if (state.version === version) {
        await sleep(450);
        continue;
      }
      HUMAN = view.human = state.seat;
      const first = previousHand !== state.table.fields.handNo;
      game = restoreTable(state.table,HUMAN,game);
      previousHand = game.handNo;
      view.lastDiscard = state.table.lastDiscard;
      view.table.prepareHand(game);
      view.setHint('');
      if (first && !game.result) {
        const opening = await roomOpening(sessionStorage, id, game,
          () => view.chooseOpening(game.config.mode, game.handNo, true));
        await playOpening(view, game, opening);
      }
      await show(first ? [] : state.table.events);
      version = state.version;
      if (game.result) {
        if (finished !== game.handNo) {
          view.render(game,{reveal:true});
          await view.settle(game,game.result);
          await view.showResult(game,game.result);
          finished = game.handNo;
        }
        if (HUMAN === 0) await requestRoom(id,'start',version);
        else view.setHint('等待房主开始下一局');
      } else if (state.moves.length) {
        const action = await playerAction(game.claimOptionsFor(HUMAN) ?? undefined);
        const index = actionIndex(state,action);
        if (index < 0) throw Error('操作已更新');
        await requestRoom(id,'move',version,index);
      } else {
        view.setHint(game.phase === 'claim' ? '等待其他玩家响应' : '等待' + view.seatLabel(game,game.turn) + '出牌');
      }
    } catch {
      // 丢包时只查新状态，避免把同一手操作重复发送。
      version = -1;
      view.setHint('正在重新同步牌桌…');
      await sleep(1200);
    }
  }
}

async function boot() {
  if (roomId) return roomLoop(roomId);
  if (import.meta.env.DEV && import.meta.env.VITE_AI_TRIAL) {
    const { trainedTurn } = await import('../training/simulator');
    const model = await (await fetch('/training-model.json')).json();
    trialTurn = (g, seat) => trainedTurn(g, seat, model);
    view.trialMode = model.mode;
  }
  const previous = AUTO ? null : readSave(readLocal(SAVE_KEY));
  const autoMode: Mode = params.get('mode') === 'bojing' ? 'bojing' : 'fanjing';
  const startInfo = previous ? {
    scores: previous.scores, mode: MODE_NAME[previous.mode], handNo: previous.handNo, active: !!previous.active,
  } : null;
  const choice = AUTO ? autoMode : await view.showStart(startInfo);
  if (AUTO) {
    await view.table.ready;
    unlockAudio();
  }
  saved = choice === 'continue' && previous
    ? previous
    : nextHand(new Game({ config: { mode: choice === 'bojing' ? 'bojing' : 'fanjing' } }));
  if (view.trialMode === 'both' || view.trialMode === saved.mode) view.enableTrial();
  else view.trialMode = undefined;
  await handLoop();
}

if (import.meta.env.DEV) Object.assign(window, { __jm: { view, game: () => game, huStyle } });

void boot();
