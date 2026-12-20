// 每个进程保留自己的向听缓存。stdin 收任务，stdout 回长度、JSON 摘要和定长 float32 行。
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const { simulate, FEATURES, MAX_ACTIONS, predict } = require(process.argv[2]);
const stride = 2 + MAX_ACTIONS * FEATURES;

createInterface({ input: process.stdin }).on('line', line => {
  const { jobs, policy, probe } = JSON.parse(line);
  const model = policy ? JSON.parse(fs.readFileSync(policy, 'utf8')) : null;
  const results = [];
  const rows = [];
  for (const [seed, mode, seat] of jobs) {
    const { samples, ...result } = simulate(seed, mode, seat, model);
    results.push(result);
    rows.push(...samples);
  }
  const data = new Float32Array(rows.length * stride);
  rows.forEach(({ label, x }, i) => {
    if (label < 0 || label >= x.length || x.length > MAX_ACTIONS) throw Error('非法弃牌标签');
    data[i * stride] = label;
    data[i * stride + 1] = x.length;
    x.forEach((v, k) => data.set(v, i * stride + 2 + k * FEATURES));
  });
  const header = { results, bytes: data.byteLength, FEATURES, MAX_ACTIONS };
  if (probe) header.probe = probe.map(x => predict(model, x));
  process.stdout.write(JSON.stringify(header) + '\n');
  if (data.length) process.stdout.write(Buffer.from(data.buffer));
});
