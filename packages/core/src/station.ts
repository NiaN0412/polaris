import type { Station, StationEdge, StationNode } from './types.ts';

/** 原始 JSON 的邊可以省略 id，載入時補上。 */
export type RawEdge = Omit<StationEdge, 'id'> & { id?: string };
export type RawStation = Omit<Station, 'edges'> & { edges: RawEdge[] };

export const edgeId = (e: Pick<StationEdge, 'from' | 'to' | 'type'>) => `${e.from}>${e.to}:${e.type}`;

export function loadStation(raw: RawStation): Station {
  return { ...raw, edges: raw.edges.map(e => ({ ...e, id: e.id ?? edgeId(e) })) };
}

export interface StationIndex {
  station: Station;
  nodes: Map<string, StationNode>;
  edges: Map<string, StationEdge>;
}

export function indexStation(station: Station): StationIndex {
  return {
    station,
    nodes: new Map(station.nodes.map(n => [n.id, n])),
    edges: new Map(station.edges.map(e => [e.id, e])),
  };
}

/** "HH:MM" → 當日分鐘數 */
export const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export function isOpenAt(edge: StationEdge, minuteOfDay: number): boolean {
  if (!edge.hours) return true;
  const o = toMinutes(edge.hours.open), c = toMinutes(edge.hours.close);
  return o <= c ? minuteOfDay >= o && minuteOfDay < c : minuteOfDay >= o || minuteOfDay < c;
}
