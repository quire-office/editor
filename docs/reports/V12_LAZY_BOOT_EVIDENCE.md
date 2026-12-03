# v12 開機載入面減重 — 實作與 A/B 實錄（t_00bdaf2b）

## 存在理由

V12④ 裁決查明：dispatcher 4G worker cgroup 下 `u6_mac_ime_probe` 於 DPR=2 重載期
renderer OOM-crash；RSS **穩定態**與 main 逐輪相同＝無洩漏，紅因是**開機即載入**
`template-registry`（1143 行）＋ components 四元件＋ embed 協定橋的**載入瞬時峰值**。
12G／無上限態全綠、GitHub runner 無此上限 ⇒ 非阻塞缺陷。

本卡以**使用者價值**立卡（PM 已否決「為探針綠而做」）：行動裝置／低記憶體環境同樣
吃這個開機峰值，開機零承載對他們是真實收益，不是 CI 裝飾。

## 改了什麼

| 檔 | 動作 |
|---|---|
| `js/deferred-loader.js`（新） | 延遲模組登記表＋載入器。未就緒同步取用擲 `QuireModuleNotReadyError`（`code=MODULE_NOT_READY`）、未知 key 擲 `MODULE_UNKNOWN_KEY`（不變永遠 pending）、失敗保留原因＋派 `quire-deferred-load-error`＋可重試。 |
| `js/components/boot-chrome.js`（新） | 開機只同步承載「畫面一定看得到」的共用殼（`quire-rail`／`quire-logo`）＋`markEmbeddedDocument()`。 |
| `js/qword-ui.js`／`qsheet-ui.js`／`qslides-ui.js` | 三頁同構改造：`template-registry`／`design-tools`（模板圖庫）／`embed-bridge` 改 `defineDeferredModule`。設計頁籤**真的被切到**才載入圖庫；協定橋只在 `?embed=1` 載入。 |
| `js/recent-store.js` | 頂部 `import * as tplRegistry` 是 registry 進入**所有**編輯器頁開機圖的隱形通道，改為在 `saveTemplate` 的「自訂 id 不得蓋內建」驗證點才動態 import。該驗證**必經**：載入失敗即 reject，絕不降級成「跳過驗證照樣寫入」。 |
| `scripts/gate_honesty_browser_gates.sh` | `v12_lazy_boot_probe`＋`v12_boot_rss_probe` 入 DEFAULT（含 `V12_LAZY_URL` 指向自起站）。 |
| `.github/workflows/deploy-pages.yml` | 部署清單補 `js/deferred-loader.js`＋`js/components/boot-chrome.js`（`check-deploy-manifest` 曾紅——它抓到新增兩檔未進清單）。 |

時序約定（**不是清理項**）：`markEmbeddedDocument()` 從 `components/index.js` 求值期
移到各 UI 模組求值期呼叫，仍在 `DOMContentLoaded` 繪出側欄**之前**同步生效。CSS 靠
`html.is-embedded` 收起側欄，晚一步嵌入 iframe 就會閃一下側欄——`v12_embed_probe`
的 E3a 量的正是這個子頁，實錄未見閃爍。協定橋實作一字未動。

## 新探針

### `tests/v12_lazy_boot_probe.mjs`（13 盞，延遲載入契約鎖）

| 臂 | 結果 | 意義 |
|---|---|---|
| 綠臂（改後樹） | 13/13 rc=0 | — |
| 對照臂（改前樹 base） | 5/13，**8 盞紅** | 燈1 抓到開機就拉 registry/gallery/橋；燈3/4/5/5b/5c/5d 全紅（`QuireDeferred` 不存在＝`{missing:true}`）；燈7 嵌入橋未載入 |
| BUGGY `eager` | 燈1 紅 | 0 隻延遲模組 → 反判成立 |
| BUGGY `silent` | 燈3 紅 | 未就緒回 undefined 被抓 |

卡面要求的**負向斷言**在燈3：延遲模組未就緒時同步取用必擲具名
`QuireModuleNotReadyError`（`code=MODULE_NOT_READY`）且 `isTypeError === false`。
燈4 未知 key 必紅（不變永遠 pending）。燈5 失敗保留原因＋派事件＋可重試。

一盞燈曾**無鑑別力**並已修正：燈6b 原判「點擊後總數 > 0」在兩臂都綠（改前樹開機就
載完，總數也 > 0）→ 改成**時序判準**（點擊前 0 隻、點擊後才抓），改前樹現在紅。

### `tests/v12_boot_rss_probe.mjs`（5 盞，A/B 量具）

