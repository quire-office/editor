import * as quireComponents from './components/index.js';

void quireComponents;

const editor = document.getElementById('demo-editor');
const statusEl = document.getElementById('demo-status');
const setStatus = (msg) => {
  if (statusEl) statusEl.textContent = msg;
};

editor?.addEventListener('quire-editor-ready', (e) => {
  setStatus(`已就緒（app=${e.detail?.app || 'docs'}）`);
});
editor?.addEventListener('quire-document-loaded', (e) => {
  setStatus(`已載入：${e.detail?.fileName || e.detail?.templateId || ''}`);
});
editor?.addEventListener('quire-document-changed', (e) => {
  setStatus(`內容已變更：${e.detail?.fileName || ''}`);
});
editor?.addEventListener('quire-embed-security-error', (e) => {
  setStatus(`安全攔截（${e.detail?.code || 'SECURITY'}）：${e.detail?.message || ''}`);
});

document.getElementById('demo-tpl-proposal')?.addEventListener('click', async () => {
  try {
    const res = await editor.loadTemplate('docs-business-proposal');
    setStatus(`已透過協定切換模板：${res.fileName}`);
  } catch (err) {
    setStatus(`切換失敗：${err.message}`);
  }
});

document.getElementById('demo-tpl-meeting')?.addEventListener('click', async () => {
  try {
    const res = await editor.loadTemplate('docs-meeting-minutes');
    setStatus(`已透過協定切換模板：${res.fileName}`);
  } catch (err) {
    setStatus(`切換失敗：${err.message}`);
  }
});

document.getElementById('demo-get-state')?.addEventListener('click', async () => {
  try {
    const st = await editor.getState();
    setStatus(`狀態：${st.fileName}（dirty=${!!st.dirty}）`);
  } catch (err) {
    setStatus(`讀取狀態失敗：${err.message}`);
  }
});

document.getElementById('demo-export')?.addEventListener('click', async () => {
  try {
    const out = await editor.exportFile();
    setStatus(`匯出成功：${out.fileName}（${out.byteLength} bytes）`);
  } catch (err) {
    setStatus(`匯出失敗：${err.message}`);
  }
});

const fileInput = document.getElementById('demo-file-input');
document.getElementById('demo-load-file')?.addEventListener('click', () => fileInput?.click());
fileInput?.addEventListener('change', async () => {
  const f = fileInput.files && fileInput.files[0];
  fileInput.value = '';
  if (!f) return;
  try {
    const buf = await f.arrayBuffer();
    const res = await editor.loadFile(new Uint8Array(buf), f.name);
    setStatus(`已傳入檔案：${res.fileName}（${res.byteLength} bytes）`);
  } catch (err) {
    setStatus(`傳入失敗：${err.message}`);
  }
});
