# Quire Editor v12 按需 Wasm 分塊適配器落地與降級鎖總帳（t_4cd2c711）

- **分支**：`feat/wasm-chunks-adapter`（基線 `origin/main` `359f83b`，全程零 `push`）
- **封包來源**：`~/incoming/v12-wasm/files/js/`（PM 已驗 transparent fallback 行為；封包 base `d82147e`，本分支結構已前進，故**只摘 wasm hunk、不覆蓋整檔**）
- **提交身分**：`ADT109119`
- **口徑（PM 2026-12-04 00:57 裁決）**：**降級可用、分塊待部署**。本輪不做任何「已啟用 wasm 加速」宣稱——線上無分塊資產、部署端亦無抓取分塊的步驟（PM 另開 fetch 閘門卡）。
- **禁區稽核**：
  - `js/ui-dialog.js`：`git diff origin/main..HEAD -- js/ui-dialog.js` ＝ **0 行**（零修改）
  - `engine.assets.json`：`git diff origin/main..HEAD -- engine.assets.json` ＝ **0 行**（那 4 筆分塊 entry 的 `sha256` 依裁決**留空不虛構**——資產未發佈、分塊碼返修中，填假 sha 會讓 `fetch-wasm.mjs` 校驗閘門變定時炸彈）
  - 既有探針：`tests/` 僅**新增** `v12_wasm_chunks_probe.mjs`，既有探針斷言與門檻數字零變動
  - `scripts/gate_honesty_browser_gates.sh`：僅於 `DEFAULT_PROBES` 新增掛載 `v12_wasm_chunks_probe`，其餘零變動

---

## 一、提交總覽（`origin/main..HEAD`）

| 順序 | Commit SHA | 內容 |
|---|---|---|
| 1 | `35050e1` | 落地 `js/pptx-wasm-adapter.js`＋`js/xlsx-wasm-adapter.js` 新檔，並**同 commit** 補進 `deploy-pages.yml` 完整性清單（拆開會讓中間 commit 帶紅燈——`check-deploy-manifest.mjs` 做機械對照） |
| 2 | `76b0088` | `js/qslides-ui.js`／`js/qsheet-ui.js` 開檔路徑接上按需分塊（只摘封包 wasm hunk，結構照本分支） |
| 3 | `d351b71` | 降級鎖考題 `tests/v12_wasm_chunks_probe.mjs`＋BUGGY 對照臂 |
| 4 | `d3b6473` | 繁中純度：清修探針 17 處簡體洩漏（opencc s2t 歸零） |
| 5 | `3af7b47` | **能力閘門**（外層鎖）＋探針改兩層鎖七盞燈 |

### 逐檔增刪（`git diff --stat origin/main..HEAD`）

```
 .github/workflows/deploy-pages.yml    |   2 +-
 js/pptx-wasm-adapter.js               | 176 ++++++++   （新檔，逐字照封包）
 js/qsheet-ui.js                       |  23 +-
 js/qslides-ui.js                      |  28 +-
 js/xlsx-wasm-adapter.js               |  96 +++++     （新檔，逐字照封包）
 scripts/gate_honesty_browser_gates.sh |   3 +-
 tests/v12_wasm_chunks_probe.mjs       | 745 +++++++++  （新檔）
 7 files changed, 1067 insertions(+), 6 deletions(-)
```

### 摘 diff 紀律自證

封包基於 `d82147e`，但該 commit 在本分支已不存在（`git cat-file -t d82147e` → exit 1；分支已 rebase 到 `359f83b`，中間經過 hotfix 鏈＋開機 lazy-load 兩筆 merge）。因此**未用封包版整檔覆蓋**，改以 HEAD 錨點直接摘 hunk：

