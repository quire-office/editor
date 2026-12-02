/**
 * qslides_p1_selfcheck.mjs — Quire Slides (P1) 自動驗收與回歸考卷
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as coreMod from '../js/qslides-core.js';
import * as pptxMod from '../js/qslides-pptx.js';
import { createGateReporter, skipTail, strictNotice, strictFailLine } from './gate_report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// S9-E 誠實計數：跳過項一律逐條具名進尾語，嚴格模式（QUIRE_GATE_STRICT=1）算紅。
const gate = createGateReporter();
let redFailures = 0;

const assert = (cond, msg) => {
  if (!cond) {
    redFailures += 1;
    throw new Error(`FAIL: ${msg}`);
  }
  console.log(`  ✓ ${msg}`);
};

// 呼叫端傳「舊 [SKIP] 行」的訊息文字（保持同族輸出），此處拆出名稱與原因再入冊。
const skip = (msg) => {
  const bare = String(msg).replace(/^跳過/, '').trim();
  const m = /^外部語料實測(.*)$/.exec(bare);
  if (m) gate.skip('外部真實 .pptx 語料實測', `未執行原因：${m[1]}`, '真實政府簡報的解析回歸（合成 PPTX 覆蓋不到群組／表格／佔位符實態）');
  else gate.skip(bare || '未命名檢查', '原因未標', '無法歸檔——請補原因');
};

/** 構造最小合法合成 PPTX，供離線對抗回退鎖使用（零外部檔依賴）。 */
function makeSyntheticPptx({ slideXml, slideRelsXml = '' }) {
  const ct =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
    '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
    '</Types>';
  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
    '</Relationships>';
  const presXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    '<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>' +
    '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>';
  const presRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
    '</Relationships>';
  const entries = [
    ['[Content_Types].xml', ct],
    ['_rels/.rels', rootRels],
    ['ppt/presentation.xml', presXml],
    ['ppt/_rels/presentation.xml.rels', presRels],
    ['ppt/slides/slide1.xml', slideXml],
  ];
  if (slideRelsXml) entries.push(['ppt/slides/_rels/slide1.xml.rels', slideRelsXml]);
  return pptxMod.writeZipStore(entries);
}

console.log('======================================================================');
console.log(' Quire Slides 簡報工作區 (P1) 自動驗收與完整性檢查');
console.log('======================================================================');

// 1. 檔案存在、零外部依賴、CSP 與外殼 class 靜態斷言（C4 回退鎖）
for (const rel of ['slides.html', 'css/slides.css', 'css/m365-shell.css', 'js/qslides-core.js', 'js/qslides-pptx.js', 'js/qslides-ui.js']) {
  assert(fs.existsSync(path.join(ROOT, rel)), `檔案存在：${rel}`);
}
const html = fs.readFileSync(path.join(ROOT, 'slides.html'), 'utf8');
const slidesCss = fs.readFileSync(path.join(ROOT, 'css/slides.css'), 'utf8');
const shellCss = fs.readFileSync(path.join(ROOT, 'css/m365-shell.css'), 'utf8');
const slidesUiJs = fs.readFileSync(path.join(ROOT, 'js/qslides-ui.js'), 'utf8');

