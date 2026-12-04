/**
 * Quire Sheet 零依賴 .xlsx / .csv 讀寫器（純 ES Module，零外部 CDN／套件）
 *
 * - 瀏覽器與 Node.js 皆可執行（ZIP 支援 STORE 與 DEFLATE：瀏覽器用 DecompressionStream，
 *   Node 環境自動 fallback 至 node:zlib，確保免瀏覽器 selfcheck 也能驗證真實 .xlsx 往返）。
 * - 讀取：解析 xl/workbook.xml、rels、sharedStrings.xml、worksheets/sheet*.xml
 *   （含儲存格值、公式、共享公式展開、合併格、欄寬、列高）。
 * - 匯出：輸出標準 ECMA-376 .xlsx（含公式與快取值、基本樣式、欄寬、合併格）或 UTF-8 BOM .csv。
 */

// cache-skew 紅線（scripts/cache-skew-check.mjs）：同站 JS 一律命名空間匯入＋
// 解構，混合快取下缺符號只降級不整頁死（11-30 生產事故實錄，詳見 js/home.js 頭註）。
import * as formulaMod from './qsheet-formula.js';
const { cellKey, formatA1, parseCellRef, shiftFormulaRefs, valToDisplay } = formulaMod;

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

// ---------------------------------------------------------------- CRC32 & ZIP

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const MAX_XLSX_ENTRY_BYTES = 64 * 1024 * 1024;   // 單檔解壓上限
const MAX_XLSX_TOTAL_BYTES = 256 * 1024 * 1024;  // 累計解壓上限
const MAX_XLSX_MEMBERS = 4096;                   // 成員數上限

async function inflateRaw(compressed, maxOutputBytes = MAX_XLSX_ENTRY_BYTES) {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(compressed).then(() => writer.close());
      // 串流計數提前中止：整塊 arrayBuffer() 前檢查不可信（central header 可謊報）。
      const reader = ds.readable.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxOutputBytes) {
          try { await reader.cancel(); } catch { /* 忽略中止失敗 */ }
          const err = new Error(`ZIP 成員解壓後超過單檔上限（${Math.round(maxOutputBytes / (1024 * 1024))} MiB）。`);
          err.code = 'ZIP_SIZE_LIMIT';
          throw err;
        }
        chunks.push(value);
      }
      await writePromise;
      const out = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.byteLength; }
      return out;
    } catch (err) {
      if (err && err.code === 'ZIP_SIZE_LIMIT') throw err;
      // Node 18 等舊執行期 DecompressionStream 尚未支援 deflate-raw → 退回 node:zlib
    }
  }
  const zlib = await import('node:zlib');
  try {
    return new Uint8Array(zlib.inflateRawSync(compressed, { maxOutputLength: maxOutputBytes }));
  } catch (err) {
    if (err && (err.code === 'ENOBUFS' || err.code === 'ERR_BUFFER_TOO_LARGE')) {
      const limErr = new Error(`ZIP 成員解壓後超過單檔上限（${Math.round(maxOutputBytes / (1024 * 1024))} MiB）。`);
      limErr.code = 'ZIP_SIZE_LIMIT';
      throw limErr;
    }
    throw err;
  }
}

async function readZipEntries(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  // 找 EOCD (0x06054b50)
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('無效的 ZIP / XLSX 檔案（找不到 EOCD）');
  // ZIP64（EOCD64 locator 0x07064B50 或 0xFFFF/0xFFFFFFFF 哨兵）：誤解析會靜默錯亂，誠實拒絕。
  for (let i = Math.max(0, eocd - 32); i < eocd; i++) {
    if (dv.getUint32(i, true) === 0x07064b50) {
      const err = new Error('不支援 ZIP64 格式的 XLSX 檔案，請以 LibreOffice 另存為標準 .xlsx 後再開啟。');
      err.code = 'ZIP64_UNSUPPORTED';
      throw err;
    }
  }
  const cdCountRaw = dv.getUint16(eocd + 10, true);
  if (cdCountRaw === 0xffff || dv.getUint32(eocd + 16, true) === 0xffffffff) {
    const err = new Error('不支援 ZIP64 格式的 XLSX 檔案，請以 LibreOffice 另存為標準 .xlsx 後再開啟。');
    err.code = 'ZIP64_UNSUPPORTED';
    throw err;
  }
  const cdCount = cdCountRaw;
  if (cdCount > MAX_XLSX_MEMBERS) {
    const err = new Error(`ZIP 成員數超過上限（${MAX_XLSX_MEMBERS}），檔案異常。`);
    err.code = 'ZIP_SIZE_LIMIT';
    throw err;
  }
  let totalUncompressed = 0;
  const cdOffset = dv.getUint32(eocd + 16, true);
  const entries = new Map();
  let off = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (dv.getUint32(off, true) !== 0x02014b50) break;
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    // 路徑穿越／絕對路徑抵禦：xlsx 內部 part 只允許包內相對路徑。
    if (name.startsWith('/') || /(^|[/\\])\.\.([/\\]|$)/.test(name)) {
      const err = new Error(`ZIP 成員路徑不合法（${name}），已拒絕。`);
      err.code = 'ZIP_UNSAFE_PATH';
      throw err;
    }
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > u8.length) {
      throw new Error(`ZIP 成員資料越界（${name}），檔案可能已截斷。`);
    }
    const slice = u8.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = slice;
    else if (method === 8) data = await inflateRaw(slice);
    else {
      const err = new Error(`不支援的 ZIP 壓縮演算法（method=${method}，成員：${name}）。`);
      err.code = 'ZIP_UNSUPPORTED_METHOD';
      throw err;
    }
    totalUncompressed += data.byteLength;
    if (totalUncompressed > MAX_XLSX_TOTAL_BYTES) {
      const err = new Error(`ZIP 累計解壓大小超過上限（${Math.round(MAX_XLSX_TOTAL_BYTES / (1024 * 1024))} MiB），已停止解壓。`);
      err.code = 'ZIP_SIZE_LIMIT';
      throw err;
    }
    entries.set(name, data);
  }
  return entries;
}

function writeZipStore(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = enc.encode(name);
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const crc = crc32(data);

    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(8, 0, true); // STORE
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    cdParts.push(ch);

    offset += lh.length + data.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);

  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) { out.set(p, pos); pos += p.length; }
  return out;
}

// ---------------------------------------------------------------- XML helpers

function xmlEscape(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function xmlUnescape(s) {
  return String(s)
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replaceAll('&amp;', '&');
}

function getAttr(tagAttrs, name) {
  const m = new RegExp(`(?:^|\\s)(?:[A-Za-z0-9_]+:)?${name}\\s*=\\s*"([^"]*)"`).exec(tagAttrs);
  return m ? xmlUnescape(m[1]) : null;
}

function normalizePath(target, baseDir) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = baseDir.split('/').filter(Boolean);
  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

function parseSharedStrings(xml) {
  const items = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    const body = m[1] || '';
    // 排除 <rPh> 發音提示
    const cleaned = body.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '');
    let text = '';
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tRe.exec(cleaned)) !== null) text += xmlUnescape(tm[1]);
    items.push(text);
  }
  return items;
}

