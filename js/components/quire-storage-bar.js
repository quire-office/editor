/**
 * <quire-storage-bar> — IndexedDB 本機儲存摘要與一鍵清空資料 Web Component
 *
 * 封裝紀律（#3/#5/#7）：
 * - 採 Shadow DOM（open + delegatesFocus）與共用 CSSStyleSheet 封裝自有樣式，
 *   防止頁面全域樣式（* { margin:0; padding:0 }）穿透，並支援外部獨立引入免破版。
 * - 零重複硬編 DOM id：所有內部節點改採 kebab-case class（.qsb-*）與實例成員參考。
 * - 零原生 window.confirm / alert：整合 js/ui-dialog.js 危險確認框（danger: true，
 *   預設焦點落於「取消」安全鈕）；快取偏移缺件時降級為兩段式按鈕內聯確認。
 * - clearAllData 呼叫端加 try/catch 與錯誤回報（不假稱已清空），且分開回報 IndexedDB
 *   與 localStorage 清理狀態；移除誤導性 store.clearAll 回退。
 *
 * 屬性：
 * - variant: 'card'（模板市場完整卡片）| 'compact'（首頁精簡條）
 * - show-market-link: 'true' | 'false'
 *
 * 事件：
 * - quire-storage-cleared: 一鍵清空成功後派發（detail 含 idbCleared / localStorageCleared / localStorageError）
 * - quire-storage-clear-failed: 清空失敗時派發（detail: { error }）
 *
 * 方法：
 * - refresh(): 重新從 IndexedDB 讀取最新檔案數、模板數與預估容量
 */
import * as store from '../recent-store.js';
import * as uiDialogMod from '../ui-dialog.js';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

const STORAGE_BAR_CSS = `
:host {
  display: block;
  box-sizing: border-box;
  font-family: var(--m365-font, "Segoe UI", "Noto Sans TC", system-ui, -apple-system, sans-serif);
  color: var(--m365-text, #242424);
}
:host([hidden]) {
  display: none;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.qsb-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 16px 20px;
  background: #ffffff;
  border: 1px solid #e5e5e5;
  border-radius: 12px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}
.qsb-compact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 12px 16px;
  background: #ffffff;
  border: 1px solid #e1dfdd;
  border-radius: 10px;
  font-size: 12.5px;
  line-height: 1.55;
  color: #484644;
}
.qsb-info {
  flex: 1;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.qsb-title-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.qsb-title {
  font-size: 14px;
  font-weight: 700;
  color: #242424;
}
.qsb-sub {
  font-size: 12.5px;
  color: #605e5c;
}
.qsb-stats {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.qsb-stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 4px 10px;
  border-radius: 999px;
  background: #f5f5f5;
  border: 1px solid #e5e5e5;
  font-size: 12px;
  color: #484644;
}
.qsb-stat-pill strong {
  color: #1f2937;
  font-weight: 700;
}
.qsb-compact-line {
  line-height: 1.55;
}
.qsb-compact-summary {
  display: inline-block;
  margin-left: 6px;
  font-weight: 600;
  color: #242424;
}
.qsb-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
}
.qsb-market-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 7px 12px;
  border-radius: 7px;
  border: 1px solid #d1d1d1;
  background: #ffffff;
  color: #6b4eff;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  transition: background 0.12s, border-color 0.12s;
}
.qsb-market-link:hover {
  background: #f2efff;
  border-color: #c5b6ff;
}
.qsb-clear-btn {
  font: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 7px 14px;
  border-radius: 7px;
  border: 1px solid #f3b8b8;
  background: #fff5f5;
  color: #a4262c;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}
.qsb-clear-btn:hover:not(:disabled) {
  background: #fde8e8;
  border-color: #e09292;
}
.qsb-clear-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.qsb-clear-btn.is-armed {
  background: #a4262c;
  border-color: #a4262c;
  color: #ffffff;
}
.qsb-status {
  width: 100%;
  font-size: 12px;
  padding: 6px 10px;
  border-radius: 6px;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
}
.qsb-status[hidden] {
  display: none;
}
.qsb-status.is-error {
  background: #fef2f2;
  border-color: #fecaca;
  color: #991b1b;
}
.qsb-status.is-warn {
  background: #fffbeb;
  border-color: #fde68a;
  color: #92400e;
}
`;

