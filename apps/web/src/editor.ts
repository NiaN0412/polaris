import './style.css';
import './editor.css';
import {
  calibratePlan, edgeId, loadStation, planToWorld, suggestDist, validateStation, worldToPlan,
  type EdgeType, type FloorDef, type FloorPlan, type Issue, type NodeKind, type RawStation,
  type Station, type StationEdge, type StationNode,
} from '@polaris/core';

// ======================================================================
// 常數
// ======================================================================
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const KIND_LABEL: Record<NodeKind, string> = {
  junction: '路口／轉角', exit: '出入口', gate: '閘門', elevator: '電梯口', stairs: '樓梯口',
  escalator: '手扶梯口', shop: '店家', sign: '指示牌', platform: '月台', poi: '地標',
};
const KIND_COLOR: Record<NodeKind, string> = {
  junction: '#8a9bb4', exit: '#2fcf8a', gate: '#c77dff', elevator: '#4dd0a1', stairs: '#ff8a65',
  escalator: '#ffd54f', shop: '#4aa3ff', sign: '#cfe0f5', platform: '#b388ff', poi: '#4aa3ff',
};
const TYPE_LABEL: Record<EdgeType, string> = { walk: '平路', stairs: '樓梯', escalator: '手扶梯', elevator: '電梯', gate: '閘門' };
const TYPE_COLOR: Record<EdgeType, string> = { walk: '#8a9bb4', stairs: '#ff8a65', escalator: '#ffd54f', elevator: '#4dd0a1', gate: '#c77dff' };
const AREA_LABEL: Record<string, string> = {
  free: '非付費區', 'paid:TRA': '台鐵付費區', 'paid:MRT': '北捷付費區', 'paid:THSR': '高鐵付費區', 'paid:A1': '機捷付費區',
};
const AREA_COLOR: Record<string, string> = {
  free: '#e6edf7', 'paid:TRA': '#ff7a90', 'paid:MRT': '#6fa8ff', 'paid:THSR': '#ffb74d', 'paid:A1': '#b388ff',
};
const HINT = {
  select: '點選節點或邊來編輯；拖曳節點可移動；拖曳空白處或按住右鍵可平移；滾輪縮放。',
  node: '點空白處新增節點（座標自動對齊 0.5 公尺），新節點會沿用附近節點的區域。',
  edge: '依序點節點連線，可以一路連下去；點空白處會新增路口並連過去。要接樓梯、電梯：點完這層的節點後切換樓層再點另一端。Esc 結束。',
  plan: '拖曳可移動底圖。先在右側載入圖片，再用「兩點校正」設定比例尺，最後拖到和其他樓層對齊。',
} as const;
type Tool = keyof typeof HINT;
type Sel = { kind: 'node'; id: string } | { kind: 'edge'; id: string } | null;

const DRAFT_KEY = 'polaris.editor.draft';
const TOKEN_KEY = 'polaris.editor.token';
const snap = (v: number) => Math.round(v * 2) / 2;

function toast(msg: string, ms = 3500) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// ======================================================================
// 載入
// ======================================================================
let token = localStorage.getItem(TOKEN_KEY) ?? '';
const authHeaders = (): Record<string, string> => (token ? { 'x-editor-token': token } : {});

interface Perm { canWrite: boolean; tokenRequired: boolean; file: string }
let perm: Perm = await (await fetch('/api/editor', { headers: authHeaders() })).json();
const serverData = (await (await fetch('/api/station')).json()) as { station: Station };

let doc: Station = serverData.station;
let savedJson = JSON.stringify(doc);          // 和伺服器上一致的版本，用來判斷有沒有未儲存的修改

const draftRaw = localStorage.getItem(DRAFT_KEY);
if (draftRaw) {
  try {
    const draft = JSON.parse(draftRaw) as { at: string; station: Station };
    if (JSON.stringify(draft.station) !== savedJson
      && confirm(`有一份 ${new Date(draft.at).toLocaleString()} 未儲存的草稿，要載入嗎？\n（按「取消」會捨棄草稿，改用伺服器上的版本）`)) {
      doc = draft.station;
    } else localStorage.removeItem(DRAFT_KEY);
  } catch { localStorage.removeItem(DRAFT_KEY); }
}

// ======================================================================
// 狀態
// ======================================================================
let nodeMap = new Map<string, StationNode>();
let edgeMap = new Map<string, StationEdge>();
let floorMap = new Map<string, FloorDef>();
function reindex() {
  nodeMap = new Map(doc.nodes.map(n => [n.id, n]));
  edgeMap = new Map(doc.edges.map(e => [e.id, e]));
  floorMap = new Map(doc.floors.map(f => [f.id, f]));
}
reindex();

const floorsTopDown = () => [...doc.floors].sort((a, b) => b.level - a.level);
let floorId = (doc.floors.find(f => f.level === -1) ?? floorsTopDown()[0])!.id;
let tool: Tool = 'select';
let sel: Sel = null;
let pending: string | null = null;           // 連線工具：上一個點到的節點
let calib: { a: { u: number; v: number } | null } | null = null;   // 兩點校正進行中
let issues: Issue[] = [];
let mouse: { x: number; z: number } | null = null;
let planOpacity = 0.55;
const view = { cx: 0, cz: 0, zoom: 2 };      // zoom = 每公尺幾像素

const levelOf = (fid: string) => floorMap.get(fid)?.level ?? 0;
const node = (id: string) => nodeMap.get(id);
const edgesOf = (id: string) => doc.edges.filter(e => e.from === id || e.to === id);

// ======================================================================
// 修改、復原、草稿
// ======================================================================
const undoStack: string[] = [], redoStack: string[] = [];

function snapshot() {
  undoStack.push(JSON.stringify(doc));
  if (undoStack.length > 300) undoStack.shift();
  redoStack.length = 0;
}

/** 所有會改資料的操作都經過這裡：存復原點 → 修改 → 重算。 */
function mutate(fn: () => void) {
  snapshot();
  fn();
  changed();
}

function changed(panel = true) {
  reindex();
  if (sel && !(sel.kind === 'node' ? nodeMap.has(sel.id) : edgeMap.has(sel.id))) sel = null;
  if (pending && !nodeMap.has(pending)) pending = null;
  scheduleValidate();
  saveDraft();
  updateTop();
  if (panel) renderSide();
  draw();
}

