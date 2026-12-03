/**
 * ruler_margin_probe.mjs — 尺標邊界跟隨修復的回退鎖
 *
 * 背景：外部包 v6 的 syncRulerGeometry 宣稱「依邊界預設動態渲染尺標」，但讀的是
 * this.core.state.margins——該鍵在 qword-core 從不存在，實際永遠退回 normal 72pt。
 * 負控制實錄：修復前切「窄」邊界，主刻度 17→17（不動，假修復）；改用引擎
 * paper_json（getPaper）後 17→19 且內容寬 602→698px。本探針把這個差釘死。
 *
 * 用法：node tests/ruler_margin_probe.mjs [base_url]
 *   env：RF_URL／RF_CDP_PORT／RF_HTTP_PORT／CHROME_BIN
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_PORT = process.env.RF_HTTP_PORT || '8795';
const BASE = (process.env.RF_URL || `http://127.0.0.1:${HTTP_PORT}/`).replace(/\/$/, '');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const CDP_PORT = process.env.RF_CDP_PORT || '9227';
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;

// 自起站綁定自證（t_b3f6abac）：spawn 後不看綁定成敗＝埠被佔時測到佔用者（殭屍站）＝假紅／
// 假綠。三道閘見 tests/lib/self_serve_gate.mjs；碰撞＝明確報錯，換埠請顯式給 RF_HTTP_PORT。
const ownServer = !process.env.RF_URL;
const httpGate = ownServer ? await ensureOwnStaticServer({
  root: ROOT, port: Number(HTTP_PORT), envName: 'RF_HTTP_PORT', page: 'word.html', label: 'ruler_margin_probe',
}) : null;
if (!ownServer) console.log(`[注意] RF_URL 顯式指向外部站 ${process.env.RF_URL}（自起站指紋自證不適用）。`);
const server = httpGate ? httpGate.child : null;

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => { const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); } }); }
  send(method, params = {}) { return new Promise((resolve, reject) => { const i = ++this.id;
    this.pending.set(i, resolve); this.ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 20000); }); }
}

const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-probe-'));
const chromeChild = spawn(CHROME, ['--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', 'about:blank'], { stdio: 'ignore' });
let cdp = null;
for (let i = 0; i < 40 && !cdp; i++) {
  await new Promise((r) => setTimeout(r, 400));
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
const goto = async (url) => { await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 60; i++) { const s = await evalIn('document.readyState'); if (s === 'complete') break; await new Promise(r => setTimeout(r, 250)); }
  await new Promise(r => setTimeout(r, 300)); };

try {
  const rulerState = () => evalIn(`(() => {
    const majors = document.querySelectorAll('.qword-ruler-tick.major').length;
    const body = document.querySelector('.qword-ruler-body');
    return { majors, bodyWidth: body ? Math.round(parseFloat(body.style.width) || 0) : 0 };
  })()`);

  // 等 wasm 載入＋首渲染（majors>0）
  await goto(`${BASE}/word.html?blank=1`);
  let st = { majors: 0 };
  for (let i = 0; i < 40; i++) { st = await rulerState(); if (st.majors > 0) break; await new Promise(r => setTimeout(r, 300)); }
  if (st.majors <= 0) { fail('尺標刻度渲染', `wasm/尺標未就緒（majors=${st.majors}）`); throw new Error('ruler not ready'); }
  pass('尺標刻度渲染', `normal 邊界 majors=${st.majors}、內容寬=${st.bodyWidth}px`);
  const normalMajors = st.majors;
  const normalWidth = st.bodyWidth;

  // 走真實 UI 路徑：邊界按鈕 → 彈出「頁面邊界」→ 點「窄」
  const clicked = await evalIn(`(() => {
    const btn = document.querySelector('[data-command="layout:margins"]');
    if (!btn) return false;
    btn.click(); return true;
  })()`);
  if (!clicked) { fail('邊界按鈕存在', '找不到 [data-command=layout:margins]'); throw new Error('no margin btn'); }
  await new Promise(r => setTimeout(r, 500));
  const picked = await evalIn(`(() => {
    const pop = document.getElementById('qword-quick-popover');
    if (!pop) return false;
    const b = [...pop.querySelectorAll('button')].find((x) => x.textContent.includes('窄'));
    if (!b) return false;
    b.click(); return true;
  })()`);
  if (!picked) { fail('邊界選單「窄」選項', 'popover 或「窄」按鈕不存在'); throw new Error('no narrow btn'); }

  // 等尺標重渲染（majors 或寬度變化；回退成假修復時會永遠等不到）
  let st2 = { majors: normalMajors, bodyWidth: normalWidth };
  for (let i = 0; i < 30; i++) {
    st2 = await rulerState();
    if (st2.majors !== normalMajors || Math.abs(st2.bodyWidth - normalWidth) > 8) break;
    await new Promise(r => setTimeout(r, 300));
  }
  pass('切「窄」邊界後尺標實際跟隨', `majors ${normalMajors}→${st2.majors}、內容寬 ${normalWidth}→${st2.bodyWidth}px`);
  if (st2.majors <= normalMajors && Math.abs(st2.bodyWidth - normalWidth) <= 8) {
    fail('尺標未跟隨邊界變化', `切窄後 majors=${st2.majors} bodyWidth=${st2.bodyWidth} 與 normal 相同（state.margins 假修復回歸）`);
  } else if (st2.majors < 18 || st2.bodyWidth <= normalWidth) {
    fail('尺標跟隨方向錯誤', `切窄後內容寬必須變大（${normalWidth}→${st2.bodyWidth}）、刻度數必須增加（${normalMajors}→${st2.majors}）`);
  } else {
    pass('窄邊界方向正確（內容變寬、刻度變多）', `${normalMajors}→${st2.majors}；${normalWidth}→${st2.bodyWidth}px`);
  }

  // 切回「標準」應還原（可逆性＝真跟隨而非一次性）
  await evalIn(`(() => { document.querySelector('[data-command="layout:margins"]').click(); return true; })()`);
  await new Promise(r => setTimeout(r, 500));
  await evalIn(`(() => { const pop=document.getElementById('qword-quick-popover');
    const b=pop && [...pop.querySelectorAll('button')].find((x)=>x.textContent.includes('標準')); if(b) b.click(); return !!b; })()`);
  let st3 = st2;
  for (let i = 0; i < 30; i++) {
    st3 = await rulerState();
    if (st3.majors === normalMajors && Math.abs(st3.bodyWidth - normalWidth) <= 8) break;
    await new Promise(r => setTimeout(r, 300));
  }
  if (st3.majors === normalMajors && Math.abs(st3.bodyWidth - normalWidth) <= 8) {
    pass('切回「標準」尺標還原', `majors=${st3.majors}、bodyWidth=${st3.bodyWidth}px`);
  } else {
    fail('切回標準未還原', `期望 majors=${normalMajors}/width=${normalWidth}，實得 ${st3.majors}/${st3.bodyWidth}`);
  }
} finally {
  const bad = results.filter((r) => !r.ok).length;
  console.log('======================================================================');
  console.log(bad === 0
    ? ` 尺標邊界探針：PASS（${results.length} 項）`
    : ` 尺標邊界探針：FAIL（${bad}/${results.length} 紅）`);
  console.log('======================================================================');
  server?.kill(); chromeChild.kill();
  process.exit(bad === 0 ? 0 : 1);
}
