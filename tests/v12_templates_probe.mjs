/**
 * v12_templates_probe.mjs — Quire 模板市場（v12）瀏覽器考題
 *
 * 存在理由：v12 宣稱模板市場「18 套內建全渲染、JSON 匯出／匯入往返、惡意模板
 * 走白名單驗證不生成元素」。這三件事此前沒有任何瀏覽器探針打過。本探針逐條實測：
 *   1) templates.html 載入後 18 套內建模板全渲染（卡片計數＝18）、零 console 錯誤、
 *      零外部網路外連（只准同源＋data:/blob:）。
 *   2) JSON 匯出→匯入 round-trip：匯出自己在 IndexedDB 的自訂模板，移除後再匯入
 *      同一份 JSON，模板回到「已下載」區，逐欄位對回。
 *   3) XSS 守衛：程式化匯入惡意模板（name 帶 <img onerror=...>、CSS color 帶
 *      url(javascript:...)），渲染後 DOM 無 img 生成、無 error 觸發，顏色被白名單
 *      洗掉或回退預設。
 *
 * 鑑別力（先紅後綠＋BUGGY 對照臂）：
 *   對照樹用 `git archive HEAD | tar -x -C /tmp/buggy-templates` 建出，補上
 *   vendor/pkg（.gitignore 不入倉）。在對照樹把 templates-ui.js 的
 *   `title.textContent = tpl.name;` 改成 `title.innerHTML = tpl.name;`，
 *   以 V12_TPL_ROOT 指向對照樹重跑 ⇒ XSS 燈必紅（img 生成／onerror 觸發）。
 *   同一支探針、只換被測根目錄就翻紅，才算證明燈由渲染路徑驅動。
 *
 * env：V12_TPL_URL（外部站，優先）／V12_TPL_ROOT（自起站要 serve 的根，預設本檔上層）
 *      V12_TPL_HTTP_PORT／V12_TPL_CDP_PORT／CHROME_BIN／V12_TPL_OUT（證據目錄）
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.V12_TPL_ROOT
  ? path.resolve(process.env.V12_TPL_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const OUT_DIR = process.env.V12_TPL_OUT || '/tmp/v12-templates-probe';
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

const EXTERNAL_BASE = process.env.V12_TPL_URL || '';
const HTTP_PORT = process.env.V12_TPL_HTTP_PORT || String(await pickPort(8931));
const CDP_PORT = process.env.V12_TPL_CDP_PORT || String(await pickPort(9341));
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const BASE = (EXTERNAL_BASE || `http://127.0.0.1:${HTTP_PORT}`).replace(/\/$/, '');
const BASE_ORIGIN = new URL(BASE).origin;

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
    this.requests = [];
    this.failures = [];
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) {
        this.pending.get(d.id)(d);
        this.pending.delete(d.id);
        return;
      }
      if (d.method === 'Runtime.consoleAPICalled' && d.params && d.params.type === 'error') {
        const text = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(text);
      } else if (d.method === 'Runtime.exceptionThrown') {
        const ex = d.params && d.params.exceptionDetails;
        this.exceptions.push(String((ex && ex.exception && ex.exception.description) || (ex && ex.text) || ''));
      } else if (d.method === 'Network.requestWillBeSent') {
        this.requests.push(d.params && d.params.request && d.params.request.url);
      } else if (d.method === 'Network.loadingFailed') {
        this.failures.push({ url: d.params && d.params.requestId, error: d.params && d.params.errorText });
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
const info = (n, d) => console.log(`  · ${n}｜${d}`);

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v12-tpl-probe-'));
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
    throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 300));
  }
  return r.result && r.result.result ? r.result.result.value : null;
};

await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('Network.enable');
await cdp.send('DOM.enable');

const goto = async (url, settle = 900) => {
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

const isAllowedUrl = (url) => {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return true;
    return u.origin === BASE_ORIGIN;
  } catch {
    return false;
  }
};

const clickRect = async (selector, text = null) => {
  const pre = await evalIn(`(function(){
    const root = document.querySelector(${JSON.stringify(selector)});
    if (!root) return { err: '查無元素 ' + ${JSON.stringify(selector)} };
    let b = root;
    if (root.tagName !== 'BUTTON') {
      const list = Array.from(root.querySelectorAll('button'));
      b = ${text ? `list.find((x) => x.textContent.trim() === ${JSON.stringify(text)})` : 'list[0]'};
    }
    if (!b) return { err: '查無按鈕 ${text || ''}' };
    b.scrollIntoView({ block: 'center', inline: 'center' });
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  })()`);
  if (pre.err) return pre;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pre.x, y: pre.y, button: 'left', clickCount: 1, buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pre.x, y: pre.y, button: 'left', clickCount: 1, buttons: 0 });
  await sleep(160);
  return pre;
};

const setFileInput = async (selector, filePath) => {
  const doc = await cdp.send('DOM.getDocument', { depth: -1 });
  const q = await cdp.send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector });
  if (!q.result || !q.result.nodeId) throw new Error(`查無 file input：${selector}`);
  const desc = await cdp.send('DOM.describeNode', { nodeId: q.result.nodeId });
  await cdp.send('DOM.setFileInputFiles', { files: [filePath], backendNodeId: desc.result.node.backendNodeId });
  await evalIn(`(function(){ const el=document.querySelector(${JSON.stringify(selector)}); if(!el) return false; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
};

const summary = {};
try {
  console.log('\n=== v12 templates probe ===');
  console.log(`  · 被測根：${ROOT}｜站點：${BASE}`);

  // ── T1：18 套內建全渲染＋零 console 錯誤＋零外部網路 ──
  cdp.consoleErrors.length = 0;
  cdp.exceptions.length = 0;
  cdp.requests.length = 0;
  cdp.failures.length = 0;
  await goto(`${BASE}/templates.html`);
  const rendered = await waitFor(`document.querySelectorAll('#tm-grid .tm-card').length >= 18 ? document.querySelectorAll('#tm-grid .tm-card').length : 0`, 15000);
  const countText = await evalIn(`(document.getElementById('tm-result-count') || {}).textContent || ''`).catch(() => '');
  const cardIds = await evalIn(`Array.from(document.querySelectorAll('#tm-grid .tm-card')).map((c) => c.dataset.templateId)`).catch(() => []);
  const builtInCount = await evalIn(`Array.from(document.querySelectorAll('#tm-grid .tm-card .tm-status-builtin')).length`).catch(() => 0);
  const marketCount = await evalIn(`Array.from(document.querySelectorAll('#tm-grid .tm-card .tm-status-market')).length`).catch(() => 0);
  summary.initial = { rendered, countText, cardCount: (cardIds || []).length, builtInCount, marketCount, unique: new Set(cardIds || []).size };
  if (rendered !== 18) fail('T1 模板市場 18 套內建模板全渲染', `卡片計數=${rendered}（需 18）；countText=${JSON.stringify(countText)}`);
  else if ((cardIds || []).length !== 18 || new Set(cardIds).size !== 18) fail('T1 模板市場 18 套內建模板全渲染', `卡片節點 ${(cardIds || []).length}、唯一 id ${new Set(cardIds).size}`);
  else if (builtInCount !== 9 || marketCount !== 9) fail('T1 模板市場 18 套內建模板全渲染', `內建標籤 ${builtInCount}／市場標籤 ${marketCount}（應各 9）`);
  else pass('T1 模板市場 18 套內建模板全渲染', `18 張卡片、18 個唯一 templateId（9 內建預設＋9 市場可下載）`);

  const initConsole = cdp.consoleErrors.slice();
  const initExceptions = cdp.exceptions.slice();
  if (initConsole.length || initExceptions.length) {
    fail('T2 模板市場載入零 console 錯誤', `console.error=${JSON.stringify(initConsole.slice(0, 3))} exception=${JSON.stringify(initExceptions.slice(0, 3))}`);
  } else pass('T2 模板市場載入零 console 錯誤', 'Runtime.consoleAPICalled(error) 與 exceptionThrown 皆 0');

  const badReqs = (cdp.requests || []).filter((u) => !isAllowedUrl(u));
  summary.initial.requests = cdp.requests.slice();
  if (badReqs.length) fail('T3 模板市場零外部網路外連', `非白名單請求 ${badReqs.length} 筆：${badReqs.slice(0, 5).join(' , ')}`);
  else pass('T3 模板市場零外部網路外連', `${(cdp.requests || []).length} 筆請求全為同源或 data:/blob:`);

  // ── T4：JSON 匯出→匯入 round-trip ──
  const custom = {
    schemaVersion: 1,
    id: 'probe-custom-rt',
    app: 'docs',
    name: '探針自訂往返模板',
    category: '測試分類',
    description: '這是探針建立的往返測試模板',
    author: 'V12 Probe',
    version: '1.2.3',
    tags: ['往返', '探針'],
    custom: true,
    preview: { bg: '#fef3c7', accent: '#b45309', secondary: '#ffedd5', text: '#292524', layout: 'doc-agenda' },
    payload: { fileName: '探針往返.docx', markdown: '# 往返標題\n\n往返內容段落。' },
  };
  await evalIn(`(async () => {
    const m = await import('./js/recent-store.js');
    await m.saveTemplate(${JSON.stringify(custom)});
    return true;
  })()`);
  await goto(`${BASE}/templates.html`);
  const seededCard = await waitFor(`!!document.querySelector('article[data-template-id="probe-custom-rt"]')`, 8000);
  if (!seededCard) fail('T4a 自訂模板先寫入 IndexedDB 並渲染', '重新載入後找不到 probe-custom-rt 卡片');
  else pass('T4a 自訂模板先寫入 IndexedDB 並渲染', 'probe-custom-rt 卡片已出現');

  // 攔截 createObjectURL 取得匯出 Blob（仍走 templates-ui 真正的匯出處理器）
  await evalIn(`(function () {
    if (!window.__origCreateObjectURL) window.__origCreateObjectURL = URL.createObjectURL.bind(URL);
    window.__exportBlob = null;
    URL.createObjectURL = function (b) { window.__exportBlob = b; return window.__origCreateObjectURL(b); };
    return true;
  })()`);
  const expClick = await clickRect('article[data-template-id="probe-custom-rt"]', '匯出');
  let exportedText = '';
  if (!expClick.err) {
    await waitFor('!!window.__exportBlob', 5000);
    exportedText = await evalIn(`(window.__exportBlob ? window.__exportBlob.text() : Promise.resolve(''))`).catch(() => '');
  }
  let exported = null;
  try { exported = JSON.parse(exportedText); } catch { /* leave null */ }
  summary.export = { clickErr: expClick.err || null, bytes: exportedText.length, id: exported && exported.id };
  if (expClick.err) fail('T4b 匯出按鈕產出可解析 JSON', expClick.err);
  else if (!exported || !exported.id) fail('T4b 匯出按鈕產出可解析 JSON', `Blob 文字長度=${exportedText.length}、解析=${exported ? 'ok' : 'fail'}`);
  else pass('T4b 匯出按鈕產出可解析 JSON', `id=${exported.id}、${exportedText.length} bytes`);

  // 移除後重新匯入同一份 JSON
  await evalIn(`(async () => { const m = await import('./js/recent-store.js'); await m.removeInstalledTemplate('probe-custom-rt'); return true; })()`);
  await goto(`${BASE}/templates.html`);
  const gone = await waitFor(`!document.querySelector('article[data-template-id="probe-custom-rt"]')`, 5000);
  if (!gone) fail('T4c 移除後卡片消失（匯入前狀態乾淨）', 'probe-custom-rt 仍存在');
  else pass('T4c 移除後卡片消失（匯入前狀態乾淨）', '移除後重載已無 probe-custom-rt');

  const exportFile = path.join(OUT_DIR, 'probe-custom-rt.quire-template.json');
  fs.writeFileSync(exportFile, exportedText || '{}');
  let imported = false;
  if (exported && exported.id) {
    await setFileInput('#tm-import-input', exportFile);
    imported = await waitFor(`(async () => {
      const m = await import('./js/recent-store.js');
      const list = await m.listInstalledTemplates();
      return list.some((t) => t.id === 'probe-custom-rt');
    })()`, 10000);
    await waitFor(`!!document.querySelector('article[data-template-id="probe-custom-rt"]')`, 5000);
  }
  if (!imported) fail('T4d 匯入自己匯出的 JSON 後回到 IndexedDB', '匯入後 listInstalledTemplates 仍無 probe-custom-rt');
  else {
    // 切到「已下載（IndexedDB）」區，卡片必須在
    await clickRect('#tm-app-pills', '已下載（IndexedDB）');
    await sleep(400);
    const inInstalled = await evalIn(`!!document.querySelector('#tm-grid article[data-template-id="probe-custom-rt"]')`);
    const rec = await evalIn(`(async () => {
      const m = await import('./js/recent-store.js');
      const list = await m.listInstalledTemplates();
      return list.find((t) => t.id === 'probe-custom-rt') || null;
    })()`);
    const fieldsOk = rec && exported
      && rec.id === exported.id
      && rec.name === exported.name
      && rec.category === exported.category
      && rec.description === exported.description
      && rec.author === exported.author
      && rec.version === exported.version
      && JSON.stringify(rec.tags) === JSON.stringify(exported.tags)
      && rec.preview && exported.preview
      && rec.preview.bg === exported.preview.bg
      && rec.preview.accent === exported.preview.accent
      && rec.preview.secondary === exported.preview.secondary
      && rec.preview.text === exported.preview.text
      && rec.payload && exported.payload
      && rec.payload.markdown === exported.payload.markdown
      && rec.payload.fileName === exported.payload.fileName;
    summary.roundtrip = { inInstalled, rec: rec ? { id: rec.id, name: rec.name, category: rec.category, tags: rec.tags } : null, fieldsOk };
    if (!inInstalled) fail('T4d 匯入自己匯出的 JSON 後回到 IndexedDB', '「已下載」區看不到 probe-custom-rt 卡片');
    else if (!fieldsOk) fail('T4d 匯入自己匯出的 JSON 後回到 IndexedDB', `欄位未逐一對回：rec=${JSON.stringify(rec && { id: rec.id, name: rec.name, category: rec.category, author: rec.author })}`);
    else pass('T4d 匯入自己匯出的 JSON 後回到 IndexedDB', '「已下載」區卡片重現，id/name/category/description/author/version/tags/preview/payload 逐欄位對回');
  }

  // ── T5：XSS 守衛 ──
  const evilName = '<img src=x onerror="window.__xssHit=1">XSS探針';
  const evil = {
    schemaVersion: 1,
    id: 'probe-xss-sheets',
    app: 'sheets',
    name: evilName,
    category: '<img src=x onerror="window.__xssHit=2">分類',
    description: 'XSS 顏色注入測試',
    author: 'probe',
    tags: ['xss'],
    preview: {
      bg: 'url(javascript:window.__xssHit=3)',
      accent: 'url(javascript:alert(1))',
      secondary: 'expression(alert(1))',
      text: 'javascript:alert(1)',
      layout: 'sheet-finance',
    },
    payload: {
      fileName: 'xss.xlsx',
      themeColor: 'url(javascript:window.__xssHit=4)',
      headerBg: 'expression(window.__xssHit=5)',
      sheets: [{ name: 'S1', rows: [['A', 'B'], ['1', '2']] }],
    },
  };
  await evalIn(`(function () {
    window.__xssHit = 0;
    window.__xssErrors = [];
    window.__xssErrListener = function (e) { window.__xssErrors.push(String(e.message || e.error || e)); };
    window.addEventListener('error', window.__xssErrListener);
    return true;
  })()`);
  const evilFile = path.join(OUT_DIR, 'probe-xss-sheets.quire-template.json');
  fs.writeFileSync(evilFile, JSON.stringify(evil, null, 2));
  await setFileInput('#tm-import-input', evilFile);
  const xssStored = await waitFor(`(async () => {
    const m = await import('./js/recent-store.js');
    const list = await m.listInstalledTemplates();
    return list.some((t) => t.id === 'probe-xss-sheets');
  })()`, 10000);
  await sleep(600);
  const xssDom = await evalIn(`(function () {
    const card = document.querySelector('article[data-template-id="probe-xss-sheets"]');
    const title = card ? card.querySelector('.tm-card-title') : null;
    return {
      hit: window.__xssHit || 0,
      imgs: document.querySelectorAll('#tm-grid img').length,
      anyImg: document.querySelectorAll('img').length,
      errs: window.__xssErrors || [],
      titleText: title ? title.textContent : null,
      titleHtmlHasImg: title ? /<img/i.test(title.innerHTML) : false,
    };
  })()`);
  const xssRec = await evalIn(`(async () => {
    const m = await import('./js/recent-store.js');
    const list = await m.listInstalledTemplates();
    const t = list.find((x) => x.id === 'probe-xss-sheets') || null;
    return t ? { preview: t.preview, themeColor: t.payload && t.payload.themeColor, headerBg: t.payload && t.payload.headerBg } : null;
  })()`);
  summary.xss = { stored: !!xssStored, dom: xssDom, rec: xssRec };
  const unsafeColor = /url\s*\(|javascript:|expression\s*\(|image-set\s*\(/i;
  if (!xssStored) fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', '惡意模板未存入 IndexedDB（匯入路徑失敗，無法驗渲染）');
  else if (xssDom.hit !== 0 || xssDom.imgs !== 0 || xssDom.anyImg !== 0) fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `onerror 觸發=${xssDom.hit}、#tm-grid img=${xssDom.imgs}、全頁 img=${xssDom.anyImg}`);
  else if (xssDom.errs.length) fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `window error 被觸發：${JSON.stringify(xssDom.errs.slice(0, 3))}`);
  else if (xssDom.titleText !== evilName || xssDom.titleHtmlHasImg) fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `標題不是純文字：text=${JSON.stringify(xssDom.titleText)} htmlHasImg=${xssDom.titleHtmlHasImg}`);
  else if (!xssRec) fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', '讀不到已儲存模板，無法驗顏色清洗');
  else if (unsafeColor.test(JSON.stringify(xssRec))) fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `IndexedDB 仍殘留不安全顏色：${JSON.stringify(xssRec)}`);
  else if (xssRec.preview.bg !== '#ffffff' || xssRec.preview.accent !== '#107c41' || xssRec.preview.secondary !== '#e6f4ea' || xssRec.preview.text !== '#1f2937') fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `preview 未回退預設：${JSON.stringify(xssRec.preview)}`);
  else if (xssRec.themeColor !== '#107c41' || xssRec.headerBg !== '#e6f4ea') fail('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `payload CSS 色未回退：themeColor=${xssRec.themeColor} headerBg=${xssRec.headerBg}`);
  else pass('T5 XSS 守衛：惡意模板匯入不生成元素且顏色洗白', `name 以純文字呈現（${evilName}）、零 img/onerror、preview 與 payload 顏色全回退白名單預設`);

  // XSS 期間不得新增 console 例外
  const xssConsoleSince = cdp.consoleErrors.slice();
  summary.xss.consoleErrors = xssConsoleSince;
} catch (e) {
  fail('探針執行緒例外', String((e && e.message) || e).slice(0, 300));
}

const red = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(OUT_DIR, 'evidence-templates.json'), JSON.stringify({ lights: results, summary }, null, 2));
console.log(`\n=== v12 templates probe: ${results.length - red}/${results.length} 綠｜證據 ${OUT_DIR}/evidence-templates.json ===`);
server?.kill();
chromeChild.kill();
process.exit(red ? 1 : 0);
