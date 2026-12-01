/**
 * qslides-pptx.js — 零依賴 PPTX 匯入與多格式另存新檔模組（.pptx / .html / .md）
 *
 * 瀏覽器與 Node 皆可執行（瀏覽器採 DecompressionStream('deflate-raw')，
 * Node 自檢自動退回 zlib.inflateRawSync），嚴格零外部依賴。
 */

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder('utf-8', { fatal: false });
const EMU_PER_PT = 12700;

export const SLIDE_IMPORT_EXT_RE = /\.(pptx)$/i;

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

async function inflateRaw(compressed) {
  if (typeof DecompressionStream !== 'undefined') {
    try {
      const ds = new DecompressionStream('deflate-raw');
      const w = ds.writable.getWriter();
      w.write(compressed);
      w.close();
      const out = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(out);
    } catch {
      // Node 18 等環境 DecompressionStream 不支援 deflate-raw，自動改走 node:zlib
    }
  }
  const zlib = await import('node:zlib');
  return new Uint8Array(zlib.inflateRawSync(compressed));
}

async function readZipEntries(bytes) {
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
  const cdCount = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);

  const map = new Map();
  let off = cdOffset;
  for (let i = 0; i < cdCount && off + 46 <= u8.length; i++) {
    if (dv.getUint32(off, true) !== 0x02014B50) break;
    const flags = dv.getUint16(off + 8, true);
    if ((flags & 1) !== 0) throw new Error('此 PPTX 檔案已加密，不支援開啟加密簡報。');
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const lhOffset = dv.getUint32(off + 42, true);
    const name = TEXT_DEC.decode(u8.subarray(off + 46, off + 46 + nameLen));
    off += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    const lhNameLen = dv.getUint16(lhOffset + 26, true);
    const lhExtraLen = dv.getUint16(lhOffset + 28, true);
    const dataStart = lhOffset + 30 + lhNameLen + lhExtraLen;
    const slice = u8.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      map.set(name, slice);
    } else if (method === 8) {
      map.set(name, await inflateRaw(slice));
    }
  }
  return map;
}

function writeZipStore(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const nb = TEXT_ENC.encode(name);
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
  const clean = decodeURIComponent(String(target || ''));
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
  const re = /<Relationship\b([^>]*?)\/?>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const id = attrs.match(/\bId="([^"]+)"/i)?.[1];
    const type = attrs.match(/\bType="([^"]+)"/i)?.[1] || '';
    const target = attrs.match(/\bTarget="([^"]+)"/i)?.[1];
    const ext = /\bTargetMode="External"/i.test(attrs);
    if (!id || !target || ext) continue;
    const norm = normalizePath(baseDir, target);
    byId.set(id, { target: norm, type });
    byType.set(type.split('/').pop(), norm);
  }
  return { byId, byType };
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
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

/**
 * 匯入真實 .pptx 位元組，解析頁序、畫布尺寸、文字框、圖片與備忘稿
 */
