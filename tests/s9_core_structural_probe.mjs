/**
 * S9-A 探針：結構性操作（插列／刪列／插欄／刪欄）與排序必須同步重寫公式參照，
 * 且單欄排序不得撕裂資料列。
 *
 * 鑑別力紀律（本專案鐵律 3）：斷言不能只交綠燈。本檔自帶 BUGGY 對照臂——把修復從
 * 「記憶體中的模組原始碼」拔掉（寫進 os.tmpdir 的暫存檔，不落工作樹、不動 git），
 * 再重跑同一組斷言：BUGGY 臂必紅才算斷言真的有鑑別力。任何一處拔不掉會直接丟錯
 * （拔不掉＝對照失效，不能默認通過）。
 *
 * 全部走真事件路徑：core.onCommand('sheet.insertRow'…)／core.insertRowAt() 等公開入口，
 * 不直接竄改內部 Map。
 *
 * 同時被 scripts/qsheet_s1_selfcheck.mjs 以 runS9CoreStructuralProbe() 匯入當閘門，
 * 也可單獨 `node tests/s9_core_structural_probe.mjs` 執行。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const CORE_PATH = path.resolve(HERE, '../js/qsheet-core.js');
const FORMULA_PATH = path.resolve(HERE, '../js/qsheet-formula.js');

// ---------------------------------------------------------------- 測試材料
//
// 「部門明細」是被跨表引用的那張表；「總覽」以三種方式引用它——
//   B2 = SUM(部門明細!$C$2:$C$4)   跨表＋$ 鎖定範圍（插列必須長、刪列必須縮）
//   B4 = $B$2+1                    本表 $ 鎖定單格（動明細時絕對不能跟著動）
//   B5 = 部門明細!C4+0             跨表單格（該列換位時必須跟隨、被刪時必須 #REF!）
// 這三個就是「靜默錯值」最容易藏身的三種形狀。

function makeFixture() {
  return {
    fileName: 'S9-A.xlsx',
    sheets: [
      {
        name: '總覽',
        cells: new Map([
          ['1,1', { raw: '項目', style: {} }],
          ['1,2', { raw: '數值', style: {} }],
          ['2,1', { raw: '全部金額', style: {} }],
          ['2,2', { raw: '=SUM(部門明細!$C$2:$C$4)', style: {} }],
          ['4,1', { raw: '錨定', style: {} }],
          ['4,2', { raw: '=$B$2+1', style: {} }],
          ['5,1', { raw: '單筆', style: {} }],
          ['5,2', { raw: '=部門明細!C4+0', style: {} }],
        ]),
        colWidths: new Map(),
        rowHeights: new Map(),
        merges: [],
      },
      {
        name: '部門明細',
        cells: new Map([
          ['1,1', { raw: '部門', style: {} }],
          ['1,2', { raw: '項目', style: {} }],
          ['1,3', { raw: '金額', style: {} }],
          ['2,1', { raw: '研發部', style: {} }],
          ['2,2', { raw: '雲端主機', style: {} }],
          ['2,3', { raw: '100', style: {} }],
          ['3,1', { raw: '研發部', style: {} }],
          ['3,2', { raw: '壓測工具', style: {} }],
          ['3,3', { raw: '50', style: {} }],
          ['4,1', { raw: '設計部', style: {} }],
          ['4,2', { raw: '字型授權', style: {} }],
          ['4,3', { raw: '70', style: {} }],
          ['5,1', { raw: '合計', style: {} }],
          ['5,2', { raw: '=SUM(C2:C4)', style: {} }],
        ]),
        colWidths: new Map([[3, 120]]),
        rowHeights: new Map([[4, 24], [5, 28]]),
        merges: [],
      },
    ],
  };
}

// ---------------------------------------------------------------- BUGGY 對照臂

const BUGGY_EDITS = [
  // 本體：五個方法不再重寫公式／不再包絡整列（＝修復前的行為）
  ['insertRowAt 公式重寫',
    "const report = this._rewriteFormulasForStructure({ axis: 'row', op: 'insert', at: rowIdx, sheetIdx: this.activeSheetIndex });",
    "const report = { changedCells: 0, broken: 0 }; // BUGGY-replay"],
  ['deleteRowAt 公式重寫',
    "const report = this._rewriteFormulasForStructure({ axis: 'row', op: 'delete', at: rowIdx, sheetIdx: this.activeSheetIndex });",
    "const report = { changedCells: 0, broken: 0 }; // BUGGY-replay"],
  ['insertColAt 公式重寫',
    "const report = this._rewriteFormulasForStructure({ axis: 'col', op: 'insert', at: colIdx, sheetIdx: this.activeSheetIndex });",
    "const report = { changedCells: 0, broken: 0 }; // BUGGY-replay"],
  ['deleteColAt 公式重寫',
    "const report = this._rewriteFormulasForStructure({ axis: 'col', op: 'delete', at: colIdx, sheetIdx: this.activeSheetIndex });",
    "const report = { changedCells: 0, broken: 0 }; // BUGGY-replay"],
  ['sortSelection 整列包絡',
    'const span = this._sortSpan(sheet, r1, r2, c1, c2);',
    'const span = { c1, c2, outsideCols: 0, expanded: false }; // BUGGY-replay：只搬被選欄'],
  ['sortSelection 公式跟隨',
    'const remap = this._remapFormulasForRowPermutation({ rowPerm, sheetIdx: this.activeSheetIndex });',
    'const remap = { changedCells: 0 }; // BUGGY-replay：公式不跟隨'],
  // 純函式本體也拔：讓每個 token 都被判定「不屬於本表」→ 整支等於不作為
  ['shiftRefsForStructure 本體',
    '  const affects = (qual) => (qual ?? owner) === target;',
    '  const affects = () => false; // BUGGY-replay：一律視為別表 → 不作為'],
  ['remapRefsForRowPermutation 本體',
    '    const dest = rowPerm.get(t.row);',
    '    const dest = undefined; // BUGGY-replay：一律視為區間外 → 不作為'],
  // 附帶缺陷：刪列不再平移列高、刪欄不再平移欄寬
  ['deleteRowAt 列高平移',
    '    const nextHeights = new Map();\n    for (const [r, h] of sheet.rowHeights.entries()) {\n      if (r === rowIdx) continue;\n      nextHeights.set(r > rowIdx ? r - 1 : r, h);\n    }\n    sheet.rowHeights = nextHeights;\n',
    ''],
  ['deleteColAt 欄寬平移',
    '    const nextWidths = new Map();\n    for (const [c, w] of sheet.colWidths.entries()) {\n      if (c === colIdx) continue;\n      nextWidths.set(c > colIdx ? c - 1 : c, w);\n    }\n    sheet.colWidths = nextWidths;\n',
    ''],
];

/** 在工作樹之外產出「拔掉修復」的 core，回傳其 module。 */
async function importBuggyCore() {
  let src = fs.readFileSync(CORE_PATH, 'utf8');
  for (const [label, from, to] of BUGGY_EDITS) {
    if (!src.includes(from)) {
      throw new Error(`BUGGY 對照臂無法拔除「${label}」（原始碼已變動，請同步本探針）`);
    }
    src = src.split(from).join(to);
  }
  // 暫存檔找不到相對路徑的 formula 模組，改成絕對 file URL
  src = src.replace(
    "import * as formulaMod from './qsheet-formula.js';",
    `import * as formulaMod from ${JSON.stringify(pathToFileURL(FORMULA_PATH).href)};`,
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's9a-buggy-'));
  const file = path.join(dir, 'qsheet-core.buggy.js');
  fs.writeFileSync(file, src, 'utf8');
  const mod = await import(pathToFileURL(file).href);
  // 暫存檔一載入就沒用了（模組已在記憶體）：立刻清掉，不在暫存區留垃圾。
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清不掉不影響判定 */ }
  return mod;
}

