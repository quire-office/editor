// 從 qsheet-ui.js 抽出 computeSeriesValue 及依賴，逐案例驗證（C2/H7 修復回歸）
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../js/qsheet-ui.js', import.meta.url), 'utf8');
function grab(name, extra = []) {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) throw new Error(`not found: ${name}`);
  let d = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (d === 0) return src.slice(i, k + 1); }
  }
  throw new Error(`unbalanced: ${name}`);
}
const code = [grab('isNumericRaw'), grab('splitTail'), grab('axisIsSeries'), grab('computeSeriesValue')].join('\n');
const mod = new Function(`${code}\nreturn { isNumericRaw, splitTail, axisIsSeries, computeSeriesValue };`)();
const { computeSeriesValue, axisIsSeries } = mod;
const C = (...raws) => raws.map((r) => ({ raw: r, style: {} }));

let fail = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
};

// C2 核心：文字尾數不得雙重進位
const fill = (cells, count, mode, sign = 1) => {
  const n = cells.length, out = [];
  for (let k = 1; k <= count; k++) out.push(computeSeriesValue(cells, n + k - 1, mode, sign));
  return out;
};
t('Item 1,Item2 數列填 4 格', fill(C('Item 1', 'Item 2'), 4, 'series'), ['Item 3', 'Item 4', 'Item 5', 'Item 6']);
t('步差 2（Item 1,Item 3）', fill(C('Item 1', 'Item 3'), 3, 'series'), ['Item 5', 'Item 7', 'Item 9']);
t('前導零保留（A01,A02）', fill(C('A01', 'A02'), 3, 'series'), ['A03', 'A04', 'A05']);
t('前綴不一致 → 複製', fill(C('A 1', 'B 2'), 2, 'series'), ['A 1', 'B 2']);
t('數值 1,2 → 3,4,5', fill(C('1', '2'), 3, 'series'), ['3', '4', '5']);
t('數值步差 10（2,12）', fill(C('2', '12'), 2, 'series'), ['22', '32']);
// H7(4) 單格反向
t('單格 10 向上填（sign=-1）', fill(C('10'), 3, 'series', -1), ['9', '8', '7']);
t('單格 10 向下填（sign=+1）', fill(C('10'), 3, 'series', 1), ['11', '12', '13']);
// H7(3) 空白字串不可判成 0
t("純空格不判為數字", axisIsSeries(C('   ', '5')), false);
t('真實數值判為數列', axisIsSeries(C('3', '5')), true);
t('文字尾數判為數列', axisIsSeries(C('Item 1', 'Item 2')), true);
t('前綴不同不為數列', axisIsSeries(C('A1', 'B2')), false);
t('公式不為數列', axisIsSeries(C('=A1', '2')), false);
// 複製模式仍原樣
t('copy 模式原樣輪替', fill(C('Item 1', 'Item 2'), 3, 'copy'), ['Item 1', 'Item 2', 'Item 1']);
t('formats 回傳 null', computeSeriesValue(C('x'), 0, 'formats'), null);

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
