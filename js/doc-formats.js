/**
 * doc-formats.js — Quire 文件多格式匯入／另存新檔轉換模組（零外部依賴、純本機執行）
 *
 * 支援匯入（轉為標準 A4 DOCX 供 Quire WASM 引擎排版與編輯）：
 * - .doc  (Word 97–2003 OLE2/CFB 二進位格式，含 FIB + PlcPcd Piece Table 解析，並相容偽裝 .doc 之 RTF/HTML)
 * - .rtf  (Rich Text Format，支援 \uN Unicode 中日韓字元與粗斜體)
 * - .txt  (純文字，支援 UTF-8 / UTF-16LE / UTF-16BE BOM)
 * - .md   (Markdown，支援 H1–H3 標題、粗斜體與項目清單)
 * - .html / .htm (網頁文件，萃取標題與段落)
 *
 * 支援匯出（另存新檔）：
 * - .docx (走 Quire WASM 原生無損 save_docx_bytes)
 * - .txt  (UTF-8 純文字)
 * - .md   (Markdown 文件)
 * - .html (獨立可離線開啟之樣式化 HTML5)
 * - .rtf  (標準 RTF 1.x，含 \uN? Unicode 編碼相容 Word / LibreOffice)
 */

const TEXT_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF16LE_DECODER = new TextDecoder('utf-16le', { fatal: false });
const LATIN1_DECODER = new TextDecoder('windows-1252', { fatal: false });

export const WORD_IMPORT_EXT_RE = /\.(docx|doc|odt|rtf|txt|md|markdown|html|htm)$/i;
export const WORD_CONVERT_EXT_RE = /\.(doc|rtf|txt|md|markdown|html|htm)$/i;
export const WORD_OPEN_ACCEPT = '.docx,.doc,.odt,.rtf,.txt,.md,.markdown,.html,.htm';

/**
 * 檔名首尾正規化（與 vendor/renderer.js normalizeFileName 同口徑，零 import）：
 * 去除首尾空白與行動端檔案 App 常附帶之零寬／雙向／BOM 不可見字元。
 */
export function normalizeImportFileName(fileName) {
  const raw = String(fileName || '');
  const strip =
    ' \\t\\n\\r\\f\\v\\u00a0\\u1680\\u2000-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u205f\\u2060-\\u2069\\u3000\\ufeff';
  return raw.replace(new RegExp(`^[${strip}]+|[${strip}]+$`, 'g'), '');
}

// ---------------------------------------------------------------------------
// 1. 零依賴 ZIP (Store) 與標準 DOCX 建構器
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export function buildStoreZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = TEXT_ENCODER.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : TEXT_ENCODER.encode(String(entry.data || ''));
    const crc = crc32(data);
    const size = data.length;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034B50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true);      // Store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);
    locals.push(lh, data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014B50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centrals.push(ch);

    offset += lh.length + data.length;
  }

  let cdSize = 0;
  for (const c of centrals) cdSize += c.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054B50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const part of locals) { out.set(part, pos); pos += part.length; }
  for (const part of centrals) { out.set(part, pos); pos += part.length; }
  out.set(eocd, pos);
  return out;
}

