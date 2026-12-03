/**
 * u5_em_floor_caret_probe.mjs — 游標 em 高度下限分支＋跨字級/粗斜體 常駐鎖
 *
 * 存在理由（t_d42d4f30 殘留風險 1／2 清帳，本卡 t_4bb8da0a）：
 *  `js/qword-ui.js` 的 `_measureLineFontBox`（游標墨跡尺）算式是
 *      heightPx = Math.max(asc + desc, px)      // px = size_pt×scale = em 高
 *  舊樣本三段（CJK＋「The quick brown fox」）墨跡高都 ≥ em，max() **從未真正取到
 *  px 下限**——該分支零閘門覆蓋，只靠交付報告 diag 實錄撐著。它防的是用戶 11-26
 *  那半句「游標比文字**小**」（整行小寫／數字時游標明顯短於字級）。
 *  舊探針 u5_caret_ink_align 只測 cp=20、段落 1/2/3、全 12pt：26pt/48pt 字級、
 *  粗體（flags&1）、斜體（flags&2）的 actualBoundingBox 組合無斷言直擊。
 *
 * 考卷（八段；全部 mutation 先寫完、再重繪、最後才量測——見「量測紀律」）：
 *   下限命中臂（墨跡高 < em ⇒ max() 必取 px）：digits24／lower24／digits26／
 *   digits48／bold24（flags&1）／italic24（flags&2）＝六段。
 *   墨跡取勝臂（墨跡高 > em ⇒ max() 必取墨跡，證明 max 不是退化常數、也不是無腦
 *   拉高）：title26（26pt 標題原樣本字）／mixed24（24pt「Quire 開源文書處理器樣本」）。
 *
 * 逐段斷言四條（口徑與 u5_caret_ink_align／v7 L6 同源，零削弱）：
 *   A1 直擊算式：caretH ≈ Math.max(aba+abd, px)（±1.5px）。aba/abd 由**同一次**
 *      measureText（同頁 canvas、renderer 同款 font 串、同段 Text 項全文）獨立量得，
 *      不是從產品函式反推——探針自己的期望值是第二套實作，必須獨立取真值。
 *   A2 em 下限：caretH ≥ px − 0.5（v7 L6 同式 caretH ≥ size×scale）。
 *   A3 頂緣貼墨跡：|dTop| ≤ 2（像素墨跡頂 − 游標頂；同 u5_caret_ink 容差）。
 *   A4 底緣蓋墨跡：dBot ≥ −1（留 1px 取樣容差，與既有探針同口徑）。
 * 全域反虛空閘兩條（**以產品實績計數**，不是以量測口徑計數）：
 *   G1 至少 4 段「em > 墨跡高 且 產品 caretH ≈ em」——下限分支必須真的被踩到，
 *      否則本鎖退化為零覆蓋（BUGGY 態正是靠這條翻紅）。
 *   G2 至少 1 段「墨跡高 > em 且 產品 caretH ≈ 墨跡高」——證明 max() 未被常數取代。
 * 源碼鎖四條（fetch 自**被測 origin**，不讀本 checkout——否則任何對照臂都照綠）：
 *   S1 主尺算式 `Math.max(asc + desc, px)` 仍在（本卡禁區：只加考卷不改尺）。
 *   S2 `heightPx = asc + desc` 只允許出現在 `_u5EmFloorBuggy()` 閘內（防回塞鎖變成常態）。
 *   S3 反白尺 `_measureLineEnvelope` 仍取 fontBoundingBox 包絡（兩個契約不得混用）。
 *   S4 回塞閘 `_u5EmFloorBuggy()` 仍真讀 env 且非 `return true`（防回塞鎖被常數化，
 *      控制樹實測補的鎖——把閘改成常數時 S1／S2 都照綠，只有這條會紅）。
 *
 * 量測紀律（三處踩過的坑，勿改）：
 *  1. 引擎版面是**同步**套用的（`isSettled()` 恆 true、`reflowStep()` 空轉），但
 *     caretRect 的 y 取決於**上方段落**的高度。逐段「改一段→量一段」會量到上一輪
 *     改版面的舊 y（實錄 caretH 串到別段字級＝假紅）。故全部 mutation 先寫完。
 *  2. 本引擎**行 advance 不隨 run 字級成長**（樣本行距恆 16.8pt）：24–48pt 段若
 *     不撐行距，會與上下段行框重疊，於是「同基線最近的 Text 項」與「像素墨跡窗」
 *     雙雙抓到別段（實錄 dTop 14／dBot −24 的假紅）。正解＝用產品自己的
 *     `setLineSpacing(mult, {start,end})` 把每段行距撐到 ≥ 2×字級，**斷言口徑不變**。
 *  3. 墨跡取樣窗以該 Text 項自己的 (y, y+size) 為界，不另加 ±5pt——加了會漏進別段墨。
 *
 * 鑑別力（先紅後綠照紀律）：`U5_EM_FLOOR_BUGGY=1` → 經 CDP 注入 `window.process.env`
 *  給生產碼 `_u5EmFloorBuggy()`（**每次呼叫重讀 env**，非模組層快照，與 _u6Buggy 同
 *  規矩），置位時把 heightPx 退化成 `asc + desc`＝摘除 em 下限（＝修前形態）。
 *  瀏覽器端本無 process，注入即回塞、零改檔，「嚴禁 checkout/reset」鐵律天然滿足。
 *  buggy 態預期：六個下限段的 A1／A2 全紅＋G1 紅 ⇒ rc=1（印不出紅＝鑑別失效）。
 *
 * env：URL（默認本機 8791，批次腳本會指向自起站）／CDP_URL（默認 9222，**由外部
 *      分派，本探針不自啟 Chrome**——與 u5_caret_ink_align 同契約，零孤兒 Chrome）
 *      ／U5EM_OUT 證據檔。
 */
