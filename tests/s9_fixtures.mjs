#!/usr/bin/env node
/**
 * S9 fixture 產生器（倉內版）：造四份 xlsx，供「有內容但解析 0 格」的資料遺失紅線
 * 與對話框/唯讀降級探針使用。
 *
 * 為什麼把產生器放進倉庫（而不是留在倉外 scratch）：
 * 原先這支腳本活在 ~/.hermes/cache/scratch/，CI 拿不到 ⇒ 依賴它的探針只能列豁免
 * （gate-coverage 對 s9_sheet_lossy_browser_probe 的豁免理由就是「CI 無該前提」）。
 * 產生日誌是純 stdlib（zipfile 手刻 OOXML，不依賴 openpyxl），沒有環境相依，
 * 沒有理由不能進 CI。放進倉後該豁免項可以退役，那盞燈也才真的擋得住回歸。
 *
 * 用法：node tests/s9_fixtures.mjs [輸出目錄]   （預設 /tmp/s9_fixtures）
 * 成功時把絕對路徑印在最後一行，方便 `export S9F_FIXTURES=$(node tests/s9_fixtures.mjs | tail -1)`。
 *
 * 四份檔的分工（缺一份就會有一盞燈失去判準）：
 * - chart_only.xlsx：有圖表、0 資料格 → 必須「拒開」（EMPTY_OR_UNSUPPORTED_XLSX）
 * - pivot_mixed.xlsx：有資料、含完全無法承載的樞紐分析表 → 必須「可開但降唯讀」
 * - styled.xlsx：有資料＋樣式 → 樣式匯入不該被誤判成缺口
 * - plain.xlsx：乾淨有資料 → 反向鎖，證明紅線不會誤殺可安全開的檔
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PY_SRC = path.join(ROOT, 'tests', 's9_fixtures.py');
const out = process.argv[2] || '/tmp/s9_fixtures';

if (!fs.existsSync(PY_SRC)) {
  console.error(`找不到產生器原始檔：${PY_SRC}`);
  process.exit(1);
}
fs.mkdirSync(out, { recursive: true });
try {
  const r = execFileSync('python3', [PY_SRC, out], { encoding: 'utf8' });
  process.stdout.write(r);
} catch (err) {
  console.error('fixture 產生失敗（python3 不可用或腳本錯誤）：', err.message);
  process.exit(1);
}
const REQUIRED = ['chart_only.xlsx', 'pivot_mixed.xlsx', 'styled.xlsx', 'plain.xlsx'];
const missing = REQUIRED.filter((f) => !fs.existsSync(path.join(out, f)));
if (missing.length) {
  console.error(`產生後仍缺：${missing.join('、')}（不得以半成品當前提繼續跑）`);
  process.exit(1);
}
console.log(out);