| 接線點 | 位置 | 內容 |
|---|---|---|
| import | `js/qslides-ui.js` 匯入區 | `import * as pptxWasmMod from './pptx-wasm-adapter.js'`（**命名空間匯入**，非具名跨檔匯入——避 `cache-skew-check.mjs` 混合快取紅線） |
| Slides 開檔 | `js/qslides-ui.js:openPptxFile()` | `pptxChunksEnabled() && await pptxWasmMod.tryImportPptxViaWasm?.(...) \|\| await importPptxBytes(...)` |
| Slides 嵌入協定 | `js/qslides-ui.js:loadFile()` | 同型（嵌入橋與檔案選擇器共用一條降級式匯入） |
| Sheets 開檔 | `js/qsheet-ui.js:openFileBytes()` | `.xlsx` 才試分塊；回傳 `null` → `\|\|` 原樣落回既有三條分支（`importSheetFileBytes`／CSV／`importXlsxBytes`）。Sheets 嵌入協定的 `loadFile` 本就走 `openFileBytes`，**一處 hunk 涵蓋兩路徑**，無需第二處。 |
| 部署清單 | `.github/workflows/deploy-pages.yml:114` | 完整性清單補 `js/pptx-wasm-adapter.js js/xlsx-wasm-adapter.js`（`cp` 是 `cp -r js/. dist/js/`，故只需補閘門清單行） |

### 兩支 adapter 與封包逐 bytes 相同

```
060af4d5f06338651946a6af8185512a039e4a0f98e46b49be8f2969965ade8f  js/pptx-wasm-adapter.js
060af4d5f06338651946a6af8185512a039e4a0f98e46b49be8f2969965ade8f  ~/incoming/v12-wasm/files/js/pptx-wasm-adapter.js
698f3127d370dda633ef2b34a8776a0f20780d49ff158feac3c692ae03d79c6d  js/xlsx-wasm-adapter.js
698f3127d370dda633ef2b34a8776a0f20780d49ff158feac3c692ae03d79c6d  ~/incoming/v12-wasm/files/js/xlsx-wasm-adapter.js
```

本卡**未改動 adapter 一行**（含那條被 BUGGY 臂突變的 `catch`）。

---

## 二、降級為什麼是兩層鎖（本卡最重要的設計結論）

卡面原設計只有一層（adapter 回傳 `null` 降級）。落地後實測發現那一層**不夠**，外層必須補上：

| 層 | 實作 | 職責 |
|---|---|---|
| **外層：能力閘門** | `js/qslides-ui.js:pptxChunksEnabled()`／`js/qsheet-ui.js:xlsxChunksEnabled()`，讀 `window.QUIRE_WASM_CHUNKS.{pptx,xlsx}`，**預設＝關**（旗標不存在即關，fail-safe） | 資產沒部署就**根本不打**那個必然 404 的探測請求 |
| **內層：adapter 降級鎖** | `js/pptx-wasm-adapter.js`／`js/xlsx-wasm-adapter.js`（逐字照封包） | 閘門放行但分塊缺件 → 回傳 `null` 讓上層落回 JS 解析器；`_chunkUnavailable` 快取使同頁後續呼叫零重試；**分塊已在場時遇非法檔 → 誠實拋錯、不降級** |

外層不可省的理由是**量測出來的**，不是潔癖（`probe_404_noise.mjs` 實驗，同一站體四種候選各跑一次）：

| 探測候選 | Chrome console error 實測 |
|---|---|
| A 動態 `import()` 試探 | **1 則**（`Failed to load resource: 404`） |
| B `fetch` GET 試探 | **1 則** |
| C `fetch` HEAD 試探 | **1 則**（HEAD 也報，非誤傳） |
| D 完全不發請求 | **0 則** |

⇒ 探測方式無解，唯一零噪音做法就是「沒部署就不打那個請求」。少外層的實害（本卡實錄）：接線後 `hf_slides_thumb_probe` 的 **T7 零 console 錯誤鎖由 8/8 綠轉 1/8 紅**，而 pristine 對照樹（`359f83b`＋同環境）同場仍 8/8 綠 ⇒ 歸屬明確，就是 adapter 的 404 噪音。

