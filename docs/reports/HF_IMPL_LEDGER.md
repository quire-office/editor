# Quire Editor v12 Hotfix 落地實作、審查修復與雙態探針總帳

- **分支**：`v12-hotfix-impl`（基線 `origin/main` `d82147e` ＋ 審查報告 `fc61a4d`）
- **對照審查報告**：`docs/reports/AGY_HOTFIX_REVIEW.md`（commit `fc61a4d`；0 BLOCKER / 1 MAJOR / 4 MINOR / 5 INFO）
- **熱修封包來源**：`~/incoming/v12-hotfix/patch/quire-editor-v12-hotfix-mobile-rail-slides-deploy.patch`
- **提交身分**：`ADT109119`（全程零 `push`／零 `git reset`／零 `git checkout` 還原）
- **禁區稽核（`fc61a4d..HEAD`）**：
  - `js/ui-dialog.js`：`git diff fc61a4d..HEAD -- js/ui-dialog.js` 為 0 行（零修改）
  - `scripts/gate_honesty_browser_gates.sh`：僅於 `DEFAULT_PROBES`（第 59 行）新增掛載 `hf_rail_mobile_probe hf_slides_thumb_probe`，其餘行零變動
  - 既有探針（`tests/`）：僅新增 `tests/hf_rail_mobile_probe.mjs` 與 `tests/hf_slides_thumb_probe.mjs`，既有探針斷言與門檻數字零變動

---

## 一、各階段提交總覽

| 階段 | Commit SHA | 對應項目 | 訊息摘要 |
|---|---|---|---|
| 第 0 步 | `b1ef5a6` | v12 hotfix 封包落地 | `feat(hotfix)：手機底部列/縮圖實景/部署清單/SVG 圖示四項落地` |
| 第 1 步 a | `910b979` | 審查報告 `#3.1`（**MAJOR**） | `fix(hotfix)：Slides 縮圖事件分流、視口懶掛載、圖片降採樣快取與批次縮放（修 #3.1 MAJOR）` |
| 第 1 步 b | `53bc8d6` | 審查報告 `#2.1`（MINOR） | `fix(hotfix)：deploy-pages.yml 完整性閘門補列 js/ui-dialog.js 與 components 目錄檢查（修 #2.1）` |
| 第 1 步 c | `62b3872` | 審查報告 `#3.2`（MINOR） | `fix(hotfix)：修正縮圖字級比例、行動初始縮放 0.0833 與表格微縮捲軸（修 #3.2）` |
| 第 1 步 d | `086bc76` | 審查報告 `#4.2`（MINOR）＋`#4.1`/`#1.1` | `fix(hotfix)：新增獨立刪除物件圖示 qp-ico-delete 並補齊 focusable 與註解同步（修 #4.2）` |
| 第 1 步 e | `12fab63` | 審查報告 `#4.3`（MINOR） | `fix(hotfix)：行動快捷列工具列抽屜鈕右側釘選避免 390px 擠出首屏（修 #4.3）` |
| 第 2 步 a | `b2cab93` | 部署清單機械鎖 | `feat(hotfix)：新增部署清單機械鎖 scripts/check-deploy-manifest.mjs 並掛入 npm 與 CI` |
| 第 2 步 b | `7b25646` | 探針實測攔獲之 404 缺陷 | `fix(hotfix)：templates.html 與 embed-demo.html 補齊 quire-mark.svg favicon 消除 404 控制台錯誤` |
| 第 2 步 c | `30bbae1` | 兩支考題探針＋閘門掛載 | `test(hotfix)：新增手機側邊欄與簡報縮圖雙探針並掛載至 DEFAULT_PROBES` |
| 第 3 步 | 本檔提交 | 總帳交付 | `docs(hotfix)：補齊實作修復總帳與雙態探針證據 HF_IMPL_LEDGER.md` |

---

## 二、逐項落地與審查報告修復對照表（修復 → Commit SHA → 檔案:行）

