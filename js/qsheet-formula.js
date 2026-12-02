/**
 * Quire Sheet 公式引擎（零 DOM、零外部依賴 ES Module）
 *
 * 語意對齊引擎倉 core/xlsx/src/formula.rs（X3）：
 * - 詞法分析 + 遞迴下降 AST 解析（含遞迴深度上限 128）
 * - 跨工作表求值、記憶化快取、循環引用偵測（#CIRC!）
 * - 50+ 核心 Excel 函式（數學／聚合／條件聚合／邏輯／查詢／文字／資訊／日期）
 * - 相對參照位移（shiftFormulaRefs，供複製貼上與共享公式展開使用）
 */

const MAX_PARSE_DEPTH = 128;
const MAX_EVAL_DEPTH = 128;
const MAX_RANGE_CELLS = 200_000;

export function colToLetters(col) {
  let n = col;
  let s = '';
  while (n > 0) {
    n -= 1;
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26);
  }
  return s;
}

export function lettersToCol(letters) {
  let col = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    const code = up.charCodeAt(i);
    if (code < 65 || code > 90) return null;
    col = col * 26 + (code - 64);
  }
  return col > 0 && col <= 16384 ? col : null;
}

export function parseCellRef(ref) {
  if (!ref || typeof ref !== 'string') return null;
  const clean = ref.trim().replace(/\$/g, '');
  const m = /^([A-Za-z]{1,3})([0-9]+)$/.exec(clean);
  if (!m) return null;
  const col = lettersToCol(m[1]);
  const row = parseInt(m[2], 10);
  if (!col || !Number.isFinite(row) || row < 1 || row > 1048576) return null;
  return { row, col };
}

export function cellKey(row, col) {
  return `${row},${col}`;
}

export function formatA1(row, col) {
  return `${colToLetters(col)}${row}`;
}

/**
 * 依 (dr, dc) 位移公式字串中的相對 A1 參照（保留 $ 鎖定，略過雙引號字串、單引號表名與函式名）。
 */
