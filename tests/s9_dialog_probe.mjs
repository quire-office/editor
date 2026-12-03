/**
 * S9-F 探針：自訂對話框元件取代原生 alert / confirm / prompt（真滑鼠＋真敲鍵）
 *
 * 驗的不是「有對話框」，而是原生框做不到、因此換掉之後必須真的成立的四件事：
 * 1) 全程零原生呼叫：進場就把 window.prompt/confirm/alert 換成記錄器，任何一次被
 *    呼叫都算紅。這條是倉庫級規則的機械鎖，不是裝飾。
 * 2) 重新命名走真滑鼠雙擊 → 真敲鍵 → 真 Enter，模型與分頁標籤同步改變。
 *    走真事件鏈（CDP Input.dispatchMouseEvent / dispatchKeyEvent），不用
 *    focus() 賦值糊過去（那樣的「綠」只證明程式碼能跑，不證明用戶點得動）。
 * 3) 名稱無效時框保持開啟並在框內顯示原因（原生 prompt 只能關掉、然後默默失敗）。
 *    這條是本次替換的實質價值所在，所以單獨成燈。
 * 4) 唯讀降級態不開輸入框，而是說明原因 —— 不讓用戶打完字才發現白打。
 *
 * 另附兩條紅線：對話框文字一律經 textContent（打 <b> 標籤不得生成元素）、
 * 以及框內不得出現 emoji（設計規範）。
 *
 * 用法：node tests/s9_dialog_probe.mjs
 *   env：S9F_ROOT（要測的工作樹根，預設本檔上層；BUGGY 對照臂指 /tmp 副本）
 *        S9F_FIXTURES（fixture 目錄，預設 /tmp/s9_fixtures）
 *        S9F_HTTP_PORT / S9F_CDP_PORT（預設 8857 / 9257，被佔自動 +10 跳）
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = process.env.S9F_ROOT
  ? path.resolve(process.env.S9F_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = process.env.S9F_FIXTURES || '/tmp/s9_fixtures';
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const BUGGY = !!process.env.S9F_BUGGY_DIR;

async function portFree(p) {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.once('listening', () => srv.close(() => res(true)));
    srv.listen(p, '127.0.0.1');
  });
}
async function pickPort(start) {
  for (let p = start; p < start + 60; p += 10) {
    if (await portFree(p)) return p;
  }
  throw new Error(`找不到可用埠（從 ${start} 起）`);
}
const HTTP_PORT = process.env.S9F_HTTP_PORT || String(await pickPort(8857));
const CDP_PORT = process.env.S9F_CDP_PORT || String(await pickPort(9257));
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;

for (const f of ['chart_only.xlsx', 'plain.xlsx', 'pivot_mixed.xlsx']) {
  if (!fs.existsSync(path.join(FIXTURES, f))) {
    console.error(`找不到 fixture：${path.join(FIXTURES, f)}（先跑 scratch/s9_make_fixtures.py）`);
    finish(2);
  }
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
    });
  }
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
    if (r.result?.exceptionDetails) throw new Error(`頁面例外：${r.result.exceptionDetails.text}`);
    return r.result?.result?.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); };

const procs = [];
// 總時鐘看門狗：探針卡住（瀏覽器起不來、CDP 無回應）必須以「未判定」退出，
// 不能無限期掛著 —— 否則跑鑑別力對照的腳本會整輪被一個變體拖死（實測過）。
const WATCHDOG_MS = Number(process.env.S9F_WATCHDOG_MS || 240000);
const watchdog = setTimeout(() => {
  console.log(`\n探針超過 ${WATCHDOG_MS / 1000} 秒未完成 —— 判定為未通過（非綠）。`);
  console.log('S9_F_DIALOG RED');
  process.exit(1);
}, WATCHDOG_MS);
watchdog.unref();
const finish = (code) => { clearTimeout(watchdog); process.exit(code); };
const cleanup = () => { for (const p of procs) { try { p.kill('SIGKILL'); } catch {} } };
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(130); });

// ---------- 靜態鎖（Node 側，先跑：瀏覽器跑不起來時這幾條仍有效）----------
{
  const jsDir = path.join(ROOT, 'js');
  const files = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'));
  // 注意兩個形式都要抓：裸呼叫 prompt( 與全限定 window.prompt(。
  // 只寫 (?:^|[^.\w$]) 會把 window.prompt( 放過（點號被排除），而那正是最常見的
  // 寫法 —— 本輪實測：注入 window.prompt(...) 時 X1 照綠，是實打實的漏檢。
  const NATIVE_RE = /(^|[^.\w$])(alert|confirm|prompt)\s*\(|\bwindow\s*\.\s*(alert|confirm|prompt)\s*\(/;
  const hits = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(jsDir, f), 'utf8');
    src.split('\n').forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '')
        .replace(/\/\*[\s\S]*?\*\//g, '') // 區塊註解（起首行）
        .replace(/^\s*\*.*$/, '');          // 區塊註解的續行
      if (NATIVE_RE.test(code)) hits.push(`${f}:${i + 1}: ${line.trim().slice(0, 70)}`);
    });
  }
  check('X1 js/ 內零原生 alert/confirm/prompt 呼叫', hits.length === 0, hits.slice(0, 5).join(' | '));

  const comp = fs.readFileSync(path.join(jsDir, 'ui-dialog.js'), 'utf8');
  check('X2 元件匯出 promptText/confirmAction/alertNotice 三件套',
    /export function promptText/.test(comp) && /export function confirmAction/.test(comp) && /export function alertNotice/.test(comp));
  check('X3 元件不使用 emoji（設計規範：純文字與功能性圖標）',
    !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u.test(comp),
    (comp.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || []).slice(0, 4).join(''));
  const shell = fs.readFileSync(path.join(jsDir, 'qsheet-ui.js'), 'utf8');
  check('X4 外殼以命名空間方式匯入元件（cache-skew 紅線：混合快取只降級不整頁死）',
    /import \* as \w+ from '\.\/ui-dialog\.js'/.test(shell));
  check('X5 元件文字一律經 textContent/value，不用 innerHTML 拼裝',
    !/\.innerHTML\s*=/.test(comp));
  // X6：聚焦路徑不得使用 requestAnimationFrame。背景分頁（visibilityState=hidden）
  // 不排程 rAF，而背景分頁正是原生框失效、本元件存在的理由；依賴 rAF 會讓元件
  // 在最需要它的場景靜默不聚焦（敲鍵落空、Esc 看似失靈）。本倉真機實測過此缺陷
  // （A4/A6/B2 三盞紅），故用靜態鎖釘死 —— headless 環境 rAF 照樣排程，行為斷言
  // 在該環境物理上驗不到，只有靜態鎖驗得到。
  // 掃描前先剝註解：元件的說明註解裡會出現「requestAnimationFrame」這個字（解釋
  // 為何不用它），連註解一起掃會把文檔踩成缺陷 —— 這是本倉已記過的坑（靜態鎖連
  // 註解一起掃，被自己寫的說明註解踩雷）。靜態鎖只准掃可執行碼。
  const compCode = comp
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  check('X6 元件聚焦不經 requestAnimationFrame（背景分頁 rAF 不排程）',
    !/requestAnimationFrame/.test(compCode),
    (compCode.match(/requestAnimationFrame/g) || []).length + ' 處（可執行碼）');

  // X7：IME 安全。繁中注音／倉頡用 Enter 確認候選字時，那次 Enter 的意義是「選字」
  // 不是「送出」。少了compositionstart 旗標與 keyCode===229 這道判準，用戶按 Enter
  // 選字會把殘碼直接送出並關閉對話框（只在 IME 下發生 → 一般測試全綠、用戶天天踩）。
  const imeGuard = /compositionstart[\s\S]{0,600}?keyCode\s*===?\s*229/.test(compCode);
  check('X7 promptText 必須追蹤輸入法組字（compositionstart + keyCode 229）',
    imeGuard, '未在同一輸入框上同時看到 compositionstart 追蹤與 keyCode 229 判準');

  // X8：危險確認框的預設焦點必須在安全動作（取消）。誤按 Enter 不該執行不可逆操作。
  check('X8 危險確認框預設焦點給取消鈕（danger 時不得預設 okBtn）',
    /initialFocus:\s*danger\s*\?\s*cancelBtn\s*:\s*okBtn/.test(compCode),
    '找不到 danger ? cancelBtn : okBtn 的安全預設');

  // X9：分頁列的鍵盤處理必須先擋掉從子元素（刪除鈕 ×）冒泡上來的 event，
  // 否則 Tab 到 × 按 Enter 會開出「重新命名」而不是刪除。
  check('X9 分頁 keydown 必須先擋子元素冒泡（× 鈕的 Enter 不得被分頁搶走）',
    /if\s*\(\s*e\.target\s*!==\s*tab\s*\)\s*return/.test(shell),
    '分頁 keydown 缺少 e.target !== tab 的冒泡防護');

  // X10：分頁列清空改用 replaceChildren：innerHTML='' 在嚴格 Trusted Types CSP 下
  // 直接丟 TypeError（分頁列整個消失），也是 HTML sink。
  check('X10 分頁列清空不用 innerHTML（Trusted Types / HTML sink 紅線）',
    !/sheetTabsEl\.innerHTML\s*=/.test(shell) && /sheetTabsEl\.replaceChildren\(/.test(shell),
    '仍需改用 replaceChildren()');

  // X11：分頁必須留在 Tab 序列裡，而且是 roving（只有選中那顆可 Tab 停靠）。
  // 這是一條補缺口的鎖：本輪鑑別力測試把 `tab.tabIndex = -1;` 注進去，探針全綠通過
  // —— 也就是「連唯一那顆 Tab 停靠點都拿掉、鍵盤使用者完全到不了分頁」這種缺陷
  // 當時沒有任何一盞燈會紅（role=tab 不可聚焦＝重新命名只剩滑鼠一條路，正好抹掉
  // S9-F 對鍵盤路徑的全部意義）。所以補這條靜態鎖，另配 G 組的真鍵盤行為斷言。
  // 判準要同時擋兩種退化：(a) 選中分頁也變 -1（鍵盤到不了），(b) 每顆都 0
  // （20 張表要按 20 次 Tab 才穿過分頁列，且偏離 role=tab 的預期導覽模型）。
  check('X11 分頁 tabindex 是 roving 且選中那顆可 Tab 停靠（鍵盤得到分頁）',
    /tab\.tabIndex\s*=\s*isActive\s*\?\s*0\s*:\s*-1\s*;/.test(shell),
    '需為 tab.tabIndex = isActive ? 0 : -1;（選中可 Tab、非選中跳過）');
}

// ---------- 瀏覽器 ----------
// 自起站綁定自證三道閘（t_b3f6abac）：pickPort 只保證「開站前埠乾淨」，不看子進程活不活、
// 也不看 serve 的內容是不是本樹（本探針的 BUGGY 對照臂以 S9F_ROOT 指 /tmp 副本，指紋閘正好
// 證明「測的確實是那棵副本」而非別人的殭屍站）。見 tests/lib/self_serve_gate.mjs。
const httpGate = await ensureOwnStaticServer({
  root: ROOT, port: Number(HTTP_PORT), envName: 'S9F_HTTP_PORT', page: 'sheet.html', label: 's9_dialog_probe',
});
procs.push(httpGate.child);
const BASE_URL = `${httpGate.base}/sheet.html`;

const prof = fs.mkdtempSync(path.join(os.tmpdir(), 's9f_prof_'));
const chrome = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${prof}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', 'about:blank',
], { stdio: 'ignore' });
procs.push(chrome);
let ws = null;
for (let i = 0; i < 40 && !ws; i++) {
  await sleep(400);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const page = list.find((t) => t.type === 'page') || list[0];
    if (page?.webSocketDebuggerUrl) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch {}
}
if (!ws) { console.error('起不了 headless Chrome'); finish(2); }
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const cdp = new CDP(ws);
const { sessionId } = await cdp.send('Target.attachToTarget', {
  targetId: (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId, flatten: true,
});
await cdp.send('Page.enable', {}, sessionId);
await cdp.send('Runtime.enable', {}, sessionId);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
await cdp.send('Page.navigate', { url: BASE_URL }, sessionId);
await sleep(3500);

check('A0 sheet.html 啟動（QSheetShell 掛載）',
  await cdp.eval('typeof window.QSheetShell !== "undefined"', sessionId) === true);

// 原生對話框記錄器：必須在任何使用者動作前裝上，且用 Proxy 式攔截而非刪除
// （刪除會讓「呼叫原生」變成例外而非可計數的事件，反而漏掉缺陷）。
await cdp.eval(`(() => {
  window.__nativeCalls = [];
  for (const name of ['alert', 'confirm', 'prompt']) {
    const orig = window[name];
    window['__orig_' + name] = orig;
    window[name] = function (...a) { window.__nativeCalls.push(name + ':' + String(a[0] ?? '')); return name === 'prompt' ? null : (name === 'confirm' ? false : undefined); };
  }
  window.__probeErrors = [];
  window.addEventListener('error', (e) => window.__probeErrors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => window.__probeErrors.push('rejection:' + String(e.reason)));
  return true;
})()`, sessionId);

/**
 * 狀態讀取用的不擲例外版：對話框沒出現時 `document.querySelector(...).value`
 * 會擲 TypeError，用會擲的 eval 就讓整輪探針崩在中間，只報得出「0 盞燈」——
 * 那是把缺陷報成「無法判定」。這裡回傳 '#ERR' 讓後面的斷言正常走「值不對」分支，
 * 明確紅在該紅的燈上。
 */
