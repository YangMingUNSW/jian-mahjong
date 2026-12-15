import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, Seat } from '../engine/game';
import { KINDS, kindOf, TileId } from '../engine/tiles';
import { Fx } from './fx3d';
import { faceSvg } from './tileface';

// 3D 牌桌。136 张牌各是一个常驻的 3D 物体；每次 sync 按对局状态算出每张牌该在哪，
// 位置变了就沿弧线补间飞过去。只在有东西动的时候才重画，省电。

const TW = 1;
const TH = 1.36;
const TD = 0.78;
const GAP = 0.04;
const HAND_Z = 10.3;
const RIVER_Z = 3.75;
const CONSOLE = 5.4;
const CONSOLE_H = 0.34;
const TILT = 0.42;
const ME = 1.18; // 自己的手牌放大一点
const QUALITY_KEY = 'jian-mahjong-quality';
const WINDS = ['东', '南', '西', '北'];

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const qa = (axis: THREE.Vector3, a: number) => new THREE.Quaternion().setFromAxisAngle(axis, a);
const Q_STAND = new THREE.Quaternion();
const Q_ME = qa(X, -TILT);
const Q_FLAT = qa(X, -Math.PI / 2);
const Q_DOWN = qa(X, Math.PI / 2);
const Q_SIDE = qa(Y, Math.PI / 2).multiply(Q_FLAT);
/** 屏幕位置 0 下（自己）1 右（下家）2 上（对家）3 左（上家）；每家的局部坐标里 +z 指向这家坐的位置 */
const SEAT_Q = [0, Math.PI / 2, Math.PI, -Math.PI / 2].map(a => qa(Y, a));

interface Pose { p: THREE.Vector3; q: THREE.Quaternion; s: number }
interface Target extends Pose {
  delay?: number;
  spawn?: Pose;
  /** 你看不到这张牌的正面（别人的手牌、暗杠扣着的） */
  hidden?: boolean;
  pick?: boolean;
  river?: boolean;
  /** 中控台上摆着看的精牌，不发光 */
  display?: boolean;
}
interface Tween { from: Pose; to: Pose; t0: number; dur: number; arc: number; wait: boolean }
interface Tile {
  id: TileId;
  root: THREE.Group;
  body: THREE.Mesh;
  badge: THREE.Mesh;
  cur: Pose;
  tgt: Pose | null;
  tw: Tween | null;
}
interface Anim { t0: number; dur: number; step: (k: number) => void; done?: () => void }

export interface SyncOpts {
  human: Seat;
  reveal?: boolean;
  hideJing?: boolean;
  /** 中控台上翻开了几张精牌：0、1（上精）、2（上精和下精），默认 2 */
  jingShown?: number;
  selected?: TileId | null;
  lastDiscard?: TileId | null;
  deal?: boolean;
}

const ease = (k: number) => 1 - (1 - k) ** 3;
const pose = (p: THREE.Vector3, q: THREE.Quaternion, s: number): Pose => ({ p: p.clone(), q: q.clone(), s });
const SPAWN = pose(new THREE.Vector3(0, 1.6, 0), Q_DOWN, 0.45);

