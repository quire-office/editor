#!/usr/bin/env bash
# gate_honesty_browser_gates.sh — 瀏覽器閘門批次入口（S9-E）
#
# 存在理由：本倉的瀏覽器探針此前各自散在 CI 檔的零散 step 裡，且「跑不起來」的
# 情況多數是靜默的（端口被佔用就沿用別人的舊站、CDP 起不來就整個 job 消失）。
# 本腳本把它們收斂成一個可本機執行、可在 CI 執行的入口，並用 gate_honesty_run.mjs
# 外掛誠實計數：探針自己 rc=0 但整段跳過時，嚴格模式照樣翻紅。
#
# 紀律（寫死在腳本裡，不得只靠註解自覺）：
#   1. 靜態站一律自起且 serve **本 worktree**：沿用 8791（主倉 main tip）會拿舊碼
#      測新斷言，是假綠來源。端口可由 PORT/CDP_PORT 覆寫，避免與本機既有站衝突。
#   2. 起不來 Chrome ⇒ 直接 rc=1 並說明原因，不得「起不了就當通過」。
#   3. 逐支探針的 rc 全部累計，任一紅 ⇒ 本腳本紅。
#   4. 只讀不改：跑完殺掉自己起的兩個進程與暫時 profile，不碰他人的 8791/9222。
#
# env：PORT（預設 8899）、CDP_PORT（預設 9399）、CHROME_BIN、PROBES（自訂清單）、
#      QUIRE_GATE_STRICT=1（CI 用：任何跳過算紅）。
set -uo pipefail
WT=$(cd "$(dirname "$0")/.." && pwd)
cd "$WT"
export PATH="$HOME/.nvm/versions/node/$(ls ~/.nvm/versions/node 2>/dev/null | tail -1)/bin:$PATH"
PORT=${PORT:-8899}
CDP_PORT=${CDP_PORT:-9399}
CHROME=${CHROME_BIN:-$(command -v google-chrome || command -v chromium || command -v chromium-browser || true)}
OUT_DIR=${OUT_DIR:-$(mktemp -d /tmp/gate-honesty-browser-XXXX)}
mkdir -p "$OUT_DIR"
BASE="http://127.0.0.1:${PORT}"

