/**
 * Quire Web Components 統一註冊入口（零構建、跨框架共用）
 *
 * 遵守 scripts/cache-skew-check.mjs 紅線：全部採用命名空間匯入。
 */
import * as logoMod from './quire-logo.js';
import * as railMod from './quire-rail.js';
import * as storageBarMod from './quire-storage-bar.js';
import * as tplGalleryMod from './quire-template-gallery.js';
import * as embedMod from './quire-embed.js';

export function registerAllQuireComponents() {
  logoMod.registerQuireLogo?.();
  railMod.registerQuireRail?.();
  storageBarMod.registerQuireStorageBar?.();
  tplGalleryMod.registerQuireTemplateGallery?.();
  embedMod.registerQuireEmbedEditors?.();
}

// 載入模組時自動註冊全部 Custom Elements
registerAllQuireComponents();

export const createQuireLogoSvg = logoMod.createQuireLogoSvg;

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (new URLSearchParams(window.location.search).get('embed') === '1') {
      document.documentElement.classList.add('is-embedded');
    }
  } catch { /* ignore */ }
}
