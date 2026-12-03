#!/usr/bin/env node
/**
 * check-deploy-manifest.mjs — GitHub Pages 部署清單機械鎖（v12 hotfix）
 *
 * 事故根因：v12 新增 templates.html／embed-demo.html／css/templates.css／js/components/*.js，
 * 但 .github/workflows/deploy-pages.yml 的 cp 行仍停留在舊清單 → 線上 404；另完整性閘門
 * for 迴圈也曾漏列全站必載依賴 js/ui-dialog.js。
 *
 * 本腳本機械對照兩件事（缺任一即 exit 1）：
 *   1. 解析 deploy-pages.yml「組裝部署目錄 dist/」段落中的全部 cp 指令，驗證所有 git 追蹤之
 *      執行時檔（根目錄 *.html、css/**.css、js/**.js、白名單外 vendor/** 與執行時圖示）
 *      皆確實被複製進 dist/。
 *   2. 解析同段落之 `for f in ...; do` 完整性閘門清單，驗證上述全數執行時檔皆已納管，
 *      且清單內無已刪檔／未複製之幽靈項目。
 *
 * 用法：node scripts/check-deploy-manifest.mjs [--workflow <path>]   （exit 0=合規／1=缺檔）
 * 依賴：僅 stdlib。繁中註解，禁簡體，署名 ADT109119。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveWorkflowPath() {
  const idx = process.argv.indexOf('--workflow');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  if (process.env.DEPLOY_WORKFLOW_PATH) {
    return path.resolve(process.env.DEPLOY_WORKFLOW_PATH);
  }
  return path.join(ROOT, '.github', 'workflows', 'deploy-pages.yml');
}

// vendor/ 下非瀏覽器執行時之白名單（說明文件與 gitignore 的 wasm 下載目錄）
const VENDOR_NON_RUNTIME_WHITELIST = new Set([
  'vendor/SYNC.md',
]);

// 建置期／外部下載產生，非 git 追蹤但合法出現在部署完整性檢查清單中的產物
const GENERATED_DEPLOY_FILES = new Set([
  'CNAME',
  'vendor/pkg/quire_web.js',
  'vendor/pkg/quire_web_bg.wasm',
]);

// 執行時必要的圖示檔（icons/src/*、icon-map.json、sprite-symbols.part 僅供建置期 gen_icon_sprite.py 使用）
const RUNTIME_ICON_FILES = new Set([
  'icons/quire-mark.svg',
  'icons/LICENSE.txt',
]);

function getGitTrackedFiles() {
  const out = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

function collectRuntimeFiles(tracked) {
  const runtime = [];
  for (const f of tracked) {
    // 根目錄 *.html（排除 tests/ 等子目錄測試治具）
    if (/^[^/]+\.html$/i.test(f)) {
      runtime.push(f);
      continue;
    }
    if (/^css\/.+\.css$/i.test(f)) {
      runtime.push(f);
      continue;
    }
    if (/^js\/.+\.js$/i.test(f)) {
      runtime.push(f);
      continue;
    }
    if (f.startsWith('vendor/')) {
      if (!VENDOR_NON_RUNTIME_WHITELIST.has(f) && !f.startsWith('vendor/pkg/')) {
        runtime.push(f);
      }
      continue;
    }
    if (RUNTIME_ICON_FILES.has(f)) {
      runtime.push(f);
    }
  }
  return runtime.sort();
}

/**
 * 擷取 deploy-pages.yml 中「組裝部署目錄 dist/」步驟之 run: | 腳本內容。
 */
function extractDistStepScript(ymlText) {
  const lines = ymlText.split(/\r?\n/);
  let inDistStep = false;
  let runIndent = -1;
  const buf = [];

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (!inDistStep) {
      if (/^\s*-\s+name:\s*.*dist\//.test(ln)) {
        inDistStep = true;
      }
      continue;
    }
    if (runIndent < 0) {
      const m = ln.match(/^(\s*)run:\s*\|\s*$/);
      if (m) {
        runIndent = m[1].length;
        continue;
      }
      // 遇到下一個 step 仍未找到 run: |
      if (/^\s*-\s+/.test(ln)) break;
      continue;
    }
    if (ln.trim() === '') {
      buf.push('');
      continue;
    }
    const ind = ln.length - ln.trimStart().length;
    if (ind <= runIndent) break;
    buf.push(ln.slice(runIndent + 2));
  }
  return buf;
}

/**
 * 合併行尾反斜線續行並剝除整行註解與行內 # 註解（保留路徑字面）。
 */
function joinShellLogicalLines(lines) {
  const logical = [];
  let acc = '';
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!acc && (trimmed === '' || trimmed.startsWith('#'))) continue;
    // 移除行尾註解（不影響路徑；若單行全為註解則在上方略過）
    const withoutComment = raw.replace(/(^|\s)#.*$/, '');
    const part = withoutComment.trim();
    if (!part) {
      if (acc) {
        logical.push(acc.trim());
        acc = '';
      }
      continue;
    }
    if (part.endsWith('\\')) {
      acc += (acc ? ' ' : '') + part.slice(0, -1).trim();
    } else {
      acc += (acc ? ' ' : '') + part;
      logical.push(acc.trim());
      acc = '';
    }
  }
  if (acc.trim()) logical.push(acc.trim());
  return logical;
}

/**
 * 解析 cp 指令所涵蓋之檔案集合（相對於倉庫根目錄）。
 */
