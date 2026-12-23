/**
 * OpenStreetMap → Polaris 站點資料（草稿）。
 *
 *   npm run import:osm -- --fetch                       下載北車範圍的 OSM 資料到 data/osm/map.json
 *   npm run import:osm                                  轉換成 data/station.osm.json
 *   npm run import:osm -- <map.json> <輸出.json>
 *
 * 產出的資料衍生自 OSM，授權為 ODbL 1.0（© OpenStreetMap contributors）。
 * OSM 的樓層標記並不一致，匯入結果一定要用編輯器檢查、再到現場確認。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  edgeId, PER_LEVEL, validateStation,
  type Area, type EdgeType, type FloorDef, type NodeKind, type Station, type StationEdge, type StationNode,
} from '@polaris/core';

// ----------------------------------------------------------------------
// OSM 型別與小工具
// ----------------------------------------------------------------------
type Tags = Record<string, string>;
export interface OsmNode { type: 'node'; id: number; lat: number; lon: number; tags?: Tags }
export interface OsmWay { type: 'way'; id: number; nodes: number[]; tags?: Tags }
export type OsmElement = OsmNode | OsmWay | { type: 'relation'; id: number; tags?: Tags };

/** 北車範圍（經度 W,S,E,N） */
export const BBOX = [121.508, 25.043, 121.524, 25.0505] as const;
/** 座標原點：台北車站中央 */
const LAT0 = 25.0478, LON0 = 121.517;
const MX = 111_320 * Math.cos((LAT0 * Math.PI) / 180), MZ = 110_574;

/**
 * 解析 OSM level：「-1」「-1;0」「-2--1」（範圍）「-1-0」。夾層（-0.5）歸到下面那層（地下夾層算 B1）。
 * 回傳由小到大、不重複的整數樓層。
 */
export function parseLevels(v: string | undefined): number[] {
  if (!v) return [];
  const out = new Set<number>();
  for (const raw of v.split(';')) {
    const p = raw.trim();
    const range = /^(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)$/.exec(p);
    if (range) {
      let a = Number(range[1]), b = Number(range[2]);
      if (a > b) [a, b] = [b, a];
      for (let l = Math.ceil(a); l <= Math.floor(b); l++) out.add(l);
    } else if (/^-?\d+(?:\.\d+)?$/.test(p)) out.add(Math.floor(Number(p)) + 0);   // + 0：把 -0 變成 0
  }
  return [...out].sort((a, b) => a - b);
}

export const floorIdOf = (level: number) => (level >= 0 ? `${level + 1}F` : `B${-level}`);
const floorName = (level: number) => (level === 0 ? '1F 地面' : level > 0 ? `${level + 1}F` : `B${-level} 地下${'一二三四五六七八'[-level - 1] ?? -level}樓`);

/** 營運單位 → 付費區 */
function operatorArea(text: string): Area | null {
  if (/高鐵|THSR|High Speed/i.test(text)) return 'paid:THSR';
  if (/桃園|機場捷運|Taoyuan/i.test(text)) return 'paid:A1';
  if (/臺鐵|台鐵|臺灣鐵路|台灣鐵路|TRA\b|Railway/i.test(text)) return 'paid:TRA';
  if (/捷運|Metro|MRT/i.test(text)) return 'paid:MRT';
  return null;
}

const ZONE_BY_MALL: [RegExp, string][] = [[/台北地下街|臺北地下街/, 'Y區'], [/站前地下街/, 'Z區'], [/中山地下街/, 'R區'], [/東森|K區/, 'K區']];

// ----------------------------------------------------------------------
// 匯入
// ----------------------------------------------------------------------
export interface ImportOptions { minLevel?: number; maxLevel?: number; source?: string }
export interface ImportReport {
  ways: number; droppedNodes: number; components: number;
  unattached: string[]; leaks: string[]; notes: string[];
}

interface GNode { key: string; osm: number; level: number; x: number; z: number; tags: Tags; wayNames: string[] }
interface GEdge { a: string; b: string; type: EdgeType; len: number; oneway?: boolean; note?: string }

const PED = new Set(['corridor', 'footway', 'steps', 'pedestrian', 'path', 'elevator']);

