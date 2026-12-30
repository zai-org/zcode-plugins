"use strict";
 
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const readline = require("readline");
const { TextDecoder } = require("util");
const { parseThemeJson } = require("./theme-json.cjs");
var MAXR = 9007199254740990;
var MET = /^[a-z][A-Za-z0-9]{0,31}$/, DAY = /^\d{4}-\d{2}-\d{2}$/, SRC = /^[a-f0-9]{32}$/;
function createThemeStore({ root, contract, python = (process.platform === "win32" ? "python" : "python3"), clock = () => new Date() }) {
 if (typeof root !== "string" || !path.isAbsolute(root) || !contract) throw new TypeError("invalid store dependencies");
 const file = path.join(root, "theme-config.json"), statsFile = path.join(root, "theme-stats.json");
 var objArg = v => v !== null && typeof v === "object" && !Array.isArray(v);
 var has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
 var sha256 = b => crypto.createHash("sha256").update(b).digest("hex");
 var utf8 = b => new TextDecoder("utf-8", { fatal: true }).decode(b);
 var ymd = () => { const d = clock(); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-"); };
 var flat = v => Array.isArray(v) ? "[" + v.map(flat).join(",") + "]" : objArg(v) ? "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + flat(v[k])).join(",") + "}" : JSON.stringify(v);
 var bad = error => ({ ok: false, error }), err = error => Object.assign(bad(error), { revision: null });
 var conflict = doc => ({ ok: false, error: "revision_conflict", doc });
 var okDoc = cand => contract.validate(cand) ? { ok: true, doc: cand, changed: true } : bad("invalid_config");
 var metricsOk = v => objArg(v) && Object.keys(v).every(k => MET.test(k) && Number.isSafeInteger(v[k]) && v[k] >= 0);
 var deltaOk = d => objArg(d) && Object.keys(d).length >= 1 && Object.keys(d).length <= 16 && metricsOk(d);
  
 var statsOk = doc => !!doc && doc.schemaVersion === 1 && DAY.test(doc.day) && metricsOk(doc.today) && metricsOk(doc.total) && (doc.generation === undefined || Number.isSafeInteger(doc.generation) && doc.generation >= 0) && objArg(doc.sources) && Object.keys(doc.sources).length <= 128 && Object.entries(doc.sources).every(([k, s]) => SRC.test(k) && Number.isSafeInteger(s) && s > 0);
 

 function parseDocument(bytes) {
  if (bytes === null) return { ok: true, doc: contract.defaults() };
  let doc;
  try { doc = parseThemeJson(utf8(bytes)); }
  catch (e) { return { ok: false, error: "corrupt_config", corrupt: bytes }; }
  if (doc && has(doc, "schemaVersion") && doc.schemaVersion !== 2) return bad("unsupported_schema");
  return contract.validate(doc) ? { ok: true, doc } : { ok: false, error: "corrupt_config", corrupt: bytes };
 }
  
 function safeRead(p) {
  let fd;
  try {
   const ri = fs.lstatSync(root);
   if (!ri.isDirectory() || process.platform !== "win32" && (ri.uid !== process.getuid() || (ri.mode & 0o077) !== 0)) return { error: "io_error" }; 
   const before = fs.lstatSync(p);
   if (!before.isFile()) return { error: "io_error" };
   fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
   const st = fs.fstatSync(fd);
   if (!st.isFile() || st.dev !== before.dev || st.ino !== before.ino || st.size > 65536) return { error: "corrupt_config" };
   const buf = Buffer.allocUnsafe(65537);
   return { data: buf.subarray(0, fs.readSync(fd, buf, 0, 65537, null)) };
  } catch (e) { return { error: "io_error", enoent: !!(e && e.code === "ENOENT") }; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
 }
 function read() {
  const r = safeRead(file);
  if (r.data) return parseDocument(r.data);
  if (r.enoent) return { ok: true, doc: contract.defaults() };
  return bad(r.error);
 }
 function backup(r) {
  if (!Buffer.isBuffer(r.corrupt)) return;
  try { fs.writeFileSync(file + ".corrupt-" + sha256(r.corrupt), r.corrupt, { mode: 0o600, flag: "wx" }); }
  catch (e) { if (!e || e.code !== "EEXIST") throw e; }
 }
 function get() {
  const r = read();
  if (r.corrupt !== undefined) { try { backup(r); } catch (e) {   } delete r.corrupt; }
  if (!r.ok) r.revision = null;
  return r;
 }
 





 function settingsPass(doc, schemas) {
  let changed = false;
  const failed = [], incompatible = [], settings = Object.assign({}, doc.settings);
  for (const key of Object.keys(settings)) {
   const schema = schemas[key];
   if (!objArg(schema)) continue;
   const r = contract.migrateSettings(schema, settings[key]);
   if (!r.ok) { failed.push(key); continue; }
   if (r.changed) { settings[key] = r.value; changed = true; }
   else if (r.incompatible) incompatible.push(key);
  }
  return { changed, failed, incompatible, settings };
 }
 function get(schemas) {
  const r = read();
  if (r.corrupt !== undefined) { try { backup(r); } catch (e) {   } delete r.corrupt; }
  if (!r.ok) { r.revision = null; return r; }
  if (!objArg(schemas)) return r;
  const pass = settingsPass(r.doc, schemas);
  if (pass.failed.length) return err("corrupt_config");
  if (pass.incompatible.length) r.incompatible = pass.incompatible;
  if (!pass.changed) return r;
  const next = Object.assign({}, r.doc, { settings: pass.settings });
  if (next.revision >= MAXR) return err("invalid_config");
  next.revision++;    
  return contract.validate(next) ? { ok: true, doc: next, migrated: true } : err("corrupt_config");
 }
 

 function migrate(schemas) {
  if (!objArg(schemas)) return Promise.resolve({ ok: true, changed: false });
  return transaction("config", b => {
   const cur = b === null ? { ok: true, doc: contract.defaults() } : parseDocument(b);
   if (!cur.ok) return { ok: false, error: cur.error || "corrupt_config" };    
   const pass = settingsPass(cur.doc, schemas);
   if (pass.failed.length) return { ok: false, error: "corrupt_config" };
   if (!pass.changed) return { ok: true, changed: false, doc: cur.doc };
   const next = Object.assign({}, cur.doc, { settings: pass.settings });
   if (next.revision >= MAXR) return { ok: false, error: "invalid_config" };
   next.revision++;
   return contract.validate(next) ? { ok: true, changed: true, doc: next } : { ok: false, error: "corrupt_config" };
  });
 }
 function roundTrip(request, vfn) {
  if (!vfn(request)) return null;
  try { request = parseThemeJson(JSON.stringify(request)); } catch (e) { return null; }
  return vfn(request) ? request : null;
 }
 function parsed(c) { if (c.ok) return c; backup(c); return bad(c.error); }
  
 var guarded = step => (cur, request) => cur.ok ? (cur.doc.revision === request.expectedRevision ? step(cur.doc, request) : conflict(cur.doc)) : cur;
 var configTx = (vfn, step, request) => {
  request = roundTrip(request, vfn);
  return request ? transaction("config", b => step(parsed(parseDocument(b)), request)) : err("invalid_config");
 };
 function apply(request, options) {
  const schemas = options && objArg(options.schemas) ? options.schemas : {};
  return configTx(q => contract.validateApply(q), guarded((doc, request) => {
   const cand = contract.applyDoc(doc, request, schemas);
   if (!cand) return bad("invalid_config");
   if (flat(cand) === flat(doc)) return { ok: true, doc, changed: false };
   if (cand.revision >= MAXR) return bad("invalid_config");
   cand.revision++;  
   return okDoc(cand);
  }), request);
 }
 function commit(request) {
  return configTx(q => contract.validateCommit(q), guarded((doc, request) => {
   if (doc.lock !== null && doc.lock.digest === request.lock.digest) return { ok: true, doc, changed: false };
   const cand = contract.commitDoc(doc, request.themeId, request.lock, request.settings);
   return cand ? okDoc(cand) : bad("invalid_config");
  }), request);
 }
 function rollback(request) {
  return configTx(q => contract.validateRollback(q), guarded((doc, request) => {
   const cand = contract.rollbackDoc(doc);
   if (!cand) return bad("no_previous");
   if (cand.revision >= MAXR) return bad("invalid_config");
   cand.revision++;
   return okDoc(cand);
  }), request);
 }
 

 function prunePrevious(request) {
 return configTx(q => contract.validatePrune(q), guarded((doc, request) => {
 const cand = contract.prunePreviousDoc(doc, request.themeId);
 if (!cand) return { ok: true, changed: false, doc };
 if (cand.revision >= MAXR) return bad("invalid_config");
 cand.revision++;
 return okDoc(cand);
 }), request);
 }
 function reset(request) {
  if (!request || typeof request !== "object" || Array.isArray(request) || Object.keys(request).length !== 1 || request.confirmed !== true) return err("invalid_request");
  return transaction("reset", bytes => {
   if (bytes !== null) {  
    try { fs.writeFileSync(file + ".unsupported-" + sha256(bytes), bytes, { mode: 0o600, flag: "wx" }); } catch (e) {   }
   }
   var revision = 1;
   if (bytes !== null) {
    try { const old = parseThemeJson(utf8(bytes)); if (old && Number.isSafeInteger(old.revision) && old.revision >= 0 && old.revision < MAXR) revision = old.revision + 1; } catch (e) {   }
   }
   const fresh = contract.defaults();
   fresh.revision = revision;
   return contract.validate(fresh) ? { ok: true, doc: fresh, changed: true } : bad("invalid_config");
  });
 }
 async function transaction(kind, update) {
  let child, timer, closed;
  try {
   const resolved = typeof python === "function" ? python() : { exe: python, pre: [] };
   if (!resolved || typeof resolved.exe !== "string" || !Array.isArray(resolved.pre)) return bad("unavailable");
   child = spawn(resolved.exe, resolved.pre.concat(["-B", path.join(__dirname, "theme-store-worker.py"), root, kind]), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); 
   closed = new Promise(resolve => child.once("close", resolve));
   child.on("error", () => {});
   child.stdin.on("error", () => {});
   timer = setTimeout(() => child.kill("SIGKILL"), 5000);
   const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
   const first = await lines.next();
   if (first.done) return bad("io_error");
   const snapshot = JSON.parse(first.value);
   if (!has(snapshot, "data") || !(snapshot.data === null || typeof snapshot.data === "string")) return bad("io_error");
   const result = update(snapshot.data === null ? null : Buffer.from(snapshot.data, "base64"));
   if (!result.ok || !result.changed) return result;
   child.stdin.write(JSON.stringify({ action: "write", text: JSON.stringify(result.doc) + "\n" }) + "\n");
   const reply = await lines.next();
   if (reply.done) return bad("io_error");
   const outcome = JSON.parse(reply.value);
   return outcome.ok ? result : bad(outcome.error || "io_error");
  } catch (e) { return bad("io_error"); }
  finally { if (child) child.stdin.end(); if (closed) await closed; if (timer) clearTimeout(timer); }
 }
 function readStatsDoc() {
  const r = safeRead(statsFile);
  if (!r.data) return null;
  try { const doc = parseThemeJson(utf8(r.data)); return statsOk(doc) ? doc : null; } catch (e) { return null; }
 }
 var view = doc => ({ ok: true, changed: false, day: doc.day, today: doc.today, total: doc.total, generation: doc.generation || 0 });
 async function stats(batch = null, clear = false) {
  if (batch !== null) {
   if (!batch || typeof batch.source !== "string" || !SRC.test(batch.source) || !Number.isSafeInteger(batch.seq) || batch.seq < 1 || !deltaOk(batch.delta) || batch.day !== undefined && (typeof batch.day !== "string" || !DAY.test(batch.day))) return bad("invalid_batch");
   const g = batch.generation === undefined ? 0 : batch.generation;
   if (!Number.isSafeInteger(g) || g < 0) return bad("invalid_batch");
   batch = { source: batch.source, seq: batch.seq, day: batch.day, generation: g, delta: { ...batch.delta } };
  }
   
  const snap = readStatsDoc();
  if (snap) {
   const day = ymd();
   if (batch === null && clear === false) { if (day <= snap.day) return view(snap); }
   else if (batch !== null && clear === false && day <= snap.day) {
    if (batch.seq <= (snap.sources[batch.source] || 0)) return view(snap);
    if (!snap.sources[batch.source] && batch.generation !== (snap.generation || 0)) return bad("expired_source");
   }
  }
  const result = await transaction("stats", bytes => {
   const day = ymd();
   let doc = null;
   try { doc = bytes === null ? {} : parseThemeJson(utf8(bytes)); } catch (e) {   }
    
   if (!statsOk(doc)) doc = { schemaVersion: 1, day, today: {}, total: {}, sources: {} };
   var rolled = false;
   if (day > doc.day) { doc.day = day; doc.today = {}; rolled = true; }
   if (clear === true && batch === null) {  
    doc.today = {}; doc.total = {}; doc.day = day; doc.sources = {};
    doc.generation = (doc.generation || 0) + 1;
    return Number.isSafeInteger(doc.generation) ? { ok: true, changed: true, doc } : bad("stats_overflow");
   }
   if (!batch || batch.seq <= (doc.sources[batch.source] || 0)) return { ok: true, changed: rolled, doc };  
   if (!doc.sources[batch.source] && batch.generation !== (doc.generation || 0)) return bad("expired_source");
   if (batch.seq !== (doc.sources[batch.source] || 0) + 1) return bad("sequence_gap");
   if (!doc.sources[batch.source] && Object.keys(doc.sources).length >= 128) {  
    doc.generation = (doc.generation || 0) + 1;
    if (!Number.isSafeInteger(doc.generation)) return bad("stats_overflow");
    delete doc.sources[Object.keys(doc.sources)[0]];
   }
   for (const k of Object.keys(batch.delta)) {
    doc.total[k] = (doc.total[k] || 0) + batch.delta[k];
    if ((batch.day || day) === doc.day) doc.today[k] = (doc.today[k] || 0) + batch.delta[k];
   }
   if (!metricsOk(doc.total) || !metricsOk(doc.today)) return bad("stats_overflow");
   delete doc.sources[batch.source];
   doc.sources[batch.source] = batch.seq;
   return { ok: true, changed: true, doc };
  });
  if (!result.ok) return result;
  const { day, today, total, generation } = result.doc;
  return { ok: true, changed: result.changed, day, today, total, generation: generation || 0 };
 }
 return { get, migrate, apply, commit, rollback, prunePrevious, reset, stats };
}
module.exports = { createThemeStore };
