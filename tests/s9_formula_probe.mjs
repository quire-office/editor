// S9-B 語義鎖探針：qsheet-formula.js 補齊的主力函式（MEDIAN/STDEV/VAR/LARGE/SMALL/
// RANK/TEXTJOIN/TEXT/XLOOKUP/XMATCH/TODAY/NOW/NETWORKDAYS/YEARFRAC）。
//
// 為什麼要有這支：這些函式過去根本不存在，公式寫下去得到 #NAME?。補進來之後真正的風險
// 不是「有沒有」而是「對不對」——統計族的 n-1、TEXT 的 m 月/分歧義、XLOOKUP 的未找到
// 回退值、NETWORKDAYS 的週末起點，每一個都錯得「看起來很合理」。所以斷言一律對照
// 獨立算得出的事實（手算期望值或同表既有函式互查），不對照自己的實作輸出。
//
// 鑑別力由 BUGGY 對照臂證明（scripts/qsheet_s1_selfcheck.mjs 會同時跑 FIXED 與 BUGGY）。
import { SheetEvaluator, ERR } from '../js/qsheet-formula.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcPath = process.env.S9_FORMULA_SRC || path.join(here, '..', 'js', 'qsheet-formula.js');

// 允許對照臂換源碼（BUGGY 臂把修復拔除後寫進暫存檔，指向這裡）。
const { SheetEvaluator: Eval } = await (async () => {
  if (srcPath.endsWith('qsheet-formula.js') && path.resolve(srcPath) === path.resolve(here, '..', 'js', 'qsheet-formula.js')) {
    return { SheetEvaluator };
  }
  const mod = await import(srcPath);
  return { SheetEvaluator: mod.SheetEvaluator };
})();

const BUGGY = !!process.env.S9_BUGGY_DIR;
let pass = 0, fail = 0;
const fails = [];
function eq(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++;
  else { fail++; fails.push(`${label}\n    期望=${JSON.stringify(want)} 實得=${JSON.stringify(got)}`); }
}
function ok(label, cond, detail = '') {
  if (cond) pass++;
  else { fail++; fails.push(`${label}${detail ? ` → ${detail}` : ''}`); }
}

const cells = (o) => new Map(Object.entries(o).map(([k, v]) => [k, { raw: String(v) }]));

// 一個活頁簿：A1:A6 數字、B 欄文字、C 欄混合，日期用 DATE() 現算避免寫死序號。
function makeSheets(extra = {}) {
  return [
    {
      name: 'S',
      cells: cells({
        '1,1': 2, '2,1': 4, '3,1': 6, '4,1': 8, '5,1': 10, '6,1': 12,
        '1,2': 'apple', '2,2': 'banana', '3,2': 'cherry', '4,2': 'date',
        '1,3': 'x', '2,3': 100, '3,3': 'y', '4,3': 200,
        '1,4': 1, '2,4': 1, '3,4': 2, '4,4': 2, '5,4': 3,
        ...extra,
      }),
      maxRow: 8, maxCol: 6,
    },
  ];
}
const ev = (f, extra) => {
  const e = new Eval(makeSheets(extra));
  const v = e.evalFormulaStr(0, f, [1, 1]);
  if (!v) return '<undefined>';
  if (v.kind === 'error') return v.value;
  if (v.kind === 'number') return Number(v.value.toFixed(10));
  if (v.kind === 'bool') return v.value;
  if (v.kind === 'empty') return '';
  return v.value;
};