function xmlEsc(str) {
  return String(str || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '</Types>';

const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

const DOC_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>';

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="185ABD"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="30"/><w:color w:val="1F4E79"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="2F5496"/></w:rPr></w:style>' +
  '</w:styles>';

/**
 * 由結構化段落陣列建構標準 A4 DOCX 位元組
 * @param {Array<string|{style?:string, runs?:Array<{text:string,bold?:boolean,italic?:boolean}>, text?:string}>} paragraphs
 */
export function buildDocxFromParagraphs(paragraphs) {
  const list = Array.isArray(paragraphs) && paragraphs.length > 0 ? paragraphs : [{ text: '' }];
  const bodyParts = [];

  for (const item of list) {
    const p = typeof item === 'string' ? { text: item } : (item || { text: '' });
    const pPr = p.style ? `<w:pPr><w:pStyle w:val="${xmlEsc(p.style)}"/></w:pPr>` : '';
    const runs = Array.isArray(p.runs) && p.runs.length > 0
      ? p.runs
      : [{ text: p.text || '' }];
    const runsXml = runs.map((r) => {
      const rPrParts = [];
      if (r.bold) rPrParts.push('<w:b/>');
      if (r.italic) rPrParts.push('<w:i/>');
      const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
      return `<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(r.text || '')}</w:t></w:r>`;
    }).join('');
    bodyParts.push(`<w:p>${pPr}${runsXml}</w:p>`);
  }

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body>' +
    bodyParts.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';

  return buildStoreZip([
    { name: '[Content_Types].xml', data: CONTENT_TYPES_XML },
    { name: '_rels/.rels', data: ROOT_RELS_XML },
    { name: 'word/_rels/document.xml.rels', data: DOC_RELS_XML },
    { name: 'word/styles.xml', data: STYLES_XML },
    { name: 'word/document.xml', data: documentXml },
  ]);
}

export function buildBlankDocxBytes() {
  return buildDocxFromParagraphs([{ text: '' }]);
}

// ---------------------------------------------------------------------------
// 2. 舊版 Word 97–2003 (.doc) OLE2 / CFB + FIB + Piece Table 解析器
// ---------------------------------------------------------------------------

const ENDOFCHAIN = 0xFFFFFFFE;
const FREESECT = 0xFFFFFFFF;
const FATSECT = 0xFFFFFFFD;
const DIFSECT = 0xFFFFFFFC;

function isOle2(bytes) {
  return bytes && bytes.length >= 512 &&
    bytes[0] === 0xD0 && bytes[1] === 0xCF && bytes[2] === 0x11 && bytes[3] === 0xE0 &&
    bytes[4] === 0xA1 && bytes[5] === 0xB1 && bytes[6] === 0x1A && bytes[7] === 0xE1;
}

const MAX_OLE2_CHAIN_STEPS = 1 << 20;

function parseOle2Streams(bytes) {
  if (!isOle2(bytes)) {
    throw new Error('不是合法的 OLE2 檔案（缺少標準複合檔案標頭或長度不足 512 位元組）。');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = dv.getUint16(30, true);
  const miniSectorShift = dv.getUint16(32, true);
  // 合法扇區大小：MS-CFB 支援 1<<7..1<<16（標準 v3=512、v4=4096）；
  // 迷你扇區標準為 1<<6=64（允許 1<<4..sectorShift，不得大於主扇區）。
  if (sectorShift < 7 || sectorShift > 16) {
    throw new Error(`不是合法的 OLE2 檔案（無效的扇區位移 sectorShift=${sectorShift}）。`);
  }
  if (miniSectorShift < 4 || miniSectorShift > sectorShift || miniSectorShift > 16) {
    throw new Error(`不是合法的 OLE2 檔案（無效的迷你扇區位移 miniSectorShift=${miniSectorShift}）。`);
  }
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstDirSector = dv.getUint32(48, true);
  const rawMiniCutoff = dv.getUint32(56, true) || 4096;
  // MS-CFB v3 標準 miniCutoff=4096（大於 512 扇區）；鉗制於 <= Math.max(sectorSize, 4096) 且 <= bytes.length 防 DoS
  const miniCutoff = Math.min(rawMiniCutoff, Math.max(sectorSize, 4096), bytes.length);
  const firstMiniFatSector = dv.getUint32(60, true);
  const firstDifatSector = dv.getUint32(68, true);
  const numDifatSectors = dv.getUint32(72, true);
  const maxSectorIndex = Math.ceil(bytes.length / sectorSize);

  const sectorOffset = (sec) => (sec + 1) * sectorSize;
  const readSector = (sec) => {
    if (!Number.isInteger(sec) || sec < 0 || sec >= maxSectorIndex) return null;
    const off = sectorOffset(sec);
    if (off < 0 || off >= bytes.length) return null;
    const end = Math.min(off + sectorSize, bytes.length);
    return bytes.subarray(off, end);
  };

  // 1. Collect FAT sector indices from header DIFAT (109 entries) + chained DIFAT sectors
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const s = dv.getUint32(76 + i * 4, true);
    if (s !== FREESECT && s !== ENDOFCHAIN && s !== FATSECT && s !== DIFSECT) {
      if (s >= maxSectorIndex) {
        throw new Error(`OLE2 標頭 DIFAT 指向越界扇區 (${s})。`);
      }
      fatSectors.push(s);
    }
  }
  let difSec = firstDifatSector;
  let difSteps = 0;
  const difVisited = new Set();
  const entriesPerSec = (sectorSize / 4) - 1;
  const maxDifatSteps = Math.min(numDifatSectors + 4, maxSectorIndex + 1, MAX_OLE2_CHAIN_STEPS);
  while (difSec !== ENDOFCHAIN && difSec !== FREESECT) {
    if (difSteps >= MAX_OLE2_CHAIN_STEPS || difSteps >= maxDifatSteps || difVisited.has(difSec)) {
      throw new Error('OLE2 DIFAT 扇區鏈異常（偵測到循環或超出上限）。');
    }
    if (difSec >= maxSectorIndex) {
      throw new Error(`OLE2 DIFAT 扇區索引越界 (${difSec})。`);
    }
    difVisited.add(difSec);
    difSteps++;
    const buf = readSector(difSec);
    if (!buf || buf.length < sectorSize) {
      throw new Error(`OLE2 DIFAT 扇區 ${difSec} 截斷或無法讀取。`);
    }
    const sdv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < entriesPerSec; i++) {
      const s = sdv.getUint32(i * 4, true);
      if (s !== FREESECT && s !== ENDOFCHAIN && s !== FATSECT && s !== DIFSECT) {
        if (s >= maxSectorIndex) {
          throw new Error(`OLE2 DIFAT 指向越界 FAT 扇區 (${s})。`);
        }
        fatSectors.push(s);
        if (fatSectors.length > MAX_OLE2_CHAIN_STEPS) {
          throw new Error('OLE2 FAT 扇區數量超出安全上限。');
        }
      }
    }
    difSec = sdv.getUint32(entriesPerSec * 4, true);
  }

  // 2. Build FAT table（缺扇區直接報錯，不靜默略過以免後續索引位移）
  const fat = [];
  for (const fs of fatSectors) {
    const buf = readSector(fs);
    if (!buf || buf.length < 4) {
      throw new Error(`OLE2 FAT 扇區 ${fs} 無法讀取或檔案截斷。`);
    }
    const sdv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const count = Math.floor(buf.length / 4);
    for (let i = 0; i < count; i++) {
      fat.push(sdv.getUint32(i * 4, true));
      if (fat.length > MAX_OLE2_CHAIN_STEPS) {
        throw new Error('OLE2 FAT 條目數超出安全上限。');
      }
    }
  }

  const readChain = (startSec, maxLen = Infinity) => {
    const chunks = [];
    let total = 0;
    let cur = startSec;
    let steps = 0;
    const visited = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && total < maxLen) {
      if (cur >= fat.length || cur >= maxSectorIndex) {
        throw new Error(`OLE2 扇區鏈索引越界 (${cur})。`);
      }
      if (visited.has(cur) || steps >= MAX_OLE2_CHAIN_STEPS) {
        throw new Error('OLE2 扇區鏈異常（偵測到循環或步數超限）。');
      }
      visited.add(cur);
      steps++;
      const secBuf = readSector(cur);
      if (!secBuf) break;
      chunks.push(secBuf);
      total += secBuf.length;
      cur = fat[cur];
    }
    const outLen = Number.isFinite(maxLen) ? Math.min(total, maxLen) : total;
    const out = new Uint8Array(outLen);
    let pos = 0;
    for (const c of chunks) {
      const take = Math.min(c.length, outLen - pos);
      if (take <= 0) break;
      out.set(c.subarray(0, take), pos);
      pos += take;
    }
    return out;
  };

  // 3. Parse Directory entries（檢查 size 不得超過檔案總長）
  if (firstDirSector === ENDOFCHAIN || firstDirSector === FREESECT || firstDirSector >= fat.length) {
    throw new Error('OLE2 目錄起始扇區無效。');
  }
  const dirBytes = readChain(firstDirSector, bytes.length);
  const entries = [];
  for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
    const edv = new DataView(dirBytes.buffer, dirBytes.byteOffset + off, 128);
    const nameLen = edv.getUint16(64, true);
    const objType = dirBytes[off + 66];
    if (objType === 0 || nameLen < 2 || nameLen > 64) continue;
    const rawName = dirBytes.subarray(off, off + Math.max(0, nameLen - 2));
    const name = UTF16LE_DECODER.decode(rawName);
    const startSec = edv.getUint32(116, true);
    const size = edv.getUint32(120, true);
    if ((objType === 2 || objType === 5) && size > bytes.length) {
      throw new Error(`OLE2 目錄項「${name}」宣告大小 (${size}) 超出檔案長度 (${bytes.length})。`);
    }
    entries.push({ name, objType, startSec, size });
  }

  // 4. Mini-stream & MiniFAT
  const root = entries.find((e) => e.objType === 5);
  const miniStream = root && root.size > 0 ? readChain(root.startSec, root.size) : new Uint8Array(0);
  const miniFatBytes = (firstMiniFatSector !== ENDOFCHAIN && firstMiniFatSector !== FREESECT)
    ? readChain(firstMiniFatSector, bytes.length)
    : new Uint8Array(0);
  const miniFat = [];
  if (miniFatBytes.length >= 4) {
    const mdv = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
    for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(mdv.getUint32(i, true));
  }

  const readMiniChain = (startSec, size) => {
    const safeSize = Math.min(size, miniStream.length);
    const out = new Uint8Array(safeSize);
    let pos = 0;
    let cur = startSec;
    let steps = 0;
    const visited = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && pos < safeSize) {
      if (cur >= miniFat.length) {
        throw new Error(`OLE2 迷你扇區鏈索引越界 (${cur})。`);
      }
      if (visited.has(cur) || steps >= MAX_OLE2_CHAIN_STEPS) {
        throw new Error('OLE2 迷你扇區鏈異常（偵測到循環或步數超限）。');
      }
      visited.add(cur);
      steps++;
      const off = cur * miniSectorSize;
      if (off < 0 || off >= miniStream.length) break;
      const take = Math.min(miniSectorSize, safeSize - pos, miniStream.length - off);
      out.set(miniStream.subarray(off, off + take), pos);
      pos += take;
      cur = miniFat[cur];
    }
    return out.subarray(0, pos);
  };

  // C6：同名流保留第一個（根目錄順序優先，防 ObjectPool 內嵌 OLE 物件覆蓋主文件流）
  const streams = new Map();
  for (const e of entries) {
    if (e.objType !== 2) continue;
    if (streams.has(e.name)) continue;
    const data = e.size < miniCutoff && miniStream.length > 0
      ? readMiniChain(e.startSec, e.size)
      : readChain(e.startSec, e.size);
    streams.set(e.name, data);
  }
  return streams;
}

