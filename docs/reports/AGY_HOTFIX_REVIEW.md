# Quire Editor v12 Hotfix 上線前嚴格審查報告（純 Review）

- **審查基準**：worktree `/home/jerry/projects/editor/.worktrees/hotfix`（分支 `v12-hotfix-impl`，HEAD `d82147e`＝現 `origin/main`）
- **審查對象**：
  - 封包目錄：`~/incoming/v12-hotfix/`（`README.md`、`files/` 4 檔、`patch/quire-editor-v12-hotfix-mobile-rail-slides-deploy.patch`）
  - 變更清單：`.github/workflows/deploy-pages.yml`、`css/slides.css`、`js/components/quire-rail.js`、`js/qslides-ui.js`
  - PM 前置已驗項目（不重查）：patch ↔ `files/` 4/4 逐 bytes 相同、對 `d82147e` `git apply` 乾淨、新增僅 +100 行、零 `innerHTML`/`eval`/`'*'`/`confirm`、`opencc` 零簡體。
- **審查紀律**：零修改工作樹既有檔案、未執行 `git apply`；唯一寫入檔案為本報告（`docs/reports/AGY_HOTFIX_REVIEW.md`）。行號標註凡涉及 4 支變更檔者，預設皆指封包套用後（即 `~/incoming/v12-hotfix/files/...`）行號，並於需要對照處加註 `d82147e` 原行號。
- **總體裁決**：**需修後上線（CONDITIONAL — 0 BLOCKER / 1 MAJOR / 4 MINOR / 5 INFO）**

---

## 一、宣稱的四項修復逐項裁決

### 項目 1：`quire-rail.js` 手機底部列直排損毀修復

#### 1.1 總體裁決 — 【INFO】（通過）
- **結論**：**修復精準命中根因，權重與層疊順序均正確、零桌面態誤傷、瀏覽器相容性低於或對齊倉庫既有基線。**
- **證據（檔案:行）**：
  - `js/components/quire-rail.js:20-27`（套用後）：
    - L23：`:where(quire-rail.m365-rail) { display: flex; flex-direction: column; align-items: center; box-sizing: border-box; }` → 選擇器權重 `(0, 0, 0)`。
    - L24：`@media (max-width: 768px) { :where(quire-rail.m365-rail) { flex-direction: row; justify-content: space-around; } }` → 選擇器權重 `(0, 0, 0)`。
    - L25：`quire-rail[hidden] { display: none; }` → 權重 `(0, 1, 1)`，僅於帶 `hidden` 屬性時匹配。
    - L27：`document.head.prepend(style)` → 注入於 `<head>` 最前方，早於全站 5 頁的 `<link rel="stylesheet" href="...css/m365-shell.css">`（`index.html:9`、`word.html:9`、`sheet.html:9`、`slides.html:9`、`templates.html:8`）。
  - **原缺陷根因核實（`d82147e` 對照）**：
    - `d82147e` 版 `js/components/quire-rail.js:23` 選擇器為 `quire-rail.m365-rail`，權重 `(0, 1, 1)`。
    - `css/m365-shell.css:178-200` 在 `@media (max-width: 768px)` 下定義 `.m365-rail`（權重 `(0, 1, 0)`）與 `.m365-shell.m365-scroll-page .m365-rail`（權重 `(0, 3, 0)`）。
    - `index.html:321` 與 `templates.html:11` 具備 `.m365-scroll-page`，因此 `(0, 3, 0) > (0, 1, 1)` 僥倖過關（這也是 `tests/v12_visual_qc_probe.mjs` 僅掃 `templates.html` 時未攔截此事故的原因）；但 `word.html`、`sheet.html`、`slides.html` 外層僅有 `.m365-shell`，僅命中 `.m365-rail` `(0, 1, 0) < (0, 1, 1)`，導致即使 fallback `<style>` 被 `prepend` 在前，仍以更高權重把 `flex-direction: row` 強壓回 `column` 而直排損毀。
  - **修後層疊與權重勝敗比對**：
    - **手機態（`<= 768px`）**：`css/m365-shell.css:183` `.m365-rail` `(0, 1, 0)` 及 `L184` `.m365-shell.m365-scroll-page .m365-rail` `(0, 3, 0)` 在**權重**（皆高於 `(0, 0, 0)`）與**來源順序**（位於 `prepend` 之後）雙雙勝出，完整接管 `position: fixed; flex-direction: row; justify-content: space-around; height: var(--m365-mobile-bar-h)`。若外部宿主單獨引入 `<quire-rail>` 未載 `m365-shell.css`，L24 的 `@media (max-width: 768px)` 亦提供零權重橫排保底。
    - **桌面態（`>= 769px`）**：L24 斷點 `@media (max-width: 768px)` 與 `css/m365-shell.css:178` 完全一致，桌面視寬完全不命中 L24；`css/m365-shell.css:50` `.m365-rail` `(0, 1, 0)` 與 `L65` `(0, 3, 0)` 正常勝出，**零桌面態誤傷**。
    - **嵌入模式與列印模式**：`css/m365-shell.css:323-324`（`?embed=1`）、`word.html:13-30` 與 `css/slides.css:713-726`（`@media print`）皆具 `!important`，且零權重 `:where()` 連非 `!important` 的 `.m365-rail` 隱藏規則也不再干擾。
  - **`:where()` 瀏覽器支援缺口與倉庫支援矩陣查驗**：
    - 倉庫無 `.browserslistrc`，`package.json:1-27` 亦未宣告 `browserslist`。
    - 依倉庫既有核心執行時 CSS/DOM API 推得**實質瀏覽器下限**：
      - `css/slides.css:764`：`height: 100dvh` → Chrome 108+ / Firefox 101+ / Safari 15.4+
      - `css/m365-shell.css:46`：`overflow-x: clip` → Chrome 90+ / Firefox 81+ / Safari 16+
      - `css/slides.css:163,207,351`：`aspect-ratio: 16 / 9` → Chrome 88+ / Firefox 89+ / Safari 15+
      - 全站多檔（`js/home.js`、`js/qsheet-ui.js`、`js/qslides-ui.js`、`js/components/*.js`）：`Element.prototype.replaceChildren()` → Chrome 86+ / Firefox 78+ / Safari 14+
    - `:where()` 支援度為 **Chrome 88+ / Edge 88+ / Firefox 78+ / Safari 14+**，**低於或等同倉庫既有實質下限**，無須補 `@supports`。且縱使在假設的 Chrome < 88 舊瀏覽器上，瀏覽器只會靜默丟棄不認識的 `:where(...)` 規則，全站 5 頁立即無縫由 `css/m365-shell.css` 的純 `.m365-rail` 接手，不會白畫面或直排損毀（僅獨立外部引入且不載 `m365-shell.css` 的極舊環境會失去保底 flex）。
