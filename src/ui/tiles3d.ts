import * as THREE from 'three/webgpu';
import { abs, color, dot, float, normalView, positionViewDirection, pow, sin, time } from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { KINDS } from '../engine/tiles';
import { reflective } from './post3d';
import { badgeTexture, faceMaps, IVORY, smudgeMap } from './textures3d';

// 牌的模型和材质：象牙白 + 翠绿两层、亮面清漆（带细微污渍）、牌面刻字有凹凸；精牌边缘发金光。

export const TW = 1;
export const TH = 1.36;
export const TD = 0.78;
const R = 0.08;

function paint(geo: THREE.BufferGeometry, hex: string) {
  const c = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

/** 牌身：前面象牙白、后面绿色两层，中间有一道缝，和真牌一样 */
function bodyGeometry() {
  const backD = TD * 0.36;
  const front = new RoundedBoxGeometry(TW, TH, TD - backD, 5, R);
  front.translate(0, 0, backD / 2);
  const back = new RoundedBoxGeometry(TW, TH, backD, 5, R);
  back.translate(0, 0, -(TD - backD) / 2);
  paint(front, IVORY);
  paint(back, '#0b6b47');
  return mergeGeometries([front, back])!;
}

// TSL 节点的类型声明分得太细，节点运算用宽松类型
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** 牌身：象牙白和翠绿两层顶点色，亮面清漆上有细微污渍 */
function bodyMaterial(smudge: THREE.Texture) {
  const m = new THREE.MeshPhysicalNodeMaterial({
    vertexColors: true,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 1,
    clearcoatRoughnessMap: smudge,
  });
  reflective(m, 0.3, 0.1);
  return m;
}

/** 一圈随视角变化的边缘光（菲涅尔），精牌、选中的牌用；pulse 是呼吸的幅度 */
function rim(hex: string, strength: number, pulse: number) {
  const k = float(1).sub(abs(dot(normalView, positionViewDirection)));
  const breath = sin(time.mul(2.6)).mul(pulse).add(1 - pulse);
  const c: N = color(new THREE.Color(hex).multiplyScalar(strength));
  return c.mul(pow(k, 2.2).mul(breath));
}

export class TileKit {
  readonly body = bodyGeometry();
  /** 牌面正好盖住正面平的那一块 */
  readonly faceGeo = new THREE.PlaneGeometry(TW - 2 * R, TH - 2 * R);
  readonly badgeGeo = new THREE.PlaneGeometry(0.4, 0.4);
  readonly matBody: THREE.MeshPhysicalNodeMaterial;
  readonly matJing: THREE.MeshPhysicalNodeMaterial;
  readonly matSel: THREE.MeshPhysicalNodeMaterial;
  readonly faces: THREE.MeshPhysicalNodeMaterial[] = [];
  readonly badges: THREE.MeshBasicMaterial[];
  readonly ready: Promise<void>;

  constructor(aniso: number) {
    const smudge = smudgeMap();
    this.matBody = bodyMaterial(smudge);
    this.matJing = bodyMaterial(smudge);
    this.matJing.emissiveNode = color(new THREE.Color('#ff9d1f').multiplyScalar(0.05)).add(rim('#ffb43a', 2.6, 0.25));
    this.matSel = bodyMaterial(smudge);
    this.matSel.emissiveNode = rim('#fff0c8', 1.1, 0);
    this.badges = [badgeTexture('正', '#f4b400'), badgeTexture('副', '#e08a00')]
      .map(map => new THREE.MeshBasicMaterial({ map, transparent: true }));
    for (let k = 0; k < KINDS; k++) {
      const f = new THREE.MeshPhysicalNodeMaterial({
        color: IVORY,
        roughness: 0.32,
        clearcoat: 1,
        clearcoatRoughness: 0.07,
        normalScale: new THREE.Vector2(1, 1),
        clearcoatNormalScale: new THREE.Vector2(0.6, 0.6),
      });
      reflective(f, 0.3, 0.07);
      this.faces.push(f);
    }
    this.ready = faceMaps(aniso).then(maps => {
      maps.forEach((m, k) => {
        const f = this.faces[k];
        f.color.set('#ffffff');
        f.map = m.map;
        f.normalMap = m.normal;
        f.clearcoatNormalMap = m.normal;
        f.roughness = 1;
        f.roughnessMap = m.rough;
        f.needsUpdate = true;
      });
    });
  }

  /** 一张牌：牌身、牌面、正副角标 */
  make(kind: number) {
    const root = new THREE.Group();
    const body = new THREE.Mesh(this.body, this.matBody);
    body.castShadow = true;
    body.receiveShadow = true;
    const face = new THREE.Mesh(this.faceGeo, this.faces[kind]);
    face.position.z = TD / 2 + 0.003;
    face.receiveShadow = true;
    const badge = new THREE.Mesh(this.badgeGeo, this.badges[0]);
    badge.position.set(0.29, 0.47, TD / 2 + 0.008);
    badge.visible = false;
    root.add(body, face, badge);
    return { root, body, badge };
  }
}
