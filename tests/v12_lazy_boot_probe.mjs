/**
 * v12_lazy_boot_probe.mjs — 延遲載入契約鎖（t_00bdaf2b）
 *
 * 立卡前提：word/sheet/slides 開機不再同步承載 template-registry、模板圖庫、
 * 嵌入協定橋；「尚未就緒即呼叫」要有**明確錯誤**而不是 TypeError。
 * 本探針鎖的是契約本身，不是實作細節：
 *
 *   燈 1  開機零承載：word.html 開機網路圖裡不得出現 template-registry.js／
 *         quire-template-gallery.js／quire-embed-bridge.js（非嵌入態）。
 *   燈 2  開機就緒的共用殼仍在：customElements.get('quire-rail'／'quire-logo')
 *         於開機即為真（hf_rail_mobile／v10／s9 靠它，延遲化不得把它們一起拖晚）。
 *   燈 3  負向斷言（卡面鐵律）：延遲模組未就緒時 readyDeferredModule 擲
 *         QuireModuleNotReadyError + code=MODULE_NOT_READY，且**不是** TypeError。
 *   燈 4  未知 key 拒收：code=MODULE_UNKNOWN_KEY，不變成永遠 pending。
 *   燈 5  載入失敗保留原因 + 派 quire-deferred-load-error 事件（不靜默失敗），
 *         且失敗後可重試（下次呼叫會真的再發一次網路請求）。
 *   燈 6  延遲渲染：點「設計」頁籤後模板圖庫真的渲染出模板卡（>=1 顆），
 *         證明延遲不是「乾脆不載入」——這盞才是延遲化有價值的正面證據。
 *   燈 7  嵌入態仍可用：?embed=1 下協定橋載入並回 ready（延遲化不破 v12_embed 語義）。
 *
 * BUGGY 對照臂（不碰工作樹，用環境變數切換）：
 *   V12_LAZY_BUGGY=eager  —— 把燈 1 的判準反轉成「開機就載入」，證燈 1 有牙。
 *   V12_LAZY_BUGGY=silent —— 燈 3 的判準反轉成「未就緒回 undefined」，證燈 3 有牙。
 * 兩臂都必須讓對應燈轉紅，否則該燈是裝飾。
 *
 * 用法（**V12_LAZY_URL 必填**——本探針不預設外部站，沿用別人的老站＝假綠源）：
 *   V12_LAZY_URL=http://127.0.0.1:<PORT>/ node tests/v12_lazy_boot_probe.mjs
 *   V12_LAZY_CDP_PORT=9371（自起 Chrome 的除錯埠，預設 9371）
 *   瀏覽器閘門批次內由 scripts/gate_honesty_browser_gates.sh 統一指向自起站。
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE_RAW = process.env.V12_LAZY_URL || '';
if (!BASE_RAW) {
  console.error('❌ 未設 V12_LAZY_URL——本探針**不預設外部站**（沿用別人起的老站＝拿舊碼測新斷言，');
  console.error('   是 gate_honesty_browser_gates.sh 點名的假綠源）。請給本樹自起站的根，');
  console.error('   例：V12_LAZY_URL=http://127.0.0.1:<PORT>/ node tests/v12_lazy_boot_probe.mjs');
  process.exit(1);
}
const BASE = BASE_RAW.replace(/\/?$/, '/');
const CDP_PORT = Number(process.env.V12_LAZY_CDP_PORT || 9371);
const CHROME_BIN = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const BUGGY = process.env.V12_LAZY_BUGGY || '';
const STRICT = process.env.QUIRE_GATE_STRICT === '1';

const DEFERRED_KEYS = ['template-registry', 'design-tools', 'embed-bridge'];
const HEAVY_URL_PATTERNS = [/template-registry\.js/, /quire-template-gallery\.js/, /quire-embed-bridge\.js/];

const results = [];
function lamp(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail: detail || '' });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function fetchJson(path) {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}${path}`);
  return res.json();
}

class Session {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.handlers = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error(`WS 連線失敗 ${this.wsUrl}`)), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
        return;
      }
      this.events.push(msg);
      const list = this.handlers.get(msg.method);
      if (list) for (const fn of list) fn(msg.params);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  takeEvents(method) {
    const out = this.events.filter((e) => e.method === method);
    this.events = this.events.filter((e) => e.method !== method);
    return out;
  }

  close() {
    try { this.ws.close(); } catch { /* 已關就當成關好了 */ }
  }
}

