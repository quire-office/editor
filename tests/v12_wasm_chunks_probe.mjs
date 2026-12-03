#!/usr/bin/env node
/**
 * v12_wasm_chunks_probe.mjs —「按需 Wasm 分塊適配器」降級鎖考題（t_4cd2c711）
 *
 * 存在理由：分塊資產（vendor/pkg-pptx/、vendor/pkg-xlsx/）**尚未發佈**（PM 裁定返修
 * 收案前不準打 tag；部署端也沒有抓分塊的步驟），所以真實線上態就是「分塊不存在、開檔
 * 必須走既有 JS 解析器且用戶無感」。這條降級路徑是用戶不開檔壞掉的唯一防線，必須有考卷
 * 釘住它；同時「分塊存在時走 wasm 路徑」這段尚未上線的程式碼也要先有考卷，否則分塊上線
 * 那天是在零覆蓋下第一次執行它。
 *
 * 兩層鎖（本考題的核心結構，也是為什麼要分「能力閘門關」與「能力閘門開」兩組燈）：
 *   外層＝能力閘門（js/qslides-ui.js 的 pptxChunksEnabled／js/qsheet-ui.js 的
 *         xlsxChunksEnabled）：資產沒部署就**根本不打**那個必然失敗的探測請求。
 *   內層＝adapter 降級鎖（js/pptx-wasm-adapter.js／js/xlsx-wasm-adapter.js 逐字照封包
 *         落地，本卡不改它一行）：閘門放行但分塊缺件時回傳 null 讓上層落回 JS 解析器，
 *         並用 `_chunkUnavailable` 記住「這台沒有分塊」，不每次開檔都重試轟炸。
 *   為什麼外層不可省（本卡實測，非臆測）：動態 import／GET／HEAD 三種探測方式在 Chrome
 *   **一律**留下 1 則「Failed to load resource: 404」console error（只有「完全不發請求」
 *   是 0 則，實測見 docs/reports/WASM_CHUNKS_LEDGER.md）。少了外層閘門，用戶每次開檔都
 *   白吃一次網路往返與一條 console 錯誤，本站既有的「零 console 錯誤」閘門
 *   （hf_slides_thumb_probe T7）也會被打成紅燈（本卡實錄：接線後 T7 由 8/8 綠轉 1/8 紅，
 *   pristine 對照樹同環境仍 8/8 綠 ⇒ 歸屬明確）。
 *
 * 七盞燈：
 *  W1  線上態（能力閘門預設＝關）開 .pptx 成功走 JS 路徑：真 OOXML 語料經
 *      QSlidesShell.openFile 開檔 3 次全成功、2 頁／>=3 物件／首頁文字＝語料、分塊代碼
 *      零執行（stub 旗標全 0）、零非預期 console 錯誤。
 *  W2  線上態零請求鎖：3 次開檔對分塊膠水的請求數必須**恰好 0**（外層閘門的判準）。
 *  W2b 降級鎖＋快取鎖（**打開能力閘門**、分塊仍缺件）：開檔 3 次仍成功走 JS 路徑（用戶
 *      無感）、分塊代碼零執行、對膠水管線的請求**恰好 1 次**（`_chunkUnavailable` 生效，
 *      不重試轟炸）、零非預期 console 錯誤（404 噪音走白名單並與請求數對帳）。
 *      ← BUGGY 對照臂的必紅燈。
 *  W3  假分塊態（閘門開＋站內注入形結構合法的 ES module stub）走 wasm 路徑：四旗標
 *      （模組打入／default() 初始化／new Doc／free()）全 >0，內容來自 stub（SENTINEL，
 *      非 JS 解析器產物），零非預期 console 錯誤。
 *  W3b 該態請求狀態碼必 200（證明真打到分塊路由，不是降級冒充綠）。
 *  W4  xlsx 線上態（閘門關）：3 次開檔生效（fileName／工作表名／格內容＝語料）、分塊
 *      代碼零執行、請求 0 次、零非預期 console 錯誤。
 *  W4b xlsx 降級鎖＋快取鎖（閘門開、分塊缺件）：3 次開檔仍成功走 JS 路徑、請求恰好 1 次。
 *      ← BUGGY 對照臂的必紅燈（xlsx 同型最小化臂）。
 *
 * BUGGY 對照臂（鑑別力鎖；**同一支探針只換被測根目錄**，判據一字不降）：
 *  對照樹把兩支 adapter 的吞錯降級 `catch { _chunkUnavailable = true; return null; }`
 *  改成 `catch (e) { throw e; }`（向上拋）。W2b／W4b 必紅——用戶在「閘門已開但分塊缺件」
 *  時直接開不了檔，證明降級鎖真的在保護用戶而不是裝飾。
 *  鑑別力歸屬（老實寫，避免誤讀成「每盞燈都該在 BUGGY 臂紅」）：
 *    W2b／W4b＝降級鎖的鑑別燈（BUGGY 必紅；實測 rc 見 docs/reports/WASM_CHUNKS_LEDGER.md）。
 *    W1／W2／W4＝線上態燈：BUGGY 臂**同綠**，因為外層閘門關掉後那段有缺陷的代碼根本不會
 *      被執行。這不是探針沒牙，恰恰是外層閘門的價值（防禦分層）：資產沒上線時，連有缺陷
 *      的內層碼都碰不到。
 *    W3／W3b＝分塊在場的正向鎖：BUGGY 臂同綠（那條路徑不經過被改的 catch）。
 *
 * 防假綠六道自證：
 *  1. 自起站（in-process Node 靜態站，serve **被測根目錄**）＋開站前埠必須乾淨，被佔用
 *     即 rc=2 點名佔用者（同 tests/lib/self_serve_gate.mjs 口徑：明確報錯、不自動換埠）。
 *  2. 內容指紋：serve 回來的 js/qslides-ui.js、js/qsheet-ui.js、兩支 adapter 必須逐
 *     bytes 等於被測根目錄那份，否則 rc=2（防測到別棵樹）。
 *  3. 態指紋：聲明 GOOD 必須在 adapter 原始碼看到吞錯降級 catch；聲明 BUGGY 必須看到
 *     向上拋 catch。不符即 rc=2「跑了等於錯態」。
 *  4. 語料自驗：.pptx／.xlsx 語料產出後立刻用同一 JS importer 讀回，讀不回即 rc=2——
 *     否則紅燈可能是「語料是假的」而不是「產品壞了」。
 *  5. console 白名單只認「分塊膠水管線自身的 404／fetch 失敗」，且筆數必須與 Network 層
 *     實測的分塊請求數對得起來（噪音 > 請求數直接算紅）——不是看到 404 就免責。
 *  6. 閘門狀態自證：每組燈都讀回 `window.QUIRE_WASM_CHUNKS` 實際值並印出，聲明的態與
 *     實際不一致即 rc=2（防「以為開了其實沒開」導致 W2b 假綠）。
 *
 * 為什麼站用 in-process Node 而非 python http.server：W3 的假分塊必須**只在記憶體**注入
 * （覆寫一條路由）。用 python 就得把 stub 實檔寫進被測工作樹的 vendor/，探針被 SIGKILL
 * 會留髒檔（且那是真實部署路徑）。記憶體疊加層對工作樹零寫入。
 *
 * 誠實邊界（不得越線宣稱）：本考題證的是「降級可用」＋「本地注入態能走 wasm」。它不證明
 * 線上已啟用 wasm 加速——線上無分塊、亦無抓分塊的步驟。口徑照 PM 裁決：降級可用、分塊
 * 待部署。
 *
 * 用法：node tests/v12_wasm_chunks_probe.mjs
 *   env：V12_WASM_ROOT（被測根目錄；BUGGY 對照臂指 /tmp/buggy-wasm-*，預設倉庫根）
 *        V12_WASM_CDP_PORT／CHROME_BIN／V12_WASM_BUGGY=1／V12_WASM_OUT（逐燈 JSON 匯出）
 *   無任何 *URL 外部站變數（只認 V12_WASM_ROOT），故批次閘門的 8791 洩漏鎖範圍內它天生
 *   不可能借他人的站。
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
import * as sheetCoreMod from '../js/qsheet-core.js';
import * as xlsxMod from '../js/qsheet-xlsx.js';

const ROOT = process.env.V12_WASM_ROOT
  ? path.resolve(process.env.V12_WASM_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const BUGGY = process.env.V12_WASM_BUGGY === '1';
const OUT = process.env.V12_WASM_OUT || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PPTX_CHUNK_URL = '/vendor/pkg-pptx/quire_web_pptx.js';
const XLSX_CHUNK_URL = '/vendor/pkg-xlsx/quire_web_xlsx.js';

const procs = [];
let server = null;
const cleanup = () => {
  try { server?.close(); } catch {}
  for (const p of procs) {
    try { process.kill(p.pid, 'SIGKILL'); } catch {}
    try { if (p.pid && process.platform !== 'win32') process.kill(-p.pid, 'SIGKILL'); } catch {}
  }
};
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

async function portFree(p) {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.once('listening', () => srv.close(() => res(true)));
    srv.listen(p, '127.0.0.1');
  });
}
async function pickPort(start, label) {
  for (let p = start; p < start + 90; p += 1) {
    if (await portFree(p)) return p;
  }
  console.error(`✋ ${label}：${start} 起連續 90 個埠全被佔用＝機器髒了（殘留站／孤兒 Chrome）。`);
  console.error('   本探針**絕不沿用他人的站或埠**，也不無上限亂找。請收掉佔用者或顯式給埠。');
  process.exit(2);
}

// ── 假分塊 stub：形結構合法的 ES module（真 module＋default()＋Doc 類）。刻意回傳
//    與 JS 解析器**不同**的內容（SENTINEL 文字／1 頁），讓「走了 wasm 路徑」機械可判。──
const PPTX_STUB_SRC = `export default async function init() {
  window.__wasmChunkInitCalls = (window.__wasmChunkInitCalls || 0) + 1;
}
export class WasmPptxDoc {
  constructor(bytes) {
    this.bytes = bytes;
    window.__wasmChunkUsed = (window.__wasmChunkUsed || 0) + 1;
  }
  info_json() { return JSON.stringify({ widthPt: 960, heightPt: 540 }); }
  all_scenes_json() { return JSON.stringify([{
    background: '#FEF3C7',
    notes: '注入態備忘',
    nodes: [
      { kind: 'text', text: 'WASM_CHUNK_STUB_SENTINEL', bbox: { x: 64, y: 64, w: 800, h: 72 } },
      { kind: 'table', rows: [['欄一', '欄二'], ['值A', '值B']], bbox: { x: 80, y: 200, w: 400, h: 120 } }
    ]
  }]); }
  read_media() { return null; }
  free() { window.__wasmChunkFree = (window.__wasmChunkFree || 0) + 1; }
}
window.__wasmChunkModuleLoaded = (window.__wasmChunkModuleLoaded || 0) + 1;
`;

const XLSX_STUB_SRC = `export default async function init() {
  window.__xlsxChunkInitCalls = (window.__xlsxChunkInitCalls || 0) + 1;
}
export class WasmXlsxDoc {
  constructor(bytes) {
    this.bytes = bytes;
    window.__xlsxChunkUsed = (window.__xlsxChunkUsed || 0) + 1;
  }
  workbook_model_json() { return JSON.stringify({ sheets: [{ name: 'STUB工作表' }] }); }
  sheet_cells_json() { return JSON.stringify({
    cells: [{ row: 1, col: 1, value: 'XLSX_CHUNK_STUB_SENTINEL' }, { row: 2, col: 1, value: '77' }],
    merges: []
  }); }
  free() { window.__xlsxChunkFree = (window.__xlsxChunkFree || 0) + 1; }
}
window.__xlsxChunkModuleLoaded = (window.__xlsxChunkModuleLoaded || 0) + 1;
`;

// 記憶體疊加層：只有明確打開的 key 才會回應分塊路徑；其餘一律走磁碟（＝被測樹）。
const overlay = new Map();

const MIME = {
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

const realRoot = fs.realpathSync(ROOT);
const HTTP_PORT = await pickPort(Number(process.env.V12_WASM_HTTP_PORT || 8981), 'v12_wasm_chunks HTTP');
const BASE = `http://127.0.0.1:${HTTP_PORT}`;

server = http.createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url || '/', BASE).pathname);
    if (overlay.has(pathname)) {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
      res.end(overlay.get(pathname));
      return;
    }
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const cand = path.resolve(realRoot, rel);
    if (cand !== realRoot && !cand.startsWith(realRoot + path.sep)) {
      res.writeHead(403, SECURITY_HEADERS); res.end('Forbidden'); return;
    }
    if (!fs.existsSync(cand) || !fs.statSync(cand).isFile()) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[path.extname(cand).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(cand).pipe(res);
  } catch {
    res.writeHead(500, SECURITY_HEADERS); res.end('Internal Error');
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(HTTP_PORT, '127.0.0.1', resolve);
});
// 閘二（對 in-process 站等價形態）：真的在聽才算起成，否則後續 fetch 可能命中別人在
// 同埠上的站（那就是批次腳本實錄過的殭屍站假綠）。
if (!server.listening) {
  console.error(`✋ 自起站未進入 listening 態（埠 ${HTTP_PORT}）`);
  cleanup(); process.exit(2);
}

// ── headless Chrome（自起專用埠＋獨立 profile）──
const CDP_PORT = await pickPort(Number(process.env.V12_WASM_CDP_PORT || 9381), 'v12_wasm_chunks CDP');
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'v12-wasm-prof-'));
const chrome = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${prof}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage',
  '--remote-allow-origins=*', 'about:blank',
], { stdio: 'ignore', detached: true });
procs.push(chrome);

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    this.consoleErrors = [];   // 非預期的 console.error／未捕獲例外（必須為 0）
    this.exceptions = [];
    this.chunkNetErrors = [];  // 白名單態：分塊膠水的 404（降級探測的必然產物，逐條計數）
    this.netLog = [];
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); return; }
      if (d.method === 'Runtime.consoleAPICalled' && d.params?.type === 'error') {
        const txt = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (this.isChunkNoise(txt)) this.chunkNetErrors.push(txt);
        else this.consoleErrors.push(txt);
      } else if (d.method === 'Runtime.exceptionThrown') {
        const ex = d.params?.exceptionDetails;
        const txt = String(ex?.exception?.description || ex?.text || '未知例外');
        if (!this.isChunkNoise(txt)) this.exceptions.push(txt);
      } else if (d.method === 'Log.entryAdded' && d.params?.entry?.level === 'error') {
        const e = d.params.entry;
        const txt = String(e.text || '') + ' ' + String(e.url || '');
        if (this.isChunkNoise(txt)) this.chunkNetErrors.push(txt);
        else this.consoleErrors.push(txt);
      } else if (d.method === 'Network.responseReceived') {
        this.netLog.push({ url: d.params?.response?.url || '', status: d.params?.response?.status });
      }
    });
  }
  // 白名單只認「分塊膠水管線自身的 404／fetch 失敗」，且必須能與 netLog 的分塊請求數
  // 對上（見 lamp 內的數量核對）——不是「看到 404 就免責」，而是「這一批 404 就是那
  // 幾次必然失敗的降級探測」才免責。其他任何 error 一律算紅。
  isChunkNoise(txt) {
    return /vendor\/pkg-(pptx|xlsx)\/quire_web_(pptx|xlsx)\.js/.test(String(txt))
      && /(404|Failed to fetch|Failed to load resource)/.test(String(txt));
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, (d) => (d.error ? reject(new Error(`${method}：${JSON.stringify(d.error)}`)) : resolve(d.result)));
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時：${method}`)); } }, 25000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 25000 });
    if (r?.exceptionDetails) {
      return { __ex: String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300) };
    }
    return { value: r?.result?.value };
  }
}

let ws = null;
for (let i = 0; i < 45 && !ws; i++) {
  await sleep(300);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const page = list.find((t) => t.type === 'page') || list[0];
    if (!page?.webSocketDebuggerUrl) continue;
    const cand = new WebSocket(page.webSocketDebuggerUrl);
    // 必須等 open 才算連線成功：在 CONNECTING 態 send 會拋 InvalidStateError（本探針
    // 首輪實測踩到——undici 的 WebSocket 不像 chrome-devtools-protocol 會排隊）。
    await new Promise((resolve, reject) => {
      cand.addEventListener('open', resolve, { once: true });
      cand.addEventListener('error', () => reject(new Error('CDP WS 連線失敗')), { once: true });
      setTimeout(() => reject(new Error('CDP WS 逾時')), 5000);
    }).catch(() => null);
    if (cand.readyState === WebSocket.OPEN) ws = cand;
  } catch {}
}
if (!ws) {
  console.error('❌ 起不了 headless Chrome CDP（查 CHROME_BIN／孤兒 Chrome）');
  cleanup(); process.exit(2);
}
const cdp = new CDP(ws);
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await cdp.send('Log.enable');
await cdp.send('Network.enable');
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

// ── 自證 2：內容指紋（serve 的執行時檔必須逐 bytes 等於被測根目錄那份）──
const FINGERPRINT_FILES = [
  'js/qslides-ui.js', 'js/qsheet-ui.js', 'js/pptx-wasm-adapter.js', 'js/xlsx-wasm-adapter.js',
];
for (const rel of FINGERPRINT_FILES) {
  const res = await fetch(`${BASE}/${rel}`);
  if (!res.ok) {
    console.error(`✋ 自證失敗：被測樹 ${rel} 取不到（HTTP ${res.status}）＝測到別人的站或工作樹不對`);
    cleanup(); process.exit(2);
  }
  const served = await res.text();
  const disk = fs.readFileSync(path.join(realRoot, rel), 'utf8');
  if (served !== disk) {
    console.error(`✋ 自證失敗：serve 的 ${rel} 與被測根目錄（${realRoot}）逐 bytes 不符＝測到別棵樹，拒絕結算`);
    cleanup(); process.exit(2);
  }
}

// ── 自證 3：被測樹態指紋（聲明態必須與實態一致，否則「跑了等於錯態」）──
const GRACEFUL_RE = /catch \{[\s\S]{0,80}_chunkUnavailable = true;[\s\S]{0,40}return null;[\s\S]{0,20}\}/;
const THROWING_RE = /catch \(?[A-Za-z_$][\w$]*\)? \{[\s\S]{0,80}throw /;
const src = {
  pptx: fs.readFileSync(path.join(realRoot, 'js/pptx-wasm-adapter.js'), 'utf8'),
  xlsx: fs.readFileSync(path.join(realRoot, 'js/xlsx-wasm-adapter.js'), 'utf8'),
};
const state = {
  pptxGraceful: GRACEFUL_RE.test(src.pptx),
  pptxThrowing: THROWING_RE.test(src.pptx),
  xlsxGraceful: GRACEFUL_RE.test(src.xlsx),
  xlsxThrowing: THROWING_RE.test(src.xlsx),
};
if (BUGGY) {
  if (!state.pptxThrowing || !state.xlsxThrowing) {
    console.error('✋ 聲明 BUGGY 臂，但被測樹 adapter 沒有「向上拋」catch＝對照樹沒真的注入回塞層。');
    console.error(`   實測 pptx(吞錯降級=${state.pptxGraceful} 向上拋=${state.pptxThrowing}) xlsx(吞錯降級=${state.xlsxGraceful} 向上拋=${state.xlsxThrowing})`);
    cleanup(); process.exit(2);
  }
} else {
  if (!state.pptxGraceful || !state.xlsxGraceful || state.pptxThrowing || state.xlsxThrowing) {
    console.error('✋ 聲明 GOOD 態，但被測樹 adapter 的吞錯降級 catch 不在原位＝降級鎖已被改動或測到別棵樹，拒絕結算。');
    cleanup(); process.exit(2);
  }
}

// ── 前提自證：分塊必須真的不在（否則「線上態」「閘門開＋缺件」兩組燈判準全部失真）──
for (const rel of ['vendor/pkg-pptx/quire_web_pptx.js', 'vendor/pkg-xlsx/quire_web_xlsx.js']) {
  if (fs.existsSync(path.join(realRoot, rel))) {
    console.error(`✋ 被測樹已有 ${rel}——那是真分塊資產，「分塊缺件」前提不成立，拒絕在錯前提下結算。`);
    cleanup(); process.exit(2);
  }
}

console.log('='.repeat(72));
console.log(' v12 按需 Wasm 分塊適配器：降級鎖考題（t_4cd2c711）');
console.log(` 被測樹=${realRoot}｜態=${BUGGY ? 'BUGGY（catch 向上拋）' : 'GOOD（catch 降級回 null）'}｜站=${BASE}（自起，in-process）`);
console.log('='.repeat(72));

// ── 語料：外殼自己的匯出器產真 OOXML（零網路、零倉外語料，同 tests/gate_honesty_pptx_corpus.mjs 法）──
function buildPptxBytes() {
  const c = new slidesCoreMod.QSlidesCore();
  c.loadPresentation({
    fileName: 'wasm-chunks-probe.pptx',
    widthPt: 960,
    heightPt: 540,
    slides: [{
      id: 'wc_s1', background: '#FFFFFF', notes: '降級鎖語料',
      elements: [
        { id: 'wc_t1', kind: 'text', x: 64, y: 64, w: 800, h: 72, text: '降級鎖語料第壹頁', fontSize: 32, bold: true, color: '#111827', align: 'left', fill: 'transparent', stroke: 'transparent' },
        { id: 'wc_r1', kind: 'rect', x: 80, y: 200, w: 280, h: 160, fill: '#FDF0EC', stroke: '#C43E1C', text: '' },
      ],
    }, {
      id: 'wc_s2', background: '#F4F7FB', notes: '',
      elements: [
        { id: 'wc_t2', kind: 'text', x: 64, y: 64, w: 800, h: 72, text: '降級鎖語料第貳頁', fontSize: 30, bold: false, color: '#12408A', align: 'left', fill: 'transparent', stroke: 'transparent' },
      ],
    }],
  });
  return Array.from(slidesPptxMod.exportPptxBytes(c));
}
function buildXlsxBytes() {
  const c = new sheetCoreMod.QSheetCore();
  c.loadWorkbook({ fileName: 'wasm-chunks-probe.xlsx', sheets: [sheetCoreMod.createEmptySheet('降級鎖工作表')] });
  c.setCellRaw(1, 1, '降級鎖');
  c.setCellRaw(1, 2, '語料');
  c.setCellRaw(2, 1, '42');
  return Array.from(xlsxMod.exportXlsxBytes(c));
}

const pptxBytes = buildPptxBytes();
const xlsxBytes = buildXlsxBytes();
// 自證 4：語料自我驗證——產物立刻用同一 JS importer 讀回，確保「紅燈是產品壞了」而不是
// 「語料是假的」。
{
  const doc = await slidesPptxMod.importPptxBytes(new Uint8Array(pptxBytes), 'selfcheck.pptx');
  const els = doc.slides.reduce((a, s) => a + (s.elements?.length || 0), 0);
  if (!(doc.slides.length >= 2 && els >= 3)) {
    console.error(`✋ .pptx 語料自驗失敗（${doc.slides.length} 頁／${els} 物件）＝語料壞了，考卷紅燈不可信`);
    cleanup(); process.exit(2);
  }
  const wb = await xlsxMod.importXlsxBytes(new Uint8Array(xlsxBytes));
  const cellCount = (wb.sheets?.[0]?.cells?.size) || 0;
  if (cellCount < 3) {
    console.error(`✋ .xlsx 語料自驗失敗（${cellCount} 格可讀）＝語料壞了，考卷紅燈不可信`);
    cleanup(); process.exit(2);
  }
}
const PPTX_LITERAL = JSON.stringify(pptxBytes);
const XLSX_LITERAL = JSON.stringify(xlsxBytes);

const results = [];
const lamp = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}｜${detail}`);
};

function chunkRequests(pat) {
  return cdp.netLog.filter((e) => pat.test(e.url));
}
function unexpectedErrors() {
  return [...cdp.consoleErrors, ...cdp.exceptions];
}
function resetLogs() {
  cdp.netLog.length = 0;
  cdp.consoleErrors.length = 0;
  cdp.exceptions.length = 0;
  cdp.chunkNetErrors.length = 0;
}
async function loadPage(url) {
  await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    const r = await cdp.eval('Boolean(window.QSlidesShell || window.QSheetShell)').catch(() => ({ value: false }));
    if (r.value) { await sleep(150); return true; }
  }
  return false;
}
// 自證 6：能力閘門實際狀態必讀回、必核對（防「以為開了其實沒開」→ W2b/W3 假綠）。
// 「關閉」有兩種合法形態：旗標**不存在**（部署端現況，fail-safe 預設＝關）或被顯式寫成
// false。兩者都算關；只有旗標為真才算開——這樣「忘記設定」永遠不會意外啟用分塊。
const GATE_ON = '{"pptx":true,"xlsx":true}';
const GATE_OFF = '{"pptx":false,"xlsx":false}';
const gateClosed = (g) => (g === null || g === GATE_OFF);
async function readGate() {
  const r = await cdp.eval('JSON.stringify(window.QUIRE_WASM_CHUNKS || null)');
  // 留意：JSON.stringify(null) 回傳的是**字串** "null"（非 JS null），直接 `|| null` 會把
  // 它當真值留下——曾讓「旗標不存在」被誤判成「旗標是怪東西」而 rc=2。
  if (r.value === null || r.value === undefined || r.value === 'null') return null;
  return String(r.value);
}
async function setGate(on) {
  await cdp.eval(on
    ? 'window.QUIRE_WASM_CHUNKS = { pptx: true, xlsx: true }; "on"'
    : 'window.QUIRE_WASM_CHUNKS = { pptx: false, xlsx: false }; "off"');
  return readGate();
}

try {
  // ════════════ 組一：線上態（能力閘門預設＝關，＝部署端現況）════════════
  if (!await loadPage(`${BASE}/slides.html`)) {
    console.error('❌ slides.html 載入逾時（window.QSlidesShell 從未掛上）＝產品起動壞了');
    cleanup(); process.exit(2);
  }
  const gate0 = await readGate();
  if (!gateClosed(gate0)) {
    console.error(`✋ 自證失敗：預設態的能力閘門旗標不是關閉（實得 ${gate0}）＝前提不成立，拒絕結算`);
    cleanup(); process.exit(2);
  }
  resetLogs();
  const open3 = await cdp.eval(`(async () => {
    const bytes = new Uint8Array(${PPTX_LITERAL});
    const opens = [];
    for (let i = 0; i < 3; i++) opens.push(Boolean(await window.QSlidesShell.openFile(bytes, 'wasm-chunks-probe.pptx')));
    const st = window.QSlidesShell.core.getState();
    return {
      opens,
      slideCount: st.slides.length,
      elCount: st.slides.reduce((a, s) => a + (s.elements ? s.elements.length : 0), 0),
      firstText: (st.slides[0] && st.slides[0].elements || []).map((e) => e.text || '').filter(Boolean)[0] || '',
      chunkUsed: window.__wasmChunkUsed || 0,
      chunkModuleLoaded: window.__wasmChunkModuleLoaded || 0,
    };
  })()`);
  const pptxReqsClosed = chunkRequests(/vendor\/pkg-pptx\/quire_web_pptx\.js/);
  const w1 = open3.value || {};
  if (open3.__ex) {
    lamp('W1 線上態開 .pptx 成功走 JS 路徑＋零非預期錯誤', false, `頁面例外：${open3.__ex}`);
  } else {
    const problems = [];
    if (!(w1.opens || []).every(Boolean)) problems.push(`openFile 回報失敗：${JSON.stringify(w1.opens)}`);
    if (!(w1.slideCount >= 2)) problems.push(`頁數=${w1.slideCount}（預期 2）`);
    if (!(w1.elCount >= 3)) problems.push(`元素數=${w1.elCount}（預期 >=3）`);
    if (!String(w1.firstText).includes('降級鎖語料')) problems.push(`首頁文字非語料：「${w1.firstText}」`);
    if (w1.chunkUsed || w1.chunkModuleLoaded) problems.push(`閘門關閉態卻執行到分塊代碼（used=${w1.chunkUsed} loaded=${w1.chunkModuleLoaded}）`);
    const errs = unexpectedErrors();
    if (errs.length) problems.push(`非預期 console 錯誤／未捕獲例外 ${errs.length} 則：${errs.slice(0, 2).join(' ; ')}`);
    if (cdp.chunkNetErrors.length > pptxReqsClosed.length) {
      problems.push(`分塊 404 噪音 ${cdp.chunkNetErrors.length} 則 > 分塊請求 ${pptxReqsClosed.length} 次＝白名單被濫用`);
    }
    lamp('W1 線上態開 .pptx 成功走 JS 路徑＋零非預期錯誤', problems.length === 0,
      problems.length ? problems.join('｜')
        : `3 次開檔全成功、${w1.slideCount} 頁/${w1.elCount} 物件、來源=JS 解析器、分塊代碼零執行`);
  }
  lamp('W2 線上態零請求鎖（閘門關閉→完全不打分塊請求）', pptxReqsClosed.length === 0,
    `3 次開檔 → 分塊請求 ${pptxReqsClosed.length} 次（預期 0；少了外層閘門每發一次必然失敗的請求就在 Chrome 留 1 則 console error）`);

  // ════════════ 組二：降級鎖＋快取鎖（打開能力閘門、分塊仍缺件）════════════
  // 這組打的才是內層鎖：閘門放行後，分塊缺件必須透明降級回 JS 解析器且只打一次請求。
  const gateOn = await setGate(true);
  if (gateOn !== GATE_ON) {
    console.error(`✋ 自證失敗：聲明已打開能力閘門，實讀 window.QUIRE_WASM_CHUNKS=${gateOn}＝態不符，拒絕結算`);
    cleanup(); process.exit(2);
  }
  resetLogs();
  const degraded = await cdp.eval(`(async () => {
    const bytes = new Uint8Array(${PPTX_LITERAL});
    const opens = [];
    for (let i = 0; i < 3; i++) opens.push(Boolean(await window.QSlidesShell.openFile(bytes, 'wasm-chunks-probe.pptx')));
    const st = window.QSlidesShell.core.getState();
    return {
      opens,
      slideCount: st.slides.length,
      elCount: st.slides.reduce((a, s) => a + (s.elements ? s.elements.length : 0), 0),
      firstText: (st.slides[0] && st.slides[0].elements || []).map((e) => e.text || '').filter(Boolean)[0] || '',
      chunkUsed: window.__wasmChunkUsed || 0,
    };
  })()`);
  const pptxReqsOpen = chunkRequests(/vendor\/pkg-pptx\/quire_web_pptx\.js/);
  const w2b = degraded.value || {};
  const w2bProblems = [];
  if (degraded.__ex) w2bProblems.push(`頁面例外：${degraded.__ex}`);
  if (!(w2b.opens || []).every(Boolean)) w2bProblems.push(`openFile 回報失敗：${JSON.stringify(w2b.opens)}（降級鎖失效＝用戶開不了檔）`);
  if (!(w2b.slideCount >= 2)) w2bProblems.push(`頁數=${w2b.slideCount}（預期 2＝降級後內容仍正確）`);
  if (!(w2b.elCount >= 3)) w2bProblems.push(`元素數=${w2b.elCount}（預期 >=3）`);
  if (!String(w2b.firstText).includes('降級鎖語料')) w2bProblems.push(`首頁文字非語料：「${w2b.firstText}」`);
  if (w2b.chunkUsed) w2bProblems.push(`分塊缺件卻執行到分塊代碼（used=${w2b.chunkUsed}）`);
  if (pptxReqsOpen.length !== 1) {
    w2bProblems.push(`對膠水管線的請求數=${pptxReqsOpen.length}（預期恰好 1：3 次開檔只該打一次，_chunkUnavailable 快取必須生效）`);
  }
  if (pptxReqsOpen.length && !pptxReqsOpen.every((r) => r.status === 404)) {
    w2bProblems.push(`探測狀態碼非 404：${pptxReqsOpen.map((r) => r.status).join('/')}＝分塊缺件前提可疑`);
  }
  const errsW2b = unexpectedErrors();
  if (errsW2b.length) w2bProblems.push(`非預期 console 錯誤 ${errsW2b.length} 則：${errsW2b.slice(0, 2).join(' ; ')}`);
  if (cdp.chunkNetErrors.length > pptxReqsOpen.length) {
    w2bProblems.push(`分塊 404 噪音 ${cdp.chunkNetErrors.length} 則 > 分塊請求 ${pptxReqsOpen.length} 次＝白名單被濫用`);
  }
  lamp('W2b 降級鎖＋快取鎖（閘門開、分塊缺件：仍走 JS 路徑且只打 1 次請求）', w2bProblems.length === 0,
    w2bProblems.length ? w2bProblems.join('｜')
      : `3 次開檔全成功、${w2b.slideCount} 頁/${w2b.elCount} 物件、請求恰好 1 次（狀態碼 ${pptxReqsOpen.map((r) => r.status).join('/')}）、404 噪音 ${cdp.chunkNetErrors.length} 則已與請求數對帳`);

  // ════════════ W3：假分塊態（閘門開＋記憶體疊加層注入形結構合法的 stub）════════════
  // 重新載入頁面是**產品語義**而非測試旁路：分塊可用性快取屬單頁生命週期，重新載入
  // 即重新探測（模組層 `_chunkPromise`／`_chunkUnavailable` 隨文件重生）。
  overlay.set(PPTX_CHUNK_URL, PPTX_STUB_SRC);
  if (!await loadPage(`${BASE}/slides.html`)) {
    lamp('W3 假分塊態走 wasm 路徑', false, '注入後 slides.html 載入逾時');
  } else {
    // 重新載入後旗標隨文件重生而消失 → 再次打開閘門（同一自證口徑）。
    const gate3 = await setGate(true);
    if (gate3 !== GATE_ON) {
      lamp('W3 假分塊態：開檔走 wasm 路徑', false, `能力閘門未能重新打開（實讀 ${gate3}）`);
    } else {
      resetLogs();
      const w3 = await cdp.eval(`(async () => {
        const bytes = new Uint8Array(${PPTX_LITERAL});
        const ok = Boolean(await window.QSlidesShell.openFile(bytes, 'wasm-chunks-probe.pptx'));
        const st = window.QSlidesShell.core.getState();
        const texts = st.slides.flatMap((s) => (s.elements || []).map((e) => e.text || e.placeholderLabel || ''));
        return {
          ok,
          slideCount: st.slides.length,
          texts,
          kinds: st.slides.flatMap((s) => (s.elements || []).map((e) => e.kind)),
          loaded: window.__wasmChunkModuleLoaded || 0,
          init: window.__wasmChunkInitCalls || 0,
          used: window.__wasmChunkUsed || 0,
          freed: window.__wasmChunkFree || 0,
        };
      })()`);
      const problems = [];
      if (w3.__ex) problems.push(`頁面例外：${w3.__ex}`);
      const v = w3.value || {};
      if (!v.ok) problems.push('openFile 回傳 false（分塊在場卻開不了檔）');
      if (!(v.loaded > 0)) problems.push('stub 模組從未被打入＝分塊路徑是進不去的死代碼');
      if (!(v.init > 0)) problems.push('膠水管線 default() 未被呼叫＝初始化沒跑');
      if (!(v.used > 0)) problems.push('WasmPptxDoc 未被 new＝分塊在場卻沒走 wasm');
      if (!(v.freed > 0)) problems.push('doc.free() 未被呼叫＝資源釋放路徑失靈');
      if (!v.texts.some((t) => String(t).includes('WASM_CHUNK_STUB_SENTINEL'))) {
        problems.push(`內容非 stub 產出（可能偷偷走回 JS 解析器）：${JSON.stringify(v.texts).slice(0, 160)}`);
      }
      if (!(v.slideCount >= 1)) problems.push('簡報 0 頁');
      const errs3 = unexpectedErrors();
      if (errs3.length) problems.push(`非預期 console 錯誤 ${errs3.length} 則：${errs3.slice(0, 2).join(' ; ')}`);
      lamp('W3 假分塊態：開檔走 wasm 路徑（stub 四旗標＋內容可判別）＋零非預期錯誤', problems.length === 0,
        problems.length ? problems.join('｜')
          : `打入=${v.loaded} init=${v.init} new=${v.used} free=${v.freed}、內容含 SENTINEL、元素型=${[...new Set(v.kinds || [])].join('/')}`);
      const w3reqs = chunkRequests(/vendor\/pkg-pptx\/quire_web_pptx\.js/);
      lamp('W3b 假分塊態確實以 200 打到分塊路由（非降級冒充）',
        w3reqs.length >= 1 && w3reqs.every((r) => r.status === 200),
        `分塊請求 ${w3reqs.length} 次，狀態碼 ${w3reqs.map((r) => r.status).join('/') || '（無）'}`);
    }
  }
  overlay.delete(PPTX_CHUNK_URL);

  // ════════════ 組三：xlsx 同型（線上態＋降級鎖最小化臂）════════════
  if (!await loadPage(`${BASE}/sheet.html`)) {
    lamp('W4 xlsx 線上態開檔成功走 JS 路徑', false, 'sheet.html 載入逾時（window.QSheetShell 未掛上）');
  } else {
    const gate4 = await readGate();
    if (!gateClosed(gate4)) {
      lamp('W4 xlsx 線上態開檔成功走 JS 路徑', false, `預設閘門旗標非關閉（實得 ${gate4}）`);
    } else {
      resetLogs();
      const w4 = await cdp.eval(`(async () => {
        const bytes = new Uint8Array(${XLSX_LITERAL});
        // 留意：QSheetShell.openFile 走 openFileBytes，它**不回傳值**（Slides 那側回傳
        // 布林）。故本燈不拿回傳值當判準——改用「模型真的被換掉」這條可觀察事實：檔名、
        // 工作表名、格內容三者都要變成語料內容（換檔名 3 次也是為了能辨認最後一次真的生效）。
        const names = ['wasm-chunks-probe-0.xlsx', 'wasm-chunks-probe-1.xlsx', 'wasm-chunks-probe-2.xlsx'];
        for (const nm of names) await window.QSheetShell.openFile(bytes, nm);
        const st = window.QSheetShell.getState();
        const sheet = window.QSheetShell.core.activeSheet;
        const cells = [];
        if (sheet && sheet.cells) for (const [k, val] of sheet.cells) cells.push(k + '=' + (val && val.raw));
        return {
          fileName: st.fileName || '',
          sheetNames: st.sheetNames || [],
          cells,
          used: window.__xlsxChunkUsed || 0,
        };
      })()`);
      const xlsxReqsClosed = chunkRequests(/vendor\/pkg-xlsx\/quire_web_xlsx\.js/);
      const problems = [];
      if (w4.__ex) problems.push(`頁面例外：${w4.__ex}`);
      const v = w4.value || {};
      if (!String(v.fileName).includes('wasm-chunks-probe-2')) problems.push(`最後一次開檔未生效（fileName=${v.fileName}）`);
      if (!(v.sheetNames || []).length) problems.push('工作表清單為空');
      const got = (v.cells || []).join(',');
      if (!got.includes('降級鎖')) problems.push(`格內容非語料：${got.slice(0, 120) || '（0 格）'}`);
      if (v.used) problems.push(`閘門關閉態卻執行到 xlsx 分塊代碼（used=${v.used}）`);
      const errs4 = unexpectedErrors();
      if (errs4.length) problems.push(`非預期 console 錯誤 ${errs4.length} 則：${errs4.slice(0, 2).join(' ; ')}`);
      if (cdp.chunkNetErrors.length > xlsxReqsClosed.length) {
        problems.push(`xlsx 分塊 404 噪音 ${cdp.chunkNetErrors.length} 則 > 請求 ${xlsxReqsClosed.length} 次＝白名單被濫用`);
      }
      lamp('W4 xlsx 線上態開檔成功走 JS 路徑＋零請求＋零非預期錯誤', problems.length === 0 && xlsxReqsClosed.length === 0,
        problems.length ? problems.join('｜')
          : `3 次開檔皆生效（fileName=${v.fileName}）、工作表=${(v.sheetNames || []).join('/')}、分塊請求 ${xlsxReqsClosed.length} 次（預期 0）`);

      // xlsx 降級鎖最小化臂（卡面「同型最小化一臂即可」）：開閘門、分塊缺件。
      const gateX = await setGate(true);
      if (gateX !== GATE_ON) {
        lamp('W4b xlsx 降級鎖＋快取鎖', false, `能力閘門未能打開（實讀 ${gateX}）`);
      } else {
        resetLogs();
        const w4b = await cdp.eval(`(async () => {
          const bytes = new Uint8Array(${XLSX_LITERAL});
          const names = ['wasm-chunks-probe-b0.xlsx', 'wasm-chunks-probe-b1.xlsx', 'wasm-chunks-probe-b2.xlsx'];
          for (const nm of names) await window.QSheetShell.openFile(bytes, nm);
          const st = window.QSheetShell.getState();
          const sheet = window.QSheetShell.core.activeSheet;
          const cells = [];
          if (sheet && sheet.cells) for (const [k, val] of sheet.cells) cells.push(k + '=' + (val && val.raw));
          return {
            fileName: st.fileName || '',
            cells,
            used: window.__xlsxChunkUsed || 0,
          };
        })()`);
        const xlsxReqsOpen = chunkRequests(/vendor\/pkg-xlsx\/quire_web_xlsx\.js/);
        const xProblems = [];
        if (w4b.__ex) xProblems.push(`頁面例外：${w4b.__ex}`);
        const xv = w4b.value || {};
        if (!String(xv.fileName).includes('wasm-chunks-probe-b2')) xProblems.push(`閘門開後開檔失效（fileName=${xv.fileName}）＝降級鎖失效`);
        const xgot = (xv.cells || []).join(',');
        if (!xgot.includes('降級鎖')) xProblems.push(`降級後格內容非語料：${xgot.slice(0, 120) || '（0 格）'}`);
        if (xv.used) xProblems.push(`分塊缺件卻執行到 xlsx 分塊代碼（used=${xv.used}）`);
        if (xlsxReqsOpen.length !== 1) xProblems.push(`對 pkg-xlsx 膠水管線的請求數=${xlsxReqsOpen.length}（預期恰好 1）`);
        if (xlsxReqsOpen.length && !xlsxReqsOpen.every((r) => r.status === 404)) {
          xProblems.push(`探測狀態碼非 404：${xlsxReqsOpen.map((r) => r.status).join('/')}`);
        }
        const errsX = unexpectedErrors();
        if (errsX.length) xProblems.push(`非預期 console 錯誤 ${errsX.length} 則：${errsX.slice(0, 2).join(' ; ')}`);
        if (cdp.chunkNetErrors.length > xlsxReqsOpen.length) {
          xProblems.push(`xlsx 分塊 404 噪音 ${cdp.chunkNetErrors.length} 則 > 請求 ${xlsxReqsOpen.length} 次＝白名單被濫用`);
        }
        lamp('W4b xlsx 降級鎖＋快取鎖（閘門開、分塊缺件：仍走 JS 路徑且只打 1 次請求）', xProblems.length === 0,
          xProblems.length ? xProblems.join('｜')
            : `3 次開檔皆生效、請求恰好 1 次（狀態碼 ${xlsxReqsOpen.map((r) => r.status).join('/')}）`);
      }
    }
  }

  const failed = results.filter((r) => !r.ok);
  if (OUT) {
    try {
      fs.mkdirSync(path.dirname(OUT), { recursive: true });
      fs.writeFileSync(OUT, JSON.stringify({
        arm: BUGGY ? 'BUGGY' : 'GOOD', root: realRoot, state,
        counts: {
          pptxReqsGateClosed: pptxReqsClosed.length,
          pptxReqsGateOpen: pptxReqsOpen.length,
        },
        results,
      }, null, 2));
    } catch (e) { console.error(`（逐燈 JSON 匯出失敗：${e.message}）`); }
  }
  console.log('='.repeat(72));
  console.log(`v12_wasm_chunks_probe：${BUGGY ? 'BUGGY 對照臂' : 'GOOD 主臂'} ${results.length - failed.length}/${results.length} 盞亮${failed.length ? `（紅：${failed.map((f) => f.name.split(' ')[0]).join('、')}）` : ''}`);
  process.exit(failed.length ? 1 : 0);
} catch (err) {
  console.error(`❌ v12_wasm_chunks_probe 執行例外：${err?.stack || err}`);
  process.exit(2);
}
