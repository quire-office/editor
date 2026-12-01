/**
 * qslides-pptx.js — 零依賴 PPTX 匯入與多格式另存新檔模組（.pptx / .html / .md）
 *
 * 瀏覽器與 Node 皆可執行（瀏覽器採 DecompressionStream('deflate-raw')，
 * Node 環境於不支援時退回 node:zlib），嚴格零外部依賴。
 */

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder('utf-8', { fatal: false });
const EMU_PER_PT = 12700;

export const SLIDE_IMPORT_EXT_RE = /\.(pptx)$/i;
export const MAX_PPTX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 4096;

export const UNSUPPORTED_KIND_LABELS = Object.freeze({
  table: '表格（唯讀檢視）',
  chart: '圖表',
  smartart: 'SmartArt 圖示',
  ole: '嵌入物件（OLE）',
  graphicFrame: '圖形框架物件',
  connector: '連接線／箭頭',
  group: '群組結構（已展平座標）',
  'group-transform': '群組旋轉／翻轉',
  'background-effect': '背景漸層／圖片',
  'image-format': '白名單外圖片格式（EMF/WMF/TIFF 等）',
  'shape-effect': '漸層／圖片填滿裝飾形狀',
  'run-formatting': 'run 級混排（整段編輯後粗體／斜體／連結降級）',
  hyperlink: '超連結',
});

const INVISIBLE_NAME_EDGE_RE = /^[\s\u00A0\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+|[\s\u00A0\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]+$/g;

/** 檔名正規化：剝除行動端常見零寬／雙向／BOM 邊界字元（與 renderer.js 同口徑）。 */
export function normalizeSlideFileName(fileName) {
  return String(fileName || '').replace(INVISIBLE_NAME_EDGE_RE, '');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function isNodeRuntime() {
  return typeof process !== 'undefined' && Boolean(process.versions?.node);
}

async function inflateRaw(compressed, maxOutputBytes = MAX_ZIP_ENTRY_BYTES) {
  let dsUnsupported = false;
  if (typeof DecompressionStream !== 'undefined') {
    let ds = null;
    try {
      ds = new DecompressionStream('deflate-raw');
    } catch {
      dsUnsupported = true;
    }
    if (ds) {
      try {
        const w = ds.writable.getWriter();
        const writePromise = w.write(compressed).then(() => w.close());
        // 串流計數提前中止：舊寫法 new Response(ds.readable).arrayBuffer() 整塊進
        // 記憶體，中央目錄 uncompressedSize 可被謊報，64MiB 上限只在解壓「完成後」
        // 才檢查——122KB 對抗檔即可放大數百 MB。改為邊讀邊累計，越界立即中止。
        const reader = ds.readable.getReader();
        const chunks = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
          if (received > maxOutputBytes) {
            try { await reader.cancel(); } catch { /* 忽略中止失敗 */ }
            const err = new Error(`ZIP 單一壓縮成員解壓後超過上限（${Math.round(maxOutputBytes / (1024 * 1024))} MiB）。`);
            err.code = 'ZIP_SIZE_LIMIT';
            throw err;
          }
          chunks.push(value);
        }
        await writePromise;
        const out = new Uint8Array(received);
        let off = 0;
        for (const c of chunks) {
          out.set(c, off);
          off += c.byteLength;
        }
        if (out.byteLength > maxOutputBytes) {
          const err = new Error(`ZIP 單一壓縮成員解壓後超過上限（${Math.round(maxOutputBytes / (1024 * 1024))} MiB）。`);
          err.code = 'ZIP_SIZE_LIMIT';
          throw err;
        }
        return out;
      } catch (err) {
        if (err && err.code === 'ZIP_SIZE_LIMIT') throw err;
        if (!isNodeRuntime()) {
          const zErr = new Error('ZIP DEFLATE 資料解壓失敗，檔案可能已損毀。');
          zErr.code = 'ZIP_INFLATE_FAILED';
          throw zErr;
        }
        dsUnsupported = true;
      }
    }
  } else {
    dsUnsupported = true;
  }

  if (dsUnsupported && isNodeRuntime()) {
    try {
      const zlib = await import('node:zlib');
      const out = new Uint8Array(zlib.inflateRawSync(compressed, { maxOutputLength: maxOutputBytes }));
      if (out.byteLength > maxOutputBytes) {
        const err = new Error(`ZIP 單一壓縮成員解壓後超過上限（${Math.round(maxOutputBytes / (1024 * 1024))} MiB）。`);
        err.code = 'ZIP_SIZE_LIMIT';
        throw err;
      }
      return out;
    } catch (err) {
      if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || err.code === 'ZIP_SIZE_LIMIT')) {
        const limErr = new Error(`ZIP 單一壓縮成員解壓後超過上限（${Math.round(maxOutputBytes / (1024 * 1024))} MiB）。`);
        limErr.code = 'ZIP_SIZE_LIMIT';
        throw limErr;
      }
      const zErr = new Error('ZIP DEFLATE 資料解壓失敗，檔案可能已損毀。');
      zErr.code = 'ZIP_INFLATE_FAILED';
      throw zErr;
    }
  }

  const err = new Error('此執行環境不支援 DEFLATE 解壓，無法讀取 PPTX 檔案。');
  err.code = 'ZIP_UNSUPPORTED_RUNTIME';
  throw err;
}

