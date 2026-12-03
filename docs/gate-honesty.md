# 閘門誠實性盤點（S9-E）

本檔回答兩個問題：**哪些檢查在「其實沒跑」的情況下回報 PASS**，以及**哪些閘門其實從未被 CI 叫過**。
兩者是同一種病的兩個症狀：綠燈的意義被稀釋，讀的人無法從輸出判斷「這段代碼今天有沒有被驗證過」。

## 術語與契約

| 詞 | 定義 |
|---|---|
| 紅 | 斷言失敗，rc≠0。這是唯一可信的失敗訊號。 |
| 跳過（未執行） | 該段斷言這一次完全沒跑（前提缺件／env 未設／目標不存在），但腳本仍 rc=0。 |
| 缺口（warnings） | 該段斷言**有跑**，只是回報「功能尚未完成」之類的 PM 決策面事實。缺口不是跳過。 |

新的誠實計數契約（實作在 `scripts/gate_report.mjs`，一支共用小模組，不各寫一套）：

1. **預設（本地開發）**：缺件仍跳、rc 仍 0（向後相容，不得把本地開發變成一跑就紅），
   但每條跳過都要逐條具名，且尾語寫成無法誤讀的形式：

   ```
    自檢結果: PASS（0 紅，跳過 1 項：外部真實 .pptx 語料實測） — …
     [未執行] 外部真實 .pptx 語料實測 — 未執行原因：未設 QUIRE_GOV_PPTX_DIR ⇒ 丟了它會漏：…
     （提示）設 QUIRE_GATE_STRICT=1 可把上述 1 項未執行改為紅燈——CI 用此口徑
   ```

2. **嚴格模式（`QUIRE_GATE_STRICT=1`，CI 用）**：任何跳過都算紅（rc≠0）。CI 的 job 把前提
   補齊（clone 引擎源碼、現場產語料），所以 CI 裡出現跳過代表前提掉了，必須紅。
3. **契約的自證**：`tests/gate_honesty_contract_probe.mjs`（17 條斷言＋BUGGY 對照臂）。
   摘掉 strict 判定或摘掉具名清單，考卷必紅——證明這條紀律有鑑別力。

外部腳本（他人 in-flight 檔案、不在本卡可改範圍）用 `scripts/gate_honesty_run.mjs` 把同一契約
**從外部**套上去：它透傳子進程 rc，但把輸出裡的 `[SKIP]`／「跳過 N 項」逐條入冊，嚴格模式下
把「子進程 rc=0 但有跳過」翻成 rc=1。

## 一、跳過冒充通過的完整盤點

「丟了它會漏」欄寫的是：這段斷言不執行時，哪一類回歸會靜默溜過。

