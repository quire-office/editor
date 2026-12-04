/**
 * qslides-ui.js — Quire Slides (P1) DOM 綁定與互動層
 * 遵守 cache-skew 紅線：全站跨檔匯入一律使用命名空間匯入＋解構＋啟動守門。
 */

import * as slidesCoreMod from './qslides-core.js';
import * as slidesPptxMod from './qslides-pptx.js';
import * as pptxWasmMod from './pptx-wasm-adapter.js';
import * as recentStore from './recent-store.js';
// t_00bdaf2b 開機載入面減重：開機只同步承載「畫面一定看得到」的共用殼（側欄 rail
// ＋Q Logo 圖示）。模板註冊表／模板圖庫／嵌入協定橋改經 js/deferred-loader.js 延後
// 載入——未就緒即呼叫會擲 QuireModuleNotReadyError（code=MODULE_NOT_READY），
// 不是 undefined.foo 的 TypeError（卡面鐵律：不准靜默失敗）。
import * as quireComponents from './components/boot-chrome.js';
import * as deferred from './deferred-loader.js';

const { QSlidesCore, SLIDE_THEMES, createBlankPresentation, createSamplePresentation } = slidesCoreMod;
const {
  exportPptxBytes,
  exportSlidesHtml,
  exportSlidesMarkdown,
  importPptxBytes,
  SLIDE_IMPORT_EXT_RE,
  MAX_PPTX_FILE_BYTES,
  UNSUPPORTED_KIND_LABELS,
  normalizeSlideFileName,
} = slidesPptxMod;
const { recordOpen, takePending } = recentStore;

// cache-skew 降級守門：混合快取缺符號時顯示人話警示，禁止靜默假死。
(function guardCacheSkew() {
  const missing = ['QSlidesCore', 'importPptxBytes', 'exportPptxBytes', 'takePending'].filter(
    (k) => ({ QSlidesCore, importPptxBytes, exportPptxBytes, takePending })[k] === undefined,
  );
  if (!missing.length) return;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'position:fixed;inset:auto 16px 16px;z-index:99999;max-width:680px;margin:0 auto;' +
    'padding:14px 16px;border-radius:10px;background:#2b1d1d;color:#ffe9e9;' +
    'border:1px solid #a24b4b;font:13px/1.6 system-ui,sans-serif';
  const title = document.createElement('strong');
  title.textContent = '簡報工作區未能啟動';
  const p = document.createElement('p');
  p.style.cssText = 'margin:6px 0 0';
  p.textContent =
    '瀏覽器留著上一版快取（缺少：' + missing.join('、') + '）。請重新整理頁面（或按 Ctrl+Shift+R）取回最新版本。';
  box.append(title, p);
  document.body.appendChild(box);
  throw new Error('[qslides-ui] 混合快取殘留，缺少：' + missing.join(', '));
})();

const SLIDE_EXT_RE = SLIDE_IMPORT_EXT_RE || /\.(pptx)$/i;
const MAX_FILE_BYTES = MAX_PPTX_FILE_BYTES || 50 * 1024 * 1024;
const KIND_LABELS = UNSUPPORTED_KIND_LABELS || {};
const cleanName = typeof normalizeSlideFileName === 'function'
  ? normalizeSlideFileName
  : (n) => String(n || '').trim();

const core = new QSlidesCore();

const thumbsEl = document.getElementById('qp-thumbs');
const canvasEl = document.getElementById('qp-canvas');
const notesEl = document.getElementById('qp-notes');
const fileNameInput = document.getElementById('qp-filename');
const statusLeftEl = document.getElementById('qp-status-left');
const statusRightEl = document.getElementById('qp-status-right');
const toastEl = document.getElementById('qp-toast');
const lossyBannerEl = document.getElementById('qp-lossy-banner');
const saveBtnEl = document.getElementById('qp-btn-save');
const filePick = document.getElementById('qp-file-pick');
const imgPick = document.getElementById('qp-img-pick');
const themeSel = document.getElementById('qp-theme');
const fontSizeSel = document.getElementById('qp-font-size');
const textColorIn = document.getElementById('qp-text-color');
const fillColorIn = document.getElementById('qp-fill-color');
const bgColorIn = document.getElementById('qp-bg-color');
const presentOverlay = document.getElementById('qp-present-overlay');
const presentStage = document.getElementById('qp-present-stage');
const presentCounter = document.getElementById('qp-present-counter');

let isDragging = false;
let toastTimer = null;

function showToast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
}

function downloadBlob(bytes, name, mime) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
}

function formatUnsupportedItems(unsupported) {
  if (!Array.isArray(unsupported) || unsupported.length === 0) return [];
  return unsupported.map((item) => {
    const pageNo = Number(item.slideIndex || 0) + 1;
    const labels = (item.kinds || []).map((k) => KIND_LABELS[k] || k);
    return `第 ${pageNo} 頁含${labels.join('、')}`;
  });
}

function renderLossyBanner() {
  const st = core.getState();
  const lines = formatUnsupportedItems(st.unsupported);
  if (lossyBannerEl) {
    if (st.lossyImport && lines.length > 0) {
      lossyBannerEl.hidden = false;
      const head = document.createElement('strong');
      head.textContent = '相容性提醒（唯讀降級模式）：';
      const detail = document.createElement('span');
      detail.textContent = `${lines.join('；')}，目前未支援完整編輯；為避免遺失原始內容，存檔將預設加上 -quirified 後綴並要求確認，不會覆蓋原檔。`;
      lossyBannerEl.replaceChildren(head, detail);
    } else {
      lossyBannerEl.hidden = true;
      lossyBannerEl.replaceChildren();
    }
  }
  if (saveBtnEl) {
    if (st.lossyImport) {
      saveBtnEl.title = '此簡報含未支援編輯之物件，點擊將開啟另存確認視窗（預設加 -quirified，不覆蓋原檔）';
      saveBtnEl.dataset.lossy = '1';
    } else {
      saveBtnEl.title = '匯出 .pptx（支援文字、圖形、圖片、表格唯讀投影、超連結與備忘稿）';
      delete saveBtnEl.dataset.lossy;
    }
  }
}

