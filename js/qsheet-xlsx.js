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

async function inflateRaw(compressed) {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      writer.write(compressed);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // Node 18 等舊執行期 DecompressionStream 尚未支援 deflate-raw → 退回 node:zlib
    }
  }
  const zlib = await import('node:zlib');
  return new Uint8Array(zlib.inflateRawSync(compressed));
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
  const cdCount = dv.getUint16(eocd + 10, true);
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
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const slice = u8.subarray(dataStart, dataStart + compSize);
    if (method === 0) entries.set(name, slice);
    else if (method === 8) entries.set(name, await inflateRaw(slice));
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
