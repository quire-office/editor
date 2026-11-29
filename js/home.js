import {
  listRecent,
  removeRecent,
  clearAll,
  getRecent,
  putPending,
  MAX_STORE_FILE_BYTES,
} from './recent-store.js';
import { normalizeFileName } from '../vendor/renderer.js';

const MAX_FILE_BYTES = MAX_STORE_FILE_BYTES || 50 * 1024 * 1024;
// S1：起點頁依副檔名路由——試算表走 sheet.html，其餘文件走 word.html。
const ALLOWED_EXT_RE = /\.(docx|odt|xlsx|csv)$/i;
const SHEET_EXT_RE = /\.(xlsx|csv)$/i;
const SVG_NS = 'http://www.w3.org/2000/svg';

const rows = document.getElementById('rows');
const btnClear = document.getElementById('btn-clear');
const btnOpen = document.getElementById('btn-open');
const btnSample = document.getElementById('btn-sample');
const btnSheetNew = document.getElementById('btn-sheet-new');
const btnSheetSample = document.getElementById('btn-sheet-sample');
const pick = document.getElementById('pick');
const drop = document.getElementById('drop');
const errorBanner = document.getElementById('home-error');

function targetPage(name) {
  return SHEET_EXT_RE.test(name || '') ? './sheet.html' : './word.html';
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

function createDocIcon() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', '#777');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('aria-hidden', 'true');

  const p1 = document.createElementNS(SVG_NS, 'path');
  p1.setAttribute('d', 'M6 2h9l4 4v16H6z');
  const p2 = document.createElementNS(SVG_NS, 'path');
  p2.setAttribute('d', 'M15 2v4h4');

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
    showError('僅支援 .docx／.odt／.xlsx／.csv 格式的檔案。');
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
  } catch (err) {
    btnClear.hidden = true;
    const msg = formatStoreError(err, '此瀏覽器不支援本地儲存（最近清單不可用）。');
    setEmptyMessage(msg);
    showError(msg);
    return;
  }

  btnClear.hidden = items.length === 0;
  if (items.length === 0) {
    setEmptyMessage('還沒有開過的檔案。從上方「開啟檔案」或拖放開始。');
    return;
  }

  const frag = document.createDocumentFragment();
  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'row';

    const icon = createDocIcon();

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

btnClear.addEventListener('click', async () => {
  clearError();
  try {
    await clearAll();
    await render();
  } catch (err) {
    showError(formatStoreError(err, '清空最近紀錄失敗。'));
  }
});

btnOpen.addEventListener('click', () => pick.click());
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

render();
