/**
 * PPTX Rust Wasm 延遲分塊適配器（`vendor/pkg-pptx/quire_web_pptx.js`）
 *
 * 設計原則：
 * 1. 按需動態載入（不進首包，Docs／首頁零負擔）。
 * 2. 若 `vendor/pkg-pptx/` 尚未部署（404／尚未發版 beta.21+），回傳 `null` 透明降級回 `js/qslides-pptx.js`。
 * 3. 若分塊已載入且 Rust 核心因格式非法／加密／DoS 深度超限拒絕該檔，則誠實拋錯，不靜默吞掉。
 *
 * ★ 欄位映射的權威依據（t_17863f2f 實查改正，不得再憑空想像）：
 *   本檔最初版照「臆測的節點形狀」寫（`node.bbox`／`kind:'image'`／`node.rows` 為
 *   字串二維陣列／`node.text` 直接是字串），而引擎 `SlideScene v1`
 *   （core/pptx/src/scene.rs 的 Serde 契約）實際吐的是 `transform.x_pt`／
 *   `kind:'Shape'|'Picture'|'Table'|'Chart'|'SmartArt'|'OleObject'|'Group'`／
 *   `text_body.paragraphs[].runs[].text`／`table.rows[][]` 每格是 TableCell／`image_part`。
 *   兩套欄位名**零重疊** ⇒ 真分塊在場時每個節點都掉進兜底分支：文字全空、座標全部
 *   退回預設 40/40、表格分支（要求 `Array.isArray(node.rows)`）永不命中。用戶開檔
 *   「成功」但畫面一片空白——比 404 更壞，因為它沒有任何錯誤訊號。
 *   t_4cd2c711 的 W3 綠燈看得見內容，是因為那支 stub 照臆測形狀寫；它證的是
 *   「adapter 讀得懂自己編的形狀」，不是「adapter 讀得懂引擎」。本檔現逐欄對齊
 *   `core/pptx/src/scene.rs`，並與 JS 解析器 `js/qslides-pptx.js` 的產出**逐欄對齊**
 *   （同 prst→kind 規則、同 #RRGGBB 大寫色值、同四捨五入、同 unsupported 記帳口徑），
 *   兩條路徑開同一份檔才會得到同一個畫面——這是「真分塊在場」臂的判準前提。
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

// 引擎以 u32 ARGB 承色（Fill::Solid{argb}／SlideRun::color_argb／Stroke::color_argb）。
// JS 解析器產 '#RRGGBB' 大寫（extractColorFromFill），此處取同形：捨 alpha、低 24 位元
// 轉大寫十六進位。不對齊會讓同一份檔得到 '#AARRGGBB'——CSS 不一定吃、且與 JS 路徑比對恆紅。
function argbToHex(argb) {
  const n = Number(argb);
  if (!Number.isFinite(n)) return null;
  const rgb = (n >>> 0) & 0xffffff;
  return `#${rgb.toString(16).toUpperCase().padStart(6, '0')}`;
}

// Fill 是 externally tagged enum：'None'（字串）或 {Solid:{argb}}。
function fillToCss(fill, fallback = 'transparent') {
  if (!fill || fill === 'None') return fallback;
  if (typeof fill === 'object' && fill.Solid && Number.isFinite(fill.Solid.argb)) {
    return argbToHex(fill.Solid.argb) || fallback;
  }
  return fallback;
}

// align：引擎直存 OOXML 的 ST_TextAlignType（l/ctr/r/just），JS 解析器折成
// left/center/right/justify——不對齊就會出現「同一份檔兩條路徑對齊不同」。
function alignToCss(a) {
  const v = String(a || '').toLowerCase();
  if (v === 'ctr' || v === 'center') return 'center';
  if (v === 'r' || v === 'right') return 'right';
  if (v === 'just' || v === 'justify') return 'justify';
  return 'left';
}

// 文字投影：段落→行（多 run 串接）、空行略過，與 JS 解析器 plainLines.join('\n') 同形。
function textFromTextBody(tb) {
  const paras = Array.isArray(tb?.paragraphs) ? tb.paragraphs : [];
  const lines = [];
  for (const p of paras) {
    const runs = Array.isArray(p?.runs) ? p.runs : [];
    const line = runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('');
    if (line.length > 0) lines.push(line);
  }
  return lines.join('\n');
}

// 首個有文字的 run 提供顏色／字級（JS 的 firstTextColor／firstFontSize 口徑，且字級取整），
// 任意 run 粗體或斜體即整塊標記（anyBold／anyItalic 口徑）。
function runStyle(tb) {
  const paras = Array.isArray(tb?.paragraphs) ? tb.paragraphs : [];
  let color = null;
  let fontSize = null;
  let bold = false;
  let italic = false;
  let align = 'left';
  for (const p of paras) {
    for (const r of (Array.isArray(p?.runs) ? p.runs : [])) {
      if (typeof r?.text !== 'string' || r.text.length === 0) continue;
      if (!color && r.color_argb != null) color = argbToHex(r.color_argb);
      if (!fontSize && Number.isFinite(r.size_pt)) fontSize = Math.round(r.size_pt);
      if (r.bold) bold = true;
      if (r.italic) italic = true;
    }
    const pAlign = alignToCss(p?.align);
    if (align === 'left' && pAlign !== 'left') align = pAlign;
  }
  return { color, fontSize, bold, italic, align };
}

// 幾何判定與 JS 解析器同規則：ellipse→'ellipse'；無文字→'rect'；有文字→'text'。
// 引擎把 prstGeom 折成 geometry：'Rect'|'RoundRect'|'Ellipse'|{Preset:"..."}。
function geometryKind(geometry, text) {
  const g = typeof geometry === 'string'
    ? geometry
    : (geometry && typeof geometry === 'object' ? Object.keys(geometry)[0] : '');
  if (String(g).toLowerCase().includes('ellipse')) return 'ellipse';
  return text ? 'text' : 'rect';
}

// transform 已是 pt（x_pt/y_pt/w_pt/h_pt，f32）。JS 路徑一律 Math.round，且**依元素別
// 施加不同的最小尺寸下限**（js/qslides-pptx.js：形狀 40/28、圖片 40/40、表格 80/48、
// 不支援框架 120/60）。這裡逐別同尺——小數或下限差會讓「逐欄對齊」的機械比對永遠紅，
// 而紅燈會掩蓋真的內容差異。下限語義是「外殼的最小可編輯框」，不是文件真值。
//
// ★ 誠實標注（L1，PM 上報見 docs/reports/WASM_CHUNKS_LEDGER.md）：JS 這些下限是
//   **丟真值**。實測 gate_honesty_sample.pptx s0e0 的形狀真實高度 16pt，JS 報 28，
//   引擎給的是真值 16。本適配器選擇**貼 JS**（啟用鏈必須是用戶無感的路徑切換，
//   不准在啟用 PR 裡夾帶渲染變更），並在總帳記下「引擎較準」的實測證據，交由後續
//   卡片決定是否改採引擎真值。此處不得「順手修正」。
function transformRect(t) {
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    x: Math.round(num(t?.x_pt, 40)),
    y: Math.round(num(t?.y_pt, 40)),
    w: Math.round(num(t?.w_pt, 240)),
    h: Math.round(num(t?.h_pt, 60)),
  };
}
// 依元素別施加 JS 同尺下限（見上註 L1）。
function clampRect(rect, minW, minH) {
  return { ...rect, w: Math.max(minW, rect.w), h: Math.max(minH, rect.h) };
}

let _elSeq = 0;

/**
 * 單一節點 → QSlidesCore 元素。回傳 null 代表「不進畫面」（純裝飾空形狀），
 * 但必須已把理由記進 unsupportedKinds（誠實記帳，與 JS 解析器同紀律）。
 */