async function evalSafe(expr, fallback = null) {
  try {
    return await cdp.eval(expr, sessionId);
  } catch {
    return fallback === undefined ? '#ERR' : fallback;
  }
}

const nativeCount = () => cdp.eval('window.__nativeCalls.length', sessionId);
const nativeList = () => cdp.eval('JSON.stringify(window.__nativeCalls)', sessionId);

async function fixtureOpen(file) {
  const b64 = fs.readFileSync(path.join(FIXTURES, file)).toString('base64');
  await cdp.eval(`(async () => {
    const bin = atob(${JSON.stringify(b64)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await window.QSheetShell.openFile(bytes, ${JSON.stringify(file)});
    return true;
  })()`, sessionId);
  await sleep(700);
}

/** 真滑鼠雙擊（clickCount 1 → 2，對齊瀏覽器實際事件序列）。 */
async function realDoubleClick(x, y) {
  for (const [type, clickCount] of [['mousePressed', 1], ['mouseReleased', 1], ['mousePressed', 2], ['mouseReleased', 2]]) {
    await cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount }, sessionId);
    await sleep(40);
  }
  await sleep(450);
}
/** 真敲鍵（逐字元 keyDown/keyChar/keyUp，含 IME 未 composing 的預設態）。 */
async function realType(text) {
  for (const ch of text) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }, sessionId);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyChar', key: ch, text: ch, unmodifiedText: ch }, sessionId);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }, sessionId);
    await sleep(25);
  }
}
/**
 * 以真敲鍵清空輸入框：逐字 Backspace，不用 Ctrl+A。
 * （實測 CDP 的 ctrl+a 在此環境不會觸發 input 全選，依賴它會變成「部分清空」，
 * 後面的斷言就測到 append 後的字串而非預期值。）
 */
