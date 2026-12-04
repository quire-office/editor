/**
 * Quire Docs 圖片互動工具（MS Word 2024 視覺對齊版）
 *
 * - 剪貼簿 Ctrl+V 直接貼上圖片（PNG/JPEG/GIF/WebP）
 * - 點選圖片顯示 8 顆圓形控點＋頂部旋轉控點桿＋右上角「版面配置選項」按鈕
 * - 「版面配置選項」浮動面板（與文字排列 + 6 款經典藍線灰拱門文繞圖 SVG + 隨段落文字移動／固定於頁面位置）
 * - 圖片右鍵選單（含即時搜尋列「搜尋此功能表」、Fluent SVG 圖示、自動換行子選單、大小及位置、刪除）
 * - 所有 pt <-> CSS px 換算一律走 canvas.offsetWidth（U5-n 單一尺紀律）
 */

import * as iconsMod from './office-icons.js';
// ui-dialog.js 改由 openSizeDialog() 按需 import（word.html 開機模組圖禁掛，
// v12_boot_rss_probe BOOT_SYNC_BANNED_BY_PAGE 登記在案）。

const MAX_PASTE_WIDTH_PT = 360;
const MIN_IMG_PT = 24;
const MAX_IMG_PT = 500;

async function fileToNormalizedImage(file) {
  const rawType = String(file.type || '').toLowerCase();
  const rawBuf = await file.arrayBuffer();
  const rawBytes = new Uint8Array(rawBuf);

  const dims = await new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 320;
      const h = img.naturalHeight || 200;
      URL.revokeObjectURL(url);
      resolve({ w, h, img });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ w: 320, h: 200, img: null });
    };
    img.src = url;
  });

  if (rawType === 'image/png' || rawType === 'image/jpeg' || rawType === 'image/jpg') {
    return {
      bytes: rawBytes,
      mime: rawType === 'image/jpg' ? 'image/jpeg' : rawType,
      naturalW: dims.w,
      naturalH: dims.h,
    };
  }

  if (typeof document !== 'undefined' && dims.img) {
    const c = document.createElement('canvas');
    c.width = dims.w;
    c.height = dims.h;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.drawImage(dims.img, 0, 0);
      const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
      if (blob) {
        return {
          bytes: new Uint8Array(await blob.arrayBuffer()),
          mime: 'image/png',
          naturalW: dims.w,
          naturalH: dims.h,
        };
      }
    }
  }
  return { bytes: rawBytes, mime: 'image/png', naturalW: dims.w, naturalH: dims.h };
}

function getPageDisplayItems(adapter, pageIdx) {
  if (!adapter || !adapter.engine) return [];
  try {
    if (typeof adapter.getPageDisplayList === 'function') {
      const dl = adapter.getPageDisplayList(pageIdx);
      return Array.isArray(dl?.items) ? dl.items : (Array.isArray(dl) ? dl : []);
    }
    if (typeof adapter.engine.page_display_list_json === 'function') {
      const raw = adapter.engine.page_display_list_json(pageIdx);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    }
  } catch {
    return [];
  }
  return [];
}

function getPageWidthPt(adapter) {
  try {
    if (typeof adapter?.engine?.paper_json === 'function') {
      const p = JSON.parse(adapter.engine.paper_json());
      if (p && Number(p.page_w_pt) > 0) return Number(p.page_w_pt);
    }
  } catch {
    // fallback A4 width
  }
  return 595.28;
}

