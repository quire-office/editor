/**
 * qslides_zorder_probe.mjs — Quire Slides S9 z 序 CDP 真滑鼠回歸探針
 *
 * 缺陷背景（PM 直接執行坐實）：js/qslides-core.js nudgeElementZOrder 發
 * this.notify('element:update')，但 QSlidesCore 只有 _emit（無 notify）→
 * 必拋 TypeError。陣列已 splice 完成卻發不出事件 → UI 不重繪 →
 * 右鍵選單「上移一層／下移一層」對使用者呈現零反應。
 *
 * 誠實紀律：全部走 CDP Input.dispatchMouseEvent 真滑鼠事件（mousedown→move→up、
 * 右鍵 contextmenu、真點選單項），不用 focus()、不注入值、不直接 call 內部渲染函式。
 *
 * 驗收硬門檻：
 *   Z1 真右鍵開選單鎖：真滑鼠右鍵在文字物件上必開出含「上移一層／下移一層」的右鍵選單。
 *   Z2 真滑鼠「上移一層」重繪鎖：真點該選單項後（rAF 之後）
 *      #qp-canvas 的 DOM 順序真的改變、節點是重繪後的新節點（舊節點指紋消失）、
 *      模型陣列順序同步改變、且發出 'slides:mutated' 事件。
 *   Z3 頂層誠實回絕鎖（UI 路徑）：對已在最上層的物件再點「上移一層」→
 *      必彈「已在最上層」提示、DOM 順序不變、節點未被重繪（指紋仍在）、
 *      且不得發出變動事件 slides:mutated（右鍵順帶選取所發的 selection:change 屬正常行為，不算違規）。
 *   Z4 核心層回退鎖：nudgeElementZOrder 不拋例外；已在頂／底層與查無物件一律 false
 *      且不改順序、不發事件；成功路徑 true 且陣列順序改變、事件恰一筆 'slides:mutated'。
 *   Z5 零頁內例外鎖：全程不得有任何 uncaught exception（改前此處必紅：TypeError）。
 *
 * 用法：node tests/qslides_zorder_probe.mjs
 *   env：QSLIDES_HTTP_PORT（預設 8852）、QSLIDES_CDP_PORT（預設 9252）、CHROME_BIN
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const HTTP_PORT_BASE = Number(process.env.QSLIDES_HTTP_PORT || 8852);
const CDP_PORT_BASE = Number(process.env.QSLIDES_CDP_PORT || 9252);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };

/** 端口是否已被佔用（被佔就換下一個，不搶別人的服務）。 */
function portBusy(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(true));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, '127.0.0.1');
  });
}

async function pickPort(base, label) {
  for (const p of [base, base + 10, base + 20, base + 30]) {
    if (!(await portBusy(p))) {
      if (p !== base) console.log(`  [NOTE] ${label} ${base} 已被佔用，改用 ${p}`);
      return p;
    }
    console.log(`  [NOTE] ${label} ${p} 已被佔用，跳過`);
  }
  throw new Error(`找不到可用的 ${label}（試過 ${base}~${base + 30}）`);
}

const HTTP_PORT = await pickPort(HTTP_PORT_BASE, 'HTTP_PORT');
const CDP_PORT = await pickPort(CDP_PORT_BASE, 'CDP_PORT');
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const BASE_URL = process.env.QSLIDES_URL || `http://127.0.0.1:${HTTP_PORT}/slides.html?sample=1`;

// 綁定自證（t_b3f6abac）：pickPort 只解決「開站前埠是乾淨的」（＝三道閘的第一道），**仍不看
// 自己 spawn 的子進程有沒有活著、也不看 serve 的內容是不是本樹**——埠在 pickPort 之後被搶
// （競態）或被別棵 worktree 的殭屍站冒充時，照樣測別人的內容。此處補上閘二＋閘三。
// 保留本探針既有的 pickPort 自動換埠口徑（換完再自證），與 u6 的「明確報錯」策略並存——
// 差異寫在檔頭：探針族可選換埠，但**兩族都必須自證綁定**，不得靜默測他人站。
const httpGate = await ensureOwnStaticServer({
  root: ROOT, port: Number(HTTP_PORT), envName: 'QSLIDES_HTTP_PORT', page: 'slides.html',
  label: 'qslides_zorder_probe', detached: true,
});
const httpChild = httpGate.child;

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
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 20000);
    });
  }
}

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qslides-zorder-cdp-'));
const chromeChild = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });

