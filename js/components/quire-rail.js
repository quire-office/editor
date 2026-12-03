/**
 * <quire-rail> — Quire Microsoft 365 共用左側應用側邊欄（手機自動轉底部導覽列）
 *
 * 採 Light DOM 模式沿用 css/m365-shell.css，並注入單次零權重基礎樣式（:where(quire-rail.m365-rail)），
 * 確保全站 5 頁結構與官方 Quire Q Logo 100% 同步，且外部獨立引入不破版、不污染宿主樣式。
 *
 * 屬性：
 * - active: 'home' | 'docs' | 'sheets' | 'slides' | 'templates'
 * - mode: 'hub'（首頁，附 data-hub-tab 供即時切換篩選）| 'app'（各編輯器與模板市場，預設）
 * - base-path: 相對路徑前綴，預設 './'
 */
import * as logoMod from './quire-logo.js';

const createQuireLogoSvg = logoMod.createQuireLogoSvg;
const FALLBACK_STYLE_ID = 'quire-rail-fallback-style';

function ensureRailFallbackStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(FALLBACK_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = FALLBACK_STYLE_ID;
  style.textContent = [
    ':where(quire-rail.m365-rail) { display: flex; flex-direction: column; align-items: center; box-sizing: border-box; }',
    '@media (max-width: 768px) { :where(quire-rail.m365-rail) { flex-direction: row; justify-content: space-around; } }',
    'quire-rail[hidden] { display: none; }',
  ].join('\n');
  document.head.prepend(style);
}

const RAIL_ITEMS = [
  { id: 'home', className: 'app-home', label: '首頁', hubTab: 'all', hrefHub: './index.html', hrefApp: './index.html', title: 'Quire 首頁（文件庫）' },
  { divider: true },
  { id: 'docs', className: 'app-word', label: '文件', hubTab: 'word', hrefHub: './word.html?blank=1', hrefApp: './index.html?app=word', hrefSelf: './word.html?blank=1', title: 'Quire Docs（DOCX 文件）' },
  { id: 'sheets', className: 'app-excel', label: '試算表', hubTab: 'sheet', hrefHub: './sheet.html', hrefApp: './index.html?app=sheet', hrefSelf: './sheet.html', title: 'Quire Sheets（XLSX 試算表）' },
  { id: 'slides', className: 'app-ppt', label: '簡報', hubTab: 'slides', hrefHub: './slides.html', hrefApp: './index.html?app=slides', hrefSelf: './slides.html', title: 'Quire Slides（PPTX 簡報）' },
  { spacer: true },
  { divider: true },
  { id: 'templates', className: 'app-templates', label: '模板', hubTab: null, hrefHub: './templates.html', hrefApp: './templates.html', hrefSelf: './templates.html', title: 'Quire 模板市場（下載與管理三套件模板）' },
];

function joinBase(base, rel) {
  if (!base || base === './') return rel;
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  return cleanBase + rel.replace(/^\.\//, '');
}

export class QuireRailElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['active', 'mode', 'base-path'];
  }

  connectedCallback() {
    ensureRailFallbackStyles();
    this.classList.add('m365-rail');
    if (!this.hasAttribute('role')) this.setAttribute('role', 'navigation');
    if (!this.hasAttribute('aria-label')) this.setAttribute('aria-label', 'Quire 應用程式切換');
    this.render();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (this.isConnected && oldVal !== newVal) this.render();
  }

  render() {
    if (typeof document === 'undefined') return;
    const active = String(this.getAttribute('active') || 'home').toLowerCase();
    const mode = String(this.getAttribute('mode') || 'app').toLowerCase();
    const basePath = this.getAttribute('base-path') || './';

    const frag = document.createDocumentFragment();
    for (const item of RAIL_ITEMS) {
      if (item.spacer) {
        const sp = document.createElement('div');
        sp.className = 'm365-rail-spacer';
        sp.setAttribute('aria-hidden', 'true');
        frag.appendChild(sp);
        continue;
      }
      if (item.divider) {
        const div = document.createElement('div');
        div.className = 'm365-rail-divider';
        div.setAttribute('role', 'separator');
        frag.appendChild(div);
        continue;
      }

      const isActive = item.id === active;
      const a = document.createElement('a');
      a.className = `m365-rail-item ${item.className}${isActive ? ' active' : ''}`;
      const rawHref = mode === 'hub'
        ? item.hrefHub
        : (isActive && item.hrefSelf ? item.hrefSelf : item.hrefApp);
      a.href = joinBase(basePath, rawHref);
      a.title = item.title;
      if (mode === 'hub' && item.hubTab) {
        a.setAttribute('data-hub-tab', item.hubTab);
      }
      if (isActive) {
        a.setAttribute('aria-current', 'page');
      }

      if (typeof createQuireLogoSvg === 'function') {
        const svg = createQuireLogoSvg(item.id);
        if (svg) a.appendChild(svg);
      }
      const span = document.createElement('span');
      span.textContent = item.label;
      a.appendChild(span);

      a.addEventListener('click', (e) => {
        const ev = new CustomEvent('quire-rail-navigate', {
          bubbles: true,
          cancelable: true,
          detail: { id: item.id, href: a.href },
        });
        if (!this.dispatchEvent(ev)) {
          e.preventDefault();
        }
      });

      frag.appendChild(a);
    }

    this.replaceChildren(frag);
  }
}

export function registerQuireRail() {
  if (typeof customElements !== 'undefined' && !customElements.get('quire-rail')) {
    customElements.define('quire-rail', QuireRailElement);
  }
}