async function realClear(len) {
  for (let i = 0; i < Math.max(len, 1); i++) await realKey('Backspace', 'Backspace', 8);
}
/** 讀目前輸入框長度；框不在時回 0（不擲例外，讓「框沒開」由斷言負責報紅）。 */
const inputLen = () => evalSafe('document.querySelector(".qs-dialog-card input").value.length', 0);
/** 把焦點交給對話框輸入框（用真 focus 於元素本身，不是注入 value）。 */
const focusDialogInput = () => evalSafe(`(() => {
  const el = document.querySelector('.qs-dialog-card input');
  if (!el) return 'NO_INPUT';
  el.focus();
  return document.activeElement === el ? 'OK' : 'NOT_FOCUSED';
})()`, 'NO_INPUT');
async function realKey(key, code, vk, text = undefined) {
  // text 只在「要靠 keypress 預設行為啟動」的按鍵傳（例如 Enter 啟動已聚焦的按鈕）。
  // CDP 不帶 text 的 keyDown 不會產生 keypress，按鈕的 Enter 啟動就不會發生 ——
  // 那是派送失真，會把正確的實作測成紅燈。
  const base = { key, code, windowsVirtualKeyCode: vk };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(text ? { text } : {}) }, sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, sessionId);
  await sleep(120);
}
const tabRect = (idx = 0) => cdp.eval(`(() => {
  const tabs = document.querySelectorAll('.qs-sheet-tab');
  const el = tabs[${idx}];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  // 名稱在 <span> 內；讀 textContent 會把刪除鈕的 × 一起吃進來，斷言就會拿
  // 「工作表1×」這種含裝飾字元的值去比對（既有渲染結構不是缺陷）。
  const label = (el.querySelector('span') || el).textContent;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, text: label, count: tabs.length };
})()`, sessionId);
const dialogState = () => cdp.eval(`(() => {
  // 模型與分頁狀態無論框開著與否都要回：A6/B2 驗的是「關閉之後模型變成什麼」，
  // 若在 !card 時提前回傳就會拿到 undefined，斷言把「欄位不存在」誤報成「值不對」。
  const tabLabels = [...document.querySelectorAll('.qs-sheet-tab')]
    .map((t) => (t.querySelector('span') || t).textContent);
  const modelNames = window.QSheetShell.core.sheets.map((s) => s.name);
  const card = document.querySelector('.qs-dialog-card');
  if (!card) {
    return { present: false, overlayCount: document.querySelectorAll('.qs-dialog-overlay').length, tabLabels, modelNames };
  }
  const input = card.querySelector('input');
  const err = card.querySelector('[role="alert"]');
  return {
    present: true,
    overlayCount: document.querySelectorAll('.qs-dialog-overlay').length,
    role: card.getAttribute('role'),
    ariaModal: card.getAttribute('aria-modal'),
    labelledBy: card.getAttribute('aria-labelledby'),
    labelExists: Boolean(card.querySelector('#' + CSS.escape(card.getAttribute('aria-labelledby') || '__none__'))),
    title: (card.querySelector('[id$="-t"]') || {}).textContent || '',
    inputPresent: Boolean(input),
    inputValue: input ? input.value : null,
    inputFocused: document.activeElement === input,
    focusedTag: document.activeElement ? document.activeElement.tagName : 'NONE',
    focusedText: document.activeElement ? (document.activeElement.textContent || document.activeElement.getAttribute('aria-label') || '') : '',
    errText: err ? err.textContent : '',
    btnLabels: [...card.querySelectorAll('button')].map((b) => b.textContent),
    innerHTMLHasTag: /<[a-z]/i.test(card.innerHTML) ? card.innerHTML.slice(0, 60) : '',
    tabLabels,
    modelNames,
  };
})()`, sessionId);

