/**
 * Quire Sheet DOM 綁定與互動層
 *
 * 對齊 js/qword-ui.js 的探針與互動紀律：
 * - 掛載 window.QSheetShell 與 window.__qsheetLog
 * - 正確處理中文輸入法（IME compositionstart / compositionend / isComposing）
 * - 支援公式列雙向同步、鍵盤導航、拖曳選區、欄寬拖曳、多工作表分頁、.xlsx/.csv 匯入匯出
 * - 與 js/recent-store.js 整合（takePending / recordOpen）
 */

// cache-skew 紅線（scripts/cache-skew-check.mjs）：同站 JS 一律命名空間匯入＋
// 解構，混合快取下缺符號只降級不整頁死（11-30 生產事故實錄，詳見 js/home.js 頭註）。
import * as sheetCoreMod from './qsheet-core.js';
import * as formulaMod from './qsheet-formula.js';
import * as xlsxMod from './qsheet-xlsx.js';
import * as recentStore from './recent-store.js';
const { QSheetCore, createEmptySheet, createSampleWorkbook } = sheetCoreMod;
const { colToLetters, parseCellRef } = formulaMod;
const { exportCsvText, exportHtmlTableText, exportJsonText, exportOdsBytes, exportTsvText, exportXlsxBytes, importCsvText, importSheetFileBytes, importXlsxBytes, normalizeSheetFileName, SHEET_IMPORT_EXT_RE } = xlsxMod;
const SHEET_EXT_RE = SHEET_IMPORT_EXT_RE || /\.(xlsx|ods|csv|tsv|json|xls|html|htm)$/i;
const { recordOpen, takePending } = recentStore;

// cache-skew 降級守門：混合快取殘留時上面解構到的可能是舊版模組（符號 undefined），
// 直接 new 會在求值期拋 TypeError → 本模組一行都不執行 → 頁面只剩假死骨架
// （11-30 事故用戶實錄：骨架在、按鈕全死，且 F5 救不回來）。先渲染人話錯誤，
// 再中斷啟動，讓用戶知道該做什麼，而不是對著無反應的畫面猜。
(function guardCacheSkew() {
  const missing = ['QSheetCore', 'colToLetters', 'exportXlsxBytes'].filter(
    (k) => ({ QSheetCore, colToLetters, exportXlsxBytes })[k] === undefined,
  );
  if (!missing.length) return;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'position:fixed;inset:auto 16px 16px;z-index:99999;max-width:680px;margin:0 auto;' +
    'padding:14px 16px;border-radius:10px;background:#2b1d1d;color:#ffe9e9;' +
    'border:1px solid #a24b4b;font:13px/1.6 system-ui,sans-serif';
  box.innerHTML =
    '<strong>試算表未能啟動</strong><p style="margin:6px 0 0">瀏覽器留著上一版快取' +
    '（缺少：' + missing.join('、') + '）。請重新整理頁面（或按 Ctrl+Shift+R）取回最新版本。</p>';
  document.body.appendChild(box);
  throw new Error('[qsheet-ui] 混合快取殘留，缺少：' + missing.join(', '));
})();

const core = new QSheetCore();
const gridWrap = document.getElementById('qs-grid-wrap');
const gridTable = document.getElementById('qs-grid');
const cellEditor = document.getElementById('qs-cell-editor');
const nameBox = document.getElementById('qs-name-box');
const formulaInput = document.getElementById('qs-formula-input');
const fileNameInput = document.getElementById('qs-filename');
const sheetTabsEl = document.getElementById('qs-sheet-tabs');
const statusStatsEl = document.getElementById('qs-status-stats');
const saveStateEl = document.getElementById('qs-save-state');
const filePick = document.getElementById('qs-file-pick');
const toastEl = document.getElementById('qs-toast');
const findBar = document.getElementById('qs-find-bar');
const findQ = document.getElementById('qs-find-q');
const findRep = document.getElementById('qs-find-rep');
const findStatus = document.getElementById('qs-find-status');

let editingCell = null; // { r, c }
let isComposing = false;
let isDragging = false;
let dragAnchor = null;
let findHits = [];
let findCursor = -1;
let toastTimer = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

// ---------------------------------------------------------------- Render Grid