const URL_ = process.env.URL || 'http://127.0.0.1:8791/word.html';
const ORIGIN = URL_.replace(/\/(word|sheet|slides)\.html.*$/, '');
const CDP = process.env.CDP_URL || 'http://127.0.0.1:9222';
const OUT = process.env.U5EM_OUT || null;
const BUGGY = process.env.U5_EM_FLOOR_BUGGY === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 段落索引綁樣本現況（p0 標題、p1…「The quick brown fox」×292）；改檔前一律驗
// 寫入後文字一致，否則點名「考卷前提失敗」而非誤判產品。
// mult = 該段行距倍數（撐開行框用，見「量測紀律 2」）；want = 期望 max() 取哪邊。
const CASES = [
  { key: 'title26', para: 0, text: null, size: 26, mult: 2.4, bold: false, italic: false, want: 'ink',
    why: '跨字級：26pt 標題（原樣本字，只改字級）＋墨跡取勝對照臂' },
  { key: 'digits24', para: 1, text: '01234567890123456789', size: 24, mult: 2.2, bold: false, italic: false, want: 'em',
    why: '無下伸部：整段純數字 24pt（用戶 11-26「比文字小」形態）' },
  { key: 'lower24', para: 2, text: 'oooooooooooooooooooo', size: 24, mult: 2.2, bold: false, italic: false, want: 'em',
    why: '無下伸部：整段純小寫 24pt' },
  { key: 'mixed24', para: 3, text: 'Quire 開源文書處理器樣本', size: 24, mult: 2.2, bold: false, italic: false, want: 'ink',
    why: '墨跡取勝對照臂：24pt 拉丁＋CJK 混排（交付報告 diag 實錄同款字串）' },
  { key: 'digits26', para: 4, text: '01234567890123456789', size: 26, mult: 2.4, bold: false, italic: false, want: 'em',
    why: '跨字級：純數字 26pt' },
  { key: 'digits48', para: 5, text: '0123456789', size: 48, mult: 4.4, bold: false, italic: false, want: 'em',
    why: '跨字級：純數字 48pt（墨跡最低於 em 的一段）' },
  { key: 'bold24', para: 6, text: '0123456789', size: 24, mult: 2.2, bold: true, italic: false, want: 'em',
    why: '粗體 flags&1：actualBoundingBox 與 em 下限的組合' },
  { key: 'italic24', para: 7, text: '0123456789', size: 24, mult: 2.2, bold: false, italic: true, want: 'em',
    why: '斜體 flags&2：actualBoundingBox 與 em 下限的組合' },
];