// ================================================================ A 組：正常重新命名
await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
await sleep(600);
const t0 = await tabRect(0);
check('A1 取到工作表分頁座標（真滑鼠有目標）', Boolean(t0), JSON.stringify(t0));
const beforeName = t0?.text || '';

await realDoubleClick(t0.x, t0.y);
let d1 = await dialogState();
check('A2 真滑鼠雙擊分頁 → 出現自訂對話框（role=dialog + aria-modal）',
  d1.present === true && d1.role === 'dialog' && d1.ariaModal === 'true',
  `present=${d1.present} role=${d1.role} ariaModal=${d1.ariaModal}`);
check('A3 對話框有 aria-labelledby 且指向存在的標題節點（無障礙不是裝飾）',
  d1.labelExists === true, `labelledBy=${d1.labelledBy} labelExists=${d1.labelExists}`);
check('A4 輸入框預設填回原名並已聚焦（用戶不必重打整串）',
  d1.inputPresent === true && d1.inputValue === beforeName && d1.inputFocused === true,
  `value=${JSON.stringify(d1.inputValue)} 原名=${JSON.stringify(beforeName)} focused=${d1.inputFocused}`);
check('A5 開啟對話框未呼叫任何原生框', (await nativeCount()) === 0, `native=${await nativeList()}`);

// 真敲鍵改名 + 真 Enter。先以真 Backspace 清空：元件開框時會 select()，但 CDP 的
// keyChar 在此環境不會取代選取內容（實測為附加），所以由探針自己清空，
// 讓「輸入後等於什麼」由斷言說清楚，不依賴 select() 的副作用。
{
  await realClear(await inputLen() + 4);
}
await realType('Revenue2');
await realKey('Enter', 'Enter', 13);
await sleep(700);
const d2 = await dialogState();
check('A6 真敲鍵＋真 Enter 後：模型名稱與分頁標籤同步改變',
  d2.present === false && d2.modelNames?.[0] === 'Revenue2' && d2.tabLabels?.[0] === 'Revenue2',
  `框還在=${d2.present} model=${JSON.stringify(d2.modelNames)} tabs=${JSON.stringify(d2.tabLabels)}`);
check('A7 確認按鈕文案為動詞（不是通用 OK）',
  Array.isArray(d1.btnLabels) && d1.btnLabels.some((t) => /重新命名|確定/.test(t)) && !/^OK$/i.test(d1.btnLabels.at(-1) || ''),
  JSON.stringify(d1.btnLabels));

// ================================================================ B 組：取消路徑
const t1 = await tabRect(0);
await realDoubleClick(t1.x, t1.y);
const d3 = await dialogState();
check('B1 再次雙擊可再開（第一次關閉後遮罩清乾淨）',
  d3.present === true && d3.overlayCount === 1, `present=${d3.present} overlayCount=${d3.overlayCount}`);
await realKey('Escape', 'Escape', 27);
await sleep(400);
const d4 = await dialogState();
check('B2 Esc 取消：框消失且不進模型（名稱維持 A6 的結果）',
  d4.present === false && d4.modelNames?.[0] === 'Revenue2',
  `present=${d4.present} model=${JSON.stringify(d4.modelNames)}`);
// 觸發者是分頁（dblclick 前對它按了真滑鼠），因此取消後焦點應歸還該分頁，
// 而不是把焦點瀦在 body 或已移除的節點上（後者會讓用戶後續敲鍵全部落空）。
// B2b：焦點跑到框外再按 Esc。原生對話框不分焦點位置，自訂模態也必須如此。
// 只驗「焦點在框內時 Esc 有效」會漏掉一整類缺陷：Esc 監聽掛在對話框節點上時，
// 焦點一離開框（用戶點了頁面其他處、或聚焦失敗落在 body）就永遠收不到事件，
// 對話框變成關不掉。本輪曾出現這個缺陷，當時 B2 照綠——所以這條必須獨立存在。
{
  const tEsc = await tabRect(0);
  await realDoubleClick(tEsc.x, tEsc.y);
  const opened = await dialogState();
  check('B2b 前提：對話框已開啟（本組斷言前提成立）', opened.present === true, `present=${opened.present}`);
  // 把焦點打出框外。注意：元件開框時會把背景設成 inert（正確行為），此時
  // el.focus() 會被瀏覽器擋下 —— 拿「聚焦背景元素」當前提會把正確行為誤判成
  // 前提不成立（本輪實測如此）。改用 blur 讓 activeElement 落回 body：那正是本輪
  // 真正出現過的失效模式（聚焦失敗 → 敲鍵落空、Esc 看似失靈）。
  const moved = await cdp.eval(`(() => {
    const cur = document.activeElement;
    if (cur && typeof cur.blur === 'function') cur.blur();
    const inCard = Boolean(document.querySelector('.qs-dialog-card')
      && document.querySelector('.qs-dialog-card').contains(document.activeElement));
    return inCard ? 'STILL_IN_CARD' : 'OUTSIDE';
  })()`, sessionId);
  check('B2b 前提：焦點確實已在對話框之外', moved === 'OUTSIDE', `moved=${moved}`);
  await realKey('Escape', 'Escape', 27);
  await sleep(400);
  const afterEsc = await dialogState();
  check('B2b 焦點在框外時按 Esc 仍能關閉對話框（Esc 不可只掛在框節點上）',
    afterEsc.present === false && afterEsc.overlayCount === 0,
    `present=${afterEsc.present} overlayCount=${afterEsc.overlayCount}`);
  check('B2b 框外 Esc 不產生副作用（名稱未被改動）',
    afterEsc.modelNames?.[0] === 'Revenue2', `model=${JSON.stringify(afterEsc.modelNames)}`);
}