export async function readZipEntriesWithDiagnostics(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 22 || u8[0] !== 0x50 || u8[1] !== 0x4B) {
    throw new Error('非有效的 ZIP/PPTX 封裝格式。');
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65558); i--) {
    if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('找不到 ZIP 中央目錄結尾（EOCD）。');

  // H2：偵測 ZIP64（EOCD64 locator 0x07064B50 或 0xFFFF / 0xFFFFFFFF 哨兵）
  const hasZip64Locator = eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064B50;
  const cdCount = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (hasZip64Locator || cdCount === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
    const err = new Error('不支援 ZIP64 格式的 PPTX 檔案，請以 PowerPoint 或 LibreOffice 重新另存為標準 .pptx 後再開啟。');
    err.code = 'ZIP64_UNSUPPORTED';
    throw err;
  }
  if (cdCount > MAX_ZIP_ENTRIES) {
    const err = new Error(`ZIP 成員數超過上限（${MAX_ZIP_ENTRIES}），已拒絕解壓。`);
    err.code = 'ZIP_SIZE_LIMIT';
    throw err;
  }
  if (cdOffset + cdSize > u8.length) {
    throw new Error('ZIP 中央目錄位移超出檔案範圍，檔案可能已截斷或損毀。');
  }

  const map = new Map();
  const warnings = [];
  let totalUncompressed = 0;
  let off = cdOffset;

  for (let i = 0; i < cdCount; i++) {
    if (off + 46 > u8.length) {
      throw new Error('ZIP 中央目錄標頭截斷，檔案可能已損毀。');
    }
    if (dv.getUint32(off, true) !== 0x02014B50) {
      throw new Error('ZIP 中央目錄簽名異常，檔案可能已損毀。');
    }
    const flags = dv.getUint16(off + 8, true);
    if ((flags & 1) !== 0) throw new Error('此 PPTX 檔案已加密，不支援開啟加密簡報。');
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const uncompSize = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const lhOffset = dv.getUint32(off + 42, true);
    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || lhOffset === 0xFFFFFFFF) {
      const err = new Error('不支援 ZIP64 格式的 PPTX 檔案，請以 PowerPoint 或 LibreOffice 重新另存為標準 .pptx 後再開啟。');
      err.code = 'ZIP64_UNSUPPORTED';
      throw err;
    }
    if (off + 46 + nameLen + extraLen + commentLen > u8.length) {
      throw new Error('ZIP 中央目錄項目長度越界，檔案可能已損毀。');
    }
    const rawName = TEXT_DEC.decode(u8.subarray(off + 46, off + 46 + nameLen));
    const name = rawName.replace(/\\/g, '/');
    off += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (name.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(name)) {
      const err = new Error(`ZIP 內含非法路徑（${name}），已拒絕開啟。`);
      err.code = 'ZIP_UNSAFE_PATH';
      throw err;
    }
    if (uncompSize > MAX_ZIP_ENTRY_BYTES) {
      const err = new Error(`ZIP 成員「${name}」解壓後超過單檔上限（${Math.round(MAX_ZIP_ENTRY_BYTES / (1024 * 1024))} MiB）。`);
      err.code = 'ZIP_SIZE_LIMIT';
      throw err;
    }
    if (lhOffset + 30 > u8.length || dv.getUint32(lhOffset, true) !== 0x04034B50) {
      throw new Error(`ZIP 本地標頭損毀或越界（${name}）。`);
    }
    const lhFlags = dv.getUint16(lhOffset + 6, true);
    const lhCompSize = dv.getUint32(lhOffset + 18, true);
    const lhUncompSize = dv.getUint32(lhOffset + 22, true);
    if ((lhFlags & 0x0008) === 0 && (lhCompSize !== compSize || lhUncompSize !== uncompSize)) {
      warnings.push(`ZIP 成員 ${name} 中央目錄與本地標頭大小不一致（以中央目錄 ${compSize}/${uncompSize} 為準）`);
    }
    const lhNameLen = dv.getUint16(lhOffset + 26, true);
    const lhExtraLen = dv.getUint16(lhOffset + 28, true);
    const dataStart = lhOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > u8.length) {
      throw new Error(`ZIP 成員資料越界（${name}），檔案可能已截斷。`);
    }
    const slice = u8.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) {
      data = slice;
    } else if (method === 8) {
      data = await inflateRaw(slice, MAX_ZIP_ENTRY_BYTES);
    } else {
      const err = new Error(`不支援的 ZIP 壓縮演算法（method=${method}，成員：${name}）。`);
      err.code = 'ZIP_UNSUPPORTED_METHOD';
      throw err;
    }
    totalUncompressed += data.byteLength;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
      const err = new Error(`ZIP 累計解壓大小超過上限（${Math.round(MAX_ZIP_TOTAL_BYTES / (1024 * 1024))} MiB），已停止解壓。`);
      err.code = 'ZIP_SIZE_LIMIT';
      throw err;
    }
    map.set(name, data);
  }
  return { entries: map, warnings };
}

async function readZipEntries(bytes) {
  const { entries } = await readZipEntriesWithDiagnostics(bytes);
  return entries;
}

export function writeZipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const cleanName = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanName || /(^|\/)\.\.(\/|$)/.test(cleanName)) {
      throw new Error(`非法 ZIP 輸出路徑：${name}`);
    }
    const nb = TEXT_ENC.encode(cleanName);
    const data = raw instanceof Uint8Array ? raw : TEXT_ENC.encode(String(raw || ''));
    const crc = crc32(data);
    const sz = data.length;

    const lh = new Uint8Array(30 + nb.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034B50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, sz, true);
    lv.setUint32(22, sz, true);
    lv.setUint16(26, nb.length, true);
    lh.set(nb, 30);
    locals.push(lh, data);

    const ch = new Uint8Array(46 + nb.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014B50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, sz, true);
    cv.setUint32(24, sz, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nb, 46);
    centrals.push(ch);
    offset += lh.length + sz;
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054B50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of locals) { out.set(p, pos); pos += p.length; }
  for (const p of centrals) { out.set(p, pos); pos += p.length; }
  out.set(eocd, pos);
  return out;
}

function normalizePath(baseDir, target) {
  let clean = String(target || '');
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // 含裸 % 字元之非標準 rel 路徑維持原字串，避免拋 URIError
  }
  clean = clean.replace(/\\/g, '/');
  const segs = clean.startsWith('/') ? [] : baseDir.split('/').filter(Boolean);
  for (const seg of clean.replace(/^\/+/, '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') segs.pop();
    else segs.push(seg);
  }
  return segs.join('/');
}

function parseRels(xml, baseDir) {
  const byId = new Map();
  const byType = new Map();
  const externalById = new Map();
  const re = /<Relationship\b([^>]*?)\/?>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const id = attrs.match(/\bId="([^"]+)"/i)?.[1];
    const type = attrs.match(/\bType="([^"]+)"/i)?.[1] || '';
    const target = attrs.match(/\bTarget="([^"]+)"/i)?.[1];
    const ext = /\bTargetMode="External"/i.test(attrs);
    if (!id || !target) continue;
    if (ext) {
      externalById.set(id, { target: unescXml(target), type });
      continue;
    }
    const norm = normalizePath(baseDir, target);
    byId.set(id, { target: norm, type });
    byType.set(type.split('/').pop(), norm);
  }
  return { byId, byType, externalById };
}

function unescXml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
}

