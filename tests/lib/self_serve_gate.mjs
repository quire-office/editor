/**
 * tests/lib/self_serve_gate.mjs — 「自起靜態站」綁定自證閘（共用件）
 *
 * 為什麼存在（實錄來源，t_d4a2c47e → t_b3f6abac）：探針自己 `spawn('python3 -m
 * http.server …')` 卻**不檢查綁定有沒有成功**。端口已被佔時 python 子進程直接死掉，
 * 探針照舊去測那個端口上的**佔用者**——實錄撞著已刪 worktree 留下的殭屍站（serve 460B
 * 殘頁），報「openDefaultSample undefined」假紅；若殭屍站剛好是舊綠碼，就是徹頭徹尾的
 * 假綠。這與 gate_honesty_browser_gates.sh 的三道閘同源，只是那三道閘只保護批次腳本
 * 自己起的站，管不到「探針各自起的站」。本件把同一口徑下沉給探針用。
 *
 * 三道閘（與 scripts/gate_honesty_browser_gates.sh 同口徑，缺一即紅）：
 *   閘一 開站前：端口必須沒人聽（有人聽＝可能是別棵 worktree 的殘留站，沿用＝拿舊碼測）。
 *   閘二 開站後：自己 spawn 的那個子進程**必須還活著**（`process.kill(pid, 0)` 等價
 *        shell 的 `kill -0 $SRV`）。綁定失敗時 python 已退出，這條就是抓這個的。
 *   閘三 內容指紋：HTTP 抓回來的頁面必須逐 bytes 等於**本 worktree** 的同一檔
 *        （等價 `curl … | cksum` == `cksum < word.html`）。這是端口檢查被繞過時的兜底閘。
 * 任一閘不過 ⇒ 立刻 rc=1 並**點名端口與佔用者**（`ss -tlnp` 查 pid），絕不靜默測他人的站。
 *
 * 碰撞策略（本卡定案，二選一後的選擇）：**明確報錯**，不自動換埠。
 *   理由：CI／本機的正常前提就是「這個埠是乾淨的」。埠被佔代表機器髒了（殘留站／別棵
 *   worktree），把髒環境自動換埠繞過去，等於把「機器髒」這個必須被看見的信號吞掉，下次
 *   換埠後又剛好撞上另一個殭屍站時就沒人知道了。所以：報錯＋點名佔用者，由人（或上游
 *   批次腳本）決定收掉誰或換哪個埠。要換埠請顯式給 env（如 U6_HTTP_PORT=8932），
 *   自覺換埠與被動撞埠的差別就在於前者是被記錄的決定。
 *
 * 指紋口徑說明（老實寫，避免誤導）：本件用 Node 原生 `zlib.crc32()`（CRC-32 反射型）＋
 *   位元組長度，格式 `<crc32> <bytes>`，**探針自算自比**，自洽即可。它與核心 util `cksum`
 *   （POSIX 非反射多項式，尾部 3 字元另有旋轉處理）**數值不同**——實測 word.html：
 *   cksum=3438262584、zlib.crc32=3457722715。所以別拿本件印出的數字去跟 shell 批次閘印的
 *   cksum 互相比對（會白費一次「為什麼數字不一樣」的調查）；兩邊防的是同一件事，各自自證。
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execSync } from 'node:child_process';

/** 內容指紋：`${crc32} ${bytes}`（自算自比口徑，非 coreutils cksum，見檔頭說明）。 */
export function fingerprint(buf) {
  return `${zlib.crc32(Buffer.from(buf)) >>> 0} ${buf.length}`;
}

/** 本地檔指紋。 */
export function localFingerprint(filePath) {
  return fingerprint(fs.readFileSync(filePath));
}

/** 端口是否已被佔用（用 bind 試探，不發 HTTP，故對任何服務都準確）。 */
export function portBusy(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(true));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, '127.0.0.1');
  });
}

/** 誰在佔這個埠（`ss -tlnp` 過濾 sport，含 pid/programme）。查不到回 null，不硬紅。 */
export function whoHoldsPort(port) {
  try {
    const out = execSync(`ss -tlnp 'sport = :${port}' 2>/dev/null`, { encoding: 'utf8', timeout: 4000 });
    const line = out.split('\n').find((l) => l.includes('LISTEN'));
    return line ? line.trim() : null;
  } catch { return null; }
}

/**
 * 自起靜態站＋三道閘自證。回傳 { child, port, base, fingerprint }；不過閘直接 process.exit(1)
 * （點名佔用者後），呼叫端不需要自己寫失敗處理。
 *
 * @param {object} o
 *   root        站根目錄（通常是探針的 ROOT，即本 worktree）
 *   port        端口（呼叫端負責讀 env，預設值寫在探針裡）
 *   envName     端口 env 名（報錯時要告訴使用者該改哪一條）
 *   page        指紋比對用的頁面檔名（相對 root；這是探針實際要載入的那一頁）
 *   label       報錯訊息裡的探針識別名
 *   detached    是否 detached spawn（u6/qslides 系用 process.kill(-pid) 收，需 true）
 *   onKill      失敗退出前額外收尾（例如已起的 Chrome）——不給則只收自己
 */