function buildMergeMap(merges) {
  const tops = new Map();
  const covered = new Set();
  for (const m of merges || []) {
    tops.set(`${m.r1},${m.c1}`, { rs: m.r2 - m.r1 + 1, cs: m.c2 - m.c1 + 1 });
    for (let r = m.r1; r <= m.r2; r++) {
      for (let c = m.c1; c <= m.c2; c++) {
        if (r === m.r1 && c === m.c1) continue;
        covered.add(`${r},${c}`);
      }
    }
  }
  return { tops, covered };
}

function renderGrid() {
  const sheet = core.activeSheet;
  const st = core.state;
  const sel = st.selection;
  const { tops, covered } = buildMergeMap(sheet.merges);

  gridTable.classList.toggle('no-gridlines', !st.showGridlines);
  gridTable.classList.toggle('freeze-top', st.freezeTopRow);
  gridTable.style.zoom = `${st.zoom}%`;

  const frag = document.createDocumentFragment();
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  const corner = document.createElement('th');
  corner.className = 'qs-corner';
  corner.title = '全選工作表';
  corner.addEventListener('click', () => core.setSelection(1, 1, st.visibleRows, st.visibleCols, 1, 1));
  htr.appendChild(corner);

  for (let c = 1; c <= st.visibleCols; c++) {
    const th = document.createElement('th');
    th.dataset.col = String(c);
    th.textContent = colToLetters(c);
    th.style.width = `${sheet.colWidths.get(c) || 96}px`;
    th.addEventListener('click', (e) => {
      if (e.target.classList.contains('qs-col-resizer')) return;
      commitEdit();
      core.setSelection(1, c, st.visibleRows, c, 1, c);
    });
    const resizer = document.createElement('div');
    resizer.className = 'qs-col-resizer';
    resizer.title = '拖曳調整欄寬，雙擊自動最適欄寬';
    resizer.addEventListener('mousedown', (e) => startColResize(e, c, th));
    resizer.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      autoFitColumnWidth(c);
    });
    th.appendChild(resizer);
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  frag.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (let r = 1; r <= st.visibleRows; r++) {
    const tr = document.createElement('tr');
    const rh = sheet.rowHeights.get(r);
    if (rh) tr.style.height = `${rh}px`;

    const rth = document.createElement('th');
    rth.className = 'qs-row-hdr';
    rth.dataset.row = String(r);
    rth.textContent = String(r);
    rth.addEventListener('click', () => {
      commitEdit();
      core.setSelection(r, 1, r, st.visibleCols, r, 1);
    });
    tr.appendChild(rth);

    for (let c = 1; c <= st.visibleCols; c++) {
      const k = `${r},${c}`;
      if (covered.has(k)) continue;
      const td = document.createElement('td');
      td.className = 'qs-cell';
      td.dataset.r = String(r);
      td.dataset.c = String(c);
      const span = tops.get(k);
      if (span) {
        if (span.rs > 1) td.rowSpan = span.rs;
        if (span.cs > 1) td.colSpan = span.cs;
      }

      const cell = core.getCell(core.activeSheetIndex, r, c);
      const evalVal = core.getEvaluatedValue(core.activeSheetIndex, r, c);
      const disp = core.getCellDisplay(core.activeSheetIndex, r, c);
      td.textContent = disp;
      if (evalVal.kind === 'number') td.classList.add('num');
      if (evalVal.kind === 'error') {
        td.classList.add('err');
        td.title = evalVal.detail ? `${evalVal.value} (${evalVal.detail})` : evalVal.value;
      }

      const sty = cell?.style;
      if (sty) {
        if (sty.bold) td.style.fontWeight = '700';
        if (sty.italic) td.style.fontStyle = 'italic';
        if (sty.underline) td.style.textDecoration = 'underline';
        if (sty.fontSize) td.style.fontSize = `${sty.fontSize}px`;
        if (sty.color) td.style.color = sty.color;
        if (sty.bg) td.style.backgroundColor = sty.bg;
        if (sty.align) td.style.textAlign = sty.align;
      }

      const inSel = r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;

      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  frag.appendChild(tbody);
  gridTable.innerHTML = '';
  gridTable.appendChild(frag);
}

function renderChrome() {
  const s = core.getState();
  fileNameInput.value = s.fileName;
  saveStateEl.textContent = s.dirty ? '尚有未匯出變更' : '本機編輯中';
  document.getElementById('btn-undo').disabled = !s.canUndo;
  document.getElementById('btn-redo').disabled = !s.canRedo;
  nameBox.value = s.selectionA1;
  if (document.activeElement !== formulaInput) {
    formulaInput.value = s.activeCellRaw;
  }

  // 同步工具列狀態按鈕
  const anchorCell = core.getCell(core.activeSheetIndex, s.selection.anchorR, s.selection.anchorC);
  const sty = anchorCell?.style || {};
  document.getElementById('btn-bold').classList.toggle('active', !!sty.bold);
  document.getElementById('btn-italic').classList.toggle('active', !!sty.italic);
  document.getElementById('btn-underline').classList.toggle('active', !!sty.underline);
  document.getElementById('sel-fontsize').value = String(sty.fontSize || 11);
  document.getElementById('sel-numfmt').value = sty.numFmt || 'general';
  document.getElementById('btn-gridlines').classList.toggle('active', s.showGridlines);
  document.getElementById('btn-freeze').classList.toggle('active', s.freezeTopRow);
  document.getElementById('sel-zoom').value = String(s.zoom);

  // 工作表分頁列
  sheetTabsEl.innerHTML = '';
  core.sheets.forEach((sh, idx) => {
    const tab = document.createElement('div');
    tab.className = 'qs-sheet-tab' + (idx === core.activeSheetIndex ? ' active' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(idx === core.activeSheetIndex));
    const label = document.createElement('span');
    label.textContent = sh.name;
    tab.appendChild(label);
    tab.addEventListener('click', () => { commitEdit(); core.selectSheet(idx); });
    tab.addEventListener('dblclick', () => {
      const next = prompt('重新命名工作表：', sh.name);
      if (next !== null) core.renameSheet(idx, next);
    });
    if (core.sheets.length > 1) {
      const del = document.createElement('button');
      del.className = 'qs-sheet-del';
      del.textContent = '×';
      del.title = '刪除此工作表';
      del.setAttribute('aria-label', `刪除工作表 ${sh.name}`);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        core.deleteSheet(idx);
      });
      tab.appendChild(del);
    }
    sheetTabsEl.appendChild(tab);
  });

  // 狀態列選區統計
  const st = s.stats;
  const parts = [];
  if (st.count > 0) parts.push(`計數: ${st.count}`);
  if (st.numericCount > 0) {
    parts.push(`加總: ${Number(st.sum.toPrecision(10)).toLocaleString('en-US')}`);
    parts.push(`平均: ${Number(st.average.toPrecision(8)).toLocaleString('en-US')}`);
  }
  statusStatsEl.textContent = parts.join('　｜　');
}

