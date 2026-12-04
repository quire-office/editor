/**
 * Quire Sheet 無 DOM 核心邏輯層（純 ES Module，可在 Node.js 直接載入測試）
 *
 * 對齊 js/qword-core.js 的架構紀律：
 * - 管理多工作表活頁簿、儲存格資料與樣式、合併格、欄寬／列高
 * - 整合 SheetEvaluator 即時跨表求值與數字格式化
 * - 完整 Undo / Redo 歷史堆疊、剪貼簿相對公式位移、列欄增刪、排序、尋找取代
 * - 統一指令匯流排 onCommand(cmdId, payload, requirement) 與 commandLog
 */

// cache-skew 紅線（scripts/cache-skew-check.mjs）：同站 JS 一律命名空間匯入＋
// 解構，混合快取下缺符號只降級不整頁死（11-30 生產事故實錄，詳見 js/home.js 頭註）。
import * as formulaMod from './qsheet-formula.js';
const {
  SheetEvaluator,
  cellKey,
  formatA1,
  shiftFormulaRefs,
  valToDisplay,
} = formulaMod;

const MAX_HISTORY = 100;

export function createEmptySheet(name = '工作表1') {
  return {
    name,
    cells: new Map(),
    colWidths: new Map(),
    rowHeights: new Map(),
    merges: [],
  };
}

function cloneCell(v) {
  const out = { raw: v.raw, style: { ...(v.style || {}) } };
  if (v.validation && v.validation.type === 'list' && Array.isArray(v.validation.options) && v.validation.options.length > 0) {
    out.validation = { type: 'list', options: [...v.validation.options] };
  }
  if (typeof v.note === 'string' && v.note.length > 0) {
    out.note = v.note;
  }
  return out;
}

function hasCellMeta(c) {
  if (!c) return false;
  if (c.style && Object.keys(c.style).length > 0) return true;
  if (c.validation && c.validation.type === 'list' && Array.isArray(c.validation.options) && c.validation.options.length > 0) return true;
  if (typeof c.note === 'string' && c.note.length > 0) return true;
  return false;
}

function cloneSheet(s) {
  const cells = new Map();
  for (const [k, v] of s.cells.entries()) {
    cells.set(k, cloneCell(v));
  }
  return {
    name: s.name,
    cells,
    colWidths: new Map(s.colWidths),
    rowHeights: new Map(s.rowHeights),
    merges: s.merges.map((m) => ({ ...m })),
  };
}

export function formatCellDisplay(val, numFmt = 'general') {
  if (!val || val.kind === 'empty') return '';
  if (val.kind !== 'number' || !numFmt || numFmt === 'general') {
    return valToDisplay(val);
  }
  const n = val.value;
  if (numFmt === 'int') return Math.round(n).toLocaleString('en-US');
  if (numFmt === 'number') return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (numFmt === 'currency') return 'NT$ ' + Math.round(n).toLocaleString('en-US');
  if (numFmt === 'percent') return `${(n * 100).toFixed(1)}%`;
  // S9-01：日期／時間格式。xlsx 的日期本質是序列號，過去沒有這三個分支，
  // 使所有日期欄位開檔顯示成 45000 這類整數（用戶看到的是「日期變成數字」）。
  // 只做顯示層轉換，raw 仍是數字 → SUM/比較/YEAR 等公式語意不受影響。
  if (numFmt === 'date' || numFmt === 'datetime' || numFmt === 'time') {
    // 命名空間取用（非直接解構呼叫）：混合快取殘留時舊版 formula 模組無此符號，
    // 直接呼叫會 TypeError 整格崩潰；這裡降級回顯示序列號（舊行為）而非白屏。
    const fn = formulaMod.serialToDisplayDate;
    const shown = typeof fn === 'function' ? fn(n, numFmt) : null;
    if (shown !== null && shown !== undefined) return shown;
  }
  return valToDisplay(val);
}

/**
 * 內建雙工作表繁體中文示範活頁簿（?sample=1），展示跨表公式、條件聚合、查詢與樣式。
 */
export function createSampleWorkbook() {
  const s1 = createEmptySheet('Q4 預算總覽');
  const set1 = (r, c, raw, style = {}) => s1.cells.set(cellKey(r, c), { raw: String(raw), style });
  s1.merges.push({ r1: 1, c1: 1, r2: 1, c2: 6 });
  s1.colWidths.set(1, 130);
  s1.colWidths.set(2, 110);
  s1.colWidths.set(3, 110);
  s1.colWidths.set(4, 110);
  s1.colWidths.set(5, 95);
  s1.colWidths.set(6, 100);
  s1.rowHeights.set(1, 36);

  set1(1, 1, 'Quire 2026 Q4 部門預算與執行總覽', { bold: true, fontSize: 14, bg: '#E6F4EA', color: '#107C41', align: 'center' });
  const hdr = { bold: true, bg: '#F3F2F1', align: 'center' };
  ['部門', '核定預算', '實際支出', '剩餘額度', '執行率', '狀態'].forEach((h, i) => set1(2, i + 1, h, hdr));

  const depts = [
    ['研發部', 480000],
    ['設計部', 220000],
    ['營運部', 310000],
    ['行銷部', 260000],
  ];
  depts.forEach(([dept, budget], i) => {
    const r = 3 + i;
    set1(r, 1, dept, { bold: true });
    set1(r, 2, budget, { numFmt: 'currency', align: 'right' });
    set1(r, 3, `=SUMIF(部門明細!$A$2:$A$9, A${r}, 部門明細!$C$2:$C$9)`, { numFmt: 'currency', align: 'right' });
    set1(r, 4, `=B${r}-C${r}`, { numFmt: 'currency', align: 'right' });
    set1(r, 5, `=C${r}/B${r}`, { numFmt: 'percent', align: 'right' });
    set1(r, 6, `=IF(E${r}>0.9, "留意控管", "正常")`, { align: 'center' });
  });

  const totStyle = { bold: true, bg: '#E6F4EA', numFmt: 'currency', align: 'right' };
  set1(7, 1, '合計', { bold: true, bg: '#E6F4EA' });
  set1(7, 2, '=SUM(B3:B6)', totStyle);
  set1(7, 3, '=SUM(C3:C6)', totStyle);
  set1(7, 4, '=SUM(D3:D6)', totStyle);
  set1(7, 5, '=C7/B7', { bold: true, bg: '#E6F4EA', numFmt: 'percent', align: 'right' });
  set1(7, 6, '=IF(D7>=0, "預算內", "超支")', { bold: true, bg: '#E6F4EA', align: 'center' });

  set1(9, 1, '最高支出部門', { bold: true });
  set1(9, 2, '=INDEX(A3:A6, MATCH(MAX(C3:C6), C3:C6, 0))', { align: 'center' });
  set1(9, 3, '平均執行率', { bold: true });
  set1(9, 4, '=AVERAGE(E3:E6)', { numFmt: 'percent', align: 'right' });

  const s2 = createEmptySheet('部門明細');
  const set2 = (r, c, raw, style = {}) => s2.cells.set(cellKey(r, c), { raw: String(raw), style });
  s2.colWidths.set(1, 110);
  s2.colWidths.set(2, 180);
  s2.colWidths.set(3, 120);
  ['部門', '支出項目', '金額'].forEach((h, i) => set2(1, i + 1, h, hdr));
  const rows2 = [
    ['研發部', '雲端測試主機與 CI', 245000],
    ['研發部', '安全稽核與壓測工具', 178000],
    ['設計部', '字型授權與排版樣本', 112000],
    ['設計部', '使用者訪談與原型測試', 76000],
    ['營運部', '客服與文件站維運', 185000],
    ['營運部', '法務與開源合規審查', 110000],
    ['行銷部', '社群推廣與發表活動', 142000],
    ['行銷部', '教學影片製作', 88000],
  ];
  rows2.forEach(([d, item, amt], i) => {
    set2(2 + i, 1, d);
    set2(2 + i, 2, item);
    set2(2 + i, 3, amt, { numFmt: 'currency', align: 'right' });
  });

  return { fileName: 'Q4-預算示範.xlsx', sheets: [s1, s2] };
}