- **修法（非必改）**：可順手更新 `js/components/quire-rail.js:4` JSDoc 註解，將舊字樣 `（quire-rail.m365-rail）` 同步為 `（:where(quire-rail.m365-rail)）`。（附註：同家族 `js/components/quire-template-gallery.js:35-39` 仍使用一般權重降級選擇器，非本熱修範圍，留待後續統一。）

---

### 項目 2：`deploy-pages.yml` 補部署 `templates.html`/`embed-demo.html`＋v12 執行時檔案完整性閘門

#### 2.1 完整性閘門漏列全站必載依賴 `js/ui-dialog.js` — 【MINOR】
- **結論**：**`templates.html`、`embed-demo.html` 線上 404 已徹底修復，且 v12 改動之全部 29 支執行時檔案均已複製進 `dist/` 並納入閘門；但閘門清單（23/24 支 `js/` 檔）漏列全站 6 頁共載的執行時依賴 `js/ui-dialog.js`。**
- **證據（檔案:行）**：
  - `.github/workflows/deploy-pages.yml:99-106`（`cp` 行逐一核對）：
    - `L99`：`cp index.html word.html sheet.html slides.html templates.html embed-demo.html dist/` → 全站 6 頁執行時 HTML 齊全（倉內另一 `.html` 為 `tests/v12_embed_fixture.html`，屬測試治具，非部署檔）。
    - `L100`：`cp -r css/. dist/css/` → 含全站 5 支 CSS（`m365-shell.css`、`style.css`、`sheet.css`、`slides.css`、`templates.css`）。
    - `L101,103`：`icons/quire-mark.svg`、`icons/LICENSE.txt`（已驗證 `icons/src/*.svg`、`icons/icon-map.json`、`icons/sprite-symbols.part` 僅為 `scripts/gen_icon_sprite.py` 建置期來源，零執行時參照）。
    - `L102`：`cp -r js/. dist/js/` → 遞迴複製 `js/` 下全部 **24** 支 `.js` 檔（含 `js/components/` 7 支與 `js/ui-dialog.js`）。
    - `L104-106`：`vendor/renderer.js`、`vendor/pkg/quire_web.js`、`vendor/pkg/quire_web_bg.wasm`、`dist/CNAME` 均齊全（已驗證 `engine.assets.json` 僅供 CI/建置期腳本讀取，零瀏覽器執行時參照）。
  - **對照 v12 變動檔案（`git diff --name-status 28f8e32..d82147e`）**：
    - 扣除 `docs/`、`scripts/`、`tests/` 後，v12 共動過 **29 支執行時檔**（6 HTML＋5 CSS＋18 JS，即原 v12 27 檔加上修復提交動到的 `js/qword-core.js` 與 `js/qsheet-core.js`），**29/29 皆已由 `L99-102` 複製進 `dist/`，且 29/29 皆列於 `L108-115` 閘門清單**（含 `css/templates.css`、`js/recent-store.js`、`js/template-registry.js`、`js/templates-ui.js`、`js/embed-demo.js` 與全部 7 支 `js/components/*.js`）。
  - **閘門漏檢點**：
    - `js/components/quire-storage-bar.js:25`（v12 提交 `2c79df3` 新增）：`import * as uiDialogMod from '../ui-dialog.js';`
    - `js/components/index.js:8` 匯入 `quire-storage-bar.js`，而全站 6 頁（`index.html`、`word.html`、`sheet.html`、`slides.html`、`templates.html`、`embed-demo.html`）皆直接或間接載入 `js/components/index.js`（另 `js/qsheet-ui.js:20` 亦匯入 `./ui-dialog.js`）。
    - `.github/workflows/deploy-pages.yml:108-119` 的 `for f in ...` 檢查清單收錄了 `js/` 下 23 支檔案，唯獨漏列 **`js/ui-dialog.js`**。雖然目前 `L102` `cp -r js/. dist/js/` 會將其複製進 `dist/`（不會立即 404），但若日後部署腳本改為白名單複製或檔案誤刪，完整性閘門會假綠放行、導致全站 6 頁 ES Module 連結期全面癱瘓。
