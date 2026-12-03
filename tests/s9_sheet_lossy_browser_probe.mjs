/**
 * S9-01 降級橫幅／唯讀降級的瀏覽器探針（真滑鼠＋真鍵盤）。
 *
 * 為什麼必須有瀏覽器臂：本卡改了 sheet.html（新增 role=alert 橫幅）與 css/sheet.css
 * （新增 .qs-lossy-banner），且 renderLossyBanner / 編輯反饋只在瀏覽器執行。
 * 倉庫鐵律：Node selfcheck 走 window===undefined 分支，對瀏覽器路徑零鑑別力。
 *
 * 三盞燈（全部走用戶真實路徑，不程式化注入值）：
 *  T1 開「僅圖表」檔 → 必須看到拒開提示，且不得出現「已開啟」假成功
 *  T2 開「含樞紐分析表」檔 → 橫幅 visible 且 role=alert、狀態列示「唯讀」、
 *     真鍵盤敲字必須不落進儲存格（且給出反饋，不是靜默無反應）
 *  T3 開正常檔 → 橫幅 hidden、真打字照常寫入（證明紅線沒誤殺正常編輯）
 *
 * 用法：node tests/s9_sheet_lossy_browser_probe.mjs
 *   env：S9S_URL（預設 http://127.0.0.1:<port>/sheet.html）、S9S_CDP_PORT（預設 9255）
 *        S9S_FIXTURES（fixture 目錄，預設 /tmp/s9_fixtures）
 *   未給 S9S_URL 時自起靜態伺服於本工作樹（port 預設 8855）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = process.env.S9S_FIXTURES || '/tmp/s9_fixtures';
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const CDP_PORT = process.env.S9S_CDP_PORT || '9255';
const HTTP_PORT = process.env.S9S_HTTP_PORT || '8855';
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
for (const f of ['chart_only.xlsx', 'plain.xlsx']) {
  if (!fs.existsSync(path.join(FIXTURES, f))) {
    console.error(`找不到 fixture：${path.join(FIXTURES, f)}（先跑 scratch/s9_make_fixtures.py）`);
    process.exit(2);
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
const check = (name, ok, detail) => { results.push({ name, ok, detail }); };

const procs = [];
const cleanup = () => { for (const p of procs) { try { p.kill('SIGKILL'); } catch {} } };
process.on('exit', cleanup);

// ---- 靜態伺服（未給 URL 時自起，絕不借他人的 port）----
// 綁定自證三道閘（t_b3f6abac）：舊版 spawn 後只看「睡 1.2 秒」就去測，埠被佔時 python 已死、
// 測的是佔用者（殭屍站）＝假紅／假綠。見 tests/lib/self_serve_gate.mjs。
let BASE_URL = process.env.S9S_URL;
if (!BASE_URL) {
  const httpGate = await ensureOwnStaticServer({
    root: ROOT, port: Number(HTTP_PORT), envName: 'S9S_HTTP_PORT', page: 'sheet.html', label: 's9_sheet_lossy_browser_probe',
  });
  procs.push(httpGate.child);
  BASE_URL = `${httpGate.base}/sheet.html`;
}

// ---- headless Chrome（自起專用埠＋獨立 profile，不碰用戶 9222）----
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 's9s_prof_'));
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
if (!ws) { console.error('起不了 headless Chrome'); process.exit(2); }
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const cdp = new CDP(ws);
const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId: (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId, flatten: true }));
await cdp.send('Page.enable', {}, sessionId);
await cdp.send('Runtime.enable', {}, sessionId);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId);
await cdp.send('Page.navigate', { url: BASE_URL }, sessionId);
await sleep(3500);

const booted = await cdp.eval('typeof window.QSheetShell !== "undefined"', sessionId);
if (!booted) {
  console.error('sheet.html 未啟動（QSheetShell 未掛載）——控制樹未載入，後續斷言無效');
  process.exit(2);
}

/** 用公開的 openFile（即用戶選檔路徑的最後一棒）餵檔。 */
async function openFixture(file) {
  const b64 = fs.readFileSync(path.join(FIXTURES, file)).toString('base64');
  return cdp.eval(`(async () => {
    const bin = atob(${JSON.stringify(b64)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const before = document.getElementById('qs-toast').textContent;
    document.getElementById('qs-toast').classList.remove('show');
    await window.QSheetShell.openFile(bytes, ${JSON.stringify(file)});
    await new Promise((r) => setTimeout(r, 600));
    const banner = document.getElementById('qs-lossy-banner');
    return {
      toast: document.getElementById('qs-toast').textContent,
      fileName: window.QSheetShell.getState().fileName,
      readOnly: window.QSheetShell.getState().readOnly,
      cellCount: window.QSheetShell.core.sheets.reduce((n, s) => n + s.cells.size, 0),
      bannerHidden: banner ? banner.hidden : null,
      bannerText: banner ? banner.textContent : null,
      bannerRole: banner ? banner.getAttribute('role') : null,
      statusText: document.getElementById('qs-save-state').textContent,
    };
  })()`, sessionId);
}