function syncToolbarForSelection() {
  const sel = core.getSelectedElement();
  if (sel && fontSizeSel && sel.fontSize) fontSizeSel.value = String(sel.fontSize);
  if (sel && textColorIn && /^#[0-9a-fA-F]{6}$/.test(sel.color || '')) textColorIn.value = sel.color;
  if (sel && fillColorIn && /^#[0-9a-fA-F]{6}$/.test(sel.fill || '')) fillColorIn.value = sel.fill;
}

function syncSelectionUI() {
  const selId = core.getState().selectedElementId;
  if (canvasEl) {
    for (const node of canvasEl.querySelectorAll('.qp-el')) {
      node.classList.toggle('selected', node.dataset.elId === selId);
    }
  }
  syncToolbarForSelection();
}

function syncStatusBar() {
  const st = core.getState();
  if (statusLeftEl) statusLeftEl.textContent = `投影片 ${st.activeSlideIndex + 1} / ${st.slides.length}（${Math.round(st.widthPt)}×${Math.round(st.heightPt)} pt）`;
  if (statusRightEl) {
    const suffix = st.lossyImport ? '・含唯讀／未支援物件' : '';
    statusRightEl.textContent = (st.dirty ? '已修改（本機離線' : '已就緒（本機離線') + suffix + '）';
  }
}

const THUMB_IMG_CACHE_MAX = 64;
const THUMB_DOWNSAMPLE_THRESHOLD = 64 * 1024;
const THUMB_MAX_IMG_W = 320;
const thumbImageCache = new Map();
const thumbImageInflight = new Map();

function thumbImageCacheKey(src) {
  return `${src.length}:${src.slice(0, 64)}:${src.slice(-64)}`;
}

function cacheThumbImageUrl(key, url) {
  if (thumbImageCache.has(key)) thumbImageCache.delete(key);
  thumbImageCache.set(key, url);
  while (thumbImageCache.size > THUMB_IMG_CACHE_MAX) {
    const oldest = thumbImageCache.keys().next().value;
    thumbImageCache.delete(oldest);
  }
}

function getDownsampledThumbUrl(src) {
  const key = thumbImageCacheKey(src);
  if (thumbImageCache.has(key)) {
    const hit = thumbImageCache.get(key);
    cacheThumbImageUrl(key, hit);
    return Promise.resolve(hit);
  }
  if (thumbImageInflight.has(key)) return thumbImageInflight.get(key);
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(src);
  }
  const p = new Promise((resolve) => {
    const loader = new Image();
    loader.decoding = 'async';
    loader.onload = () => {
      try {
        const nw = loader.naturalWidth || 0;
        const nh = loader.naturalHeight || 0;
        if (nw <= THUMB_MAX_IMG_W || nw <= 0 || nh <= 0) {
          cacheThumbImageUrl(key, src);
          resolve(src);
          return;
        }
        const scale = THUMB_MAX_IMG_W / nw;
        const tw = Math.max(1, Math.round(nw * scale));
        const th = Math.max(1, Math.round(nh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cacheThumbImageUrl(key, src);
          resolve(src);
          return;
        }
        ctx.drawImage(loader, 0, 0, tw, th);
        let out = '';
        try { out = canvas.toDataURL('image/webp', 0.75); } catch {}
        if (!out || !out.startsWith('data:image/')) {
          try { out = canvas.toDataURL('image/jpeg', 0.78); } catch {}
        }
        const finalUrl = out && out.length < src.length ? out : src;
        cacheThumbImageUrl(key, finalUrl);
        resolve(finalUrl);
      } catch {
        resolve(src);
      }
    };
    loader.onerror = () => resolve(src);
    loader.src = src;
  }).finally(() => {
    thumbImageInflight.delete(key);
  });
  thumbImageInflight.set(key, p);
  return p;
}

function computeSlideSig(slide) {
  const parts = [slide.background || '#FFFFFF'];
  for (const el of (slide.elements || [])) {
    const imgKey = el.imageDataUrl
      ? `${el.imageDataUrl.length}:${el.imageDataUrl.slice(0, 32)}:${el.imageDataUrl.slice(-32)}`
      : '';
    const rowsKey = Array.isArray(el.rows) ? JSON.stringify(el.rows) : '';
    parts.push([
      el.id, el.kind, el.x, el.y, el.w, el.h,
      el.text || '', el.fontSize || 20, el.bold ? 1 : 0, el.italic ? 1 : 0,
      el.color || '', el.align || '', el.fill || '', el.stroke || '',
      el.readonly ? 1 : 0, el.placeholderLabel || '', imgKey, rowsKey,
    ].join('\x1f'));
  }
  return parts.join('\x1e');
}

function computeThumbStructureKey(st) {
  return `${st.widthPt || 960}x${st.heightPt || 540}|${st.slides.map((s) => s.id).join(',')}`;
}

let thumbScaleRaf = 0;
function syncThumbScales() {
  thumbScaleRaf = 0;
  if (!thumbsEl) return;
  const st = core.getState();
  const baseW = st.widthPt || 960;
  // 讀寫分離批次更新：先集中讀取 clientWidth，再集中寫入 transform，消除 layout thrashing。
  const measurements = [];
  for (const box of thumbsEl.querySelectorAll('.qp-thumb-box')) {
    const stage = box.querySelector('.qp-thumb-stage');
    if (!stage) continue;
    const cw = box.clientWidth;
    if (cw > 10) measurements.push([stage, cw]);
  }
  for (const [stage, cw] of measurements) {
    const scaleStr = String(cw / baseW);
    if (stage.dataset.thumbScale !== scaleStr) {
      stage.dataset.thumbScale = scaleStr;
      stage.style.transform = `scale(${scaleStr})`;
    }
  }
}

function scheduleThumbScaleSync() {
  if (thumbScaleRaf) return;
  if (typeof requestAnimationFrame === 'function') {
    thumbScaleRaf = requestAnimationFrame(() => syncThumbScales());
  } else {
    syncThumbScales();
  }
}

let thumbResizeBound = false;
let thumbResizeObserver = null;
function ensureThumbResizeObserver() {
  if (thumbResizeBound || !thumbsEl) return;
  thumbResizeBound = true;
  if (typeof ResizeObserver !== 'undefined') {
    thumbResizeObserver = new ResizeObserver(() => scheduleThumbScaleSync());
    thumbResizeObserver.observe(thumbsEl);
  } else {
    window.addEventListener('resize', () => scheduleThumbScaleSync());
  }
}

let thumbIntersectionObserver = null;
let lastThumbStructureKey = '';
const pendingDirtyThumbIndices = new Set();
let dirtyThumbRaf = 0;

function hydrateThumbWrap(wrap, idx, st) {
  if (!wrap) return;
  const slide = st.slides[idx];
  if (!slide) return;
  const box = wrap.querySelector('.qp-thumb-box');
  const stage = wrap.querySelector('.qp-thumb-stage');
  if (!box || !stage) return;
  const firstText = slide.elements.find((e) => e.text)?.text
    || slide.elements.find((e) => e.placeholderLabel)?.placeholderLabel
    || `投影片 ${idx + 1}`;
  box.style.background = slide.background || '#FFFFFF';
  box.setAttribute('aria-label', `投影片 ${idx + 1}：${firstText.slice(0, 48)}`);
  renderElementsInto(stage, slide, st, false, { isThumbnail: true });
  wrap.dataset.hydrated = '1';
  wrap.dataset.slideBg = slide.background || '#FFFFFF';
  wrap.dataset.slideSig = computeSlideSig(slide);
}

function ensureThumbIntersectionObserver() {
  if (thumbIntersectionObserver || !thumbsEl || typeof IntersectionObserver === 'undefined') return;
  thumbIntersectionObserver = new IntersectionObserver((entries) => {
    const st = core.getState();
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const wrap = entry.target;
      if (wrap.dataset.hydrated === '1') {
        thumbIntersectionObserver.unobserve(wrap);
        continue;
      }
      const idx = Number(wrap.dataset.slideIdx);
      if (Number.isInteger(idx) && idx >= 0 && idx < st.slides.length) {
        hydrateThumbWrap(wrap, idx, st);
      }
      thumbIntersectionObserver.unobserve(wrap);
    }
  }, { root: thumbsEl, rootMargin: '260px 260px', threshold: 0 });
}

function syncActiveThumb() {
  if (!thumbsEl) return false;
  const st = core.getState();
  const wraps = thumbsEl.children;
  if (wraps.length !== st.slides.length) return false;
  for (let i = 0; i < wraps.length; i += 1) {
    const wrap = wraps[i];
    const isActive = i === st.activeSlideIndex;
    wrap.classList.toggle('active', isActive);
    if (isActive && wrap.dataset.hydrated !== '1') {
      hydrateThumbWrap(wrap, i, st);
      thumbIntersectionObserver?.unobserve(wrap);
    }
  }
  return true;
}

function flushDirtyThumbs() {
  dirtyThumbRaf = 0;
  if (!thumbsEl || pendingDirtyThumbIndices.size === 0) return;
  const st = core.getState();
  const wraps = thumbsEl.children;
  const indices = Array.from(pendingDirtyThumbIndices);
  pendingDirtyThumbIndices.clear();
  for (const idx of indices) {
    const wrap = wraps[idx];
    const slide = st.slides[idx];
    if (!wrap || !slide) continue;
    const isActive = idx === st.activeSlideIndex;
    if (wrap.dataset.hydrated === '1' || isActive) {
      hydrateThumbWrap(wrap, idx, st);
    } else {
      const bg = slide.background || '#FFFFFF';
      if (wrap.dataset.slideBg !== bg) {
        const box = wrap.querySelector('.qp-thumb-box');
        if (box) box.style.background = bg;
        wrap.dataset.slideBg = bg;
      }
      wrap.dataset.slideSig = '';
    }
  }
}

function scheduleDirtyThumbRefresh(indices) {
  for (const idx of indices) pendingDirtyThumbIndices.add(idx);
  if (dirtyThumbRaf) return;
  if (typeof requestAnimationFrame === 'function') {
    dirtyThumbRaf = requestAnimationFrame(() => flushDirtyThumbs());
  } else {
    flushDirtyThumbs();
  }
}

function renderThumbnails() {
  const st = core.getState();
  if (!thumbsEl) return;
  ensureThumbResizeObserver();
  ensureThumbIntersectionObserver();
  thumbIntersectionObserver?.disconnect();
  pendingDirtyThumbIndices.clear();
  const baseW = st.widthPt || 960;
  const baseH = st.heightPt || 540;
  const frag = document.createDocumentFragment();
  const deferredWraps = [];
  const eagerIndices = [];
  st.slides.forEach((s, idx) => {
    const wrap = document.createElement('div');
    wrap.className = 'qp-thumb' + (idx === st.activeSlideIndex ? ' active' : '');
    wrap.dataset.slideId = s.id;
    wrap.dataset.slideIdx = String(idx);
    wrap.dataset.hydrated = '0';
    wrap.dataset.slideSig = '';
    wrap.dataset.slideBg = s.background || '#FFFFFF';
    const num = document.createElement('div');
    num.className = 'qp-thumb-num';
    num.textContent = String(idx + 1);
    const box = document.createElement('div');
    box.className = 'qp-thumb-box';
    box.style.background = s.background || '#FFFFFF';
    box.style.aspectRatio = `${baseW} / ${baseH}`;
    const firstText = s.elements.find((e) => e.text)?.text
      || s.elements.find((e) => e.placeholderLabel)?.placeholderLabel
      || `投影片 ${idx + 1}`;
    box.setAttribute('aria-label', `投影片 ${idx + 1}：${firstText.slice(0, 48)}`);

    const miniStage = document.createElement('div');
    miniStage.className = 'qp-thumb-stage';
    miniStage.style.width = `${baseW}px`;
    miniStage.style.height = `${baseH}px`;
    box.appendChild(miniStage);

    wrap.append(num, box);
    wrap.addEventListener('click', () => core.goToSlide(idx));
    frag.appendChild(wrap);

    if (idx === st.activeSlideIndex || !thumbIntersectionObserver) {
      eagerIndices.push([wrap, idx]);
    } else {
      deferredWraps.push(wrap);
    }
  });
  thumbsEl.replaceChildren(frag);
  lastThumbStructureKey = computeThumbStructureKey(st);
  for (const [wrap, idx] of eagerIndices) {
    hydrateThumbWrap(wrap, idx, st);
  }
  if (thumbIntersectionObserver) {
    for (const w of deferredWraps) thumbIntersectionObserver.observe(w);
  }
  scheduleThumbScaleSync();
}

function renderElementsInto(container, slide, st, interactive, { isThumbnail = false } = {}) {
  container.replaceChildren();
  container.style.background = slide.background || '#FFFFFF';
  const w = st.widthPt || 960;
  const h = st.heightPt || 540;
  container.style.aspectRatio = `${w} / ${h}`;

  for (const el of slide.elements) {
    const node = document.createElement('div');
    const classes = ['qp-el'];
    if (interactive && st.selectedElementId === el.id) classes.push('selected');
    if (el.readonly) classes.push('is-readonly');
    if (el.kind === 'unsupported') classes.push('qp-el-unsupported');
    node.className = classes.join(' ');
    node.dataset.elId = el.id;
    node.dataset.elKind = el.kind || 'text';
    node.style.left = `${(el.x / w) * 100}%`;
    node.style.top = `${(el.y / h) * 100}%`;
    node.style.width = `${(el.w / w) * 100}%`;
    node.style.height = `${(el.h / h) * 100}%`;
    if (el.kind === 'ellipse') node.style.borderRadius = '50%';
    if (el.fill && el.fill !== 'transparent') node.style.background = el.fill;
    if (el.stroke && el.stroke !== 'transparent') node.style.border = `2px solid ${el.stroke}`;

    if (el.kind === 'image' && el.imageDataUrl) {
      const img = document.createElement('img');
      img.alt = '';
      if (isThumbnail) {
        img.decoding = 'async';
        img.loading = 'lazy';
        img.fetchPriority = 'low';
        if (el.imageDataUrl.length > THUMB_DOWNSAMPLE_THRESHOLD) {
          const src = el.imageDataUrl;
          getDownsampledThumbUrl(src).then((thumbUrl) => {
            if (img.isConnected) img.src = thumbUrl;
          });
        } else {
          img.src = el.imageDataUrl;
        }
      } else {
        img.src = el.imageDataUrl;
      }
      node.appendChild(img);
    } else if (el.kind === 'table' && Array.isArray(el.rows)) {
      const wrap = document.createElement('div');
      wrap.className = 'qp-el-table-wrap';
      const tbl = document.createElement('table');
      tbl.className = 'qp-el-table';
      const tbody = document.createElement('tbody');
      for (const row of el.rows) {
        const tr = document.createElement('tr');
        for (const cell of (Array.isArray(row) ? row : [])) {
          const td = document.createElement('td');
          td.textContent = String(cell || '');
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      node.appendChild(wrap);
    } else if (el.kind === 'unsupported') {
      node.textContent = el.placeholderLabel || '不支援的物件（無法編輯）';
    } else {
      const refW = container.clientWidth || parseFloat(container.style.width) || 800;
      node.style.fontSize = `${Math.max(10, Math.round((el.fontSize || 20) * refW / w))}px`;
      node.style.fontWeight = el.bold ? '700' : '400';
      node.style.fontStyle = el.italic ? 'italic' : 'normal';
      node.style.color = el.color || '#111827';
      node.style.textAlign = el.align || 'left';
      node.textContent = el.text || '';
    }

    if (interactive) {
      node.addEventListener('pointerdown', (e) => {
        if (node.isContentEditable) return;
        e.stopPropagation();
        // C5：selectElement 只切換 CSS class，絕不銷毀正在按住的節點
        core.selectElement(el.id);
        if (el.readonly) return;

        const rect = container.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = el.x;
        const origY = el.y;
        let nextX = origX;
        let nextY = origY;
        let moved = false;

        const onMove = (ev) => {
          const dx = ((ev.clientX - startX) / Math.max(1, rect.width)) * w;
          const dy = ((ev.clientY - startY) / Math.max(1, rect.height)) * h;
          if (!moved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
            moved = true;
            isDragging = true;
          }
          if (!moved) return;
          nextX = Math.round(Math.max(0, Math.min(w - 20, origX + dx)));
          nextY = Math.round(Math.max(0, Math.min(h - 20, origY + dy)));
          node.style.left = `${(nextX / w) * 100}%`;
          node.style.top = `${(nextY / h) * 100}%`;
        };
        const cleanup = (commit) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          isDragging = false;
          if (commit && moved && (nextX !== origX || nextY !== origY)) {
            core.updateElement(el.id, { x: nextX, y: nextY }, { recordUndo: true });
          } else if (moved) {
            renderAll();
          }
        };
        const onUp = () => cleanup(true);
        const onCancel = () => cleanup(false);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });

      if (!el.readonly && (el.kind === 'text' || el.kind === 'rect' || el.kind === 'ellipse')) {
        node.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          node.contentEditable = 'true';
          node.classList.add('editing');
          node.focus();
          const finish = () => {
            node.contentEditable = 'false';
            node.classList.remove('editing');
            node.removeEventListener('blur', finish);
            core.updateElement(el.id, { text: node.textContent || '' }, { recordUndo: true });
          };
          node.addEventListener('blur', finish);
        });
      }
    }

    container.appendChild(node);
  }
}

