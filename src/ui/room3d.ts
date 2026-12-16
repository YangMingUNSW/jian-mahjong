import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { reflective } from './post3d';

// 牌桌周围的房间：人字拼木地板、灰泥墙和踢脚线；另外三家的座位上各摆一把官帽椅，
// 墙边一个博古柜、一架屏风、一张条案（上面放茶具和花瓶）、一盆绿植。
// 模型和贴图来自 Poly Haven（CC0），见 CREDITS.md。模型按米做，放进场景时放大 M 倍。

const MEDIA = `${import.meta.env.BASE_URL}media/`;

/** 1 米合多少个场景单位（场景按牌算，一张牌宽约 3.1 厘米） */
export const M = 32;
/** 地板的高度：桌面离地 78 厘米 */
export const FLOOR = -0.78 * M;
/** 房间半宽（米） */
const HALF = 1.75;
const WALL_H = 2.8;
/** 屋里的东西只拿一部分环境光：灯下亮、四周暗 */
const ROOM_ENV = 0.45;

/** 摆放：位置 [x, z]（米）、朝向（弧度，0 是正面朝 +z）、摆在哪件东西上面 */
interface Spot { model: string; at: [number, number]; rot: number; on?: string; lift?: number }

const LAYOUT: Spot[] = [
  // 三把椅子拉开一点，像刚有人起身
  { model: 'chinese_armchair', at: [-1.0, 0.04], rot: Math.PI / 2 + 0.06 },
  { model: 'chinese_armchair', at: [0.05, -1.0], rot: -0.05 },
  { model: 'chinese_armchair', at: [1.0, -0.06], rot: -Math.PI / 2 - 0.08 },
  { model: 'chinese_cabinet', at: [-1.05, -HALF + 0.27], rot: 0 },
  { model: 'chinese_screen_panels', at: [1.15, -HALF + 0.45], rot: -0.5 },
  { model: 'chinese_console_table', at: [-HALF + 0.19, 0.75], rot: Math.PI / 2 },
  { model: 'tea_set_01', at: [-HALF + 0.19, 0.95], rot: Math.PI / 2, on: 'chinese_console_table' },
  { model: 'ceramic_vase_01', at: [-HALF + 0.19, 0.3], rot: 0.4, on: 'chinese_console_table' },
  { model: 'potted_plant_02', at: [HALF - 0.45, 0.9], rot: 1.1 },
];

function loadTex(name: string, color: boolean, repeat: [number, number], aniso: number) {
  return new THREE.TextureLoader().loadAsync(`${MEDIA}textures/${name}`).then(t => {
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(...repeat);
    t.anisotropy = aniso;
    return t;
  });
}

export class Decor {
  readonly root = new THREE.Group();
  readonly ready: Promise<void>;
  private mats: THREE.MeshStandardMaterial[] = [];

  constructor(aniso: number, env: Promise<THREE.Texture>, envRot: THREE.Euler) {
    const h = HALF * M;
    const floorMat = new THREE.MeshStandardMaterial({ color: '#6e5242', roughness: 0.65 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(h * 2, h * 2), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = FLOOR;
    floor.receiveShadow = true;

    const wallMat = new THREE.MeshStandardMaterial({ color: '#b39a80', roughness: 1 });
    const base = new THREE.MeshStandardMaterial({ color: '#24130b', roughness: 0.5 });
    const wh = WALL_H * M;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(h * 2, wh), wallMat);
      wall.position.set(-Math.sin(a) * h, FLOOR + wh / 2, -Math.cos(a) * h);
      wall.rotation.y = a;
      wall.receiveShadow = true;
      // 踢脚线
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(h * 2, 0.12 * M, 0.025 * M), base);
      skirt.position.set(-Math.sin(a) * (h - 0.0125 * M), FLOOR + 0.06 * M, -Math.cos(a) * (h - 0.0125 * M));
      skirt.rotation.y = a;
      skirt.receiveShadow = true;
      this.root.add(wall, skirt);
    }
    this.root.add(floor);
    this.mats.push(floorMat, wallMat, base);

    const tiles = Promise.all([
      loadTex('floor_color_1k.webp', true, [2.4, 2.4], aniso),
      loadTex('floor_normal_1k.webp', false, [2.4, 2.4], aniso),
      loadTex('wall_color_1k.webp', true, [3, 2.4], aniso),
      loadTex('wall_normal_1k.webp', false, [3, 2.4], aniso),
      loadTex('wall_rough_1k.webp', false, [3, 2.4], aniso),
    ]).then(([fc, fn, wc, wn, wr]) => {
      // 地板不用原来的粗糙度贴图、凹凸也压浅：太亮的话每块木条各自映出窗户，成了一块块的花斑
      Object.assign(floorMat, { map: fc, normalMap: fn });
      floorMat.normalScale.set(0.4, 0.4);
      Object.assign(wallMat, { map: wc, normalMap: wn, roughnessMap: wr });
      floorMat.needsUpdate = wallMat.needsUpdate = true;
    });

    const models = this.furnish(aniso);
    // 屋里的东西用自己的环境贴图，亮度单独压低
    const lit = env.then(t => models.then(() => {
      for (const m of this.mats) {
        // 屋里的东西不做屏幕空间反射：粗糙的木头反射出来全是半分辨率的方块
        reflective(m, 0, 1);
        m.envMap = t;
        m.envMapIntensity = ROOM_ENV;
        m.envMapRotation.copy(envRot);
        m.needsUpdate = true;
      }
    }));
    this.ready = Promise.all([tiles, models, lit]).then(() => undefined);
  }

  private async furnish(aniso: number) {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const names = [...new Set(LAYOUT.map(s => s.model))];
    const protos = new Map<string, THREE.Object3D>();
    await Promise.all(names.map(async n => {
      const g = await loader.loadAsync(`${MEDIA}models/${n}.glb`);
      g.scene.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = mesh.receiveShadow = true;
        for (const m of [mesh.material].flat() as THREE.MeshStandardMaterial[]) {
          for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap]) if (t) t.anisotropy = aniso;
          if (!this.mats.includes(m)) this.mats.push(m);
        }
      });
      protos.set(n, g.scene);
    }));
    const tops = new Map<string, number>();
    for (const s of LAYOUT) {
      const o = protos.get(s.model)!.clone();
      o.scale.setScalar(M);
      o.rotation.y = s.rot;
      o.position.set(s.at[0] * M, 0, s.at[1] * M);
      o.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(o);
      const ground = s.on ? tops.get(s.on)! : FLOOR;
      o.position.y = ground - box.min.y + (s.lift ?? 0);
      tops.set(s.model, o.position.y + box.max.y);
      this.root.add(o);
    }
  }
}
