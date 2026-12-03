/**
 * XLSX Rust Wasm 延遲分塊適配器（`vendor/pkg-xlsx/quire_web_xlsx.js`）
 *
 * 設計原則：
 * 1. 按需動態載入（不進首包，Docs／首頁零負擔）。
 * 2. 若 `vendor/pkg-xlsx/` 尚未部署（404／尚未發版 beta.21+），回傳 `null` 透明降級回 `js/qsheet-xlsx.js`。
 * 3. 若分塊已載入且 Rust 核心拒絕非法活頁簿，則誠實拋錯。
 */

const CHUNK_JS_URL = '../vendor/pkg-xlsx/quire_web_xlsx.js';
let _chunkPromise = null;
let _chunkUnavailable = false;

async function loadXlsxWasmChunk() {
  if (_chunkUnavailable) return null;
  if (!_chunkPromise) {
    _chunkPromise = (async () => {
      try {
        const mod = await import(CHUNK_JS_URL);
        if (typeof mod.default === 'function') {
          await mod.default();
        }
        if (typeof mod.WasmXlsxDoc !== 'function') {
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

/**
 * 嘗試以 Rust `quire-web-xlsx` 分塊解析 `.xlsx` 活頁簿。
 * @returns {Promise<object|null>} 分塊未安裝時回傳 `null`；已安裝則回傳 QSheetCore 活頁簿結構。
 */
export async function tryImportXlsxViaWasm(bytes, fileName = 'workbook.xlsx', createEmptySheetFn = null) {
  const mod = await loadXlsxWasmChunk();
  if (!mod) return null;

  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const doc = new mod.WasmXlsxDoc(view);
  try {
    const model = JSON.parse(doc.workbook_model_json() || '{}');
    const sheetDefs = Array.isArray(model.sheets) ? model.sheets : [];
    if (!sheetDefs.length) return null;

    const sheets = sheetDefs.map((sd, idx) => {
      const name = String(sd.name || `工作表${idx + 1}`);
      const s = typeof createEmptySheetFn === 'function'
        ? createEmptySheetFn(name)
        : { name, cells: new Map(), colWidths: new Map(), rowHeights: new Map(), merges: [] };

      const cellsJson = doc.sheet_cells_json(name);
      if (cellsJson) {
        const parsed = JSON.parse(cellsJson);
        const cells = Array.isArray(parsed.cells) ? parsed.cells : [];
        for (const c of cells) {
          const r = Number(c.row || c.r || 0);
          const col = Number(c.col || c.c || 0);
          if (r <= 0 || col <= 0) continue;
          const raw = c.formula ? `=${String(c.formula).replace(/^=/, '')}` : String(c.value ?? c.raw ?? '');
          const style = {};
          if (c.bold) style.bold = true;
          if (c.italic) style.italic = true;
          if (c.bg) style.bg = c.bg;
          if (c.color) style.color = c.color;
          if (c.align) style.align = c.align;
          s.cells.set(`${r},${col}`, { raw, style });
        }
        if (Array.isArray(parsed.merges)) {
          for (const m of parsed.merges) {
            if (m && m.r1 && m.c1 && m.r2 && m.c2) s.merges.push(m);
          }
        }
      }
      return s;
    });

    return {
      fileName: String(fileName || 'workbook.xlsx'),
      sheets,
      engineSource: 'rust-wasm-xlsx',
    };
  } finally {
    if (typeof doc.free === 'function') doc.free();
  }
}

export function isXlsxWasmAvailable() {
  return !_chunkUnavailable;
}
