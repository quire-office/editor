/**
 * tests/self_serve_gate_probe.mjs — 自起站綁定自證閘的鑑別力鎖（t_b3f6abac）
 *
 * 存在理由：防「閘自己沒牙」。三道閘若是裝飾，探針照舊假紅／假綠，而沒人會發現。
 * 本探針以四個態驗閘，**要求紅的態必須紅、要求綠的態必須綠**，任一不符即 rc=1：
 *   S1 乾淨態    → 應綠（能正常自起並通過三道閘）
 *   S2 佔用態    → 應紅＋點名佔用者 pid（端口被別人在聽＝實錄的殭屍站場景）
 *   S3 綁定失敗態 → 應紅並印出 python stderr（子進程死了卻被當成「有人在聽」的舊病）
 *   S4 冒充態    → 應紅（站從別目錄 serve，內容指紋必須擋下＝繞過閘一時的兜底閘）
 * 用法：node tests/self_serve_gate_probe.mjs
 * 退出碼：0 四態判定全數成立；1 任一態判定不成立（逐態點名）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const chk = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`  ${ok ? '✓' : '✗'} ${name}｜${detail}`); };

// 每態一個獨立 port，避免互相污染；用高段減少撞正常使用者的機率
const BASE_PORT = Number(process.env.GATE_PROBE_PORT || 8971);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'self-serve-gate-'));
const kids = [];
const reap = () => { for (const p of kids) { try { process.kill(-p.pid, 'SIGKILL'); } catch {} try { p.kill('SIGKILL'); } catch {} } };
process.on('exit', reap);

/** 以子程序跑一次「呼叫 ensureOwnStaticServer 後印 GATE_OK」的小腳本，回傳 {rc, out}。 */
function runGate({ port, fault, extraEnv = {} }) {
  return new Promise((resolve) => {
    const script = path.join(tmp, `driver_${port}.mjs`);
    fs.writeFileSync(script, `
import { ensureOwnStaticServer } from ${JSON.stringify(path.join(ROOT, 'tests', 'lib', 'self_serve_gate.mjs'))};
const g = await ensureOwnStaticServer({ root: ${JSON.stringify(ROOT)}, port: ${port}, envName: 'GP_PORT', page: 'word.html', label: 'gate_probe' });
console.log('GATE_OK ' + g.fingerprint + ' ' + g.base);
process.exit(0);
`);
    const c = spawn(process.execPath, [script], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SELF_SERVE_GATE_FAULT: fault || '', ...extraEnv }, detached: true });
    kids.push(c);
    let out = '';
    c.stdout.on('data', (b) => { out += b; });
    c.stderr.on('data', (b) => { out += b; });
    const t = setTimeout(() => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} resolve({ rc: 124, out: out + '\n[timeout]' }); }, 40000);
    c.on('exit', (code) => { clearTimeout(t); resolve({ rc: code === null ? -1 : code, out }); });
  });
}

// ---- S1 乾淨態：應綠 ----
console.log('\n== S1 乾淨態（應綠）==');
const s1 = await runGate({ port: BASE_PORT });
chk('S1 乾淨態 rc=0', s1.rc === 0 && s1.out.includes('GATE_OK'), `rc=${s1.rc}｜${s1.out.trim().split('\n').slice(-1)[0] || '(無輸出)'}`);

// ---- S2 佔用態：先真的佔住埠（一個 serve 假頁的假站），再跑閘，應紅且點名 pid ----
console.log('\n== S2 佔用態（應紅＋點名佔用者）==');
const fakeSite = path.join(tmp, 'fakesite');
fs.mkdirSync(fakeSite, { recursive: true });
fs.writeFileSync(path.join(fakeSite, 'word.html'), '<html><body>zombie leftover page</body></html>\n');
const squatter = spawn('python3', ['-m', 'http.server', String(BASE_PORT + 1), '--bind', '127.0.0.1'], { cwd: fakeSite, stdio: 'ignore', detached: true });
kids.push(squatter);
await sleep(1500);
const s2 = await runGate({ port: BASE_PORT + 1 });
const namedPid = s2.out.includes(String(squatter.pid));
chk('S2 佔用態 rc!=0', s2.rc !== 0, `rc=${s2.rc}（佔用者 pid=${squatter.pid}）`);
chk('S2 點名佔用者 pid', namedPid, namedPid ? `輸出含 pid ${squatter.pid}` : `輸出未含佔用者 pid：${s2.out.split('\n').filter((l) => l.includes('佔用者')).join(' / ')}`);
try { process.kill(-squatter.pid, 'SIGKILL'); } catch {}
await sleep(800);

// ---- S3 綁定失敗態：子進程立刻退出，應紅且把 stderr 端出來（不得當成「有人在聽」放過）----
console.log('\n== S3 綁定失敗態（應紅＋印 stderr／退出碼）==');
const s3 = await runGate({ port: BASE_PORT + 2, fault: 'bindfail' });
const s3hasEvidence = /stderr|exit code/i.test(s3.out);
chk('S3 綁定失敗 rc!=0', s3.rc !== 0, `rc=${s3.rc}`);
chk('S3 印出失敗證據（非空手報錯）', s3hasEvidence, s3.out.split('\n').filter((l) => /stderr|exit code/i.test(l)).join(' / ').slice(0, 160) || '(無證據行)');

// ---- S4 冒充態：埠乾淨、子進程活著，但 serve 的內容是別人的 ⇒ 指紋閘必須擋下 ----
console.log('\n== S4 冒充態（應紅：內容指紋兜底閘）==');
const s4 = await runGate({ port: BASE_PORT + 3, fault: `decoy:${fakeSite}` });
chk('S4 冒充態 rc!=0', s4.rc !== 0, `rc=${s4.rc}`);
chk('S4 點名指紋不符', /指紋/.test(s4.out), s4.out.split('\n').filter((l) => l.includes('指紋')).join(' / ').slice(0, 200) || '(未點名指紋)');

reap();
const fails = results.filter((r) => !r.ok);
console.log(`\n判定：${fails.length === 0 ? 'PASS' : 'FAIL'}（${results.length - fails.length}/${results.length}）`);
process.exit(fails.length === 0 ? 0 : 1);
