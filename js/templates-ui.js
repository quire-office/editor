/**
 * Quire 模板市場互動控制層
 * - 零靜態具名跨檔匯入（遵守 cache-skew-check.mjs 閘門）
 * - 下載／匯入模板皆存入本機 IndexedDB，並立即同步至三套件「設計」頁籤
 * - 提供 IndexedDB 儲存摘要與一鍵清空所有本機資料
 */
import * as quireComponents from './components/index.js';
import * as store from './recent-store.js';
import * as registry from './template-registry.js';

const APP_META = registry.APP_META || {};
let activeFilter = 'all';
let searchQuery = '';
let installedMap = new Map();
let toastTimer = null;

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function showToast(msg) {
  const el = document.getElementById('tm-toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2800);
}

async function refreshStorageSummary() {
  void quireComponents;
  const bar = document.getElementById('tm-storage-bar');
  if (bar && typeof bar.refresh === 'function') {
    await bar.refresh();
  }
}

async function loadInstalled() {
  installedMap = new Map();
  if (typeof store.listInstalledTemplates !== 'function') return;
  try {
    const list = await store.listInstalledTemplates();
    for (const item of list) {
      if (item && item.id) installedMap.set(item.id, item);
    }
  } catch (err) {
    console.warn('[TemplatesUI] 讀取已下載模板失敗:', err);
  }
}

function getMergedTemplates() {
  const catalog = typeof registry.getCatalogTemplates === 'function'
    ? registry.getCatalogTemplates()
    : [];
  const map = new Map();
  for (const tpl of catalog) {
    map.set(tpl.id, { ...tpl, installed: installedMap.has(tpl.id) });
  }
  for (const [id, inst] of installedMap.entries()) {
    if (!map.has(id)) {
      map.set(id, { ...inst, installed: true, builtIn: false });
    }
  }
  return Array.from(map.values());
}

function openWithTemplate(tpl) {
  const meta = APP_META[tpl.app] || APP_META.docs;
  const target = `${meta.page}?tpl=${encodeURIComponent(tpl.id)}`;
  window.location.href = target;
}

function exportTemplateJson(tpl) {
  const clean = {
    schemaVersion: tpl.schemaVersion || 1,
    id: tpl.id,
    app: tpl.app,
    name: tpl.name,
    category: tpl.category,
    description: tpl.description,
    author: tpl.author,
    version: tpl.version,
    tags: tpl.tags || [],
    preview: tpl.preview || {},
    payload: tpl.payload || {},
  };
  const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${tpl.id}.quire-template.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已匯出模板 JSON：${tpl.name}`);
}

function renderGrid() {
  const grid = document.getElementById('tm-grid');
  const countEl = document.getElementById('tm-result-count');
  if (!grid) return;

  const q = searchQuery.trim().toLowerCase();
  const all = getMergedTemplates();
  const list = all.filter((tpl) => {
    if (activeFilter === 'installed' && !tpl.installed) return false;
    if (activeFilter !== 'all' && activeFilter !== 'installed' && tpl.app !== activeFilter) return false;
    if (!q) return true;
    const hay = [tpl.name, tpl.category, tpl.description, tpl.author, ...(tpl.tags || [])]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  if (countEl) {
    countEl.textContent = `顯示 ${list.length} 套模板（本機 IndexedDB 已下載 ${installedMap.size} 套）`;
  }

  grid.textContent = '';
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'tm-empty';
    empty.textContent = activeFilter === 'installed'
      ? '目前尚未下載任何擴充模板，切換至「全部模板」即可一鍵下載至本機 IndexedDB。'
      : '找不到符合條件的模板，請調整關鍵字或切換分類。';
    grid.appendChild(empty);
    return;
  }

  for (const tpl of list) {
    const meta = APP_META[tpl.app] || APP_META.docs;
    const card = document.createElement('article');
    card.className = 'tm-card';
    card.dataset.templateId = tpl.id;

    const previewBox = document.createElement('div');
    previewBox.className = 'tm-card-preview';
    if (typeof registry.createTemplatePreviewEl === 'function') {
      previewBox.appendChild(registry.createTemplatePreviewEl(tpl, { rich: true }));
    }
    card.appendChild(previewBox);

    const body = document.createElement('div');
    body.className = 'tm-card-body';

    const metaRow = document.createElement('div');
    metaRow.className = 'tm-card-meta';

    const appTag = document.createElement('span');
    appTag.className = 'tm-app-tag';
    appTag.textContent = meta.label;
    appTag.style.background = meta.soft;
    appTag.style.color = meta.color;
    metaRow.appendChild(appTag);

    const statusTag = document.createElement('span');
    if (tpl.builtIn) {
      statusTag.className = 'tm-status-tag tm-status-builtin';
      statusTag.textContent = '內建預設';
    } else if (tpl.installed) {
      statusTag.className = 'tm-status-tag tm-status-installed';
      statusTag.textContent = '已下載 · IndexedDB';
    } else {
      statusTag.className = 'tm-status-tag tm-status-market';
      statusTag.textContent = '市場可下載';
    }
    metaRow.appendChild(statusTag);
    body.appendChild(metaRow);

    const title = document.createElement('h2');
    title.className = 'tm-card-title';
    title.textContent = tpl.name;
    body.appendChild(title);

    const desc = document.createElement('p');
    desc.className = 'tm-card-desc';
    desc.textContent = tpl.description;
    body.appendChild(desc);

    const tagsRow = document.createElement('div');
    tagsRow.className = 'tm-card-tags';
    const catTag = document.createElement('span');
    catTag.className = 'tm-tag';
    catTag.textContent = tpl.category || '一般';
    tagsRow.appendChild(catTag);
    for (const tg of (tpl.tags || []).slice(0, 3)) {
      const s = document.createElement('span');
      s.className = 'tm-tag';
      s.textContent = `#${tg}`;
      tagsRow.appendChild(s);
    }
    body.appendChild(tagsRow);
    card.appendChild(body);

    const footer = document.createElement('div');
    footer.className = 'tm-card-footer';

    if (!tpl.builtIn && !tpl.installed) {
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'tm-btn tm-btn-primary';
      dlBtn.textContent = '下載至本機';
      dlBtn.addEventListener('click', async () => {
        try {
          await store.saveTemplate(tpl);
          await loadInstalled();
          await refreshStorageSummary();
          renderGrid();
          showToast(`已下載「${tpl.name}」至 IndexedDB，並同步至 ${meta.short} 設計頁籤`);
        } catch (err) {
          showToast(`下載失敗：${err.message || err}`);
        }
      });
      footer.appendChild(dlBtn);
    }

    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.className = 'tm-btn tm-btn-use';
    useBtn.textContent = '開啟使用';
    useBtn.addEventListener('click', async () => {
      if (!tpl.builtIn && !tpl.installed && typeof store.saveTemplate === 'function') {
        try { await store.saveTemplate(tpl); } catch { /* ignore */ }
      }
      openWithTemplate(tpl);
    });
    footer.appendChild(useBtn);

    const expBtn = document.createElement('button');
    expBtn.type = 'button';
    expBtn.className = 'tm-btn tm-btn-ghost';
    expBtn.textContent = '匯出';
    expBtn.title = '匯出此模板 JSON 作為擴充範本';
    expBtn.addEventListener('click', () => exportTemplateJson(tpl));
    footer.appendChild(expBtn);

    if (tpl.installed && !tpl.builtIn) {
      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'tm-btn tm-btn-ghost';
      rmBtn.style.color = '#c43120';
      rmBtn.textContent = '移除';
      rmBtn.addEventListener('click', async () => {
        try {
          await store.removeInstalledTemplate(tpl.id);
          await loadInstalled();
          await refreshStorageSummary();
          renderGrid();
          showToast(`已從 IndexedDB 移除「${tpl.name}」`);
        } catch (err) {
          showToast(`移除失敗：${err.message || err}`);
        }
      });
      footer.appendChild(rmBtn);
    }

    card.appendChild(footer);
    grid.appendChild(card);
  }
}

