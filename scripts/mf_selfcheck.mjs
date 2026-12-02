#!/usr/bin/env node
/**
 * mf_selfcheck.mjs — 多格式開啟／另存新檔（feat/multiformat-saveas）專屬驗收考卷
 *
 * 對應審查修復清單（6 CRITICAL / 8 HIGH / 5 MEDIUM）：
 *   燈 1｜真實 .doc 語料（/home/jerry/projects/quire/corpus-doc/lo_out/*.doc 前 4 份）
 *         parseLegacyDocToParagraphs 非空 ＋ convertToDocxBytes PK 頭 ＋ 段數 > 0
 *   燈 2｜畸形 OLE2／PlcPcd 防護（隨機 bytes、截斷頭、sectorShift=0、環狀 DIFAT、
 *         超大目錄項 size、ObjectPool 覆蓋防護、cp 非遞增、無 Piece Table 誠實拒絕）
 *         一律丟可讀 Error，禁止 RangeError 或靜默亂碼
 *   燈 3｜RTF（\u20013、\ansicpg950 Big5、\ucN 折行與 \par 中斷、\sect/\cell/\row）、
 *         TXT（UTF-16LE BOM）、MD（標題 style）、HTML（div/h1/p 混排不壓扁、
 *         <script>/onerror 不入產物、&amp;lt; 不雙解碼、&#9999999; 不 RangeError）
 *   燈 4｜Word 匯出（RTF CJK 負數 \uN?、MD 標題保留）＋ Sheet ODS（of:= 公式往返與空列不位移）
 *   燈 5｜外殼與整合守門（qsheet-ui pending 白名單與 catch 報錯、qword-ui 唯讀拒存／
 *         不污染檔名／resetImagePickMode 完整 accept／Ctrl+Shift+S／loadBlankDocument passive、
 *         word.html @media print、live-drift-check 含 doc-formats.js、doc-formats 零 import）
 *
 * 用法：node scripts/mf_selfcheck.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const CORPUS_DOC_DIR = (() => {
  // 語料來源優先序：
  //   1) 顯式 QUIRE_CORPUS_DOC_DIR —— 照原樣採用，缺了就是紅（既有行為，不得改成靜默退回）
  //   2) 引擎倉 checkout 的 corpus-doc/ext（引擎倉 tag 已追蹤 12 份 .doc，CI 用既有
  //      clone 即可，不需額外網路憑證）
  //   3) 本機慣用的 lo_out
  // 2/3 都找不到時燈 1 自己會紅（誠實：語料缺席不得當通過）。
  if (process.env.QUIRE_CORPUS_DOC_DIR) return process.env.QUIRE_CORPUS_DOC_DIR;
  const cand = [
    process.env.QUIRE_ENGINE_REPO ? path.join(process.env.QUIRE_ENGINE_REPO, 'corpus-doc', 'ext') : '',
    '/home/jerry/projects/quire/corpus-doc/lo_out'].filter(Boolean);
  return cand.find((d) => fs.existsSync(d)) || cand[cand.length - 1];
})();

const docFormats = await import(path.join(ROOT_DIR, 'js/doc-formats.js'));
const sheetCoreMod = await import(path.join(ROOT_DIR, 'js/qsheet-core.js'));
const sheetXlsxMod = await import(path.join(ROOT_DIR, 'js/qsheet-xlsx.js'));

const { QSheetCore } = sheetCoreMod;

let pass = true;
const errors = [];
let lampBase = 0;
const rawLog = console.log.bind(console);
let lampLog = null;

function assert(cond, msg) {
  if (!cond) {
    errors.push(msg);
    pass = false;
  }
}

function okLog(msg) {
  if (lampLog) lampLog(msg);
  else rawLog(msg);
}

async function lamp(label, fn) {
  const before = errors.length;
  lampBase = before;
  rawLog(`\n[${label}]`);
  lampLog = (msg) => { if (errors.length === lampBase) rawLog(msg); };
  try {
    await fn();
  } catch (err) {
    assert(false, `${label} 擲出未預期例外：${err?.name || 'Error'}: ${err?.message || String(err)}`);
  } finally {
    lampLog = null;
  }
  const added = errors.length - before;
  rawLog(added === 0 ? `  → ${label} 綠` : `  → ${label} 紅（${added} 項）`);
}

function assertThrowsReadableError(fn, label) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof Error, `${label} 應拋出 Error，卻未拋錯`);
  assert(!(caught instanceof RangeError), `${label} 不得拋出裸露 RangeError（實得 ${caught?.message}）`);
  assert(Boolean(caught && caught.message), `${label} 應帶可讀錯誤訊息`);
}

/** 建立最小合法 OLE2 標頭（512B 扇區）供合成畸形／邊界測試使用 */
function makeMinimalOle2Bytes(totalSectors = 4) {
  const buf = new Uint8Array((totalSectors + 1) * 512);
  const sig = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
  buf.set(sig, 0);
  const dv = new DataView(buf.buffer);
  dv.setUint16(24, 0x003E, true); // minor
  dv.setUint16(26, 0x0003, true); // major v3
  dv.setUint16(28, 0xFFFE, true); // little-endian
  dv.setUint16(30, 9, true);      // sectorShift = 9 (512B)
  dv.setUint16(32, 6, true);      // miniSectorShift = 6 (64B)
  dv.setUint32(44, 1, true);      // numFatSectors = 1
  dv.setUint32(48, 1, true);      // firstDirSector = 1
  dv.setUint32(56, 4096, true);   // miniCutoff = 4096
  dv.setUint32(60, 0xFFFFFFFE, true); // firstMiniFatSector = ENDOFCHAIN
  dv.setUint32(68, 0xFFFFFFFE, true); // firstDifatSector = ENDOFCHAIN
  dv.setUint32(72, 0, true);          // numDifatSectors = 0
  // Header DIFAT: 109 entries, entry 0 = sector 0 (FAT), rest FREESECT
  dv.setUint32(76, 0, true);
  for (let i = 1; i < 109; i++) dv.setUint32(76 + i * 4, 0xFFFFFFFF, true);
  // Sector 0 (FAT): sec0=FATSECT, sec1=ENDOFCHAIN (dir), rest FREESECT
  const fatOff = 512;
  dv.setUint32(fatOff + 0, 0xFFFFFFFD, true);
  dv.setUint32(fatOff + 4, 0xFFFFFFFE, true);
  for (let i = 2; i < 128; i++) dv.setUint32(fatOff + i * 4, 0xFFFFFFFF, true);
  return buf;
}