let prevSelNodes = [];
let prevHlHeaders = [];

function syncSelectionClasses() {
  for (const el of prevSelNodes) {
    el.classList.remove('active-cell', 'in-sel', 'range-top', 'range-bottom', 'range-left', 'range-right');
  }
  for (const th of prevHlHeaders) th.classList.remove('hl');
  prevSelNodes = [];
  prevHlHeaders = [];

  const sel = core.state.selection;
  const colThs = gridTable.querySelectorAll('thead th[data-col]');
  for (const th of colThs) {
    const c = Number(th.dataset.col);
    if (c >= sel.c1 && c <= sel.c2) { th.classList.add('hl'); prevHlHeaders.push(th); }
  }
  const rowThs = gridTable.querySelectorAll('tbody th.qs-row-hdr[data-row]');
  for (const th of rowThs) {
    const r = Number(th.dataset.row);
    if (r >= sel.r1 && r <= sel.r2) { th.classList.add('hl'); prevHlHeaders.push(th); }
  }
  const isMulti = sel.r1 !== sel.r2 || sel.c1 !== sel.c2;
  for (let r = sel.r1; r <= sel.r2; r++) {
    for (let c = sel.c1; c <= sel.c2; c++) {
      const td = gridTable.querySelector(`td.qs-cell[data-r="${r}"][data-c="${c}"]`);
      if (!td) continue;
      if (isMulti) td.classList.add('in-sel');
      if (r === sel.r1) td.classList.add('range-top');
      if (r === sel.r2) td.classList.add('range-bottom');
      if (c === sel.c1) td.classList.add('range-left');
      if (c === sel.c2) td.classList.add('range-right');
      if (r === sel.anchorR && c === sel.anchorC) td.classList.add('active-cell');
      prevSelNodes.push(td);
    }
  }
}

function renderAll() {
  renderGrid();
  syncSelectionClasses();
  renderChrome();
}

core.subscribe((reason) => {
  if (reason === 'selection' && gridTable.childElementCount > 0) {
    syncSelectionClasses();
    renderChrome();
    return;
  }
  renderAll();
});

