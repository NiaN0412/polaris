import { describe, expect, it } from 'vitest';
import sample from '../../../data/station.sample.json' with { type: 'json' };
import { listPlaces, loadStation, normalizeQuery, searchPlaces, type RawStation, type StationNode } from './index.ts';

const station = loadStation(sample as unknown as RawStation);
const places = listPlaces(station.nodes);
const ids = (q: string, cat?: Parameters<typeof searchPlaces>[2]) => searchPlaces(places, q, cat).map(p => p.node.id);
const node = (o: Partial<StationNode>): StationNode =>
  ({ id: 'x', name: 'x', floor: 'B1', x: 0, z: 0, kind: 'junction', area: 'free', zone: '', landmark: '', ...o });

describe('地點挑選', () => {
  it('沒有名稱的路口不列入', () => {
    expect(listPlaces([node({ id: 'a', name: '' }), node({ id: 'b', name: '中央大廳' })]).map(p => p.node.id)).toEqual(['b']);
  });
  it('出口排最前面，代碼依自然順序（Y1 < Y12 < Y22）', () => {
    const exits = places.filter(p => p.category === 'exit').map(p => p.node.code);
    expect(places[0]!.category).toBe('exit');
    expect(exits.indexOf('Y1')).toBeLessThan(exits.indexOf('Y12'));
    expect(exits.indexOf('Y12')).toBeLessThan(exits.indexOf('Y22'));
  });
  it('正規化：全形、臺、大小寫、空白', () => {
    expect(normalizeQuery('Ｚ８ 臺鐵')).toBe('z8台鐵');
  });
  it('出口代碼完全相符排第一', () => {
    expect(ids('z8')[0]).toBe('Z8');
    expect(ids('Ｙ1')[0]).toBe('Y1');
  });
  it('口語別名：藍線找得到板南線、紅線找得到淡水信義線、火車找得到台鐵', () => {
    expect(ids('藍線')).toContain('BL_PLAT');
    expect(ids('紅線').some(id => station.nodes.find(n => n.id === id)!.name.includes('淡水信義線'))).toBe(true);
    expect(ids('火車').some(id => station.nodes.find(n => n.id === id)!.name.includes('台鐵'))).toBe(true);
  });
  it('多個詞要全部命中；可限定分類', () => {
    expect(ids('板南 月台')).toEqual(['BL_PLAT']);
    expect(ids('', 'platform').every(id => station.nodes.find(n => n.id === id)!.kind === 'platform')).toBe(true);
  });
});
