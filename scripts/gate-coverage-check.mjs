#!/usr/bin/env node
/**
 * gate-coverage-check.mjs — 閘門覆蓋閘門（S9-E：補「有腳本但 CI 從不跑＝沒閘門」這個洞）
 *
 * 病識：本倉長期存在兩類假安全感——
 *   1. 某支 selfcheck 存在、本地跑得綠，但 package.json 沒有對應 npm script，CI
 *      也就從不叫它（mf_selfcheck 即為實例：五盞燈全綠卻從未被 CI 執行過）。
 *   2. 某支探針只活在作者本機，CI 檔裡根本沒有它的名字。
 * 本閘門機械核對「每支閘門都被 CI 叫到（或被 CI 叫到的閘門在倉內叫用它）」，
 * 缺口未清零即紅，並逐條點名。
 *
 * 可達性（reachability）定義（避免把「已被上層考卷包住的探針」誤判成缺口）：
 *   起點＝.github/workflows/*.yml 文字中出現的腳本檔名；
 *   擴張＝已被叫用的腳本，其原始碼裡引用的其他 tests/scripts 檔名也算被叫用（一層
 *         就夠：本倉的探針都是被 selfcheck 直接 import/spawn，不做深層追蹤）。
 *   仍不可達者＝缺口，除非落在 PROBE_EXEMPT（逐條附理由；**用不到的豁免項本身也算紅**，
 *         否則白名單會慢慢變成第二個黑箱）。
 *
 * 另核 npm scripts：scripts/*_selfcheck.mjs 都必須有對應 npm script——本地開發者與
 * CI 用同一條命令叫得到，才不會變成「只有作者本機跑得動的閘門」。
 *
 * 用法：node scripts/gate-coverage-check.mjs      （exit 0=合規／1=有缺口）
 * 依賴：僅 stdlib。繁中註解，禁簡體，署名 ADT109119。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WF_DIR = path.join(ROOT, '.github', 'workflows');
const SELF = 'gate-coverage-check.mjs';

/**
 * 無法在 CI 跑、需明確豁免的探針。**每條都要寫理由**，且理由要能被審查者查核。
 * 本表若有「已可達卻仍列豁免」的殭屍項目，本閘門照樣紅（見 stale 檢查）。
 */
const PROBE_EXEMPT = new Map([
  ['tests/mf_corpus_probe.mjs',
    'PM 本機語料一次性復核工具：路徑硬編碼本機引擎倉的 corpus-doc/lo_out，且本機實測 rc=1（踩 '
    + 'convertToDocxBytes 的 ERR_INVALID_ARG_TYPE，見 docs/gate-honesty.md 已知缺口）。'
    + '其可自動化部分已由 mf_selfcheck 燈 1 承接並進 CI。'],
  ['scripts/u5_icon_probe.mjs',
    '本機圖示 bbox 量測工具（輸出截圖與 JSON 供人工判讀，非 pass/fail 考卷）；本機真樹實測紅'
    + '（#icon-protect 溢框 4 項），屬待修產品缺陷，見 docs/gate-honesty.md。'],
  ['scripts/live-drift-check.mjs',
    '需網路與 GH_TOKEN（比對產線與 origin/main、必要時 dispatch workflow），依鐵律不得進 CI。'
    + '本機 `npm run drift` 由人工執行；無 token 時印「DISPATCH: 跳過」且 rc=1（既有誠實實作）。'
    + '注意：本檔被 mf_selfcheck 以 readFileSync 當「斷言物件」讀取，會被可達性擴張誤判成已執行，'
    + '故必須顯式列豁免，不能靠那條字串比對充綠。'],
]);

function readIf(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}
function listDir(dir, re) {
  try { return fs.readdirSync(dir).filter((f) => re.test(f)).sort(); } catch { return []; }
}

/**
 * 已進倉（git 追蹤）的閘門檔。未 commit 的檔案（在途卡片）屬「尚未存在於倉庫」，
 * 本閘門不對它提覆蓋要求——那樣做會把別人的工作樹紅燈算到本卡頭上。它一旦 commit，
 * 下一輪檢查就會自動開始要求覆蓋，所以這個寬限不會變成永久黑箱。
 * git 不可用（裸 tarball）時退回「全部視為已進倉」，寧可多報不可漏報。
 */
function trackedSet() {
  // 測試／CI 用：GATE_COVERAGE_ASSUME_TRACKED=1 視為全部已進倉（裸 tarball 同口徑），
  // 讓「在途寬限」可以被明確關閉，不會變成永久黑箱。
  if (process.env.GATE_COVERAGE_ASSUME_TRACKED === '1') return null;
  try {
    const out = execFileSync('git', ['ls-files', 'scripts', 'tests'], { cwd: ROOT, encoding: 'utf8' });
    return new Set(out.split('\n').filter(Boolean));
  } catch {
    return null;
  }
}

