# autoFitColumnWidth「連按欄邊界自動寬度」雙態實錄（t_6482fd40）

- **工作樹**：`/home/jerry/projects/editor/.worktrees/autofit`（起點 HEAD `d82147e`）
- **探針**：`tests/sheet_autofit_col_probe.mjs`（新，9 盞燈，掛 `scripts/gate_honesty_browser_gates.sh` DEFAULT 清單）
- **產品碼改動**：`js/qsheet-ui.js` **兩處**（見下「卡面前提翻案」）
- **結算**：GOOD 臂 **9/9 綠 rc=0**；BUGGY 兩臂 **各 5/9 紅 rc=1**（先紅後綠，雙態皆實跑）

---

## 一、卡面前提翻案：這是**兩層**缺陷，改一行修不好

卡面「修法：`core.getActiveSheet()` 改為 `core.activeSheet`（一行）」經實測**不成立**。
只改那一行，連按欄邊界**仍然 0% 可用**，而且探針照常紅（下 §3 V1 臂實錄）。

| 層 | 位置 | 缺陷 | 後果 |
|---|---|---|---|
| **層 1** | `js/qsheet-ui.js:727`（`autoFitColumnWidth`） | `core.getActiveSheet()` 呼叫不存在的方法（`QSheetCore` 只有 getter `activeSheet`） | 進了函式必拋 `TypeError`，下一行 `if (!sheet) return` 輪不到執行 |
| **層 2** | `js/qsheet-ui.js:756`（`startColResize.onUp`） | **零位移**的 mouseup 也照寫 `core.setColWidth()` → `notify('layout')` → `renderAll()` 重建整個 `<thead>` | `.qs-col-resizer` 節點在第 1 擊與第 2 擊之間被換掉 ⇒ 瀏覽器配不出 `dblclick` ⇒ **`autoFitColumnWidth` 根本進不去**；另把 `state.dirty` 翻成 true（檔名沒動卻掛未儲存髒態） |

層 2 是既有探針零覆蓋、PM 卡面也未提及的獨立缺陷。判據來自**三棵對照樹**（同支探針只換被測根目錄），不是推測。

### 三棵對照樹的隔離實驗（找出層 2 的過程）

| 對照樹 | 內容 | F1（欄寬改變） | F3（toast） | F4（模型同步） |
|---|---|---|---|---|
| V1 | 只改層 1（卡面那一行） | **紅** 130→130px | **紅** 無 toast | **紅** model=130 |
| V2 | V1 ＋ onUp 零位移跳過 | **綠** 130→**231px** | 綠 | **綠** 231/231 |
| V3 | V1 ＋ 拿掉 `mousedown` 的 `preventDefault()` | **紅** 130→130px | **紅** | **紅** |

- V1 紅／V2 綠 ⇒ 擋住 dblclick 的是**零位移寫入觸發的重繪**，不是 `preventDefault()`（V3 已排除）。
- 側證據（`dbg_side_effect`，CDP 真滑鼠零位移單擊）：V1 `dirty false→true`；V2 `dirty false→false`。

---

## 二、GOOD 臂實錄（本工作樹修復態，連跑皆 rc=0）

```
[態=GOOD（本樹修復態）｜被測根=/home/jerry/projects/editor/.worktrees/autofit｜埠 http=8971 cdp=9371]
載入相位未捕獲例外/console.error：0 筆
 綠 F0 前置自證：core 無 getActiveSheet 方法、有 activeSheet getter — typeof=undefined activeSheet=true sheet="Q4 預算總覽"
 綠 F8 零位移單擊欄邊界不得把檔案標髒 — dirty false→false｜模型寬度 130→130｜髒 0 筆
 綠 F1 真滑鼠雙擊欄邊界 → 欄寬改變並落在口徑 — 第 1 欄 dom 130px → 231px｜口徑期望 231px
 綠 F2 雙擊自動欄寬全程零未捕獲例外、零 console.error — 未捕獲例外 0／console.error 0
 綠 F3 toast 必須點名欄別與新寬度 — toast="已將第 A 欄調整至最適寬度 (231px)" 解析={"col":"A","px":231} model=231
 綠 F4 模型與 DOM 同步 — model=231 dom=231（雙擊前 dom=130）
 綠 F5 手動拖曳照常（紅線未誤殺）— 拖曳前 dom=231 → 331｜髒 0 筆
 綠 F6 雙擊儲存格仍進入編輯、不觸發自動欄寬 — open=true 第 2 欄 dom 110→110｜髒 0 筆
 綠 F7 源碼防回退 — activeSheet=true／殘留 getActiveSheet=false／onUp 零位移跳過=true／core 端定義=false

SHEET_AUTOFIT GREEN 紅=0/9   rc=0
```

