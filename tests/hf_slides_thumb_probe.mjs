#!/usr/bin/env node
/**
 * hf_slides_thumb_probe.mjs — v12 Hotfix 考題探針 2：Slides 縮圖實景＋Symbol 機械鎖＋ResizeObserver 洩漏鎖＋手機 SVG 鎖
 *
 * 驗收硬標準：
 *   T1（縮圖實景節點鎖 — 桌面 1280×800）：
 *      以真 .pptx（>=5 頁，涵蓋文字／矩形／圓形／圖片）載入簡報，斷言每張縮圖的 .qp-thumb-stage
 *      內含真實 .qp-el 節點（非空殼、節點數 >0 且含對應文字）、跨 5 頁齊備 text/rect/ellipse/image、
 *      每張皆具等比縮放 transform、且純切換投影片不銷毀重建縮圖節點（#3.1 事件分流）。
 *   T2（<use> Symbol 存在機械鎖 — 桌面態）：
 *      掃描全文件所有 svg <use>，每筆 href 引用的 #id 皆必須存在於 document（死引用即紅）。
 *   T3（ResizeObserver 洩漏鎖）：
 *      頁面載入前掛鉤 window.ResizeObserver 建構計數器；連續觸發 10 次完整重渲染後，
 *      ResizeObserver 實例數成長必為 0（單例常駐）。
 *   T4（縮圖實景節點鎖 — 手機 390×844）：
 *      390×844 手機態開啟同份 5 頁簡報，每張 .qp-thumb-stage 皆含真實元素與文字且具縮放。
 *   T5（手機態快捷列 SVG 圖示與零符號字元鎖）：
 *      #qp-mobile-bar 內全部按鈕與頂部抽屜鈕皆含 <svg>、零 ▲▼⋯✎▸▶ 字元圖示、6 顆快捷鈕皆以
 *      <use href="#qp-ico-..."> 渲染（無舊 +文字/+頁 純字元回潮），且工具列抽屜鈕於 390px 首屏可見。
 *   T6（<use> Symbol 存在機械鎖 — 手機態含行動快捷列）：
 *      手機態再次掃描全文件（含 #qp-mobile-bar）全部 <use> 引用，任一死引用即紅。
 *   T7（零 Console 錯誤與未捕獲例外鎖）：
 *      全程零 console.error、零頁面未捕獲例外。
 *
 * 鑑別力（雙 BUGGY 對照臂）：
 *   Arm A（縮圖舊空殼）：將對照樹 js/qslides-ui.js 的 renderThumbnails 退回舊空殼文字渲染 → T1/T4 必紅（rc=1）。
 *   Arm B（Symbol 死引用）：於對照樹 js/qslides-ui.js 注入不存在的 symbol id → T6 死引用鎖必紅（rc=1）。
 *
 * env：HF_SLIDES_ROOT（自起站根，預設倉庫根）／HF_SLIDES_URL（外部站，優先）
 *      HF_SLIDES_CDP_PORT／CHROME_BIN
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as slidesCoreMod from '../js/qslides-core.js';
import * as slidesPptxMod from '../js/qslides-pptx.js';

const ROOT = process.env.HF_SLIDES_ROOT
  ? path.resolve(process.env.HF_SLIDES_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const EXTERNAL_BASE = (process.env.HF_SLIDES_URL || '').replace(/\/$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 合法 1×1 橘紅色 PNG（68 bytes，不依賴外部網路，供 <img> 實測載入與 naturalWidth 驗證）
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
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

/**
 * 以真 OOXML 匯出器產出 5 頁含文字／矩形／圓形／圖片的 .pptx 位元組。
 */
