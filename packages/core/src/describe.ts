import type { StationIndex } from './station.ts';
import type { RouteStep } from './route.ts';

const VERB = { stairs: '走樓梯', escalator: '搭手扶梯', elevator: '搭電梯' } as const;

/** 人類可理解的位置描述，例如「B1 Z區麥當勞旁，距離 Z8 出口約 30 公尺」 */
export function describeLocation(idx: StationIndex, id: string) {
  const n = idx.nodes.get(id);
  if (!n) return null;
  let near: typeof n | undefined, best = Infinity;
  if (n.kind !== 'exit') {
    for (const m of idx.nodes.values()) {
      if (m.kind !== 'exit' || m.floor !== n.floor || !m.code) continue;
      const d = Math.hypot(m.x - n.x, m.z - n.z);
      if (d < best) { best = d; near = m; }
    }
  }
  const where = `${n.floor} ${n.zone}${n.landmark}`;
  const tail = n.kind === 'exit' && n.code ? `，面向 ${n.code} 出口`
    : near ? `，距離 ${near.code} 出口約 ${Math.max(5, Math.round(best / 5) * 5)} 公尺` : '';
  return { where, tail, text: where + tail };
}

/** 節點的稱呼：沒有名稱的路口改用位置描述 */
export const placeName = (n: { name: string; landmark: string; zone: string }) => n.name || n.landmark || n.zone;

export function describeStep(idx: StationIndex, s: RouteStep): string {
  const na = idx.nodes.get(s.from)!, nb = idx.nodes.get(s.to)!;
  const a = { ...na, name: placeName(na) }, b = { ...nb, name: placeName(nb) };
  const t = s.edge.type;
  if (t === 'walk') return `從「${a.name}」走到「${b.name}」（約 ${s.edge.dist} 公尺）`;
  if (t === 'gate') {
    const entering = b.area !== 'free';
    return `${entering ? '刷卡進站' : '刷卡出站'}：通過「${entering ? b.name : a.name}」`;
  }
  if (a.floor === b.floor) return `${VERB[t]}（同層）：${a.name} → ${b.name}`;
  return `${VERB[t]} ${a.floor} → ${b.floor}（到「${b.name}」）`;
}