經閘門批次入口同測（自起站＋指紋閘，非裸跑）：

```
工作樹：/home/jerry/projects/editor/.worktrees/autofit
靜態站指紋核對通過（serve == 本 worktree word.html）
探針站點指向審查通過
sheet_autofit_col_probe                  rc=0
瀏覽器閘門批次：PASS（1 支必跑全綠，0 紅，0 跳過）
```

---

## 三、BUGGY 臂實錄（每臂只回塞一層，另一層保持修復）

對照樹建立：`git archive HEAD | tar -x -C <dir>`（起點 `d82147e` 本身即含層 1 錯字），再逐臂只回塞一層。

### A 臂＝卡面指定臂：只回塞層 1（錯字）→ **紅 5/9，rc=1**

```
[態=BUGGY（回塞層 1＝錯字）｜被測根=/tmp/buggy-autofit-armA]
 綠 F0 … 綠 F8（髒態仍乾淨）
 紅 F1 欄寬改變 — 第 1 欄 dom 130px → 130px｜口徑期望 231px
 紅 F2 零 console 錯誤 — 髒 1 筆：exception: TypeError: core.getActiveSheet is not a function
        at autoFitColumnWidth (…/js/qsheet-ui.js:732:22)
        at HTMLDivElement.<anonymous> (…/js/qsheet-ui.js:304:7)
 紅 F3 toast — toast="" shown=false
 紅 F4 模型與 DOM 同步 — model=130 dom=130
 綠 F5 拖曳照常 ／ 綠 F6 雙擊儲存格照常
 紅 F7 源碼防回退 — 殘留 getActiveSheet=true

SHEET_AUTOFIT RED 紅=5/9   rc=1
```

F2 直接捕到卡面所述 `TypeError` 並附呼叫層（`autoFitColumnWidth` ← `qsheet-ui.js:304` 的 resizer dblclick 監聽器），與 PM 復現路徑逐字相符。

### B 臂（追加）：只回塞層 2（零位移照寫 core，錯字保持修復）→ **紅 5/9，rc=1**

```
[態=BUGGY（回塞層 2＝零位移寫入）｜被測根=/tmp/buggy-autofit-armB]
 綠 F0 …
 紅 F8 零位移單擊不得標髒 — dirty false→true
 紅 F1 欄寬改變 — 130px → 130px
 綠 F2 零 console 錯誤 — 未捕獲例外 0／console.error 0     ← 注意這裡是「綠」
 紅 F3 toast — toast="" ／ 紅 F4 model=130 dom=130
 綠 F5 ／ 綠 F6
 紅 F7 源碼防回退 — onUp 零位移跳過=false

SHEET_AUTOFIT RED 紅=5/9   rc=1
```

**兩臂鑑別力的關鍵在 F2 的落差**：層 2 壞掉時 F2 是**綠**的——因為函式根本沒進去，連錯都不拋。
這證明「只驗零 console 錯誤」對層 2 是**假綠**；F1（真實寬度改變）與 F8（髒態）才是抓得住它的那兩盞。
兩臂各自只回塞一層、紅燈集合互不重疊（A 臂紅在 F2、B 臂紅在 F8），故兩項產品碼改動各自都有被驅動的證據，非裝飾。

---

## 四、回歸與閘門