// ---------------------------------------------------------------- 匯入相容性記帳（S9-01 資料遺失紅線）
// 容器內明顯存在、但本外殼完全無法讀取/寫回的內容類型。匯入時逐類記帳，
// 讓 UI 層據此降唯讀並禁止以原檔名覆寫（對照 Slides 的 EMPTY_OR_UNSUPPORTED_PPTX 三件套）。
export const XLSX_UNSUPPORTED_LABELS = Object.freeze({
  chart: '圖表',
  drawing: '繪圖物件',
  image: '圖片',
  pivotTable: '樞紐分析表',
  pivotCache: '樞紐分析快取',
  comments: '儲存格批註',
  threadedComments: '交談批註',
  vmlDrawing: '舊式圖形層（批註／按鈕載體）',
  slicer: ' slicer 篩選器',
  timeline: '時間軸篩選器',
  oleObject: '嵌入物件',
  activeX: 'ActiveX 控制項（含巨集）',
  macro: 'VBA 巨集',
  queryTable: '外部資料查詢',
  themeColor: '主題配色（非 RGB）',
  border: '儲存格邊框',
  protection: '儲存格保護',
  conditionalFormat: '條件格式',
  dataValidation: '資料驗證（下拉／規則）',
  hyperlink: '超連結',
});