function restore(json: string) {
  doc = JSON.parse(json) as Station;
  changed();
}
function undo() { const s = undoStack.pop(); if (s) { redoStack.push(JSON.stringify(doc)); restore(s); } }
function redo() { const s = redoStack.pop(); if (s) { undoStack.push(JSON.stringify(doc)); restore(s); } }

let draftTimer = 0;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    const json = JSON.stringify(doc);
    if (json === savedJson) localStorage.removeItem(DRAFT_KEY);
    else localStorage.setItem(DRAFT_KEY, JSON.stringify({ at: new Date().toISOString(), station: doc }));
  }, 400);
}
const dirty = () => JSON.stringify(doc) !== savedJson;
window.addEventListener('beforeunload', e => { if (dirty()) e.preventDefault(); });

let validateTimer = 0;
function scheduleValidate() {
  clearTimeout(validateTimer);
  validateTimer = window.setTimeout(() => { issues = validateStation(doc); renderIssues(); }, 250);
}

// ======================================================================
// 節點與邊的操作
// ======================================================================
function newNodeId(fid: string) {
  for (let i = 1; ; i++) {
    const id = `${fid}-${String(i).padStart(3, '0')}`;
    if (!nodeMap.has(id)) return id;
  }
}

function nearestNode(x: number, z: number, fid: string, maxDist = Infinity) {
  let best: StationNode | undefined, bd = maxDist;
  for (const n of doc.nodes) {
    if (n.floor !== fid) continue;
    const d = Math.hypot(n.x - x, n.z - z);
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

function addNode(x: number, z: number): StationNode {
  const near = nearestNode(x, z, floorId, 40);
  const n: StationNode = {
    id: newNodeId(floorId), name: '', floor: floorId, x: snap(x), z: snap(z),
    kind: 'junction', area: near?.area ?? 'free', zone: near?.zone ?? '', landmark: '',
  };
  doc.nodes.push(n);
  nodeMap.set(n.id, n);
  return n;
}

const levelDiff = (a: StationNode, b: StationNode) => levelOf(a.floor) - levelOf(b.floor);

/** 給邊一個不重複的 id（預設 from>to:type）。 */
function rekey(e: StationEdge) {
  const base = edgeId(e);
  let id = base, i = 2;
  while (doc.edges.some(o => o !== e && o.id === id)) id = `${base}~${i++}`;
  if (sel?.kind === 'edge' && sel.id === e.id) sel = { kind: 'edge', id };
  e.id = id;
}

function addEdge(fromId: string, toId: string): StationEdge | null {
  const a = node(fromId), b = node(toId);
  if (!a || !b || a.id === b.id) return null;
  const existing = doc.edges.find(e => (e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id));
  if (existing && a.floor === b.floor) return existing;
  const type: EdgeType = a.floor !== b.floor ? 'stairs' : a.area !== b.area ? 'gate' : 'walk';
  const e: StationEdge = { id: '', from: a.id, to: b.id, type, dist: suggestDist(a, b, type, levelDiff(a, b)) };
  rekey(e);
  doc.edges.push(e);
  edgeMap.set(e.id, e);
  return e;
}

function deleteSelection() {
  if (!sel) return;
  const s = sel;
  mutate(() => {
    if (s.kind === 'node') {
      doc.nodes = doc.nodes.filter(n => n.id !== s.id);
      doc.edges = doc.edges.filter(e => e.from !== s.id && e.to !== s.id);
    } else doc.edges = doc.edges.filter(e => e.id !== s.id);
    sel = null;
  });
}

/** 節點改 id：連帶更新所有邊。 */
function renameNode(oldId: string, newId: string) {
  newId = newId.trim();
  if (!newId || newId === oldId) return;
  if (nodeMap.has(newId)) { toast(`id「${newId}」已經有人用了`); renderSide(); return; }
  if (!/^[\w-]+$/.test(newId)) { toast('id 只能用英數字、- 和 _'); renderSide(); return; }
  mutate(() => {
    const n = node(oldId)!;
    n.id = newId;
    for (const e of doc.edges) {
      if (e.from === oldId) e.from = newId;
      if (e.to === oldId) e.to = newId;
      if (e.from === newId || e.to === newId) rekey(e);
    }
    if (pending === oldId) pending = newId;
    sel = { kind: 'node', id: newId };
  });
}

/** 這條邊的距離是不是「自動」的（和建議值相差 1 公尺內），移動節點時會跟著更新。 */
function isAutoDist(e: StationEdge) {
  const a = node(e.from), b = node(e.to);
  return !!a && !!b && Math.abs(e.dist - suggestDist(a, b, e.type, levelDiff(a, b))) <= 1;
}

// ======================================================================
// 畫布
// ======================================================================
const stage = $('edStage');
const canvas = $<HTMLCanvasElement>('edCanvas');
const ctx = canvas.getContext('2d')!;
let W = 0, H = 0, dpr = 1;

const toScreen = (x: number, z: number) => ({ sx: W / 2 + (x - view.cx) * view.zoom, sy: H / 2 + (z - view.cz) * view.zoom });
const toWorld = (sx: number, sy: number) => ({ x: view.cx + (sx - W / 2) / view.zoom, z: view.cz + (sy - H / 2) / view.zoom });

new ResizeObserver(() => {
  dpr = Math.min(devicePixelRatio, 2);
  W = stage.clientWidth; H = stage.clientHeight;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  draw();
}).observe(stage);

function fitFloor() {
  const ns = doc.nodes.filter(n => n.floor === floorId);
  const pts = ns.length ? ns : doc.nodes;
  if (!pts.length) { view.cx = 0; view.cz = 0; view.zoom = 2; return; }
  const xs = pts.map(n => n.x), zs = pts.map(n => n.z);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  view.cx = (x0 + x1) / 2; view.cz = (z0 + z1) / 2;
  view.zoom = Math.min(8, Math.max(0.3, Math.min((W || 800) / (x1 - x0 + 60), (H || 600) / (z1 - z0 + 60))));
}

// ---- 底圖 ----
const planImgs = new Map<string, HTMLImageElement | 'loading' | 'missing'>();
function planImage(p: FloorPlan) {
  const got = planImgs.get(p.file);
  if (got) return got instanceof HTMLImageElement ? got : null;
  planImgs.set(p.file, 'loading');
  fetch(`/api/plans/${encodeURIComponent(p.file)}`, { headers: authHeaders() })
    .then(r => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
    .then(blob => {
      const img = new Image();
      img.onload = () => { planImgs.set(p.file, img); draw(); renderPlanCard(); };
      img.src = URL.createObjectURL(blob);
    })
    .catch(() => { planImgs.set(p.file, 'missing'); renderPlanCard(); });
  return null;
}

let drawQueued = false;
function draw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; paint(); });
}

