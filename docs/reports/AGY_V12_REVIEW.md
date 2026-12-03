# Quire Editor v12 上線前嚴格審查報告（純 Review）

- **審查基準**：worktree `/home/jerry/projects/editor/.worktrees/v12-agy`（HEAD `a6a85df`＝`origin/main`）
- **審查對象**：
  - v12 檔案副本：`/home/jerry/incoming/v12-templates/files/`（註：實機目錄名為 `~/incoming/v12-templates/`，非任務敘述中的 `v12-templates-components-suite/`）
  - v12 補丁檔：`/home/jerry/incoming/v12-templates/patch/quire-editor-v12-templates-components-suite.patch`
  - v11 對照基準：`/home/jerry/incoming/v11-slides-ribbon/files/`
  - v10 對照基準：`/home/jerry/incoming/v10-mobile/files/`
- **審查紀律**：零修改既有檔案、未執行 `git apply` / `git stash`；所有結論均經原始碼逐行查證與 Node / `opencc` / Python 唯讀腳本實測。
- **總體裁決**：**退回（REJECT — 禁止上線）**

---

## 執行摘要與前置封裝阻斷（#0）

### #0 封裝補丁完整性缺失 — 【BLOCKER】
- **結論**：`quire-editor-v12-templates-components-suite.patch` **完全遺漏全部 13 個新增檔案**，僅包含 14 個既有受追蹤檔案的 diff（`+2392 / -176`）。雖然 `git apply --check` 零衝突，但若以 `git apply` 套用，四個既有頁面（`index.html`、`word.html`、`sheet.html`、`slides.html`）啟動時會立刻因 `./js/components/index.js`、`./js/template-registry.js`、`./js/components/quire-embed-bridge.js` 全數 404 而整站癱瘓。
- **證據**：
  - `git apply --stat ~/incoming/v12-templates/patch/quire-editor-v12-templates-components-suite.patch` 僅列出 14 檔（`css/m365-shell.css`、`css/sheet.css`、`css/slides.css`、`css/style.css`、`index.html`、`js/home.js`、`js/qsheet-ui.js`、`js/qslides-core.js`、`js/qslides-ui.js`、`js/qword-ui.js`、`js/recent-store.js`、`sheet.html`、`slides.html`、`word.html`）。
  - 缺漏於 patch、僅存於 `files/` 的 13 檔：`css/templates.css`、`embed-demo.html`、`templates.html`、`js/embed-demo.js`、`js/template-registry.js`、`js/templates-ui.js`、`js/components/{index,quire-embed-bridge,quire-embed,quire-logo,quire-rail,quire-storage-bar,quire-template-gallery}.js`。
- **建議修法**：發包前先 `git add -N` 再產出完整 patch（或以 `git format-patch` 生成），確認 `git apply --stat` 涵蓋全部 27 檔。

---

## 十項必查清單逐項審查

### 1. v11 砍檔裁決（`slides.html` 11 增 / 31 刪）— 【INFO】

- **結論**：**v11 的 6 大功能頁籤（含檔案共 7 顆按鈕）、32 組 Fluent 多色 SVG `<symbol>`、頂部 QAT 全部按鈕 100% 存活（byte-for-byte 一致），沒有任何 v11 Ribbon 功能被砍掉。**
  - 31 刪行完全對應靜態 `<aside class="m365-rail">` 的移除，並**搬移**至 `<quire-rail>` Web Component（`js/components/quire-rail.js`）；11 增行 = 1 行 `<quire-rail>` ＋ 10 行設計頁籤的「簡報模板庫」群組。
- **逐項點名與證據**：

| 項目 | v11 位置 | v12 位置 | 狀態 | 備註 |
|---|---|---|---|---|
| 32 組 SVG `<symbol>`（`qp-ico-save`～`qp-ico-notes`） | `v11/slides.html:16-154` | `v12/slides.html:16-154` | **全存活（32/32）** | 逐字元完全一致 |
| 頂部 QAT（品牌連結、`file.savePptx`、`edit.undo`、`edit.redo`、`view.presentFromStart`、`file.new`、`file.open`、`file.saveAs`、`view.present`） | `v11/slides.html:193-225` | `v12/slides.html:163-195` | **全存活（9/9）** | 逐字元完全一致 |
| 檔案膠囊＋6 功能頁籤（檔案／常用／插入／設計／轉場／投影片放映／檢視） | `v11/slides.html:229-237` | `v12/slides.html:199-207` | **全存活（7/7）** | 逐字元完全一致 |
| 6 個頁籤面板內容（含 `pending:p2` 表格/圖表/大小/轉場） | `v11/slides.html:240-525` | `v12/slides.html:210-495` | **全存活＋增量** | 設計頁籤新增模板庫（`v12/slides.html:441-450`，+10 行） |
| 左側 `<aside class="m365-rail">` 4 項導覽（首頁／文件／試算表／簡報） | `v11/slides.html:158-188`（31 行） | `v12/slides.html:158`（1 行）→ `v12/js/components/quire-rail.js:15-107` | **搬移（4/4＋新增「模板」）** | 改由 `<quire-rail class="m365-rail" active="slides">` 動態建構 |

- **細節觀察**：`v12/slides.html:158` 在 `<quire-rail>` 內塞了一個空的隱藏連結 `<a class="m365-rail-item app-home" href="./index.html" aria-hidden="true"></a>`，目的顯然是為湊滿 `scripts/qslides_p1_selfcheck.mjs:94` 的 `usedM365Classes.size >= 4` 靜態斷言（`m365-shell`、`m365-rail`、`m365-rail-item`、`m365-main`）。若 JS 未載入或遭遇 cache-skew，使用者只會看到空側邊欄。
- **建議修法**：可在 `<quire-rail>` 內保留精簡的無障礙文字 fallback 連結（由 `connectedCallback` 呼叫 `replaceChildren` 接管），同時避免使用 `aria-hidden="true"` 假錨點繞過靜態檢查。

