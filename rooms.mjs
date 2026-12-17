import { preview } from 'vite';
import { readFileSync } from 'node:fs';
import { build } from 'vite';

const port = Number(process.env.ROOM_PORT || 5200);
const serverDir = 'node_modules/.jian-room-' + port;
await build({configFile:false, build:{ssr:'src/room.ts', outDir:serverDir, emptyOutDir:false}});
const { Room } = await import('./' + serverDir + '/room.js');
const html = readFileSync(new URL('./rooms.html',import.meta.url));
const rooms = new Map();
const host = process.env.ROOM_HOST || '127.0.0.1';
const token = () => crypto.randomUUID();
async function handle(req,res,next) {
  if (req.url !== '/room' && req.url !== '/friends') return next();
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Frame-Options','DENY');
  if (req.method === 'GET' && req.url === '/friends') {
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    return res.end(html);
  }
  res.setHeader('Content-Type','application/json');
  try {
    if (req.method !== 'POST' || req.url !== '/room' || req.headers['content-type'] !== 'application/json'
      || req.headers.origin !== 'http://' + req.headers.host || req.headers.host !== host+':'+port) throw Error();
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2048) throw Error();
    }
    const {op,id,key,mode,version,index} = JSON.parse(raw);
    if (op === 'create') {
      if (rooms.size >= 64 || !['bojing','fanjing'].includes(mode)) throw Error();
      const id = token(), key = token();
      rooms.set(id,{room:new Room(key,mode), touched:Date.now()});
      return res.end(JSON.stringify({id,key}));
    }
    const entry = rooms.get(id);
    if (!entry) return res.end(JSON.stringify({error:'房间不存在或已过期'}));
    const {room} = entry;
    if (op === 'join') {
      const key = token();
      room.join(key);
      return res.end(JSON.stringify({id,key}));
    }
    if (typeof key !== 'string') throw Error();
    if (op !== 'state') room.update(key,version,op,index);
    const state = room.view(key);
    if (state.seat >= 0) entry.touched = Date.now();
    res.end(JSON.stringify(state));
  } catch {
    res.writeHead(400);
    res.end(JSON.stringify({error:'房间已满或操作失效，请检查最新牌桌'}));
  }
}
setInterval(() => {
  for (const [id,r] of rooms) if (Date.now()-r.touched > 7200000) rooms.delete(id);
},60000).unref();
// 独立构建，不改动单机 dist 或已发放的包。
const buildOptions = {outDir:'node_modules/.jian-client-' + port, emptyOutDir:false, chunkSizeWarningLimit:2000};
await build({configFile:false, define:{'import.meta.env.VITE_ROOMS':'true'}, build:buildOptions});
await preview({
  configFile:false, build:buildOptions, preview:{host, port, strictPort:true, cors:false},
  plugins:[{name:'friends',configurePreviewServer(server) {
    server.middlewares.use(handle);
  }}],
});
console.log('吉安麻将四人房 http://'+host+':'+port+'/');
