import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

// 只取已完整评测的模型，既不覆盖游戏文件，也不向 Vite 开放训练目录。
const runs = join(process.env.LOCALAPPDATA || homedir(), 'JianMahjongAI', 'runs');
function latest() {
  if (!existsSync(runs)) return;
  return readdirSync(runs).sort().reverse().find(id => {
    if (!/^\d{8}-\d{6}-\d{6}$/.test(id) || (process.argv[2] && process.argv[2] !== id)) return false;
    const status = join(runs, id, 'status.json');
    return existsSync(status) && existsSync(join(runs, id, 'policy.json'))
      && JSON.parse(readFileSync(status, 'utf8')).status === 'done';
  });
}
const name = latest();
if (!name) throw Error('请先在 npm run ai 中完成训练和评估');
const server = await createServer({
  define: { 'import.meta.env.VITE_AI_TRIAL': 'true' },
  server: { host: '127.0.0.1', port: 5278, strictPort: true },
  plugins: [{
    name: 'local-training',
    configureServer(vite) {
      vite.middlewares.use('/training-model.json', (_, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(readFileSync(join(runs, latest() ?? name, 'policy.json')));
      });
    },
  }],
});
await server.listen();
console.log('训练版试玩', name);
server.printUrls();