---

### 2. 假-live 誠實標（含 `qslides-core.js` 白名單與全站 20 顆抽樣）— 【BLOCKER】

- **結論**：**存在多處「標記 `data-requirement="live"` 但點擊即拋 `TypeError` 崩潰」與「名不副實假功能充數」的嚴重違規，構成上線阻斷（BLOCKER）。**
- **A. `js/qslides-core.js:111` 白名單 7 顆新增命令存活查驗**：
  1. `view.presentFromStart`（`v12/slides.html:181` QAT、`v12/slides.html:470` 投影片放映頁籤，皆標 `live`）→ **【BLOCKER 執行期必炸】**：`v12/js/qslides-ui.js:620-622` 呼叫 `core.selectSlide(0); openPresentMode();`，但 `qslides-core.js` 只有 `goToSlide(idx)`（`L201`），`qslides-ui.js` 只有 `openSlideshow()`（`L334`），點擊必拋 `TypeError: core.selectSlide is not a function`（修掉後還會拋 `ReferenceError: openPresentMode is not defined`）。
  2. `element.alignLeft`（`v12/slides.html:301`）→ **存活**（`v12/js/qslides-ui.js:626-630` 呼叫 `core.updateElement(sel.id, { align: 'left' })`）。
  3. `element.alignCenter`（`v12/slides.html:304`）→ **存活**（`v12/js/qslides-ui.js:626-630`）。
  4. `element.alignRight`（`v12/slides.html:307`）→ **存活**（`v12/js/qslides-ui.js:626-630`）。
  5. `view.toggleNotes`（`v12/slides.html:487`）→ **存活**（`v12/js/qslides-ui.js:623-625` 切換 `#qp-notes-wrap.hidden`）。
  6. `design.theme`（`v12/slides.html:409,412,415,418`）→ **存活**（4 個 `data-theme-id` 均匹配 `qslides-core.js:8-13` `SLIDE_THEMES`，由 `qslides-ui.js:616-619` 呼叫 `core.applyTheme(payload)`）。
  7. `tab.switch`（`v12/slides.html:201-206`）→ **存活**（`v12/js/qslides-ui.js:607-613` 切換頁籤與面板）。

- **B. 跨套件新增按鈕假-live 與契約漂移**：
  1. **Sheets 設計頁籤色彩主題 4 顆按鈕必炸（BLOCKER）**：`v12/sheet.html:221-224` 4 顆 `data-cmd="design.themeColor" data-requirement="live"`，在 `v12/js/qsheet-ui.js:1017-1039` 呼叫不存在的 `core.getActiveSheet()`（`js/qsheet-core.js:492` 為 getter `core.activeSheet`）與不存在的 `core._emit`（`js/qsheet-core.js:499` 為 `core.notify`），點擊必拋 `TypeError: core.getActiveSheet is not a function`；且實作直接修改 `cell.style`，完全繞過 `readOnly` 鎖與 `undoStack`。
  2. **Slides 剪貼簿群組 3 顆假功能按鈕（MAJOR，承襲自 v11）**：`v12/slides.html:215,220,224` 均標 `data-requirement="live"`，但視覺文案與實際行為嚴重不符——「貼上」實際執行 `insert.text`（插入預設文字方塊）、「剪下」實際執行 `element.delete`（直接刪除，無剪貼簿寫入）、「複製」實際執行 `slide.duplicate`（複製整張投影片，與旁側 `L241`「複製頁」重複）。
  3. **`design.openMarket` / `design:open-market` 白名單缺漏（MINOR）**：`v12/slides.html:444` 的 `design.openMarket` 未列入 `qslides-core.js:102-112` `KNOWN_COMMANDS`，`core.onCommand` 回報 `{ handled: false, requirement: 'pending:shell' }`；`v12/word.html:1064` 的 `design:open-market` 同時觸發全域 `[data-command]` 委派（`qword-ui.js:378` 進入未登錄指令路徑）與直接監聽跳轉（`qword-ui.js:4612`）。
  4. **`templates.html` 按鈕零 `data-requirement`（INFO）**：`v12/templates.html:25,37-41` 6 顆靜態鈕及 `js/templates-ui.js:203-259` 動態卡片鈕均未標 `data-requirement`（與 `index.html` 同屬 Hub 頁模式，全為真實可用功能）。

- **C. 全站 `data-requirement` 抽樣 20 顆核對表**：