function renderActiveSlidePane() {
  const st = core.getState();
  const slide = core.getActiveSlide();
  if (!slide) return;
  if (bgColorIn && /^#[0-9a-fA-F]{6}$/.test(slide.background || '')) {
    bgColorIn.value = slide.background;
  }
  if (canvasEl) renderElementsInto(canvasEl, slide, st, true);
  if (notesEl && document.activeElement !== notesEl) notesEl.value = slide.notes || '';
  syncToolbarForSelection();
  syncStatusBar();
}

function renderAll() {
  const st = core.getState();
  const slide = core.getActiveSlide();
  if (!slide) return;

  if (fileNameInput && document.activeElement !== fileNameInput) {
    fileNameInput.value = st.fileName;
  }

  renderLossyBanner();
  renderThumbnails();
  renderActiveSlidePane();
}

// Slideshow fullscreen
let presentIdx = 0;
function openSlideshow() {
  if (!presentOverlay || !presentStage) return;
  presentIdx = core.getState().activeSlideIndex;
  presentOverlay.classList.add('open');
  renderPresentSlide();
}
function renderPresentSlide() {
  const st = core.getState();
  presentIdx = Math.max(0, Math.min(st.slides.length - 1, presentIdx));
  renderElementsInto(presentStage, st.slides[presentIdx], st, false);
  if (presentCounter) presentCounter.textContent = `${presentIdx + 1} / ${st.slides.length}`;
}
function closeSlideshow() {
  if (presentOverlay) presentOverlay.classList.remove('open');
}

