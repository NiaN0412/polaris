import { describe, expect, it } from 'vitest';
import sample from '../../../data/station.sample.json' with { type: 'json' };
import {
  confidence, describeLocation, findRoute, indexStation, loadStation, validateStation,
  type RawStation, type Route, type Station,
} from './index.ts';

const station = loadStation(sample as unknown as RawStation);
const idx = indexStation(station);
const NOON = 12 * 60;

/** 走某條 oneway 邊時，方向一定要和邊的 from→to 相同 */
const respectsOneway = (r: Route) => r.steps.every(s => !s.edge.oneway || s.from === s.edge.from);

function tiny(edges: RawStation['edges'], areas: Record<string, string> = {}): Station {
  const ids = [...new Set(edges.flatMap(e => [e.from, e.to]))];
  return loadStation({
    meta: { name: 't', version: 2, simulated: true },
    floors: [{ id: 'F', name: 'F', level: 0 }],
    nodes: ids.map(id => ({ id, name: id, floor: 'F', x: 0, z: 0, kind: 'poi', area: (areas[id] ?? 'free') as 'free', zone: '', landmark: '' })),
    edges,
  });
}

describe('示意資料', () => {
  it('通過驗證，沒有 error', () => {
    expect(validateStation(station).filter(i => i.level === 'error')).toEqual([]);
  });
});

describe('findRoute', () => {
  it('不逆向搭手扶梯（K區中央 → 站前廣場，往上的手扶梯不存在）', () => {
    for (const mode of ['normal', 'luggage', 'rush'] as const) {
      const r = findRoute(idx, 'K_MID', 'PLAZA', { mode, minuteOfDay: NOON })!;
      expect(r).not.toBeNull();
      expect(respectsOneway(r)).toBe(true);
      expect(r.steps.some(s => s.edge.type === 'escalator')).toBe(false);
    }
  });

  it('行李箱模式有替代路線時不走樓梯', () => {
    const r = findRoute(idx, 'K_MID', 'PLAZA', { mode: 'luggage', minuteOfDay: NOON })!;
    expect(r.usesStairs).toBe(false);
  });

  it('輪椅模式只用電梯換樓層', () => {
    const r = findRoute(idx, 'PLAZA', 'RED_PLAT', { mode: 'wheelchair', minuteOfDay: NOON })!;
    expect(r).not.toBeNull();
    const vertical = r.steps.filter(s => ['stairs', 'escalator', 'elevator'].includes(s.edge.type));
    expect(vertical.length).toBeGreaterThan(0);
    expect(vertical.every(s => s.edge.type === 'elevator')).toBe(true);
  });

  it('進月台要過一次閘門', () => {
    const r = findRoute(idx, 'Z8', 'BL_PLAT', { mode: 'normal', minuteOfDay: NOON })!;
    expect(r.gates).toBe(1);
  });

  it('不會為了抄近路穿越付費區', () => {
    const st = tiny([
      { from: 'A', to: 'B', type: 'walk', dist: 300 },
      { from: 'A', to: 'P1', type: 'gate', dist: 5 },
      { from: 'P1', to: 'P2', type: 'walk', dist: 10 },
      { from: 'P2', to: 'B', type: 'gate', dist: 5 },
    ], { P1: 'paid:MRT', P2: 'paid:MRT' });
    const r = findRoute(indexStation(st), 'A', 'B', { mode: 'normal' })!;
    expect(r.gates).toBe(0);
    expect(r.nodes).toEqual(['A', 'B']);
  });

  it('營業時間外的通道不能走', () => {
    expect(findRoute(idx, 'B1_CEN', 'Y22', { mode: 'normal', minuteOfDay: 23 * 60 })).toBeNull();
    expect(findRoute(idx, 'B1_CEN', 'Y22', { mode: 'normal', minuteOfDay: NOON })).not.toBeNull();
  });

  it('封閉的邊會繞路，全部封閉則無路', () => {
    const now = Date.now() / 1000;
    const closed = (ids: string[]) => Object.fromEntries(ids.map(id => [id, { status: 'closed' as const, verifiedAt: now }]));
    const base = findRoute(idx, 'B1_CEN', 'Z_ES', { mode: 'normal', minuteOfDay: NOON })!;
    expect(base.nodes).toEqual(['B1_CEN', 'Z_ES']);
    const direct = base.steps[0]!.edge.id;
    const states = closed([direct]);
    // 一般模式：繞經 B2 → 板南線穿堂 → Z8 樓梯
    const detour = findRoute(idx, 'B1_CEN', 'Z_ES', { mode: 'normal', minuteOfDay: NOON, states, now })!;
    expect(detour).not.toBeNull();
    expect(detour.steps.some(s => s.edge.id === direct)).toBe(false);
    expect(detour.dist).toBeGreaterThan(base.dist);
    // 輪椅模式：唯一的繞路要走樓梯或往上的手扶梯（Z8 → 板南線穿堂只有往下），所以無路
    expect(findRoute(idx, 'B1_CEN', 'Z_ES', { mode: 'wheelchair', minuteOfDay: NOON, states, now })).toBeNull();
  });
});

describe('confidence', () => {
  const now = 1_000_000_000;
  it.each([
    [0, 'open', 100], [8, 'open', 80], [31, 'open', 50], [0, 'closed', 0],
  ] as const)('%i 天、%s → %i', (days, status, want) => {
    expect(confidence({ status, verifiedAt: now - days * 86400 }, now)).toBe(want);
  });
});

describe('validateStation', () => {
  it('抓出沒有閘門的跨區邊', () => {
    const st = tiny([{ from: 'A', to: 'P', type: 'walk', dist: 10 }], { P: 'paid:MRT' });
    expect(validateStation(st).some(i => i.level === 'error' && i.msg.includes('不是 gate'))).toBe(true);
  });
  it('抓出單向死路', () => {
    const st = tiny([
      { from: 'A', to: 'B', type: 'walk', dist: 10 },
      { from: 'B', to: 'C', type: 'escalator', dist: 10, oneway: true },
    ]);
    expect(validateStation(st).some(i => i.msg.includes('出不來'))).toBe(true);
  });
});

describe('describeLocation', () => {
  it('非出口節點會帶最近的出口距離', () => {
    expect(describeLocation(idx, 'Z_MC')!.text).toBe('B1 Z區麥當勞旁，距離 Z2 出口約 65 公尺');
  });
  it('出口節點描述為面向出口', () => {
    expect(describeLocation(idx, 'Z8')!.text).toBe('B1 Z區Z8出口旁，面向 Z8 出口');
  });
});