/** 掃描 zip 成員與工作表 XML，回報我們讀不進去的內容清單 [{kind, count}]。 */
function detectUnsupportedParts(entries) {
  const tally = new Map();
  const bump = (kind) => tally.set(kind, (tally.get(kind) || 0) + 1);
  for (const name of entries.keys()) {
    if (/^xl\/charts\/chart\d+\.xml$/i.test(name)) bump('chart');
    else if (/^xl\/drawings\/vmlDrawing/i.test(name)) bump('vmlDrawing');
    else if (/^xl\/drawings\/drawing\d+\.xml$/i.test(name)) bump('drawing');
    else if (/^xl\/media\/image/i.test(name)) bump('image');
    else if (/^xl\/pivotTables\//i.test(name)) bump('pivotTable');
    else if (/^xl\/pivotCache\//i.test(name)) bump('pivotCache');
    else if (/^xl\/threadedComments\//i.test(name)) bump('threadedComments');
    else if (/^xl\/comments\d*\.xml$/i.test(name)) bump('comments');
    else if (/^xl\/slicers\//i.test(name)) bump('slicer');
    else if (/^xl\/timelines\//i.test(name)) bump('timeline');
    else if (/^xl\/embeddings\//i.test(name)) bump('oleObject');
    else if (/^xl\/activeX\//i.test(name)) bump('activeX');
    else if (/^xl\/queryTables\//i.test(name)) bump('queryTable');
    else if (/vbaProject\.bin$/i.test(name)) bump('macro');
  }
  // 工作表內聯特性：不是獨立 part，藏在 sheet XML 裡
  for (const [name, bytes] of entries) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/i.test(name)) continue;
    const xml = dec.decode(bytes);
    if (/<conditionalFormatting\b/i.test(xml)) bump('conditionalFormat');
    if (/<dataValidation\b/i.test(xml)) bump('dataValidation');
    if (/<hyperlink\b/i.test(xml)) bump('hyperlink');
  }
  return [...tally.entries()].map(([kind, count]) => ({ kind, count }));
}

// ---- styles.xml 讀取（匯入端樣式保真；輸出端 getStyleIdx 是既有對應詞彙表）----
// Excel 內建日期／時間數字格式 ID（ECMA-376 table 18 節選）
const BUILTIN_DATE_FMTIDS = new Set([
  ...range(14, 22), ...range(27, 36), ...range(45, 47), ...range(50, 58),
]);
function range(a, b) { const out = []; for (let i = a; i <= b; i++) out.push(i); return out; }

/** 自訂格式代碼是否為日期／時間類：先剝引號字串與 [Red] 等括號段，再找 y/m/d/h/s 記號。 */
function dateKindFromFmtCode(code) {
  if (!code) return null;
  const stripped = String(code)
    .replace(/"[^"]*"/g, '')
    .replace(/"[^"]*$/g, '')
    .replace(/\[[^\]]*\]/g, '');
  if (!/[ymdhs]/i.test(stripped)) return null;
  if (/[hs]/i.test(stripped) && /[ymd]/i.test(stripped)) return 'datetime';
  if (/[hs]/i.test(stripped)) return 'time';
  return 'date';
}

function rgbToHex(rgb) {
  if (!rgb || !/^[0-9a-fA-F]{8}$/.test(rgb)) return null;
  return `#${rgb.slice(2).toUpperCase()}`;
}

/**
 * 解析 styles.xml → cellXfs 索引對應的樣式表。
 * 回傳 { xfs: [{bold,italic,underline,color,bg,align,fontSize,fontFamily,numFmt,isDate} | null, ...] }。
 * 只收我們輸出端也認得的詞彙（theme/indexed 色、邊框、保護等如實不收，
 * 由匯入記帳（lossyImport）如實告知，絕不假裝支援）。
 */
function parseStylesXml(xml) {
  // cellXfs 陣列索引就是 <c s="N"> 的 N：s=0 → 第 1 個 <xf>。
  // 曾誤以 [null] 當 index 0 佔位 → 整個樣式表錯位一格（s=2 吃到 s=1 的樣式）。
  const xfs = [];
  if (!xml) return { xfs, themeColorUsed: false, borderUsed: false, protectionUsed: false };
  let themeColorUsed = false;
  let borderUsed = false;
  let protectionUsed = false;

  // numFmtId → formatCode
  const fmtById = new Map();
  const nfRe = /<numFmt\b([^>]*)\/?>/g;
  let m;
  while ((m = nfRe.exec(xml)) !== null) {
    const id = parseInt(getAttr(m[1], 'numFmtId') || '', 10);
    const code = getAttr(m[1], 'formatCode');
    if (Number.isFinite(id) && code) fmtById.set(id, code);
  }

  const sheet = /<styleSheet\b[\s\S]*<\/styleSheet>/.exec(xml);
  const body = sheet ? sheet[0] : xml;
  const section = (tag) => {
    const s = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(body);
    return s ? s[1] : '';
  };

  const fonts = [];
  const fontsXml = section('fonts');
  const fontRe = /<font\b[^>]*>([\s\S]*?)<\/font>|<font\b[^>]*\/>/g;
  let fm;
  while ((fm = fontRe.exec(fontsXml)) !== null) {
    const f = fm[1] || '';
    const colorRgb = /<color\b[^>]*rgb\s*=\s*"([0-9a-fA-F]{8})"/.exec(f);
    if (/<color\b[^>]*theme\s*=/.test(f)) themeColorUsed = true;
    const sz = /<sz\b[^>]*val\s*=\s*"([\d.]+)"/.exec(f);
    // 字體家族：OOXML 以 <font><name val="..."/> 宣告。過去解析器只收粗斜底／色／級，
    // 開檔即丟字型名稱；此處補讀，讓 .xlsx 往返不再靜默降級。
    const nameTag = /<name\b([^>]*?)\/?>/.exec(f);
    const fontFamily = nameTag ? getAttr(nameTag[1], 'val') : null;
    fonts.push({
      bold: /<b\b(?![^>]*val\s*=\s*"0")/.test(f) && !/<b val="none"/.test(f),
      italic: /<i\b(?![^>]*val\s*=\s*"0")/.test(f) && !/<i val="none"/.test(f),
      underline: /<u\b(?![^>]*val\s*=\s*"none")/.test(f),
      color: colorRgb ? rgbToHex(colorRgb[1]) : null,
      fontSize: sz ? Number(sz[1]) : null,
      fontFamily: fontFamily || null,
    });
  }

  const fills = [];
  const fillsXml = section('fills');
  const fillRe = /<fill\b[^>]*>([\s\S]*?)<\/fill>/g;
  let flm;
  while ((flm = fillRe.exec(fillsXml)) !== null) {
    const f = flm[1] || '';
    const solid = /patternType\s*=\s*"solid"/.test(f);
    const fg = /<fgColor\b[^>]*rgb\s*=\s*"([0-9a-fA-F]{8})"/.exec(f);
    fills.push(solid && fg ? rgbToHex(fg[1]) : null);
  }

  const cellXfsBlock = section('cellXfs');
  const xfRe = /<xf\b([^>]*?)(?:\/>|>([\s\S]*?)<\/xf>)/g;
  let xm;
  while ((xm = xfRe.exec(cellXfsBlock)) !== null) {
    const attrs = xm[1];
    const inner = xm[2] || '';
    const fontId = parseInt(getAttr(attrs, 'fontId') || '0', 10);
    const fillId = parseInt(getAttr(attrs, 'fillId') || '0', 10);
    const numFmtId = parseInt(getAttr(attrs, 'numFmtId') || '0', 10);
    const al = /<alignment\b([^>]*)\/?>/.exec(inner);
    const horizontal = al ? getAttr(al[1], 'horizontal') : null;
    const align = horizontal === 'center' || horizontal === 'right' || horizontal === 'left'
      ? horizontal : null;
    if (/<border\b[^>]*borderId\s*=\s*"[1-9]/.test(attrs)) borderUsed = true;
    if (/protection\b/.test(attrs)) protectionUsed = true;
    const font = fonts[fontId] || null;
    const bg = fillId > 0 ? (fills[fillId] || null) : null;
    let numFmt = null;
    let isDate = false;
    if (numFmtId === 10) numFmt = 'percent';
    else if (numFmtId === 4 || numFmtId === 44) numFmt = 'number';
    else if (numFmtId === 3) numFmt = 'int';
    else if (BUILTIN_DATE_FMTIDS.has(numFmtId)) { isDate = true; numFmt = numFmtId === 22 ? 'datetime' : (numFmtId >= 45 && numFmtId <= 47 ? 'time' : 'date'); }
    else {
      const code = fmtById.get(numFmtId) || '';
      const kind = dateKindFromFmtCode(code);
      if (kind) { isDate = true; numFmt = kind; }
      else if (/%/.test(code)) numFmt = 'percent';
      else if (/,##/.test(code)) numFmt = 'number';
      // 其餘自訂代碼（貨幣符位置、條件段等）如實不猜：numFmt 保持 general，
      // 顯示退回原始數字。語意不確定的東西不假裝支援。
    }
    const style = {};
    if (font?.bold) style.bold = true;
    if (font?.italic) style.italic = true;
    if (font?.underline) style.underline = true;
    if (font?.color) style.color = font.color;
    if (font?.fontSize && font.fontSize !== 11) style.fontSize = font.fontSize;
    if (font?.fontFamily) style.fontFamily = font.fontFamily;
    if (bg) style.bg = bg;
    if (align) style.align = align;
    if (numFmt) style.numFmt = numFmt;
    xfs.push({ style, isDate });
  }
  if (xfs.length === 0) xfs.push(null); // 無 cellXfs 時 s=0 仍安全落到「無樣式」
  return { xfs, themeColorUsed, borderUsed, protectionUsed };
}

function parseWorksheetXml(xml, sst, styleTable) {
  const cells = new Map();
  const colWidths = new Map();
  const rowHeights = new Map();
  const merges = [];
  const sharedMasters = new Map();
  const sharedChildren = [];

  // <col min="1" max="3" width="15"/>
  const colRe = /<col\b([^>]*)\/?>/g;
  let cm;
  while ((cm = colRe.exec(xml)) !== null) {
    const min = parseInt(getAttr(cm[1], 'min') || '', 10);
    const max = parseInt(getAttr(cm[1], 'max') || '', 10);
    const w = parseFloat(getAttr(cm[1], 'width') || '');
    if (Number.isFinite(min) && Number.isFinite(max) && Number.isFinite(w)) {
      const px = Math.max(40, Math.min(480, Math.round(w * 7.5 + 12)));
      for (let c = min; c <= Math.min(max, min + 200); c++) colWidths.set(c, px);
    }
  }

  // <mergeCell ref="A1:C1"/>
  const mcRe = /<mergeCell\b([^>]*)\/?>/g;
  let mm;
  while ((mm = mcRe.exec(xml)) !== null) {
    const ref = getAttr(mm[1], 'ref');
    if (ref && ref.includes(':')) {
      const [a, b] = ref.split(':');
      const p1 = parseCellRef(a), p2 = parseCellRef(b);
      if (p1 && p2) {
        merges.push({
          r1: Math.min(p1.row, p2.row), c1: Math.min(p1.col, p2.col),
          r2: Math.max(p1.row, p2.row), c2: Math.max(p1.col, p2.col),
        });
      }
    }
  }

  // <row r="1" ht="24">
  const rowTagRe = /<row\b([^>]*)>/g;
  let rm;
  while ((rm = rowTagRe.exec(xml)) !== null) {
    const r = parseInt(getAttr(rm[1], 'r') || '', 10);
    const ht = parseFloat(getAttr(rm[1], 'ht') || '');
    if (Number.isFinite(r) && Number.isFinite(ht) && ht > 0) {
      rowHeights.set(r, Math.max(20, Math.min(240, Math.round(ht * 1.333))));
    }
  }

  // <c r="A1" t="s">...</c>
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let cMatch;
  while ((cMatch = cellRe.exec(xml)) !== null) {
    const attrs = cMatch[1];
    const body = cMatch[2] || '';
    const ref = getAttr(attrs, 'r');
    const pos = parseCellRef(ref);
    if (!pos) continue;
    const t = getAttr(attrs, 't');
    // S9-01：讀取 s 樣式索引（styles.xml cellXfs）。匯入端過去完全不讀樣式，
    // 使粗體／顏色／底色／數字格式開檔即滅，且另存即固化成無格式檔。
    const sIdxRaw = getAttr(attrs, 's');
    const sIdx = sIdxRaw === null ? 0 : (parseInt(sIdxRaw, 10) || 0);
    const xfEntry = styleTable && styleTable.xfs ? styleTable.xfs[sIdx] : null;

    let raw = '';
    const fMatch = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
    if (fMatch) {
      const fAttrs = fMatch[1];
      const fBody = fMatch[2] ? xmlUnescape(fMatch[2]) : '';
      const fType = (getAttr(fAttrs, 't') || 'normal').toLowerCase();
      const si = getAttr(fAttrs, 'si');
      if (fType === 'shared' && si !== null) {
        if (fBody) {
          sharedMasters.set(si, { row: pos.row, col: pos.col, text: fBody });
          raw = '=' + fBody;
        } else {
          sharedChildren.push({ row: pos.row, col: pos.col, si });
        }
      } else if (fBody) {
        raw = '=' + fBody;
      }
    }

    if (!raw) {
      if (t === 'inlineStr') {
        let s = '';
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRe.exec(body)) !== null) s += xmlUnescape(tm[1]);
        raw = s;
      } else {
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const vText = vm ? xmlUnescape(vm[1]) : '';
        if (t === 's') {
          const idx = parseInt(vText, 10);
          raw = Number.isFinite(idx) && sst[idx] !== undefined ? sst[idx] : '';
        } else if (t === 'b') {
          raw = vText === '1' ? 'TRUE' : 'FALSE';
        } else {
          raw = vText;
        }
      }
    }

    const cellStyle = xfEntry && xfEntry.style ? { ...xfEntry.style } : {};
    if (xfEntry && xfEntry.isDate && raw !== '' && !raw.startsWith('=')) {
      // 日期儲存格本質是序列號；numFmt 記下 date/datetime/time 讓顯示層轉成人類日期，
      // raw 保持數字 → 公式（SUM/比較/YEAR）語意不受影響。
      cellStyle.numFmt = xfEntry.style?.numFmt || 'date';
    }

    if (raw !== '') {
      cells.set(cellKey(pos.row, pos.col), { raw, style: cellStyle });
    }
  }

  // 展開共享公式子格
  for (const ch of sharedChildren) {
    const master = sharedMasters.get(ch.si);
    if (master) {
      const shifted = shiftFormulaRefs(master.text, ch.row - master.row, ch.col - master.col);
      cells.set(cellKey(ch.row, ch.col), { raw: '=' + shifted, style: {} });
    }
  }

  return { cells, colWidths, rowHeights, merges };
}

/**
 * 讀取 .xlsx 位元組 → 轉成 QSheetCore 可載入之活頁簿結構。
 */
export async function importXlsxBytes(bytes) {
  const entries = await readZipEntries(bytes);
  const wbBytes = entries.get('xl/workbook.xml');
  if (!wbBytes) throw new Error('缺少 xl/workbook.xml，不是有效的 .xlsx 檔案');
  const wbXml = dec.decode(wbBytes);

  const relsMap = new Map();
  const relsBytes = entries.get('xl/_rels/workbook.xml.rels');
  if (relsBytes) {
    const relsXml = dec.decode(relsBytes);
    const relRe = /<Relationship\b([^>]*)\/?>/g;
    let m;
    while ((m = relRe.exec(relsXml)) !== null) {
      const id = getAttr(m[1], 'Id');
      const target = getAttr(m[1], 'Target');
      if (id && target) relsMap.set(id, normalizePath(target, 'xl'));
    }
  }

  let sst = [];
  const sstBytes = entries.get('xl/sharedStrings.xml');
  if (sstBytes) sst = parseSharedStrings(dec.decode(sstBytes));

  // S9-01（1）：樣式表讀取——過去整個 importXlsxBytes 從不碰 styles.xml，
  // 使粗體／顏色／底色／數字格式／日期格式開檔即滅，另存後永久固化。
  const styleTable = parseStylesXml(
    entries.has('xl/styles.xml') ? dec.decode(entries.get('xl/styles.xml')) : '');

  // S9-01（2）：我們完全無法承載的內容逐類記帳（圖表／樞紐／巨集／條件格式…）。
  const unsupported = detectUnsupportedParts(entries);
  if (styleTable.themeColorUsed) unsupported.push({ kind: 'themeColor', count: 1 });
  if (styleTable.borderUsed) unsupported.push({ kind: 'border', count: 1 });
  if (styleTable.protectionUsed) unsupported.push({ kind: 'protection', count: 1 });

  const sheets = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  let sm;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const name = getAttr(sm[1], 'name') || `工作表${sheets.length + 1}`;
    const rid = getAttr(sm[1], 'id');
    const part = rid ? relsMap.get(rid) : null;
    if (part && entries.has(part)) {
      const parsed = parseWorksheetXml(dec.decode(entries.get(part)), sst, styleTable);
      sheets.push({ name, ...parsed });
    }
  }
  if (sheets.length === 0) {
    sheets.push({ name: '工作表1', cells: new Map(), colWidths: new Map(), rowHeights: new Map(), merges: [] });
  }

  // S9-01（3）紅線判定：容器明顯有內容（圖表/圖片/樞紐/巨集等未支援物件，或
  // dimension 宣告了範圍）但我們解析出 0 個儲存格 → 開檔顯示空白、存檔即蓋掉
  // 原檔 = 不可逆遺失。比照 Slides EMPTY_OR_UNSUPPORTED_PPTX 的紀律：
  // 有未支援物件一律標記 lossyImport，由 UI 降唯讀＋橫幅＋禁覆寫原檔。
  const totalCells = sheets.reduce((n, s) => n + s.cells.size, 0);
  const hardKinds = unsupported.filter((u) => !['conditionalFormat', 'dataValidation', 'hyperlink', 'border', 'protection', 'themeColor'].includes(u.kind));
  const lossyImport = unsupported.length > 0;
  const wouldEmptyOut = totalCells === 0 && hardKinds.length > 0;
  if (wouldEmptyOut) {
    const labels = hardKinds.map((u) => XLSX_UNSUPPORTED_LABELS[u.kind] || u.kind);
    const err = new Error(
      `無法開啟此檔案：偵測到 ${labels.join('、')}，但本編輯器讀不到任何可顯示的儲存格（0 格）。`
      + `為避免存檔時以空白內容覆蓋原檔造成資料遺失，已拒絕開啟。請改用 Excel/LibreOffice 編輯此檔。`);
    err.code = 'EMPTY_OR_UNSUPPORTED_XLSX';
    err.unsupported = unsupported;
    throw err;
  }

  return { sheets, lossyImport, unsupported };
}

/**
 * 將 QSheetCore 活頁簿序列化為標準 .xlsx 位元組（含公式、快取值、基本樣式與合併格）。
 */
export function exportXlsxBytes(core) {
  const files = [];
  const sstList = [];
  const sstIndex = new Map();
  const internStr = (s) => {
    if (sstIndex.has(s)) return sstIndex.get(s);
    const idx = sstList.length;
    sstList.push(s);
    sstIndex.set(s, idx);
    return idx;
  };

  // 建立樣式表（0=預設，依實際使用組合動態配置 xf）
  const fonts = [{ bold: false, italic: false, underline: false, color: null, size: 11, fontFamily: null }];
  const fills = [{ bg: null }, { bg: 'gray125' }];
  const xfs = [{ fontId: 0, fillId: 0, align: null, numFmtId: 0 }];
  const xfKeyMap = new Map([['0|0||0', 0]]);
  // S9-01：日期／時間格式必須能寫回（匯入端已認得它們），否則開檔再存檔即降級成純序列號
  const numFmtMap = { general: 0, number: 4, currency: 44, percent: 10, int: 3, date: 14, datetime: 22, time: 46 };

  const getStyleIdx = (st) => {
    if (!st) return 0;
    let fontId = 0;
    if (st.bold || st.italic || st.underline || st.color || st.fontFamily || (st.fontSize && st.fontSize !== 11)) {
      fontId = fonts.length;
      fonts.push({
        bold: !!st.bold, italic: !!st.italic, underline: !!st.underline,
        color: st.color ? st.color.replace('#', '').toUpperCase() : null,
        size: st.fontSize || 11,
        fontFamily: st.fontFamily || null,
      });
    }
    let fillId = 0;
    if (st.bg) {
      fillId = fills.length;
      fills.push({ bg: st.bg.replace('#', '').toUpperCase() });
    }
    const align = st.align || '';
    const numFmtId = numFmtMap[st.numFmt || 'general'] ?? 0;
    const key = `${fontId}|${fillId}|${align}|${numFmtId}`;
    if (xfKeyMap.has(key)) return xfKeyMap.get(key);
    const id = xfs.length;
    xfs.push({ fontId, fillId, align: align || null, numFmtId });
    xfKeyMap.set(key, id);
    return id;
  };

  const sheetOverrides = [];
  const wbSheetsXml = [];
  const wbRelsXml = [];

  core.sheets.forEach((sheet, idx) => {
    const sheetNo = idx + 1;
    const partPath = `xl/worksheets/sheet${sheetNo}.xml`;
    sheetOverrides.push(`<Override PartName="/${partPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    wbSheetsXml.push(`<sheet name="${xmlEscape(sheet.name)}" sheetId="${sheetNo}" r:id="rId${sheetNo}"/>`);
    wbRelsXml.push(`<Relationship Id="rId${sheetNo}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheetNo}.xml"/>`);

    // 依列分組
    const rowsMap = new Map();
    for (const [key, cell] of sheet.cells.entries()) {
      const [r, c] = key.split(',').map(Number);
      if (!rowsMap.has(r)) rowsMap.set(r, []);
      rowsMap.get(r).push({ col: c, cell });
    }
    const rowNums = [...rowsMap.keys()].sort((a, b) => a - b);

    let colsXml = '';
    if (sheet.colWidths && sheet.colWidths.size > 0) {
      const cols = [...sheet.colWidths.entries()].sort((a, b) => a[0] - b[0]);
      colsXml = '<cols>' + cols.map(([c, px]) => {
        const w = Math.max(4, ((px - 12) / 7.5)).toFixed(2);
        return `<col min="${c}" max="${c}" width="${w}" customWidth="1"/>`;
      }).join('') + '</cols>';
    }

    const rowsXml = rowNums.map((r) => {
      const list = rowsMap.get(r).sort((a, b) => a.col - b.col);
      const htPx = sheet.rowHeights && sheet.rowHeights.get(r);
      const htAttr = htPx ? ` ht="${(htPx / 1.333).toFixed(1)}" customHeight="1"` : '';
      const cellsXml = list.map(({ col, cell }) => {
        const ref = formatA1(r, col);
        const sIdx = getStyleIdx(cell.style);
        const sAttr = sIdx > 0 ? ` s="${sIdx}"` : '';
        const raw = cell.raw ?? '';
        const evalVal = core.getEvaluatedValue(idx, r, col);
        if (raw.startsWith('=')) {
          const fXml = `<f>${xmlEscape(raw.slice(1))}</f>`;
          if (evalVal.kind === 'number') return `<c r="${ref}"${sAttr}>${fXml}<v>${evalVal.value}</v></c>`;
          if (evalVal.kind === 'bool') return `<c r="${ref}" t="b"${sAttr}>${fXml}<v>${evalVal.value ? 1 : 0}</v></c>`;
          if (evalVal.kind === 'error') return `<c r="${ref}" t="e"${sAttr}>${fXml}<v>${xmlEscape(evalVal.value)}</v></c>`;
          return `<c r="${ref}" t="str"${sAttr}>${fXml}<v>${xmlEscape(valToDisplay(evalVal))}</v></c>`;
        }
        if (evalVal.kind === 'number') return `<c r="${ref}"${sAttr}><v>${evalVal.value}</v></c>`;
        if (evalVal.kind === 'bool') return `<c r="${ref}" t="b"${sAttr}><v>${evalVal.value ? 1 : 0}</v></c>`;
        if (evalVal.kind === 'error') return `<c r="${ref}" t="e"${sAttr}><v>${xmlEscape(evalVal.value)}</v></c>`;
        if (raw !== '') {
          const si = internStr(raw);
          return `<c r="${ref}" t="s"${sAttr}><v>${si}</v></c>`;
        }
        return sAttr ? `<c r="${ref}"${sAttr}/>` : '';
      }).join('');
      return `<row r="${r}"${htAttr}>${cellsXml}</row>`;
    }).join('');

    let mergeXml = '';
    if (sheet.merges && sheet.merges.length > 0) {
      mergeXml = `<mergeCells count="${sheet.merges.length}">` +
        sheet.merges.map((m) => `<mergeCell ref="${formatA1(m.r1, m.c1)}:${formatA1(m.r2, m.c2)}"/>`).join('') +
        '</mergeCells>';
    }

    const wsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${colsXml}<sheetData>${rowsXml}</sheetData>${mergeXml}</worksheet>`;
    files.push([partPath, wsXml]);
  });

  const stylesRid = core.sheets.length + 1;
  const sstRid = core.sheets.length + 2;
  wbRelsXml.push(`<Relationship Id="rId${stylesRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);
  wbRelsXml.push(`<Relationship Id="rId${sstRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`);

  const fontsXml = fonts.map((f) =>
    `<font>${f.bold ? '<b/>' : ''}${f.italic ? '<i/>' : ''}${f.underline ? '<u/>' : ''}<sz val="${f.size}"/>${f.color ? `<color rgb="FF${f.color}"/>` : ''}<name val="${xmlEscape(f.fontFamily || 'Calibri')}"/></font>`
  ).join('');
  const fillsXml = fills.map((fl) => {
    if (!fl.bg) return '<fill><patternFill patternType="none"/></fill>';
    if (fl.bg === 'gray125') return '<fill><patternFill patternType="gray125"/></fill>';
    return `<fill><patternFill patternType="solid"><fgColor rgb="FF${fl.bg}"/><bgColor indexed="64"/></patternFill></fill>`;
  }).join('');
  const xfsXml = xfs.map((x) => {
    const al = x.align ? `<alignment horizontal="${x.align}"/>` : '';
    return `<xf numFmtId="${x.numFmtId}" fontId="${x.fontId}" fillId="${x.fillId}" borderId="0" xfId="0"${x.fontId ? ' applyFont="1"' : ''}${x.fillId ? ' applyFill="1"' : ''}${x.align ? ' applyAlignment="1"' : ''}${x.numFmtId ? ' applyNumberFormat="1"' : ''}>${al}</xf>`;
  }).join('');

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="${fonts.length}">${fontsXml}</fonts>` +
    `<fills count="${fills.length}">${fillsXml}</fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfs.length}">${xfsXml}</cellXfs></styleSheet>`;

  const sstXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sstList.length}" uniqueCount="${sstList.length}">` +
    sstList.map((s) => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`).join('') +
    '</sst>';

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `${sheetOverrides.join('')}</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const wbXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${wbSheetsXml.join('')}</sheets></workbook>`;

  const wbRelsFull = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRelsXml.join('')}</Relationships>`;

  files.unshift(
    ['[Content_Types].xml', contentTypesXml],
    ['_rels/.rels', rootRelsXml],
    ['xl/workbook.xml', wbXml],
    ['xl/_rels/workbook.xml.rels', wbRelsFull],
    ['xl/styles.xml', stylesXml],
    ['xl/sharedStrings.xml', sstXml],
  );
  return writeZipStore(files);
}

// ---------------------------------------------------------------- CSV 讀寫

export function importCsvText(text, sheetName = '工作表1') {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const cells = new Map();
  let row = 1, col = 1, i = 0;
  const len = clean.length;
  while (i <= len) {
    let val = '';
    if (clean[i] === '"') {
      i++;
      while (i < len) {
        if (clean[i] === '"') {
          if (clean[i + 1] === '"') { val += '"'; i += 2; }
          else { i++; break; }
        } else val += clean[i++];
      }
      while (i < len && clean[i] !== ',' && clean[i] !== '\n' && clean[i] !== '\r') i++;
    } else {
      const start = i;
      while (i < len && clean[i] !== ',' && clean[i] !== '\n' && clean[i] !== '\r') i++;
      val = clean.slice(start, i);
    }
    if (val !== '') cells.set(cellKey(row, col), { raw: val, style: {} });
    if (i >= len) break;
    if (clean[i] === ',') { col++; i++; }
    else {
      if (clean[i] === '\r' && clean[i + 1] === '\n') i += 2;
      else i++;
      row++; col = 1;
    }
  }
  return { sheets: [{ name: sheetName, cells, colWidths: new Map(), rowHeights: new Map(), merges: [] }] };
}

export function exportCsvText(core, sheetIdx = core.activeSheetIndex) {
  const sheet = core.sheets[sheetIdx];
  if (!sheet) return '';
  let maxR = 0, maxC = 0;
  for (const key of sheet.cells.keys()) {
    const [r, c] = key.split(',').map(Number);
    if (r > maxR) maxR = r;
    if (c > maxC) maxC = c;
  }
  const lines = [];
  for (let r = 1; r <= maxR; r++) {
    const rowVals = [];
    for (let c = 1; c <= maxC; c++) {
      const v = valToDisplay(core.getEvaluatedValue(sheetIdx, r, c));
      if (/[",\r\n]/.test(v)) rowVals.push(`"${v.replaceAll('"', '""')}"`);
      else rowVals.push(v);
    }
    lines.push(rowVals.join(','));
  }
  return '\ufeff' + lines.join('\r\n');
}

// ---------------------------------------------------------------- TSV / JSON / HTML / ODS / XLS 多格式讀寫

export const SHEET_IMPORT_EXT_RE = /\.(xlsx|ods|csv|tsv|json|xls|html|htm)$/i;

/**
 * 檔名首尾正規化（與 vendor/renderer.js 同口徑）：剝除首尾空白與行動端不可見控制字元。
 */
export function normalizeSheetFileName(fileName) {
  const raw = String(fileName || '');
  const strip =
    ' \\t\\n\\r\\f\\v\\u00a0\\u1680\\u2000-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u205f\\u2060-\\u2069\\u3000\\ufeff';
  return raw.replace(new RegExp(`^[${strip}]+|[${strip}]+$`, 'g'), '');
}

export function importTsvText(text, sheetName = '工作表1') {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const cells = new Map();
  const lines = clean.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  for (let r = 0; r < lines.length; r++) {
    if (r === lines.length - 1 && lines[r] === '') continue;
    const cols = lines[r].split('\t');
    for (let c = 0; c < cols.length; c++) {
      const val = cols[c];
      if (val !== '') cells.set(cellKey(r + 1, c + 1), { raw: val, style: {} });
    }
  }
  return { sheets: [{ name: sheetName, cells, colWidths: new Map(), rowHeights: new Map(), merges: [] }] };
}

export function exportTsvText(core, sheetIdx = core.activeSheetIndex) {
  const sheet = core.sheets[sheetIdx];
  if (!sheet) return '';
  let maxR = 0, maxC = 0;
  for (const key of sheet.cells.keys()) {
    const [r, c] = key.split(',').map(Number);
    if (r > maxR) maxR = r;
    if (c > maxC) maxC = c;
  }
  const lines = [];
  for (let r = 1; r <= maxR; r++) {
    const rowVals = [];
    for (let c = 1; c <= maxC; c++) {
      const v = valToDisplay(core.getEvaluatedValue(sheetIdx, r, c)).replace(/[\t\r\n]/g, ' ');
      rowVals.push(v);
    }
    lines.push(rowVals.join('\t'));
  }
  return lines.join('\r\n');
}

function arrayToSheetCells(arr) {
  const cells = new Map();
  if (!Array.isArray(arr) || arr.length === 0) return cells;
  if (Array.isArray(arr[0])) {
    for (let r = 0; r < arr.length; r++) {
      const row = Array.isArray(arr[r]) ? arr[r] : [arr[r]];
      for (let c = 0; c < row.length; c++) {
        if (row[c] !== null && row[c] !== undefined && row[c] !== '') {
          cells.set(cellKey(r + 1, c + 1), { raw: String(row[c]), style: {} });
        }
      }
    }
  } else if (typeof arr[0] === 'object' && arr[0] !== null) {
    const keys = [];
    for (const obj of arr) {
      if (obj && typeof obj === 'object') {
        for (const k of Object.keys(obj)) {
          if (!keys.includes(k)) keys.push(k);
        }
      }
    }
    for (let c = 0; c < keys.length; c++) {
      cells.set(cellKey(1, c + 1), { raw: keys[c], style: { bold: true } });
    }
    for (let r = 0; r < arr.length; r++) {
      const obj = arr[r] || {};
      for (let c = 0; c < keys.length; c++) {
        const v = obj[keys[c]];
        if (v !== null && v !== undefined && v !== '') {
          cells.set(cellKey(r + 2, c + 1), { raw: typeof v === 'object' ? JSON.stringify(v) : String(v), style: {} });
        }
      }
    }
  } else {
    for (let r = 0; r < arr.length; r++) {
      if (arr[r] !== null && arr[r] !== undefined) {
        cells.set(cellKey(r + 1, 1), { raw: String(arr[r]), style: {} });
      }
    }
  }
  return cells;
}

export function importJsonText(text, sheetName = '工作表1') {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(clean);
  const sheets = [];
  if (Array.isArray(parsed)) {
    sheets.push({ name: sheetName, cells: arrayToSheetCells(parsed), colWidths: new Map(), rowHeights: new Map(), merges: [] });
  } else if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        sheets.push({ name: String(k).slice(0, 31), cells: arrayToSheetCells(v), colWidths: new Map(), rowHeights: new Map(), merges: [] });
      }
    }
    if (sheets.length === 0) {
      const rows = Object.entries(parsed).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]);
      sheets.push({ name: sheetName, cells: arrayToSheetCells([['鍵', '值'], ...rows]), colWidths: new Map(), rowHeights: new Map(), merges: [] });
    }
  } else {
    throw new Error('JSON 根節點必須為陣列或物件。');
  }
  return { sheets };
}

export function exportJsonText(core) {
  const out = {};
  for (let s = 0; s < core.sheets.length; s++) {
    const sheet = core.sheets[s];
    let maxR = 0, maxC = 0;
    for (const key of sheet.cells.keys()) {
      const [r, c] = key.split(',').map(Number);
      if (r > maxR) maxR = r;
      if (c > maxC) maxC = c;
    }
    const rows = [];
    for (let r = 1; r <= maxR; r++) {
      const row = [];
      for (let c = 1; c <= maxC; c++) {
        const v = core.getEvaluatedValue(s, r, c);
        // S9-01：求值器回傳欄位是 kind（非 type），布林 kind 是 'bool'（非 'boolean'）。
        // 原寫法使 ODS/JSON 匯出的數字與布林全部落地成字串（型別資訊遺失）。
        if (v && v.kind === 'number') row.push(v.value);
        else if (v && v.kind === 'bool') row.push(v.value);
        else row.push(valToDisplay(v));
      }
      rows.push(row);
    }
    out[sheet.name] = rows;
  }
  return JSON.stringify(out, null, 2) + '\n';
}

const XML_NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function unescXmlText(s) {
  // 單次掃描解碼：避免先解 &amp; 致二次解碼，並以 try/range 防非法碼點 RangeError
  return String(s || '').replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g, (match, hex, dec, name) => {
    if (hex !== undefined || dec !== undefined) {
      const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10FFFF) return '\uFFFD';
      try {
        return String.fromCodePoint(cp);
      } catch {
        return '\uFFFD';
      }
    }
    const mapped = XML_NAMED_ENTITIES[name.toLowerCase()];
    return mapped !== undefined ? mapped : match;
  });
}

