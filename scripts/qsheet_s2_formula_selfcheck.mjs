#!/usr/bin/env node
// S9-B：qsheet-formula.js 主力函式語義閘門（外殼）。
// 本檔只做兩件事：跑 tests/s9_formula_probe.mjs 的 FIXED 臂，再把結果轉成本倉
// selfcheck 的尾語風格；實際斷言與 BUGGY 對照臂都在探針與 scripts/ 之外維護。
//
// 為什麼獨立成一支而不塞進 qsheet_s1_selfcheck.mjs：S1 那支管的是「試算表外殼按鈕
// 與事件面」，公式求值語意是另一類回歸（錯值是靜默的、不會讓按鈕變紅）。兩者的
// 失敗原因與修復owner不同，混在一起只會讓人看不出到底哪一層壞了。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const probe = path.join(root, 'tests', 's9_formula_probe.mjs');

const r = spawnSync(process.execPath, [probe], { cwd: root, encoding: 'utf8', env: process.env });
const out = (r.stdout || '') + (r.stderr || '');
process.stdout.write(out);

console.log('='.repeat(72));
if (r.status === 0) {
  console.log('自檢結果: PASS — Quire Sheet 公式引擎 (S2 主力函式語意) 通過全部檢查。');
  console.log('='.repeat(72));
  process.exit(0);
}
console.log('自檢結果: FAIL — Quire Sheet 公式引擎 (S2 主力函式語意) 有未通過項。');
console.log('='.repeat(72));
process.exit(r.status ?? 1);