| 編號 | 分級／來源 | 修復摘要 | Commit SHA | 檔案：行號證據 |
|---|---|---|---|---|
| **H0** | 封包四項落地 | 以 `git apply` 乾淨套用 4 檔熱修補丁：`quire-rail.js` 零權重 `:where(quire-rail.m365-rail)` 與 `@media (max-width: 768px)` 橫排規則、`deploy-pages.yml` 補複製 `templates.html`/`embed-demo.html` 與 v12 執行時檔完整性閘門、`qslides-ui.js`/`slides.css` 縮圖實景預覽與行動底部列 SVG 圖示。 | `b1ef5a6` | `js/components/quire-rail.js:20-27`、`.github/workflows/deploy-pages.yml:101-121`、`css/slides.css:161-185,930-961`、`js/qslides-ui.js:260-530,1478-1510` |
| **#3.1** | **MAJOR**（必修） | 根治 50 頁簡報全量重建與原圖同步解碼峰值：(1) `core.subscribe` 分流 `slide:change` 改走 `syncActiveThumb()`＋`renderActiveSlidePane()` 不重建縮圖 DOM；`slides:mutated` 在投影片結構未變時以 `computeSlideSig()` 差異比對＋`rAF` 節流只重繪受影響單頁；`fileNameInput` 與存檔改呼 `syncStatusBar()`。(2) `window.resize` 改以 `rAF` 僅重繪主畫布，移除重複的 `resize` 縮圖監聽（僅在無 `ResizeObserver` 時降級綁定）並將 `thumbResizeObserver` 收斂為模組單例。(3) 新增模組單例 `IntersectionObserver`（`root: thumbsEl, rootMargin: '260px 260px'`）視口懶掛載，50 頁初始實測僅掛載 9/50 張（節省 82% DOM）。(4) 縮圖 `<img>` 補齊 `decoding='async'`、`loading='lazy'`、`fetchPriority='low'`，大於 64 KB 之圖片以 `<canvas>` 降採樣至最大寬度 `320px` 並快取於上限 64 筆的 LRU `Map`。(5) `syncThumbScales()` 讀寫分離批次化＋`rAF` 合併排程，`.qp-thumb-box` 加 `contain: layout style paint` 隔離重排。 | `910b979` | `js/qslides-ui.js:162-458,484-502,606-630,972-1022,1049-1053,1175-1190`、`css/slides.css:161-171` |
| **#2.1** | MINOR | `.github/workflows/deploy-pages.yml` 完整性閘門 `for f in ...` 補列全站 6 頁必載依賴 `js/ui-dialog.js`，並於 `ls -la` 加上 `dist/js/components`。 | `53bc8d6` | `.github/workflows/deploy-pages.yml:114,122` |
| **#3.2** | MINOR | `renderElementsInto()` 字級比例改以 `const refW = container.clientWidth || parseFloat(container.style.width) || 800;` 消除 detached `miniStage` 造成的 -16.7%／+11.1% 字級失真（36pt 標題於 960px stage 實測精確 36px）；行動版 `.qp-thumb-stage` 預設縮放修正為 `scale(0.0833)` 並補 `.qp-thumb-stage .qp-el-table-wrap { overflow: hidden; }` 消除微縮捲軸。 | `62b3872` | `js/qslides-ui.js:522-524`、`css/slides.css:183-185,930-932` |
| **#4.2** | MINOR（併 `#4.1`/`#1.1`） | 於 `slides.html` `<defs>` 新增 24×24 多色 Fluent 垃圾桶 `<symbol id="qp-ico-delete">` 取代誤借用的 `qp-ico-del-slide`，消除「刪除物件」與「刪除投影片」語意歧義；`mkSymbolIcon()` 補 `focusable="false"`；`quire-rail.js:4` JSDoc 註解同步為 `:where(quire-rail.m365-rail)`。 | `086bc76` | `slides.html:77-81`、`js/qslides-ui.js:1478-1498`、`js/components/quire-rail.js:4` |
| **#4.3** | MINOR | `.qp-mbar-drawer` 設為右側釘選（`position: sticky; right: 0; z-index: 1; box-shadow: -8px 0 10px -6px rgba(0, 0, 0, 0.12);`），確保 390px 手機首屏「工具列」抽屜鈕恆可見（實測 `right=382/390`）。 | `12fab63` | `css/slides.css:963-971` |
| **M-LOCK** | 部署清單機械鎖 | 新建 `scripts/check-deploy-manifest.mjs`（純 Node stdlib）：解析 `deploy-pages.yml` 之 `cp` 與 `for f in ...; do` 段落，比對全站 38 支 git 追蹤執行時檔（根目錄 6 HTML＋5 CSS＋24 JS＋`vendor/renderer.js`＋2 執行時圖示；白名單排除 `vendor/SYNC.md`），缺檔或幽靈項立即 `exit 1`；掛入 `package.json`（`check:deploy-manifest`）與 CI `build` job。 | `b2cab93` | `scripts/check-deploy-manifest.mjs:1-287`、`package.json:16`、`.github/workflows/deploy-pages.yml:39-40` |
| **FAVICON** | 探針實測攔獲 | 首次跑 `hf_rail_mobile_probe` 時抓出 `templates.html` 缺 `<link rel="icon">` 觸發 `/favicon.ico` 404 console error；同步為 `templates.html` 與 `embed-demo.html` 補齊 `./icons/quire-mark.svg` favicon，使全站 6 頁零 404、零 console 錯誤。 | `7b25646` | `templates.html:7`、`embed-demo.html:7` |
| **PROBES** | 兩支考題探針 | 新建 `tests/hf_rail_mobile_probe.mjs`（全站 5 頁 390×844 橫排底錨定＋1280×800 側欄不誤傷＋0 錯誤）與 `tests/hf_slides_thumb_probe.mjs`（5 頁真 `.pptx` 縮圖實景＋`<use>` 死引用機械鎖＋10 次重渲染 `ResizeObserver` 洩漏鎖＋50 頁懶掛載鎖＋手機 SVG 與零符號字元鎖），並掛入 `scripts/gate_honesty_browser_gates.sh` `DEFAULT_PROBES`。 | `30bbae1` | `tests/hf_rail_mobile_probe.mjs:1-398`、`tests/hf_slides_thumb_probe.mjs:1-638`、`scripts/gate_honesty_browser_gates.sh:59` |

