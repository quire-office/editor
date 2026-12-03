/**
 * <quire-template-gallery> — 三套件「設計」頁籤共用動態模板庫 Web Component
 *
 * 自動合併「內建預設模板」＋「IndexedDB 已下載／自訂匯入模板」，渲染零外部圖片縮圖卡片，
 * 點擊時派發 `quire-template-select` CustomEvent（detail: { template }）。
 *
 * 屬性：
 * - app: 'docs' | 'sheets' | 'slides'
 * - chip-class: 卡片按鈕 CSS 類別（依套件自動預設：qword-tpl-chip / qs-tpl-chip / qp-tpl-chip）
 */
import * as store from '../recent-store.js';
import * as registry from '../template-registry.js';

const APP_CLASS_MAP = {
  docs: { host: 'qword-tpl-gallery', chip: 'qword-tpl-chip', label: 'qword-tpl-chip-label', badge: 'qword-tpl-chip-badge', showLabel: true },
  sheets: { host: 'qs-tpl-gallery', chip: 'qs-tpl-chip', label: 'qs-tpl-chip-label', badge: 'qs-tpl-chip-badge', showLabel: true },
  slides: { host: 'qp-tpl-gallery', chip: 'qp-tpl-chip', label: 'qp-tpl-chip-label', badge: 'qp-tpl-chip-badge', showLabel: false },
};

export class QuireTemplateGalleryElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['app'];
  }

  connectedCallback() {
    const app = this._appKey();
    const cfg = APP_CLASS_MAP[app] || APP_CLASS_MAP.docs;
    this.classList.add(cfg.host);
    if (!this.hasAttribute('aria-label')) {
      this.setAttribute('aria-label', `${app} 模板清單`);
    }
    void this.refresh();
  }

  attributeChangedCallback() {
    if (this.isConnected) void this.refresh();
  }

  _appKey() {
    const raw = String(this.getAttribute('app') || 'docs').toLowerCase();
    return APP_CLASS_MAP[raw] ? raw : 'docs';
  }

  async refresh() {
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

    const templates = registry.getActiveDesignTemplates(app, installed);
    const frag = document.createDocumentFragment();
    for (const tpl of templates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cfg.chip;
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