function escXml(s) {
  return String(s || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeCssColor(val, fallback) {
  const s = String(val || '').trim();
  if (s === 'transparent') return 'transparent';
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  return fallback;
}

function safeAlign(val) {
  return (val === 'center' || val === 'right' || val === 'justify') ? val : 'left';
}

function bytesToBase64(u8) {
  if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < u8.length; i += chunk) {
    bin += String.fromCharCode(...u8.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function mimeFromExt(path) {
  const ext = String(path || '').split('.').pop().toLowerCase();
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' })[ext] || null;
}

// ---------------------------------------------------------------- XML 結構掃描工具（防跨標籤偷色／巢狀群組截斷）

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 找到與指定開標籤配對之閉標籤，回傳 { attrs, inner, full, start, end }。 */
function findMatchingTag(xml, tagName, fromIndex = 0) {
  const openRe = new RegExp(`<${escapeRe(tagName)}(?=[\\s/>])([^>]*)>`, 'gi');
  openRe.lastIndex = fromIndex;
  const openM = openRe.exec(xml);
  if (!openM) return null;
  const start = openM.index;
  const attrs = openM[1] || '';
  if (attrs.trimEnd().endsWith('/')) {
    return { attrs, inner: '', full: openM[0], start, end: openRe.lastIndex, selfClosing: true };
  }
  const innerStart = openRe.lastIndex;
  const scanRe = new RegExp(`<(\\/?)${escapeRe(tagName)}(?=[\\s/>])([^>]*)>`, 'gi');
  scanRe.lastIndex = innerStart;
  let depth = 1;
  let m;
  while ((m = scanRe.exec(xml)) !== null) {
    const isClose = m[1] === '/';
    const isSelf = !isClose && (m[2] || '').trimEnd().endsWith('/');
    if (isSelf) continue;
    if (isClose) {
      depth -= 1;
      if (depth === 0) {
        return {
          attrs,
          inner: xml.slice(innerStart, m.index),
          full: xml.slice(start, scanRe.lastIndex),
          start,
          end: scanRe.lastIndex,
          selfClosing: false,
        };
      }
    } else {
      depth += 1;
    }
  }
  return null;
}

/** 抽出某 XML 片段內所有不重疊之同層指定標籤。 */
function extractAllTags(xml, tagName) {
  const out = [];
  let pos = 0;
  while (pos < xml.length) {
    const hit = findMatchingTag(xml, tagName, pos);
    if (!hit) break;
    out.push(hit);
    pos = hit.end;
  }
  return out;
}

/** 走訪容器內依文件順序出現之指定直接子標籤（正確處理巢狀同名容器）。 */
function iterDirectChildren(xml, tagNames) {
  const out = [];
  const alt = tagNames.map(escapeRe).join('|');
  const re = new RegExp(`<(${alt})(?=[\\s/>])([^>]*)>`, 'gi');
  let pos = 0;
  while (pos < xml.length) {
    re.lastIndex = pos;
    const m = re.exec(xml);
    if (!m) break;
    const tag = m[1];
    const hit = findMatchingTag(xml, tag, m.index);
    if (!hit) {
      pos = re.lastIndex;
      continue;
    }
    out.push({ tag: tag.toLowerCase(), ...hit });
    pos = hit.end;
  }
  return out;
}

function parseThemeColors(entries) {
  const colors = new Map([
    ['dk1', '000000'], ['tx1', '000000'],
    ['lt1', 'FFFFFF'], ['bg1', 'FFFFFF'],
    ['dk2', '1F497D'], ['tx2', '1F497D'],
    ['lt2', 'EEECE1'], ['bg2', 'EEECE1'],
    ['accent1', '4F81BD'], ['accent2', 'C0504D'], ['accent3', '9BBB59'],
    ['accent4', '8064A2'], ['accent5', '4BACC6'], ['accent6', 'F79646'],
    ['hlink', '0000FF'], ['folHlink', '800080'],
  ]);
  for (const [k, v] of entries) {
    if (/^ppt\/theme\/theme\d+\.xml$/i.test(k)) {
      const txml = TEXT_DEC.decode(v);
      const scheme = findMatchingTag(txml, 'a:clrScheme');
      if (!scheme) break;
      for (const slot of ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']) {
        const blk = findMatchingTag(scheme.inner, `a:${slot}`);
        if (!blk) continue;
        const hex = blk.inner.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1]
          || blk.inner.match(/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/i)?.[1];
        if (hex) colors.set(slot, hex.toUpperCase());
      }
      if (colors.has('dk1')) colors.set('tx1', colors.get('dk1'));
      if (colors.has('lt1')) colors.set('bg1', colors.get('lt1'));
      if (colors.has('dk2')) colors.set('tx2', colors.get('dk2'));
      if (colors.has('lt2')) colors.set('bg2', colors.get('lt2'));
      break;
    }
  }
  return colors;
}

function extractColorFromFill(fillXml, themeColors) {
  if (!fillXml) return null;
  const srgb = fillXml.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
  if (srgb) return `#${srgb.toUpperCase()}`;
  const scheme = fillXml.match(/<a:schemeClr\b[^>]*\bval="([^"]+)"/i)?.[1];
  if (scheme && themeColors && themeColors.has(scheme)) {
    return `#${themeColors.get(scheme)}`;
  }
  return null;
}

function attrNum(tagInner, name) {
  // XML 屬性順序任意：<a:off y=".." x=".."/> 合法，必須逐屬性獨立取數，
  // 不可寫死 x 在 y 前的串接正則（否則合法檔案靜默錯位）。
  const m = tagInner.match(new RegExp(`\\b${name}="(-?\\d+)"`, 'i'));
  return m ? Number(m[1]) : null;
}

function parseXfrmRect(xml) {
  const offTag = xml.match(/<a:off\b[^>]*\/?>/i);
  const extTag = xml.match(/<a:ext\b[^>]*\/?>/i);
  const x = offTag ? attrNum(offTag[0], 'x') : null;
  const y = offTag ? attrNum(offTag[0], 'y') : null;
  const cx = extTag ? attrNum(extTag[0], 'cx') : null;
  const cy = extTag ? attrNum(extTag[0], 'cy') : null;
  const hasOff = x !== null && y !== null;
  const hasExt = cx !== null && cy !== null;
  if (!hasOff && !hasExt) return null;
  return {
    hasOff,
    hasExt,
    x: hasOff ? x : 0,
    y: hasOff ? y : 0,
    cx: hasExt ? cx : 0,
    cy: hasExt ? cy : 0,
  };
}

function composeGroupTransform(parent, grpSpPrInner, unsupportedKinds) {
  const xfrmTag = findMatchingTag(grpSpPrInner || '', 'a:xfrm');
  if (!xfrmTag) return parent;
  const rotM = xfrmTag.attrs.match(/\brot="(-?\d+)"/i);
  const flipH = /\bflipH="1"/i.test(xfrmTag.attrs);
  const flipV = /\bflipV="1"/i.test(xfrmTag.attrs);
  if ((rotM && Number(rotM[1]) !== 0) || flipH || flipV) {
    unsupportedKinds.add('group-transform');
  }
  const offTag = xfrmTag.inner.match(/<a:off\b[^>]*\/?>/i);
  const extTag = xfrmTag.inner.match(/<a:ext\b[^>]*\/?>/i);
  const chOffTag = xfrmTag.inner.match(/<a:chOff\b[^>]*\/?>/i);
  const chExtTag = xfrmTag.inner.match(/<a:chExt\b[^>]*\/?>/i);
  const gx = offTag ? attrNum(offTag[0], 'x') : null;
  const gy = offTag ? attrNum(offTag[0], 'y') : null;
  const gw = extTag ? attrNum(extTag[0], 'cx') : null;
  const gh = extTag ? attrNum(extTag[0], 'cy') : null;
  if (gx === null || gy === null || gw === null || gh === null) return parent;
  // OOXML：缺 chOff/chExt（或非法≤0）時依規格預設為 off/ext，即等比 1:1，
  // 但群組平移 (gx,gy) 仍必須套上——舊實作直接回傳 parent 會讓整個群組錯位且零警告。
  let cx = chOffTag ? attrNum(chOffTag[0], 'x') : null;
  let cy = chOffTag ? attrNum(chOffTag[0], 'y') : null;
  let cw = chExtTag ? attrNum(chExtTag[0], 'cx') : null;
  let ch = chExtTag ? attrNum(chExtTag[0], 'cy') : null;
  if (cx === null) cx = gx;
  if (cy === null) cy = gy;
  if (cw === null || cw <= 0) cw = gw;
  if (ch === null || ch <= 0) ch = gh;
  if (gw <= 0 || gh <= 0) return parent;

  const csx = gw / cw;
  const csy = gh / ch;
  return {
    ox: parent.ox + (gx - cx * csx) * parent.sx,
    oy: parent.oy + (gy - cy * csy) * parent.sy,
    sx: parent.sx * csx,
    sy: parent.sy * csy,
  };
}

function applyTransform(rect, xform) {
  const x = (xform.ox + rect.x * xform.sx) / EMU_PER_PT;
  const y = (xform.oy + rect.y * xform.sy) / EMU_PER_PT;
  const w = (rect.cx * xform.sx) / EMU_PER_PT;
  const h = (rect.cy * xform.sy) / EMU_PER_PT;
  return { x, y, w, h };
}

function parseTableGraphicFrame(blk, xform, ctx) {
  const tblTag = findMatchingTag(blk, 'a:tbl');
  if (!tblTag) return null;
  const trs = extractAllTags(tblTag.inner, 'a:tr');
  const rows = [];
  for (const tr of trs) {
    const tcs = extractAllTags(tr.inner, 'a:tc');
    const row = [];
    for (const tc of tcs) {
      const paras = extractAllTags(tc.inner, 'a:p');
      const cellLines = [];
      for (const p of paras) {
        const ts = [...p.inner.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)].map((m) => unescXml(m[1]));
        const line = ts.join('');
        if (line.length > 0) cellLines.push(line);
      }
      row.push(cellLines.join('\n'));
    }
    if (row.length > 0) rows.push(row);
  }
  const xfrm = findMatchingTag(blk, 'p:xfrm') || findMatchingTag(blk, 'a:xfrm');
  const rawRect = parseXfrmRect(xfrm ? xfrm.inner : '');
  let x = 64;
  let y = 96;
  let w = Math.max(240, ctx.widthPt - 128);
  let h = Math.max(80, rows.length * 36);
  if (rawRect && rawRect.hasOff && rawRect.hasExt) {
    const t = applyTransform(rawRect, xform);
    x = t.x;
    y = t.y;
    w = Math.max(80, t.w);
    h = Math.max(48, t.h);
  }
  return {
    id: `imp_${ctx.nextElId()}`,
    kind: 'table',
    readonly: true,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    rows,
    text: rows.map((r) => r.join('\t')).join('\n'),
    fontSize: 13,
    bold: false,
    italic: false,
    color: '#111827',
    align: 'left',
    fill: '#FFFFFF',
    stroke: '#CBD5E1',
  };
}

function parseShapeElement(blk, xform, ctx) {
  const spPrTag = findMatchingTag(blk, 'p:spPr');
  const spPrInner = spPrTag ? spPrTag.inner : '';
  const xfrmTag = findMatchingTag(spPrInner, 'a:xfrm');
  const rawRect = parseXfrmRect(xfrmTag ? xfrmTag.inner : '');

  let x;
  let y;
  let w;
  let h;
  if (rawRect && rawRect.hasOff) {
    const t = applyTransform(rawRect, xform);
    x = t.x;
    y = t.y;
    w = rawRect.hasExt ? Math.max(40, t.w) : Math.max(200, ctx.widthPt - 128);
    h = rawRect.hasExt ? Math.max(28, t.h) : 84;
  } else {
    x = 64;
    y = 72 + ctx.elements.length * 90;
    w = Math.max(200, ctx.widthPt - 128);
    h = 84;
  }

  // H1：僅在 <p:spPr> 範圍內解析形狀填色（且剝除 <a:ln> 邊框），禁止越過 </p:spPr> 偷吃文字色
  const spPrNoLn = spPrInner.replace(/<a:ln\b[^>]*>[\s\S]*?<\/a:ln>|<a:ln\b[^>]*\/>/gi, '');
  let fillColor = null;
  if (/<a:noFill\b/i.test(spPrNoLn)) {
    fillColor = null;
  } else {
    const solidFill = findMatchingTag(spPrNoLn, 'a:solidFill');
    if (solidFill) {
      fillColor = extractColorFromFill(solidFill.inner, ctx.themeColors);
    } else {
      const styleTag = findMatchingTag(blk, 'p:style');
      const fillRef = styleTag ? findMatchingTag(styleTag.inner, 'a:fillRef') : null;
      const idxM = fillRef?.attrs.match(/\bidx="(\d+)"/i);
      if (fillRef && (!idxM || Number(idxM[1]) > 0)) {
        fillColor = extractColorFromFill(fillRef.inner, ctx.themeColors);
      }
    }
  }

  const prst = spPrInner.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/i)?.[1] || '';

  // 解析 <p:txBody> 段落、文字 run 與超連結（H3）
  const txBodyTag = findMatchingTag(blk, 'p:txBody');
  const paragraphs = [];
  const plainLines = [];
  let firstTextColor = null;
  let firstFontSize = null;
  let anyBold = false;
  let anyItalic = false;
  let firstAlign = 'left';
  let hasHyperlink = false;

  if (txBodyTag) {
    const pTags = extractAllTags(txBodyTag.inner, 'a:p');
    for (const pTag of pTags) {
      const pPrTag = findMatchingTag(pTag.inner, 'a:pPr');
      const algnRaw = pPrTag?.attrs.match(/\balgn="([^"]+)"/i)?.[1] || '';
      const pAlign = algnRaw === 'ctr' ? 'center' : (algnRaw === 'r' ? 'right' : (algnRaw === 'just' ? 'justify' : 'left'));
      if (paragraphs.length === 0 && pAlign !== 'left') firstAlign = pAlign;

      const runNodes = iterDirectChildren(pTag.inner, ['a:r', 'a:fld']);
      const runs = [];
      let lineText = '';
      for (const rn of runNodes) {
        const tTag = findMatchingTag(rn.inner, 'a:t');
        const runText = tTag ? unescXml(tTag.inner) : '';
        const rPrTag = findMatchingTag(rn.inner, 'a:rPr');
        const rAttrs = rPrTag ? rPrTag.attrs : '';
        const rInner = rPrTag ? rPrTag.inner : '';
        const rSolid = findMatchingTag(rInner, 'a:solidFill');
        const rColor = rSolid ? extractColorFromFill(rSolid.inner, ctx.themeColors) : null;
        const rSzM = rAttrs.match(/\bsz="(\d+)"/i);
        const rSize = rSzM ? Math.max(10, Math.min(72, Math.round(Number(rSzM[1]) / 100))) : null;
        const rBold = /\bb="1"/i.test(rAttrs);
        const rItalic = /\bi="1"/i.test(rAttrs);

        let hyperlink = null;
        let hyperlinkInternal = false;
        const hlM = rInner.match(/<a:hlinkClick\b[^>]*\br:id="([^"]+)"/i);
        if (hlM) {
          const rid = hlM[1];
          const extRel = ctx.srels.externalById.get(rid);
          const intRel = ctx.srels.byId.get(rid);
          if (extRel) {
            hyperlink = extRel.target;
          } else if (intRel) {
            // 跳頁連結（Target="slide3.xml" 無 TargetMode）：必須記住它是「內部」目標，
            // 否則匯出會被寫成 TargetMode="External" 的本機檔路徑，PowerPoint 語義錯誤。
            hyperlink = intRel.target;
            hyperlinkInternal = true;
          }
          if (hyperlink) hasHyperlink = true;
        }

        if (runText.length > 0) {
          if (!firstTextColor && rColor) firstTextColor = rColor;
          if (!firstFontSize && rSize) firstFontSize = rSize;
          if (rBold) anyBold = true;
          if (rItalic) anyItalic = true;
          runs.push({
            text: runText,
            bold: rBold,
            italic: rItalic,
            fontSize: rSize,
            color: rColor,
            hyperlink,
            hyperlinkInternal,
          });
          lineText += runText;
        }
      }
      if (lineText.length > 0) {
        plainLines.push(lineText);
        paragraphs.push({ align: pAlign, runs });
      }
    }
  }

  // 形狀層 <p:cNvPr><a:hlinkClick/>（PowerPoint 對整個方框／圖片設連結的常見寫法）：
  // 目前不投影也必須記帳——UNSUPPORTED_KIND_LABELS.hyperlink 已定義，接上管線，
  // 不得靜默消失（第一原則：偵測到未支援就得讓匯出確認閘看見）。
  {
    const nvPrTag = findMatchingTag(blk, 'p:nvSpPr');
    const cnvTag = nvPrTag ? findMatchingTag(nvPrTag.inner, 'p:cNvPr') : null;
    if (cnvTag && /<a:hlinkClick\b/i.test(cnvTag.full || cnvTag.inner)) {
      ctx.unsupportedKinds.add('hyperlink');
    }
  }

  const text = plainLines.join('\n');
  if (!text && !fillColor) {
    // 漸層／圖片填滿／色票幾何等解析不到實色的純裝飾形狀：丟棄前誠實記帳，
    // 否則「漸層色塊＋文字框」匯出後色塊整個不見且零警告。
    const hasAnyFill = /<a:gradFill\b|<a:blipFill\b|<a:pattFill\b|<a:prstGeom\b/i.test(spPrInner);
    if (hasAnyFill) ctx.unsupportedKinds.add('shape-effect');
    return null;
  }

  const kind = prst === 'ellipse' ? 'ellipse' : (!text ? 'rect' : 'text');
  const el = {
    id: `imp_${ctx.nextElId()}`,
    kind,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    text,
    fontSize: firstFontSize || (ctx.elements.length === 0 ? 28 : 18),
    bold: anyBold,
    italic: anyItalic,
    color: firstTextColor || '#111827',
    align: firstAlign,
    fill: fillColor || 'transparent',
    stroke: 'transparent',
  };
  if (hasHyperlink || paragraphs.some((p) => p.runs.length > 1)) {
    el.paragraphs = paragraphs;
  }
  return el;
}

