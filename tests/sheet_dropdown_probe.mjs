#!/usr/bin/env node
/**
 * sheet_dropdown_probe.mjs — Quire 試算表 Ribbon「字體家族」下拉選單考題
 *
 * 存在理由：sheet.html 既有下拉只有字級／數值格式／縮放，沒有字體家族；core 命令面
 * 也缺 format.fontFamily。本探針以真瀏覽器逐條鎖住：
 *   1) Ribbon 內存在 <select id="sel-fontfamily">、選項 >=6、首項為「不覆寫」語意，
 *      且涵蓋專案既有字型堆疊實際使用的常見字體。
 *   2) 改變下拉 → 真的派發 format.fontFamily 命令（攔截 core.onCommand 驗命令名與 payload）。
 *   3) 選取範圍變更 → #sel-fontfamily 依錨定儲存格字體回填（含回到首項的情形）。
 *   4) 寫入後可從 model 與「匯出 .xlsx 的 xl/styles.xml」兩層取證字體名稱，並可再匯入。
 *   5) 機械 a11y：Ribbon 內每個 <select> 都有非空 aria-label。
 *   6) 1280 桌面與 390 手機態皆不因新增下拉造成頁面橫向溢出或列高折行。
 *
 * BUGGY 對照臂（本檔內建，使用 git archive HEAD 建對照樹，與既有探針同紀律）：
 *   SHEET_DD_BUGGY=1 → 移除 change 監聽，命令派發鎖必紅。
 *   SHEET_DD_BUGGY=2 → 回填改成恆寫首項，選取回填鎖必紅。
 *   兩臂都只從 HEAD 取樹再改一小段；若 HEAD 尚未包含本卡實作（mutation 目標找不到），
 *   探針會明確 rc=2，不以「改不到」冒充鑑別力。
 *
 * env：SHEET_DD_URL（外部站，優先）／SHEET_DD_ROOT（自起站要 serve 的根）
 *      SHEET_DD_HTTP_PORT／SHEET_DD_CDP_PORT／CHROME_BIN／SHEET_DD_OUT
 *      SHEET_DD_BUGGY=1|2（對照臂；優先於 SHEET_DD_ROOT）
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUGGY = process.env.SHEET_DD_BUGGY || '';
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const OUT_DIR = process.env.SHEET_DD_OUT || '/tmp/sheet-dd-probe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
};

function makeBuggyTree(arm) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sheet-dd-buggy${arm}-`));
  const tar = execFileSync('git', ['archive', 'HEAD'], { cwd: REPO, maxBuffer: 256 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  const uiPath = path.join(dir, 'js/qsheet-ui.js');
  let src = fs.readFileSync(uiPath, 'utf8');

  if (arm === '1') {
    const lines = src.split('\n');
    const idx = lines.findIndex((l) => l.includes("sel-fontfamily')") && l.includes("addEventListener('change'"));
    if (idx < 0) {
      console.error('❌ BUGGY 臂 1：HEAD 的 qsheet-ui.js 找不到 sel-fontfamily change 監聽（HEAD 尚未包含本卡實作？先 commit 再跑對照臂）。');
      process.exit(2);
    }
    lines.splice(idx, 1);
    src = lines.join('\n');
  } else if (arm === '2') {
    const target = "if (fontFamilySel) fontFamilySel.value = sty.fontFamily || '';";
    if (!src.includes(target)) {
      console.error('❌ BUGGY 臂 2：HEAD 的 qsheet-ui.js 找不到字體回填行（HEAD 尚未包含本卡實作？先 commit 再跑對照臂）。');
      process.exit(2);
    }
    src = src.replace(target, "if (fontFamilySel) fontFamilySel.value = '';");
  } else {
    console.error(`❌ 未知的 SHEET_DD_BUGGY=${arm}（只接受 1 或 2）`);
    process.exit(2);
  }
  fs.writeFileSync(uiPath, src, 'utf8');
  return dir;
}

const ROOT = BUGGY
  ? makeBuggyTree(BUGGY)
  : (process.env.SHEET_DD_ROOT ? path.resolve(process.env.SHEET_DD_ROOT) : REPO);
const EXTERNAL_BASE = (process.env.SHEET_DD_URL || '').replace(/\/$/, '');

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
  throw new Error(`找不到可用埠（從 ${start} 起）`);
}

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
        if (!fs.existsSync(cand)) { res.writeHead(404); res.end('Not Found'); return; }
        const st = fs.statSync(cand);
        if (st.isDirectory()) cand = path.join(cand, 'index.html');
        if (!fs.existsSync(cand) || !fs.statSync(cand).isFile()) {
          res.writeHead(404); res.end('Not Found'); return;
        }
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(cand).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        fs.createReadStream(cand).pipe(res);
      } catch {
        res.writeHead(500); res.end('Internal Error');
      }
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ server: srv, port: srv.address().port }));
  });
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
        const p = this.pending.get(d.id);
        this.pending.delete(d.id);
        if (d.error) p.reject(new Error(`${p.method}：${JSON.stringify(d.error)}`));
        else p.resolve(d.result);
        return;
      }
      if (d.method === 'Runtime.consoleAPICalled' && d.params?.type === 'error') {
        const txt = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(txt);
      } else if (d.method === 'Runtime.exceptionThrown') {
        const ex = d.params?.exceptionDetails;
        this.exceptions.push(String(ex?.exception?.description || ex?.text || '未知例外'));
      } else if (d.method === 'Page.javascriptDialogOpening') {
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, { resolve, reject, method });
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
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout: 20000,
    });
    if (r?.exceptionDetails) {
      throw new Error(`頁面例外：${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r?.result?.value;
  }
}

let httpHandle = null;
let chromeChild = null;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-dd-cdp-'));
const cleanup = () => {
  try { httpHandle?.server?.close(); } catch { /* 忽略 */ }
  try { chromeChild?.kill('SIGKILL'); } catch { /* 忽略 */ }
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
};
process.on('exit', cleanup);

