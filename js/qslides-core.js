/**
 * qslides-core.js — Quire 簡報無 DOM 核心狀態機（P1 前端互動原型）
 *
 * 獨立自訂簡報模型（不與 DOCX/ODT DrawItem 耦合），提供投影片 CRUD、
 * 物件編輯、多步 Undo/Redo、主題套用與指令匯流排（onCommand）。
 */

export const SLIDE_THEMES = [
  { id: 'quire-light', name: 'Quire 亮白', bg: '#FFFFFF', titleColor: '#111827', bodyColor: '#374151', accent: '#C43E1C' },
  { id: 'slate-dark', name: '深邃簡報', bg: '#111827', titleColor: '#F9FAFB', bodyColor: '#D1D5DB', accent: '#F3835D' },
  { id: 'cobalt-corp', name: '商務藍調', bg: '#F4F7FB', titleColor: '#12408A', bodyColor: '#1F2937', accent: '#185ABD' },
  { id: 'emerald-clean', name: '清新翠綠', bg: '#F4FAF7', titleColor: '#0E5A31', bodyColor: '#1F2937', accent: '#107C41' },
];

let nextUid = 1;
function uid(prefix) {
  nextUid += 1;
  return `${prefix}_${nextUid}`;
}

export function createBlankSlide(title = '', subtitle = '', theme = SLIDE_THEMES[0]) {
  const elements = [];
  if (title !== null) {
    elements.push({
      id: uid('el'),
      kind: 'text',
      x: 64,
      y: 72,
      w: 832,
      h: 96,
      text: title || '點擊此處新增標題',
      fontSize: 36,
      bold: true,
      italic: false,
      color: theme.titleColor,
      align: 'left',
      fill: 'transparent',
      stroke: 'transparent',
    });
  }
  if (subtitle !== null) {
    elements.push({
      id: uid('el'),
      kind: 'text',
      x: 64,
      y: 196,
      w: 832,
      h: 220,
      text: subtitle || '點擊此處輸入內文或重點條列',
      fontSize: 20,
      bold: false,
      italic: false,
      color: theme.bodyColor,
      align: 'left',
      fill: 'transparent',
      stroke: 'transparent',
    });
  }
  return {
    id: uid('s'),
    background: theme.bg,
    notes: '',
    elements,
  };
}

export function createBlankPresentation() {
  return {
    fileName: '未命名簡報.pptx',
    widthPt: 960,
    heightPt: 540,
    slides: [createBlankSlide('未命名簡報', '使用 Quire 簡報本機離線編輯，支援 .pptx 匯入與另存新檔')],
  };
}

export function createSamplePresentation() {
  const t = SLIDE_THEMES[0];
  return {
    fileName: 'Quire-簡報示範.pptx',
    widthPt: 960,
    heightPt: 540,
    slides: [
      {
        id: uid('s'),
        background: '#FFFFFF',
        notes: '第一頁封面備忘稿：介紹 Quire 全本機離線簡報工作區。',
        elements: [
          { id: uid('el'), kind: 'rect', x: 0, y: 0, w: 960, h: 14, fill: '#C43E1C', stroke: 'transparent', text: '' },
          { id: uid('el'), kind: 'text', x: 72, y: 148, w: 816, h: 100, text: 'Quire 簡報工作區', fontSize: 44, bold: true, italic: false, color: '#111827', align: 'left', fill: 'transparent', stroke: 'transparent' },
          { id: uid('el'), kind: 'text', x: 72, y: 256, w: 760, h: 110, text: '16:9 畫布互動編輯・全螢幕放映・支援真實 .pptx 開啟與多格式另存新檔', fontSize: 22, bold: false, italic: false, color: '#4B5563', align: 'left', fill: 'transparent', stroke: 'transparent' },
        ],
      },
      createBlankSlide('核心特色', '• 全本機瀏覽器運算，檔案不上傳任何伺服器\n• 支援拖曳物件、調整樣式、插入圖形與圖片\n• 支援 .pptx、獨立 HTML5 放映檔、Markdown 與 PDF 匯出', t),
    ],
  };
}

