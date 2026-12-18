import type { EdgeState, Mode, StationEdge } from './types.ts';
import { isOpenAt, type StationIndex } from './station.ts';

export interface RouteOptions {
  mode: Mode;
  /** 出發時間（當日分鐘數）；省略則不考慮營業時間 */
  minuteOfDay?: number;
  /** 事件層狀態；省略則視為全部開放、已驗證 */
  states?: Record<string, EdgeState>;
  /** 現在時間（epoch 秒），用於信心分數 */
  now?: number;
}

export interface RouteStep { from: string; to: string; edge: StationEdge }

export interface Route {
  steps: RouteStep[];
  nodes: string[];
  /** 公尺 */
  dist: number;
  /** 預估秒數 */
  seconds: number;
  usesStairs: boolean;
  gates: number;
}

/** 過閘門的額外成本：讓路線不會為了抄近路而進出付費區。 */
export const GATE_PENALTY = 400;

/** 信心分數：施工回報 0；已驗證 100；一週未驗證 80；一個月未驗證 50 */
export function confidence(state: EdgeState | undefined, now: number): number {
  if (!state) return 100;
  if (state.status === 'closed') return 0;
  const days = (now - state.verifiedAt) / 86400;
  return days < 7 ? 100 : days < 30 ? 80 : 50;
}

export function edgeCost(edge: StationEdge, opts: RouteOptions): number {
  const state = opts.states?.[edge.id];
  if (state?.status === 'closed') return Infinity;
  if (opts.minuteOfDay !== undefined && !isOpenAt(edge, opts.minuteOfDay)) return Infinity;

  const d = edge.dist, t = edge.type;
  let c: number;
  switch (opts.mode) {
    case 'luggage':
      c = t === 'stairs' ? (d + 20) * 100 : t === 'escalator' ? d + 15 : t === 'elevator' ? d + 10 : d;
      break;
    case 'wheelchair':
      c = t === 'stairs' || t === 'escalator' ? Infinity : t === 'elevator' ? d + 10 : d;
      break;
    case 'rush':
      c = t === 'elevator' ? d + 20 : d;
      break;
    default:
      c = t === 'stairs' ? d + 20 : t === 'escalator' ? d + 5 : t === 'elevator' ? d + 10 : d;
  }
  if (t === 'gate') c += GATE_PENALTY;
  const conf = confidence(state, opts.now ?? Date.now() / 1000);
  return c + (d * (100 - conf)) / 200;
}

const SPEED: Record<RouteOptions['mode'], number> = { normal: 1.2, luggage: 1.0, wheelchair: 0.9, rush: 1.6 };
const EXTRA_SECONDS: Record<StationEdge['type'], number> = { walk: 0, stairs: 15, escalator: 10, elevator: 45, gate: 8 };

/** 有向 Dijkstra。非 oneway 的邊兩個方向都可走。 */
export function findRoute(idx: StationIndex, from: string, to: string, opts: RouteOptions): Route | null {
  if (!idx.nodes.has(from) || !idx.nodes.has(to)) return null;
  if (from === to) return { steps: [], nodes: [from], dist: 0, seconds: 0, usesStairs: false, gates: 0 };

  const adj = new Map<string, { to: string; edge: StationEdge; cost: number }[]>();
  const push = (a: string, b: string, edge: StationEdge, cost: number) => {
    let list = adj.get(a);
    if (!list) adj.set(a, (list = []));
    list.push({ to: b, edge, cost });
  };
  for (const e of idx.station.edges) {
    const cost = edgeCost(e, opts);
    if (!Number.isFinite(cost)) continue;
    push(e.from, e.to, e, cost);
    if (!e.oneway) push(e.to, e.from, e, cost);
  }

  const dist = new Map<string, number>([[from, 0]]);
  const prev = new Map<string, RouteStep>();
  const heap = new MinHeap();
  heap.push(0, from);
  while (heap.size) {
    const [d, u] = heap.pop()!;
    if (d > (dist.get(u) ?? Infinity)) continue;
    if (u === to) break;
    for (const { to: v, edge, cost } of adj.get(u) ?? []) {
      const nd = d + cost;
      if (nd < (dist.get(v) ?? Infinity)) {
        dist.set(v, nd);
        prev.set(v, { from: u, to: v, edge });
        heap.push(nd, v);
      }
    }
  }
  if (!prev.has(to)) return null;

  const steps: RouteStep[] = [];
  for (let cur = to; cur !== from; ) {
    const s = prev.get(cur)!;
    steps.unshift(s);
    cur = s.from;
  }
  let meters = 0, seconds = 0;
  for (const { edge } of steps) {
    meters += edge.dist;
    seconds += edge.dist / SPEED[opts.mode] + EXTRA_SECONDS[edge.type];
  }
  return {
    steps,
    nodes: [from, ...steps.map(s => s.to)],
    dist: meters,
    seconds,
    usesStairs: steps.some(s => s.edge.type === 'stairs'),
    gates: steps.filter(s => s.edge.type === 'gate').length,
  };
}

class MinHeap {
  private a: [number, string][] = [];
  get size() { return this.a.length; }
  push(k: number, v: string) {
    const a = this.a;
    a.push([k, v]);
    for (let i = a.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (a[p]![0] <= a[i]![0]) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop(): [number, string] | undefined {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length && last) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l]![0] < a[m]![0]) m = l;
        if (r < a.length && a[r]![0] < a[m]![0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}