- **修法**：於 `.github/workflows/deploy-pages.yml:112`（`js/recent-store.js` 旁）補入 `js/ui-dialog.js`（1 詞增量，可順手在 `L120` 的 `ls -la` 加上 `dist/js/components` 便於 CI 日誌核對）。

#### 2.2 完整性閘門真 fail 與 Workflow 注入面查驗 — 【INFO】（通過）
- **結論**：**閘門為真紅燈阻斷部署，且 `.github/workflows/deploy-pages.yml` 本次改動與全檔均無 shell 注入面。**
- **證據（檔案:行）**：
  - `.github/workflows/deploy-pages.yml:96`：`set -euo pipefail`；`L118`：`test -f "dist/$f" || { echo "缺 dist/$f"; exit 1; }` → 缺任一檔立即 `exit 1` 使 `build` job 失敗，阻斷 `L138` `upload-pages-artifact` 與 `L200-212` `deploy` job（`needs: build`）。
  - 注入面檢查：`L99` 與 `L108-118` 全為寫死靜態檔名，`"dist/$f"` 與 `"缺 dist/$f"` 皆有雙引號保護；全檔所有 `run:` 區段零 `${{ github.event.* }}` 或外部輸入插值（全檔唯一 `${{ ... }}` 位於 `L209` `environment.url`）。
- **修法**：無需修改。

---

### 項目 3：Slides 縮圖實景預覽（`js/qslides-ui.js`、`css/slides.css`）

