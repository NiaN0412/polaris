import type { EdgeType, FloorPlan, StationNode } from './types.ts';

export interface XZ { x: number; z: number }

const rad = (deg = 0) => (deg * Math.PI) / 180;

/** 底圖像素 (u, v) → 世界座標（公尺）。rotation 為順時針角度。 */
export function planToWorld(p: FloorPlan, u: number, v: number): XZ {
  const c = Math.cos(rad(p.rotation)), s = Math.sin(rad(p.rotation));
  const du = u * p.scale, dv = v * p.scale;
  return { x: p.x + du * c - dv * s, z: p.z + du * s + dv * c };
}

/** 世界座標 → 底圖像素 (u, v)，planToWorld 的反函數。 */
export function worldToPlan(p: FloorPlan, x: number, z: number): { u: number; v: number } {
  const c = Math.cos(rad(p.rotation)), s = Math.sin(rad(p.rotation));
  const dx = x - p.x, dz = z - p.z;
  return { u: (dx * c + dz * s) / p.scale, v: (-dx * s + dz * c) / p.scale };
}

/**
 * 兩點校正：底圖上像素 a、b 之間的實際距離是 meters。
 * 回傳新的 plan：比例尺改正，並讓像素 a 的世界座標維持不變（使用者不會看到圖「跳走」）。
 */
export function calibratePlan(p: FloorPlan, a: { u: number; v: number }, b: { u: number; v: number }, meters: number): FloorPlan {
  const px = Math.hypot(b.u - a.u, b.v - a.v);
  if (!(px > 0) || !(meters > 0)) return p;
  const anchor = planToWorld(p, a.u, a.v);
  const next = { ...p, scale: meters / px };
  const moved = planToWorld(next, a.u, a.v);
  return { ...next, x: next.x + anchor.x - moved.x, z: next.z + anchor.z - moved.z };
}

/** 垂直移動每層的等效距離（公尺），用於新邊的預設值；實際值可在編輯器修改。 */
export const PER_LEVEL: Partial<Record<EdgeType, number>> = { stairs: 15, escalator: 12, elevator: 6 };

/** 依兩端座標與樓層差建議的邊長（公尺，取到 0.5）。 */
export function suggestDist(a: StationNode, b: StationNode, type: EdgeType, levelDiff = 0): number {
  const flat = Math.hypot(a.x - b.x, a.z - b.z);
  const d = flat + Math.abs(levelDiff) * (PER_LEVEL[type] ?? 0);
  return Math.max(0.5, Math.round(d * 2) / 2);
}
