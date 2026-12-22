import { readLocal, writeLocal } from '../storage';
import * as THREE from 'three/webgpu';
import type { Game, Seat } from '../engine/game';
import { Kind, kindOf, TileId } from '../engine/tiles';
import { HuStyle, huMoment, Motif, Tier } from './huStyle';
import { Dice } from './dice3d';
import { Post } from './post3d';
import { Box, CONSOLE_H, Room } from './scene3d';
import { discardMotion, DISCARD_MS, DRAW_DELAY_MS, DRAW_MS, HU_HIT_MS, MELD_MS, SEAT_PAN } from './motion';
import { gangSound, sfx, winSound } from './sound';
import { Vfx } from './vfx3d';
import { Glow, TD, TH, TileKit, TileParts, TW } from './tiles3d';

// 3D 牌桌。136 张牌各是一个常驻的 3D 物体；每次 sync 按对局状态算出每张牌该在哪
// （牌墙、手牌、副露、牌河、翻开的精），位置变了就沿弧线补间飞过去。
//
// 牌墙：每家面前 17 墩、每墩两张。摸牌顺序从开门的地方顺时针走，杠后补牌从另一头（牌尾）拿。
// 引擎里的牌墙只是一个数组，这里按"前面摸了几张、后面补了几张"把剩下的牌摆回对应的墩上。

const GAP = 0.04;
const STACKS = 17;
const STACK_W = TW + 0.035;
const WALL_Z = 9.7;
const HAND_Z = 12;
const ME_Z = 12.55;
const RIVER_Z = 3.75;
const TILT = 0.52;
const ME = 1.32; // 自己的手牌放大一点
const ME_COMPACT = 1.65; // 手机上再大一点，手指好点
const QUALITY_KEY = 'jian-mahjong-quality';
const WINDS = ['东', '南', '西', '北'];

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const qa = (axis: THREE.Vector3, a: number) => new THREE.Quaternion().setFromAxisAngle(axis, a);
const Q_STAND = new THREE.Quaternion();
const Q_ME = qa(X, -TILT);
const Q_FLAT = qa(X, -Math.PI / 2);
const Q_DOWN = qa(X, Math.PI / 2);
const Q_SIDE = qa(Y, Math.PI / 2).multiply(Q_FLAT);
/** 屏幕位置 0 下（自己）1 右（下家）2 上（对家）3 左（上家）；每家的局部坐标里 +z 指向这家坐的位置，+x 是这家的右手 */
const SEAT_Q = [0, Math.PI / 2, Math.PI, -Math.PI / 2].map(a => qa(Y, a));

interface Pose { p: THREE.Vector3; q: THREE.Quaternion; s: number }
interface Target extends Pose {
  delay?: number;
  dur?: number;
  arc?: number;
  spawn?: Pose;
  /** 你看不到这张牌的正面（别人的手牌、牌墙、扣着的暗杠） */
  hidden?: boolean;
  pick?: boolean;
  river?: boolean;
  pos?: number;
  cue?: 'deal' | 'draw' | 'clack' | 'tile';
  lift?: boolean;
  /** 中控台上摆着看的精牌，不发光 */
  display?: boolean;
  /** 在牌墙里：换墩时直接挪过去（背面都一样，看不出来），不用飞 */
  wall?: boolean;
  slot?: number;
  /** 胡牌摊牌：立着的牌往桌子中间推倒 */
  fall?: boolean;
  /** 结算精分时亮出来的精：0 正精、1 副精，发光并标上正副 */
  spot?: 0 | 1;
}
/** 推倒：绕倒下那一侧的底边转；布局给的终点和纯转出来的位置差一点，边倒边挪过去 */
interface Fall { pivot: THREE.Vector3; axis: THREE.Vector3; corr: THREE.Vector3 }
interface Tween { from: Pose; to: Target; t0: number; dur: number; arc: number; wait: boolean; fall: Fall | null; hit: boolean }
interface Tile extends TileParts {
  id: TileId;
  cur: Pose;
  tgt: Pose | null;
  tw: Tween | null;
  wall: boolean;
}
interface Anim { t0: number; dur: number; step: (k: number) => void; done?: () => void }

/** 一局的牌墙安排：从哪开门、每张起手牌原来在哪一墩、精在哪一墩 */
interface Plan {
  handNo: number;
  owner: number;
  j0: number;
  n: number;
  jingStack: number;
  slotOf: Map<TileId, number>;
  init: TileId[];
  front: number[];
  back: number[];
}

export interface SyncOpts {
  human: Seat;
  reveal?: boolean;
  hideJing?: boolean;
  /** 精牌翻到哪一步：0 扣在牌墙里，1 翻开上精，2 再翻开下精，3（默认）两张摆到中控台上 */
  jingShown?: number;
  selected?: TileId | null;
  recommended?: TileId;
  lastDiscard?: TileId | null;
  /** wall：开局把 136 张牌码成牌墙（从桌面下升起来）；deal：从牌墙发到各家手里 */
  stage?: 'wall' | 'deal' | 'quick' | 'instant';
  /** 结算精分：各家（按座位）要亮出来的精，悬在这家面前排成一排；jing 是算分用的正精、副精 */
  spot?: { tiles: TileId[][]; jing: [Kind, Kind] };
}

/** 结算精分时，各方位（0 下 1 右 2 上 3 左）亮精那一排的中心 */
const SPOT_AT = [
  new THREE.Vector3(0, 3, 7),
  new THREE.Vector3(9.6, 3, 0.8),
  new THREE.Vector3(0, 3, -6.6),
  new THREE.Vector3(-9.6, 3, 0.8),
];
const SPOT_S = 1.3;

const ease = (k: number) => 1 - (1 - k) ** 3;
const easeInOut = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2);
/** 推倒时转过的角度：先慢后快地倒下（k=0.72 砸到桌面），再弹两下停住 */
const FALL_HIT = 0.72;
function fallAngle(k: number) {
  if (k < FALL_HIT) return (Math.PI / 2) * (k / FALL_HIT) ** 2.4;
  const b = (k - FALL_HIT) / (1 - FALL_HIT);
  return Math.PI / 2 - 0.2 * Math.abs(Math.sin(2 * Math.PI * b)) * (1 - b) ** 2;
}
function topple(from: Pose, to: Pose): Fall | null {
  const dq = to.q.clone().multiply(from.q.clone().invert());
  if (Math.abs(2 * Math.acos(Math.min(1, Math.abs(dq.w))) - Math.PI / 2) > 0.2) return null;
  const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(dq).setY(0); // 牌顶倒向哪边
  if (dir.lengthSq() < 0.5) return null;
  dir.normalize();
  const axis = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
  const pivot = from.p.clone().setY(from.p.y - (TH / 2) * from.s).addScaledVector(dir, (TD / 2) * from.s);
  const end = from.p.clone().sub(pivot).applyAxisAngle(axis, Math.PI / 2).add(pivot);
  return { pivot, axis, corr: to.p.clone().sub(end) };
}
const pose = (p: THREE.Vector3, q: THREE.Quaternion, s: number): Pose => ({ p: p.clone(), q: q.clone(), s });
const SPAWN = pose(new THREE.Vector3(0, 1.6, 0), Q_DOWN, 0.45);

function samePose(a: Pose, b: Pose) {
  return a.p.distanceToSquared(b.p) < 1e-6 && Math.abs(a.q.dot(b.q)) > 0.999999 && Math.abs(a.s - b.s) < 1e-4;
}

/** 发牌：三轮每家 4 张（两墩），然后每家 1 张，庄家再多 1 张 */
const dealDelay = (slot: number) => 0.15 + (slot < 48 ? Math.floor(slot / 4) : 12 + (slot - 48)) * 0.17;