#### 3.1 大簡報（50 頁）每次操作全量重建 N 頁縮圖 DOM＋原圖同步重解碼（與 v12 載入減重目標衝突） — 【MAJOR】
- **結論**：**`renderThumbnails()` 每次呼叫均以 `thumbsEl.replaceChildren()` 全量銷毀並重建全部 `N` 頁完整縮圖 DOM 與全解析度 `<img>`，且在切換投影片、拖曳調色盤、變更視窗大小、修改檔名與單頁編輯時無條件全量重跑；對 50 頁含圖／表簡報將造成嚴重主執行緒卡頓與數百 MB 位圖記憶體峰值，直接抵觸 v12 載入減重卡（`t_00bdaf2b`）之延遲載入與降載動機。**
- **證據（檔案:行）**：
  1. **高頻全量重建路徑（`N` 倍放大）**：
     - `js/qslides-ui.js:187-225`：`renderThumbnails()` 每次執行皆 `L193` `thumbsEl.replaceChildren()`，再對 `st.slides` 逐頁呼叫 `L213` `renderElementsInto(miniStage, s, st, false)`。
     - 改版前每頁僅 3 顆極輕量節點（50 頁＝150 節點、零圖片、零表格）；改版後每頁建立完整 `960×540` 舞台與所有物件（含 `table` 每個 `<tr>`/`<td>`，50 頁含表格與 8–15 個物件即膨脹至 **700～2,500+ DOM 節點**，外加 50 個 `transform: scale(...)` 合成層壓力）。
     - 觸發點全走全量 `renderAll()`（`L367` 呼 `renderThumbnails()`）：
       - **純切換投影片**：點擊縮圖 `L217` 呼 `core.goToSlide(idx)` → `js/qslides-core.js:207` 發出 `'slide:change'` → `js/qslides-ui.js:719-734` 未分流 `'slide:change'`，直接進 `renderAll()` 銷毀並重建全部 50 張縮圖（只為移動 `.active` class！）。
       - **即時調色盤拖曳**：`js/qslides-ui.js:783-786`（`textColorIn` `input`）與 `L792-795`（`fillColorIn` `input`）每幀觸發 `updateElement` → `slides:mutated` → `renderAll()` → 以 60Hz 頻率反覆重建全部 50 張縮圖。
       - **視窗縮放**：`js/qslides-ui.js:890-892` 既有 `window.addEventListener('resize', () => { if (!isDragging) renderAll(); })`，拖曳視窗邊框期間每 tick 都進 `renderAll()` 重建全部 50 張縮圖，**同時**新加的 `L184` `window.addEventListener('resize', () => syncThumbScales())` 與 `L181` `ResizeObserver` 又各自觸發 `syncThumbScales()`，形成三重疊加浪費。
       - **修改檔名**：`js/qslides-ui.js:764-768` 改檔名呼叫 `renderAll()`，亦無謂重建全部縮圖。
  2. **圖片元素記憶體峰值與重複解碼（抵觸 `t_00bdaf2b` 減重方向）**：
     - `js/qslides-ui.js:251-255`：`renderElementsInto()` 直接建立 `<img>` 並寫入原始 `el.imageDataUrl`（來源為 `.pptx` 內嵌圖片或 `L826` `FileReader.readAsDataURL`，單檔上限 `MAX_PPTX_FILE_BYTES = 50 MB`），**既無 `img.decoding = 'async'`、無 `img.loading = 'lazy'`，亦無視口虛擬化／`IntersectionObserver` 懶掛載或低解析縮圖快取**。
     - 50 頁若各含 1 張 1920×1080 原圖，即便縮圖框僅 `147×83 px`（手機 `80×45 px`），瀏覽器仍同步解析 50 份 base64 `data:` URI 並於 RAM/GPU 同時解碼 50 張原圖位圖（約 **415 MB** 未壓縮 RGBA 位圖記憶體）；且每次切換頁面或 resize 時因 `thumbsEl.replaceChildren()` 銷毀全部 `<img>` 再重建，反覆觸發 base64 解析與位圖重解碼，造成明顯卡頓與記憶體鋸齒峰值。
     - 註：倉庫內 `perf/lazy-boot` 分支目前指向 `d82147e`（`t_00bdaf2b` 尚未合入主線提交），但其載入減重目標正是消除開檔／啟動期的全量熱解碼與無謂記憶體配置；目前縮圖全量同步渲染原圖的作法與該方向正面衝突。
  3. **次生效能問題（`syncThumbScales` Layout Thrashing）**：
     - `js/qslides-ui.js:166-173` 在 `.forEach` 迴圈內交錯執行 DOM 幾何讀取（`L169` `box.clientWidth`）與樣式寫入（`L171` `stage.style.transform = ...`）；50 頁時每回呼叫都可能引發數十次連續樣式／版面失效檢查。
- **修法**：
  1. **事件分流與差異更新**：
     - 於 `js/qslides-ui.js:719-734` `core.subscribe` 新增 `if (type === 'slide:change')` 分支：僅切換既有 `.qp-thumb` 的 `.active` class（`syncActiveThumb()`），更新 `canvasEl`/`notesEl`/`bgColorIn`/狀態列，**絕不重建縮圖 DOM**。
     - 於 `js/qslides-ui.js:890-892` `window.resize` 改為僅重繪 `canvasEl`（並由既有 `ResizeObserver` 處理縮圖縮放），**移除 `L184` 重複的 `window.addEventListener('resize', () => syncThumbScales())`**（僅在 `typeof ResizeObserver === 'undefined'` 時才退回監聽 `window.resize`），且將 `ro` 存為模組變數以利受控管理。
     - `fileNameInput` `change`（`L764-768`）改呼 `syncStatusBar()` 即可；單頁內容編輯（`slides:mutated` 且頁數／各頁 `id` 順序未變）改為僅重繪 `activeSlideIndex` 單張 `.qp-thumb-stage`（搭配 `rAF` 節流避免調色盤 60Hz 重繪）。
  2. **大簡報縮圖懶掛載與圖片減重**：
     - 縮圖層以 `IntersectionObserver`（`root: thumbsEl, rootMargin: '200px'`）僅對進入視口與鄰近緩衝區的投影片執行 `renderElementsInto(miniStage, ...)`，視口外先保留背景色與佔位（或延遲填裝）。
     - `renderElementsInto()` 於 `!interactive` 模式補上 `img.decoding = 'async'; img.loading = 'lazy';`，且對大尺寸 `el.imageDataUrl`（如 > 64 KB）以 `<canvas>` 降採樣至縮圖最大寬度（如 `320px`）並以 `Map`（限額 LRU）快取縮圖 `data:`／`blob:` URL（或共用同一份縮圖快取，避免每次重繪重複解碼原圖）。
  3. **消除 `syncThumbScales()` Layout Thrashing**：先單次讀取首張可見 `.qp-thumb-box` 的 `clientWidth`（或先 `map` 收集全部寬度再統一寫入 `transform`），並以 `requestAnimationFrame` 合併重複排程。