function stripWordControlText(rawText) {
  // 移除 Word 欄位控制字元（0x13 欄位起 / 0x14 欄位分隔 / 0x15 欄位迄），保留欄位顯示結果
  const parts = [];
  let depth = 0;
  const inResult = [];
  for (let i = 0; i < rawText.length; i++) {
    const code = rawText.charCodeAt(i);
    if (code === 0x13) {
      depth++;
      inResult.push(false);
    } else if (code === 0x14) {
      if (inResult.length > 0) inResult[inResult.length - 1] = true;
    } else if (code === 0x15) {
      if (depth > 0) depth--;
      if (inResult.length > 0) inResult.pop();
    } else if (depth === 0 || inResult.every(Boolean)) {
      if (code === 0x07) {
        // Word 表格：連續 0x07 0x07 為列尾（換段），單一 0x07 為格尾（Tab）
        if (i + 1 < rawText.length && rawText.charCodeAt(i + 1) === 0x07) {
          parts.push('\r');
          i++;
        } else {
          parts.push('\t');
        }
      } else if (code === 0x0B || code === 0x0C) {
        parts.push('\r');
      } else if (code === 0x01 || code === 0x08 || code === 0x02 || code === 0x05) {
        // 內嵌圖／註腳參考佔位字元
      } else if (code >= 0x20 || code === 0x0D || code === 0x09) {
        parts.push(rawText[i]);
      }
    }
  }
  return parts.join('');
}