check('B3 取消後焦點歸還給觸發它的分頁（不留節點在焦點上，也不困住鍵盤）',
  await cdp.eval(`(() => {
    const a = document.activeElement;
    return a ? a.className + '|' + a.textContent : 'NONE';
  })()`, sessionId).then((v) => /qs-sheet-tab/.test(String(v))),
  `activeElement=${await cdp.eval('document.activeElement ? document.activeElement.className + "|" + document.activeElement.textContent : "NONE"', sessionId)}`);

// ================================================================ C 組：無效名稱（本次替換的實質價值）
// 需要第二張工作表才能構造「重名」這個失敗條件；用真實指令新增，不直接改模型
// （直接 push 會繞過 UI 重繪，讓後面讀 tabLabels 的斷言變成測假狀態）。
await cdp.eval(`window.QSheetShell.onCommand('sheet.addSheet', null, 'live')`, sessionId);
await sleep(600);
const t2 = await tabRect(0);
await realDoubleClick(t2.x, t2.y);
await focusDialogInput();
// 全選後打成空字串：走真敲鍵（BackSpace）而非直接賦值
{
  await realClear(await inputLen());
}
let d5 = await dialogState();
check('C1 清空後輸入框確實為空（敲鍵路徑有效，斷言前提成立）',
  d5.inputValue === '', `value=${JSON.stringify(d5.inputValue)}`);
await realKey('Enter', 'Enter', 13);
await sleep(500);
let d6 = await dialogState();
check('C2 空白名稱：框保持開啟並顯示原因（原生 prompt 做不到——它只能關掉再默默失敗）',
  d6.present === true && /不能是空白|空白/.test(d6.errText),
  `present=${d6.present} err="${d6.errText}"`);
check('C3 空白名稱未污染模型',
  d6.modelNames?.[0] === 'Revenue2', `model=${JSON.stringify(d6.modelNames)}`);
// 改打一個與第二張工作表同名的名字 → 必須擋且說明原因
const secondName = (await cdp.eval('window.QSheetShell.core.sheets[1] ? window.QSheetShell.core.sheets[1].name : ""', sessionId)) || '';
check('C4 前提：測試檔有第二張工作表可製造重名', Boolean(secondName), `sheets[1]=${JSON.stringify(secondName)}`);
await focusDialogInput();
{
  await realClear(await inputLen());
}
await realType(secondName);
await realKey('Enter', 'Enter', 13);
await sleep(500);
let d7 = await dialogState();
check('C5 與別張同名（大小寫不同亦算）：框保持開啟並點名既有名稱',
  d7.present === true && /同名/.test(d7.errText),
  `present=${d7.present} err="${d7.errText}" 嘗試打的是=${JSON.stringify(secondName)}`);
check('C6 重名未造成兩張同名工作表',
  new Set(d7.modelNames).size === d7.modelNames.length,
  JSON.stringify(d7.modelNames));
await realKey('Escape', 'Escape', 27);
await sleep(350);

// ================================================================ D 組：跳脫與 emoji
{
  const t3 = await tabRect(0);
  await realDoubleClick(t3.x, t3.y);
  const dPre = await dialogState();
  check('D0 前提：跳脫測試的對話框確實已開啟（否則後面的敲鍵全打在 body 上，D1 會以「值不對」誤報）',
    dPre.present === true && dPre.inputPresent === true,
    `present=${dPre.present} input=${dPre.inputPresent} t3=${JSON.stringify(t3)}`);
  await focusDialogInput();
  // 清空一律走真 Backspace（realClear）：CDP 的 ctrl+a 在此環境不觸發 input 全選，
  // 依賴它會變成「部分清空」，後面的斷言就測到附加後的字串而非預期值。
  await realClear(await inputLen());
  const dCleared = await dialogState();
  check('D0b 前提：敲鍵路徑有效（清空後輸入框確實為空、焦點在框內）',
    dCleared.inputValue === '' && dCleared.inputFocused === true,
    `value=${JSON.stringify(dCleared.inputValue)} focused=${dCleared.inputFocused} focusedTag=${dCleared.focusedTag}`);
  await realType('A<img src=x onerror=prompt(1)>b');
  const dTyped = await dialogState();
  check('D0c 前提：打完的字確實進了輸入框',
    dTyped.inputValue === 'A<img src=x onerror=prompt(1)>b',
    `value=${JSON.stringify(dTyped.inputValue)} focused=${dTyped.inputFocused}`);
  await realKey('Enter', 'Enter', 13);
  await sleep(700);
  const esc = await cdp.eval(`(() => {
    const tab = document.querySelector('.qs-sheet-tab');
    return {
      text: (tab.querySelector('span') || tab).textContent,
      childTags: [...tab.querySelectorAll('*')].map((e) => e.tagName).join(','),
      model: window.QSheetShell.core.sheets[0].name,
    };
  })()`, sessionId);
  // 分頁本來就把名稱包在 <span> 裡（渲染層的既有結構），所以判準不是「零子元素」，
  // 而是「沒有被注入的 B 元素、且文字逐字保留尖括號」。判成 childTags==='' 會把
  // 既有結構誤判成缺陷（本輪實測就是這樣假紅的）。
  check('D1 名稱含 HTML 標籤：只作純文字呈現，不生成元素、不執行（M5 跳脫紅線）',
    esc.text === 'A<img src=x onerror=prompt(1)>b'
      && !/<img/i.test(esc.childTags) && esc.model === 'A<img src=x onerror=prompt(1)>b',
    `text=${JSON.stringify(esc.text)} childTags="${esc.childTags}" model=${JSON.stringify(esc.model)}`);
  // D3（本輪順帶揪出的誠實改進）：檔案格式保留字元要當場擋並說明原因。
  // 放行過去的後果不是報錯，是「匯出來的 xlsx 損壞」—— 那種問題用戶找不到源頭。
  const t3b = await tabRect(0);
  await realDoubleClick(t3b.x, t3b.y);
  await focusDialogInput();
  await realClear(await inputLen());
  await realType('月/報');
  await realKey('Enter', 'Enter', 13);
  await sleep(400);
  const d3x = await dialogState();
  check('D3 保留字元（/）被擋且說明原因，框保持開啟（不是默默失敗）',
    d3x.present === true && /保留字元/.test(d3x.errText) && d3x.modelNames?.[0] !== '月/報',
    `present=${d3x.present} err="${d3x.errText}" model=${JSON.stringify(d3x.modelNames)}`);
  await realKey('Escape', 'Escape', 27);
  await sleep(300);
  check('D2 對話框與分頁文案無 emoji',
    !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(`${esc.text}${(d1.btnLabels || []).join('')}`),
    `${esc.text} / ${JSON.stringify(d1.btnLabels)}`);
}