#### 3.2 縮圖於 detached 節點呼叫 `renderElementsInto` 致字級系統性失真＋行動縮放初始跳動＋表格微縮捲軸 — 【MINOR】
- **結論**：**`renderThumbnails()` 在 `miniStage` 尚未掛入 DOM 前即呼叫 `renderElementsInto()`，觸發 `container.clientWidth === 0` 退回常數 `800 / w`，導致全站 16:9 縮圖文字字級恆縮 -16.7%（4:3 則放大 +11.1%）；另行動版 CSS 預設縮放 `scale(0.098)` 與實際寬度比例 `0.0833` 落差 17.6%，且縮圖內溢出表格會顯示微縮捲軸。**
- **證據（檔案:行）**：
  - `js/qslides-ui.js:209-214`：先建 detached `miniStage`（`width = 960px, height = 540px`），`L213` 呼叫 `renderElementsInto(miniStage, s, st, false)`，**之後**才於 `L214,218` 掛入 DOM。
  - `js/qslides-ui.js:277`：`node.style.fontSize = \`${Math.max(10, Math.round((el.fontSize || 20) * (container.clientWidth || 800) / w))}px\`;`。因 `miniStage` 未掛入 DOM，`miniStage.clientWidth === 0` 永遠退回 `800`：
    - 16:9（`w = 960`）：`miniStage` 畫布寬為 `960px`（應以 `1:1` 寫入 `el.fontSize` 再整體等比縮小），卻被乘上 `800 / 960 = 0.8333`，所有標題／內文在縮圖中系統性縮小約 16.7%（例：36pt 標題變 `30px`）。
    - 4:3（`w = 720`）：乘上 `800 / 720 = 1.111`，字級放大 11.1%，斷行位置與主畫布不一致。
  - `css/slides.css:901-904, 925-927`：行動版 `.qp-thumb` 寬 `108px`、`.qp-thumb-num` 寬 `18px`、`gap: 6px`、`.qp-thumb-box` 邊框左右合計 `4px`，實得內寬 `cw = 108 - 18 - 6 - 4 = 80px`，正確縮放比應為 `80 / 960 = 0.0833`，但 CSS fallback 寫成 `transform: scale(0.098)`（高估 17.6%），在 `rAF` 執行 `syncThumbScales()` 前若發生繪製會出現首幀裁切跳動。
  - `css/slides.css:231-236`：`.qp-el-table-wrap { overflow: auto; }` 未針對 `.qp-thumb-stage` 覆寫為 `overflow: hidden`，當表格內容超過外框時，縮圖內會畫出微縮捲軸。
- **修法**：
  1. `js/qslides-ui.js:277` 改以 `const refW = container.clientWidth || parseFloat(container.style.width) || 800;` 計算字級比例（`miniStage` 已明確設定 `style.width = ${baseW}px`，`refW / w` 精確為 `1.0`）。
  2. `css/slides.css:926` 將行動版 `.qp-thumb-stage` 預設值改為 `transform: scale(0.0833);`，並補 `.qp-thumb-stage .qp-el-table-wrap { overflow: hidden; }`。

#### 3.3 `ResizeObserver` 生命週期與只讀路徑驗證 — 【INFO】（通過）
- **結論**：**無 per-thumbnail `ResizeObserver` 洩漏；`renderElementsInto(..., false)` 確認為純只讀路徑、零狀態變異，且 `.qp-el` 查詢不受縮圖同類節點干擾。**
- **證據（檔案:行）**：
  - `js/qslides-ui.js:176-185`：`ensureThumbResizeObserver()` 以模組單例旗標 `thumbResizeBound` 守門，僅建立 1 個 `ResizeObserver` 監聽頁面生命週期常駐容器 `#qp-thumbs`（`slides.html:504`），重複呼叫 `renderThumbnails()` 不會建立新 observer 或重複 `observe()`。
  - `js/qslides-ui.js:227-352`：`interactive === false` 時僅讀取 `slide`/`st`/`el` 屬性建構 DOM，不修改任何模型資料、不標 `.selected`（`L237`），且完整跳過 `if (interactive)`（`L285-348`）零事件綁定；`css/slides.css:178-179` 設定 `pointer-events: none; user-select: none;`，確保點擊與手機橫向滑動事件穿透至 `.qp-thumb`/`.qp-thumbs`（不會被 `.qp-el { touch-action: none }` 劫持手勢）。
  - 全倉 `.qp-el`／`[data-el-id]` 查詢核實：`js/qslides-ui.js:146,969` 與探針 `tests/qslides_drag_dblclick_probe.mjs`、`tests/qslides_zorder_probe.mjs` 全數限定於 `canvasEl`／`#qp-canvas` 範圍，不會誤命中 `#qp-thumbs` 內節點。
- **修法**：無需修改（重複 `window.resize` 清理併入 #3.1）。

---

### 項目 4：手機底部快捷列 SVG 圖示（`js/qslides-ui.js`、`css/slides.css`）