function buildFiveSlidePptxBytes() {
  const c = new slidesCoreMod.QSlidesCore();
  c.loadPresentation({
    fileName: 'hf-5slides-probe.pptx',
    widthPt: 960,
    heightPt: 540,
    slides: [
      {
        id: 'hf_s1',
        background: '#FFFFFF',
        notes: '第 1 頁封面',
        elements: [
          { id: 'hf_e1_bar', kind: 'rect', x: 0, y: 0, w: 960, h: 16, fill: '#C43E1C', stroke: 'transparent', text: '' },
          { id: 'hf_e1_t', kind: 'text', x: 72, y: 120, w: 800, h: 90, text: '第 1 頁：縮圖實景封面', fontSize: 36, bold: true, color: '#111827', align: 'left', fill: 'transparent', stroke: 'transparent' },
          { id: 'hf_e1_sub', kind: 'text', x: 72, y: 230, w: 760, h: 80, text: '驗證文字方塊與頂部色條於縮圖完整還原', fontSize: 20, bold: false, color: '#4B5563', align: 'left', fill: 'transparent', stroke: 'transparent' },
        ],
      },
      {
        id: 'hf_s2',
        background: '#F4F7FB',
        notes: '第 2 頁幾何圖形',
        elements: [
          { id: 'hf_e2_t', kind: 'text', x: 64, y: 56, w: 800, h: 72, text: '第 2 頁：矩形與圓形元素', fontSize: 32, bold: true, color: '#12408A', align: 'left', fill: 'transparent', stroke: 'transparent' },
          { id: 'hf_e2_rect', kind: 'rect', x: 80, y: 180, w: 280, h: 160, fill: '#FDF0EC', stroke: '#C43E1C', text: '' },
          { id: 'hf_e2_ell', kind: 'ellipse', x: 460, y: 170, w: 180, h: 180, fill: '#E8F2FC', stroke: '#185ABD', text: '' },
        ],
      },
      {
        id: 'hf_s3',
        background: '#FFFFFF',
        notes: '第 3 頁圖片',
        elements: [
          { id: 'hf_e3_t', kind: 'text', x: 64, y: 56, w: 800, h: 72, text: '第 3 頁：內嵌圖片實景', fontSize: 32, bold: true, color: '#111827', align: 'left', fill: 'transparent', stroke: 'transparent' },
          { id: 'hf_e3_img', kind: 'image', x: 100, y: 160, w: 320, h: 220, imageDataUrl: TINY_PNG_DATA_URL, text: '' },
          { id: 'hf_e3_rect', kind: 'rect', x: 480, y: 180, w: 340, h: 160, fill: '#F4FAF7', stroke: '#107C41', text: '' },
        ],
      },
      {
        id: 'hf_s4',
        background: '#FFFDF7',
        notes: '第 4 頁複合圖層',
        elements: [
          { id: 'hf_e4_t', kind: 'text', x: 64, y: 56, w: 800, h: 72, text: '第 4 頁：複合文字與圖形', fontSize: 32, bold: true, color: '#111827', align: 'left', fill: 'transparent', stroke: 'transparent' },
          { id: 'hf_e4_ell', kind: 'ellipse', x: 90, y: 170, w: 150, h: 150, fill: '#FCECE7', stroke: '#C43E1C', text: '' },
          { id: 'hf_e4_rect', kind: 'rect', x: 300, y: 170, w: 260, h: 150, fill: '#E8F2FC', stroke: '#185ABD', text: '' },
          { id: 'hf_e4_b', kind: 'text', x: 600, y: 190, w: 280, h: 110, text: '多元素縮圖對位檢查', fontSize: 20, bold: false, color: '#374151', align: 'left', fill: 'transparent', stroke: 'transparent' },
        ],
      },
      {
        id: 'hf_s5',
        background: '#F4FAF7',
        notes: '第 5 頁結語',
        elements: [
          { id: 'hf_e5_t', kind: 'text', x: 64, y: 64, w: 800, h: 72, text: '第 5 頁：總結與檢核', fontSize: 34, bold: true, color: '#0E5A31', align: 'left', fill: 'transparent', stroke: 'transparent' },
          { id: 'hf_e5_img', kind: 'image', x: 100, y: 180, w: 260, h: 180, imageDataUrl: TINY_PNG_DATA_URL, text: '' },
          { id: 'hf_e5_ell', kind: 'ellipse', x: 460, y: 190, w: 160, h: 160, fill: '#FDF0EC', stroke: '#C43E1C', text: '' },
        ],
      },
    ],
  });
  return Array.from(slidesPptxMod.exportPptxBytes(c));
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
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-slides-cdp-'));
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
  let fingerprint = '外部站（HF_SLIDES_URL）';
  if (!baseUrl) {
    httpHandle = await startStaticServer(ROOT);
    baseUrl = `http://127.0.0.1:${httpHandle.port}`;
    const served = await (await fetch(`${baseUrl}/js/qslides-ui.js`)).text();
    const local = fs.readFileSync(path.join(ROOT, 'js/qslides-ui.js'), 'utf8');
    if (served !== local) {
      console.error('❌ 自起站內容指紋不符本樹 js/qslides-ui.js，拒絕繼續');
      process.exit(1);
    }
    fingerprint = `serve==${ROOT} (qslides-ui.js)`;
  }

  const pptxBytesArr = buildFiveSlidePptxBytes();
  const cdpPort = Number(process.env.HF_SLIDES_CDP_PORT || await pickPort(9361));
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

  // 在頁面執行任何腳本前掛鉤 ResizeObserver 建構計數器（洩漏鎖）
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const OrigRO = window.ResizeObserver;
      window.__hfRoCreated = 0;
      if (typeof OrigRO === 'function') {
        class TrackedRO extends OrigRO {
          constructor(cb) {
            super(cb);
            window.__hfRoCreated += 1;
          }
        }
        window.ResizeObserver = TrackedRO;
      }
    })();`,
  });

  async function openFiveSlideDeck(width, height, mobile) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
    await cdp.send('Page.navigate', { url: `${baseUrl}/slides.html` });
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      const ready = await cdp.eval('Boolean(window.QSlidesShell && window.QSlidesShell.openFile)').catch(() => false);
      if (ready) break;
    }
    const opened = await cdp.eval(`(async () => {
      const bytes = new Uint8Array(${JSON.stringify(pptxBytesArr)});
      const ok = await window.QSlidesShell.openFile(bytes, 'hf-5slides-probe.pptx');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
      return ok;
    })()`);
    await sleep(350);
    return opened;
  }

  async function inspectThumbs() {
    return cdp.eval(`(() => {
      const thumbs = Array.from(document.querySelectorAll('#qp-thumbs .qp-thumb'));
      const perSlide = thumbs.map((t, idx) => {
        const box = t.querySelector('.qp-thumb-box');
        const stage = box ? box.querySelector('.qp-thumb-stage') : null;
        const els = stage ? Array.from(stage.querySelectorAll('.qp-el')) : [];
        const kinds = els.map((e) => e.dataset.elKind || '');
        const imgs = stage ? Array.from(stage.querySelectorAll('img')).map((im) => ({
          srcPrefix: (im.getAttribute('src') || '').slice(0, 22),
          complete: im.complete,
          naturalWidth: im.naturalWidth,
          decoding: im.decoding,
        })) : [];
        const text = stage ? stage.textContent.trim() : '';
        const cs = stage ? getComputedStyle(stage) : null;
        const firstTextEl = els.find((e) => (e.dataset.elKind || '') === 'text');
        const fontPx = firstTextEl ? parseFloat(getComputedStyle(firstTextEl).fontSize || '0') : 0;
        return {
          idx,
          hasStage: Boolean(stage),
          elCount: els.length,
          kinds,
          imgs,
          text,
          transform: cs ? cs.transform : 'none',
          fontPx,
        };
      });
      return { thumbCount: thumbs.length, perSlide };
    })()`);
  }

  async function inspectUseSymbols() {
    return cdp.eval(`(() => {
      const uses = Array.from(document.querySelectorAll('svg use'));
      const missing = [];
      const checked = [];
      for (const u of uses) {
        const raw = u.getAttribute('href') || u.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '';
        const id = raw.startsWith('#') ? raw.slice(1) : '';
        checked.push(raw);
        if (!id) {
          missing.push({ raw, reason: '缺少 #id' });
          continue;
        }
        const target = document.getElementById(id);
        if (!target) {
          missing.push({ raw, reason: 'document 找不到對應節點' });
        }
      }
      return { totalUses: uses.length, checked, missing };
    })()`);
  }

  console.log('='.repeat(72));
  console.log(' v12 Hotfix 探針 2：Slides 縮圖實景＋Symbol 機械鎖＋ResizeObserver 洩漏鎖');
  console.log(` 來源指紋：${fingerprint}`);
  console.log('='.repeat(72));

  // ── 桌面態（1280×800）──
  const desktopOpened = await openFiveSlideDeck(1280, 800, false);
  const deskThumbs = await inspectThumbs();
  const allDeskKinds = new Set(deskThumbs.perSlide.flatMap((s) => s.kinds));
  const allDeskImgs = deskThumbs.perSlide.flatMap((s) => s.imgs);

  const t1Problems = [];
  if (!desktopOpened) t1Problems.push('openFile(5 頁 .pptx) 回傳 false');
  if (deskThumbs.thumbCount < 5) t1Problems.push(`縮圖數=${deskThumbs.thumbCount}（預期 >=5）`);
  for (const s of deskThumbs.perSlide) {
    if (!s.hasStage) t1Problems.push(`第 ${s.idx + 1} 頁缺少 .qp-thumb-stage（舊空殼？）`);
    else if (s.elCount <= 0) t1Problems.push(`第 ${s.idx + 1} 頁 stage 內無 .qp-el 節點（空殼）`);
    if (!s.text.includes(`第 ${s.idx + 1} 頁`)) t1Problems.push(`第 ${s.idx + 1} 頁縮圖 stage 缺標題文本（實得：「${s.text.slice(0, 30)}」）`);
    if (s.transform === 'none') t1Problems.push(`第 ${s.idx + 1} 頁 stage 未套用縮放 transform`);
  }
  for (const needKind of ['text', 'rect', 'ellipse', 'image']) {
    if (!allDeskKinds.has(needKind)) t1Problems.push(`5 頁縮圖未涵蓋物件類型：${needKind}`);
  }
  if (!allDeskImgs.some((im) => im.srcPrefix.startsWith('data:image/') && im.naturalWidth > 0)) {
    t1Problems.push('縮圖內 <img> 未實際載入有效圖片');
  }
  // #3.2 字級比例驗證：第 1 頁標題 fontSize=36 在 960px stage 應為 36px（舊版 detached 會縮成 30px）
  const s1Font = deskThumbs.perSlide[0]?.fontPx || 0;
  if (s1Font < 34 || s1Font > 38) {
    t1Problems.push(`第 1 頁縮圖標題字級失真（實測 ${s1Font}px，預期 36px）`);
  }
  // #3.1 切頁不銷毀重建縮圖節點驗證
  const slideChangePreserved = await cdp.eval(`(() => {
    const firstBefore = document.querySelector('#qp-thumbs .qp-thumb');
    window.QSlidesShell.core.goToSlide(2);
    const firstAfter = document.querySelector('#qp-thumbs .qp-thumb');
    const activeIdx = Array.from(document.querySelectorAll('#qp-thumbs .qp-thumb')).findIndex((n) => n.classList.contains('active'));
    window.QSlidesShell.core.goToSlide(0);
    return { sameNode: Boolean(firstBefore && firstBefore === firstAfter), activeIdx };
  })()`);
  if (!slideChangePreserved.sameNode || slideChangePreserved.activeIdx !== 2) {
    t1Problems.push(`切頁未維持縮圖 DOM 節點（sameNode=${slideChangePreserved.sameNode}, activeIdx=${slideChangePreserved.activeIdx}）`);
  }

  if (t1Problems.length) {
    fail('T1 桌面態 5 頁縮圖實景節點鎖', t1Problems.join('｜'));
  } else {
    pass(
      'T1 桌面態 5 頁縮圖實景節點鎖',
      `5 頁皆含真實 .qp-el（元素數=${deskThumbs.perSlide.map((s) => s.elCount).join('/')}）、齊備 text/rect/ellipse/image、字級=${s1Font}px、切頁零重建`,
    );
  }

  // ── T2 桌面態 <use> Symbol 存在機械鎖 ──
  const deskUse = await inspectUseSymbols();
  if (deskUse.totalUses <= 0) {
    fail('T2 桌面態 <use> Symbol 存在鎖', '未掃到任何 svg <use>（不可空轉通過）');
  } else if (deskUse.missing.length > 0) {
    fail('T2 桌面態 <use> Symbol 存在鎖', `發現 ${deskUse.missing.length} 筆死引用：${JSON.stringify(deskUse.missing)}`);
  } else {
    pass('T2 桌面態 <use> Symbol 存在鎖', `全文件 ${deskUse.totalUses} 筆 <use> 引用 100% 存在`);
  }

  // ── T3 ResizeObserver 洩漏鎖（連續重渲染 10 次）──
  const roCheck = await cdp.eval(`(async () => {
    const before = window.__hfRoCreated;
    const snap = JSON.parse(JSON.stringify(window.QSlidesShell.core.getState()));
    for (let i = 0; i < 10; i += 1) {
      window.QSlidesShell.core.loadPresentation({
        fileName: snap.fileName,
        widthPt: snap.widthPt,
        heightPt: snap.heightPt,
        slides: snap.slides,
      });
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const after = window.__hfRoCreated;
    return { before, after, delta: after - before };
  })()`);
  if (roCheck.before < 1 || roCheck.delta !== 0) {
    fail('T3 ResizeObserver 洩漏鎖（10 次重渲染）', `before=${roCheck.before}, after=${roCheck.after}, delta=${roCheck.delta}（預期 before>=1 且 delta=0）`);
  } else {
    pass('T3 ResizeObserver 洩漏鎖（10 次重渲染）', `連續 10 次全量重渲染後 ResizeObserver 實例數維持 ${roCheck.before} → ${roCheck.after}（delta=0）`);
  }

  // ── T3b 大簡報（50 頁）視口懶掛載鎖（#3.1 MAJOR 回歸防線）──
  const lazy50 = await cdp.eval(`(async () => {
    const slides = [];
    for (let i = 0; i < 50; i += 1) {
      slides.push({
        id: 'lazy_s_' + i,
        background: '#FFFFFF',
        notes: '',
        elements: [
          { id: 'lazy_el_' + i, kind: 'text', x: 64, y: 72, w: 800, h: 90, text: '第 ' + (i + 1) + ' 頁大簡報懶掛載測試', fontSize: 32, bold: true, color: '#111827', align: 'left', fill: 'transparent', stroke: 'transparent' },
        ],
      });
    }
    window.QSlidesShell.core.loadPresentation({ fileName: 'lazy-50.pptx', widthPt: 960, heightPt: 540, slides });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))));
    const wraps = Array.from(document.querySelectorAll('#qp-thumbs .qp-thumb'));
    const hydrated = wraps.filter((w) => w.querySelectorAll('.qp-thumb-stage .qp-el').length > 0).length;
    const total = wraps.length;
    return { total, hydrated, roAfter50: window.__hfRoCreated };
  })()`);
  if (lazy50.total !== 50 || lazy50.hydrated < 3 || lazy50.hydrated >= 25 || lazy50.roAfter50 !== roCheck.after) {
    fail('T3b 50 頁大簡報視口懶掛載鎖', `total=${lazy50.total}, hydrated=${lazy50.hydrated}（預期 3..24，杜絕 50 頁全量熱掛載）, ro=${lazy50.roAfter50}`);
  } else {
    pass('T3b 50 頁大簡報視口懶掛載鎖', `50 頁載入僅掛載視口＋緩衝區 ${lazy50.hydrated}/50 張縮圖（節省 ${Math.round(((50 - lazy50.hydrated) / 50) * 100)}% 初始 DOM），ResizeObserver 仍=${lazy50.roAfter50}`);
  }

  // ── 手機態（390×844）──
  const mobileOpened = await openFiveSlideDeck(390, 844, true);
  const mobThumbs = await inspectThumbs();
  const t4Problems = [];
  if (!mobileOpened) t4Problems.push('手機態 openFile 回傳 false');
  if (mobThumbs.thumbCount < 5) t4Problems.push(`縮圖數=${mobThumbs.thumbCount}（預期 >=5）`);
  for (const s of mobThumbs.perSlide) {
    if (!s.hasStage) t4Problems.push(`第 ${s.idx + 1} 頁缺少 .qp-thumb-stage`);
    else if (s.elCount <= 0) t4Problems.push(`第 ${s.idx + 1} 頁 stage 內無 .qp-el 節點`);
    if (!s.text.includes(`第 ${s.idx + 1} 頁`)) t4Problems.push(`第 ${s.idx + 1} 頁缺標題文本`);
    if (s.transform === 'none') t4Problems.push(`第 ${s.idx + 1} 頁缺縮放 transform`);
  }
  if (t4Problems.length) {
    fail('T4 手機態 5 頁縮圖實景節點鎖', t4Problems.join('｜'));
  } else {
    pass('T4 手機態 5 頁縮圖實景節點鎖', `390×844 下 5 頁縮圖皆具真實節點（${mobThumbs.perSlide.map((s) => s.elCount).join('/')}）與縮放`);
  }

  // ── T5 手機態快捷列 SVG 圖示＋零符號字元＋抽屜鈕首屏可見鎖 ──
  const mobBar = await cdp.eval(`(() => {
    const bar = document.getElementById('qp-mobile-bar');
    if (!bar) return { exists: false };
    const barCs = getComputedStyle(bar);
    const btns = Array.from(bar.querySelectorAll('button')).map((b) => {
      const svg = b.querySelector('svg');
      const use = b.querySelector('svg use');
      const r = b.getBoundingClientRect();
      return {
        id: b.id || '',
        cls: b.className,
        text: b.textContent.trim(),
        aria: b.getAttribute('aria-label') || '',
        hasSvg: Boolean(svg),
        useHref: use ? (use.getAttribute('href') || use.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '') : '',
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    });
    const topBtn = document.getElementById('qp-mobile-drawer-top');
    const topHasSvg = Boolean(topBtn && topBtn.querySelector('svg'));
    const topText = topBtn ? topBtn.textContent.trim() : '';
    return {
      exists: true,
      display: barCs.display,
      innerWidth: window.innerWidth,
      btns,
      topHasSvg,
      topText,
    };
  })()`);

  const t5Problems = [];
  const FORBIDDEN_GLYPHS = /[▲▼⋯✎▸▶]/;
  if (!mobBar.exists) {
    t5Problems.push('找不到 #qp-mobile-bar');
  } else {
    if (mobBar.display === 'none') t5Problems.push('#qp-mobile-bar 為 display:none');
    if (mobBar.btns.length < 7) t5Problems.push(`快捷列按鈕數=${mobBar.btns.length}（預期 >=7）`);
    const quickBtns = mobBar.btns.filter((b) => b.id !== 'qp-mobile-drawer-btn');
    if (quickBtns.length < 6) t5Problems.push(`快捷動作鈕數=${quickBtns.length}（預期 6）`);
    for (const b of mobBar.btns) {
      if (!b.hasSvg) t5Problems.push(`按鈕「${b.text || b.aria}」缺少 <svg> 圖示`);
      if (FORBIDDEN_GLYPHS.test(b.text)) t5Problems.push(`按鈕「${b.text}」含禁用符號字元`);
    }
    for (const qb of quickBtns) {
      if (!qb.useHref.startsWith('#qp-ico-')) t5Problems.push(`快捷鈕「${qb.text}」未使用 #qp-ico-* symbol（實得：${qb.useHref || '無'}）`);
      if (/^\+/.test(qb.text)) t5Problems.push(`快捷鈕「${qb.text}」殘留舊 +文字 標記`);
    }
    if (!mobBar.topHasSvg || FORBIDDEN_GLYPHS.test(mobBar.topText)) {
      t5Problems.push(`頂部抽屜鈕異常（hasSvg=${mobBar.topHasSvg}, text=${mobBar.topText}）`);
    }
    const drawerBtn = mobBar.btns.find((b) => b.id === 'qp-mobile-drawer-btn');
    if (!drawerBtn || drawerBtn.right > mobBar.innerWidth + 2 || drawerBtn.left < 0) {
      t5Problems.push(`工具列抽屜鈕未於 390px 首屏可見（left=${drawerBtn?.left}, right=${drawerBtn?.right}, innerW=${mobBar.innerWidth}）`);
    }
  }
  if (t5Problems.length) {
    fail('T5 手機態快捷列 SVG 圖示與零符號鎖', t5Problems.join('｜'));
  } else {
    const drawerBtn = mobBar.btns.find((b) => b.id === 'qp-mobile-drawer-btn');
    pass(
      'T5 手機態快捷列 SVG 圖示與零符號鎖',
      `7 顆按鈕 100% 含 SVG（6 顆 #qp-ico-* symbol）、零 ▲▼⋯✎ 符號字元、抽屜鈕首屏可見（right=${drawerBtn.right}/${mobBar.innerWidth}）`,
    );
  }

  // ── T6 手機態全文件（含 #qp-mobile-bar）<use> Symbol 存在機械鎖 ──
  const mobUse = await inspectUseSymbols();
  if (mobUse.totalUses <= 0) {
    fail('T6 手機態 <use> Symbol 存在鎖', '未掃到任何 svg <use>');
  } else if (mobUse.missing.length > 0) {
    fail('T6 手機態 <use> Symbol 存在鎖', `發現 ${mobUse.missing.length} 筆死引用：${JSON.stringify(mobUse.missing)}`);
  } else {
    pass('T6 手機態 <use> Symbol 存在鎖', `全文件（含行動快捷列）${mobUse.totalUses} 筆 <use> 引用 100% 存在`);
  }

  // ── T7 零 Console 錯誤與未捕獲例外鎖 ──
  const allErrs = [...cdp.consoleErrors, ...cdp.exceptions];
  if (allErrs.length > 0) {
    fail('T7 全程零 Console 錯誤與例外鎖', `共 ${allErrs.length} 則：${allErrs.slice(0, 3).join(' ; ')}`);
  } else {
    pass('T7 全程零 Console 錯誤與例外鎖', '桌面＋手機雙態全程 0 console.error、0 未捕獲例外');
  }

  const failed = results.filter((r) => !r.ok);
  console.log('='.repeat(72));
  if (failed.length === 0) {
    console.log(`hf_slides_thumb_probe：PASS（${results.length}/${results.length} 綠，0 紅，0 跳過）`);
    process.exit(0);
  } else {
    console.log(`hf_slides_thumb_probe：FAIL（${failed.length}/${results.length} 紅）`);
    process.exit(1);
  }
} catch (err) {
  console.error(`❌ hf_slides_thumb_probe 執行例外：${err?.stack || err}`);
  process.exit(1);
}