| # | 檔案:行 | 按鈕／元素 | 標記值 | 指令／處理器 | 實態裁決 |
|---|---|---|---|---|---|
| 1 | `slides.html:181` | QAT 從首張放映 | `live` | `view.presentFromStart` → `qslides-ui.js:620-622` | **FAIL（BLOCKER）**：呼叫不存在的 `selectSlide`/`openPresentMode` 必炸 |
| 2 | `slides.html:470` | 放映頁籤「從首張投影片」 | `live` | `view.presentFromStart` → `qslides-ui.js:620-622` | **FAIL（BLOCKER）**：同上必炸 |
| 3 | `slides.html:215` | 剪貼簿「貼上」 | `live` | `insert.text` → `qslides-ui.js:581` | **FAIL（MAJOR）**：假-live 語意欺騙（非貼上，是新增文字方塊） |
| 4 | `slides.html:220` | 剪貼簿「剪下」 | `live` | `element.delete` → `qslides-ui.js:595` | **FAIL（MAJOR）**：假-live 語意欺騙（純刪除，無剪貼簿） |
| 5 | `slides.html:224` | 剪貼簿「複製」 | `live` | `slide.duplicate` → `qslides-ui.js:573` | **FAIL（MAJOR）**：假-live 語意欺騙（複製整頁而非複製物件） |
| 6 | `slides.html:301` | 段落「靠左對齊」 | `live` | `element.alignLeft` → `qslides-ui.js:626` | **PASS**：實作完整且在白名單 |
| 7 | `slides.html:304` | 段落「置中對齊」 | `live` | `element.alignCenter` → `qslides-ui.js:626` | **PASS**：實作完整且在白名單 |
| 8 | `slides.html:307` | 段落「靠右對齊」 | `live` | `element.alignRight` → `qslides-ui.js:626` | **PASS**：實作完整且在白名單 |
| 9 | `slides.html:391` | 插入「表格」 | `pending:p2` | `insert.table` → `qslides-ui.js:673` toast | **PASS**：誠實標記 |
| 10 | `slides.html:409` | 設計「Quire 亮白」主題卡 | `live` | `design.theme` (`quire-light`) → `qslides-ui.js:616` | **PASS**：實作完整且與 `SLIDE_THEMES` 相符 |
| 11 | `slides.html:430` | 設計「16:9 寬螢幕」 | `pending:p2` | `design.slideSize` → `qslides-ui.js:673` toast | **PASS**：誠實標記 |
| 12 | `slides.html:444` | 設計「模板市場」 | `live` | `design.openMarket` → `qslides-ui.js:614` | **WARN（MINOR）**：可跳轉但漏列 `KNOWN_COMMANDS` |
| 13 | `slides.html:457` | 轉場「無」 | `pending:p2` | `transition.none` → `qslides-ui.js:673` toast | **PASS**：誠實標記 |
| 14 | `slides.html:487` | 檢視「備忘稿」 | `live` | `view.toggleNotes` → `qslides-ui.js:623` | **PASS**：實作完整且在白名單 |
| 15 | `sheet.html:48` | 分頁「設計」 | `live` | `tab.switch` (`tab-design`) → `qsheet-ui.js:1040` | **PASS**：實作完整 |
| 16 | `sheet.html:221` | 設計「經典翠綠」主題 | `live` | `design.themeColor` → `qsheet-ui.js:1017-1039` | **FAIL（BLOCKER）**：呼叫不存在的 `core.getActiveSheet()` 必炸 |
| 17 | `sheet.html:231` | 設計「模板市場」 | `live` | `design.openMarket` → `qsheet-ui.js:1013` | **PASS**：可跳轉（直接 `return`） |
| 18 | `word.html:1064` | 設計「模板市場」 | `live` | `design:open-market` → `qword-ui.js:4612` | **WARN（MINOR）**：可跳轉但會先經 `dispatchCommand` 記為未登錄 |
| 19 | `quire-template-gallery.js:64` | 動態模板縮圖鈕 | `live` | `quire-template-select` → `apply*Template` | **WARN（MAJOR）**：可套用模板，但 `qslides-ui.js:1101` 與 `qsheet-ui.js:2057` 呼叫 `export*(core.state)` 必炸（被 `catch` 吞掉致最近紀錄寫入靜默失敗） |
| 20 | `templates.html:25` | 「匯入自訂模板 (.json)」 | 未標記 | `#tm-btn-import` → `templates-ui.js:288-310` | **PASS（INFO）**：真實可用；屬 Hub 類頁面，無 `data-requirement` |

- **建議修法**：
  1. `qslides-ui.js:620-622` 改為 `core.goToSlide(0); openSlideshow();`。
  2. `qsheet-ui.js:1017-1039` 改為 `const sheet = core.activeSheet;`，補上 `readOnly` 守門與 `core.pushUndo()`，通知改用 `core.notify('style')`（而非 `core._emit`）。
  3. `slides.html:215-228` 若尚未實作物件剪貼簿，須將「貼上／剪下／複製」改標 `pending:p2` 或誠實改名為其真實行為，禁止冒名。
  4. 將 `design.openMarket` 納入 `qslides-core.js` `KNOWN_COMMANDS`；`qword-ui.js` 的 `design:open-market` 應於 `dispatchCommand` 內原生處理或阻止事件冒泡至全域委派。
  5. 修正 `qslides-ui.js:1101` 與 `qsheet-ui.js:2057`：`exportPptxBytes(core)` / `exportXlsxBytes(core)` 應傳 `core` 而非 `core.state`。

---

### 3. 一鍵清空（`recent-store.js` `clearAll` / `clearAllData` 與遷移防禦）— 【MAJOR】