---

## 三、每支探針與機械鎖雙態（GREEN／BUGGY）rc 實錄

| 考題／閘門 | 臂別 | 執行方式與對照突變 | 實測 `rc` | 實錄證據摘要 |
|---|---|---|---:|---|
| **`tests/hf_rail_mobile_probe.mjs`** | **GREEN（本樹）** | `node tests/hf_rail_mobile_probe.mjs`（自起站 serve 本 worktree，指紋比對 `quire-rail.js`） | **`0`** | **10/10 綠**（0 紅，0 跳過）：5 頁手機 390×844 均 `flex-direction=row`、`position=fixed`、`bottom=844/844`、高 `56px`（`<120px`）、寬 `390px`、橫排 `spread=299px`、0 錯誤；5 頁桌面 1280×800 均 `flex-direction=column`、`left=0`、寬 `60px`、高 `800px`、0 錯誤。 |
| **`tests/hf_rail_mobile_probe.mjs`** | **BUGGY Arm 1** | `git archive HEAD` 至 `/tmp/hf-buggy-rail`，將 `js/components/quire-rail.js` 還原為 `d82147e` 加權選擇器 `quire-rail.m365-rail`（移除 `:where()` 與 `@media`），以 `HF_RAIL_ROOT=/tmp/hf-buggy-rail` 執行 | **`1`** | **3/10 紅（必紅通過）**：精準重現線上事故——`index.html`/`templates.html` 因 `.m365-scroll-page` 僥倖綠，但 `word.html`、`sheet.html`、`slides.html` 手機態全部翻紅：`flex-direction=column（預期 row，疑似直排損毀）｜子項非橫向排列（topSpread=164px, horizSpread=0px）`。 |
| **`tests/hf_slides_thumb_probe.mjs`** | **GREEN（本樹）** | `node tests/hf_slides_thumb_probe.mjs`（真 OOXML 匯出 5 頁 `.pptx` 含 text/rect/ellipse/image 餵 `QSlidesShell.openFile`） | **`0`** | **8/8 綠**（0 紅，0 跳過）：T1 桌面 5 頁縮圖實景（`3/3/3/4/3` 節點、齊備 4 類物件、字級 `36px`、切頁零重建）；T2 桌面 46 筆 `<use>` 100% 存在；T3 連續 10 次全量重渲染 `ResizeObserver` 維持 `1 → 1（delta=0）`；T3b 50 頁懶掛載 `9/50`（省 82% DOM）；T4 手機 5 頁縮圖實景；T5 手機 7 鈕 100% SVG（6 顆 `#qp-ico-*`）、零 `▲▼⋯✎`、抽屜鈕 `right=382/390`；T6 手機 46 筆 `<use>` 100% 存在；T7 雙態 0 錯誤。 |
| **`tests/hf_slides_thumb_probe.mjs`** | **BUGGY Arm 2a（縮圖舊空殼）** | `git archive HEAD` 至 `/tmp/hf-buggy-slides-shell`，將 `js/qslides-ui.js` 的 `renderThumbnails()` 退回 `d82147e` 純文字空殼渲染，以 `HF_SLIDES_ROOT` 執行 | **`1`** | **4/8 紅（必紅通過）**：T1、T3、T3b、T4 翻紅——全部 5 頁回報「缺少 `.qp-thumb-stage`（舊空殼？）、缺標題文本、未套用縮放 transform、未涵蓋 text/rect/ellipse/image」。 |
| **`tests/hf_slides_thumb_probe.mjs`** | **BUGGY Arm 2b（Symbol 死引用）** | `git archive HEAD` 至 `/tmp/hf-buggy-slides-deadsym`，將 `js/qslides-ui.js` 的 `qp-ico-delete` 替換為不存在的 `qp-ico-nonexistent-dead-ref`，以 `HF_SLIDES_ROOT` 執行 | **`1`** | **2/8 紅（必紅通過）**：T2（桌面）與 T6（手機）`<use>` 機械鎖精準攔截：`發現 1 筆死引用：[{"raw":"#qp-ico-nonexistent-dead-ref","reason":"document 找不到對應節點"}]`。 |
| **`scripts/check-deploy-manifest.mjs`** | **GREEN（本樹）** | `npm run check:deploy-manifest` | **`0`** | **PASS**：38 支執行時檔、7 條 `cp` 指令（涵蓋 40 檔）、41 筆完整性閘門清單（含 3 筆建置／下載產物），100% 吻合、零缺漏、零幽靈項。 |
| **`scripts/check-deploy-manifest.mjs`** | **BUGGY Arm 3（註解掉 cp 檔名）** | 臨時於 `.github/workflows/deploy-pages.yml` 註解掉 `# cp vendor/renderer.js dist/vendor/renderer.js` 後執行（自證完即編輯還原並重驗 rc=0） | **`1`** | **FAIL（必紅通過）**：立即抓出 `cp 複製段落漏列以下 1 支執行時檔案：vendor/renderer.js` 及 `完整性閘門清單含 1 筆未被 cp 複製之幽靈項目：vendor/renderer.js`。另對 `d82147e` 舊 workflow 交叉測試亦為 `rc=1`（抓出 `cp` 缺 2 檔、閘門缺 14 檔）。 |

