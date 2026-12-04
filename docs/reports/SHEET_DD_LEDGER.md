# SHEET_DD_LEDGER — 試算表 Ribbon 字體家族下拉總帳

- 分支：`feat/sheet-dropdowns`
- 程式實作 commit：`752f9be feat(sheet)：Ribbon 新增字體家族下拉與 format.fontFamily 命令`
- 本卡範圍：純前端外殼；未改 Rust、未碰 `~/projects/quire`、未改 `js/ui-dialog.js`。
- 既有探針斷言與門檻：零改動。
- `scripts/gate_honesty_browser_gates.sh`：僅在 `DEFAULT_PROBES` 清單末端加掛 `sheet_dropdown_probe`，其餘零變動。

## 1. 控件 ↔ 命令 ↔ model ↔ 序列化對照

| 層級 | 位置／識別 | 實際內容 |
|---|---|---|
| Ribbon 控件 | `sheet.html` `#sel-fontfamily` | 原生 `<select class="qs-select qs-select-font" aria-label="字體">` |
| 首項語意 | `option[value=""]` | 「預設（不覆寫）」；未設定字體時回填此項 |
| 選項來源 | 專案既有字型堆疊（`css/sheet.css --qs-font`、`css/style.css --qw-font-family`、`word.html` 字型選單） | 微軟正黑體、新細明體、標楷體、思源黑體（Noto Sans TC）、Arial、Calibri、Times New Roman |
| UI 事件 | `js/qsheet-ui.js` `sel-fontfamily` change | `core.onCommand('format.fontFamily', e.target.value)` |
| 命令匯流排 | `js/qsheet-core.js` `onCommand` | `format.fontFamily`；空字串代表「不覆寫」 |
| model 欄位 | `cell.style.fontFamily` | 字串（例如 `DFKai-SB`）；不覆寫時移除該欄 |
| 唯讀紅線 | `MUTATING_CMDS` | 已納入 `format.fontFamily`，降級唯讀檔不得寫入 |
| DOM 渲染 | `js/qsheet-ui.js` `renderGrid()` | `td.style.fontFamily = sty.fontFamily` |
| 狀態回填 | `js/qsheet-ui.js` `renderChrome()` | 錨定儲存格有字體則回填；否則回到首項 `value=""` |
| `.xlsx` 匯出 | `js/qsheet-xlsx.js` `exportXlsxBytes()` | `xl/styles.xml` 的 `<font><name val="…"/></font>` |
| `.xlsx` 匯入 | `js/qsheet-xlsx.js` `parseStylesXml()` | 讀回 `<name val="…"/>` → `style.fontFamily` |

寬度：`.qs-select-font { width: 118px; }`，貼近原本字型提示 pill 的 112px，也與 `sel-numfmt` 的 114px 窄欄慣例同級。實測 1280 桌面與 390 手機抽屜態 `pageOverflow=0px`、列高 22px，未折行。

## 2. 探針雙態 rc 實錄

新探針：`tests/sheet_dropdown_probe.mjs`（自起靜態站＋自起 headless Chrome，支援 `SHEET_DD_URL`／`SHEET_DD_ROOT`／`SHEET_DD_HTTP_PORT`／`SHEET_DD_CDP_PORT`／`CHROME_BIN`；對照臂用 `SHEET_DD_BUGGY=1|2` 自動 `git archive HEAD` 到暫存樹再改單點）。

| 臂 | 指令 | 結果 | rc |
|---|---|---|---|
| 正常態（本樹） | `CHROME_BIN=/usr/bin/google-chrome node tests/sheet_dropdown_probe.mjs` | 11/11 綠 | **0** |
| BUGGY 1：移除 change 監聽 | `SHEET_DD_BUGGY=1 node tests/sheet_dropdown_probe.mjs` | 6/11 綠；D4 命令派發、D5 model、D6/D7 序列化、D8 回填全紅 | **1** |
| BUGGY 2：回填恆寫首項 | `SHEET_DD_BUGGY=2 node tests/sheet_dropdown_probe.mjs` | 10/11 綠；D8 回填鎖紅（value 恆為空字串） | **1** |

正常態 11 盞燈：