export function initWordImageTools(ui) {
  if (!ui || typeof window === 'undefined' || typeof document === 'undefined') return;
  if (ui._imageToolsBound) return;
  ui._imageToolsBound = true;

  let activeOverlay = null;
  let activePopover = null;
  let activeCtxMenu = null;

  const closeImagePopovers = () => {
    if (activePopover) { activePopover.remove(); activePopover = null; }
    if (activeCtxMenu) { activeCtxMenu.remove(); activeCtxMenu = null; }
  };

  const clearOverlay = () => {
    closeImagePopovers();
    if (activeOverlay) {
      activeOverlay.remove();
      activeOverlay = null;
    }
  };

  // 1. 剪貼簿直接貼上圖片（Ctrl+V）
  window.addEventListener('paste', async (e) => {
    if (!ui.adapter || !ui.adapter.engine || ui.adapter.isReadOnly) return;
    const dt = e.clipboardData;
    if (!dt) return;

    let imgFile = null;
    if (dt.items) {
      for (const item of dt.items) {
        if (item.kind === 'file' && /^image\/(png|jpe?g|gif|webp)$/i.test(item.type)) {
          imgFile = item.getAsFile();
          break;
        }
      }
    }
    if (!imgFile && dt.files) {
      for (const f of dt.files) {
        if (/^image\/(png|jpe?g|gif|webp)$/i.test(f.type)) {
          imgFile = f;
          break;
        }
      }
    }
    if (!imgFile) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    try {
      const norm = await fileToNormalizedImage(imgFile);
      const pxToPt = 72 / 96;
      let widthPt = Math.round(norm.naturalW * pxToPt);
      let heightPt = Math.round(norm.naturalH * pxToPt);
      if (widthPt > MAX_PASTE_WIDTH_PT) {
        const ratio = MAX_PASTE_WIDTH_PT / widthPt;
        widthPt = MAX_PASTE_WIDTH_PT;
        heightPt = Math.max(MIN_IMG_PT, Math.round(heightPt * ratio));
      }
      widthPt = Math.max(MIN_IMG_PT, widthPt);
      heightPt = Math.max(MIN_IMG_PT, heightPt);

      const res = ui.adapter.insertInlineImage(norm.bytes, norm.mime, { widthPt, heightPt });
      if (res && res.ok !== false) {
        await ui._afterDocMutation?.(`已貼上圖片（${widthPt}×${heightPt} pt）— 點擊圖片可調整大小與版面配置`);
      } else {
        ui.showFormatHint?.(`圖片貼上失敗：${res?.error || '格式不支援'}`);
      }
    } catch (err) {
      ui.showFormatHint?.(`圖片貼上失敗：${err?.message || err}`);
    }
  }, true);

  // 2. 點選圖片顯示 MS Word 8 控點框＋右上角版面配置選項按鈕＋右鍵選單
  const mountOverlay = (pageEl, canvas, pageIdx, im, hostPara, drawingIndex) => {
    clearOverlay();
    const pageWPt = getPageWidthPt(ui.adapter);
    const cssW = canvas.offsetWidth || 794;
    const ptToCss = cssW / pageWPt;

    const ov = document.createElement('div');
    ov.className = 'qword-img-overlay';
    ov.style.left = `${(im.x || 0) * ptToCss}px`;
    ov.style.top = `${(im.y || 0) * ptToCss}px`;
    ov.style.width = `${Math.max(24, (im.w || 120) * ptToCss)}px`;
    ov.style.height = `${Math.max(20, (im.h || 80) * ptToCss)}px`;

    let selectedWrap = 'Square';
    let anchorMode = 'paragraph';

    const applyResizeOrMove = async (patch, label) => {
      try {
        const res = ui.adapter.resizeOrMoveImage({ hostPara, drawingIndex, ...patch });
        if (res && res.ok !== false) {
          clearOverlay();
          await ui._afterDocMutation?.(label);
        } else {
          ui.showFormatHint?.(`調整圖片失敗：${res?.error || '引擎拒絕此操作'}`);
        }
      } catch (err) {
        ui.showFormatHint?.(`調整圖片失敗：${err?.message || err}`);
      }
    };

    const deleteCurrentImage = async () => {
      try {
        const res = ui.adapter.deleteImage({ hostPara, drawingIndex });
        if (res && res.ok !== false) {
          clearOverlay();
          await ui._afterDocMutation?.('已刪除圖片');
        } else {
          ui.showFormatHint?.(`刪除圖片失敗：${res?.error || '引擎拒絕'}`);
        }
      } catch (err) {
        ui.showFormatHint?.(`刪除圖片失敗：${err?.message || err}`);
      }
    };

    const openSizeDialog = async () => {
      // 按需動態載入 ui-dialog.js：word.html 的開機模組圖禁掛它（v12_boot_rss_probe
      // 的 BOOT_SYNC_BANNED_BY_PAGE 登記），此處只在用戶真的開啟「大小及位置」
      // 對話框時才拉，避免把 t_00bdaf2b 的開機減重回退掉。
      let uiDialogMod;
      try {
        uiDialogMod = await import('./ui-dialog.js');
      } catch (_) {
        return; // 載入不到就靜默不開窗（降級，不讓互動炸控制台）
      }
      if (typeof uiDialogMod.promptText !== 'function') return;
      const curW = Math.round(im.w || 120);
      const curH = Math.round(im.h || 80);
      const val = await uiDialogMod.promptText({
        title: '大小及位置',
        label: '輸入圖片尺寸（寬度x高度，單位 pt，例如 240x140）：',
        initialValue: `${curW}x${curH}`,
        placeholder: '240x140',
        confirmText: '套用尺寸',
        cancelText: '取消',
      });
      if (!val) return;
      const parts = String(val).split(/[xX×,\s]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
      if (parts.length >= 2) {
        const nw = Math.max(MIN_IMG_PT, Math.min(MAX_IMG_PT, Math.round(parts[0])));
        const nh = Math.max(MIN_IMG_PT, Math.min(MAX_IMG_PT, Math.round(parts[1])));
        await applyResizeOrMove({ newWidthPt: nw, newHeightPt: nh }, `已設定圖片大小為 ${nw}×${nh} pt`);
      }
    };

    // 頂部中央旋轉控點桿（對齊 MS Word）
    const rotStem = document.createElement('div');
    rotStem.className = 'qword-img-rot-stem';
    const rotBtn = document.createElement('button');
    rotBtn.type = 'button';
    rotBtn.className = 'qword-img-rot-btn';
    rotBtn.title = '旋轉圖片（目前引擎支援水平／垂直位置與尺寸調整）';
    rotBtn.setAttribute('aria-label', '旋轉圖片');
    if (typeof iconsMod.createOfficeIcon === 'function') {
      rotBtn.appendChild(iconsMod.createOfficeIcon('rotateHandle', 15));
    }
    rotBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    rotBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ui.showFormatHint?.('旋轉角度需引擎 K30 支援；目前可直接拖曳 8 顆控點縮放或移動位置');
    });
    rotStem.appendChild(rotBtn);
    ov.appendChild(rotStem);

    // 右上角浮動「版面配置選項」按鈕（對齊 MS Word 藍線＋灰拱門圖示）
    const layoutBtn = document.createElement('button');
    layoutBtn.type = 'button';
    layoutBtn.className = 'qword-img-layout-btn';
    layoutBtn.title = '版面配置選項';
    layoutBtn.setAttribute('aria-label', '版面配置選項');
    if (typeof iconsMod.createWrapIcon === 'function') {
      layoutBtn.appendChild(iconsMod.createWrapIcon('Square'));
    }
    layoutBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());

    const toggleLayoutPopover = () => {
      if (activePopover) {
        activePopover.remove();
        activePopover = null;
        layoutBtn.classList.remove('is-open');
        return;
      }
      closeImagePopovers();
      layoutBtn.classList.add('is-open');

      const pop = document.createElement('div');
      pop.className = 'qword-img-layout-pop';
      pop.addEventListener('pointerdown', (ev) => ev.stopPropagation());

      const hdr = document.createElement('div');
      hdr.className = 'qword-ilp-hdr';
      const title = document.createElement('span');
      title.className = 'qword-ilp-title';
      title.textContent = '版面配置選項';
      const xBtn = document.createElement('button');
      xBtn.type = 'button';
      xBtn.className = 'qword-ilp-close';
      xBtn.textContent = '✕';
      xBtn.setAttribute('aria-label', '關閉版面配置選項');
      xBtn.addEventListener('click', () => { closeImagePopovers(); layoutBtn.classList.remove('is-open'); });
      hdr.append(title, xBtn);
      pop.appendChild(hdr);

      const mkSection = (txt) => {
        const s = document.createElement('div');
        s.className = 'qword-ilp-sec';
        s.textContent = txt;
        return s;
      };

      const mkWrapTile = (iconMode, engineWrap, label) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'qword-ilp-tile' + (selectedWrap === iconMode ? ' is-active' : '');
        b.title = label;
        b.setAttribute('aria-label', label);
        if (typeof iconsMod.createWrapIcon === 'function') {
          b.appendChild(iconsMod.createWrapIcon(iconMode));
        }
        b.addEventListener('click', () => {
          selectedWrap = iconMode;
          void applyResizeOrMove(
            { newWrapMode: engineWrap },
            `已套用文繞圖：${label}`
          );
        });
        return b;
      };

      // 區段 1：與文字排列
      pop.appendChild(mkSection('與文字排列'));
      const inlineRow = document.createElement('div');
      inlineRow.className = 'qword-ilp-grid';
      inlineRow.appendChild(mkWrapTile('inline', 'TopAndBottom', '與文字排列'));
      pop.appendChild(inlineRow);

      // 區段 2：文繞圖（3×2 六宮格）
      pop.appendChild(mkSection('文繞圖'));
      const wrapGrid = document.createElement('div');
      wrapGrid.className = 'qword-ilp-grid';
      for (const [imode, ewrap, lbl] of [
        ['Square', 'Square', '矩形'],
        ['Tight', 'Tight', '緊密'],
        ['Through', 'Through', '穿透'],
        ['TopAndBottom', 'TopAndBottom', '上下'],
        ['Behind', 'None', '文字在前'],
        ['InFront', 'None', '文字在後'],
      ]) {
        wrapGrid.appendChild(mkWrapTile(imode, ewrap, lbl));
      }
      pop.appendChild(wrapGrid);

      // 錨點單選：隨段落文字移動 / 固定於頁面上的位置
      const radios = document.createElement('div');
      radios.className = 'qword-ilp-radios';
      for (const [val, lbl] of [
        ['paragraph', '隨段落文字移動(M)'],
        ['page', '固定於頁面上的位置(N)'],
      ]) {
        const l = document.createElement('label');
        l.className = 'qword-ilp-radio';
        const inp = document.createElement('input');
        inp.type = 'radio';
        inp.name = 'qword-img-anchor';
        inp.value = val;
        inp.checked = anchorMode === val;
        inp.addEventListener('change', () => {
          anchorMode = val;
          void applyResizeOrMove(
            {
              newPosH: { relative_from: val === 'page' ? 'page' : 'margin', offset_pt: Math.round(im.x || 72) },
              newPosV: { relative_from: val, offset_pt: Math.round(im.y || 0) },
            },
            val === 'page' ? '已固定圖片於頁面上的位置' : '已設為隨段落文字移動'
          );
        });
        const sp = document.createElement('span');
        sp.textContent = lbl;
        l.append(inp, sp);
        radios.appendChild(l);
      }
      pop.appendChild(radios);

      // 頁尾：查看更多...
      const foot = document.createElement('div');
      foot.className = 'qword-ilp-foot';
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'qword-ilp-more';
      more.textContent = '查看更多...';
      more.addEventListener('click', () => {
        closeImagePopovers();
        void openSizeDialog();
      });
      foot.appendChild(more);
      pop.appendChild(foot);

      document.body.appendChild(pop);
      const br = layoutBtn.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      const left = (br.right + pr.width + 12 <= window.innerWidth)
        ? br.right + 8
        : Math.max(8, br.left - pr.width - 8);
      const top = Math.min(br.top, Math.max(8, window.innerHeight - pr.height - 10));
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
      activePopover = pop;
    };

    layoutBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleLayoutPopover();
    });
    ov.appendChild(layoutBtn);

    // 圖片右鍵選單（MS Word 風格：含搜尋列、Fluent SVG 圖示與自動換行子選單）
    const openImageContextMenu = (clientX, clientY) => {
      closeImagePopovers();
      const wrap = document.createElement('div');
      wrap.className = 'qword-img-ctx';
      wrap.setAttribute('role', 'menu');
      wrap.addEventListener('pointerdown', (ev) => ev.stopPropagation());

      const searchWrap = document.createElement('div');
      searchWrap.className = 'qword-ctx-search-wrap';
      const searchInp = document.createElement('input');
      searchInp.type = 'text';
      searchInp.className = 'qword-ctx-search';
      searchInp.placeholder = '搜尋此功能表';
      searchInp.setAttribute('aria-label', '搜尋此功能表');
      searchWrap.appendChild(searchInp);
      wrap.appendChild(searchWrap);

      const listEl = document.createElement('div');
      listEl.className = 'qword-ctx-list';
      wrap.appendChild(listEl);

      const menuDefs = [
        { icon: 'cut', label: '剪下(T)', run: () => deleteCurrentImage() },
        { icon: 'copy', label: '複製(C)', run: () => ui.showFormatHint?.('已複製圖片選取參照') },
        { sep: true },
        { icon: 'wrap', label: '自動換行：矩形(W)', run: () => applyResizeOrMove({ newWrapMode: 'Square' }, '已套用矩形文繞圖') },
        { icon: 'wrap', label: '自動換行：緊密', run: () => applyResizeOrMove({ newWrapMode: 'Tight' }, '已套用緊密文繞圖') },
        { icon: 'wrap', label: '自動換行：上下', run: () => applyResizeOrMove({ newWrapMode: 'TopAndBottom' }, '已套用上下型文繞圖') },
        { icon: 'wrap', label: '自動換行：浮於文字上', run: () => applyResizeOrMove({ newWrapMode: 'None' }, '已設為浮於文字上方') },
        { sep: true },
        { icon: 'sizePos', label: '水平錨點：靠左', run: () => applyResizeOrMove({ newPosH: { relative_from: 'margin', align: 'left' } }, '已將圖片靠左對齊邊界') },
        { icon: 'sizePos', label: '水平錨點：置中', run: () => applyResizeOrMove({ newPosH: { relative_from: 'margin', align: 'center' } }, '已將圖片置中對齊邊界') },
        { icon: 'sizePos', label: '水平錨點：靠右', run: () => applyResizeOrMove({ newPosH: { relative_from: 'margin', align: 'right' } }, '已將圖片靠右對齊邊界') },
        { sep: true },
        { icon: 'sizePos', label: '大小及位置(Z)...', run: () => openSizeDialog() },
        { icon: 'saveImage', label: '版面設定...', run: () => ui.openPageSetupDialog?.() },
        { sep: true },
        { icon: 'delete', label: '刪除圖片', danger: true, run: () => deleteCurrentImage() },
      ];

      const renderMenuItems = (q = '') => {
        listEl.textContent = '';
        const kw = q.trim().toLowerCase();
        for (const it of menuDefs) {
          if (it.sep) {
            if (!kw) {
              const sep = document.createElement('div');
              sep.className = 'qword-ctx-sep';
              listEl.appendChild(sep);
            }
            continue;
          }
          if (kw && !it.label.toLowerCase().includes(kw)) continue;
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'qword-ctx-item' + (it.danger ? ' is-danger' : '');
          b.setAttribute('role', 'menuitem');
          const ico = document.createElement('span');
          ico.className = 'qword-ctx-ico';
          if (typeof iconsMod.createOfficeIcon === 'function') {
            ico.appendChild(iconsMod.createOfficeIcon(it.icon, 16));
          }
          const lbl = document.createElement('span');
          lbl.className = 'qword-ctx-lbl';
          lbl.textContent = it.label;
          b.append(ico, lbl);
          b.addEventListener('click', () => {
            closeImagePopovers();
            void it.run();
          });
          listEl.appendChild(b);
        }
      };

      renderMenuItems('');
      searchInp.addEventListener('input', () => renderMenuItems(searchInp.value));

      document.body.appendChild(wrap);
      const wr = wrap.getBoundingClientRect();
      wrap.style.left = `${Math.min(clientX, Math.max(8, window.innerWidth - wr.width - 10))}px`;
      wrap.style.top = `${Math.min(clientY, Math.max(8, window.innerHeight - wr.height - 10))}px`;
      activeCtxMenu = wrap;
    };

    ov.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      openImageContextMenu(ev.clientX, ev.clientY);
    });

    // 拖曳本體移動錨點位移
    ov.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (ev.target.closest('.qword-img-handle, .qword-img-layout-btn, .qword-img-rot-stem')) return;
      ev.preventDefault();
      ev.stopPropagation();
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origLeft = parseFloat(ov.style.left) || 0;
      const origTop = parseFloat(ov.style.top) || 0;
      let moved = false;

      const onMove = (me) => {
        const dx = me.clientX - startX;
        const dy = me.clientY - startY;
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
        if (!moved) return;
        ov.style.left = `${Math.max(0, origLeft + dx)}px`;
        ov.style.top = `${Math.max(0, origTop + dy)}px`;
      };
      const onUp = (ue) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        if (!moved) return;
        const dxPt = (ue.clientX - startX) / ptToCss;
        const dyPt = (ue.clientY - startY) / ptToCss;
        const newXPt = Math.max(0, Math.round((im.x || 0) + dxPt));
        const newYPt = Math.max(0, Math.round(dyPt));
        void applyResizeOrMove(
          {
            newPosH: { relative_from: 'page', offset_pt: newXPt },
            newPosV: { relative_from: anchorMode, offset_pt: newYPt },
            newWrapMode: 'Square',
          },
          `已移動圖片位置（X=${newXPt}pt）`
        );
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // 8 顆圓形縮放控點（4 角等比 + 4 邊單軸）
    for (const pos of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
      const h = document.createElement('div');
      h.className = `qword-img-handle is-${pos}`;
      h.dataset.handle = pos;
      h.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origW = parseFloat(ov.style.width) || 120;
        const origH = parseFloat(ov.style.height) || 80;
        const aspect = origH / Math.max(1, origW);

        const onMove = (me) => {
          const dx = me.clientX - startX;
          const dy = me.clientY - startY;
          let nextW = origW;
          let nextH = origH;
          if (pos === 'e' || pos === 'w') {
            nextW = origW + (pos === 'w' ? -dx : dx);
          } else if (pos === 'n' || pos === 's') {
            nextH = origH + (pos === 'n' ? -dy : dy);
          } else {
            const sign = (pos === 'nw' || pos === 'sw') ? -1 : 1;
            nextW = origW + dx * sign;
            nextH = nextW * aspect;
          }
          nextW = Math.max(MIN_IMG_PT * ptToCss, Math.min(MAX_IMG_PT * ptToCss, nextW));
          nextH = Math.max(MIN_IMG_PT * ptToCss, Math.min(MAX_IMG_PT * ptToCss, nextH));
          ov.style.width = `${nextW}px`;
          ov.style.height = `${nextH}px`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          const finalWPt = Math.max(MIN_IMG_PT, Math.min(MAX_IMG_PT, Math.round((parseFloat(ov.style.width) || origW) / ptToCss)));
          const finalHPt = Math.max(MIN_IMG_PT, Math.min(MAX_IMG_PT, Math.round((parseFloat(ov.style.height) || origH) / ptToCss)));
          void applyResizeOrMove(
            { newWidthPt: finalWPt, newHeightPt: finalHPt },
            `已調整圖片尺寸為 ${finalWPt}×${finalHPt} pt`
          );
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
      ov.appendChild(h);
    }

    pageEl.appendChild(ov);
    activeOverlay = ov;
  };

  ui.pageContainer?.addEventListener('click', (e) => {
    if (e.target.closest('.qword-img-overlay, .qword-img-layout-pop, .qword-img-ctx')) return;
    const canvas = e.target.closest('canvas.qword-page-canvas');
    const pageEl = e.target.closest('.qword-real-page');
    if (!canvas || !pageEl || !ui.adapter?.engine) {
      clearOverlay();
      return;
    }
    const pageIdx = Number(pageEl.dataset.pageIndex ?? pageEl.dataset.page ?? 0);
    const rect = canvas.getBoundingClientRect();
    const pageWPt = getPageWidthPt(ui.adapter);
    const cssW = canvas.offsetWidth || rect.width || 794;
    const scale = pageWPt / cssW;
    const xPt = (e.clientX - rect.left) * scale;
    const yPt = (e.clientY - rect.top) * scale;

    const items = getPageDisplayItems(ui.adapter, pageIdx);
    const images = items.filter((it) => it && it.Image).map((it) => it.Image);
    let hitIdx = -1;
    for (let i = images.length - 1; i >= 0; i--) {
      const im = images[i];
      if (xPt >= (im.x || 0) && xPt <= (im.x || 0) + (im.w || 0)
        && yPt >= (im.y || 0) && yPt <= (im.y || 0) + (im.h || 0)) {
        hitIdx = i;
        break;
      }
    }
    if (hitIdx < 0) {
      clearOverlay();
      return;
    }
    const im = images[hitIdx];
    let hostPara = ui.adapter.caret?.para ?? 0;
    try {
      const hitCaret = ui.adapter.caretAt?.(pageIdx, Math.max(0, (im.x || 0) + 2), (im.y || 0) + (im.h || 0) / 2);
      if (hitCaret && typeof hitCaret.para === 'number') hostPara = hitCaret.para;
    } catch {
      // keep fallback hostPara
    }
    mountOverlay(pageEl, canvas, pageIdx, im, hostPara, 0);
  });

  document.addEventListener('pointerdown', (e) => {
    if (activePopover && !activePopover.contains(e.target) && !e.target.closest('.qword-img-layout-btn')) {
      activePopover.remove();
      activePopover = null;
    }
    if (activeCtxMenu && !activeCtxMenu.contains(e.target)) {
      activeCtxMenu.remove();
      activeCtxMenu = null;
    }
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (activeOverlay || activePopover || activeCtxMenu)) {
      clearOverlay();
    }
  });

  ui._clearImageOverlay = clearOverlay;
}
