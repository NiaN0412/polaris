import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { extname, join, normalize, relative, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  indexStation, loadStation, validateStation,
  type EdgeState, type RawStation, type Station, type StationIndex,
} from '@polaris/core';
import { openDb } from './db.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const PORT = Number(process.env.PORT ?? 8787);
/** 編輯器存檔的位置；不存在時先讀示意資料。 */
const WORK_FILE = resolve(ROOT, process.env.STATION_FILE ?? 'data/station.json');
const SAMPLE_FILE = resolve(ROOT, 'data/station.sample.json');
const PLANS_DIR = resolve(ROOT, 'data/plans');
const BACKUP_DIR = resolve(ROOT, 'data/backups');
const DB_FILE = resolve(ROOT, process.env.DB_FILE ?? 'data/polaris.db');
const WEB_DIST = resolve(ROOT, 'apps/web/dist');
/** 設定後，寫入（存地圖、傳底圖）一律要帶 x-editor-token；未設定則只允許本機直接連線。 */
const EDITOR_TOKEN = process.env.EDITOR_TOKEN ?? '';

// ---------- 資料 ----------
const sourceFile = existsSync(WORK_FILE) ? WORK_FILE : SAMPLE_FILE;
let station: Station = loadStation(JSON.parse(readFileSync(sourceFile, 'utf8')) as RawStation);
let idx: StationIndex = indexStation(station);
const startupErrors = validateStation(station).filter(i => i.level === 'error');
if (startupErrors.length) {
  console.error(`站點資料有 ${startupErrors.length} 個錯誤，請先執行 npm run validate`);
  for (const e of startupErrors) console.error('  ✗', e.msg);
  process.exit(1);
}
const db = openDb(DB_FILE);

// ---------- 權限 ----------
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * 能不能寫入。注意 cloudflared 也是從本機連進來的，所以「本機」必須同時沒有代理標頭；
 * Cloudflare 一定會加上 cf-connecting-ip，外部使用者無法拿掉。
 */
function canWrite(req: IncomingMessage): boolean {
  if (EDITOR_TOKEN) {
    const got = Buffer.from(String(req.headers['x-editor-token'] ?? ''));
    const want = Buffer.from(EDITOR_TOKEN);
    return got.length === want.length && timingSafeEqual(got, want);
  }
  const proxied = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['cf-ray'];
  if (proxied || !LOOPBACK.has(req.socket.remoteAddress ?? '')) return false;
  // 經過 Vite 開發代理時，真正的來源在 x-polaris-client（Vite 會覆寫，使用者偽造不了）
  const via = req.headers['x-polaris-client'];
  return via === undefined || LOOPBACK.has(String(via));
}

// ---------- HTTP ----------
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
};

function json(res: ServerResponse, code: number, body: unknown) {
  const data = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

class TooLarge extends Error {}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new TooLarge();
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage, limit = 16_384): Promise<Record<string, unknown>> {
  const buf = await readBody(req, limit);
  try { return JSON.parse(buf.toString('utf8') || '{}'); } catch { return {}; }
}

/** 先寫暫存檔再改名，避免寫到一半當機留下壞檔。 */
function writeAtomic(file: string, data: string | Buffer) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function sendFile(res: ServerResponse, file: string, cache: string) {
  res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': cache });
  createReadStream(file).pipe(res);
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (!existsSync(WEB_DIST)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('前端尚未建置。開發時請開 Vite（npm run dev），或先執行 npm run build。');
    return;
  }
  let path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  if (path === '/editor' || path === '/editor/') path = '/editor.html';
  let file = normalize(join(WEB_DIST, path));
  if (!file.startsWith(WEB_DIST) || !existsSync(file) || statSync(file).isDirectory()) {
    file = join(WEB_DIST, 'index.html');      // SPA fallback
  }
  sendFile(res, file, file.includes(join(WEB_DIST, 'assets')) ? 'public, max-age=31536000, immutable' : 'no-cache');
}

const PLAN_NAME = /^[\w-]{1,60}\.(png|jpe?g|webp)$/i;

