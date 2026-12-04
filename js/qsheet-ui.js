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
import * as xlsxWasmMod from './xlsx-wasm-adapter.js';
import * as recentStore from './recent-store.js';
// t_00bdaf2b 開機載入面減重：開機只同步承載「畫面一定看得到」的共用殼（側欄 rail
// ＋Q Logo 圖示）。模板註冊表／模板圖庫／嵌入協定橋改經 js/deferred-loader.js 延後
// 載入——未就緒即呼叫會擲 QuireModuleNotReadyError（code=MODULE_NOT_READY），
// 不是 undefined.foo 的 TypeError（卡面鐵律：不准靜默失敗）。
import * as quireComponents from './components/boot-chrome.js';
import * as deferred from './deferred-loader.js';
import * as uiDialogMod from './ui-dialog.js';
import * as iconsMod from './office-icons.js';
const { QSheetCore, createEmptySheet, createSampleWorkbook } = sheetCoreMod;
const { colToLetters, parseCellRef, shiftFormulaRefs } = formulaMod;
const { exportCsvText, exportHtmlTableText, exportJsonText, exportOdsBytes, exportTsvText, exportXlsxBytes, importCsvText, importSheetFileBytes, importXlsxBytes, normalizeSheetFileName, SHEET_IMPORT_EXT_RE } = xlsxMod;
const SHEET_EXT_RE = SHEET_IMPORT_EXT_RE || /\.(xlsx|ods|csv|tsv|json|xls|html|htm)$/i;
// 自訂對話框元件（取代原生 alert/confirm/prompt）。命名空間匯入＋解構：混合快取
// 下缺符號只降級、不整頁死（cache-skew 紅線），缺件時由下方 typeof 守門顯示提示。
const { promptText, confirmAction, alertNotice, openDialogCount } = uiDialogMod;
const { recordOpen, takePending } = recentStore;

