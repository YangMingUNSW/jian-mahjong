import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const base = join(process.env.LOCALAPPDATA || homedir(), 'JianMahjongAI', 'venv');
const python = process.platform === 'win32' ? join(base, 'Scripts', 'python.exe') : join(base, 'bin', 'python');
if (!existsSync(python)) {
  console.error('请先按 training/README.md 配置独立 Python 环境。');
  process.exit(1);
}
const select = process.argv[2] === 'select';
const result = spawnSync(python, ['-B', select ? 'training/select_v4.py' : 'training/night.py', ...process.argv.slice(select ? 3 : 2)],
  {stdio:'inherit', env:{...process.env, PYTHONUTF8:'1'}});
process.exitCode = result.status ?? 1;
