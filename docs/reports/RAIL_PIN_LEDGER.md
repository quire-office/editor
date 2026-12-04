# RAIL_PIN_LEDGER — t_ff2e1c51 應用切換欄真正釘住（桌面 sticky 滿高 dvh＋手機底部列 dvh＋safe-area，五頁一致）

- **物件**：分支 `fix/rail-pin`（base `b7036af`，HEAD `b2a25d1`，零 push）
- **環境**：WSL、`CHROME_BIN=/usr/bin/google-chrome`（headless=new）、自起站 serve 本 worktree（指紋＝`css/m365-shell.css` 逐 bytes）
- **時間**：2026-12-04（CST）

## 〇、判定
**交付完成**：桌面五頁 computed 一致釘左側滿高（sticky＋top:0＋100dvh），手機五頁底部列 hotfix 斷言零降標＋safe-area 真接線，探針 19/19 綠；先紅實錄 16/19；BUGGY 雙臂 rc=1；全套瀏覽器閘門 29 支（含本卡新探針）strict 全綠。

## 一、定案與理由（PM 定案照做＋一處考題逼出的擴充）

1. **桌面（≥769px）`.m365-rail` 基底改 `position:sticky; top:0; height:100dvh`，移除 `m365-scroll-page` 依賴**。
   理由：M365 慣例側欄是應用級常駐導航，與頁面是否文件滾動無關；舊實現在 `.m365-scroll-page` 變體上分岔（index／templates 有 sticky、三套件沒有），正是用戶實測「側邊欄沒有 fixed」的直接根因（PM 已查實三頁 computed=static）。`--m365-rail-w:60px` 與 `.m365-rail-item` 幾何零改動（探針鎖寬=60）。
2. **手機（≤768px）底部列維持 `position:fixed; bottom:0` 橫排**，高度錨定全部 `100dvh`＋列高與主區預留補 `env(safe-area-inset-bottom)`。
   理由：hotfix 已上線行為零退化（hf_rail_mobile_probe 門檻原樣沿用、其檔未動）；`100vh` 在真機網址列／工具列收合時恆比可視高大，底部列會被蓋住——用戶手機端「簡略／被蓋」的根因。列高採 `calc(var(--m365-mobile-bar-h) + env(safe-area-inset-bottom, 0px))` 而非只加 padding：全域 `box-sizing:border-box` 下若只把安全區吃進 padding，34px 安全區會把 46px 項目壓扁（實測 46→12），安全區必須**加在列高上**。
3. **鍵盤／網址列縮高路徑**：探針以視埠 844→600 做機械等價驗證，列仍完整錨底、不超出視埠；未加 transition（無需，且避開白閃／暗色閃鐵律）。
4. **卡面之外的擴充（考題逼出的第二個真缺陷）**：`.m365-scroll-page` 變體補 `overflow-y:visible`。
   理由：基底 `.m365-shell` 是 `overflow:hidden`，變體過往只覆蓋 `overflow-x:clip` ⇒ `overflow-y` 繼承 `hidden` ⇒ **外殼 div 自己變成巢狀滾動容器**。sticky 的 scrollport 變成這個永不捲動的外殼，index（shell 是 div）的文件一捲，整條側欄跟著捲走（實錄 `railTop=-400`）。templates（shell 是 body，overflow 傳播至 viewport）倖免——同一段 CSS 兩頁行為分岔，證明「釘住語意」必須逐頁實測而非抽查宣告。PM 定案未涵蓋此項，但它不改變任何形態細節（純 bugfix），若用戶要改向仍可只調 CSS。

## 二、五頁雙態 computed 值表（本樹修復後，探針實錄）

### 桌面（sticky 語意＝滾動後 railTop 仍 0；寬鎖 60＝`--m365-rail-w`）