| # | 腳本／段落 | 觸發條件 | 舊行為 | 丟了它會漏的回歸 | 本輪處置 |
|---|---|---|---|---|---|
| 1 | `qslides_p1_selfcheck.mjs` §9 外部真實 .pptx 語料 | `QUIRE_GOV_PPTX_DIR` 未設／目錄不存在／目錄無 .pptx | 印 `[SKIP] 跳過外部語料實測（…）`、計數只寫「跳過 1 項」、rc=0 | 真 .pptx 封裝的 importer 回歸：群組、表格、佔位符分層、rels 邊界等髒形態全在合成 PPTX 覆蓋不到的地方（本輪 S9 系列已兩次踩在「合成態綠、真檔紅」） | 尾語逐條具名＋嚴格模式算紅；CI 以 `tests/gate_honesty_pptx_corpus.mjs` 現場產真 OOXML 語料，使該段**真的執行** |
| 2 | `u2_selfcheck.mjs` 引擎倉 `shells/web/src/lib.rs` 綁定斷言 | `QUIRE_ENGINE_REPO` 未設 | 只進 `warnings`，尾語一行 `PASS` | wasm 殼未綁新引擎導出 → 外殼呼叫不存在函式，連結期 TypeError、整頁功能失效 | 入冊為跳過；CI clone 引擎源碼 ⇒ 嚴格模式下零跳過 |
| 3 | `u3_selfcheck.mjs` 段落樣式 `style_id` 閉環（真 `reader-styles.docx` fixture） | fixture 找不到（預設在 `ROOT_DIR` 找，獨立倉必然找不到） | 只進 `warnings`，尾語 `PASS` | `style_id` 寫入端回歸：套用錯樣式 ID、undo 不清樣式——合成開檔偵測不到 | 跳過入冊；CI 用 clone 的引擎倉（tag 已追蹤該 fixture）⇒ 真的跑 |
| 4 | `u4_selfcheck.mjs` `mutation.rs` 存在性前提＋欄位逐欄真相斷言 | `QUIRE_ENGINE_REPO` 未設（兩處各自「跳過」，只印一行小字） | 印「（跳過：未設 …）」、`warnings`，尾語 `PASS` | 引擎契約漂移（欄位改名／`borders` 退化成自由欄位）時外殼照舊送欄位，serde 靜默吞欄 → 操作靜默失敗 | 兩處分別入冊（名稱不同，計數不糊）；CI 補前提 |
| 5 | `u4d_selfcheck.mjs` 檢查 0「真索引綁定前提」 | `QUIRE_ENGINE_REPO` 未設 → 整盞 `return` | **該盞仍顯示「綠」**（`okLog` 印跳過行，但燈結算印綠） | 引擎側撤掉 `table_count`／`tables_summary_json`／`table_locator_json` 綁定或改 `nested_steps` 形態時，「撤除越界探針」的前提失效，U4d 修復靜默回退 | 入冊；該盞的「綠」不再覆蓋未執行的斷言 |
| 6 | `mf_selfcheck.mjs` 燈 1 真實 .doc 語料 | `QUIRE_CORPUS_DOC_DIR`（預設寫死本機路徑）不存在 | `assert(false, …)` → **rc=1**（誠實，但把本地開發釘死） | 不屬跳過；但路徑寫死使 CI 無法執行該燈 | 保留「顯式 env 缺了就是紅」；新增引擎倉 `corpus-doc/ext` 自動偵測（CI 免額外憑證），並補 `npm run selfcheck:mf` |
| 7 | `tests/qslides_core_compat_probe.mjs` 整支（外殼產物餵 Rust `PresentationPackage::from_bytes`） | `QUIRE_PPTX_CORE_REPO` 指向的核心工作樹不存在 | 印 `[SKIP] …` 後 `process.exit(0)`——**整支探針綠** | 外殼匯出的 .pptx 在 Rust 側解析失敗（外殼自產自吃永遠查不出來） | 不改他人檔案；CI 以 `gate_honesty_run.mjs`＋嚴格模式收錄於 optional job，缺倉照樣翻紅 |
| 8 | `tests/u4f_table_overlay_caret_probe.mjs` 整支 | `QUIRE_U4F_DOCX`／argv 未給且檔不存在 | `exit 2`（誠實，但 CI 從不設 ⇒ 那段真瀏覽器斷言從未執行） | 表格覆蓋層跑版與游標死區的回歸（真表格、真 CDP 才能驗） | 由 `tests/gate_honesty_docx_fixture.mjs` 用真引擎現場產含表格 .docx，並把該探針放進批次入口的**必跑**清單 ⇒ 真的執行（本機實錄 `U4F_PROBE=GREEN`、`U4F_SUMMARY` 2 頁／18 段／4 條格內行零紅） |
| 9 | `tests/mf_corpus_probe.mjs` | 語料路徑寫死本機 | `readdirSync` 直接 crash（rc=1） | （本機實測另有 `convertToDocxBytes` 的 `ERR_INVALID_ARG_TYPE`） | 列白名單豁免＋寫明理由；可自動化部分由 `mf_selfcheck` 燈 1 承接 |
| 10 | `tests/s9_sheet_lossy_browser_probe.mjs` | `/tmp/s9_fixtures` 三份 fixture 缺席（倉外腳本產） | `exit 2` | 有損 .xlsx 開啟的瀏覽器面回歸 | 列白名單豁免（結構面已由 `s9_core_structural_probe` 經 `selfcheck:sheet` 進 CI） |
| 11 | `tests/u5_icon_probe.mjs` | 需要真瀏覽器＋人工判讀截圖 | 真樹實測 `RESULT: FAIL`（`#icon-protect` 溢框 4 項） | 圖示 glyph 溢框（**尚未修的產品缺陷**，見下方已知缺口） | 列白名單豁免，理由寫明是待修缺陷而非環境問題 |
| 12 | 探針共通的「端口佔用」降級（`s9_ui_label_lock_probe`、`qslides_zorder_probe`） | 偏好端口被佔 → 印 `[NOTE] … 已被佔用，跳過`，改用下一個 | 只是換端口（斷言仍執行）；但語意上印了「跳過」二字 | 若哪天只印「跳過」而沒換端口，就會整段靜默不跑 | 不改他人檔案。由 `gate_honesty_run.mjs` 的偵測口徑兜住：**「跳過」＋（未設／不存在／找不到／缺／無）的列一律入冊**，嚴格模式下算紅；純端口換號的 `[NOTE]` 不誤計（實測驗證） |
| 13 | `u5_icon_probe` 的 `skip-zero` 站點 | 站點在隱藏 tab（0×0） | 自行報「跳過(0x0 隱藏): N」且 `RESULT: PASS` | 隱藏面板裡的圖示從未被量測 | 不改他人檔案；該支目前列豁免（人工判讀工具），轉 CI 閘門時必須先把「實量數＝站點總數」寫成斷言（檔內註解已有此要求，尚未機械化） |