function writeDirEntry(buf, dirOffset, name, objType, startSec, size) {
  const nameChars = Array.from(name);
  const dv = new DataView(buf.buffer, buf.byteOffset + dirOffset, 128);
  for (let i = 0; i < nameChars.length && i < 31; i++) {
    dv.setUint16(i * 2, nameChars[i].charCodeAt(0), true);
  }
  dv.setUint16(nameChars.length * 2, 0, true);
  dv.setUint16(64, (nameChars.length + 1) * 2, true);
  buf[dirOffset + 66] = objType;
  dv.setUint32(116, startSec, true);
  dv.setUint32(120, size, true);
}

console.log('='.repeat(72));
console.log('MF 自檢：多格式開啟／另存新檔（doc-formats + Sheet ODS + 外殼誠實性）');
console.log('='.repeat(72));

// ─────────────────────────────────────────────────────────────────────────────
await lamp('燈 1｜真實 .doc 語料實測（前 4 份）', async () => {
  if (!fs.existsSync(CORPUS_DOC_DIR)) {
    assert(false, `找不到語料目錄 ${CORPUS_DOC_DIR}（請確認本機語料存在或設 QUIRE_CORPUS_DOC_DIR）`);
    return;
  }
  const files = fs.readdirSync(CORPUS_DOC_DIR)
    .filter((f) => f.toLowerCase().endsWith('.doc'))
    .sort()
    .slice(0, 4);
  assert(files.length >= 4, `語料目錄需至少 4 份 .doc（實得 ${files.length} 份）`);

  let docsWithText = 0;
  for (const f of files) {
    const raw = new Uint8Array(fs.readFileSync(path.join(CORPUS_DOC_DIR, f)));
    const paras = docFormats.parseLegacyDocToParagraphs(raw);
    assert(Array.isArray(paras) && paras.length > 0, `${f}: parseLegacyDocToParagraphs 應回非空陣列`);
    const totalChars = paras.reduce((acc, p) => acc + String(p?.text || '').trim().length, 0);
    if (totalChars > 0) docsWithText++;

    const conv = docFormats.convertToDocxBytes(raw, f);
    assert(conv.docxBytes instanceof Uint8Array && conv.docxBytes.length > 100, `${f}: convertToDocxBytes 應產出有效位元組`);
    assert(conv.docxBytes[0] === 0x50 && conv.docxBytes[1] === 0x4B, `${f}: 產物缺少 ZIP PK 檔頭`);
    assert(conv.paragraphCount > 0, `${f}: paragraphCount 應 > 0（實得 ${conv.paragraphCount}）`);
    okLog(`  ✓ ${f} → ${conv.paragraphCount} 段 / ${totalChars} 字 / DOCX ${conv.docxBytes.length} B (PK)`);
  }
  // 4 份中至少 3 份含正文文字（fdo69616 為純圖形測試檔，正文 1 空段屬實情）
  assert(docsWithText >= 3, `前 4 份語料至少應有 3 份含非空正文（實得 ${docsWithText} 份）`);
});