export function parseLegacyDocToParagraphs(bytes) {
  if (!bytes || bytes.length === 0) {
    throw new Error('檔案內容為空，無法解析 .doc。');
  }
  // 先檢查偽裝副檔名的 RTF / HTML
  const headText = UTF8_DECODER.decode(bytes.subarray(0, Math.min(bytes.length, 256))).trimStart();
  if (headText.startsWith('{\\rtf')) {
    return parseRtfToParagraphs(UTF8_DECODER.decode(bytes));
  }
  if (/^(<!doctype\s+html|<html|<meta|<body|<p\b)/i.test(headText)) {
    return parseHtmlToParagraphs(UTF8_DECODER.decode(bytes));
  }

  if (!isOle2(bytes)) {
    throw new Error('不是合法的 OLE2 檔案：非有效的 Word 97–2003 (.doc) 複合檔案格式。');
  }

  const streams = parseOle2Streams(bytes);
  const wordDoc = streams.get('WordDocument');
  if (!wordDoc || wordDoc.length < 0x1B0) {
    throw new Error('此 OLE2 檔案缺少 WordDocument 資料流或標頭截斷，非標準 .doc 文件。');
  }

  const wdv = new DataView(wordDoc.buffer, wordDoc.byteOffset, wordDoc.byteLength);
  const wIdent = wdv.getUint16(0, true);
  if (wIdent !== 0xA5EC && wIdent !== 0xA5DC && wIdent !== 0xA5DB) {
    throw new Error(`不支援的 Word 二進位標記 (0x${wIdent.toString(16)})。`);
  }

  const nFib = wdv.getUint16(2, true);
  const flags = wdv.getUint16(10, true);
  const fEncrypted = (flags & 0x0100) !== 0;
  if (fEncrypted) {
    throw new Error('此 .doc 文件已加密（受密碼保護），目前不支援開啟加密檔案。');
  }

  if (nFib < 0x00C1) {
    throw new Error('此 .doc 為過舊之 Word 6.0／95 二進位格式（缺少 Unicode Piece Table），為避免亂碼已拒絕開啟，請先於 Word／LibreOffice 另存為 .docx。');
  }

  const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table';
  const tableStream = streams.get(tableName) || streams.get('1Table') || streams.get('0Table');
  if (!tableStream || tableStream.length === 0) {
    throw new Error(`此 .doc 缺少必要資料流（${tableName}），無法解析正文。`);
  }

  const ccpText = wdv.getUint32(0x004C, true);
  const fcClx = wdv.getUint32(0x01A2, true);
  const lcbClx = wdv.getUint32(0x01A6, true);
  if (lcbClx === 0 || fcClx + lcbClx > tableStream.length) {
    throw new Error('此 .doc 的 Clx／Piece Table 範圍無效或超出資料流長度，無法安全解析正文。');
  }

  let pos = fcClx;
  const end = fcClx + lcbClx;
  const tdv = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);

  // 跳過前置 Prc (0x01) 區塊，定位 Pcdt (0x02)
  let prcGuard = 0;
  while (pos < end && tableStream[pos] === 0x01) {
    if (pos + 3 > end || prcGuard++ > 65536) {
      throw new Error('此 .doc 的 Clx Prc 區塊損毀。');
    }
    const cbGrpprl = tdv.getInt16(pos + 1, true);
    if (cbGrpprl < 0 || pos + 3 + cbGrpprl > end) {
      throw new Error('此 .doc 的 Clx Prc 長度越界。');
    }
    pos += 3 + cbGrpprl;
  }

  if (pos + 5 > end || tableStream[pos] !== 0x02) {
    throw new Error('此 .doc 缺少有效的 Pcdt (Piece Table) 區塊，無法解析正文。');
  }

  const lcbPcdt = tdv.getUint32(pos + 1, true);
  const pcdStart = pos + 5;
  if (lcbPcdt < 16 || (lcbPcdt - 4) % 12 !== 0 || pcdStart + lcbPcdt > end) {
    throw new Error(`此 .doc 的 PlcPcd 長度不合法 (lcbPcdt=${lcbPcdt})。`);
  }

  // n pieces => (n+1)*4 bytes of CPs + n*8 bytes of PCDs = 12*n + 4
  const n = (lcbPcdt - 4) / 12;
  const cpArr = new Array(n + 1);
  for (let i = 0; i <= n; i++) {
    cpArr[i] = tdv.getUint32(pcdStart + i * 4, true);
    if (i > 0 && cpArr[i] < cpArr[i - 1]) {
      throw new Error(`此 .doc 的 Piece Table cp 陣列非單調遞增（index=${i}），檔案結構受損。`);
    }
  }

  const pcdBase = pcdStart + (n + 1) * 4;
  const pieces = [];
  let collected = 0;

  for (let i = 0; i < n; i++) {
    const cpStart = cpArr[i];
    const cpEnd = cpArr[i + 1];
    if (cpEnd <= cpStart) continue;
    // 只收正文範圍（ccpText 之後為頁首／註腳／文字框）
    if (ccpText > 0 && cpStart >= ccpText) break;
    const charCount = ccpText > 0 ? Math.min(cpEnd, ccpText) - cpStart : (cpEnd - cpStart);
    if (charCount <= 0) continue;

    const rawFc = tdv.getUint32(pcdBase + i * 8 + 2, true);
    const isCompressed = (rawFc & 0x40000000) !== 0;
    // MS-DOC §2.9.73：僅 bits 0..29 為有效 fc（bit 30=fCompressed、bit 31=保留位必須遮罩）
    const fcVal = rawFc & 0x3FFFFFFF;
    if (isCompressed) {
      const byteOff = fcVal >>> 1;
      if (byteOff >= wordDoc.length) {
        throw new Error(`此 .doc 的壓縮 Piece 偏移越界 (fc=${byteOff} >= ${wordDoc.length})。`);
      }
      const slice = wordDoc.subarray(byteOff, Math.min(wordDoc.length, byteOff + charCount));
      pieces.push(LATIN1_DECODER.decode(slice));
      collected += charCount;
    } else {
      const byteOff = fcVal;
      if (byteOff >= wordDoc.length) {
        throw new Error(`此 .doc 的 Unicode Piece 偏移越界 (fc=${byteOff} >= ${wordDoc.length})。`);
      }
      const slice = wordDoc.subarray(byteOff, Math.min(wordDoc.length, byteOff + charCount * 2));
      pieces.push(UTF16LE_DECODER.decode(slice));
      collected += charCount;
    }
    if (ccpText > 0 && collected >= ccpText) break;
  }

  const fullText = pieces.join('');
  const cleaned = stripWordControlText(fullText);
  const lines = cleaned.split(/\r\n|\r|\n/);
  // 移除尾端多餘空白段，至少保留一段
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => ({ text: line }));
}

