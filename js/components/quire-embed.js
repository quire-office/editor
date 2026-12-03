/**
 * Quire 可嵌入編輯器 Web Components（跨框架零依賴引入＋postMessage 雙向協定）
 *
 * 供任何外部網站（Vue / React / Angular / 純 HTML）直接嵌入 Quire 三大編輯器：
 *   <script type="module" src="./js/components/index.js"></script>
 *   <quire-docs-editor template="docs-business-proposal" height="680px"></quire-docs-editor>
 *   <quire-sheets-editor template="sheets-monthly-budget" height="640px"></quire-sheets-editor>
 *   <quire-slides-editor template="slides-quire-light" height="640px"></quire-slides-editor>
 *
 * 公開非同步 API（回傳 Promise）：
 * - await el.loadFile(uint8ArrayOrBuffer, fileName)
 * - await el.loadTemplate(templateId)
 * - const { bytes, fileName, mimeType, byteLength } = await el.exportFile()
 * - const state = await el.getState()
 *
 * 派發 DOM CustomEvents：
 * - quire-editor-ready: 編輯器與雙向協定就緒
 * - quire-document-loaded: 檔案或模板載入完成
 * - quire-document-changed: 使用者編輯內容變更
 */
import * as bridgeMod from './quire-embed-bridge.js';

const PROTOCOL = bridgeMod.QUIRE_EMBED_PROTOCOL || 'quire-embed/v1';

function resolveDefaultBaseUrl() {
  try {
    return new URL('../../', import.meta.url).href;
  } catch {
    return './';
  }
}

class QuireBaseEmbedElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['base-url', 'template', 'sample', 'blank', 'height'];
  }

  constructor(pageFile, appKey, titleLabel) {
    super();
    this._pageFile = pageFile;
    this._appKey = appKey;
    this._titleLabel = titleLabel;
    this._iframe = null;
    this._pending = new Map();
    this._reqSeq = 0;
    this._bridgeReady = false;
    this._readyResolvers = [];
    this._onMessage = this._handleMessage.bind(this);
  }

  connectedCallback() {
    this.style.display = 'block';
    this.style.width = '100%';
    if (typeof window !== 'undefined') {
      window.addEventListener('message', this._onMessage);
    }
    this.render();
  }

  disconnectedCallback() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('message', this._onMessage);
    }
    for (const [, p] of this._pending) {
      clearTimeout(p.timer);
      p.reject(new Error('編輯器元件已卸載'));
    }
    this._pending.clear();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (!this.isConnected || oldVal === newVal) return;
    if (name === 'template' && this._bridgeReady && newVal) {
      void this.loadTemplate(newVal);
      return;
    }
    this.render();
  }

  _buildSrc() {
    const base = this.getAttribute('base-url') || resolveDefaultBaseUrl();
    const url = new URL(this._pageFile, base.endsWith('/') ? base : `${base}/`);
    const tpl = this.getAttribute('template');
    if (tpl) url.searchParams.set('tpl', tpl);
    else if (this.getAttribute('sample') === '1') url.searchParams.set('sample', '1');
    else if (this.getAttribute('blank') === '1') url.searchParams.set('blank', '1');
    url.searchParams.set('embed', '1');
    return url.href;
  }

  _targetOrigin() {
    try {
      return new URL(this._iframe.src, window.location.href).origin;
    } catch {
      return '*';
    }
  }

  _waitUntilReady(timeoutMs = 10000) {
    if (this._bridgeReady) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待編輯器就緒逾時')), timeoutMs);
      this._readyResolvers.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  _handleMessage(ev) {
    if (!this._iframe || ev.source !== this._iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || msg.protocol !== PROTOCOL) return;

    if (msg.type === 'quire:response' && msg.requestId) {
      const entry = this._pending.get(msg.requestId);
      if (!entry) return;
      this._pending.delete(msg.requestId);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || '編輯器操作失敗'));
      return;
    }

    if (msg.type === 'quire:event') {
      const detail = { app: this._appKey, ...(msg.payload || {}) };
      if (msg.event === 'ready') {
        this._bridgeReady = true;
        const list = this._readyResolvers.splice(0);
        list.forEach((fn) => fn());
        this.dispatchEvent(new CustomEvent('quire-editor-ready', { bubbles: true, detail }));
      } else if (msg.event === 'loaded') {
        this.dispatchEvent(new CustomEvent('quire-document-loaded', { bubbles: true, detail }));
      } else if (msg.event === 'changed') {
        this.dispatchEvent(new CustomEvent('quire-document-changed', { bubbles: true, detail }));
      }
    }
  }

  async _request(type, payload = null, transfer = [], timeoutMs = 15000) {
    await this._waitUntilReady();
    if (!this._iframe || !this._iframe.contentWindow) {
      throw new Error('編輯器尚未掛載');
    }
    const requestId = `qr_${++this._reqSeq}_${Date.now().toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(requestId);
        reject(new Error(`編輯器指令逾時：${type}`));
      }, timeoutMs);
      this._pending.set(requestId, { resolve, reject, timer });
      this._iframe.contentWindow.postMessage(
        { protocol: PROTOCOL, type, requestId, payload },
        this._targetOrigin(),
        transfer
      );
    });
  }

  async loadFile(bytes, fileName) {
    let view;
    if (bytes instanceof Uint8Array) view = new Uint8Array(bytes);
    else if (bytes instanceof ArrayBuffer) view = new Uint8Array(bytes.slice(0));
    else if (ArrayBuffer.isView(bytes)) view = new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    else throw new Error('loadFile 須傳入 Uint8Array 或 ArrayBuffer');
    return this._request('quire:loadFile', { bytes: view, fileName: fileName || `document.${this._appKey}` }, [view.buffer]);
  }

  async loadTemplate(templateId) {
    if (!templateId) throw new Error('缺少 templateId');
    return this._request('quire:loadTemplate', { templateId: String(templateId) });
  }

  async exportFile() {
    return this._request('quire:exportFile');
  }

  async getState() {
    return this._request('quire:getState');
  }

  render() {
    const h = this.getAttribute('height') || '680px';
    const src = this._buildSrc();
    if (!this._iframe) {
      const iframe = document.createElement('iframe');
      iframe.title = this._titleLabel;
      iframe.style.cssText = 'width:100%;border:1px solid #e5e5e5;border-radius:10px;background:#ffffff;display:block;';
      this._iframe = iframe;
      this.replaceChildren(iframe);
    }
    this._iframe.style.height = h;
    if (this._iframe.src !== src) {
      this._bridgeReady = false;
      this._iframe.src = src;
    }
  }
}

export class QuireDocsEditorElement extends QuireBaseEmbedElement {
  constructor() { super('word.html', 'docs', 'Quire Docs 嵌入編輯器'); }
}

export class QuireSheetsEditorElement extends QuireBaseEmbedElement {
  constructor() { super('sheet.html', 'sheets', 'Quire Sheets 嵌入編輯器'); }
}

export class QuireSlidesEditorElement extends QuireBaseEmbedElement {
  constructor() { super('slides.html', 'slides', 'Quire Slides 嵌入編輯器'); }
}

export function registerQuireEmbedEditors() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('quire-docs-editor')) customElements.define('quire-docs-editor', QuireDocsEditorElement);
  if (!customElements.get('quire-sheets-editor')) customElements.define('quire-sheets-editor', QuireSheetsEditorElement);
  if (!customElements.get('quire-slides-editor')) customElements.define('quire-slides-editor', QuireSlidesEditorElement);
}
