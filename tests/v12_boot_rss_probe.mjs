/**
 * v12_boot_rss_probe.mjs — 開機載入面記憶體 A/B 量測（t_00bdaf2b）
 *
 * 存在理由：V12④ 裁決查明 v12 樹在 4G cgroup 下 u6 DPR=2 重載期 renderer OOM-crash，
 * RSS **穩定態**與 main 逐輪相同＝無洩漏，紅因是**開機即載入** template-registry
 * ＋components＋embed 橋的**載入瞬時峰值**。要把這件事變成可治理的數字，需要一支
 * 只量測、不改樹、可對任意兩棵根目錄做 A/B 的探針：本檔即是。
 *
 * 量什麼（每輪冷載入，取「載入期間的最大值」而非結束值——峰值會回落，結束值看不出事）：
 *   1) **OS 層整棵 Chrome 程序樹 RSS 峰值減去載入前基線（ΔRSS）**＝主判據。這是真正
 *      會 OOM 的數字（wasm 編譯緩衝、柵格化、字型資料全在 JS heap 之外），也是
 *      4G cgroup 下 u6 DPR=2 崩解時被推爆的那個數。
 *   2) JS heap 峰值：CDP `Runtime.getHeapUsage`（精確）＋頁內 `performance.memory`
 *      （旁證）。卡面點名的 CDP `Performance.getMetrics` 本機**照樣呼叫**，但本機
 *      Chrome 158.0.8127.36 實測：導覽後回空清單（見下「量具實錄」），故它只能當
 *      旁證印出，判據由 (1) 承擔——換工具不 hide 事實，實錄入檔。
 *   3) 開機實際抓取的 **.js 模組數與位元組數**（Network.requestWillBeSent）：這是
 *      「載入面減重」最直接的機械證據——延遲載入生效與否，模組清單不會騙人。
 *
 * 量具實錄（為什麼主判據是 OS RSS，不是 CDP Performance.getMetrics）：
 *   本機 Chrome 158.0.8127.36 下 `Performance.enable` 呼叫回成功，但導覽**之後**
 *   `Performance.getMetrics` 恆回 `metrics: []`（about:blank 階段有值、一導覽就空；
 *   導覽後再 re-enable 也救不回來）——實測腳本見 t_00bdaf2b 卡面證據。若把 0 當成
 *   「峰值 0kB」報出來，就是一張永遠綠的假考卷，所以本探針把它降為旁證、把 OS RSS
 *   升為主判據，並把 CDP 回空這件事印進證據檔（不靜默降標）。
 *
 * 方法學（三個會造假的坑，逐條堵）：
 *   · 每輪**全新 Chrome 進程＋全新 temp profile**＝真冷載入（沿用同/profile 會命中
 *     HTTP 快取與已編譯 wasm，峰值被低估到看不出差異）。
 *   · 兩臂**交錯執行**（A B A B A B）而非先跑完 A 再跑完 B：機器溫漂（散熱、其他
 *     記憶體回收）會整段平移數字，交錯後漂移對兩臂均等，中位數才可比。
 *   · **載入前先取基線、峰值減基線**：Chrome 自己的常駐成本（browser＋webui renderer
 *     各 ~100MB）混在總 RSS 裡，直接比總數會讓 1% 的真實差異淹死在數百 MB 常項中；
 *     同輪基線相減後剩下的才是「這個頁面吃掉的記憶體」。
 *   · Chrome 一律帶 `--disable-extensions`＋`--renderer-process-limit=1`：實錄未關
 *     擴充時另有 6~8 個擴充 renderer 進程混進加總（峰值憑空多 500MB＋，且逐輪抖動），
 *     那是環境雜訊不是頁面成本。
 *   · DPR=2 用 Emulation.setDeviceMetricsOverride（比照 u6），並把 deviceScaleFactor
 *     印進證據——DPR 是這個缺陷的點火開關，不記等於不能複現。
 *
 * 誠實紀律：本探針絕不為綠而放寬斷言。斷言只有三條，全部可驗證：
 *   M1 樣本真取到（renderer 進程找到、取樣次數達標），取不到＝紅（不印「無法量測」綠燈）
 *   M2 每臂峰值 RSS 與基線上限比較：後者若比前者高超過容差＝紅（回歸守門）
 *   M3 開機模組清單逐臂印出，A/B 差值入檔（供人判讀，不靠自己閏綠）
 *
 * env：V12_RSS_ARMS（格式 `標籤=路徑,標籤=路徑`，兩臂皆必填；路徑＝被 serve 的根）
 *      V12_RSS_PAGES（逗號分隔，預設 word.html）
 *      V12_RSS_RUNS（每臂每頁輪數，預設 3）、V12_RSS_DPR（預設 2）
 *      V12_RSS_CEILING_KB（M2 上限，renderer 峰值 RSS kB；未設＝M2 免判並印原因）
 *      V12_RSS_CEILING_TOLERANCE（百分比容差，預設 15）
 *      V12_RSS_HTTP_PORT／V12_RSS_CDP_PORT／CHROME_BIN／V12_RSS_OUT（證據目錄）
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const OUT_DIR = process.env.V12_RSS_OUT || '/tmp/v12-boot-rss';
const RUNS = Number(process.env.V12_RSS_RUNS || 3);
const DPR = Number(process.env.V12_RSS_DPR || 2);
const PAGES = String(process.env.V12_RSS_PAGES || 'word.html').split(',').map((s) => s.trim()).filter(Boolean);
const TOLERANCE = Number(process.env.V12_RSS_CEILING_TOLERANCE || 15) / 100;
/**
 * M4 登記值：開機實際抓取的 .js **位元組**上限（確定性判據，CI 阻斷用）。
 * 本樹實測 534,760 bytes（11 支）；登記 600,000＝留 ~12% 餘裕給開機檔的正常增長，
 * 「哪個延遲模組被改回同步」由下方 BOOT_SYNC_BANNED 逐檔精確擋（最小那隻才 6.5kB，
 * 靠位元組總量擋不住，故兩者分工：位元組=粗帽、黑名單=精鎖）。
 * 登記值寫在源碼（同其他探針把閾值寫死的做法）：這樣 CI 零 env 也能跑，且「上限」
 * 是**可審查的單一真值源**，不會因為 CI 忘了 export 就退化成永遠綠。env 仍可覆寫
 * （做 A/B 或調高時用），覆寫成非正數視為缺件＝照紅。
 */
