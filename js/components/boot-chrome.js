/**
 * boot-chrome.js — 編輯器頁的**開機必需**元件入口（t_00bdaf2b 開機載入面減重）
 *
 * 為何要有這個檔案、而不是繼續用 components/index.js：
 * index.js 是「一把全註冊」的入口（logo／rail／storage-bar／template-gallery／
 * embed 橋五件套全部求值）。三隻編輯器頁（word／sheet／slides）開機其實只用到
 * **rail＋logo 圖示**兩件事，其餘三件（模板市場儲存列、模板圖庫、嵌入協定）是
 * 「用到才需要」——但靜態匯入讓它們每次都進開機模組圖（含 template-registry
 * 1143 行模板資料與其依賴 ui-dialog）。本檔把開機承載縮到實際需要的那兩件，
 * 其餘由呼叫端經 js/deferred-loader.js 延後載入，且**尚未就緒即呼叫會擲明確錯誤**。
 *
 * 指針相容性（鐵律：不准破 hf_rail_mobile_probe／v10／s9）：
 *   - <quire-rail> 與 <quire-logo> 仍於開機同步註冊（本檔 import 期即 define），
 *     與改造前的時序相同，hf_rail_mobile_probe 的四頁側欄斷言不受影響。
 *   - createQuireIconSvg／createQuireLogoSvg／ensureQuireIconSprite 仍以**同名
 *     匯出**出現，呼叫端的 `typeof quireComponents.createQuireIconSvg === 'function'`
 *     守門語義不變（命名空間再匯出，非具名跨檔 import，合 cache-skew 紅線）。
 *
 * 使用方：js/qword-ui.js／js/qsheet-ui.js／js/qslides-ui.js。
 * 起始頁（home.js）、模板市場（templates-ui.js）、嵌入示範（embed-demo.js）
 * 需要全套元件，照舊用 components/index.js——它們不是「開機零承載」的目標頁。
 */
import * as logoMod from './quire-logo.js';
import * as railMod from './quire-rail.js';

export const createQuireLogoSvg = logoMod.createQuireLogoSvg;
export const createQuireIconSvg = logoMod.createQuireIconSvg;
export const ensureQuireIconSprite = logoMod.ensureQuireIconSprite;

// 具備 customElements 環境才註冊（無 document 的 Node 自檢環境不炸，與 index.js 同口徑）。
if (typeof customElements !== 'undefined' && typeof document !== 'undefined') {
  logoMod.registerQuireLogo?.();
  railMod.registerQuireRail?.();
}

/**
 * 嵌入態標記：?embed=1 時在 <html> 掛 class／attr，CSS（css/m365-shell.css
 * `html.is-embedded .m365-rail`）據此收起側欄。這段原本住在 components/index.js，
 * 現在由本檔負責——它必須**同步**且在骨架繪出前生效，否則嵌入態會先閃一下側欄
 * （v12_embed_probe 的 E3a 量測就是量這個子頁），所以留在開機路徑上，不動時序。
 */
export function markEmbeddedDocument() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    if (new URLSearchParams(window.location.search).get('embed') === '1') {
      document.documentElement.classList.add('is-embedded');
      document.documentElement.setAttribute('data-quire-embed', '1');
      return true;
    }
  } catch { /* location.search 畸形（不可能於本倉場景發生，保留降級不炸） */ }
  return false;
}
