// 編輯器外殼的引擎 wasm 資產取得管線（自 quire-www 的 fetch-wasm.mjs 同形改寫）
// 目的：本倉嚴禁直接提交引擎二進位；wasm 產物在 build／啟動前由本腳本取得。
//
// 取得順序（降級鏈）：
//   1) GitHub release 下載（URL 模板見 engine.assets.json），sha256 必須與清單相符；
//      相符才以原子 rename 寫入 vendor/pkg/。
//   2) release 下載失敗 → 降級：自環境變數 QUIRE_ENGINE_PKG 指向的本機引擎
//      shells/web/pkg/ 複製，並列印醒目警告「使用本機建置，非 release」；
//      sha256 仍需與清單相符，不符視同清單過期，直接失敗。CI 環境嚴禁設定
//      QUIRE_ENGINE_PKG（設了直接失敗退出）。
//   3) 兩者皆失敗 → 僅本機互動開發模式寫入 vendor/pkg/MISSING-ASSETS.md 並以 0 退出；
//      CI（CI/GITHUB_ACTIONS）或 --strict 模式一律非零退出（process.exit(1)）。
//
// 用法：node scripts/fetch-wasm.mjs [--strict]（npm run fetch:wasm；亦由 prestart 自動呼叫）

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const MANIFEST_PATH = join(ROOT, 'engine.assets.json');

const IS_CI = Boolean(process.env.CI || process.env.GITHUB_ACTIONS);
const STRICT = process.argv.includes('--strict');

const ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 30_000;
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const SAFE_FILENAME_RE = /^[A-Za-z0-9._-]+$/;

const note = (msg) => console.log(`[fetch-wasm] ${msg}`);
const warn = (msg) => console.warn(`[fetch-wasm] ⚠️  ${msg}`);
const die = (msg) => {
  console.error(`\n[fetch-wasm] ✋ 失敗：${msg}`);
  console.error('[fetch-wasm] 修正後重跑：npm run fetch:wasm');
  process.exit(1);
};

// [X-HIGH-07b] CI 嚴禁設定 QUIRE_ENGINE_PKG；--strict 同口徑（審查 MEDIUM：
// --strict 的語意就是「不得靜默降級」，不應信任可被 unset 的 CI 環境變數）
if ((IS_CI || STRICT) && process.env.QUIRE_ENGINE_PKG) {
  die('CI／--strict 環境嚴禁設定 QUIRE_ENGINE_PKG，拒絕啟用本機降級。');
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));

// [審查 MEDIUM] version 必須是純 semver：它會被插進 CI 的 `git clone --branch
// v${VER}` 與 release URL 模板。字串內含換行／`../`／空白雖被引號與 https+host
// 白名單兜住，仍讓跨倉取數面吃進未驗證輸入——在白名單外的格式直接拒。
if (typeof manifest.version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?$/.test(manifest.version)) {
  die(`engine.assets.json 的 version 非合規 semver（拒絕進 clone 分支名／下載 URL）：${JSON.stringify(manifest.version)}`);
}

// [X-HIGH-07a] 驗證 target_dir 不得逃逸 ROOT
const rawTargetDir = manifest.target_dir ?? 'vendor/pkg/';
if (typeof rawTargetDir !== 'string' || !rawTargetDir.trim()) {
  die(`${MANIFEST_PATH} 的 target_dir 無效`);
}
const targetDir = resolve(ROOT, rawTargetDir);
if (!targetDir.startsWith(ROOT + sep)) {
  die(`target_dir 越界（拒絕路徑遍歷）：${rawTargetDir} → ${targetDir}`);
}
// 詞法 resolve 擋不住 symlink：vendor/pkg -> /tmp/outside 時 startsWith 照過。
// 目錄若已存在，用 realpath 實徑再核一次（尚未建立時稍後 mkdir 後再核）。
mkdirSync(targetDir, { recursive: true });
{
  const realRoot = realpathSync(ROOT);
  const realTarget = realpathSync(targetDir);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    die(`target_dir 經 symlink 解析後越界（拒絕 symlink 逃逸）：${targetDir} → ${realTarget}`);
  }
}

