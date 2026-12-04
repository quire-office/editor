#!/usr/bin/env bash
# rail_pin_buggy_replay.sh — t_ff2e1c51 BUGGY 態覆核（考題鑑別力自證）
#
# 兩個對照臂（各自在 HEAD 複製樹上真改 CSS，再以 RAIL_PIN_ROOT 指向對照樹重跑探針）：
#   臂① desktop：把 .m365-rail 基底的 position/top/height 拿掉（回 static，重現修復前
#      word/sheet/slides 的 computed=static）⇒ 桌面段＋C 靜態鎖必紅。
#   臂② mobile：手機段 dvh 改回 100vh 且抽掉 env(safe-area-inset-bottom)
#      ⇒ 手機段 safe-area 斷言＋C 靜態鎖必紅。
# 複製樹以 git archive HEAD 產出（不含工作樹髒改），跑完由 trap 刪除；本腳本絕不
# 觸碰本 worktree 的任何檔（探針指過去讀，不與修復態混測）。
#
# 用法：bash scripts/rail_pin_buggy_replay.sh   （兩臂皆 rc=1 才算通過）
set -uo pipefail
WT=$(cd "$(dirname "$0")/.." && pwd)
cd "$WT"
BASE=$(git rev-parse HEAD)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/rail-pin-buggy-XXXX")
tree="$SCRATCH/tree"
mkdir -p "$tree"
git archive HEAD | tar -x -C "$tree"
# vendor/pkg（.gitignore，不在 archive 內）：word.html 的引擎 ES module 圖需要它，
# 缺了会让 word.html 控制台爆 404、探針因錯紅（環境缺件型紅，不是斷言紅）。
if [ -d vendor/pkg ]; then
  mkdir -p "$tree/vendor/pkg"
  cp vendor/pkg/* "$tree/vendor/pkg/"
fi
trap 'rm -rf "$SCRATCH"' EXIT

overall=0
run_arm() { # $1=臂名
  local arm="$1" rc
  echo "──────── BUGGY 臂：$arm（對照樹 $tree @ $BASE）────────"
  RAIL_PIN_ROOT="$tree" timeout 300 node tests/rail_pin_probe.mjs
  rc=$?
  echo "[$arm] rc=$rc（非 0＝探針對該臂有鑑別力）"
  if [ "$rc" = "0" ]; then
    echo "[$arm] ❌ 對照臂全綠＝探針無鑑別力（假綠考題），本卡不可交付"
    overall=1
  fi
}

# 臂①：摘掉 .m365-rail 基底的釘住三件套（position/top/height）
python3 - "$tree/css/m365-shell.css" <<'PYEOF'
import re, sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
i = s.index('.m365-rail {')
j = s.index('}', i)
block = s[i:j]
out = re.sub(r'(?m)^\s*(position|top|height)\s*:[^;]+;\s*$', '', block)
s = s[:i] + out + s[j:]
assert 'position' not in s[i:i + (j - i) + 200].split('}')[0], 'BUGGY 臂①注入失敗：position 仍在'
open(p, 'w', encoding='utf-8').write(s)
print('[replay] 臂① 已摘除 .m365-rail 基底 position/top/height（回 static）')
PYEOF
run_arm desktop

# 還原臂①，再上臂②
git archive HEAD | tar -x -C "$tree"
cp -f vendor/pkg/* "$tree/vendor/pkg/" 2>/dev/null

# 臂②：手機段的 dvh→vh、列高的 env(safe-area-inset-bottom) 抽掉（各檔只動手機會動的段）
# m365-shell.css 的手機高度錨定落在基底規則（手機段以 fixed＋calc 覆蓋），故該檔另外
# 把基底 .m365-shell／.m365-rail 的 100dvh 也改回 100vh——否則臂②對殼檔的 dvh 半邊
# 沒有鑑別力（實測：臂②首輪殼檔「0 處 100dvh→100vh」）。
python3 - "$tree/css/m365-shell.css" "$tree/css/style.css" "$tree/css/sheet.css" "$tree/css/slides.css" <<'PYEOF'
import sys


def mut(path, lo, hi):
    s = open(path, encoding='utf-8').read()
    head, mid, tail = s[:lo], s[lo:hi], s[hi:]
    n_dvh = mid.count('100dvh')
    n_env = mid.count(' + env(safe-area-inset-bottom, 0px)')
    mid = mid.replace('100dvh', '100vh').replace(' + env(safe-area-inset-bottom, 0px)', '')
    assert n_dvh + n_env > 0, f'{path} 指定區間內既無 100dvh 也無 safe-area env（臂②注入前提不成立）'
    open(path, 'w', encoding='utf-8').write(head + mid + tail)
    print(f'[replay] 臂② {path}：{n_dvh} 處 100dvh→100vh、{n_env} 處 env(safe-area) 抽除')

def mobile_blocks(css, token):
    """回傳所有「區塊本體含 token」的 @media (max-width: 768px) 區間。"""
    out = []
    i = 0
    while True:
        i = css.find('@media (max-width: 768px)', i)
        if i < 0:
            return out
        j = css.find('\n}', i)
        j = len(css) if j < 0 else j + 2
        body = css[i:j]
        if token in body:
            out.append((i, j))
        i = j

for p in sys.argv[1:]:
    s = open(p, encoding='utf-8').read()
    spans = sorted(set(mobile_blocks(s, '100dvh') + mobile_blocks(s, '.m365-rail {')))
    merged = []
    for lo, hi in spans:  # 同一區塊可能被兩個 token 各命中一次，合併重疊區間免重覆改
        if merged and lo <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], hi))
        else:
            merged.append((lo, hi))
    assert merged, f'{p} 找不到含 dvh 或 .m365-rail 的手機段'
    # 由後往前改，避免前面的替換位移後面區間
    for lo, hi in sorted(merged, reverse=True):
        mut(p, lo, hi)
    if p.endswith('m365-shell.css'):
        # 殼檔手機態的 html/body/.m365-shell 高度錨定落在基底 .m365-shell 規則
        # （手機段只改 flex-direction 不重設高度），故殘餘 dvh 一併回退為 vh。
        s = open(p, encoding='utf-8').read()
        n = s.count('100dvh')
        s = s.replace('100dvh', '100vh')
        open(p, 'w', encoding='utf-8').write(s)
        print(f'[replay] 臂② {p}：基底/外殼殘餘 {n} 處 100dvh→100vh（手機態外殼高度錨定所在）')
PYEOF
run_arm mobile

echo "============================================================"
if [ "$overall" = "0" ]; then
  echo "rail_pin BUGGY 覆核：PASS（兩臂皆 rc≠0，考題具鑑別力）"
else
  echo "rail_pin BUGGY 覆核：FAIL（有對照臂全綠＝假綠考題）"
fi
exit "$overall"
