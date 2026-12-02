#!/usr/bin/env node
/**
 * gate_honesty_pptx_corpus.mjs — 產出「真 OOXML 位元組」的 .pptx 語料目錄（S9-E）
 *
 * 為什麼要有這支：scripts/qslides_p1_selfcheck.mjs 的「外部真實 .pptx 語料實測」段
 * 由 QUIRE_GOV_PPTX_DIR 門控，而本倉與引擎倉目前**都沒有**可提交的 .pptx 語料
 * （實測：`git ls-tree -r v0.1.0-beta.20 | grep '\.pptx$'` 於編輯器倉與引擎倉皆 0 筆）。
 * 於是該段在任何乾淨 checkout 都跳過——正是「跳過冒充通過」的形態。
 *
 * 本腳本用外殼自己的匯出器（js/qslides-pptx.js exportPptxBytes）把示範簡報與對抗
 * 形態（表格／圖片框／講者備忘）寫成真正的 .pptx 檔，讓 CI 能把 QUIRE_GOV_PPTX_DIR
 * 指到這裡產出的目錄，使那段 importer 斷言**真的執行**。
 *
 * 誠實邊界（必須講清楚）：頂替的是「有真 OOXML 封裝進 importer」這件事，
 * 不是政府語料的髒邊界（巢狀群組、chart、SmartArt、佔位符分層）。後者仍是已知缺口，
 * 見 docs/gate-honesty.md「已知缺口」表——那一段不得因為本腳本存在就宣稱已補齊。
 *
 * 用法：node tests/gate_honesty_pptx_corpus.mjs [輸出目錄]   （預設 <tmp>/gate_honesty_pptx）
 *      rc=0 且印出目錄路徑（最後一列），供 CI 直接 $(...) 取用。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as coreMod from '../js/qslides-core.js';
import * as pptxMod from '../js/qslides-pptx.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-honesty-pptx-')), 'corpus');
fs.mkdirSync(OUT, { recursive: true });

function buildDoc(kind) {
  const c = new coreMod.QSlidesCore();
  c.loadPresentation(coreMod.createSamplePresentation());
  c.goToSlide(1);
  c.setSlideNotes(`S9-E 誠實語料（${kind}）：由外殼匯出器產出的真 OOXML 封裝件`);
  const baseX = 40, baseY = 300;
  if (kind === 'table') {
    c.addElement({ kind: 'table', x: baseX, y: baseY, w: 420, h: 120, rows: [['項目', '狀態'], ['importer', 'ok']], text: '表格對抗態：驗證表格封裝能進 importer' });
  } else if (kind === 'shapes') {
    c.addElement({ kind: 'rect', x: baseX, y: baseY, w: 180, h: 90, fill: '#2563EB', text: '矩形對抗態' });
    c.addElement({ kind: 'text', x: baseX + 220, y: baseY, w: 240, h: 60, text: '文字框對抗態：字多一點以避開最短字數門檻' });
  }
  return c;
}

const written = [];
for (const kind of ['sample', 'table', 'shapes']) {
  const bytes = pptxMod.exportPptxBytes(buildDoc(kind));
  const f = path.join(OUT, `gate_honesty_${kind}.pptx`);
  fs.writeFileSync(f, bytes);
  // 自我驗證：寫完立刻用同一 importer 讀回，確保 CI 拿到的是「能過斷言」的語料，
  // 而不是又造一個讓考卷紅的假語料（那是另一種不誠實）。
  const back = new Uint8Array(fs.readFileSync(f));
  const doc = await pptxMod.importPptxBytes(back, path.basename(f));
  const els = doc.slides.reduce((a, s) => a + s.elements.length, 0);
  if (!(doc.slides.length > 0 && els > 0)) {
    console.error(`產物自驗失敗：${f}（${doc.slides.length} 頁 / ${els} 物件）`);
    process.exit(1);
  }
  written.push(`${path.basename(f)} ${bytes.length}B（${doc.slides.length} 頁/${els} 物件）`);
}
console.error(`已產出 ${written.length} 份 .pptx 語料：${written.join('、')}`);
console.log(OUT);
process.exit(0);
