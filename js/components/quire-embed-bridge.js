/**
 * Quire 嵌入編輯器 Guest 端 postMessage 雙向協定橋接模組
 *
 * 協定命名空間：QUIRE_EMBED_PROTOCOL = 'quire-embed/v1'
 *
 * 安全契約（#4a）：
 * - 嚴禁使用 '*' 作為 targetOrigin 或 catch fallback；解析不出明確的 http(s) origin
 *   時一律拒絕送出並回報安全錯誤（console.error + onSecurityError + CustomEvent）。
 * - 收端雙向驗證 ev.source === window.parent 且 ev.origin 通過白名單（allowedOrigins）。
 * - 預設白名單僅允許同源（window.location.origin）；跨站嵌入須顯式設定 allowedOrigins
 *   （可透過 options.allowedOrigins、handlers.allowedOrigins、window.QUIRE_EMBED_ALLOWED_ORIGINS
 *   或 <html data-allowed-origins> 宣告），並配合伺服器端 CSP frame-ancestors。
 * - 每個請求獨立記住已驗證的 ev.origin，reply() 嚴格回覆至該請求來源。
 *
 * Host -> Guest 請求（帶 requestId）：
 * - { protocol, type: 'quire:loadFile', requestId, payload: { bytes: Uint8Array|ArrayBuffer, fileName } }
 * - { protocol, type: 'quire:loadTemplate', requestId, payload: { templateId } }
 * - { protocol, type: 'quire:exportFile', requestId }
 * - { protocol, type: 'quire:getState', requestId }
 *
 * Guest -> Host 回應／事件：
 * - { protocol, type: 'quire:response', requestId, ok, data?, error? }
 * - { protocol, type: 'quire:event', event: 'ready' | 'loaded' | 'changed', payload }
 */

export const QUIRE_EMBED_PROTOCOL = 'quire-embed/v1';

/**
 * 嚴格解析 http: / https: origin。
 * 拒絕 '*'、'null'、javascript:、data:、file: 與任何畸形 URL。
 * @param {unknown} raw
 * @returns {string | null}
 */
export function parseStrictHttpOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed.includes('*')) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.origin || u.origin === 'null') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * 解析白名單來源清單（陣列或逗號／空白分隔字串），僅保留合法 http(s) origin。
 * @param {string | string[] | null | undefined} rawList
 * @returns {string[]}
 */
export function parseAllowedOrigins(rawList) {
  if (!rawList) return [];
  const items = Array.isArray(rawList)
    ? rawList
    : String(rawList).split(/[\s,]+/);
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const origin = parseStrictHttpOrigin(item);
    if (origin && !seen.has(origin)) {
      seen.add(origin);
      out.push(origin);
    }
  }
  return out;
}

function isEmbeddedWindow() {
  try {
    return typeof window !== 'undefined' && Boolean(window.parent) && window.parent !== window;
  } catch {
    return false;
  }
}

function resolveConfiguredAllowedOrigins(handlers, options) {
  const explicit =
    options?.allowedOrigins ??
    handlers?.allowedOrigins ??
    (typeof window !== 'undefined' ? window.QUIRE_EMBED_ALLOWED_ORIGINS : undefined) ??
    (typeof document !== 'undefined' ? document.documentElement?.getAttribute('data-allowed-origins') : undefined);

  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    return { explicit: true, origins: parseAllowedOrigins(explicit) };
  }

  const defaults = [];
  if (typeof window !== 'undefined' && window.location) {
    const sameOrigin = parseStrictHttpOrigin(window.location.href);
    if (sameOrigin) defaults.push(sameOrigin);
  }
  return { explicit: false, origins: defaults };
}

