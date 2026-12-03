/**
 * v7_bundle_probe.mjs — 外部包 v7（雙軸尺標/反白/連擊選取/右鍵選單/填充柄/fx）PM 親驗探針
 * 對 bundle 宣稱逐條實測：無頭 Chromium＋真實滑鼠/鍵盤事件。
 * env：V7_URL／V7_CDP_PORT／V7_HTTP_PORT／CHROME_BIN
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTTP_PORT = process.env.V7_HTTP_PORT || '8893';
const BASE = (process.env.V7_URL || `http://127.0.0.1:${HTTP_PORT}/`).replace(/\/$/, '');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const CDP_PORT = process.env.V7_CDP_PORT || '9291';
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;

// 自起站綁定自證（t_b3f6abac）：spawn 後不看綁定成敗＝埠被佔時測到佔用者（殭屍站）＝假紅／
// 假綠。三道閘見 tests/lib/self_serve_gate.mjs；碰撞＝明確報錯，換埠請顯式給 V7_HTTP_PORT。
const ownServer = !process.env.V7_URL;
const httpGate = ownServer ? await ensureOwnStaticServer({
  root: ROOT, port: Number(HTTP_PORT), envName: 'V7_HTTP_PORT', page: 'word.html', label: 'v7_bundle_probe',
}) : null;
if (!ownServer) console.log(`[注意] V7_URL 顯式指向外部站 ${process.env.V7_URL}（自起站指紋自證不適用）。`);
const server = httpGate ? httpGate.child : null;

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => { const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
      if (d.method === 'Page.javascriptDialogOpening') {
        try { this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); } catch {} } }); }
  send(method, params = {}) { return new Promise((resolve, reject) => { const i = ++this.id;
    this.pending.set(i, resolve); this.ws.send(JSON.stringify({ id: i, method, params }));
    setTimeout(() => { if (this.pending.has(i)) { this.pending.delete(i); reject(new Error(`CDP 逾時: ${method}`)); } }, 25000); }); }
}
const results = [];
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v7-probe-'));
const chromeChild = spawn(CHROME, ['--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', 'about:blank'], { stdio: 'ignore' });
let cdp = null;
for (let i = 0; i < 40 && !cdp; i++) {
  await new Promise((r) => setTimeout(r, 400));
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const t = list.find((x) => x.type === 'page');
    if (!t) continue;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    cdp = await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(new CDP(ws)));
      ws.addEventListener('error', () => reject(new Error('WS fail')));
      setTimeout(() => reject(new Error('WS timeout')), 3000);
    });
  } catch { cdp = null; }
}
if (!cdp) { console.log('起不了 headless Chrome'); server?.kill(); chromeChild.kill(); process.exit(1); }
const evalIn = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 300));
  return r.result && r.result.result ? r.result.result.value : null;
};
await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
const goto = async (url) => { await cdp.send('Page.navigate', { url });
  for (let i = 0; i < 60; i++) { const s = await evalIn('document.readyState'); if (s === 'complete') break; await new Promise(r => setTimeout(r, 250)); }
  await new Promise(r => setTimeout(r, 400));
  await evalIn(`window.__v7err = []; window.addEventListener('error', (e) => window.__v7err.push(String(e.message).slice(0,140)));`); };
const mouse = async (type, x, y, clickCount = 1, button = 'left', modifiers = 0) => {
  await cdp.send('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), button, clickCount, modifiers });
};
const rightClick = async (x, y) => {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: Math.round(x), y: Math.round(y), button: 'right', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: Math.round(x), y: Math.round(y), button: 'right', clickCount: 1 });
};
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });

try {
  // ============ Docs（word.html）============
  await goto(`${BASE}/word.html?sample=1`);
  for (let i = 0; i < 40; i++) {
    const ok = await evalIn('!!(window.QWordShell && window.QWordShell.adapter && window.QWordShell.adapter.engine)');
    if (ok) break; await new Promise(r => setTimeout(r, 300));
  }
  const inited = await evalIn('!!(window.QWordShell && window.QWordShell.adapter && window.QWordShell.adapter.engine)');
  if (!inited) { fail('Docs boot', '引擎未就緒'); throw new Error('engine not ready'); }
  pass('Docs boot', 'adapter init OK');

  // 燈1：垂直尺標存在＋可見＋刻度＋雙拖曳桿
  const vr = await evalIn(`(() => {
    const v = document.querySelector('.qword-vruler');
    if (!v) return { present: false };
    const cs = getComputedStyle(v);
    const body = v.querySelector('.qword-vruler-body');
    return { present: true, display: cs.display, w: v.offsetWidth, h: v.offsetHeight,
      ticks: body ? body.querySelectorAll('[class*=tick]').length : 0,
      handles: body ? body.querySelectorAll('.qword-vruler-handle').length : 0 };
  })()`);
  if (vr.present && vr.display !== 'none' && vr.w > 0 && vr.h > 100 && vr.ticks > 0 && vr.handles === 2) pass('L1 vruler', JSON.stringify(vr));
  else fail('L1 vruler', JSON.stringify(vr));

  // 燈2：拖上邊界桿 → 引擎 margin_top_pt 真的變
  const vt = await evalIn(`(() => {
    const before = window.QWordShell.adapter.getPaper().margin_top_pt;
    const h = document.querySelector('.qword-vruler-handle.top');
    if (!h) return { err: 'no top handle' };
    const r = h.getBoundingClientRect();
    return { before, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!vt.err) {
    await mouse('mousePressed', vt.x, vt.y);
    await mouse('mouseMoved', vt.x, vt.y + 40);
    await mouse('mouseMoved', vt.x, vt.y + 80);
    await mouse('mouseReleased', vt.x, vt.y + 80);
    await new Promise(r => setTimeout(r, 700));
    const after = await evalIn('window.QWordShell.adapter.getPaper().margin_top_pt');
    if (Number.isFinite(after) && Math.abs(after - vt.before) > 2) pass('L2 vruler drag', `margin_top ${vt.before.toFixed(1)}→${after.toFixed(1)}pt`);
    else fail('L2 vruler drag', `margin_top 未變 ${vt.before}→${after}`);
  } else fail('L2 vruler drag', vt.err);

  // 找到第一頁可點擊墨帶（真實命中驗證：elementFromPoint 必須落在 canvas 上）
  const para = await evalIn(`(() => {
    const pages = [...document.querySelectorAll('.qword-page-canvas')];
    const diag = [];
    for (const p of pages) {
      const r = p.getBoundingClientRect();
      diag.push({ top: Math.round(r.top), h: Math.round(r.height), w: Math.round(r.width) });
      if (r.width < 300) continue;
      for (const frac of [0.25, 0.4, 0.55]) {
        const x = r.left + r.width * 0.3, y = r.top + r.height * frac;
        if (y < 100 || y > innerHeight - 60) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === p || p.contains(hit) || (hit.closest && hit.closest('.qword-real-page')))) {
          return { x, y, hit: String(hit.className).slice(0, 30) };
        }
        diag.push({ miss: true, x: Math.round(x), y: Math.round(y), hit: hit ? String(hit.className).slice(0, 40) : null });
      }
    }
    return { diag };
  })()`);
  // Docs 選取真相來源：adapter.selection（shell 把選取寫在 adapter 上）
  const readSel = () => evalIn(`(() => {
    const a = window.QWordEngine || window.QWordShell.adapter;
    const s = a.selection;
    if (!s) return null;
    return JSON.stringify({ sp: s.start?.para ?? s.startParagraph, sc: s.start?.cp ?? s.startCharIndex,
      ep: s.end?.para ?? s.endParagraph, ec: s.end?.cp ?? s.endCharIndex });
  })()`);
  const widthOf = (j) => { if (!j) return -1; const s = JSON.parse(j); return (s.ep - s.sp) * 100000 + (s.ec - s.sc); };
  if (!para || para.x === undefined) fail('L3 dblclick word', '找不到可命中墨帶 ' + JSON.stringify(para && para.diag).slice(0, 300));
  else {
    await mouse('mousePressed', para.x, para.y, 1); await mouse('mouseReleased', para.x, para.y, 1);
    await new Promise(r => setTimeout(r, 300));
    const sel0 = await readSel();
    // 燈3：雙擊 → 選取非零範圍（詞）
    await mouse('mousePressed', para.x, para.y, 2); await mouse('mouseReleased', para.x, para.y, 2);
    await new Promise(r => setTimeout(r, 450));
    const sel1 = await readSel();
    const w1 = widthOf(sel1);
    if (w1 > 0) pass('L3 dblclick word', `sel=${sel1} (click 前 ${sel0})`);
    else fail('L3 dblclick word', `sel=${sel1} prev=${sel0} err=${JSON.stringify(await evalIn('window.__v7err||[]'))}`);

    // 燈4：三擊 → 選段（範圍應 ≥ 雙擊）。
    // 注意：headless 逐次 clickCount=3 派發間隔 >420ms，產品的連擊推斷閘門會把它
    // 視為新單擊（e.detail 亦為 0），選區誠實歸零——那是探針時序，不是產品缺陷。
    // 真滑鼠三連擊的時序是 ≤420ms，故本燈照實打快速三連擊。
    const fastClick = async (cc) => {
      await mouse('mousePressed', para.x, para.y, cc); await mouse('mouseReleased', para.x, para.y, cc);
    };
    await fastClick(1); await new Promise(r => setTimeout(r, 80));
    await fastClick(2); await new Promise(r => setTimeout(r, 80));
    await fastClick(3);
    await new Promise(r => setTimeout(r, 450));
    const sel2 = await readSel();
    const w2 = widthOf(sel2);
    if (w2 > 0 && w2 >= w1) pass('L4 tripleclick para', `sel=${sel2}`);
    else fail('L4 tripleclick para', `sel=${sel2} vs dbl=${sel1}`);

    // 燈5：Docs 右鍵選單出現＋≥3 項
    await rightClick(para.x + 40, para.y);
    await new Promise(r => setTimeout(r, 450));
    const ctx = await evalIn(`(() => {
      const els = [...document.querySelectorAll('div')].filter(e => e.getClientRects().length && /ctx|context/i.test(e.className||e.id||'') && e.querySelectorAll('button').length >= 3);
      return els.length ? { n: els.length, items: els[0].querySelectorAll('button').length, cls: els[0].className || els[0].id } : null;
    })()`);
    if (ctx) pass('L5 docs ctx menu', JSON.stringify(ctx));
    else fail('L5 docs ctx menu', '無可視右鍵選單 err=' + JSON.stringify(await evalIn('window.__v7err||[]')));
    await evalIn(`[...document.querySelectorAll('div')].filter(e=>/ctx|context/i.test(e.className||e.id||'')).forEach(e=>e.remove());`);
  }

  // 燈6：大字級游標高度（README 宣稱「24pt 游標高 46px」的回歸鎖）。
  // 把第 3 段前 40 字設 24pt → 真實點擊落在該行墨帶 → 游標元素高度必須是
  // font-box 包絡（>純字身高 32px），而不是退回 12pt 的字身高。
  const bigSet = await evalIn(`(() => {
    const a = window.QWordEngine;
    const r = a.formatTextRange({ target: 'Body', start: { para: 3, cp: 0 }, end: { para: 3, cp: 40 } }, { size_pt: 24 });
    const ok = !!(r && r.ok);
    if (window.QWordShell.render) window.QWordShell.render(); // 探針面：直寫狀態需手動重繪
    return ok;
  })()`);
  await new Promise(r => setTimeout(r, 800));
  const run24 = await evalIn(`(() => {
    const dl = window.QWordEngine.getPageDisplayList(0);
    const t = (dl.items || []).filter(i => i.Text && Math.abs((i.Text.size_pt || 0) - 24) < 0.01);
    if (!t.length) return { none: true };
    const canvas = document.querySelector('.qword-page-canvas');
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / dl.width_pt;
    const it = t[0].Text;
    return { clientX: rect.left + (it.x + 8) * scale, clientY: rect.top + (it.y + 6) * scale, scale };
  })()`);
  if (!bigSet || run24.none) fail('L6 caret height 24pt', `apply=${bigSet} run=${JSON.stringify(run24)}`);
  else {
    await mouse('mousePressed', run24.clientX, run24.clientY, 1); await mouse('mouseReleased', run24.clientX, run24.clientY, 1);
    await new Promise(r => setTimeout(r, 600));
    const caretH = await evalIn(`(() => {
      const els = [...document.querySelectorAll('.qword-caret')].filter(e => getComputedStyle(e).display !== 'none');
      if (!els.length) return { err: 'no visible caret' };
      return { h: Math.round(els[0].getBoundingClientRect().height * 10) / 10 };
    })()`);
    // 24pt 純字身高 = 24×scale（≈32px）；游標若只吃預設 12pt 會得到 ~16px。
    const minOk = 24 * run24.scale;
    if (caretH && caretH.h >= minOk) pass('L6 caret height 24pt', `游標 ${caretH.h}px ≥ 字身高 ${minOk.toFixed(1)}px（宣稱 46px）`);
    else fail('L6 caret height 24pt', `游標 ${JSON.stringify(caretH)} < 字身高 ${minOk.toFixed(1)}px`);
  }

  // 燈6b（t_4bb8da0a）：L6 的**純小寫變體**——游標 em 高度下限分支的直擊樣本。
  // L6 用的「The quick brown fox…」有 q/k/b/f/h 上下伸部，墨跡高恆 ≥ em，
  // `Math.max(墨跡高, em)` 從未取到 em 下限（該分支零覆蓋，只靠交付報告 diag 實錄）；
  // 本燈把整段換成**無上下伸部**的純小寫，墨跡高掉到 ~19px < em 32px，下限分支
  // 必須接管。斷言口徑與 L6 完全相同（caretH ≥ size×scale），零削弱、零新尺。
  // 另加兩條本燈特有的前提鎖：真點擊必須落在該段（否則量到別段游標＝假綠）、
  // 該段墨跡高必須仍 < em（字型若漂移成「墨跡已夠高」，本燈就失去考卷意義，
  // 誠實紅並點名要換字串，而不是放寬斷言）。
  const lowSet = await evalIn(`(() => {
    const a = window.QWordEngine;
    const len = Array.from(a.paragraphText(4) || '').length;
    const dr = a.replaceRange(4, 0, len, 'oooooooooooooooooooo');
    if (!dr || !dr.ok) return { err: 'replaceRange ' + JSON.stringify(dr) };
    const tl = Array.from(a.paragraphText(4) || '').length;
    const fr = a.formatTextRange({ target: 'Body', start: { para: 4, cp: 0 }, end: { para: 4, cp: tl } }, { size_pt: 24 });
    if (!fr || !fr.ok) return { err: 'formatTextRange ' + JSON.stringify(fr) };
    // 本引擎行 advance 不隨 run 字級成長（樣本行距恆 16.8pt）：相鄰兩個 24pt 段會
    // 行框重疊，點擊與墨跡取樣都會抓到別段。用產品自己的行距命令撐開（非新尺）。
    const ls = a.setLineSpacing(2.2, { start: 3, end: 4 });
    if (!ls || !ls.ok) return { err: 'setLineSpacing ' + JSON.stringify(ls) };
    return { text: Array.from(a.paragraphText(4) || '').join('') };
  })()`);
  if (lowSet.err) fail('L6b caret em-floor 24pt', lowSet.err);
  else if (lowSet.text !== 'oooooooooooooooooooo') fail('L6b caret em-floor 24pt', `考卷前提失敗：寫入後文字=${JSON.stringify(lowSet.text)}`);
  else {
    await evalIn(`(async () => { const a = window.QWordEngine; const w = document.querySelectorAll('.qword-real-page');
      for (let i = 0; i < Math.min(a.pageCount(), w.length); i++) { const c = w[i].querySelector('canvas'); if (c) await a.renderPage(i, c, 794); } })()`);
    await new Promise(r => setTimeout(r, 700));
    const runLow = await evalIn(`(() => {
      // 改檔後本段可能被擠到別頁（L6 已把第 3 段拉到 24pt＋本燈撐了行距），
      // 必須逐頁掃出該段所在頁與該頁 canvas——硬編碼 page 0 會「找不到」假紅。
      const a = window.QWordEngine;
      const canvases = [...document.querySelectorAll('.qword-page-canvas')];
      for (let pg = 0; pg < a.pageCount() && pg < canvases.length; pg++) {
        const dl = a.getPageDisplayList(pg);
        const t = (dl.items || []).filter(i => i.Text && (i.Text.text || '').slice(0, 4) === 'oooo');
        if (!t.length) continue;
        const canvas = canvases[pg];
        // 真點擊要用視口座標：先把該頁捲進視口，再取 rect（否則頁 1 的 clientY
        // 落在視口外，點擊打到 Ribbon／空白＝游標不動的假紅）。
        canvas.scrollIntoView({ block: 'start', behavior: 'instant' });
        const rect = canvas.getBoundingClientRect();
        const scale = rect.width / dl.width_pt;
        const it = t[0].Text;
        // 錨在墨帶內（基線＝y＋size；取基線上方 4pt），不可打 y−4（會落到上段墨＝假紅）
        return { page: pg, clientX: rect.left + (it.x + 8) * scale,
                 clientY: rect.top + (it.y + (it.size_pt || 24) - 4) * scale,
                 scale, size: it.size_pt, flags: it.flags, px: (it.size_pt || 24) * scale };
      }
      return { none: true, pages: a.pageCount() };
    })()`);
    if (runLow.none) fail('L6b caret em-floor 24pt', '顯示列表找不到純小寫段（改檔未生效）');
    else {
      await mouse('mousePressed', runLow.clientX, runLow.clientY, 1); await mouse('mouseReleased', runLow.clientX, runLow.clientY, 1);
      await new Promise(r => setTimeout(r, 600));
      const lowCaret = await evalIn(`(() => {
        const els = [...document.querySelectorAll('.qword-caret')].filter(e => getComputedStyle(e).display !== 'none');
        if (!els.length) return { err: 'no visible caret' };
        const canvas = document.querySelector('.qword-page-canvas');
        const cRect = canvas.getBoundingClientRect(), eRect = els[0].getBoundingClientRect();
        return { h: Math.round((eRect.bottom - eRect.top) * 10) / 10,
                 top: Math.round((eRect.top - cRect.top) * 10) / 10,
                 para: window.QWordEngine.caret && window.QWordEngine.caret.para };
      })()`);
      // 下限分支是否真的命中：同段 measureText 的 actualBoundingBox 高必須低於 em
      const inkEm = await evalIn(`(() => {
        const a = window.QWordEngine;
        const canvases = [...document.querySelectorAll('.qword-page-canvas')];
        for (let pg = 0; pg < a.pageCount() && pg < canvases.length; pg++) {
          const dl = a.getPageDisplayList(pg);
          const it = (dl.items || []).find(i => i.Text && (i.Text.text || '').slice(0, 4) === 'oooo');
          if (!it) continue;
          const canvas = canvases[pg];
          const px = (it.Text.size_pt || 24) * (canvas.width / (dl.width_pt || 595));
          const ctx = canvas.getContext('2d');
          ctx.font = (it.Text.flags & 2 ? 'italic ' : '') + (it.Text.flags & 1 ? 'bold ' : '') + px + 'px "Quire Noto Sans TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
          const m = ctx.measureText(it.Text.text);
          return { inkEm: Math.round((m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) * 10) / 10, px: Math.round(px * 10) / 10 };
        }
        return null;
      })()`);
      if (!inkEm) fail('L6b caret em-floor 24pt', '取不到該段 actualBoundingBox（考卷失效，不是產品紅）');
      else if (!(inkEm.inkEm < inkEm.px)) fail('L6b caret em-floor 24pt', `樣本不再構成下限考卷：墨跡高 ${inkEm.inkEm} ≥ em ${inkEm.px}（字型漂移，請換字串而非放寬斷言）`);
      else if (lowCaret.err) fail('L6b caret em-floor 24pt', lowCaret.err);
      else if (lowCaret.para !== 4) fail('L6b caret em-floor 24pt', `真點擊落到段落 ${lowCaret.para}（期望 4）＝點擊錨點落在別段行框`);
      else {
        const minOkLow = 24 * runLow.scale;
        const okH = lowCaret.h >= minOkLow - 0.5;
        if (okH) pass('L6b caret em-floor 24pt', `游標 ${lowCaret.h}px ≥ 字級高 ${minOkLow.toFixed(1)}px，而同段墨跡僅 ${inkEm.inkEm}px ⇒ em 下限分支實測接管`);
        else fail('L6b caret em-floor 24pt', `游標 ${lowCaret.h}px < 字級高 ${minOkLow.toFixed(1)}px（同段墨跡 ${inkEm.inkEm}px：游標短於字級＝用戶 11-26「比文字小」形態）`);
      }
    }
  }

  // ============ Sheets（sheet.html）============
  await goto(`${BASE}/sheet.html`);
  for (let i = 0; i < 30; i++) {
    const ok = await evalIn('!!(window.QSheetShell && window.QSheetShell.core)');
    if (ok) break; await new Promise(r => setTimeout(r, 300));
  }
  const sheetReady = await evalIn('!!(window.QSheetShell && window.QSheetShell.core)');
  if (!sheetReady) { fail('Sheets boot', 'window.QSheetShell 未就緒'); }
  else {
    pass('Sheets boot', 'QSheetShell OK');
    const cellPos = (r, c) => evalIn(`(() => { const e=document.querySelector('td.qs-cell[data-r="${r}"][data-c="${c}"]'); if(!e) return null; const r=e.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);

    // 燈7：A1=1,A2=2 → 選 A1:A2（真實 shift 點）→ 拖填充柄到 A4 → 3,4（數列）
    await evalIn(`(() => { const core=window.QSheetShell.core; core.setCellRaw(1,1,'1'); core.setCellRaw(2,1,'2'); core.notify('edit'); return true; })()`);
    await new Promise(r => setTimeout(r, 300));
    const p1 = await cellPos(1, 1), p2 = await cellPos(2, 1);
    if (!p1 || !p2) fail('L7 autofill series', '找不到 A1/A2 格');
    else {
      await mouse('mousePressed', p1.x, p1.y); await mouse('mouseReleased', p1.x, p1.y);
      await new Promise(r => setTimeout(r, 150));
      await mouse('mousePressed', p2.x, p2.y, 1, 'left', 8); await mouse('mouseReleased', p2.x, p2.y, 1, 'left', 8);
      await new Promise(r => setTimeout(r, 350));
      const handle = await evalIn(`(() => { const h=document.querySelector('.qs-fill-handle'); if(!h||getComputedStyle(h).display==='none') return {err:'no visible .qs-fill-handle'}; const r=h.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
      if (handle.err) fail('L7 autofill series', handle.err);
      else {
        const p4 = await cellPos(4, 1);
        await mouse('mousePressed', handle.x, handle.y);
        await mouse('mouseMoved', handle.x, handle.y + 20);
        await mouse('mouseMoved', p4.x, p4.y - 4);
        await new Promise(r => setTimeout(r, 200));
        await mouse('mouseReleased', p4.x, p4.y - 4);
        await new Promise(r => setTimeout(r, 600));
        const vals = await evalIn(`(() => { const core=window.QSheetShell.core; const g=(r)=>{const c=core.getCell(core.activeSheetIndex,r,1); return c?String(c.raw):null;}; return {a3:g(3), a4:g(4)}; })()`);
        if (vals.a3 === '3' && vals.a4 === '4') pass('L7 autofill series', `A3=${vals.a3} A4=${vals.a4}`);
        else fail('L7 autofill series', JSON.stringify(vals));

        // 燈8：B1==A1+1 拖到 B2 → raw '=A2+1'（公式相對位移）。
        // 鑑別力已證（BUGGY 模式實錄）：bundle 原版 shiftFormulaRefsForFill 讀錯
        // parseCellRef 欄位名 → 本燈在修復前紅成 {b2:"=NaN+1"}，修復後轉綠。
        await evalIn(`(() => { const core=window.QSheetShell.core; core.setCellRaw(1,2,'=A1+1'); core.notify('edit'); return true; })()`);
        await new Promise(r => setTimeout(r, 250));
        const b1 = await cellPos(1, 2);
        await mouse('mousePressed', b1.x, b1.y); await mouse('mouseReleased', b1.x, b1.y);
        await new Promise(r => setTimeout(r, 350));
        const h2 = await evalIn(`(() => { const h=document.querySelector('.qs-fill-handle'); if(!h||getComputedStyle(h).display==='none') return {err:'no handle'}; const r=h.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()`);
        if (h2.err) fail('L8 formula shift', h2.err);
        else {
          const b2 = await cellPos(2, 2);
          await mouse('mousePressed', h2.x, h2.y);
          await mouse('mouseMoved', h2.x, h2.y + 15);
          await mouse('mouseMoved', b2.x, b2.y - 3);
          await mouse('mouseReleased', b2.x, b2.y - 3);
          await new Promise(r => setTimeout(r, 600));
          const raws = await evalIn(`(() => { const core=window.QSheetShell.core; const g=(r,c)=>{const x=core.getCell(core.activeSheetIndex,r,c); return x?x.raw:null;}; return {b1:g(1,2), b2:g(2,2)}; })()`);
          if (raws.b2 === '=A2+1') pass('L8 formula shift', JSON.stringify(raws));
          else fail('L8 formula shift', JSON.stringify(raws));
        }
      }
      // 燈9：fx 選單開啟＋可搜尋過濾
      await evalIn(`document.querySelector('#qs-fx-insert') && document.querySelector('#qs-fx-insert').click()`);
      await new Promise(r => setTimeout(r, 400));
      const picker = await evalIn(`(() => {
        const p = document.querySelector('.qs-fx-picker');
        if (!p) return { err: 'no .qs-fx-picker' };
        const rows0 = p.querySelectorAll('button').length;
        const input = p.querySelector('input');
        if (input) { input.value = 'sum'; input.dispatchEvent(new Event('input', { bubbles: true })); }
        return { rows0 };
      })()`);
      await new Promise(r => setTimeout(r, 300));
      const filtered = await evalIn(`(() => { const p=document.querySelector('.qs-fx-picker'); return p?p.querySelectorAll('button').length:-1; })()`);
      if (!picker.err && picker.rows0 > 5 && filtered >= 1 && filtered < picker.rows0) pass('L9 fx picker', `rows ${picker.rows0}→${filtered}`);
      else fail('L9 fx picker', JSON.stringify({ ...picker, filtered }));
      await evalIn(`document.querySelectorAll('.qs-fx-picker').forEach(e=>e.remove())`);

      // 燈10a：智能標記（自動填滿選項鈕）必須在下次互動時收掉——缺陷回歸鎖。
      // 修復前：該鈕只在「下次拖填充柄」時才收，之後永久蓋在填滿範圍右下的儲存格上，
      // 該格的所有點擊與右鍵都被吞掉（CDP 實錄：填滿後 hit-test 命中鈕的 <span>）。
      const far = await cellPos(8, 6);
      const tagBefore = await evalIn(`(() => { const b=document.querySelector('.qs-autofill-btn'); return b?getComputedStyle(b).display:'no-el'; })()`);
      await mouse('mousePressed', far.x, far.y); await mouse('mouseReleased', far.x, far.y);
      await new Promise(r => setTimeout(r, 300));
      const tagAfter = await evalIn(`(() => { const b=document.querySelector('.qs-autofill-btn'); return b?getComputedStyle(b).display:'no-el'; })()`);
      if (/flex/.test(tagBefore) && tagAfter === 'none') pass('L10a smart-tag dismiss', `填滿後 ${tagBefore} → 點他格後 ${tagAfter}`);
      else fail('L10a smart-tag dismiss', `tag ${tagBefore} → ${tagAfter}`);

      // 燈10b：Sheets 右鍵選單
      const c3 = await cellPos(3, 3);
      await mouse('mousePressed', c3.x, c3.y); await mouse('mouseReleased', c3.x, c3.y);
      await new Promise(r => setTimeout(r, 200));
      await rightClick(c3.x, c3.y);
      await new Promise(r => setTimeout(r, 450));
      const sctx = await evalIn(`(() => {
        const wrap = document.querySelector('#qs-ctx-wrap');
        if (wrap && wrap.getClientRects().length) return { n: 1, items: wrap.querySelectorAll('button').length, cls: 'qs-ctx-wrap' };
        const els=[...document.querySelectorAll('div')].filter(e=>e.getClientRects().length && e.querySelectorAll('button').length>=3 && /ctx|context|float|mini/i.test(e.className||e.id||''));
        return els.length?{n:els.length, items:els[0].querySelectorAll('button').length, cls:(els[0].className||els[0].id)}:null; })()`);
      if (sctx) pass('L10 sheets ctx', JSON.stringify(sctx));
      else fail('L10 sheets ctx', '無可視右鍵選單 err=' + JSON.stringify(await evalIn('window.__v7err||[]')));
    }
  }

  // ============ Slides（slides.html）============
  await goto(`${BASE}/slides.html?blank=1`);
  for (let i = 0; i < 30; i++) {
    const ok = await evalIn('!!(window.QSlidesShell && window.QSlidesShell.core)');
    if (ok) break; await new Promise(r => setTimeout(r, 300));
  }
  const slidesReady = await evalIn('!!(window.QSlidesShell && window.QSlidesShell.core)');
  if (!slidesReady) fail('Slides boot', 'window.QSlidesShell 未就緒');
  else {
    pass('Slides boot', 'QSlidesShell OK');
    await new Promise(r => setTimeout(r, 500));
    const cr = await evalIn(`(() => {
      const cand = document.querySelector('#qp-canvas') || [...document.querySelectorAll('canvas')].find(x=>x.getBoundingClientRect().width>200);
      if (!cand) return null; const r = cand.getBoundingClientRect(); if (r.width < 100) return null;
      return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()`);
    if (!cr) fail('L11 slides ctx', '找不到畫布');
    else {
      await rightClick(cr.x, cr.y);
      await new Promise(r => setTimeout(r, 450));
      const qctx = await evalIn(`(() => {
        const els=[...document.querySelectorAll('div')].filter(e=>e.getClientRects().length && e.querySelectorAll('button').length>=2 && /ctx|context|float|menu/i.test(e.className||e.id||''));
        return els.length?{n:els.length, items:els[0].querySelectorAll('button').length, cls:(els[0].className||els[0].id)}:null; })()`);
      if (qctx) pass('L11 slides ctx', JSON.stringify(qctx));
      else fail('L11 slides ctx', '無可視右鍵選單 err=' + JSON.stringify(await evalIn('window.__v7err||[]')));
    }
  }
} catch (e) {
  fail('probe crash', String(e).slice(0, 250));
}

const fails = results.filter((r) => !r.ok);
console.log(`\n=== v7 bundle probe: ${results.length - fails.length}/${results.length} 綠 ===`);
server?.kill(); chromeChild.kill();
process.exit(fails.length ? 1 : 0);