// ---------------------------------------------------------------------------
// 3. RTF / TXT / Markdown / HTML 匯入解析器
// ---------------------------------------------------------------------------

const RTF_SKIP_DESTS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'datafield',
  'fldinst', 'header', 'footer', 'headerl', 'headerr', 'headerf', 'footerl',
  'footerr', 'footerf', 'listtable', 'listoverridetable', 'revtbl', 'rsidtbl',
  'generator', 'themedata', 'colorschememapping', 'latentstyles', 'datastore',
]);

const RTF_CODEPAGE_MAP = {
  950: 'big5',
  936: 'gbk',
  932: 'shift-jis',
  949: 'euc-kr',
  65001: 'utf-8',
  1252: 'windows-1252',
};

const RTF_DECODER_CACHE = new Map();

function getRtfCodePageDecoder(codePage) {
  const label = RTF_CODEPAGE_MAP[codePage] || 'windows-1252';
  if (RTF_DECODER_CACHE.has(label)) return RTF_DECODER_CACHE.get(label);
  let dec = LATIN1_DECODER;
  try {
    dec = new TextDecoder(label, { fatal: false });
  } catch {
    // 執行環境若未內建該字碼表（極少數瘦身 ICU），誠實退回 windows-1252
    dec = LATIN1_DECODER;
  }
  RTF_DECODER_CACHE.set(label, dec);
  return dec;
}

function isAsciiAlpha(code) {
  return (code >= 0x41 && code <= 0x5A) || (code >= 0x61 && code <= 0x7A);
}

function isAsciiDigit(code) {
  return code >= 0x30 && code <= 0x39;
}

function parseHexByte(s, pos) {
  if (pos + 2 > s.length) return -1;
  const h1 = s.charCodeAt(pos);
  const h2 = s.charCodeAt(pos + 1);
  const v1 = h1 >= 48 && h1 <= 57 ? h1 - 48 : h1 >= 65 && h1 <= 70 ? h1 - 55 : h1 >= 97 && h1 <= 102 ? h1 - 87 : -1;
  const v2 = h2 >= 48 && h2 <= 57 ? h2 - 48 : h2 >= 65 && h2 <= 70 ? h2 - 55 : h2 >= 97 && h2 <= 102 ? h2 - 87 : -1;
  return v1 >= 0 && v2 >= 0 ? (v1 << 4) | v2 : -1;
}

