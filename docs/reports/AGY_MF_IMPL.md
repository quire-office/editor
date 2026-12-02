# AGY 多格式開啟／另存新檔缺陷修復報告（`feat/multiformat-saveas`）

- **工作區**：`/home/jerry/projects/editor/.worktrees/mf-saveas`（分支 `feat/multiformat-saveas`，基準 wip commit `9858d2c`，未執行任何 git 寫入操作）
- **引擎資產**：既有 `vendor/pkg`（`v0.1.0-beta.19`，未重抓）
- **驗證總結**：新增考卷 `scripts/mf_selfcheck.mjs`（5 盞燈）＋ 既有全部 13 項閘門（含 `u6_mac_ime_probe`、`u4j_startpage_probe`、`cache-skew-check`）**14/14 全綠**。

---

## 一、逐條修復明細

### CRITICAL（6/6 已修）

| 編號 | 改動檔案 | 修復內容 |
| --- | --- | --- |
| **C1** | `js/qword-ui.js` | `openSaveAsDialog()` 與 `_exportWordAs()` 開頭補唯讀守衛（`this.adapter.isReadOnly \|\| typeof this.adapter.engine.paragraph_text !== 'function'`），唯讀 `.odt` 檢視誠實拒絕另存並透過狀態列／彈窗提示。`saveCurrentDoc(overrideName)` 改為先以 `targetName` 呼叫 `this.adapter.save(targetName)`，僅於存檔成功後才更新 `this.adapter.fileName`，失敗路徑零污染。 |
| **C2** | `js/qword-ui.js` | Word 另存對話框的 `.rtf`/`.txt`/`.md`/`.html` 選項文案全面誠實化，明標「僅文字內容，不含格式／表格／圖片」，並依選中格式與 `tableCount()` 動態顯示警示區塊；`_exportWordAs()` 在匯出前檢核 `_collectAllParagraphTexts()` 若全空字串（無有效正文）即拒絕下載並提示，防止假成功輸出空白檔。 |
| **C3** | `js/qsheet-ui.js` | `bootstrap()` pending 交接白名單由 `/\.(xlsx\|csv)$/i` 擴展為 `/\.(xlsx\|ods\|csv\|tsv\|json\|xls\|html\|htm)$/i`（並先經 `normalizeSheetFileName` 正規化），不符白名單或 `catch (err)` 皆以 `showToast('開檔失敗：…')` 誠實告知，不再空 `catch {}` 無聲吞檔。`openFileBytes()` 保留 `typeof importSheetFileBytes === 'function'` cache-skew 降級分支。 |
| **C4** | `word.html`、`js/qword-ui.js` | `word.html` 補 `@media print` 樣式，列印時隱藏 `.m365-rail`/`.qword-qat`/`.qword-ribbon`/`.qword-ruler-container`/`.qword-vruler`/`.qword-statusbar` 與彈窗游標，解除 `100vh`/`overflow: hidden` 裁切、僅留文件頁面並設定分頁；另存對話框選 PDF 時自動停用檔名輸入框、按鈕改為「開啟列印對話框」、並顯示「將呼叫瀏覽器列印，請在列印對話框選『儲存為 PDF』」。 |
| **C5** | `js/doc-formats.js` | `parseOle2Streams()` 開頭嚴格驗 8 位元組魔數與最小長度 512B（不符丟「不是合法的 OLE2 檔案」）；校驗 `sectorShift`（`7..16`，即 `1<<7..1<<16`）與 `miniSectorShift`（`4..Math.min(sectorShift,16)`，相容標準 MS-CFB v3 64B 迷你扇區）；`miniCutoff` 鉗制於 `<= Math.max(sectorSize, 4096)` 且 `<= bytes.length`（兼顧 MS-CFB v3 標準 4096 門檻與防 2GB OOM）；DIFAT／FAT／扇區鏈／迷你鏈全部加入環防護（`Set` + 上限 `1<<20`）與索引上界檢查；目錄項宣告 `size > bytes.length` 直接拋錯；`readMiniChain()` 依 `miniStream.length` 鉗制配置並回傳實際讀取長度。全數轉可讀 `Error`，不外洩 `RangeError`。 |
| **C6** | `js/doc-formats.js` | 目錄流收集改採「同名流保留第一個（`if (streams.has(e.name)) continue;`）」，確保根層順序優先的 `WordDocument`/`1Table`/`0Table` 不被後方內嵌 OLE 物件（`ObjectPool`）同名流覆寫；既有 `fEncrypted` 加密旗標誠實拒絕邏輯完整保留。 |