- **結論**：
  - **四大 store 清除與殭屍配額**：`clearAllData()`（`v12/js/recent-store.js:653-681`）於單一原子 `readwrite` 交易同時清空 `meta`、`blobs`、`templates`、`drafts` 四大 store，並清除 `localStorage` 中 `/^quire/i` 鍵，**無只清 `meta` 留 `blobs` 造成殭屍佔配額問題**。既有的 `clearAll()`（`L380-394`）則只清 `meta`＋`blobs`（供首頁「清空紀錄」鈕 `home.js:363` 使用，語意合理）。
  - **第 147–178 行遷移鎖死防禦**：**防禦邏輯基本正確**。
    - `L147-155`（v1→v2 搬遷）：每搬一筆立即 `cursor.delete()` 避免暫時雙倍配額觸發 `QuotaExceededError`；同交易回滾亦同步還原，安全性無損。
    - `L163`：`db.onversionchange = () => db.close()` 主動讓路防阻塞升級。
    - `L166-178`：`req.onblocked` 覆寫 `req.onsuccess` 關閉遲到連線避免洩漏，並回傳可讀錯誤。
    - `L71-104`：`onupgradeneeded` 對 `meta`、`blobs`、`templates` 具備冪等檢查；僅 `drafts`（`L100-104`）缺 `else` 分支檢查遺失索引（次要不對稱）。
  - **實質缺陷（MAJOR）**：
    1. **快取偏移靜默假清空**（`v12/js/components/quire-storage-bar.js:155-159`）：若混合快取下 `store.clearAllData` 為 `undefined`，會回退呼叫只清 `meta`/`blobs` 的 `store.clearAll()`，卻照常觸發 `quire-storage-cleared` 並提示「已清空所有資料」，實際上 `templates` 與 `drafts` 殘留。
    2. **錯誤未處理**（`v12/js/components/quire-storage-bar.js:150-162`）：`_handleClearAll()` 完全無 `try/catch`，一旦 `clearAllData()` 因 `onblocked`（多開分頁）或配額／權限錯誤 reject，產生未捕獲 Promise 拒絕且畫面零回饋。
    3. **UI 狀態同步不完整**：
       - `index.html`（`v12/js/home.js:371-374`）與 `templates.html`（`v12/js/templates-ui.js:312-316`）在點擊一鍵清空後會同步重繪；
       - **但** `v12/js/home.js:330-332` 單筆移除最近檔案（`removeRecent`）未呼叫 `hubStorageBar.refresh()`，導致統計條容量與件數過期；
       - 跨分頁開啟的編輯器頁（`word.html`/`sheet.html`/`slides.html`）的 `<quire-template-gallery>` 無跨分頁同步機制（`BroadcastChannel` / `storage` / `visibilitychange`），於市場一鍵清空後，已開啟編輯器的設計頁籤仍殘留已刪除模板清單；
       - `getStorageSummary()`（`v12/js/recent-store.js:618-651`）僅掃 `meta`/`templates`/`drafts`，未計入 `blobs` 內尚未回收的 `pend:*` 暫存位元組。
- **建議修法**：
  1. `quire-storage-bar.js:155-162` 移除對 `store.clearAll` 的誤導性回退（缺 `clearAllData` 時應明示「請重新整理頁面以取得新版儲存模組」），並加上 `try/catch` 與 UI 錯誤提示（使用 `alertNotice` 或 inline alert）。
  2. `home.js:331` 單筆刪除後補呼 `hubStorageBar?.refresh?.()`；三套件編輯器於 `visibilitychange` 或 `BroadcastChannel('quire-storage')` 收到清空／模板變動通知時呼叫 `gallery.refresh()`。
  3. `recent-store.js:100-104` 補齊 `DRAFT_STORE` 的 `else` 索引冪等檢查。

---

### 4. `postMessage` 協定安全與嵌入橋接 — 【BLOCKER】

- **結論**：**存在高危跨來源機密文件外洩與訊息偽造漏洞（BLOCKER），且三套件嵌入橋接實作均存在執行期壞死 Bug（BLOCKER）。**
- **證據與風險拆解**：
  1. **敏感文件內容經 `'*'` wildcard 外洩（BLOCKER）**：
     - `v12/js/components/quire-embed-bridge.js:120-143` 的 `quire:exportFile` 回應承載**完整二進位文件位元組**（`bytes: copy`），並非僅傳無害狀態；`ready`/`loaded`/`changed` 事件亦外送檔名與頁數。
     - `v12/js/components/quire-embed-bridge.js:59-69` 在 `post()` 發生例外時直接退回 `window.parent.postMessage(..., '*')`（`L64`）；而 `getTargetOrigin()`（`L27-42`）在 `document.referrer` 缺失（如宿主設 `Referrer-Policy: no-referrer`）、sandboxed iframe 或 `file://` 下，可能取得字串 `'null'`（拋 `SyntaxError` 立刻落入 `L64` `'*'` 廣播）或直接回傳 `'*'`（`L38, L40`）。
     - Host 端 `v12/js/components/quire-embed.js:91-97` 的 `_targetOrigin()` 亦在 `L95` 退回 `'*'`，並以此發送使用者上傳檔案的二進位內容（`loadFile`，`L152-167`）。
  2. **收端完全缺失 `ev.origin` 驗證，可被任意第三方 iframe 嵌入與嵌套跳轉繞過（BLOCKER）**：
     - Guest 端（`v12/js/components/quire-embed-bridge.js:75-78`）僅判斷 `if (ev.source !== window.parent) return;`，**完全未檢查 `ev.origin`**；且全站編輯器無 HTTP `Content-Security-Policy: frame-ancestors` 限制。任何惡意網站 `https://evil.example` 皆可直接 `<iframe src="https://quire.example/word.html?embed=1">` 成為 `window.parent` 並通過 `ev.source` 檢查，繼而發送 `quire:loadTemplate` / `quire:exportFile` **直接竊取使用者儲存在 Quire 同源 IndexedDB 的私人自訂模板或目前文件內容**！
     - Host 端（`v12/js/components/quire-embed.js:110-113`）僅判斷 `ev.source !== this._iframe.contentWindow`，**同樣未檢查 `ev.origin`**。若 iframe 內部被導向至其他頁面／來源（例如使用者點擊未被隱藏的 `templates.html` 按鈕或外部連結），新頁面仍共享同一個 `contentWindow` 參考，可持續偽造 `quire:response` 與 `quire:event` 欺騙 Host。
  3. **`embed-demo.html` / `embed-demo.js` 示範了錯誤／不足的安全用法（MAJOR）**：
     - `v12/embed-demo.html:27,42` 宣稱示範外部網頁跨來源引入，實則為同源示範（`L6` CSP 甚至寫死 `frame-src 'self'`），元件本身未提供 `allowed-origins` 屬性、`<iframe>` 未設 `sandbox`、示範碼亦未展示如何釘選與校驗 `origin`。
  4. **三套件 Guest Bridge 執行期壞死（BLOCKER）**：
     - **Slides**（`v12/js/qslides-ui.js:1127, 1137, 1152`）：`importPptxBytes` 為 `async` 卻漏寫 `await`（傳 Promise 給 `loadPresentation`）；`exportPptxBytes(core.state)` 誤傳 `core.state` 必拋 `TypeError: core.getState is not a function`；`core.on?.(...)` 不存在（應為 `core.subscribe`），`changed` 事件永不觸發。
     - **Sheets**（`v12/js/qsheet-ui.js:2083, 2092, 2103, 2107`）：`loadFile` 呼叫不存在的 `openSheetBytes`（應為 `openFileBytes` `L872`）必拋 `ReferenceError`；`exportXlsxBytes(core.state)` 必拋 `TypeError`；`core.state.sheets` 為 `undefined`（應為 `core.sheets`），`sheetCount` 永遠回 `0`；`core.on?.(...)` 不存在（應為 `core.subscribe`）。
     - **Docs**（`v12/js/qword-ui.js:4595, 4604, 4605, 4608`）：讀取不存在的 `ui.currentFileName` 與 `ui.isDirty`（應為 `ui.adapter.fileName` / `ui.adapter.isDirty`），導致 `embed-demo.js:41-42` 永遠顯示 `未命名文件.docx（dirty=false）`；`ui.core?.on?.(...)` 不存在（應為 `ui.core.subscribe`），`quire-document-changed` 永不觸發。
