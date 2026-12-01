/**
 * qslides_core_compat_probe.mjs — C3 回歸探針：外殼匯出 .pptx 餵給 Rust 核心 PresentationPackage::from_bytes 必須 Ok
 *
 * 用法：
 *   node tests/qslides_core_compat_probe.mjs
 *   env：QUIRE_PPTX_CORE_REPO（預設 /home/jerry/projects/quire/.worktrees/pptx-core）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as coreMod from '../js/qslides-core.js';
import * as pptxMod from '../js/qslides-pptx.js';

const CORE_REPO = process.env.QUIRE_PPTX_CORE_REPO || '/home/jerry/projects/quire/.worktrees/pptx-core';
if (!fs.existsSync(path.join(CORE_REPO, 'core/pptx/Cargo.toml'))) {
  console.log(`[SKIP] 找不到 Rust 核心工作樹（${CORE_REPO}），跳過 PresentationPackage::from_bytes 交叉驗證。`);
  process.exit(0);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qslides-core-compat-'));
try {
  // 1. 匯出內建示範簡報（含講者備忘稿、矩形、文字框）
  const c1 = new coreMod.QSlidesCore();
  c1.loadPresentation(coreMod.createSamplePresentation());
  c1.goToSlide(1);
  c1.setSlideNotes('第二頁核心交叉驗證備忘稿');
  fs.writeFileSync(path.join(tmpDir, 'shell_sample.pptx'), pptxMod.exportPptxBytes(c1));

  // 2. 若本機有對抗語料，再匯出 t1（多頁文字）、t2（含圖＋圖形）與 t3（表格轉存）之產物
  //    （t5 全檔僅 8 字，低於 pptx_p0_p2.rs 對政府簡報的 >=20 字門檻，故不混入該 env 目錄）
  const corpusDir = '/home/jerry/.hermes/cache/scratch/pptx_corpus';
  for (const name of ['t1_text_16x9.pptx', 't2_media_shapes.pptx', 't3_table_chart.pptx']) {
    const p = path.join(corpusDir, name);
    if (!fs.existsSync(p)) continue;
    const doc = await pptxMod.importPptxBytes(new Uint8Array(fs.readFileSync(p)), name);
    const c = new coreMod.QSlidesCore();
    c.loadPresentation(doc);
    fs.writeFileSync(path.join(tmpDir, `shell_reexport_${name}`), pptxMod.exportPptxBytes(c));
  }

  console.log(`已匯出 ${fs.readdirSync(tmpDir).length} 份外殼產物至 ${tmpDir}，送交 quire-pptx PresentationPackage::from_bytes 驗證...`);
  execFileSync(
    'cargo',
    ['test', '-p', 'quire-pptx', '--test', 'pptx_p0_p2', 'pptx_real_taiwan_gov_corpus_when_env_set', '--', '--exact', '--nocapture'],
    {
      cwd: CORE_REPO,
      env: { ...process.env, QUIRE_GOV_PPTX_DIR: tmpDir },
      stdio: 'inherit',
    },
  );
  console.log('✓ C3 交叉驗證 PASS：外殼匯出 .pptx 全部通過 Rust PresentationPackage::from_bytes。');
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
