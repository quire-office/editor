/**
 * v12_visual_qc_probe.mjs — V12④ 目視 QC：templates.html／embed-demo.html 雙態截圖
 *
 * 存在理由：卡面第 3 條要求「390×844＋1280×800 雙態截圖（手機態不得出現橫向溢出）」。
 * 截圖给人看，溢出由機械判：documentElement.scrollWidth > innerWidth 即紅，
 * 並列出撐寬的兇手元素（選擇器＋寬度），紅燈才有修復指向性。
 *
 * env：V12_QC_URL（外部站，優先）／V12_QC_ROOT（自起站根，預設本檔上層）
 *      V12_QC_HTTP_PORT／V12_QC_CDP_PORT／CHROME_BIN／V12_QC_OUT（證據目錄）
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.V12_QC_ROOT
  ? path.resolve(process.env.V12_QC_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const OUT_DIR = process.env.V12_QC_OUT || '/tmp/v12-visual-qc';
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
  for (let p = start; p < start + 80; p += 10) if (await portFree(p)) return p;
  throw new Error(`找不到可用埠（從 ${start} 起）`);
}

const EXTERNAL_BASE = process.env.V12_QC_URL || '';
const HTTP_PORT = Number(process.env.V12_QC_HTTP_PORT || await pickPort(8971));
const CDP_PORT = Number(process.env.V12_QC_CDP_PORT || await pickPort(9381));
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const BASE = (EXTERNAL_BASE || `http://127.0.0.1:${HTTP_PORT}`).replace(/\/$/, '');

// 自起站必須 serve 本樹（防外部站冒充假綠：比照自起站三道閘精神）
let httpChild = null;
let fingerprint = null;
if (!EXTERNAL_BASE) {
  httpChild = spawn('python3', ['-m', 'http.server', String(HTTP_PORT), '--bind', '127.0.0.1'], {
    cwd: ROOT, stdio: 'ignore', detached: true,
  });
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      const r = await fetch(`${BASE}/templates.html`);
      if (r.ok) break;
    } catch {}
  }
  const served = await (await fetch(`${BASE}/templates.html`)).text();
  const local = fs.readFileSync(path.join(ROOT, 'templates.html'), 'utf8');
  if (served !== local) {
    console.error('❌ 自起站內容指紋 != 本樹 templates.html（站不是本樹起的，拒絕跑）');
    process.exit(1);
  }
  fingerprint = 'serve==本樹(templates.html)';
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, (d) => (d.error ? reject(new Error(`${method}：${JSON.stringify(d.error)}`)) : resolve(d.result)));
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) throw new Error(`頁面例外：${r.exceptionDetails.text}`);
    return r?.result?.value;
  }
}

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v12-qc-cdp-'));
const chromeChild = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage',
  '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });
const cleanup = () => {
  if (httpChild) { try { process.kill(-httpChild.pid, 'SIGKILL'); } catch {} }
  try { chromeChild.kill('SIGKILL'); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);

let cdp = null;
for (let i = 0; i < 45 && !cdp; i++) {
  await sleep(400);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const page = list.find((t) => t.type === 'page') || list[0];
    if (!page) continue;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    cdp = await new Promise((res, rej) => {
      ws.addEventListener('open', () => res(new CDP(ws)));
      ws.addEventListener('error', () => rej(new Error('CDP WS 連線失敗')));
      setTimeout(() => rej(new Error('CDP WS 逾時')), 6000);
    });
  } catch {}
}
if (!cdp) { console.error('❌ 連不上 CDP'); process.exit(1); }
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');

const PAGES = [
  ['templates.html', `${BASE}/templates.html`],
  ['embed-demo.html', `${BASE}/embed-demo.html`],
];
const VIEWPORTS = [
  ['mobile-390x844', 390, 844],
  ['desktop-1280x800', 1280, 800],
];

let RED = 0;
const rows = [];
for (const [name, url] of PAGES) {
  for (const [vlabel, w, h] of VIEWPORTS) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 500 });
    await cdp.send('Page.navigate', { url });
    await sleep(2500);
    const errs = [];
    // 判準基準＝**要求的**視埠寬，不是 window.innerWidth：手機模擬下內容橫向溢出時
    // Chrome 會自動把佈局視埠撐寬（實錄 390→398），拿 innerWidth 當基準會把溢出
    // 量成 0＝假綠（本探針首輪實測 templates.html 手機態就是這樣混過去的）。
    const info = await cdp.eval(`(() => {
      const de = document.documentElement;
      const REQUESTED = ${w};
      const overflow = de.scrollWidth - REQUESTED;
      const culprits = [];
      if (overflow > 1) {
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.right > REQUESTED + 1 && r.width > 24) {
            const cls = (el.className && typeof el.className === 'string') ? '.' + el.className.trim().split(/\\s+/).slice(0,2).join('.') : '';
            culprits.push(\`\${el.tagName.toLowerCase()}\${el.id ? '#'+el.id : ''}\${cls} w=\${Math.round(r.width)} right=\${Math.round(r.right)}\`);
            if (culprits.length >= 8) break;
          }
        }
      }
      return { scrollW: de.scrollWidth, innerW: window.innerWidth, requested: REQUESTED, overflow, culprits,
               title: document.title, bodyKids: document.body ? document.body.children.length : 0 };
    })()`);
    const shot = path.join(OUT_DIR, `${name}-${vlabel}.png`);
    const shotRes = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(shot, Buffer.from(shotRes.data, 'base64'));
    // 手機態不得橫向溢出；桌面態一併記錄（溢出也算紅——雙態都該乾淨）
    const ok = info.overflow <= 1;
    if (!ok) RED++;
    rows.push({ page: name, view: vlabel, ...info, shot, ok });
    console.log(`${ok ? '✓' : '✗'} ${name} @${vlabel}：scrollWidth=${info.scrollW} 要求視埠=${info.requested}（innerWidth=${info.innerW}） 溢出=${info.overflow}px ${ok ? '' : '｜兇手：' + info.culprits.join('、')}`);
    console.log(`  截圖：${shot}`);
  }
}
console.log('============================================================');
console.log(`指紋：${fingerprint || '外部站（V12_QC_URL）'}`);
console.log(RED === 0 ? `目視 QC：PASS（4 態全綠，截圖 4 張於 ${OUT_DIR}）` : `目視 QC：FAIL（${RED} 態橫向溢出）`);
process.exit(RED === 0 ? 0 : 1);
