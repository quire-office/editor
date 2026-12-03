/**
 * <quire-template-gallery> — 三套件「設計」頁籤共用動態模板庫 Web Component
 *
 * 自動合併「內建預設模板」＋「IndexedDB 已下載／自訂匯入模板」，渲染零外部圖片縮圖卡片，
 * 點擊時派發 `quire-template-select` CustomEvent（detail: { template }）。
 *
 * 封裝與品質守則（#3/#7）：
 * - 動態切換 app 屬性時同步清理舊 host class 並套用新 class。
 * - refresh() 內建遞增序號守門，防非同步 IndexedDB 併發覆寫。
 * - 監聽 BroadcastChannel('quire-storage') 與 visibilitychange，跨分頁清空／下載模板自動同步；
 *   於 disconnectedCallback 完整移除監聽器防止洩漏。
 * - 注入單次 kebab 前綴基礎樣式，外部獨立引入不破版且不污染宿主頁面樣式。
 *
 * 屬性：
 * - app: 'docs' | 'sheets' | 'slides'
 */
import * as store from '../recent-store.js';
import * as registry from '../template-registry.js';

const APP_CLASS_MAP = {
  docs: { host: 'qword-tpl-gallery', chip: 'qword-tpl-chip', label: 'qword-tpl-chip-label', badge: 'qword-tpl-chip-badge', showLabel: true },
  sheets: { host: 'qs-tpl-gallery', chip: 'qs-tpl-chip', label: 'qs-tpl-chip-label', badge: 'qs-tpl-chip-badge', showLabel: true },
  slides: { host: 'qp-tpl-gallery', chip: 'qp-tpl-chip', label: 'qp-tpl-chip-label', badge: 'qp-tpl-chip-badge', showLabel: false },
};

const ALL_HOST_CLASSES = Object.values(APP_CLASS_MAP).map((c) => c.host);
const FALLBACK_STYLE_ID = 'quire-tpl-gallery-fallback-style';

function ensureGalleryFallbackStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(FALLBACK_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = FALLBACK_STYLE_ID;
  style.textContent = [
    'quire-template-gallery { display: flex; align-items: center; gap: 8px; overflow-x: auto; padding: 2px 0; box-sizing: border-box; }',
    'quire-template-gallery[hidden] { display: none; }',
    'quire-template-gallery .qtpl-chip-base { width: 96px; height: 54px; padding: 0; border: 1px solid #d1d1d1; border-radius: 6px; background: #ffffff; cursor: pointer; flex-shrink: 0; overflow: hidden; display: flex; flex-direction: column; position: relative; font-family: inherit; }',
  ].join('\n');
  document.head.prepend(style);
}

export class QuireTemplateGalleryElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['app'];
  }

  constructor() {
    super();
    this._refreshSeq = 0;
    this._channel = null;
    this._onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && this.isConnected) {
        void this.refresh();
      }
    };
  }

  connectedCallback() {
    ensureGalleryFallbackStyles();
    this._syncHostClass();
    if (!this.hasAttribute('aria-label')) {
      this.setAttribute('aria-label', `${this._appKey()} 模板清單`);
    }
    if (typeof BroadcastChannel !== 'undefined' && !this._channel) {
      try {
        this._channel = new BroadcastChannel('quire-storage');
        this._channel.onmessage = () => {
          if (this.isConnected) void this.refresh();
        };
      } catch {
        this._channel = null;
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    void this.refresh();
  }

  disconnectedCallback() {
    this._refreshSeq += 1;
    if (this._channel) {
      try { this._channel.close(); } catch { /* ignore */ }
      this._channel = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (!this.isConnected || oldVal === newVal) return;
    if (name === 'app') {
      this._syncHostClass();
    }
    void this.refresh();
  }

  _syncHostClass() {
    const app = this._appKey();
    const cfg = APP_CLASS_MAP[app] || APP_CLASS_MAP.docs;
    for (const cls of ALL_HOST_CLASSES) {
      this.classList.toggle(cls, cls === cfg.host);
    }
  }

  _appKey() {
    const raw = String(this.getAttribute('app') || 'docs').toLowerCase();
    return APP_CLASS_MAP[raw] ? raw : 'docs';
  }

  async refresh() {
    if (typeof document === 'undefined') return;
    const seq = ++this._refreshSeq;
    const app = this._appKey();
    const cfg = APP_CLASS_MAP[app];
    if (typeof registry.getActiveDesignTemplates !== 'function') return;

    let installed = [];
    if (typeof store.listInstalledTemplates === 'function') {
      try {
        installed = await store.listInstalledTemplates(app);
      } catch {
        installed = [];
      }
    }

    // 序號守門：較早啟動的非同步請求若晚回來，絕不覆蓋最新狀態
    if (seq !== this._refreshSeq || !this.isConnected) return;

    const templates = registry.getActiveDesignTemplates(app, installed);
    const frag = document.createDocumentFragment();
    for (const tpl of templates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `qtpl-chip-base ${cfg.chip}`;
      btn.setAttribute('data-requirement', 'live');
      btn.setAttribute('data-template-id', tpl.id);
      btn.setAttribute('aria-label', `套用模板：${tpl.name}`);
      btn.title = `${tpl.name} — ${tpl.description || ''}`;

      if (typeof registry.createTemplatePreviewEl === 'function') {
        btn.appendChild(registry.createTemplatePreviewEl(tpl));
      }
      if (cfg.showLabel) {
        const lbl = document.createElement('span');
        lbl.className = cfg.label;
        lbl.textContent = tpl.name;
        btn.appendChild(lbl);
      }
      if (tpl.source === 'installed' || tpl.source === 'custom') {
        const b = document.createElement('span');
        b.className = cfg.badge;
        b.textContent = '已下載';
        btn.appendChild(b);
      }

      btn.addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('quire-template-select', {
          bubbles: true,
          detail: { template: tpl, app },
        }));
      });
      frag.appendChild(btn);
    }

    this.replaceChildren(frag);
  }
}

export function registerQuireTemplateGallery() {
  if (typeof customElements !== 'undefined' && !customElements.get('quire-template-gallery')) {
    customElements.define('quire-template-gallery', QuireTemplateGalleryElement);
  }
}
