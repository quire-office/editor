/**
 * 共用自訂對話框元件（取代原生 alert / confirm / prompt 三顆）
 *
 * 為什麼要有這支（不是「原生難看」這麼表面）：
 * 1) 原生對話框在瀏覽器標籤頁失去焦點時**不會出現**，背景分頁裡觸發的問答會被
 *    靜默丟棄。用戶在別的視窗操作、回來看時完全不知道錯過了一個問答 —— 這是行為
 *    缺陷，不只是外觀問題。
 * 2) 原生框無法承載我們的語意：唯讀降級態要說明「原始檔案未被修改」、重新命名要
 *    即時擋重名。原生只能給一個字串，失敗時（core.renameSheet 回傳 false）
 *    UI 一聲不響，用戶看到的是「我打了名字，什麼都沒發生」。
 * 3) 原生框的字級、按鈕文案、語言都不可控，也無法做鍵盤導航與無障礙標註。
 *
 * 紀律：
 * - 文字一律經 textContent / value 指派，不用 HTML 字串拼裝（對齊 M5 跳脫紅線）。
 * - 回傳值對照原生語意：promptText→字串或 null（取消＝null，非空字串）、
 *   confirmAction→布林、alertNotice→void。換掉呼叫端時不必改判斷式。
 * - 不使用 emoji（設計規範）。
 * - 無障礙：role=dialog + aria-modal + aria-labelledby/describedby；開啟時 focus_
 *   可輸入元素、關閉時歸還焦點給觸發元素；Tab 被困在框內循環；Esc＝取消、
 *   Enter＝確定；背景設 inert 讓報讀器與 Tab 都穿不過去。
 *
 * 為什麼不直接換成原生 <dialog>.showModal()（review 建議的「最佳解」）：
 * 本元件存在的理由正是「背景分頁也要正常運作」，而 showModal() 在視窗未聚焦情境下
 * 與我們已驗證的同步 focus() 行為不一致，換元素要把整套已通過的探針一起搬。保留自建
 * 遮罩，但把它缺的關鍵兩件補齊：背景 inert 與正確的焦點隔離。真要換原生元素應列獨立
 * 卡片，連同探針一起搬，不要在修缺陷的同一 commits 裡換地基。
 */

const Z_TOP = 3700; // 高於本頁右鍵選單（3200）與浮層（3300）
const PALETTE = {
  scrim: 'rgba(0,0,0,0.36)',
  card: '#ffffff',
  // 邊框要在白底上看得見：WCAG 2.1 SC 1.4.11（非文字對比）要求 ≥ 3:1。
  // 原本 #c8c6c4 對 #ffffff 只有 1.70:1 —— 低視力使用者等於沒有輸入框邊界。
  border: '#8a8886',
  text: '#242424',
  subtle: '#605e5c',
  primary: '#107c41',
  danger: '#a4262c',
  focus: '#0078d4',
  fieldError: '#a4262c',
};

let openCount = 0;
// 堆疊中的對話框：只有最上層那個該攔 Tab／Esc。否則兩層框疊著時，下層那個先註冊、
// 先在 document 捕捉階段觸發，會把**下層**關掉，還順勢把上層一起帶走。
const dialogStack = [];
// 背景隔離：開框時把非對話框的 body 子節點設 inert（原生 <dialog> 幫你做的那件事）。
// 沒了它，螢幕報讀器的瀏覽模式與 Tab 都能穿透到底層試算表。
let inertSnapshot = [];

function setBackgroundInert(active) {
  if (active) {
    if (inertSnapshot.length) return; // 已有上層框設過：不重複快照，否則還原會錯亂
    for (const node of document.body.children) {
      if (node.classList && node.classList.contains('qs-dialog-overlay')) continue;
      inertSnapshot.push([node, node.hasAttribute('inert')]);
      if (!node.hasAttribute('inert')) node.setAttribute('inert', '');
    }
    return;
  }
  // 只還原「是我們關上的」那些：頁面原本就自帶 inert 的節點不能被他關閉的框摘掉。
  for (const [node, hadInert] of inertSnapshot) {
    if (!hadInert) node.removeAttribute('inert');
  }
  inertSnapshot = [];
}

