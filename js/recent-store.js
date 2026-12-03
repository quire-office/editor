/**
 * 最近檔案本地庫（起始頁／編輯器共用）
 *
 * 隱私紅線：本模組把用戶開過的檔案位元組存在**本機瀏覽器 IndexedDB**，
 * 零上傳、零網路請求——「最近」清單是本地快取，不是雲端服務。
 * 清單可逐檔移除（removeRecent），一鍵清空（clearAll）；移除即真刪。
 *
 * 記錄時機：word.html 開檔成功後（含範例檔之外的一切使用者檔案）。
 * 起始頁選檔後把位元組放唯一 pending token，word.html 載入時依 token 取用並清除。
 *
 * t_00bdaf2b 開機載入面減重：本模組原本是 template-registry（1143 行模板資料）
 * 進入**所有**編輯器頁開機模組圖的隱形通道——只要 import recent-store（三隻編輯器
 * 與起始頁都 import），就被動把整個模板目錄拖進來，而它只在 saveTemplate 驗證
 * 自訂模板 id 時才真被用到。故改為**在該驗證點才動態 import**：載入面從開機期
 * 移到「寫入自訂模板」這個真實使用時機。驗證語義零降標——缺了這層驗證，自訂模板
 * 就能覆蓋內建模板（資料破壞面），所以這裡是**必經**而非選配：動態 import 失敗時
 * 讓 saveTemplate 直接 reject（把原因拋給呼叫端），絕不把「驗證模組載入失敗」
 * 降級成「跳過驗證照樣寫入」。
 */

const DB_NAME = 'quire-editor-recent';
const DB_VERSION = 3;
const LEGACY_STORE = 'files';
const META_STORE = 'meta';
const BLOB_STORE = 'blobs';
const TEMPLATE_STORE = 'templates';
const DRAFT_STORE = 'drafts';

export const PENDING_KEY = 'pend';
export const MAX_STORE_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_RECENT_ITEMS = 20;
export const MAX_TOTAL_STORE_BYTES = 100 * 1024 * 1024;

const PENDING_PREFIX = 'pend:';
const PENDING_TTL_MS = 5 * 60 * 1000;

function toUint8Array(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return new Uint8Array(bytes || 0);
}

function isQuotaError(err) {
  return !!(
    err &&
    (err.name === 'QuotaExceededError' ||
      err.code === 22 ||
      err.code === 1014)
  );
}

function makePendingToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return PENDING_PREFIX + crypto.randomUUID();
  }
  return (
    PENDING_PREFIX +
    Date.now().toString(36) +
    '-' +
    Math.random().toString(36).slice(2, 10) +
    '-' +
    Math.random().toString(36).slice(2, 10)
  );
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('此瀏覽器不支援 IndexedDB'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const upgradeTx = req.transaction;

      let metaStore;
      if (!db.objectStoreNames.contains(META_STORE)) {
        metaStore = db.createObjectStore(META_STORE, { keyPath: 'id' });
        metaStore.createIndex('openedAt', 'openedAt');
      } else {
        metaStore = upgradeTx.objectStore(META_STORE);
        if (!metaStore.indexNames.contains('openedAt')) {
          metaStore.createIndex('openedAt', 'openedAt');
        }
      }

      let blobStore;
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        blobStore = db.createObjectStore(BLOB_STORE, { keyPath: 'id' });
      } else {
        blobStore = upgradeTx.objectStore(BLOB_STORE);
      }

      // v3：新增 templates（模板市場下載／自訂匯入）與 drafts（各套件本機草稿）
      if (!db.objectStoreNames.contains(TEMPLATE_STORE)) {
        const tplStore = db.createObjectStore(TEMPLATE_STORE, { keyPath: 'id' });
        tplStore.createIndex('app', 'app');
        tplStore.createIndex('installedAt', 'installedAt');
      } else {
        const tplStore = upgradeTx.objectStore(TEMPLATE_STORE);
        if (!tplStore.indexNames.contains('app')) tplStore.createIndex('app', 'app');
        if (!tplStore.indexNames.contains('installedAt')) tplStore.createIndex('installedAt', 'installedAt');
      }

      if (!db.objectStoreNames.contains(DRAFT_STORE)) {
        const draftStore = db.createObjectStore(DRAFT_STORE, { keyPath: 'id' });
        draftStore.createIndex('app', 'app');
        draftStore.createIndex('updatedAt', 'updatedAt');
      } else {
        const draftStore = upgradeTx.objectStore(DRAFT_STORE);
        if (!draftStore.indexNames.contains('app')) draftStore.createIndex('app', 'app');
        if (!draftStore.indexNames.contains('updatedAt')) draftStore.createIndex('updatedAt', 'updatedAt');
      }

      // v1 -> v2 相容遷移：把舊 files store 拆分至 meta 與 blobs
      if (db.objectStoreNames.contains(LEGACY_STORE)) {
        const legacyStore = upgradeTx.objectStore(LEGACY_STORE);
        const cursorReq = legacyStore.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) {
            try {
              db.deleteObjectStore(LEGACY_STORE);
            } catch {
              try {
                legacyStore.clear();
              } catch {
                // ignore cleanup fallback errors
              }
            }
            return;
          }
          const rec = cursor.value;
          if (rec && rec.id) {
            const id = String(rec.id);
            const rawBytes = rec.bytes ? toUint8Array(rec.bytes) : new Uint8Array(0);
            if (id === PENDING_KEY || id.startsWith(PENDING_PREFIX)) {
              blobStore.put({
                id,
                name: rec.name || '',
                bytes: rawBytes,
                createdAt: rec.createdAt || rec.openedAt || Date.now(),
              });
            } else {
              metaStore.put({
                id,
                name: rec.name || '',
                size: rawBytes.byteLength,
                openedAt: rec.openedAt || Date.now(),
              });
              blobStore.put({
                id,
                bytes: rawBytes,
              });
            }
            // 搬一筆立刻刪舊store一筆（all-fixes 審查 MEDIUM-1）：等游標跑完才
            // deleteObjectStore 會讓配額需求暫時翻倍——v1 原有 80MB 而剩餘配額
            // 不足 160MB 時 blobStore.put 觸 QuotaExceededError → 整個升級交易
            // 回滾 v1 → 之後每次 openDb（含 clearAll）重跑同一遷移必敗＝永久鎖死。
            // 同交易內的 cursor.delete() 交易回滾時一併回滾，舊資料安全性不損。
            cursor.delete();
          }
          cursor.continue();
        };
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // all-fixes 審查 MEDIUM-1 後半：別分頁持有舊版本時，本頁的升級請求會卡在
      // blocked（Promise 永遠不 resolve → 起始頁永掛「讀取中…」）；持有中的連線
      // 遇到別頁升級則要主動 close 讓路。兩邊都補出口。
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onblocked = () => {
      // 遲到的 onsuccess 若只 resolve（Promise 已 reject，resolve 是 no-op），
      // 這條連線就永久不閉——洩漏的舊版本連線會讓之後每次升級請求永久 blocked
      // ＝起始頁永久鎖死，比原本的卡住更糟。補一個只負責關連線的 success。
      req.onsuccess = () => {
        try {
          req.result.close();
        } catch {
          // ignore：已在錯誤路徑上，關不掉也無從補救
        }
      };
      reject(new Error('本地最近清單升級被其他分頁阻塞，請關閉其他開著的編輯器分頁後重試'));
    };
    req.onerror = () => reject(req.error || new Error('IndexedDB 開啟失敗'));
  });
}

