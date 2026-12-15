import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // three.js 本身就有 600 多 KB（压缩后 160 KB 左右），不用拆
  build: { chunkSizeWarningLimit: 900 },
});