export async function ensureOwnStaticServer(o) {
  const { root, port, envName, page, label, detached = false, onKill } = o;
  let child = null;   // 先宣告再 spawn：die() 在閘一就會引用它（const 宣告在後面會踩 TDZ）
  const die = (msg, extra = []) => {
    // 失敗前必印佔用者：只說「起不來」會讓人去查探針，真兇其實是端口上那個別人
    const holder = whoHoldsPort(port);
    console.error(`✋ ${label} 自起站自證失敗（端口 ${port}）：${msg}`);
    console.error(`   端口 ${port} 佔用者：${holder || '（ss 查不到，可能已釋出——重跑一次仍紅才是真衝突）'}`);
    console.error(`   本探針**絕不沿用外部站**（拿別人的內容測本樹斷言＝假紅／假綠）。`);
    console.error(`   處理：收掉上面那個佔用者，或顯式換埠 ${envName}=<新埠>（自覺換埠，非自動撞埠）。`);
    for (const e of extra) console.error(e);
    try { if (child && child.pid) process.kill(detached ? -child.pid : child.pid, 'SIGKILL'); } catch {}
    try { if (onKill) onKill(); } catch {}
    process.exit(1);
  };
  const pagePath = path.join(root, page);
  if (!fs.existsSync(pagePath)) die(`本 worktree 找不到 ${page}（站根 ${root}）——工作樹不對或檔缺失。`);

  // ---- 閘一：開站前端口必須乾淨 ----
  if (await portBusy(port)) {
    die('開站前端口就已被佔用（多半是別棵 worktree 的殘留站）。');
  }

  // stderr 必收：綁定失敗時 python 的 `[Errno 98] Address already in use` 是最硬的證據，
  // stdio:'ignore' 會讓它消失，只剩「起不來」三個字，歸因又得靠猜。
  let stderrTail = '';
  let exited = null;
  // 鑑別力注入（比照本倉 `*_BUGGY` 回塞鎖慣例）：**只會把綠變紅，永遠不會把紅變綠**，
  // 故不可能被用來繞過本閘。用途＝證明每道閘真的有牙（沒牙的閘是裝飾）。
  //   SELF_SERVE_GATE_FAULT=bindfail        → python 帶壞參數立刻退出（模擬綁定失敗）
  //   SELF_SERVE_GATE_FAULT=decoy:<目錄>    → 站從該目錄 serve，指紋卻比本樹 ⇒ 必紅
  const FAULT = process.env.SELF_SERVE_GATE_FAULT || '';
  const serveRoot = FAULT.startsWith('decoy:') ? FAULT.slice(6) : root;
  const pyArgs = ['-m', 'http.server', String(port), '--bind', '127.0.0.1'];
  if (FAULT === 'bindfail') pyArgs.push('--this-flag-does-not-exist');
  child = spawn('python3', pyArgs, {
    cwd: serveRoot, stdio: ['ignore', 'ignore', 'pipe'], detached,
  });
  child.stderr.on('data', (b) => { stderrTail = (stderrTail + b.toString()).slice(-600); });
  child.on('exit', (code, sig) => { if (exited === null) exited = `exit code=${code} signal=${sig}`; });

  // ---- 閘二＋閘三：等它真的在聽，且 serve 的是本樹 ----
  let served = null;
  const want = localFingerprint(pagePath);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    // 閘二：子進程已死＝綁定失敗（端口被搶時 python 直接退出），後面不必再等
    if (exited !== null || !(child.pid && isAlive(child.pid))) {
      die(`子進程已退出（${exited || '程序不存在'}）——綁定失敗。python stderr：${stderrTail.trim() || '（無輸出）'}`);
    }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/${page}`, { signal: AbortSignal.timeout(2000) });
      if (!r.ok) continue;
      // 必轉 Buffer：ArrayBuffer 沒有 .length（只有 byteLength），指紋會印出 `... undefined`
      // 而與本樹永不相符 ⇒ 乾淨態也紅（本件自己的鑑別力探針 S1 實錄抓到）。
      served = Buffer.from(await r.arrayBuffer());
      break;
    } catch { /* 還沒聽成，下一輪 */ }
  }
  if (!served) die(`子進程活著但 ${page} 抓不到（40 輪／10 秒）。stderr：${stderrTail.trim() || '（無輸出）'}`);

  const got = fingerprint(served);
  if (got !== want) {
    // 這是最後一道閘：端口檢查被繞過（例如佔用者剛好也 serve 同名檔）時在此兜住。
    die(`serve 內容指紋不符本 worktree（serve=${got} 本樹=${want}）＝測到別人的站。`);
  }
  return { child, port, base: `http://127.0.0.1:${port}`, fingerprint: want, page };
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