function hashName(name, bytes) {
  // 穩定 id：檔名＋大小＋均勻取樣 64 位元組雜湊（FNV-1a，零依賴）。
  const view = toUint8Array(bytes);
  let h = 0x811c9dc5;
  const s = name + ':' + view.length;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const len = view.length;
  if (len > 0) {
    const samples = Math.min(64, len);
    if (samples === len) {
      for (let i = 0; i < len; i++) {
        h ^= view[i];
        h = Math.imul(h, 0x01000193);
      }
    } else {
      for (let i = 0; i < samples; i++) {
        const idx = Math.floor((i * (len - 1)) / (samples - 1));
        h ^= view[idx];
        h = Math.imul(h, 0x01000193);
      }
    }
  }
  return (h >>> 0).toString(36) + '-' + len;
}

function writeRecentWithPrune(db, entry, evictOldestHalf) {
  return new Promise((resolve, reject) => {
    const t = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
    const metaStore = t.objectStore(META_STORE);
    const blobStore = t.objectStore(BLOB_STORE);

    const getAllReq = metaStore.getAll();
    getAllReq.onsuccess = () => {
      const existing = (getAllReq.result || [])
        .filter((r) => r && r.id && r.id !== entry.id && r.id !== PENDING_KEY && !String(r.id).startsWith(PENDING_PREFIX));

      // 依 openedAt 由新到舊排序
      existing.sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));

      const toDelete = [];
      let candidates = existing;

      if (evictOldestHalf && candidates.length > 0) {
        const evictCount = Math.ceil(candidates.length / 2);
        const keepCount = Math.max(0, candidates.length - evictCount);
        toDelete.push(...candidates.slice(keepCount));
        candidates = candidates.slice(0, keepCount);
      }

      let keptCount = 0;
      let totalBytes = entry.size;
      const maxExistingItems = Math.max(0, MAX_RECENT_ITEMS - 1);

      for (const item of candidates) {
        const itemSize = typeof item.size === 'number' && item.size >= 0 ? item.size : 0;
        if (keptCount < maxExistingItems && totalBytes + itemSize <= MAX_TOTAL_STORE_BYTES) {
          keptCount++;
          totalBytes += itemSize;
        } else {
          toDelete.push(item);
        }
      }

      for (const item of toDelete) {
        metaStore.delete(item.id);
        blobStore.delete(item.id);
      }

      metaStore.put({
        id: entry.id,
        name: entry.name,
        size: entry.size,
        openedAt: entry.openedAt,
      });
      blobStore.put({
        id: entry.id,
        bytes: entry.bytes,
      });
    };

    t.oncomplete = () => resolve(entry.id);
    t.onerror = () => reject(t.error || new Error('IndexedDB 交易失敗'));
    t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
  });
}

export async function recordOpen(name, bytes) {
  const view = toUint8Array(bytes);
  if (view.byteLength > MAX_STORE_FILE_BYTES) {
    const err = new Error('檔案超過本機儲存上限（50 MB）');
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  const db = await openDb();
  try {
    const id = hashName(name, view);
    const entry = {
      id,
      name,
      size: view.byteLength,
      openedAt: Date.now(),
      bytes: view,
    };
    try {
      await writeRecentWithPrune(db, entry, false);
    } catch (err) {
      if (isQuotaError(err)) {
        await writeRecentWithPrune(db, entry, true);
      } else {
        throw err;
      }
    }
    return id;
  } finally {
    db.close();
  }
}

export async function listRecent(limit = MAX_RECENT_ITEMS) {
  const db = await openDb();
  try {
    const all = await new Promise((resolve, reject) => {
      const t = db.transaction(META_STORE, 'readonly');
      const req = t.objectStore(META_STORE).getAll();
      t.oncomplete = () => resolve(req.result || []);
      t.onerror = () => reject(t.error || new Error('IndexedDB 讀取失敗'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
    });

    const filtered = all.filter(
      (r) => r && r.id && r.id !== PENDING_KEY && !String(r.id).startsWith(PENDING_PREFIX)
    );
    filtered.sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
    return filtered.slice(0, limit).map(({ id, name, openedAt, size }) => ({
      id,
      name,
      openedAt,
      size: typeof size === 'number' ? size : 0,
    }));
  } finally {
    db.close();
  }
}

export async function getRecent(id) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction([META_STORE, BLOB_STORE], 'readonly');
      const metaReq = t.objectStore(META_STORE).get(id);
      const blobReq = t.objectStore(BLOB_STORE).get(id);
      t.oncomplete = () => {
        const meta = metaReq.result;
        const blob = blobReq.result;
        if (!meta && !blob) {
          resolve(null);
          return;
        }
        const bytes = blob && blob.bytes ? blob.bytes : null;
        resolve({
          id,
          name: (meta && meta.name) || (blob && blob.name) || '',
          openedAt: (meta && meta.openedAt) || 0,
          size: (meta && typeof meta.size === 'number')
            ? meta.size
            : (bytes ? bytes.byteLength : 0),
          bytes,
        });
      };
      t.onerror = () => reject(t.error || new Error('IndexedDB 讀取失敗'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
    });
  } finally {
    db.close();
  }
}

export async function removeRecent(id) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
      t.objectStore(META_STORE).delete(id);
      t.objectStore(BLOB_STORE).delete(id);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('IndexedDB 刪除失敗'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
    });
  } finally {
    db.close();
  }
}