function makeOverlay() {
  const ov = document.createElement('div');
  ov.className = 'qs-dialog-overlay';
  // overflow-y:auto + card 的 max-height：訊息較長、螢幕較矮，或瀏覽器放大到
  // 200%~400%（WCAG 1.4.4 / 1.4.10）時，確定／取消鈕不會被推出視口變成關不掉的框。
  ov.style.cssText = `position:fixed;inset:0;background:${PALETTE.scrim};z-index:${Z_TOP};`
    + 'display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow-y:auto;';
  return ov;
}

function makeCard(ov, labelledBy) {
  const card = document.createElement('div');
  card.className = 'qs-dialog-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  if (labelledBy) card.setAttribute('aria-labelledby', labelledBy);
  // tabIndex=-1：沒有 initialFocus 時要把焦點交給卡片本身。div 預設不可聚焦，少了
  // 這行 card.focus() 是靜默無效操作，焦點留在框外 → Esc／Tab 全部失效。
  card.tabIndex = -1;
  card.style.cssText = `background:${PALETTE.card};color:${PALETTE.text};border-radius:10px;`
    + 'box-shadow:0 16px 48px rgba(0,0,0,0.28);padding:20px;width:100%;max-width:420px;'
    + 'box-sizing:border-box;margin:auto;max-height:calc(100vh - 32px);overflow-y:auto;'
    + 'font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans TC",sans-serif;';
  ov.appendChild(card);
  return card;
}

function makeTitle(card, text, id) {
  // <h1> 而非 div：對話框就是獨立視窗上下文，報讀器使用者靠標題導覽跳轉。
  // div 模擬的「標題」對報讀器等於沒有結構（WCAG 1.3.1）。
  const h = document.createElement('h1');
  h.id = id;
  h.textContent = text;
  h.style.cssText = 'font-size:16px;font-weight:600;margin:0 0 12px;line-height:1.35;';
  card.appendChild(h);
  return h;
}

function makePara(card, text, id, muted) {
  const p = document.createElement('p');
  p.id = id;
  p.textContent = text;
  p.style.cssText = 'margin:0 0 14px;font-size:13px;line-height:1.6;white-space:pre-line;'
    + (muted ? `color:${PALETTE.subtle};` : '');
  card.appendChild(p);
  return p;
}

function makeFooter(card) {
  const f = document.createElement('div');
  f.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:18px;';
  card.appendChild(f);
  return f;
}

/** 焦點看得見（WCAG 2.4.7）。內縮式 box-shadow：外擴 outline 會被卡片／分頁列裁掉。 */
function wireFocusRing(el, bg) {
  el.style.outline = 'none';
  el.addEventListener('focus', () => {
    if (!el.matches(':focus-visible')) return;
    el.style.boxShadow = `0 0 0 2px ${bg}, 0 0 0 4px ${PALETTE.focus}`;
  });
  el.addEventListener('blur', () => { el.style.boxShadow = ''; });
}

function makeButton(text, primary, tone) {
  const b = document.createElement('button');
  b.type = 'button'; // 顯式：預設是 submit，萬一將來被包進 form 就不會誤提交
  b.textContent = text;
  const bg = primary ? (tone === 'danger' ? PALETTE.danger : PALETTE.primary) : '#ffffff';
  const fg = primary ? '#ffffff' : PALETTE.text;
  // 主要鈕也留 1px 透明邊框：Windows 強制色彩模式會蓋掉背景色，border:none 的按鈕
  // 屆時會跟背景糊成一體、完全看不出是按鈕。
  const bd = primary ? '1px solid transparent' : `1px solid ${PALETTE.border}`;
  b.style.cssText = 'padding:7px 16px;border-radius:6px;'
    + `border:${bd};background:${bg};color:${fg};`
    + 'cursor:pointer;font-size:13px;font-weight:600;font-family:inherit;';
  wireFocusRing(b, PALETTE.card);
  return b;
}

