# Quire Editor v12 落地實作與嚴格審查修復總帳

- **分支**：`v12-agy-impl`（基線 `main` `28f8e32` ＋ 審查報告 `ae08fc1`）
- **對照審查報告**：`docs/reports/AGY_V12_REVIEW.md`（commit `ae08fc1`）
- **封包來源**：`~/incoming/v12-templates/files/`（全部 27 檔增量落地，未執行 `git apply`）
- **提交身分**：`ADT109119`（全程零 `push`／零 `reset`／零 `checkout` 還原）
- **禁區稽核**：
  - `js/ui-dialog.js`：`git diff 28f8e32 -- js/ui-dialog.js` 為空（零修改，僅以命名空間匯入整合）
  - `scripts/gate_honesty_browser_gates.sh`：`git diff 28f8e32 -- scripts/gate_honesty_browser_gates.sh` 為空（零修改）
  - `tests/`：`git diff 28f8e32 -- tests/` 為空（既有探針斷言與門檻數字零變動）

---

## 里程碑提交總覽

| 里程碑 | Commit SHA | 範圍 | 訊息摘要 |
|---|---|---|---|
| 里程碑 1 | `35ec6aa` | #0 封包落地 | `feat(v12)：封包落地——files/ 全量入庫＋對 main 增量融合` |
| 里程碑 2 | `d5e3589` | #2a/#2b/#2c/#4a/#4b BLOCKER | `fix(v12)：修復全數 BLOCKER（#2a/#2b/#2c 假-live＋#4a postMessage 安全＋#4b 三套件橋接）` |
| 里程碑 3 | `2c79df3` | #3/#5/#7/#8/#9 MAJOR | `fix(v12)：修復全數 MAJOR（#3 一鍵清空/#5 ui-dialog/#7 元件品質/#8 模板安全/#9 SVG 與 slides.css）` |
| 里程碑 4 | `3021543` | #6 MINOR CSP | `fix(v12)：補齊 CSP（#6 templates/embed-demo 補 object-src 與 base-uri、sheet.html 補標準 CSP）` |
| 里程碑 5 | 本檔提交 | 實作總帳交付 | `docs(v12)：補齊實作稽核總帳 V12_IMPL_LEDGER.md` |

---

## 審查報告逐項修復稽核表（#0／#2／#3／#4／#5／#7／#8／#9／#6）

