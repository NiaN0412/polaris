# 資料來源調查（2026-12-18）

建圖用的官方平面圖與開放資料。**平面圖圖片沒有開放授權**（北捷頁尾標示「版權所有」，台鐵、高鐵、機捷未見授權），
只當描圖參考，放在本機 `data/plans/`（已 gitignore），**不要放進 repo 或公開分享**。
我們描出來的節點座標、連線是自己建立的資料。

## 推薦的描圖順序（B1 全層＋台鐵↔捷運轉乘）

1. **北捷「車站資訊圖」PDF**（B1–B4 共 4 頁，2026-05 版）：走道拓樸、閘門、出口最清楚
2. **北捷「車站位置圖」＋出口開放資料**：用來校正比例與位置
3. **台鐵「樓層指示圖」＋高鐵各層 SVG**：台鐵／高鐵閘門位置、B1↔B2↔B3 的垂直連通

## 來源清單

### 台北捷運（台北車站 R10/BL12，站碼 051）
| 內容 | 網址 | 備註 |
|---|---|---|
| 車站資訊圖 PDF（B1–B4） | https://web.metro.taipei/img/ALL/INFOPDF/051.pdf | 版本 BL12R10-SW(26.05)；有指北、無比例尺；含 M1–M8、電梯、Y/K/Z/R/機捷連通、台鐵高鐵閘門（北一門、南一門） |
| 車站位置圖 | https://web.metro.taipei/img/ALL/Route2200/051.jpg | 版本 BL12R10-MW(26.08)；Y1–Y28、Z1–Z10、K1–K12、R1–R5 全部出口對街廓，校正用 |
| 車站剖面圖 | https://web.metro.taipei/img/ALL/stationprofile/051.jpg | 看各層高低關係 |
| 車站資料（非公開 API） | POST https://web.metro.taipei/apis/metrostationapi/stationdetail，body `{"SID":"051","Lang":"tw"}` | M1–M8 經緯度、各電梯文字說明 |

### 台鐵（台北站）
- 車站頁：https://www.railway.gov.tw/tra-tip-web/tip/tip00H/tipH41/viewStaInfo/1000
- 樓層指示圖（2F～B3 立體分解圖，2020-03）：`https://www.railway.gov.tw/tra-tip-web/tip/img/28057c30-184b-4056-b9fa-6e538b73888d/1140x900`
  - 1F 閘門名稱：北1–3門、東1–3門、南1–3門、西1門、西3門；**不是等比例**
- B2 月台圖：`…/img/0a00114c-3667-4e2f-a897-78b2864d8eba/1140x900`；B3：`…/img/09409b37-5bdf-4b04-9837-f9964c5cad44/1140x900`（2007 年示意圖）
- 轉乘資訊：https://www.railway.gov.tw/tra-tip-web/tip/tip00H/tipH41/viewTransfer/1000

### 高鐵（台北站）
- 樓層導覽：https://www.thsrc.com.tw/ArticleContent/977abb69-413a-4ccf-a109-0272c24fd490
- 各層是向量 SVG（2026-06；B3 為 2025-01），描圖精度最好，但主要只有高鐵範圍

### 機場捷運 A1
- https://www.tymetro.com.tw/tymetro-new/tw/_pages/travel-guide/A1
- 車站立體圖：https://www.tymetro.com.tw/tymetro-new/upload/station/20230526042350_1.png（2023-05）；出口 1–7，出口 1 在 Y12 旁

### 地下街
| 代號 | 地下街 | 出口 | 營業時間 |
|---|---|---|---|
| Y | 台北地下街（市民大道／鄭州路下） | Y1–Y28 | 約 11:00–21:30，假日到 22:00（第三方資料，待現場確認） |
| Z | 站前地下街（忠孝西路下） | Z1–Z10 | 未查到 |
| K | K 區地下街（現為東森廣場） | K1–K12 | 未查到 |
| R | 中山地下街 | R1–R5 | 11:00–22:00（[北捷公告](https://www.metro.taipei/cp.aspx?n=1DE23B423CA113D2)） |
| M | 捷運出口 | M1–M8 | — |

- **示意資料的錯誤**：誠品站前店在 **K 區**，不是 Z 區，而且 2023-03-31 已歇業，K 區由東森接手。
- Y、Z、K 區沒有找到官方樓層導覽網站。

## 開放資料（政府資料開放授權條款第 1 版，可自由使用、需標示出處）
- 捷運出口座標：https://data.gov.tw/dataset/128428（CSV，Big5，含 M1–M8）
- 捷運出口電梯、坡道座標：https://data.gov.tw/dataset/128414
- 臺北市地下街（每條一筆、只有代表點）：https://data.gov.tw/dataset/121597
- 2008 北捷研究報告《臺北車站特定區災害分析…》（含平面圖）：data.taipei 資料集 65b71a88-3eae-495c-9ac8-7b9cb342d771

## OpenStreetMap（ODbL 授權）
北車範圍內已有不少室內圖資：約 73 條 corridor、288 條 footway、106 段 steps、18 座電梯、
24 個捷運出入口（M、Y1–Y12、K、Z、R1），樓層 −3～4。品質未驗證，Y13–Y28 可能不在查詢範圍。

### 實際匯入結果（2026-12-18，`npm run import:osm`）
- 採用 206 條室內步行 way，但分成 54 個互不相連的區塊；最大的一塊 251 個節點（B1 101、B2 74、1F 74、B3 2），
  涵蓋 **Y／Z／K／R 地下街、凱薩美食街、各出口樓梯**，含 63 個出口節點、15 個電梯節點、驗證 0 錯誤
- **台鐵／高鐵／捷運的月台都只畫了外框，沒有樓梯連到大廳**；多數閘門（臺鐵進站口、捷運驗票閘門…）是孤立的點，
  不在任何通道上。所以 **台鐵↔捷運轉乘的核心路線 OSM 沒有**，要用北捷 PDF 在編輯器裡補
- **樓層疑似標錯**：台北地下街、站前地下街在 OSM 標 −2，中山地下街、凱薩美食街標 −1，和大廳之間有 20 段「−2～−1」樓梯，需現場確認
- 10 座手扶梯 OSM 只標 `conveying=yes`，沒有方向
- 接不上路網：Y9–Y28 多數出口、機捷 1–7 號出入口、6 座電梯（附近沒有同樓層通道）

**授權注意**：若匯入 OSM 資料，衍生的地圖資料庫在公開散布時必須以 ODbL 釋出並標示「© OpenStreetMap contributors」。
本 repo 是公開的，所以採用前要先決定資料授權。

## 不能用的
- Google 地圖室內圖：服務條款禁止從中擷取資料。
