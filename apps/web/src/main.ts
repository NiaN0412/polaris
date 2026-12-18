import './style.css';
import {
  describeLocation, describeStep, findRoute, indexStation,
  type EdgeState, type Mode, type Route, type Station,
} from '@polaris/core';
import { StationScene, type ViewKind } from './scene.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const MODE_LABEL: Record<Mode, string> = { normal: '一般', luggage: '行李箱', wheelchair: '輪椅', rush: '趕車' };

function toast(msg: string, ms = 3500) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

const res = await fetch('/api/station');
const { station, states: initialStates } = (await res.json()) as { station: Station; states: Record<string, EdgeState> };
const idx = indexStation(station);
const S = {
  states: initialStates,
  focus: 'all',
  from: 'PLAZA' as string | null,
  to: 'BL_PLAT' as string | null,
  mode: 'normal' as Mode,
  route: null as Route | null,
};
const kept = sessionStorage.getItem('polaris.keep');
if (kept) {
  sessionStorage.removeItem('polaris.keep');
  try { Object.assign(S, JSON.parse(kept)); } catch { /* 忽略壞資料 */ }
}
if (!idx.nodes.has(S.from!)) S.from = station.nodes[0]?.id ?? null;
if (!idx.nodes.has(S.to!)) S.to = station.nodes[1]?.id ?? null;

$('simWarn').hidden = !station.meta.simulated;
const scene = new StationScene($('canvasWrap'), idx, [$('floorTabs'), $('viewTabs'), $('selCard')]);

// ---------- 選單 ----------
const floorsTopDown = [...station.floors].sort((a, b) => b.level - a.level);
const options = floorsTopDown.map(f => {
  const items = station.nodes.filter(n => n.floor === f.id);
  return `<optgroup label="${f.name}">${items.map(n => `<option value="${n.id}">${n.zone}｜${n.name}</option>`).join('')}</optgroup>`;
}).join('');
const fromSel = $<HTMLSelectElement>('fromSel'), toSel = $<HTMLSelectElement>('toSel'), modeSel = $<HTMLSelectElement>('modeSel');
fromSel.innerHTML = toSel.innerHTML = options;
fromSel.onchange = () => { S.from = fromSel.value; update(); };
toSel.onchange = () => { S.to = toSel.value; update(); };
modeSel.onchange = () => { S.mode = modeSel.value as Mode; update(); };

const tabs = $('floorTabs');
for (const f of ['all', ...floorsTopDown.map(f => f.id)]) {
  const b = document.createElement('button');
  b.textContent = f === 'all' ? '全部' : f;
  b.classList.toggle('on', f === 'all');
  b.onclick = () => {
    S.focus = f;
    tabs.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    render();
    if (f !== 'all') setView('top');
  };
  tabs.appendChild(b);
}
function setView(v: ViewKind) {
  document.querySelectorAll<HTMLButtonElement>('#viewTabs button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  scene.setView(v);
}
document.querySelectorAll<HTMLButtonElement>('#viewTabs button').forEach(b => { b.onclick = () => setView(b.dataset.view as ViewKind); });

// ---------- 點選節點 ----------
scene.onPick = id => {
  const card = $('selCard');
  if (!id) { card.hidden = true; return; }
  const n = idx.nodes.get(id)!;
  card.hidden = false;
  card.innerHTML = `<b>${n.name}</b><div class="sub">${describeLocation(idx, id)!.text}</div>
    <button data-a="from">設為出發地</button><button data-a="to">設為目的地</button><button data-a="x">✕</button>`;
  card.querySelectorAll<HTMLButtonElement>('button').forEach(b => {
    b.onclick = () => {
      if (b.dataset.a === 'from') S.from = id;
      if (b.dataset.a === 'to') S.to = id;
      card.hidden = true;
      update();
    };
  });
};

// ---------- 路線 ----------
function minuteNow() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }

function update() {
  S.route = S.from && S.to
    ? findRoute(idx, S.from, S.to, { mode: S.mode, minuteOfDay: minuteNow(), states: S.states })
    : null;
  render();
}

function render() {
  if (S.from) fromSel.value = S.from;
  if (S.to) toSel.value = S.to;
  modeSel.value = S.mode;
  $('fromDesc').textContent = S.from ? `你在：${describeLocation(idx, S.from)!.text}` : '';
  const sum = $('routeSum'), ol = $('steps');
  ol.innerHTML = '';
  if (!S.from || !S.to) sum.textContent = '';
  else if (!S.route) sum.textContent = `⚠ 找不到可用路線（${MODE_LABEL[S.mode]}模式；可能是封閉、營業時間外或缺少無障礙設施）`;
  else if (!S.route.steps.length) sum.textContent = '🎉 你已在目的地';
  else {
    const r = S.route;
    const extra = [r.gates ? `過閘門 ${r.gates} 次` : '', S.mode === 'luggage' && r.usesStairs ? '⚠ 含樓梯' : ''].filter(Boolean).join('、');
    sum.textContent = `${MODE_LABEL[S.mode]}：約 ${Math.round(r.dist)} 公尺、${Math.max(1, Math.round(r.seconds / 60))} 分鐘${extra ? `（${extra}）` : ''}`;
    for (const st of r.steps) {
      const li = document.createElement('li');
      li.textContent = describeStep(idx, st);
      if (st.edge.type === 'gate') li.className = 'gate';
      ol.appendChild(li);
    }
  }
  scene.build({ focus: S.focus, route: S.route, from: S.from, to: S.to, states: S.states });
}

// ---------- 即時連線 ----------
function connect(retry = 0) {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  const status = $('status');
  ws.onopen = () => { retry = 0; status.className = 'status on'; $('statusText').textContent = `已連線（${location.protocol.replace(':', '')}）`; };
  ws.onclose = () => {
    status.className = 'status off';
    $('statusText').textContent = '連線中斷，重新連線…';
    setTimeout(() => connect(retry + 1), Math.min(10_000, 500 * 2 ** retry));
  };
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data as string);
    if (m.t === 'edge') {
      S.states = { ...S.states, [m.id]: { status: m.status, verifiedAt: m.verifiedAt } };
      toast(m.status === 'closed' ? '🚧 有路段封閉，已重新規劃' : '✅ 路段狀態更新');
      update();
    }
    if (m.t === 'station') {
      // 編輯器存了新地圖：保留出發地／目的地／模式後重新載入
      sessionStorage.setItem('polaris.keep', JSON.stringify({ from: S.from, to: S.to, mode: S.mode }));
      toast('🗺 地圖資料已更新，重新載入中…', 1500);
      setTimeout(() => location.reload(), 1200);
    }
  };
}

update();
connect();
