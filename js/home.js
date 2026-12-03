/**
 * 快取錯配（cache skew）紅線：本檔**禁止**對同站 JS 用靜態具名匯入。
 *
 * 事故實錄（11-30）：產線 HTML 快取 max-age=600、JS max-age=14400，一天內推
 * 多次部署就會出現「新 HTML＋舊 JS」窗口。ES module 的具名匯入在**連結期**
 * 驗證，舊版依賴缺少該匯出時整個入口模組直接 SyntaxError、一行都不執行——
 * 於是 HTML 骨架與 CSS 正常、但所有按鈕與監聽全死（用戶實錄：「骨架看得到
 * 但全部按鈕點了沒反應」），且一般 F5 也救不回來（HTML 同屬快取）。
 * 命名空間匯入只要求模組本身存在，缺符號退回 `undefined`，頁面照常啟動、
 * 只有真正用到該符號的功能降級，同時由 bootGuard 顯示可讀警示。
 */
import * as quireComponents from './components/index.js';
import * as store from './recent-store.js';
import * as rendererMod from '../vendor/renderer.js';

const {
  listRecent,
  removeRecent,
  clearAll,
  getRecent,
  putPending,
  MAX_STORE_FILE_BYTES,
} = store;
const normalizeFileName =
  rendererMod.normalizeFileName || ((n) => String(n || ''));

/** 偵測到舊版依賴（混合快取殘留）時顯示可讀警示，不靜默降級。 */
function bootGuard() {
  const missing = ['listRecent', 'removeRecent', 'clearAll', 'getRecent', 'putPending']
    .filter((k) => typeof store[k] !== 'function');
  if (!missing.length) return;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'margin:12px 0;padding:12px 14px;border-radius:10px;background:#2b1d1d;' +
    'color:#ffe9e9;border:1px solid #a24b4b;font:13px/1.6 system-ui,sans-serif';
  const t = document.createElement('strong');
  t.textContent = '瀏覽器留著上一版快取，本地檔案庫暫時不可用';
  const p = document.createElement('p');
  p.style.cssText = 'margin:6px 0 0';
  p.textContent =
    '缺少的模組成員：' + missing.join('、') +
    '。請重新整理頁面（或按 Ctrl+Shift+R）取回最新版本；你的本機檔案不會遺失。';
  box.appendChild(t);
  box.appendChild(p);
  document.body.insertBefore(box, document.body.firstChild);
}

const MAX_FILE_BYTES = MAX_STORE_FILE_BYTES || 50 * 1024 * 1024;
// S1／P1：起點頁依副檔名路由——簡報走 slides.html、試算表走 sheet.html，其餘文件走 word.html。
const ALLOWED_EXT_RE = /\.(docx|doc|odt|rtf|txt|md|markdown|html|htm|xlsx|ods|csv|tsv|json|xls|pptx)$/i;
const SHEET_EXT_RE = /\.(xlsx|ods|csv|tsv|json|xls)$/i;
const SLIDE_EXT_RE = /\.(pptx)$/i;
const SVG_NS = 'http://www.w3.org/2000/svg';

const rows = document.getElementById('rows');
const btnClear = document.getElementById('btn-clear');
const btnOpen = document.getElementById('btn-open');
const btnWordBlank = document.getElementById('btn-word-blank');
const searchInput = document.getElementById('home-search');
let cachedItems = [];
const btnSample = document.getElementById('btn-sample');
const btnSheetNew = document.getElementById('btn-sheet-new');
const btnSheetSample = document.getElementById('btn-sheet-sample');
const btnPptNew = document.getElementById('btn-ppt-new');
const btnPptSample = document.getElementById('btn-ppt-sample');
const hubGreeting = document.getElementById('hub-greeting');
const btnOpenTitle = document.getElementById('btn-open-title');
const btnOpenDesc = document.getElementById('btn-open-desc');
const recentTitleEl = document.getElementById('recent-title');
const railTabs = [...document.querySelectorAll('[data-hub-tab]')];
const appTiles = [...document.querySelectorAll('[data-app-tile]')];
const appSamples = [...document.querySelectorAll('[data-app-sample]')];
const pick = document.getElementById('pick');

