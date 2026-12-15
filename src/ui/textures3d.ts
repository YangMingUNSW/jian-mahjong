import * as THREE from 'three';
import { KINDS } from '../engine/tiles';
import { faceSvg } from './tileface';

// 3D 场景用到的贴图全部在这里用代码画：牌面和刻字的凹凸、绒布、木纹、骰子。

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
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    svg.replace('<svg ', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet" `),
  )}`;
  await img.decode();
  return img;
}

export interface FaceMaps { map: THREE.Texture; normal: THREE.Texture }

/** 34 种牌面：象牙底色 + 图案，另配一张"刻进去"的法线图 */
export async function faceMaps(aniso: number): Promise<FaceMaps[]> {
  const W = 384;
  const H = 540;
  return Promise.all(Array.from({ length: KINDS }, async (_, k) => {
    const img = await svgImage(faceSvg(k), W, H);
    const [ink, ix] = canvas(W, H);
    ix.drawImage(img, 0, 0, W, H);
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
    const normal = dataTex(normalMap(engraveHeight(ink, 2.2), W, H, 2.6, false), aniso);
    return { map, normal };
  }));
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

/** 绒布：底色（中间亮、四周暗、金线描边）和平铺的绒毛法线 */
export function feltMaps(aniso: number) {
  const S = 2048;
  const [c, x] = canvas(S, S);
  const g = x.createRadialGradient(S / 2, S / 2, 60, S / 2, S / 2, S * 0.74);
  g.addColorStop(0, '#2c8a66');
  g.addColorStop(0.6, '#1c6a4e');
  g.addColorStop(1, '#0d3a2a');
  x.fillStyle = g;
  x.fillRect(0, 0, S, S);
  const n = valueNoise(256, 256, 16, 7);
  const [nc, nx] = canvas(256, 256);
  const ni = nx.createImageData(256, 256);
  for (let i = 0; i < n.length; i++) {
    const v = n[i] * 255;
    ni.data.set([v, v, v, 255], i * 4);
  }
  nx.putImageData(ni, 0, 0);
  x.globalAlpha = 0.07;
  x.globalCompositeOperation = 'overlay';
  x.drawImage(nc, 0, 0, S, S);
  x.globalCompositeOperation = 'source-over';
  x.globalAlpha = 1;
  // 金线双边框，四角各一个菱形
  const line = (inset: number, w: number, a: number) => {
    x.strokeStyle = `rgba(232,196,120,${a})`;
    x.lineWidth = w;
    x.strokeRect(inset, inset, S - inset * 2, S - inset * 2);
  };
  line(92, 7, 0.32);
  line(116, 2.5, 0.22);
  x.fillStyle = 'rgba(232,196,120,.3)';
  for (const [px, py] of [[104, 104], [S - 104, 104], [104, S - 104], [S - 104, S - 104]]) {
    x.beginPath();
    x.moveTo(px, py - 22);
    x.lineTo(px + 22, py);
    x.lineTo(px, py + 22);
    x.lineTo(px - 22, py);
    x.closePath();
    x.fill();
  }
  const map = colorTex(c, aniso);

  // 绒毛：很多随机短线叠起来，模糊一下当高度
  const F = 512;
  const [, fx] = canvas(F, F);
  fx.fillStyle = '#000';
  fx.fillRect(0, 0, F, F);
  fx.lineCap = 'round';
  let s = 11;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 9000; i++) {
    const px = rnd() * F;
    const py = rnd() * F;
    const a = rnd() * Math.PI * 2;
    const l = 3 + rnd() * 9;
    fx.strokeStyle = `rgba(255,255,255,${0.05 + rnd() * 0.12})`;
    fx.lineWidth = 0.6 + rnd() * 0.8;
    for (const ox of [-F, 0, F]) {
      for (const oy of [-F, 0, F]) {
        fx.beginPath();
        fx.moveTo(px + ox, py + oy);
        fx.lineTo(px + ox + Math.cos(a) * l, py + oy + Math.sin(a) * l);
        fx.stroke();
      }
    }
  }
  const d = fx.getImageData(0, 0, F, F).data;
  const h = new Float32Array(F * F);
  for (let i = 0; i < h.length; i++) h[i] = d[i * 4] / 255;
  const normal = dataTex(normalMap(h, F, F, 1.6, true), aniso);
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.repeat.set(14, 14);
  return { map, normal };
}

/** 红木木纹：沿长边方向的弯曲纹理 */
export function woodMap(aniso: number) {
  const W = 2048;
  const H = 256;
  const [c, x] = canvas(W, H);
  x.fillStyle = '#4b2412';
  x.fillRect(0, 0, W, H);
  let s = 5;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 260; i++) {
    const dark = rnd() < 0.6;
    x.strokeStyle = dark ? `rgba(24,8,2,${0.12 + rnd() * 0.3})` : `rgba(150,82,44,${0.08 + rnd() * 0.2})`;
    x.lineWidth = 0.5 + rnd() * 2.6;
    const y0 = rnd() * H;
    const f1 = 120 + rnd() * 260;
    const f2 = 30 + rnd() * 60;
    const a1 = 3 + rnd() * 7;
    const ph = rnd() * 9;
    x.beginPath();
    for (let px = 0; px <= W; px += 8) {
      x.lineTo(px, y0 + Math.sin(px / f1 + ph) * a1 + Math.sin(px / f2 + ph * 2) * 0.8);
    }
    x.stroke();
  }
  // 几个木疖
  for (let i = 0; i < 5; i++) {
    const px = rnd() * W;
    const py = rnd() * H;
    const g = x.createRadialGradient(px, py, 1, px, py, 18 + rnd() * 14);
    g.addColorStop(0, 'rgba(20,6,2,.55)');
    g.addColorStop(1, 'rgba(20,6,2,0)');
    x.fillStyle = g;
    x.beginPath();
    x.ellipse(px, py, 40, 12, 0, 0, Math.PI * 2);
    x.fill();
  }
  return colorTex(c, aniso);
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