export class Table3D {
  readonly renderer: THREE.WebGPURenderer;
  readonly ready: Promise<void>;
  onPick: ((t: TileId) => void) | null = null;
  high: boolean;
  /** 手机横屏：自己的手牌放大，省电画质也按高一点的分辨率渲染 */
  private compact = false;
  private meScale = ME;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(36, 16 / 9, 1, 260);
  private room: Room;
  private post: Post;
  private kit: TileKit;
  private fx: Vfx;
  /** 灯和环境光的正常亮度，胡牌时压暗再恢复 */
  private lightBase = { spot: 0, env: 0 };
  private dice = new Dice();
  private tiles: Tile[] = [];
  private marker: THREE.Group;
  private markerY = -1;
  private markerStart = 0;
  private lastClack = 0;
  private anims: Anim[] = [];
  private pickIds = new Set<TileId>();
  private picking = false;
  private hover: TileId | null = null;
  private lastSync: { g: Game; o: SyncOpts } | null = null;
  private plan: Plan | null = null;
  private slotTile = new Map<number, TileId>();
  private revealed = false;
  private loaded = false;
  private awake = 0;
  private last = 0;
  private camBase = new THREE.Vector3(0, 30.15, 24.83);
  private lookBase = new THREE.Vector3(0, 0, 1.7);
  private camOff = new THREE.Vector3();
  private lookOff = new THREE.Vector3();
  private camToken = 0;
  private shakeAmp = 0;
  private shakeT0 = 0;
  private ray = new THREE.Raycaster();