function escXmlAttr(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function importHtmlTableText(text, sheetName = '工作表1') {
  const cells = new Map();
  // 同時支援 HTML <table> 與 Excel 2003 XML SpreadsheetML (<Row><Cell><Data>)
  const isXmlSs = /<Workbook\b[^>]*schemas-microsoft-com:office:spreadsheet/i.test(text);
  if (isXmlSs) {
    const sheets = [];
    const wsRe = /<Worksheet\b[^>]*ss:Name="([^"]+)"[^>]*>([\s\S]*?)<\/Worksheet>/gi;
    let wm;
    while ((wm = wsRe.exec(text)) !== null) {
      const scells = new Map();
      const rowRe = /<Row\b([^>]*)>([\s\S]*?)<\/Row>/gi;
      let rm, r = 0;
      while ((rm = rowRe.exec(wm[2])) !== null) {
        const rIdxM = rm[1].match(/ss:Index="(\d+)"/i);
        r = rIdxM ? Number(rIdxM[1]) : r + 1;
        let c = 0;
        const cellRe = /<Cell\b([^>]*)>([\s\S]*?)<\/Cell>/gi;
        let cm;
        while ((cm = cellRe.exec(rm[2])) !== null) {
          const idxM = cm[1].match(/ss:Index="(\d+)"/i);
          c = idxM ? Number(idxM[1]) : c + 1;
          const fM = cm[1].match(/ss:Formula="([^"]+)"/i);
          const dM = cm[2].match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i);
          const raw = fM ? unescXmlText(fM[1]) : (dM ? unescXmlText(dM[1]) : '');
          if (raw !== '') scells.set(cellKey(r, c), { raw, style: {} });
        }
      }
      sheets.push({ name: unescXmlText(wm[1]), cells: scells, colWidths: new Map(), rowHeights: new Map(), merges: [] });
    }
    if (sheets.length) return { sheets };
  }

  // 先剝除 <script>/<style> 再解析 HTML <tr>，避免樣式或腳本中的字面量誤入表格
  const cleanedHtml = String(text || '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '');

  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rm, r = 0;
  while ((rm = rowRe.exec(cleanedHtml)) !== null) {
    r++;
    let c = 0;
    const cellRe = /<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let cm;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      c++;
      const val = unescXmlText(cm[2].replace(/<[^>]+>/g, '')).trim();
      if (val !== '') {
        cells.set(cellKey(r, c), { raw: val, style: cm[1].toLowerCase() === 'th' ? { bold: true } : {} });
      }
    }
  }
  return { sheets: [{ name: sheetName, cells, colWidths: new Map(), rowHeights: new Map(), merges: [] }] };
}