| 編號 | 原判定 | 修復方式 | Commit SHA | 檔案：行號證據 |
|---|---|---|---|---|
| **#0** | BLOCKER | 放棄失效的 14 檔 patch，將 `~/incoming/v12-templates/files/` 全量 27 檔逐檔落地：13 個新增檔直接入庫；8 個自 `a6a85df` 未異動既有檔完整更新；6 個與 `main` 分歧檔（`css/sheet.css`、`css/style.css`、`css/slides.css`、`js/qsheet-ui.js`、`js/qslides-ui.js`、`js/qword-ui.js`）以 `main` 為底手工增量融合，完整保留 U5 游標墨跡尺／em 下限、U6 IME、V8 手機觸控（`pan-y pinch-zoom`、Slides 手勢契約、浮動列捲動重排）與 V10 行動版 `V10_BUGGY` 與 SVG 修正。六頁 HTML 啟動 37 筆 URL 零 404。 | `35ec6aa` | 27 檔全入庫（`git show --stat 35ec6aa`）；保留 main 既有修復：`css/style.css:1649-1657`、`css/slides.css:416-432`、`js/qword-ui.js:116-127,1203-1210,1658-1725` |
| **#2a** | BLOCKER | `js/qslides-ui.js` 的 `view.presentFromStart` 移除不存在的 `core.selectSlide(0)`／`openPresentMode()`，改呼叫真實 API `core.goToSlide(0); openSlideshow();`。實機瀏覽器點擊確認從第 2 張跳回第 0 張並開啟放映覆層。 | `d5e3589` | `js/qslides-ui.js:645-647`（對應 `js/qslides-core.js:201` `goToSlide` 與 `js/qslides-ui.js:334` `openSlideshow`） |
| **#2b** | BLOCKER | `js/qsheet-ui.js` 的 `design.themeColor` 移除不存在的 `core.getActiveSheet()` 與 `core._emit`，改用 `core.activeSheet` getter、`core.canEdit()` readOnly 權威鎖、色碼白名單驗證、`core._pushUndo()` 進 `undoStack`、`sheet.cells.set(...)` 更新資料模型層（不碰 DOM `cell.style`）、`core.notify('style')` 通知重繪，並於 `js/qsheet-core.js` 將 `design.themeColor` 列入 `MUTATING_CMDS` 及 `onCommand` 分支。 | `d5e3589` | `js/qsheet-ui.js:1022-1065`、`js/qsheet-core.js:1184-1195,1227-1228` |
| **#2c** | BLOCKER／MAJOR | 根除 Slides 剪貼簿假-live：於 `js/qslides-core.js` 實作真實元件級剪貼簿狀態機 `copyElement()`／`cutElement()`／`pasteElement(anchor)`／`hasClipboard()`（含唯讀守門、選取點／畫布點擊點／置中落地、進 undoStack），並將 `element.copy`、`element.cut`、`element.paste`、`design.openMarket` 納入 `KNOWN_COMMANDS`；`slides.html` 三鈕改綁真實指令（同步支援 `Ctrl+C`/`X`/`V`）。`word.html` 的 `design:open-market` 納入 `js/qword-core.js` `onCommand` 並改由 `js/qword-ui.js` `core.subscribe` 單次處理，移除重複直接監聽（零重複派發、零未登錄日誌）。 | `d5e3589` | `js/qslides-core.js:102-113,348-415`、`slides.html:215-232`、`js/qslides-ui.js:597-620,636-641,704-716,832-841`、`js/qword-core.js:956-960`、`js/qword-ui.js:360-368` |
| **#3** | MAJOR | `js/recent-store.js`：`clearAllData()` 維持單一交易清空四大 store（`meta`/`blobs`/`templates`/`drafts`），並將 `localStorage` 清理結果分開回傳 `{ idbCleared, localStorageCleared, localStorageRemovedCount, localStorageError }`；補齊 `DRAFT_STORE` 升級 `else` 索引冪等檢查與 `getStorageSummary()` 暫存 `pend:*` 位元組統計；加入 `BroadcastChannel('quire-storage')` 跨分頁同步。`js/components/quire-storage-bar.js` 移除誤導性 `store.clearAll` 回退，呼叫端包 `try/catch`，失敗時顯示錯誤並派發 `quire-storage-clear-failed`（絕不假稱已清空）；成功後重繪用量條並派發含分開狀態的 `quire-storage-cleared`。`js/home.js` 單筆移除與清空後同步刷新最近清單與 storage bar；`js/templates-ui.js` 同步重繪模板網格並分開提示 IndexedDB／localStorage 結果。 | `2c79df3` | `js/recent-store.js:102-112,490-499,644-732`、`js/components/quire-storage-bar.js:472-535`、`js/home.js:329-336,374-388`、`js/templates-ui.js:324-342` |
| **#4a** | BLOCKER | 徹底移除 `js/components/quire-embed-bridge.js` 與 `js/components/quire-embed.js` 全部 `'*'` 萬用字元 fallback，新增 `parseStrictHttpOrigin()` 與 `parseAllowedOrigins()`（僅接受明確 `http:`／`https:` origin，解析失敗即拒絕送出並回報安全錯誤 `quire-embed-security-error`）。Guest 端收端驗證 `ev.source === window.parent` 且 `ev.origin` 命中 `allowedOrigins` 白名單（預設僅同源），每個請求獨立鎖定 `replyOrigin = reqOrigin` 回覆；Host 端 `_buildSrc()` 僅允許 `http:`/`https:` `base-url`，`_handleMessage()` 嚴格驗證 `ev.origin === expectedOrigin` 並受 `allowed-origins`／`allowedOrigins` 約束，非白名單訊息直接丟棄。內建並於 `embed-demo.html` 示範 `<iframe sandbox="allow-scripts allow-same-origin allow-downloads allow-forms">`；`?embed=1` 模式隱藏側邊欄並攔截跳離編輯器的「模板市場」導覽。 | `d5e3589` | `js/components/quire-embed-bridge.js:34-68,160-229,302-329`、`js/components/quire-embed.js:33,164-213,236-315,341-379`、`embed-demo.html:42-47`、`js/embed-demo.js:20-22`、`css/m365-shell.css:322-324` |
| **#4b** | BLOCKER | 修復三套件 Guest Bridge 與模板快照全部 API 錯誤：Slides 補齊 `await slidesPptxMod.importPptxBytes(...)`、`exportPptxBytes(core)`、`core.subscribe(...)`（同時修正 `applySlidesTemplate` 傳 `core`）；Sheets 改呼真實 `openFileBytes(...)`、`exportXlsxBytes(core)`、`sheetCount: core.sheets.length`、`core.subscribe(...)`（同時修正 `applySheetsTemplate` 傳 `core`）；Docs 改讀 `ui.adapter?.fileName` 與 `Boolean(ui.adapter?.isDirty)`，並以 `ui.core?.subscribe(...)` 取代不存在的 `ui.core?.on?.(...)`。 | `d5e3589` | `js/qslides-ui.js:1203,1229,1239,1254-1262`、`js/qsheet-ui.js:2151,2177,2183-2209`、`js/qword-ui.js:4753-4773` |
| **#5** | MAJOR | `js/components/quire-storage-bar.js` 完全移除原生 `window.confirm`，以命名空間匯入整合 `js/ui-dialog.js`（未改動 `ui-dialog.js`）的 `confirmAction({ ..., danger: true, focusReturn: () => this._clearBtn })`，確保危險確認框預設焦點落於「取消」安全鈕（實機瀏覽器驗證 `activeElement === '取消'`、原生對話框計數為 0）；cache-skew 缺件時改用兩段式按鈕內聯確認，絕不退回原生框。 | `2c79df3` | `js/components/quire-storage-bar.js:25,440-470`（`js/ui-dialog.js` 零變更） |
| **#7** | MAJOR | `<quire-storage-bar>` 與 `<quire-logo>` 改採 Shadow DOM（`mode: 'open'`，`storage-bar` 啟用 `delegatesFocus: true`）＋共用 `CSSStyleSheet`（`adoptedStyleSheets` ＋ `<style>` 降級），以 `:host` 隔離防止頁面 `*` 樣式穿透並支援外部獨立引入，並移除全部重複硬編 DOM `id`（改採 `.qsb-*` class、`data-qsb-role` 與實例參考）。`<quire-template-gallery>` 補上 `attributeChangedCallback` 切換 host class、`refresh()` 遞增序號 `_refreshSeq` 防併發競態、`disconnectedCallback` 清理 `BroadcastChannel`/`visibilitychange` 與單次範圍化基礎樣式；`<quire-rail>` 補範圍化基礎樣式（並修正 `slides.html:161` fallback 連結移除 `aria-hidden` 假錨點）；`<quire-embed>` 重載 `src` 時清理並 reject 舊 `_pending`/`_readyWaiters`；`createQuireLogoSvg` 與 `js/components/index.js` 補齊 `typeof document`/`customElements` 守衛，Node SSR 匯入零報錯且重複呼叫 `registerAllQuireComponents()` 完全冪等。 | `2c79df3`（併含 `d5e3589` `<quire-embed>` `_rejectAllPending`） | `js/components/quire-storage-bar.js:35-256,288-415`、`js/components/quire-logo.js:109-215`、`js/components/quire-template-gallery.js:29-145`、`js/components/quire-rail.js:14-60,127-131`、`js/components/quire-embed.js:151-162,371-377`、`js/components/index.js:12-36`、`slides.html:161` |
| **#8** | MAJOR | 於 `js/template-registry.js` 建立統一驗證正規化器 `normalizeTemplateSchema()`、`serializeTemplateForExport()`、`isBuiltInTemplateId()` 與 CSS 色碼白名單 `sanitizeCssColor()`（僅允許 `#RGB`/`#RGBA`/`#RRGGBB`/`#RRGGBBAA` 與合法 `rgb()`/`rgba()`，封鎖 `url()`、`expression()`、`var()`、分號等注入語法），並將預覽繪製全面改用 `.style.backgroundColor` 與純 `.textContent`（零 `innerHTML`），補上 Docs `paragraphs` 預覽降級。匯入（`templates-ui.js`）、匯出（`serializeTemplateForExport`）與 IndexedDB 寫入（`recent-store.js:saveTemplate`）全面走同一驗證器；強制拒絕匯入覆蓋內建模板保留 ID，且 `getActiveDesignTemplates`／`resolveTemplateById`／`getMergedTemplates` 同步保護內建模板不受 IndexedDB 劫持；加上 2 MB 大小與結構上限。順手修正台灣用語（「覆盤」→「回顧」、「校驗」→「驗證」）。 | `2c79df3` | `js/template-registry.js:500-514,544-895`、`js/templates-ui.js:54-101,290-322`、`js/recent-store.js:501-533` |
| **#9** | MAJOR | 7 處 `⋯/▲/▼` 符號鈕（已於融合時保留 main SVG 並統一升級）＋3 處 `A✎` 符號鈕（`qword-ui.js`、`qsheet-ui.js`、`qslides-ui.js`）＋`qword-ui.js` 放大鏡 `innerHTML`：全面改由 `js/components/quire-logo.js` 提供的共用 `<symbol>` SVG Sprite（`quire-ico-chevron-up/down`、`quire-ico-more`、`quire-ico-format-edit`、`quire-ico-search`）以純 `createElementNS`＋`<use>` 渲染，行動段零 `innerHTML`、零符號字元；`slides.html:196` 原 `▶ 開始放映` 改用同檔 `<symbol id="qp-ico-play">`＋`<use>`。`css/slides.css` 完整重整：合併三處重複 `.qp-qat`、全部桌面規則與 V8 觸控契約前置、合併重複 `@media print`、將全檔多段 `@media (max-width: 768px)` 收束為檔尾唯一一段，確保行動規則永遠覆蓋桌面。 | `2c79df3` | `js/components/quire-logo.js:29-107`、`js/qword-ui.js:3554-3651`、`js/qsheet-ui.js:1948-2038`、`js/qslides-ui.js:1059-1131`、`slides.html:154-156,196`、`css/slides.css:20-35,416-711,713-752,754-945` |
| **#6** | MINOR | `templates.html:6` 與 `embed-demo.html:6` CSP 補齊 `object-src 'none'; base-uri 'self';`；`sheet.html:6` 補齊與 `word.html:6` 一致之完整 CSP `<meta>` 標籤。全站 6 頁 HTML 100% 具備 `script-src 'self'`、`object-src 'none'`、`base-uri 'self'`。 | `3021543` | `templates.html:6`、`embed-demo.html:6`、`sheet.html:6` |

