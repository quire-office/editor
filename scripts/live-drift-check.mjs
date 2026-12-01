#!/usr/bin/env node
/**
 * live-drift-check.mjs — 產線（editor.quireoffice.dev）與 origin/main 漂移檢查
 *
 * 用戶要求（11-26）：「editor 站是否已經更新？列入流程，用程式保證或更新。」
 * 兩層判據（全部機械可判，零目視）：
 *  L1 部署版本＝Pages 部署綁 main：拉 origin/main 的 runtime 檔 sha256 對比產線
 *     同檔 sha256。任何 DIFF／MISS／GONE／ERR ＝ 產線落後、缺檔或被手動改動。
 *  L2 引擎資產＝產線 vendor/pkg/*（quire_web.js、quire_web_bg.wasm）的 sha256
 *     必等 origin/main 的 engine.assets.json 宣告值（防「assets.json 更新了但
 *     部署沒重跑」，且非 OK 狀態含 N/A 一律計入漂移）。
 * 用法：
 *   node scripts/live-drift-check.mjs            # 檢查，exit 0=同步 / 1=漂移
 *   node scripts/live-drift-check.mjs --dispatch # 漂移時自動觸發 deploy-pages
 *     （workflow_dispatch 需 CI token 或 repo token；env GH_TOKEN 覆蓋）
 * 依賴：僅 stdlib＋git（git show 讀 origin/main，不需工作樹乾淨）。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const FETCH_TIMEOUT_MS = 15_000;
const SAFE_IDENT_RE = /^[A-Za-z0-9._-]+$/;

const BASE = (process.env.LIVE_BASE || 'https://editor.quireoffice.dev').replace(/\/+$/, '');
if (!BASE.startsWith('https://')) {
  console.error(`INVALID LIVE_BASE: 必須以 https:// 開頭（實得 ${BASE}）`);
  process.exit(1);
}

const RUNTIME_FILES = [
  'index.html', 'word.html', 'sheet.html', 'slides.html',
  'css/m365-shell.css', 'css/style.css', 'css/sheet.css', 'css/slides.css',
  // all-fixes：起始頁 inline script 已抽成 js/home.js（產線漏傳它＝起始頁全死），
  // 漂移檢查不列它就會在缺檔時假報 SYNCED。
  'js/home.js',
  'js/qword-ui.js', 'js/qword-core.js', 'js/doc-formats.js',
  'js/qsheet-formula.js', 'js/qsheet-xlsx.js', 'js/qsheet-core.js', 'js/qsheet-ui.js',
  'js/qslides-core.js', 'js/qslides-pptx.js', 'js/qslides-ui.js',
  'js/engine-adapter.js', 'js/recent-store.js',
  'vendor/renderer.js',
];
// vendor/pkg/* 不在 git（fetch:wasm 依 engine.assets.json 拉入，產物嚴禁進倉），
// L1 對其豁免，由 L2（產線 wasm sha == assets.json 宣告）把關。
const ASSET_FILES = ['vendor/pkg/quire_web.js', 'vendor/pkg/quire_web_bg.wasm'];
const git = (...a) => execFileSync('git', a, { cwd: process.cwd(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function main() {
  const dispatch = process.argv.includes('--dispatch');
  // origin/main 為準（工作樹可能有未 push 的本地 commit，那不構成產線義務）
  git('fetch', 'origin', 'main', '--quiet');
  const mainSha = git('rev-parse', 'origin/main').trim();

  // 從 origin/main 抽檔做 hash（git show，不碰工作樹）
  const localHashes = new Map();
  for (const f of RUNTIME_FILES) {
    let buf;
    try {
      buf = execFileSync('git', ['show', `origin/main:${f}`], { cwd: process.cwd(), maxBuffer: 256 * 1024 * 1024 });
    } catch { localHashes.set(f, 'ABSENT'); continue; }
    localHashes.set(f, sha(buf));
  }
  const assetsMain = JSON.parse(git('show', 'origin/main:engine.assets.json'));

  const lines = [];
  let drift = 0;
  let liveWasmSha = null;
  let liveGlueSha = null;
  for (const f of RUNTIME_FILES) {
    let live;
    try {
      const r = await fetch(`${BASE}/${f}`, { cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) { lines.push(`MISS  ${f}  http=${r.status}`); drift++; continue; }
      live = sha(Buffer.from(await r.arrayBuffer()));
    } catch (e) { lines.push(`ERR   ${f}  ${String(e).slice(0, 60)}`); drift++; continue; }
    if (localHashes.get(f) === live) {
      lines.push(`SAME  ${f}`);
    } else if (localHashes.get(f) === 'ABSENT') {
      lines.push(`GONE  ${f}  （main 已刪但產線仍供）`); drift++;
    } else {
      lines.push(`DIFF  ${f}  main=${(localHashes.get(f) || '').slice(0, 12)} live=${live.slice(0, 12)}`);
      drift++;
    }
  }
  // 產線引擎資產 sha（L1 豁免項，供 L2 信任錨比對）
  for (const f of ASSET_FILES) {
    try {
      const r = await fetch(`${BASE}/${f}`, { cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) { lines.push(`MISS  ${f}  http=${r.status}`); drift++; continue; }
      const h = sha(Buffer.from(await r.arrayBuffer()));
      if (f.endsWith('.wasm')) liveWasmSha = h; else liveGlueSha = h;
    } catch (e) { lines.push(`ERR   ${f}  ${String(e).slice(0, 60)}`); drift++; }
  }
  // L2：產線 wasm 必等 origin/main assets.json 宣告（fetch:wasm 的信任錨；非 OK 含 N/A 一律計漂移）
  const declared = (assetsMain.assets.find(a => a.file === 'quire_web_bg.wasm') || {}).sha256 || null;
  const declaredGlue = (assetsMain.assets.find(a => a.file === 'quire_web.js') || {}).sha256 || null;
  const l2 = declared && liveWasmSha ? (declared === liveWasmSha ? 'OK' : 'MISMATCH') : 'N/A';
  const l2g = declaredGlue && liveGlueSha ? (declaredGlue === liveGlueSha ? 'OK' : 'MISMATCH') : 'N/A';
  if (l2 !== 'OK' || l2g !== 'OK') drift++;

  console.log(`live-drift-check  base=${BASE}  origin/main=${mainSha.slice(0, 12)}  assets(main)=${assetsMain.version}`);
  for (const l of lines) console.log('  ' + l);
  console.log(`  L2 wasm==assets.json: ${l2}  (declared=${(declared || '').slice(0, 12)} live=${(liveWasmSha || '').slice(0, 12)})`);
  console.log(`  L2 glue==assets.json: ${l2g}  (declared=${(declaredGlue || '').slice(0, 12)} live=${(liveGlueSha || '').slice(0, 12)})`);

  if (drift === 0) { console.log('VERDICT: SYNCED'); return; }
  console.log(`VERDICT: DRIFT（${drift} 項）`);
  if (!dispatch) process.exitCode = 1;
  if (dispatch) {
    const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
    if (!token) { console.log('DISPATCH: 跳過（無 GH_TOKEN env）'); process.exitCode = 1; return; }
    const owner = process.env.LIVE_OWNER || 'quire-office';
    const repo = process.env.LIVE_REPO || 'editor';
    const wf = process.env.LIVE_WF || 'deploy-pages.yml';
    for (const [name, val] of [['LIVE_OWNER', owner], ['LIVE_REPO', repo], ['LIVE_WF', wf]]) {
      if (!SAFE_IDENT_RE.test(val)) {
        console.error(`INVALID ${name}: 僅允許 [A-Za-z0-9._-]（實得 ${val}）`);
        process.exitCode = 1;
        return;
      }
    }
    const r = await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/${wf}/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Accept': 'application/vnd.github+json', 'User-Agent': 'live-drift-check', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    console.log(`DISPATCH: deploy-pages → HTTP ${r.status}${r.ok ? '（已觸發，數分鐘後複查）' : '（失敗，需人工）'}`);
    process.exitCode = r.ok ? 0 : 1;
  }
}
main().catch(e => { console.error('CRASH:', e); process.exit(2); });