/**
 * S9-A：結構性操作（插列／刪列／插欄／刪欄）與排序對公式字串的參照重寫。
 *
 * 為什麼不沿用 formulaMod.shiftFormulaRefs（複製貼上語意）：兩者語意根本不同——
 *  1. 結構性操作是「門檻式」位移：只有座標落在插入點／刪除點之後（或跨過）的參照才動，
 *     shiftFormulaRefs 只能表達「所有參照一律加同一個位移」。
 *  2. $ 鎖定的參照也必須動：用戶鎖 $A$1 是要公式永遠盯住「那一個儲存格」，在它上面插列後
 *     它換了位址，若因 $ 而不動，公式就悄悄改指到隔壁那格（本卡片要修的靜默錯值之一）。
 *     這裡只改座標、原樣保留 $ 符號。
 *  3. 指向「被刪掉那一列／欄」的參照在 Excel 語意下變成 #REF!。我們誠實標錯，
 *     絕不讓它悄悄指向隔壁那格（那正是靜默錯值的來源）。
 *  4. 範圍（SUM(B3:B6)）要依端點規則長縮：插入點落在範圍內（含邊界）→ 範圍成長一格；
 *     刪除點落在範圍內 → 範圍縮一格；把端點當一般儲存格位移會讓 SUM 在刪端點列時整個
 *     炸成 #REF!，是另一種靜默錯值。
 *  5. 排序是「列置換」：公式若指向被排序區塊內的單一儲存格，必須跟著那筆資料的新列號走
 *     （對齊 Excel「排序後參照仍指向同一儲存格」的公開語意）；範圍列文字保持原樣
 *     （Excel 自己對「範圍混到已排序＋未排序格」也保留文字並在文件裡聲明結果可能改變）。
 *
 * 詞法守則刻意與 shiftFormulaRefs 保持一致（跳過雙引號字串、跳過單引號表名、
 * 識辨函式名／名稱／已存在的 #REF!），但只重寫「指向被重排那一張表」的參照：
 * 在 A 表插列卻把 `部門明細!A2` 跟著位移才是真的錯值。表名比對不分大小寫
 * （與 SheetEvaluator.resolveSheet 一致）。
 *
 * 回傳 { text, changed, broken }：broken 是被降成 #REF! 的參照數，供呼叫端誠實回報。
 */
