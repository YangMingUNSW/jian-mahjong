import * as THREE from 'three';

// 3D 特效：粒子、光环、光柱。颜色故意超过 1，配合辉光（bloom）发亮。

const VERT = /* glsl */ `
attribute vec3 aColor;
attribute float aSize;
attribute float aAlpha;
uniform float uScale;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale / max(0.001, -mv.z);
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = pow(max(0.0, 1.0 - d), 1.6) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export interface BurstOpts {
  n: number;
  color: string;
  speed: number;
  /** 速度方向的最小竖直分量：1 只往上，0 半球，-1 全方向 */
  up?: number;
  size?: number;
  life?: number;
  gravity?: number;
  glow?: number;
  jitter?: number;
}

interface Item { t0: number; dur: number; obj: THREE.Mesh; step: (k: number) => void }

const easeOut = (k: number) => 1 - (1 - k) ** 2;

export class Fx {
  readonly root = new THREE.Group();
  private readonly n = 1600;
  private pos = new Float32Array(this.n * 3);
  private vel = new Float32Array(this.n * 3);
  private col = new Float32Array(this.n * 3);
  private size = new Float32Array(this.n);
  private alpha = new Float32Array(this.n);
  private life = new Float32Array(this.n);
  private max = new Float32Array(this.n);
  private grav = new Float32Array(this.n);
  private geo = new THREE.BufferGeometry();
  private mat: THREE.ShaderMaterial;
  private next = 0;
  private wasLive = false;
  private items: Item[] = [];
  private ringGeo = new THREE.PlaneGeometry(2, 2);
  private ringTex: THREE.Texture;
  private pool: { ring: THREE.MeshBasicMaterial[]; beam: THREE.MeshBasicMaterial[] } = { ring: [], beam: [] };
  private beamGeo = new THREE.CylinderGeometry(1, 1, 1, 40, 1, true).translate(0, 0.5, 0);
  private beamTex: THREE.Texture;

  constructor() {
    const g = this.geo;
    const attr = (a: Float32Array, n: number) => new THREE.BufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', attr(this.pos, 3));
    g.setAttribute('aColor', attr(this.col, 3));
    g.setAttribute('aSize', attr(this.size, 1));
    g.setAttribute('aAlpha', attr(this.alpha, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uScale: { value: 800 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(g, this.mat);
    pts.frustumCulled = false;
    pts.renderOrder = 10;
    this.root.add(pts);

    const c = document.createElement('canvas');
    c.width = 4;
    c.height = 256;
    const x = c.getContext('2d')!;
    const gr = x.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.7, 'rgba(255,255,255,.35)');
    gr.addColorStop(1, 'rgba(255,255,255,1)');
    x.fillStyle = gr;
    x.fillRect(0, 0, 4, 256);
    this.beamTex = new THREE.CanvasTexture(c);

    // 光环：中间透明、外圈一道柔和的亮边
    const rc = document.createElement('canvas');
    rc.width = rc.height = 256;
    const rx = rc.getContext('2d')!;
    const rg = rx.createRadialGradient(128, 128, 0, 128, 128, 128);
    rg.addColorStop(0, 'rgba(255,255,255,0)');
    rg.addColorStop(0.62, 'rgba(255,255,255,0.04)');
    rg.addColorStop(0.86, 'rgba(255,255,255,0.75)');
    rg.addColorStop(0.93, 'rgba(255,255,255,1)');
    rg.addColorStop(1, 'rgba(255,255,255,0)');
    rx.fillStyle = rg;
    rx.fillRect(0, 0, 256, 256);
    this.ringTex = new THREE.CanvasTexture(rc);
  }

  setScale(s: number) {
    this.mat.uniforms.uScale.value = s;
  }

  burst(at: THREE.Vector3, o: BurstOpts) {
    const c = new THREE.Color(o.color);
    const up = o.up ?? 0.5;
    const glow = o.glow ?? 2.2;
    const jit = o.jitter ?? 0.3;
    for (let i = 0; i < o.n; i++) {
      const j = this.next;
      this.next = (this.next + 1) % this.n;
      const th = Math.random() * Math.PI * 2;
      const vy = up + (1 - up) * Math.random();
      const r = Math.sqrt(Math.max(0, 1 - vy * vy));
      const sp = o.speed * (0.3 + Math.random() * 0.7);
      const b = j * 3;
      this.vel[b] = Math.cos(th) * r * sp;
      this.vel[b + 1] = vy * sp;
      this.vel[b + 2] = Math.sin(th) * r * sp;
      this.pos[b] = at.x + (Math.random() - 0.5) * jit;
      this.pos[b + 1] = at.y + (Math.random() - 0.5) * jit;
      this.pos[b + 2] = at.z + (Math.random() - 0.5) * jit;
      const h = glow * (0.7 + Math.random() * 0.6);
      this.col[b] = c.r * h;
      this.col[b + 1] = c.g * h;
      this.col[b + 2] = c.b * h;
      this.size[j] = (o.size ?? 0.22) * (0.5 + Math.random() * 0.9);
      this.max[j] = this.life[j] = (o.life ?? 1) * (0.55 + Math.random() * 0.6);
      this.grav[j] = o.gravity ?? 6;
      this.alpha[j] = 1;
    }
  }

  private add(obj: THREE.Mesh, dur: number, delay: number, step: (k: number) => void) {
    obj.renderOrder = 9;
    obj.visible = false;
    this.root.add(obj);
    this.items.push({ t0: performance.now() + delay, dur, obj, step });
  }

  private glowMat(kind: 'ring' | 'beam', color: string) {
    const m = this.pool[kind].pop() ?? new THREE.MeshBasicMaterial({
      map: kind === 'ring' ? this.ringTex : this.beamTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    m.color.set(color).multiplyScalar(2.4);
    m.opacity = 0;
    m.userData.kind = kind;
    return m;
  }

  /** 桌面上向外扩散的光环 */
  ring(at: THREE.Vector3, color: string, o: { size?: number; dur?: number; delay?: number } = {}) {
    const mat = this.glowMat('ring', color);
    const m = new THREE.Mesh(this.ringGeo, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(at.x, 0.06, at.z);
    const size = o.size ?? 4;
    this.add(m, o.dur ?? 750, o.delay ?? 0, k => {
      m.scale.setScalar((0.25 + easeOut(k) * size) * 1.08);
      mat.opacity = (1 - k) ** 1.4;
    });
  }

  /** 从桌面升起的光柱 */
  beam(at: THREE.Vector3, color: string, o: { height?: number; radius?: number; dur?: number; delay?: number } = {}) {
    const mat = this.glowMat('beam', color);
    const m = new THREE.Mesh(this.beamGeo, mat);
    m.position.set(at.x, 0.04, at.z);
    const h = o.height ?? 7;
    const r = o.radius ?? 0.8;
    this.add(m, o.dur ?? 1100, o.delay ?? 0, k => {
      const rise = easeOut(Math.min(1, k / 0.22));
      m.scale.set(r * (1 + 0.35 * k), h * rise, r * (1 + 0.35 * k));
      mat.opacity = k < 0.15 ? k / 0.15 : ((1 - k) / 0.85) ** 1.3;
    });
  }

  /** 返回 true 表示还有东西在动 */
  update(dt: number, now: number): boolean {
    let live = 0;
    const drag = Math.max(0, 1 - 1.5 * dt);
    for (let j = 0; j < this.n; j++) {
      if (this.life[j] <= 0) continue;
      this.life[j] -= dt;
      if (this.life[j] <= 0) {
        this.alpha[j] = 0;
        continue;
      }
      live++;
      const b = j * 3;
      this.vel[b + 1] -= this.grav[j] * dt;
      this.vel[b] *= drag;
      this.vel[b + 1] *= drag;
      this.vel[b + 2] *= drag;
      this.pos[b] += this.vel[b] * dt;
      this.pos[b + 1] += this.vel[b + 1] * dt;
      this.pos[b + 2] += this.vel[b + 2] * dt;
      if (this.pos[b + 1] < 0.05) {
        this.pos[b + 1] = 0.05;
        this.vel[b + 1] *= -0.3;
      }
      this.alpha[j] = Math.min(1, (this.life[j] / this.max[j]) * 1.8);
    }
    if (live || this.wasLive) {
      for (const name of ['position', 'aColor', 'aSize', 'aAlpha']) this.geo.getAttribute(name).needsUpdate = true;
    }
    this.wasLive = live > 0;

    for (const it of [...this.items]) {
      if (now < it.t0) continue;
      const k = Math.min(1, (now - it.t0) / it.dur);
      it.obj.visible = true;
      it.step(k);
      if (k >= 1) {
        this.root.remove(it.obj);
        const mat = it.obj.material as THREE.MeshBasicMaterial;
        this.pool[mat.userData.kind as 'ring' | 'beam'].push(mat);
        this.items.splice(this.items.indexOf(it), 1);
      }
    }
    return live > 0 || this.items.length > 0;
  }
}