let _storageSheet = null;
function getStorageSheet() {
  if (_storageSheet) return _storageSheet;
  if (typeof CSSStyleSheet !== 'undefined') {
    try {
      const s = new CSSStyleSheet();
      s.replaceSync(STORAGE_BAR_CSS);
      _storageSheet = s;
      return _storageSheet;
    } catch {
      return null;
    }
  }
  return null;
}

export class QuireStorageBarElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['variant', 'show-market-link'];
  }

  constructor() {
    super();
    this._filesEl = null;
    this._tplsEl = null;
    this._sizeEl = null;
    this._compactSummaryEl = null;
    this._clearBtn = null;
    this._statusEl = null;
    this._clearing = false;
    this._inlineArmTimer = null;
    this._inlineArmed = false;
    this._channel = null;

    if (typeof this.attachShadow === 'function') {
      const root = this.attachShadow({ mode: 'open', delegatesFocus: true });
      const sheet = getStorageSheet();
      if (sheet && 'adoptedStyleSheets' in root) {
        root.adoptedStyleSheets = [sheet];
      } else if (typeof document !== 'undefined') {
        const styleEl = document.createElement('style');
        styleEl.textContent = STORAGE_BAR_CSS;
        root.appendChild(styleEl);
      }
      this._root = root;
    } else {
      this._root = this;
    }
  }

  get clearButton() {
    return this._clearBtn;
  }

  connectedCallback() {
    this.renderShell();
    void this.refresh();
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
  }

  disconnectedCallback() {
    this._disarmInlineConfirm();
    if (this._channel) {
      try { this._channel.close(); } catch { /* ignore */ }
      this._channel = null;
    }
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (this.isConnected && oldVal !== newVal) {
      this.renderShell();
      void this.refresh();
    }
  }

  _disarmInlineConfirm() {
    if (this._inlineArmTimer) {
      clearTimeout(this._inlineArmTimer);
      this._inlineArmTimer = null;
    }
    this._inlineArmed = false;
    if (this._clearBtn) {
      this._clearBtn.classList.remove('is-armed');
      this._clearBtn.textContent = '一鍵清空所有本機資料';
    }
  }

  _setStatus(msg, level = 'ok') {
    if (!this._statusEl) return;
    if (!msg) {
      this._statusEl.textContent = '';
      this._statusEl.hidden = true;
      return;
    }
    this._statusEl.textContent = msg;
    this._statusEl.className = `qsb-status${level === 'error' ? ' is-error' : level === 'warn' ? ' is-warn' : ''}`;
    this._statusEl.setAttribute('role', level === 'error' ? 'alert' : 'status');
    this._statusEl.hidden = false;
  }

  renderShell() {
    if (typeof document === 'undefined') return;
    const variant = this.getAttribute('variant') || 'card';
    const showMarket = this.getAttribute('show-market-link') === 'true';

    this._filesEl = null;
    this._tplsEl = null;
    this._sizeEl = null;
    this._compactSummaryEl = null;
    this._disarmInlineConfirm();

    const box = document.createElement('section');
    box.className = variant === 'compact' ? 'qsb-compact' : 'qsb-card';
    box.setAttribute('part', 'card');
    box.setAttribute('aria-label', 'IndexedDB 本機儲存管理');

    const info = document.createElement('div');
    info.className = 'qsb-info';

    if (variant === 'compact') {
      const line = document.createElement('div');
      line.className = 'qsb-compact-line';
      const strong = document.createElement('strong');
      strong.textContent = '本機 IndexedDB 儲存：';
      line.appendChild(strong);
      line.appendChild(document.createTextNode('最近檔案、草稿與下載的模板皆存於本機瀏覽器 IndexedDB，零上傳、零網路請求。'));
      const sumSpan = document.createElement('span');
      sumSpan.className = 'qsb-compact-summary';
      sumSpan.setAttribute('data-qsb-role', 'compact-summary');
      sumSpan.textContent = '（讀取儲存空間中…）';
      line.appendChild(sumSpan);
      info.appendChild(line);
      this._compactSummaryEl = sumSpan;
    } else {
      const titleRow = document.createElement('div');
      titleRow.className = 'qsb-title-row';
      const strong = document.createElement('strong');
      strong.className = 'qsb-title';
      strong.textContent = '本機瀏覽器儲存空間（IndexedDB）';
      const sub = document.createElement('span');
      sub.className = 'qsb-sub';
      sub.textContent = '所有開啟過的檔案、已下載與匯入的模板皆儲存於本機 IndexedDB，零雲端上傳。';
      titleRow.append(strong, sub);

      const statsRow = document.createElement('div');
      statsRow.className = 'qsb-stats';
      statsRow.setAttribute('part', 'stats');
      statsRow.setAttribute('data-qsb-role', 'stats');

      const mkStat = (label, role, suffix) => {
        const pill = document.createElement('span');
        pill.className = 'qsb-stat-pill';
        pill.appendChild(document.createTextNode(label));
        const val = document.createElement('strong');
        val.className = `qsb-stat-${role}`;
        val.setAttribute('data-qsb-role', role);
        val.textContent = '0';
        pill.appendChild(val);
        if (suffix) pill.appendChild(document.createTextNode(suffix));
        return { pill, val };
      };
      const f = mkStat('已存檔案：', 'files', ' 份');
      const t = mkStat('已下載模板：', 'templates', ' 套');
      const s = mkStat('預估容量：', 'size', '');
      s.val.textContent = '0 B';
      statsRow.append(f.pill, t.pill, s.pill);
      info.append(titleRow, statsRow);
      this._filesEl = f.val;
      this._tplsEl = t.val;
      this._sizeEl = s.val;
    }

    const actions = document.createElement('div');
    actions.className = 'qsb-actions';

    if (showMarket) {
      const link = document.createElement('a');
      link.className = 'qsb-market-link';
      link.setAttribute('part', 'market-link');
      link.href = './templates.html';
      link.textContent = '前往模板市場';
      actions.appendChild(link);
    }

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'qsb-clear-btn';
    clearBtn.setAttribute('part', 'clear-btn');
    clearBtn.setAttribute('data-qsb-role', 'clear-all');
    clearBtn.textContent = '一鍵清空所有本機資料';
    clearBtn.addEventListener('click', () => { void this._handleClearAll(); });
    this._clearBtn = clearBtn;
    actions.appendChild(clearBtn);

    const statusEl = document.createElement('div');
    statusEl.className = 'qsb-status';
    statusEl.setAttribute('part', 'status');
    statusEl.setAttribute('data-qsb-role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.hidden = true;
    this._statusEl = statusEl;

    box.append(info, actions, statusEl);

    if (this._root && this._root !== this) {
      const prevSection = this._root.querySelector('section');
      if (prevSection) prevSection.replaceWith(box);
      else this._root.appendChild(box);
    } else {
      this.replaceChildren(box);
    }
  }

  async refresh() {
    try {
      const sum = typeof store.getStorageSummary === 'function'
        ? await store.getStorageSummary()
        : { fileCount: 0, templateCount: 0, totalBytes: 0 };
      if (this._filesEl) this._filesEl.textContent = String(sum.fileCount);
      if (this._tplsEl) this._tplsEl.textContent = String(sum.templateCount);
      if (this._sizeEl) this._sizeEl.textContent = formatBytes(sum.totalBytes);
      if (this._compactSummaryEl) {
        this._compactSummaryEl.textContent = `目前已存 ${sum.fileCount} 份檔案、${sum.templateCount} 套模板（約 ${formatBytes(sum.totalBytes)}）`;
      }
      return sum;
    } catch {
      return null;
    }
  }

  async _confirmDangerousClear() {
    const confirmFn = uiDialogMod.confirmAction;
    if (typeof confirmFn === 'function') {
      return Boolean(await confirmFn({
        title: '一鍵清空所有本機資料',
        message: '這將會永久刪除本機 IndexedDB 內所有最近檔案、已下載／匯入的模板與草稿紀錄，並清除 Quire 相關 localStorage 鍵。',
        detail: '內建預設模板不受影響；此操作無法復原。',
        confirmText: '永久清空',
        cancelText: '取消',
        danger: true,
        focusReturn: () => this._clearBtn,
      }));
    }

    // cache-skew 安全降級：嚴禁退回原生 window.confirm，改用兩段式內聯確認
    if (!this._inlineArmed) {
      this._inlineArmed = true;
      if (this._clearBtn) {
        this._clearBtn.classList.add('is-armed');
        this._clearBtn.textContent = '再點一次確認永久清空';
      }
      this._setStatus('請於 5 秒內再次點擊確認永久清空所有本機資料（此動作無法復原）。', 'warn');
      this._inlineArmTimer = setTimeout(() => {
        this._disarmInlineConfirm();
        this._setStatus('', 'ok');
      }, 5000);
      return false;
    }
    this._disarmInlineConfirm();
    return true;
  }

  async _handleClearAll() {
    if (this._clearing) return;
    this._setStatus('', 'ok');

    if (typeof store.clearAllData !== 'function') {
      const msg = '目前載入的儲存模組版本較舊，請重新整理頁面後再執行一鍵清空（未執行部分清理）。';
      this._setStatus(msg, 'error');
      this.dispatchEvent(new CustomEvent('quire-storage-clear-failed', {
        bubbles: true,
        composed: true,
        detail: { error: msg },
      }));
      return;
    }

    const ok = await this._confirmDangerousClear();
    if (!ok) return;

    this._clearing = true;
    if (this._clearBtn) this._clearBtn.disabled = true;
    try {
      const result = await store.clearAllData();
      await this.refresh();
      const detail = {
        idbCleared: result ? result.idbCleared !== false : true,
        localStorageCleared: result ? result.localStorageCleared !== false : true,
        localStorageRemovedCount: result && typeof result.localStorageRemovedCount === 'number'
          ? result.localStorageRemovedCount
          : 0,
        localStorageError: result && result.localStorageError ? result.localStorageError : null,
      };
      if (!detail.localStorageCleared) {
        this._setStatus(
          `IndexedDB 已清空，但 localStorage 清理失敗：${detail.localStorageError || '存取受限'}`,
          'warn'
        );
      } else {
        this._setStatus('已清空本機 IndexedDB（檔案、模板、草稿）與 localStorage 紀錄。', 'ok');
      }
      this.dispatchEvent(new CustomEvent('quire-storage-cleared', {
        bubbles: true,
        composed: true,
        detail,
      }));
    } catch (err) {
      const msg = err && err.message ? err.message : String(err || '清空本機資料失敗');
      this._setStatus(`清空失敗（資料尚未清空）：${msg}`, 'error');
      this.dispatchEvent(new CustomEvent('quire-storage-clear-failed', {
        bubbles: true,
        composed: true,
        detail: { error: msg },
      }));
      if (typeof uiDialogMod.alertNotice === 'function') {
        try {
          await uiDialogMod.alertNotice({
            title: '清空本機資料失敗',
            message: `無法清空本機儲存資料：${msg}`,
            okText: '知道了',
            focusReturn: () => this._clearBtn,
          });
        } catch {
          // ignore dialog failure
        }
      }
    } finally {
      this._clearing = false;
      if (this._clearBtn) this._clearBtn.disabled = false;
    }
  }
}

export function registerQuireStorageBar() {
  if (typeof customElements !== 'undefined' && !customElements.get('quire-storage-bar')) {
    customElements.define('quire-storage-bar', QuireStorageBarElement);
  }
}