# 需瀏覽器的探針清單（全部實測過：在本 worktree 自起站＋自起 Chrome 下 rc=0）。
# 逐條列在此處而非 CI 檔，是因為本地開發者也要能用同一條命令跑到同一組閘門。
# u4k_paragraph_semantics_probe 曾列觀察（CDP 逾時指紋）。實錄更正：真因是本機堆了
# 69 個孤兒 headless Chrome 搶 CDP（清乾淨後單跑 PASS），屬「同機同時有其他 Chrome」
# 那一類環境抖動，非斷言缺陷；CI 乾淨 runner 無此問題。故轉回 DEFAULT。
# （舊句曾稱它「與 u6 同指紋」——u6 條目實錄證明 u6 的紅並非此 CDP 逾時指紋，該類比已刪，
#  免得誤導：u4k 型紅先查孤兒 Chrome，u6 型紅先查 vendor/pkg，兩條路不同。）
#
# u6_mac_ime_probe 曾列觀察（舊歸因「CDP 逾時: Runtime.enable＝環境敏感型」）。實錄更正
# （本卡實測）：在新建 worktree 上 u6 的紅**根本不是 CDP 逾時**，而是每次同指紋的
# 「頁內例外: TypeError ... openDefaultSample of undefined」且 0.7 秒內必死（必紅非抖動）。
# 真因：`vendor/pkg/`（引擎 wasm 產物，.gitignore 第 3 行，嚴禁進倉）在新 worktree 是空的
# ⇒ js/engine-adapter.js 第 11 行 `import * as wasmPkg from '../vendor/pkg/quire_web.js'`
# 於頁面載入期 404 ⇒ 整個 ES module 圖（qword-ui.js→engine-adapter.js）解析失敗 ⇒
# `window.QWordShell` 從未掛上 ⇒ boot 敲不到 openDefaultSample。這是**所有載入 word.html
# 的探針共有的前置條件**（非 u6 特有），由 `scripts/fetch-wasm.mjs`（npm run fetch:wasm／
# prestart／CI 的 --strict 步驟）依 engine.assets.json 的 SHA-256 取得；本 worktree 實跑
# fetch-wasm.mjs 補齊後（release v0.1.0-beta.20，sha 相符）u6 轉綠。
# 故 u6 的「穩定化」實測證據：vendor/pkg 就緒後連跑 10 次（每次全新 Chrome／profile、
# 固定 port 9401–9410 遞增避免碰撞）**10/10 rc=0**，DPR=1／DPR=2 兩輪 × L0–L5 全綠，
# 單輪 22–25 秒（距 timeout 180s 有大量餘裕，無逾時預算問題），跑完機上無殘留孤兒 Chrome。
# ⇒ 轉 DEFAULT。日後 u6 若再現「QWordShell undefined／openDefaultSample」型紅，
#   先查該 worktree 的 vendor/pkg 是否就緒（跑一次 fetch-wasm.mjs），別再懷疑探針或 CDP。
DEFAULT_PROBES="u4l_format_scope_probe u5_caret_geometry_probe u5_mobile_editing_probe \
u5_n_font_ruler_probe u5_ui_fuzz_probe u4f_underline_style_live_probe u4c_ribbon_probe \
u4g_underline_canvas_probe u4h_typing_focus_probe u4j_startpage_probe \
u4k_paragraph_semantics_probe qslides_drag_dblclick_probe ruler_margin_probe v7_bundle_probe \
u4f_table_overlay_caret_probe qslides_zorder_probe s9_sheet_lossy_browser_probe \
v10_mobile_office_probe u6_mac_ime_probe u5_caret_ink_align_probe u5_em_floor_caret_probe \
v8_mobile_select_probe v12_templates_probe v12_storage_probe v12_embed_probe \
v12_visual_qc_probe hf_rail_mobile_probe hf_slides_thumb_probe \
sheet_autofit_col_probe v12_lazy_boot_probe v12_boot_rss_probe \
v12_wasm_chunks_probe sheet_dropdown_probe rail_pin_probe"
# 觀察清單（WATCH）：本機實錄為紅，且原因不是「本卡能修的產品缺陷」就是「環境抖動」，
# 直接混進 DEFAULT 會讓整個 CI 常駐紅燈、訓練大家無視紅燈。誠實處理＝照跑、照印紅、
# 照計數，只是預設不阻斷本批結算；QUIRE_GATE_STRICT=1（CI）下 WATCH 的紅一併算紅。
#   目前 WATCH 為空（三支曾經 WATCH 的探針都已查實真因並治癒轉 DEFAULT）：
#   u5_caret_ink_align_probe（t_d42d4f30）：原 WATCH 理由「游標與墨跡垂直偏移 dTop=6px」
#     的真兇是 _measureLineFontBox 的 Math.max(fontBoundingBoxAscent,
#     actualBoundingBoxAscent, …)——字型排版框恆大於墨跡框（實錄 fba=19 vs aba=14），
#     max 系統性挑到排版框，U5-m 的墨跡錨定被自家 max 吃掉。主尺改取同一次 measureText
#     的 actualBoundingBox* 後雙態全綠（桌面 dTop 6→1、手機 fit-width 2.2→0），
#     非降標、非硬編碼位移。
#   u6_mac_ime_probe（t_d4a2c47e）：舊歸因「CDP 逾時＝環境敏感型」實測不成立——真因是
#     worktree 缺 vendor/pkg 引擎產物（前置條件缺件，必紅非抖動），探針已補缺件自證燈
#     （缺件即點名真因 rc=1，不 SKIP 冒充通過），補齊後 10/10 全綠轉 DEFAULT。
#   v8_mobile_select_probe（t_310d4b08 收割 → t_8ba1b3e6 承襲）：自 feat/v8-mobile-touch
#     （tip fddd5d5）取出的 v8 觸控長按選字探針。掛 WATCH 時實錄 8/11 綠、連跑 3 輪紅燈
#     逐輪完全相同（非環境抖動），紅的是 M7／M8／M9——真因不是探針漂移而是 main 真缺
#     fddd5d5 的三項 PM 修正（A/B 臂打 fddd5d5 的樹 11/11 綠 rc=0 已證斷言可滿足）。
#     本卡把三項逐條揀進 main（整段蓋回會吃掉 v9 在這三檔的改動，故不蓋）：
#       M9 css/style.css 內容區 touch-action 補 pinch-zoom（原本只有 pan-y → 手機雙指
#          縮放被誤殺，viewport meta 並未設 user-scalable=no）；
#       M8 js/qword-ui.js 抽出 _positionTouchBar()＋positionTouchBarSoon() rAF 節流，
#          綁 .qword-workspace 與 viewport 的 scroll、destroy() 退訂，renderSelection()
#          清列時一併清 _touchBarEl 引用（原 fixed 列算一次位置就固定 → 一捲動就脫離
#          選取懸在半空）；
#       M7 css/slides.css 補 .qp-canvas pan-y pinch-zoom＋.qp-el touch-action:none＋
#          .qp-el.editing 放行 user-select/touch-action:auto（三條一起補；只補手勢不放行
#          .editing 會殺掉手機在 Slides 框內的原生選字）。
#     本樹自起站實錄：主燈 12/12 綠 rc=0（連跑 2 輪同綠，埠 8924/9324 與 8925/9325）。
#     BUGGY 對照臂（t_8ba1b3e6 修好導航缺陷後首次真正跑通）：Δtop=0px、原點指對照樹、
#     _positionTouchBar=無 ⇒ 三盞紅燈接得到這三項修復，判據由修復驅動、非假綠。
#     順帶修正本探針兩處**探針側**缺陷（判據一個字沒降：主燈仍 Δtop>40、對照臂仍 Δtop<10）：
#       (1) M8 fixture 寫死「真捲動容器是 .qword-workspace」是 fddd5d5 當時的 DOM 事實；
#           v10 行動操作模式落地後真捲得動的是 .qword-workspace-viewport（實測 sh=2402/
#           ch=664），.qword-workspace 淪為版面層（sh==ch==664、scrollTop 恆 0）⇒ 舊
#           fixture 在修好的 main 上仍必然回「內容不夠高，捲不動」＝假紅。改成「哪個
#           容器真捲得動就用誰」，兩臂共用同一支探測器。
#       (2) M8b 對照臂只讀了 V8_BUGGY_URL 進變數、從未 Page.navigate 過去，量的其實還是
#           修復態頁面 ⇒ 對照臂根本無鑑別力（本倉點名的「斷言讀自家樹＝假綠」同型，
#           只是改從導航側繞進來）。改成真導航到 BUGGY origin 開檔再量、量完導航回 BASE
#           （不導航回會汙染後續 M9 讀當前頁 computed touch-action 的主燈）。
WATCH_PROBES=""
PROBES=${PROBES:-$DEFAULT_PROBES}
WATCH=${WATCH:-$WATCH_PROBES}

