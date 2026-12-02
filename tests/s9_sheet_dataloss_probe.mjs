/**
 * S9-01 資料遺失紅線探針（Sheet 工作區）。
 *
 * 三類斷言：
 *  (A) 紅線本身：容器明顯有我們讀不進去的內容（圖表／圖片／樞紐／巨集…）且解析出
 *      0 儲存格 → importXlsxBytes 必須丟 EMPTY_OR_UNSUPPORTED_XLSX，不得 silently 成功。
 *  (B) 匯入保真：styles.xml 的粗體／字色／底色／置中／百分比格式必須活著進來，
 *      日期格式顯示成人類日期而非 45000 序列號。
 *  (C) 反向鎖：正常可安全開的檔不得被誤殺；存檔往返必須保留格數與樣式。
 *
 * BUGGY 對照（證明斷言有鑑別力）：
 *   S9_BUGGY_DIR=<還原過的 copy tree> node tests/s9_sheet_dataloss_probe.mjs
 *
 * 用法：node tests/s9_sheet_dataloss_probe.mjs <fixture 目錄>
 *   fixture 由 scratch 的 s9_make_fixtures.py 產生（chart_only / styled / plain 三檔）
 */
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

// BUGGY 模式：把「未修復」的整棵 copy 樹（去 .git）放進 S9_BUGGY_DIR，
// 本探針就從那棵樹匯入模組，用來證明這些斷言在修復前確實是紅的。
const BUGGY = process.env.S9_BUGGY_DIR || '';
if (BUGGY && !existsSync(path.join(BUGGY, 'js/qsheet-xlsx.js'))) {
  console.error(`S9_BUGGY_DIR 指向的樹不完整：${BUGGY}`);
  process.exit(2);
}
const ROOT = BUGGY || process.cwd();
const SRC = BUGGY ? `BUGGY(${BUGGY})` : '工作樹';

const xlsxMod = await import(pathToFileURL(path.join(ROOT, 'js/qsheet-xlsx.js')).href);
const coreMod = await import(pathToFileURL(path.join(ROOT, 'js/qsheet-core.js')).href);
const { QSheetCore } = coreMod;

const DIR = process.argv[2] || '/tmp/s9_fixtures';
for (const f of ['chart_only.xlsx', 'styled.xlsx', 'plain.xlsx']) {
  if (!existsSync(path.join(DIR, f))) {
    console.error(`找不到 fixture：${path.join(DIR, f)}（請先跑 scratch/s9_make_fixtures.py）`);
    process.exit(2);
  }
}
const read = (f) => new Uint8Array(readFileSync(path.join(DIR, f)));

const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); };
/**
 * 斷言過程中拋錯（未修復態常發生，例如方法根本不存在）→ 記一盞紅，不讓整支探針 crash。
 * detail 傳函式而非字串：字串會在斷言「執行前」就被求值，印出的是改動前的舊值，
 * 等於證據欄對著作出的判定說謊（實測過：寫入後應為 OVERWRITTEN，欄位卻顯示 keep）。
 */
const checkSafe = (name, fn, detail = '') => {
  const describe = () => {
    try { return typeof detail === 'function' ? String(detail()) : String(detail); }
    catch (err) { return `(無法取得說明：${err.message})`; }
  };
  try { check(name, !!fn(), describe()); }
  catch (err) { check(name, false, `擲出 ${err.constructor?.name || 'Error'}: ${err.message}`); }
};

async function loadWb(fileName) {
  return xlsxMod.importXlsxBytes(read(fileName));
}

// ---------------------------------------------------------------- (A) 紅線
const chartErr = await loadWb('chart_only.xlsx').then(
  () => null,
  (e) => e,
);
check('僅含圖表的 xlsx 必須被拒開（不得假成功）',
  Boolean(chartErr) && chartErr.code === 'EMPTY_OR_UNSUPPORTED_XLSX',
  chartErr ? `拋出 code=${chartErr.code}` : '未拋錯 = 假成功（開檔顯示空白，存檔即蓋掉原檔）');
