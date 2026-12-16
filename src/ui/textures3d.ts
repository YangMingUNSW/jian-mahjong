import * as THREE from 'three/webgpu';
import { KINDS } from '../engine/tiles';
import { faceSvg } from './tileface';

// 代码生成的贴图：牌面（SVG 画上去再算刻字凹凸）、牌身清漆上的细微污渍、骰子、角标。
// 桌布、木纹、环境光是外部素材，在 scene3d.ts 里加载。

export const IVORY = '#f3ecdc';

export function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

/** 颜色贴图（sRGB） */
export function colorTex(c: HTMLCanvasElement, aniso = 1) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = aniso;
  return t;
}

/** 数据贴图（法线等，线性） */
function dataTex(c: HTMLCanvasElement, aniso = 1) {
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = aniso;
  return t;
}

/** 高度图 → 切线空间法线图。高度 0..1，strength 越大越陡 */
function normalMap(h: Float32Array, w: number, ht: number, strength: number, wrap: boolean): HTMLCanvasElement {
  const [c, x] = canvas(w, ht);
  const img = x.createImageData(w, ht);
  const at = (i: number, j: number) => {
    if (wrap) {
      i = (i + w) % w;
      j = (j + ht) % ht;
    } else {
      i = Math.min(w - 1, Math.max(0, i));
      j = Math.min(ht - 1, Math.max(0, j));
    }
    return h[j * w + i];
  };
  for (let j = 0; j < ht; j++) {
    for (let i = 0; i < w; i++) {
      // 画布 y 向下、贴图 v 向上，所以 y 方向的符号相反
      const nx = -(at(i + 1, j) - at(i - 1, j)) * strength;
      const ny = (at(i, j + 1) - at(i, j - 1)) * strength;
      const l = Math.hypot(nx, ny, 1);
      const k = (j * w + i) * 4;
      img.data[k] = (nx / l * 0.5 + 0.5) * 255;
      img.data[k + 1] = (ny / l * 0.5 + 0.5) * 255;
      img.data[k + 2] = (1 / l * 0.5 + 0.5) * 255;
      img.data[k + 3] = 255;
    }
  }
  x.putImageData(img, 0, 0);
  return c;
}