// ================================================================ E 組：唯讀降級態
// 用 pivot_mixed.xlsx：它是有資料但含無法承載物件 → 降唯讀（對齊
// tests/s9_sheet_lossy_browser_probe.mjs 已證實態）。chart_only.xlsx 走的是
// 「0 格＋硬缺口 → 直接拒開」那條路，不會產生可雙擊的分頁，拿去當本組前提
// 會得到 readOnly=false 的假紅（本輪實測如此）。
await fixtureOpen('pivot_mixed.xlsx');
const roState = await cdp.eval(`(() => ({
  readOnly: window.QSheetShell.getState().readOnly,
  names: window.QSheetShell.core.sheets.map((s) => s.name),
}))()`, sessionId);
check('E0 前提：唯讀 fixture 已進入降級唯讀態',
  roState?.readOnly === true, `readOnly=${roState?.readOnly}`);
const t4 = await tabRect(0);
await realDoubleClick(t4.x, t4.y);
await sleep(500);
const d8 = await dialogState();
check('E1 唯讀態雙擊分頁：不給輸入框，改為說明原因的提示框',
  d8.present === true && d8.inputPresent === false && /唯讀/.test(d8.title + d8.errText + (d8.innerHTMLHasTag || '')),
  `present=${d8.present} input=${d8.inputPresent} title="${d8.title}"`);
check('E2 唯讀態名稱未被改動（提示框不產生副作用）',
  JSON.stringify(d8.modelNames) === JSON.stringify(roState.names),
  `model=${JSON.stringify(d8.modelNames)} 進入時=${JSON.stringify(roState.names)}`);
check('E2b 提示框預設焦點在確定鈕（提示框沒有危險動作，焦點該在唯一的出口）',
  d8.focusedTag === 'BUTTON' && /確定/.test(d8.focusedText || ''),
  `tag=${d8.focusedTag} text=${JSON.stringify(d8.focusedText)}`);
// Enter 啟動已聚焦的按鈕要靠 keypress 的預設行為 —— 必須帶 text，否則測的是派送失真。
await realKey('Enter', 'Enter', 13, '\r');
await sleep(400);
check('E3 提示框可用 Enter 關閉且不留遮罩',
  (await dialogState()).present === false && (await dialogState()).overlayCount === 0,
  JSON.stringify(await dialogState()));

// ================================================================ F 組：輸入法與刪除確認
// F1：IME 組字期間按 Enter 不得送出。Safari/WebKit 會在「用 Enter 確認候選字」那次
// keydown 之前先派發 compositionend，使 e.isComposing 已是 false —— 少了自有組字旗標
// 與 keyCode 229 判準，這次 Enter 會被當成「確定」：殘碼直接進模型、框還關掉。
// 這正是繁中使用者天天踩、卻永遠不會在一般測試裡出現的一類缺陷。
{
  await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
  await sleep(600);
  const tF = await tabRect(0);
  await realDoubleClick(tF.x, tF.y);
  await sleep(400);
  await focusDialogInput();
  const pre = await dialogState();
  check('F1a 前提：重新命名框已開啟', pre.present === true && pre.inputPresent === true, `present=${pre.present}`);
  // 以真 CDP 事件重現 WebKit 的派送順序：compositionstart → 組字中的 keydown →
  // compositionend → 同一輪的 Enter keydown（此時 isComposing 已是 false）。
  const ime = await cdp.eval(`(async () => {
    const input = document.querySelector('.qs-dialog-card input');
    if (!input) return { err: 'NO_INPUT' };
    const before = input.value;
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, isComposing: true }));
    input.value = before + '注音';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    // WebKit 的關鍵：確認候選字那次 Enter，isComposing 已經翻回 false，只有 keyCode 229 認得出來。
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));
    const card = document.querySelector('.qs-dialog-card');
    return { before, after: input ? input.value : null, stillOpen: Boolean(card) };
  })()`, sessionId);
  check('F1b 組字確認的 Enter 不得把殘碼送出（框必須保持開啟）',
    ime.stillOpen === true && ime.after === `${ime.before}注音`,
    JSON.stringify(ime));
  // 真正要送出的那次 Enter（keyCode 13、非組字）仍然必須有效送出，否則我是把功能修壞
  // 而不是修好 —— 這條是 F1 的反向控制。
  await realKey('Enter', 'Enter', 13);
  await sleep(600);
  const f1done = await dialogState();
  check('F1c 非組字的 Enter 仍正常送出（反向控制：不得把 Enter 一併打死）',
    f1done.present === false && String(f1done.modelNames?.[0] || '').includes('注音'),
    `present=${f1done.present} model=${JSON.stringify(f1done.modelNames)}`);
  await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
  await sleep(500);
}