---

## 驗證實錄摘要

1. **語法與閘門腳本**：
   - `find js -name '*.js' -print0 | xargs -0 -n1 node --check`：全數通過（0 錯）
   - `bash -n scripts/gate_honesty_browser_gates.sh`：通過（exit 0）
   - `npm run cache-skew`：通過（零靜態具名跨檔匯入）
2. **既有自檢與手機探針**：
   - `node tests/v10_mobile_office_probe.mjs`：里程碑 1／2／3／4 各階段後皆 **21/21 綠**
   - `npm run selfcheck`（U1／U2／U3／U4／U4b／U4d／U4e）：全數 **PASS**
   - `npm run selfcheck:slides`：全數 **PASS**（含 61 顆按鈕誠實標記、`m365-*` 外殼、PPTX 往返與 S9 鎖）
   - `npm run selfcheck:formula`／`npm run selfcheck:dialog`：全數 **PASS**
   - 註：`npm run selfcheck:sheet` 之 S9-D 在修復 #2b 後已消除 `L2 design.themeColor/design.openMarket 無人接手` 紅燈；該探針內硬編碼舊總數 63 顆（v12 設計頁籤新增 6 顆後為 69 顆），依鐵律未改動 `tests/` 既有探針門檻數字，留待後續 v12 探針卡更新。
