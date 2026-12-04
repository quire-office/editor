/**
 * Quire Docs MS Word 風格「版面設定」4 分頁對話框（邊界 / 紙張 / 版面配置 / 文件格線）
 *
 * 觸發方式：
 * - 在工作區左右灰色非輸入區、水平／垂直尺標，或頁面左右非輸入邊界空白處連點兩下（dblclick）
 * - 透過 ui.openPageSetupDialog() 呼叫
 *
 * 紅線遵守：
 * - 同站模組一律命名空間匯入（cache-skew 紅線）
 * - 純 DOM 節點建構（零 innerHTML、零原生 alert/confirm/prompt）
 * - 按「確定」透過真 Rust 引擎 SetSectionProperties / ConfigureHeaderFooterSlot 落檔並重繪
 */

import * as iconsMod from './office-icons.js';

const PT_PER_CM = 72 / 2.54; // 28.3464567

const PAPER_PRESETS = [
  { id: 'A4', label: 'A4', wCm: 21.0, hCm: 29.7 },
  { id: 'Letter', label: 'Letter (信紙)', wCm: 21.59, hCm: 27.94 },
  { id: 'A3', label: 'A3', wCm: 29.7, hCm: 42.0 },
  { id: 'B5', label: 'B5 (JIS)', wCm: 18.2, hCm: 25.7 },
  { id: 'Custom', label: '自訂大小', wCm: 21.0, hCm: 29.7 },
];

function ptToCm(pt, fallback) {
  const n = Number(pt);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round((n / PT_PER_CM) * 100) / 100;
}

