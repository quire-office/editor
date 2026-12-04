#!/usr/bin/env node
/**
 * rail_pin_probe.mjs — t_ff2e1c51：應用切換欄（<quire-rail>/.m365-rail）真正釘住考題
 *
 * 存在理由（用戶實測反饋①「側邊欄沒有 fixed」）：
 *   css/m365-shell.css 過往只給 .m365-scroll-page 變體（index／templates）sticky，
 *   word／sheet／slides 三頁的 .m365-rail computed position=static；手機態高度錨定
 *   又用 100vh（真機網址列收合時比可視高大）。本探針把「釘住語意」做成正面考題：
 *   不只讀宣告，還在真捲動後實測 rail 仍釘在視埠頂／底。
 *
 * 主燈（修復態必綠）：
 *   A. 桌面 1440×900／1280×800 五頁：
 *      - computed position ∈ {sticky, fixed}、top=0px
 *      - 高 == innerHeight（滿高）、寬 60、flex-direction=column
 *      - 真捲動 400px 後 railTop 仍為 0（釘住語意實證：static 臂在捲頁必然露頂）。
 *   B. 手機 390×844 五頁（hotfix 斷言零降標，門檻沿用 hf_rail_mobile_probe 同口徑）：
 *      - position=fixed、|rect.bottom - innerHeight| <= 2、flex-direction=row、32<高<120
 *      - safe-area 實證：以 CDP Emulation.setSafeAreaInsetsOverride 注入 bottom=34px，
 *        列 padding-bottom 與列高必須各長 34px（env() 真接線，非字串掃描）。
 *      - 縮高路徑（鍵盤／網址列收合的機械等價）：視埠 844→600 後底部列仍完整錨定，
 *        不得被頂出視埠。
 *   C. 源碼靜態鎖（補 headless 測不到的 dvh 半邊——實測 headless 恆 vh==dvh，
 *      功能臂無法分辨 vh/dvh，故 dvh 錨定以「站上實際伺服的 CSS 含 dvh 錨定」為鎖）：
 *      - css/m365-shell.css：.m365-rail 基底規則含 position: sticky 與 100dvh；
 *        手機段列高含 env(safe-area-inset-bottom)
 *      - css/style.css、css/sheet.css、css/slides.css：手機段含 100dvh
 *   D. 全程零 console.error 與未捕獲頁面例外。
 *
 * BUGGY 對照臂：由 scripts/rail_pin_buggy_replay.sh 在複製樹上真改 CSS 後以
 *   RAIL_PIN_ROOT 指向對照樹重跑——
 *   ① .m365-rail 基底 position 拿掉（回 static）⇒ A 段＋C 鎖必紅；
 *   ② 手機段 dvh 改回 100vh 且抽掉 safe-area ⇒ B 段 safe-area 斷言＋C 鎖必紅。
 *
 * env：RAIL_PIN_ROOT（自起站根，預設倉庫根）／RAIL_PIN_URL（外部站，優先）
 *      RAIL_PIN_CDP_PORT／CHROME_BIN／RAIL_PIN_SHOTS=目錄（給就雙態截圖供 ledger，
 *      含注入 safe-area 的手機態）
 * 繁中註解，禁簡體，署名 ADT109119。
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.RAIL_PIN_ROOT
  ? path.resolve(process.env.RAIL_PIN_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const EXTERNAL_BASE = (process.env.RAIL_PIN_URL || '').replace(/\/$/, '');
const SHOTS = process.env.RAIL_PIN_SHOTS ? path.resolve(process.env.RAIL_PIN_SHOTS) : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self';",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function startStaticServer(rootDir) {
  const realRoot = fs.realpathSync(rootDir);
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = decodeURIComponent(u.pathname);
        const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const cand0 = path.resolve(realRoot, rel);
        if (cand0 !== realRoot && !cand0.startsWith(realRoot + path.sep)) {
          res.writeHead(403); res.end('Forbidden'); return;
        }
        let cand = cand0;
        if (!fs.existsSync(cand)) {
          res.writeHead(404); res.end('Not Found'); return;
        }
        if (fs.statSync(cand).isDirectory()) cand = path.join(cand, 'index.html');
        if (!fs.existsSync(cand) || !fs.statSync(cand).isFile()) {
          res.writeHead(404); res.end('Not Found'); return;
        }
        const ext = path.extname(cand).toLowerCase();
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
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
  throw new Error(`找不到可用 CDP 埠（從 ${start} 起）`);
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
        this.pending.get(d.id)(d);
        this.pending.delete(d.id);
        return;
      }
      if (d.method === 'Runtime.consoleAPICalled' && d.params?.type === 'error') {
        const txt = (d.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        this.consoleErrors.push(txt);
      } else if (d.method === 'Runtime.exceptionThrown') {
        const ex = d.params?.exceptionDetails;
        this.exceptions.push(String(ex?.exception?.description || ex?.text || '未知例外'));
      } else if (d.method === 'Log.entryAdded' && d.params?.entry?.level === 'error') {
        this.consoleErrors.push(String(d.params.entry.text || 'Log error'));
      } else if (d.method === 'Page.javascriptDialogOpening') {
        this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
      }
    });
  }
  clearErrors() {
    this.consoleErrors.length = 0;
    this.exceptions.length = 0;
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, (d) => (d.error ? reject(new Error(`${method}：${JSON.stringify(d.error)}`)) : resolve(d.result)));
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
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 20000 });
    if (r?.exceptionDetails) {
      throw new Error(`頁面例外：${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
    }
    return r?.result?.value;
  }
}

let httpHandle = null;
let chromeChild = null;
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-pin-cdp-'));
const cleanup = () => {
  try { httpHandle?.server?.close(); } catch {}
  try { chromeChild?.kill('SIGKILL'); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
};
process.on('exit', cleanup);

const results = [];
const pass = (name, detail) => { results.push({ name, ok: true, detail }); console.log(`  ✓ ${name}｜${detail}`); };
const fail = (name, detail) => { results.push({ name, ok: false, detail }); console.log(`  ✗ ${name}｜${detail}`); };

try {
  let baseUrl = EXTERNAL_BASE;
  let fingerprint = '外部站（RAIL_PIN_URL）';
  if (!baseUrl) {
    httpHandle = await startStaticServer(ROOT);
    baseUrl = `http://127.0.0.1:${httpHandle.port}`;
    const served = await (await fetch(`${baseUrl}/css/m365-shell.css`)).text();
    const local = fs.readFileSync(path.join(ROOT, 'css/m365-shell.css'), 'utf8');
    if (served !== local) {
      console.error('❌ 自起站內容指紋不符本樹 css/m365-shell.css，拒絕繼續');
      process.exit(1);
    }
    fingerprint = `serve==${ROOT} (m365-shell.css)`;
  }
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

  // ── C) 源碼靜態鎖：讀「站上實際伺服的 CSS」（BUGGY 對照樹改檔後這裡會同步紅）──
  // 為何要靜態鎖：headless Chrome 實測恆 vh==dvh（無法造出網址列收合的 vh/dvh 落差），
  // dvh 錨定的半邊只能以「實際伺服的 CSS 是否含 dvh 錨定」做機械鎖；功能臂（B 段）
  // 用 setSafeAreaInsetsOverride 實測 env() 接線是真的。
  const cssAt = async (rel) => (await fetch(`${baseUrl}/${rel}`, { cache: 'no-store' })).text();
  // 取「所有 @media (max-width: 768px) 區塊」串起來當手機段（外殼檔有多個行動區塊，
  // 只看最後一個會漏掉列規則所在的那個區塊——實測踩過）。
  const mobileCss = (css) => {
    const re = /@media \(max-width:\s*768px\)/g;
    const hits = [];
    let m;
    while ((m = re.exec(css))) hits.push(m.index);
    if (!hits.length) return '';
    let out = '';
    for (let k = 0; k < hits.length; k += 1) {
      const start = hits[k];
      const end = k + 1 < hits.length ? hits[k + 1] : css.length;
      out += css.slice(start, end);
    }
    return out;
  };
  {
    const shell = await cssAt('css/m365-shell.css');
    const railBase = (shell.match(/\.m365-rail\s*\{[^}]*\}/) || [''])[0];
    const mob = mobileCss(shell);
    const probs = [];
    if (!/position:\s*sticky/.test(railBase)) probs.push('.m365-rail 基底規則缺 position: sticky');
    if (!/100dvh/.test(railBase)) probs.push('.m365-rail 基底規則缺 100dvh 高度錨定');
    if (!/env\(safe-area-inset-bottom/.test(mob)) probs.push('手機段缺 env(safe-area-inset-bottom)');
    if (!/100dvh/.test(mob) && !/100dvh/.test(railBase)) probs.push('手機段缺 100dvh 高度錨定');
    if (probs.length) fail('C 靜態鎖 m365-shell.css', probs.join('｜'));
    else pass('C 靜態鎖 m365-shell.css', '基底 sticky＋100dvh、手機段含 safe-area env()');

    for (const rel of ['css/style.css', 'css/sheet.css', 'css/slides.css']) {
      const mob = mobileCss(await cssAt(rel));
      if (!/100dvh/.test(mob)) fail(`C 靜態鎖 ${rel}`, '手機段（@media max-width:768px）缺 100dvh 高度錨定');
      else pass(`C 靜態鎖 ${rel}`, '手機段含 100dvh');
    }
  }

  const cdpPort = Number(process.env.RAIL_PIN_CDP_PORT || await pickPort(9451));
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
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  const PAGES = [
    ['index.html', `${baseUrl}/index.html`],
    ['word.html', `${baseUrl}/word.html`],
    ['sheet.html', `${baseUrl}/sheet.html`],
    ['slides.html', `${baseUrl}/slides.html?sample=1`],
    ['templates.html', `${baseUrl}/templates.html`],
  ];

  async function navigateAndSettle(url, width, height, mobile) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: mobile ? 2 : 1, mobile,
    });
    await cdp.send('Page.navigate', { url });
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      const ready = await cdp.eval(`(() => {
        if (document.readyState !== 'complete') return false;
        const r = document.querySelector('quire-rail');
        return Boolean(r && r.classList.contains('m365-rail') && r.querySelectorAll('.m365-rail-item').length >= 4);
      })()`).catch(() => false);
      if (ready) break;
    }
    await sleep(450);
  }

  const READ_RAIL = `(() => {
    const rail = document.querySelector('quire-rail');
    if (!rail) return { exists: false };
    const cs = getComputedStyle(rail);
    const rect = rail.getBoundingClientRect();
    return {
      exists: true,
      position: cs.position,
      top: cs.top,
      display: cs.display,
      flexDirection: cs.flexDirection,
      paddingBottom: cs.paddingBottom,
      rect: {
        left: Math.round(rect.left), top: Math.round(rect.top),
        right: Math.round(rect.right), bottom: Math.round(rect.bottom),
        width: Math.round(rect.width), height: Math.round(rect.height),
      },
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      itemCount: Array.from(rail.querySelectorAll('.m365-rail-item')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }).length,
    };
  })()`;

  // 桌面真捲動 400px：文件可捲就捲文件（scroll-page 變體的釘住語意所在），否則找
  // 內部真捲得動的容器（word/sheet 滾動在 workspace 內，捲多少算多少、railTop 仍須 0）。
  // 兩者都捲不動時（index 內容可能不足一屏）：只有在「文件層真的有滾動語意」——html／
  // body／外殼都不裁剪縱向溢出（= scroll-page 變體）——才把文件撐高 500px 再捲。無此
  // 地板釘住語意對該頁等於沒考；撐高後 static 臂必然露頂、sticky 臂必然仍釘 0。
  // 外殼 overflow:hidden 的頁（word/sheet/slides）不能強撐：那种頁文件層沒有滾動語意，
  // 程式化捲動是把整個外殼推上去，會讓 sticky 側假紅（不是修復壞了，是考題問錯）。
  const SCROLL_AND_MEASURE = `(() => {
    const rail = document.querySelector('quire-rail');
    if (!rail) return { exists: false };
    const de = document.scrollingElement || document.documentElement;
    const measure = (el) => {
      const before = el.scrollTop;
      el.scrollTop = before + 400;
      const out = {
        exists: true, scrolled: true, moved: Math.round(el.scrollTop - before),
        railTop: Math.round(rail.getBoundingClientRect().top),
      };
      el.scrollTop = before;
      return out;
    };
    let scroller = null, kind = '';
    if (de.scrollHeight - de.clientHeight >= 420) { scroller = de; kind = 'document'; }
    else {
      let best = 0;
      for (const el of document.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (!/(auto|scroll)/.test(cs.overflowY)) continue;
        const room = el.scrollHeight - el.clientHeight;
        if (room > best) { best = room; scroller = el; }
      }
      if (scroller && best > 0) kind = 'internal';
      else scroller = null;
    }
    if (!scroller) {
      // 「文件撐高」地板只留給宣告文件滾動的頁（.m365-scroll-page：外殼 height:auto）。
      // word／sheet／slides 的外殼是固定滿高＋overflow:hidden，文件層沒有滾動語意——
      // 在那些頁程式化捲文件等於把整個外殼推上去，會讓 sticky 側假紅（考題問錯，不是
      // 修復壞了）。地板加在 shell 元素本身：sticky 的容納塊就是它，只撐
      // documentElement 而不撐容納塊時，sticky 會因「容器比元素矮」合法地不釘（實測踩過）。
      const shell = document.querySelector('.m365-shell');
      const docScrollable = shell && shell.classList.contains('m365-scroll-page');
      if (!docScrollable) {
        return { exists: true, scrolled: false, reason: 'doc-no-scroll-semantics', railTop: Math.round(rail.getBoundingClientRect().top) };
      }
      const prev = shell.style.minHeight;
      shell.style.minHeight = 'calc(100vh + 500px)';
      void de.offsetHeight;
      let out;
      if (de.scrollHeight - de.clientHeight >= 420) { out = measure(de); out.kind = 'forced'; }
      else out = { exists: true, scrolled: false, reason: 'no-scrollable', railTop: Math.round(rail.getBoundingClientRect().top) };
      shell.style.minHeight = prev;
      return out;
    }
    const out = measure(scroller);
    out.kind = kind;
    return out;
  })()`;

  async function shot(name) {
    if (!SHOTS) return;
    const file = path.join(SHOTS, `${name}.png`);
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log(`  📷 ${file}`);
  }

  console.log('='.repeat(72));
  console.log(' t_ff2e1c51 探針：應用切換欄真正釘住（桌面 sticky 滿高 dvh＋手機底部列 dvh＋safe-area）');
  console.log(` 來源指紋：${fingerprint}`);
  console.log('='.repeat(72));

  // ── A) 桌面雙視埠 ───────────────────────────────────────────────────────
  for (const [vw, vh] of [[1440, 900], [1280, 800]]) {
    for (const [label, url] of PAGES) {
      const name = `桌面 ${vw}×${vh} ${label}`;
      cdp.clearErrors();
      await navigateAndSettle(url, vw, vh, false);
      const data = await cdp.eval(READ_RAIL);
      const after = await cdp.eval(SCROLL_AND_MEASURE);
      const errs = [...cdp.consoleErrors, ...cdp.exceptions];
      if (!data.exists || !after.exists) { fail(name, '找不到 <quire-rail>'); continue; }
      const problems = [];
      if (data.position !== 'sticky' && data.position !== 'fixed') problems.push(`position=${data.position}（預期 sticky|fixed）`);
      if (data.top !== '0px') problems.push(`top=${data.top}（預期 0px）`);
      if (Math.abs(data.rect.height - data.innerHeight) > 2) problems.push(`高=${data.rect.height} ≠ innerHeight=${data.innerHeight}`);
      if (Math.abs(data.rect.width - 60) > 1) problems.push(`寬=${data.rect.width}（預期 60）`);
      if (data.flexDirection !== 'column') problems.push(`flex-direction=${data.flexDirection}（預期 column）`);
      if (data.display !== 'flex') problems.push(`display=${data.display}`);
      if (data.itemCount < 4) problems.push(`可見項目僅 ${data.itemCount} 個`);
      if (after.scrolled && Math.abs(after.railTop) > 1) problems.push(`滾動 ${after.moved}px（${after.kind}）後 railTop=${after.railTop}（釘住語意失效）`);
      if (errs.length > 0) problems.push(`console/例外 ${errs.length} 則：${errs.slice(0, 2).join(' ; ')}`);
      if (problems.length) fail(name, problems.join('｜'));
      else pass(name, `position=${data.position}、top=0、高=${data.rect.height}/innerH=${data.innerHeight}、寬=${data.rect.width}、column、滾 ${after.moved || 0}px（${after.kind || after.reason || '無可捲'}）後 railTop=${after.railTop}、0 錯誤`);
      if (vw === 1440 && (label === 'index.html' || label === 'word.html' || label === 'templates.html')) {
        await shot(`after-desktop-${label.replace('.html', '')}-1440`);
      }
    }
  }

  // ── B) 手機 390×844：hotfix 零降標＋safe-area 實證＋縮高路徑 ─────────────
  const SAFE_INSET = 34;
  for (const [label, url] of PAGES) {
    const name = `手機 390×844 ${label}`;
    cdp.clearErrors();
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: 0, right: 0 } });
    await navigateAndSettle(url, 390, 844, true);
    const base = await cdp.eval(READ_RAIL);
    const errs = [...cdp.consoleErrors, ...cdp.exceptions];
    if (!base.exists) { fail(name, '找不到 <quire-rail>'); continue; }
    const problems = [];
    const bottomGap = Math.abs(base.rect.bottom - base.innerHeight);
    if (base.position !== 'fixed') problems.push(`position=${base.position}（預期 fixed）`);
    if (bottomGap > 2) problems.push(`未錨定底部（bottom=${base.rect.bottom} vs innerHeight=${base.innerHeight}）`);
    if (base.flexDirection !== 'row') problems.push(`flex-direction=${base.flexDirection}（預期 row）`);
    if (base.rect.height <= 32 || base.rect.height >= 120) problems.push(`列高=${base.rect.height}px（預期 32..<120px）`);
    if (base.rect.width < 380) problems.push(`列寬=${base.rect.width}px（預期全寬 >=380px）`);
    if (base.itemCount < 4) problems.push(`可見項目僅 ${base.itemCount} 個`);
    if (errs.length > 0) problems.push(`console/例外 ${errs.length} 則：${errs.slice(0, 2).join(' ; ')}`);

    // safe-area 實證：注入 bottom=34px 後重載，padding-bottom 與列高各應 +34px。
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: SAFE_INSET, right: 0 } });
    await navigateAndSettle(url, 390, 844, true);
    const ins = await cdp.eval(READ_RAIL);
    const padBase = parseFloat(base.paddingBottom) || 0;
    const padIns = parseFloat(ins.paddingBottom) || 0;
    if (!(padIns >= padBase + SAFE_INSET - 1)) problems.push(`safe-area 未進列 padding（padding-bottom ${padBase}→${padIns}，應 +${SAFE_INSET}）`);
    const hDelta = ins.rect.height - base.rect.height;
    if (!(hDelta >= SAFE_INSET - 1)) problems.push(`safe-area 未進列高（高 ${base.rect.height}→${ins.rect.height}，應 +${SAFE_INSET}）`);
    if (Math.abs(ins.rect.bottom - ins.innerHeight) > 2) problems.push(`注入安全區後脫離底部錨定（bottom=${ins.rect.bottom}）`);
    if (label === 'word.html') await shot('after-mobile-word-390-safearea34');

    // 縮高路徑（鍵盤／網址列收合的機械等價）：視埠 844→600，列仍必須完整錨在底部。
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 600, deviceScaleFactor: 2, mobile: true });
    await sleep(400);
    const shrunk = await cdp.eval(READ_RAIL);
    if (!shrunk.exists) problems.push('縮高後找不到 <quire-rail>');
    else {
      const gap2 = Math.abs(shrunk.rect.bottom - shrunk.innerHeight);
      if (gap2 > 2) problems.push(`縮高 600 後未錨定（bottom=${shrunk.rect.bottom} vs innerHeight=${shrunk.innerHeight}）`);
      if (shrunk.rect.top < 0 || shrunk.rect.bottom > shrunk.innerHeight + 2) problems.push(`縮高 600 後列超出視埠 [${shrunk.rect.top},${shrunk.rect.bottom}]`);
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, left: 0, bottom: 0, right: 0 } });

    if (problems.length) fail(name, problems.join('｜'));
    else pass(name, `position=fixed、bottom=${base.rect.bottom}/${base.innerHeight}、列高=${base.rect.height}、row、注入 safe-area ${SAFE_INSET}px→padding ${padBase}→${padIns}、列高 +${hDelta}、縮高 600 仍錨底、0 錯誤`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log('='.repeat(72));
  if (failed.length === 0) {
    console.log(`rail_pin_probe：PASS（${results.length}/${results.length} 綠，0 紅）`);
    process.exit(0);
  } else {
    console.log(`rail_pin_probe：FAIL（${failed.length}/${results.length} 紅）`);
    process.exit(1);
  }
} catch (err) {
  console.error(`❌ rail_pin_probe 執行例外：${err?.stack || err}`);
  process.exit(1);
}
