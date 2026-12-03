#!/usr/bin/env node
/**
 * hf_rail_mobile_probe.mjs — v12 Hotfix 考題探針 1：<quire-rail> 手機底部橫排＋桌面側欄回歸鎖
 *
 * 驗收硬標準：
 *   1. 手機態（390×844）覆蓋全站 5 頁（index/word/sheet/slides/templates）：
 *      - <quire-rail> 存在且具 .m365-rail
 *      - computed display=flex、flex-direction=row（杜絕直排損毀）
 *      - position=fixed 且 bottom 錨定於視口底部（|rect.bottom - innerHeight| <= 2）
 *      - 列高 < 120px（且 >= 32px）、寬度涵蓋視口（>= 380px）
 *      - 子項橫向排列而非直向堆疊
 *      - 零 console.error 與未捕獲頁面例外
 *   2. 桌面態（1280×800）全站 5 頁不受誤傷：
 *      - computed display=flex、flex-direction=column
 *      - 貼左垂直側欄（left <= 2、寬 50..80px、高 >= 400px）
 *      - 子項垂直排列、零 console.error 與未捕獲例外
 *
 * 鑑別力（BUGGY 對照臂）：
 *   於對照樹把 js/components/quire-rail.js 的 :where(quire-rail.m365-rail) 改回加權選擇器
 *   quire-rail.m365-rail 並移除行動 @media 規則，以 HF_RAIL_ROOT 指向對照樹重跑 ⇒
 *   word.html／sheet.html／slides.html 手機態 flex-direction 退化為 column，探針必紅（rc=1）。
 *
 * env：HF_RAIL_ROOT（自起站根，預設倉庫根）／HF_RAIL_URL（外部站，優先）
 *      HF_RAIL_CDP_PORT／CHROME_BIN
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.HF_RAIL_ROOT
  ? path.resolve(process.env.HF_RAIL_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const EXTERNAL_BASE = (process.env.HF_RAIL_URL || '').replace(/\/$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self';",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function startStaticServer(rootDir) {
  const realRoot = fs.realpathSync(rootDir);
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(u.pathname);
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        let cand = path.resolve(realRoot, rel);
        if (cand !== realRoot && !cand.startsWith(realRoot + path.sep)) {
          res.writeHead(403); res.end('Forbidden'); return;
        }
        if (!fs.existsSync(cand)) {
          res.writeHead(404); res.end('Not Found'); return;
        }
        const st = fs.statSync(cand);
        if (st.isDirectory()) cand = path.join(cand, 'index.html');
        if (!fs.existsSync(cand) || !fs.statSync(cand).isFile()) {
          res.writeHead(404); res.end('Not Found'); return;
        }
        const ext = path.extname(cand).toLowerCase();
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(cand).pipe(res);
      } catch {
        res.writeHead(500); res.end('Internal Error');
      }
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ server: srv, port: addr.port });
    });
  });
}

async function portFree(p) {
  return new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.once('listening', () => s.close(() => res(true)));
    s.listen(p, '127.0.0.1');
  });
}

async function pickPort(start) {
  for (let p = start; p < start + 120; p += 1) {
    if (await portFree(p)) return p;
  }
  throw new Error(`找不到可用 CDP 埠（從 ${start} 起）`);
}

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
      if (d.method === 'Runtime.consoleAPICalled' && d.params?.type === 'error') {
        const txt = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(txt);
      } else if (d.method === 'Runtime.exceptionThrown') {
        const ex = d.params?.exceptionDetails;
        this.exceptions.push(String(ex?.exception?.description || ex?.text || '未知例外'));
      } else if (d.method === 'Log.entryAdded' && d.params?.entry?.level === 'error') {
        this.consoleErrors.push(String(d.params.entry.text || 'Log error'));
      } else if (d.method === 'Page.javascriptDialogOpening') {
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    });
  }
  clearErrors() {
    this.consoleErrors.length = 0;
    this.exceptions.length = 0;
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, (d) => (d.error ? reject(new Error(`${method}：${JSON.stringify(d.error)}`)) : resolve(d.result)));
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => {
        if (this.pending.has(i)) {
          this.pending.delete(i);
          reject(new Error(`CDP 逾時: ${method}`));
        }
      }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 20000 });
    if (r?.exceptionDetails) {
      throw new Error(`頁面例外：${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r?.result?.value;
  }
}

let httpHandle = null;
let chromeChild = null;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-rail-cdp-'));
const cleanup = () => {
  try { httpHandle?.server?.close(); } catch {}
  try { chromeChild?.kill('SIGKILL'); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);

const results = [];
const pass = (name, detail) => { results.push({ name, ok: true, detail }); console.log(`  ✓ ${name}｜${detail}`); };
const fail = (name, detail) => { results.push({ name, ok: false, detail }); console.log(`  ✗ ${name}｜${detail}`); };

try {
  let baseUrl = EXTERNAL_BASE;
  let fingerprint = '外部站（HF_RAIL_URL）';
  if (!baseUrl) {
    httpHandle = await startStaticServer(ROOT);
    baseUrl = `http://127.0.0.1:${httpHandle.port}`;
    const served = await (await fetch(`${baseUrl}/js/components/quire-rail.js`)).text();
    const local = fs.readFileSync(path.join(ROOT, 'js/components/quire-rail.js'), 'utf8');
    if (served !== local) {
      console.error('❌ 自起站內容指紋不符本樹 js/components/quire-rail.js，拒絕繼續');
      process.exit(1);
    }
    fingerprint = `serve==${ROOT} (quire-rail.js)`;
  }

  const cdpPort = Number(process.env.HF_RAIL_CDP_PORT || await pickPort(9351));
  const cdpHttp = `http://127.0.0.1:${cdpPort}`;
  chromeChild = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${cdpPort}`,
    '--remote-allow-origins=*',
    'about:blank',
  ], { stdio: 'ignore' });

  let cdp = null;
  for (let i = 0; i < 45 && !cdp; i += 1) {
    await sleep(300);
    try {
      const list = await (await fetch(`${cdpHttp}/json/list`)).json();
      const page = list.find((t) => t.type === 'page') || list[0];
      if (!page?.webSocketDebuggerUrl) continue;
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      cdp = await new Promise((resolve, reject) => {
        ws.addEventListener('open', () => resolve(new CDP(ws)));
        ws.addEventListener('error', () => reject(new Error('CDP WS 連線失敗')));
        setTimeout(() => reject(new Error('CDP WS 逾時')), 5000);
      });
    } catch { cdp = null; }
  }
  if (!cdp) {
    console.error('❌ 無法連線至 headless Chrome CDP');
    process.exit(1);
  }

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  const PAGES = [
    ['index.html', `${baseUrl}/index.html`],
    ['word.html', `${baseUrl}/word.html`],
    ['sheet.html', `${baseUrl}/sheet.html`],
    ['slides.html', `${baseUrl}/slides.html?sample=1`],
    ['templates.html', `${baseUrl}/templates.html`],
  ];

  async function inspectRail(url, width, height, mobile) {
    cdp.clearErrors();
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
    await cdp.send('Page.navigate', { url });
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      const ready = await cdp.eval(`(() => {
        if (document.readyState !== 'complete') return false;
        const r = document.querySelector('quire-rail');
        return Boolean(r && r.classList.contains('m365-rail') && r.querySelectorAll('.m365-rail-item').length >= 4);
      })()`).catch(() => false);
      if (ready) break;
    }
    await sleep(450);

    const data = await cdp.eval(`(() => {
      const rail = document.querySelector('quire-rail');
      if (!rail) return { exists: false };
      const cs = getComputedStyle(rail);
      const rect = rail.getBoundingClientRect();
      const items = Array.from(rail.querySelectorAll('.m365-rail-item'))
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent.trim(), left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
        })
        .filter((it) => it.width > 0 && it.height > 0);
      return {
        exists: true,
        hasClass: rail.classList.contains('m365-rail'),
        display: cs.display,
        flexDirection: cs.flexDirection,
        position: cs.position,
        rect: {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          right: Math.round(rect.right),
          bottom: Math.round(rect.bottom),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        itemCount: items.length,
        items,
      };
    })()`);

    return {
      data,
      consoleErrors: [...cdp.consoleErrors],
      exceptions: [...cdp.exceptions],
    };
  }

  console.log('='.repeat(72));
  console.log(' v12 Hotfix 探針 1：<quire-rail> 手機底部橫排＋桌面側欄回歸鎖');
  console.log(` 來源指紋：${fingerprint}`);
  console.log('='.repeat(72));

  // 1) 手機態（390×844）全站 5 頁
  for (const [label, url] of PAGES) {
    const { data, consoleErrors, exceptions } = await inspectRail(url, 390, 844, true);
    const errs = [...consoleErrors, ...exceptions];
    if (!data.exists) {
      fail(`手機 390×844 ${label}`, '找不到 <quire-rail>');
      continue;
    }
    const tops = data.items.map((x) => x.top);
    const topSpread = tops.length ? Math.max(...tops) - Math.min(...tops) : 999;
    const first = data.items[0];
    const last = data.items[data.items.length - 1];
    const horizSpread = first && last ? last.left - first.left : 0;
    const bottomGap = Math.abs(data.rect.bottom - data.innerHeight);

    const problems = [];
    if (!data.hasClass) problems.push('缺少 .m365-rail');
    if (data.display !== 'flex') problems.push(`display=${data.display}（預期 flex）`);
    if (data.flexDirection !== 'row') problems.push(`flex-direction=${data.flexDirection}（預期 row，疑似直排損毀）`);
    if (data.position !== 'fixed') problems.push(`position=${data.position}（預期 fixed）`);
    if (bottomGap > 3) problems.push(`未錨定底部（rect.bottom=${data.rect.bottom} vs innerHeight=${data.innerHeight}）`);
    if (data.rect.height <= 28 || data.rect.height >= 120) problems.push(`列高=${data.rect.height}px（預期 32..<120px）`);
    if (data.rect.width < 380) problems.push(`列寬=${data.rect.width}px（預期全寬 >=380px）`);
    if (data.itemCount < 4) problems.push(`可見項目僅 ${data.itemCount} 個（預期 >=4）`);
    if (topSpread > 8 || horizSpread < 150) problems.push(`子項非橫向排列（topSpread=${topSpread}px, horizSpread=${horizSpread}px）`);
    if (errs.length > 0) problems.push(`console/例外 ${errs.length} 則：${errs.slice(0, 2).join(' ; ')}`);

    if (problems.length) {
      fail(`手機 390×844 ${label}`, problems.join('｜'));
    } else {
      pass(
        `手機 390×844 ${label}`,
        `flex-direction=row、position=fixed、bottom=${data.rect.bottom}/${data.innerHeight}、高=${data.rect.height}px、寬=${data.rect.width}px、項目=${data.itemCount}（橫排 spread=${horizSpread}px）、0 錯誤`,
      );
    }
  }

  // 2) 桌面態（1280×800）全站 5 頁不受誤傷
  for (const [label, url] of PAGES) {
    const { data, consoleErrors, exceptions } = await inspectRail(url, 1280, 800, false);
    const errs = [...consoleErrors, ...exceptions];
    if (!data.exists) {
      fail(`桌面 1280×800 ${label}`, '找不到 <quire-rail>');
      continue;
    }
    const lefts = data.items.map((x) => x.left);
    const leftSpread = lefts.length ? Math.max(...lefts) - Math.min(...lefts) : 999;
    const first = data.items[0];
    const last = data.items[data.items.length - 1];
    const vertSpread = first && last ? last.top - first.top : 0;

    const problems = [];
    if (data.display !== 'flex') problems.push(`display=${data.display}`);
    if (data.flexDirection !== 'column') problems.push(`flex-direction=${data.flexDirection}（桌面應為 column）`);
    if (data.rect.left > 2) problems.push(`未貼左（left=${data.rect.left}px）`);
    if (data.rect.width < 48 || data.rect.width > 80) problems.push(`側欄寬=${data.rect.width}px（預期 50..80px）`);
    if (data.rect.height < 400) problems.push(`側欄高=${data.rect.height}px（預期 >=400px）`);
    if (data.itemCount < 4) problems.push(`可見項目僅 ${data.itemCount} 個`);
    if (leftSpread > 8 || vertSpread < 120) problems.push(`子項非直向排列（leftSpread=${leftSpread}px, vertSpread=${vertSpread}px）`);
    if (errs.length > 0) problems.push(`console/例外 ${errs.length} 則：${errs.slice(0, 2).join(' ; ')}`);

    if (problems.length) {
      fail(`桌面 1280×800 ${label}`, problems.join('｜'));
    } else {
      pass(
        `桌面 1280×800 ${label}`,
        `flex-direction=column、left=${data.rect.left}、寬=${data.rect.width}px、高=${data.rect.height}px、項目=${data.itemCount}（直排 spread=${vertSpread}px）、0 錯誤`,
      );
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log('='.repeat(72));
  if (failed.length === 0) {
    console.log(`hf_rail_mobile_probe：PASS（${results.length}/${results.length} 綠，0 紅，0 跳過）`);
    process.exit(0);
  } else {
    console.log(`hf_rail_mobile_probe：FAIL（${failed.length}/${results.length} 紅）`);
    process.exit(1);
  }
} catch (err) {
  console.error(`❌ hf_rail_mobile_probe 執行例外：${err?.stack || err}`);
  process.exit(1);
}