function parsePicElement(blk, xform, ctx) {
  const rid = blk.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/i)?.[1];
  const imgPath = rid && ctx.srels.byId.get(rid)?.target;
  const imgBuf = imgPath && ctx.entries.get(imgPath);
  const mime = mimeFromExt(imgPath);
  if (!imgBuf || !mime) {
    // emf/wmf/tiff/bmp/ico 等白名單外圖片：丟棄前必須誠實記帳（不進 unsupported
    // 就等于匯出後無預警遺失，違背第一原則），並留佔位框讓使用者看得見。
    if (imgPath) {
      ctx.unsupportedKinds.add('image-format');
      ctx.elements.push({
        id: `imp_${ctx.nextElId()}`,
        kind: 'unsupported',
        readonly: true,
        unsupportedKind: 'image-format',
        x: 100,
        y: 100 + ctx.elements.length * 36,
        w: 280,
        h: 160,
        text: '不支援的圖片格式（無法顯示或編輯）',
      });
    }
    return null;
  }
  const spPrTag = findMatchingTag(blk, 'p:spPr');
  const xfrmTag = findMatchingTag(spPrTag ? spPrTag.inner : blk, 'a:xfrm');
  const rawRect = parseXfrmRect(xfrmTag ? xfrmTag.inner : '');
  let x = 120;
  let y = 120;
  let w = 320;
  let h = 220;
  if (rawRect && rawRect.hasOff) {
    const t = applyTransform(rawRect, xform);
    x = t.x;
    y = t.y;
    if (rawRect.hasExt) {
      w = Math.max(40, t.w);
      h = Math.max(40, t.h);
    }
  }
  return {
    id: `imp_${ctx.nextElId()}`,
    kind: 'image',
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
    text: '',
    fill: 'transparent',
    stroke: 'transparent',
    imageDataUrl: `data:${mime};base64,${bytesToBase64(imgBuf)}`,
  };
}