**啟用契約**（交 fetch 閘門卡承接）：部署端把分塊放進 `vendor/pkg-pptx/`／`vendor/pkg-xlsx/` 的**同時**，於頁面設定 `window.QUIRE_WASM_CHUNKS = { pptx: true, xlsx: true }`。旗標為真而分塊實際缺件時，內層照舊誠實降級，語義不變。

---

## 三、探針雙態 rc 實錄（`tests/v12_wasm_chunks_probe.mjs`）

### 七盞燈設計

| 燈 | 態 | 判準 |
|---|---|---|
| W1 | 能力閘門**關**（＝部署端現況） | 真 OOXML 語料經 `QSlidesShell.openFile` 開檔 3 次全成功、2 頁／≥3 物件／首頁文字＝語料、分塊代碼零執行、零非預期 console 錯誤 |
| W2 | 閘門關 | 3 次開檔對分塊膠水的請求數**恰好 0**（外層閘門判準） |
| W2b | 閘門**開**、分塊缺件 | 3 次開檔仍全部成功走 JS 路徑（用戶無感）、分塊代碼零執行、請求**恰好 1 次**（`_chunkUnavailable` 快取）、零非預期 console 錯誤 ← **BUGGY 必紅燈** |
| W3 | 閘門開＋站內注入形結構合法 stub | 四旗標全 >0（模組打入／`default()` 初始化／`new WasmPptxDoc`／`free()`）、內容含 `WASM_CHUNK_STUB_SENTINEL`（證明非 JS 解析器產出）、零非預期 console 錯誤 |
| W3b | 同上 | 分塊請求狀態碼必 200（證明真打到分塊路由，不是降級冒充綠） |
| W4 | 閘門關（xlsx） | 3 次開檔生效（`fileName`／工作表名／格內容＝語料）、分塊代碼零執行、請求 0 次、零非預期 console 錯誤 |
| W4b | 閘門開（xlsx）、分塊缺件 | 3 次開檔仍成功走 JS 路徑、請求恰好 1 次 ← **BUGGY 必紅燈**（卡面「xlsx 同型最小化一臂即可」） |

### 實錄

| 臂別 | 執行方式 | `rc` | 結果 |
|---|---|---:|---|
| **GOOD（本樹）** | `node tests/v12_wasm_chunks_probe.mjs` | **`0`** | **7/7 全綠**。W1/W2b：`3 次開檔全成功、2 頁/3 物件、來源=JS 解析器`；W2：`請求 0 次`；W2b：`請求恰好 1 次（狀態碼 404）、404 噪音 1 則已與請求數對帳`；W3：`打入=1 init=1 new=1 free=1、內容含 SENTINEL、元素型=text/table`；W3b：`請求 1 次，狀態碼 200`；W4b：`3 次開檔皆生效、請求恰好 1 次（狀態碼 404）` |
| **BUGGY 對照臂** | `git archive HEAD` → `/tmp/buggy-wasm-<ts>`，`make_buggy_tree.py` 把**兩支** adapter 的 `catch { _chunkUnavailable = true; return null; }` 改成 `catch (e) { throw e; }`，`V12_WASM_ROOT=<對照樹> V12_WASM_BUGGY=1` 執行 | **`1`** | **5/7（紅：W2b、W4b — 必紅通過）**。W2b：`openFile 回報失敗：[false,false,false]（降級鎖失效＝用戶開不了檔）`；W4b：`閘門開後開檔失效＝降級鎖失效` |

### 鑑別力歸屬（老實寫，避免誤讀成「每盞燈都該在 BUGGY 臂紅」）

- **W2b／W4b ＝ 降級鎖的鑑別燈**：BUGGY 必紅（實測 `rc=1`，見上表）。
- **W1／W2／W4 ＝ 線上態燈**：BUGGY 臂**同綠**——外層閘門關掉後，那段有缺陷的代碼根本不會被執行。這不是探針沒牙，恰恰是外層閘門的價值（防禦分層）：資產沒上線時，連有缺陷的內層碼都碰不到。
- **W3／W3b ＝ 分塊在場的正向鎖**：BUGGY 臂同綠（那條路徑不經過被改的 `catch`）。

