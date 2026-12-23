/**
 * 北車核心路網（B1 大廳＋台鐵／高鐵／捷運轉乘），依北捷「台北車站資訊圖」(BL12R10-SW 26.05) 描繪。
 *
 *   npm run trace:core            產生 data/station.core.json
 *   npm run trace:core -- --apply 另外寫入 data/station.json（舊檔先備份到 data/backups/）
 *
 * 座標：B1–B3 的節點以「平面圖像素 (u, v)」記錄，經各層 plan 換成公尺，因此在編輯器裡會和底圖對齊。
 * 底圖用 M1–M8 出口（OSM）做相似轉換校正，B2 以 4、7 號電梯、B3 以 1、6、3 號電梯串接；
 * 北捷圖是示意圖，絕對位置誤差約 15–25 公尺。台鐵／高鐵月台不在北捷圖上，依 OSM 月台位置以公尺座標記錄。
 * 所有推測都寫在邊的 note，必須到現場確認。
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  edgeId, planToWorld, suggestDist, validateStation,
  type Area, type EdgeType, type FloorDef, type FloorPlan, type NodeKind, type Station, type StationEdge, type StationNode,
} from '@polaris/core';

const PLANS: Record<string, FloorPlan> = {
  B1: { file: 'metro-B1.png', x: -133.66, z: -333.55, scale: 0.83259, rotation: 15.47 },
  B2: { file: 'metro-B2.png', x: -77.71, z: -199.78, scale: 0.56416, rotation: 16.46 },
  B3: { file: 'metro-B3.png', x: -121.75, z: -210.46, scale: 0.63103, rotation: 13.5 },
};
const floors: FloorDef[] = [
  { id: 'B1', name: 'B1 地下一樓（大廳）', level: -1, plan: PLANS.B1 },
  { id: 'B2', name: 'B2 地下二樓（台鐵高鐵月台、板南線大廳）', level: -2, plan: PLANS.B2 },
  { id: 'B3', name: 'B3 地下三樓（轉乘通道、板南線月台）', level: -3, plan: PLANS.B3 },
  { id: 'B4', name: 'B4 地下四樓（淡水信義線月台）', level: -4 },
];

// ----------------------------------------------------------------------
// 節點：[id, 樓層, 座標, 種類, 名稱, 付費區, 分區, 位置描述, 出口代碼]
//   座標 {p:[u,v]} = 該層平面圖像素；{w:[x,z]} = 公尺
// ----------------------------------------------------------------------
type At = { p: [number, number] } | { w: [number, number] };
type N = [string, string, At, NodeKind, string, Area, string, string, string?];
const p = (u: number, v: number): At => ({ p: [u, v] });
const w = (x: number, z: number): At => ({ w: [x, z] });
const F: Area = 'free', TRA: Area = 'paid:TRA', HSR: Area = 'paid:THSR', MRT: Area = 'paid:MRT';

const N_: N[] = [
  // ===== B1 北側走廊（台鐵高鐵大樓北側，由西往東）=====
  ['A1_LINK', 'B1', p(89.4, 300.9), 'exit', '往機場捷運 A1', F, '北側', '西端，往桃園機場捷運'],
  ['B1_NW', 'B1', p(101.9, 299.7), 'junction', '', F, '北側', '西區停車場西北角'],
  ['Y_NW', 'B1', p(99, 260.8), 'exit', '往台北地下街（Y區，西）', F, '北側', '西區停車場西北角'],
  ['B1_N1', 'B1', p(245.9, 290.3), 'junction', '', F, '北側', '西區停車場東北角'],
  ['Y_N1', 'B1', p(244.2, 248.6), 'exit', '往台北地下街（Y區）', F, '北側', '西區停車場東北角'],
  ['B1_N2', 'B1', p(311.2, 281.5), 'junction', '', F, '北側', '中央走道北口'],
  ['B1_N3', 'B1', p(345.8, 272.7), 'junction', '', F, '北側', '台鐵大樓北側'],
  ['Y_N3', 'B1', p(345.8, 250.7), 'exit', '往台北地下街（Y區，東）', F, '北側', '台鐵大樓北側'],
  ['B1_N4', 'B1', p(399.2, 275.3), 'junction', '', F, '北側', '東側走道北口'],
  ['B1_NE', 'B1', p(420, 262), 'junction', '', F, '東北側', 'M1 出口附近'],
  ['MRT_NE', 'B1', p(433.7, 244.4), 'junction', '捷運東北側大廳', F, '東北側', 'M1、M2 出口之間'],
  ['M1', 'B1', p(411.7, 244.7), 'exit', 'M1 出口（台鐵高鐵北一門）', F, '東北側', 'M1 出口', 'M1'],
  ['M2', 'B1', p(464.2, 238.8), 'exit', 'M2 出口（市民大道）', F, '東北側', 'M2 出口', 'M2'],
  ['R_LINK', 'B1', p(435.5, 192), 'exit', '往中山地下街（R區）、台北轉運站', F, '東北側', '東北角'],
  ['B1_NE_ST', 'B1', p(443.1, 222.5), 'stairs', '往 B3 轉乘通道（市民大道側）', F, '東北側', '捷運東北側大廳樓梯口'],
  ['B1_EL3', 'B1', p(440, 255.4), 'elevator', '3 號電梯', F, '東北側', '捷運東北側大廳'],
  // ===== B1 西側、中央、東側南北向走道 =====
  ['B1_W_TR', 'B1', p(249, 330), 'junction', '', F, '西側', '台鐵出站口前'],
  ['B1_W_HSR', 'B1', p(253.6, 390), 'junction', '', F, '西側', '高鐵出站口前'],
  ['B1_C_TR', 'B1', p(316, 318), 'junction', '', F, '中央', '台鐵進站口前'],
  ['B1_C_HSR', 'B1', p(322, 380), 'junction', '', F, '中央', '高鐵進站口前'],
  ['B1_E_TR', 'B1', p(400, 320), 'junction', '', F, '東側', '台鐵東出口前'],
  ['B1_E_HSR', 'B1', p(401, 380), 'junction', '', F, '東側', '高鐵東出口前'],
  // ===== B1 台鐵／高鐵付費區（北半台鐵、南半高鐵；位置依北捷圖與 OSM 閘門推測）=====
  ['TRA_B1_W', 'B1', p(278, 318), 'junction', '台鐵 B1 付費區（西）', TRA, '台鐵', '台鐵付費區西側'],
  ['TRA_B1_E', 'B1', p(355, 310), 'junction', '台鐵 B1 付費區（東）', TRA, '台鐵', '台鐵付費區東側'],
  ['HSR_B1_W', 'B1', p(280, 385), 'junction', '高鐵 B1 付費區（西）', HSR, '高鐵', '高鐵付費區西側'],
  ['HSR_B1_E', 'B1', p(357, 378), 'junction', '高鐵 B1 付費區（東）', HSR, '高鐵', '高鐵付費區東側'],
  ['TRA_G_W', 'B1', p(262, 330), 'gate', '台鐵出站閘門（西）', TRA, '台鐵', '台鐵出站口'],
  ['TRA_G_CW', 'B1', p(302, 318), 'gate', '台鐵進站閘門（中央西）', TRA, '台鐵', '台鐵進站口'],
  ['TRA_G_CE', 'B1', p(331, 316), 'gate', '台鐵進站閘門（中央東）', TRA, '台鐵', '台鐵進站口'],
  ['TRA_G_E', 'B1', p(387, 320), 'gate', '台鐵東出口閘門', TRA, '台鐵', '台鐵東出口'],
  ['HSR_G_W', 'B1', p(266, 390), 'gate', '高鐵出站閘門（西）', HSR, '高鐵', '高鐵出站口'],
  ['HSR_G_CW', 'B1', p(307, 382), 'gate', '高鐵進站閘門（中央西）', HSR, '高鐵', '高鐵進站口'],
  ['HSR_G_CE', 'B1', p(337, 380), 'gate', '高鐵進站閘門（中央東）', HSR, '高鐵', '高鐵進站口'],
  ['HSR_G_E', 'B1', p(388, 380), 'gate', '高鐵出站閘門（東）', HSR, '高鐵', '高鐵東出口'],
  // ===== B1 南側走廊（大樓南側）=====
  ['B1_SW', 'B1', p(118.5, 436.5), 'junction', '', F, '南側', '西區停車場西南角'],
  ['K_SW', 'B1', p(117.2, 467.2), 'exit', '往 K 區地下街（西）', F, '南側', '西區停車場西南角'],
  ['B1_S1', 'B1', p(256.3, 426.3), 'junction', '', F, '南側', '西區停車場東南角'],
  ['B1_S2', 'B1', p(326.1, 412.6), 'junction', '', F, '南側', '中央走道南口'],
  ['B1_S2B', 'B1', p(349, 410), 'junction', '', F, '南側', '往捷運南側大廳'],
  ['B1_S3', 'B1', p(401.5, 406.3), 'junction', '', F, '南側', '東側走道南口'],
  // ===== B1 往南的兩條通道 =====
  ['B1_PW1', 'B1', p(347, 471), 'junction', '', F, '南側', 'K 區地下街入口旁'],
  ['K_LINK', 'B1', p(330.1, 471.5), 'exit', '往 K 區地下街（東森廣場）', F, '南側', 'K 區地下街入口'],
  ['B1_PW2', 'B1', p(352, 498), 'junction', '', F, '南側', '捷運南側大廳北邊'],
  ['B1_PE1', 'B1', p(402.3, 463.7), 'junction', '', F, '南側', 'M3 通道口'],
  ['B1_MRT_S', 'B1', p(394.4, 523.4), 'junction', '捷運南側大廳', F, '南側', '捷運南側大廳'],
  ['M3', 'B1', p(415.6, 508), 'exit', 'M3 出口（天成飯店）', F, '南側', 'M3 出口', 'M3'],
  // ===== B1 南側大廳（忠孝西路下，由西往東）=====
  ['Z_LINK', 'B1', p(214.6, 545.5), 'exit', '往站前地下街（Z區）', F, '捷運南側', '站前地下街入口'],
  ['B1_SC_W', 'B1', p(225.6, 538.2), 'junction', '', F, '捷運南側', 'M5 出口旁'],
  ['M5', 'B1', p(217.5, 509.3), 'exit', 'M5 出口（站前廣場）', F, '捷運南側', 'M5 出口', 'M5'],
  ['B1_SC_1', 'B1', p(261.7, 540), 'junction', '', F, '捷運南側', '4 號電梯旁'],
  ['B1_EL4', 'B1', p(277.8, 548.2), 'elevator', '4 號電梯', F, '捷運南側', 'M4、M5 出口之間'],
  ['B1_ST_W', 'B1', p(261.7, 554), 'stairs', '往板南線（西側樓梯）', F, '捷運南側', '西側樓梯口'],
  ['B1_SC_2', 'B1', p(305, 540), 'junction', '', F, '捷運南側', 'M4、M6 出口之間'],
  ['M4', 'B1', p(312.6, 494.2), 'exit', 'M4 出口（台鐵高鐵南一門）', F, '捷運南側', 'M4 出口', 'M4'],
  ['M6', 'B1', p(294.7, 572.1), 'exit', 'M6 出口（台北凱撒飯店）', F, '捷運南側', 'M6 出口', 'M6'],
  ['B1_ST_M', 'B1', p(319.8, 552.4), 'stairs', '往板南線（M4/M6 樓梯）', F, '捷運南側', 'M4/M6 樓梯口'],
  ['B1_SC_2B', 'B1', p(352, 538), 'junction', '', F, '捷運南側', '捷運南側大廳西段'],
  ['B1_SC_C', 'B1', p(394.4, 538), 'junction', '', F, '捷運南側', '捷運南側大廳中央'],
  ['B1_SC_4', 'B1', p(414.1, 540), 'junction', '', F, '捷運南側', 'M3、M8 出口之間'],
  ['M8', 'B1', p(402.1, 577.4), 'exit', 'M8 出口（公園路）', F, '捷運南側', 'M8 出口', 'M8'],
  ['B1_ST_E', 'B1', p(414.1, 554), 'stairs', '往板南線（M3/M8 樓梯）', F, '捷運南側', 'M3/M8 樓梯口'],
  ['B1_SC_5', 'B1', p(452.5, 545), 'junction', '', F, '捷運南側', '7 號電梯旁'],
  ['B1_EL7', 'B1', p(452.4, 546.7), 'elevator', '7 號電梯', F, '捷運南側', '捷運南側大廳東段'],
  ['B1_ST_E2', 'B1', p(467.4, 533.5), 'stairs', '往板南線（東側樓梯）', F, '捷運南側', '東側樓梯口'],
  ['B1_SC_E', 'B1', p(495, 525), 'junction', '', F, '捷運南側', 'M7 出口旁'],
  ['M7', 'B1', p(510.3, 519.5), 'exit', 'M7 出口（中山北路）', F, '捷運南側', 'M7 出口', 'M7'],

  // ===== B2 板南線大廳（付費區）與樓梯落點（非付費，經閘門進入）=====
  ['B2_L_W', 'B2', p(253, 611), 'junction', '板南線西側閘門外', F, '板南線大廳', 'M5 方向樓梯下'],
  ['B2_L_M', 'B2', p(321.4, 607.9), 'junction', '板南線 M4/M6 閘門外', F, '板南線大廳', 'M4/M6 方向樓梯下'],
  ['B2_L_E', 'B2', p(472.7, 611), 'junction', '板南線 M3/M8 閘門外', F, '板南線大廳', 'M3/M8 方向樓梯下'],
  ['B2_L_E2', 'B2', p(531.8, 578.4), 'junction', '板南線 M7 閘門外', F, '板南線大廳', 'M7 方向樓梯下'],
  ['B2_EL4', 'B2', p(261.7, 602.5), 'elevator', '4 號電梯（B2）', F, '板南線大廳', '西端'],
  ['B2_EL7', 'B2', p(519.3, 595.8), 'elevator', '7 號電梯（B2）', F, '板南線大廳', '東端'],
  ['BL_C_W', 'B2', p(262, 594), 'gate', '板南線閘門（西）', MRT, '板南線大廳', '西端'],
  ['BL_C_1', 'B2', p(317.2, 594), 'junction', '', MRT, '板南線大廳', '往月台樓梯（西）'],
  ['BL_C_2', 'B2', p(365.9, 594), 'junction', '', MRT, '板南線大廳', '往月台樓梯'],
  ['BL_C_C', 'B2', p(395.8, 594), 'junction', '板南線大廳中央', MRT, '板南線大廳', '6 號電梯旁'],
  ['BL_EL6', 'B2', p(395.8, 598.3), 'elevator', '6 號電梯（B2）', MRT, '板南線大廳', '中央'],
  ['BL_C_3', 'B2', p(425.5, 594), 'junction', '', MRT, '板南線大廳', '往月台樓梯'],
  ['BL_C_4', 'B2', p(475.8, 594), 'gate', '板南線閘門（東）', MRT, '板南線大廳', '往月台樓梯（東）'],
  ['BL_C_E', 'B2', p(520, 585), 'gate', '板南線閘門（M7）', MRT, '板南線大廳', '東端'],
  ['BL_STUB_1', 'B2', p(410, 560), 'junction', '', MRT, '板南線大廳', '往淡水信義線'],
  ['BL_STUB_2', 'B2', p(420, 515), 'junction', '往淡水信義線', MRT, '板南線大廳', '往淡水信義線通道'],
  ['BL_EL1', 'B2', p(422.8, 490.7), 'elevator', '1 號電梯（B2）', MRT, '板南線大廳', '往淡水信義線通道北端'],
  // ===== B2 台鐵／高鐵月台（公尺座標，依 OSM 月台位置；只描中段）=====
  ['TRA_P4_W', 'B2', w(15, -14.4), 'platform', '台鐵第 4 月台（西段）', TRA, '台鐵月台', '第 4 月台'],
  ['TRA_P4_E', 'B2', w(80, -3), 'platform', '台鐵第 4 月台（東段）', TRA, '台鐵月台', '第 4 月台'],
  ['TRA_P3_W', 'B2', w(15, 0.2), 'platform', '台鐵第 3 月台（西段）', TRA, '台鐵月台', '第 3 月台'],
  ['TRA_P3_E', 'B2', w(80, 11.5), 'platform', '台鐵第 3 月台（東段）', TRA, '台鐵月台', '第 3 月台'],
  ['HSR_P2_W', 'B2', w(15, 20.4), 'platform', '高鐵第 2 月台（西段）', HSR, '高鐵月台', '第 2 月台'],
  ['HSR_P2_E', 'B2', w(80, 31.7), 'platform', '高鐵第 2 月台（東段）', HSR, '高鐵月台', '第 2 月台'],
  ['HSR_P1_W', 'B2', w(15, 33.9), 'platform', '高鐵第 1 月台（西段）', HSR, '高鐵月台', '第 1 月台'],
  ['HSR_P1_E', 'B2', w(80, 45.3), 'platform', '高鐵第 1 月台（東段）', HSR, '高鐵月台', '第 1 月台'],

  // ===== B3 轉乘通道（非付費）=====
  ['B3_N', 'B3', p(491.3, 163.2), 'stairs', '轉乘通道北端（往 B1 市民大道側）', F, 'B3 轉乘通道', '北端樓梯'],
  ['B3_EL3', 'B3', p(505.4, 174.3), 'elevator', '3 號電梯（B3）', F, 'B3 轉乘通道', '北端'],
  ['B3_F_N', 'B3', p(480, 205), 'junction', '', F, 'B3 轉乘通道', '北段'],
  ['B3_F_W1', 'B3', p(428, 262), 'junction', '', F, 'B3 轉乘通道', '台鐵 B3 閘門前'],
  ['B3_F_W2', 'B3', p(433, 300), 'junction', '', F, 'B3 轉乘通道', '捷運閘門（西）前'],
  ['B3_F_W3', 'B3', p(425, 330), 'junction', '', F, 'B3 轉乘通道', '高鐵 B3 閘門前'],
  ['B3_F_E1', 'B3', p(492, 290), 'junction', '', F, 'B3 轉乘通道', '捷運閘門（東）前'],
  // ===== B3 台鐵／高鐵付費區 =====
  ['TRA_B3', 'B3', p(391, 258), 'junction', '台鐵 B3 付費區', TRA, '台鐵', '台鐵 B3 驗票閘門內'],
  ['TRA_B3_G', 'B3', p(404, 260), 'gate', '台鐵 B3 驗票閘門', TRA, '台鐵', '台鐵 B3 驗票閘門'],
  ['HSR_B3', 'B3', p(395.5, 327.8), 'junction', '高鐵 B3 付費區', HSR, '高鐵', '高鐵 B3 驗票閘門內'],
  ['HSR_B3_G', 'B3', p(410, 330), 'gate', '高鐵 B3 驗票閘門', HSR, '高鐵', '高鐵 B3 驗票閘門'],
  // ===== B3 捷運付費島（往淡水信義線月台）=====
  ['ISL_GW', 'B3', p(448, 300), 'gate', '捷運驗票閘門（西）', MRT, 'B3 捷運付費區', '捷運閘門'],
  ['ISL_GE', 'B3', p(478, 292), 'gate', '捷運驗票閘門（東）', MRT, 'B3 捷運付費區', '捷運閘門'],
  ['ISL_N', 'B3', p(463, 270), 'junction', '捷運詢問處', MRT, 'B3 捷運付費區', '詢問處旁'],
  ['ISL_ST1', 'B3', p(469.3, 280.3), 'stairs', '往淡水信義線月台（北）', MRT, 'B3 捷運付費區', '北側樓梯'],
  ['ISL_EL2', 'B3', p(461.5, 319), 'elevator', '2 號電梯（B3）', MRT, 'B3 捷運付費區', '中央'],
  ['ISL_ST2', 'B3', p(453.6, 357.9), 'stairs', '往淡水信義線月台（南）', MRT, 'B3 捷運付費區', '南側樓梯'],
  ['ISL_S', 'B3', p(440, 400), 'junction', '', MRT, 'B3 捷運付費區', '往板南線'],
  ['ISL_SE', 'B3', p(413.6, 446.3), 'stairs', '往板南線大廳', MRT, 'B3 捷運付費區', '南端樓梯'],
  ['ISL_EL1', 'B3', p(423.9, 447.8), 'elevator', '1 號電梯（B3）', MRT, 'B3 捷運付費區', '南端'],
  // ===== B3 板南線月台 =====
  ['BLP_1', 'B3', p(307.4, 559.4), 'junction', '', MRT, '板南線月台', '西段樓梯'],
  ['BLP_2', 'B3', p(368.6, 559.4), 'junction', '', MRT, '板南線月台', '中西段樓梯'],
  ['BLP_EL6', 'B3', p(399.7, 559.7), 'elevator', '6 號電梯（月台）', MRT, '板南線月台', '月台中央'],
  ['BLP_C', 'B3', p(399.7, 552), 'platform', '板南線月台', MRT, '板南線月台', '月台中央'],
  ['BLP_3', 'B3', p(426.1, 559.4), 'junction', '', MRT, '板南線月台', '中東段樓梯'],
  ['BLP_4', 'B3', p(487.3, 559.4), 'junction', '', MRT, '板南線月台', '東段樓梯'],

  // ===== B4 淡水信義線月台（沒有 B4 底圖，取 B3 樓梯正下方）=====
  ['RP_N', 'B4', { p: [469.3, 280.3] }, 'junction', '', MRT, '淡水信義線月台', '北側樓梯下'],
  ['RP_C', 'B4', { p: [461.5, 319] }, 'platform', '淡水信義線月台', MRT, '淡水信義線月台', '2 號電梯旁'],
  ['RP_S', 'B4', { p: [453.6, 357.9] }, 'junction', '', MRT, '淡水信義線月台', '南側樓梯下'],
];

// ----------------------------------------------------------------------
// 邊：[from, to, 類型, 選項]
// ----------------------------------------------------------------------
type E = [string, string, EdgeType, { oneway?: boolean; note?: string; dist?: number }?];
const GUESS_ESC = '只描了樓梯；手扶梯位置與方向待現場確認';
const PLAT = '台鐵／高鐵月台位置取自 OSM、樓梯位置為推測，待現場確認';
const E_: E[] = [
  // B1 北側走廊
  ['A1_LINK', 'B1_NW', 'walk'], ['B1_NW', 'Y_NW', 'walk'], ['B1_NW', 'B1_N1', 'walk'], ['B1_N1', 'Y_N1', 'walk'],
  ['B1_N1', 'B1_N2', 'walk'], ['B1_N2', 'B1_N3', 'walk'], ['B1_N3', 'Y_N3', 'walk'], ['B1_N3', 'B1_N4', 'walk'],
  ['B1_N4', 'B1_NE', 'walk'], ['B1_NE', 'M1', 'walk'], ['B1_NE', 'MRT_NE', 'walk'], ['MRT_NE', 'M2', 'walk'],
  ['MRT_NE', 'R_LINK', 'walk'], ['MRT_NE', 'B1_NE_ST', 'walk'], ['MRT_NE', 'B1_EL3', 'walk'],
  // 南北向走道
  ['B1_NW', 'B1_SW', 'walk'], ['B1_SW', 'K_SW', 'walk'],
  ['B1_N1', 'B1_W_TR', 'walk'], ['B1_W_TR', 'B1_W_HSR', 'walk'], ['B1_W_HSR', 'B1_S1', 'walk'],
  ['B1_N2', 'B1_C_TR', 'walk'], ['B1_C_TR', 'B1_C_HSR', 'walk'], ['B1_C_HSR', 'B1_S2', 'walk'],
  ['B1_N4', 'B1_E_TR', 'walk'], ['B1_E_TR', 'B1_E_HSR', 'walk'], ['B1_E_HSR', 'B1_S3', 'walk'],
  // 南側走廊與往南通道
  ['B1_SW', 'B1_S1', 'walk'], ['B1_S1', 'B1_S2', 'walk'], ['B1_S2', 'B1_S2B', 'walk'], ['B1_S2B', 'B1_S3', 'walk'],
  ['B1_S2B', 'B1_PW1', 'walk'], ['B1_PW1', 'K_LINK', 'walk'], ['B1_PW1', 'B1_PW2', 'walk'], ['B1_PW2', 'B1_SC_2B', 'walk'],
  ['B1_S3', 'B1_PE1', 'walk'], ['B1_PE1', 'M3', 'walk'], ['B1_PE1', 'B1_MRT_S', 'walk'], ['B1_MRT_S', 'B1_SC_C', 'walk'],
  // 南側大廳
  ['Z_LINK', 'B1_SC_W', 'walk'], ['B1_SC_W', 'M5', 'walk'], ['B1_SC_W', 'B1_SC_1', 'walk'],
  ['B1_SC_1', 'B1_EL4', 'walk'], ['B1_SC_1', 'B1_ST_W', 'walk'], ['B1_SC_1', 'B1_SC_2', 'walk'],
  ['B1_SC_2', 'M4', 'walk'], ['B1_SC_2', 'M6', 'walk'], ['B1_SC_2', 'B1_ST_M', 'walk'], ['B1_SC_2', 'B1_SC_2B', 'walk'],
  ['B1_SC_2B', 'B1_SC_C', 'walk'], ['B1_SC_C', 'B1_SC_4', 'walk'], ['B1_SC_4', 'M8', 'walk'], ['B1_SC_4', 'B1_ST_E', 'walk'],
  ['B1_SC_4', 'B1_SC_5', 'walk'], ['B1_SC_5', 'B1_EL7', 'walk'], ['B1_SC_5', 'B1_ST_E2', 'walk'], ['B1_SC_5', 'B1_SC_E', 'walk'],
  ['B1_SC_E', 'M7', 'walk'],
  // B1 台鐵／高鐵閘門
  ['B1_W_TR', 'TRA_G_W', 'gate'], ['TRA_G_W', 'TRA_B1_W', 'walk'],
  ['B1_C_TR', 'TRA_G_CW', 'gate'], ['TRA_G_CW', 'TRA_B1_W', 'walk'],
  ['B1_C_TR', 'TRA_G_CE', 'gate'], ['TRA_G_CE', 'TRA_B1_E', 'walk'],
  ['B1_E_TR', 'TRA_G_E', 'gate'], ['TRA_G_E', 'TRA_B1_E', 'walk'],
  ['B1_W_HSR', 'HSR_G_W', 'gate'], ['HSR_G_W', 'HSR_B1_W', 'walk'],
  ['B1_C_HSR', 'HSR_G_CW', 'gate'], ['HSR_G_CW', 'HSR_B1_W', 'walk'],
  ['B1_C_HSR', 'HSR_G_CE', 'gate'], ['HSR_G_CE', 'HSR_B1_E', 'walk'],
  ['B1_E_HSR', 'HSR_G_E', 'gate'], ['HSR_G_E', 'HSR_B1_E', 'walk'],
  // 台鐵／高鐵 B1 ↔ B2 月台
  ['TRA_B1_W', 'TRA_P4_W', 'stairs', { note: PLAT }], ['TRA_B1_W', 'TRA_P3_W', 'stairs', { note: PLAT }],
  ['TRA_B1_E', 'TRA_P4_E', 'stairs', { note: PLAT }], ['TRA_B1_E', 'TRA_P3_E', 'stairs', { note: PLAT }],
  ['HSR_B1_W', 'HSR_P2_W', 'stairs', { note: PLAT }], ['HSR_B1_W', 'HSR_P1_W', 'stairs', { note: PLAT }],
  ['HSR_B1_E', 'HSR_P2_E', 'stairs', { note: PLAT }], ['HSR_B1_E', 'HSR_P1_E', 'stairs', { note: PLAT }],
  ['TRA_P4_E', 'TRA_B1_E', 'elevator', { note: 'OSM 標示月台電梯（-2;0），是否停 B1 待確認' }],
  ['TRA_P3_E', 'TRA_B1_E', 'elevator', { note: 'OSM 標示月台電梯（-2;0），是否停 B1 待確認' }],
  ['HSR_P2_E', 'HSR_B1_E', 'elevator', { note: 'OSM 標示月台電梯（-2;0），是否停 B1 待確認' }],
  ['HSR_P1_E', 'HSR_B1_E', 'elevator', { note: 'OSM 標示月台電梯（-2;0），是否停 B1 待確認' }],
  ['TRA_P4_W', 'TRA_P4_E', 'walk'], ['TRA_P3_W', 'TRA_P3_E', 'walk'], ['HSR_P2_W', 'HSR_P2_E', 'walk'], ['HSR_P1_W', 'HSR_P1_E', 'walk'],
  // 台鐵／高鐵 B3 驗票閘門 ↔ 月台
  ['TRA_B3', 'TRA_P4_E', 'stairs', { note: PLAT }], ['TRA_B3', 'TRA_P3_E', 'stairs', { note: PLAT }],
  ['HSR_B3', 'HSR_P2_E', 'stairs', { note: PLAT }], ['HSR_B3', 'HSR_P1_E', 'stairs', { note: PLAT }],
  ['TRA_B3', 'TRA_B3_G', 'walk'], ['TRA_B3_G', 'B3_F_W1', 'gate'],
  ['HSR_B3', 'HSR_B3_G', 'walk'], ['HSR_B3_G', 'B3_F_W3', 'gate'],
  // B1 東北側 ↔ B3 轉乘通道
  ['B1_NE_ST', 'B3_N', 'stairs', { note: `北捷圖標「市民大道方向」；OSM 此處有往 B3 的手扶梯。${GUESS_ESC}` }],
  ['B1_EL3', 'B3_EL3', 'elevator'], ['B3_EL3', 'B3_N', 'walk'],
  // B3 轉乘通道
  ['B3_N', 'B3_F_N', 'walk'], ['B3_F_N', 'B3_F_W1', 'walk'], ['B3_F_W1', 'B3_F_W2', 'walk'], ['B3_F_W2', 'B3_F_W3', 'walk'],
  ['B3_F_N', 'B3_F_E1', 'walk'],
  ['B3_F_W2', 'ISL_GW', 'gate'], ['B3_F_E1', 'ISL_GE', 'gate'],
  // B3 捷運付費島
  ['ISL_GW', 'ISL_N', 'walk'], ['ISL_GE', 'ISL_N', 'walk'], ['ISL_N', 'ISL_ST1', 'walk'], ['ISL_N', 'ISL_EL2', 'walk'],
  ['ISL_EL2', 'ISL_ST2', 'walk'], ['ISL_ST2', 'ISL_S', 'walk'], ['ISL_S', 'ISL_SE', 'walk', { note: '付費島南段與板南線通道是否相連，待現場確認' }],
  ['ISL_SE', 'ISL_EL1', 'walk'],
  ['ISL_ST1', 'RP_N', 'stairs', { note: GUESS_ESC }], ['ISL_ST2', 'RP_S', 'stairs', { note: GUESS_ESC }], ['ISL_EL2', 'RP_C', 'elevator'],
  ['RP_N', 'RP_C', 'walk'], ['RP_C', 'RP_S', 'walk'],
  // B2 板南線 ↔ B3 南端（付費區內轉乘）
  ['BL_STUB_2', 'ISL_SE', 'stairs', { note: `北捷圖標「淡水信義線」。${GUESS_ESC}` }], ['BL_EL1', 'ISL_EL1', 'elevator'],
  ['BL_C_C', 'BL_STUB_1', 'walk'], ['BL_STUB_1', 'BL_STUB_2', 'walk'], ['BL_STUB_2', 'BL_EL1', 'walk'],
  // B1 南側 ↔ B2 板南線（樓梯落點在閘門外）
  ['B1_ST_W', 'B2_L_W', 'stairs', { note: GUESS_ESC }], ['B1_ST_M', 'B2_L_M', 'stairs', { note: GUESS_ESC }],
  ['B1_ST_E', 'B2_L_E', 'stairs', { note: GUESS_ESC }], ['B1_ST_E2', 'B2_L_E2', 'stairs', { note: GUESS_ESC }],
  ['B1_EL4', 'B2_EL4', 'elevator'], ['B1_EL7', 'B2_EL7', 'elevator'],
  ['B2_L_W', 'BL_C_W', 'gate', { note: 'OSM 此處有閘門；閘門在 B1 或 B2 待現場確認' }],
  ['B2_EL4', 'BL_C_W', 'gate', { note: '電梯旁的寬閘門，待確認' }],
  ['B2_L_M', 'BL_C_1', 'gate', { note: '閘門位置待現場確認' }],
  ['B2_L_E', 'BL_C_4', 'gate', { note: 'OSM 此處有閘門；閘門在 B1 或 B2 待現場確認' }],
  ['B2_L_E2', 'BL_C_E', 'gate', { note: '閘門位置待現場確認' }],
  ['B2_EL7', 'BL_C_E', 'gate', { note: '電梯旁的寬閘門，待確認' }],
  // B2 板南線大廳
  ['BL_C_W', 'BL_C_1', 'walk'], ['BL_C_1', 'BL_C_2', 'walk'], ['BL_C_2', 'BL_C_C', 'walk'], ['BL_C_C', 'BL_EL6', 'walk'],
  ['BL_C_C', 'BL_C_3', 'walk'], ['BL_C_3', 'BL_C_4', 'walk'], ['BL_C_4', 'BL_C_E', 'walk'],
  // B2 ↔ B3 板南線月台
  ['BL_C_1', 'BLP_1', 'stairs', { note: GUESS_ESC }], ['BL_C_2', 'BLP_2', 'stairs', { note: GUESS_ESC }],
  ['BL_C_3', 'BLP_3', 'stairs', { note: GUESS_ESC }], ['BL_C_4', 'BLP_4', 'stairs', { note: GUESS_ESC }],
  ['BL_EL6', 'BLP_EL6', 'elevator'],
  ['BLP_1', 'BLP_2', 'walk'], ['BLP_2', 'BLP_EL6', 'walk'], ['BLP_EL6', 'BLP_C', 'walk'], ['BLP_EL6', 'BLP_3', 'walk'], ['BLP_3', 'BLP_4', 'walk'],
];

// ----------------------------------------------------------------------
// 組裝
// ----------------------------------------------------------------------
export function buildCore(): Station {
  const levels = new Map(floors.map(f => [f.id, f.level]));
  const toWorld = (floor: string, at: At) => {
    if ('w' in at) return { x: at.w[0], z: at.w[1] };
    // B4 沒有底圖：像素座標沿用 B3 的平面圖（取正上方）
    const plan = PLANS[floor] ?? PLANS.B3!;
    return planToWorld(plan, at.p[0], at.p[1]);
  };
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const nodes: StationNode[] = N_.map(([id, floor, at, kind, name, area, zone, landmark, code]) => {
    const { x, z } = toWorld(floor, at);
    const n: StationNode = { id, name, floor, x: r1(x), z: r1(z), kind, area, zone, landmark };
    if (code) n.code = code;
    return n;
  });
  const byId = new Map(nodes.map(n => [n.id, n]));
  const edges: StationEdge[] = E_.map(([from, to, type, opt = {}]) => {
    const a = byId.get(from), b = byId.get(to);
    if (!a || !b) throw new Error(`邊 ${from} → ${to} 參照不存在的節點`);
    const e: StationEdge = {
      id: '', from, to, type,
      dist: opt.dist ?? Math.max(type === 'gate' ? 3 : 0.5, suggestDist(a, b, type, levels.get(a.floor)! - levels.get(b.floor)!)),
    };
    if (opt.oneway) e.oneway = true;
    if (opt.note) e.note = opt.note;
    e.id = edgeId(e);
    return e;
  });
  return {
    meta: {
      name: '台北車站（核心轉乘路網・描圖草稿）', version: 2, simulated: true,
      note: '依北捷台北車站資訊圖（BL12R10-SW 26.05）與 OpenStreetMap（© OpenStreetMap contributors，ODbL 1.0）描繪。'
        + '北捷圖是示意圖，位置誤差約 15–25 公尺；閘門、手扶梯、台鐵高鐵月台連通為推測，未經現場確認。',
    },
    floors, nodes, edges,
  };
}

if (import.meta.main) {
  const ROOT = resolve(import.meta.dirname, '..');
  const station = buildCore();
  const issues = validateStation(station);
  const errs = issues.filter(i => i.level === 'error');
  for (const i of issues) console.log(`${i.level === 'error' ? '✗' : '!'} ${i.msg}`);
  console.log(`\n${station.nodes.length} 個節點、${station.edges.length} 條邊；${errs.length} 個錯誤、${issues.length - errs.length} 個警告`);
  if (errs.length) process.exit(1);
  const out = join(ROOT, 'data/station.core.json');
  writeFileSync(out, JSON.stringify(station, null, 2) + '\n');
  console.log(`已寫入 ${out}`);
  if (process.argv.includes('--apply')) {
    const target = join(ROOT, 'data/station.json');
    if (existsSync(target)) {
      mkdirSync(join(ROOT, 'data/backups'), { recursive: true });
      const bak = join(ROOT, 'data/backups', `station-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.json`);
      copyFileSync(target, bak);
      console.log(`舊的 station.json 已備份到 ${bak}`);
    }
    writeFileSync(target, JSON.stringify(station, null, 2) + '\n');
    console.log(`已寫入 ${target}（重新啟動伺服器後生效）`);
  }
}
