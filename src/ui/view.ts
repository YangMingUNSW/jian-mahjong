import type { Game, HandResult, Meld, Seat } from '../engine/game';
import { SHAPE_BASE, SHAPE_NAME } from '../engine/hand';
import { huLabels } from '../engine/scoring';
import { Kind, kindName, kindOf, TileId } from '../engine/tiles';
import { sfx } from './sound';
import { faceSvg } from './tileface';

// 画面：固定 1280 × 720 的牌桌，按窗口大小整体缩放。
// 每张牌是一个带 data-id 的元素；状态变化后用"飞行副本"把牌从旧位置飞到新位置。

export const W = 1280;
export const H = 720;
const ROT = [0, -90, 180, 90]; // 屏幕位置 0 下（自己）1 右（下家）2 上（对家）3 左（上家）
const NAMES = ['你', '下家', '对家', '上家'];
const WINDS = ['东', '南', '西', '北'];
const CALLOUT_AT: [number, number][] = [[640, 560], [1060, 330], [640, 135], [220, 330]];

export const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Snap { x: number; y: number; w: number; h: number; rot: number }

export interface Btn {
  label: string;
  cls?: string;
  tiles?: Kind[];
  onClick: () => void;
}

export interface RenderOpts {
  reveal?: boolean;
  /** 显示时从总分里先扣掉的数（开局动画里上精分还没"到账"） */
  scoreAdjust?: number[];
  /** 下精还没翻开：不标精、中间盖着 */
  hideJing?: boolean;
}

function div(cls: string, html = ''): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  return d;
}

export class View {
  readonly stage: HTMLDivElement;
  private table: HTMLDivElement;
  private areas: HTMLDivElement[] = [];
  private rivers: HTMLDivElement[] = [];
  private plates: HTMLDivElement[] = [];
  private center: HTMLDivElement;
  private actions: HTMLDivElement;
  private hint: HTMLDivElement;
  readonly fx: HTMLDivElement;
  private flights: Animation[] = [];
  private scale = 1;
  human: Seat = 0;
  selected: TileId | null = null;
  lastDiscard: TileId | null = null;
  onTileClick: ((t: TileId) => void) | null = null;
  onMenu: ((what: 'rules' | 'sound' | 'restart') => void) | null = null;

