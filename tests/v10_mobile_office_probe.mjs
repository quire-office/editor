/**
 * v10_mobile_office_probe.mjs — 外部包 v10（全系列手機版 Office 行動操作模式）考題
 *
 * 存在理由：v10 宣稱「嚴格收束 @media(max-width:768px)、桌面態不變、JS 動態掛載拇指列」。
 * 既有探針family 完全沒有一盞燈打過這些路徑 ⇒ 全部宣稱等於零證據。本探針逐條實測：
 *   桌面態（1280）：三個 mobile bar 存在但 display:none ＋ Ribbon 可見（零回歸正向鎖）
 *   手機態（390）：拇指列顯示、頂欄 46px 生效、抽屜 class 切換且抽屜內工具鈕可點
 *   Docs 手機開檔自動縮放：zoom:set:<pct> 生效且紙張零水平溢出
 *   底部列按鈕**真的派發命令**（core commandLog 有 format:* 記錄，禁「有渲染就好」）
 *   符號衛生：v10 新增段不得含 ▲▼⋯（用戶設計規範：界面不用 emoji/符號字元）
 *   CSS 封閉性：v10 新增規則必須全部落在 @media(max-width:768px) 內（大括號深度法）
 *
 * 鑑別力（比照本倉 s9/u6 紀律）：`V10_BUGGY=1` 經 Page.addScriptToEvaluateOnNewDocument
 * 注入 `window.process.env.V10_BUGGY`（先於頁內任何腳本），產品碼的掛載閘短路 ⇒
 * 手機態各燈必紅。同一支探針、同一棵樹、只多一顆 env 就翻紅，才算證明燈由掛載驅動。
 * 內容級斷言（CSS/JS 文字掃描）一律 **fetch 被測 origin**，禁 readFileSync 自己樹——
 * 否則 BUGGY 對照臂照綠，整個鑑別力證明變成劇場。
 *
 * env：V10_URL／V10_HTTP_PORT（預設 8926）／V10_CDP_PORT（預設 9326）／CHROME_BIN／
 *      V10_BUGGY=1（BUGGY 對照臂）／V10_SHOTS=1（順帶拍 QC 截圖）／V10_OUT（證據目錄）
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_PORT = process.env.V10_HTTP_PORT || '8926';
const BASE = (process.env.V10_URL || `http://127.0.0.1:${HTTP_PORT}/`).replace(/\/$/, '');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const CDP_PORT = process.env.V10_CDP_PORT || '9326';
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const BUGGY = process.env.V10_BUGGY === '1';
const SHOTS = process.env.V10_SHOTS === '1';
const OUT_DIR = process.env.V10_OUT || '/tmp/v10-mobile-probe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 證據落檔前必建目錄（踩過：寫 evidence 時 ENOENT 假紅）
fs.mkdirSync(OUT_DIR, { recursive: true });
const shotDir = path.join(OUT_DIR, 'shots');
if (SHOTS) fs.mkdirSync(shotDir, { recursive: true });

const ownServer = !process.env.V10_URL;
// 自起站綁定自證（t_b3f6abac，實錄 t_d4a2c47e）：舊版只有「埠有人在聽」半道閘，缺「我們自己
// 的子進程真的活著」與「serve 的內容＝本樹」兩道——埠被佔時 python 死掉，測的仍是佔用者
// （殭屍站）＝假紅／假綠。三道閘見 tests/lib/self_serve_gate.mjs；碰撞＝明確報錯（換埠請顯式
// 給 V10_HTTP_PORT），不自動換埠。
const httpGate = ownServer ? await ensureOwnStaticServer({
  root: ROOT, port: Number(HTTP_PORT), envName: 'V10_HTTP_PORT', page: 'word.html', label: 'v10_mobile_office_probe',
}) : null;
if (!ownServer) console.log(`[注意] V10_URL 顯式指向外部站 ${process.env.V10_URL}（自起站指紋自證不適用）。`);
const server = httpGate ? httpGate.child : null;

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
      // 探針會真打字／弄髒文件後程式化換頁：must auto-accept beforeunload 原生框，
      // 否則 Page.navigate 永久 pending（u6 血痕，非弱化產品行為）
      if (d.method === 'Page.javascriptDialogOpening') {
        try { this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); } catch {}
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 25000);
    });
  }
}

const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };
const info = (n, d) => console.log(`  · ${n}｜${d}`);

// ── Chrome（一律自起、自帶 --disable-dev-shm-usage：CI runner /dev/shm 只有 64MB）──
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v10-probe-'));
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

// BUGGY 對照臂注入：時點先於頁內任何腳本（u6_mac_ime_probe 同款時點保證）
if (BUGGY) {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.process = { env: Object.assign({}, window.process && window.process.env, { V10_BUGGY: "1" }) };`,
  });
}

const goto = async (url) => {
  await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 80; i++) { if (await evalIn('document.readyState') === 'complete') break; await sleep(200); }
  await sleep(350);
};

const setViewport = async (width, height, dpr, mobile) => {
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile });
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: !!mobile, maxTouchPoints: mobile ? 5 : 1 });
  await sleep(350);
};

/** 真滑鼠點擊＋命中驗證（skill 紀律：真實點擊前必 scrollIntoView ＋ assert elementFromPoint） */
const realClick = async (sel) => {
  const pre = await evalIn(`(function(){
    const b = document.querySelector(${JSON.stringify(sel)});
    if (!b) return { err: '查無元素 ' + ${JSON.stringify(sel)} };
    b.scrollIntoView({ block: 'center', inline: 'center' });
    const r = b.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(x, y);
    return {
      x, y, w: Math.round(r.width), h: Math.round(r.height),
      inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1,
      hitOk: !!hit && (hit === b || b.contains(hit)),
      hit: hit ? (hit.tagName + '.' + String(hit.className || '').slice(0, 40)) : 'null',
    };
  })()`);
  if (pre.err) return pre;
  if (!pre.hitOk) return { err: `點擊落點沒命中目標（elementFromPoint=${pre.hit}）`, ...pre };
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pre.x, y: pre.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pre.x, y: pre.y, button: 'left', clickCount: 1 });
  await sleep(140);
  return pre;
};