- **建議修法**：
  1. **嚴禁 `'*'` fallback**：移除 `quire-embed-bridge.js:38,40,64` 與 `quire-embed.js:95` 所有 `'*'`；若解析不到明確合法的 `https:`/`http:` 具體 origin，直接拒絕送出並回報安全錯誤。
  2. **雙向嚴格驗證 `ev.origin`＋白名單**：
     - Guest 端引入明確的 `allowedOrigins`（預設僅同源 `window.location.origin`，跨站嵌入必須透過設定白名單＋伺服器端 `frame-ancestors` 核准，或以 `MessageChannel` 搭配明確握手核對 `ev.origin`），並於 `reply()` 使用**該請求已驗證的 `ev.origin`** 而非初始化猜測值。
     - Host 端於 `_handleMessage` 強制驗證 `ev.origin === expectedOrigin`，且 `base-url` 僅接受 `http:`/`https:`。
  3. 逐一修復三套件 Bridge 的 API 呼叫錯字（`await importPptxBytes`、`exportPptxBytes(core)`、`openFileBytes`、`exportXlsxBytes(core)`、`core.sheets.length`、`ui.adapter.fileName`/`isDirty`、以及全面改用 `.subscribe(...)`）。
  4. `embed-demo.html` 補充跨來源部署安全設定與 `sandbox` 示範說明，並在 `?embed=1` 模式隱藏或攔截會讓 iframe 跳離編輯器的導覽按鈕（如「模板市場」與品牌回首頁連結）。

---

### 5. `ui-dialog` 紀律抵觸 — 【MAJOR】

- **結論**：**明確違反本倉 S9-F 建立的「全站零原生對話框＋危險確認框預設焦點不得落在危險鈕」紀律。**
- **證據**：
  - `v12/js/components/quire-storage-bar.js:150-154` 使用 `window.confirm(...)` 確認「一鍵清空所有本機資料」。
  - 對照倉庫既有標準：`js/ui-dialog.js:1-27, 442-478`（明文規定 `danger: true` 時 `initialFocus: cancelBtn`，防誤按 Enter/Space 執行不可逆清空，並提供背景 `inert`、焦點循環、IME 安全、背景分頁可用）與 `tests/s9_dialog_probe.mjs:5-6`（「全程零原生呼叫」）。
  - 全 v12 27 檔掃描確認，除 `quire-storage-bar.js:151` 外無其他原生 `alert`/`confirm`/`prompt`。
- **建議修法**：
  - 於 `js/components/quire-storage-bar.js` 以命名空間匯入 `import * as uiDialogMod from '../ui-dialog.js';`（符合 `cache-skew-check.mjs`）。
  - 將 `_handleClearAll()` 改為：
    ```js
    const confirmFn = uiDialogMod.confirmAction;
    if (typeof confirmFn !== 'function') {
      // cache-skew 降級：禁止退回 window.confirm，改用兩段式按鈕內聯確認
      return;
    }
    const ok = await confirmFn({
      title: '一鍵清空所有本機資料',
      message: '這將會永久刪除本機 IndexedDB 內所有最近檔案、已下載／匯入的模板與草稿紀錄。',
      detail: '內建預設模板不受影響；此操作無法復原。',
      confirmText: '永久清空',
      cancelText: '取消',
      danger: true,
      focusReturn: this._clearBtn,
    });
    if (!ok) return;
    ```

---

### 6. CSP 合規 — 【MINOR】

- **結論**：**`script-src 'self'` 執行面完全合規**，所有新增與修改檔皆為零 inline `<script>`、零 inline event handler（`on*=`）、零 `eval` / `new Function` / 字串 `setTimeout` / `javascript:` URL，且全站 JS 零違反 `scripts/cache-skew-check.mjs`（靜態具名匯入違規數 = 0）。
- **證據**：
  - 逐檔掃描全部 27 檔（含 `templates.html`、`embed-demo.html`、`js/components/*.js`、`js/template-registry.js`、`js/templates-ui.js`、`js/embed-demo.js`）：inline script = 0、inline handler = 0、`eval`/`Function` = 0。
  - **次要強化缺口（MINOR）**：
    - `v12/templates.html:6` 與 `v12/embed-demo.html:6` 的 CSP 皆漏寫 `object-src 'none'; base-uri 'self';`（對照 `v12/index.html:6`、`v12/word.html:6`、`v12/slides.html:6` 皆有配置）。
    - `v12/sheet.html:1-12` 仍無 CSP `<meta>` 標籤（承襲 HEAD 既有債，未於 v12 補齊）。
    - `v12/embed-demo.html:8-20, 29` 含內聯 `<style>` 與 inline `style` 屬性（雖受 `style-src 'self' 'unsafe-inline'` 允許，但抽成獨立樣式表更利於日後收緊 CSP）。
