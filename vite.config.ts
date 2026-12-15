import { defineConfig } from 'vite';

// base 用相对路径，打包后的 dist/ 放到任何目录都能打开
export default defineConfig({
  base: './',
});
