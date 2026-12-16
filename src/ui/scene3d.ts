import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { bayer16 } from 'three/addons/tsl/math/Bayer.js';
import { Fn, mx_fractal_noise_float, screenCoordinate, smoothstep, time, uniform, vec3 } from 'three/tsl';
import { HAZE_LAYER } from './post3d';
import { Decor, FLOOR } from './room3d';
import { canvas, colorTex } from './textures3d';

// 房间和牌桌。
// - 环境光、反射和背景用 Poly Haven 的 HDRI：亮面的牌、漆面木框、铜条都能映出真实的房间。
// - 一盏暖色吊灯从正上方照着牌桌，投出柔和的阴影；灯光里飘着一层淡淡的烟（体积光，只在高画质下画）。
// - 桌布是染成墨绿的麂皮绒，木框是上了漆的樱桃木、四角斜接，贴图都来自 Poly Haven。
// - 桌面下面是装机芯的桌身和四条腿；房间里的地板、墙和家具在 room3d.ts。
// 素材来源和许可见 CREDITS.md。

const MEDIA = `${import.meta.env.BASE_URL}media/`;

export const FELT = 14.4;
export const CONSOLE = 5.4;
export const CONSOLE_H = 0.34;
/** 木框的宽度、高出桌布多少、往下伸多深 */
const RAIL_W = 2;
const RAIL_H = 0.95;
const RAIL_DOWN = 1.4;

export interface Box { pos: THREE.Vector3; half: THREE.Vector3 }

export interface ConsoleInfo {
  left: number;
  handNo: number;
  /** 下、右、上、左四边的风 */
  winds: string[];
  dealerPos: number;
  turnPos: number;
  jing: boolean;
}

/** 以原点为中心、半边长 half 的圆角方形路径；r = 0 就是直角 */
function square(p: THREE.Shape | THREE.Path, half: number, r: number) {
  const h = half;
  if (r <= 0) {
    p.moveTo(-h, -h);
    p.lineTo(h, -h);
    p.lineTo(h, h);
    p.lineTo(-h, h);
    p.lineTo(-h, -h);
    return;
  }
  p.moveTo(-h + r, -h);
  p.lineTo(h - r, -h);
  p.quadraticCurveTo(h, -h, h, -h + r);
  p.lineTo(h, h - r);
  p.quadraticCurveTo(h, h, h - r, h);
  p.lineTo(-h + r, h);
  p.quadraticCurveTo(-h, h, -h, h - r);
  p.lineTo(-h, -h + r);
  p.quadraticCurveTo(-h, -h, -h + r, -h);
}

/** 平放的一圈方框（铜条、金线），外半边长 outer、内半边长 inner、厚 depth */
function ringGeo(outer: number, inner: number, depth: number, r = 0) {
  const s = new THREE.Shape();
  square(s, outer, r);
  const hole = new THREE.Path();
  square(hole, inner, Math.max(0, r - (outer - inner)));
  s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 6 });
  g.rotateX(-Math.PI / 2);
  return g;
}

/**
 * 一条木框：俯视是梯形，两头切 45° 和相邻的木框斜接；顶上的棱倒成圆角。
 * 做在远端（-z 那边），另外三条绕 y 轴转过去。贴图 u 沿木框长边，木纹顺着走。
 */
function railGeo() {
  const s = new THREE.Shape();
  s.moveTo(-FELT, 0);
  s.lineTo(FELT, 0);
  s.lineTo(FELT + RAIL_W, RAIL_W);
  s.lineTo(-FELT - RAIL_W, RAIL_W);
  s.closePath();
  const bevel = 0.32;
  const g = new THREE.ExtrudeGeometry(s, {
    depth: RAIL_H + RAIL_DOWN - 2 * bevel,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 8,
  });
  // 挤出方向转成朝上，形状的 y（朝外）转成 -z
  g.rotateX(-Math.PI / 2);
  g.translate(0, -RAIL_DOWN + bevel, -FELT);
  return g;
}

function loadTex(name: string, color: boolean, repeat: number, aniso: number) {
  return new THREE.TextureLoader().loadAsync(`${MEDIA}textures/${name}`).then(t => {
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
    t.anisotropy = aniso;
    return t;
  });
}

