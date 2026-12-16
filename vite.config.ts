import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  // three.js 的 WebGPU 渲染器和节点系统加起来 1.5 MB 左右（压缩后 400 KB 左右），不用拆
  build: { chunkSizeWarningLimit: 2000 },
});
