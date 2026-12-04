/**
 * QWord UI DOM 綁定層 (AGY-U2)
 * 負責 DOM 事件接聽、Ribbon 標籤與鍵盤無障礙操作、標尺拖曳回饋、縮放變換、
 * 自訂 Tooltip 與彈出面板（表格網格、色盤、符號選擇器）。
 *
 * U2 增強：
 * - 整合 EngineAdapter 真引擎（WasmEngine / wasm 載入）
 * - 開檔管線（檔案選擇器與拖放上傳、validateDocumentFile 檢驗）
 * - 真分頁 Canvas 渲染堆疊（取代靜態 mock 頁）
 * - 點擊定位（caret_at_json）與游標繪製（caret_rect_json）
 * - 鍵盤輸入閉環（type / backspace / enter / undo / redo / save）
 * - QAT 標題與狀態列即時資訊同步（頁數、字數、定案狀態）
 */

// cache-skew 紅線（scripts/cache-skew-check.mjs）：同站 JS 一律命名空間匯入＋
// 解構，混合快取下缺符號只降級不整頁死（11-30 生產事故實錄，詳見 js/home.js 頭註）。
import * as coreMod from './qword-core.js';
import * as adapterMod from './engine-adapter.js';
const { QWordCore, TABS, DEPENDENCY_MAP } = coreMod;
const { EngineAdapter, getBlankDocxBytes, getDefaultSampleBytes, UNDERLINE_KINDS } = adapterMod;
// C4 起始頁：本機最近清單（IndexedDB）。僅在瀏覽器環境載入；Node 自檢環境
// （無 indexedDB）import 安全——模組內所有操作都在被呼叫時才碰 indexedDB。
import * as recentStore from './recent-store.js';
import * as docFormats from './doc-formats.js';
// t_00bdaf2b 開機載入面減重：開機只同步承載「畫面一定看得到」的共用殼（側欄 rail
// ＋Q Logo 圖示）。模板註冊表／模板圖庫／嵌入協定橋改經 js/deferred-loader.js 延後
// 載入——未就緒即呼叫會擲 QuireModuleNotReadyError（code=MODULE_NOT_READY），
// 不是 undefined.foo 的 TypeError（卡面鐵律：不准靜默失敗）。
import * as quireComponents from './components/boot-chrome.js';
import * as deferred from './deferred-loader.js';
// qword-image-tools／qword-page-setup（合計 ~46KB）不在開機同步載入：
// 由 _initWordOfficeExtras() 於閒置時 dynamic import（v12_boot_rss_probe 的
// M4 開機位元組封頂在案；這兩個功能只在用戶碰圖片／版面設定時才需要）。

// 嵌入態標記於**模組求值期**同步生效（早於 DOMContentLoaded 繪出側欄）：CSS 靠
// html.is-embedded 收起 .m365-rail，晚一步嵌入 iframe 就會閃一下側欄。原本這段住在
// components/index.js 的求值期，改造後必須保持同一時序——這是時序約定，不是清理項。
const DOCS_IS_EMBEDDED = quireComponents.markEmbeddedDocument();

// 延遲模組登記：key 是契約的一部分（探針按 key 查狀態），改動要同步 tests/。
deferred.defineDeferredModule('template-registry', () => import('./template-registry.js'));
deferred.defineDeferredModule('design-tools', () => import('./components/quire-template-gallery.js'));
deferred.defineDeferredModule('embed-bridge', () => import('./components/quire-embed-bridge.js'));

/**
 * 「設計」頁籤專用：確保模板註冊表＋<quire-template-gallery> 已就緒，並把選取事件
 * 接到文件模板套用器。冪等（同一載入共用 in-flight Promise）、失敗必報（誠實錯誤
 * 路徑見 js/deferred-loader.js 鐵律 2），呼叫端一律 await 或自行 catch 出提示。
 */
function ensureDocsDesignTools(ui) {
  if (ui._designToolsPromise) return ui._designToolsPromise;
  ui._designToolsPromise = (async () => {
    const galleryMod = await deferred.loadDeferredModule('design-tools');
    galleryMod.registerQuireTemplateGallery?.();
    const host = document.getElementById('qword-design-template-gallery');
    if (host && !host.__qwordTplBound) {
      host.__qwordTplBound = true;
      host.addEventListener('quire-template-select', (ev) => {
        if (ev.detail && ev.detail.template) void ui._applyDocsTemplate(ev.detail.template);
      });
    }
    return galleryMod;
  })();
  // 失敗不可被吞：失敗原因留在事件裡，但清掉這筆記帳（記憶體中的 in-flight Promise），
  // 讓使用者再點一次設計頁籤能真的重試，而不是永久卡在一個已失敗的 Promise 上。
  ui._designToolsPromise.catch(() => { ui._designToolsPromise = null; });
  return ui._designToolsPromise;
}

/**
 * 依 ?tpl=<id> 開模板：需要 template-registry，故先載入再解析。載入失敗時
 * **照樣落回空白文件**（不留灰底黑洞），同時 showFormatHint 誠實告知失敗原因——
 * 「悄悄顯示空白」與「悄悄什麼都不做」同樣是把失敗藏起來。
 */
async function openDocsTemplateById(ui, templateId) {
  const registry = await deferred.loadDeferredModule('template-registry');
  const tpl = await registry.resolveTemplateById(templateId, recentStore);
  if (ui._bootLoadClaimed) return;
  if (tpl && tpl.app === 'docs') {
    await ui._applyDocsTemplate(tpl);
  } else {
    await ui.loadBlankDocument().catch(() => {});
  }
}

/**
 * 檔名副檔名 → MIME（僅在瀏覽器未給 file.type 時備援使用）。
 * 只列引擎 validate_media 認可的格式；其餘回 null 讓上層如實回報不支援，
 * 不用 octet-stream 蒙混過外殼檢查（檔頭與 MIME 相符與否由引擎最終裁決）。
 */
function mimeFromName(name) {
  const ext = String(name || '').split('.').pop().toLowerCase();
  const MAP = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
  return MAP[ext] ?? null;
}

