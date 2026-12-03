/**
 * deferred-loader.js — 開機載入面減重的共用延遲模組載入器（t_00bdaf2b）
 *
 * 存在理由：word.html／sheet.html／slides.html 的開機模組圖原本**無條件**拖進
 * template-registry（1143 行模板資料）、quire-template-gallery、模板市場儲存列與
 * 嵌入協定橋。使用者多數這輩子不會點「設計」頁籤、不會開模板市場、也不會把編輯器
 * 嵌進別站——卻每次都為它們付解析／編譯／物件成形成本。行動裝置與低記憶體環境
 * （V12④ 裁決實錄：4G cgroup 下 DPR=2 重載期 renderer OOM-crash）最先被這個峰值壓垮。
 *
 * 本檔只做一件事，而且只做對：把「用到才載入」變成一個**不會靜默失敗**的契約。
 *
 * 鐵律（卡面 t_00bdaf2b：延遲載入的「尚未就緒」窗口要有明確錯誤路徑，不准靜默失敗）：
 *   1. `ready()`（同步取用）**永不回 undefined**：尚未就緒時擲
 *      `QuireModuleNotReadyError`（`code='MODULE_NOT_READY'`、`name` 固定），
 *      呼叫端拿到的是人話錯誤，不是 `undefined.foo is not a function` 的 TypeError。
 *   2. `load()` 失敗（網路 404／模組自身拋錯／混合快取缺檔）一律**保留原因**：
 *      失敗原因留在該 key 供判讀，同時清空 in-flight 佔位讓呼叫端能真的重試
 *      （不吞、不回空物件），並派 `quire-deferred-load-error` CustomEvent
 *      （detail: {key, code, message}）讓 UI 能誠實告知使用者，而不是「點了沒反應」。
 *   3. 未知 key 立刻擲 `MODULE_UNKNOWN_KEY`——把打錯字變成紅燈，而不是變成
 *      「永遠 pending」或「悄悄沒載入」。
 *   4. 冪等：同一 key 並發呼叫共用同一條 in-flight Promise（不多抓一次網路、
 *      不出現兩份模組執行個體）。
 *
 * cache-skew 紅線（scripts/cache-skew-check.mjs）：本檔對同站 JS 零靜態具名匯入
 * （延遲載入本檔的模組一律經 `import()` 取命名空間），混合快取下缺符號只降級不整頁死。
 * 動態 import 的失敗由本檔兜住並升級成明確錯誤——這正是第 11-30 事故「連結期崩潰
 * 整頁死」的對照面：延遲載入把崩潰面換成可處理的拒收，前提是拒收必須看得見。
 *
 * Node 自檢環境（無 window）安全：本檔求值期不碰 document/window，僅在瀏覽器掛
 * `window.QuireDeferred` 給探針與 UI 使用。
 */

export const MODULE_NOT_READY = 'MODULE_NOT_READY';
export const MODULE_UNKNOWN_KEY = 'MODULE_UNKNOWN_KEY';
export const MODULE_LOAD_FAILED = 'MODULE_LOAD_FAILED';
export const DEFERRED_LOAD_ERROR_EVENT = 'quire-deferred-load-error';

/** 具名錯誤：讓上層能用 `err.code` 與 `err.name` 判讀，而不是靠字串比對猜。 */
export class QuireModuleNotReadyError extends Error {
  constructor(code, key, message, detail = {}) {
    super(message);
    this.name = 'QuireModuleNotReadyError';
    this.code = code;
    this.key = key;
    for (const [k, v] of Object.entries(detail)) {
      if (!(k in this)) this[k] = v;
    }
  }
}

/** key → { importer, promise, error, mod }。單一真值源，不另設第二份狀態。 */
const REGISTRY = new Map();

function reportLoadError(err) {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(DEFERRED_LOAD_ERROR_EVENT, {
      detail: { key: err.key, code: err.code, message: err.message },
    }));
  } catch { /* 派發失敗不改變拒收語義：錯誤本身已經擲出去了 */ }
}

/**
 * 註冊一個延遲模組。`importer` 是零參數的 `() => import('./x.js')`——
 * 必須是**箭頭包住的動態 import**，否則打包器／靜態分析看不到它還好，
 * 更要緊的是別讓瀏覽器在求值期就把它變成靜態依賴。
 */
export function defineDeferredModule(key, importer) {
  if (typeof key !== 'string' || !key) {
    throw new QuireModuleNotReadyError(MODULE_UNKNOWN_KEY, String(key), '延遲模組 key 無效');
  }
  if (typeof importer !== 'function') {
    throw new QuireModuleNotReadyError(MODULE_UNKNOWN_KEY, key, `延遲模組「${key}」缺少 importer 函式`);
  }
  if (!REGISTRY.has(key)) REGISTRY.set(key, { importer, promise: null, error: null, mod: null });
  return key;
}