export async function clearAll() {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction([META_STORE, BLOB_STORE], 'readwrite');
      t.objectStore(META_STORE).clear();
      t.objectStore(BLOB_STORE).clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('IndexedDB 清空失敗'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
    });
  } finally {
    db.close();
  }
}

export async function putPending(bytes, name) {
  const view = toUint8Array(bytes);
  if (view.byteLength > MAX_STORE_FILE_BYTES) {
    const err = new Error('檔案超過本機儲存上限（50 MB）');
    err.code = 'FILE_TOO_LARGE';
    throw err;
  }

  const token = makePendingToken();
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction(BLOB_STORE, 'readwrite');
      t.objectStore(BLOB_STORE).put({
        id: token,
        name,
        bytes: view,
        createdAt: Date.now(),
      });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('IndexedDB 暫存失敗'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
    });
    return token;
  } finally {
    db.close();
  }
}

export async function takePending(token) {
  const targetKey = token || PENDING_KEY;
  const now = Date.now();
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      let taken = null;
      const t = db.transaction(BLOB_STORE, 'readwrite');
      const os = t.objectStore(BLOB_STORE);

      const getReq = os.get(targetKey);
      getReq.onsuccess = () => {
        if (getReq.result) {
          taken = getReq.result;
          os.delete(targetKey);
        }
      };

      // 同交易順便清除超過 5 分鐘的孤兒 pend:* 紀錄
      const range =
        typeof IDBKeyRange !== 'undefined'
          ? IDBKeyRange.bound(PENDING_PREFIX, PENDING_PREFIX + '\uffff')
          : null;
      const sweepReq = range ? os.openCursor(range) : os.openCursor();
      sweepReq.onsuccess = () => {
        const cursor = sweepReq.result;
        if (!cursor) return;
        const key = String(cursor.key);
        const val = cursor.value;
        if (key !== targetKey && key.startsWith(PENDING_PREFIX)) {
          const ts = (val && (val.createdAt || val.openedAt)) || 0;
          if (!ts || now - ts > PENDING_TTL_MS) {
            cursor.delete();
          }
        }
        cursor.continue();
      };

      t.oncomplete = () => resolve(taken);
      t.onerror = () => reject(t.error || new Error('IndexedDB 讀取暫存失敗'));
      t.onabort = () => reject(t.error || new Error('IndexedDB 交易中止'));
    });
  } finally {
    db.close();
  }
}


function estimateJsonBytes(obj) {
  try {
    const str = JSON.stringify(obj);
    return typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(str).byteLength
      : str.length * 2;
  } catch {
    return 0;
  }
}

function broadcastStorageChange(reason) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel('quire-storage');
    ch.postMessage({ reason, at: Date.now() });
    ch.close();
  } catch {
    // ignore unsupported BroadcastChannel environments
  }
}