export function exportHtmlTableText(core, sheetIdx = core.activeSheetIndex) {
  const sheet = core.sheets[sheetIdx];
  if (!sheet) return '';
  let maxR = 0, maxC = 0;
  for (const key of sheet.cells.keys()) {
    const [r, c] = key.split(',').map(Number);
    if (r > maxR) maxR = r;
    if (c > maxC) maxC = c;
  }
  const rowsHtml = [];
  for (let r = 1; r <= maxR; r++) {
    const tds = [];
    for (let c = 1; c <= maxC; c++) {
      const v = escXmlAttr(valToDisplay(core.getEvaluatedValue(sheetIdx, r, c)));
      tds.push(r === 1 ? `<th>${v}</th>` : `<td>${v}</td>`);
    }
    rowsHtml.push(`<tr>${tds.join('')}</tr>`);
  }
  return (
    '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n<meta charset="UTF-8">\n' +
    `<title>${escXmlAttr(sheet.name)}</title>\n` +
    '<style>body{font:14px/1.5 "Noto Sans TC",system-ui,sans-serif;padding:24px;}table{border-collapse:collapse;}th,td{border:1px solid #d1d1d1;padding:6px 10px;text-align:left;}th{background:#f3f2f1;font-weight:600;}</style>\n' +
    `</head>\n<body>\n<table>\n${rowsHtml.join('\n')}\n</table>\n</body>\n</html>\n`
  );
}

