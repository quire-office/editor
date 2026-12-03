/**
 * <quire-storage-bar> — IndexedDB 本機儲存摘要與一鍵清空資料 Web Component
 *
 * 屬性：
 * - variant: 'card'（模板市場完整卡片）| 'compact'（首頁精簡條）
 * - show-market-link: 'true' | 'false'
 *
 * 事件：
 * - quire-storage-cleared: 一鍵清空完成後派發
 *
 * 方法：
 * - refresh(): 重新從 IndexedDB 讀取最新檔案數、模板數與預估容量
 */
import * as store from '../recent-store.js';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export class QuireStorageBarElement extends (typeof HTMLElement !== 'undefined' ? HTMLElement : class {}) {
  static get observedAttributes() {
    return ['variant', 'show-market-link'];
  }

  connectedCallback() {
    this.renderShell();
    void this.refresh();
  }

  attributeChangedCallback() {
    if (this.isConnected) {
      this.renderShell();
      void this.refresh();
    }
  }

  renderShell() {
    const variant = this.getAttribute('variant') || 'card';
    const showMarket = this.getAttribute('show-market-link') === 'true';

    this.textContent = '';
    const box = document.createElement('section');
    box.className = variant === 'compact' ? 'privacy quire-storage-compact' : 'tm-storage-card';
    box.setAttribute('aria-label', 'IndexedDB 本機儲存管理');
    if (variant === 'compact') {
      box.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;';
    }

    const info = document.createElement('div');
    info.className = 'tm-storage-info';

    if (variant === 'compact') {
      const line = document.createElement('div');
      line.style.cssText = 'flex:1;min-width:260px;';
      const strong = document.createElement('strong');
      strong.textContent = '本機 IndexedDB 儲存：';
      line.appendChild(strong);
      line.appendChild(document.createTextNode('最近檔案、草稿與下載的模板皆存於本機瀏覽器 IndexedDB，零上傳、零網路請求。'));
      const sumSpan = document.createElement('span');
      sumSpan.className = 'qsb-compact-summary';
      sumSpan.style.cssText = 'display:inline-block;margin-left:6px;font-weight:600;color:#242424;';
      sumSpan.textContent = '（讀取儲存空間中…）';
      line.appendChild(sumSpan);
      info.appendChild(line);
      this._compactSummaryEl = sumSpan;
    } else {
      const titleRow = document.createElement('div');
      titleRow.className = 'tm-storage-title';
      const strong = document.createElement('strong');
      strong.textContent = '本機瀏覽器儲存空間（IndexedDB）';
      const sub = document.createElement('span');
      sub.className = 'tm-storage-sub';
      sub.textContent = '所有開啟過的檔案、已下載與匯入的模板皆儲存於本機 IndexedDB，零雲端上傳。';
      titleRow.appendChild(strong);
      titleRow.appendChild(sub);

      const statsRow = document.createElement('div');
      statsRow.className = 'tm-storage-stats';
      statsRow.id = 'tm-storage-stats';

      const mkStat = (label, id, suffix) => {
        const pill = document.createElement('span');
        pill.className = 'tm-stat-pill';
        pill.appendChild(document.createTextNode(label));
        const val = document.createElement('strong');
        val.id = id;
        val.textContent = '0';
        pill.appendChild(val);
        if (suffix) pill.appendChild(document.createTextNode(suffix));
        return { pill, val };
      };
      const f = mkStat('已存檔案：', 'tm-stat-files', ' 份');
      const t = mkStat('已下載模板：', 'tm-stat-templates', ' 套');
      const s = mkStat('預估容量：', 'tm-stat-size', '');
      s.val.textContent = '0 B';
      statsRow.append(f.pill, t.pill, s.pill);
      info.append(titleRow, statsRow);
      this._filesEl = f.val;
      this._tplsEl = t.val;
      this._sizeEl = s.val;
    }

    const actions = document.createElement('div');
    actions.className = 'tm-storage-actions';
    actions.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0;';

    if (showMarket) {
      const link = document.createElement('a');
      link.href = './templates.html';
      link.textContent = '前往模板市場';
      link.style.cssText = 'padding:6px 12px;border-radius:7px;border:1px solid #d1d1d1;background:#ffffff;color:#6b4eff;font-size:12.5px;font-weight:600;text-decoration:none;';
      actions.appendChild(link);
    }

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.id = variant === 'compact' ? 'btn-clear-all-idb' : 'tm-btn-clear-all';
    clearBtn.className = variant === 'compact' ? 'qsb-clear-btn' : 'tm-btn tm-btn-danger';
    clearBtn.textContent = '一鍵清空所有本機資料';
    if (variant === 'compact') {
      clearBtn.style.cssText = 'padding:6px 12px;border-radius:7px;border:1px solid #f3b8b8;background:#fff5f5;color:#c43120;font-size:12.5px;font-weight:600;cursor:pointer;';
    }
    clearBtn.addEventListener('click', () => { void this._handleClearAll(); });
    actions.appendChild(clearBtn);

    box.append(info, actions);
    this.appendChild(box);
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

  async _handleClearAll() {
    const ok = window.confirm(
      '確定要一鍵清空所有本機資料嗎？\n\n這將會永久刪除 IndexedDB 內所有最近開啟的檔案、已下載／匯入的模板與草稿紀錄（內建預設模板不受影響）。'
    );
    if (!ok) return;
    if (typeof store.clearAllData === 'function') {
      await store.clearAllData();
    } else if (typeof store.clearAll === 'function') {
      await store.clearAll();
    }
    await this.refresh();
    this.dispatchEvent(new CustomEvent('quire-storage-cleared', { bubbles: true }));
  }
}

export function registerQuireStorageBar() {
  if (typeof customElements !== 'undefined' && !customElements.get('quire-storage-bar')) {
    customElements.define('quire-storage-bar', QuireStorageBarElement);
  }
}