echo "工作樹：$WT"
echo "靜態站：$BASE（自起，serve 本 worktree）｜CDP：http://127.0.0.1:${CDP_PORT}"
if [ -z "$CHROME" ]; then
  echo "❌ 找不到 Chrome/Chromium（查 CHROME_BIN）。瀏覽器閘門起不來＝紅，不得當通過。"
  exit 1
fi

node scripts/dev-server.mjs >"$OUT_DIR/dev-server.log" 2>&1 &
SRV=$!
# ── 防「假綠源」三防（實測踩過：8911 被另一棵 worktree 的殘留站佔用，本腳本的
#    dev-server EADDRINUSE 直接死掉，但就緒檢查因為「有人在聽」而通過 ⇒ 整批 12 支
#    探針測的是舊碼，報回一堆紅（這次運氣好是紅；若舊碼剛好綠，就是徹頭徹尾的假綠）。
#    故：開跑前確認端口乾淨、開跑後確認是我們自己活着在聽、並驗證 serve 的內容＝本樹。 ──
if curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${PORT}/word.html"; then
  echo "❌ 端口 $PORT 已有服務在聽——可能是別棵 worktree 的殘留站。沿用＝拿舊碼測新斷言。"
  echo "   請換 PORT（本腳本絕不沿用外部站），或先手動收掉佔用者。"
  exit 1
fi
PROFILE=$(mktemp -d /tmp/gate-honesty-chrome-XXXX)
# --disable-dev-shm-usage：CI runner 的 /dev/shm 通常只有 64MB，Chrome 不打這條起
# renderer 時會整個崩掉——本倉自己的探針 spawn Chrome 一律帶這條（u4f/u5 系列同規）。
# 本批次首輪 CI 實測：dev-server 正常 listen（日誌 88B＝listening 行），CDP 30 秒
# 等不到，chrome.log 爆到 4.5KB（崩潰輸出）。少了這條＝環境缺件型紅燈，與斷言無關，
# 會把整批瀏覽器閘門永久壓成紅，反而讓「紅燈可見」這個設計目的失效。
"$CHROME" --headless=new --disable-gpu --no-sandbox --disable-dev-shm-usage \
  --user-data-dir="$PROFILE" \
  --remote-debugging-port="$CDP_PORT" --remote-allow-origins='*' --no-first-run \
  --no-default-browser-check --hide-scrollbars about:blank >"$OUT_DIR/chrome.log" 2>&1 &