function walkSpTreeNodes(containerInner, xform, ctx) {
  const children = iterDirectChildren(containerInner, [
    'p:grpSp', 'p:sp', 'p:pic', 'p:graphicFrame', 'p:cxnSp', 'mc:AlternateContent',
  ]);
  for (const child of children) {
    if (child.tag === 'mc:alternatecontent') {
      const fb = findMatchingTag(child.inner, 'mc:Fallback') || findMatchingTag(child.inner, 'mc:Choice');
      if (fb) walkSpTreeNodes(fb.inner, xform, ctx);
      continue;
    }
    if (child.tag === 'p:grpsp') {
      ctx.unsupportedKinds.add('group');
      // 僅取群組自己的 <p:grpSpPr>（位於子形狀之前），計算累乘變換
      const grpSpPr = findMatchingTag(child.inner, 'p:grpSpPr');
      const nextXform = composeGroupTransform(xform, grpSpPr ? grpSpPr.inner : '', ctx.unsupportedKinds);
      const afterPr = grpSpPr ? child.inner.slice(grpSpPr.end) : child.inner;
      walkSpTreeNodes(afterPr, nextXform, ctx);
      continue;
    }
    if (child.tag === 'p:sp') {
      const el = parseShapeElement(child.full, xform, ctx);
      if (el) ctx.elements.push(el);
      continue;
    }
    if (child.tag === 'p:pic') {
      const el = parsePicElement(child.full, xform, ctx);
      if (el) ctx.elements.push(el);
      continue;
    }
    if (child.tag === 'p:graphicframe') {
      const blk = child.full;
      if (/<a:tbl\b/i.test(blk)) {
        ctx.unsupportedKinds.add('table');
        const tblEl = parseTableGraphicFrame(blk, xform, ctx);
        if (tblEl) ctx.elements.push(tblEl);
      } else {
        let uKind = 'graphicFrame';
        let label = '不支援的圖形框架物件（無法編輯）';
        if (/<c:chart\b|drawingml\/2006\/chart/i.test(blk)) {
          uKind = 'chart';
          label = '不支援的圖表物件（無法編輯）';
        } else if (/<dgm:|drawingml\/2006\/diagram/i.test(blk)) {
          uKind = 'smartart';
          label = '不支援的 SmartArt 圖示（無法編輯）';
        } else if (/<p:oleObj\b|presentationml\/2006\/ole/i.test(blk)) {
          uKind = 'ole';
          label = '不支援的嵌入物件（無法編輯）';
        }
        ctx.unsupportedKinds.add(uKind);
        const xfrm = findMatchingTag(blk, 'p:xfrm') || findMatchingTag(blk, 'a:xfrm');
        const rawRect = parseXfrmRect(xfrm ? xfrm.inner : '');
        let x = 80;
        let y = 100 + ctx.elements.length * 40;
        let w = 320;
        let h = 180;
        if (rawRect && rawRect.hasOff && rawRect.hasExt) {
          const t = applyTransform(rawRect, xform);
          x = t.x;
          y = t.y;
          w = Math.max(120, t.w);
          h = Math.max(60, t.h);
        }
        ctx.elements.push({
          id: `imp_${ctx.nextElId()}`,
          kind: 'unsupported',
          readonly: true,
          unsupportedKind: uKind,
          placeholderLabel: label,
          x: Math.round(x),
          y: Math.round(y),
          w: Math.round(w),
          h: Math.round(h),
          text: '',
          fontSize: 13,
          bold: false,
          italic: false,
          color: '#9A3412',
          align: 'center',
          fill: '#FFF7ED',
          stroke: '#D97706',
        });
      }
      continue;
    }
    if (child.tag === 'p:cxnsp') {
      ctx.unsupportedKinds.add('connector');
    }
  }
}

/**
 * 匯入真實 .pptx 位元組，解析頁序、畫布尺寸、文字框、圖片、表格唯讀投影、
 * 巢狀群組座標轉換、超連結與講者備忘稿，並誠實回報未支援元素診斷。
 */
