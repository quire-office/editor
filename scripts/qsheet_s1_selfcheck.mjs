/**
 * Quire Sheet 試算表編輯器外殼 (S1) 自動驗收與完整性檢查（免瀏覽器 Node.js 閘門）
 *
 * 對齊 scripts/wordui_u1_selfcheck.mjs 風格：
 * 1. 驗證必要檔案存在與 index.html 路由接線
 * 2. 驗證零外部網路／零 CDN／零外部字型依賴
 * 3. 驗證 sheet.html 100% 指令按鈕具備誠實 data-requirement 與 aria-label
 * 4. 直接於 Node.js ESM 載入 qsheet-formula.js、qsheet-core.js、qsheet-xlsx.js 執行完整功能與往返測試
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;

function ok(msg) { console.log(`  ✓ ${msg}`); }
function fail(msg) { failed++; console.error(`  ✗ ${msg}`); }

console.log('======================================================================');
console.log(' Quire Sheet 試算表編輯器外殼 (S1) 自動驗收與完整性檢查');
console.log('======================================================================\n');

// [檢查 1] 必要檔案存在性與路由接線
console.log('[檢查 1] 驗證必要外殼檔案與起始頁路由...');
const requiredFiles = [
  'sheet.html',
  'css/sheet.css',
  'js/qsheet-formula.js',
  'js/qsheet-xlsx.js',
  'js/qsheet-core.js',
  'js/qsheet-ui.js',
  'index.html',
];
for (const rel of requiredFiles) {
  if (fs.existsSync(path.join(ROOT, rel))) ok(rel);
  else fail(`缺少必要檔案: ${rel}`);
}
// CSP 外部化（X-HIGH-03）後路由邏輯在 js/home.js，index.html 只剩容器；
// 兩個檔案合併檢查才算接通。
const indexHtml =
  fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8') +
  fs.readFileSync(path.join(ROOT, 'js/home.js'), 'utf8');
if (indexHtml.includes('./sheet.html') && indexHtml.includes('.xlsx')) {
  ok('index.html＋js/home.js 已接通 .xlsx/.csv 路由至 ./sheet.html');
} else {
  fail('index.html＋js/home.js 尚未接通 ./sheet.html 路由');
}

// [檢查 2] 零外部網路與零外部字型依賴
console.log('\n[檢查 2] 驗證零外部網路與零外部字型依賴...');
const sheetHtml = fs.readFileSync(path.join(ROOT, 'sheet.html'), 'utf8');
const sheetCss = fs.readFileSync(path.join(ROOT, 'css/sheet.css'), 'utf8');
const extRe = /https?:\/\/|@import\s+url\(|fonts\.googleapis\.com|cdn\./i;
if (!extRe.test(sheetHtml)) ok('sheet.html 零外部網路依賴');
else fail('sheet.html 偵測到外部連結');
if (!extRe.test(sheetCss)) ok('css/sheet.css 零外部網路依賴');
else fail('css/sheet.css 偵測到外部連結');

// [檢查 3] data-requirement 與 aria-label 誠實標記
console.log('\n[檢查 3] 掃描 sheet.html 指令按鈕之 data-requirement 與 aria-label...');
const btnRe = /<button\b([^>]*)>/g;
let totalBtns = 0, liveBtns = 0, pendingBtns = 0, missingReq = 0, missingAria = 0;
let m;
while ((m = btnRe.exec(sheetHtml)) !== null) {
  const attrs = m[1];
  if (!attrs.includes('data-cmd=')) continue;
  totalBtns++;
  const reqM = /data-requirement="([^"]+)"/.exec(attrs);
  if (!reqM) missingReq++;
  else if (reqM[1] === 'live') liveBtns++;
  else if (reqM[1].startsWith('pending:')) pendingBtns++;
  else missingReq++;
  if (!/aria-label="[^"]+"/.test(attrs)) missingAria++;
}
console.log(`  - 指令按鈕總數: ${totalBtns}（live: ${liveBtns}, pending: ${pendingBtns}）`);
if (missingReq === 0 && totalBtns >= 25) ok('100% 指令按鈕皆具備誠實 data-requirement 標記');
else fail(`按鈕標記不完整: missingReq=${missingReq}, total=${totalBtns}`);
if (missingAria === 0) ok('100% 指令按鈕皆具備 aria-label 無障礙標籤');
else fail(`缺少 aria-label 按鈕數: ${missingAria}`);

// [檢查 4] 無 DOM 核心邏輯、公式引擎與 XLSX/CSV 往返測試
console.log('\n[檢查 4] Node.js ESM 無頭驗證（公式引擎、QSheetCore、XLSX/CSV 往返）...');
try {
  const { QSheetCore, createSampleWorkbook } = await import('../js/qsheet-core.js');
  const { shiftFormulaRefs } = await import('../js/qsheet-formula.js');
  const { exportXlsxBytes, importXlsxBytes, exportCsvText, importCsvText } = await import('../js/qsheet-xlsx.js');

  // 4.1 示範活頁簿跨表公式求值
  const core = new QSheetCore(createSampleWorkbook());
  assert.equal(core.sheets.length, 2);
  // 研發部實際支出 = 245000 + 178000 = 423000
  assert.equal(core.getEvaluatedValue(0, 3, 3).value, 423000);
  // 總核定預算 = 480000+220000+310000+260000 = 1270000
  assert.equal(core.getEvaluatedValue(0, 7, 2).value, 1270000);
  // 最高支出部門 = 研發部
  assert.equal(core.getEvaluatedValue(0, 9, 2).value, '研發部');
  ok('示範活頁簿跨表 SUMIF / SUM / INDEX-MATCH / IF 求值正確');

  // 4.2 循環引用偵測
  core.setCellRaw(12, 1, '=B12+1');
  core.setCellRaw(12, 2, '=A12+1');
  assert.equal(core.getEvaluatedValue(0, 12, 1).kind, 'error');
  assert.equal(core.getEvaluatedValue(0, 12, 1).value, '#CIRC!');
  ok('循環引用偵測回報 #CIRC! 無無限遞迴');

  // 4.3 Undo / Redo 多步還原
  assert.equal(core.undo(), true);
  assert.equal(core.undo(), true);
  assert.equal(core.getCellRaw(0, 12, 1), '');
  assert.equal(core.redo(), true);
  assert.equal(core.getCellRaw(0, 12, 1), '=B12+1');
  core.undo();
  ok('多步 Undo / Redo 狀態一致');

  // 4.4 複製貼上相對公式位移（保留 $ 鎖定）
  assert.equal(shiftFormulaRefs('SUM($A$1:B2)+C3', 2, 1), 'SUM($A$1:C4)+D5');
  core.setSelection(3, 4, 3, 4); // D3 (=B3-C3)
  core.onCommand('edit.copy');
  core.setSelection(11, 4, 11, 4);
  core.onCommand('edit.paste');
  assert.equal(core.getCellRaw(0, 11, 4), '=B11-C11');
  core.undo();
  ok('剪貼簿複製貼上自動位移相對公式參照');

  // 4.5 列增刪、合併格、多工作表、指令日誌
  core.onCommand('sheet.addSheet');
  assert.equal(core.sheets.length, 3);
  assert.equal(core.renameSheet(2, '測試分頁'), true);
  core.setCellRaw(1, 1, '30');
  core.setCellRaw(2, 1, '10');
  core.setCellRaw(3, 1, '20');
  core.setSelection(1, 1, 3, 1);
  core.onCommand('data.sortAsc');
  assert.equal(core.getEvaluatedValue(2, 1, 1).value, 10);
  assert.equal(core.getEvaluatedValue(2, 3, 1).value, 30);
  assert.equal(core.deleteSheet(2), true);
  assert.equal(core.sheets.length, 2);
  assert.ok(core.commandLog.length >= 4);
  ok('多工作表 CRUD、排序與 onCommand 指令匯流排正常');

  // 4.6 .xlsx 匯出 → 重新匯入往返驗證
  const xlsxBytes = exportXlsxBytes(core);
  assert.ok(xlsxBytes.length > 500);
  const reimported = await importXlsxBytes(xlsxBytes);
  assert.equal(reimported.sheets.length, 2);
  assert.equal(reimported.sheets[0].name, 'Q4 預算總覽');
  assert.equal(reimported.sheets[0].merges.length, 1);
  const core2 = new QSheetCore({ fileName: 'roundtrip.xlsx', sheets: reimported.sheets });
  assert.equal(core2.getEvaluatedValue(0, 7, 2).value, 1270000);
  assert.equal(core2.getEvaluatedValue(0, 3, 3).value, 423000);
  ok(`.xlsx 匯出與重新匯入往返一致（${xlsxBytes.length} bytes）`);

  // 4.7 .csv 匯出 → 重新匯入往返驗證
  const csv = exportCsvText(core, 1);
  assert.ok(csv.includes('雲端測試主機與 CI'));
  const csvWb = importCsvText(csv, '部門明細');
  assert.equal(csvWb.sheets[0].cells.get('2,2').raw, '雲端測試主機與 CI');
  ok('.csv UTF-8 BOM 匯出與重新匯入一致');
} catch (err) {
  fail(`Node.js 功能驗證失敗: ${err.stack || err}`);
}

// [檢查 5] S9-A：結構性操作（插列／刪列／插欄／刪欄）與排序的公式參照重寫閘門。
// 直接匯入 tests/s9_core_structural_probe.mjs 跑——它自帶 BUGGY 對照臂：FIXED 臂必全綠、
// BUGGY 臂必紅（拔掉修復都不會紅＝斷言無鑑別力，同樣判 FAIL），兩關都過才算通過。
console.log('\n[檢查 5] S9-A 結構性參照重寫／排序包絡閘門（含 BUGGY 鑑別力對照）...');
try {
  const { runS9CoreStructuralProbe } = await import('../tests/s9_core_structural_probe.mjs');
  const res = await runS9CoreStructuralProbe({ log: () => {} }); // 細節由探針自身輸出時再看
  if (res.fixedFailed !== 0) {
    fail(`S9-A FIXED 臂 ${res.fixedFailed} 條紅燈：${res.failedNames.filter((n) => !n.includes('BUGGY')).slice(0, 3).join('；')}`);
  } else {
    ok(`S9-A 結構性參照重寫／整列排序斷言全綠（FIXED 臂 ${res.total - res.buggyTotal} 條）`);
  }
  if (res.buggyRed === 0) {
    fail('S9-A BUGGY 對照臂全綠——斷言無鑑別力（拔掉修復都不會紅），不接受只交綠燈');
  } else {
    ok(`S9-A BUGGY 對照臂 ${res.buggyRed}/${res.buggyTotal} 條變紅（鑑別力成立）`);
  }
} catch (err) {
  fail(`S9-A 探針載入／執行失敗: ${err.stack || err}`);
}

// [檢查 6] S9-D：按鈕標籤機械鎖——把「標籤宣稱」與「真實實作狀態」釘在一起。
// 匯入 tests/s9_ui_label_lock_probe.mjs：靜態臂（L1–L9 查標籤／接手面／payload／缺口實據／
// 文案動詞兌現／動態控件 title 宣稱）＋ BUGGY 對照臂（逐條拔鎖，拔了不紅＝裝飾鎖，直接判 FAIL）
// ＋真瀏覽器臂
// （CDP Input.dispatchMouseEvent 真滑鼠逐鈕點擊：掛 live 必有用戶可觀察效果、掛 pending 必零效果）。
// 誠實債紅線：掛 live 卻零反應＝高報（比掛 pending 更糟）；做完卻掛 pending＝低報（撒謊兼勸退）。
console.log('\n[檢查 6] S9-D 按鈕標籤機械鎖（標籤 vs 實作；含真滑鼠逐鈕查證與 BUGGY 鑑別力對照）...');
try {
  const { runS9LabelLockProbe } = await import('../tests/s9_ui_label_lock_probe.mjs');
  const res = await runS9LabelLockProbe({ log: null }); // 細節由探針自身輸出時再看
  if (res.staticFailed !== 0) {
    fail(`S9-D 標籤與實作不符 ${res.staticFailed} 條紅燈：${res.failedDetails.filter((d) => !d.startsWith('BUGGY') && !d.startsWith('B')).slice(0, 3).join('；')}`);
  } else {
    ok(`S9-D 標籤機械鎖靜態臂全綠（${res.staticTotal} 條：live 鈕必被接手／pending 鈕必零副作用／文案動詞與動態控件 title 必兌現）`);
  }
  if (res.buggyCaught === 0) {
    fail('S9-D BUGGY 對照臂全綠——鎖無鑑別力（拔掉都不會紅），不接受只交綠燈');
  } else if (res.buggyCaught !== res.buggyTotal) {
    fail(`S9-D BUGGY 對照臂只抓到 ${res.buggyCaught}/${res.buggyTotal} 種拔鎖（漏抓＝那幾條鎖是裝飾）`);
  } else {
    ok(`S9-D BUGGY 對照臂 ${res.buggyCaught}/${res.buggyTotal} 種拔鎖全變紅（鑑別力成立）`);
  }
  if (res.browserFailed !== 0) {
    fail(`S9-D 真滑鼠臂 ${res.browserFailed} 條紅燈：${res.failedDetails.filter((d) => d.startsWith('B')).slice(0, 3).join('；')}`);
  } else if (res.browserTotal === 0) {
    // 真滑鼠臂未執行＝具名跳過，不得冒充通過（與 scripts/gate_report.mjs 同口徑）：
    // 本地預設 rc 不阻斷但逐條具名；CI 的 QUIRE_GATE_STRICT=1 一律算紅。
    const reason = res.browserSkipReason || '未知原因（探針沒講為什麼跳）';
    console.log(`  [SKIP] S9-D 真滑鼠逐鈕查證臂（${reason}）`);
    console.log('  [未執行] S9-D 真滑鼠逐鈕查證臂 — 前提缺件 ⇒ 丟了它會漏：掛 live 卻零反應的高報鈕（靜態臂查得出「無人接手」，查不出「接了手但沒副作用」）');
    if (process.env.QUIRE_GATE_STRICT === '1') {
      fail('S9-D 真滑鼠臂未執行且處於嚴格模式（QUIRE_GATE_STRICT=1）——跳過不得冒充通過');
    }
  } else {
    ok(`S9-D 真滑鼠臂全綠（${res.browserTotal} 條：逐鈕 CDP 真點擊，掛 live 有反應、掛 pending 零反應）`);
  }
  if (res.cleanup) res.cleanup();
} catch (err) {
  fail(`S9-D 標籤機械鎖探針載入／執行失敗: ${err.stack || err}`);
}

console.log('\n======================================================================');
if (failed === 0) {
  console.log(' 自檢結果: PASS — Quire Sheet 試算表編輯器外殼 (S1) 通過全部檢查。');
  console.log('======================================================================');
} else {
  console.error(` 自檢結果: FAIL — 共有 ${failed} 項檢查失敗。`);
  console.log('======================================================================');
  process.exit(1);
}