export function shiftFormulaRefs(formula, dr, dc) {
  if (!formula || (dr === 0 && dc === 0)) return formula;
  let out = '';
  let i = 0;
  const len = formula.length;
  while (i < len) {
    const ch = formula[i];
    if (ch === '"') {
      out += ch;
      i++;
      while (i < len) {
        out += formula[i];
        if (formula[i] === '"') {
          if (i + 1 < len && formula[i + 1] === '"') {
            out += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === "'") {
      out += ch;
      i++;
      while (i < len) {
        out += formula[i];
        if (formula[i] === "'") {
          if (i + 1 < len && formula[i + 1] === "'") {
            out += "'";
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      continue;
    }
    const prev = i > 0 ? formula[i - 1] : '';
    const prevIsIdent = /[A-Za-z0-9_.]/.test(prev);
    if (!prevIsIdent && (ch === '$' || /[A-Za-z]/.test(ch))) {
      const m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)/.exec(formula.slice(i));
      if (m) {
        const end = i + m[0].length;
        const next = end < len ? formula[end] : '';
        if (!/[(!A-Za-z0-9_.]/.test(next)) {
          const absCol = m[1] === '$';
          const absRow = m[3] === '$';
          const col = lettersToCol(m[2]);
          const row = parseInt(m[4], 10);
          if (col && row >= 1 && row <= 1048576) {
            const newCol = absCol ? col : col + dc;
            const newRow = absRow ? row : row + dr;
            if (newCol < 1 || newCol > 16384 || newRow < 1 || newRow > 1048576) {
              out += '#REF!';
            } else {
              out += `${absCol ? '$' : ''}${colToLetters(newCol)}${absRow ? '$' : ''}${newRow}`;
            }
            i = end;
            continue;
          }
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

// ---------------------------------------------------------------- Value helpers

export const ERR = {
  DIV0: '#DIV/0!',
  NA: '#N/A',
  NAME: '#NAME?',
  NULL: '#NULL!',
  NUM: '#NUM!',
  REF: '#REF!',
  VALUE: '#VALUE!',
  CIRC: '#CIRC!',
};

export function makeError(code, detail = '') {
  return { kind: 'error', value: code, detail };
}

export function isErrorVal(v) {
  return v && v.kind === 'error';
}

export function formatNumber(n) {
  if (Object.is(n, -0) || n === 0) return '0';
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return String(Number(n.toPrecision(12)));
}

export function valToDisplay(v) {
  if (!v || v.kind === 'empty') return '';
  if (v.kind === 'number') return formatNumber(v.value);
  if (v.kind === 'text') return v.value;
  if (v.kind === 'bool') return v.value ? 'TRUE' : 'FALSE';
  if (v.kind === 'error') return v.value;
  return '';
}

function toNumber(v) {
  if (!v || v.kind === 'empty') return { ok: true, n: 0 };
  if (v.kind === 'number') return { ok: true, n: v.value };
  if (v.kind === 'bool') return { ok: true, n: v.value ? 1 : 0 };
  if (v.kind === 'text') {
    const t = v.value.trim();
    if (!t) return { ok: false, err: makeError(ERR.VALUE) };
    const n = Number(t);
    return Number.isFinite(n) ? { ok: true, n } : { ok: false, err: makeError(ERR.VALUE) };
  }
  if (v.kind === 'error') return { ok: false, err: v };
  return { ok: false, err: makeError(ERR.VALUE) };
}

function toBool(v) {
  if (!v || v.kind === 'empty') return { ok: true, b: false };
  if (v.kind === 'bool') return { ok: true, b: v.value };
  if (v.kind === 'number') return { ok: true, b: v.value !== 0 };
  if (v.kind === 'text') {
    const up = v.value.trim().toUpperCase();
    if (up === 'TRUE') return { ok: true, b: true };
    if (up === 'FALSE') return { ok: true, b: false };
    return { ok: false, err: makeError(ERR.VALUE) };
  }
  if (v.kind === 'error') return { ok: false, err: v };
  return { ok: false, err: makeError(ERR.VALUE) };
}

function toText(v) {
  if (!v || v.kind === 'empty') return { ok: true, s: '' };
  if (v.kind === 'error') return { ok: false, err: v };
  return { ok: true, s: valToDisplay(v) };
}

function finiteNum(n) {
  if (!Number.isFinite(n)) return makeError(ERR.NUM);
  return { kind: 'number', value: n === 0 ? 0 : n };
}

// ---------------------------------------------------------------- Lexer & Parser

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const len = src.length;
  while (i < len && /\s/.test(src[i])) i++;
  if (i < len && src[i] === '=') i++;

  while (i < len) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if ('(),:!+-*/^&%='.includes(ch)) {
      tokens.push({ t: ch });
      i++;
      continue;
    }
    if (ch === '<') {
      if (src[i + 1] === '>') { tokens.push({ t: '<>' }); i += 2; }
      else if (src[i + 1] === '=') { tokens.push({ t: '<=' }); i += 2; }
      else { tokens.push({ t: '<' }); i++; }
      continue;
    }
    if (ch === '>') {
      if (src[i + 1] === '=') { tokens.push({ t: '>=' }); i += 2; }
      else { tokens.push({ t: '>' }); i++; }
      continue;
    }
    if (ch === '"') {
      i++;
      let s = '';
      let closed = false;
      while (i < len) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') { s += '"'; i += 2; }
          else { i++; closed = true; break; }
        } else { s += src[i++]; }
      }
      if (!closed) throw makeError(ERR.VALUE, 'unterminated string');
      tokens.push({ t: 'str', v: s });
      continue;
    }
    if (ch === "'") {
      i++;
      let s = '';
      let closed = false;
      while (i < len) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") { s += "'"; i += 2; }
          else { i++; closed = true; break; }
        } else { s += src[i++]; }
      }
      if (!closed) throw makeError(ERR.VALUE, 'unterminated quoted sheet');
      tokens.push({ t: 'qsheet', v: s });
      continue;
    }
    if (ch === '#') {
      const m = /^#[A-Za-z0-9/]+[!?]?/.exec(src.slice(i));
      const code = m ? m[0].toUpperCase() : ERR.VALUE;
      tokens.push({ t: 'err', v: code });
      i += m ? m[0].length : 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i));
      if (!m) throw makeError(ERR.VALUE, 'invalid number');
      tokens.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    const idm = /^[$_\p{L}][$_.\p{L}\p{N}]*/u.exec(src.slice(i));
    if (idm) {
      tokens.push({ t: 'id', v: idm[0] });
      i += idm[0].length;
      continue;
    }
    throw makeError(ERR.VALUE, `unexpected char: ${ch}`);
  }
  tokens.push({ t: 'eof' });
  return tokens;
}

export function parseFormula(input) {
  const tokens = tokenize(input);
  let pos = 0;
  let depth = 0;
  const peek = (off = 0) => tokens[pos + off] || { t: 'eof' };
  const adv = () => tokens[pos++] || { t: 'eof' };
  const enter = () => { if (++depth > MAX_PARSE_DEPTH) throw makeError(ERR.VALUE, 'too deep'); };
  const leave = () => { depth = Math.max(0, depth - 1); };

  function parseCmp() {
    let left = parseConcat();
    while (['=', '<>', '<', '<=', '>', '>='].includes(peek().t)) {
      const op = adv().t;
      left = { type: 'bin', op, left, right: parseConcat() };
    }
    return left;
  }
  function parseConcat() {
    let left = parseAdd();
    while (peek().t === '&') {
      adv();
      left = { type: 'bin', op: '&', left, right: parseAdd() };
    }
    return left;
  }
  function parseAdd() {
    let left = parseMul();
    while (peek().t === '+' || peek().t === '-') {
      const op = adv().t;
      left = { type: 'bin', op, left, right: parseMul() };
    }
    return left;
  }
  function parseMul() {
    let left = parsePow();
    while (peek().t === '*' || peek().t === '/') {
      const op = adv().t;
      left = { type: 'bin', op, left, right: parsePow() };
    }
    return left;
  }
  function parsePow() {
    let left = parseUnary();
    while (peek().t === '^') {
      adv();
      left = { type: 'bin', op: '^', left, right: parseUnary() };
    }
    return left;
  }
  function parseUnary() {
    if (peek().t === '+' || peek().t === '-') {
      const op = adv().t;
      enter();
      const expr = parseUnary();
      leave();
      return { type: 'un', op, expr };
    }
    return parsePostfix();
  }
  function parsePostfix() {
    let expr = parsePrimary();
    while (peek().t === '%') {
      adv();
      expr = { type: 'un', op: '%', expr };
    }
    return expr;
  }
  function parseRefAfterSheet(sheet) {
    const tk = peek();
    if (tk.t === 'id') {
      const first = adv().v;
      if (peek().t === ':') {
        adv();
        const sec = adv();
        if (sec.t !== 'id') throw makeError(ERR.VALUE, 'expected range end');
        const c1 = parseCellRef(first);
        const c2 = parseCellRef(sec.v);
        if (c1 && c2) {
          return {
            type: 'range', sheet,
            r1: Math.min(c1.row, c2.row), c1: Math.min(c1.col, c2.col),
            r2: Math.max(c1.row, c2.row), c2: Math.max(c1.col, c2.col),
          };
        }
        const col1 = lettersToCol(first.replace(/\$/g, ''));
        const col2 = lettersToCol(sec.v.replace(/\$/g, ''));
        if (col1 && col2) {
          return {
            type: 'range', sheet,
            r1: null, c1: Math.min(col1, col2),
            r2: null, c2: Math.max(col1, col2),
          };
        }
        throw makeError(ERR.VALUE, `invalid range ${first}:${sec.v}`);
      }
      const cr = parseCellRef(first);
      if (cr) return { type: 'cell', sheet, row: cr.row, col: cr.col };
      if (sheet) throw makeError(ERR.REF);
      return { type: 'name', name: first };
    }
    if (tk.t === 'num' && Number.isInteger(tk.v) && tk.v >= 1 && peek(1).t === ':' && peek(2).t === 'num') {
      const r1 = adv().v;
      adv();
      const r2 = adv().v;
      return { type: 'range', sheet, r1: Math.min(r1, r2), c1: null, r2: Math.max(r1, r2), c2: null };
    }
    if (tk.t === 'err') {
      return { type: 'err', code: adv().v };
    }
    throw makeError(ERR.VALUE, 'expected reference');
  }
  function parsePrimary() {
    enter();
    try {
      const tk = peek();
      if (tk.t === 'num') {
        if (Number.isInteger(tk.v) && tk.v >= 1 && peek(1).t === ':' && peek(2).t === 'num' && Number.isInteger(peek(2).v)) {
          const r1 = adv().v;
          adv();
          const r2 = adv().v;
          return { type: 'range', sheet: null, r1: Math.min(r1, r2), c1: null, r2: Math.max(r1, r2), c2: null };
        }
        return { type: 'num', v: adv().v };
      }
      if (tk.t === 'str') return { type: 'str', v: adv().v };
      if (tk.t === 'err') return { type: 'err', code: adv().v };
      if (tk.t === '(') {
        adv();
        const inner = parseCmp();
        if (peek().t !== ')') throw makeError(ERR.VALUE, 'expected )');
        adv();
        return inner;
      }
      if (tk.t === 'qsheet') {
        const sheet = adv().v;
        if (peek().t !== '!') throw makeError(ERR.VALUE, 'expected !');
        adv();
        return parseRefAfterSheet(sheet);
      }
      if (tk.t === 'id') {
        if (peek(1).t === '(') {
          const rawName = adv().v.toUpperCase().replace(/^_XLFN\.(?:_XLWS\.)?/, '');
          adv();
          const args = [];
          if (peek().t !== ')') {
            while (true) {
              if (peek().t === ',' || peek().t === ')') args.push({ type: 'emptyArg' });
              else args.push(parseCmp());
              if (peek().t === ',') adv();
              else break;
            }
          }
          if (peek().t !== ')') throw makeError(ERR.VALUE, 'expected )');
          adv();
          return { type: 'call', name: rawName, args };
        }
        if (peek(1).t === '!') {
          const sheet = adv().v;
          adv();
          return parseRefAfterSheet(sheet);
        }
        const up = tk.v.toUpperCase();
        if (up === 'TRUE') { adv(); return { type: 'bool', v: true }; }
        if (up === 'FALSE') { adv(); return { type: 'bool', v: false }; }
        return parseRefAfterSheet(null);
      }
      throw makeError(ERR.VALUE, `unexpected token ${tk.t}`);
    } finally {
      leave();
    }
  }

  const expr = parseCmp();
  if (peek().t !== 'eof') throw makeError(ERR.VALUE, 'trailing tokens');
  return expr;
}

// ---------------------------------------------------------------- Evaluator

function compareExcel(a, b) {
  const rank = (v) => (!v || v.kind === 'empty' || v.kind === 'number' ? 0 : v.kind === 'text' ? 1 : v.kind === 'bool' ? 2 : 3);
  if ((!a || a.kind === 'empty') && (!b || b.kind === 'empty')) return 0;
  if (!a || a.kind === 'empty') {
    if (b.kind === 'number') return 0 - b.value;
    if (b.kind === 'text') return '' < b.value ? -1 : '' > b.value ? 1 : 0;
    if (b.kind === 'bool') return b.value ? -1 : 0;
  }
  if (!b || b.kind === 'empty') return -compareExcel(b, a);
  if (a.kind === 'number' && b.kind === 'number') return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  if (a.kind === 'text' && b.kind === 'text') {
    const la = a.value.toLowerCase();
    const lb = b.value.toLowerCase();
    return la < lb ? -1 : la > lb ? 1 : 0;
  }
  if (a.kind === 'bool' && b.kind === 'bool') return Number(a.value) - Number(b.value);
  return rank(a) - rank(b);
}

function compareSameType(a, b) {
  if (a.kind !== b.kind) return null;
  return compareExcel(a, b);
}

function wildcardMatch(pat, text) {
  let pi = 0, ti = 0, starP = -1, starT = 0;
  while (ti < text.length) {
    if (pi < pat.length && (pat[pi] === '?' || pat[pi] === text[ti])) { pi++; ti++; }
    else if (pi < pat.length && pat[pi] === '*') { starP = pi++; starT = ti; }
    else if (starP !== -1) { pi = starP + 1; ti = ++starT; }
    else return false;
  }
  while (pi < pat.length && pat[pi] === '*') pi++;
  return pi === pat.length;
}

function matchesCriteria(val, crit) {
  if (isErrorVal(val)) return false;
  if (crit && crit.kind === 'text') {
    for (const op of ['>=', '<=', '<>', '>', '<', '=']) {
      if (crit.value.startsWith(op)) {
        const rest = crit.value.slice(op.length);
        const n = rest.trim() === '' ? NaN : Number(rest.trim());
        const rhs = rest === '' ? { kind: 'empty' } : Number.isFinite(n) ? { kind: 'number', value: n } : { kind: 'text', value: rest };
        const cmp = compareExcel(val, rhs);
        if (op === '>=') return cmp >= 0;
        if (op === '<=') return cmp <= 0;
        if (op === '<>') return cmp !== 0;
        if (op === '>') return cmp > 0;
        if (op === '<') return cmp < 0;
        return cmp === 0;
      }
    }
    if (crit.value.includes('*') || crit.value.includes('?')) {
      return wildcardMatch(crit.value.toLowerCase(), valToDisplay(val).toLowerCase());
    }
  }
  return compareExcel(val, crit) === 0;
}

function ymdToSerial(year, month, day) {
  const totalMonths = year * 12 + (month - 1);
  const y = Math.floor(totalMonths / 12);
  const m = ((totalMonths % 12) + 12) % 12 + 1;
  const d = new Date(Date.UTC(y, m - 1, day));
  const daysSince1970 = Math.floor(d.getTime() / 86400000);
  const raw = daysSince1970 + 25568;
  if (raw < 0) return null;
  return raw >= 60 ? raw + 1 : raw;
}

export function serialToYmd(serial) {
  if (!Number.isFinite(serial) || serial < 0) return null;
  const whole = Math.floor(serial);
  if (whole === 60) return { year: 1900, month: 2, day: 29 };
  const adj = whole > 60 ? whole - 1 : whole;
  const ms = (adj - 25568) * 86400000;
  const d = new Date(ms);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * S9-01：序列號 → 顯示字串。日期儲存格在 xlsx 本質是序列號，過去開檔顯示成
 * 45000 這類數字（用戶看到的是「日期變成一整數」）。這裡只做顯示層轉換，
 * raw 仍是數字，公式（SUM/比較/YEAR）語意完全不受影響。
 * numFmt: 'date' | 'datetime' | 'time'；秒以下不顯示（我們不保留毫秒語意）。
 */
export function serialToDisplayDate(serial, numFmt = 'date') {
  if (!Number.isFinite(serial)) return null;
  if (numFmt === 'time') {
    const totalSec = Math.round((serial - Math.floor(serial)) * 86400);
    const h = Math.floor(totalSec / 3600) % 24;
    const mi = Math.floor((totalSec % 3600) / 60);
    const se = totalSec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return se ? `${p(h)}:${p(mi)}:${p(se)}` : `${p(h)}:${p(mi)}`;
  }
  const ymd = serialToYmd(serial);
  if (!ymd) return null;
  const p = (n) => String(n).padStart(2, '0');
  const datePart = `${ymd.year}/${p(ymd.month)}/${p(ymd.day)}`;
  if (numFmt !== 'datetime') return datePart;
  const frac = serial - Math.floor(serial);
  const totalSec = Math.round(frac * 86400);
  const h = Math.floor(totalSec / 3600) % 24;
  const mi = Math.floor((totalSec % 3600) / 60);
  return `${datePart} ${p(h)}:${p(mi)}`;
}

// ---------------------------------------------------------------- S9-B 補齊的主力函式輔助
// 通用規矩（刻意與既有 AVERAGE/COUNT 完全一致，不在同檔留兩套規矩）：
// 統計類只取 number；範圍內的文字／布林依 Excel 慣例忽略；錯誤值一律先冒泡。

/** 取數值序列並讓錯誤先冒泡（MEDIAN/LARGE/SMALL/RANK/統計族共用）。 */
function numericVals(vals) {
  const nums = [];
  for (const v of vals) {
    if (isErrorVal(v)) return { err: v };
    if (v && v.kind === 'number') nums.push(v.value);
  }
  return { nums };
}

/** 樣本／母體變異數與標準差共用的平方和。 */
function varianceOf(nums, sample) {
  const n = nums.length;
  if (n === 0) return makeError(ERR.DIV0);
  if (sample && n < 2) return makeError(ERR.DIV0);
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  const ss = nums.reduce((a, b) => a + (b - mean) * (b - mean), 0);
  return finiteNum(ss / (sample ? n - 1 : n));
}

/** XLOOKUP / XMATCH 共用：依 match_mode 比對。回傳 index（0 基）或 -1。 */
function lookupIndexOf(needle, vals, mode, searchLast) {
  const order = searchLast ? [...vals].map((v, i) => i).reverse() : vals.map((v, i) => i);
  if (mode === 2) {
    // 萬用字元：? 與 * 只在文字對文字時有意義（沿用既有 wildcardMatch）
    if (!(needle && needle.kind === 'text')) {
      const exact = order.find((i) => compareExcel(vals[i], needle) === 0);
      return exact === undefined ? -1 : exact;
    }
    for (const i of order) {
      const v = vals[i];
      if (v && v.kind === 'text' && wildcardMatch(needle.value, v.value)) return i;
    }
    return -1;
  }
  if (mode === 0) {
    const exact = order.find((i) => compareExcel(vals[i], needle) === 0);
    return exact === undefined ? -1 : exact;
  }
  // mode -1（無相符則取較小者）／mode 1（無相符則取較大者）：
  // Excel 的近似比對以「已排序」為前提；本實作探針式掃描取第一個符合方向者，
  // 未排序輸入的差異已寫入卡片 known_limits，不對使用者假裝等同 Excel。
  const want = mode < 0 ? -1 : 1;
  for (const i of order) {
    const cmp = compareSameType(vals[i], needle);
    if (cmp === null) continue;
    if (cmp === 0) return i;
    if (Math.sign(cmp) === want) return i;
  }
  return -1;
}

/** 序號 → 日/時分秒（TEXT 的日期格式用；秒以下不保留，與 serialToDisplayDate 同規矩）。 */
function serialToClock(serial) {
  const frac = serial - Math.floor(serial);
  const totalSec = Math.round(frac * 86400) % 86400;
  return {
    h: Math.floor(totalSec / 3600),
    mi: Math.floor((totalSec % 3600) / 60),
    se: totalSec % 60,
  };
}

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * S9-B：TEXT(value, format_text) 的格式碼子集（自足實作，刻意不 import core 的
 * formatCellDisplay —— cache-skew 閘門禁止 js/ 內的靜態具名跨檔匯入；兩套實作的
 * 漂移由 tests/s9_formula_probe.mjs 的對照鎖釘住，不是靠約定）。
 * 涵蓋：數字（0/#/? 佔位、小數點、千分位逗號、%）、日期時間（yyyy/yy、mm/m、
 * dd/d/ddd/dddd、hh/h/mm/m/ss/s、AM/PM 與 A/P）、文字與布林原樣回傳、未辨識字母
 * 依 Excel 慣例視為字面字元。
 * 不涵蓋（誠實債，已記卡片 known_limits）：區段格式（正;負;零;文字）、萬/億單位、
 * 紅色負數、本地語系月份與星期名（一律英文，與本倉 TRUE/FALSE 同採英文）。
 */
function fmtNumberPattern(n, pat) {
  let body = pat;
  const percent = body.includes('%');
  if (percent) body = body.replace(/%/g, '');
  const useComma = /\d,\d|,\s*[#0?]/.test(body);
  body = body.replace(/,/g, ' ');
  const dot = body.indexOf('.');
  const intPat = dot >= 0 ? body.slice(0, dot) : body;
  const fracPat = dot >= 0 ? body.slice(dot + 1) : '';
  const fracDigits = (fracPat.match(/[0#?]/g) || []).length;
  const minInt = (intPat.match(/0/g) || []).length;
  const allowLeadingZero = minInt > 0;
  let abs = Math.abs(n);
  if (percent) abs *= 100;
  const fixed = abs.toFixed(fracDigits);
  let [ip, fp] = fixed.split('.');
  ip = (ip || '0').replace(/^0+(?=\d)/, '');
  if (!allowLeadingZero) ip = ip === '0' ? '' : ip.replace(/^0+/, '');
  if (ip.length < minInt) ip = '0'.repeat(minInt - ip.length) + ip;
  if (useComma && ip) ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let out = `${ip}${fp ? `.${fp}` : ''}`;
  if (n < 0 && out !== '') out = `-${out}`;
  if (percent) out += '%';
  return out;
}

function fmtDatePattern(serial, fmt) {
  const ymd = serialToYmd(Math.floor(serial));
  if (!ymd) return null;
  const clock = serialToClock(serial);
  // AM/PM 出現時，h 代碼走 12 小時制（Excel 慣例：AM/PM 存在 → 12 小時）。
  const ampm = /am\/pm|a\/p/i.test(fmt);
  const h = ampm ? (clock.h % 12 === 0 ? 12 : clock.h % 12) : clock.h;
  const { mi, se } = clock;
  // 'm' 的歧義（月 vs 分）依位置判定：前面出現過 h、或後面還有 s → 分鐘。
  const hPos = fmt.search(/[hH]/);
  const sPos = fmt.search(/[sS]/);
  const two = (x) => String(x).padStart(2, '0');
  let out = '';
  let i = 0;
  while (i < fmt.length) {
    const ch = fmt[i];
    const low = ch.toLowerCase();
    const run = (pred) => { let k = 0; while (i + k < fmt.length && pred(fmt[i + k])) k++; return k; };
    if (low === 'a' && /^am\/pm/i.test(fmt.slice(i))) {
      // AM/PM 是「午前/午後標記」代碼，只輸出標記本身；小時由 h 代碼負責。
      out += fmt[i] === 'A' ? (h < 12 ? 'AM' : 'PM') : (h < 12 ? 'am' : 'pm');
      i += 5;
      continue;
    }
    if (low === 'a' && /^a\/p/i.test(fmt.slice(i))) {
      out += fmt[i] === 'A' ? (h < 12 ? 'A' : 'P') : (h < 12 ? 'a' : 'p');
      i += 3;
      continue;
    }
    if (low === 'y') {
      const k = run((c) => c.toLowerCase() === 'y');
      const y = String(ymd.year);
      out += k >= 4 ? y : y.slice(-2);
      i += k;
      continue;
    }
    if (low === 'd') {
      const k = run((c) => c.toLowerCase() === 'd');
      if (k >= 4) out += WEEKDAY_LONG[(new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day))).getUTCDay()];
      else if (k === 3) out += WEEKDAY_SHORT[(new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day))).getUTCDay()];
      else out += k === 2 ? two(ymd.day) : String(ymd.day);
      i += k;
      continue;
    }
    if (low === 'h') {
      const k = run((c) => c.toLowerCase() === 'h');
      out += k >= 2 ? two(h) : String(h);
      i += k;
      continue;
    }
    if (low === 'm') {
      const k = run((c) => c.toLowerCase() === 'm');
      const asMinute = (hPos >= 0 && hPos < i) || (sPos >= 0 && sPos > i);
      if (asMinute) out += k >= 2 ? two(mi) : String(mi);
      else out += k >= 3 ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][ymd.month - 1]
        : k >= 2 ? two(ymd.month) : String(ymd.month);
      i += k;
      continue;
    }
    if (low === 's') {
      const k = run((c) => c.toLowerCase() === 's');
      out += k >= 2 ? two(se) : String(se);
      i += k;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function applyTextFormat(v, fmt) {
  if (v.kind === 'text') return v.value;
  if (v.kind === 'bool') return v.value ? 'TRUE' : 'FALSE';
  if (v.kind === 'empty') return '';
  if (v.kind !== 'number') return String(fmt === '@' ? '' : valToDisplay(v));
  const looksDate = /[ymdh]/i.test(fmt);
  if (looksDate) {
    const s = fmtDatePattern(v.value, fmt);
    return s === null ? valToDisplay(v) : s;
  }
  // 無日期碼也無數字佔位符（如 "@"/"General"）→ 依 Excel 回傳數值的顯示字串，
  // 絕不可把格式字串本身當成結果回傳（那是「看起來像 bug 又像對」的答案）。
  if (!/[#0?]/.test(fmt)) return valToDisplay(v);
  return fmtNumberPattern(v.value, fmt);
}

/** 30/360（NASD 美式）日數差，YEARFRAC basis 0 用。 */
function days360US(d1, d2) {
  const dd1 = Math.min(d1.day, 30);
  const dd2 = (dd1 === 30) ? Math.min(d2.day, 30) : (d1.day !== 30 && d1.month === d2.month && d2.day === 31 ? 30 : d2.day);
  return (d2.year - d1.year) * 360 + (d2.month - d1.month) * 30 + (dd2 - dd1);
}

/** 30/360 歐洲式（basis 4）。 */
function days360EU(d1, d2) {
  const dd1 = Math.min(d1.day, 30);
  const dd2 = Math.min(d2.day, 30);
  return (d2.year - d1.year) * 360 + (d2.month - d1.month) * 30 + (dd2 - dd1);
}

/** 兩序號間的實際日數（含端點差；NETWORKDAYS/YEARFRAC 共用）。 */
function serialToUTC(serial) {
  const ymd = serialToYmd(Math.floor(serial));
  if (!ymd) return null;
  return { ...ymd, date: new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day)) };
}

/**
 * 活頁簿求值器。
 * sheets: [{ name: string, cells: Map<"r,c", { raw: string }>, maxRow?: number, maxCol?: number }]
 */
export class SheetEvaluator {
  constructor(sheets) {
    this.sheets = sheets;
    this.sheetMap = new Map();
    sheets.forEach((s, idx) => this.sheetMap.set(s.name.toLowerCase(), idx));
    this.cache = new Map();
    this.visiting = new Set();
  }

  resolveSheet(name) {
    if (!name) return -1;
    const idx = this.sheetMap.get(name.toLowerCase());
    return idx === undefined ? -1 : idx;
  }

  evalCell(sheetIdx, row, col, depth = 0) {
    if (depth > MAX_EVAL_DEPTH) return makeError(ERR.VALUE);
    const k = `${sheetIdx}:${row},${col}`;
    if (this.cache.has(k)) return this.cache.get(k);
    if (this.visiting.has(k)) return makeError(ERR.CIRC);
    this.visiting.add(k);

    let val = { kind: 'empty' };
    const sheet = this.sheets[sheetIdx];
    const cell = sheet && sheet.cells.get(cellKey(row, col));
    if (cell && cell.raw !== undefined && cell.raw !== null && cell.raw !== '') {
      const raw = String(cell.raw);
      if (raw.startsWith('=')) {
        try {
          const ast = parseFormula(raw);
          val = this.evalExpr(ast, sheetIdx, [row, col], depth + 1);
        } catch (e) {
          val = isErrorVal(e) ? e : makeError(ERR.VALUE, String(e));
        }
      } else {
        val = parseRawLiteral(raw);
      }
    }

    this.visiting.delete(k);
    this.cache.set(k, val);
    return val;
  }

  evalFormulaStr(sheetIdx, formula, origin = [1, 1]) {
    try {
      const ast = parseFormula(formula);
      return this.evalExpr(ast, sheetIdx, origin, 0);
    } catch (e) {
      return isErrorVal(e) ? e : makeError(ERR.VALUE, String(e));
    }
  }

  resolveRange(node, curSheet) {
    const sIdx = node.sheet ? this.resolveSheet(node.sheet) : curSheet;
    if (sIdx < 0) return { err: makeError(ERR.REF) };
    const sheet = this.sheets[sIdx];
    let maxR = sheet.maxRow || 1;
    let maxC = sheet.maxCol || 1;
    if (sheet.cells && sheet.cells.size > 0 && (!sheet.maxRow || !sheet.maxCol)) {
      for (const key of sheet.cells.keys()) {
        const [r, c] = key.split(',').map(Number);
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      }
    }
    const r1 = node.r1 ?? 1;
    const c1 = node.c1 ?? 1;
    const r2 = node.r2 == null ? Math.max(maxR, r1) : Math.min(node.r2, Math.max(maxR, node.r2));
    const c2 = node.c2 == null ? Math.max(maxC, c1) : Math.min(node.c2, Math.max(maxC, node.c2));
    const count = (r2 - r1 + 1) * (c2 - c1 + 1);
    if (count > MAX_RANGE_CELLS) return { err: makeError(ERR.NUM) };
    return { sIdx, r1, c1, r2, c2 };
  }

  collectArgs(args, sheetIdx, origin, depth) {
    const out = [];
    for (const arg of args) {
      if (arg.type === 'range') {
        const b = this.resolveRange(arg, sheetIdx);
        if (b.err) return { err: b.err };
        for (let r = b.r1; r <= b.r2; r++) {
          for (let c = b.c1; c <= b.c2; c++) {
            out.push(this.evalCell(b.sIdx, r, c, depth + 1));
          }
        }
      } else {
        out.push(this.evalExpr(arg, sheetIdx, origin, depth + 1));
      }
    }
    return { vals: out };
  }

  evalMatrix(node, sheetIdx, origin, depth) {
    if (node.type === 'range') {
      const b = this.resolveRange(node, sheetIdx);
      if (b.err) return { err: b.err };
      const rows = b.r2 - b.r1 + 1;
      const cols = b.c2 - b.c1 + 1;
      const vals = [];
      for (let r = b.r1; r <= b.r2; r++) {
        for (let c = b.c1; c <= b.c2; c++) {
          vals.push(this.evalCell(b.sIdx, r, c, depth + 1));
        }
      }
      return { rows, cols, vals };
    }
    return { rows: 1, cols: 1, vals: [this.evalExpr(node, sheetIdx, origin, depth + 1)] };
  }

  evalExpr(node, sheetIdx, origin, depth) {
    if (depth > MAX_EVAL_DEPTH) return makeError(ERR.VALUE);
    switch (node.type) {
      case 'num': return finiteNum(node.v);
      case 'str': return { kind: 'text', value: node.v };
      case 'bool': return { kind: 'bool', value: node.v };
      case 'err': return makeError(node.code);
      case 'emptyArg': return { kind: 'empty' };
      case 'name': return makeError(ERR.NAME, `name:${node.name}`);
      case 'cell': {
        const sIdx = node.sheet ? this.resolveSheet(node.sheet) : sheetIdx;
        if (sIdx < 0) return makeError(ERR.REF);
        return this.evalCell(sIdx, node.row, node.col, depth + 1);
      }
      case 'range': {
        const b = this.resolveRange(node, sheetIdx);
        if (b.err) return b.err;
        return this.evalCell(b.sIdx, b.r1, b.c1, depth + 1);
      }
      case 'un': {
        const v = this.evalExpr(node.expr, sheetIdx, origin, depth + 1);
        const r = toNumber(v);
        if (!r.ok) return r.err;
        if (node.op === '+') return finiteNum(r.n);
        if (node.op === '-') return finiteNum(-r.n);
        return finiteNum(r.n / 100);
      }
      case 'bin': {
        const l = this.evalExpr(node.left, sheetIdx, origin, depth + 1);
        if (isErrorVal(l)) return l;
        const r = this.evalExpr(node.right, sheetIdx, origin, depth + 1);
        if (isErrorVal(r)) return r;
        if (node.op === '&') {
          const a = toText(l), b = toText(r);
          if (!a.ok) return a.err;
          if (!b.ok) return b.err;
          return { kind: 'text', value: a.s + b.s };
        }
        if (['=', '<>', '<', '<=', '>', '>='].includes(node.op)) {
          const c = compareExcel(l, r);
          const res = node.op === '=' ? c === 0
            : node.op === '<>' ? c !== 0
            : node.op === '<' ? c < 0
            : node.op === '<=' ? c <= 0
            : node.op === '>' ? c > 0
            : c >= 0;
          return { kind: 'bool', value: res };
        }
        const a = toNumber(l), b = toNumber(r);
        if (!a.ok) return a.err;
        if (!b.ok) return b.err;
        if (node.op === '+') return finiteNum(a.n + b.n);
        if (node.op === '-') return finiteNum(a.n - b.n);
        if (node.op === '*') return finiteNum(a.n * b.n);
        if (node.op === '/') return b.n === 0 ? makeError(ERR.DIV0) : finiteNum(a.n / b.n);
        if (node.op === '^') return finiteNum(Math.pow(a.n, b.n));
        return makeError(ERR.VALUE);
      }
      case 'call':
        return this.evalCall(node.name, node.args, sheetIdx, origin, depth + 1);
      default:
        return makeError(ERR.VALUE);
    }
  }

  evalCall(name, args, sheetIdx, origin, depth) {
    const ev = (i) => this.evalExpr(args[i], sheetIdx, origin, depth);
    const num = (i) => toNumber(ev(i));
    const txt = (i) => toText(ev(i));

    switch (name) {
      case 'TRUE': return { kind: 'bool', value: true };
      case 'FALSE': return { kind: 'bool', value: false };
      case 'NA': return makeError(ERR.NA);
      case 'PI': return { kind: 'number', value: Math.PI };
      case 'NOT': {
        if (args.length !== 1) return makeError(ERR.VALUE);
        const r = toBool(ev(0));
        return r.ok ? { kind: 'bool', value: !r.b } : r.err;
      }
      case 'IF': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const c = toBool(ev(0));
        if (!c.ok) return c.err;
        return c.b ? ev(1) : (args.length === 3 ? ev(2) : { kind: 'bool', value: false });
      }
      case 'IFERROR': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const v = ev(0);
        return isErrorVal(v) ? ev(1) : v;
      }
      case 'IFNA': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const v = ev(0);
        return isErrorVal(v) && v.value === ERR.NA ? ev(1) : v;
      }
      case 'IFS': {
        if (args.length < 2 || args.length % 2 !== 0) return makeError(ERR.VALUE);
        for (let i = 0; i < args.length; i += 2) {
          const c = toBool(ev(i));
          if (!c.ok) return c.err;
          if (c.b) return ev(i + 1);
        }
        return makeError(ERR.NA);
      }
      case 'SWITCH': {
        if (args.length < 3) return makeError(ERR.VALUE);
        const target = ev(0);
        if (isErrorVal(target)) return target;
        let i = 1;
        while (i + 1 < args.length) {
          if (compareExcel(target, ev(i)) === 0) return ev(i + 1);
          i += 2;
        }
        return i < args.length ? ev(i) : makeError(ERR.NA);
      }
      case 'AND': case 'OR': case 'XOR': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        let any = false, a = true, o = false, tc = 0;
        for (const v of res.vals) {
          if (isErrorVal(v)) return v;
          if (v.kind === 'bool' || v.kind === 'number') {
            any = true;
            const b = v.kind === 'bool' ? v.value : v.value !== 0;
            a = a && b; o = o || b; if (b) tc++;
          }
        }
        if (!any) return makeError(ERR.VALUE);
        return { kind: 'bool', value: name === 'AND' ? a : name === 'OR' ? o : tc % 2 === 1 };
      }
      case 'SUM': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        let sum = 0;
        for (const v of res.vals) {
          if (isErrorVal(v)) return v;
          if (v.kind === 'number') sum += v.value;
        }
        return finiteNum(sum);
      }
      case 'AVERAGE': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        let sum = 0, cnt = 0;
        for (const v of res.vals) {
          if (isErrorVal(v)) return v;
          if (v.kind === 'number') { sum += v.value; cnt++; }
        }
        return cnt === 0 ? makeError(ERR.DIV0) : finiteNum(sum / cnt);
      }
      case 'MIN': case 'MAX': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        let best = null;
        for (const v of res.vals) {
          if (isErrorVal(v)) return v;
          if (v.kind === 'number') {
            best = best === null ? v.value : (name === 'MIN' ? Math.min(best, v.value) : Math.max(best, v.value));
          }
        }
        return finiteNum(best ?? 0);
      }
      case 'COUNT': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        return { kind: 'number', value: res.vals.filter((v) => v.kind === 'number').length };
      }
      case 'COUNTA': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        return { kind: 'number', value: res.vals.filter((v) => v.kind !== 'empty').length };
      }
      case 'COUNTBLANK': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        return { kind: 'number', value: res.vals.filter((v) => v.kind === 'empty' || (v.kind === 'text' && v.value === '')).length };
      }
      case 'PRODUCT': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        let prod = 1, any = false;
        for (const v of res.vals) {
          if (isErrorVal(v)) return v;
          if (v.kind === 'number') { prod *= v.value; any = true; }
        }
        return finiteNum(any ? prod : 0);
      }
      case 'SUMPRODUCT': {
        if (args.length === 0) return makeError(ERR.VALUE);
        const mats = [];
        for (const a of args) {
          const m = this.evalMatrix(a, sheetIdx, origin, depth);
          if (m.err) return m.err;
          mats.push(m);
        }
        const { rows, cols } = mats[0];
        if (mats.some((m) => m.rows !== rows || m.cols !== cols)) return makeError(ERR.VALUE);
        let total = 0;
        for (let i = 0; i < rows * cols; i++) {
          let p = 1;
          for (const m of mats) {
            if (isErrorVal(m.vals[i])) return m.vals[i];
            p *= m.vals[i].kind === 'number' ? m.vals[i].value : 0;
          }
          total += p;
        }
        return finiteNum(total);
      }
      case 'SUBTOTAL': {
        if (args.length < 2) return makeError(ERR.VALUE);
        const r = num(0);
        if (!r.ok) return r.err;
        const base = Math.trunc(r.n) > 100 ? Math.trunc(r.n) - 100 : Math.trunc(r.n);
        const map = { 1: 'AVERAGE', 2: 'COUNT', 3: 'COUNTA', 4: 'MAX', 5: 'MIN', 6: 'PRODUCT', 9: 'SUM' };
        if (!map[base]) return makeError(ERR.VALUE);
        return this.evalCall(map[base], args.slice(1), sheetIdx, origin, depth);
      }
      case 'COUNTIF': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const m = this.evalMatrix(args[0], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const crit = ev(1);
        return { kind: 'number', value: m.vals.filter((v) => matchesCriteria(v, crit)).length };
      }
      case 'SUMIF': case 'AVERAGEIF': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const cm = this.evalMatrix(args[0], sheetIdx, origin, depth);
        if (cm.err) return cm.err;
        const crit = ev(1);
        const sm = args.length === 3 ? this.evalMatrix(args[2], sheetIdx, origin, depth) : cm;
        if (sm.err) return sm.err;
        let sum = 0, cnt = 0;
        const len = Math.min(cm.vals.length, sm.vals.length);
        for (let i = 0; i < len; i++) {
          if (matchesCriteria(cm.vals[i], crit) && sm.vals[i].kind === 'number') {
            sum += sm.vals[i].value; cnt++;
          }
        }
        return name === 'SUMIF' ? finiteNum(sum) : (cnt === 0 ? makeError(ERR.DIV0) : finiteNum(sum / cnt));
      }
      case 'COUNTIFS': {
        if (args.length < 2 || args.length % 2 !== 0) return makeError(ERR.VALUE);
        const pairs = [];
        for (let i = 0; i < args.length; i += 2) {
          const m = this.evalMatrix(args[i], sheetIdx, origin, depth);
          if (m.err) return m.err;
          pairs.push([m.vals, ev(i + 1)]);
        }
        const len = pairs[0][0].length;
        if (pairs.some(([v]) => v.length !== len)) return makeError(ERR.VALUE);
        let cnt = 0;
        for (let i = 0; i < len; i++) {
          if (pairs.every(([v, c]) => matchesCriteria(v[i], c))) cnt++;
        }
        return { kind: 'number', value: cnt };
      }
      case 'SUMIFS': case 'AVERAGEIFS': case 'MINIFS': case 'MAXIFS': {
        if (args.length < 3 || (args.length - 1) % 2 !== 0) return makeError(ERR.VALUE);
        const tm = this.evalMatrix(args[0], sheetIdx, origin, depth);
        if (tm.err) return tm.err;
        const pairs = [];
        for (let i = 1; i < args.length; i += 2) {
          const m = this.evalMatrix(args[i], sheetIdx, origin, depth);
          if (m.err) return m.err;
          pairs.push([m.vals, ev(i + 1)]);
        }
        const len = tm.vals.length;
        if (pairs.some(([v]) => v.length !== len)) return makeError(ERR.VALUE);
        const matched = [];
        for (let i = 0; i < len; i++) {
          if (pairs.every(([v, c]) => matchesCriteria(v[i], c)) && tm.vals[i].kind === 'number') {
            matched.push(tm.vals[i].value);
          }
        }
        if (name === 'SUMIFS') return finiteNum(matched.reduce((a, b) => a + b, 0));
        if (name === 'AVERAGEIFS') return matched.length ? finiteNum(matched.reduce((a, b) => a + b, 0) / matched.length) : makeError(ERR.DIV0);
        if (name === 'MINIFS') return finiteNum(matched.length ? Math.min(...matched) : 0);
        return finiteNum(matched.length ? Math.max(...matched) : 0);
      }
      case 'ABS': case 'INT': case 'SIGN': case 'SQRT': case 'SIN': case 'COS': case 'TAN': case 'EXP': case 'LN': case 'LOG10': case 'RADIANS': case 'DEGREES': {
        if (args.length !== 1) return makeError(ERR.VALUE);
        const r = num(0);
        if (!r.ok) return r.err;
        const x = r.n;
        const fn = {
          ABS: Math.abs, INT: Math.floor, SIGN: Math.sign,
          SQRT: (v) => (v < 0 ? NaN : Math.sqrt(v)),
          SIN: Math.sin, COS: Math.cos, TAN: Math.tan, EXP: Math.exp,
          LN: (v) => (v <= 0 ? NaN : Math.log(v)),
          LOG10: (v) => (v <= 0 ? NaN : Math.log10(v)),
          RADIANS: (v) => (v * Math.PI) / 180,
          DEGREES: (v) => (v * 180) / Math.PI,
        }[name];
        return finiteNum(fn(x));
      }
      case 'ROUND': case 'ROUNDUP': case 'ROUNDDOWN': case 'TRUNC': {
        if (args.length < 1 || args.length > 2) return makeError(ERR.VALUE);
        const x = num(0);
        if (!x.ok) return x.err;
        const d = args.length === 2 ? num(1) : { ok: true, n: 0 };
        if (!d.ok) return d.err;
        const f = Math.pow(10, Math.trunc(d.n));
        const sc = x.n * f;
        const res = name === 'ROUND' ? Math.round(sc) / f
          : name === 'ROUNDUP' ? (sc >= 0 ? Math.ceil(sc) : Math.floor(sc)) / f
          : Math.trunc(sc) / f;
        return finiteNum(res);
      }
      case 'MOD': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const a = num(0), b = num(1);
        if (!a.ok) return a.err;
        if (!b.ok) return b.err;
        return b.n === 0 ? makeError(ERR.DIV0) : finiteNum(a.n - b.n * Math.floor(a.n / b.n));
      }
      case 'POWER': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const a = num(0), b = num(1);
        if (!a.ok) return a.err;
        if (!b.ok) return b.err;
        return finiteNum(Math.pow(a.n, b.n));
      }
      case 'ROW': {
        if (args.length === 0) return { kind: 'number', value: origin[0] };
        if (args[0].type === 'cell') return { kind: 'number', value: args[0].row };
        if (args[0].type === 'range') return { kind: 'number', value: args[0].r1 ?? 1 };
        return makeError(ERR.VALUE);
      }
      case 'COLUMN': {
        if (args.length === 0) return { kind: 'number', value: origin[1] };
        if (args[0].type === 'cell') return { kind: 'number', value: args[0].col };
        if (args[0].type === 'range') return { kind: 'number', value: args[0].c1 ?? 1 };
        return makeError(ERR.VALUE);
      }
      case 'ROWS': {
        if (args.length !== 1) return makeError(ERR.VALUE);
        if (args[0].type === 'cell') return { kind: 'number', value: 1 };
        if (args[0].type === 'range') {
          const b = this.resolveRange(args[0], sheetIdx);
          return b.err ? b.err : { kind: 'number', value: b.r2 - b.r1 + 1 };
        }
        return makeError(ERR.VALUE);
      }
      case 'COLUMNS': {
        if (args.length !== 1) return makeError(ERR.VALUE);
        if (args[0].type === 'cell') return { kind: 'number', value: 1 };
        if (args[0].type === 'range') {
          const b = this.resolveRange(args[0], sheetIdx);
          return b.err ? b.err : { kind: 'number', value: b.c2 - b.c1 + 1 };
        }
        return makeError(ERR.VALUE);
      }
      case 'INDIRECT': {
        if (args.length < 1 || args.length > 2) return makeError(ERR.VALUE);
        const s = txt(0);
        if (!s.ok) return s.err;
        try {
          const parsed = parseFormula(s.s);
          if (parsed.type === 'cell' || parsed.type === 'range') return this.evalExpr(parsed, sheetIdx, origin, depth);
          return makeError(ERR.REF);
        } catch {
          return makeError(ERR.REF);
        }
      }
      case 'CHOOSE': {
        if (args.length < 2) return makeError(ERR.VALUE);
        const idx = num(0);
        if (!idx.ok) return idx.err;
        const i = Math.trunc(idx.n);
        if (i < 1 || i >= args.length) return makeError(ERR.VALUE);
        return ev(i);
      }
      case 'VLOOKUP': {
        if (args.length < 3 || args.length > 4) return makeError(ERR.VALUE);
        const needle = ev(0);
        if (isErrorVal(needle)) return needle;
        const m = this.evalMatrix(args[1], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const ci = num(2);
        if (!ci.ok) return ci.err;
        const colIdx = Math.trunc(ci.n);
        if (colIdx < 1) return makeError(ERR.VALUE);
        if (colIdx > m.cols) return makeError(ERR.REF);
        const approx = args.length === 4 ? toBool(ev(3)) : { ok: true, b: true };
        if (!approx.ok) return approx.err;
        if (!approx.b) {
          for (let r = 0; r < m.rows; r++) {
            if (compareExcel(m.vals[r * m.cols], needle) === 0) return m.vals[r * m.cols + (colIdx - 1)];
          }
          return makeError(ERR.NA);
        }
        let best = -1;
        for (let r = 0; r < m.rows; r++) {
          const cmp = compareSameType(m.vals[r * m.cols], needle);
          if (cmp !== null) {
            if (cmp <= 0) best = r;
            else break;
          }
        }
        return best >= 0 ? m.vals[best * m.cols + (colIdx - 1)] : makeError(ERR.NA);
      }
      case 'HLOOKUP': {
        if (args.length < 3 || args.length > 4) return makeError(ERR.VALUE);
        const needle = ev(0);
        if (isErrorVal(needle)) return needle;
        const m = this.evalMatrix(args[1], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const ri = num(2);
        if (!ri.ok) return ri.err;
        const rowIdx = Math.trunc(ri.n);
        if (rowIdx < 1) return makeError(ERR.VALUE);
        if (rowIdx > m.rows) return makeError(ERR.REF);
        const approx = args.length === 4 ? toBool(ev(3)) : { ok: true, b: true };
        if (!approx.ok) return approx.err;
        if (!approx.b) {
          for (let c = 0; c < m.cols; c++) {
            if (compareExcel(m.vals[c], needle) === 0) return m.vals[(rowIdx - 1) * m.cols + c];
          }
          return makeError(ERR.NA);
        }
        let best = -1;
        for (let c = 0; c < m.cols; c++) {
          const cmp = compareSameType(m.vals[c], needle);
          if (cmp !== null) {
            if (cmp <= 0) best = c;
            else break;
          }
        }
        return best >= 0 ? m.vals[(rowIdx - 1) * m.cols + best] : makeError(ERR.NA);
      }
      case 'INDEX': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const m = this.evalMatrix(args[0], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const r = num(1);
        if (!r.ok) return r.err;
        const rn = Math.trunc(r.n);
        if (rn < 1) return makeError(ERR.VALUE);
        const cn = args.length === 3 && args[2].type !== 'emptyArg' ? num(2) : { ok: true, n: 1 };
        if (!cn.ok) return cn.err;
        const cNum = Math.trunc(cn.n);
        if (m.rows === 1 && args.length === 2) return rn <= m.cols ? m.vals[rn - 1] : makeError(ERR.REF);
        if (rn > m.rows || cNum < 1 || cNum > m.cols) return makeError(ERR.REF);
        return m.vals[(rn - 1) * m.cols + (cNum - 1)];
      }
      case 'MATCH': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const needle = ev(0);
        if (isErrorVal(needle)) return needle;
        const m = this.evalMatrix(args[1], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const mt = args.length === 3 ? num(2) : { ok: true, n: 1 };
        if (!mt.ok) return mt.err;
        const t = Math.trunc(mt.n);
        if (t === 0) {
          const idx = m.vals.findIndex((v) => compareExcel(v, needle) === 0);
          return idx >= 0 ? { kind: 'number', value: idx + 1 } : makeError(ERR.NA);
        }
        let best = -1;
        for (let i = 0; i < m.vals.length; i++) {
          const cmp = compareSameType(m.vals[i], needle);
          if (cmp !== null) {
            if ((t > 0 && cmp <= 0) || (t < 0 && cmp >= 0)) best = i + 1;
            else break;
          }
        }
        return best >= 0 ? { kind: 'number', value: best } : makeError(ERR.NA);
      }
      case 'ISBLANK': return { kind: 'bool', value: ev(0).kind === 'empty' };
      case 'ISERROR': return { kind: 'bool', value: isErrorVal(ev(0)) };
      case 'ISERR': { const v = ev(0); return { kind: 'bool', value: isErrorVal(v) && v.value !== ERR.NA }; }
      case 'ISNA': { const v = ev(0); return { kind: 'bool', value: isErrorVal(v) && v.value === ERR.NA }; }
      case 'ISNUMBER': return { kind: 'bool', value: ev(0).kind === 'number' };
      case 'ISTEXT': return { kind: 'bool', value: ev(0).kind === 'text' };
      case 'ISLOGICAL': return { kind: 'bool', value: ev(0).kind === 'bool' };
      case 'N': {
        const v = ev(0);
        if (isErrorVal(v)) return v;
        if (v.kind === 'number') return v;
        if (v.kind === 'bool') return { kind: 'number', value: v.value ? 1 : 0 };
        return { kind: 'number', value: 0 };
      }
      case 'LEN': { const s = txt(0); return s.ok ? { kind: 'number', value: [...s.s].length } : s.err; }
      case 'UPPER': { const s = txt(0); return s.ok ? { kind: 'text', value: s.s.toUpperCase() } : s.err; }
      case 'LOWER': { const s = txt(0); return s.ok ? { kind: 'text', value: s.s.toLowerCase() } : s.err; }
      case 'TRIM': { const s = txt(0); return s.ok ? { kind: 'text', value: s.s.trim().replace(/\s+/g, ' ') } : s.err; }
      case 'LEFT': case 'RIGHT': {
        const s = txt(0);
        if (!s.ok) return s.err;
        const n = args.length === 2 ? num(1) : { ok: true, n: 1 };
        if (!n.ok || n.n < 0) return n.ok ? makeError(ERR.VALUE) : n.err;
        const chars = [...s.s];
        const k = Math.trunc(n.n);
        return { kind: 'text', value: name === 'LEFT' ? chars.slice(0, k).join('') : chars.slice(Math.max(0, chars.length - k)).join('') };
      }
      case 'MID': {
        if (args.length !== 3) return makeError(ERR.VALUE);
        const s = txt(0), st = num(1), ln = num(2);
        if (!s.ok) return s.err;
        if (!st.ok || st.n < 1) return st.ok ? makeError(ERR.VALUE) : st.err;
        if (!ln.ok || ln.n < 0) return ln.ok ? makeError(ERR.VALUE) : ln.err;
        const chars = [...s.s];
        return { kind: 'text', value: chars.slice(Math.trunc(st.n) - 1, Math.trunc(st.n) - 1 + Math.trunc(ln.n)).join('') };
      }
      case 'CONCAT': case 'CONCATENATE': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        let out = '';
        for (const v of res.vals) {
          const s = toText(v);
          if (!s.ok) return s.err;
          out += s.s;
        }
        return { kind: 'text', value: out };
      }
      case 'EXACT': {
        const a = txt(0), b = txt(1);
        if (!a.ok) return a.err;
        if (!b.ok) return b.err;
        return { kind: 'bool', value: a.s === b.s };
      }
      case 'FIND': case 'SEARCH': {
        const n = txt(0), h = txt(1);
        if (!n.ok) return n.err;
        if (!h.ok) return h.err;
        const st = args.length === 3 ? num(2) : { ok: true, n: 1 };
        if (!st.ok || st.n < 1) return st.ok ? makeError(ERR.VALUE) : st.err;
        const start = Math.trunc(st.n);
        const sub = [...h.s].slice(start - 1).join('');
        const pos = name === 'FIND' ? sub.indexOf(n.s) : sub.toLowerCase().indexOf(n.s.toLowerCase());
        return pos >= 0 ? { kind: 'number', value: start + [...sub.slice(0, pos)].length } : makeError(ERR.VALUE);
      }
      case 'SUBSTITUTE': {
        const s = txt(0), o = txt(1), nw = txt(2);
        if (!s.ok) return s.err;
        if (!o.ok) return o.err;
        if (!nw.ok) return nw.err;
        if (!o.s) return { kind: 'text', value: s.s };
        if (args.length === 4) {
          const inst = num(3);
          if (!inst.ok || inst.n < 1) return inst.ok ? makeError(ERR.VALUE) : inst.err;
          const target = Math.trunc(inst.n);
          let count = 0;
          const res = s.s.replaceAll(o.s, (m) => (++count === target ? nw.s : m));
          return { kind: 'text', value: res };
        }
        return { kind: 'text', value: s.s.replaceAll(o.s, nw.s) };
      }
      case 'VALUE': { const r = num(0); return r.ok ? finiteNum(r.n) : r.err; }
      case 'REPT': {
        const s = txt(0), n = num(1);
        if (!s.ok) return s.err;
        if (!n.ok || n.n < 0 || n.n > 32767) return n.ok ? makeError(ERR.VALUE) : n.err;
        const k = Math.trunc(n.n);
        if (s.s.length * k > 32767) return makeError(ERR.VALUE);
        return { kind: 'text', value: s.s.repeat(k) };
      }
      case 'DATE': {
        const y = num(0), m = num(1), d = num(2);
        if (!y.ok) return y.err;
        if (!m.ok) return m.err;
        if (!d.ok) return d.err;
        const yr = Math.trunc(y.n);
        const s = ymdToSerial(yr >= 0 && yr < 1900 ? 1900 + yr : yr, Math.trunc(m.n), Math.trunc(d.n));
        return s === null ? makeError(ERR.NUM) : { kind: 'number', value: s };
      }
      case 'YEAR': case 'MONTH': case 'DAY': {
        const r = num(0);
        if (!r.ok) return r.err;
        const dt = serialToYmd(r.n);
        if (!dt) return makeError(ERR.NUM);
        return { kind: 'number', value: name === 'YEAR' ? dt.year : name === 'MONTH' ? dt.month : dt.day };
      }
      // ---------------------------------------------------------- S9-B 補齊的主力函式
      case 'MEDIAN': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        const nv = numericVals(res.vals);
        if (nv.err) return nv.err;
        const n = nv.nums.length;
        if (n === 0) return makeError(ERR.NUM);
        const s = [...nv.nums].sort((a, b) => a - b);
        const mid = Math.floor(n / 2);
        return finiteNum(n % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
      }
      case 'STDEV': case 'STDEV.S': case 'STDEVP': case 'STDEV.P':
      case 'VAR': case 'VAR.S': case 'VARP': case 'VAR.P': {
        const res = this.collectArgs(args, sheetIdx, origin, depth);
        if (res.err) return res.err;
        const nv = numericVals(res.vals);
        if (nv.err) return nv.err;
        const sample = !/P$/.test(name);
        const v = varianceOf(nv.nums, sample);
        if (isErrorVal(v)) return v;
        return /^STDEV/.test(name) ? finiteNum(Math.sqrt(v.value)) : v;
      }
      case 'LARGE': case 'SMALL': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const m = this.evalMatrix(args[0], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const nv = numericVals(m.vals);
        if (nv.err) return nv.err;
        const k = num(1);
        if (!k.ok) return k.err;
        const kk = Math.trunc(k.n);
        if (kk < 1 || kk > nv.nums.length) return makeError(ERR.NUM);
        const s = [...nv.nums].sort((a, b) => (name === 'LARGE' ? b - a : a - b));
        return finiteNum(s[kk - 1]);
      }
      case 'RANK': case 'RANK.EQ': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const x = num(0);
        if (!x.ok) return x.err;
        const m = this.evalMatrix(args[1], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const nv = numericVals(m.vals);
        if (nv.err) return nv.err;
        const desc = args.length === 3 ? num(2) : { ok: true, n: 0 };
        if (!desc.ok) return desc.err;
        // Excel 慣例：order 省略或 0 → 由大到小排（最大值 rank 1）；非 0 → 由小到大。
        const descending = desc.n === 0;
        let better = 0, equal = 0;
        for (const v of nv.nums) {
          if (v === x.n) equal++;
          else if (descending ? v > x.n : v < x.n) better++;
        }
        if (equal === 0) return makeError(ERR.NA);
        return { kind: 'number', value: better + 1 };
      }
      case 'TEXTJOIN': {
        if (args.length < 3) return makeError(ERR.VALUE);
        const d = txt(0);
        if (!d.ok) return d.err;
        const ie = toBool(ev(1));
        if (!ie.ok) return ie.err;
        const res = this.collectArgs(args.slice(2), sheetIdx, origin, depth);
        if (res.err) return res.err;
        const parts = [];
        for (const v of res.vals) {
          if (isErrorVal(v)) return v;
          const s = valToDisplay(v);
          if (ie.b && s === '') continue;
          parts.push(s);
        }
        return { kind: 'text', value: parts.join(d.s) };
      }
      case 'TEXT': {
        if (args.length !== 2) return makeError(ERR.VALUE);
        const v = ev(0);
        if (isErrorVal(v)) return v;
        const f = txt(1);
        if (!f.ok) return f.err;
        return { kind: 'text', value: applyTextFormat(v, f.s) };
      }
      case 'XLOOKUP': {
        if (args.length < 3 || args.length > 6) return makeError(ERR.VALUE);
        const needle = ev(0);
        if (isErrorVal(needle)) return needle;
        const lm = this.evalMatrix(args[1], sheetIdx, origin, depth);
        if (lm.err) return lm.err;
        const rm = this.evalMatrix(args[2], sheetIdx, origin, depth);
        if (rm.err) return rm.err;
        const mode = args.length >= 5 ? num(4) : { ok: true, n: 0 };
        if (!mode.ok) return mode.err;
        const sm = args.length >= 6 ? num(5) : { ok: true, n: 1 };
        if (!sm.ok) return sm.err;
        const mm = Math.trunc(mode.n);
        if (![-1, 0, 1, 2].includes(mm)) return makeError(ERR.VALUE);
        if (lm.rows !== 1 && lm.cols !== 1) return makeError(ERR.VALUE);
        const searchLast = Math.trunc(sm.n) === -1;
        const i = lookupIndexOf(needle, lm.vals, mm, searchLast);
        const notFound = args.length >= 4 && args[3].type !== 'emptyArg' ? ev(3) : null;
        if (i < 0) return notFound ?? makeError(ERR.NA);
        // 傳回範圍若是二維（rows>1 且 cols>1），Excel 會「溢出」成多個儲存格；本編輯器
        // 的求值模型是單值（無 spill 支援）。此時寧可誠實報錯，也不回一個「看起來對、
        // 其實只取了spill第一格」的錯值 —— 靜默錯值正是本輪卡片要消滅的那類缺陷。
        if (rm.rows > 1 && rm.cols > 1) return makeError(ERR.VALUE, 'spill-unsupported');
        if (rm.vals.length === 1) return rm.vals[0];
        if (rm.vals.length !== lm.vals.length) return makeError(ERR.VALUE, 'size-mismatch');
        return rm.vals[i];
      }
      case 'XMATCH': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const needle = ev(0);
        if (isErrorVal(needle)) return needle;
        const m = this.evalMatrix(args[1], sheetIdx, origin, depth);
        if (m.err) return m.err;
        const mode = args.length === 3 ? num(2) : { ok: true, n: 0 };
        if (!mode.ok) return mode.err;
        const mm = Math.trunc(mode.n);
        if (![-1, 0, 1, 2].includes(mm)) return makeError(ERR.VALUE);
        const i = lookupIndexOf(needle, m.vals, mm, false);
        return i < 0 ? makeError(ERR.NA) : { kind: 'number', value: i + 1 };
      }
      case 'TODAY': case 'NOW': {
        // 易變函式：值取自求值當下的系統時鐘。SheetEvaluator 每次 recalc() 重建、
        // 快取只在一次 recalc 內有效，故同一次重算中 TODAY() 恆定（與 Excel 行為一致），
        // 跨重算則跟隨時鐘前進。測試不得釘死確切數值，只能釘結構關係。
        const now = new Date();
        const serial = ymdToSerial(now.getFullYear(), now.getMonth() + 1, now.getDate());
        if (serial === null) return makeError(ERR.NUM);
        if (name === 'TODAY') return { kind: 'number', value: serial };
        const frac = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400;
        return finiteNum(serial + frac);
      }
      case 'NETWORKDAYS': {
        if (args.length < 2 || args.length > 4) return makeError(ERR.VALUE);
        const s = num(0), e = num(1);
        if (!s.ok) return s.err;
        if (!e.ok) return e.err;
        const sd = serialToUTC(s.n), ed = serialToUTC(e.n);
        if (!sd || !ed) return makeError(ERR.NUM);
        let weekendMask = '1111100';
        if (args.length >= 4) {
          const w = txt(3);
          if (!w.ok) return w.err;
          if (!/^[01]{7}$/.test(w.s)) return makeError(ERR.VALUE);
          weekendMask = w.s;
        }
        const hol = new Set();
        if (args.length >= 3 && args[2].type !== 'emptyArg') {
          const hm = this.evalMatrix(args[2], sheetIdx, origin, depth);
          if (hm.err) return hm.err;
          for (const v of hm.vals) {
            if (isErrorVal(v)) return v;
            if (v.kind === 'number') hol.add(Math.floor(v.value));
          }
        }
        const from = Math.min(Math.floor(s.n), Math.floor(e.n));
        const to = Math.max(Math.floor(s.n), Math.floor(e.n));
        const sign = s.n <= e.n ? 1 : -1;
        let cnt = 0;
        for (let ser = from; ser <= to; ser++) {
          const d = serialToUTC(ser);
          if (!d) return makeError(ERR.NUM);
          const dow = d.date.getUTCDay(); // 0=週日
          const idx = (dow + 6) % 7;      // 0=週一（Excel weekend 字串首位為週一）
          if (weekendMask[idx] !== '1') continue;
          if (hol.has(ser)) continue;
          cnt++;
        }
        return { kind: 'number', value: sign * cnt };
      }
      case 'YEARFRAC': {
        if (args.length < 2 || args.length > 3) return makeError(ERR.VALUE);
        const s = num(0), e = num(1);
        if (!s.ok) return s.err;
        if (!e.ok) return e.err;
        const sd = serialToUTC(s.n), ed = serialToUTC(e.n);
        if (!sd || !ed) return makeError(ERR.NUM);
        const b = args.length === 3 ? num(2) : { ok: true, n: 0 };
        if (!b.ok) return b.err;
        const basis = Math.trunc(b.n);
        if (![0, 1, 2, 3, 4].includes(basis)) return makeError(ERR.NUM);
        const dayNo = Math.round((ed.date.getTime() - sd.date.getTime()) / 86400000);
        const leap = (y) => ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365);
        // basis 0／4：以 30/360 日數除以 360（這是 30/360 的定義，不是 actual/days360；
        // 混用會讓「整半年」算成 1.0056 而不是 0.5 —— 金融上差異會被當成正常誤差，
        // 屬難察覺的錯值，故這裡對照 Excel 文件定義實作）。
        if (basis === 0) return finiteNum(days360US(sd, ed) / 360);
        if (basis === 4) return finiteNum(days360EU(sd, ed) / 360);
        if (basis === 2) return finiteNum(dayNo / 360);
        if (basis === 3) return finiteNum(dayNo / 365);
        // basis 1（actual/actual）：逐年切段、各段除以該年實際天數後相加
        // （閏年跨越因此正確；直接「平均兩年長度」會讓整年得 0.9986 而非 1）。
        const lo = dayNo >= 0 ? sd : ed;
        const hi = dayNo >= 0 ? ed : sd;
        let sum = 0;
        for (let y = lo.year; y <= hi.year; y++) {
          const yStart = new Date(Date.UTC(y, 0, 1));
          const yEnd = new Date(Date.UTC(y + 1, 0, 1));
          const from = Math.max(lo.date.getTime(), yStart.getTime());
          const to = Math.min(hi.date.getTime(), yEnd.getTime());
          if (to <= from) continue;
          sum += (to - from) / 86400000 / leap(y);
        }
        return finiteNum(dayNo >= 0 ? sum : -sum);
      }
      default:
        return makeError(ERR.NAME, `fn:${name}`);
    }
  }
}

export function parseRawLiteral(raw) {
  const s = String(raw);
  if (s === '') return { kind: 'empty' };
  const up = s.trim().toUpperCase();
  if (up === 'TRUE') return { kind: 'bool', value: true };
  if (up === 'FALSE') return { kind: 'bool', value: false };
  if (/^#[A-Z0-9/]+[!?]$/.test(up)) return makeError(up);
  // 百分比字面輸入（如 "15%" → 0.15）
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(s.trim())) {
    const n = Number(s.trim().slice(0, -1)) / 100;
    if (Number.isFinite(n)) return { kind: 'number', value: n };
  }
  const trimmed = s.trim();
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return { kind: 'number', value: n };
  }
  return { kind: 'text', value: s };
}