export class Room {
  readonly spot: THREE.SpotLight;
  /** 灯下的烟雾（体积光的材质，深度由后期接上） */
  readonly haze: THREE.VolumeNodeMaterial;
  /** 烟有多浓 */
  readonly hazeAmount = uniform(0.065);
  /** 骰子要碰的东西（中控台、桌边） */
  readonly colliders: Box[] = [];
  /** 环境贴图和材质贴图都加载好 */
  readonly ready: Promise<void>;
  private ctx!: CanvasRenderingContext2D;
  private tex!: THREE.CanvasTexture;
  private key = '';

  constructor(private scene: THREE.Scene, aniso: number) {
    scene.background = new THREE.Color('#0b0806');
    scene.backgroundBlurriness = 0.4;
    scene.backgroundIntensity = 0.22;
    scene.environmentIntensity = 0.75;
    // 转到窗户的亮光不会正好反射在靠近镜头的桌边上
    scene.environmentRotation.set(0, 0.6, 0);
    scene.backgroundRotation.set(0, 0.6, 0);
    const env = new HDRLoader().loadAsync(`${MEDIA}hdri/wooden_lounge_1k.hdr`).then(t => {
      t.mapping = THREE.EquirectangularReflectionMapping;
      scene.environment = t;
      scene.background = t;
      return t;
    });

    const spot = new THREE.SpotLight('#fff0dc', 2300, 0, 0.62, 0.82, 2);
    spot.position.set(0, 33, 4);
    spot.target.position.set(0, 0, 0.5);
    spot.castShadow = true;
    spot.shadow.mapSize.set(4096, 4096);
    spot.shadow.camera.near = 18;
    spot.shadow.camera.far = 33 - FLOOR + 12;
    spot.shadow.bias = -0.00015;
    spot.shadow.normalBias = 0.025;
    spot.shadow.radius = 5;
    spot.layers.enable(HAZE_LAYER);
    scene.add(spot, spot.target);
    this.spot = spot;
    // 从玩家一侧补一点冷光，保留暖灯下的阴影，让竖着的手牌也看得清。
    const fill = new THREE.DirectionalLight('#deefff', 0.48);
    fill.position.set(-3, 6, 16);
    scene.add(fill);

    // 烟雾：一个盒子罩住灯和牌桌之间的空间，光线一步步穿过去，按烟的浓淡和灯光（带阴影）累积
    const haze = new THREE.VolumeNodeMaterial();
    haze.steps = 14;
    haze.offsetNode = bayer16(screenCoordinate);
    const amount = this.hazeAmount;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- TSL 节点的类型声明太细
    haze.scatteringNode = Fn(({ positionRay }: any) => {
      // 慢慢飘动的烟，一缕一缕的
      const p = positionRay.mul(0.05).add(vec3(time.mul(0.035), time.mul(0.012), time.mul(-0.02)));
      const n = mx_fractal_noise_float(p, 3, 2.2, 0.5);
      return amount.mul(smoothstep(-0.35, 0.55, n).mul(1.4).add(0.12));
    }) as unknown as typeof haze.scatteringNode;
    const box = new THREE.Mesh(new THREE.BoxGeometry(44, 34, 44), haze);
    box.position.set(0, 17.2, 2);
    box.receiveShadow = true;
    box.layers.set(HAZE_LAYER);
    scene.add(box);
    this.haze = haze;

    const decor = new Decor(aniso, env, scene.environmentRotation);
    scene.add(decor.root);
    this.ready = Promise.all([env, this.buildTable(aniso), decor.ready]).then(() => undefined);
    this.buildConsole(aniso);
  }

