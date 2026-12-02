#!/usr/bin/env node
// S9-F：自訂對話框取代原生 alert/confirm/prompt 的閘門（外殼）。
// 只做兩件事：跑 tests/s9_dialog_probe.mjs，再把結果轉成成本倉 selfcheck 尾語風格；
// 斷言本體與 BUGGY 對照臂都在探針裡（scratch/s9f_discrimination.py 負責證明它有牙）。
//
// 獨立成一支的理由同 S2：這條紅線是「全站 UI 行為規範」，不屬於 Sheet 外殼按鈕盤點
// （S1）的範圍；混進去會讓「按鈕標籤過期」與「有人偷偷用回原生框」兩類回歸共用一盞燈。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const probe = path.join(root, 'tests', 's9_dialog_probe.mjs');

const r = spawnSync(process.execPath, [probe], { cwd: root, encoding: 'utf8', env: process.env });
process.stdout.write((r.stdout || '') + (r.stderr || ''));

console.log('='.repeat(72));
if (r.status === 0) {
  console.log('自檢結果: PASS — Quire 自訂對話框規範 (S3 零原生 alert/confirm/prompt) 通過全部檢查。');
  console.log('='.repeat(72));
  process.exit(0);
}
console.log('自檢結果: FAIL — Quire 自訂對話框規範 (S3) 有未通過項。');
console.log('='.repeat(72));
process.exit(r.status ?? 1);