export async function saveTemplate(tpl) {
  if (!tpl || typeof tpl.id !== 'string' || !tpl.id.trim()) {
    throw new Error('無效的模板資料（缺少 id）');
  }
  // 模板註冊表延遲到這裡才載入（見本檔頂註）。這是**必經**的驗證步驟：
  // 載入失敗就 reject，絕不降級成「跳過驗證照樣寫入」——那會讓自訂模板蓋掉內建模板。
  const tplRegistry = await import('./template-registry.js');
  const normalized = typeof tplRegistry.normalizeTemplateSchema === 'function'
    ? tplRegistry.normalizeTemplateSchema(tpl, { rejectBuiltInIdCollision: Boolean(tpl.custom) })
    : tpl;
  if (typeof tplRegistry.isBuiltInTemplateId === 'function' && tplRegistry.isBuiltInTemplateId(normalized.id)) {
    throw new Error(`模板 id「${normalized.id}」與內建模板衝突，拒絕覆蓋內建模板`);
  }
  const now = Date.now();
  const record = {
    ...normalized,
    id: normalized.id.trim(),
    app: String(normalized.app || 'docs').toLowerCase(),
    installedAt: tpl.installedAt || now,
    updatedAt: now,
    size: estimateJsonBytes(normalized),
  };
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction(TEMPLATE_STORE, 'readwrite');
      t.objectStore(TEMPLATE_STORE).put(record);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('模板寫入 IndexedDB 失敗'));
      t.onabort = () => reject(t.error || new Error('模板寫入交易中止'));
    });
    broadcastStorageChange('template-saved');
    return record;
  } finally {
    db.close();
  }
}

export async function listInstalledTemplates(app = null) {
  const db = await openDb();
  try {
    const all = await new Promise((resolve, reject) => {
      const t = db.transaction(TEMPLATE_STORE, 'readonly');
      const os = t.objectStore(TEMPLATE_STORE);
      const req = app ? os.index('app').getAll(String(app).toLowerCase()) : os.getAll();
      t.oncomplete = () => resolve(req.result || []);
      t.onerror = () => reject(t.error || new Error('讀取已下載模板失敗'));
      t.onabort = () => reject(t.error || new Error('讀取已下載模板交易中止'));
    });
    all.sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
    return all;
  } finally {
    db.close();
  }
}

export async function getInstalledTemplate(id) {
  if (!id) return null;
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(TEMPLATE_STORE, 'readonly');
      const req = t.objectStore(TEMPLATE_STORE).get(String(id));
      t.oncomplete = () => resolve(req.result || null);
      t.onerror = () => reject(t.error || new Error('讀取模板失敗'));
      t.onabort = () => reject(t.error || new Error('讀取模板交易中止'));
    });
  } finally {
    db.close();
  }
}

export async function removeInstalledTemplate(id) {
  if (!id) return;
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction(TEMPLATE_STORE, 'readwrite');
      t.objectStore(TEMPLATE_STORE).delete(String(id));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('移除模板失敗'));
      t.onabort = () => reject(t.error || new Error('移除模板交易中止'));
    });
    broadcastStorageChange('template-removed');
  } finally {
    db.close();
  }
}

export async function clearTemplates() {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction(TEMPLATE_STORE, 'readwrite');
      t.objectStore(TEMPLATE_STORE).clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('清空模板失敗'));
      t.onabort = () => reject(t.error || new Error('清空模板交易中止'));
    });
    broadcastStorageChange('templates-cleared');
  } finally {
    db.close();
  }
}

export async function saveDraft(app, payload, name = '') {
  const key = `draft:${String(app || 'docs').toLowerCase()}`;
  const rec = {
    id: key,
    app: String(app || 'docs').toLowerCase(),
    name: String(name || ''),
    payload,
    updatedAt: Date.now(),
    size: estimateJsonBytes(payload),
  };
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction(DRAFT_STORE, 'readwrite');
      t.objectStore(DRAFT_STORE).put(rec);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('寫入草稿失敗'));
      t.onabort = () => reject(t.error || new Error('寫入草稿交易中止'));
    });
    return rec;
  } finally {
    db.close();
  }
}

