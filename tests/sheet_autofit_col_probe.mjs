/**
 * sheet_autofit_col_probe.mjs —「雙擊欄邊界 → 自動最適欄寬」瀏覽器考題（t_6482fd40）
 *
 * 存在理由（為什麼非有瀏覽器臂不可）：這條路徑的使用者入口是 `th .qs-col-resizer`
 * 的 dblclick（js/qsheet-ui.js:301），全長只在瀏覽器執行。Node selfcheck 走
 * window===undefined 分支，對它零鑑別力——所以 `core.getActiveSheet()` 這個錯字
 * （QSheetCore 只有 getter `activeSheet`，從未提供 getActiveSheet() 方法）能在倉裡
 * 存活歷輪閘門：取值當下就拋 TypeError，下一行 `if (!sheet) return` 輪不到執行。
 *
 * 七盞燈（F1/F2 走使用者真實路徑：CDP Input.dispatchMouseEvent 真滑鼠雙擊）：
 *  F0 前置自證：core 上確實**沒有** getActiveSheet、確實**有** activeSheet getter
 *     （點名 API 事實本身；日後若有人補了 getActiveSheet 方法，本燈會紅並逼我們
 *      重新確認這條考題還-lock-著東西，而不是悄悄退化成一盞恆綠的假燈）。
 *  F1 真滑鼠雙擊欄邊界 → 欄寬真的改變，且等於「最長內容×9+24」口徑（含 72/420 夾clamp）。
 *  F2 該動作的整個視窗零未捕獲例外、零 console.error（本卡的主判據：BUGGY 態的
 *     TypeError 就是從事件處理器逃出去的未捕獲例外）。
 *  F3 不得靜默無反應：toast 必須出現並點名欄別（colToLetters 口徑，第 1 欄是「A」不是
 *     「1」）與新寬度。
 *  F4 模型與 DOM 同步：core.activeSheet.colWidths 改了、th 實際渲染寬度也跟著改
 *     （防「模型寫了但沒重繪」這種看起來綠的半截修）。
 *  F5 手動拖曳調欄寬仍照常（紅線未誤殺：修 dblclick 不得把 mousedown/move/up 拖曳打斷）。
 *  F6 雙擊**儲存格**仍是進入編輯、絕不是觸發自動欄寬（防把 autoFit 掛錯靶這種投機綠）。
 *  F8 零位移的**單擊**欄邊界不得把檔案標髒（第二層缺陷鎖，見下）。
 *
 * 為什麼是**兩層**缺陷（本卡實測翻案，PM 卡面「改一行即可」前提不成立）：
 *   層 1＝`core.getActiveSheet()` 錯字（卡面所述）：進了函式必拋 TypeError。
 *   層 2＝`startColResize` 的 onUp 對**零位移**也照寫 `core.setColWidth`，它 notify
 *        ('layout') → `renderAll()` 重建整個 `<thead>` ⇒ `.qs-col-resizer` 節點在第 1 擊
 *        與第 2 擊之間被換掉 ⇒ 瀏覽器配不出 dblclick ⇒ `autoFitColumnWidth` **根本進不去**。
 *        三棵對照樹實測（同支探針只換被測根）：只修層 1 的樹 F1/F3/F4 仍全紅；加上層 2
 *        的零位移跳過後 F1/F4 轉綠（130→231px）。另側證據：零位移單擊把 state.dirty
 *        從 false 翻成 true（檔名沒動卻掛未儲存髒態），屬獨立的用戶可見後果。
 *   ⇒ 兩層都要修，且探針要同時鎖得住：F1/F3/F4 鎖層 1，F8 鎖層 2。
 *
 * 鑑別力（先紅後綠照紀律；BUGGY 臂＝把 `core.activeSheet` 改回 `core.getActiveSheet()` 錯字）：
 *   對照樹 `git archive HEAD | tar -x -C /tmp/buggy-autofit`，把 js/qsheet-ui.js 的
 *   `const sheet = core.activeSheet;`（autoFitColumnWidth 內）換回 `core.getActiveSheet()`，
 *   以 QSHEET_AUTOFIT_ROOT 指向對照樹重跑 ⇒ F1/F2/F3/F4/F7 必紅（欄寬不動＋未捕獲
 *   TypeError＋無 toast），F5/F6/F8 仍綠（證明紅的是自動欄寬這條路徑，不是整頁壞掉）。
 *   另有**第二臂**（QSHEET_AUTOFIT_BUGGY_LAYER=2）：保持錯字修復態、只把層 2 的零位移
 *   跳過拿掉 ⇒ F8 必紅（dirty false→true）、F1/F3/F4 必紅、而 **F2 必須是綠**（函式沒進去
 *   所以不拋錯）。兩臂各自只回塞一層且互不重疊，證明兩盞燈都由真實缺陷驅動；同支探針
 *   只換被測根目錄就翻紅 ⇒ 判據由修復驅動，非假綠。
 *   防假綠自證（三道）：(1) 用 HTTP 把**被測樹**的 js/qsheet-ui.js 抓下來，取其
 *   autoFitColumnWidth／startColResize 函式本體核對與當前聲明態相符，不符就 exit 2 點名
 *   「跑了等於錯態」；(2) 自起站時核對 serve 出來的 bytes 逐一分等於被測根目錄那份
 *   （實測踩過：端口被別棵樹的殘留站佔用、python 已死但有人在聽 ⇒ 整支量錯樹）；
 *   (3) 自起站子進程非零退出（EADDRINUSE）直接 exit 2，絕不沿用外部站。
 *
 * 用法：node tests/sheet_autofit_col_probe.mjs
 *   env：QSHEET_AUTOFIT_URL（外部站，未給則自起靜態站 serve 被測根目錄）
 *        QSHEET_AUTOFIT_ROOT（被測根目錄，BUGGY 對照臂指 /tmp/buggy-autofit-*）
 *        QSHEET_AUTOFIT_HTTP_PORT／QSHEET_AUTOFIT_CDP_PORT／CHROME_BIN／QSHEET_AUTOFIT_OUT
 *        QSHEET_AUTOFIT_BUGGY=1 ＋ QSHEET_AUTOFIT_BUGGY_LAYER=1|2（聲明回塞哪一層；
 *        只做前置核對與印製標記，改碼由對照樹負責）
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.QSHEET_AUTOFIT_ROOT
  ? path.resolve(process.env.QSHEET_AUTOFIT_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const BUGGY = process.env.QSHEET_AUTOFIT_BUGGY === '1';
const OUT = process.env.QSHEET_AUTOFIT_OUT || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function portFree(p) {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.once('listening', () => srv.close(() => res(true)));
    srv.listen(p, '127.0.0.1');
  });
}
async function pickPort(start) {
  for (let p = start; p < start + 80; p += 1) {
    if (await portFree(p)) return p;
  }
  throw new Error(`找不到可用埠（從 ${start} 起）`);
}

const HTTP_PORT = process.env.QSHEET_AUTOFIT_HTTP_PORT || String(await pickPort(8971));
const CDP_PORT = process.env.QSHEET_AUTOFIT_CDP_PORT || String(await pickPort(9371));
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;

const procs = [];
const cleanup = () => { for (const p of procs) { try { p.kill('SIGKILL'); } catch {} } };
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

// ---- 靜態伺服：未給 URL 時自起，serve **被測根目錄**（絕不借他人的 port／他人的樹）----
let BASE = process.env.QSHEET_AUTOFIT_URL;
let ownServer = null;
if (!BASE) {
  const srv = spawn('python3', ['-m', 'http.server', HTTP_PORT, '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  procs.push(srv);
  ownServer = srv;
  srv.on('exit', (code) => {
    // 端口被人佔用時 python 直接 EADDRINUSE 死掉；若此時「有人在聽」（例如別棵 worktree
    // 的殘留站），下面的 fetch 會成功 ⇒ 整支探針量的是別人的樹＝徹頭徹尾的假綠。
    // 故把子進程之死升級成硬紅，絕不讓它靜默沿用外部站。
    if (code !== 0 && code !== null) {
      console.error(`自起靜態站異常退出（code=${code}）＝多半是端口 ${HTTP_PORT} 已被佔用。本探針絕不沿用外部站，請換 QSHEET_AUTOFIT_HTTP_PORT。`);
      process.exit(2);
    }
  });
  BASE = `http://127.0.0.1:${HTTP_PORT}`;
  for (let i = 0; i < 40; i++) {
    try { await fetch(`${BASE}/sheet.html`); break; } catch { await sleep(200); }
    if (i === 39) { console.error('自起靜態站起不來'); process.exit(2); }
  }
}
BASE = BASE.replace(/\/$/, '');

// ---- 防假綠自證：被測樹的 qsheet-ui.js 的標的碼必須與當前聲明態相符 ----
// 刻意只取標的函式本體判態，不掃整檔：同一檔其他處本來就有 `core.activeSheet`
// （L269/L1031/…），拿整檔字串比對會讓 BUGGY 樹看起來「兩種態都有」而誤過。
// BUGGY 臂可選兩層（BUGGY_LAYER）：
//   層 1＝autoFitColumnWidth 的錯字（卡面指定的 BUGGY 臂）
//   層 2＝startColResize.onUp 的零位移跳過被拿掉（此時 autoFit 用的是**對的** activeSheet
//        ⇒ 若只看錯字，這棵樹是「GOOD」；紅燈只能由 F1/F8 這條真實路徑解釋，
//         這正是證明第二層修復不是裝飾的唯一手段）
const servedUi = await (await fetch(`${BASE}/js/qsheet-ui.js`)).text();
if (servedUi.length < 1000) {
  console.error(`被測樹的 js/qsheet-ui.js 取不到或過短（${servedUi.length} bytes）＝源碼鎖與瀏覽器斷言都無效`
    + '（404 頁面最像這種態：端口被佔用卻有人在聽，量到的是別棵樹）');
  process.exit(2);
}
// 內容指紋：自起站時，serve 出來的 qsheet-ui.js 必須逐 bytes 等於被測根目錄的那一份，
// 否則就是測到別人的站（端口被撞時 python 已死、但別人的站在聽 → 整支探針量錯樹）。
if (ownServer) {
  const diskUi = fs.readFileSync(path.join(ROOT, 'js/qsheet-ui.js'), 'utf8');
  if (diskUi !== servedUi) {
    console.error(`serve 內容指紋不符被測根目錄（serve=${servedUi.length}B 本樹=${diskUi.length}B）`
      + `＝端口 ${HTTP_PORT} 上的站不是 serve ${ROOT} 的站，拒絕結算（本探針絕不沿用外部站）。`);
    process.exit(2);
  }
}
const servedFn = /function autoFitColumnWidth[\s\S]*?\n\}/.exec(servedUi)?.[0] || '';
const servedResize = /function startColResize[\s\S]*?\n\}\n/.exec(servedUi)?.[0] || '';
if (!servedFn || !servedResize) {
  console.error('被測樹找不到 autoFitColumnWidth 或 startColResize 函式本體＝產品被改到考題失去標的，拒絕結算');
  process.exit(2);
}
const hasGoodCall = /const sheet = core\.activeSheet;/.test(servedFn);
const hasBuggyCall = /const sheet = core\.getActiveSheet\(\);/.test(servedFn);
// 層 2 修復態的指紋：onUp 在零位移時提前 return（不等於 finalW 就不寫模型）。
const hasZeroGuard = /finalW === Math\.round\(startW\)/.test(servedResize);
const layer = BUGGY ? (process.env.QSHEET_AUTOFIT_BUGGY_LAYER === '2' ? '2' : '1') : '0';
let stateOk = false;
if (layer === '0') stateOk = hasGoodCall && hasZeroGuard;
else if (layer === '1') stateOk = hasBuggyCall && hasZeroGuard;
else stateOk = hasGoodCall && !hasZeroGuard;
if (!stateOk) {
  console.error(`態不符：聲明 ${BUGGY ? `BUGGY（層 ${layer}）` : 'GOOD'}，但被測樹實測 `
    + `autoFit 用 activeSheet=${hasGoodCall}／getActiveSheet()=${hasBuggyCall}／零位移守門=${hasZeroGuard}。`
    + '＝對照樹沒真的注入要回塞的那一層（或測到別棵樹），跑了等於錯態假綠，拒絕結算。');
  process.exit(2);
}

// ---- headless Chrome（自起專用埠＋獨立 profile，不碰用戶 9222）----
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'qs-autofit-prof-'));
const chrome = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${prof}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', 'about:blank',
], { stdio: 'ignore' });
procs.push(chrome);

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = [];
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
      for (const fn of this.listeners) { try { fn(d); } catch {} }
    });
  }
  on(fn) { this.listeners.push(fn); }
  send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params, sessionId }));
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 25000);
    });
  }
  async eval(expr, sessionId) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.result?.exceptionDetails) {
      return { __ex: String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || '').slice(0, 240) };
    }
    return { value: r.result?.result?.value };
  }
}

let ws = null;
for (let i = 0; i < 40 && !ws; i++) {
  await sleep(400);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const page = list.find((t) => t.type === 'page') || list[0];
    if (page?.webSocketDebuggerUrl) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
}
if (!ws) { console.error('起不了 headless Chrome（查 CHROME_BIN）'); process.exit(2); }
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const cdp = new CDP(ws);

// 錯誤採集：分相位累積。未捕獲例外（Runtime.exceptionThrown）與 console.error 都算髒。
let phase = 'load';
const dirty = { load: [], click0: [], autofit: [], drag: [], cellDbl: [] };
const push = (kind, msg) => { (dirty[phase] || (dirty[phase] = [])).push(`${kind}: ${String(msg).slice(0, 200)}`); };
cdp.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params?.exceptionDetails;
    push('exception', d?.exception?.description || d?.text || '(無描述)');
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
    push('console', (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  }
  if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error' && m.params.entry.source === 'javascript') {
    push('log', m.params.entry.text);
  }
});

const { sessionId } = await cdp.send('Target.attachToTarget', {
  targetId: (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId, flatten: true,
}, undefined);
await cdp.send('Page.enable', {}, sessionId);
await cdp.send('Runtime.enable', {}, sessionId);
await cdp.send('Log.enable', {}, sessionId).catch(() => {});
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
await cdp.send('Page.navigate', { url: `${BASE}/sheet.html?sample=1` }, sessionId);
for (let i = 0; i < 60; i++) {
  const r = await cdp.eval('typeof window.QSheetShell !== "undefined"', sessionId);
  if (r.value === true) break;
  await sleep(250);
  if (i === 59) { console.error('sheet.html 未啟動（QSheetShell 未掛載）——控制樹未載入，後續斷言無效'); process.exit(2); }
}
await sleep(600);

const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); };
const evalIn = async (expr) => {
  const r = await cdp.eval(expr, sessionId);
  if (r.__ex) { console.error(`探針求值拋錯：${r.__ex}`); process.exit(2); }
  return r.value;
};

/** 讀第 col 欄的表頭渲染寬度與模型欄寬（每次重新取元素：欄寬變動會觸發整表重繪）。 */
const readWidths = (col) => evalIn(`(() => {
  const core = window.QSheetShell.core;
  const th = document.querySelector('#qs-grid thead th[data-col="${col}"]');
  return {
    dom: th ? Math.round(th.getBoundingClientRect().width) : null,
    model: core.activeSheet && core.activeSheet.colWidths.has(${col}) ? core.activeSheet.colWidths.get(${col}) : null,
  };
})()`);

