import { describe, expect, it } from 'vitest';
import { validateStation } from '@polaris/core';
import { importOsm, parseLevels, type OsmElement } from './osm-import.ts';

describe('parseLevels', () => {
  it.each([
    ['-1', [-1]],
    ['-1;0', [-1, 0]],
    ['-2--1', [-2, -1]],
    ['-2--0', [-2, -1, 0]],
    ['-1-0', [-1, 0]],
    ['0;-1;-2', [-2, -1, 0]],
    ['-0.5', [-1]],
    ['', []],
    ['B1', []],
  ])('%s → %j', (v, want) => expect(parseLevels(v)).toEqual(want));
});

/** 小型合成站：出口 ─ B1 大廳 ─ 閘門 ─ 付費區走道 ─ 樓梯 ─ B2 月台；月台另有電梯上到付費區走道。 */
function synthetic(): OsmElement[] {
  const n = (id: number, dx: number, tags?: Record<string, string>): OsmElement =>
    ({ type: 'node', id, lat: 25.0478, lon: 121.517 + dx * 1e-5, ...(tags ? { tags } : {}) });
  return [
    n(1, 0, { railway: 'subway_entrance', ref: 'M9' }), n(2, 5), n(3, 10), n(4, 15, { barrier: 'turnstile', name: '捷運驗票閘門' }),
    n(5, 20), n(6, 25), n(7, 30), n(8, 35), n(9, 40), n(10, 26, { highway: 'elevator', level: '-2;-1' }),
    { type: 'way', id: 100, nodes: [1, 2, 3, 4, 5, 6], tags: { highway: 'corridor', level: '-1' } },
    { type: 'way', id: 101, nodes: [6, 7], tags: { highway: 'steps', level: '-2;-1', incline: 'down' } },
    { type: 'way', id: 102, nodes: [7, 8, 9], tags: { railway: 'platform', level: '-2', network: '臺北捷運' } },
    { type: 'way', id: 103, nodes: [8, 10], tags: { highway: 'footway', level: '-2' } },
  ];
}

describe('importOsm', () => {
  const { station, report } = importOsm(synthetic());
  const byOsm = (id: number) => station.nodes.filter(n => n.id === `n${id}` || n.id.startsWith(`n${id}_`));

  it('通過驗證', () => {
    expect(validateStation(station).filter(i => i.level === 'error')).toEqual([]);
    expect(report.components).toBe(1);
  });
  it('從月台往外填付費區，停在閘門', () => {
    expect(byOsm(4)[0]).toMatchObject({ kind: 'gate', area: 'free' });
    expect(byOsm(6)[0]!.area).toBe('paid:MRT');
    expect(byOsm(1)[0]).toMatchObject({ kind: 'exit', code: 'M9', area: 'free' });
    expect(station.edges.filter(e => e.type === 'gate')).toHaveLength(1);
    expect(report.leaks).toEqual([]);
  });
  it('付費區沒被閘門擋住、一路通到出口時，不設付費區並回報', () => {
    const els = synthetic().filter(e => !(e.type === 'node' && e.id === 4));
    els.push({ type: 'node', id: 4, lat: 25.0478, lon: 121.517 + 15e-5 });       // 閘門拿掉，變成普通的點
    const r = importOsm(els);
    expect(r.station.nodes.every(n => n.area === 'free')).toBe(true);
    expect(r.report.leaks).toHaveLength(1);
  });
  it('樓梯端點依相連通道決定樓層', () => {
    const stairs = station.edges.find(e => e.type === 'stairs')!;
    const floors = [stairs.from, stairs.to].map(id => station.nodes.find(n => n.id === id)!.floor).sort();
    expect(floors).toEqual(['B1', 'B2']);
  });
  it('電梯每層一個節點，並接到最近的通道', () => {
    const stops = byOsm(10);
    expect(stops.map(s => s.floor).sort()).toEqual(['B1', 'B2']);
    expect(station.edges.some(e => e.type === 'elevator')).toBe(true);
  });
  it('合併沒有意義的轉折點', () => {
    expect(byOsm(2)).toHaveLength(0);
    expect(byOsm(3)).toHaveLength(0);
  });
  it('月台挑一個代表節點', () => {
    expect(station.nodes.filter(n => n.kind === 'platform')).toHaveLength(1);
  });
});
