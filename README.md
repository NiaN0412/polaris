# Polaris 北車導航

不依賴精準定位的地下導航系統。規劃與進度見 [PLAN.md](PLAN.md)。

## 結構

```
packages/core   共用核心：空間模型 v2 型別、有向路徑規劃、資料驗證、位置描述（含測試）
apps/server     Node + WebSocket + SQLite（node:sqlite），同時提供建置後的前端
apps/web        Vite + Three.js 分層 3D 前端
data/           站點資料（station.sample.json 為示意資料）
scripts/        工具腳本（資料驗證）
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

環境變數：`PORT`（預設 8787）、`STATION_FILE`（預設 data/station.sample.json）、`DB_FILE`（預設 data/polaris.db）。

## 資料格式（v2 重點）

- 節點 `area`：`free` 或 `paid:<系統>`；跨區的邊必須是 `type: "gate"`
- 邊 `oneway: true`：只能 from → to（手扶梯一律要標方向）
- 邊 `hours`：`{ "open": "07:00", "close": "22:00" }`，可跨午夜
- 邊的 `id` 可省略，預設為 `from>to:type`