function niceStep(px: number) {
  const m = px / view.zoom;
  const p = 10 ** Math.floor(Math.log10(m));
  return [1, 2, 5, 10].map(k => k * p).find(s => s >= m) ?? 10 * p;
}

function paint() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#0d1420';
  ctx.fillRect(0, 0, W, H);

  // 底圖
  const floor = floorMap.get(floorId);
  if (floor?.plan) {
    const img = planImage(floor.plan);
    if (img) {
      ctx.save();
      ctx.globalAlpha = planOpacity;
      const o = toScreen(floor.plan.x, floor.plan.z);
      ctx.translate(o.sx, o.sy);
      ctx.rotate(((floor.plan.rotation ?? 0) * Math.PI) / 180);
      ctx.scale(floor.plan.scale * view.zoom, floor.plan.scale * view.zoom);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    }
  }

  // 格線
  const step = niceStep(60);
  const tl = toWorld(0, 0), br = toWorld(W, H);
  ctx.strokeStyle = 'rgba(139,155,180,.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = Math.ceil(tl.x / step) * step; x < br.x; x += step) { const s = toScreen(x, 0).sx; ctx.moveTo(s, 0); ctx.lineTo(s, H); }
  for (let z = Math.ceil(tl.z / step) * step; z < br.z; z += step) { const s = toScreen(0, z).sy; ctx.moveTo(0, s); ctx.lineTo(W, s); }
  ctx.stroke();

  // 上下層（淡）
  if ($<HTMLInputElement>('ghost').checked) {
    const lv = levelOf(floorId);
    for (const n of doc.nodes) {
      if (Math.abs(levelOf(n.floor) - lv) !== 1) continue;
      const { sx, sy } = toScreen(n.x, n.z);
      ctx.strokeStyle = levelOf(n.floor) > lv ? 'rgba(255,183,77,.35)' : 'rgba(111,168,255,.35)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx - 3.5, sy - 3.5, 7, 7);
    }
  }

  // 邊
  const selEdge = sel?.kind === 'edge' ? sel.id : null;
  for (const e of doc.edges) {
    const a = node(e.from), b = node(e.to);
    if (!a || !b) continue;
    const onA = a.floor === floorId, onB = b.floor === floorId;
    if (!onA && !onB) continue;
    const pa = toScreen(a.x, a.z), pb = toScreen(b.x, b.z);
    ctx.strokeStyle = TYPE_COLOR[e.type];
    ctx.lineWidth = e.id === selEdge ? 5 : e.type === 'gate' ? 3 : 2;
    if (onA && onB) {
      ctx.setLineDash(e.type === 'walk' ? [] : [6, 4]);
      ctx.beginPath(); ctx.moveTo(pa.sx, pa.sy); ctx.lineTo(pb.sx, pb.sy); ctx.stroke();
      ctx.setLineDash([]);
      if (e.oneway) arrow(pa, pb, TYPE_COLOR[e.type]);
    } else {
      // 跨樓層：從這層的端點畫虛線到另一端的平面位置，並標上樓層
      const here = onA ? pa : pb, there = onA ? pb : pa, other = onA ? b : a;
      ctx.setLineDash([3, 4]);
      ctx.beginPath(); ctx.moveTo(here.sx, here.sy); ctx.lineTo(there.sx, there.sy); ctx.stroke();
      ctx.setLineDash([]);
      const dir = e.oneway ? (onA ? '↘' : '↗') : '↕';
      tag(`${dir}${other.floor}`, there.sx, there.sy, TYPE_COLOR[e.type]);
    }
  }

  // 連線中
  if (pending && mouse) {
    const a = node(pending);
    if (a) {
      const pa = toScreen(a.x, a.z), pm = toScreen(mouse.x, mouse.z);
      ctx.strokeStyle = '#22e0ff'; ctx.lineWidth = 2; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(pa.sx, pa.sy); ctx.lineTo(pm.sx, pm.sy); ctx.stroke();
      ctx.setLineDash([]);
      if (a.floor !== floorId) tag(`從 ${a.floor}`, pa.sx, pa.sy, '#22e0ff');
    }
  }

  // 節點
  const showNames = view.zoom >= 1.6;
  ctx.font = '12px system-ui, "Noto Sans TC", "Microsoft JhengHei", sans-serif';
  ctx.textBaseline = 'middle';
  for (const n of doc.nodes) {
    if (n.floor !== floorId) continue;
    const { sx, sy } = toScreen(n.x, n.z);
    if (sx < -50 || sy < -50 || sx > W + 50 || sy > H + 50) continue;
    const isSel = sel?.kind === 'node' && sel.id === n.id;
    const r = n.kind === 'junction' ? 4 : 6;
    ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = KIND_COLOR[n.kind]; ctx.fill();
    ctx.lineWidth = n.area === 'free' ? 1 : 2.5;
    ctx.strokeStyle = AREA_COLOR[n.area] ?? '#ff5a4f';
    ctx.stroke();
    if (isSel || n.id === pending) {
      ctx.beginPath(); ctx.arc(sx, sy, r + 5, 0, Math.PI * 2);
      ctx.strokeStyle = n.id === pending ? '#22e0ff' : '#fff'; ctx.lineWidth = 2; ctx.stroke();
    }
    const text = n.code ?? (showNames ? n.name : '');
    if (text) {
      ctx.fillStyle = 'rgba(10,16,28,.75)';
      const w = ctx.measureText(text).width;
      ctx.fillRect(sx + r + 3, sy - 8, w + 6, 16);
      ctx.fillStyle = n.kind === 'exit' ? '#7dffc4' : '#dce8fa';
      ctx.fillText(text, sx + r + 6, sy);
    }
  }

  // 校正點
  if (calib?.a && floor?.plan) {
    const w = planToWorld(floor.plan, calib.a.u, calib.a.v);
    const s = toScreen(w.x, w.z);
    ctx.strokeStyle = '#ff5a4f'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(s.sx - 8, s.sy); ctx.lineTo(s.sx + 8, s.sy); ctx.moveTo(s.sx, s.sy - 8); ctx.lineTo(s.sx, s.sy + 8); ctx.stroke();
    if (mouse) {
      const m = toScreen(mouse.x, mouse.z);
      ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(s.sx, s.sy); ctx.lineTo(m.sx, m.sy); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  // 比例尺
  const bar = niceStep(100), bw = bar * view.zoom;
  ctx.strokeStyle = '#cfe0f5'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(14, H - 18); ctx.lineTo(14 + bw, H - 18); ctx.moveTo(14, H - 23); ctx.lineTo(14, H - 13); ctx.moveTo(14 + bw, H - 23); ctx.lineTo(14 + bw, H - 13); ctx.stroke();
  ctx.fillStyle = '#cfe0f5'; ctx.fillText(`${bar} m`, 20 + bw, H - 18);
}

function arrow(a: { sx: number; sy: number }, b: { sx: number; sy: number }, color: string) {
  const mx = (a.sx + b.sx) / 2, my = (a.sy + b.sy) / 2, ang = Math.atan2(b.sy - a.sy, b.sx - a.sx);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(mx + Math.cos(ang) * 7, my + Math.sin(ang) * 7);
  ctx.lineTo(mx + Math.cos(ang + 2.5) * 7, my + Math.sin(ang + 2.5) * 7);
  ctx.lineTo(mx + Math.cos(ang - 2.5) * 7, my + Math.sin(ang - 2.5) * 7);
  ctx.fill();
}

function tag(text: string, sx: number, sy: number, color: string) {
  const w = ctx.measureText(text).width;
  ctx.fillStyle = 'rgba(10,16,28,.85)'; ctx.fillRect(sx - w / 2 - 4, sy - 9, w + 8, 18);
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(sx - w / 2 - 4, sy - 9, w + 8, 18);
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.fillText(text, sx, sy); ctx.textAlign = 'start';
}

// ---- 點選判定 ----
function hitNode(sx: number, sy: number) {
  let best: StationNode | undefined, bd = 10;
  for (const n of doc.nodes) {
    if (n.floor !== floorId) continue;
    const p = toScreen(n.x, n.z), d = Math.hypot(p.sx - sx, p.sy - sy);
    if (d < bd) { bd = d; best = n; }
  }
  return best;
}

function hitEdge(sx: number, sy: number) {
  let best: StationEdge | undefined, bd = 6;
  for (const e of doc.edges) {
    const a = node(e.from), b = node(e.to);
    if (!a || !b || (a.floor !== floorId && b.floor !== floorId)) continue;
    const p = toScreen(a.x, a.z), q = toScreen(b.x, b.z);
    const dx = q.sx - p.sx, dy = q.sy - p.sy, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((sx - p.sx) * dx + (sy - p.sy) * dy) / len2));
    const d = Math.hypot(p.sx + t * dx - sx, p.sy + t * dy - sy);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

// ---- 滑鼠 ----
type Drag =
  | { kind: 'pan'; sx: number; sy: number; cx: number; cz: number }
  | { kind: 'node'; id: string; dx: number; dz: number; auto: StationEdge[]; moved: boolean }
  | { kind: 'plan'; sx: number; sy: number; x: number; z: number; moved: boolean };
let drag: Drag | null = null;
let spaceDown = false;

canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('wheel', e => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const before = toWorld(sx, sy);
  view.zoom = Math.min(40, Math.max(0.15, view.zoom * Math.exp(-e.deltaY * 0.0015)));
  const after = toWorld(sx, sy);
  view.cx += before.x - after.x; view.cz += before.z - after.z;
  draw();
}, { passive: false });

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const w = toWorld(sx, sy);
  const pan = (): Drag => ({ kind: 'pan', sx, sy, cx: view.cx, cz: view.cz });
  if (e.button !== 0 || spaceDown) { drag = pan(); return; }

  if (calib) { calibClick(w); return; }

  if (tool === 'plan') {
    const p = floorMap.get(floorId)?.plan;
    if (!p) { drag = pan(); return; }
    snapshot();
    drag = { kind: 'plan', sx, sy, x: p.x, z: p.z, moved: false };
    return;
  }

  const n = hitNode(sx, sy);
  if (tool === 'edge') {
    mutate(() => {
      const target = n ?? addNode(w.x, w.z);
      if (pending) addEdge(pending, target.id);
      pending = target.id;
      sel = { kind: 'node', id: target.id };
    });
    return;
  }
  if (tool === 'node' && !n) {
    mutate(() => { sel = { kind: 'node', id: addNode(w.x, w.z).id }; });
    return;
  }
  if (n) {
    sel = { kind: 'node', id: n.id };
    snapshot();
    drag = { kind: 'node', id: n.id, dx: n.x - w.x, dz: n.z - w.z, auto: edgesOf(n.id).filter(isAutoDist), moved: false };
    renderSide(); draw();
    return;
  }
  const ed = hitEdge(sx, sy);
  if (ed) { sel = { kind: 'edge', id: ed.id }; renderSide(); draw(); return; }
  sel = null; renderSide();
  drag = pan();
});