function openSaveAsDialog({ forceLossyConfirm = false } = {}) {
  const existing = document.getElementById('qp-saveas-dialog');
  if (existing) existing.remove();
  const st = core.getState();
  const rawBase = cleanName(st.fileName || '未命名簡報').replace(/\.[^.]+$/, '') || '未命名簡報';
  const defaultBase = st.lossyImport && !/-quirified$/i.test(rawBase) ? `${rawBase}-quirified` : rawBase;
  const lossyLines = formatUnsupportedItems(st.unsupported);

  const overlay = document.createElement('div');
  overlay.id = 'qp-saveas-dialog';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.36);z-index:3500;display:flex;align-items:center;justify-content:center;padding:16px;';

  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border-radius:10px;padding:20px 22px;width:100%;max-width:440px;box-shadow:0 12px 36px rgba(0,0,0,0.22);color:#242424;';

  const titleEl = document.createElement('div');
  titleEl.style.cssText = 'font-size:16px;font-weight:600;margin-bottom:14px;';
  titleEl.textContent = forceLossyConfirm ? '另存新檔（含未支援物件確認）' : '簡報另存新檔';

  const nameLbl = document.createElement('label');
  nameLbl.htmlFor = 'qp-saveas-name';
  nameLbl.style.cssText = 'display:block;font-size:12px;color:#605e5c;margin-bottom:4px;';
  nameLbl.textContent = '檔案名稱';

  // M2：檔名以 DOM property 賦值，杜絕 innerHTML 插值竄改與 XSS
  const nameInput = document.createElement('input');
  nameInput.id = 'qp-saveas-name';
  nameInput.type = 'text';
  nameInput.value = defaultBase;
  nameInput.style.cssText = 'width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:12px;';

  const fmtLbl = document.createElement('label');
  fmtLbl.htmlFor = 'qp-saveas-fmt';
  fmtLbl.style.cssText = 'display:block;font-size:12px;color:#605e5c;margin-bottom:4px;';
  fmtLbl.textContent = '存檔格式';

  const fmtSel = document.createElement('select');
  fmtSel.id = 'qp-saveas-fmt';
  fmtSel.style.cssText = 'width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:10px;background:#fff;';
  const opts = [
    ['pptx', 'Slides 簡報 (.pptx) — 文字、基本圖形、圖片、表格唯讀投影、超連結與備忘稿'],
    ['html', '獨立網頁簡報 (.html) — 離線可放映'],
    ['md', 'Markdown 大綱 (.md) — 僅文字與講者備忘稿'],
    ['pdf', 'PDF 列印輸出 (.pdf) — 透過瀏覽器列印另存 PDF'],
  ];
  for (const [val, label] of opts) {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = label;
    fmtSel.appendChild(o);
  }

  const hintBox = document.createElement('div');
  hintBox.id = 'qp-saveas-note';
  hintBox.style.cssText = 'font-size:12px;line-height:1.5;color:#605e5c;background:#f3f2f1;border-radius:6px;padding:8px 10px;margin-bottom:12px;';

  let ackCheckbox = null;
  let lossyBox = null;
  if (st.lossyImport && lossyLines.length > 0) {
    lossyBox = document.createElement('div');
    lossyBox.id = 'qp-saveas-lossy-box';
    lossyBox.style.cssText = 'font-size:12px;line-height:1.55;color:#92400e;background:#fffbeb;border:1px solid #f59e0b;border-radius:6px;padding:10px 12px;margin-bottom:12px;';
    const warnTitle = document.createElement('strong');
    warnTitle.textContent = '以下未支援項目另存為 .pptx 後可能遺失或降級（預設新檔名已加 -quirified，不會覆蓋原檔）：';
    const ul = document.createElement('ul');
    ul.style.cssText = 'margin:6px 0 8px 18px;padding:0;';
    for (const ln of lossyLines) {
      const li = document.createElement('li');
      li.textContent = ln;
      ul.appendChild(li);
    }
    const ackLabel = document.createElement('label');
    ackLabel.style.cssText = 'display:flex;align-items:flex-start;gap:6px;cursor:pointer;font-weight:600;color:#78350f;';
    ackCheckbox = document.createElement('input');
    ackCheckbox.id = 'qp-saveas-lossy-ack';
    ackCheckbox.type = 'checkbox';
    ackCheckbox.style.marginTop = '2px';
    const ackText = document.createElement('span');
    ackText.textContent = '我已確認上述將遺失或降級之項目，仍要另存為新檔';
    ackLabel.append(ackCheckbox, ackText);
    lossyBox.append(warnTitle, ul, ackLabel);
  }

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.id = 'qp-saveas-cancel';
  cancelBtn.style.cssText = 'padding:7px 14px;border-radius:6px;border:1px solid #c8c6c4;background:#fff;color:#242424;cursor:pointer;font-size:13px;';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.id = 'qp-saveas-ok';
  okBtn.style.cssText = 'padding:7px 16px;border-radius:6px;border:none;background:#c43e1c;color:#fff;cursor:pointer;font-size:13px;font-weight:600;';
  okBtn.textContent = '下載存檔';
  actions.append(cancelBtn, okBtn);

  card.append(titleEl, nameLbl, nameInput, fmtLbl, fmtSel, hintBox);
  if (lossyBox) card.appendChild(lossyBox);
  card.appendChild(actions);
  overlay.appendChild(card);

  const syncFormatState = () => {
    const fmt = fmtSel.value;
    const isPdf = fmt === 'pdf';
    nameInput.disabled = isPdf;
    nameInput.style.background = isPdf ? '#f3f2f1' : '#ffffff';
    if (isPdf) {
      hintBox.textContent = 'PDF 輸出將呼叫瀏覽器列印視窗，請在目的地選擇「另存為 PDF」（僅列印目前投影片舞台，檔名由列印視窗指定）。';
      okBtn.textContent = '開啟列印視窗';
    } else if (fmt === 'pptx') {
      hintBox.textContent = '將產生含母片、版面配置、佈景主題、表格唯讀投影、超連結與講者備忘稿之 .pptx 檔案。';
      okBtn.textContent = '下載存檔';
    } else if (fmt === 'html') {
      hintBox.textContent = '產生單一離線 HTML5 簡報檔，任何瀏覽器皆可以方向鍵放映。';
      okBtn.textContent = '下載存檔';
    } else {
      hintBox.textContent = '僅匯出各頁文字與講者備忘稿（不含圖片、座標與造型）。';
      okBtn.textContent = '下載存檔';
    }
    if (lossyBox) {
      lossyBox.style.display = fmt === 'pptx' ? 'block' : 'none';
    }
  };
  fmtSel.addEventListener('change', syncFormatState);
  syncFormatState();

  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  cancelBtn.addEventListener('click', () => overlay.remove());
  okBtn.addEventListener('click', () => {
    const fmt = fmtSel.value;
    if (fmt === 'pptx' && st.lossyImport && ackCheckbox && !ackCheckbox.checked) {
      showToast('請先勾選確認「未支援項目可能遺失」再下載 .pptx');
      ackCheckbox.focus();
      return;
    }
    const outBase = cleanName(nameInput.value || defaultBase).replace(/\.[^.]+$/, '') || defaultBase;
    overlay.remove();
    if (fmt === 'pptx') {
      downloadBlob(exportPptxBytes(core), `${outBase}.pptx`, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
      core.state.dirty = false;
      syncStatusBar();
    } else if (fmt === 'html') {
      downloadBlob(new TextEncoder().encode(exportSlidesHtml(core)), `${outBase}.html`, 'text/html;charset=utf-8');
    } else if (fmt === 'md') {
      downloadBlob(new TextEncoder().encode(exportSlidesMarkdown(core)), `${outBase}.md`, 'text/markdown;charset=utf-8');
    } else if (fmt === 'pdf') {
      window.print();
      return;
    }
    showToast(`已另存為 ${outBase}.${fmt}`);
  });
  document.body.appendChild(overlay);
  if (!nameInput.disabled) nameInput.focus();
}

function validatePptxFile(name, byteLength) {
  const norm = cleanName(name);
  if (!SLIDE_EXT_RE.test(norm)) {
    return { ok: false, msg: `不支援的簡報副檔名（${norm || '未命名'}），目前僅支援 .pptx。` };
  }
  if (!byteLength || byteLength <= 0) {
    return { ok: false, msg: '所選檔案內容為空（0 位元組），無法開啟。' };
  }
  if (byteLength > MAX_FILE_BYTES) {
    return { ok: false, msg: `檔案超過 ${Math.round(MAX_FILE_BYTES / (1024 * 1024))} MB 上限，無法開啟。` };
  }
  return { ok: true, norm };
}

/**
 * 路線二（按需 Wasm 分塊）的**能力閘門**：分塊資產（vendor/pkg-pptx/）尚未發佈，且
 * 部署端目前沒有抓取分塊的步驟（PM 另開 fetch 閘門卡），所以預設**不發**那個必然 404
 * 的探測請求。理由不是潔癖：實測（本卡 experiments 量測）動態 import／GET／HEAD 三種
 * 探測方式在 Chrome 一律留下 1 則「Failed to load resource: 404」console error——也就是
 * 用戶每次開 .pptx 都會吃一次無意義的網路往返＋一條 console 錯誤，並會把本站既有的
 * 「零 console 錯誤」閘門（hf_slides_thumb_probe T7）打成紅燈。探測方式無解（HEAD 也報），
 * 唯一零噪音的做法就是「資產沒部署就根本不打那個請求」。
 *
 * 啟用契約（交給 fetch 閘門卡承接）：部署端把分塊放進 vendor/pkg-pptx/ 的**同時**，於
 * 頁面設定 `window.QUIRE_WASM_CHUNKS = { pptx: true }`（或由 fetch 閘門產出的開檔旗標
 * 注入）。旗標為真而分塊實際缺件時，adapter 照舊誠實降級／非法檔誠實拋錯，語義不變。
 * 口徑：降級可用、分塊待部署。
 */
function pptxChunksEnabled() {
  try {
    return Boolean(typeof window !== 'undefined' && window.QUIRE_WASM_CHUNKS
      && window.QUIRE_WASM_CHUNKS.pptx);
  } catch { return false; }
}

async function openPptxFile(bytes, name) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const v = validatePptxFile(name || 'presentation.pptx', u8.byteLength);
  if (!v.ok) {
    showToast(`開檔失敗：${v.msg}`);
    return false;
  }
  try {
    // 分塊在能力閘門放行時才試；未部署（預設態）回傳 null → `||` 落回既有 JS 解析器。
    const doc = (pptxChunksEnabled() && (await pptxWasmMod.tryImportPptxViaWasm?.(u8, v.norm))) || (await importPptxBytes(u8, v.norm));
    core.loadPresentation(doc);
    if (doc.lossyImport) {
      const summary = formatUnsupportedItems(doc.unsupported).join('；');
      showToast(`已以唯讀降級模式開啟 ${v.norm}（${summary}）`);
    } else {
      showToast(`已開啟 ${v.norm}（共 ${doc.slides.length} 張投影片）`);
    }
    // zipWarnings 偵測到了就必須上報（半截誠實管線補齊）：中央目錄與本地標頭
    // 不一致等異常即便已按中央目錄處理，也要讓使用者知道檔案本身不健康。
    if (Array.isArray(doc.zipWarnings) && doc.zipWarnings.length > 0) {
      showToast(`ZIP 結構警告 ${doc.zipWarnings.length} 則：${doc.zipWarnings[0]}`);
    }
    if (typeof recordOpen === 'function') {
      try { await recordOpen(v.norm, u8); } catch {}
    }
    return true;
  } catch (err) {
    showToast(`開檔失敗：${err?.message || err}`);
    return false;
  }
}