export async function getDraft(app) {
  const key = `draft:${String(app || 'docs').toLowerCase()}`;
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(DRAFT_STORE, 'readonly');
      const req = t.objectStore(DRAFT_STORE).get(key);
      t.oncomplete = () => resolve(req.result || null);
      t.onerror = () => reject(t.error || new Error('讀取草稿失敗'));
      t.onabort = () => reject(t.error || new Error('讀取草稿交易中止'));
    });
  } finally {
    db.close();
  }
}

export async function getStorageSummary() {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction([META_STORE, BLOB_STORE, TEMPLATE_STORE, DRAFT_STORE], 'readonly');
      const metaReq = t.objectStore(META_STORE).getAll();
      const blobReq = t.objectStore(BLOB_STORE).getAll();
      const tplReq = t.objectStore(TEMPLATE_STORE).getAll();
      const draftReq = t.objectStore(DRAFT_STORE).getAll();
      t.oncomplete = () => {
        const files = (metaReq.result || []).filter(
          (r) => r && r.id && r.id !== PENDING_KEY && !String(r.id).startsWith(PENDING_PREFIX)
        );
        const pendingBlobs = (blobReq.result || []).filter(
          (r) => r && r.id && (r.id === PENDING_KEY || String(r.id).startsWith(PENDING_PREFIX))
        );
        const templates = tplReq.result || [];
        const drafts = draftReq.result || [];
        const fileBytes = files.reduce((s, r) => s + (typeof r.size === 'number' ? r.size : 0), 0);
        const pendingBytes = pendingBlobs.reduce((s, r) => {
          const b = r && r.bytes;
          return s + (b && typeof b.byteLength === 'number' ? b.byteLength : 0);
        }, 0);
        const templateBytes = templates.reduce((s, r) => s + (typeof r.size === 'number' ? r.size : estimateJsonBytes(r)), 0);
        const draftBytes = drafts.reduce((s, r) => s + (typeof r.size === 'number' ? r.size : estimateJsonBytes(r)), 0);
        resolve({
          fileCount: files.length,
          fileBytes,
          pendingBytes,
          templateCount: templates.length,
          templateBytes,
          draftCount: drafts.length,
          draftBytes,
          totalBytes: fileBytes + pendingBytes + templateBytes + draftBytes,
        });
      };
      t.onerror = () => reject(t.error || new Error('讀取儲存摘要失敗'));
      t.onabort = () => reject(t.error || new Error('讀取儲存摘要交易中止'));
    });
  } finally {
    db.close();
  }
}

export async function clearAllData() {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction([META_STORE, BLOB_STORE, TEMPLATE_STORE, DRAFT_STORE], 'readwrite');
      t.objectStore(META_STORE).clear();
      t.objectStore(BLOB_STORE).clear();
      t.objectStore(TEMPLATE_STORE).clear();
      t.objectStore(DRAFT_STORE).clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error || new Error('清空所有本機資料失敗'));
      t.onabort = () => reject(t.error || new Error('清空所有本機資料交易中止'));
    });
  } finally {
    db.close();
  }

  let localStorageCleared = true;
  let localStorageRemovedCount = 0;
  let localStorageError = null;
  try {
    if (typeof localStorage !== 'undefined') {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && /^quire/i.test(k)) keys.push(k);
      }
      for (const k of keys) {
        localStorage.removeItem(k);
        localStorageRemovedCount += 1;
      }
    }
  } catch (err) {
    localStorageCleared = false;
    localStorageError = err && err.message ? err.message : String(err);
  }

  broadcastStorageChange('cleared');
  return {
    idbCleared: true,
    localStorageCleared,
    localStorageRemovedCount,
    localStorageError,
  };
}
