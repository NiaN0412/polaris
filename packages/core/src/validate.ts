import type { Station, StationEdge, StationNode } from './types.ts';

/** node / edge：問題所在，編輯器據此跳到該處。 */
export interface Issue { level: 'error' | 'warn'; msg: string; node?: string; edge?: string }

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * 檢查資料完整性：參照、跨付費區、跨樓層、距離合理性、營業時間格式、
 * 付費區進出閘門、孤立節點、強連通（不會被單向邊困住）。
 */
export function validateStation(st: Station): Issue[] {
  const issues: Issue[] = [];
  const err = (msg: string, ref: Partial<Issue> = {}) => issues.push({ level: 'error', msg, ...ref });
  const warn = (msg: string, ref: Partial<Issue> = {}) => issues.push({ level: 'warn', msg, ...ref });

  const floors = new Set<string>();
  for (const f of st.floors) {
    if (floors.has(f.id)) err(`樓層 id 重複：${f.id}`);
    floors.add(f.id);
  }

  const nodes = new Map<string, StationNode>();
  for (const n of st.nodes) {
    if (nodes.has(n.id)) err(`節點 id 重複：${n.id}`, { node: n.id });
    nodes.set(n.id, n);
    if (!floors.has(n.floor)) err(`節點 ${n.id} 的樓層 ${n.floor} 未定義`, { node: n.id });
    if (!n.name.trim() && n.kind !== 'junction') warn(`節點 ${n.id} 沒有名稱`, { node: n.id });
    if (!Number.isFinite(n.x) || !Number.isFinite(n.z)) err(`節點 ${n.id} 座標不是數字`, { node: n.id });
  }

  const edgeIds = new Set<string>();
  const pairs = new Map<string, StationEdge>();
  const degree = new Map<string, number>();
  for (const e of st.edges) {
    const ref = { edge: e.id };
    if (edgeIds.has(e.id)) err(`邊 id 重複：${e.id}`, ref);
    edgeIds.add(e.id);
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) { err(`邊 ${e.id} 參照不存在的節點`, ref); continue; }
    degree.set(a.id, (degree.get(a.id) ?? 0) + 1);
    degree.set(b.id, (degree.get(b.id) ?? 0) + 1);
    if (e.from === e.to) err(`邊 ${e.id} 起訖是同一個節點`, ref);
    if (!(e.dist > 0)) err(`邊 ${e.id} 距離必須 > 0`, ref);
    if (a.area !== b.area && e.type !== 'gate') err(`邊 ${e.id} 跨越 ${a.area} ↔ ${b.area} 但不是閘門`, ref);
    if (a.area === b.area && e.type === 'gate') warn(`閘門 ${e.id} 兩端在同一區（${a.area}）`, ref);
    if (a.floor !== b.floor && (e.type === 'walk' || e.type === 'gate')) err(`邊 ${e.id} 跨樓層卻是 ${e.type}`, ref);
    if (a.floor === b.floor && (e.type === 'stairs' || e.type === 'escalator' || e.type === 'elevator')) {
      warn(`垂直移動的邊 ${e.id} 兩端在同一層`, ref);
    }
    if (e.type === 'escalator' && !e.oneway) warn(`手扶梯 ${e.id} 未標示方向（oneway）`, ref);
    if (e.hours && (!HHMM.test(e.hours.open) || !HHMM.test(e.hours.close))) err(`邊 ${e.id} 營業時間格式要是 HH:MM`, ref);
    if (a.floor === b.floor) {
      const straight = Math.hypot(a.x - b.x, a.z - b.z);
      if (e.dist < straight * 0.9 - 1) warn(`邊 ${e.id} 距離 ${e.dist} m 比直線距離 ${Math.round(straight)} m 還短`, ref);
    }
    // 同兩點、同類型的重複邊（含反向的雙向邊）
    const key = [e.from, e.to].sort().join('|') + ':' + e.type;
    const dup = pairs.get(key);
    if (dup && !(dup.oneway && e.oneway && dup.from !== e.from)) warn(`邊 ${e.id} 與 ${dup.id} 重複`, ref);
    pairs.set(key, e);
  }

  // 付費區：每一區都要有閘門可以進、也可以出
  const areas = new Set([...nodes.values()].map(n => n.area).filter(a => a !== 'free'));
  for (const area of areas) {
    let canEnter = false, canExit = false;
    for (const e of st.edges) {
      if (e.type !== 'gate') continue;
      const a = nodes.get(e.from)?.area, b = nodes.get(e.to)?.area;
      if (a === undefined || b === undefined) continue;
      if ((a !== area && b === area) || (!e.oneway && a === area && b !== area)) canEnter = true;
      if ((a === area && b !== area) || (!e.oneway && a !== area && b === area)) canExit = true;
    }
    if (!canEnter) err(`付費區 ${area} 沒有可以進入的閘門`);
    if (!canExit) err(`付費區 ${area} 沒有可以離開的閘門（進去會出不來）`);
  }

  // 孤立節點與強連通：從第一個節點出發，正向與反向都要能到達所有節點
  const isolated = new Set<string>();
  for (const id of nodes.keys()) {
    if (!degree.get(id)) { isolated.add(id); err(`節點 ${id} 沒有連到任何邊（孤立）`, { node: id }); }
  }
  const ids = [...nodes.keys()].filter(id => !isolated.has(id));
  if (ids.length) {
    const fwd = new Map<string, string[]>(), bwd = new Map<string, string[]>();
    const add = (m: Map<string, string[]>, a: string, b: string) => { (m.get(a) ?? m.set(a, []).get(a)!).push(b); };
    for (const e of st.edges) {
      if (!nodes.has(e.from) || !nodes.has(e.to)) continue;
      add(fwd, e.from, e.to); add(bwd, e.to, e.from);
      if (!e.oneway) { add(fwd, e.to, e.from); add(bwd, e.from, e.to); }
    }
    const reach = (m: Map<string, string[]>) => {
      const seen = new Set([ids[0]!]), stack = [ids[0]!];
      while (stack.length) for (const v of m.get(stack.pop()!) ?? []) if (!seen.has(v)) { seen.add(v); stack.push(v); }
      return seen;
    };
    const f = reach(fwd), b = reach(bwd);
    for (const id of ids) {
      if (!f.has(id)) err(`節點 ${id} 無法從 ${ids[0]} 抵達`, { node: id });
      else if (!b.has(id)) err(`節點 ${id} 進得去但出不來（單向邊造成死路）`, { node: id });
    }
  }
  return issues;
}