/** 抽屜／拇指列工具鈕可點性取樣（回報可命中數，不落單單「存在就好」） */
const sampleReachable = async (containerSel, n = 3) => await evalIn(`(function(){
  const c = document.querySelector(${JSON.stringify(containerSel)});
  if (!c) return { err: '查無容器 ' + ${JSON.stringify(containerSel)} };
  const cs = getComputedStyle(c);
  if (cs.display === 'none' || cs.visibility === 'hidden') return { err: '容器不可見 display=' + cs.display };
  const btns = Array.from(c.querySelectorAll('button')).filter((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  });
  const picked = [];
  const step = Math.max(1, Math.floor(btns.length / ${n}));
  for (let i = 0; i < btns.length && picked.length < ${n}; i += step) {
    const b = btns[i];
    b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = b.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
    const hit = document.elementFromPoint(x, y);
    picked.push({
      label: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 14),
      ok: !!hit && (hit === b || b.contains(hit)),
      inVp: r.top >= 0 && r.bottom <= innerHeight + 1,
    });
  }
  return { total: btns.length, picked };
})()`);

const shot = async (name) => {
  if (!SHOTS) return null;
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  // 本 CDP send() 回傳的是整封訊息（evalIn 讀 r.result.result.value 同理）：
  // 截圖 data 在 r.result.data，直接讀 r.data 會是 undefined → Buffer 噴錯（實踩）。
  const b64 = r && r.result && r.result.data;
  if (!b64) throw new Error('截圖回傳無 data 欄位');
  const p = path.join(shotDir, `${name}.png`);
  fs.writeFileSync(p, Buffer.from(b64, 'base64'));
  return p;
};

/** 內容級斷言：從**被測 origin** fetch（禁讀自己樹，否則 BUGGY 臂照綠） */
const fetchSrc = async (p) => {
  const res = await fetch(BASE + p);
  if (!res.ok) throw new Error(`fetch ${p} → HTTP ${res.status}`);
  return await res.text();
};

/**
 * 大括號深度法（規則級，非行級）：把 CSS 拆成頂層條目，回傳「不在任何 @media 內」的
 * 規則（選擇器＋宣告本體）。@media 區塊整體跳過（其內部深度不參與）。
 * 為何規則級而非行級：行級無法判斷「選擇器行本體是 display:none」與「生效規則」的差別。
 */
const topLevelRulesOutsideMedia = (css) => {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const rules = [];
  let i = 0;
  let sel = '';
  const depthOf = [];
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{') {
      const isMedia = /@media\b/.test(sel);
      // 找配對的 }
      let d = 1;
      let j = i + 1;
      while (j < src.length && d > 0) {
        if (src[j] === '{') d++;
        else if (src[j] === '}') d--;
        j++;
      }
      const body = src.slice(i + 1, j - 1);
      if (!isMedia) {
        const selector = sel.trim().replace(/\s+/g, ' ');
        if (selector) rules.push({ selector, body: body.trim().replace(/\s+/g, ' ') });
        // 巢狀（深層）規則：只取最外層本體，深度法已保證這整塊在 media 外
      }
      sel = '';
      i = j;
      depthOf.push(d);
      continue;
    }
    if (ch === '}') { sel = ''; i++; continue; }
    sel += ch;
    i++;
  }
  return rules;
};

/** 規則身分（正規化）：選擇器＋宣告 */
const ruleKey = (r) => `${r.selector}{${r.body.replace(/;\s*$/, '')}}`;

const summary = {};

