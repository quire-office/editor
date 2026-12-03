/**
 * PPTX Rust Wasm 延遲分塊適配器（`vendor/pkg-pptx/quire_web_pptx.js`）
 *
 * 設計原則：
 * 1. 按需動態載入（不進首包，Docs／首頁零負擔）。
 * 2. 若 `vendor/pkg-pptx/` 尚未部署（404／尚未發版 beta.21+），回傳 `null` 透明降級回 `js/qslides-pptx.js`。
 * 3. 若分塊已載入且 Rust 核心因格式非法／加密／DoS 深度超限拒絕該檔，則誠實拋錯，不靜默吞掉。
 */

const CHUNK_JS_URL = '../vendor/pkg-pptx/quire_web_pptx.js';
let _chunkPromise = null;
let _chunkUnavailable = false;

async function loadPptxWasmChunk() {
  if (_chunkUnavailable) return null;
  if (!_chunkPromise) {
    _chunkPromise = (async () => {
      try {
        const mod = await import(CHUNK_JS_URL);
        if (typeof mod.default === 'function') {
          await mod.default();
        }
        if (typeof mod.WasmPptxDoc !== 'function') {
          _chunkUnavailable = true;
          return null;
        }
        return mod;
      } catch {
        _chunkUnavailable = true;
        return null;
      }
    })();
  }
  return _chunkPromise;
}

function bytesToDataUrl(bytes, path) {
  const ext = String(path || '').split('.').pop()?.toLowerCase() || 'png';
  const mimeMap = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
  };
  const mime = mimeMap[ext] || 'application/octet-stream';
  let bin = '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) bin += String.fromCharCode(view[i]);
  return `data:${mime};base64,${btoa(bin)}`;
}

function mapSceneNodeToElement(node, idx, doc) {
  if (!node || typeof node !== 'object') return null;
  const id = `wasm-el-${idx}-${Math.random().toString(36).slice(2, 7)}`;
  const bbox = node.bbox || node.rect || { x: 40, y: 40, w: 300, h: 120 };
  const base = {
    id,
    x: Number(bbox.x ?? bbox.x_pt ?? 40),
    y: Number(bbox.y ?? bbox.y_pt ?? 40),
    w: Math.max(20, Number(bbox.w ?? bbox.w_pt ?? 240)),
    h: Math.max(16, Number(bbox.h ?? bbox.h_pt ?? 60)),
  };

  const kind = String(node.kind || node.type || 'text').toLowerCase();
  if (kind.includes('image') || kind.includes('picture')) {
    let imageDataUrl = '';
    const mediaPath = node.media_path || node.mediaPath;
    if (mediaPath && typeof doc.read_media === 'function') {
      try {
        const raw = doc.read_media(mediaPath);
        if (raw && raw.length) imageDataUrl = bytesToDataUrl(raw, mediaPath);
      } catch {
        // fallback to placeholder below
      }
    }
    if (imageDataUrl) {
      return { ...base, kind: 'image', imageDataUrl };
    }
    return { ...base, kind: 'unsupported', readonly: true, placeholderLabel: '[圖片資源]' };
  }

  if (kind.includes('table') && Array.isArray(node.rows)) {
    return {
      ...base,
      kind: 'table',
      readonly: true,
      rows: node.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [])),
    };
  }

  if (kind.includes('chart') || kind.includes('smartart') || kind.includes('ole') || kind.includes('unsupported')) {
    return {
      ...base,
      kind: 'unsupported',
      readonly: true,
      placeholderLabel: node.label || node.placeholderLabel || `[${kind}]`,
    };
  }

  const text = typeof node.text === 'string'
    ? node.text
    : Array.isArray(node.paragraphs)
      ? node.paragraphs.map((p) => (typeof p === 'string' ? p : p.text || '')).join('\n')
      : '';

  return {
    ...base,
    kind: kind.includes('ellipse') ? 'ellipse' : (kind.includes('rect') && !text ? 'rect' : 'text'),
    text,
    fontSize: Number(node.fontSize || node.font_size_pt || 20),
    color: node.color || '#1e293b',
    fill: node.fill || 'transparent',
    stroke: node.stroke || 'transparent',
    bold: Boolean(node.bold),
    italic: Boolean(node.italic),
    align: node.align || 'left',
  };
}

/**
 * 嘗試以 Rust `quire-web-pptx` 分塊解析 `.pptx`。
 * @returns {Promise<object|null>} 分塊未安裝時回傳 `null`；已安裝則回傳 QSlidesCore 簡報物件或誠實拋錯。
 */
export async function tryImportPptxViaWasm(bytes, fileName = 'presentation.pptx') {
  const mod = await loadPptxWasmChunk();
  if (!mod) return null;

  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const doc = new mod.WasmPptxDoc(view);
  try {
    const info = JSON.parse(doc.info_json() || '{}');
    const scenes = JSON.parse(doc.all_scenes_json() || '[]');
    const widthPt = Number(info.widthPt) > 0 ? Number(info.widthPt) : 960;
    const heightPt = Number(info.heightPt) > 0 ? Number(info.heightPt) : 540;

    const unsupported = [];
    const slides = (Array.isArray(scenes) ? scenes : []).map((sc, sIdx) => {
      const nodes = Array.isArray(sc.nodes) ? sc.nodes : (Array.isArray(sc.elements) ? sc.elements : []);
      const elements = nodes
        .map((n, eIdx) => mapSceneNodeToElement(n, eIdx, doc))
        .filter(Boolean);
      const slideUnsupported = elements.filter((e) => e.kind === 'unsupported' || e.kind === 'table');
      if (slideUnsupported.length) {
        unsupported.push({ slideIndex: sIdx, kinds: [...new Set(slideUnsupported.map((e) => e.kind))] });
      }
      return {
        id: `wasm-slide-${sIdx + 1}`,
        background: sc.background || sc.backgroundColor || '#FFFFFF',
        notes: typeof sc.notes === 'string' ? sc.notes : '',
        elements,
      };
    });

    if (!slides.length) {
      throw new Error('簡報不含任何可顯示投影片');
    }

    return {
      fileName: String(fileName || 'presentation.pptx'),
      widthPt,
      heightPt,
      slides,
      lossyImport: unsupported.length > 0 || (Array.isArray(info.diagnostics) && info.diagnostics.length > 0),
      unsupported,
      engineSource: 'rust-wasm-pptx',
    };
  } finally {
    if (typeof doc.free === 'function') doc.free();
  }
}

export function isPptxWasmAvailable() {
  return !_chunkUnavailable;
}
