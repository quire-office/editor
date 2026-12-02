#!/usr/bin/env node
/**
 * gate_honesty_run.mjs — 外部閘門的誠實包裝器（S9-E）
 *
 * 為什麼需要它：本倉有部分探針（tests/*.mjs 與他人在途卡片owned 的腳本）在缺件時
 * 印 [SKIP] 後 process.exit(0)——例如 qslides_core_compat_probe 找不到 Rust 核心
 * 工作樹就跳過整支交叉驗證。那些檔案不在本卡可改範圍（禁碰他人 in-flight 檔），
 * 但「跳過冒充通過」的洞必須有人在 CI 側堵住。本包裝器把「誠實計數契約」從外部
 * 套在任何一條命令上：
 *
 *   預設（本地）：子進程 rc 原樣透傳（向後相容），但把偵測到的跳過逐條列名，
 *                尾語寫成「PASS（0 紅，1 跳過：X）＋[未執行] 名 — 原因」，
 *                不允許只留一句「跳過 N 項」。
 *   嚴格（QUIRE_GATE_STRICT=1，CI 用）：子進程 rc=0 但存在跳過 ⇒ 本包裝器回 rc=1，
 *                並在結尾標明「跳過不得冒充通過」。
 *
 * 偵測口徑（保守，寧可多報不可漏報）：
 *   - 行內含 `[SKIP]`（不分大小寫）⇒ 一條跳過
 *   - 行內含「跳過 N 項」型樣（N≥1）⇒ 一條（若同段已有具名 [SKIP] 則不重複計）
 *   - 「0 跳過」「跳過下載」「跳過不改」等非閘門語境不計（見 SKIP_NEGATIVE）。
 *
 * 用法：
 *   node scripts/gate_honesty_run.mjs --label "qslides core compat" -- node tests/x.mjs
 *   node scripts/gate_honesty_run.mjs --allow-skip "外部語料" -- node scripts/y.mjs
 *     （--allow-skip：此跳過屬「本環境本就不該有該前提」，strict 下仍紅，但會另列
 *      「已知不可用」標記，讓 CI 的 optional job 能逐條解釋為什麼 continue-on-error）
 *
 * 僅 stdlib。繁中註解，禁簡體，署名 ADT109119。
 */
import { spawn } from 'node:child_process';
import { createGateReporter, skipTail, strictNotice, isStrict } from './gate_report.mjs';

const argv = process.argv.slice(2);
let label = '未命名閘門';
const allowSkip = [];
let i = 0;
while (i < argv.length) {
  if (argv[i] === '--label') { label = argv[++i]; }
  else if (argv[i] === '--allow-skip') { allowSkip.push(argv[++i]); }
  else if (argv[i] === '--') { i += 1; break; }
  else break;
  i += 1;
}
const cmd = argv.slice(i);
if (cmd.length === 0) {
  console.error('用法：node scripts/gate_honesty_run.mjs [--label 名] [--allow-skip 關鍵字] -- <命令> [參數...]');
  process.exit(2);
}

// 非閘門語境的「跳過」字眼（下載快取、工具不改寫等），不計入跳過項。
const SKIP_NEGATIVE = [/跳過下載/, /跳過不改/, /0\s*跳過/, /跳過\s*0\s*項/, /跳過(項數)?[：:]?\s*0$/];
const SKIP_NAMED_RE = /\[SKIP\]\s*(.+)$/i;
const SKIP_COUNT_RE = /跳過\s*(\d+)\s*項/;

function classifySkip(text, namedCount) {
  const line = text.trim();
  if (SKIP_NEGATIVE.some((re) => re.test(line))) return null;
  const named = SKIP_NAMED_RE.exec(line);
  if (named) {
    // 去掉「跳過」動詞與括號原因，只留檢查本體當名稱（名稱要能拿去查是哪段斷言）。
    const nm = named[1].replace(/^跳過/, '').replace(/[（(].*$/, '').trim();
    return { name: nm || line, reason: '', kind: 'named' };
  }
  const cnt = SKIP_COUNT_RE.exec(line);
  if (cnt && Number(cnt[1]) > 0) {
    // 「跳過 N 項」屬彙總列：若前面已逐條點名過 N 條，就是同段跳過的重述，不重複計。
    if (Number(cnt[1]) <= namedCount) return null;
    return {
      name: `未具名跳過（輸出只給總數 ${cnt[1]} 項）`,
      reason: `子進程只印總數未逐條點名：${line}`,
      kind: 'aggregate',
    };
  }
  if (/跳過/.test(line) && /未設|不存在|找不到|缺|無 /.test(line)) return { name: line, reason: '', kind: 'inline' };
  return null;
}

const gate = createGateReporter();
const seen = new Set();
let buffer = '';
let namedCount = 0;

function absorb(chunk) {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const l of lines) {
    process.stdout.write(l + '\n');
    const hit = classifySkip(l, namedCount);
    if (!hit) continue;
    if (hit.kind === 'named') namedCount += 1;
    const key = hit.name.replace(/\s+/g, ' ');
    if (seen.has(key)) continue; // 同段跳過可能重複印（表頭＋尾語），計一次
    seen.add(key);
    gate.skip(key, hit.reason || '由子進程輸出偵測（包裝器無法得知內部原因，請看上方原始輸出）',
      '該段斷言這次完全沒執行——回歸類別請看上方 [SKIP] 列與 docs/gate-honesty.md');
  }
}

const child = spawn(cmd[0], cmd.slice(1), { stdio: ['inherit', 'pipe', 'inherit'], env: process.env });
child.stdout.setEncoding('utf8');
child.stdout.on('data', absorb);

child.on('error', (err) => {
  console.error(`\n[${label}] 無法啟動命令：${err.message}`);
  process.exit(2);
});

child.on('close', (code, signal) => {
  if (buffer) { process.stdout.write(buffer + '\n'); buffer = ''; }
  const n = gate.skippedCount();
  const knownUnavailable = allowSkip.filter((k) => gate.skips().some((s) => s.name.includes(k)));
  console.log('─'.repeat(72));
  console.log(`[${label}] 子進程 rc=${code}${signal ? `（訊號 ${signal}）` : ''}｜偵測到跳過 ${n} 項${skipTail(gate, 0).replace(/^（/, '（')}｜嚴格模式=${isStrict() ? '開' : '關'}`);
  for (const l of gate.detailLines()) console.log(l);
  if (code !== 0) {
    console.log(`[${label}] 誠實判定：FAIL（子進程本身就是紅）`);
    process.exit(code ?? 1);
  }
  if (n === 0) {
    console.log(`[${label}] 誠實判定：PASS（0 紅，0 跳過）— 該閘門全部斷言皆有執行。`);
    process.exit(0);
  }
  if (isStrict()) {
    console.log(`[${label}] 誠實判定：FAIL — 嚴格模式下 ${n} 項未執行不得冒充通過${knownUnavailable.length ? '（其中屬本環境已知不可用：' + knownUnavailable.join('、') + '，請在 CI 以 continue-on-error 的 optional job 明確豁免，不得混進必跑 job）' : ''}`);
    for (const l of strictNotice(gate)) console.log(l);
    process.exit(1);
  }
  console.log(`[${label}] 誠實判定：PASS（${n} 項未執行，本地口徑不阻斷）— 設 QUIRE_GATE_STRICT=1 可讓其翻紅。`);
  for (const l of strictNotice(gate)) console.log(l);
  process.exit(0);
});