try {
  // ══════════════════ 桌面態 1280（零回歸正向鎖）══════════════════
  console.log(BUGGY ? '\n=== v10 mobile probe（BUGGY 對照臂：V10_BUGGY=1）===' : '\n=== v10 mobile probe ===');
  await setViewport(1280, 900, 1, false);

  // D1 Docs 桌面：mobile bar 存在但 display:none ＋ Ribbon 可見
  await goto(`${BASE}/word.html?sample=1`);
  for (let i = 0; i < 60; i++) {
    if (await evalIn('!!(window.QWordShell && window.QWordShell.adapter && window.QWordShell.adapter.engine)')) break;
    await sleep(250);
  }
  const d1 = await evalIn(`(function(){
    const bar = document.getElementById('qword-mobile-bar');
    const rib = document.querySelector('.qword-ribbon');
    const rs = rib ? getComputedStyle(rib) : null;
    const rr = rib ? rib.getBoundingClientRect() : null;
    return {
      barExists: !!bar,
      barDisplay: bar ? getComputedStyle(bar).display : '（無元素）',
      ribbonDisplay: rs ? rs.display : '（無元素）',
      ribbonH: rr ? Math.round(rr.height) : 0,
      ribbonW: rr ? Math.round(rr.width) : 0,
      innerW: innerWidth,
    };
  })()`);
  summary.desktop_docs = d1;
  if (!d1.barExists) fail('D1 桌面態 Docs 掛載存在但隱藏', `#qword-mobile-bar 不存在（桌面態掛載迴路斷了）`);
  else if (d1.barDisplay !== 'none') fail('D1 桌面態 Docs 掛載存在但隱藏', `display=${d1.barDisplay}（必須 none）`);
  else if (d1.ribbonDisplay === 'none' || d1.ribbonH < 20) fail('D1 桌面態 Docs 掛載存在但隱藏', `Ribbon 被收掉 display=${d1.ribbonDisplay} h=${d1.ribbonH}`);
  else pass('D1 桌面態 Docs 掛載存在但隱藏', `bar display=none、Ribbon ${d1.ribbonH}px 可見（vw=${d1.innerW}）`);
  await shot('desktop-docs-1280');

  // D2 Sheets 桌面
  await goto(`${BASE}/sheet.html?sample=1`);
  await evalIn('!!window.QSheetShell');
  const d2 = await evalIn(`(function(){
    const bar = document.getElementById('qs-mobile-bar');
    const rib = document.querySelector('.qs-ribbon');
    const rr = rib ? rib.getBoundingClientRect() : null;
    return { barExists: !!bar, barDisplay: bar ? getComputedStyle(bar).display : '（無元素）',
      ribbonDisplay: rib ? getComputedStyle(rib).display : '（無元素）', ribbonH: rr ? Math.round(rr.height) : 0 };
  })()`);
  summary.desktop_sheets = d2;
  if (!d2.barExists) fail('D2 桌面態 Sheets 掛載存在但隱藏', '#qs-mobile-bar 不存在');
  else if (d2.barDisplay !== 'none') fail('D2 桌面態 Sheets 掛載存在但隱藏', `display=${d2.barDisplay}（必須 none）`);
  else if (d2.ribbonDisplay === 'none' || d2.ribbonH < 20) fail('D2 桌面態 Sheets 掛載存在但隱藏', `Ribbon display=${d2.ribbonDisplay} h=${d2.ribbonH}`);
  else pass('D2 桌面態 Sheets 掛載存在但隱藏', `bar display=none、Ribbon ${d2.ribbonH}px 可見`);
  await shot('desktop-sheets-1280');

  // D3 Slides 桌面
  await goto(`${BASE}/slides.html?sample=1`);
  await evalIn('!!window.QSlidesShell');
  const d3 = await evalIn(`(function(){
    const bar = document.getElementById('qp-mobile-bar');
    const tb = document.querySelector('.qp-toolbar');
    const rr = tb ? tb.getBoundingClientRect() : null;
    return { barExists: !!bar, barDisplay: bar ? getComputedStyle(bar).display : '（無元素）',
      tbDisplay: tb ? getComputedStyle(tb).display : '（無元素）', tbH: rr ? Math.round(rr.height) : 0 };
  })()`);
  summary.desktop_slides = d3;
  if (!d3.barExists) fail('D3 桌面態 Slides 掛載存在但隱藏', '#qp-mobile-bar 不存在');
  else if (d3.barDisplay !== 'none') fail('D3 桌面態 Slides 掛載存在但隱藏', `display=${d3.barDisplay}（必須 none）`);
  else if (d3.tbDisplay === 'none' || d3.tbH < 20) fail('D3 桌面態 Slides 掛載存在但隱藏', `工具列 display=${d3.tbDisplay} h=${d3.tbH}`);
  else pass('D3 桌面態 Slides 掛載存在但隱藏', `bar display=none、工具列 ${d3.tbH}px 可見`);
  await shot('desktop-slides-1280');

  // ══════════════════ 手機態 390×844@3 ══════════════════
  await setViewport(390, 844, 3, true);

  // ── M1 Docs 拇指列＋46px 頂欄 ──
  await goto(`${BASE}/word.html?sample=1`);
  for (let i = 0; i < 60; i++) {
    if (await evalIn('!!(window.QWordShell && window.QWordShell.adapter && window.QWordShell.adapter.engine)')) break;
    await sleep(250);
  }
  await sleep(700);
  const m1 = await evalIn(`(function(){
    const bar = document.getElementById('qword-mobile-bar');
    const qat = document.querySelector('.qword-qat');
    const rib = document.querySelector('.qword-ribbon');
    const rb = bar ? bar.getBoundingClientRect() : null;
    const qr = qat ? qat.getBoundingClientRect() : null;
    const btns = bar ? Array.from(bar.querySelectorAll('button')) : [];
    return {
      exists: !!bar, display: bar ? getComputedStyle(bar).display : '（無元素）',
      barH: rb ? Math.round(rb.height) : 0, barBottom: rb ? Math.round(rb.bottom) : 0,
      qatH: qr ? Math.round(qr.height) : 0,
      ribbonDisplay: rib ? getComputedStyle(rib).display : '（無元素）',
      btnCount: btns.length,
      drawerBtn: !!document.getElementById('qword-mobile-drawer-btn'),
      topDrawerBtn: !!document.getElementById('qword-mobile-drawer-top'),
      drawerLabel: (document.getElementById('qword-mobile-drawer-btn')?.textContent || '').trim(),
      drawerHasSvg: !!document.querySelector('#qword-mobile-drawer-btn svg'),
      innerW: innerWidth, innerH: innerHeight,
    };
  })()`);
  summary.mobile_docs_chrome = m1;
  if (!m1.exists) fail('M1 手機態 Docs 拇指列與 46px 頂欄', '拇指列 #qword-mobile-bar 未掛載');
  else if (m1.display === 'none') fail('M1 手機態 Docs 拇指列與 46px 頂欄', '拇指列 display=none（media 內未解鎖）');
  else if (m1.barH < 40) fail('M1 手機態 Docs 拇指列與 46px 頂欄', `拇指列高 ${m1.barH}px（預期 46）`);
  else if (m1.qatH !== 46) fail('M1 手機態 Docs 拇指列與 46px 頂欄', `.qword-qat 高 ${m1.qatH}px（46px 規則未生效）`);
  else if (m1.ribbonDisplay !== 'none') fail('M1 手機態 Docs 拇指列與 46px 頂欄', `桌面 Ribbon 未預設收合 display=${m1.ribbonDisplay}`);
  else if (!m1.drawerBtn || !m1.topDrawerBtn) fail('M1 手機態 Docs 拇指列與 46px 頂欄', `抽屜鈕缺失 底=${m1.drawerBtn} 頂=${m1.topDrawerBtn}`);
  else pass('M1 手機態 Docs 拇指列與 46px 頂欄', `列高 ${m1.barH}px、頂欄 ${m1.qatH}px、Ribbon 預設收合、工具鈕 ${m1.btnCount} 顆`);

  // ── M2 Docs 抽屜切換＋抽屜內工具鈕可點（真點擊）──
  if (!m1.exists) { fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', '拇指列未掛載，無法測抽屜'); }
  else {
    const before = await evalIn(`document.querySelector('.qword-app').classList.contains('is-mobile-drawer-open')`);
    const c1 = await realClick('#qword-mobile-drawer-btn');
    if (c1.err) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', c1.err);
    else {
      const opened = await evalIn(`(function(){
        const app = document.querySelector('.qword-app');
        const rib = document.querySelector('.qword-ribbon');
        const rr = rib ? rib.getBoundingClientRect() : null;
        return { cls: app.classList.contains('is-mobile-drawer-open'),
          ribDisplay: rib ? getComputedStyle(rib).display : '（無元素）',
          ribTop: rr ? Math.round(rr.top) : -1, ribBottom: rr ? Math.round(rr.bottom) : -1,
          ribH: rr ? Math.round(rr.height) : 0,
          label: (document.getElementById('qword-mobile-drawer-btn')?.textContent || '').trim(),
          svg: !!document.querySelector('#qword-mobile-drawer-btn svg'), innerH: innerHeight };
      })()`);
      info('M2 抽屜開啟實錄', `cls ${before}→${opened.cls}、Ribbon display=${opened.ribDisplay} 高 ${opened.ribH}px、區間 [${opened.ribTop},${opened.ribBottom}] / ${opened.innerH}`);
      if (!opened.cls) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', '點擊後 is-mobile-drawer-open 未切換');
      else if (opened.ribDisplay === 'none' || opened.ribH < 40) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', `抽屜開但 Ribbon 不可達 display=${opened.ribDisplay} h=${opened.ribH}`);
      else if (opened.ribTop < 0 || opened.ribBottom > opened.innerH + 1) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', `抽屜超出視窗 [${opened.ribTop},${opened.ribBottom}]`);
      else {
        const reach = await sampleReachable('.qword-app.is-mobile-drawer-open .qword-ribbon', 3);
        if (reach.err) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', reach.err);
        else {
          const bad = reach.picked.filter((p) => !p.ok);
          summary.drawer_docs = reach;
          if (bad.length) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', `抽屜內取樣 ${reach.picked.length} 顆有 ${bad.length} 顆命中失敗：${JSON.stringify(bad)}`);
          else if (reach.picked.length < 3) fail('M2 Docs 抽屜切換與抽屜內工具鈕可達', `抽屜內可測工具鈕只有 ${reach.picked.length} 顆（<3）`);
          else pass('M2 Docs 抽屜切換與抽屜內工具鈕可達', `抽屜 ${opened.ribH}px 可達、取樣 ${reach.picked.length}/${reach.total} 顆工具鈕皆可點（${reach.picked.map((p) => p.label).join('/')}）`);
        }
        await shot('mobile-docs-drawer-390');
        // 收合還原
        await realClick('#qword-mobile-drawer-btn');
        const closed = await evalIn(`(function(){const a=document.querySelector('.qword-app');return {cls:a.classList.contains('is-mobile-drawer-open'), disp:getComputedStyle(document.querySelector('.qword-ribbon')).display, label:(document.getElementById('qword-mobile-drawer-btn')?.textContent||'').trim()};})()`);
        if (closed.cls) fail('M2b Docs 抽屜可收合回原態', '再點一次 class 未收合');
        else if (closed.disp !== 'none') fail('M2b Docs 抽屜可收合回原態', `收合後 Ribbon display=${closed.disp}`);
        else pass('M2b Docs 抽屜可收合回原態', `收合後 Ribbon display=none、按鈕文案「${closed.label}」`);
      }
    }
  }

  // ── M3 底部列 B/I/U 真的派發命令（真圈選＋真點擊＋讀 core commandLog）──
  if (!m1.exists) { fail('M3 拇指列 B/I/U 真的派發 format:* 命令', '拇指列未掛載'); }
  else {
    // 先真圈選一個拉丁詞（U4l 契約：字元級格式需明確圈選，無圈選誠實拒絕）
    const sel = await evalIn(`(function(){
      const A = window.QWordShell.adapter;
      const n = A.paragraphCount ? A.paragraphCount() : 0;
      for (let p = 0; p < n; p++) {
        const t = A.paragraphText(p) || '';
        const m = /[A-Za-z]{4,}/.exec(t);
        if (!m) continue;
        A.selection = { target: 'Body', start: { para: p, cp: m.index }, end: { para: p, cp: m.index + m[0].length } };
        A.caret = { para: p, cp: m.index + m[0].length };
        window.QWordShell.render && window.QWordShell.render();
        return { para: p, word: m[0] };
      }
      return { err: '找不到可圈選的拉丁詞段落' };
    })()`);
    if (sel.err) fail('M3 拇指列 B/I/U 真的派發 format:* 命令', sel.err);
    else {
      info('M3 圈選目標', `p${sel.para}「${sel.word}」`);
      const checks = [
        ['B', 'format:bold'],
        ['I', 'format:italic'],
        ['U', 'format:underline'],
      ];
      let allOk = true;
      const detail = [];
      for (const [label, cmd] of checks) {
        await evalIn(`(function(){ const c=window.QWordShell.core; c.commandLog.length=0; window.__qwordLog=c.commandLog; })()`);
        // 拇指列的 B/I/U 依序是第 1/2/3 顆（aria-label 粗體/斜體/底線）
        const aria = { B: '粗體', I: '斜體', U: '底線' }[label];
        const c = await realClick(`#qword-mobile-bar button[aria-label="${aria}"]`);
        if (c.err) { allOk = false; detail.push(`${label}:${c.err}`); continue; }
        const log = await evalIn(`(function(){
          const l = window.QWordShell.core.commandLog.filter((e) => e.cmdId === ${JSON.stringify(cmd)});
          const last = l[l.length - 1] || null;
          return { n: l.length, last: last ? { cmdId: last.cmdId, handled: last.handled, req: last.requirement, rejected: !!last.engineRejected, rejectedByShell: !!last.rejectedByShell } : null };
        })()`);
        if (!log.n) { allOk = false; detail.push(`${label}:commandLog 無 ${cmd}`); continue; }
        if (!log.last.handled || log.last.rejected || log.last.rejectedByShell) {
          allOk = false; detail.push(`${label}:handled=${log.last.handled} rejected=${log.last.rejected}/${log.last.rejectedByShell}`);
          continue;
        }
        detail.push(`${label}→${cmd}(handled)`);
      }
      if (!allOk) fail('M3 拇指列 B/I/U 真的派發 format:* 命令', detail.join('；'));
      else pass('M3 拇指列 B/I/U 真的派發 format:* 命令', `圈選 p${sel.para} 後三顆皆落 core commandLog：${detail.join('、')}`);
    }
  }

  // ── M4 Docs 手機開檔自動縮放：zoom:set:<pct> 生效＋紙張零水平溢出 ──
  // 重新開檔（loadFile 路徑才是被改的程式碼；?sample=1 也走 loadFile）
  await evalIn(`(function(){ const c=window.QWordShell.core; c.commandLog.length=0; })()`);
  await goto(`${BASE}/word.html?sample=1`);
  for (let i = 0; i < 60; i++) {
    if (await evalIn('!!(window.QWordShell && window.QWordShell.adapter && window.QWordShell.adapter.engine)')) break;
    await sleep(250);
  }
  await sleep(900);
  const m4 = await evalIn(`(function(){
    const core = window.QWordShell.core;
    const zoomCmds = core.commandLog.filter((e) => /^zoom:set:\\d+$/.test(e.cmdId)).map((e) => e.cmdId);
    const fitCmds = core.commandLog.filter((e) => e.cmdId === 'view:zoom:fit').length;
    const cont = document.querySelector('.qword-page-container');
    const page = document.querySelector('.qword-real-page') || document.querySelector('.qword-page-container');
    const pr = page ? page.getBoundingClientRect() : null;
    const vp = document.querySelector('.qword-workspace');
    const expected = Math.max(40, Math.min(100, Math.floor(((innerWidth - 16) / 794) * 100)));
    return {
      zoomCmds, fitCmds, zoom: core.zoom, expectedFit: expected,
      pageLeft: pr ? Math.round(pr.left) : null, pageRight: pr ? Math.round(pr.right) : null,
      pageW: pr ? Math.round(pr.width) : null,
      innerW: innerWidth,
      hScroll: vp ? (vp.scrollWidth > vp.clientWidth + 1) : null,
      docHScroll: document.documentElement.scrollWidth > window.innerWidth + 1,
      transform: cont ? getComputedStyle(cont).transform : null,
      origin: cont ? getComputedStyle(cont).transformOrigin : null,
    };
  })()`);
  summary.mobile_docs_zoom = m4;
  info('M4 開檔縮放實錄', `commandLog zoom 指令=${JSON.stringify(m4.zoomCmds)}、core.zoom=${m4.zoom}、預期 fit=${m4.expectedFit}%、紙張 [${m4.pageLeft},${m4.pageRight}] / vw=${m4.innerW}、橫向捲=${m4.hScroll}`);
  if (!m4.zoomCmds.length) fail('M4 Docs 手機開檔自動縮放', `開檔未派發 zoom:set:<pct>（看到 ${JSON.stringify(m4.zoomCmds)}）`);
  else if (!m4.zoom || Math.abs(m4.zoom - m4.expectedFit) > 1) fail('M4 Docs 手機開檔自動縮放', `core.zoom=${m4.zoom} 與預期 ${m4.expectedFit} 不符`);
  else if (m4.fitCmds > 0) fail('M4 Docs 手機開檔自動縮放', `仍派發已淘汰的 view:zoom:fit（${m4.fitCmds} 筆）`);
  else if (m4.pageLeft === null) fail('M4 Docs 手機開檔自動縮放', '找不到紙張元素，無法量幾何');
  else if (m4.pageLeft < -1 || m4.pageRight > m4.innerW + 1) fail('M4 Docs 手機開檔自動縮放', `紙張溢出視窗 [${m4.pageLeft},${m4.pageRight}] vw=${m4.innerW}`);
  else if (m4.hScroll) fail('M4 Docs 手機開檔自動縮放', '工作區出現水平捲軸（宣稱零水平溢出）');
  else pass('M4 Docs 手機開檔自動縮放', `zoom:set:${m4.zoom} 生效、紙張 [${m4.pageLeft},${m4.pageRight}] ⊂ [0,${m4.innerW}] 零溢出`);
  await shot('mobile-docs-390');

  // ── M5 Sheets 手機態：拇指列＋46px＋抽屜＋底部列真派發命令 ──
  await goto(`${BASE}/sheet.html?sample=1`);
  for (let i = 0; i < 40; i++) { if (await evalIn('!!window.QSheetShell')) break; await sleep(250); }
  await sleep(700);
  const m5 = await evalIn(`(function(){
    const bar = document.getElementById('qs-mobile-bar');
    const tb = document.querySelector('.qs-titlebar');
    const rib = document.querySelector('.qs-ribbon');
    const rb = bar ? bar.getBoundingClientRect() : null;
    const tr = tb ? tb.getBoundingClientRect() : null;
    return { exists: !!bar, display: bar ? getComputedStyle(bar).display : '（無元素）',
      barH: rb ? Math.round(rb.height) : 0, titlebarH: tr ? Math.round(tr.height) : 0,
      ribbonDisplay: rib ? getComputedStyle(rib).display : '（無元素）',
      btnCount: bar ? bar.querySelectorAll('button').length : 0,
      moreBtnSvg: !!document.querySelector('.qs-mobile-top-btn svg'),
      moreCount: document.querySelectorAll('.qs-mobile-top-btn').length };
  })()`);
  summary.mobile_sheets_chrome = m5;
  if (!m5.exists) fail('M5 手機態 Sheets 拇指列／46px／抽屜', '拇指列 #qs-mobile-bar 未掛載');
  else if (m5.display === 'none') fail('M5 手機態 Sheets 拇指列／46px／抽屜', '拇指列 display=none');
  else if (m5.barH < 40) fail('M5 手機態 Sheets 拇指列／46px／抽屜', `拇指列高 ${m5.barH}px（預期 46）`);
  else if (m5.titlebarH !== 46) fail('M5 手機態 Sheets 拇指列／46px／抽屜', `.qs-titlebar 高 ${m5.titlebarH}px（46px 規則未生效）`);
  else if (m5.ribbonDisplay !== 'none') fail('M5 手機態 Sheets 拇指列／46px／抽屜', `桌面 Ribbon 未預設收合 display=${m5.ribbonDisplay}`);
  else {
    const c = await realClick('#qs-mobile-drawer-btn');
    if (c.err) fail('M5 手機態 Sheets 拇指列／46px／抽屜', c.err);
    else {
      const st = await evalIn(`(function(){const app=document.getElementById('qsheet-app');const rib=document.querySelector('.qs-ribbon');const rr=rib?rib.getBoundingClientRect():null;return {cls:app.classList.contains('is-mobile-drawer-open'),disp:rib?getComputedStyle(rib).display:'（無）',h:rr?Math.round(rr.height):0,top:rr?Math.round(rr.top):-1,bot:rr?Math.round(rr.bottom):-1,innerH:innerHeight};})()`);
      if (!st.cls || st.disp === 'none' || st.h < 40) fail('M5 手機態 Sheets 拇指列／46px／抽屜', `抽屜未開或不可達 cls=${st.cls} display=${st.disp} h=${st.h}`);
      else if (st.top < 0 || st.bot > st.innerH + 1) fail('M5 手機態 Sheets 拇指列／46px／抽屜', `抽屜超出視窗 [${st.top},${st.bot}]`);
      else {
        const reach = await sampleReachable('#qsheet-app.is-mobile-drawer-open .qs-ribbon', 3);
        if (reach.err) fail('M5 手機態 Sheets 拇指列／46px／抽屜', reach.err);
        else {
          const bad = reach.picked.filter((p) => !p.ok);
          summary.drawer_sheets = reach;
          if (bad.length || reach.picked.length < 3) fail('M5 手機態 Sheets 拇指列／46px／抽屜', `抽屜內取樣 ${JSON.stringify(reach.picked)}`);
          else pass('M5 手機態 Sheets 拇指列／46px／抽屜', `列高 ${m5.barH}px、標題欄 ${m5.titlebarH}px、抽屜 ${st.h}px 可達、取樣 ${reach.picked.length}/${reach.total} 顆可點（${reach.picked.map((p) => p.label).join('/')}）`);
        }
      }
      await realClick('#qs-mobile-drawer-btn');
    }
  }
  await shot('mobile-sheets-390');

  // ── M6 Sheets 底部列真的派發命令（B/I/置中 → core commandLog）──
  if (!m5.exists) fail('M6 Sheets 底部列真的派發 format.* 命令', '拇指列未掛載');
  else {
    // 先選一個格（Sheets 的 format.* 套在選取範圍上；setSelection 吃 1-based 數字座標）
    await evalIn(`(function(){ const c=window.QSheetShell.core; c.commandLog.length=0; window.__qsheetLog=c.commandLog;
      c.setSelection(2, 2);
    })()`);
    const sheetsChecks = [['粗體', 'format.bold'], ['斜體', 'format.italic'], ['水平置中', 'format.align']];
    const det = [];
    let okAll = true;
    for (const [aria, cmd] of sheetsChecks) {
      await evalIn(`(function(){ window.QSheetShell.core.commandLog.length = 0; })()`);
      const c = await realClick(`#qs-mobile-bar button[aria-label="${aria}"]`);
      if (c.err) { okAll = false; det.push(`${aria}:${c.err}`); continue; }
      const log = await evalIn(`(function(){const l=window.QSheetShell.core.commandLog.filter(e=>e.cmdId===${JSON.stringify(cmd)});const x=l[l.length-1]||null;return {n:l.length,handled:x?!!x.handled:null,req:x?x.requirement:null};})()`);
      if (!log.n || !log.handled) { okAll = false; det.push(`${aria}→${cmd} log=${log.n} handled=${log.handled}`); continue; }
      det.push(`${aria}→${cmd}(handled,${log.req})`);
    }
    if (!okAll) fail('M6 Sheets 底部列真的派發 format.* 命令', det.join('；'));
    else pass('M6 Sheets 底部列真的派發 format.* 命令', det.join('、'));
  }

  // ── M7 Slides 手機態：拇指列＋46px＋抽屜＋底部列真派發命令 ──
  await goto(`${BASE}/slides.html?sample=1`);
  for (let i = 0; i < 40; i++) { if (await evalIn('!!window.QSlidesShell')) break; await sleep(250); }
  await sleep(700);
  const m7 = await evalIn(`(function(){
    const bar = document.getElementById('qp-mobile-bar');
    const qat = document.querySelector('.qp-qat');
    const tb = document.querySelector('.qp-toolbar');
    const rb = bar ? bar.getBoundingClientRect() : null;
    const qr = qat ? qat.getBoundingClientRect() : null;
    const root = document.querySelector('.qp-root');
    const rootR = root ? root.getBoundingClientRect() : null;
    return { exists: !!bar, display: bar ? getComputedStyle(bar).display : '（無元素）',
      barH: rb ? Math.round(rb.height) : 0, barBottom: rb ? Math.round(rb.bottom) : 0,
      qatH: qr ? Math.round(qr.height) : 0,
      tbDisplay: tb ? getComputedStyle(tb).display : '（無元素）',
      btnCount: bar ? bar.querySelectorAll('button').length : 0,
      rootH: rootR ? Math.round(rootR.height) : 0, innerH: innerHeight,
      bottomClip: rb ? Math.round(innerHeight - rb.bottom) : null };
  })()`);
  summary.mobile_slides_chrome = m7;
  if (!m7.exists) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', '拇指列 #qp-mobile-bar 未掛載');
  else if (m7.display === 'none') fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', '拇指列 display=none');
  else if (m7.barH < 40) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `拇指列高 ${m7.barH}px（預期 46）`);
  else if (m7.qatH !== 46) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `.qp-qat 高 ${m7.qatH}px（46px 規則未生效）`);
  else if (m7.bottomClip < 0) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `拇指列被底部裁切（列底 ${m7.barBottom} > vh ${m7.innerH}）——100dvh 鎖定失效`);
  else if (m7.tbDisplay !== 'none') fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `桌面工具列未預設收合 display=${m7.tbDisplay}`);
  else {
    const c = await realClick('#qp-mobile-drawer-btn');
    if (c.err) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', c.err);
    else {
      const st = await evalIn(`(function(){const r=document.querySelector('.qp-root');const tb=document.querySelector('.qp-toolbar');const rr=tb?tb.getBoundingClientRect():null;return {cls:r.classList.contains('is-mobile-drawer-open'),disp:tb?getComputedStyle(tb).display:'（無）',h:rr?Math.round(rr.height):0,top:rr?Math.round(rr.top):-1,bot:rr?Math.round(rr.bottom):-1,innerH:innerHeight};})()`);
      if (!st.cls || st.disp === 'none' || st.h < 40) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `抽屜未開或不可達 cls=${st.cls} display=${st.disp} h=${st.h}`);
      else if (st.top < 0 || st.bot > st.innerH + 1) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `抽屜超出視窗 [${st.top},${st.bot}]`);
      else {
        const reach = await sampleReachable('.qp-root.is-mobile-drawer-open .qp-toolbar', 3);
        if (reach.err) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', reach.err);
        else {
          const bad = reach.picked.filter((p) => !p.ok);
          summary.drawer_slides = reach;
          if (bad.length || reach.picked.length < 3) fail('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `抽屜內取樣 ${JSON.stringify(reach.picked)}`);
          else pass('M7 手機態 Slides 拇指列／46px／100dvh／抽屜', `列高 ${m7.barH}px、QAT ${m7.qatH}px、無底部裁切（留白 ${m7.bottomClip}px）、抽屜 ${st.h}px 可達、取樣 ${reach.picked.length}/${reach.total} 顆可點（${reach.picked.map((p) => p.label).join('/')}）`);
        }
      }
      await realClick('#qp-mobile-drawer-btn');
    }
  }
  await shot('mobile-slides-390');

  // ── M8 Slides 底部列真的派發命令（+文字/+頁 → commandLog + 真實模型增量）──
  if (!m7.exists) fail('M8 Slides 底部列真的派發 insert.* 命令', '拇指列未掛載');
  else {
    const before = await evalIn(`(function(){const s=window.QSlidesShell.core.getState();return {n:s.slides?s.slides.length:0,els:(s.slides&&s.slides[s.activeSlideIndex||0].elements||[]).length};})()`);
    await evalIn(`window.QSlidesShell.core.state.commandLog.length = 0;`);
    const c1 = await realClick('#qp-mobile-bar button[aria-label="新增文字方塊"]');
    // qslides core 的日誌條目欄位是 requirement（無 handled——handled 只在回傳值），
    // 讀錯欄位＝探針側假紅（實錄踩過）。真派發的權威證據是**模型增量**，日誌鎖路徑＋live 語義。
    const after1 = await evalIn(`(function(){const s=window.QSlidesShell.core.getState();const log=s.commandLog.filter(e=>e.cmdId==='insert.text');const x=log[log.length-1]||null;return {els:(s.slides&&s.slides[s.activeSlideIndex||0].elements||[]).length, logN:log.length, req: x?x.requirement:null};})()`);
    const c2 = await realClick('#qp-mobile-bar button[aria-label="新增投影片"]');
    const after2 = await evalIn(`(function(){const s=window.QSlidesShell.core.getState();const log=s.commandLog.filter(e=>e.cmdId==='slide.add');const x=log[log.length-1]||null;return {n:s.slides?s.slides.length:0, logN:log.length, req: x?x.requirement:null};})()`);
    summary.slides_dispatch = { before, after1, after2, c1err: c1.err || null, c2err: c2.err || null };
    if (c1.err || c2.err) fail('M8 Slides 底部列真的派發 insert.* 命令', `${c1.err || ''} ${c2.err || ''}`.trim());
    else if (!after1.logN || after1.req !== 'live') fail('M8 Slides 底部列真的派發 insert.* 命令', `+文字：insert.text 日誌=${after1.logN} requirement=${after1.req}（非 live＝假宣稱）`);
    else if (after1.els <= before.els) fail('M8 Slides 底部列真的派發 insert.* 命令', `+文字只進日誌、模型物件數未增（${before.els}→${after1.els}）`);
    else if (!after2.logN || after2.req !== 'live') fail('M8 Slides 底部列真的派發 insert.* 命令', `+頁：slide.add 日誌=${after2.logN} requirement=${after2.req}`);
    else if (after2.n <= before.n) fail('M8 Slides 底部列真的派發 insert.* 命令', `+頁只進日誌、投影片數未增（${before.n}→${after2.n}）`);
    else pass('M8 Slides 底部列真的派發 insert.* 命令', `insert.text 使物件 ${before.els}→${after1.els}、slide.add 使頁數 ${before.n}→${after2.n}（日誌皆 live 語義）`);
  }

  // ══════════════════ 靜態內容鎖（一律 fetch 被測 origin）══════════════════
  // M9 CSS 封閉性：以**大括號深度法**（規則級）比對「被測 origin 的 CSS」與 HEAD 基線：
  // v10 新增的規則若出現在任何 @media 之外，只允許「桌面預設隱藏」類（本體全部宣告
  // 皆 display:none，PM 已判定合法）；其他任何生效規則 = 桌面態回歸風險 ⇒ 紅。
  for (const cssPath of ['/css/style.css', '/css/sheet.css', '/css/slides.css']) {
    let served;
    try { served = await fetchSrc(cssPath); }
    catch (e) { fail(`M9 CSS 封閉性 ${cssPath}`, `fetch 失敗：${e.message}（內容級燈不得靜默跳過）`); continue; }
    if (!/mobile-bar/.test(served)) {
      fail(`M9 CSS 封閉性 ${cssPath}`, '被測站點的 CSS 未含 v10 行動規則——站點可能不是本樹（指紋失配）');
      continue;
    }
    const headTxt = await gitBlobFor(cssPath);
    if (headTxt === null) { fail(`M9 CSS 封閉性 ${cssPath}`, '讀不到 HEAD 基線 blob'); continue; }
    const headKeys = new Set(topLevelRulesOutsideMedia(headTxt).map(ruleKey));
    const outsideNow = topLevelRulesOutsideMedia(served);
    const newRules = outsideNow.filter((r) => !headKeys.has(ruleKey(r)));
    const illegal = newRules.filter((r) => {
      const decls = r.body.split(';').map((s) => s.trim()).filter(Boolean);
      return !(decls.length && decls.every((d) => /^display\s*:\s*none$/i.test(d)));
    });
    summary['css_outside_' + cssPath.replace(/\W/g, '_')] = newRules.map((r) => r.selector);
    if (illegal.length) {
      fail(`M9 CSS 封閉性 ${cssPath}`, `media 外新增生效規則 ${illegal.length} 條：${illegal.slice(0, 3).map((r) => `${r.selector}{${r.body}}`).join(' | ')}`);
    } else {
      pass(`M9 CSS 封閉性 ${cssPath}`, `vs HEAD：media 外新增 ${newRules.length} 條皆「桌面預設隱藏 display:none」類，其餘全收在 @media(max-width:768px) 內`);
    }
  }

  // M10 符號衛生：v10 新增段不得含 ▲▼⋯（用戶設計規範），且抽屜鈕必須是 SVG 箭頭＋純文字
  for (const jsPath of ['/js/qword-ui.js', '/js/qsheet-ui.js', '/js/qslides-ui.js']) {
    let txt;
    try { txt = await fetchSrc(jsPath); }
    catch (e) { fail(`M10 行動段符號衛生 ${jsPath}`, `fetch 失敗：${e.message}`); continue; }
    const start = txt.search(/_initMobileOfficeChrome|initMobileSheetsChrome|initMobileSlidesChrome/);
    const seg = start >= 0 ? txt.slice(start) : txt;
    const bad = seg.match(/[▲▼⋯]/g);
    if (bad) fail(`M10 行動段符號衛生 ${jsPath}`, `行動掛載段仍含符號字元 ${JSON.stringify([...new Set(bad)])}（設計規範：改功能性 SVG／純文字）`);
    else pass(`M10 行動段符號衛生 ${jsPath}`, '行動掛載段零 ▲▼⋯（圖示走 createElementNS SVG）');
  }

  // M11 掛載紀律：全部動態掛載，不動靜態 HTML 按鈕契約
  const m11 = await evalIn(`(function(){
    const bars = ['qword-mobile-bar','qs-mobile-bar','qp-mobile-bar'].filter((id)=>document.getElementById(id));
    return { present: bars.length, bars };
  })()`);
  info('M11 掛載紀律', `本頁行動容器：${JSON.stringify(m11.bars)}（三檔各自掛載，跨頁不殘留＝無 DOM 洩漏）`);
  {
    // 靜態 HTML 的 data-requirement 契約不可被 v10 改動：逐頁數其數量並與本樹原始檔對照
    const pages = [['/word.html', 'data-requirement'], ['/sheet.html', 'data-requirement'], ['/slides.html', 'data-requirement']];
    let allOk = true; const det = [];
    for (const [p] of pages) {
      let html;
      try { html = await fetchSrc(p); } catch (e) { allOk = false; det.push(`${p} fetch 失敗`); continue; }
      const inHtml = (html.match(/data-requirement=/g) || []).length;
      // HTML 是靜態檔：v10 diff 未動過它 ⇒ 數量必須等於本樹 git 版（下方 by Node 端比對）
      const gitCount = await gitCountFor(p);
      det.push(`${p}:${inHtml}/${gitCount}`);
      if (gitCount !== null && inHtml !== gitCount) allOk = false;
    }
    if (!allOk) fail('M11 data-requirement 契約零變動', det.join(' '));
    else pass('M11 data-requirement 契約零變動', `三頁靜態 HTML 計數與 HEAD 逐頁相等（${det.join(' ')}）`);
  }

  // M12 view:zoom:fit 零引用（唯一刪除行的回歸鎖：不得有人把它接回來）
  {
    const targets = ['/js/qword-ui.js', '/js/qword-core.js', '/word.html'];
    const hits = [];
    for (const t of targets) {
      try { const txt = await fetchSrc(t); if (txt.includes('view:zoom:fit')) hits.push(t); }
      catch (e) { fail('M12 view:zoom:fit 零引用', `fetch ${t} 失敗：${e.message}`); }
    }
    if (hits.length) fail('M12 view:zoom:fit 零引用', `已淘汰指令仍被引用：${hits.join(', ')}`);
    else pass('M12 view:zoom:fit 零引用', `${targets.length} 檔零引用，縮放走既有 zoom:set:<pct> 路徑`);
  }

  // M13 Sheets 檔單鈕的 innerHTML 安全：v10 段的 innerHTML 必須是零插值常量
  {
    let txt;
    try { txt = await fetchSrc('/js/qsheet-ui.js'); } catch (e) { txt = null; }
    if (txt === null) fail('M13 v10 掛載段無 innerHTML 插值', 'fetch 失敗');
    else {
      const start = txt.indexOf('function initMobileSheetsChrome');
      const seg = start >= 0 ? txt.slice(start) : '';
      const uses = seg.match(/\.innerHTML\s*=/g) || [];
      const tpl = seg.match(/\.innerHTML\s*=\s*[`'"][^`'"]*\$\{/g) || [];
      if (uses.length && !tpl.length) pass('M13 v10 掛載段無 innerHTML 插值', `v10 段 innerHTML 賦值 ${uses.length} 處皆零插值常量（PM 判定可接受），未見 \${} 路徑`);
      else if (!uses.length) pass('M13 v10 掛載段無 innerHTML 插值', 'v10 段完全不用 innerHTML（全 createElement）');
      else fail('M13 v10 掛載段無 innerHTML 插值', `發現插值路徑 ${tpl.length} 處 → 必須改 createElement`);
    }
  }
} catch (e) {
  fail('探針執行緒例外', String(e && e.message || e).slice(0, 240));
}

// ── 結算 ──
const red = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(OUT_DIR, `evidence-${BUGGY ? 'buggy' : 'main'}.json`),
  JSON.stringify({ mode: BUGGY ? 'BUGGY' : 'MAIN', lights: results, summary }, null, 1));
console.log(`\n=== v10 mobile probe（${BUGGY ? 'BUGGY' : 'MAIN'}）: ${results.length - red}/${results.length} 綠｜證據 ${OUT_DIR}/evidence-${BUGGY ? 'buggy' : 'main'}.json ===`);
server?.kill();
chromeChild.kill();
process.exit(red ? 1 : 0);

// HEAD 版 blob（用 git show 讀，不動工作樹）：HTML 契約計數與 CSS 基線比對共用
async function gitBlobFor(rel) {
  try {
    return execFileSync('git', ['show', `HEAD:${rel.replace(/^\//, '')}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch { return null; }
}
async function gitCountFor(rel) {
  const out = await gitBlobFor(rel);
  return out === null ? null : (out.match(/data-requirement=/g) || []).length;
}