  constructor(host: HTMLElement) {
    // 没选过画质时：电脑默认高画质，手机默认省电
    const q = readLocal(QUALITY_KEY);
    const phone = matchMedia('(pointer: coarse)').matches && Math.min(innerWidth, innerHeight) < 560;
    this.high = q ? q !== 'low' : !phone;
    // WebGPU 渲染器；浏览器不支持 WebGPU 时它自己退回 WebGL 2
    const r = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance' });
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    host.appendChild(r.domElement);
    this.renderer = r;
    const aniso = 16;

    const sc = this.scene;
    this.room = new Room(sc, aniso);
    this.lightBase = { spot: this.room.spot.intensity, env: sc.environmentIntensity };
    this.fx = new Vfx(sc);
    this.fx.setAmbient(this.high);
    this.fx.camera = this.camera;
    sc.add(this.fx.root, this.dice.root);
    this.dice.onHit = (pan, strength) => sfx('dice', pan, strength);

    // 手机省电模式开局只生成 256 宽的牌面，两种画质共用到本次退出。
    this.kit = new TileKit(phone && !this.high ? 256 : 512);
    for (let id = 0; id < 136; id++) {
      const parts = this.kit.make(kindOf(id));
      parts.body.userData.id = parts.face.userData.id = id;
      parts.root.visible = false;
      sc.add(parts.root);
      this.tiles.push({ id, ...parts, cur: pose(SPAWN.p, SPAWN.q, 1), tgt: null, tw: null, wall: false });
    }
    this.ready = r.init().then(() => Promise.all([this.kit.ready, this.room.ready]))
      .catch(err => console.error('素材加载失败，先用没有贴图的样子画', err))
      .then(() => this.warmup()).then(() => {
      this.loaded = true;
    });

    // 最后打出的那张牌上面一个上下浮动的金色箭头
    this.marker = new THREE.Group();
    const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffb45c').multiplyScalar(2.4) });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.44, 24), glow);
    cone.rotation.x = Math.PI;
    this.marker.add(cone);
    this.marker.visible = false;
    sc.add(this.marker);

    this.post = new Post(r, sc, this.camera, this.room.haze);
    this.post.setQuality(this.high);
    this.room.spot.castShadow = this.high;

    this.resize();
    addEventListener('resize', () => this.resize());
    // 自己判断"按下又在原地抬起"，不依赖浏览器合成的 click；不限按住多久，画面卡一下也不会吞掉点击
    let down: { x: number; y: number; id: number } | null = null;
    r.domElement.addEventListener('pointerdown', e => {
      down = e.isPrimary && e.button === 0 && this.picking ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
    });
    r.domElement.addEventListener('pointercancel', () => { down = null; });
    r.domElement.addEventListener('pointerup', e => {
      if (down?.id !== e.pointerId) return;
      const d = down;
      down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14) return;
      const id = this.pickAt(e);
      if (id !== null) this.onPick?.(id);
    });
    r.domElement.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      this.setHover(this.pickAt(e));
    });
    requestAnimationFrame(this.loop);
  }

  /**
   * 预先编译所有着色器。Windows 上浏览器把着色器翻译成 D3D，第一次用到某种材质会卡一下，
   * 所以趁开始界面显示的时候把每种材质都摆出来编译一遍（异步，不卡页面）。
   */
  private async warmup() {
    const extra = new THREE.Group();
    this.tiles.forEach((t, i) => {
      t.root.visible = true;
      t.root.position.set((i % 17) - 8, 0.5, Math.floor(i / 17) - 4);
      this.kit.setGlow(t, (i % 3) as Glow);
      t.badge.visible = i % 3 === 1;
    });
    extra.add(this.dice.sample());
    this.fx.warm();
    this.marker.visible = true;
    this.scene.add(extra);
    try {
      await this.post.compile();
      this.post.render(performance.now());
    } catch {
      // 编译失败也照样能画，只是第一次会卡
    }
    this.scene.remove(extra);
    this.fx.warmDone();
    this.marker.visible = false;
    for (const t of this.tiles) {
      t.root.visible = false;
      this.kit.setGlow(t, Glow.None);
      t.badge.visible = false;
    }
    this.wake(300);
  }

  // ---------------- 牌墙 ----------------

  prepareHand(g: Game) {
    this.plan = this.makePlan(g);
  }

  private makePlan(g: Game): Plan {
    const n = g.dice[0] + g.dice[1];
    // 从庄家起逆时针数骰子点数定在谁面前开门，再从这家右手数几墩
    const owner = (g.dealer + n - 1) % 4;
    const j0 = Math.min(g.dice[0], g.dice[1]) * 2 + 1;
    const slotOf = new Map<TileId, number>();
    let k = 0;
    for (let r = 0; r < 3; r++) {
      for (let p = 0; p < 4; p++) {
        const h = g.players[(g.dealer + p) % 4].hand;
        for (let i = 0; i < 4; i++) slotOf.set(h[r * 4 + i], k++);
      }
    }
    for (let p = 0; p < 4; p++) slotOf.set(g.players[(g.dealer + p) % 4].hand[12], k++);
    slotOf.set(g.players[g.dealer].hand[13], k);
    // 从牌尾数第 n 墩：上面那张是上精，下面那张是下精
    const jingStack = STACKS * 4 - n;
    slotOf.set(g.upperTile, jingStack * 2);
    slotOf.set(g.lowerTile, jingStack * 2 + 1);
    const front: number[] = [];
    for (let s = 53; s < 136; s++) if (s >> 1 !== jingStack) front.push(s);
    const back: number[] = [];
    for (let st = STACKS * 4 - 1; st >= 27; st--) if (st !== jingStack) back.push(st * 2, st * 2 + 1);
    back.push(53);
    return { handNo: g.handNo, owner, j0, n, jingStack, slotOf, init: g.wall.slice(), front, back };
  }

  /** 第 slot 个位置（按摸牌顺序，每墩先上后下）：在谁面前、是第几墩 */
  private slotWhere(slot: number) {
    const pl = this.plan!;
    const k = pl.j0 + (slot >> 1);
    return { seat: (pl.owner - Math.floor(k / STACKS) + 400) % 4, j: k % STACKS, top: slot % 2 === 0 };
  }

  private slotPose(slot: number, human: Seat): Target {
    const { seat, j, top } = this.slotWhere(slot);
    const tg = this.put((seat - human + 4) % 4, (8 - j) * STACK_W, TD * (top ? 1.5 : 0.5) + 0.002, WALL_Z, Q_DOWN);
    tg.hidden = true;
    tg.wall = true;
    tg.slot = slot;
    return tg;
  }

  private put(pos: number, x: number, y: number, z: number, q: THREE.Quaternion, s = 1): Target {
    return {
      p: new THREE.Vector3(x, y, z).applyQuaternion(SEAT_Q[pos]),
      q: SEAT_Q[pos].clone().multiply(q),
      s,
    };
  }

  /** 牌墙里剩下的牌：前面摸走 f 张、后面补走 b 张，其余按顺序摆回去 */
  private wallTargets(g: Game, human: Seat, m: Map<TileId, Target>) {
    const pl = this.plan!;
    const L = g.wall.length;
    if (!L) return;
    const f = pl.init.indexOf(g.wall[0]);
    const last = pl.init.indexOf(g.wall[L - 1]);
    if (f < 0 || last < 0) return;
    const b = pl.init.length - 1 - last;
    const taken = new Set([...pl.front.slice(0, f), ...pl.back.slice(0, b)]);
    let slots = pl.front.filter(s => !taken.has(s));
    const z = pl.back.find(s => !taken.has(s));
    if (L >= 2 && z !== undefined && z !== slots[0]) slots = [...slots.filter(s => s !== z), z];
    g.wall.forEach((t, i) => {
      if (slots[i] === undefined) return;
      m.set(t, this.slotPose(slots[i], human));
      this.slotTile.set(slots[i], t);
    });
  }

  // ---------------- 布局 ----------------

  private layout(g: Game, o: SyncOpts): Map<TileId, Target> {
    const m = new Map<TileId, Target>();
    const pl = this.plan!;
    const human = o.human;
    this.slotTile.clear();

    if (o.stage === 'wall') {
      for (const [t, s] of pl.slotOf) {
        m.set(t, this.slotPose(s, human));
        this.slotTile.set(s, t);
      }
      this.wallTargets(g, human, m);
      for (const tg of m.values()) {
        tg.spawn = pose(tg.p.clone().setY(tg.p.y - 2.6), tg.q, 1);
        tg.delay = (tg.slot! >> 1) * 0.012 + (tg.slot! % 2 ? 0 : 0.05);
        tg.dur = 620;
        tg.arc = 0;
      }
      return m;
    }

    const wildRank = (t: TileId) => (!o.hideJing && g.isWild(t) ? (kindOf(t) === g.jing[0] ? 0 : 1) : 2);
    for (let seat = 0; seat < 4; seat++) {
      const pos = (seat - human + 4) % 4;
      const pl2 = g.players[seat];
      const me = seat === human;
      const s = me ? this.meScale : 1;
      const hz = me ? ME_Z : HAND_Z;
      const step = (TW + GAP) * s;
      // 胡牌时把最后那张留在单独的摸牌位，点炮、自摸都能直接看出来。
      const hu = g.result?.hu;
      const drawn = hu?.winner === seat ? hu.tile
        : g.phase === 'turn' && g.turn === seat && g.lastDrawn !== null && pl2.hand.includes(g.lastDrawn)
          ? g.lastDrawn : null;
      const hand = pl2.hand.filter(t => t !== drawn).sort((a, b) => wildRank(a) - wildRank(b) || a - b);
      const flat = !me && !!o.reveal;
      const yStand = me ? (TH / 2) * s * Math.cos(TILT) + (TD / 2) * s * Math.sin(TILT) : TH / 2;
      let x = -(14 * step + 0.5) / 2;
      const place = (t: TileId, xx: number, i: number) => {
        let tg: Target;
        if (flat) {
          tg = this.put(pos, xx, TD / 2, hz, Q_FLAT);
          // 胡家先推，其余各家稍后跟上。每三张响一次，避免同一帧几十声叠加。
          const first = g.result?.hu?.winner ?? g.dealer;
          tg.delay = ((seat - first + 4) % 4) * 0.065 + i * 0.035;
          tg.fall = true;
          tg.dur = 390;
          if (i % 3 === 0) tg.cue = 'clack';
        } else {
          const lift = me && t === o.selected ? 0.6 : me && t === o.recommended ? 0.32 : me && this.picking && t === this.hover ? 0.18 : 0;
          tg = this.put(pos, xx, yStand + lift, hz, me ? Q_ME : Q_STAND, s);
          tg.hidden = !me;
          tg.pick = me;
          tg.lift = me && t === o.selected;
        }
        tg.pos = pos;
        const k = pl.slotOf.get(t);
        if (o.stage === 'deal' && k !== undefined) {
          tg.delay = dealDelay(k) + (k < 48 ? (k % 4) * 0.012 : 0);
          tg.dur = 400;
          tg.arc = 2.1;
          if (k >= 48 || k % 4 === 0) tg.cue = 'deal';
        } else if (t === hu?.tile && !o.reveal) {
          tg.dur = HU_HIT_MS;
          tg.arc = 2.3;
        } else if (!o.stage && t === drawn && this.tiles[t].wall) {
          tg.delay = (g.afterKong ? MELD_MS : DRAW_DELAY_MS) / 1000;
          tg.dur = DRAW_MS;
          tg.arc = 2.5;
          tg.cue = 'draw';
        }
        m.set(t, tg);
      };
      hand.forEach((t, i) => place(t, x + step * (i + 0.5), i));
      x += step * hand.length;
      if (drawn !== null) {
        x += 0.45 * s;
        place(drawn, x + step / 2, hand.length);
        x += step;
      }
      x += 0.7;
      const open = me || !!o.reveal;
      for (const meld of pl2.melds) {
        meld.tiles.forEach((t, i) => {
          const side = meld.claimed === t;
          const w = side ? TH : TW;
          const down = meld.type === 'angang' && (!open || i === 0 || i === 3);
          const z = hz + (me ? 0.35 : 0) + (side ? (TH - TW) / 2 : 0);
          const tg = this.put(pos, x + w / 2, TD / 2, z, down ? Q_DOWN : side ? Q_SIDE : Q_FLAT);
          tg.hidden = down;
          tg.dur = MELD_MS;
          m.set(t, tg);
          x += w + 0.02;
        });
        x += 0.32;
      }
      pl2.river.forEach((t, i) => {
        let row = Math.floor(i / 6);
        let col = i % 6;
        if (row > 3) {
          col = 6 + (i - 24);
          row = 3;
        }
        // 每张稍微歪一点点，像手放上去的
        const jit = ((t * 37) % 11) - 5;
        const tg = this.put(pos, (col - 2.5) * (TW + GAP) + jit * 0.004, TD / 2, RIVER_Z + row * (TH + 0.03),
          qa(Y, jit * 0.005).multiply(Q_FLAT));
        tg.river = true;
        tg.pos = pos;
        // 结算亮完精后也会回到牌河，那次不用响。
        if (!o.stage && t === o.lastDiscard) {
          tg.cue = 'tile';
          tg.dur = DISCARD_MS;
          tg.arc = 1.9;
        }
        m.set(t, tg);
      });
    }

    // 精牌
    const js = o.jingShown ?? 3;
    const top = pl.jingStack * 2;
    if (js <= 2) {
      const up = this.slotPose(top, human);
      const low = this.slotPose(top + 1, human);
      this.slotTile.set(top, g.upperTile);
      this.slotTile.set(top + 1, g.lowerTile);
      if (js >= 1) {
        // 翻成正面朝上，并且转成正对着你
        up.q = Q_FLAT.clone();
        up.hidden = false;
        up.wall = false;
        if (js === 2) {
          const { seat } = this.slotWhere(top);
          const inward = new THREE.Vector3(0, 0, -(TH + 0.35)).applyQuaternion(SEAT_Q[(seat - human + 4) % 4]);
          up.p.add(inward).setY(TD / 2);
          low.q = Q_FLAT.clone();
          low.hidden = false;
          low.wall = false;
        }
      }
      m.set(g.upperTile, up);
      m.set(g.lowerTile, low);
    } else {
      const jy = CONSOLE_H + (TD / 2) * 0.72 + 0.014;
      const jingTile = (t: TileId, x: number) => {
        const tg = this.put(0, x, jy, 1.12, Q_FLAT, 0.72);
        tg.display = true;
        tg.dur = 700;
        tg.arc = 3;
        m.set(t, tg);
      };
      jingTile(g.upperTile, -0.82);
      jingTile(g.lowerTile, 0.82);
    }

    if (o.spot) {
      const { tiles, jing } = o.spot;
      tiles.forEach((ids, seat) => {
        const pos = (seat - human + 4) % 4;
        ids.forEach((t, i) => {
          const tg = this.spotPose(pos, i, ids.length);
          tg.spot = kindOf(t) === jing[0] ? 0 : 1;
          tg.delay = 0.05 + i * 0.06;
          tg.dur = 620;
          tg.arc = 2;
          m.set(t, tg);
        });
      });
    }

    this.wallTargets(g, human, m);
    return m;
  }

  /** 亮精那一排里第 i 张（共 n 张）：悬在这家面前，正对着镜头 */
  private spotPose(pos: number, i: number, n: number): Target {
    const p = SPOT_AT[pos].clone();
    p.x += (i - (n - 1) / 2) * (TW + 0.1) * SPOT_S;
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(this.camBase, p, Y));
    return { p, q, s: SPOT_S };
  }

  /** 亮精那一排上方在屏幕上的位置（CSS 像素），放分数标签用 */
  spotLabelAt(pos: number) {
    const p = SPOT_AT[pos].clone();
    p.y += (TH / 2) * SPOT_S + 0.35;
    const v = p.project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  sync(g: Game, o: SyncOpts) {
    if (!this.plan || this.plan.handNo !== g.handNo) this.prepareHand(g);
    const now = performance.now();
    // 慢帧时，先补完上一次出牌的落点，再让吃碰等新动作接管。
    this.stepTiles(now);
    this.lastSync = { g, o };
    const instant = o.stage === 'instant';
    if (instant || o.stage === 'wall' || o.stage === 'quick') {
      for (const t of this.tiles) {
        t.tgt = null;
        t.tw = null;
        t.wall = false;
        t.root.visible = false;
      }
      this.marker.visible = false;
      this.revealed = false;
    }
    const tg = this.layout(g, o);
    this.pickIds.clear();
    for (const t of this.tiles) {
      const to = tg.get(t.id);
      if (!to) {
        t.root.visible = false;
        t.tw = null;
        t.tgt = null;
        t.wall = false;
        continue;
      }
      if (to.pick) this.pickIds.add(t.id);
      const wild = to.spot !== undefined || (!o.hideJing && !to.hidden && !to.display && g.isWild(t.id));
      const sel = to.pick && t.id === o.selected;
      // 只标出公开的同牌，牌墙、暗杠和别人的暗手都不能透出提示。
      const match = o.selected != null && !to.hidden && !to.pick && !to.display && kindOf(t.id) === kindOf(o.selected);
      this.kit.setGlow(t, match ? Glow.Match : to.pick && t.id === o.recommended ? Glow.Jing : wild ? Glow.Jing : sel ? Glow.Sel : Glow.None);
      t.badge.visible = wild;
      if (wild) t.badge.material = this.kit.badges[to.spot ?? (kindOf(t.id) === g.jing[0] ? 0 : 1)];
      if (instant) {
        t.cur = pose(to.p, to.q, to.s);
        t.root.visible = true;
        this.apply(t);
      } else if (!t.tgt) {
        const sp = o.stage === 'quick' ? pose(to.p.clone().setY(to.p.y - 2), to.q, to.s) : to.spawn ?? SPAWN;
        if (o.stage === 'quick') to.arc = 0;
        t.cur = pose(sp.p, sp.q, sp.s);
        this.apply(t);
        this.tween(t, to, now + (to.delay ?? 0) * 1000, true);
      } else if (t.wall && to.wall && !t.tw) {
        if (!samePose(t.tgt, to)) {
          t.cur = pose(to.p, to.q, to.s);
          this.apply(t);
        }
      } else if (!samePose(t.tgt, to)) {
        this.tween(t, to, now + (to.delay ?? 0) * 1000, false);
      }
      t.tgt = pose(to.p, to.q, to.s);
      t.wall = !!to.wall;
    }
    const ld = o.lastDiscard ?? null;
    const lt = ld !== null ? tg.get(ld) : undefined;
    const flight = ld === null ? null : this.tiles[ld].tw;
    this.marker.visible = !!lt?.river && (!flight || flight.hit);
    if (lt?.river) {
      this.marker.position.set(lt.p.x, 0, lt.p.z);
      this.markerY = TD + 1.03;
    }

    const human = o.human;
    if (o.reveal && !this.revealed) {
      this.revealed = true;
      const w = g.result?.hu?.winner;
      if (!instant && w !== undefined) this.sweep(g.players[w].hand);
    }
    this.room.drawConsole({
      left: g.wall.length,
      handNo: g.handNo,
      winds: [0, 1, 2, 3].map(p => WINDS[((human + p) % 4 - g.dealer + 4) % 4]),
      dealerPos: (g.dealer - human + 4) % 4,
      turnPos: g.phase === 'turn' ? (g.turn - human + 4) % 4 : -1,
      jing: (o.jingShown ?? 3) >= 3,
    });
    this.wake(150);
  }

  private apply(t: Tile) {
    t.root.position.copy(t.cur.p);
    t.root.quaternion.copy(t.cur.q);
    t.root.scale.setScalar(t.cur.s);
  }

  private tween(t: Tile, to: Target, t0: number, spawn: boolean) {
    const from = pose(t.cur.p, t.cur.q, t.cur.s);
    const d = from.p.distanceTo(to.p);
    const dur = to.dur ?? (spawn ? 460 : Math.min(to.pick ? DISCARD_MS : 520, 135 + d * 24));
    const arc = to.arc ?? (spawn ? 1.8 : d > 2.5 ? Math.min(2.6, 0.4 + d * 0.12) : 0);
    const fall = to.fall && !spawn ? topple(from, to) : null;
    t.tw = { from, to, t0, dur, arc, wait: spawn, fall, hit: false };
    t.root.visible = !spawn || t0 <= performance.now();
  }

  // ---------------- 每帧 ----------------

  private loop = (now: number) => {
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    let busy = this.stepTiles(now);
    busy = this.stepAnims(now) || busy;
    busy = this.fx.update(dt, now) || busy;
    busy = this.dice.update(now) || busy;
    busy = this.stepCamera(now) || busy;
    busy = this.post.busy || busy;
    if (this.marker.visible) {
      const age = Math.max(0, now - this.markerStart);
      this.marker.position.y = this.markerY + Math.sin(age / 260) * 0.12 + 0.55 * Math.exp(-age / 90);
    }
    // 高画质一直画（精牌的金边在呼吸、颗粒在动）；省电模式只在有东西动的时候画
    // 贴图没加载完之前不画，免得先按没有贴图的材质编译一遍着色器
    if (this.loaded && (this.high || busy || now < this.awake)) this.post.render(now);
  };

  wake(ms = 100) {
    this.awake = Math.max(this.awake, performance.now() + ms);
  }

  private stepTiles(now: number) {
    let drawSeat: number | undefined;
    let busy = false;
    for (const t of this.tiles) {
      const tw = t.tw;
      if (!tw) continue;
      busy = true;
      if (now < tw.t0) {
        if (tw.wait) t.root.visible = false;
        continue;
      }
      t.root.visible = true;
      const k = Math.min(1, (now - tw.t0) / tw.dur);
      const to = tw.to;
      const pos = to.pos ?? 0;
      let e = ease(k);
      if (tw.fall) {
        const th = fallAngle(k);
        const f = tw.fall;
        t.cur.p.copy(tw.from.p).sub(f.pivot).applyAxisAngle(f.axis, th).add(f.pivot).addScaledVector(f.corr, e);
        t.cur.q.slerpQuaternions(tw.from.q, to.q, th / (Math.PI / 2));
        if (!tw.hit && k >= FALL_HIT) {
          tw.hit = true;
          if (to.cue === 'clack' && now - this.lastClack > 38) {
            this.lastClack = now;
            sfx('clack', SEAT_PAN[pos], 0.8);
          }
        }
      } else if (to.cue === 'tile' && !tw.wait) {
        const m = discardMotion(k);
        e = m.travel;
        t.cur.p.lerpVectors(tw.from.p, to.p, e);
        t.cur.p.y += tw.arc * m.lift + m.rock * TH / 2;
        t.cur.q.slerpQuaternions(tw.from.q, to.q, m.turn);
        if (m.rock) t.cur.q.multiply(qa(X, m.rock));
        if (m.landed && !tw.hit) {
          tw.hit = true;
          sfx('tile', SEAT_PAN[pos], pos === 0 ? 1 : 0.84);
          this.fx.dust(to.p, 4);
          if (this.lastSync?.o.lastDiscard === t.id) {
            this.markerStart = now;
            this.marker.visible = true;
          }
        }
      } else {
        const draw = to.cue === 'draw';
        if (draw) e = k * k * (3 - 2 * k);
        if (to.lift && !tw.wait) e += 1.25 * k * (1 - k) ** 2;
        t.cur.p.lerpVectors(tw.from.p, to.p, e);
        t.cur.p.y += tw.arc * Math.sin(Math.PI * Math.min(1, k * (draw ? 1 : 1.1)));
        t.cur.q.slerpQuaternions(tw.from.q, to.q, e);
        if (!tw.hit && (to.cue === 'deal' || to.cue === 'draw') && k >= (draw ? 0.7 : 0.97)) {
          tw.hit = true;
          if (draw) drawSeat = pos;
          else sfx('deal', SEAT_PAN[pos], pos === 0 ? 1 : 0.7);
        }
        if (to.river && k === 1 && this.lastSync?.o.lastDiscard === t.id) this.marker.visible = true;
      }
      t.cur.s = tw.from.s + (to.s - tw.from.s) * e;
      this.apply(t);
      if (k >= 1) t.tw = null;
    }
    // 同帧先登记落牌，让摸牌避开落桌起音，不受遍历牌序影响。
    if (drawSeat !== undefined) sfx('draw', SEAT_PAN[drawSeat], drawSeat === 0 ? 1 : 0.7);
    return busy;
  }

  /** 冲击波扫过：附近的牌按离中心的远近依次被震起来一点，歪一下再落回原位 */
  private hop(at: THREE.Vector3, radius: number, height: number, speed = 12) {
    const now = performance.now();
    for (const t of this.tiles) {
      if (!t.root.visible || !t.tgt) continue;
      const d = Math.hypot(t.cur.p.x - at.x, t.cur.p.z - at.z);
      if (d > radius || d < 0.2) continue;
      const f = (1 - d / radius) ** 1.5;
      // 随机量按位置取，叠在一起的两张牌墙一起动，不会互相穿过去
      const r = Math.abs(Math.sin(Math.round(t.cur.p.x * 4) * 12.9898 + Math.round(t.cur.p.z * 4) * 78.233) * 43758.5453) % 1;
      const h = height * f * (0.8 + r * 0.4);
      const axis = new THREE.Vector3(t.cur.p.z - at.z, 0, at.x - t.cur.p.x).normalize();
      const tilt = 0.22 * f;
      const q = new THREE.Quaternion();
      const v = new THREE.Vector3();
      this.anims.push({
        t0: now + (d / speed) * 1000,
        dur: 520,
        step: k => {
          // 一次抛起落下，再在桌面上小弹一下；绕牌底（叠着的就是整摞的底）歪过去
          const y = k < 0.7 ? 4 * (k / 0.7) * (1 - k / 0.7) : 0.18 * Math.sin(Math.PI * (k - 0.7) / 0.3);
          q.setFromAxisAngle(axis, tilt * Math.sin(Math.PI * Math.min(1, k / 0.7)));
          v.set(0, t.cur.p.y, 0).applyQuaternion(q);
          t.root.position.set(t.cur.p.x + v.x, v.y + h * y, t.cur.p.z + v.z);
          t.root.quaternion.copy(t.cur.q).premultiply(q);
        },
        done: () => this.apply(t),
      });
    }
    this.wake(1600);
  }

  /** 把灯和环境光压暗一会儿（胡牌时让特效更显眼），再慢慢恢复 */
  private dim(to: number, dur: number) {
    const set = (f: number) => {
      this.room.spot.intensity = this.lightBase.spot * f;
      this.scene.environmentIntensity = this.lightBase.env * f;
    };
    this.anims.push({
      t0: performance.now(),
      dur,
      step: k => set(k < 0.12 ? 1 - (1 - to) * (k / 0.12) : k < 0.65 ? to : to + (1 - to) * ((k - 0.65) / 0.35)),
      done: () => set(1),
    });
  }

  private stepAnims(now: number) {
    if (!this.anims.length) return false;
    for (const a of [...this.anims]) {
      if (now < a.t0) continue;
      const k = Math.min(1, (now - a.t0) / a.dur);
      a.step(k);
      if (k >= 1) {
        this.anims.splice(this.anims.indexOf(a), 1);
        a.done?.();
      }
    }
    return true;
  }

  private stepCamera(now: number) {
    const c = this.camera;
    c.position.copy(this.camBase).add(this.camOff);
    const look = this.lookBase.clone().add(this.lookOff);
    let busy = false;
    if (this.shakeAmp > 0) {
      const k = Math.max(0, (now - this.shakeT0) / 460);
      if (k >= 1) {
        this.shakeAmp = 0;
      } else {
        const a = this.shakeAmp * (1 - k) ** 2;
        // 有衰减的回震，幅度和频率不随帧率变化。
        const side = Math.sin(k * Math.PI * 7);
        c.position.x += side * a * 0.28;
        c.position.y -= Math.sin(k * Math.PI * 9) * a * 0.48;
        look.x -= side * a * 0.13;
        busy = true;
      }
    }
    c.lookAt(look);
    return busy;
  }

  /** 镜头平滑移到 base + 偏移；新的移动会接管旧的 */
  private camMove(cam: THREE.Vector3, look: THREE.Vector3, dur: number): Promise<void> {
    const tok = ++this.camToken;
    if (dur === 0) {
      this.camOff.copy(cam);
      this.lookOff.copy(look);
      this.wake(150);
      return Promise.resolve();
    }
    const c0 = this.camOff.clone();
    const l0 = this.lookOff.clone();
    return new Promise(res => {
      this.anims.push({
        t0: performance.now(),
        dur,
        step: k => {
          if (tok !== this.camToken) return;
          const e = easeInOut(k);
          this.camOff.lerpVectors(c0, cam, e);
          this.lookOff.lerpVectors(l0, look, e);
        },
        done: res,
      });
    });
  }

  /** 镜头凑近某一点：amount 0..1 是往那边走多少 */
  private camNear(at: THREE.Vector3, amount: number, dur: number) {
    return this.camMove(at.clone().sub(this.camBase).multiplyScalar(amount), at.clone().sub(this.lookBase).multiplyScalar(0.92), dur);
  }

  camHome(dur = 900) {
    return this.camMove(new THREE.Vector3(), new THREE.Vector3(), dur);
  }

  private resize() {
    const w = innerWidth;
    const h = innerHeight;
    const dpr = devicePixelRatio || 1;
    // 高画质至少按 2560×1440 的像素量渲染（屏幕小就超采样），抗锯齿交给时间抗锯齿
    const pr = this.high ? Math.min(2, Math.max(dpr, Math.sqrt(3.7e6 / (w * h)))) : Math.min(dpr, this.compact ? 2 : 1.25);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h);
    this.post.setSize(w, h, pr);
    const aspect = w / h;
    const ref = 16 / 9;
    const base = 36;
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(base / 2)) * ref);
    this.camera.fov = aspect < ref ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / aspect)) : base;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.wake(150);
  }

  setCompact(on: boolean) {
    if (on === this.compact) return;
    this.compact = on;
    this.meScale = on ? ME_COMPACT : ME;
    this.resize();
    if (this.lastSync) this.sync(this.lastSync.g, { ...this.lastSync.o, stage: undefined });
  }

  setQuality(high: boolean) {
    this.high = high;
    writeLocal(QUALITY_KEY, high ? 'high' : 'low');
    this.room.spot.castShadow = high;
    this.post.setQuality(high);
    this.fx.setAmbient(high);
    this.resize();
  }

  // ---------------- 点牌 ----------------

  set pickEnabled(v: boolean) {
    this.picking = v;
    if (!v) this.setHover(null);
  }

  get pickEnabled() {
    return this.picking;
  }

  private pickAt(e: MouseEvent): TileId | null {
    if (!this.picking || !this.pickIds.size) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(v, this.camera);
    // 牌身正面是空的（牌面单独一个网格），两个都要测
    const objs = this.tiles.filter(t => this.pickIds.has(t.id)).flatMap(t => [t.body, t.face]);
    const hit = this.ray.intersectObjects(objs, false)[0];
    return hit ? (hit.object.userData.id as TileId) : null;
  }

  private setHover(id: TileId | null) {
    if (id === this.hover) return;
    this.hover = id;
    this.renderer.domElement.style.cursor = id !== null ? 'pointer' : '';
    if (this.lastSync) this.sync(this.lastSync.g, { ...this.lastSync.o, stage: undefined });
  }

  /** 牌在屏幕上的位置（CSS 像素），测试用 */
  screenPos(id: TileId) {
    const v = this.tilePos(id).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  /** 牌上沿正中在屏幕上的位置（CSS 像素），听牌标记用 */
  tileTopScreen(id: TileId) {
    const t = this.tiles[id];
    const ps = t.tgt ?? t.cur;
    const up = new THREE.Vector3(0, (TH / 2) * ps.s, 0).applyQuaternion(ps.q);
    const v = ps.p.clone().add(up).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  tilePos(id: TileId) {
    const t = this.tiles[id];
    return (t.tgt ?? t.cur).p.clone();
  }

  // ---------------- 开局：骰子、数墩、翻精 ----------------

  /** 开局镜头从斜上方绕过来 */
  sweepIn() {
    const from = this.camBase.clone().applyAxisAngle(Y, 0.75).setY(this.camBase.y + 7).sub(this.camBase);
    this.camOff.copy(from);
    this.lookOff.set(0, 0, -2);
    void this.camHome(2600);
  }

  /** 庄家从自己这边把两颗骰子扔到桌上 */
  rollDice(v: [number, number], dealerPos: number): Promise<void> {
    const q = SEAT_Q[dealerPos];
    const from = new THREE.Vector3(1.6, 2.8, 7.6).applyQuaternion(q);
    const dir = new THREE.Vector3(-0.42, 0, -1).applyQuaternion(q);
    const walls: Box[] = [0, 1, 2, 3].map(p => {
      const c = new THREE.Vector3(0, TD, WALL_Z).applyQuaternion(SEAT_Q[p]);
      const along = (STACKS * STACK_W) / 2;
      return { pos: c, half: p % 2 ? new THREE.Vector3(TH / 2, TD, along) : new THREE.Vector3(along, TD, TH / 2) };
    });
    return this.dice.roll(v, from, dir, [...this.room.colliders, ...walls]);
  }

  hideDice() {
    this.dice.hide();
  }

  /** 镜头凑到翻精的那一墩 */
  lookAtJing(dur = 900) {
    const pl = this.plan!;
    return this.camNear(this.tilePos(this.slotTile.get(pl.jingStack * 2)!), 0.42, dur);
  }

  /** 从牌尾一墩一墩数到精那一墩，镜头跟过去 */
  async countStacks(): Promise<void> {
    const pl = this.plan!;
    void this.lookAtJing();
    await new Promise(r => setTimeout(r, 650));
    for (let i = 0; i < pl.n; i++) {
      const st = STACKS * 4 - 1 - i;
      const ids = [this.slotTile.get(st * 2), this.slotTile.get(st * 2 + 1)].filter((t): t is TileId => t !== undefined);
      const lastOne = i === pl.n - 1;
      sfx('clack');
      for (const id of ids) {
        const t = this.tiles[id];
        this.anims.push({
          t0: performance.now(),
          dur: lastOne ? 420 : 260,
          step: k => {
            t.root.position.y = t.cur.p.y + Math.sin(Math.PI * k) * (lastOne ? 0.5 : 0.28);
          },
          done: () => this.apply(t),
        });
      }
      if (lastOne) {
        const at = this.tilePos(ids[0]);
        this.fx.shock(at, '#ffd36b', 2.8, 650);
        this.fx.glints(at.setY(TD * 2 + 0.3), 5);
      }
      await new Promise(r => setTimeout(r, lastOne ? 450 : 150));
    }
  }

  // ---------------- 特效 ----------------

  shake(a = 0.7) {
    this.shakeAmp = a;
    this.shakeT0 = performance.now();
    this.wake(600);
  }

  /** 胡牌特写要看全手牌和副露。左右两家斜着看，减少牌在画面纵向占的空间。 */
  private focus(hold: number) {
    if (!this.lastSync) return;
    const { g, o } = this.lastSync;
    const winner = g.result?.hu?.winner;
    if (winner === undefined) return;
    const p = g.players[winner];
    const ids = [...p.hand, ...p.melds.flatMap(m => m.tiles)];
    const bounds = new THREE.Box3().setFromPoints(ids.map(t => this.tilePos(t)));
    const look = bounds.getCenter(new THREE.Vector3());
    const pos = (winner - o.human + 4) % 4;
    const back = this.camBase.clone().sub(this.lookBase).normalize();
    if (pos % 2) back.applyAxisAngle(Y, pos === 1 ? 0.92 : -0.92);
    else look.z -= pos === 0 ? 2.6 : -2.6;
    const right = Y.clone().cross(back).normalize();
    const up = back.clone().cross(right);
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    let distance = 19;
    for (const id of ids) {
      const rel = this.tilePos(id).sub(look);
      const margin = this.tiles[id].tgt!.s * 1.1;
      const w = (Math.abs(rel.dot(right)) + margin) / this.camera.aspect;
      const h = Math.abs(rel.dot(up)) + margin;
      distance = Math.max(distance, rel.dot(back) + Math.max(w, h) / (tan * 0.87));
    }
    const cam = look.clone().addScaledVector(back, distance);
    const tok = this.camToken + 1;
    void this.camMove(cam.sub(this.camBase), look.sub(this.lookBase), 480)
      .then(() => new Promise(r => setTimeout(r, hold)))
      .then(() => {
        if (this.camToken === tok) void this.camHome(900);
      });
  }

  /** 胡家推倒的牌从左到右依次亮一下金边 */
  private sweep(hand: TileId[]) {
    const ids = [...hand].sort((a, b) => this.screenPos(a).x - this.screenPos(b).x);
    ids.forEach((id, i) => {
      const t = this.tiles[id];
      setTimeout(() => {
        if (t.glow !== Glow.None) return;
        this.kit.setGlow(t, Glow.Sel);
        setTimeout(() => {
          if (t.glow === Glow.Sel) this.kit.setGlow(t, Glow.None);
        }, 700);
      }, 365 + i * 52);
    });
  }

  /** 屏幕上的位置（0..1，左上为原点） */
  private screenUv(at: THREE.Vector3) {
    const v = at.clone().project(this.camera);
    return [(v.x + 1) / 2, (1 - v.y) / 2] as const;
  }

  fxFlip(tile: TileId, big: boolean) {
    const at = this.tilePos(tile);
    this.fx.flash(at, '#ffd38a', big ? 70 : 35, 1100);
    this.fx.shock(at, '#ffcf6a', big ? 6.5 : 4.2, 850);
    this.fx.sparks(at.clone().setY(at.y + 0.3), '#ffd590', big ? 170 : 80, [2.5, big ? 9 : 6]);
    this.fx.embers(at, '#ffb453', big ? 60 : 26);
    this.fx.glints(at.clone().setY(at.y + 0.6), big ? 10 : 5);
    if (big) {
      this.fx.pillar(at, '#ffcf6a', 9, 0.8, 1600);
      this.hop(at, 5, 0.35, 9);
      const [x, y] = this.screenUv(at);
      this.post.wave(x, y, 800);
    }
    this.wake(2600);
  }

  sparkleJing(g: Game, human: Seat) {
    g.players[human].hand.filter(t => g.isWild(t)).forEach((t, i) => {
      setTimeout(() => {
        const at = this.tilePos(t);
        at.y += 0.5;
        const z = kindOf(t) === g.jing[0];
        this.fx.glints(at, 4, z ? '#ffe9a8' : '#ffd49a');
        this.fx.embers(at, z ? '#ffc65a' : '#ff9e45', 10, 2);
        this.wake(1600);
      }, i * 110);
    });
  }

  fxBo(tile: TileId) {
    const at = this.tilePos(tile);
    this.fx.flash(at, '#ffcf80', 50, 1100);
    this.fx.pillar(at, '#ffc95a', 7.5, 0.65, 1400);
    this.fx.shock(at, '#ffcf6a', 4.4, 800);
    this.fx.sparks(at.clone().setY(0.4), '#ffd590', 110, [3, 8]);
    this.fx.embers(at, '#ffb453', 40);
    this.wake(2600);
  }

  /**
   * 杠（吃碰不放特效）：明杠、补杠是一道金光砸下来；暗杠是两圈紫光荡开、紫色光点往上飘；
   * 杠精是金光加红光，再敲一声锣。
   */
  fxGang(tiles: TileId[], kind: 'ming' | 'an' | 'jing') {
    const at = new THREE.Vector3();
    for (const t of tiles) at.add(this.tilePos(t));
    at.divideScalar(tiles.length);
    const low = at.clone().setY(0.35);
    gangSound(kind);
    if (kind === 'ming') {
      this.fx.flash(at, '#ffd27a', 34, 800);
      this.fx.pillar(at, '#ffc95a', 3.2, 0.5, 700);
      this.fx.shock(at, '#ffcf6a', 5, 700);
      this.fx.sparks(low, '#ffd590', 60, [2.5, 7], 2.4);
      this.fx.dust(at, 8);
      this.shake(0.3);
    } else if (kind === 'an') {
      this.fx.flash(at, '#8f6cff', 24, 1000);
      this.fx.shock(at, '#a48aff', 4.2, 800);
      this.fx.shock(at, '#7357e0', 6.4, 1000, 170);
      this.fx.embers(at, '#bba4ff', 30, 1.5);
      this.fx.dust(at, 10, '#9a8cbc');
      this.shake(0.22);
    } else {
      this.fx.flash(at, '#ffcf6a', 46, 1000);
      this.fx.pillar(at, '#ffc95a', 5, 0.6, 1000);
      this.fx.shock(at, '#ffd36b', 5.4, 750);
      this.fx.shock(at, '#ff8a3a', 7.6, 1000, 150);
      this.fx.sparks(low, '#ffe0a0', 90, [3, 8], 2.6);
      this.fx.glints(at, 8, '#fff0c8', 2.6, 1.4);
      this.shake(0.35);
    }
    this.wake(2400);
  }

  // ---------------- 胡牌演出 ----------------

  /**
   * 胡牌：镜头推过去，按档次放特效（档次越高越大），不同的名堂各有自己的一段：
   * 点炮、抢杠是一道闪电从放炮那家劈过来，德国是一圈玉色的光，精钓是一根金线和水波，杠开是梅花，
   * 小七对是七对光点盘旋上去，大七对是四下重击，十三烂是满桌乱炸的火花，七星十三烂是北斗七星，
   * 天胡是天上劈下来的闪电、光柱和金雨，地胡是整张桌子炸开。三档以上放烟花，四档再加鞭炮纸屑。
   * from 是放炮或被抢杠的那家在屏幕上的方位（0 下 1 右 2 上 3 左），自摸为 null。
   */
  fxHu(tile: TileId, st: HuStyle, from: number | null) {
    const at = this.tilePos(tile);
    const T = st.tier;
    const has = (m: Motif) => st.motifs.includes(m);
    this.focus(has('qixing') ? 700 : 1000 + T * 300);
    this.dim(T >= 3 ? 0.3 : 0.52, huMoment(st) + 300);
    if (from !== null) {
      const src = this.put(from, 0, 0.6, RIVER_Z + 2.2, Q_FLAT).p;
      this.fx.bolt(src, at.clone().setY(at.y + 0.4), has('qianggang') ? '#ff4a30' : '#ffb45a');
      this.fx.flash(src, has('qianggang') ? '#ff6a4a' : '#ffb070', 45, 650);
    }
    winSound(T);
    setTimeout(() => this.huBurst(at, T), HU_HIT_MS);
    if (T >= 3) this.huFireworks(T);
    if (T >= 4) {
      setTimeout(() => this.fx.confetti(new THREE.Vector3(0, 14, 2), 320, 7), 1000);
      if (!has('tian')) this.fx.goldRain(at, 2000, 900);
    }
    if (has('deguo')) this.fxDeguo(at);
    if (has('jingdiao')) this.fxJingDiao(at);
    if (has('gangkai')) this.fxGangKai(at);
    if (has('xiaoqidui')) this.fxQiDui(at);
    if (has('daqidui')) this.fxPengPeng(at);
    if (has('shisanlan')) this.fxShiSanLan(at);
    if (has('qixing')) this.fxQiXing(at);
    if (has('tian')) this.fxTian(at);
    if (has('di')) this.fxDi();
    this.wake(huMoment(st) + 3000);
  }

  /** 胡的那张牌上炸开：闪光、冲击波、光柱、火花、余烬，周围的牌跳起来 */
  private huBurst(at: THREE.Vector3, T: Tier) {
    const k = [0, 0.75, 1, 1.25, 1.5][T];
    const [x, y] = this.screenUv(at);
    this.post.wave(x, y, 480 + T * 115);
    if (T >= 3) this.post.aberrate();
    this.post.pump(0.1 + 0.1 * T, T >= 3 ? 0.3 : 0.12, 1800 + T * 600);
    this.fx.flash(at, '#fff0d0', 72 * k, 550 + T * 105);
    this.fx.flash(at, '#ff9a4a', 28 * k, 950 + T * 120, 120);
    this.fx.shock(at, '#ffd77a', 7 + 1.5 * T, 1050);
    this.fx.shock(at, '#ff8a4a', 4.5 + T, 950, 140);
    this.fx.pillar(at, '#ffd36b', 7 + 2.5 * T, 0.35 + 0.13 * T, 740 + T * 220);
    this.fx.sparks(at.clone().setY(0.5), '#fff1c4', 140 + 50 * T, [4, 9 + T], 3.6);
    this.fx.sparks(at.clone().setY(0.5), '#ff9a4a', 70 + 25 * T, [3, 9], 3);
    this.fx.embers(at, '#ffbe5a', 40 + 25 * T, 2.6);
    this.fx.glints(at.clone().setY(1), 6 + 4 * T);
    this.hop(at, 6 + 1.5 * T, 0.4 + 0.15 * T);
    this.shake(0.2 + 0.22 * T);
  }

  /** 三档以上：牌桌上空放烟花 */
  private huFireworks(T: Tier) {
    const colors = ['#ffd36b', '#ff5a4a', '#7dffc4', '#ffffff', '#ff9ad5', '#8fc8ff'];
    const n = T >= 4 ? 6 : 2;
    for (let i = 0; i < n; i++) {
      const p = new THREE.Vector3((Math.random() - 0.5) * 18, 9 + Math.random() * 5, (Math.random() - 0.5) * 8 + 1);
      const d = 900 + i * (T >= 4 ? 330 : 420);
      this.fx.firework(p, colors[(i + (T >= 4 ? 0 : 1)) % colors.length], 150, d);
    }
  }

  /** 德国：一圈玉色的光点绕着那张牌升上去，再一道白玉光柱 */
  private fxDeguo(at: THREE.Vector3) {
    const d = 500;
    this.fx.pillar(at, '#a8ffe0', 13, 1.2, 2400, d);
    this.fx.shock(at, '#dafff2', 7, 1000, d);
    for (let i = 0; i < 10; i++) {
      const a0 = (i / 10) * Math.PI * 2;
      this.fx.orb(false, i % 2 ? '#c9ffe9' : '#7dffc4', {
        path: k => new THREE.Vector3(at.x + Math.cos(a0 + k * 4) * (2.4 - k), 0.4 + k * 6, at.z + Math.sin(a0 + k * 4) * (2.4 - k)),
        size: k => 0.9 * (1 - k * 0.5),
        alpha: k => Math.min(1, k * 6) * (1 - k),
      }, 1800, d + i * 40);
    }
    setTimeout(() => this.fx.glints(at.clone().setY(1.5), 10, '#dafff0'), d + 300);
  }

  /** 精钓：从上面垂下一根金线钓住那张牌，桌面上一圈圈水波 */
  private fxJingDiao(at: THREE.Vector3) {
    const d = 450;
    this.fx.beam(at.clone().setY(30), at.clone().setY(at.y + 0.5), '#ffe7a0', 0.05, { grow: 320, hold: 1100, fade: 600, delay: d, k: 4 });
    for (let i = 0; i < 3; i++) {
      this.fx.shock(at, '#a8dcff', 4 + i * 2, 1300, d + 350 + i * 300);
    }
    this.fx.orb(true, '#fff2c0', {
      path: () => at.clone().setY(at.y + 0.7),
      size: k => 1.6 + Math.sin(k * 20) * 0.3,
      alpha: k => Math.min(1, k * 5) * (1 - k),
    }, 1600, d + 300);
  }

  /** 杠开（杠上开花）：一朵梅花炸开，再从上面飘下一阵花瓣 */
  private fxGangKai(at: THREE.Vector3) {
    setTimeout(() => this.fx.petals(at.clone().setY(at.y + 0.8), 130), 300);
    setTimeout(() => this.fx.petals(at.clone().setY(9), 110, 6), 800);
  }

  /** 小七对：七对光点一对一对盘旋着升上去 */
  private fxQiDui(at: THREE.Vector3) {
    for (let i = 0; i < 7; i++) {
      for (let j = 0; j < 2; j++) {
        const a0 = (i / 7) * Math.PI * 2 + j * 0.42;
        this.fx.orb(false, j ? '#fff3cf' : '#ffc95a', {
          path: k => new THREE.Vector3(at.x + Math.cos(a0 + k * 5) * (1.2 + k * 2.2), 0.6 + k * 7, at.z + Math.sin(a0 + k * 5) * (1.2 + k * 2.2)),
          size: k => 1.1 - k * 0.5,
          alpha: k => Math.min(1, k * 5) * (1 - k * k),
        }, 1900, 420 + i * 110);
      }
    }
  }

  /** 大七对：四下重击，整张桌子跟着跳 */
  private fxPengPeng(at: THREE.Vector3) {
    for (let i = 0; i < 4; i++) {
      const d = 520 + i * 300;
      setTimeout(() => {
        this.fx.shock(at, i % 2 ? '#ffb347' : '#ffd77a', 8 + i * 2.5, 800);
        this.fx.flash(at, '#ffcc88', 40 + i * 15, 600);
        this.fx.dust(at, 10);
        this.fx.sparks(at.clone().setY(0.4), '#ffd590', 50, [3, 7]);
        this.hop(at, 12 + i * 3, 0.35 + i * 0.1, 16);
        this.shake(0.5 + i * 0.15);
      }, d);
    }
  }

  /** 十三烂：十三处五颜六色的火花满桌乱炸 */
  private fxShiSanLan(at: THREE.Vector3) {
    const colors = ['#ffd36b', '#ff8a5a', '#9fe8ff', '#b6ff9f', '#ffb8e1'];
    for (let i = 0; i < 13; i++) {
      const d = 450 + i * 75;
      const p = new THREE.Vector3(at.x * 0.4 + (Math.random() - 0.5) * 14, 0.4, at.z * 0.4 + (Math.random() - 0.5) * 10);
      const c = colors[i % colors.length];
      setTimeout(() => {
        this.fx.sparks(p, c, 40, [2.5, 7], 3);
        this.fx.glints(p.clone().setY(1), 2, c);
      }, d);
    }
  }

  /** 七星十三烂：北斗七星一颗颗亮起来连成勺子，再一起落进胡的那张牌 */
  private fxQiXing(at: THREE.Vector3) {
    // 北斗七星（天枢、天璇、天玑、天权、玉衡、开阳、摇光）在天上的大致位置，单位是度
    const STARS: [number, number][] = [[0.5, 6.75], [0.26, 1.4], [7.7, -1.3], [10.8, 2], [16.2, 0.96], [20.5, -0.1], [23.9, -5.7]];
    const LINES = [[0, 1], [1, 2], [2, 3], [3, 0], [3, 4], [4, 5], [5, 6]];
    // 摆在镜头回到原位时正对镜头的一个平面上，在牌桌上空
    const m = new THREE.Matrix4().lookAt(this.camBase, this.lookBase, Y);
    const right = new THREE.Vector3().setFromMatrixColumn(m, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(m, 1);
    const c = this.lookBase.clone().lerp(this.camBase, 0.36);
    const pos = STARS.map(([x, y]) => c.clone().addScaledVector(right, (x - 12.2) * 0.62).addScaledVector(up, (y - 0.4) * 0.62 + 1.5));
    const t0 = 1700;
    const step = 200;
    const lineAt = t0 + 7 * step;
    const shoot = lineAt + 900;
    const fall = 420;
    const target = at.clone().setY(at.y + 0.5);
    pos.forEach((p, i) => {
      const appear = t0 + i * step;
      const total = shoot + fall - appear;
      const ks = (shoot - appear) / total;
      this.fx.orb(true, '#fff6dc', {
        path: k => (k < ks ? p : p.clone().lerp(target, ((k - ks) / (1 - ks)) ** 2)),
        size: k => (k < ks
          ? 2.4 * Math.min(1, (k * total) / 180) * (1 + 0.12 * Math.sin((k * total) / 90))
          : 2.4 * (1 - (0.6 * (k - ks)) / (1 - ks))),
        alpha: k => Math.min(1, (k * total) / 120),
      }, total, appear, 3.2);
      setTimeout(() => this.fx.glints(p, 3, '#fff6dc', 2.2), appear);
    });
    LINES.forEach(([a, b], i) => this.fx.beam(pos[a], pos[b], '#ffe9b0', 0.035, {
      grow: 160, hold: shoot - lineAt - i * 60 - 160, fade: 200, delay: lineAt + i * 60, k: 2.6,
    }));
    setTimeout(() => {
      this.huBurst(at, 4);
      this.fx.pillar(at, '#fff3c8', 22, 1.4, 2400);
    }, shoot + fall);
  }

  /** 天胡：天上劈下几道闪电，落下一根大光柱和一阵金雨 */
  private fxTian(at: THREE.Vector3) {
    for (let i = 0; i < 3; i++) {
      const p = new THREE.Vector3((Math.random() - 0.5) * 16, 0.2, (Math.random() - 0.5) * 12);
      this.fx.bolt(p.clone().setY(34), p, '#dfe8ff', 120 + i * 180);
      setTimeout(() => {
        this.fx.flash(p, '#dfe8ff', 90, 500);
        this.fx.shock(p, '#dfe8ff', 5, 700);
      }, 160 + i * 180);
    }
    this.fx.pillar(at, '#fff3c8', 40, 2.4, 3400, 300);
    this.fx.goldRain(at, 2600, 500);
  }

  /** 地胡：桌面整个炸开，三圈大冲击波，所有牌都跳起来 */
  private fxDi() {
    const c = new THREE.Vector3(0, 0, 1.5);
    for (let i = 0; i < 3; i++) {
      setTimeout(() => {
        this.fx.shock(c, '#ffb35a', 14 + i * 6, 1100);
        this.fx.embers(c, '#ffb35a', 60, 2.4, 6);
        this.fx.dust(c, 14);
        this.hop(c, 30, 0.6, 14);
        this.shake(0.9);
      }, 400 + i * 380);
    }
  }

  /** 结算画面上大字砸下来的时候，三档以上牌桌上空再放几朵烟花（隔着半透明的结算画面也看得到） */
  fxCelebrate(T: Tier) {
    const colors = ['#ffd36b', '#ff5a4a', '#ffffff', '#7dffc4', '#ff9ad5'];
    const n = T >= 4 ? 5 : 2;
    for (let i = 0; i < n; i++) {
      const p = new THREE.Vector3((Math.random() - 0.5) * 20, 10 + Math.random() * 4, (Math.random() - 0.5) * 8);
      const d = 150 + i * 380;
      this.fx.firework(p, colors[i % colors.length], 170, d);
    }
    this.wake(n * 400 + 3500);
  }

  // ---------------- 精分演出 ----------------

  /** 亮精那一排刚摆好：每家闪一下 */
  fxSpotIn(pos: number) {
    const c = SPOT_AT[pos];
    this.fx.flash(c, '#ffd38a', 26, 700);
    this.fx.glints(c, 4, '#fff0c8', 2.4, 2.5);
    this.wake(1500);
  }

  /** 冲关、霸王精：level 是冲关的档次（0 没冲关，1~3 越来越大），霸王再加一层红金色的 */
  fxSpot(pos: number, level: number, bawang: boolean) {
    const c = SPOT_AT[pos];
    const floor = c.clone().setY(0.04);
    if (level >= 1) {
      this.fx.flash(c, '#ffd38a', 40 + 25 * level, 1100);
      this.fx.shock(floor, '#ffcf6a', 5 + 2.5 * level, 900);
      this.fx.sparks(c, '#ffe2a0', 60 + 50 * level, [3, 6 + 2 * level], 3);
      this.fx.embers(c, '#ffb453', 20 + 20 * level, 2.4, 2.5);
      if (level >= 2) {
        this.fx.pillar(floor, '#ffcf6a', 10 + 3 * level, 1.4, 1600);
        this.hop(floor, 9, 0.35, 12);
      }
      if (level >= 3) {
        this.fx.firework(c.clone().setY(11), '#ffd36b', 150, 300);
        this.fx.firework(c.clone().add(new THREE.Vector3(3, 9, -2)), '#ff6a4a', 130, 650);
      }
      this.shake(0.25 + 0.2 * level);
    }
    if (bawang) {
      const d = level ? 700 : 450;
      setTimeout(() => {
        this.fx.flash(c, '#ff7a4a', 90, 1400);
        this.fx.pillar(floor, '#ff8a4a', 18, 2, 2200);
        this.fx.shock(floor, '#ff5a3a', 9, 1000);
        this.fx.shock(floor, '#ffd36b', 6, 900, 160);
        this.fx.sparks(c, '#ff9a6a', 160, [4, 11], 3.4);
        this.fx.embers(c, '#ff8a4a', 70, 2.6, 3);
        this.hop(floor, 14, 0.55, 12);
        this.shake(0.8);
        const [x, y] = this.screenUv(c);
        this.post.wave(x, y, 900);
      }, d);
    }
    this.wake(3500);
  }

}
