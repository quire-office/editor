/**
 * XLSX Rust Wasm 延遲分塊適配器（`vendor/pkg-xlsx/quire_web_xlsx.js`）
 *
 * 設計原則：
 * 1. 按需動態載入（不進首包，Docs／首頁零負擔）。
 * 2. 若 `vendor/pkg-xlsx/` 尚未部署（404／尚未發版 beta.21+），回傳 `null` 透明降級回 `js/qsheet-xlsx.js`。
 * 3. 若分塊已載入且 Rust 核心拒絕非法活頁簿，則誠實拋錯。
 *
 * ★ 欄位映射的權威依據（t_17863f2f 實查改正，與 pptx-wasm-adapter.js 同一教訓）：
 *   本檔最初版照臆測形狀讀（`parsed.cells` 平鋪陣列／`c.value` 是字串／`parsed.merges`
 *   且欄名 r1/c1/r2/c2），引擎 `sheet_cells_json()` 實吐（core/xlsx/src/cells.rs）：
 *     · 儲存格在 `rows[].cells[]`（不是 `parsed.cells`——該鍵根本不存在）
 *     · `value` 是 Serde externally-tagged 列舉：{sharedString:{index,text}}／
 *       {number:{raw}}／{boolean:{raw}}／{error:{code}}／{formulaString:{raw}}／
 *       {dateSerial:{raw}}／{inlineString:{text,runs}}／{unknown:{t,raw}}／'Empty'
 *     · 合併在 `merge_cells`，欄名是 `min_row/min_col/max_row/max_col`
 *   ⇒ 臆測版在真分塊下必然：一個儲存格都讀不到（`parsed.cells` 為 undefined）、
 *   即使改對鍵名也會把 `value` 物件字串化成 `[object Object]` 進格子。用戶看到整片
 *   `[object Object]`，比降級更壞。本檔逐欄對齊引擎契約。
 *
 * ★ 與 JS 解析器**逐欄對齊**（t_17863f2f 驗收判準「內容與 JS 解析器結果逐欄對齊」）：
 *   同 raw 語義、同 style 詞彙、同 colWidths／rowHeights 換算尺、同 merges 欄名、
 *   **同 unsupported 記帳詞彙與 lossyImport 布爾態**。最後一條是安全關鍵：
 *   lossyImport 驅動外殼的「降唯讀＋禁覆寫原檔」閘門，判斷不一致會讓用戶在
 *   「該降唯讀的檔」上編輯並覆寫 → 未支援內容（圖表／批註／巨集）永久遺失。
 *   實測（corpus-xlsx 12 檔）：引擎不吐 part 清單、也不報 theme/邊框/保護的樣式表級
 *   旗標，若只靠引擎 JSON 記帳，會把 JS 判定 lossy 的檔報成乾淨（假綠），也會把
 *   JS 判定乾淨的檔報成 lossy（多鎖唯讀）。故本檔自行掃 ZIP 中央目錄的**檔名**
 *   （不解壓，~30 行），用與 js/qsheet-xlsx.js `detectUnsupportedParts` **逐字相同**的
 *   正則詞彙記帳。
 *
 * ★ 已知誠實缺口（PM 上報見 docs/reports/WASM_CHUNKS_LEDGER.md L3）：JS 另有三筆
 *   **樣式表級**記帳（themeColor／border／protection，來自它自己解析 styles.xml），
 *   引擎 `sheet_cells_json` 只吐解析後的 CellStyle、不吐這些 raw 旗標，膠水層也無
 *   對應方法 ⇒ 分塊路徑目前無法復現這三筆。後果是**偏寬**（該降唯讀的檔在 wasm 路
 *   徑可能仍可覆寫）。這正是分塊上線前必須由 PM 裁決的風險項，不准在此默默放行。
 */

// cache-skew 紅線（scripts/cache-skew-check.mjs）：同站 JS 一律命名空間匯入＋
// 解構，混合快取下缺符號只降級不整頁死（11-30 生產事故實錄，詳見 js/home.js 頭註）。
import * as xlsxMod from './qsheet-xlsx.js';
const XLSX_UNSUPPORTED_LABELS = xlsxMod.XLSX_UNSUPPORTED_LABELS || {};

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

