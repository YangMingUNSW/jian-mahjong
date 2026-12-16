import type { Kind } from '../engine/tiles';

// 牌面图案用 FluffyStuff 的 riichi-mahjong-tiles（公共领域 CC0），来源见 CREDITS.md。
// 原图的白板是空白的，这里画成蓝色双框。2D 界面直接内嵌这些 SVG，3D 牌面也从它们生成贴图。

const files = import.meta.glob('./tiles/*.svg', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const ranks = (suit: string) => Array.from({ length: 9 }, (_, i) => `${suit}${i + 1}`);
/** 顺序和 engine/tiles.ts 的牌种一致：万、条、筒，东南西北，中发白 */
const NAMES = [...ranks('Man'), ...ranks('Sou'), ...ranks('Pin'), 'Ton', 'Nan', 'Shaa', 'Pei', 'Chun', 'Hatsu'];

const HAKU = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400">'
  + '<rect x="62" y="70" width="176" height="260" rx="22" fill="none" stroke="#1f3f94" stroke-width="15"/>'
  + '<rect x="92" y="100" width="116" height="200" rx="10" fill="none" stroke="#1f3f94" stroke-width="6"/></svg>';

export function faceSvg(k: Kind): string {
  return k === 33 ? HAKU : files[`./tiles/${NAMES[k]}.svg`];
}
