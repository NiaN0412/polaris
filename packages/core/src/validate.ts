import type { Station } from './types.ts';

export interface Issue { level: 'error' | 'warn'; msg: string }

/** 檢查資料完整性：參照、跨付費區、跨樓層、強連通（不會被單向邊困住）。 */
export function validateStation(st: Station): Issue[] {
  const issues: Issue[] = [];
  const err = (msg: string) => issues.push({ level: 'error', msg });
  const warn = (msg: string) => issues.push({ level: 'warn', msg });

  const floors = new Set(st.floors.map(f => f.id));
  const nodes = new Map<string, Station['nodes'][number]>();
  for (const n of st.nodes) {
    if (nodes.has(n.id)) err(`節點 id 重複：${n.id}`);
    nodes.set(n.id, n);
    if (!floors.has(n.floor)) err(`節點 ${n.id} 的樓層 ${n.floor} 未定義`);
  }

  const edgeIds = new Set<string>();
  for (const e of st.edges) {
    if (edgeIds.has(e.id)) err(`邊 id 重複：${e.id}`);
    edgeIds.add(e.id);
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) { err(`邊 ${e.id} 參照不存在的節點`); continue; }
    if (e.dist <= 0) err(`邊 ${e.id} 距離必須 > 0`);
    if (a.area !== b.area && e.type !== 'gate') err(`邊 ${e.id} 跨越 ${a.area} ↔ ${b.area} 但不是 gate`);
    if (a.area === b.area && e.type === 'gate') warn(`gate 邊 ${e.id} 兩端在同一區（${a.area}）`);
    if (a.floor !== b.floor && (e.type === 'walk' || e.type === 'gate')) err(`邊 ${e.id} 跨樓層卻是 ${e.type}`);
    if (e.type === 'escalator' && !e.oneway) warn(`手扶梯 ${e.id} 未標示方向（oneway）`);
  }

  // 強連通：從第一個節點出發，正向與反向都要能到達所有節點
  const ids = [...nodes.keys()];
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
      if (!f.has(id)) err(`節點 ${id} 無法從 ${ids[0]} 抵達`);
      else if (!b.has(id)) err(`節點 ${id} 進得去但出不來（單向邊造成死路）`);
    }
  }
  return issues;
}
