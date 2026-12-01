/**
 * qslides-ui.js — Quire Slides (P1) DOM 綁定與互動層
 * 遵守 cache-skew 紅線：全站跨檔匯入一律使用命名空間匯入＋解構。
 */

import * as slidesCoreMod from './qslides-core.js';
import * as slidesPptxMod from './qslides-pptx.js';
import * as recentStore from './recent-store.js';

const { QSlidesCore, SLIDE_THEMES, createBlankPresentation, createSamplePresentation } = slidesCoreMod;
const { exportPptxBytes, exportSlidesHtml, exportSlidesMarkdown, importPptxBytes } = slidesPptxMod;
const { recordOpen, takePending } = recentStore;

const core = new QSlidesCore();

const thumbsEl = document.getElementById('qp-thumbs');
const canvasEl = document.getElementById('qp-canvas');
const notesEl = document.getElementById('qp-notes');
const fileNameInput = document.getElementById('qp-filename');
const statusLeftEl = document.getElementById('qp-status-left');
const statusRightEl = document.getElementById('qp-status-right');
const toastEl = document.getElementById('qp-toast');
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

let toastTimer = null;
function showToast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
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

function renderElementsInto(container, slide, st, interactive) {
  container.innerHTML = '';
  container.style.background = slide.background || '#FFFFFF';
  const w = st.widthPt || 960;
  const h = st.heightPt || 540;
  container.style.aspectRatio = `${w} / ${h}`;

  for (const el of slide.elements) {
    const node = document.createElement('div');
    node.className = 'qp-el' + (interactive && st.selectedElementId === el.id ? ' selected' : '');
    node.dataset.elId = el.id;
    node.style.left = `${(el.x / w) * 100}%`;
    node.style.top = `${(el.y / h) * 100}%`;
    node.style.width = `${(el.w / w) * 100}%`;
    node.style.height = `${(el.h / h) * 100}%`;
    if (el.kind === 'ellipse') node.style.borderRadius = '50%';
    if (el.fill && el.fill !== 'transparent') node.style.background = el.fill;
    if (el.stroke && el.stroke !== 'transparent') node.style.border = `2px solid ${el.stroke}`;

    if (el.kind === 'image' && el.imageDataUrl) {
      const img = document.createElement('img');
      img.src = el.imageDataUrl;
      img.alt = '';
      node.appendChild(img);
    } else {
      node.style.fontSize = `${Math.max(10, Math.round((el.fontSize || 20) * (container.clientWidth || 800) / w))}px`;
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
        core.selectElement(el.id);
        const rect = container.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = el.x;
        const origY = el.y;
        let moved = false;

        const onMove = (ev) => {
          const dx = ((ev.clientX - startX) / Math.max(1, rect.width)) * w;
          const dy = ((ev.clientY - startY) / Math.max(1, rect.height)) * h;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
          if (!moved) return;
          el.x = Math.round(Math.max(0, Math.min(w - 20, origX + dx)));
          el.y = Math.round(Math.max(0, Math.min(h - 20, origY + dy)));
          node.style.left = `${(el.x / w) * 100}%`;
          node.style.top = `${(el.y / h) * 100}%`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (moved) core.updateElement(el.id, { x: el.x, y: el.y }, { recordUndo: true });
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      if (el.kind === 'text' || el.kind === 'rect' || el.kind === 'ellipse') {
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

function renderAll() {
  const st = core.getState();
  const slide = core.getActiveSlide();
  if (!slide) return;

  if (fileNameInput && document.activeElement !== fileNameInput) {
    fileNameInput.value = st.fileName;
  }
  if (bgColorIn && /^#[0-9a-fA-F]{6}$/.test(slide.background || '')) {
    bgColorIn.value = slide.background;
  }

  // Left thumbnails
  if (thumbsEl) {
    thumbsEl.innerHTML = '';
    st.slides.forEach((s, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'qp-thumb' + (idx === st.activeSlideIndex ? ' active' : '');
      const num = document.createElement('div');
      num.className = 'qp-thumb-num';
      num.textContent = String(idx + 1);
      const box = document.createElement('div');
      box.className = 'qp-thumb-box';
      box.style.background = s.background || '#FFFFFF';
      const firstText = s.elements.find((e) => e.text)?.text || `投影片 ${idx + 1}`;
      box.textContent = firstText.slice(0, 48);
      wrap.append(num, box);
      wrap.addEventListener('click', () => core.goToSlide(idx));
      thumbsEl.appendChild(wrap);
    });
  }

  // Main stage
  if (canvasEl) renderElementsInto(canvasEl, slide, st, true);
  if (notesEl && document.activeElement !== notesEl) notesEl.value = slide.notes || '';

  const sel = core.getSelectedElement();
  if (sel && fontSizeSel && sel.fontSize) fontSizeSel.value = String(sel.fontSize);
  if (sel && textColorIn && /^#[0-9a-fA-F]{6}$/.test(sel.color || '')) textColorIn.value = sel.color;

  if (statusLeftEl) statusLeftEl.textContent = `投影片 ${st.activeSlideIndex + 1} / ${st.slides.length}（${Math.round(st.widthPt)}×${Math.round(st.heightPt)} pt）`;
  if (statusRightEl) statusRightEl.textContent = st.dirty ? '已修改（本機離線）' : '已就緒（本機離線）';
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

function openSaveAsDialog() {
  const existing = document.getElementById('qp-saveas-dialog');
  if (existing) existing.remove();
  const base = (core.getState().fileName || '未命名簡報').replace(/\.[^.]+$/, '');

  const overlay = document.createElement('div');
  overlay.id = 'qp-saveas-dialog';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.36);z-index:3500;display:flex;align-items:center;justify-content:center;padding:16px;';
  const card = document.createElement('div');
  card.style.cssText = 'background:#fff;border-radius:10px;padding:20px 22px;width:100%;max-width:400px;box-shadow:0 12px 36px rgba(0,0,0,0.22);color:#242424;';
  card.innerHTML = [
    '<div style="font-size:16px;font-weight:600;margin-bottom:14px;">簡報另存新檔</div>',
    '<label style="display:block;font-size:12px;color:#605e5c;margin-bottom:4px;">檔案名稱</label>',
    `<input id="qp-saveas-name" type="text" value="${base.replace(/"/g, '&quot;')}" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:12px;">`,
    '<label style="display:block;font-size:12px;color:#605e5c;margin-bottom:4px;">存檔格式</label>',
    '<select id="qp-saveas-fmt" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:16px;background:#fff;">',
    '  <option value="pptx">PowerPoint 簡報 (.pptx) — 標準 OOXML 多頁簡報</option>',
    '  <option value="html">獨立網頁簡報 (.html) — 離線可放映</option>',
    '  <option value="md">Markdown 大綱 (.md)</option>',
    '  <option value="pdf">PDF 列印輸出 (.pdf) — 透過瀏覽器另存 PDF</option>',
    '</select>',
    '<div style="display:flex;justify-content:flex-end;gap:8px;">',
    '  <button type="button" id="qp-saveas-cancel" style="padding:7px 14px;border-radius:6px;border:1px solid #c8c6c4;background:#fff;cursor:pointer;font-size:13px;">取消</button>',
    '  <button type="button" id="qp-saveas-ok" style="padding:7px 16px;border-radius:6px;border:none;background:#c43e1c;color:#fff;cursor:pointer;font-size:13px;font-weight:600;">下載存檔</button>',
    '</div>',
  ].join('');
  overlay.appendChild(card);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  card.querySelector('#qp-saveas-cancel').addEventListener('click', () => overlay.remove());
  card.querySelector('#qp-saveas-ok').addEventListener('click', () => {
    const outBase = (card.querySelector('#qp-saveas-name').value || '未命名簡報').trim().replace(/\.[^.]+$/, '') || '未命名簡報';
    const fmt = card.querySelector('#qp-saveas-fmt').value;
    overlay.remove();
    if (fmt === 'pptx') {
      downloadBlob(exportPptxBytes(core), `${outBase}.pptx`, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
      core.state.dirty = false;
      renderAll();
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
  card.querySelector('#qp-saveas-name').focus();
}

async function openPptxFile(bytes, name) {
  try {
    const doc = await importPptxBytes(bytes, name);
    core.loadPresentation(doc);
    showToast(`已開啟 ${name}（共 ${doc.slides.length} 張投影片）`);
    try { await recordOpen(name, bytes); } catch {}
  } catch (err) {
    showToast(`開檔失敗：${err?.message || err}`);
  }
}

function handleCommand(cmdId, payload = null, req = 'live') {
  if (cmdId === 'file.new') {
    core.loadPresentation(createBlankPresentation());
    showToast('已建立空白簡報');
  } else if (cmdId === 'file.open') {
    filePick?.click();
  } else if (cmdId === 'file.savePptx') {
    const outName = (core.getState().fileName || '未命名簡報').replace(/\.pptx$/i, '') + '.pptx';
    downloadBlob(exportPptxBytes(core), outName, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    core.state.dirty = false;
    renderAll();
    showToast(`已匯出 ${outName}`);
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
    if (sel) core.updateElement(sel.id, { bold: !sel.bold });
  } else if (cmdId === 'element.italic') {
    const sel = core.getSelectedElement();
    if (sel) core.updateElement(sel.id, { italic: !sel.italic });
  } else if (cmdId === 'element.delete') {
    core.deleteElement();
  } else if (cmdId === 'edit.undo') {
    core.undo();
  } else if (cmdId === 'edit.redo') {
    core.redo();
  } else if (cmdId === 'view.present') {
    openSlideshow();
  }
  return core.onCommand(cmdId, payload, req);
}

// Wire DOM events
core.subscribe(() => renderAll());

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cmd]');
  if (!btn) return;
  handleCommand(btn.getAttribute('data-cmd'), null, btn.getAttribute('data-requirement') || 'live');
});

canvasEl?.addEventListener('pointerdown', (e) => {
  if (e.target === canvasEl) core.selectElement(null);
});

fileNameInput?.addEventListener('change', () => {
  core.state.fileName = fileNameInput.value.trim() || '未命名簡報.pptx';
  core.state.dirty = true;
  renderAll();
});

notesEl?.addEventListener('input', () => {
  core.setSlideNotes(notesEl.value);
});

themeSel?.addEventListener('change', () => {
  if (themeSel.value) core.applyTheme(themeSel.value);
});

fontSizeSel?.addEventListener('change', () => {
  const sel = core.getSelectedElement();
  if (sel) core.updateElement(sel.id, { fontSize: Number(fontSizeSel.value) || 20 });
});

textColorIn?.addEventListener('input', () => {
  const sel = core.getSelectedElement();
  if (sel) core.updateElement(sel.id, { color: textColorIn.value });
});

fillColorIn?.addEventListener('input', () => {
  const sel = core.getSelectedElement();
  if (sel) core.updateElement(sel.id, { fill: fillColorIn.value });
});

bgColorIn?.addEventListener('input', () => {
  core.setSlideBackground(bgColorIn.value);
});

filePick?.addEventListener('change', async () => {
  const f = filePick.files?.[0];
  filePick.value = '';
  if (!f) return;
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
  } else if (e.key === 'F5') {
    e.preventDefault();
    openSlideshow();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && !editing && core.getSelectedElement()) {
    e.preventDefault();
    core.deleteElement();
  }
});

window.addEventListener('resize', () => renderAll());

window.QSlidesShell = {
  core,
  onCommand: handleCommand,
  openFile: openPptxFile,
  exportPptx: () => exportPptxBytes(core),
  openSaveAsDialog,
  openSlideshow,
};

// Bootstrap: ?pending=<token> > ?sample=1 > blank presentation (never flash demo when opening a file)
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
        await openPptxFile(new Uint8Array(pending.bytes), pending.name || 'presentation.pptx');
        return;
      }
    } catch (err) {
      showToast(`開檔失敗：${err?.message || err}`);
    }
  }
  if (params.get('sample') === '1') {
    core.loadPresentation(createSamplePresentation());
    return;
  }
  renderAll();
}

bootstrap();