---

## 四、第 3 步全綠自證實錄

1. **語法與殼層檢查**：
   - `find js -name '*.js' -print0 | xargs -0 -n1 node --check` + `node --check scripts/check-deploy-manifest.mjs tests/hf_rail_mobile_probe.mjs tests/hf_slides_thumb_probe.mjs`：`rc=0`（全數通過）
   - `bash -n scripts/gate_honesty_browser_gates.sh`：`rc=0`
   - `.github/workflows/deploy-pages.yml` 全部 7 段內嵌 `run: |` 腳本 `bash -n`：`rc=0`
2. **靜態與覆蓋閘門**：
   - `npm run cache-skew`：`rc=0`（零靜態具名跨檔匯入）
   - `npm run check:deploy-manifest`：`rc=0`（38/38 執行時檔全覆蓋）
   - `npm run gate:coverage`：`rc=0`（閘門總數 57｜CI 可達 54｜白名單豁免 3，無缺口、無殭屍項）
   - `QUIRE_GATE_STRICT=1 npm run selfcheck:slides`（搭配 `tests/gate_honesty_pptx_corpus.mjs` 真 OOXML 語料）：`rc=0`（PASS，0 紅，0 跳過）
3. **瀏覽器閘門批次實測（`QUIRE_GATE_STRICT=1` 經 `scripts/gate_honesty_browser_gates.sh` 自起站執行）**：
   - `hf_rail_mobile_probe`：`rc=0`
   - `hf_slides_thumb_probe`：`rc=0`
   - `v10_mobile_office_probe`：`rc=0`（含 M7/M8/M9/M10/M11 全綠）
   - `v12_visual_qc_probe`：`rc=0`（雙態零橫向溢出）
   - `qslides_drag_dblclick_probe`：`rc=0`
   - `qslides_zorder_probe`：`rc=0`
   - 批次結論：`瀏覽器閘門批次：PASS（6 支必跑全綠，0 紅，0 跳過）`
4. **繁體中文潔淨度（`opencc -c s2t`）**：
   - 針對 `fc61a4d..HEAD` 全量新增行（含本總帳檔）逐字比對，排除白名單（`稽核/台/了/干/吃/于/才/回/藉/游/岩/晒/峰`），簡體字命中數為 **0**。