export function importOsm(elements: OsmElement[], opts: ImportOptions = {}): { station: Station; report: ImportReport } {
  const minLevel = opts.minLevel ?? -4, maxLevel = opts.maxLevel ?? 0;
  const report: ImportReport = { ways: 0, droppedNodes: 0, components: 0, unattached: [], leaks: [], notes: [] };
  const osmNodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];
  for (const e of elements) {
    if (e.type === 'node') osmNodes.set(e.id, e);
    else if (e.type === 'way') ways.push(e);
  }
  const xz = (id: number) => { const n = osmNodes.get(id)!; return { x: (n.lon - LON0) * MX, z: -(n.lat - LAT0) * MZ }; };
  const inRange = (l: number) => l >= minLevel && l <= maxLevel;

  const gnodes = new Map<string, GNode>();
  const gedges: GEdge[] = [];
  const keyOf = (osm: number, level: number) => `${osm}@${level}`;
  const ensure = (osm: number, level: number, wayName?: string) => {
    const key = keyOf(osm, level);
    let g = gnodes.get(key);
    if (!g) {
      const p = xz(osm);
      g = { key, osm, level, ...p, tags: osmNodes.get(osm)?.tags ?? {}, wayNames: [] };
      gnodes.set(key, g);
    }
    if (wayName) g.wayNames.push(wayName);
    return g;
  };
  const segLen = (ids: number[]) => {
    let d = 0;
    for (let i = 1; i < ids.length; i++) { const a = xz(ids[i - 1]!), b = xz(ids[i]!); d += Math.hypot(a.x - b.x, a.z - b.z); }
    return d;
  };

  // ---- 1. 挑出室內步行的 way，決定樓層 ----
  type Picked = { w: OsmWay; levels: number[]; platform: boolean };
  const picked: Picked[] = [];
  for (const w of ways) {
    const t = w.tags ?? {};
    const platform = t.railway === 'platform' || t.public_transport === 'platform';
    if (!PED.has(t.highway ?? '') && t.indoor !== 'corridor' && !platform) continue;
    if (w.nodes.some(id => !osmNodes.has(id))) continue;           // bbox 邊緣不完整的 way
    let levels = parseLevels(t.level ?? t.repeat_on);
    if (!levels.length) {
      const layer = Number(t.layer);
      if (Number.isFinite(layer) && layer < 0 && (t.indoor || t.tunnel || t.highway === 'steps' || t.highway === 'corridor')) levels = [layer];
    }
    levels = levels.filter(inRange);
    if (levels.length) picked.push({ w, levels, platform });
  }
  report.ways = picked.length;

  const typeOf = (t: Tags): EdgeType =>
    t.highway === 'elevator' ? 'elevator'
      : t.highway === 'steps' ? (t.conveying && t.conveying !== 'no' ? 'escalator' : 'stairs')
        : 'walk';

  // ---- 2. 單一樓層的 way：每一段都是一條邊 ----
  const nodeLevels = new Map<number, Set<number>>();
  for (const { w, levels } of picked) {
    if (levels.length !== 1) continue;
    const level = levels[0]!, t = w.tags ?? {}, type = typeOf(t);
    for (let i = 0; i < w.nodes.length; i++) {
      ensure(w.nodes[i]!, level, t.name);
      (nodeLevels.get(w.nodes[i]!) ?? nodeLevels.set(w.nodes[i]!, new Set()).get(w.nodes[i]!)!).add(level);
      if (i === 0) continue;
      const a = w.nodes[i - 1]!, b = w.nodes[i]!;
      if (a === b) continue;
      const e: GEdge = { a: keyOf(a, level), b: keyOf(b, level), type, len: segLen([a, b]) };
      if (type === 'escalator') applyConveying(e, t);
      gedges.push(e);
    }
  }

  function applyConveying(e: GEdge, t: Tags) {
    if (t.conveying === 'forward') e.oneway = true;
    else if (t.conveying === 'backward') { [e.a, e.b] = [e.b, e.a]; e.oneway = true; }
    else e.note = `OSM：手扶梯方向未知（conveying=${t.conveying}）`;
  }

  // ---- 3. 跨樓層的 way（樓梯、手扶梯、坡道）：整條變成一條邊 ----
  for (const { w, levels } of picked) {
    if (levels.length < 2) continue;
    const t = w.tags ?? {};
    const first = w.nodes[0]!, last = w.nodes[w.nodes.length - 1]!;
    const lo = levels[0]!, hi = levels[levels.length - 1]!;
    const known = (osm: number) => {
      const ls = [...(nodeLevels.get(osm) ?? [])].filter(l => levels.includes(l));
      if (ls.length) return ls;
      return parseLevels(osmNodes.get(osm)?.tags?.level).filter(l => levels.includes(l));
    };
    const ka = known(first), kb = known(last);
    let la: number | undefined = ka.length === 1 ? ka[0] : undefined;
    let lb: number | undefined = kb.length === 1 ? kb[0] : undefined;
    let guessed = false;
    if (la === undefined && lb === undefined) {
      guessed = true;
      [la, lb] = t.incline === 'down' ? [hi, lo] : [lo, hi];
    } else if (la === undefined) { la = lb === lo ? hi : lo; guessed = !ka.length; }
    else if (lb === undefined) { lb = la === lo ? hi : lo; guessed = !kb.length; }
    let type = typeOf(t);
    let note: string | undefined;
    if (type === 'walk' && la !== lb) { type = 'stairs'; note = 'OSM：跨樓層通道（可能是坡道），暫當樓梯處理'; }
    if (guessed) note = [note, 'OSM：樓梯端點的樓層是推測的'].filter(Boolean).join('；');
    ensure(first, la!, t.name); ensure(last, lb!, t.name);
    const e: GEdge = {
      a: keyOf(first, la!), b: keyOf(last, lb!), type,
      len: segLen(w.nodes) + Math.abs(la! - lb!) * (PER_LEVEL[type] ?? 0), note,
    };
    if (type === 'escalator') applyConveying(e, t);
    gedges.push(e);
  }

  // ---- 4. 同一個 OSM 點出現在不同樓層 ----
  const byOsm = new Map<number, GNode[]>();
  for (const g of gnodes.values()) (byOsm.get(g.osm) ?? byOsm.set(g.osm, []).get(g.osm)!).push(g);

  const nearest = (x: number, z: number, level: number, max: number, skipOsm?: number) => {
    let best: GNode | undefined, bd = max;
    for (const g of gnodes.values()) {
      if (g.level !== level || g.osm === skipOsm) continue;
      const d = Math.hypot(g.x - x, g.z - z);
      if (d < bd) { bd = d; best = g; }
    }
    return best ? { g: best, d: bd } : undefined;
  };

  // 電梯：每一層各一個節點，相鄰樓層用電梯邊串起來
  for (const n of osmNodes.values()) {
    if (n.tags?.highway !== 'elevator') continue;
    const levels = new Set([...parseLevels(n.tags.level), ...(byOsm.get(n.id) ?? []).map(g => g.level)].filter(inRange));
    if (levels.size < 2) { if (levels.size) report.unattached.push(`電梯 ${n.id}（只有一層：${[...levels].join()}）`); continue; }
    const p = xz(n.id);
    const stops: GNode[] = [];
    for (const l of [...levels].sort((a, b) => a - b)) {
      let g = gnodes.get(keyOf(n.id, l));
      if (!g) {
        const near = nearest(p.x, p.z, l, 20);
        if (!near) continue;
        g = ensure(n.id, l);
        gedges.push({ a: g.key, b: near.g.key, type: 'walk', len: near.d, note: 'OSM：電梯自動連到最近的通道' });
      }
      stops.push(g);
    }
    if (stops.length < 2) { report.unattached.push(`電梯 ${n.tags.name ?? n.id}（附近找不到各樓層的通道）`); continue; }
    for (let i = 1; i < stops.length; i++) {
      gedges.push({ a: stops[i - 1]!.key, b: stops[i]!.key, type: 'elevator', len: Math.abs(stops[i]!.level - stops[i - 1]!.level) * PER_LEVEL.elevator! });
    }
  }
  // 其他出現在兩層以上、又不是電梯的點：多半是標錯，先用樓梯接起來並註記
  for (const [osm, gs] of byOsm) {
    if (gs.length < 2 || osmNodes.get(osm)?.tags?.highway === 'elevator') continue;
    gs.sort((a, b) => a.level - b.level);
    for (let i = 1; i < gs.length; i++) {
      gedges.push({ a: gs[i - 1]!.key, b: gs[i]!.key, type: 'stairs', len: (gs[i]!.level - gs[i - 1]!.level) * PER_LEVEL.stairs!, note: 'OSM：同一個點出現在兩層，請確認是不是樓梯' });
    }
  }

  // ---- 5. 出入口：不在路網上的，接到最近的通道 ----
  for (const n of osmNodes.values()) {
    const t = n.tags ?? {};
    if (t.railway !== 'subway_entrance' && !(t.entrance && t.ref)) continue;
    if (byOsm.has(n.id)) continue;
    const p = xz(n.id);
    const lv = parseLevels(t.level).filter(inRange);
    let near: ReturnType<typeof nearest>;
    for (const l of lv.length ? lv : [maxLevel]) { near = nearest(p.x, p.z, l, 30); if (near) break; }
    if (!near) { report.unattached.push(`出口 ${t.ref ?? t.name ?? n.id}`); continue; }
    const g = ensure(n.id, near.g.level);
    gedges.push({ a: g.key, b: near.g.key, type: 'walk', len: near.d, note: 'OSM：出口自動連到最近的通道' });
  }

  // ---- 6. 只留最大的連通區塊 ----
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b); };
  for (const e of gedges) { link(e.a, e.b); link(e.b, e.a); }
  const comp = new Map<string, number>();
  const sizes: number[] = [];
  for (const k of gnodes.keys()) {
    if (comp.has(k)) continue;
    const id = sizes.length, stack = [k];
    comp.set(k, id);
    let size = 0;
    while (stack.length) {
      const v = stack.pop()!; size++;
      for (const w of adj.get(v) ?? []) if (!comp.has(w)) { comp.set(w, id); stack.push(w); }
    }
    sizes.push(size);
  }
  const main = sizes.indexOf(Math.max(...sizes));
  report.components = sizes.length;
  for (const [k, c] of comp) if (c !== main) { gnodes.delete(k); report.droppedNodes++; }
  let edges = gedges.filter(e => gnodes.has(e.a) && gnodes.has(e.b) && e.a !== e.b);

  // ---- 7. 付費區：從月台往外填，碰到閘門就停 ----
  const isGate = (g: GNode) => g.tags.barrier === 'turnstile' || g.tags.railway === 'ticket_validator' || g.tags.railway === 'faregate';
  const area = new Map<string, Area>();
  const neighbors = new Map<string, string[]>();
  for (const e of edges) {
    (neighbors.get(e.a) ?? neighbors.set(e.a, []).get(e.a)!).push(e.b);
    (neighbors.get(e.b) ?? neighbors.set(e.b, []).get(e.b)!).push(e.a);
  }
  const isExit = (g: GNode) => g.tags.railway === 'subway_entrance' || !!g.tags.entrance;
  const platformSeeds: { area: Area; keys: string[]; name: string; way: OsmWay }[] = [];
  for (const { w, levels, platform } of picked) {
    if (!platform) continue;
    const t = w.tags ?? {};
    const a = operatorArea([t.operator, t.network, t.name].filter(Boolean).join(' '))
      ?? (levels.every(l => l <= -3) ? 'paid:MRT' : null);
    const keys = w.nodes.flatMap(id => levels.map(l => keyOf(id, l))).filter(k => gnodes.has(k));
    if (!a) { report.notes.push(`月台 ${t.name ?? w.id} 認不出營運單位，未設付費區`); continue; }
    if (keys.length) platformSeeds.push({ area: a, keys, name: t.name ?? t.ref ?? String(w.id), way: w });
  }
  for (const seed of platformSeeds) {
    if (seed.keys.every(k => area.has(k))) continue;
    const fill = new Set<string>(), stack = seed.keys.filter(k => !isGate(gnodes.get(k)!));
    stack.forEach(k => fill.add(k));
    let leak: GNode | undefined;
    while (stack.length && !leak) {
      const v = stack.pop()!;
      for (const w of neighbors.get(v) ?? []) {
        const g = gnodes.get(w)!;
        if (fill.has(w) || isGate(g)) continue;
        if (isExit(g)) { leak = g; break; }
        fill.add(w); stack.push(w);
      }
    }
    if (leak) {
      report.leaks.push(`${seed.name}（${seed.area}）：沒有閘門擋住，會一路走到出口 ${leak.tags.ref ?? leak.tags.name ?? leak.osm}，先當非付費區`);
      continue;
    }
    for (const k of fill) {
      const prev = area.get(k);
      if (prev && prev !== seed.area) report.notes.push(`節點 ${k} 同時屬於 ${prev} 與 ${seed.area}`);
      else area.set(k, seed.area);
    }
  }
  const areaOf = (k: string): Area => area.get(k) ?? 'free';
  edges = edges.map(e => (areaOf(e.a) !== areaOf(e.b) ? { ...e, type: 'gate' as EdgeType, note: e.note } : e));

  // ---- 8. 合併中間的轉折點（度數 2、沒有標籤、同區同層的平路）----
  const interesting = (g: GNode) =>
    isGate(g) || isExit(g) || g.tags.highway === 'elevator' || !!g.tags.name || !!g.tags.ref;
  let changed = true;
  while (changed) {
    changed = false;
    const inc = new Map<string, number[]>();
    edges.forEach((e, i) => { (inc.get(e.a) ?? inc.set(e.a, []).get(e.a)!).push(i); (inc.get(e.b) ?? inc.set(e.b, []).get(e.b)!).push(i); });
    const removed = new Set<number>();
    const added: GEdge[] = [];
    for (const [k, list] of inc) {
      if (list.length !== 2 || list.some(i => removed.has(i))) continue;
      const g = gnodes.get(k)!;
      if (interesting(g)) continue;
      const [e1, e2] = [edges[list[0]!]!, edges[list[1]!]!];
      if (e1.type !== 'walk' || e2.type !== 'walk' || e1.oneway || e2.oneway) continue;
      const o1 = e1.a === k ? e1.b : e1.a, o2 = e2.a === k ? e2.b : e2.a;
      if (o1 === o2 || areaOf(o1) !== areaOf(k) || areaOf(o2) !== areaOf(k)) continue;
      removed.add(list[0]!); removed.add(list[1]!);
      added.push({ a: o1, b: o2, type: 'walk', len: e1.len + e2.len, note: e1.note ?? e2.note });
      gnodes.delete(k);
      changed = true;
    }
    edges = [...edges.filter((_, i) => !removed.has(i)), ...added];
  }
  // 重複的邊只留最短的
  const best = new Map<string, GEdge>();
  for (const e of edges) {
    const k = [e.a, e.b].sort().join('|') + e.type + (e.oneway ? `>${e.a}` : '');
    const prev = best.get(k);
    if (!prev || e.len < prev.len) best.set(k, e);
  }
  edges = [...best.values()];

  // ---- 9. 轉成 Polaris 格式 ----
  const levelsUsed = [...new Set([...gnodes.values()].map(g => g.level))].sort((a, b) => b - a);
  const floors: FloorDef[] = levelsUsed.map(l => ({ id: floorIdOf(l), name: floorName(l), level: l }));
  const multi = new Set([...gnodes.values()].map(g => g.osm).filter((o, i, all) => all.indexOf(o) !== i));
  const idOf = (g: GNode) => (multi.has(g.osm) ? `n${g.osm}_${floorIdOf(g.level)}` : `n${g.osm}`);

  const pois = [...osmNodes.values()].filter(n => n.tags?.name && (n.tags.shop || n.tags.amenity) && n.tags.level)
    .map(n => ({ name: n.tags!.name!, levels: parseLevels(n.tags!.level), ...xz(n.id) }));
  const exits = [...gnodes.values()].filter(g => isExit(g) && g.tags.ref);

  const nodes: StationNode[] = [...gnodes.values()].map(g => {
    const t = g.tags;
    const kind: NodeKind = isGate(g) ? 'gate' : isExit(g) ? 'exit' : t.highway === 'elevator' ? 'elevator' : 'junction';
    const mall = g.wayNames.find(n => ZONE_BY_MALL.some(([re]) => re.test(n)));
    let zone = mall ? ZONE_BY_MALL.find(([re]) => re.test(mall))![1] : '';
    if (!zone) {
      let bd = 60;
      for (const x of exits) {
        const d = Math.hypot(x.x - g.x, x.z - g.z), letter = x.tags.ref![0]!;
        if (d < bd && 'YZKR'.includes(letter)) { bd = d; zone = `${letter}區`; }
      }
    }
    let landmark = '', ld = 20;
    for (const p of pois) {
      if (!p.levels.includes(g.level)) continue;
      const d = Math.hypot(p.x - g.x, p.z - g.z);
      if (d < ld) { ld = d; landmark = `${p.name}旁`; }
    }
    const name = t.name ?? (kind === 'exit' ? `${t.ref} 出口` : kind === 'elevator' ? '電梯' : kind === 'gate' ? '閘門' : '');
    const n: StationNode = {
      id: idOf(g), name, floor: floorIdOf(g.level), x: round1(g.x), z: round1(g.z),
      kind, area: areaOf(g.key), zone, landmark,
    };
    if (t.ref && kind === 'exit') n.code = t.ref;
    return n;
  });
  const byKey = new Map([...gnodes.values()].map(g => [g.key, idOf(g)]));

  // 每個月台挑一個代表節點，標成 platform
  for (const seed of platformSeeds) {
    const pts = seed.way.nodes.map(xz);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
    const cands = nodes.filter(n => seed.keys.some(k => byKey.get(k) === n.id) && n.kind === 'junction');
    const pick = cands.sort((a, b) => Math.hypot(a.x - cx, a.z - cz) - Math.hypot(b.x - cx, b.z - cz))[0];
    if (pick) { pick.kind = 'platform'; pick.name = seed.name; }
  }

  const stationEdges: StationEdge[] = edges.map(e => {
    const se: StationEdge = { id: '', from: byKey.get(e.a)!, to: byKey.get(e.b)!, type: e.type, dist: Math.max(0.5, Math.round(e.len * 2) / 2) };
    if (e.oneway) se.oneway = true;
    if (e.note) se.note = e.note;
    se.id = edgeId(se);
    return se;
  });
  // id 不重複
  const seen = new Map<string, number>();
  for (const e of stationEdges) {
    const n = seen.get(e.id) ?? 0;
    seen.set(e.id, n + 1);
    if (n) e.id = `${e.id}~${n + 1}`;
  }

  const station: Station = {
    meta: {
      name: '台北車站（OSM 匯入草稿）', version: 2, simulated: true,
      note: `由 OpenStreetMap 匯入（© OpenStreetMap contributors，ODbL 1.0）${opts.source ? `，來源 ${opts.source}` : ''}。未經現場確認，OSM 的樓層標記可能有誤。`,
    },
    floors, nodes, edges: stationEdges,
  };
  return { station, report };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

