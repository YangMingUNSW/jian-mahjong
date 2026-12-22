import type { Saved } from '../session';
import type { OpeningChoice } from '../opening';
import type { Advice } from '../ai/advisor';
import type { Level } from '../ai/ai';
import { readLocal, writeLocal } from '../storage';
import type { Game, HandResult, HuInfo, Seat, Ting, TingWait } from '../engine/game';
import { MODE_NAME, Mode } from '../engine/config';
import { SHAPE_BASE, SHAPE_NAME } from '../engine/hand';
import { huLabels } from '../engine/scoring';
import { Kind, kindName, kindOf, TileId } from '../engine/tiles';
import { Ceremony } from './ceremony';
import { fan, HuStyle, huStyle } from './huStyle';
import { CONTACT_MS, HU_HIT_MS, MELD_MS } from './motion';
import { cycleEffects, getEffects, snd, getVolume, isMuted, setMuted, setVolume, sfx, unlockAudio } from './sound';
import { SyncOpts, Table3D } from './table3d';
import { faceSvg } from './tileface';

// 画面：底层是 3D 牌桌（table3d.ts），上面盖一层网页元素：名牌、精牌、按钮、提示、大字和弹窗。
// 网页层按 1280 × 720 设计，跟着窗口整体缩放；屏幕比 16:9 宽时舞台跟着变宽（不留黑边）。
// 手机横屏是"紧凑"模式：舞台逻辑高度只有 500，同样的字和按钮在屏幕上就大了一截。

export const W = 1280;
export const H = 720;
const COMPACT_H = 500;
const NAMES = ['你', '下家', '对家', '上家'];
const WINDS = ['东', '南', '西', '北'];
const CALLOUT_AT: [number, number][] = [[640, 455], [1010, 330], [640, 175], [270, 330]];

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export interface Btn {
  label: string;
  /** 按钮上第二行的小字 */
  sub?: string;
  cls?: string;
  tiles?: Kind[];
  onClick: () => void;
}

export interface RenderOpts {
  reveal?: boolean;
  /** 显示时从总分里先扣掉的数（开局动画里上精分还没"到账"） */
  scoreAdjust?: number[];
  /** 下精还没翻开：不标精 */
  hideJing?: boolean;
  /** 中控台上翻开了几张精牌，默认 2 */
  jingShown?: number;
  /** wall：开局码牌墙；deal：从牌墙发牌 */
  stage?: SyncOpts['stage'];
}

const addArr = (a: number[], b: number[]) => a.map((x, i) => x + b[i]);

// 喊字用的毛笔字体（莫大毛笔，OFL，只截了用到的字），见 CREDITS.md
const brush = new FontFace('JM Brush', `url(${import.meta.env.BASE_URL}media/fonts/brush-callout.woff2)`);
document.fonts.add(brush);
void brush.load().catch(() => undefined);