const S9_CELL_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})/;
const S9_COLRANGE_RE = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/;
const S9_ROWRANGE_RE = /^([0-9]{1,7}):([0-9]{1,7})/;
const S9_IDENT_BEFORE = /[A-Za-z0-9_.]/;
const S9_IDENT_AFTER = /[(!A-Za-z0-9_.]/;
const MAX_SHEET_ROW = 1048576;
const MAX_SHEET_COL = 16384;

function s9ColLetters(n) { return formulaMod.colToLetters(n); }
function s9ColNumber(letters) { return formulaMod.lettersToCol(letters); }

/**
 * 識別字元（表名掃描用）：ASCII 英數字、底線、點號，以及任何非 ASCII 字元（CJK 表名）。
 * 刻意不用 \p{L}：反斜線在「JS 字串 → 正規式」之間容易走樣（本檔初稿就因此把
 * `sheet1!A1`、`部門明細!A2` 誤判成未限定參照，跟著錯誤位移）。明確碼位比較最穩。
 */
function s9IsIdentChar(ch) {
  const code = ch.codePointAt(0);
  if (code >= 0x80) return true;
  return (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x5A)
    || (code >= 0x61 && code <= 0x7A)
    || code === 0x5F || code === 0x2E; // _ 與 .
}

/**
 * 掃描公式並對每個 A1 型參照 token 呼叫 apply(token)。token：
 *   { type: 'cell', absCol, absRow, row, col, qual }
 *   { type: 'range', absCol1, absRow1, r1, c1, absCol2, absRow2, r2, c2, qual }
 *   { type: 'colRange', c1, c2, qual }          // A:A／$A:$A（整欄）
 *   { type: 'rowRange', r1, r2, qual }          // 3:3（整列）
 * apply 回傳 { text } 覆寫該 token；回傳 null／undefined 表示「這個 token 不動」，
 * 但 token 整段仍會被吃掉（不得回頭逐字元重掃，否則 B1:B3 被拒後會再把 B3 當成
 * 第二個 token 重寫一次——那是另一種靜默錯值）。
 * qual 為 null 代表未限定表名（屬 ownerSheet）。
 */
function scanFormulaRefs(formula, ownerSheet, apply) {
  const owner = String(ownerSheet || '').toLowerCase();
  let out = '';
  let i = 0;
  let broken = 0;
  // 剛讀到、尚未吐出的表限定文字（`部門明細!`／`'X'!`）。刻意先緩衝：後面的參照若整組
  // 降成 #REF!，限定名必須一起消失（Excel 寫成 =#REF! 而不是 =部門明細!#REF!）。
  let pendingSheetText = '';
  let pendingSheet = null; // 同上，但只留小寫表名供比對；null＝接下來的參照未限定（屬 owner 表）
  const len = formula.length;
  const flushSheet = () => { out += pendingSheetText; pendingSheetText = ''; };

  while (i < len) {
    const ch = formula[i];

    // 雙引號字串：原樣複製（含 "" 跳脫），裡面的 A1 之類不是參照
    if (ch === '"') {
      flushSheet();
      out += ch;
      i++;
      while (i < len) {
        out += formula[i];
        if (formula[i] === '"') {
          if (i + 1 < len && formula[i + 1] === '"') { out += '"'; i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // 單引號表名：原樣記住，提供給後面的參照
    if (ch === "'") {
      let j = i + 1;
      let name = '';
      while (j < len) {
        if (formula[j] === "'") {
          if (j + 1 < len && formula[j + 1] === "'") { name += "'"; j += 2; continue; }
          j++;
          break;
        }
        name += formula[j];
        j++;
      }
      flushSheet();
      pendingSheetText = formula.slice(i, j);
      pendingSheet = name.toLowerCase();
      i = j;
      continue;
    }

    const prev = i > 0 ? formula[i - 1] : '';

    // id! 形式的表限定名（Sheet2!A1 / 部門明細!A1 / sheet1!A1）。
    // `#` 之後的是錯誤常數（#REF!），不當表名；純數字（1!）也不是表名。
    if (prev !== '#' && !S9_IDENT_BEFORE.test(prev) && ch !== '$' && ch !== ':' && s9IsIdentChar(ch)) {
      let j = i;
      let sawNonDigit = false;
      while (j < len && s9IsIdentChar(formula[j])) {
        if (formula[j] < '0' || formula[j] > '9') sawNonDigit = true;
        j++;
      }
      if (sawNonDigit && formula[j] === '!') {
        flushSheet();
        pendingSheetText = formula.slice(i, j + 1);
        pendingSheet = formula.slice(i, j).toLowerCase();
        i = j + 1;
        continue;
      }
    }

    if (!S9_IDENT_BEFORE.test(prev) && (ch === '$' || /[A-Za-z0-9]/.test(ch))) {
      const qual = pendingSheet;
      const rest = formula.slice(i);

      // 整欄 A:A（先於單格測試：A 後面是冒號）
      const cm = S9_COLRANGE_RE.exec(rest);
      if (cm) {
        const end = i + cm[0].length;
        const after = end < len ? formula[end] : '';
        if (!(after && S9_IDENT_AFTER.test(after))) {
          const res = apply({
            type: 'colRange',
            absCol1: cm[1] === '$', absCol2: cm[3] === '$',
            c1: s9ColNumber(cm[2]), c2: s9ColNumber(cm[4]),
            qual,
          });
          out += (res && res.text !== undefined)
            ? (res.broken ? (broken += 1, '#REF!') : pendingSheetText + res.text)
            : pendingSheetText + formula.slice(i, end);
          pendingSheetText = '';
          i = end;
          pendingSheet = null;
          continue;
        }
      }

      // 整列 3:3
      const rm = S9_ROWRANGE_RE.exec(rest);
      if (rm) {
        const end = i + rm[0].length;
        const after = end < len ? formula[end] : '';
        if (!(after && S9_IDENT_AFTER.test(after))) {
          const res = apply({ type: 'rowRange', r1: parseInt(rm[1], 10), r2: parseInt(rm[2], 10), qual });
          out += (res && res.text !== undefined)
            ? (res.broken ? (broken += 1, '#REF!') : pendingSheetText + res.text)
            : pendingSheetText + formula.slice(i, end);
          pendingSheetText = '';
          i = end;
          pendingSheet = null;
          continue;
        }
      }

      // 儲存格 A1 / $A$1，含範圍 A1:B2（範圍兩個端點交給同一個 apply 一起判斷）
      const m = S9_CELL_RE.exec(rest);
      if (m) {
        let end = i + m[0].length;
        const ends = [m];
        if (formula[end] === ':') {
          const m2 = S9_CELL_RE.exec(formula.slice(end + 1));
          if (m2) {
            const end2 = end + 1 + m2[0].length;
            const after2 = end2 < len ? formula[end2] : '';
            if (!(after2 && S9_IDENT_AFTER.test(after2))) {
              ends.push(m2);
              end = end2;
            }
          }
        }
        const after = end < len ? formula[end] : '';
        if (!(after && S9_IDENT_AFTER.test(after))) {
          const parts = ends.map((mm) => ({
            absCol: mm[1] === '$', absRow: mm[3] === '$',
            col: s9ColNumber(mm[2]), row: parseInt(mm[4], 10),
          }));
          const token = ends.length === 2
            ? {
              type: 'range', qual,
              absCol1: parts[0].absCol, absRow1: parts[0].absRow, r1: parts[0].row, c1: parts[0].col,
              absCol2: parts[1].absCol, absRow2: parts[1].absRow, r2: parts[1].row, c2: parts[1].col,
            }
            : { type: 'cell', qual, ...parts[0] };
          const res = apply(token);
          out += (res && res.text !== undefined)
            ? (res.broken ? (broken += 1, '#REF!') : pendingSheetText + res.text)
            : pendingSheetText + formula.slice(i, end);
          pendingSheetText = '';
          i = end;
          pendingSheet = null;
          continue;
        }
      }
    }

    flushSheet();
    out += ch;
    i++;
  }
  flushSheet();

  return { text: out, changed: out !== formula, broken };
}

/**
 * 結構性操作（axis: 'row'|'col'，op: 'insert'|'delete'，at: 插入／刪除的列號／欄號）
 * 對單一公式字串的參照重寫。targetSheet＝被動的那張表名；ownerSheet＝公式所在表名
 * （未限定參照歸它）。座標規則（axis 方向）：
 *  - 儲存格：insert 時 coord >= at → +1；delete 時 coord === at → #REF!、> at → -1。
 *  - 範圍端點：insert 時 at <= coord → +1（插入點在範圍內即長一格）；
 *    delete 時 at < coord → -1、at <= r2 時 r2 縮一格；縮到 r1 > r2 → 整組 #REF!。
 *  - 整欄 A:A 只隨欄操作長縮；整列 3:3 只隨列操作長縮。
 * $ 鎖定同樣位移（用戶鎖的是「那個儲存格」，不是「那個座標」）。
 */
export function shiftRefsForStructure(formula, { axis, op, at, targetSheet, ownerSheet = null } = {}) {
  if (!formula || !(at >= 1) || (op !== 'insert' && op !== 'delete') || (axis !== 'row' && axis !== 'col')) {
    return { text: formula || '', changed: false, broken: 0 };
  }
  const target = String(targetSheet || '').toLowerCase();
  const owner = String(ownerSheet ?? (targetSheet || '')).toLowerCase();

  const affects = (qual) => (qual ?? owner) === target;
  const cellCoord = (coord) => {
    if (op === 'insert') return coord >= at ? coord + 1 : coord;
    if (coord === at) return null; // #REF!
    return coord > at ? coord - 1 : coord;
  };
  // 範圍端點（Excel 語意）：起點只有當插入點「嚴格小於」起點才位移（在起點上插入＝
  // 範圍吸收新列、頂端錨點不動）；終點在插入點「小於等於」時 +1（範圍長一格）。
  // 刪除對稱：起點 at < coord → -1；終點 at <= coord → -1；縮到 lo > hi → 整組 #REF!。
  const rangeLo = (coord) => (at < coord ? (op === 'insert' ? coord + 1 : coord - 1) : coord);
  const rangeHi = (coord) => (at <= coord ? (op === 'insert' ? coord + 1 : coord - 1) : coord);
  const okRow = (n) => n >= 1 && n <= MAX_SHEET_ROW;
  const okCol = (n) => n >= 1 && n <= MAX_SHEET_COL;
  const fmtCell = (absCol, col, absRow, row) =>
    `${absCol ? '$' : ''}${s9ColLetters(col)}${absRow ? '$' : ''}${row}`;

  return scanFormulaRefs(formula, owner, (t) => {
    if (!affects(t.qual)) return null;
    if (t.type === 'cell') {
      const moved = axis === 'row' ? cellCoord(t.row) : cellCoord(t.col);
      if (moved === null) return { text: '#REF!', broken: 1 };
      const col = axis === 'col' ? moved : t.col;
      const row = axis === 'row' ? moved : t.row;
      if (!okRow(row) || !okCol(col)) return { text: '#REF!', broken: 1 };
      return { text: fmtCell(t.absCol, col, t.absRow, row) };
    }
    if (t.type === 'range') {
      let { r1, r2, c1, c2 } = t;
      if (axis === 'row') { r1 = rangeLo(r1); r2 = rangeHi(r2); } else { c1 = rangeLo(c1); c2 = rangeHi(c2); }
      if (r1 > r2 || c1 > c2 || !okRow(r1) || !okRow(r2) || !okCol(c1) || !okCol(c2)) {
        return { text: '#REF!', broken: 1 };
      }
      return {
        text: `${fmtCell(t.absCol1, c1, t.absRow1, r1)}:${fmtCell(t.absCol2, c2, t.absRow2, r2)}`,
      };
    }
    if (t.type === 'colRange') {
      if (axis !== 'col') return null;
      const c1 = rangeLo(t.c1);
      const c2 = rangeHi(t.c2);
      if (c1 > c2 || !okCol(c1) || !okCol(c2)) return { text: '#REF!', broken: 1 };
      return { text: `${t.absCol1 ? '$' : ''}${s9ColLetters(c1)}:${t.absCol2 ? '$' : ''}${s9ColLetters(c2)}` };
    }
    // rowRange
    if (axis !== 'row') return null;
    const r1 = rangeLo(t.r1);
    const r2 = rangeHi(t.r2);
    if (r1 > r2 || !okRow(r1) || !okRow(r2)) return { text: '#REF!', broken: 1 };
    return { text: `${r1}:${r2}` };
  });
}

/**
 * 排序列置換的參照重寫：rowPerm 是「原列號 → 排序後落點列號」對應表。
 * 只改「指向被排序那張表」且列號落在置換區間內的「單一儲存格」參照（$ 鎖定也照改——
 * 它盯的是那筆資料）；範圍／整欄／整列 token 一律不動（範圍是位置集合，端點各自換算
 * 會把 SUM(B1:B10) 縮成 SUM(B7:B3) 這種更壞的錯；Excel 對此也保留文字並在文件裡
 * 聲明混排序範圍的結果可能改變）。
 */
export function remapRefsForRowPermutation(formula, { rowPerm, targetSheet, ownerSheet = null } = {}) {
  if (!formula || !rowPerm || rowPerm.size === 0) return { text: formula || '', changed: false, broken: 0 };
  const target = String(targetSheet || '').toLowerCase();
  const owner = String(ownerSheet ?? (targetSheet || '')).toLowerCase();
  return scanFormulaRefs(formula, owner, (t) => {
    if ((t.qual ?? owner) !== target) return null;
    if (t.type !== 'cell') return null;
    const dest = rowPerm.get(t.row);
    if (dest === undefined || dest === t.row) return null;
    return { text: `${t.absCol ? '$' : ''}${s9ColLetters(t.col)}${t.absRow ? '$' : ''}${dest}` };
  });
}

export class QSheetCore {
  constructor(initial = null) {
    this.state = {
      activeTab: 'tab-home',
      fileName: '未命名試算表.xlsx',
      activeSheetIndex: 0,
      selection: { r1: 1, c1: 1, r2: 1, c2: 1, anchorR: 1, anchorC: 1 },
      zoom: 100,
      showGridlines: true,
      freezeTopRow: false,
      dirty: false,
      visibleRows: 50,
      visibleCols: 20,
      // S9-01：匯入降級狀態。lossyImport = 檔案含我們無法承載的內容
      // （圖表／樞紐／巨集／邊框／主題色…），readOnly = 禁止一切編輯以免「開檔→存檔」
      // 把原檔蓋成降級版。對照 Slides 的 lossyImport＋唯讀降級三件套。
      lossyImport: false,
      unsupported: [],
      readOnly: false,
    };
    this.sheets = [createEmptySheet('工作表1')];
    this.undoStack = [];
    this.redoStack = [];
    this.clipboard = null; // { mode: 'copy'|'cut', originR, originC, rows, cols, data }
    this.commandLog = [];
    this.listeners = new Set();
    this._evaluator = null;

    if (initial) this.loadWorkbook(initial);
    else this.recalc();
  }

  get activeSheetIndex() { return this.state.activeSheetIndex; }
  get activeSheet() { return this.sheets[this.state.activeSheetIndex]; }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(reason = 'change') {
    for (const fn of this.listeners) fn(reason, this);
  }

  getState() {
    return {
      ...this.state,
      sheetNames: this.sheets.map((s) => s.name),
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      lossyImport: this.state.lossyImport,
      readOnly: this.state.readOnly,
      unsupported: this.state.unsupported,
      selectionA1: this.getSelectionLabel(),
      activeCellRaw: this.getCellRaw(this.activeSheetIndex, this.state.selection.anchorR, this.state.selection.anchorC),
      stats: this.getSelectionStats(),
    };
  }

  /**
   * S9-01 紅線閘門：唯讀降級態下拒絕一切寫入，回報 false 讓呼叫端如實告知用戶。
   * 這是權威閘門（不是只有 UI 藏提示）：任何寫入路徑——包含被程式化直接呼叫——
   * 都要先過這裡，否則降級檔一旦存檔就把原檔蓋成遺失內容的版本。
   */
  canEdit() {
    return !this.state.readOnly;
  }

  /** 供 UI 顯示：降級來源摘要（空字串 = 無降級）。 */
  getLossySummary() {
    if (!this.state.lossyImport) return '';
    const labels = (this.state.unsupported || [])
      .map((u) => (u && u.label) || (u && u.kind) || String(u));
    return labels.length ? labels.join('、') : '未支援內容';
  }

  recalc() {
    this._evaluator = new SheetEvaluator(this.sheets);
  }

  _snapshot() {
    return {
      sheets: this.sheets.map(cloneSheet),
      activeSheetIndex: this.state.activeSheetIndex,
      selection: { ...this.state.selection },
    };
  }

  _pushUndo() {
    this.undoStack.push(this._snapshot());
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.state.dirty = true;
    this._mutationVersion = (this._mutationVersion || 0) + 1;
  }

  // 填滿選單的「重套用」必須確認堆疊頂端仍是那次填滿（C1 修復）：
  // 沒有版本號就無從判斷，core.undo() 會誤傷填滿之前的無關編輯。
  get mutationVersion() { return this._mutationVersion || 0; }

  // 回到指定快照（填滿選單切換模式用）。走快照而非 undo，是因為 undo 只保證
  // 「撤掉堆疊頂端」，一旦頂端已不是那次填滿就會撤錯東西。
  restoreSnapshot(snap) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    if (!snap || !Array.isArray(snap.sheets)) return false;
    this.sheets = snap.sheets.map(cloneSheet);
    this.state.activeSheetIndex = Math.min(snap.activeSheetIndex ?? 0, this.sheets.length - 1);
    this.state.selection = { ...snap.selection };
    this.recalc();
    this._mutationVersion = (this._mutationVersion || 0) + 1;
    this.state.dirty = true;
    this.notify('edit');
    return true;
  }

  undo() {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    if (this.undoStack.length === 0) return false;
    this.redoStack.push(this._snapshot());
    const snap = this.undoStack.pop();
    this.sheets = snap.sheets;
    this.state.activeSheetIndex = Math.min(snap.activeSheetIndex, this.sheets.length - 1);
    this.state.selection = snap.selection;
    this.recalc();
    this._mutationVersion = (this._mutationVersion || 0) + 1;
    this.notify('undo');
    return true;
  }

  redo() {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    if (this.redoStack.length === 0) return false;
    this.undoStack.push(this._snapshot());
    const snap = this.redoStack.pop();
    this._mutationVersion = (this._mutationVersion || 0) + 1;
    this.sheets = snap.sheets;
    this.state.activeSheetIndex = Math.min(snap.activeSheetIndex, this.sheets.length - 1);
    this.state.selection = snap.selection;
    this.recalc();
    this.notify('redo');
    return true;
  }

  loadWorkbook({ fileName, sheets, lossyImport = false, unsupported = [] } = {}) {
    this.sheets = sheets && sheets.length > 0 ? sheets.map(cloneSheet) : [createEmptySheet('工作表1')];
    this.state.fileName = fileName || '未命名試算表.xlsx';
    // 每次載入都要重設降級狀態：上一份是降級檔、這一份是乾淨檔時，
    // 沿用舊旗標會讓乾淨檔被無辜鎖成唯讀（反向不誠實）。
    this.state.lossyImport = Boolean(lossyImport);
    this.state.unsupported = Array.isArray(unsupported) ? unsupported.map((u) => ({ ...u })) : [];
    this.state.readOnly = Boolean(lossyImport);
    this.state.activeSheetIndex = 0;
    this.state.selection = { r1: 1, c1: 1, r2: 1, c2: 1, anchorR: 1, anchorC: 1 };
    this.state.dirty = false;
    this.undoStack = [];
    this.redoStack = [];
    // 視檔案實際範圍適度擴展可見網格
    let maxR = 50, maxC = 20;
    for (const s of this.sheets) {
      for (const k of s.cells.keys()) {
        const [r, c] = k.split(',').map(Number);
        if (r + 10 > maxR) maxR = Math.min(500, r + 10);
        if (c + 5 > maxC) maxC = Math.min(100, c + 5);
      }
    }
    this.state.visibleRows = maxR;
    this.state.visibleCols = maxC;
    this.recalc();
    this.notify('load');
  }

  getCell(sheetIdx, r, c) {
    const s = this.sheets[sheetIdx];
    return s ? s.cells.get(cellKey(r, c)) || null : null;
  }

  getCellRaw(sheetIdx, r, c) {
    const cell = this.getCell(sheetIdx, r, c);
    return cell ? cell.raw : '';
  }

  getEvaluatedValue(sheetIdx, r, c) {
    if (!this._evaluator) this.recalc();
    return this._evaluator.evalCell(sheetIdx, r, c);
  }

  getCellDisplay(sheetIdx, r, c) {
    const cell = this.getCell(sheetIdx, r, c);
    const val = this.getEvaluatedValue(sheetIdx, r, c);
    return formatCellDisplay(val, cell?.style?.numFmt || 'general');
  }

  setSelection(r1, c1, r2 = r1, c2 = c1, anchorR = r1, anchorC = c1) {
    const clampR = (r) => Math.max(1, Math.min(this.state.visibleRows, r));
    const clampC = (c) => Math.max(1, Math.min(this.state.visibleCols, c));
    const nr1 = clampR(Math.min(r1, r2));
    const nc1 = clampC(Math.min(c1, c2));
    const nr2 = clampR(Math.max(r1, r2));
    const nc2 = clampC(Math.max(c1, c2));
    this.state.selection = {
      r1: nr1, c1: nc1, r2: nr2, c2: nc2,
      anchorR: clampR(anchorR), anchorC: clampC(anchorC),
    };
    this.notify('selection');
  }

  getSelectionLabel() {
    const s = this.state.selection;
    if (s.r1 === s.r2 && s.c1 === s.c2) return formatA1(s.r1, s.c1);
    return `${formatA1(s.r1, s.c1)}:${formatA1(s.r2, s.c2)}`;
  }

  getSelectionStats() {
    const s = this.state.selection;
    let count = 0, numericCount = 0, sum = 0;
    for (let r = s.r1; r <= s.r2; r++) {
      for (let c = s.c1; c <= s.c2; c++) {
        const v = this.getEvaluatedValue(this.activeSheetIndex, r, c);
        if (v.kind !== 'empty') count++;
        if (v.kind === 'number') { numericCount++; sum += v.value; }
      }
    }
    return {
      count,
      numericCount,
      sum,
      average: numericCount > 0 ? sum / numericCount : null,
    };
  }

  setCellRaw(r, c, raw, sheetIdx = this.activeSheetIndex) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const sheet = this.sheets[sheetIdx];
    if (!sheet) return;
    const key = cellKey(r, c);
    const prev = sheet.cells.get(key);
    const nextRaw = raw == null ? '' : String(raw);
    if ((prev?.raw ?? '') === nextRaw) return;
    this._pushUndo();
    if (nextRaw === '' && !hasCellMeta(prev)) {
      sheet.cells.delete(key);
    } else {
      const next = prev ? cloneCell(prev) : { raw: '', style: {} };
      next.raw = nextRaw;
      sheet.cells.set(key, next);
    }
    this.recalc();
    this.notify('edit');
  }

  clearSelection(clearStyles = false) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const { r1, c1, r2, c2 } = this.state.selection;
    this._pushUndo();
    const sheet = this.activeSheet;
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = cellKey(r, c);
        if (clearStyles) {
          sheet.cells.delete(k);
        } else {
          const prev = sheet.cells.get(k);
          if (prev) {
            if (!hasCellMeta(prev)) sheet.cells.delete(k);
            else {
              const next = cloneCell(prev);
              next.raw = '';
              sheet.cells.set(k, next);
            }
          }
        }
      }
    }
    this.recalc();
    this.notify('edit');
  }

  applyStyleToSelection(patch) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const { r1, c1, r2, c2 } = this.state.selection;
    this._pushUndo();
    const sheet = this.activeSheet;
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = cellKey(r, c);
        const prev = sheet.cells.get(k) || { raw: '', style: {} };
        const nextStyle = { ...(prev.style || {}), ...patch };
        // patch 值為 null 代表「移除此樣式欄」（字體家族的「不覆寫」走這條）；
        // 其他既有指令不會傳 null，故不影響原有合併語意。
        for (const key of Object.keys(patch)) {
          if (patch[key] === null) delete nextStyle[key];
        }
        sheet.cells.set(k, { raw: prev.raw, style: nextStyle });
      }
    }
    this.notify('style');
  }

  toggleStyleFlag(flag) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const anchor = this.getCell(this.activeSheetIndex, this.state.selection.anchorR, this.state.selection.anchorC);
    const cur = !!(anchor && anchor.style && anchor.style[flag]);
    this.applyStyleToSelection({ [flag]: !cur });
  }

  toggleMergeSelection() {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const { r1, c1, r2, c2 } = this.state.selection;
    if (r1 === r2 && c1 === c2) return false;
    this._pushUndo();
    const sheet = this.activeSheet;
    const existingIdx = sheet.merges.findIndex((m) => m.r1 === r1 && m.c1 === c1 && m.r2 === r2 && m.c2 === c2);
    if (existingIdx >= 0) {
      sheet.merges.splice(existingIdx, 1);
    } else {
      // 移除與新範圍重疊的舊合併
      sheet.merges = sheet.merges.filter((m) => m.r2 < r1 || m.r1 > r2 || m.c2 < c1 || m.c1 > c2);
      sheet.merges.push({ r1, c1, r2, c2 });
    }
    this.notify('merge');
    return true;
  }

  copySelection(cut = false) {
    const { r1, c1, r2, c2 } = this.state.selection;
    const data = [];
    for (let r = r1; r <= r2; r++) {
      const row = [];
      for (let c = c1; c <= c2; c++) {
        const cell = this.getCell(this.activeSheetIndex, r, c);
        const ev = this.getEvaluatedValue(this.activeSheetIndex, r, c);
        let evalRaw = '';
        if (ev && ev.kind === 'number') evalRaw = String(ev.value);
        else if (ev && ev.kind === 'bool') evalRaw = ev.value ? 'TRUE' : 'FALSE';
        else if (ev && (ev.kind === 'string' || ev.kind === 'error')) evalRaw = String(ev.value ?? '');
        row.push(cell
          ? {
            raw: cell.raw,
            evalRaw,
            style: { ...(cell.style || {}) },
            validation: cell.validation ? { type: cell.validation.type, options: [...(cell.validation.options || [])] } : null,
            note: cell.note || '',
          }
          : { raw: '', evalRaw: '', style: {}, validation: null, note: '' });
      }
      data.push(row);
    }
    this.clipboard = { mode: cut ? 'cut' : 'copy', sheetIdx: this.activeSheetIndex, originR: r1, originC: c1, rows: r2 - r1 + 1, cols: c2 - c1 + 1, data };
    return this.clipboard;
  }

  pasteAtSelection() {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    if (!this.clipboard) return false;
    const { anchorR, anchorC } = this.state.selection;
    this._pushUndo();
    const sheet = this.activeSheet;
    const dr = anchorR - this.clipboard.originR;
    const dc = anchorC - this.clipboard.originC;

    if (this.clipboard.mode === 'cut') {
      const srcSheet = this.sheets[this.clipboard.sheetIdx];
      if (srcSheet) {
        for (let i = 0; i < this.clipboard.rows; i++) {
          for (let j = 0; j < this.clipboard.cols; j++) {
            srcSheet.cells.delete(cellKey(this.clipboard.originR + i, this.clipboard.originC + j));
          }
        }
      }
      this.clipboard.mode = 'copy';
    }

    for (let i = 0; i < this.clipboard.rows; i++) {
      for (let j = 0; j < this.clipboard.cols; j++) {
        const src = this.clipboard.data[i][j];
        let raw = src.raw;
        if (raw.startsWith('=')) raw = '=' + shiftFormulaRefs(raw.slice(1), dr, dc);
        const k = cellKey(anchorR + i, anchorC + j);
        if (raw === '' && Object.keys(src.style).length === 0) sheet.cells.delete(k);
        else sheet.cells.set(k, { raw, style: { ...src.style } });
      }
    }
    this.setSelection(anchorR, anchorC, anchorR + this.clipboard.rows - 1, anchorC + this.clipboard.cols - 1, anchorR, anchorC);
    this.recalc();
    this.notify('paste');
    return true;
  }

  pasteSpecial(mode = 'values') {
    if (!this.canEdit()) return false;
    if (!this.clipboard) return false;
    const { anchorR, anchorC } = this.state.selection;
    this._pushUndo();
    const sheet = this.activeSheet;
    const dr = anchorR - this.clipboard.originR;
    const dc = anchorC - this.clipboard.originC;
    const outRows = mode === 'transpose' ? this.clipboard.cols : this.clipboard.rows;
    const outCols = mode === 'transpose' ? this.clipboard.rows : this.clipboard.cols;

    for (let i = 0; i < outRows; i++) {
      for (let j = 0; j < outCols; j++) {
        const src = mode === 'transpose' ? this.clipboard.data[j][i] : this.clipboard.data[i][j];
        const k = cellKey(anchorR + i, anchorC + j);
        const prev = sheet.cells.get(k);
        const next = prev ? cloneCell(prev) : { raw: '', style: {} };

        if (mode === 'values') {
          next.raw = src.evalRaw ?? (src.raw.startsWith('=') ? '' : src.raw);
        } else if (mode === 'formats') {
          next.style = { ...(src.style || {}) };
        } else if (mode === 'formulas') {
          let raw = src.raw;
          if (raw.startsWith('=')) raw = '=' + shiftFormulaRefs(raw.slice(1), dr, dc);
          next.raw = raw;
        } else if (mode === 'validation') {
          if (src.validation && src.validation.options?.length) {
            next.validation = { type: 'list', options: [...src.validation.options] };
          } else {
            delete next.validation;
          }
        } else if (mode === 'transpose') {
          let raw = src.raw;
          if (raw.startsWith('=')) raw = '=' + shiftFormulaRefs(raw.slice(1), dr, dc);
          next.raw = raw;
          next.style = { ...(src.style || {}) };
          if (src.validation && src.validation.options?.length) {
            next.validation = { type: 'list', options: [...src.validation.options] };
          }
        }

        if (next.raw === '' && !hasCellMeta(next)) sheet.cells.delete(k);
        else sheet.cells.set(k, next);
      }
    }
    this.setSelection(anchorR, anchorC, anchorR + outRows - 1, anchorC + outCols - 1, anchorR, anchorC);
    this.recalc();
    this.notify('paste');
    return true;
  }

  setCellValidation(r1, c1, r2, c2, options) {
    if (!this.canEdit()) return false;
    const sheet = this.activeSheet;
    if (!sheet) return false;
    const cleanOpts = Array.isArray(options)
      ? options.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    this._pushUndo();
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = cellKey(r, c);
        const prev = sheet.cells.get(k);
        const next = prev ? cloneCell(prev) : { raw: '', style: {} };
        if (cleanOpts.length > 0) {
          next.validation = { type: 'list', options: [...cleanOpts] };
          sheet.cells.set(k, next);
        } else {
          delete next.validation;
          if (next.raw === '' && !hasCellMeta(next)) sheet.cells.delete(k);
          else sheet.cells.set(k, next);
        }
      }
    }
    this.notify('edit');
    return true;
  }

  setCellNote(r, c, note) {
    if (!this.canEdit()) return false;
    const sheet = this.activeSheet;
    if (!sheet) return false;
    const clean = String(note ?? '').trim();
    this._pushUndo();
    const k = cellKey(r, c);
    const prev = sheet.cells.get(k);
    const next = prev ? cloneCell(prev) : { raw: '', style: {} };
    if (clean) {
      next.note = clean;
      sheet.cells.set(k, next);
    } else {
      delete next.note;
      if (next.raw === '' && !hasCellMeta(next)) sheet.cells.delete(k);
      else sheet.cells.set(k, next);
    }
    this.notify('edit');
    return true;
  }

  /**
   * S9-A：把「被重排那張表」（sheetIdx）的座標變動套到全活頁簿每一條公式字串——
   * 含別表指向它的參照（`部門明細!$A$2:$A$9` 這種，在該表明細插列後必須跟著長，
   * 否則 SUMIF 悄悄漏掉／多算一列）。回傳 { changedCells, broken }：
   * broken＝被降成 #REF! 的參照數，老實回報不藏（不假裝無損成功）。
   */
  _rewriteFormulasForStructure({ axis, op, at, sheetIdx }) {
    const target = this.sheets[sheetIdx] && this.sheets[sheetIdx].name;
    if (!target) return { changedCells: 0, broken: 0 };
    let changedCells = 0;
    let broken = 0;
    for (const sheet of this.sheets) {
      for (const cell of sheet.cells.values()) {
        const raw = cell.raw;
        if (typeof raw !== 'string' || raw[0] !== '=') continue;
        const res = shiftRefsForStructure(raw, { axis, op, at, targetSheet: target, ownerSheet: sheet.name });
        if (res.changed) { cell.raw = res.text; changedCells++; }
        broken += res.broken;
      }
    }
    return { changedCells, broken };
  }

  /**
   * S9-A：排序是「列置換」，rowPerm 為原列號 → 新落點列號。全活頁簿所有指向該表
   * 的「單一儲存格」參照都跟著那筆資料走（範圍 token 不動，理由見 remapRefsForRowPermutation）。
   */
  _remapFormulasForRowPermutation({ rowPerm, sheetIdx }) {
    const target = this.sheets[sheetIdx] && this.sheets[sheetIdx].name;
    if (!target || !rowPerm || rowPerm.size === 0) return { changedCells: 0 };
    let changedCells = 0;
    for (const sheet of this.sheets) {
      for (const cell of sheet.cells.values()) {
        const raw = cell.raw;
        if (typeof raw !== 'string' || raw[0] !== '=') continue;
        const res = remapRefsForRowPermutation(raw, { rowPerm, targetSheet: target, ownerSheet: sheet.name });
        if (res.changed) { cell.raw = res.text; changedCells++; }
      }
    }
    return { changedCells };
  }

  _cellHasContent(sheet, r, c) {
    const cell = sheet.cells.get(cellKey(r, c));
    return Boolean(cell && String(cell.raw ?? '') !== '');
  }

  /**
   * S9-A：排序的欄範圍決定「一筆資料」的邊界。用戶只選單欄時，若那些列的其他欄有資料，
   * 卻只搬被選的那欄 → 同一筆資料被撕開（姓名往左、金額留原地）。這裡把左右相鄰的
   * 連續有資料欄一併納入，讓整列一起移動。
   * 刻意不自動擴展「列」範圍：示範活頁簿的標題列／合計列就在資料上下方，自動吞列
   * 會把標題或合計排進資料裡，那是更難察覺的破壞；列範圍一律以用戶選區為準。
   * 隔著空欄仍在範圍外的資料如實記在 outsideCols（誠實：那幾欄不會跟著動）。
   */
  _sortSpan(sheet, r1, r2, c1, c2) {
    const rowHasContent = (c) => {
      for (let r = r1; r <= r2; r++) if (this._cellHasContent(sheet, r, c)) return true;
      return false;
    };
    let maxCol = c2;
    for (const k of sheet.cells.keys()) {
      const c = Number(k.split(',')[1]);
      if (c > maxCol) maxCol = c;
    }
    let left = c1;
    let right = c2;
    while (left > 1 && rowHasContent(left - 1)) left--;
    while (right < maxCol && rowHasContent(right + 1)) right++;
    let outsideCols = 0;
    for (let c = 1; c < left; c++) if (rowHasContent(c)) outsideCols++;
    for (let c = right + 1; c <= maxCol; c++) if (rowHasContent(c)) outsideCols++;
    return { c1: left, c2: right, outsideCols, expanded: left !== c1 || right !== c2 };
  }

  insertRowAt(rowIdx = this.state.selection.r1) {
    if (!this.canEdit()) return false; // S9-01 紅線：結構性寫入同樣要過閘門
    this._pushUndo();
    const sheet = this.activeSheet;
    // S9-A：先用「變動前座標」重寫全活頁簿公式，再搬格子。順序顛倒會讓公式以為自己還在原位。
    const report = this._rewriteFormulasForStructure({ axis: 'row', op: 'insert', at: rowIdx, sheetIdx: this.activeSheetIndex });
    const nextCells = new Map();
    for (const [k, v] of sheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      nextCells.set(cellKey(r >= rowIdx ? r + 1 : r, c), v);
    }
    sheet.cells = nextCells;
    const nextHeights = new Map();
    for (const [r, h] of sheet.rowHeights.entries()) nextHeights.set(r >= rowIdx ? r + 1 : r, h);
    sheet.rowHeights = nextHeights;
    sheet.merges = sheet.merges.map((m) => ({
      ...m,
      r1: m.r1 >= rowIdx ? m.r1 + 1 : m.r1,
      r2: m.r2 >= rowIdx ? m.r2 + 1 : m.r2,
    }));
    this.lastStructureReport = { op: 'insertRow', at: rowIdx, ...report };
    this.recalc();
    this.notify('structure');
    return true;
  }

  deleteRowAt(rowIdx = this.state.selection.r1) {
    if (!this.canEdit()) return false; // S9-01 紅線：結構性寫入同樣要過閘門
    this._pushUndo();
    const sheet = this.activeSheet;
    // S9-A：同 insertRowAt——先依變動前座標重寫公式（指向被刪列的降成 #REF!，跨過的下移一格）。
    const report = this._rewriteFormulasForStructure({ axis: 'row', op: 'delete', at: rowIdx, sheetIdx: this.activeSheetIndex });
    const nextCells = new Map();
    for (const [k, v] of sheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      if (r === rowIdx) continue;
      nextCells.set(cellKey(r > rowIdx ? r - 1 : r, c), v);
    }
    sheet.cells = nextCells;
    const nextHeights = new Map();
    for (const [r, h] of sheet.rowHeights.entries()) {
      if (r === rowIdx) continue;
      nextHeights.set(r > rowIdx ? r - 1 : r, h);
    }
    sheet.rowHeights = nextHeights;
    sheet.merges = sheet.merges
      .filter((m) => !(m.r1 === rowIdx && m.r2 === rowIdx))
      .map((m) => ({
        ...m,
        r1: m.r1 > rowIdx ? m.r1 - 1 : m.r1,
        r2: m.r2 >= rowIdx ? Math.max(m.r1, m.r2 - 1) : m.r2,
      }));
    this.lastStructureReport = { op: 'deleteRow', at: rowIdx, ...report };
    this.recalc();
    this.notify('structure');
    return true;
  }

  insertColAt(colIdx = this.state.selection.c1) {
    if (!this.canEdit()) return false; // S9-01 紅線：結構性寫入同樣要過閘門
    this._pushUndo();
    const sheet = this.activeSheet;
    // S9-A：同 insertRowAt，只是軸是欄。
    const report = this._rewriteFormulasForStructure({ axis: 'col', op: 'insert', at: colIdx, sheetIdx: this.activeSheetIndex });
    const nextCells = new Map();
    for (const [k, v] of sheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      nextCells.set(cellKey(r, c >= colIdx ? c + 1 : c), v);
    }
    sheet.cells = nextCells;
    const nextWidths = new Map();
    for (const [c, w] of sheet.colWidths.entries()) nextWidths.set(c >= colIdx ? c + 1 : c, w);
    sheet.colWidths = nextWidths;
    sheet.merges = sheet.merges.map((m) => ({
      ...m,
      c1: m.c1 >= colIdx ? m.c1 + 1 : m.c1,
      c2: m.c2 >= colIdx ? m.c2 + 1 : m.c2,
    }));
    this.lastStructureReport = { op: 'insertCol', at: colIdx, ...report };
    this.recalc();
    this.notify('structure');
    return true;
  }

  deleteColAt(colIdx = this.state.selection.c1) {
    if (!this.canEdit()) return false; // S9-01 紅線：結構性寫入同樣要過閘門
    this._pushUndo();
    const sheet = this.activeSheet;
    // S9-A：同 deleteRowAt，只是軸是欄。
    const report = this._rewriteFormulasForStructure({ axis: 'col', op: 'delete', at: colIdx, sheetIdx: this.activeSheetIndex });
    const nextCells = new Map();
    for (const [k, v] of sheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      if (c === colIdx) continue;
      nextCells.set(cellKey(r, c > colIdx ? c - 1 : c), v);
    }
    sheet.cells = nextCells;
    const nextWidths = new Map();
    for (const [c, w] of sheet.colWidths.entries()) {
      if (c === colIdx) continue;
      nextWidths.set(c > colIdx ? c - 1 : c, w);
    }
    sheet.colWidths = nextWidths;
    sheet.merges = sheet.merges
      .filter((m) => !(m.c1 === colIdx && m.c2 === colIdx))
      .map((m) => ({
        ...m,
        c1: m.c1 > colIdx ? m.c1 - 1 : m.c1,
        c2: m.c2 >= colIdx ? Math.max(m.c1, m.c2 - 1) : m.c2,
      }));
    this.lastStructureReport = { op: 'deleteCol', at: colIdx, ...report };
    this.recalc();
    this.notify('structure');
    return true;
  }

  setColWidth(col, px) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    this.activeSheet.colWidths.set(col, Math.max(40, Math.min(480, Math.round(px))));
    this.state.dirty = true;
    this.notify('layout');
  }

  sortSelection(ascending = true) {
    if (!this.canEdit()) return false; // S9-01 紅線：結構性寫入同樣要過閘門
    const { r1, c1, r2, c2, anchorC } = this.state.selection;
    if (r2 <= r1) return false;
    const sheet = this.activeSheet;
    // S9-A：先決定「一筆資料」的完整欄範圍。用戶只選單欄時舊實作只搬那一欄，
    // 整列資料被撕開（部門名稱排了、金額留在原位）——靜默資料損壞。
    const span = this._sortSpan(sheet, r1, r2, c1, c2);
    const sortCol = (anchorC >= span.c1 && anchorC <= span.c2) ? anchorC : c1;
    this._pushUndo();
    const rows = [];
    for (let r = r1; r <= r2; r++) {
      const sortVal = this.getEvaluatedValue(this.activeSheetIndex, r, sortCol);
      const cells = [];
      for (let c = span.c1; c <= span.c2; c++) {
        cells.push(sheet.cells.get(cellKey(r, c)) || null);
      }
      rows.push({ origR: r, sortVal, cells });
    }
    rows.sort((a, b) => {
      const va = a.sortVal, vb = b.sortVal;
      if (va.kind === 'empty' && vb.kind === 'empty') return 0;
      if (va.kind === 'empty') return 1;
      if (vb.kind === 'empty') return -1;
      let cmp = 0;
      if (va.kind === 'number' && vb.kind === 'number') cmp = va.value - vb.value;
      else cmp = valToDisplay(va).localeCompare(valToDisplay(vb), 'zh-Hant');
      if (cmp === 0) return a.origR - b.origR; // 穩定排序：同值維持原相對順序
      return ascending ? cmp : -cmp;
    });
    // 原列號 → 新落點列號（給公式做列置換；必須在搬格子之前算好）
    const rowPerm = new Map();
    rows.forEach((row, i) => { if (row.origR !== r1 + i) rowPerm.set(row.origR, r1 + i); });
    rows.forEach((row, i) => {
      const r = r1 + i;
      row.cells.forEach((cell, j) => {
        const k = cellKey(r, span.c1 + j);
        if (cell) sheet.cells.set(k, cell);
        else sheet.cells.delete(k);
      });
    });
    const remap = this._remapFormulasForRowPermutation({ rowPerm, sheetIdx: this.activeSheetIndex });
    this.lastStructureReport = {
      op: 'sort', r1, r2, sortCol,
      spanC1: span.c1, spanC2: span.c2,
      expanded: span.expanded, outsideCols: span.outsideCols,
      changedCells: remap.changedCells, broken: 0,
    };
    this.recalc();
    this.notify('sort');
    return true;
  }

  insertAutoSum() {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const { r1, c1, r2, c2, anchorR, anchorC } = this.state.selection;
    if (r2 > r1) {
      // 選取多列 → 在下一列填入 SUM
      const targetR = Math.min(this.state.visibleRows, r2 + 1);
      this.setCellRaw(targetR, c1, `=SUM(${formatA1(r1, c1)}:${formatA1(r2, c1)})`);
      this.setSelection(targetR, c1);
      return;
    }
    // 單格 → 向上自動偵測連續數值區間
    let top = anchorR - 1;
    while (top >= 1 && this.getEvaluatedValue(this.activeSheetIndex, top, anchorC).kind === 'number') top--;
    const startR = top + 1;
    if (startR < anchorR) {
      this.setCellRaw(anchorR, anchorC, `=SUM(${formatA1(startR, anchorC)}:${formatA1(anchorR - 1, anchorC)})`);
    } else {
      this.setCellRaw(anchorR, anchorC, '=SUM()');
    }
  }

  findCells(query) {
    if (!query) return [];
    const q = query.toLowerCase();
    const hits = [];
    for (const [k, cell] of this.activeSheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      const disp = this.getCellDisplay(this.activeSheetIndex, r, c);
      if (cell.raw.toLowerCase().includes(q) || disp.toLowerCase().includes(q)) {
        hits.push({ r, c, ref: formatA1(r, c), disp });
      }
    }
    hits.sort((a, b) => a.r - b.r || a.c - b.c);
    return hits;
  }

  replaceAll(query, replacement) {
    if (!this.canEdit()) return 0; // S9-01 紅線：回 0 筆 = 未取代任何格，誠實
    if (!query) return 0;
    let count = 0;
    this._pushUndo();
    for (const [k, cell] of this.activeSheet.cells.entries()) {
      if (cell.raw.includes(query)) {
        cell.raw = cell.raw.replaceAll(query, replacement);
        count++;
      }
    }
    if (count === 0) this.undoStack.pop();
    else { this.recalc(); this.notify('edit'); }
    return count;
  }

  // ---------------- 多工作表操作

  selectSheet(idx) {
    if (idx < 0 || idx >= this.sheets.length) return false;
    this.state.activeSheetIndex = idx;
    this.state.selection = { r1: 1, c1: 1, r2: 1, c2: 1, anchorR: 1, anchorC: 1 };
    this.notify('sheet');
    return true;
  }

  addSheet(name = null) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    this._pushUndo();
    let idx = this.sheets.length + 1;
    let title = name || `工作表${idx}`;
    while (this.sheets.some((s) => s.name === title)) title = `工作表${++idx}`;
    this.sheets.push(createEmptySheet(title));
    this.state.activeSheetIndex = this.sheets.length - 1;
    this.state.selection = { r1: 1, c1: 1, r2: 1, c2: 1, anchorR: 1, anchorC: 1 };
    this.recalc();
    this.notify('sheet');
    return title;
  }

  renameSheet(idx, newName) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    const trimmed = String(newName || '').trim();
    if (!trimmed || idx < 0 || idx >= this.sheets.length) return false;
    if (this.sheets.some((s, i) => i !== idx && s.name.toLowerCase() === trimmed.toLowerCase())) return false;
    this._pushUndo();
    this.sheets[idx].name = trimmed;
    this.recalc();
    this.notify('sheet');
    return true;
  }

  deleteSheet(idx) {
    if (!this.canEdit()) return false; // S9-01 紅線：降級檔禁止寫入（權威閘門在 core，不只 UI）
    if (this.sheets.length <= 1 || idx < 0 || idx >= this.sheets.length) return false;
    this._pushUndo();
    this.sheets.splice(idx, 1);
    if (this.state.activeSheetIndex >= this.sheets.length) {
      this.state.activeSheetIndex = this.sheets.length - 1;
    }
    this.recalc();
    this.notify('sheet');
    return true;
  }

  // ---------------- 統一指令匯流排（對齊 QWordCore）

  onCommand(cmdId, payload = null, requirement = 'live') {
    const entry = { ts: Date.now(), cmdId, payload, requirement, handled: false };
    if (requirement !== 'live') {
      this.commandLog.push(entry);
      return entry;
    }
    // S9-01 紅線：降級態僅放行視圖類指令（分頁/縮放/格線/凍結），任何會改資料的
    // 指令一律標 handled=false 誠實不處理——降級檔存下去就是蓋原檔。
    const MUTATING_CMDS = new Set([
      'edit.undo', 'edit.redo', 'edit.cut', 'edit.paste',
      'edit.pasteValues', 'edit.pasteFormats', 'edit.pasteFormulas', 'edit.pasteValidation', 'edit.pasteTranspose',
      'edit.clear', 'edit.clearAll', 'data.validation', 'cell.note',
      'format.bold', 'format.italic', 'format.underline', 'format.align', 'format.color',
      'format.bg', 'format.numFmt', 'format.fontSize', 'format.fontFamily', 'format.merge',
      'sheet.insertRow', 'sheet.deleteRow', 'sheet.insertCol', 'sheet.deleteCol',
      'sheet.addSheet', 'formula.autosum', 'data.sortAsc', 'data.sortDesc',
      'design.themeColor',
    ]);
    if (!this.canEdit() && MUTATING_CMDS.has(cmdId)) {
      entry.handled = false;
      this.commandLog.push(entry);
      return entry;
    }
    entry.handled = true;
    switch (cmdId) {
      case 'tab.switch': this.state.activeTab = payload; this.notify('tab'); break;
      case 'edit.undo': this.undo(); break;
      case 'edit.redo': this.redo(); break;
      case 'edit.copy': this.copySelection(false); break;
      case 'edit.cut': this.copySelection(true); break;
      case 'edit.paste': this.pasteAtSelection(); break;
      case 'edit.pasteValues': this.pasteSpecial('values'); break;
      case 'edit.pasteFormats': this.pasteSpecial('formats'); break;
      case 'edit.pasteFormulas': this.pasteSpecial('formulas'); break;
      case 'edit.pasteValidation': this.pasteSpecial('validation'); break;
      case 'edit.pasteTranspose': this.pasteSpecial('transpose'); break;
      case 'data.validation':
        if (payload && Array.isArray(payload.options)) {
          const { r1, c1, r2, c2 } = this.state.selection;
          this.setCellValidation(r1, c1, r2, c2, payload.options);
        }
        break;
      case 'cell.note':
        if (payload && typeof payload.note === 'string') {
          const { anchorR, anchorC } = this.state.selection;
          this.setCellNote(payload.r ?? anchorR, payload.c ?? anchorC, payload.note);
        }
        break;
      case 'edit.clear': this.clearSelection(false); break;
      case 'edit.clearAll': this.clearSelection(true); break;
      case 'format.bold': this.toggleStyleFlag('bold'); break;
      case 'format.italic': this.toggleStyleFlag('italic'); break;
      case 'format.underline': this.toggleStyleFlag('underline'); break;
      case 'format.align': this.applyStyleToSelection({ align: payload }); break;
      case 'format.color': this.applyStyleToSelection({ color: payload }); break;
      case 'format.bg': this.applyStyleToSelection({ bg: payload }); break;
      case 'format.numFmt': this.applyStyleToSelection({ numFmt: payload }); break;
      case 'format.fontSize': this.applyStyleToSelection({ fontSize: Number(payload) || 11 }); break;
      // 字體家族：空字串代表「不覆寫」，以 null 通知 applyStyleToSelection 移除該欄；
      // 非空字串原樣寫入 cell.style.fontFamily（由 qsheet-xlsx 與 DOM 渲染層消費）。
      case 'format.fontFamily': {
        const family = typeof payload === 'string' ? payload.trim() : '';
        this.applyStyleToSelection({ fontFamily: family || null });
        break;
      }
      case 'format.merge': this.toggleMergeSelection(); break;
      case 'sheet.insertRow': this.insertRowAt(); break;
      case 'sheet.deleteRow': this.deleteRowAt(); break;
      case 'sheet.insertCol': this.insertColAt(); break;
      case 'sheet.deleteCol': this.deleteColAt(); break;
      case 'sheet.addSheet': this.addSheet(); break;
      case 'formula.autosum': this.insertAutoSum(); break;
      case 'data.sortAsc': this.sortSelection(true); break;
      case 'data.sortDesc': this.sortSelection(false); break;
      case 'view.gridlines': this.state.showGridlines = !this.state.showGridlines; this.notify('view'); break;
      case 'view.freezeTopRow': this.state.freezeTopRow = !this.state.freezeTopRow; this.notify('view'); break;
      case 'view.zoom': this.state.zoom = Math.max(50, Math.min(200, Number(payload) || 100)); this.notify('view'); break;
      case 'design.themeColor': break;
      case 'design.openMarket': break;
      default: entry.handled = false; break;
    }
    this.commandLog.push(entry);
    return entry;
  }
}