// ─────────────────────────────────────────────────────────────────────────────
await lamp('燈 2｜畸形 OLE2／PlcPcd 防護（C5 / C6 / H7）', async () => {
  // 2a. 隨機 bytes
  const randBytes = new Uint8Array(1024);
  for (let i = 0; i < randBytes.length; i++) randBytes[i] = (i * 73 + 19) & 0xFF;
  assertThrowsReadableError(() => docFormats.parseLegacyDocToParagraphs(randBytes), '隨機 bytes');

  // 2b. 截斷頭（僅 16 bytes 帶 OLE2 魔數）
  const trunc = new Uint8Array(16);
  trunc.set([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1], 0);
  assertThrowsReadableError(() => docFormats.parseLegacyDocToParagraphs(trunc), '截斷 OLE2 頭');

  // 2c. sectorShift = 0（舊版會觸發 DataView RangeError）
  const badShift = makeMinimalOle2Bytes(4);
  new DataView(badShift.buffer).setUint16(30, 0, true);
  assertThrowsReadableError(() => docFormats.parseLegacyDocToParagraphs(badShift), 'sectorShift=0');

  // 2d. 環狀 DIFAT 鏈 + 超大 numDifatSectors（舊版會無限迴圈／OOM）
  const cyclicDifat = makeMinimalOle2Bytes(4);
  const cdv = new DataView(cyclicDifat.buffer);
  cdv.setUint32(68, 2, true);          // firstDifatSector = 2
  cdv.setUint32(72, 0x10000000, true); // 假造超大 numDifatSectors
  // sector 2 最後 4 bytes 指回自己 (2)
  cdv.setUint32((2 + 1) * 512 + 508, 2, true);
  assertThrowsReadableError(() => docFormats.parseLegacyDocToParagraphs(cyclicDifat), '環狀 DIFAT');

  // 2e. 目錄項宣告 size 超出檔案長度（舊版 miniCutoff 放大時會 OOM）
  const hugeEntry = makeMinimalOle2Bytes(4);
  const hdv = new DataView(hugeEntry.buffer);
  hdv.setUint32(56, 0x7FFFFFFF, true); // 假造超大 miniCutoff
  writeDirEntry(hugeEntry, 1024, 'Root Entry', 5, 0xFFFFFFFE, 0);
  writeDirEntry(hugeEntry, 1024 + 128, 'WordDocument', 2, 0, 0x7FFFFFFE);
  assertThrowsReadableError(() => docFormats.parseLegacyDocToParagraphs(hugeEntry), '目錄項 size 超出檔案長度');

  // 2f. 加密旗標誠實拒絕＋C6 同名流保留第一個（後方同名不覆蓋）
  const encDoc = makeMinimalOle2Bytes(6);
  const edv = new DataView(encDoc.buffer);
  // FAT: sec2=3, sec3=ENDOFCHAIN (WordDocument 1024B)；sec4=ENDOFCHAIN (偽 ObjectPool WordDocument)
  edv.setUint32(512 + 8, 3, true);
  edv.setUint32(512 + 12, 0xFFFFFFFE, true);
  edv.setUint32(512 + 16, 0xFFFFFFFE, true);
  writeDirEntry(encDoc, 1024, 'Root Entry', 5, 0xFFFFFFFE, 0);
  writeDirEntry(encDoc, 1024 + 128, 'WordDocument', 2, 2, 1024);
  writeDirEntry(encDoc, 1024 + 256, 'WordDocument', 2, 4, 512); // 後方同名流（未加密偽流）
  // 第一個 WordDocument 設 wIdent=0xA5EC, nFib=0x00C1, flags=0x0100 (fEncrypted)
  const w1Off = (2 + 1) * 512;
  edv.setUint16(w1Off + 0, 0xA5EC, true);
  edv.setUint16(w1Off + 2, 0x00C1, true);
  edv.setUint16(w1Off + 10, 0x0100, true);
  let encMsg = '';
  try { docFormats.parseLegacyDocToParagraphs(encDoc); } catch (e) { encMsg = e.message; }
  assert(/加密/.test(encMsg), `應保留第一個 WordDocument 並誠實拒絕加密（實得 ${JSON.stringify(encMsg)}）`);

  // 2g. H7：無 Piece Table（缺 Table 流）應誠實拋錯，不得靜默退回 fcMin..fcMac 產亂碼
  const noTbl = makeMinimalOle2Bytes(5);
  const ndv = new DataView(noTbl.buffer);
  ndv.setUint32(512 + 8, 3, true);
  ndv.setUint32(512 + 12, 0xFFFFFFFE, true);
  writeDirEntry(noTbl, 1024, 'Root Entry', 5, 0xFFFFFFFE, 0);
  writeDirEntry(noTbl, 1024 + 128, 'WordDocument', 2, 2, 1024);
  const wnOff = (2 + 1) * 512;
  ndv.setUint16(wnOff + 0, 0xA5EC, true);
  ndv.setUint16(wnOff + 2, 0x00C1, true);
  ndv.setUint32(wnOff + 0x18, 0x200, true);
  ndv.setUint32(wnOff + 0x1C, 0x220, true);
  assertThrowsReadableError(() => docFormats.parseLegacyDocToParagraphs(noTbl), '缺 Table/Piece Table');

  okLog('  ✓ 7 種畸形／邊界 OLE2 全數誠實拋可讀 Error（零 RangeError／零 OOM／同名流首優先）');
});

