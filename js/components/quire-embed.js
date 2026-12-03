/**
 * Quire 可嵌入編輯器 Web Components（跨框架零依賴引入＋postMessage 雙向協定）
 *
 * 供外部網頁（Vue / React / Angular / 純 HTML）直接嵌入 Quire 三大編輯器：
 *   <script type="module" src="./js/components/index.js"></script>
 *   <quire-docs-editor template="docs-business-proposal" height="680px"
 *     sandbox="allow-scripts allow-same-origin allow-downloads allow-forms"></quire-docs-editor>
 *   <quire-sheets-editor template="sheets-monthly-budget" height="640px"></quire-sheets-editor>
 *   <quire-slides-editor template="slides-quire-light" height="640px"></quire-slides-editor>
 *
 * 安全契約（#4a）：
 * - base-url 僅接受 http: / https: 協定，拒絕 javascript: / data: / file: 等非安全來源。
 * - 嚴禁使用 '*' 作為 postMessage targetOrigin；解析不出明確 http(s) origin 時拒絕送出並派發安全錯誤。
 * - _handleMessage 嚴格驗證 ev.source === iframe.contentWindow 且 ev.origin === iframe 預期 origin
 *   （並受 allowed-origins / allowedOrigins 白名單約束），非白名單訊息直接丟棄。
 * - 內建 <iframe> sandbox 屬性（預設 allow-scripts allow-same-origin allow-downloads allow-forms）。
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
 * - quire-embed-security-error: 來源或協定安全攔截錯誤
 */
import * as bridgeMod from './quire-embed-bridge.js';

const PROTOCOL = bridgeMod.QUIRE_EMBED_PROTOCOL || 'quire-embed/v1';
const DEFAULT_SANDBOX = 'allow-scripts allow-same-origin allow-downloads allow-forms';

function parseStrictHttpOrigin(raw) {
  if (typeof bridgeMod.parseStrictHttpOrigin === 'function') {
    return bridgeMod.parseStrictHttpOrigin(raw);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed.includes('*')) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.origin || u.origin === 'null') return null;
    return u.origin;
  } catch {
    return null;
  }
}

function parseAllowedOrigins(raw) {
  if (typeof bridgeMod.parseAllowedOrigins === 'function') {
    return bridgeMod.parseAllowedOrigins(raw);
  }
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/);
  return [...new Set(list.map(parseStrictHttpOrigin).filter(Boolean))];
}

function resolveDefaultBaseUrl() {
  try {
    return new URL('../../', import.meta.url).href;
  } catch {
    return typeof window !== 'undefined' && window.location ? window.location.href : '';
  }
}

class QuireBaseEmbedElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['base-url', 'template', 'sample', 'blank', 'height', 'allowed-origins', 'sandbox'];
  }

  constructor(pageFile, appKey, titleLabel) {
    super();
    this._pageFile = pageFile;
    this._appKey = appKey;
    this._titleLabel = titleLabel;
    this._iframe = null;
    this._expectedOrigin = null;
    this._resolvedSrc = null;
    this._pending = new Map();
    this._reqSeq = 0;
    this._bridgeReady = false;
    this._readyWaiters = [];
    this._customAllowedOrigins = null;
    this._onMessage = this._handleMessage.bind(this);
  }

  get allowedOrigins() {
    if (Array.isArray(this._customAllowedOrigins)) {
      return [...this._customAllowedOrigins];
    }
    const attr = this.getAttribute('allowed-origins');
    if (attr && attr.trim() !== '') {
      return parseAllowedOrigins(attr);
    }
    return this._expectedOrigin ? [this._expectedOrigin] : [];
  }

  set allowedOrigins(list) {
    if (list === null || list === undefined) {
      this._customAllowedOrigins = null;
      this.removeAttribute('allowed-origins');
      return;
    }
    const parsed = parseAllowedOrigins(list);
    this._customAllowedOrigins = parsed;
    this.setAttribute('allowed-origins', parsed.join(','));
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
    this._rejectAllPending(new Error('編輯器元件已卸載'));
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (!this.isConnected || oldVal === newVal) return;
    if (name === 'allowed-origins') {
      this._customAllowedOrigins = newVal && newVal.trim() !== '' ? parseAllowedOrigins(newVal) : null;
      return;
    }
    if (name === 'template' && this._bridgeReady && newVal) {
      void this.loadTemplate(newVal);
      return;
    }
    this.render();
  }

  _reportSecurityError(code, message, detail = {}) {
    const payload = { code, message, app: this._appKey, ...detail };
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(`[QuireEmbed] 安全錯誤 (${code}): ${message}`, detail);
    }
    if (typeof CustomEvent !== 'undefined') {
      this.dispatchEvent(new CustomEvent('quire-embed-security-error', { bubbles: true, detail: payload }));
    }
  }

  _rejectAllPending(err) {
    for (const [, p] of this._pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this._pending.clear();
    const waiters = this._readyWaiters.splice(0);
    for (const w of waiters) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  _buildSrc() {
    const rawBaseAttr = this.getAttribute('base-url');
    const rawBase = (rawBaseAttr !== null && rawBaseAttr.trim() !== '') ? rawBaseAttr.trim() : resolveDefaultBaseUrl();
    if (!rawBase) {
      return { ok: false, error: '無法解析 base-url（來源為空）', src: null, origin: null };
    }
    let baseUrl;
    try {
      const refBase = typeof window !== 'undefined' && window.location ? window.location.href : undefined;
      baseUrl = new URL(rawBase, refBase);
    } catch {
      return { ok: false, error: `無效的 base-url：${rawBase}`, src: null, origin: null };
    }
    if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
      return { ok: false, error: `base-url 僅允許 http: 或 https: 協定（實得 ${baseUrl.protocol}）`, src: null, origin: null };
    }
    const baseHref = baseUrl.href.endsWith('/') ? baseUrl.href : `${baseUrl.href}/`;
    const url = new URL(this._pageFile, baseHref);
    const origin = parseStrictHttpOrigin(url.href);
    if (!origin) {
      return { ok: false, error: `無法由 base-url 解析明確的 http(s) origin：${rawBase}`, src: null, origin: null };
    }
    const tpl = this.getAttribute('template');
    if (tpl) url.searchParams.set('tpl', tpl);
    else if (this.getAttribute('sample') === '1') url.searchParams.set('sample', '1');
    else if (this.getAttribute('blank') === '1') url.searchParams.set('blank', '1');
    url.searchParams.set('embed', '1');
    return { ok: true, error: null, src: url.href, origin };
  }

  _targetOrigin() {
    if (!this._expectedOrigin) return null;
    return parseStrictHttpOrigin(this._expectedOrigin);
  }

  _isOriginAllowed(origin) {
    const safeOrigin = parseStrictHttpOrigin(origin);
    const expected = this._targetOrigin();
    if (!safeOrigin || !expected) return false;
    if (safeOrigin !== expected) return false;

    const attr = this.getAttribute('allowed-origins');
    const hasExplicitList = Array.isArray(this._customAllowedOrigins) || (attr !== null && attr.trim() !== '');
    if (hasExplicitList) {
      const list = Array.isArray(this._customAllowedOrigins) ? this._customAllowedOrigins : parseAllowedOrigins(attr);
      return list.includes(safeOrigin);
    }
    return true;
  }

  _waitUntilReady(timeoutMs = 10000) {
    if (this._bridgeReady) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: () => {
          clearTimeout(entry.timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(entry.timer);
          reject(err);
        },
        timer: setTimeout(() => {
          const idx = this._readyWaiters.indexOf(entry);
          if (idx >= 0) this._readyWaiters.splice(idx, 1);
          reject(new Error('等待編輯器就緒逾時'));
        }, timeoutMs),
      };
      this._readyWaiters.push(entry);
    });
  }

  _handleMessage(ev) {
    if (!this._iframe || ev.source !== this._iframe.contentWindow) return;
    const msg = ev.data;
    if (!msg || msg.protocol !== PROTOCOL) return;

    // 嚴格驗證 ev.origin === iframe 預期 origin 且符合白名單，否則直接丟棄
    if (!this._isOriginAllowed(ev.origin)) {
      this._reportSecurityError(
        'UNTRUSTED_IFRAME_ORIGIN',
        `已丟棄非白名單來源的 iframe 訊息（收到 origin=${String(ev.origin ?? '')}，預期=${String(this._expectedOrigin ?? '')}）`,
        { receivedOrigin: String(ev.origin ?? ''), expectedOrigin: this._expectedOrigin || null, type: msg.type || '' }
      );
      return;
    }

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
        const waiters = this._readyWaiters.splice(0);
        waiters.forEach((w) => w.resolve());
        this.dispatchEvent(new CustomEvent('quire-editor-ready', { bubbles: true, detail }));
      } else if (msg.event === 'loaded') {
        this.dispatchEvent(new CustomEvent('quire-document-loaded', { bubbles: true, detail }));
      } else if (msg.event === 'changed') {
        this.dispatchEvent(new CustomEvent('quire-document-changed', { bubbles: true, detail }));
      }
    }
  }

  async _request(type, payload = null, transfer = [], timeoutMs = 15000) {
    const targetOrigin = this._targetOrigin();
    if (!targetOrigin || !this._isOriginAllowed(targetOrigin)) {
      const errMsg = `postMessage 安全拒絕：無法解析合法白名單目標 origin（expected=${String(this._expectedOrigin ?? '')}）`;
      this._reportSecurityError('INVALID_TARGET_ORIGIN', errMsg, { type });
      throw new Error(errMsg);
    }

    await this._waitUntilReady();
    if (!this._iframe || !this._iframe.contentWindow) {
      throw new Error('編輯器尚未掛載');
    }

    const verifiedOrigin = this._targetOrigin();
    if (!verifiedOrigin || !this._isOriginAllowed(verifiedOrigin)) {
      const errMsg = 'postMessage 安全拒絕：目標 origin 未通過安全驗證';
      this._reportSecurityError('INVALID_TARGET_ORIGIN', errMsg, { type });
      throw new Error(errMsg);
    }

    const requestId = `qr_${++this._reqSeq}_${Date.now().toString(36)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(requestId);
        reject(new Error(`編輯器指令逾時：${type}`));
      }, timeoutMs);
      this._pending.set(requestId, { resolve, reject, timer });
      try {
        this._iframe.contentWindow.postMessage(
          { protocol: PROTOCOL, type, requestId, payload },
          verifiedOrigin,
          transfer
        );
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(requestId);
        const errMsg = `postMessage 送出失敗：${err && err.message ? err.message : String(err)}`;
        this._reportSecurityError('POSTMESSAGE_FAILED', errMsg, { type, targetOrigin: verifiedOrigin });
        reject(new Error(errMsg));
      }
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
    if (typeof document === 'undefined') return;
    const h = this.getAttribute('height') || '680px';
    const built = this._buildSrc();
    if (!built.ok) {
      this._expectedOrigin = null;
      this._resolvedSrc = null;
      this._bridgeReady = false;
      this._rejectAllPending(new Error(built.error));
      this._reportSecurityError('INVALID_BASE_URL', built.error, { baseUrl: this.getAttribute('base-url') || '' });
      if (this._iframe) {
        this._iframe.removeAttribute('src');
      }
      return;
    }

    const sandboxVal = (this.getAttribute('sandbox') || DEFAULT_SANDBOX).trim() || DEFAULT_SANDBOX;
    if (!this._iframe) {
      const iframe = document.createElement('iframe');
      iframe.title = this._titleLabel;
      iframe.setAttribute('sandbox', sandboxVal);
      iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      iframe.style.cssText = 'width:100%;border:1px solid #e5e5e5;border-radius:10px;background:#ffffff;display:block;';
      this._iframe = iframe;
      this.replaceChildren(iframe);
    } else if (this._iframe.getAttribute('sandbox') !== sandboxVal) {
      this._iframe.setAttribute('sandbox', sandboxVal);
    }

    this._iframe.style.height = h;
    this._expectedOrigin = built.origin;
    if (this._resolvedSrc !== built.src) {
      this._rejectAllPending(new Error('編輯器來源已重新載入，前次請求已取消'));
      this._bridgeReady = false;
      this._resolvedSrc = built.src;
      this._iframe.src = built.src;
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