async function waitForChrome(timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await fetchJson('/json/list');
      if (Array.isArray(list)) return list;
    } catch { /* 還沒起來 */ }
    await sleep(250);
  }
  throw new Error(`Chrome 未在 ${timeoutMs}ms 內於 ${CDP_PORT} 就緒`);
}

/** 冷載入一頁：新 profile＋新進程→不被 HTTP 快取與已編譯 wasm 餵便宜。 */
async function coldLoad(url, { extraFlags = [] } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'v12lazy-'));
  const chrome = spawn(CHROME_BIN, [
    '--headless=new',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${CDP_PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    ...extraFlags,
  ], { stdio: 'ignore' });
  chrome.on('error', (err) => { throw err; });

  let session = null;
  try {
    await waitForChrome();
    const pages = (await fetchJson('/json/list')).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pages.length) throw new Error('找不到 page target');
    session = new Session(pages[0].webSocketDebuggerUrl);
    await session.connect();
    await session.send('Page.enable');
    await session.send('Network.enable');
    await session.send('Runtime.enable');
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 900, deviceScaleFactor: 2, mobile: false,
    });

    const responses = [];
    session.on('Network.responseReceived', (p) => {
      responses.push({ url: p.response.url, status: p.response.status });
    });
    const exceptions = [];
    session.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails || {};
      exceptions.push(d.exception?.description || d.text || '(未記名例外)');
    });

    await session.send('Page.navigate', { url });
    for (let i = 0; i < 120; i++) {
      const r = await session.send('Runtime.evaluate', {
        expression: 'document.readyState', returnByValue: true,
      });
      if (r.result?.value === 'complete') break;
      await sleep(100);
    }
    return { session, responses, exceptions, profile, chrome };
  } catch (err) {
    if (session) session.close();
    try { chrome.kill('SIGKILL'); } catch { /* 已死 */ }
    rmSync(profile, { recursive: true, force: true });
    throw err;
  }
}