const BOOT_BYTES_CEILING_REGISTERED = 600000;
const BOOT_BYTES_CEILING_RAW = process.env.V12_RSS_BOOT_BYTES_CEILING
  ? Number(process.env.V12_RSS_BOOT_BYTES_CEILING) : BOOT_BYTES_CEILING_REGISTERED;
const BOOT_BYTES_CEILING = Number.isFinite(BOOT_BYTES_CEILING_RAW) && BOOT_BYTES_CEILING_RAW > 0
  ? BOOT_BYTES_CEILING_RAW : null;
/**
 * M2 的 ΔRSS 上限同理寫成登記值（本機實測 21.5 萬 kB，登記 90 萬＝餘裕 ~4 倍，
 * 只擋「整棵模組圖又被拖回來」這種量級的回歸，不擋雜訊）。env 覆寫成非正數＝缺件照紅。
 */
const CEILING_REGISTERED_KB = 900000;
const CEILING_RAW = process.env.V12_RSS_CEILING_KB ? Number(process.env.V12_RSS_CEILING_KB) : CEILING_REGISTERED_KB;
const CEILING_KB = Number.isFinite(CEILING_RAW) && CEILING_RAW > 0 ? CEILING_RAW : null;
/**
 * 這些模組出現在開機模組圖＝延遲載入被回退（t_00bdaf2b 的減重就是為了它們）。
 *
 * **按頁面分別登記**，不是一張全頁共用的黑名單。理由（本卡三頁實測踩出來的）：
 * `ui-dialog.js` 在 word／slides 是經 components/index.js 桶檔被動拖進來的（＝本卡
 * 要移出的），但在 sheet.html 是 `qsheet-ui.js` **直接** import 的真實開機相依
 * （S9-F 自訂對話框：promptText／confirmAction／alertNotice 共 11 處呼叫點）。
 * 拿同一張表套三頁，就會出現「sheet 開機載入它 ⇒ 紅」這種**與本卡無關的既有事實**
 * 被當成回歸——那種紅不是牙，是假紅；假紅的結局一定是有人把它整條拿掉。
 * 判準口徑：某模組只在「桶檔轉手」的路上出現時才准封；頁面自己直接 import 且
 * 真的在開機用的，屬於該頁的既有契約，不在本卡範圍。
 */
const BOOT_SYNC_BANNED_CORE = [
  /\/js\/template-registry\.js$/,
  /\/js\/components\/quire-template-gallery\.js$/,
  /\/js\/components\/quire-embed-bridge\.js$/,
  /\/js\/components\/quire-storage-bar\.js$/,
  /\/js\/components\/quire-embed\.js$/,
];
const BOOT_SYNC_BANNED_BY_PAGE = {
  'word.html': [...BOOT_SYNC_BANNED_CORE, /\/js\/ui-dialog\.js$/],
  'slides.html': [...BOOT_SYNC_BANNED_CORE, /\/js\/ui-dialog\.js$/],
  // sheet：ui-dialog.js 屬本頁直接 import 的真實開機相依（見上），故不列入。
  'sheet.html': BOOT_SYNC_BANNED_CORE,
};
/** 未列出的頁面（含單臂態量自訂頁）退核心清單——退的是「少封一條」，不退成全封。 */
function bannedForPage(page) {
  return BOOT_SYNC_BANNED_BY_PAGE[page] || BOOT_SYNC_BANNED_CORE;
}
const SAMPLE_MS = 20;
const SETTLE_MS = 1800;