CHR=$!
cleanup() {
  kill "$CHR" 2>/dev/null
  kill "$SRV" 2>/dev/null
  rm -rf "$PROFILE" 2>/dev/null
}
trap cleanup EXIT

# 等就緒：三個前提都要真的成立——我們的 server 活着、它在聽、CDP 在聽。
READY=0
for _ in $(seq 1 30); do
  if kill -0 "$SRV" 2>/dev/null \
     && curl -s -o /dev/null --max-time 2 "$BASE/word.html" \
     && curl -s -o /dev/null --max-time 2 "http://127.0.0.1:${CDP_PORT}/json/version"; then
    READY=1; break
  fi
  sleep 1
done
if [ "$READY" != 1 ]; then
  echo "❌ 就緒失敗：自己的 dev-server 沒起來（EADDRINUSE？）或 CDP 沒起來（見 $OUT_DIR/dev-server.log 與 chrome.log）"
  # 證據必須進 CI 日誌，不能只留一行「見某某檔案」：本倉首輪 CI 就是栽在這裡——
  # workflow 的 failure() 步驟用 tail 抓 glob 結果什麼都沒印出來（Chrome 的 \r 型輸出
  # 讓 GitHub 日誌渲染吞掉整段），根因只能靠檔案尺寸猜。失敗路徑直接 cat 兩份日誌，
  # 每行加前綴避開 \r 吞噬，證據必現。
  echo "--- dev-server.log（前 40 行）---"
  head -40 "$OUT_DIR/dev-server.log" 2>/dev/null | sed 's/^/[dev-server] /' || true
  echo "--- chrome.log（前 60 行，\r 已轉 \n）---"
  tr '\r' '\n' < "$OUT_DIR/chrome.log" 2>/dev/null | head -60 | sed 's/^/[chrome] /' || true
  echo "--- 端口佔用狀態 ---"
  (ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null) | grep -E ":$PORT|:$CDP_PORT" | sed 's/^/[ports] /' || echo "[ports] $PORT/$CDP_PORT 無人監聽"
  exit 1
fi
# 內容指紋：serve 的 word.html 必須逐 bytes 等於本 worktree 的 word.html，否則就是
# 測到別人的站（假綠源）。這是最後一道閘，也是唯一能被繞過端口檢查時兜住的閘。
SERVED=$(curl -s --max-time 5 "$BASE/word.html" | cksum)
LOCAL=$(cksum < word.html)
if [ "$SERVED" != "$LOCAL" ]; then
  echo "❌ serve 內容指紋不符本 worktree（serve=$SERVED 本樹=$LOCAL）＝站不是本樹起的，拒絕跑。"
  exit 1
fi
echo "靜態站指紋核對通過（serve == 本 worktree word.html）"

# 各探針的站點 URL 旗標名稱不同（歷史因素），此處統一指向自起站。
export U4L_URL="$BASE/word.html" CARET_URL="$BASE/word.html" U4F_URL="$BASE/word.html" \
       U4C_URL="$BASE/word.html" U4G_URL="$BASE/word.html" U4H_URL="$BASE/word.html" \
       U4J_URL="$BASE/" U4K_URL="$BASE/word.html" URL="$BASE/word.html" \
       FUZZ_URL="$BASE/word.html" \
       V12_LAZY_URL="$BASE/" \
       RF_URL="$BASE/" QSLIDES_URL="$BASE/slides.html?sample=1" \
       FUZZ_URL="$BASE/word.html" \
       CDP_URL="http://127.0.0.1:${CDP_PORT}" DPR=1