const wfNames = listDir(WF_DIR, /\.ya?ml$/);
if (wfNames.length === 0) {
  console.error('❌ 找不到任何 .github/workflows/*.yml——無 CI 即全無閘門。');
  process.exit(1);
}
const wfText = wfNames.map((f) => readIf(path.join(WF_DIR, f))).join('\n');

/**
 * CI 的「可執行來源」＝workflow 本文 ＋ workflow 直接叫用的 shell 包裝腳本本文。
 * 為何要含 .sh：本倉把瀏覽器探針收斂成 scripts/gate_honesty_browser_gates.sh 一個
 * 入口（本地與 CI 同一條命令，清單寫在腳本裡）。只掃 yml 會把整批探針誤判成「沒人跑」。
 * 分兩種來源，理由是不同的比對寬度：
 *   - yml／被叫用的 selfcheck 原始碼：要有 `tests/x.mjs` 或引號檔名才算「真的叫用」。
 *   - shell 包裝腳本：探針清單以裸檔名（不含 .mjs）寫在 PROBES 清單裡、路徑由迴圈組出，
 *     所以那裡接受裸檔名；但 yml 的註解提到檔名**不算**（實測過 u4b 附註文字提到
 *     u5_icon_probe，用裸檔名比對會把「只是被提到」誤判成「已被執行」——那正是假綠）。
 */
function ciSources() {
  const srcs = [{ text: wfText, stemOk: false, label: wfNames.join(', ') }];
  for (const sh of listDir(path.join(ROOT, 'scripts'), /\.sh$/)) {
    if (wfText.includes(sh)) srcs.push({ text: readIf(path.join(ROOT, 'scripts', sh)), stemOk: true, label: `scripts/${sh}` });
  }
  return srcs;
}
const CI_SRC = ciSources();

/**
 * 是否「真的叫用」某支閘門（見上註：允許的形態逐來源而定）。
 */
function references(src, gateRel, stemOk = false) {
  const base = path.basename(gateRel);
  const dir = gateRel.split('/')[0];
  const forms = [`${dir}/${base}`, `"${base}"`, `'${base}'`, `\`${base}\``];
  if (stemOk) forms.push(base.replace(/\.mjs$/, ''));
  return forms.some((f) => src.includes(f));
}

/**
 * 擴張用的嚴格版：只承認「真的會執行到」的那種引用，不承認「把檔案當資料讀」或
 * 「註解裡提一句」。實測過的兩條假綠源：
 *   - mf_selfcheck 以 `fs.readFileSync(path.join(ROOT,'scripts/live-drift-check.mjs'))`
 *     把 drift 腳本當**斷言物件**讀（查它有沒有列 doc-formats.js）——那不是執行它。
 *   - 本閘門自己的豁免理由文字提到 mf_corpus_probe／u5_icon_probe——若把自己算進
 *     來源，豁免項會立刻變成「已可達」，然後被殭屍檢查判紅（實測踩過）。
 * 規則：逐行比對，跳過註解行與含 readFileSync／readFile 的行（讀檔≠執行）。
 */