### 明確**不算**跳過（避免把缺口誤報成未執行）

- `wordui_u1_selfcheck.mjs` 的 aria-label 缺口、`u4_selfcheck.mjs` 的 Ribbon 入口缺口（`warnings`）：
  這些是**已執行**後回報的事實（PM 決策面），不是斷言沒跑。尾語仍照原樣列 `warnings`，
  不計入跳過數——否則 CI 嚴格模式會因為「功能還沒做」而紅，那是錯的訊號。
- `live-drift-check.mjs`（`npm run drift`）：無 `GH_TOKEN` 時印 `DISPATCH: 跳過` 且**已經** `exitCode=1`，
  本就是誠實實作，不動。它需要網路與憑證，依鐵律不得進 CI。

## 二、CI 覆蓋盤點（S9-E 前後）

CI 檔只有 `.github/workflows/deploy-pages.yml`（`build` → `deploy`）。

### 本輪補進 CI 的閘門（此前存在但從未被叫過）

| 閘門 | 此前狀態 | 現在 |
|---|---|---|
| `scripts/mf_selfcheck.mjs`（MF 五盞燈） | 本機綠燈，CI 與 npm script 都沒有 ⇒ 從不擋回歸 | `build` 必跑 job ＋ `npm run selfcheck:mf` |
| `scripts/e_celltext_dl_probe.mjs` | 未被叫過 | `build` 必跑 job |
| `tests/v7_fill_series_probe.mjs` | 未被叫過 | `build` 必跑 job |
| 21 支需瀏覽器的探針（`u4l/u5_caret_geometry/u5_mobile/u5_n_font/u5_fuzz/u4f_underline/u4c/u4g/u4h/u4j/u4k/u4f_table_overlay/qslides_drag/qslides_zorder/ruler/v7_bundle/s9_sheet_lossy/u5_caret_ink_align/u6_mac_ime/v10_mobile_office/u5_em_floor_caret`）＋ 觀察清單見下 | 只活在作者本機，且「起不來」時常靜默沿用別棵 worktree 的舊站 | `browser-gates` job，經 `scripts/gate_honesty_browser_gates.sh`（自起站＋內容指紋閘，見下） |
| （t_d42d4f30 更新）`u5_caret_ink_align` 已從觀察清單轉入必跑，實測 18 支必跑全綠 | 原觀察理由是「游標與墨跡偏位 6px」，查實為真缺陷非環境抖動（見下方殘留 4） | 修完轉 DEFAULT，並補第四防（探針站點指向審查） |
| （t_d4a2c47e 更新）`u6_mac_ime` 已從觀察清單轉入必跑，觀察清單歸零 | 舊歸因「CDP 逾時＝環境敏感型」實測不成立：真因是 worktree 缺 `vendor/pkg/` 引擎產物（`.gitignore` 產物，缺件即 ES module 圖載入必死，決定性必紅非抖動） | 探針補缺件自證燈（缺件 rc=1 點名真因，不 SKIP 假綠）；`npm run fetch:wasm` 補齊後 10/10 全綠轉 DEFAULT |
| `tests/qslides_core_compat_probe.mjs` | 缺核心倉就 `[SKIP] rc=0` | `browser-gates` job 以嚴格模式收錄（缺倉翻紅） |
| `tests/gate_honesty_contract_probe.mjs`（本輪新增）＋ `scripts/gate-coverage-check.mjs`（本輪新增） | — | `build` 必跑 job（自我審查：契約＋覆蓋） |