// 真鍵盤：真 click 取得焦點 → 真 key 事件（程式化 focus/注入值對輸入缺陷零鑑別力）
async function realType(text) {
  const box = await cdp.eval('(() => { const td = document.querySelector(\'td.qs-cell[data-r="3"][data-c="2"]\'); if (!td) return null; const r = td.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()', sessionId);
  if (!box) return { ok: false, why: '找不到儲存格 3,2' };
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1, buttons: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1, buttons: 0 }, sessionId);
  await sleep(120);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F2', code: 'F2', windowsVirtualKeyCode: 113 }, sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F2', code: 'F2', windowsVirtualKeyCode: 113 }, sessionId);
  await sleep(120);
  for (const ch of text) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }, sessionId);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyChar', key: ch, text: ch, unmodifiedText: ch }, sessionId);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: `Key${ch.toUpperCase()}` }, sessionId);
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, sessionId);
  await sleep(350);
  return cdp.eval(`(() => ({
    cellValue: window.QSheetShell.core.getCellRaw(window.QSheetShell.core.activeSheetIndex, 3, 2),
    toast: document.getElementById('qs-toast').textContent,
  }))()`, sessionId);
}

// ---------------------------------------------------------------- T1 拒開
const t1 = await openFixture('chart_only.xlsx');
check('T1 僅圖表檔必須被拒開（不得出現「已開啟」假成功）',
  Boolean(t1) && !/已開啟/.test(t1.toast || '') && t1.cellCount === 0,
  `toast="${t1.toast}" cellCount=${t1.cellCount}`);
check('T1 拒開提示必須點名問題與下一步（用戶看得懂）',
  /無法開啟/.test(t1.toast || '') && /資料遺失/.test(t1.toast || ''),
  `toast="${t1.toast}"`);

// ---------------------------------------------------------------- T2 降級＋唯讀
// 「有資料、但含無法承載物件」＝可開但必須降唯讀（對照 T1 的整檔拒開）
// fixture 一律由 scratch/s9_make_fixtures.py 產生；探針不自製 fixture，
// 否則「探針自己造的檔」與「匯入器認得的檔」會各自演化，鎖不住真實格式。
const pivotFixture = path.join(FIXTURES, 'pivot_mixed.xlsx');
if (!fs.existsSync(pivotFixture)) {
  console.error(`缺少 fixture：${pivotFixture}（請先跑 python3 scratch/s9_make_fixtures.py）`);
  process.exit(2);
}
const t2 = await openFixture('pivot_mixed.xlsx');
check('T2 降級檔必須顯示橫幅（hidden=false）',
  Boolean(t2) && t2.bannerHidden === false,
  `bannerHidden=${t2?.bannerHidden}`);
check('T2 橫幅必須是 role=alert（報讀器立即播報）',
  t2?.bannerRole === 'alert', `role=${t2?.bannerRole}`);
check('T2 橫幅文字必須點名未支援項目＋說明存檔行為',
  /樞紐分析表/.test(t2?.bannerText || '') && /quirified/.test(t2?.bannerText || ''),
  `text="${(t2?.bannerText || '').slice(0, 70)}"`);
check('T2 core 必須降為唯讀且狀態列如實標示',
  t2?.readOnly === true && /唯讀/.test(t2?.statusText || ''),
  `readOnly=${t2?.readOnly} status="${t2?.statusText}"`);
