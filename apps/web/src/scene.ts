import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import type { EdgeState, EdgeType, Route, StationIndex } from '@polaris/core';

const FLOOR_COLORS = [0xff7a90, 0xffb74d, 0xb388ff, 0x4dd0a1, 0x6fa8ff, 0x7fd3ff];
const TYPE_COLOR: Record<EdgeType, number> = {
  walk: 0x6b7a90, stairs: 0xff8a65, escalator: 0xffd54f, elevator: 0x4dd0a1, gate: 0xc77dff,
};
const KIND_COLOR: Record<string, number> = { exit: 0x2fcf8a, gate: 0xc77dff, platform: 0xb388ff };
const vOffset = (t: EdgeType) => (t === 'stairs' ? -2.5 : t === 'elevator' ? 2.5 : 0);

export type ViewKind = 'oblique' | 'side' | 'top';

export interface SceneState {
  focus: string;                       // 'all' 或樓層 id
  route: Route | null;
  from: string | null;
  to: string | null;
  states: Record<string, EdgeState>;
}

/** 分層 3D 側視圖：樓層板依 level 由下往上堆疊。 */
export class StationScene {
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 1, 4000);
  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private labels = new CSS2DRenderer();
  private controls: OrbitControls;
  private groups = { floors: new THREE.Group(), edges: new THREE.Group(), nodes: new THREE.Group(), route: new THREE.Group(), pins: new THREE.Group() };
  private pickables: THREE.Mesh[] = [];
  private pins: THREE.Group[] = [];
  private camGoal: { p: THREE.Vector3; t: THREE.Vector3 } | null = null;
  private floorY = new Map<string, number>();
  private gap = 62;
  onPick: (id: string | null) => void = () => {};

  private container: HTMLElement;
  private idx: StationIndex;

  constructor(container: HTMLElement, idx: StationIndex) {
    this.container = container;
    this.idx = idx;
    this.scene.background = new THREE.Color(0x0d1420);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    container.appendChild(this.renderer.domElement);
    this.labels.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none';
    container.appendChild(this.labels.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.minDistance = 60;
    this.controls.maxDistance = 1500;
    Object.values(this.groups).forEach(g => this.scene.add(g));

    const floors = [...idx.station.floors].sort((a, b) => a.level - b.level);
    floors.forEach((f, i) => this.floorY.set(f.id, i * this.gap));

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.bindPicking();
    this.setView('oblique', false);
    this.renderer.setAnimationLoop(t => this.frame(t));
  }

  private pos(id: string, dx = 0) {
    const n = this.idx.nodes.get(id)!;
    return new THREE.Vector3(n.x + dx, this.floorY.get(n.floor) ?? 0, n.z);
  }

  private label(text: string, cls: string, parent: THREE.Object3D, offset = new THREE.Vector3()) {
    const el = document.createElement('div');
    el.className = cls;
    el.textContent = text;
    const o = new CSS2DObject(el);
    o.position.copy(offset);
    parent.add(o);
  }

  private clear(g: THREE.Group) {
    g.traverse(o => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose());
      }
    });
    g.clear();
  }

  build(s: SceneState) {
    Object.values(this.groups).forEach(g => this.clear(g));
    this.pickables = [];
    this.pins = [];
    const keep = new Set<string>(s.route?.nodes ?? []);
    if (s.from) keep.add(s.from);
    if (s.to) keep.add(s.to);
    const floors = [...this.idx.station.floors].sort((a, b) => a.level - b.level);

    floors.forEach((f, i) => {
      const on = s.focus === 'all' || s.focus === f.id;
      const y = this.floorY.get(f.id)!;
      const color = FLOOR_COLORS[i % FLOOR_COLORS.length]!;
      const geo = new THREE.BoxGeometry(330, 1, 200);
      const slab = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: on ? 0.16 : 0.04, depthWrite: false }));
      slab.position.set(0, y - 1.5, -15);
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: on ? 0.9 : 0.2 }));
      outline.position.copy(slab.position);
      this.groups.floors.add(slab, outline);
      this.label(f.name, 'fl', this.groups.floors, new THREE.Vector3(-165, y + 6, -115));
    });

    for (const e of this.idx.station.edges) {
      const a = this.idx.nodes.get(e.from)!, b = this.idx.nodes.get(e.to)!;
      if (s.focus !== 'all' && a.floor !== s.focus && b.floor !== s.focus) continue;
      const closed = s.states[e.id]?.status === 'closed';
      const color = closed ? 0xff3b30 : TYPE_COLOR[e.type];
      const off = vOffset(e.type);
      const geo = new THREE.BufferGeometry().setFromPoints([this.pos(e.from, off), this.pos(e.to, off)]);
      const dashed = closed || e.type !== 'walk';
      const line = new THREE.Line(geo, dashed
        ? new THREE.LineDashedMaterial({ color, dashSize: 3, gapSize: 2, transparent: true, opacity: closed ? 1 : 0.8 })
        : new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75 }));
      if (dashed) line.computeLineDistances();
      this.groups.edges.add(line);
    }

    for (const n of this.idx.nodes.values()) {
      if (s.focus !== 'all' && n.floor !== s.focus && !keep.has(n.id)) continue;
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(n.kind === 'exit' ? 3.2 : 2.6, 14, 14),
        new THREE.MeshBasicMaterial({ color: KIND_COLOR[n.kind] ?? 0x4aa3ff }),
      );
      m.position.copy(this.pos(n.id));
      m.userData.id = n.id;
      this.groups.nodes.add(m);
      this.pickables.push(m);
      const cls = 'nl' + (n.kind === 'exit' ? ' exit' : n.area !== 'free' ? ' paid' : '');
      this.label(n.code ?? n.name, cls, m);
    }

    if (s.route) {
      for (const st of s.route.steps) {
        const off = vOffset(st.edge.type);
        this.groups.route.add(this.cylinder(this.pos(st.from, off), this.pos(st.to, off), 0x22e0ff, 1.3));
      }
    }
    if (s.from) this.addPin(s.from, 0x2b7fff, '出發', 'from');
    if (s.to && s.to !== s.from) this.addPin(s.to, 0xff8a2b, '目的地', 'to');
  }

  private cylinder(a: THREE.Vector3, b: THREE.Vector3, color: number, r: number) {
    const dir = b.clone().sub(a);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, dir.length(), 8), new THREE.MeshBasicMaterial({ color }));
    m.position.copy(a).addScaledVector(dir, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return m;
  }

  private addPin(id: string, color: number, text: string, cls: string) {
    const g = new THREE.Group();
    const cone = new THREE.Mesh(new THREE.ConeGeometry(4.5, 11, 16), new THREE.MeshBasicMaterial({ color }));
    cone.rotation.x = Math.PI;
    cone.position.y = 9;
    g.add(cone);
    this.label(text, `pin ${cls}`, g, new THREE.Vector3(0, 16, 0));
    g.position.copy(this.pos(id));
    this.groups.pins.add(g);
    this.pins.push(g);
  }

  setView(kind: ViewKind, animate = true) {
    const cy = ((this.floorY.size - 1) * this.gap) / 2;
    const t = new THREE.Vector3(0, cy, -15);
    const p = {
      oblique: new THREE.Vector3(260, cy + 230, 420),
      side: new THREE.Vector3(0, cy + 30, 540),
      top: new THREE.Vector3(0, cy + 720, 1),
    }[kind];
    if (animate) this.camGoal = { p, t };
    else { this.camera.position.copy(p); this.controls.target.copy(t); }
  }

  private resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private frame(t: number) {
    if (this.camGoal) {
      this.camera.position.lerp(this.camGoal.p, 0.12);
      this.controls.target.lerp(this.camGoal.t, 0.12);
      if (this.camera.position.distanceTo(this.camGoal.p) < 1) this.camGoal = null;
    }
    for (const p of this.pins) p.children[0]!.position.y = 9 + Math.sin(t / 300) * 1.6;
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  }

  private bindPicking() {
    const el = this.renderer.domElement;
    const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
    let down: [number, number] | null = null;
    el.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
    el.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const r = el.getBoundingClientRect();
      ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ptr, this.camera);
      const hit = ray.intersectObjects(this.pickables)[0];
      this.onPick(hit ? (hit.object.userData.id as string) : null);
    });
  }
}