function handleCommand(cmdId, payload = null, req = 'live') {
  if (cmdId === 'file.new') {
    core.loadPresentation(createBlankPresentation());
    showToast('已建立空白簡報');
  } else if (cmdId === 'file.open') {
    filePick?.click();
  } else if (cmdId === 'file.savePptx') {
    if (core.getState().lossyImport) {
      openSaveAsDialog({ forceLossyConfirm: true });
      return core.onCommand(cmdId, { redirectedToSaveAs: true }, req);
    }
    const outName = cleanName(core.getState().fileName || '未命名簡報').replace(/\.pptx$/i, '') + '.pptx';
    const bytes = exportPptxBytes(core);
    core.state.dirty = false;
    if (typeof recentStore?.recordOpen === 'function') {
      void recentStore.recordOpen(outName, bytes).catch(() => {});
    }
    syncStatusBar(); // v14 merge 裁決：取 ours syncStatusBar 因 hotfix #3.1 避免存檔重建全量縮圖與畫布
    showToast(`已儲存「${outName}」至本機 IndexedDB（下載請點「另存新檔」）`); // v14 merge 裁決：取 theirs 提示因 v14 Ctrl+S 改存本機而非下載
  } else if (cmdId === 'file.saveAs') {
    openSaveAsDialog();
  } else if (cmdId === 'slide.add') {
    core.addSlide();
  } else if (cmdId === 'slide.duplicate') {
    core.duplicateSlide();
  } else if (cmdId === 'slide.delete') {
    if (!core.deleteSlide()) showToast('至少須保留 1 張投影片');
  } else if (cmdId === 'slide.moveUp') {
    core.moveSlide(core.getState().activeSlideIndex, -1);
  } else if (cmdId === 'slide.moveDown') {
    core.moveSlide(core.getState().activeSlideIndex, 1);
  } else if (cmdId === 'insert.text') {
    core.addElement({ kind: 'text', x: 140, y: 180, w: 420, h: 90, text: '雙擊編輯文字內容' });
  } else if (cmdId === 'insert.rect') {
    core.addElement({ kind: 'rect', x: 220, y: 180, w: 220, h: 120, fill: '#FDF0EC', stroke: '#C43E1C' });
  } else if (cmdId === 'insert.ellipse') {
    core.addElement({ kind: 'ellipse', x: 300, y: 180, w: 160, h: 160, fill: '#E8F2FC', stroke: '#185ABD' });
  } else if (cmdId === 'insert.image') {
    imgPick?.click();
  } else if (cmdId === 'element.bold') {
    const sel = core.getSelectedElement();
    if (sel && !sel.readonly) core.updateElement(sel.id, { bold: !sel.bold });
  } else if (cmdId === 'element.italic') {
    const sel = core.getSelectedElement();
    if (sel && !sel.readonly) core.updateElement(sel.id, { italic: !sel.italic });
  } else if (cmdId === 'element.delete') {
    core.deleteElement();
  } else if (cmdId === 'element.copy') {
    const res = core.copyElement();
    if (!res.ok) {
      showToast(res.reason === 'readonly' ? '唯讀物件無法複製' : '請先選取要複製的簡報物件');
      return core.onCommand(cmdId, { ok: false, reason: res.reason }, req);
    }
    showToast('已複製物件至剪貼簿');
  } else if (cmdId === 'element.cut') {
    const res = core.cutElement();
    if (!res.ok) {
      showToast(res.reason === 'readonly' ? '唯讀物件無法剪下' : '請先選取要剪下的簡報物件');
      return core.onCommand(cmdId, { ok: false, reason: res.reason }, req);
    }
    showToast('已剪下物件至剪貼簿');
  } else if (cmdId === 'element.paste') {
    const res = core.pasteElement(lastCanvasClickPt);
    if (!res.ok) {
      showToast('剪貼簿目前沒有可貼上的簡報物件，請先複製或剪下物件');
      return core.onCommand(cmdId, { ok: false, reason: res.reason }, req);
    }
    showToast('已貼上簡報物件');
  } else if (cmdId === 'element.fontGrow' || cmdId === 'element.fontShrink') {
    // v7（H1 修復）：原選單掛這兩個指令但 handleCommand / KNOWN_COMMANDS 都不認得
    // → 被 core.onCommand 靜默降標 pending:shell，點擊畫面零反應（假成功）。
    // 真實欄位是 el.fontSize（renderElementsInto 與匯出都吃它），故在此落地實作。
    const sel = core.getSelectedElement();
    if (!sel || sel.readonly) { showToast('此物件不支援調整字級'); return false; }
    const cur = sel.fontSize || 20;
    const next = cmdId === 'element.fontGrow' ? Math.min(96, cur + 2) : Math.max(8, cur - 2);
    if (next === cur) { showToast(next === 8 ? '已達最小字級' : '已達最大字級'); return false; }
    core.updateElement(sel.id, { fontSize: next });
  } else if (cmdId === 'tab.switch' && payload) {
    document.querySelectorAll('.qp-tab-btn[data-tab]').forEach((b) => {
      const on = b.dataset.tab === payload;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.qp-panel').forEach((p) => p.classList.toggle('active', p.id === payload));
    // t_00bdaf2b：切到「設計」頁籤才載入模板圖庫（含 template-registry）；失敗必報 toast。
    if (payload === 'qp-tab-design') void ensureSlidesDesignToolsWithToast();
  } else if (cmdId === 'design.openMarket') {
    if (new URLSearchParams(window.location.search).get('embed') === '1') {
      showToast('嵌入模式不允許跳離編輯器，請由宿主頁面呼叫 loadTemplate 切換模板');
      return core.onCommand(cmdId, { blockedInEmbed: true }, req);
    }
    window.location.href = './templates.html?app=slides';
  } else if (cmdId === 'design.theme' && payload) {
    core.applyTheme(payload);
    if (themeSel) themeSel.value = payload;
    showToast('已套用佈景主題');
  } else if (cmdId === 'view.presentFromStart') {
    core.goToSlide(0);
    openSlideshow();
  } else if (cmdId === 'view.toggleNotes') {
    const nw = document.getElementById('qp-notes-wrap');
    if (nw) nw.hidden = !nw.hidden;
  } else if (cmdId === 'element.alignLeft' || cmdId === 'element.alignCenter' || cmdId === 'element.alignRight') {
    const sel = core.getSelectedElement();
    if (!sel || sel.readonly || sel.kind === 'image') { showToast('請先選取文字物件'); return false; }
    const alignVal = cmdId === 'element.alignLeft' ? 'left' : cmdId === 'element.alignRight' ? 'right' : 'center';
    core.updateElement(sel.id, { align: alignVal });
  } else if (cmdId === 'element.align') {
    const sel = core.getSelectedElement();
    if (!sel || sel.readonly || sel.kind === 'image') { showToast('此物件不支援文字對齊'); return false; }
    // 選單項是「置中」，同指令再點回到左對齊（可切換）。
    core.updateElement(sel.id, { align: (sel.align === 'center') ? 'left' : 'center' });
  } else if (cmdId === 'element.bringForward' || cmdId === 'element.sendBackward') {
    const sel = core.getSelectedElement();
    if (!sel) return false;
    const ok = core.nudgeElementZOrder(sel.id, cmdId === 'element.bringForward' ? 1 : -1);
    if (!ok) showToast(cmdId === 'element.bringForward' ? '已在最上層' : '已在最下層');
  } else if (cmdId === 'edit.undo') {
    core.undo();
  } else if (cmdId === 'edit.redo') {
    core.redo();
  } else if (cmdId === 'view.present') {
    openSlideshow();
  }
  return core.onCommand(cmdId, payload, req);
}

// Wire DOM events（C5：選取不重建 DOM；切頁分流不重建縮圖；單頁編輯差異節流重繪）
core.subscribe((type) => {
  if (type === 'selection:change') {
    syncSelectionUI();
    return;
  }
  if (type === 'notes:change') {
    syncStatusBar();
    return;
  }
  if (type === 'slide:change') {
    if (!syncActiveThumb()) renderThumbnails();
    renderActiveSlidePane();
    return;
  }
  if (isDragging) {
    scheduleDirtyThumbRefresh([core.getState().activeSlideIndex]);
    syncStatusBar();
    return;
  }
  if (type === 'slides:mutated') {
    const st = core.getState();
    const structKey = computeThumbStructureKey(st);
    if (thumbsEl && structKey === lastThumbStructureKey && thumbsEl.children.length === st.slides.length) {
      const changed = [];
      for (let i = 0; i < st.slides.length; i += 1) {
        const wrap = thumbsEl.children[i];
        const slide = st.slides[i];
        const bg = slide.background || '#FFFFFF';
        if (wrap.dataset.hydrated === '1' || i === st.activeSlideIndex) {
          const sig = computeSlideSig(slide);
          if (wrap.dataset.slideSig !== sig) changed.push(i);
        } else if (wrap.dataset.slideBg !== bg) {
          changed.push(i);
        }
      }
      if (fileNameInput && document.activeElement !== fileNameInput) {
        fileNameInput.value = st.fileName;
      }
      renderLossyBanner();
      syncActiveThumb();
      if (changed.length > 0) scheduleDirtyThumbRefresh(changed);
      renderActiveSlidePane();
      return;
    }
  }
  renderAll();
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cmd]');
  if (!btn) return;
  const cmd = btn.getAttribute('data-cmd');
  const req = btn.getAttribute('data-requirement') || 'live';
  if (req.startsWith('pending:')) {
    showToast(`${btn.getAttribute('aria-label') || '此功能'} 規劃於下一階段實作`);
    return;
  }
  const payload = btn.dataset.tab || btn.dataset.themeId || null;
  handleCommand(cmd, payload, req);
});

let lastCanvasClickPt = null;
canvasEl?.addEventListener('pointerdown', (e) => {
  if (e.target === canvasEl) {
    const rect = canvasEl.getBoundingClientRect();
    const st = core.getState();
    if (rect.width > 0 && rect.height > 0) {
      lastCanvasClickPt = {
        x: Math.round(((e.clientX - rect.left) / rect.width) * st.widthPt),
        y: Math.round(((e.clientY - rect.top) / rect.height) * st.heightPt),
      };
    }
    core.selectElement(null);
  }
});

fileNameInput?.addEventListener('change', () => {
  core.state.fileName = cleanName(fileNameInput.value) || '未命名簡報.pptx';
  core.state.dirty = true;
  syncStatusBar();
});

notesEl?.addEventListener('input', () => {
  core.setSlideNotes(notesEl.value);
});

themeSel?.addEventListener('change', () => {
  if (themeSel.value) core.applyTheme(themeSel.value);
});

fontSizeSel?.addEventListener('change', () => {
  const sel = core.getSelectedElement();
  if (sel && !sel.readonly) core.updateElement(sel.id, { fontSize: Number(fontSizeSel.value) || 20 });
});

textColorIn?.addEventListener('input', () => {
  const sel = core.getSelectedElement();
  if (sel && !sel.readonly) core.updateElement(sel.id, { color: textColorIn.value }, { recordUndo: false });
});
textColorIn?.addEventListener('change', () => {
  const sel = core.getSelectedElement();
  if (sel && !sel.readonly) core.updateElement(sel.id, { color: textColorIn.value }, { recordUndo: true });
});

fillColorIn?.addEventListener('input', () => {
  const sel = core.getSelectedElement();
  if (sel && !sel.readonly) core.updateElement(sel.id, { fill: fillColorIn.value }, { recordUndo: false });
});
fillColorIn?.addEventListener('change', () => {
  const sel = core.getSelectedElement();
  if (sel && !sel.readonly) core.updateElement(sel.id, { fill: fillColorIn.value }, { recordUndo: true });
});

bgColorIn?.addEventListener('change', () => {
  core.setSlideBackground(bgColorIn.value);
});

filePick?.addEventListener('change', async () => {
  const f = filePick.files?.[0];
  filePick.value = '';
  if (!f) return;
  const v = validatePptxFile(f.name, f.size);
  if (!v.ok) {
    showToast(`開檔失敗：${v.msg}`);
    return;
  }
  const buf = new Uint8Array(await f.arrayBuffer());
  await openPptxFile(buf, f.name);
});

imgPick?.addEventListener('change', async () => {
  const f = imgPick.files?.[0];
  imgPick.value = '';
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    core.addElement({ kind: 'image', x: 240, y: 120, w: 360, h: 240, imageDataUrl: String(reader.result || '') });
  };
  reader.readAsDataURL(f);
});