function parseArms(raw) {
  // 用「最後一個 =」切分：Windows 風格路徑與含 = 的路徑都不是本倉場景，但多一層
  // 保險不花錢，切錯的代價是量到錯的樹（假綠／假紅），值得防。
  const parts = String(raw || '').split(',').map((s) => s.trim()).filter(Boolean);
  const arms = parts.length === 0
    // 單臂態（CI 用）：未給 V12_RSS_ARMS 時量**本樹**，判據改由 M2 上限＋M4 載入面
    // 封頂承擔（兩者皆為登記值，缺件即紅，不靠「未設定」冒充通過）。
    ? [{ label: 'self', root: ROOT }]
    : parts.map((pair) => {
      const i = pair.lastIndexOf('=');
      if (i < 1) throw new Error(`V12_RSS_ARMS 格式錯誤（需 標籤=路徑）：${pair}`);
      return { label: pair.slice(0, i).trim(), root: path.resolve(pair.slice(i + 1).trim()) };
    });
  // 前置條件對**每一臂**都核（含單臂態的本樹）：缺 word.html 或缺引擎產物時，
  // 量到的峰值沒有意義（引擎 404 會讓整個 ES 圖解析失敗，峰值變成另一回事），
  // 必須在此紅燈點名，而不是讓它變成一個很低很「綠」的數字。
  for (const a of arms) {
    if (!fs.existsSync(path.join(a.root, 'word.html'))) {
      throw new Error(`臂「${a.label}」根目錄缺 word.html：${a.root}`);
    }
    if (!fs.existsSync(path.join(a.root, 'vendor/pkg/quire_web_bg.wasm'))) {
      throw new Error(`臂「${a.label}」缺 vendor/pkg 引擎產物（會導整個 ES 圖 404，量到的峰值無意義）：${a.root}`);
    }
  }
  return arms;
}

async function portFree(p) {
  return new Promise((res) => {
    const srv = net.createServer();
    srv.once('error', () => res(false));
    srv.once('listening', () => srv.close(() => res(true)));
    srv.listen(p, '127.0.0.1');
  });
}
async function pickPort(start) {
  for (let p = start; p < start + 80; p += 10) if (await portFree(p)) return p;
  throw new Error(`找不到可用埠（從 ${start} 起）`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT_DIR, { recursive: true });

const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };

// ─────────────────────────────────────────── /proc 取 RSS（OS 層，不經 CDP）
function readStatusKb(pid) {
  try {
    const txt = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const vmRss = /^VmRSS:\s+(\d+) kB$/m.exec(txt);
    const vmPeak = /^VmPeak:\s+(\d+) kB$/m.exec(txt);
    return {
      rssKb: vmRss ? Number(vmRss[1]) : 0,
      peakKb: vmPeak ? Number(vmPeak[1]) : 0,
    };
  } catch {
    return { rssKb: 0, peakKb: 0 };
  }
}
function childPids(ppid) {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync('/proc'); } catch { return out; }
  for (const d of dirs) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      // comm 可含空白與括號：PPid 是第 4 欄，先拿最後一個 ) 之後的部分再切欄。
      const tail = st.slice(st.lastIndexOf(')') + 1).trim().split(/\s+/);
      if (Number(tail[1]) === ppid) out.push(Number(d));
    } catch { /* 進程已消失 */ }
  }
  return out;
}
function descendants(rootPid, depth = 0) {
  if (depth > 4) return [];
  const kids = childPids(rootPid);
  return kids.concat(...kids.map((k) => descendants(k, depth + 1)));
}
/** 取本 Chrome 實例全部子進程的 RSS 分解；renderer＝cmdline 帶 --type=renderer 者。 */
function treeRss(rootPid) {
  let rendererKb = 0;
  let otherKb = 0;
  let rendererCount = 0;
  const self = readStatusKb(rootPid).rssKb;
  for (const pid of descendants(rootPid)) {
    let cmdline = '';
    try { cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' '); } catch { continue; }
    const kb = readStatusKb(pid).rssKb;
    if (/--type=renderer/.test(cmdline)) { rendererKb += kb; rendererCount += 1; }
    else otherKb += kb;
  }
  return { rendererKb, rendererCount, otherKb: otherKb + self, totalKb: rendererKb + otherKb + self };
}