export async function importPptxBytes(bytes, fileName = 'presentation.pptx') {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength === 0) throw new Error('所選 PPTX 檔案內容為空（0 位元組）。');
  if (u8.byteLength > MAX_PPTX_FILE_BYTES) {
    throw new Error(`PPTX 檔案超過 ${Math.round(MAX_PPTX_FILE_BYTES / (1024 * 1024))} MB 上限，無法開啟。`);
  }

  const { entries, warnings: zipWarnings } = await readZipEntriesWithDiagnostics(u8);
  const presBuf = entries.get('ppt/presentation.xml');
  if (!presBuf) throw new Error('缺少 ppt/presentation.xml，非有效的 PPTX 簡報檔。');
  const presXml = TEXT_DEC.decode(presBuf);

  const szM = presXml.match(/<p:sldSz\b([^>]*)\/?>/i);
  const cx = Number(szM?.[1]?.match(/\bcx="(\d+)"/i)?.[1] || 12192000);
  const cy = Number(szM?.[1]?.match(/\bcy="(\d+)"/i)?.[1] || 6858000);
  const widthPt = Math.round((cx / EMU_PER_PT) * 10) / 10;
  const heightPt = Math.round((cy / EMU_PER_PT) * 10) / 10;

  const presRelsBuf = entries.get('ppt/_rels/presentation.xml.rels');
  const presRels = presRelsBuf
    ? parseRels(TEXT_DEC.decode(presRelsBuf), 'ppt')
    : { byId: new Map(), byType: new Map(), externalById: new Map() };

  const themeColors = parseThemeColors(entries);

  const slidePaths = [];
  const sldIdRe = /<p:sldId\b([^>]*)\/?>/gi;
  let sm;
  while ((sm = sldIdRe.exec(presXml)) !== null) {
    const rid = sm[1].match(/\br:id="([^"]+)"/i)?.[1];
    const target = rid && presRels.byId.get(rid)?.target;
    if (target && entries.has(target)) slidePaths.push(target);
  }
  if (slidePaths.length === 0) {
    for (const k of [...entries.keys()].sort()) {
      if (/^ppt\/slides\/slide\d+\.xml$/i.test(k)) slidePaths.push(k);
    }
  }
  if (slidePaths.length === 0) throw new Error('此 PPTX 檔案未包含任何投影片。');

  const slides = [];
  const unsupported = [];
  let elUid = 1;
  const nextElId = () => elUid++;

  for (let i = 0; i < slidePaths.length; i++) {
    const spath = slidePaths[i];
    const sxml = TEXT_DEC.decode(entries.get(spath));
    const sdir = spath.slice(0, spath.lastIndexOf('/'));
    const sname = spath.slice(spath.lastIndexOf('/') + 1);
    const srelsBuf = entries.get(`${sdir}/_rels/${sname}.rels`);
    const srels = srelsBuf
      ? parseRels(TEXT_DEC.decode(srelsBuf), sdir)
      : { byId: new Map(), byType: new Map(), externalById: new Map() };

    const unsupportedKinds = new Set();

    // H1：嚴格限定在 <p:bg>...</p:bg> 內擷取背景色，避免跨標籤偷吃頁內形狀色
    let background = '#FFFFFF';
    const bgTag = findMatchingTag(sxml, 'p:bg');
    if (bgTag) {
      if (/<a:gradFill\b|<a:blipFill\b/i.test(bgTag.inner)) {
        unsupportedKinds.add('background-effect');
      }
      const bgSolid = findMatchingTag(bgTag.inner, 'a:solidFill') || bgTag;
      const bgColor = extractColorFromFill(bgSolid.inner, themeColors);
      if (bgColor) background = bgColor;
    }

    const elements = [];
    const spTree = findMatchingTag(sxml, 'p:spTree');
    if (spTree) {
      walkSpTreeNodes(spTree.inner, { ox: 0, oy: 0, sx: 1, sy: 1 }, {
        entries,
        srels,
        themeColors,
        widthPt,
        heightPt,
        elements,
        unsupportedKinds,
        nextElId,
      });
    }

    if (unsupportedKinds.size > 0) {
      unsupported.push({ slideIndex: i, kinds: [...unsupportedKinds] });
    }

    // 講者備忘稿
    let notes = '';
    const notesPath = srels.byType.get('notesSlide');
    if (notesPath && entries.has(notesPath)) {
      const nxml = TEXT_DEC.decode(entries.get(notesPath));
      const nTree = findMatchingTag(nxml, 'p:spTree');
      const noteLines = [];
      if (nTree) {
        const sps = extractAllTags(nTree.inner, 'p:sp');
        for (const sp of sps) {
          // 跳過頁碼佔位符（sldNum），保留備忘內文（body 或一般文字框）
          if (/<p:ph\b[^>]*\btype="sldNum"/i.test(sp.inner)) continue;
          const pTags = extractAllTags(sp.inner, 'a:p');
          for (const p of pTags) {
            const line = [...p.inner.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)].map((x) => unescXml(x[1])).join('');
            if (line.trim().length > 0) noteLines.push(line);
          }
        }
      }
      notes = noteLines.join('\n').trim();
    }

    slides.push({ id: `imp_s_${i + 1}`, background, notes, elements });
  }

  // C1(4)：若整份簡報所有頁皆為 0 物件，一律誠實拒絕開啟，禁止空白假成功
  const totalElements = slides.reduce((sum, s) => sum + s.elements.length, 0);
  if (totalElements === 0) {
    const kindSummary = [...new Set(unsupported.flatMap((u) => u.kinds))]
      .map((k) => UNSUPPORTED_KIND_LABELS[k] || k)
      .join('、');
    const detail = kindSummary
      ? `偵測到未支援元素：${kindSummary}。`
      : '所有投影片皆無可讀取的文字、圖片或基本圖形。';
    const err = new Error(`無法開啟此簡報：所有投影片皆無可顯示物件（0 物件）。${detail}為避免存檔造成資料遺失，已拒絕開啟。`);
    err.code = 'EMPTY_OR_UNSUPPORTED_PPTX';
    err.unsupported = unsupported;
    throw err;
  }

  return {
    fileName: normalizeSlideFileName(fileName) || 'presentation.pptx',
    widthPt,
    heightPt,
    slides,
    unsupported,
    lossyImport: unsupported.length > 0,
    zipWarnings,
  };
}

// ---------------------------------------------------------------- OOXML 最小合法三件套模板（C3）

const MINIMAL_THEME_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Quire Theme">' +
  '<a:themeElements>' +
  '<a:clrScheme name="Quire">' +
  '<a:dk1><a:srgbClr val="111827"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>' +
  '<a:dk2><a:srgbClr val="374151"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>' +
  '<a:accent1><a:srgbClr val="C43E1C"/></a:accent1><a:accent2><a:srgbClr val="185ABD"/></a:accent2>' +
  '<a:accent3><a:srgbClr val="107C41"/></a:accent3><a:accent4><a:srgbClr val="D97706"/></a:accent4>' +
  '<a:accent5><a:srgbClr val="6D28D9"/></a:accent5><a:accent6><a:srgbClr val="0F766E"/></a:accent6>' +
  '<a:hlink><a:srgbClr val="185ABD"/></a:hlink><a:folHlink><a:srgbClr val="6D28D9"/></a:folHlink>' +
  '</a:clrScheme>' +
  '<a:fontScheme name="Quire">' +
  '<a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="Noto Sans TC"/><a:cs typeface=""/></a:majorFont>' +
  '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Noto Sans TC"/><a:cs typeface=""/></a:minorFont>' +
  '</a:fontScheme>' +
  '<a:fmtScheme name="Quire">' +
  '<a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>' +
  '<a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>' +
  '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
  '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>' +
  '</a:fmtScheme>' +
  '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';

const MINIMAL_SLIDE_MASTER_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
  '<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>' +
  '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>' +
  '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
  '</p:sldMaster>';

const MINIMAL_SLIDE_MASTER_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>' +
  '</Relationships>';

const MINIMAL_SLIDE_LAYOUT_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">' +
  '<p:cSld name="空白"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>' +
  '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>' +
  '</p:sldLayout>';

const MINIMAL_SLIDE_LAYOUT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>' +
  '</Relationships>';

const EXPORT_IMAGE_EXT_MAP = Object.freeze({
  png: 'png',
  jpg: 'jpg',
  jpeg: 'jpg',
  gif: 'gif',
  webp: 'webp',
  'svg+xml': 'svg',
  svg: 'svg',
});

