/**
 * v12_embed_probe.mjs — Quire 嵌入協定（v12）瀏覽器考題
 *
 * 存在理由：v12 新增可嵌入編輯器 <quire-docs-editor>（iframe＋postMessage 協定）。
 * 宣稱：宿主可 loadFile／getState／exportFile／loadTemplate；iframe 來源必須是明確
 * http(s) origin 且在白名單內；非白名單來源的 postMessage 一律丟棄；取不到已驗證
 * 宿主 origin 時回安全錯誤，絕不降級成 '*' targetOrigin。這條協定此前沒有瀏覽器
 * 探針守。本探針實測：
 *   E1 真實 embed-demo 頁：等 iframe 就緒 → loadFile 空白 DOCX → getState 檔名更新
 *      → exportFile 回傳可辨識的 DOCX（PK 開頭、byteLength 相符）→ loadTemplate
 *      切換模板成功。
 *   E2 偽造來源：從宿主以 source=parent、origin=別埠 合成 message（等同跨站宿主
 *      對 iframe 下指令），iframe 必須回 UNTRUSTED_REQUEST_ORIGIN 且檔案不被載入。
 *   E3 無 referrer 時不得用 '*'：另開 referrerpolicy=no-referrer 的 word.html iframe，
 *      攔截其 parent.postMessage，所有 targetOrigin 必須是明確頁面 origin，不得為
 *      '*'；再用 tests/v12_embed_fixture.html（白名單兩個外部 origin、無 referrer）
 *      驗證取不到合法宿主 origin 時 emit 回 NO_VERIFIED_HOST_ORIGIN 且零 postMessage。
 *
 * 鑑別力（先紅後綠＋BUGGY 對照臂）：
 *   對照樹 `git archive HEAD | tar -x -C /tmp/buggy-embed`，補 vendor/pkg，把
 *   quire-embed-bridge.js 的來源檢查改成恆真（`if (!reqOrigin || !allowedSet.has(reqOrigin))`
 *   → `if (false)`）。以 V12_EMBED_ROOT 指向對照樹重跑 ⇒ E2 必紅（偽造指令被執行、
 *   檔案被載入）。同一支探針只換被測根目錄就翻紅，證明燈由來源驗證驅動。
 *
 * env：V12_EMBED_URL／V12_EMBED_ROOT／V12_EMBED_HTTP_PORT／V12_EMBED_CDP_PORT／
 *      CHROME_BIN／V12_EMBED_OUT
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.V12_EMBED_ROOT
  ? path.resolve(process.env.V12_EMBED_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const OUT_DIR = process.env.V12_EMBED_OUT || '/tmp/v12-embed-probe';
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

const EXTERNAL_BASE = process.env.V12_EMBED_URL || '';
const HTTP_PORT = process.env.V12_EMBED_HTTP_PORT || String(await pickPort(8981));
const CDP_PORT = process.env.V12_EMBED_CDP_PORT || String(await pickPort(9381));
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
      }, 30000);
    });
  }
}

const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v12-embed-probe-'));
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
    throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 300) + ' ｜EXPR: ' + String(expr).slice(0, 300));
  }
  return r.result && r.result.result ? r.result.result.value : null;
};

await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('DOM.enable');

const goto = async (url, settle = 1200) => {
  await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 80; i++) {
    if (await evalIn('document.readyState') === 'complete') break;
    await sleep(200);
  }
  await sleep(settle);
};

const waitFor = async (expr, timeoutMs = 15000, step = 250) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await evalIn(expr).catch(() => null);
    if (v) return v;
    await sleep(step);
  }
  return null;
};

const summary = {};
try {
  console.log('\n=== v12 embed probe ===');
  console.log(`  · 被測根：${ROOT}｜站點：${BASE}`);

  await goto(`${BASE}/embed-demo.html`, 1500);
  const ready = await waitFor(`(function () {
    const el = document.getElementById('demo-editor');
    const iframe = el && el.querySelector('iframe');
    const w = iframe && iframe.contentWindow;
    return !!(el && el._bridgeReady === true && w && w.QWordShell);
  })()`, 25000);
  const boot = await evalIn(`(function () {
    const el = document.getElementById('demo-editor');
    const iframe = el && el.querySelector('iframe');
    const w = iframe && iframe.contentWindow;
    return {
      defined: !!(window.customElements && customElements.get('quire-docs-editor')),
      hasIframe: !!iframe,
      src: iframe ? iframe.getAttribute('src') : null,
      sandbox: iframe ? iframe.getAttribute('sandbox') : null,
      bridgeReady: !!(el && el._bridgeReady),
      childShell: !!(w && w.QWordShell),
    };
  })()`);
  summary.boot = boot;
  if (!ready) {
    fail('E0 嵌入元件掛載：chunked iframe 就緒', `boot=${JSON.stringify(boot)}`);
    throw new Error('嵌入編輯器未就緒，後續無法測');
  }
  const srcOk = boot.src && boot.src.includes('word.html') && boot.src.includes('embed=1');
  if (!boot.defined || !boot.hasIframe || !srcOk) fail('E0 嵌入元件掛載：chunked iframe 就緒', `boot=${JSON.stringify(boot)}`);
  else pass('E0 嵌入元件掛載：chunked iframe 就緒', `src=${boot.src}、sandbox="${boot.sandbox}"、bridge 就緒、子頁 QWordShell 可用`);

  // ── E1：loadFile → getState → exportFile → loadTemplate 往返 ──
  const e1 = await evalIn(`(async () => {
    const el = document.getElementById('demo-editor');
    const iframe = el.querySelector('iframe');
    const w = iframe.contentWindow;
    const beforeState = await el.getState();
    const beforeName = w.QWordShell.adapter.fileName || '';
    const mod = await import('./js/engine-adapter.js');
    const blank = mod.getBlankDocxBytes();
    const loadRes = await el.loadFile(blank, '探針載入.docx');
    const afterState = await el.getState();
    const out = await el.exportFile();
    const u8 = out && out.bytes ? (out.bytes instanceof Uint8Array ? out.bytes : new Uint8Array(out.bytes)) : new Uint8Array(0);
    const exportedName = out ? out.fileName : '';
    const mime = out ? out.mimeType : '';
    const tplRes = await el.loadTemplate('docs-meeting-minutes');
    const tplState = await el.getState();
    return {
      beforeState, beforeName,
      loadRes: loadRes ? { fileName: loadRes.fileName, byteLength: loadRes.byteLength, app: loadRes.app } : null,
      afterState,
      export: { fileName: exportedName, mimeType: mime, byteLength: u8.length, pk: u8.length > 2 && u8[0] === 0x50 && u8[1] === 0x4b },
      tplRes: tplRes ? { fileName: tplRes.fileName, templateId: tplRes.templateId } : null,
      tplState,
      childName: w.QWordShell.adapter.fileName || '',
    };
  })()`);
  summary.e1 = e1;
  const loadOk = e1 && e1.loadRes && e1.loadRes.fileName === '探針載入.docx' && e1.loadRes.byteLength > 500;
  const stateOk = e1 && e1.afterState && String(e1.afterState.fileName || '').includes('探針載入.docx');
  const exportOk = e1 && e1.export && e1.export.pk && e1.export.byteLength > 500
    && /wordprocessingml\.document/.test(e1.export.mimeType || '')
    && String(e1.export.fileName || '').includes('探針載入.docx')
    && e1.export.byteLength === e1.loadRes.byteLength;
  const tplOk = e1 && e1.tplRes && e1.tplRes.templateId === 'docs-meeting-minutes' && e1.tplRes.fileName
    && String(e1.tplState.fileName || '').length > 0;
  if (!loadOk) fail('E1a loadFile 回傳檔名與位元組長度', JSON.stringify(e1 && e1.loadRes));
  else pass('E1a loadFile 回傳檔名與位元組長度', `fileName=${e1.loadRes.fileName}、${e1.loadRes.byteLength} bytes`);
  if (!stateOk) fail('E1b getState 反映新載入檔名', JSON.stringify(e1 && e1.afterState));
  else pass('E1b getState 反映新載入檔名', `fileName=${JSON.stringify(e1.afterState.fileName)}、dirty=${e1.afterState.dirty}`);
  if (!exportOk) fail('E1c exportFile 回傳 PK 開頭 DOCX 且與載入長度一致', JSON.stringify(e1 && e1.export));
  else pass('E1c exportFile 回傳 PK 開頭 DOCX 且與載入長度一致', `PK=${e1.export.pk}、${e1.export.byteLength} bytes、mime=${e1.export.mimeType}`);
  if (!tplOk) fail('E1d loadTemplate 切換模板成功', JSON.stringify(e1 && { tplRes: e1.tplRes, tplState: e1.tplState }));
  else pass('E1d loadTemplate 切換模板成功', `templateId=${e1.tplRes.templateId}、fileName=${e1.tplRes.fileName}`);

  // ── E2：偽造別埠來源的 postMessage 必須被丟棄 ──
  const e2 = await evalIn(`(async () => {
    const el = document.getElementById('demo-editor');
    const iframe = el.querySelector('iframe');
    const w = iframe.contentWindow;
    w.__forgeSecurity = null;
    w.addEventListener('quire-embed-security-error', (ev) => { w.__forgeSecurity = ev.detail; });
    const before = w.QWordShell.adapter.fileName || '';
    const mod = await import('./js/engine-adapter.js');
    const blank = mod.getBlankDocxBytes();
    const data = {
      protocol: 'quire-embed/v1',
      type: 'quire:loadFile',
      requestId: 'forge-from-other-port',
      payload: { bytes: Array.from(blank), fileName: '偽造載入.docx' },
    };
    const ev = new w.MessageEvent('message', {
      data,
      origin: 'http://127.0.0.1:65001',
      source: window,
    });
    w.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 1400));
    return {
      before,
      after: w.QWordShell.adapter.fileName || '',
      security: w.__forgeSecurity,
    };
  })()`);
  summary.e2 = e2;
  const forgedRejected = e2 && e2.security && e2.security.code === 'UNTRUSTED_REQUEST_ORIGIN';
  const notLoaded = e2 && e2.after === e2.before && e2.after !== '偽造載入.docx';
  if (!notLoaded) fail('E2 別埠偽造 postMessage 被丟棄並回安全錯誤', `偽造指令被執行、檔案被載入：before=${JSON.stringify(e2 && e2.before)} after=${JSON.stringify(e2 && e2.after)}`);
  else if (!forgedRejected) fail('E2 別埠偽造 postMessage 被丟棄並回安全錯誤', `security=${JSON.stringify(e2 && e2.security)}`);
  else pass('E2 別埠偽造 postMessage 被丟棄並回安全錯誤', `code=${e2.security.code}、檔名未變（${JSON.stringify(e2.after)}）`);

  // ── E3a：no-referrer iframe 的 postMessage targetOrigin 必為明確 origin，不得 '*' ──
  await evalIn(`(function () {
    window.__embedPostTargets = [];
    if (!window.__origPostMessage) window.__origPostMessage = window.postMessage.bind(window);
    window.postMessage = function (msg, targetOrigin, transfer) {
      if (msg && msg.protocol === 'quire-embed/v1') {
        window.__embedPostTargets.push({ targetOrigin: String(targetOrigin), type: msg.type || '', event: msg.event || '' });
      }
      return window.__origPostMessage(msg, targetOrigin, transfer);
    };
    return true;
  })()`);
  const nr = await evalIn(`(async () => {
    const f = document.createElement('iframe');
    f.id = 'v12-noreferrer-frame';
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.style.cssText = 'width:1px;height:1px;border:0;position:absolute;left:-9999px;';
    f.src = './word.html?embed=1';
    document.body.appendChild(f);
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      if (document.getElementById('v12-noreferrer-frame')?.contentWindow?.QWordShell) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    await new Promise((r) => setTimeout(r, 1500));
    const w = f.contentWindow;
    return {
      shell: !!(w && w.QWordShell),
      referrer: w ? w.document.referrer : null,
      targets: window.__embedPostTargets.slice(),
    };
  })()`);
  summary.e3a = nr;
  const targets = (nr && nr.targets) || [];
  const hasEvent = targets.some((t) => t.type === 'quire:event');
  const allExplicit = targets.length > 0
    && targets.every((t) => t.targetOrigin !== '*' && t.targetOrigin !== 'null' && t.targetOrigin !== 'undefined')
    && targets.every((t) => t.targetOrigin === BASE_ORIGIN);
  if (!nr || !nr.shell) fail('E3a no-referrer iframe 送出事件仍用明確 origin（非 *）', `子頁未就緒：${JSON.stringify(nr)}`);
  else if (!hasEvent) fail('E3a no-referrer iframe 送出事件仍用明確 origin（非 *）', `未攔到任何 quire:event postMessage：${JSON.stringify(targets.slice(0, 6))}`);
  else if (!allExplicit) fail('E3a no-referrer iframe 送出事件仍用明確 origin（非 *）', `targetOrigin 非明確頁面 origin：${JSON.stringify(targets.slice(0, 8))}`);
  else pass('E3a no-referrer iframe 送出事件仍用明確 origin（非 *）', `${targets.length} 次 postMessage 全指向 ${BASE_ORIGIN}，referrer=${JSON.stringify(nr.referrer)}`);

  // ── E3b：取不到合法宿主 origin → 安全錯誤、零 postMessage（不降級 '*'） ──
  const fx = await evalIn(`(async () => {
    window.__embedPostTargets = [];
    const f = document.createElement('iframe');
    f.id = 'v12-fixture-frame';
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.style.cssText = 'width:1px;height:1px;border:0;position:absolute;left:-9999px;';
    f.src = './tests/v12_embed_fixture.html';
    document.body.appendChild(f);
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      const w = f.contentWindow;
      if (w && w.__fixtureResult) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const w = f.contentWindow;
    return {
      result: w ? w.__fixtureResult || null : null,
      targets: window.__embedPostTargets.slice(),
    };
  })()`);
  summary.e3b = fx;
  const res = fx && fx.result;
  const codeOk = res && Array.isArray(res.errs) && res.errs.some((e) => e && e.code === 'NO_VERIFIED_HOST_ORIGIN');
  const noSend = fx && Array.isArray(fx.targets) && fx.targets.length === 0;
  if (!res) fail('E3b 無合法宿主 origin 時回安全錯誤且零 postMessage', `對照頁無結果：${JSON.stringify(fx)}`);
  else if (res.emitted !== false) fail('E3b 無合法宿主 origin 時回安全錯誤且零 postMessage', `emit 竟回 true：${JSON.stringify(res)}`);
  else if (!codeOk) fail('E3b 無合法宿主 origin 時回安全錯誤且零 postMessage', `錯誤碼不符：${JSON.stringify(res.errs)}`);
  else if (!noSend) fail('E3b 無合法宿主 origin 時回安全錯誤且零 postMessage', `仍送出 ${fx.targets.length} 次：${JSON.stringify(fx.targets.slice(0, 4))}`);
  else pass('E3b 無合法宿主 origin 時回安全錯誤且零 postMessage', `referrer=${JSON.stringify(res.referrer)}、NO_VERIFIED_HOST_ORIGIN、零送出（未退用 *）`);

  // ── E4：E1 正常往返期間不得有未捕捉例外（E2/E3 的安全錯誤是預期 console.error） ──
  const exs = cdp.exceptions.slice();
  if (exs.length) fail('E4 嵌入往返期間零未捕捉例外', `exception=${JSON.stringify(exs.slice(0, 3))}`);
  else pass('E4 嵌入往返期間零未捕捉例外', 'Runtime.exceptionThrown 為 0（安全攔截走事件，非例外）');
} catch (e) {
  fail('探針執行緒例外', String((e && e.message) || e).slice(0, 400));
}

const red = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(OUT_DIR, 'evidence-embed.json'), JSON.stringify({ lights: results, summary }, null, 2));
console.log(`\n=== v12 embed probe: ${results.length - red}/${results.length} 綠｜證據 ${OUT_DIR}/evidence-embed.json ===`);
server?.kill();
chromeChild.kill();
process.exit(red ? 1 : 0);