check('拒開錯誤必須點名未支援項目（用戶才知道該怎麼辦）',
  Boolean(chartErr) && /圖表/.test(chartErr.message || ''),
  chartErr ? String(chartErr.message).slice(0, 60) : '無錯誤訊息');
check('拒開錯誤必須附 unsupported 清單（供 UI/測試細分）',
  Boolean(chartErr?.unsupported?.some((u) => u.kind === 'chart')),
  JSON.stringify(chartErr?.unsupported || null));

// 紅線不得誤殺：正常檔必須能開（見 (C)），且「有資料但含圖表」的檔必須降級而非拒開
// （降級＝可開、可看、但禁止以原檔名覆寫）。這在 (D) 段用合成檔驗。

// ---------------------------------------------------------------- (B) 匯入保真
const styled = await loadWb('styled.xlsx').catch(() => null);
check('含樣式的檔應可開（僅資料格可讀，不該被紅線誤殺）', Boolean(styled), styled ? 'ok' : '拋錯');
if (styled) {
  const core = new QSheetCore({ fileName: 'styled.xlsx', sheets: styled.sheets });
  const a1 = core.getCell(0, 1, 1)?.style || {};
  const b2 = core.getCell(0, 2, 2) || {};
  check('A1 粗體應活著進來', a1.bold === true, `style=${JSON.stringify(a1)}`);
  check('A1 字色應活著進來', a1.color === '#FF0000', `color=${a1.color}`);
  check('A1 底色應活著進來', a1.bg === '#FFF2CC', `bg=${a1.bg}`);
  check('A1 置中應活著進來', a1.align === 'center', `align=${a1.align}`);
  check('B2 百分比格式應活著進來', b2.style?.numFmt === 'percent', `numFmt=${b2.style?.numFmt}`);
  check('全支援的樣式檔不得被誤標 lossyImport（不喊狼）',
    styled.lossyImport !== true && Array.isArray(styled.unsupported) && styled.unsupported.length === 0,
    `lossyImport=${styled.lossyImport} unsupported=${JSON.stringify(styled.unsupported || null)}`);
}

// 日期顯示：直接驗顯示層（序列號 → 人類日期），不靠 xlsx fixture
const dateCore = new QSheetCore({
  fileName: 'd.xlsx',
  sheets: [{
    name: 'S',
    cells: new Map([
      ['1,1', { raw: '45000', style: { numFmt: 'date' } }],
      ['2,1', { raw: '45000.5', style: { numFmt: 'datetime' } }],
      ['3,1', { raw: '0.75', style: { numFmt: 'time' } }],
      ['4,1', { raw: '45000', style: {} }],
    ]),
    colWidths: new Map(), rowHeights: new Map(), merges: [],
  }],
});
const d1 = dateCore.getCellDisplay(0, 1, 1);
check('date 格式序列號應顯示成人類日期（不再是 45000）',
  d1 !== '45000' && /^2023\D0?3\D15$/.test(d1),
  `實際="${d1}"`);
const d2 = dateCore.getCellDisplay(0, 2, 1);
check('datetime 應含時分（12:00）',
  /^2023\D0?3\D15\s12:00$/.test(d2),
  `實際="${d2}"`);
check('time 應顯示 hh:mm',
  dateCore.getCellDisplay(0, 3, 1) === '18:00',
  `實際="${dateCore.getCellDisplay(0, 3, 1)}"`);
check('無日期格式的 45000 必須仍是 45000（不得無腦轉換）',
  dateCore.getCellDisplay(0, 4, 1) === '45000',
  `實際="${dateCore.getCellDisplay(0, 4, 1)}"`);
check('日期格的公式語意不受影響（SUM 仍加總原始序列號）',
  (() => {
    const c = new QSheetCore({
      fileName: 's.xlsx',
      sheets: [{
        name: 'S',
        cells: new Map([
          ['1,1', { raw: '10', style: {} }],
          ['2,1', { raw: '32', style: {} }],
          ['3,1', { raw: '=SUM(A1:A2)', style: {} }],
        ]),
        colWidths: new Map(), rowHeights: new Map(), merges: [],
      }],
    });
    return c.getEvaluatedValue(0, 3, 1).value === 42;
  })(),
  '=SUM 應得 42');