// ─────────────────────────────────────────── CDP 骨架（每輪一個全新 Chrome）
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.requests = [];
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) {
        this.pending.get(d.id)(d);
        this.pending.delete(d.id);
        return;
      }
      if (d.method === 'Network.requestWillBeSent' && d.params && d.params.request) {
        this.requests.push({ url: d.params.request.url, type: d.params.type || '' });
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => {
        if (this.pending.has(i)) {
          this.pending.delete(i);
          reject(new Error(`CDP 逾時: ${method}`));
        }
      }, 30000);
    });
  }
}

/**
 * 連到**同一個 page target 的兩條 session**：
 *   driver＝導覽／evaluate／Network 事件；sampler＝Performance.getMetrics 高頻取樣。
 * 為何要兩條：同一條 WS 上取樣請求會排在 Page.navigate 之後，載入期的取樣會被吃掉
 * ——正好丟掉我們要的峰值（實測單條時取樣數掉到個位數）。
 * 為何不另開 target：Target.createTarget 只回 targetId（無 webSocketDebuggerUrl），
 * 用它拼 session 是假綠來源（smoke run 實測 crash），改用 /json/list 取 page target。
 */
async function attachPair(port) {
  const http = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 45; i++) {
    await sleep(400);
    try {
      const list = await (await fetch(`${http}/json/list`)).json();
      const page = list.find((x) => x.type === 'page');
      if (!page || !page.webSocketDebuggerUrl) continue;
      const open = async () => {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        return await new Promise((resolve, reject) => {
          ws.addEventListener('open', () => resolve(new CDP(ws)));
          ws.addEventListener('error', () => reject(new Error('WS fail')));
          setTimeout(() => reject(new Error('WS timeout')), 4000);
        });
      };
      const driver = await open();
      const sampler = await open();
      return { driver, sampler };
    } catch { /* Chrome 尚未就緒 */ }
  }
  throw new Error(`起不了 headless Chrome（CDP 端口 ${port}）`);
}

/**
 * 一輪量測：全新 Chrome＋全新 profile → DPR=2 → 載入 page → 全程取樣。
 * 主判據＝**整棵程序樹 RSS 峰值 − 載入前基線**（ΔRSS）：Chrome 自身常駐成本
 * （browser＋webui renderer 各 ~100MB）在同輪內是常項，減掉後才是這個頁面的載入成本；
 * 絕對峰值也一併入檔，因為 cgroup 上限比的是絕對值（容器內全程序加總）。
 */