// 拖放開檔（與起始頁同口徑，阻擋瀏覽器預設下載／跳頁）
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  const v = validatePptxFile(f.name, f.size);
  if (!v.ok) {
    showToast(`開檔失敗：${v.msg}`);
    return;
  }
  const buf = new Uint8Array(await f.arrayBuffer());
  await openPptxFile(buf, f.name);
});

// 離頁未儲存提醒（紅線：不得弱化）
window.addEventListener('beforeunload', (e) => {
  if (core.getState().dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

document.getElementById('qp-present-prev')?.addEventListener('click', () => { presentIdx--; renderPresentSlide(); });
document.getElementById('qp-present-next')?.addEventListener('click', () => { presentIdx++; renderPresentSlide(); });
document.getElementById('qp-present-close')?.addEventListener('click', closeSlideshow);

window.addEventListener('keydown', (e) => {
  if (presentOverlay?.classList.contains('open')) {
    if (e.key === 'Escape') { closeSlideshow(); return; }
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); presentIdx++; renderPresentSlide(); return; }
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); presentIdx--; renderPresentSlide(); return; }
    return;
  }
  const tag = (document.activeElement?.tagName || '').toLowerCase();
  const editing = tag === 'input' || tag === 'textarea' || document.activeElement?.isContentEditable;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === 's') {
    e.preventDefault();
    handleCommand(e.shiftKey ? 'file.saveAs' : 'file.savePptx');
  } else if (ctrl && e.key.toLowerCase() === 'z' && !editing) {
    e.preventDefault();
    handleCommand(e.shiftKey ? 'edit.redo' : 'edit.undo');
  } else if (ctrl && e.key.toLowerCase() === 'c' && !editing && core.getSelectedElement()) {
    e.preventDefault();
    handleCommand('element.copy');
  } else if (ctrl && e.key.toLowerCase() === 'x' && !editing && core.getSelectedElement()) {
    e.preventDefault();
    handleCommand('element.cut');
  } else if (ctrl && e.key.toLowerCase() === 'v' && !editing && core.hasClipboard()) {
    e.preventDefault();
    handleCommand('element.paste');
  } else if (e.key === 'F5') {
    e.preventDefault();
    openSlideshow();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && !editing && core.getSelectedElement()) {
    e.preventDefault();
    core.deleteElement();
  }
});

let resizeCanvasRaf = 0;
window.addEventListener('resize', () => {
  if (isDragging || resizeCanvasRaf) return;
  const run = () => {
    resizeCanvasRaf = 0;
    if (isDragging) return;
    const st = core.getState();
    const slide = core.getActiveSlide();
    if (slide && canvasEl) renderElementsInto(canvasEl, slide, st, true);
  };
  if (typeof requestAnimationFrame === 'function') {
    resizeCanvasRaf = requestAnimationFrame(run);
  } else {
    run();
  }
});

window.QSlidesShell = {
  core,
  onCommand: handleCommand,
  openFile: openPptxFile,
  exportPptx: () => exportPptxBytes(core),
  openSaveAsDialog,
  openSlideshow,
};

// Bootstrap: ?pending=<token> > ?sample=1 > 空白簡報（失敗必補 renderAll，不留空畫布）

// M1 修復：右鍵選單的 off/esc 監聽必須在關閉時**成對移除**（原本 off/esc 只在
// 自己觸發時移除自己、另一條留著；而點選單項目或程式呼叫關閉時兩條全洩漏）。
// 用一個模組層回呼集中收尾，所有關閉路徑（含 closeFloatingMenus 語義）都走它。
let _ctxCleanup = null;

function closeSlidesContextMenu() {
  document.getElementById('qp-ctx-wrap')?.remove();
  if (_ctxCleanup) { const fn = _ctxCleanup; _ctxCleanup = null; fn(); }
}