function referencesExec(src, gateRel) {
  const base = path.basename(gateRel);
  const dir = gateRel.split('/')[0];
  const forms = [`${dir}/${base}`, `'${base}'`, `\`${base}\``];
  for (const line of src.split('\n')) {
    const t = line.trim();
    if (/^(\/\/|\/\*|\*|<!--|#)/.test(t)) continue;
    if (/readFileSync|readFile\(|readJson|toString\(\)/.test(line) && !/spawn|execFile|execSync|import\(/.test(line)) continue;
    if (forms.some((f) => line.includes(f))) return true;
  }
  return false;
}

// 閘門總清單：所有 selfcheck／check／探針（含本檔自我豁免與 buggy_replay 殼腳本）。
const gateFiles = [
  ...listDir(path.join(ROOT, 'scripts'), /_selfcheck\.mjs$/).map((f) => `scripts/${f}`),
  ...listDir(path.join(ROOT, 'scripts'), /-check\.mjs$/).map((f) => `scripts/${f}`),
  ...listDir(path.join(ROOT, 'scripts'), /_probe\.mjs$/).map((f) => `scripts/${f}`),
  ...listDir(path.join(ROOT, 'tests'), /_probe\.mjs$/).map((f) => `tests/${f}`),
  ...listDir(path.join(ROOT, 'tests'), /^gate_honesty_.*\.mjs$/).map((f) => `tests/${f}`),
].filter((f) => path.basename(f) !== SELF && !f.includes('buggy_replay')).filter((f, i, a) => a.indexOf(f) === i);

// 尚未 commit 的檔案（在途卡片）：可達性照算（避免自家新檔被誤判），但「缺口」只對
// 已進倉的檔案開紅——把別人未 commit 的工作樹紅燈算到本卡頭上是不誠實的。
// 它們一律點名，commit 後下一輪自動開始要求覆蓋，寬限不會變永久黑箱。
// git 不可用（裸 tarball）時視為全部已進倉，寧可多報不可漏報。
const tracked = trackedSet();
const inFlight = tracked ? gateFiles.filter((g) => !tracked.has(g)) : [];
const required = (g) => !tracked || tracked.has(g);

// 可達性固定點：CI 叫用 → 被叫用者原始碼再叫用（一層擴張，迴圈到不再新增為止）。
// 第一層（CI 直接叫用）用 references；擴張層用 referencesExec（讀檔／註解提到不算執行）。
const reachable = new Set();
const queue = [];
for (const g of gateFiles) {
  if (CI_SRC.some((s) => references(s.text, g, s.stemOk))) { reachable.add(g); queue.push(g); }
}
while (queue.length) {
  const g = queue.shift();
  const src = readIf(path.join(ROOT, g));
  for (const other of gateFiles) {
    if (reachable.has(other)) continue;
    if (referencesExec(src, other)) { reachable.add(other); queue.push(other); }
  }
}

const unreachable = gateFiles.filter((g) => !reachable.has(g));
const gaps = unreachable.filter((g) => !PROBE_EXEMPT.has(g) && required(g));
const stale = [...PROBE_EXEMPT.keys()].filter((k) => reachable.has(k) || !gateFiles.includes(k));

// npm script 覆蓋：selfcheck 一律要有 npm script（未 commit 的在途 selfcheck 除外）。
const pkg = JSON.parse(readIf(path.join(ROOT, 'package.json')) || '{}');
const scriptsBlob = Object.values(pkg.scripts || {}).join('\n');
const missingFromNpm = gateFiles
  .filter((g) => g.startsWith('scripts/') && g.endsWith('_selfcheck.mjs'))
  .filter(required)
  .filter((g) => !scriptsBlob.includes(path.basename(g)));

console.log('='.repeat(72));
console.log(' 閘門覆蓋閘門：每支 selfcheck／check／探針都要被 CI 叫到（或被叫到的考卷包住）');
console.log('='.repeat(72));
console.log(`CI 檔：${wfNames.join(', ')}`);
console.log(`閘門總數：${gateFiles.length}｜CI 可達：${reachable.size}｜白名單豁免：${unreachable.filter((g) => PROBE_EXEMPT.has(g)).length}`);
if (inFlight.length) {
  console.log(`在途（尚未 commit：不要求覆蓋，但點名；commit 後自動開始要求）：${inFlight.length} 支`);
  for (const g of inFlight) console.log(`  · ${g}`);
}

for (const g of unreachable) {
  let tag;
  if (PROBE_EXEMPT.has(g)) tag = '豁免（附理由）';
  else if (!required(g)) tag = '在途（尚未 commit，不計紅；commit 後自動開始要求）';
  else tag = '紅（未進 CI，等於沒閘門）';
  console.log(`  ${tag} ${g}`);
  if (PROBE_EXEMPT.has(g)) console.log(`      理由：${PROBE_EXEMPT.get(g)}`);
}
if (missingFromNpm.length) {
  console.log(`\n無 npm script 的 selfcheck（${missingFromNpm.length} 支）：`);
  for (const g of missingFromNpm) console.log(`  紅 ${g} — CI 與本機都叫不到＝沒閘門`);
}
if (stale.length) {
  console.log(`\n殭屍豁免項（${stale.length} 條）：`);
  for (const s of stale) console.log(`  紅 ${s} — 已可達或已不存在，白名單必須同步退役`);
}

if (gaps.length || missingFromNpm.length || stale.length) {
  console.log('\n❌ 覆蓋缺口未清零：閘門存在但沒人跑＝假安全感。');
  console.log('   修法：加進 .github/workflows/deploy-pages.yml 的必跑 job；環境跑不了的');
  console.log('   就進明確標註 continue-on-error 的 optional job 並寫清理由；selfcheck 另需');
  console.log('   補 package.json 的 scripts 欄；已可達的豁免項要從 PROBE_EXEMPT 退役。');
  process.exit(1);
}
console.log('\n✅ 覆蓋合規：每支閘門都可達（CI 直接叫用或由已叫用的考卷包住），豁免項全數附理由且無殭屍項。');
process.exit(0);