async function measureOnce(arm, page, base, cdpPort) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v12-rss-'));
  const chromeChild = spawn(CHROME, [
    '--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${cdpPort}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage',
    '--renderer-process-limit=1',
    // 擴充 renderer 會憑空加 500MB＋且逐輪抖動（實錄），不是頁面成本 ⇒ 一律關掉。
    '--disable-extensions', '--disable-component-extensions-with-background-pages',
    '--disable-background-networking', '--disable-sync', '--disable-default-apps',
    '--disable-search-engine-choice-screen', '--no-service-autorun', '--metrics-recording-only',
    'about:blank',
  ], { stdio: 'ignore' });
  let pair = null;
  try {
    pair = await attachPair(cdpPort);
    const { driver, sampler } = pair;
    await driver.send('Page.enable');
    await driver.send('Network.enable');
    await driver.send('Runtime.enable');
    await sampler.send('Performance.enable');
    await driver.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 900, deviceScaleFactor: DPR, mobile: false,
    });
    // 等 Chrome 自身穩定（啟動峰值回落）再取基線，否則基線含啟動雜訊、ΔRSS 會被低估。
    await sleep(1200);
    const baseline = treeRss(chromeChild.pid);

    const url = `${base}/${page}?v12rss=${Date.now().toString(36)}`;
    const samples = [];
    let stop = false;
    let perfMetricsEmpty = false;
    const poller = (async () => {
      while (!stop) {
        const [heap, metrics, rss] = await Promise.all([
          sampler.send('Runtime.getHeapUsage').catch(() => null),
          sampler.send('Performance.getMetrics').catch(() => null),
          Promise.resolve(treeRss(chromeChild.pid)),
        ]);
        const pm = {};
        for (const it of (metrics && metrics.metrics) || []) pm[it.name] = it.value;
        if (pm.JSHeapUsedSize === undefined) perfMetricsEmpty = true;
        samples.push({
          t: Date.now(),
          // JS heap：主用 CDP Runtime.getHeapUsage（實測可用、給精確位元組）
          heapKb: Math.round(((heap && heap.result && heap.result.usedSize) || 0) / 1024),
          heapTotalKb: Math.round(((heap && heap.result && heap.result.totalSize) || 0) / 1024),
          embedderKb: Math.round(((heap && heap.result && heap.result.embedderHeapUsedSize) || 0) / 1024),
          // 旁證：卡面點名的 Performance.getMetrics（本機導覽後恆空，照樣取、照樣入檔）
          cdpHeapKb: Math.round((pm.JSHeapUsedSize || 0) / 1024),
          nodes: pm.Nodes ?? 0,
          ...rss,
        });
        await sleep(SAMPLE_MS);
      }
    })();

    const t0 = Date.now();
    await driver.send('Page.navigate', { url });
    for (let i = 0; i < 120; i++) {
      const rs = await driver.send('Runtime.evaluate', {
        expression: 'document.readyState', returnByValue: true,
      }).catch(() => null);
      if (rs && rs.result && rs.result.result && rs.result.result.value === 'complete') break;
      await sleep(100);
    }
    await sleep(SETTLE_MS);
    stop = true;
    await poller.catch(() => {});

    const modules = [];
    const seen = new Set();
    for (const r of driver.requests) {
      let p;
      try { p = new URL(r.url).pathname; } catch { continue; }
      if (!p.endsWith('.js') && !p.endsWith('.mjs') && !p.endsWith('.wasm')) continue;
      if (seen.has(p)) continue;
      seen.add(p);
      modules.push(p);
    }
    const bytesOf = (files) => files.reduce((sum, p) => {
      const f = path.join(arm.root, p.replace(/^\//, ''));
      try { return sum + fs.statSync(f).size; } catch { return sum; }
    }, 0);
    const jsFiles = modules.filter((p) => /\.m?js$/.test(p));
    const peak = samples.reduce((a, s) => ({
      heapKb: Math.max(a.heapKb, s.heapKb),
      heapTotalKb: Math.max(a.heapTotalKb, s.heapTotalKb),
      embedderKb: Math.max(a.embedderKb, s.embedderKb),
      cdpHeapKb: Math.max(a.cdpHeapKb, s.cdpHeapKb),
      rendererKb: Math.max(a.rendererKb, s.rendererKb),
      totalKb: Math.max(a.totalKb, s.totalKb),
      nodes: Math.max(a.nodes, s.nodes),
    }), { heapKb: 0, heapTotalKb: 0, embedderKb: 0, cdpHeapKb: 0, rendererKb: 0, totalKb: 0, nodes: 0 });
    const last = samples[samples.length - 1] || { rendererKb: 0, totalKb: 0 };

    return {
      arm: arm.label,
      page,
      dpr: DPR,
      elapsedMs: Date.now() - t0,
      samples: samples.length,
      // 基線（載入前程序樹常駐）與峰值；ΔRSS＝峰值−基線＝這個頁面真正的載入成本
      baselineTreeKb: baseline.totalKb,
      baselineRendererKb: baseline.rendererKb,
      peak,
      deltaTreeKb: peak.totalKb - baseline.totalKb,
      deltaRendererKb: peak.rendererKb - baseline.rendererKb,
      settled: { rendererKb: last.rendererKb || 0, totalKb: last.totalKb || 0 },
      cdpPerformanceMetricsEmpty: perfMetricsEmpty,
      bootModules: modules,
      bootJsBytes: bytesOf(jsFiles),
      bootJsCount: jsFiles.length,
      profileDir,
    };
  } finally {
    for (const c of [pair && pair.driver, pair && pair.sampler]) {
      try { c && c.ws.close(); } catch { /* 已關 */ }
    }
    chromeChild.kill();
    // 不刪 profile：留給人工覆核（temp 目錄由作業系統收，本探針不做 rm -rf）
  }
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};