/** 可聚焦元素清單（Tab 循環的唯一判準，不再各處各寫一套選擇器）。 */
function focusableItems(rootEl) {
  const SEL = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]),'
    + ' textarea:not([disabled]), [contenteditable]:not([contenteditable="false"]), [tabindex]';
  return [...rootEl.querySelectorAll(SEL)].filter((el) => {
    // tabindex 為負值者不在 Tab 序列（原本只排 -1，任何負值都該排）。
    const ti = el.getAttribute('tabindex');
    if (ti !== null && Number.parseInt(ti, 10) < 0) return false;
    // offsetParent 對 position:fixed 回 null（誤殺），對 visibility:hidden 又回非 null
    // （漏抓）。checkVisibility 才是瀏覽器自己的判定；缺實作時退回 computed style。
    if (typeof el.checkVisibility === 'function') {
      return el.checkVisibility({ opacityProperty: false, visibilityProperty: true });
    }
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  });
}

/** 把焦點困在框內循環（掛 document 捕捉階段，不受焦點位置影響）。 */
function trapFocus(rootEl) {
  const onKeydown = (e) => {
    if (dialogStack[dialogStack.length - 1] !== rootEl) return; // 只攔最上層
    if (e.key !== 'Tab') return;
    const items = focusableItems(rootEl);
    if (!items.length) {
      // 框內一個可聚焦元素都沒有時也要吃掉這次 Tab：原本直接 return 讓 Tab 穿透到
      // 背景頁面，用戶按幾次 Tab 人就跑到對話框後面了（焦點陷阱失守）。
      e.preventDefault();
      rootEl.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const outside = !rootEl.contains(active);
    if (e.shiftKey && (active === first || outside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || outside)) {
      // outside 這支是補的：焦點若不在框內（聚焦失敗、從網址列切回來），順向 Tab
      // 原本只檢查 active===last，於是直接穿透到背景頁面。
      e.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', onKeydown, true);
  return () => document.removeEventListener('keydown', onKeydown, true);
}

/**
 * 開啟一個對話框並回傳 close 用的句柄。統一處理：焦點保存與歸還、Esc、
 * 遮罩點擊、多重開啟堆疊（後開的在上層，關閉後才輪到前一個）、背景 inert。
 */
function openDialog({ card, overlay, onDismiss, initialFocus, focusReturn }) {
  // 觸發者：優先採用呼叫端明確指定的元素，否則退回「開啟時的焦點元素」。
  // 為何需要 focusReturn：以滑鼠雙擊開啟時，觸發元素（例如工作表分頁）當時並非
  // activeElement，只靠 activeElement 會把焦點歸還到 body，鍵盤使用者關閉對話框後
  // 要重新 Tab 一輪才能回到原處。
  //
  // 為何接受「回呼」而不只接受節點：本倉的分頁/清單在每次 notify 都整個重繪。真實
  // 雙擊的第一下 click 就會先觸發 selectSheet → renderAll，等 dblclick 派送時，事件
  // 目標其實已是被移除的舊節點（實測：傳節點進去，關閉時已不在文件樹裡，焦點掉回
  // body）。所以節點身分在這個代碼庫不可依賴，必須由呼叫端給「關閉當時再查一次」的
  // 解析方式。
  const resolveOpener = () => {
    let f;
    try {
      // 呼叫端給的回呼可能丟例外（例如索引已不存在）。讓例外冒出會讓 onDismiss
      // 不再執行 → 呼叫端的 await 永遠不回來（框已消失、功能整個卡死）。
      f = typeof focusReturn === 'function' ? focusReturn() : focusReturn;
    } catch {
      return null;
    }
    if (!f || typeof f.focus !== 'function') return null;
    return f.isConnected === false ? null : f;
  };
  const openerAtOpen = document.activeElement;
  document.body.appendChild(overlay);
  openCount += 1;
  dialogStack.push(card);
  setBackgroundInert(true);
  const focusTarget = initialFocus && typeof initialFocus.focus === 'function' ? initialFocus : card;
  let settled = false;
  const doFocus = () => {
    // 已關閉、或已被上層框蓋住時不再搶焦點：否則「用戶已經開始打字」會被這次的
    // select() 全選洗掉，疊框時還會把焦點從上層搶回下層。
    if (settled) return;
    if (dialogStack[dialogStack.length - 1] !== card) return;
    if (document.activeElement === focusTarget) return;
    try { focusTarget.focus(); if (focusTarget.select) focusTarget.select(); } catch {}
  };
  // 同步聚焦，不用 requestAnimationFrame：分頁在背景（visibilityState=hidden）時
  // rAF 回呼根本不被排程 —— 而「背景分頁」正是原生框失效、本元件存在的理由。若依賴
  // rAF，元件會在最需要它的場景下靜默不聚焦，於是敲鍵落到 body、Esc 也不生效
  // （本輪探針 A4/A6/B2 三盞紅就是這個原因）。
  doFocus();
  // 再補一次：某些瀏覽器對剛插入且尚未排版的元素會拒絕 focus()，下一個巨集工作
  // 週期再試一次即成功（不用 rAF，理由同上）。
  const focusTimer = setTimeout(doFocus, 0);

  // 鍵盤處理掛在 document 的捕捉階段，而非只在 card 上：焦點若落在框外（例如聚焦
  // 失敗、或用戶點了頁面其他處），掛在 card 上的 Esc 監聽永遠收不到事件，對話框就
  // 會「關不掉」。原生對話框不分焦點位置，這裡也必須如此。
  const onDocKeydown = (e) => {
    if (dialogStack[dialogStack.length - 1] !== card) return; // 只回應最上層那個
    // 輸入法組字期間的 Esc 是「取消選字」，不是「關閉對話框」。少了這行，繁中
    // 注音／倉頡使用者按 Esc 想收回候選字，結果整框消失、打的字也跟著沒了。
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== 'Escape') return;
    e.preventDefault();
    // stopImmediatePropagation（不是 stopPropagation）：同一個 document 節點上可能還有
    // 別的捕捉階段監聽器（浮層、右鍵選單也掛 Esc）。stopPropagation 擋不住「同一節點
    // 上的其他監聽器」，一次 Esc 會把對話框與浮層一起關掉。
    e.stopImmediatePropagation();
    close('dismiss');
  };
  document.addEventListener('keydown', onDocKeydown, true);
  const releaseFocusTrap = trapFocus(card);

  const close = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(focusTimer); // 不然關框後那個 0ms 計時器還會對著已移除節點 focus/select
    document.removeEventListener('keydown', onDocKeydown, true);
    releaseFocusTrap();
    overlay.remove();
    const at = dialogStack.lastIndexOf(card);
    if (at >= 0) dialogStack.splice(at, 1);
    openCount = Math.max(0, openCount - 1);
    // 整疊框都關完了才還原背景：上層還開著時還原＝背景又可以穿透。
    if (!dialogStack.length) setBackgroundInert(false);
    // 先照「關閉當時」解析觸發者（處理重繪），解析不到才退回開框時的焦點元素，
    // 兩者的節點都不可用時才放手（此時瀏覽器會把焦點放回 body）。
    const target = resolveOpener()
      || (openerAtOpen && openerAtOpen.isConnected !== false
        && typeof openerAtOpen.focus === 'function' ? openerAtOpen : null);
    if (target) { try { target.focus(); } catch {} }
    onDismiss(result);
  };

  // 遮罩點擊關閉：用 pointerdown／pointerup 配對（不是按下就關）。
  // 1) 必須只認左鍵：原本沒檢查 button，右鍵／中鍵點到遮罩也會把框關掉。
  // 2) 必須「按下與放開都在遮罩」才算：按下就關的話，用戶在框內按住滑鼠開始選字、
  //    拖曳到遮罩上放開，框就被誤關了（標準 light-dismiss 不是這個行為）。
  let pressOnScrim = false;
  overlay.addEventListener('pointerdown', (e) => {
    pressOnScrim = e.button === 0 && e.target === overlay;
  });
  overlay.addEventListener('pointerup', (e) => {
    if (pressOnScrim && e.button === 0 && e.target === overlay) close('dismiss');
    pressOnScrim = false;
  });
  overlay.addEventListener('contextmenu', (e) => {
    if (e.target === overlay) e.preventDefault(); // 模態框上右鍵不該叫出瀏覽器選單
  });
  return close;
}

/** 把呼叫端可能傳進來的怪值正規化成可選物件（傳 null 會讓解構直接丟 TypeError）。 */
function normalizeOpts(opts) {
  return (opts && typeof opts === 'object') ? opts : {};
}

/**
 * validate 的防禦包裝：丟例外→當成錯誤訊息（不能讓驗證器的 bug 變成「框默默不開」）；
 * 回傳非字串→當成無效輸入，不會把 [object Promise] 顯示給用戶。
 */
function runValidate(validate, value) {
  if (typeof validate !== 'function') return null;
  let msg;
  try {
    msg = validate(value);
  } catch (err) {
    return `驗證時發生錯誤：${(err && err.message) || String(err)}`;
  }
  if (msg === null || msg === undefined || msg === false || msg === '') return null;
  return typeof msg === 'string' ? msg : '輸入無效。';
}

/**
 * 取代原生問答框：回傳字串；使用者取消（Esc／取消鈕／點遮罩）回傳 null。
 * opts.validate(value) 回傳非空字串＝錯誤訊息，框保持開啟並顯示該訊息
 * ——這正是原生做不到的事（原生只能關掉，讓呼叫端默默失敗）。
 */
export function promptText(opts = {}) {
  const o = normalizeOpts(opts);
  const {
    title = '請輸入',
    label = '',
    value = '',
    placeholder = '',
    confirmText = '確定',
    cancelText = '取消',
    maxLength = 200,
    validate = null,
  } = o;
  return new Promise((resolve) => {
    const uid = `qsdlg${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const overlay = makeOverlay();
    const errId = `${uid}-err`;
    // aria-describedby 只指向「真的存在」的節點。原本指向 ${uid}-d 而本函式從未建立
    // 那個 id —— 懸空 IDREF 對報讀器等於安靜失效（而註解還宣稱有指向錯誤區）。
    const card = makeCard(overlay, `${uid}-t`);
    makeTitle(card, title, `${uid}-t`);
    if (label) {
      const lab = document.createElement('label');
      lab.setAttribute('for', `${uid}-i`);
      lab.textContent = label;
      lab.style.cssText = `display:block;font-size:12px;color:${PALETTE.subtle};margin-bottom:4px;`;
      card.appendChild(lab);
    }
    const input = document.createElement('input');
    input.type = 'text';
    input.id = `${uid}-i`;
    input.value = String(value ?? '');
    // maxLength 只接受合理整數：null／負數指派進去會丟 DOMException，呼叫端一个小
    // 疏忽就能讓對話框根本開不出來。
    if (Number.isInteger(maxLength) && maxLength > 0) input.maxLength = maxLength;
    input.placeholder = placeholder;
    // 沒有 <label> 時一定要有別的無障礙名稱，否則這個輸入框對報讀器是完全無名的。
    if (!label) input.setAttribute('aria-labelledby', `${uid}-t`);
    // aria-invalid 預設 false 而非不設：報讀器需要「目前有效」這個明確狀態，
    // 之後才察覺得到它翻成 true。
    input.setAttribute('aria-invalid', 'false');
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:8px 10px;'
      + `border:1px solid ${PALETTE.border};border-radius:6px;font-size:13px;font-family:inherit;`;
    wireFocusRing(input, PALETTE.card);
    card.appendChild(input);
    const err = document.createElement('p');
    err.id = errId;
    err.setAttribute('role', 'alert');
    err.style.cssText = `margin:6px 0 0;font-size:12px;color:${PALETTE.fieldError};min-height:16px;`;
    card.appendChild(err);
    const footer = makeFooter(card);
    const cancelBtn = makeButton(cancelText, false);
    const okBtn = makeButton(confirmText, true);
    footer.append(cancelBtn, okBtn);

    const close = openDialog({
      card, overlay, initialFocus: input, focusReturn: o.focusReturn,
      onDismiss: (r) => resolve(r === 'dismiss' ? null : input.value),
    });
    const submit = () => {
      const msg = runValidate(validate, input.value);
      if (msg) {
        // 先建立關聯再顯示，最後才動焦點：先 focus 會打斷報讀器播報這條錯誤。
        err.textContent = String(msg);
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', errId);
        input.style.borderColor = PALETTE.fieldError;
        // 同一個錯誤連續按兩次 Enter：textContent 沒變就不會重新播報，清一次再寫
        // 才會再被唸出來（否則用戶不知道「剛剛那次也被擋了」）。
        if (err.dataset.last === String(msg)) {
          err.textContent = '';
          setTimeout(() => { err.textContent = String(msg); }, 60);
        }
        err.dataset.last = String(msg);
        input.focus();
        // 不無條件 select()：用戶可能只是想移動游標改一個字，全選會讓下一次敲鍵把
        // 整串洗掉。只在焦點原本不在框內時才全選。
        if (document.activeElement !== input) { try { input.select(); } catch {} }
        return; // 保持開啟：這是原生框給不了的第二回合
      }
      close('ok');
    };
    input.addEventListener('input', () => {
      err.textContent = '';
      delete err.dataset.last;
      input.setAttribute('aria-invalid', 'false');
      input.removeAttribute('aria-describedby');
      input.style.borderColor = PALETTE.border;
    });
    // 輸入法（注音／倉頡／拼音／日韓）狀態必須自己追蹤：WebKit 在「用 Enter 確認候選
    // 字」那次 keydown 之前會先派發 compositionend，於是 e.isComposing 已經是 false，
    // 但這次 Enter 的意義是「選字」不是「送出」。少了 keyCode===229 與自有旗標，
    // 繁中使用者按 Enter 選字會把殘碼直接送出並關閉對話框（只在 IME 下發生，故一般
    // 測試全綠、用戶照樣天天踩）。對齊本倉 cellEditor 已驗證的同款寫法。
    let composing = false;
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; });
    input.addEventListener('keydown', (e) => {
      if (composing || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });
    // 原生 <button> 自己會把 Enter／空白鍵轉成 click，不再另綁 keydown：重複綁定再
    // preventDefault() 反而壓抑了原生激活行為。
    okBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', () => close('dismiss'));
  });
}

/** 取代原生確認框：回傳 true（使用者確認）或 false（取消）。 */
export function confirmAction(opts = {}) {
  const o = normalizeOpts(opts);
  const {
    title = '請確認',
    message = '',
    detail = '',
    confirmText = '確定',
    cancelText = '取消',
    danger = false,
  } = o;
  return new Promise((resolve) => {
    const uid = `qsdlg${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const overlay = makeOverlay();
    // aria-describedby 要涵蓋實際建立的每個段落。原本有 detail 卻只列 message ——
    // 警告的細節（例如「會失去哪些資料」）對報讀器完全不存在。
    const descIds = [];
    const card = makeCard(overlay, `${uid}-t`);
    makeTitle(card, title, `${uid}-t`);
    if (message) { makePara(card, message, `${uid}-m`, false); descIds.push(`${uid}-m`); }
    if (detail) { makePara(card, detail, `${uid}-d`, true); descIds.push(`${uid}-d`); }
    if (descIds.length) card.setAttribute('aria-describedby', descIds.join(' '));
    const footer = makeFooter(card);
    const cancelBtn = makeButton(cancelText, false);
    const okBtn = makeButton(confirmText, true, danger ? 'danger' : 'primary');
    footer.append(cancelBtn, okBtn);
    const close = openDialog({
      card, overlay,
      // 危險確認框預設焦點給「取消」：誤按 Enter／空白鍵不該直接執行不可逆操作。
      // 破壞性動作的業界安全預設就是 autofocus 放在安全動作。
      initialFocus: danger ? cancelBtn : okBtn,
      focusReturn: o.focusReturn,
      onDismiss: (r) => resolve(r === 'ok'),
    });
    okBtn.addEventListener('click', () => close('ok'));
    cancelBtn.addEventListener('click', () => close('dismiss'));
  });
}

/** 取代原生提示框：只回報、不索取決定。回傳 Promise 讓呼叫端可 await（但可不理）。 */
export function alertNotice(opts = {}) {
  const o = normalizeOpts(opts);
  const { title = '提示', message = '', okText = '確定' } = o;
  return new Promise((resolve) => {
    const uid = `qsdlg${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const overlay = makeOverlay();
    const card = makeCard(overlay, `${uid}-t`);
    card.setAttribute('role', 'alertdialog');
    makeTitle(card, title, `${uid}-t`);
    if (message) {
      makePara(card, message, `${uid}-m`, false);
      card.setAttribute('aria-describedby', `${uid}-m`);
    }
    const footer = makeFooter(card);
    const okBtn = makeButton(okText, true);
    footer.append(okBtn);
    const close = openDialog({
      card, overlay, initialFocus: okBtn, focusReturn: o.focusReturn,
      onDismiss: () => resolve(),
    });
    okBtn.addEventListener('click', () => close('ok'));
  });
}

/** 除錯用：目前疊了幾個對話框（探針用來確認「關閉後真的清乾淨」）。 */
export function openDialogCount() {
  return openCount;
}
