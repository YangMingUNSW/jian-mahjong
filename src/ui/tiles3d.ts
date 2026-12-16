import * as THREE from 'three/webgpu';
import {
  abs, color, dot, float, fract, materialColor, max, mix, mx_fractal_noise_float, normalLocal, normalView,
  positionLocal, positionViewDirection, pow, select, sin, smoothstep, texture, time, uniform, vec2, vec3,
} from 'three/tsl';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { KINDS } from '../engine/tiles';
import { reflective } from './post3d';
import { badgeTexture, faceMaps, IVORY, wearMap } from './textures3d';

// 牌的模型和材质。
// - 牌身是一整块：四角圆、棱边倒成圆弧；正面平的那块单独一个网格贴牌面，和棱边严丝合缝。
// - 前面象牙白、后面翡翠绿，在着色器里按深度分色，交界处一道细缝；绿色那层有淡淡的玉石纹。
// - 每张牌都有一点自己的色差和磨损（污渍、擦痕跟着牌走），棱边比平面旧一些、亮一些。
// - 精牌、选中的牌边缘发光：每张牌记着发光状态，材质按状态算，不用换材质。

export const TW = 1;
export const TH = 1.36;
export const TD = 0.78;
/** 棱边倒圆的半径、牌面四角的圆角半径 */
const B = 0.07;
const CORNER = 0.15;
/** 象牙白那层的厚度，其余是绿色 */
const IVORY_D = TD * 0.64;
const SEAM_Z = TD / 2 - IVORY_D;
/** 牌面（正面平的那块）的大小 */
export const FACE_W = TW - 2 * B;
export const FACE_H = TH - 2 * B;

// TSL 节点的类型声明分得太细，节点运算用宽松类型
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export const enum Glow { None = 0, Jing = 1, Sel = 2, Match = 3 }

/** 每张牌自己的值：随机种子（色差、磨损）和发光状态 */
const seed: N = uniform(0).onObjectUpdate(({ object }) => object?.userData.seed ?? 0);
const glow: N = uniform(0).onObjectUpdate(({ object }) => object?.userData.glow ?? 0);
const hash = (k: number): N => fract(sin(seed.mul(12.9898).add(k * 78.233)).mul(43758.5453));
/** 象牙色的轻微偏差：亮度 ±2.5%，偏暖或偏冷一点 */
const tint: N = (() => {
  const b = hash(1).sub(0.5).mul(0.05).add(1);
  const w = hash(2).sub(0.5);
  return vec3(w.mul(0.025).add(1), 1, w.mul(-0.03).add(1)).mul(b);
})();

/** 圆角矩形 */
function roundRect(hw: number, hh: number, r: number) {
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - r);
  s.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  s.lineTo(-hw + r, hh);
  s.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + r);
  s.absarc(-hw + r, -hh + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

const SHAPE = roundRect(FACE_W / 2, FACE_H / 2, CORNER - B);

/** 牌身：整块挤出、棱边倒圆，法线全部平滑；去掉正面那块平的（牌面网格补上） */
function bodyGeometry() {
  const g = new THREE.ExtrudeGeometry(SHAPE, {
    depth: TD - 2 * B,
    bevelEnabled: true,
    bevelThickness: B,
    bevelSize: B,
    bevelSegments: 7,
    curveSegments: 10,
  });
  g.translate(0, 0, -(TD / 2 - B));
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const m = mergeVertices(g, 1e-5);
  m.computeVertexNormals();
  const pos = m.getAttribute('position');
  const idx = m.getIndex()!;
  const keep: number[] = [];
  const front = (i: number) => pos.getZ(i) > TD / 2 - 1e-5;
  for (let i = 0; i < idx.count; i += 3) {
    const a = idx.getX(i);
    const b = idx.getX(i + 1);
    const c = idx.getX(i + 2);
    if (!(front(a) && front(b) && front(c))) keep.push(a, b, c);
  }
  m.setIndex(keep);
  return m;
}

/** 牌面：正好是牌身正面去掉的那块，uv 铺满 */
function faceGeometry() {
  const g = new THREE.ShapeGeometry(SHAPE, 10);
  const p = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / FACE_W + 0.5, p.getY(i) / FACE_H + 0.5);
  g.translate(0, 0, TD / 2);
  return g;
}

/** 边缘光（菲涅尔）：精牌金色、会呼吸，选中的牌淡金色 */
function glowNode(): N {
  const k = pow(float(1).sub(abs(dot(normalView, positionViewDirection))), 2.2);
  const breath = sin(time.mul(2.6)).mul(0.25).add(0.75);
  const jing = color(new THREE.Color('#ffb43a').multiplyScalar(2.6)).mul(k.mul(breath))
    .add(color(new THREE.Color('#ff9d1f').multiplyScalar(0.05)));
  const sel = color(new THREE.Color('#fff0c8').multiplyScalar(1.1)).mul(k);
  const match = color('#49ffdb').mul(k.mul(2.2).add(0.34));
  return select(glow.equal(1), jing, select(glow.equal(2), sel, select(glow.equal(3), match, vec3(0))));
}