// ---------------------------------------------------------------- Inline Editor (IME-safe)

function startEdit(r, c, initialText = null) {
  const td = gridTable.querySelector(`td.qs-cell[data-r="${r}"][data-c="${c}"]`);
  if (!td) return;
  editingCell = { r, c };
  const rect = td.getBoundingClientRect();
  const wrapRect = gridWrap.getBoundingClientRect();
  cellEditor.style.left = `${rect.left - wrapRect.left + gridWrap.scrollLeft}px`;
  cellEditor.style.top = `${rect.top - wrapRect.top + gridWrap.scrollTop}px`;
  cellEditor.style.width = `${rect.width}px`;
  cellEditor.style.minWidth = `${rect.width}px`;
  cellEditor.style.maxWidth = `${Math.max(rect.width, 320)}px`;
  cellEditor.style.height = `${rect.height}px`;
  cellEditor.value = initialText !== null ? initialText : core.getCellRaw(core.activeSheetIndex, r, c);
  cellEditor.classList.add('open');
  cellEditor.focus();
  if (initialText === null) cellEditor.select();
  else cellEditor.setSelectionRange(cellEditor.value.length, cellEditor.value.length);
  formulaInput.value = cellEditor.value;
}

function commitEdit() {
  if (!editingCell) return;
  const { r, c } = editingCell;
  const val = cellEditor.value;
  editingCell = null;
  cellEditor.classList.remove('open');
  core.setCellRaw(r, c, val);
}

function cancelEdit() {
  if (!editingCell) return;
  editingCell = null;
  cellEditor.classList.remove('open');
  renderChrome();
  gridWrap.focus();
}

cellEditor.addEventListener('compositionstart', () => { isComposing = true; });
cellEditor.addEventListener('compositionend', () => { isComposing = false; });
cellEditor.addEventListener('input', () => { formulaInput.value = cellEditor.value; });
cellEditor.addEventListener('keydown', (e) => {
  if (isComposing || e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    const { r, c } = editingCell;
    commitEdit();
    core.setSelection(r + (e.shiftKey ? -1 : 1), c);
    gridWrap.focus();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const { r, c } = editingCell;
    commitEdit();
    core.setSelection(r, c + (e.shiftKey ? -1 : 1));
    gridWrap.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    cancelEdit();
  }
});
cellEditor.addEventListener('blur', () => {
  if (editingCell && document.activeElement !== formulaInput) commitEdit();
});

// ---------------------------------------------------------------- Grid Pointer & Col Resize

gridTable.addEventListener('mousedown', (e) => {
  const td = e.target.closest('td.qs-cell');
  if (!td) return;
  commitEdit();
  const r = Number(td.dataset.r);
  const c = Number(td.dataset.c);
  e.preventDefault();
  isDragging = true;
  gridWrap.classList.add('is-dragging');
  if (e.shiftKey) {
    const a = core.state.selection;
    core.setSelection(a.anchorR, a.anchorC, r, c, a.anchorR, a.anchorC);
  } else {
    dragAnchor = { r, c };
    core.setSelection(r, c, r, c, r, c);
  }
  gridWrap.focus();
});

gridTable.addEventListener('mouseover', (e) => {
  if (!isDragging || !dragAnchor) return;
  const td = e.target.closest('td.qs-cell');
  if (!td) return;
  const r = Number(td.dataset.r);
  const c = Number(td.dataset.c);
  core.setSelection(dragAnchor.r, dragAnchor.c, r, c, dragAnchor.r, dragAnchor.c);
});

window.addEventListener('mouseup', () => { isDragging = false; gridWrap.classList.remove('is-dragging'); });

gridTable.addEventListener('dblclick', (e) => {
  const td = e.target.closest('td.qs-cell');
  if (!td) return;
  startEdit(Number(td.dataset.r), Number(td.dataset.c));
});

function autoFitColumnWidth(col) {
  const sheet = core.getActiveSheet();
  if (!sheet) return;
  let maxChars = 4;
  for (let r = 1; r <= core.state.visibleRows; r++) {
    const v = String(core.getCellDisplay(core.activeSheetIndex, r, col) || '');
    if (v.length > maxChars) maxChars = v.length;
  }
  const px = Math.max(72, Math.min(420, Math.round(maxChars * 9 + 24)));
  core.setColWidth(col, px);
  showToast(`已將第 ${colToLetters(col)} 欄調整至最適寬度 (${px}px)`);
}

