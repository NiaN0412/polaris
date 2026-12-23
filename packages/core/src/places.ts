/** 出發地／目的地挑選：把節點整理成「人會想選的地點」，並支援模糊搜尋。 */
import type { StationNode } from './types.ts';

export type PlaceCategory = 'exit' | 'platform' | 'gate' | 'link' | 'elevator' | 'facility' | 'other';

export const CATEGORY_LABEL: Record<PlaceCategory, string> = {
  exit: '出口', platform: '月台', gate: '閘門・進出站', link: '地下街・連通',
  elevator: '電梯', facility: '商店・設施', other: '其他地點',
};
export const CATEGORY_ORDER: PlaceCategory[] = ['exit', 'platform', 'gate', 'link', 'elevator', 'facility', 'other'];

export function placeCategory(n: StationNode): PlaceCategory {
  switch (n.kind) {
    case 'exit': return n.code ? 'exit' : 'link';
    case 'platform': return 'platform';
    case 'gate': return 'gate';
    case 'elevator': return 'elevator';
    case 'shop': case 'poi': case 'sign': return 'facility';
    default: return 'other';
  }
}

/** 有名稱的節點才是「地點」；沒名稱的路口只是路網的轉折點，不讓人選 */
export const isPlace = (n: StationNode) => n.name.trim() !== '';

/** 口語別名：名稱裡出現左邊的字，就也能用右邊的字搜到 */
const ALIASES: [RegExp, string][] = [
  [/台鐵/, '臺鐵 tra 火車 鐵路'],
  [/高鐵/, 'thsr hsr 高速鐵路'],
  [/板南/, '藍線 bl 捷運'],
  [/淡水信義/, '紅線 淡水 信義 捷運'],
  [/機場捷運|A1/i, '機捷 桃園機場 airport'],
  [/捷運/, 'mrt 北捷'],
  [/電梯/, '無障礙 輪椅 elevator'],
  [/地下街/, 'mall 商場'],
  [/轉運站/, '客運 巴士 bus'],
];

/** 全形轉半形、臺→台、小寫、去空白 */
export function normalizeQuery(s: string): string {
  return s
    .replace(/[\uff01-\uff5e]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/臺/g, '台')
    .toLowerCase()
    .replace(/\s+/g, '');
}

export interface Place { node: StationNode; category: PlaceCategory; haystack: string }

export function listPlaces(nodes: Iterable<StationNode>): Place[] {
  const out: Place[] = [];
  for (const node of nodes) {
    if (!isPlace(node)) continue;
    const category = placeCategory(node);
    const text = [node.name, node.code ?? '', node.zone, node.landmark, node.floor, CATEGORY_LABEL[category], ...(node.signs ?? [])].join(' ');
    const extra = ALIASES.filter(([re]) => re.test(text)).map(([, a]) => a);
    out.push({ node, category, haystack: normalizeQuery([text, ...extra].join(' ')) });
  }
  return out.sort(comparePlaces);
}

const collator = new Intl.Collator('zh-Hant', { numeric: true });
function comparePlaces(a: Place, b: Place): number {
  return CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)
    || collator.compare(a.node.code ?? '\uffff', b.node.code ?? '\uffff')
    || collator.compare(a.node.name, b.node.name);
}

/** 以空白分詞，每個詞都要命中；出口代碼完全相符、名稱開頭相符排前面 */
export function searchPlaces(places: Place[], query: string, category?: PlaceCategory): Place[] {
  const pool = category ? places.filter(p => p.category === category) : places;
  const words = query.split(/\s+/).map(normalizeQuery).filter(Boolean);
  if (!words.length) return pool;
  const scored: [Place, number][] = [];
  for (const p of pool) {
    if (!words.every(w => p.haystack.includes(w))) continue;
    const name = normalizeQuery(p.node.name), code = normalizeQuery(p.node.code ?? '');
    const w = words[0]!;
    const score = code === w ? 3 : name.startsWith(w) || code.startsWith(w) ? 2 : name.includes(w) ? 1 : 0;
    scored.push([p, score]);
  }
  return scored.sort((a, b) => b[1] - a[1] || comparePlaces(a[0], b[0])).map(s => s[0]);
}