function buildTableGraphicFrameXml(el, spId, x, y, w, h) {
  const rows = Array.isArray(el.rows) && el.rows.length > 0 ? el.rows : [['']];
  const colCount = Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 1)));
  const colW = Math.max(127000, Math.round(w / colCount));
  const rowH = Math.max(127000, Math.round(h / rows.length));
  const gridXml = Array.from({ length: colCount }, () => `<a:gridCol w="${colW}"/>`).join('');
  const trXml = rows.map((row) => {
    const cells = Array.from({ length: colCount }, (_, ci) => {
      const val = String((Array.isArray(row) ? row[ci] : '') || '');
      const pXml = val.split('\n').map((line) =>
        `<a:p><a:r><a:rPr lang="zh-TW" sz="1300"/><a:t>${escXml(line)}</a:t></a:r></a:p>`
      ).join('');
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${pXml}</a:txBody><a:tcPr/></a:tc>`;
    }).join('');
    return `<a:tr h="${rowH}">${cells}</a:tr>`;
  }).join('');

  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${spId}" name="表格"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
    `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridXml}</a:tblGrid>${trXml}</a:tbl>` +
    `</a:graphicData></a:graphic></p:graphicFrame>`
  );
}

function buildNotesSlideXml(notesText) {
  const lines = String(notesText || '').split('\n');
  const pXml = lines.map((line) =>
    `<a:p><a:r><a:rPr lang="zh-TW"/><a:t>${escXml(line)}</a:t></a:r></a:p>`
  ).join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="備忘稿"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
    '<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>' + pXml + '</p:txBody></p:sp>' +
    '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>'
  );
}

/**
 * 將簡報匯出為標準多頁 .pptx（含 slideMaster / slideLayout / theme / notesSlide / a:tbl / a:hlinkClick）
 */
export function exportPptxBytes(core) {
  const st = core.getState();
  const cx = Math.round((st.widthPt || 960) * EMU_PER_PT);
  const cy = Math.round((st.heightPt || 540) * EMU_PER_PT);
  const files = [
    ['ppt/theme/theme1.xml', MINIMAL_THEME_XML],
    ['ppt/slideMasters/slideMaster1.xml', MINIMAL_SLIDE_MASTER_XML],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', MINIMAL_SLIDE_MASTER_RELS],
    ['ppt/slideLayouts/slideLayout1.xml', MINIMAL_SLIDE_LAYOUT_XML],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', MINIMAL_SLIDE_LAYOUT_RELS],
  ];
  const slideOverrides = [];
  const presRels = [
    '<Relationship Id="rIdMaster1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    '<Relationship Id="rIdTheme1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>',
  ];
  const sldIds = [];
  let mediaSeq = 1;

  for (let i = 0; i < st.slides.length; i++) {
    const slide = st.slides[i];
    const num = i + 1;
    const relId = `rId${num}`;
    slideOverrides.push(`<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
    presRels.push(`<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${num}.xml"/>`);
    sldIds.push(`<p:sldId id="${255 + num}" r:id="${relId}"/>`);

    const slideRels = [
      '<Relationship Id="rIdLayout1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>',
    ];
    const shapesXml = [];
    let spId = 2;
    let hlinkSeq = 1;

    for (const el of slide.elements) {
      if (el.kind === 'unsupported') continue;

      const x = Math.round((el.x || 0) * EMU_PER_PT);
      const y = Math.round((el.y || 0) * EMU_PER_PT);
      const w = Math.max(127000, Math.round((el.w || 200) * EMU_PER_PT));
      const h = Math.max(127000, Math.round((el.h || 60) * EMU_PER_PT));

      if (el.kind === 'table') {
        shapesXml.push(buildTableGraphicFrameXml(el, spId++, x, y, w, h));
        continue;
      }

      if (el.kind === 'image' && el.imageDataUrl && el.imageDataUrl.startsWith('data:image/')) {
        const m = el.imageDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/);
        const ext = m ? EXPORT_IMAGE_EXT_MAP[m[1].toLowerCase()] : null;
        if (m && ext) {
          const mName = `image${mediaSeq++}.${ext}`;
          const imgBytes = typeof Buffer !== 'undefined'
            ? new Uint8Array(Buffer.from(m[2], 'base64'))
            : Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
          files.push([`ppt/media/${mName}`, imgBytes]);
          const imgRid = `rIdImg${spId}`;
          slideRels.push(`<Relationship Id="${imgRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mName}"/>`);
          shapesXml.push(
            `<p:pic><p:nvPicPr><p:cNvPr id="${spId++}" name="圖片"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
            `<p:blipFill><a:blip r:embed="${imgRid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
            `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
          );
          continue;
        }
      }

      const prst = el.kind === 'ellipse' ? 'ellipse' : 'rect';
      const fillHex = /^#[0-9a-fA-F]{6}$/.test(el.fill || '') ? el.fill.slice(1).toUpperCase() : null;
      const fillXml = fillHex ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>` : '<a:noFill/>';
      const strokeHex = /^#[0-9a-fA-F]{6}$/.test(el.stroke || '') ? el.stroke.slice(1).toUpperCase() : null;
      const lnXml = strokeHex ? `<a:ln w="19050"><a:solidFill><a:srgbClr val="${strokeHex}"/></a:solidFill></a:ln>` : '';
      const colorHex = /^#[0-9a-fA-F]{6}$/.test(el.color || '') ? el.color.slice(1).toUpperCase() : '111827';
      const sz = Math.round((el.fontSize || 20) * 100);
      const bAttr = el.bold ? ' b="1"' : '';
      const iAttr = el.italic ? ' i="1"' : '';

      let pXml;
      const paraPlain = Array.isArray(el.paragraphs)
        ? el.paragraphs.map((p) => (p.runs || []).map((r) => r.text || '').join('')).join('\n')
        : null;
      if (Array.isArray(el.paragraphs) && el.paragraphs.length > 0 && paraPlain === String(el.text || '')) {
        pXml = el.paragraphs.map((p) => {
          const algn = p.align === 'center' ? ' ctr' : (p.align === 'right' ? ' r' : (p.align === 'justify' ? ' just' : ''));
          const pPr = algn ? `<a:pPr algn="${algn.trim()}"/>` : '';
          const runsXml = (p.runs || []).map((r) => {
            const rColor = /^#[0-9a-fA-F]{6}$/.test(r.color || '') ? r.color.slice(1).toUpperCase() : colorHex;
            const rSz = Math.round((r.fontSize || el.fontSize || 20) * 100);
            const rB = r.bold ? ' b="1"' : '';
            const rI = r.italic ? ' i="1"' : '';
            let hlXml = '';
            if (r.hyperlink) {
              const hlRid = `rIdHl${hlinkSeq++}`;
              // 內部跳頁目標（importPptxBytes 標記 hyperlinkInternal）寫回時不得帶
              // TargetMode="External"，否則跳頁連結變成指向本機檔案路徑的外部連結。
              const target = String(r.hyperlink);
              const internal = r.hyperlinkInternal === true
                || /^ppt\/slides\/slide\d+\.xml$/i.test(target)
                || /^#/.test(target);
              slideRels.push(
                `<Relationship Id="${hlRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escXml(target)}"${internal ? '' : ' TargetMode="External"'}/>`
              );
              hlXml = `<a:hlinkClick r:id="${hlRid}"/>`;
            }
            return `<a:r><a:rPr lang="zh-TW" sz="${rSz}"${rB}${rI}><a:solidFill><a:srgbClr val="${rColor}"/></a:solidFill>${hlXml}</a:rPr><a:t>${escXml(r.text || '')}</a:t></a:r>`;
          }).join('');
          return `<a:p>${pPr}${runsXml}</a:p>`;
        }).join('');
      } else {
        const algnAttr = el.align === 'center' ? ' ctr' : (el.align === 'right' ? ' r' : (el.align === 'justify' ? ' just' : ''));
        const pPr = algnAttr ? `<a:pPr algn="${algnAttr.trim()}"/>` : '';
        const lines = String(el.text || '').split('\n');
        pXml = lines.map((line) =>
          `<a:p>${pPr}<a:r><a:rPr lang="zh-TW" sz="${sz}"${bAttr}${iAttr}><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill></a:rPr><a:t>${escXml(line)}</a:t></a:r></a:p>`
        ).join('');
      }

      shapesXml.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="${spId++}" name="${el.kind === 'text' ? '文字方塊' : '形狀'}"/><p:cNvSpPr${el.kind === 'text' ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${fillXml}${lnXml}</p:spPr>` +
        `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${pXml}</p:txBody></p:sp>`
      );
    }

    // C2：有講者備忘稿時寫出 notesSlide part 與雙向關聯
    const notesText = String(slide.notes || '').trim();
    if (notesText.length > 0) {
      slideOverrides.push(`<Override PartName="/ppt/notesSlides/notesSlide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`);
      slideRels.push(`<Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${num}.xml"/>`);
      files.push([`ppt/notesSlides/notesSlide${num}.xml`, buildNotesSlideXml(notesText)]);
      files.push([
        `ppt/notesSlides/_rels/notesSlide${num}.xml.rels`,
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${num}.xml"/>` +
          '</Relationships>',
      ]);
    }

    const bgHex = /^#[0-9a-fA-F]{6}$/.test(slide.background || '') ? slide.background.slice(1).toUpperCase() : 'FFFFFF';
    const slideXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
      `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapesXml.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;

    files.push([`ppt/slides/slide${num}.xml`, slideXml]);
    files.push([
      `ppt/slides/_rels/slide${num}.xml.rels`,
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + slideRels.join('') + '</Relationships>',
    ]);
  }

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpg" ContentType="image/jpeg"/>' +
    '<Default Extension="jpeg" ContentType="image/jpeg"/>' +
    '<Default Extension="gif" ContentType="image/gif"/>' +
    '<Default Extension="webp" ContentType="image/webp"/>' +
    '<Default Extension="svg" ContentType="image/svg+xml"/>' +
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    slideOverrides.join('') +
    '</Types>';

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
    '</Relationships>';

  const presXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster1"/></p:sldMasterIdLst>' +
    `<p:sldIdLst>${sldIds.join('')}</p:sldIdLst>` +
    `<p:sldSz cx="${cx}" cy="${cy}"/>` +
    '<p:notesSz cx="6858000" cy="9144000"/>' +
    '</p:presentation>';

  const presRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    presRels.join('') +
    '</Relationships>';

  return writeZipStore([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rootRels],
    ['ppt/presentation.xml', presXml],
    ['ppt/_rels/presentation.xml.rels', presRelsXml],
    ...files,
  ]);
}

export function exportSlidesHtml(core) {
  const st = core.getState();
  const w = st.widthPt || 960;
  const h = st.heightPt || 540;
  const slidesHtml = st.slides.map((s, idx) => {
    const els = s.elements.map((el) => {
      const style = `position:absolute;left:${(el.x / w) * 100}%;top:${(el.y / h) * 100}%;width:${(el.w / w) * 100}%;height:${(el.h / h) * 100}%;box-sizing:border-box;`;
      if (el.kind === 'image' && el.imageDataUrl && /^data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+$/.test(el.imageDataUrl)) {
        return `<img src="${escXml(el.imageDataUrl)}" alt="" style="${style}object-fit:contain;">`;
      }
      if (el.kind === 'table' && Array.isArray(el.rows)) {
        const rowsHtml = el.rows.map((r) =>
          '<tr>' + (Array.isArray(r) ? r : []).map((c) => `<td style="border:1px solid #cbd5e1;padding:4px 6px;">${escXml(c)}</td>`).join('') + '</tr>'
        ).join('');
        return `<div style="${style}overflow:auto;background:#fff;"><table style="width:100%;height:100%;border-collapse:collapse;font-size:12px;">${rowsHtml}</table></div>`;
      }
      if (el.kind === 'unsupported') {
        return `<div style="${style}border:2px dashed #d97706;background:#fff7ed;color:#9a3412;display:flex;align-items:center;justify-content:center;font-size:13px;padding:8px;text-align:center;">${escXml(el.placeholderLabel || '不支援的物件（無法編輯）')}</div>`;
      }
      const radius = el.kind === 'ellipse' ? 'border-radius:50%;' : 'border-radius:4px;';
      const fill = safeCssColor(el.fill, 'transparent');
      const stroke = safeCssColor(el.stroke, 'transparent');
      const color = safeCssColor(el.color, '#111827');
      const align = safeAlign(el.align);
      const bg = fill !== 'transparent' ? `background:${fill};` : '';
      const bd = stroke !== 'transparent' ? `border:2px solid ${stroke};` : '';
      const typo = `font-size:${Number(el.fontSize) || 20}px;font-weight:${el.bold ? 700 : 400};font-style:${el.italic ? 'italic' : 'normal'};color:${color};text-align:${align};white-space:pre-wrap;padding:6px 8px;overflow:hidden;`;
      return `<div style="${style}${radius}${bg}${bd}${typo}">${escXml(el.text || '')}</div>`;
    }).join('');
    const slideBg = safeCssColor(s.background, '#FFFFFF');
    return `<section class="slide${idx === 0 ? ' active' : ''}" style="background:${slideBg}">${els}</section>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="UTF-8">
<title>${escXml(st.fileName)}</title>
<style>
  html,body{margin:0;height:100%;background:#111827;display:flex;align-items:center;justify-content:center;font-family:"Noto Sans TC",system-ui,sans-serif;}
  .deck{position:relative;width:min(96vw,calc(92vh * ${w} / ${h}));aspect-ratio:${w} / ${h};box-shadow:0 16px 48px rgba(0,0,0,0.45);overflow:hidden;}
  .slide{display:none;position:relative;width:100%;height:100%;}
  .slide.active{display:block;}
  .nav{position:fixed;bottom:14px;left:50%;transform:translateX(-50%);color:#fff;background:rgba(0,0,0,0.6);padding:6px 14px;border-radius:20px;font-size:13px;}
</style>
</head>
<body>
<div class="deck">${slidesHtml}</div>
<div class="nav" id="nav">1 / ${st.slides.length}（方向鍵切換）</div>
<script>
let cur=0;const ss=document.querySelectorAll('.slide'),nav=document.getElementById('nav');
function show(i){cur=Math.max(0,Math.min(ss.length-1,i));ss.forEach((s,k)=>s.classList.toggle('active',k===cur));nav.textContent=(cur+1)+' / '+ss.length+'（方向鍵切換）';}
addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key===' '||e.key==='PageDown')show(cur+1);if(e.key==='ArrowLeft'||e.key==='PageUp')show(cur-1);});
</script>
</body>
</html>`;
}

export function exportSlidesMarkdown(core) {
  const st = core.getState();
  return st.slides.map((s, idx) => {
    const lines = s.elements.filter((e) => e.text).map((e) => e.text);
    const body = lines.join('\n\n');
    const note = s.notes ? `\n\n> 講者備忘：${s.notes}` : '';
    return `<!-- Slide ${idx + 1} -->\n${body}${note}`;
  }).join('\n\n---\n\n') + '\n';
}