export function parseRtfToParagraphs(rtfText) {
  const s = String(rtfText || '');
  const paragraphs = [];
  let curRuns = [];
  const textChunks = [];
  let hexBytes = [];
  let bold = false;
  let italic = false;
  let ucCount = 1;
  let codePage = 1252;
  const stack = [];
  let skipDepth = 0;

  const flushHex = () => {
    if (hexBytes.length === 0) return;
    const dec = getRtfCodePageDecoder(codePage);
    textChunks.push(dec.decode(new Uint8Array(hexBytes)));
    hexBytes = [];
  };
  const flushRun = () => {
    flushHex();
    if (textChunks.length > 0) {
      curRuns.push({ text: textChunks.join(''), bold, italic });
      textChunks.length = 0;
    }
  };
  const flushPara = () => {
    flushRun();
    paragraphs.push(curRuns.length ? { runs: curRuns } : { text: '' });
    curRuns = [];
  };

  let i = 0;
  const len = s.length;
  while (i < len) {
    const ch = s[i];
    if (ch === '{') {
      flushRun();
      stack.push({ bold, italic, ucCount });
      if (skipDepth > 0) skipDepth++;
      i++;
    } else if (ch === '}') {
      flushRun();
      const prev = stack.pop();
      if (skipDepth > 0) skipDepth--;
      if (prev) {
        bold = prev.bold;
        italic = prev.italic;
        ucCount = prev.ucCount;
      }
      i++;
    } else if (ch === '\\') {
      i++;
      if (i >= len) break;
      const next = s[i];
      if (next === "'") {
        const b = parseHexByte(s, i + 1);
        if (b >= 0) {
          if (skipDepth === 0) hexBytes.push(b);
          i += 3;
        } else {
          i++;
        }
      } else {
        flushHex();
        if (next === '\\' || next === '{' || next === '}') {
          if (skipDepth === 0) textChunks.push(next);
          i++;
        } else if (next === '*') {
          if (skipDepth === 0) skipDepth = 1;
          i++;
        } else if (next === '~') {
          if (skipDepth === 0) textChunks.push(' ');
          i++;
        } else if (next === '-' || next === '_') {
          if (skipDepth === 0) textChunks.push('-');
          i++;
        } else if (next === '\r' || next === '\n') {
          // RTF 規格：反斜線緊接 CR/LF 等同 \par
          if (skipDepth === 0) flushPara();
          i++;
          if (next === '\r' && i < len && s[i] === '\n') i++;
        } else if (isAsciiAlpha(s.charCodeAt(i))) {
          const wStart = i;
          while (i < len && isAsciiAlpha(s.charCodeAt(i))) i++;
          const word = s.slice(wStart, i);
          let paramStr = '';
          if (i < len && (s[i] === '-' || isAsciiDigit(s.charCodeAt(i)))) {
            const pStart = i;
            i++;
            while (i < len && isAsciiDigit(s.charCodeAt(i))) i++;
            paramStr = s.slice(pStart, i);
          }
          if (i < len && s[i] === ' ') i++;
          const param = paramStr ? parseInt(paramStr, 10) : null;

          if (word === 'ansicpg' && param !== null) {
            codePage = param;
          } else if (RTF_SKIP_DESTS.has(word)) {
            if (skipDepth === 0) skipDepth = 1;
          } else if (skipDepth === 0) {
            if (word === 'par' || word === 'line' || word === 'sect' || word === 'row') {
              flushPara();
            } else if (word === 'tab' || word === 'cell') {
              textChunks.push('\t');
            } else if (word === 'b') {
              flushRun();
              bold = param !== 0;
            } else if (word === 'i') {
              flushRun();
              italic = param !== 0;
            } else if (word === 'plain') {
              flushRun();
              bold = false;
              italic = false;
            } else if (word === 'uc' && param !== null) {
              ucCount = Math.max(0, param);
            } else if (word === 'u' && param !== null) {
              if (param > 0xFFFF && param <= 0x10FFFF) {
                textChunks.push(String.fromCodePoint(param));
              } else {
                const code = param < 0 ? param + 65536 : (param & 0xFFFF);
                textChunks.push(String.fromCharCode(code));
              }
              // 跳過緊接在 \uN 後的 ucCount 個替代字元：略過 CR/LF 折行、遇控制字（如 \par）或群組界中斷
              let skipped = 0;
              while (skipped < ucCount && i < len) {
                const c = s[i];
                if (c === '\r' || c === '\n') {
                  i++;
                  continue;
                }
                if (c === '{' || c === '}') break;
                if (c === '\\') {
                  if (i + 1 >= len) break;
                  const nx = s[i + 1];
                  if (nx === "'" && parseHexByte(s, i + 2) >= 0) {
                    i += 4;
                    skipped++;
                  } else if (isAsciiAlpha(s.charCodeAt(i + 1))) {
                    // 控制字（如 \par / \u / \b）中斷替代字元跳過，保留交由外層主迴圈解析
                    break;
                  } else {
                    i += 2;
                    skipped++;
                  }
                } else {
                  i++;
                  skipped++;
                }
              }
            }
          }
        } else {
          i++;
        }
      }
    } else if (ch === '\r' || ch === '\n') {
      i++;
    } else {
      flushHex();
      const start = i;
      while (i < len) {
        const c = s[i];
        if (c === '{' || c === '}' || c === '\\' || c === '\r' || c === '\n') break;
        i++;
      }
      if (skipDepth === 0) textChunks.push(s.slice(start, i));
    }
  }

  flushRun();
  if (curRuns.length > 0 || paragraphs.length === 0) {
    paragraphs.push(curRuns.length ? { runs: curRuns } : { text: '' });
  }
  return paragraphs;
}

export function parseTxtToParagraphs(bytes) {
  let text = '';
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    text = UTF16LE_DECODER.decode(bytes.subarray(2));
  } else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    const swapped = new Uint8Array(bytes.length - 2);
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      swapped[i - 2] = bytes[i + 1];
      swapped[i - 1] = bytes[i];
    }
    text = UTF16LE_DECODER.decode(swapped);
  } else if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    text = UTF8_DECODER.decode(bytes.subarray(3));
  } else {
    text = UTF8_DECODER.decode(bytes);
  }
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').map((line) => ({ text: line }));
}

function parseMarkdownInline(line) {
  const runs = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) runs.push({ text: line.slice(last, m.index) });
    if (m[2] !== undefined) runs.push({ text: m[2], bold: true });
    else if (m[3] !== undefined) runs.push({ text: m[3], italic: true });
    else if (m[4] !== undefined) runs.push({ text: m[4] });
    last = re.lastIndex;
  }
  if (last < line.length) runs.push({ text: line.slice(last) });
  return runs.length ? runs : [{ text: line }];
}