canvas.addEventListener('pointermove', e => {
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  mouse = toWorld(sx, sy);
  $('coord').textContent = `${floorId}  x ${mouse.x.toFixed(1)}  z ${mouse.z.toFixed(1)} m  ·  ${view.zoom.toFixed(2)} px/m`;
  if (!drag) { if (pending || calib) draw(); return; }
  if (drag.kind === 'pan') {
    view.cx = drag.cx - (sx - drag.sx) / view.zoom;
    view.cz = drag.cz - (sy - drag.sy) / view.zoom;
  } else if (drag.kind === 'node') {
    const n = node(drag.id);
    if (!n) return;
    n.x = snap(mouse.x + drag.dx); n.z = snap(mouse.z + drag.dz);
    for (const ed of drag.auto) {
      const a = node(ed.from)!, b = node(ed.to)!;
      ed.dist = suggestDist(a, b, ed.type, levelDiff(a, b));
    }
    drag.moved = true;
    updateNodeXZFields(n);
  } else if (drag.kind === 'plan') {
    const p = floorMap.get(floorId)?.plan;
    if (!p) return;
    p.x = drag.x + (sx - drag.sx) / view.zoom;
    p.z = drag.z + (sy - drag.sy) / view.zoom;
    drag.moved = true;
  }
  draw();
});

