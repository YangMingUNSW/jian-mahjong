import type { Game, HuInfo, Seat } from '../engine/game';
import { SHAPE_BASE, SHAPE_NAME } from '../engine/hand';
import { chongGuan, huLabels, JingSettlement } from '../engine/scoring';
import { Kind, kindName, kindOf, TileId } from '../engine/tiles';
import { fan, HuStyle, jingLevel, Tier } from './huStyle';
import { snd } from './sound';
import type { Table3D } from './table3d';
import { faceSvg } from './tileface';

// 结算演出，都是盖在 3D 牌桌上面的网页元素（舞台坐标，电脑上是 1280 × 720）：
// 胡牌——摊开的手牌、毛笔大字、一个个盖上去的印章、一条条算分、总分滚上去，铜钱从输家飞到赢家；
// 精分——各家亮出来的精上面标分数，冲关、霸王精盖章放特效，铜钱飞过去。

export interface CeremonyHost {
  stage: HTMLElement;
  table: Table3D;
  scale(): number;
  /** 舞台的逻辑宽高 */
  size(): { w: number; h: number };
  posOf(seat: Seat): number;
  /** 名牌中心（舞台坐标） */
  plateCenter(seat: Seat): { x: number; y: number };
  /** 你、下家、对家、上家 */
  shortName(seat: Seat): string;
  /** 东家（你）这种 */
  seatLabel(g: Game, seat: Seat): string;
  floatDeltas(d: number[]): void;
  setBanner(title: string | null, sub?: string): void;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

function div(cls: string, html = ''): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  return d;
}

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);