export function parseMarkdownToParagraphs(mdText) {
  const lines = String(mdText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const out = [];
  for (const raw of lines) {
    const h = raw.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      out.push({ style: `Heading${level}`, runs: parseMarkdownInline(h[2].trim()) });
      continue;
    }
    const bullet = raw.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      out.push({ runs: [{ text: '• ' }, ...parseMarkdownInline(bullet[1])] });
      continue;
    }
    out.push({ runs: parseMarkdownInline(raw) });
  }
  return out.length ? out : [{ text: '' }];
}

const HTML_NAMED_ENTITIES = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeHtmlEntities(str) {
  // 單次掃描解碼：避免先解 &amp; 導致 &amp;lt; 二次解碼，並以 try/range 防非法碼點 RangeError
  return String(str || '').replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g, (match, hex, dec, name) => {
    if (hex !== undefined || dec !== undefined) {
      const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10FFFF) return '\uFFFD';
      try {
        return String.fromCodePoint(cp);
      } catch {
        return '\uFFFD';
      }
    }
    const mapped = HTML_NAMED_ENTITIES[name.toLowerCase()];
    return mapped !== undefined ? mapped : match;
  });
}

const HTML_BLOCK_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'div', 'li', 'tr', 'blockquote', 'pre',
  'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'ul', 'ol', 'table', 'hr',
]);