function samePose(a: Pose, b: Pose) {
  return a.p.distanceToSquared(b.p) < 1e-6 && Math.abs(a.q.dot(b.q)) > 0.999999 && Math.abs(a.s - b.s) < 1e-4;
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function tex(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function paint(geo: THREE.BufferGeometry, hex: string) {
  const c = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

/** 牌身：前面象牙白、后面绿色两层，中间有一道缝，和真牌一样 */
function tileGeometry() {
  const backD = TD * 0.36;
  const front = new RoundedBoxGeometry(TW, TH, TD - backD, 4, 0.1);
  front.translate(0, 0, backD / 2);
  const back = new RoundedBoxGeometry(TW, TH, backD, 4, 0.1);
  back.translate(0, 0, -(TD - backD) / 2);
  paint(front, '#f2ead8');
  paint(back, '#138a5e');
  return mergeGeometries([front, back])!;
}

async function faceTextures(aniso: number): Promise<THREE.Texture[]> {
  return Promise.all(Array.from({ length: KINDS }, async (_, k) => {
    const svg = faceSvg(k).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="320" ');
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();
    const [c, x] = canvas(240, 320);
    x.drawImage(img, 0, 0, 240, 320);
    const t = tex(c);
    t.anisotropy = aniso;
    return t;
  }));
}

function badgeTexture(ch: string, color: string) {
  const [c, x] = canvas(128, 128);
  const g = x.createRadialGradient(56, 50, 6, 64, 64, 62);
  g.addColorStop(0, '#fff5c0');
  g.addColorStop(0.55, color);
  g.addColorStop(1, '#7a4300');
  x.fillStyle = g;
  x.beginPath();
  x.arc(64, 64, 58, 0, Math.PI * 2);
  x.fill();
  x.lineWidth = 6;
  x.strokeStyle = '#fff3c4';
  x.stroke();
  x.fillStyle = '#4a1f00';
  x.font = 'bold 72px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(ch, 64, 68);
  return tex(c);
}

function feltTexture() {
  const S = 1024;
  const [c, x] = canvas(S, S);
  const g = x.createRadialGradient(S / 2, S / 2, 40, S / 2, S / 2, S * 0.72);
  g.addColorStop(0, '#2f9270');
  g.addColorStop(0.55, '#1d6b50');
  g.addColorStop(1, '#0c3427');
  x.fillStyle = g;
  x.fillRect(0, 0, S, S);
  const img = x.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 16;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  x.putImageData(img, 0, 0);
  x.strokeStyle = 'rgba(255,236,190,.10)';
  x.lineWidth = 5;
  x.strokeRect(64, 64, S - 128, S - 128);
  x.strokeStyle = 'rgba(255,236,190,.05)';
  x.lineWidth = 2;
  x.strokeRect(80, 80, S - 160, S - 160);
  const t = tex(c);
  t.anisotropy = 8;
  return t;
}

function woodTexture() {
  const [c, x] = canvas(1024, 64);
  x.fillStyle = '#5b351b';
  x.fillRect(0, 0, 1024, 64);
  for (let i = 0; i < 90; i++) {
    x.strokeStyle = Math.random() < 0.5 ? `rgba(28,12,4,${0.15 + Math.random() * 0.25})` : `rgba(140,92,52,${0.1 + Math.random() * 0.2})`;
    x.lineWidth = 0.6 + Math.random() * 2.2;
    const y0 = Math.random() * 64;
    const f = 40 + Math.random() * 80;
    x.beginPath();
    for (let px = 0; px <= 1024; px += 16) x.lineTo(px, y0 + Math.sin(px / f + i) * 2.5);
    x.stroke();
  }
  return tex(c);
}

const PIPS: number[][][] = [
  [],
  [[64, 64]],
  [[38, 38], [90, 90]],
  [[34, 34], [64, 64], [94, 94]],
  [[38, 38], [90, 38], [38, 90], [90, 90]],
  [[36, 36], [92, 36], [64, 64], [36, 92], [92, 92]],
  [[38, 32], [90, 32], [38, 64], [90, 64], [38, 96], [90, 96]],
];
/** BoxGeometry 六个面的顺序：+x -x +y -y +z -z */
const DIE_FACES = [2, 5, 1, 6, 3, 4];
const DIE_UP: Record<number, THREE.Quaternion> = {
  1: new THREE.Quaternion(),
  6: qa(X, Math.PI),
  2: qa(Z, Math.PI / 2),
  5: qa(Z, -Math.PI / 2),
  3: qa(X, -Math.PI / 2),
  4: qa(X, Math.PI / 2),
};

function dieTexture(v: number) {
  const [c, x] = canvas(128, 128);
  x.fillStyle = '#fbf7ee';
  x.fillRect(0, 0, 128, 128);
  x.fillStyle = v === 1 || v === 4 ? '#c62828' : '#1b1b1b';
  for (const [px, py] of PIPS[v]) {
    x.beginPath();
    x.arc(px, py, v === 1 ? 20 : 11, 0, Math.PI * 2);
    x.fill();
  }
  return tex(c);
}

function bounce(k: number) {
  if (k < 0.45) return 1 - (k / 0.45) ** 2;
  if (k < 0.75) {
    const u = (k - 0.45) / 0.3;
    return 0.9 * u * (1 - u);
  }
  if (k < 0.9) {
    const u = (k - 0.75) / 0.15;
    return 0.25 * u * (1 - u);
  }
  return 0;
}

export class Table3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly ready: Promise<void>;
  onPick: ((t: TileId) => void) | null = null;
  high: boolean;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 16 / 9, 1, 220);
  private composer: EffectComposer;
  private light: THREE.DirectionalLight;
  private fx = new Fx();
  private tiles: Tile[] = [];
  private faceMats: THREE.MeshStandardMaterial[] = [];
  private matBody: THREE.MeshStandardMaterial;
  private matJing: THREE.MeshStandardMaterial;
  private matSel: THREE.MeshStandardMaterial;
  private matBadge: THREE.MeshBasicMaterial[];
  private marker: THREE.Mesh;
  private consoleCtx!: CanvasRenderingContext2D;
  private consoleTex!: THREE.CanvasTexture;
  private consoleKey = '';
  private dice: THREE.Mesh[] = [];
  private anims: Anim[] = [];
  private pickIds = new Set<TileId>();
  private picking = false;
  private hover: TileId | null = null;
  private lastSync: { g: Game; o: SyncOpts } | null = null;
  private awake = 0;
  private last = 0;
  private camBase = new THREE.Vector3(0, 21, 19.6);
  private lookBase = new THREE.Vector3(0, 0, 2.9);
  private camOff = new THREE.Vector3();
  private lookOff = new THREE.Vector3();
  private shakeAmp = 0;
  private shakeT0 = 0;
  private ray = new THREE.Raycaster();

  constructor(host: HTMLElement) {
    this.high = localStorage.getItem(QUALITY_KEY) !== 'low';
    const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    host.appendChild(r.domElement);
    this.renderer = r;

    const sc = this.scene;
    sc.background = new THREE.Color('#06120e');
    sc.environment = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment(), 0.04).texture;
    sc.environmentIntensity = 0.3;
    sc.add(new THREE.HemisphereLight('#e9fff5', '#1a2a23', 0.3));
    const L = new THREE.DirectionalLight('#fff1d6', 1.15);
    L.position.set(-7, 20, 10);
    L.castShadow = this.high;
    L.shadow.mapSize.set(2048, 2048);
    Object.assign(L.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 2, far: 50 });
    L.shadow.bias = -0.0004;
    L.shadow.normalBias = 0.03;
    L.shadow.radius = 3;
    sc.add(L, L.target);
    this.light = L;
    this.buildTable();
    this.buildConsole();
    sc.add(this.fx.root);

    const geo = tileGeometry();
    this.matBody = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0 });
    this.matJing = this.matBody.clone();
    this.matJing.emissive = new THREE.Color('#ffae1a');
    this.matJing.emissiveIntensity = 0.8;
    this.matSel = this.matBody.clone();
    this.matSel.emissive = new THREE.Color('#fff0b8');
    this.matSel.emissiveIntensity = 0.22;
    this.matBadge = [badgeTexture('正', '#f4b400'), badgeTexture('副', '#e08a00')]
      .map(map => new THREE.MeshBasicMaterial({ map, transparent: true }));
    const faceGeo = new THREE.PlaneGeometry(0.86, 1.15);
    const badgeGeo = new THREE.PlaneGeometry(0.42, 0.42);
    for (let k = 0; k < KINDS; k++) {
      this.faceMats.push(new THREE.MeshStandardMaterial({
        transparent: true,
        visible: false,
        roughness: 0.35,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -4,
      }));
    }
    for (let id = 0; id < 136; id++) {
      const root = new THREE.Group();
      const body = new THREE.Mesh(geo, this.matBody);
      body.castShadow = true;
      body.receiveShadow = true;
      body.userData.id = id;
      const face = new THREE.Mesh(faceGeo, this.faceMats[kindOf(id)]);
      face.position.z = TD / 2 + 0.002;
      const badge = new THREE.Mesh(badgeGeo, this.matBadge[0]);
      badge.position.set(0.3, 0.47, TD / 2 + 0.006);
      badge.visible = false;
      root.add(body, face, badge);
      root.visible = false;
      sc.add(root);
      this.tiles.push({ id, root, body, badge, cur: pose(SPAWN.p, SPAWN.q, 1), tgt: null, tw: null });
    }
    this.ready = faceTextures(r.capabilities.getMaxAnisotropy()).then(ts => {
      ts.forEach((t, k) => {
        this.faceMats[k].map = t;
        this.faceMats[k].visible = true;
        this.faceMats[k].needsUpdate = true;
      });
      this.wake(200);
    });

    this.marker = new THREE.Mesh(
      new THREE.ConeGeometry(0.2, 0.42, 24),
      new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff8a4c').multiplyScalar(2.2) }),
    );
    this.marker.rotation.x = Math.PI;
    this.marker.visible = false;
    sc.add(this.marker);

    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(sc, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(512, 512), 0.42, 0.5, 1.0));
    this.composer.addPass(new OutputPass());

    this.resize();
    addEventListener('resize', () => this.resize());
    // 自己判断"按下又在原地抬起"，不依赖浏览器合成的 click
    let down: { x: number; y: number; t: number } | null = null;
    r.domElement.addEventListener('pointerdown', e => {
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
    });
    r.domElement.addEventListener('pointerup', e => {
      const d = down;
      down = null;
      if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 14 || performance.now() - d.t > 800) return;
      const id = this.pickAt(e);
      if (id !== null) this.onPick?.(id);
    });
    r.domElement.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      this.setHover(this.pickAt(e));
    });
    requestAnimationFrame(this.loop);
  }

  // ---------------- 场景 ----------------

  private buildTable() {
    const felt = new THREE.Mesh(new THREE.PlaneGeometry(25, 25), new THREE.MeshStandardMaterial({ map: feltTexture(), roughness: 0.95 }));
    felt.rotation.x = -Math.PI / 2;
    felt.receiveShadow = true;
    this.scene.add(felt);
    const wood = new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.38, metalness: 0.05 });
    for (let i = 0; i < 4; i++) {
      const rail = new THREE.Mesh(new RoundedBoxGeometry(27.8, 0.9, 1.4, 3, 0.3), wood);
      const a = (i * Math.PI) / 2;
      rail.position.set(Math.sin(a) * 13.2, 0.2, Math.cos(a) * 13.2);
      rail.rotation.y = a;
      rail.castShadow = true;
      rail.receiveShadow = true;
      this.scene.add(rail);
    }
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), new THREE.MeshStandardMaterial({ color: '#0a1611', roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1.6;
    this.scene.add(floor);
  }

  private buildConsole() {
    const box = new THREE.Mesh(
      new RoundedBoxGeometry(CONSOLE, CONSOLE_H * 2, CONSOLE, 4, 0.22),
      new THREE.MeshStandardMaterial({ color: '#0e1d18', roughness: 0.25, metalness: 0.4 }),
    );
    box.castShadow = true;
    box.receiveShadow = true;
    const [c, x] = canvas(512, 512);
    this.consoleCtx = x;
    this.consoleTex = tex(c);
    this.consoleTex.anisotropy = 8;
    const top = new THREE.Mesh(
      new THREE.PlaneGeometry(CONSOLE - 0.4, CONSOLE - 0.4),
      new THREE.MeshStandardMaterial({
        map: this.consoleTex,
        emissiveMap: this.consoleTex,
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: 1.15,
        transparent: true,
        depthWrite: false,
        roughness: 0.5,
      }),
    );
    top.rotation.x = -Math.PI / 2;
    top.position.y = CONSOLE_H + 0.004;
    this.scene.add(box, top);
  }

  private drawConsole(left: number, handNo: number, winds: string[], dealerPos: number, turnPos: number, jingShown: number) {
    const x = this.consoleCtx;
    const S = 512;
    const C = S / 2;
    x.clearRect(0, 0, S, S);
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.strokeStyle = 'rgba(140,255,210,.32)';
    x.lineWidth = 3;
    x.beginPath();
    x.roundRect(14, 14, S - 28, S - 28, 30);
    x.stroke();
    x.fillStyle = '#ffd66b';
    x.font = '800 108px system-ui,"Segoe UI",sans-serif';
    x.fillText(String(left), C, 150);
    x.fillStyle = '#8fd6b8';
    x.font = '600 27px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif';
    x.fillText(`余牌 · 第 ${handNo} 局`, C, 220);
    x.fillStyle = '#e9d9a6';
    x.font = '600 23px "Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif';
    if (jingShown >= 1) x.fillText('上精', C - 82, 392);
    if (jingShown >= 2) x.fillText('精', C + 82, 392);
    for (let p = 0; p < 4; p++) {
      x.save();
      x.translate(C, C);
      x.rotate([0, -Math.PI / 2, Math.PI, Math.PI / 2][p]);
      if (p === turnPos) {
        const g = x.createLinearGradient(-150, 0, 150, 0);
        g.addColorStop(0, 'rgba(255,200,80,0)');
        g.addColorStop(0.5, 'rgba(255,220,120,1)');
        g.addColorStop(1, 'rgba(255,200,80,0)');
        x.fillStyle = g;
        x.fillRect(-150, C - 28, 300, 10);
      }
      x.fillStyle = p === dealerPos ? '#ff6f5e' : p === turnPos ? '#fff1c1' : '#62a58c';
      x.font = 'bold 50px KaiTi,STKaiti,"Kaiti SC",serif';
      x.fillText(winds[p], 0, C - 66);
      x.restore();
    }
    this.consoleTex.needsUpdate = true;
  }

  // ---------------- 布局 ----------------

  private layout(g: Game, o: SyncOpts): Map<TileId, Target> {
    const m = new Map<TileId, Target>();
    const put = (pos: number, x: number, y: number, z: number, q: THREE.Quaternion, s = 1): Target => ({
      p: new THREE.Vector3(x, y, z).applyQuaternion(SEAT_Q[pos]),
      q: SEAT_Q[pos].clone().multiply(q),
      s,
    });
    const wildRank = (t: TileId) => (!o.hideJing && g.isWild(t) ? (kindOf(t) === g.jing[0] ? 0 : 1) : 2);
    for (let seat = 0; seat < 4; seat++) {
      const pos = (seat - o.human + 4) % 4;
      const pl = g.players[seat];
      const me = seat === o.human;
      const s = me ? ME : 1;
      const step = (TW + GAP) * s;
      const drawn = g.phase === 'turn' && g.turn === seat && g.lastDrawn !== null && pl.hand.includes(g.lastDrawn)
        ? g.lastDrawn : null;
      const hand = pl.hand.filter(t => t !== drawn).sort((a, b) => wildRank(a) - wildRank(b) || a - b);
      const flat = !me && !!o.reveal;
      const yStand = me ? (TH / 2) * s * Math.cos(TILT) + (TD / 2) * s * Math.sin(TILT) : TH / 2;
      const order = (seat - g.dealer + 4) % 4;
      let x = -(14 * step + 0.5) / 2;
      const place = (t: TileId, xx: number, i: number) => {
        let tg: Target;
        if (flat) {
          tg = put(pos, xx, TD / 2, HAND_Z, Q_FLAT);
        } else {
          const lift = me && t === o.selected ? 0.6 : me && this.picking && t === this.hover ? 0.17 : 0;
          tg = put(pos, xx, yStand + lift, HAND_Z, me ? Q_ME : Q_STAND, s);
          tg.hidden = !me;
          tg.pick = me;
        }
        if (o.deal) tg.delay = (i * 4 + order) * 0.014;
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
      for (const meld of pl.melds) {
        meld.tiles.forEach((t, i) => {
          const side = meld.claimed === t;
          const w = side ? TH : TW;
          const down = meld.type === 'angang' && (!open || i === 0 || i === 3);
          const z = HAND_Z + (me ? 0.35 : 0) + (side ? (TH - TW) / 2 : 0);
          const tg = put(pos, x + w / 2, TD / 2, z, down ? Q_DOWN : side ? Q_SIDE : Q_FLAT);
          tg.hidden = down;
          m.set(t, tg);
          x += w + 0.02;
        });
        x += 0.32;
      }
      pl.river.forEach((t, i) => {
        let row = Math.floor(i / 6);
        let col = i % 6;
        if (row > 3) {
          col = 6 + (i - 24);
          row = 3;
        }
        const tg = put(pos, (col - 2.5) * (TW + GAP), TD / 2, RIVER_Z + row * (TH + 0.03), Q_FLAT);
        tg.river = true;
        m.set(t, tg);
      });
    }
    const js = o.jingShown ?? 2;
    const jy = CONSOLE_H + (TD / 2) * 0.72;
    const jingTile = (t: TileId, x: number) => {
      const tg = put(0, x, jy, 0.62, Q_FLAT, 0.72);
      tg.spawn = pose(new THREE.Vector3(x, 4.2, 2.2), Q_DOWN, 1.25);
      tg.display = true;
      m.set(t, tg);
    };
    if (js >= 1) jingTile(g.upperTile, -0.82);
    if (js >= 2) jingTile(g.lowerTile, 0.82);
    return m;
  }

  sync(g: Game, o: SyncOpts) {
    this.lastSync = { g, o };
    const now = performance.now();
    if (o.deal) {
      for (const t of this.tiles) {
        t.tgt = null;
        t.tw = null;
        t.root.visible = false;
      }
      this.marker.visible = false;
    }
    const tg = this.layout(g, o);
    this.pickIds.clear();
    for (const t of this.tiles) {
      const to = tg.get(t.id);
      if (!to) {
        t.root.visible = false;
        t.tw = null;
        t.tgt = null;
        continue;
      }
      if (to.pick) this.pickIds.add(t.id);
      const wild = !o.hideJing && !to.hidden && !to.display && g.isWild(t.id);
      const sel = to.pick && t.id === o.selected;
      t.body.material = wild ? this.matJing : sel ? this.matSel : this.matBody;
      t.badge.visible = wild;
      if (wild) t.badge.material = this.matBadge[kindOf(t.id) === g.jing[0] ? 0 : 1];
      if (!t.tgt) {
        const sp = to.spawn ?? SPAWN;
        t.cur = pose(sp.p, sp.q, sp.s);
        this.apply(t);
        this.tween(t, to, now + (to.delay ?? 0) * 1000, true);
      } else if (!samePose(t.tgt, to)) {
        this.tween(t, to, now + (to.delay ?? 0) * 1000, false);
      }
      t.tgt = pose(to.p, to.q, to.s);
    }
    const ld = o.lastDiscard ?? null;
    const lt = ld !== null ? tg.get(ld) : undefined;
    this.marker.visible = !!lt?.river;
    if (lt?.river) this.marker.position.set(lt.p.x, TD + 0.75, lt.p.z);

    const human = o.human;
    const winds = [0, 1, 2, 3].map(p => WINDS[((human + p) % 4 - g.dealer + 4) % 4]);
    const turnPos = g.phase === 'turn' ? (g.turn - human + 4) % 4 : -1;
    const key = [g.wall.length, g.handNo, g.dealer, turnPos, human, o.jingShown ?? 2].join();
    if (key !== this.consoleKey) {
      this.consoleKey = key;
      this.drawConsole(g.wall.length, g.handNo, winds, (g.dealer - human + 4) % 4, turnPos, o.jingShown ?? 2);
    }
    this.wake(120);
  }

  private apply(t: Tile) {
    t.root.position.copy(t.cur.p);
    t.root.quaternion.copy(t.cur.q);
    t.root.scale.setScalar(t.cur.s);
  }

  private tween(t: Tile, to: Pose, t0: number, spawn: boolean) {
    const from = pose(t.cur.p, t.cur.q, t.cur.s);
    const d = from.p.distanceTo(to.p);
    const dur = spawn ? 460 : Math.min(500, 140 + d * 24);
    const arc = spawn ? 1.8 : d > 2.5 ? Math.min(2.6, 0.4 + d * 0.12) : 0;
    t.tw = { from, to: pose(to.p, to.q, to.s), t0, dur, arc, wait: spawn };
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
    busy = this.stepCamera(now) || busy;
    if (busy || now < this.awake) {
      if (this.high) this.composer.render(dt);
      else this.renderer.render(this.scene, this.camera);
    }
  };

  wake(ms = 100) {
    this.awake = Math.max(this.awake, performance.now() + ms);
  }

  private stepTiles(now: number) {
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
      const e = ease(k);
      t.cur.p.lerpVectors(tw.from.p, tw.to.p, e);
      t.cur.p.y += tw.arc * Math.sin(Math.PI * Math.min(1, k * 1.1));
      t.cur.q.slerpQuaternions(tw.from.q, tw.to.q, e);
      t.cur.s = tw.from.s + (tw.to.s - tw.from.s) * e;
      this.apply(t);
      if (k >= 1) t.tw = null;
    }
    return busy;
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
      const k = (now - this.shakeT0) / 560;
      if (k >= 1) {
        this.shakeAmp = 0;
      } else {
        const a = this.shakeAmp * (1 - k) ** 2;
        c.position.x += (Math.random() - 0.5) * a;
        c.position.y += (Math.random() - 0.5) * a;
        look.x += (Math.random() - 0.5) * a * 0.4;
        busy = true;
      }
    }
    c.lookAt(look);
    return busy;
  }

  private resize() {
    const w = innerWidth;
    const h = innerHeight;
    const pr = this.high ? Math.min(devicePixelRatio, 2) : 1;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    const aspect = w / h;
    const ref = 16 / 9;
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(20)) * ref);
    this.camera.fov = aspect < ref ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / aspect)) : 40;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.fx.setScale((h * pr) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))));
    this.wake(150);
  }

  setQuality(high: boolean) {
    this.high = high;
    localStorage.setItem(QUALITY_KEY, high ? 'high' : 'low');
    this.light.castShadow = high;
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
    const objs = this.tiles.filter(t => this.pickIds.has(t.id)).map(t => t.body);
    const hit = this.ray.intersectObjects(objs, false)[0];
    return hit ? (hit.object.userData.id as TileId) : null;
  }

  private setHover(id: TileId | null) {
    if (id === this.hover) return;
    this.hover = id;
    this.renderer.domElement.style.cursor = id !== null ? 'pointer' : '';
    if (this.lastSync) this.sync(this.lastSync.g, { ...this.lastSync.o, deal: false });
  }

  /** 牌在屏幕上的位置（CSS 像素），测试用 */
  screenPos(id: TileId) {
    const v = this.tilePos(id).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
  }

  tilePos(id: TileId) {
    const t = this.tiles[id];
    return (t.tgt ?? t.cur).p.clone();
  }

  // ---------------- 骰子和特效 ----------------

  rollDice(v: [number, number]): Promise<void> {
    this.hideDice();
    const geo = new RoundedBoxGeometry(0.62, 0.62, 0.62, 3, 0.09);
    const mats = DIE_FACES.map(f => new THREE.MeshStandardMaterial({ map: dieTexture(f), roughness: 0.3 }));
    const now = performance.now();
    return new Promise(res => {
      v.forEach((val, i) => {
        const m = new THREE.Mesh(geo, mats);
        m.castShadow = true;
        const p0 = new THREE.Vector3(i ? 1.4 : -1.2, 6, 6.5);
        const p1 = new THREE.Vector3(i ? 0.55 : -0.5, CONSOLE_H + 0.31, i ? -0.55 : -0.85);
        const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 6, Math.random() * 6, Math.random() * 6));
        const q1 = qa(Y, Math.random() * Math.PI * 2).multiply(DIE_UP[val]);
        const axis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
        m.position.copy(p0);
        m.quaternion.copy(q0);
        this.scene.add(m);
        this.dice.push(m);
        this.anims.push({
          t0: now + i * 90,
          dur: 1200,
          step: k => {
            const e = ease(k);
            const hz = ease(Math.min(1, k / 0.8));
            m.position.set(p0.x + (p1.x - p0.x) * hz, p1.y + (p0.y - p1.y) * bounce(k), p0.z + (p1.z - p0.z) * hz);
            m.quaternion.slerpQuaternions(q0, q1, e).premultiply(qa(axis, (1 - e) * Math.PI * 5));
          },
          done: i === 1 ? res : undefined,
        });
      });
    });
  }

  hideDice() {
    const now = performance.now();
    for (const m of this.dice) {
      this.anims.push({ t0: now, dur: 300, step: k => m.scale.setScalar(1 - ease(k)), done: () => this.scene.remove(m) });
    }
    this.dice = [];
  }

  shake(a = 0.7) {
    this.shakeAmp = a;
    this.shakeT0 = performance.now();
    this.wake(600);
  }

  /** 镜头推向某一家，停一会再回来 */
  focus(pos: number) {
    const center = new THREE.Vector3(0, 0, HAND_Z - 1.5).applyQuaternion(SEAT_Q[pos]);
    const toCam = center.clone().sub(this.camBase).multiplyScalar(0.26);
    const toLook = center.clone().sub(this.lookBase).multiplyScalar(0.42);
    this.anims.push({
      t0: performance.now(),
      dur: 2600,
      step: k => {
        const f = k < 0.22 ? ease(k / 0.22) : k < 0.72 ? 1 : 1 - ease((k - 0.72) / 0.28);
        this.camOff.copy(toCam).multiplyScalar(f);
        this.lookOff.copy(toLook).multiplyScalar(f);
      },
    });
  }

  fxFlip(tile: TileId, big: boolean) {
    const at = this.tilePos(tile);
    this.fx.ring(at, '#ffd36b', { size: big ? 4.5 : 3, dur: 800 });
    this.fx.burst(at, { n: big ? 140 : 70, color: '#ffd36b', speed: big ? 7 : 5, up: 0.3, life: 1.1, size: 0.24 });
    if (big) this.fx.beam(at, '#ffcf5a', { height: 6, radius: 0.9, dur: 1300 });
    this.wake(1500);
  }

  sparkleJing(g: Game, human: Seat) {
    g.players[human].hand.filter(t => g.isWild(t)).forEach((t, i) => {
      setTimeout(() => {
        const at = this.tilePos(t);
        at.y += 0.4;
        this.fx.burst(at, { n: 26, color: kindOf(t) === g.jing[0] ? '#ffd36b' : '#ffb347', speed: 3.2, up: 0.2, life: 0.9, size: 0.2, gravity: 2 });
        this.wake(1000);
      }, i * 90);
    });
  }

  fxBo(tile: TileId) {
    const at = this.tilePos(tile);
    this.fx.ring(at, '#ffcf5a', { size: 3.2, dur: 700 });
    this.fx.beam(at, '#ffcf5a', { height: 4.5, radius: 0.7, dur: 1000 });
    this.fx.burst(at, { n: 70, color: '#ffd36b', speed: 5.5, up: 0.4, life: 1, size: 0.22 });
    this.wake(1200);
  }

  fxMeld(tiles: TileId[], color: string) {
    const at = new THREE.Vector3();
    for (const t of tiles) at.add(this.tilePos(t));
    at.divideScalar(tiles.length);
    this.fx.ring(at, color, { size: 3.4, dur: 650 });
    this.fx.burst(at, { n: 60, color, speed: 5, up: 0.35, life: 0.9, size: 0.2 });
    this.shake(0.25);
    this.wake(1000);
  }

  fxHu(pos: number, tile: TileId) {
    const at = this.tilePos(tile);
    this.focus(pos);
    setTimeout(() => {
      this.fx.ring(at, '#ffcf5a', { size: 6.5, dur: 1000 });
      this.fx.ring(at, '#ff7a3c', { size: 4, dur: 800, delay: 140 });
      this.fx.beam(at, '#ffd36b', { height: 7, radius: 0.7, dur: 1400 });
      this.fx.burst(at, { n: 220, color: '#ffd36b', speed: 10, up: 0.15, life: 1.5, size: 0.3 });
      this.fx.burst(at, { n: 100, color: '#ff8a4c', speed: 7, up: 0.35, life: 1.2, size: 0.26 });
      this.shake(0.9);
    }, 260);
    this.wake(2800);
  }
}