function startColResize(e, col, th) {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const startW = th.getBoundingClientRect().width;
  const onMove = (ev) => {
    const w = Math.max(40, Math.min(480, Math.round(startW + (ev.clientX - startX))));
    th.style.width = `${w}px`;
  };
  const onUp = (ev) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    core.setColWidth(col, startW + (ev.clientX - startX));
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

// ---------------------------------------------------------------- Keyboard Navigation

gridWrap.addEventListener('keydown', (e) => {
  if (editingCell) return;
  if (e.isComposing || e.keyCode === 229) return;
  const mod = e.ctrlKey || e.metaKey;
  const sel = core.state.selection;

  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); core.onCommand(e.shiftKey ? 'edit.redo' : 'edit.undo'); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); core.onCommand('edit.redo'); return; }
  if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); core.onCommand('format.bold'); return; }
  if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); core.onCommand('format.italic'); return; }
  if (mod && e.key.toLowerCase() === 'u') { e.preventDefault(); core.onCommand('format.underline'); return; }
  if (mod && e.key.toLowerCase() === 'c') { e.preventDefault(); core.onCommand('edit.copy'); showToast('已複製選區'); return; }
  if (mod && e.key.toLowerCase() === 'x') { e.preventDefault(); core.onCommand('edit.cut'); showToast('已剪下選區'); return; }
  if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); core.onCommand('edit.paste'); return; }
  if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openFindBar(); return; }
  if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); core.setSelection(1, 1, core.state.visibleRows, core.state.visibleCols, 1, 1); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); handleCommand(e.shiftKey ? 'file.saveAs' : 'file.saveXlsx'); return; }

  const move = (dr, dc) => {
    e.preventDefault();
    if (e.shiftKey) {
      const targetR = sel.anchorR === sel.r1 ? sel.r2 + dr : sel.r1 + dr;
      const targetC = sel.anchorC === sel.c1 ? sel.c2 + dc : sel.c1 + dc;
      core.setSelection(sel.anchorR, sel.anchorC, targetR, targetC, sel.anchorR, sel.anchorC);
    } else {
      core.setSelection(sel.anchorR + dr, sel.anchorC + dc);
    }
  };

  if (e.key === 'ArrowUp') return move(-1, 0);
  if (e.key === 'ArrowDown') return move(1, 0);
  if (e.key === 'ArrowLeft') return move(0, -1);
  if (e.key === 'ArrowRight') return move(0, 1);
  if (e.key === 'PageUp') return move(-15, 0);
  if (e.key === 'PageDown') return move(15, 0);
  if (e.key === 'Home') { e.preventDefault(); core.setSelection(sel.anchorR, 1); return; }
  if (e.key === 'End') { e.preventDefault(); core.setSelection(sel.anchorR, core.state.visibleCols); return; }
  if (e.key === 'Tab') return move(0, e.shiftKey ? -1 : 1);
  if (e.key === 'Enter') { e.preventDefault(); startEdit(sel.anchorR, sel.anchorC); return; }
  if (e.key === 'F2') { e.preventDefault(); startEdit(sel.anchorR, sel.anchorC); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); core.onCommand('edit.clear'); return; }

  if (!mod && !e.altKey && e.key.length === 1) {
    e.preventDefault();
    startEdit(sel.anchorR, sel.anchorC, e.key);
  }
});

// ---------------------------------------------------------------- Formula Bar & Name Box

formulaInput.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    const { anchorR, anchorC } = core.state.selection;
    core.setCellRaw(anchorR, anchorC, formulaInput.value);
    core.setSelection(anchorR + 1, anchorC);
    gridWrap.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    formulaInput.value = core.getCellRaw(core.activeSheetIndex, core.state.selection.anchorR, core.state.selection.anchorC);
    gridWrap.focus();
  }
});

nameBox.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const val = nameBox.value.trim();
  if (val.includes(':')) {
    const [a, b] = val.split(':');
    const p1 = parseCellRef(a), p2 = parseCellRef(b);
    if (p1 && p2) { core.setSelection(p1.row, p1.col, p2.row, p2.col, p1.row, p1.col); gridWrap.focus(); return; }
  } else {
    const p = parseCellRef(val);
    if (p) { core.setSelection(p.row, p.col); gridWrap.focus(); return; }
  }
  showToast('無效的儲存格座標');
  nameBox.value = core.getSelectionLabel();
});

