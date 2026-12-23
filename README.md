# Polaris 北車導航

不依賴精準定位的地下導航系統。規劃與進度見 [PLAN.md](PLAN.md)。

## 結構

```
packages/core   共用核心：空間模型 v2 型別、有向路徑規劃、資料驗證、位置描述（含測試）
apps/server     Node + WebSocket + SQLite（node:sqlite），同時提供建置後的前端
apps/web        Vite + Three.js 分層 3D 前端，以及 2D 地圖編輯器（/editor）
data/           站點資料（station.sample.json 為示意資料）
scripts/        工具腳本（資料驗證）
docs/           資料來源調查等文件
```

## 開發

需要 Node.js 24 以上（Node 直接執行 TypeScript，不需編譯）。

```bash
npm install
npm run dev        # server :8787 + Vite :5173（開 http://localhost:5173）
npm test           # 單元測試
npm run validate   # 驗證站點資料（可加 -- path/to/station.json）
npm run typecheck
```

## 正式執行 / 手機測試

```bash
npm run build      # 建置前端到 apps/web/dist
npm start          # server 在 :8787 同時提供前端、API、WebSocket
npm run tunnel     # Cloudflare Tunnel 取得 https 網址（需先安裝 cloudflared）
```

環境變數：`PORT`（預設 8787）、`STATION_FILE`（預設 data/station.json，不存在時讀示意資料）、`DB_FILE`（預設 data/polaris.db）、`EDITOR_TOKEN`（見下方編輯器）。

## 地圖編輯器

開 `http://localhost:8787/editor`（開發時 `http://localhost:5173/editor.html`）。

1. 選樓層 → 右側「載入底圖」放官方平面圖（來源見 [docs/SOURCES.md](docs/SOURCES.md)）
2. 「兩點校正」：在圖上點一段已知長度的兩端、輸入公尺數，設定比例尺
3. 用「底圖」工具（P）拖曳，對齊其他樓層（勾「顯示上下層」看上下層節點的位置）
4. 「連線」工具（E）沿著走道一路點下去：點節點會連過去，點空白處會新增路口
5. 樓梯、電梯：點完這層的端點後按 PageUp / PageDown 換樓層，再點另一端
6. 右側檢查器填名稱、種類、付費區、出口代碼、看得到的指示牌；邊可設單向、營業時間、寬度、階數
7. 驗證清單沒有錯誤才能存檔；Ctrl+S 存到伺服器，所有開著的頁面會自動更新

**寫入權限**：預設只有在架伺服器的那台電腦上直接開才能存檔，經 tunnel 或區網進來的一律唯讀。
要從別台裝置編輯，啟動時設 `EDITOR_TOKEN=某個密碼`，編輯器會要求輸入。

- 存檔寫到 `data/station.json`（進版控），舊版自動備份到 `data/backups/`
- 底圖存在 `data/plans/`，**不進版控、不經 tunnel 公開**（官方圖有著作權）
- 未存檔的修改會自動暫存在瀏覽器，重開時會詢問是否載入

## 資料格式（v2 重點）

- 節點 `area`：`free` 或 `paid:<系統>`；跨區的邊必須是 `type: "gate"`
- 邊 `oneway: true`：只能 from → to（手扶梯一律要標方向）
- 邊 `hours`：`{ "open": "07:00", "close": "22:00" }`，可跨午夜
- 邊的 `id` 可省略，預設為 `from>to:type`
- 樓層 `plan`：底圖檔名與擺放（`x`, `z` 左上角公尺座標、`scale` 公尺/像素、`rotation` 度）
- 邊另有選填的 `width`（淨寬公尺）、`steps`（階數）、`note`

## 從 OpenStreetMap 匯入

```bash
npm run import:osm -- --fetch   # 下載北車範圍的 OSM 資料（data/osm/，不進版控）並轉換
npm run import:osm              # 用已下載的資料重新轉換
```

產出 `data/station.osm.json`（草稿），在編輯器按「匯入」載入、修正後再存檔。
匯入會：只取地下室內的步行路網、依相連通道推斷樓梯端點的樓層、電梯每層一個節點、
從月台往外推付費區（碰到閘門停）、合併沒有意義的轉折點、只留最大的連通區塊。

**授權**：`data/station.osm.json` 以及由它修改而來的資料衍生自 OpenStreetMap，
依 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/) 釋出，須標示「© OpenStreetMap contributors」。

## 核心轉乘路網（描圖草稿）

```bash
npm run trace:core            # 產生 data/station.core.json
npm run trace:core -- --apply # 另外寫入 data/station.json（舊檔先備份）
```

依北捷「台北車站資訊圖」描出 B1 大廳、台鐵／高鐵閘門與月台、B3 轉乘通道、板南線與淡水信義線。
節點以平面圖像素記錄，B1–B3 會和底圖（`data/plans/metro-B1.png` 等，自行放置、不進版控）對齊。
北捷圖是示意圖，位置誤差約 15–25 公尺；手扶梯、閘門位置、台鐵高鐵月台連通都是推測，須現場確認。
想直接看草稿：伺服器啟動時設 `STATION_FILE=data/station.core.json`。
