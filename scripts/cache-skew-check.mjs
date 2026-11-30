/**
 * cache-skew-check.mjs — 靜態具名跨檔匯入閘門（防「整頁按鈕全死」再犯）
 *
 * 事故實錄（11-30）：產線 HTML 快取 max-age=600、JS max-age=14400，一天內推
 * 多次部署即出現「新 HTML＋舊 JS」窗口。ES module 的**具名**匯入在連結期驗證
 * 匯出是否存在，舊版依賴缺少該匯出時整個入口模組直接 SyntaxError、一行都不
 * 執行——HTML 骨架與 CSS 正常呈現，但所有按鈕與監聽全死；一般 F5 也救不回來
 * （HTML 同屬快取），用戶只能硬重新整理或改無痕視窗。
 *
 * 紅線：入口腳本對同站 JS 只准用**命名空間**匯入（`import * as x from ...`），
 * 缺符號退回 undefined 由上層降級，頁面永不整頁失能。本閘門機械檢查這條紅線。
 *
 * 用法：node scripts/cache-skew-check.mjs    （exit 0=合規／1=違規）
 * 依賴：僅 stdlib。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 只看瀏覽器端入口與其依賴；scripts/ tests/ 屬 Node 自檢，不受瀏覽器快取制約。
const SCAN_DIRS = ['js'];
// vendor/renderer.js 也屬同一部署單元（同爲 /js 入口的依賴、同樣進 JS 檔期
// 快取），其靜態具名跨檔 import 同樣有連結期崩潰風險，一併納入掃描。
const SCAN_FILES = ['vendor/renderer.js'];
const IGNORE = new Set(['vendor/pkg']);

const NAMED_IMPORT_RE = /import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g;
// 具名＋預設混合（import D, { x } from）也算違規
const MIXED_RE = /import\s+([A-Za-z_$][\w$]*)\s*,\s*\{[^}]*\}\s*from\s*['"]([^'"]+)['"]/g;

function rel(p) {
  return path.relative(ROOT, p).split(path.sep).join('/');
}

function collect(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (IGNORE.has(rel(full))) continue;
    if (e.isDirectory()) collect(full, out);
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function main() {
  const violations = [];
  const targets = [];
  for (const d of SCAN_DIRS) {
    const abs = path.join(ROOT, d);
    if (fs.existsSync(abs)) collect(abs, targets);
  }
  for (const f of SCAN_FILES) {
    const abs = path.join(ROOT, f);
    if (fs.existsSync(abs)) targets.push(abs);
  }
  for (const file of targets) {
      const src = fs.readFileSync(file, 'utf8');
      const lines = src.split('\n');
      const report = (spec, names, idx) => {
        // 相對路徑且指向本站 js/（同部署單元的檔）才算跨檔具名匯入風險。
        if (!spec.startsWith('.')) return;
        violations.push({
          file: rel(file),
          line: idx + 1,
          spec,
          names: names.split(',').map((s) => s.trim()).filter(Boolean).join(', '),
        });
      };
      for (const m of src.matchAll(NAMED_IMPORT_RE)) {
        report(m[2], m[1], src.slice(0, m.index).split('\n').length - 1);
      }
      for (const m of src.matchAll(MIXED_RE)) {
        report(m[2], m[1], src.slice(0, m.index).split('\n').length - 1);
      }
      void lines;
  }

  if (!violations.length) {
    console.log('✅ cache-skew 閘門：js/ 內無靜態具名跨檔匯入（混合快取不會再整頁打死）');
    return 0;
  }
  console.error('❌ cache-skew 違規：以下靜態具名匯入在混合快取下會造成連結期 SyntaxError（整頁按鈕全死）：');
  for (const v of violations) {
    console.error(`   ${v.file}:${v.line}  import { ${v.names} } from '${v.spec}'`);
  }
  console.error('   改法：import * as m from \'...\' 再以解構取用並提供預設值；');
  console.error('   缺符號時讓該功能降級＋顯示可讀警示，不得讓入口模組整頁失能。');
  return 1;
}

process.exit(main());
