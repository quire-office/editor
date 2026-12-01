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

function parseWorksheetXml(xml, sst) {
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

    if (raw !== '') {
      cells.set(cellKey(pos.row, pos.col), { raw, style: {} });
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

  const sheets = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  let sm;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    const name = getAttr(sm[1], 'name') || `工作表${sheets.length + 1}`;
    const rid = getAttr(sm[1], 'id');
    const part = rid ? relsMap.get(rid) : null;
    if (part && entries.has(part)) {
      const parsed = parseWorksheetXml(dec.decode(entries.get(part)), sst);
      sheets.push({ name, ...parsed });
    }
  }
  if (sheets.length === 0) {
    sheets.push({ name: '工作表1', cells: new Map(), colWidths: new Map(), rowHeights: new Map(), merges: [] });
  }
  return { sheets };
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
  const fonts = [{ bold: false, italic: false, underline: false, color: null, size: 11 }];
  const fills = [{ bg: null }, { bg: 'gray125' }];
  const xfs = [{ fontId: 0, fillId: 0, align: null, numFmtId: 0 }];
  const xfKeyMap = new Map([['0|0||0', 0]]);
  const numFmtMap = { general: 0, number: 4, currency: 44, percent: 10, int: 3 };

  const getStyleIdx = (st) => {
    if (!st) return 0;
    let fontId = 0;
    if (st.bold || st.italic || st.underline || st.color || (st.fontSize && st.fontSize !== 11)) {
      fontId = fonts.length;
      fonts.push({
        bold: !!st.bold, italic: !!st.italic, underline: !!st.underline,
        color: st.color ? st.color.replace('#', '').toUpperCase() : null,
        size: st.fontSize || 11,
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
    `<font>${f.bold ? '<b/>' : ''}${f.italic ? '<i/>' : ''}${f.underline ? '<u/>' : ''}<sz val="${f.size}"/>${f.color ? `<color rgb="FF${f.color}"/>` : ''}<name val="Calibri"/></font>`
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
        if (v && v.type === 'number') row.push(v.value);
        else if (v && v.type === 'boolean') row.push(v.value);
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
          const numAttr = ev && ev.type === 'number'
            ? ` office:value-type="float" office:value="${ev.value}"`
            : ' office:value-type="string"';
          cellsXml.push(`<table:table-cell table:formula="${escXmlAttr(ofFormula)}"${numAttr}><text:p>${escXmlAttr(disp)}</text:p></table:table-cell>`);
        } else if (ev && ev.type === 'number') {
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
