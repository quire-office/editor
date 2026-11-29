// Quire Playground 渲染核心模組
// 負責解析 WasmEngine 顯示列表（Display List）並繪製至 Canvas2D，
// 包含 DOCX 容器檢驗、ARGB 顏色換算與分頁繪製邏輯。

/**
 * 預設顯示寬度（px）
 */
export const DEFAULT_DISPLAY_WIDTH_PX = 850;

/**
 * 將 0xAARRGGBB 無號 32 位元色值換算為 Canvas2D 的 rgba() 字串
 * @param {number} [argb=0xff000000]
 * @returns {string}
 */
export function argbToCss(argb = 0xff000000) {
  const u = argb >>> 0;
  const a = ((u >>> 24) & 0xff) / 255;
  const r = (u >>> 16) & 0xff;
  const g = (u >>> 8) & 0xff;
  const b = u & 0xff;
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

/**
 * 格式化檔案位元組大小
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 正規化檔名供副檔名比對：去掉首尾所有 Unicode 空白（含全形空格 U+3000、
 * NBSP U+00A0）與不可見控制字元（零寬 U+200B–200D、U+2060、BOM U+FEFF，
 * 以及雙向格式字元 U+200E–200F／U+202A–202E／U+2066–2069）。
 * 只動首尾、不動檔名中間，避免把使用者看得見的檔名改錯。
 * @param {string} fileName
 * @returns {string} 小寫化的正規檔名
 */
export function normalizeFileName(fileName) {
  const raw = String(fileName || "");
  const strip =
    " \\t\\n\\r\\f\\v\\u00a0\\u1680\\u2000-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u205f\\u2060-\\u2069\\u3000\\ufeff";
  return raw.replace(new RegExp(`^[${strip}]+|[${strip}]+$`, "g"), "").toLowerCase();
}

const SNIFF_WINDOW_BYTES = 64 * 1024;
const SNIFF_NEEDLE_DOCX = new TextEncoder().encode("word/document.xml");
const SNIFF_NEEDLE_ODT = new TextEncoder().encode("application/vnd.oasis.opendocument.text");

function containsNeedle(buf, needle) {
  outer: for (let i = 0; i + needle.length <= buf.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (buf[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * 掃 ZIP 中央目錄的明文 entry 名稱辨識容器種類（副檔名不可信時的退回路徑）。
 * ODT 一定有 `mimetype` 條目且內容為 ODF MIME；DOCX 一定有 `word/document.xml`。
 * 兩者皆明文存於 entry 名稱，故僅掃前 64 KB 與尾 64 KB 即可，不必解 ZIP。
 * @param {Uint8Array} bytes
 * @returns {"docx"|"odt"|null}
 */
export function sniffContainerKind(bytes) {
  if (!bytes || bytes.byteLength < 4) return null;
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return null; // 非 ZIP 不猜
  const len = bytes.length;
  const slices =
    len <= SNIFF_WINDOW_BYTES * 2
      ? [bytes]
      : [bytes.subarray(0, SNIFF_WINDOW_BYTES), bytes.subarray(len - SNIFF_WINDOW_BYTES)];
  const has = (needle) => slices.some((s) => containsNeedle(s, needle));
  if (has(SNIFF_NEEDLE_DOCX)) return "docx";
  if (has(SNIFF_NEEDLE_ODT)) return "odt";
  return null;
}

/**
 * 檢驗是否符合唯讀渲染支援的容器格式（DOCX／ODT，兩者皆 ZIP 容器），
 * 並回傳格式種類供呼叫端分派引擎（WasmEngine／WasmOdtView）。
 * @param {string} fileName
 * @param {Uint8Array} bytes
 * @returns {{ valid: boolean, kind?: "docx"|"odt", error?: string, reason?: string, ext?: string }}
 */
export function validateDocumentFile(fileName, bytes) {
  if (!bytes || bytes.byteLength === 0) {
    return {
      valid: false,
      reason: "FILE_EMPTY",
      // error 僅供除錯與語言中立退回；顯示給使用者的文案由呼叫端依 reason
      // 從 i18n 字串表取，本檔不承擔翻譯。
      error: "selected file is 0 bytes, not a valid DOCX/ODT",
    };
  }

  // 檔名副檔名檢查：.docx 走 OOXML 引擎、.odt 走 ODF 唯讀引擎。
  // 先正規化——行動裝置的檔案 App 與 CJK 檔名常把雙向／零寬／BOM 字元
  // 留在副檔名之後（例：“無題 1.odt\u200E”），此時 endsWith(".odt") 會失敗並
  // 回報「this file is [.odt]」這種自相矛盾的訊息（用戶 11-09 實測踩到）。
  const lowerName = normalizeFileName(fileName);
  let kind = lowerName.endsWith(".docx") ? "docx" : lowerName.endsWith(".odt") ? "odt" : null;
  // 副檔名判不出來時不硬擋：ZIP 的 entry 名稱在中央目錄是明文存的，直接掃
  // 特徵路徑就能認出真實容器（word/document.xml＝DOCX，
  // application/vnd.oasis.opendocument.text＝ODT）。改檔名／副檔名帶雜訊字元都仍可渲染。
  const sniffed = kind ? null : sniffContainerKind(bytes);
  if (!kind && sniffed) kind = sniffed;
  if (!kind) {
    const ext = lowerName.includes(".") ? lowerName.slice(lowerName.lastIndexOf(".")) : "";
    return {
      valid: false,
      reason: "INVALID_EXTENSION",
      ext,
      error: `unsupported format: only .docx and .odt are supported, got [${ext}]`,
    };
  }

  // ZIP PK 容器標頭檢查：DOCX 為 OPC / ZIP 容器，前 4 位元組通常為 0x50 0x4B 0x03 0x04（PK\x03\x04）或 0x50 0x4B
  if (bytes.byteLength < 4) {
    return {
      valid: false,
      reason: "TOO_SHORT",
      error: "file too short to be an Office Open XML (DOCX) container",
    };
  }

  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    return {
      valid: false,
      reason: "NOT_ZIP_CONTAINER",
      error: "not a DOCX/ODT: missing the standard ZIP (PK) container header",
    };
  }

  return { valid: true, kind };
}

const ALLOWED_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const MAX_IMAGE_B64_LEN = 24 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;
const IMAGE_CACHE_MAX = 32;
/** @type {Map<string, HTMLImageElement>} */
const imageDecodeCache = new Map();

function getCachedImage(key) {
  if (!imageDecodeCache.has(key)) return null;
  const val = imageDecodeCache.get(key);
  imageDecodeCache.delete(key);
  imageDecodeCache.set(key, val);
  return val;
}

function setCachedImage(key, el) {
  if (imageDecodeCache.has(key)) {
    imageDecodeCache.delete(key);
  } else if (imageDecodeCache.size >= IMAGE_CACHE_MAX) {
    const oldestKey = imageDecodeCache.keys().next().value;
    if (oldestKey !== undefined) imageDecodeCache.delete(oldestKey);
  }
  imageDecodeCache.set(key, el);
}

/**
 * 解碼單一 Image 項目的 base64 像素為可繪元素。
 * 僅允許點陣圖 MIME 白名單（png/jpeg/gif/webp，禁止 image/svg+xml），
 * 並檢查 base64 字元與長度上限，搭配有界 LRU 快取（最多 32 筆）避免重繪重複解碼。
 * 失敗回傳 null（呼叫端跳過該項，絕不拋錯擋掉整頁渲染）；3 秒逾時同樣回 null——
 * 解碼卡死屬解譯器／瀏覽器極端例外，寧可缺圖不可白頁。
 * @param {{mime?: string, data_b64?: string}} img
 * @returns {Promise<HTMLImageElement|null>}
 */
function decodeImageItem(img) {
  return new Promise((resolve) => {
    const b64 = img && typeof img.data_b64 === "string" ? img.data_b64 : "";
    if (!b64 || b64.length > MAX_IMAGE_B64_LEN || !BASE64_RE.test(b64)) {
      resolve(null);
      return;
    }
    const mime = typeof img.mime === "string" ? img.mime.trim().toLowerCase() : "image/png";
    if (!ALLOWED_IMAGE_MIMES.has(mime)) {
      resolve(null);
      return;
    }
    const cacheKey = `${mime}:${b64}`;
    const cached = getCachedImage(cacheKey);
    if (cached) {
      resolve(cached);
      return;
    }
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    const el = new Image();
    let done = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        if (v) setCachedImage(cacheKey, v);
        resolve(v);
      }
    };
    const timer = setTimeout(() => finish(null), 3000);
    el.onload = () => finish(el);
    el.onerror = () => finish(null);
    el.src = `data:${mime};base64,${b64}`;
  });
}

// ---------------------------------------------------------------------------
// 底線形態幾何（U4g）
//
// 真值源鐵律（禁憑空自創）：五組常數逐字取自 `shells/native/src/render_svg.rs`
// 的 `uline_geom()`（E-2 t_b5a4d0bf 落的底線形態發射配方），含註解宣稱的
// 「12pt 字：單線 ≈0.7pt、粗線 ≈1.8pt」視覺常態。座標倍率口徑兩端相同：
// offsets／width 皆為「×字級」倍率，dash 段長再乘筆寬（SVG 端 d*sw、本端
// d*筆寬px）。改任何一組數字前先改 SVG 端並同步，否則兩端繪製漂移。
//
// single 例外：SVG 端 Single 回 None＝走 `text-decoration="underline"` 舊路徑，
// 因此**沒有** SVG 端 single 倍率可取樣。本端 single 沿用在庫單線畫法
// （offset 0.12／筆寬 0.07，px 保底 1）＝修前逐字元行為，零位移向後相容。
// ---------------------------------------------------------------------------
const ULINE_GEOM = {
  double: { offsets: [0.13, 0.25], width: 0.055, dash: null },
  thick: { offsets: [0.15], width: 0.13, dash: null },
  dotted: { offsets: [0.15], width: 0.09, dash: [1.0, 2.0] },
  dashed: { offsets: [0.15], width: 0.075, dash: [4.0, 2.0] },
};
/** single 與未支援形態降級單線所用的倍率（見上：在庫單線畫法，非 SVG 端取樣）。 */
const UNDERLINE_SINGLE_GEOM = { offsets: [0.12], width: 0.07, dash: null };
/** 修前單線保底：字級再小也不細於 1px（零位移相容）。 */
const UNDERLINE_MIN_PX = 1;

// 直書／旋轉文字旗標（DrawItem::Text.flags）
const FLAG_DIR_VERT270 = 16;
const FLAG_DIR_VERT = 32;
const FLAG_DIR_EAVERT = 64;
const FLAG_DIR_VERTICAL_MASK = FLAG_DIR_VERT270 | FLAG_DIR_VERT | FLAG_DIR_EAVERT;

const MAX_BACKING_PIXELS = 16_000_000;

/**
 * BUGGY 回塞鎖（k21/g1/E-2/E-2b 同款 env 慣例；隨貨
 * scripts/u4g_underline_canvas_buggy_replay.sh）：`U4G_UNDERLINE_BUGGY=1` 把
 * 形態分派塞回修前行為——修前本檔只唸 `flags & FLAG_UNDERLINE`、完全不讀
 * underline 欄，故回塞態一律走單線直線（含 Off）。讀 `process.env` 僅 node
 * 探針態有意義，瀏覽器端 `typeof process === "undefined"` 故恆為假；探針經
 * 注入 `window.process = { env: … }` 驅動本鎖（CDP 閉環）。考卷
 * u4g_underline_canvas_probe 的形態指紋盞（double 雙線／thick 加粗／dotted
 * 點級 dash／dashed 段級 dash／off 不畫）據此鑑別回紅。
 */
function underlineBuggy() {
  return (
    typeof process !== "undefined" &&
    process &&
    process.env &&
    process.env.U4G_UNDERLINE_BUGGY != null
  );
}

/**
 * 解析 `DrawItem::Text.underline` → 繪製配方。回傳 null＝一筆底線都不畫。
 *
 * 三態口徑（render-trait 欄位註解同口徑，禁憑空自創）：
 * - `null`／`undefined`（級聯未宣告）→ 回 single 配方：見 `FLAG_UNDERLINE`
 *   時畫單線兜底，且走修前同一組倍率（向後相容零位移）。
 * - `"off"`（明確關閉）→ 回 null，一律不畫。
 * - `"single"` → single 配方；`"double"|"thick"|"dotted"|"dashed"` → 上表。
 * - 其餘（`{"raw":"wavy"}` 保形通道、未知字面、壞形）→ 降級 single，
 *   不得擲出例外。
 *
 * @param {string|{raw:string}|null|undefined} kind
 * @returns {{offsets:number[], width:number, dash:number[]|null}|null}
 */
export function resolveUnderlineGeom(kind) {
  if (underlineBuggy()) return UNDERLINE_SINGLE_GEOM; // 回塞＝修前只唸旗標畫單線
  if (kind == null) return UNDERLINE_SINGLE_GEOM; // 未宣告：旗標兜底單線
  const name = typeof kind === "string" ? kind.toLowerCase() : null;
  if (name === "off") return null; // Some(Off)：能熄滅樣式層宣告
  if (Object.prototype.hasOwnProperty.call(ULINE_GEOM, name)) {
    return ULINE_GEOM[name];
  }
  return UNDERLINE_SINGLE_GEOM; // Raw(_)/未宣告字面：降級單線，禁擲例外
}

// 渲染代次記號（以 canvas 為鍵）：多頁平行繪製互不取消，同一 canvas 連點重繪時舊輪作廢。
const canvasTokens = new WeakMap();

/**
 * 繪製單頁顯示列表至 HTML5 Canvas
 *
 * 鐵律：顯示列表契約（core/render-trait DrawItem）有四類項目——Rect／Rule／Text／
 * Image，四者都必須有分支；Image 項的像素以 base64 自帶於顯示列表（跨 wasm 邊界
 * 零 IO），過去本檔漏了 Image 分支導致所有內嵌圖片在 playground 靜默消失
 * （引擎與 SVG 端都正常，只有站端不見）。
 *
 * Image 解碼是異步的：先平行解碼本頁所有圖，再走單一同步繪製迴圈——
 * 如此 z 序仍嚴格按顯示列表序（圖在填充之後、文字之前），無須在文字之上補畫。
 *
 * @param {object} dl 顯示列表 JSON 物件
 * @param {HTMLCanvasElement} canvas
 * @param {number} [displayWidthPx=DEFAULT_DISPLAY_WIDTH_PX]
 * @returns {Promise<{ scale: number, width: number, height: number }|null>}
 *          null＝本次繪製已被更新的渲染取代（呼叫端可忽略）
 */
export async function renderDisplayListToCanvas(dl, canvas, displayWidthPx = DEFAULT_DISPLAY_WIDTH_PX) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("無法取得 Canvas 2D 繪圖上下文");

  const widthPt = dl.width_pt || 595;
  const heightPt = dl.height_pt || 842;
  const scale = displayWidthPx / widthPt;

  // 本輪代次（以 canvas 為鍵）：在任何 await 之前先搶代次號——同一張 canvas 更快發起
  // 的渲染輪會把計數推高，舊輪解碼完成時發現自己不是最新輪即作廢；不同頁 canvas 互不干擾。
  const myToken = (canvasTokens.get(canvas) || 0) + 1;
  canvasTokens.set(canvas, myToken);

  const items = Array.isArray(dl.items) ? dl.items : [];

  // 先平行解碼全部圖片（異步段）；任何一張失敗只影響該張的顯示。
  const decoded = await Promise.all(
    items.map((item) => (item && item.Image ? decodeImageItem(item.Image) : Promise.resolve(null))),
  );

  // 解碼期間已被同一 canvas 更快的一輪渲染取代：作廢本輪，連清畫布都不做（新輪自會重繪）。
  if (canvasTokens.get(canvas) !== myToken) return null;
  canvas.__quireRenderToken = myToken;

  // DPR 高清化（用戶 11-26 實錄「開啟的檔案編輯畫面有點模糊」）：上限 dpr=3 且
  // backing store 像素總數不超過 16_000_000，避免超大頁或高倍率裝置爆記憶體。
  // CSS 版面尺寸維持 displayWidthPx（佈局與 DOM 疊層座標系不變），backing
  // 乘 DPR，ctx 整體 setTransform 讓下方全部繪製碼照 CSS 單位零改動。
  const logicalW = widthPt * scale;
  const logicalH = heightPt * scale;
  let dpr = Math.min(3, Math.max(1, (typeof devicePixelRatio === "number" && devicePixelRatio) || 1));
  const estPixels = logicalW * dpr * logicalH * dpr;
  if (estPixels > MAX_BACKING_PIXELS && logicalW > 0 && logicalH > 0) {
    dpr = Math.min(dpr, Math.sqrt(MAX_BACKING_PIXELS / (logicalW * logicalH)));
  }
  canvas.style.width = `${Math.round(logicalW)}px`;
  canvas.style.height = `${Math.round(logicalH)}px`;
  canvas.width = Math.max(1, Math.round(logicalW * dpr));
  canvas.height = Math.max(1, Math.round(logicalH * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 填白色紙張背景（使用邏輯座標尺寸，配合 setTransform(dpr, ...) 不超繪）
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, logicalW, logicalH);

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    // 0) 內嵌圖片（K4c-image）：data_b64 已是引擎處理後像素（含 duotone），照繪。
    if (item.Image) {
      const el = decoded[i];
      if (el) {
        const im = item.Image;
        ctx.drawImage(el, (im.x || 0) * scale, (im.y || 0) * scale, (im.w || 0) * scale, (im.h || 0) * scale);
      }
      continue;
    }
    // 1) 矩形色塊（背景、底色等）
    if (item.Rect) {
      const r = item.Rect;
      ctx.fillStyle = argbToCss(r.fill_argb ?? 0xff000000);
      ctx.fillRect(r.x * scale, r.y * scale, r.w * scale, r.h * scale);
      continue;
    }

    // 2) 線條（邊框、分隔線）
    if (item.Rule) {
      const ln = item.Rule;
      ctx.save();
      ctx.strokeStyle = argbToCss(ln.color_argb ?? 0xff000000);
      ctx.lineWidth = Math.max(0.5, (ln.width_pt || 0.5) * scale);
      if (ln.dash) {
        const segs = String(ln.dash)
          .trim()
          .split(/[\s,]+/)
          .map((v) => Number(v) * scale)
          .filter((v) => Number.isFinite(v) && v >= 0);
        ctx.setLineDash(segs.length === 0 || segs.every((v) => v === 0) ? [] : segs);
      } else {
        ctx.setLineDash([]);
      }
      ctx.beginPath();
      ctx.moveTo(ln.x1 * scale, ln.y1 * scale);
      ctx.lineTo(ln.x2 * scale, ln.y2 * scale);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    // 3) 文字項目
    if (item.Text) {
      const t = item.Text;
      const flags = t.flags || 0;
      const italic = flags & 2 ? "italic " : "";
      const bold = flags & 1 ? "bold " : "";
      const px = t.size_pt * scale;

      // U5-n 單一尺鐵律（tests/u5_n_font_ruler_probe.mjs R1）：引擎排版與
      // caretRect 一律用內嵌字型 "Quire Noto Sans TC" 的 advance，墨跡堆疊
      // 第一順位必須同字串，否則文件宣告系統字型（Calibri／PMingLiU…）時
      // 墨跡用系統字寬、caret 用內嵌字寬 → 越打飄越遠（用戶實錄 11-26）。
      // 文件宣告的 family 只能退居內嵌字型缺字時的 fallback，不得置前。
      const rawFamily = typeof t.family === "string" ? t.family.replace(/["'`;\r\n\\]/g, "").trim() : "";
      const fontStack = rawFamily
        ? `"Quire Noto Sans TC", "Noto Sans TC", "${rawFamily}", "Microsoft JhengHei", "PingFang TC", sans-serif`
        : `"Quire Noto Sans TC", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif`;
      ctx.font = `${italic}${bold}${px}px ${fontStack}`;
      const colorCss = argbToCss(t.color_argb ?? 0xff000000);
      ctx.fillStyle = colorCss;

      const x = t.x * scale;
      const yTop = t.y * scale;
      const baselineY = (t.y + t.size_pt) * scale;
      const isVertical = (flags & FLAG_DIR_VERTICAL_MASK) !== 0;

      // 直排旋轉錨點必須逐式對齊真值源 shells/native/src/render_svg.rs（審查
      // MEDIUM：本檔原以 (x, y+size) 為旋轉中心，SVG 端用的是（VERT270：
      // (x+size_pt, y) 逆時針；VERT：(x, y) 順時針）——中心不同會把整欄推出
      // 版面框（VERT 多下推 1em、VERT270 的 ascender 落到 x 左側框外）。
      // EAVERT（64）不旋轉：SVG 端 E2b 明訂「逐字直排不發任何自報屬性、由引擎
      // 逐字座標推進」，故本檔落入水平 fillText 分支是**正確**行為（agy 建議
      // 補旋轉與真值源相左，不收）。
      if (flags & FLAG_DIR_VERT270) {
        ctx.save();
        ctx.translate((t.x + t.size_pt) * scale, yTop);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(t.text, 0, 0);
        ctx.restore();
      } else if (flags & FLAG_DIR_VERT) {
        ctx.save();
        ctx.translate(x, yTop);
        ctx.rotate(Math.PI / 2);
        ctx.fillText(t.text, 0, 0);
        ctx.restore();
      } else {
        ctx.fillText(t.text, x, baselineY);
      }

      // Canvas2D 無原生底線與刪除線：由 flags／underline 欄計算手動劃線
      // FLAG_UNDERLINE = 4, FLAG_STRIKE = 8；直書／旋轉文字旗標啟用時抑止水平底線與刪除線。
      // U4g：底線形態消費 DrawItem::Text.underline（E-2 發射的形態欄；serde
      // 線契約 'off'|'single'|'double'|'thick'|'dotted'|'dashed'／{raw:...}）。
      // Some(Off) 一律不畫（能熄滅樣式層宣告）；Raw(_)/未宣告字面降級單線、
      // 禁拋錯（口徑同引擎 render-trait 欄位註解；細則見 resolveUnderlineGeom）。
      if (!isVertical) {
        const ulGeom = flags & 4 ? resolveUnderlineGeom(t.underline) : null;
        if (ulGeom || (flags & 8)) {
          const w = ctx.measureText(t.text).width;
          ctx.save();
          ctx.strokeStyle = colorCss;
          ctx.setLineDash([]);
          if (ulGeom) {
            const penPx = Math.max(UNDERLINE_MIN_PX, px * ulGeom.width);
            ctx.lineWidth = penPx;
            if (ulGeom.dash) {
              // dash 尺隨筆寬縮放（與 SVG 發射層 d*sw 同倍率口徑）。
              ctx.setLineDash(ulGeom.dash.map((v) => v * penPx));
            }
            for (const off of ulGeom.offsets) {
              const uy = baselineY + px * off;
              ctx.beginPath();
              ctx.moveTo(x, uy);
              ctx.lineTo(x + w, uy);
              ctx.stroke();
            }
            ctx.setLineDash([]);
          }
          if (flags & 8) {
            ctx.lineWidth = Math.max(UNDERLINE_MIN_PX, px * 0.07);
            const sy = baselineY - px * 0.3;
            ctx.beginPath();
            ctx.moveTo(x, sy);
            ctx.lineTo(x + w, sy);
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }
  }

  return { scale, width: canvas.width, height: canvas.height };
}