// F2：刪除工作表必須是先確認再執行（不可逆操作），且 danger 框的預設焦點在「取消」。
// 原實作是點 × 直接 core.deleteSheet(idx)：誤觸一下就少一張表，而唯讀態下更是按了
// 一聲不響（core 回 false 被吞掉）。
{
  await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
  await sleep(600);
  await cdp.eval(`window.QSheetShell.onCommand('sheet.addSheet', null, 'live')`, sessionId);
  await sleep(500);
  const nBefore = await cdp.eval('window.QSheetShell.core.sheets.length', sessionId);
  const delPos = await cdp.eval(`(() => {
    const del = document.querySelector('.qs-sheet-tab .qs-sheet-del');
    if (!del) return null;
    const r = del.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`, sessionId);
  check('F2a 前提：多分頁時刪除鈕存在且可見', Boolean(delPos) && nBefore >= 2, `sheets=${nBefore} pos=${JSON.stringify(delPos)}`);
  if (delPos) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: delPos.x, y: delPos.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: delPos.x, y: delPos.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
    await sleep(500);
    const cf = await dialogState();
    check('F2b 點 × 先開確認框，而不是直接刪（不可逆操作不得單擊生效）',
      cf.present === true && cf.modelNames?.length === nBefore,
      `present=${cf.present} model=${JSON.stringify(cf.modelNames)} 進入時=${nBefore}`);
    check('F2c 確認框預設焦點在安全動作（取消），不是刪除鈕',
      /取消/.test(cf.focusedText || ''), `focused=${JSON.stringify(cf.focusedText)}`);
    await realKey('Escape', 'Escape', 27);
    await sleep(400);
    const afterEsc = await dialogState();
    check('F2d Esc 取消後工作表數量不變（確認框的取消路徑真的不執行）',
      afterEsc.modelNames?.length === nBefore, `model=${JSON.stringify(afterEsc.modelNames)}`);
    // 確認路徑也要真的會刪（只驗取消＝把功能打死也算綠，那是假綠）。
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: delPos.x, y: delPos.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: delPos.x, y: delPos.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
    await sleep(450);
    const okPos = await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('.qs-dialog-card button')]
        .find((b) => /刪除/.test(b.textContent));
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`, sessionId);
    check('F2e 前提：確認框裡有「刪除工作表」鈕', Boolean(okPos), JSON.stringify(okPos));
    if (okPos) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: okPos.x, y: okPos.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: okPos.x, y: okPos.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
      await sleep(600);
      const afterOk = await dialogState();
      check('F2f 確認後確實刪除（反向控制：確認路徑必須真的執行）',
        afterOk.modelNames?.length === nBefore - 1, `model=${JSON.stringify(afterOk.modelNames)} 應為 ${nBefore - 1} 張`);
    }
  }
}

// F3：背景隔離。模態框開著時，背景內容必須是 inert —— 否則報讀器的瀏覽模式與
// Tab 都能穿透到底層試算表（用戶「關不掉的焦點」就是這樣跑掉的）。
{
  const tBg = await tabRect(0);
  await realDoubleClick(tBg.x, tBg.y);
  await sleep(400);
  const bg = await cdp.eval(`(() => {
    const open = Boolean(document.querySelector('.qs-dialog-card'));
    const others = [...document.body.children].filter((n) =>
      !(n.classList && n.classList.contains('qs-dialog-overlay')));
    const inerted = others.filter((n) => n.hasAttribute('inert')).length;
    return { open, total: others.length, inerted };
  })()`, sessionId);
  check('F3 開框期間背景節點設為 inert（模態不可被穿透）',
    bg.open === true && bg.inerted > 0 && bg.inerted === bg.total,
    JSON.stringify(bg));
  await realKey('Escape', 'Escape', 27);
  await sleep(400);
  const restored = await cdp.eval(`(() => {
    const others = [...document.body.children].filter((n) =>
      !(n.classList && n.classList.contains('qs-dialog-overlay')));
    return others.filter((n) => n.hasAttribute('inert')).length;
  })()`, sessionId);
  check('F3b 關框後背景 inert 全部移除（不然頁面永久鎖死）', restored === 0, `殘留=${restored}`);
}

// ================================================================ G 組：純鍵盤到得了分頁
// 本輪補的缺口：鑑別力測試注入 `tab.tabIndex = -1;` 時探針全綠 ——「鍵盤完全到不了
// 分頁」這件事當時沒有任何一盞燈會紅。X11 是靜態鎖（讀碼形），G 組是真行為：
// 真按 Tab 一路走出來，看焦點到底能不能落在分頁上。headless 下 Tab 的焦點鏈與
// 真實環境一致（這是瀏覽器自己的巡邏，不是我們模擬的），所以抓得到真缺陷。
{
  await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
  await sleep(500);
  await cdp.eval(`window.QSheetShell.onCommand('sheet.addSheet', null, 'live')`, sessionId);
  await sleep(400);
  await cdp.eval(`window.QSheetShell.onCommand('sheet.addSheet', null, 'live')`, sessionId);
  await sleep(400);
  const gSheets = await cdp.eval('window.QSheetShell.core.sheets.length', sessionId);
  check('G0 前提：三張工作表（roving 不變量要有非選中分頁可比較）', gSheets >= 3, `sheets=${gSheets}`);

  // G1 roving 不變量：恰好一顆 tabIndex=0，而且就是選中那顆；其餘 -1。
  const rov = await cdp.eval(`(() => {
    const tabs = [...document.querySelectorAll('.qs-sheet-tab')];
    return JSON.stringify({
      n: tabs.length,
      zeros: tabs.map((t, i) => [i, Number(t.tabIndex), t.classList.contains('active')])
        .filter(([, ti]) => ti === 0),
      nonZero: tabs.every((t) => t.tabIndex === 0 || t.tabIndex === -1),
    });
  })()`, sessionId);
  const ri = JSON.parse(rov || '{}');
  check('G1 分頁 tabindex 不變量：只有一顆可 Tab 停靠且它是選中那顆（其餘 -1）',
    ri.n >= 3 && ri.zeros?.length === 1 && ri.zeros[0][2] === true && ri.nonZero === true, rov);

  // G2 真按 Tab 從文件開頭走出來，焦點必須落在某顆分頁上（不是只讀屬性，是真巡邏）。
  // 注入 tabIndex=-1 時 Chrome 根本不會把焦點停在分頁 → 這條紅（X11 之外的獨立證據）。
  // 注意分頁列裡除了分頁本體還有 × 刪除鈕（真 <button>，也可 Tab 停靠），而它在分頁
  // 「裡面」—— 用 closest() 判會把「焦點在 ×」誤讀成「焦點在分頁」。F2 的重新命名
  // 處理器要求 e.target === tab（這是 X9 抓出來的必要防護），所以在 × 上按 F2 不該
  // 開框、也開不了框。故這裡分開量兩件事：焦點進得了分頁列（G2）、焦點能精確落在
  // 分頁本體（G2b，才是純鍵盤改名的前提）。
  await cdp.eval(`(() => { const a = document.activeElement; if (a && a.blur) a.blur(); })()`, sessionId);
  let inStrip = false, onTab = false, presses = 0, where = '';
  for (; presses < 150 && !(inStrip && onTab); presses++) {
    await cdp.send('Input.dispatchKeyEvent',
      { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 0 }, sessionId);
    await cdp.send('Input.dispatchKeyEvent',
      { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 0 }, sessionId);
    await sleep(35);
    const st = await cdp.eval(`(() => {
      const a = document.activeElement;
      if (!a) return 'NONE';
      if (a.matches('.qs-sheet-tab')) return 'TAB';
      if (a.closest('.qs-sheet-tab')) return 'IN_STRIP:' + a.className;
      return 'OUT:' + (a.className || a.tagName);
    })()`, sessionId);
    where = `${where}${String(presses)}:${st} `;
    if (st.startsWith('IN_STRIP') || st === 'TAB') inStrip = true;
    if (st === 'TAB') onTab = true;
  }
  check('G2 真按 Tab 能把焦點帶進分頁列（鍵盤使用者到得了分頁這條區）', inStrip === true,
    `按了 ${presses} 次 Tab 仍未進分頁列；足跡=${where.slice(-160)}`);
  check('G2b 焦點能精確落在分頁本體（不是只能落在列內的 × 鈕上）', onTab === true,
    `按了 ${presses} 次 Tab 沒停在分頁節點上；足跡=${where.slice(-160)}`);

  // G3 純鍵盤重新命名端到端：焦點在分頁 → F2 開框 → 真敲鍵 → 真 Enter → 模型與標籤同步。
  // 這是整條鍵盤路徑的存在證明：只要 G2b 過不了，G3 的前提也就不成立（會一併紅）。
  if (onTab) {
    const gName = '鍵盤改名';
    await realKey('F2', 'F2', 113);
    await sleep(500);
    const gd = await dialogState();
    check('G3a 焦點在分頁時按 F2 開出自訂重新命名框（鍵盤有這條路，不必用滑鼠雙擊）',
      gd.present === true && gd.inputPresent === true,
      `present=${gd.present} input=${gd.inputPresent}`);
    if (gd.present && gd.inputPresent) {
      await focusDialogInput();
      await realClear(await inputLen());
      await realType(gName);
      await realKey('Enter', 'Enter', 13);
      await sleep(600);
      const gd2 = await dialogState();
      check('G3b 鍵盤路徑改名生效：模型與分頁標籤同步（純鍵盤一條完整路）',
        gd2.present === false && (gd2.modelNames || []).includes(gName)
          && (gd2.tabLabels || []).includes(gName),
        `present=${gd2.present} model=${JSON.stringify(gd2.modelNames)} tabs=${JSON.stringify(gd2.tabLabels)}`);
    }
  } else {
    check('G3a 焦點在分頁時按 F2 開出自訂重新命名框（鍵盤有這條路，不必用滑鼠雙擊）',
      false, '前提斷了：G2b 沒能把焦點帶進分頁本體，純鍵盤改名路徑不存在');
    check('G3b 鍵盤路徑改名生效：模型與分頁標籤同步（純鍵盤一條完整路）',
      false, '前提斷了：G2b 沒能把焦點帶進分頁本體，純鍵盤改名路徑不存在');
  }
  await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
  await sleep(400);
}

// ================================================================ Z 組：總閘門
check('Z1 全程零原生 alert/confirm/prompt 呼叫',
  (await nativeCount()) === 0, `native=${await nativeList()}`);
// Z2 要驗的是「元件沒有把 window.prompt 還原成原生實來瞞過記錄器」：
// 判據 = window.prompt 仍是我們的記錄器（呼叫它會累加計數），而非原生實作。
// （比對字串會被函式內容誤導，直接實測行為：呼叫一次，計數必須 +1。）
{
  const nBefore = await nativeCount();
  await cdp.eval('window.prompt("_probe_z2_");', sessionId);
  const nAfter = await nativeCount();
  check('Z2 原生框仍是受監視的記錄器（元件無法繞道還原原生實作瞞過計數）',
    nAfter === nBefore + 1, `呼叫前=${nBefore} 呼叫後=${nAfter}`);
  // 這一次是探針自己製造的，必須從後續總閘計數裡扣掉，否則 Z1 會自我矛盾。
  await cdp.eval('window.__nativeCalls = [];', sessionId);
}
{
  const pageErrors = await cdp.eval('JSON.stringify(window.__probeErrors || [])', sessionId);
  check('Z3 頁面無未捕獲例外', pageErrors === '[]', pageErrors);
}

const fails = results.filter((r) => !r.ok);
console.log(`\nS9-F 對話框探針（${BUGGY ? 'BUGGY 對照臂' : 'FIXED 臂'}，root=${ROOT}）`);
for (const r of results) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.detail}`}`);
console.log(`\n總燈 ${results.length}｜紅 ${fails.length}`);
if (fails.length) { console.log('S9_F_DIALOG RED'); finish(1); }
console.log('S9_F_DIALOG GREEN');
finish(0);