/** 收到編輯器送來的完整地圖：驗證 → 備份舊檔 → 寫入 → 熱替換 → 通知所有客戶端。 */
async function saveStation(req: IncomingMessage, res: ServerResponse) {
  const body = await readJson(req, 5 * 1024 * 1024);
  const raw = body.station as RawStation | undefined;
  if (!raw || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || !Array.isArray(raw.floors) || !raw.meta) {
    return json(res, 400, { error: '格式不對：需要 { station: { meta, floors, nodes, edges } }' });
  }
  let next: Station;
  try { next = loadStation(raw); } catch { return json(res, 400, { error: '無法解析地圖資料' }); }
  const issues = validateStation(next);
  if (issues.some(i => i.level === 'error')) return json(res, 422, { error: '資料有錯誤，未儲存', issues });

  next = { ...next, meta: { ...next.meta, updatedAt: new Date().toISOString() } };
  if (existsSync(WORK_FILE)) {
    mkdirSync(BACKUP_DIR, { recursive: true });
    copyFileSync(WORK_FILE, join(BACKUP_DIR, `station-${stamp()}.json`));
  }
  writeAtomic(WORK_FILE, JSON.stringify(next, null, 2) + '\n');
  station = next;
  idx = indexStation(next);
  broadcast({ t: 'station', updatedAt: next.meta.updatedAt });
  console.log(`地圖已更新：${next.nodes.length} 節點 / ${next.edges.length} 邊`);
  return json(res, 200, { ok: true, updatedAt: next.meta.updatedAt, warnings: issues.length });
}

async function uploadPlan(req: IncomingMessage, res: ServerResponse, name: string) {
  if (!PLAN_NAME.test(name)) return json(res, 400, { error: '檔名只能用英數字、- 和 _，副檔名 png/jpg/webp' });
  const type = String(req.headers['content-type'] ?? '');
  if (!/^image\/(png|jpeg|webp)$/.test(type)) return json(res, 415, { error: '只接受 png、jpg、webp 圖片' });
  const buf = await readBody(req, 25 * 1024 * 1024);
  mkdirSync(PLANS_DIR, { recursive: true });
  writeAtomic(join(PLANS_DIR, name), buf);
  return json(res, 200, { ok: true, file: name, bytes: buf.length });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/api/health') {
      return json(res, 200, { ok: true, station: station.meta, nodes: station.nodes.length, edges: station.edges.length });
    }
    if (req.method === 'GET' && p === '/api/station') {
      return json(res, 200, { station, states: db.edgeStates(), serverTime: Date.now() / 1000 });
    }
    if (req.method === 'GET' && p === '/api/editor') {
      return json(res, 200, { canWrite: canWrite(req), tokenRequired: !!EDITOR_TOKEN, file: relative(ROOT, WORK_FILE).replaceAll('\\', '/') });
    }
    if (req.method === 'PUT' && p === '/api/station') {
      if (!canWrite(req)) return json(res, 403, { error: '沒有寫入權限' });
      return await saveStation(req, res);
    }
    if (p.startsWith('/api/plans/')) {
      const name = decodeURIComponent(p.slice('/api/plans/'.length));
      // 底圖可能有著作權，只給編輯者看，不經 tunnel 公開
      if (!canWrite(req)) return json(res, 403, { error: '沒有權限' });
      if (req.method === 'PUT') return await uploadPlan(req, res, name);
      if (req.method === 'GET' && PLAN_NAME.test(name) && existsSync(join(PLANS_DIR, name))) {
        return sendFile(res, join(PLANS_DIR, name), 'private, no-cache');
      }
      return json(res, 404, { error: 'not found' });
    }
    if (req.method === 'POST' && p === '/api/edge') {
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
    if (p.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
    res.writeHead(405).end();
  } catch (e) {
    if (e instanceof TooLarge) return json(res, 413, { error: '資料太大' });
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
  console.log(`Polaris server：http://localhost:${PORT}（編輯器：/editor）`);
  console.log(`站點：${station.meta.name}（${station.nodes.length} 節點 / ${station.edges.length} 邊），來源 ${sourceFile.slice(ROOT.length + 1)}`);
  console.log(EDITOR_TOKEN ? '寫入權限：需要 EDITOR_TOKEN' : '寫入權限：僅限本機直接連線（tunnel 進來的一律唯讀）');
});

const shutdown = () => { server.close(); db.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