const HUB_TAB_CONFIG = {
  all: {
    greeting: '開始使用 Quire',
    openTitle: '開啟本機檔案',
    openDesc: '支援 DOCX／DOC／ODT／RTF／TXT／MD／HTML、XLSX／ODS／CSV／TSV／JSON 與 PPTX，自動進入對應工作區。',
    recentTitle: '最近使用的檔案（全部）',
    accept: '.docx,.doc,.odt,.rtf,.txt,.md,.markdown,.html,.htm,.xlsx,.ods,.csv,.tsv,.json,.xls,.pptx',
    empty: '還沒有開過或新建的檔案。從上方「空白檔案」或「開啟本機檔案」開始。',
  },
  word: {
    greeting: 'Quire 文件',
    openTitle: '快速開啟文件',
    openDesc: '從本機開啟 .docx／.doc／.odt／.rtf／.txt／.md／.html 文件進行排版與編輯。',
    recentTitle: '最近使用的文件',
    accept: '.docx,.doc,.odt,.rtf,.txt,.md,.markdown,.html,.htm',
    empty: '尚無最近使用的文件。點擊上方「空白文件」或「快速開啟文件」開始。',
  },
  sheet: {
    greeting: 'Quire 試算表',
    openTitle: '快速開啟試算表',
    openDesc: '從本機開啟 .xlsx／.ods／.csv／.tsv／.json 活頁簿進行公式與資料編輯。',
    recentTitle: '最近使用的試算表',
    accept: '.xlsx,.ods,.csv,.tsv,.json,.xls',
    empty: '尚無最近使用的試算表。點擊上方「空白試算表」或「快速開啟試算表」開始。',
  },
  slides: {
    greeting: 'Quire 簡報',
    openTitle: '快速開啟簡報',
    openDesc: '從本機開啟 .pptx 簡報進行投影片編輯、全螢幕放映與多格式匯出。',
    recentTitle: '最近使用的簡報',
    accept: '.pptx',
    empty: '尚無最近使用的簡報。點擊上方「空白簡報」或「快速開啟簡報」開始。',
  },
};

let activeHubTab = 'all';

function appKindFor(name = '') {
  const norm = normalizeFileName(name || '');
  if (SLIDE_EXT_RE.test(norm)) return 'slides';
  if (SHEET_EXT_RE.test(norm)) return 'sheet';
  return 'word';
}

