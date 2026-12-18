"use strict";
 
function parseThemeJson(text, maxBytes = 65536) {
 if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > maxBytes) throw new SyntaxError("json");
 const result = JSON.parse(text);
 let pos = 0;
 const ws = () => { while (/[\x20\x09\x0a\x0d]/.test(text[pos] || "\0")) pos++; };
 const str = () => { const s = pos++; while (pos < text.length) { const c = text[pos++]; if (c === "\\") pos++; else if (c === "\"") return JSON.parse(text.slice(s, pos)); } throw new SyntaxError("str"); };
 const val = d => {
  if (d > 64) throw new SyntaxError("d");
  ws();
  if (text[pos] === "{") {
   pos++; ws(); const seen = new Set();
   if (text[pos] === "}") { pos++; return; }
   for (;;) { ws(); const k = str(); if (seen.has(k) || k === "__proto__" || k === "constructor" || k === "prototype") throw new SyntaxError("key"); seen.add(k); ws(); pos++; val(d + 1); ws(); if (text[pos++] === "}") return; }
  }
  if (text[pos] === "[") { pos++; ws(); if (text[pos] === "]") { pos++; return; } for (;;) { val(d + 1); ws(); if (text[pos++] === "]") return; } }
  if (text[pos] === "\"") { str(); return; }
  const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(pos));
  if (!m) throw new SyntaxError("val");
  if (m[0] !== "true" && m[0] !== "false" && m[0] !== "null" && !Number.isFinite(Number(m[0]))) throw new SyntaxError("num");
  pos += m[0].length;
 };
 val(0); ws();
 if (pos !== text.length) throw new SyntaxError("tail");
 return result;
}
module.exports = { parseThemeJson };