// ----------------------------------------------------------------------
// CLI
// ----------------------------------------------------------------------
if (import.meta.main) {
  const ROOT = resolve(import.meta.dirname, '..');
  const args = process.argv.slice(2);
  const input = resolve(ROOT, args.find(a => !a.startsWith('--')) ?? 'data/osm/map.json');
  const output = resolve(ROOT, args.filter(a => !a.startsWith('--'))[1] ?? 'data/station.osm.json');

  if (args.includes('--fetch')) {
    const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${BBOX.join(',')}`;
    console.log(`下載 ${url}`);
    const res = await fetch(url, { headers: { 'User-Agent': 'polaris-indoor-import/0.1' } });
    if (!res.ok) { console.error(`下載失敗：HTTP ${res.status}`); process.exit(1); }
    mkdirSync(dirname(input), { recursive: true });
    writeFileSync(input, Buffer.from(await res.arrayBuffer()));
    console.log(`已存到 ${input}`);
  }

  const data = JSON.parse(readFileSync(input, 'utf8')) as { elements: OsmElement[]; timestamp?: string };
  const { station, report } = importOsm(data.elements, { source: `OSM API ${data.timestamp ?? ''}`.trim() });
  writeFileSync(output, JSON.stringify(station, null, 2) + '\n');

  const count = <T,>(arr: T[], f: (x: T) => string) => Object.entries(arr.reduce<Record<string, number>>((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([k, v]) => `${k} ${v}`).join('、');
  console.log(`\n採用 ${report.ways} 條 way；連通區塊 ${report.components} 個，只留最大的（捨棄 ${report.droppedNodes} 個節點）`);
  console.log(`節點 ${station.nodes.length}：${count(station.nodes, n => n.floor)}`);
  console.log(`  種類：${count(station.nodes, n => n.kind)}`);
  console.log(`  付費區：${count(station.nodes, n => n.area)}`);
  console.log(`邊 ${station.edges.length}：${count(station.edges, e => e.type)}`);
  console.log(`出口：${station.nodes.filter(n => n.code).map(n => n.code).sort().join(' ')}`);
  if (report.leaks.length) console.log(`\n付費區推不出來：\n  ${report.leaks.join('\n  ')}`);
  if (report.unattached.length) console.log(`\n接不上路網：\n  ${report.unattached.join('\n  ')}`);
  if (report.notes.length) console.log(`\n其他：\n  ${report.notes.slice(0, 20).join('\n  ')}${report.notes.length > 20 ? `\n  …共 ${report.notes.length} 則` : ''}`);
  const issues = validateStation(station);
  const errs = issues.filter(i => i.level === 'error');
  console.log(`\n驗證：${errs.length} 個錯誤、${issues.length - errs.length} 個警告`);
  const kinds = count(issues, i => i.msg.replace(/[\w>:~@-]+/g, '…').replace(/\d+/g, 'N'));
  console.log(`  ${kinds.split('、').join('\n  ')}`);
  console.log(`\n已寫入 ${output}`);
}