// ---------------------------------------------------------------- 統計族
eq('MEDIAN 奇數個取中間', ev('=MEDIAN(A1:A5)'), 6);
eq('MEDIAN 偶數個取平均（不是取上中位）', ev('=MEDIAN(A1:A6)'), 7);
eq('MEDIAN 忽略範圍內文字（與 AVERAGE 同規矩）', ev('=MEDIAN(C1:C4)'), 150);
eq('MEDIAN 全空 → #NUM!（不是 0，0 會讓用戶以為資料是 0）', ev('=MEDIAN(B1:B4)'), ERR.NUM);
// STDEV 對照手算：2,4,6,8,10,12 → mean 7, SS=70, 樣本變異數 70/5=14, √14
eq('STDEV.S 用 n-1（母體 n 會得 4.83 而非 5.29）', ev('=STDEV(A1:A6)'), Number(Math.sqrt(14).toFixed(10)));
eq('STDEV.P 用 n', ev('=STDEVP(A1:A6)'), Number(Math.sqrt(70 / 6).toFixed(10)));
eq('STDEV 與 VAR 關係一致（STDEV = √VAR）', ev('=STDEV(A1:A6)^2/VAR(A1:A6)'), 1);
eq('樣本變異數僅 1 筆 → #DIV/0!（Excel 慣例，不是回 0）', ev('=STDEV(A1:A1)'), ERR.DIV0);
eq('VAR.S 別名與 VAR 同值', ev('=VAR.S(A1:A6)'), ev('=VAR(A1:A6)'));

// ---------------------------------------------------------------- 順序族
eq('LARGE(,1) 是最大', ev('=LARGE(A1:A6,1)'), 12);
eq('LARGE(,2) 是次大', ev('=LARGE(A1:A6,2)'), 10);
eq('SMALL(,1) 是最小（與 LARGE 方向相反）', ev('=SMALL(A1:A6,1)'), 2);
eq('SMALL(,3)', ev('=SMALL(A1:A6,3)'), 6);
eq('k 超過筆數 → #NUM!（不是回邊界值）', ev('=LARGE(A1:A6,7)'), ERR.NUM);
eq('k=0 → #NUM!', ev('=SMALL(A1:A6,0)'), ERR.NUM);
eq('RANK 預設由大到小：最大值 rank 1', ev('=RANK(12,A1:A6)'), 1);
eq('RANK 預設：最小值 rank 6', ev('=RANK(2,A1:A6)'), 6);
eq('RANK 第三參數非 0 → 由小到大（方向必須反轉）', ev('=RANK(12,A1:A6,1)'), 6);
eq('RANK 同值取相同名次（1,1,2,2,3 降冪：兩個 1 並列第 4）', ev('=RANK(2,D1:D5)'), 2);
eq('RANK 同值並列：升冪時兩個 1 並列第 1、兩個 2 並列第 3', ev('=RANK(2,D1:D5,1)'), 3);
eq('RANK 查不到的值 → #N/A（不是回 0）', ev('=RANK(99,A1:A6)'), ERR.NA);

// ---------------------------------------------------------------- 文字族
eq('TEXTJOIN 串接與分隔符', ev('=TEXTJOIN("-",TRUE,A1:A3)'), '2-4-6');
eq('TEXTJOIN ignore_empty=TRUE 跳過空格', ev('=TEXTJOIN("|",TRUE,A1,B1,"",C1)'), '2|apple|x');
eq('TEXTJOIN ignore_empty=FALSE 保留空格（行為必須可區分）', ev('=TEXTJOIN("|",FALSE,A1,B1,"",C1)'), '2|apple||x');
eq('TEXTJOIN 會展開範圍內所有格（不是只取第一格）', ev('=TEXTJOIN(",",TRUE,C1:C4)'), 'x,100,y,200');
eq('CONCAT 既有函式未被我改壞', ev('=CONCAT(A1,"-",A2)'), '2-4');
eq('TEXT 千分位 + 2 小數', ev('=TEXT(1234.567,"#,##0.00")'), '1,234.57');
eq('TEXT 無效位數補零（00007）', ev('=TEXT(7,"00000")'), '00007');
eq('TEXT 百分比格式', ev('=TEXT(0.156,"0.0%")'), '15.6%');
eq('TEXT 負數保留負號', ev('=TEXT(-1234.5,"#,##0.0")'), '-1,234.5');
eq('TEXT 日期 yyyy-mm-dd（序號 45000 = 2023-03-15）', ev('=TEXT(45000,"yyyy-mm-dd")'), '2023-03-15');
eq('TEXT 的 m 在 h 之後是「分鐘」不是「月」（最容易錯的歧義）', ev('=TEXT(45000.5,"yyyy-mm-dd hh:mm")'), '2023-03-15 12:00');
eq('TEXT 星期名 ddd', ev('=TEXT(45000,"ddd")'), 'Wed');
eq('TEXT 12 小時 AM/PM（正午 → PM，且標記不重複小時）', ev('=TEXT(45000.5,"h:mm AM/PM")'), '12:00 PM');
eq('TEXT 上午（09:30 → AM）', ev('=TEXT(45000.3958333333,"h:mm AM/PM")'), '9:30 AM');
eq('TEXT 文字輸入原樣回傳', ev('=TEXT("hi","0000")'), 'hi');
eq('TEXT 數字配 @ 回傳數值本身（不是把格式字串當答案）', ev('=TEXT(123,"@")'), '123');
eq('TEXT 數字配 General 同理', ev('=TEXT(123.5,"General")'), '123.5');
eq('TEXT 布林走 TRUE/FALSE（與 valToDisplay 同規矩）', ev('=TEXT(TRUE,"0")'), 'TRUE');