// ── ZIP 中央目錄檔名掃描（只讀檔名，不解壓）────────────────────────────────
// 存在理由：JS 解析器的 unsupported 記帳源自「zip 成員清單＋工作表 XML 掃描」，
// 而引擎只吐已解析的模型、不吐 part 清單。要讓 lossyImport 判斷一致，就必須自己
// 拿到同一份清單。這裡掃的是 EOCD 指向的中央目錄（檔名區明文存放，與是否壓縮無關）。
function zipEntryNames(bytes) {
  const names = [];
  try {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    const sig = (o) => dv.getUint32(o, true);
    // 從尾端找 EOCD（'PK\x05\x06' → LE u32 0x06054b50），容忍最多 64KB archive comment。
    let eocd = -1;
    const lo = Math.max(0, u.byteLength - 65557);
    for (let i = u.byteLength - 22; i >= lo; i--) {
      if (sig(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return names;
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder('utf-8');
    for (let n = 0; n < count; n++) {
      // 中央目錄 'PK\x01\x02' → LE u32 0x02014b50；檔名在標頭後 46 位元組起。
      if (off + 46 > u.byteLength || sig(off) !== 0x02014b50) break;
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const cmtLen = dv.getUint16(off + 32, true);
      if (off + 46 + nameLen > u.byteLength) break;
      names.push(dec.decode(u.subarray(off + 46, off + 46 + nameLen)));
      off += 46 + nameLen + extraLen + cmtLen;
    }
  } catch {
    // 掃不到清單 → 回傳空陣列（記帳從寬＝與「引擎無資訊時不虛構」一致，不假紅）。
  }
  return names;
}

// 與 js/qsheet-xlsx.js 的 detectUnsupportedParts **逐字相同**的正則詞彙（該檔是權威；
// 這三份清單若漂移，tests/v12_wasm_chunks_parity_probe.mjs 的記帳對齊臂會翻紅）。
const XLSX_PART_KIND_PATTERNS = [
  ['chart', /^xl\/charts\/chart\d+\.xml$/i],
  ['vmlDrawing', /^xl\/drawings\/vmlDrawing/i],
  ['drawing', /^xl\/drawings\/drawing\d+\.xml$/i],
  ['image', /^xl\/media\/image/i],
  ['pivotTable', /^xl\/pivotTables\//i],
  ['pivotCache', /^xl\/pivotCache\//i],
  ['threadedComments', /^xl\/threadedComments\//i],
  ['comments', /^xl\/comments\d*\.xml$/i],
  ['slicer', /^xl\/slicers\//i],
  ['timeline', /^xl\/timelines\//i],
  ['oleObject', /^xl\/embeddings\//i],
  ['activeX', /^xl\/activeX\//i],
  ['queryTable', /^xl\/queryTables\//i],
  ['macro', /vbaProject\.bin$/i],
];
// JS 的 hardKinds（會觸發「0 格＋未支援＝拒開」的類別）——同一份黑名單，逐字照抄。
const XLSX_SOFT_KINDS = new Set(['conditionalFormat', 'dataValidation', 'hyperlink', 'border', 'protection', 'themeColor']);

function tallyUnsupportedParts(names) {
  const tally = new Map();
  const bump = (kind) => tally.set(kind, (tally.get(kind) || 0) + 1);
  for (const name of names) {
    for (const [kind, re] of XLSX_PART_KIND_PATTERNS) {
      if (re.test(name)) bump(kind);
    }
  }
  return tally;
}

// 工作表 XML 內聯特性（不是獨立 part，藏在 sheet XML 裡）。引擎的 sheet_cells_json
// 不吐這些原始標記，但 `workbook_model_json()` 的 content_types.overrides 有 part 路徑；
// 內聯三項（條件格式／資料驗證／超連結）引擎未暴露 ⇒ 記帳從缺，見檔頭 L3 誠實缺口。

// 引擎 Rgb(u32)（AARRGGBB）→ JS 解析器同形 '#RRGGBB' 大寫（rgbToHex 取 rgb 字串的
// 後 6 位元，故等價於捨 alpha 取低 24 位元）。Theme/Indexed 色 JS 解析器一律不收
// （themeColorUsed 記帳走 lossyImport），此處同口徑回 null，不虛構色值。
function rgbU32ToHex(u) {
  const n = Number(u);
  if (!Number.isFinite(n)) return null;
  return `#${((n >>> 0) & 0xffffff).toString(16).toUpperCase().padStart(6, '0')}`;
}
function colorToHex(color) {
  if (!color || typeof color !== 'object') return null;
  if (Number.isFinite(color.Rgb)) return rgbU32ToHex(color.Rgb);
  return null; // Theme/Indexed：與 JS 路徑一致——不猜
}

// value 列舉 → raw 字串（JS 解析器 raw 口徑：數字原樣、布林 'TRUE'/'FALSE'、
// 共享字串取 text、錯誤碼原樣、懸空 SST 索引＝空字串不虛構）。
function rawFromValue(value) {
  if (!value || value === 'Empty') return '';
  if (typeof value === 'string') return '';
  if (value.sharedString) return typeof value.sharedString.text === 'string' ? value.sharedString.text : '';
  if (value.inlineString) return typeof value.inlineString.text === 'string' ? value.inlineString.text : '';
  if (value.number) return String(value.number.raw ?? '');
  if (value.boolean) return String(value.boolean.raw) === '1' ? 'TRUE' : 'FALSE';
  if (value.error) return String(value.error.code ?? '');
  if (value.formulaString) return String(value.formulaString.raw ?? '');
  if (value.dateSerial) return String(value.dateSerial.raw ?? '');
  if (value.unknown) return String(value.unknown.raw ?? '');
  return '';
}

// num_fmt → JS style.numFmt 語彙（JS 端把 numFmtId／自訂代碼折成 percent/number/
// int/date/datetime/time；引擎直接給 category 與 format_code，這裡按同一個詞表折）。
function numFmtFromEngine(nf) {
  if (!nf) return null;
  const cat = String(nf.category || 'General');
  const code = String(nf.format_code || '');
  if (cat === 'Date') return /[:h s]/i.test(code.replace(/\[[^\]]*\]/g, '')) && /[ymd]/i.test(code) ? 'datetime' : (/[:hs]/i.test(code.replace(/\[[^\]]*\]/g, '')) ? 'time' : 'date');
  if (cat === 'Time') return 'time';
  if (cat === 'Percentage') return 'percent';
  if (cat === 'Number') return /,##/.test(code) ? 'number' : null;
  if (cat === 'General' || !code || code === 'General') return null;
  // 其餘（Currency/Scientific/自訂）：JS 路徑「語意不確定的東西不假裝支援」→ 不猜。
  return null;
}

// 引擎 style（core/xlsx 的 CellStyle 投影）→ JS cell.style 詞彙。
// JS 只收 bold/italic/underline/color/fontSize(≠11)/fontFamily/bg/align/numFmt，
// 其餘（邊框、保護、theme 色）由 lossyImport 記帳——此處同紀律，不私自擴充。
function styleFromEngine(st) {
  const style = {};
  const f = st && st.font;
  if (f) {
    if (f.bold) style.bold = true;
    if (f.italic) style.italic = true;
    if (f.underline) style.underline = true;
    const c = colorToHex(f.color);
    if (c) style.color = c;
    if (Number.isFinite(f.size_pt) && f.size_pt !== 11) style.fontSize = f.size_pt;
    if (f.name) style.fontFamily = f.name;
  }
  const fill = st && st.fill;
  if (fill && String(fill.pattern_type || '').toLowerCase() === 'solid') {
    const bg = colorToHex(fill.fg_color);
    if (bg) style.bg = bg;
  }
  const al = st && st.alignment;
  if (al) {
    const h = String(al.horizontal || '').toLowerCase();
    if (h === 'center' || h === 'right' || h === 'left') style.align = h;
  }
  const nf = numFmtFromEngine(st && st.num_fmt);
  if (nf) style.numFmt = nf;
  return style;
}

/**
 * 嘗試以 Rust `quire-web-xlsx` 分塊解析 `.xlsx` 活頁簿。
 * @returns {Promise<object|null>} 分塊未安裝時回傳 `null`；已安裝則回傳 QSheetCore 活頁簿結構。
 */
export async function tryImportXlsxViaWasm(bytes, fileName = 'workbook.xlsx', createEmptySheetFn = null) {
  // 混合快取守門：舊版 qsheet-xlsx.js 若無黑名單常數，本檔的 S9-01 紅線會變成
  // 「hardKinds 恆空 → 不拒開」＝比降級更壞（開空白檔再存檔蓋掉原檔）。
  // 此時誠實回 null 走 JS 路徑（該路徑自帶同一條紅線），不用殘缺黑名單硬跑。
  if (!Object.keys(XLSX_UNSUPPORTED_LABELS).length) {
    console.warn('[xlsx-wasm] 缺 XLSX_UNSUPPORTED_LABELS（混合快取殘留），分塊路徑降級回 JS 解析');
    return null;
  }
  const mod = await loadXlsxWasmChunk();
  if (!mod) return null;

  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const doc = new mod.WasmXlsxDoc(view);
  try {
    const model = JSON.parse(doc.workbook_model_json() || '{}');
    const sheetDefs = Array.isArray(model.sheets) ? model.sheets : [];
    if (!sheetDefs.length) return null;

    // 記帳起點：ZIP 中央目錄的 part 清單（與 JS 同源同詞彙）。
    const tally = tallyUnsupportedParts(zipEntryNames(view));
    const sheets = [];
    for (const [idx, sd] of sheetDefs.entries()) {
      const name = String(sd.name || `工作表${idx + 1}`);
      const s = typeof createEmptySheetFn === 'function'
        ? createEmptySheetFn(name)
        : { name, cells: new Map(), colWidths: new Map(), rowHeights: new Map(), merges: [] };

      const cellsJson = doc.sheet_cells_json(name);
      if (!cellsJson) { tally.set('unreadableSheet', (tally.get('unreadableSheet') || 0) + 1); sheets.push(s); continue; }
      const parsed = JSON.parse(cellsJson);

      // 儲存格：rows[].cells[]（引擎形態），逐格折成 JS 的 {raw, style}。
      for (const row of (Array.isArray(parsed.rows) ? parsed.rows : [])) {
        if (Number.isFinite(row.height) && row.height > 0 && s.rowHeights) {
          // JS 解析器同尺：pt→px（×1.333）並夾在 20~240。
          s.rowHeights.set(row.number, Math.max(20, Math.min(240, Math.round(row.height * 1.333))));
        }
        for (const c of (Array.isArray(row.cells) ? row.cells : [])) {
          const r = Number(c.row || 0);
          const col = Number(c.col || 0);
          if (r <= 0 || col <= 0) continue;
          const formula = c.formula && typeof c.formula.text === 'string' ? c.formula.text : '';
          const raw = formula ? `=${formula.replace(/^=/, '')}` : rawFromValue(c.value);
          if (raw === '') continue; // 空值不進 Map（JS 解析器同口徑：raw==='' 即略過）
          s.cells.set(`${r},${col}`, { raw, style: styleFromEngine(c.style) });
        }
      }

      // 合併：引擎 merge_cells{min_row,min_col,max_row,max_col} → 外殼 {r1,c1,r2,c2}。
      for (const m of (Array.isArray(parsed.merge_cells) ? parsed.merge_cells : [])) {
        if (m && m.min_row && m.min_col && m.max_row && m.max_col) {
          s.merges.push({ r1: m.min_row, c1: m.min_col, r2: m.max_row, c2: m.max_col });
        }
      }

      // 欄寬：引擎 cols[{min,max,width(字元寬)}] → JS 的 px（同尺：round(w*7.5+12)
      // 夾 40~480，並保留 JS 端「單區間最多展開 200 欄」的防火護欄）。
      if (s.colWidths) {
        for (const cw of (Array.isArray(parsed.cols) ? parsed.cols : [])) {
          const min = Number(cw.min);
          const max = Number(cw.max);
          const w = Number(cw.width);
          if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(w)) continue;
          const px = Math.max(40, Math.min(480, Math.round(w * 7.5 + 12)));
          for (let c = min; c <= Math.min(max, min + 200); c++) s.colWidths.set(c, px);
        }
      }
      if (parsed.truncated) tally.set('truncatedSheet', (tally.get('truncatedSheet') || 0) + 1);
      sheets.push(s);
    }

    // ── 紅線判定：與 js/qsheet-xlsx.js 的 S9-01（3）同一條規則、同一份黑名單 ──
    // 容器明顯有內容（圖表／圖片／樞紐／巨集…）卻解析出 0 格 → 開檔顯示空白、
    // 存檔即蓋掉原檔＝不可逆遺失。分塊路徑必須同樣拒開，不得比 JS 寬。
    const unsupported = [...tally.entries()].map(([kind, count]) => ({ kind, count }));
    const totalCells = sheets.reduce((n, s) => n + s.cells.size, 0);
    const hardKinds = unsupported.filter((u) => !XLSX_SOFT_KINDS.has(u.kind) && XLSX_UNSUPPORTED_LABELS[u.kind]);
    if (totalCells === 0 && hardKinds.length > 0) {
      const labels = hardKinds.map((u) => XLSX_UNSUPPORTED_LABELS[u.kind] || u.kind);
      const err = new Error(
        `無法開啟此檔案：偵測到 ${labels.join('、')}，但本編輯器讀不到任何可顯示的儲存格（0 格）。`
        + '為避免存檔時以空白內容覆蓋原檔造成資料遺失，已拒絕開啟。請改用 Excel/LibreOffice 編輯此檔。');
      err.code = 'EMPTY_OR_UNSUPPORTED_XLSX';
      err.unsupported = unsupported;
      throw err;
    }

    return {
      fileName: String(fileName || 'workbook.xlsx'),
      sheets,
      unsupported,
      // 與 JS 同式：`unsupported.length > 0`（不是只有 hardKinds）。
      lossyImport: unsupported.length > 0,
      engineSource: 'rust-wasm-xlsx',
    };
  } finally {
    if (typeof doc.free === 'function') doc.free();
  }
}

export function isXlsxWasmAvailable() {
  return !_chunkUnavailable;
}