### 批次入口自身的假綠源（實測踩到，已寫成機械閘）

`scripts/gate_honesty_browser_gates.sh` 自己的「前提」也可能假：本機同時有別棵 worktree 的
殘留靜態站時，`node scripts/dev-server.mjs` 因 `EADDRINUSE` 直接死掉，但「有人在聽」就通過的
就緒檢查照樣綠 ⇒ 整批 14 支探針測的是**舊碼**（本次實測運氣好報回一堆紅；若舊碼剛好綠，
就是徹頭徹尾的假綠）。四道閘寫死在腳本裡：

1. 開跑前確認 `$PORT` 沒人聽，有人聽就 rc=1 並要求換端口（本腳本絕不沿用外部站）。
   實測：`PORT=8931` 被殘留 `python3 -m http.server` 佔用時，批次即刻 `BATCH_RC=1` 並點名端口。
2. 就緒檢查要求**自己的** server 進程還活著（`kill -0 $SRV`）＋ 它在聽 ＋ CDP 在聽，三者缺一不可。
3. 內容指紋：`curl $BASE/word.html | cksum` 必須等於本 worktree `cksum < word.html`，
   否則拒絕跑（這條是唯一能在「端口檢查被繞過」時兜住的閘）。
4. **探針站點指向審查（t_d42d4f30 補）**：上面三條只證明「**本腳本起的**站是本樹」，管不到
   個別探針自己去測誰——探針各有 `process.env.XXX_URL || 'http://127.0.0.1:8791/…'` 的
   外部預設，批次清單漏一條，那支就靜默去測 8791。實錄：`u5_ui_fuzz_probe` 讀 `FUZZ_URL`
   （清單從未有這條）→ 落到 8791 的**已刪除 worktree 殭屍站**（`word.html` 僅 9 bytes、
   `/vendor/pkg/quire_web_bg.wasm` 404）→ 引擎載入失敗、七盞燈全因
   `Cannot read properties of undefined` 空轉 rc=2，而批次同時印著「靜態站指紋核對通過」。
   閘：凡探針把 8791 寫成 URL 預設值，其讀取的每個 `*URL` 都必須由本批指向 `$BASE`，
   否則即刻 rc=1 並點名變數名。實錄驗證：把 `FUZZ_URL` 從 export 清單抽掉，批次立即翻紅
   並點名 `FUZZ_URL`；補回後該支 7/7 全綠。

### 為什麼 `browser-gates` 是獨立 job 且 `continue-on-error`