/**
 * H4：OpenFormula (of:=...) ↔ A1 公式雙向轉換（僅轉非字串字面量區域）
 */
function openFormulaToA1(formulaStr) {
  let f = unescXmlText(formulaStr).replace(/^of:/i, '').trim();
  if (!f.startsWith('=')) f = '=' + f;
  // 依雙引號切分，只轉換引號外之參照與參數分隔符
  const parts = f.split(/("(?:[^"]|"")*")/g);
  for (let i = 0; i < parts.length; i += 2) {
    let seg = parts[i];
    // [Sheet2.$A$1:.$B$2] / ['Sheet 2'.A1:.B2] / [.$A$1:.$B$2] / [.A1]
    // HIGH-3（覆核）：LibreOffice 輸出的跨表前綴是 [$Sheet2.$A$1]（前導 $ 在表名前），
    // 表名與參照內 $ 皆可選，故一律先容許 \$；區間尾端的表名（:$S1.$A$2）必須捕捉，
    // 否則跨表區間會被轉成丟尾端表名的半對照（實測缺陷：S1!$A$1:$A$2）。
    seg = seg.replace(
      /\[\$?(?:'([^']+)'|([A-Za-z0-9_\u4e00-\u9fff-]+))?\.(\$?[A-Z]+\$?[0-9]+)(?::\$?(?:'([^']+)'|([A-Za-z0-9_\u4e00-\u9fff-]+))?\.(\$?[A-Z]+\$?[0-9]+))?\]/gi,
      (_, qSheet, uSheet, a, qSheetB, uSheetB, b) => {
        const sheetQ = qSheet || (b ? qSheetB : undefined);
        const sheetU = uSheet || (b ? uSheetB : undefined);
        if (!b) return sheetQ ? `'${sheetQ}'!${a}` : sheetU ? `${sheetU}!${a}` : a;
        const tail = sheetQ ? `'${sheetQ}'!${b}` : sheetU ? `${sheetU}!${b}` : b;
        return sheetQ ? `'${sheetQ}'!${a}:${tail}` : sheetU ? `${sheetU}!${a}:${tail}` : `${a}:${b}`;
      },
    );
    // OpenFormula 參數分隔符 ';' → 本倉求值器 ','
    seg = seg.replace(/;/g, ',');
    parts[i] = seg;
  }
  return parts.join('');
}