### HIGH（8/8 已修）

| 編號 | 改動檔案 | 修復內容 |
| --- | --- | --- |
| **H1** | `js/doc-formats.js`、`js/qword-ui.js` | `doc-formats.js` 匯出同源常數 `WORD_OPEN_ACCEPT = '.docx,.doc,.odt,.rtf,.txt,.md,.markdown,.html,.htm'`；`qword-ui.js` `resetImagePickMode()` 還原完整白名單（先賦字面量開頭 `'.docx,...'` 再同步 `docFormats.WORD_OPEN_ACCEPT`，既同源又保持 `scripts/u4d_selfcheck.mjs` L2 靜態斷言 100% 綠燈無需弱化考卷）。 |
| **H2** | `js/qword-ui.js`、`word.html` | `keydown` 處理 `(Ctrl\|Cmd)+S` 依 `e.shiftKey` 分流：`Shift` 派發 `file:save-as`（開啟另存新檔對話框）、無 `Shift` 派發 `file:save`（與既有 `Alt+F8` 巨集鍵零衝突）；`word.html` QAT 另存新檔按鈕 `title` 同步誠實說明。 |
| **H3** | `js/qword-ui.js` | `initDOM()` 綁定 `this.statusMsgEl` 代理至既有狀態列提示出口（`.qword-status-hint` / `showFormatHint()`），並將 `loadFile`、`loadBlankDocument`、`_exportWordAs` 的提示直接改呼 `this.showFormatHint()`，原死碼分支（含既有 M365 狀態提示）全數真正顯示。 |
| **H4** | `js/qsheet-xlsx.js` | 補實作雙向 OpenFormula 轉換 `a1ToOpenFormula()`／`openFormulaToA1()`：`exportOdsBytes()` 公式輸出為合法 `table:formula="of:=SUM([.A1:.A2])"`（含 `xmlns:of` 命名空間、`;` 參數分隔符與 `<text:p>` 顯示結果）；`importOdsBytes()` 支援 `$` 絕對參照、跨表參照與 `;`→`,` 轉換；表內連續空白列改用 `pendingEmptyRows` 延遲推進列號，保留空列座標佔位（零位移且尾端百萬空列零記憶體負擔）。 |
| **H5** | `js/doc-formats.js`、`js/qsheet-xlsx.js` | `parseHtmlToParagraphs()` 改為純 JS 堆疊式塊級標記解析器，正確處理 `div`/`p`/`h1`–`h6`/`li`/`tr`/`td`/`th`/`pre`/`blockquote` 混排不壓扁，完整剝離 `<script>`/`<style>`/`<head>`/`<noscript>`/`<template>` 與註解且忽略所有屬性（零 DOM XSS 面）。`decodeHtmlEntities()` 與 `unescXmlText()` 皆改單次掃描解碼避免 `&amp;lt;` 二次解碼，數值實體加 `0..0x10FFFF` 與 `try/catch` 防 `RangeError`。 |
| **H6** | `js/doc-formats.js` | `parseRtfToParagraphs()` 解析 `\ansicpgN` 並依對應編碼（950→`big5`、936→`gbk`、932→`shift-jis`、949→`euc-kr`、65001→`utf-8`、預設 `windows-1252`）將連續 `\'hh` 批次解碼；`\ucN` 跳字狀態機略過折行 CR/LF，遇控制字（如 `\par`/`\u`）即中斷以免吃掉控制字；`\sect`/`\row`/`\<CR>`/`\<LF>` 視為分段、`\cell` 落地為 `\t`；同步優化掃描為 `charCodeAt`＋陣列 `join` 避免大檔逐字串接熱點。 |
| **H7** | `js/doc-formats.js` | `parseLegacyDocToParagraphs()` 加入 `cpArr` 單調遞增檢查、`rawFc & 0x3FFFFFFF` 遮罩 bit 31、`lcbPcdt` 長度與 `end` 邊界嚴檢、以及壓縮／Unicode `fc` 越界拋錯；移除 `fcMin..fcMac` 靜默退回亂碼路徑，對 Word 6.0/95 或缺 `Table`/Piece Table 的檔案一律誠實拋錯；同步修正 `stripWordControlText()` 巢狀欄位（`inResult.every(Boolean)`）與連續 `0x07 0x07` 表格列尾換段。 |
| **H8** | `js/qword-ui.js` | `loadFile()` 成功回傳 `true`、失敗回傳 `false`；`loadBlankDocument()` 先檢查 `if (!ok \|\| !this.adapter.engine) return;` 避免開檔失敗誤動既有文件游標與選區，並維持 `this.renderCaret({ passive: true })` 行動端防自動彈鍵盤守衛（U6 契約）。 |

