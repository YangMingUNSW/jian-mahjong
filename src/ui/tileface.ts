import { Kind, rankOf, suitOf } from '../engine/tiles';

// 牌面是代码画的 SVG（60 × 80）

const RED = '#c0392b';
const GREEN = '#1e7b45';
const BLUE = '#1f4e8c';
const INK = '#1d1d1d';
const FONT = "KaiTi,STKaiti,'Kaiti SC','Noto Serif SC','Songti SC',serif";
const NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

const text = (s: string, x: number, y: number, size: number, color: string) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" text-anchor="middle" font-family="${FONT}" font-weight="700">${s}</text>`;

function coin(x: number, y: number, r: number, color: string): string {
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${color}" stroke-width="${r * 0.3}"/>`
    + `<circle cx="${x}" cy="${y}" r="${r * 0.5}" fill="${color}"/>`
    + `<circle cx="${x}" cy="${y}" r="${r * 0.17}" fill="#fff"/>`;
}

const PIN: [number, number][][] = [
  [],
  [[30, 40]],
  [[30, 22], [30, 58]],
  [[15, 17], [30, 40], [45, 63]],
  [[17, 22], [43, 22], [17, 58], [43, 58]],
  [[16, 18], [44, 18], [30, 40], [16, 62], [44, 62]],
  [[18, 14], [42, 14], [18, 40], [42, 40], [18, 66], [42, 66]],
  [[12, 11], [30, 19], [48, 27], [18, 48], [42, 48], [18, 68], [42, 68]],
  [[18, 11], [42, 11], [18, 30], [42, 30], [18, 50], [42, 50], [18, 69], [42, 69]],
  [[13, 15], [30, 15], [47, 15], [13, 40], [30, 40], [47, 40], [13, 65], [30, 65], [47, 65]],
];
const PIN_R = [0, 18, 11, 10, 10, 9, 9, 7.5, 8, 8];

function pinColor(r: number, i: number): string {
  switch (r) {
    case 1: return RED;
    case 2: return [GREEN, BLUE][i];
    case 3: return [BLUE, RED, GREEN][i];
    case 4: return [BLUE, GREEN, GREEN, BLUE][i];
    case 5: return i === 2 ? RED : [BLUE, GREEN, GREEN, BLUE, BLUE][i];
    case 6: return i < 2 ? GREEN : RED;
    case 7: return i < 3 ? GREEN : RED;
    case 8: return BLUE;
    default: return [BLUE, RED, GREEN][Math.floor(i / 3)];
  }
}

function pin(r: number): string {
  let s = PIN[r].map(([x, y], i) => coin(x, y, PIN_R[r], pinColor(r, i))).join('');
  if (r === 1) s = `<circle cx="30" cy="40" r="24" fill="none" stroke="${GREEN}" stroke-width="2.5"/>` + s;
  return s;
}

function stick(x: number, y: number, h: number, color: string): string {
  return `<rect x="${x - 3.6}" y="${y - h / 2}" width="7.2" height="${h}" rx="3.4" fill="${color}"/>`
    + `<rect x="${x - 3.6}" y="${y - 1}" width="7.2" height="2" fill="#0a3d22" opacity=".55"/>`
    + `<rect x="${x - 1}" y="${y - h / 2 + 2}" width="1.6" height="${h - 4}" fill="#fff" opacity=".35"/>`;
}

const SOU: [number, number, number?][][] = [
  [],
  [],
  [[30, 22], [30, 58]],
  [[30, 20], [17, 58], [43, 58]],
  [[18, 22], [42, 22], [18, 58], [42, 58]],
  [[15, 20], [45, 20], [30, 40, 1], [15, 60], [45, 60]],
  [[14, 22], [30, 22], [46, 22], [14, 58], [30, 58], [46, 58]],
  [[30, 13, 1], [14, 40], [30, 40], [46, 40], [14, 66], [30, 66], [46, 66]],
  [[12, 22], [24, 22], [36, 22], [48, 22], [12, 58], [24, 58], [36, 58], [48, 58]],
  [[14, 14], [30, 14, 1], [46, 14], [14, 40], [30, 40, 1], [46, 40], [14, 66], [30, 66, 1], [46, 66]],
];

function sou(r: number): string {
  if (r === 1) {
    // 幺鸡：画一只简单的小鸟
    return `<path d="M14 62 Q8 44 20 38 L22 40 Q14 48 18 60 Z" fill="${GREEN}"/>`
      + `<ellipse cx="32" cy="48" rx="13" ry="16" fill="${GREEN}"/>`
      + `<ellipse cx="34" cy="50" rx="7" ry="10" fill="#7fd08f"/>`
      + `<circle cx="38" cy="25" r="8" fill="${RED}"/>`
      + `<circle cx="40" cy="23" r="1.8" fill="#fff"/>`
      + `<path d="M45 25 L53 27 L45 29 Z" fill="#e0a800"/>`
      + `<path d="M28 64 L26 72 M34 64 L36 72" stroke="${RED}" stroke-width="2.2"/>`;
  }
  const h = r >= 7 ? 17 : 19;
  return SOU[r].map(([x, y, red]) => stick(x, y, h, red ? RED : GREEN)).join('');
}

function honor(k: Kind): string {
  switch (k) {
    case 27: return text('東', 30, 54, 42, INK);
    case 28: return text('南', 30, 54, 42, INK);
    case 29: return text('西', 30, 54, 42, INK);
    case 30: return text('北', 30, 54, 42, INK);
    case 31: return text('中', 30, 56, 48, RED);
    case 32: return text('發', 30, 55, 44, GREEN);
    default:
      return `<rect x="13" y="15" width="34" height="50" rx="4" fill="none" stroke="${BLUE}" stroke-width="3.2"/>`
        + `<rect x="19" y="21" width="22" height="38" rx="2" fill="none" stroke="${BLUE}" stroke-width="1.4"/>`;
  }
}

const cache = new Map<Kind, string>();

export function faceSvg(k: Kind): string {
  let s = cache.get(k);
  if (s) return s;
  let body: string;
  if (k >= 27) body = honor(k);
  else {
    const r = rankOf(k);
    const suit = suitOf(k);
    if (suit === 0) body = text(NUM[r - 1], 30, 33, 26, INK) + text('萬', 30, 70, 31, RED);
    else if (suit === 1) body = sou(r);
    else body = pin(r);
  }
  s = `<svg viewBox="0 0 60 80" aria-hidden="true">${body}</svg>`;
  cache.set(k, s);
  return s;
}