const cleanup = () => {
  try { process.kill(-httpChild.pid, 'SIGKILL'); } catch {}
  try { chromeChild.kill('SIGKILL'); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
};

let cdp = null;
let ws = null;
for (let i = 0; i < 40 && !cdp; i++) {
  await sleep(350);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const t = list.find((x) => x.type === 'page');
    if (!t) continue;
    ws = new WebSocket(t.webSocketDebuggerUrl);
    cdp = await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(new CDP(ws)));
      ws.addEventListener('error', () => reject(new Error('CDP WS 連線失敗')));
      setTimeout(() => reject(new Error('CDP WS 逾時')), 4000);
    });
  } catch { cdp = null; }
}
if (!cdp) {
  console.error('起不了 headless Chrome（查 CHROME_BIN 是否為 ' + CHROME + '）');
  cleanup();
  process.exit(1);
}

const pageErrors = [];
cdp.ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data);
  if (d.method === 'Runtime.exceptionThrown') {
    pageErrors.push(String(d.params?.exceptionDetails?.exception?.description || d.params?.exceptionDetails?.text || '').slice(0, 200));
  }
  if (d.method === 'Page.javascriptDialogOpening') {
    cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  }
});

const evalIn = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 20000 });
  if (r.error) throw new Error('CDP 錯誤: ' + JSON.stringify(r.error));
  if (r.result?.exceptionDetails) {
    throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 240));
  }
  return r.result?.result?.value;
};

// 真滑鼠原語：一律經 CDP Input.dispatchMouseEvent，禁走 focus()/注入值。
const mouse = async (type, x, y, button, buttons, clickCount = 1) => {
  await cdp.send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount });
};
const leftClick = async (x, y) => {
  await mouse('mousePressed', x, y, 'left', 1);
  await sleep(50);
  await mouse('mouseReleased', x, y, 'left', 0);
  await sleep(60);
};
/** 真右鍵（button: 'right'）→ 瀏覽器自行合成 contextmenu，走的是使用者那條路徑。 */
const rightClick = async (x, y) => {
  await mouse('mousePressed', x, y, 'right', 2);
  await sleep(50);
  await mouse('mouseReleased', x, y, 'right', 0);
  await sleep(120);
};

