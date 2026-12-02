#!/usr/bin/env node
/**
 * gate_honesty_docx_fixture.mjs — 產出 u4f 表格覆蓋層探針所需的「含表格 .docx」（S9-E）
 *
 * 為什麼要有這支：tests/u4f_table_overlay_caret_probe.mjs 明寫「探針不自帶文件」，
 * 沒給 QUIRE_U4F_DOCX 就 exit 2。CI 從不設該變數 ⇒ 那段真瀏覽器斷言從未執行，
 * 屬「前提缺件所以整段沒跑」的形態。本腳本用真引擎產一份含 2×2 表格、且儲存格
 * 有字的 .docx，讓那段斷言在 CI 真的跑。
 *
 * 用法：node tests/gate_honesty_docx_fixture.mjs [輸出檔]  （預設 <tmp>/gate_honesty_table.docx）
 *      成功時最後一列印絕對路徑，rc=0。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { EngineAdapter } = await import(path.join(ROOT, 'js/engine-adapter.js'));

const OUT = process.argv[2] || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-honesty-docx-')), 'gate_honesty_table.docx');
const a = new EngineAdapter();
await a.init();
a.openDefaultSample();
const last = a.paragraphCount() - 1;
a.insertTable(2, 2, { afterPara: last });
const sum = JSON.parse(a.engine.tables_summary_json()).at(-1);
a.typeAt(sum.para_start, 0, '表格覆蓋層');
const bytes = a.save();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, bytes);
if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
  console.error(`產物不是 ZIP（頭=${bytes[0]},${bytes[1]}）`);
  process.exit(1);
}
const back = new EngineAdapter();
await back.init();
back.openFile(bytes, path.basename(OUT));
const backSum = JSON.parse(back.engine.tables_summary_json()).at(-1);
const txt = back.paragraphText(backSum.para_start) || '';
if (!txt.includes('表格覆蓋層')) {
  console.error(`產物自驗失敗：回讀「${txt}」不含預期文字`);
  process.exit(1);
}
console.error(`已產出 .docx（${bytes.length} B，表格 para_start=${backSum.para_start}，回讀=${JSON.stringify(txt.slice(0, 12))}）`);
console.log(OUT);
process.exit(0);