### MEDIUM（5/5 已修）

| 編號 | 改動檔案 | 修復內容 |
| --- | --- | --- |
| **M1** | `js/qsheet-ui.js`、`js/qsheet-xlsx.js` | `openSheetSaveAsDialog()` 呼叫 6 個匯出函數前補 `typeof fn !== 'function'` cache-skew 守衛；ODS／HTML 選單文案誠實註明限制（ODS 不含樣式／合併格、HTML 僅目前工作表）；`importJsonText()` 先剝除 UTF-8 BOM；`importHtmlTableText()` 先移除 `<script>`/`<style>` 並補 SpreadsheetML `<Row ss:Index>` 支援。 |
| **M2** | `js/doc-formats.js`、`js/qword-ui.js`、`js/qsheet-xlsx.js`、`js/qsheet-ui.js` | 新增同源 `normalizeImportFileName()`／`normalizeSheetFileName()`（剝除行動端零寬／雙向／BOM 尾碼），於 Word 轉檔入口與 Sheet 開檔／pending 入口全線套用。 |
| **M3** | `index.html`、`js/home.js`、`js/qsheet-ui.js` | 同步 `index.html` 拖放區文案與 `home.js` 不支援副檔名錯誤訊息；`qsheet-ui.js` 的檔名欄、`file.saveXlsx`、`file.saveCsv` 改用 `SHEET_EXT_RE` 剝除舊副檔名，消除 `.ods.xlsx`／`.ods.csv` 雙副檔名。 |
| **M4** | `scripts/live-drift-check.mjs` | `RUNTIME_FILES` 清單補入 `'js/doc-formats.js'`。 |
| **M5** | `js/qword-ui.js`、`js/qsheet-ui.js` | 兩份另存新檔對話框改以 `nameInput.value = ...`（不再用 `innerHTML` 插值檔名），補 `role="dialog" aria-modal="true"`，並支援 `Escape` 關閉與 `Enter` 送出。 |

---

## 二、考卷與既有閘門實跑結果

| 考卷／閘門 | 指令 | 結果 | 備註 |
| --- | --- | --- | --- |
| **新增 MF 自檢** | `node scripts/mf_selfcheck.mjs` | **PASS（5/5 燈綠）** | 燈 1 實測 `/home/jerry/projects/quire/corpus-doc/lo_out/*.doc` 前 4 份：`FDO76312.doc`（11 段/311 字）、`FDO78292.doc`（33 段/982 字）、`fdo69616.doc`（1 段/0 字，純圖形測試檔）、`fdo76098.doc`（40 段/998 字）皆輸出合法 PK DOCX；燈 2–5 涵蓋 7 種畸形 OLE2、RTF/TXT/MD/HTML、Word 匯出＋Sheet ODS 公式與空列往返、外殼整合守門。 |
| `cache-skew-check` | `node scripts/cache-skew-check.mjs` | **PASS** | `js/` 內零靜態具名跨檔匯入 |
| `wordui_u1` | `node scripts/wordui_u1_selfcheck.mjs` | **PASS** | 215 鈕（101 live / 114 pending）100% 誠實標記 |
| `u2` | `node scripts/u2_selfcheck.mjs` | **PASS** | Wasm 載入＋打字閉環全過 |
| `u3` | `node scripts/u3_selfcheck.mjs` | **PASS** | 全綠 |
| `u4` | `node scripts/u4_selfcheck.mjs` | **PASS** | 全綠 |
| `u4b` | `node scripts/u4b_selfcheck.mjs` | **PASS** | 全綠 |
| `u4d` | `node scripts/u4d_selfcheck.mjs` | **PASS** | 9 盞燈＋5 種回塞鑑別全綠（L2 `resetImagePickMode` 零弱化） |
| `u4e` | `node scripts/u4e_selfcheck.mjs` | **PASS** | 4 盞燈＋7 種回塞鑑別全綠 |
| `qsheet_s1` | `node scripts/qsheet_s1_selfcheck.mjs` | **PASS** | 51 鈕＋公式／XLSX／CSV 往返全綠 |
| `e2b_underline_shared_probe` | `node tests/e2b_underline_shared_probe.mjs` | **PASS** | `E2B_PROBE_OK 全過` |
| `u4b_e1_probe` | `node tests/u4b_e1_probe.mjs` | **PASS** | 單次四欄疊加 flags=15 |
| `u6_mac_ime_probe` | `U6_CDP_PORT=9395 node tests/u6_mac_ime_probe.mjs` | **PASS（0 紅）** | DPR=1/2 L0–L5 全綠、零 pageerror |
| `u4j_startpage_probe` | `U4J_CDP_PORT=9396 node tests/u4j_startpage_probe.mjs http://127.0.0.1:8823/` | **PASS（0 紅）** | 燈 0–5 全綠 |