// ─────────────────────────────────────────────────────────────────────────────
await lamp('燈 3｜RTF / TXT / Markdown / HTML 匯入正確性與安全（H5 / H6 / M2）', async () => {
  // 3a. RTF \u20013 -> 中 + \par 分段 + \uc1 換行與 \par 中斷 + \sect/\cell/\row
  const rtf = '{\\rtf1\\ansi\\uc1\\u20013\r\n?\\par第二段\\sect格一\\cell格二\\row第三段}';
  const rtfParas = docFormats.parseRtfToParagraphs(rtf);
  const rtfTexts = rtfParas.map((p) => (p.runs ? p.runs.map((r) => r.text).join('') : p.text));
  assert(rtfTexts[0] === '中', `RTF \\u20013 應還原為「中」（實得 ${JSON.stringify(rtfTexts[0])}）`);
  assert(rtfTexts.length === 4, `RTF 經 \\par/\\sect/\\row 應分 4 段（實得 ${rtfTexts.length}：${JSON.stringify(rtfTexts)}）`);
  assert(rtfTexts[2] === '格一\t格二', `RTF \\cell 應以 Tab 落地（實得 ${JSON.stringify(rtfTexts[2])}）`);

  // 3b. RTF \uN 後直接接 \par（控制字中斷 \ucN 跳字，不吃掉 \par）
  const rtfInterrupt = '{\\rtf1\\ansi\\uc1\\u20013\\par下段}';
  const riTexts = docFormats.parseRtfToParagraphs(rtfInterrupt).map((p) => (p.runs ? p.runs.map((r) => r.text).join('') : p.text));
  assert(riTexts.length === 2 && riTexts[0] === '中' && riTexts[1] === '下段',
    `RTF \\u20013\\par 不得吞掉 \\par（實得 ${JSON.stringify(riTexts)}）`);

  // 3c. RTF \ansicpg950 Big5 \'a4\'a4 -> 中
  const rtfBig5 = "{\\rtf1\\ansi\\ansicpg950 \\'a4\\'a4\\'a4\\'e5}";
  const b5Text = docFormats.parseRtfToParagraphs(rtfBig5).map((p) => (p.runs ? p.runs.map((r) => r.text).join('') : p.text)).join('');
  assert(b5Text === '中文', `RTF Big5 \\ansicpg950 應解出「中文」（實得 ${JSON.stringify(b5Text)}）`);

  // 3d. TXT UTF-16LE BOM
  const txtStr = '第一行\r\n第二行';
  const u16 = new Uint8Array(2 + txtStr.length * 2);
  u16[0] = 0xFF; u16[1] = 0xFE;
  for (let i = 0; i < txtStr.length; i++) {
    const c = txtStr.charCodeAt(i);
    u16[2 + i * 2] = c & 0xFF;
    u16[2 + i * 2 + 1] = c >>> 8;
  }
  const txtParas = docFormats.parseTxtToParagraphs(u16);
  assert(txtParas.length === 2 && txtParas[0].text === '第一行' && txtParas[1].text === '第二行',
    `TXT UTF-16LE BOM 應還原兩行（實得 ${JSON.stringify(txtParas)}）`);

  // 3e. Markdown 標題 style
  const mdParas = docFormats.parseMarkdownToParagraphs('# 主標\n## 次標\n正文 **粗體**');
  assert(mdParas[0].style === 'Heading1' && mdParas[1].style === 'Heading2',
    `Markdown 應保留 Heading1/Heading2（實得 ${JSON.stringify(mdParas.slice(0, 2))}）`);

  // 3f. HTML 混排不壓扁 + <script>/onerror 不入產物 + 實體安全解碼（無雙解碼、無 RangeError）
  const nastyHtml =
    '<html><head><title>ignore</title></head><body>' +
    '<script>alert("XSS_PAYLOAD")</script>' +
    '<div class="wrap"><h1>大標題</h1><p>第一段 &amp;lt;安全&amp;gt; &#9999999;</p>' +
    '<img src="x" onerror="alert(1)"><ul><li>項目甲</li></ul></div>' +
    '</body></html>';
  const htmlParas = docFormats.parseHtmlToParagraphs(nastyHtml);
  const joinedHtml = htmlParas.map((p) => p.text).join('\n');
  assert(htmlParas.length >= 3, `HTML div/h1/p/li 混排不得壓扁（實得 ${htmlParas.length} 段：${JSON.stringify(htmlParas)}）`);
  assert(htmlParas[0].style === 'Heading1' && htmlParas[0].text === '大標題',
    `HTML <h1> 在 <div> 內仍須保留 Heading1（實得 ${JSON.stringify(htmlParas[0])}）`);
  assert(!/XSS_PAYLOAD|onerror|alert\(1\)/i.test(joinedHtml),
    `HTML <script>/onerror 絕不得進入產物（實得 ${JSON.stringify(joinedHtml)}）`);
  assert(joinedHtml.includes('&lt;安全&gt;') && !joinedHtml.includes('<安全>'),
    `HTML &amp;lt; 不得二次解碼成 <（實得 ${JSON.stringify(joinedHtml)}）`);

  // 3g. M2 行動端尾碼正規化（如 報告.txt\u200E）
  const normConv = docFormats.convertToDocxBytes(new TextEncoder().encode('測試'), '報告.txt\u200E');
  assert(normConv.displayName === '報告.docx' && normConv.docxBytes[0] === 0x50,
    `行動端含 \\u200E 尾碼檔名應可正常轉換（實得 ${JSON.stringify(normConv.displayName)}）`);

  // 3h. HIGH-2（覆核）：<td>/<th> 列內 Tab、<br> 分段後不吞字，是結構字元不得被歸一壓成空格
  const structHtml = '<p>上線<br>下線</p><table><tr><td>甲</td><td>乙</td></tr></table>';
  const structParas = docFormats.parseHtmlToParagraphs(structHtml);
  const structJoined = structParas.map((p) => p.text).join('\u0001');
  assert(structJoined.includes('上線') && structJoined.includes('下線'),
    `<br> 兩端文字不得消失（實得 ${JSON.stringify(structParas)}）`);
  assert(structJoined.includes('甲\t乙'),
    `<td>/<th> 必須保留 Tab 分隔（實得 ${JSON.stringify(structParas)}）`);

  okLog('  ✓ RTF(\\u20013/Big5/ucN/表格)、TXT(UTF-16LE)、MD(標題)、HTML(混排+防XSS+實體) 全通');
});