- **建議修法**：於 `templates.html:6` 與 `embed-demo.html:6` 補上 `object-src 'none'; base-uri 'self';`，並順帶為 `sheet.html` 補齊標準 CSP。

---

### 7. Web Components 品質 — 【MAJOR】

- **結論**：**註冊冪等性與 Node import 階段安全性均通過實測；但全套元件採 Light DOM 造成樣式強耦合與洩漏，且存在重複 DOM ID 與非同步競態 Bug。**
- **證據**：
  1. **register 冪等（PASS）**：於 Node.js 以 mock `customElements` 連續執行兩次 `registerAllQuireComponents()`（`v12/js/components/index.js:12-21`），成功冪等註冊全部 7 個元素（`quire-logo`、`quire-rail`、`quire-storage-bar`、`quire-template-gallery`、`quire-docs-editor`、`quire-sheets-editor`、`quire-slides-editor`），零例外。
  2. **SSR / Node import 安全（PASS with caveat）**：於無 `window`/`document`/`HTMLElement` 的 Node 環境直接 `await import('.../js/components/index.js')` 成功且零報錯；唯 `index.js:23` 匯出的 `createQuireLogoSvg`（`v12/js/components/quire-logo.js:27-46`）直接呼叫 `document.createElementNS`，在 Node 呼叫會拋 `ReferenceError: document is not defined`。
  3. **Shadow DOM vs Light DOM 樣式洩漏與外部獨立使用破版（MAJOR）**：
     - 全部 7 元件皆採 Light DOM。`v12/css/style.css:30-36` 的 `* { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }` 直接穿透 `<quire-rail>`、`<quire-template-gallery>`、`<quire-logo>` 等 Light DOM 元件。
     - `<quire-storage-bar>`（`v12/js/components/quire-storage-bar.js:46-125`）在 `variant="card"` 強依賴僅存在於 `css/templates.css` 的 `.tm-storage-card`/`.tm-btn`/`.tm-btn-danger`，在 `variant="compact"` 強依賴僅存在於 `index.html` 內聯樣式的 `.privacy`；`<quire-template-gallery>` 強依賴各編輯器 CSS 的 `*-tpl-chip` 與 `m365-shell.css` 的 `.qtpl-mini*`。**若依 `README.md:39` 於外部網頁獨立引入，元件將完全無樣式破版**。
  4. **實作缺陷（MAJOR）**：
     - **多實例重複 ID**：`v12/js/components/quire-storage-bar.js:82, 89, 95-97, 120` 在 Light DOM 寫死固定 `id`（`tm-storage-stats`、`tm-stat-files`、`tm-btn-clear-all` 等），同頁放 2 個實例即違反 HTML 唯一 ID 規範。
     - **屬性變更漏切換 host class**：`v12/js/components/quire-template-gallery.js:28, 35-37` 僅在 `connectedCallback` 加上 `cfg.host`，動態更改 `app` 屬性時未移除舊 class 與補上新 class。
     - **`refresh()` 競態覆寫**：`v12/js/components/quire-template-gallery.js:44-95` 非同步讀取 IndexedDB 後直接 `replaceChildren`，未做請求序號守門，併發呼叫可能以舊結果覆寫新狀態。
     - **iframe 重載漏清 pending**：`v12/js/components/quire-embed.js:193-196` 變更 `base-url` 重新指定 `iframe.src` 時，僅重設 `_bridgeReady = false`，未拒絕先前尚未 resolve 的 `_pending` 請求。
- **建議修法**：
  1. `<quire-storage-bar>`、`<quire-logo>`（與可選 `<quire-template-gallery>`）改用 Shadow DOM 封裝自有 CSS（或至少透過單次注入 `<style>` 提供預設樣式），並移除 Light DOM 內部的硬編 `id`，改用實例成員參考（`this._filesEl` 等）。
  2. `<quire-template-gallery>` 於 `refresh()` 補上遞增 `seq` 防止競態，並於 `attributeChangedCallback` 同步切換 host class。
  3. `<quire-embed>` 重載 `src` 時清理並 reject 舊 `_pending` Map；`createQuireLogoSvg` 註明或守衛無 DOM 環境。

---

### 8. 模板市場（18 套模板、JSON 驗證器、XSS 與零網路預覽）— 【MAJOR】

