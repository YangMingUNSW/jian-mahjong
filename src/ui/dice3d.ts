import * as CANNON from 'cannon-es';
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Box } from './scene3d';
import { dieMaps } from './textures3d';

// 骰子用物理引擎（cannon-es）真的扔：先在后台把整个过程算完、记下每一帧，
// 看最后哪一面朝上，再把骰子的贴图整体转一下，让朝上那面正好是引擎定的点数，然后按记录播放。

const SIZE = 0.66;
const HZ = 120;
const MAX_STEPS = HZ * 6;
const G = 70;
/** BoxGeometry 六个面的顺序：+x -x +y -y +z -z；对面加起来是 7 */
const FACES = [2, 5, 1, 6, 3, 4];
const AXES = [
  new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
];

interface Hit { time: number; speed: number; x: number }
interface Track { p: Float32Array; q: Float32Array; steps: number; hits: Hit[] }

export class Dice {
  readonly root = new THREE.Group();
  onHit: ((pan: number, strength: number) => void) | null = null;
  private geo = new RoundedBoxGeometry(SIZE, SIZE, SIZE, 4, 0.11);
  private mats: THREE.Material[];
  private outer: THREE.Group[] = [];
  private track: Track | null = null;
  private t0 = 0;
  private hitNext = 0;
  private done: (() => void) | null = null;
  private fading = 0;

  constructor() {
    this.mats = FACES.map(v => {
      const m = dieMaps(v);
      return new THREE.MeshStandardMaterial({ map: m.map, normalMap: m.normal, roughness: 0.22 });
    });
  }