#### 4.1 6 組 `<symbol>` 引用全存在、命名合規且零舊符號雙軌殘留 — 【INFO】（通過）
- **結論**：**6 顆按鈕引用之 `<symbol>` ID 在 `slides.html` 100% 存在（零死引用），完整沿用 Slides 既有 v9/v11 `qp-ico-*` 24×24 多色 Fluent 慣例，且舊 `textContent` 字元圖示已徹底清除、無雙軌殘留。**
- **證據（逐一點名對照表）**：

| # | `js/qslides-ui.js` 位置 | 引用 symbol ID | `slides.html` 定義位置 | 狀態 | 執行指令（live） |
|---|---|---|---|---|---|
| 1 | `L1193` | `#qp-ico-textbox` | `slides.html:100-104` | **存在（24×24 多色 Fluent）** | `insert.text` |
| 2 | `L1194` | `#qp-ico-rect` | `slides.html:105-107` | **存在（24×24 多色 Fluent）** | `insert.rect` |
| 3 | `L1195` | `#qp-ico-ellipse` | `slides.html:108-110` | **存在（24×24 多色 Fluent）** | `insert.ellipse` |
| 4 | `L1196` | `#qp-ico-picture` | `slides.html:111-115` | **存在（24×24 多色 Fluent）** | `insert.image` |
| 5 | `L1197` | `#qp-ico-new-slide` | `slides.html:55-59` | **存在（24×24 多色 Fluent）** | `slide.add` |
| 6 | `L1198` | `#qp-ico-del-slide` | `slides.html:73-76` | **存在（24×24 多色 Fluent）** | `element.delete`（見 #4.2） |

- **命名慣例與雙軌殘留查驗**：
  - 全站三層 Fluent SVG 命名慣例清晰一致：`word.html`（v9 `94d68ce`）採 `icon-*`、`slides.html`（v11 `qp-*` 命名空間）採 `qp-ico-*`、跨套件共用單色圖示（`js/components/quire-logo.js:29-53`）採 `quire-ico-*`。本熱修直接重用 `slides.html` 既有 `qp-ico-*` 多色符號，與桌面 Ribbon 圖示完全統一。
  - 原 `d82147e` 版 `js/qslides-ui.js:1139-1149` 的 `b.textContent = q.label`（`'+文字'`～`'+頁'`）已完全移除，改以 `mkSymbolIcon(q.icon)`＋`<span>` 輸出；同函式其餘兩鈕 `topDrawerBtn`（`L1170`）與 `bottomDrawerBtn`（`L1146-1153`）已於 v12 `2c79df3` 走 `createQuireIconSvg`，全檔零 `▲▼⋯✎` 殘留（符合 `tests/v10_mobile_office_probe.mjs` M10）。
- **修法**：建議於 `js/qslides-ui.js:1180-1190` `mkSymbolIcon` 補 `svg.setAttribute('focusable', 'false')` 以對齊 `js/components/quire-logo.js:98`。

#### 4.2 「刪除選取物件」借用「刪除投影片」圖示之語意歧義 — 【MINOR】
- **結論**：**`js/qslides-ui.js:1198` 執行的是 `element.delete`（刪除選取物件），卻引用 `#qp-ico-del-slide`（投影片矩形框內打紅叉，與 `slides.html:256` `slide.delete` 共用），且緊鄰 `#qp-ico-new-slide`（「新頁」），視覺上易使行動用戶誤以為點擊會刪除整張投影片。**
- **證據（檔案:行）**：
  - `js/qslides-ui.js:1197-1198`：`{ icon: 'qp-ico-new-slide', label: '新頁', ... slide.add }` 緊接 `{ icon: 'qp-ico-del-slide', label: '刪除', aria: '刪除選取物件', ... element.delete }`。
  - `slides.html:73-76`：`qp-ico-del-slide` 繪製 `<rect x="3.5" y="5.5" width="17" height="13">` 投影片外框搭配紅叉，於 `slides.html:256` 專用於「刪除目前投影片」。
- **修法**：於 `slides.html` `<defs>` 新增通用垃圾桶圖示 `<symbol id="qp-ico-delete" viewBox="0 0 24 24" fill="none">` 並於 `js/qslides-ui.js:1198` 改引用之（若本熱修嚴格鎖定不動 `slides.html`，可延至下版一併補繪，但屬實質 UX 瑕疵故記為 MINOR）。

