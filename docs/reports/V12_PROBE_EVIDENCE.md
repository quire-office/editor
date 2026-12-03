# V12 瀏覽器探針證據（模板市場／一鍵清空／嵌入協定）

本批新增三支瀏覽器考題，掛進 `scripts/gate_honesty_browser_gates.sh` 的
`DEFAULT_PROBES`。每支皆以「同一支探針、只換被測根目錄」跑正常樹與 BUGGY 對照樹，
正常樹全綠、對照樹必紅，證明燈由受測行為驅動，而非空轉假綠。

## 一、綠燈（正常樹）

實跑指令（自起站＋自起 Headless Chrome，各自全新 profile）：

```
# 模板市場
node tests/v12_templates_probe.mjs
# 一鍵清空
node tests/v12_storage_probe.mjs
# 嵌入協定
node tests/v12_embed_probe.mjs

# 併入閘門批次（只挑這三支）
PORT=8899 CDP_PORT=9399 \
PROBES="v12_templates_probe v12_storage_probe v12_embed_probe" \
bash scripts/gate_honesty_browser_gates.sh
```

實錄：

```
v12_templates_probe                      rc=0   # 8/8 綠
v12_storage_probe                        rc=0   # 6/6 綠
v12_embed_probe                          rc=0   # 9/9 綠
瀏覽器閘門批次：PASS（3 支必跑全綠，0 紅，0 跳過）
```

| 探針 | 正常樹 | 主要斷言 |
| --- | --- | --- |
| `tests/v12_templates_probe.mjs` | rc=0（8/8） | 18 張唯一模板卡（9 內建＋9 市場）、零 console 錯誤、零外部網路、JSON 匯出→匯入逐欄位往返、惡意模板 XSS 守衛（純文字標題＋顏色白名單回退） |
| `tests/v12_storage_probe.mjs` | rc=0（6/6） | 四 store（meta/blobs/templates/drafts）＋quire* localStorage 一次清空、ui-dialog 取消後原封不動、全程零原生 confirm/alert、UI 歸零、重載兩次冪等、非 quire 鍵保留 |
| `tests/v12_embed_probe.mjs` | rc=0（9/9） | iframe loadFile→getState→exportFile（PK DOCX、長度一致）→loadTemplate 往返、別埠偽造 postMessage 回 `UNTRUSTED_REQUEST_ORIGIN` 且不載入、no-referrer 時 targetOrigin 恆為明確 origin（非 `*`）、無合法宿主 origin 回 `NO_VERIFIED_HOST_ORIGIN` 且零送出 |

## 二、紅燈（BUGGY 對照臂）

對照樹一律以 `git archive HEAD | tar -x -C /tmp/buggy-<名>` 建出，並補上
`.gitignore` 的 `vendor/pkg`（缺它 ES module 圖直接死，紅燈會指錯方向）。各臂只改一處：

| 對照臂 | 破壞點 | 實錄 |
| --- | --- | --- |
| `/tmp/buggy-templates` | `js/templates-ui.js`：`title.textContent = tpl.name;`→`title.innerHTML = ...` | `V12_TPL_ROOT=/tmp/buggy-templates ... node tests/v12_templates_probe.mjs` ⇒ **rc=1**；T5 紅：`#tm-grid img=1`（惡意 name 生成 `<img>`） |
| `/tmp/buggy-storage` | `js/recent-store.js`：註解 `t.objectStore(DRAFT_STORE).clear();` | `V12_STORAGE_ROOT=/tmp/buggy-storage ... node tests/v12_storage_probe.mjs` ⇒ **rc=1**；S3 紅：`{"meta":0,"blobs":0,"templates":0,"drafts":1}`；S4 紅：重載後 drafts 仍 1 |
| `/tmp/buggy-embed` | `js/components/quire-embed-bridge.js`：來源檢查 `if (!reqOrigin || !allowedSet.has(reqOrigin))`→`if (false)` | `V12_EMBED_ROOT=/tmp/buggy-embed ... node tests/v12_embed_probe.mjs` ⇒ **rc=1**；E2 紅：偽造指令被執行、檔名由 `會議紀錄.docx` 變 `偽造載入.docx` |

每支探針的完整證據 JSON 落在 `/tmp/v12-*-probe/evidence-*.json`（正常樹）與
`/tmp/v12-*-buggy/evidence-*.json`（對照樹）。

## 三、繁中自檢

三支探針、對照 fixture 與本報告皆以繁體中文撰寫，未使用簡體字。除既有專案用語
（如「才」、「台」）外，另以 `opencc` s2t 轉換比對本批新增檔案；扣除白名單變體後，無簡→繁差異。