function parseCopiedFiles(logicalLines, trackedSet) {
  const copied = new Set();
  const cpCommands = [];

  for (const line of logicalLines) {
    if (!/^cp\s+/.test(line)) continue;
    const tokens = line.split(/\s+/).filter(Boolean);
    let recursive = false;
    const args = [];
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok.startsWith('-')) {
        if (/[rRa]/.test(tok)) recursive = true;
        continue;
      }
      args.push(tok);
    }
    if (args.length < 2) continue;
    const dest = args[args.length - 1];
    const srcs = args.slice(0, -1);
    cpCommands.push({ line, recursive, srcs, dest });

    if (!dest.startsWith('dist/')) continue;

    for (const rawSrc of srcs) {
      const src = rawSrc.replace(/^\.\//, '');
      if (recursive) {
        // 支援 `cp -r css/. dist/css/` 與 `cp -r js/. dist/js/` 或 `cp -r css dist/`
        const dirPrefix = src.replace(/\/\.?$/, '') + '/';
        for (const tf of trackedSet) {
          if (tf.startsWith(dirPrefix)) copied.add(tf);
        }
      } else {
        copied.add(src);
      }
    }
  }

  return { copied, cpCommands };
}

/**
 * 解析 `for f in ...; do` 完整性閘門清單。
 */
function parseGateManifest(logicalLines) {
  const items = [];
  for (const line of logicalLines) {
    const m = line.match(/^for\s+\w+\s+in\s+(.+?);\s*do\b/);
    if (!m) continue;
    for (const tok of m[1].split(/\s+/).filter(Boolean)) {
      items.push(tok.replace(/^["']|["']$/g, '').replace(/^\.\//, ''));
    }
  }
  return items;
}

function main() {
  const wfPath = resolveWorkflowPath();
  if (!fs.existsSync(wfPath)) {
    console.error(`❌ 找不到 workflow 檔案：${wfPath}`);
    process.exit(1);
  }

  const ymlText = fs.readFileSync(wfPath, 'utf8');
  const stepLines = extractDistStepScript(ymlText);
  if (stepLines.length === 0) {
    console.error(`❌ 無法於 ${path.relative(ROOT, wfPath)} 解析「組裝部署目錄 dist/」步驟之 run 區塊`);
    process.exit(1);
  }

  const tracked = getGitTrackedFiles();
  const trackedSet = new Set(tracked);
  const runtimeFiles = collectRuntimeFiles(tracked);
  const logicalLines = joinShellLogicalLines(stepLines);
  const { copied, cpCommands } = parseCopiedFiles(logicalLines, trackedSet);
  const gateItems = parseGateManifest(logicalLines);
  const gateSet = new Set(gateItems);

  const missingFromCp = runtimeFiles.filter((f) => !copied.has(f));
  const missingFromGate = runtimeFiles.filter((f) => !gateSet.has(f));
  const phantomGateItems = gateItems.filter(
    (f) => !GENERATED_DEPLOY_FILES.has(f) && (!trackedSet.has(f) || !copied.has(f)),
  );

  console.log('='.repeat(72));
  console.log(' 部署清單機械鎖（check-deploy-manifest）');
  console.log('='.repeat(72));
  console.log(`Workflow ：${path.relative(ROOT, wfPath)}`);
  console.log(`執行時檔 ：${runtimeFiles.length} 支（根 HTML＋css/*.css＋js/**.js＋vendor 執行時＋執行時圖示）`);
  console.log(`cp 指令  ：${cpCommands.length} 條，涵蓋 ${copied.size} 支檔案`);
  console.log(`閘門清單 ：${gateSet.size} 筆（含 ${GENERATED_DEPLOY_FILES.size} 筆建置／下載產物）`);

  let failed = false;
  if (cpCommands.length === 0) {
    console.error('❌ 未解析到任何 dist/ cp 指令，請檢查 deploy-pages.yml 結構。');
    failed = true;
  }
  if (gateItems.length === 0) {
    console.error('❌ 未解析到任何完整性閘門 `for f in ...; do` 清單。');
    failed = true;
  }
  if (missingFromCp.length > 0) {
    failed = true;
    console.error(`\n❌ cp 複製段落漏列以下 ${missingFromCp.length} 支執行時檔案（部署後將 404）：`);
    for (const f of missingFromCp) console.error(`   - ${f}`);
  }
  if (missingFromGate.length > 0) {
    failed = true;
    console.error(`\n❌ 完整性閘門清單漏列以下 ${missingFromGate.length} 支執行時檔案：`);
    for (const f of missingFromGate) console.error(`   - ${f}`);
  }
  if (phantomGateItems.length > 0) {
    failed = true;
    console.error(`\n❌ 完整性閘門清單含以下 ${phantomGateItems.length} 筆未進倉或未被 cp 複製之幽靈項目：`);
    for (const f of phantomGateItems) console.error(`   - ${f}`);
  }

  if (failed) {
    console.error('\n❌ 部署清單機械鎖：FAIL（請同步更新 .github/workflows/deploy-pages.yml 的 cp 與完整性閘門清單）');
    process.exit(1);
  }

  console.log('\n✅ 部署清單機械鎖：PASS（全數執行時檔 100% 涵蓋於 cp 與完整性閘門，零缺漏、零幽靈項）');
  process.exit(0);
}

main();