function cloneSlides(slides) {
  return JSON.parse(JSON.stringify(slides));
}

const KNOWN_COMMANDS = new Set([
  'file.new', 'file.open', 'file.savePptx', 'file.saveAs',
  'slide.add', 'slide.duplicate', 'slide.delete', 'slide.moveUp', 'slide.moveDown',
  'insert.text', 'insert.rect', 'insert.ellipse', 'insert.image',
  'element.bold', 'element.italic', 'element.delete',
  // v7：右鍵選單實際需要的指令。底線（underline）刻意**不入列**——
  // 資料模型與 PPTX 匯出都不支援，依誠實紅線不掛假鈕（見 qslides-ui 右鍵選單註解）。
  'element.fontGrow', 'element.fontShrink', 'element.align',
  'element.bringForward', 'element.sendBackward',
  'element.copy', 'element.cut', 'element.paste',
  'edit.undo', 'edit.redo', 'view.present', 'element.alignRight', 'element.alignCenter', 'element.alignLeft', 'view.toggleNotes', 'view.presentFromStart', 'design.theme', 'design.openMarket', 'tab.switch',
]);

export class QSlidesCore {
  constructor() {
    const init = createBlankPresentation();
    this.state = {
      fileName: init.fileName,
      widthPt: init.widthPt,
      heightPt: init.heightPt,
      slides: init.slides,
      activeSlideIndex: 0,
      selectedElementId: null,
      dirty: false,
      lossyImport: false,
      unsupported: [],
      commandLog: [],
    };
    this._undoStack = [];
    this._redoStack = [];
    this._clipboard = null;
    this._listeners = new Set();
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit(type, payload = null) {
    for (const fn of this._listeners) fn(type, payload);
  }

  _pushUndo() {
    this._undoStack.push({
      slides: cloneSlides(this.state.slides),
      activeSlideIndex: this.state.activeSlideIndex,
      selectedElementId: this.state.selectedElementId,
    });
    if (this._undoStack.length > 60) this._undoStack.shift();
    this._redoStack = [];
    this.state.dirty = true;
  }

  getState() {
    return this.state;
  }

  getActiveSlide() {
    return this.state.slides[this.state.activeSlideIndex] || this.state.slides[0];
  }

  /**
   * 誠實記帳：整段編輯丟失 run 級混排（粗體／斜體／run 超連結）時，
   * 把該頁標進 unsupported 並開啟 lossyImport（驅動橫幅＋另存 -quirified 確認閘）。
   */
  _markFormatLoss(slide) {
    if (!this.state.lossyImport) this.state.lossyImport = true;
    const idx = this.state.slides.indexOf(slide);
    if (idx < 0) return;
    let entry = this.state.unsupported.find((u) => u.slideIndex === idx);
    if (!entry) {
      entry = { slideIndex: idx, kinds: [] };
      this.state.unsupported.push(entry);
    }
    if (!entry.kinds.includes('run-formatting')) entry.kinds.push('run-formatting');
  }

  getSelectedElement() {
    const s = this.getActiveSlide();
    if (!s || !this.state.selectedElementId) return null;
    return s.elements.find((e) => e.id === this.state.selectedElementId) || null;
  }

  loadPresentation(doc) {
    this.state.fileName = doc.fileName || '未命名簡報.pptx';
    this.state.widthPt = Number(doc.widthPt) > 0 ? Number(doc.widthPt) : 960;
    this.state.heightPt = Number(doc.heightPt) > 0 ? Number(doc.heightPt) : 540;
    this.state.slides = Array.isArray(doc.slides) && doc.slides.length > 0
      ? cloneSlides(doc.slides)
      : [createBlankSlide()];
    this.state.activeSlideIndex = 0;
    this.state.selectedElementId = null;
    this.state.dirty = false;
    this.state.lossyImport = Boolean(doc.lossyImport);
    this.state.unsupported = Array.isArray(doc.unsupported) ? cloneSlides(doc.unsupported) : [];
    this._undoStack = [];
    this._redoStack = [];
    this._emit('doc:loaded', this.state);
  }

  goToSlide(idx) {
    const clamped = Math.max(0, Math.min(this.state.slides.length - 1, Number(idx) || 0));
    this.state.activeSlideIndex = clamped;
    this.state.selectedElementId = null;
    this._emit('slide:change', clamped);
  }

  selectElement(id) {
    this.state.selectedElementId = id || null;
    this._emit('selection:change', this.state.selectedElementId);
  }

  addSlide(afterIndex = this.state.activeSlideIndex) {
    this._pushUndo();
    const cur = this.getActiveSlide();
    const bg = cur ? cur.background : '#FFFFFF';
    const matchedTheme = SLIDE_THEMES.find((t) => t.bg.toLowerCase() === String(bg).toLowerCase()) || SLIDE_THEMES[0];
    const s = createBlankSlide('新增投影片標題', '點擊編輯內文', {
      ...matchedTheme,
      bg,
    });
    const pos = Math.max(0, Math.min(this.state.slides.length, afterIndex + 1));
    this.state.slides.splice(pos, 0, s);
    this.state.activeSlideIndex = pos;
    this.state.selectedElementId = null;
    this._emit('slides:mutated');
    return s;
  }

  duplicateSlide(idx = this.state.activeSlideIndex) {
    const src = this.state.slides[idx];
    if (!src) return null;
    this._pushUndo();
    const copy = cloneSlides([src])[0];
    copy.id = uid('s');
    for (const el of copy.elements) el.id = uid('el');
    this.state.slides.splice(idx + 1, 0, copy);
    this.state.activeSlideIndex = idx + 1;
    this.state.selectedElementId = null;
    this._emit('slides:mutated');
    return copy;
  }

  deleteSlide(idx = this.state.activeSlideIndex) {
    if (this.state.slides.length <= 1) return false;
    this._pushUndo();
    this.state.slides.splice(idx, 1);
    this.state.activeSlideIndex = Math.max(0, Math.min(this.state.slides.length - 1, idx));
    this.state.selectedElementId = null;
    this._emit('slides:mutated');
    return true;
  }

  moveSlide(idx, delta) {
    const target = idx + delta;
    if (target < 0 || target >= this.state.slides.length) return false;
    this._pushUndo();
    const [item] = this.state.slides.splice(idx, 1);
    this.state.slides.splice(target, 0, item);
    this.state.activeSlideIndex = target;
    this._emit('slides:mutated');
    return true;
  }

  addElement(spec) {
    const slide = this.getActiveSlide();
    if (!slide) return null;
    this._pushUndo();
    const el = {
      id: uid('el'),
      kind: spec.kind || 'text',
      x: Number.isFinite(spec.x) ? spec.x : 120,
      y: Number.isFinite(spec.y) ? spec.y : 140,
      w: Number.isFinite(spec.w) ? spec.w : 320,
      h: Number.isFinite(spec.h) ? spec.h : 100,
      text: spec.text !== undefined ? String(spec.text) : (spec.kind === 'text' ? '新文字方塊' : ''),
      fontSize: spec.fontSize || 20,
      bold: Boolean(spec.bold),
      italic: Boolean(spec.italic),
      color: spec.color || '#111827',
      align: spec.align || 'left',
      fill: spec.fill || (spec.kind === 'text' ? 'transparent' : '#FDF0EC'),
      stroke: spec.stroke || (spec.kind === 'text' ? 'transparent' : '#C43E1C'),
      imageDataUrl: spec.imageDataUrl || null,
    };
    slide.elements.push(el);
    this.state.selectedElementId = el.id;
    this._emit('slides:mutated');
    return el;
  }

  // v7：圖層順序（渲染與匯出皆依 slide.elements 陣列順序 → 改順序即改圖層）。
  nudgeElementZOrder(id, dir) {
    const slide = this.getActiveSlide();
    if (!slide) return false;
    const idx = slide.elements.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    const el = slide.elements[idx];
    if (el.readonly) return false;
    const to = dir > 0 ? idx + 1 : idx - 1;
    if (to < 0 || to >= slide.elements.length) return false; // 已在頂/底：誠實回絕，不假成功
    this._pushUndo();
    slide.elements.splice(idx, 1);
    slide.elements.splice(to, 0, el);
    this.state.dirty = true;
    // S9 修復：本類別只有 _emit（無 notify）——改前發 this.notify('element:update')
    // 必拋 TypeError，陣列已 splice 但事件沒發出去 → UI 不重繪，右鍵「上移一層」
    // 對使用者零反應。圖層順序改變就是 slides 內容改變，沿用同族事件名，
    // 不自創第三種命名（對照 addElement/updateElement/deleteElement 皆 _emit('slides:mutated')）。
    this._emit('slides:mutated');
    return true;
  }

  updateElement(id, patch, { recordUndo = true } = {}) {
    const slide = this.getActiveSlide();
    if (!slide) return false;
    const el = slide.elements.find((e) => e.id === id);
    if (!el || el.readonly) return false;
    if (recordUndo) this._pushUndo();
    if (patch && patch.text !== undefined && patch.text !== el.text && el.paragraphs) {
      // 改整段文字必丟 run 級混排（粗體／斜體／連結）：這是不可逆降級，
      // 必須誠實記帳（列進未支援清單＋開啟另存確認閘），不得靜默遺失。
      delete el.paragraphs;
      this._markFormatLoss(slide);
    }
    Object.assign(el, patch);
    this.state.dirty = true;
    this._emit('slides:mutated');
    return true;
  }

  deleteElement(id = this.state.selectedElementId) {
    const slide = this.getActiveSlide();
    if (!slide || !id) return false;
    const idx = slide.elements.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    // 唯讀投影（表格／不支援佔位框）與 updateElement 同款守門：
    // 單鍵刪除等於匯出後該物件永久不存在，與 is-readonly 誠實語意矛盾。
    if (slide.elements[idx].readonly) return false;
    this._pushUndo();
    slide.elements.splice(idx, 1);
    if (this.state.selectedElementId === id) this.state.selectedElementId = null;
    this._emit('slides:mutated');
    return true;
  }

  hasClipboard() {
    return Boolean(this._clipboard && this._clipboard.element);
  }

  copyElement(id = this.state.selectedElementId) {
    const slide = this.getActiveSlide();
    if (!slide || !id) return { ok: false, reason: 'no-selection' };
    const el = slide.elements.find((e) => e.id === id);
    if (!el) return { ok: false, reason: 'no-selection' };
    if (el.readonly) return { ok: false, reason: 'readonly' };
    const snapshot = cloneSlides([el])[0];
    this._clipboard = { mode: 'copy', element: snapshot, pasteCount: 0 };
    return { ok: true, element: snapshot };
  }

  cutElement(id = this.state.selectedElementId) {
    const slide = this.getActiveSlide();
    if (!slide || !id) return { ok: false, reason: 'no-selection' };
    const el = slide.elements.find((e) => e.id === id);
    if (!el) return { ok: false, reason: 'no-selection' };
    if (el.readonly) return { ok: false, reason: 'readonly' };
    const snapshot = cloneSlides([el])[0];
    this._clipboard = { mode: 'cut', element: snapshot, pasteCount: 0 };
    this.deleteElement(el.id);
    return { ok: true, element: snapshot };
  }

  pasteElement(anchor = null) {
    if (!this._clipboard || !this._clipboard.element) {
      return { ok: false, reason: 'empty' };
    }
    const slide = this.getActiveSlide();
    if (!slide) return { ok: false, reason: 'no-slide' };
    const copy = cloneSlides([this._clipboard.element])[0];
    const w = Number.isFinite(copy.w) ? copy.w : 240;
    const h = Number.isFinite(copy.h) ? copy.h : 100;
    const maxX = Math.max(0, this.state.widthPt - w);
    const maxY = Math.max(0, this.state.heightPt - h);
    const step = (this._clipboard.pasteCount % 6) * 20;

    const sel = this.getSelectedElement();
    let targetX;
    let targetY;
    if (sel) {
      targetX = sel.x + 24 + step;
      targetY = sel.y + 24 + step;
    } else if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) {
      targetX = Math.round(anchor.x - w / 2) + step;
      targetY = Math.round(anchor.y - h / 2) + step;
    } else {
      targetX = Math.round((this.state.widthPt - w) / 2) + step;
      targetY = Math.round((this.state.heightPt - h) / 2) + step;
    }

    copy.id = uid('el');
    copy.x = Math.max(0, Math.min(maxX, targetX));
    copy.y = Math.max(0, Math.min(maxY, targetY));

    this._clipboard.pasteCount += 1;
    this._pushUndo();
    slide.elements.push(copy);
    this.state.selectedElementId = copy.id;
    this._emit('slides:mutated');
    return { ok: true, element: copy };
  }