export function isDeferredModuleReady(key) {
  const e = REGISTRY.get(key);
  return !!(e && e.mod);
}

/** 已註冊的 key 清單（探針與除錯用；不含模組內容，避免把資料面扯進來）。 */
export function deferredModuleKeys() {
  return [...REGISTRY.keys()];
}

/**
 * 取用延遲模組（非同步）。回傳命名空間；失敗一律拒收（見頂部鐵律 2）。
 * 失敗後可重試：失敗原因留在 `error` 供判讀，但 in-flight 佔位清空，
 * 讓使用者再點一次能真的重試（網路抖動不該變成永久殘廢）。
 */
export function loadDeferredModule(key) {
  const entry = REGISTRY.get(key);
  if (!entry) {
    const err = new QuireModuleNotReadyError(
      MODULE_UNKNOWN_KEY, key,
      `未註冊的延遲模組「${key}」——請於呼叫端先 defineDeferredModule（打錯字要看得見，不可默默不載入）`,
    );
    reportLoadError(err);
    return Promise.reject(err);
  }
  if (entry.mod) return Promise.resolve(entry.mod);
  if (entry.promise) return entry.promise;
  const promise = (async () => {
    let mod;
    try {
      mod = await entry.importer();
    } catch (cause) {
      const msg = cause && cause.message ? cause.message : String(cause);
      const err = new QuireModuleNotReadyError(
        MODULE_LOAD_FAILED, key,
        `延遲模組「${key}」載入失敗：${msg}（請重新整理取回最新版本；不會靜默降級成空白功能）`,
        { cause: msg },
      );
      entry.error = err;
      entry.promise = null;
      reportLoadError(err);
      throw err;
    }
    if (!mod || typeof mod !== 'object') {
      const err = new QuireModuleNotReadyError(
        MODULE_LOAD_FAILED, key, `延遲模組「${key}」載入回傳非模組物件`,
      );
      entry.error = err;
      entry.promise = null;
      reportLoadError(err);
      throw err;
    }
    entry.mod = mod;
    entry.promise = null;
    entry.error = null;
    return mod;
  })();
  entry.promise = promise;
  return promise;
}

/**
 * 同步取用：已就緒→命名空間；未就緒→擲具名錯誤（**絕不回 undefined**）。
 * 給「同步路徑但需要延遲模組」的呼叫端使用（例如既有同步 getter），讓它拿到
 * 可判讀的 MODULE_NOT_READY，而不是 `Cannot read properties of undefined`。
 */
export function readyDeferredModule(key) {
  const entry = REGISTRY.get(key);
  if (!entry) {
    throw new QuireModuleNotReadyError(
      MODULE_UNKNOWN_KEY, key,
      `未註冊的延遲模組「${key}」——同步取用同樣拒收，不降級成 undefined`,
    );
  }
  if (!entry.mod) {
    const why = entry.error
      ? `先前載入已失敗（${entry.error.message}），請重試 loadDeferredModule`
      : '尚未載入：請改用 await loadDeferredModule(key)';
    throw new QuireModuleNotReadyError(
      MODULE_NOT_READY, key,
      `延遲模組「${key}」尚未就緒：${why}`,
      { loadFailed: Boolean(entry.error) },
    );
  }
  return entry.mod;
}

/** 探針專用快照：不觸發載入，只報「目前什麼狀態」。 */
export function deferredModuleState(key) {
  const entry = REGISTRY.get(key);
  if (!entry) return { key, registered: false, ready: false, failed: false };
  return {
    key,
    registered: true,
    ready: Boolean(entry.mod),
    loading: Boolean(entry.promise),
    failed: Boolean(entry.error),
    lastError: entry.error ? { code: entry.error.code, message: entry.error.message } : null,
  };
}

if (typeof window !== 'undefined') {
  // 掛全域給探針與除錯用。命名刻意不與既有 QWordShell/QSheetShell 重疊，
  // 也不承載任何使用者可見職能——它是載入器的鏡子，不是第二個 API 面。
  window.QuireDeferred = {
    MODULE_NOT_READY,
    MODULE_UNKNOWN_KEY,
    MODULE_LOAD_FAILED,
    DEFERRED_LOAD_ERROR_EVENT,
    QuireModuleNotReadyError,
    define: defineDeferredModule,
    load: loadDeferredModule,
    ready: readyDeferredModule,
    isReady: isDeferredModuleReady,
    keys: deferredModuleKeys,
    state: deferredModuleState,
  };
}