async function main() {
  console.log(`[v12_lazy_boot] 目標 ${BASE}  BUGGY=${BUGGY || '(未啟用)'}  CDP=${CDP_PORT}`);

  // ---------- 燈 1＋2：非嵌入態冷載入 ----------
  const boot = await coldLoad(`${BASE}word.html?sample=1`);
  let bootErr = null;
  try {
    // 讓開機路徑把該跑的跑完（含 pending 範例檔載入），再取樣網路圖。
    await sleep(1500);

    const bootJs = boot.responses
      .filter((r) => /\.js(\?|$)/.test(r.url))
      .map((r) => r.url.replace(BASE, '/'));

    const leaked = bootJs.filter((u) => HEAVY_URL_PATTERNS.some((re) => re.test(u)));
    if (BUGGY === 'eager') {
      // 對照臂判準反轉：開機就該看到這三隻（重現改造前的承載），否則燈 1 無牙。
      lamp('燈1 開機零承載（BUGGY=eager 反判）', leaked.length > 0,
        `開機承載了 ${leaked.length} 隻延遲模組`);
    } else {
      lamp('燈1 開機零承載：無 template-registry／gallery／embed-bridge',
        leaked.length === 0 && bootJs.length > 0,
        leaked.length ? `開機就拉了 ${leaked.join('、')}` : `開機 JS ${bootJs.length} 隻`);
    }

    const chromeState = await boot.session.send('Runtime.evaluate', {
      expression: `({
        rail: !!customElements.get('quire-rail'),
        logo: !!customElements.get('quire-logo'),
        deferredKeys: (window.QuireDeferred && window.QuireDeferred.keys()) || [],
        hasDeferred: !!window.QuireDeferred,
        shell: !!window.QWordShell,
      })`,
      returnByValue: true,
    });
    const cs = chromeState.result?.value || {};
    lamp('燈2 開機即就緒的共用殼：quire-rail／quire-logo 已定義',
      cs.rail === true && cs.logo === true && cs.shell === true,
      `rail=${cs.rail} logo=${cs.logo} shell=${cs.shell} keys=[${(cs.deferredKeys || []).join(',')}]`);

    // ---------- 燈 3：負向斷言（卡面鐵律：明確錯誤非 TypeError）----------
    const neg = await boot.session.send('Runtime.evaluate', {
      expression: `(async () => {
        const D = window.QuireDeferred;
        if (!D) return { missing: true };
        const out = {};
        // (a) 未就緒→同步取用必須擲具名錯誤
        try {
          const m = D.ready('template-registry');
          out.noThrow = true;
          out.returned = typeof m;
        } catch (e) {
          out.threw = true;
          out.name = e && e.name;
          out.code = e && e.code;
          out.isTypeError = e instanceof TypeError;
          out.isNamedError = e instanceof D.QuireModuleNotReadyError;
          out.message = String((e && e.message) || '');
          out.isUndefinedRead = /undefined|null/.test(String((e && e.message) || ''))
            && /cannot read|not a function|properties of/i.test(String((e && e.message) || ''));
        }
        // (b) 未知 key 必須拒收，不可變成永遠 pending
        try {
          await Promise.race([D.load(':this-key-does-not-exist'), new Promise((r) => setTimeout(() => r('HANG'), 2000))]);
          out.unknownHang = true;
        } catch (e) {
          out.unknownCode = e && e.code;
          out.unknownThrew = true;
        }
        return out;
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const n = neg.result?.value || {};
    if (BUGGY === 'silent') {
      // 對照臂判準反轉：未就緒該回 undefined（靜默失敗），否則燈 3 無牙。
      lamp('燈3 負向斷言（BUGGY=silent 反判：靜默回 undefined）',
        n.noThrow === true, JSON.stringify(n));
    } else {
      const namedRejection = n.threw === true
        && n.code === 'MODULE_NOT_READY'
        && n.isNamedError === true
        && n.isTypeError === false
        && n.isUndefinedRead === false;
      lamp('燈3 未就緒即呼叫→具名 MODULE_NOT_READY（非 TypeError）',
        namedRejection, JSON.stringify(n));
      lamp('燈4 未知 key→MODULE_UNKNOWN_KEY 立即拒收（不永遠 pending）',
        n.unknownThrew === true && n.unknownCode === 'MODULE_UNKNOWN_KEY' && n.unknownHang !== true,
        JSON.stringify({ unknownCode: n.unknownCode, unknownHang: n.unknownHang }));
    }

    // ---------- 燈 6：延遲渲染（設計頁籤真的把模板卡生出來）----------
    // 取樣基線：點擊**之前**已有幾隻延遲模組請求（改造前＝開機就載完，點擊後增量 0）。
    const heavyBefore = boot.responses
      .filter((r) => /template-registry\.js|quire-template-gallery\.js/.test(r.url)).length;
    const tabbed = await boot.session.send('Runtime.evaluate', {
      expression: `(async () => {
        const btn = document.querySelector('#tab-btn-design, .qword-tab-btn[data-tab-target="tab-design"]');
        if (!btn) return { noButton: true };
        btn.click();
        const host = document.querySelector('#qword-design-template-gallery');
        let chips = 0;
        for (let i = 0; i < 80; i++) {
          await new Promise((r) => setTimeout(r, 100));
          chips = host ? host.querySelectorAll('.qword-tpl-chip, .qtpl-chip-base').length : 0;
          if (chips > 0) break;
        }
        const st = (window.QuireDeferred && window.QuireDeferred.state('design-tools')) || null;
        return { chips, state: st, hostFound: !!host, defined: !!customElements.get('quire-template-gallery') };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const t = tabbed.result?.value || {};
    lamp('燈6 切「設計」頁籤後模板圖庫真的渲染（延遲≠不載入）',
      t.chips > 0 && t.defined === true, `模板卡 ${t.chips} 顆 defined=${t.defined} state=${JSON.stringify(t.state)}`);

    // 延遲載入「發生在點擊之後」的機械證據：點擊前 0 隻、點擊後才出現。
    // （改造前的樹：這兩隻在開機就已入帳 ⇒ heavyBefore>0 且點擊後增量 0 ⇒ 本燈紅。
    //   只比「總數>0」會兩臂都綠＝無鑑別力，故判準必須是時序而非存在。）
    const heavyAfter = boot.responses
      .filter((r) => /template-registry\.js|quire-template-gallery\.js/.test(r.url)).length;
    lamp('燈6b 延遲載入的時序：點擊前 0 隻、點擊後才抓（延遲而非從不載入）',
      heavyBefore === 0 && heavyAfter > heavyBefore,
      `點擊前 ${heavyBefore} 隻 → 點擊後 ${heavyAfter} 隻（增量 ${heavyAfter - heavyBefore}）`);

    lamp('燈6c 上述全程無未捕捉例外', boot.exceptions.length === 0,
      boot.exceptions.slice(0, 3).join(' | '));
  } catch (err) {
    bootErr = err;
    lamp('燈1/2/3/6 開機段', false, `擲出：${err && err.message ? err.message : String(err)}`);
  } finally {
    boot.session.close();
    boot.chrome.kill('SIGKILL');
    rmSync(boot.profile, { recursive: true, force: true });
    await sleep(400);
  }
  if (bootErr) throw bootErr;

  // ---------- 燈 5：載入失敗保留原因＋可重試＋派事件 ----------
  // 做法：把 design-tools 的 importer 指向一個必然 404 的模組（用探針自己的
  // 暫存 key，不碰產品碼），驗證拒收看得見、事件派得出、下次呼叫真的重試。
  const fail = await coldLoad(`${BASE}word.html`);
  try {
    const r = await fail.session.send('Runtime.evaluate', {
      expression: `(async () => {
        const D = window.QuireDeferred;
        if (!D) return { missing: true };
        let events = [];
        window.addEventListener(D.DEFERRED_LOAD_ERROR_EVENT, (e) => events.push(e.detail));
        const boom = () => import('/__definitely_missing_for_probe__.js');
        D.define('__probe_fail__', boom);
        const first = await D.load('__probe_fail__').then(() => null, (e) => e);
        const second = await D.load('__probe_fail__').then(() => null, (e) => e);
        const state = D.state('__probe_fail__');
        let syncErr = null;
        try { D.ready('__probe_fail__'); } catch (e) { syncErr = { code: e.code, loadFailed: e.loadFailed }; }
        return {
          firstCode: first && first.code,
          firstMessage: first && first.message,
          secondCode: second && second.code,
          events,
          state,
          syncErr,
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const f = r.result?.value || {};
    // 重試的證據取「網路層真的又發了一次請求」，不是記憶體計數器：404 計數 >= 2
    // 才證明失敗沒被快化成永久殘廢（燈 5b 的牙在這裡）。
    const retryHits = fail.responses.filter((x) => /__definitely_missing_for_probe__/.test(x.url));
    const honest = f.firstCode === 'MODULE_LOAD_FAILED'
      && typeof f.firstMessage === 'string'
      && f.firstMessage.length > 0
      && Array.isArray(f.events) && f.events.length >= 1
      && f.events.every((e) => e && e.key === '__probe_fail__' && e.code === 'MODULE_LOAD_FAILED');
    lamp('燈5 載入失敗→保留原因＋派 quire-deferred-load-error（不靜默失敗）',
      honest, `code=${f.firstCode} 事件 ${Array.isArray(f.events) ? f.events.length : 0} 則 message=${JSON.stringify(f.firstMessage || '').slice(0, 90)}`);
    lamp('燈5b 失敗後可重試（網路層真的再發一次請求，不永久殘廢）',
      retryHits.length >= 2 && f.secondCode === 'MODULE_LOAD_FAILED',
      `404 請求 ${retryHits.length} 次，第二次仍如實拒收`);
    lamp('燈5c 失敗後同步取用仍給得出原因（MODULE_NOT_READY＋loadFailed 標記）',
      f.syncErr && (f.syncErr.code === 'MODULE_NOT_READY') && f.syncErr.loadFailed === true,
      JSON.stringify(f.syncErr));
    const stateOk = f.state && f.state.failed === true && f.state.ready === false
      && f.state.lastError && f.state.lastError.code === 'MODULE_LOAD_FAILED';
    lamp('燈5d 狀態快照誠實（failed=true／ready=false／lastError 帶 code）',
      stateOk, JSON.stringify(f.state));
  } finally {
    fail.session.close();
    fail.chrome.kill('SIGKILL');
    rmSync(fail.profile, { recursive: true, force: true });
    await sleep(400);
  }

  // ---------- 燈 7：嵌入態協定橋仍可用 ----------
  const emb = await coldLoad(`${BASE}word.html?embed=1&sample=1`);
  try {
    const r = await emb.session.send('Runtime.evaluate', {
      expression: `(async () => {
        const D = window.QuireDeferred;
        let st = null;
        for (let i = 0; i < 150; i++) {
          st = D ? D.state('embed-bridge') : null;
          if (st && (st.ready || st.failed)) break;
          await new Promise((res) => setTimeout(res, 100));
        }
        return {
          isEmbedded: document.documentElement.classList.contains('is-embedded'),
          bridgeReady: !!(st && st.ready),
          bridgeFailed: !!(st && st.failed),
          lastError: st && st.lastError ? st.lastError.message : null,
          hasAdapter: !!(window.QWordShell && window.QWordShell.adapter),
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    const e = r.result?.value || {};
    lamp('燈7 ?embed=1 協定橋已載入（延遲化不破嵌入語義）',
      e.isEmbedded === true && e.bridgeReady === true && e.bridgeFailed !== true,
      `is-embedded=${e.isEmbedded} ready=${e.bridgeReady} failed=${e.bridgeFailed} ${e.lastError || ''}`);
    const embJs = emb.responses.filter((x) => /quire-embed-bridge\.js/.test(x.url));
    // 本燈是燈 7 的**正面對照**（證明此臂真的發起了協定橋請求，不是「沒跑到所以綠」）；
    // 「非嵌入態不載入橋」由燈 1 承擔，本燈不重複宣稱鑑別力。
    lamp('燈7b 此臂確有協定橋請求（燈 7 的正面對照，防「沒跑到所以綠」）', embJs.length > 0, `${embJs.length} 隻請求`);
  } finally {
    emb.session.close();
    emb.chrome.kill('SIGKILL');
    rmSync(emb.profile, { recursive: true, force: true });
  }

  const failed = results.filter((x) => !x.ok);
  console.log('');
  console.log(`[v12_lazy_boot] ${results.length - failed.length}/${results.length} 盞亮；BUGGY 臂=${BUGGY || '(未啟用)'}`);
  if (failed.length) {
    for (const f of failed) console.log(`  ✗ ${f.name} — ${f.detail}`);
    console.log('V12_LAZY_BOOT=RED');
    process.exitCode = 1;
  } else {
    console.log('V12_LAZY_BOOT=GREEN');
  }
}

main().catch((err) => {
  console.error('[v12_lazy_boot] 探針自身異常:', err && err.stack ? err.stack : err);
  process.exitCode = 2;
});
