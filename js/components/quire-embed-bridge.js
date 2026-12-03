/**
 * Quire 嵌入編輯器 Guest 端 postMessage 雙向協定橋接模組
 *
 * 協定命名空間：QUIRE_EMBED_PROTOCOL = 'quire-embed/v1'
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

function isEmbeddedWindow() {
  try {
    return typeof window !== 'undefined' && window.parent && window.parent !== window;
  } catch {
    return false;
  }
}

function getTargetOrigin() {
  try {
    if (document.referrer) {
      return new URL(document.referrer).origin;
    }
  } catch {
    // fallback below
  }
  try {
    return window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : '*';
  } catch {
    return '*';
  }
}

function normalizeBytes(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return null;
}

export function initEmbedGuestBridge(app, handlers = {}) {
  if (!isEmbeddedWindow()) {
    return { emit: () => {} };
  }

  const targetOrigin = getTargetOrigin();

  const post = (msg, transfer = []) => {
    try {
      window.parent.postMessage({ protocol: QUIRE_EMBED_PROTOCOL, app, ...msg }, targetOrigin, transfer);
    } catch {
      try {
        window.parent.postMessage({ protocol: QUIRE_EMBED_PROTOCOL, app, ...msg }, '*');
      } catch {
        // ignore unreachable parent
      }
    }
  };

  const emit = (eventName, payload = {}) => {
    post({ type: 'quire:event', event: eventName, payload: { app, ...payload } });
  };

  window.addEventListener('message', async (ev) => {
    if (ev.source !== window.parent) return;
    const msg = ev.data;
    if (!msg || msg.protocol !== QUIRE_EMBED_PROTOCOL || typeof msg.type !== 'string') return;
    const reqId = msg.requestId;

    const reply = (ok, data = null, error = null, transfer = []) => {
      if (!reqId) return;
      post({ type: 'quire:response', requestId: reqId, ok, data, error }, transfer);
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
        emit('loaded', { fileName });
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
        emit('loaded', res || { templateId });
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
  });

  // 通知宿主 Guest 橋接已就緒
  setTimeout(() => {
    const state = typeof handlers.getState === 'function' ? handlers.getState() : {};
    emit('ready', state && typeof state.then !== 'function' ? state : {});
  }, 50);

  return { emit };
}