// ---------------------------------------------------------------- (C) 反向鎖
const plain = await loadWb('plain.xlsx').catch(() => null);
check('正常檔不得被紅線誤殺', Boolean(plain) && plain.sheets[0].cells.size === 6,
  plain ? `格數=${plain.sheets[0].cells.size}` : '被拒開（誤殺）');
check('正常檔不得被標記 lossyImport', Boolean(plain) && plain.lossyImport !== true,
  `lossyImport=${plain?.lossyImport}`);
if (plain) {
  const core = new QSheetCore({ fileName: 'plain.xlsx', sheets: plain.sheets });
  const out = xlsxMod.exportXlsxBytes(core);
  const back = await xlsxMod.importXlsxBytes(out);
  check('正常檔存檔往返應保留全部 6 格',
    back.sheets.reduce((n, s) => n + s.cells.size, 0) === 6,
    `存檔後=${back.sheets.reduce((n, s) => n + s.cells.size, 0)}`);
}

// 樣式往返：匯入→匯出→再匯入，格式必須還在（否則「開檔再存檔」即永久降級）
if (styled) {
  const core = new QSheetCore({ fileName: 'styled.xlsx', sheets: styled.sheets });
  const back = await xlsxMod.importXlsxBytes(xlsxMod.exportXlsxBytes(core));
  const a1 = back.sheets[0].cells.get('1,1')?.style || {};
  const b2 = back.sheets[0].cells.get('2,2')?.style || {};
  check('樣式應通過存檔往返（粗體＋底色＋字色不滅）',
    a1.bold === true && a1.bg === '#FFF2CC' && a1.color === '#FF0000',
    `A1=${JSON.stringify(a1)}`);
  check('百分比格式應通過存檔往返',
    b2.numFmt === 'percent',
    `B2=${JSON.stringify(b2)}`);
}

// ---------------------------------------------------------------- (D) 降級而非拒開
// 「有資料、但含我們無法承載的物件」→ 必須可開、必須標記 lossyImport（由 UI 降唯讀）
const { mkdtempSync, writeFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const zipStore = (files) => {
  // 最小 zip（STORE，無壓縮）：僅供探針合成 fixture 用
  const enc = new TextEncoder();
  const crcTable = [];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcTable[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const lh = new Uint8Array(30 + nb.length), lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, nb.length, true); lh.set(nb, 30);
    locals.push(lh, data);
    const ch = new Uint8Array(46 + nb.length), cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nb.length, true); cv.setUint32(42, offset, true); ch.set(nb, 46);
    centrals.push(ch);
    offset += lh.length + data.length;
  }
  const cdLen = centrals.reduce((n, c) => n + c.length, 0);
  const eo = new Uint8Array(22), ev = new DataView(eo.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true); ev.setUint32(12, cdLen, true);
  ev.setUint32(16, offset, true);
  const all = [...locals, ...centrals, eo];
  const total = all.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
};
const CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
const WB = '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>';
const RELS = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>';
const SHEET_WITH_DATA = '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>';
const MIXED = zipStore([
  ['[Content_Types].xml', CT],
  ['xl/workbook.xml', WB],
  ['xl/_rels/workbook.xml.rels', RELS],
  ['xl/worksheets/sheet1.xml', SHEET_WITH_DATA],
  ['xl/pivotTables/pivotTable1.xml', '<?xml version="1.0"?><pivotTable/>'],
]);
const mixed = await xlsxMod.importXlsxBytes(MIXED).catch((e) => e);
check('有資料但含未支援物件 → 必須可開且標記 lossyImport（走降級，不走拒開）',
  mixed && !mixed.code && mixed.lossyImport === true && mixed.sheets[0].cells.size === 1,
  mixed?.code ? `被拒開：${mixed.code}` : `lossyImport=${mixed?.lossyImport} 格數=${mixed?.sheets?.[0]?.cells?.size}`);