function openSlidesContextMenu(clientX, clientY, mode, targetElId = null) {
  closeSlidesContextMenu();
  const st = core.getState();
  const wrap = document.createElement('div');
  wrap.id = 'qp-ctx-wrap';
  wrap.className = 'qp-ctx-wrap';

  // 注意作用域：这两个值同時被「迷你格式列」與下方主選單使用，必須宣告在此
  // （宣告在 if 內会让 thumb／canvas 模式取用时 ReferenceError）。
  const targetEl = mode === 'element' && targetElId
    ? (st.slides[st.activeSlideIndex]?.elements || []).find((x) => x.id === targetElId)
    : null;
  const canStyleText = !!targetEl && !targetEl.readonly && targetEl.kind !== 'image';

  if (mode === 'element' && targetElId) {
    if (st.selectedElementId !== targetElId) {
      core.selectElement(targetElId);
    }
    const mini = document.createElement('div');
    mini.className = 'qp-ctx-mini';
    // H6 修復（誠實紅線）：原本對 readonly 佔位框、圖片都照樣掛全部格式鈕，點了被
    // core.updateElement 靜默擋掉、畫面零反應。改依「該物件真的吃這個屬性」決定掛不掛。
    // 底線 U 直接**移除**：qslides-core 資料模型、renderElementsInto 與 .pptx 匯出
    // 三者都不支援 underline，掛上去就是假鈕（比不掛更糟）。
    const mBtns = [];
    if (canStyleText) {
      mBtns.push(
        { label: 'B', style: 'font-weight:700;', title: '粗體', run: () => handleCommand('element.bold', null, 'live') },
        { label: 'I', style: 'font-style:italic;', title: '斜體', run: () => handleCommand('element.italic', null, 'live') },
        { label: 'A+', title: '放大字級', run: () => handleCommand('element.fontGrow', null, 'live') },
        { label: 'A-', title: '縮小字級', run: () => handleCommand('element.fontShrink', null, 'live') },
        { label: '置中', title: '文字置中', run: () => handleCommand('element.align', 'center', 'live') },
      );
    }
    for (const mb of mBtns) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = mb.label;
      b.title = mb.title;
      if (mb.style) b.style.cssText = mb.style;
      b.addEventListener('click', () => { closeSlidesContextMenu(); mb.run(); });
      mini.appendChild(b);
    }
    wrap.appendChild(mini);
  }

  const menu = document.createElement('div');
  menu.className = 'qp-ctx-menu';
  menu.setAttribute('role', 'menu');

  // H6 修復：唯讀／圖片物件只掛「真的會生效」的項，避免靜默失敗的假成功。
  const elMenu = [{ label: '新增文字方塊', run: () => handleCommand('insert.text', null, 'live') }];
  if (canStyleText) {
    elMenu.unshift({ label: '編輯文字', run: () => {
      const elNode = canvasEl?.querySelector(`.qp-el[data-el-id="${targetElId}"]`);
      elNode?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    }});
  }
  elMenu.push({ sep: true },
    { label: '上移一層', run: () => handleCommand('element.bringForward', null, 'live') },
    { label: '下移一層', run: () => handleCommand('element.sendBackward', null, 'live') });
  if (!targetEl || !targetEl.readonly) {
    elMenu.push({ sep: true }, { label: '刪除物件', sc: 'Delete', run: () => handleCommand('element.delete', null, 'live') });
  }
  const items = mode === 'element' ? elMenu : mode === 'thumb' ? [
    { label: '新增投影片', run: () => handleCommand('slide.add', null, 'live') },
    { label: '複製投影片', run: () => handleCommand('slide.duplicate', null, 'live') },
    { sep: true },
    { label: '上移投影片', run: () => handleCommand('slide.moveUp', null, 'live') },
    { label: '下移投影片', run: () => handleCommand('slide.moveDown', null, 'live') },
    { sep: true },
    { label: '刪除投影片', run: () => handleCommand('slide.delete', null, 'live') },
  ] : [
    { label: '新增文字方塊', run: () => handleCommand('insert.text', null, 'live') },
    { label: '插入矩形', run: () => handleCommand('insert.rect', null, 'live') },
    { label: '插入圓形', run: () => handleCommand('insert.ellipse', null, 'live') },
    { sep: true },
    { label: '新增投影片', run: () => handleCommand('slide.add', null, 'live') },
    { label: '複製投影片', run: () => handleCommand('slide.duplicate', null, 'live') },
    { label: '刪除投影片', run: () => handleCommand('slide.delete', null, 'live') },
    { sep: true },
    { label: '從目前投影片放映', sc: 'F5', run: () => handleCommand('view.present', null, 'live') },
  ];

  for (const it of items) {
    if (it.sep) {
      const sep = document.createElement('div');
      sep.className = 'qp-ctx-sep';
      menu.appendChild(sep);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qp-ctx-item';
    b.setAttribute('role', 'menuitem');
    // M5：標籤與快捷鍵是模組內靜態常數，但 innerHTML 是 XSS 的常駐入口，
    // 一律改回結構化建節點（本檔另一處 querySelector 也補 CSS.escape）。
    const labelEl = document.createElement('span');
    labelEl.textContent = it.label;
    b.appendChild(labelEl);
    if (it.sc) {
      const scEl = document.createElement('span');
      scEl.style.cssText = 'font-size:11px;color:#797775;';
      scEl.textContent = it.sc;
      b.appendChild(scEl);
    }
    b.addEventListener('click', () => { closeSlidesContextMenu(); it.run(); });
    menu.appendChild(b);
  }

  wrap.appendChild(menu);
  document.body.appendChild(wrap);
  const wr = wrap.getBoundingClientRect();
  wrap.style.left = `${Math.min(clientX, Math.max(8, window.innerWidth - wr.width - 10))}px`;
  wrap.style.top = `${Math.min(clientY, Math.max(8, window.innerHeight - wr.height - 10))}px`;

  // M1 修復：延遲到 setTimeout(0) 才註冊 → 0ms 內關掉就會「先 remove（空轉）再 add」，
  // 兩條監聽永久殘留在 document 上。立即註冊；收尾統一交給 _ctxCleanup（見 close 函式）。
  const off = (ev) => { if (!wrap.contains(ev.target)) closeSlidesContextMenu(); };
  const esc = (ev) => { if (ev.key === 'Escape') closeSlidesContextMenu(); };
  document.addEventListener('pointerdown', off, true);
  document.addEventListener('keydown', esc, true);
  _ctxCleanup = () => {
    document.removeEventListener('pointerdown', off, true);
    document.removeEventListener('keydown', esc, true);
  };
}

canvasEl?.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const elNode = e.target?.closest ? e.target.closest('.qp-el') : null;
  if (elNode) {
    openSlidesContextMenu(e.clientX, e.clientY, 'element', elNode.getAttribute('data-el-id'));
  } else {
    openSlidesContextMenu(e.clientX, e.clientY, 'canvas', null);
  }
});

thumbsEl?.addEventListener('contextmenu', (e) => {
  const thumb = e.target?.closest ? e.target.closest('.qp-thumb') : null;
  if (!thumb) return;
  e.preventDefault();
  thumb.click();
  openSlidesContextMenu(e.clientX, e.clientY, 'thumb', null);
});

async function bootstrap() {
  if (themeSel && SLIDE_THEMES) {
    for (const t of SLIDE_THEMES) {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.name;
      themeSel.appendChild(opt);
    }
  }
  const params = new URLSearchParams(location.search);
  const pendingToken = params.get('pending');
  if (pendingToken) {
    try {
      const pending = await takePending(pendingToken);
      if (pending && pending.bytes) {
        const ok = await openPptxFile(new Uint8Array(pending.bytes), pending.name || 'presentation.pptx');
        if (ok) return;
      } else {
        showToast('暫存交接檔已逾時或已取用，已為您開啟空白簡報');
      }
    } catch (err) {
      showToast(`開檔失敗：${err?.message || err}`);
    }
    renderAll();
    return;
  }
  if (params.get('sample') === '1') {
    core.loadPresentation(createSamplePresentation());
    return;
  }
  renderAll();
}