// ----------------------------------------------------------------  lookup 族
eq('XLOOKUP 精確相符傳回對應欄', ev('=XLOOKUP("banana",B1:B4,A1:A4)'), 4);
eq('XLOOKUP 找不到 → #N/A', ev('=XLOOKUP("kiwi",B1:B4,A1:A4)'), ERR.NA);
eq('XLOOKUP 第四參數是未找到回退值（不是 #N/A）', ev('=XLOOKUP("kiwi",B1:B4,A1:A4,"無此品項")'), '無此品項');
// mode 是第 5 個參數；若誤寫在第 4 位會被當成 if_not_found 而「僥倖變綠」，故這裡走正確位置。
eq('XLOOKUP 萬用字元模式（mode 2）', ev('=XLOOKUP("b*a",B1:B4,A1:A4,"",2)'), 4);
eq('XLOOKUP 比對欄與傳回欄筆數不同 → #VALUE!（拒答，不給看似對的錯值）',
  ev('=XLOOKUP("apple",B1:B4,A1:A6)'), ERR.VALUE);
eq('XMATCH 傳回 1 基位置', ev('=XMATCH("cherry",B1:B4)'), 3);
eq('XMATCH 找不到 → #N/A', ev('=XMATCH("kiwi",B1:B4)'), ERR.NA);
eq('XLOOKUP 可與既有 INDEX/MATCH 互查（同答案才是真對）',
  ev('=XLOOKUP("date",B1:B4,A1:A4)'), ev('=INDEX(A1:A4,MATCH("date",B1:B4,0))'));

// ---------------------------------------------------------------- 日期族
// TODAY/NOW 是易變函式：只釘結構關係，絕不釘死確切數值（會變成明天的假紅）。
{
  const t = ev('=TODAY()');
  const n = ev('=NOW()');
  ok('TODAY() 是整數序列號（無小數時間部分）', Number.isInteger(t), `TODAY=${t}`);
  ok('TODAY() 落在合理區間（2020-01-01 ~ 2100-01-01）', t >= 43831 && t <= 73050, `TODAY=${t}`);
  ok('NOW() ≥ TODAY()（同一天的時間部分非負）', n >= t && n - t < 1, `NOW=${n} TODAY=${t}`);
  ok('NOW() 的時間部分 < 1 天', n - t < 1, `差=${n - t}`);
  ok('TODAY 與 YEAR/MONTH/DAY 自洽（序列號確實對到今天）',
    ev('=DATE(YEAR(TODAY()),MONTH(TODAY()),DAY(TODAY()))') === t,
    `DATE(Y/M/D(TODAY))=${ev('=DATE(YEAR(TODAY()),MONTH(TODAY()),DAY(TODAY()))')} TODAY=${t}`);
}
// 2024-01-01 是星期一：該月 31 天扣掉 8 個週六日（6,7,13,14,20,21,27,28）= 23 個工作日。
eq('NETWORKDAYS 預設週末＝週六日（2024/1 應得 23 天）',
  ev('=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31))'), 23);
eq('NETWORKDAYS 扣掉一個假日（1/1 元旦 → 22 天）',
  ev('=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,31),DATE(2024,1,1))'), 22);