function mapSceneNodeToElement(node, ctx) {
  if (!node || typeof node !== 'object') return null;
  const kind = String(node.kind || '');
  // base 不預設下限——JS 解析器的下限是**依元素別**不同（見 transformRect 上方註解），
  // 統一套一個下限會把兩邊都對不上。各分支自行 clampRect。
  const rawRect = transformRect(node.transform);
  // 圖片與純裝飾占位：JS 40/40（parsePicElement）。
  const base = { id: `wasm-el-${++_elSeq}`, ...clampRect(rawRect, 40, 40) };

  if (kind === 'Picture') {
    const part = typeof node.image_part === 'string' ? node.image_part : '';
    let imageDataUrl = '';
    if (part && typeof ctx.doc.read_media === 'function') {
      try {
        const raw = ctx.doc.read_media(part);
        if (raw && raw.length) imageDataUrl = bytesToDataUrl(raw, part);
      } catch {
        // 讀不到媒體位元組 → 退回佔位框（已記帳，不靜默消失）
      }
    }
    if (imageDataUrl) {
      return { ...base, kind: 'image', text: '', fill: 'transparent', stroke: 'transparent', imageDataUrl };
    }
    ctx.unsupportedKinds.add('image-format');
    return {
      ...base, kind: 'unsupported', readonly: true, unsupportedKind: 'image-format',
      text: '不支援的圖片格式（無法顯示或編輯）',
    };
  }

  if (kind === 'Table') {
    // 引擎 TableData：{col_widths_pt,row_heights_pt,rows:[[TableCell]]}，
    // 每格 TableCell 的文字在 text_body——不是臆測版的「字串二維陣列」。
    const rowsSrc = Array.isArray(node.table?.rows) ? node.table.rows : [];
    const rows = rowsSrc.map((r) => (Array.isArray(r) ? r.map((cell) => textFromTextBody(cell?.text_body)) : []));
    if (!rows.length) {
      ctx.unsupportedKinds.add('table');
      return { ...base, kind: 'unsupported', readonly: true, unsupportedKind: 'table', text: '空表格（無儲存格）' };
    }
    ctx.unsupportedKinds.add('table'); // 與 JS 解析器同：表格唯讀故記帳
    return {
      ...base, ...clampRect(rawRect, 80, 48), kind: 'table', readonly: true, rows,
      text: rows.map((r) => r.join('\t')).join('\n'),
      fontSize: 13, bold: false, italic: false, color: '#111827', align: 'left',
      fill: '#FFFFFF', stroke: '#CBD5E1',
    };
  }

  if (kind === 'Chart' || kind === 'SmartArt' || kind === 'OleObject' || kind === 'UnknownGraphic') {
    const map = {
      Chart: ['chart', '不支援的圖表物件（無法編輯）'],
      SmartArt: ['smartart', '不支援的 SmartArt 圖示（無法編輯）'],
      OleObject: ['ole', '不支援的嵌入物件（無法編輯）'],
      UnknownGraphic: ['graphicFrame', '不支援的圖形框架物件（無法編輯）'],
    };
    const [uKind, label] = map[kind] || ['graphicFrame', '不支援的圖形框架物件（無法編輯）'];
    ctx.unsupportedKinds.add(uKind);
    return {
      ...base, ...clampRect(rawRect, 120, 60), kind: 'unsupported', readonly: true, unsupportedKind: uKind,
      placeholderLabel: label, text: '', fontSize: 13, bold: false, italic: false,
      color: '#9A3412', align: 'center', fill: '#FFF7ED', stroke: '#D97706',
    };
  }

  // Shape（Group 由 flattenSceneNodes 先行展開，不會走到這裡）
  const text = textFromTextBody(node.text_body);
  const fill = fillToCss(node.fill);
  if (!text && fill === 'transparent') {
    // 無文字又無實色：JS 解析器丟棄並記 shape-effect，此處同口徑。
    ctx.unsupportedKinds.add('shape-effect');
    return null;
  }
  const st = runStyle(node.text_body);
  const el = {
    // 形狀：JS 40/28（parseShapeElement）。
    id: base.id, ...clampRect(rawRect, 40, 28),
    kind: geometryKind(node.geometry, text),
    text,
    fontSize: st.fontSize || (ctx.elements.length === 0 ? 28 : 18),
    bold: st.bold,
    italic: st.italic,
    color: st.color || '#111827',
    align: st.align,
    fill,
    // ★ 誠實標注（L2，PM 上報見 docs/reports/WASM_CHUNKS_LEDGER.md）：引擎如實回傳
    //   形狀邊框（node.stroke.color_argb，實測 gate_honesty_shapes.pptx s1e2 有真值
    //   #C43E1C），而 JS 解析器把形狀 stroke 硬寫成 'transparent'——那是它為修 H1
    //   「跨 <p:spPr> 邊界偷吃文字色」缺陷所付的代價（js/qslides-pptx.js L817，剝除
    //   <a:ln> 後不復原）。本處選擇**貼 JS**：啟用鏈是用戶無感的路徑切換，邊框出現與否
    //   屬渲染變更，不准在啟用 PR 裡夾帶（驗收判準亦是「與 JS 解析器結果逐欄對齊」）。
    //   「引擎較準、JS 丟邊框」是既成缺陷，另開卡處理，此處不得順手改。
    stroke: 'transparent',
  };
  const paras = Array.isArray(node.text_body?.paragraphs) ? node.text_body.paragraphs : [];
  if (paras.some((p) => (Array.isArray(p?.runs) ? p.runs.length : 0) > 1)) {
    el.paragraphs = paras.map((p) => ({
      align: alignToCss(p?.align),
      runs: (Array.isArray(p?.runs) ? p.runs : []).map((r) => ({
        text: typeof r?.text === 'string' ? r.text : '',
        bold: Boolean(r?.bold),
        italic: Boolean(r?.italic),
        fontSize: Number.isFinite(r?.size_pt) ? Math.round(r.size_pt) : null,
        color: r?.color_argb != null ? argbToHex(r.color_argb) : null,
        hyperlink: r?.hyperlink || null,
      })),
    }));
  }
  return el;
}

