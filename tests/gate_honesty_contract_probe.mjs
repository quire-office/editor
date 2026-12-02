#!/usr/bin/env node
/**
 * gate_honesty_contract_probe.mjs — 誠實計數契約的自我考卷（S9-E）
 *
 * 要證的事：
 *   1. 鑑別力：把 gate_report 的嚴格判定摘掉（BUGGY 臂：strict 永遠回 false）、
 *      或把跳過具名清單摘掉（BUGGY 臂：ids() 永遠回空字串），考卷必須翻紅。
 *      兩者都紅＝本考卷真的在比對行為，不是恆真斷言。
 *   2. 契約不可回退：既有斷言（缺件仍 rc=0／紅燈優先於跳過）必須繼續成立。
 *   3. 端到端：用一支合成「缺件即跳＋rc=0」的假閘門，驗證預設 rc=0 且逐條具名、
 *      QUIRE_GATE_STRICT=1 時 rc=1（直接驗包裝器 gate_honesty_run.mjs 的真 rc）。
 *
 * 用法：node tests/gate_honesty_contract_probe.mjs   （rc=0 全綠／1 有紅燈／2 載入失敗）
 * 僅 stdlib。繁中註解，禁簡體，署名 ADT109119。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGateReporter, skipTail, strictNotice, isStrict } from '../scripts/gate_report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BUGGY = process.env.GATE_HONESTY_BUGGY || '';
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); };

// BUGGY 變異：只作用於「被測物件」，不作用於考卷自己的判定器。
const mutate = (m) => BUGGY === m;

function makeReporter() {
  const lines = [];
  const r = createGateReporter({ log: (m) => lines.push(m) });
  if (mutate('strict-never')) {
    // 摘除嚴格判定：模擬「有人把 strict 分支寫死成 false」
    const orig = r.exitCode;
    r.exitCode = (x) => (x > 0 ? 1 : 0);
    void orig;
  }
  if (mutate('ids-empty')) {
    r.ids = () => '';
  }
  return { r, lines };
}

console.log(`態=${BUGGY ? 'BUGGY(' + BUGGY + ')' : 'FIXED'}`);

// ── 1. 跳過必須逐條具名（不是只計數）────────────────────────────────────────
{
  const { r, lines } = makeReporter();
  r.skip('外部真實 .pptx 語料實測', '未設 QUIRE_GOV_PPTX_DIR', '政府簡報解析回歸');
  const tail = skipTail(r, 0);
  check('T1 尾語點名被跳的檢查',
    tail.includes('外部真實 .pptx 語料實測') && /跳過 1 項/.test(tail),
    tail);
  check('T2 尾語不得寫成可誤讀的「跳過 1 項」而無名稱',
    !/^PASS（跳過 1 項）$/.test(tail.trim()) && tail.includes('：'),
    tail);
  check('T3 明細列含未執行與後果',
    r.detailLines().some((l) => l.includes('[未執行]') && l.includes('政府簡報解析回歸')),
    r.detailLines().join(' | '));
  check('T4 [SKIP] 行保持同族格式',
    lines.some((l) => l.includes('[SKIP]') && l.includes('外部真實 .pptx 語料實測')),
    lines.join(' | '));
}

// ── 2. 預設口徑：缺件跳過仍 rc=0（不得把本地開發變成一跑就紅）───────────────
{
  const prev = process.env.QUIRE_GATE_STRICT;
  delete process.env.QUIRE_GATE_STRICT;
  const { r } = makeReporter();
  r.skip('甲', '缺件');
  check('T5 預設模式跳過仍 rc=0',
    r.exitCode(0) === 0, `rc=${r.exitCode(0)} strict=${isStrict()}`);
  check('T6 嚴格模式提示列存在（告知可翻紅）',
    strictNotice(r).some((l) => l.includes('QUIRE_GATE_STRICT')),
    strictNotice(r).join(' | '));
  if (prev === undefined) delete process.env.QUIRE_GATE_STRICT; else process.env.QUIRE_GATE_STRICT = prev;
}

// ── 3. 嚴格模式：跳過即紅 ────────────────────────────────────────────────────
{
  const prev = process.env.QUIRE_GATE_STRICT;
  process.env.QUIRE_GATE_STRICT = '1';
  const { r } = makeReporter();
  r.skip('乙', '未設 QUIRE_ENGINE_REPO');
  check('T7 嚴格模式跳過必 rc!=0',
    r.exitCode(0) !== 0, `rc=${r.exitCode(0)}`);
  check('T8 嚴格模式結尾列點名「跳過不得冒充通過」',
    strictNotice(r).some((l) => l.includes('冒充通過')),
    strictNotice(r).join(' | '));
  const zero = makeReporter();
  check('T9 零跳過時嚴格模式仍 rc=0（不得誤紅）',
    zero.r.exitCode(0) === 0, `rc=${zero.r.exitCode(0)}`);
  if (prev === undefined) delete process.env.QUIRE_GATE_STRICT; else process.env.QUIRE_GATE_STRICT = prev;
}

// ── 4. 紅燈優先於跳過（既有 rc!=0 行為不得被弱化）───────────────────────────
{
  const prev = process.env.QUIRE_GATE_STRICT;
  delete process.env.QUIRE_GATE_STRICT;
  const { r } = makeReporter();
  r.skip('丙', '缺件');
  check('T10 有紅燈時預設也 rc!=0', r.exitCode(3) !== 0, `rc=${r.exitCode(3)}`);
  if (prev === undefined) delete process.env.QUIRE_GATE_STRICT; else process.env.QUIRE_GATE_STRICT = prev;
}

// ── 5. 匿名／無因／重名跳過必須被拒（契約的核心才守得住）────────────────────
{
  const { r } = makeReporter();
  const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  check('T11 匿名跳過必須丟例外', throws(() => r.skip('   ', '缺件')));
  check('T12 無原因跳過必須丟例外', throws(() => r.skip('某檢查', '')));
  r.skip('丁', '缺件');
  check('T13 同名跳過重複記錄必須丟例外', throws(() => r.skip('丁', '缺件')));
}

// ── 6. 端到端：真跑包裝器對合成「缺件即跳 rc=0」假閘門 ──────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-honesty-'));
const fake = path.join(tmp, 'fake_gate.mjs');
fs.writeFileSync(fake, `
const dir = process.env.FAKE_PREREQ_DIR || '';
if (!dir) { console.log('  [SKIP] 跳過外部語料實測（未設 FAKE_PREREQ_DIR）'); console.log(' 自檢結果: PASS（跳過 1 項）'); process.exit(0); }
console.log('  ✓ 真跑了');
process.exit(0);
`);
function runFake(env) {
  return spawnSync(process.execPath,
    [path.join(ROOT, 'scripts', 'gate_honesty_run.mjs'), '--label', '合成假閘門', '--',
      process.execPath, fake],
    { encoding: 'utf8', env: { ...process.env, ...env } });
}
{
  const prev = process.env.QUIRE_GATE_STRICT;
  delete process.env.QUIRE_GATE_STRICT;
  const r = runFake({ QUIRE_GATE_STRICT: '' });
  check('T14 端到端預設 rc=0（向後相容）', r.status === 0, `rc=${r.status}\n${r.stdout?.slice(-400)}`);
  check('T15 端到端預設尾語逐條具名',
    /跳過 1 項：跳過外部語料實測/.test(r.stdout || '') || /跳過 1 項：外部語料實測/.test(r.stdout || '') || /\[未執行\] .*外部語料/.test(r.stdout || ''),
    (r.stdout || '').split('\n').filter((l) => l.includes('跳過') || l.includes('未執行')).join('\n'));
  const s = runFake({ QUIRE_GATE_STRICT: '1' });
  check('T16 端到端嚴格模式 rc!=0', s.status !== 0, `rc=${s.status}\n${s.stdout?.slice(-400)}`);
  check('T17 端到端嚴格模式說明「冒充通過」',
    (s.stdout || '').includes('冒充通過'), (s.stdout || '').split('\n').slice(-4).join('\n'));
  if (prev === undefined) delete process.env.QUIRE_GATE_STRICT; else process.env.QUIRE_GATE_STRICT = prev;
}

// ── 7. BUGGY 對照臂必須紅（鑑別力）──────────────────────────────────────────
if (BUGGY === 'ids-empty') {
  const reds = results.filter((x) => !x.ok);
  check('T18 BUGGY(ids 空字串) 必須讓尾語點名斷言翻紅', reds.length > 0, `紅 ${reds.length} 項`);
}
if (BUGGY === 'strict-never') {
  const reds = results.filter((x) => !x.ok);
  check('T19 BUGGY(strict 永不紅) 必須讓嚴格模式斷言翻紅', reds.length > 0, `紅 ${reds.length} 項`);
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

// ── 輸出 ─────────────────────────────────────────────────────────────────────
const failed = results.filter((x) => !x.ok);
console.log('='.repeat(72));
for (const x of results) console.log(`  ${x.ok ? '✓' : '✗'} ${x.name}${x.ok ? '' : ' — ' + x.detail}`);
console.log(`\n共 ${results.length} 條｜紅 ${failed.length} 條｜態=${BUGGY || 'FIXED'}`);
if (failed.length) {
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS（0 紅，0 跳過）');
process.exit(0);