function cmToPt(cm) {
  const n = parseFloat(String(cm ?? '').replace(/[^\d.-]/g, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * PT_PER_CM * 100) / 100;
}

function makeEl(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function makeLabeledNumber(labelText, valueCm, unit = '公分', min = 0, max = 60, step = 0.1) {
  const row = makeEl('label', 'qps-field');
  const lbl = makeEl('span', 'qps-label', labelText);
  const wrap = makeEl('span', 'qps-num-wrap');
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.className = 'qps-input';
  inp.min = String(min);
  inp.max = String(max);
  inp.step = String(step);
  inp.value = String(valueCm);
  const u = makeEl('span', 'qps-unit', unit);
  wrap.append(inp, u);
  row.append(lbl, wrap);
  return { row, inp };
}

function makeLabeledSelect(labelText, options, selectedVal) {
  const row = makeEl('label', 'qps-field');
  const lbl = makeEl('span', 'qps-label', labelText);
  const sel = document.createElement('select');
  sel.className = 'qps-select';
  for (const [val, txt] of options) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = txt;
    if (val === selectedVal) o.selected = true;
    sel.appendChild(o);
  }
  row.append(lbl, sel);
  return { row, sel };
}

function makePreviewBox(state) {
  const sec = makeEl('div', 'qps-section');
  sec.appendChild(makeEl('div', 'qps-sec-title', '預覽'));
  const holder = makeEl('div', 'qps-preview-holder');
  const page = makeEl('div', 'qps-preview-page');
  const lines = makeEl('div', 'qps-preview-lines');
  for (let i = 0; i < 11; i++) {
    const ln = makeEl('div', 'qps-preview-line');
    if (i === 5 || i === 10) ln.style.width = '68%';
    lines.appendChild(ln);
  }
  page.appendChild(lines);
  holder.appendChild(page);
  sec.appendChild(holder);

  const update = () => {
    const isLand = state.orientation === 'Landscape';
    page.style.width = isLand ? '96px' : '72px';
    page.style.height = isLand ? '72px' : '96px';
    const mt = Math.max(4, Math.min(20, Math.round((state.marginTop || 2.54) * 3.2)));
    const mb = Math.max(4, Math.min(20, Math.round((state.marginBottom || 2.54) * 3.2)));
    const ml = Math.max(4, Math.min(20, Math.round((state.marginLeft || 3.17) * 3.2)));
    const mr = Math.max(4, Math.min(20, Math.round((state.marginRight || 3.17) * 3.2)));
    page.style.padding = `${mt}px ${mr}px ${mb}px ${ml}px`;
    lines.style.columnCount = String(Math.max(1, Math.min(4, Number(state.cols) || 1)));
  };
  update();
  return { sec, update };
}

export function openPageSetupDialog(ui) {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById('qword-page-setup-modal');
  if (existing) existing.remove();

  // 從引擎讀取現行紙張與邊界設定
  let paper = null;
  try {
    paper = ui?.adapter?.getPaper ? ui.adapter.getPaper() : null;
  } catch {
    paper = null;
  }
  const initW = ptToCm(paper?.page_w_pt, 21.0);
  const initH = ptToCm(paper?.page_h_pt, 29.7);
  const state = {
    marginTop: ptToCm(paper?.margin_top_pt, 2.54),
    marginBottom: ptToCm(paper?.margin_bottom_pt, 2.54),
    marginLeft: ptToCm(paper?.margin_left_pt, 3.17),
    marginRight: ptToCm(paper?.margin_right_pt, 3.17),
    gutter: 0,
    gutterPos: 'left',
    orientation: initW > initH ? 'Landscape' : 'Portrait',
    multiPage: 'normal',
    paperId: Math.abs(initW - 21.0) < 0.3 && Math.abs(initH - 29.7) < 0.3 ? 'A4'
      : (Math.abs(initW - 21.59) < 0.3 && Math.abs(initH - 27.94) < 0.3 ? 'Letter' : 'Custom'),
    pageW: initW,
    pageH: initH,
    sectionStart: 'NextPage',
    diffOddEven: false,
    diffFirstPage: false,
    headerDist: 1.5,
    footerDist: 1.75,
    vertAlign: 'top',
    textDir: 'horizontal',
    cols: 1,
    gridMode: 'lines',
    charsPerLine: 34,
    linesPerPage: 38,
  };

  const backdrop = makeEl('div', 'qps-backdrop');
  backdrop.id = 'qword-page-setup-modal';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '版面設定');

  const dialog = makeEl('div', 'qps-dialog');

  // Title bar
  const titlebar = makeEl('div', 'qps-titlebar');
  titlebar.appendChild(makeEl('span', 'qps-title', '版面設定'));
  const closeBtn = makeEl('button', 'qps-close', '✕');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '關閉版面設定');
  titlebar.appendChild(closeBtn);
  dialog.appendChild(titlebar);

  // 4 Tabs: 邊界 / 紙張 / 版面配置 / 文件格線
  const tabBar = makeEl('div', 'qps-tabs');
  tabBar.setAttribute('role', 'tablist');
  const tabsMeta = [
    { id: 'margins', label: '邊界' },
    { id: 'paper', label: '紙張' },
    { id: 'layout', label: '版面配置' },
    { id: 'grid', label: '文件格線' },
  ];
  const tabBtns = new Map();
  const tabPanels = new Map();

  const body = makeEl('div', 'qps-body');
  const previews = [];
  const syncAllPreviews = () => previews.forEach((p) => p.update());

  // === Tab 1: 邊界 ===
  const pMargins = makeEl('div', 'qps-panel is-active');
  const secM = makeEl('div', 'qps-section');
  secM.appendChild(makeEl('div', 'qps-sec-title', '邊界'));
  const mGrid = makeEl('div', 'qps-grid-2');
  const fTop = makeLabeledNumber('上(T):', state.marginTop);
  const fBot = makeLabeledNumber('下(B):', state.marginBottom);
  const fLeft = makeLabeledNumber('左(L):', state.marginLeft);
  const fRight = makeLabeledNumber('右(R):', state.marginRight);
  const fGutter = makeLabeledNumber('裝訂邊(G):', state.gutter);
  const fGutterPos = makeLabeledSelect('裝訂邊位置(U):', [['left', '靠左'], ['top', '靠上']], state.gutterPos);
  mGrid.append(fTop.row, fBot.row, fLeft.row, fRight.row, fGutter.row, fGutterPos.row);
  secM.appendChild(mGrid);
  pMargins.appendChild(secM);

  const secOri = makeEl('div', 'qps-section');
  secOri.appendChild(makeEl('div', 'qps-sec-title', '方向'));
  const oriRow = makeEl('div', 'qps-ori-row');
  const mkOriCard = (val, label, iconName) => {
    const b = makeEl('button', 'qps-ori-card' + (state.orientation === val ? ' is-active' : ''));
    b.type = 'button';
    b.dataset.ori = val;
    if (typeof iconsMod.createOfficeIcon === 'function') {
      b.appendChild(iconsMod.createOfficeIcon(iconName, 30));
    }
    b.appendChild(makeEl('span', 'qps-ori-lbl', label));
    return b;
  };
  const btnPortrait = mkOriCard('Portrait', '直向(P)', 'portraitPage');
  const btnLandscape = mkOriCard('Landscape', '橫向(S)', 'landscapePage');
  oriRow.append(btnPortrait, btnLandscape);
  secOri.appendChild(oriRow);
  pMargins.appendChild(secOri);

  const secPages = makeEl('div', 'qps-section');
  secPages.appendChild(makeEl('div', 'qps-sec-title', '頁數'));
  const fMulti = makeLabeledSelect('多頁(M):', [['normal', '標準'], ['mirror', '對稱邊界']], state.multiPage);
  secPages.appendChild(fMulti.row);
  pMargins.appendChild(secPages);

  const prevM = makePreviewBox(state);
  previews.push(prevM);
  pMargins.appendChild(prevM.sec);

  // === Tab 2: 紙張 ===
  const pPaper = makeEl('div', 'qps-panel');
  const secPaper = makeEl('div', 'qps-section');
  secPaper.appendChild(makeEl('div', 'qps-sec-title', '紙張大小(R)'));
  const fPaperSize = makeLabeledSelect('紙張大小(R):', PAPER_PRESETS.map((p) => [p.id, p.label]), state.paperId);
  const fPageW = makeLabeledNumber('寬度(W):', state.pageW, '公分', 5, 60, 0.1);
  const fPageH = makeLabeledNumber('高度(E):', state.pageH, '公分', 5, 60, 0.1);
  secPaper.append(fPaperSize.row, fPageW.row, fPageH.row);
  pPaper.appendChild(secPaper);

  const secSrc = makeEl('div', 'qps-section');
  secSrc.appendChild(makeEl('div', 'qps-sec-title', '紙張來源'));
  const srcGrid = makeEl('div', 'qps-grid-2');
  for (const lbl of ['第一頁(F):', '其餘各頁(O):']) {
    const col = makeEl('div', 'qps-src-col');
    col.appendChild(makeEl('div', 'qps-label', lbl));
    const box = makeEl('div', 'qps-listbox');
    box.appendChild(makeEl('div', 'qps-list-item is-selected', '預設紙匣 (自動選取)'));
    box.appendChild(makeEl('div', 'qps-list-item', '自動選取'));
    col.appendChild(box);
    srcGrid.appendChild(col);
  }
  secSrc.appendChild(srcGrid);
  pPaper.appendChild(secSrc);
  const prevP = makePreviewBox(state);
  previews.push(prevP);
  pPaper.appendChild(prevP.sec);

  // === Tab 3: 版面配置 ===
  const pLayout = makeEl('div', 'qps-panel');
  const secSec = makeEl('div', 'qps-section');
  secSec.appendChild(makeEl('div', 'qps-sec-title', '節'));
  const fSecStart = makeLabeledSelect('章節起始處(R):', [
    ['NextPage', '新增頁面'],
    ['Continuous', '接續本頁'],
    ['EvenPage', '偶數頁'],
    ['OddPage', '奇數頁'],
  ], state.sectionStart);
  secSec.appendChild(fSecStart.row);
  pLayout.appendChild(secSec);

  const secHf = makeEl('div', 'qps-section');
  secHf.appendChild(makeEl('div', 'qps-sec-title', '頁首及頁尾'));
  const mkCheck = (txt, checked) => {
    const l = makeEl('label', 'qps-check');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    l.append(cb, makeEl('span', '', txt));
    return { l, cb };
  };
  const cbOddEven = mkCheck('奇偶頁不同(O)', state.diffOddEven);
  const cbFirstPg = mkCheck('第一頁不同(P)', state.diffFirstPage);
  const fHeaderDist = makeLabeledNumber('頁首距頁緣(H):', state.headerDist);
  const fFooterDist = makeLabeledNumber('頁尾距頁緣(F):', state.footerDist);
  secHf.append(cbOddEven.l, cbFirstPg.l, fHeaderDist.row, fFooterDist.row);
  pLayout.appendChild(secHf);

  const secVert = makeEl('div', 'qps-section');
  secVert.appendChild(makeEl('div', 'qps-sec-title', '頁面'));
  const fVertAlign = makeLabeledSelect('垂直對齊方式(V):', [
    ['top', '靠上'],
    ['center', '置中'],
    ['both', '左右對齊'],
    ['bottom', '靠下'],
  ], state.vertAlign);
  secVert.appendChild(fVertAlign.row);
  pLayout.appendChild(secVert);

  const prevL = makePreviewBox(state);
  previews.push(prevL);
  pLayout.appendChild(prevL.sec);

  // === Tab 4: 文件格線 ===
  const pGrid = makeEl('div', 'qps-panel');
  const secDir = makeEl('div', 'qps-section');
  secDir.appendChild(makeEl('div', 'qps-sec-title', '直書/橫書'));
  const fCols = makeLabeledNumber('欄(C):', state.cols, '欄', 1, 4, 1);
  secDir.appendChild(fCols.row);
  pGrid.appendChild(secDir);

  const secGridMode = makeEl('div', 'qps-section');
  secGridMode.appendChild(makeEl('div', 'qps-sec-title', '格線'));
  const gmGrid = makeEl('div', 'qps-grid-2');
  for (const [val, txt] of [
    ['none', '沒有格線(N)'],
    ['linesAndChars', '指定行與字元的格線(H)'],
    ['lines', '指定每頁的行數(O)'],
    ['snap', '文字貼齊字元格線(X)'],
  ]) {
    const l = makeEl('label', 'qps-check');
    const rb = document.createElement('input');
    rb.type = 'radio';
    rb.name = 'qps-grid-mode';
    rb.value = val;
    rb.checked = state.gridMode === val;
    rb.addEventListener('change', () => { state.gridMode = val; });
    l.append(rb, makeEl('span', '', txt));
    gmGrid.appendChild(l);
  }
  secGridMode.appendChild(gmGrid);
  pGrid.appendChild(secGridMode);

  const secCounts = makeEl('div', 'qps-section');
  secCounts.appendChild(makeEl('div', 'qps-sec-title', '字元數與行數'));
  const cntGrid = makeEl('div', 'qps-grid-2');
  const fChars = makeLabeledNumber('每行字數(E):', state.charsPerLine, '字', 10, 80, 1);
  const fLines = makeLabeledNumber('每頁行數(R):', state.linesPerPage, '行', 10, 80, 1);
  cntGrid.append(fChars.row, fLines.row);
  secCounts.appendChild(cntGrid);
  pGrid.appendChild(secCounts);

  const prevG = makePreviewBox(state);
  previews.push(prevG);
  pGrid.appendChild(prevG.sec);

  tabPanels.set('margins', pMargins);
  tabPanels.set('paper', pPaper);
  tabPanels.set('layout', pLayout);
  tabPanels.set('grid', pGrid);

  for (const t of tabsMeta) {
    const b = makeEl('button', 'qps-tab' + (t.id === 'margins' ? ' is-active' : ''), t.label);
    b.type = 'button';
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(t.id === 'margins'));
    b.dataset.tab = t.id;
    b.addEventListener('click', () => {
      for (const [k, btn] of tabBtns.entries()) {
        const on = k === t.id;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', String(on));
        tabPanels.get(k)?.classList.toggle('is-active', on);
      }
    });
    tabBtns.set(t.id, b);
    tabBar.appendChild(b);
  }

  body.append(pMargins, pPaper, pLayout, pGrid);
  dialog.append(tabBar, body);

  // Sync handlers
  const bindNum = (inp, key) => {
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      if (Number.isFinite(v)) { state[key] = v; syncAllPreviews(); }
    });
  };
  bindNum(fTop.inp, 'marginTop');
  bindNum(fBot.inp, 'marginBottom');
  bindNum(fLeft.inp, 'marginLeft');
  bindNum(fRight.inp, 'marginRight');
  bindNum(fPageW.inp, 'pageW');
  bindNum(fPageH.inp, 'pageH');
  bindNum(fHeaderDist.inp, 'headerDist');
  bindNum(fFooterDist.inp, 'footerDist');
  bindNum(fCols.inp, 'cols');

  const setOrientation = (ori) => {
    if (state.orientation === ori) return;
    state.orientation = ori;
    const oldW = state.pageW;
    const oldH = state.pageH;
    state.pageW = oldH;
    state.pageH = oldW;
    fPageW.inp.value = String(state.pageW);
    fPageH.inp.value = String(state.pageH);
    btnPortrait.classList.toggle('is-active', ori === 'Portrait');
    btnLandscape.classList.toggle('is-active', ori === 'Landscape');
    syncAllPreviews();
  };
  btnPortrait.addEventListener('click', () => setOrientation('Portrait'));
  btnLandscape.addEventListener('click', () => setOrientation('Landscape'));

  fPaperSize.sel.addEventListener('change', () => {
    state.paperId = fPaperSize.sel.value;
    const p = PAPER_PRESETS.find((x) => x.id === state.paperId);
    if (p && p.id !== 'Custom') {
      const isLand = state.orientation === 'Landscape';
      state.pageW = isLand ? p.hCm : p.wCm;
      state.pageH = isLand ? p.wCm : p.hCm;
      fPageW.inp.value = String(state.pageW);
      fPageH.inp.value = String(state.pageH);
      syncAllPreviews();
    }
  });
  fSecStart.sel.addEventListener('change', () => { state.sectionStart = fSecStart.sel.value; });

  // Footer
  const footer = makeEl('div', 'qps-footer');
  const resetBtn = makeEl('button', 'qps-btn', '設定成預設值(D)');
  resetBtn.type = 'button';
  resetBtn.addEventListener('click', () => {
    state.marginTop = 2.54; state.marginBottom = 2.54;
    state.marginLeft = 3.17; state.marginRight = 3.17;
    state.orientation = 'Portrait'; state.pageW = 21.0; state.pageH = 29.7;
    state.cols = 1;
    fTop.inp.value = '2.54'; fBot.inp.value = '2.54';
    fLeft.inp.value = '3.17'; fRight.inp.value = '3.17';
    fPageW.inp.value = '21'; fPageH.inp.value = '29.7';
    fCols.inp.value = '1';
    btnPortrait.classList.add('is-active');
    btnLandscape.classList.remove('is-active');
    syncAllPreviews();
  });

  const rightBtns = makeEl('div', 'qps-footer-right');
  const okBtn = makeEl('button', 'qps-btn is-primary', '確定');
  okBtn.type = 'button';
  const cancelBtn = makeEl('button', 'qps-btn', '取消');
  cancelBtn.type = 'button';
  rightBtns.append(okBtn, cancelBtn);
  footer.append(resetBtn, rightBtns);
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);
  document.body.appendChild(backdrop);

  const close = () => {
    window.removeEventListener('keydown', onEsc, true);
    backdrop.remove();
  };
  const onEsc = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
  };
  window.addEventListener('keydown', onEsc, true);
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) close(); });

  okBtn.addEventListener('click', async () => {
    const patch = {
      margin_top_pt: cmToPt(state.marginTop),
      margin_bottom_pt: cmToPt(state.marginBottom),
      margin_left_pt: cmToPt(state.marginLeft),
      margin_right_pt: cmToPt(state.marginRight),
      margin_header_pt: cmToPt(state.headerDist),
      margin_footer_pt: cmToPt(state.footerDist),
      page_width_pt: cmToPt(state.pageW),
      page_height_pt: cmToPt(state.pageH),
      orientation: state.orientation,
      section_type: state.sectionStart,
      cols: { num: Math.max(1, Math.min(4, Math.round(Number(state.cols) || 1))), space_pt: 24 },
    };
    try {
      if (ui?.adapter?.setSectionProperties) {
        const res = ui.adapter.setSectionProperties(patch, 0);
        if (cbFirstPg.cb.checked || cbOddEven.cb.checked) {
          ui.adapter.configureHeaderFooter?.({
            titlePg: cbFirstPg.cb.checked,
            evenAndOddHeaders: cbOddEven.cb.checked,
          }, 0);
        }
        close();
        if (res && res.ok !== false) {
          await ui._afterDocMutation?.(`已套用版面設定（${state.orientation === 'Landscape' ? '橫向' : '直向'} ${state.pageW}×${state.pageH} 公分）`);
          ui.syncRulerGeometry?.();
        } else {
          ui.showFormatHint?.(`版面設定未套用：${res?.error || '引擎拒絕'}`);
        }
      } else {
        close();
      }
    } catch (err) {
      close();
      ui.showFormatHint?.(`版面設定套用失敗：${err?.message || err}`);
    }
  });
}

