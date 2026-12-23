import './style.css';
import {
  describeLocation, describeStep, findRoute, indexStation, listPlaces, placeName,
  type EdgeState, type Mode, type Route, type Station,
} from '@polaris/core';
import { Picker, type PickTarget } from './picker.ts';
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
// 預設：第一個出口 → 第一個月台（資料換了、舊的 id 不存在時也一樣）
const starters = listPlaces(station.nodes);
if (!idx.nodes.has(S.from!)) S.from = starters.find(p => p.category === 'exit')?.node.id ?? starters[0]?.node.id ?? null;
if (!idx.nodes.has(S.to!)) S.to = starters.find(p => p.category === 'platform')?.node.id ?? starters[1]?.node.id ?? null;

$('simWarn').hidden = !station.meta.simulated;
const scene = new StationScene($('canvasWrap'), idx, [$('floorTabs'), $('viewTabs'), $('selCard')]);

// ---------- 出發地／目的地 ----------
const floorsTopDown = [...station.floors].sort((a, b) => b.level - a.level);
/** 在地圖上點選時，點到的節點要填到哪一格 */
let mapPickFor: PickTarget | null = null;
const picker = new Picker(idx, {
  onSelect(target, id) { S[target] = id; update(); },
  onMapPick(target) {
    mapPickFor = target;
    $('selCard').hidden = true;
    toast(`在地圖上點一個地點，設為${target === 'from' ? '出發地' : '目的地'}`);
  },
});
const fromBtn = $('fromBtn'), toBtn = $('toBtn');
fromBtn.onclick = () => picker.open('from', S.from);
toBtn.onclick = () => picker.open('to', S.to);
$('swapBtn').onclick = () => { [S.from, S.to] = [S.to, S.from]; update(); };
document.querySelectorAll<HTMLButtonElement>('#modeTabs button').forEach(b => {
  b.onclick = () => { S.mode = b.dataset.mode as Mode; update(); };
});
function showField(btn: HTMLElement, id: string | null, empty: string) {
  const n = id ? idx.nodes.get(id) : undefined;
  btn.querySelector('b')!.textContent = n ? `${placeName(n)}（${n.floor}）` : empty;
  btn.classList.toggle('empty', !n);
}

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
  if (mapPickFor) {
    S[mapPickFor] = id;
    mapPickFor = null;
    card.hidden = true;
    update();
    return;
  }
  const n = idx.nodes.get(id)!;
  card.hidden = false;
  card.replaceChildren();
  const title = document.createElement('b');
  title.textContent = placeName(n);
  const sub = document.createElement('div');
  sub.className = 'sub';
  sub.textContent = describeLocation(idx, id)!.text;
  card.append(title, sub);
  for (const [a, label] of [['from', '設為出發地'], ['to', '設為目的地'], ['x', '✕']] as const) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => {
      if (a !== 'x') { S[a] = id; if (n.name) Picker.remember(id); }
      card.hidden = true;
      update();
    };
    card.appendChild(b);
  }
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
  showField(fromBtn, S.from, '選擇出發地');
  showField(toBtn, S.to, '選擇目的地');
  document.querySelectorAll<HTMLButtonElement>('#modeTabs button').forEach(b => {
    const on = b.dataset.mode === S.mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  });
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