/** 背景里飘的光点和（四档）鞭炮纸屑，画在一张画布上 */
function sky(canvas: HTMLCanvasElement, T: Tier, W: number, H: number): () => void {
  canvas.width = W;
  canvas.height = H;
  const x = canvas.getContext('2d')!;
  const dot = document.createElement('canvas');
  dot.width = dot.height = 32;
  const d = dot.getContext('2d')!;
  const g = d.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,240,200,1)');
  g.addColorStop(0.3, 'rgba(255,200,110,.55)');
  g.addColorStop(1, 'rgba(255,170,60,0)');
  d.fillStyle = g;
  d.fillRect(0, 0, 32, 32);
  const R = Math.random;
  const motes = Array.from({ length: [0, 24, 60, 110, 130][T] }, () => ({
    x: R() * W, y: H * 0.4 + R() * H * 0.72, vy: -(18 + R() * 46), s: 6 + R() * 14, ph: R() * 6.28,
  }));
  const paper = Array.from({ length: T >= 4 ? 150 : 0 }, () => ({
    x: R() * W, y: -R() * (H + 40), vy: 70 + R() * 90, vx: (R() - 0.5) * 50, rot: R() * 6.28, vr: (R() - 0.5) * 9,
    w: 6 + R() * 5, h: 11 + R() * 8, red: R() < 0.78, ph: R() * 6.28,
  }));
  let last = performance.now();
  let alive = true;
  const loop = (now: number) => {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    x.clearRect(0, 0, W, H);
    x.globalCompositeOperation = 'lighter';
    for (const m of motes) {
      m.y += m.vy * dt;
      m.x += Math.sin(now / 900 + m.ph) * 12 * dt;
      if (m.y < -20) {
        m.y = H + 20;
        m.x = R() * W;
      }
      x.globalAlpha = 0.35 + 0.35 * Math.sin(now / 260 + m.ph);
      x.drawImage(dot, m.x - m.s / 2, m.y - m.s / 2, m.s, m.s);
    }
    x.globalCompositeOperation = 'source-over';
    x.globalAlpha = 1;
    for (const p of paper) {
      p.y += p.vy * dt;
      p.x += (p.vx + Math.sin(now / 500 + p.ph) * 30) * dt;
      p.rot += p.vr * dt;
      if (p.y > H + 20) {
        p.y = -20;
        p.x = R() * W;
      }
      const flip = Math.cos(p.rot * 0.8 + p.ph);
      x.save();
      x.translate(p.x, p.y);
      x.rotate(p.rot);
      x.scale(Math.max(0.15, Math.abs(flip)), 1);
      const lit = 0.75 + 0.25 * flip;
      x.fillStyle = p.red ? `rgb(${Math.round(220 * lit)},${Math.round(30 * lit)},${Math.round(22 * lit)})`
        : `rgb(${Math.round(255 * lit)},${Math.round(196 * lit)},${Math.round(60 * lit)})`;
      x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      x.restore();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return () => {
    alive = false;
  };
}

export class Ceremony {
  constructor(private h: CeremonyHost) {}

  private toStage(p: { x: number; y: number }) {
    const r = this.h.stage.getBoundingClientRect();
    const s = this.h.scale();
    return { x: (p.x - r.left) / s, y: (p.y - r.top) / s };
  }

  // ---------------- 铜钱 ----------------

  /** 铜钱从 from 家的名牌沿弧线飞到 to 家，钱越多铜钱越多；返回最后一枚落地的时间（毫秒） */
  coins(from: Seat, to: Seat, amount: number, delay = 0): number {
    if (amount <= 0 || from === to) return 0;
    const a = this.h.plateCenter(from);
    const b = this.h.plateCenter(to);
    const n = Math.min(10, Math.max(2, Math.ceil(Math.sqrt(amount) * 1.4)));
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 140 };
    let end = 0;
    for (let i = 0; i < n; i++) {
      const c = div('coin');
      this.h.stage.appendChild(c);
      const jx = (Math.random() - 0.5) * 60;
      const jy = (Math.random() - 0.5) * 50;
      const frames: Keyframe[] = [];
      for (let k = 0; k <= 10; k++) {
        const t = k / 10;
        const px = (1 - t) ** 2 * a.x + 2 * (1 - t) * t * (mid.x + jx) + t * t * b.x;
        const py = (1 - t) ** 2 * a.y + 2 * (1 - t) * t * (mid.y + jy) + t * t * b.y;
        frames.push({
          transform: `translate(${px}px, ${py}px) translate(-50%, -50%) rotate(${t * 540}deg) scale(${0.7 + 0.5 * Math.sin(Math.PI * t)})`,
          opacity: t < 0.08 ? t / 0.08 : 1,
        });
      }
      const d = delay + i * 60;
      const dur = 680 + Math.random() * 120;
      end = Math.max(end, d + dur);
      c.style.opacity = '0';
      c.animate(frames, { duration: dur, delay: d, easing: 'cubic-bezier(.45,.05,.55,.95)', fill: 'forwards' }).onfinish = () => c.remove();
      if (i % 2 === 0 || i === n - 1) snd.coin((d + dur) / 1000, 0.1);
    }
    return end;
  }

  // ---------------- 胡牌 ----------------

  /** 胡牌结算演出；点一下跳到最后，再点一下关掉。autoClose > 0 时（观战）演完自动关 */
  win(g: Game, hu: HuInfo, st: HuStyle, autoClose = 0): Promise<void> {
    const T = st.tier;
    const h = this.h;
    const root = div(`winshow t${T}`);
    const canvas = document.createElement('canvas');
    canvas.className = 'ws-sky';
    root.append(div('ws-dim'), div('ws-rays'), canvas);
    const body = div('ws-body');
    root.appendChild(body);
    const { w: sw, h: sh } = h.size();
    const stopSky = sky(canvas, T, sw, sh);

    // 谁胡了
    const how = hu.zimo ? '自摸' : hu.qiangGang ? '抢杠胡' : '胡牌';
    const from = hu.from === null ? '' : ` · ${h.shortName(hu.from)}${hu.qiangGang ? '被抢杠' : '放炮'}`;
    const who = div('ws-who', `<b>${h.seatLabel(g, hu.winner)}</b> ${how}${from}`);

    // 摊开的手牌：暗手、胡的那张、明牌
    const p = g.players[hu.winner];
    const tile = (t: TileId, cls = '') => {
      const j = g.isWild(t) && !cls ? (kindOf(t) === g.jing[0] ? ' jz' : ' jf') : '';
      return `<div class="t${j}${cls}">${faceSvg(kindOf(t))}</div>`;
    };
    const handTiles = p.hand.filter(t => t !== hu.tile).sort((a, b) => a - b);
    const hand = div('ws-hand', handTiles.map(t => tile(t)).join('') + '<span class="gap"></span>' + tile(hu.tile, ' win')
      + (p.melds.length ? '<span class="gap"></span>' + p.melds.map(m => `<div class="meld">${m.tiles.map(t => tile(t)).join('')}</div>`).join('') : ''));

    // 大字和印章
    const size = [0, 104, 126, 146, 168][T] * (st.title.length >= 5 ? 0.72 : st.title.length >= 4 ? 0.84 : 1);
    const title = div('ws-title', `<i class="swipe"></i><span class="word"><b style="font-size:${Math.round(size)}px">${fan(st.title)}</b></span>`);
    // 印章挂在大字的右下角
    const seals = div('ws-seals', st.seals.map(s => `<span class="seal">${fan(s)}</span>`).join(''));
    title.querySelector('.word')!.appendChild(seals);

    // 一条条算分
    const lines = hu.tianHu || hu.diHu ? huLabels(hu) : [`${SHAPE_NAME[hu.shape]} ${SHAPE_BASE[hu.shape]} 分`, ...huLabels(hu)];
    const chips = div('ws-chips', lines.map((l, i) => `<span class="${i === 0 ? 'first' : ''}">${l}</span>`).join(''));

    // 总分和三家各付多少
    const total = div('ws-total', `<span class="lbl">${h.shortName(hu.winner)}赢</span>`
      + `<b class="num">+0</b>${st.capped ? '<span class="seal cap">封頂</span>' : ''}`);
    const pays = div('ws-pays', [0, 1, 2, 3].filter(s => s !== hu.winner)
      .map(s => `<span>${h.shortName(s)} <b>−${hu.pay[s]}</b></span>`).join(''));
    const tap = div('ws-tap', '点击继续');
    body.append(who, title, hand, chips, total, pays, tap);
    for (const e of [who, title, hand, chips, total, pays, tap]) e.style.opacity = '0';
    for (const e of [...seals.children, ...chips.children, ...hand.children] as HTMLElement[]) e.style.opacity = '0';
    const cap = total.querySelector('.cap') as HTMLElement | null;
    if (cap) cap.style.opacity = '0';
    h.stage.appendChild(root);

    // ---- 时间线：每一步都能"马上做完"（点一下跳过时用） ----
    const steps: { at: number; run: (instant: boolean) => void }[] = [];
    const at = (ms: number, run: (instant: boolean) => void) => steps.push({ at: ms, run });
    const show = (e: HTMLElement, instant: boolean, frames: Keyframe[], dur: number, easing = 'cubic-bezier(.2,.8,.2,1)') => {
      e.style.opacity = '';
      if (!instant) e.animate(frames, { duration: dur, easing });
    };

    root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, fill: 'forwards' });
    at(80, i => show(who, i, [{ opacity: 0, transform: 'translateY(-16px)' }, { opacity: 1, transform: 'none' }], 380));
    at(150, i => {
      hand.style.opacity = '';
      (Array.from(hand.children) as HTMLElement[]).forEach((e, k) => {
        e.style.opacity = '';
        if (!i) e.animate([{ opacity: 0, transform: 'translateY(26px)' }, { opacity: 1, transform: 'none' }],
          { duration: 300, delay: k * 32, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      });
    });
    // 大字：先刷一笔墨，字再砸下来
    const slam = 760;
    at(slam - 180, i => {
      title.style.opacity = '';
      if (i) return;
      title.querySelector('.swipe')!.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }],
        { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      title.querySelector('.word')!.animate([
        { transform: 'scale(2.3)', filter: 'blur(14px)', opacity: 0 },
        { transform: 'scale(0.92)', filter: 'blur(0)', opacity: 1, offset: 0.72 },
        { transform: 'scale(1)', filter: 'blur(0)', opacity: 1 },
      ], { duration: 260, delay: 180, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'backwards' });
      snd.whoosh(0.02, 0.25, 0.2);
    });
    at(slam, i => {
      if (i) return;
      snd.stamp(0, 0.5 + 0.08 * T);
      if (T >= 2) snd.cymbal(0, 0.12 + 0.05 * T, 1.2);
      if (T >= 3) snd.gong(0, T >= 4, 0.34);
      const fl = div('ws-flash');
      root.appendChild(fl);
      fl.animate([{ opacity: 0.25 + 0.15 * T }, { opacity: 0 }], { duration: 500 + 100 * T, easing: 'ease-out' }).onfinish = () => fl.remove();
      if (T >= 3) this.shakeEl(body, 6 + 4 * (T - 3));
      // 四档：字上一道光反复扫过
      title.querySelector('b')!.animate([{ backgroundPosition: '100% 0' }, { backgroundPosition: '0% 0' }],
        { duration: 900, iterations: T >= 4 ? Infinity : 1, easing: 'ease-in-out' });
      if (T >= 3) h.table.fxCelebrate(T);
    });
    // 印章一个个盖上去
    let t = slam + 380;
    (Array.from(seals.children) as HTMLElement[]).forEach(e => {
      at(t, i => {
        e.style.opacity = '';
        if (i) return;
        e.animate([
          { transform: 'scale(2.4) rotate(-18deg)', opacity: 0 },
          { transform: 'scale(0.94) rotate(-6deg)', opacity: 1, offset: 0.7 },
          { transform: 'scale(1) rotate(-6deg)', opacity: 1 },
        ], { duration: 260, easing: 'cubic-bezier(.5,0,.75,0)' });
        snd.stamp(0.18, 0.45);
        snd.bell(0.2, 12, 0.08);
      });
      t += 340;
    });
    // 算分一条条出来，木鱼一声比一声高
    at(t, i => show(chips, i, [{ opacity: 0 }, { opacity: 1 }], 200));
    (Array.from(chips.children) as HTMLElement[]).forEach((e, k) => {
      at(t + 60 + k * 210, i => {
        show(e, i, [{ opacity: 0, transform: 'translateY(10px) scale(.8)' }, { opacity: 1, transform: 'none' }], 240);
        if (!i) snd.wood(0, 900 + k * 120, 0.24);
      });
    });
    t += 60 + lines.length * 210 + 150;
    // 总分滚上去
    const num = total.querySelector('.num') as HTMLElement;
    const rollMs = [0, 700, 900, 1200, 1500][T];
    let rolling = 0;
    at(t, i => {
      total.style.opacity = '';
      if (i) {
        num.textContent = `+${st.sum}`;
        return;
      }
      total.animate([{ opacity: 0, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }], { duration: 250 });
      const t0 = performance.now();
      let lastTick = 0;
      const tick = (now: number) => {
        const k = Math.min(1, (now - t0) / rollMs);
        num.textContent = `+${Math.round(st.sum * (1 - (1 - k) ** 3))}`;
        if (now - lastTick > 85 && k < 1) {
          lastTick = now;
          snd.coin(0, 0.06);
        }
        if (k < 1) rolling = requestAnimationFrame(tick);
      };
      rolling = requestAnimationFrame(tick);
    });
    t += rollMs;
    at(t, i => {
      cancelAnimationFrame(rolling);
      num.textContent = `+${st.sum}`;
      if (i) return;
      num.animate([{ transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.3,1.3)' });
      if (T >= 3) snd.gong(0, false, 0.3);
      else snd.smallGong(0, 0.24);
      snd.cymbal(0, 0.1 + 0.04 * T, 1);
    });
    if (cap) {
      t += 320;
      at(t, i => {
        cap.style.opacity = '';
        if (i) return;
        cap.animate([
          { transform: 'scale(2.6) rotate(-20deg)', opacity: 0 },
          { transform: 'scale(1) rotate(-8deg)', opacity: 1 },
        ], { duration: 240, easing: 'cubic-bezier(.5,0,.75,0)' });
        snd.stamp(0.17, 0.6);
      });
    }
    at(t + 250, i => show(pays, i, [{ opacity: 0 }, { opacity: 1 }], 300));
    const done = t + 600;
    at(done, i => show(tap, i, [{ opacity: 0 }, { opacity: 1 }], 400));

    return new Promise(resolve => {
      const timers = steps.map(s => setTimeout(() => {
        s.run(false);
        steps.splice(steps.indexOf(s), 1);
      }, s.at));
      let finished = false;
      let closed = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        timers.forEach(clearTimeout);
        for (const s of [...steps]) s.run(true);
        steps.length = 0;
      };
      const close = () => {
        if (closed) return;
        closed = true;
        finish();
        root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: 'forwards' }).onfinish = () => {
          stopSky();
          root.remove();
          resolve();
        };
      };
      setTimeout(() => {
        finished = true;
        if (autoClose > 0) setTimeout(close, autoClose);
      }, done + 50);
      root.addEventListener('click', () => {
        if (!finished) finish();
        else close();
      });
    });
  }

  /** 胡牌分：三家的铜钱飞到胡家 */
  async payHu(hu: HuInfo): Promise<void> {
    let end = 0;
    [0, 1, 2, 3].forEach((s, i) => {
      if (s !== hu.winner) end = Math.max(end, this.coins(s, hu.winner, hu.pay[s], i * 120));
    });
    await sleep(end);
  }

  private shakeEl(e: HTMLElement, a: number) {
    const f: Keyframe[] = [];
    for (let i = 0; i <= 8; i++) {
      const k = 1 - i / 8;
      f.push({ transform: `translate(${(Math.random() - 0.5) * a * k}px, ${(Math.random() - 0.5) * a * k}px)` });
    }
    f.push({ transform: 'none' });
    e.animate(f, { duration: 420 });
  }

  // ---------------- 精分 ----------------

  /**
   * 精分结算演出：各家的精已经亮在面前（spotOn），每家上方标出"正几张、副几张 = 几分"，
   * 冲关的盖"冲关"章、按档次放特效，霸王精再盖一个大章，然后铜钱飞过去。
   */
  async jing(s: JingSettlement, label: string, jing: [Kind, Kind], spot: TileId[][],
    spotOn: (on: boolean) => void, after: () => void): Promise<void> {
    const h = this.h;
    const [jz, jf] = jing;
    h.setBanner(`${label}结算`, `${kindName(jz)} 正精 2 分 · ${kindName(jf)} 副精 1 分 · 5 分以上冲关`);
    if (s.raw.every(r => r === 0)) {
      h.setBanner(`${label}结算`, `${kindName(jz)} 正 · ${kindName(jf)} 副，没人有精`);
      await sleep(1100);
      h.setBanner(null);
      return;
    }
    spotOn(true);
    snd.whoosh(0, 0.22, 0.5);
    await sleep(780);
    const seats = [0, 1, 2, 3].filter(i => spot[i].length > 0).sort((a, b) => h.posOf(a) - h.posOf(b));
    const labels = new Map<Seat, HTMLDivElement>();
    // 标签跟着牌走（镜头晃动、移动时也对得上）
    let tracking = true;
    const track = () => {
      if (!tracking) return;
      for (const [seat, e] of labels) {
        const p = this.toStage(h.table.spotLabelAt(h.posOf(seat)));
        e.style.left = `${p.x}px`;
        e.style.top = `${p.y}px`;
      }
      requestAnimationFrame(track);
    };
    requestAnimationFrame(track);
    for (const seat of seats) {
      const pos = h.posOf(seat);
      h.table.fxSpotIn(pos);
      const nz = spot[seat].filter(t => kindOf(t) === jz).length;
      const nf = spot[seat].length - nz;
      const parts = [nz ? `正 ×${nz}` : '', nf ? `副 ×${nf}` : ''].filter(Boolean).join(' · ');
      const e = div('jlabel', `<span class="cnt">${parts}</span><b class="pts">${s.raw[seat]} 分</b>`);
      const p = this.toStage(h.table.spotLabelAt(pos));
      e.style.left = `${p.x}px`;
      e.style.top = `${p.y}px`;
      h.stage.appendChild(e);
      e.animate([{ opacity: 0, transform: 'translate(-50%, -80%) scale(.7)' }, { opacity: 1, transform: 'translate(-50%, -100%)' }],
        { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1.2)' });
      snd.wood(0, 1000 + pos * 90, 0.22);
      labels.set(seat, e);
      await sleep(220);
    }
    await sleep(450);

    // 冲关：小的先来，大的压轴
    const chong = seats.filter(i => s.raw[i] >= 5).sort((a, b) => s.raw[a] - s.raw[b]);
    for (const seat of chong) {
      const lv = jingLevel(s.raw[seat]);
      const e = labels.get(seat)!;
      e.classList.add(`lv${lv}`);
      const pts = e.querySelector('.pts')!;
      pts.textContent = `${s.raw[seat]} → ${chongGuan(s.raw[seat])} 分`;
      const seal = div('seal small', '衝關');
      e.prepend(seal);
      seal.animate([
        { transform: 'scale(2.6) rotate(-20deg)', opacity: 0 },
        { transform: 'scale(1) rotate(-8deg)', opacity: 1 },
      ], { duration: 240, easing: 'cubic-bezier(.5,0,.75,0)' });
      pts.animate([{ transform: 'scale(1.5)' }, { transform: 'scale(1)' }], { duration: 360, delay: 200 });
      h.table.fxSpot(h.posOf(seat), lv, false);
      snd.stamp(0.17, 0.5);
      await sleep([0, 900, 1150, 1500][lv]);
    }
    // 霸王精：只有一家有精，分数翻倍
    if (s.bawang >= 0 && labels.has(s.bawang)) {
      const e = labels.get(s.bawang)!;
      h.table.fxSpot(h.posOf(s.bawang), 0, true);
      await sleep(450);
      e.classList.add('bawang');
      const seal = div('seal big', '霸王');
      e.prepend(seal);
      seal.animate([
        { transform: 'scale(3) rotate(-24deg)', opacity: 0 },
        { transform: 'scale(1) rotate(-8deg)', opacity: 1 },
      ], { duration: 260, easing: 'cubic-bezier(.5,0,.75,0)' });
      const pts = e.querySelector('.pts')!;
      pts.textContent = `${s.value[s.bawang]} 分`;
      pts.animate([{ transform: 'scale(1.7)' }, { transform: 'scale(1)' }], { duration: 420, delay: 220 });
      await sleep(1300);
    }
    // 包冲关
    s.bao.forEach((k, i) => {
      if (k < 0 || !labels.has(i)) return;
      labels.get(i)!.insertAdjacentHTML('beforeend', `<span class="bao">${h.shortName(k)}包</span>`);
    });

    // 铜钱：每个有分的人收钱（包冲关的由包的人一家出）
    let end = 0;
    let n = 0;
    for (let i = 0; i < 4; i++) {
      if (s.value[i] <= 0) continue;
      const payers = s.bao[i] >= 0 ? [s.bao[i]] : [0, 1, 2, 3].filter(j => j !== i);
      for (const j of payers) end = Math.max(end, this.coins(j, i, s.bao[i] >= 0 ? 3 * s.value[i] : s.value[i], n++ * 110));
    }
    await sleep(end);
    after();
    h.floatDeltas(s.delta);
    await sleep(900);
    for (const e of labels.values()) {
      e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: 'forwards' }).onfinish = () => e.remove();
    }
    setTimeout(() => (tracking = false), 320);
    spotOn(false);
    h.setBanner(null);
    await sleep(500);
  }

  /** 杠分：输的铜钱飞给赢的 */
  async gang(delta: number[]): Promise<void> {
    if (delta.every(x => x === 0)) return;
    const win = [0, 1, 2, 3].filter(i => delta[i] > 0);
    const lose = [0, 1, 2, 3].filter(i => delta[i] < 0);
    const total = sum(win.map(i => delta[i]));
    let end = 0;
    let n = 0;
    for (const j of lose) for (const i of win) end = Math.max(end, this.coins(j, i, (-delta[j] * delta[i]) / total, n++ * 110));
    await sleep(end);
  }
}
