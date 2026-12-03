# HF③ 合併前全套閘門驗證報告（PM 親跑）

- **物件**：`v12-hotfix-impl`（HEAD `0fc6412`，base `d82147e`＝`origin/main`）
- **環境**：`CHROME_BIN=/usr/bin/google-chrome`、`QUIRE_GATE_STRICT=1`、`S9F_FIXTURES=/tmp/s9_fixtures`、`PORT=19031 CDP_PORT=29531`
- **時間**：2026-12-03（WSL）

## 一、瀏覽器閘門批次（含 hotfix 新增兩支）
```
HF3_GATE_RC=0
瀏覽器閘門批次：PASS（28 支必跑全綠，0 紅，0 跳過）
```
其中本熱修鏈新增：`hf_rail_mobile_probe rc=0`、`hf_slides_thumb_probe rc=0`；相鄰回歸 `v12_visual_qc_probe rc=0`、`v10_mobile_office_probe rc=0`、`qslides_drag_dblclick_probe rc=0`、`qslides_zorder_probe rc=0` 全綠。

## 二、靜態與覆蓋閘門
| 閘門 | rc |
|---|---|
| `npm run cache-skew`（零跨檔具名匯入） | 0 |
| `npm run check:deploy-manifest`（38 執行時檔全覆蓋） | 0 |
| `npm run gate:coverage`（57 閘門無缺口無殭屍） | 0 |

## 三、繁中潔淨度（`opencc -c s2t`）
`fc61a4d..HEAD` 全量新增行逐字比對，diff 命中 6 處，經白名單（`稽核/台/了/干/吃/于/才/回/藉/游/岩/晒/峰`）過濾後**實際簡體違規＝0**。命中明細屬白名單字（`稽核`×2、`台`×2、`峰`×2、`于/吃/岩/干/晒` 各 1）。

## 四、目視 QC（PM 親眼，非探針）
腳本 `/home/jerry/.hermes/cache/scratch/hf_qc_shot.mjs`（純 CDP，390×844 DSF2 手機態＋1280×800 桌面態），產圖於 `/tmp/hf_qc/`，零 console 錯誤（每頁 `errors: 0`）。

| 截圖 | 實測 DOM 值 | 肉眼判定 |
|---|---|---|
| `m_word_rail.png` | `dir=row, pos=fixed, bottom=844, h=56, w=390` | 底部五鈕（首頁/文件/試算表/簡報/模板）**彩色 Fluent SVG 圖示＋橫排一排**、緊貼底、高度窄；「功能區」抽屜鈕右側釘選清晰可見；無破版、無溢出、無直排堆疊 |
| `m_sheet_rail.png` | 同上（row/fixed/844/56/390） | 同 word，橫排 SVG，零破版 |
| `m_slides_rail.png` | 同上 | 底部橫排五鈕；上方手機快捷列「文字/矩形/圓形/圖片/新頁」全為 SVG（含**獨立垃圾桶**圖示，非借用刪除投影片符號），「工具列」抽屜鈕右釘可見；**左側縮圖欄有實景內容**（標題＋內文可見，非空白殼），選中紅框正確 |
| `m_templates.png` | — | 模板市場手機態正常呈現，零破版（favicon 已補，零 404） |
| `d_word.png`（桌面回歸） | `dir=column, pos=static, h=800, w=60` | 桌面側欄**未被手機規則誤傷**，仍 60px 直排側欄 |

## 五、判定
**准予進入 HF④（merge gate＋用戶拍板＋push）**。無殘留缺陷，無降標行為。