async function main() {
  const created = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
  const sock = new WebSocket(created.webSocketDebuggerUrl);
  await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej; });
  let seq = 0; const pending = new Map();
  const pageErrors = [];
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++seq; pending.set(id, (m) => res(m.result || {}));
    sock.send(JSON.stringify({ id, method, params }));
  });
  sock.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params?.exceptionDetails;
      pageErrors.push(String(d?.exception?.description || d?.text || '').slice(0, 200));
    }
  };
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 120000 });
    if (r.exceptionDetails) return '__EX__:' + String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 300);
    return r.result ? r.result.value : undefined;
  };
  const close = async () => { try { await fetch(`${CDP}/json/close/${created.id}`); } catch {} sock.close(); };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true });
  if (BUGGY) {
    // 注入必須先於導航（套用到新文件），且生產碼於**事件時**求值——快照式鎖會咬不住。
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.process = { env: Object.assign({}, window.process && window.process.env, { U5_EM_FLOOR_BUGGY: "1" }) };`,
    });
  }
  // headless 默認視窗約 493px 高，固定 Ribbon/HUD 會吞掉畫布外的元素與量測，照
  // u4k／u5_caret_geometry 慣例先撐高視窗（dpr=1：不改尺校準，與 u5_caret_ink 同態）。
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1400, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: URL_ });
  for (let i = 0; i < 240; i++) { if (await ev('document.readyState') === 'complete') break; await sleep(250); }
  await ev('window.QWordShell.openDefaultSample()');
  for (let i = 0; i < 300; i++) {
    if (await ev('!!window.QWordEngine.engine && window.QWordEngine.paragraphCount()>0')) break;
    await sleep(200);
  }
  await sleep(900);
  const ready = await ev('!!(window.QWordShell && window.QWordShell.render && window.QWordEngine && window.QWordEngine.engine && window.QWordEngine.paragraphCount()>0)');
  if (!ready) {
    console.log('U5EM_PROBE=RED 前提缺件：word.html 未就緒（查該 worktree 的 vendor/pkg 引擎產物，以及 ' + URL_ + ' 是否serve 本樹）');
    await close(); process.exitCode = 1; return;
  }
  const flagState = await ev('(() => { try { return (typeof process !== "undefined" && process && process.env && process.env.U5_EM_FLOOR_BUGGY) || ""; } catch { return ""; } })()');
  console.log(`[態=${BUGGY ? 'BUGGY（摘除 em 下限）' : 'GOOD（本樹）'}｜頁內旗標 U5_EM_FLOOR_BUGGY=${JSON.stringify(flagState)}｜${URL_}]`);
  if (BUGGY && flagState !== '1') {
    console.log('U5EM_PROBE=RED 鑑別失效：要求 BUGGY 態但頁內旗標未就緒（注入未生效，跑了等於 GOOD 態假綠）');
    await close(); process.exitCode = 1; return;
  }

  const fails = [];

  // ── 源碼鎖（fetch 自被測 origin；讀本 checkout 會讓所有對照臂照綠＝劇場）──
  let srcText = null;
  try {
    const res = await fetch(`${ORIGIN}/js/qword-ui.js`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    srcText = await res.text();
  } catch (e) {
    fails.push(`S0 源碼鎖取不到 ${ORIGIN}/js/qword-ui.js：${e && e.message}（取不到＝這三條鎖失效，紅）`);
  }
  if (srcText !== null) {
    if (!/Math\.max\(\s*asc\s*\+\s*desc\s*,\s*px\s*\)/.test(srcText)) {
      fails.push('S1 主尺算式被改：游標尺裡找不到 `Math.max(asc + desc, px)`（本卡禁區＝只加考卷不改尺）');
    }
    const bare = srcText.split('\n').filter((l) => /heightPx\s*=\s*asc\s*\+\s*desc/.test(l) && !/_u5EmFloorBuggy/.test(l));
    if (bare.length) fails.push(`S2 回塞鎖漏成常態：${bare.length} 行無條件把 heightPx 降成 asc+desc：${bare[0].trim().slice(0, 90)}`);
    // 注意：必須錨在**函式定義**上——檔案開頭的文件註解也提到這個名字，
    // indexOf 裸名會錨到註解、-window 掃錯區間（自查時差點被註解裡的
    // fontBoundingBox 字樣瞞過去）。
    const envStart = srcText.indexOf('_measureLineEnvelope(canvas');
    const envBody = envStart >= 0 ? srcText.slice(envStart, envStart + 2600) : '';
    if (!envBody || !/fontBoundingBoxAscent/.test(envBody) || !/Math\.min\(top/.test(envBody)) {
      fails.push('S3 反白尺契約被動：_measureLineEnvelope 不再取 fontBoundingBox 逐項包絡（游標墨跡尺與反白包絡尺是兩個契約）');
    }
    // S4（控制樹實測補的鎖）：回塞閘必須**真的讀 env**。把 `_u5EmFloorBuggy()` 改寫成
    // 常數 `return true`（＝把下限常態摘除，控制樹正是這麼造的），S1/S2 都照綠——
    // 因為算式還在、那行也仍帶著閘名。所以本鎖直接驗閘本體仍綁 U5_EM_FLOOR_BUGGY。
    const buggyFnStart = srcText.indexOf('_u5EmFloorBuggy()');
    const buggyFnBody = buggyFnStart >= 0 ? srcText.slice(buggyFnStart, buggyFnStart + 420) : '';
    if (!/process\.env\.U5_EM_FLOOR_BUGGY/.test(buggyFnBody) || /return\s+true/.test(buggyFnBody)) {
      fails.push('S4 回塞閘被常數化：_u5EmFloorBuggy() 不再讀 U5_EM_FLOOR_BUGGY（em 下限可能被常態摘除，且本鎖不再能回塞鑑別）');
    }
  }

  // ── 一次寫入全部 mutation（文字／字級／粗斜體／行距），期間不量測 ──
  const prep = await ev(`(function () {
    const A = window.QWordEngine;
    const cases = __CASES__;
    const errs = [];
    for (const c of cases) {
      const text = Array.from(A.paragraphText(c.para) || '');
      if (!text.length) { errs.push(c.key + '：段落 ' + c.para + ' 不存在或為空（樣本漂移）'); continue; }
      const want = c.text === null ? text.join('') : c.text;
      if (c.text !== null) {
        const dr = A.replaceRange(c.para, 0, text.length, c.text);
        if (!dr || !dr.ok) { errs.push(c.key + '：replaceRange 失敗 ' + JSON.stringify(dr)); continue; }
      }
      const len = Array.from(A.paragraphText(c.para) || '').length;
      const patch = { size_pt: c.size };
      if (c.bold) patch.bold = true;
      if (c.italic) patch.italic = true;
      const fr = A.formatTextRange({ target: 'Body', start: { para: c.para, cp: 0 }, end: { para: c.para, cp: len } }, patch);
      if (!fr || !fr.ok) { errs.push(c.key + '：formatTextRange 失敗 ' + JSON.stringify(fr)); continue; }
      const ls = A.setLineSpacing(c.mult, { start: c.para, end: c.para });
      if (!ls || !ls.ok) { errs.push(c.key + '：setLineSpacing 失敗 ' + JSON.stringify(ls)); continue; }
      const now = Array.from(A.paragraphText(c.para) || '').join('');
      if (now !== want) errs.push(c.key + '：寫入後文字不符（期望 ' + JSON.stringify(want.slice(0, 12)) + ' 實得 ' + JSON.stringify(now.slice(0, 12)) + '）');
    }
    return JSON.stringify(errs);
  })()`.replace('__CASES__', JSON.stringify(CASES)));
  if (typeof prep !== 'string' || prep.startsWith('__EX__:')) {
    console.log('U5EM_PROBE=RED 改檔階段就掛（不是斷言紅）：' + String(prep).slice(0, 200));
    await close(); process.exitCode = 1; return;
  }
  const prepErrs = JSON.parse(prep);
  if (prepErrs.length) {
    console.log('U5EM_PROBE=RED 考卷前提失敗（樣本漂移／mutation 被拒，不是游標尺缺陷）：\n  ' + prepErrs.join('\n  '));
    await close(); process.exitCode = 1; return;
  }

  // ── 重繪受影響頁面（像素墨跡必須反映改後的內容與字級）──
  await ev(`(async () => {
    const A = window.QWordEngine;
    const cases = __CASES__;
    const pages = new Set();
    for (const c of cases) { const r = A.caretRect(c.para, 1); if (r) pages.add(r.page); }
    const wraps = document.querySelectorAll('.qword-real-page');
    for (const pg of pages) {
      const canvas = wraps[pg] && wraps[pg].querySelector('canvas');
      if (canvas) await A.renderPage(pg, canvas, 794);
    }
    return pages.size;
  })()`.replace('__CASES__', JSON.stringify(CASES)));
  await sleep(500);

  // ── 逐段量測：游標 DOM 框 vs 像素墨跡 vs 引擎同源 measureText ──
  const measured = await ev(`(function () {
    const A = window.QWordEngine;
    const cases = __CASES__;
    const wraps = document.querySelectorAll('.qword-real-page');
    const rows = [];
    for (const c of cases) {
      const ptxt = Array.from(A.paragraphText(c.para) || '').join('');
      const cp = ptxt.length;                            // 游標停在段尾（左側全是自己的墨）
      A.caret = { para: c.para, cp: cp }; A.selection = null;
      window.QWordShell.render();
      const r = A.caretRect(c.para, cp);
      if (!r) { rows.push({ key: c.key, err: 'caretRect 空' }); continue; }
      const w = wraps[r.page];
      const canvas = w && w.querySelector('canvas');
      const el = w && w.querySelector('.qword-caret');
      if (!canvas || !el) { rows.push({ key: c.key, err: '頁面 canvas／游標元素缺失' }); continue; }
      const dl = A.getPageDisplayList(r.page);
      const widthPt = (dl && dl.width_pt) || 595;
      const cssRect = canvas.getBoundingClientRect();
      const backScale = canvas.width / widthPt;          // backing px / pt（產品尺口徑）
      // 本段的 Text 項：同基線 **且** 文字前綴相符（行框重疊時只比距離會抓到別段）
      let best = null, bestD = Infinity;
      for (const it of (dl.items || [])) {
        if (!it.Text) continue;
        const t = it.Text;
        if (Math.abs(t.y - r.y_pt) > 0.6) continue;
        if ((t.text || '').slice(0, 6) !== ptxt.slice(0, 6)) continue;
        const dx = Math.abs((t.x || 0) - r.x_pt);
        if (dx < bestD) { bestD = dx; best = t; }
      }
      if (!best) { rows.push({ key: c.key, err: '顯示列表找不到該段 Text 項（y=' + r.y_pt + ' 文字=' + JSON.stringify(ptxt.slice(0, 8)) + '）' }); continue; }
      const px = (best.size_pt || 12) * backScale;       // em 高（與 baseline 算式同一 size_pt）
      const ctx = canvas.getContext('2d');
      ctx.font = (best.flags & 2 ? 'italic ' : '') + (best.flags & 1 ? 'bold ' : '')
        + px + 'px "Quire Noto Sans TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
      const m = ctx.measureText(best.text && best.text.trim() ? best.text : '國Ag');
      const aba = m.actualBoundingBoxAscent, abd = m.actualBoundingBoxDescent;
      const cssPerBack = cssRect.width / canvas.width;
      // 像素墨跡窗：以該 Text 項自己的行框為界（見「量測紀律 3」）
      const X0 = Math.max(0, Math.round((r.x_pt - 60) * backScale)), X1 = Math.round(r.x_pt * backScale);
      const Y0 = Math.max(0, Math.round((best.y - 1) * backScale)), Y1 = Math.round((best.y + (best.size_pt || 12) + 2) * backScale);
      let inkTop = null, inkBot = null;
      if (X1 > X0 && Y1 > Y0) {
        const img = ctx.getImageData(X0, Y0, X1 - X0, Y1 - Y0).data;
        const rowsInk = [];
        for (let y = 0; y < (Y1 - Y0); y++) {
          let n = 0;
          for (let x = 0; x < (X1 - X0) * 4; x += 4) {
            const i2 = y * (X1 - X0) * 4 + x;
            if (img[i2] < 110 && img[i2 + 1] < 110 && img[i2 + 2] < 110 && img[i2 + 3] > 90) n++;
          }
          if (n >= 3) rowsInk.push(Y0 + y);
        }
        if (rowsInk.length) {
          inkTop = Math.round(rowsInk[0] * cssPerBack * 10) / 10;
          inkBot = Math.round(rowsInk[rowsInk.length - 1] * cssPerBack * 10) / 10;
        }
      }
      const cRect = canvas.getBoundingClientRect(), eRect = el.getBoundingClientRect();
      const caretTop = Math.round((eRect.top - cRect.top) * 10) / 10;
      const caretBot = Math.round((eRect.bottom - cRect.top) * 10) / 10;
      rows.push({
        key: c.key, want: c.want, why: c.why, para: c.para, cp, flags: best.flags,
        size_pt: best.size_pt, px: Math.round(px * 10) / 10,
        inkEm: Math.round((aba + abd) * 10) / 10,
        expectPx: Math.round(Math.max(aba + abd, px) * 10) / 10,
        caretH: Math.round((caretBot - caretTop) * 10) / 10,
        caretTop, inkTop, inkBot,
        inkH: inkTop !== null ? Math.round((inkBot - inkTop) * 10) / 10 : null,
        dTop: inkTop !== null ? Math.round((inkTop - caretTop) * 10) / 10 : null,
        dBot: inkBot !== null ? Math.round((caretBot - inkBot) * 10) / 10 : null,
      });
    }
    return JSON.stringify({ rows: rows });
  })()`.replace('__CASES__', JSON.stringify(CASES)));

  if (typeof measured !== 'string' || measured.startsWith('__EX__:')) {
    console.log('U5EM_PROBE=RED 量測階段就掛（不是斷言紅）：' + String(measured).slice(0, 300));
    await close(); process.exitCode = 1; return;
  }
  const { rows } = JSON.parse(measured);

  console.log('段名       want   em高   墨跡高 期望  caretH 墨跡px dTop  dBot  flags size');
  for (const r of rows) {
    if (r.err) { console.log(`${r.key.padEnd(10)} 錯誤：${r.err}`); continue; }
    console.log(`${r.key.padEnd(10)} ${r.want.padEnd(5)} ${String(r.px).padEnd(6)} ${String(r.inkEm).padEnd(6)} ${String(r.expectPx).padEnd(5)} ${String(r.caretH).padEnd(7)} ${String(r.inkH).padEnd(5)} ${String(r.dTop).padEnd(5)} ${String(r.dBot).padEnd(5)} ${r.flags}    ${r.size_pt}`);
  }

  let emTaken = 0, inkTaken = 0;
  for (const r of rows) {
    if (r.err) { fails.push(`${r.key}：${r.err}`); continue; }
    if (r.inkTop === null) { fails.push(`${r.key}：取樣窗內無墨跡（考卷失效，不是產品紅）`); continue; }
    if (Math.abs(r.caretH - r.expectPx) > 1.5) fails.push(`${r.key} A1 直擊算式：caretH=${r.caretH} ≠ max(墨跡 ${r.inkEm}, em ${r.px})=${r.expectPx}`);
    if (r.caretH < r.px - 0.5) fails.push(`${r.key} A2 em 下限：caretH=${r.caretH} < 字級高 ${r.px}（游標短於字級＝用戶 11-26「比文字小」形態）`);
    if (Math.abs(r.dTop) > 2) fails.push(`${r.key} A3 頂緣未貼墨跡：dTop=${r.dTop}（墨跡頂 ${r.inkTop} vs 游標頂 ${r.caretTop}）`);
    if (r.dBot < -1) fails.push(`${r.key} A4 底緣切到墨跡：dBot=${r.dBot}（游標底 ${r.caretBot} < 墨跡底 ${r.inkBot}）`);
    if (r.want === 'em' && !(r.px > r.inkEm)) fails.push(`${r.key}：期望 em 取勝但墨跡 ${r.inkEm} ≥ em ${r.px}（字型/樣本漂移，下限分支未命中）`);
    if (r.want === 'ink' && !(r.inkEm > r.px)) fails.push(`${r.key}：期望墨跡取勝但 ${r.inkEm} ≤ em ${r.px}（對照臂失效）`);
    if (r.px > r.inkEm && Math.abs(r.caretH - r.px) <= 1.5) emTaken++;
    if (r.inkEm > r.px && Math.abs(r.caretH - r.inkEm) <= 1.5) inkTaken++;
  }
  if (emTaken < 4) fails.push(`G1 反虛空閘：產品實際踩到 em 下限的段數 ${emTaken} < 4 —— 本鎖退化為零覆蓋，「下限分支已鎖住」不再成立`);
  if (inkTaken < 1) fails.push(`G2 對照臂閘：產品實際取墨跡的段數 ${inkTaken} < 1 —— 無法證明 max() 未被常數取代`);
  const realErrors = pageErrors.filter((s) => !/favicon|DevTools/i.test(s));
  if (realErrors.length) fails.push(`零例外閘：頁內例外 ${realErrors.length} 條：${realErrors.slice(0, 2).join('｜')}`);

  console.log(`\n分支命中（以產品 caretH 實績計）：em 下限取勝 ${emTaken} 段／墨跡取勝 ${inkTaken} 段（共 ${rows.length} 段）`);
  if (BUGGY) console.log('BUGGY 態（摘除 em 下限）：本態**預期必紅**，紅的是下限段的 A1／A2 與 G1。');
  if (OUT) { try { (await import('node:fs')).writeFileSync(OUT, JSON.stringify({ mode: BUGGY ? 'buggy' : 'good', url: URL_, rows, fails }, null, 2)); } catch {} }

  if (fails.length) {
    console.log(`\n判定：FAIL（${fails.length} 條紅燈）`);
    for (const f of fails) console.log('  ✗ ' + f);
    process.exitCode = 1;
  } else {
    console.log(`\n判定：PASS（${rows.length} 段全綠；em 下限分支 ${emTaken} 段直擊、墨跡對照 ${inkTaken} 段、源碼鎖 S1–S4 成立）`);
  }
  await close();
}

main().catch((e) => {
  console.log('U5EM_PROBE=RED 探針自身異常（非斷言紅）：' + (e && e.message ? e.message : String(e)));
  process.exitCode = 1;
});
