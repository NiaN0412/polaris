/** 出發地／目的地挑選面板：搜尋＋分類＋最近使用＋在地圖上點選 */
import {
  CATEGORY_LABEL, CATEGORY_ORDER, describeLocation, listPlaces, searchPlaces,
  type Place, type PlaceCategory, type StationIndex,
} from '@polaris/core';

const ICON: Record<PlaceCategory, string> = {
  exit: '🚪', platform: '🚆', gate: '🎫', link: '↔', elevator: '🛗', facility: '🏪', other: '📍',
};
const RECENT_KEY = 'polaris.recent';
const RECENT_MAX = 6;

export type PickTarget = 'from' | 'to';
export interface PickerOptions {
  /** 選好地點 */
  onSelect: (target: PickTarget, id: string) => void;
  /** 使用者想改在地圖上點選 */
  onMapPick: (target: PickTarget) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

export class Picker {
  private readonly places: Place[];
  private readonly root = el('div');
  private readonly title = el('div', 'pk-title');
  private readonly input = el('input');
  private readonly chips = el('div', 'pk-chips');
  private readonly list = el('div', 'pk-list');
  private target: PickTarget = 'from';
  private category: PlaceCategory | null = null;
  private current: string | null = null;
  private results: Place[] = [];
  /** 鍵盤游標；-1 = 沒有（手機點選不需要） */
  private active = -1;
  private readonly idx: StationIndex;
  private readonly opts: PickerOptions;

  constructor(idx: StationIndex, opts: PickerOptions) {
    this.idx = idx;
    this.opts = opts;
    this.places = listPlaces(idx.nodes.values());
    this.root.id = 'picker';
    this.root.hidden = true;
    this.root.setAttribute('role', 'dialog');

    const head = el('div', 'pk-head');
    const back = el('button', 'pk-back', '←');
    back.title = '返回';
    back.onclick = () => this.close();
    this.input.type = 'search';
    this.input.enterKeyHint = 'search';
    this.input.autocomplete = 'off';
    this.input.placeholder = '搜尋：M3、藍線、台鐵、電梯…';
    this.input.oninput = () => { this.active = this.input.value.trim() ? 0 : -1; this.renderList(); };
    this.input.onkeydown = e => this.onKey(e);
    head.append(back, this.title);

    const mapBtn = el('button', 'pk-map', '🗺 改在地圖上點選');
    mapBtn.onclick = () => { this.close(); this.opts.onMapPick(this.target); };

    const present = new Set(this.places.map(p => p.category));
    const cats: (PlaceCategory | null)[] = [null, ...CATEGORY_ORDER.filter(c => present.has(c))];
    for (const c of cats) {
      const b = el('button', '', c ? CATEGORY_LABEL[c] : '全部');
      b.dataset.cat = c ?? '';
      b.onclick = () => { this.category = c; this.active = this.input.value.trim() ? 0 : -1; this.renderChips(); this.renderList(); this.input.focus(); };
      this.chips.appendChild(b);
    }

    this.root.append(head, this.input, this.chips, mapBtn, this.list);
    document.body.appendChild(this.root);
    window.addEventListener('keydown', e => { if (!this.root.hidden && e.key === 'Escape') this.close(); });
  }

  get isOpen() { return !this.root.hidden; }

  open(target: PickTarget, current: string | null) {
    this.target = target;
    this.current = current;
    this.category = null;
    this.active = -1;
    this.input.value = '';
    this.title.textContent = target === 'from' ? '你現在在哪裡？' : '要去哪裡？';
    this.root.dataset.target = target;
    this.renderChips();
    this.renderList();
    this.root.hidden = false;
    this.list.scrollTop = 0;
    // 手機上自動彈出鍵盤會蓋住清單：只在有實體鍵盤的裝置自動聚焦
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) this.input.focus();
  }

  close() { this.root.hidden = true; }

  /** 記到「最近使用」 */
  static remember(id: string) {
    const list = Picker.recent().filter(x => x !== id);
    list.unshift(id);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch { /* 無痕模式 */ }
  }
  private static recent(): string[] {
    try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; }
    catch { return []; }
  }

  private renderChips() {
    this.chips.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.classList.toggle('on', (b.dataset.cat || null) === this.category));
  }

  private renderList() {
    const q = this.input.value.trim();
    this.list.replaceChildren();
    this.results = searchPlaces(this.places, q, this.category ?? undefined);

    if (!q && !this.category) {
      // 預設畫面：最近使用 + 依分類分段
      const byId = new Map(this.places.map(p => [p.node.id, p]));
      const recent = Picker.recent().map(id => byId.get(id)).filter((p): p is Place => !!p);
      const sections: [string, Place[]][] = [];
      if (recent.length) sections.push(['最近使用', recent]);
      for (const c of CATEGORY_ORDER) {
        const items = this.results.filter(p => p.category === c);
        if (items.length) sections.push([CATEGORY_LABEL[c], items]);
      }
      this.results = sections.flatMap(s => s[1]);
      let i = 0;
      for (const [name, items] of sections) {
        this.list.appendChild(el('div', 'pk-sec', name));
        for (const p of items) this.list.appendChild(this.item(p, i++));
      }
    } else if (!this.results.length) {
      this.list.appendChild(el('div', 'pk-empty', `找不到「${q}」。試試出口代碼（例如 M3）、路線名稱，或改在地圖上點選。`));
    } else {
      this.results.forEach((p, i) => this.list.appendChild(this.item(p, i)));
    }
  }

  private item(p: Place, i: number) {
    const n = p.node;
    const b = el('button', 'pk-item');
    b.classList.toggle('active', i === this.active);
    b.classList.toggle('current', n.id === this.current);
    b.appendChild(el('span', 'pk-ico', ICON[p.category]));
    const txt = el('span', 'pk-txt');
    const name = el('span', 'pk-name', n.name);
    if (n.code && !n.name.includes(n.code)) name.prepend(el('span', 'pk-code', n.code));
    // 出口本身就是地標，只要標樓層與區域；其他地點補上「離哪個出口多遠」
    const sub = p.category === 'exit' ? [n.floor, n.zone].filter(Boolean).join('・') : describeLocation(this.idx, n.id)?.text ?? n.floor;
    txt.append(name, el('span', 'pk-sub', sub));
    b.appendChild(txt);
    if (n.id === this.current) b.appendChild(el('span', 'pk-check', '✓'));
    b.onclick = () => this.choose(n.id);
    return b;
  }

  private choose(id: string) {
    Picker.remember(id);
    this.close();
    this.opts.onSelect(this.target, id);
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.results.length) return;
      const n = this.results.length, down = e.key === 'ArrowDown';
      this.active = this.active < 0 ? (down ? 0 : n - 1) : (this.active + (down ? 1 : -1) + n) % n;
      const items = this.list.querySelectorAll<HTMLElement>('.pk-item');
      items.forEach((x, i) => x.classList.toggle('active', i === this.active));
      items[this.active]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      const p = this.results[this.active];
      if (p) this.choose(p.node.id);
    }
  }
}
