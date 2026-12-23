import { describe, expect, it } from 'vitest';
import { findRoute, indexStation, validateStation } from '@polaris/core';
import { buildCore } from './trace-metro-core.ts';

const station = buildCore();
const idx = indexStation(station);

describe('北車核心路網描圖草稿', () => {
  it('通過驗證，沒有錯誤', () => {
    expect(validateStation(station).filter(i => i.level === 'error')).toEqual([]);
  });

  it('標為模擬資料，並註明來源與 ODbL', () => {
    expect(station.meta.simulated).toBe(true);
    expect(station.meta.note).toContain('ODbL');
  });

  it('B1–B3 都有對齊的底圖，B4 沒有', () => {
    expect(station.floors.filter(f => f.plan).map(f => f.id)).toEqual(['B1', 'B2', 'B3']);
  });

  it('台鐵月台到淡水信義線：出台鐵、進捷運，各過一次閘門', () => {
    const r = findRoute(idx, 'TRA_P3_W', 'RP_C', { mode: 'normal' })!;
    expect(r.gates).toBe(2);
    expect(r.nodes).toContain('B3_F_W2');
  });

  it('輪椅模式在台鐵月台到板南線之間全程不走樓梯', () => {
    const r = findRoute(idx, 'TRA_P3_W', 'BLP_C', { mode: 'wheelchair' })!;
    expect(r.usesStairs).toBe(false);
    expect(r.steps.some(s => s.edge.type === 'stairs' || s.edge.type === 'escalator')).toBe(false);
  });

  it('M1–M8 出口全部連得到板南線月台', () => {
    for (const code of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8']) {
      expect(findRoute(idx, code, 'BLP_C', { mode: 'normal' }), code).not.toBeNull();
    }
  });
});