#### 4.3 390px 手機寬度下 `#qp-mobile-bar` 變寬把「工具列」抽屜鈕擠出首屏 — 【MINOR】
- **結論**：**為 6 顆按鈕加上 `16px` SVG＋`3px` 間距後，`#qp-mobile-bar` 內容總寬由改版前 ~347px（390px 首屏一次看全 7 鈕）膨脹至約 ~430px，且容器設為 `overflow-x: auto; scrollbar-width: none;`，導致最右側核心按鈕 `#qp-mobile-drawer-btn`（「工具列」）在 390px 手機首屏被推至視口外且無捲動線索。**
- **證據（檔案:行）**：
  - `css/slides.css:910-957`：`.qp-mobile-bar` 左右 `padding: 0 8px`、`gap: 2px`、`scrollbar-width: none`；6 顆 `.qp-mbar-btn` 各含 `padding: 0 6px`（12px）＋邊框 2px＋SVG 16px＋`gap: 3px`＋兩字 11.5px（~23px）≈ 56px，6 顆合計 ~346px，加 spacer 4px＋「工具列」按鈕 ~64px＋容器內距 16px ≈ **430px > 390px**。
  - 說明：自動化探針 `tests/v10_mobile_office_probe.mjs:152,597` 因 `realClick()` 會先呼叫 `scrollIntoView()`，故探針仍會通過；且頂部 QAT 右側仍有 `#qp-mobile-drawer-top` 可開抽屜，但底部拇指列首屏體驗確實退步。
- **修法**：於 `css/slides.css:958-961` 將 `.qp-mbar-drawer` 設為右側釘選（`position: sticky; right: 0; box-shadow: -8px 0 10px -6px rgba(0, 0, 0, 0.12);`），或微收 `.qp-mbar-btn` 內距（`padding: 0 4px; font-size: 11px;`）使核心控制項於 390px 螢幕保持立即可見。

---

## 二、全站紀律抽檢

### 全站紀律總評 — 【INFO】（4/4 全數通過）

1. **新增行 `data-requirement` 誠實性（PASS）**：
   - 本熱修未改動任何靜態 `.html` 檔（`slides.html` 零變動，`tests/v10_mobile_office_probe.mjs` M11 計數零漂移），亦無新增命令。
   - `js/qslides-ui.js:1193-1198` 全部 6 顆行動列按鈕皆呼叫既有真實命令（`insert.text`、`insert.rect`、`insert.ellipse`、`insert.image`、`slide.add`、`element.delete`），全數列於 `js/qslides-core.js:104-106` `KNOWN_COMMANDS` 且具完整實作，傳入 `'live'` 完全誠實。
2. **新增字串繁中自然度抽查（3 句，PASS）**：
   - 句 1（`js/qslides-ui.js:207`）：`` `投影片 ${idx + 1}：${firstText.slice(0, 48)}` `` — 台灣正體慣用語與全形冒號規範一致，無障礙朗讀自然清晰。
   - 句 2（`js/qslides-ui.js:1193,1197,1198`）：`'文字'`／`'新增文字方塊'`、`'新頁'`／`'新增投影片'`、`'刪除'`／`'刪除選取物件'` — 全數採用台灣 Office 慣詞（無「文本框」「幻燈片」「選中對象」等中式詞彙），原 `'+頁'` 潤飾為 `'新頁'` 配圖示後亦更自然。
   - 句 3（`.github/workflows/deploy-pages.yml:118` 沿用語境與封包 `README.md:11-14`）：`'缺 dist/$f'` 及修復敘述用語自然流暢，零簡體、零機翻腔。
3. **CSP 相容性與 cache-skew 紅線驗證（PASS）**：
   - 逐行查驗 `js/qslides-ui.js:162-225, 1180-1211`：所有新增 DOM 操作 100% 走 `document.createElement`、`document.createElementNS('http://www.w3.org/2000/svg', ...)`、`setAttribute`、`textContent` 與 CSSOM `.style.*`；零 `innerHTML`／`outerHTML`／`insertAdjacentHTML`／`eval`／內聯 `on*` 事件處理器。
   - `js/components/quire-rail.js:22-26` 之動態 `<style>` 使用純靜態常量字串，符合全站 6 頁 CSP `style-src 'self' 'unsafe-inline'`（`index.html:6`、`word.html:6`、`sheet.html:6`、`slides.html:6`、`templates.html:6`、`embed-demo.html:6`）。
   - 4 檔均無新增任何 `import` 敘述，完全遵守 `scripts/cache-skew-check.mjs` 紅線。
4. **與 `d82147e`（v12 已合併態／`origin/main`）4 檔 diff 方向查驗（PASS）**：
   - 逐檔執行 `diff -u` 比對 `d82147e` 與 `~/incoming/v12-hotfix/files/`，確認 4 檔均為嚴格建立於 `d82147e` 之上的精準增量，**零「丟回 main 近期修復」跡象**：
     - `.github/workflows/deploy-pages.yml`：S9-E 誠實閘門、cache-skew 閘門、`browser-gates` job、u6_mac_ime 等全部原樣保留。
     - `css/slides.css`：v12 `2c79df3`（`html,body` 歸零、`@media print` 與 `@media (max-width:768px)` 收束至檔尾）與 v8 `28f8e32`（`.qp-canvas`/`.qp-el`/`.qp-el.editing` 觸控手勢契約）100% 保留。
     - `js/components/quire-rail.js`：v12 `2c79df3` 之 SSR 守衛與 `quire-rail-navigate` 事件 100% 保留。
     - `js/qslides-ui.js`：v12 `d5e3589`（真實剪貼簿狀態機、`view.presentFromStart` 修正、`embedBridge` 修復、`design.openMarket` 嵌入攔截）與 `2c79df3`（`createQuireIconSvg`）100% 保留。
   - **驗證流程備註（非本熱修缺陷）**：`tests/v10_mobile_office_probe.mjs:642-665` 的 M9 CSS 封閉性檢查會將被測站 `/css/slides.css` 與 `git show HEAD:css/slides.css` 比對；若在 `git apply` 後**尚未 commit** 時執行該探針，新增於 `@media` 外的 `.qp-thumb-stage` 會暫時觸發 M9 告警，commit 後即恢復綠燈。