3. **無頭單元與真瀏覽器端對端實測**：
   - 6 頁 HTML＋所有 JS 相對匯入共 37 筆 URL 零 404。
   - Node SSR 無 `window`/`document` 匯入 `js/components/index.js` 零報錯，重複 `registerAllQuireComponents()` 冪等通過。
   - 真實 Headless Chromium 端對端實測：Slides `#2a/#2c/#9`（從首張放映＋真實剪貼簿＋SVG 播放鈕）、Sheets `#2b`（色彩主題進模型＋undo＋readOnly 鎖）、Templates `#3/#5/#7`（Shadow DOM＋無重複 ID＋`ui-dialog` 危險確認框焦點預設「取消」＋零 `window.confirm`＋一鍵清空同步重設統計與分開回報 `localStorage`）、Embed `#4a/#4b`（三套件 `getState`/`exportFile`/`loadFile` 往返＋`sandbox` 屬性＋偽造跨來源 `UNTRUSTED_IFRAME_ORIGIN` 與 `javascript:` `INVALID_BASE_URL` 攔截）全數綠燈且零 console 例外。
4. **繁體中文品質（`opencc -c s2t`）**：
   - 針對 `ae08fc1..HEAD` 全量新增行掃描，排除白名單（`稽核/台/了/干/吃/于/才/回/藉/游/岩/晒/峰`）與詞表／變體誤報後，簡體字命中數為 **0**。
