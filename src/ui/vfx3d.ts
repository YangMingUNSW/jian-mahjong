import * as THREE from 'three/webgpu';
import {
  abs, atan, dot, exp, float, floor, Fn, fract, mix, normalView, positionViewDirection, pow, sin, smoothstep, step,
  texture, uniform, uv, vec2, vec4,
} from 'three/tsl';
import {
  ApplyCollision, ApplyForce, BatchedRenderer, Bezier, ColorOverLife, ConstantColor, ConstantValue, Gradient,
  IntervalValue, ParticleSystem, PiecewiseBezier, RandomColor, RenderMode, RotationOverLife, SizeOverLife, SpeedOverLife,
  SphereEmitter, TurbulenceField, Vector3 as QV3, Vector4 as QV4,
} from 'three.quarks/webgpu';
import type { Behavior, EmitterShape } from 'three.quarks/webgpu';

// 特效：three.quarks 粒子（火花、余烬、灰尘、星光、浮尘、梅花、鞭炮纸屑、烟花、金雨）
// + 桌面冲击波 + 体积光柱 + 光点和光束 + 会照亮周围的闪光。粒子贴图都是这里用画布画的。

type Rgb = [number, number, number];

function hex(c: string): Rgb {
  const v = new THREE.Color(c);
  return [v.r, v.g, v.b];
}

function canvasTex(S: number, draw: (x: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = c.height = S;
  draw(c.getContext('2d')!);
  return new THREE.CanvasTexture(c);
}

/** 柔和的圆形光点 */
const glowTex = () => canvasTex(128, x => {
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.15, 'rgba(255,255,255,.8)');
  g.addColorStop(0.4, 'rgba(255,255,255,.25)');
  g.addColorStop(0.7, 'rgba(255,255,255,.06)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
});

/** 四角星光：亮核 + 十字光芒 */
const starTex = () => canvasTex(128, x => {
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 22);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  x.filter = 'blur(1.6px)';
  for (const [w, h] of [[120, 3], [3, 120]]) {
    const lg = w > h ? x.createLinearGradient(4, 0, 124, 0) : x.createLinearGradient(0, 4, 0, 124);
    lg.addColorStop(0, 'rgba(255,255,255,0)');
    lg.addColorStop(0.5, 'rgba(255,255,255,1)');
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = lg;
    x.fillRect(64 - w / 2, 64 - h / 2, w, h);
  }
});