  /**
   * 从 from 朝 dir 方向扔两颗骰子，落定后朝上的点数是 values。
   * 碰撞体是桌面和 boxes。返回播放完的 Promise。
   */
  roll(values: [number, number], from: THREE.Vector3, dir: THREE.Vector3, boxes: Box[], rnd = Math.random): Promise<void> {
    this.clear();
    const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -G, 0) });
    world.allowSleep = true;
    const mTable = new CANNON.Material('table');
    const mDie = new CANNON.Material('die');
    world.addContactMaterial(new CANNON.ContactMaterial(mTable, mDie, { friction: 0.32, restitution: 0.34 }));
    world.addContactMaterial(new CANNON.ContactMaterial(mDie, mDie, { friction: 0.25, restitution: 0.5 }));
    const ground = new CANNON.Body({ mass: 0, material: mTable, shape: new CANNON.Plane() });
    ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(ground);
    for (const b of boxes) {
      const body = new CANNON.Body({ mass: 0, material: mTable, shape: new CANNON.Box(new CANNON.Vec3(b.half.x, b.half.y, b.half.z)) });
      body.position.set(b.pos.x, b.pos.y, b.pos.z);
      world.addBody(body);
    }
    const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const hits: Hit[] = [];
    let step = 0;
    const bodies = [0, 1].map(i => {
      const body = new CANNON.Body({
        mass: 1,
        material: mDie,
        shape: new CANNON.Box(new CANNON.Vec3(SIZE / 2, SIZE / 2, SIZE / 2)),
        linearDamping: 0.08,
        angularDamping: 0.12,
        sleepSpeedLimit: 0.15,
        sleepTimeLimit: 0.2,
      });
      const p = from.clone().addScaledVector(side, (i ? 0.45 : -0.45) + (rnd() - 0.5) * 0.3);
      p.y += i * 0.3;
      body.position.set(p.x, p.y, p.z);
      body.quaternion.setFromEuler(rnd() * 6.3, rnd() * 6.3, rnd() * 6.3);
      const v = dir.clone().normalize().multiplyScalar(13 + rnd() * 4).addScaledVector(side, (rnd() - 0.5) * 4);
      body.velocity.set(v.x, -2 - rnd() * 2, v.z);
      body.angularVelocity.set((rnd() - 0.5) * 40, (rnd() - 0.5) * 30, (rnd() - 0.5) * 40);
      body.addEventListener('collide', (e: { contact: CANNON.ContactEquation }) => {
        const speed = Math.abs(e.contact.getImpactVelocityAlongNormal());
        if (speed <= 2.5) return;
        // 两颗骰子互撞或同一瞬间碰到多个面，只记最重的那下。
        const last = hits[hits.length - 1];
        const time = step / HZ;
        if (!last || time - last.time > 0.045) hits.push({ time, speed, x: body.position.x });
        else if (last.speed < speed) {
          last.speed = speed;
          last.x = body.position.x;
        }
      });
      world.addBody(body);
      return body;
    });

    const p = new Float32Array(MAX_STEPS * 6);
    const q = new Float32Array(MAX_STEPS * 8);
    for (; step < MAX_STEPS; step++) {
      world.step(1 / HZ);
      bodies.forEach((b, i) => {
        p.set([b.position.x, b.position.y, b.position.z], step * 6 + i * 3);
        q.set([b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w], step * 8 + i * 4);
      });
      if (step > HZ / 2 && bodies.every(b => b.sleepState === CANNON.Body.SLEEPING)) break;
    }
    const steps = Math.min(step + 1, MAX_STEPS);

    // 看哪面朝上，再把骰子贴图转过去
    bodies.forEach((_, i) => {
      const k = (steps - 1) * 8 + i * 4;
      const qf = new THREE.Quaternion(q[k], q[k + 1], q[k + 2], q[k + 3]);
      let up = 0;
      let best = -2;
      AXES.forEach((a, j) => {
        const y = a.clone().applyQuaternion(qf).y;
        if (y > best) {
          best = y;
          up = j;
        }
      });
      // 斜靠着没躺平：最后几帧慢慢扶正
      if (best < 0.985) {
        const fix = new THREE.Quaternion().setFromUnitVectors(AXES[up].clone().applyQuaternion(qf), AXES[2]).multiply(qf);
        const n = Math.min(24, steps - 1);
        for (let s = steps - n; s < steps; s++) {
          const kk = s * 8 + i * 4;
          const cur = new THREE.Quaternion(q[kk], q[kk + 1], q[kk + 2], q[kk + 3]);
          cur.slerp(fix, (s - (steps - n) + 1) / n);
          q.set([cur.x, cur.y, cur.z, cur.w], kk);
          const pk = s * 6 + i * 3 + 1;
          p[pk] = Math.max(p[pk], SIZE / 2);
        }
      }
      const inner = new THREE.Mesh(this.geo, this.mats);
      inner.castShadow = true;
      inner.receiveShadow = true;
      inner.quaternion.setFromUnitVectors(AXES[FACES.indexOf(values[i])], AXES[up]);
      const o = new THREE.Group();
      o.add(inner);
      this.root.add(o);
      this.outer.push(o);
    });
    this.track = { p, q, steps, hits };
    this.t0 = performance.now();
    this.hitNext = 0;
    this.fading = 0;
    this.root.visible = true;
    this.apply(0);
    return new Promise(res => (this.done = res));
  }

  private apply(f: number) {
    const t = this.track!;
    const i = Math.min(Math.floor(f), t.steps - 1);
    const j = Math.min(i + 1, t.steps - 1);
    const a = f - i;
    const qa = new THREE.Quaternion();
    const qb = new THREE.Quaternion();
    this.outer.forEach((o, d) => {
      const pi = i * 6 + d * 3;
      const pj = j * 6 + d * 3;
      o.position.set(
        t.p[pi] + (t.p[pj] - t.p[pi]) * a,
        t.p[pi + 1] + (t.p[pj + 1] - t.p[pi + 1]) * a,
        t.p[pi + 2] + (t.p[pj + 2] - t.p[pi + 2]) * a,
      );
      const qi = i * 8 + d * 4;
      const qj = j * 8 + d * 4;
      qa.set(t.q[qi], t.q[qi + 1], t.q[qi + 2], t.q[qi + 3]);
      qb.set(t.q[qj], t.q[qj + 1], t.q[qj + 2], t.q[qj + 3]);
      o.quaternion.slerpQuaternions(qa, qb, a);
    });
  }

  /** 每帧调用；返回是否还在动 */
  update(now: number): boolean {
    if (this.fading) {
      const k = Math.min(1, (now - this.fading) / 350);
      this.outer.forEach(o => o.scale.setScalar(1 - k * k));
      if (k >= 1) this.clear();
      return true;
    }
    const t = this.track;
    if (!t) return false;
    const sec = (now - this.t0) / 1000;
    const f = sec * HZ;
    let hit: Hit | undefined;
    while (this.hitNext < t.hits.length && t.hits[this.hitNext].time <= sec) {
      const h = t.hits[this.hitNext++];
      if (!hit || h.speed > hit.speed) hit = h;
    }
    if (hit && sec - hit.time < 0.15) {
      this.onHit?.(THREE.MathUtils.clamp(hit.x / 14, -0.65, 0.65), Math.min(1, hit.speed / 16) ** 0.65);
    }
    if (f >= t.steps - 1) {
      this.apply(t.steps - 1);
      if (this.done) {
        const d = this.done;
        this.done = null;
        setTimeout(d, 250);
      }
      return false;
    }
    this.apply(f);
    return true;
  }

  /** 预编译着色器用：一颗摆着不动的骰子 */
  sample(): THREE.Object3D {
    return new THREE.Mesh(this.geo, this.mats);
  }

  /** 收起骰子（缩小消失） */
  hide() {
    if (this.outer.length) this.fading = performance.now();
  }

  private clear() {
    for (const o of this.outer) this.root.remove(o);
    this.outer = [];
    this.track = null;
    this.fading = 0;
    if (this.done) {
      const d = this.done;
      this.done = null;
      d();
    }
  }
}
