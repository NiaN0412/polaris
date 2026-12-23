import { describe, expect, it } from 'vitest';
import sample from '../../../data/station.sample.json' with { type: 'json' };
import {
  calibratePlan, confidence, describeLocation, findRoute, indexStation, loadStation, placeName, planToWorld,
  suggestDist, validateStation, worldToPlan,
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
    const issue = validateStation(st).find(i => i.level === 'error' && i.msg.includes('不是閘門'));
    expect(issue?.edge).toBe('A>P:walk');
  });
  it('抓出單向死路', () => {
    const st = tiny([
      { from: 'A', to: 'B', type: 'walk', dist: 10 },
      { from: 'B', to: 'C', type: 'escalator', dist: 10, oneway: true },
    ]);
    expect(validateStation(st).some(i => i.msg.includes('出不來') && i.node === 'C')).toBe(true);
  });
  it('付費區只有進站閘門時報錯', () => {
    const st = tiny([
      { from: 'A', to: 'P', type: 'gate', dist: 5, oneway: true },
      { from: 'P', to: 'Q', type: 'walk', dist: 5 },
    ], { P: 'paid:MRT', Q: 'paid:MRT' });
    const msgs = validateStation(st).map(i => i.msg);
    expect(msgs.some(m => m.includes('paid:MRT 沒有可以離開的閘門'))).toBe(true);
    expect(msgs.some(m => m.includes('沒有可以進入'))).toBe(false);
  });
  it('抓出孤立節點', () => {
    const st = tiny([{ from: 'A', to: 'B', type: 'walk', dist: 10 }]);
    st.nodes.push({ ...st.nodes[0]!, id: 'LONE' });
    const lone = validateStation(st).filter(i => i.node === 'LONE');
    expect(lone.map(i => i.msg)).toEqual(['節點 LONE 沒有連到任何邊（孤立）']);
  });
  it('抓出雙向重複的邊，但允許上下兩條單向手扶梯', () => {
    const dup = tiny([{ from: 'A', to: 'B', type: 'walk', dist: 10 }, { from: 'B', to: 'A', type: 'walk', dist: 10 }]);
    expect(validateStation(dup).some(i => i.msg.includes('重複'))).toBe(true);
    const pair = tiny([
      { from: 'A', to: 'B', type: 'escalator', dist: 10, oneway: true },
      { from: 'B', to: 'A', type: 'escalator', dist: 10, oneway: true },
    ]);
    expect(validateStation(pair).some(i => i.msg.includes('重複'))).toBe(false);
  });
  it('營業時間格式錯誤', () => {
    const st = tiny([{ from: 'A', to: 'B', type: 'walk', dist: 10, hours: { open: '7:00', close: '22:00' } }]);
    expect(validateStation(st).some(i => i.level === 'error' && i.msg.includes('HH:MM'))).toBe(true);
  });
});

describe('geometry', () => {
  const plan = { file: 'x.png', x: 10, z: -5, scale: 0.2, rotation: 30 };
  it('planToWorld 與 worldToPlan 互為反函數', () => {
    const w = planToWorld(plan, 120, 45);
    const p = worldToPlan(plan, w.x, w.z);
    expect(p.u).toBeCloseTo(120, 6);
    expect(p.v).toBeCloseTo(45, 6);
  });
  it('兩點校正後距離正確，且第一點位置不變', () => {
    const a = { u: 100, v: 100 }, b = { u: 400, v: 500 };   // 500 像素
    const before = planToWorld(plan, a.u, a.v);
    const next = calibratePlan(plan, a, b, 80);
    expect(next.scale).toBeCloseTo(0.16, 9);
    const wa = planToWorld(next, a.u, a.v), wb = planToWorld(next, b.u, b.v);
    expect(Math.hypot(wb.x - wa.x, wb.z - wa.z)).toBeCloseTo(80, 6);
    expect(wa.x).toBeCloseTo(before.x, 6);
    expect(wa.z).toBeCloseTo(before.z, 6);
  });
  it('suggestDist：平面取直線距離，樓梯加上每層等效距離', () => {
    const a = idx.nodes.get('Z_MC')!;
    const b = { ...a, x: a.x + 3, z: a.z + 4 };
    expect(suggestDist(a, b, 'walk')).toBe(5);
    expect(suggestDist(a, b, 'stairs', 1)).toBe(20);
  });
});

describe('describeLocation', () => {
  it('非出口節點會帶最近的出口距離', () => {
    expect(describeLocation(idx, 'Z_MC')!.text).toBe('B1 Z區麥當勞旁，距離 Z2 出口約 65 公尺');
  });
  it('沒有名稱的節點用位置描述稱呼', () => {
    expect(placeName({ name: '', landmark: '中央走道北口', zone: '北側' })).toBe('中央走道北口');
    expect(placeName({ name: '', landmark: '', zone: '北側' })).toBe('北側');
  });
  it('出口節點描述為面向出口', () => {
    expect(describeLocation(idx, 'Z8')!.text).toBe('B1 Z區Z8出口旁，面向 Z8 出口');
  });
});
