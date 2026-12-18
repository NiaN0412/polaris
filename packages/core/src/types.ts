/** Polaris 空間模型 v2 */

export type FloorId = string;

/** free = 非付費區；paid:<系統> = 付費區（例如 paid:MRT、paid:TRA）。跨區只能透過 gate 邊。 */
export type Area = 'free' | `paid:${string}`;

export type NodeKind =
  | 'exit' | 'gate' | 'elevator' | 'stairs' | 'escalator'
  | 'shop' | 'sign' | 'junction' | 'platform' | 'poi';

export interface StationNode {
  id: string;
  name: string;
  floor: FloorId;
  /** 公尺；x 向東、z 向南 */
  x: number;
  z: number;
  kind: NodeKind;
  area: Area;
  /** 人類可讀的區域，例如「Z區」 */
  zone: string;
  /** 位置描述，例如「麥當勞旁」 */
  landmark: string;
  /** 出口代碼，例如「Z8」 */
  code?: string;
  /** 在此處看得到的指示牌文字 */
  signs?: string[];
}

export type EdgeType = 'walk' | 'stairs' | 'escalator' | 'elevator' | 'gate';

/** 24 小時制 "HH:MM"；close < open 代表跨午夜 */
export interface Hours { open: string; close: string }

export interface StationEdge {
  id: string;
  from: string;
  to: string;
  type: EdgeType;
  /** 公尺（垂直移動用等效距離） */
  dist: number;
  /** true = 只能 from → to（手扶梯方向、單向閘門） */
  oneway?: boolean;
  hours?: Hours;
  /** 通道淨寬（公尺），供輪椅／人潮判斷 */
  width?: number;
  /** 樓梯階數 */
  steps?: number;
  /** 備註，例如「施工中臨時通道」 */
  note?: string;
}

/**
 * 樓層底圖（官方平面圖）的擺放方式。圖片本身不進版控（著作權），只放在 data/plans/。
 * 世界座標 = (x, z) + 旋轉(rotation) · (像素 u, v) · scale
 */
export interface FloorPlan {
  file: string;
  /** 圖片左上角的世界座標（公尺） */
  x: number;
  z: number;
  /** 每像素幾公尺 */
  scale: number;
  /** 順時針旋轉角度（度） */
  rotation?: number;
}

export interface FloorDef { id: FloorId; name: string; level: number; plan?: FloorPlan }

export interface Station {
  meta: { name: string; version: number; simulated: boolean; note?: string; updatedAt?: string };
  floors: FloorDef[];
  nodes: StationNode[];
  edges: StationEdge[];
}

/** 動態事件層：每條邊的即時狀態 */
export interface EdgeState {
  status: 'open' | 'closed';
  /** 最後驗證時間（epoch 秒） */
  verifiedAt: number;
}

export type Mode = 'normal' | 'luggage' | 'wheelchair' | 'rush';