function resolveInitialEventTarget(allowedSet) {
  if (!allowedSet || allowedSet.size === 0) return null;
  if (typeof document !== 'undefined' && document.referrer) {
    const refOrigin = parseStrictHttpOrigin(document.referrer);
    if (refOrigin && allowedSet.has(refOrigin)) return refOrigin;
  }
  if (typeof window !== 'undefined' && window.location) {
    const sameOrigin = parseStrictHttpOrigin(window.location.href);
    if (sameOrigin && allowedSet.has(sameOrigin)) return sameOrigin;
  }
  if (allowedSet.size === 1) {
    return [...allowedSet][0];
  }
  return null;
}

function normalizeBytes(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return null;
}

export function initEmbedGuestBridge(app, handlers = {}, options = {}) {
  if (typeof document !== 'undefined' && typeof window !== 'undefined') {
    try {
      if (new URLSearchParams(window.location.search).get('embed') === '1') {
        document.documentElement.setAttribute('data-quire-embed', '1');
      }
    } catch {
      // ignore invalid location.search
    }
  }

  const initialCfg = resolveConfiguredAllowedOrigins(handlers, options);
  let allowedSet = new Set(initialCfg.origins);
  let verifiedHostOrigin = null;

  if (!isEmbeddedWindow()) {
    return {
      emit: () => false,
      get allowedOrigins() { return [...allowedSet]; },
      set allowedOrigins(list) { allowedSet = new Set(parseAllowedOrigins(list)); },
      destroy: () => {},
    };
  }

  const reportSecurityError = (code, message, detail = {}) => {
    const errObj = { code, message, app, ...detail };
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(`[QuireEmbedBridge] 安全錯誤 (${code}): ${message}`, detail);
    }
    if (typeof handlers.onSecurityError === 'function') {
      try { handlers.onSecurityError(errObj); } catch { /* ignore listener errors */ }
    }
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('quire-embed-security-error', { detail: errObj }));
      } catch { /* ignore */ }
    }
  };

  const postToOrigin = (targetOrigin, msg, transfer = []) => {
    const safeOrigin = parseStrictHttpOrigin(targetOrigin);
    if (!safeOrigin) {
      reportSecurityError(
        'INVALID_TARGET_ORIGIN',
        '拒絕送出 postMessage：無法解析明確的 http(s) 目標 origin',
        { targetOrigin: String(targetOrigin ?? ''), type: msg?.type || '' }
      );
      return false;
    }
    if (!allowedSet.has(safeOrigin)) {
      reportSecurityError(
        'ORIGIN_NOT_ALLOWED',
        `拒絕送出 postMessage：目標 origin「${safeOrigin}」不在 allowedOrigins 白名單內`,
        { targetOrigin: safeOrigin, type: msg?.type || '' }
      );
      return false;
    }
    try {
      window.parent.postMessage({ protocol: QUIRE_EMBED_PROTOCOL, app, ...msg }, safeOrigin, transfer);
      return true;
    } catch (err) {
      reportSecurityError(
        'POSTMESSAGE_FAILED',
        `postMessage 送出失敗（不降級至萬用字元）：${err && err.message ? err.message : String(err)}`,
        { targetOrigin: safeOrigin, type: msg?.type || '' }
      );
      return false;
    }
  };

  const emit = (eventName, payload = {}) => {
    const targetOrigin = verifiedHostOrigin || resolveInitialEventTarget(allowedSet);
    if (!targetOrigin) {
      reportSecurityError(
        'NO_VERIFIED_HOST_ORIGIN',
        `拒絕發送事件「${eventName}」：尚未取得合法白名單內的宿主 origin`,
        { eventName }
      );
      return false;
    }
    return postToOrigin(targetOrigin, { type: 'quire:event', event: eventName, payload: { app, ...payload } });
  };

  const onMessage = async (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || msg.protocol !== QUIRE_EMBED_PROTOCOL || typeof msg.type !== 'string') return;

    const reqOrigin = parseStrictHttpOrigin(ev.origin);
    if (!reqOrigin || !allowedSet.has(reqOrigin)) {
      reportSecurityError(
        'UNTRUSTED_REQUEST_ORIGIN',
        `已拒絕非白名單來源的 postMessage 請求（origin=${String(ev.origin ?? '')}）`,
        { origin: String(ev.origin ?? ''), type: msg.type }
      );
      return;
    }

    // 每個請求獨立綁定已驗證的 ev.origin，並更新後續事件回覆目標
    const replyOrigin = reqOrigin;
    verifiedHostOrigin = reqOrigin;
    const reqId = msg.requestId;

    const reply = (ok, data = null, error = null, transfer = []) => {
      if (!reqId) return;
      postToOrigin(replyOrigin, { type: 'quire:response', requestId: reqId, ok, data, error }, transfer);
    };

    try {
      if (msg.type === 'quire:loadFile') {
        if (typeof handlers.loadFile !== 'function') {
          reply(false, null, '此編輯器未實作 loadFile 介面');
          return;
        }
        const bytes = normalizeBytes(msg.payload && msg.payload.bytes);
        if (!bytes) {
          reply(false, null, 'loadFile 缺少有效的二進位位元組');
          return;
        }
        const fileName = String((msg.payload && msg.payload.fileName) || `document.${app}`);
        await handlers.loadFile(bytes, fileName);
        reply(true, { fileName, byteLength: bytes.byteLength });
        postToOrigin(replyOrigin, { type: 'quire:event', event: 'loaded', payload: { app, fileName } });
        return;
      }

      if (msg.type === 'quire:loadTemplate') {
        if (typeof handlers.loadTemplate !== 'function') {
          reply(false, null, '此編輯器未實作 loadTemplate 介面');
          return;
        }
        const templateId = String((msg.payload && msg.payload.templateId) || '').trim();
        if (!templateId) {
          reply(false, null, '缺少 templateId');
          return;
        }
        const res = await handlers.loadTemplate(templateId);
        reply(true, res || { templateId });
        postToOrigin(replyOrigin, { type: 'quire:event', event: 'loaded', payload: { app, ...(res || { templateId }) } });
        return;
      }

      if (msg.type === 'quire:exportFile') {
        if (typeof handlers.exportFile !== 'function') {
          reply(false, null, '此編輯器未實作 exportFile 介面');
          return;
        }
        const exported = await handlers.exportFile();
        const bytes = normalizeBytes(exported && exported.bytes);
        if (!bytes) {
          reply(false, null, '匯出檔案失敗（位元組為空）');
          return;
        }
        const copy = new Uint8Array(bytes);
        reply(
          true,
          {
            fileName: exported.fileName || `export.${app}`,
            mimeType: exported.mimeType || 'application/octet-stream',
            byteLength: copy.byteLength,
            bytes: copy,
          },
          null,
          [copy.buffer]
        );
        return;
      }

      if (msg.type === 'quire:getState') {
        const state = typeof handlers.getState === 'function' ? await handlers.getState() : { app };
        reply(true, state);
        return;
      }
    } catch (err) {
      reply(false, null, err && err.message ? err.message : String(err));
    }
  };

  window.addEventListener('message', onMessage);

  // 僅在可解析出明確合法白名單目標 origin 時通知宿主就緒
  const readyTimer = setTimeout(() => {
    const initialTarget = verifiedHostOrigin || resolveInitialEventTarget(allowedSet);
    if (!initialTarget) {
      reportSecurityError(
        'READY_ORIGIN_UNRESOLVED',
        '無法於初始化階段解析合法的宿主 http(s) origin，已中止送出 ready 事件',
        { allowedOrigins: [...allowedSet] }
      );
      return;
    }
    const state = typeof handlers.getState === 'function' ? handlers.getState() : {};
    postToOrigin(initialTarget, {
      type: 'quire:event',
      event: 'ready',
      payload: { app, ...(state && typeof state.then !== 'function' ? state : {}) },
    });
  }, 50);

  return {
    emit,
    get allowedOrigins() { return [...allowedSet]; },
    set allowedOrigins(list) { allowedSet = new Set(parseAllowedOrigins(list)); },
    destroy: () => {
      clearTimeout(readyTimer);
      window.removeEventListener('message', onMessage);
    },
  };
}
