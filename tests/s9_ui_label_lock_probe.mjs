/**
 * S9-D 按鈕標籤機械鎖（label lock）：把「標籤宣稱」與「真實實作狀態」釘在一起。
 *
 * 本倉的 data-requirement（live／pending:*）＋ title 是誠實債的賬面：掛 live＝告訴用戶
 * 「這顆點下去會做事」，掛 pending＝告訴用戶「這顆還沒做」。帳會過期——功能做完了標籤
 * 還掛 pending（低報：撒謊兼勸退用戶），或標籤掛 live 但點下去零反應（高報：比掛 pending
 * 更糟，用戶會以為是自己操作壞了）。本探針的職責是把「過期」變成 CI 紅燈，不靠人記。
 *
 * 三臂設計（鑑別力紀律：本檔自帶 BUGGY 對照臂，拔鎖必紅才算鎖真的存在）：
 *  靜態臂（Node，無瀏覽器）
 *   L1 標籤格式與代號唯一性（每顆鈕 data-requirement 為 live 或 pending:<代號>）。
 *   L2 掛 live 的鈕，其 cmd id 必須被真實接手：core.onCommand 的 switch case，或 ui
 *      handleCommand 的 `cmdId === '...'` 直分支且分支本體含真實副作用。只被 commandLog
 *      記帳而無分支＝零反應，判紅。
 *   L3 掛 live 且帶 data-payload 的鈕，payload 必須落到真實承接面（core 樣式欄值域／
 *      formatCellDisplay 分支／公式引擎可識別的函式名）。
 *   L4 掛 pending 的鈕：(a) 必須 disabled（CSS 的 [data-requirement^="pending"] 只是視覺，
 *      disabled 才是真停用）；(b) 不得有任何可觀察副作用（cmd id 不得出現在接手面）；
 *      (c) title 必須點名缺口主體（不得只寫「待實現」了事）。
 *   L5 帳面宣稱不得超譯：文案宣稱的數量（「支援 50+ 試算表函式」）必須能被程式碼點算，
 *      且每個函式名都要真的求值得出結果（不報 #NAME?）。撒謊的形容詞比缺功能更貴。
 *   L6 每顆 pending 鈕的缺口必須能在程式碼查到「確實沒實作」的實據：新增 pending 鈕若
 *      沒有登記查證規則，本條直接判紅（防「新增鈕繞過鎖」與「缺已補忘摘牌」兩種瞎法）。
 *   L7 title 宣稱的快捷鍵必須真的接線（title 寫 (Ctrl+B) 就必須在鍵盤處理器查得到 b）。
 *   L8 可見文案／title 的「動詞宣稱」必須在程式碼查得到兌現（白名單式：出現受管動詞就要
 *      登記證據規則）。實測揪出合併鈕舊文案「跨欄置中」——core 合併路徑不寫 align，屬高報。
 *   L9 第二個標籤面：js/qsheet-ui.js 用 createElement 建的動態控件（全選角、欄寬把手、
 *      分頁刪除、填滿把手、自動填滿）其 title 使用者也看得到，卻不在 data-requirement
 *      盤點內；逐顆釘死「接線還在＋動詞兌現」，新增未登記即判紅。
 *  BUGGY 對照臂：上述每條鎖各拔一次（純記憶體字串注入，不落工作樹、不動 git），必紅。
 *  真瀏覽器臂（CDP Input.dispatchMouseEvent 真滑鼠＋Input.dispatchKeyEvent 真鍵盤）
 *   B1 逐鈕真點下去：掛 live 的鈕必須有可觀察副作用（DOM／core 模型／commandLog／
 *      下載／檔案選取器／toast，六類至少一項改變）。需要前置狀態的鈕（排序、合併、貼上、
 *      復原、公式列 ✓✕）先走用戶路徑把狀態做出來（真拖曳選區、真打字、真複製）再點。
 *   B2 掛 pending 的鈕真點下去必須零副作用（連 commandLog 都不進——disabled 先擋）。
 *   B3 對照組（證明 B1 的量測器有鑑別力）：把一顆未實作的鈕在 DOM 上摘牌成 live＋拿掉
 *      disabled 後真點下去 → 必須測到零反應；測到「有反應」代表它其實已實作，靜態臂該改判。
 *
 * 用法：node tests/s9_ui_label_lock_probe.mjs
 *   env：S9L_HTTP_PORT（預設 8861）、S9L_CDP_PORT（預設 9261）、CHROME_BIN、
 *        S9L_SKIP_BROWSER=1（只跑靜態＋BUGGY 臂）
 *   對照臂注入：S9L_HTML／S9L_UI／S9L_CORE 指向被注入缺陷的工作樹副本即可（靜態臂讀取這三個）。
 *   靜態臂（L1–L4／L6–L9）只讀原始碼字串，不執行他人檔案；唯 L5 需要公式真值，走唯讀
 *   動態 import QSheetCore（不動任何檔案）。若他人在途卡讓 core 暫時無法 import，L5 會
 *   先紅——這是誠實的信號，不是本鎖的誤判，請以該卡修復為優先。
 */

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
// 真瀏覽器臂自起站的綁定自證（t_b3f6abac）：缺這行 import 時，B* 臂會在 runBrowserArm
// 起手即擲 `ensureOwnStaticServer is not defined`，被外層 catch 收成「B* 真瀏覽器臂可執行」
// 一條紅燈——本檔不在 gate 批次清單、只由 selfcheck:sheet 檢查 6 執行，故 t_b3f6abac
// 當時跑 20 支批次全綠仍漏掉此紅。PM forward-fix（合併態實錄：修前 selfcheck:sheet rc=1）。
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_PATH = process.env.S9L_HTML || path.join(ROOT, 'sheet.html');
const UI_PATH = process.env.S9L_UI || path.join(ROOT, 'js/qsheet-ui.js');
const CORE_PATH = process.env.S9L_CORE || path.join(ROOT, 'js/qsheet-core.js');
const FORMULA_PATH = process.env.S9L_FORMULA || path.join(ROOT, 'js/qsheet-formula.js');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const HTTP_PORT_BASE = Number(process.env.S9L_HTTP_PORT || 8861);
const CDP_PORT_BASE = Number(process.env.S9L_CDP_PORT || 9261);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 輸出匯流排：selfcheck 匯入時可關掉細節行，只留摘要。
let emit = (line) => console.log(line);

// ================================================================ 盤點器（唯一資料源）
//
// 盤點來源＝sheet.html 的靜態掃描（與 scripts/qsheet_s1_selfcheck.mjs 檢查 3 同一把尺：
// 凡 <button ... data-cmd=...> 都算一顆指令鈕）。逐鈕保留行號，證據才查得到座位。

function scanBtnsFromHtml(html) {
  const btns = [];
  const btnRe = /<button\b([^>]*)>/g;
  let m;
  while ((m = btnRe.exec(html)) !== null) {
    const attrs = m[1];
    if (!attrs.includes('data-cmd=')) continue;
    const attr = (k) => {
      const r = new RegExp(`${k}="([^"]*)"`).exec(attrs);
      return r ? r[1] : null;
    };
    btns.push({
      line: html.slice(0, m.index).split('\n').length,
      cmd: attr('data-cmd'),
      req: attr('data-requirement'),
      payload: attr('data-payload'),
      tab: attr('data-tab'),
      title: attr('title') || '',
      aria: attr('aria-label') || '',
      id: attr('id') || '',
      text: (() => {
        const end = html.indexOf('</button>', m.index);
        if (end < 0) return '';
        return html.slice(m.index + m[0].length, end)
          .replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      })(),
      disabled: /\bdisabled\b/.test(attrs.replace(/aria-disabled|data-\S*disabled\S*/g, '')),
    });
  }
  return btns;
}

function readSources() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const ui = fs.readFileSync(UI_PATH, 'utf8');
  const core = fs.readFileSync(CORE_PATH, 'utf8');
  return { btns: scanBtnsFromHtml(html), html, ui, core };
}