1. D1 `#sel-fontfamily` 存在、原生 select、8 個選項、首項「預設（不覆寫）」。
2. D2 六個指定常見字體選項齊備。
3. D3 Ribbon 內 4 個 select 全有非空 `aria-label`（漏一個即紅）。
4. D4 change 確實派發 `format.fontFamily`，payload=`DFKai-SB`。
5. D5 `cell.style.fontFamily` 與 `td.style.fontFamily` 都寫入 `DFKai-SB`。
6. D6 匯出 `.xlsx` 產物的 `xl/styles.xml` 內找到 `<name val="DFKai-SB"/>`。
7. D7 把匯出 bytes 交給 `importXlsxBytes()` 可讀回 `fontFamily=DFKai-SB`。
8. D8 選取回填：`DFKai-SB → Arial → 不覆寫（value=""）` 逐段正確。
9. D9 1280 桌面版位正常。
10. D10 390 手機抽屜態版位正常。
11. D11 全程零未捕獲頁面例外。

## 3. 閘門 rc 實錄

| 閘門 | rc | 備註 |
|---|---:|---|
| `node --check`（`qsheet-ui.js`、`qsheet-core.js`、`qsheet-xlsx.js`、新探針） | 0 | 語法檢查全過 |
| 新探針正常態 | 0 | 11/11 綠 |
| 新探針 BUGGY 1 | 1 | 命令派發／序列化／回填鏈全紅 |
| 新探針 BUGGY 2 | 1 | 只有回填鎖紅，證明該臂不是靠其他燈湊紅 |
| `npm run cache-skew` | 0 | 無靜態具名跨檔匯入 |
| `npm run check:deploy-manifest` | 0 | 本卡無新增執行時檔，清單不需擴充 |
| `npm run gate:coverage` | 0 | 新探針掛入 `DEFAULT_PROBES` 後可達 |
| 相鄰探針子集（`v10_mobile_office_probe`、`s9_sheet_lossy_browser_probe`、`sheet_dropdown_probe`） | 0 | 3/3 全綠 |
| 全批 `bash scripts/gate_honesty_browser_gates.sh`（`QUIRE_GATE_STRICT=1`） | 0 | 29/29 支必跑全綠、0 紅、0 跳過 |

補充：跑全批前本 worktree 的 `vendor/pkg` 為空，`v10_mobile_office_probe` 的 Docs 臂曾因引擎缺件紅；執行 `npm run fetch:wasm` 補齊 release 資產（sha256 相符）後轉綠。此為本倉已知前置條件，非本卡回歸。

## 4. 渲染支援範圍實查結論

- **model 已寫入**：`cell.style.fontFamily` 確實落下命令 payload，`format.fontFamily` 也納入唯讀變更命令清單。
- **DOM 表格實際套用**：`renderGrid()` 對儲存格 `td` 設定 `font-family`，探針以 `td.style.fontFamily=DFKai-SB` 實測通過。這是本試算表目前的所見即所得層（DOM `<table>`，不是 canvas）。
- **`.xlsx` 往返實際保留**：本 repo 的試算表匯出／匯入實際走 `js/qsheet-xlsx.js`，不是 `quire-core` 的 Rust 路徑；本次已同步補上該 JS 序列化層，探針從匯出產物 `xl/styles.xml` 與 `importXlsxBytes()` 兩層取證。上游 `FontModel.name` 的 Rust 支援本卡未呼叫，也不需改。
- **實際字形顯示範圍**：只保證要求瀏覽器使用該字體家族；本殼**未內嵌字型檔**（查無 webfont／字型資產載入機制），實際字形由作業系統已安裝字型與瀏覽器 fallback 決定。測試機 `document.fonts.check()` 對 7 個列舉字體皆回 true，但這只代表瀏覽器認為家族可用，**不保證跨機、逐字圖形一致**。
- **查無實據項**：查無「所有使用者作業系統都具備上述字型」的證據；查無字型內嵌或子集化機制；查無 canvas 渲染路徑套用此字體家族的證據（本試算表不以此路徑渲染）。以上一律不以「已生效」表述。

## 5. 刻意沒做的事與原因

- 沒改 Rust／沒碰 `~/projects/quire`：任務明定純前端，且外殼實際序列化路徑是 JS。
- 沒改 `js/ui-dialog.js`：全站自訂對話框紅線；本卡沒有需要彈窗的流程。
- 沒改既有探針斷言／門檻：遵守紅線，未以任何降標方式讓閘門轉綠。
- 沒新增部署清單項目：本卡只改既有執行時檔（`sheet.html`／`css/sheet.css`／`js/*.js`），新探針與報告不屬部署執行時檔，故 `check-deploy-manifest` 無需同步。
- 沒把字體家族加入 ODS／CSV／HTML 匯出：ODS 匯出器目前本來就沒有樣式序列化，CSV／HTML 也不是保留樣式的格式；本卡只針對任務要求的 `.xlsx` 與 model／DOM 路徑補齊。
- 沒在手機拇指列新增字體快捷：任務只要求 Ribbon 字型群組；手機經抽屜開啟 Ribbon 即可使用同一控件。