| 頁面 | 1440×900 | 1280×800 | 滾 400px 後 railTop |
|---|---|---|---|
| index.html | sticky / top=0px / 高=900==innerH / 寬=60 / column | sticky / 高=800==innerH / 寬=60 / column | 0（forced 地板，外殼撐高） |
| word.html | sticky / top=0px / 高=900==innerH / 寬=60 / column | sticky / 高=800==innerH / 寬=60 / column | 0（internal workspace） |
| sheet.html | sticky / top=0px / 高=900==innerH / 寬=60 / column | sticky / 高=800==innerH / 寬=60 / column | 0（internal workspace） |
| slides.html | sticky / top=0px / 高=900==innerH / 寬=60 / column | sticky / 高=800==innerH / 寬=60 / column | 0（internal，捲幅 23px 為該頁可捲上限） |
| templates.html | sticky / top=0px / 高=900==innerH / 寬=60 / column | sticky / 高=800==innerH / 寬=60 / column | 0（document 真捲動） |

（index 桌面態內容不足一屏，探針把 `.m365-scroll-page` 外殼撐高 100vh+500px 造出真捲動——地板加在 sticky 容納塊上；static 臂在此地板下必然露頂，BUGGY 臂①實錄 templates `railTop=-400` 即其證明。）

### 手機 390×844（五頁全同，hotfix 門檻零降標）

| 指標 | 實錄（五頁一致） | 判定 |
|---|---|---|
| position | fixed | ✓（hf 同口徑） |
| \|rect.bottom − innerHeight\| | 0（844/844） | ✓ ≤2（卡面門檻，比 hf 的 ≤3 更嚴） |
| flex-direction | row | ✓（杜絕直排損毀） |
| 列高（無安全區） | 56px | ✓ 32..<120（hotfix 原值） |
| 注入 safe-area 34px 後 | padding-bottom 4→38、列高 56→90（+34）、bottom 仍=844 | ✓ env() 真接線（CDP `Emulation.setSafeAreaInsetsOverride`，非字串掃描） |
| 縮高 600（鍵盤／網址列機械等價） | bottom=600/600、列未超出視埠 | ✓ 不被頂出 |
| console.error／未捕獲例外 | 0 | ✓ |

### dvh 靜態鎖（headless 實測恆 vh==dvh，功能臂造不出網址列收合落差，dvh 半邊以實際伺服的 CSS 為鎖）

| 檔 | 斷言 | 結果 |
|---|---|---|
| css/m365-shell.css | `.m365-rail` 基底含 `position:sticky`＋`100dvh`；手機段含 `env(safe-area-inset-bottom)` | ✓ |
| css/style.css | 手機段含 `100dvh`（比照 slides.css:769，比照寫法補上） | ✓ |
| css/sheet.css | 手機段含 `100dvh`（同上） | ✓ |
| css/slides.css | 手機段含 `100dvh`（既有） | ✓ |

## 三、先紅實錄（修復前 HEAD 對照樹，RAIL_PIN_ROOT 指向 `git archive HEAD` 複製樹）

`rail_pin_probe：FAIL（16/19 紅）` rc=1，紅燈逐條對位根因：

- 桌面 word／sheet／slides × 雙視埠：**position=static、top=auto**（用戶回報的直接根因，PM 查實值原樣還原）。
- 桌面 index × 雙視埠：**滾 400px 後 railTop=-400**（本卡考題新揪出的 overflow-y 繼承缺陷；修復前連「有 sticky 宣告」的 index 都不是真釘住）。
- 手機五頁：**注入 34px 安全區後列高 56→56**（safe-area 未進列高，真機底部列被手勢列蓋住的根因）。
- C 靜態鎖：m365-shell.css（缺 sticky／缺 100dvh／手機段缺 dvh）、style.css、sheet.css 紅；slides.css 綠（既有 dvh，與 PM 查實一致）。

## 四、BUGGY 對照臂（`scripts/rail_pin_buggy_replay.sh`，複製樹真改 CSS，不動本樹）