function bindEvents() {
  const pills = document.getElementById('tm-app-pills');
  pills?.addEventListener('click', (e) => {
    const btn = e.target.closest('.tm-pill[data-filter]');
    if (!btn) return;
    activeFilter = btn.dataset.filter || 'all';
    pills.querySelectorAll('.tm-pill').forEach((b) => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderGrid();
  });

  const search = document.getElementById('tm-search');
  search?.addEventListener('input', () => {
    searchQuery = search.value || '';
    renderGrid();
  });

  const importBtn = document.getElementById('tm-btn-import');
  const importInput = document.getElementById('tm-import-input');
  importBtn?.addEventListener('click', () => importInput?.click());
  importInput?.addEventListener('change', async () => {
    const file = importInput.files && importInput.files[0];
    importInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      let count = 0;
      for (const raw of list) {
        const checked = registry.validateTemplate({ ...raw, builtIn: false, custom: true });
        await store.saveTemplate(checked);
        count++;
      }
      await loadInstalled();
      await refreshStorageSummary();
      renderGrid();
      showToast(`成功匯入 ${count} 套自訂模板至 IndexedDB`);
    } catch (err) {
      showToast(`匯入失敗：${err.message || 'JSON 格式不符模板規格'}`);
    }
  });

  document.getElementById('tm-storage-bar')?.addEventListener('quire-storage-cleared', async () => {
    await loadInstalled();
    renderGrid();
    showToast('已清空所有本機 IndexedDB 資料（檔案、模板與草稿）');
  });
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  const appParam = (params.get('app') || '').toLowerCase();
  if (appParam === 'docs' || appParam === 'sheets' || appParam === 'slides' || appParam === 'installed') {
    activeFilter = appParam;
    document.querySelectorAll('#tm-app-pills .tm-pill').forEach((b) => {
      const on = b.dataset.filter === activeFilter;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  bindEvents();
  await loadInstalled();
  await refreshStorageSummary();
  renderGrid();
}

init();