/** 一团烟：很多淡淡的圆斑叠起来再模糊 */
const smokeTex = () => canvasTex(128, x => {
  let s = 17;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  x.filter = 'blur(4px)';
  for (let i = 0; i < 46; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.sqrt(rnd()) * 34;
    const px = 64 + Math.cos(a) * d;
    const py = 64 + Math.sin(a) * d;
    const r = 10 + rnd() * 22;
    const g = x.createRadialGradient(px, py, 0, px, py, r);
    g.addColorStop(0, `rgba(255,255,255,${0.1 + rnd() * 0.14})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
  }
});

/** 梅花：五个圆瓣，粉白渐变，花心深红带一圈花蕊 */
const blossomTex = () => {
  const t = canvasTex(128, x => {
    x.translate(64, 64);
    for (let i = 0; i < 5; i++) {
      x.save();
      x.rotate((i / 5) * Math.PI * 2);
      const g = x.createRadialGradient(0, -24, 2, 0, -28, 27);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.55, 'rgba(255,220,230,1)');
      g.addColorStop(1, 'rgba(236,140,170,1)');
      x.fillStyle = g;
      x.beginPath();
      x.arc(0, -29, 25, 0, Math.PI * 2);
      x.fill();
      x.restore();
    }
    const c = x.createRadialGradient(0, 0, 0, 0, 0, 18);
    c.addColorStop(0, 'rgba(190,40,70,1)');
    c.addColorStop(1, 'rgba(190,40,70,0)');
    x.fillStyle = c;
    x.beginPath();
    x.arc(0, 0, 18, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = 'rgba(255,214,110,1)';
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      x.beginPath();
      x.arc(Math.cos(a) * 11, Math.sin(a) * 11, 2.4, 0, Math.PI * 2);
      x.fill();
    }
  });
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
};

/** 鞭炮纸屑：一小条纸，中间亮两边暗，像卷着的 */
const paperTex = () => canvasTex(64, x => {
  const g = x.createLinearGradient(20, 0, 44, 0);
  g.addColorStop(0, 'rgba(200,200,200,1)');
  g.addColorStop(0.5, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(170,170,170,1)');
  x.fillStyle = g;
  x.fillRect(20, 6, 24, 52);
});

// TSL 节点的类型声明分得太细，节点运算的帮手函数用宽松类型
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

const hash = (p: N): N => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
/** 值噪声 */
function noise(p: N): N {
  const i: N = floor(p);
  const f: N = fract(p);
  const u: N = f.mul(f).mul(f.mul(-2).add(3));
  return mix(
    mix(hash(i), hash(i.add(vec2(1, 0))), u.x),
    mix(hash(i.add(vec2(0, 1))), hash(i.add(vec2(1, 1))), u.x),
    u.y,
  );
}

const num = (v = 0) => uniform(v);
const rgb = () => uniform(new THREE.Color());
type Num = ReturnType<typeof num>;
type Rgb3 = ReturnType<typeof rgb>;
interface ShockU { r: Num; w: Num; a: Num; color: Rgb3; seed: Num }
interface PillarU { t: Num; a: Num; color: Rgb3 }
interface OrbU { a: Num; color: Rgb3 }
interface BeamU { t: Num; a: Num; color: Rgb3 }

/** 桌面上向外扩的冲击波：前沿亮、后面拖一层淡光，边缘被噪声打碎 */
function shockMaterial() {
  const u: ShockU = { r: num(), w: num(0.05), a: num(), color: rgb(), seed: num() };
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  m.colorNode = Fn((): N => {
    const p: N = uv().mul(2).sub(1);
    const r = p.length();
    const ang = atan(p.y, p.x).div(6.2831853).add(0.5);
    const n = noise(vec2(ang.mul(24), u.seed)).mul(0.6).add(noise(vec2(ang.mul(61), u.seed.mul(1.7))).mul(0.4));
    const d = r.sub(u.r);
    const front = exp(d.mul(d).negate().div(u.w.mul(u.w)));
    const trail = float(1).sub(smoothstep(0, 0.32, d.negate())).mul(step(d, 0)).mul(0.3);
    const a: N = front.mul(n.mul(0.75).add(0.45)).add(trail.mul(n.mul(0.5).add(0.5)))
      .mul(u.a).mul(float(1).sub(smoothstep(0.92, 1, r)));
    return vec4(u.color.mul(a) as N, a);
  })();
  return { m, u };
}

/** 体积光柱：正对镜头的中间亮、轮廓淡，往上渐隐，光里有往上流的丝 */
function pillarMaterial() {
  const u: PillarU = { t: num(), a: num(), color: rgb() };
  const m = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  m.colorNode = Fn((): N => {
    const facing = abs(dot(normalView, positionViewDirection));
    const core = pow(facing, 2.2);
    const h = uv().y;
    const fade = smoothstep(0, 0.06, h).mul(float(1).sub(smoothstep(0.25, 1, h)));
    const n = noise(vec2(uv().x.mul(14), h.mul(4).sub(u.t.mul(1.6)))).mul(0.6)
      .add(noise(vec2(uv().x.mul(33), h.mul(9).sub(u.t.mul(2.7)))).mul(0.4));
    const a: N = core.mul(fade).mul(n.mul(0.85).add(0.35)).mul(u.a);
    return vec4(u.color.mul(a) as N, a);
  })();
  return { m, u };
}

/** 正对镜头的一个光点，贴图决定是圆光还是星芒 */
function orbMaterial(map: THREE.Texture) {
  const u: OrbU = { a: num(), color: rgb() };
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  m.colorNode = Fn((): N => {
    const a: N = texture(map, uv()).a.mul(u.a);
    return vec4(u.color.mul(a) as N, a);
  })();
  return { m, u };
}

/** 一道细光：正对镜头的中间亮、两边暗，光里有往前流的丝 */
function beamMaterial() {
  const u: BeamU = { t: num(), a: num(), color: rgb() };
  const m = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
  m.colorNode = Fn((): N => {
    const core = pow(abs(dot(normalView, positionViewDirection)), 2.5);
    const n = noise(vec2(uv().y.mul(16).sub(u.t.mul(5)), uv().x.mul(4))).mul(0.5).add(0.75);
    const a: N = core.mul(n).mul(u.a);
    return vec4(u.color.mul(a) as N, a);
  })();
  return { m, u };
}

interface Anim { t0: number; dur: number; step: (k: number, now: number) => void; done?: () => void }
interface Slot<U> { mesh: THREE.Mesh; u: U; busy: boolean }

/** 光点怎么动：path 给位置，size 给大小，alpha 给亮度，参数都是 0..1 的进度 */
export interface OrbPath {
  path: (k: number) => THREE.Vector3;
  size: (k: number) => number;
  alpha: (k: number) => number;
}

/** 一组可以反复触发的粒子系统，轮流用 */
class Pool {
  private i = 0;
  constructor(readonly list: ParticleSystem[]) {}
  next() {
    const ps = this.list[this.i];
    this.i = (this.i + 1) % this.list.length;
    return ps;
  }
}

const curve = (a: number, b: number, c: number, d: number) => new PiecewiseBezier([[new Bezier(a, b, c, d), 0]]);

/** 碰到桌面就弹起来（桌面在 y = 0） */
const tableHit = new ApplyCollision({
  resolve(pos, normal) {
    if (pos.y > 0.03) return false;
    pos.y = 0.03;
    normal.set(0, 1, 0);
    return true;
  },
}, 0.32);

/** 落到桌面上就停住（花瓣、纸屑） */
const tableRest = new ApplyCollision({
  resolve(pos, normal) {
    if (pos.y > 0.05) return false;
    pos.y = 0.05;
    normal.set(0, 1, 0);
    return true;
  },
}, 0.05);

/** 透明度：一开始淡入，b 以后淡出 */
const fadeInOut = (a: number, b: number) => new ColorOverLife(new Gradient(
  [[new QV3(1, 1, 1), 0], [new QV3(1, 1, 1), 1]], [[0, 0], [1, a], [1, b], [0, 1]]));

const Y_UP = new THREE.Vector3(0, 1, 0);

export class Vfx {
  readonly root = new THREE.Group();
  /** 闪光用的点光源：一直在场景里（亮度 0），所以不会触发着色器重编译 */
  readonly lights: THREE.PointLight[] = [];
  private batch = new BatchedRenderer();
  private anims: Anim[] = [];
  private sparkPool: Pool;
  private emberPool: Pool;
  private dustPool: Pool;
  private glintPool: Pool;
  private petalPool: Pool;
  private paperPool: Pool;
  private fireworkPool: Pool;
  private rain: ParticleSystem;
  private motes: ParticleSystem;
  private stars: Slot<OrbU>[] = [];
  private glows: Slot<OrbU>[] = [];
  private beams: Slot<BeamU>[] = [];
  /** 光点要正对镜头 */
  camera: THREE.Camera | null = null;
  private shocks: { mesh: THREE.Mesh; u: ShockU }[] = [];
  private pillars: { mesh: THREE.Mesh; u: PillarU }[] = [];
  private nextLight = 0;
  /** 每个粒子系统发射球原来的半径 */
  private radius = new Map<ParticleSystem, number>();
  private live = 0;

  constructor(scene: THREE.Scene) {
    this.root.add(this.batch);
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight('#ffd08a', 0, 16, 2);
      scene.add(l);
      this.lights.push(l);
    }
    const glow = glowTex();
    const star = starTex();
    const smoke = smokeTex();
    const additive = (map: THREE.Texture) =>
      new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });

    // 火花：拉长成光痕，受重力往下掉，碰到桌面会弹
    this.sparkPool = new Pool(Array.from({ length: 12 }, () => this.system({
      shape: new SphereEmitter({ radius: 0.12, thickness: 1 }),
      life: [0.55, 1.5],
      speed: [3, 10],
      size: [0.12, 0.26],
      material: additive(glow),
      mode: RenderMode.StretchedBillBoard,
      speedFactor: 0.075,
      behaviors: [
        new ApplyForce(new QV3(0, -1, 0), new ConstantValue(15)),
        tableHit,
        new ColorOverLife(new Gradient(
          [[new QV3(1, 1, 1), 0], [new QV3(1, 0.75, 0.45), 0.35], [new QV3(1, 0.4, 0.15), 1]],
          [[1, 0], [1, 0.55], [0, 1]],
        )),
        new SizeOverLife(curve(1, 0.95, 0.7, 0.2)),
      ],
    })));
    // 余烬：慢慢往上飘，被气流吹得打转，忽明忽暗
    this.emberPool = new Pool(Array.from({ length: 5 }, () => this.system({
      shape: new SphereEmitter({ radius: 0.8, thickness: 1 }),
      life: [1.6, 3.2],
      speed: [0.3, 1.6],
      size: [0.12, 0.24],
      material: additive(glow),
      mode: RenderMode.BillBoard,
      behaviors: [
        new ApplyForce(new QV3(0, 1, 0), new ConstantValue(1.4)),
        new TurbulenceField(new QV3(2.5, 2.5, 2.5), 2, new QV3(2.2, 1.2, 2.2), new QV3(0.4, 0.4, 0.4)),
        new ColorOverLife(new Gradient(
          [[new QV3(1, 0.9, 0.7), 0], [new QV3(1, 0.6, 0.3), 0.6], [new QV3(1, 0.35, 0.12), 1]],
          [[0, 0], [1, 0.12], [0.8, 0.6], [0, 1]],
        )),
        new SizeOverLife(curve(0.6, 1, 0.9, 0.3)),
      ],
    })));
    // 灰尘：牌拍在桌上扬起的一小团，平铺在桌面上，慢慢散开
    this.dustPool = new Pool(Array.from({ length: 6 }, () => this.system({
      shape: new SphereEmitter({ radius: 0.25, thickness: 1 }),
      life: [0.7, 1.3],
      speed: [0.3, 1.1],
      size: [0.5, 0.9],
      rotation: [0, Math.PI * 2],
      material: new THREE.MeshBasicMaterial({ map: smoke, transparent: true, depthWrite: false }),
      mode: RenderMode.HorizontalBillBoard,
      behaviors: [
        new SizeOverLife(curve(0.5, 1.1, 1.5, 1.8)),
        new RotationOverLife(new IntervalValue(-0.6, 0.6)),
        new ColorOverLife(new Gradient([[new QV3(1, 1, 1), 0], [new QV3(1, 1, 1), 1]], [[0, 0], [1, 0.15], [0, 1]])),
      ],
    })));
    // 星光：一闪一闪
    this.glintPool = new Pool(Array.from({ length: 8 }, () => this.system({
      shape: new SphereEmitter({ radius: 1, thickness: 1 }),
      life: [0.45, 0.9],
      speed: [0, 0.3],
      size: [0.5, 1.0],
      rotation: [0, Math.PI / 4],
      material: additive(star),
      mode: RenderMode.BillBoard,
      behaviors: [new SizeOverLife(curve(0, 1.2, 1, 0))],
    })));
    // 梅花：炸开以后慢慢飘落，落到桌上停住
    const opaque = (map: THREE.Texture) => new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false });
    const blossom = blossomTex();
    this.petalPool = new Pool(Array.from({ length: 2 }, () => this.system({
      shape: new SphereEmitter({ radius: 0.4, thickness: 1 }),
      life: [2.6, 4],
      speed: [2.5, 7.5],
      size: [0.5, 0.85],
      rotation: [0, Math.PI * 2],
      material: opaque(blossom),
      mode: RenderMode.BillBoard,
      behaviors: [
        new ApplyForce(new QV3(0, -1, 0), new ConstantValue(3)),
        new SpeedOverLife(curve(1, 0.45, 0.28, 0.22)),
        new TurbulenceField(new QV3(3, 3, 3), 2, new QV3(1.6, 0.6, 1.6), new QV3(0.3, 0.3, 0.3)),
        new RotationOverLife(new IntervalValue(-2.5, 2.5)),
        tableRest,
        fadeInOut(0.04, 0.8),
      ],
    })));
    // 鞭炮纸屑：翻着跟头往下飘
    const paper = paperTex();
    this.paperPool = new Pool(Array.from({ length: 4 }, () => this.system({
      shape: new SphereEmitter({ radius: 1, thickness: 1 }),
      life: [2.8, 4.4],
      speed: [4, 10],
      size: [0.26, 0.46],
      rotation: [0, Math.PI * 2],
      material: opaque(paper),
      mode: RenderMode.BillBoard,
      behaviors: [
        new ApplyForce(new QV3(0, -1, 0), new ConstantValue(5)),
        new SpeedOverLife(curve(1, 0.42, 0.26, 0.22)),
        new TurbulenceField(new QV3(2, 2, 2), 3, new QV3(2.4, 0.8, 2.4), new QV3(0.5, 0.5, 0.5)),
        new RotationOverLife(new IntervalValue(-8, 8)),
        tableRest,
        fadeInOut(0.03, 0.85),
      ],
    })));
    // 烟花：半空里炸开，越飞越慢，慢慢往下坠
    this.fireworkPool = new Pool(Array.from({ length: 6 }, () => this.system({
      shape: new SphereEmitter({ radius: 0.15, thickness: 1 }),
      life: [1.1, 1.9],
      speed: [7, 12],
      size: [0.13, 0.24],
      material: additive(glow),
      mode: RenderMode.StretchedBillBoard,
      speedFactor: 0.05,
      behaviors: [
        new ApplyForce(new QV3(0, -1, 0), new ConstantValue(4)),
        new SpeedOverLife(curve(1, 0.3, 0.16, 0.1)),
        new ColorOverLife(new Gradient(
          [[new QV3(1, 1, 1), 0], [new QV3(1, 1, 1), 0.2], [new QV3(0.7, 0.55, 0.45), 1]],
          [[1, 0], [1, 0.55], [0, 1]],
        )),
        new SizeOverLife(curve(1, 1, 0.8, 0.25)),
      ],
    })));
    // 金雨：从上面一直洒下来，落到桌上弹一下
    this.rain = this.system({
      shape: new SphereEmitter({ radius: 4, thickness: 1 }),
      life: [1.3, 2],
      speed: [0, 0.5],
      size: [0.1, 0.17],
      material: additive(glow),
      mode: RenderMode.StretchedBillBoard,
      speedFactor: 0.045,
      duration: 2.2,
      rate: 150,
      behaviors: [
        new ApplyForce(new QV3(0, -1, 0), new ConstantValue(16)),
        tableHit,
        new ColorOverLife(new Gradient([[new QV3(1, 1, 1), 0], [new QV3(1, 0.8, 0.5), 1]], [[0, 0], [1, 0.1], [1, 0.75], [0, 1]])),
      ],
    });
    // 浮尘：一直在灯光里慢慢飘
    this.motes = this.system({
      shape: new SphereEmitter({ radius: 17, thickness: 1 }),
      life: [7, 12],
      speed: [0.02, 0.12],
      size: [0.035, 0.075],
      material: additive(glow),
      mode: RenderMode.BillBoard,
      looping: true,
      rate: 26,
      color: [0.75, 0.62, 0.45],
      behaviors: [
        new TurbulenceField(new QV3(6, 6, 6), 2, new QV3(0.25, 0.12, 0.25), new QV3(0.08, 0.08, 0.08)),
        new ColorOverLife(new Gradient([[new QV3(1, 1, 1), 0], [new QV3(1, 1, 1), 1]], [[0, 0], [1, 0.2], [1, 0.8], [0, 1]])),
      ],
    });
    this.motes.emitter.position.set(0, 9, 1);
    this.motes.emitter.scale.set(1, 0.45, 1);

    for (let i = 0; i < 4; i++) {
      const { m, u } = shockMaterial();
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 8;
      this.root.add(mesh);
      this.shocks.push({ mesh, u });
    }
    const plane = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 38; i++) {
      const isStar = i < 8;
      const { m, u } = orbMaterial(isStar ? star : glow);
      const mesh = new THREE.Mesh(plane, m);
      mesh.visible = false;
      mesh.renderOrder = 10;
      this.root.add(mesh);
      (isStar ? this.stars : this.glows).push({ mesh, u, busy: false });
    }
    const tube = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    tube.translate(0, 0.5, 0);
    for (let i = 0; i < 16; i++) {
      const { m, u } = beamMaterial();
      const mesh = new THREE.Mesh(tube, m);
      mesh.visible = false;
      mesh.renderOrder = 10;
      this.root.add(mesh);
      this.beams.push({ mesh, u, busy: false });
    }
    for (let i = 0; i < 3; i++) {
      const { m, u } = pillarMaterial();
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 40, 1, true), m);
      mesh.geometry.translate(0, 0.5, 0);
      mesh.visible = false;
      mesh.renderOrder = 9;
      this.root.add(mesh);
      this.pillars.push({ mesh, u });
    }
  }

  private system(o: {
    shape: EmitterShape;
    life: [number, number];
    speed: [number, number];
    size: [number, number];
    rotation?: [number, number];
    material: THREE.Material;
    mode: RenderMode;
    speedFactor?: number;
    behaviors: Behavior[];
    looping?: boolean;
    rate?: number;
    duration?: number;
    color?: Rgb;
  }) {
    const [r, g, b] = o.color ?? [1, 1, 1];
    const ps = new ParticleSystem({
      duration: o.duration ?? (o.looping ? 10 : 0.2),
      looping: !!o.looping,
      autoDestroy: false,
      worldSpace: true,
      shape: o.shape,
      startLife: new IntervalValue(...o.life),
      startSpeed: new IntervalValue(...o.speed),
      startSize: new IntervalValue(...o.size),
      startRotation: o.rotation ? new IntervalValue(...o.rotation) : new ConstantValue(0),
      startColor: new ConstantColor(new QV4(r, g, b, 1)),
      emissionOverTime: new ConstantValue(o.rate ?? 0),
      emissionBursts: o.looping || o.rate ? [] : [{ time: 0, count: new ConstantValue(0), cycle: 1, interval: 0.01, probability: 1 }],
      material: o.material,
      renderMode: o.mode,
      speedFactor: o.speedFactor ?? 0,
      behaviors: o.behaviors,
    });
    if (!o.looping) ps.pause();
    this.root.add(ps.emitter);
    this.batch.addSystem(ps);
    return ps;
  }

  /** spread 把发射的球放大几倍（只放大范围；缩放发射器会把粒子本身也放大） */
  private fire(ps: ParticleSystem, at: THREE.Vector3, n: number, rgb: Rgb, k = 1, speed?: [number, number], spread = 1) {
    ps.emitter.position.copy(at);
    const sh = ps.emitterShape as SphereEmitter;
    if (!this.radius.has(ps)) this.radius.set(ps, sh.radius);
    sh.radius = this.radius.get(ps)! * spread;
    ps.emitter.updateMatrixWorld(true);
    ps.emissionBursts[0].count = new ConstantValue(n);
    ps.startColor = new ConstantColor(new QV4(rgb[0] * k, rgb[1] * k, rgb[2] * k, 1));
    if (speed) ps.startSpeed = new IntervalValue(...speed);
    ps.restart();
    ps.play();
    this.live = Math.max(this.live, performance.now() + 3500);
  }

  private add(dur: number, delay: number, step: (k: number, now: number) => void, done?: () => void) {
    this.anims.push({ t0: performance.now() + delay, dur, step, done });
  }

  /** 会照亮周围的闪光：瞬间亮起，然后指数衰减 */
  flash(at: THREE.Vector3, color: string, peak: number, dur = 900, delay = 0) {
    const l = this.lights[this.nextLight];
    this.nextLight = (this.nextLight + 1) % this.lights.length;
    l.color.set(color);
    l.position.copy(at).setY(at.y + 1.2);
    this.add(dur, delay, k => {
      l.intensity = peak * Math.min(1, k * 12) * Math.exp(-k * 4.2);
    }, () => {
      l.intensity = 0;
    });
  }

  /** 火花 */
  sparks(at: THREE.Vector3, color: string, n: number, speed: [number, number] = [3, 10], k = 3.2) {
    this.fire(this.sparkPool.next(), at, n, hex(color), k, speed);
  }

  /** 余烬 */
  embers(at: THREE.Vector3, color: string, n: number, k = 2.4, spread = 1) {
    this.fire(this.emberPool.next(), at, n, hex(color), k, undefined, spread);
  }

  /** 牌拍在桌上扬起的灰 */
  dust(at: THREE.Vector3, n = 5, color = '#cfc2a8', k = 0.16) {
    this.fire(this.dustPool.next(), at.clone().setY(0.06), n, hex(color), k);
  }

  /** 星光 */
  glints(at: THREE.Vector3, n: number, color = '#fff0c8', k = 2.6, spread = 1) {
    this.fire(this.glintPool.next(), at, n, hex(color), k, undefined, spread);
  }

  /** 桌面冲击波 */
  shock(at: THREE.Vector3, color: string, size: number, dur = 750, delay = 0) {
    const { mesh: m, u } = this.shocks.find(s => !s.mesh.visible) ?? this.shocks[0];
    u.color.value.set(color).multiplyScalar(2.2);
    u.seed.value = Math.random() * 100;
    m.position.set(at.x, 0.04, at.z);
    m.scale.setScalar(size);
    m.visible = true;
    u.a.value = 0;
    this.add(dur, delay, k => {
      const e = 1 - Math.pow(1 - k, 3);
      u.r.value = 0.08 + e * 0.84;
      u.w.value = 0.03 + 0.05 * k;
      u.a.value = Math.min(1, k * 10) * (1 - k);
    }, () => {
      m.visible = false;
    });
  }

  /** 体积光柱 */
  pillar(at: THREE.Vector3, color: string, height: number, radius: number, dur = 1300, delay = 0) {
    const { mesh: m, u } = this.pillars.find(s => !s.mesh.visible) ?? this.pillars[0];
    u.color.value.set(color).multiplyScalar(1.6);
    m.position.set(at.x, 0, at.z);
    m.visible = true;
    u.a.value = 0;
    this.add(dur, delay, (k, now) => {
      u.t.value = now / 1000;
      const grow = 1 - Math.pow(1 - Math.min(1, k * 3), 3);
      m.scale.set(radius * (0.6 + 0.4 * grow), height * grow, radius * (0.6 + 0.4 * grow));
      u.a.value = Math.min(1, k * 6) * Math.pow(1 - k, 1.4);
    }, () => {
      m.visible = false;
    });
  }

  /** 梅花瓣炸开 */
  petals(at: THREE.Vector3, n: number, spread = 1) {
    this.fire(this.petalPool.next(), at, n, [1, 1, 1], 1.15, undefined, spread);
  }

  /** 鞭炮纸屑：红的多、金的少 */
  confetti(at: THREE.Vector3, n: number, spread = 1) {
    const red = this.paperPool.next();
    this.fire(red, at, Math.ceil(n * 0.75), [1, 1, 1], 1, undefined, spread);
    red.startColor = new RandomColor(new QV4(0.75, 0.03, 0.03, 1), new QV4(1, 0.22, 0.1, 1));
    const gold = this.paperPool.next();
    this.fire(gold, at, Math.ceil(n * 0.25), [1, 1, 1], 1, undefined, spread);
    gold.startColor = new RandomColor(new QV4(1, 0.62, 0.12, 1), new QV4(1.2, 0.9, 0.35, 1));
  }

  /** 一朵烟花：半空里炸开，带一下照亮四周的闪光，过一会儿噼啪闪几下 */
  firework(at: THREE.Vector3, color: string, n = 160, delay = 0) {
    setTimeout(() => {
      this.fire(this.fireworkPool.next(), at, n, hex(color), 3.4);
      this.flash(at, color, 80, 1200);
      this.fire(this.glintPool.next(), at, 6, hex('#fff6dc'), 2.4);
      setTimeout(() => this.fire(this.glintPool.next(), at, 12, hex(color), 2.2, undefined, 6), 620);
    }, delay);
    this.live = Math.max(this.live, performance.now() + delay + 3800);
  }

  /** 金雨：从上面往一处洒下来 */
  goldRain(at: THREE.Vector3, dur = 2200, delay = 0) {
    setTimeout(() => {
      const ps = this.rain;
      ps.emitter.position.set(at.x, at.y + 18, at.z);
      ps.emitter.updateMatrixWorld(true);
      ps.duration = dur / 1000;
      ps.startColor = new ConstantColor(new QV4(3.2, 2.5, 1.3, 1));
      ps.restart();
      ps.play();
    }, delay);
    this.live = Math.max(this.live, performance.now() + delay + dur + 2500);
  }

  /** 一个会动的光点（星芒或圆光），按 p 给的路线、大小、亮度走 dur 毫秒 */
  orb(star: boolean, color: string, p: OrbPath, dur: number, delay = 0, k = 2.5) {
    const s = (star ? this.stars : this.glows).find(x => !x.busy);
    if (!s) return;
    s.busy = true;
    s.mesh.visible = false;
    s.u.color.value.set(color).multiplyScalar(k);
    this.add(dur, delay, kk => {
      s.mesh.visible = true;
      s.mesh.position.copy(p.path(kk));
      s.mesh.scale.setScalar(p.size(kk));
      s.u.a.value = p.alpha(kk);
    }, () => {
      s.mesh.visible = false;
      s.busy = false;
    });
  }

  /** 一道光从 a 射到 b：grow 毫秒长出来，停 hold，再用 fade 毫秒淡掉 */
  beam(a: THREE.Vector3, b: THREE.Vector3, color: string, r: number,
    o: { grow?: number; hold?: number; fade?: number; delay?: number; flicker?: boolean; k?: number } = {}) {
    const s = this.beams.find(x => !x.busy);
    if (!s) return;
    s.busy = true;
    s.mesh.visible = false;
    const dir = b.clone().sub(a);
    const len = dir.length();
    s.mesh.position.copy(a);
    s.mesh.quaternion.setFromUnitVectors(Y_UP, dir.normalize());
    s.u.color.value.set(color).multiplyScalar(o.k ?? 3);
    const grow = o.grow ?? 200;
    const hold = o.hold ?? 300;
    const fade = o.fade ?? 400;
    const total = grow + hold + fade;
    this.add(total, o.delay ?? 0, (k, now) => {
      const t = k * total;
      s.mesh.visible = true;
      s.u.t.value = now / 1000;
      s.mesh.scale.set(r, Math.max(0.001, len * Math.min(1, t / grow)), r);
      let a = t < grow + hold ? 1 : 1 - (t - grow - hold) / fade;
      if (o.flicker) a *= 0.5 + 0.5 * Math.random();
      s.u.a.value = a;
    }, () => {
      s.mesh.visible = false;
      s.busy = false;
    });
  }

  /** 闪电：从 a 劈到 b，中间拱起来再折几下 */
  bolt(a: THREE.Vector3, b: THREE.Vector3, color: string, delay = 0) {
    const n = 6;
    const d = b.clone().sub(a);
    const side = new THREE.Vector3(-d.z, 0, d.x).normalize();
    const pts = [a.clone()];
    for (let i = 1; i < n; i++) {
      const p = a.clone().addScaledVector(d, i / n);
      p.addScaledVector(side, (Math.random() - 0.5) * d.length() * 0.12);
      p.y += 0.6 + Math.sin((i / n) * Math.PI) * 2.4 + Math.random() * 0.5;
      pts.push(p);
    }
    pts.push(b.clone());
    for (let i = 0; i < n; i++) {
      this.beam(pts[i], pts[i + 1], color, 0.07, { grow: 30, hold: 200, fade: 260, delay: delay + i * 22, flicker: true, k: 4 });
    }
  }

  /** 浮尘只在高画质里开 */
  setAmbient(on: boolean) {
    if (on) this.motes.play();
    else this.motes.pause();
    this.motes.emitter.visible = on;
  }

  /** 预热：每种粒子都放一点，好让着色器先编译 */
  warm() {
    const at = new THREE.Vector3(0, -50, 0);
    this.sparks(at, '#ffffff', 2);
    this.embers(at, '#ffffff', 2);
    this.dust(at, 1);
    this.glints(at, 1);
    this.petals(at, 1);
    this.confetti(at, 2);
    this.fire(this.fireworkPool.next(), at, 1, [1, 1, 1]);
    for (const s of this.warmMeshes()) s.mesh.visible = true;
  }

  warmDone() {
    for (const s of this.warmMeshes()) s.mesh.visible = false;
  }

  private warmMeshes() {
    return [...this.shocks, ...this.pillars, ...this.stars, ...this.glows, ...this.beams];
  }

  update(dt: number, now: number): boolean {
    this.batch.update(dt);
    if (this.camera) {
      for (const s of [...this.stars, ...this.glows]) if (s.mesh.visible) s.mesh.quaternion.copy(this.camera.quaternion);
    }
    this.anims = this.anims.filter(a => {
      if (now < a.t0) return true;
      const k = Math.min(1, (now - a.t0) / a.dur);
      a.step(k, now);
      if (k >= 1) {
        a.done?.();
        return false;
      }
      return true;
    });
    return this.anims.length > 0 || now < this.live;
  }
}