/** 画布的不透明度 → 高度（有墨的地方凹下去） */
function engraveHeight(src: HTMLCanvasElement, blur: number): Float32Array {
  const [c, x] = canvas(src.width, src.height);
  x.filter = `blur(${blur}px)`;
  x.drawImage(src, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  const h = new Float32Array(c.width * c.height);
  for (let i = 0; i < h.length; i++) h[i] = 1 - d[i * 4 + 3] / 255;
  return h;
}

async function svgImage(svg: string, w: number, h: number): Promise<HTMLImageElement> {
  let s = svg.includes('xmlns=') ? svg : svg.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
  s = s.replace('<svg ', `<svg width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" `);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(s)}`;
  await img.decode();
  return img;
}

export interface FaceMaps { map: THREE.Texture; normal: THREE.Texture; rough: THREE.Texture }

/**
 * 34 种牌面：象牙底色 + 图案，另配"刻进去"的法线图和粗糙度图（字比牌面略哑）。
 * 贴图只盖牌面平的那块（faceW × faceH），SVG 的 300×400 对应整张牌（宽 1），所以画得比画布大一圈。
 */
export async function faceMaps(aniso: number, faceW: number, faceH: number): Promise<FaceMaps[]> {
  const W = 512;
  const H = Math.round((W * faceH) / faceW);
  const SW = Math.round(W / faceW);
  const SH = Math.round((SW * 4) / 3);
  return Promise.all(Array.from({ length: KINDS }, async (_, k) => {
    const img = await svgImage(faceSvg(k), SW, SH);
    const [ink, ix] = canvas(W, H);
    ix.drawImage(img, (W - SW) / 2, (H - SH) / 2, SW, SH);
    const [c, x] = canvas(W, H);
    x.fillStyle = IVORY;
    x.fillRect(0, 0, W, H);
    // 刻槽边上一圈淡淡的阴影，墨色显得陷进去
    x.globalAlpha = 0.3;
    x.filter = 'brightness(0) blur(2px)';
    x.drawImage(ink, 1.5, 2.5);
    x.filter = 'none';
    x.globalAlpha = 1;
    x.drawImage(ink, 0, 0);
    const map = colorTex(c, aniso);
    const normal = dataTex(normalMap(engraveHeight(ink, 2.4), W, H, 3.2, false), aniso);
    const [rc, rx] = canvas(W, H);
    rx.fillStyle = '#000';
    rx.fillRect(0, 0, W, H);
    rx.filter = 'blur(1px)';
    rx.drawImage(ink, 0, 0);
    const d = rx.getImageData(0, 0, W, H);
    for (let i = 0; i < W * H; i++) {
      const v = (0.3 + 0.28 * (d.data[i * 4 + 3] / 255)) * 255;
      d.data.set([v, v, v, 255], i * 4);
    }
    rx.putImageData(d, 0, 0);
    return { map, normal, rough: dataTex(rc, aniso) };
  }));
}

/**
 * 牌的磨损贴图（可以平铺）：R 是擦痕，G 是污渍（大片的起伏），B 是细小的斑点。
 * 材质拿它调清漆的粗糙度，反光就不会像塑料那么匀。
 */
export function wearMap() {
  const S = 512;
  const a = valueNoise(S, S, 64, 3);
  const b = valueNoise(S, S, 13, 9);
  const [c, x] = canvas(S, S);
  const img = x.createImageData(S, S);
  let s = 21;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < S * S; i++) {
    const smudge = Math.pow(a[i] * 0.65 + b[i] * 0.35, 2.2);
    const speck = rnd() < 0.004 ? 120 + rnd() * 135 : 0;
    img.data.set([0, smudge * 255, speck, 255], i * 4);
  }
  x.putImageData(img, 0, 0);
  // 擦痕画在红色通道里，越过边的地方从另一边接上
  x.globalCompositeOperation = 'lighter';
  x.lineCap = 'round';
  for (let i = 0; i < 70; i++) {
    const px = rnd() * S;
    const py = rnd() * S;
    const ang = rnd() * Math.PI;
    const l = 14 + rnd() * 90;
    const bend = (rnd() - 0.5) * 14;
    x.strokeStyle = `rgba(255,0,0,${0.12 + rnd() * 0.4})`;
    x.lineWidth = 0.5 + rnd() * 0.9;
    for (const dx of [-S, 0, S]) {
      for (const dy of [-S, 0, S]) {
        x.beginPath();
        x.moveTo(px + dx, py + dy);
        x.quadraticCurveTo(
          px + dx + Math.cos(ang) * l * 0.5 - Math.sin(ang) * bend, py + dy + Math.sin(ang) * l * 0.5 + Math.cos(ang) * bend,
          px + dx + Math.cos(ang) * l, py + dy + Math.sin(ang) * l,
        );
        x.stroke();
      }
    }
  }
  const t = dataTex(c, 8);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

export function badgeTexture(ch: string, color: string) {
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
  x.font = 'bold 72px KaiTi,STKaiti,"Microsoft YaHei",serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(ch, 64, 68);
  return colorTex(c);
}

/** 简单的可平铺值噪声 */
function valueNoise(w: number, h: number, cell: number, seed: number): Float32Array {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const grid = Float32Array.from({ length: gw * gh }, rnd);
  const out = new Float32Array(w * h);
  const sm = (t: number) => t * t * (3 - 2 * t);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const gx = i / cell;
      const gy = j / cell;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const fx = sm(gx - x0);
      const fy = sm(gy - y0);
      const v = (a: number, b: number) => grid[((b + gh) % gh) * gw + ((a + gw) % gw)];
      const top = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * fx;
      const bot = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * fx;
      out[j * w + i] = top + (bot - top) * fy;
    }
  }
  return out;
}

const PIPS: number[][][] = [
  [],
  [[128, 128]],
  [[72, 72], [184, 184]],
  [[66, 66], [128, 128], [190, 190]],
  [[74, 74], [182, 74], [74, 182], [182, 182]],
  [[70, 70], [186, 70], [128, 128], [70, 186], [186, 186]],
  [[76, 62], [180, 62], [76, 128], [180, 128], [76, 194], [180, 194]],
];

/** 骰子一面：颜色贴图和凹坑法线 */
export function dieMaps(v: number) {
  const S = 256;
  const [ink, ix] = canvas(S, S);
  ix.fillStyle = '#000';
  for (const [px, py] of PIPS[v]) {
    ix.beginPath();
    ix.arc(px, py, v === 1 ? 40 : 22, 0, Math.PI * 2);
    ix.fill();
  }
  const [c, x] = canvas(S, S);
  x.fillStyle = '#f8f3e6';
  x.fillRect(0, 0, S, S);
  for (const [px, py] of PIPS[v]) {
    const r = v === 1 ? 40 : 22;
    const g = x.createRadialGradient(px - r * 0.3, py - r * 0.3, r * 0.1, px, py, r);
    const red = v === 1 || v === 4;
    g.addColorStop(0, red ? '#e0393a' : '#3a3a3a');
    g.addColorStop(1, red ? '#8e1215' : '#0d0d0d');
    x.fillStyle = g;
    x.beginPath();
    x.arc(px, py, r, 0, Math.PI * 2);
    x.fill();
  }
  return { map: colorTex(c, 4), normal: dataTex(normalMap(engraveHeight(ink, 3), S, S, 3, false), 4) };
}