/** 喊字后面那一笔墨：圆头起笔、中段饱满、尾巴收细带飞白，边缘有一点起伏。当遮罩用，颜色由 CSS 给 */
function brushStroke(): string {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const ph = Array.from({ length: 6 }, () => rnd() * 6.28);
  // 边缘起伏：几个低频正弦叠起来，再加一点细小的毛刺
  const wobble = (k: number, i: number) =>
    2.6 * Math.sin(k * 7 + ph[i]) + 1.6 * Math.sin(k * 17 + ph[i + 2]) + 0.8 * Math.sin(k * 43 + ph[i + 4]) + (rnd() - 0.5) * 0.9;
  const width = (k: number) => {
    const head = Math.sqrt(Math.min(1, k / 0.05));
    const tail = k < 0.62 ? 1 : Math.pow(1 - (k - 0.62) / 0.38, 0.8);
    return 33 * head * (0.35 + 0.65 * tail) * (1 + 0.08 * Math.sin(k * 5 + 1));
  };
  const center = (k: number) => 54 + 4 * Math.sin(k * 3.2 + 0.4) - 7 * k;
  const top: string[] = [];
  const bot: string[] = [];
  for (let x = 8; x <= 392; x += 4) {
    const k = (x - 8) / 384;
    const w = width(k);
    top.push(`${x},${(center(k) - w + wobble(k, 0)).toFixed(1)}`);
    bot.push(`${x},${(center(k) + w + wobble(k, 1)).toFixed(1)}`);
  }
  let d = `M${top.join('L')}L${bot.reverse().join('L')}Z`;
  // 飞白：尾段里挖出几道两头尖的细缝（evenodd 让它们变成镂空）
  for (let i = 0; i < 9; i++) {
    const k0 = 0.5 + rnd() * 0.3;
    const k1 = Math.min(0.97, k0 + 0.12 + rnd() * 0.2);
    const off = (rnd() - 0.5) * 1.4;
    const x0 = 8 + k0 * 384;
    const x1 = 8 + k1 * 384;
    const y0 = center(k0) + off * width(k1) * 0.8;
    const y1 = center(k1) + off * width(k1) * 0.8;
    const h = 0.6 + rnd() * 1.4;
    const xm = (x0 + x1) / 2;
    const ym = (y0 + y1) / 2;
    d += `M${x0},${y0}Q${xm},${ym - h} ${x1},${y1}Q${xm},${ym + h} ${x0},${y0}Z`;
  }
  // 溅点：起笔和收笔附近零星几滴
  for (let i = 0; i < 6; i++) {
    const head = i < 3;
    const cx = head ? 4 + rnd() * 26 : 360 + rnd() * 36;
    const cy = center(head ? 0 : 1) + (rnd() - 0.5) * 60;
    const r = 0.8 + rnd() * 2.4;
    d += `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100" preserveAspectRatio="none"><path fill-rule="evenodd" d="${d}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
document.documentElement.style.setProperty('--brush', brushStroke());

function div(cls: string, html = ''): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  return d;
}

const tileHtml = (k: Kind, cls = '') => `<div class="t ${cls}">${faceSvg(k)}</div>`;

const paySum = (h: HuInfo) => h.pay.reduce((a, b) => a + b, 0);

/** 一把胡牌的简要说明：牌型和德国、精钓这些名堂 */
export function huBrief(h: HuInfo): string {
  const tags = [h.tianHu && '天胡', h.diHu && '地胡', h.deguo && '德国', h.jingDiao && '精钓', h.gangKai && '杠开', h.qiangGang && '抢杠']
    .filter(Boolean);
  return [SHAPE_NAME[h.shape], ...tags].join(' · ');
}

/** 胡牌按钮上的小字 */
export function huSub(h: HuInfo | null): string | undefined {
  return h ? `${huBrief(h)} · +${paySum(h)}` : undefined;
}

/** 听牌面板：等哪些牌、各剩几张、胡成什么、自摸和点炮各赢多少 */
const WAITS_PER_PAGE = 7;
function tingHtml(t: Ting, title: string, page: number): string {
  const best = (w: TingWait) => Math.max(w.zimo ? paySum(w.zimo) : 0, w.dianpao ? paySum(w.dianpao) : 0);
  const left = t.waits.reduce((a, w) => a + w.left, 0);
  const pages = Math.ceil(t.waits.length / WAITS_PER_PAGE);
  const ranked = pages > 1 ? [...t.waits].sort((a, b) =>
    Number(!a.left) - Number(!b.left) || best(b) - best(a) || a.kind - b.kind) : t.waits;
  const ws = ranked.slice(page * WAITS_PER_PAGE, (page + 1) * WAITS_PER_PAGE);
  const top = Math.max(0, ...t.waits.filter(w => w.left).map(best));
  const item = (w: TingWait) => {
    const h = w.zimo ?? w.dianpao;
    const pts = !w.zimo && !w.dianpao ? '<span class="no">还没博精，胡不了</span>'
      : (w.zimo ? `自摸 <b>+${paySum(w.zimo)}</b>` : '')
        + (w.dianpao ? `${w.zimo ? '<br>' : ''}点炮 <b>+${paySum(w.dianpao)}</b>` : '<br><span class="no">只能自摸</span>');
    const tags = h ? huBrief(h).split(' · ').slice(1).join(' ') : '';
    const count = new Set([...w.zimoChoices, ...w.dianpaoChoices].map(c => c.shape)).size;
    const compare = count > 1
      ? `<button class="compare" data-kind="${w.kind}" aria-label="比较${kindName(w.kind)}的${count}种牌型">${count}种 ›</button>`
      : '';
    return `<div class="w${w.left ? '' : ' none'}${w.left && top && best(w) === top && t.waits.length > 1 ? ' best' : ''}">`
      + `<div class="t">${faceSvg(w.kind)}</div><div class="left">剩 ${w.left} 张</div>`
      + `<div class="shape">${h ? SHAPE_NAME[h.shape] : ''}</div><div class="tags">${tags}${compare}</div><div class="pts">${pts}</div></div>`;
  };
  const head = t.jingDiao
    ? `${title} · <b>精钓</b>：摸到什么都胡（只能自摸）`
    : `${title} · 听 ${t.waits.length} 种，还剩 ${left} 张`;
  const pager = pages === 1 ? '' : `<div class="pager">
    <button aria-label="上一页" data-step="-1">‹</button>${page + 1} / ${pages}<button aria-label="下一页" data-step="1">›</button>
  </div>`;
  return `<div class="th"><span>${head}</span>${pager}</div><div class="ws">${ws.map(item).join('')}</div>`;
}

/** 点同一张听牌比较所有牌型。只预览，不改变选牌或替玩家决定胡法。 */
function waitDetails(w: TingWait): string {
  const list = (label: string, choices: HuInfo[]) => choices.length
    ? `<section><h4>${label}</h4>${choices.map(h =>
      `<div><span>${huBrief(h)}</span><b>+${paySum(h)}</b></div>`).join('')}</section>`
    : '';
  return `<div class="th"><span>${kindName(w.kind)} · 剩 ${w.left} 张</span>
    <button class="back" data-back>‹ 返回听牌</button></div>
    <div class="wait-detail">${tileHtml(w.kind)}
      ${list(w.dianpao ? '自摸' : '只能自摸', w.zimoChoices)}
      ${list('点炮 · 按闲家放炮估算', w.dianpaoChoices)}
    </div>`;
}

const levels = { classic: '经典', smart: '进阶', neural: '智能 AI' };
const speeds = { slow: '慢速', normal: '正常', fast: '快速' };
const delays = { slow: 3000, normal: 1500, fast: 500 };
type Speed = keyof typeof speeds;
const hints = { off: '关闭', manual: '手动', auto: '自动' };
type Difficulty = Level | 'neural';
type HintMode = keyof typeof hints;

export class View {
  readonly stage: HTMLDivElement;
  readonly table: Table3D;
  readonly fx: HTMLDivElement;
  private plates: HTMLDivElement[] = [];
  private jingBox: HTMLDivElement;
  private actions: HTMLDivElement;
  private hint: HTMLDivElement;
  private banner: HTMLDivElement;
  private tingMarks: HTMLDivElement;
  private tingPanel: HTMLDivElement;
  private tingPage = 0;
  private tingChip: HTMLButtonElement;
  private markIds: TileId[] = [];
  private standing: Ting | null = null;
  private chipOpen = false;
  private ceremony: Ceremony;
  private last: { g: Game; o: RenderOpts } | null = null;
  /** 结算精分时亮在各家面前的精 */
  private spot: SyncOpts['spot'];
  /** 名牌上的分先扣掉这些（结算演出里分数一笔笔"到账"） */
  scoreHold: number[] | null = null;
  private scale = 1;
  /** 舞台的逻辑宽高（桌面 16:9 是 1280 × 720） */
  private sw = W;
  private sh = H;
  /** 开局演完了：精框里只留本局的正副精 */
  private playing = false;
  level: Difficulty = 'classic';
  private hintMode: HintMode = 'manual';
  private speed: Speed = 'normal';
  private controlled = false;
  skipOpening = false;
  skipSettlement = false;
  private autoNext = true;
  get continuous() { return this.takeover && this.autoNext; }
  get takeover() { return this.controlled; }
  get watchDelay() { return delays[this.speed]; }
  onControlChange?: () => void;
  private cancelControl = document.createElement('button');
  private adviceButton = document.createElement('button');
  private adviceMark = div('advice-mark', 'AI');
  private recommendation?: TileId;
  private provider?: () => Promise<Advice>;
  private generation = 0;
  trialMode?: Mode | 'both';
  useTrial = false;
  enableTrial() {
    this.useTrial = true;
    this.level = 'smart';
    this.syncSettings();
  }
  private clickCb: ((t: TileId) => void) | null = null;
  human: Seat = 0;
  selected: TileId | null = null;
  lastDiscard: TileId | null = null;
  onMenu: ((what: 'rules' | 'quality' | 'restart' | 'watch' | 'stats') => void) | null = null;

  constructor(root: HTMLElement, private readonly singlePlayer = true) {
    if (singlePlayer) {
      this.skipOpening = readLocal('jian-mahjong-skipOpening') === '1';
      this.skipSettlement = readLocal('jian-mahjong-skipSettlement') === '1';
      this.autoNext = readLocal('jian-mahjong-autoNext') !== '0';
    }
    const savedSpeed = readLocal('jian-mahjong-speed');
    if (savedSpeed === 'slow' || savedSpeed === 'fast') this.speed = savedSpeed;
    const savedLevel = readLocal('jian-mahjong-level');
    const savedHint = readLocal('jian-mahjong-hints');
    if (savedLevel === 'neural' || savedLevel === 'smart') this.level = savedLevel;
    if (savedHint === 'auto' || savedHint === 'off') this.hintMode = savedHint;
    const gl = div('gl');
    root.appendChild(gl);
    this.table = new Table3D(gl);
    this.table.onPick = t => this.clickCb?.(t);
    this.stage = div('stage');
    for (let pos = 0; pos < 4; pos++) {
      const p = div('plate');
      p.dataset.pos = String(pos);
      this.plates.push(p);
      this.stage.appendChild(p);
    }
    this.jingBox = div('jingbox');
    this.actions = div('actions');
    this.hint = div('hint');
    this.banner = div('banner');
    // 菜单平时收成一个小按钮，点开才有规则、音效、画质、电脑和重开
    const menu = div('menu', '<button class="mt" aria-label="菜单">☰</button><div class="ml">'
      + '<button data-m="rules">规则</button>'
      + '<div class="volume"><button data-m="sound"></button><input type="range" min="0" max="100" aria-label="音量"></div>'
      + '<button data-m="effects"></button><button data-m="quality">画质</button><button data-m="level"></button><button data-m="control"></button><button data-m="advice"></button><button data-m="speed"></button><button data-m="watch">动画与续局</button><button data-m="stats">观战统计</button><button data-m="restart">重开</button></div>');
    const sound = menu.querySelector<HTMLButtonElement>('[data-m="sound"]')!;
    const slider = menu.querySelector<HTMLInputElement>('.volume input')!;
    const effects = menu.querySelector<HTMLButtonElement>('[data-m="effects"]')!;
    const syncVolume = () => {
      sound.textContent = isMuted() ? '音效 · 关' : `音效 · ${getVolume()}%`;
      sound.setAttribute('aria-label', isMuted() ? '打开音效' : '静音');
      effects.textContent = `演出 · ${getEffects()}%`;
      slider.value = String(getVolume());
    };
    syncVolume();
    slider.oninput = () => {
      unlockAudio();
      setVolume(slider.valueAsNumber);
      syncVolume();
    };
    slider.onchange = () => sfx('tile');
    this.cancelControl.className = 'cancel-control';
    this.cancelControl.innerHTML = '<b>AI 接管中</b><span>取消接管</span>';
    this.cancelControl.onclick = () => this.setTakeover(false);
    this.adviceButton.className = 'advice';
    this.adviceButton.hidden = this.adviceMark.hidden = true;
    this.adviceButton.setAttribute('aria-live', 'polite');
    this.adviceButton.onclick = () => {
      if (this.adviceButton.classList.contains('show')) this.resetAdvice();
      else void this.showAdvice();
    };
    menu.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      if (b.classList.contains('mt')) {
        menu.classList.toggle('open');
        return;
      }
      const m = b.dataset.m;
      if (m === 'effects') {
        unlockAudio();
        cycleEffects();
        syncVolume();
        snd.stamp();
        return;
      }
      if (m === 'sound') {
        unlockAudio();
        setMuted(!isMuted());
        syncVolume();
        if (!isMuted()) sfx('tile');
        return;
      }
      menu.classList.remove('open');
      if (m === 'level') {
        if (this.trialMode && this.level === 'neural' && !this.useTrial) {
          this.enableTrial();
          this.callout(null, '电脑 · 训练版', 'small');
          return;
        }
        this.setLevel(this.useTrial ? 'classic' : this.level === 'classic' ? 'smart' : this.level === 'smart' ? 'neural' : 'classic');
        this.callout(null, '电脑 · ' + levels[this.level], 'small');
        return;
      }
      if (m === 'control') {
        this.setTakeover(!this.takeover);
        return;
      }
      if (m === 'speed') {
        this.setSpeed(this.speed === 'normal' ? 'fast' : this.speed === 'fast' ? 'slow' : 'normal');
        this.callout(null, '观摩 · ' + speeds[this.speed], 'small');
        return;
      }
      if (m === 'advice') {
        this.setHintMode(this.hintMode === 'manual' ? 'auto' : this.hintMode === 'auto' ? 'off' : 'manual');
        return;
      }
      if (m) this.onMenu?.(m as 'rules' | 'quality' | 'restart' | 'watch' | 'stats');
    });
    // 点别处收起
    document.addEventListener('pointerdown', e => {
      if (!menu.contains(e.target as Node)) menu.classList.remove('open');
    });
    this.fx = div('fx');
    this.tingMarks = div('tingmarks');
    this.tingPanel = div('tingpanel');
    this.tingChip = document.createElement('button');
    this.tingChip.className = 'tingchip';
    this.tingChip.onclick = ev => {
      ev.stopPropagation();
      this.chipOpen = !this.chipOpen;
      this.showTing(this.chipOpen ? this.standing : null, '听牌');
    };
    this.stage.append(this.cancelControl, this.adviceButton, this.adviceMark, this.tingMarks, this.jingBox, this.actions, this.hint, this.tingPanel, this.tingChip, this.banner, menu, this.fx);
    this.syncSettings();
    root.appendChild(this.stage);
    // 竖着拿手机时提示横过来（只在手机上，见样式表）
    root.appendChild(div('rotate-tip', '<div class="ph"></div><b>把手机横过来玩</b><span>竖屏太窄，牌桌放不下</span>'));
    // 量刘海、底部横条占掉的地方
    const probe = div('safe-probe');
    root.appendChild(probe);
    const fit = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const compact = matchMedia('(pointer: coarse)').matches && Math.min(vw, vh) < 560;
      const cs = getComputedStyle(probe);
      const [il, ir, it, ib] = compact
        ? [cs.paddingLeft, cs.paddingRight, cs.paddingTop, cs.paddingBottom].map(v => parseFloat(v) || 0)
        : [0, 0, 0, 0];
      const aw = vw - il - ir;
      const ah = vh - it - ib;
      this.sh = compact ? COMPACT_H : H;
      this.sw = Math.max(Math.round((this.sh * W) / H), Math.round((this.sh * aw) / ah));
      this.scale = Math.min(aw / this.sw, ah / this.sh);
      const st = this.stage.style;
      st.width = `${this.sw}px`;
      st.height = `${this.sh}px`;
      st.left = `${il + aw / 2}px`;
      st.top = `${it + ah / 2}px`;
      st.setProperty('--k', String(this.sh / H));
      st.transform = `translate(-50%, -50%) scale(${this.scale})`;
      this.stage.classList.toggle('compact', compact);
      this.table.setCompact(compact);
      // 等 3D 那边按新尺寸改完镜头再摆标记
      requestAnimationFrame(() => this.placeTingMarks());
    };
    window.addEventListener('resize', fit);
    fit();
    this.ceremony = new Ceremony({
      stage: this.stage,
      table: this.table,
      scale: () => this.scale,
      size: () => ({ w: this.sw, h: this.sh }),
      posOf: s => this.posOf(s),
      plateCenter: s => {
        const pl = this.plates[this.posOf(s)];
        return { x: pl.offsetLeft + pl.offsetWidth / 2, y: pl.offsetTop + pl.offsetHeight / 2 };
      },
      shortName: s => NAMES[this.posOf(s)],
      seatLabel: (g, s) => this.seatLabel(g, s),
      floatDeltas: d => this.floatDeltas(d),
      setBanner: (t, sub) => this.setBanner(t, sub),
    });
  }

  private syncSettings() {
    const level = this.stage.querySelector<HTMLButtonElement>('[data-m="level"]')!;
    level.textContent = '电脑 · ' + (this.useTrial ? '训练版' : levels[this.level]);
    this.cancelControl.hidden = !this.takeover;
    const menuSetting = (name: string, label: string, visible: boolean) => {
      const b = this.stage.querySelector<HTMLButtonElement>(`[data-m="${name}"]`)!;
      b.textContent = label;
      b.hidden = !this.singlePlayer || !visible;
    };
    menuSetting('watch', '动画与续局', true);
    menuSetting('stats', '观战统计', true);
    menuSetting('control', this.takeover ? '取消接管' : 'AI 接管', true);
    menuSetting('speed', '观摩 · ' + speeds[this.speed], this.takeover);
    menuSetting('advice', 'AI 提示 · ' + hints[this.hintMode], !this.takeover);
    this.stage.classList.toggle('controlled', this.takeover);
    for (const b of this.stage.querySelectorAll<HTMLButtonElement>('[data-player], [data-speed]')) {
      const pressed = b.dataset.speed === this.speed || b.dataset.player === (this.takeover ? 'ai' : 'self');
      b.setAttribute('aria-pressed', String(pressed));
    }
    for (const b of this.stage.querySelectorAll<HTMLButtonElement>('[data-level], [data-advice]')) {
      b.setAttribute('aria-pressed', String(b.dataset.level === this.level || b.dataset.advice === this.hintMode));
    }
  }

  setTakeover(enabled: boolean) {
    if (!this.singlePlayer || enabled === this.controlled) return;
    this.controlled = enabled;
    this.syncSettings();
    this.onControlChange?.();
  }

  private setSpeed(value: Speed) {
    this.speed = value;
    writeLocal('jian-mahjong-speed', value);
    this.syncSettings();
  }

  previewAction(advice: Advice) {
    this.setHint(['AI · ' + advice.title, advice.detail].filter(Boolean).join('　'));
    if (advice.tile !== undefined) {
      this.recommendation = advice.tile;
      this.adviceMark.hidden = false;
      this.rerender();
    }
  }

  private setLevel(value: Difficulty) {
    this.useTrial = false;
    this.level = value;
    writeLocal('jian-mahjong-level', value);
    this.syncSettings();
  }

  private setHintMode(value: HintMode) {
    this.hintMode = value;
    writeLocal('jian-mahjong-hints', value);
    this.syncSettings();
    this.setAdvisor(this.provider);
  }

  setAdvisor(provider?: () => Promise<Advice>) {
    this.provider = provider;
    this.resetAdvice();
    if (provider && this.hintMode === 'auto') void this.showAdvice();
  }

  private resetAdvice() {
    this.generation++;
    this.adviceButton.hidden = !this.provider || this.hintMode === 'off';
    this.adviceButton.classList.remove('show');
    this.adviceButton.setAttribute('aria-expanded', 'false');
    this.adviceButton.textContent = 'AI 提示';
    this.adviceMark.hidden = true;
    if (this.recommendation !== undefined) {
      this.recommendation = undefined;
      if (this.provider) this.rerender();
    }
  }

  private async showAdvice() {
    if (!this.provider || this.hintMode === 'off') return;
    const current = ++this.generation;
    const button = this.adviceButton;
    button.textContent = '正在分析…';
    try {
      const advice = await this.provider();
      if (current !== this.generation) return;
      button.classList.add('show');
      button.setAttribute('aria-expanded', 'true');
      button.textContent = 'AI · ' + advice.title;
      if (advice.detail) {
        const detail = document.createElement('small');
        detail.textContent = advice.detail;
        button.append(detail);
      }
      if (advice.tile !== undefined) {
        this.recommendation = advice.tile;
        this.adviceMark.hidden = false;
        this.rerender();
      }
    } catch {
      if (current === this.generation) button.textContent = '提示暂不可用';
    }
  }

  get onTileClick(): ((t: TileId) => void) | null {
    return this.clickCb;
  }

  set onTileClick(f: ((t: TileId) => void) | null) {
    this.clickCb = f;
    this.table.pickEnabled = !!f;
  }

  posOf(seat: Seat): number {
    return (seat - this.human + 4) % 4;
  }

  seatLabel(g: Game, seat: Seat): string {
    return `${WINDS[(seat - g.dealer + 4) % 4]}家（${NAMES[this.posOf(seat)]}）`;
  }

  // ---------------- 绘制 ----------------

  render(g: Game, o: RenderOpts = {}) {
    this.last = { g, o };
    this.table.sync(g, {
      human: this.human,
      reveal: o.reveal,
      hideJing: o.hideJing,
      jingShown: o.jingShown,
      selected: this.selected,
      recommended: this.recommendation,
      lastDiscard: this.lastDiscard,
      stage: o.stage,
      spot: this.spot,
    });
    for (let seat = 0; seat < 4; seat++) {
      const pos = this.posOf(seat);
      const p = g.players[seat];
      const score = p.score - ((o.scoreAdjust ?? this.scoreHold)?.[seat] ?? 0);
      const bo = p.boZheng + p.boFu;
      const mult = 4 ** p.boZheng * 2 ** p.boFu;
      const bojing = g.config.mode === 'bojing';
      const boText = !bojing ? '' : bo
        ? `<span class="badge bo">博${p.boZheng ? ` 正${p.boZheng}` : ''}${p.boFu ? ` 副${p.boFu}` : ''} ×${mult}</span>`
        : '<span class="badge nobo">未博精</span>';
      const pl = this.plates[pos];
      pl.innerHTML = `<div class="r1"><span class="wind">${WINDS[(seat - g.dealer + 4) % 4]}</span>`
        + `<span class="name">${NAMES[pos]}</span>${seat === g.dealer ? '<span class="badge dealer">庄</span>' : ''}</div>`
        + `<div class="score">${score}</div><div class="r3">${boText}</div>`;
      pl.classList.toggle('turn', (g.phase === 'turn' && g.turn === seat) || (g.phase === 'claim' && g.pendingSeats().includes(seat)));
    }
    const js = o.jingShown ?? 2;
    const showJing = js >= 2 && !o.hideJing;
    this.jingBox.innerHTML = `<span class="mode">${MODE_NAME[g.config.mode]}</span><span class="lbl">精</span>`
      + (showJing ? tileHtml(g.jing[0], 'jz') + tileHtml(g.jing[1], 'jf') : '<div class="t back"></div><div class="t back"></div>')
      + '<span class="upj"><span class="lbl up">上精</span>'
      + (js >= 1 ? tileHtml(g.upperJing[0]) : '<div class="t back"></div>') + '</span>';
    this.jingBox.classList.toggle('play', this.playing);
    this.placeTingMarks();
  }

  /** 按上一次的样子再画一遍（分数、亮精变了的时候） */
  private rerender() {
    if (this.last) this.render(this.last.g, { ...this.last.o, stage: undefined, scoreAdjust: undefined });
  }

  // ---------------- 听牌提示 ----------------

  /** 打掉以后能听牌的那几张手牌，头上标个小箭头 */
  setTingMarks(ids: TileId[]) {
    this.markIds = ids;
    this.placeTingMarks();
  }

  private placeTingMarks() {
    const layer = this.tingMarks;
    while (layer.children.length < this.markIds.length) layer.appendChild(div('tingmark'));
    while (layer.children.length > this.markIds.length) layer.lastChild!.remove();
    if (!this.markIds.length && this.recommendation === undefined) return;
    const r = this.stage.getBoundingClientRect();
    if (this.recommendation !== undefined) {
      const p = this.table.tileTopScreen(this.recommendation);
      this.adviceMark.style.left = ((p.x - r.left) / this.scale) + 'px';
      this.adviceMark.style.top = ((p.y - r.top) / this.scale) + 'px';
    }
    this.markIds.forEach((id, i) => {
      const p = this.table.tileTopScreen(id);
      const e = layer.children[i] as HTMLElement;
      e.hidden = id === this.recommendation;
      e.style.left = `${(p.x - r.left) / this.scale}px`;
      e.style.top = `${(p.y - r.top) / this.scale}px`;
    });
  }

  /** 听牌面板：选中一张牌时显示打掉它能听什么；ting 为 null 就收起 */
  showTing(ting: Ting | null, title = '', page = 0) {
    const panel = this.tingPanel;
    panel.classList.toggle('show', !!ting);
    panel.onclick = null;
    if (!ting) return;
    const pages = Math.ceil(ting.waits.length / WAITS_PER_PAGE);
    this.tingPage = (page + pages) % pages;
    panel.innerHTML = tingHtml(ting, title, this.tingPage);
    panel.onclick = e => {
      const button = (e.target as HTMLElement).closest('button');
      if (!button) return;
      const { step, kind, back } = button.dataset;
      if (step) this.showTing(ting, title, this.tingPage + Number(step));
      else if (back !== undefined) this.showTing(ting, title, this.tingPage);
      else if (kind !== undefined) {
        const wait = ting.waits.find(w => w.kind === Number(kind));
        if (wait) panel.innerHTML = waitDetails(wait);
      }
    };
  }

  /** 听牌以后名牌上方常驻一个"听"，点开看等哪些牌；剩几张跟着牌局更新 */
  setTing(ting: Ting | null) {
    this.standing = ting;
    this.tingChip.classList.toggle('show', !!ting);
    if (ting) this.tingChip.innerHTML = `听<small>${ting.jingDiao ? '精钓' : `${ting.waits.length} 种`}</small>`;
    if (this.chipOpen) this.showTing(ting, '听牌', this.tingPage);
    if (!ting) this.chipOpen = false;
  }

  setHint(text: string) {
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  setActions(btns: Btn[]) {
    this.actions.innerHTML = '';
    for (const b of btns) {
      const e = document.createElement('button');
      e.className = `btn ${b.cls ?? ''}`;
      e.innerHTML = `<span class="lb">${b.label}${b.sub ? `<small>${b.sub}</small>` : ''}</span>`
        + (b.tiles ? `<span class="mini">${b.tiles.map(k => `<i class="t">${faceSvg(k)}</i>`).join('')}</span>` : '');
      e.onclick = ev => {
        ev.stopPropagation();
        b.onClick();
      };
      this.actions.appendChild(e);
    }
  }

  private setBanner(title: string | null, sub = '') {
    if (!title) {
      this.banner.classList.remove('show');
      return;
    }
    this.banner.innerHTML = `<div class="b1">${title}</div><div class="b2">${sub}</div>`;
    this.banner.classList.add('show');
  }

  // ---------------- 特效 ----------------

  /** cls 里 small 是提示（普通字体），plain 是吃碰（只有字，没有墨和光） */
  callout(seat: Seat | null, text: string, cls = '') {
    const hu = cls.includes('hu');
    const k = this.sh / H;
    const [x0, y0] = seat === null || hu ? [640, 330] : CALLOUT_AT[this.posOf(seat)];
    const x = this.sw / 2 + (x0 - W / 2) * k;
    const y = this.sh / 2 + (y0 - H / 2) * k;
    const small = cls.includes('small');
    const plain = cls.includes('plain');
    const e = div(`callout ${cls}`, `${hu ? '<i class="rays"></i>' : ''}${small || plain ? '' : '<i class="swipe"></i>'}<span class="word"><b>${small ? text : fan(text)}</b></span>`);
    e.style.left = `${x}px`;
    e.style.top = `${y}px`;
    this.fx.appendChild(e);
    if (plain) {
      e.animate([
        { opacity: 0, transform: 'translate(-50%,-40%) scale(.92)' },
        { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.14 },
        { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.78 },
        { opacity: 0, transform: 'translate(-50%,-56%) scale(1)' },
      ], { duration: 1000, easing: 'ease-out' }).onfinish = () => e.remove();
      return;
    }
    const dur = hu ? 1700 : small ? 1100 : 1150;
    const hit = (hu ? HU_HIT_MS : small ? 110 : cls === 'bo' ? CONTACT_MS : MELD_MS) / dur;
    // 胡字在中间落定，镜头推近后退到空处，让出整副手牌。
    const pos = seat === null ? 0 : this.posOf(seat);
    const dx = hu ? [0, 265, 0, -265][pos] * k : 0;
    const dy = hu ? [-112, 90, 153, 90][pos] * k : 0;
    const center = 'translate(-50%,-50%)';
    const aside = `${center} translate(${dx}px,${dy}px) scale(${hu ? 0.66 : 1})`;
    e.animate([
      { opacity: 0, transform: center },
      { opacity: 1, transform: center, offset: 0.06 },
      { opacity: 1, transform: center, offset: 0.22, easing: 'cubic-bezier(.34,0,.16,1)' },
      { opacity: 1, transform: aside, offset: 0.5 },
      { opacity: 1, transform: aside, offset: 0.76 },
      { opacity: 0, transform: aside + ' translateY(-12%)' },
    ], { duration: dur }).onfinish = () => e.remove();
    // 先刷一笔墨，字再砸下来，然后一道光扫过
    e.querySelector('.rays')?.animate([
      { transform: 'translate(-50%,-50%) scale(.3) rotate(0deg)', opacity: 0 },
      { transform: 'translate(-50%,-50%) scale(1) rotate(12deg)', opacity: 1, offset: 0.2 },
      { transform: 'translate(-50%,-50%) scale(1.08) rotate(40deg)', opacity: 0.85, offset: 0.8 },
      { transform: 'translate(-50%,-50%) scale(1.15) rotate(50deg)', opacity: 0 },
    ], { duration: dur, easing: 'ease-out' });
    e.querySelector('.swipe')?.animate([
      { clipPath: 'inset(0 100% 0 0)' },
      { clipPath: 'inset(0 0 0 0)', offset: 0.16 },
      { clipPath: 'inset(0 0 0 0)' },
    ], { duration: dur, easing: 'cubic-bezier(.2,.8,.2,1)' });
    e.querySelector('.word')!.animate([
      { transform: 'scale(1.65) rotate(-5deg)', filter: 'blur(7px)', opacity: 0, offset: 0, easing: 'cubic-bezier(.55,0,.75,.35)' },
      { transform: 'scale(.94) rotate(1deg)', filter: 'blur(0px)', opacity: 1, offset: hit, easing: 'ease-out' },
      { transform: 'scale(1.035)', opacity: 1, offset: hit + 0.055 },
      { transform: 'scale(1)', opacity: 1, offset: hit + 0.14 },
      { transform: 'scale(1)', filter: 'blur(0px)', opacity: 1, offset: 0.82 },
      { transform: 'scale(1.04)', filter: 'blur(3px)', opacity: 0 },
    ], { duration: dur, fill: 'backwards' });
    e.querySelector('b')!.animate([
      { backgroundPosition: '100% 0' },
      { backgroundPosition: '100% 0', offset: 0.28 },
      { backgroundPosition: '0% 0', offset: 0.62 },
      { backgroundPosition: '0% 0' },
    ], { duration: dur });
  }

  flash() {
    const f = div('flash');
    this.fx.appendChild(f);
    f.animate([{ opacity: 0.35 }, { opacity: 0 }], { duration: 450, easing: 'ease-out' }).onfinish = () => f.remove();
  }

  floatDeltas(d: number[]) {
    d.forEach((v, seat) => {
      if (!v) return;
      const pl = this.plates[this.posOf(seat)];
      const e = div(`float ${v > 0 ? 'up' : 'down'}`);
      e.textContent = v > 0 ? `+${v}` : String(v);
      e.style.left = `${pl.offsetLeft + pl.offsetWidth / 2}px`;
      e.style.top = `${pl.offsetTop + 18}px`;
      this.fx.appendChild(e);
      e.animate([
        { transform: 'translate(-50%, 0)', opacity: 0 },
        { transform: 'translate(-50%, -14px)', opacity: 1, offset: 0.15 },
        { transform: 'translate(-50%, -40px)', opacity: 0 },
      ], { duration: 1800, easing: 'ease-out' }).onfinish = () => e.remove();
    });
  }

  /** 打出精：牌落地后放光柱 */
  fxBo(tile: TileId) {
    setTimeout(() => {
      sfx('bo');
      this.table.fxBo(tile);
    }, CONTACT_MS);
  }

  /** 杠的特效，等牌落下去再放 */
  fxGang(tiles: TileId[], kind: 'ming' | 'an' | 'jing') {
    setTimeout(() => this.table.fxGang(tiles, kind), MELD_MS);
  }

  /** 胡牌：from 是放炮或被抢杠的人，自摸为 null */
  fxHu(tile: TileId, st: HuStyle, from: Seat | null) {
    setTimeout(() => this.flash(), HU_HIT_MS);
    this.table.fxHu(tile, st, from === null ? null : this.posOf(from));
  }

  // ---------------- 开局翻精 ----------------

  async resumeHand(g: Game) {
    this.playing = true;
    this.render(g, { stage: 'quick' });
    this.setTing(g.tingFor(this.human));
    await sleep(700);
  }

  async intro(g: Game, quick: boolean, instant = false) {
    if (instant) {
      this.playing = true;
      this.scoreHold = null;
      this.setBanner(null);
      void this.table.camHome(0);
      this.render(g, { stage: 'instant' });
      return;
    }
    this.playing = false;
    this.scoreHold = g.upperSettle!.delta;
    sfx('rise');
    if (quick) await this.quickIntro(g);
    else await this.fullIntro(g);
    this.setBanner(null);
    this.playing = true;
    this.jingBox.classList.add('play');
  }

  private async quickIntro(g: Game) {
    const [z, f] = g.upperJing;
    const up = g.upperSettle!;
    void this.table.camHome(450);
    this.render(g, { stage: 'quick' });
    const title = `第 ${g.handNo} 局 · ${this.seatLabel(g, g.dealer)}坐庄`;
    const bonus = up.raw.flatMap((n, i) => {
      const tags = [n >= 5 && '冲关', up.bawang === i && '霸王精'].filter(Boolean);
      return tags.length ? [NAMES[this.posOf(i)] + tags.join(' · ')] : [];
    });
    this.setBanner(title, [`上精  ${kindName(z)} 正 · ${kindName(f)} 副`, ...bonus].join('　'));
    await sleep(700);
    this.scoreHold = null;
    this.render(g);
    this.floatDeltas(up.delta);
    sfx('flip');
    await sleep(1500);
  }

  private async fullIntro(g: Game) {
    this.render(g, { stage: 'wall', hideJing: true, jingShown: 0 });
    this.table.sweepIn();
    await sleep(2200);
    const up = g.upperSettle!;
    const n = g.dice[0] + g.dice[1];
    const title = `${MODE_NAME[g.config.mode]} · 第 ${g.handNo} 局 · ${this.seatLabel(g, g.dealer)}坐庄`;
    this.setBanner(title, '庄家掷骰子');
    await this.table.rollDice(g.dice, this.posOf(g.dealer));

    this.setBanner(title, `${g.dice[0]} + ${g.dice[1]} = ${n} 点 · 发牌`);
    this.render(g, { stage: 'deal', hideJing: true, jingShown: 0 });
    await sleep(3400);

    this.setBanner(title, `从牌尾数第 ${n} 墩翻精`);
    await this.table.countStacks();
    const [uz, uf] = g.upperJing;
    this.render(g, { hideJing: true, jingShown: 1 });
    sfx('flip');
    await sleep(520);
    this.table.fxFlip(g.upperTile, false);
    this.setBanner(title, `上精：${kindName(uz)} 正 · ${kindName(uf)} 副，按起手牌结算一次`);
    await sleep(900);
    // 四家把起手牌里的上精亮出来，标上分数，冲关、霸王精放特效，铜钱飞过去（镜头先退回来看全桌）
    const upSpot = g.players.map(p => this.jingTiles(p.hand, uz, uf));
    const anyUp = upSpot.some(t => t.length);
    if (anyUp) await this.table.camHome(800);
    await this.ceremony.jing(up, '上精', [uz, uf], upSpot, on => this.setSpot(on ? upSpot : null, [uz, uf]), () => {
      this.scoreHold = null;
      this.rerender();
    });
    this.scoreHold = null;
    this.rerender();
    if (anyUp) await this.table.lookAtJing(800);

    const [jz, jf] = g.jing;
    this.render(g, { hideJing: true, jingShown: 2 });
    sfx('flip');
    await sleep(560);
    this.table.fxFlip(g.lowerTile, true);
    sfx('bo');
    this.setBanner(title, `精：${kindName(jz)} 正 · ${kindName(jf)} 副，本局的万能牌`);
    await sleep(1200);
    this.table.hideDice();
    void this.table.camHome(1000);
    this.render(g);
    await sleep(800);
    this.table.sparkleJing(g, this.human);
    await sleep(1200);
  }

  /** 一手牌里的正、副精，正精排前面 */
  private jingTiles(ids: TileId[], z: Kind, f: Kind): TileId[] {
    return ids.filter(t => kindOf(t) === z || kindOf(t) === f)
      .sort((a, b) => (kindOf(a) === z ? 0 : 1) - (kindOf(b) === z ? 0 : 1) || a - b);
  }

  private setSpot(tiles: TileId[][] | null, jing: [Kind, Kind]) {
    this.spot = tiles ? { tiles, jing } : undefined;
    this.rerender();
  }

  // ---------------- 一局打完的结算演出 ----------------

  /**
   * 胡牌（大字、印章、算分、铜钱）→ 下精（亮精、冲关、霸王精）→ 杠分。名牌上的分跟着一笔笔到账。
   * autoClose > 0 是观战模式：胡牌画面演完自动关。
   */
  async settle(g: Game, r: HandResult, autoClose = 0) {
    this.scoreHold = addArr(addArr(r.lower.delta, r.gang), r.huDelta);
    this.rerender();
    if (r.hu) {
      await this.ceremony.win(g, r.hu, huStyle(r.hu, g.config.cap), autoClose);
      await this.ceremony.payHu(r.hu);
      this.scoreHold = addArr(r.lower.delta, r.gang);
      this.rerender();
      this.floatDeltas(r.huDelta);
      await sleep(700);
    }
    const [jz, jf] = g.jing;
    const lowSpot = g.players.map(p => this.jingTiles([...p.hand, ...p.river, ...p.melds.flatMap(m => m.tiles)], jz, jf));
    if (lowSpot.some(t => t.length)) await this.table.camHome(700);
    await this.ceremony.jing(r.lower, '下精', [jz, jf], lowSpot, on => this.setSpot(on ? lowSpot : null, [jz, jf]), () => {
      this.scoreHold = r.gang;
      this.rerender();
    });
    if (r.gang.some(x => x !== 0)) {
      this.setBanner('杠分', '明杠、暗杠、补杠、杠精');
      await this.ceremony.gang(r.gang);
      this.scoreHold = null;
      this.rerender();
      this.floatDeltas(r.gang);
      await sleep(900);
      this.setBanner(null);
    }
    this.scoreHold = null;
    this.rerender();
  }

  // ---------------- 弹窗 ----------------

  /** 自动关闭时选第一个按钮，手动操作会撤销倒计时。 */
  private modal(html: string, buttons: { label: string; cls?: string; value: string }[], autoClose = 0,
    setup?: (panel: HTMLElement) => void): Promise<string> {
    return new Promise(resolve => {
      const m = div('modal', `<div class="panel">${html}<div class="foot"></div></div>`);
      const foot = m.querySelector('.foot')!;
      let closed = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const close = (v: string) => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        m.inert = true;
        m.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180 }).onfinish = () => m.remove();
        resolve(v);
      };
      for (const b of buttons) {
        const e = document.createElement('button');
        e.className = `btn ${b.cls ?? ''}`;
        e.textContent = b.label;
        e.onclick = () => close(b.value);
        foot.appendChild(e);
      }
      setup?.(m.querySelector<HTMLElement>('.panel')!);
      if (autoClose > 0) {
        const next = foot.querySelector('button')!;
        const deadline = performance.now() + autoClose;
        const tick = () => {
          const left = deadline - performance.now();
          if (left <= 0) return close(buttons[0].value);
          next.textContent = buttons[0].label + ' · ' + Math.ceil(left / 1000) + ' 秒';
          timer = setTimeout(tick, Math.min(left, 1000));
        };
        tick();
      }
      this.stage.appendChild(m);
      m.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
      m.querySelector('.panel')!.animate([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }],
        { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1.2)' });
    });
  }

  async watchSettings() {
    const settings = [
      ['skipOpening', '跳过开局动画', '直接发好手牌，上精照常计分'],
      ['skipSettlement', '跳过结算动画', '省略胡牌特写和算分演出，直接看结果'],
      ['autoNext', 'AI 自动续局', '仅接管时生效，结算停留 3 秒后自动开局'],
    ] as const;
    const rows = settings.map(([key, label, detail]) =>
      `<button type="button" role="switch" data-pref="${key}" aria-label="${label}" aria-checked="${this[key]}">
        <span>${label}<small>${detail}</small></span><i aria-hidden="true"></i></button>`).join('');
    await this.modal(`<div class="watch-settings"><h2>动画与续局</h2>${rows}</div>`,
      [{label: '完成', value: 'ok', cls: 'primary'}], 0, panel => {
        for (const [key] of settings) {
          const button = panel.querySelector<HTMLButtonElement>(`[data-pref="${key}"]`)!;
          button.onclick = () => {
            this[key] = !this[key];
            button.setAttribute('aria-checked', String(this[key]));
            writeLocal('jian-mahjong-' + key, this[key] ? '1' : '0');
          };
        }
      });
  }

  async showStats(saved: Saved) {
    const { stats, scores, mode, handNo } = saved;
    const hands = stats?.hands ?? 0;
    const draws = hands - (stats?.wins.reduce((a,b) => a + b, 0) ?? 0);
    const rows = scores.map((score, seat) => {
      const wins = stats?.wins[seat] ?? 0;
      const rate = hands ? (100 * wins / hands).toFixed(1) + '%' : '—';
      return `<tr class="${seat === this.human ? 'me' : ''}"><td>${NAMES[this.posOf(seat)]}</td>
        <td>${wins}</td><td>${stats?.selfDraws[seat] ?? 0}</td><td>${stats?.losses[seat] ?? 0}</td>
        <td>${rate}</td><td class="total ${score > 0 ? 'pos' : score < 0 ? 'neg' : ''}">${score > 0 ? '+' : ''}${score}</td></tr>`;
    }).join('');
    const note = handNo > hands ? '旧存档只保留总分，次数和胡牌率从升级后开始统计。' : '只统计本桌已结算的牌局，荒庄也计入总局数。';
    await this.modal(`<div class="watch-stats"><h2>观战统计</h2>
      <p>${MODE_NAME[mode]}　已统计 ${hands} 局　荒庄 ${draws} 局</p>
      <table class="score-table"><thead><tr><th>座位</th><th>胡牌</th><th>自摸</th><th>放炮</th><th>胡牌率</th><th>总分</th></tr></thead>
      <tbody>${rows}</tbody></table><p>${note}</p></div>`, [{label: '返回', value: 'back'}]);
  }

  async showResult(g: Game, r: HandResult, autoClose = 0, saved?: Saved): Promise<void> {
    const name = (s: Seat) => this.seatLabel(g, s);
    const tileRow = (ids: TileId[], extra?: TileId) =>
      ids.map(t => `<div class="t${g.isWild(t) && t !== extra ? (kindOf(t) === g.jing[0] ? ' jz' : ' jf') : ''}${t === extra ? ' win' : ''}">${faceSvg(kindOf(t))}</div>`).join('');
    let head: string;
    let detail = '';
    if (r.hu) {
      const h = r.hu;
      const how = h.zimo ? '自摸' : h.qiangGang ? `抢杠胡（${name(h.from!)}）` : `胡牌（${name(h.from!)}放炮）`;
      head = `<h2 class="${h.winner === this.human ? 'me' : ''}">${name(h.winner)} ${how}</h2>`;
      const p = g.players[h.winner];
      const handTiles = p.hand.filter(t => t !== h.tile).sort((a, b) => a - b);
      detail = `<div class="win-hand">${tileRow(handTiles)}<span class="gap"></span>${tileRow([h.tile], h.tile)}`
        + (p.melds.length ? `<span class="gap"></span>${p.melds.map(m => `<div class="meld">${tileRow(m.tiles)}</div>`).join('')}` : '')
        + '</div>'
        + `<div class="labels"><span class="shape">${SHAPE_NAME[h.shape]} ${SHAPE_BASE[h.shape]} 分</span>`
        + huLabels(h).map(l => `<span>${l}</span>`).join('')
        + (g.config.cap > 0 && h.pay.some(x => x >= g.config.cap) ? `<span>封顶 ${g.config.cap}</span>` : '')
        + '</div>';
    } else {
      head = '<h2>荒庄</h2>';
      detail = '<div class="labels"><span>牌摸完了，没人胡。下精分、杠分照算，庄家连庄。</span></div>';
    }
    const notes: string[] = [];
    const jingNote = (label: string, s: HandResult['upper']) => {
      s.raw.forEach((raw, i) => {
        if (raw >= 5) notes.push(`${label}：${name(i)} ${raw} 分冲关 → ${s.value[i] / (s.bawang === i ? 2 : 1)}`);
      });
      if (s.bawang >= 0) notes.push(`${label}：${name(s.bawang)} 霸王精 ×2`);
      s.bao.forEach((k, i) => { if (k >= 0) notes.push(`${label}：${name(k)} 包 ${name(i)} 的冲关`); });
    };
    jingNote('上精', r.upper);
    jingNote('下精', r.lower);
    const cell = (v: number) => `<td class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? `+${v}` : v}</td>`;
    const rows = [0, 1, 2, 3].map(s => `<tr class="${s === this.human ? 'me' : ''}"><td>${name(s)}${s === r.dealer ? ' 庄' : ''}</td>`
      + `${cell(r.upper.delta[s])}<td class="raw">${r.upper.raw[s] || ''}</td>`
      + `${cell(r.lower.delta[s])}<td class="raw">${r.lower.raw[s] || ''}</td>`
      + `${cell(r.gang[s])}${cell(r.huDelta[s])}${cell(r.total[s])}<td class="total">${r.scores[s]}</td></tr>`).join('');
    const html = head + detail
      + '<table class="score-table"><thead><tr><th></th><th>上精</th><th class="raw">精分</th><th>下精</th><th class="raw">精分</th>'
      + `<th>杠</th><th>胡牌</th><th>本局</th><th>总分</th></tr></thead><tbody>${rows}</tbody></table>`
      + (notes.length ? `<div class="notes">${notes.join('<br>')}</div>` : '')
      + `<div class="next-dealer">下一局由${NAMES[this.posOf(r.nextDealer)]}坐庄</div>`;
    for (;;) {
      const buttons = [{ label: '下一局', cls: 'primary', value: 'next' }];
      if (saved) buttons.push({label: '观战统计', cls: '', value: 'stats'});
      if (this.takeover) buttons.push({label: '取消接管', cls: '', value: 'cancel'});
      const choice = await this.modal(html, buttons, this.continuous ? 3000 : autoClose);
      if (choice === 'next') return;
      if (choice === 'cancel') this.setTakeover(false);
      if (choice === 'stats' && saved) await this.showStats(saved);
    }
  }

  async chooseHu(choices: HuInfo[]): Promise<HuInfo | null> {
    const h = choices[0];
    const action = h.zimo ? '自摸' : h.qiangGang ? '抢杠' : '胡';
    const html = `<div class="choose-hu"><h2>${action} · ${kindName(kindOf(h.tile))}</h2>
      <p>选择后按该牌型胡牌。分数是三家合计支付的胡牌分。</p></div>`;
    const options = choices.map((option, i) => ({
      label: huSub(option)!, cls: i === 0 ? 'primary' : '', value: option.shape,
    }));
    const shape = await this.modal(html, [...options, { label: '返回', cls: 'pass', value: 'back' }]);
    return choices.find(option => option.shape === shape) ?? null;
  }

  async confirm(text: string): Promise<boolean> {
    const v = await this.modal(`<p class="confirm">${text}</p>`,
      [{ label: '确定', cls: 'primary', value: 'yes' }, { label: '取消', value: 'no' }]);
    return v === 'yes';
  }

  chooseOpening(mode: Mode, handNo: number, room = false): Promise<OpeningChoice> {
    const m = div('modal lobby opening', `
      <div class="welcome" role="dialog" aria-modal="true" aria-labelledby="opening-title" tabindex="-1">
        <div class="crest" aria-hidden="true">${[32, 31, 33].map(k => tileHtml(k)).join('')}</div>
        <h1 id="opening-title">本局开场</h1>
        <div class="tag">${MODE_NAME[mode]} · 第 ${handNo} 局</div>
        <div class="modes">
          <button data-opening="full"><strong>完整观看</strong>
            <span>掷骰、发牌、抓牌<br>数墩翻精，结算上精</span></button>
          <button data-opening="quick"><strong>跳过开场</strong>
            <span>直接看手牌和上精结果<br>照常计分</span></button>
        </div>
        <p>${room ? '只影响你自己的画面，' : ''}下一局可以重新选择</p>
      </div>`);
    this.stage.append(m);
    m.querySelector<HTMLElement>('[role="dialog"]')!.focus();
    return new Promise(resolve => {
      for (const choice of ['full', 'quick'] as const) {
        m.querySelector<HTMLButtonElement>(`[data-opening="${choice}"]`)!.onclick = () => {
          unlockAudio();
          m.remove();
          resolve(choice);
        };
      }
    });
  }

  /** 选玩法的同时预热牌桌，点下按钮时就解锁手机音效。 */
  async showStart(saved: { scores: number[]; mode: string; handNo: number; active: boolean } | null): Promise<'continue' | Mode> {
    const m = div('modal lobby', `
      <div class="welcome">
        <div class="crest" aria-hidden="true">${[32, 31, 33].map(k => tileHtml(k)).join('')}</div>
        <h1>吉安麻将</h1>
        <button class="watch-entry">动画与续局</button>
        <div class="ai-settings player-settings">
          <div role="group" aria-label="玩家"><span>玩家</span><button data-player="self">自己打</button><button data-player="ai">AI 接管</button></div>
          ${this.trialMode ? '<small>训练版试玩</small>' : ''}
        </div>
        <div class="ai-settings">
          <div role="group" aria-label="电脑对手"><span>电脑</span>${Object.entries(levels).map(([v,t]) => `<button data-level="${v}">${t}</button>`).join('')}</div>
          <div role="group" class="hint-settings" aria-label="AI 提示"><span>AI 提示</span>${Object.entries(hints).map(([v,t]) => `<button data-advice="${v}">${t}</button>`).join('')}</div>
          <div role="group" class="speed-settings" aria-label="观摩速度"><span>观摩</span>${Object.entries(speeds).map(([v,t]) => `<button data-speed="${v}">${t}</button>`).join('')}</div>
        </div>
        ${saved ? `<button class="resume" data-mode="continue">
          <strong>${saved.active ? '恢复牌局（不重播开局）' : '接着打'}</strong><span>${saved.mode} · 第 ${saved.handNo + 1} 局</span>
          <span>${saved.active ? '开局前　' : ''}${saved.scores.map((v, i) => `${NAMES[i]} ${v}`).join('　')}</span></button>` : ''}
        <div class="modes">
          <button data-mode="fanjing"><strong>${saved ? '新开 · ' : ''}上下翻精</strong>
            <span>上精算分，下精当万能牌<br>可以自摸，也能胡别人打的牌</span></button>
          <button data-mode="bojing"><strong>${saved ? '新开 · ' : ''}博精</strong>
            <span>没博精时只能自摸<br>博正精胡分 ×4，博副精 ×2</span></button>
        </div>
        ${import.meta.env.VITE_ROOMS ? '<a href="/friends" style="display:block;text-align:center;color:#ffdf99;font-size:20px;padding:8px">四人好友房 · 邀请入座</a>' : ''}
        <div role="status"></div>
      </div>`);
    this.stage.append(m);
    this.syncSettings();
    m.querySelector<HTMLButtonElement>('.watch-entry')!.onclick = () => this.watchSettings();
    for (const b of m.querySelectorAll<HTMLButtonElement>('[data-player]')) {
      b.onclick = () => this.setTakeover(b.dataset.player === 'ai');
    }
    for (const b of m.querySelectorAll<HTMLButtonElement>('[data-speed]')) {
      b.onclick = () => this.setSpeed(b.dataset.speed as Speed);
    }
    for (const b of m.querySelectorAll<HTMLButtonElement>('[data-level]')) {
      b.onclick = () => this.setLevel(b.dataset.level as Difficulty);
    }
    for (const b of m.querySelectorAll<HTMLButtonElement>('[data-advice]')) {
      b.onclick = () => this.setHintMode(b.dataset.advice as HintMode);
    }
    const status = m.querySelector<HTMLElement>('[role="status"]')!;
    const choice = new Promise<'continue' | Mode>(resolve => {
      for (const btn of m.querySelectorAll<HTMLButtonElement>('button[data-mode]')) {
        btn.onclick = async () => {
          unlockAudio();
          m.inert = true;
          if (saved && btn.dataset.mode !== 'continue' && !await this.confirm('新开一桌会清除上次的牌局和总分，确定吗？')) {
            m.inert = false;
            return;
          }
          status.textContent = '正在准备牌桌…';
          resolve(btn.dataset.mode as 'continue' | Mode);
        };
      }
    });
    const [mode] = await Promise.all([choice, this.table.ready]);
    m.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220 }).onfinish = () => m.remove();
    return mode;
  }

  /** 规则速览：只讲当前这种玩法（还没开局时两种都讲） */
  async showRules(mode?: Mode): Promise<void> {
    const title = mode === 'bojing' ? '博精规则速览' : mode === 'fanjing' ? '吉安麻将规则速览（上下翻精）' : '规则速览';
    const hu = '点炮、自摸都能胡，打出精没有加成。';
    const bo = '打出一张精就是博精，博出来的精谁都不能吃、不能胡，只能碰或明杠。没博过精只能自摸；胡牌时每博一张正精 ×4、副精 ×2，可以连乘。';
    const take = mode === 'bojing' ? '别人博出来的精不能吃、不能胡，能碰、能明杠；被拿走的精，精分算拿走的人的。'
      : `别人打的精能吃、碰、明杠，被拿走的精，精分算拿走的人的${mode ? '' : '（博精玩法里博出来的精只能碰、杠）'}。`;
    const modeText = mode === 'fanjing' ? `<p><b>胡牌</b>：${hu}</p>`
      : mode === 'bojing' ? `<p><b>博精</b>：${bo}</p>`
      : `<p><b>上下翻精</b>（吉安麻将常规打法）：${hu}</p><p><b>博精</b>（另一种玩法）：${bo}</p>`;
    const html = `<div class="rules"><h2>${title}</h2>
<p><b>翻精</b>：发完牌先翻<b>上精</b>（这张是上正精，下一张是上副精），按每家起手牌马上结算一次精分；再翻<b>下精</b>（正精、副精）当本局的万能牌。“下一张”：9→1，东→南→西→北→东，中→发→白→中。</p>
<p><b>精</b>：胡牌时能当任何牌；吃碰杠时只当本牌。${take}</p>
${modeText}
<p><b>牌型</b>：平胡 1，小七对 2，十三烂 2，大七对 4，七星十三烂 4。字牌三张不同的风牌、中发白都算顺子。</p>
<p><b>胡牌分</b>：自摸三家 ×2；点炮放炮的 ×2，另两家 ×1；庄家 ×2；德国（没用精当万能）×2 再 +5；精钓（十三烂没有）、杠开、抢杠各 ×2；每家封顶 200。</p>
<p><b>精分</b>：正精 2、副精 1；满 5 分冲关：5→10、6→18、7→28、8→40、9→54、10→70；只有一家有精是霸王 ×2；两两对算差额。下家吃你的精才冲关，你一家全付。</p>
<p><b>杠分</b>：暗杠每家 2，明杠、补杠每家 1，杠精（4 张精开杠）每家 10，庄家杠或者庄家付 ×2。</p>
${mode === 'fanjing' ? '<p>博精（飘精）是另外一种玩法，点"重开"回到开局界面可以选。</p>' : ''}</div>`;
    await this.modal(html, [{ label: '知道了', cls: 'primary', value: 'ok' }]);
  }
}