- **不是「跳過但綠」**：該 job 照跑、缺 Chrome／缺 fixture／CDP 起不來都是 rc=1 並留日誌。
- **為什麼不擋部署**：這批探針對環境敏感。本機實錄：`u5_ui_fuzz_probe` 在探針讀到外部站
  （見上第四防）時會整段空轉。把它釘成必跑，CI 會因環境抖動常駐紅燈，反而訓練大家無視
  紅燈——那是另一種不誠實。（`t_d42d4f30`／`t_d4a2c47e` 更正：此處原列的
  `u5_caret_ink_align_probe` 與 `u6_mac_ime_probe` **都不是**環境抖動——前者是真缺陷
  （游標用字型排版框而非墨跡框）、後者是前置缺件（worktree 缺 `vendor/pkg/` 引擎產物，
  缺件必紅非抖動），兩者已治癒轉 `DEFAULT_PROBES`，不再是本取捨的理由；WATCH 現為空。）
- **轉必跑的條件**：逐支在穩定環境連續綠之後移進 `build`，並同時拔掉 `continue-on-error`。
  觀察清單（`WATCH_PROBES`）的紅在 `QUIRE_GATE_STRICT=1` 下照樣讓整批 FAIL，不會永遠靜默。
- **為什麼另開 job**：瀏覽器環境問題不會淹沒「外殼結構考卷」的結論，也便於單獨升降這組閘門。

### 覆蓋的自我審查：`scripts/gate-coverage-check.mjs`

`npm run gate:coverage`。規則：

- 閘門清單 = `scripts/*_selfcheck.mjs ∪ scripts/*-check.mjs ∪ scripts|tests/*_probe.mjs ∪ tests/gate_honesty_*`。
- 「可達」分兩層，寬嚴不同（這是最容易做假綠的地方，所以逐條寫明）：
  - **CI 直接叫用**：檔名出現在 workflow，或出現在 workflow 叫用的 shell 批次入口
    （`gate_honesty_browser_gates.sh`）的探針清單裡。yml 註解裡「提到」檔名**不算**——
    實測過 `u4b` 的附註文字提到 `u5_icon_probe`，用裸檔名比對會把「只是被提到」誤判成
    「已被執行」，那正是本閘門要防的假綠。
  - **擴張一層**（被已叫用的考卷 `import`／spawn）：用更嚴的 `referencesExec()`——跳過註解行，
    且跳過 `readFileSync`／`readFile` 那類「把檔案當**資料**讀」的行。實測踩到兩條假綠源：
    `mf_selfcheck` 用 `readFileSync('scripts/live-drift-check.mjs')` 把 drift 腳本當斷言物件讀
    （查它有沒有列 `js/doc-formats.js`），那是讀檔不是執行；以及本閘門自己的豁免理由文字
    提到豁免檔，會把豁免項洗成「已可達」再被殭屍檢查反咬一口。
- 豁免要逐條附理由，且「已可達卻還列豁免」的殭屍項本身算紅（白名單不會慢慢變黑箱）。
  現行 4 條豁免：`u5_icon_probe`（人工判讀工具，且真樹實測紅）、`mf_corpus_probe`（本機路徑＋崩潰）、
  `s9_sheet_lossy_browser_probe`（需倉外 fixture）、`live-drift-check`（需網路與 GH_TOKEN，鐵律不得進 CI）。
- 未 commit 的檔案（在途卡片）點名但不計紅；一旦 commit，下一輪自動開始要求覆蓋。
  `GATE_COVERAGE_ASSUME_TRACKED=1` 可把這條寬限關閉（裸 tarball 同口徑）。
  本輪實測：預設口徑 `rc=0`（12 支在途點名）；`GATE_COVERAGE_ASSUME_TRACKED=1` 轉 `rc=1`
  並點名 6 支（`qsheet_s2/s3_selfcheck`、`qslides_zorder`、`s9_dialog/formula/sheet_dataloss_probe`）——
  這是「那些卡 commit 後必須補 CI 收錄」的到期通知，不是本卡的債。
- 鑑別力實測（對照臂，非註解宣稱）：把 `node scripts/mf_selfcheck.mjs` 從 workflow 拿掉 →
  `rc=1` 點名 `scripts/mf_selfcheck.mjs`；把已可達的 `wordui_u1_selfcheck.mjs` 塞進豁免表 →
  `rc=1` 報「殭屍豁免項」；把 `selfcheck:mf` 指向不存在的腳本 → `rc=1` 報「無 npm script」。