export function parseHtmlToParagraphs(htmlText) {
  // 先剝除不可執行／非正文區段與註解（支援結束標籤前含空白），全程不碰 innerHTML，零 DOM XSS 面
  const cleaned = String(htmlText || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<head\b[\s\S]*?<\/head\s*>/gi, '')
    .replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, '')
    .replace(/<template\b[\s\S]*?<\/template\s*>/gi, '');

  const out = [];
  const blockStack = []; // [{ tag, style?, prefix?, isPre? }]
  let buf = '';
  let inCellCount = 0;

  const currentCtx = () => {
    let style;
    let prefix = '';
    let isPre = false;
    for (let k = blockStack.length - 1; k >= 0; k--) {
      const ctx = blockStack[k];
      if (!style && ctx.style) style = ctx.style;
      if (!prefix && ctx.prefix) prefix = ctx.prefix;
      if (ctx.isPre) isPre = true;
    }
    return { style, prefix, isPre };
  };

  const flushBuf = (forceEmpty = false) => {
    const ctx = currentCtx();
    const raw = decodeHtmlEntities(buf);
    buf = '';
    // HIGH-2（覆核）：<br> 寫入的 \n 與 <td>/<th> 寫入的 \t 是有意義的結構字元，
    // 不得被空白歸一壓掉；先以佔位符保護，歸一再還原。
    const NL = '\u0000N\u0000', TB = '\u0000T\u0000';
    let text = ctx.isPre
      ? raw.replace(/\r\n?/g, '\n')
      : raw.replace(/\n/g, NL).replace(/\t/g, TB).replace(/[ \r\n]+/g, ' ').replace(new RegExp(NL, 'g'), '\n').replace(new RegExp(TB, 'g'), '\t').trim();
    if (!text && !forceEmpty) return;
    // 若 li 已被首段消耗，清掉前綴免重複
    if (ctx.prefix) {
      for (let k = blockStack.length - 1; k >= 0; k--) {
        if (blockStack[k].prefix) {
          blockStack[k].prefix = '';
          break;
        }
      }
    }
    const segs = text.split('\n');
    for (let sIdx = 0; sIdx < segs.length; sIdx++) {
      const line = (sIdx === 0 ? ctx.prefix : '') + segs[sIdx];
      out.push(ctx.style ? { style: ctx.style, text: line } : { text: line });
    }
  };

  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(cleaned)) !== null) {
    if (m[4] !== undefined) {
      buf += m[4];
      continue;
    }
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const isSelfClosing = /\/\s*$/.test(m[3] || '');

    if (tag === 'br') {
      buf += '\n';
      continue;
    }
    if (tag === 'td' || tag === 'th') {
      if (!isClose) {
        if (inCellCount > 0 && buf.length > 0 && !buf.endsWith('\t')) buf += '\t';
        inCellCount++;
      }
      continue;
    }
    if (!HTML_BLOCK_TAGS.has(tag)) continue;

    if (!isClose) {
      // 進入任何子塊級標籤前先沖出前一段殘留文字（確保 div/p/h1-6/li 混排不壓扁）
      flushBuf(false);
      if (tag === 'tr') inCellCount = 0;
      if (!isSelfClosing && tag !== 'hr') {
        let style;
        if (tag === 'h1') style = 'Heading1';
        else if (tag === 'h2') style = 'Heading2';
        else if (tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') style = 'Heading3';
        blockStack.push({
          tag,
          style,
          prefix: tag === 'li' ? '• ' : '',
          isPre: tag === 'pre',
        });
      }
    } else {
      flushBuf(false);
      if (tag === 'tr') inCellCount = 0;
      for (let k = blockStack.length - 1; k >= 0; k--) {
        if (blockStack[k].tag === tag) {
          blockStack.splice(k, 1);
          break;
        }
      }
    }
  }
  flushBuf(false);

  if (out.length === 0) {
    const plain = decodeHtmlEntities(cleaned.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
    const lines = plain.split(/\r?\n/).map((line) => ({ text: line.trimEnd() }));
    return lines.length ? lines : [{ text: '' }];
  }
  return out;
}

/**
 * 統一匯入入口：將 .doc / .rtf / .txt / .md / .html 轉為標準 DOCX 位元組
 */
export function convertToDocxBytes(bytes, fileName) {
  const cleanName = normalizeImportFileName(fileName);
  const ext = cleanName.split('.').pop().toLowerCase();
  let paragraphs;
  let label = ext.toUpperCase();

  if (ext === 'doc') {
    paragraphs = parseLegacyDocToParagraphs(bytes);
    label = 'DOC (Word 97–2003)';
  } else if (ext === 'rtf') {
    paragraphs = parseRtfToParagraphs(UTF8_DECODER.decode(bytes));
    label = 'RTF';
  } else if (ext === 'txt') {
    paragraphs = parseTxtToParagraphs(bytes);
    label = 'TXT';
  } else if (ext === 'md' || ext === 'markdown') {
    paragraphs = parseMarkdownToParagraphs(UTF8_DECODER.decode(bytes));
    label = 'Markdown';
  } else if (ext === 'html' || ext === 'htm') {
    paragraphs = parseHtmlToParagraphs(UTF8_DECODER.decode(bytes));
    label = 'HTML';
  } else {
    throw new Error(`不支援轉換的副檔名: .${ext}`);
  }

  const baseName = (cleanName || 'document').replace(/\.[^.]+$/, '') || 'document';
  return {
    docxBytes: buildDocxFromParagraphs(paragraphs),
    convertedFrom: label,
    displayName: `${baseName}.docx`,
    paragraphCount: paragraphs.length,
  };
}

// ---------------------------------------------------------------------------
// 4. Word 另存新檔多格式匯出（TXT / MD / HTML / RTF；僅文字內容，不含格式／表格／圖片）
// ---------------------------------------------------------------------------

function paragraphPlainText(item) {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  if (Array.isArray(item.runs)) return item.runs.map((r) => String(r?.text ?? '')).join('');
  return String(item.text ?? '');
}

export function exportWordToTxt(paragraphs) {
  return TEXT_ENCODER.encode((paragraphs || []).map(paragraphPlainText).join('\n'));
}

export function exportWordToMarkdown(paragraphs, title = 'Document') {
  const lines = (paragraphs || []).map((item) => {
    if (item && typeof item === 'object') {
      const text = paragraphPlainText(item);
      const hm = String(item.style || '').match(/^Heading([1-6])$/i);
      if (hm) return `${'#'.repeat(Number(hm[1]))} ${text}`;
      return text;
    }
    return String(item ?? '');
  });
  const hasExplicitHeading = lines.some((l) => /^#{1,6}\s+/.test(l));
  const cleanTitle = String(title || '').trim();
  const header = (!hasExplicitHeading && cleanTitle && cleanTitle !== 'Document')
    ? `# ${cleanTitle}\n\n`
    : '';
  const md = header + lines.join('\n\n') + '\n';
  return TEXT_ENCODER.encode(md);
}

export function exportWordToHtml(paragraphs, title = 'Document') {
  const safeTitle = xmlEsc(title);
  const body = (paragraphs || []).map((item) => {
    const text = paragraphPlainText(item);
    const hm = item && typeof item === 'object' ? String(item.style || '').match(/^Heading([1-6])$/i) : null;
    if (hm) {
      const lv = Number(hm[1]);
      return `<h${lv}>${xmlEsc(text) || '&nbsp;'}</h${lv}>`;
    }
    return `<p>${xmlEsc(text) || '&nbsp;'}</p>`;
  }).join('\n  ');
  const html =
    '<!DOCTYPE html>\n<html lang="zh-Hant">\n<head>\n' +
    '  <meta charset="UTF-8">\n' +
    `  <title>${safeTitle}</title>\n` +
    '  <style>body{max-width:794px;margin:40px auto;padding:0 32px;font:15px/1.7 "Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif;color:#242424;}p{margin:0 0 12px;white-space:pre-wrap;}</style>\n' +
    '</head>\n<body>\n  ' + body + '\n</body>\n</html>\n';
  return TEXT_ENCODER.encode(html);
}

export function exportWordToRtf(paragraphs) {
  const encodeRtfText = (str) => {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code === 0x5C || code === 0x7B || code === 0x7D) {
        out.push('\\' + str[i]);
      } else if (code === 0x09) {
        out.push('\\tab ');
      } else if (code === 0x0A) {
        out.push('\\line ');
      } else if (code === 0x0D) {
        // 忽略段內 CR
      } else if (code >= 0x20 && code < 0x7F) {
        out.push(str[i]);
      } else {
        const signed = code > 32767 ? code - 65536 : code;
        out.push(`\\u${signed}?`);
      }
    }
    return out.join('');
  };
  const body = (paragraphs || []).map((p) => encodeRtfText(paragraphPlainText(p))).join('\\par\n');
  const rtf = `{\\rtf1\\ansi\\ansicpg65001\\deff0{\\fonttbl{\\f0\\fnil\\fcharset136 Microsoft JhengHei;}}\\uc1\\pard\\f0\\fs24 ${body}\\par}\n`;
  return TEXT_ENCODER.encode(rtf);
}
