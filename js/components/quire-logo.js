/**
 * <quire-logo> — Quire 官方品牌 Q Logo Web Component（單一事實來源）
 * 並提供全站共用 Fluent 向量圖示 <symbol> Sprite 與 createElementNS 工廠（零 innerHTML）。
 *
 * 屬性：
 * - app: 'home' | 'docs' | 'sheets' | 'slides' | 'templates'（預設 'home'）
 * - size: 數字 px（預設 24）
 */

export const QUIRE_Q_PATH_PRIMARY =
  'M 56.91 55.77 L 56.91 196.57 L 176.0 196.8 L 194.97 214.17 L 200.69 208.0 L 145.14 151.09 L 144.69 167.31 L 84.8 166.86 L 84.8 85.03 L 155.89 84.57 L 156.57 56.0 Z';
export const QUIRE_Q_PATH_ACCENT =
  'M 157.26 55.77 L 156.8 95.54 L 167.54 96.46 L 167.54 157.71 L 204.34 195.89 L 220.11 195.89 L 197.49 171.43 L 197.49 96.46 Z';

export const QUIRE_APP_COLORS = {
  home: ['#111111', '#C43120'],
  docs: ['#185ABD', '#41A5EE'],
  word: ['#185ABD', '#41A5EE'],
  sheets: ['#107C41', '#33C481'],
  excel: ['#107C41', '#33C481'],
  slides: ['#C43E1C', '#F3835D'],
  ppt: ['#C43E1C', '#F3835D'],
  templates: ['#6B4EFF', '#A78BFA'],
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const SHARED_SPRITE_ID = 'quire-shared-icon-sprite';

const SHARED_ICON_SPECS = {
  'quire-ico-chevron-up': [
    { tag: 'path', attrs: { d: 'M5.5 15 12 8.5 18.5 15', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' } },
  ],
  'quire-ico-chevron-down': [
    { tag: 'path', attrs: { d: 'M5.5 9 12 15.5 18.5 9', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' } },
  ],
  'quire-ico-more': [
    { tag: 'circle', attrs: { cx: '5.5', cy: '12', r: '1.9', fill: 'currentColor' } },
    { tag: 'circle', attrs: { cx: '12', cy: '12', r: '1.9', fill: 'currentColor' } },
    { tag: 'circle', attrs: { cx: '18.5', cy: '12', r: '1.9', fill: 'currentColor' } },
  ],
  'quire-ico-search': [
    { tag: 'circle', attrs: { cx: '10.5', cy: '10.5', r: '6', stroke: 'currentColor', 'stroke-width': '1.9', fill: 'none' } },
    { tag: 'path', attrs: { d: 'M15.2 15.2 20 20', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', fill: 'none' } },
  ],
  'quire-ico-format-edit': [
    // Fluent 風格「A＋編輯筆」向量圖示（取代 A✎ 符號字元）
    { tag: 'path', attrs: { d: 'M3.5 18.5 8 6h1.6l4.5 12.5M5.2 14.2h7.2', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' } },
    { tag: 'path', attrs: { d: 'M14.8 17.5 19.8 12.5l1.7 1.7-5 5-2.3.6.6-2.3Z', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linejoin': 'round', fill: 'none' } },
  ],
  'quire-ico-play': [
    { tag: 'path', attrs: { d: 'M7 5.5v13l11-6.5-11-6.5Z', fill: 'currentColor' } },
  ],
};

/**
 * 冪等掛載全站共用 <symbol> SVG Sprite（純 createElementNS，零 innerHTML，無 document 不炸）。
 */
export function ensureQuireIconSprite() {
  if (typeof document === 'undefined' || !document.body) return null;
  let sprite = document.getElementById(SHARED_SPRITE_ID);
  if (sprite) return sprite;

  sprite = document.createElementNS(SVG_NS, 'svg');
  sprite.id = SHARED_SPRITE_ID;
  sprite.setAttribute('aria-hidden', 'true');
  sprite.setAttribute('focusable', 'false');
  sprite.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;';

  for (const [id, shapes] of Object.entries(SHARED_ICON_SPECS)) {
    const sym = document.createElementNS(SVG_NS, 'symbol');
    sym.id = id;
    sym.setAttribute('viewBox', '0 0 24 24');
    for (const s of shapes) {
      const node = document.createElementNS(SVG_NS, s.tag);
      for (const [k, v] of Object.entries(s.attrs)) {
        node.setAttribute(k, v);
      }
      sym.appendChild(node);
    }
    sprite.appendChild(sym);
  }
  document.body.prepend(sprite);
  return sprite;
}

/**
 * 以共用 <symbol>＋<use> 建立向量圖示 SVG（純 createElementNS，零 innerHTML，無 document 安全回 null）。
 */
export function createQuireIconSvg(iconId, { width = 16, height = 16, color = null, className = '' } = {}) {
  if (typeof document === 'undefined') return null;
  ensureQuireIconSprite();
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (className) svg.setAttribute('class', className);
  if (color) svg.style.color = color;

  const use = document.createElementNS(SVG_NS, 'use');
  const href = `#${String(iconId || '').replace(/^#/, '')}`;
  use.setAttribute('href', href);
  svg.appendChild(use);
  return svg;
}

export function createQuireLogoSvg(app = 'home', size = null) {
  if (typeof document === 'undefined') return null;
  const key = String(app || 'home').toLowerCase();
  const [c1, c2] = QUIRE_APP_COLORS[key] || QUIRE_APP_COLORS.home;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('aria-hidden', 'true');
  if (size) {
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
  }
  const p1 = document.createElementNS(SVG_NS, 'path');
  p1.setAttribute('fill', c1);
  p1.setAttribute('d', QUIRE_Q_PATH_PRIMARY);
  const p2 = document.createElementNS(SVG_NS, 'path');
  p2.setAttribute('fill', c2);
  p2.setAttribute('d', QUIRE_Q_PATH_ACCENT);
  svg.appendChild(p1);
  svg.appendChild(p2);
  return svg;
}

const LOGO_CSS = `
:host {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
  vertical-align: middle;
}
:host([hidden]) {
  display: none;
}
svg {
  display: block;
}
`;

let _logoSheet = null;
function getLogoSheet() {
  if (_logoSheet) return _logoSheet;
  if (typeof CSSStyleSheet !== 'undefined') {
    try {
      const s = new CSSStyleSheet();
      s.replaceSync(LOGO_CSS);
      _logoSheet = s;
      return _logoSheet;
    } catch {
      return null;
    }
  }
  return null;
}

export class QuireLogoElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['app', 'size'];
  }

  constructor() {
    super();
    if (typeof this.attachShadow === 'function') {
      const root = this.attachShadow({ mode: 'open' });
      const sheet = getLogoSheet();
      if (sheet && 'adoptedStyleSheets' in root) {
        root.adoptedStyleSheets = [sheet];
      } else if (typeof document !== 'undefined') {
        const styleEl = document.createElement('style');
        styleEl.textContent = LOGO_CSS;
        root.appendChild(styleEl);
      }
      this._mount = root;
    } else {
      this._mount = this;
    }
  }

  connectedCallback() {
    this.render();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (this.isConnected && oldVal !== newVal) this.render();
  }

  render() {
    if (typeof document === 'undefined') return;
    const app = this.getAttribute('app') || 'home';
    const size = this.getAttribute('size') || '24';
    const svg = createQuireLogoSvg(app, size);
    if (!svg) return;
    if (this._mount && this._mount !== this) {
      const oldSvg = this._mount.querySelector('svg');
      if (oldSvg) oldSvg.replaceWith(svg);
      else this._mount.appendChild(svg);
    } else {
      this.replaceChildren(svg);
    }
  }
}

export function registerQuireLogo() {
  if (typeof customElements !== 'undefined' && !customElements.get('quire-logo')) {
    customElements.define('quire-logo', QuireLogoElement);
  }
}