if (!manifest.assets?.length) die(`${MANIFEST_PATH} 內 assets 為空，無法取得任何資產`);

// [X-HIGH-07a] 驗證每筆 entry.file 為純檔名且不得逃逸 targetDir
function resolveAssetDest(file) {
  if (typeof file !== 'string' || file !== basename(file) || !SAFE_FILENAME_RE.test(file)) {
    die(`非法的資產檔名（拒絕路徑遍歷或非法字元）：${String(file)}`);
  }
  const dest = resolve(targetDir, file);
  if (!dest.startsWith(targetDir + sep)) {
    die(`資產目標路徑越界：${file} → ${dest}`);
  }
  return dest;
}

for (const entry of manifest.assets) {
  resolveAssetDest(entry.file);
}

function writeMissingGuide(reason) {
  const lines = [
    '# 引擎產物缺檔（佔位說明，非引擎錯誤）',
    '',
    '本倉構建／啟動時未取得編輯器所需的 WASM 引擎產物',
    '（`quire_web_bg.wasm`、`quire_web.js`）。引擎二進位依規定不進本倉，',
    '需先執行：',
    '',
    '```sh',
    'npm run fetch:wasm',
    '```',
    '',
    `自動取得失敗原因：${reason}`,
    '',
    '腳本會依 `engine.assets.json` 的記載自 GitHub release 下載並以 sha256 驗證；',
    '開發環境亦可設 `QUIRE_ENGINE_PKG=/path/to/quire/shells/web/pkg` 走本機降級。',
  ];
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(join(targetDir, 'MISSING-ASSETS.md'), lines.join('\n'));
  note('已產生 vendor/pkg/MISSING-ASSETS.md（佔位說明）');
}

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(path) {
  const h = createHash('sha256');
  h.update(readFileSync(path));
  return h.digest('hex');
}