量三個東西：OS 整棵 Chrome 程序樹 ΔRSS（主判據）、JS heap 峰值（`Runtime.getHeapUsage`）、
開機實際抓取的 `.js` 支數與位元組（確定性判據）。每輪全新 Chrome＋全新 temp profile
（真冷載入）、兩臂**交錯執行**（機器溫漂均等）、峰值減同輪基線（扣掉 Chrome 常駐成本）、
`--disable-extensions`＋`--renderer-process-limit=1`（擴充 renderer 憑空 +500MB 且抖動）。

**量具實錄（不靜默降標）**：卡面點名的 CDP `Performance.getMetrics` 在本機
Chrome 158.0.8127.36 **導覽後恆回 `metrics: []`**（`Performance.enable` 回成功但取不到
值；about:blank 階段有值、一導覽就空，導覽後 re-enable 也救不回來）。若把 0 當成
「峰值 0 kB」就是一張永遠綠的假考卷，故主判據改 OS ΔRSS、JS heap 改 `getHeapUsage`，
CDP 值照樣取樣入檔並由 **M1b** 把「回空清單」這件事印進證據。

### 本輪修掉的四個**探針側**缺陷（都是自家新檔，非既有斷言）

1. **M4 在 A/B 模式永遠紅**：原判對**每一臂**套位元組上限，而第一臂依本探針自己的
   A/B 慣例是「改前參考樹」——它的存在理由就是證明改前的載入面。拿登記上限封它等於
   把量具判死，結局一定是有人調高 env 上限混綠（正是本倉點名的降標路徑）。改成
   **第一臂免封但照報數、其餘臂照封**。鑑別力實錄（T2）：單臂態把改前樹喂進去
   → M4 照紅（644,458 bytes＋六檔回到同步承載），牙還在。
2. **黑名單未分頁 ⇒ 假紅**：`ui-dialog.js` 在 word／slides 是經 `components/index.js`
   桶檔被動拖進來（＝本卡要移出的），但在 sheet.html 是 `qsheet-ui.js` **直接** import
   的真實開機相依（S9-F 對話框，11 處呼叫點）。同一張表套三頁會把「sheet 開機載入它」
   這種與本卡無關的既有事實當回歸。改成**按頁面分別登記**。
3. **M3 多頁錯配**：`summary.arms` 是「臂×頁」展開的二層產物，原實作照索引取
   `arms[0]`/`arms[1]`，三頁態會把 A/word 對上 A/sheet（峰值差 3 倍），差值表是純垃圾。
   改成**逐頁配對**。
4. **單臂態缺件即紅**：`V12_RSS_ARMS` 未給時量本樹，判據由 M2 上限＋M4 封頂承擔
   （皆為寫死在源碼的**登記值**，env 覆寫成非正數＝缺件照紅），CI 零 env 可跑。

## A/B 數據

### 開機載入面（確定性判據 — 主證據）

同一棵樹每次都一樣，延遲載入被改回同步時它立刻跳上去。

| 頁面 | 改前 | 改後 | Δ |
|---|---|---|---|
| word.html | 16 支 / 644,458 B | **11 支 / 534,886 B** | **−5 支 / −109,572 B（−17.0%）** |
| sheet.html | 14 支 / 448,567 B | **10 支 / 362,248 B** | **−4 支 / −86,319 B（−19.2%）** |
| slides.html | 13 支 / 315,465 B | **8 支 / 203,963 B** | **−5 支 / −111,502 B（−35.3%）** |
| 三頁合計 | 1,408,490 B | **1,101,097 B** | **−307,393 B（−21.8%）** |

開機模組圖差集（機械證據，逐輪相同）：

- 僅改前臂載入（＝移出的）：`components/index.js`、`template-registry.js`、
  `components/quire-embed-bridge.js`、`components/quire-storage-bar.js`、
  `components/quire-template-gallery.js`、`components/quire-embed.js`、`ui-dialog.js`
- 僅改後臂新增：`components/boot-chrome.js`（3.1 kB）、`deferred-loader.js`（8.5 kB）

### 峰值 RSS（幅度旁證 — 判據本身有噪）

word.html，DPR=2，冷載入，交錯執行。四批累計 n=15/臂：

| 口徑 | 改前 A | 改後 B | Δ |
|---|---|---|---|
| 全樣本中位 | 214,592 kB | 212,440 kB | **−2,152 kB（−1.0%）** |
| 去離群中位¹ | 214,396 kB | 212,020 kB | **−2,376 kB（−1.1%）** |
| 全樣本 stdev | 13,891 kB | 18,153 kB | — |
| JS heap 峰值中位 | 1,950 kB | 1,827 kB | **−123 kB（−6.3%）** |

