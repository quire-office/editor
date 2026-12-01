// PM 語料實測：外部包 doc-formats.js 對真實 .doc 語料＋RTF/MD/HTML/TXT 宣稱覆核
import fs from "node:fs";
import path from "node:path";
import * as df from "../js/doc-formats.js";

const CORPUS = "/home/jerry/projects/quire/corpus-doc/lo_out";
const docs = fs.readdirSync(CORPUS).filter((f) => f.endsWith(".doc")).map((f) => path.join(CORPUS, f));

let ok = 0, refused = 0, crashed = 0, empty = 0;
const notes = [];
for (const f of docs) {
  const bytes = new Uint8Array(fs.readFileSync(f));
  try {
    const paras = df.parseLegacyDocToParagraphs(bytes);
    const joined = (paras || []).join("").trim();
    if (!joined) { empty++; notes.push(`EMPTY ${path.basename(f)}`); }
    else { ok++; }
  } catch (e) {
    const m = String(e.message || e);
    if (m.includes("加密")) { refused++; }
    else { crashed++; notes.push(`CRASH ${path.basename(f)}: ${m.slice(0, 90)}`); }
  }
}
console.log(`.doc 語料 ${docs.length} 份：解析出文 ${ok}｜誠實拒加密 ${refused}｜空文 ${empty}｜非預期崩潰 ${crashed}`);
notes.slice(0, 12).forEach((n) => console.log("  " + n));

// RTF \uN CJK 往返
const rtf = "{\\rtf1\\ansi{\\fonttbl{\\f0 Nil;}}\\pard \\u34013?\\u25991?\\u26742? \\par second line\\par}";
const rp = df.parseRtfToParagraphs(rtf);
console.log("RTF CJK:", JSON.stringify(rp));

// TXT BOM
const bom16 = new Uint8Array([0xff, 0xfe, 0x48, 0, 0x69, 0]);
console.log("TXT UTF16LE BOM:", JSON.stringify(df.parseTxtToParagraphs(bom16)));

// MD
console.log("MD:", JSON.stringify(df.parseMarkdownToParagraphs("# 標題\n\n內文 **粗**\n- 項一\n- 項二")));

// HTML（含 XSS 面_probe）
const xss = "<h1>H</h1><p>hi</p><img src=x onerror=alert(1)><script>alert(2)</script>";
const hp = df.parseHtmlToParagraphs(xss);
console.log("HTML paras:", JSON.stringify(hp));
const docx = df.convertToDocxBytes(new TextEncoder().encode(xss), "x.html");
// 從回產 docx 搜 script/onerror 痕跡
const s = Buffer.from(docx).toString("latin1");
console.log("HTML→docx 含 script 痕跡:", s.includes("script") || s.includes("onerror") ? "YES(須查)" : "no");

// RTF 匯出含 CJK（\uN signed）
const enc = df.exportWordToRtf(["中文第一段", "English 2"]);
const back = new TextDecoder("utf-8").decode(enc);
console.log("RTF export head:", back.slice(0, 130));

// convertToDocxBytes：.doc 語料第一份全鏈路
const first = docs.find((f) => {
  try { return df.parseLegacyDocToParagraphs(new Uint8Array(fs.readFileSync(f))).join("").trim(); } catch { return false; }
});
if (first) {
  const conv = df.convertToDocxBytes(new Uint8Array(fs.readFileSync(first)), path.basename(first));
  console.log(`.doc→docx 全鏈路: ${path.basename(first)} → ${conv.length} bytes（ZIP 頭=${conv[0] === 0x50 && conv[1] === 0x4b ? "PK ok" : "BAD"}`);
}