/** core.onCommand 的 switch case 集合＝「指令被真實接手」的第一權威來源。 */
function coreHandledCmds(core) {
  const i = core.indexOf('onCommand(cmdId');
  return new Set([...core.slice(i).matchAll(/case '([^']+)':/g)].map((x) => x[1]));
}

/**
 * ui handleCommand 的 `cmdId === '...'` 直分支。只有分支本體含真實副作用才算接手。
 * 副作用判定會往下一層解析本檔自訂函式（openFindBar／openSheetSaveAsDialog／startEdit…），
 * 否則「分支只做 openXxx()」會被誤判成空轉。反向也要嚴：core.onCommand 本身只是記帳轉發，
 * 若該 cmd 又不在 core case，轉發等於零反應（BUGGY 空接手臂抓的就是這個）。
 */
function uiHandledCmds(ui) {
  // 先掃一遍本檔自訂函式，標出「本體會動 DOM／動 core 實質方法」的那些（兩輪迭代到不動點）
  const fnBodies = new Map();
  for (const m of ui.matchAll(/\nfunction ([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g)) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let end = start;
    for (let i = start; i < ui.length; i++) {
      if (ui[i] === '{') depth++;
      else if (ui[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    fnBodies.set(m[1], ui.slice(start + 1, end));
  }
  const DIRECT = /\bcore\.(?!onCommand\b)[A-Za-z_]\w*\(|\.classList\.|\.style\.|textContent|createElement|\.append|\.remove\(|\.focus\(|downloadBlob|innerHTML|\.hidden\s*=|\.value\s*=|\.click\(|filePick\.click/;
  let effectful = new Set([...fnBodies].filter(([, b]) => DIRECT.test(b)).map(([n]) => n));
  for (let round = 0; round < 3; round++) {
    const next = new Set(effectful);
    for (const [name, body] of fnBodies) {
      if (next.has(name)) continue;
      for (const c of body.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (effectful.has(c[1])) { next.add(name); break; }
      }
    }
    if (next.size === effectful.size) break;
    effectful = next;
  }
  const handled = new Set();
  for (const m of ui.matchAll(/if \(cmdId === '([^']+)'\)/g)) {
    const start = m.index + m[0].length;
    const nxt = ui.slice(start).search(/if \(cmdId === '/);
    const body = ui.slice(start, nxt < 0 ? start + 1200 : start + nxt);
    if (DIRECT.test(body)) { handled.add(m[1]); continue; }
    for (const c of body.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
      if (effectful.has(c[1])) { handled.add(m[1]); break; }
    }
  }
  return handled;
}

/** 取 core 某個方法的本體字串（大括號配平），給 L8 查證「宣稱的效果有沒有真的寫」。 */
function methodBody(src, name) {
  const m = new RegExp(`\\n  ${name}\\s*\\(`).exec(src);
  if (!m) return '';
  let i = src.indexOf('{', m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i + 1, j); }
  }
  return '';
}

/** 取一顆鈕的可見文案（扣掉 svg 圖示與標籤）——scanBtnsFromHtml 已隨盤點一併抽出。 */
function visibleTextOf(_html, btn) {
  return btn.text || '';
}

/** 公式引擎可識別的函式名集合（case 'NAME' 形狀）。 */
function engineFnNames() {
  const src = fs.readFileSync(FORMULA_PATH, 'utf8');
  return new Set([...src.matchAll(/case '([A-Z][A-Z0-9_.]*)'/g)].map((x) => x[1]));
}

/** L5 用：每個函式名實際求值，不許出現 #NAME?（真跑公式引擎，不看註解）。 */
async function engineUnsupported(names) {
  const { QSheetCore, createEmptySheet } = await import(
    pathToFileURL(path.join(ROOT, 'js/qsheet-core.js')).href);
  const bad = [];
  for (const n of names) {
    const core = new QSheetCore({ fileName: 's9l.xlsx', sheets: [createEmptySheet('S1')] });
    core.setCellRaw(1, 1, 10);
    core.setCellRaw(2, 1, 20);
    core.setCellRaw(3, 1, '文字');
    core.setCellRaw(5, 1, `=${n}(A1:A3)`);
    const v = core.getEvaluatedValue(0, 5, 1);
    if (v.kind === 'error' && /NAME|UNKNOWN/i.test(String(v.value))) bad.push(`${n}→${v.value}`);
  }
  return bad;
}

// L6：每顆 pending 鈕的缺口查證規則。新增 pending 鈕時必須在這裡登記一條，否則 L6 判紅
// （故意做成白名單式：強迫每筆欠債都留下「憑什麼說自己沒做」的實據）。
const GAP_EVIDENCE = {
  'insert.chart': {
    claim: '圖表（插入圖表）',
    absent: (s) => !/insertChart|addChart|chartsheet|createChart/i.test(s.core + s.ui),
    basis: 'core／ui 零圖表寫入面；圖表只在 js/qsheet-xlsx.js 的降級記帳表被認識（chart 歸屬 unsupported）',
  },
  'insert.pivot': {
    claim: '樞紐分析表',
    absent: (s) => !/pivotTable\s*=|buildPivot|pivotCache\s*=|new Pivot/i.test(s.core + s.ui),
    basis: 'core／ui 零樞紐建構面；pivotTable／pivotCache 僅作為降級記帳類別存在',
  },
  'data.filter': {
    claim: '自動篩選',
    absent: (s) => !/autoFilter|hiddenRows|hiddenCols|filterRow|setRowHidden/i.test(s.core + s.ui),
    basis: 'core 的 state 無篩選欄、無隱藏列／欄機制，ui 無篩選 UI；篩選器（slicer／timeline）只在降級記帳表出現',
  },
  'data.validation': {
    claim: '資料驗證（下拉／規則）',
    absent: (s) => !/setDataValidation|dataValidations\s*=|validationRules|validateCell/i.test(s.core + s.ui),
    basis: 'core／ui 零驗證寫入面；dataValidation 僅作為 xlsx 匯入時的降級記帳類別存在',
  },
};

// ================================================================ 靜態臂
async function runStaticArmOn(base) {
  const local = [];
  const lcheck = (n, cond, d) => {
    local.push({ n, ok: !!cond, d });
    emit(`  ${cond ? '✓' : '✗'} ${n}｜${d}`);
  };
  const { btns, html, ui, core } = base;
  const coreCases = coreHandledCmds(core);
  const uiCases = uiHandledCmds(ui);
  const engineFns = engineFnNames();
  const handled = (cmd) => coreCases.has(cmd) || uiCases.has(cmd);
  const byCmd = new Map();
  for (const b of btns) {
    if (!byCmd.has(b.cmd)) byCmd.set(b.cmd, []);
    byCmd.get(b.cmd).push(b);
  }
  const live = btns.filter((b) => b.req === 'live');
  const pendings = btns.filter((b) => (b.req || '').startsWith('pending:'));

  // --- L1 標籤格式與代號唯一性 ---
  const badReq = btns.filter((b) => !(b.req === 'live' || /^pending:[A-Za-z0-9._-]+$/.test(b.req || '')));
  lcheck('L1 每顆指令鈕的 data-requirement 為 live 或 pending:<代號>',
    badReq.length === 0,
    badReq.length ? `不合格式：${badReq.map((b) => `${b.cmd}@L${b.line}="${b.req}"`).slice(0, 3).join('；')}`
      : `${btns.length} 顆鈕全合格式（live ${live.length}／pending ${pendings.length}）`);
  const codes = pendings.map((b) => b.req);
  lcheck('L1 每個 pending 代號只對應一顆鈕（代號＝賬戶，共用法會蓋帳）',
    new Set(codes).size === codes.length,
    `pending 代號 ${new Set(codes).size} 個／${codes.length} 顆鈕：${codes.join('、')}`);

  // --- L2 掛 live 的鈕必須被真實接手 ---
  const liveUnwired = [...byCmd.entries()]
    .filter(([cmd, bs]) => bs.every((b) => b.req === 'live') && !handled(cmd));
  lcheck('L2 掛 live 的鈕，其 cmd id 必被 core.onCommand case 或 ui handleCommand 直分支接手',
    liveUnwired.length === 0,
    liveUnwired.length
      ? `高報（掛 live 卻無人接手＝點了零反應）：${liveUnwired.map(([c, bs]) => `${c}@L${bs[0].line}`).join('、')}`
      : `${byCmd.size} 個 cmd id 全有接手面（core case ${coreCases.size} 條、ui 直分支 ${uiCases.size} 條）`);

  // --- L3 payload 必須落到真實承接面 ---
  const badPayload = [];
  for (const b of btns) {
    if (b.req !== 'live') continue;
    if (b.cmd === 'format.align' && b.payload && !['left', 'center', 'right'].includes(b.payload)) {
      badPayload.push(`${b.cmd}=${b.payload}@L${b.line}（applyStyleToSelection 寫 align 欄，渲染端只認 left/center/right）`);
    }
    if (b.cmd === 'format.numFmt' && b.payload
        && !new RegExp(`numFmt === '${b.payload}'`).test(core)) {
      badPayload.push(`${b.cmd}=${b.payload}@L${b.line}（formatCellDisplay 無此格式分支＝按了顯示不變）`);
    }
    if (b.cmd === 'formula.insert' && b.payload) {
      const fn = /^=([A-Z][A-Z0-9_.]*)/.exec(b.payload);
      if (fn && !engineFns.has(fn[1])) {
        badPayload.push(`${b.cmd}=${b.payload}@L${b.line}（公式引擎不識 ${fn[1]}，插入後必報 #NAME?）`);
      }
    }
  }
  lcheck('L3 掛 live 且帶 data-payload 的鈕，payload 必落真實承接面',
    badPayload.length === 0,
    badPayload.length ? badPayload.slice(0, 3).join('；')
      : 'align 三值對齊 core 值域、numFmt 四值對齊 formatCellDisplay 分支、formula.insert 六顆的函式名全在公式引擎 case 內');

  // --- L4 掛 pending 的鈕 ---
  const notDisabled = pendings.filter((b) => !b.disabled);
  lcheck('L4a 掛 pending 的鈕必須 disabled（CSS 只是視覺，disabled 才是真停用）',
    notDisabled.length === 0,
    notDisabled.length ? `未 disabled：${notDisabled.map((b) => `${b.cmd}@L${b.line}`).join('、')}`
      : `${pendings.length} 顆 pending 鈕全部 disabled（${pendings.map((b) => b.cmd).join('／')}）`);
  const pendWired = pendings.filter((b) => handled(b.cmd));
  lcheck('L4b 掛 pending 的鈕不得有任何可觀察副作用（cmd id 不得出現在接手面）',
    pendWired.length === 0,
    pendWired.length ? `低報（掛 pending 卻已接線＝已完成未摘牌）：${pendWired.map((b) => `${b.cmd}@L${b.line}`).join('、')}`
      : '四顆 pending 鈕的 cmd id 皆不在 core case 與 ui 直分支（轉發路徑只剩 commandLog 記帳）');
  const thinTitle = pendings.filter((b) => b.title.replace(/待實現/g, '').trim().length < 6);
  lcheck('L4c 掛 pending 的鈕，title 必須點名缺口主體（不得只寫「待實現」）',
    thinTitle.length === 0,
    thinTitle.length ? `title 太薄：${thinTitle.map((b) => `${b.cmd}@L${b.line}="${b.title}"`).join('、')}`
      : `四顆 pending 鈕 title 逐一寫明缺什麼：${pendings.map((b) => `${b.cmd}→「${b.title}」`).join('；')}`);

  // --- L5 數量宣稱必須可點算，且點得出來 ---
  const claims = [...html.matchAll(/(\d+)\s*\+\s*(?:試算表)?函式/g)];
  const overclaim = claims.filter((c) => Number(c[1]) > engineFns.size);
  lcheck('L5 文案宣稱的函式數量必須 ≤ 公式引擎真實可辨識名稱數（數字要能點算）',
    overclaim.length === 0,
    overclaim.length
      ? `超譯：文案宣稱 ${overclaim.map((c) => c[1] + '+')} 函式，公式引擎實查 ${engineFns.size} 個 case（宣稱查無實據＝撒謊）`
      : `宣稱 ${claims.map((c) => c[1] + '+').join('、') || '（無數量宣稱）'}｜公式引擎實查 ${engineFns.size} 個可辨識名稱，宣稱站得住`);
  const unsupported = await engineUnsupported([...engineFns]);
  lcheck('L5 公式引擎每個可識別名稱都真的求值得出結果（不得掛著名字報 #NAME?）',
    unsupported.length === 0,
    unsupported.length ? `報錯：${unsupported.slice(0, 5).join('、')}`
      : `${engineFns.size} 個名稱逐一以 =NAME(A1:A3) 實跑，無一報 #NAME?`);

  // --- L6 pending 缺口必須查得到實據（白名單式：新增鈕未登記即判紅） ---
  const gapFails = [];
  for (const b of pendings) {
    const rule = GAP_EVIDENCE[b.cmd];
    if (!rule) {
      gapFails.push(`${b.cmd}@L${b.line}（新增 pending 鈕未登記缺口查證規則——每筆欠債都得留下「憑什麼說自己沒做」）`);
      continue;
    }
    if (!rule.absent({ core, ui, html })) {
      gapFails.push(`${b.cmd}@L${b.line}（程式碼已出現「${rule.claim}」的實作跡象，掛 pending＝低報，請摘牌並補 live 證據）`);
    }
  }
  lcheck('L6 每顆 pending 鈕的缺口都能在程式碼查到「確實沒實作」的實據',
    gapFails.length === 0,
    gapFails.length ? gapFails.slice(0, 3).join('；')
      : pendings.map((b) => `${b.cmd}：${GAP_EVIDENCE[b.cmd].basis}`).join('；'));

  // --- L7 title 宣稱的快捷鍵必須真的接線 ---
  // 鍵盤綁定的權威來源：ui 網格鍵盤處理器裡的 `e.key.toLowerCase() === 'x'`／`e.key === 'Enter'`
  // 字面量。先把它們收成集合，再逐條對 title 上宣稱的括號鍵——title 寫 (Ctrl+K) 就必須查得到 k。
  const boundKeys = new Set([...ui.matchAll(/e\.key\.toLowerCase\(\)\s*===\s*'([a-z])'/g)].map((m) => m[1]));
  const boundSpecial = new Set([...ui.matchAll(/e\.key === '([A-Za-z0-9]+)'/g)].map((m) => m[1].toLowerCase()));
  const keyBad = [];
  for (const b of btns) {
    const m = /\((Ctrl\+)?(?:Shift\+)?([A-Za-z]{1,2}|Enter|Esc|Escape|F\d)\)/.exec(b.title);
    if (!m) continue;
    const claim = m[2];
    const isLetter = /^[A-Za-z]$/.test(claim) && !['enter', 'esc', 'escape'].includes(claim.toLowerCase());
    const isFunc = /^F\d$/.test(claim);
    if (isLetter) {
      if (!boundKeys.has(claim.toLowerCase())) {
        keyBad.push(`${b.cmd}@L${b.line} title 宣稱 (${m[2]})，但鍵盤處理器查無 e.key.toLowerCase()==='${claim.toLowerCase()}'`);
      }
    } else if (isFunc) {
      if (!boundSpecial.has(claim.toLowerCase())) {
        keyBad.push(`${b.cmd}@L${b.line} title 宣稱 (${claim})，但鍵盤處理器查無對應按鍵`);
      }
    } else {
      const k = claim.toLowerCase() === 'esc' ? 'escape' : claim.toLowerCase();
      if (!boundSpecial.has(k)) {
        keyBad.push(`${b.cmd}@L${b.line} title 宣稱 (${claim})，但鍵盤處理器查無 '${k}'`);
      }
    }
  }
  lcheck('L7 title 宣稱的快捷鍵必須真的接線（title 寫 Ctrl+B 就必須收得到 Ctrl+B）',
    keyBad.length === 0,
    keyBad.length ? keyBad.slice(0, 3).join('；')
      : `已綁定鍵 ${[...boundKeys].sort().join('')}＋功能鍵 ${[...boundSpecial].sort().join('/')}；title 上的 (Ctrl+B)(Ctrl+I)(Ctrl+U)(Ctrl+Z)(Ctrl+Y)(Ctrl+S)(Enter)(Esc) 逐條查得到實據`);

  // --- L8 可見文案宣稱的「額外效果」必須在程式碼查得到（帳面動詞要兌現）---
  //
  // 與 L5 同理：文案把沒做到的事說成做到了，比缺功能更貴。L5 管「數量」，L8 管「動詞」。
  // 白名單式：文案出現 WATCHWORDS 任一動詞，就必須在 CLAIM_RULES 登記一條兌現證據規則，
  // 沒登記即判紅（防新增宣稱繞鎖）。本卡實測揪出的第一條：合併鈕舊文案寫「跨欄置中」，
  // 但 core.toggleMergeSelection() 本體 675 字元內align／center 零出現——只合併不置中，
  // 屬高報，已把文案改成「合併儲存格」並在 title 寫明不會自動置中。
  const WATCHWORDS = ['置中', '多種格式', '跨表', '自動'];
  const CLAIM_RULES = [
    {
      cmd: 'format.merge', word: '置中',
      holds: () => /align|center/.test(methodBody(core, 'toggleMergeSelection')),
      basis: '若文案宣稱置中，core.toggleMergeSelection 必須真的寫 align 欄（實測：該方法不寫 align，故文案不得出現「置中」）',
    },
    {
      cmd: 'format.align', word: '置中',
      holds: () => /applyStyleToSelection\(\{ align: payload \}\)/.test(core) && /align: 'center'|data-payload="center"/.test(core + html),
      basis: '置中對齊鈕：core case format.align→applyStyleToSelection({align:payload})，渲染端 td.style.textAlign 消費',
    },
    {
      cmd: 'file.saveAs', word: '多種格式',
      holds: () => (ui.match(/<option value="[a-z]+"/g) || []).length >= 2,
      basis: '另存新檔對話框的格式選單確實列出多種格式（實測 6 種：xlsx／ods／csv／tsv／json／html）',
    },
    {
      cmd: 'formula.autosum', word: '自動',
      holds: () => /insertAutoSum\(\)/.test(core) && /=SUM\(/.test(methodBody(core, 'insertAutoSum')),
      basis: '自動加總鈕：core.insertAutoSum 會向上偵測連續數值區間並寫入 =SUM(...)（宣稱的「自動偵測範圍」站得住）',
    },
  ];
  const claimFails = [];
  for (const b of btns) {
    if (b.req !== 'live') continue;
    const visible = visibleTextOf(html, b);
    const said = `${visible} ${b.title} ${b.aria}`;
    for (const w of WATCHWORDS) {
      if (!said.includes(w)) continue;
      const rule = CLAIM_RULES.find((r) => r.cmd === b.cmd && r.word === w);
      if (!rule) {
        claimFails.push(`${b.cmd}@L${b.line}（文案出現動詞「${w}」但未登記兌現證據規則——每句宣稱都得留下查證路徑）`);
      } else if (!rule.holds()) {
        claimFails.push(`${b.cmd}@L${b.line}（文案宣稱「${w}」但程式碼查無兌現：${rule.basis}）`);
      }
    }
  }
  lcheck('L8 可見文案／title 宣稱的額外效果必須在程式碼查得到兌現（動詞要兌現）',
    claimFails.length === 0,
    claimFails.length ? claimFails.slice(0, 3).join('；')
      : `已登記並逐條查證：${CLAIM_RULES.map((r) => `${r.cmd}「${r.word}」`).join('、')}（合併鈕舊文案「跨欄置中」因 core 不寫 align 已改為「合併儲存格」）`);

  // --- L9 第二個標籤面：js/qsheet-ui.js 動態建的控件，title 是跑在瀏覽器上的 tooltip ---
  //
  // 病識：盤點只掃 sheet.html 的 <button>，但 ui 另用 createElement 建了動態控件（全選角、
  // 欄寬把手、分頁刪除 ×、填滿把手、自動填滿），它們的 title 使用者真的看得到，卻完全不在
  // data-requirement 盤點範圍內＝標籤鎖的漏洞。這裡登記每一顆的「憑什麼判定」，並釘死兩件事：
  // (a) 事件接線必須還在（接線被拆＝點了沒反應的高報）、(b) title 的動詞宣稱必須在 handler
  // 本體查得到兌現（例：title 寫「雙擊自動最適欄寬」，dblclick handler 就必須真的 call
  // autoFitColumnWidth）。新增動態控件而未登記，本條判紅（與 L6 同思路：每句宣稱都要留查證路徑）。
  const DYNAMIC_LABELS = [
    {
      owner: 'corner', label: '全選工作表', event: 'click',
      wire: /corner\.addEventListener\('click'/,
      兌現: ['setSelection'],
      basis: 'corner.addEventListener click→core.setSelection(1,1,visibleRows,visibleCols)＝選取整表，宣稱兌現',
    },
    {
      owner: 'resizer', label: '雙擊自動最適欄寬', event: 'dblclick',
      wire: /resizer\.addEventListener\('dblclick'/,
       兌現: ['autoFitColumnWidth'],
      basis: 'resizer dblclick→autoFitColumnWidth(c)，title 宣稱的雙擊最適化真有實作',
    },
    {
      owner: 'del', label: '刪除此工作表', event: 'click',
      wire: /del\.addEventListener\('click'/,
       兌現: ['deleteSheet'],
      basis: '分頁刪除鈕 click→core.deleteSheet(idx)，且多分頁才掛（單分頁不給刪除入口）',
    },
    {
      owner: 'fillHandleEl', label: '雙擊快速向下填滿', event: 'dblclick',
      wire: /fillHandleEl\.addEventListener\('dblclick'/,
       兌現: ['executeAutoFill'],
      basis: '填滿把手 dblclick→探測相鄰欄連續資料列後 executeAutoFill(...)；無連續資料時 showToast 誠實回報',
    },
    {
      owner: 'autoFillBtnEl', label: '自動填滿選項', event: 'click',
      wire: /autoFillBtnEl\.addEventListener\('click'/,
       兌現: ['executeAutoFill'],
      basis: '自動填滿鈕 click→開四項選單（複製／數列／僅格式／不含格式），逐項 executeAutoFill 重套',
    },
  ];
  const dynFails = [];
  for (const d of DYNAMIC_LABELS) {
    if (!ui.includes(`${d.owner}.title = '${d.label}'`)
      && !new RegExp(`${d.owner}\\.title\\s*=\\s*['"\`][^'"\`]*${d.label}`).test(ui)) {
      dynFails.push(`${d.owner}（title 已不再是「${d.label}」——請同步更新本條登記，別讓鎖吃舊賬）`);
      continue;
    }
    if (!d.wire.test(ui)) {
      dynFails.push(`${d.owner}（title 仍宣稱「${d.label}」但 ${d.event} 接線已消失＝高報，點了沒反應）`);
      continue;
    }
    const missing = d.兌現.filter((tok) => !new RegExp(`${tok}\\s*\\(`).test(ui));
    if (missing.length) {
      dynFails.push(`${d.owner}（title 宣稱「${d.label}」卻查無 ${missing.join('／')} 的呼叫＝動詞未兌現）`);
    }
  }
  // 反向鎖：動態建的控件若掛了「待實現／尚未」字樣卻沒有對應 pending 標記，屬未登記的欠債。
  const dynUndeclared = [...ui.matchAll(/\.title\s*=\s*['"]([^'"]*(?:待實現|尚未|尚待)[^'"]*)['"]/g)].map((m) => m[1]);
  if (dynUndeclared.length) {
    dynFails.push(`動態控件掛了未登記的待實現 title：${dynUndeclared.join('、')}（動態面也必須留欠債登記）`);
  }
  lcheck('L9 js/qsheet-ui.js 動態控件的 title 宣稱必須查得到接線與兌現（第二個標籤面）',
    dynFails.length === 0,
    dynFails.length ? dynFails.slice(0, 3).join('；')
      : `已逐顆查證 ${DYNAMIC_LABELS.length} 個動態控件：${DYNAMIC_LABELS.map((d) => `${d.owner}「${d.label}」`).join('、')}（全選／雙擊最適欄寬／刪除分頁／雙擊快速填滿／自動填滿選項）`);

  // --- 盤點總數（既有檢查 3 的賬要對得上） ---
  // 69＝v12 設計分頁落地後的真盤點（63 顆＋tab.switch 設計鈕 1＋design.themeColor 4＋
  // design.openMarket 1）。賬面對不上＝有鈕新增未登記或消失未除帳，照樣判紅。
  lcheck('總數 盤點到 69 顆指令鈕（v12 設計分頁＋6；與 sheet.html 盤點器同一把尺）',
    btns.length === 69, `實盤 ${btns.length} 顆（live ${live.length}／pending ${pendings.length}）`);

  return local;
}

async function runStaticArm() {
  const base = readSources();
  return { local: await runStaticArmOn(base), base };
}

// ================================================================ BUGGY 對照臂（拔鎖必紅）
function buggyVariants(base) {
  const { html, ui, core } = base;
  const mk = (name, v) => {
    // 注入必須真的改變字串：替換字面量若因上游改動而失配，注入變成空動作，
    // 對照臂就等於沒跑——這種「假對照」必須當場丟錯，不能默認通過。
    const changed = v.html !== html || v.ui !== ui || v.core !== core;
    if (!changed) throw new Error(`BUGGY 對照臂注入失配（對照失效）：${name}`);
    return { name, ...v };
  };
  return [
    mk('BUGGY 高報（未實作的 data.filter 摘牌改 live）', {
      html: html.replace('disabled data-cmd="data.filter" data-requirement="pending:X4-filter"',
        'data-cmd="data.filter" data-requirement="live"'),
      ui, core,
    }),
    mk('BUGGY 低報（圖表已接到 core 但標籤仍掛 pending）', {
      html, ui,
      core: core.replace("case 'sheet.addSheet': this.addSheet(); break;",
        "case 'sheet.addSheet': this.addSheet(); break;\n      case 'insert.chart': this.notify('chart'); break;"),
    }),
    mk('BUGGY 假停用（pending 鈕拔掉 disabled）', {
      html: html.replace('disabled data-cmd="insert.pivot"', 'data-cmd="insert.pivot"'),
      ui, core,
    }),
    mk('BUGGY 薄文（pending title 抽掉缺口說明）', {
      html: html.replace('title="待實現（自動篩選）"', 'title="待實現"'),
      ui, core,
    }),
    mk('BUGGY 超譯（宣稱 500+ 函式）', {
      html: html.replace('支援 50+ 試算表函式', '支援 500+ 試算表函式'),
      ui, core,
    }),
    mk('BUGGY 繞鎖（新增 pending 鈕未登記缺口實據規則）', {
      html: html.replace('      <!-- 公式 -->',
        '      <button class="qs-btn" disabled data-cmd="data.slicer" data-requirement="pending:X9-slicer" title="待實現（切片器）" aria-label="切片器">切片器</button>\n      <!-- 公式 -->'),
      ui, core,
    }),
    mk('BUGGY 空接手（ui 直分支變成只轉發、實作拔掉）', {
      html,
      ui: ui.replace("  if (cmdId === 'data.find') { openFindBar(); return core.onCommand(cmdId, payload, requirement); }",
        "  if (cmdId === 'data.find') { return core.onCommand(cmdId, payload, requirement); }"),
      core,
    }),
    mk('BUGGY 假快捷鍵（title 改寫 Ctrl+K 但鍵盤處理器沒接）', {
      html: html.replace('data-requirement="live" title="儲存為 .xlsx (Ctrl+S)"',
        'data-requirement="live" title="儲存為 .xlsx (Ctrl+K)"'),
      ui, core,
    }),
    mk('BUGGY 假 payload（numFmt 掛一個引擎不識的格式）', {
      html: html.replace('data-cmd="format.numFmt" data-payload="percent"',
        'data-cmd="format.numFmt" data-payload="accounting"'),
      ui, core,
    }),
    mk('BUGGY 文案超譯（合併鈕改回宣稱「跨欄置中」但 core 不寫 align）', {
      html: html.replace('<span>合併儲存格</span>', '<span>跨欄置中</span>'),
      ui, core,
    }),
    mk('BUGGY 宣稱繞鎖（文案出現未登記動詞「跨表」）', {
      html: html.replace('<span>清除值</span>', '<span>清除值（含跨表參照）</span>'),
      ui, core,
    }),
    mk('BUGGY 動態高報（欄寬把手拆掉 dblclick 接線，title 仍宣稱雙擊自動最適欄寬）', {
      html, ui: ui.replace("resizer.addEventListener('dblclick', (e) => {",
        "resizer.addEventListener('contextmenu', (e) => {"),
      core,
    }),
  ];
}

async function runBuggyArm(base) {
  const local = [];
  // 對照臂的逐條輸出先壓掉（拔鎖本來就該紅，逐條 ✗ 會和主臂紅燈混淆），
  // 只在每個變體印一行「抓到幾條」。
  const outerEmit = emit;
  emit = () => {};
  for (const v of buggyVariants(base)) {
    const arm = await runStaticArmOn({ btns: scanBtnsFromHtml(v.html), html: v.html, ui: v.ui, core: v.core });
    const red = arm.filter((r) => !r.ok);
    // 拔鎖必紅＝這個變體一定要被抓到；red 空＝鎖漏抓（無鑑別力），本條記紅。
    if (red.length === 0) {
      local.push({ n: v.name, ok: false, d: '拔鎖後全綠＝該條鎖無鑑別力（不接受裝飾鎖）' });
    } else {
      local.push({ n: v.name, ok: true, d: `拔鎖變紅 ${red.length} 條：${red.map((r) => r.n.split('（')[0]).join('、')}` });
    }
  }
  emit = outerEmit;
  for (const r of local) outerEmit(`  ${r.ok ? '✓' : '✗'} ${r.n}｜${r.d}`);
  return local;
}

// ================================================================ 真瀏覽器臂（CDP 真滑鼠）

function portBusy(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(true));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, '127.0.0.1');
  });
}

async function pickPort(base, label) {
  for (const p of [base, base + 10, base + 20, base + 30]) {
    if (!(await portBusy(p))) {
      if (p !== base) console.log(`  [NOTE] ${label} ${base} 已被佔用，改用 ${p}`);
      return p;
    }
    console.log(`  [NOTE] ${label} ${p} 已被佔用，跳過`);
  }
  throw new Error(`找不到可用的 ${label}（試過 ${base}~${base + 30}）`);
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
      else if (d.method) this.events.push(d.method);
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const i = ++this.id;
      this.pending.set(i, resolve);
      this.ws.send(JSON.stringify({ id: i, method, params }));
      setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(`頁面例外：${r.result.exceptionDetails.text}`);
    if (r.error) throw new Error(`CDP 錯誤：${JSON.stringify(r.error)}`);
    return r.result?.result?.value;
  }
  drainEvents(prefix) {
    const hits = this.events.filter((m) => m.startsWith(prefix));
    this.events = this.events.filter((m) => !m.startsWith(prefix));
    return hits;
  }
}

// 頁面側量測器（字串注入，不落工作樹檔案）：把一顆鈕的真點擊包成前後快照。
const SNAP_FN = `(() => {
  const txt = (id) => { const n = document.getElementById(id); return n ? (n.value !== undefined && n.tagName === 'INPUT' ? n.value : n.textContent) : null; };
  window.__s9lSnap = () => {
    const c = window.QSheetShell && window.QSheetShell.core;
    if (!c) return null;
    const sh = c.activeSheet;
    let cells = 0, sig = 0;
    for (const [k, v] of sh.cells.entries()) { cells++; for (const ch of (v.raw || '') + k) sig = (sig * 31 + ch.charCodeAt(0)) >>> 0; }
    const tds = Array.from(document.querySelectorAll('td.qs-cell'));
    return {
      cells, sig,
      merges: (sh.merges || []).length,
      sheetCount: c.sheets.length,
      sheetTabCount: document.querySelectorAll('.qs-sheet-tab').length,
      zoom: c.state.zoom,
      gridlines: c.state.showGridlines,
      freeze: c.state.freezeTopRow,
      activeTab: c.state.activeTab,
      logLen: c.commandLog.length,
      lastCmd: c.commandLog.length ? c.commandLog[c.commandLog.length - 1].cmdId : '',
      clipboardSig: c.clipboard ? (c.clipboard.mode + ':' + c.clipboard.rows + 'x' + c.clipboard.cols + ':' + c.clipboard.originR + ',' + c.clipboard.originC) : 'none',
      dirty: !!c.state.dirty,
      fileName: c.state.fileName,
      readOnly: !!c.state.readOnly,
      sel: [c.state.selection.r1, c.state.selection.c1, c.state.selection.r2, c.state.selection.c2].join(':'),
      toast: txt('qs-toast') || '',
      toastShown: (document.getElementById('qs-toast') || { classList: { contains: () => false } }).classList.contains('show'),
      findOpen: (document.getElementById('qs-find-bar') || { classList: { contains: () => false } }).classList.contains('open'),
      findStatus: txt('qs-find-status') || '',
      picker: !!document.querySelector('.qs-fx-picker'),
      saveAs: !!document.getElementById('qs-saveas-dialog'),
      dialogOpen: !!document.querySelector('.qs-dialog-overlay'),
      editorOpen: (document.getElementById('qs-cell-editor') || { classList: { contains: () => false } }).classList.contains('open'),
      editorVal: txt('qs-cell-editor') || '',
      fxVal: txt('qs-formula-input') || '',
      tdSig: tds.slice(0, 60).map((td) => td.textContent + '|' + (td.getAttribute('style') || '')).join('~'),
      tdCount: tds.length,
      panelSig: Array.from(document.querySelectorAll('.qs-panel')).map((p) => p.classList.contains('active')).join(','),
      tabAria: Array.from(document.querySelectorAll('.qs-tab-btn')).map((b) => b.getAttribute('aria-selected')).join(','),
      btnActive: ['btn-bold', 'btn-italic', 'btn-underline', 'btn-gridlines', 'btn-freeze']
        .map((id) => { const n = document.getElementById(id); return id + '=' + (n ? n.classList.contains('active') : 'x'); }).join(','),
    };
  };
  window.__s9lClearToast = () => {
    const t = document.getElementById('qs-toast');
    if (t) { t.textContent = ''; t.classList.remove('show'); }
  };
  window.__s9lPoint = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), disabled: !!el.disabled };
  };
  window.__s9lCellPoint = (r, c) => {
    const el = document.querySelector('td.qs-cell[data-r="' + r + '"][data-c="' + c + '"]');
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  };
  window.__s9lRelabel = (sel, req, disabled) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.setAttribute('data-requirement', req);
    if (disabled) el.setAttribute('disabled', ''); else el.removeAttribute('disabled');
    return true;
  };
  // 把堆疊清乾淨：快照從零開始，避免前一顆鈕的殘留干擾下一顆的差分
  window.__s9lResetUndo = () => {
    const c = window.QSheetShell.core;
    c.undoStack.length = 0; c.redoStack.length = 0;
    return true;
  };
  return true;
})()`;

/**
 * 逐鈕查證表（掛 live 的每一顆鈕＝每一個 DOM 座位，一條不缺）。
 *
 * 產生方式：以 sheet.html 的 <button data-cmd> 逐座位展開（65 顆 live 座位全覆蓋，含同 cmd
 * 的重複座位——插入／公式／資料／檢視分頁上的複製鈕、分頁列的 + 鈕、v12 設計分頁的四顆主題色
 * 與模板市場鈕）。每條的 why＝憑什麼判定
 * 這顆算「真的有反應」：寫明真實副作用落在哪一欄（DOM 樣式／模型 cells／commandLog／下載／
 * 檔案選取器／toast 六類之一）。setup＝先用用戶路徑（真滑鼠選格、真拖曳選區、真打字、真複製）
 * 把「這顆鈕要有意義」的前置狀態做出來，否則 contextual no-op（單格排序、空剪貼簿貼上）會被
 * 誤判成高報。panel＝這顆鈕藏在哪個 Ribbon 分頁，量測前先用真滑鼠點該分頁把它露出。
 */
const LIVE_CASES = [
  { cmd: 'file.saveXlsx', key: 'file.saveXlsx#0', setup: 'type', why: 'ui handleCommand→exportXlsxBytes＋downloadBlob＋toast「已匯出…」；下載事件與 toast 皆使用者可觀察' },
  { cmd: 'edit.undo', key: 'edit.undo#0', setup: 'typeUndo', why: 'core.undo() 還原上一個快照→cells 指紋回到打字前（真打字→真復原，全程用戶路徑）' },
  { cmd: 'edit.redo', key: 'edit.redo#0', setup: 'typeThenUndo', why: 'core.redo() 重做→cells 指紋再次改變（真打字→真復原→真重做）' },
  { cmd: 'file.open', key: 'file.open#0', setup: 'none', why: 'ui filePick.click()→瀏覽器生出檔案選取器（CDP Page.fileChooserOpened 事件可觀察）' },
  { cmd: 'file.saveAs', key: 'file.saveAs#0', setup: 'none', why: 'ui openSheetSaveAsDialog→#qs-saveas-dialog 真 DOM 節點出現' },
  { cmd: 'file.saveCsv', key: 'file.saveCsv#0', setup: 'none', why: 'ui exportCsvText→downloadBlob＋toast「已匯出….csv」' },
  { cmd: 'tab.switch', key: 'tab.switch#0', tabBtn: 'tab-home', setup: 'activateData', why: 'ui 切 .qs-panel.active／aria-selected＋core state.activeTab（資料→常用，面板指紋必變）' },
  { cmd: 'tab.switch', key: 'tab.switch#1', tabBtn: 'tab-insert', setup: 'activateHome', why: 'ui 切面板（常用→插入）：.qs-panel.active／aria-selected／state.activeTab 三處同步改變' },
  { cmd: 'tab.switch', key: 'tab.switch#2', tabBtn: 'tab-design', setup: 'activateHome', why: 'ui 切面板（常用→設計，v12 新分頁）：.qs-panel.active／aria-selected／state.activeTab 三處同步改變' },
  { cmd: 'tab.switch', key: 'tab.switch#3', tabBtn: 'tab-formulas', setup: 'activateHome', why: 'ui 切面板（常用→公式）：面板指紋與 state.activeTab 改變' },
  { cmd: 'tab.switch', key: 'tab.switch#4', tabBtn: 'tab-data', setup: 'activateHome', why: 'ui 切面板（常用→資料）：面板指紋與 state.activeTab 改變' },
  { cmd: 'tab.switch', key: 'tab.switch#5', tabBtn: 'tab-view', setup: 'activateHome', why: 'ui 切面板（常用→檢視）：面板指紋與 state.activeTab 改變' },
  { cmd: 'design.themeColor', key: 'design.themeColor#0', payload: '#107c41|#e6f4ea', panel: 'tab-design', setup: 'type', why: 'v12 設計分頁主題色（經典翠綠）：ui handleCommand→core._pushUndo＋第 1 列 cells 寫入 bold/bg/color→tdSig（td style）與 dirty 改變' },
  { cmd: 'design.themeColor', key: 'design.themeColor#1', payload: '#185abd|#ebf3fc', panel: 'tab-design', setup: 'type', why: '同上（商務藍調）：第 1 列樣式落地→tdSig 改變' },
  { cmd: 'design.themeColor', key: 'design.themeColor#2', payload: '#c2410c|#ffedd5', panel: 'tab-design', setup: 'type', why: '同上（暖橘分析）：第 1 列樣式落地→tdSig 改變' },
  { cmd: 'design.themeColor', key: 'design.themeColor#3', payload: '#334155|#e2e8f0', panel: 'tab-design', setup: 'type', why: '同上（深灰專業）：第 1 列樣式落地→tdSig 改變' },
  { cmd: 'design.openMarket', key: 'design.openMarket#0', panel: 'tab-design', embed: true, setup: 'none', why: 'v12 模板市場鈕：嵌入態（?embed=1）點下去必走 showToast 誠實告知「嵌入模式不允許跳離」＋core.onCommand blockedInEmbed——toast 文字與 show 類別為可觀察效果；非嵌入態會整頁導航 templates.html，量測器會把「導航成功」誤記成「量測擲錯」，故座位固定在嵌入態量測（跳離本體由 v12_embed_probe 實測）' },
  { cmd: 'edit.paste', key: 'edit.paste#0', panel: 'tab-home', setup: 'copyAt', why: 'core.pasteAtSelection 寫入剪貼簿內容→cells 指紋改變' },
  { cmd: 'edit.cut', key: 'edit.cut#0', panel: 'tab-home', setup: 'type', why: 'core.copySelection(cut) 建剪貼簿＋onCommand 記一筆（模型狀態改變）' },
  { cmd: 'edit.copy', key: 'edit.copy#0', panel: 'tab-home', setup: 'type', why: 'core.copySelection 建剪貼簿＋onCommand 記一筆（模型狀態改變）' },
  { cmd: 'format.bold', key: 'format.bold#0', panel: 'tab-home', setup: 'type', why: 'core.toggleStyleFlag(bold)→applyStyleToSelection 寫 bold→td.style.fontWeight 改變' },
  { cmd: 'format.italic', key: 'format.italic#0', panel: 'tab-home', setup: 'type', why: 'core.toggleStyleFlag(italic)→td.style.fontStyle 改變' },
  { cmd: 'format.underline', key: 'format.underline#0', panel: 'tab-home', setup: 'type', why: 'core.toggleStyleFlag(underline)→td.style.textDecoration 改變' },
  { cmd: 'format.align', key: 'format.align left', payload: 'left', panel: 'tab-home', setup: 'alignRightFirst', why: '先真點「靠右」再真點「靠左」→td.style.textAlign 由 right 回 left（證明三顆各自真寫入）' },
  { cmd: 'format.align', key: 'format.align center', payload: 'center', panel: 'tab-home', setup: 'type', why: 'core.applyStyleToSelection(align=center)→td.style.textAlign 改變' },
  { cmd: 'format.align', key: 'format.align right', payload: 'right', panel: 'tab-home', setup: 'type', why: 'core.applyStyleToSelection(align=right)→td.style.textAlign 改變' },
  { cmd: 'format.merge', key: 'format.merge#0', panel: 'tab-home', setup: 'dragA1B3', why: 'core.toggleMergeSelection→sheet.merges 多一筆＋跨欄 td 的 colSpan 改變' },
  { cmd: 'format.numFmt', key: 'format.numFmt currency', payload: 'currency', panel: 'tab-home', setup: 'number', why: 'core.applyStyleToSelection(numFmt)→formatCellDisplay 換算→td.textContent 出現 NT$' },
  { cmd: 'format.numFmt', key: 'format.numFmt percent', payload: 'percent', panel: 'tab-home', setup: 'number', why: '同上→td.textContent 由純小數變成百分比字串' },
  { cmd: 'format.numFmt', key: 'format.numFmt int', payload: 'int', panel: 'tab-home', setup: 'numberBig', why: '同上→千分位逗號進 td.textContent' },
  { cmd: 'format.numFmt', key: 'format.numFmt number', payload: 'number', panel: 'tab-home', setup: 'numberBig', why: '同上→兩位小數進 td.textContent' },
  { cmd: 'sheet.insertRow', key: 'sheet.insertRow home', panel: 'tab-home', setup: 'type', why: 'core.insertRowAt→整列下移（cells 指紋與 tdCount 改變）' },
  { cmd: 'sheet.deleteRow', key: 'sheet.deleteRow home', panel: 'tab-home', setup: 'twoRows', why: 'core.deleteRowAt→該列消失（cells 指紋改變）' },
  { cmd: 'sheet.insertCol', key: 'sheet.insertCol home', panel: 'tab-home', setup: 'type', why: 'core.insertColAt→整欄右移（cells 指紋改變）' },
  { cmd: 'formula.autosum', key: 'formula.autosum home', panel: 'tab-home', setup: 'numberStack', why: 'core.insertAutoSum→setCellRaw 寫入 =SUM(...) 公式格' },
  { cmd: 'edit.clear', key: 'edit.clear#0', panel: 'tab-home', setup: 'type', why: 'core.clearSelection(false)→該格 raw 清空（cells 指紋改變，樣式保留）' },
  { cmd: 'edit.clearAll', key: 'edit.clearAll#0', panel: 'tab-home', setup: 'styled', why: 'core.clearSelection(true)→整格刪除含樣式（cells 指紋改變）' },
  { cmd: 'data.sortAsc', key: 'data.sortAsc home', panel: 'tab-home', setup: 'unsortedCol', why: 'core.sortSelection(true)→整列搬位（cells 指紋改變）' },
  { cmd: 'data.find', key: 'data.find#0', panel: 'tab-home', setup: 'none', why: 'ui openFindBar→#qs-find-bar 取得 .open（真 DOM 類別改變）' },
  { cmd: 'sheet.insertRow', key: 'sheet.insertRow insert', panel: 'tab-insert', setup: 'type', why: '插入分頁的同名鈕→core.insertRowAt 真寫入（與常用分頁那顆同 cmd、不同座位）' },
  { cmd: 'sheet.deleteRow', key: 'sheet.deleteRow insert', panel: 'tab-insert', setup: 'twoRows', why: '插入分頁的同名鈕→core.deleteRowAt 真寫入' },
  { cmd: 'sheet.insertCol', key: 'sheet.insertCol insert', panel: 'tab-insert', setup: 'type', why: '插入分頁的同名鈕→core.insertColAt 真寫入' },
  { cmd: 'sheet.deleteCol', key: 'sheet.deleteCol#0', panel: 'tab-insert', setup: 'twoCols', why: 'core.deleteColAt→該欄消失（cells 指紋改變）' },
  { cmd: 'sheet.addSheet', key: 'sheet.addSheet insert', panel: 'tab-insert', setup: 'none', why: 'core.addSheet→sheets.length+1＋分頁列多一顆' },
  { cmd: 'formula.autosum', key: 'formula.autosum formulas', panel: 'tab-formulas', setup: 'numberStack', why: '公式分頁的 SUM 鈕→core.insertAutoSum 寫入公式格' },
  { cmd: 'formula.insert', key: 'formula.insert#0', payload: '=AVERAGE()', panel: 'tab-formulas', setup: 'selectA1', why: 'ui startEdit(r,c,"=AVERAGE()")→儲存格編輯器 open＋值為公式（真 DOM＋編輯態）' },
  { cmd: 'formula.insert', key: 'formula.insert#1', payload: '=IF(, , )', panel: 'tab-formulas', setup: 'selectA1', why: 'ui startEdit(r,c,"=IF(, , )")→編輯器 open＋值為公式' },
  { cmd: 'formula.insert', key: 'formula.insert#2', payload: '=VLOOKUP(, , 2, FALSE)', panel: 'tab-formulas', setup: 'selectA1', why: 'ui startEdit(r,c,"=VLOOKUP(, , 2, FALSE)")→編輯器 open＋值為公式' },
  { cmd: 'formula.insert', key: 'formula.insert#3', payload: '=SUMIF(, , )', panel: 'tab-formulas', setup: 'selectA1', why: 'ui startEdit(r,c,"=SUMIF(, , )")→編輯器 open＋值為公式' },
  { cmd: 'formula.insert', key: 'formula.insert#4', payload: '=COUNTIF(, )', panel: 'tab-formulas', setup: 'selectA1', why: 'ui startEdit(r,c,"=COUNTIF(, )")→編輯器 open＋值為公式' },
  { cmd: 'formula.insert', key: 'formula.insert#5', payload: '=IFERROR(, 0)', panel: 'tab-formulas', setup: 'selectA1', why: 'ui startEdit(r,c,"=IFERROR(, 0)")→編輯器 open＋值為公式' },
  { cmd: 'data.sortAsc', key: 'data.sortAsc data', panel: 'tab-data', setup: 'unsortedCol', why: '資料分頁的同名鈕→core.sortSelection(true) 真搬位' },
  { cmd: 'data.sortDesc', key: 'data.sortDesc#0', panel: 'tab-data', setup: 'sortedCol', why: 'core.sortSelection(false)→整列反向搬位（cells 指紋改變）' },
  { cmd: 'data.find', key: 'data.find#1', panel: 'tab-data', setup: 'none', why: '資料分頁的尋找鈕→ui openFindBar→#qs-find-bar 取得 .open' },
  { cmd: 'data.validation', key: 'data.validation#0', panel: 'tab-data', setup: 'type', why: 'v14 升 live：ui openValidationDialog→promptText 對話框（.qs-dialog-overlay 出現）＋core.onCommand 記 data.validation（commandLog 指紋改變）' },
  { cmd: 'view.gridlines', key: 'view.gridlines#0', panel: 'tab-view', setup: 'none', why: 'core 翻 state.showGridlines→gridTable.no-gridlines＋鈕 active 態改變' },
  { cmd: 'view.freezeTopRow', key: 'view.freezeTopRow#0', panel: 'tab-view', setup: 'none', why: 'core 翻 state.freezeTopRow→gridTable.freeze-top＋鈕 active 態改變' },
  { cmd: 'file.new', key: 'file.new#0', panel: 'tab-view', setup: 'type', why: 'ui loadWorkbook(空簿)→cells 由 1 格歸零＋toast「已建立空白試算表」' },
  { cmd: 'file.sample', key: 'file.sample#0', panel: 'tab-view', setup: 'none', why: 'ui loadWorkbook(createSampleWorkbook())→cells 由 0 變成示範簿＋toast' },
  { cmd: 'formula.cancel', key: 'formula.cancel#0', setup: 'openEditor', why: 'ui cancelEdit→儲存格編輯器收合（.open 消失）＋公式列回填原值' },
  { cmd: 'formula.commit', key: 'formula.commit#0', setup: 'openEditorTyped', why: 'ui commitEdit／setCellRaw→編輯器收合＋該格 raw 落地（cells 指紋改變）' },
  { cmd: 'formula.insertPicker', key: 'formula.insertPicker#0', setup: 'none', why: 'ui openFunctionPicker→.qs-fx-picker 真 DOM 節點出現' },
  { cmd: 'find.next', key: 'find.next#0', setup: 'openFindTyped', why: 'core.findCells 命中→選區跳到命中格（sel 改變）＋狀態列顯示第 N／M 筆' },
  { cmd: 'find.replaceAll', key: 'find.replaceAll#0', setup: 'openFindReplace', why: 'core.replaceAll 取代內容→cells 指紋改變＋狀態列顯示取代筆數' },
  { cmd: 'find.close', key: 'find.close#0', setup: 'openFind', why: 'ui 移除 .open→尋找列收合（真 DOM 類別改變）' },
  { cmd: 'sheet.addSheet', key: 'sheet.addSheet bar', setup: 'none', why: '分頁列的 + 鈕→core.addSheet→sheets.length+1' },
];

/** 前置狀態腳本：全部走真輸入（滑鼠選格／拖曳／鍵盤打字），不用程式化注入值。 */
const SETUP_DOC = {
  none: [],
  // 注意：打字後按 Enter 會把選點下移到 A2（core.setSelection(r+1, c)），而指令作用在
  // 「目前選區」——所以所有 type 結尾都要把選點真點回 A1，否則樣式/格式/複製會落在空格上，
  // 量到的是「按鈕沒反應」的假紅（edit.paste 首次實測就是栽在這裡）。
  type: [{ kind: 'type', r: 1, c: 1, text: 'S9D' }, { kind: 'cell', r: 1, c: 1 }],
  typeUndo: [{ kind: 'type', r: 1, c: 1, text: 'S9D' }, { kind: 'cell', r: 1, c: 1 }],
  typeThenUndo: [{ kind: 'type', r: 1, c: 1, text: 'S9D' }, { kind: 'click', sel: '#btn-undo' }, { kind: 'cell', r: 1, c: 1 }],
  selectA1: [{ kind: 'cell', r: 1, c: 1 }],
  copyAt: [{ kind: 'type', r: 1, c: 1, text: 'COPYME' }, { kind: 'cell', r: 1, c: 1 }, { kind: 'click', sel: 'div#tab-home button[data-cmd="edit.copy"]' }, { kind: 'cell', r: 6, c: 3 }],
  number: [{ kind: 'type', r: 1, c: 1, text: '0.125' }],
  numberBig: [{ kind: 'type', r: 1, c: 1, text: '1234567' }],
  numberStack: [{ kind: 'type', r: 1, c: 1, text: '10' }, { kind: 'type', r: 2, c: 1, text: '20' }, { kind: 'type', r: 3, c: 1, text: '30' }, { kind: 'cell', r: 4, c: 1 }],
  styled: [{ kind: 'type', r: 1, c: 1, text: 'STYLED' }, { kind: 'cell', r: 1, c: 1 }, { kind: 'click', sel: '#btn-bold' }, { kind: 'cell', r: 1, c: 1 }],
  twoRows: [{ kind: 'type', r: 1, c: 1, text: 'ROW1' }, { kind: 'type', r: 2, c: 1, text: 'ROW2' }, { kind: 'cell', r: 2, c: 1 }],
  twoCols: [{ kind: 'type', r: 1, c: 1, text: 'COL1' }, { kind: 'type', r: 1, c: 2, text: 'COL2' }, { kind: 'cell', r: 1, c: 2 }],
  alignRightFirst: [{ kind: 'type', r: 1, c: 1, text: 'ALIGN' }, { kind: 'cell', r: 1, c: 1 }, { kind: 'click', sel: 'button[data-cmd="format.align"][data-payload="right"]' }, { kind: 'cell', r: 1, c: 1 }],
  dragA1B3: [{ kind: 'type', r: 1, c: 1, text: 'MERGEME' }, { kind: 'type', r: 3, c: 2, text: 'B3' }, { kind: 'drag', r1: 1, c1: 1, r2: 3, c2: 2 }],
  unsortedCol: [{ kind: 'type', r: 1, c: 1, text: '30' }, { kind: 'type', r: 2, c: 1, text: '10' }, { kind: 'type', r: 3, c: 1, text: '20' }, { kind: 'drag', r1: 1, c1: 1, r2: 3, c2: 1 }],
  sortedCol: [{ kind: 'type', r: 1, c: 1, text: '10' }, { kind: 'type', r: 2, c: 1, text: '30' }, { kind: 'type', r: 3, c: 1, text: '20' }, { kind: 'drag', r1: 1, c1: 1, r2: 3, c2: 1 }],
  openEditor: [{ kind: 'type', r: 1, c: 1, text: 'X' }, { kind: 'cell', r: 2, c: 1 }, { kind: 'key', key: 'F2' }],
  openEditorTyped: [{ kind: 'cell', r: 1, c: 1 }, { kind: 'key', key: 'F2' }, { kind: 'text', text: 'COMMIT9' }],
  openFind: [{ kind: 'type', r: 1, c: 1, text: 'FINDME' }, { kind: 'click', sel: 'button[data-cmd="data.find"]' }],
  openFindTyped: [{ kind: 'type', r: 1, c: 1, text: 'FINDME' }, { kind: 'click', sel: 'button[data-cmd="data.find"]' }, { kind: 'click', sel: '#qs-find-q' }, { kind: 'text', text: 'FINDME' }, { kind: 'cell', r: 7, c: 7 }],
  openFindReplace: [{ kind: 'type', r: 1, c: 1, text: 'FINDREP' }, { kind: 'click', sel: 'button[data-cmd="data.find"]' }, { kind: 'click', sel: '#qs-find-q' }, { kind: 'text', text: 'FINDREP' }, { kind: 'click', sel: '#qs-find-rep' }, { kind: 'text', text: 'REPLACED' }],
  activateHome: [],
  activateData: [{ kind: 'click', sel: 'button[data-tab="tab-data"]' }],
};

/** 把 LIVE_CASES 展開成與 sheet.html 逐座位對照的量測清單（座位缺一個就紅）。 */
function selFor(cse) {
  if (cse.tabBtn) return `button[data-cmd="${cse.cmd}"][data-tab="${cse.tabBtn}"]`;
  const panel = cse.panel ? `#${cse.panel} ` : '';
  const pay = cse.payload ? `[data-payload="${cse.payload}"]` : '';
  if (cse.cmd === 'sheet.addSheet' && !cse.panel) return 'button.qs-sheet-add';
  if (['formula.cancel', 'formula.commit', 'formula.insertPicker'].includes(cse.cmd)) {
    return { 'formula.cancel': '#qs-fx-cancel', 'formula.commit': '#qs-fx-ok', 'formula.insertPicker': '#qs-fx-insert' }[cse.cmd];
  }
  if (['find.next', 'find.replaceAll', 'find.close'].includes(cse.cmd)) return `#qs-find-bar button[data-cmd="${cse.cmd}"]`;
  return `${panel}button[data-cmd="${cse.cmd}"]${pay}`;
}

function buildLiveCases(html) {
  const htmlKeys = [];
  const btnRe = /<button\b([^>]*)>/g;
  let m;
  const idx = new Map();
  const panelOf = [];
  const navEnd = html.indexOf('</nav>');
  while ((m = btnRe.exec(html)) !== null) {
    const attrs = m[1];
    if (!attrs.includes('data-cmd=')) continue;
    const cmd = /data-cmd="([^"]+)"/.exec(attrs)[1];
    const pay = /data-payload="([^"]*)"/.exec(attrs);
    const tab = /data-tab="([^"]+)"/.exec(attrs);
    const before = html.slice(0, m.index);
    const panel = m.index < navEnd ? (before.match(/<div class="qs-panel[^"]*" id="(tab-[a-z]+)"/g) || []).slice(-1)[0]?.match(/id="(tab-[a-z]+)"/)?.[1] || '' : '';
    const n = idx.get(cmd) || 0;
    idx.set(cmd, n + 1);
    let key;
    if (cmd === 'format.align' || cmd === 'format.numFmt') key = `${cmd} ${pay ? pay[1] : ''}`;
    else if (cmd === 'formula.autosum' || cmd === 'sheet.insertRow' || cmd === 'sheet.deleteRow' || cmd === 'sheet.insertCol') key = `${cmd} ${panel ? panel.replace('tab-', '') : 'bar'}`;
    else if (cmd === 'sheet.addSheet') key = panel ? 'sheet.addSheet insert' : 'sheet.addSheet bar';
    else if (cmd === 'data.sortAsc') key = `data.sortAsc ${panel === 'tab-home' ? 'home' : 'data'}`;
    else key = `${cmd}#${n}`;
    htmlKeys.push({ key, cmd, panel, line: before.split('\n').length });
  }
  return htmlKeys;
}

async function runBrowserArm() {
  const arm = [];
  const acheck = (n, cond, d) => { arm.push({ n, ok: !!cond, d }); (cond ? emit : emit)(`  ${cond ? '✓' : '✗'} ${n}｜${d}`); };
  const HTTP_PORT = await pickPort(HTTP_PORT_BASE, 'S9L_HTTP_PORT');
  const CDP_PORT = await pickPort(CDP_PORT_BASE, 'S9L_CDP_PORT');
  const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
  const BASE_URL = `http://127.0.0.1:${HTTP_PORT}/sheet.html`;

  // 自起站綁定自證三道閘（t_b3f6abac）：pickPort 只保證開站前埠乾淨，不看子進程活不活、
  // 也不看 serve 的內容是不是本樹。見 tests/lib/self_serve_gate.mjs。
  const httpGate = await ensureOwnStaticServer({
    root: ROOT, port: Number(HTTP_PORT), envName: 'S9L_HTTP_PORT', page: 'sheet.html', label: 's9_ui_label_lock_probe', detached: true,
  });
  const httpChild = httpGate.child;
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 's9l-label-cdp-'));
  const dlDir = fs.mkdtempSync(path.join(os.tmpdir(), 's9l-label-dl-'));
  const chromeChild = spawn(CHROME, [
    '--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' });
  const cleanup = () => {
    try { process.kill(-httpChild.pid, 'SIGKILL'); } catch {}
    try { chromeChild.kill('SIGKILL'); } catch {}
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(dlDir, { recursive: true, force: true }); } catch {}
  };
  process.on('exit', cleanup);

  try {
    let cdp = null;
    for (let i = 0; i < 45 && !cdp; i++) {
      await sleep(400);
      try {
        const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
        const page = list.find((t) => t.type === 'page') || list[0];
        if (!page) continue;
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        cdp = await new Promise((res, rej) => {
          ws.addEventListener('open', () => res(new CDP(ws)));
          ws.addEventListener('error', () => rej(new Error('CDP WS 連線失敗')));
          setTimeout(() => rej(new Error('CDP WS 逾時')), 6000);
        });
      } catch {}
    }
    if (!cdp) throw new Error('連不上 headless Chrome 的 CDP（確認 CHROME_BIN 可用）');
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: dlDir, eventsEnabled: true });
    await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    // 整頁導航會清掉注入的量測器，導航後一律重新掛 SNAP_FN＋重驗骨架（gotoFresh 是唯一入口）。
    let pageEmbed = false;
    const gotoFresh = async (url, embed) => {
      await cdp.send('Page.navigate', { url });
      await sleep(2600);
      if (!(await cdp.eval('!!(window.QSheetShell && window.QSheetShell.core)'))) {
        throw new Error(`${url} 未掛上 window.QSheetShell（頁面骨架未啟動，後續斷言無效）`);
      }
      await cdp.eval(SNAP_FN);
      pageEmbed = embed;
    };
    await gotoFresh(BASE_URL, false);

    // ---- 真輸入原語（全走 CDP Input；不用 element.click()、不用 dispatchEvent）----
    const clickXY = async (x, y, clickCount = 1) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount });
      await sleep(45);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount });
      await sleep(160);
    };
    const KC = { Enter: 13, Escape: 27, F2: 113, Tab: 9 };
    const key = async (k, text) => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, windowsVirtualKeyCode: KC[k] || 0, ...(text ? { text } : {}) });
      if (text) await cdp.send('Input.dispatchKeyEvent', { type: 'keyChar', key: k, text, unmodifiedText: text });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, windowsVirtualKeyCode: KC[k] || 0 });
      await sleep(35);
    };
    const typeStr = async (s) => { for (const ch of s) await key(ch, ch); };
    const cellPt = async (r, c) => cdp.eval(`window.__s9lCellPoint(${r},${c})`);
    const cellClick = async (r, c) => { const p = await cellPt(r, c); if (!p) throw new Error(`找不到儲存格 ${r},${c}`); await clickXY(p.x, p.y); };
    const dragCell = async (r1, c1, r2, c2) => {
      const a = await cellPt(r1, c1); const b = await cellPt(r2, c2);
      if (!a || !b) throw new Error(`找不到儲存格範圍 ${r1},${c1}~${r2},${c2}`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(50);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'left', buttons: 1 });
      await sleep(50);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(160);
    };
    const reveal = async (sel) => {
      await cdp.eval(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(e) e.scrollIntoView({block:'center'}); return true; })()`);
      return cdp.eval(`window.__s9lPoint(${JSON.stringify(sel)})`);
    };
    // Ribbon 一次只顯示一個面板：上一顆鈕切到別的分頁後，本顆可能藏在 display:none 的面板裡
    // （getBoundingClientRect 0×0）。逐一試五個分頁把目標鈕露出——切分頁本身就是用戶路徑。
    const clickBtn = async (sel) => {
      await reveal(sel);
      let p = await cdp.eval(`window.__s9lPoint(${JSON.stringify(sel)})`);
      if (!p) {
        for (const tp of ['tab-home', 'tab-insert', 'tab-design', 'tab-formulas', 'tab-data', 'tab-view']) {
          const tsel = `button[data-tab="${tp}"]`;
          const tp2 = await reveal(tsel);
          if (!tp2) continue;
          await clickXY(tp2.x, tp2.y);
          await reveal(sel);
          p = await cdp.eval(`window.__s9lPoint(${JSON.stringify(sel)})`);
          if (p) break;
        }
      }
      if (!p) return null;
      await clickXY(p.x, p.y);
      return p;
    };
    const reseed = async () => {
      await cdp.eval(`(() => { window.QSheetShell.core.loadWorkbook({fileName:'s9l.xlsx', sheets:[{name:'S1', cells:new Map(), colWidths:new Map(), rowHeights:new Map(), merges:[]}]}); return true; })()`);
      await sleep(140);
      await cdp.eval('window.__s9lResetUndo()');
    };
    // 分頁露出：Ribbon 只顯示 active 面板（.qs-panel{display:none}），非 active 面板的鈕
    // getBoundingClientRect 是 0×0。先用真滑鼠點分頁鈕把它露出——這本身就是 tab.switch 的用戶路徑。
    const revealPanel = async (panel) => {
      if (!panel) return;
      const sel = `button[data-tab="${panel}"]`;
      const on = await cdp.eval(`(() => { const t=document.querySelector(${JSON.stringify(sel)}); return t ? t.classList.contains('active') : null; })()`);
      if (on) return;
      const p = await reveal(sel);
      if (p) await clickXY(p.x, p.y);
    };
    const runSetup = async (kind, panel) => {
      await reseed();
      await revealPanel(panel);
      for (const step of SETUP_DOC[kind] || []) {
        if (step.kind === 'type') { await cellClick(step.r, step.c); await typeStr(step.text); await key('Enter'); await sleep(90); }
        else if (step.kind === 'text') { await typeStr(step.text); await sleep(90); }
        else if (step.kind === 'cell') { await cellClick(step.r, step.c); }
        else if (step.kind === 'key') { await key(step.key); await sleep(120); }
        else if (step.kind === 'drag') { await dragCell(step.r1, step.c1, step.r2, step.c2); }
        else if (step.kind === 'click') { await clickBtn(step.sel); }
        else if (step.kind === 'input') {
          await cdp.eval(`(() => { const n=document.getElementById(${JSON.stringify(step.id)}); n.value=${JSON.stringify(step.value)}; return true; })()`);
        }
      }
      await revealPanel(panel);
    };

    // 可觀察效果＝用戶看得見的改變（DOM／模型／對話框／下載／選取器／toast）。
    // commandLog 特意排除在外：core.onCommand 對任何 live 指令都會先記一帳再走 switch，
    // 「掛了牌但查無實作」的鈕同樣會留一筆日誌——把 logLen 算進效果等於每顆都過，
    // 鎖就瞎了（真瀏覽器臂實測：摘牌未接線的 data.filter 只有 logLen 72→73）。
    const NON_EFFECT = new Set(['logLen', 'lastCmd']);
    const diffOf = (before, after) => {
      const d = [];
      for (const k of Object.keys(after)) {
        if (NON_EFFECT.has(k)) continue;
        if (typeof after[k] === 'number' || typeof after[k] === 'string' || typeof after[k] === 'boolean') {
          if (after[k] !== before[k]) d.push(`${k} ${before[k]}→${after[k]}`);
        }
      }
      return d;
    };

    // ---- 座位覆蓋率：LIVE_CASES 必須對齊 sheet.html 每一顆掛 live 的鈕 ----
    const htmlKeys = buildLiveCases(fs.readFileSync(HTML_PATH, 'utf8'));
    const pendingCmds = new Set(['insert.chart', 'insert.pivot', 'data.filter']);
    const liveHtmlKeys = htmlKeys.filter((k) => !pendingCmds.has(k.cmd));
    const covered = new Set(LIVE_CASES.map((c) => c.key));
    const uncovered = liveHtmlKeys.filter((k) => !covered.has(k.key));
    acheck('B0 覆蓋率：每一顆掛 live 的鈕都有對應的真滑鼠量測座位',
      uncovered.length === 0,
      uncovered.length
        ? `漏量測 ${uncovered.length} 顆：${uncovered.map((k) => `${k.key}@L${k.line}`).join('、')}`
        : `${LIVE_CASES.length} 個量測座位對齊 sheet.html 的 ${liveHtmlKeys.length} 顆掛 live 鈕（含同 cmd 重複座位逐一對照）`);

    // ---- B1：逐鈕真點下去 ----
    for (const cse of LIVE_CASES) {
      const sel = selFor(cse);
      const name = `B1 掛 live 的鈕真點下去必有反應：${cse.key}`;
      try {
        // 座位聲明 embed=true ⇒ 必須在嵌入態量測（openMarket 非嵌入態會整頁導航走，
        // 量測器會把導航誤記成擲錯）；embed=false 的座位若在嵌入態也要導航回來。
        if ((cse.embed || false) !== pageEmbed) {
          await gotoFresh(cse.embed ? `${BASE_URL}?embed=1` : BASE_URL, !!cse.embed);
        }
        await runSetup(cse.setup, cse.panel);
        await cdp.eval('window.__s9lClearToast()');
        cdp.drainEvents('Browser.download');
        cdp.drainEvents('Page.fileChooser');
        const before = await cdp.eval('window.__s9lSnap()');
        const pt = await clickBtn(sel);
        if (!pt) { acheck(name, false, `找不到可點擊座標（鈕不存在或被折疊）：${sel}`); continue; }
        if (pt.disabled) { acheck(name, false, `鈕被 disabled 擋掉（掛 live 卻按不動）：${sel}`); continue; }
        await sleep(280);
        const after = await cdp.eval('window.__s9lSnap()');
        const dl = cdp.drainEvents('Browser.download');
        const fc = cdp.drainEvents('Page.fileChooser');
        const diffs = diffOf(before, after);
        if (dl.length) diffs.push(`下載事件 ×${dl.length}`);
        if (fc.length) diffs.push(`檔案選取器事件 ×${fc.length}`);
        acheck(name, diffs.length > 0,
          diffs.length
            ? `差異：${diffs.slice(0, 4).join('；')}｜判據：${cse.why}`
            : `真滑鼠點擊後 DOM／模型／日誌／下載／選取器／toast 六類全零變化＝高報（掛 live 卻無反應）｜判據：${cse.why}`);
        await cdp.eval(`(() => { document.querySelectorAll('.qs-fx-picker').forEach((n)=>n.remove()); document.querySelectorAll('.qs-dialog-overlay').forEach((n)=>n.remove()); document.querySelectorAll('[inert]').forEach((n)=>n.removeAttribute('inert')); const d=document.getElementById('qs-saveas-dialog'); if(d) d.remove(); const b=document.getElementById('qs-find-bar'); if(b && b.classList.contains('open')) b.classList.remove('open'); const ed=document.getElementById('qs-cell-editor'); if(ed && ed.classList.contains('open')) ed.classList.remove('open'); return true; })()`);
        await sleep(60);
      } catch (err) {
        acheck(name, false, `量測擲錯：${err.message}`);
      }
    }

    // ---- B2：掛 pending 的鈕真點下去必須零副作用 ----
    for (const [cmd, sel, panel] of [
      ['insert.chart', 'button[data-cmd="insert.chart"]', 'tab-insert'],
      ['insert.pivot', 'button[data-cmd="insert.pivot"]', 'tab-insert'],
      ['data.filter', 'button[data-cmd="data.filter"]', 'tab-data']]) {
      const name = `B2 掛 pending 的鈕真點下去必須零副作用：${cmd}`;
      try {
        await reseed();
        await revealPanel(panel);
        await cdp.eval('window.__s9lClearToast()');
        cdp.drainEvents('Browser.download');
        const before = await cdp.eval('window.__s9lSnap()');
        const pt = await clickBtn(sel);
        if (!pt) { acheck(name, false, `找不到座標：${sel}`); continue; }
        if (!pt.disabled) { acheck(name, false, `掛 pending 卻未 disabled（CSS 假停用，用戶真按得到）：${sel}`); continue; }
        await sleep(200);
        const after = await cdp.eval('window.__s9lSnap()');
        const dl = cdp.drainEvents('Browser.download');
        const diffs = diffOf(before, after);
        acheck(name, diffs.length === 0 && dl.length === 0,
          diffs.length === 0 && !dl.length
            ? `真滑鼠點擊（disabled 被瀏覽器擋下）後快照逐欄相同，commandLog 仍 ${after.logLen}＝誠實 pending`
            : `掛 pending 卻產生副作用：${diffs.slice(0, 3).join('；')}`);
      } catch (err) {
        acheck(name, false, `量測擲錯：${err.message}`);
      }
    }

    // ---- B3：鑑別力對照（證明 B1 的綠燈有對照組：量測器分得出有反應／沒反應）----
    try {
      await reseed();
      await revealPanel('tab-data');
      const okRelabel = await cdp.eval(`window.__s9lRelabel('button[data-cmd="data.filter"]', 'live', false)`);
      if (!okRelabel) {
        acheck('B3 摘牌未接線必被抓（B1 量測器的鑑別力對照）', false, '找不到 data.filter 鈕');
      } else {
        await cdp.eval('window.__s9lClearToast()');
        const before = await cdp.eval('window.__s9lSnap()');
        const pt = await clickBtn('button[data-cmd="data.filter"]');
        await sleep(240);
        const after = await cdp.eval('window.__s9lSnap()');
        const diffs = diffOf(before, after);
        acheck('B3 摘牌未接線必被抓（B1 量測器的鑑別力對照）',
          !!pt && !pt.disabled && diffs.length === 0,
          !pt || pt.disabled
            ? `摘牌後仍不可點（disabled 沒拿掉＝量測器瞎）：${JSON.stringify(pt)}`
            : diffs.length
              ? `摘牌後竟有反應（${diffs.slice(0, 3).join('；')}）＝data.filter 其實已實作，靜態臂 L2/L4 判錯，請覆核`
              : `摘掉 pending 改 live 後真點下去：六類訊號全零（commandLog 仍 ${after.logLen}）＝本臂能辨識「標籤 live 但零反應」，B1 的綠燈有對照組支撐`);
        await cdp.eval(`window.__s9lRelabel('button[data-cmd="data.filter"]', 'pending:X4-filter', true)`);
      }
    } catch (err) {
      acheck('B3 摘牌未接線必被抓（B1 量測器的鑑別力對照）', false, `量測擲錯：${err.message}`);
    }
    return { arm, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

// ================================================================ 匯出（供 selfcheck 掛閘門）
export async function runS9LabelLockProbe(opts = {}) {
  if (opts.log === null) emit = () => {}; // selfcheck 只要摘要：細節靜音
  emit('\n[靜態臂] 標籤 vs 接手面／payload／缺口實據／文案與動態控件宣稱（L1–L9）');
  const { local: staticArm, base } = await runStaticArm();
  emit('\n[BUGGY 對照臂] 逐條拔鎖，必紅才算鎖在作用');
  const buggyArm = await runBuggyArm(base);
  const all = [...staticArm, ...buggyArm];
  let browserArm = [];
  let cleanup = null;
  // 誠實計數契約（S9-E gate_report 口徑）：跳過必須具名且與「通過」分開寫。
  // 只有兩種情形算跳過：(a) 呼叫端明確要求跳（opts.skipBrowser／S9L_SKIP_BROWSER），
  // (b) Chrome 前提真的缺件（CHROME_BIN 與預設路徑都不存在）。其他一律照跑，
  // 跑壞了擲錯＝紅燈（B* 可執行斷言），不得把環境問題靜吞成綠。
  const chromeMissing = !fs.existsSync(CHROME);
  const skipRequested = !!(opts.skipBrowser || process.env.S9L_SKIP_BROWSER);
  let browserSkipReason = '';
  if (skipRequested) browserSkipReason = 'S9L_SKIP_BROWSER／opts.skipBrowser 明確要求跳過';
  else if (chromeMissing) browserSkipReason = `找不到 Chrome（${CHROME}，可用 CHROME_BIN 指定）`;
  if (!browserSkipReason) {
    try {
      const r = await runBrowserArm();
      browserArm = r.arm;
      cleanup = r.cleanup;
    } catch (err) {
      browserArm = [{ n: 'B* 真瀏覽器臂可執行', ok: false, d: `擲錯：${err.message}` }];
    }
  }
  const full = [...all, ...browserArm];
  const failed = full.filter((r) => !r.ok);
  // BUGGY 對照臂的 ok:true＝「拔鎖後該條鎖有變紅（鎖真的在作用）」。
  // buggyCaught 計的是抓到缺陷的變體數；全 0＝拔了都不紅＝裝飾鎖。
  const buggyCaught = buggyArm.filter((r) => r.ok).length;
  return {
    total: full.length,
    failed: failed.length,
    failedNames: failed.map((r) => r.n),
    failedDetails: failed.map((r) => `${r.n}｜${r.d}`),
    staticTotal: staticArm.length,
    staticFailed: staticArm.filter((r) => !r.ok).length,
    buggyTotal: buggyArm.length,
    buggyCaught,
    browserTotal: browserArm.length,
    browserFailed: browserArm.filter((r) => !r.ok).length,
    browserSkipReason, // 非空＝這回合真滑鼠臂未執行（具名跳過，由呼叫端決定紅或跳）
    cleanup,
  };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  console.log('======================================================================');
  console.log(' S9-D 按鈕標籤機械鎖（標籤宣稱 vs 真實實作狀態）');
  console.log('======================================================================');
  const res = await runS9LabelLockProbe();
  console.log(`\n 總斷言 ${res.total}｜靜態臂紅燈 ${res.staticFailed}/${res.staticTotal}｜BUGGY 對照臂抓到缺陷 ${res.buggyCaught}/${res.buggyTotal}｜真瀏覽器臂紅燈 ${res.browserFailed}/${res.browserTotal}`);
  const staticRed = res.failedDetails.filter((x) => x.startsWith('L') || x.startsWith('總數'));
  if (res.staticFailed !== 0) {
    console.error(' 判定: FAIL — 標籤與實作狀態不符（誠實債未清）。');
    for (const d of staticRed) console.error('   ' + d);
    if (res.cleanup) res.cleanup();
    process.exit(1);
  }
  if (res.buggyCaught === 0) {
    console.error(' 判定: FAIL — BUGGY 對照臂全綠＝鎖無鑑別力（拔掉都不會紅）。');
    if (res.cleanup) res.cleanup();
    process.exit(1);
  }
  if (res.buggyCaught !== res.buggyTotal) {
    console.error(` 判定: FAIL — BUGGY 對照臂只抓到 ${res.buggyCaught}/${res.buggyTotal} 種拔鎖（漏抓＝那幾條鎖是裝飾）。`);
    for (const d of res.failedDetails.filter((x) => x.startsWith('BUGGY'))) console.error('   ' + d);
    if (res.cleanup) res.cleanup();
    process.exit(1);
  }
  if (res.browserFailed !== 0) {
    console.error(' 判定: FAIL — 真瀏覽器臂紅燈（掛 live 的鈕點了沒反應，或掛 pending 的鈕有副作用）。');
    for (const d of res.failedDetails.filter((x) => x.startsWith('B'))) console.error('   ' + d);
    if (res.cleanup) res.cleanup();
    process.exit(1);
  }
  // 真滑鼠臂沒跑＝一條具名跳過，不得混進 PASS 尾語（S9-E gate_report 契約）。
  let skipTail = '';
  if (res.browserSkipReason) {
    console.log(`  [SKIP] S9-D 真滑鼠逐鈕查證臂（${res.browserSkipReason}）`);
    console.log('  [未執行] S9-D 真滑鼠逐鈕查證臂 — 前提缺件 ⇒ 丟了它會漏：掛 live 卻零反應的高報鈕（靜態臂查得出「無人接手」，查不出「接了手但沒副作用」）');
    if (process.env.QUIRE_GATE_STRICT === '1') {
      console.error(` 自檢結果: FAIL — 嚴格模式（QUIRE_GATE_STRICT=1）：1 項未執行一律算紅（跳過不得冒充通過）`);
      if (res.cleanup) res.cleanup();
      process.exit(1);
    }
    skipTail = `，跳過 1 項：S9-D 真滑鼠逐鈕查證臂（${res.browserSkipReason}）`;
  }
  console.log(` 判定: PASS — 標籤與實作一致（靜態 ${res.staticTotal} 條全綠、BUGGY 臂 ${res.buggyCaught}/${res.buggyTotal} 種拔鎖全被抓、真滑鼠 ${res.browserTotal} 條全綠${skipTail}）。`);
  if (res.cleanup) res.cleanup();
  process.exit(0);
}