---

## 三、分級統計與總判

### 1. 各分級數量統計

| 分級 | 數量 | 對應條目 |
|---|---:|---|
| **BLOCKER** | **0** | — |
| **MAJOR** | **1** | `#3.1` Slides 縮圖每次切頁／調色／resize 皆全量銷毀重建 N 頁完整 DOM＋原圖同步重解碼（50 頁記憶體峰值與卡頓，抵觸 v12 載入減重 `t_00bdaf2b`）＋`syncThumbScales()` layout thrashing 與重複 `resize` 監聽 |
| **MINOR** | **4** | `#2.1` `deploy-pages.yml` 完整性閘門漏列全站必載的 `js/ui-dialog.js`；`#3.2` detached `miniStage` 致全站縮圖字級系統性偏差（-16.7%／+11.1%）＋行動版 CSS fallback 縮放誤差＋縮圖表格捲軸；`#4.2` 「刪除物件」借用「刪除投影片」圖示 `#qp-ico-del-slide` 語意歧義；`#4.3` 390px 手機下 `#qp-mobile-bar` 把「工具列」抽屜鈕擠出首屏 |
| **INFO** | **5** | `#1.1` `quire-rail.js` `:where()` 權重／斷點／相容性通過；`#2.2` 部署閘門真 `exit 1` 與零注入面通過；`#3.3` 單例 `ResizeObserver` 無洩漏＋只讀路徑通過；`#4.1` 6 組 SVG symbol 100% 存在＋零舊字元雙軌通過；`#二` 全站紀律 4 項全數通過 |
| **合計** | **10** | — |

### 2. 總判：**需修後上線**

**裁決理由**：
1. 本次 hotfix 體量克制（+100 行）、方向乾淨、無任何 BLOCKER 級安全漏洞、執行期崩潰或回歸 main 近期修復的跡象；項目 1（`quire-rail.js` 手機橫排）、項目 2（`templates.html`/`embed-demo.html` 補部署與硬閘門）、項目 4（6 組 SVG symbol 引用）核心目標皆已真實解決。
2. 惟項目 3（Slides 縮圖實景預覽）直接把全量 `renderElementsInto` 塞進每次 `renderAll()` 必跑的 `renderThumbnails()`，在 50 頁含圖／表簡報下會於每次切頁、調色與縮放時整批銷毀重建 N 頁完整 DOM 並重複解碼數百 MB 原圖，構成 **1 項 MAJOR** 且與 v12 載入減重目標（`t_00bdaf2b`）背道而馳；同時附帶 detached `clientWidth === 0` 字級失真（`#3.2`）、完整性閘門漏列 `js/ui-dialog.js`（`#2.1`）與 390px 首屏抽屜鈕被擠出（`#4.3`）等低修復成本缺陷。
3. **上線前必補項目**：
   - **必修（MAJOR `#3.1`）**：於 `js/qslides-ui.js` 分流 `slide:change`（僅切換 `.active`，不重建縮圖）、將 `window.resize` 與縮圖重建解耦並移除重複 `resize` 監聽、批次化 `syncThumbScales()` 讀寫，並對縮圖補上 `IntersectionObserver` 視口懶掛載＋`img.decoding = 'async'`（與大圖降採樣快取或延遲載入）。
   - **建議同批順修（MINOR `#2.1`、`#3.2`、`#4.3`）**：`deploy-pages.yml:112` 補 `js/ui-dialog.js`；`qslides-ui.js:277` 改用 `container.clientWidth || parseFloat(container.style.width) || 800`；`css/slides.css` 調整行動預設 `scale(0.0833)`、補 `.qp-thumb-stage .qp-el-table-wrap { overflow: hidden }` 並將 `.qp-mbar-drawer` 設為 `position: sticky; right: 0`。`#4.2`（新增 `qp-ico-delete` 垃圾桶 symbol）可視是否解凍 `slides.html` 決定同批或下版補齊。
   - 補齊上述修正並跑過 `npm run cache-skew`、`npm run selfcheck:slides` 與 `v10_mobile_office_probe`／`v12_visual_qc_probe` 後即可放行上線。