// ─────────────────────────────────────────────────────────────────────────────
await lamp('燈 4｜Word 匯出（RTF / MD）＋ Sheet ODS 公式與空列往返（H4）', async () => {
  // 4a. exportWordToRtf 含 CJK 負數 \uN?（表 U+8868=34920 -> -30616）
  const rtfOut = new TextDecoder('utf-8').decode(docFormats.exportWordToRtf(['中文表格']));
  assert(/\\u-\d+\?/.test(rtfOut), `exportWordToRtf 應對 >32767 CJK 輸出負數 \\u-N?（實得 ${rtfOut}）`);

  // 4b. exportWordToMarkdown 標題保留
  const mdOut1 = new TextDecoder('utf-8').decode(docFormats.exportWordToMarkdown(
    [{ style: 'Heading1', text: '季度報告' }, { text: '正文內容' }],
  ));
  assert(mdOut1.startsWith('# 季度報告'), `exportWordToMarkdown 應保留 Heading1（實得 ${JSON.stringify(mdOut1)}）`);
  const mdOut2 = new TextDecoder('utf-8').decode(docFormats.exportWordToMarkdown(['段落一'], '文件標題'));
  assert(mdOut2.startsWith('# 文件標題'), `exportWordToMarkdown 帶 title 應保留標題（實得 ${JSON.stringify(mdOut2)}）`);

  // 4c. Sheet ODS 匯出 of:= OpenFormula + 匯入還原＋表內空列座標零位移
  const core = new QSheetCore();
  core.setCellRaw(1, 1, '10');
  core.setCellRaw(2, 1, '20');
  core.setCellRaw(6, 1, '=SUM(A1:A2)'); // 中間第 3..5 列留空
  const odsBytes = sheetXlsxMod.exportOdsBytes(core);
  assert(odsBytes[0] === 0x50 && odsBytes[1] === 0x4B, 'exportOdsBytes 應產出有效 ZIP');
  const odsXmlStr = new TextDecoder('utf-8').decode(odsBytes);
  assert(/table:formula="of:=SUM\(\[\.A1:\.A2\]\)"/.test(odsXmlStr),
    'exportOdsBytes 公式應使用 OpenFormula of:=SUM([.A1:.A2]) 與 <text:p> 顯示值');
  assert(/<text:p>30<\/text:p>/.test(odsXmlStr), 'exportOdsBytes 公式格應包 <text:p>30</text:p>');

  const reimp = await sheetXlsxMod.importOdsBytes(odsBytes);
  assert(reimp.sheets[0].cells.get('6,1')?.raw === '=SUM(A1:A2)',
    `ODS 往返後 A6 公式與座標必須保留（實得 ${JSON.stringify(reimp.sheets[0].cells.get('6,1'))}）`);

  // 4d. 驗證 table:number-rows-repeated="4" 空列不折疊（A6 不位移到 A3）
  const repeatedOdsXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">' +
    '<office:body><office:spreadsheet><table:table table:name="S1">' +
    '<table:table-row><table:table-cell office:value-type="float" office:value="5"><text:p>5</text:p></table:table-cell></table:table-row>' +
    '<table:table-row table:number-rows-repeated="4"><table:table-cell/></table:table-row>' +
    '<table:table-row><table:table-cell table:formula="of:=IF([.$A$1]&gt;0;1;0)"><text:p>1</text:p></table:table-cell></table:table-row>' +
    '</table:table></office:spreadsheet></office:body></office:document-content>';
  const zipMock = docFormats.buildStoreZip([{ name: 'content.xml', data: repeatedOdsXml }]);
  const repImp = await sheetXlsxMod.importOdsBytes(zipMock);
  assert(repImp.sheets[0].cells.get('6,1')?.raw === '=IF($A$1>0,1,0)',
    `ODS 空列 repeated=4 須保留座標於 R6C1 且轉換 $ 與 ;（實得 ${JSON.stringify([...repImp.sheets[0].cells.entries()])}）`);

  // 4e. HIGH-3（覆核）：LibreOffice 跨表前導 $ 前綴 [$S1.$A$1] 與小寫參照手打公式
  const loOdsXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">' +
    '<office:body><office:spreadsheet><table:table table:name="S1">' +
    '<table:table-row><table:table-cell table:formula="of:=SUM([$S1.$A$1:$S1.$A$2])"><text:p>30</text:p></table:table-cell></table:table-row>' +
    '</table:table></office:spreadsheet></office:body></office:document-content>';
  const loImp = await sheetXlsxMod.importOdsBytes(docFormats.buildStoreZip([{ name: 'content.xml', data: loOdsXml }]));
  // 匯入端 cell key 為 1-indexed（實測），故掃值不鎖 key，避免考卷綁死座標慣例
  const loImpVal = [...loImp.sheets[0].cells.values()].find((v) => String(v.raw || '').startsWith('='));
  assert(loImpVal?.raw === '=SUM(S1!$A$1:S1!$A$2)',
    `LibreOffice 前導 $ 跨表前綴須轉為 S1!$A$1:S1!$A$2（實得 ${JSON.stringify(loImpVal)}）`);
  // 小寫參照：核心公式直接餵小寫 =sum(a1:a2) 走 ODS 匯出再匯入應保留語意
  const coreLo = new QSheetCore();
  coreLo.setCellRaw(1, 1, '1');
  coreLo.setCellRaw(2, 1, '2');
  coreLo.setCellRaw(4, 1, '=sum(a1:a2)');
  const loRound = await sheetXlsxMod.importOdsBytes(sheetXlsxMod.exportOdsBytes(coreLo));
  const loRoundVal = [...loRound.sheets[0].cells.values()].find((v) => String(v.raw || '').toUpperCase().startsWith('=SUM'));
  assert(String(loRoundVal?.raw || '').toUpperCase() === '=SUM(A1:A2)',
    `小寫 =sum(a1:a2) ODS 往返後須還原為 =SUM(A1:A2)（實得 ${JSON.stringify(loRoundVal)}）`);

  okLog('  ✓ RTF 負數 \\u、MD 標題、ODS OpenFormula 往返＋空列座標零位移全通');
});