canvas.addEventListener('pointerup', () => {
  if (drag && (drag.kind === 'node' || drag.kind === 'plan')) {
    if (drag.moved) changed(); else undoStack.pop();   // 沒移動就不留復原點
  }
  drag = null;
});

function updateNodeXZFields(n: StationNode) {
  const fx = document.querySelector<HTMLInputElement>('#inspector [data-f="x"]');
  const fz = document.querySelector<HTMLInputElement>('#inspector [data-f="z"]');
  if (fx) fx.value = String(n.x);
  if (fz) fz.value = String(n.z);
}

// ---- 鍵盤 ----
const typing = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
window.addEventListener('keydown', e => {
  if (e.key === ' ' && !typing(e.target)) { spaceDown = true; e.preventDefault(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return; }
  if (typing(e.target)) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'v') setTool('select');
  else if (k === 'n') setTool('node');
  else if (k === 'e') setTool('edge');
  else if (k === 'p') setTool('plan');
  else if (k === 'f') { fitFloor(); draw(); }
  else if (k === 'escape') { pending = null; calib = null; renderPlanCard(); draw(); }
  else if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelection(); }
  else if (k === 'pageup' || k === 'pagedown') {
    e.preventDefault();
    const fs = floorsTopDown(), i = fs.findIndex(f => f.id === floorId);
    const next = fs[k === 'pageup' ? i - 1 : i + 1];
    if (next) setFloor(next.id);
  }
});
window.addEventListener('keyup', e => { if (e.key === ' ') spaceDown = false; });

// ======================================================================
// 上方工具列
// ======================================================================
function setTool(t: Tool) {
  tool = t;
  if (t !== 'edge') pending = null;
  stage.className = `tool-${t}`;
  document.querySelectorAll<HTMLButtonElement>('#tools button').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  $('hint').textContent = HINT[t];
  draw();
}
document.querySelectorAll<HTMLButtonElement>('#tools button').forEach(b => { b.onclick = () => setTool(b.dataset.tool as Tool); });

function setFloor(fid: string) {
  floorId = fid;
  calib = null;
  if (sel?.kind === 'node' && node(sel.id)?.floor !== fid && !pending) sel = null;
  renderFloorTabs(); renderSide(); draw();
}

function renderFloorTabs() {
  const tabs = $('floorTabs');
  tabs.innerHTML = '';
  for (const f of floorsTopDown()) {
    const b = document.createElement('button');
    const count = doc.nodes.filter(n => n.floor === f.id).length;
    b.textContent = `${f.id} (${count})`;
    b.title = `${f.name}（PageUp / PageDown 切換）`;
    b.classList.toggle('on', f.id === floorId);
    b.onclick = () => setFloor(f.id);
    tabs.appendChild(b);
  }
}

function updateTop() {
  $<HTMLButtonElement>('undoBtn').disabled = !undoStack.length;
  $<HTMLButtonElement>('redoBtn').disabled = !redoStack.length;
  const d = dirty();
  const save = $<HTMLButtonElement>('saveBtn');
  save.disabled = !perm.canWrite;
  save.textContent = d ? '存到伺服器 ●' : '存到伺服器';
  document.title = `${d ? '● ' : ''}Polaris 地圖編輯器`;
  renderFloorTabs();
}

$('undoBtn').onclick = undo;
$('redoBtn').onclick = redo;
$<HTMLInputElement>('ghost').onchange = draw;