| 臂 | 注入 | 探針結果 | rc |
|---|---|---|---|
| ① desktop | `.m365-rail` 基底摘除 position/top/height（回 static） | FAIL（11/19 紅：五頁×雙視埠 position=static；templates 滾 400px railTop=-400；C 鎖紅） | **1** |
| ② mobile | 手機段 dvh→vh＋抽掉 `env(safe-area-inset-bottom)`（四檔手機段） | FAIL（7/19 紅：五頁 safe-area 斷言紅；C 鎖 m365-shell＋slides 紅） | **1** |

兩臂皆非 0＝考題具鑑別力（`rail_pin BUGGY 覆核：PASS`），非假綠。

## 五、改前後截圖（同機同埠同指紋站；assets/rail-pin/）

| 檔 | 狀態 | 肉眼判定 |
|---|---|---|
| `before_index-1440_scroll400.png` | 修復前，index 捲 400px | **側欄整條捲走**：頂部標頭列消失、左側只剩「模板」鈕懸在半屏（railTop=-400 的圖證） |
| `after_index-1440_scroll400.png` | 修復後，同視埠同捲幅 | 標頭列＋側欄五鈕（首頁/文件/試算表/簡報/模板）全部釘住原位（railTop=0） |
| `before_word-1440.png` / `after_word-1440.png` | word 桌面（未捲動態） | 兩圖逐 bytes 相同（md5 一致）——三套件外殼不滾，修復前後視覺零變化，側欄視覺零副作用的機械證明 |
| `before_word-390_safearea34.png` | 手機＋注入 34px 安全區 | 列高仍 56px，五鈕標籤貼死底緣、無安全區留白（真機上此區會被手勢列蓋住） |
| `after_word-390_safearea34.png` | 同上 | 列高 90px，標籤上方內容完整、下方留 34px 安全帶，選中紅指示條不裁切 |

## 六、閘門清單（全實跑，非宣稱）

| 閘門 | 結果 |
|---|---|
| `tests/rail_pin_probe.mjs`（本卡新探針） | rc=0（19/19 綠） |
| `bash scripts/gate_honesty_browser_gates.sh`（QUIRE_GATE_STRICT=1，PORT=8912/CDP=9412 自起站＋指紋核對） | rc=0（**29 支必跑全綠**：既有 28 支零退化＋本卡 rail_pin_probe；`hf_rail_mobile_probe` 斷言與門檻數字原樣未動且照綠） |
| `bash scripts/rail_pin_buggy_replay.sh` | rc=0（兩臂皆 rc=1） |
| `npm run gate:coverage` | rc=0（58 閘門，新探針經 DEFAULT_PROBES 掛載可達，零缺口零殭屍豁免） |
| `npm run cache-skew` / `check:deploy-manifest` / `gate:honesty` | rc=0 ×3 |
| 繁中 opencc s2t（`b7036af..HEAD` 全量新增行逐字比對） | 初掃命中 4 字（制/会/让/种，皆本卡註解手滑），改正後 **0 違規**（commit `b2a25d1`） |

## 七、鐵律遵查

只在 `.worktrees/rail-pin` 動工；`js/ui-dialog.js` 零改動；`gate_honesty_browser_gates.sh` 僅 DEFAULT_PROBES 掛載一行；`hf_rail_mobile_probe` 檔零 diff；零 push／reset；三筆里程碑 commit 繁中（ADT109119 署名）：`34755cc` 主修復 → `71773f1` scroll-page overflow-y 真缺陷 → `b2a25d1` 註解繁中改正。

## 八、殘留／給下游

- 手機真機（iOS Safari／Chrome Android）的 dvh 網址列收合動態仍是探針無法覆寫的盲區（headless 恆 vh==dvh）；本卡以「伺服 CSS 靜態鎖＋縮高機械等價＋safe-area 注入功能鎖」三層圍堵，最終建議 PM 請用戶真機走一遍收合／彈鍵盤兩個手勢。
- `slides.html` 內部捲幅僅 23px（該頁 800px 視埠下工作區幾乎不溢出），釘住斷言在此頁的滾動幅度天然小；1440 視埠為 0px 可捲，屬頁面特性非探針缺陷。