function setHubTab(tab, updateUrl = true) {
  const next = HUB_TAB_CONFIG[tab] ? tab : 'all';
  activeHubTab = next;
  const cfg = HUB_TAB_CONFIG[next];
  for (const el of railTabs) {
    const isAct = el.dataset.hubTab === next;
    el.classList.toggle('active', isAct);
    if (isAct) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  for (const el of appTiles) {
    el.hidden = next !== 'all' && el.dataset.appTile !== next;
  }
  for (const el of appSamples) {
    el.hidden = next !== 'all' && el.dataset.appSample !== next;
  }
  if (hubGreeting) hubGreeting.textContent = cfg.greeting;
  if (btnOpenTitle) btnOpenTitle.textContent = cfg.openTitle;
  if (btnOpenDesc) btnOpenDesc.textContent = cfg.openDesc;
  if (recentTitleEl) recentTitleEl.textContent = cfg.recentTitle;
  if (pick) pick.accept = cfg.accept;
  if (updateUrl && typeof history !== 'undefined' && history.replaceState) {
    const u = new URL(location.href);
    if (next === 'all') u.searchParams.delete('app');
    else u.searchParams.set('app', next);
    history.replaceState(null, '', u.pathname + u.search);
  }
  render();
}
const drop = document.getElementById('drop');
const errorBanner = document.getElementById('home-error');

function targetPage(name) {
  // MEDIUM-2（覆核）：路由判斷必須先過 normalizeFileName（剝除零寬等不可見尾碼），
  // 否則行動端帶尾碼的 .tsv／.pptx 會誤導向 word.html（檔名比對與實際開檔不同源）。
  const norm = normalizeFileName(name || '');
  if (SLIDE_EXT_RE.test(norm)) return './slides.html';
  if (SHEET_EXT_RE.test(norm)) return './sheet.html';
  return './word.html';
}

function showError(msg) {
  if (!errorBanner) return;
  errorBanner.textContent = msg;
  errorBanner.hidden = false;
}

function clearError() {
  if (!errorBanner) return;
  errorBanner.textContent = '';
  errorBanner.hidden = true;
}

function formatStoreError(err, fallback) {
  if (err && (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014)) {
    return '本機瀏覽器儲存空間不足（QuotaExceededError），請清空部分最近紀錄或釋放磁碟空間後重試。';
  }
  if (err && err.code === 'FILE_TOO_LARGE') {
    return '檔案超過 50 MB 上限，無法開啟。';
  }
  if (
    err &&
    (err.name === 'SecurityError' ||
      err.name === 'InvalidStateError' ||
      /IndexedDB/i.test(err.message || ''))
  ) {
    return '此瀏覽器無法使用本機儲存空間（可能處於無痕／私密瀏覽模式），無法暫存或讀取檔案。';
  }
  // 舊分頁持有舊版 DB 連線時，升級請求會被阻塞（VersionError／blocked）：
  // 這是可自癒狀態，指引要正確，不可誤報「不支援本地儲存」。
  if (
    err &&
    (err.name === 'VersionError' || /阻塞|blocked/i.test(err.message || ''))
  ) {
    return '本地檔案庫正被其他編輯器分頁佔用（版本升級等待中）。請關閉其他開著的 Quire 分頁後重新整理本頁。';
  }
  return fallback;
}

function fmtDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtSize(n) {
  return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

function setEmptyMessage(text) {
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = text;
  rows.replaceChildren(empty);
}

function createDocIcon(name = '') {
  const norm = normalizeFileName(name || '');
  const isSlide = SLIDE_EXT_RE.test(norm);
  const isSheet = SHEET_EXT_RE.test(norm);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('aria-hidden', 'true');

  const p1 = document.createElementNS(SVG_NS, 'path');
  p1.setAttribute('fill', isSlide ? '#C43E1C' : (isSheet ? '#107C41' : '#185ABD'));
  p1.setAttribute('d', 'M 56.91 55.77 L 56.91 196.57 L 176.0 196.8 L 194.97 214.17 L 200.69 208.0 L 145.14 151.09 L 144.69 167.31 L 84.8 166.86 L 84.8 85.03 L 155.89 84.57 L 156.57 56.0 Z');
  const p2 = document.createElementNS(SVG_NS, 'path');
  p2.setAttribute('fill', isSlide ? '#F3835D' : (isSheet ? '#33C481' : '#41A5EE'));
  p2.setAttribute('d', 'M 157.26 55.77 L 156.8 95.54 L 167.54 96.46 L 167.54 157.71 L 204.34 195.89 L 220.11 195.89 L 197.49 171.43 L 197.49 96.46 Z');

  svg.appendChild(p1);
  svg.appendChild(p2);
  return svg;
}

function validateFile(file) {
  if (!file) return false;
  // 先正規化再驗副檔名（all-fixes 審查 MEDIUM）：行動端檔案 App 常在 CJK 檔名
  // 尾端附加零寬／雙向／BOM 字元，正則對 raw name 直測會把合法 .odt 硬擋在門外
  // （同 renderer.js normalizeFileName 處理過的 11-09 行動端缺陷，不得回退）。
  if (!ALLOWED_EXT_RE.test(normalizeFileName(file.name || ''))) {
    showError('僅支援 .docx／.doc／.odt／.rtf／.txt／.md／.html／.xlsx／.ods／.csv／.tsv／.json／.xls／.pptx 格式的檔案。');
    return false;
  }
  if (!file.size || file.size <= 0) {
    showError('所選檔案內容為空，無法開啟。');
    return false;
  }
  if (file.size > MAX_FILE_BYTES) {
    showError('檔案超過 50 MB 上限，無法開啟。');
    return false;
  }
  return true;
}

async function openFileInEditor(file) {
  clearError();
  if (!validateFile(file)) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const token = await putPending(bytes, file.name);
    location.href = targetPage(file.name) + '?pending=' + encodeURIComponent(token);
  } catch (err) {
    showError(formatStoreError(err, '開啟檔案失敗，請稍後再試。'));
  }
}

async function render() {
  let items = [];
  try {
    items = await listRecent(20);
    cachedItems = items;
  } catch (err) {
    btnClear.hidden = true;
    const msg = formatStoreError(err, '此瀏覽器不支援本地儲存（最近清單不可用）。');
    setEmptyMessage(msg);
    showError(msg);
    return;
  }

  btnClear.hidden = items.length === 0;
  const cfg = HUB_TAB_CONFIG[activeHubTab] || HUB_TAB_CONFIG.all;
  const tabFiltered = activeHubTab === 'all'
    ? items
    : items.filter((it) => appKindFor(it.name) === activeHubTab);

  if (tabFiltered.length === 0) {
    setEmptyMessage(cfg.empty);
    return;
  }

  const frag = document.createDocumentFragment();
  const q = (searchInput?.value || '').trim().toLowerCase();
  const visible = q ? tabFiltered.filter((it) => (it.name || '').toLowerCase().includes(q)) : tabFiltered;
  if (visible.length === 0) {
    setEmptyMessage('找不到符合搜尋關鍵字的最近檔案。');
    return;
  }
  for (const it of visible) {
    const row = document.createElement('div');
    row.className = 'row';

    const icon = createDocIcon(it.name);

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = it.name;

    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${fmtSize(it.size)} ・ ${fmtDate(it.openedAt)}`;

    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'rm';
    rmBtn.title = '從本機移除';
    rmBtn.textContent = '移除';

    row.appendChild(icon);
    row.appendChild(nm);
    row.appendChild(meta);
    row.appendChild(rmBtn);

    row.addEventListener('click', async (ev) => {
      clearError();
      if (ev.target === rmBtn || ev.target.classList.contains('rm')) {
        ev.stopPropagation();
        try {
          await removeRecent(it.id);
          await render();
          if (hubStorageBar && typeof hubStorageBar.refresh === 'function') {
            await hubStorageBar.refresh();
          }
        } catch (err) {
          showError(formatStoreError(err, '移除本機紀錄失敗。'));
        }
        return;
      }

      try {
        const rec = await getRecent(it.id);
        if (!rec || !rec.bytes) {
          await render();
          return;
        }
        const token = await putPending(rec.bytes, rec.name);
        location.href = targetPage(rec.name) + '?pending=' + encodeURIComponent(token);
      } catch (err) {
        showError(formatStoreError(err, '讀取最近檔案失敗，請重新選擇檔案。'));
      }
    });

    frag.appendChild(row);
  }

  rows.replaceChildren(frag);
}

const hubStorageBar = document.getElementById('hub-storage-bar');
void quireComponents;

btnClear.addEventListener('click', async () => {
  clearError();
  try {
    await clearAll();
    await render();
    if (hubStorageBar && typeof hubStorageBar.refresh === 'function') await hubStorageBar.refresh();
  } catch (err) {
    showError(formatStoreError(err, '清空最近紀錄失敗。'));
  }
});

hubStorageBar?.addEventListener('quire-storage-cleared', async (ev) => {
  clearError();
  await render();
  if (hubStorageBar && typeof hubStorageBar.refresh === 'function') {
    await hubStorageBar.refresh();
  }
  const detail = ev.detail || {};
  if (detail.localStorageCleared === false) {
    showError(`已清空 IndexedDB 本機資料，但 localStorage 清理失敗：${detail.localStorageError || '存取受限'}`);
  }
});
hubStorageBar?.addEventListener('quire-storage-clear-failed', (ev) => {
  const msg = ev.detail && ev.detail.error ? ev.detail.error : '清空所有本機資料失敗，請稍後再試。';
  showError(msg);
});

btnOpen.addEventListener('click', () => pick.click());
if (btnWordBlank) {
  btnWordBlank.addEventListener('click', () => {
    location.href = './word.html?blank=1';
  });
}
if (searchInput) {
  searchInput.addEventListener('input', () => render());
}
btnSample.addEventListener('click', () => {
  location.href = './word.html?sample=1';
});
if (btnSheetNew) {
  btnSheetNew.addEventListener('click', () => {
    location.href = './sheet.html';
  });
}
if (btnSheetSample) {
  btnSheetSample.addEventListener('click', () => {
    location.href = './sheet.html?sample=1';
  });
}
if (btnPptNew) {
  btnPptNew.addEventListener('click', () => {
    location.href = './slides.html';
  });
}
if (btnPptSample) {
  btnPptSample.addEventListener('click', () => {
    location.href = './slides.html?sample=1';
  });
}
for (const el of railTabs) {
  el.addEventListener('click', (e) => {
    e.preventDefault();
    setHubTab(el.dataset.hubTab || 'all', true);
  });
}

pick.addEventListener('change', async () => {
  const f = pick.files && pick.files[0];
  pick.value = '';
  if (!f) return;
  await openFileInEditor(f);
});

// 視窗層級阻擋預設拖放導頁行為
window.addEventListener('dragover', (e) => {
  e.preventDefault();
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
});

['dragover', 'dragenter'].forEach((t) =>
  drop.addEventListener(t, (e) => {
    e.preventDefault();
    drop.classList.add('on');
  })
);

['dragleave', 'drop'].forEach((t) =>
  drop.addEventListener(t, (e) => {
    e.preventDefault();
    drop.classList.remove('on');
  })
);

drop.addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  await openFileInEditor(f);
});

bootGuard();
const initApp = new URLSearchParams(location.search).get('app');
setHubTab(initApp && HUB_TAB_CONFIG[initApp] ? initApp : 'all', false);