$('exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify(doc, null, 2) + '\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `station-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};
$('importBtn').onclick = () => $<HTMLInputElement>('importFile').click();
$<HTMLInputElement>('importFile').onchange = async e => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    const raw = JSON.parse(await f.text()) as RawStation;
    if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || !Array.isArray(raw.floors)) throw new Error('缺少 nodes / edges / floors');
    mutate(() => { doc = loadStation(raw); sel = null; pending = null; });
    if (!floorMap.has(floorId)) floorId = floorsTopDown()[0]!.id;
    fitFloor(); draw();
    toast(`已匯入 ${doc.nodes.length} 個節點、${doc.edges.length} 條邊（還沒存到伺服器）`);
  } catch (err) { toast(`匯入失敗：${(err as Error).message}`); }
  (e.target as HTMLInputElement).value = '';
};

async function save() {
  if (!perm.canWrite) { toast('目前是唯讀模式，可以先「匯出 JSON」'); return; }
  const errs = validateStation(doc).filter(i => i.level === 'error');
  if (errs.length) { toast(`還有 ${errs.length} 個錯誤，修正後才能存（見右側驗證）`); return; }
  const res = await fetch('/api/station', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ station: doc }),
  });
  const body = await res.json().catch(() => ({})) as { updatedAt?: string; error?: string; warnings?: number; issues?: Issue[] };
  if (res.ok) {
    doc.meta.updatedAt = body.updatedAt;
    savedJson = JSON.stringify(doc);
    localStorage.removeItem(DRAFT_KEY);
    updateTop();
    toast(`已儲存到 ${perm.file}${body.warnings ? `（${body.warnings} 個警告）` : ''}，所有開著的頁面都會收到更新`);
  } else {
    if (body.issues) { issues = body.issues; renderIssues(); }
    toast(`儲存失敗：${body.error ?? res.status}`);
  }
}
$('saveBtn').onclick = () => void save();

// ======================================================================
// 右側面板
// ======================================================================
function renderSide() {
  renderPerm();
  renderInspector();
  renderPlanCard();
  renderMeta();
}

function renderPerm() {
  const c = $('permCard');
  c.innerHTML = perm.canWrite
    ? `<h3 class="perm-ok">✓ 可寫入</h3><div class="sub">儲存到 <code>${esc(perm.file)}</code>，舊版自動備份到 data/backups/</div>`
    : `<h3 class="perm-ro">唯讀模式</h3><div class="sub">${perm.tokenRequired
      ? '伺服器有設編輯密碼（EDITOR_TOKEN）。'
      : '只有在架伺服器的那台電腦上開 <code>http://localhost:8787/editor</code> 才能存檔。'}
      仍可編輯並「匯出 JSON」。</div>${perm.tokenRequired ? '<div class="btns"><button id="tokenBtn">輸入編輯密碼</button></div>' : ''}`;
  const tb = document.getElementById('tokenBtn');
  if (tb) tb.onclick = async () => {
    const t = prompt('編輯密碼（EDITOR_TOKEN）');
    if (t === null) return;
    token = t.trim();
    localStorage.setItem(TOKEN_KEY, token);
    perm = await (await fetch('/api/editor', { headers: authHeaders() })).json();
    toast(perm.canWrite ? '密碼正確，可以存檔了' : '密碼不對');
    planImgs.clear();
    updateTop(); renderSide(); draw();
  };
}

function field(label: string, f: string, value: unknown, type = 'text', extra = '') {
  return `<label>${label}<input type="${type}" data-f="${f}" value="${esc(value)}" ${extra}></label>`;
}
function options(map: Record<string, string>, current: string) {
  return Object.entries(map).map(([k, v]) => `<option value="${esc(k)}" ${k === current ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

function renderInspector() {
  const box = $('inspector');
  if (!sel) {
    const onFloor = doc.nodes.filter(n => n.floor === floorId).length;
    box.innerHTML = `<h3>${esc(floorMap.get(floorId)?.name ?? floorId)}</h3>
      <div class="sub">這層 ${onFloor} 個節點。全站 ${doc.nodes.length} 個節點、${doc.edges.length} 條邊。</div>
      <div class="sub" style="margin-top:8px">快捷鍵：V 選取、N 節點、E 連線、P 底圖、F 全覽、Delete 刪除、Esc 取消、PageUp/PageDown 換樓層、空白鍵＋拖曳平移</div>`;
    return;
  }
  if (sel.kind === 'node') renderNodeForm(box, node(sel.id)!);
  else renderEdgeForm(box, edgeMap.get(sel.id)!);
}

function renderNodeForm(box: HTMLElement, n: StationNode) {
  const areas = { ...AREA_LABEL };
  for (const x of doc.nodes) if (!(x.area in areas)) areas[x.area] = x.area;
  areas['__new'] = '其他付費區…';
  const floors = Object.fromEntries(floorsTopDown().map(f => [f.id, f.name]));
  const edges = edgesOf(n.id).map(e => {
    const other = node(e.from === n.id ? e.to : e.from);
    const dir = e.oneway ? (e.from === n.id ? '→' : '←') : '↔';
    return `<li data-edge="${esc(e.id)}"><span style="color:${TYPE_COLOR[e.type]}">${TYPE_LABEL[e.type]}</span> ${dir} ${esc(other?.name || other?.id)}${other && other.floor !== n.floor ? `（${esc(other.floor)}）` : ''} · ${e.dist} m</li>`;
  }).join('');
  box.innerHTML = `<h3>節點 <span class="sub">${esc(n.id)}</span></h3>
    ${field('名稱（現場看得到的叫法）', 'name', n.name, 'text', 'placeholder="例：誠品站前店入口"')}
    <div class="row">
      <label>種類<select data-f="kind">${options(KIND_LABEL, n.kind)}</select></label>
      ${field('出口代碼', 'code', n.code ?? '', 'text', 'placeholder="例：Z8、M3"')}
    </div>
    <label>區域<select data-f="area">${options(areas, n.area)}</select></label>
    <div class="row">
      ${field('分區', 'zone', n.zone, 'text', 'placeholder="例：Z區"')}
      <label>樓層<select data-f="floor">${options(floors, n.floor)}</select></label>
    </div>
    ${field('位置描述', 'landmark', n.landmark, 'text', 'placeholder="例：麥當勞旁"')}
    <label>看得到的指示牌（一行一個）<textarea data-f="signs">${esc((n.signs ?? []).join('\n'))}</textarea></label>
    <div class="row">${field('x（公尺，向東）', 'x', n.x, 'number', 'step="0.5"')}${field('z（公尺，向南）', 'z', n.z, 'number', 'step="0.5"')}</div>
    ${field('id', 'id', n.id)}
    <h3>連接的邊（${edgesOf(n.id).length}）</h3>
    <ul class="edges">${edges || '<li class="sub">還沒有，按 E 連線</li>'}</ul>
    <div class="btns">
      <button id="connectFrom">從這裡連線</button>
      <button id="delSel" class="danger">刪除節點</button>
    </div>`;

  box.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[data-f]').forEach(el => {
    el.onchange = () => {
      const f = el.dataset.f!, v = el.value;
      if (f === 'id') return renameNode(n.id, v);
      if (f === 'area' && v === '__new') {
        const name = prompt('付費區代號（英文，例如 THSR、A1）')?.trim();
        if (!name || !/^[A-Za-z0-9]+$/.test(name)) { renderSide(); return; }
        return mutate(() => { n.area = `paid:${name}`; });
      }
      mutate(() => {
        const t = node(n.id)!;
        if (f === 'x' || f === 'z') {
          const auto = edgesOf(t.id).filter(isAutoDist);
          t[f] = snap(Number(v));
          for (const e of auto) { const a = node(e.from)!, b = node(e.to)!; e.dist = suggestDist(a, b, e.type, levelDiff(a, b)); }
        } else if (f === 'signs') {
          const list = v.split('\n').map(s => s.trim()).filter(Boolean);
          if (list.length) t.signs = list; else delete t.signs;
        } else if (f === 'code') {
          if (v.trim()) t.code = v.trim(); else delete t.code;
        } else if (f === 'kind') t.kind = v as NodeKind;
        else if (f === 'area') t.area = v as StationNode['area'];
        else if (f === 'floor') { t.floor = v; floorId = v; }
        else if (f === 'name' || f === 'zone' || f === 'landmark') t[f] = v;
      });
    };
  });
  box.querySelectorAll<HTMLLIElement>('[data-edge]').forEach(li => {
    li.onclick = () => { sel = { kind: 'edge', id: li.dataset.edge! }; renderSide(); draw(); };
  });
  $('connectFrom').onclick = () => { setTool('edge'); pending = n.id; draw(); };
  $('delSel').onclick = deleteSelection;
}