check('降級清單必須點名樞紐分析表',
  Boolean(mixed?.unsupported?.some((u) => u.kind === 'pivotTable')),
  JSON.stringify(mixed?.unsupported || null));

// ---------------------------------------------------------------- (E) core 權威閘門
// 宣稱「閘門在 core 而非只在 UI」就必須直接對 core 驗證：程式化直接呼叫寫入方法
// （繞過 UI）也必須無效，否則探針綠、用戶資料照樣被蓋。
function mkReadOnlyCore() {
  return new QSheetCore({
    fileName: 'ro.xlsx',
    sheets: [{
      name: 'S',
      cells: new Map([['1,1', { raw: 'keep', style: {} }]]),
      colWidths: new Map(), rowHeights: new Map(), merges: [],
    }],
    lossyImport: true,
    unsupported: [{ kind: 'chart', count: 1, label: '圖表' }],
  });
}
{
  const ro = mkReadOnlyCore();
  check('降級載入必須把 core 降為唯讀（readOnly + lossyImport 皆真）',
    ro.state.readOnly === true && ro.state.lossyImport === true,
    `readOnly=${ro.state.readOnly} lossyImport=${ro.state.lossyImport}`);
  checkSafe('唯讀態 canEdit() 必須回 false', () => ro.canEdit() === false, () => `canEdit=${typeof ro.canEdit === 'function' ? ro.canEdit() : '(core 無此方法)'}`);

  const before = ro.getCellRaw(0, 1, 1);
  checkSafe('setCellRaw 在唯讀態必須完全無效（不是只藏 UI 提示）', () => {
    ro.setCellRaw(1, 1, 'OVERWRITTEN'); // 正確簽名 (r, c, raw)——錯序會讓斷言變假綠
    return ro.getCellRaw(0, 1, 1) === before;
  }, () => `嘗試寫入後值=${JSON.stringify(ro.getCellRaw(0, 1, 1))}（應仍為 ${JSON.stringify(before)}）`);

  checkSafe('format 指令在唯讀態不得落地（handled=false 誠實不處理）', () => {
    ro.onCommand('format.bold', null, 'live');
    return !ro.getCell(0, 1, 1)?.style?.bold && ro.commandLog.at(-1)?.handled === false;
  }, () => `style=${JSON.stringify(ro.getCell(0, 1, 1)?.style)} handled=${ro.commandLog.at(-1)?.handled}`);

  checkSafe('edit.clear 在唯讀態不得刪除內容', () => {
    ro.onCommand('edit.clear', null, 'live');
    return ro.getCellRaw(0, 1, 1) === before;
  }, () => `嘗試清除後值=${JSON.stringify(ro.getCellRaw(0, 1, 1))}（應仍為 ${JSON.stringify(before)}）`);

  checkSafe('唯讀態取代必須回傳 0 筆（誠實回報未取代，不是假成功）', () =>
    ro.replaceAll('keep', 'X') === 0 && ro.getCellRaw(0, 1, 1) === before,
    () => `取代回傳=${ro.replaceAll('keep', 'X')} 值=${JSON.stringify(ro.getCellRaw(0, 1, 1))}`);

  checkSafe('唯讀態仍必須放行純視圖指令（凍結/縮放/格線不該被誤鎖）', () => {
    const viewLog = ro.onCommand('view.zoom', '150', 'live');
    return viewLog.handled === true && ro.state.zoom === 150;
  }, () => `zoom=${ro.state.zoom}（應為 150：視圖類指令不該被鎖）`);

  check('唯讀態存檔路徑仍可用（另存是降級檔的正確出口，不得一併封死）',
    (() => { try { return xlsxMod.exportXlsxBytes(ro).length > 0; } catch { return false; } })(),
    'exportXlsxBytes 應仍可產出檔案');
}
// 結構性操作（插列／刪列／插欄／刪欄／排序）在唯讀態同樣不得改動檔案。
// 這五個方法是 S9-A 的公式平移範圍、由另一位做工，紅線閘門必須獨立有鎖，
// 不能只靠對方 selfcheck 自報（detail 一律不得再呼叫會改狀態的方法）。
{
  // fixture 必須讓排序「有事可做」：1×1 選區排序在修復前後都不變，
  // 那盞燈對 sortSelection 無鑑別力（BUGGY 臂實測照綠）。改餵 3×1 未排序資料。
  const ro = new QSheetCore({
    fileName: 'ro.xlsx',
    sheets: [{
      name: 'S',
      cells: new Map([
        ['1,1', { raw: 'keep', style: {} }],
        ['2,1', { raw: '3', style: {} }],
        ['3,1', { raw: '1', style: {} }],
        ['4,1', { raw: '2', style: {} }],
      ]),
      colWidths: new Map([[1, 90]]), rowHeights: new Map([[2, 30]]), merges: [],
    }],
    lossyImport: true,
    unsupported: [{ kind: 'chart', count: 1, label: '圖表' }],
  });
  ro.setSelection(2, 1, 4, 1, 2, 1);
  const snap = () => ({
    cells: [...ro.sheets[0].cells.entries()].map(([k, v]) => `${k}=${v.raw}`).sort().join('|'),
    rows: [...ro.sheets[0].rowHeights.entries()].map(([k, v]) => `${k}:${v}`).join('|'),
    cols: [...ro.sheets[0].colWidths.entries()].map(([k, v]) => `${k}:${v}`).join('|'),
    merges: JSON.stringify(ro.sheets[0].merges),
  });
  const before = snap();
  const structural = [
    ['insertRowAt', () => ro.insertRowAt(1)],
    ['deleteRowAt', () => ro.deleteRowAt(1)],
    ['insertColAt', () => ro.insertColAt(1)],
    ['deleteColAt', () => ro.deleteColAt(1)],
    ['sortSelection', () => ro.sortSelection(true)],
  ];
  for (const [name, fn] of structural) {
    let ret;
    checkSafe(`唯讀態 ${name} 必須回 false 且完全不改檔案狀態`, () => {
      ret = fn();
      return ret === false && JSON.stringify(snap()) === JSON.stringify(before);
    }, () => `${name} 回傳=${JSON.stringify(ret)} 狀態是否改變=${JSON.stringify(snap()) !== JSON.stringify(before)}`);
  }
  let insertLog;
  checkSafe('唯讀態經指令匯流排下達 sheet.insertRow 亦不得落地（handled=false）', () => {
    insertLog = ro.onCommand('sheet.insertRow', null, 'live');
    return insertLog.handled === false && JSON.stringify(snap()) === JSON.stringify(before);
  }, () => `handled=${insertLog?.handled}`);
}