¹ 離群定義：> 兩臂中位較大者＋8%（即 > 229,435 kB）。**離群值不刪**，兩套都報。

離群落點（這是「RSS 判據有噪」的直接證據）：改前臂 2 筆（252,560／254,700）、
改後臂 3 筆（251,180／253,532／260,756）——**兩臂都會中**，幅度都是 +40 MB 級，
故它是環境噪而非改動效應。同輪配對差 15 筆：中位 −1,996 kB，負號 11/15；
JS heap 配對差 15 筆**全負**（−123～−138 kB）。

**誠實結論**：

- JS heap 峰值 −123 kB：**15/15 配對全負，可視為確定性幅度**（少了那幾支模組的
  V8 解析／編譯與物件配置）。
- OS ΔRSS：去離群後 B 最大值 214,440 kB 仍 ≥ A 最小值 212,356 kB ⇒ **兩臂區間重疊**。
  所以**只講區間，不講點值**：減重對整棵程序樹峰值的影響落在 **−2.4 MB 級、
  約 −1%（區間 −0.3% ～ −1.2%，n=15）**，比判據自身噪聲（極差 42 MB）小一個級距，
  無法宣稱精確降幅。要收窄得把 n 拉到 40＋或上容器化定頻環境。
- 因此「減重有效」的主證據落在**確定性**的開機載入面（位元組數，逐輪完全相同），
  RSS 只當幅度旁證。這是量具實測後的結論，不是先選好再找數據。

### 逐頁 ΔRSS（兩臂態，n=2／頁；噪聲大，僅入檔不宣稱幅度）

AB5 批（三頁兩臂）：word **+17,736 kB**、sheet −2,646 kB（−2.2%）、slides
**+17,700 kB**。word／slides 那兩筆正是 +40 MB 級離群家族（同輪基線正常、峰值被推高），
所以這批的 word/slides 差值**不可**拿來講方向。T1 批（單頁 n=2）：word −662 kB。
這些數字的用途是證明量具在三頁上都真的量到東西（M1：renderer 進程找到、
取樣 ≥66 次、ΔRSS 為正），不是用來講每頁降幅。

## 閘門實錄

- `gate_honesty_browser_gates.sh` STRICT 全批：**30 支 DEFAULT 全綠、0 紅、0 跳過**
  （含三項 v12 探針、u6、v10、新掛的 lazy_boot＋boot_rss）。第一輪跑完後又改了
  RSS 探針，故重跑第二輪確認。
- Node selfcheck 家族 STRICT（補齊 `QUIRE_ENGINE_REPO` 與 `QUIRE_GOV_PPTX_DIR` 前提）：
  u1／u2／u3／u4／u4b／u4d／u4e／qsheet s1／s2／s3／slides p1／MF 全 PASS、零跳過。
  標籤鎖經 `qsheet_s1_selfcheck` 的 S9-D 臂跑，69 顆總數鎖在綠。
- `cache-skew-check`／`check-deploy-manifest`／`gate-coverage-check` PASS。
- 繁中純度：`scan_s2t.py` 對本卡全部新增檔 **CLEAN**。曾抓到 6 處真洩漏，逐字查
  codepoint 確認屬簡體後才改（不靠視覺輸入）：`qword-ui.js` 註解的「記X」1 處
  （U+4F53，應 U+9AD4）、`deferred-loader.js` 錯誤訊息的「看得X」1 處（U+89C1，
  應 U+898B）、`v12_boot_rss_probe.mjs` 註解 4 處（U+6811→U+6A39、U+6805→U+67F5、
  U+5C42→U+5C64、U+58F0→U+8072）；修正後重掃歸零，`git diff` 新增行另掃一輪同
  CLEAN。整檔掃描另有 4 處命中經 `git blame` 屬上游既有行，按口徑**留帳不隨本輪改**
  （把無關歷史行拖進本卡 diff 面會擴大審查範圍）：`qword-ui.js` 的 U+6052／U+753B
  （66aaf527）、`qslides-ui.js` 兩行簡體註解（e75d0848）。掃描另報的「出口」兩處
  （1304／3297，dd3efc95）要 U+51FA→U+9F63，屬 s2t 對標準正體的**過度轉換誤報**——
  「出口」正體就是 U+51FA，不改。

## 證據檔位置