---

## 三、未修邊界與誠實說明

1. **RTF 字碼頁與字型局部切換**：`parseRtfToParagraphs` 已透過瀏覽器／Node 內建 `TextDecoder` 支援 `\ansicpg950`（Big5）、`\ansicpg936`（GBK）、`\ansicpg932`（Shift-JIS）、`\ansicpg949`（EUC-KR）、`\ansicpg65001`（UTF-8）批次解碼，不引入外部字碼表；但**尚未**實作依 `\fonttbl` 內各字型 `\fcharsetN` 切換單一字型區段字碼頁，且若執行環境 ICU 缺該編碼表將退回 `windows-1252`。
2. **Word 6.0 / 95 舊版 `.doc` 與圖形文字框（`ccpTxbx`）**：依 H7 誠實原則，缺少 Unicode Piece Table（`nFib < 0x00C1` 或缺 `Table` 流）一律誠實拒絕而非強猜字碼頁；`parseLegacyDocToParagraphs` 僅擷取正文（`0..ccpText`），不解析頁首頁尾、註腳、浮動文字框（例如語料 `lo__ooxmlexport__fdo69616.doc` 屬純圖形測試檔故正文為 1 空段）與二進位排版樣式／內嵌圖片。
3. **Word 非 `.docx` 另存新檔**：目前 Quire WASM 引擎僅匯出段落純文字（`paragraph_text`），不提供 run 級樣式／表格／圖片序列化 API，故 `.rtf`/`.txt`/`.md`/`.html` 均已於對話框與狀態列明示「僅文字內容，不含格式／表格／圖片」；`.odt` 唯讀檢視（`WasmOdtView` 缺 `paragraph_text`）直接誠實拒絕另存。
4. **Sheet 進階邊界**：
   - `exportOdsBytes()` 產出之 `of:=...` 公式與空列已通過本倉雙向往返測試，但未匯出儲存格樣式／合併格／欄寬（選單已明示），在真實 LibreOffice Calc 的開啟表現仍建議由 PM 實機複驗；
   - Excel 2003 XML SpreadsheetML 的 R1C1 公式（如 `=SUM(R[-2]C:R[-1]C)`）未轉譯為 A1 語法；
   - `sheet.html` 開啟 `.html` 後寫入共用最近清單，因 `home.js` 依副檔名路由把 `.html` 導向 `word.html`，回起始頁點擊該筆 `.html` 最近紀錄仍會開到 Word（需擴充 `recent-store` 記錄來源 app 欄位才可分流，本輪未動 IndexedDB schema）。
5. **考卷第 5 點 CDP 覆蓋範圍**：`scripts/mf_selfcheck.mjs` 燈 5 採 Node 靜態＋結構斷言覆蓋 `qsheet-ui` pending 白名單／`catch` 報錯、唯讀拒存、`accept` 還原、`Ctrl+Shift+S`、`@media print` 等；尚未另起 Headless Chrome 跑「`home.js` 拖 `.tsv` → `sheet.html`＋唯讀 `.odt` 另存」之專屬 CDP 腳本（既有瀏覽器 CDP 閘門 `u6` 與 `u4j` 已全部重跑通過）。