function renderEdgeForm(box: HTMLElement, e: StationEdge) {
  const a = node(e.from), b = node(e.to);
  const label = (n?: StationNode) => `${esc(n?.name || n?.id)}${n ? ` <span class="sub">${esc(n.floor)}</span>` : ''}`;
  box.innerHTML = `<h3>邊 <span class="sub">${esc(e.id)}</span></h3>
    <div>${label(a)} ${e.oneway ? '→' : '↔'} ${label(b)}</div>
    <div class="row">
      <label>類型<select data-f="type">${options(TYPE_LABEL, e.type)}</select></label>
      ${field('距離（公尺）', 'dist', e.dist, 'number', 'step="0.5" min="0.5"')}
    </div>
    <label class="chk"><input type="checkbox" data-f="oneway" ${e.oneway ? 'checked' : ''}> 單向（只能 ${esc(a?.name || e.from)} → ${esc(b?.name || e.to)}）</label>
    <div class="row">
      ${field('開放時間', 'open', e.hours?.open ?? '', 'time')}
      ${field('關閉時間', 'close', e.hours?.close ?? '', 'time')}
    </div>
    <div class="sub">兩個都空白 = 全天開放。關閉時間早於開放時間代表跨午夜。</div>
    <div class="row">
      ${field('淨寬（公尺）', 'width', e.width ?? '', 'number', 'step="0.1" min="0"')}
      ${field('階數', 'steps', e.steps ?? '', 'number', 'step="1" min="0"')}
    </div>
    ${field('備註', 'note', e.note ?? '')}
    <div class="btns">
      <button id="autoDist">距離用建議值</button>
      <button id="flip">反轉方向</button>
      <button id="goA">選起點</button><button id="goB">選終點</button>
      <button id="delSel" class="danger">刪除邊</button>
    </div>`;

  box.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-f]').forEach(el => {
    el.onchange = () => {
      const f = el.dataset.f!, v = el.value;
      mutate(() => {
        const t = edgeMap.get(e.id)!;
        const num = (s: string) => (s.trim() === '' ? undefined : Number(s));
        if (f === 'type') {
          t.type = v as EdgeType;
          if (t.type === 'escalator') t.oneway = true;
          rekey(t);
        } else if (f === 'dist') t.dist = Math.max(0.5, Number(v) || 0.5);
        else if (f === 'oneway') { if ((el as HTMLInputElement).checked) t.oneway = true; else delete t.oneway; }
        else if (f === 'open' || f === 'close') {
          const hours = { open: t.hours?.open ?? '', close: t.hours?.close ?? '', [f]: v };
          if (hours.open || hours.close) t.hours = { open: hours.open || '00:00', close: hours.close || '00:00' };
          else delete t.hours;
        } else if (f === 'width' || f === 'steps') {
          const n = num(v);
          if (n === undefined || Number.isNaN(n)) delete t[f]; else t[f] = n;
        } else if (f === 'note') { if (v.trim()) t.note = v.trim(); else delete t.note; }
      });
    };
  });
  $('autoDist').onclick = () => mutate(() => {
    const t = edgeMap.get(e.id)!, x = node(t.from)!, y = node(t.to)!;
    t.dist = suggestDist(x, y, t.type, levelDiff(x, y));
  });
  $('flip').onclick = () => mutate(() => {
    const t = edgeMap.get(e.id)!;
    [t.from, t.to] = [t.to, t.from];
    rekey(t);
  });
  const goto = (id: string) => { const n = node(id); if (n) { sel = { kind: 'node', id }; if (n.floor !== floorId) setFloor(n.floor); else { renderSide(); draw(); } } };
  $('goA').onclick = () => goto(e.from);
  $('goB').onclick = () => goto(e.to);
  $('delSel').onclick = deleteSelection;
}

// ---- 底圖面板 ----
function renderPlanCard() {
  const box = $('planCard');
  const f = floorMap.get(floorId);
  if (!f) { box.innerHTML = ''; return; }
  const p = f.plan;
  const img = p ? planImgs.get(p.file) : undefined;
  const status = !p ? '這層還沒有底圖。'
    : img === 'missing' ? `⚠ 讀不到 ${esc(p.file)}（${perm.canWrite ? '檔案不在 data/plans/' : '底圖只給有寫入權限的人看'}）`
      : img instanceof HTMLImageElement ? `${esc(p.file)}：${img.naturalWidth}×${img.naturalHeight} 像素，約 ${Math.round(img.naturalWidth * p.scale)}×${Math.round(img.naturalHeight * p.scale)} 公尺`
        : '載入中…';
  box.innerHTML = `<h3>底圖（${esc(f.id)}）</h3>
    <div class="sub">${status}</div>
    ${calib ? `<div class="warn">${calib.a ? '再點第二個點' : '在底圖上點第一個點（例如一條已知長度的走道一端）'}，Esc 取消</div>` : ''}
    ${p ? `
      <label>透明度<input type="range" id="planOpacity" min="0.1" max="1" step="0.05" value="${planOpacity}"></label>
      <div class="row">
        ${field('比例（公尺/像素）', 'scale', +p.scale.toFixed(5), 'number', 'step="0.001" min="0.0001"')}
        ${field('旋轉（度，順時針）', 'rotation', p.rotation ?? 0, 'number', 'step="0.5"')}
      </div>` : ''}
    <div class="btns">
      <button id="planUpload" ${perm.canWrite ? '' : 'disabled'}>${p ? '換底圖' : '載入底圖'}</button>
      ${p ? '<button id="planCalib">兩點校正</button><button id="planRemove" class="danger">移除</button>' : ''}
    </div>
    <div class="sub" style="margin-top:6px">底圖只存在本機 data/plans/，不會進 git，也不會經 tunnel 公開。</div>`;

  document.getElementById('planUpload')?.addEventListener('click', () => $<HTMLInputElement>('planFile').click());
  document.getElementById('planCalib')?.addEventListener('click', () => { calib = { a: null }; setTool('plan'); renderPlanCard(); });
  document.getElementById('planRemove')?.addEventListener('click', () => {
    if (confirm('移除這層的底圖設定？（圖片檔案仍留在 data/plans/）')) mutate(() => { delete floorMap.get(floorId)!.plan; });
  });
  const op = document.getElementById('planOpacity') as HTMLInputElement | null;
  if (op) op.oninput = () => { planOpacity = Number(op.value); draw(); };
  box.querySelectorAll<HTMLInputElement>('[data-f]').forEach(el => {
    el.onchange = () => mutate(() => {
      const plan = floorMap.get(floorId)!.plan!;
      const v = Number(el.value);
      if (el.dataset.f === 'scale' && v > 0) {
        // 以畫面中心為基準縮放，圖不會跑掉
        const c = worldToPlan(plan, view.cx, view.cz);
        const next = { ...plan, scale: v };
        const moved = planToWorld(next, c.u, c.v);
        plan.x += view.cx - moved.x; plan.z += view.cz - moved.z; plan.scale = v;
      }
      if (el.dataset.f === 'rotation' && Number.isFinite(v)) {
        const c = worldToPlan(plan, view.cx, view.cz);
        plan.rotation = v;
        const moved = planToWorld(plan, c.u, c.v);
        plan.x += view.cx - moved.x; plan.z += view.cz - moved.z;
      }
    });
  });
}