/**
 * 節點樹 → 平鋪元素清單。引擎把群組（NodeKind::Group）的 children 巢狀保留
 * （transform 已烘焙為投影片絕對座標），JS 解析器在 walkSpTreeNodes 展平——兩邊
 * 都必須展平，否則 wasm 路徑會整群遺失（深度上限防惡意巢狀，同 core 的 MAX_GROUP_DEPTH 紀律）。
 */
function flattenSceneNodes(nodes, ctx, depth = 0) {
  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    if (!n || typeof n !== 'object') continue;
    if (String(n.kind || '') === 'Group') {
      ctx.unsupportedKinds.add('group');
      if (depth < 64) flattenSceneNodes(n.children, ctx, depth + 1);
      continue;
    }
    const el = mapSceneNodeToElement(n, ctx);
    if (el) ctx.elements.push(el);
  }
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
      const ctx = { doc, unsupportedKinds: new Set(), elements: [] };
      flattenSceneNodes(sc.nodes || sc.elements, ctx);
      if (ctx.unsupportedKinds.size) {
        unsupported.push({ slideIndex: sIdx, kinds: [...ctx.unsupportedKinds] });
      }
      return {
        id: `wasm-slide-${sIdx + 1}`,
        // 引擎 background：'None'|{Solid:{argb}}；JS 解析器缺色退回 '#FFFFFF'，同口徑。
        background: fillToCss(sc.background, '#FFFFFF'),
        notes: typeof sc.notes_text === 'string'
          ? sc.notes_text
          : (typeof sc.notes === 'string' ? sc.notes : ''),
        elements: ctx.elements,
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
      // 誠實性：引擎 diagnostics 也必須進 lossyImport（與 JS 路徑同紀律——有未支援
      // 內容就得讓匯出確認閘看得見）。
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