- **結論**：
  - **文字 XSS 防護**：**安全**。模板的 `name`、`description`、`category`、`tags` 與預覽內文於 `v12/js/templates-ui.js:176-195`、`v12/js/components/quire-template-gallery.js:66-76` 與 `v12/js/template-registry.js:694-909` 一律走 `.textContent` / `setAttribute`，零 `innerHTML` 拼接。
  - **「真實微縮預覽」零網路查驗**：**原則符合**（`v12/js/template-registry.js:668-919` 全數以本地 `div`/`table`/`span` 繪製 Docs A4 紙張、Sheets `A/B/C/D` 欄列與 Slides 16:9 封面與頁數徽章，無任何 `<img>` 或網路請求），**但存在下方 CSS 注入缺口**。
  - **實質缺陷（MAJOR）**：
    1. **匯入／匯出未走同一驗證器**：匯入走 `registry.validateTemplate()`（`v12/js/templates-ui.js:299`），但匯出（`v12/js/templates-ui.js:76-100` `exportTemplateJson`）採手動組裝物件未經共用序列化／驗證器，且 `recent-store.js:484` `saveTemplate()` 亦未呼驗證器。
    2. **未驗證色彩欄位造成 CSS `background` 注入破口**：`v12/js/template-registry.js:600-606` 僅檢查 `typeof prev.bg === 'string'`（且 `payload.theme.*` / `payload.themeColor` / `payload.headerBg` 完全未驗），而 `createTemplatePreviewEl` 直接將其賦值給 `.style.background`（`L675, 680, 715, 769, 773, 805, 810, 862`）。外部 JSON 可塞入 `url('data:...')` 或 `url('https://...')`（雖在現有 `img-src 'self' data: blob:` CSP 下外網被擋，仍破壞「零圖片／零外部依賴」紅線，且若元件被外部站點引用將成外洩通道）。
    3. **內建模板 ID 可被匯入 JSON 劫持且無法在 UI 移除**：`v12/js/templates-ui.js:299` 未禁止匯入與 18 套內建目錄重複的 `id`（例如 `docs-business-proposal`）。寫入 IndexedDB 後，`resolveTemplateById`（`template-registry.js:641-652`）與 `getActiveDesignTemplates`（`L624-636`）皆以 IndexedDB 優先覆蓋內建版；但 `templates-ui.js:59-66` 保留目錄的 `builtIn: true` 且 `L241` 對內建模板隱藏「移除」鈕，導致受害使用者無法單獨刪除此惡意覆寫，只能一鍵清空全部資料！
    4. **payload 結構與大小未設防**：`v12/js/template-registry.js:574-607` 原樣吞入 `payload` 且未限制 JSON 大小（`templates-ui.js:294` 無 `file.size` 上限，可灌爆配額）；另 `L578` 允許 Docs 模板僅提供 `payload.paragraphs`，但 `createTemplatePreviewEl`（`L685`）只讀 `payload.markdown`，導致合法 `paragraphs` 模板預覽區全白。
- **建議修法**：
  1. 新增共用 `normalizeTemplateSchema(raw)` 同時供匯入、匯出與 `saveTemplate` 使用，並套用嚴格色碼白名單（`/^#[0-9a-fA-F]{3,8}$/`，對照 `js/qslides-pptx.js` 的 `safeCssColor`）及 `.style.backgroundColor` 取代 `.style.background`。
  2. 匯入時拒絕覆蓋 `builtIn: true` 之保留 ID（或強制加 `custom-` 前綴），並加上 JSON 檔案大小上限（例如 2 MB）與 `rows`/`slides`/`paragraphs` 欄位型別與上限檢查。
  3. `createTemplatePreviewEl` 補上對 `payload.paragraphs` 的預覽降級渲染。

---

### 9. v10 手機面存活（符號鈕＋`@media 768` 收束）— 【MAJOR】

- **結論**：
  - **7 處 `⋯ / ▲ / ▼` 符號鈕全部原樣存活，未改為 SVG**（PM 已點名項目仍待改）；另有 3 處 `A✎` 符號鈕與 1 處 `▶` 符號鈕。
  - **`@media (max-width: 768px)` 收束宣稱在 `style.css` 與 `sheet.css` 成立，但在 `slides.css` 不成立（因 v11 桌面重構新增 45 條 media 外規則，且錯置於 v10 `@media 768` 之後造成 CSS 串接污染）**。
- **證據 A：符號鈕清單（7 處 `⋯/▲/▼`＋4 處相關符號）**：
  - `v12/js/qword-ui.js:3471`：`bottomDrawerBtn.textContent = next ? '▼ 收合' : '▲ 功能區';`
  - `v12/js/qword-ui.js:3544`：`bottomDrawerBtn.textContent = '▲ 功能區';`
  - `v12/js/qsheet-ui.js:1925`：`bottomDrawerBtn.textContent = next ? '▼ 收合' : '▲ 功能區';`
  - `v12/js/qsheet-ui.js:1941`：`topMoreBtn.textContent = '⋯';`
  - `v12/js/qsheet-ui.js:2005`：`bottomDrawerBtn.textContent = '▲ 功能區';`
  - `v12/js/qslides-ui.js:1016`：`bottomDrawerBtn.textContent = next ? '▼ 收合' : '▲ 工具列';`
  - `v12/js/qslides-ui.js:1060`：`bottomDrawerBtn.textContent = '▲ 工具列';`
  - 相關未改 SVG 符號：`qword-ui.js:3490`（`A✎`）、`qsheet-ui.js:1934`（`A✎`）、`qslides-ui.js:1025`（`A✎`）、`slides.html:193`（`▶ 開始放映`）；另 `qword-ui.js:3481` 插入放大鏡 SVG 使用 `innerHTML` 而非 `createElementNS`。
- **證據 B：CSS 三分檔（HEAD → v12 新增區塊）`@media` 內外生效規則計數**：

| CSS 檔案 | 新增行數（起訖行） | `@media` 內規則數 | `@media` 外生效規則數 | 拆解說明 |
|---|---|---|---|---|
| `css/style.css` | +229 行（`L1716-1942`） | 22（`@media 768`） | **6** | 1 條桌面隱藏守門（`L1716-1719`）＋ 5 條 v12 設計頁籤模板庫桌面樣式（`L1889-1942`）。v10 行動規則收束成立。 |
| `css/sheet.css` | +247 行（`L622-866`） | 24（`@media 768`） | **8** | 1 條桌面隱藏守門（`L622-625`）＋ 7 條 v12 設計頁籤主題與模板庫樣式（`L797-866`）。v10 行動規則收束成立。 |
| `css/slides.css` | +494 行（`L460-951`） | 30（`@media 768` 22+6、`@media print` 2） | **50** | 1 條行動隱藏守門（`L460-463`）＋ **45 條 v11 桌面 Ribbon 樣式（`L629-872`，含 `html, body` `L655` 與重複 `.qp-qat` `L629/L661`）** ＋ 4 條 v12 模板庫樣式（`L913-951`）。**串接順序錯置**：桌面 `.qp-ribbon`（`L677`）與 `.qp-qat`（`L629/L661`）寫在 v10 `@media 768`（`L465-626`）之後，覆寫行動規則，才被迫於 `L875-903` 疊第二段 `@media 768` 補丁。 |