export async function importPptxBytes(bytes, fileName = 'presentation.pptx') {
  const entries = await readZipEntries(bytes);
  const presBuf = entries.get('ppt/presentation.xml');
  if (!presBuf) throw new Error('缺少 ppt/presentation.xml，非有效的 PPTX 簡報檔。');
  const presXml = TEXT_DEC.decode(presBuf);

  const szM = presXml.match(/<p:sldSz\b([^>]*)\/?>/i);
  const cx = Number(szM?.[1]?.match(/\bcx="(\d+)"/i)?.[1] || 12192000);
  const cy = Number(szM?.[1]?.match(/\bcy="(\d+)"/i)?.[1] || 6858000);
  const widthPt = Math.round((cx / EMU_PER_PT) * 10) / 10;
  const heightPt = Math.round((cy / EMU_PER_PT) * 10) / 10;

  const presRelsBuf = entries.get('ppt/_rels/presentation.xml.rels');
  const presRels = presRelsBuf ? parseRels(TEXT_DEC.decode(presRelsBuf), 'ppt') : { byId: new Map(), byType: new Map() };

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
  let elUid = 1;

  for (let i = 0; i < slidePaths.length; i++) {
    const spath = slidePaths[i];
    const sxml = TEXT_DEC.decode(entries.get(spath));
    const sdir = spath.slice(0, spath.lastIndexOf('/'));
    const sname = spath.slice(spath.lastIndexOf('/') + 1);
    const srelsBuf = entries.get(`${sdir}/_rels/${sname}.rels`);
    const srels = srelsBuf ? parseRels(TEXT_DEC.decode(srelsBuf), sdir) : { byId: new Map(), byType: new Map() };

    const bgHex = sxml.match(/<p:bg\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
    const background = bgHex ? `#${bgHex}` : '#FFFFFF';
    const elements = [];

    // 1. 解析形狀／文字框 (<p:sp>)
    const spRe = /<p:sp\b[\s\S]*?<\/p:sp>/gi;
    let m;
    while ((m = spRe.exec(sxml)) !== null) {
      const blk = m[0];
      const offM = blk.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/i);
      const extM = blk.match(/<a:ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/i);
      const x = offM ? Number(offM[1]) / EMU_PER_PT : 64;
      const y = offM ? Number(offM[2]) / EMU_PER_PT : 72 + elements.length * 90;
      const w = extM ? Math.max(40, Number(extM[1]) / EMU_PER_PT) : Math.max(200, widthPt - 128);
      const h = extM ? Math.max(28, Number(extM[2]) / EMU_PER_PT) : 84;

      const paras = [];
      const pRe = /<a:p\b[\s\S]*?<\/a:p>/gi;
      let pm;
      while ((pm = pRe.exec(blk)) !== null) {
        const ts = [...pm[0].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)].map((x) => unescXml(x[1]));
        const line = ts.join('');
        if (line.length > 0) paras.push(line);
      }
      const text = paras.join('\n');
      const fillHex = blk.match(/<p:spPr\b[\s\S]*?<a:solidFill>[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
      const textHex = blk.match(/<a:rPr\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/i)?.[1];
      const szRaw = blk.match(/<a:rPr\b[^>]*\bsz="(\d+)"/i)?.[1];
      const bold = /<a:rPr\b[^>]*\bb="1"/i.test(blk);
      const italic = /<a:rPr\b[^>]*\bi="1"/i.test(blk);
      const prst = blk.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/i)?.[1] || '';

      if (!text && !fillHex) continue;
      const kind = !text && prst === 'ellipse' ? 'ellipse' : (!text ? 'rect' : 'text');
      elements.push({
        id: `imp_${elUid++}`,
        kind,
        x: Math.round(x),
        y: Math.round(y),
        w: Math.round(w),
        h: Math.round(h),
        text,
        fontSize: szRaw ? Math.max(10, Math.min(72, Math.round(Number(szRaw) / 100))) : (elements.length === 0 ? 28 : 18),
        bold,
        italic,
        color: textHex ? `#${textHex}` : '#111827',
        align: 'left',
        fill: fillHex ? `#${fillHex}` : 'transparent',
        stroke: 'transparent',
      });
    }

    // 2. 解析圖片 (<p:pic>)
    const picRe = /<p:pic\b[\s\S]*?<\/p:pic>/gi;
    while ((m = picRe.exec(sxml)) !== null) {
      const blk = m[0];
      const rid = blk.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/i)?.[1];
      const imgPath = rid && srels.byId.get(rid)?.target;
      const imgBuf = imgPath && entries.get(imgPath);
      const mime = mimeFromExt(imgPath);
      if (!imgBuf || !mime) continue;
      const offM = blk.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/i);
      const extM = blk.match(/<a:ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/i);
      elements.push({
        id: `imp_${elUid++}`,
        kind: 'image',
        x: offM ? Math.round(Number(offM[1]) / EMU_PER_PT) : 120,
        y: offM ? Math.round(Number(offM[2]) / EMU_PER_PT) : 120,
        w: extM ? Math.max(40, Math.round(Number(extM[1]) / EMU_PER_PT)) : 320,
        h: extM ? Math.max(40, Math.round(Number(extM[2]) / EMU_PER_PT)) : 220,
        text: '',
        fill: 'transparent',
        stroke: 'transparent',
        imageDataUrl: `data:${mime};base64,${bytesToBase64(imgBuf)}`,
      });
    }

    // 3. 講者備忘稿
    let notes = '';
    const notesPath = srels.byType.get('notesSlide');
    if (notesPath && entries.has(notesPath)) {
      const nxml = TEXT_DEC.decode(entries.get(notesPath));
      notes = [...nxml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/gi)].map((x) => unescXml(x[1])).join(' ').trim();
    }

    slides.push({ id: `imp_s_${i + 1}`, background, notes, elements });
  }

  return { fileName, widthPt, heightPt, slides };
}