  private async buildTable(aniso: number) {
    const sc = this.scene;
    const feltMat = new THREE.MeshPhysicalMaterial({
      roughness: 1,
      sheen: 0.6,
      sheenRoughness: 0.55,
      sheenColor: new THREE.Color('#4fae86'),
    });
    const felt = new THREE.Mesh(new THREE.PlaneGeometry(FELT * 2, FELT * 2), feltMat);
    felt.rotation.x = -Math.PI / 2;
    felt.receiveShadow = true;
    sc.add(felt);

    // 桌布上一圈金线，桌布和木框之间一道铜边，木框顶上嵌一条铜线
    const brass = new THREE.MeshStandardMaterial({ color: '#c9a35f', metalness: 1, roughness: 0.3 });
    const thread = new THREE.MeshStandardMaterial({ color: '#b48d4c', metalness: 0.65, roughness: 0.5 });
    const line = new THREE.Mesh(ringGeo(FELT - 0.72, FELT - 0.79, 0.004), thread);
    line.receiveShadow = true;
    const lip = new THREE.Mesh(ringGeo(FELT + 0.02, FELT - 0.07, 0.05), brass);
    lip.receiveShadow = true;
    const inlay = new THREE.Mesh(ringGeo(FELT + RAIL_W / 2 + 0.04, FELT + RAIL_W / 2 - 0.04, 0.01), brass);
    inlay.position.y = RAIL_H - 0.006;
    sc.add(line, lip, inlay);

    const wood = new THREE.MeshPhysicalMaterial({ roughness: 1, clearcoat: 0.6, clearcoatRoughness: 0.2 });
    const rail = railGeo();
    const len = (FELT + RAIL_W) * 2;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const m = new THREE.Mesh(rail, wood);
      m.rotation.y = a;
      m.castShadow = true;
      m.receiveShadow = true;
      sc.add(m);
      const d = FELT + RAIL_W / 2;
      this.colliders.push({
        pos: new THREE.Vector3(-Math.sin(a) * (d + 0.5), 2, -Math.cos(a) * (d + 0.5)),
        half: i % 2 ? new THREE.Vector3(RAIL_W / 2 + 0.5, 3, len / 2) : new THREE.Vector3(len / 2, 3, RAIL_W / 2 + 0.5),
      });
    }
    // 桌身（装机芯的木箱）和四条腿
    const dark = new THREE.MeshPhysicalMaterial({ color: '#2a150c', roughness: 0.45, clearcoat: 0.5, clearcoatRoughness: 0.3 });
    const BODY_H = 7;
    const body = new THREE.Mesh(new RoundedBoxGeometry(len - 0.6, BODY_H, len - 0.6, 2, 0.3), dark);
    body.position.y = -RAIL_DOWN - BODY_H / 2 + 0.05;
    const legH = -RAIL_DOWN - BODY_H - FLOOR + 0.2;
    const legGeo = new RoundedBoxGeometry(2.6, legH, 2.6, 2, 0.3);
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const leg = new THREE.Mesh(legGeo, dark);
      leg.position.set(sx * (len / 2 - 2.2), FLOOR + legH / 2, sz * (len / 2 - 2.2));
      leg.castShadow = leg.receiveShadow = true;
      sc.add(leg);
    }
    body.castShadow = body.receiveShadow = true;
    sc.add(body);

    const [fc, fn, fr, wc, wn, wr] = await Promise.all([
      loadTex('felt_color_1k.jpg', true, 4, aniso),
      loadTex('felt_normal_1k.jpg', false, 4, aniso),
      loadTex('felt_rough_1k.jpg', false, 4, aniso),
      loadTex('wood_color_1k.jpg', true, 0.09, aniso),
      loadTex('wood_normal_1k.jpg', false, 0.09, aniso),
      loadTex('wood_rough_1k.jpg', false, 0.09, aniso),
    ]);
    Object.assign(feltMat, { map: fc, normalMap: fn, roughnessMap: fr });
    feltMat.normalScale.set(0.9, 0.9);
    Object.assign(wood, { map: wc, normalMap: wn, roughnessMap: wr });
    feltMat.needsUpdate = true;
    wood.needsUpdate = true;
  }

  private buildConsole(aniso: number) {
    const box = new THREE.Mesh(
      new RoundedBoxGeometry(CONSOLE, CONSOLE_H * 2, CONSOLE, 5, 0.26),
      new THREE.MeshPhysicalMaterial({ color: '#0a0b0b', roughness: 0.3, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.04 }),
    );
    box.castShadow = true;
    box.receiveShadow = true;
    this.colliders.push({ pos: new THREE.Vector3(0, CONSOLE_H, 0), half: new THREE.Vector3(CONSOLE / 2, CONSOLE_H, CONSOLE / 2) });

    // 铜包边
    const outer = CONSOLE - 0.36;
    const inner = CONSOLE - 0.62;
    const shape = new THREE.Shape();
    square(shape, outer / 2, 0.3);
    const hole = new THREE.Path();
    square(hole, inner / 2, 0.2);
    shape.holes.push(hole);
    const trim = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2 }),
      new THREE.MeshStandardMaterial({ color: '#c9a35f', metalness: 1, roughness: 0.3 }),
    );
    trim.rotation.x = -Math.PI / 2;
    trim.position.y = CONSOLE_H + 0.005;

    const [c, x] = canvas(1024, 1024);
    this.ctx = x;
    this.tex = colorTex(c, aniso);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(inner, inner),
      new THREE.MeshStandardMaterial({
        map: this.tex,
        emissiveMap: this.tex,
        emissive: new THREE.Color('#ffffff'),
        emissiveIntensity: 0.85,
        roughness: 0.18,
      }),
    );
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = CONSOLE_H + 0.012;
    screen.receiveShadow = true;
    this.scene.add(box, trim, screen);
  }

  /** 中控台屏幕：余牌数、第几局、四边的风，轮到谁那边亮一道金光 */
  drawConsole(info: ConsoleInfo) {
    const key = JSON.stringify(info);
    if (key === this.key) return;
    this.key = key;
    const x = this.ctx;
    const S = 1024;
    const C = S / 2;
    const bg = x.createRadialGradient(C, C, 40, C, C, C * 1.2);
    bg.addColorStop(0, '#0d1814');
    bg.addColorStop(1, '#030605');
    x.fillStyle = bg;
    x.fillRect(0, 0, S, S);
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.strokeStyle = 'rgba(120,230,190,.22)';
    x.lineWidth = 3;
    x.beginPath();
    x.roundRect(40, 40, S - 80, S - 80, 50);
    x.stroke();
    const glow = (color: string, blur: number) => {
      x.shadowColor = color;
      x.shadowBlur = blur;
    };
    glow('rgba(255,190,80,.55)', 14);
    x.fillStyle = '#ffd772';
    x.font = '800 240px "Segoe UI",system-ui,sans-serif';
    x.fillText(String(info.left), C, C - 150);
    glow('rgba(0,0,0,0)', 0);
    x.fillStyle = '#86c9ad';
    x.font = '600 50px "Microsoft YaHei","PingFang SC",sans-serif';
    x.fillText(`余牌 · 第 ${info.handNo} 局`, C, C - 10);
    if (info.jing) {
      x.fillStyle = '#d9c38a';
      x.font = '600 42px "Microsoft YaHei","PingFang SC",sans-serif';
      x.fillText('上精', C - 164, C + 400);
      x.fillText('精', C + 164, C + 400);
    }
    for (let p = 0; p < 4; p++) {
      x.save();
      x.translate(C, C);
      x.rotate([0, -Math.PI / 2, Math.PI, Math.PI / 2][p]);
      if (p === info.turnPos) {
        const g = x.createLinearGradient(-300, 0, 300, 0);
        g.addColorStop(0, 'rgba(255,200,80,0)');
        g.addColorStop(0.5, 'rgba(255,224,130,1)');
        g.addColorStop(1, 'rgba(255,200,80,0)');
        glow('rgba(255,200,90,1)', 30);
        x.fillStyle = g;
        x.fillRect(-300, C - 62, 600, 14);
      }
      const dealer = p === info.dealerPos;
      glow(dealer ? 'rgba(255,90,70,.9)' : p === info.turnPos ? 'rgba(255,220,140,.9)' : 'rgba(0,0,0,0)', 22);
      x.fillStyle = dealer ? '#ff7a66' : p === info.turnPos ? '#fff1c8' : '#5f9e86';
      x.font = 'bold 104px KaiTi,STKaiti,"Kaiti SC",serif';
      x.fillText(info.winds[p], 0, C - 140);
      x.restore();
    }
    glow('rgba(0,0,0,0)', 0);
    this.tex.needsUpdate = true;
  }
}