## 三、已知缺口（本輪**沒有**修好，如實記錄）

1. **真政府簡報語料仍然缺席**。`tests/gate_honesty_pptx_corpus.mjs` 頂替的是「有真 OOXML 封裝
   進 importer」這件事（實測：3 份產物皆通過自驗，且餵給 Rust `from_bytes` 亦 ok），
   它**不是**政府語料的髒邊界（巢狀群組、chart、SmartArt、佔位符分層）。編輯器倉與引擎倉
   `git ls-tree` 實測 `\.pptx$` 皆 0 筆，所以「真檔語料」這件事仍是缺口，需要一張帶授權語料的卡。
2. **`scripts/u5_icon_probe.mjs` 真樹實測紅**：`#icon-protect @tab-review`（4 個入口）bbox
   `24x34`/`12x17` 超出盒 `32x32`/`16x16`（溢框紅）。屬 sprite glyph 定義缺陷，本卡只記錄不動 js/。
3. **`tests/mf_corpus_probe.mjs` 在 Node 24 崩潰**：`convertToDocxBytes(TextEncoder().encode(html), 'x.html')`
   踩 `ERR_INVALID_ARG_TYPE`（同一函式在 `mf_selfcheck` 傳 Uint8Array 時正常）。是探針自己的傳參
   型別問題，屬 `doc-formats`／PM 範圍。
4. **`u5_caret_ink_align_probe` 偏位（已修，轉 DEFAULT 必跑）**：12pt 段游標頂緣比墨跡高 6px
   （3 段全紅）。真因不是環境抖動，也不是「本機 Chrome 拿不到 `actualBoundingBox`」——實錄
   同頁同款 font 串 `fba=19／aba=14`，值都在，只是 `_measureLineFontBox` 原本寫
   `Math.max(fontBoundingBoxAscent, actualBoundingBoxAscent, …)`，字型**排版框**恆大於
   **墨跡框**，`max` 系統性挑到排版框，U5-m 的墨跡錨定被自家 max 吃掉（三段偏差完全一致
   6/6/6 就是「尺錯」的指紋）。主尺改取同一次 `measureText` 的 `actualBoundingBox*`，
   高度另以 em 字級（同一個 `size_pt×scale`）為下限，使「頂緣貼墨跡」與「游標不短於字級」
   兩個契約同時由幾何成立。雙態實錄：桌面 dTop 6→1、手機 fit-width 2.2→0。
5. **`u6_mac_ime_probe` 的 CDP 穩健性（已查明並治癒，t_d4a2c47e）**：舊實錄「CDP 逾時:
   Runtime.enable 在其他 Chrome 在跑時重現」的歸因不成立——實測同指紋必紅（0.7 秒即死）
   發生在新建 worktree，真因是缺 `vendor/pkg/` 引擎產物（`.gitignore` 產物）導致 ES module
   圖載入失敗、`window.QWordShell` 從未掛上。探針已補「前置缺件自證燈」（缺件 rc=1 點名
   真因與 `npm run fetch:wasm` 修法，不 SKIP 假綠），補齊後 10/10 rc=0，轉 `DEFAULT_PROBES`。
   日後 u6 型紅先查該 worktree 的 `vendor/pkg` 是否就緒，別再懷疑探針或 CDP。
6. **`tests/s9_ui_label_lock_probe.mjs` 在交付中途**：曾實錄 crash（`results is not defined`），
   稍後同一檔案實測 `PASS`（89 條斷言）——同一工作樹上的在途改動。本卡未碰該檔。
7. **`mf_selfcheck` 燈 1 的語料仍是本機路徑自動偵測**：CI 走引擎倉 `corpus-doc/ext`（12 份 .doc，
   已實測燈 1 綠）。若引擎倉搬家該目錄，燈 1 會紅——這是對的失敗方式，但需知悉耦合存在。