try {
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  await cdp.send('Page.navigate', { url: BASE_URL });
  for (let i = 0; i < 80; i++) {
    const ready = await evalIn('document.readyState === "complete" && !!window.QSlidesShell && document.querySelectorAll("#qp-canvas .qp-el").length >= 3').catch(() => false);
    if (ready) break;
    await sleep(200);
  }
  await sleep(400);

  // 裝頁內事件記錄器（用 core 既有 subscribe 機制，不改產線碼）
  const boot = await evalIn(`(() => {
    const c = window.QSlidesShell.core;
    window.__zEv = [];
    c.subscribe((t, p) => window.__zEv.push(t));
    const nodes = [...document.querySelectorAll('#qp-canvas .qp-el')];
    return {
      count: nodes.length,
      ids: nodes.map((n) => n.dataset.elId),
      texts: nodes.map((n) => (n.textContent || '').slice(0, 12)),
    };
  })()`);
  if (!boot || boot.count < 3) {
    fail('Z0 畫布載入', `畫布物件數 ${boot?.count ?? 0}（預期 >= 3），無法進行 z 序實測`);
    throw new Error('畫布未就緒');
  }
  pass('Z0 畫布載入', `${boot.count} 個物件 順序=${boot.ids.join(',')}`);

  // 目標：非最上層的那個文字物件（示範簡報 index 1 = 標題），其重疊風險已排除（樣本無重疊）。
  const pickTarget = () => evalIn(`(() => {
    const nodes = [...document.querySelectorAll('#qp-canvas .qp-el')];
    const el = nodes.find((n) => (n.textContent || '').includes('Quire 簡報工作區'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const idx = nodes.findIndex((n) => n === el);
    return { id: el.dataset.elId, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
             domIndex: idx, domOrder: nodes.map((n) => n.dataset.elId).join(','), h: Math.round(r.height) };
  })()`);

  const target = await pickTarget();
  if (!target) { fail('Z0 定位標題物件', '找不到文案含「Quire 簡報工作區」的文字物件'); throw new Error('找不到目標物件'); }
  if (target.domIndex >= boot.count - 1) {
    fail('Z0 前提：目標不得已在頂層', `目標 domIndex=${target.domIndex}／總數=${boot.count}`);
    throw new Error('目標已在頂層，無法驗上移');
  }

  // ---- Z1：真滑鼠右鍵開出 z 序選單鎖 ----
  await leftClick(target.x, target.y);            // 真左鍵選取（右鍵選單靠 selectedElement 取目標）
  const selState = await evalIn(`window.QSlidesShell.core.getState().selectedElementId`);
  if (selState !== target.id) {
    fail('Z1a 真左鍵選取鎖', `真滑鼠點擊後 selectedElementId=${selState} 預期 ${target.id}`);
    throw new Error('真左鍵未選取目標');
  }
  pass('Z1a 真左鍵選取鎖', `selectedElementId=${selState}`);

  await rightClick(target.x, target.y);           // 真右鍵 → 合成 contextmenu
  const menuInfo = await evalIn(`(() => {
    const wrap = document.getElementById('qp-ctx-wrap');
    if (!wrap) return null;
    const items = [...wrap.querySelectorAll('button.qp-ctx-item')].map((b) => b.textContent.trim());
    const up = [...wrap.querySelectorAll('button.qp-ctx-item')].find((b) => b.textContent.trim() === '上移一層');
    if (!up) return { items, up: null };
    const r = up.getBoundingClientRect();
    return { items, up: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } };
  })()`);
  if (!menuInfo || !menuInfo.up) {
    fail('Z1 真右鍵開 z 序選單鎖', `右鍵選單=${JSON.stringify(menuInfo)}`);
    throw new Error('右鍵選單未開或未含「上移一層」');
  }
  pass('Z1 真右鍵開 z 序選單鎖', `選單項=${menuInfo.items.join('／')}`);

  // ---- Z2：真點「上移一層」→ 模型＋DOM 雙雙重繪（改前此處必紅） ----
  // 先在現有節點上留指紋：重繪後該節點應被丟棄（replaceChildren 重建）。
  await evalIn(`(() => {
    const el = document.querySelector('#qp-canvas .qp-el[data-el-id="${target.id}"]');
    if (el) el.__zprobe = 'STALE';
    window.__zEv.length = 0;
    return true;
  })()`);
  await leftClick(menuInfo.up.x, menuInfo.up.y);  // 真滑鼠點選單項
  await sleep(120);
  // 等兩幀 rAF：重繪發生在事件回呼同步路徑，rAF 之後 DOM 必為新狀態
  await evalIn(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  await sleep(80);

  const afterUp = await evalIn(`(() => {
    const nodes = [...document.querySelectorAll('#qp-canvas .qp-el')];
    const order = nodes.map((n) => n.dataset.elId);
    const node = nodes.find((n) => n.dataset.elId === '${target.id}');
    const model = window.QSlidesShell.core.getActiveSlide().elements.map((e) => e.id);
    const toastEl = document.getElementById('qp-toast');
    return {
      domOrder: order.join(','),
      domIndex: order.indexOf('${target.id}'),
      stale: node ? (node.__zprobe || null) : 'MISSING',
      modelOrder: model.join(','),
      ev: window.__zEv.slice(),
      toast: (toastEl?.classList.contains('show') ? (toastEl.textContent || '') : ''),
    };
  })()`);

  const wantDom = boot.ids.slice();
  wantDom.splice(target.domIndex, 1);
  wantDom.splice(target.domIndex + 1, 0, target.id);
  const domChanged = afterUp.domOrder === wantDom.join(',');
  const modelChanged = afterUp.modelOrder === wantDom.join(',');
  if (domChanged && modelChanged) {
    pass('Z2a 真滑鼠「上移一層」DOM 重繪鎖', `DOM ${target.domOrder}→${afterUp.domOrder}（節點 index ${target.domIndex}→${afterUp.domIndex}）模型同步`);
  } else {
    fail('Z2a 真滑鼠「上移一層」DOM 重繪鎖', `DOM=${afterUp.domOrder} 模型=${afterUp.modelOrder} 預期=${wantDom.join(',')}（原=${target.domOrder}）`);
  }
  if (afterUp.stale === null) {
    pass('Z2b 畫布真重繪（節點重建）鎖', '舊節點指紋已消失 → 非「模型改了但畫面沒重繪」的假成功');
  } else {
    fail('Z2b 畫布真重繪（節點重建）鎖', `節點指紋=${afterUp.stale}（指紋仍在＝DOM 未被重繪，使用者看到的畫面沒變）`);
  }
  if (afterUp.ev.length === 1 && afterUp.ev[0] === 'slides:mutated') {
    pass('Z2c z 序變動事件鎖', `事件=${JSON.stringify(afterUp.ev)}（同族命名，UI 訂閱得到）`);
  } else {
    fail('Z2c z 序變動事件鎖', `事件=${JSON.stringify(afterUp.ev)} 預期恰好一筆 "slides:mutated"`);
  }

  // ---- Z3：對已頂層者再點「上移一層」→ 誠實回絕（UI 路徑） ----
  const topNow = await pickTarget(); // 上移後標題已是最上層
  if (!topNow || topNow.domIndex < boot.count - 1) {
    fail('Z3 前提：目標現應在頂層', `domIndex=${topNow?.domIndex}／總數=${boot.count}`);
  } else {
    await evalIn(`(() => { window.__zEv.length = 0;
      const el = document.querySelector('#qp-canvas .qp-el[data-el-id="${topNow.id}"]');
      if (el) el.__zprobe2 = 'KEEP'; return true; })()`);
    await rightClick(topNow.x, topNow.y);
    const menu2 = await evalIn(`(() => {
      const wrap = document.getElementById('qp-ctx-wrap');
      if (!wrap) return null;
      const up = [...wrap.querySelectorAll('button.qp-ctx-item')].find((b) => b.textContent.trim() === '上移一層');
      if (!up) return null;
      const r = up.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (!menu2) {
      fail('Z3 頂層誠實回絕鎖（UI）', '第二次右鍵未開出含「上移一層」的選單');
    } else {
      await leftClick(menu2.x, menu2.y);
      await evalIn(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
      await sleep(120);
      const afterTop = await evalIn(`(() => {
        const nodes = [...document.querySelectorAll('#qp-canvas .qp-el')];
        const node = nodes.find((n) => n.dataset.elId === '${topNow.id}');
        const toastEl = document.getElementById('qp-toast');
        return { domOrder: nodes.map((n) => n.dataset.elId).join(','),
                 keep: node ? (node.__zprobe2 || null) : 'MISSING',
                 ev: window.__zEv.slice(),
                 toast: (toastEl?.classList.contains('show') ? (toastEl.textContent || '') : '') };
      })()`);
      const unchanged = afterTop.domOrder === afterUp.domOrder;
      const told = afterTop.toast.includes('已在最上層');
      // 右鍵 pointerdown 本身會順帶選取物件 → 'selection:change' 屬正常 UI 行為；
      // 誠實回絕的判準是「不得發出**變動**事件 slides:mutated」（否則會被當成有改到而重繪）。
      const mutEvents = afterTop.ev.filter((t) => t === 'slides:mutated');
      if (unchanged && told && mutEvents.length === 0 && afterTop.keep === 'KEEP') {
        pass('Z3 頂層誠實回絕鎖（UI）', `toast=${JSON.stringify(afterTop.toast)} 順序不變=${afterTop.domOrder}，無 slides:mutated（全部事件=${JSON.stringify(afterTop.ev)}）、未重繪（節點指紋保留）`);
      } else {
        fail('Z3 頂層誠實回絕鎖（UI）', `toast=${JSON.stringify(afterTop.toast)} 順序 ${afterUp.domOrder}→${afterTop.domOrder} 事件=${JSON.stringify(afterTop.ev)} 指紋=${afterTop.keep}`);
      }
    }
  }

  // ---- Z4：核心層回退鎖（不碰 UI，釘死回傳值／順序／事件三件事） ----
  const coreRes = await evalIn(`(() => {
    const c = window.QSlidesShell.core;
    const ids = () => c.getActiveSlide().elements.map((e) => e.id).join(',');
    const before = ids();
    const list = before.split(',');
    const bottom = list[0], top = list[list.length - 1];
    const ev = [];
    const off = c.subscribe((t) => ev.push(t));
    let err = null;
    const rec = (fn) => { try { return fn(); } catch (e) { err = (err ? err + ' | ' : '') + String(e && e.message || e); return 'THREW'; } };
    const rBottomDown = rec(() => c.nudgeElementZOrder(bottom, -1));
    const rTopUp = rec(() => c.nudgeElementZOrder(top, 1));
    const rMissing = rec(() => c.nudgeElementZOrder('el_does_not_exist', 1));
    const afterRefuse = ids();
    const refuseEv = ev.slice();
    const rUp = rec(() => c.nudgeElementZOrder(bottom, 1));
    const afterMove = ids();
    const moveEv = ev.slice();
    off();
    return { before, afterRefuse, afterMove, rBottomDown, rTopUp, rMissing, rUp, refuseEv, moveEv, err };
  })()`);
  if (coreRes.err) {
    fail('Z4a 核心 nudgeElementZOrder 不得拋例外', `例外：${coreRes.err}`);
  } else {
    pass('Z4a 核心 nudgeElementZOrder 不得拋例外', '無 TypeError（改前此路徑必崩：this.notify 不存在）');
  }
  if (coreRes.rBottomDown === false && coreRes.rTopUp === false && coreRes.rMissing === false
      && coreRes.afterRefuse === coreRes.before && coreRes.refuseEv.length === 0) {
    pass('Z4b 已在頂／底層與查無物件誠實回 false 鎖',
      `底-1=${coreRes.rBottomDown} 頂+1=${coreRes.rTopUp} 查無=${coreRes.rMissing}，順序未動且未發事件`);
  } else {
    fail('Z4b 已在頂／底層與查無物件誠實回 false 鎖', JSON.stringify(coreRes));
  }
  const wantMove = coreRes.before.split(',');
  const btm = wantMove.shift(); wantMove.splice(1, 0, btm);
  if (coreRes.rUp === true && coreRes.afterMove === wantMove.join(',')
      && coreRes.moveEv.length === 1 && coreRes.moveEv[0] === 'slides:mutated') {
    pass('Z4c 成功路徑 true＋陣列順序改變＋恰一筆 slides:mutated 鎖',
      `${coreRes.before}→${coreRes.afterMove} 事件=${JSON.stringify(coreRes.moveEv)}`);
  } else {
    fail('Z4c 成功路徑 true＋陣列順序改變＋恰一筆 slides:mutated 鎖',
      `rUp=${coreRes.rUp} after=${coreRes.afterMove} 預期=${wantMove.join(',')} 事件=${JSON.stringify(coreRes.moveEv)}`);
  }

  // ---- Z5：零頁內例外（改前右鍵「上移一層」必在此留痕） ----
  if (pageErrors.length > 0) {
    fail('Z5 零頁內例外鎖', pageErrors.join(' | '));
  } else {
    pass('Z5 零頁內例外鎖', '0 uncaught exceptions');
  }
} finally {
  try { ws?.close(); } catch {}
  cleanup();
}

const failed = results.filter((r) => !r.ok);
console.log('======================================================================');
console.log(` HTTP:${HTTP_PORT} CDP:${CDP_PORT}｜${BASE_URL}`);
console.log(failed.length === 0
  ? ` 探針結果: PASS（${results.length}/${results.length} 盞全綠）— Quire Slides S9 z 序真滑鼠鏈路全部成立。`
  : ` 探針結果: FAIL（${failed.length} 盞紅／共 ${results.length} 盞）`);
console.log('======================================================================');
process.exit(failed.length === 0 ? 0 : 1);