`evidence/` 依本倉 `.gitignore` 第 6 行不入倉（既有慣例：探針證據 JSON 走探針自己的
`OUT_DIR`，報告只摘判讀要的數，見 `docs/reports/V12_PROBE_EVIDENCE.md` 同一口徑）。
入倉的是：本報告＋`docs/reports/v12-lazy-boot/ab_stats.py`（本報告統計口的可重跑
彙整器：`python3 ab_stats.py <evidence-boot-rss.json>…`，印分臂中位／極差／stdev／
離群判定／同輪配對差／分離度判定／逐頁開機面）。原始逐輪實錄留在各批
`V12_RSS_OUT`（本次：`scratch/v12rss/{ab1,ab2,ab3,t1,t2,ab5}/evidence-boot-rss.json`）
與閘門日誌 `gate1.log`／`gate2.log`。下方附表為本報告結論所據的**全樣本逐輪實錄**
（不是節錄），讓報告獨立可核。

### 附表：word.html 全樣本逐輪實錄（n=15/臂，交錯執行）

| 輪 | 批 | A 改前 ΔRSS | B 改後 ΔRSS | A heap | B heap | A .js | B .js |
|---|---|---|---|---|---|---|---|
| 1 | ab1 | 215,076 | 208,360 | 1,954 | 1,816 | 16/644,458 | 11/534,766 |
| 2 | ab1 | 213,492 | **251,180** ¹ | 1,950 | 1,827 | 16/644,458 | 11/534,766 |
| 3 | ab1 | 214,236 | 211,544 | 1,954 | 1,816 | 16/644,458 | 11/534,766 |
| 1 | ab2 | 215,124 | 212,980 | 1,950 | 1,827 | 16/644,458 | 11/534,766 |
| 2 | ab2 | 214,840 | 213,052 | 1,954 | 1,827 | 16/644,458 | 11/534,766 |
| 3 | ab2 | 214,396 | **260,756** ¹ | 1,950 | 1,827 | 16/644,458 | 11/534,766 |
| 4 | ab2 | 214,656 | 210,480 | 1,954 | 1,816 | 16/644,458 | 11/534,766 |
| 5 | ab2 | 215,268 | **253,532** ¹ | 1,950 | 1,827 | 16/644,458 | 11/534,766 |
| 1 | ab3 | **252,560** ¹ | 212,440 | 1,950 | 1,827 | 16/644,458 | 11/534,886 |
| 2 | ab3 | 214,592 | 208,052 | 1,950 | 1,816 | 16/644,458 | 11/534,886 |
| 3 | ab3 | 212,356 | 212,056 | 1,950 | 1,827 | 16/644,458 | 11/534,886 |
| 4 | ab3 | 213,980 | 211,984 | 1,950 | 1,827 | 16/644,458 | 11/534,886 |
| 5 | ab3 | **254,700** ¹ | 214,440 | 1,950 | 1,827 | 16/644,458 | 11/534,886 |
| 1 | t1 | 213,492 | 213,952 | 1,950 | 1,827 | 16/644,458 | 11/534,886 |
| 2 | t1 | 213,484 | 211,700 | 1,950 | 1,827 | 16/644,458 | 11/534,886 |

¹ ＝離群（> 229,435 kB）。**A 臂 2 筆、B 臂 3 筆**——兩臂都會中，故它是環境噪而非改動效應。
（B 臂 .js 位元組 534,766→534,886 的差 120 B 來自本輪修註解的字元數，非載入面變動。）

### 附表：三頁開機載入面（ab5 批，兩臂 n=2/頁，位元組逐輪相同）

| 頁面 | 臂 | 支數 | 位元組 |
|---|---|---|---|
| word.html | 改前 | 16 | 644,458 |
| word.html | 改後 | **11** | **534,886** |
| sheet.html | 改前 | 14 | 448,567 |
| sheet.html | 改後 | **10** | **362,248** |
| slides.html | 改前 | 13 | 315,465 |
| slides.html | 改後 | **8** | **203,963** |

## 未收線項目（誠實清單）

1. **RSS 幅度只到區間，未到點值**（見上）。若要收緊：`V12_RSS_RUNS=15` 的長跑，
   或在容器化定頻 runner 上跑（本機 WSL 有其他排程 Chrome 搶記憶體，是離群來源之一）。
2. `v12_lazy_boot_probe` 只鎖 **word.html**（燈1/3/4/5 全在 word 上跑）。sheet／slides
   的延遲契約目前由 M4 的黑名單＋`v12_templates_probe`（18 卡渲染）間接守；要更硬
   就把燈1 展開成三頁（下一張卡）。
3. `ui-dialog.js` 在 sheet.html 仍是開機同步（本頁直接 import 的真實相依，非桶檔轉手）。
   真要減它得先盤 S9-F 那 11 處呼叫點是否有開機路徑，屬另一張卡。
