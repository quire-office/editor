/**
 * v12_storage_probe.mjs — Quire 一鍵清空本機資料（v12）瀏覽器考題
 *
 * 存在理由：起始頁新增「一鍵清空所有本機資料」，宣稱一次清掉 IndexedDB 四個 store
 * （meta／blobs／templates／drafts）＋ Quire 相關 localStorage，並走 ui-dialog
 * 危險確認框（不退回原生 window.confirm），清完 UI 歸零、重載仍冪等。這條路徑
 * 此前沒有瀏覽器探針守。本探針逐條實測：
 *   S1 先寫入四類真實資料＋兩把 localStorage（quire* 與非 quire*），重載後確認
 *      摘要與畫面上的檔案／模板數對得上。
 *   S2 點「一鍵清空」→ 先按取消：四 store 與 localStorage 原封不動、全程零原生
 *      confirm/alert（確認框真的是 ui-dialog）。
 *   S3 再點 → 按「永久清空」：四個 store 計數全歸零、quire* localStorage 清光、
 *      非 quire* 鍵保留、UI 摘要歸零、最近檔案列清空、確認框關閉。
 *   S4 重載兩次：每次載入後四 store 仍全零、localStorage 仍無 quire*、摘要仍歸零
 *      （清空結果持久且冪等）。
 *
 * 鑑別力（先紅後綠＋BUGGY 對照臂）：
 *   對照樹 `git archive HEAD | tar -x -C /tmp/buggy-storage`，補 vendor/pkg，把
 *   recent-store.js 的 `t.objectStore(DRAFT_STORE).clear();` 註解掉。以
 *   V12_STORAGE_ROOT 指向對照樹重跑 ⇒ S3/S4 必紅（drafts 殘留 1）。同一支探針
 *   只換被測根目錄就翻紅，才算證明燈由「四 store 全清」驅動。
 *
 * env：V12_STORAGE_URL／V12_STORAGE_ROOT／V12_STORAGE_HTTP_PORT／
 *      V12_STORAGE_CDP_PORT／CHROME_BIN／V12_STORAGE_OUT
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.V12_STORAGE_ROOT
  ? path.resolve(process.env.V12_STORAGE_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const OUT_DIR = process.env.V12_STORAGE_OUT || '/tmp/v12-storage-probe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT_DIR, { recursive: true });

async function portFree(p) {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.once('listening', () => srv.close(() => res(true)));
    srv.listen(p, '127.0.0.1');
  });
}
async function pickPort(start) {
  for (let p = start; p < start + 80; p += 10) {
    if (await portFree(p)) return p;
  }
  throw new Error(`找不到可用埠（從 ${start} 起）`);
}

const EXTERNAL_BASE = process.env.V12_STORAGE_URL || '';
const HTTP_PORT = process.env.V12_STORAGE_HTTP_PORT || String(await pickPort(8951));
const CDP_PORT = process.env.V12_STORAGE_CDP_PORT || String(await pickPort(9361));
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const BASE = (EXTERNAL_BASE || `http://127.0.0.1:${HTTP_PORT}`).replace(/\/$/, '');

const server = EXTERNAL_BASE
  ? null
  : spawn('python3', ['-m', 'http.server', HTTP_PORT, '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) {
        this.pending.get(d.id)(d);
        this.pending.delete(d.id);
        return;
      }
      if (d.method === 'Runtime.consoleAPICalled' && d.params && d.params.type === 'error') {
        this.consoleErrors.push((d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
      } else if (d.method === 'Runtime.exceptionThrown') {
        const ex = d.params && d.params.exceptionDetails;
        this.exceptions.push(String((ex && ex.exception && ex.exception.description) || (ex && ex.text) || ''));
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => {
        if (this.pending.has(i)) {
          this.pending.delete(i);
          reject(new Error(`CDP 逾時: ${method}`));
        }
      }, 25000);
    });
  }
}

const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v12-storage-probe-'));
const chromeChild = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage',
  'about:blank',
], { stdio: 'ignore' });

let cdp = null;
for (let i = 0; i < 40 && !cdp; i++) {
  await sleep(400);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const t = list.find((x) => x.type === 'page');
    if (!t) continue;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    cdp = await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(new CDP(ws)));
      ws.addEventListener('error', () => reject(new Error('WS fail')));
      setTimeout(() => reject(new Error('WS timeout')), 3000);
    });
  } catch { cdp = null; }
}
if (!cdp) {
  console.log('起不了 headless Chrome（CDP 端口 ' + CDP_PORT + '）');
  server?.kill(); chromeChild.kill();
  process.exit(1);
}

const evalIn = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) {
    throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 300) + ' ｜EXPR: ' + String(expr).slice(0, 400));
  }
  return r.result && r.result.result ? r.result.result.value : null;
};

await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('DOM.enable');

const goto = async (url, settle = 1000) => {
  await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 80; i++) {
    if (await evalIn('document.readyState') === 'complete') break;
    await sleep(200);
  }
  await sleep(settle);
};

const waitFor = async (expr, timeoutMs = 12000, step = 200) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evalIn(expr).catch(() => null);
    if (v) return v;
    await sleep(step);
  }
  return null;
};

const clickText = async (text, within = 'document') => {
  const pre = await evalIn(`(function(){
    const scope = ${within};
    if (!scope) return { err: '查無容器' };
    const b = Array.from(scope.querySelectorAll('button, [role="button"], a')).find((x) => x.textContent.trim() === ${JSON.stringify(text)});
    if (!b) return { err: '查無按鈕：' + ${JSON.stringify(text)} };
    b.scrollIntoView({ block: 'center', inline: 'center' });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (pre.err) return pre;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pre.x, y: pre.y, button: 'left', clickCount: 1, buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pre.x, y: pre.y, button: 'left', clickCount: 1, buttons: 0 });
  await sleep(200);
  return pre;
};

const DB_COUNTS = `(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('quire-editor-recent');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const out = {};
  for (const n of ['meta', 'blobs', 'templates', 'drafts']) {
    out[n] = await new Promise((res, rej) => {
      const t = db.transaction(n, 'readonly');
      const q = t.objectStore(n).count();
      t.oncomplete = () => res(q.result);
      t.onerror = () => rej(t.error);
    });
  }
  db.close();
  return out;
})()`;

const LS_KEYS = `(function(){ const out=[]; for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i); if(k && /^quire/i.test(k)) out.push(k);} return out; })()`;
const BAR_SCOPE = `(document.querySelector('#hub-storage-bar') && document.querySelector('#hub-storage-bar').shadowRoot)`;
const SUMMARY_TEXT = `((document.querySelector('#hub-storage-bar') && document.querySelector('#hub-storage-bar').shadowRoot ? document.querySelector('#hub-storage-bar').shadowRoot.querySelector('[data-qsb-role="compact-summary"]') : null)||{}).textContent||''`;
const BAR_READY = `!!(document.querySelector('#hub-storage-bar') && document.querySelector('#hub-storage-bar').shadowRoot && document.querySelector('#hub-storage-bar').shadowRoot.querySelector('[data-qsb-role="compact-summary"]'))`;
const RECENT_ROWS = `document.querySelectorAll('#rows .row').length`;
const DIALOG_OPEN = `!!document.querySelector('.qs-dialog-overlay')`;

const seeded = {
  file: 'storage探針檔案.docx',
  tpl: 'probe-storage-tpl',
};
const summary = {};
try {
  console.log('\n=== v12 storage probe ===');
  console.log(`  · 被測根：${ROOT}｜站點：${BASE}`);

  await goto(`${BASE}/index.html`);
  await waitFor(BAR_READY, 10000);

  // ── S1：先寫入四 store＋localStorage，重載後確認摘要與列表 ──
  const seedRes = await evalIn(`(async () => {
    const store = await import('./js/recent-store.js');
    await store.clearAllData();
    await store.recordOpen(${JSON.stringify(seeded.file)}, new Uint8Array([37, 80, 68, 70, 1, 2, 3, 4]));
    await store.putPending(new Uint8Array([9, 9, 9, 9, 9]), '待取檔案.docx');
    await store.saveTemplate({
      schemaVersion: 1, id: ${JSON.stringify(seeded.tpl)}, app: 'docs', name: '清空測試模板',
      category: '測試', description: 'storage 探針用', author: 'probe', version: '1.0.0',
      tags: ['清空'], custom: true,
      preview: { bg: '#ffffff', accent: '#2563eb', secondary: '#eff6ff', text: '#1f2937', layout: 'doc-report' },
      payload: { fileName: '清空.docx', markdown: '# 清空 內容。' },
    });
    await store.saveDraft('docs', { text: '草稿內容' }, '草稿檔.docx');
    localStorage.setItem('quire.probe.token', 'probe-value');
    localStorage.setItem('notquire.probe.keep', 'keep-me');
    return await store.getStorageSummary();
  })()`);
  await goto(`${BASE}/index.html`);
  await waitFor(`/目前已存/.test(${SUMMARY_TEXT})`, 10000);
  const before = {
    counts: await evalIn(DB_COUNTS),
    ls: await evalIn(LS_KEYS),
    summary: await evalIn(SUMMARY_TEXT),
    rows: await evalIn(RECENT_ROWS),
  };
  summary.before = before;
  const seededOk = before.counts.meta >= 1 && before.counts.blobs >= 1
    && before.counts.templates >= 1 && before.counts.drafts >= 1
    && before.ls.includes('quire.probe.token')
    && before.rows >= 1;
  if (!seededOk) {
    fail('S1 四 store＋localStorage＋最近檔案列表皆有種子資料', `counts=${JSON.stringify(before.counts)} ls=${JSON.stringify(before.ls)} rows=${before.rows}`);
  } else if (!/目前已存\s*1\s*份檔案/.test(before.summary) || !/1\s*套模板/.test(before.summary)) {
    fail('S1 四 store＋localStorage＋最近檔案列表皆有種子資料', `摘要未反映種子：${JSON.stringify(before.summary)}`);
  } else {
    pass('S1 四 store＋localStorage＋最近檔案列表皆有種子資料', `counts=${JSON.stringify(before.counts)}、quire* localStorage ${before.ls.length} 把、摘要=${JSON.stringify(before.summary.trim())}`);
  }

  // ── S2：開啟確認框 → 取消 → 資料原封不動、零原生 confirm ──
  await evalIn(`(function(){
    window.__nativeConfirmCalls = 0;
    window.__nativeAlertCalls = 0;
    window.__origConfirm = window.confirm;
    window.__origAlert = window.alert;
    window.confirm = function(){ window.__nativeConfirmCalls++; return true; };
    window.alert = function(){ window.__nativeAlertCalls++; };
    return true;
  })()`);
  const c1 = await clickText('一鍵清空所有本機資料', BAR_SCOPE);
  const dialogShown = await waitFor(DIALOG_OPEN, 5000);
  if (c1.err) fail('S2a 點一鍵清空開啟 ui-dialog（非原生 confirm）', c1.err);
  else if (!dialogShown) fail('S2a 點一鍵清空開啟 ui-dialog（非原生 confirm）', '點了按鈕後 5 秒內沒有 .qs-dialog-overlay');
  else pass('S2a 點一鍵清空開啟 ui-dialog（非原生 confirm）', '確認框出現，且 window.confirm/alert 呼叫次數為 0');

  let afterCancel = null;
  if (dialogShown) {
    const cancel = await clickText('取消', `document.querySelector('.qs-dialog-overlay')`);
    await sleep(400);
    const dialogGone = !(await evalIn(DIALOG_OPEN));
    afterCancel = {
      counts: await evalIn(DB_COUNTS),
      ls: await evalIn(LS_KEYS),
      dialogGone,
      nativeCalls: await evalIn(`(window.__nativeConfirmCalls || 0) + (window.__nativeAlertCalls || 0)`),
    };
    summary.afterCancel = afterCancel;
    const unchanged = JSON.stringify(afterCancel.counts) === JSON.stringify(before.counts)
      && JSON.stringify(afterCancel.ls.sort()) === JSON.stringify(before.ls.sort());
    if (cancel.err) fail('S2b 按取消後四 store 與 localStorage 原封不動', cancel.err);
    else if (!dialogGone) fail('S2b 按取消後四 store 與 localStorage 原封不動', '確認框未關閉');
    else if (afterCancel.nativeCalls !== 0) fail('S2b 按取消後四 store 與 localStorage 原封不動', `原生 confirm/alert 被呼叫 ${afterCancel.nativeCalls} 次`);
    else if (!unchanged) fail('S2b 按取消後四 store 與 localStorage 原封不動', `counts=${JSON.stringify(afterCancel.counts)} ls=${JSON.stringify(afterCancel.ls)}`);
    else pass('S2b 按取消後四 store 與 localStorage 原封不動', `取消後 counts 不變、quire* localStorage ${afterCancel.ls.length} 把仍在、確認框關閉`);
  } else {
    fail('S2b 按取消後四 store 與 localStorage 原封不動', '確認框未出現，無法測取消');
  }

  // ── S3：確認清空 → 四 store 全零＋localStorage quire* 清光＋UI 歸零 ──
  const c2 = await clickText('一鍵清空所有本機資料', BAR_SCOPE);
  const dialog2 = c2.err ? null : await waitFor(DIALOG_OPEN, 5000);
  let afterConfirm = null;
  if (dialog2) {
    const ok = await clickText('永久清空', `document.querySelector('.qs-dialog-overlay')`);
    const cleared = ok.err ? null : await waitFor(`(async () => { const out = await ${DB_COUNTS}; return ['meta', 'blobs', 'templates', 'drafts'].every((n) => out[n] === 0); })()`, 10000);
    await sleep(600);
    afterConfirm = {
      clickErr: ok.err || null,
      cleared,
      counts: await evalIn(DB_COUNTS),
      ls: await evalIn(LS_KEYS),
      keep: await evalIn(`localStorage.getItem('notquire.probe.keep')`),
      dialogGone: !(await evalIn(DIALOG_OPEN)),
      summary: await evalIn(SUMMARY_TEXT),
      rows: await evalIn(RECENT_ROWS),
      nativeCalls: await evalIn(`(window.__nativeConfirmCalls || 0) + (window.__nativeAlertCalls || 0)`),
    };
    summary.afterConfirm = afterConfirm;
    const allZero = ['meta', 'blobs', 'templates', 'drafts'].every((n) => afterConfirm.counts[n] === 0);
    const uiZero = /目前已存\s*0\s*份檔案/.test(afterConfirm.summary) && /0\s*套模板/.test(afterConfirm.summary) && afterConfirm.rows === 0;
    if (ok.err) fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', ok.err);
    else if (!allZero) fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', `store 仍有殘留：${JSON.stringify(afterConfirm.counts)}`);
    else if (afterConfirm.ls.length !== 0) fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', `quire* localStorage 殘留：${JSON.stringify(afterConfirm.ls)}`);
    else if (afterConfirm.keep !== 'keep-me') fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', `非 quire 鍵被誤刪：notquire.probe.keep=${JSON.stringify(afterConfirm.keep)}`);
    else if (!uiZero) fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', `UI 未歸零：摘要=${JSON.stringify(afterConfirm.summary.trim())} rows=${afterConfirm.rows}`);
    else if (!afterConfirm.dialogGone) fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', '確認框清空後仍未關閉');
    else if (afterConfirm.nativeCalls !== 0) fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', `原生 confirm/alert 被呼叫 ${afterConfirm.nativeCalls} 次`);
    else pass('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', `四 store=0、quire* 0 把、保留 notquire 鍵、摘要 0 份/0 套、最近列 0 列`);
  } else {
    fail('S3 確認清空後四 store 全零、UI 歸零、localStorage 只清 quire*', c2.err || '第二次點按未開啟確認框');
  }

  // ── S4：重載兩次，清空結果持久且冪等 ──
  const reloadRounds = [];
  for (let round = 1; round <= 2; round++) {
    await goto(`${BASE}/index.html`);
    await waitFor(`/目前已存/.test(${SUMMARY_TEXT})`, 10000);
    const snap = {
      counts: await evalIn(DB_COUNTS),
      ls: await evalIn(LS_KEYS),
      summary: await evalIn(SUMMARY_TEXT),
      rows: await evalIn(RECENT_ROWS),
      keep: await evalIn(`localStorage.getItem('notquire.probe.keep')`),
    };
    snap.zero = ['meta', 'blobs', 'templates', 'drafts'].every((n) => snap.counts[n] === 0);
    snap.uiZero = /目前已存\s*0\s*份檔案/.test(snap.summary) && /0\s*套模板/.test(snap.summary) && snap.rows === 0;
    reloadRounds.push(snap);
    if (!snap.zero) { fail(`S4 第 ${round} 次重載清空結果仍為零`, `store 回魂：${JSON.stringify(snap.counts)}`); break; }
    if (snap.ls.length !== 0) { fail(`S4 第 ${round} 次重載清空結果仍為零`, `quire* localStorage 回魂：${JSON.stringify(snap.ls)}`); break; }
    if (!snap.uiZero) { fail(`S4 第 ${round} 次重載清空結果仍為零`, `UI 未歸零：${JSON.stringify(snap.summary.trim())} rows=${snap.rows}`); break; }
    if (snap.keep !== 'keep-me') { fail(`S4 第 ${round} 次重載清空結果仍為零`, `非 quire 鍵遺失：${JSON.stringify(snap.keep)}`); break; }
    if (round === 2) pass('S4 重載兩次清空結果仍為零（持久且冪等）', '兩次重載後四 store 皆 0、quire* localStorage 0、摘要 0/0、非 quire 鍵保留');
  }
  summary.reloads = reloadRounds;

  const errs = cdp.consoleErrors.slice();
  const exs = cdp.exceptions.slice();
  if (errs.length || exs.length) fail('S5 全程零 console 錯誤與未捕捉例外', `console.error=${JSON.stringify(errs.slice(0, 3))} exception=${JSON.stringify(exs.slice(0, 3))}`);
  else pass('S5 全程零 console 錯誤與未捕捉例外', 'Runtime.consoleAPICalled(error) 與 exceptionThrown 皆 0');
} catch (e) {
  fail('探針執行緒例外', String((e && e.message) || e).slice(0, 300));
}

const red = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(OUT_DIR, 'evidence-storage.json'), JSON.stringify({ lights: results, summary }, null, 2));
console.log(`\n=== v12 storage probe: ${results.length - red}/${results.length} 綠｜證據 ${OUT_DIR}/evidence-storage.json ===`);
server?.kill();
chromeChild.kill();
process.exit(red ? 1 : 0);
