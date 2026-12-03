/**
 * v8_mobile_select_probe.mjs — 外部包 v8（手機 2×2 首頁＋觸控長按選詞/水滴控點）PM 親驗探針
 * 對 README 宣稱逐條實測（390×844@3 觸控仿真）＋桌面端不回退鎖。
 * env：V8_URL／V8_HTTP_PORT／V8_CDP_PORT／CHROME_BIN／V8_BUGGY_URL（對照臂）
 *
 * 出處（t_310d4b08 收割）：本檔原活在 feat/v8-mobile-touch（tip fddd5d5）且從未被 main
 * 叫用——main 對 v8 觸控選字行為的覆蓋長期只有 u5_mobile_editing_probe。本輪把它讀出來
 * 放進主線並掛進瀏覽器閘門批次；探針斷言逐條原樣保留（未削弱），產品面漂移改由
 * 本檔註解點名，不在探針側降標。
 * 本輪相對來源分支的三處接線修正（皆非斷言）：
 *   1. 自起 Chrome 補 --disable-dev-shm-usage（比照 e87008b：CI runner /dev/shm 僅
 *      64MB，缺此旗標 renderer 整個崩掉，是環境缺件型紅燈、與斷言無關）。
 *   2. 自起站前加端口占用前偵：佔用即 rc=1 點名，絕不靜默沿用他人的站測新斷言
 *      （比照 gate_honesty_browser_gates.sh 的四防口徑）。
 *   3. 本探針不寫 evidence 檔（無 OUT 產物），故 94d68ce 的 mkdirSync 修法對本檔不適用。
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_PORT = process.env.V8_HTTP_PORT || '8924';
const BASE = (process.env.V8_URL || `http://127.0.0.1:${HTTP_PORT}/`).replace(/\/$/, '');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const CDP_PORT = process.env.V8_CDP_PORT || '9324';
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ownServer = !process.env.V8_URL;
if (ownServer) {
  // 端口前偵（t_310d4b08）：python http.server 綁不到端口時 stdio 是 ignore、靜默死掉，
  // 之後本探針就會去打「剛好佔著這個端口的別人的站」——那是本倉四防要根除的假綠源
  // （實錄案例：8791 殭屍站讓七盞燈空轉 rc=2，而批次同時印「指紋核對通過」）。
  // 故：有人在聽 ⇒ 即刻 rc=1 並點名，寧可紅也不測別人的碼。
  let occupied = false;
  try {
    const r = await fetch(`${BASE}/index.html`, { signal: AbortSignal.timeout(1500) });
    occupied = r.ok;
  } catch { occupied = false; }
  if (occupied) {
    console.log(`起站前偵失敗：端口 ${HTTP_PORT} 已有服務在聽（可能是別棵 worktree 的殘留站）。`);
    console.log('   沿用外部站＝拿舊碼測新斷言。請換 V8_HTTP_PORT，或先收掉佔用者。');
    process.exit(1);
  }
}
const server = ownServer ? spawn('python3', ['-m', 'http.server', HTTP_PORT, '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' }) : null;
// chromeChild 用 let 先佔位、稍後才賦值：收屍函式要在 **spawn 之前**就註冊好（這樣
// CDP 連線階段與任何一次 evalIn 中途拋例外都收得到），而收屍函式要引用那個稍後才
// 被賦值的變數——const 做不到「先被閉包引用、後賦值」。
let chromeChild = null;

// 收斂（t_310d4b08，比照 e87008b「孤兒 Chrome 洩漏」）：本探針原本只在**正常結算路徑**
// 尾端 kill 自己起的兩顆進程；中途只要有任何一次 evalIn 拋例外（例：被測樹引擎載入失敗
// → `QWordShell undefined` → openDefaultSample 直接 throw），程序就帶著未收的 chromeChild
// 與 http.server 死掉，變成孤兒 headless Chrome。本倉實錄孤兒堆到 69 支時，其他探針會
// 出現「CDP 逾時: Runtime.enable」型假紅（紅長得一副產品壞了的樣子，指錯方向），
// 且每次紅燈又再多洩幾支——自我放大。故把收屍掛在 exit 上兜底：不管怎麼死都收自己起的。
// 實錄佐證：本卡 A/B 對照臂打缺 vendor/pkg 的樹時拋 `openDefaultSample of undefined`，
// 事後 ps 實抓到洩漏的 chrome（pid 2380649，含 4 顆子進程）掛在 scratch profile 上。
const reap = () => { try { server?.kill(); } catch {} try { chromeChild?.kill(); } catch {} };
process.on('exit', reap);
process.on('SIGINT', () => { reap(); process.exit(130); });
process.on('SIGTERM', () => { reap(); process.exit(143); });

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => { const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
      if (d.method === 'Page.javascriptDialogOpening') {
        try { this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); } catch {} } }); }
  send(method, params = {}) { return new Promise((resolve, reject) => { const i = ++this.id;
    this.pending.set(i, resolve); this.ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 25000); }); }
}
const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v8-probe-'));
chromeChild = spawn(CHROME, ['--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', 'about:blank'], { stdio: 'ignore' });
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
if (!cdp) { console.log('起不了 headless Chrome'); server?.kill(); chromeChild.kill(); process.exit(1); }
const evalIn = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 300));
  return r.result && r.result.result ? r.result.result.value : null;
};
await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

// ===== M0 首頁 2×2（390px 寬）=====
await cdp.send('Page.navigate', { url: `${BASE}/index.html` });
for (let i = 0; i < 100; i++) { if (await evalIn('document.readyState') === 'complete') break; await sleep(200); }
await sleep(600);
const grid = await evalIn(`(function(){
  const g = document.querySelector('.create-grid');
  if (!g) return { err: 'no .create-grid' };
  const cols = getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean).length;
  const tiles = Array.from(g.querySelectorAll('.tile'));
  const ys = tiles.map(t => Math.round(t.getBoundingClientRect().top));
  const rowSet = [...new Set(ys)];
  const overflow = g.scrollWidth > g.clientWidth + 1;
  return { cols, tiles: tiles.length, rows: rowSet.length, overflow, tops: rowSet };
})()`);
if (grid.err) fail('M0 首頁 2×2', grid.err);
else {
  console.log(`  · 首頁實測：cols=${grid.cols} tiles=${grid.tiles} rows=${grid.rows} overflow=${grid.overflow}`);
  if (grid.cols === 2 && grid.rows === 2 && !grid.overflow) pass('M0 首頁 2×2 無橫溢', `4 卡分 2 列、無水平溢出`);
  else fail('M0 首頁 2×2 無橫溢', JSON.stringify(grid));
}

// ===== Word 頁載入 =====
await cdp.send('Page.navigate', { url: `${BASE}/word.html` });
for (let i = 0; i < 100; i++) { if (await evalIn('document.readyState') === 'complete') break; await sleep(200); }
await evalIn('window.QWordShell.openDefaultSample()');
for (let i = 0; i < 200; i++) { if (await evalIn('!!window.QWordEngine.engine && window.QWordEngine.paragraphCount()>0')) break; await sleep(200); }
await sleep(900);
const A = `window.QWordShell.adapter`;
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === null ? [] : [{ x, y, id: 1 }] });

// 找一個真含拉丁詞的段落，用 caretRect 錨到該詞的墨跡帶（不用樣板段落假設）
const target = await evalIn(`(function(){
  const c = document.querySelector('.qword-real-page .qword-page-canvas');
  const r = c.getBoundingClientRect();
  const dl = ${A}.getPageDisplayList(0);
  const scale = r.width / dl.width_pt;
  const n = ${A}.paragraphCount();
  for (let p = 0; p < n; p++) {
    const t = ${A}.paragraphText(p) || '';
    const m = /[A-Za-z]{4,}/.exec(t);
    if (!m) continue;
    const cr = ${A}.caretRect(p, m.index + 2);
    if (!cr || !cr.height_pt) continue;
    // 墨跡帶：line-box 頂 + height - 4（U4m 契約：y=行盒頂、baseline≈y+size）
    const y = Math.round(r.top + (cr.y_pt + cr.height_pt - 4) * scale);
    const x = Math.round(r.left + cr.x_pt * scale);
    const hit = document.elementFromPoint(x, y);
    if (!hit || !hit.closest || !hit.closest('.qword-page-canvas')) continue;
    return { x, y, word: m[0], para: p, scale, hit: hit.className };
  }
  return { err: '找不到含拉丁詞且可命中的段落' };
})()`);
if (target.err) { fail('M1 定位詞語', target.err); }
else {
  // ===== M1 觸控長按 380ms → 選詞，桌面右鍵選單不彈 =====
  await touch('touchStart', target.x, target.y);
  await sleep(550);
  await touch('touchEnd', null, null);
  await sleep(400);
  const sel = await evalIn(`(function(){ const s=${A}.selection;
    return { sel: s ? [s.start.para, s.start.cp, s.end.para, s.end.cp] : null,
             text: s ? ${A}.getSelectedText() : null,
             ctx: !!document.querySelector('.qword-ctx-wrap'),
             handles: document.querySelectorAll('.qword-sel-handle').length,
             bar: document.querySelectorAll('.qword-touch-bar button').length }; })()`);
  if (sel.sel && sel.text && sel.text.length >= 3 && !sel.ctx) pass('M1 長按選詞且不彈桌面選單', `text='${sel.text}' ctx=${sel.ctx}`);
  else fail('M1 長按選詞且不彈桌面選單', JSON.stringify(sel));
  if (sel.handles === 2 && sel.bar === 5) pass('M1b 水滴控點×2＋操作列×5', `handles=${sel.handles} bar=${sel.bar}`);
  else fail('M1b 水滴控點×2＋操作列×5', `handles=${sel.handles} bar=${sel.bar}`);

  // ===== M2 拖曳終點控點 +70px 延伸選取 =====
  const hb = await evalIn(`(function(){ const h=document.querySelector('.qword-sel-handle.end');
    if (!h) return { err: 'no end handle' }; const r = h.getBoundingClientRect();
    return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; })()`);
  if (hb.err) fail('M2 控點拖曳', hb.err);
  else {
    const before = await evalIn(`(function(){const s=${A}.selection;return s?[s.start.cp,s.end.cp]:null;})()`);
    await touch('touchStart', hb.x, hb.y);
    for (let i = 1; i <= 7; i++) { await touch('touchMove', hb.x + i * 10, hb.y + i * 2); await sleep(40); }
    await touch('touchEnd', null, null);
    await sleep(300);
    const after = await evalIn(`(function(){const s=${A}.selection;return s?[s.start.cp,s.end.cp]:null;})()`);
    if (after && before && after[1] > before[1]) pass('M2 控點拖曳延伸選取', `end cp ${before[1]}→${after[1]}`);
    else fail('M2 控點拖曳延伸選取', `before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
  }

  // ===== M3 觸控後真打字仍入檔（user-select:none 未殺 inputSink）=====
  // 選詞後直接打字會「取代選取」，長度delta 就不等於打進的字數 → 先把游標移到
  // 段尾空白處、清掉選取，再做純插入，判據才乾淨。
  const TP = target.para;
  await evalIn(`(function(){ const t=${A}.paragraphText(${TP})||'';
    ${A}.selection = null;
    ${A}.caret = { para: ${TP}, cp: Array.from(t).length };
    return 1; })()`);
  await sleep(200);
  const pre = await evalIn(`(${A}.paragraphText(${TP})||'').length`);
  const kb = await evalIn(`(function(){ return document.getElementById('qword-input-sink') === document.activeElement ? 'sink' : document.activeElement.tagName; })()`);
  const focusOK = kb === 'sink';
  // 真鍵盤路徑（CDP dispatchKeyEvent，走完整Composition/inputSink 鏈），
  // 不用程式化注入值——那對真輸入缺陷零鑑別力（本專案 probe 紀律）。
  if (focusOK) {
    for (const ch of ['X', 'Y']) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code: 'Key' + ch, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: ch.charCodeAt(0), nativeVirtualKeyCode: ch.charCodeAt(0) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: 'Key' + ch, windowsVirtualKeyCode: ch.charCodeAt(0), nativeVirtualKeyCode: ch.charCodeAt(0) });
      await sleep(120);
    }
  }
  const typed = focusOK ? 1 : 0;
  await sleep(400);
  const post = await evalIn(`(${A}.paragraphText(${TP})||'').length`);
  if (post === pre + 2) pass('M3 觸控選詞後真打字仍入檔', `active=${kb} len ${pre}→${post}`);
  else fail('M3 觸控選詞後真打字仍入檔', `active=${kb} typed=${typed} len ${pre}→${post}（focus 被搶走＝user-select/touch-action 副作用）`);
}

// ===== M4 桌面滑鼠右鍵選單不回退（同頁切回滑鼠）=====
const mc = await evalIn(`(function(){ const c=document.querySelector('.qword-real-page .qword-page-canvas');
  const r=c.getBoundingClientRect(); return { x: Math.round(r.left+r.width*0.4), y: Math.round(r.top+r.height*0.3) }; })()`);
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mc.x, y: mc.y, button: 'right', clickCount: 1 });
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mc.x, y: mc.y, button: 'right', clickCount: 1 });
await sleep(400);
const ctxAfterMouse = await evalIn(`document.querySelectorAll('.qword-ctx-wrap').length`);
const selAfterMouse = await evalIn(`${A}.selection ? 1 : 0`);
if (ctxAfterMouse === 1) pass('M4 滑鼠右鍵選單仍彈出', `ctx=${ctxAfterMouse}`);
else fail('M4 滑鼠右鍵選單仍彈出', `ctx=${ctxAfterMouse}`);

// ===== M5 滑鼠左鍵拖曳選字不回退（錨在同一行的墨跡帶，兩端用 caretRect）=====
const MPARA = Number.isInteger(target.para) ? target.para : 0;
const p1 = await evalIn(`(function(){
  const c = document.querySelector('.qword-real-page .qword-page-canvas');
  const r = c.getBoundingClientRect();
  const dl = ${A}.getPageDisplayList(0);
  const scale = r.width / dl.width_pt;
  const t = ${A}.paragraphText(${MPARA}) || '';
  const m = /[A-Za-z]{4,}/.exec(t);
  if (!m) return { err: 'para ${MPARA} 無拉丁詞' };
  const a = ${A}.caretRect(${MPARA}, m.index);
  const b = ${A}.caretRect(${MPARA}, m.index + m[0].length);
  const y = Math.round(r.top + (a.y_pt + a.height_pt - 4) * scale);
  return { x1: Math.round(r.left + a.x_pt * scale) - 2,
           x2: Math.round(r.left + b.x_pt * scale) + 2, y,
           hit1: (document.elementFromPoint(Math.round(r.left + a.x_pt*scale), y)||{}).className };
})()`);
if (p1.err) { fail('M5 滑鼠拖曳選字不回退', p1.err); }
else {
await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p1.x1, y: p1.y, button: 'left', clickCount: 1 });
for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p1.x1 + i * ((p1.x2 - p1.x1) / 8), y: p1.y, button: 'left' }); await sleep(40); }
await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p1.x2, y: p1.y, button: 'left', clickCount: 1 });
await sleep(350);
const dragSel = await evalIn(`(function(){const s=${A}.selection;return s?[s.start.para,s.start.cp,s.end.para,s.end.cp,${A}.getSelectedText()]:null;})()`);
if (dragSel && (dragSel[2] > dragSel[0] || dragSel[3] > dragSel[1])) pass('M5 滑鼠拖曳選字不回退', `選取 '${String(dragSel[4]).slice(0,14)}' ${JSON.stringify(dragSel.slice(0,4))}`);
else fail('M5 滑鼠拖曳選字不回退', `dragSel=${JSON.stringify(dragSel)} anchors=${JSON.stringify(p1)}`);
}

// ===== M6/M7 靜態 CSS 檢查：必須向「被測 origin」抓，不能讀探針自家樹 =====
// （否則對照 BUGGY 樹時讀到的是自己的檔 → 假綠。本輪實測抓到這個探針缺陷。）
const cssAt = async (rel) => {
  try { const r = await fetch(`${BASE}/${rel}`); return r.ok ? await r.text() : `__HTTP${r.status}__`; }
  catch (e) { return `__ERR:${e.message}__`; }
};
const fsheets = await cssAt('css/sheet.css');
if (fsheets.startsWith('__')) fail('M6 Sheet 填充柄 touch-action:none', `抓不到 ${fsheets}`);
else {
  const sheetsOK = /\.qs-fill-handle\s*\{[^}]*touch-action:\s*none/.test(fsheets);
  (sheetsOK ? pass : fail)('M6 Sheet 填充柄 touch-action:none', sheetsOK ? 'sheet.css 命中' : 'sheet.css 未命中');
}
const fslides = await cssAt('css/slides.css');
if (fslides.startsWith('__')) fail('M7 Slides 元件手勢＋編輯態放行 user-select', `抓不到 ${fslides}`);
else {
  const slidesHandles = /\.qp-el\s*\{[^}]*touch-action:\s*none/.test(fslides);
  const slidesEditAllowed = /\.qp-el\.editing\s*\{[^}]*user-select:\s*text/.test(fslides);
  (slidesHandles && slidesEditAllowed ? pass : fail)('M7 Slides 元件手勢＋編輯態放行 user-select',
    slidesHandles ? (slidesEditAllowed ? 'slides.css 命中（且 .editing 放行選字，不殺 contentEditable）' : '.editing 未放行 → 會殺掉手機原生選字') : 'slides.css 未給 .qp-el 手勢契約');
}

// ── 捲動容器探測器（探針側 fixture 修正，本卡 t_8ba1b3e6；**判據零變動**）──────
// 本盞原本寫死「真捲動容器是 .qword-workspace（overflow:auto）」，那是 fddd5d5 當時的
// DOM 事實。v10 手機版行動操作模式落地後，實際捲得動的變成 .qword-workspace-viewport
// （實測 sh=2402/ch=664），而 .qword-workspace 淪為版面層（實測 sh==ch==664， scrollTop
// 恆 0）⇒ 舊 fixture 在修復後的 main 上必然回「內容不夠高，捲不動」＝**假紅**，與產品
// 有無跟隨無關（實錄：修好後本盞仍紅，但同一段改打 viewport 得 Δtop=145px）。
// 故改成「哪個容器真捲得動就用誰」：判據仍是 Δtop>40（主燈）／Δtop<10（BUGGY 對照臂），
// 一個字都沒降標。兩臂共用同一支探測器，避免主燈綠、對照臂紅的容器錯位假鑑別力。
const SCROLLER_FINDER = `
    const findScroller = () => {
      const cands = [document.querySelector('.qword-workspace'),
                     document.querySelector('.qword-workspace-viewport'),
                     document.scrollingElement || document.documentElement].filter(Boolean);
      return cands.find(el => el.scrollHeight > el.clientHeight + 20) || null;
    };`;

// ===== M8 捲動時操作列跟隨選取（PM 修正 M 的回歸鎖）=====
{
  const okScroll = await evalIn(`(async function(){
    const A = window.QWordShell.adapter;
    // 重新長按選詞（用真 touch 事件由探針做；這裡先程式化選取一個詞）
    const t = A.paragraphText(${MPARA}) || '';
    const m = /[A-Za-z]{4,}/.exec(t);
    A.selection = { target: 'Body', start: { para: ${MPARA}, cp: m.index }, end: { para: ${MPARA}, cp: m.index + m[0].length } };
    A.caret = { para: ${MPARA}, cp: m.index + m[0].length };
    window.QWordShell.render();
    const bar = document.getElementById('qword-touch-bar');
    if (!bar) return { err: '無操作列（觸控態未成立？）' };
    const r = bar.getBoundingClientRect();
    ${SCROLLER_FINDER}
    const vp = findScroller();
    if (!vp) return { err: '找不到真捲得動的容器（.qword-workspace／-viewport／scrollingElement 全部 sh≤ch+20）' };
    const y0 = r.top, x0 = r.left;
    vp.scrollTop += 140;
    await new Promise(res => setTimeout(res, 220));
    const r2 = bar.getBoundingClientRect();
    vp.scrollTop = 0;
    await new Promise(res => setTimeout(res, 180));
    return { moved: Math.abs(r2.top - y0) > 40, dx: Math.round(Math.abs(r2.left - x0)), via: (vp.className || '').slice(0, 32) };
  })()`);
  if (okScroll?.err) fail('M8 捲動時操作列跟隨選取', okScroll.err);
  else if (okScroll.moved) pass('M8 捲動時操作列跟隨選取', `列隨捲動位移（Δtop>40px，捲動容器=${okScroll.via}）`);
  else fail('M8 捲動時操作列跟隨選取', `列未跟隨（Δtop≤40px）→ fixed 列會脫離選取懸在半空（容器=${okScroll.via}）`);
}

// ===== M8b BUGGY 對照：本盞由下方獨立的 BUGGY 樹跑法驗證（BUGGY_URL）=====
// 不在工作樹內做 run() 遮罩——那會把被測物件換掉、失去對產品接線的鑑別力。
// 正規做法：把修復前的樹還原到 scratch 副本，用同一支探針打它（見探針尾端說明）。
//
// 本卡（t_8ba1b3e6）抓到本盞原本的**探針側缺陷**：它只在**當前頁面**裡 evalIn，而當前
// 頁面是上方主鏈 `Page.navigate` 到 BASE（修復態）的 word.html——V8_BUGGY_URL 從頭到尾
// 只被讀進變數、從未導航過去 ⇒ 對照臂量的還是修復態，Δtop 必然 >10，判據「Bug 態下
// Δtop<10 才算具鑑別力」永遠紅（或更糟：換棵樹後假綠）。這是本倉點名的「靜態斷言讀自家
// 樹 → 假綠」同一型，只是改從導航側繞進來。修法：對照臂真導航到 BUGGY origin、重新開檔
// 再量，量完導航回 BASE（否則後續 M9 的 computed style 會量到對照樹 → 主燈被對照臂污染）。
const runBuggyArm = async (buggyUrl) => {
  await cdp.send('Page.navigate', { url: `${buggyUrl.replace(/\/$/, '')}/word.html` });
  for (let i = 0; i < 100; i++) { if (await evalIn('document.readyState') === 'complete') break; await sleep(200); }
  await evalIn('window.QWordShell.openDefaultSample()');
  for (let i = 0; i < 200; i++) { if (await evalIn('!!window.QWordEngine.engine && window.QWordEngine.paragraphCount()>0')) break; await sleep(200); }
  await sleep(900);
  const ctl = await evalIn(`(async function(){
    const A = window.QWordShell.adapter;
    const t = A.paragraphText(${MPARA}) || '';
    const m = /[A-Za-z]{4,}/.exec(t);
    A.selection = { target: 'Body', start: { para: ${MPARA}, cp: m.index }, end: { para: ${MPARA}, cp: m.index + m[0].length } };
    A.caret = { para: ${MPARA}, cp: m.index + m[0].length };
    window.QWordShell.render();
    const bar = document.getElementById('qword-touch-bar');
    if (!bar) return { err: '無操作列' };
    ${SCROLLER_FINDER}
    const vp = findScroller();
    if (!vp) return { err: '找不到真捲得動的容器（對照臂）' };
    const y0 = bar.getBoundingClientRect().top;
    vp.scrollTop += 140;
    await new Promise(res => setTimeout(res, 250));
    const y1 = bar.getBoundingClientRect().top;
    vp.scrollTop = 0;
    return { delta: Math.round(Math.abs(y1 - y0)), via: (vp.className || '').slice(0, 32),
      origin: location.origin, hasPosFn: typeof window.QWordShell._positionTouchBar === 'function' };
  })()`);
  // 導航回主鏈原點並重新就緒：M9 讀的是**當前頁面**的 computed touch-action，
  // 留在對照樹會讓主燈量到缺 pinch-zoom 的舊碼。
  await cdp.send('Page.navigate', { url: `${BASE}/word.html` });
  for (let i = 0; i < 100; i++) { if (await evalIn('document.readyState') === 'complete') break; await sleep(200); }
  await evalIn('window.QWordShell.openDefaultSample()');
  for (let i = 0; i < 200; i++) { if (await evalIn('!!window.QWordEngine.engine && window.QWordEngine.paragraphCount()>0')) break; await sleep(200); }
  await sleep(700);
  return ctl;
};
const BUGGY_URL = process.env.V8_BUGGY_URL || null;
if (!BUGGY_URL) console.log('  · M8b BUGGY 對照：未給 V8_BUGGY_URL（獨立執行時跳過，主燈 M8 已判）');
// 對照臂必在 M9 **之前**跑完並導航回 BASE：M9 讀的是當前頁面的 computed touch-action。
if (BUGGY_URL) {
  const ctl = await runBuggyArm(BUGGY_URL);
  if (ctl?.err) fail('M8b BUGGY 對照', ctl.err);
  else if (ctl.delta < 10) pass('M8b BUGGY 對照具鑑別力', `Bug 態下列不跟隨（Δtop=${ctl.delta}px，容器=${ctl.via}，原點=${ctl.origin}，_positionTouchBar=${ctl.hasPosFn ? '有' : '無'}）→ M8 判據由本次修復驅動`);
  else fail('M8b BUGGY 對照具鑑別力', `Bug 態下列仍位移 ${ctl.delta}px → M8 假綠`);
}

// ===== M9 pinch-zoom 未被誤殺（PM 修正 HIGH 的回歸鎖）=====
{
  const ta = await evalIn(`getComputedStyle(document.querySelector('.qword-page-canvas')).touchAction`);
  const okTA = /pan-y/.test(ta) && /pinch-zoom/.test(ta);
  (okTA ? pass : fail)('M9 內容區保留雙指縮放', `touch-action='${ta}'（須同時含 pan-y 與 pinch-zoom）`);
}

const red = results.filter(r => !r.ok).length;
console.log(`\n=== v8 mobile probe: ${results.length - red}/${results.length} 綠 ===`);
server?.kill(); chromeChild.kill();
process.exit(red ? 1 : 0);
