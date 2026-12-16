import * as THREE from 'three';
import {
  ApplyCollision, ApplyForce, BatchedRenderer, Bezier, ColorOverLife, ConstantColor, ConstantValue, Gradient,
  IntervalValue, ParticleSystem, PiecewiseBezier, RenderMode, RotationOverLife, SizeOverLife, SphereEmitter,
  TurbulenceField, Vector3 as QV3, Vector4 as QV4,
} from 'three.quarks';
import type { Behavior, EmitterShape } from 'three.quarks';

// 特效：three.quarks 粒子（火花、余烬、灰尘、星光、浮尘）+ 桌面冲击波 + 体积光柱 + 会照亮周围的闪光。
// 粒子贴图都是这里用画布画的。所有东西放在 root 下，后期算环境光遮蔽时整个藏起来。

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

const NOISE_GLSL = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
`;

/** 桌面上向外扩的冲击波：前沿亮、后面拖一层淡光，边缘被噪声打碎 */
function shockMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uR: { value: 0 }, uW: { value: 0.05 }, uA: { value: 0 }, uColor: { value: new THREE.Color() }, uSeed: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uR, uW, uA, uSeed;
      uniform vec3 uColor;
      varying vec2 vUv;
      ${NOISE_GLSL}
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float ang = atan(p.y, p.x) / 6.2831853 + 0.5;
        float n = noise(vec2(ang * 24.0, uSeed)) * 0.6 + noise(vec2(ang * 61.0, uSeed * 1.7)) * 0.4;
        float d = r - uR;
        float front = exp(-d * d / (uW * uW));
        float trail = (1.0 - smoothstep(0.0, 0.32, -d)) * step(d, 0.0) * 0.3;
        float a = (front * (0.45 + 0.75 * n) + trail * (0.5 + 0.5 * n)) * uA * (1.0 - smoothstep(0.92, 1.0, r));
        gl_FragColor = vec4(uColor * a, a);
      }`,
  });
}

/** 体积光柱：正对镜头的中间亮、轮廓淡，往上渐隐，光里有往上流的丝 */
function pillarMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uT: { value: 0 }, uA: { value: 0 }, uColor: { value: new THREE.Color() } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uT, uA;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      ${NOISE_GLSL}
      void main() {
        float facing = abs(dot(normalize(vN), normalize(vV)));
        float core = pow(facing, 2.2);
        float h = vUv.y;
        float fade = smoothstep(0.0, 0.06, h) * (1.0 - smoothstep(0.25, 1.0, h));
        float n = noise(vec2(vUv.x * 14.0, h * 4.0 - uT * 1.6)) * 0.6 + noise(vec2(vUv.x * 33.0, h * 9.0 - uT * 2.7)) * 0.4;
        float a = core * fade * (0.35 + 0.85 * n) * uA;
        gl_FragColor = vec4(uColor * a, a);
      }`,
  });
}

interface Anim { t0: number; dur: number; step: (k: number, now: number) => void; done?: () => void }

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
  private motes: ParticleSystem;
  private shocks: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>[] = [];
  private pillars: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>[] = [];
  private nextLight = 0;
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
    this.sparkPool = new Pool(Array.from({ length: 4 }, () => this.system({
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
    this.emberPool = new Pool(Array.from({ length: 3 }, () => this.system({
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
    this.glintPool = new Pool(Array.from({ length: 3 }, () => this.system({
      shape: new SphereEmitter({ radius: 1, thickness: 1 }),
      life: [0.45, 0.9],
      speed: [0, 0.3],
      size: [0.5, 1.0],
      rotation: [0, Math.PI / 4],
      material: additive(star),
      mode: RenderMode.BillBoard,
      behaviors: [new SizeOverLife(curve(0, 1.2, 1, 0))],
    })));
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
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shockMaterial());
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      m.renderOrder = 8;
      this.root.add(m);
      this.shocks.push(m);
    }
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 40, 1, true), pillarMaterial());
      m.geometry.translate(0, 0.5, 0);
      m.visible = false;
      m.renderOrder = 9;
      this.root.add(m);
      this.pillars.push(m);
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
    color?: Rgb;
  }) {
    const [r, g, b] = o.color ?? [1, 1, 1];
    const ps = new ParticleSystem({
      duration: o.looping ? 10 : 0.2,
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
      emissionBursts: o.looping ? [] : [{ time: 0, count: new ConstantValue(0), cycle: 1, interval: 0.01, probability: 1 }],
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

  private fire(ps: ParticleSystem, at: THREE.Vector3, n: number, rgb: Rgb, k = 1, speed?: [number, number]) {
    ps.emitter.position.copy(at);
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
  embers(at: THREE.Vector3, color: string, n: number, k = 2.4) {
    this.fire(this.emberPool.next(), at, n, hex(color), k);
  }

  /** 牌拍在桌上扬起的灰 */
  dust(at: THREE.Vector3, n = 5, color = '#cfc2a8', k = 0.16) {
    this.fire(this.dustPool.next(), at.clone().setY(0.06), n, hex(color), k);
  }

  /** 星光 */
  glints(at: THREE.Vector3, n: number, color = '#fff0c8', k = 2.6) {
    this.fire(this.glintPool.next(), at, n, hex(color), k);
  }

  /** 桌面冲击波 */
  shock(at: THREE.Vector3, color: string, size: number, dur = 750, delay = 0) {
    const m = this.shocks.find(s => !s.visible) ?? this.shocks[0];
    const u = m.material.uniforms;
    u.uColor.value.set(color).multiplyScalar(2.2);
    u.uSeed.value = Math.random() * 100;
    m.position.set(at.x, 0.04, at.z);
    m.scale.setScalar(size);
    m.visible = true;
    u.uA.value = 0;
    this.add(dur, delay, k => {
      const e = 1 - Math.pow(1 - k, 3);
      u.uR.value = 0.08 + e * 0.84;
      u.uW.value = 0.03 + 0.05 * k;
      u.uA.value = Math.min(1, k * 10) * (1 - k);
    }, () => {
      m.visible = false;
    });
  }

  /** 体积光柱 */
  pillar(at: THREE.Vector3, color: string, height: number, radius: number, dur = 1300, delay = 0) {
    const m = this.pillars.find(s => !s.visible) ?? this.pillars[0];
    const u = m.material.uniforms;
    u.uColor.value.set(color).multiplyScalar(1.6);
    m.position.set(at.x, 0, at.z);
    m.visible = true;
    u.uA.value = 0;
    this.add(dur, delay, (k, now) => {
      u.uT.value = now / 1000;
      const grow = 1 - Math.pow(1 - Math.min(1, k * 3), 3);
      m.scale.set(radius * (0.6 + 0.4 * grow), height * grow, radius * (0.6 + 0.4 * grow));
      u.uA.value = Math.min(1, k * 6) * Math.pow(1 - k, 1.4);
    }, () => {
      m.visible = false;
    });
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
    for (const m of [...this.shocks, ...this.pillars]) m.visible = true;
  }

  warmDone() {
    for (const m of [...this.shocks, ...this.pillars]) m.visible = false;
  }

  update(dt: number, now: number): boolean {
    this.batch.update(dt);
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
