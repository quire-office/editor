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

function parseOle2Streams(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = dv.getUint16(30, true);
  const miniSectorShift = dv.getUint16(32, true);
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstDirSector = dv.getUint32(48, true);
  const miniCutoff = dv.getUint32(56, true) || 4096;
  const firstMiniFatSector = dv.getUint32(60, true);
  const firstDifatSector = dv.getUint32(68, true);
  const numDifatSectors = dv.getUint32(72, true);

  const sectorOffset = (sec) => (sec + 1) * sectorSize;
  const readSector = (sec) => {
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
      fatSectors.push(s);
    }
  }
  let difSec = firstDifatSector;
  let difGuard = 0;
  const entriesPerSec = (sectorSize / 4) - 1;
  while (difSec !== ENDOFCHAIN && difSec !== FREESECT && difGuard < numDifatSectors + 4) {
    difGuard++;
    const buf = readSector(difSec);
    if (!buf || buf.length < sectorSize) break;
    const sdv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < entriesPerSec; i++) {
      const s = sdv.getUint32(i * 4, true);
      if (s !== FREESECT && s !== ENDOFCHAIN && s !== FATSECT && s !== DIFSECT) {
        fatSectors.push(s);
      }
    }
    difSec = sdv.getUint32(entriesPerSec * 4, true);
  }

  // 2. Build FAT table
  const fat = [];
  for (const fs of fatSectors) {
    const buf = readSector(fs);
    if (!buf) continue;
    const sdv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const count = Math.floor(buf.length / 4);
    for (let i = 0; i < count; i++) fat.push(sdv.getUint32(i * 4, true));
  }

  const readChain = (startSec, maxLen = Infinity) => {
    const chunks = [];
    let total = 0;
    let cur = startSec;
    const visited = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < fat.length && !visited.has(cur) && total < maxLen) {
      visited.add(cur);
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

  // 3. Parse Directory entries
  const dirBytes = readChain(firstDirSector);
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
    entries.push({ name, objType, startSec, size });
  }

  // 4. Mini-stream & MiniFAT
  const root = entries.find((e) => e.objType === 5);
  const miniStream = root && root.size > 0 ? readChain(root.startSec, root.size) : new Uint8Array(0);
  const miniFatBytes = (firstMiniFatSector !== ENDOFCHAIN && firstMiniFatSector !== FREESECT)
    ? readChain(firstMiniFatSector)
    : new Uint8Array(0);
  const miniFat = [];
  if (miniFatBytes.length >= 4) {
    const mdv = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
    for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(mdv.getUint32(i, true));
  }

  const readMiniChain = (startSec, size) => {
    const out = new Uint8Array(size);
    let pos = 0;
    let cur = startSec;
    const visited = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < miniFat.length && !visited.has(cur) && pos < size) {
      visited.add(cur);
      const off = cur * miniSectorSize;
      if (off >= miniStream.length) break;
      const take = Math.min(miniSectorSize, size - pos, miniStream.length - off);
      out.set(miniStream.subarray(off, off + take), pos);
      pos += take;
      cur = miniFat[cur];
    }
    return out;
  };

  const streams = new Map();
  for (const e of entries) {
    if (e.objType !== 2) continue;
    const data = e.size < miniCutoff && miniStream.length > 0
      ? readMiniChain(e.startSec, e.size)
      : readChain(e.startSec, e.size);
    streams.set(e.name, data);
  }
  return streams;
}

function stripWordControlText(rawText) {
  // 移除 Word 欄位控制字元（0x13 欄位起 / 0x14 欄位分隔 / 0x15 欄位迄），保留欄位顯示結果
  let out = '';
  let depth = 0;
  let inResult = [];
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
    } else if (depth === 0 || inResult[inResult.length - 1]) {
      if (code === 0x07) {
        out += '\t';
      } else if (code === 0x0B || code === 0x0C) {
        out += '\r';
      } else if (code === 0x01 || code === 0x08 || code === 0x02 || code === 0x05) {
        // 內嵌圖／註腳參考佔位字元
      } else if (code >= 0x20 || code === 0x0D || code === 0x09) {
        out += rawText[i];
      }
    }
  }
  return out;
}