const typed = await realType('HACK');
check('T2 真鍵盤敲字不得寫進降級檔（且必須給反饋，不是靜默無反應）',
  typed?.cellValue !== 'HACK' && /唯讀|降級/.test(typed?.toast || ''),
  `cellValue=${JSON.stringify(typed?.cellValue)} toast="${typed?.toast}"`);

// ---------------------------------------------------------------- T3 反向鎖
const t3 = await openFixture('plain.xlsx');
check('T3 正常檔不得出現橫幅（紅線未誤殺）',
  Boolean(t3) && t3.bannerHidden === true && t3.readOnly === false,
  `bannerHidden=${t3?.bannerHidden} readOnly=${t3?.readOnly}`);
check('T3 正常檔必須保留全部 6 格', t3?.cellCount === 6, `cellCount=${t3?.cellCount}`);
const typedOk = await realType('OK1');
check('T3 正常檔真打字必須照常寫入（紅線沒把編輯功能一起殺死）',
  typedOk?.cellValue === 'OK1',
  `cellValue=${JSON.stringify(typedOk?.cellValue)} toast="${typedOk?.toast}"`);

// ---------------------------------------------------------------- T4 另存預設 -quirified
// 三件套的第三件：降級態按「儲存」必須走另存對話框，預設檔名加 -quirified，
// 並出現 role=alert 警示（明確說明另存檔會遺失項目、原檔未被改）。
// T3 載入的是正常檔（已解除唯讀），這裡必須重開降級檔，否則斷言測的是錯的文件態。
await openFixture('pivot_mixed.xlsx');
await sleep(300);
const t4 = await cdp.eval(`(async () => {
  window.QSheetShell.onCommand('file.saveXlsx', null, 'live');
  await new Promise((r) => setTimeout(r, 300));
  const dlg = document.getElementById('qs-saveas-dialog');
  const name = dlg ? dlg.querySelector('#qs-saveas-name') : null;
  const note = dlg ? dlg.querySelector('#qs-saveas-lossy') : null;
  const out = {
    dialogOpen: Boolean(dlg),
    defaultName: name ? name.value : null,
    noteRole: note ? note.getAttribute('role') : null,
    noteText: note ? note.textContent : null,
  };
  if (dlg) dlg.remove();
  return out;
})()`, sessionId);
check('T4 降級態按儲存必須開另存對話框（不得默默以原檔名匯出）',
  t4?.dialogOpen === true && /-quirified$/.test(t4?.defaultName || ''),
  `dialogOpen=${t4?.dialogOpen} defaultName="${t4?.defaultName}"`);
check('T4 另存對話框必須含 role=alert 遺失警示（原檔未被改，另存檔會遺失項目）',
  t4?.noteRole === 'alert' && /原始檔案未被修改/.test(t4?.noteText || ''),
  `note="${(t4?.noteText || '').slice(0, 60)}"`);

// T5：正常檔按儲存不得被降級路徑污染（預設名不準多 -quirified）
await cdp.eval(`window.QSheetShell.onCommand('file.new', null, 'live')`, sessionId);
await sleep(300);
const t5 = await cdp.eval(`(async () => {
  window.QSheetShell.onCommand('file.saveXlsx', null, 'live');
  await new Promise((r) => setTimeout(r, 300));
  const dlg = document.getElementById('qs-saveas-dialog');
  const name = dlg ? dlg.querySelector('#qs-saveas-name') : null;
  const out = { dialogOpen: Boolean(dlg), defaultName: name ? name.value : null };
  if (dlg) dlg.remove();
  return out;
})()`, sessionId);
check('T5 正常檔走一般儲存路徑（不該開另存框、名字不準多 -quirified）',
  t5?.dialogOpen === false && !/-quirified/.test(t5?.defaultName || ''),
  `dialogOpen=${t5?.dialogOpen} defaultName="${t5?.defaultName}"`);

let red = 0;
console.log(`來源：${BASE_URL}`);
for (const r of results) {
  console.log(`${r.ok ? ' 綠' : ' 紅'} ${r.name} — ${r.detail}`);
  if (!r.ok) red += 1;
}
console.log(`\nS9_01_BROWSER ${red === 0 ? 'GREEN' : 'RED'} 紅=${red}/${results.length}`);
process.exit(red === 0 ? 0 : 1);