function persistRecentWorkbook() {
  try {
    const bytes = exportXlsxBytes(core);
    const nm = (core.state.fileName || '未命名試算表.xlsx').replace(SHEET_EXT_RE, '') + '.xlsx';
    recordOpen(nm, bytes).catch(() => {});
  } catch {}
}

fileNameInput.addEventListener('change', () => {
  const nm = fileNameInput.value.trim();
  if (nm) core.state.fileName = SHEET_EXT_RE.test(nm) ? nm : `${nm}.xlsx`;
  persistRecentWorkbook();
  renderChrome();
});

// ---------------------------------------------------------------- Ribbon & Command Dispatch

function openFindBar() {
  findBar.classList.add('open');
  findQ.focus();
  findQ.select();
}

async function openFileBytes(bytes, name) {
  try {
    const cleanName = typeof normalizeSheetFileName === 'function'
      ? normalizeSheetFileName(name)
      : String(name || '').trim();
    const wb = typeof importSheetFileBytes === 'function'
      ? await importSheetFileBytes(bytes, cleanName)
      : (cleanName.toLowerCase().endsWith('.csv')
          ? importCsvText(new TextDecoder('utf-8').decode(bytes), cleanName.replace(/\.csv$/i, '') || '工作表1')
          : await importXlsxBytes(bytes));
    core.loadWorkbook({ fileName: cleanName || name, sheets: wb.sheets });
    showToast(`已開啟 ${cleanName || name}`);
    try { await recordOpen(cleanName || name, bytes); } catch {}
  } catch (err) {
    showToast(`開檔失敗：${err.message || err}`);
  }
}