function initMobileSlidesChrome() {
  const root = document.querySelector('.qp-root');
  if (!root || document.getElementById('qp-mobile-bar')) return;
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
  const buildFormatEditIcon = () => {
    if (typeof quireComponents.createQuireIconSvg === 'function') {
      const icon = quireComponents.createQuireIconSvg('quire-ico-format-edit', { width: 17, height: 17 });
      if (icon) return icon;
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '17');
    svg.setAttribute('height', '17');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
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
    return svg;
  };
  const updateDrawerBtn = (open) => {
    bottomDrawerBtn.textContent = '';
    bottomDrawerBtn.appendChild(chevronSvg(!open));
    const txt = document.createElement('span');
    txt.textContent = open ? '收合' : '工具列';
    bottomDrawerBtn.appendChild(txt);
    bottomDrawerBtn.setAttribute('aria-label', open ? '收合完整簡報工具列' : '展開完整簡報工具列');
  };

  const toggleDrawer = (force) => {
    const next = typeof force === 'boolean' ? force : !root.classList.contains('is-mobile-drawer-open');
    root.classList.toggle('is-mobile-drawer-open', next);
    topDrawerBtn.classList.toggle('is-active', next);
    bottomDrawerBtn.classList.toggle('is-active', next);
    updateDrawerBtn(next);
  };

  const qatRight = root.querySelector('.qp-qat-right') || root.querySelector('.qp-qat');
  const topDrawerBtn = document.createElement('button');
  topDrawerBtn.type = 'button';
  topDrawerBtn.id = 'qp-mobile-drawer-top';
  topDrawerBtn.className = 'qp-mobile-top-btn';
  topDrawerBtn.setAttribute('aria-label', '展開或收合簡報編輯工具列');
  topDrawerBtn.title = '展開或收合簡報編輯工具列';
  topDrawerBtn.appendChild(buildFormatEditIcon());
  topDrawerBtn.addEventListener('click', () => toggleDrawer());
  if (qatRight) qatRight.prepend(topDrawerBtn);

  const bar = document.createElement('div');
  bar.id = 'qp-mobile-bar';
  bar.className = 'qp-mobile-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '行動版簡報快速工具列');

  const mkSymbolIcon = (symId) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${symId}`);
    svg.appendChild(use);
    return svg;
  };

  for (const q of [
    { icon: 'qp-ico-textbox', label: '文字', aria: '新增文字方塊', run: () => handleCommand('insert.text', null, 'live') },
    { icon: 'qp-ico-rect', label: '矩形', aria: '插入矩形', run: () => handleCommand('insert.rect', null, 'live') },
    { icon: 'qp-ico-ellipse', label: '圓形', aria: '插入圓形', run: () => handleCommand('insert.ellipse', null, 'live') },
    { icon: 'qp-ico-picture', label: '圖片', aria: '插入圖片', run: () => handleCommand('insert.image', null, 'live') },
    { icon: 'qp-ico-new-slide', label: '新頁', aria: '新增投影片', run: () => handleCommand('slide.add', null, 'live') },
    { icon: 'qp-ico-delete', label: '刪除', aria: '刪除選取物件', run: () => handleCommand('element.delete', null, 'live') }, // v14 merge 裁決：取 ours qp-ico-delete 因 t_24c67e53 已拆分刪除物件與刪除投影片圖示
  ]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'qp-mbar-btn';
    b.setAttribute('aria-label', q.aria);
    b.title = q.aria;
    b.appendChild(mkSymbolIcon(q.icon));
    const sp = document.createElement('span');
    sp.textContent = q.label;
    b.appendChild(sp);
    b.addEventListener('click', () => q.run());
    bar.appendChild(b);
  }

  const spacer = document.createElement('div');
  spacer.className = 'qp-mbar-spacer';
  bar.appendChild(spacer);

  const bottomDrawerBtn = document.createElement('button');
  bottomDrawerBtn.type = 'button';
  bottomDrawerBtn.id = 'qp-mobile-drawer-btn';
  bottomDrawerBtn.className = 'qp-mbar-btn qp-mbar-drawer';
  bottomDrawerBtn.setAttribute('aria-label', '展開或收合完整簡報工具列');
  bottomDrawerBtn.addEventListener('click', () => toggleDrawer());
  updateDrawerBtn(false);
  bar.appendChild(bottomDrawerBtn);

  root.appendChild(bar);
}

async function applySlidesTemplate(tpl) {
  if (!tpl || !tpl.payload) return;
  const p = tpl.payload;
  const t = p.theme || {
    bg: (tpl.preview && tpl.preview.bg) || '#ffffff',
    accent: (tpl.preview && tpl.preview.accent) || '#c43e1c',
    text: (tpl.preview && tpl.preview.text) || '#1e293b',
    sub: '#475569',
  };
  const createSlideFn = slidesCoreMod.createBlankSlide;
  const slideDefs = Array.isArray(p.slides) && p.slides.length
    ? p.slides
    : [{ title: tpl.name, subtitle: tpl.description || '', notes: '' }];
  const builtSlides = slideDefs.map((s) => {
    const themeArg = {
      bg: t.bg || '#ffffff',
      accent: t.accent || '#c43e1c',
      titleColor: t.titleColor || t.text || '#111827',
      bodyColor: t.bodyColor || t.sub || '#475569',
    };
    const sl = createSlideFn(s.title || '', s.subtitle || '', themeArg);
    if (s.notes) sl.notes = String(s.notes);
    return sl;
  });
  core.loadPresentation({
    fileName: p.fileName || `${tpl.name}.pptx`,
    widthPt: 960,
    heightPt: 540,
    slides: builtSlides,
  });
  try {
    if (typeof slidesPptxMod.exportPptxBytes === 'function' && typeof recentStore.recordOpen === 'function') {
      const bytes = slidesPptxMod.exportPptxBytes(core);
      await recentStore.recordOpen(core.state.fileName, bytes);
    }
  } catch {
    // ignore storage quota errors on template snapshot
  }
  showToast(`已套用簡報模板「${tpl.name}」（共 ${builtSlides.length} 頁）`);
}

// t_00bdaf2b 開機載入面減重：設計頁圖庫（含 template-registry）延後到使用者真的
// 切到「設計」頁籤才載入；嵌入協定橋只在 ?embed=1 時載入。承載縮減與錯誤路徑
// 的完整理由見 js/deferred-loader.js 頂部註解。
deferred.defineDeferredModule('template-registry', () => import('./template-registry.js'));
deferred.defineDeferredModule('design-tools', () => import('./components/quire-template-gallery.js'));
deferred.defineDeferredModule('embed-bridge', () => import('./components/quire-embed-bridge.js'));

let slidesDesignToolsPromise = null;
function ensureSlidesDesignTools() {
  if (slidesDesignToolsPromise) return slidesDesignToolsPromise;
  slidesDesignToolsPromise = (async () => {
    const galleryMod = await deferred.loadDeferredModule('design-tools');
    galleryMod.registerQuireTemplateGallery?.();
    const host = document.getElementById('qp-design-template-gallery');
    if (host && !host.__qpTplBound) {
      host.__qpTplBound = true;
      host.addEventListener('quire-template-select', (ev) => {
        if (ev.detail && ev.detail.template) void applySlidesTemplate(ev.detail.template);
      });
    }
    return galleryMod;
  })();
  slidesDesignToolsPromise.catch(() => { slidesDesignToolsPromise = null; });
  return slidesDesignToolsPromise;
}

function ensureSlidesDesignToolsWithToast() {
  return ensureSlidesDesignTools().catch((err) => {
    if (typeof showToast === 'function') showToast(`模板圖庫載入失敗：${err && err.message ? err.message : String(err)}`);
    console.error('[QSlidesUI] 模板圖庫延遲載入失敗:', err);
  });
}

void quireComponents;
// 嵌入態標記必須同步生效（CSS 靠它收起側欄，晚一步就閃一下側欄），留在開機路徑。
const SLIDES_IS_EMBEDDED = quireComponents.markEmbeddedDocument();

async function checkPendingSlidesTemplate() {
  const params = new URLSearchParams(window.location.search);
  const tplId = params.get('tpl');
  if (!tplId) return;
  // 模板需要 template-registry（延遲模組）。失敗時把原因說出來，不靜默停在空白簡報。
  const registry = await deferred.loadDeferredModule('template-registry');
  const tpl = await registry.resolveTemplateById(tplId, recentStore);
  if (tpl && tpl.app === 'slides') {
    await applySlidesTemplate(tpl);
  }
}

/**
 * 嵌入協定橋：僅 ?embed=1 時載入並初始化。協定語義零改動（橋的實作一字未動），
 * 變的只有「非嵌入態不再於開機載入它」。載入失敗時派發安全事件＋擲出原因：
 * 宿主端有自己的逾時拒收，本殼不得讓嵌入態靜默半死。
 */
function initSlidesEmbedBridge() {
  if (!SLIDES_IS_EMBEDDED) return Promise.resolve(null);
  return deferred.loadDeferredModule('embed-bridge').then((bridgeMod) => {
    const slidesBridge = bridgeMod.initEmbedGuestBridge?.('slides', {
      loadFile: async (bytes, fileName) => {
        // 同 openPptxFile：嵌入協定開檔也先試分塊，null 則落回既有 JS 解析器。
        const deck = (await pptxWasmMod.tryImportPptxViaWasm?.(bytes, fileName || 'deck.pptx')) || (await slidesPptxMod.importPptxBytes(bytes, fileName || 'deck.pptx'));
        core.loadPresentation(deck);
      },
      loadTemplate: async (templateId) => {
        const registry = await deferred.loadDeferredModule('template-registry');
        const tpl = await registry.resolveTemplateById?.(templateId, recentStore);
        if (!tpl || tpl.app !== 'slides') throw new Error(`找不到 Slides 模板：${templateId}`);
        await applySlidesTemplate(tpl);
        return { templateId: tpl.id, fileName: tpl.payload?.fileName || `${tpl.name}.pptx`, slideCount: core.state.slides.length };
      },
      exportFile: async () => {
        const bytes = slidesPptxMod.exportPptxBytes(core);
        const fileName = core.state.fileName || 'presentation.pptx';
        return {
          bytes,
          fileName,
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        };
      },
      getState: () => ({
        app: 'slides',
        fileName: core.state.fileName || '未命名簡報.pptx',
        slideCount: Array.isArray(core.state.slides) ? core.state.slides.length : 0,
        dirty: !!core.state.dirty,
      }),
    });
    core.subscribe((type) => {
      if (type === 'slides:mutated' || type === 'notes:change') {
        slidesBridge?.emit?.('changed', {
          fileName: core.state.fileName || '',
          slideCount: Array.isArray(core.state.slides) ? core.state.slides.length : 0,
          dirty: Boolean(core.state.dirty),
        });
      }
    });
    return slidesBridge;
  }).catch((err) => {
    console.error('[QSlidesUI] 嵌入協定橋載入失敗，宿主協定將無法回應:', err);
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent('quire-embed-security-error', {
        detail: { code: 'BRIDGE_MODULE_LOAD_FAILED', message: err && err.message ? err.message : String(err), app: 'slides' },
      }));
    }
    throw err;
  });
}

initMobileSlidesChrome();
bootstrap().then(() => {
  checkPendingSlidesTemplate().catch((err) => {
    console.warn('[QSlidesUI] 模板載入失敗:', err);
    if (typeof showToast === 'function') {
      showToast(`模板「${new URLSearchParams(window.location.search).get('tpl')}」載入失敗：${err && err.message ? err.message : String(err)}`);
    }
  });
  void initSlidesEmbedBridge();
});
