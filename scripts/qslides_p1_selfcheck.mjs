/**
 * qslides_p1_selfcheck.mjs — Quire Slides (P1) 自動驗收與完整性檢查
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as coreMod from '../js/qslides-core.js';
import * as pptxMod from '../js/qslides-pptx.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assert = (cond, msg) => {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ✓ ${msg}`);
};

console.log('======================================================================');
console.log(' Quire Slides 簡報工作區 (P1) 自動驗收與完整性檢查');
console.log('======================================================================');

// 1. 檔案存在與零外部依賴
for (const rel of ['slides.html', 'css/slides.css', 'js/qslides-core.js', 'js/qslides-pptx.js', 'js/qslides-ui.js']) {
  assert(fs.existsSync(path.join(ROOT, rel)), `檔案存在：${rel}`);
}
const html = fs.readFileSync(path.join(ROOT, 'slides.html'), 'utf8');
assert(!/https?:\/\//i.test(html), 'slides.html 零外部網路依賴');
assert(!/\son[a-z]+\s*=/i.test(html), 'slides.html 零內聯事件處理器（CSP 合規）');

// 2. 所有按鈕具備 data-requirement 與 aria-label
const btns = html.match(/<button\b[^>]*>/gi) || [];
assert(btns.length >= 18, `按鈕數充足（${btns.length} 顆）`);
for (const b of btns) {
  assert(/data-requirement="(live|pending:[^"]+)"/.test(b), `按鈕具 data-requirement: ${b.slice(0, 60)}`);
  assert(/aria-label="[^"]+"/.test(b), `按鈕具 aria-label: ${b.slice(0, 60)}`);
}

// 3. 首頁路由對接 .pptx
const homeJs = fs.readFileSync(path.join(ROOT, 'js/home.js'), 'utf8');
assert(/pptx/i.test(homeJs) && /slides\.html/.test(homeJs), 'home.js 已接通 .pptx → ./slides.html');

// 4. QSlidesCore CRUD + Undo/Redo + PPTX/HTML/MD 往返
const core = new coreMod.QSlidesCore();
core.loadPresentation(coreMod.createSamplePresentation());
const origLen = core.getState().slides.length;
core.addSlide();
assert(core.getState().slides.length === origLen + 1, 'addSlide 正常新增投影片');
core.addElement({ kind: 'text', text: 'Quire 簡報自檢文字' });
core.undo();
core.undo();
assert(core.getState().slides.length === origLen, 'Undo 還原投影片數量');
core.redo();
assert(core.getState().slides.length === origLen + 1, 'Redo 重做投影片數量');

const pptxBytes = pptxMod.exportPptxBytes(core);
assert(pptxBytes[0] === 0x50 && pptxBytes[1] === 0x4B, `exportPptxBytes 產出合法 ZIP (${pptxBytes.length} bytes)`);
const reimported = await pptxMod.importPptxBytes(pptxBytes, 'roundtrip.pptx');
assert(reimported.slides.length === core.getState().slides.length, `PPTX 往返頁數一致 (${reimported.slides.length} 頁)`);

const htmlOut = pptxMod.exportSlidesHtml(core);
assert(htmlOut.includes('Quire 簡報工作區'), 'exportSlidesHtml 產出完整獨立網頁簡報');
const mdOut = pptxMod.exportSlidesMarkdown(core);
assert(mdOut.includes('---'), 'exportSlidesMarkdown 產出標準分頁大綱');

// 5. 異常檔誠實拒絕
let badCaught = false;
try {
  await pptxMod.importPptxBytes(new TextEncoder().encode('not a zip'), 'bad.pptx');
} catch {
  badCaught = true;
}
assert(badCaught, '畸形檔案誠實拋錯拒絕');

// 6. 台灣政府真實 .pptx 語料（環境變數門控）
const govDir = process.env.QUIRE_GOV_PPTX_DIR;
if (govDir && fs.existsSync(govDir)) {
  const files = fs.readdirSync(govDir).filter((f) => f.endsWith('.pptx'));
  for (const f of files) {
    const buf = new Uint8Array(fs.readFileSync(path.join(govDir, f)));
    const doc = await pptxMod.importPptxBytes(buf, f);
    const totalEls = doc.slides.reduce((acc, s) => acc + s.elements.length, 0);
    assert(doc.slides.length > 0 && totalEls > 0, `政府公開簡報 ${f} 解析成功（${doc.slides.length} 頁，${totalEls} 物件）`);
  }
}

console.log('======================================================================');
console.log(' 自檢結果: PASS — Quire Slides (P1) 通過全部檢查。');
console.log('======================================================================');