### 探針防假綠六道自證（缺一即 `rc=2`，不算綠也不算紅）

1. **自起站**：in-process Node 靜態站 serve **被測根目錄**；開站前埠必須乾淨，被佔用即 `rc=2` 點名佔用者（同 `tests/lib/self_serve_gate.mjs` 口徑，**不自動換埠**）。
2. **內容指紋**：serve 回來的 `js/qslides-ui.js`、`js/qsheet-ui.js` 與兩支 adapter 必須逐 bytes 等於被測根目錄那份。
3. **態指紋**：聲明 GOOD 必須在 adapter 原始碼看到吞錯降級 `catch`；聲明 BUGGY 必須看到向上拋 `catch`。
4. **語料自驗**：`.pptx`／`.xlsx` 語料由外殼自己的匯出器產出後，立刻用同一 JS importer 讀回，讀不回即 `rc=2`——否則紅燈可能是「語料是假的」而不是「產品壞了」。
5. **白名單對帳**：console 白名單只認「分塊膠水管線自身的 404／fetch 失敗」，且筆數必須與 Network 層實測請求數對得起來（噪音 > 請求數直接算紅）——不是看到 404 就免責。
6. **閘門狀態自證**：每組燈都讀回 `window.QUIRE_WASM_CHUNKS` 實際值核對。實測踩到兩個坑並已寫進註解：(a) `JSON.stringify(null)` 回傳的是**字串** `"null"`（非 JS `null`），`|| null` 會把它當真值留下；(b)「關閉」有兩種合法形態——旗標**不存在**（部署端現況）或顯式 `false`，兩者都算關，只有為真才算開，這樣「忘記設定」永遠不會意外啟用分塊。

站體刻意用 in-process Node 而非 `python http.server`：W3 的假分塊必須**只在記憶體**注入（覆寫一條路由）；用 python 就得把 stub 實檔寫進被測工作樹的 `vendor/`，探針被 `SIGKILL` 會留髒檔，且那是真實部署路徑。記憶體疊加層對工作樹**零寫入**。

---

## 四、環境與閘門實錄

| 項目 | 命令 | `rc` | 實錄 |
|---|---|---:|---|
| 瀏覽器閘門批次（最終） | `QUIRE_GATE_STRICT=1 PORT=8993 CDP_PORT=9493 bash scripts/gate_honesty_browser_gates.sh` | **`0`** | **PASS：32 支必跑全綠、0 紅、0 跳過**（含新掛載的 `v12_wasm_chunks_probe rc=0`，以及曾被 404 噪音打紅的 `hf_slides_thumb_probe rc=0`） |
| 部署清單機械鎖 | `node scripts/check-deploy-manifest.mjs` | `0` | PASS（兩支 adapter 已納管）。**先紅證據**：新檔未 commit 前跑同閘門 → `rc=1` 點名兩支幽靈項，證明閘門有 teeth |
| 混合快取閘門 | `node scripts/cache-skew-check.mjs` | `0` | PASS（命名空間匯入，零靜態具名跨檔匯入） |
| 閘門覆蓋率 | `node scripts/gate-coverage-check.mjs` | `0` | PASS（新探針已被 `DEFAULT_PROBES` 涵蓋，無殭屍項） |
| 語法 | `find js -name '*.js' \| xargs -n1 node --check` ＋ `node --check tests/v12_wasm_chunks_probe.mjs` ＋ `bash -n scripts/gate_honesty_browser_gates.sh` | `0` | 全數通過 |
| 繁中純度 | `scan_s2t.py`（opencc s2t ＋ 誤報白名單） | 自有檔 `CLEAN` | 探針與閘門腳本歸零。殘留 3 命中全屬**上游既有／誤報**：`js/qslides-ui.js:1248-1249`（`git blame` → `e75d0848`，2026-12-01，`V12_LAZY_BOOT_EVIDENCE.md` 已留帳）、`js/qsheet-ui.js:2113`（「試算表」→「錶」屬 opencc 誤報） |

