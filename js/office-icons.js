/**
 * Quire Office Fluent SVG 圖示庫（純 DOM createElementNS，零 innerHTML、零外部依賴）
 *
 * 對齊 Microsoft Word / Excel 2024 / M365 介面視覺語言：
 * - 右鍵選單 16x16 多色 Fluent 圖示（剪下、複製、貼上、選擇性貼上、備註、驗證、排序、篩選、自動換行等）
 * - Word 圖片「版面配置選項」7 款經典藍線＋灰拱門文繞圖 SVG（28x24）
 * - Word「版面設定」直向／橫向紙張 SVG
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function makeSvg(w, h, viewBox, children) {
  const svg = el('svg', {
    width: w,
    height: h,
    viewBox,
    fill: 'none',
    'aria-hidden': 'true',
  });
  for (const ch of children) svg.appendChild(ch);
  return svg;
}

function wrapLinesSvg(mode) {
  // 經典 MS Word 文繞圖圖示：28x24 畫布，藍色文字橫線 + 灰色拱門圖形
  const c = [];
  const line = (x1, y, x2, op = 1) =>
    el('line', { x1, y1: y, x2, y2: y, stroke: '#2b6cb0', 'stroke-width': 1.4, 'stroke-linecap': 'round', opacity: op });
  const arch = (cx, cy, r, op = 1) =>
    el('path', {
      d: `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`,
      stroke: '#6b7280',
      'stroke-width': 2.6,
      'stroke-linecap': 'butt',
      fill: 'none',
      opacity: op,
    });

  if (mode === 'inline') {
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 25));
    c.push(arch(10, 16, 4.5));
    c.push(line(17, 16, 25));
    c.push(line(3, 20, 25));
  } else if (mode === 'Square') {
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 7), line(21, 8, 25));
    c.push(line(3, 12, 7), line(21, 12, 25));
    c.push(line(3, 16, 7), line(21, 16, 25));
    c.push(arch(14, 15.5, 4.5));
    c.push(line(3, 20, 25));
  } else if (mode === 'Tight') {
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 9), line(19, 8, 25));
    c.push(line(3, 12, 7.5), line(20.5, 12, 25));
    c.push(line(3, 16, 7), line(21, 16, 25));
    c.push(arch(14, 15.5, 4.5));
    c.push(line(3, 20, 25));
  } else if (mode === 'Through') {
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 9), line(19, 8, 25));
    c.push(line(3, 12, 8), line(20, 12, 25));
    c.push(line(3, 16, 25));
    c.push(arch(14, 15.5, 4.5));
    c.push(line(3, 20, 25));
  } else if (mode === 'TopAndBottom') {
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 25));
    c.push(arch(14, 15.5, 4.5));
    c.push(line(3, 20, 25));
  } else if (mode === 'Behind') {
    c.push(arch(14, 15.5, 5, 0.55));
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 25));
    c.push(line(3, 12, 25));
    c.push(line(3, 16, 25));
    c.push(line(3, 20, 25));
  } else {
    // InFront / None
    c.push(line(3, 4, 25));
    c.push(line(3, 8, 25));
    c.push(line(3, 12, 25, 0.5));
    c.push(line(3, 16, 25, 0.5));
    c.push(line(3, 20, 25));
    c.push(arch(14, 15.5, 5, 1));
  }
  return makeSvg(28, 24, '0 0 28 24', c);
}

export function createWrapIcon(mode) {
  return wrapLinesSvg(mode);
}

export function createOfficeIcon(name, size = 16) {
  const s = Number(size) || 16;
  switch (name) {
    case 'cut':
      return makeSvg(s, s, '0 0 16 16', [
        el('circle', { cx: 4.5, cy: 12, r: 2, stroke: '#4b5563', 'stroke-width': 1.3 }),
        el('circle', { cx: 11.5, cy: 12, r: 2, stroke: '#4b5563', 'stroke-width': 1.3 }),
        el('line', { x1: 5.8, y1: 10.4, x2: 11.5, y2: 2.5, stroke: '#2563eb', 'stroke-width': 1.3, 'stroke-linecap': 'round' }),
        el('line', { x1: 10.2, y1: 10.4, x2: 4.5, y2: 2.5, stroke: '#2563eb', 'stroke-width': 1.3, 'stroke-linecap': 'round' }),
      ]);
    case 'copy':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2.5, y: 2, width: 7.5, height: 9.5, rx: 1, fill: '#f3f4f6', stroke: '#6b7280', 'stroke-width': 1.2 }),
        el('rect', { x: 6, y: 4.8, width: 7.5, height: 9.2, rx: 1, fill: '#ffffff', stroke: '#374151', 'stroke-width': 1.2 }),
        el('line', { x1: 8, y1: 8, x2: 11.5, y2: 8, stroke: '#2563eb', 'stroke-width': 1.1 }),
        el('line', { x1: 8, y1: 10.5, x2: 11.5, y2: 10.5, stroke: '#2563eb', 'stroke-width': 1.1 }),
      ]);
    case 'paste':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2.5, y: 3, width: 8.5, height: 10.5, rx: 1.2, fill: '#f5d08a', stroke: '#b47c2b', 'stroke-width': 1.1 }),
        el('rect', { x: 4.8, y: 1.8, width: 4, height: 2.2, rx: 0.7, fill: '#9ca3af', stroke: '#4b5563', 'stroke-width': 0.9 }),
        el('rect', { x: 7, y: 6.5, width: 6.5, height: 7.5, rx: 0.8, fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1.1 }),
      ]);
    case 'pasteValues':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 2.5, width: 8.5, height: 10.5, rx: 1, fill: '#f5d08a', stroke: '#b47c2b', 'stroke-width': 1 }),
        el('rect', { x: 6, y: 6.5, width: 8.5, height: 7.5, rx: 1, fill: '#ffffff', stroke: '#2563eb', 'stroke-width': 1.1 }),
        el('path', { d: 'M8 11.8 V8.5 M10.2 8.7 h1.8 v1.4 h-1.8 v1.5 h2', stroke: '#1d4ed8', 'stroke-width': 1.1, 'stroke-linecap': 'round' }),
      ]);
    case 'pasteFormulas':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 2.5, width: 8.5, height: 10.5, rx: 1, fill: '#f5d08a', stroke: '#b47c2b', 'stroke-width': 1 }),
        el('rect', { x: 6, y: 6.5, width: 8.5, height: 7.5, rx: 1, fill: '#ffffff', stroke: '#107c41', 'stroke-width': 1.1 }),
        el('path', { d: 'M8.5 12 V9.2 c0-.7.5-1 1.2-1 M7.6 10.2 h1.8 M11 9.5 l2 2.5 M13 9.5 l-2 2.5', stroke: '#107c41', 'stroke-width': 1.1, 'stroke-linecap': 'round' }),
      ]);
    case 'pasteFormat':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 2.5, width: 8.5, height: 10.5, rx: 1, fill: '#f5d08a', stroke: '#b47c2b', 'stroke-width': 1 }),
        el('path', { d: 'M9 13.5 l4.5-4.5-2-2-4.5 4.5 v2 z', fill: '#fde047', stroke: '#ca8a04', 'stroke-width': 1 }),
      ]);
    case 'pasteTranspose':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 2.5, width: 8.5, height: 10.5, rx: 1, fill: '#f5d08a', stroke: '#b47c2b', 'stroke-width': 1 }),
        el('rect', { x: 6.5, y: 6.5, width: 7.5, height: 7.5, rx: 1, fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1 }),
        el('path', { d: 'M8 10 h4.5 M11 8.5 l1.5 1.5-1.5 1.5 M10 8 v4.5', stroke: '#2563eb', 'stroke-width': 1.1, 'stroke-linecap': 'round' }),
      ]);
    case 'insertRow':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1, fill: '#ffffff', stroke: '#6b7280', 'stroke-width': 1.2 }),
        el('rect', { x: 2.6, y: 6.5, width: 10.8, height: 3, fill: '#dcfce7' }),
        el('line', { x1: 2, y1: 6.5, x2: 14, y2: 6.5, stroke: '#107c41', 'stroke-width': 1.1 }),
        el('line', { x1: 2, y1: 9.5, x2: 14, y2: 9.5, stroke: '#107c41', 'stroke-width': 1.1 }),
      ]);
    case 'insertCol':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1, fill: '#ffffff', stroke: '#6b7280', 'stroke-width': 1.2 }),
        el('rect', { x: 6.2, y: 3.6, width: 3.6, height: 8.8, fill: '#dcfce7' }),
        el('line', { x1: 6.2, y1: 3, x2: 6.2, y2: 13, stroke: '#107c41', 'stroke-width': 1.1 }),
        el('line', { x1: 9.8, y1: 3, x2: 9.8, y2: 13, stroke: '#107c41', 'stroke-width': 1.1 }),
      ]);
    case 'delete':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1, fill: '#ffffff', stroke: '#6b7280', 'stroke-width': 1.1 }),
        el('path', { d: 'M5.5 5.5 l5 5 M10.5 5.5 l-5 5', stroke: '#dc2626', 'stroke-width': 1.5, 'stroke-linecap': 'round' }),
      ]);
    case 'clear':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M3 10.5 l5.5-6.5 4.5 3.8-4 4.7 H5.2 z', fill: '#fce7f3', stroke: '#be185d', 'stroke-width': 1.2 }),
        el('line', { x1: 2.5, y1: 13, x2: 13.5, y2: 13, stroke: '#6b7280', 'stroke-width': 1.2 }),
      ]);
    case 'sortAsc':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M10.5 3 v10 M8.5 11 l2 2 2-2', stroke: '#2563eb', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
        el('path', { d: 'M3 7 l1.8-4 1.8 4 M3.6 5.8 h2.4', stroke: '#374151', 'stroke-width': 1.2, 'stroke-linecap': 'round' }),
        el('path', { d: 'M3.2 9.5 h3.2 l-3.2 3.5 h3.2', stroke: '#107c41', 'stroke-width': 1.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      ]);
    case 'note':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M3 4.5 h10 v7 H7.5 L4.5 14 v-2.5 H3 z', fill: '#fffbeb', stroke: '#4b5563', 'stroke-width': 1.2, 'stroke-linejoin': 'round' }),
        el('path', { d: 'M3.5 1.5 v4 M1.5 3.5 h4', stroke: '#107c41', 'stroke-width': 1.5, 'stroke-linecap': 'round' }),
      ]);
    case 'validation':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 1.2, fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1.2 }),
        el('line', { x1: 2, y1: 5.5, x2: 14, y2: 5.5, stroke: '#9ca3af', 'stroke-width': 1 }),
        el('path', { d: 'M4.5 8.5 h4.5 M4.5 11 h4.5', stroke: '#2563eb', 'stroke-width': 1.2, 'stroke-linecap': 'round' }),
        el('path', { d: 'M10.8 8.5 l1.2 1.5 1.2-1.5', stroke: '#107c41', 'stroke-width': 1.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      ]);
    case 'sum':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M12 3.5 H4.5 L8.8 8 L4.5 12.5 H12', stroke: '#107c41', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      ]);
    case 'search':
      return makeSvg(s, s, '0 0 16 16', [
        el('circle', { cx: 7, cy: 7, r: 4.2, stroke: '#4b5563', 'stroke-width': 1.4 }),
        el('line', { x1: 10.2, y1: 10.2, x2: 13.5, y2: 13.5, stroke: '#2563eb', 'stroke-width': 1.6, 'stroke-linecap': 'round' }),
      ]);
    case 'fillBucket':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M4 8.5 l4-4.5 4 4-4 4 z', fill: '#f3f4f6', stroke: '#4b5563', 'stroke-width': 1.1 }),
        el('rect', { x: 2, y: 12.5, width: 12, height: 2.2, rx: 0.5, fill: '#facc15' }),
      ]);
    case 'fontColor':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M4.5 11 L8 2.8 L11.5 11 M5.8 8.4 H10.2', stroke: '#1f2937', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
        el('rect', { x: 2, y: 12.5, width: 12, height: 2.2, rx: 0.5, fill: '#dc2626' }),
      ]);
    case 'mergeCells':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2, y: 3, width: 12, height: 10, rx: 1, fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1.2 }),
        el('path', { d: 'M4.5 8 h7 M6 6.5 L4.5 8 6 9.5 M10 6.5 L11.5 8 10 9.5', stroke: '#2563eb', 'stroke-width': 1.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      ]);
    case 'wrap':
      return makeSvg(s, s, '0 0 16 16', [
        el('line', { x1: 2, y1: 3, x2: 14, y2: 3, stroke: '#2b6cb0', 'stroke-width': 1.2 }),
        el('line', { x1: 2, y1: 6.5, x2: 4.5, y2: 6.5, stroke: '#2b6cb0', 'stroke-width': 1.2 }),
        el('line', { x1: 11.5, y1: 6.5, x2: 14, y2: 6.5, stroke: '#2b6cb0', 'stroke-width': 1.2 }),
        el('path', { d: 'M5.5 10 A2.5 2.5 0 0 1 10.5 10', stroke: '#6b7280', 'stroke-width': 1.8 }),
        el('line', { x1: 2, y1: 13, x2: 14, y2: 13, stroke: '#2b6cb0', 'stroke-width': 1.2 }),
      ]);
    case 'sizePos':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 3, y: 3.5, width: 10, height: 9, rx: 0.8, fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1.2 }),
        el('path', { d: 'M5.5 8 h5 M7 6.5 L5.5 8 7 9.5 M9 6.5 L10.5 8 9 9.5', stroke: '#2563eb', 'stroke-width': 1.2, 'stroke-linecap': 'round' }),
      ]);
    case 'saveImage':
      return makeSvg(s, s, '0 0 16 16', [
        el('rect', { x: 2.5, y: 2.5, width: 11, height: 11, rx: 1.2, fill: '#eff6ff', stroke: '#2563eb', 'stroke-width': 1.2 }),
        el('path', { d: 'M8 5 v5 M6 8.2 L8 10.2 L10 8.2', stroke: '#2563eb', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      ]);
    case 'rotateHandle':
      return makeSvg(s, s, '0 0 16 16', [
        el('path', { d: 'M12.5 8 A4.5 4.5 0 1 1 11 4.6', stroke: '#4b5563', 'stroke-width': 1.5, 'stroke-linecap': 'round' }),
        el('path', { d: 'M11 2.2 V5 H8.2', stroke: '#4b5563', 'stroke-width': 1.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      ]);
    case 'portraitPage':
      return makeSvg(s, s, '0 0 28 32', [
        el('path', { d: 'M5 3 H17 L23 9 V29 H5 Z', fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }),
        el('path', { d: 'M17 3 V9 H23', fill: '#e5e7eb', stroke: '#4b5563', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
      ]);
    case 'landscapePage':
      return makeSvg(s, s, '0 0 32 28', [
        el('path', { d: 'M3 6 H23 L29 12 V23 H3 Z', fill: '#ffffff', stroke: '#4b5563', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }),
        el('path', { d: 'M23 6 V12 H29', fill: '#e5e7eb', stroke: '#4b5563', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
      ]);
    default:
      return makeSvg(s, s, '0 0 16 16', [
        el('circle', { cx: 8, cy: 8, r: 5, stroke: '#6b7280', 'stroke-width': 1.3 }),
      ]);
  }
}