  setSlideBackground(color) {
    const slide = this.getActiveSlide();
    if (!slide) return false;
    this._pushUndo();
    slide.background = color;
    this._emit('slides:mutated');
    return true;
  }

  setSlideNotes(notes) {
    const slide = this.getActiveSlide();
    if (!slide) return false;
    slide.notes = String(notes || '');
    this.state.dirty = true;
    this._emit('notes:change');
    return true;
  }

  applyTheme(themeId) {
    const theme = SLIDE_THEMES.find((t) => t.id === themeId);
    if (!theme) return false;
    this._pushUndo();
    for (const s of this.state.slides) {
      s.background = theme.bg;
      for (const el of s.elements) {
        if (el.kind === 'text') {
          el.color = (el.fontSize || 20) >= 28 ? theme.titleColor : theme.bodyColor;
        }
      }
    }
    this._emit('slides:mutated');
    return true;
  }

  undo() {
    const snap = this._undoStack.pop();
    if (!snap) return false;
    this._redoStack.push({
      slides: cloneSlides(this.state.slides),
      activeSlideIndex: this.state.activeSlideIndex,
      selectedElementId: this.state.selectedElementId,
    });
    this.state.slides = snap.slides;
    this.state.activeSlideIndex = snap.activeSlideIndex;
    this.state.selectedElementId = snap.selectedElementId;
    this._emit('slides:mutated');
    return true;
  }

  redo() {
    const snap = this._redoStack.pop();
    if (!snap) return false;
    this._undoStack.push({
      slides: cloneSlides(this.state.slides),
      activeSlideIndex: this.state.activeSlideIndex,
      selectedElementId: this.state.selectedElementId,
    });
    this.state.slides = snap.slides;
    this.state.activeSlideIndex = snap.activeSlideIndex;
    this.state.selectedElementId = snap.selectedElementId;
    this._emit('slides:mutated');
    return true;
  }

  onCommand(cmdId, payload = null, requirement = 'live') {
    const known = KNOWN_COMMANDS.has(cmdId);
    const effectiveReq = known ? requirement : 'pending:shell';
    const entry = { cmdId, payload, requirement: effectiveReq, at: Date.now() };
    this.state.commandLog.push(entry);
    if (this.state.commandLog.length > 200) this.state.commandLog.shift();
    return { handled: known && effectiveReq === 'live', requirement: effectiveReq };
  }
}
