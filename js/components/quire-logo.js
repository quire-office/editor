/**
 * <quire-logo> — Quire 官方品牌 Q Logo Web Component（單一事實來源）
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

export function createQuireLogoSvg(app = 'home', size = null) {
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

export class QuireLogoElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['app', 'size'];
  }

  connectedCallback() {
    this.style.display = 'inline-flex';
    this.style.alignItems = 'center';
    this.style.justifyContent = 'center';
    this.render();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.render();
  }

  render() {
    const app = this.getAttribute('app') || 'home';
    const size = this.getAttribute('size') || '24';
    this.replaceChildren(createQuireLogoSvg(app, size));
  }
}

export function registerQuireLogo() {
  if (typeof customElements !== 'undefined' && !customElements.get('quire-logo')) {
    customElements.define('quire-logo', QuireLogoElement);
  }
}