export class QWordUI {
  constructor() {
    // U5-m：fitPageWidth 用 lazy getter 向 shell 要錨點（構造期 DOM 未抓，必須
    // 呼叫時才解析）。錨＝滾動視窗 .qword-workspace（overflow:auto 的可視寬），
    // 不是 pageContainer——後者是內容寬（794px），拿它算等于沒算（run 93 實錄
    // 96%＝(794−32)/794，塞不進 390px 手機視窗）。
    this.core = new QWordCore({ getFitWidthEl: () => document.querySelector('.qword-workspace') || this.pageContainer });
    this.adapter = new EngineAdapter();
    this.activePopover = null;
    this.rulerDragState = null;
    this.pageWrappers = [];
    // U4e S1：巢狀表游標拒絕旗標（resolveRootSlot 記、_requireTableTarget 消費）
    this._nestedCaretBlocked = false;
    // U6-MAC-IME：合成窗自持旗標（compositionstart/update 設真、compositionend 或
    // watchdog 清假）＋入文點快照＋合成回顯元素。宣告於構造期：keydown handler 與
    // 探針都要在第一次合成事件之前就能讀到確定的 false，不可依賴 undefined 摺疊。
    this._composing = false;
    this._compositionStartCaret = null;
    this._compositionWatchdog = null;
    this.compositionEl = null;
    this._ac = new AbortController();
    this._dragRafId = null;
    this._reanchorRafId = null;
    // H1：單飛載入序號與啟動認領旗標，確保 pending／sample／blank 載入互斥、晚到不覆蓋新開文件
    this._loadSeq = 0;
    this._bootLoadClaimed = false;

    // 將核心、外殼與引擎適配器掛載至 window 供探針與外部腳本呼叫
    window.QWordCore = this.core;
    window.QWordEngine = this.adapter;
    window.QWordShell = {
      core: this.core,
      adapter: this.adapter,
      onCommand: (cmdId, payload = {}) => {
        const safeCmd = typeof CSS !== 'undefined' && CSS.escape
          ? CSS.escape(String(cmdId))
          : String(cmdId).replace(/"/g, '\\"');
        const btn = document.querySelector(`[data-command="${safeCmd}"]`);
        const req = btn ? btn.getAttribute('data-requirement') : null;
        return this.dispatchCommand(cmdId, payload, req);
      },
      getState: () => this.core.getState(),
      getLog: () => this.core.getLog(),
      openFile: (bytes, name) => this.loadFile(bytes, name),
      openDefaultSample: () => this.loadDefaultSample(),
      // 探針面：直接設 adapter.caret/selection 後需要手動重繪（UI 只在事件迴路
      // 內自繪；探針直寫狀態不經過事件）。不承載任何使用者可見職能。
      render: () => { this.renderCaret(); this.renderSelection(); }
    };
    window.__qwordLog = this.core.commandLog;

    this.initDOM();
    this.bindEvents();
    this._initWordOfficeExtras();
    this.renderRulerTicks();
    this._initMobileOfficeChrome();
    this.syncStateToUI();
    if (typeof window !== 'undefined') {
      // M1 修復：這三條監聽原本**沒綁 this._ac.signal** → destroy() 的 abort()
      // 解不掉它們，整個 QWordUI 實例（含 adapter/wasm 引用）被閉包永久釘住。
      const sig = { signal: this._ac.signal };
      // M2 修復：捲動/縮放每顆事件都同步重算尺標（含 getPaper()＋整頁 DisplayList
      // 反序列化）→ 高刷螢幕下每幀好幾輪。改 rAF 節流：同幀內多顆事件合併一次。
      let rulerRaf = 0;
      const syncRulerSoon = () => {
        if (rulerRaf) return;
        rulerRaf = requestAnimationFrame(() => {
          rulerRaf = 0;
          this.syncRulerGeometry();
        });
      };
      syncRulerSoon.cancel = () => { if (rulerRaf) { cancelAnimationFrame(rulerRaf); rulerRaf = 0; } };
      this._syncRulerSoon = syncRulerSoon;
      window.addEventListener('resize', syncRulerSoon, sig);
      if (this.viewportEl) this.viewportEl.addEventListener('scroll', syncRulerSoon, { passive: true, ...sig });
      const wsScroll = document.querySelector('.qword-workspace');
      if (wsScroll) wsScroll.addEventListener('scroll', syncRulerSoon, { passive: true, ...sig });
      // 承襲 fddd5d5（探針 M8）：觸控選取操作列是 position:fixed，而反白畫在會捲動的
      // 頁面層內。捲動時必須重排它的位置（選取滾出視窗則收列），否則列會脫離選取
      // 懸在半空。節流比照上方 syncRulerSoon：一幀最多重排一次。
      let touchBarRaf = 0;
      const positionTouchBarSoon = () => {
        if (touchBarRaf || !this._touchBarEl) return;
        touchBarRaf = requestAnimationFrame(() => { touchBarRaf = 0; this._positionTouchBar(); });
      };
      positionTouchBarSoon.cancel = () => { if (touchBarRaf) { cancelAnimationFrame(touchBarRaf); touchBarRaf = 0; } };
      this._positionTouchBarSoon = positionTouchBarSoon;
      if (this.viewportEl) this.viewportEl.addEventListener('scroll', positionTouchBarSoon, { passive: true, ...sig });
      if (wsScroll) wsScroll.addEventListener('scroll', positionTouchBarSoon, { passive: true, ...sig });
      // H4 修復（1）：.qword-page-container 有 `transition: transform 0.1s ease-out`，
      // 縮放同步只排一個 rAF（≈16ms）就去讀 getBoundingClientRect() → 讀到過渡
      // 中途尺寸，水平與垂直尺標**永久錯位**直到下次捲動。補 transitionend 重算。
      if (this.pageContainer) {
        this.pageContainer.addEventListener('transitionend', (e) => {
          if (e.propertyName === 'transform') this.syncRulerGeometry();
        }, sig);
      }
    }

    // 異步預載入 wasm 引擎
    this.adapter.init().catch(err => {
      console.warn('[QWordUI] Wasm 預先初始化提醒:', err);
    });
  }

  dispatchCommand(cmdId, payload = {}, req = null) {
    const res = this.core.onCommand(cmdId, payload, req);
    window.__qwordLog = this.core.commandLog;
    const logPayload = (payload && typeof payload === 'object')
      ? Object.fromEntries(Object.entries(payload).map(([k, v]) => {
          if (v instanceof Uint8Array || ArrayBuffer.isView(v)) {
            return [k, `[${v.constructor?.name || 'Binary'}(${v.byteLength} bytes)]`];
          }
          if (v instanceof ArrayBuffer) {
            return [k, `[ArrayBuffer(${v.byteLength} bytes)]`];
          }
          return [k, v];
        }))
      : payload;
    console.log(`[QWordShell] 指令: ${cmdId}`, {
      requirement: res.requirement,
      handled: res.handled,
      payload: logPayload
    });
    return res;
  }

  destroy() {
    this._ac.abort();
    this._disarmCompositionWatchdog();
    // M1 修復：destroy 原本沒清 rAF 節流、沒關右鍵選單、沒收邊界導引線 →
    // 導覽線與浮層殘留在 DOM（且 _hMarginGuidelineEl 還被已死實例閉抱住）。
    if (this._syncRulerSoon) this._syncRulerSoon.cancel();
    // 承襲 fddd5d5（探針 M8）：操作列的捲動重排也是 rAF 節流，destroy 時同樣要退訂，
    // 否則排佇列裡的回調會在實例已死後再呼一次 _positionTouchBar。
    if (this._positionTouchBarSoon) this._positionTouchBarSoon.cancel();
    this._closeWordContextMenu();
    if (this._hMarginGuidelineEl) { this._hMarginGuidelineEl.remove(); this._hMarginGuidelineEl = null; }
    if (this._dragRafId) {
      cancelAnimationFrame(this._dragRafId);
      this._dragRafId = null;
    }
    if (this._reanchorRafId) {
      cancelAnimationFrame(this._reanchorRafId);
      this._reanchorRafId = null;
    }
    if (this._formatHintTimer) {
      clearTimeout(this._formatHintTimer);
      this._formatHintTimer = null;
    }
    this._hideComposition();
    if (this.tooltipEl) {
      this.tooltipEl.remove();
      this.tooltipEl = null;
    }
    if (this.adapter && typeof this.adapter.dispose === 'function') {
      this.adapter.dispose();
    }
  }

  initDOM() {
    this.appEl = document.querySelector('.qword-app');
    this.tabButtons = Array.from(document.querySelectorAll('.qword-tab-btn:not(.is-file)'));
    this.tabPanels = Array.from(document.querySelectorAll('.qword-tab-panel'));
    this.pageContainer = document.querySelector('.qword-page-container');
    this.zoomSlider = document.querySelector('.qword-zoom-slider');
    this.zoomPercentEl = document.querySelector('.qword-zoom-percent');
    this.rulerContainer = document.querySelector('.qword-ruler-container');
    this.rulerTrack = document.querySelector('.qword-ruler-track');
    this.rulerBody = document.querySelector('.qword-ruler-body');
    this.guidelineEl = document.querySelector('.qword-indent-guideline');

    // U2 真引擎相關 DOM
    this.viewportEl = document.querySelector('.qword-workspace-viewport');
    this.fileInput = document.getElementById('qword-file-input');
    this.mockPageEl = document.querySelector('.qword-doc-mock');
    this.loadingSheetEl = document.getElementById('qword-loading-sheet');
    this.inputSink = document.getElementById('qword-input-sink');
    this.qatTitleEl = document.querySelector('.qword-qat-title');
    this.statusPageEl = document.querySelector('.qword-status-page-text');
    this.statusWordEl = document.querySelector('.qword-status-word-text');
    this.statusSettledEl = document.querySelector('.qword-status-settled-text');
    // H3：綁定 statusMsgEl 至既有狀態列提示出口（.qword-status-hint / showFormatHint），
    // 讓所有狀態回饋寫入真的顯示而非死碼。
    const self = this;
    this.statusMsgEl = {
      get textContent() {
        return document.querySelector('.qword-status-hint-text')?.textContent || '';
      },
      set textContent(val) {
        if (val) self.showFormatHint(String(val));
      },
    };

    // 建立全域 Tooltip DOM
    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'qword-tooltip';
    this.tooltipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(this.tooltipEl);
  }

  bindEvents() {
    // 監聽 Core 狀態改變
    this.core.subscribe((type, data) => {
      this.syncStateToUI(type, data);

      if (type === 'file:save') {
        this.saveCurrentDoc();
      } else if (type === 'file:save-as') {
        this.openSaveAsDialog();
      } else if (type === 'file:open') {
        // U4d L2：開檔請求前先主動清掉圖片選取態——殘留的 imagePickMode 會讓
        // 這次開檔被誤判成圖片插入（圖片鈕取消後 change 不觸發，旗標卡在 true）
        this.resetImagePickMode();
        if (this.fileInput) this.fileInput.click();
      } else if (type === 'file:open-sample') {
        this.loadDefaultSample();
      } else if (type === 'file:new-blank') {
        this.loadBlankDocument();
      } else if (type === 'edit:undo') {
        this.handleUndo();
      } else if (type === 'edit:redo') {
        this.handleRedo();
      } else if (type === 'edit:type') {
        this.handleType(data);
      } else if (type === 'edit:backspace') {
        this.handleBackspace();
      } else if (type === 'edit:enter') {
        this.handleEnter();
      } else if (type === 'format:bold') {
        this.handleFormatBold(data);
      } else if (type === 'format:italic') {
        this.handleFormatItalic(data);
      } else if (type === 'format:font-color') {
        this.handleFormatColor(data);
      } else if (type === 'format:underline') {
        this.handleFormatUnderline(data);
      } else if (type === 'format:underline-style') {
        // U4f：core 臂已驗過形態合法性（canonical 六形態才匯流），本層只管落地。
        this.handleFormatUnderlineStyle(data);
      } else if (type === 'format:strikethrough') {
        this.handleFormatStrikethrough(data);
      } else if (type === 'format:vert-align') {
        this.handleFormatVertAlign(data);
      } else if (type === 'format:highlight') {
        this.handleFormatHighlight(data);
      } else if (type === 'font:family') {
        this.handleSetFontFamily(data);
      } else if (type === 'font:clear-formatting') {
        this.handleClearDirectFormatting();
      } else if (type === 'font:grow') {
        this.handleGrowFont();
      } else if (type === 'font:shrink') {
        this.handleShrinkFont();
      } else if (type === 'font:size') {
        this.handleSetFontSize(data);
      } else if (type === 'paragraph:align') {
        this.handleAlign(data);
      } else if (type === 'paragraph:line-spacing') {
        this.handleLineSpacing(data);
      } else if (type === 'paragraph:indent-step') {
        this.handleIndentStep(data);
      } else if (type === 'insert:page-break') {
        this.handleInsertPageBreak();
      } else if (type === 'layout:margins') {
        this.handleLayoutMargins(data);
      } else if (type === 'layout:orientation') {
        this.handleLayoutOrientation(data);
      } else if (type === 'layout:size') {
        this.handleLayoutSize(data);
      } else if (type === 'layout:columns') {
        this.handleLayoutColumns(data);
      } else if (type === 'layout:breaks') {
        this.handleLayoutBreaks(data);
      } else if (type === 'references:insert-note') {
        this.handleInsertNote(data);
      } else if (type === 'status:word-count') {
        this.openWordCountDialog();
      } else if (type === 'editing:select-all') {
        this.handleSelectAll();
      } else if (type === 'editing:find') {
        this.openFindReplaceBar(Boolean(data && data.replace));
      } else if (type === 'clipboard:copy') {
        this.handleClipboardCopy(false);
      } else if (type === 'clipboard:cut') {
        this.handleClipboardCopy(true);
      } else if (type === 'clipboard:paste') {
        this.handleClipboardPaste();
      } else if (type === 'clipboard:paste-special') {
        this.handleClipboardPastePlainText();
      } else if (type === 'clipboard:format-painter') {
        this.handleFormatPainter();
      } else if (type === 'style:apply') {
        this.handleApplyStyle(data);
      } else if (type === 'table:grid-insert') {
        this.handleInsertTable(data);
      } else if (type === 'table:row-col-mutate') {
        this.handleTableRowCol(data);
      } else if (type === 'table:props-apply') {
        this.handleTableProps(data);
      } else if (type === 'cell:props-apply') {
        this.handleCellProps(data);
      } else if (type === 'image:inline-insert') {
        this.handleInlineImageInsert(data);
      } else if (type === 'image:pick-request') {
        this.requestImageFilePick();
      } else if (type === 'table:row-col-rejected') {
        // U4d L8（S3-8）：core 對非法行列參數派發拒絕事件，舊版 UI 零監聽——
        // 用戶點了按鈕畫面完全靜默，這是把失敗藏起來。補監聽＋彈窗＋失敗日誌。
        this.handleCoreRejected('行列操作被拒', data);
      } else if (type === 'table:props-rejected') {
        this.handleCoreRejected('表格／儲存格屬性變更被拒', data);
      } else if (type === 'image:inline-rejected') {
        this.handleCoreRejected('圖片插入被拒', data);
      } else if (type === 'symbol:insert') {
        if (data && data.char) {
          this.handleType({ text: data.char });
        }
      } else if (type === 'page:change') {
        if (this.statusPageEl && data) {
          this.statusPageEl.textContent = `第 ${data.currentPage} 頁，共 ${data.pageCount} 頁`;
        }
        this.scrollToPage(data.currentPage - 1);
      } else if (type === 'zoom:change') {
        this._scheduleReanchorInputSink();
      } else if (type === 'design:open-market') {
        if (new URLSearchParams(location.search).get('embed') === '1') {
          if (typeof this.showFormatHint === 'function') {
            this.showFormatHint('嵌入模式不允許跳離編輯器，請由宿主頁面呼叫 loadTemplate 切換模板');
          }
        } else {
          window.location.href = './templates.html?app=docs';
        }
      } else if (type === 'command' && data) {
        if (data.cmdId === 'help:open') {
          const helpModal = document.getElementById('modal-help');
          if (helpModal) helpModal.classList.add('open');
        } else if (data.cmdId === 'help:close') {
          const helpModal = document.getElementById('modal-help');
          if (helpModal) helpModal.classList.remove('open');
        } else if (data.cmdId === 'error:close') {
          const errModal = document.getElementById('modal-error');
          if (errModal) errModal.classList.remove('open');
        }
      }
    });

    const sig = { signal: this._ac.signal };

    // 1. 全域指令按鈕委派
    document.addEventListener('click', (e) => {
      // 關閉點擊外部的 popover
      if (this.activePopover && !this.activePopover.contains(e.target) && !e.target.closest('[data-popover-target]')) {
        this.closeAllPopovers();
      }

      const btn = e.target.closest('button[data-command]');
      if (!btn) return;

      const cmdId = btn.getAttribute('data-command');
      const req = btn.getAttribute('data-requirement') || 'live';
      // U4c：表格／儲存格家族鈕帶上「游標反查」座標當 payload（E 卡
      // table_locator_json 綁定）；游標不在任何根表格格內時回空物件，由 core
      // 驗證層依各命令真實需求決定降級或請呼叫端補座標——外殼不猜座標。
      // 帶 data-popover-target 的鈕（cell:shading 等）在 initPopovers 已
      // stopPropagation，不會走到這裡雙重下單（insert:table 同款先例）。
      this.dispatchCommand(cmdId, this._tableCommandPayload(cmdId), req);
    }, sig);

    // 2. Ribbon 標籤鍵盤導航（點擊由全域 button[data-command] 委派單次處理，避免雙重派發）
    this.tabButtons.forEach((btn, index) => {
      btn.addEventListener('keydown', (e) => {
        let nextIndex = null;
        if (e.key === 'ArrowRight') {
          nextIndex = (index + 1) % this.tabButtons.length;
        } else if (e.key === 'ArrowLeft') {
          nextIndex = (index - 1 + this.tabButtons.length) % this.tabButtons.length;
        } else if (e.key === 'Home') {
          nextIndex = 0;
        } else if (e.key === 'End') {
          nextIndex = this.tabButtons.length - 1;
        }

        if (nextIndex !== null) {
          e.preventDefault();
          this.tabButtons[nextIndex].focus();
          const targetTab = this.tabButtons[nextIndex].getAttribute('data-tab-target');
          this.dispatchCommand(`tab:switch:${targetTab}`, {}, 'live');
        }
      });
    });

    // 3. Tooltip 懸浮處理
    document.addEventListener('mouseover', (e) => {
      const target = e.target.closest('button, [data-tooltip], [data-requirement]');
      if (!target || !document.body.contains(target)) return;

      const label = target.getAttribute('aria-label') || target.getAttribute('title') || target.innerText.trim();
      const req = target.getAttribute('data-requirement');
      const shortcut = target.getAttribute('data-shortcut');

      if (!label && !req) return;

      this.showTooltip(target, label, req, shortcut);
    }, sig);

    document.addEventListener('mouseout', (e) => {
      const target = e.target.closest('button, [data-tooltip], [data-requirement]');
      if (target) {
        this.hideTooltip();
      }
    }, sig);

    // 4. 縮放控制項事件（zoom:in / zoom:out / zoom:fit-width 與 view:mode:* 皆為
    //    button[data-command]，由全域委派單次處理，移除重複直綁以修 ±20% 跳變）
    if (this.zoomSlider) {
      this.zoomSlider.addEventListener('input', (e) => {
        this.dispatchCommand(`zoom:set:${e.target.value}`, {}, 'live');
      });
    }

    if (this.zoomPercentEl) {
      this.zoomPercentEl.addEventListener('click', () => {
        this.dispatchCommand('zoom:100', {}, 'live');
      }, sig);
    }

    // 5. 檢視頁核取方塊與 Modal 關閉（取代 word.html 的 7 個行內處理器）
    const checkboxRuler = document.getElementById('checkbox-ruler');
    if (checkboxRuler) {
      checkboxRuler.addEventListener('change', () => {
        this.dispatchCommand('ruler:toggle', {}, 'live');
      }, sig);
    }
    const checkboxGridlines = document.getElementById('checkbox-gridlines');
    if (checkboxGridlines) {
      checkboxGridlines.addEventListener('change', () => {
        this.dispatchCommand('gridlines:toggle', {}, 'live');
      }, sig);
    }
    const checkboxNavpane = document.getElementById('checkbox-navpane');
    if (checkboxNavpane) {
      checkboxNavpane.addEventListener('change', () => {
        this.dispatchCommand('navpane:toggle', {}, 'live');
      }, sig);
    }

    document.querySelectorAll('[data-modal-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-modal-close');
        const modal = targetId ? document.getElementById(targetId) : btn.closest('.qword-modal-backdrop');
        if (modal) modal.classList.remove('open');
      }, sig);
    });

    ['modal-help', 'modal-error'].forEach(id => {
      const backdrop = document.getElementById(id);
      if (backdrop) {
        backdrop.addEventListener('click', (e) => {
          if (e.target === backdrop) backdrop.classList.remove('open');
        }, sig);
      }
    });

    // 離頁前未儲存變更提醒
    window.addEventListener('beforeunload', (e) => {
      if (this.adapter && this.adapter.isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    }, sig);

    // 工作區捲動時以 rAF 重錨 inputSink
    const workspaceEl = document.querySelector('.qword-workspace');
    if (workspaceEl) {
      workspaceEl.addEventListener('scroll', () => {
        this._scheduleReanchorInputSink();
      }, { passive: true, signal: this._ac.signal });
    }

    // 6. 標尺拖曳處理
    this.initRulerDrag();

    // 7. Popovers 觸發綁定
    this.initPopovers();

    // 8. 字型大小／字型族下拉選單變更（U4b：字型族補上 change 綁定——引擎欄位
    //    RunDirectPatch::font_family 真實存在，此前缺的只是外殼這一層事件，
    //    沒有它鈕面掛 live 就是假宣稱）。
    const fontSizeSelect = document.querySelector('.qword-select-size');
    if (fontSizeSelect) {
      fontSizeSelect.addEventListener('change', (e) => {
        this.dispatchCommand('font:size', { size: e.target.value }, 'live');
      });
    }
    const fontFamilySelect = document.querySelector('.qword-select-font');
    if (fontFamilySelect) {
      fontFamilySelect.addEventListener('change', (e) => {
        this.dispatchCommand('font:family', { family: e.target.value }, 'live');
      });
    }

    // 9. 開檔管線事件 (檔案選擇器與拖放上傳)
    this.initFilePipeline();

    // 10. 頁面點擊游標定位與鍵盤輸入打字閉環
    this.initTypingLoop();
  }

  initFilePipeline() {
    if (this.fileInput) {
      // U4d L2（S1-2）：用戶在檔案選取器按「取消」時，瀏覽器只派 `cancel` 事件、
      // 不派 `change`。舊版只監聽 change，於是圖片鈕觸發的 imagePickMode 旗標與
      // 被改寫成圖片過濾的 accept 永久殘留——之後「檔案→開啟」被鎖成只能選圖片，
      // 強選 DOCX 又會誤入 handleInlineImageInsert，開檔管線對整個 session 壞死。
      // 修法：cancel 監聽把旗標與 accept 還原（change 路徑維持原行為）。
      this.fileInput.addEventListener('cancel', () => {
        this.resetImagePickMode();
        this.fileInput.value = '';
      });
      this.fileInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) {
          // 選了又清空／無檔案：同樣不得讓圖片選取態殘留
          this.resetImagePickMode();
          return;
        }
        const MAX_FILE_BYTES = 64 * 1024 * 1024;
        if (!(file.size > 0 && file.size <= MAX_FILE_BYTES)) {
          this.resetImagePickMode();
          this.fileInput.value = '';
          const msg = file.size <= 0
            ? '檔案內容為空（0 位元組），請選擇有效的檔案。'
            : '檔案大小超過 64 MB 上限，無法載入。';
          this.showErrorModal('開啟檔案失敗', msg);
          return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        // U4 契約第 4 條：insert:picture 走同一個 #qword-file-input。區分方式
        // 是「本次是由圖片鈕觸發的選取」（imagePickMode），此時把位元組交給
        // 引擎做 InsertInlineImage，而不是當成開檔請求。
        if (this.imagePickMode) {
          this.resetImagePickMode();
          const mime = String(file.type || '').trim().toLowerCase()
            || (mimeFromName(file.name) ?? '');
          this.handleInlineImageInsert({ bytes, mimeType: mime, altText: file.name || null });
          this.fileInput.value = '';
          return;
        }
        await this.loadFile(bytes, file.name);
        this.fileInput.value = '';
      });
    }

    // window 層兜底（all-fixes 審查 MEDIUM）：只在 viewportEl 擋 dragover/drop，
    // 檔案拖到 Ribbon／標尺／狀態列放手時瀏覽器執行預設導頁＝直接離開編輯器
    // （未儲存工作整盤丟）。viewport 視覺回饋仍歸 viewportEl，這裡只掐預設。
    const pipelineSig = { signal: this._ac.signal };
    window.addEventListener('dragover', (e) => e.preventDefault(), pipelineSig);
    window.addEventListener('drop', (e) => e.preventDefault(), pipelineSig);

    if (this.viewportEl) {
      this.viewportEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        this.viewportEl.classList.add('drag-over');
      }, pipelineSig);
      this.viewportEl.addEventListener('dragleave', (e) => {
        if (!this.viewportEl.contains(e.relatedTarget)) {
          this.viewportEl.classList.remove('drag-over');
        }
      }, pipelineSig);
      this.viewportEl.addEventListener('drop', async (e) => {
        e.preventDefault();
        this.viewportEl.classList.remove('drag-over');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!file) return;
        const MAX_FILE_BYTES = 64 * 1024 * 1024;
        if (!(file.size > 0 && file.size <= MAX_FILE_BYTES)) {
          const msg = file.size <= 0
            ? '檔案內容為空（0 位元組），請選擇有效的檔案。'
            : '檔案大小超過 64 MB 上限，無法載入。';
          this.showErrorModal('開啟檔案失敗', msg);
          return;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        await this.loadFile(bytes, file.name);
      });
    }
  }

  initTypingLoop() {
    // 畫布滑鼠點擊定位與拖曳選取
    if (this.pageContainer) {
      let isPointerDown = false;
      let startPos = null;

      const clearTouchLongPress = () => {
        if (this._touchLongPressTimer) {
          clearTimeout(this._touchLongPressTimer);
          this._touchLongPressTimer = null;
        }
      };

      this.pageContainer.addEventListener('touchstart', () => {
        this._lastPointerType = 'touch';
      }, { passive: true, signal: this._ac.signal });

      this.pageContainer.addEventListener('pointerdown', (e) => {
        this._lastPointerType = e.pointerType || 'mouse';
        if (e.target && e.target.closest && e.target.closest('.qword-sel-handle')) return;
        clearTouchLongPress();
        this._touchLongPressHandled = false;
        // HIGH（PM 親驗實錄）：原本這裡 `if (e.button !== 0) return` 直接早退，
        // 使得下方 `e.button === 2` 的「右鍵保留選區」分支**永遠是死碼**，而且
        // 游標在表外時直接對表格格按右鍵，adapter.caret 沒進去該格 →
        // _tableCellTarget() 回傳 null → 表格選單項不出現；選單「貼上」也貼到舊游標。
        // 正解＝右鍵也允許落游標，但連擊推斷與拖曳選字嚴格限定左鍵。
        if (e.button !== 0 && e.button !== 2) return;
        if (!e.isPrimary) return;
        const realPage = e.target.closest('.qword-real-page');
        if (!realPage || !this.adapter.engine) return;
        // C1 修復（真點擊無法打字根因，實測事件軌跡坐實）：真實滑鼠輸入下
        // pointerdown 之後瀏覽器仍派發相容 mousedown，其**預設行為按命中測試
        // 把焦點收回 body**——pointerdown handler 同步呼叫的 inputSink.focus()
        // 先成功（focusin 實錄）再被這道預設撤銷（blur→BODY 實錄），真鍵盤
        // 事件全部落空（探針走程式化 focus 路徑所以綠，放過了這條）。
        // 注意：pointerdown 上的 preventDefault() **擋不住**相容 mouse 事件
        // （那是 touch 語義），必須在 mousedown 本身攔——見下方 mousedown
        // 監聽。代價是原生文字選取/拖曳預設一併禁用——本外殼的跨段選取由
        // pointermove 自行實作（自繪 selection rect），本來就不依賴原生選取。

        const pageIndex = parseInt(realPage.getAttribute('data-page-index'), 10);
        const canvas = realPage.querySelector('.qword-page-canvas');
        if (!canvas) return;

        const rect = canvas.getBoundingClientRect();
        if (!rect.width) return;
        const dl = this.adapter.getPageDisplayList(pageIndex);
        const widthPt = (dl && dl.width_pt) || 595;
        const scale = rect.width / widthPt;

        const clickXPt = (e.clientX - rect.left) / scale;
        const clickYPt = (e.clientY - rect.top) / scale;

        const pos = this.adapter.caretAt(pageIndex, clickXPt, clickYPt);
        if (pos) {
          const now = Date.now();
          const prevClick = this._lastClickMeta || { time: 0, x: -999, y: -999, count: 0 };
          const closeEnough = Math.hypot(e.clientX - prevClick.x, e.clientY - prevClick.y) <= 8;
          const inferredCount = (now - prevClick.time <= 420 && closeEnough) ? Math.min(3, prevClick.count + 1) : 1;
          // M3 修復：PointerEvent 的 e.detail 依規格恆為 0，原本的
          // `(e.detail && e.detail >= 2) ? e.detail : ...` 永遠不成立（README 宣稱
          // 「e.detail===2 雙擊選詞」與實作不符）→ 誠實標註：雙擊/三擊唯一依賴的
          // 就是這條時間＋距離備援（420ms／8px）。
          // M3 修復（續）：右鍵不參與連擊——既不遞計數、也不觸發選詞/選段，
          // 否則把滑鼠移到某處按右鍵就可能「順帶」選起一個詞。
          const clickCount = e.button === 2 ? 1 : inferredCount;
          if (e.button === 0) this._lastClickMeta = { time: now, x: e.clientX, y: e.clientY, count: clickCount };

          dragRects = null;
          if (clickCount >= 3) {
            const paraLen = Array.from(this.adapter.paragraphText(pos.para) || '').length;
            isPointerDown = false;
            startPos = null;
            // M3 修復：三擊空段落時 paraLen===0，原本仍設 {start:cp0,end:cp0} 的
            // **零寬選區**——它不是選取，卻會讓反白層畫出一條細塊、工具列也誤判
            // 「有選取」。空段誠實回退成「只放游標、無選區」。
            if (paraLen > 0) {
              this.adapter.selection = {
                target: 'Body',
                start: { para: pos.para, cp: 0 },
                end: { para: pos.para, cp: paraLen }
              };
              this.adapter.caret = { para: pos.para, cp: paraLen };
            } else {
              this.adapter.selection = null;
              this.adapter.caret = pos;
            }
          } else if (clickCount === 2) {
            const range = this._wordRangeAt(this.adapter.paragraphText(pos.para) || '', pos.cp);
            isPointerDown = false;
            startPos = null;
            if (range.end > range.start) {
              this.adapter.selection = {
                target: 'Body',
                start: { para: pos.para, cp: range.start },
                end: { para: pos.para, cp: range.end }
              };
              this.adapter.caret = { para: pos.para, cp: range.end };
            } else {
              this.adapter.caret = pos;
              this.adapter.selection = null;
            }
          } else {
            const inExistingSel = e.button === 2 && this._isPosInSelection(pos);
            if (!inExistingSel) {
              isPointerDown = e.button === 0;
              startPos = pos;
              this._dragOriginPx = { x: e.clientX, y: e.clientY };
              this._dragMoved = false;
              this.adapter.caret = pos;
              this.adapter.selection = null;
              if (this._lastPointerType === 'touch' && e.button === 0) {
                const pressX = e.clientX;
                const pressY = e.clientY;
                const pressPos = pos;
                this._touchLongPressTimer = setTimeout(() => {
                  this._touchLongPressTimer = null;
                  this._touchLongPressHandled = true;
                  isPointerDown = false;
                  startPos = null;
                  const range = this._wordRangeAt(this.adapter.paragraphText(pressPos.para) || '', pressPos.cp);
                  if (range.end > range.start) {
                    this.adapter.selection = {
                      target: 'Body',
                      start: { para: pressPos.para, cp: range.start },
                      end: { para: pressPos.para, cp: range.end }
                    };
                    this.adapter.caret = { para: pressPos.para, cp: range.end };
                    this.renderCaret();
                    this.renderSelection();
                    this.syncEngineStats();
                  } else {
                    this._openWordContextMenu(pressX, pressY);
                  }
                }, 380);
              }
            } else {
              isPointerDown = false;
              startPos = null;
            }
          }
          this.renderCaret();
          this.renderSelection();
          this.syncEngineStats();
        }
        if (this.inputSink) {
          this.inputSink.focus({ preventScroll: true });
        }
      }, { signal: this._ac.signal });

      // C1 修復本體：相容 mousedown 的預設行為（命中測試後把焦點收回 body）
      // 才是撤銷焦點的元兇，pointerdown 上的 preventDefault 擋不住它，
      // 必須在 mousedown 本身（捕獲期）掐掉預設。
      this.pageContainer.addEventListener('mousedown', (e) => {
        if (e.target && e.target.closest && e.target.closest('.qword-real-page')) {
          e.preventDefault();
        }
      }, true);

      // U4l 拖曳選取修復（用戶投訴「無法拖曳選取段落」）：舊實作把 pointermove
      // 綁在 pageContainer 且要求 e.target 落在 real-page 內——拖進頁縫、頁緣
      // 灰區、或拖離容器，事件直接斷流／早退，選區凍結在原點（11-25 CDP 實錄：
      // 左拖出頁緣 selection 恆 null、跨頁拖曳零反應）。修法兩件：
      // (1) 監聽升到 window 級（拖出容器仍有事件，pointerup 本來就在 window）；
      // (2) 命中不到頁面時退到「最近頁＋座標鉗進頁框」——Word 對拖出文本邊的
      //     行為正是鉗到最近字元，灰區不再斷流。
      const pageContextFromPoint = (clientX, clientY, rects) => {
        let best = null; let bestDist = Infinity;
        for (const { el, rect } of rects) {
          const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
          const dx = inside ? 0 : Math.max(rect.left - clientX, 0, clientX - rect.right);
          const dy = inside ? 0 : Math.max(rect.top - clientY, 0, clientY - rect.bottom);
          const dist = dx + dy;
          if (dist < bestDist) { bestDist = dist; best = { el, rect, inside }; }
        }
        if (!best) return null;
        const pageIndex = parseInt(best.el.getAttribute('data-page-index'), 10);
        const dl = this.adapter.getPageDisplayList(pageIndex);
        const widthPt = (dl && dl.width_pt) || 595;
        if (!best.rect.width) return null;
        const scale = best.rect.width / widthPt;
        // 鉗進頁框（越界座標換算成 pt 後引擎會 None；先鉗再問就有「最近字元」）
        const cx = Math.min(Math.max(clientX, best.rect.left), best.rect.right - 1);
        const cy = Math.min(Math.max(clientY, best.rect.top), best.rect.bottom - 1);
        return { pageIndex, xPt: (cx - best.rect.left) / scale, yPt: (cy - best.rect.top) / scale };
      };
      // 效能閘：長文件逐 pointermove 全頁 getBoundingClientRect 會版面抖動。
      // 框位在下壓時取一次；捲動（拖到邊緣時頁面會滾）標髒重取。
      let dragRects = null;
      const collectPageRects = () => {
        const pages = this.pageContainer
          ? Array.from(this.pageContainer.querySelectorAll('.qword-real-page')) : [];
        return pages.map((p) => {
          const canvas = p.querySelector('.qword-page-canvas');
          return canvas ? { el: p, rect: canvas.getBoundingClientRect() } : null;
        }).filter(Boolean);
      };
      const onDragScroll = () => { dragRects = null; };
      // 捲動（含拖到邊緣自動捲動）→ 框位過期標髒。capture 收任何滾動容器。
      window.addEventListener('scroll', onDragScroll, { capture: true, signal: this._ac.signal });
      window.addEventListener('wheel', onDragScroll, { capture: true, passive: true, signal: this._ac.signal });
      const scheduleDragSelectionRender = () => {
        if (this._dragRafId) return;
        this._dragRafId = requestAnimationFrame(() => {
          this._dragRafId = null;
          this.renderCaret();
          this.renderSelection();
        });
      };
      window.addEventListener('pointermove', (e) => {
        if (this._touchLongPressTimer && this._dragOriginPx) {
          if (Math.hypot(e.clientX - this._dragOriginPx.x, e.clientY - this._dragOriginPx.y) > 8) {
            clearTouchLongPress();
          }
        }
        if (!isPointerDown || !startPos || !this.adapter.engine) return;
        if (!this._dragMoved && this._dragOriginPx) {
          if (Math.hypot(e.clientX - this._dragOriginPx.x, e.clientY - this._dragOriginPx.y) < 3) return;
          this._dragMoved = true;
          // M3 修復：一旦確認是真拖曳，連擊狀態必須作廢。原本拖曳結束後
          // _lastClickMeta 仍是拖曳前那一下 → 使用者把游標移回原點附近單擊時，
          // 420ms/8px 條件成立，被誤判成「雙擊選詞」，選字結果整個變掉。
          this._lastClickMeta = null;
        }
        if (!dragRects) dragRects = collectPageRects();
        const ctx = pageContextFromPoint(e.clientX, e.clientY, dragRects);
        if (!ctx) return;
        const curPos = this.adapter.caretAt(ctx.pageIndex, ctx.xPt, ctx.yPt);
        if (curPos) {
          if (curPos.para !== startPos.para || curPos.cp !== startPos.cp) {
            this.adapter.selection = {
              target: 'Body',
              start: startPos,
              end: curPos
            };
            this.adapter.caret = curPos;
            scheduleDragSelectionRender();
          } else if (this.adapter.selection) {
            // 拖回起點：選區歸零（Word 同口徑——收回原點高亮即消失）
            this.adapter.selection = null;
            this.adapter.caret = curPos;
            scheduleDragSelectionRender();
          }
        }
      }, { signal: this._ac.signal });

      const onPointerEnd = () => {
        clearTouchLongPress();
        if (isPointerDown) {
          isPointerDown = false;
          startPos = null;
          dragRects = null;
          if (this._dragRafId) {
            cancelAnimationFrame(this._dragRafId);
            this._dragRafId = null;
          }
          if (this.adapter.selection) {
            const s = this.adapter.selection.start;
            const ed = this.adapter.selection.end;
            if (s.para === ed.para && s.cp === ed.cp) {
              this.adapter.selection = null;
            }
          }
          this.renderCaret();
          this.renderSelection();
          this.syncEngineStats();
        }
      };

      window.addEventListener('pointerup', onPointerEnd, { signal: this._ac.signal });
      window.addEventListener('pointercancel', onPointerEnd, { signal: this._ac.signal });

      this.pageContainer.addEventListener('contextmenu', (e) => {
        if (!e.target || !e.target.closest || !e.target.closest('.qword-real-page')) return;
        e.preventDefault();
        clearTouchLongPress();
        const isTouchCtx = e.pointerType === 'touch'
          || this._lastPointerType === 'touch'
          || Boolean(e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents);
        if (isTouchCtx) {
          isPointerDown = false;
          startPos = null;
          if (!this.adapter.getSelectedText()) {
            const realPage = e.target.closest('.qword-real-page');
            const pageIndex = realPage ? parseInt(realPage.getAttribute('data-page-index'), 10) : 0;
            const canvas = realPage ? realPage.querySelector('.qword-page-canvas') : null;
            const rect = canvas ? canvas.getBoundingClientRect() : null;
            if (rect && rect.width > 0 && this.adapter.engine) {
              const dl = this.adapter.getPageDisplayList(pageIndex);
              const widthPt = (dl && dl.width_pt) || 595;
              const scale = rect.width / widthPt;
              const pos = this.adapter.caretAt(pageIndex, (e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
              if (pos) {
                const range = this._wordRangeAt(this.adapter.paragraphText(pos.para) || '', pos.cp);
                if (range.end > range.start) {
                  this.adapter.selection = {
                    target: 'Body',
                    start: { para: pos.para, cp: range.start },
                    end: { para: pos.para, cp: range.end }
                  };
                  this.adapter.caret = { para: pos.para, cp: range.end };
                  this.renderCaret();
                  this.renderSelection();
                  this.syncEngineStats();
                }
              }
            }
          } else {
            this._renderSelectionHandles();
          }
          return;
        }
        this._openWordContextMenu(e.clientX, e.clientY);
      }, { signal: this._ac.signal });
    }

    // 全域鍵盤快捷鍵與輸入處理
    document.addEventListener('keydown', (e) => {
      // 若聚焦於其他對話框內部的 input/textarea/select/contentEditable 則放行
      if (e.target && e.target !== this.inputSink && (
        e.target.tagName === 'INPUT' ||
        e.target.tagName === 'TEXTAREA' ||
        e.target.tagName === 'SELECT' ||
        e.target.isContentEditable
      )) {
        return;
      }

      // U6-MAC-IME 修法1（主防線）：合成窗開著時，任何鍵都**完整交給 IME**——不
      // preventDefault、不進任何分支。macOS 注音/倉頡選字確認的 Enter 與刪拼音的
      // Backspace，其 keydown 會照常派發到文件（用戶截圖「今天／天氣晴／我想要吃／
      // 蛋餅」每個詞各佔一行＝commit 的 Enter 被外殼當分段；Backspace 同型漏洞＝
      // 同時被 IME 刪拼音、被外殼刪正文）。`e.isComposing` 在 Safari 歷史不可靠，
      // 故主防線用本殼自持旗標 `_composing`（compositionstart/end 維護），U5-m 只
      // 補了 input/compositionend 路徑、keydown 路徑一直漏著。
      // U6_IME_BUGGY=1 → 摘除 Enter 守衛、=2 → 摘除 Backspace 守衛（探針回塞鑑別，
      // 求值於事件時而非模組層快照，見 _u6Buggy 註解）。
      const u6BypassEnter = this._u6Buggy(1) && e.key === 'Enter';
      const u6BypassBack = this._u6Buggy(2) && e.key === 'Backspace';
      if (this._composing && !u6BypassEnter && !u6BypassBack) return;
      // 二道防線：事件自帶的合成態（Chrome 可靠、Safari 歷史漏報，故只作補強不作主防）。
      if (!this._composing && !u6BypassEnter && !u6BypassBack && (e.isComposing || e.keyCode === 229)) return;

      // Escape 關閉彈出面板與對話框（僅在非合成態）
      if (e.key === 'Escape') {
        this.closeAllPopovers();
        document.getElementById('modal-help')?.classList.remove('open');
        document.getElementById('modal-error')?.classList.remove('open');
        document.getElementById('qword-saveas-dialog')?.remove();
        return;
      }

      // Ctrl+S / Cmd+S 存檔；Ctrl+Shift+S / Cmd+Shift+S 另存新檔
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (e.shiftKey) {
          this.dispatchCommand('file:save-as');
        } else {
          this.dispatchCommand('file:save');
        }
        return;
      }

      // Ctrl+Z / Cmd+Z 復原 (Shift 轉重做)
      if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) {
          this.dispatchCommand('edit:redo');
        } else {
          this.dispatchCommand('edit:undo');
        }
        return;
      }

      // Ctrl+Y / Cmd+Y 重複
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        this.dispatchCommand('edit:redo');
        return;
      }

      // Ctrl+O / Cmd+O 開啟
      if ((e.ctrlKey || e.metaKey) && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        this.dispatchCommand('file:open');
        return;
      }

      // Ctrl+B / Cmd+B 粗體
      if ((e.ctrlKey || e.metaKey) && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault();
        this.dispatchCommand('format:bold');
        return;
      }

      // Ctrl+I / Cmd+I 斜體
      if ((e.ctrlKey || e.metaKey) && (e.key === 'i' || e.key === 'I')) {
        e.preventDefault();
        this.dispatchCommand('format:italic');
        return;
      }

      const inEditor = document.activeElement === this.inputSink ||
        Boolean(this.pageContainer && document.activeElement && this.pageContainer.contains(document.activeElement)) ||
        Boolean(this.viewportEl && document.activeElement && this.viewportEl.contains(document.activeElement));

      if (inEditor) {
        // Ctrl+L 靠左對齊
        if ((e.ctrlKey || e.metaKey) && (e.key === 'l' || e.key === 'L')) {
          e.preventDefault();
          this.dispatchCommand('paragraph:align-left');
          return;
        }

        // Ctrl+E 置中對齊
        if ((e.ctrlKey || e.metaKey) && (e.key === 'e' || e.key === 'E')) {
          e.preventDefault();
          this.dispatchCommand('paragraph:align-center');
          return;
        }

        // Ctrl+R 靠右對齊
        if ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R')) {
          e.preventDefault();
          this.dispatchCommand('paragraph:align-right');
          return;
        }

        // Ctrl+J 左右對齊
        if ((e.ctrlKey || e.metaKey) && (e.key === 'j' || e.key === 'J')) {
          e.preventDefault();
          this.dispatchCommand('paragraph:align-justify');
          return;
        }
      }

      if (!this.adapter.engine) return;

      if (e.key === 'Backspace') {
        e.preventDefault();
        this.handleBackspace();
        return;
      }

      // U4k：Delete 鍵＝刪選區（無選區時刪游標後一格；引擎無「向後刪單格」
      // 變體，走 DeleteRange 半開區間 [caret, caret+1)）。
      if (e.key === 'Delete') {
        e.preventDefault();
        this.handleDelete();
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        this.handleEnter({ soft: !!e.shiftKey });
        return;
      }

      // U4k：Shift＋方向鍵延伸選區（錨點＝起點，focus 端隨按鍵移動；
      // Home/End 到段界；上下鍵依 caretRect 幾何找鄰列最近 x——發射同源尺）。
      if (e.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        this.handleSelectionExtend(e.key);
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (this.adapter.caret && this.adapter.caret.cp > 0) {
          this.adapter.caret.cp--;
          this.adapter.selection = null;
          this.renderCaret();
          this.renderSelection();
          this.syncEngineStats();
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (this.adapter.caret) {
          // U4k 順手修：cp++ 無界會越過段尾（下一次打字的 InsertText 帶越界
          // cp 被引擎拒），夾到段尾；跨段前進留給幾何路徑（本卡不外 expand）。
          const len = Array.from(this.adapter.paragraphText(this.adapter.caret.para) || '').length;
          if (this.adapter.caret.cp < len) {
            this.adapter.caret.cp++;
            this.adapter.selection = null;
            this.renderCaret();
            this.renderSelection();
            this.syncEngineStats();
          }
        }
        return;
      }
    }, { signal: this._ac.signal });

    if (this.inputSink) {
      // U5-m（手機 IME）：真機中文鍵盤事件序（CDP 實錄）＝compositionstart →
      // input(isComposing=true, value=拼音) → input(isComposing=true, value=中文)
      // → compositionend(data=中文)。舊 handler 不辨 isComposing，合成中途的
      // **拼音**就被寫進文件（「zhong」混入正文＋commit 再入一次＝手機打字
      // 必亂碼，用戶「手機無法編輯」的輸入面根因）。修法：合成期 input 一律
      // 略過（也不清 value，清 value 會打斷 IME 合成窗）；compositionend 才是
      // 定稿字串的唯一入文點。value 在 compositionend 清空＝老 Safari
      // 「compositionend 後才發 isComposing=false input」的第二道防線（屆時
      // value 已空，no-op）。
      // U6-MAC-IME 追加：同一旗標也要管住 keydown（見 document keydown 頂部守衛）、
      // 記入文點快照、並把拼音回顯畫在游標處（合成期零引擎寫入鐵律不破）。
      this._composing = false;

      this.inputSink.addEventListener('compositionstart', (e) => {
        this._composing = true;
        // 修法4（入文點快照）：定稿入文點以**合成窗開啟當下**的 caret 為準。macOS
        // 常見「compositionupdate 多輪＋commit 序」下，合成期若caret 被其他途徑移動
        // （點擊另一段／Ribbon 操作），用當下 caret 入文會與使用者看到、並正在候選
        // 的那個位置分家——候選窗是開在快照點的。取捨：合成期caret 被外部移動時以
        // 快照為準（那是使用者實際合成的位置），並把畫面游標拉回快照點使所見即所入。
        this._compositionStartCaret = this.adapter.caret ? { ...this.adapter.caret } : null;
        this._armCompositionWatchdog();
        this._showComposition((e && e.data) || '');
      });

      this.inputSink.addEventListener('compositionupdate', (e) => {
        // 合成中途：只畫回顯，**嚴禁**任何引擎寫入（U5-m 鐵律；拼音只允許存在於
        // inputSink.value 與本 overlay 文字節點）。
        if (!this._composing) this._composing = true;   // 漏掉 start 的瀏覽器尾巴
        this._armCompositionWatchdog();
        this._showComposition((e && e.data) || '');
      });

      this.inputSink.addEventListener('compositionend', (e) => {
        this._composing = false;
        this._disarmCompositionWatchdog();
        const snapshot = this._compositionStartCaret;
        this._compositionStartCaret = null;
        const lastPinyin = this._compositionPinyin;
        this._hideComposition();
        const text = (e && e.data) || '';
        const sinkVal = this.inputSink.value;
        this.inputSink.value = '';
        // 修法5（空 data 防呆，不得回退）：macOS 有些路徑 e.data 空但 sink.value 已含
        // 定稿串（老 Safari 尾巴）；兩者都空或與取消前拼音相同才是真 no-op。
        const commit = text || (sinkVal && sinkVal !== lastPinyin ? sinkVal : '');
        if (!commit || !this.adapter.engine) return;
        // 修法4：入文前把 caret 還原到快照點（合成期若被外部移動，以快照為準），
        // 並依目前段落數與段長鉗制邊界，防 undo/刪段後越界。
        // U6_IME_BUGGY=5 → 退回「用當下 caret 入文」（修前行為，探針 L5 必紅）。
        if (!this._u6Buggy(5) && snapshot && this.adapter.caret &&
            (snapshot.para !== this.adapter.caret.para || snapshot.cp !== this.adapter.caret.cp)) {
          const paraCount = this.adapter.paragraphCount();
          if (paraCount > 0) {
            const clampedPara = Math.max(0, Math.min(snapshot.para, paraCount - 1));
            const maxCp = Array.from(this.adapter.paragraphText(clampedPara) || '').length;
            const clampedCp = Math.max(0, Math.min(snapshot.cp, maxCp));
            this.adapter.caret = { para: clampedPara, cp: clampedCp };
            this.adapter.selection = null;
          }
        }
        this.handleType({ text: commit });
      });

      this.inputSink.addEventListener('input', (e) => {
        if (this._composing || (e && e.isComposing)) return;
        const val = this.inputSink.value;
        this.inputSink.value = '';
        if (val && this.adapter.engine) {
          this.handleType({ text: val });
        }
      });
    }
  }

  /**
   * U6-MAC-IME 回塞鑑別鎖：`U6_IME_BUGGY` 支援 '1'..'5' 與 'all'（逗號並選）。
   * **必須於事件時求值**（本函式每次呼叫都重讀 env），不可在模組層快照成常數——
   * 探針注入 `window.process.env` 的時點可能晚於模組求值，快照式鎖會咬不住
   * ＝回塞態靜默變 good 態（假綠）。正常瀏覽器無 process，恆回 false。
   */
  _u6Buggy(n) {
    try {
      const v = (typeof process !== 'undefined' && process && process.env && process.env.U6_IME_BUGGY) || '';
      if (!v) return false;
      const set = String(v).split(',').map((s) => s.trim());
      return set.includes('all') || set.includes(String(n));
    } catch { return false; }
  }

  /**
   * U5-em 下限回塞鑑別鎖（探針 tests/u5_em_floor_caret_probe.mjs 專用）：
   * `U5_EM_FLOOR_BUGGY=1` → `_measureLineFontBox` 摘除 em 高度下限。同為**事件時求值**。
   */
  _u5EmFloorBuggy() {
    try {
      return (typeof process !== 'undefined' && process && process.env && process.env.U5_EM_FLOOR_BUGGY) === '1';
    } catch { return false; }
  }

  /**
   * U6-MAC-IME 修法1 watchdog：compositionstart 起 8 秒無合成事件（update/end）自動清
   * `_composing`。**選此實現（計時器）而非 focus 離開即清的理由**：macOS 選字時焦點會
   * 短暫跳到候選窗/輸入法自己的面板，以 focus 離開作判據會在正常合成中途誤清旗標，
   * 反而把 Enter 放進外殼分支（＝缺陷復活）；計時器只在「真的卡住」（compositionend
   * 遺失）時兜底，且每次 update/end 重新續期，正常長句合成不受影響。
   */
  _armCompositionWatchdog() {
    this._disarmCompositionWatchdog();
    this._compositionWatchdog = setTimeout(() => {
      this._compositionWatchdog = null;
      if (!this._composing) return;
      // 誠實收尾：旗標清了，回顯與快照也要清，否則殘留虛構的「合成中」下劃線。
      // HIGH-4：watchdog 觸發＝compositionend 遺失，sink 殘留拼音同樣必須清。
      this._abortComposition();
      console.warn('[QWordUI] U6 合成窗 watchdog：8 秒無合成事件，自動解除合成態（防永久卡死）');
    }, 8000);
  }

  _disarmCompositionWatchdog() {
    if (this._compositionWatchdog) {
      clearTimeout(this._compositionWatchdog);
      this._compositionWatchdog = null;
    }
  }

  /**
   * 組字中斷的統一出口（all-fixes 審查 HIGH-4）：undo／redo／換檔／watchdog
   * 中途解除合成態時，除了旗標與回顯，**必須同步清空 inputSink.value**。
   * 漏清的後果（實走坐實兩條路徑）：A) 中斷後瀏覽器仍補派 compositionend
   * （data 空）→ sink 殘留拼音通過 `sinkVal !== lastPinyin` 防呆寫進新檔／剛還原的檔；
   * B) 中斷後使用者打下一鍵 → input 事件讀到 `拼音＋新字` 整串注入正文。
   * 注意：**不得**把清 sink 放進 _hideComposition——正常 compositionend 路徑要先讀
   * sinkVal 做空 data 防呆（老 Safari 尾巴）才有清空順序可言（修法5 不得回退）。
   */
  _abortComposition() {
    this._composing = false;
    this._compositionStartCaret = null;
    this._disarmCompositionWatchdog();
    this._hideComposition();
    if (this.inputSink) this.inputSink.value = '';
  }

  /**
   * U6-MAC-IME 修法3：合成期內聯回顯（用戶「打字後不會即時顯示」的直接對症）。
   * 掛在 caretLayer（與 .qword-caret 同一個絕對定位容器、同一把 pt→CSS px 尺），
   * 嚴禁另造座標換算。虛線下劃線＝「合成中」態（IM 慣例）。U6_IME_BUGGY=4 → 退化為
   * 完全不回顯（修前行為）。
   */
  _showComposition(data) {
    if (this._u6Buggy(4)) return;
    const text = String(data == null ? '' : data);
    if (!text) { this._hideComposition(); return; }
    this._compositionPinyin = text;
    const pos = this._caretScreenPos();
    if (!pos) return;
    if (!this.compositionEl || !this.compositionEl.isConnected) {
      const layer = pos.wrapper.querySelector('.qword-caret-layer');
      if (!layer) return;
      const el = document.createElement('div');
      el.className = 'qword-composition-overlay';
      el.setAttribute('aria-hidden', 'true');
      layer.appendChild(el);
      this.compositionEl = el;
    }
    const el = this.compositionEl;
    el.textContent = text;
    el.style.left = `${pos.leftPx}px`;
    el.style.top = `${pos.topPx}px`;
    el.style.height = `${pos.heightPx}px`;
    el.style.fontSize = `${pos.fontPx}px`;
    el.style.lineHeight = `${pos.heightPx}px`;
    el.style.display = 'inline-block';
  }

  _hideComposition() {
    this._compositionPinyin = '';
    if (this.compositionEl) {
      this.compositionEl.remove();
      this.compositionEl = null;
    }
  }

  /**
   * U6-MAC-IME 共用尺：caret 的層內 CSS px 位置（與 renderCaret 畫游標**同一算式**，
   * 嚴禁第二把尺；DPR 高清化後 layer 單位仍是未變換前的版面 CSS px，故一律
   * offsetWidth，不碰 getBoundingClientRect 的含 transform 寬）。
   */
  _caretScreenPos() {
    if (!this.adapter.engine || !this.adapter.caret) return null;
    const { para, cp } = this.adapter.caret;
    const rectJson = this.adapter.caretRect(para, cp);
    if (!rectJson) return null;
    const wrapper = this.pageWrappers && this.pageWrappers[rectJson.page];
    if (!wrapper) return null;
    const canvas = wrapper.querySelector('.qword-page-canvas');
    if (!canvas) return null;
    const dl = this.adapter.getPageDisplayList(rectJson.page);
    const widthPt = (dl && dl.width_pt) || 595;
    const scale = (canvas.offsetWidth || canvas.width) / widthPt;
    const m = this._measureInkAt(canvas, rectJson.page, rectJson, rectJson.height_pt || 12);
    const cssPerBack = (canvas.offsetWidth || canvas.width || 1) / (canvas.width || 1);
    const topPx = m ? m.topPx * cssPerBack : rectJson.y_pt * scale;
    const heightPx = m ? m.heightPx * cssPerBack : (rectJson.height_pt || 12) * scale;
    return {
      wrapper, page: rectJson.page,
      leftPx: Math.round(rectJson.x_pt * scale),
      topPx: Math.round(topPx),
      heightPx: Math.max(1, Math.round(heightPx)),
      fontPx: Math.max(1, Math.round(heightPx * 0.82)),
    };
  }

  async loadFile(bytes, fileName) {
    const loadSeq = (this._loadSeq = (this._loadSeq || 0) + 1);
    this._bootLoadClaimed = true;
    try {
      await this.adapter.init();
      if (loadSeq !== this._loadSeq) return false;
      const normName = docFormats && typeof docFormats.normalizeImportFileName === 'function'
        ? docFormats.normalizeImportFileName(fileName)
        : String(fileName || '').trim();
      let openBytes = bytes;
      let openName = normName || fileName;
      let convertedBanner = null;
      if (docFormats && docFormats.WORD_CONVERT_EXT_RE && docFormats.WORD_CONVERT_EXT_RE.test(normName)) {
        const conv = docFormats.convertToDocxBytes(bytes, normName);
        openBytes = conv.docxBytes;
        openName = conv.displayName;
        convertedBanner = `已從 ${conv.convertedFrom} 轉換為可編輯文件（${conv.paragraphCount} 段；僅保留文字與基本結構）`;
      }
      this.adapter.openFile(openBytes, openName);
      // U4e S3：換檔必清上一檔殘留的 UI 端表格狀態。openFile 只重置引擎側
      // 狀態，UI 的 activeTableSlot 帶著上一檔的槽號進新檔——新檔多表＋游標
      // 表外時命中 resolveRootSlot 的 `activeTableSlot < count` 分支，繞過
      // U4d L6 防線靜默操作新檔的舊槽號表（agy 審查坐實）。圖片選取態與
      // 巢狀拒絕旗標同理不得跨檔殘留；拖放 drop 路徑同走本函數，一站收口。
      this.activeTableSlot = null;
      this._nestedCaretBlocked = false;
      this._abortComposition();
      this.resetImagePickMode();
      await this.renderDocument({ passive: true });
      if (loadSeq !== this._loadSeq) return false;
      if (typeof window !== 'undefined' && window.innerWidth <= 768) {
        const fitPct = Math.max(40, Math.min(100, Math.floor(((window.innerWidth - 16) / 794) * 100)));
        this.dispatchCommand(`zoom:set:${fitPct}`, {}, 'live');
      }
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => this.syncRulerGeometry());
      }
      this.syncEngineStats();
      if (convertedBanner) this.showFormatHint(convertedBanner);
      console.log(`[QWordUI] 成功載入文件: ${fileName}`);
      // C4 起始頁：使用者開過的檔案記進本機最近清單（IndexedDB，零上傳）。
      // 示範檔不記——它是內建資產不是使用者檔案，混進清單會稀釋「最近」。
      if (fileName !== 'sample.docx' && fileName !== '未命名文件.docx') {
        recentStore.recordOpen(fileName, bytes).catch(() => {});
      }
      return true;
    } catch (err) {
      console.error('[QWordUI] 開檔失敗:', err);
      let userMsg = err.message || '檔案格式無法讀取';
      if (err.reason === 'FILE_EMPTY') {
        userMsg = '檔案內容為空（0 位元組），請選擇有效的 DOCX 文件。';
      } else if (err.reason === 'INVALID_EXTENSION') {
        userMsg = '不支援的檔案副檔名，目前支援 .docx、.doc、.odt、.rtf、.txt、.md、.html 格式。';
      } else if (err.reason === 'NOT_ZIP_CONTAINER') {
        userMsg = '所選檔案缺少 ZIP (PK) 封裝標頭，非合規 DOCX 容器。';
      }
      this.showErrorModal('開啟檔案失敗', userMsg, err.message);
      // 失敗路徑必須收掉載入佔位白頁：否則錯誤框關閉後使用者對著一張
      // 「正在準備文件頁面…」的假 A4——假成功換了張臉而已。
      if (this.loadingSheetEl) this.loadingSheetEl.style.display = 'none';
      return false;
    }
  }

  async loadDefaultSample() {
    const bytes = getDefaultSampleBytes();
    await this.loadFile(bytes, 'sample.docx');
  }

  async loadBlankDocument() {
    const bytes = typeof getBlankDocxBytes === 'function'
      ? getBlankDocxBytes()
      : (docFormats && typeof docFormats.buildBlankDocxBytes === 'function' ? docFormats.buildBlankDocxBytes() : null);
    if (!bytes) {
      this.showErrorModal('無法建立空白文件', '請重新整理頁面（Ctrl+Shift+R）以載入最新模組。');
      if (this.loadingSheetEl) this.loadingSheetEl.style.display = 'none';
      return;
    }
    const ok = await this.loadFile(bytes, '未命名文件.docx');
    // H8：loadFile 失敗時不得觸碰既有文件之游標、選區與狀態列
    if (!ok || !this.adapter.engine) return;
    if (recentStore && typeof recentStore.recordOpen === 'function') {
      recentStore.recordOpen('未命名文件.docx', bytes).catch(() => {});
    }
    this.adapter.caret = { para: 0, cp: 0 };
    this.adapter.selection = null;
    // 維持行動端 { passive: true } 守衛（U6 契約），避免載入即強彈虛擬鍵盤
    this.renderCaret({ passive: true });
    this.showFormatHint('已建立空白 A4 文件，可直接點擊頁面輸入文字');
  }

  /**
   * 另存新檔對話方塊（支援 .docx / .rtf / .txt / .md / .html / PDF 列印）
   */
  openSaveAsDialog() {
    if (!this.adapter.engine) {
      this.showErrorModal('尚無可儲存的文件', '請先開啟或新建一份文件再另存新檔。');
      return;
    }
    if (this.adapter.isReadOnly || typeof this.adapter.engine.paragraph_text !== 'function') {
      const msg = '此文件（例如唯讀 .odt 檢視）無法另存為其他格式，請改用原檔或開啟可編輯的 .docx 文件。';
      this.showFormatHint(msg);
      this.showErrorModal('唯讀文件無法另存', msg);
      return;
    }
    const existing = document.getElementById('qword-saveas-dialog');
    if (existing) existing.remove();

    const curName = (this.adapter.fileName || '未命名文件.docx').replace(/\.[^.]+$/, '');
    const overlay = document.createElement('div');
    overlay.id = 'qword-saveas-dialog';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'qword-saveas-title');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.34);z-index:2500;display:flex;align-items:center;justify-content:center;padding:16px;';

    const card = document.createElement('div');
    card.style.cssText = 'background:#fff;border-radius:10px;padding:20px 22px;width:100%;max-width:440px;box-shadow:0 12px 36px rgba(0,0,0,0.22);color:#242424;font-family:inherit;';
    card.innerHTML = [
      '<div id="qword-saveas-title" style="font-size:16px;font-weight:600;margin-bottom:14px;">另存新檔</div>',
      '<label for="qword-saveas-name" style="display:block;font-size:12px;color:#605e5c;margin-bottom:4px;">檔案名稱</label>',
      '<input id="qword-saveas-name" type="text" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:12px;">',
      '<label for="qword-saveas-fmt" style="display:block;font-size:12px;color:#605e5c;margin-bottom:4px;">存檔格式</label>',
      '<select id="qword-saveas-fmt" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #c8c6c4;border-radius:6px;font-size:13px;margin-bottom:10px;background:#fff;">',
      '  <option value="docx">Docs 文件 (.docx) — 原生無損格式</option>',
      '  <option value="rtf">Rich Text 格式 (.rtf) — 僅文字內容，不含格式／表格／圖片</option>',
      '  <option value="txt">純文字文件 (.txt) — UTF-8（僅文字內容，不含格式／表格／圖片）</option>',
      '  <option value="md">Markdown 文件 (.md) — 僅文字內容，不含格式／表格／圖片</option>',
      '  <option value="html">網頁文件 (.html) — 僅文字內容，不含格式／表格／圖片</option>',
      '  <option value="pdf">PDF 列印輸出 (.pdf) — 呼叫瀏覽器列印另存 PDF</option>',
      '</select>',
      '<div id="qword-saveas-note" style="font-size:12px;line-height:1.5;color:#605e5c;background:#f3f2f1;border-radius:6px;padding:8px 10px;margin-bottom:14px;"></div>',
      '<div style="display:flex;justify-content:flex-end;gap:8px;">',
      '  <button type="button" id="qword-saveas-cancel" style="padding:7px 14px;border-radius:6px;border:1px solid #c8c6c4;background:#fff;color:#242424;cursor:pointer;font-size:13px;">取消</button>',
      '  <button type="button" id="qword-saveas-ok" style="padding:7px 16px;border-radius:6px;border:none;background:#185abd;color:#fff;cursor:pointer;font-size:13px;font-weight:600;">下載存檔</button>',
      '</div>',
    ].join('');

    const nameInput = card.querySelector('#qword-saveas-name');
    const fmtSelect = card.querySelector('#qword-saveas-fmt');
    const noteEl = card.querySelector('#qword-saveas-note');
    const okBtn = card.querySelector('#qword-saveas-ok');
    const cancelBtn = card.querySelector('#qword-saveas-cancel');

    // M5：用 DOM property 賦值，避免 innerHTML 插值改寫含 & 的檔名
    nameInput.value = curName;

    const tableCount = typeof this.adapter.tableCount === 'function' ? this.adapter.tableCount() : 0;
    const syncFormatUI = () => {
      const fmt = fmtSelect.value;
      if (fmt === 'pdf') {
        nameInput.disabled = true;
        nameInput.style.background = '#f3f2f1';
        okBtn.textContent = '開啟列印對話框';
        noteEl.textContent = '將呼叫瀏覽器列印，請在列印對話框選「儲存為 PDF」（檔名於瀏覽器列印視窗設定）。';
      } else if (fmt === 'docx') {
        nameInput.disabled = false;
        nameInput.style.background = '#fff';
        okBtn.textContent = '下載存檔';
        noteEl.textContent = '使用 Quire 引擎原生無損寫回 .docx（保留排版、表格與圖片）。';
      } else {
        nameInput.disabled = false;
        nameInput.style.background = '#fff';
        okBtn.textContent = '下載存檔';
        const tblWarn = tableCount > 0 ? `本文件含 ${tableCount} 張表格，` : '';
        noteEl.textContent = `${tblWarn}此格式僅匯出正文純文字內容，不含粗斜體／縮排／表格／圖片；如需無損保存請選 .docx。`;
      }
    };
    fmtSelect.addEventListener('change', syncFormatUI);
    syncFormatUI();

    const closeDialog = () => overlay.remove();
    const submitDialog = () => {
      const rawBase = (nameInput.value || '未命名文件').trim().replace(/\.[^.]+$/, '');
      const base = rawBase || '未命名文件';
      const fmt = fmtSelect.value;
      closeDialog();
      this._exportWordAs(base, fmt);
    };

    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeDialog(); });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDialog();
      }
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitDialog();
      }
    });
    cancelBtn.addEventListener('click', closeDialog);
    okBtn.addEventListener('click', submitDialog);
    document.body.appendChild(overlay);
    nameInput.focus();
  }

  _downloadBytes(bytes, fileName, mimeType) {
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
  }

  _collectAllParagraphTexts() {
    const n = this.adapter.paragraphCount ? this.adapter.paragraphCount() : 0;
    const list = [];
    for (let i = 0; i < n; i++) {
      list.push(this.adapter.paragraphText(i) || '');
    }
    return list;
  }

  _exportWordAs(baseName, fmt) {
    // C1：唯讀守衛（如 WasmOdtView 缺 paragraph_text），不得靜默下載空白檔或污染檔名
    if (!this.adapter.engine || this.adapter.isReadOnly || typeof this.adapter.engine.paragraph_text !== 'function') {
      const msg = '此文件（例如唯讀 .odt 檢視）無法另存，已取消下載。';
      this.showFormatHint(msg);
      return;
    }
    if (fmt === 'docx') {
      const targetName = `${baseName}.docx`;
      // 僅在 saveCurrentDoc 成功後才更新 adapter.fileName，失敗不得污染既有檔名
      this.saveCurrentDoc(targetName);
      return;
    }
    if (fmt === 'pdf') {
      this.showFormatHint('將呼叫瀏覽器列印，請在列印對話框選「儲存為 PDF」');
      window.print();
      return;
    }
    const paras = this._collectAllParagraphTexts();
    // C2：內容全空時拒絕下載並誠實提示，避免輸出空檔假成功
    if (!paras.some((p) => String(p || '').trim().length > 0)) {
      this.showFormatHint('文件正文內容為空（或無法擷取文字），已取消下載以免產生空白檔。');
      return;
    }
    if (fmt === 'txt') {
      if (typeof docFormats?.exportWordToTxt !== 'function') {
        this.showFormatHint('偵測到舊版快取，請按 Ctrl+Shift+R 重新整理頁面後再試。');
        return;
      }
      this._downloadBytes(docFormats.exportWordToTxt(paras), `${baseName}.txt`, 'text/plain;charset=utf-8');
    } else if (fmt === 'md') {
      if (typeof docFormats?.exportWordToMarkdown !== 'function') {
        this.showFormatHint('偵測到舊版快取，請按 Ctrl+Shift+R 重新整理頁面後再試。');
        return;
      }
      this._downloadBytes(docFormats.exportWordToMarkdown(paras, baseName), `${baseName}.md`, 'text/markdown;charset=utf-8');
    } else if (fmt === 'html') {
      if (typeof docFormats?.exportWordToHtml !== 'function') {
        this.showFormatHint('偵測到舊版快取，請按 Ctrl+Shift+R 重新整理頁面後再試。');
        return;
      }
      this._downloadBytes(docFormats.exportWordToHtml(paras, baseName), `${baseName}.html`, 'text/html;charset=utf-8');
    } else if (fmt === 'rtf') {
      if (typeof docFormats?.exportWordToRtf !== 'function') {
        this.showFormatHint('偵測到舊版快取，請按 Ctrl+Shift+R 重新整理頁面後再試。');
        return;
      }
      this._downloadBytes(docFormats.exportWordToRtf(paras), `${baseName}.rtf`, 'application/rtf');
    }
    this.showFormatHint(`已另存為 ${baseName}.${fmt}（僅文字內容，不含格式／表格／圖片）`);
  }

  async renderDocument(opts = {}) {
    if (!this.adapter.engine) return;

    // 隱藏靜態 mock 頁與載入中佔位頁
    if (this.mockPageEl) {
      this.mockPageEl.style.display = 'none';
    }
    if (this.loadingSheetEl) {
      this.loadingSheetEl.style.display = 'none';
    }

    this._clearImageOverlay?.();
    // 移除先前繪製的真頁面
    this.pageContainer.querySelectorAll('.qword-real-page').forEach(el => el.remove());

    const count = this.adapter.pageCount();
    this.pageWrappers = [];

    for (let i = 0; i < count; i++) {
      const wrapper = document.createElement('div');
      wrapper.className = 'qword-real-page';
      wrapper.setAttribute('data-page-index', i.toString());

      const canvas = document.createElement('canvas');
      canvas.className = 'qword-page-canvas';
      wrapper.appendChild(canvas);

      const caretLayer = document.createElement('div');
      caretLayer.className = 'qword-caret-layer';
      const caretEl = document.createElement('div');
      caretEl.className = 'qword-caret';
      caretLayer.appendChild(caretEl);
      wrapper.appendChild(caretLayer);

      this.pageContainer.appendChild(wrapper);
      this.pageWrappers.push(wrapper);

      await this.adapter.renderPage(i, canvas, 794);
    }

    this.renderCaret(opts);
  }

  /**
   * U5-m：caret 垂直錨定＝渲染面墨跡真值（用戶 11-26 手機＋桌面：「比文字小且偏上」）。
   * 機械實錄（同框絕對座標，clean 行窗）：12pt 段 caret [118,134]px vs 墨跡
   * [122,136]px——頂高出 4px、底差 2px，整條**上移**；手機態同偏移（dTop≈3.7px）。
   * 根因：caretRect.y＝行框頂、height＝em 字級，而字形墨跡以基線為軸
   * （renderer fillText 於 y＋size）——em 框與墨跡本來就差 ascent/descent 的分配。
   * 修法（禁第二把尺）：基準線用 renderer fillText 的同一算式 (Text.y＋size)，
   * ascent/descent 用同頁 canvas、renderer 同款 font 串對該行 Text 項做
   * measureText().actualBoundingBox——畫面墨跡正是這支尺畫的，caret 蓋墨跡＝
   * 「高度與文字一致、垂直居中」由幾何保證，跨字級自動對（26pt 標題同式）。
   * 取不到 Text 項／度量支援缺位（empty string 全零框）→ 回 null，呼叫端退 em 框。
   *
   * U5-n（本卡 t_d42d4f30）：上面這套錨定「寫了但沒生效」，探針三段 dTop 恒定 6px。
   * 真兇就是下面原本的 `Math.max(fontBoundingBoxAscent, actualBoundingBoxAscent, …)`：
   * `fontBoundingBox*` 是**字型排版框**（Noto Sans TC hhea ascent≈1.187em，含 line
   * gap），對同一字串恆大於 `actualBoundingBox*`（實錄 px=16.01：fba=19 vs aba=14、
   * fbd=5 vs abd=4），於是 Math.max 系統性挑到排版框，墨跡尺被自家的 max 吃掉——
   * 偏差三段完全一致（6/6/6），正是「尺錯」而非「抖動」的指紋。
   * 修法：主尺改取**同一次 measureText 的 actualBoundingBox***（墨跡框；畫面墨跡
   * 就是這支尺画出來的），`fontBoundingBox`／`px*0.96`／`px*0.26` 降為 actual 缺位
   * （回 0／老瀏覽器不支援）時的退回鏈。零硬編碼位移常數、零第二把尺：ctx、font
   * 串、基線算式、measureText 呼叫全數沿用，只改讀同一次量測的另一個欄位。
   * 注意（別誤動）：反白的 `_measureLineEnvelope` 仍走 fontBoundingBox——那把尺的
   * 職責是「蓋住整行不被高字級切頂」，取排版框是正確的，與游標墨跡框是兩個契約，
   * 不是尺不同源。
   */
  _measureLineFontBox(canvas, pageIdx, yPt, xPt, fallbackSizePt) {
    try {
      const dl = this.adapter.getPageDisplayList(pageIdx);
      const widthPt = (dl && dl.width_pt) || 595;
      const scale = canvas.width / widthPt;
      const ctx = canvas.getContext('2d');
      let best = null;
      let bestD = Infinity;
      if (dl && Array.isArray(dl.items)) {
        for (const it of dl.items) {
          if (!it.Text) continue;
          const t = it.Text;
          const sz = t.size_pt || fallbackSizePt || 12;
          if (yPt < t.y - 3 || yPt > t.y + sz + 3) continue;
          const dx = Math.abs((t.x || 0) - xPt);
          if (dx < bestD) { bestD = dx; best = t; }
        }
      }
      // H5（PM 親驗實錄）：本函式只負責**游標**——錨定游標自己那一段的字級。
      // 原本這裡還算了一個 maxLineSize 企圖做「行內最大字級包絡」，但下一行
      // `best ? (best.size_pt || maxLineSize) : ...` 在 best 存在時永遠丟掉它，
      // 等於死碼＋假宣稱；行包絡的需求已由 _measureLineEnvelope 老實實逐項量。
      const sizePt = best ? (best.size_pt || fallbackSizePt || 12) : (fallbackSizePt || 12);
      const px = sizePt * scale;
      const flags = best ? (best.flags || 0) : 0;
      ctx.font = `${flags & 2 ? 'italic ' : ''}${flags & 1 ? 'bold ' : ''}${px}px "Quire Noto Sans TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif`;
      const sampleText = (best && best.text && best.text.trim()) ? best.text : '國Ag';
      const m = ctx.measureText(sampleText);
      // U5-n：主尺取 actual（墨跡）——頂緣要貼墨跡，這才是用戶那句「偏上」的真值。
      const asc = m.actualBoundingBoxAscent || m.fontBoundingBoxAscent || px * 0.96;
      const desc = m.actualBoundingBoxDescent || m.fontBoundingBoxDescent || px * 0.26;
      // U5-n（高度下限＝em 框，非另造常數）：游標頂緣錨墨跡頂，高度取
      // max(墨跡高, em 字級高)。em 高就是 renderer 自己的字級 px（size_pt×scale，
      // 與基線算式 (Text.y＋size) 同一個 size_pt，同一把尺），不是硬編碼位移。
      // 為何要這個下限（實錄，同頁同款 font 串量測）：墨跡高隨字串內容劇變——
      //   24pt「Quire 開源文書處理器樣本」asc+desc=34 ≥ em 32 ✓（本倉樣本恰是這種）
      //   24pt「oooo」=19、24pt「ABC」=25、48pt「oooo」=37 vs em 64 → 全線低於 em ✗
      // 只取墨跡高的話，游標會在「整行都是小寫／數字」時明顯短於字級，正是用戶
      // 11-26 那半句「游標比文字**小**」的形態；而 v7_bundle_probe L6（游標高 ≥
      // size×scale）目前能綠只是靠樣本標題有 CJK 撐到 +2px 邊際，屬僥倖不是設計。
      // 加此下限後兩個契約同時由幾何成立：頂緣貼墨跡（dTop≈0，探針容差 ±2px）、
      // 底緣必然蓋過墨跡底（dBot＝高度−墨跡高 ≥0）、高度不低於字級（L6）。
      let heightPx = Math.max(asc + desc, px);
      // U5-em 探針回塞鑑別鎖（t_4bb8da0a）：`U5_EM_FLOOR_BUGGY=1` → 摘除上面那個
      // em 下限，退回 `asc + desc`（＝修前形態：整行小寫／數字時游標短於字級）。
      // **主尺算式一字未動**（本卡只加考卷不改尺）——本鎖只在顯式置位時改值，
      // 正常瀏覽器無 process ⇒ 恆為 false。與 _u6Buggy 同規矩：**每次呼叫重讀 env**，
      // 不可在模組層快照（探針注入 window.process.env 的時點可能晚於模組求值）。
      if (this._u5EmFloorBuggy()) heightPx = asc + desc;
      const baseY = best ? best.y : yPt;
      const baselinePx = (baseY + sizePt) * scale;
      return {
        topPx: baselinePx - asc,
        bottomPx: baselinePx - asc + heightPx,
        heightPx,
      };
    } catch {
      return null;
    }
  }

  _measureInkAt(canvas, pageIdx, rectJson, sizePt) {
    // 游標：錨定「游標自己那一段」的字級與墨跡（u5_caret_ink_align_probe ±2px 鎖
    // 就是鎖這條，不可改成行包絡，否則同行混排時游標會被別段的字級拉高）。
    return this._measureLineFontBox(canvas, pageIdx, rectJson.y_pt, rectJson.x_pt, sizePt);
  }

  /**
   * HIGH（PM 親驗實錄）：選取反白用的尺與游標**不同**——反白要蓋住整行，
   * 同行混排（前半 12pt、後半 24pt）時必須取該行所有 Text 項的上下包絡。
   * 原實作讓反白復用 _measureLineFontBox（以行首 x_pt 找最近 Text 項），
   * 命中 12pt 那一段 → 24pt 的字被反白切掉上緣；而函式內辛辛苦苦算出的
   * maxLineSize 又被 `best ? (best.size_pt || maxLineSize) : maxLineSize`
   * 直接丟棄（best 存在時恆為真值），「行內最大字級包絡」形同虛設。
   * 修法＝乾脆逐項量、取 min(top)/max(bottom)，不再靠單一 size 推算。
   */
  _pageDlCached(pageIdx) {
    if (!this._selDlCache) return this.adapter.getPageDisplayList(pageIdx);
    if (!this._selDlCache.has(pageIdx)) this._selDlCache.set(pageIdx, this.adapter.getPageDisplayList(pageIdx));
    return this._selDlCache.get(pageIdx);
  }

  _measureLineEnvelope(canvas, pageIdx, yPt, fallbackSizePt) {
    try {
      const dl = this._pageDlCached(pageIdx);
      const widthPt = (dl && dl.width_pt) || 595;
      const scale = canvas.width / widthPt;
      const ctx = canvas.getContext('2d');
      const lineItems = [];
      if (dl && Array.isArray(dl.items)) {
        for (const it of dl.items) {
          if (!it.Text) continue;
          const t = it.Text;
          const sz = t.size_pt || fallbackSizePt || 12;
          if (yPt < t.y - 3 || yPt > t.y + sz + 3) continue;
          lineItems.push(t);
        }
      }
      if (!lineItems.length) return null;
      let top = Infinity, bottom = -Infinity;
      for (const t of lineItems) {
        const sizePt = t.size_pt || fallbackSizePt || 12;
        const px = sizePt * scale;
        const flags = t.flags || 0;
        ctx.font = `${flags & 2 ? 'italic ' : ''}${flags & 1 ? 'bold ' : ''}${px}px "Quire Noto Sans TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif`;
        const sample = (t.text && t.text.trim()) ? t.text : '國Ag';
        const m = ctx.measureText(sample);
        const asc = Math.max(m.fontBoundingBoxAscent || 0, m.actualBoundingBoxAscent || 0, px * 0.96);
        const desc = Math.max(m.fontBoundingBoxDescent || 0, m.actualBoundingBoxDescent || 0, px * 0.26);
        const baselinePx = ((t.y || 0) + sizePt) * scale;
        top = Math.min(top, baselinePx - asc);
        bottom = Math.max(bottom, baselinePx + desc);
      }
      if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) return null;
      return { topPx: top, bottomPx: bottom, heightPx: bottom - top };
    } catch {
      return null;
    }
  }

  renderCaret(opts = {}) {
    if (!this.adapter.engine || !this.adapter.caret) return;
    const { para, cp } = this.adapter.caret;
    const rectJson = this.adapter.caretRect(para, cp);
    if (!rectJson) return;

    const pageIdx = rectJson.page;
    const wrapper = this.pageWrappers && this.pageWrappers[pageIdx];
    if (!wrapper) return;

    this.pageContainer.querySelectorAll('.qword-caret').forEach(c => {
      c.style.display = 'none';
    });

    const caretEl = wrapper.querySelector('.qword-caret');
    const canvas = wrapper.querySelector('.qword-page-canvas');
    if (!caretEl || !canvas) return;

    const dl = this.adapter.getPageDisplayList(pageIdx);
    const widthPt = (dl && dl.width_pt) || 595;
    const scale = (canvas.offsetWidth || canvas.width) / widthPt;

    const m = this._measureInkAt(canvas, pageIdx, rectJson, rectJson.height_pt || 12);
    caretEl.style.left = `${Math.round(rectJson.x_pt * scale)}px`;
    if (m) {
      const cssPerBack = (canvas.offsetWidth || canvas.width || 1) / (canvas.width || 1);
      caretEl.style.top = `${Math.round(m.topPx * cssPerBack)}px`;
      caretEl.style.height = `${Math.max(12, Math.round(m.heightPx * cssPerBack))}px`;
    } else {
      const h = (rectJson.height_pt || 12);
      caretEl.style.top = `${Math.round((rectJson.y_pt - h * 0.04) * scale)}px`;
      caretEl.style.height = `${Math.max(12, Math.round(h * 1.24 * scale))}px`;
    }
    caretEl.style.display = 'block';

    if (this.inputSink) {
      this._anchorInputSink(caretEl);
      const isCoarsePointer = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches;
      if (!(opts.passive && isCoarsePointer)) {
        this.inputSink.focus({ preventScroll: true });
      }
    }
  }

  _anchorInputSink(caretEl) {
    if (!this.inputSink) return;
    if (this._u6Buggy(3)) {
      this.inputSink.style.left = '-9999px';
      this.inputSink.style.top = '-9999px';
      return;
    }
    if (!caretEl || caretEl.style.display === 'none') return;
    const r = caretEl.getBoundingClientRect();
    if (!Number.isFinite(r.left) || !Number.isFinite(r.top)) return;
    this.inputSink.style.left = `${Math.round(r.left)}px`;
    this.inputSink.style.top = `${Math.round(r.top)}px`;
  }

  _scheduleReanchorInputSink() {
    if (this._reanchorRafId || typeof requestAnimationFrame !== 'function') return;
    this._reanchorRafId = requestAnimationFrame(() => {
      this._reanchorRafId = null;
      if (!this.pageContainer) return;
      const activeCaret = Array.from(this.pageContainer.querySelectorAll('.qword-caret'))
        .find(c => c.style.display !== 'none');
      if (activeCaret) this._anchorInputSink(activeCaret);
    });
  }

  renderSelection() {
    if (!this.pageContainer) return;
    this.pageContainer.querySelectorAll('.qword-selection-rect, .qword-sel-handle').forEach(el => el.remove());
    // 承襲 fddd5d5（探針 M8）：清列時一併清掉引用，否則 _positionTouchBar 仍握著一個
    // 已離頁的元素（靠 isConnected 守衛才沒炸，但引用會吊住整顆節點）。
    if (this._touchBarEl && !this._touchBarEl.isConnected) this._touchBarEl = null;
    document.getElementById('qword-touch-bar')?.remove();
    // M2 修復（PM 親驗實錄）：本輪繪製中每行都會要 DisplayList（_appendSelectionRect
    // 取一次、_measureLineEnvelope 又取一次）。40 行選取 = 每幀 80 次整頁
    // JSON 反序列化，拖曳選取直接掉幀。改成本輪快取：同頁只取一次。
    this._selDlCache = new Map();

    if (!this.adapter.engine || !this.adapter.selection) return;

    let s = this.adapter.selection.start;
    let e = this.adapter.selection.end;
    if (s.para > e.para || (s.para === e.para && s.cp > e.cp)) {
      const tmp = s;
      s = e;
      e = tmp;
    }
    if (s.para === e.para && s.cp === e.cp) return;

    for (let p = s.para; p <= e.para; p++) {
      const text = this.adapter.paragraphText(p) || '';
      const totalCp = Array.from(text).length;
      const sCp = (p === s.para) ? s.cp : 0;
      const eCp = (p === e.para) ? e.cp : totalCp;

      let currentLine = null;
      for (let cp = sCp; cp < eCp; cp++) {
        const r = this.adapter.caretRect(p, cp);
        const rNext = this.adapter.caretRect(p, cp + 1);
        if (!r || !rNext) continue;
        const h = r.height_pt || 12;
        const lineTop = r.y_pt - h * 0.04;
        const lineBottom = r.y_pt + h * 1.24;

        if (!currentLine || Math.abs(currentLine.y_pt - r.y_pt) > 1.5 || currentLine.page !== r.page) {
          if (currentLine) {
            this._appendSelectionRect(currentLine);
          }
          currentLine = {
            page: r.page,
            x_pt: r.x_pt,
            y_pt: r.y_pt,
            top_pt: lineTop,
            bottom_pt: lineBottom,
            width_pt: Math.max(2, rNext.x_pt - r.x_pt),
            height_pt: h
          };
        } else {
          currentLine.width_pt = Math.max(currentLine.width_pt, rNext.x_pt - currentLine.x_pt);
          currentLine.top_pt = Math.min(currentLine.top_pt, lineTop);
          currentLine.bottom_pt = Math.max(currentLine.bottom_pt, lineBottom);
          currentLine.height_pt = Math.max(currentLine.height_pt, h);
        }
      }
      if (currentLine) {
        this._appendSelectionRect(currentLine);
      }
    }
    this._renderSelectionHandles();
  }

  _renderSelectionHandles() {
    if (!this.pageContainer || !this.adapter.selection) return;
    const isTouchLike = this._lastPointerType === 'touch'
      || (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches);
    if (!isTouchLike) return;

    const rects = Array.from(this.pageContainer.querySelectorAll('.qword-selection-rect'));
    if (!rects.length) return;
    const first = rects[0];
    const last = rects[rects.length - 1];

    const attachHandle = (rectEl, side) => {
      const layer = rectEl.parentElement;
      if (!layer) return;
      const h = document.createElement('div');
      h.className = `qword-sel-handle ${side}`;
      h.setAttribute('data-handle', side);
      h.setAttribute('aria-label', side === 'start' ? '調整選取起點' : '調整選取終點');
      const leftPx = side === 'start'
        ? parseFloat(rectEl.style.left || '0')
        : (parseFloat(rectEl.style.left || '0') + parseFloat(rectEl.style.width || '0'));
      const topPx = parseFloat(rectEl.style.top || '0') + parseFloat(rectEl.style.height || '0') - 2;
      h.style.left = `${Math.round(leftPx)}px`;
      h.style.top = `${Math.round(topPx)}px`;

      h.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._lastPointerType = e.pointerType || 'touch';
        try { h.setPointerCapture(e.pointerId); } catch {}

        const cmpPos = (a, b) => (a.para !== b.para ? a.para - b.para : a.cp - b.cp);
        let sel = this.adapter.selection;
        let anchor = cmpPos(sel.start, sel.end) <= 0
          ? (side === 'start' ? { ...sel.end } : { ...sel.start })
          : (side === 'start' ? { ...sel.start } : { ...sel.end });

        const pages = Array.from(this.pageContainer.querySelectorAll('.qword-real-page')).map(p => {
          const cv = p.querySelector('.qword-page-canvas');
          return cv ? { el: p, rect: cv.getBoundingClientRect() } : null;
        }).filter(Boolean);

        const onMove = (mv) => {
          mv.preventDefault();
          let best = null; let bestD = Infinity;
          for (const it of pages) {
            const dx = Math.max(it.rect.left - mv.clientX, 0, mv.clientX - it.rect.right);
            const dy = Math.max(it.rect.top - mv.clientY, 0, mv.clientY - it.rect.bottom);
            if (dx + dy < bestD) { bestD = dx + dy; best = it; }
          }
          if (!best || !best.rect.width) return;
          const pageIndex = parseInt(best.el.getAttribute('data-page-index'), 10);
          const dl = this.adapter.getPageDisplayList(pageIndex);
          const widthPt = (dl && dl.width_pt) || 595;
          const scale = best.rect.width / widthPt;
          const cx = Math.min(Math.max(mv.clientX, best.rect.left), best.rect.right - 1);
          const cy = Math.min(Math.max(mv.clientY - 12, best.rect.top), best.rect.bottom - 1);
          const nextPos = this.adapter.caretAt(pageIndex, (cx - best.rect.left) / scale, (cy - best.rect.top) / scale);
          if (!nextPos) return;
          if (cmpPos(nextPos, anchor) === 0) return;
          this.adapter.selection = cmpPos(nextPos, anchor) < 0
            ? { target: 'Body', start: nextPos, end: anchor }
            : { target: 'Body', start: anchor, end: nextPos };
          this.adapter.caret = nextPos;
          this.renderCaret();
          this.renderSelection();
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          this.syncEngineStats();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      layer.appendChild(h);
    };

    attachHandle(first, 'start');
    attachHandle(last, 'end');

    const bar = document.createElement('div');
    bar.id = 'qword-touch-bar';
    bar.className = 'qword-touch-bar';
    const actions = [
      { label: '複製', run: () => this.handleClipboardCopy(false) },
      { label: '剪下', run: () => this.handleClipboardCopy(true) },
      { label: '貼上', run: () => this.handleClipboardPaste() },
      { label: '全選', run: () => this.dispatchCommand('editing:select', { mode: 'all' }, 'live') },
      // 承襲 fddd5d5（誠實標籤）：這條開的是完整右鍵指令面（剪貼簿＋字體＋段落＋樣式），
      // 叫「格式…」會讓用戶以為只有文字格式 → 改「更多…」。
      { label: '更多…', run: () => {
        const br = bar.getBoundingClientRect();
        this._openWordContextMenu(br.left, br.bottom + 6);
      }},
    ];
    for (const a of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = a.label;
      btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        bar.remove();
        a.run();
      });
      bar.appendChild(btn);
    }
    document.body.appendChild(bar);
    this._touchBarEl = bar;
    this._positionTouchBar();
  }

  // 承襲 fddd5d5（探針 M8）：操作列原本是「算一次位置就固定」的 position:fixed 元素，
  // 但選取反白是畫在會捲動的頁面層內 → 一捲動，列就脫離選取懸在半空。
  // 抽出定位函式，捲動時由 positionTouchBarSoon 重排；選取滾出可視區就收列（不留幽靈列）。
  _positionTouchBar() {
    const bar = this._touchBarEl;
    if (!bar || !bar.isConnected) return;
    const rects = Array.from(this.pageContainer ? this.pageContainer.querySelectorAll('.qword-selection-rect') : []);
    if (!rects.length) { bar.remove(); this._touchBarEl = null; return; }
    const fr = rects[0].getBoundingClientRect();
    const lr = rects[rects.length - 1].getBoundingClientRect();
    if (fr.bottom < 0 || lr.top > window.innerHeight) { bar.remove(); this._touchBarEl = null; return; }
    const br = bar.getBoundingClientRect();
    const x = Math.min(Math.max(8, fr.left), Math.max(8, window.innerWidth - br.width - 8));
    const y = fr.top - br.height - 10 > 56
      ? fr.top - br.height - 10
      : Math.min(window.innerHeight - br.height - 64, lr.bottom + 34);
    bar.style.left = `${Math.round(x)}px`;
    bar.style.top = `${Math.round(y)}px`;
  }

  _appendSelectionRect(rectData) {
    const wrapper = this.pageWrappers && this.pageWrappers[rectData.page];
    if (!wrapper) return;
    const caretLayer = wrapper.querySelector('.qword-caret-layer');
    const canvas = wrapper.querySelector('.qword-page-canvas');
    if (!caretLayer || !canvas) return;

    const dl = this._pageDlCached(rectData.page);
    const widthPt = (dl && dl.width_pt) || 595;
    const scale = (canvas.offsetWidth || canvas.width) / widthPt;

    // H5：反白要蓋整行 → 用行包絡（該行所有 Text 項的 min(top)/max(bottom)），
    // 不是以行首 x_pt 命中的那一段字級（同行混排會切掉大字的反白上緣）。
    const fontBox = this._measureLineEnvelope(canvas, rectData.page, rectData.y_pt, rectData.height_pt);
    const cssPerBack = (canvas.offsetWidth || canvas.width || 1) / (canvas.width || 1);
    const fallbackTop = (rectData.top_pt ?? rectData.y_pt) * scale;
    const fallbackBottom = (rectData.bottom_pt ?? (rectData.y_pt + rectData.height_pt * 1.24)) * scale;
    const topPx = fontBox ? Math.min(fallbackTop, fontBox.topPx * cssPerBack) : fallbackTop;
    const bottomPx = fontBox ? Math.max(fallbackBottom, fontBox.bottomPx * cssPerBack) : fallbackBottom;

    const div = document.createElement('div');
    div.className = 'qword-selection-rect';
    div.style.left = `${Math.round(rectData.x_pt * scale)}px`;
    div.style.top = `${Math.round(topPx)}px`;
    div.style.width = `${Math.round(rectData.width_pt * scale)}px`;
    div.style.height = `${Math.max(12, Math.round(bottomPx - topPx))}px`;
    caretLayer.appendChild(div);
  }

  showFormatHint(msg) {
    const pill = document.querySelector('.qword-status-hint');
    const span = pill && pill.querySelector('.qword-status-hint-text');
    if (!pill || !span) return;
    span.textContent = msg;
    pill.hidden = false;
    if (this._formatHintTimer) clearTimeout(this._formatHintTimer);
    this._formatHintTimer = setTimeout(() => { pill.hidden = true; }, 5000);
  }

  _noteFormatRejection(res) {
    if (res && res.needsSelection) {
      this.showFormatHint('請先圈選要套用格式的文字（游標未選取時本殼不套用字元格式，見「說明」）');
      return true;
    }
    return false;
  }

  async handleFormatBold(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatBold(payload?.bold);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      this._noteFormatRejection(res);
    }
  }

  async handleFormatItalic(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatItalic(payload?.italic);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      this._noteFormatRejection(res);
    }
  }

  async handleFormatColor(payload) {
    if (!this.adapter.engine) return;
    const color = payload?.color || '#e74c3c';
    const res = this.adapter.formatColor(color);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      this._noteFormatRejection(res);
    }
  }

  // K29e 六欄 UI 落地層（U4b）：全部真呼 adapter 的 buildFormatTextRangeMutation
  // → apply_mutation_json 路徑；res.ok=false（引擎拒絕或形態非法）時補一筆
  // 失敗日誌（U4 誠實紀律：考卷讀得到真實失敗，不會看到全部成功的假象）。
  async handleFormatUnderline(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatUnderline(payload?.style);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('format:underline');
    }
  }

  // U4f：底線形態下拉落地層（Ribbon split-arrow 選單）。core 臂已擋非法形態，
  // adapter.formatUnderline 再做一次正規化閘門（雙層都不代收 wavy／words）；
  // res.ok=false 補失敗日誌（U4 誠實紀律同款）。
  async handleFormatUnderlineStyle(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatUnderline(payload?.style);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('format:underline-style', payload || {}, String(res.error || ''), 'live');
    }
  }

  async handleFormatStrikethrough(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatStrikethrough(payload?.style);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('format:strikethrough');
    }
  }

  async handleFormatVertAlign(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatVertAlign(payload?.mode || 'superscript');
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('format:vert-align');
    }
  }

  async handleFormatHighlight(payload) {
    if (!this.adapter.engine) return;
    const res = this.adapter.formatHighlight(payload?.color || '#FFFF00');
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('format:highlight');
    }
  }

  async handleSetFontFamily(payload) {
    if (!this.adapter.engine) return;
    const family = payload?.family;
    if (!family) {
      this.core.recordCommandFailure('font:family');
      return;
    }
    const res = this.adapter.setFontFamily(family);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('font:family');
    }
  }

  async handleClearDirectFormatting() {
    if (!this.adapter.engine) return;
    const res = this.adapter.clearDirectCharFormatting();
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (!this._noteFormatRejection(res)) {
      this.core.recordCommandFailure('font:clear-formatting');
    }
  }

  async handleGrowFont() {
    if (!this.adapter.engine) return;
    const res = this.adapter.growFont();
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      this._noteFormatRejection(res);
    }
  }

  async handleShrinkFont() {
    if (!this.adapter.engine) return;
    const res = this.adapter.shrinkFont();
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      this._noteFormatRejection(res);
    }
  }

  async handleSetFontSize(payload) {
    if (!this.adapter.engine) return;
    const size = payload?.size || 12;
    const res = this.adapter.setFontSize(size);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      this._noteFormatRejection(res);
    }
  }

  async handleAlign(payload) {
    if (!this.adapter.engine) return;
    const align = payload?.alignment || 'left';
    const res = this.adapter.setAlignment(align);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    }
  }

  async handleApplyStyle(payload) {
    if (!this.adapter.engine) return;
    const styleId = payload?.styleId || 'Normal';
    const res = this.adapter.setStyle(styleId);
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      console.warn(`[QWordUI] 樣式 ${styleId} 套用失敗:`, res.error);
    }
  }

  /**
   * 顯示輕量型功能選項浮層（零外部依賴，嚴格 CSP）
   */
  _openChoicePopover(title, items, onPick) {
    const existing = document.getElementById('qword-quick-popover');
    if (existing) existing.remove();

    const pop = document.createElement('div');
    pop.id = 'qword-quick-popover';
    pop.setAttribute('role', 'menu');
    pop.style.cssText = [
      'position:fixed', 'top:104px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:2200', 'min-width:220px', 'max-width:320px',
      'background:#ffffff', 'border:1px solid #d1d1d1', 'border-radius:8px',
      'box-shadow:0 8px 28px rgba(0,0,0,0.16)', 'padding:6px',
      'font-family:inherit', 'color:#242424'
    ].join(';');

    const hdr = document.createElement('div');
    hdr.textContent = title;
    hdr.style.cssText = 'font-size:12px;font-weight:600;color:#605e5c;padding:6px 10px 4px;border-bottom:1px solid #edebe9;margin-bottom:4px;';
    pop.appendChild(hdr);

    const close = () => {
      pop.remove();
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onEsc, true);
    };
    const onOutside = (e) => { if (!pop.contains(e.target)) close(); };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };

    for (const item of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.style.cssText = [
        'display:flex', 'justify-content:space-between', 'align-items:center',
        'width:100%', 'padding:7px 10px', 'border:none', 'background:transparent',
        'border-radius:5px', 'cursor:pointer', 'font-size:13px', 'color:#242424',
        'text-align:left'
      ].join(';');
      btn.addEventListener('mouseenter', () => { btn.style.background = '#f3f2f1'; });
      btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
      const lbl = document.createElement('span');
      lbl.textContent = item.label;
      btn.appendChild(lbl);
      if (item.sub) {
        const sub = document.createElement('span');
        sub.textContent = item.sub;
        sub.style.cssText = 'font-size:11px;color:#605e5c;margin-left:12px;';
        btn.appendChild(sub);
      }
      btn.addEventListener('click', () => {
        close();
        onPick(item.value);
      });
      pop.appendChild(btn);
    }

    document.body.appendChild(pop);
    // M1 修復（PM 親驗實錄）：延遲到 setTimeout(0) 才註冊監聽 → 若在這 0ms 內就
    // 關掉選單（快速連點、或 destroy()），cleanup 先跑（移除根本不存在的監聽＝空轉），
    // 之後 add 才執行，兩條監聽就永久留在 document 上。改立即註冊：本選單是在
    // contextmenu（pointerdown 之後）才建立，觸發它的那顆事件已派發完畢，不會自關。
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onEsc, true);
  }

  async _afterDocMutation(toastText) {
    await this.refreshPages();
    this.renderCaret();
    this.renderSelection();
    this.syncEngineStats();
    if (typeof this.syncRulerGeometry === 'function') {
      this.syncRulerGeometry();
    }
    if (toastText && this.statusMsgEl) {
      this.statusMsgEl.textContent = toastText;
    }
  }

  async handleLineSpacing(payload = {}) {
    if (!this.adapter.engine) return;
    const apply = async (mult) => {
      const res = this.adapter.setLineSpacing(mult);
      if (res && res.ok) {
        await this._afterDocMutation(`已套用 ${mult} 倍行距`);
      } else if (res && res.error && this.statusMsgEl) {
        this.statusMsgEl.textContent = `行距套用失敗：${res.error}`;
      }
    };
    if (payload && Number.isFinite(Number(payload.mult))) {
      await apply(Number(payload.mult));
      return;
    }
    this._openChoicePopover('段落行距', [
      { label: '單行間距', sub: '1.0', value: 1.0 },
      { label: '預設間距', sub: '1.15', value: 1.15 },
      { label: '1.5 倍行距', sub: '1.5', value: 1.5 },
      { label: '雙倍行距', sub: '2.0', value: 2.0 },
      { label: '2.5 倍行距', sub: '2.5', value: 2.5 },
      { label: '3.0 倍行距', sub: '3.0', value: 3.0 },
    ], apply);
  }

  async handleIndentStep(payload = {}) {
    if (!this.adapter.engine) return;
    const deltaCm = Number(payload?.deltaCm || 0);
    const curLeftCm = Number(this.core.getState().indents?.left || 0);
    const nextLeftCm = Math.max(0, Math.min(12, +(curLeftCm + deltaCm).toFixed(2)));
    this.core.setIndent('left', nextLeftCm);
    const pt = +(nextLeftCm * 28.3465).toFixed(2);
    const res = this.adapter.setParagraphIndent({ indentLeftPt: pt });
    if (res && res.ok) {
      await this._afterDocMutation(`段落左縮排已設為 ${nextLeftCm} cm`);
    } else if (res && res.error && this.statusMsgEl) {
      this.statusMsgEl.textContent = `縮排未寫入：${res.error}`;
    }
  }

  async handleInsertPageBreak() {
    if (!this.adapter.engine) return;
    const res = this.adapter.insertPageBreak();
    if (res && res.ok) {
      await this._afterDocMutation('已插入分頁符號');
    } else if (res && res.error && this.statusMsgEl) {
      this.statusMsgEl.textContent = `插入分頁符號失敗：${res.error}`;
    }
  }

  async handleLayoutMargins(payload = {}) {
    if (!this.adapter.engine) return;
    const apply = async (m) => {
      const res = this.adapter.setSectionProperties({
        margin_top_pt: m.top,
        margin_bottom_pt: m.bottom,
        margin_left_pt: m.left,
        margin_right_pt: m.right,
      });
      if (res && res.ok) {
        await this._afterDocMutation(`已套用「${m.name}」邊界`);
      } else if (res && res.error && this.statusMsgEl) {
        this.statusMsgEl.textContent = `邊界設定失敗：${res.error}`;
      }
    };
    if (payload && payload.margin_top_pt !== undefined) {
      await apply({ name: '自訂', top: payload.margin_top_pt, bottom: payload.margin_bottom_pt, left: payload.margin_left_pt, right: payload.margin_right_pt });
      return;
    }
    this._openChoicePopover('頁面邊界', [
      { label: '標準', sub: '上下左右 2.54 cm', value: { name: '標準', top: 72, bottom: 72, left: 72, right: 72 } },
      { label: '窄', sub: '上下左右 1.27 cm', value: { name: '窄', top: 36, bottom: 36, left: 36, right: 36 } },
      { label: '適中', sub: '上下 2.54 / 左右 1.91 cm', value: { name: '適中', top: 72, bottom: 72, left: 54, right: 54 } },
      { label: '寬', sub: '上下 2.54 / 左右 5.08 cm', value: { name: '寬', top: 72, bottom: 72, left: 144, right: 144 } },
    ], apply);
  }

  async handleLayoutOrientation(payload = {}) {
    if (!this.adapter.engine) return;
    const apply = async (orient) => {
      const res = this.adapter.setSectionProperties({ orientation: orient });
      if (res && res.ok) {
        await this._afterDocMutation(`紙張方向已切換為${orient === 'Landscape' ? '橫向' : '直向'}`);
      } else if (res && res.error && this.statusMsgEl) {
        this.statusMsgEl.textContent = `切換方向失敗：${res.error}`;
      }
    };
    if (payload && (payload.orientation === 'Portrait' || payload.orientation === 'Landscape')) {
      await apply(payload.orientation);
      return;
    }
    this._openChoicePopover('紙張方向', [
      { label: '直向', sub: 'Portrait', value: 'Portrait' },
      { label: '橫向', sub: 'Landscape', value: 'Landscape' },
    ], apply);
  }

  async handleLayoutSize(payload = {}) {
    if (!this.adapter.engine) return;
    const apply = async (sz) => {
      const res = this.adapter.setSectionProperties({
        page_width_pt: sz.w,
        page_height_pt: sz.h,
      });
      if (res && res.ok) {
        await this._afterDocMutation(`紙張大小已套用為 ${sz.name}`);
      } else if (res && res.error && this.statusMsgEl) {
        this.statusMsgEl.textContent = `紙張大小設定失敗：${res.error}`;
      }
    };
    if (payload && payload.widthPt && payload.heightPt) {
      await apply({ name: '自訂', w: payload.widthPt, h: payload.heightPt });
      return;
    }
    this._openChoicePopover('紙張大小', [
      { label: 'A4', sub: '21.0 × 29.7 cm', value: { name: 'A4', w: 595.28, h: 841.89 } },
      { label: 'Letter (信紙)', sub: '21.59 × 27.94 cm', value: { name: 'Letter', w: 612, h: 792 } },
      { label: 'Legal (法務)', sub: '21.59 × 35.56 cm', value: { name: 'Legal', w: 612, h: 1008 } },
      { label: 'A3', sub: '29.7 × 42.0 cm', value: { name: 'A3', w: 841.89, h: 1190.55 } },
      { label: 'A5', sub: '14.8 × 21.0 cm', value: { name: 'A5', w: 419.53, h: 595.28 } },
    ], apply);
  }

  async handleLayoutColumns(payload = {}) {
    if (!this.adapter.engine) return;
    const apply = async (num) => {
      const res = this.adapter.setSectionProperties({ cols: { num, space_pt: 36 } });
      if (res && res.ok) {
        await this._afterDocMutation(`版面已設為 ${num} 欄`);
      } else if (res && res.error && this.statusMsgEl) {
        this.statusMsgEl.textContent = `分欄設定失敗：${res.error}`;
      }
    };
    if (payload && Number.isFinite(Number(payload.num))) {
      await apply(Number(payload.num));
      return;
    }
    this._openChoicePopover('分欄', [
      { label: '單欄', sub: '1 欄', value: 1 },
      { label: '雙欄', sub: '2 欄', value: 2 },
      { label: '三欄', sub: '3 欄', value: 3 },
    ], apply);
  }

  async handleLayoutBreaks(payload = {}) {
    if (!this.adapter.engine) return;
    const apply = async (kind) => {
      const res = kind === 'Page'
        ? this.adapter.insertPageBreak()
        : this.adapter.insertSectionBreak(kind);
      if (res && res.ok) {
        const label = kind === 'Page' ? '分頁符號' : (kind === 'Continuous' ? '接續本頁分節符號' : '下一頁分節符號');
        await this._afterDocMutation(`已插入${label}`);
      } else if (res && res.error && this.statusMsgEl) {
        this.statusMsgEl.textContent = `插入分隔符號失敗：${res.error}`;
      }
    };
    if (payload && payload.kind) {
      await apply(payload.kind);
      return;
    }
    this._openChoicePopover('分隔設定', [
      { label: '分頁符號', sub: 'Page Break', value: 'Page' },
      { label: '分節符號（下一頁）', sub: 'NextPage', value: 'NextPage' },
      { label: '分節符號（接續本頁）', sub: 'Continuous', value: 'Continuous' },
    ], apply);
  }

  async handleInsertNote(payload = {}) {
    if (!this.adapter.engine) return;
    const kind = payload?.kind === 'Endnote' ? 'Endnote' : 'Footnote';
    const label = kind === 'Endnote' ? '尾註' : '註腳';
    const res = this.adapter.insertNote(kind, '');
    if (res && res.ok) {
      await this._afterDocMutation(`已於游標處插入${label}`);
    } else if (res && res.error && this.statusMsgEl) {
      this.statusMsgEl.textContent = `插入${label}失敗：${res.error}`;
    }
  }

  handleSelectAll() {
    if (!this.adapter.engine) return;
    if (this.adapter.selectAll()) {
      this.renderSelection();
      this.renderCaret();
      if (this.statusMsgEl) this.statusMsgEl.textContent = '已全選文件內容';
    }
  }

  async handleClipboardCopy(isCut = false) {
    if (!this.adapter.engine) return;
    const text = this.adapter.getSelectedText();
    if (!text) {
      if (this.statusMsgEl) this.statusMsgEl.textContent = isCut ? '請先圈選文字再剪下' : '請先圈選文字再複製';
      return;
    }
    this._internalClipboard = text;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      }
    } catch (_) {
      // 無剪貼簿權限時改用內部暫存
    }
    if (isCut) {
      const res = this.adapter._deleteSelectionIfExists();
      if (res && res.replaced && !res.error) {
        await this._afterDocMutation(`已剪下 ${Array.from(text).length} 個字元`);
      }
    } else if (this.statusMsgEl) {
      this.statusMsgEl.textContent = `已複製 ${Array.from(text).length} 個字元`;
    }
  }

  async handleClipboardPaste() {
    if (!this.adapter.engine) return;
    let text = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        text = await navigator.clipboard.readText();
      }
    } catch (_) {
      // 退回內部剪貼簿
    }
    if (!text) text = this._internalClipboard || '';
    if (!text) {
      if (this.statusMsgEl) this.statusMsgEl.textContent = '剪貼簿無可貼上的文字';
      return;
    }
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 0) {
        const r = this.adapter.typeAt(this.adapter.caret.para, this.adapter.caret.cp, lines[i]);
        if (!r || !r.ok) break;
      }
      if (i < lines.length - 1) {
        const er = this.adapter.enter(this.adapter.caret.para, this.adapter.caret.cp);
        if (!er || !er.ok) break;
      }
    }
    await this._afterDocMutation('已貼上剪貼簿內容');
  }

  async handleClipboardPastePlainText() {
    if (!this.adapter.engine) return;
    let text = '';
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        text = await navigator.clipboard.readText();
      }
    } catch (_) {
      // fallback
    }
    if (!text) text = this._internalClipboard || '';
    const cleaned = String(text || '').replace(/\r\n/g, '\n').replace(/[\t ]+/g, ' ').replace(/\n{2,}/g, ' ').trim();
    if (!cleaned) {
      this.showFormatHint?.('剪貼簿無可貼上的純文字');
      return;
    }
    const r = this.adapter.typeAt(this.adapter.caret.para, this.adapter.caret.cp, cleaned);
    if (r && r.ok !== false) {
      await this._afterDocMutation('已以純文字貼上（移除多餘格式與換行）');
    }
  }

  async handleFormatPainter() {
    if (!this.adapter.engine) return;
    const fpBtn = document.querySelector('[data-command="clipboard:format-painter"]');
    if (!this._formatPainterStyle) {
      const st = this.core.getState();
      this._formatPainterStyle = {
        bold: Boolean(st.bold),
        italic: Boolean(st.italic),
        underline: Boolean(st.underline),
        strikethrough: Boolean(st.strikethrough),
        fontColor: st.fontColor || null,
      };
      if (fpBtn) fpBtn.classList.add('active');
      this.showFormatHint?.('已複製格式 — 請選取目標文字後再按一次「複製格式」套用');
      return;
    }
    const picked = this._formatPainterStyle;
    this._formatPainterStyle = null;
    if (fpBtn) fpBtn.classList.remove('active');
    const st = this.core.getState();
    if (Boolean(st.bold) !== picked.bold) this.dispatchCommand('format:bold', {}, 'live');
    if (Boolean(st.italic) !== picked.italic) this.dispatchCommand('format:italic', {}, 'live');
    if (Boolean(st.underline) !== picked.underline) this.dispatchCommand('format:underline', {}, 'live');
    if (Boolean(st.strikethrough) !== picked.strikethrough) this.dispatchCommand('format:strikethrough', {}, 'live');
    if (picked.fontColor && picked.fontColor !== st.fontColor) {
      this.dispatchCommand('format:font-color', { color: picked.fontColor }, 'live');
    }
    this.showFormatHint?.('已套用複製的字元格式');
  }

  openWordCountDialog() {
    if (!this.adapter.engine) return;
    const existing = document.getElementById('qword-wordcount-dialog');
    if (existing) existing.remove();
    const wc = this.adapter.getWordCount ? this.adapter.getWordCount() : { words: 0, chars: 0 };
    const pages = this.adapter.pageCount ? this.adapter.pageCount() : 0;
    const paras = this.adapter.paragraphCount ? this.adapter.paragraphCount() : 0;

    const overlay = document.createElement('div');
    overlay.id = 'qword-wordcount-dialog';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.32);z-index:2400;display:flex;align-items:center;justify-content:center;';
    const card = document.createElement('div');
    card.style.cssText = 'background:#fff;border-radius:10px;padding:18px 22px;min-width:280px;box-shadow:0 12px 36px rgba(0,0,0,0.2);color:#242424;';
    card.innerHTML = [
      '<div style="font-size:16px;font-weight:600;margin-bottom:12px;">字數統計</div>',
      '<div style="display:grid;grid-template-columns:1fr auto;gap:8px 24px;font-size:13px;margin-bottom:16px;">',
      `<span>頁數</span><strong>${pages}</strong>`,
      `<span>段落數</span><strong>${paras}</strong>`,
      `<span>字數</span><strong>${wc.words ?? 0}</strong>`,
      `<span>字元數</span><strong>${wc.chars ?? 0}</strong>`,
      '</div>',
      '<div style="text-align:right;"><button type="button" id="qword-wc-close" style="padding:6px 16px;border-radius:6px;border:none;background:#185abd;color:#fff;cursor:pointer;font-size:13px;">關閉</button></div>'
    ].join('');
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    card.querySelector('#qword-wc-close').addEventListener('click', () => overlay.remove());
    document.body.appendChild(overlay);
  }

  openFindReplaceBar(showReplace = false) {
    if (!this.adapter.engine) return;
    let bar = document.getElementById('qword-find-bar');
    if (bar) bar.remove();

    bar = document.createElement('div');
    bar.id = 'qword-find-bar';
    bar.style.cssText = [
      'position:fixed', 'top:104px', 'right:24px', 'z-index:2300',
      'background:#fff', 'border:1px solid #d1d1d1', 'border-radius:8px',
      'box-shadow:0 8px 28px rgba(0,0,0,0.16)', 'padding:10px 12px',
      'display:flex', 'flex-direction:column', 'gap:8px', 'min-width:300px',
      'font-size:13px', 'color:#242424'
    ].join(';');

    const row1 = document.createElement('div');
    row1.style.cssText = 'display:flex;gap:6px;align-items:center;';
    const findInput = document.createElement('input');
    findInput.type = 'text';
    findInput.placeholder = '尋找文字…';
    findInput.style.cssText = 'flex:1;padding:5px 8px;border:1px solid #c8c6c4;border-radius:5px;font-size:13px;';
    const countSpan = document.createElement('span');
    countSpan.style.cssText = 'font-size:11px;color:#605e5c;min-width:44px;text-align:center;';
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.textContent = '下一個';
    nextBtn.style.cssText = 'padding:5px 9px;border:1px solid #c8c6c4;border-radius:5px;background:#f3f2f1;cursor:pointer;font-size:12px;';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.style.cssText = 'padding:4px 8px;border:none;background:transparent;cursor:pointer;font-size:16px;color:#605e5c;';
    row1.append(findInput, countSpan, nextBtn, closeBtn);
    bar.appendChild(row1);

    let matches = [];
    let matchIdx = -1;

    const selectMatch = (idx) => {
      if (!matches.length) {
        countSpan.textContent = '0 / 0';
        return;
      }
      matchIdx = ((idx % matches.length) + matches.length) % matches.length;
      const m = matches[matchIdx];
      this.adapter.selection = { start: { para: m.para, cp: m.start }, end: { para: m.para, cp: m.end } };
      this.adapter.caret = { para: m.para, cp: m.end };
      this.renderSelection();
      this.renderCaret();
      countSpan.textContent = `${matchIdx + 1} / ${matches.length}`;
    };

    const runFind = (advance = false) => {
      const q = findInput.value;
      matches = this.adapter.findMatches(q);
      if (!matches.length) {
        matchIdx = -1;
        countSpan.textContent = q ? '0 / 0' : '';
        return;
      }
      selectMatch(advance ? matchIdx + 1 : 0);
    };

    findInput.addEventListener('input', () => runFind(false));
    findInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); runFind(true); }
      if (e.key === 'Escape') { bar.remove(); }
    });
    nextBtn.addEventListener('click', () => runFind(true));
    closeBtn.addEventListener('click', () => bar.remove());

    if (showReplace) {
      const row2 = document.createElement('div');
      row2.style.cssText = 'display:flex;gap:6px;align-items:center;';
      const repInput = document.createElement('input');
      repInput.type = 'text';
      repInput.placeholder = '取代為…';
      repInput.style.cssText = 'flex:1;padding:5px 8px;border:1px solid #c8c6c4;border-radius:5px;font-size:13px;';
      const repOneBtn = document.createElement('button');
      repOneBtn.type = 'button';
      repOneBtn.textContent = '取代';
      repOneBtn.style.cssText = 'padding:5px 9px;border:1px solid #185abd;border-radius:5px;background:#185abd;color:#fff;cursor:pointer;font-size:12px;';
      const repAllBtn = document.createElement('button');
      repAllBtn.type = 'button';
      repAllBtn.textContent = '全部';
      repAllBtn.style.cssText = 'padding:5px 9px;border:1px solid #c8c6c4;border-radius:5px;background:#f3f2f1;cursor:pointer;font-size:12px;';
      row2.append(repInput, repOneBtn, repAllBtn);
      bar.appendChild(row2);

      repOneBtn.addEventListener('click', async () => {
        if (!matches.length) runFind(false);
        if (!matches.length || matchIdx < 0) return;
        const m = matches[matchIdx];
        const res = this.adapter.replaceRange(m.para, m.start, m.end, repInput.value);
        if (res && res.ok) {
          await this._afterDocMutation('已取代 1 處文字');
          runFind(false);
        }
      });

      repAllBtn.addEventListener('click', async () => {
        const q = findInput.value;
        if (!q) return;
        const all = this.adapter.findMatches(q);
        if (!all.length) return;
        // 由後往前取代，確保索引不偏移
        let replaced = 0;
        for (let i = all.length - 1; i >= 0; i--) {
          const m = all[i];
          const r = this.adapter.replaceRange(m.para, m.start, m.end, repInput.value);
          if (r && r.ok) replaced++;
        }
        await this._afterDocMutation(`已全部取代 ${replaced} 處文字`);
        runFind(false);
      });
    }

    document.body.appendChild(bar);
    findInput.focus();
  }

  async handleType(payload = {}) {
    if (!this.adapter.engine) return;
    const text = payload.text || '';
    if (!text) return;

    const res = this.adapter.typeAt(payload.para, payload.cp, text);
    if (res.ok) {
      this.adapter.selection = null;
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else {
      console.warn('[QWordUI] 打字變更被拒絕:', res.error);
    }
  }

  async handleBackspace() {
    if (!this.adapter.engine) return;
    const res = this.adapter.backspace();
    if (res.ok) {
      this.adapter.selection = null;
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (res.error) {
      console.log('[QWordUI] 退格未執行:', res.error);
    }
  }

  async handleEnter(payload = {}) {
    if (!this.adapter.engine) return;
    const res = this.adapter.enter(undefined, undefined, { soft: !!payload.soft });
    if (res.ok) {
      this.adapter.selection = null;
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    } else if (res.error) {
      console.log('[QWordUI] 換行未執行:', res.error);
    }
  }

  /**
   * U4k：Delete 鍵。選區優先刪選區；無選區刪游標後一格（段尾則無後方字元，
   * 不跨段合併——那是 Backspace 段頭的語義，Word 同口徑）。
   */
  async handleDelete() {
    if (!this.adapter.engine) return;
    const res = this.adapter.deleteForward();
    if (res === null) return; // 段尾無字可刪：無操作（Word 同口徑）
    if (!res.ok) { console.log('[QWordUI] Delete 未執行:', res.error); return; }
    this.adapter.selection = null;
    await this.refreshPages();
    this.renderCaret();
    this.renderSelection();
    this.syncEngineStats();
  }

  /**
   * U4k：Shift＋方向鍵延伸選區。錨點規則與 Word 一致：
   * - 無選區時起點＝目前游標，focus 端移動一格（跨段界時越界到鄰段）；
   * - 有選區時收放 focus 端（已在段界繼續走就進鄰段）。
   * 上下鍵用 caretRect 的 x_pt 找鄰段最近 cp（發射同源尺，不造第二把尺）。
   */
  handleSelectionExtend(key) {
    const a = this.adapter;
    if (!a.engine || !a.caret) return;
    let anchor, focus;
    if (a.selection && a.selection.start && a.selection.end) {
      anchor = { ...a.selection.start };
      focus = { ...a.selection.end };
    } else {
      anchor = { ...a.caret };
      focus = { ...a.caret };
    }

    const paraLen = (p) => Array.from(a.paragraphText(p) || '').length;
    const pc = a.paragraphCount();
    const atSegEnd = (pos) => focus.cp >= paraLen(focus.para);
    const atSegStart = (pos) => focus.cp <= 0;

    if (key === 'ArrowLeft') {
      if (focus.cp > 0) focus.cp--;
      else if (focus.para > 0) { focus.para--; focus.cp = paraLen(focus.para); }
    } else if (key === 'ArrowRight') {
      if (focus.cp < paraLen(focus.para)) focus.cp++;
      else if (focus.para + 1 < pc) { focus.para++; focus.cp = 0; }
    } else if (key === 'Home') {
      focus.cp = 0;
    } else if (key === 'End') {
      focus.cp = paraLen(focus.para);
    } else {
      // 上下鍵：以幾何找鄰段（跨頁由 caretAt 反查處理，僅限同文件內）。
      const cur = a.caretRect(focus.para, focus.cp);
      if (!cur) return;
      const dir = key === 'ArrowUp' ? -1 : 1;
      let probe = { ...focus };
      for (let guard = 0; guard <= paraLen(probe.para); guard++) {
        if (dir < 0 ? atSegStart() : atSegEnd()) {
          if (probe.para + dir < 0 || probe.para + dir >= pc) return;
          probe = { para: probe.para + dir, cp: dir < 0 ? paraLen(probe.para + dir) : 0 };
          focus = probe;
          break;
        }
        const nextCp = focus.cp + dir;
        const next = a.caretRect(focus.para, nextCp);
        if (!next) return;
        if (next.y_pt !== cur.y_pt) { // 換列了 → 落進上一列／下一列
          const np = dir < 0 ? focus.cp - 1 : focus.cp + 1;
          if (np < 0) { if (focus.para <= 0) return; focus = { para: focus.para - 1, cp: paraLen(focus.para - 1) }; }
          else if (np > paraLen(focus.para)) { if (focus.para + 1 >= pc) return; focus = { para: focus.para + 1, cp: 0 }; }
          else focus.cp = np;
          break;
        }
        focus.cp = nextCp;
        // x 錨定：找與原 x_pt 最近者（同列移動中持續校正）
        const r = a.caretRect(focus.para, focus.cp);
        if (r && cur.x_pt !== undefined && r.x_pt !== undefined) {
          const r2 = a.caretRect(focus.para, focus.cp + 1);
          if (r2 && Math.abs(r2.x_pt - cur.x_pt) < Math.abs(r.x_pt - cur.x_pt)) focus.cp = focus.cp + 1;
        }
      }
    }
    if (anchor.para === focus.para && anchor.cp === focus.cp) {
      a.selection = null;
    } else {
      a.selection = { target: 'Body', start: anchor, end: focus };
    }
    a.caret = { ...focus };
    this.renderCaret();
    this.renderSelection();
    this.syncEngineStats();
  }

  async handleUndo() {
    if (!this.adapter.engine) return;
    this._abortComposition();
    const res = this.adapter.undo();
    if (res.ok && res.undone) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    }
  }

  async handleRedo() {
    if (!this.adapter.engine) return;
    this._abortComposition();
    const res = this.adapter.redo();
    if (res.ok && res.redone) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
    }
  }

  async handleInsertTable(payload = {}) {
    const rows = Number(payload?.rows);
    const cols = Number(payload?.cols);
    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows <= 0 || cols <= 0) {
      this.showErrorModal('表格尺寸不合法', `需要列數與欄數皆為正整數，收到 ${payload?.rows} × ${payload?.cols}。`);
      return;
    }
    if (!this.adapter.engine) {
      // 誠實回報：引擎尚未載入文件時不得讓使用者以為表格已插入。
      this.showErrorModal('尚未開啟文件', '目前尚未載入任何 DOCX 文件，無法插入表格。');
      return;
    }
    const res = this.adapter.insertTable(rows, cols);
    if (res.ok) {
      // 記下這張表為後續行列／屬性操作的作用對象。U4d L6：值來自 adapter 的
      // 引擎真索引反查（游標段落落在哪張＝剛插的那張），**不是** tableCount()-1
      // 的盲設——插入錨點是游標段落，游標在前段時新表不排在清單最後，盲設會
      // 把後續操作指向舊表（agy 覆核坐實）。反查不可得時是 null，resolveRootSlot
      // 會如實走「無法判定目標」的誠實路徑。
      this.activeTableSlot = this.adapter.lastInsertedRootSlot;
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
      console.log(`[QWordUI] M4.1 InsertTable 成功：${rows} × ${cols}（段落數=${this.adapter.paragraphCount()}）`);
    } else {
      this._reportEngineRejection('table:grid-select', { rows, cols }, res);
      this.showErrorModal('表格插入失敗', String(res.error || '引擎拒絕了本次插入操作。'));
    }
  }

  // ── U4：M4.3／M4.4／M4.6／M5.1 落地層（真呼引擎，失敗如實回報）──────────────
  //
  // 共同契約：
  // 1. core 層已驗過參數，這裡仍會再守一次「引擎是否已載入文件」——沒有文件
  //    時任何 mutation 都不可能被執行，不得讓呼叫端以為成功。
  // 2. 引擎回 ok=false 一律走 _reportEngineRejection（補一筆 handled=false 的
  //    日誌）＋錯誤彈窗，禁止靜默。
  // 3. 成功後必走 reflow 路徑（refreshPages/renderCaret/syncEngineStats），
  //    畫面與狀態列反映的是引擎重算後的顯示列表，JS 端零幾何推算。

  /**
   * U4c：游標→儲存格反查（E 卡 table_locator_json 綁定）。
   * 回 null＝游標不在根表格格內／引擎殼未帶此綁定（舊 pkg），呼叫端據實降級，
   * 不猜座標。巢狀表（nested_steps 非空）本輪白名單外：不猜、如實回 null。
   */
  _caretCellTarget() {
    const eng = this.adapter?.engine;
    if (!eng || typeof eng.table_locator_json !== 'function' || !this.adapter.caret) return null;
    let raw = null;
    try { raw = eng.table_locator_json(this.adapter.caret.para); } catch { return null; }
    if (!raw) return null;
    let loc = null;
    try { loc = JSON.parse(raw); } catch { return null; }
    const path = loc.table_path;
    const cp = loc.cell_path;
    if (!path || !cp) return null;
    if (path.target !== 'Body' || (Array.isArray(path.nested_steps) && path.nested_steps.length > 0)) return null;
    if (!Number.isInteger(path.root_slot) || !Number.isInteger(cp.row) || !Number.isInteger(cp.cell)) return null;
    return {
      rootSlot: path.root_slot,
      row: cp.row,
      cell: cp.cell,
      gridCol: Number.isInteger(cp.grid_col_start) ? cp.grid_col_start : null
    };
  }

  /**
   * U4c：組裝表格／儲存格家族 Ribbon 鈕的 payload。
   * 座標全部來自引擎反查（游標所在段→(table,row,col,grid_col)），外殼零猜測；
   * 游標不在根表格格內時回空物件，由 core 驗證層決定降級（誠實分層契約）。
   */
  _tableCommandPayload(cmdId) {
    const payload = {};
    if (!/^(table|cell):/.test(String(cmdId))) return payload;
    const t = this._caretCellTarget();
    if (t) {
      payload.rootSlot = t.rootSlot;
      payload.row = t.row;
      payload.cell = t.cell;
      if (t.gridCol !== null) payload.gridCol = t.gridCol;
    }
    // 「插入列／插入欄」兩顆通用鈕在 core 命令表沒有 fixedPosition（同名單一
    // 命令只有一個落點語義）——鈕面 title 已寫明「游標列下方／游標欄右側」，
    // 這裡據鈕面語義補 position，非外殼自作主張：無 position 該鈕必被 core 擋。
    if (cmdId === 'table:row-insert' || cmdId === 'table:col-insert') payload.position = 'After';
    if (cmdId === 'table:width') {
      const input = document.getElementById('table-width-input');
      if (input && input.value !== '') payload.widthPt = Number(input.value);
    }
    return payload;
  }

  /** 決定本次操作作用於哪張根表格（TablePath.root_slot）。
   *
   * U4d L6 改寫：引擎真索引（table_locator_json，t_f91e5773 綁定）落地後，
   * 解析順序收窄為——
   *   1. 呼叫端明確指定 → 用之（並記為最近操作對象）
   *   2. **游標反查**：游標段落真的落在某張表的格內 → 那張就是目標（「點哪張
   *      改哪張」由引擎回答，不是外殼猜）
   *   3. 游標在表外：本 session 最近一次真反查記下的那張（activeTableSlot）
   *   4. 文件只有一張表 → 0（無歧義）
   * 三者皆不可得（多張表＋游標在表外＋無近期記錄）時回 null，上層如實回報
   * 「無法判定目標表格」——**禁止靜默退回 count-1**：插入錨點是游標段落，
   * 新表不必然排在最後，末張猜測會操作到用戶沒點的表（agy 覆核坐實，紅燈
   * 實錄見 docs/word-ui-u4d-fixes-report.md L6）。
   *
   * U4e S1（巢狀表跨層守衛）：游標落在**巢狀表**格內時，locator 反查回來的
   * rootSlot 是**外層根表**的槽號、巢狀座標全在 nestedSteps 裡。舊版直接取
   * rootSlot 丟棄 nestedSteps 以純整數傳下去——用戶游標在巢狀表裡點「刪除列」，
   * 實際靜默刪掉外層根表末列，零提示（agy 審查實錄：resolveRootSlot 實得 0，
   * deleteTableRow(0,1) ok=true，外層 rows 2→1）。本輪白名單不做巢狀操作支援：
   * nestedSteps 非空一律回 null 並記 _nestedCaretBlocked 旗標，由
   * _requireTableTarget 誠實拒＋彈窗說明（誠實拒勝過靜默改錯表）。
   * engine-adapter._resolveTablePath 的 buildTablePath(rootSlot, nestedSteps)
   * 分支保留——那是真巢狀支援的引擎側後路，本卡不動。
   */
  resolveRootSlot(requested) {
    this._nestedCaretBlocked = false;
    if (Number.isInteger(requested) && requested >= 0) {
      this.activeTableSlot = requested;
      return requested;
    }
    const located = typeof this.adapter.currentTableCell === 'function'
      ? this.adapter.currentTableCell()
      : null;
    if (located && Array.isArray(located.nestedSteps) && located.nestedSteps.length > 0) {
      this._nestedCaretBlocked = true;
      return null;
    }
    if (located && Number.isInteger(located.rootSlot) && located.rootSlot >= 0) {
      this.activeTableSlot = located.rootSlot;
      return located.rootSlot;
    }
    const count = this.adapter.tableCount();
    if (count === 0) return null;
    if (Number.isInteger(this.activeTableSlot) && this.activeTableSlot < count) return this.activeTableSlot;
    if (count === 1) {
      this.activeTableSlot = 0;
      return 0;
    }
    return null;
  }

  /** 引擎或外殼前置檢查拒絕時補一筆失敗日誌（讀引擎回傳，非外殼自報旗標） */
  _reportEngineRejection(cmdId, payload, res) {
    if (typeof this.core?.recordCommandFailure !== 'function') return;
    const dispatched = (this.core.commandLog || []).filter((e) => e.cmdId === cmdId);
    const req = dispatched.length ? dispatched[dispatched.length - 1].requirement : 'live';
    const message = res?.error || '操作失敗，未提供錯誤訊息';
    // rejectedByShell＝外殼前置檢查就擋下（引擎未被呼叫）；否則引擎真的回
    // ok=false。兩者都是失敗，但日誌要分得出來，否則會被誤讀成引擎故障。
    this.core.recordCommandFailure(cmdId, payload, message, req, !res?.rejectedByShell);
  }

  /** M4.3／M4.4：列／欄的插入與刪除 */
  async handleTableRowCol(payload = {}) {
    const cmdId = payload.cmdId || 'table:row-col';
    const slot = this._requireTableTarget(cmdId, payload, payload.rootSlot, '編輯表格行列');
    if (slot === null) return;
    let res;
    switch (payload.mutation) {
      case 'InsertTableRow':
        res = this.adapter.insertTableRow(payload.position, { rootSlot: slot, atRow: payload.index });
        break;
      case 'DeleteTableRow':
        res = this.adapter.deleteTableRow({ rootSlot: slot, row: payload.index });
        break;
      case 'InsertTableColumn':
        res = this.adapter.insertTableColumn(payload.position, { rootSlot: slot, atGridCol: payload.index, widthPt: payload.widthPt });
        break;
      case 'DeleteTableColumn':
        res = this.adapter.deleteTableColumn({ rootSlot: slot, gridCol: payload.index });
        break;
      default:
        this._reportEngineRejection(cmdId, payload, { error: `未知的行列操作變體 ${payload.mutation}`, rejectedByShell: true });
        this.showErrorModal('行列操作失敗', `未知的行列操作變體：${payload.mutation}`);
        return;
    }
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
      console.log(`[QWordUI] ${payload.mutation} 成功（table=${slot} index=${payload.index} position=${payload.position}）`);
    } else {
      this._reportEngineRejection(cmdId, payload, res);
      this.showErrorModal('表格行列操作失敗', String(res.error || '引擎拒絕了本次行列操作。'));
    }
  }

  /** M4.6（表格面）：底紋／對齊／寬度 */
  async handleTableProps(payload = {}) {
    const cmdId = payload.cmdId || 'table:props';
    const slot = this._requireTableTarget(cmdId, payload, payload.rootSlot, '變更表格屬性');
    if (slot === null) return;
    const res = this.adapter.setTableProps(payload.patch || {}, { rootSlot: slot });
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
      console.log(`[QWordUI] SetTableProps 成功（table=${slot}）套用欄=${JSON.stringify(res.applied)}`);
    } else {
      this._reportEngineRejection(cmdId, payload, res);
      this.showErrorModal('表格屬性變更失敗', String(res.error || '引擎拒絕了本次屬性變更。'));
    }
  }

  /** M4.6（儲存格面）：底紋／垂直對齊 */
  async handleCellProps(payload = {}) {
    const cmdId = payload.cmdId || 'cell:props';
    const slot = this._requireTableTarget(cmdId, payload, payload.rootSlot, '變更儲存格屬性');
    if (slot === null) return;
    if (!Number.isInteger(payload.row) || !Number.isInteger(payload.cell)) {
      this._reportEngineRejection(cmdId, payload, { error: '缺少 row／cell 座標', rejectedByShell: true });
      this.showErrorModal('儲存格屬性變更失敗', '需要 row 與 cell 兩個非負整數座標。');
      return;
    }
    const res = this.adapter.setCellProps(payload.patch || {}, { rootSlot: slot, row: payload.row, cell: payload.cell });
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
      console.log(`[QWordUI] SetCellProps 成功（table=${slot} cell=(${payload.row},${payload.cell})）套用欄=${JSON.stringify(res.applied)}`);
    } else {
      this._reportEngineRejection(cmdId, payload, res);
      this.showErrorModal('儲存格屬性變更失敗', String(res.error || '引擎拒絕了本次屬性變更。'));
    }
  }

  /** M5.1：把圖片位元組真的送進引擎（媒體寫入＋游標處 inline Drawing） */
  async handleInlineImageInsert(payload = {}) {
    const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : Uint8Array.from(payload.bytes || []);
    if (!this.adapter.engine) {
      this._reportEngineRejection('insert:picture', { mimeType: payload.mimeType, byteLength: bytes.length },
        { error: '尚未開啟文件', rejectedByShell: true });
      this.showErrorModal('尚未開啟文件', '目前尚未載入任何 DOCX 文件，無法插入圖片。');
      return;
    }
    const res = this.adapter.insertInlineImage(bytes, payload.mimeType, { altText: payload.altText ?? null });
    if (res.ok) {
      await this.refreshPages();
      this.renderCaret();
      this.renderSelection();
      this.syncEngineStats();
      console.log(`[QWordUI] M5.1 InsertInlineImage 成功：${bytes.length} bytes／${payload.mimeType}（置入 ${JSON.stringify(res.placed)}）`);
    } else {
      this._reportEngineRejection('insert:picture', { mimeType: payload.mimeType, byteLength: bytes.length }, res);
      this.showErrorModal('圖片插入失敗', String(res.error || '引擎拒絕了本次圖片插入。'));
    }
  }

  /**
   * insert:picture 的檔案選取走既有 #qword-file-input 路徑（契約第 4 條）。
   * 圖片選擇模式下，change 事件處理改讀 bytes 送引擎，不再當成開檔請求。
   */
  requestImageFilePick() {
    if (!this.fileInput) {
      this.showErrorModal('找不到檔案選擇器', '頁面上沒有 #qword-file-input，無法選取圖片檔。');
      return;
    }
    this.imagePickMode = true;
    // accept 清單與 engine-adapter SUPPORTED／renderer 白名單同口徑：SVG 不列
    // （插入會在 adapter 誠實拒絕，選檔器也不該引導用戶選它）。
    this.fileInput.accept = 'image/png,image/jpeg,image/gif,image/webp';
    this.fileInput.click();
  }

  /**
   * 圖片選取態的唯一復原出口（U4d L2）：清旗標＋還原開檔用 accept。
   * change（選了檔）、cancel（按取消）、file:open（開檔請求）三路徑共用，
   * 任一條都不得讓圖片過濾殘留污染開檔管線。
   */
  resetImagePickMode() {
    this.imagePickMode = false;
    if (this.fileInput) {
      // H1：與 word.html #qword-file-input accept 同源（並相容 u4d_selfcheck L2 靜態斷言）
      this.fileInput.accept = '.docx,.doc,.odt,.rtf,.txt,.md,.markdown,.html,.htm';
      if (docFormats && typeof docFormats.WORD_OPEN_ACCEPT === 'string') {
        this.fileInput.accept = docFormats.WORD_OPEN_ACCEPT;
      }
    }
  }

  /**
   * core 參數驗證拒絕事件的統一出口（U4d L8）：core 在行列／屬性／圖片命令
   * 參數非法時派發 `table:row-col-rejected`／`table:props-rejected`／
   * `image:inline-rejected`（帶 cmdId＋problems 明細），UI 必須讓用戶看見——
   * 舊版三顆事件零監聽，非法輸入畫面完全靜默（agy 覆核坐實）。
   * 彈窗帶 problems 逐條明細（不得只說「失敗」），並補一筆外殼拒絕日誌。
   */
  handleCoreRejected(title, payload = {}) {
    const problems = Array.isArray(payload.problems) && payload.problems.length
      ? payload.problems
      : ['外殼參數驗證未通過（core 未提供明細）'];
    const cmdId = payload.cmdId || 'unknown';
    const detail = problems.map((p) => `・${p}`).join('\n');
    // U4c 折入（PM 衝突解）：儲存格級命令補「先把游標點進目標格」指引，
    // 不得因改用共用房東而丟失 U4c 的「如實告知缺什麼」語意。
    const cellHint = /^cell:/.test(String(cmdId))
      ? '\n儲存格級命令需把游標放在目標格內（點一下該格再操作）。'
      : '';
    this._reportEngineRejection(cmdId, payload, { error: problems.join('；'), rejectedByShell: true });
    this.showErrorModal(title, `指令「${cmdId}」被參數驗證擋下：\n${detail}${cellHint}`);
  }

  /** 表格操作共用的「引擎就緒＋表格可定位」前置檢查 */
  _requireTableTarget(cmdId, payload, requested, actionLabel) {
    if (!this.adapter.engine) {
      this.showErrorModal('尚未開啟文件', `目前尚未載入任何 DOCX 文件，無法${actionLabel}。`);
      return null;
    }
    const slot = this.resolveRootSlot(requested);
    // U4e S1：巢狀表游標的誠實拒分支（resolveRootSlot 記旗標於此消費）——
    // 不得讓巢狀座標被降階成外層根表操作，也不得只丟一句通用「無法定位」。
    if (this._nestedCaretBlocked) {
      this._nestedCaretBlocked = false;
      const why = '游標目前在巢狀表格（表格裡的表格）內。巢狀表內的操作尚未支援，請直接點外層表格後再操作。';
      this.showErrorModal('巢狀表操作尚未支援', why);
      this._reportEngineRejection(cmdId, payload, { error: why, rejectedByShell: true });
      return null;
    }
    if (slot === null) {
      const count = this.adapter.tableCount();
      const why = count === 0
        ? '文件中沒有任何表格。'
        : `文件中有 ${count} 張表格，且游標目前不在任何表格內，外殼無法判定要操作哪一張（請把游標點進目標表格的儲存格，或明確指定 root_slot）。`;
      this.showErrorModal('無法定位目標表格', why);
      this._reportEngineRejection(cmdId, payload, { error: `root_slot 無法解析（表格數=${count}，游標不在表內）`, rejectedByShell: true });
      return null;
    }
    return slot;
  }

  async refreshPages() {
    const count = this.adapter.pageCount();
    if (!this.pageWrappers || this.pageWrappers.length !== count) {
      await this.renderDocument();
      return;
    }
    for (let i = 0; i < count; i++) {
      const wrapper = this.pageWrappers[i];
      const canvas = wrapper.querySelector('.qword-page-canvas');
      if (canvas) {
        await this.adapter.renderPage(i, canvas, 794);
      }
    }
  }

  saveCurrentDoc(overrideName = null, opts = {}) {
    if (!this.adapter.engine) {
      this.showErrorModal('尚未開啟文件', '目前尚未載入任何 DOCX 文件，無法進行存檔操作。');
      return false;
    }
    const shouldDownload = Boolean(overrideName || opts.download);
    try {
      const targetName = overrideName || this.adapter.fileName || 'document.docx';
      if (!shouldDownload && typeof this.adapter.exportDocxBytes === 'function') {
        const exp = this.adapter.exportDocxBytes();
        if (!exp || exp.ok === false || !exp.bytes) {
          const msg = String(exp?.error || '存檔時發生未知錯誤');
          this.showErrorModal('存檔失敗', msg);
          this.showFormatHint(`存檔失敗：${msg}`);
          return false;
        }
        this.adapter.isDirty = false;
        if (typeof recentStore?.recordOpen === 'function') {
          void recentStore.recordOpen(targetName, exp.bytes).then(() => {
            const now = new Date();
            const hh = String(now.getHours()).padStart(2, '0');
            const mm = String(now.getMinutes()).padStart(2, '0');
            const ss = String(now.getSeconds()).padStart(2, '0');
            this.showFormatHint(`已儲存至本機 IndexedDB（${hh}:${mm}:${ss}）｜如需下載請點「另存新檔」或 Ctrl+Shift+S`);
          }).catch((err) => {
            this.showFormatHint(`本機 IndexedDB 儲存失敗：${err?.message || err}`);
          });
        }
        this.syncEngineStats();
        return true;
      }

      const res = this.adapter.save(targetName);
      if (res && res.ok === false) {
        const msg = String(res.error || '存檔時發生未知錯誤');
        this.showErrorModal('存檔失敗', msg);
        this.showFormatHint(`存檔失敗：${msg}`);
        return false;
      }
      if (overrideName) {
        this.adapter.fileName = targetName;
      }
      if (res && res.length && typeof recentStore?.recordOpen === 'function') {
        void recentStore.recordOpen(targetName, res).catch(() => {});
      }
      this.syncEngineStats();
      return true;
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err || '存檔失敗');
      console.error('[QWordUI] 存檔失敗:', err);
      this.showErrorModal('存檔失敗', '無法儲存目前文件，請稍後再試。', msg);
      this.showFormatHint(`存檔失敗：${msg}`);
      return false;
    }
  }

  syncEngineStats() {
    if (!this.adapter.engine) return;
    const pageCount = this.adapter.pageCount();
    const wordCount = this.adapter.getWordCount();
    const isSettled = this.adapter.isSettled();
    const fileName = this.adapter.fileName;
    const curPage = (this.adapter.caret && this.adapter.caretRect(this.adapter.caret.para, this.adapter.caret.cp)?.page + 1) || 1;

    this.core.setDocStats({
      pageCount,
      currentPage: curPage,
      wordCount,
      isSettled,
      fileName
    });

    if (this.statusPageEl) {
      this.statusPageEl.textContent = `第 ${curPage} 頁，共 ${pageCount} 頁`;
    }
    if (this.statusWordEl) {
      this.statusWordEl.textContent = `${wordCount} 個字`;
    }
    const isDirty = Boolean(this.adapter.isDirty);
    const saveStatusEl = document.getElementById('status-save') || this.statusSettledEl;
    if (saveStatusEl) {
      // 誠實紅線（all-fixes HIGH-2 後半）：ODT 唯讀預覽下所有編輯出口都回
      // {ok:false}，此時顯示「已儲存至本機」是謊言——改顯唯讀態。
      saveStatusEl.textContent = this.adapter.isReadOnly
        ? '● 唯讀預覽（ODT）— 不可編輯與存檔'
        : (isDirty ? '● 未儲存變更' : '● 已儲存至本機');
    }
    const titleText = `${isDirty ? '● ' : ''}${fileName} - Quire 文書編輯器`;
    if (this.qatTitleEl) {
      this.qatTitleEl.textContent = titleText;
    }
    if (typeof document !== 'undefined') {
      document.title = titleText;
    }

    // 同步字型樣式按鈕 active 狀態與控制項數值
    const formatState = this.adapter.getCursorFormatState();
    const boldBtn = document.querySelector('[data-command="format:bold"]');
    if (boldBtn) boldBtn.classList.toggle('active', Boolean(formatState.bold));
    const italicBtn = document.querySelector('[data-command="format:italic"]');
    if (italicBtn) italicBtn.classList.toggle('active', Boolean(formatState.italic));
    const sizeSelect = document.querySelector('.qword-select-size');
    if (sizeSelect && formatState.size_pt) {
      const rounded = String(Math.round(formatState.size_pt));
      if (Array.from(sizeSelect.options).some(o => o.value === rounded)) {
        sizeSelect.value = rounded;
      }
    }
  }

  scrollToPage(pageIdx) {
    if (this.pageWrappers && this.pageWrappers[pageIdx]) {
      this.pageWrappers[pageIdx].scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  showErrorModal(title, message, detail = '') {
    const modal = document.getElementById('modal-error');
    const titleEl = document.getElementById('modal-error-title');
    const msgEl = document.getElementById('modal-error-message');
    const detailEl = document.getElementById('modal-error-detail');

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    if (detailEl) {
      detailEl.textContent = detail ? `錯誤細節代碼: ${detail}` : '';
      detailEl.style.display = detail ? 'block' : 'none';
    }
    if (modal) modal.classList.add('open');
  }

  showTooltip(target, label, req, shortcut) {
    if (!this.tooltipEl) return;
    this.tooltipEl.textContent = '';

    const strong = document.createElement('strong');
    strong.textContent = label || '';
    this.tooltipEl.appendChild(strong);

    if (shortcut) {
      this.tooltipEl.appendChild(document.createTextNode(' '));
      const scSpan = document.createElement('span');
      scSpan.className = 'qword-tooltip-shortcut';
      scSpan.textContent = `(${shortcut})`;
      this.tooltipEl.appendChild(scSpan);
    }

    if (req && req.startsWith('pending:')) {
      const cardId = req.replace('pending:', '');
      const depInfo = DEPENDENCY_MAP[req] || { name: cardId, desc: '開發中' };
      const reqSpan = document.createElement('span');
      reqSpan.className = 'qword-tooltip-req qword-tooltip-pending';
      if (req === 'pending:shell') {
        // 誠實措辭：引擎側 Mutation 欄位已真實存在，缺口是瀏覽器外殼接線，
        // 不可再對使用者宣稱「需要編輯 API（開發中）」。
        reqSpan.textContent = `⚠️ 編輯 API 已支援，外殼接線中（${depInfo.name}）`;
      } else if (req === 'pending:ext') {
        // 誠實措辭：引擎 Mutation 面無缺口，缺口是詞庫／翻譯服務等外部資源。
        reqSpan.textContent = `⚠️ 需外部資源（${depInfo.name}）`;
      } else if (cardId.startsWith('engine-')) {
        // 誠實措辭（U4b）：缺口在引擎欄位／解析／發射層，非外殼可修，也不宣稱
        // 「開發中」（無已排定切片）——具體缺口點名在鈕 title 與依賴卡片。
        reqSpan.textContent = `⚠️ 引擎缺口，待切片（${depInfo.name}）`;
      } else {
        reqSpan.textContent = `⚠️ 需要編輯 API（開發中: ${depInfo.name}）`;
      }
      this.tooltipEl.appendChild(reqSpan);
    } else if (req === 'live') {
      const liveSpan = document.createElement('span');
      liveSpan.className = 'qword-tooltip-live';
      liveSpan.textContent = '● 此鈕即時生效（本檔內真實執行）';
      this.tooltipEl.appendChild(liveSpan);
    }

    this.tooltipEl.classList.add('visible');

    const rect = target.getBoundingClientRect();
    let top = rect.bottom + 6;
    let left = rect.left + (rect.width / 2) - (this.tooltipEl.offsetWidth / 2);

    if (left < 4) left = 4;
    if (left + this.tooltipEl.offsetWidth > window.innerWidth - 4) {
      left = window.innerWidth - this.tooltipEl.offsetWidth - 4;
    }
    if (top + this.tooltipEl.offsetHeight > window.innerHeight - 4) {
      top = rect.top - this.tooltipEl.offsetHeight - 6;
    }

    this.tooltipEl.style.top = `${top}px`;
    this.tooltipEl.style.left = `${left}px`;
  }

  hideTooltip() {
    this.tooltipEl.classList.remove('visible');
  }

  syncStateToUI(type, data) {
    const state = this.core.getState();

    // 同步 Active Tab
    this.tabButtons.forEach(btn => {
      const tabTarget = btn.getAttribute('data-tab-target');
      const isActive = tabTarget === state.activeTabId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    this.tabPanels.forEach(panel => {
      const panelId = panel.id;
      const isActive = panelId === state.activeTabId;
      panel.classList.toggle('active', isActive);
      panel.setAttribute('aria-hidden', isActive ? 'false' : 'true');
      // t_00bdaf2b：切到「設計」頁籤＝模板圖庫的第一個真實使用時機點，這時才載入
      // template-registry＋<quire-template-gallery>。開機零承載、用到才付錢；
      // 載入失敗由 _ensureDesignTools 走 showFormatHint 誠實回報（不靜默留白）。
      if (isActive && panelId === 'tab-design' && typeof this._ensureDesignTools === 'function') {
        void this._ensureDesignTools();
      }
    });

    // 同步縮放
    if (this.pageContainer) {
      this.pageContainer.style.transform = `scale(${state.zoom / 100})`;
    }
    if (this.zoomSlider) {
      this.zoomSlider.value = state.zoom;
    }
    if (this.zoomPercentEl) {
      this.zoomPercentEl.textContent = `${state.zoom}%`;
    }

    // 同步檢視模式
    if (this.appEl) {
      this.appEl.setAttribute('data-view-mode', state.viewMode);
    }
    document.querySelectorAll('[data-view-mode-btn]').forEach(btn => {
      const mode = btn.getAttribute('data-view-mode-btn');
      btn.classList.toggle('active', mode === state.viewMode);
    });

    // 同步標尺可見性
    if (this.rulerContainer) {
      this.rulerContainer.style.display = state.rulerVisible ? 'flex' : 'none';
      if (state.rulerVisible && typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => this.syncRulerGeometry());
      }
    }
    const vruler = document.querySelector('.qword-vruler');
    if (vruler) {
      vruler.style.display = state.rulerVisible ? 'flex' : 'none';
    }
    const cbRuler = document.getElementById('checkbox-ruler');
    if (cbRuler) cbRuler.checked = Boolean(state.rulerVisible);
    const cbGrid = document.getElementById('checkbox-gridlines');
    if (cbGrid) cbGrid.checked = Boolean(state.gridlinesVisible);
    const cbNav = document.getElementById('checkbox-navpane');
    if (cbNav) cbNav.checked = Boolean(state.navPaneVisible);
  }

  /**
   * Word Office 增強功能的延後掛載：qword-image-tools／qword-page-setup
   * 合計 ~46KB，開機同步載入會頂破 v12_boot_rss_probe M4 的位元組封頂。
   * 策略：先等引擎渲染就緒（ruler ticks 出現＝wasm 圖完成），再以
   * requestIdleCallback（無則 setTimeout 退化）dynamic import 掛載。
   * 掛載完成前用戶碰圖片／版面設定＝功能尚未就緒，由提示降級而非炸錯。
   */
  _initWordOfficeExtras() {
    const load = async () => {
      try {
        const [imgMod, psMod] = await Promise.all([
          import('./qword-image-tools.js'),
          import('./qword-page-setup.js'),
        ]);
        imgMod.initWordImageTools?.(this);
        psMod.initWordPageSetup?.(this);
        this._wordOfficeExtrasReady = true;
      } catch (e) {
        // 載入失敗不靜默吞掉：留痕供探針／除錯，且不打斷主 UI
        console.warn('Word Office 增強功能延後載入失敗：', e?.message || e);
      }
    };
    const whenIdle = () => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => { void load(); }, { timeout: 3000 });
      else setTimeout(() => { void load(); }, 1200);
    };
    // 等尺標刻度出現（＝引擎首繪完成）再閒置載入；逾時 8s 無條件載入（引擎慢
    // 或空白頁無 ruler 情境也不能讓功能永遠不掛）。
    let waited = 0;
    const tick = () => {
      const ready = document.querySelectorAll('.qword-ruler-tick.major').length > 0;
      if (ready || waited >= 8000) { whenIdle(); return; }
      waited += 200;
      setTimeout(tick, 200);
    };
    tick();
  }

  /**
   * 水平尺標白區（內容區）刻度。
   *
   * M3 修復（PM 親驗實錄）：原本把 `Math.round(contentWidthPt / 28.3465)` 個公分
   * **平均分配 100% 寬度**——內容寬 15.49cm 被四捨五入成 15cm 後撐滿整條白區，
   * 等於把每格刻度拉長 +3.3%（尾端偏 19px）。而左右灰區用的是精確
   * `28.3465 * pxPerPt` → 同條水平尺標上並存**兩把不同尺距的公分尺**，
   * 灰區刻度與白區刻度對不起來，使用者照尺標設的縮排會與實際版面差一截。
   *
   * 修法＝白區也改用同一把尺：以 px 直接定位（k × 28.3465pt × pxPerPt），
   * 刻度數取 floor(內容寬 / 1cm)（不四捨五入、不外插到內容之外）。
   * 未帶 pxPerPt 的舊呼叫端（初始渲染，尚無紙張幾何）退回原本的比例排版，
   * 之後 syncRulerGeometry 會以精確模式重繪覆蓋。
   */
  _initMobileOfficeChrome() {
    if (!this.appEl || document.getElementById('qword-mobile-bar')) return;
    // v10 探針 BUGGY 對照閘：V10_BUGGY=1 時整段拇指列／抽屜掛載短路，
    // 證明 v10_mobile_office_probe 的燈由本掛載驅動（比照 v8/s9 探針紀律）。
    if (typeof process !== 'undefined' && process.env && process.env.V10_BUGGY === '1') return;

    const chevronSvg = (up) => {
      if (typeof quireComponents.createQuireIconSvg === 'function') {
        const icon = quireComponents.createQuireIconSvg(up ? 'quire-ico-chevron-up' : 'quire-ico-chevron-down', { width: 12, height: 12 });
        if (icon) return icon;
      }
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '12');
      svg.setAttribute('height', '12');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', up ? 'M5.5 15 12 8.5 18.5 15' : 'M5.5 9 12 15.5 18.5 9');
      path.setAttribute('stroke', 'currentColor');
      path.setAttribute('stroke-width', '2.2');
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
      return svg;
    };
    const buildSharedIcon = (iconId, size, color = null) => {
      if (typeof quireComponents.createQuireIconSvg === 'function') {
        const icon = quireComponents.createQuireIconSvg(iconId, { width: size, height: size, color });
        if (icon) return icon;
      }
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('aria-hidden', 'true');
      if (color) svg.style.color = color;
      if (iconId === 'quire-ico-search') {
        const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        c.setAttribute('cx', '10.5');
        c.setAttribute('cy', '10.5');
        c.setAttribute('r', '6');
        c.setAttribute('stroke', 'currentColor');
        c.setAttribute('stroke-width', '1.9');
        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p.setAttribute('d', 'M15.2 15.2 20 20');
        p.setAttribute('stroke', 'currentColor');
        p.setAttribute('stroke-width', '2');
        p.setAttribute('stroke-linecap', 'round');
        svg.append(c, p);
      } else {
        const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p1.setAttribute('d', 'M3.5 18.5 8 6h1.6l4.5 12.5M5.2 14.2h7.2');
        p1.setAttribute('stroke', 'currentColor');
        p1.setAttribute('stroke-width', '1.8');
        p1.setAttribute('stroke-linecap', 'round');
        p1.setAttribute('stroke-linejoin', 'round');
        const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        p2.setAttribute('d', 'M14.8 17.5 19.8 12.5l1.7 1.7-5 5-2.3.6.6-2.3Z');
        p2.setAttribute('stroke', 'currentColor');
        p2.setAttribute('stroke-width', '1.6');
        p2.setAttribute('stroke-linejoin', 'round');
        svg.append(p1, p2);
      }
      return svg;
    };
    const updateDrawerBtn = (open) => {
      bottomDrawerBtn.textContent = '';
      bottomDrawerBtn.appendChild(chevronSvg(!open));
      const txt = document.createElement('span');
      txt.textContent = open ? '收合' : '功能區';
      bottomDrawerBtn.appendChild(txt);
      bottomDrawerBtn.setAttribute('aria-label', open ? '收合完整功能區' : '展開完整功能區');
    };

    const toggleDrawer = (force) => {
      const next = typeof force === 'boolean' ? force : !this.appEl.classList.contains('is-mobile-drawer-open');
      this.appEl.classList.toggle('is-mobile-drawer-open', next);
      topDrawerBtn.classList.toggle('is-active', next);
      bottomDrawerBtn.classList.toggle('is-active', next);
      updateDrawerBtn(next);
    };

    // 頂部精簡按鈕：搜尋 + 格式抽屜（共用 <symbol> SVG，禁 innerHTML 與符號字元）
    const qatRight = this.appEl.querySelector('.qword-qat-right');
    const topFindBtn = document.createElement('button');
    topFindBtn.type = 'button';
    topFindBtn.className = 'qword-mobile-top-btn';
    topFindBtn.setAttribute('aria-label', '尋找文字');
    topFindBtn.title = '尋找與取代';
    topFindBtn.appendChild(buildSharedIcon('quire-ico-search', 16, '#185ABD'));
    topFindBtn.addEventListener('click', () => this.openFindReplaceBar(false));

    const topDrawerBtn = document.createElement('button');
    topDrawerBtn.type = 'button';
    topDrawerBtn.id = 'qword-mobile-drawer-top';
    topDrawerBtn.className = 'qword-mobile-top-btn';
    topDrawerBtn.setAttribute('aria-label', '展開或收合格式功能區');
    topDrawerBtn.title = '展開格式功能區';
    topDrawerBtn.appendChild(buildSharedIcon('quire-ico-format-edit', 17));
    topDrawerBtn.addEventListener('click', () => toggleDrawer());

    if (qatRight) {
      qatRight.prepend(topFindBtn, topDrawerBtn);
    }

    // 底部拇指快捷格式列（Word Mobile 模式）
    const bar = document.createElement('div');
    bar.id = 'qword-mobile-bar';
    bar.className = 'qword-mobile-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '行動版快速格式列');

    let alignCycleIdx = 0;
    const alignCycle = [
      { cmd: 'paragraph:align-center', val: 'center' },
      { cmd: 'paragraph:align-right', val: 'right' },
      { cmd: 'paragraph:align-left', val: 'left' },
    ];

    const quickItems = [
      { label: 'B', style: 'font-weight:800;', aria: '粗體', run: () => this.dispatchCommand('format:bold', {}, 'live') },
      { label: 'I', style: 'font-style:italic;', aria: '斜體', run: () => this.dispatchCommand('format:italic', {}, 'live') },
      { label: 'U', style: 'text-decoration:underline;', aria: '底線', run: () => this.dispatchCommand('format:underline', {}, 'live') },
      { label: '螢光', style: 'background:#fff9c4;color:#8a6d00;', aria: '醒目提示', run: () => this.dispatchCommand('format:highlight', { color: '#FFFF00' }, 'live') },
      { label: 'A', style: 'color:#d13438;border-bottom:2.5px solid #d13438;border-radius:4px 4px 0 0;height:26px;', aria: '套用紅色字體', run: () => this.dispatchCommand('format:font-color', { color: '#D13438' }, 'live') },
      { label: '對齊', aria: '切換段落對齊', run: () => {
        const step = alignCycle[alignCycleIdx % alignCycle.length];
        alignCycleIdx++;
        this.dispatchCommand(step.cmd, { alignment: step.val }, 'live');
      }},
      { label: '表格', aria: '插入 3×3 表格', run: () => this.handleInsertTable({ rows: 3, cols: 3 }) },
    ];

    for (const q of quickItems) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'qword-mbar-btn';
      b.textContent = q.label;
      b.setAttribute('aria-label', q.aria);
      if (q.style) b.style.cssText = q.style;
      b.addEventListener('click', () => q.run());
      bar.appendChild(b);
    }

    const spacer = document.createElement('div');
    spacer.className = 'qword-mbar-spacer';
    bar.appendChild(spacer);

    const bottomDrawerBtn = document.createElement('button');
    bottomDrawerBtn.type = 'button';
    bottomDrawerBtn.id = 'qword-mobile-drawer-btn';
    bottomDrawerBtn.className = 'qword-mbar-btn qword-mbar-drawer';
    bottomDrawerBtn.setAttribute('aria-label', '展開或收合完整功能區');
    bottomDrawerBtn.addEventListener('click', () => toggleDrawer());
    updateDrawerBtn(false);
    bar.appendChild(bottomDrawerBtn);

    const statusBar = this.appEl.querySelector('.qword-statusbar');
    if (statusBar) {
      this.appEl.insertBefore(bar, statusBar);
    } else {
      this.appEl.appendChild(bar);
    }
  }

  renderRulerTicks(totalCm = 16, pxPerPt = null, contentWidthPt = null) {
    const ticksContainer = document.querySelector('.qword-ruler-ticks');
    if (!ticksContainer) return;

    ticksContainer.textContent = '';
    const exact = Number.isFinite(pxPerPt) && pxPerPt > 0 && Number.isFinite(contentWidthPt) && contentWidthPt > 0;

    if (!exact) {
      const cmCount = Math.max(6, Math.round(totalCm || 16));
      this._renderedRulerCm = cmCount;
      for (let cm = 0; cm <= cmCount; cm++) {
        const pct = (cm / cmCount) * 100;
        this._appendRulerTick(ticksContainer, `${pct}%`, `${pct + (100 / cmCount / 2)}%`, String(cm), cm < cmCount);
      }
      return;
    }

    const cmPt = 28.3465;
    const cmPx = cmPt * pxPerPt;
    const cmCount = Math.max(1, Math.floor(contentWidthPt / cmPt));
    this._renderedRulerCm = cmCount;
    this._rulerCmPx = cmPx;
    for (let cm = 0; cm <= cmCount; cm++) {
      const x = cm * cmPx;
      // 末刻不超出內容區（內容寬不是整數公分時，最後一格就是窄的——誠實呈現）
      this._appendRulerTick(ticksContainer, `${Math.round(x)}px`,
        cm < cmCount ? `${Math.round(x + cmPx / 2)}px` : null, String(cm), cm < cmCount);
    }
  }

  _appendRulerTick(container, majorLeft, minorLeft, label, withMinor) {
    const majorTick = document.createElement('div');
    majorTick.className = 'qword-ruler-tick major';
    majorTick.style.left = majorLeft;
    container.appendChild(majorTick);

    const num = document.createElement('div');
    num.className = 'qword-ruler-tick-num';
    num.style.left = majorLeft;
    num.textContent = label;
    container.appendChild(num);

    if (withMinor && minorLeft) {
      const minorTick = document.createElement('div');
      minorTick.className = 'qword-ruler-tick minor';
      minorTick.style.left = minorLeft;
      container.appendChild(minorTick);
    }
  }

  _ensureHorizontalMarginUI() {
    if (!this.rulerTrack || !this.rulerBody) return;
    if (!this._leftMarginGrayEl) {
      this._leftMarginGrayEl = document.createElement('div');
      this._leftMarginGrayEl.className = 'qword-ruler-margin-gray left';
      this.rulerTrack.insertBefore(this._leftMarginGrayEl, this.rulerBody);
    }
    if (!this._rightMarginGrayEl) {
      this._rightMarginGrayEl = document.createElement('div');
      this._rightMarginGrayEl.className = 'qword-ruler-margin-gray right';
      this.rulerTrack.insertBefore(this._rightMarginGrayEl, this.rulerBody);
    }
    if (!this._leftMarginHandleEl) {
      this._leftMarginHandleEl = document.createElement('div');
      this._leftMarginHandleEl.className = 'qword-ruler-margin-handle left';
      this._leftMarginHandleEl.title = '左邊界（拖曳調整頁邊界）';
      this._leftMarginHandleEl.setAttribute('aria-label', '左邊界調整桿');
      this.rulerBody.appendChild(this._leftMarginHandleEl);
      this._bindHorizontalMarginDrag(this._leftMarginHandleEl, 'left');
    }
    if (!this._rightMarginHandleEl) {
      this._rightMarginHandleEl = document.createElement('div');
      this._rightMarginHandleEl.className = 'qword-ruler-margin-handle right';
      this._rightMarginHandleEl.title = '右邊界（拖曳調整頁邊界）';
      this._rightMarginHandleEl.setAttribute('aria-label', '右邊界調整桿');
      this.rulerBody.appendChild(this._rightMarginHandleEl);
      this._bindHorizontalMarginDrag(this._rightMarginHandleEl, 'right');
    }
  }

  _renderHorizontalMarginTicks(el, marginPx, pxPerPt, isLeft, baseCm) {
    if (!el) return;
    el.textContent = '';
    const cmPx = 28.3465 * pxPerPt;
    if (cmPx <= 4 || marginPx <= 4) return;
    const maxCm = Math.floor(marginPx / cmPx);
    for (let cm = 1; cm <= maxCm; cm++) {
      const offsetPx = cm * cmPx;
      const tick = document.createElement('div');
      tick.className = 'qword-ruler-margin-tick major';
      tick.style.left = isLeft ? `${Math.round(marginPx - offsetPx)}px` : `${Math.round(offsetPx)}px`;
      el.appendChild(tick);

      const num = document.createElement('div');
      num.className = 'qword-ruler-margin-num';
      num.style.left = tick.style.left;
      num.textContent = isLeft ? String(cm) : String(baseCm + cm);
      el.appendChild(num);

      const halfOffset = (cm - 0.5) * cmPx;
      if (halfOffset < marginPx - 2) {
        const minor = document.createElement('div');
        minor.className = 'qword-ruler-margin-tick minor';
        minor.style.left = isLeft ? `${Math.round(marginPx - halfOffset)}px` : `${Math.round(halfOffset)}px`;
        el.appendChild(minor);
      }
    }
  }

  _positionGuidelineX(viewportX) {
    if (!this.guidelineEl) return;
    const parentEl = this.guidelineEl.offsetParent || this.pageContainer;
    if (!parentEl) return;
    const parentRect = parentEl.getBoundingClientRect();
    const scaleX = parentEl.offsetWidth > 0 ? (parentRect.width / parentEl.offsetWidth) : 1;
    const localX = (viewportX - parentRect.left) / (scaleX || 1);
    this.guidelineEl.style.left = `${Math.round(localX)}px`;
  }

  _positionHorizontalMarginGuidelineY(viewportY) {
    if (!this._hMarginGuidelineEl) {
      this._hMarginGuidelineEl = document.createElement('div');
      this._hMarginGuidelineEl.className = 'qword-hmargin-guideline';
      if (this.pageContainer) this.pageContainer.appendChild(this._hMarginGuidelineEl);
    }
    const parentEl = this._hMarginGuidelineEl.offsetParent || this.pageContainer;
    if (!parentEl) return;
    const parentRect = parentEl.getBoundingClientRect();
    const scaleY = parentEl.offsetHeight > 0 ? (parentRect.height / parentEl.offsetHeight) : 1;
    const localY = (viewportY - parentRect.top) / (scaleY || 1);
    this._hMarginGuidelineEl.style.top = `${Math.round(localY)}px`;
    this._hMarginGuidelineEl.style.display = 'block';
  }

  _bindHorizontalMarginDrag(handleEl, side) {
    handleEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { handleEl.setPointerCapture(e.pointerId); } catch {}
      // H4：拖曳要照「使用者正在看的那一頁」換算，而非永遠第 1 頁。
      const pageEl = this._rulerAnchorPageEl();
      if (!pageEl) return;
      const pageRect = pageEl.getBoundingClientRect();
      const trackRect = this.rulerTrack.getBoundingClientRect();
      const widthPt = this._rulerPageWidthPt || 595.3;
      const pxPerPt = pageRect.width / widthPt;
      const minMarginPt = 18;
      const maxMarginPt = Math.max(36, widthPt - (side === 'left' ? (this._rulerMarginRightPt || 72) : (this._rulerMarginLeftPt || 72)) - 144);
      let activeMarginPt = side === 'left' ? (this._rulerMarginLeftPt || 72) : (this._rulerMarginRightPt || 72);

      if (this.guidelineEl) {
        this.guidelineEl.style.display = 'block';
        this._positionGuidelineX(e.clientX);
      }

      const onMove = (mv) => {
        const pt = side === 'left'
          ? (mv.clientX - pageRect.left) / pxPerPt
          : (pageRect.right - mv.clientX) / pxPerPt;
        activeMarginPt = Math.max(minMarginPt, Math.min(maxMarginPt, Math.round(pt)));
        const ml = side === 'left' ? activeMarginPt : (this._rulerMarginLeftPt || 72);
        const mr = side === 'right' ? activeMarginPt : (this._rulerMarginRightPt || 72);
        const leftPx = ml * pxPerPt;
        const rightPx = mr * pxPerPt;
        const bodyLeft = (pageRect.left - trackRect.left) + leftPx;
        const bodyWidth = Math.max(80, pageRect.width - leftPx - rightPx);
        this.rulerBody.style.left = `${Math.round(bodyLeft)}px`;
        this.rulerBody.style.width = `${Math.round(bodyWidth)}px`;
        if (this._leftMarginGrayEl) {
          this._leftMarginGrayEl.style.left = `${Math.round(pageRect.left - trackRect.left)}px`;
          this._leftMarginGrayEl.style.width = `${Math.round(leftPx)}px`;
        }
        if (this._rightMarginGrayEl) {
          this._rightMarginGrayEl.style.left = `${Math.round(bodyLeft + bodyWidth)}px`;
          this._rightMarginGrayEl.style.width = `${Math.round(rightPx)}px`;
        }
        const guideX = side === 'left' ? (pageRect.left + leftPx) : (pageRect.right - rightPx);
        this._positionGuidelineX(guideX);
      };

      const cleanup = () => {
        handleEl.removeEventListener('pointermove', onMove);
        handleEl.removeEventListener('pointerup', onEnd);
        handleEl.removeEventListener('pointercancel', onEnd);
        handleEl.removeEventListener('lostpointercapture', onEnd);
        if (this.guidelineEl) this.guidelineEl.style.display = 'none';
      };

      const initialMarginPt = activeMarginPt;
      // setPointerCapture 下，pointerup 之後瀏覽器還會補派 lostpointercapture，
      // 兩者都落到 onEnd → 用單一收尾閘保證只收尾一次（否則重入會重複寫回／重複提示）。
      let settled = false;
      const onEnd = async (ev) => {
        if (settled) return;
        settled = true;
        // M1 修復：lostpointercapture（中途失焦）數值不可信 → 中止並回彈，不寫回。
        if (ev && ev.type === 'lostpointercapture') {
          cleanup();
          this.syncRulerGeometry();
          return;
        }
        cleanup();
        // H6 修復（2）：純點擊（未拖動）不寫回引擎，避免乾淨文件被標髒＋空 Undo 項。
        if (activeMarginPt === initialMarginPt) { this.syncRulerGeometry(); return; }
        // H6 修復（1）：唯讀／失敗要提示並回彈，尺標不得停在拖出的假位置。
        if (!this.adapter || !this.adapter.engine) { this.syncRulerGeometry(); return; }
        if (this.adapter.isReadOnly) {
          this.showFormatHint('此文件格式唯讀，無法調整頁邊界');
          this.syncRulerGeometry();
          return;
        }
        const patch = side === 'left' ? { margin_left_pt: activeMarginPt } : { margin_right_pt: activeMarginPt };
        const res = this.adapter.setSectionProperties(patch);
        if (!res || !res.ok) {
          this.showFormatHint(`頁邊界調整失敗${res && res.error ? `：${res.error}` : ''}`);
          this.syncRulerGeometry();
          return;
        }
        await this._afterDocMutation(`${side === 'left' ? '左' : '右'}邊界已調整為 ${(activeMarginPt / 28.3465).toFixed(1)} cm`);
      };

      handleEl.addEventListener('pointermove', onMove);
      handleEl.addEventListener('pointerup', onEnd);
      handleEl.addEventListener('pointercancel', onEnd);
      handleEl.addEventListener('lostpointercapture', onEnd);
    });
  }

  _syncVerticalRuler(pageRect, pxPerPt, pageHeightPt, marginTopPt, marginBottomPt) {
    const vruler = document.querySelector('.qword-vruler');
    const vrulerBody = document.querySelector('.qword-vruler-body');
    if (!vruler || !vrulerBody) return;
    const vrRect = vruler.getBoundingClientRect();
    if (vrRect.height <= 0) return;

    let vPage = vrulerBody.querySelector('.qword-vruler-page');
    if (!vPage) {
      vrulerBody.textContent = '';
      vPage = document.createElement('div');
      vPage.className = 'qword-vruler-page';
      const topGray = document.createElement('div');
      topGray.className = 'qword-vruler-margin top';
      const botGray = document.createElement('div');
      botGray.className = 'qword-vruler-margin bottom';
      const ticks = document.createElement('div');
      ticks.className = 'qword-vruler-ticks';
      const topHandle = document.createElement('div');
      topHandle.className = 'qword-vruler-handle top';
      topHandle.title = '上邊界（拖曳調整）';
      const botHandle = document.createElement('div');
      botHandle.className = 'qword-vruler-handle bottom';
      botHandle.title = '下邊界（拖曳調整）';
      vPage.append(topGray, botGray, ticks, topHandle, botHandle);
      vrulerBody.appendChild(vPage);
      this._bindVerticalMarginDrag(topHandle, 'top');
      this._bindVerticalMarginDrag(botHandle, 'bottom');
    }

    const pageTop = pageRect.top - vrRect.top;
    const pageH = pageRect.height;
    const topPx = marginTopPt * pxPerPt;
    const botPx = marginBottomPt * pxPerPt;

    vPage.style.top = `${Math.round(pageTop)}px`;
    vPage.style.height = `${Math.round(pageH)}px`;

    const topGray = vPage.querySelector('.qword-vruler-margin.top');
    const botGray = vPage.querySelector('.qword-vruler-margin.bottom');
    const topHandle = vPage.querySelector('.qword-vruler-handle.top');
    const botHandle = vPage.querySelector('.qword-vruler-handle.bottom');
    const ticks = vPage.querySelector('.qword-vruler-ticks');

    if (topGray) topGray.style.height = `${Math.round(topPx)}px`;
    if (botGray) botGray.style.height = `${Math.round(botPx)}px`;
    if (topHandle) topHandle.style.top = `${Math.round(topPx - 3)}px`;
    if (botHandle) botHandle.style.top = `${Math.round(pageH - botPx - 3)}px`;

    // M2 修復：垂直刻度同樣只在（邊界、pxPerPt、頁高）改變時才需要重建；
    // 捲動只改變 vPage.style.top（上方已寫），刻度本身一個都不用重排。
    const vTicksKey = `${Math.round(marginTopPt)}|${Math.round(marginBottomPt)}|${pxPerPt.toFixed(4)}|${Math.round(pageH)}`;
    const vTicksDirty = !!ticks && vPage.dataset.vTicksKey !== vTicksKey;
    if (vTicksDirty) {
      vPage.dataset.vTicksKey = vTicksKey;
      ticks.textContent = '';
      const cmPx = 28.3465 * pxPerPt;
      const contentH = Math.max(0, pageH - topPx - botPx);
      const maxCm = Math.floor(contentH / cmPx);
      for (let cm = 0; cm <= maxCm; cm++) {
        const y = topPx + cm * cmPx;
        const maj = document.createElement('div');
        maj.className = 'qword-vruler-tick major';
        maj.style.top = `${Math.round(y)}px`;
        ticks.appendChild(maj);

        const num = document.createElement('div');
        num.className = 'qword-vruler-num';
        num.style.top = `${Math.round(y)}px`;
        num.textContent = String(cm);
        ticks.appendChild(num);

        if (cm < maxCm) {
          const min = document.createElement('div');
          min.className = 'qword-vruler-tick minor';
          min.style.top = `${Math.round(y + cmPx * 0.5)}px`;
          ticks.appendChild(min);
        }
      }
      const topCm = Math.floor(topPx / cmPx);
      for (let cm = 1; cm <= topCm; cm++) {
        const y = topPx - cm * cmPx;
        const maj = document.createElement('div');
        maj.className = 'qword-vruler-tick major';
        maj.style.top = `${Math.round(y)}px`;
        ticks.appendChild(maj);
      }
    }
  }

  _bindVerticalMarginDrag(handleEl, side) {
    handleEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { handleEl.setPointerCapture(e.pointerId); } catch {}
      // H4：拖曳要照「使用者正在看的那一頁」換算，而非永遠第 1 頁。
      const pageEl = this._rulerAnchorPageEl();
      if (!pageEl) return;
      const pageRect = pageEl.getBoundingClientRect();
      const widthPt = this._rulerPageWidthPt || 595.3;
      const heightPt = this._rulerPageHeightPt || 841.9;
      const pxPerPt = pageRect.width / widthPt;
      const minMarginPt = 18;
      // CRITICAL（PM 親驗實錄）：原本只留 144pt 下限、**沒扣對側邊界**。
      // A4（841.9pt）上先拖上邊界到 450pt、再拖下邊界到 450pt，兩者都 < 697.9pt
      // 過關，但總和 900pt > 紙高 → 內容區高度變負值，經 setSectionProperties
      // 寫進引擎與存檔 <w:pgMar>，尺標灰區重疊、版面可能異常斷頁。
      // 比照水平邊界（已有 widthPt - opposite - 144 的保護）扣掉對側。
      const oppPt = side === 'top'
        ? (this._rulerMarginBottomPt || 72)
        : (this._rulerMarginTopPt || 72);
      const maxMarginPt = Math.max(minMarginPt, heightPt - oppPt - 144);
      let activePt = side === 'top' ? (this._rulerMarginTopPt || 72) : (this._rulerMarginBottomPt || 72);
      this._positionHorizontalMarginGuidelineY(e.clientY);

      const onMove = (mv) => {
        const pt = side === 'top'
          ? (mv.clientY - pageRect.top) / pxPerPt
          : (pageRect.bottom - mv.clientY) / pxPerPt;
        activePt = Math.max(minMarginPt, Math.min(maxMarginPt, Math.round(pt)));
        const guideY = side === 'top' ? (pageRect.top + activePt * pxPerPt) : (pageRect.bottom - activePt * pxPerPt);
        this._positionHorizontalMarginGuidelineY(guideY);
      };

      const cleanup = () => {
        handleEl.removeEventListener('pointermove', onMove);
        handleEl.removeEventListener('pointerup', onEnd);
        handleEl.removeEventListener('pointercancel', onEnd);
        handleEl.removeEventListener('lostpointercapture', onEnd);
        if (this._hMarginGuidelineEl) this._hMarginGuidelineEl.style.display = 'none';
      };

      const initialPt = activePt;
      // setPointerCapture 下，pointerup 之後瀏覽器還會補派 lostpointercapture，
      // 兩者都落到 onEnd → 用單一收尾閘保證只收尾一次（否則重入會重複寫回／重複提示）。
      let settled = false;
      const onEnd = async (ev) => {
        if (settled) return;
        settled = true;
        // M1 修復：lostpointercapture（拖曳中途視窗失焦）也會走 onEnd。
        // 原本只在 pointerup/cancel 收尾 → 導引線卡死在畫面上；且中途中止時
        // 數值不可信，一律回彈到引擎真值、不寫回。
        if (ev && ev.type === 'lostpointercapture') {
          cleanup();
          this.syncRulerGeometry();
          return;
        }
        cleanup();
        // H6 修復（2）：只點一下邊界桿（沒拖動）不得寫回引擎——那會把乾淨文件標髒、
        // 壓一筆空變更進 Undo，使用者什麼都沒改卻看到「尚未儲存」。
        if (activePt === initialPt) { this.syncRulerGeometry(); return; }
        // H6 修復（1）：唯讀與寫入失敗都要誠實回彈＋提示。原本靜默吞掉，
        // 尺標停在使用者拖出的假位置，與引擎真值分岔（下次重繪才跳回去，像幽靈）。
        if (!this.adapter || !this.adapter.engine) { this.syncRulerGeometry(); return; }
        if (this.adapter.isReadOnly) {
          this.showFormatHint('此文件格式唯讀，無法調整頁邊界');
          this.syncRulerGeometry();
          return;
        }
        const patch = side === 'top' ? { margin_top_pt: activePt } : { margin_bottom_pt: activePt };
        const res = this.adapter.setSectionProperties(patch);
        if (!res || !res.ok) {
          this.showFormatHint(`頁邊界調整失敗${res && res.error ? `：${res.error}` : ''}`);
          this.syncRulerGeometry();
          return;
        }
        await this._afterDocMutation(`${side === 'top' ? '上' : '下'}邊界已調整為 ${(activePt / 28.3465).toFixed(1)} cm`);
      };

      handleEl.addEventListener('pointermove', onMove);
      handleEl.addEventListener('pointerup', onEnd);
      handleEl.addEventListener('pointercancel', onEnd);
      handleEl.addEventListener('lostpointercapture', onEnd);
    });
  }

  /**
   * H4 修復（2）：取「目前應該餵給尺標的那一頁」。
   * 原本 syncRulerGeometry／上下邊界拖曳都寫死 pageWrappers[0]，多頁文件捲到
   * 第 2 頁起垂直尺標整條空白（它還在照第 1 頁的頁首算 top，早已跑出視窗外），
   * 邊界拖曳也一律照第 1 頁的幾何換算 → 拖出來的邊界落在錯的頁面上。
   * 取頁順序：視口內可見度最高的頁 → 第 1 頁（防呆回退）。
   */
  _rulerAnchorPageEl() {
    const wrappers = this.pageWrappers && this.pageWrappers.length ? this.pageWrappers : null;
    if (!wrappers) return null;
    // 只依「視口內可見度最高」的頁定位。不寫游標頁捷徑：外殼沒有頁碼層級的
    // 游標追蹤（adapter.caret 是 { para, cp }，para 為全域段落序、不等同頁碼），
    // 僞造一個欄位只會留下永不生效的死分支。
    const candidates = wrappers.filter(Boolean);
    const scroller = this.viewportEl || document.querySelector('.qword-workspace') || document.documentElement;
    const top = (scroller.getBoundingClientRect ? scroller.getBoundingClientRect().top : 0);
    const bottom = top + (scroller.clientHeight || window.innerHeight || 0);
    let best = null, bestVisible = -1;
    for (const wrapper of candidates) {
      const page = wrapper.querySelector('.qword-real-page, .qword-page') || wrapper;
      const r = page.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const visible = Math.max(0, Math.min(bottom, r.bottom) - Math.max(top, r.top));
      if (visible > bestVisible) { bestVisible = visible; best = page; }
    }
    if (best) return best;
    const first = candidates[0];
    return first ? ((first.querySelector('.qword-real-page, .qword-page') || first)) : null;
  }

  /**
   * 動態對齊水平與垂直標尺至實際渲染紙張與四邊界
   */
  syncRulerGeometry() {
    if (!this.rulerTrack || !this.rulerBody) return;
    // 回退路徑也要有頁（單頁尚未分頁、或尺標先於分頁就緒時）。
    const pageEl = this._rulerAnchorPageEl()
      || (this.pageContainer && this.pageContainer.querySelector('.qword-real-page, .qword-page'));
    if (!pageEl) return;
    const trackRect = this.rulerTrack.getBoundingClientRect();
    const pageRect = pageEl.getBoundingClientRect();
    if (trackRect.width <= 0 || pageRect.width <= 0) return;

    let widthPt = 595.3;
    let heightPt = 841.9;
    let ml = 72, mr = 72, mt = 72, mb = 72;
    try {
      if (this.adapter && this.adapter.engine) {
        const paper = typeof this.adapter.getPaper === 'function' ? this.adapter.getPaper() : null;
        if (paper && Number.isFinite(paper.page_w_pt) && paper.page_w_pt > 0) {
          widthPt = paper.page_w_pt;
          heightPt = Number.isFinite(paper.page_h_pt) && paper.page_h_pt > 0 ? paper.page_h_pt : 841.9;
          ml = Number.isFinite(paper.margin_left_pt) ? paper.margin_left_pt : 72;
          mr = Number.isFinite(paper.margin_right_pt) ? paper.margin_right_pt : 72;
          mt = Number.isFinite(paper.margin_top_pt) ? paper.margin_top_pt : 72;
          mb = Number.isFinite(paper.margin_bottom_pt) ? paper.margin_bottom_pt : 72;
        } else {
          const dl = this.adapter.getPageDisplayList(0);
          if (dl && dl.width_pt > 0) widthPt = dl.width_pt;
        }
      }
    } catch {}

    this._rulerPageWidthPt = widthPt;
    this._rulerPageHeightPt = heightPt;
    this._rulerMarginLeftPt = ml;
    this._rulerMarginRightPt = mr;
    this._rulerMarginTopPt = mt;
    this._rulerMarginBottomPt = mb;
    this._rulerContentWidthPt = Math.max(144, widthPt - ml - mr);
    this._rulerTotalCm = Math.max(1, Math.floor(this._rulerContentWidthPt / 28.3465));

    const pxPerPt = pageRect.width / widthPt;
    // M3：白區刻度改用與灰區同一把尺（px 定位）。指紋含 pxPerPt，縮放即重繪。
    const wTicksKey = `${this._rulerTotalCm}|${pxPerPt.toFixed(4)}|${Math.round(this._rulerContentWidthPt)}`;
    if (this._wTicksKey !== wTicksKey) {
      this._wTicksKey = wTicksKey;
      this.renderRulerTicks(this._rulerTotalCm, pxPerPt, this._rulerContentWidthPt);
    }
    const leftMarginPx = ml * pxPerPt;
    const rightMarginPx = mr * pxPerPt;
    const bodyLeft = (pageRect.left - trackRect.left) + leftMarginPx;
    const bodyWidth = Math.max(80, pageRect.width - leftMarginPx - rightMarginPx);

    this.rulerBody.style.left = `${Math.round(bodyLeft)}px`;
    this.rulerBody.style.width = `${Math.round(bodyWidth)}px`;

    this._ensureHorizontalMarginUI();
    // M2 修復（PM 親驗實錄）：灰區刻度只取決於（邊界 pt、pxPerPt）——捲動時兩者
    // 都不變，原本卻每捲 1px 重建左右灰區各約 30 個 DOM 節點 → 長文件捲動掉幀。
    // 加幾何指紋：輸入未變就跳過重建（位置／寬度仍照常寫 style，那是極廉價的）。
    const hTicksKey = `${Math.round(ml)}|${Math.round(mr)}|${pxPerPt.toFixed(4)}|${this._rulerTotalCm}`;
    const hTicksDirty = this._hTicksKey !== hTicksKey;
    this._hTicksKey = hTicksKey;
    if (this._leftMarginGrayEl) {
      this._leftMarginGrayEl.style.left = `${Math.round(pageRect.left - trackRect.left)}px`;
      this._leftMarginGrayEl.style.width = `${Math.round(leftMarginPx)}px`;
      if (hTicksDirty) this._renderHorizontalMarginTicks(this._leftMarginGrayEl, leftMarginPx, pxPerPt, true, this._rulerTotalCm);
    }
    if (this._rightMarginGrayEl) {
      this._rightMarginGrayEl.style.left = `${Math.round(bodyLeft + bodyWidth)}px`;
      this._rightMarginGrayEl.style.width = `${Math.round(rightMarginPx)}px`;
      if (hTicksDirty) this._renderHorizontalMarginTicks(this._rightMarginGrayEl, rightMarginPx, pxPerPt, false, this._rulerTotalCm);
    }

    this._syncVerticalRuler(pageRect, pxPerPt, heightPt, mt, mb);
  }

  initRulerDrag() {
    const firstEl = document.querySelector('.qword-ruler-marker-first');
    const hangingEl = document.querySelector('.qword-ruler-marker-hanging');
    const leftEl = document.querySelector('.qword-ruler-marker-left');
    const rightEl = document.querySelector('.qword-ruler-marker-right');
    const markers = [firstEl, hangingEl, leftEl, rightEl].filter(Boolean);

    const getPct = (el, fallback) => {
      if (!el) return fallback;
      const v = parseFloat(el.style.left);
      return Number.isFinite(v) ? v : fallback;
    };

    markers.forEach(marker => {
      marker.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { marker.setPointerCapture(e.pointerId); } catch {}
        const markerType = marker.getAttribute('data-marker-type');
        const rect = this.rulerBody.getBoundingClientRect();
        const initFirstPct = getPct(firstEl, 0);
        const initLeftPct = getPct(leftEl, 0);
        const initRightPct = getPct(rightEl, 100);

        this.rulerDragState = {
          marker,
          markerType,
          trackRect: rect,
          initFirstPct,
          initLeftPct,
          initRightPct,
          firstDeltaPct: initFirstPct - initLeftPct,
        };

        if (this.guidelineEl) {
          this.guidelineEl.style.display = 'block';
          const startPct = markerType === 'firstLine' ? initFirstPct : (markerType === 'right' ? initRightPct : initLeftPct);
          this._positionGuidelineX(rect.left + (startPct / 100) * rect.width);
        }

        const onPointerMove = (moveEvt) => {
          if (!this.rulerDragState) return;
          const totalCm = this._rulerTotalCm || 16;
          const offset = moveEvt.clientX - rect.left;
          const ratio = Math.max(0, Math.min(1, offset / Math.max(1, rect.width)));
          const pct = ratio * 100;
          let activePct = pct;

          if (markerType === 'left') {
            const clampedLeft = Math.max(0, Math.min(getPct(rightEl, 100) - 5, pct));
            const nextFirst = Math.max(0, Math.min(100, clampedLeft + this.rulerDragState.firstDeltaPct));
            if (leftEl) leftEl.style.left = `${clampedLeft}%`;
            if (hangingEl) hangingEl.style.left = `${clampedLeft}%`;
            if (firstEl) firstEl.style.left = `${nextFirst}%`;
            this.core.setIndent('left', (clampedLeft / 100) * totalCm);
            this.core.setIndent('hanging', (clampedLeft / 100) * totalCm);
            this.core.setIndent('firstLine', (nextFirst / 100) * totalCm);
            activePct = clampedLeft;
          } else if (markerType === 'hanging') {
            const clampedHang = Math.max(0, Math.min(getPct(rightEl, 100) - 5, pct));
            if (hangingEl) hangingEl.style.left = `${clampedHang}%`;
            if (leftEl) leftEl.style.left = `${clampedHang}%`;
            this.core.setIndent('hanging', (clampedHang / 100) * totalCm);
            this.core.setIndent('left', (clampedHang / 100) * totalCm);
            activePct = clampedHang;
          } else if (markerType === 'firstLine') {
            const clampedFirst = Math.max(0, Math.min(getPct(rightEl, 100) - 2, pct));
            if (firstEl) firstEl.style.left = `${clampedFirst}%`;
            this.core.setIndent('firstLine', (clampedFirst / 100) * totalCm);
            activePct = clampedFirst;
          } else if (markerType === 'right') {
            const clampedRight = Math.max(getPct(leftEl, 0) + 5, Math.min(100, pct));
            if (rightEl) rightEl.style.left = `${clampedRight}%`;
            this.core.setIndent('right', (clampedRight / 100) * totalCm);
            activePct = clampedRight;
          }

          if (this.guidelineEl) {
            this._positionGuidelineX(rect.left + (activePct / 100) * rect.width);
          }
        };

        const cleanup = (endEvt) => {
          if (!this.rulerDragState) return;
          this.rulerDragState = null;
          if (endEvt && endEvt.pointerId !== undefined && marker.hasPointerCapture && marker.hasPointerCapture(endEvt.pointerId)) {
            try { marker.releasePointerCapture(endEvt.pointerId); } catch {}
          }
          marker.removeEventListener('pointermove', onPointerMove);
          marker.removeEventListener('pointerup', cleanup);
          marker.removeEventListener('pointercancel', cleanup);
          marker.removeEventListener('lostpointercapture', cleanup);
          if (this.guidelineEl) {
            this.guidelineEl.style.display = 'none';
          }
          const contentPt = this._rulerContentWidthPt || 451.3;
          const leftPt = (getPct(leftEl, 0) / 100) * contentPt;
          const firstPt = (getPct(firstEl, 0) / 100) * contentPt;
          const rightPct = getPct(rightEl, 100);
          const rightIndentPt = Math.max(0, ((100 - rightPct) / 100) * contentPt);

          const labelMap = { firstLine: '首行縮排', hanging: '懸掛縮排', left: '左縮排', right: '右縮排' };
          const nm = labelMap[markerType] || '縮排';
          const indentArg = markerType === 'right'
            ? { indentRightPt: rightIndentPt }
            : { indentLeftPt: leftPt, firstLineIndentPt: firstPt - leftPt };
          if (this.adapter && this.adapter.engine && !this.adapter.isReadOnly) {
            const res = this.adapter.setParagraphIndent(indentArg);
            if (res && res.ok) {
              this.renderDocument({ passive: true }).then(() => {
                this.syncEngineStats();
                this.syncRulerGeometry();
              }).catch(() => {});
              const shownCm = markerType === 'right'
                ? (rightIndentPt / 28.3465)
                : (markerType === 'firstLine' ? (firstPt / 28.3465) : (leftPt / 28.3465));
              if (typeof this.showFormatHint === 'function') {
                this.showFormatHint(`已套用${nm} ${shownCm.toFixed(1)} cm`);
              }
            } else if (typeof this.showFormatHint === 'function') {
              this.showFormatHint(`${nm}套用失敗：${(res && res.error) || '請確認引擎 WASM 版本支援縮排欄位'}`);
            }
          }
        };

        marker.addEventListener('pointermove', onPointerMove);
        marker.addEventListener('pointerup', cleanup);
        marker.addEventListener('pointercancel', cleanup);
        marker.addEventListener('lostpointercapture', cleanup);
      });
    });
  }

  _wordRangeAt(text, cp) {
    const chars = Array.from(String(text || ''));
    const len = chars.length;
    if (!len) return { start: 0, end: 0 };
    const idx = Math.max(0, Math.min(len - 1, cp));
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      try {
        const seg = new Intl.Segmenter('zh-Hant', { granularity: 'word' });
        let offset = 0;
        for (const s of seg.segment(chars.join(''))) {
          const segLen = Array.from(s.segment).length;
          if (idx >= offset && idx < offset + segLen) {
            return { start: offset, end: offset + segLen };
          }
          offset += segLen;
        }
      } catch {}
    }
    const isWordChar = (ch) => /[\w\u4e00-\u9fff\u3400-\u4dbf]/.test(ch);
    const targetKind = isWordChar(chars[idx]);
    let start = idx;
    let end = idx + 1;
    while (start > 0 && isWordChar(chars[start - 1]) === targetKind && !/\s/.test(chars[start - 1])) start--;
    while (end < len && isWordChar(chars[end]) === targetKind && !/\s/.test(chars[end])) end++;
    return { start, end };
  }

  _isPosInSelection(pos) {
    const sel = this.adapter?.selection;
    if (!sel || !sel.start || !sel.end || !pos) return false;
    let s = sel.start;
    let e = sel.end;
    if (s.para > e.para || (s.para === e.para && s.cp > e.cp)) { [s, e] = [e, s]; }
    const afterStart = pos.para > s.para || (pos.para === s.para && pos.cp >= s.cp);
    const beforeEnd = pos.para < e.para || (pos.para === e.para && pos.cp <= e.cp);
    return afterStart && beforeEnd;
  }

  _closeWordContextMenu() {
    const old = document.getElementById('qword-context-menu');
    if (old) old.remove();
    if (this._ctxCleanup) {
      this._ctxCleanup();
      this._ctxCleanup = null;
    }
  }

  _openWordContextMenu(clientX, clientY) {
    this._closeWordContextMenu();
    const hasSel = Boolean(this.adapter?.getSelectedText());
    const cellTarget = this._caretCellTarget();

    const wrap = document.createElement('div');
    wrap.id = 'qword-context-menu';
    wrap.className = 'qword-ctx-wrap';

    const mini = document.createElement('div');
    mini.className = 'qword-ctx-mini';
    const miniBtns = [
      { label: 'B', style: 'font-weight:700;', title: '粗體 (Ctrl+B)', run: () => this.dispatchCommand('format:bold', {}, 'live') },
      { label: 'I', style: 'font-style:italic;', title: '斜體 (Ctrl+I)', run: () => this.dispatchCommand('format:italic', {}, 'live') },
      { label: 'U', style: 'text-decoration:underline;', title: '底線 (Ctrl+U)', run: () => this.dispatchCommand('format:underline', {}, 'live') },
      { label: 'A+', title: '增大字型', run: () => this.dispatchCommand('font:grow', {}, 'live') },
      { label: 'A-', title: '縮小字型', run: () => this.dispatchCommand('font:shrink', {}, 'live') },
      { label: '螢光', title: '醒目提示', run: () => this.dispatchCommand('format:highlight', { color: '#FFFF00' }, 'live') },
      { label: '紅字', style: 'color:#c4314b;font-weight:600;', title: '套用紅色字體', run: () => this.dispatchCommand('format:font-color', { color: '#c4314b' }, 'live') },
    ];
    for (const mb of miniBtns) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = mb.label;
      b.title = mb.title;
      if (mb.style) b.style.cssText = mb.style;
      b.addEventListener('click', () => { this._closeWordContextMenu(); mb.run(); });
      mini.appendChild(b);
    }

    const menu = document.createElement('div');
    menu.className = 'qword-ctx-menu';
    menu.setAttribute('role', 'menu');

    const items = [
      { label: '剪下', shortcut: 'Ctrl+X', disabled: !hasSel, run: () => this.handleClipboardCopy(true) },
      { label: '複製', shortcut: 'Ctrl+C', disabled: !hasSel, run: () => this.handleClipboardCopy(false) },
      { label: '貼上', shortcut: 'Ctrl+V', run: () => this.handleClipboardPaste() },
      { sep: true },
      { label: '全選文件', shortcut: 'Ctrl+A', run: () => this.dispatchCommand('editing:select', { mode: 'all' }, 'live') },
      { label: '清除直接格式', disabled: !hasSel, run: () => this.dispatchCommand('font:clear-formatting', {}, 'live') },
      { sep: true },
      { label: '段落靠左', run: () => this.dispatchCommand('paragraph:align-left', { alignment: 'left' }, 'live') },
      { label: '段落置中', run: () => this.dispatchCommand('paragraph:align-center', { alignment: 'center' }, 'live') },
      { label: '段落靠右', run: () => this.dispatchCommand('paragraph:align-right', { alignment: 'right' }, 'live') },
      { sep: true },
      { label: '插入表格 (3×3)', run: () => this.handleInsertTable({ rows: 3, cols: 3 }) },
      { label: '尋找與取代', shortcut: 'Ctrl+F', run: () => this.openFindReplaceBar(true) },
    ];
    if (cellTarget) {
      items.push(
        { sep: true },
        { label: '表格：下方插入列', run: () => this.dispatchCommand('table:row-insert-below', this._tableCommandPayload('table:row-insert-below'), 'live') },
        { label: '表格：右側插入欄', run: () => this.dispatchCommand('table:col-insert-right', this._tableCommandPayload('table:col-insert-right'), 'live') },
        { label: '表格：刪除目前列', run: () => this.dispatchCommand('table:row-delete', this._tableCommandPayload('table:row-delete'), 'live') },
      );
    }

    for (const it of items) {
      if (it.sep) {
        const sep = document.createElement('div');
        sep.className = 'qword-ctx-sep';
        menu.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qword-ctx-item';
      btn.disabled = Boolean(it.disabled);
      const lSpan = document.createElement('span');
      lSpan.textContent = it.label;
      btn.appendChild(lSpan);
      if (it.shortcut) {
        const sSpan = document.createElement('span');
        sSpan.className = 'qword-ctx-shortcut';
        sSpan.textContent = it.shortcut;
        btn.appendChild(sSpan);
      }
      btn.addEventListener('click', () => { this._closeWordContextMenu(); it.run(); });
      menu.appendChild(btn);
    }

    wrap.append(mini, menu);
    document.body.appendChild(wrap);
    const rect = wrap.getBoundingClientRect();
    const x = Math.min(clientX, Math.max(8, window.innerWidth - rect.width - 10));
    const y = Math.min(clientY, Math.max(8, window.innerHeight - rect.height - 10));
    wrap.style.left = `${x}px`;
    wrap.style.top = `${y}px`;

    const onOutside = (ev) => { if (!wrap.contains(ev.target)) this._closeWordContextMenu(); };
    const onEsc = (ev) => { if (ev.key === 'Escape') this._closeWordContextMenu(); };
    this._ctxCleanup = () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onEsc, true);
    };
    // M1 修復（PM 親驗實錄）：延遲到 setTimeout(0) 才註冊監聽 → 若在這 0ms 內就
    // 關掉選單（快速連點、或 destroy()），cleanup 先跑（移除根本不存在的監聽＝空轉），
    // 之後 add 才執行，兩條監聽就永久留在 document 上。改立即註冊：本選單是在
    // contextmenu（pointerdown 之後）才建立，觸發它的那顆事件已派發完畢，不會自關。
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onEsc, true);
  }

  initPopovers() {
    // 綁定具有 [data-popover-target] 的按鈕
    document.querySelectorAll('[data-popover-target]').forEach(trigger => {
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const targetId = trigger.getAttribute('data-popover-target');
        const popover = document.getElementById(targetId);
        if (!popover) return;

        if (popover.classList.contains('qword-modal-backdrop')) {
          this.closeAllPopovers();
          popover.classList.add('open');
          const cmdId = trigger.getAttribute('data-command');
          if (cmdId) {
            const req = trigger.getAttribute('data-requirement') || 'live';
            this.dispatchCommand(cmdId, {}, req);
          }
          return;
        }
        if (popover.classList.contains('open')) {
          this.closeAllPopovers();
        } else {
          this.closeAllPopovers();
          this.openPopover(trigger, popover);
        }
      });
    });

    // 1. 表格 8x5 網格互動
    const tableGrid = document.querySelector('.qword-table-grid');
    const tableTitle = document.querySelector('.qword-table-picker-title');
    if (tableGrid) {
      tableGrid.textContent = '';
      for (let r = 1; r <= 5; r++) {
        for (let c = 1; c <= 8; c++) {
          const cell = document.createElement('div');
          cell.className = 'qword-table-cell';
          cell.setAttribute('data-row', r);
          cell.setAttribute('data-col', c);

          cell.addEventListener('mouseenter', () => {
            if (tableTitle) {
              tableTitle.textContent = `${c} × ${r} 表格`;
            }
            document.querySelectorAll('.qword-table-cell').forEach(other => {
              const or = parseInt(other.getAttribute('data-row'), 10);
              const oc = parseInt(other.getAttribute('data-col'), 10);
              other.classList.toggle('highlight', or <= r && oc <= c);
            });
          });

          cell.addEventListener('click', () => {
            this.dispatchCommand('table:grid-select', { rows: r, cols: c }, 'live');
            this.closeAllPopovers();
          });

          tableGrid.appendChild(cell);
        }
      }
    }

    // 2. 特殊符號面板填充
    const symbolGrid = document.querySelector('.qword-symbol-grid');
    if (symbolGrid) {
      const symbols = [
        '「', '」', '『', '』', '《', '》', '〈', '〉',
        '【', '】', '〔', '〕', '—', '…', '·', '、',
        '。', '，', '！', '？', '：', '；', '“', '”',
        '§', '¶', '©', '®', '™', '±', '×', '÷',
        '≠', '≤', '≥', '∞', '√', '∑', '∫', '★'
      ];
      symbolGrid.textContent = '';
      symbols.forEach(char => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'qword-symbol-item';
        item.textContent = char;
        item.setAttribute('aria-label', `符號 ${char}`);
        item.setAttribute('data-requirement', 'live');
        item.addEventListener('click', () => {
          this.dispatchCommand('symbol:palette-select', { char }, 'live');
          this.closeAllPopovers();
        });
        symbolGrid.appendChild(item);
      });
    }

    // 3. 色彩調色盤填充
    document.querySelectorAll('.qword-color-picker-grid').forEach(palette => {
      const colors = [
        '#ffffff', '#000000', '#eeece1', '#1f497d', '#4f81bd', '#c0504d', '#9bbb59', '#8064a2', '#4bacc6', '#f79646',
        '#f2f2f2', '#7f7f7f', '#ddd9c3', '#c6d9f0', '#dbe5f1', '#f2dcdb', '#ebf1dd', '#e5e0ec', '#dbeef3', '#fdeada',
        '#d8d8d8', '#595959', '#c4bd97', '#8db3e2', '#b8cce4', '#e5b9b7', '#d7e3bc', '#ccc1da', '#b7dde8', '#fbd5b5',
        '#bfbfbf', '#3f3f3f', '#938953', '#548dd4', '#95b3d7', '#d99694', '#c3d69b', '#b2a2c7', '#92cddc', '#fac08f',
        '#a5a5a5', '#262626', '#494429', '#17365d', '#366092', '#953734', '#76933c', '#5f497a', '#31859b', '#e36c09',
        '#7f7f7f', '#0c0c0c', '#1d1b10', '#0f243e', '#244061', '#632423', '#4f6128', '#3f3151', '#205867', '#974806'
      ];
      palette.textContent = '';
      colors.forEach(col => {
        const swatch = document.createElement('div');
        swatch.className = 'qword-color-swatch';
        swatch.style.backgroundColor = col;
        swatch.setAttribute('data-color', col);
        swatch.addEventListener('click', () => {
          const mode = palette.getAttribute('data-color-target') || 'font';
          if (mode === 'cell-shading') {
            // U4c：儲存格底紋走 M4.6 SetCellProps（fill 由游標反查格接收），
            // 非字元面 format:color 路——兩條引擎路徑不同，不可共用事件。
            this.dispatchCommand('cell:shading', { fill: col, ...this._tableCommandPayload('cell:shading') }, 'live');
            this.closeAllPopovers();
            return;
          }
          // U4b：highlight 模式的引擎欄位（RunDirectPatch::highlight）已入庫
          // ＋三側接線完成，原寫死的 pending:K29b 是失效標籤，兩模式同為 live。
          this.dispatchCommand(`format:color:${mode}`, { color: col }, 'live');
          this.closeAllPopovers();
        });
        palette.appendChild(swatch);
      });
    });

    // 4.（U4c）儲存格底紋面板的「清除底紋」：走同款 SetCellProps 路，
    //    fill=auto＝引擎 w:shd 置 auto（實測 Rect 發射數回零）。
    const cellShadingClear = document.querySelector('[data-cell-shading-clear]');
    if (cellShadingClear) {
      cellShadingClear.addEventListener('click', () => {
        this.dispatchCommand('cell:shading', { fill: 'auto', ...this._tableCommandPayload('cell:shading') }, 'live');
        this.closeAllPopovers();
      });
    }

    // 5.（U4f）底線形態選單填充：值域直接吃 engine-adapter 的 UNDERLINE_KINDS
    //    （單一真值源＝引擎側 render-trait::Underline，本殼不另造清單）。
    //    wavy／words 天生不在表內——寫入端誠實拒的形態禁入選單（誠實紀律）。
    const underlineMenu = document.querySelector('[data-underline-menu]');
    if (underlineMenu) {
      const LABELS = {
        single: '單條底線', double: '雙條底線', thick: '粗條底線',
        dotted: '點狀底線', dashed: '虛線底線', off: '無底線'
      };
      underlineMenu.textContent = '';
      for (const kind of UNDERLINE_KINDS) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'qword-underline-item';
        item.setAttribute('data-underline-style', kind);
        item.setAttribute('data-requirement', 'live');
        item.setAttribute('role', 'menuitem');
        item.setAttribute('aria-label', LABELS[kind] || kind);
        item.textContent = LABELS[kind] || kind;
        // 專屬 listener 帶 { style } payload（全域委派只給空 payload，core 臂
        // 會依「未帶形態」拒收）＋stopPropagation 防雙重下單——U4c 色塊同款先例。
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          this.dispatchCommand('format:underline-style', { style: kind }, 'live');
          this.closeAllPopovers();
        });
        underlineMenu.appendChild(item);
      }
    }
  }

  openPopover(trigger, popover) {
    const rect = trigger.getBoundingClientRect();
    popover.style.top = `${rect.bottom + 4}px`;
    popover.style.left = `${Math.min(rect.left, window.innerWidth - 300)}px`;
    popover.classList.add('open');
    this.activePopover = popover;
  }

  closeAllPopovers() {
    document.querySelectorAll('.qword-popover.open').forEach(p => p.classList.remove('open'));
    this.activePopover = null;
  }
}