function openSheetSaveAsDialog() {
  const existing = document.getElementById('qs-saveas-dialog');
  if (existing) existing.remove();

  const curBase = (core.state.fileName || '未命名試算表').replace(/\.[^.]+$/, '');
  const overlay = document.createElement('div');
  overlay.id = 'qs-saveas-dialog';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'qs-saveas-title');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.34);z-index:2500;display:flex;align-items:center;justify-content:center;padding:16px;';

  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border-radius:10px;padding:20px 22px;width:100%;max-width:420px;box-shadow:0 12px 36px rgba(0,0,0,0.22);color:#242424;font-family:inherit;';
  card.innerHTML = [
    '<div id="qs-saveas-title" style="font-size:16px;font-weight:600;margin-bottom:14px;">試算表另存新檔</div>',
    '<label for="qs-saveas-name" style="display:block;font-size:12px;color:#605e5c;margin-bottom:4px;">檔案名稱</label>',
    '<input id="qs-saveas-name" type="text" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:12px;">',
    '<label for="qs-saveas-fmt" style="display:block;font-size:12px;color:#605e5c;margin-bottom:4px;">存檔格式</label>',
    '<select id="qs-saveas-fmt" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:16px;background:#fff;">',
    '  <option value="xlsx">Sheets 活頁簿 (.xlsx) — 完整多工作表與公式</option>',
    '  <option value="ods">OpenDocument 試算表 (.ods) — 資料與公式（不含樣式／合併格）</option>',
    '  <option value="csv">CSV 逗號分隔 (.csv) — 目前工作表（僅計算結果）</option>',
    '  <option value="tsv">TSV Tab 分隔 (.tsv) — 目前工作表（僅計算結果）</option>',
    '  <option value="json">JSON 資料 (.json) — 全部工作表（僅計算結果）</option>',
    '  <option value="html">HTML 表格 (.html) — 目前工作表（獨立網頁，不含樣式）</option>',
    '</select>',
    '<div style="display:flex;justify-content:flex-end;gap:8px;">',
    '  <button type="button" id="qs-saveas-cancel" style="padding:7px 14px;border-radius:6px;border:1px solid #c8c6c4;background:#fff;color:#242424;cursor:pointer;font-size:13px;">取消</button>',
    '  <button type="button" id="qs-saveas-ok" style="padding:7px 16px;border-radius:6px;border:none;background:#107c41;color:#fff;cursor:pointer;font-size:13px;font-weight:600;">下載存檔</button>',
    '</div>',
  ].join('');

  const nameInput = card.querySelector('#qs-saveas-name');
  const fmtSelect = card.querySelector('#qs-saveas-fmt');
  const cancelBtn = card.querySelector('#qs-saveas-cancel');
  const okBtn = card.querySelector('#qs-saveas-ok');
  // M5：用 DOM property 賦值避免 innerHTML 跳脫缺口
  nameInput.value = curBase;

  const closeDialog = () => overlay.remove();
  const submitDialog = () => {
    const base = (nameInput.value || '未命名試算表').trim().replace(/\.[^.]+$/, '') || '未命名試算表';
    const fmt = fmtSelect.value;
    closeDialog();
    const enc = new TextEncoder();
    const skewMsg = '偵測到舊版快取，請按 Ctrl+Shift+R 重新整理頁面後再試。';
    if (fmt === 'xlsx') {
      if (typeof exportXlsxBytes !== 'function') { showToast(skewMsg); return; }
      downloadBlob(exportXlsxBytes(core), `${base}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      core.state.dirty = false; renderChrome();
    } else if (fmt === 'ods') {
      if (typeof exportOdsBytes !== 'function') { showToast(skewMsg); return; }
      downloadBlob(exportOdsBytes(core), `${base}.ods`, 'application/vnd.oasis.opendocument.spreadsheet');
    } else if (fmt === 'csv') {
      if (typeof exportCsvText !== 'function') { showToast(skewMsg); return; }
      downloadBlob(enc.encode(exportCsvText(core)), `${base}.csv`, 'text/csv;charset=utf-8');
    } else if (fmt === 'tsv') {
      if (typeof exportTsvText !== 'function') { showToast(skewMsg); return; }
      downloadBlob(enc.encode(exportTsvText(core)), `${base}.tsv`, 'text/tab-separated-values;charset=utf-8');
    } else if (fmt === 'json') {
      if (typeof exportJsonText !== 'function') { showToast(skewMsg); return; }
      downloadBlob(enc.encode(exportJsonText(core)), `${base}.json`, 'application/json;charset=utf-8');
    } else if (fmt === 'html') {
      if (typeof exportHtmlTableText !== 'function') { showToast(skewMsg); return; }
      downloadBlob(enc.encode(exportHtmlTableText(core)), `${base}.html`, 'text/html;charset=utf-8');
    }
    showToast(`已另存為 ${base}.${fmt}`);
  };

  overlay.appendChild(card);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeDialog(); });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDialog();
    }
  });
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitDialog();
    }
  });
  cancelBtn.addEventListener('click', closeDialog);
  okBtn.addEventListener('click', submitDialog);
  document.body.appendChild(overlay);
  nameInput.focus();
}

function downloadBlob(bytes, fileName, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function handleCommand(cmdId, payload, requirement = 'live') {
  commitEdit();
  if (cmdId === 'tab.switch') {
    document.querySelectorAll('.qs-tab-btn').forEach((b) => {
      const on = b.dataset.tab === payload;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.qs-panel').forEach((p) => p.classList.toggle('active', p.id === payload));
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'file.open') { filePick.click(); return core.onCommand(cmdId, payload, requirement); }
  if (cmdId === 'file.saveXlsx') {
    const bytes = exportXlsxBytes(core);
    const base = (core.state.fileName || '未命名試算表').replace(SHEET_EXT_RE, '');
    const outName = `${base || '未命名試算表'}.xlsx`;
    downloadBlob(bytes, outName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    core.state.dirty = false;
    persistRecentWorkbook();
    renderChrome();
    showToast(`已匯出 ${outName}`);
    return core.onCommand(cmdId, outName, requirement);
  }
  if (cmdId === 'file.saveAs') {
    openSheetSaveAsDialog();
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'file.saveCsv') {
    const csv = exportCsvText(core);
    const base = (core.state.fileName || '未命名試算表').replace(SHEET_EXT_RE, '');
    const outName = `${base || '未命名試算表'}.csv`;
    downloadBlob(new TextEncoder().encode(csv), outName, 'text/csv;charset=utf-8');
    showToast(`已匯出 ${outName}`);
    return core.onCommand(cmdId, outName, requirement);
  }
  if (cmdId === 'file.new') {
    core.loadWorkbook({ fileName: '未命名試算表.xlsx', sheets: [createEmptySheet('工作表1')] });
    persistRecentWorkbook();
    showToast('已建立空白試算表');
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'formula.cancel') {
    cancelEdit();
    formulaInput.value = core.getCellRaw(core.activeSheetIndex, core.state.selection.anchorR, core.state.selection.anchorC);
    gridWrap.focus();
    return;
  }
  if (cmdId === 'formula.commit') {
    if (editingCell) {
      commitEdit();
    } else {
      const { anchorR, anchorC } = core.state.selection;
      core.setCellRaw(anchorR, anchorC, formulaInput.value);
    }
    gridWrap.focus();
    return;
  }
  if (cmdId === 'file.sample') {
    core.loadWorkbook(createSampleWorkbook());
    showToast('已載入示範活頁簿');
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'formula.insert') {
    const { anchorR, anchorC } = core.state.selection;
    startEdit(anchorR, anchorC, payload);
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'data.find') { openFindBar(); return core.onCommand(cmdId, payload, requirement); }
  if (cmdId === 'find.close') { findBar.classList.remove('open'); gridWrap.focus(); return; }
  if (cmdId === 'find.next') {
    findHits = core.findCells(findQ.value);
    if (findHits.length === 0) { findStatus.textContent = '查無符合儲存格'; return; }
    findCursor = (findCursor + 1) % findHits.length;
    const hit = findHits[findCursor];
    core.setSelection(hit.r, hit.c);
    findStatus.textContent = `第 ${findCursor + 1} / ${findHits.length} 筆 (${hit.ref})`;
    return;
  }
  if (cmdId === 'find.replaceAll') {
    const n = core.replaceAll(findQ.value, findRep.value);
    findStatus.textContent = `已取代 ${n} 筆`;
    return;
  }
  return core.onCommand(cmdId, payload, requirement);
}

document.getElementById('qsheet-app').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-cmd]');
  if (!btn || btn.disabled) return;
  const cmd = btn.dataset.cmd;
  const req = btn.dataset.requirement || 'live';
  const payload = btn.dataset.tab || btn.dataset.payload || null;
  handleCommand(cmd, payload, req);
});

document.getElementById('sel-fontsize').addEventListener('change', (e) => core.onCommand('format.fontSize', e.target.value));
document.getElementById('sel-numfmt').addEventListener('change', (e) => core.onCommand('format.numFmt', e.target.value));
document.getElementById('sel-zoom').addEventListener('change', (e) => core.onCommand('view.zoom', e.target.value));
document.getElementById('inp-color').addEventListener('change', (e) => core.onCommand('format.color', e.target.value));
document.getElementById('inp-bg').addEventListener('change', (e) => core.onCommand('format.bg', e.target.value));

filePick.addEventListener('change', async () => {
  const f = filePick.files && filePick.files[0];
  if (!f) return;
  await openFileBytes(new Uint8Array(await f.arrayBuffer()), f.name);
  filePick.value = '';
});

// ---------------------------------------------------------------- Probe API & Bootstrap

window.__qsheetLog = core.commandLog;
window.QSheetShell = {
  core,
  onCommand: (cmdId, payload, req = 'live') => handleCommand(cmdId, payload, req),
  getState: () => core.getState(),
  openFile: (bytes, name) => openFileBytes(bytes, name),
  exportXlsx: () => exportXlsxBytes(core),
  exportCsv: () => exportCsvText(core),
};

async function bootstrap() {
  const params = new URLSearchParams(location.search);
  // HIGH-1（覆核）：只有 URL 明確帶 ?pending=<token> 才取件。無 token 的正常啟動
  // 不得呼 takePending(undefined)（v2 已淘汰固定鍵，呼了只會碰 IndexedDB 異常），
  // 更不得在 IDB 不可用／blocked 時誤報「開檔失敗」toast 恐嚇用戶。
  const pendingToken = params.get('pending');
  if (pendingToken) {
    try {
      const pending = await takePending(pendingToken);
      if (pending && pending.bytes) {
        const pendingName = typeof normalizeSheetFileName === 'function'
          ? normalizeSheetFileName(pending.name || '')
          : String(pending.name || '').trim();
        if (/\.(xlsx|ods|csv|tsv|json|xls|html|htm)$/i.test(pendingName)) {
          await openFileBytes(new Uint8Array(pending.bytes), pendingName);
          return;
        }
        showToast(`開檔失敗：不支援的試算表格式（${pendingName || '未命名'}）`);
      }
    } catch (err) {
      showToast(`開檔失敗：${err?.message || err}`);
    }
  }

  if (params.get('sample') === '1') {
    core.loadWorkbook(createSampleWorkbook());
    return;
  }
  renderAll();
  if (!params.get('sample')) persistRecentWorkbook();
}

bootstrap();
