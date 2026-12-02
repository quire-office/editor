/**
 * gate_report.mjs — 閘門誠實性計數契約（唯一實作點，S9-E）
 *
 * 病識：本倉多支 selfcheck 在「前提缺件／環境變數未設／目標不存在」時印 [SKIP]
 * 或以 rc=0 結束，人類讀到的是一行 PASS，實際上那段代碼根本沒跑。舊尾語
 * 「PASS（跳過 1 項）」把「未執行」混寫進「通過」，肉眼分不出被跳的是哪一條、
 * 丟了它會漏哪類回歸。
 *
 * 契約（預設＝本地開發口徑，向後相容）：
 *   1. 缺件仍跳、rc 仍 0（不得把本地開發變成一跑就紅）。
 *   2. 但每條跳過都必須逐條具名：`[SKIP] <檢查名>（<原因>）`，且尾語寫成
 *      「PASS（0 紅，跳過 N 項：名A；名B）」並在尾語後逐條列
 *      `[未執行] 名 — 原因 ⇒ 丟了它會漏：<回歸類別>`。
 *      禁止只寫「跳過 N 項」這種可被誤讀成通過的彙總。
 *   3. 嚴格模式（環境變數 QUIRE_GATE_STRICT=1，預留給 CI）：任何跳過都算紅
 *      （rc!=0）。「跳過但綠」在嚴格模式下屬違規。
 *
 * 鑑別力：本模組的自我考卷在 tests/gate_honesty_contract_probe.mjs（含 BUGGY
 * 對照臂——把 strict 判定或具名清單摘掉，考卷必須翻紅）。
 *
 * 僅 stdlib。繁中註解，禁簡體禁 emoji，署名 ADT109119。
 */

/** 嚴格模式是否開啟（每次呼叫都重讀，便於同行程內切換與考卷注入）。 */
export function isStrict() {
  return process.env.QUIRE_GATE_STRICT === '1';
}

/**
 * 建立一支閘門的誠實計數器。
 * @param {object} [opts]
 * @param {(msg:string)=>void} [opts.log] 輸出通道（預設 console.log）
 * @returns 計數器：skip()／ids()／detailLines()／skippedCount／failCount()／fail()／exitCode()
 */
export function createGateReporter(opts = {}) {
  const log = opts.log || ((m) => console.log(m));
  const skips = [];
  const fails = [];

  /**
   * 記一條「這段檢查這次沒跑」。呼叫端必須在同一處自行 return／略過該段斷言。
   * @param {string} name 被跳過的檢查名（必填，逐條具名是契約核心）
   * @param {string} reason 為什麼跳（缺哪個環境變數／哪個目錄／哪個前提）
   * @param {string} [loses] 丟了它會漏掉哪類回歸
   */
  function skip(name, reason, loses) {
    if (!name || !String(name).trim()) {
      throw new Error('gate_report：skip() 需要非空的檢查名——匿名跳過＝無法復原的盲區');
    }
    if (!reason || !String(reason).trim()) {
      throw new Error(`gate_report：skip('${name}') 需要原因——講不出原因就不是跳過，是偷跑`);
    }
    const nm = String(name).trim();
    if (skips.some((s) => s.name === nm)) {
      throw new Error(`gate_report：跳過項名稱重複（${nm}）——同一段檢查不得記兩次，計數會失真`);
    }
    skips.push({ name: nm, reason: String(reason).trim(), loses: loses ? String(loses).trim() : '' });
    log(`  [SKIP] ${nm}（${String(reason).trim()}）`);
    return nm;
  }

  /** 記一條紅燈（僅供想要統一計數的腳本使用；不改寫既有 assert 者可略過）。 */
  function fail(msg) {
    fails.push(String(msg));
    return msg;
  }

  /** 跳過項名稱串（尾語用；以全形分號分隔，避免與頓號句讀混淆）。 */
  function ids() {
    return skips.map((s) => s.name).join('；');
  }

  /** 逐條「未執行」明細（尾語之後原樣印出）。 */
  function detailLines() {
    return skips.map((s) =>
      `  [未執行] ${s.name} — ${s.reason}` + (s.loses ? ` ⇒ 丟了它會漏：${s.loses}` : ''));
  }

  /**
   * 依契約算 rc：紅燈優先；其餘看嚴格模式下有沒有跳過。
   * @param {number} [extraFails] 腳本自身的既有紅燈數（不影響既有紅燈判定，只併入）
   */
  function exitCode(extraFails = 0) {
    if (extraFails > 0 || fails.length > 0) return 1;
    if (skips.length === 0) return 0;
    return isStrict() ? 1 : 0;
  }

  return {
    skip,
    fail,
    ids,
    detailLines,
    exitCode,
    skippedCount: () => skips.length,
    failCount: () => fails.length,
    skips: () => skips.slice(),
  };
}

/**
 * 尾語的跳過片段：無法被誤讀成通過的寫法。
 * 例：`（0 紅，跳過 1 項：外部真實 .pptx 語料實測）`；零跳過時回傳零跳過語。
 */
export function skipTail(reporter, failCount = 0) {
  const n = reporter.skippedCount();
  if (n === 0) return `（${failCount} 紅，0 跳過）`;
  return `（${failCount} 紅，跳過 ${n} 項：${reporter.ids()}）`;
}

/**
 * 嚴格模式且有跳過時的 FAIL 首語（回傳 null 表示不必改寫 PASS 尾語）。
 * 為什麼要有它：嚴格模式下 rc 已翻紅，若尾語還印「PASS（…跳過 1 項…）」就是
 * 用字面綠燈配紅 rc——人眼讀到的是 PASS，只有 exit code 說實話，等於把不誠實
 * 從「瞞過 rc」降級成「瞞過螢幕」。這裡讓螢幕與 rc 講同一句話。
 * @param {object} reporter 計數器
 * @param {string} head 該腳本的尾語首段（例：` 自檢結果: ` 或 `自檢結果：`），
 *                      以便與既有 PASS 尾語同族（全形／半形冒號逐檔不同，不強行統一）。
 */
export function strictFailLine(reporter, head = ' 自檢結果: ') {
  const n = reporter.skippedCount();
  if (n === 0 || !isStrict()) return null;
  return `${head}FAIL — 嚴格模式：${n} 項未執行不得冒充通過（${reporter.ids()}）`;
}

/**
 * 嚴格模式下把「跳過」翻成紅的結尾說明列（預設模式回傳說明性提示）。
 */
export function strictNotice(reporter) {
  if (reporter.skippedCount() === 0) return [];
  return isStrict()
    ? [`  [嚴格模式] QUIRE_GATE_STRICT=1：${reporter.skippedCount()} 項未執行一律算紅（跳過不得冒充通過）`]
    : [`  （提示）設 QUIRE_GATE_STRICT=1 可把上述 ${reporter.skippedCount()} 項未執行改為紅燈——CI 用此口徑`];
}