// 瀏覽器載入後自動啟動
if (typeof window !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    // cache-skew 降級守門：混合快取殘留時上面解構到的可能是舊版模組（符號
    // undefined）。靜態具名匯入已禁用（scripts/cache-skew-check.mjs），故連結
    // 期不會再崩；這裡兜住「求值期 new undefined」這條路，顯示人話錯誤而非
    // 留一頁假死骨架（11-30 事故用戶實錄：骨架在、按鈕全死）。
    const missing = ['QWordCore', 'EngineAdapter'].filter(
      (k) => ({ QWordCore, EngineAdapter })[k] === undefined,
    );
    if (missing.length) {
      const box = document.createElement('div');
      box.setAttribute('role', 'alert');
      box.style.cssText =
        'position:fixed;inset:auto 16px 16px;z-index:99999;max-width:680px;margin:0 auto;' +
        'padding:14px 16px;border-radius:10px;background:#2b1d1d;color:#ffe9e9;' +
        'border:1px solid #a24b4b;font:13px/1.6 system-ui,sans-serif';
      box.innerHTML =
        '<strong>編輯器未能啟動</strong><p style="margin:6px 0 0">瀏覽器留著上一版快取' +
        '（缺少：' + missing.join('、') + '）。請重新整理頁面（或按 Ctrl+Shift+R）取回最新版本。</p>';
      document.body.appendChild(box);
      console.error('[qword-ui] 混合快取殘留，缺少：', missing.join(', '));
      return;
    }
    const ui = new QWordUI();
    // C4 格式路由入口協定：word.html 由起始頁以兩種形態叫起——
    //   ?sample=1 → 直接開內建示範檔；
    //   （無參數）→ 先收起始頁放進 IndexedDB 的 pending 檔（開啟／最近／拖放
    //   三條路都在起始頁完成選檔，位元組經本機 pending 鍵交接，零上傳）。
    // 探針照舊呼叫 openDefaultSample()／setFileInputFiles，不走這條，零擾動。
    // 模板套用器掛到實例上：延遲載入路徑（設計頁圖庫事件、?tpl=、嵌入 loadTemplate）
    // 都要用它，而這些路徑的觸發點分散在模組層，必須經同一個實例取用。
    ui._applyDocsTemplate = async (tpl) => {
      if (!tpl || !tpl.payload) return false;
      const p = tpl.payload;
      let paras = [];
      if (Array.isArray(p.paragraphs)) {
        paras = p.paragraphs;
      } else if (typeof p.markdown === 'string' && typeof docFormats.parseMarkdownToParagraphs === 'function') {
        paras = docFormats.parseMarkdownToParagraphs(p.markdown);
      }
      if (!paras.length) paras = [{ text: tpl.name || '未命名文件', heading: 1 }];
      const bytes = docFormats.buildDocxFromParagraphs(paras);
      const fileName = p.fileName || `${tpl.name}.docx`;
      await ui.loadFile(bytes, fileName);
      if (typeof ui.showFormatHint === 'function') {
        ui.showFormatHint(`已載入文件模板「${tpl.name}」`);
      }
      return true;
    };

    // t_00bdaf2b：設計頁圖庫（含 template-registry）只在使用者真的切到「設計」頁籤時
    // 才載入；開機零承載。載入失敗走 showFormatHint 誠實告知（不靜默留白圖庫）。
    void quireComponents;
    ui._ensureDesignTools = () => ensureDocsDesignTools(ui).catch((err) => {
      if (typeof ui.showFormatHint === 'function') {
        ui.showFormatHint(`模板圖庫載入失敗：${err && err.message ? err.message : String(err)}`);
      }
      console.error('[QWordUI] 模板圖庫延遲載入失敗:', err);
    });

    const params = new URLSearchParams(location.search);
    const pendingToken = params.get('pending');
    const tplId = params.get('tpl');
    if (tplId) {
      // 模板載入需 template-registry（延遲模組）。失敗時照樣開空白檔、並把原因講出來，
      // 不留灰底黑洞，也不讓「模板沒開」這件事靜默發生。
      openDocsTemplateById(ui, tplId).catch((err) => {
        console.warn('[QWordUI] 模板載入失敗:', err);
        if (typeof ui.showFormatHint === 'function') {
          ui.showFormatHint(`模板「${tplId}」載入失敗：${err && err.message ? err.message : String(err)}`);
        }
        if (!ui._bootLoadClaimed) void ui.loadBlankDocument().catch(() => {});
      });
    } else if (params.get('sample') === '1') {
      ui.loadDefaultSample();
    } else if (params.get('blank') === '1') {
      void ui.loadBlankDocument().catch((err) => console.warn('[QWordUI] 空白文件啟動失敗:', err));
    } else if (pendingToken) {
      // H1：僅明確帶 ?pending=<token> 才取交接檔；與使用者主動開檔單飛互斥，逾時或錯誤自動退回空白頁免灰底黑洞
      recentStore.takePending(pendingToken).then((rec) => {
        if (ui._bootLoadClaimed) return;
        if (rec && rec.bytes) {
          void ui.loadFile(rec.bytes, rec.name || 'document.docx').catch((err) => console.warn('[QWordUI] pending 開檔失敗:', err));
        } else {
          void ui.loadBlankDocument().catch((err) => console.warn('[QWordUI] 空白退路失敗:', err));
          ui.showFormatHint('暫存交接檔已逾時或已被取用，已為您開啟空白文件');
        }
      }).catch((err) => {
        console.warn('[QWordUI] 讀取 pending 文件失敗:', err);
        if (!ui._bootLoadClaimed) void ui.loadBlankDocument().catch(() => {});
      });
    } else {
      void ui.loadBlankDocument().catch((err) => console.warn("[QWordUI] 空白啟動失敗:", err));
    }

    // 嵌入協定橋：只在**真的被嵌入**（?embed=1）時才載入——非嵌入態（多數開機）
    // 不再為它付解析成本。嵌入態則於本輪立即發起載入（不是等第一個訊息才載入），
    // 讓 ready 事件與宿主協定往返的時序盡量貼近改造前的同步匯入。
    // 協定語義零改動：橋的實作在 js/components/quire-embed-bridge.js，一字未動。
    ui._embedBridgePromise = DOCS_IS_EMBEDDED
      ? deferred.loadDeferredModule('embed-bridge').then((bridgeMod) => {
        const docsBridge = bridgeMod.initEmbedGuestBridge?.('docs', {
          loadFile: async (bytes, fileName) => {
            await ui.loadFile(bytes, fileName || 'document.docx');
          },
          loadTemplate: async (templateId) => {
            const registry = await deferred.loadDeferredModule('template-registry');
            const tpl = await registry.resolveTemplateById?.(templateId, recentStore);
            if (!tpl || tpl.app !== 'docs') throw new Error(`找不到 Docs 模板：${templateId}`);
            await ui._applyDocsTemplate(tpl);
            return { templateId: tpl.id, fileName: tpl.payload?.fileName || `${tpl.name}.docx` };
          },
          exportFile: async () => {
            const bytes = ui.adapter?.engine?.save_docx_bytes?.() || ui.adapter?.saveDocxBytes?.();
            if (!bytes) throw new Error('目前尚無可匯出的 DOCX 文件');
            const fileName = ui.adapter?.fileName || 'document.docx';
            return {
              bytes,
              fileName,
              mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            };
          },
          getState: () => ({
            app: 'docs',
            fileName: ui.adapter?.fileName || '未命名文件.docx',
            dirty: Boolean(ui.adapter?.isDirty),
          }),
        });
        ui.core?.subscribe?.((type) => {
          if (type === 'doc:stats' && ui.adapter?.isDirty) {
            docsBridge?.emit?.('changed', {
              fileName: ui.adapter?.fileName || '未命名文件.docx',
              dirty: true,
            });
          }
        });
        return docsBridge;
      }).catch((err) => {
        // 嵌入態載入失敗＝宿主呼叫必然得不到回應。這裡把原因擲出去（宿主端有自己的
        // 逾時拒收），同時 console.error＋派發安全事件，絕不讓嵌入態靜默半死。
        console.error('[QWordUI] 嵌入協定橋載入失敗，宿主協定將無法回應:', err);
        if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
          window.dispatchEvent(new CustomEvent('quire-embed-security-error', {
            detail: { code: 'BRIDGE_MODULE_LOAD_FAILED', message: err && err.message ? err.message : String(err), app: 'docs' },
          }));
        }
        throw err;
      })
      : Promise.resolve(null);
  });
}