- **瀏覽器閘門全量批次**（`QUIRE_GATE_STRICT=1`，本樹 `vendor/pkg` 先經 `scripts/fetch-wasm.mjs` 補齊 v0.1.0-beta.20，sha256 相符）：
  **PASS — 27 支必跑全綠，0 紅，0 跳過**（含本卡新探針與 sheet 面 `s9_sheet_lossy_browser_probe`）。
  本卡探針另在批次入口下單獨連跑亦綠；綠臂另於本機連跑 2 輪皆 9/9 rc=0（無抖動）。
- **批次首輪曾出現的紅燈是缺件、非本卡回歸**：`vendor/pkg` 為空時 word/slides 面探針必紅
  （`Cannot read properties of null`／`paragraphText of undefined`），與本卡未觸碰的
  `js/qword-ui.js`／`engine-adapter.js` 無關；補齊引擎產物後同批 27/27 全綠，反證之。
- `npm run selfcheck:sheet`（QUIRE_GATE_STRICT=1）：**PASS rc=0**（含 S9-D 真滑鼠 71 條、BUGGY 拔鎖 12/12）。
- `node scripts/gate-coverage-check.mjs`：**rc=0**（新探針掛 `DEFAULT_PROBES`＝CI 可達；commit 前屬「在途」被點名但不要求覆蓋）。
- 既有探針對 `colWidths`／`setColWidth` 的引用全在 core 層（`s9_core_structural_probe`／`s9_sheet_dataloss_probe` 以 `new Map()` 自建工作簿），不經 `startColResize`，故層 2 的零位移守門無沖擊；已由 `selfcheck:sheet` 與全量批次 27/27 佐證。
- 繁中 purity：新檔與本次改動行 `opencc s2t` 掃描**零洩漏**（L397 的「后」為 `33929ca` 既有註解，非本卡範疇）。

### 踩到的倉內坑（新探針必修）：輸出文案會被誠實計數器誤判成「跳過」

`scripts/gate_honesty_run.mjs` 對子進程輸出做樣式匹配：行內含 `/跳過/` **且**同行含 `/未設|不存在|找不到|缺|無 /`
就記一條跳過；`QUIRE_GATE_STRICT=1` 下「子進程 rc=0 但有跳過」直接翻紅。
本卡 F7 的明細字串原寫 `onUp 零位移跳過=true … core 端定義=false`，**一盞實實在在跑過的綠燈**
被計成一條未執行，把整批打成 FAIL（`[未執行] 綠 F7 …`）。改口為「零位移守門」後 strict PASS。
教訓：探針印出的明細**不要出現「跳過」二字**（改用守門／短路／略寫等），
否則綠燈會在 strict 下被自己的文案打成紅，且報錯長得像是「探針偷懶沒跑」。

## 五、禁區遵循

- 未 push、未 reset、未 checkout 還原。
- 產品碼只動 `js/qsheet-ui.js`（層 1 一行＋層 2 最小守門）、掛載只動 `scripts/gate_honesty_browser_gates.sh` 一行、其餘為 `tests/` 新檔與本報告。
- 所有對照樹都建在 `/tmp`，未觸碰他人 worktree；過程中曾遭**別棵樹殘留的 `python3 http.server`（12 小時前）**撞上端口 8951，探針的指紋閘正確擋下（404→短內容→exit 2），未產生假綠。

## 六、殘留事項（誠實列出，不遮掩）

1. **環境抖動**：本機堆了多支別個 session 起的 `python3 -m http.server`（埠 8861/8890/8891/8899/8950-8953/8981/8999，最老 11 小時），與本倉探針的自動選埠區間重疊。本卡探針已加「自起站非零退出即硬紅＋serve 內容指紋逐 bytes 比對被測根目錄」兩道閘自保，但**共用機台的埠污染**是環境面問題，建議另開一張清理卡。
2. 全量 `QUIRE_GATE_STRICT=1` 瀏覽器批次在本機跑到後半段的紅燈屬 word/slides 面探針，與本卡 `js/qsheet-ui.js` 改動無關（本卡未觸碰 `js/qword-ui.js`／`engine-adapter.js`／`css/*`）；完整逐支 rc 以批次日誌為準，見 `metadata`。