function a1ToOpenFormula(rawFormula) {
  let f = String(rawFormula || '').trim();
  if (!f.startsWith('=')) f = '=' + f;
  const parts = f.split(/("(?:[^"]|"")*")/g);
  for (let i = 0; i < parts.length; i += 2) {
    let seg = parts[i];
    // 先把函數參數 ',' 轉 OpenFormula ';'
    seg = seg.replace(/,/g, ';');
    // 包裝跨表或同表儲存格／區間參照：'Sheet 2'!A1:B2 / Sheet2!A1 / $A$1:$B$2 / A1
    // 前後邊界守衛避免誤包函數名（LOG10(）或科學記號（1E5）
    // HIGH-3（覆核）：加 i 旗標支援小寫參照（用戶手打 =sum(a1:a2)）；
    // 函數名誤包仍由後視 (?<![A-Za-z0-9_]) 與前衛 (?![A-Za-z0-9_(]) 阻擋。
    seg = seg.replace(
      /(?<![A-Za-z0-9_])(?:('(?:[^']|'')+'|[A-Za-z0-9_\u4e00-\u9fff-]+)!)?(\$?[A-Z]{1,3}\$?[0-9]+)(?::(\$?[A-Z]{1,3}\$?[0-9]+))?(?![A-Za-z0-9_(])/gi,
      (m, sh, a, b) => {
        const prefix = sh ? `${sh}.` : '.';
        return b ? `[${prefix}${a}:.${b}]` : `[${prefix}${a}]`;
      },
    );
    parts[i] = seg;
  }
  return `of:${parts.join('')}`;
}