export function initWordPageSetup(ui) {
  if (!ui || typeof document === 'undefined' || ui._pageSetupBound) return;
  ui._pageSetupBound = true;
  ui.openPageSetupDialog = () => openPageSetupDialog(ui);

  // 1. 連點工作區左右灰色非輸入區 / 尺標 → 開啟版面設定
  const desk = document.querySelector('.qword-workspace') || document.querySelector('.qword-desk');
  desk?.addEventListener('dblclick', (e) => {
    const target = e.target;
    if (!target) return;
    if (target.closest('.qword-img-overlay, .qword-img-layout-pop, .qword-img-ctx, .qps-backdrop')) return;
    // 點在左右灰色底板（不在 .qword-real-page 內）
    if (!target.closest('.qword-real-page')) {
      e.preventDefault();
      openPageSetupDialog(ui);
      return;
    }
    // 點在頁面紙張的左右非輸入邊界空白帶
    const canvas = target.closest('canvas.qword-page-canvas');
    if (canvas && ui.adapter?.getPaper) {
      const paper = ui.adapter.getPaper();
      if (paper && paper.page_w_pt > 0) {
        const rect = canvas.getBoundingClientRect();
        const cssW = canvas.offsetWidth || rect.width || 794;
        const xPt = (e.clientX - rect.left) * (paper.page_w_pt / cssW);
        const ml = Number(paper.margin_left_pt) || 72;
        const mr = Number(paper.margin_right_pt) || 72;
        if (xPt < ml - 4 || xPt > paper.page_w_pt - mr + 4) {
          e.preventDefault();
          openPageSetupDialog(ui);
        }
      }
    }
  });

  // 2. 連點上方水平尺標或左側垂直尺標 → 開啟版面設定
  document.querySelectorAll('.qword-ruler-container, .qword-h-ruler, .qword-v-ruler').forEach((el) => {
    el.addEventListener('dblclick', (e) => {
      e.preventDefault();
      openPageSetupDialog(ui);
    });
  });
}