/**
 * 將簡報匯出為標準多頁 .pptx（可由 PowerPoint、LibreOffice 與 Quire core/pptx 開啟）
 */
export function exportPptxBytes(core) {
  const st = core.getState();
  const cx = Math.round((st.widthPt || 960) * EMU_PER_PT);
  const cy = Math.round((st.heightPt || 540) * EMU_PER_PT);
  const files = [];
  const slideOverrides = [];
  const presRels = [];
  const sldIds = [];
  let mediaSeq = 1;

  for (let i = 0; i < st.slides.length; i++) {
    const slide = st.slides[i];
    const num = i + 1;
    const relId = `rId${num}`;
    slideOverrides.push(`<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
    presRels.push(`<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${num}.xml"/>`);
    sldIds.push(`<p:sldId id="${255 + num}" r:id="${relId}"/>`);

    const slideRels = [];
    const shapesXml = [];
    let spId = 2;

    for (const el of slide.elements) {
      const x = Math.round((el.x || 0) * EMU_PER_PT);
      const y = Math.round((el.y || 0) * EMU_PER_PT);
      const w = Math.max(127000, Math.round((el.w || 200) * EMU_PER_PT));
      const h = Math.max(127000, Math.round((el.h || 60) * EMU_PER_PT));

      if (el.kind === 'image' && el.imageDataUrl && el.imageDataUrl.startsWith('data:image/')) {
        const m = el.imageDataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.*)$/);
        if (m) {
          const ext = m[1] === 'jpeg' ? 'jpg' : m[1].replace(/\+xml$/, '');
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
      const lines = String(el.text || '').split('\n');
      const pXml = lines.map((line) =>
        `<a:p><a:r><a:rPr lang="zh-TW" sz="${sz}"${bAttr}${iAttr}><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill></a:rPr><a:t>${escXml(line)}</a:t></a:r></a:p>`
      ).join('');

      shapesXml.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="${spId++}" name="${el.kind === 'text' ? '文字方塊' : '形狀'}"/><p:cNvSpPr${el.kind === 'text' ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${fillXml}${lnXml}</p:spPr>` +
        `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${pXml}</p:txBody></p:sp>`
      );
    }

    const bgHex = /^#[0-9a-fA-F]{6}$/.test(slide.background || '') ? slide.background.slice(1).toUpperCase() : 'FFFFFF';
    const slideXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
      `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill></p:bgPr></p:bg>` +
      `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapesXml.join('')}</p:spTree></p:cSld></p:sld>`;

    files.push([`ppt/slides/slide${num}.xml`, slideXml]);
    if (slideRels.length > 0) {
      files.push([
        `ppt/slides/_rels/slide${num}.xml.rels`,
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + slideRels.join('') + '</Relationships>',
      ]);
    }
  }

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/>' +
    '<Default Extension="jpg" ContentType="image/jpeg"/>' +
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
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
    `<p:sldIdLst>${sldIds.join('')}</p:sldIdLst>` +
    `<p:sldSz cx="${cx}" cy="${cy}"/>` +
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
      if (el.kind === 'image' && el.imageDataUrl) {
        return `<img src="${el.imageDataUrl}" alt="" style="${style}object-fit:contain;">`;
      }
      const radius = el.kind === 'ellipse' ? 'border-radius:50%;' : 'border-radius:4px;';
      const bg = el.fill && el.fill !== 'transparent' ? `background:${el.fill};` : '';
      const bd = el.stroke && el.stroke !== 'transparent' ? `border:2px solid ${el.stroke};` : '';
      const typo = `font-size:${el.fontSize || 20}px;font-weight:${el.bold ? 700 : 400};font-style:${el.italic ? 'italic' : 'normal'};color:${el.color || '#111827'};text-align:${el.align || 'left'};white-space:pre-wrap;padding:6px 8px;overflow:hidden;`;
      return `<div style="${style}${radius}${bg}${bd}${typo}">${escXml(el.text || '')}</div>`;
    }).join('');
    return `<section class="slide${idx === 0 ? ' active' : ''}" style="background:${escXml(s.background || '#FFFFFF')}">${els}</section>`;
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
