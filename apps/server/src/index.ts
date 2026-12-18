import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { indexStation, loadStation, validateStation, type EdgeState, type RawStation } from '@polaris/core';
import { openDb } from './db.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const PORT = Number(process.env.PORT ?? 8787);
const STATION_FILE = resolve(ROOT, process.env.STATION_FILE ?? 'data/station.sample.json');
const DB_FILE = resolve(ROOT, process.env.DB_FILE ?? 'data/polaris.db');
const WEB_DIST = resolve(ROOT, 'apps/web/dist');

// ---------- 資料 ----------
const station = loadStation(JSON.parse(readFileSync(STATION_FILE, 'utf8')) as RawStation);
const idx = indexStation(station);
const errors = validateStation(station).filter(i => i.level === 'error');
if (errors.length) {
  console.error(`站點資料有 ${errors.length} 個錯誤，請先執行 npm run validate`);
  for (const e of errors) console.error('  ✗', e.msg);
  process.exit(1);
}
const db = openDb(DB_FILE);

// ---------- HTTP ----------
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

function json(res: ServerResponse, code: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

async function readJson(req: IncomingMessage, limit = 16_384): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (!existsSync(WEB_DIST)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('前端尚未建置。開發時請開 Vite（npm run dev），或先執行 npm run build。');
    return;
  }
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  let file = normalize(join(WEB_DIST, path));
  if (!file.startsWith(WEB_DIST) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(WEB_DIST, 'index.html');      // SPA fallback
  }
  const immutable = file.includes(`${join(WEB_DIST, 'assets')}`);
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return json(res, 200, { ok: true, station: station.meta, nodes: station.nodes.length, edges: station.edges.length });
    }
    if (req.method === 'GET' && url.pathname === '/api/station') {
      return json(res, 200, { station, states: db.edgeStates(), serverTime: Date.now() / 1000 });
    }
    if (req.method === 'POST' && url.pathname === '/api/edge') {
      // TODO(Phase 4)：身分、多人回報門檻、施工起訖時間
      const { id, action } = await readJson(req);
      if (typeof id !== 'string' || !idx.edges.has(id) || !['close', 'open', 'verify'].includes(action as string)) {
        return json(res, 400, { error: 'bad request' });
      }
      const prev = db.edgeStates()[id];
      const now = Date.now() / 1000;
      const next: EdgeState = action === 'close'
        ? { status: 'closed', verifiedAt: prev?.verifiedAt ?? now }
        : { status: 'open', verifiedAt: now };
      db.setEdgeState(id, next);
      broadcast({ t: 'edge', id, action, ...next });
      return json(res, 200, { ok: true });
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
    res.writeHead(405).end();
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'internal error' });
  }
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16_384 });
const clients = new Set<WebSocket>();

function broadcast(msg: object) {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(data);
}

wss.on('connection', ws => {
  clients.add(ws);
  ws.send(JSON.stringify({ t: 'welcome', serverTime: Date.now() / 1000 }));
  ws.on('message', raw => {
    let msg: { t?: string };
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (msg.t === 'ping') ws.send(JSON.stringify({ t: 'pong' }));
    // TODO(Phase 3)：房間 join / update / leave，存進 SQLite
  });
  ws.on('close', () => clients.delete(ws));
});

// 保持連線：反向代理（Cloudflare 等）會切斷閒置的 WebSocket
setInterval(() => broadcast({ t: 'tick' }), 25_000).unref();

server.listen(PORT, () => {
  console.log(`Polaris server：http://localhost:${PORT}`);
  console.log(`站點：${station.meta.name}（${station.nodes.length} 節點 / ${station.edges.length} 邊）`);
});

const shutdown = () => { server.close(); db.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