// ─────────────────────────────────────────── 主流程
const summary = { dpr: DPR, runsPerArm: RUNS, pages: PAGES, arms: [], rounds: [] };
const servers = [];
let cdpSeq = Number(process.env.V12_RSS_CDP_PORT || 9471);
try {
  const arms = parseArms(process.env.V12_RSS_ARMS);
  console.log('\n=== v12 開機載入面 RSS A/B 量測 ===');
  for (const [i, arm] of arms.entries()) {
    // 兩臂各起一個站：起點依臂序推，避免「第二臂 pickPort 時第一臂尚未 bind」而撞同一埠
    const port = Number(process.env.V12_RSS_HTTP_PORT || await pickPort(8971 + i * 13));
    const srv = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: arm.root, stdio: 'ignore' });
    servers.push(srv);
    await sleep(700);
    arm.base = `http://127.0.0.1:${port}`;
    console.log(`  · 臂「${arm.label}」root=${arm.root} 站點=${arm.base}`);
  }
  if (!fs.existsSync(CHROME)) {
    fail('M0 Chrome 可用', `找不到 ${CHROME}（查 CHROME_BIN）——量不到就是紅，不得當通過`);
    throw new Error('no chrome');
  }

  // 交錯執行：外層輪次、內層臂，讓機器溫漂對兩臂均等（先跑完 A 再跑 B 會把漂移算進差值）。
  for (let round = 0; round < RUNS; round++) {
    for (const arm of arms) {
      for (const page of PAGES) {
        const cdpPort = cdpSeq++;
        const r = await measureOnce(arm, page, arm.base, cdpPort);
        summary.rounds.push({ ...r, profileDir: undefined });
        console.log(`  · 第${round + 1}輪 ${arm.label} ${page}：ΔRSS=${r.deltaTreeKb}kB（峰值${r.peak.totalKb}kB−基線${r.baselineTreeKb}kB）｜renderer峰值=${r.peak.rendererKb}kB`
          + `｜JS heap峰值=${r.peak.heapKb}kB（CDP Performance=${r.peak.cdpHeapKb}kB）｜穩定態整樹=${r.settled.totalKb}kB`
          + `｜開機 .js=${r.bootJsCount} 支/${r.bootJsBytes} bytes｜取樣=${r.samples}`);
        await sleep(500);
      }
    }
  }

  for (const arm of arms) {
    for (const page of PAGES) {
      const rs = summary.rounds.filter((r) => r.arm === arm.label && r.page === page);
      summary.arms.push({
        arm: arm.label,
        page,
        runs: rs.length,
        // 主判據：ΔRSS（峰值−載入前基線）——同輪常項相減，剩下的才是這個頁面的載入成本
        medianDeltaTreeKb: median(rs.map((r) => r.deltaTreeKb)),
        medianDeltaRendererKb: median(rs.map((r) => r.deltaRendererKb)),
        // 絕對值：cgroup 上限比的是絕對峰值（容器內全程序加總），兩者都要留
        medianTreePeakKb: median(rs.map((r) => r.peak.totalKb)),
        medianRendererPeakKb: median(rs.map((r) => r.peak.rendererKb)),
        medianBaselineTreeKb: median(rs.map((r) => r.baselineTreeKb)),
        medianHeapPeakKb: median(rs.map((r) => r.peak.heapKb)),
        medianCdpHeapPeakKb: median(rs.map((r) => r.peak.cdpHeapKb)),
        cdpPerformanceMetricsEmpty: rs.every((r) => r.cdpPerformanceMetricsEmpty),
        medianSettledTreeKb: median(rs.map((r) => r.settled.totalKb)),
        medianBootJsCount: median(rs.map((r) => r.bootJsCount)),
        medianBootJsBytes: median(rs.map((r) => r.bootJsBytes)),
        samplesPerRun: rs.map((r) => r.samples),
        bootModules: rs[0] ? rs[0].bootModules : [],
      });
    }
  }

  // ── M1：樣本真取到（找不到 renderer 或取樣太少＝量測失效，必須紅而非「無法判定」）──
  const weak = [];
  for (const a of summary.arms) {
    const minSamples = Math.min(...a.samplesPerRun);
    if (a.medianRendererPeakKb <= 0 || a.medianTreePeakKb <= a.medianRendererPeakKb) {
      weak.push(`${a.arm}/${a.page} 未抓到 renderer 進程（renderer=${a.medianRendererPeakKb}kB）`);
    }
    if (a.medianDeltaTreeKb <= 0) weak.push(`${a.arm}/${a.page} ΔRSS=${a.medianDeltaTreeKb}kB（未量到載入增量＝量具失效）`);
    if (a.medianHeapPeakKb <= 0) weak.push(`${a.arm}/${a.page} JS heap 峰值=0（Runtime.getHeapUsage 失效）`);
    if (minSamples < 20) weak.push(`${a.arm}/${a.page} 取樣僅 ${minSamples} 次（峰值不可信）`);
  }
  if (weak.length) fail('M1 量測真執行（renderer 進程、ΔRSS 與取樣數達標）', weak.join('；'));
  else pass('M1 量測真執行（renderer 進程、ΔRSS 與取樣數達標）',
    summary.arms.map((a) => `${a.arm}/${a.page} 取樣≥${Math.min(...a.samplesPerRun)} 次、ΔRSS ${a.medianDeltaTreeKb}kB`).join('｜'));

  // ── M1b：量具誠實燈（卡面點名的 CDP Performance.getMetrics 若回空，必須點名而非靜默）──
  if (summary.arms.every((a) => a.cdpPerformanceMetricsEmpty)) {
    pass('M1b CDP Performance.getMetrics 可用性（量具實錄，不靜默降標）',
      `本機 Chrome 導覽後恆回空清單（實錄：Runtime.getHeapUsage ${summary.arms[0].medianHeapPeakKb}kB 可用，`
      + '故判據改由 OS ΔRSS＋getHeapUsage 承擔，CDP 值照樣取樣入檔）');
  } else {
    pass('M1b CDP Performance.getMetrics 可用性（量具實錄，不靜默降標）',
      summary.arms.map((a) => `${a.arm} CDP heap 峰值=${a.medianCdpHeapPeakKb}kB`).join('｜'));
  }

  // ── M2：回歸守門（ΔRSS 不得高於登記上限）──
  if (CEILING_KB === null) {
    fail('M2 開機 ΔRSS 不劣於登記上限', '未設 V12_RSS_CEILING_KB——上限缺件時本燈照紅，不得以「未設定」冒充通過');
  } else {
    const over = [];
    for (const a of summary.arms) {
      const cap = Math.round(CEILING_KB * (1 + TOLERANCE));
      if (a.medianDeltaTreeKb > cap) over.push(`${a.arm}/${a.page} ΔRSS ${a.medianDeltaTreeKb}kB > 容差上限 ${cap}kB（基線 ${CEILING_KB}kB＋${Math.round(TOLERANCE * 100)}%）`);
    }
    if (over.length) fail('M2 開機 ΔRSS 不劣於登記上限', over.join('；'));
    else pass('M2 開機 ΔRSS 不劣於登記上限', `上限 ${CEILING_KB}kB＋容差 ${Math.round(TOLERANCE * 100)}%｜實測 ${summary.arms.map((a) => `${a.arm}=${a.medianDeltaTreeKb}kB`).join('｜')}`);
  }

  // ── M4：開機載入面**位元組**封頂（確定性閘門，CI 用）──
  // 為什麼另外要有這一盞：ΔRSS 是真實但**有噪聲**的判據（本倉實錄單輪離群可達
  // +40MB），拿它當 CI 阻斷閘門會訓練大家無視紅燈。開機實際抓取的 .js 位元組數是
  // **確定性**的——同一棵樹每次都一樣，延遲載入被改回同步承載時它立刻跳上去。
  // 所以：RSS 負責證明「減重有效」（M3，報數入檔供人判讀），本盞負責擋「減重被回退」。
  // 上限是**登記值**：缺件即紅，不得以「未設定」冒充通過（同 M2 紀律）。
  if (BOOT_BYTES_CEILING === null) {
    fail('M4 開機載入面位元組封頂', '未設 V12_RSS_BOOT_BYTES_CEILING——登記值缺件時本燈照紅，不得以「未設定」冒充通過');
  } else {
    // 判準對象＝**候選臂**（改後樹）。兩臂態的第一臂依本探針自己的 A/B 慣例（見 M3：
    // arms[0]=改前、arms[1]=改後）是**改前參考樹**，它的存在理由就是證明改前的載入面，
    // 拿登記上限去封它會讓 A/B 模式永遠 rc=1——那等於自己把量具判死，之後一定會有人
    // 靠 env 調高上限把它混綠（正是本倉點名的降標路徑）。故：第一臂免封但**照報數**，
    // 其餘臂（含單臂態的唯一臂 self）照封。鑑別力實錄：把改前樹當成第二臂喂進來，
    // 本燈照紅（見 docs/ 卡面實錄），牙還在，只是咬的是該咬的那一臂。
    const armLabels = [...new Set(summary.arms.map((a) => a.arm))];
    const baselineLabel = armLabels[0];
    const gated = armLabels.length > 1
      ? summary.arms.filter((a) => a.arm !== baselineLabel)
      : summary.arms;
    const over = [];
    const syncHeavy = [];
    for (const a of gated) {
      if (a.medianBootJsBytes > BOOT_BYTES_CEILING) {
        over.push(`${a.arm}/${a.page} 開機 .js ${a.medianBootJsBytes} bytes > 登記上限 ${BOOT_BYTES_CEILING} bytes（+${Math.round(TOLERANCE * 100)}% 容差已含於登記值）`);
      }
      const back = (a.bootModules || []).filter((m) => bannedForPage(a.page).some((re) => re.test(m)));
      if (back.length) syncHeavy.push(`${a.arm}/${a.page} 又回到開機同步承載：${back.join('、')}`);
    }
    if (over.length || syncHeavy.length) fail('M4 開機載入面位元組封頂＋延遲模組不得回退同步', [...over, ...syncHeavy].join('；'));
    else pass('M4 開機載入面位元組封頂＋延遲模組不得回退同步',
      `候選臂開機 .js ${gated.map((a) => `${a.arm}=${a.medianBootJsBytes} bytes/${a.medianBootJsCount} 支`).join('｜')}`
      + `｜登記上限 ${BOOT_BYTES_CEILING} bytes｜template-registry／gallery／embed 橋／storage 列／ui-dialog 皆不在開機模組圖`
      + (armLabels.length > 1 ? `｜第一臂「${baselineLabel}」為改前參考樹，免封照報：${summary.arms.filter((a) => a.arm === baselineLabel).map((a) => `${a.arm}=${a.medianBootJsBytes} bytes`).join('｜')}` : ''));
  }

  // ── M3：A/B 差值入檔（只報數，不替人下判斷）──
  // **逐頁配對**，不照 summary.arms 的索引取「第 0／第 1 筆」。arms 是「臂×頁」展開的
  // 二層迴圈產物（A/word, A/sheet, A/slides, B/word, ...），照索引配會把 A/word 對上
  // A/sheet —— 兩頁的峰值本來就差 3 倍，那張差值表是純垃圾（多頁實測實錄被抓到）。
  const armLabels = [...new Set(summary.arms.map((a) => a.arm))];
  const baselineLabel = armLabels[0];
  const candidateLabel = armLabels[1];
  if (!candidateLabel) {
    const self = summary.arms[0];
    pass('M3 開機載入面 A/B 差值（僅報數，判定權在人）',
      `單臂態（未給 V12_RSS_ARMS）：本樹 ${self.medianBootJsCount} 支／${self.medianBootJsBytes} bytes、ΔRSS ${self.medianDeltaTreeKb}kB 已入檔；`
      + 'A/B 對比由改前／改後兩臂態執行，本燈在單臂態不宣稱差值');
  } else {
    const pages = [...new Set(summary.arms.map((a) => a.page))];
    const perPage = [];
    const broken = [];
    for (const page of pages) {
      const first = summary.arms.find((a) => a.arm === baselineLabel && a.page === page);
      const second = summary.arms.find((a) => a.arm === candidateLabel && a.page === page);
      if (!first || !second) { broken.push(`${page}（缺 ${first ? '' : baselineLabel}${first ? '' : '／'}${second ? '' : candidateLabel} 臂資料）`); continue; }
      const dDelta = second.medianDeltaTreeKb - first.medianDeltaTreeKb;
      const dPeak = second.medianTreePeakKb - first.medianTreePeakKb;
      const dHeap = second.medianHeapPeakKb - first.medianHeapPeakKb;
      const dMod = second.medianBootJsCount - first.medianBootJsCount;
      const dBytes = second.medianBootJsBytes - first.medianBootJsBytes;
      const pct = first.medianDeltaTreeKb ? ((dDelta / first.medianDeltaTreeKb) * 100).toFixed(1) : 'n/a';
      const onlyB = second.bootModules.filter((m) => !first.bootModules.includes(m));
      const onlyA = first.bootModules.filter((m) => !second.bootModules.includes(m));
      const entry = {
        page,
        deltaTreeKb: dDelta, deltaTreePct: Number(pct),
        treePeakKb: dPeak, heapPeakKb: dHeap,
        bootJsCount: dMod, bootJsBytes: dBytes,
        modulesOnlyInB: onlyB, modulesOnlyInA: onlyA,
      };
      perPage.push(entry);
      console.log(`  · ${page}：ΔRSS ${first.medianDeltaTreeKb}→${second.medianDeltaTreeKb}kB（${dDelta >= 0 ? '+' : ''}${dDelta}kB，${pct}%）`
        + `｜絕對峰值 ${dPeak >= 0 ? '+' : ''}${dPeak}kB｜JS heap峰值 ${dHeap >= 0 ? '+' : ''}${dHeap}kB`
        + `｜開機 .js ${first.medianBootJsCount}→${second.medianBootJsCount} 支（${dBytes >= 0 ? '+' : ''}${dBytes} bytes）`);
      console.log(`      僅 ${baselineLabel} 臂載入：${onlyA.length ? onlyA.join(' ') : '無'}`);
      console.log(`      僅 ${candidateLabel} 臂載入：${onlyB.length ? onlyB.join(' ') : '無'}`);
    }
    summary.delta = perPage.length === 1 ? perPage[0] : { pages: perPage };
    if (broken.length) fail('M3 開機載入面 A/B 差值（僅報數，判定權在人）', `有頁面湊不到兩臂：${broken.join('；')}`);
    else pass('M3 開機載入面 A/B 差值（僅報數，判定權在人）',
      perPage.map((e) => `${e.page} ΔRSS ${e.deltaTreeKb >= 0 ? '+' : ''}${e.deltaTreeKb}kB（${e.deltaTreePct}%）`
        + `｜開機 .js ${e.bootJsCount >= 0 ? '+' : ''}${e.bootJsCount} 支／${e.bootJsBytes} bytes`).join('｜'));
  }
} catch (e) {
  const msg = String((e && e.message) || e);
  if (!/no chrome/.test(msg)) fail('探針執行緒例外', msg.slice(0, 400));
}

fs.writeFileSync(path.join(OUT_DIR, 'evidence-boot-rss.json'), JSON.stringify({ lights: results, summary }, null, 2));
const red = results.filter((r) => !r.ok).length;
console.log(`\n=== v12 boot rss probe: ${results.length - red}/${results.length} 綠｜證據 ${OUT_DIR}/evidence-boot-rss.json ===`);
for (const s of servers) s.kill();
process.exit(red ? 1 : 0);