  constructor(root: HTMLElement) {
    this.stage = div('stage');
    this.table = div('table');
    this.stage.appendChild(this.table);
    for (let pos = 0; pos < 4; pos++) {
      const r = div('river');
      r.dataset.pos = String(pos);
      r.dataset.rot = String(ROT[pos]);
      r.style.setProperty('--rot', `${ROT[pos]}deg`);
      this.rivers.push(r);
      this.table.appendChild(r);
      const a = div('area', '<div class="hand"></div><div class="melds"></div>');
      a.dataset.pos = String(pos);
      a.dataset.rot = String(ROT[pos]);
      a.style.setProperty('--rot', `${ROT[pos]}deg`);
      this.areas.push(a);
      this.table.appendChild(a);
      const p = div('plate');
      p.dataset.pos = String(pos);
      this.plates.push(p);
      this.table.appendChild(p);
    }
    this.center = div('center');
    this.actions = div('actions');
    this.hint = div('hint');
    const menu = div('menu',
      '<button data-m="rules">规则</button><button data-m="sound">音效</button><button data-m="restart">重开</button>');
    menu.addEventListener('click', e => {
      const m = (e.target as HTMLElement).closest('button')?.dataset.m;
      if (m) this.onMenu?.(m as 'rules' | 'sound' | 'restart');
    });
    this.fx = div('fx');
    this.table.append(this.center, this.actions, this.hint, menu);
    this.stage.appendChild(this.fx);
    this.areas[0].addEventListener('click', e => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('.hand .t[data-id]');
      if (el && this.onTileClick) this.onTileClick(Number(el.dataset.id));
    });
    root.appendChild(this.stage);
    const fit = () => {
      this.scale = Math.min(window.innerWidth / W, window.innerHeight / H);
      this.stage.style.transform = `translate(-50%, -50%) scale(${this.scale})`;
    };
    window.addEventListener('resize', fit);
    fit();
  }

  posOf(seat: Seat): number {
    return (seat - this.human + 4) % 4;
  }

  seatLabel(g: Game, seat: Seat): string {
    return `${WINDS[(seat - g.dealer + 4) % 4]}家（${NAMES[this.posOf(seat)]}）`;
  }

  // ---------------- 绘制 ----------------

  private hideJing = false;

  private tile(g: Game, t: TileId, face: boolean, extra = ''): string {
    if (!face) return `<div class="t back${extra}" data-id="${t}"></div>`;
    const k = kindOf(t);
    const j = !this.hideJing && g.isWild(t) ? (k === g.jing[0] ? ' jz' : ' jf') : '';
    return `<div class="t${j}${extra}" data-id="${t}">${faceSvg(k)}</div>`;
  }

  private meld(g: Game, m: Meld, face: boolean): string {
    const tiles = m.tiles.map((t, i) => {
      const hidden = m.type === 'angang' && (!face || i === 0 || i === 3);
      return this.tile(g, t, !hidden, m.claimed === t ? ' claimed' : '');
    });
    return `<div class="meld">${tiles.join('')}</div>`;
  }

  render(g: Game, o: RenderOpts = {}) {
    for (const f of [...this.flights]) f.finish();
    this.hideJing = !!o.hideJing;
    for (let seat = 0; seat < 4; seat++) {
      const pos = this.posOf(seat);
      const p = g.players[seat];
      const face = seat === this.human || !!o.reveal;
      const drawn = g.phase === 'turn' && g.turn === seat && g.lastDrawn !== null
        && p.hand.includes(g.lastDrawn) ? g.lastDrawn : null;
      const sorted = p.hand.filter(t => t !== drawn).sort((a, b) => a - b);
      let html = sorted.map(t => this.tile(g, t, face, t === this.selected ? ' sel' : '')).join('');
      if (drawn !== null) {
        html += `<span class="gap"></span>${this.tile(g, drawn, face, `${drawn === this.selected ? ' sel' : ''} drawn`)}`;
      }
      const a = this.areas[pos];
      a.querySelector('.hand')!.innerHTML = html;
      a.querySelector('.melds')!.innerHTML = p.melds.map(m => this.meld(g, m, seat === this.human || !!o.reveal)).join('');
      a.classList.toggle('active', g.phase === 'turn' && g.turn === seat);

      this.rivers[pos].innerHTML = p.river.map(t => this.tile(g, t, true, t === this.lastDiscard ? ' last' : '')).join('');

      const score = p.score - (o.scoreAdjust?.[seat] ?? 0);
      const bo = p.boZheng + p.boFu;
      const mult = 4 ** p.boZheng * 2 ** p.boFu;
      const boText = bo
        ? `<span class="badge bo">博${p.boZheng ? ` 正${p.boZheng}` : ''}${p.boFu ? ` 副${p.boFu}` : ''} ×${mult}</span>`
        : '<span class="badge nobo">未博精</span>';
      const pl = this.plates[pos];
      pl.innerHTML = `<div class="r1"><span class="wind">${WINDS[(seat - g.dealer + 4) % 4]}</span>`
        + `<span class="name">${NAMES[pos]}</span>${seat === g.dealer ? '<span class="badge dealer">庄</span>' : ''}</div>`
        + `<div class="score">${score}</div><div class="r3">${boText}${p.ateJing ? '<span class="badge ate">吃过精</span>' : ''}</div>`;
      pl.classList.toggle('turn', (g.phase === 'turn' && g.turn === seat) || g.pendingSeats().includes(seat) && g.phase === 'claim');
    }
    const jt = (k: Kind, cls: string) => (this.hideJing && cls
      ? '<div class="t back"></div>'
      : `<div class="t ${cls}">${faceSvg(k)}</div>`);
    this.center.innerHTML = `<div class="wall">余 <b>${g.wall.length}</b> 张 · 第 ${g.handNo} 局</div>`
      + '<div class="jings">'
      + `<div class="jcell">${jt(g.jing[0], 'jz')}<span>正精</span></div>`
      + `<div class="jcell">${jt(g.jing[1], 'jf')}<span>副精</span></div>`
      + `<div class="jcell upper">${jt(kindOf(g.upperTile), '')}<span>上精</span></div>`
      + '</div>';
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
      e.innerHTML = `<span>${b.label}</span>`
        + (b.tiles ? `<span class="mini">${b.tiles.map(k => `<i class="t">${faceSvg(k)}</i>`).join('')}</span>` : '');
      e.onclick = ev => { ev.stopPropagation(); b.onClick(); };
      this.actions.appendChild(e);
    }
  }

  // ---------------- 动画 ----------------

  snapshot(): Map<number, Snap> {
    const m = new Map<number, Snap>();
    const sr = this.stage.getBoundingClientRect();
    this.table.querySelectorAll<HTMLElement>('.t[data-id]').forEach(el => {
      const r = el.getBoundingClientRect();
      const host = el.closest<HTMLElement>('[data-rot]');
      m.set(Number(el.dataset.id), {
        x: (r.left + r.width / 2 - sr.left) / this.scale,
        y: (r.top + r.height / 2 - sr.top) / this.scale,
        w: el.offsetWidth,
        h: el.offsetHeight,
        rot: Number(host?.dataset.rot ?? 0),
      });
    });
    return m;
  }

  /** 和 before 比，移动过的牌飞过去；新出现的牌从桌子中央（牌墙）飞来 */
  animate(before: Map<number, Snap>, o: { deal?: boolean } = {}) {
    const after = this.snapshot();
    let i = 0;
    for (const [id, a] of after) {
      const el = this.table.querySelector<HTMLElement>(`.t[data-id="${id}"]`);
      if (!el) continue;
      const b = before.get(id);
      if (!b) {
        if (!o.deal && before.size === 0) continue;
        const from = { x: 640, y: 320, w: a.w * 0.5, h: a.h * 0.5, rot: a.rot };
        this.fly(el, from, a, o.deal ? 360 : 240, o.deal ? i++ * 9 : 120, true);
        continue;
      }
      if (Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 3 && a.rot === b.rot && a.w === b.w) continue;
      this.fly(el, b, a, 280, 0, false);
    }
  }

  private fly(el: HTMLElement, from: Snap, to: Snap, dur: number, delay: number, fade: boolean) {
    const c = el.cloneNode(true) as HTMLElement;
    c.removeAttribute('data-id');
    c.classList.remove('sel');
    c.style.cssText = `position:absolute;left:${to.x - to.w / 2}px;top:${to.y - to.h / 2}px;`
      + `width:${to.w}px;height:${to.h}px;margin:0;`;
    this.fx.appendChild(c);
    el.style.visibility = 'hidden';
    const anim = c.animate([
      {
        transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) rotate(${from.rot}deg) scale(${from.w / to.w})`,
        opacity: fade ? 0 : 1,
      },
      { transform: `translate(0px, 0px) rotate(${to.rot}deg) scale(1)`, opacity: 1 },
    ], { duration: dur, delay, easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'backwards' });
    this.flights.push(anim);
    const done = () => {
      c.remove();
      el.style.visibility = '';
      this.flights = this.flights.filter(x => x !== anim);
    };
    anim.onfinish = done;
    anim.oncancel = done;
  }

  callout(seat: Seat | null, text: string, cls = '') {
    const [x, y] = seat === null ? [640, 320] : CALLOUT_AT[this.posOf(seat)];
    const e = div(`callout ${cls}`);
    e.textContent = text;
    e.style.left = `${x}px`;
    e.style.top = `${y}px`;
    this.fx.appendChild(e);
    e.animate([
      { transform: 'translate(-50%,-50%) scale(2.3)', opacity: 0 },
      { transform: 'translate(-50%,-50%) scale(0.92)', opacity: 1, offset: 0.2 },
      { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: 0.32 },
      { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: 0.78 },
      { transform: 'translate(-50%,-50%) scale(1.12)', opacity: 0 },
    ], { duration: cls.includes('hu') ? 1500 : 1000, easing: 'ease-out' }).onfinish = () => e.remove();
  }

  flash() {
    const f = div('flash');
    this.fx.appendChild(f);
    f.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 450, easing: 'ease-out' }).onfinish = () => f.remove();
  }

  shake() {
    this.table.animate([
      { transform: 'translate(0,0)' }, { transform: 'translate(-8px,4px)' }, { transform: 'translate(7px,-5px)' },
      { transform: 'translate(-5px,-3px)' }, { transform: 'translate(4px,3px)' }, { transform: 'translate(0,0)' },
    ], { duration: 420, easing: 'ease-out' });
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

  pulseJing() {
    this.table.classList.remove('pulse');
    void this.table.offsetWidth;
    this.table.classList.add('pulse');
  }

  // ---------------- 开局翻精 ----------------

  async intro(g: Game) {
    const up = g.upperSettle!;
    const n = g.dice[0] + g.dice[1];
    const box = div('intro',
      `<div class="title">第 ${g.handNo} 局 · ${this.seatLabel(g, g.dealer)}坐庄</div>`
      + '<div class="dice"><span>1</span><span>1</span></div>'
      + '<div class="sub">&nbsp;</div>'
      + '<div class="slots"><div class="slot up"><div class="t back"></div><div class="cap">上精</div></div>'
      + '<div class="slot low"><div class="t back"></div><div class="cap">下精</div></div></div>'
      + '<div class="note">&nbsp;</div>');
    this.fx.appendChild(box);
    box.animate([{ opacity: 0, transform: 'translate(-50%,-50%) scale(.9)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)' }],
      { duration: 250, easing: 'ease-out' });
    const dice = box.querySelectorAll('.dice span');
    sfx('dice');
    for (let i = 0; i < 8; i++) {
      dice.forEach(d => (d.textContent = String(1 + Math.floor(Math.random() * 6))));
      await sleep(70);
    }
    dice[0].textContent = String(g.dice[0]);
    dice[1].textContent = String(g.dice[1]);
    box.querySelector('.sub')!.textContent = `从牌墙尾数第 ${n} 墩`;
    await sleep(650);

    const flip = (slot: string, k: Kind, cls: string, cap: string) => {
      const s = box.querySelector(`.slot.${slot}`)!;
      s.innerHTML = `<div class="t ${cls}">${faceSvg(k)}</div><div class="cap">${cap}</div>`;
      s.querySelector('.t')!.animate([{ transform: 'rotateY(90deg)' }, { transform: 'rotateY(0)' }],
        { duration: 380, easing: 'ease-out' });
      sfx('flip');
    };
    const [uz, uf] = g.upperJing;
    flip('up', uz, '', `上精：${kindName(uz)} 正 · ${kindName(uf)} 副`);
    box.querySelector('.note')!.textContent = '上精按起手牌马上结算一次';
    await sleep(800);

    this.render(g, { hideJing: true });
    this.floatDeltas(up.delta);
    up.raw.forEach((r, s) => {
      if (r >= 5) this.callout(s, `冲关 ${r}→${up.value[s] / (up.bawang === s ? 2 : 1)}`, 'small gold');
    });
    if (up.bawang >= 0) this.callout(up.bawang, '霸王精 ×2', 'small gold');
    if (up.delta.every(x => x === 0)) box.querySelector('.note')!.textContent = '上精：没人有分，不输不赢';
    await sleep(1400);

    const [jz, jf] = g.jing;
    flip('low', jz, 'jz', `精：${kindName(jz)} 正 · ${kindName(jf)} 副`);
    box.querySelector('.note')!.textContent = '下精是本局的万能牌';
    this.render(g);
    this.pulseJing();
    await sleep(1500);
    box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250 }).onfinish = () => box.remove();
    await sleep(250);
  }

  // ---------------- 弹窗 ----------------

  /** autoClose > 0 时到点自动选第一个按钮（观战模式用） */
  private modal(html: string, buttons: { label: string; cls?: string; value: string }[], autoClose = 0): Promise<string> {
    return new Promise(resolve => {
      const m = div('modal', `<div class="panel">${html}<div class="foot"></div></div>`);
      const foot = m.querySelector('.foot')!;
      let closed = false;
      const close = (v: string) => {
        if (closed) return;
        closed = true;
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
      if (autoClose > 0) setTimeout(() => close(buttons[0].value), autoClose);
      this.stage.appendChild(m);
      m.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
      m.querySelector('.panel')!.animate([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }],
        { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1.2)' });
    });
  }

  async showResult(g: Game, r: HandResult, autoClose = 0): Promise<void> {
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
    await this.modal(html, [{ label: '下一局', cls: 'primary', value: 'next' }], autoClose);
  }

  async confirm(text: string): Promise<boolean> {
    const v = await this.modal(`<p style="font-size:18px;text-align:center">${text}</p>`,
      [{ label: '确定', cls: 'primary', value: 'yes' }, { label: '取消', value: 'no' }]);
    return v === 'yes';
  }

  async showStart(saved: number[] | null): Promise<'continue' | 'new'> {
    const html = '<div class="start"><h1>吉安麻将</h1><p class="tag">上下翻精 · 博精</p>'
      + '<p>你和三个电脑打。开局先翻上精按起手牌结算一次，再翻下精当本局万能牌。'
      + '打出精叫博精：没博过精只能自摸，博正精胡牌分 ×4，博副精 ×2。</p>'
      + (saved ? `<p class="saved">上次的总分：${saved.map((v, i) => `${NAMES[i]} ${v}`).join('，')}</p>` : '')
      + '</div>';
    const btns = saved
      ? [{ label: '接着打', cls: 'primary', value: 'continue' }, { label: '重新开始', value: 'new' }]
      : [{ label: '开始', cls: 'primary', value: 'new' }];
    return (await this.modal(html, btns)) as 'continue' | 'new';
  }

  async showRules(): Promise<void> {
    const html = `<div class="rules"><h2>规则速览</h2>
<p><b>翻精</b>：发完牌先翻<b>上精</b>（这张是上正精，下一张是上副精），按每家起手牌马上结算一次精分；再翻<b>下精</b>（正精、副精）当本局的万能牌。“下一张”：9→1，东→南→西→北→东，中→发→白→中。</p>
<p><b>精</b>：胡牌时能当任何牌；吃碰杠时只当本牌。别人打的精只能吃，不能碰杠。</p>
<p><b>博精</b>：打出一张精就是博精。没博过精只能自摸；吃过精的人要博过精才能胡。胡牌时每博一张正精 ×4、副精 ×2，可以连乘。</p>
<p><b>牌型</b>：平胡 1，小七对 2，十三烂 2，大七对 4，七星十三烂 4。字牌三张不同的风牌、中发白都算顺子。</p>
<p><b>胡牌分</b>：自摸三家 ×2；点炮放炮的 ×2，另两家 ×1；庄家 ×2；德国（没用精当万能）×2 再 +5；精钓、杠开、抢杠各 ×2；每家封顶 200。</p>
<p><b>精分</b>：正精 2、副精 1；满 5 分冲关：5→10、6→18、7→28、8→40、9→54、10→70；只有一家有精是霸王 ×2；两两对算差额。下家吃你的精才冲关，你一家全付。</p>
<p><b>杠分</b>：暗杠每家 2，明杠、补杠每家 1，杠精每家 10。</p></div>`;
    await this.modal(html, [{ label: '知道了', cls: 'primary', value: 'ok' }]);
  }
}