/** 依產品口徑算出期望欄寬：max(最長內容字數,4)×9+24，夾 [72,420]。用頁內自己的資料算。 */
const expectWidth = (col) => evalIn(`(() => {
  const core = window.QSheetShell.core;
  let maxChars = 4;
  for (let r = 1; r <= core.state.visibleRows; r++) {
    const v = String(core.getCellDisplay(core.activeSheetIndex, r, ${col}) || '');
    if (v.length > maxChars) maxChars = v.length;
  }
  return Math.max(72, Math.min(420, Math.round(maxChars * 9 + 24)));
})()`);

/** 真滑鼠雙擊第 col 欄表頭的拖曳把手（.qs-col-resizer），走使用者真實路徑。 */
async function realDblClickResizer(col) {
  const box = await evalIn(`(() => {
    const el = document.querySelector('#qs-grid thead th[data-col="${col}"] .qs-col-resizer');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (!box) return null;
  for (const clickCount of [1, 2]) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount }, sessionId);
    await sleep(40);
  }
  await sleep(450);
  return box;
}

// ================================================================ F0 前置自證
const f0 = await evalIn(`(() => {
  const core = window.QSheetShell.core;
  return {
    hasGetActive: typeof core.getActiveSheet,
    hasActiveGetter: !!core.activeSheet,
    sheetName: core.activeSheet ? core.activeSheet.name : null,
  };
})()`);
check('F0 前置自證：core 無 getActiveSheet 方法、有 activeSheet getter（考題 lock 的 API 事實成立）',
  f0?.hasGetActive === 'undefined' && f0?.hasActiveGetter === true,
  `typeof core.getActiveSheet=${f0?.hasGetActive} activeSheet=${f0?.hasActiveGetter} sheet="${f0?.sheetName}"`);

const COL = 1; // 示範檔案第 1 欄：初始 130px，A1 標題 23 字 → 口徑 23×9+24=231px
const before = await readWidths(COL);

// ================================================================ F8 零位移單擊不標髒（層 2 鎖）
// 必跑在自動欄寬之前：雙擊本身會把髒態翻成 true，先跑就量不到「乾淨基線」。
// 這一盞鎖的是第二層缺陷——若有人把 onUp 的零位移跳過拿掉，本燈立刻紅（實測驅動，
// 見檔頭「為什麼是兩層缺陷」）。
phase = 'click0';
const dirtySnap = () => evalIn(`(() => {
  const c = window.QSheetShell.core;
  return { dirty: c.state.dirty, w: c.activeSheet.colWidths.get(${COL}) || null };
})()`);
const dBefore = await dirtySnap();
const zeroBox = await evalIn(`(() => {
  const el = document.querySelector('#qs-grid thead th[data-col="${COL}"] .qs-col-resizer');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
if (!zeroBox) {
  check('F8 零位移單擊欄邊界不得把檔案標髒（也不得改模型欄寬）', false, '找不到把手');
} else {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: zeroBox.x, y: zeroBox.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: zeroBox.x, y: zeroBox.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
  await sleep(400);
  const dAfter = await dirtySnap();
  check('F8 零位移單擊欄邊界不得把檔案標髒（也不得改模型欄寬）',
    dBefore?.dirty === false && dAfter?.dirty === false && dAfter?.w === dBefore?.w && (dirty.click0 || []).length === 0,
    `dirty ${dBefore?.dirty}→${dAfter?.dirty}｜模型寬度 ${dBefore?.w}→${dAfter?.w}｜該相位髒 ${(dirty.click0 || []).length} 筆`);
}

// ================================================================ F1–F4 真滑鼠雙擊欄邊界
phase = 'autofit';
await evalIn(`(() => { const t = document.getElementById('qs-toast'); t.textContent = ''; t.classList.remove('show'); })()`, sessionId);
const dbl = await realDblClickResizer(COL);
const after = await readWidths(COL);
const toast = await evalIn(`(() => ({ text: document.getElementById('qs-toast').textContent, shown: document.getElementById('qs-toast').classList.contains('show') }))()`, sessionId);
const want = await expectWidth(COL);
phase = 'load';

if (!dbl) {
  check('F1 真滑鼠雙擊欄邊界後欄寬改變', false, '找不到 th .qs-col-resizer（把手不存在＝用戶根本雙擊不到）');
} else {
  check(`F1 真滑鼠雙擊欄邊界 → 欄寬改變並落在「最長內容×9+24」口徑（夾 72/420）`,
    after?.dom != null && after.dom !== before.dom && Math.abs(after.dom - want) <= 1,
    `第 ${COL} 欄 dom ${before.dom}px → ${after.dom}px｜口徑期望 ${want}px`);
  const dirtyHere = dirty.autofit || [];
  check('F2 雙擊自動欄寬全程零未捕獲例外、零 console.error',
    dirtyHere.length === 0,
    dirtyHere.length ? `髒 ${dirtyHere.length} 筆：${dirtyHere[0]}` : '未捕獲例外 0／console.error 0');
  // toast 形如「已將第 A 欄調整至最適寬度 (231px)」：欄別由產品自己的 colToLetters
  // 決定（第 1 欄＝A），探針不自己猜字母，只從文案解析並與模型寬度交叉核對。
  const m3 = /已將第\s*([A-Z]+)\s*欄調整至最適寬度\s*\((\d+)px\)/.exec(toast?.text || '');
  check('F3 不得靜默無反應：toast 必須出現並點名欄別與新寬度（數字要與模型一致）',
    toast?.shown === true && Boolean(m3) && Number(m3[2]) === after?.model,
    `toast=${JSON.stringify((toast?.text || '').slice(0, 70))} shown=${toast?.shown} 解析=${JSON.stringify(m3 && { col: m3[1], px: Number(m3[2]) })} model=${after?.model}`);
  check('F4 模型與 DOM 同步（core.colWidths 改了，th 實際渲染寬度也必須跟上）',
    after?.model != null && after?.dom != null && Math.abs(after.model - after.dom) <= 1 && after.model !== before.dom,
    `model=${after?.model} dom=${after?.dom}（雙擊前 dom=${before.dom}）`);
}

// ================================================================ F5 手動拖曳照常（紅線未誤殺）
phase = 'drag';
const dragBefore = await readWidths(COL);
const dragBox = await evalIn(`(() => {
  const el = document.querySelector('#qs-grid thead th[data-col="${COL}"] .qs-col-resizer');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
if (!dragBox) {
  check('F5 手動拖曳把手調整欄寬仍照常（修 dblclick 不得打斷 mousedown/move/up）', false, '找不到把手');
} else {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dragBox.x, y: dragBox.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
  for (let dx = 20; dx <= 100; dx += 20) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragBox.x + dx, y: dragBox.y, button: 'left', buttons: 1 }, sessionId);
    await sleep(30);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dragBox.x + 100, y: dragBox.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
  await sleep(400);
  const dragAfter = await readWidths(COL);
  const grew = dragAfter?.dom != null && dragAfter.dom >= dragBefore.dom + 80;
  check('F5 手動拖曳把手調整欄寬仍照常（紅線未誤殺：拖 +100px 欄寬確實變寬）',
    grew && (dirty.drag || []).length === 0,
    `拖曳前 dom=${dragBefore?.dom} → ${dragAfter?.dom}｜該相位髒 ${(dirty.drag || []).length} 筆`);
}

// ================================================================ F6 雙擊儲存格＝編輯，不是自動欄寬
phase = 'cellDbl';
const widthBeforeCell = await readWidths(2);
const cellBox = await evalIn(`(() => {
  const td = document.querySelector('td.qs-cell[data-r="3"][data-c="2"]');
  if (!td) return null;
  const r = td.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
if (!cellBox) {
  check('F6 雙擊儲存格仍進入編輯、不觸發自動欄寬（把手掛錯靶的投機綠擋得下來）', false, '找不到儲存格 3,2');
} else {
  for (const clickCount of [1, 2]) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cellBox.x, y: cellBox.y, button: 'left', buttons: 1, clickCount }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cellBox.x, y: cellBox.y, button: 'left', buttons: 0, clickCount }, sessionId);
    await sleep(40);
  }
  await sleep(300);
  const edit = await evalIn(`(() => ({
    open: document.getElementById('qs-cell-editor').classList.contains('open'),
    editing: Boolean(window.QSheetShell.core && document.getElementById('qs-cell-editor').classList.contains('open')),
  }))()`, sessionId);
  const widthAfterCell = await readWidths(2);
  check('F6 雙擊儲存格仍進入編輯、不觸發自動欄寬（autoFit 掛錯靶的投機綠擋得下來）',
    edit?.open === true && widthAfterCell?.dom === widthBeforeCell?.dom && (dirty.cellDbl || []).length === 0,
    `編輯態 open=${edit?.open} 第 2 欄 dom ${widthBeforeCell?.dom}→${widthAfterCell?.dom}｜髒 ${(dirty.cellDbl || []).length} 筆`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
}

// ================================================================ F7 源碼防回退鎖
// 讀**被測樹**原始檔：把「core.getActiveSheet() 這串錯字回到 js/qsheet-ui.js」直接判紅。
// 這是防回退的後備鎖（瀏覽器側 F1/F2 才是主判據——源碼鎖單獨存在時，「碼對了但路徑壞了」
// 這種態它看不見，所以本燈絕不能獨自代表本卡通過）。
const uiSrc = fs.readFileSync(path.join(ROOT, 'js/qsheet-ui.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(ROOT, 'js/qsheet-core.js'), 'utf8');
const fnBody = /function autoFitColumnWidth[\s\S]*?\n\}/.exec(uiSrc)?.[0] || '';
const resizeBody = /function startColResize[\s\S]*?\n\}\n/.exec(uiSrc)?.[0] || '';
check('F7 源碼防回退：autoFit 取 core.activeSheet＋onUp 零位移不寫模型＋core 端無 getActiveSheet 可被誤接',
  /const sheet = core\.activeSheet;/.test(fnBody)
  && !/core\.getActiveSheet\(\)/.test(fnBody)
  && /finalW === Math\.round\(startW\)/.test(resizeBody)
  && !/getActiveSheet\s*\(/.test(coreSrc),
  `autoFit 內 activeSheet=${/core\.activeSheet/.test(fnBody)}／殘留 getActiveSheet=${/core\.getActiveSheet\(\)/.test(fnBody)}`
  + `／onUp 零位移守門=${/finalW === Math\.round\(startW\)/.test(resizeBody)}／core 端定義=${/getActiveSheet\s*\(/.test(coreSrc)}`);

// ---- 載入相位髒髒報（不擋紅燈，但誠實印出，避免哪天它變成遮蓋）----
const loadDirty = (dirty.load || []).filter((s) => !/favicon|404 \(Not Found\)/i.test(s));

let red = 0;
console.log(`[態=${BUGGY ? `BUGGY（回塞層 ${layer}${layer === '1' ? '＝錯字' : '＝零位移寫入'}）` : 'GOOD（本樹修復態）'}`
  + `｜被測根=${ROOT}｜站點=${BASE}｜埠 http=${HTTP_PORT} cdp=${CDP_PORT}]`);
console.log(`載入相位未捕獲例外/console.error：${loadDirty.length} 筆${loadDirty.length ? ` → ${loadDirty[0]}` : ''}`);
for (const r of results) {
  console.log(`${r.ok ? ' 綠' : ' 紅'} ${r.name} — ${r.detail}`);
  if (!r.ok) red += 1;
}
console.log(`\nSHEET_AUTOFIT ${red === 0 ? 'GREEN' : 'RED'} 紅=${red}/${results.length}`);
if (BUGGY) {
  console.log(layer === '1'
    ? 'BUGGY 層 1（錯字）：本態**預期必紅**——紅的是 F1/F2/F3/F4（TypeError 逃到未捕獲）＋F7。'
    : 'BUGGY 層 2（零位移寫入）：本態**預期必紅**——紅的是 F1/F3/F4（dblclick 配對被重繪殺掉）'
      + '＋F8（髒態），而 F2 應為**綠**：函式根本沒進去，所以連錯都不拋——'
      + '這正是「只驗零 console 錯誤」會假綠的那一層。');
}
if (OUT) { try { fs.writeFileSync(OUT, JSON.stringify({ mode: BUGGY ? 'buggy' : 'good', root: ROOT, base: BASE, rows: results, dirty }, null, 2)); } catch {} }
process.exit(red === 0 ? 0 : 1);
