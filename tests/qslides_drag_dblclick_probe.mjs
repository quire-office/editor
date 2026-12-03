/**
 * qslides_drag_dblclick_probe.mjs — Quire Slides C4/C5/C1 CDP 真滑鼠回歸探針
 *
 * 驗收硬門檻：
 *   L1 外殼佈局鎖（C4）：.m365-shell 橫向並排，.m365-rail 位於 .m365-main 左側而非上方堆疊。
 *   L2 真滑鼠拖曳跟手鎖（C5）：以 Input.dispatchMouseEvent 真拖曳標題方塊，
 *      拖曳中（放開滑鼠前）DOM 位置即跟手位移 >= 50px，放開後模型座標更新，且 Ctrl+Z 復原原位。
 *   L3 真滑鼠雙擊編輯鎖（C5）：對同一文字元素連發兩次真實滑鼠點擊觸發 dblclick，
 *      進入 contentEditable 編輯態並以 Input.insertText 寫入文字，blur 後回寫模型。
 *   L4 降級唯讀橫幅與鎖存鎖（C1）：匯入含表格＋圖表的 PPTX（t3 或合成樣本）後，
 *      #qp-lossy-banner 可見、畫布投影出 <table> 與圖表佔位框，點「存為 .pptx」必彈出
 *      帶 -quirified 後綴＋強制確認勾選之另存對話框，不得靜默原名覆蓋。
 *
 * 用法：node tests/qslides_drag_dblclick_probe.mjs
 *   env：QSLIDES_HTTP_PORT（預設 8941）、QSLIDES_CDP_PORT（預設 9241）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as pptxMod from '../js/qslides-pptx.js';
import { ensureOwnStaticServer } from './lib/self_serve_gate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
const HTTP_PORT = process.env.QSLIDES_HTTP_PORT || '8941';
const CDP_PORT = process.env.QSLIDES_CDP_PORT || '9241';
const CDP_HTTP = `http://127.0.0.1:${CDP_PORT}`;
const BASE_URL = process.env.QSLIDES_URL || `http://127.0.0.1:${HTTP_PORT}/slides.html?sample=1`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 自起站綁定自證（t_b3f6abac，實錄 t_d4a2c47e）：舊版 spawn 後**不看綁定成敗**，埠被佔時
// python 立刻死掉、探針照測埠上佔用者（殭屍站）＝假紅／假綠。改走共用三道閘（埠乾淨＋
// 子進程活著＋serve 內容指紋==本樹），不過閘即刻 rc=1 點名埠與佔用者 pid。
// 碰撞策略＝明確報錯（不自動換埠，要換請顯式給 QSLIDES_HTTP_PORT）。
const ownServer = !process.env.QSLIDES_URL;
const httpGate = ownServer ? await ensureOwnStaticServer({
  root: ROOT, port: Number(HTTP_PORT), envName: 'QSLIDES_HTTP_PORT', page: 'slides.html',
  label: 'qslides_drag_dblclick_probe', detached: true,
}) : null;
if (!ownServer) console.log(`[注意] QSLIDES_URL 顯式指向外部站 ${process.env.QSLIDES_URL}（自起站指紋自證不適用）。`);
const httpChild = httpGate ? httpGate.child : null;   // 收尾處皆 try{}catch{}，null 安全

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener('message', (m) => {
      const d = JSON.parse(m.data);
      if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); }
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
}

const results = [];
const pass = (n, d) => { results.push({ n, ok: true, d }); console.log(`  ✓ ${n}｜${d}`); };
const fail = (n, d) => { results.push({ n, ok: false, d }); console.log(`  ✗ ${n}｜${d}`); };

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qslides-cdp-'));
const chromeChild = spawn(CHROME, [
  '--headless=new', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${CDP_PORT}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' });

const cleanup = () => {
  try { process.kill(-httpChild.pid, 'SIGKILL'); } catch {}
  try { chromeChild.kill('SIGKILL'); } catch {}
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
};

let cdp = null;
let ws = null;
for (let i = 0; i < 40 && !cdp; i++) {
  await sleep(350);
  try {
    const list = await (await fetch(`${CDP_HTTP}/json/list`)).json();
    const t = list.find((x) => x.type === 'page');
    if (!t) continue;
    ws = new WebSocket(t.webSocketDebuggerUrl);
    cdp = await new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(new CDP(ws)));
      ws.addEventListener('error', () => reject(new Error('CDP WS 連線失敗')));
      setTimeout(() => reject(new Error('CDP WS 逾時')), 4000);
    });
  } catch { cdp = null; }
}
if (!cdp) {
  console.error('起不了 headless Chrome');
  cleanup();
  process.exit(1);
}

const pageErrors = [];
cdp.ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data);
  if (d.method === 'Runtime.exceptionThrown') {
    pageErrors.push(String(d.params?.exceptionDetails?.exception?.description || d.params?.exceptionDetails?.text || '').slice(0, 160));
  }
  // 離頁未儲存提醒（beforeunload）自動 accept，避免程式換頁卡死
  if (d.method === 'Page.javascriptDialogOpening') {
    cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  }
});

const evalIn = async (expr) => {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, timeout: 20000 });
  if (r.error) throw new Error('CDP 錯誤: ' + JSON.stringify(r.error));
  if (r.result?.exceptionDetails) {
    throw new Error('頁內例外: ' + String(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text).slice(0, 240));
  }
  return r.result?.result?.value;
};

try {
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  await cdp.send('Page.navigate', { url: BASE_URL });
  for (let i = 0; i < 60; i++) {
    const ready = await evalIn('document.readyState === "complete" && !!window.QSlidesShell && document.querySelectorAll("#qp-canvas .qp-el").length >= 2').catch(() => false);
    if (ready) break;
    await sleep(200);
  }
  await sleep(300);

  // L1：C4 外殼佈局鎖（.m365-rail 與 .m365-main 橫向並排）
  const layout = await evalIn(`(() => {
    const shell = document.querySelector('.m365-shell');
    const rail = document.querySelector('.m365-rail');
    const main = document.querySelector('.m365-main');
    if (!shell || !rail || !main) return { ok: false, reason: 'missing-node' };
    const r = rail.getBoundingClientRect();
    const m = main.getBoundingClientRect();
    return {
      ok: m.left >= r.right - 2 && Math.abs(m.top - r.top) <= 2 && m.width >= 900,
      rail: { left: r.left, top: r.top, right: r.right, width: r.width },
      main: { left: m.left, top: m.top, right: m.right, width: m.width },
    };
  })()`);
  if (layout?.ok) pass('L1 外殼佈局鎖（C4）', `rail.right=${Math.round(layout.rail.right)} main.left=${Math.round(layout.main.left)} main.width=${Math.round(layout.main.width)}`);
  else fail('L1 外殼佈局鎖（C4）', JSON.stringify(layout));

  // L2：C5 真滑鼠拖曳跟手鎖＋放手模型更新＋Undo 復原鎖
  const target = await evalIn(`(() => {
    const nodes = [...document.querySelectorAll('#qp-canvas .qp-el')];
    const el = nodes.find((n) => n.textContent.includes('Quire 簡報工作區'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const model = window.QSlidesShell.core.getActiveSlide().elements.find((e) => e.id === el.dataset.elId);
    return { id: el.dataset.elId, x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, mx: model.x, my: model.y };
  })()`);
  if (!target) throw new Error('找不到示範標題文字元素');

  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(60);
  for (let step = 1; step <= 6; step++) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: target.x + step * 20,
      y: target.y + step * 10,
      button: 'left',
      buttons: 1,
    });
    await sleep(30);
  }
  const midDrag = await evalIn(`(() => {
    const el = document.querySelector('#qp-canvas .qp-el[data-el-id="${target.id}"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top };
  })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x + 120, y: target.y + 60, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(120);

  const afterDrag = await evalIn(`(() => {
    const m = window.QSlidesShell.core.getActiveSlide().elements.find((e) => e.id === '${target.id}');
    return { mx: m?.x, my: m?.y };
  })()`);
  const midDx = midDrag ? midDrag.left - target.left : 0;
  const midDy = midDrag ? midDrag.top - target.top : 0;
  if (midDx >= 60 && midDy >= 30 && afterDrag.mx > target.mx + 40 && afterDrag.my > target.my + 20) {
    pass('L2a 真滑鼠拖曳跟手鎖（C5）', `拖曳中 DOM 位移=(+${Math.round(midDx)},+${Math.round(midDy)})px 模型 (${target.mx},${target.my})→(${afterDrag.mx},${afterDrag.my})`);
  } else {
    fail('L2a 真滑鼠拖曳跟手鎖（C5）', `mid=(${Math.round(midDx)},${Math.round(midDy)}) after=${JSON.stringify(afterDrag)} orig=(${target.mx},${target.my})`);
  }

  await evalIn('window.QSlidesShell.onCommand("edit.undo")');
  await sleep(80);
  const afterUndo = await evalIn(`(() => {
    const m = window.QSlidesShell.core.getActiveSlide().elements.find((e) => e.id === '${target.id}');
    return { mx: m?.x, my: m?.y };
  })()`);
  if (afterUndo.mx === target.mx && afterUndo.my === target.my) {
    pass('L2b 拖曳後 Undo 還原鎖', `還原至 (${afterUndo.mx},${afterUndo.my})`);
  } else {
    fail('L2b 拖曳後 Undo 還原鎖', `預期 (${target.mx},${target.my}) 實得 ${JSON.stringify(afterUndo)}`);
  }

  // L3：C5 真滑鼠雙擊觸發 contentEditable 編輯文字鎖
  const dblTarget = await evalIn(`(() => {
    const el = document.querySelector('#qp-canvas .qp-el[data-el-id="${target.id}"]');
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dblTarget.x, y: dblTarget.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dblTarget.x, y: dblTarget.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(40);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dblTarget.x, y: dblTarget.y, button: 'left', buttons: 1, clickCount: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dblTarget.x, y: dblTarget.y, button: 'left', buttons: 0, clickCount: 2 });
  await sleep(120);

  const editState = await evalIn(`(() => {
    const el = document.querySelector('#qp-canvas .qp-el[data-el-id="${target.id}"]');
    return { editable: !!el?.isContentEditable, hasClass: !!el?.classList.contains('editing'), focused: document.activeElement === el };
  })()`);
  if (editState.editable && editState.hasClass) {
    await cdp.send('Input.insertText', { text: '已編輯' });
    await sleep(60);
    await evalIn(`document.querySelector('#qp-canvas .qp-el[data-el-id="${target.id}"]')?.blur()`);
    await sleep(100);
    const updatedText = await evalIn(`window.QSlidesShell.core.getActiveSlide().elements.find((e) => e.id === '${target.id}')?.text || ''`);
    if (updatedText.includes('已編輯')) {
      pass('L3 真滑鼠雙擊編輯文字鎖（C5）', `進入 contentEditable 且寫回模型 text=${JSON.stringify(updatedText)}`);
    } else {
      fail('L3 真滑鼠雙擊編輯文字鎖（C5）', `進編輯態但未寫回模型 text=${JSON.stringify(updatedText)}`);
    }
  } else {
    fail('L3 真滑鼠雙擊編輯文字鎖（C5）', `dblclick 未進入編輯態：${JSON.stringify(editState)}`);
  }

  // L4：C1 含表格＋圖表匯入橫幅＋表格投影＋存檔強制改名確認鎖
  const t3Path = '/home/jerry/.hermes/cache/scratch/pptx_corpus/t3_table_chart.pptx';
  let t3Bytes;
  if (fs.existsSync(t3Path)) {
    t3Bytes = [...fs.readFileSync(t3Path)];
  } else {
    const synXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
      '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="T"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="914400"/><a:ext cx="5486400" cy="1828800"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="2743200"/></a:tblGrid><a:tr h="609600"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>格 R0C0</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>' +
      '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="C"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="6400800" y="914400"/><a:ext cx="3657600" cy="2743200"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>' +
      '</p:spTree></p:cSld></p:sld>';
    const buf = pptxMod.writeZipStore([
      ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>'],
      ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
      ['ppt/presentation.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'],
      ['ppt/_rels/presentation.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
      ['ppt/slides/slide1.xml', synXml],
    ]);
    t3Bytes = [...buf];
  }
  const c1Res = await evalIn(`(async () => {
    const ok = await window.QSlidesShell.openFile(new Uint8Array(${JSON.stringify(t3Bytes)}), 't3_table_chart.pptx');
    const banner = document.getElementById('qp-lossy-banner');
    const hasTable = !!document.querySelector('#qp-canvas table.qp-el-table');
    const hasPlaceholder = !!document.querySelector('#qp-canvas .qp-el-unsupported');
    window.QSlidesShell.onCommand('file.savePptx');
    const dlg = document.getElementById('qp-saveas-dialog');
    const outName = document.getElementById('qp-saveas-name')?.value || '';
    const hasAck = !!document.getElementById('qp-saveas-lossy-ack');
    return { ok, bannerVisible: !!banner && !banner.hidden, bannerText: banner?.textContent?.slice(0, 80) || '', hasTable, hasPlaceholder, dlgOpen: !!dlg, outName, hasAck };
  })()`);
  if (c1Res.ok && c1Res.bannerVisible && c1Res.hasTable && c1Res.hasPlaceholder && c1Res.dlgOpen && /-quirified$/.test(c1Res.outName) && c1Res.hasAck) {
    pass('L4 降級橫幅與防覆蓋鎖（C1）', `outName=${c1Res.outName} table=${c1Res.hasTable} placeholder=${c1Res.hasPlaceholder}`);
  } else {
    fail('L4 降級橫幅與防覆蓋鎖（C1）', JSON.stringify(c1Res));
  }

  if (pageErrors.length > 0) {
    fail('L5 零頁內例外', pageErrors.join(' | '));
  } else {
    pass('L5 零頁內例外', '0 uncaught exceptions');
  }
} finally {
  try { ws?.close(); } catch {}
  cleanup();
}

const failed = results.filter((r) => !r.ok);
console.log('======================================================================');
console.log(failed.length === 0
  ? ` 探針結果: PASS（${results.length}/${results.length} 盞全綠）`
  : ` 探針結果: FAIL（${failed.length} 盞紅）`);
console.log('======================================================================');
process.exit(failed.length === 0 ? 0 : 1);