export function parseLegacyDocToParagraphs(bytes) {
  // 先檢查偽裝副檔名的 RTF / HTML
  const headText = UTF8_DECODER.decode(bytes.subarray(0, Math.min(bytes.length, 256))).trimStart();
  if (headText.startsWith('{\\rtf')) {
    return parseRtfToParagraphs(UTF8_DECODER.decode(bytes));
  }
  if (/^(<!doctype\s+html|<html|<meta|<body|<p\b)/i.test(headText)) {
    return parseHtmlToParagraphs(UTF8_DECODER.decode(bytes));
  }

  if (!isOle2(bytes)) {
    throw new Error('非有效的 Word 97–2003 (.doc) OLE2 複合檔案格式。');
  }

  const streams = parseOle2Streams(bytes);
  const wordDoc = streams.get('WordDocument');
  if (!wordDoc || wordDoc.length < 0x1B0) {
    throw new Error('此 OLE2 檔案缺少 WordDocument 資料流，非標準 .doc 文件。');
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

  const tableName = (flags & 0x0200) !== 0 ? '1Table' : '0Table';
  const tableStream = streams.get(tableName) || streams.get('1Table') || streams.get('0Table');

  let fullText = '';

  // Word 97+ (nFib >= 0x00C1): 透過 Table Stream 內的 Clx -> PlcPcd (Piece Table) 萃取精準文字
  if (nFib >= 0x00C1 && tableStream && wordDoc.length >= 0x1AA) {
    const ccpText = wdv.getUint32(0x004C, true);
    const fcClx = wdv.getUint32(0x01A2, true);
    const lcbClx = wdv.getUint32(0x01A6, true);

    if (lcbClx > 0 && fcClx + lcbClx <= tableStream.length) {
      let pos = fcClx;
      const end = fcClx + lcbClx;
      const tdv = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);

      // 跳過前置 Prc (0x01) 區塊，定位 Pcdt (0x02)
      while (pos < end && tableStream[pos] === 0x01) {
        if (pos + 3 > end) break;
        const cbGrpprl = tdv.getInt16(pos + 1, true);
        pos += 3 + Math.max(0, cbGrpprl);
      }

      if (pos + 5 <= end && tableStream[pos] === 0x02) {
        const lcbPcdt = tdv.getUint32(pos + 1, true);
        const pcdStart = pos + 5;
        if (lcbPcdt >= 12 && pcdStart + lcbPcdt <= tableStream.length) {
          // n pieces => (n+1)*4 bytes of CPs + n*8 bytes of PCDs = 12*n + 4
          const n = Math.floor((lcbPcdt - 4) / 12);
          const cpArr = [];
          for (let i = 0; i <= n; i++) {
            cpArr.push(tdv.getUint32(pcdStart + i * 4, true));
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
            if (isCompressed) {
              const byteOff = (rawFc & ~0x40000000) >>> 1;
              if (byteOff < wordDoc.length) {
                const slice = wordDoc.subarray(byteOff, Math.min(wordDoc.length, byteOff + charCount));
                pieces.push(LATIN1_DECODER.decode(slice));
                collected += charCount;
              }
            } else {
              const byteOff = rawFc;
              if (byteOff < wordDoc.length) {
                const slice = wordDoc.subarray(byteOff, Math.min(wordDoc.length, byteOff + charCount * 2));
                pieces.push(UTF16LE_DECODER.decode(slice));
                collected += charCount;
              }
            }
            if (ccpText > 0 && collected >= ccpText) break;
          }
          fullText = pieces.join('');
        }
      }
    }
  }

  // Word 6.0 / 95 或無 Piece Table 退回：讀取 fcMin..fcMac
  if (!fullText) {
    const fcMin = wdv.getUint32(0x0018, true);
    const fcMac = wdv.getUint32(0x001C, true);
    if (fcMac > fcMin && fcMac <= wordDoc.length) {
      fullText = LATIN1_DECODER.decode(wordDoc.subarray(fcMin, fcMac));
    }
  }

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

export function parseRtfToParagraphs(rtfText) {
  const s = String(rtfText || '');
  const paragraphs = [];
  let curRuns = [];
  let curText = '';
  let bold = false;
  let italic = false;
  let ucCount = 1;
  const stack = [];
  let skipDepth = 0;

  const flushRun = () => {
    if (curText.length > 0) {
      curRuns.push({ text: curText, bold, italic });
      curText = '';
    }
  };
  const flushPara = () => {
    flushRun();
    paragraphs.push(curRuns.length ? { runs: curRuns } : { text: '' });
    curRuns = [];
  };

  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{') {
      flushRun();
      stack.push({ bold, italic, ucCount, skip: skipDepth > 0 });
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
      if (i >= s.length) break;
      const next = s[i];
      if (next === '\\' || next === '{' || next === '}') {
        if (skipDepth === 0) curText += next;
        i++;
      } else if (next === '*') {
        if (skipDepth === 0) skipDepth = 1;
        i++;
      } else if (next === '~') {
        if (skipDepth === 0) curText += ' ';
        i++;
      } else if (next === '-' || next === '_') {
        if (skipDepth === 0) curText += '-';
        i++;
      } else if (next === "'") {
        const hex = s.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          if (skipDepth === 0) {
            curText += LATIN1_DECODER.decode(new Uint8Array([parseInt(hex, 16)]));
          }
          i += 3;
        } else {
          i++;
        }
      } else if (/[a-zA-Z]/.test(next)) {
        let word = '';
        while (i < s.length && /[a-zA-Z]/.test(s[i])) { word += s[i]; i++; }
        let paramStr = '';
        if (i < s.length && (s[i] === '-' || /[0-9]/.test(s[i]))) {
          paramStr += s[i]; i++;
          while (i < s.length && /[0-9]/.test(s[i])) { paramStr += s[i]; i++; }
        }
        if (i < s.length && s[i] === ' ') i++;
        const param = paramStr ? parseInt(paramStr, 10) : null;

        if (RTF_SKIP_DESTS.has(word)) {
          if (skipDepth === 0) skipDepth = 1;
        } else if (skipDepth === 0) {
          if (word === 'par' || word === 'line') {
            flushPara();
          } else if (word === 'tab') {
            curText += '\t';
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
            const code = param < 0 ? param + 65536 : param;
            curText += String.fromCharCode(code);
            // 跳過緊接在 \uN 後的 ucCount 個替代字元
            let skipped = 0;
            while (skipped < ucCount && i < s.length) {
              if (s[i] === '\\' && s[i + 1] === "'") {
                i += 4;
              } else if (s[i] === '{' || s[i] === '}') {
                break;
              } else {
                i++;
              }
              skipped++;
            }
          }
        }
      } else {
        i++;
      }
    } else if (ch === '\r' || ch === '\n') {
      i++;
    } else {
      if (skipDepth === 0) curText += ch;
      i++;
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

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
}

export function parseHtmlToParagraphs(htmlText) {
  const cleaned = String(htmlText || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '');

  const out = [];
  const blockRe = /<(h[1-3]|p|li|div|tr)[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRe.exec(cleaned)) !== null) {
    const tag = m[1].toLowerCase();
    const inner = decodeHtmlEntities(m[2].replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
    if (!inner && tag === 'div') continue;
    const style = tag === 'h1' ? 'Heading1' : tag === 'h2' ? 'Heading2' : tag === 'h3' ? 'Heading3' : undefined;
    const prefix = tag === 'li' ? '• ' : '';
    for (const seg of inner.split('\n')) {
      out.push(style ? { style, text: prefix + seg } : { text: prefix + seg });
    }
  }
  if (out.length === 0) {
    const plain = decodeHtmlEntities(cleaned.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
    return plain.split(/\r?\n/).map((line) => ({ text: line.trimEnd() }));
  }
  return out;
}

/**
 * 統一匯入入口：將 .doc / .rtf / .txt / .md / .html 轉為標準 DOCX 位元組
 */
export function convertToDocxBytes(bytes, fileName) {
  const ext = String(fileName || '').split('.').pop().toLowerCase();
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

  const baseName = String(fileName || 'document').replace(/\.[^.]+$/, '');
  return {
    docxBytes: buildDocxFromParagraphs(paragraphs),
    convertedFrom: label,
    displayName: `${baseName}.docx`,
    paragraphCount: paragraphs.length,
  };
}

// ---------------------------------------------------------------------------
// 4. Word 另存新檔多格式匯出（TXT / MD / HTML / RTF）
// ---------------------------------------------------------------------------

export function exportWordToTxt(paragraphs) {
  return TEXT_ENCODER.encode((paragraphs || []).join('\n'));
}

export function exportWordToMarkdown(paragraphs, title = 'Document') {
  const lines = (paragraphs || []).map((p) => String(p ?? ''));
  const md = lines.join('\n\n') + '\n';
  return TEXT_ENCODER.encode(md);
}

export function exportWordToHtml(paragraphs, title = 'Document') {
  const safeTitle = xmlEsc(title);
  const body = (paragraphs || []).map((p) => `<p>${xmlEsc(p) || '&nbsp;'}</p>`).join('\n  ');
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
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code === 0x5C || code === 0x7B || code === 0x7D) {
        out += '\\' + str[i];
      } else if (code === 0x09) {
        out += '\\tab ';
      } else if (code >= 0x20 && code < 0x7F) {
        out += str[i];
      } else {
        const signed = code > 32767 ? code - 65536 : code;
        out += `\\u${signed}?`;
      }
    }
    return out;
  };
  const body = (paragraphs || []).map((p) => encodeRtfText(String(p || ''))).join('\\par\n');
  const rtf = `{\\rtf1\\ansi\\ansicpg65001\\deff0{\\fonttbl{\\f0\\fnil\\fcharset136 Microsoft JhengHei;}}\\uc1\\pard\\f0\\fs24 ${body}\\par}\n`;
  return TEXT_ENCODER.encode(rtf);
}