assert(!/https?:\/\//i.test(html), 'slides.html 零外部網路依賴');
assert(!/https?:\/\//i.test(slidesCss), 'css/slides.css 零外部網路依賴');
assert(!/\son[a-z]+\s*=/i.test(html), 'slides.html 零內聯事件處理器（CSP 合規）');
assert(/http-equiv="Content-Security-Policy"[^>]*connect-src 'self'/i.test(html), 'slides.html 含 connect-src \'self\' CSP');
assert(/@media\s+print/.test(slidesCss), 'css/slides.css 含 @media print 列印樣式（M1）');

// C4 靜態斷言：slides.html 用到的每個 m365-* class 都必須在 css/m365-shell.css 有定義
const usedM365Classes = new Set();
for (const m of html.matchAll(/\bclass="([^"]+)"/g)) {
  for (const cls of m[1].split(/\s+/)) {
    if (cls.startsWith('m365-')) usedM365Classes.add(cls);
  }
}
assert(usedM365Classes.size >= 4, `slides.html 抽取到 ${usedM365Classes.size} 個 m365-* class`);
for (const cls of usedM365Classes) {
  const defRe = new RegExp(`\\.${cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);
  assert(defRe.test(shellCss), `C4 回退鎖：slides.html 使用的 .${cls} 於 css/m365-shell.css 有定義`);
}

// 2. 按鈕誠實標記、cache-skew 守門與 M2 防插值
const btns = html.match(/<button\b[^>]*>/gi) || [];
assert(btns.length >= 18, `按鈕數充足（${btns.length} 顆）`);
for (const b of btns) {
  assert(/data-requirement="(live|pending:[^"]+)"/.test(b), `按鈕具 data-requirement: ${b.slice(0, 60)}`);
  assert(/aria-label="[^"]+"/.test(b), `按鈕具 aria-label: ${b.slice(0, 60)}`);
}
assert(/function\s+guardCacheSkew\s*\(/.test(slidesUiJs), 'qslides-ui.js 具備 cache-skew 啟動守門');
assert(/nameInput\.value\s*=/.test(slidesUiJs) && !/card\.innerHTML/.test(slidesUiJs), 'M2：另存對話框採 DOM property 賦值，無 innerHTML 插值');
assert(/nameInput\.disabled\s*=\s*isPdf/.test(slidesUiJs), 'M1：另存選 PDF 時停用檔名輸入框');

// 3. 首頁全鏈白名單對接 .pptx
const homeJs = fs.readFileSync(path.join(ROOT, 'js/home.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
assert(/ALLOWED_EXT_RE\s*=\s*\/[^/]*pptx[^/]*\/i/.test(homeJs), 'home.js ALLOWED_EXT_RE 包含 pptx');
assert(/SLIDE_EXT_RE\s*=\s*\/[^/]*pptx[^/]*\/i/.test(homeJs) && /slides\.html/.test(homeJs), 'home.js SLIDE_EXT_RE 路由至 ./slides.html');
assert(/id="pick"[^>]*\.pptx/i.test(indexHtml), 'index.html #pick accept 包含 .pptx');

// 4. QSlidesCore CRUD + Undo/Redo + 未知指令誠實回絕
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
const bogusRes = core.onCommand('nonexistent.cmd', null, 'live');
assert(bogusRes.handled === false && bogusRes.requirement !== 'live', 'onCommand 對未知指令不得假回 live');

// 5. C2 + C3 回退鎖：講者備忘稿往返＋匯出 part 必含 master/layout/theme/notesSlide 與完整 Content-Types
const testNote = '第二頁備忘回歸測試：確認存檔再重開後完全不遺失。';
core.goToSlide(0);
core.setSlideNotes(testNote);
const pptxBytes = pptxMod.exportPptxBytes(core);
assert(pptxBytes[0] === 0x50 && pptxBytes[1] === 0x4B, `exportPptxBytes 產出合法 ZIP (${pptxBytes.length} bytes)`);

const { entries: exportedEntries } = await pptxMod.readZipEntriesWithDiagnostics(pptxBytes);
for (const reqPart of [
  '[Content_Types].xml',
  '_rels/.rels',
  'ppt/presentation.xml',
  'ppt/_rels/presentation.xml.rels',
  'ppt/slideMasters/slideMaster1.xml',
  'ppt/slideMasters/_rels/slideMaster1.xml.rels',
  'ppt/slideLayouts/slideLayout1.xml',
  'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
  'ppt/theme/theme1.xml',
  'ppt/slides/slide1.xml',
  'ppt/slides/_rels/slide1.xml.rels',
  'ppt/notesSlides/notesSlide1.xml',
  'ppt/notesSlides/_rels/notesSlide1.xml.rels',
]) {
  assert(exportedEntries.has(reqPart), `C2/C3 回退鎖：匯出封裝必含 ${reqPart}`);
}
const expCtXml = new TextDecoder().decode(exportedEntries.get('[Content_Types].xml'));
for (const ext of ['png', 'jpg', 'gif', 'webp', 'svg']) {
  assert(new RegExp(`Extension="${ext}"`, 'i').test(expCtXml), `C3 回退鎖：[Content_Types].xml 宣告 .${ext}`);
}
for (const partOverride of ['slideMaster1.xml', 'slideLayout1.xml', 'theme1.xml', 'notesSlide1.xml']) {
  assert(expCtXml.includes(partOverride), `C2/C3 回退鎖：[Content_Types].xml 含 ${partOverride} Override`);
}
const expPresXml = new TextDecoder().decode(exportedEntries.get('ppt/presentation.xml'));
assert(expPresXml.includes('<p:sldMasterIdLst>') && expPresXml.includes('<p:notesSz'), 'C2/C3 回退鎖：presentation.xml 含 sldMasterIdLst 與 notesSz');

const reimported = await pptxMod.importPptxBytes(pptxBytes, 'roundtrip.pptx');
assert(reimported.slides.length === core.getState().slides.length, `PPTX 往返頁數一致 (${reimported.slides.length} 頁)`);
assert(reimported.slides[0].notes === testNote, 'C2 回退鎖：講者備忘稿 export→import 往返完全一致');

const htmlOut = pptxMod.exportSlidesHtml(core);
assert(htmlOut.includes('Quire 簡報工作區'), 'exportSlidesHtml 產出完整獨立網頁簡報');
const mdOut = pptxMod.exportSlidesMarkdown(core);
assert(mdOut.includes('---') && mdOut.includes(testNote), 'exportSlidesMarkdown 產出標準分頁大綱與備忘稿');

// 6. C1 回退鎖：表格＋圖表不得靜默 0 物件；全 0 物件須誠實拒開
const tableChartSlideXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
  '<p:xfrm><a:off x="457200" y="914400"/><a:ext cx="5486400" cy="1828800"/></p:xfrm>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="2743200"/><a:gridCol w="2743200"/></a:tblGrid>' +
  '<a:tr h="609600"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>格 R0C0</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>' +
  '<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>格 R0C1</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc></a:tr>' +
  '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>' +
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="Chart 2"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>' +
  '<p:xfrm><a:off x="6400800" y="914400"/><a:ext cx="3657600" cy="2743200"/></p:xfrm>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></p:graphicFrame>' +
  '</p:spTree></p:cSld></p:sld>';
const tcDoc = await pptxMod.importPptxBytes(makeSyntheticPptx({ slideXml: tableChartSlideXml }), 'syn_table_chart.pptx');
assert(tcDoc.lossyImport === true, 'C1 回退鎖：含表格＋圖表必須標記 lossyImport=true');
assert(
  tcDoc.unsupported.some((u) => u.kinds.includes('table') && u.kinds.includes('chart')),
  'C1 回退鎖：unsupported 必須同時列報 table 與 chart'
);
assert(
  tcDoc.slides[0].elements.some((e) => e.kind === 'table' && e.text.includes('格 R0C0')) &&
  tcDoc.slides[0].elements.some((e) => e.kind === 'unsupported'),
  'C1 回退鎖：表格投影為唯讀 table、圖表具佔位框，絕非靜默 0 物件'
);
const tcCore = new coreMod.QSlidesCore();
tcCore.loadPresentation(tcDoc);
const tcRe = await pptxMod.importPptxBytes(pptxMod.exportPptxBytes(tcCore), 'syn_table_rt.pptx');
assert(tcRe.slides[0].elements.some((e) => e.kind === 'table' && e.text.includes('格 R0C0')), 'C1 回退鎖：表格往返匯出後文字保留');

// 全空／僅連接線（0 物件）誠實拒開
const connOnlySlideXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
  '<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="2" name="Line 1"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr/></p:cxnSp>' +
  '</p:spTree></p:cSld></p:sld>';
let zeroObjErr = null;
try {
  await pptxMod.importPptxBytes(makeSyntheticPptx({ slideXml: connOnlySlideXml }), 'conn_only.pptx');
} catch (err) {
  zeroObjErr = err;
}
assert(zeroObjErr && zeroObjErr.code === 'EMPTY_OR_UNSUPPORTED_PPTX', 'C1(4) 回退鎖：全 0 物件簡報誠實拒開而非顯示空白假成功');

// 7. H1(跨標籤不偷色) + H3(超連結往返) + H5(三層巢狀群組座標轉換)
const h1h3SlideXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg>' +
  '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="TB"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
  '<p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="7315200" cy="1828800"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/>' +
  '<a:p><a:r><a:rPr b="1" sz="2800"><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:rPr><a:t>粗紅標題</a:t></a:r></a:p>' +
  '<a:p><a:r><a:rPr i="1"><a:hlinkClick r:id="rId2"/></a:rPr><a:t>官方連結</a:t></a:r></a:p>' +
  '</p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
const h1h3Rels =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/quire" TargetMode="External"/>' +
  '</Relationships>';
const h1h3Doc = await pptxMod.importPptxBytes(makeSyntheticPptx({ slideXml: h1h3SlideXml, slideRelsXml: h1h3Rels }), 'h1h3.pptx');
assert(h1h3Doc.slides[0].background !== '#C00000', '跨標籤偷色鎖：<p:bg> schemeClr 不得偷吃頁內紅字色');
assert(h1h3Doc.slides[0].elements[0].fill === 'transparent' && h1h3Doc.slides[0].elements[0].color === '#C00000', '跨標籤偷色鎖：<a:noFill/> 紅字不得變成紅底紅字');
const hlCore = new coreMod.QSlidesCore();
hlCore.loadPresentation(h1h3Doc);
const h1h3Rt = await pptxMod.importPptxBytes(pptxMod.exportPptxBytes(hlCore), 'h1h3_rt.pptx');
assert(
  h1h3Rt.slides[0].elements[0].paragraphs?.[1]?.runs?.[0]?.hyperlink === 'https://example.com/quire',
  'H3 回退鎖：超連結 URL 經匯入→匯出→再匯入完整保留'
);

// H5：三層巢狀群組座標轉換回退鎖（同構 t9_deep_group.pptx）
const deepGrpSlideXml =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>' +
  '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="201" name="G1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="9144000" y="914400"/><a:ext cx="1828800" cy="2743200"/><a:chOff x="0" y="0"/><a:chExt cx="1828800" cy="2743200"/></a:xfrm></p:grpSpPr>' +
  '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="202" name="G2"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="2743200"/><a:chOff x="0" y="0"/><a:chExt cx="1828800" cy="2743200"/></a:xfrm></p:grpSpPr>' +
  '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="203" name="G3"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="1371600"/><a:chOff x="0" y="0"/><a:chExt cx="1828800" cy="1371600"/></a:xfrm></p:grpSpPr>' +
  '<p:sp><p:nvSpPr><p:cNvPr id="301" name="L3"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
  '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1828800" cy="457200"/></a:xfrm><a:noFill/></p:spPr>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>三層最深</a:t></a:r></a:p></p:txBody></p:sp>' +
  '</p:grpSp></p:grpSp></p:grpSp></p:spTree></p:cSld></p:sld>';
const grpDoc = await pptxMod.importPptxBytes(makeSyntheticPptx({ slideXml: deepGrpSlideXml }), 'syn_t9.pptx');
const leaf = grpDoc.slides[0].elements.find((e) => e.text === '三層最深');
assert(leaf && leaf.x === 720 && leaf.y === 72, `H5 回退鎖：三層巢狀群組子元素座標落在群組外框內 (實得 x=${leaf?.x}, y=${leaf?.y})`);

// 8. H2：畸形檔與 ZIP64 誠實拒絕
let badCaught = false;
try {
  await pptxMod.importPptxBytes(new TextEncoder().encode('not a zip'), 'bad.pptx');
} catch {
  badCaught = true;
}
assert(badCaught, '畸形檔案誠實拋錯拒絕');

const zip64Fake = new Uint8Array(42);
const z64v = new DataView(zip64Fake.buffer);
zip64Fake[0] = 0x50; zip64Fake[1] = 0x4B;
z64v.setUint32(0, 0x07064B50, true); // ZIP64 EOCD locator
z64v.setUint32(20, 0x06054B50, true); // EOCD
z64v.setUint16(30, 0xFFFF, true);
let z64Err = null;
try {
  await pptxMod.importPptxBytes(zip64Fake, 'zip64.pptx');
} catch (err) {
  z64Err = err;
}
assert(z64Err && z64Err.code === 'ZIP64_UNSUPPORTED', 'H2 回退鎖：ZIP64 誠實拒絕並建議另存標準 .pptx');

// 9. 外部真實 .pptx 語料（環境變數門控；未設必明印跳過，禁止偽裝全通）
const govDir = process.env.QUIRE_GOV_PPTX_DIR;
if (!govDir) {
  skip('跳過外部語料實測（未設 QUIRE_GOV_PPTX_DIR）');
} else if (!fs.existsSync(govDir)) {
  skip(`跳過外部語料實測（QUIRE_GOV_PPTX_DIR 路徑不存在：${govDir}）`);
} else {
  const files = fs.readdirSync(govDir).filter((f) => f.endsWith('.pptx')).sort();
  if (files.length === 0) {
    skip(`跳過外部語料實測（目錄無 .pptx 檔案：${govDir}）`);
  } else {
    for (const f of files) {
      const buf = new Uint8Array(fs.readFileSync(path.join(govDir, f)));
      const doc = await pptxMod.importPptxBytes(buf, f);
      const totalEls = doc.slides.reduce((acc, s) => acc + s.elements.length, 0);
      assert(doc.slides.length > 0 && totalEls > 0, `外部語料 ${f} 解析成功（${doc.slides.length} 頁，${totalEls} 物件，lossy=${doc.lossyImport}）`);
      if (/t3_table_chart/i.test(f)) {
        assert(
          doc.lossyImport === true && doc.unsupported.some((u) => u.kinds.includes('table') && u.kinds.includes('chart')),
          `外部語料 ${f} 走 C1 降級診斷路徑（table+chart）`
        );
      }
      if (/t9_deep_group/i.test(f)) {
        const l3 = doc.slides[0].elements.find((e) => e.text === '三層最深');
        assert(l3 && l3.x >= 720 && l3.x <= 864 && l3.y >= 72 && l3.y <= 288, `外部語料 ${f} 三層群組座標落於群組外框內 (${l3?.x},${l3?.y})`);
      }
    }
  }
}

// ============ 修復二輪回退鎖（覆核子代理對抗實測坐實的缺陷，逐條釘死） ============
const SLIDE_WRAP = (inner) =>
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld></p:sld>`;

// 帶媒體變體：media 檔以 entry 直接入 ZIP（export 用 STORE，import 端可直接讀）。
function makeSyntheticPptxWithMedia({ slideXml, slideRelsXml, mediaName, mediaBytes }) {
  const base = makeSyntheticPptx({ slideXml, slideRelsXml });
  const extra = pptxMod.writeZipStore([
    [mediaName, mediaBytes],
  ]);
  // 重新整體打包：解出 base 的 STORE 條目太侵入，改走完整重建。
  const ct =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="emf" ContentType="image/x-emf"/>' +
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
    '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
    '</Types>';
  void base; void extra;
  return pptxMod.writeZipStore([
    ['[Content_Types].xml', ct],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'],
    ['ppt/presentation.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'],
    ['ppt/_rels/presentation.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'],
    ['ppt/slides/slide1.xml', slideXml],
    ['ppt/slides/_rels/slide1.xml.rels', slideRelsXml],
    [mediaName, mediaBytes],
  ]);
}

{
  // R2-A：xfrm 屬性順序任意（<a:off y=.. x=..>）必須照樣解析，不得退回硬編預設座標。
  const revDoc = await pptxMod.importPptxBytes(makeSyntheticPptx({
    slideXml: SLIDE_WRAP(
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="r"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + '<p:spPr><a:xfrm><a:off y="914400" x="1828800"/><a:ext cy="1828800" cx="3657600"/></a:xfrm>'
      + '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr>'
      + '<p:txBody><a:bodyPr/><a:p><a:r><a:t>反序座標</a:t></a:r></a:p></p:txBody></p:sp>'),
  }), 'rev.pptx');
  const revEl = revDoc.slides[0].elements[0];
  assert(revEl && Math.abs(revEl.x - 144) < 1 && Math.abs(revEl.y - 72) < 1
    && Math.abs(revEl.w - 288) < 1 && Math.abs(revEl.h - 144) < 1,
    `R2-A 反序 xfrm 屬性精確解析 (${revEl?.x},${revEl?.y},${revEl?.w},${revEl?.h}) 預期 (144,72,288,144)`);
}
{
  // R2-B：缺 chOff/chExt → ECMA-376 預設 chOff=off、chExt=ext → 映射恆等（規格行為）；
  // 舊實作同點回傳 parent 得同值，故此案例只釘「不得拋錯／錯位」，判別力交給 R2-B2。
  const gDoc = await pptxMod.importPptxBytes(makeSyntheticPptx({
    slideXml: SLIDE_WRAP(
      '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
      + '<p:grpSpPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="1828800"/></a:xfrm></p:grpSpPr>'
      + '<p:sp><p:nvSpPr><p:cNvPr id="6" name="c"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="317500"/></a:xfrm>'
      + '<a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr>'
      + '<p:txBody><a:bodyPr/><a:p><a:r><a:t>群內</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp>'),
  }), 'g.pptx');
  const gel = gDoc.slides[0].elements.find((e) => e.text === '群內');
  assert(gel && Math.abs(gel.x - 0) < 1 && Math.abs(gel.y - 0) < 1,
    `R2-B 缺 chOff/chExt 依規格恆等映射 (${gel?.x},${gel?.y}) 預期 (0,0)`);
}
{
  // R2-B2（判別力案例）：chOff≠off（PowerPoint 縮放群組常見）→ 子元素必須經
  // scale＋平移映射。舊實作缺任一標籤才回退，本案例標籤齊全但需正確算 (gx-cx·csx)。
  const g2 = await pptxMod.importPptxBytes(makeSyntheticPptx({
    slideXml: SLIDE_WRAP(
      '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="g2"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
      + '<p:grpSpPr><a:xfrm><a:off x="1828800" y="914400"/><a:ext cx="7315200" cy="3657600"/>'
      + '<a:chOff x="914400" y="457200"/><a:chExt cx="3657600" cy="1828800"/></a:xfrm></p:grpSpPr>'
      + '<p:sp><p:nvSpPr><p:cNvPr id="6" name="c"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + '<p:spPr><a:xfrm><a:off x="914400" y="457200"/><a:ext cx="635000" cy="317500"/></a:xfrm>'
      + '<a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr>'
      + '<p:txBody><a:bodyPr/><a:p><a:r><a:t>縮放群內</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp>'),
  }), 'g2.pptx');
  const g2el = g2.slides[0].elements.find((e) => e.text === '縮放群內');
  assert(g2el && Math.abs(g2el.x - 144) < 1 && Math.abs(g2el.y - 72) < 1
    && Math.abs(g2el.w - 100) < 1 && Math.abs(g2el.h - 50) < 1,
    `R2-B2 chOff≠off 群組 scale×2＋平移映射 (${g2el?.x},${g2el?.y},${g2el?.w},${g2el?.h}) 預期 (144,72,100,50)`);
}
{
  // R2-C：白名單外圖片格式（emf）必須進 unsupported＋lossy，不得靜默消失。
  const emfDoc = await pptxMod.importPptxBytes(makeSyntheticPptxWithMedia({
    slideXml: SLIDE_WRAP(
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>'
      + '<a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></p:spPr>'
      + '<p:txBody><a:bodyPr/><a:p><a:r><a:t>文字底</a:t></a:r></a:p></p:txBody></p:sp>'
      + '<p:pic><p:nvPicPr><p:cNvPr id="3" name="p"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
      + '<p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill>'
      + '<p:spPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr></p:pic>'),
    slideRelsXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.emf"/></Relationships>',
    mediaName: 'ppt/media/image1.emf',
    mediaBytes: new Uint8Array([1, 2, 3]),
  }), 'emf.pptx');
  assert(emfDoc.lossyImport === true && emfDoc.unsupported.some((u) => u.kinds.includes('image-format')),
    'R2-C EMF 圖片記帳 image-format＋lossy（不得靜默丟棄）');
}
{
  // R2-D：整段編輯丟 run 混排必須誠實記帳（core._markFormatLoss → lossy＋run-formatting）。
  const core2 = new coreMod.QSlidesCore();
  core2.loadPresentation({ fileName: 'x.pptx', slides: [{ background: '#FFFFFF', elements: [
    { id: 'e1', kind: 'text', x: 10, y: 10, w: 200, h: 40, text: '原文', bold: false,
      paragraphs: [{ runs: [{ text: '原文', bold: true, hyperlink: 'https://x.test' }] }] },
  ] }], widthPt: 960, heightPt: 540 });
  core2.updateElement('e1', { text: '改後' });
  const st2 = core2.getState();
  assert(st2.lossyImport === true && st2.unsupported.some((u) => u.kinds.includes('run-formatting')),
    'R2-D 改整段文字→run 混排降級誠實記帳（lossyImport＋run-formatting）');
  // R2-E：唯讀投影不得被 deleteElement 單鍵刪除。
  const core3 = new coreMod.QSlidesCore();
  core3.loadPresentation({ fileName: 'y.pptx', slides: [{ background: '#FFFFFF', elements: [
    { id: 't1', kind: 'table', readonly: true, x: 0, y: 0, w: 100, h: 50, rows: [['a']], text: 'a' },
  ] }], widthPt: 960, heightPt: 540 });
  assert(core3.deleteElement('t1') === false && core3.getState().slides[0].elements.length === 1,
    'R2-E deleteElement 唯讀守門（與 updateElement 一致）');
}
{
  // R2-F：內部跳頁連結匯出不得帶 TargetMode="External"。
  const linkDoc = await pptxMod.importPptxBytes(makeSyntheticPptx({
    slideXml: SLIDE_WRAP(
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
      + '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>'
      + '<a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></p:spPr>'
      + '<p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:hlinkClick r:id="rIdGo"/></a:rPr><a:t>跳頁</a:t></a:r></a:p></p:txBody></p:sp>'),
    slideRelsXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdGo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/></Relationships>',
  }), 'link.pptx');
  const run0 = linkDoc.slides[0].elements[0].paragraphs?.[0]?.runs?.[0];
  assert(run0 && run0.hyperlink && run0.hyperlinkInternal === true, 'R2-F 內部跳頁連結標記 hyperlinkInternal');
  const core4 = new coreMod.QSlidesCore();
  core4.loadPresentation(linkDoc);
  const outTxt = new TextDecoder().decode(pptxMod.exportPptxBytes(core4));
  assert(outTxt.includes('Target="ppt/slides/slide2.xml"')
    && !/Target="ppt\/slides\/slide2\.xml"[^>]*TargetMode="External"/.test(outTxt)
    && !/TargetMode="External"[^>]*Target="ppt\/slides\/slide2\.xml"/.test(outTxt),
    'R2-F 內部跳頁連結匯出不帶 TargetMode="External"');
}

// ============ S9 z 序回退鎖（右鍵「上移一層／下移一層」必崩潰缺陷，逐條釘死） ============
{
  // S9-A：nudgeElementZOrder 不得拋錯（改前 this.notify 不存在 → TypeError），
  // 且呼叫後 elements 陣列順序真的改變（渲染與匯出皆依陣列順序＝圖層）。
  const zc = new coreMod.QSlidesCore();
  zc.loadPresentation({ fileName: 'z.pptx', slides: [{ background: '#FFFFFF', elements: [
    { id: 'z1', kind: 'text', x: 10, y: 10, w: 200, h: 40, text: '底' },
    { id: 'z2', kind: 'text', x: 30, y: 30, w: 200, h: 40, text: '中' },
    { id: 'z3', kind: 'text', x: 50, y: 50, w: 200, h: 40, text: '頂' },
  ] }], widthPt: 960, heightPt: 540 });
  const idsBefore = zc.getState().slides[0].elements.map((e) => e.id);
  let zErr = null;
  let zOk = null;
  try {
    zOk = zc.nudgeElementZOrder('z1', 1);
  } catch (err) {
    zErr = err;
  }
  assert(zErr === null, `S9-A nudgeElementZOrder 不得拋例外（改前 this.notify 不存在→TypeError 崩潰）${zErr ? `：${zErr.message}` : ''}`);
  assert(zOk === true, 'S9-A nudgeElementZOrder 成功路徑回 true（非假成功）');
  const idsAfter = zc.getState().slides[0].elements.map((e) => e.id);
  assert(String(idsBefore) === 'z1,z2,z3' && String(idsAfter) === 'z2,z1,z3',
    `S9-A z 序回退鎖：上移一層後陣列順序確實改寫 (${idsBefore}→${idsAfter}) 預期 z2,z1,z3`);
}
{
  // S9-B：事件必須真的發出，且事件名沿用同族 'slides:mutated'（UI 的 core.subscribe
  // 只認既有家族名；發出第三種命名或不發，右鍵選單對使用者一律零反應）。
  const zc = new coreMod.QSlidesCore();
  zc.loadPresentation({ fileName: 'z.pptx', slides: [{ background: '#FFFFFF', elements: [
    { id: 'z1', kind: 'text', x: 10, y: 10, w: 200, h: 40, text: '底' },
    { id: 'z2', kind: 'text', x: 30, y: 30, w: 200, h: 40, text: '頂' },
  ] }], widthPt: 960, heightPt: 540 });
  const seen = [];
  zc.subscribe((type, payload) => seen.push({ type, payload }));
  const ok = zc.nudgeElementZOrder('z1', 1);
  assert(ok === true && seen.length === 1 && seen[0].type === 'slides:mutated',
    `S9-B z 序變動必須發出 'slides:mutated'（同族命名）實得 ${JSON.stringify(seen.map((s) => s.type))}`);
}
{
  // S9-C：已在頂層須誠實回絕 false —— 不改順序、不推 undo、不發事件，
  // 且不得被改成「假成功回 true」（UI 靠 false 彈「已在最上層」提示）。
  const zc = new coreMod.QSlidesCore();
  zc.loadPresentation({ fileName: 'z.pptx', slides: [{ background: '#FFFFFF', elements: [
    { id: 'z1', kind: 'text', x: 10, y: 10, w: 200, h: 40, text: '底' },
    { id: 'z2', kind: 'text', x: 30, y: 30, w: 200, h: 40, text: '頂' },
  ] }], widthPt: 960, heightPt: 540 });
  const seen = [];
  zc.subscribe((type) => seen.push(type));
  const idsBefore = zc.getState().slides[0].elements.map((e) => e.id);
  const topFalse = zc.nudgeElementZOrder('z2', 1);   // 已在頂層
  const botFalse = zc.nudgeElementZOrder('z1', -1);  // 已在底層
  const missingFalse = zc.nudgeElementZOrder('nope', 1);
  const idsAfter = zc.getState().slides[0].elements.map((e) => e.id);
  assert(topFalse === false && botFalse === false && missingFalse === false,
    `S9-C 已在頂／底層與查無物件一律誠實回 false（頂=${topFalse} 底=${botFalse} 查無=${missingFalse}）`);
  assert(String(idsBefore) === String(idsAfter) && seen.length === 0,
    `S9-C 誠實回絕不得順手改順序或亂發事件（順序=${idsAfter} 事件=${JSON.stringify(seen)}）`);
}
{
  // S9-D：唯讀投影不得被 z 序指令推動（與 updateElement/deleteElement 同一守門）。
  const zc = new coreMod.QSlidesCore();
  zc.loadPresentation({ fileName: 'z.pptx', slides: [{ background: '#FFFFFF', elements: [
    { id: 't1', kind: 'table', readonly: true, x: 0, y: 0, w: 100, h: 50, rows: [['a']], text: 'a' },
    { id: 'z2', kind: 'text', x: 30, y: 30, w: 200, h: 40, text: '頂' },
  ] }], widthPt: 960, heightPt: 540 });
  const idsBefore = zc.getState().slides[0].elements.map((e) => e.id);
  assert(zc.nudgeElementZOrder('t1', 1) === false
    && String(zc.getState().slides[0].elements.map((e) => e.id)) === String(idsBefore),
    'S9-D nudgeElementZOrder 唯讀守門（readonly 不得被推層）');
}
// S9-E：靜態回退鎖——notify 於 qslides-core.js 的**可執行碼**零命中（防止同型崩潰再次被引入）。
// 先剝掉行註解與區塊註解再掃，否則本檔解釋此缺陷的註解會自己踩雷（已踩過一次）。
const coreSrcForNotify = fs.readFileSync(path.join(ROOT, 'js/qslides-core.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');
assert(!/\bthis\.notify\s*\(/.test(coreSrcForNotify),
  'S9-E 靜態鎖：js/qslides-core.js 可執行碼不得出現 this.notify(（該類別只有 _emit）');

console.log('======================================================================');
// S9-E 尾語：跳過項逐條具名寫進尾語＋明細列「未執行」，嚴格模式下未執行即算紅。
if (redFailures > 0) {
  console.log(` 自檢結果: FAIL（${redFailures} 紅）— Quire Slides (P1) 未通過。`);
  process.exit(1);
}
// 嚴格模式且有跳過時，螢幕上也不得寫 PASS（rc 已經是紅，字面綠燈就是瞞螢幕）。
const strictLine = strictFailLine(gate, ' 自檢結果: ');
if (strictLine) {
  console.log(strictLine);
} else {
  console.log(` 自檢結果: PASS${skipTail(gate, 0)} — Quire Slides (P1) 已通過全部「有執行」的檢查。`);
}
for (const l of gate.detailLines()) console.log(l);
for (const l of strictNotice(gate)) console.log(l);
console.log('======================================================================');
process.exit(gate.exitCode(0));