// cache-skew 降級守門：混合快取殘留時上面解構到的可能是舊版模組（符號 undefined），
// 直接 new 會在求值期拋 TypeError → 本模組一行都不執行 → 頁面只剩假死骨架
// （11-30 事故用戶實錄：骨架在、按鈕全死，且 F5 救不回來）。先渲染人話錯誤，
// 再中斷啟動，讓用戶知道該做什麼，而不是對著無反應的畫面猜。
(function guardCacheSkew() {
  // 注意：serialToDisplayDate 不列入此清單——新 core + 舊 formula 的混合快取態下，
  // 日期格只是降級回顯示序列號（舊行為），不該整頁拒絕啟動。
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

/**
 * S9-F：工作表重新命名對話框（自訂元件，取代原生 prompt）。
 *
 * 三條路徑都要有明確回饋，這是原生 prompt 做不到的：
 * 1) 降級唯讀態：不開輸入框（開了也必然失敗），直接說明原因 —— 對齊 S9-01 的
 *    「誠實告知不可用」原則，不讓用戶打完字才發現白打。
 * 2) 名稱無效（空字串／與別張同名）：框保持開啟並在框內顯示原因，可立即修正。
 *    core.renameSheet 的判定規則（trim 後比對、區分大小寫 insensitive）在此鏡射，
 *    不是另立一套更嚴的規則 —— 更嚴會擋掉 core 其實接受的名字，更鬆會讓用戶白打。
 * 3) 成功：關框；core 已 notify('sheet')，分頁由既有訂閱重繪。
 */
/**
 * @param {( ()=>Element|null )|Element} [triggerEl] 觸發元素或其解析回呼；
 *        分頁列每次 notify 都整個重繪，故建議傳回呼（見 js/ui-dialog.js 的說明）。
 */
async function openRenameDialog(idx, currentName, triggerEl) {
  if (typeof promptText !== 'function') {
    // 混合快取（新 HTML＋舊 JS）下元件缺失：誠實降級，不假裝成功也不整頁死。
    showToast('對話框元件未載入，請按 Ctrl+Shift+R 重新整理頁面後再試。');
    return;
  }
  // 重入保護：快速連擊或鍵盤重複觸發會疊開多個重新命名框，用戶對著最上層那個改名，
  // 關掉後又看到第二個框 —— 而且疊框正是 Esc 關錯對象的引爆點（見 js/ui-dialog.js
  // 的 dialogStack 註解）。已有一個框開著就不再開第二個。
  if (typeof openDialogCount === 'function' && openDialogCount() > 0) return;
  // 焦點歸還：一律包成回呼，alertNotice 與 promptText 共用。
  // 唯讀分支原本沒傳 focusReturn —— 唯讀態雙擊分頁時第一下 click 已觸發重繪，
  // 開框時 activeElement 已是 body，關閉提示後焦點掉回 body，鍵盤使用者要重新
  // Tab 一輪才回到分頁列。
  const focusReturnCb = typeof triggerEl === 'function'
    ? triggerEl
    : (triggerEl ? () => triggerEl : null);
  if (typeof core.canEdit === 'function' && !core.canEdit()) {
    if (typeof alertNotice === 'function') {
      await alertNotice({
        focusReturn: focusReturnCb,
        title: '目前為唯讀狀態',
        message: '這個檔案含有無法完整承載的內容，已以唯讀模式開啟，因此不能重新命名工作表。\n'
          // 「另存新檔」只是把複本下載到磁碟，並不會把這個頁面解鎖。原文寫「另存
          // 新檔建立可編輯的複本，再重新命名」會讓用戶另存完當場繼續改名，結果還是
          // 被打回同一個提示 —— 誠實寫法要把「重新開啟該複本」這一步寫出來。
          + '請先「另存新檔」，再開啟那個檔案（副檔名含 -quirified 的複本）後重新命名。'
          + '原始檔案未被修改。',
      });
    } else {
      showToast('唯讀檔案：不能重新命名工作表');
    }
    return;
  }
  // 以「工作表物件參考」而不是數位索引當身份：await 期間用戶可能新增／刪除／重新
  // 載入工作表，索引會位移，送出時就會改到別的分頁（或無聲失敗）。
  const targetSheet = core.sheets[idx];
  if (!targetSheet) return;
  const takenExceptSelf = (v) => core.sheets.some(
    (s) => s !== targetSheet && String(s.name).trim().toLowerCase() === String(v).trim().toLowerCase(),
  );
  const next = await promptText({
    focusReturn: focusReturnCb,
    title: '重新命名工作表',
    label: '工作表名稱',
    value: currentName,
    confirmText: '重新命名',
    cancelText: '取消',
    // 長度與禁字要和匯出端對齊：xlsx 的工作表名稱上限 31 字元，且 : \ / ? * [ ] 是
    // Excel 保留字元。放行過去會做出「打得進去、匯出來是損壞檔」的名字。
    maxLength: 31,
    validate: (v) => {
      const t = String(v ?? '').trim();
      if (!t) return '名稱不能是空白。';
      if (t.length > 31) return `名稱長度 ${t.length} 字元，超過工作表名稱上限 31 字元。`;
      const bad = t.match(/[:\\/?*[\]]/);
      if (bad) return `名稱不能包含「${bad[0]}」—— 這是檔案格式的保留字元。`;
      // 原型鍵名會打爆 JSON 匯出：exportJsonText 以 out[sheet.name] = rows 直接寫鍵，
      // 名叫 __proto__ 時是在改寫原型，該表資料匯出時會靜默消失（不是報錯，是消失）。
      if (t === '__proto__' || t === 'constructor' || t === 'prototype') {
        return '這個名稱與內部保留鍵名衝突，請改用別的名稱。';
      }
      if (t === String(currentName).trim()) return null; // 未改動：讓 core 判定，不在此攔
      if (takenExceptSelf(t)) return `已有同名工作表「${t}」。名稱不區分大小寫。`;
      return null;
    },
  });
  if (next === null) return; // 使用者取消：不碰模型
  const liveIdx = core.sheets.indexOf(targetSheet);
  if (liveIdx < 0) {
    showToast('重新命名未生效：這張工作表在對話框開啟期間已被移除。');
    return;
  }
  // 未實際改動就回傳：原寫法放行同名給 core，core 照樣 _pushUndo() + notify，用戶
  // 白白多一筆「復原後名字其實沒變」的 Undo 紀錄，而且重繪會把剛歸還的焦點打掉。
  if (String(next).trim() === String(targetSheet.name).trim()) {
    if (typeof triggerEl === 'function') {
      const back = triggerEl();
      if (back && back.isConnected !== false) { try { back.focus(); } catch {} }
    }
    return;
  }
  const ok = core.renameSheet(liveIdx, next);
  if (!ok) {
    // 走到這裡代表 core 仍拒絕（例如唯讀態在對話框開啟期間翻轉）。不能默默吞掉。
    showToast('重新命名未生效：名稱無效或檔案目前不可編輯。');
    return;
  }
  // 改名會觸發 notify('sheet') → renderChrome 把分頁列整個重建，剛剛「歸還焦點」
  // 的那個節點立刻被移除，焦點 100% 掉回 body。重繪後再照索引補交一次焦點。
  restoreTabFocus(liveIdx);
}

/**
 * 刪除工作表的唯一入口（× 鈕與分頁上的 Delete/Backspace 共用）。
 *
 * 三件事一定要在這裡做，不能丟給 core 靜默回 false：
 * 1) 刪除整張工作表連同全部資料是不可逆操作，必須先確認。confirmAction 用
 *    danger:true —— 它把預設焦點放在「取消」，誤按 Enter 不會直接刪掉資料。
 * 2) 唯讀降級態下 core.deleteSheet 會回傳 false 並一聲不響，用戶按了 × 卻看到
 *    「什麼都沒發生」。這是誠實告知原則的違反，要給明確提示。
 * 3) 刪除後分頁列重繪，焦點要照索引補交回去。
 */
async function requestDeleteSheet(idx, focusReturnCb) {
  if (typeof core.canEdit === 'function' && !core.canEdit()) {
    if (typeof alertNotice === 'function') {
      await alertNotice({
        focusReturn: focusReturnCb,
        title: '目前為唯讀狀態',
        message: '這個檔案含有無法完整承載的內容，已以唯讀模式開啟，因此不能刪除工作表。\n'
          + '原始檔案未被修改。',
      });
    } else {
      showToast('唯讀檔案：不能刪除工作表');
    }
    return;
  }
  const targetSheet = core.sheets[idx];
  if (!targetSheet) return;
  if (typeof confirmAction === 'function') {
    const yes = await confirmAction({
      focusReturn: focusReturnCb,
      danger: true,
      title: '刪除此工作表',
      message: `確定要刪除工作表「${targetSheet.name}」？`,
      detail: '該工作表的全部儲存格內容與格式會一併移除。刪除後可用「復原」（Ctrl+Z）取回。',
      confirmText: '刪除工作表',
      cancelText: '取消',
    });
    if (!yes) return;
  }
  const liveIdx = core.sheets.indexOf(targetSheet);
  if (liveIdx < 0) return; // 對話框期間已被別的途徑移除：不誤刪別張
  const ok = core.deleteSheet(liveIdx);
  if (!ok) {
    showToast('刪除未生效：至少必須保留一張工作表。');
    return;
  }
  restoreTabFocus(Math.min(liveIdx, core.sheets.length - 1));
}

/**
 * 分頁列每次重繪都是整個重建（見 renderChrome 的註解），節點身分不可依賴；
 * 因此「焦點還在不在分頁列上」只能靠索引在重繪之後重新定位。
 */
function restoreTabFocus(idx) {
  const tab = sheetTabsEl && sheetTabsEl.querySelectorAll('.qs-sheet-tab')[idx];
  if (tab) { try { tab.focus(); } catch {} }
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
        // 字體家族：DOM 表格渲染層直接套用 font-family；實際字形仍由作業系統已安裝
        // 字型決定，本殼未內嵌字型檔（見 docs/reports/SHEET_DD_LEDGER.md 的誠實邊界）。
        if (sty.fontFamily) td.style.fontFamily = sty.fontFamily;
        if (sty.color) td.style.color = sty.color;
        if (sty.bg) td.style.backgroundColor = sty.bg;
        if (sty.align) td.style.textAlign = sty.align;
      }

      if (cell?.note) {
        td.classList.add('has-note');
        td.title = td.title ? `${td.title}\n備註：${cell.note}` : `備註：${cell.note}`;
      }

      if (cell?.validation && cell.validation.type === 'list' && Array.isArray(cell.validation.options) && cell.validation.options.length > 0) {
        td.classList.add('has-validation');
        const dvBtn = document.createElement('button');
        dvBtn.type = 'button';
        dvBtn.className = 'qs-dv-arrow';
        dvBtn.textContent = '▾';
        dvBtn.title = '開啟下拉清單';
        dvBtn.setAttribute('aria-label', '開啟下拉清單');
        dvBtn.addEventListener('mousedown', (ev) => { ev.preventDefault(); ev.stopPropagation(); });
        dvBtn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          commitEdit();
          core.setSelection(r, c, r, c, r, c);
          openValidationDropdown(td, r, c, cell.validation);
        });
        td.appendChild(dvBtn);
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

const lossyBannerEl = document.getElementById('qs-lossy-banner');

function renderLossyBanner() {
  if (!lossyBannerEl) return;
  const st = core.getState();
  if (st.lossyImport) {
    lossyBannerEl.hidden = false;
    const head = document.createElement('strong');
    head.textContent = '唯讀降級模式：';
    const detail = document.createElement('span');
    const items = (st.unsupported || []).map((u) => u.label || u.kind).join('、') || '未支援內容';
    detail.textContent = `此檔案含 ${items}，本編輯器無法完整承載；編輯已停用，`
      + '存檔將預設加 -quirified 後綴並另存新檔，不會覆蓋原檔。';
    lossyBannerEl.replaceChildren(head, detail);
  } else {
    lossyBannerEl.hidden = true;
    lossyBannerEl.replaceChildren();
  }
}

function renderChrome() {
  const s = core.getState();
  // 開關鈕的狀態不能只靠 class 變顏色：報讀器讀不到「按下去之後是開還是關」
  // （WCAG 4.1.2）。aria-pressed 才是狀態的權威宣告。
  // 宣告位置必須在所有使用點之前：const 有 TDZ，放太后面會讓 renderChrome 整個
  // 拋 ReferenceError（本輪真機踩過，整頁 chrome 不再更新）。
  const setPressed = (id, on) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('active', !!on);
    el.setAttribute('aria-pressed', String(!!on));
  };
  fileNameInput.value = s.fileName;
  saveStateEl.textContent = s.readOnly
    ? '唯讀（降級匯入）'
    : (s.dirty ? '尚有未匯出變更' : '本機編輯中');
  document.getElementById('btn-undo').disabled = !s.canUndo;
  document.getElementById('btn-redo').disabled = !s.canRedo;
  nameBox.value = s.selectionA1;
  if (document.activeElement !== formulaInput) {
    formulaInput.value = s.activeCellRaw;
  }

  // 同步工具列狀態按鈕
  const anchorCell = core.getCell(core.activeSheetIndex, s.selection.anchorR, s.selection.anchorC);
  const sty = anchorCell?.style || {};
  setPressed('btn-bold', sty.bold);
  setPressed('btn-italic', sty.italic);
  setPressed('btn-underline', sty.underline);
  document.getElementById('sel-fontsize').value = String(sty.fontSize || 11);
  // 回填字體家族：未設定時落回首項「預設（不覆寫）」（value=""），與其他下拉的
  // 「以錨定儲存格狀態為準」慣例一致。
  const fontFamilySel = document.getElementById('sel-fontfamily');
  if (fontFamilySel) fontFamilySel.value = sty.fontFamily || '';
  document.getElementById('sel-numfmt').value = sty.numFmt || 'general';
  setPressed('btn-gridlines', s.showGridlines);
  setPressed('btn-freeze', s.freezeTopRow);
  document.getElementById('sel-zoom').value = String(s.zoom);

  // 工作表分頁列
  // replaceChildren 取代 innerHTML=''：後者在嚴格 Trusted Types CSP 下直接丟
  // TypeError（整個分頁列會消失），而且它是個 HTML sink，靜態掃描永遠要把這行
  // 當成例外盯著。清空用 replaceChildren() 語意也比較明確。
  sheetTabsEl.replaceChildren();
  core.sheets.forEach((sh, idx) => {
    const isActive = idx === core.activeSheetIndex;
    const tab = document.createElement('div');
    tab.className = 'qs-sheet-tab' + (isActive ? ' active' : '');
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', String(isActive));
    // S9-F：role=tab 若不可聚焦，鍵盤使用者根本到不了分頁，重新命名就只剩滑鼠
    // 一條路（原生 prompt 時代是這樣）。補 tabindex 讓「焦點歸還給觸發者」對
    // 鍵盤路徑真正有意義，而不只是滑鼠路徑湊巧能還。
    //
    // 為何是 roving tabindex（只有選中那顆在 Tab 序列裡）：role=tablist 的標準
    // 導覽模型是「Tab 進入清單一次，清單內用方向鍵走」。每顆都 tabIndex=0 的話，
    // 20 張工作表就要按 20 次 Tab 才能穿過分頁列（對鍵盤使用者是懲罰），而且偏離
    // role=tab 被輔助科技預期的行為。焦點仍可用 .focus() 落在 -1 的節點上，
    // 所以 rename 後的焦點歸還不受影響。
    tab.tabIndex = isActive ? 0 : -1;
    const label = document.createElement('span');
    label.textContent = sh.name;
    tab.appendChild(label);
    tab.addEventListener('click', () => { commitEdit(); core.selectSheet(idx); });
    // S9-F：重新命名改用自訂對話框元件（js/ui-dialog.js），不再走原生 prompt。
    // 原生框的實際缺陷（不只是外觀）：背景分頁不顯示而被靜默丟棄；且無法驗證
    // 輸入 —— core.renameSheet 對空名或同名工作表回傳 false 時 UI 一聲不響，
    // 用戶看到「打了名字卻什麼都沒發生」。自訂元件把這些變成框內的明確錯誤訊息。
    // 傳「解析回呼」而不是節點：雙擊的第一下 click 已觸發分頁重繪，currentTarget
    // 到對話框關閉時多半是被移除的舊節點（實測焦點會掉回 body）。按索引在關閉當時
    // 重查，才能把焦點交給當前活著的那顆分頁。
    const resolveTab = () => sheetTabsEl.querySelectorAll('.qs-sheet-tab')[idx] || null;
    const openRename = () => { openRenameDialog(idx, sh.name, resolveTab); };
    tab.addEventListener('dblclick', (e) => {
      // 刪除鈕就在分頁裡；在它上面雙擊不該順開重新命名框（使用者按到的是 ×）。
      if (e.target.closest('.qs-sheet-del')) return;
      openRename();
    });
    tab.addEventListener('keydown', (e) => {
      // 必須先擋掉從子元素（刪除鈕 ×）冒泡上來的鍵盤事件：× 是 <button>，鍵盤
      // 使用者 Tab 到它按 Enter 時，事件會冒泡到分頁被這裡搶走 —— 結果不是刪除
      // 工作表，而是開啟重新命名對話框（real bug，本輪 review 抓出）。
      if (e.target !== tab) return;
      const n = core.sheets.length;
      switch (e.key) {
        case 'F2': // spreadsheet 生態的重新命名慣例（Excel/Windows 檔案總管同規）
          e.preventDefault();
          openRename();
          break;
        case 'Enter':
        case ' ': {
          // role=tab 的標準語意是 Enter/Space＝選取這個分頁（不是重新命名）。
          // 改名走 F2 與雙擊，兩者都已存在。
          e.preventDefault();
          commitEdit();
          core.selectSheet(idx);
          break;
        }
        case 'ArrowLeft':
        case 'ArrowRight':
        case 'Home':
        case 'End': {
          // 原實作完全無法用鍵盤切換工作表（只有滑鼠 click）—— 純鍵盤使用者被鎖死
          // 在第一張表（WCAG 2.1.1）。補清單導覽：方向鍵/Home/End 移動並選取。
          e.preventDefault();
          if (!n) break;
          let to = e.key === 'Home' ? 0
            : e.key === 'End' ? n - 1
              : (idx + (e.key === 'ArrowRight' ? 1 : -1) + n) % n;
          commitEdit();
          core.selectSheet(to);
          restoreTabFocus(to);
          break;
        }
        case 'Delete':
        case 'Backspace': {
          // 鍵盤沒有 × 可按；給一條等價路徑（共用同一個刪除流程，含唯讀與確認）。
          if (core.sheets.length <= 1) break;
          e.preventDefault();
          requestDeleteSheet(idx, resolveTab);
          break;
        }
        default:
      }
    });
    if (core.sheets.length > 1) {
      const del = document.createElement('button');
      del.type = 'button'; // 顯式：預設 submit，將來被包進 form 就不會誤提交
      del.className = 'qs-sheet-del';
      del.textContent = '×';
      del.title = '刪除此工作表';
      del.setAttribute('aria-label', `刪除工作表 ${sh.name}`);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        requestDeleteSheet(idx, resolveTab);
      });
      del.addEventListener('keydown', (e) => {
        // 不讓 Enter/Space 冒泡到分頁（分頁的 Enter 是「選取」，兩件事不該同時發生）。
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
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
  positionFillHandle();
}

function renderAll() {
  renderGrid();
  syncSelectionClasses();
  renderChrome();
  renderLossyBanner();
}

core.subscribe((reason) => {
  // C1 收尾：填滿選單只在「填滿仍是堆疊頂端那次動作」時才有意義。任何
  // edit/undo/redo/load/sheet 變動都讓它失效（smart tag 與選單一起收），避免用戶
  // 先做了別的編輯、再回頭點舊選單去改一份已變動的文件。
  // _fillOwnEditDepth：填滿自身（與它的前置 restoreSnapshot）也會 notify('edit')，
  // 用計數器把這段排除，否則填滿一完成就把自己的選單收了。
  if (!_fillOwnEditDepth
      && (reason === 'edit' || reason === 'undo' || reason === 'redo' || reason === 'load' || reason === 'sheet')) {
    lastFillMeta = null;
    hideAutoFillButton();
  }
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
  // S9-01：降級態的編輯入口給明確反饋（core 層才是權威閘門；這裡避免「按了沒反應」）
  if (!core.canEdit()) {
    showToast('此檔案為降級匯入，已停編輯；請以另存新檔方式保留修改');
    return;
  }
  // M4 修復（PM 親驗實錄）：編輯框就蓋在選取格上，綠色填充柄卻仍浮在右下角
  // 壓住輸入框（拖到它會誤觸填充拖曳）。進入編輯即收柄；之後任何選取變化
  // （renderChrome 路徑）會重新定位，不需在此還原。
  fillHandleEl.style.display = 'none';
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
  // HIGH（PM 親驗實錄）：瀏覽器在 contextmenu 之前必定先派發 mousedown(button=2)，
  // 原本這裡不區分按鈕 → 選好 A1:C3 後右鍵，選區先被壓成單格，
  // 「多格選區右鍵」永遠只作用在右鍵點到的那一格。右鍵交給 contextmenu 處理。
  if (e.button !== 0) return;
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
  // t_6482fd40：QSheetCore 只有 getter `activeSheet`（js/qsheet-core.js），從未提供
  // getActiveSheet() 方法。原寫法在**取值當下**就拋 TypeError（core 上該屬性是
  // undefined，呼叫 undefined 不是回傳 undefined），下一行的 `if (!sheet) return`
  // 根本輪不到執行 ⇒ 雙擊欄邊界「自動最適欄寬」這條用戶路徑 100% 壞掉且只在
  // 瀏覽器炸（Node selfcheck 走 window===undefined 分支，零鑑別力），故逃過歷輪閘門。
  const sheet = core.activeSheet;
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
    const finalW = Math.round(startW + (ev.clientX - startX));
    // t_6482fd40（第二層缺陷，實測驅動）：零位移也要寫 core 有兩個後果——
    //  (1) 用戶只是**點一下**欄邊界，setColWidth 照寫 notify('layout') → renderAll
    //      把整個 <thead> 重建，.qs-col-resizer 節點在第 1 擊與第 2 擊之間被換掉
    //      ⇒ 瀏覽器無法把兩擊配成一對 dblclick ⇒ autoFitColumnWidth 永遠進不去
    //      （這正是「連按欄邊界自動寬度」壞掉的一半原因，只修 getActiveSheet 那行
    //       仍然 0% 可用，實錄見 docs/reports/AUTOFIT_COLUMN_VERIFY.md）；
    //  (2) 同一發零位移寫入把 state.dirty 翻成 true ⇒ 檔名沒動卻掛上「未儲存」髒態。
    // 故零位移一律不寫模型；把 th 的暫態 inline 寬度收回到原值，避免殘留浮動樣式。
    if (finalW === Math.round(startW)) {
      th.style.width = `${Math.round(startW)}px`;
      return;
    }
    core.setColWidth(col, finalW);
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
  if (mod && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    if (e.shiftKey) { core.onCommand('edit.pasteValues'); showToast('已僅貼上值'); }
    else if (e.altKey) { core.onCommand('edit.pasteFormats'); showToast('已僅貼上格式'); }
    else { core.onCommand('edit.paste'); }
    return;
  }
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
  if (e.key === 'Delete' || e.key === 'Backspace') {
    e.preventDefault();
    if (!core.canEdit()) { showToast('此檔案為降級匯入，已停編輯'); return; }
    core.onCommand('edit.clear');
    return;
  }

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
    if (!core.canEdit()) {
      showToast('此檔案為降級匯入，已停編輯；請以另存新檔方式保留修改');
      return;
    }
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

/**
 * 路線二（按需 Wasm 分塊）的**能力閘門**（與 js/qslides-ui.js 的 pptxChunksEnabled 同型、
 * 同一契約）：分塊資產（vendor/pkg-xlsx/）尚未發佈、部署端也沒有抓取步驟，故預設不發
 * 那個必然 404 的探測請求——實測動態 import／GET／HEAD 三種探測在 Chrome 一律留一則
 * 「Failed to load resource: 404」console error，用戶每次開 .xlsx 都會白吃一次網路往返
 * 與一條 console 錯誤。啟用契約：部署端放進分塊的同時設 `window.QUIRE_WASM_CHUNKS.xlsx`。
 */
function xlsxChunksEnabled() {
  try {
    return Boolean(typeof window !== 'undefined' && window.QUIRE_WASM_CHUNKS
      && window.QUIRE_WASM_CHUNKS.xlsx);
  } catch { return false; }
}

async function openFileBytes(bytes, name) {
  try {
    const cleanName = typeof normalizeSheetFileName === 'function'
      ? normalizeSheetFileName(name)
      : String(name || '').trim();
    // 分塊在能力閘門放行時才試；未部署（預設態）回傳 null → `||` 原樣落回既有三條分支。
    const wasmWb = (xlsxChunksEnabled() && cleanName.toLowerCase().endsWith('.xlsx'))
      ? await xlsxWasmMod.tryImportXlsxViaWasm?.(bytes, cleanName, createEmptySheet)
      : null;
    const wb = wasmWb || (typeof importSheetFileBytes === 'function'
      ? await importSheetFileBytes(bytes, cleanName)
      : (cleanName.toLowerCase().endsWith('.csv')
          ? importCsvText(new TextDecoder('utf-8').decode(bytes), cleanName.replace(/\.csv$/i, '') || '工作表1')
          : await importXlsxBytes(bytes)));
    // S9-01：把匯入端記帳的降級狀態帶進 core（權威閘門據此降唯讀）。
    const labels = xlsxMod.XLSX_UNSUPPORTED_LABELS || {};
    const unsupported = (wb.unsupported || []).map((u) => ({ ...u, label: labels[u.kind] || u.kind }));
    core.loadWorkbook({
      fileName: cleanName || name,
      sheets: wb.sheets,
      lossyImport: Boolean(wb.lossyImport),
      unsupported,
    });
    showToast(`已開啟 ${cleanName || name}`);
    if (wb.lossyImport) {
      showToast('此檔案含未支援內容，已降為唯讀；存檔將另存新檔，不覆蓋原檔');
    }
    try { await recordOpen(cleanName || name, bytes); } catch {}
  } catch (err) {
    showToast(`開檔失敗：${err.message || err}`);
  }
}

function openSheetSaveAsDialog() {
  const existing = document.getElementById('qs-saveas-dialog');
  if (existing) existing.remove();

  let curBase = (core.state.fileName || '未命名試算表').replace(/\.[^.]+$/, '');
  // S9-01：降級匯入預設加 -quirified 後綴，避免無意間以原檔名取回/覆蓋（同 Slides）
  if (core.state.readOnly && !/-quirified$/i.test(curBase)) curBase = `${curBase}-quirified`;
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
    // S9-01：降級態的警示列（文字由下方 DOM 注入，避免 innerHTML 拼字串）
    core.state.readOnly ? '<p id="qs-saveas-lossy" role="alert" style="margin:0 0 12px;padding:8px 10px;border-radius:6px;background:#fffbeb;color:#92400e;border:1px solid #f59e0b;font-size:12px;line-height:1.5;"></p>' : '',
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
  const lossyNote = card.querySelector('#qs-saveas-lossy');
  if (lossyNote) {
    lossyNote.textContent = `注意：此檔案含無法完整承載的內容（${core.getLossySummary() || '未支援項目'}），`
      + '另存的檔案會遺失這些項目。原始檔案未被修改。';
  }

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
  if (cmdId === 'design.openMarket') {
    if (new URLSearchParams(window.location.search).get('embed') === '1') {
      showToast('嵌入模式不允許跳離編輯器，請由宿主頁面呼叫 loadTemplate 切換模板');
      return core.onCommand(cmdId, { blockedInEmbed: true }, requirement);
    }
    const res = core.onCommand(cmdId, payload, requirement);
    window.location.href = './templates.html?app=sheets';
    return res;
  }
  if (cmdId === 'design.themeColor' && typeof payload === 'string') {
    if (!core.canEdit()) {
      showToast('此檔案為唯讀降級模式，禁止套用色彩主題');
      return core.onCommand(cmdId, payload, requirement);
    }
    const [rawAccent, rawSoft] = payload.split('|');
    const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;
    const safeAccent = HEX_RE.test(String(rawAccent || '').trim()) ? String(rawAccent).trim() : '#107c41';
    const safeSoft = HEX_RE.test(String(rawSoft || '').trim()) ? String(rawSoft).trim() : '#e6f4ea';
    const sheet = core.activeSheet;
    if (sheet && sheet.cells) {
      let maxCol = 1;
      for (const k of sheet.cells.keys()) {
        const parts = String(k).split(',');
        const c = Number(parts[1]) || 1;
        if (c > maxCol) maxCol = c;
      }
      core._pushUndo();
      let styledCount = 0;
      for (let c = 1; c <= maxCol; c++) {
        const key = `${1},${c}`;
        const prev = sheet.cells.get(key);
        if (prev) {
          sheet.cells.set(key, {
            raw: prev.raw,
            style: { ...(prev.style || {}), bold: true, bg: safeSoft, color: safeAccent },
          });
          styledCount += 1;
        }
      }
      if (styledCount === 0) {
        for (let c = 1; c <= maxCol; c++) {
          const key = `${1},${c}`;
          sheet.cells.set(key, {
            raw: '',
            style: { bold: true, bg: safeSoft, color: safeAccent },
          });
        }
      }
      core.notify('style');
      showToast('已套用工作表色彩主題');
    }
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'tab.switch') {
    document.querySelectorAll('.qs-tab-btn').forEach((b) => {
      const on = b.dataset.tab === payload;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.qs-panel').forEach((p) => p.classList.toggle('active', p.id === payload));
    // t_00bdaf2b：切到「設計」頁籤才載入模板圖庫（含 template-registry）；失敗必報 toast。
    if (payload === 'tab-design') void ensureSheetsDesignToolsWithToast();
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'formula.insertPicker') {
    openFunctionPicker();
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'file.open') { filePick.click(); return core.onCommand(cmdId, payload, requirement); }
  if (cmdId === 'file.saveXlsx') {
    // S9-01：降級檔按「儲存」默默以原檔名寫出降級版 = 用戶下一步就是蓋掉原檔。
    // 改走另存對話框（預設 -quirified），與 Slides 同口徑。
    if (core.state.readOnly) { openSheetSaveAsDialog(); return core.onCommand(cmdId, payload, requirement); }
    const bytes = exportXlsxBytes(core);
    const base = (core.state.fileName || '未命名試算表').replace(SHEET_EXT_RE, '');
    const outName = `${base || '未命名試算表'}.xlsx`;
    core.state.dirty = false;
    if (typeof recordOpen === 'function') {
      void recordOpen(outName, bytes).catch(() => {});
    } else {
      persistRecentWorkbook();
    }
    renderChrome();
    const saveBadge = document.getElementById('qs-save-state');
    if (saveBadge) saveBadge.textContent = '已存於本機 IndexedDB';
    showToast(`已儲存「${outName}」至本機 IndexedDB（下載請點「另存新檔」）`);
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
  if (cmdId === 'data.validation') {
    if (payload && Array.isArray(payload.options)) {
      return core.onCommand(cmdId, payload, requirement);
    }
    void openValidationDialog();
    return core.onCommand(cmdId, payload, requirement);
  }
  if (cmdId === 'cell.note') {
    if (payload && typeof payload.note === 'string') {
      return core.onCommand(cmdId, payload, requirement);
    }
    const { anchorR, anchorC } = core.state.selection;
    void openNoteDialog(anchorR, anchorC);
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
document.getElementById('sel-fontfamily').addEventListener('change', (e) => core.onCommand('format.fontFamily', e.target.value));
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

// ---------------------------------------------------------------- Fill Handle, AutoFill, fx Picker & Context Menu

const QS_FX_CATALOG = [
  { name: 'SUM', cat: '常用', sig: 'SUM(數值1, [數值2], ...)', desc: '計算儲存格範圍或數值的總和' },
  { name: 'AVERAGE', cat: '常用', sig: 'AVERAGE(數值1, [數值2], ...)', desc: '計算算術平均值' },
  { name: 'COUNT', cat: '統計', sig: 'COUNT(值1, [值2], ...)', desc: '計算包含數字的儲存格數量' },
  { name: 'COUNTA', cat: '統計', sig: 'COUNTA(值1, [值2], ...)', desc: '計算非空白儲存格數量' },
  { name: 'COUNTIF', cat: '統計', sig: 'COUNTIF(範圍, 條件)', desc: '計算符合單一條件的儲存格數量' },
  { name: 'SUMIF', cat: '數學', sig: 'SUMIF(範圍, 條件, [加總範圍])', desc: '依單一條件加總儲存格' },
  { name: 'SUMIFS', cat: '數學', sig: 'SUMIFS(加總範圍, 條件範圍1, 條件1, ...)', desc: '依多重條件加總儲存格' },
  { name: 'SUMPRODUCT', cat: '數學', sig: 'SUMPRODUCT(陣列1, [陣列2], ...)', desc: '傳回對應陣列乘積的總和' },
  { name: 'IF', cat: '常用', sig: 'IF(條件, 真值, 假值)', desc: '依條件成立與否傳回不同結果' },
  { name: 'IFS', cat: '邏輯', sig: 'IFS(條件1, 值1, 條件2, 值2, ...)', desc: '檢查多個條件並傳回第一個成立的結果' },
  { name: 'IFERROR', cat: '邏輯', sig: 'IFERROR(公式, 錯誤替代值)', desc: '若公式出錯則傳回指定替代值' },
  { name: 'AND', cat: '邏輯', sig: 'AND(邏輯1, [邏輯2], ...)', desc: '所有引數皆為 TRUE 時傳回 TRUE' },
  { name: 'OR', cat: '邏輯', sig: 'OR(邏輯1, [邏輯2], ...)', desc: '任一引數為 TRUE 時傳回 TRUE' },
  { name: 'VLOOKUP', cat: '查閱', sig: 'VLOOKUP(搜尋值, 資料表, 欄序號, [精確比對])', desc: '在資料表首欄搜尋並傳回同列指定欄的值' },
  { name: 'HLOOKUP', cat: '查閱', sig: 'HLOOKUP(搜尋值, 資料表, 列序號, [精確比對])', desc: '在資料表首列搜尋並傳回同欄指定列的值' },
  { name: 'INDEX', cat: '查閱', sig: 'INDEX(陣列, 列號, [欄號])', desc: '依列欄索引傳回範圍內的值' },
  { name: 'MATCH', cat: '查閱', sig: 'MATCH(搜尋值, 搜尋範圍, [比對類型])', desc: '傳回搜尋值在範圍中的相對位置' },
  { name: 'MAX', cat: '常用', sig: 'MAX(數值1, [數值2], ...)', desc: '傳回一組數值中的最大值' },
  { name: 'MIN', cat: '常用', sig: 'MIN(數值1, [數值2], ...)', desc: '傳回一組數值中的最小值' },
  { name: 'ROUND', cat: '數學', sig: 'ROUND(數值, 位數)', desc: '將數值四捨五入至指定小數位數' },
  { name: 'ABS', cat: '數學', sig: 'ABS(數值)', desc: '傳回數值的絕對值' },
  { name: 'MOD', cat: '數學', sig: 'MOD(被除數, 除數)', desc: '傳回兩數相除的餘數' },
  { name: 'CONCAT', cat: '文字', sig: 'CONCAT(文字1, [文字2], ...)', desc: '將多個文字字串串接為一' },
  { name: 'LEFT', cat: '文字', sig: 'LEFT(文字, [字元數])', desc: '從文字左側擷取指定字元數' },
  { name: 'RIGHT', cat: '文字', sig: 'RIGHT(文字, [字元數])', desc: '從文字右側擷取指定字元數' },
  { name: 'MID', cat: '文字', sig: 'MID(文字, 起始位置, 字元數)', desc: '從文字指定位置擷取字元' },
  { name: 'LEN', cat: '文字', sig: 'LEN(文字)', desc: '傳回文字字串的字元長度' },
  { name: 'TRIM', cat: '文字', sig: 'TRIM(文字)', desc: '移除文字前後多餘空白' },
  { name: 'DATE', cat: '日期', sig: 'DATE(年, 月, 日)', desc: '建立標準日期序號' },
  { name: 'YEAR', cat: '日期', sig: 'YEAR(日期)', desc: '傳回日期的年份' },
  { name: 'MONTH', cat: '日期', sig: 'MONTH(日期)', desc: '傳回日期的月份' },
  { name: 'DAY', cat: '日期', sig: 'DAY(日期)', desc: '傳回日期的日數' },
];

const fillHandleEl = document.createElement('div');
fillHandleEl.className = 'qs-fill-handle';
fillHandleEl.title = '拖曳自動填滿（或雙擊快速向下填滿）';
fillHandleEl.setAttribute('aria-label', '自動填滿控制點');
gridWrap.appendChild(fillHandleEl);

const fillBadgeEl = document.createElement('div');
fillBadgeEl.className = 'qs-fill-badge';
document.body.appendChild(fillBadgeEl);

const autoFillBtnEl = document.createElement('button');
autoFillBtnEl.type = 'button';
autoFillBtnEl.className = 'qs-autofill-btn';
autoFillBtnEl.title = '自動填滿選項';
autoFillBtnEl.innerHTML = '<span>自動填滿</span><span>▾</span>';
gridWrap.appendChild(autoFillBtnEl);

let lastFillMeta = null; // { src, dst, dir, mode, sheetIdx, version, before }  mode 可能是 'mixed'

// 填滿自身（含前置 restoreSnapshot）會 notify('edit')，這段期間不得把剛建立的
// lastFillMeta 收掉 → 用計數器標記「這是填滿自己的編輯」。
let _fillOwnEditDepth = 0;
function _inFillEdit(fn) {
  _fillOwnEditDepth++;
  try { return fn(); } finally { _fillOwnEditDepth--; }
}

// C1：填滿選單的「重套用」安全閘——工作表沒換、且 undo 堆疊頂端仍是那次填滿。
function isFillStillCurrent() {
  if (!lastFillMeta || !lastFillMeta.before) return false;
  if (core.activeSheetIndex !== lastFillMeta.sheetIdx) return false;
  return core.mutationVersion === lastFillMeta.version;
}
let fillDragState = null;

function positionFillHandle() {
  if (!gridWrap || !gridTable) return;
  const sel = core.state.selection;
  // M4 修復（PM 親驗實錄）：選取右下角若是**合併範圍的被覆蓋格**（示範簿標題
  // A1:F1 就是這種），那一格根本沒有渲染出來的 <td>，原本 querySelector 拿到 null
  // → 填充柄與自動填滿鈕整個消失，使用者無法對這個選取做填充。
  // 正解＝把座標對齊到它所屬合併範圍的錨點格（r1,c1），那裡一定有 <td>。
  let rr = sel.r2, cc = sel.c2;
  const sheet = core.activeSheet;
  const cover = sheet && (sheet.merges || []).find((m) =>
    rr >= m.r1 && rr <= m.r2 && cc >= m.c1 && cc <= m.c2);
  if (cover) { rr = cover.r1; cc = cover.c1; }
  const td = gridTable.querySelector(`td.qs-cell[data-r="${rr}"][data-c="${cc}"]`);
  if (!td || editingCell) {
    fillHandleEl.style.display = 'none';
    return;
  }
  const wrapRect = gridWrap.getBoundingClientRect();
  const tdRect = td.getBoundingClientRect();
  const x = (tdRect.right - wrapRect.left) + gridWrap.scrollLeft - 4;
  const y = (tdRect.bottom - wrapRect.top) + gridWrap.scrollTop - 4;
  fillHandleEl.style.left = `${Math.round(x)}px`;
  fillHandleEl.style.top = `${Math.round(y)}px`;
  fillHandleEl.style.display = 'block';
}

function shiftFormulaRefsForFill(raw, dr, dc) {
  // HIGH（PM 親驗實錄）：本函式原先用 parseCellRef 回傳值的 .c/.r 欄位名——
  // 該函式實際回傳 { row, col }，於是 parsed.c/.r 恆 undefined，Math.max(1, undefined+dc)
  // = NaN，拖填充柄把 `=A1+1` 寫成 `=NaN+1`（資料損壞）。且自寫正字元字串參照、
  // 表名前綴與函式名，也與公式列／xlsx 存檔鏈的位移規則分岔成第二把尺。
  // 正解＝改用倉內共用的 formulaMod.shiftFormulaRefs（qsheet-core.js 的插列／插欄
  // 與 qsheet-xlsx.js 的共享公式展開都吃這把：跳過字串字面值與表名、辨 $ 鎖定、
  // 越界誠實輸出 #REF!），單尺原則。
  if (typeof raw !== 'string' || !raw.startsWith('=')) return raw;
  const shifted = shiftFormulaRefs(raw.slice(1), dr, dc);
  return `=${shifted}`;
}

// Fill 軸的數字判定（H7 修復）：先 trim 再判 Number，否則 '   '（純空格）會被
// Number('   ') === 0 判成數字 0，把空格當 0 算進等差數列。
function isNumericRaw(raw) {
  const s = String(raw ?? '').trim();
  return s !== '' && Number.isFinite(Number(s));
}

// 拆「前綴 + 尾數」（'Item 03' → { prefix:'Item ', digits:'03' }）；不符回傳 null。
function splitTail(raw) {
  const m = String(raw ?? '').match(/^(.*?)(\d+)$/);
  return m ? { prefix: m[1], digits: m[2] } : null;
}

// 這一條（欄／列）該不該以數列填滿（H7 修復）：原實作只在 executeAutoFill 用
// 「第一欄／第一列」決定整批 mode → A 欄文字 + B 欄 1,2 往下拖時整批變複製，
// B 欄不會遞增；文字尾數（Item 1）也永遠被判成複製。改由每條軸各自判斷。
function axisIsSeries(cells) {
  const n = cells.length;
  if (n === 0) return false;
  if (cells.some((c) => String(c?.raw ?? '').startsWith('='))) return false;
  if (cells.every((c) => isNumericRaw(c?.raw))) return true;
  const tails = cells.map((c) => splitTail(c?.raw));
  return tails.every((t) => t !== null) && tails.every((t) => t.prefix === tails[0].prefix);
}

// stepSign：單格向外填的方向（down/right = +1、up/left = -1）。多格由呼叫端傳
// **反序序列**來表達方向（向上填把序列反過來），故只有 n === 1 需要這個符號。
function computeSeriesValue(sourceCells, stepIdx, mode, stepSign = 1) {
  // sourceCells: array of { raw, style } along fill axis
  const n = sourceCells.length;
  const baseCell = sourceCells[((stepIdx % n) + n) % n];
  const raw = baseCell?.raw ?? '';
  if (mode === 'formats') return null; // caller keeps destination raw
  if (mode === 'copy' || String(raw).startsWith('=')) {
    return raw;
  }
  const nums = sourceCells.map((c) => Number(c?.raw));
  const allNumeric = sourceCells.every((c) => isNumericRaw(c?.raw));
  if (allNumeric) {
    if (n >= 2) {
      const diffs = [];
      for (let i = 1; i < n; i++) diffs.push(nums[i] - nums[i - 1]);
      const avgStep = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const val = nums[n - 1] + avgStep * (stepIdx - n + 1);
      return String(Number(val.toPrecision(12)));
    }
    if (mode === 'series') {
      return String(Number((nums[0] + stepSign * stepIdx).toPrecision(12)));
    }
    return String(nums[0]);
  }
  // 文字尾數遞增（如 Item 1 -> Item 2）。C2 修復：
  // 原式以 baseCell（已隨 stepIdx % n 輪換）為基準，卻又再加 (stepIdx % n)，
  // 等於**雙重進位**——實測 ['Item 1','Item 2'] 填 4 格得到 Item 3,5,5,7（跳號＋重複）。
  // 正解＝只從「序列末端」外推一次：尾數步差由來源序列算出（Item 1, Item 3 → 步差 2），
  // 前綴需全序列一致才遞增（不一致時誠實退回複製），前導零依原位寬保留。
  const tails = sourceCells.map((c) => splitTail(c?.raw));
  const uniform = tails.length > 0 && tails.every((t) => t && t.prefix === tails[0].prefix);
  if (uniform && (mode === 'series' || n >= 2)) {
    const nums = tails.map((t) => parseInt(t.digits, 10));
    const width = tails[n - 1].digits.length; // 前導零寬度錨定末格
    let step;
    if (n >= 2) {
      const diffs = [];
      for (let i = 1; i < n; i++) diffs.push(nums[i] - nums[i - 1]);
      step = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    } else {
      step = mode === 'series' ? stepSign : 0;
    }
    const val = nums[n - 1] + step * (stepIdx - n + 1);
    const neg = val < 0;
    const body = String(Math.abs(Math.round(val)));
    return `${tails[n - 1].prefix}${neg ? '-' : ''}${body.padStart(width, '0')}`;
  }
  return raw;
}

function executeAutoFill(src, dst, dir, requestedMode = null) {
  // S9-01：填充直接寫 sheet.cells（繞過 core.setCellRaw），是獨立的一條寫入路徑，
  // 必須在這裡自己過紅線閘門，否則降級檔照樣能被填滿改動。
  if (!core.canEdit()) { showToast('此檔案為降級匯入，已停編輯'); return null; }
  // 填滿自己在結尾會 notify('edit')（設定 lastFillMeta 之後）——若讓那聲通知流進
  // core.subscribe 的失效邏輯，選單會在誕生的同一刻被收掉。故整趟包進
  // _inFillEdit，對所有呼叫端（拖填充柄、雙擊快速填、選單重套）一致生效。
  return _inFillEdit(() => executeAutoFillInner(src, dst, dir, requestedMode));
}

function executeAutoFillInner(src, dst, dir, requestedMode) {
  const sheet = core.activeSheet;
  if (!sheet) return;
  const srcRows = src.r2 - src.r1 + 1;
  const srcCols = src.c2 - src.c1 + 1;

  // C1 修復：填滿**之前**先快照（含工作表索引與 mutationVersion）。
  // 原實作在選單切換模式時無條件 `core.undo()`，等於假設「堆疊頂端一定是這次填滿」——
  // 用戶填滿後只要按過 Ctrl+Z、Delete、或在他格打過字，那個假設就破了，
  // core.undo() 會靜默抹掉填滿之前的無關編輯（資料遺失）。
  // 現在：① 快照直接當作回滾點（不靠 undo 猜），② 版本／工作表不符就拒絕重套。
  // H7 修復（5）：填滿不得寫進「被合併範圍遮蔽」的儲存格——那些格畫面上看不見，
  // 但 SUM() 之類公式會把它們算進去，形成隱性資料污染。命中就整格跳過。
  const mergesAtFill = (sheet.merges || []);
  const hiddenByMerge = (r, c) => mergesAtFill.some((m) =>
    r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2 && !(r === m.r1 && c === m.c1));

  const fillSnapshot = core._snapshot();
  const fillSheetIdx = core.activeSheetIndex;
  const fillVersion = core.mutationVersion + 1; // _pushUndo 之後的版本
  core._pushUndo();
  let lastPreviewVal = '';
  // 逐軸推斷後，實際用了哪些模式（toon 與選單標記都以此為準，不誇大）。
  let usedSeries = false, usedCopy = false;

  if (dir === 'down' || dir === 'up') {
    for (let c = src.c1; c <= src.c2; c++) {
      const series = [];
      for (let r = src.r1; r <= src.r2; r++) {
        const cell = core.getCell(core.activeSheetIndex, r, c);
        series.push({ raw: cell?.raw ?? '', style: { ...(cell?.style || {}) } });
      }
      const stepDir = dir === 'down' ? 1 : -1;
      // H7 修復（1）：模式逐軸判斷（原實作只看第一欄／第一列決定整批）。
      const axisMode = requestedMode || (axisIsSeries(series) ? 'series' : 'copy');
      if (axisMode === 'series') usedSeries = true; else if (axisMode === 'copy') usedCopy = true;
      let k = 0;
      for (let r = dir === 'down' ? src.r2 + 1 : src.r1 - 1; dir === 'down' ? r <= dst.r2 : r >= dst.r1; r += stepDir) {
        k++;
        const srcIdx = dir === 'down' ? (srcRows + k - 1) : (-k);
        const modIdx = ((srcIdx % srcRows) + srcRows) % srcRows;
        const srcCell = series[modIdx];
        const srcRowActual = src.r1 + modIdx;
        if (hiddenByMerge(r, c)) continue; // 被合併遮蔽 → 跳過，不寫幽靈值
        let nextRaw;
        if (axisMode === 'formats') {
          nextRaw = core.getCell(core.activeSheetIndex, r, c)?.raw ?? '';
        } else if (String(srcCell.raw).startsWith('=')) {
          nextRaw = shiftFormulaRefsForFill(srcCell.raw, r - srcRowActual, 0);
        } else if (dir === 'down') {
          nextRaw = computeSeriesValue(series, srcRows + k - 1, axisMode, 1);
        } else {
          const revSeries = [...series].reverse();
          nextRaw = computeSeriesValue(revSeries, srcRows + k - 1, axisMode, -1);
        }
        const prevDest = core.getCell(core.activeSheetIndex, r, c);
        const nextStyle = axisMode === 'valuesOnly' ? { ...(prevDest?.style || {}) } : { ...(srcCell.style || {}) };
        if (nextRaw === '' && Object.keys(nextStyle).length === 0) {
          sheet.cells.delete(`${r},${c}`);
        } else {
          sheet.cells.set(`${r},${c}`, { raw: String(nextRaw ?? ''), style: nextStyle });
        }
        lastPreviewVal = String(nextRaw ?? '');
      }
    }
  } else {
    for (let r = src.r1; r <= src.r2; r++) {
      const series = [];
      for (let c = src.c1; c <= src.c2; c++) {
        const cell = core.getCell(core.activeSheetIndex, r, c);
        series.push({ raw: cell?.raw ?? '', style: { ...(cell?.style || {}) } });
      }
      const stepDir = dir === 'right' ? 1 : -1;
      // H7 修復（1）：模式逐軸判斷。
      const axisMode = requestedMode || (axisIsSeries(series) ? 'series' : 'copy');
      if (axisMode === 'series') usedSeries = true; else if (axisMode === 'copy') usedCopy = true;
      let k = 0;
      for (let c = dir === 'right' ? src.c2 + 1 : src.c1 - 1; dir === 'right' ? c <= dst.c2 : c >= dst.c1; c += stepDir) {
        k++;
        // C2 修復：向左填需與向上填同尺（srcIdx = -k 從序列尾端倒取）。原本寫死
        // (k-1)，使得 `dir === 'left'` 時**值**走 revSeries（倒序）而**樣式／公式位移**
        // 走正序 series[modIdx] → 值與樣式跨欄對調、公式鏡像錯排。
        const srcIdx = dir === 'right' ? (srcCols + k - 1) : (-k);
        const modIdx = ((srcIdx % srcCols) + srcCols) % srcCols;
        const srcCell = series[modIdx];
        const srcColActual = src.c1 + modIdx;
        if (hiddenByMerge(r, c)) continue; // 被合併遮蔽 → 跳過
        let nextRaw;
        if (axisMode === 'formats') {
          nextRaw = core.getCell(core.activeSheetIndex, r, c)?.raw ?? '';
        } else if (String(srcCell.raw).startsWith('=')) {
          nextRaw = shiftFormulaRefsForFill(srcCell.raw, 0, c - srcColActual);
        } else if (dir === 'right') {
          nextRaw = computeSeriesValue(series, srcCols + k - 1, axisMode, 1);
        } else {
          const revSeries = [...series].reverse();
          nextRaw = computeSeriesValue(revSeries, srcCols + k - 1, axisMode, -1);
        }
        const prevDest = core.getCell(core.activeSheetIndex, r, c);
        const nextStyle = axisMode === 'valuesOnly' ? { ...(prevDest?.style || {}) } : { ...(srcCell.style || {}) };
        if (nextRaw === '' && Object.keys(nextStyle).length === 0) {
          sheet.cells.delete(`${r},${c}`);
        } else {
          sheet.cells.set(`${r},${c}`, { raw: String(nextRaw ?? ''), style: nextStyle });
        }
        lastPreviewVal = String(nextRaw ?? '');
      }
    }
  }

  // H7：實際生效的模式可能逐軸不同（混合），toast 與選單標記都照實反映。
  const effectiveMode = requestedMode || (usedSeries && usedCopy ? 'mixed' : usedSeries ? 'series' : 'copy');
  lastFillMeta = { src, dst, dir, mode: effectiveMode, sheetIdx: fillSheetIdx, version: fillVersion, before: fillSnapshot };
  core.recalc();
  core.setSelection(dst.r1, dst.c1, dst.r2, dst.c2, src.anchorR, src.anchorC);
  core.notify('edit');
  showAutoFillButton(dst);
  const modeLabel = effectiveMode === 'series' ? '以數列填滿'
    : effectiveMode === 'formats' ? '僅以格式填滿'
    : effectiveMode === 'valuesOnly' ? '填滿但不填入格式'
    : effectiveMode === 'mixed' ? '混合（部分欄／列以數列、部分複製）' : '複製儲存格';
  showToast(`已填滿範圍（${modeLabel}）`);
  return lastPreviewVal;
}

function hideAutoFillButton() {
  autoFillBtnEl.style.display = 'none';
}

function showAutoFillButton(dst) {
  // M4：同 positionFillHandle——dst 右下角落在合併範圍內時改用錨點格定位。
  let rr = dst.r2, cc = dst.c2;
  const sheet = core.activeSheet;
  const cover = sheet && (sheet.merges || []).find((m) =>
    rr >= m.r1 && rr <= m.r2 && cc >= m.c1 && cc <= m.c2);
  if (cover) { rr = cover.r1; cc = cover.c1; }
  const td = gridTable.querySelector(`td.qs-cell[data-r="${rr}"][data-c="${cc}"]`);
  if (!td) { autoFillBtnEl.style.display = 'none'; return; }
  const wrapRect = gridWrap.getBoundingClientRect();
  const tdRect = td.getBoundingClientRect();
  autoFillBtnEl.style.left = `${Math.round((tdRect.right - wrapRect.left) + gridWrap.scrollLeft + 4)}px`;
  autoFillBtnEl.style.top = `${Math.round((tdRect.bottom - wrapRect.top) + gridWrap.scrollTop + 4)}px`;
  autoFillBtnEl.style.display = 'inline-flex';
}

// MEDIUM（PM 親驗實錄）：智能標記（自動填滿選項鈕）原本只在「下次拖填充柄」時才收，
// 之後永不消失——它定位在填滿範圍右下角＋4px，正好**壓在相鄰儲存格上並吞掉該格的
// 點擊與右鍵**（CDP 實錄：填滿後右鍵 C3，hit-test 命中的是這個鈕的 <span>，
// #qs-ctx-wrap 從不出現）。Excel 的 smart tag 是在下一次互動即消失。修法＝任何
// 發生在它外面的 pointerdown、以及選取／捲動變化，都收掉它（單尺：收的動作統一
// 走 hideAutoFillButton）。
autoFillBtnEl.dataset.v7Dismiss = '1';
window.addEventListener('pointerdown', (e) => {
  if (autoFillBtnEl.style.display === 'none') return;
  if (autoFillBtnEl.contains(e.target)) return;
  hideAutoFillButton();
}, true);
gridWrap.addEventListener('scroll', hideAutoFillButton, { passive: true });

// MEDIUM（PM 親驗實錄）：三處浮層（填滿選單／fx 選擇器／右鍵選單）原本各自用
// `setTimeout(...,0)` 註冊 `off`(pointerdown) 與 `esc`(keydown)，而且**只移除自己**：
//  1) 點選單項目或呼叫 closeFloatingMenus() 關掉浮層時，document 上那兩條監聽
//     **永遠留著**（它們的閉包抓住已被移除的 menu 節點）→ 越開越多、且對已消失的
//     節點做 contains() 判斷，行為不可預期。
//  2) 若在 0ms timer 觸發前就關掉（快速連點），會先 remove 再 add → 監聽永久殘留。
//  3) 填滿選單連 Escape 都不能關。
// 修法＝每個浮層一個 AbortController，註冊期立即（不再 setTimeout），
// 收尾一律走 ac.abort()，closeFloatingMenus() 統一 abort 全部。
const _floatControllers = new Set();
function _makeFloatScope() {
  const ac = new AbortController();
  _floatControllers.add(ac);
  ac.signal.addEventListener('abort', () => _floatControllers.delete(ac), { once: true });
  return ac;
}
function _abortAllFloats() {
  for (const ac of [..._floatControllers]) ac.abort();
  _floatControllers.clear();
}

function closeFloatingMenus() {
  _abortAllFloats();
  document.querySelectorAll('.qs-float-menu, .qs-float-submenu, .qs-dv-menu, .qs-fx-picker, #qs-ctx-wrap').forEach((el) => el.remove());
}

autoFillBtnEl.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!lastFillMeta) return;
  closeFloatingMenus();
  const menu = document.createElement('div');
  menu.className = 'qs-float-menu';
  const opts = [
    { key: 'copy', label: '複製儲存格 (C)' },
    { key: 'series', label: '以數列填滿 (S)' },
    { key: 'formats', label: '僅以格式填滿 (F)' },
    { key: 'valuesOnly', label: '填滿但不填入格式 (O)' },
  ];
  for (const o of opts) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qs-float-item' + (lastFillMeta.mode === o.key ? ' is-active' : '');
    b.textContent = o.label;
    b.addEventListener('click', () => {
      closeFloatingMenus();
      // C1：只有「堆疊頂端確實是這次填滿」才允許重套。不符就誠實收掉選單，
      // 絕不 core.undo()（那會撤銷到無關的編輯上）。
      if (!isFillStillCurrent()) {
        showToast('文件已變動，無法重新套用填滿');
        lastFillMeta = null;
        hideAutoFillButton();
        return;
      }
      // 回到填滿前的快照再套用新模式（不依賴 undo 堆疊順序）。
      // 整段包在 _inFillEdit：兩次 notify('edit') 都不該收掉這個選單本身。
      _inFillEdit(() => {
        core.restoreSnapshot(lastFillMeta.before);
        executeAutoFill(lastFillMeta.src, lastFillMeta.dst, lastFillMeta.dir, o.key);
      });
    });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const br = autoFillBtnEl.getBoundingClientRect();
  menu.style.left = `${Math.min(br.left, window.innerWidth - 210)}px`;
  menu.style.top = `${Math.min(br.bottom + 4, window.innerHeight - 170)}px`;
  // M1：立即註冊（不再 setTimeout，避免「先關後加」的永久殘留）、Escape 可關、
  // 收尾統一 abort（原本只移除 off、且關選單時兩條監聽全洩漏在 document 上）。
  const ac = _makeFloatScope();
  const off = (ev) => { if (!menu.contains(ev.target)) { closeFloatingMenus(); } };
  const esc = (ev) => { if (ev.key === 'Escape') { closeFloatingMenus(); } };
  document.addEventListener('pointerdown', off, { capture: true, signal: ac.signal });
  document.addEventListener('keydown', esc, { capture: true, signal: ac.signal });
});

fillHandleEl.addEventListener('mousedown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  commitEdit();
  closeFloatingMenus();
  autoFillBtnEl.style.display = 'none';
  const sel = core.state.selection;
  fillDragState = {
    src: { r1: sel.r1, c1: sel.c1, r2: sel.r2, c2: sel.c2, anchorR: sel.anchorR, anchorC: sel.anchorC },
    dst: { r1: sel.r1, c1: sel.c1, r2: sel.r2, c2: sel.c2 },
    dir: null,
  };
});

fillHandleEl.addEventListener('dblclick', (e) => {
  e.preventDefault();
  e.stopPropagation();
  commitEdit();
  fillDragState = null;
  const sel = core.state.selection;
  const st = core.state;
  const hasVal = (r, c) => {
    const cell = core.getCell(core.activeSheetIndex, r, c);
    return cell && cell.raw !== '' && cell.raw !== undefined;
  };
  let endR = sel.r2;
  const probeCols = [sel.c1 - 1, sel.c2 + 1].filter((c) => c >= 1 && c <= st.visibleCols);
  for (const pc of probeCols) {
    let r = sel.r2 + 1;
    while (r <= st.visibleRows && hasVal(r, pc)) {
      if (r > endR) endR = r;
      r++;
    }
    if (endR > sel.r2) break;
  }
  if (endR <= sel.r2) {
    showToast('相鄰欄下方無連續資料列可供快速填滿');
    return;
  }
  const src = { r1: sel.r1, c1: sel.c1, r2: sel.r2, c2: sel.c2, anchorR: sel.anchorR, anchorC: sel.anchorC };
  const dst = { r1: sel.r1, c1: sel.c1, r2: endR, c2: sel.c2 };
  executeAutoFill(src, dst, 'down', null);
});

window.addEventListener('mousemove', (e) => {
  if (!fillDragState) return;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const td = el && el.closest ? el.closest('td.qs-cell') : null;
  if (!td) return;
  const tr = Number(td.dataset.r);
  const tc = Number(td.dataset.c);
  const { src } = fillDragState;

  let dir = null;
  let dst = { r1: src.r1, c1: src.c1, r2: src.r2, c2: src.c2 };
  if (tr > src.r2) { dir = 'down'; dst.r2 = tr; }
  else if (tr < src.r1) { dir = 'up'; dst.r1 = tr; }
  else if (tc > src.c2) { dir = 'right'; dst.c2 = tc; }
  else if (tc < src.c1) { dir = 'left'; dst.c1 = tc; }

  fillDragState.dir = dir;
  fillDragState.dst = dst;

  gridTable.querySelectorAll('td.qs-cell.fill-preview').forEach((n) => n.classList.remove('fill-preview'));
  if (dir) {
    for (let r = dst.r1; r <= dst.r2; r++) {
      for (let c = dst.c1; c <= dst.c2; c++) {
        if (r >= src.r1 && r <= src.r2 && c >= src.c1 && c <= src.c2) continue;
        const cellEl = gridTable.querySelector(`td.qs-cell[data-r="${r}"][data-c="${c}"]`);
        if (cellEl) cellEl.classList.add('fill-preview');
      }
    }
    fillBadgeEl.textContent = `${dst.r2 - dst.r1 + 1}列 × ${dst.c2 - dst.c1 + 1}欄`;
    fillBadgeEl.style.left = `${e.clientX + 14}px`;
    fillBadgeEl.style.top = `${e.clientY + 14}px`;
    fillBadgeEl.style.display = 'block';
  } else {
    fillBadgeEl.style.display = 'none';
  }
});

window.addEventListener('mouseup', () => {
  if (!fillDragState) return;
  const { src, dst, dir } = fillDragState;
  fillDragState = null;
  fillBadgeEl.style.display = 'none';
  gridTable.querySelectorAll('td.qs-cell.fill-preview').forEach((n) => n.classList.remove('fill-preview'));
  if (dir) {
    executeAutoFill(src, dst, dir, null);
  }
});

// ---------------------------------------------------------------- fx 插入函式選擇器
function openFunctionPicker() {
  closeFloatingMenus();
  const picker = document.createElement('div');
  picker.className = 'qs-fx-picker';
  picker.setAttribute('role', 'dialog');
  picker.setAttribute('aria-label', '插入函式');

  const hdr = document.createElement('div');
  hdr.className = 'qs-fx-picker-hdr';
  hdr.innerHTML = '<span>插入函式 (fx)</span>';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  closeBtn.style.cssText = 'border:none;background:transparent;cursor:pointer;font-size:14px;color:#605e5c;';
  closeBtn.addEventListener('click', () => picker.remove());
  hdr.appendChild(closeBtn);

  const search = document.createElement('input');
  search.type = 'text';
  search.placeholder = '搜尋函式（例如 SUM、VLOOKUP、IF…）';

  const catsWrap = document.createElement('div');
  catsWrap.className = 'qs-fx-cats';
  const cats = ['全部', '常用', '數學', '統計', '邏輯', '查閱', '文字', '日期'];
  let activeCat = '全部';

  const list = document.createElement('div');
  list.className = 'qs-fx-list';

  const renderList = () => {
    list.textContent = '';
    const q = search.value.trim().toLowerCase();
    const matched = QS_FX_CATALOG.filter((f) => {
      if (activeCat !== '全部' && f.cat !== activeCat) return false;
      if (!q) return true;
      return f.name.toLowerCase().includes(q) || f.desc.toLowerCase().includes(q);
    });
    for (const f of matched) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'qs-fx-row';
      row.innerHTML = `<strong>${f.sig}</strong><span>${f.desc}</span>`;
      row.addEventListener('click', () => {
        picker.remove();
        formulaInput.focus();
        const cur = formulaInput.value || '';
        formulaInput.value = cur.startsWith('=') ? `${cur}${f.name}(` : `=${f.name}(`;
        const len = formulaInput.value.length;
        formulaInput.setSelectionRange(len, len);
        showToast(`已帶入 ${f.name}()，請輸入儲存格範圍後按 Enter`);
      });
      list.appendChild(row);
    }
  };

  for (const c of cats) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qs-fx-cat' + (c === activeCat ? ' active' : '');
    btn.textContent = c;
    btn.addEventListener('click', () => {
      activeCat = c;
      catsWrap.querySelectorAll('.qs-fx-cat').forEach((x) => x.classList.toggle('active', x === btn));
      renderList();
    });
    catsWrap.appendChild(btn);
  }

  search.addEventListener('input', renderList);
  picker.append(hdr, search, catsWrap, list);
  document.body.appendChild(picker);

  const fxBtn = document.getElementById('qs-fx-insert');
  const r = fxBtn ? fxBtn.getBoundingClientRect() : { left: 220, bottom: 160 };
  // M4 修復（PM 親驗實錄）：原本寫成 `Math.min(Math.max(12, r.left), innerWidth - 400)`
  // ——夾限順序反了。視窗窄於 400px 時 `innerWidth - 400` 是負數，整個選單被推到
  // 螢幕左緣外（看不到也點不到）。正解＝先求可得上限（且上限不得低於 12），再夾左界。
  const fxMaxLeft = Math.max(12, window.innerWidth - 400);
  picker.style.left = `${Math.max(12, Math.min(r.left, fxMaxLeft))}px`;
  picker.style.top = `${Math.min(r.bottom + 6, Math.max(12, window.innerHeight - 360))}px`;
  renderList();
  search.focus();

  // M1：立即註冊＋AbortController 統一收尾（原本 setTimeout 延遲註冊、
  // 且 off/esc 各自只移除自己 → 點項目關閉時兩條監聽全洩漏在 document 上）。
  const ac = _makeFloatScope();
  const off = (ev) => { if (!picker.contains(ev.target) && ev.target !== fxBtn) closeFloatingMenus(); };
  const esc = (ev) => { if (ev.key === 'Escape') closeFloatingMenus(); };
  document.addEventListener('pointerdown', off, { capture: true, signal: ac.signal });
  document.addEventListener('keydown', esc, { capture: true, signal: ac.signal });
}

// ---------------------------------------------------------------- 資料驗證（下拉清單）與儲存格備註（MS Excel 風格）
function openValidationDropdown(td, r, c, validation) {
  closeFloatingMenus();
  const menu = document.createElement('div');
  menu.className = 'qs-dv-menu';
  menu.setAttribute('role', 'listbox');
  const currentRaw = core.getCellRaw(core.activeSheetIndex, r, c);

  for (const opt of validation.options) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'qs-dv-item' + (currentRaw === opt ? ' is-selected' : '');
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', String(currentRaw === opt));
    const chk = document.createElement('span');
    chk.className = 'qs-dv-check';
    chk.textContent = currentRaw === opt ? '✓' : '';
    const txt = document.createElement('span');
    txt.textContent = opt;
    item.append(chk, txt);
    item.addEventListener('click', () => {
      closeFloatingMenus();
      core.setCellRaw(r, c, opt);
      gridWrap.focus();
    });
    menu.appendChild(item);
  }

  const sep = document.createElement('div');
  sep.className = 'qs-float-sep';
  menu.appendChild(sep);

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'qs-dv-item qs-dv-edit';
  editBtn.textContent = '編輯資料驗證規則...';
  editBtn.addEventListener('click', () => {
    closeFloatingMenus();
    void openValidationDialog();
  });
  menu.appendChild(editBtn);

  document.body.appendChild(menu);
  const tr = td.getBoundingClientRect();
  const mr = menu.getBoundingClientRect();
  menu.style.minWidth = `${Math.max(150, tr.width)}px`;
  menu.style.left = `${Math.min(tr.left, Math.max(8, window.innerWidth - Math.max(mr.width, tr.width) - 10))}px`;
  const spaceBelow = window.innerHeight - tr.bottom;
  const top = spaceBelow >= mr.height + 12 ? tr.bottom + 2 : Math.max(8, tr.top - mr.height - 2);
  menu.style.top = `${top}px`;

  const ac = _makeFloatScope();
  const off = (ev) => { if (!menu.contains(ev.target)) closeFloatingMenus(); };
  const esc = (ev) => { if (ev.key === 'Escape') closeFloatingMenus(); };
  document.addEventListener('pointerdown', off, { capture: true, signal: ac.signal });
  document.addEventListener('keydown', esc, { capture: true, signal: ac.signal });
}

async function openValidationDialog() {
  if (!core.canEdit()) {
    showToast('此檔案為唯讀降級模式，禁止修改資料驗證');
    return;
  }
  const sel = core.state.selection;
  const cell = core.getCell(core.activeSheetIndex, sel.anchorR, sel.anchorC);
  const existing = cell?.validation?.options?.join(', ') || '已完成, 進行中, 待處理';
  if (typeof promptText !== 'function') {
    showToast('對話框元件未載入，無法開啟資料驗證設定');
    return;
  }
  const res = await promptText({
    title: '資料驗證（下拉式清單）',
    label: '請輸入下拉清單項目，以逗號分隔（清空則移除此選區的資料驗證）：',
    initialValue: existing,
    placeholder: '例如：已完成, 進行中, 待處理',
    confirmText: '套用規則',
    cancelText: '取消',
  });
  if (res === null) return;
  const opts = String(res).split(/[,，\r\n]/).map((s) => s.trim()).filter(Boolean);
  core.setCellValidation(sel.r1, sel.c1, sel.r2, sel.c2, opts);
  showToast(opts.length ? `已套用下拉清單驗證（${opts.length} 個選項）` : '已移除選區的資料驗證');
}

async function openNoteDialog(r, c) {
  if (!core.canEdit()) {
    showToast('此檔案為唯讀降級模式，禁止編輯備註');
    return;
  }
  const cell = core.getCell(core.activeSheetIndex, r, c);
  if (typeof promptText !== 'function') {
    showToast('對話框元件未載入，無法編輯備註');
    return;
  }
  const res = await promptText({
    title: cell?.note ? '編輯儲存格備註' : '插入儲存格備註',
    label: `儲存格 ${colToLetters(c)}${r} 備註內容（清空則刪除備註）：`,
    initialValue: cell?.note || '',
    placeholder: '輸入備註文字...',
    confirmText: '儲存備註',
    cancelText: '取消',
  });
  if (res === null) return;
  core.setCellNote(r, c, res);
  showToast(String(res).trim() ? '已儲存儲存格備註' : '已刪除儲存格備註');
}

// ---------------------------------------------------------------- Sheets 右鍵選單＋迷你工具列
gridWrap.addEventListener('contextmenu', (e) => {
  const td = e.target && e.target.closest ? e.target.closest('td.qs-cell') : null;
  if (!td) return;
  e.preventDefault();
  commitEdit();
  closeFloatingMenus();

  const r = Number(td.dataset.r);
  const c = Number(td.dataset.c);
  const sel = core.state.selection;
  const inside = r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;
  if (!inside) {
    core.setSelection(r, c, r, c, r, c);
  }

  const wrap = document.createElement('div');
  wrap.id = 'qs-ctx-wrap';
  wrap.style.cssText = 'position:fixed;z-index:3200;display:flex;flex-direction:column;';

  // MS Excel 雙列浮動迷你格式列（對齊 M365 Excel）
  const mini = document.createElement('div');
  mini.className = 'qs-ctx-mini qs-ctx-mini-excel';

  const row1 = document.createElement('div');
  row1.className = 'qs-mini-row';
  const fontSel = document.createElement('select');
  fontSel.className = 'qs-mini-select qs-mini-font';
  fontSel.setAttribute('aria-label', '字型');
  for (const fn of ['新細明體', '微軟正黑體', 'Calibri', 'Arial']) {
    const o = document.createElement('option');
    o.value = fn; o.textContent = fn;
    fontSel.appendChild(o);
  }
  const sizeSel = document.createElement('select');
  sizeSel.className = 'qs-mini-select qs-mini-size';
  sizeSel.setAttribute('aria-label', '字級');
  const curSize = Number(core.getCell(core.activeSheetIndex, r, c)?.style?.fontSize) || 12;
  for (const sz of [10, 11, 12, 14, 16, 18, 20, 24]) {
    const o = document.createElement('option');
    o.value = String(sz); o.textContent = String(sz);
    if (sz === curSize) o.selected = true;
    sizeSel.appendChild(o);
  }
  sizeSel.addEventListener('change', () => { handleCommand('format.fontSize', Number(sizeSel.value)); });

  const mkMiniBtn = ({ label, icon, style, title, run }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qs-mini-btn';
    b.title = title;
    if (icon && typeof iconsMod.createOfficeIcon === 'function') {
      b.appendChild(iconsMod.createOfficeIcon(icon, 15));
    } else {
      b.textContent = label;
    }
    if (style) b.style.cssText = style;
    b.addEventListener('click', () => { closeFloatingMenus(); run(); });
    return b;
  };

  row1.append(
    fontSel,
    sizeSel,
    mkMiniBtn({ label: 'A⁺', style: 'font-weight:600;font-size:12px;', title: '放大字型', run: () => handleCommand('format.fontSize', Math.min(24, curSize + 2)) }),
    mkMiniBtn({ label: 'A⁻', style: 'font-size:11px;', title: '縮小字型', run: () => handleCommand('format.fontSize', Math.max(10, curSize - 2)) }),
    mkMiniBtn({ label: '$', style: 'font-weight:600;', title: '貨幣格式', run: () => handleCommand('format.numFmt', 'currency') }),
    mkMiniBtn({ label: '%', style: 'font-weight:600;', title: '百分比格式', run: () => handleCommand('format.numFmt', 'percent') }),
    mkMiniBtn({ label: ',', style: 'font-weight:700;', title: '千分位格式', run: () => handleCommand('format.numFmt', 'int') }),
    mkMiniBtn({ icon: 'mergeCells', title: '跨欄置中／合併儲存格', run: () => handleCommand('format.merge') }),
  );

  const row2 = document.createElement('div');
  row2.className = 'qs-mini-row';
  row2.append(
    mkMiniBtn({ label: 'B', style: 'font-weight:700;', title: '粗體 (Ctrl+B)', run: () => handleCommand('format.bold') }),
    mkMiniBtn({ label: 'I', style: 'font-style:italic;font-family:Georgia,serif;', title: '斜體 (Ctrl+I)', run: () => handleCommand('format.italic') }),
    mkMiniBtn({ label: 'U', style: 'text-decoration:underline;', title: '底線 (Ctrl+U)', run: () => handleCommand('format.underline') }),
    mkMiniBtn({ label: '≡', title: '水平置中', run: () => handleCommand('format.align', 'center') }),
    mkMiniBtn({ icon: 'fillBucket', title: '填滿色彩（黃色）', run: () => handleCommand('format.bg', '#fff4b8') }),
    mkMiniBtn({ icon: 'fontColor', title: '字型色彩（紅色）', run: () => handleCommand('format.color', '#c4314b') }),
    mkMiniBtn({ icon: 'pasteFormat', title: '僅貼上格式', run: () => { handleCommand('edit.pasteFormats'); showToast('已僅貼上格式'); } }),
  );
  mini.append(row1, row2);

  // MS Excel 右鍵功能表（含搜尋框、Fluent SVG 圖示槽、貼上選項圖示列、選擇性貼上／排序子選單）
  const menu = document.createElement('div');
  menu.className = 'qs-float-menu qs-excel-menu';
  menu.style.position = 'static';
  menu.setAttribute('role', 'menu');

  const searchWrap = document.createElement('div');
  searchWrap.className = 'qs-ctx-search-wrap';
  const searchInp = document.createElement('input');
  searchInp.type = 'text';
  searchInp.className = 'qs-ctx-search';
  searchInp.placeholder = '搜尋此功能表';
  searchInp.setAttribute('aria-label', '搜尋此功能表');
  searchWrap.appendChild(searchInp);
  menu.appendChild(searchWrap);

  const listWrap = document.createElement('div');
  listWrap.className = 'qs-ctx-list';
  menu.appendChild(listWrap);

  const cellObj = core.getCell(core.activeSheetIndex, r, c);
  const items = [
    { icon: 'cut', label: '剪下(T)', sc: 'Ctrl+X', run: () => handleCommand('edit.cut') },
    { icon: 'copy', label: '複製(C)', sc: 'Ctrl+C', run: () => handleCommand('edit.copy') },
    {
      pasteStrip: true,
      icon: 'paste',
      label: '貼上選項:',
      actions: [
        { icon: 'paste', title: '貼上 (Ctrl+V)', run: () => handleCommand('edit.paste') },
        { icon: 'pasteValues', title: '僅貼上值 (Ctrl+Shift+V)', run: () => { handleCommand('edit.pasteValues'); showToast('已僅貼上值'); } },
        { icon: 'pasteFormulas', title: '僅貼上公式', run: () => { handleCommand('edit.pasteFormulas'); showToast('已僅貼上公式'); } },
        { icon: 'pasteTranspose', title: '貼上轉置資料', run: () => { handleCommand('edit.pasteTranspose'); showToast('已貼上轉置資料'); } },
        { icon: 'pasteFormat', title: '僅貼上格式 (Ctrl+Alt+V)', run: () => { handleCommand('edit.pasteFormats'); showToast('已僅貼上格式'); } },
      ],
    },
    {
      icon: '',
      label: '選擇性貼上(S)...',
      submenu: [
        { icon: 'pasteValues', label: '僅貼上值', sc: 'Ctrl+Shift+V', run: () => { handleCommand('edit.pasteValues'); showToast('已僅貼上值'); } },
        { icon: 'pasteFormat', label: '僅貼上格式', sc: 'Ctrl+Alt+V', run: () => { handleCommand('edit.pasteFormats'); showToast('已僅貼上格式'); } },
        { icon: 'pasteFormulas', label: '僅貼上公式', run: () => { handleCommand('edit.pasteFormulas'); showToast('已僅貼上公式'); } },
        { icon: 'validation', label: '僅貼上資料驗證', run: () => { handleCommand('edit.pasteValidation'); showToast('已僅貼上資料驗證'); } },
        { sep: true },
        { icon: 'pasteTranspose', label: '貼上轉置資料', run: () => { handleCommand('edit.pasteTranspose'); showToast('已貼上轉置資料'); } },
      ],
    },
    { sep: true },
    { icon: 'insertRow', label: '向上插入 1 列(I)', run: () => handleCommand('sheet.insertRow') },
    { icon: 'insertCol', label: '向左插入 1 欄', run: () => handleCommand('sheet.insertCol') },
    { icon: 'delete', label: '刪除列(D)', run: () => handleCommand('sheet.deleteRow') },
    { icon: 'delete', label: '刪除欄', run: () => handleCommand('sheet.deleteCol') },
    { icon: 'clear', label: '清除內容(N)', sc: 'Delete', run: () => handleCommand('edit.clear') },
    { sep: true },
    {
      icon: 'sortAsc',
      label: '排序(O)',
      submenu: [
        { icon: 'sortAsc', label: '從最小到最大排序 (A→Z)', run: () => handleCommand('data.sortAsc') },
        { icon: 'sortAsc', label: '從最大到最小排序 (Z→A)', run: () => handleCommand('data.sortDesc') },
      ],
    },
    { icon: 'note', label: cellObj?.note ? '編輯註解／備註(M)...' : '插入註解／備註(M)...', run: () => void openNoteDialog(r, c) },
    { icon: 'validation', label: '從下拉式清單挑選／資料驗證(K)...', run: () => void openValidationDialog() },
    { icon: 'sum', label: '向下自動加總', run: () => handleCommand('formula.autosum') },
    { sep: true },
    { icon: 'search', label: '尋找與取代', sc: 'Ctrl+F', run: () => handleCommand('data.find') },
  ];

  let activeSubmenu = null;
  const closeSubmenu = () => {
    if (activeSubmenu) { activeSubmenu.remove(); activeSubmenu = null; }
  };

  const renderMenuList = (kw = '') => {
    closeSubmenu();
    listWrap.textContent = '';
    const q = kw.trim().toLowerCase();
    for (const it of items) {
      if (it.sep) {
        if (!q) {
          const sep = document.createElement('div');
          sep.className = 'qs-float-sep';
          listWrap.appendChild(sep);
        }
        continue;
      }
      if (it.pasteStrip) {
        if (q && !it.label.toLowerCase().includes(q) && !'貼上'.includes(q)) continue;
        const hdr = document.createElement('div');
        hdr.className = 'qs-paste-hdr';
        const ico = document.createElement('span');
        ico.className = 'qs-menu-ico';
        if (typeof iconsMod.createOfficeIcon === 'function') ico.appendChild(iconsMod.createOfficeIcon(it.icon, 16));
        const txt = document.createElement('span');
        txt.textContent = it.label;
        hdr.append(ico, txt);
        listWrap.appendChild(hdr);

        const strip = document.createElement('div');
        strip.className = 'qs-paste-strip';
        for (const act of it.actions) {
          const pb = document.createElement('button');
          pb.type = 'button';
          pb.className = 'qs-paste-ico-btn';
          pb.title = act.title;
          pb.setAttribute('aria-label', act.title);
          if (typeof iconsMod.createOfficeIcon === 'function') pb.appendChild(iconsMod.createOfficeIcon(act.icon, 18));
          pb.addEventListener('click', () => { closeFloatingMenus(); act.run(); });
          strip.appendChild(pb);
        }
        listWrap.appendChild(strip);
        continue;
      }
      if (q && !it.label.toLowerCase().includes(q)) continue;

      const b = document.createElement('button');
      b.type = 'button';
      b.className = it.submenu ? 'qs-float-item qs-float-has-sub' : 'qs-float-item';
      b.setAttribute('role', 'menuitem');

      const leftGroup = document.createElement('span');
      leftGroup.className = 'qs-menu-left';
      const ico = document.createElement('span');
      ico.className = 'qs-menu-ico';
      if (it.icon && typeof iconsMod.createOfficeIcon === 'function') {
        ico.appendChild(iconsMod.createOfficeIcon(it.icon, 16));
      }
      const labelEl = document.createElement('span');
      labelEl.textContent = it.label;
      leftGroup.append(ico, labelEl);
      b.appendChild(leftGroup);

      if (it.submenu) {
        b.setAttribute('aria-haspopup', 'menu');
        const arrowEl = document.createElement('span');
        arrowEl.className = 'qs-float-sub-arrow';
        arrowEl.textContent = '▸';
        b.appendChild(arrowEl);
        const openSub = () => {
          closeSubmenu();
          const sub = document.createElement('div');
          sub.className = 'qs-float-menu qs-float-submenu';
          sub.setAttribute('role', 'menu');
          for (const si of it.submenu) {
            if (si.sep) {
              const ssep = document.createElement('div');
              ssep.className = 'qs-float-sep';
              sub.appendChild(ssep);
              continue;
            }
            const sb = document.createElement('button');
            sb.type = 'button';
            sb.className = 'qs-float-item';
            sb.setAttribute('role', 'menuitem');
            const slg = document.createElement('span');
            slg.className = 'qs-menu-left';
            const sico = document.createElement('span');
            sico.className = 'qs-menu-ico';
            if (si.icon && typeof iconsMod.createOfficeIcon === 'function') {
              sico.appendChild(iconsMod.createOfficeIcon(si.icon, 16));
            }
            const sl = document.createElement('span');
            sl.textContent = si.label;
            slg.append(sico, sl);
            sb.appendChild(slg);
            if (si.sc) {
              const ssc = document.createElement('span');
              ssc.style.cssText = 'font-size:11px;color:#797775;';
              ssc.textContent = si.sc;
              sb.appendChild(ssc);
            }
            sb.addEventListener('click', () => { closeFloatingMenus(); si.run(); });
            sub.appendChild(sb);
          }
          document.body.appendChild(sub);
          const br = b.getBoundingClientRect();
          const sr = sub.getBoundingClientRect();
          const left = (br.right + sr.width + 8 <= window.innerWidth)
            ? br.right - 2
            : Math.max(8, br.left - sr.width + 2);
          const top = Math.min(br.top, Math.max(8, window.innerHeight - sr.height - 10));
          sub.style.left = `${left}px`;
          sub.style.top = `${top}px`;
          activeSubmenu = sub;
        };
        b.addEventListener('mouseenter', openSub);
        b.addEventListener('click', (ev) => { ev.stopPropagation(); openSub(); });
      } else {
        if (it.sc) {
          const scEl = document.createElement('span');
          scEl.style.cssText = 'font-size:11px;color:#797775;';
          scEl.textContent = it.sc;
          b.appendChild(scEl);
        }
        b.addEventListener('mouseenter', closeSubmenu);
        b.addEventListener('click', () => { closeFloatingMenus(); it.run(); });
      }
      listWrap.appendChild(b);
    }
  };

  renderMenuList('');
  searchInp.addEventListener('input', () => renderMenuList(searchInp.value));

  wrap.append(mini, menu);
  document.body.appendChild(wrap);
  const wr = wrap.getBoundingClientRect();
  wrap.style.left = `${Math.min(e.clientX, Math.max(8, window.innerWidth - wr.width - 10))}px`;
  wrap.style.top = `${Math.min(e.clientY, Math.max(8, window.innerHeight - wr.height - 10))}px`;

  // M1：立即註冊＋統一 abort（原本 setTimeout 延遲註冊、off/esc 各自只移除自己
  // → 點選單項走 closeFloatingMenus() 時，兩條 document 監聽永久洩漏）。
  const ac = _makeFloatScope();
  const off = (ev) => { if (!wrap.contains(ev.target) && !(activeSubmenu && activeSubmenu.contains(ev.target))) closeFloatingMenus(); };
  const esc = (ev) => { if (ev.key === 'Escape') closeFloatingMenus(); };
  document.addEventListener('pointerdown', off, { capture: true, signal: ac.signal });
  document.addEventListener('keydown', esc, { capture: true, signal: ac.signal });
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


function initMobileSheetsChrome() {
  const app = document.getElementById('qsheet-app');
  if (!app || document.getElementById('qs-mobile-bar')) return;
  // v10 探針 BUGGY 對照閘：V10_BUGGY=1 時整段拇指列／抽屜掛載短路（鑑別力證據）。
  if (typeof process !== 'undefined' && process.env && process.env.V10_BUGGY === '1') return;

  const chevronSvg = (up) => {
    if (typeof quireComponents.createQuireIconSvg === 'function') {
      const icon = quireComponents.createQuireIconSvg(up ? 'quire-ico-chevron-up' : 'quire-ico-chevron-down', { width: 12, height: 12 });
      if (icon) return icon;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', up ? 'M5.5 15 12 8.5 18.5 15' : 'M5.5 9 12 15.5 18.5 9');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  };
  const buildSheetSharedIcon = (iconId, size) => {
    if (typeof quireComponents.createQuireIconSvg === 'function') {
      const icon = quireComponents.createQuireIconSvg(iconId, { width: size, height: size });
      if (icon) return icon;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    if (iconId === 'quire-ico-more') {
      for (const cx of [5.5, 12, 18.5]) {
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('cx', String(cx));
        c.setAttribute('cy', '12');
        c.setAttribute('r', '1.9');
        c.setAttribute('fill', 'currentColor');
        svg.appendChild(c);
      }
    } else {
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M3.5 18.5 8 6h1.6l4.5 12.5M5.2 14.2h7.2');
      p1.setAttribute('stroke', 'currentColor');
      p1.setAttribute('stroke-width', '1.8');
      p1.setAttribute('stroke-linecap', 'round');
      p1.setAttribute('stroke-linejoin', 'round');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p2.setAttribute('d', 'M14.8 17.5 19.8 12.5l1.7 1.7-5 5-2.3.6.6-2.3Z');
      p2.setAttribute('stroke', 'currentColor');
      p2.setAttribute('stroke-width', '1.6');
      p2.setAttribute('stroke-linejoin', 'round');
      svg.append(p1, p2);
    }
    return svg;
  };
  const updateDrawerBtn = (open) => {
    bottomDrawerBtn.textContent = '';
    bottomDrawerBtn.appendChild(chevronSvg(!open));
    const txt = document.createElement('span');
    txt.textContent = open ? '收合' : '功能區';
    bottomDrawerBtn.appendChild(txt);
    bottomDrawerBtn.setAttribute('aria-label', open ? '收合完整試算表功能區' : '展開完整試算表功能區');
  };

  const toggleDrawer = (force) => {
    const next = typeof force === 'boolean' ? force : !app.classList.contains('is-mobile-drawer-open');
    app.classList.toggle('is-mobile-drawer-open', next);
    topDrawerBtn.classList.toggle('is-active', next);
    bottomDrawerBtn.classList.toggle('is-active', next);
    updateDrawerBtn(next);
  };

  const titlebar = app.querySelector('.qs-titlebar');
  const topDrawerBtn = document.createElement('button');
  topDrawerBtn.type = 'button';
  topDrawerBtn.id = 'qs-mobile-drawer-top';
  topDrawerBtn.className = 'qs-mobile-top-btn';
  topDrawerBtn.setAttribute('aria-label', '展開或收合試算表功能區');
  topDrawerBtn.title = '展開或收合試算表功能區';
  topDrawerBtn.appendChild(buildSheetSharedIcon('quire-ico-format-edit', 17));
  topDrawerBtn.addEventListener('click', () => toggleDrawer());

  const topMoreBtn = document.createElement('button');
  topMoreBtn.type = 'button';
  topMoreBtn.className = 'qs-mobile-top-btn';
  topMoreBtn.setAttribute('aria-label', '檔案選單');
  topMoreBtn.title = '檔案選單';
  topMoreBtn.appendChild(buildSheetSharedIcon('quire-ico-more', 16));
  topMoreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeFloatingMenus();
    const menu = document.createElement('div');
    menu.className = 'qs-float-menu';
    for (const it of [
      { label: '開啟試算表檔案', run: () => handleCommand('file.open') },
      { label: '另存新檔 (.xlsx/.ods/.csv…)', run: () => handleCommand('file.saveAs') },
      { label: '匯出 .csv', run: () => handleCommand('file.saveCsv') },
      { label: '尋找與取代', run: () => handleCommand('find.open') },
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qs-float-item';
      b.textContent = it.label;
      b.addEventListener('click', () => { closeFloatingMenus(); it.run(); });
      menu.appendChild(b);
    }
    document.body.appendChild(menu);
    const r = topMoreBtn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, r.right - 200)}px`;
    menu.style.top = `${r.bottom + 4}px`;
    setTimeout(() => {
      const off = (ev) => { if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('pointerdown', off, true); } };
      document.addEventListener('pointerdown', off, true);
    }, 0);
  });

  if (titlebar) titlebar.append(topDrawerBtn, topMoreBtn);

  const bar = document.createElement('div');
  bar.id = 'qs-mobile-bar';
  bar.className = 'qs-mobile-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '行動版試算表快速工具列');

  for (const q of [
    { label: 'B', style: 'font-weight:800;', aria: '粗體', run: () => handleCommand('format.bold') },
    { label: 'I', style: 'font-style:italic;', aria: '斜體', run: () => handleCommand('format.italic') },
    { label: '置中', aria: '水平置中', run: () => handleCommand('format.align', 'center') },
    { label: '黃底', style: 'background:#fff4b8;', aria: '套用黃色填滿', run: () => handleCommand('format.bg', '#fff4b8') },
    { label: 'Σ', style: 'color:#107c41;font-weight:700;', aria: '自動加總', run: () => handleCommand('formula.autosum') },
    { label: 'fx', style: 'font-family:Georgia,serif;font-style:italic;color:#107c41;', aria: '插入函式', run: () => handleCommand('formula.insertPicker') },
    { label: '+列', aria: '插入列', run: () => handleCommand('sheet.insertRow') },
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qs-mbar-btn';
    b.textContent = q.label;
    b.setAttribute('aria-label', q.aria);
    if (q.style) b.style.cssText = q.style;
    b.addEventListener('click', () => q.run());
    bar.appendChild(b);
  }

  const spacer = document.createElement('div');
  spacer.className = 'qs-mbar-spacer';
  bar.appendChild(spacer);

  const bottomDrawerBtn = document.createElement('button');
  bottomDrawerBtn.type = 'button';
  bottomDrawerBtn.id = 'qs-mobile-drawer-btn';
  bottomDrawerBtn.className = 'qs-mbar-btn qs-mbar-drawer';
  bottomDrawerBtn.setAttribute('aria-label', '展開或收合完整試算表功能區');
  bottomDrawerBtn.addEventListener('click', () => toggleDrawer());
  updateDrawerBtn(false);
  bar.appendChild(bottomDrawerBtn);

  const status = app.querySelector('.qs-status');
  if (status) app.insertBefore(bar, status);
  else app.appendChild(bar);
}

async function applySheetsTemplate(tpl) {
  if (!tpl || !tpl.payload || !Array.isArray(tpl.payload.sheets)) return;
  const p = tpl.payload;
  const accent = p.themeColor || (tpl.preview && tpl.preview.accent) || '#107c41';
  const hdrBg = p.headerBg || (tpl.preview && tpl.preview.secondary) || '#e6f4ea';

  const builtSheets = p.sheets.map((sDef, idx) => {
    const s = createEmptySheet(sDef.name || `工作表${idx + 1}`);
    const rows = Array.isArray(sDef.rows) ? sDef.rows : [];
    let maxCols = 0;
    rows.forEach((row, rIdx) => {
      if (!Array.isArray(row)) return;
      if (row.length > maxCols) maxCols = row.length;
      const r = rIdx + 1;
      const isHeader = rIdx === 0;
      const isTotal = rIdx === rows.length - 1 && rows.length > 2 && /總計|合計|彙總/.test(String(row[0] || ''));
      row.forEach((val, cIdx) => {
        if (val === '' || val === null || val === undefined) return;
        const c = cIdx + 1;
        const isNum = typeof val === 'number' || (typeof val === 'string' && val.startsWith('='));
        const style = isHeader
          ? { bold: true, bg: hdrBg, color: accent, align: 'center' }
          : isTotal
            ? { bold: true, bg: hdrBg, align: isNum ? 'right' : 'left' }
            : (isNum ? { align: 'right' } : {});
        s.cells.set(`${r},${c}`, { raw: String(val), style });
      });
    });
    for (let c = 1; c <= maxCols; c++) {
      s.colWidths.set(c, c <= 2 ? 140 : 108);
    }
    s.rowHeights.set(1, 30);
    return s;
  });

  const fileName = p.fileName || `${tpl.name}.xlsx`;
  core.loadWorkbook({ fileName, sheets: builtSheets });
  const fnInput = document.getElementById('qs-filename');
  if (fnInput) fnInput.value = fileName;
  try {
    if (typeof xlsxMod !== 'undefined' && typeof xlsxMod.exportXlsxBytes === 'function' && typeof recordOpen === 'function') {
      const bytes = xlsxMod.exportXlsxBytes(core);
      await recordOpen(fileName, bytes);
    }
  } catch {
    // ignore storage errors
  }
  showToast(`已載入試算表模板「${tpl.name}」`);
}

// t_00bdaf2b 開機載入面減重：設計頁圖庫（含 template-registry）延後到使用者真的
// 切到「設計」頁籤才載入；嵌入協定橋只在 ?embed=1 時載入。承載縮減與錯誤路徑
// 的完整理由見 js/deferred-loader.js 頂部註解。
deferred.defineDeferredModule('template-registry', () => import('./template-registry.js'));
deferred.defineDeferredModule('design-tools', () => import('./components/quire-template-gallery.js'));
deferred.defineDeferredModule('embed-bridge', () => import('./components/quire-embed-bridge.js'));

let sheetsDesignToolsPromise = null;
function ensureSheetsDesignTools() {
  if (sheetsDesignToolsPromise) return sheetsDesignToolsPromise;
  sheetsDesignToolsPromise = (async () => {
    const galleryMod = await deferred.loadDeferredModule('design-tools');
    galleryMod.registerQuireTemplateGallery?.();
    const host = document.getElementById('qs-design-template-gallery');
    if (host && !host.__qsTplBound) {
      host.__qsTplBound = true;
      host.addEventListener('quire-template-select', (ev) => {
        if (ev.detail && ev.detail.template) void applySheetsTemplate(ev.detail.template);
      });
    }
    return galleryMod;
  })();
  sheetsDesignToolsPromise.catch(() => { sheetsDesignToolsPromise = null; });
  return sheetsDesignToolsPromise;
}

function ensureSheetsDesignToolsWithToast() {
  return ensureSheetsDesignTools().catch((err) => {
    showToast(`模板圖庫載入失敗：${err && err.message ? err.message : String(err)}`);
    console.error('[QSheetUI] 模板圖庫延遲載入失敗:', err);
  });
}

void quireComponents;
// 嵌入態標記必須同步生效（CSS 靠它收起側欄，晚一步就閃一下側欄），留在開機路徑。
const SHEETS_IS_EMBEDDED = quireComponents.markEmbeddedDocument();

async function checkPendingSheetsTemplate() {
  const params = new URLSearchParams(window.location.search);
  const tplId = params.get('tpl');
  if (!tplId) return;
  // 模板需要 template-registry（延遲模組）。失敗時把原因說出來，不靜默停在空白試算表。
  const registry = await deferred.loadDeferredModule('template-registry');
  const tpl = await registry.resolveTemplateById(tplId, recentStore);
  if (tpl && tpl.app === 'sheets') {
    await applySheetsTemplate(tpl);
  }
}

const SHEETS_CHANGE_REASONS = new Set(['edit', 'style', 'merge', 'paste', 'structure', 'sort', 'sheet', 'undo', 'redo', 'layout']);

/**
 * 嵌入協定橋：僅 ?embed=1 時載入並初始化。協定語義零改動（橋的實作一字未動），
 * 變的只有「非嵌入態不再於開機載入它」。載入失敗時派發安全事件＋擲出原因：
 * 宿主端有自己的逾時拒收，本殼不得讓嵌入態靜默半死。
 */
function initSheetsEmbedBridge() {
  if (!SHEETS_IS_EMBEDDED) return Promise.resolve(null);
  return deferred.loadDeferredModule('embed-bridge').then((bridgeMod) => {
    const sheetsBridge = bridgeMod.initEmbedGuestBridge?.('sheets', {
      loadFile: async (bytes, fileName) => {
        await openFileBytes(bytes, fileName || 'workbook.xlsx');
      },
      loadTemplate: async (templateId) => {
        const registry = await deferred.loadDeferredModule('template-registry');
        const tpl = await registry.resolveTemplateById?.(templateId, recentStore);
        if (!tpl || tpl.app !== 'sheets') throw new Error(`找不到 Sheets 模板：${templateId}`);
        await applySheetsTemplate(tpl);
        return { templateId: tpl.id, fileName: tpl.payload?.fileName || `${tpl.name}.xlsx`, sheetCount: core.sheets.length };
      },
      exportFile: async () => {
        const bytes = xlsxMod.exportXlsxBytes(core);
        const fileName = document.getElementById('qs-filename')?.value || core.state.fileName || 'workbook.xlsx';
        return {
          bytes,
          fileName,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        };
      },
      getState: () => ({
        app: 'sheets',
        fileName: document.getElementById('qs-filename')?.value || core.state.fileName || '未命名試算表.xlsx',
        sheetCount: Array.isArray(core.sheets) ? core.sheets.length : 0,
        dirty: !!core.state.dirty,
      }),
    });
    core.subscribe((reason) => {
      if (SHEETS_CHANGE_REASONS.has(reason)) {
        sheetsBridge?.emit?.('changed', {
          fileName: document.getElementById('qs-filename')?.value || core.state.fileName || '',
          sheetCount: Array.isArray(core.sheets) ? core.sheets.length : 0,
          dirty: Boolean(core.state.dirty),
        });
      }
    });
    return sheetsBridge;
  }).catch((err) => {
    console.error('[QSheetUI] 嵌入協定橋載入失敗，宿主協定將無法回應:', err);
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('quire-embed-security-error', {
        detail: { code: 'BRIDGE_MODULE_LOAD_FAILED', message: err && err.message ? err.message : String(err), app: 'sheets' },
      }));
    }
    throw err;
  });
}

initMobileSheetsChrome();
bootstrap().then(() => {
  checkPendingSheetsTemplate().catch((err) => {
    console.warn('[QSheetUI] 模板載入失敗:', err);
    showToast(`模板「${new URLSearchParams(window.location.search).get('tpl')}」載入失敗：${err && err.message ? err.message : String(err)}`);
  });
  void initSheetsEmbedBridge();
});