# ── 第四防（t_d42d4f30 實錄）：防「個別探針繞過指紋閘、自帶外部站」。 ──────────
# 上面三道閘只證明「**本腳本起的**站是本樹」，管不到探針自己去測誰。實錄：
# u5_ui_fuzz_probe 讀 FUZZ_URL，而本清單從未有這條 ⇒ 它 fallback 到
# http://127.0.0.1:8791/word.html。該端口實測是**已刪除 worktree 的殭屍站**
# （word.html 僅 9 bytes、/vendor/pkg/quire_web_bg.wasm 回 404）⇒ 引擎載入失敗、
# 七盞燈全因 `Cannot read properties of undefined` 空轉 rc=2，而批次同時印著
# 「靜態站指紋核對通過」。這正是本腳本的存在理由要防的「沿用外部站」，只是改從
# 探針側繞進來；紅燈還長得一副「產品壞了」的樣子，指錯方向。
# 閘：凡探針原始碼把 8791 寫成 **URL 預設值**（同一行出現 process.env. 與 8791）者，
# 其讀取的每個 *URL 環境變數都必須由本批指定指向 $BASE；未設或指向別處 ⇒ 即刻紅並
# 點名，絕不讓它靜默去測別人的站。只在註解裡提到 8791（如 u6／s9_sheet_lossy 那類
# 「未給 URL 就自起站 serve 本樹」的探針）不在本條範圍——它們本來就不借他人的站。
URL_LEAK=0
for p in $PROBES $WATCH; do
  f="tests/$p.mjs"
  [ -f "$f" ] || continue
  # 只認「預設值 fallback 到 8791」的行；註解行（* ／ # 開頭）不算。
  has_default_8791=$(grep -E "process\.env\.[A-Za-z_][A-Za-z0-9_]*.*8791" "$f" \
                     | grep -vE "^[[:space:]]*[\*\/#]" | head -1)
  [ -n "$has_default_8791" ] || continue
  for v in $(grep -E "process\.env\.[A-Za-z_][A-Za-z0-9_]*.*8791" "$f" \
             | grep -vE "^[[:space:]]*[\*\/#]" \
             | grep -oE "process\.env\.[A-Za-z_][A-Za-z0-9_]*" | sed 's/^process\.env\.//' \
             | grep -v '^CDP_URL$' | sort -u); do
    case "${!v:-}" in
      "$BASE"*) ;;
      *) echo "❌ $p 的 $v 預設值是外部站 8791，本批卻未把它指向自起站（$v=${!v:-（未設）}）＝探針會測到外部站。"; URL_LEAK=1 ;;
    esac
  done
done
if [ "$URL_LEAK" = 1 ]; then
  echo "   修法：在上方 export 清單補該變數＝\$BASE/…（本腳本絕不沿用外部站）。"
  exit 1
fi
echo "探針站點指向審查通過（含 8791 預設的探針，其 *URL 全部指向 $BASE）"
# u4f 表格覆蓋層探針明寫「不自帶文件」，沒文件就 exit 2（＝整段沒跑）。此處以真引擎
# 現場產一份含表格且儲存格有字的 .docx，讓那段真瀏覽器斷言真的執行。
export QUIRE_U4F_DOCX=$(node tests/gate_honesty_docx_fixture.mjs "$OUT_DIR/gate_honesty_table.docx" 2>/dev/null | tail -1)
echo "u4f 用真表格 .docx：${QUIRE_U4F_DOCX:-（產出失敗）}"

RED=0
WATCH_RED=0
run_one() {
  # $1=探針名（不含 .mjs）；回傳該支 rc（寫全域 LAST_RC）
  node scripts/gate_honesty_run.mjs --label "瀏覽器閘門 $1" -- timeout 180 node "tests/$1.mjs" \
    >"$OUT_DIR/$1.log" 2>&1
  LAST_RC=$?
  printf "%-40s rc=%s\n" "$1" "$LAST_RC"
  [ "$LAST_RC" != 0 ] && { echo "----- $1 輸出尾部 -----"; tail -12 "$OUT_DIR/$1.log"; }
}

for p in $PROBES; do
  run_one "$p"
  [ "$LAST_RC" != 0 ] && RED=$((RED + 1))
done
for p in $WATCH; do
  run_one "$p"
  # 觀察態的紅：印出來、計數、並在嚴格模式下翻成本批的紅——絕不靜默吞掉。
  [ "$LAST_RC" != 0 ] && WATCH_RED=$((WATCH_RED + 1))
done

echo "============================================================"
if [ "$RED" = 0 ] && { [ "$WATCH_RED" = 0 ] || [ "${QUIRE_GATE_STRICT:-0}" != 1 ]; }; then
  echo "瀏覽器閘門批次：PASS（$(echo $PROBES | wc -w) 支必跑全綠，0 紅，0 跳過）"
  [ "$WATCH_RED" != 0 ] && echo "  附註：觀察清單 $WATCH_RED 支紅（$WATCH）——嚴格里程碑下本批會照樣紅，轉必跑前先處理。"
  exit 0
fi
if [ "$RED" = 0 ] && [ "$WATCH_RED" != 0 ]; then
  echo "瀏覽器閘門批次：FAIL（必跑全綠，但嚴格模式下觀察清單 $WATCH_RED 支紅不算通過）｜日誌：$OUT_DIR"
  exit 1
fi
echo "瀏覽器閘門批次：FAIL（$RED 支紅＋觀察 $WATCH_RED 支紅）｜日誌：$OUT_DIR"
exit 1
