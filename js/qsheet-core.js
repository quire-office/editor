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

function cloneSheet(s) {
  const cells = new Map();
  for (const [k, v] of s.cells.entries()) {
    cells.set(k, { raw: v.raw, style: { ...(v.style || {}) } });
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
      selectionA1: this.getSelectionLabel(),
      activeCellRaw: this.getCellRaw(this.activeSheetIndex, this.state.selection.anchorR, this.state.selection.anchorC),
      stats: this.getSelectionStats(),
    };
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

  loadWorkbook({ fileName, sheets }) {
    this.sheets = sheets && sheets.length > 0 ? sheets.map(cloneSheet) : [createEmptySheet('工作表1')];
    this.state.fileName = fileName || '未命名試算表.xlsx';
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
    const sheet = this.sheets[sheetIdx];
    if (!sheet) return;
    const key = cellKey(r, c);
    const prev = sheet.cells.get(key);
    const nextRaw = raw == null ? '' : String(raw);
    if ((prev?.raw ?? '') === nextRaw) return;
    this._pushUndo();
    if (nextRaw === '' && (!prev || !prev.style || Object.keys(prev.style).length === 0)) {
      sheet.cells.delete(key);
    } else {
      sheet.cells.set(key, { raw: nextRaw, style: { ...(prev?.style || {}) } });
    }
    this.recalc();
    this.notify('edit');
  }

  clearSelection(clearStyles = false) {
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
            if (!prev.style || Object.keys(prev.style).length === 0) sheet.cells.delete(k);
            else sheet.cells.set(k, { raw: '', style: prev.style });
          }
        }
      }
    }
    this.recalc();
    this.notify('edit');
  }

  applyStyleToSelection(patch) {
    const { r1, c1, r2, c2 } = this.state.selection;
    this._pushUndo();
    const sheet = this.activeSheet;
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        const k = cellKey(r, c);
        const prev = sheet.cells.get(k) || { raw: '', style: {} };
        sheet.cells.set(k, { raw: prev.raw, style: { ...(prev.style || {}), ...patch } });
      }
    }
    this.notify('style');
  }

  toggleStyleFlag(flag) {
    const anchor = this.getCell(this.activeSheetIndex, this.state.selection.anchorR, this.state.selection.anchorC);
    const cur = !!(anchor && anchor.style && anchor.style[flag]);
    this.applyStyleToSelection({ [flag]: !cur });
  }

  toggleMergeSelection() {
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
        row.push(cell ? { raw: cell.raw, style: { ...(cell.style || {}) } } : { raw: '', style: {} });
      }
      data.push(row);
    }
    this.clipboard = { mode: cut ? 'cut' : 'copy', sheetIdx: this.activeSheetIndex, originR: r1, originC: c1, rows: r2 - r1 + 1, cols: c2 - c1 + 1, data };
    return this.clipboard;
  }

  pasteAtSelection() {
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

  insertRowAt(rowIdx = this.state.selection.r1) {
    this._pushUndo();
    const sheet = this.activeSheet;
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
    this.recalc();
    this.notify('structure');
  }

  deleteRowAt(rowIdx = this.state.selection.r1) {
    this._pushUndo();
    const sheet = this.activeSheet;
    const nextCells = new Map();
    for (const [k, v] of sheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      if (r === rowIdx) continue;
      nextCells.set(cellKey(r > rowIdx ? r - 1 : r, c), v);
    }
    sheet.cells = nextCells;
    sheet.merges = sheet.merges
      .filter((m) => !(m.r1 === rowIdx && m.r2 === rowIdx))
      .map((m) => ({
        ...m,
        r1: m.r1 > rowIdx ? m.r1 - 1 : m.r1,
        r2: m.r2 >= rowIdx ? Math.max(m.r1, m.r2 - 1) : m.r2,
      }));
    this.recalc();
    this.notify('structure');
  }

  insertColAt(colIdx = this.state.selection.c1) {
    this._pushUndo();
    const sheet = this.activeSheet;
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
    this.recalc();
    this.notify('structure');
  }

  deleteColAt(colIdx = this.state.selection.c1) {
    this._pushUndo();
    const sheet = this.activeSheet;
    const nextCells = new Map();
    for (const [k, v] of sheet.cells.entries()) {
      const [r, c] = k.split(',').map(Number);
      if (c === colIdx) continue;
      nextCells.set(cellKey(r, c > colIdx ? c - 1 : c), v);
    }
    sheet.cells = nextCells;
    sheet.merges = sheet.merges
      .filter((m) => !(m.c1 === colIdx && m.c2 === colIdx))
      .map((m) => ({
        ...m,
        c1: m.c1 > colIdx ? m.c1 - 1 : m.c1,
        c2: m.c2 >= colIdx ? Math.max(m.c1, m.c2 - 1) : m.c2,
      }));
    this.recalc();
    this.notify('structure');
  }

  setColWidth(col, px) {
    this.activeSheet.colWidths.set(col, Math.max(40, Math.min(480, Math.round(px))));
    this.state.dirty = true;
    this.notify('layout');
  }

  sortSelection(ascending = true) {
    const { r1, c1, r2, c2, anchorC } = this.state.selection;
    if (r2 <= r1) return false;
    this._pushUndo();
    const sheet = this.activeSheet;
    const rows = [];
    for (let r = r1; r <= r2; r++) {
      const sortVal = this.getEvaluatedValue(this.activeSheetIndex, r, anchorC);
      const cells = [];
      for (let c = c1; c <= c2; c++) {
        cells.push(sheet.cells.get(cellKey(r, c)) || null);
      }
      rows.push({ sortVal, cells });
    }
    rows.sort((a, b) => {
      const va = a.sortVal, vb = b.sortVal;
      if (va.kind === 'empty' && vb.kind === 'empty') return 0;
      if (va.kind === 'empty') return 1;
      if (vb.kind === 'empty') return -1;
      let cmp = 0;
      if (va.kind === 'number' && vb.kind === 'number') cmp = va.value - vb.value;
      else cmp = valToDisplay(va).localeCompare(valToDisplay(vb), 'zh-Hant');
      return ascending ? cmp : -cmp;
    });
    rows.forEach((row, i) => {
      const r = r1 + i;
      row.cells.forEach((cell, j) => {
        const k = cellKey(r, c1 + j);
        if (cell) sheet.cells.set(k, cell);
        else sheet.cells.delete(k);
      });
    });
    this.recalc();
    this.notify('sort');
    return true;
  }

  insertAutoSum() {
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
    entry.handled = true;
    switch (cmdId) {
      case 'tab.switch': this.state.activeTab = payload; this.notify('tab'); break;
      case 'edit.undo': this.undo(); break;
      case 'edit.redo': this.redo(); break;
      case 'edit.copy': this.copySelection(false); break;
      case 'edit.cut': this.copySelection(true); break;
      case 'edit.paste': this.pasteAtSelection(); break;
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
      default: entry.handled = false; break;
    }
    this.commandLog.push(entry);
    return entry;
  }
}
