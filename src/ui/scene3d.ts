import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { canvas, colorTex, feltMaps, woodMap } from './textures3d';

// 房间和牌桌：暗色房间里一盏暖色吊灯照着牌桌；绒布台面、红木桌边、钢琴漆中控台。
// 另外搭一个只用来算反射的"环境房间"，让亮面的牌能映出灯和窗。

export const FELT = 14.4;
export const CONSOLE = 5.4;
export const CONSOLE_H = 0.34;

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

function environment(renderer: THREE.WebGLRenderer) {
  const env = new THREE.Scene();
  const basic = (hex: string, k: number, side: THREE.Side = THREE.FrontSide) =>
    new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), side });
  const room = new THREE.Mesh(new THREE.BoxGeometry(90, 44, 90), basic('#1c1612', 1, THREE.BackSide));
  room.position.y = 14;
  env.add(room);
  const lamp = new THREE.Mesh(new THREE.CircleGeometry(6, 48), basic('#ffd7a3', 7));
  lamp.rotation.x = Math.PI / 2;
  lamp.position.set(0, 30, 3);
  env.add(lamp);
  for (const sx of [-1, 1]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(16, 9), basic('#dce6ff', 2.4));
    p.position.set(sx * 42, 13, -8);
    p.lookAt(0, 6, 0);
    env.add(p);
  }
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(60, 4.5), basic('#ffe2bd', 1.8));
  strip.position.set(0, 15, -44);
  env.add(strip);
  const front = new THREE.Mesh(new THREE.PlaneGeometry(40, 10), basic('#ffe9cf', 0.9));
  front.position.set(0, 16, 44);
  front.rotation.y = Math.PI;
  env.add(front);
  const bounce = new THREE.Mesh(new THREE.PlaneGeometry(36, 36), basic('#14402f', 0.9));
  bounce.rotation.x = -Math.PI / 2;
  bounce.position.y = -0.6;
  env.add(bounce);
  const pm = new THREE.PMREMGenerator(renderer);
  const tex = pm.fromScene(env, 0.025).texture;
  pm.dispose();
  return tex;
}

export class Room {
  readonly spot: THREE.SpotLight;
  /** 骰子要碰的东西（中控台、桌边） */
  readonly colliders: Box[] = [];
  private ctx!: CanvasRenderingContext2D;
  private tex!: THREE.CanvasTexture;
  private key = '';

  constructor(private scene: THREE.Scene, renderer: THREE.WebGLRenderer, aniso: number) {
    scene.background = new THREE.Color('#0b0806');
    scene.fog = new THREE.Fog('#0b0806', 48, 95);
    scene.environment = environment(renderer);
    scene.environmentIntensity = 0.5;

    const spot = new THREE.SpotLight('#ffe2bd', 2900, 0, 0.6, 0.78, 2);
    spot.position.set(0, 33, 4);
    spot.target.position.set(0, 0, 0.5);
    spot.castShadow = true;
    spot.shadow.mapSize.set(4096, 4096);
    spot.shadow.camera.near = 18;
    spot.shadow.camera.far = 50;
    spot.shadow.bias = -0.00015;
    spot.shadow.normalBias = 0.025;
    spot.shadow.radius = 5;
    scene.add(spot, spot.target);
    this.spot = spot;
    scene.add(new THREE.HemisphereLight('#fff2dd', '#1c5a42', 0.32));
    const fill = new THREE.DirectionalLight('#ffe6c8', 0.42);
    fill.position.set(0, 15, 27);
    const rim = new THREE.DirectionalLight('#a9c6ff', 0.5);
    rim.position.set(-7, 11, -25);
    scene.add(fill, rim);

    this.buildTable(aniso);
    this.buildConsole(aniso);
  }

  private buildTable(aniso: number) {
    const sc = this.scene;
    const f = feltMaps(aniso);
    const felt = new THREE.Mesh(
      new THREE.PlaneGeometry(FELT * 2, FELT * 2),
      new THREE.MeshStandardMaterial({
        map: f.map,
        normalMap: f.normal,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.9,
      }),
    );
    felt.rotation.x = -Math.PI / 2;
    felt.receiveShadow = true;
    sc.add(felt);

    const wood = new THREE.MeshStandardMaterial({ map: woodMap(aniso), roughness: 0.3 });
    const RW = 1.6;
    const len = (FELT + RW) * 2;
    for (let i = 0; i < 4; i++) {
      const rail = new THREE.Mesh(new RoundedBoxGeometry(len, 1.1, RW, 5, 0.42), wood);
      const a = (i * Math.PI) / 2;
      const d = FELT + RW / 2;
      rail.position.set(Math.sin(a) * d, 0.3, Math.cos(a) * d);
      rail.rotation.y = a;
      rail.castShadow = true;
      rail.receiveShadow = true;
      sc.add(rail);
      this.colliders.push({
        pos: new THREE.Vector3(Math.sin(a) * (d + 0.5), 2, Math.cos(a) * (d + 0.5)),
        half: i % 2 ? new THREE.Vector3(RW / 2 + 0.5, 3, len / 2) : new THREE.Vector3(len / 2, 3, RW / 2 + 0.5),
      });
    }
    // 桌裙和地板
    const apron = new THREE.Mesh(new THREE.BoxGeometry(len, 2.6, len), wood);
    apron.position.y = -1.5;
    apron.receiveShadow = true;
    sc.add(apron);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(300, 300),
      new THREE.MeshStandardMaterial({ color: '#1d140d', roughness: 0.75 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -9;
    floor.receiveShadow = true;
    sc.add(floor);
  }

  private buildConsole(aniso: number) {
    const box = new THREE.Mesh(
      new RoundedBoxGeometry(CONSOLE, CONSOLE_H * 2, CONSOLE, 5, 0.26),
      new THREE.MeshStandardMaterial({ color: '#0a0c0b', roughness: 0.16, metalness: 0.2 }),
    );
    box.castShadow = true;
    box.receiveShadow = true;
    this.colliders.push({ pos: new THREE.Vector3(0, CONSOLE_H, 0), half: new THREE.Vector3(CONSOLE / 2, CONSOLE_H, CONSOLE / 2) });

    // 金色包边
    const outer = CONSOLE - 0.36;
    const inner = CONSOLE - 0.62;
    const rr = (s: THREE.Shape | THREE.Path, w: number, r: number) => {
      const h = w / 2;
      s.moveTo(-h + r, -h);
      s.lineTo(h - r, -h);
      s.quadraticCurveTo(h, -h, h, -h + r);
      s.lineTo(h, h - r);
      s.quadraticCurveTo(h, h, h - r, h);
      s.lineTo(-h + r, h);
      s.quadraticCurveTo(-h, h, -h, h - r);
      s.lineTo(-h, -h + r);
      s.quadraticCurveTo(-h, -h, -h + r, -h);
    };
    const shape = new THREE.Shape();
    rr(shape, outer, 0.3);
    const hole = new THREE.Path();
    rr(hole, inner, 0.2);
    shape.holes.push(hole);
    const trim = new THREE.Mesh(
      new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2 }),
      new THREE.MeshStandardMaterial({ color: '#b38c48', metalness: 1, roughness: 0.42 }),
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
    glow('rgba(255,190,80,.9)', 28);
    x.fillStyle = '#ffd772';
    x.font = '800 220px "Segoe UI",system-ui,sans-serif';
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