// ---------------------------------------------------------------- 斷言主體

export async function runS9CoreStructuralProbe({ log = (s) => console.log(s) } = {}) {
  const results = [];
  const t = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    results.push({ name, ok });
    log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `（got=${JSON.stringify(got)} want=${JSON.stringify(want)}）`}`);
  };
  const tOk = (name, pred, detail = '') => {
    results.push({ name, ok: Boolean(pred) });
    log(`  ${pred ? '✓' : '✗'} ${name}${pred ? '' : `（${detail}）`}`);
  };

  for (const arm of ['FIXED', 'BUGGY']) {
    const mod = arm === 'FIXED' ? await import('../js/qsheet-core.js') : await importBuggyCore();
    const { QSheetCore, shiftRefsForStructure, remapRefsForRowPermutation } = mod;
    const tag = arm === 'FIXED' ? '' : '［BUGGY 必紅］';
    log(`\n  —— S9-A 結構性參照重寫與排序包絡（${arm} 臂）——`);

    // ---- 1) 純函式層：座標規則本體
    const S = (f, o) => shiftRefsForStructure(f, o).text;
    t(`${tag}插列：範圍跨插入點 → 長一格（SUM(C2:C4)→C2:C5）`,
      S('=SUM(C2:C4)', { axis: 'row', op: 'insert', at: 2, targetSheet: '部門明細' }), '=SUM(C2:C5)');
    t(`${tag}插列：$ 鎖定的跨表範圍端點也照樣位移（不是悄悄改指隔壁格）`,
      S('=SUM(部門明細!$C$2:$C$4)', { axis: 'row', op: 'insert', at: 3, targetSheet: '部門明細' }),
      '=SUM(部門明細!$C$2:$C$5)');
    t(`${tag}刪列：指向被刪列的跨表單格 → 誠實 #REF!（表限定名一併移除）`,
      S('=部門明細!C4+0', { axis: 'row', op: 'delete', at: 4, targetSheet: '部門明細' }), '=#REF!+0');
    t(`${tag}刪列：範圍終點落在被刪列 → 終點吸收（不整組炸掉）`,
      S('=SUM(C2:C4)', { axis: 'row', op: 'delete', at: 4, targetSheet: '部門明細' }), '=SUM(C2:C3)');
    t(`${tag}跨表隔離：動「總覽」不得改到指向「部門明細」的參照`,
      S('=SUM(部門明細!$C$2:$C$4)', { axis: 'row', op: 'insert', at: 1, targetSheet: '總覽' }),
      '=SUM(部門明細!$C$2:$C$4)');
    t(`${tag}雙引號字串內的 A1 不是參照（字串原樣、外面的照動）`,
      S('=IF(B2>0,"B2 大",B2)', { axis: 'row', op: 'insert', at: 1, targetSheet: 'S' }), '=IF(B3>0,"B2 大",B3)');
    t(`${tag}函式名 SUMIF 不被當成範圍切開`,
      S('=SUMIF(A3:A6,B2,C3:C6)', { axis: 'row', op: 'insert', at: 1, targetSheet: 'S' }),
      '=SUMIF(A4:A7,B3,C4:C7)');
    t(`${tag}整欄範圍 A:C 插欄 at A → 吸收新欄成 A:D`,
      S('=SUM(A:C)', { axis: 'col', op: 'insert', at: 1, targetSheet: 'S' }), '=SUM(A:D)');
    t(`${tag}既有 #REF! 不被二次改寫`,
      S('=B2+#REF!', { axis: 'row', op: 'insert', at: 1, targetSheet: 'S' }), '=B3+#REF!');
    const perm = new Map([[2, 3], [3, 2]]);
    t(`${tag}排序：指向被排序單格的參照跟隨該筆資料（$ 鎖定也照跟）`,
      remapRefsForRowPermutation('=$B$2+C2', { rowPerm: perm, targetSheet: 'S' }).text, '=$B$3+C3');
    t(`${tag}排序：範圍 token 原樣不動（端點各自換算會縮成反向範圍）`,
      remapRefsForRowPermutation('=SUM(B2:B3)', { rowPerm: perm, targetSheet: 'S' }).text, '=SUM(B2:B3)');
    t(`${tag}排序：限定別表的 token 不動`,
      remapRefsForRowPermutation('=其他!B2+B2', { rowPerm: perm, targetSheet: 'S' }).text, '=其他!B2+B3');

    // ---- 2) 經真指令路徑：在「部門明細」插列
    {
      const core = new QSheetCore(makeFixture());
      core.selectSheet(1);
      core.setSelection(2, 1);
      core.onCommand('sheet.insertRow');
      t(`${tag}插列後跨表 $ 鎖定範圍長一格`,
        core.getCellRaw(0, 2, 2), '=SUM(部門明細!$C$2:$C$5)');
      t(`${tag}插列後本表 $ 錨定未被誤動（動的是明細表，$B$2 屬總覽）`,
        core.getCellRaw(0, 4, 2), '=$B$2+1');
      t(`${tag}插列後指向明細 C4 的單格跟隨下移（C4→C5）`,
        core.getCellRaw(0, 5, 2), '=部門明細!C5+0');
      t(`${tag}插列後明細合計範圍長一格（原第 5 列下移到第 6 列）`,
        core.getCellRaw(1, 6, 2), '=SUM(C2:C5)');
      t(`${tag}插列回報不藏破損（broken=0）`, core.lastStructureReport.broken, 0);
      core.undo();
      t(`${tag}undo 完整還原公式字串（插列可回退，不留半套）`,
        core.getCellRaw(0, 2, 2), '=SUM(部門明細!$C$2:$C$4)');
      core.redo();
      t(`${tag}redo 再套用一致（堆疊往返不跑味）`,
        core.getCellRaw(0, 2, 2), '=SUM(部門明細!$C$2:$C$5)');
      // 填進新插入那列的金額必須被既有公式吃進去
      core.setCellRaw(2, 3, '30');
      t(`${tag}新插入列的金額納入跨表 SUM（440→250 級距正確）`,
        core.getEvaluatedValue(0, 2, 2).value, 250);
    }

    // ---- 3) 刪列：被刪列的參照誠實標錯，跨過的參照下移
    {
      const core = new QSheetCore(makeFixture());
      core.selectSheet(1);
      core.setSelection(4, 1);
      core.onCommand('sheet.deleteRow'); // 刪掉「設計部 字型授權 70」
      t(`${tag}刪列後合計範圍縮一格（原第 5 列上移到第 4 列）`,
        core.getCellRaw(1, 4, 2), '=SUM(C2:C3)');
      t(`${tag}刪列後合計值正確（100+50=150）`,
        core.getEvaluatedValue(1, 4, 2).value, 150);
      core.selectSheet(0);
      t(`${tag}刪列後指向被刪列的參照降為 #REF!（連表限定名一起消失，對齊 Excel 寫法）`,
        core.getCellRaw(0, 5, 2), '=部門明細!C4+0'.replace('部門明細!C4', '#REF!'));
      t(`${tag}該格求值如實回報 error（用戶看得見壞了，不是拿到錯值）`,
        core.getEvaluatedValue(0, 5, 2).kind, 'error');
      tOk(`${tag}刪列回報記下破損數（broken≥1，誠實不藏）`,
        core.lastStructureReport.broken >= 1, `broken=${core.lastStructureReport.broken}`);
      t(`${tag}刪列後跨表 SUM 範圍同步縮（值 150）`,
        core.getEvaluatedValue(0, 2, 2).value, 150);
      t(`${tag}列高跟著上移（原第 5 列 28px → 第 4 列）`,
        core.sheets[1].rowHeights.get(4), 28);
      t(`${tag}被刪列的列高不再殘留（第 5 列無高度）`,
        core.sheets[1].rowHeights.has(5), false);
    }

    // ---- 4) 插欄／刪欄
    {
      const core = new QSheetCore(makeFixture());
      core.selectSheet(1);
      core.setSelection(1, 3);
      core.onCommand('sheet.insertCol'); // 在 C 欄前插一欄
      t(`${tag}插欄後合計範圍吸收新空欄（Excel 語意：SUM(C2:C4)→C2:D4）`,
        core.getCellRaw(1, 5, 2), '=SUM(C2:D4)');
      t(`${tag}欄寬跟著右移（原第 3 欄 120px → 第 4 欄）`,
        core.sheets[1].colWidths.get(4), 120);
      core.setSelection(1, 3);
      core.onCommand('sheet.deleteCol'); // 刪掉剛插的空欄
      t(`${tag}插欄＋刪欄往返後公式回到等價寫法`,
        core.getCellRaw(1, 5, 2), '=SUM(C2:C4)');
      t(`${tag}欄寬往返回到原位（第 3 欄 120px）`,
        core.sheets[1].colWidths.get(3), 120);
      core.setSelection(1, 3);
      core.onCommand('sheet.deleteCol'); // 直接刪掉金額欄
      t(`${tag}刪金額欄後合計降為 #REF!（不悄悄改指項目欄）`,
        core.getCellRaw(1, 5, 2), '=SUM(#REF!)');
    }

    // ---- 5) 單欄排序不得撕裂資料列（本卡片第二個缺陷）
    {
      const core = new QSheetCore(makeFixture());
      core.selectSheet(1);
      core.setSelection(2, 3, 4, 3, 2, 3); // 用戶只選金額欄 C2:C4 做升冪
      core.onCommand('data.sortAsc');
      const rows = [2, 3, 4].map((r) => [
        core.getCellRaw(1, r, 1), core.getCellRaw(1, r, 2), core.getCellRaw(1, r, 3),
      ]);
      t(`${tag}單欄排序自動包絡整列（部門／項目跟著金額一起走）`, rows, [
        ['研發部', '壓測工具', '50'],
        ['設計部', '字型授權', '70'],
        ['研發部', '雲端主機', '100'],
      ]);
      t(`${tag}排序回報如實記錄擴展事實（expanded=true）`,
        core.lastStructureReport.expanded, true);
      t(`${tag}排序後合計值不變（220：範圍文字不動是刻意語意）`,
        core.getEvaluatedValue(1, 5, 2).value, 220);
      core.selectSheet(0);
      t(`${tag}排序後指向被排序單格的跨表參照跟隨那筆資料（設計部 70 換到第 3 列）`,
        core.getCellRaw(0, 5, 2), '=部門明細!C3+0');
      t(`${tag}該參照求值仍指向同一筆資料（跟對：70 不留在原座標的 50）`,
        core.getEvaluatedValue(0, 5, 2).value, 70);
    }

    // ---- 6) 隔著空欄的資料：誠實記錄「不會跟著動」
    {
      const core = new QSheetCore({
        fileName: 'gap.xlsx',
        sheets: [{
          name: 'S',
          cells: new Map([
            ['1,1', { raw: '甲', style: {} }], ['1,2', { raw: '9', style: {} }],
            ['2,1', { raw: '乙', style: {} }], ['2,2', { raw: '3', style: {} }],
            ['1,4', { raw: '隔開的欄', style: {} }],
          ]),
          colWidths: new Map(), rowHeights: new Map(), merges: [],
        }],
      });
      core.setSelection(1, 2, 2, 2, 1, 2);
      core.sortSelection(true);
      t(`${tag}排序不跨越空欄（B 欄自己排，D 欄如實記為 range 外）`,
        [core.lastStructureReport.spanC1, core.lastStructureReport.spanC2, core.lastStructureReport.outsideCols],
        [1, 2, 1]);
      t(`${tag}空欄外的資料未被搬動`, core.getCellRaw(0, 1, 4), '隔開的欄');
    }

    // ---- 7) 穩定性：同值不亂序（不引入新的隨機錯位）
    {
      const core = new QSheetCore({
        fileName: 'stable.xlsx',
        sheets: [{
          name: 'S',
          cells: new Map([
            ['1,1', { raw: '甲', style: {} }], ['1,2', { raw: '1', style: {} }],
            ['2,1', { raw: '乙', style: {} }], ['2,2', { raw: '1', style: {} }],
            ['3,1', { raw: '丙', style: {} }], ['3,2', { raw: '1', style: {} }],
          ]),
          colWidths: new Map(), rowHeights: new Map(), merges: [],
        }],
      });
      core.setSelection(1, 2, 3, 2, 1, 2);
      core.sortSelection(true);
      t(`${tag}同值排序維持原相對順序（穩定）`,
        [1, 2, 3].map((r) => core.getCellRaw(0, r, 1)), ['甲', '乙', '丙']);
    }

    // ---- 8) PM 的 canEdit 紅線：唯讀態下五個方法一律 false 且狀態零變動
    //（這條是 S9-01 的閘門回歸鎖，只跑 FIXED 臂：BUGGY 臂拔的是本卡片的修復，
    //  不該牽連紅線，故 BUGGY 臂不重複斷言。）
    if (arm === 'FIXED') {
      const core = new QSheetCore(makeFixture());
      core.selectSheet(1);
      core.setSelection(2, 3, 4, 3, 2, 3);
      const snapOf = () => JSON.stringify({
        cells: [...core.sheets[1].cells.entries()].map(([k, v]) => [k, v.raw]),
        rowHeights: [...core.sheets[1].rowHeights.entries()],
        colWidths: [...core.sheets[1].colWidths.entries()],
        merges: core.sheets[1].merges,
      });
      const before = snapOf();
      core.state.readOnly = true; // 對齊 loadWorkbook 的降級匯入唯讀態
      const guards = [
        ['insertRowAt', () => core.insertRowAt(2)],
        ['deleteRowAt', () => core.deleteRowAt(2)],
        ['insertColAt', () => core.insertColAt(2)],
        ['deleteColAt', () => core.deleteColAt(2)],
        ['sortSelection', () => core.sortSelection(true)],
      ];
      for (const [name, fn] of guards) {
        tOk(`唯讀紅線：readOnly 態下 ${name}() 回傳 false`, fn() === false, '未如實拒絕');
      }
      tOk('唯讀紅線：五個方法跑完 cells／rowHeights／colWidths／merges 完全未變',
        snapOf() === before, '唯讀態下仍有結構性寫入');
      tOk('唯讀紅線：undoStack 未被污染（沒偷偷記一筆可存檔的變動）',
        core.undoStack.length === 0, `undoStack=${core.undoStack.length}`);
      core.state.readOnly = false;
      tOk('解除唯讀後 insertRowAt 恢復可用', core.insertRowAt(2) === true);
    }
  }

  const failed = results.filter((r) => !r.ok);
  const fixedFailed = failed.filter((r) => !r.name.includes('BUGGY 必紅')).length;
  const buggyRed = failed.filter((r) => r.name.includes('BUGGY 必紅')).length;
  const buggyTotal = results.filter((r) => r.name.includes('BUGGY 必紅')).length;
  return {
    total: results.length,
    failed: failed.length,
    failedNames: failed.map((r) => r.name),
    fixedFailed,
    buggyRed,
    buggyTotal,
  };
}

// 獨立執行：兩臂都跑，FIXED 必全綠、BUGGY 臂必紅才算探針有鑑別力。
const invokedDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  console.log('======================================================================');
  console.log(' S9-A 結構性參照重寫／排序包絡 探針（含 BUGGY 對照臂）');
  console.log('======================================================================');
  const res = await runS9CoreStructuralProbe();
  const buggyRed = res.failedNames.filter((n) => n.includes('BUGGY 必紅')).length;
  const fixedRed = res.failedNames.filter((n) => !n.includes('BUGGY 必紅')).length;
  console.log(`\n 總斷言 ${res.total}｜FIXED 臂紅燈 ${fixedRed}｜BUGGY 臂紅燈 ${buggyRed}`);
  if (fixedRed !== 0) {
    console.error(' 判定: FAIL — FIXED 臂有紅燈（修復不完整）。');
    process.exit(1);
  }
  if (buggyRed === 0) {
    console.error(' 判定: FAIL — BUGGY 對照臂全綠＝斷言無鑑別力（拔掉修復都不會紅）。');
    process.exit(1);
  }
  console.log(` 判定: PASS — FIXED 臂全綠，BUGGY 臂 ${buggyRed} 條變紅（鑑別力成立）。`);
  process.exit(0);
}