$<HTMLInputElement>('planFile').onchange = async e => {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const name = `${floorId.replace(/[^\w-]/g, '_')}-${Date.now().toString(36)}.${ext}`;
  const res = await fetch(`/api/plans/${name}`, { method: 'PUT', headers: { 'Content-Type': file.type, ...authHeaders() }, body: file });
  if (!res.ok) { toast(`上傳失敗：${((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.status}`); return; }
  const img = new Image();
  img.onload = () => {
    planImgs.set(name, img);
    mutate(() => {
      const f = floorMap.get(floorId)!;
      // 先猜整張圖約 300 公尺寬、置中在目前畫面；之後再用兩點校正修正
      const scale = f.plan?.scale ?? 300 / img.naturalWidth;
      f.plan = f.plan
        ? { ...f.plan, file: name }
        : { file: name, scale, rotation: 0, x: view.cx - (img.naturalWidth * scale) / 2, z: view.cz - (img.naturalHeight * scale) / 2 };
    });
    toast('底圖已載入。下一步：按「兩點校正」設定比例尺');
  };
  img.src = URL.createObjectURL(file);
};

function calibClick(w: { x: number; z: number }) {
  const plan = floorMap.get(floorId)?.plan;
  if (!plan || !calib) { calib = null; return; }
  const p = worldToPlan(plan, w.x, w.z);
  if (!calib.a) { calib.a = p; renderPlanCard(); draw(); return; }
  const a = calib.a;
  calib = null;
  const input = prompt('這兩點之間的實際距離是幾公尺？\n（可用平面圖上的比例尺，或 Google 地圖量測）');
  const m = Number(input);
  if (input !== null && m > 0) {
    mutate(() => { floorMap.get(floorId)!.plan = calibratePlan(plan, a, p, m); });
    toast(`比例已設定為 ${floorMap.get(floorId)!.plan!.scale.toFixed(4)} 公尺/像素`);
  } else { renderPlanCard(); draw(); }
}

// ---- 中繼資料 ----
function renderMeta() {
  const m = doc.meta;
  const box = $('metaCard');
  box.innerHTML = `<h3>資料</h3>
    ${field('名稱', 'name', m.name)}
    <label class="chk"><input type="checkbox" data-f="simulated" ${m.simulated ? 'checked' : ''}> 這是示意資料（主畫面會顯示警告）</label>
    ${field('備註', 'note', m.note ?? '')}
    <div class="sub">${m.updatedAt ? `上次存檔：${new Date(m.updatedAt).toLocaleString()}` : '尚未從編輯器存檔'}</div>`;
  box.querySelectorAll<HTMLInputElement>('[data-f]').forEach(el => {
    el.onchange = () => mutate(() => {
      if (el.dataset.f === 'simulated') doc.meta.simulated = el.checked;
      else if (el.dataset.f === 'name') doc.meta.name = el.value;
      else if (el.value.trim()) doc.meta.note = el.value; else delete doc.meta.note;
    });
  });
}

// ---- 驗證清單 ----
function renderIssues() {
  const errs = issues.filter(i => i.level === 'error').length, warns = issues.length - errs;
  $('issueCount').textContent = issues.length ? `${errs} 錯誤、${warns} 警告` : '';
  const ul = $('issues');
  ul.innerHTML = '';
  if (!issues.length) { ul.innerHTML = '<li class="is-ok">✓ 沒有問題</li>'; return; }
  for (const i of [...issues].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1))) {
    const li = document.createElement('li');
    li.className = `is-${i.level}`;
    li.textContent = `${i.level === 'error' ? '✗' : '!'} ${i.msg}`;
    li.onclick = () => goToIssue(i);
    ul.appendChild(li);
  }
}

function goToIssue(i: Issue) {
  const e = i.edge ? edgeMap.get(i.edge) : undefined;
  const n = i.node ? node(i.node) : e ? node(e.from) : undefined;
  if (!n) return;
  sel = e ? { kind: 'edge', id: e.id } : { kind: 'node', id: n.id };
  view.cx = n.x; view.cz = n.z;
  view.zoom = Math.max(view.zoom, 3);
  if (n.floor !== floorId) setFloor(n.floor); else { renderSide(); draw(); }
}

// ======================================================================
// 啟動
// ======================================================================
setTool('select');
updateTop();
renderSide();
issues = validateStation(doc);
renderIssues();
requestAnimationFrame(() => { fitFloor(); draw(); });