// 反向鎖：正常載入不得被降級狀態污染（上一份降級、這份乾淨 → 必須解鎖）
{
  const ro = mkReadOnlyCore();
  ro.loadWorkbook({
    fileName: 'clean.xlsx',
    sheets: [{ name: 'S', cells: new Map(), colWidths: new Map(), rowHeights: new Map(), merges: [] }],
  });
  check('載入乾淨檔必須解除唯讀（沿用舊旗標會無辜鎖死用戶）',
    ro.state.readOnly === false && (typeof ro.canEdit !== 'function' || ro.canEdit() === true),
    `readOnly=${ro.state.readOnly}`);
  checkSafe('解除唯讀後寫入應恢復有效', () => {
    ro.setCellRaw(1, 1, 'ok'); // 正確簽名 (r, c, raw)
    return ro.getCellRaw(0, 1, 1) === 'ok';
  }, () => `解除後寫入值=${JSON.stringify(ro.getCellRaw(0, 1, 1))}`);
}

// ---------------------------------------------------------------- 輸出
let red = 0;
console.log(`來源：${SRC}`);
for (const r of results) {
  console.log(`${r.ok ? ' 綠' : ' 紅'} ${r.name} — ${r.detail}`);
  if (!r.ok) red += 1;
}
console.log(`\nS9_01_DATALOSS ${red === 0 ? 'GREEN' : 'RED'} 紅=${red}/${results.length}`);
process.exit(red === 0 ? 0 : 1);