const results = [];
const pass = (name, detail) => { results.push({ name, ok: true, detail }); console.log(`  ✓ ${name}｜${detail}`); };
const fail = (name, detail) => { results.push({ name, ok: false, detail }); console.log(`  ✗ ${name}｜${detail}`); };
const info = (name, detail) => console.log(`  · ${name}｜${detail}`);

/** 讀 STORE 型 ZIP（qsheet-xlsx 的 writeZipStore 一律 STORE）取出成員文字。 */
function readStoreZipEntries(buf) {
  const entries = new Map();
  let off = 0;
  while (off + 30 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    const data = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) entries.set(name, data.toString('utf8'));
    off = dataStart + compSize;
  }
  return entries;
}

const summary = {};
try {
  let baseUrl = EXTERNAL_BASE;
  let fingerprint = '外部站（SHEET_DD_URL）';
  if (!baseUrl) {
    httpHandle = await startStaticServer(ROOT);
    baseUrl = `http://127.0.0.1:${httpHandle.port}`;
    const served = await (await fetch(`${baseUrl}/js/qsheet-ui.js`)).text();
    const local = fs.readFileSync(path.join(ROOT, 'js/qsheet-ui.js'), 'utf8');
    if (served !== local) {
      console.error('❌ 自起站內容指紋不符被測樹 js/qsheet-ui.js，拒絕繼續');
      process.exit(1);
    }
    fingerprint = `serve==${ROOT} (qsheet-ui.js)`;
  }

  const cdpPort = Number(process.env.SHEET_DD_CDP_PORT || await pickPort(9361));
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
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  const setViewport = async (width, height, dpr, mobile) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: mobile ? 5 : 1 });
    await sleep(250);
  };
  const goto = async (url) => {
    await cdp.send('Page.navigate', { url });
    for (let i = 0; i < 80; i += 1) {
      if (await cdp.eval('document.readyState').catch(() => '') === 'complete') break;
      await sleep(150);
    }
    await sleep(400);
  };
  const waitFor = async (expr, timeoutMs = 12000, step = 200) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const v = await cdp.eval(expr).catch(() => null);
      if (v) return v;
      await sleep(step);
    }
    return null;
  };

  console.log('='.repeat(72));
  console.log(` sheet 字體家族下拉探針${BUGGY ? `（BUGGY 對照臂 ${BUGGY}）` : ''}`);
  console.log(` 來源指紋：${fingerprint}`);
  console.log('='.repeat(72));

  await setViewport(1280, 800, 1, false);
  cdp.consoleErrors.length = 0;
  cdp.exceptions.length = 0;
  await goto(`${baseUrl}/sheet.html?sample=1`);
  const booted = await waitFor(`!!(window.QSheetShell && window.QSheetShell.core && document.getElementById('sel-fontfamily'))`, 15000);
  if (!booted) {
    fail('D0 試算表啟動且字體下拉存在', 'QSheetShell／core／#sel-fontfamily 未就緒');
    throw new Error('未啟動，後續斷言無效');
  }

  // ── D1：控制項存在、原生 select、選項數與首項語意 ──
  const d1 = await cdp.eval(`(function(){
    const sel = document.getElementById('sel-fontfamily');
    const opts = sel ? Array.from(sel.options) : [];
    return {
      exists: !!sel,
      inRibbon: !!(sel && sel.closest('.qs-ribbon')),
      tag: sel ? sel.tagName : null,
      optionCount: opts.length,
      firstValue: opts[0] ? opts[0].value : null,
      firstText: opts[0] ? opts[0].textContent.trim() : null,
      selectedIndex: sel ? sel.selectedIndex : -1,
      values: opts.map((o) => o.value),
      labels: opts.map((o) => o.textContent.trim()),
    };
  })()`);
  summary.d1 = d1;
  if (!d1.exists || !d1.inRibbon) fail('D1 Ribbon 內存在 #sel-fontfamily', JSON.stringify(d1));
  else if (d1.tag !== 'SELECT') fail('D1 Ribbon 內存在 #sel-fontfamily', `tag=${d1.tag}（必須原生 SELECT）`);
  else if (d1.optionCount < 6) fail('D1 字體選項數 >=6', `optionCount=${d1.optionCount}`);
  else if (d1.firstValue !== '' || !/不覆寫|預設/.test(d1.firstText || '')) fail('D1 首項為「不覆寫」語意', `firstValue=${JSON.stringify(d1.firstValue)} firstText=${JSON.stringify(d1.firstText)}`);
  else pass('D1 字體下拉存在、原生 select、選項 >=6 且首項不覆寫', `${d1.optionCount} 項、首項「${d1.firstText}」value=""、位於 Ribbon`);

  // ── D2：選項涵蓋專案既有字型堆疊實際使用的常見字體 ──
  const requiredFamilies = ['Microsoft JhengHei', 'DFKai-SB', 'Noto Sans TC', 'Arial', 'Calibri', 'Times New Roman'];
  const missingFamilies = requiredFamilies.filter((f) => !(d1.values || []).includes(f));
  summary.d2 = { requiredFamilies, missingFamilies };
  if (missingFamilies.length) fail('D2 涵蓋微軟正黑體／標楷體／思源黑體／Arial／Calibri／Times New Roman', `缺少：${missingFamilies.join('、')}`);
  else pass('D2 常見字體選項齊備', requiredFamilies.join('、'));

  const fontAvail = await cdp.eval(`(function(){
    const sel = document.getElementById('sel-fontfamily');
    const out = {};
    for (const o of Array.from(sel.options)) {
      if (!o.value) continue;
      try { out[o.value] = document.fonts.check('12px "' + o.value + '"'); }
      catch { out[o.value] = null; }
    }
    return out;
  })()`);
  summary.fontAvail = fontAvail;
  info('字型實際可用性（document.fonts.check）', JSON.stringify(fontAvail));

  // ── D3：a11y 機械鎖，Ribbon 內每個 select 都要有 aria-label ──
  const a11y = await cdp.eval(`(function(){
    const list = Array.from(document.querySelectorAll('.qs-ribbon select'));
    return list.map((s) => ({ id: s.id || null, aria: (s.getAttribute('aria-label') || '').trim() }));
  })()`);
  const badA11y = (a11y || []).filter((s) => !s.aria);
  summary.a11y = a11y;
  if (!a11y || a11y.length === 0) fail('D3 Ribbon 每個 select 皆有 aria-label', 'Ribbon 內查無 select');
  else if (badA11y.length) fail('D3 Ribbon 每個 select 皆有 aria-label', `漏 aria-label：${JSON.stringify(badA11y)}`);
  else pass('D3 Ribbon 每個 select 皆有 aria-label', `${a11y.map((s) => `${s.id}="${s.aria}"`).join('、')}`);

  // ── D4：change 事件派發 format.fontFamily（攔截 core.onCommand 驗命令與 payload）──
  await cdp.eval(`(function(){
    const c = window.QSheetShell.core;
    window.__ddEvents = [];
    if (!c.__ddOrigOnCommand) c.__ddOrigOnCommand = c.onCommand.bind(c);
    c.onCommand = function(cmd, payload, req) {
      window.__ddEvents.push({ cmd: cmd, payload: payload, req: req });
      return c.__ddOrigOnCommand(cmd, payload, req);
    };
    return true;
  })()`);
  const d4 = await cdp.eval(`(function(){
    const c = window.QSheetShell.core;
    c.setSelection(2, 2);
    const sel = document.getElementById('sel-fontfamily');
    sel.value = 'DFKai-SB';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const hit = window.__ddEvents.find((e) => e.cmd === 'format.fontFamily') || null;
    const style = (c.getCell(c.activeSheetIndex, 2, 2) || {}).style || {};
    const td = document.querySelector('td.qs-cell[data-r="2"][data-c="2"]');
    return {
      hit: hit,
      modelFontFamily: style.fontFamily || null,
      tdInlineFontFamily: td ? td.style.fontFamily : null,
      selectValue: sel.value,
    };
  })()`);
  summary.d4 = d4;
  if (!d4.hit) fail('D4 改變字體會派發 format.fontFamily 命令', `攔截到的命令：${JSON.stringify((await cdp.eval('window.__ddEvents')))}`);
  else if (d4.hit.payload !== 'DFKai-SB') fail('D4 format.fontFamily payload 正確', `payload=${JSON.stringify(d4.hit.payload)}`);
  else pass('D4 change → format.fontFamily 命令派發', `cmd=format.fontFamily、payload=${JSON.stringify(d4.hit.payload)}、req=${JSON.stringify(d4.hit.req)}`);

  // ── D5：model 與 DOM 渲染層都吃到字體名稱 ──
  summary.d5 = { modelFontFamily: d4.modelFontFamily, tdInlineFontFamily: d4.tdInlineFontFamily };
  if (d4.modelFontFamily !== 'DFKai-SB') fail('D5 model 層寫入 cell.style.fontFamily', `model=${JSON.stringify(d4.modelFontFamily)}`);
  else if (!String(d4.tdInlineFontFamily || '').includes('DFKai-SB')) fail('D5 DOM 渲染層套用 font-family', `td.style.fontFamily=${JSON.stringify(d4.tdInlineFontFamily)}`);
  else pass('D5 model 與 DOM 渲染層皆寫入字體名稱', `model=${d4.modelFontFamily}、td.style.fontFamily=${d4.tdInlineFontFamily}`);

  // ── D6：序列化取證——匯出的 .xlsx 內 xl/styles.xml 必須帶 <name val="DFKai-SB"/> ──
  const b64 = await cdp.eval(`(function(){
    const bytes = window.QSheetShell.exportXlsx();
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  })()`);
  const zipBuf = Buffer.from(String(b64 || ''), 'base64');
  const entries = readStoreZipEntries(zipBuf);
  const stylesXml = entries.get('xl/styles.xml') || '';
  const hasFontName = /<name\b[^>]*\bval="DFKai-SB"/.test(stylesXml);
  summary.d6 = { zipBytes: zipBuf.length, stylesXmlBytes: stylesXml.length, hasFontName };
  if (!stylesXml) fail('D6 序列化取證：匯出 .xlsx 含 xl/styles.xml', `zip 成員=${[...entries.keys()].join(',')}`);
  else if (!hasFontName) fail('D6 序列化取證：xl/styles.xml 保留字體名稱', `styles.xml 內查無 <name val="DFKai-SB"/>（取證層＝匯出產物 xl/styles.xml）`);
  else pass('D6 序列化取證：匯出 .xlsx 的 xl/styles.xml 保留字體名稱', `取證層＝匯出產物 xl/styles.xml，找到 <name val="DFKai-SB"/>（${stylesXml.length} bytes）`);

  // ── D7：匯入往返——把剛匯出的 bytes 再解析，字體名稱要回來 ──
  const rt = await cdp.eval(`(async function(){
    const bytes = window.QSheetShell.exportXlsx();
    const m = await import('./js/qsheet-xlsx.js');
    const wb = await m.importXlsxBytes(bytes);
    const cell = wb.sheets[0].cells.get('2,2');
    return cell && cell.style ? (cell.style.fontFamily || null) : null;
  })()`);
  summary.d7 = { importedFontFamily: rt };
  if (rt !== 'DFKai-SB') fail('D7 匯入往返取證：importXlsxBytes 讀回字體名稱', `imported=${JSON.stringify(rt)}（取證層＝匯入器解析後的 model）`);
  else pass('D7 匯入往返取證：字體名稱可讀回', '取證層＝importXlsxBytes 解析後的 sheets[0].cells["2,2"].style.fontFamily=DFKai-SB');

  // ── D8：選取回填鎖（DFKai → Arial → 不覆寫）──
  const d8 = await cdp.eval(`(function(){
    const c = window.QSheetShell.core;
    const sel = document.getElementById('sel-fontfamily');
    c.setSelection(3, 3);
    c.onCommand('format.fontFamily', 'Arial');
    c.setSelection(2, 2);
    const vBackToDfkai = sel.value;
    c.setSelection(3, 3);
    const vArial = sel.value;
    c.setSelection(4, 4);
    c.onCommand('format.fontFamily', '');
    const vDefault = sel.value;
    return { vBackToDfkai: vBackToDfkai, vArial: vArial, vDefault: vDefault };
  })()`);
  summary.d8 = d8;
  if (d8.vBackToDfkai !== 'DFKai-SB') fail('D8 選取到已設字體儲存格會回填 DFKai-SB', `value=${JSON.stringify(d8.vBackToDfkai)}`);
  else if (d8.vArial !== 'Arial') fail('D8 選取到另一字體儲存格會回填 Arial', `value=${JSON.stringify(d8.vArial)}`);
  else if (d8.vDefault !== '') fail('D8 選取未設字體儲存格會回到不覆寫首項', `value=${JSON.stringify(d8.vDefault)}`);
  else pass('D8 選取變更回填鎖', 'DFKai-SB → Arial → 不覆寫（value=""）逐段正確');

  // ── D9：1280 桌面態版位不溢出、不折行 ──
  const d9 = await cdp.eval(`(function(){
    const sel = document.getElementById('sel-fontfamily');
    sel.scrollIntoView({ block: 'nearest', inline: 'center' });
    const r = sel.getBoundingClientRect();
    const row = sel.closest('.qs-row');
    const rr = row ? row.getBoundingClientRect() : null;
    return {
      innerWidth: innerWidth,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      selWidth: Math.round(r.width), selHeight: Math.round(r.height),
      rowHeight: rr ? Math.round(rr.height) : -1,
      inViewport: r.left >= -1 && r.right <= innerWidth + 1,
    };
  })()`);
  summary.d9 = d9;
  if (d9.pageOverflow > 1) fail('D9 1280 桌面態無頁面橫向溢出', `pageOverflow=${d9.pageOverflow}px`);
  else if (!d9.inViewport) fail('D9 1280 桌面態字體下拉完整可見', JSON.stringify(d9));
  else if (d9.selWidth > 140 || d9.selHeight > 26 || d9.rowHeight > 30) fail('D9 1280 桌面態字體列不折行', JSON.stringify(d9));
  else pass('D9 1280 桌面態版位正常', `寬=${d9.selWidth}px 高=${d9.selHeight}px、列高=${d9.rowHeight}px、pageOverflow=${d9.pageOverflow}px`);

  // ── D10：390 手機態（行動抽屜開啟）版位不溢出、不折行 ──
  await setViewport(390, 844, 3, true);
  await goto(`${baseUrl}/sheet.html?sample=1`);
  await waitFor(`!!(window.QSheetShell && window.QSheetShell.core && document.getElementById('sel-fontfamily'))`, 15000);
  const d10 = await cdp.eval(`(function(){
    const app = document.getElementById('qsheet-app');
    app.classList.add('is-mobile-drawer-open');
    const sel = document.getElementById('sel-fontfamily');
    sel.scrollIntoView({ block: 'nearest', inline: 'center' });
    const r = sel.getBoundingClientRect();
    const row = sel.closest('.qs-row');
    const rr = row ? row.getBoundingClientRect() : null;
    const out = {
      innerWidth: innerWidth,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      selWidth: Math.round(r.width), selHeight: Math.round(r.height),
      rowHeight: rr ? Math.round(rr.height) : -1,
      inViewport: r.left >= -1 && r.right <= innerWidth + 1,
      ribbonDisplay: getComputedStyle(document.querySelector('.qs-ribbon')).display,
    };
    app.classList.remove('is-mobile-drawer-open');
    return out;
  })()`);
  summary.d10 = d10;
  if (d10.ribbonDisplay === 'none') fail('D10 390 手機態抽屜可開啟 Ribbon', JSON.stringify(d10));
  else if (d10.pageOverflow > 1) fail('D10 390 手機態無頁面橫向溢出', `pageOverflow=${d10.pageOverflow}px`);
  else if (!d10.inViewport) fail('D10 390 手機態字體下拉完整可見', JSON.stringify(d10));
  else if (d10.selWidth > 140 || d10.selHeight > 26 || d10.rowHeight > 30) fail('D10 390 手機態字體列不折行', JSON.stringify(d10));
  else pass('D10 390 手機態版位正常', `寬=${d10.selWidth}px 高=${d10.selHeight}px、列高=${d10.rowHeight}px、pageOverflow=${d10.pageOverflow}px`);

  // ── D11：全程零未捕獲頁面例外（console.error 另計，避免第三方背景噪音誤殺）──
  summary.exceptions = cdp.exceptions.slice();
  if (cdp.exceptions.length) fail('D11 全程零未捕獲頁面例外', JSON.stringify(cdp.exceptions.slice(0, 3)));
  else pass('D11 全程零未捕獲頁面例外', `exceptionThrown=0（console.error=${cdp.consoleErrors.length}，不列入本燈）`);
} catch (e) {
  fail('探針執行緒例外', String((e && e.message) || e).slice(0, 400));
}

const red = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(OUT_DIR, `evidence-sheet-dd${BUGGY ? `-buggy${BUGGY}` : ''}.json`), JSON.stringify({ buggy: BUGGY || null, lights: results, summary }, null, 2));
console.log(`\n=== sheet 字體下拉探針${BUGGY ? `（BUGGY ${BUGGY}）` : ''}：${results.length - red}/${results.length} 綠｜rc=${red ? 1 : 0}｜證據 ${OUT_DIR}/evidence-sheet-dd${BUGGY ? `-buggy${BUGGY}` : ''}.json ===`);
process.exit(red ? 1 : 0);