eq('NETWORKDAYS 自訂週末字串（只排週日上班 → 週一到週六都算）',
  ev('=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,7),,1111110)'), 6);
// 上條對「索引錯位」無鑑別力（整週對稱，任何單日休假都得 6）。以下用非對稱區間：
// Excel 的週末字串首位代表週一；「0111110」＝週一休、週二起上班 → 週一至週三得 2。
// 若索引少位移（把週日當成字串首位）會得 3，這條才會紅。
eq('NETWORKDAYS 週末字串首位＝週一（非對稱區間才驗得出索引錯位）',
  ev('=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,3),,"0111110")'), 2);
eq('NETWORKDAYS 預設週末字串在同一非對稱區間得 3（與上條形成方向對照）',
  ev('=NETWORKDAYS(DATE(2024,1,1),DATE(2024,1,3),,"1111100")'), 3);
eq('NETWORKDAYS 反向輸入得負數（區間方向有意義）',
  ev('=NETWORKDAYS(DATE(2024,1,31),DATE(2024,1,1))'), -23);
eq('YEARFRAC basis 0（30/360）：整半年 = 0.5',
  ev('=YEARFRAC(DATE(2023,1,1),DATE(2023,7,1),0)'), 0.5);
eq('YEARFRAC basis 1（actual/actual）：2023 全年 = 1',
  ev('=YEARFRAC(DATE(2023,1,1),DATE(2024,1,1),1)'), 1);
eq('YEARFRAC basis 3（365）：閏年 2024 全年 = 366/365',
  ev('=YEARFRAC(DATE(2024,1,1),DATE(2025,1,1),3)'), Number((366 / 365).toFixed(10)));
eq('YEARFRAC 非法 basis → #NUM!', ev('=YEARFRAC(DATE(2023,1,1),DATE(2023,7,1),9)'), ERR.NUM);

// ---------------------------------------------------------------- 錯誤冒泡與防回退
ok('既有函式未被新增 case 打斷：SUM/IF/VLOOKUP 仍對',
  ev('=SUM(A1:A6)') === 42 && ev('=IF(A1>5,"大","小")') === '小' && ev('=VLOOKUP(2,A1:B1,2,0)') === 'apple',
  `SUM=${ev('=SUM(A1:A6)')} IF=${ev('=IF(A1>5,"大","小")')} VL=${ev('=VLOOKUP(2,A1:B1,2,0)')}`);
ok('範圍內錯誤值必須冒泡，不被統計族吞成 0',
  ev('=MEDIAN(A1,A2,#N/A)') === ERR.NA, `實得=${ev('=MEDIAN(A1,A2,#N/A)')}`);
ok('未知函式仍誠實報 #NAME?（新增 case 不可吞掉所有名字）',
  ev('=TOTALLY_MADE_UP(1)') === ERR.NAME, `實得=${ev('=TOTALLY_MADE_UP(1)')}`);
{
  // 靜態鎖：這批函式名必須真的存在於 dispatch，且不得出現 notify 之類已知的殭屍呼叫。
  const src = readFileSync(srcPath, 'utf8');
  for (const fn of ['MEDIAN', 'STDEV.S', 'VAR', 'LARGE', 'SMALL', 'RANK', 'TEXTJOIN', 'TEXT', 'XLOOKUP', 'XMATCH', 'TODAY', 'NOW', 'NETWORKDAYS', 'YEARFRAC']) {
    ok(`dispatch 存在 case '${fn}'`, new RegExp(`case '${fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}':`).test(src));
  }
  ok('新增輔助未引入 notify 殭屍呼叫', !/this\.notify\s*\(/.test(src));
}

console.log(`\nS9-B 公式探針（${BUGGY ? 'BUGGY 對照臂' : 'FIXED 臂'}）：紅 ${fail} / 總 ${pass + fail}`);
if (fails.length) {
  for (const f of fails) console.log('  FAIL: ' + f);
  console.log('S9_B_FORMULA RED');
  process.exit(1);
}
console.log('S9_B_FORMULA GREEN');