### 過程中的真失敗與修法（不隱瞞）

| 失敗 | 根因 | 處置 |
|---|---|---|
| 首批瀏覽器閘門 **24 支紅** | **環境問題非程式問題**：本 worktree 從未跑 `npm run fetch:wasm`，`vendor/pkg/` 不存在 → 多支依賴引擎 wasm 的探針一起紅 | `npm run fetch:wasm`（3,814,768 bytes）後重跑；紅燈數由 24 降到 1 |
| 第二批仍 **1 支紅**（`hf_slides_thumb_probe`） | adapter 動態 `import` 的 404 → Chrome console error → T7 零 console 錯誤鎖紅（A/B 對照：pristine 樹 8/8 綠 vs 本樹 1/8 紅） | 補**外層能力閘門**（見第二節），第三批 32/32 全綠 |
| CDP `InvalidStateError` | undici 的 `WebSocket` 不像 `chrome-devtools-protocol` 會排隊，`CONNECTING` 態 `send` 直接拋 | 等 `open` 事件才算連線成功 |
| W4 斷言永遠紅 | `QSheetShell.openFile` 走 `openFileBytes`，它**不回傳值**（Slides 那側回傳布林），`if (!w4.value?.ok)` 恆假 | 改用**模型狀態**（`fileName`／工作表名／格內容）作為開檔成功判準，並換檔名 3 次以辨認最後一次真生效 |
| 簡體洩漏 17 處被手刻字集漏報 | 自刻簡體字集覆蓋不足（實測漏 17/17） | 改用 `scan_s2t.py`（opencc 逐字元＋詞級白名單）重掃→批次 codepoint 修正→覆核歸零 |
| 批量修正**過度**（7＋3 處誤傷） | 字元級替換誤改正體詞形（本倉慣例「注入」56:0） | 詞級覆核後改回正體詞形；灰帶詞改寫為「必然」 |

### 已知未閉環項（不編數字湊交付）

1. **分塊資產 sha 未填**：`engine.assets.json` 那 4 筆分塊 entry（`quire_web_pptx_bg.wasm`／`.js`、`quire_web_xlsx_bg.wasm`／`.js`）的 `sha256` 依 PM 裁決**留空**。來源只能是 `npm run fetch:wasm` 從 CI 產物拉回的值（本地重建 sha 與 CI 不同，不可自用），且必須等 tag 發出後才存在。**待 v 版號＋sha**。
2. **部署端不抓分塊**：`deploy-pages.yml` 無抓取 `vendor/pkg-pptx/`／`vendor/pkg-xlsx/` 的步驟 → 線上恆無分塊 → 能力閘門恆關閉 → 按需 Wasm 實質休眠。本卡把「休眠期」做成**零噪音、零退化、且有考卷**的狀態；真正的啟用路徑（`fetch-wasm.mjs` 擴充抓分塊＋sha256＋缺件誠實降級）在 PM 另開的 fetch 閘門卡。
3. 檔名／下載 URL 形制已定案（loose files，`releases/download/v{version}/quire_web_pptx_bg.wasm`，與既有 `release_url_template` 同構，fetch 端無需改模板）。

---

## 五、交付邊界（誠實聲明）

本卡證明：**降級可用**（分塊缺件時開檔無感走 JS 路徑、只打一次請求、零 console 錯誤）**＋** **本地注入態能走 wasm 路徑**（stub 四旗標＋內容可判別＋HTTP 200）。

本卡**不**證明：線上已啟用 wasm 加速。線上無分塊資產、無抓取步驟、能力閘門預設關閉。站上與文件口徑一律「降級可用、分塊待部署」。
