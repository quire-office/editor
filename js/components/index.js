/**
 * Quire Web Components 統一註冊入口（零構建、跨框架共用、SSR/Node 安全）
 *
 * 遵守 scripts/cache-skew-check.mjs 紅線：全部採用命名空間匯入。
 */
import * as logoMod from './quire-logo.js';
import * as railMod from './quire-rail.js';
import * as storageBarMod from './quire-storage-bar.js';
import * as tplGalleryMod from './quire-template-gallery.js';
import * as embedMod from './quire-embed.js';

export function registerAllQuireComponents() {
  if (typeof customElements === 'undefined') return;
  logoMod.registerQuireLogo?.();
  railMod.registerQuireRail?.();
  storageBarMod.registerQuireStorageBar?.();
  tplGalleryMod.registerQuireTemplateGallery?.();
  embedMod.registerQuireEmbedEditors?.();
}

// 僅於具備瀏覽器 customElements 環境下自動冪等註冊（無 document / SSR 環境不炸）
if (typeof customElements !== 'undefined' && typeof document !== 'undefined') {
  registerAllQuireComponents();
}

export const createQuireLogoSvg = logoMod.createQuireLogoSvg;
export const createQuireIconSvg = logoMod.createQuireIconSvg;
export const ensureQuireIconSprite = logoMod.ensureQuireIconSprite;

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (new URLSearchParams(window.location.search).get('embed') === '1') {
      document.documentElement.classList.add('is-embedded');
      document.documentElement.setAttribute('data-quire-embed', '1');
    }
  } catch { /* ignore */ }
}