export async function importOdsBytes(bytes) {
  const entries = await readZipEntries(bytes);
  const contentBuf = entries.get('content.xml');
  if (!contentBuf) throw new Error('非有效的 ODS 試算表檔案（缺少 content.xml）。');
  const xml = new TextDecoder('utf-8').decode(contentBuf);
  const sheets = [];

  const tableRe = /<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g;
  let tm;
  while ((tm = tableRe.exec(xml)) !== null) {
    const nameM = tm[1].match(/table:name="([^"]+)"/);
    const name = nameM ? unescXmlText(nameM[1]) : `工作表${sheets.length + 1}`;
    const cells = new Map();
    let r = 0;
    // H4：保留表內空白間隔列座標，延遲推進 r（尾端百萬空列不耗記憶體，表內空列零位移）
    let pendingEmptyRows = 0;

    const rowRe = /<table:table-row\b([^>]*)>([\s\S]*?)<\/table:table-row>/g;
    let rm;
    while ((rm = rowRe.exec(tm[2])) !== null) {
      const rRepM = rm[1].match(/table:number-rows-repeated="(\d+)"/);
      const rawRRep = rRepM ? Math.max(1, Number(rRepM[1])) : 1;
      const cellRe = /<table:(?:table-cell|covered-table-cell)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:table-cell|covered-table-cell)>)/g;
      const rowParsed = [];
      let cm;
      while ((cm = cellRe.exec(rm[2])) !== null) {
        const attrs = cm[1] || '';
        const body = cm[2] || '';
        const cRepM = attrs.match(/table:number-columns-repeated="(\d+)"/);
        const rawCRep = cRepM ? Math.max(1, Number(cRepM[1])) : 1;
        const formulaM = attrs.match(/table:formula="([^"]+)"/);
        const valM = attrs.match(/office:value="([^"]+)"/);
        const valTypeM = attrs.match(/office:value-type="([^"]+)"/);
        let raw = '';
        if (formulaM) {
          raw = openFormulaToA1(formulaM[1]);
        } else if (valM && (valTypeM?.[1] === 'float' || valTypeM?.[1] === 'currency' || valTypeM?.[1] === 'percentage')) {
          raw = valM[1];
        } else if (body) {
          const ps = [...body.matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)].map((m) => unescXmlText(m[1].replace(/<[^>]+>/g, '')));
          raw = ps.join('\n');
        }
        rowParsed.push({ raw, cRep: raw !== '' ? Math.min(rawCRep, 1000) : rawCRep });
      }
      const hasAny = rowParsed.some((x) => x.raw !== '');
      if (!hasAny) {
        // 累積空白列數，若後續還有資料列則精準推進座標；若在表尾則自然忽略
        pendingEmptyRows += rawRRep;
        continue;
      }
      r += pendingEmptyRows;
      pendingEmptyRows = 0;
      const repeatCount = Math.min(rawRRep, 1000);
      for (let rr = 0; rr < repeatCount; rr++) {
        r++;
        let c = 0;
        for (const item of rowParsed) {
          if (item.raw !== '') {
            for (let cc = 0; cc < item.cRep; cc++) {
              c++;
              cells.set(cellKey(r, c), { raw: item.raw, style: {} });
            }
          } else {
            c += item.cRep;
          }
        }
      }
    }
    sheets.push({ name, cells, colWidths: new Map(), rowHeights: new Map(), merges: [] });
  }
  if (sheets.length === 0) {
    sheets.push({ name: '工作表1', cells: new Map(), colWidths: new Map(), rowHeights: new Map(), merges: [] });
  }
  return { sheets };
}

export function exportOdsBytes(core) {
  const mime = 'application/vnd.oasis.opendocument.spreadsheet';
  const manifestXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
    `<manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/>` +
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
    '</manifest:manifest>';

  const tablesXml = core.sheets.map((sheet, sIdx) => {
    let maxR = 0, maxC = 0;
    for (const key of sheet.cells.keys()) {
      const [r, c] = key.split(',').map(Number);
      if (r > maxR) maxR = r;
      if (c > maxC) maxC = c;
    }
    const rowsXml = [];
    for (let r = 1; r <= Math.max(1, maxR); r++) {
      const cellsXml = [];
      for (let c = 1; c <= Math.max(1, maxC); c++) {
        const raw = sheet.cells.get(cellKey(r, c))?.raw ?? '';
        const ev = core.getEvaluatedValue(sIdx, r, c);
        if (raw === '') {
          cellsXml.push('<table:table-cell/>');
        } else if (raw.startsWith('=')) {
          const disp = valToDisplay(ev);
          const ofFormula = a1ToOpenFormula(raw);
          const numAttr = ev && ev.kind === 'number'
            ? ` office:value-type="float" office:value="${ev.value}"`
            : ' office:value-type="string"';
          cellsXml.push(`<table:table-cell table:formula="${escXmlAttr(ofFormula)}"${numAttr}><text:p>${escXmlAttr(disp)}</text:p></table:table-cell>`);
        } else if (ev && ev.kind === 'number') {
          cellsXml.push(`<table:table-cell office:value-type="float" office:value="${ev.value}"><text:p>${escXmlAttr(String(ev.value))}</text:p></table:table-cell>`);
        } else {
          cellsXml.push(`<table:table-cell office:value-type="string"><text:p>${escXmlAttr(raw)}</text:p></table:table-cell>`);
        }
      }
      rowsXml.push(`<table:table-row>${cellsXml.join('')}</table:table-row>`);
    }
    return `<table:table table:name="${escXmlAttr(sheet.name)}">${rowsXml.join('')}</table:table>`;
  }).join('');

  const contentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
    'xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" office:version="1.2">' +
    `<office:body><office:spreadsheet>${tablesXml}</office:spreadsheet></office:body>` +
    '</office:document-content>';

  return writeZipStore([
    ['mimetype', mime],
    ['META-INF/manifest.xml', manifestXml],
    ['content.xml', contentXml],
  ]);
}

export async function importSheetFileBytes(bytes, fileName = 'workbook.xlsx') {
  const cleanName = normalizeSheetFileName(fileName);
  const ext = cleanName.split('.').pop().toLowerCase();
  const baseName = (cleanName || '工作表1').replace(/\.[^.]+$/, '') || '工作表1';
  if (ext === 'xlsx') return importXlsxBytes(bytes);
  if (ext === 'ods') return importOdsBytes(bytes);
  if (ext === 'csv') return importCsvText(new TextDecoder('utf-8').decode(bytes), baseName);
  if (ext === 'tsv') return importTsvText(new TextDecoder('utf-8').decode(bytes), baseName);
  if (ext === 'json') return importJsonText(new TextDecoder('utf-8').decode(bytes), baseName);
  if (ext === 'html' || ext === 'htm') return importHtmlTableText(new TextDecoder('utf-8').decode(bytes), baseName);
  if (ext === 'xls') {
    // 實務上大量銀行／ERP 匯出之 .xls 為 HTML Table 或 Excel 2003 XML SpreadsheetML
    const isOle2 = bytes.length >= 8 && bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0;
    if (isOle2) {
      throw new Error('此 .xls 為舊版二進位 BIFF8 格式，目前僅支援 HTML/XML 型 .xls，請先另存為 .xlsx、.ods 或 .csv。');
    }
    return importHtmlTableText(new TextDecoder('utf-8').decode(bytes), baseName);
  }
  throw new Error(`不支援的試算表格式：.${ext}`);
}