function verifyCopy(srcPath, entry, sourceLabel) {
  // TOCTOU 消除（審查 LOW）：驗後再 copyFileSync 讀第二次——兩次讀之間源檔
  // 可被改。改為讀一次進緩衝區、哈希與寫入都用這份快照（同 tryFetchRelease 口徑）。
  const buf = readFileSync(srcPath);
  const actual = sha256Buf(buf);
  if (actual !== entry.sha256) {
    die(
      `sha256 驗證不相符（${sourceLabel}）。檔案：${entry.file}\n` +
        `  期望：${entry.sha256}\n  實得：${actual}\n` +
        `  若引擎已更新，請以新產物重算 sha256 並更新 engine.assets.json，勿直接跳過驗證。`
    );
  }
  const dest = resolveAssetDest(entry.file);
  const tmp = resolve(targetDir, `.${entry.file}.tmp.${process.pid}`);
  try {
    writeFileSync(tmp, buf);
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  note(`✔ ${entry.file}（sha256 相符，來源：${sourceLabel}）→ ${resolve(dest)}（${statSync(dest).size} bytes）`);
}

function releaseUrlFor(entry) {
  return (manifest.release_url_template ?? '').replace('{version}', manifest.version).replace('{file}', entry.file);
}

function validateReleaseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`非法下載 URL：${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`拒絕非 https 協議：${parsed.protocol}`);
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`下載主機不在白名單內：${parsed.hostname}`);
  }
  return parsed;
}

async function fetchWithValidatedRedirects(initialUrl) {
  let currentUrl = validateReleaseUrl(initialUrl).href;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`HTTP ${res.status} 重新導向缺少 Location 標頭`);
      if (hop === MAX_REDIRECTS) throw new Error(`重新導向次數超過上限（${MAX_REDIRECTS}）`);
      const nextUrl = new URL(location, currentUrl);
      currentUrl = validateReleaseUrl(nextUrl.href).href;
      continue;
    }
    return res;
  }
  throw new Error(`重新導向次數超過上限（${MAX_REDIRECTS}）`);
}

async function readResponseWithCap(res) {
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
      throw new Error(`檔案大小超過上限（${declared} > ${MAX_DOWNLOAD_BYTES} bytes）`);
    }
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error(`下載大小超過上限（${buf.byteLength} > ${MAX_DOWNLOAD_BYTES} bytes）`);
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DOWNLOAD_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`下載大小超過上限（> ${MAX_DOWNLOAD_BYTES} bytes）`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

async function tryFetchRelease(entry) {
  const url = releaseUrlFor(entry);
  if (!url) throw new Error('清單缺 release_url_template');
  validateReleaseUrl(url);
  note(`嘗試自 release 下載：${url}`);
  const res = await fetchWithValidatedRedirects(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const buf = await readResponseWithCap(res);
  const actual = createHash('sha256').update(buf).digest('hex');
  if (actual !== entry.sha256) {
    die(
      `release 下載的 ${entry.file} sha256 驗證不相符。\n` +
        `  期望：${entry.sha256}\n  實得：${actual}\n` +
        `  可能是 release 被換檔或清單過期；請確認後更新 engine.assets.json。`
    );
  }
  mkdirSync(targetDir, { recursive: true });
  const dest = resolveAssetDest(entry.file);
  const tmp = resolve(targetDir, `.${entry.file}.tmp.${process.pid}`);
  try {
    writeFileSync(tmp, buf);
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  note(`✔ ${entry.file}（sha256 相符，來源：GitHub release v${manifest.version}）`);
}

function tryLocalFallback(entry) {
  const dir = process.env.QUIRE_ENGINE_PKG;
  if (!dir) throw new Error('未設 QUIRE_ENGINE_PKG，本機降級不啟用');
  const src = join(dir, entry.file);
  if (!existsSync(src)) throw new Error(`${src} 不存在`);
  printWarningBox([
    `release 下載失敗，改用本機引擎建置：${src}`,
    '這是「非 release 產物」——僅限開發環境；CI 嚴禁設定 QUIRE_ENGINE_PKG。',
  ]);
  verifyCopy(src, entry, `本機 ${dir}`);
}

function printWarningBox(lines) {
  console.warn('[fetch-wasm]', '='.repeat(64));
  for (const line of lines) console.warn(`[fetch-wasm] ${line}`);
  console.warn('[fetch-wasm]', '='.repeat(64));
}

async function main() {
  note(`版本：v${manifest.version}`);
  let failure = null;
  for (const entry of manifest.assets) {
    const dest = resolveAssetDest(entry.file);
    // 已在位且相符 → 免重抓（開發迴圈省流量）
    if (existsSync(dest) && sha256File(dest) === entry.sha256) {
      note(`✔ ${entry.file} 已在位且 sha256 相符，跳過下載`);
      continue;
    }
    try {
      await tryFetchRelease(entry);
      rmSync(join(targetDir, 'MISSING-ASSETS.md'), { force: true });
    } catch (err) {
      try {
        tryLocalFallback(entry);
        rmSync(join(targetDir, 'MISSING-ASSETS.md'), { force: true });
      } catch (err2) {
        failure = `${entry.file}: release（${err.message}）；本機降級（${err2.message}）`;
        break;
      }
    }
  }
  if (failure) {
    if (IS_CI || STRICT) {
      die(`全部取得路徑失敗（${IS_CI ? 'CI' : '--strict'} 模式禁止佔位降級）：${failure}`);
    }
    writeMissingGuide(failure);
    warn(`全部取得路徑失敗：${failure}`);
    warn('頁面將以「引擎資產缺失」指示呈現；其餘靜態頁不受影響。');
    process.exit(0);
  }
  note('全部資產就緒。');
}

main();
