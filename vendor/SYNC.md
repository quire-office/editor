# vendor 來源登記
- 檔案：renderer.js
- 來源：quire-www repo `public/playground/renderer.js`
- 來源 commit：quire-www@`a1a3f13`（2026-11-11）
- SHA-256：`961bfcace9a3bfc07b931972ea1cc7bacfd3561460a210e0cd3a61f7a1ca78a3`
  （上游基線 `96977b69cb84c6e1b2f8d6101638a03b6f0426f0c530feffe44dd5dc49ca98dc`
  ＋ 本倉本地修補，**非逐字元同步態**——下游比對上游時先扣掉下列差異）
- 本倉本地修補（2026-11-29 all-fixes，逐項可溯源）：
  1. `decodeImageItem`：點陣圖 MIME 白名單（封 SVG）、base64 驗證、32 筆 LRU。
  2. `renderToken`：`WeakMap<canvas, token>` 代次制修多頁並行白頁。
  3. 直排 `FLAG_DIR_VERT`／`VERT270` 旋轉錨點逐式對齊真值源
     `quire/shells/native/src/render_svg.rs`（EAVERT 依 E2b 不旋轉）。
  4. 字型堆疊第一順位固定 `"Quire Noto Sans TC"`（U5-n 單一尺鐵律；文件宣告
     family 僅作缺字 fallback）。
  5. DPR≤3／backing≤16MP、`fillRect` 邏輯尺寸、`Rule.dash` 零段過濾、
     `sniffContainerKind` 首尾 64KB 掃描窗。
- 理由：編輯器外殼與官網 playground 共用同一顯示列表繪製器，避免雙實作漂移；
  搬進 quire-editor repo 時本檔轉為 @quire/core 內建繪製器，官網改引用 npm 包。
  上述 1–5 屬安全與正確性修復，**應回饋上游 quire-www 後再回歸逐字元同步**。

## SHA-256 校驗說明
- 每次自 `quire-www` 同步 `vendor/renderer.js` 後，須執行 `sha256sum vendor/renderer.js` 核對並同步更新本檔的來源 commit 與 SHA-256 摘要，確保產物未被意外改動或漂移。
- 引擎 WASM 產物（`vendor/pkg/quire_web.js`、`vendor/pkg/quire_web_bg.wasm`）嚴禁進倉，由 `scripts/fetch-wasm.mjs` 依 `engine.assets.json` 的 SHA-256 強制校驗後寫入。

## 跨倉契約說明（Cross-Repo Contract）
- **繪製器契約（`quire-www` ↔ `editor`）**：`vendor/renderer.js` 的顯示列表項目格式（`Text`、`Rect`、`Rule`、`Image` 等）須與引擎 `page_display_list` 輸出及 `quire-www` playground 保持一致；修改顯示列表結構時應先更新上游來源再同步至本倉並登記本檔。
- **引擎版本鎖定契約（`quire-office/quire` ↔ `editor`）**：`engine.assets.json` 的 `version` 與各資產 `sha256` 為唯一版本真相。CI（`.github/workflows/deploy-pages.yml`）依 `engine.assets.json` 的 `version` 簽出對應標籤 `v<version>` 的 `quire-office/quire` 執行跨倉自檢，不得浮動追蹤 `main` HEAD，以防跨倉版本漂移。
