import type { Mode } from '../engine/config';

// 博精只下载 V3。上下翻精的扩展包缺失时，三个入口一起回退。
let unavailable = false;
export async function loadAdvisor(mode: Mode) {
  if (mode === 'fanjing' && !unavailable) {
    try {
      return await import('./advisor');
    } catch (error) {
      unavailable = true;
      console.warn('V5.1 加载失败，使用 V3', error);
    }
  }
  return import('./v3');
}