- **建議修法**：
  1. 將上述 7 處 `⋯/▲/▼` 與 3 處 `A✎` 統一改為內聯 `createElementNS` SVG（或共用 `<symbol>`），並把 `qword-ui.js:3481` 改離 `innerHTML`。
  2. 重整 `css/slides.css` 順序：所有桌面規則置於前、合併重複的 `.qp-qat` 定義、將兩段 `@media (max-width: 768px)`（`L465-626` 與 `L875-903`）合併收束至檔案最尾端（位於桌面模板庫規則之後，確保行動規則永遠覆蓋桌面）。

---

### 10. 繁中品質（`opencc -c s2t` 掃描）— 【INFO】

- **結論**：**通過 — 零簡體字。** 全部 13 個新增檔與 14 個修改檔所有新增行經 `opencc -c s2t` 全量比對，排除白名單（`稽核/台/了/干/吃/于/才/回/藉/游/岩/晒/峰`）與變體／詞表誤報後，真實簡體字命中數為 **0**。
- **證據**：
  - 13 個新增檔 `opencc -c s2t` 原始差異僅 8 行（全在 `v12/js/template-registry.js`）：
    - 白名單命中（6 處）：`L200, 203, 443, 488, 514`（`台→臺`）、`L513`（`了→瞭`）
    - 變體誤報（1 處）：`L489`（`群→羣`）
    - 詞表誤報（1 處）：`L112`（`儀表板→儀錶板`；「儀表板」為台灣正體標準用法）
  - 14 個修改檔所有新增行原始差異僅 1 處詞表誤報：`v12/js/qsheet-ui.js:1976`（`試算表→試算錶`；「試算表」為正統繁體）。
  - 備註（台灣用語微調建議，非簡體錯誤）：`v12/js/template-registry.js:500, 505, 509, 512` 使用「覆盤」（建議改「回顧」或「檢討」）、`L556`「校驗」（建議改「驗證」）。
- **建議修法**：無必改項目；可於後續潤飾時順手將「覆盤／校驗」改為較道地的台灣用語。

---

## 各級統計與總判

### 一、各分級數量統計

| 分級 | 必查 10 項分級計數 | 含前置封裝項（#0）總計 | 對應項目 |
|---|---:|---:|---|
| **BLOCKER** | **2** | **3** | `#0` patch 漏收 13 個新增檔；`#2` 假-live 必炸（Slides `view.presentFromStart`、Sheets `design.themeColor`）；`#4` `postMessage` 安全漏洞（`'*'` 外洩文件＋缺 `ev.origin` 驗證）及三套件嵌入橋接執行期壞死 |
| **MAJOR** | **5** | **5** | `#3` 一鍵清空缺錯誤處理／cache-skew 誤導回退／UI 同步缺口；`#5` `quire-storage-bar.js:151` 違紀使用 `window.confirm`；`#7` Light DOM 樣式洩漏／重複 ID／競態；`#8` 模板市場未共用驗證器／CSS `background` 注入／內建 ID 劫持；`#9` 7 處符號鈕未改 SVG＋`slides.css` 串接污染 |
| **MINOR** | **1** | **1** | `#6` `templates.html`/`embed-demo.html` 缺 `object-src 'none'; base-uri 'self'`（另 `sheet.html` 缺 CSP） |
| **INFO** | **2** | **2** | `#1` v11 功能 100% 存活／Rail 搬移至 `<quire-rail>`；`#10` 零簡體字（僅台灣用語微調建議） |
| **合計** | **10** | **11** | — |

### 二、總判：**退回（REJECT）**

**退回理由**：
1. **封裝不完整**：`.patch` 遺漏全部 13 個新增檔案，直接 `git apply` 會使全站無法啟動。
2. **高危安全漏洞**：`quire-embed-bridge.js` 同時存在「缺 `ev.origin` 驗證（任意第三方 iframe 可讀取同源 IndexedDB 模板／匯出文件）」與「`'*'` fallback 外洩完整二進位文件內容」兩項 BLOCKER 安全缺陷。
3. **主線與新功能實測必炸**：標記為 `live` 的 Slides `view.presentFromStart` 與 Sheets `design.themeColor` 點擊即拋 `TypeError`；三套件 `embedBridge` 的 `loadFile`／`exportFile`／`getState`／`changed` 與模板套用後寫入最近紀錄（`exportPptxBytes(core.state)`／`exportXlsxBytes(core.state)`）亦存在多處顯而易見的 API 名稱／參數型別錯誤，顯示 v12 合併後未跑過基本端對端點擊與嵌入驗收。
4. **多項既有倉庫紀律回退**：違紀引入原生 `window.confirm`（抵觸 S9-F）、保留 v10 7 處符號鈕與 v11 剪貼簿假-live 按鈕。

**重審放行門檻**：修復全部 **3 項 BLOCKER** 與 **5 項 MAJOR**，重新產出含全部 27 檔的完整 patch，並於 CI／本機通過既有 `npm run selfcheck`、`selfcheck:sheet`、`selfcheck:slides`、`cache-skew` 以及新增的「`postMessage` 跨源拒絕＋三套件嵌入往返＋一鍵清空 `ui-dialog`」自動化探針後，再送複審。