/** 棱边：平面上是 0，倒圆的地方往 1 走 */
const edge: N = smoothstep(0.04, 0.3, float(1).sub(max(max(abs(normalLocal.x), abs(normalLocal.y)), abs(normalLocal.z))));

/** 清漆的粗糙度：基础很亮，按磨损贴图起伏（污渍、擦痕），棱边旧一些 */
function coatRough(wear: N): N {
  return wear.g.mul(0.12).add(wear.r.mul(0.2)).add(edge.mul(0.08)).add(0.035);
}

export interface TileParts {
  root: THREE.Group;
  body: THREE.Mesh;
  face: THREE.Mesh;
  badge: THREE.Mesh;
  glow: Glow;
}

export class TileKit {
  readonly body = bodyGeometry();
  readonly faceGeo = faceGeometry();
  readonly badgeGeo = new THREE.PlaneGeometry(0.48, 0.48);
  readonly matBody: THREE.MeshPhysicalNodeMaterial;
  readonly faces: THREE.MeshPhysicalNodeMaterial[] = [];
  readonly badges: THREE.MeshBasicMaterial[];
  readonly ready: Promise<void>;
  private next = 0;

  constructor(faceWidth: number) {
    const wear = wearMap();
    // 牌身：按深度分象牙白和翡翠绿；磨损贴图按位置铺，跟着牌走，每张牌错开一点
    const wearAt: N = texture(wear, positionLocal.xy.add(positionLocal.zz.mul(vec2(0.37, 0.61))).mul(0.9)
      .add(vec2(hash(3), hash(4))));
    const jade = mx_fractal_noise_float(positionLocal.mul(7).add(vec3(hash(5).mul(40), 0, hash(6).mul(40))), 2, 2.2, 0.45);
    const green = mix(color('#075c3d'), color('#0a6a47'), smoothstep(-0.5, 0.5, jade)).mul(edge.mul(0.3).add(1));
    const ivory = color(IVORY).mul(tint).mul(edge.mul(0.03).add(1));
    const seam = smoothstep(0.004, 0.011, abs(positionLocal.z.sub(SEAM_Z))).mul(0.55).add(0.45);
    this.matBody = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.34, clearcoat: 1 });
    this.matBody.colorNode = mix(green, ivory, smoothstep(SEAM_Z - 0.002, SEAM_Z + 0.002, positionLocal.z)).mul(seam);
    this.matBody.clearcoatRoughnessNode = coatRough(wearAt);
    this.matBody.emissiveNode = glowNode();
    reflective(this.matBody, 0.3, 0.1);

    this.badges = [badgeTexture('正', '#f4b400'), badgeTexture('副', '#e08a00')]
      .map(map => new THREE.MeshBasicMaterial({ map, transparent: true }));
    const faceWear: N = texture(wear, positionLocal.xy.mul(0.9).add(vec2(hash(3), hash(4))));
    for (let k = 0; k < KINDS; k++) {
      const f = new THREE.MeshPhysicalNodeMaterial({
        color: IVORY,
        roughness: 0.32,
        clearcoat: 1,
        normalScale: new THREE.Vector2(1, 1),
        clearcoatNormalScale: new THREE.Vector2(0.6, 0.6),
      });
      f.colorNode = materialColor.mul(tint);
      f.clearcoatRoughnessNode = coatRough(faceWear);
      f.emissiveNode = glowNode();
      reflective(f, 0.3, 0.07);
      this.faces.push(f);
    }
    this.ready = faceMaps(16, FACE_W, FACE_H, faceWidth).then(maps => {
      maps.forEach((m, k) => {
        const f = this.faces[k];
        f.color.set('#ffffff');
        f.map = m.map;
        f.normalMap = m.normal;
        f.clearcoatNormalMap = m.normal;
        f.roughnessNode = texture(m.normal).a;
        f.needsUpdate = true;
      });
    });
  }

  /** 一张牌：牌身、牌面、正副角标 */
  make(kind: number): TileParts {
    const root = new THREE.Group();
    const body = new THREE.Mesh(this.body, this.matBody);
    body.castShadow = true;
    body.receiveShadow = true;
    const face = new THREE.Mesh(this.faceGeo, this.faces[kind]);
    face.receiveShadow = true;
    // 每张牌一个固定的随机种子（色差、磨损的位置）
    body.userData.seed = face.userData.seed = (this.next++ * 0.6180339887) % 1 * 100;
    const badge = new THREE.Mesh(this.badgeGeo, this.badges[0]);
    badge.position.set(0.31, 0.5, TD / 2 + 0.006);
    badge.visible = false;
    root.add(body, face, badge);
    return { root, body, face, badge, glow: Glow.None };
  }

  setGlow(t: TileParts, g: Glow) {
    t.glow = g;
    t.body.userData.glow = t.face.userData.glow = g;
  }
}