// ─────────────────────────────────────────────────────────────────────────────
await lamp('燈 5｜外殼與整合守門（C1–C4 / H1–H3 / H8 / M1–M5）', async () => {
  const docFmtSrc = fs.readFileSync(path.join(ROOT_DIR, 'js/doc-formats.js'), 'utf-8');
  const qwordUiSrc = fs.readFileSync(path.join(ROOT_DIR, 'js/qword-ui.js'), 'utf-8');
  const qsheetUiSrc = fs.readFileSync(path.join(ROOT_DIR, 'js/qsheet-ui.js'), 'utf-8');
  const wordHtmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'word.html'), 'utf-8');
  const driftSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts/live-drift-check.mjs'), 'utf-8');

  // 零依賴
  assert(!/^\s*import\s/m.test(docFmtSrc), 'doc-formats.js 必須保持零 import');
  assert(!/\bfetch\s*\(|https?:\/\/cdn/i.test(docFmtSrc), 'doc-formats.js 不得含 fetch 或 CDN');

  // C1 & C2：唯讀守衛＋全空拒載＋誠實文案＋不先污染 fileName
  const exportFn = qwordUiSrc.match(/\n  _exportWordAs\s*\([\s\S]*?\n  \}/)?.[0] || '';
  assert(/isReadOnly/.test(exportFn) && /paragraph_text/.test(exportFn), '_exportWordAs 必須有唯讀／paragraph_text 守衛');
  assert(!/this\.adapter\.fileName\s*=\s*targetName[\s\S]*?this\.saveCurrentDoc\(\s*\)/.test(exportFn),
    '_exportWordAs docx 分支不得在 saveCurrentDoc 成功前覆寫 adapter.fileName');
  assert(/僅文字內容，不含格式／表格／圖片/.test(qwordUiSrc), 'Word 另存對話框需誠實標註「僅文字內容，不含格式／表格／圖片」');

  // C3：qsheet-ui bootstrap 白名單含新副檔名且 catch 不無聲吞檔
  const bootFn = qsheetUiSrc.match(/async function bootstrap\(\)[\s\S]*?\n\}/)?.[0] || '';
  for (const ext of ['ods', 'tsv', 'json', 'xls', 'html']) {
    assert(bootFn.includes(ext), `qsheet-ui.js bootstrap pending 白名單漏了 .${ext}`);
  }
  assert(!/catch\s*\{\s*\}/.test(bootFn), 'qsheet-ui.js bootstrap 不得用空 catch {} 無聲吞檔');

  // C4：word.html @media print + PDF 停用檔名框
  assert(/@media\s+print/.test(wordHtmlSrc), 'word.html 缺少 @media print 列印樣式');
  assert(/nameInput\.disabled\s*=\s*true/.test(qwordUiSrc), 'Word 另存選 PDF 時應停用檔名輸入框');

  // H1：resetImagePickMode 還原完整 accept
  const resetFn = qwordUiSrc.match(/resetImagePickMode\s*\(\s*\)\s*\{[\s\S]*?\n  \}/)?.[0] || '';
  assert(/\.doc,/.test(resetFn) && /\.rtf/.test(resetFn) && /\.html/.test(resetFn),
    'resetImagePickMode 必須還原完整多格式 accept 白名單');

  // H2：Ctrl+Shift+S 綁定 file:save-as
  assert(/e\.shiftKey[\s\S]{0,120}file:save-as/.test(qwordUiSrc), 'Ctrl+Shift+S 必須分流至 file:save-as');

  // H3：statusMsgEl 綁定
  assert(/this\.statusMsgEl\s*=/.test(qwordUiSrc), 'initDOM 必須綁定 statusMsgEl 使其不再是死碼');

  // H8：loadBlankDocument 檢查 loadFile 回傳值且維持 passive: true
  const blankFn = qwordUiSrc.match(/async loadBlankDocument\s*\(\s*\)\s*\{[\s\S]*?\n  \}/)?.[0] || '';
  assert(/const ok\s*=\s*await this\.loadFile/.test(blankFn) && /renderCaret\(\s*\{\s*passive:\s*true\s*\}\s*\)/.test(blankFn),
    'loadBlankDocument 必須檢查 loadFile 結果並維持 renderCaret({ passive: true })');

  // M1 & M4 & M5
  assert(/typeof exportOdsBytes !== 'function'/.test(qsheetUiSrc), 'qsheet-ui 另存對話框需加 cache-skew 守衛');
  assert(driftSrc.includes('js/doc-formats.js'), 'live-drift-check.mjs 需納入 js/doc-formats.js');
  assert(/nameInput\.value\s*=\s*curName/.test(qwordUiSrc) && /nameInput\.value\s*=\s*curBase/.test(qsheetUiSrc),
    '兩個另存對話框檔名須以 .value 賦值，不可用 innerHTML 插值');

  okLog('  ✓ 零依賴／唯讀拒存／pending 白名單／@media print／accept／Ctrl+Shift+S／passive／drift 守門全通');
});

console.log('\n' + '='.repeat(72));
if (pass) {
  console.log('自檢結果：PASS — MF 五盞燈全綠');
  process.exit(0);
}
console.log(`自檢結果：FAIL（${errors.length} 項違規）`);
for (const e of errors) console.log(`  ✗ ${e}`);
process.exit(1);
