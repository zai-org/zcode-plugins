"use strict";




 const { scope, deps: { themeStore, themeContract, themeTrust, assetsRoot, parseThemeJson, deliverPluginRequest, broadcastTheme, themeExec, pushThemeEvent, onWebContentsGone, transport, themeTakeRequests },
 LOG, fs, path, crypto, zlib, https, setTimeout, clearTimeout, opTimeout } = __zusageBind(module);
 module.exports = { id: "theme", abi: 1, dependencies: [], stateVersion: 1,
 create() {
 const TC = themeContract;
 const CAT_MAX = 262144, LOCK_MAX = 65536, PKG_MAX = 8 * 1024 * 1024;
 const BOOT_MS = 8000, CONN_MS = 30000, TOTAL_MS = 60000, RETRY = [1000, 3000], HOPS = 3, PUSH_MS = 100, KEEP_MS = 60000, STAGE_AGE = 3600e3, UA = "zusage-theme/2", DRAIN_MS = 500;
 const HEX = /^[0-9a-f]{64}$/, ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, TID = /^(?!builtin\.)[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, VER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, MET = /^[a-z][A-Za-z0-9]{0,31}$/, ASSET = /^([0-9a-f]{64})\.(br|gz)$/;
 const ops = new Map(), flights = new Map(), tTok = new Map(), loaded = new Map();
 
 let synced = false, syncTried = false;
 const now = () => Date.now(), clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v))), fail = (error, x) => Object.assign({ ok: false, error }, x || {});
 const err = (c, m) => Object.assign(new Error(m || c), { code: c }), sha = (b) => crypto.createHash("sha256").update(b).digest("hex"), rid = (n) => crypto.randomBytes(n).toString("hex");
 

 const corrupt = () => err("integrity_failed"), live = (op) => { if (op.cx) throw err("cancelled"); }, step = (op) => progress(op, null, true), keyOf = (p) => p.id + "@" + p.version, cbOf = (byKey, p) => (byKey.get(keyOf(p)) || { compressedBytes: 0 }).compressedBytes, isInt = Number.isSafeInteger;
 const str = (v) => typeof v === "string", plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
 let draining = false;   
 const delay = (ms) => draining ? Promise.resolve() : new Promise((r) => { opTimeout(() => r(), ms); });
 const xk = (o, k) => plain(o) && Object.keys(o).length === k.length && k.every((x) => Object.prototype.hasOwnProperty.call(o, x));
 const tidOk = (v) => str(v) && v.length <= 64 && TID.test(v);
 const pkOk = (v) => { if (typeof v !== "string" || v.length > 160) return false; const a = v.lastIndexOf("@"); return a > 0 && a < v.length - 1 && ID.test(v.slice(0, a)) && VER.test(v.slice(a + 1)); };
 const newer = (a, b) => { const p = (v) => (VER.test(String(v)) ? String(v).split(".").map(Number) : null), x = p(a), y = p(b); return !!x && !!y && (x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2]); };
 const oP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad object digest"); return path.join(assetsRoot, "objects", d); };
 const lP = (d) => { if (!HEX.test(d)) throw err("io_error", "bad lock digest"); return path.join(assetsRoot, "locks", d + ".json"); };
 const eP = (n) => { if (!isInt(n) || n < 1) throw err("io_error", "bad sequence"); return path.join(assetsRoot, "catalog", n + ".json"); };
 const stg = () => path.join(assetsRoot, "staging");
 const fsErr = (e) => (e && e.code === "ENOSPC" ? "no_space" : e && (e.code === "EBUSY" || e.code === "ETXTBSY") ? "file_in_use" : "io_error"), delErr = (e) => (e && (e.code === "EBUSY" || e.code === "ETXTBSY" || e.code === "EPERM" || e.code === "EACCES") ? "file_in_use" : fsErr(e));   
 const wAtom = (abs, data) => { 


 const t = abs + ".tmp-" + rid(6); try { fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 448 }); fs.writeFileSync(t, data, { mode: 384 }); fs.renameSync(t, abs); } catch (e) { try { fs.unlinkSync(t); } catch (e2) {} throw e; } };
 const trustOk = () => !!(themeTrust && themeTrust.configured === true && plain(themeTrust.trust));
 const pUrl = (url) => { 
 const m = /^https:\/\/([^/?#]+)(?:[/?#]|$)/.exec(String(url || ""));
 if (!m || m[1].indexOf("@") >= 0 || m[1].charAt(0) === "[") return null;
 const i = m[1].lastIndexOf(":"), host = i < 0 ? m[1] : m[1].slice(0, i), ps = i < 0 ? "" : m[1].slice(i + 1);
 if (!/^[A-Za-z0-9.-]{1,255}$/.test(host)) return null;
 const port = ps === "" ? 443 : Number(ps);
 return isInt(port) && port > 0 && port < 65536 ? { host, port } : null;
 };
 function srcs() {
 const t = trustOk() ? themeTrust.trust : null, out = [];
 if (t && Array.isArray(t.sources)) for (const s of t.sources) {
 if (!plain(s) || typeof s.catalog !== "string" || typeof s.objects !== "string") continue;
 const c = pUrl(s.catalog);
 if (!c) continue;
 out.push({ cu: s.catalog.split("<channel>").join(String(t.channel || "stable")), ou: s.objects,
 hs: [c.host].concat(Array.isArray(s.redirectHosts) ? s.redirectHosts.filter((h) => /^[A-Za-z0-9.-]{1,255}$/.test(h)) : []), port: c.port });
 }
 return out;
 }
 const objUrl = (s, a) => { if (!ASSET.test(a)) throw bad(); const b = s.ou; return b.indexOf("<assetName>") >= 0 ? b.split("<assetName>").join(a) : b.endsWith("/") ? b + a : b + "/" + a; };
 const hopOk = (url, s) => { const g = pUrl(url); return !g || g.port !== s.port || s.hs.indexOf(g.host) < 0 ? err("unsafe_redirect") : null; }; 
 const redir = (loc, base) => { if (typeof loc !== "string" || loc.length > 2048) return null; if (loc.indexOf("https://") === 0) return loc; const b = pUrl(base); return !b || loc.indexOf("/") !== 0 ? null : "https://" + b.host + (b.port === 443 ? "" : ":" + b.port) + loc; };
 const bad = () => { throw err("catalog_invalid"); };
 const catJson = (raw) => parseThemeJson(raw.toString("utf8"), CAT_MAX);
 const catJsonOf = (raw) => { try { return catJson(raw); } catch (e) { return null; } };
 function vCat(cat, t) {
 if (!xk(cat, ["schema", "channel", "sequence", "issuedAt", "expiresAt", "themes", "packages"])) bad();
 if (cat.schema !== 1 || cat.channel !== t.channel || !isInt(cat.sequence) || cat.sequence < 1) bad();
 const future = iso(now() + 3e5);
 if (typeof cat.issuedAt !== "string" || typeof cat.expiresAt !== "string" || !ISO.test(cat.issuedAt) || !ISO.test(cat.expiresAt) || !(cat.expiresAt > cat.issuedAt) || cat.issuedAt > future) bad();
 if (!Array.isArray(cat.packages) || !Array.isArray(cat.themes)) bad();
 const te = new Map(), byKey = new Map(), seenT = new Set(), seenK = new Set(), seenA = new Set();
 for (const p of cat.packages) {
 if (!xk(p, ["id", "version", "hostApi", "deps", "format", "compression", "assetName", "compressedBytes", "compressedSha256", "rawBytes", "rawSha256"])) bad();
 const key = keyOf(p), am = ASSET.exec(String(p.assetName));
 if (!ID.test(p.id) || !VER.test(p.version) || seenK.has(key)) bad();
 seenK.add(key);
 if (!Array.isArray(p.deps) || p.deps.length > 64 || new Set(p.deps).size !== p.deps.length || !p.deps.every(pkOk)) bad();
 if (!am || am[1] !== p.rawSha256 || am[2] !== (p.compression === "br" ? "br" : "gz") || seenA.has(p.assetName)) bad();
 seenA.add(p.assetName);
 if (!HEX.test(p.rawSha256) || !HEX.test(p.compressedSha256)) bad();
 if (!isInt(p.rawBytes) || p.rawBytes < 1 || !isInt(p.compressedBytes) || p.compressedBytes < 1 || p.rawBytes > PKG_MAX || p.compressedBytes > PKG_MAX) bad();
 const fmtBad = p.format !== "iife-factory" || (p.compression !== "br" && p.compression !== "gzip"), apiBad = p.hostApi !== 1; 
 if (fmtBad || apiBad) for (const th of cat.themes) if (plain(th) && Array.isArray(th.packages) && th.packages.indexOf(key) >= 0) te.set(th.id, fmtBad ? "unsupported_format" : "unsupported_host_api");
 byKey.set(key, p);
 }
 const inst = new Set();
 for (const th of cat.themes) {
 if (!xk(th, ["id", "version", "hostApi", "entry", "packages", "name", "rawBytes", "compressedBytes"])) bad();
 if (!tidOk(th.id) || !VER.test(th.version) || seenT.has(th.id)) bad();
 seenT.add(th.id);
 if (!plain(th.name) || typeof th.name.zh !== "string" || typeof th.name.en !== "string" || Object.keys(th.name).length > 4) bad();
 if (!isInt(th.rawBytes) || th.rawBytes < 0 || !isInt(th.compressedBytes) || th.compressedBytes < 0) bad();
 if (!pkOk(th.entry) || !Array.isArray(th.packages) || new Set(th.packages).size !== th.packages.length || !th.packages.every(pkOk)) bad();
 if (th.hostApi !== 1) { te.set(th.id, "unsupported_host_api"); continue; }
 if (te.has(th.id)) continue;
 const st = new Map(), cl = [], ids = new Set();
 const visit = (k) => {
 if (st.get(k) === 1 || !byKey.has(k)) bad();
 if (st.get(k) === 2) return;
 st.set(k, 1);
 const id = k.slice(0, k.lastIndexOf("@"));
 if (ids.has(id)) bad();
 ids.add(id);
 for (const d of byKey.get(k).deps) visit(d);
 st.set(k, 2);
 cl.push(k);
 };
 visit(th.entry);
 if (th.packages.indexOf(th.entry) < 0) bad();
 const cs = new Set(cl);
 if (cs.size !== th.packages.length || !th.packages.every((k) => cs.has(k))) bad();
 inst.add(th.id);
 }
 return { byKey, inst, te };
 }
 const ls = (sub) => { try { return fs.readdirSync(path.join(assetsRoot, sub)); } catch (e) { return []; } };
 const cats = () => {
 const names = ls("catalog");
 const out = [];
 for (const name of names) {
 const m = /^([0-9]{1,9})\.json$/.exec(name);
 if (!m) continue;
 try {
 const bytes = fs.readFileSync(path.join(assetsRoot, "catalog", name)), cat = catJsonOf(bytes);
 if (cat && cat.sequence === Number(m[1]) && vCatOk(cat)) out.push({ sequence: Number(m[1]), digest: sha(bytes), bytes, cat });
 } catch (e) {}
 }
 return out.sort((a, b) => a.sequence - b.sequence);
 };
 const topCat = () => { const h = cats(); return h.length ? h[h.length - 1] : null; };
 



 const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z"), catExpired = (cat) => cat.expiresAt < iso(now());
 

 const vCatOk = (cat) => { try { vCat(cat, trustOk() ? themeTrust.trust : { channel: cat.channel }); return true; } catch (e) { return false; } };
 




 const lockJson = (raw) => parseThemeJson(raw.toString("utf8"), LOCK_MAX), parseLock = (raw) => { try { const lock = lockJson(raw); return plain(lock) && TC.validateLock(lock) ? lock : null; } catch (e) { return null; } };
 function readLock(name) {
 try {
 const abs = path.join(assetsRoot, "locks", name), lst = fs.lstatSync(abs);
 if (!lst.isFile() || lst.isSymbolicLink() || lst.size > LOCK_MAX) return null;
 const lock = parseLock(fs.readFileSync(abs));
 return lock && lock.digest === name.slice(0, -5) ? lock : null;
 } catch (e) { return null; }
 }
  
 function restoreLock(lock) {
 if (!TC.validateLock(lock)) return null;
 try { wAtom(lP(lock.digest), JSON.stringify(lock)); } catch (e) { return null; }
 schKey = null;
 return readLock(lock.digest + ".json");
 }
 function trustedLocks() {
 const out = [], got = rawDoc();
 if (got.ok) { out.push(got.doc.lock); out.push(got.doc.previous); }
 loaded.forEach((l) => out.push(l));
 ops.forEach((o) => out.push(o.lock));
 return out;
 }
 let lockRepairs = 0;   
 




 let docOk;   
 const badTried = new Map();
 function scanLocks() {
 const out = [], bad = [];
 lockRepairs = 0;
  
 let srcSig = null;
 const sourceSig = () => {
 if (srcSig === null) srcSig = String(docOk) + "|" + ls("catalog").sort().map((name) => { try { const l = fs.lstatSync(path.join(assetsRoot, "catalog", name)); return name + "@" + l.size + ":" + l.mtimeMs; } catch (e) { return name + "@-"; } }).join(",");
 return srcSig;
 };
 let scanCats = null;   
 const repaired = () => { schKey = null; };   
 const triedKey = (abs, name) => { try { const l = fs.lstatSync(abs); return name + ":" + l.size + ":" + l.mtimeMs; } catch (e) { return name + "::"; } };
 for (const name of ls("locks")) {
 if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
 const digest = name.slice(0, -5), abs = path.join(assetsRoot, "locks", name);
 let raw = null, lock = null, fixed = null;
 try { const lst = fs.lstatSync(abs); if (lst.isFile() && !lst.isSymbolicLink() && lst.size <= LOCK_MAX) raw = fs.readFileSync(abs); } catch (e) {}
 if (raw !== null) lock = parseLock(raw);
 if (lock && lock.digest === digest) { out.push(lock); continue; }
 if (lock) {   
 try { lockRepairs++; if (readLock(lock.digest + ".json")) fs.unlinkSync(abs); else fs.renameSync(abs, lP(lock.digest)); fixed = readLock(lock.digest + ".json"); repaired(); } catch (e) {}   
 if (fixed) { const i = bad.findIndex((b) => b.digest === lock.digest); if (i >= 0) bad.splice(i, 1); }   
 } else if (!(raw === null || badTried.has(triedKey(abs, name) + "|" + sourceSig()))) {   
 let cand = trustedLocks().find((l) => l && l.digest === digest) || null;
 if (!cand) { if (!scanCats) scanCats = cats(); for (const c of scanCats) { for (const th of Array.isArray(c.cat.themes) ? c.cat.themes : []) { if (!plain(th)) continue; try { const l = mkLock(c.cat, c.bytes, th); if (l.digest === digest) { cand = l; break; } } catch (e) {} } if (cand) break; } }   
 if (cand) { fixed = restoreLock(cand); if (fixed) { lockRepairs++; repaired(); } }
 if (!fixed) { srcSig = null; badTried.set(triedKey(abs, name) + "|" + sourceSig(), true); }   
 }
 if (fixed) out.push(fixed);
 else bad.push({ name, digest, keep: raw ? raw.toString("latin1").match(/[0-9a-f]{64}/g) || [] : [] });
 }
 return { ok: out, bad };
 }
 const locks = () => scanLocks().ok;
 const locksWith = (t, files) => (files || locks()).filter((l) => l.themeId === t).sort((a, b) => b.catalogSequence - a.catalogSequence);
 function accept(raw) {
 if (!trustOk()) return fail("channel_unconfigured");
 const cat = catJsonOf(raw);
 if (!cat) return fail("catalog_invalid");
 let st;
 try { st = vCat(cat, themeTrust.trust); } catch (e) { return fail(e.code || "catalog_invalid"); }
 const known = new Map();
 const rec = (k, d) => { if (known.has(k) && known.get(k) !== d) throw err("version_conflict"); known.set(k, d); };
 const hist = cats();
 try {
 for (const s of hist) for (const p of s.cat.packages) rec(keyOf(p), p.rawSha256);
 for (const l of scanLocks().ok) for (const p of l.packages) rec(keyOf(p), p.rawSha256);
 for (const p of cat.packages) rec(keyOf(p), p.rawSha256);
 } catch (e) { return fail(e.code || "version_conflict"); }
 const digest = sha(raw), top = hist.length ? hist[hist.length - 1] : null;
 let replayed = false, idem = false;
 if (top) { if (cat.sequence < top.sequence) replayed = true; else if (cat.sequence === top.sequence) { if (top.digest === digest) idem = true; else replayed = true; } }
 const expired = catExpired(cat);
 if (!replayed && !idem) { try { wAtom(eP(cat.sequence), raw); } catch (e) { return fail(fsErr(e)); } }
 return { ok: true, cat, raw, byKey: st.byKey, inst: st.inst, te: st.te, digest, sequence: cat.sequence, replayed, expired };
 }
 


 function objRead(p) {
 try {
 const f = oP(p.rawSha256), lst = fs.lstatSync(f);
 if (!lst.isFile() || lst.isSymbolicLink() || lst.size !== p.rawBytes) return null;
 const buf = fs.readFileSync(f);
 return buf.length === p.rawBytes && sha(buf) === p.rawSha256 ? buf : null;
 } catch (e) { return null; }
 }
 const objOk = (p) => objRead(p) !== null;
 const catLoad = (seq) => { const raw = fs.readFileSync(eP(seq)); return { raw, cat: catJson(raw) }; };
 const catSt = (cat) => { try { return vCat(cat, trustOk() ? themeTrust.trust : { channel: cat.channel }); } catch (e) { return null; } };
 


 

 function chain(lock, bufs, allowCreate) {
 const no = () => ({ error: "integrity_failed" });
 try {
 if (!TC.validateLock(lock)) return no();
 if (!readLock(lock.digest + ".json")) { if (!allowCreate && !fs.existsSync(lP(lock.digest))) return no(); if (!restoreLock(lock)) return no(); }
 const out = bufs || new Map();
 for (const p of lock.packages) if (!out.has(p.rawSha256)) { const b = objRead(p); if (!b) return no(); out.set(p.rawSha256, b); }
 let e;
 try { e = catLoad(lock.catalogSequence); } catch (e2) { return no(); }
 if (sha(e.raw) !== lock.catalogDigest) return no();
 const theme = Array.isArray(e.cat.themes) ? e.cat.themes.find((x) => plain(x) && x.id === lock.themeId && x.version === lock.version) : null;
 if (!theme || theme.hostApi !== lock.hostApi) return no();
 const closure = topo(e.cat, theme);
 if (closure.length !== lock.packages.length || !lock.packages.every((p) => closure.indexOf(keyOf(p)) >= 0)) return no();
 for (const p of lock.packages) {
 const cp = Array.isArray(e.cat.packages) ? e.cat.packages.find((x) => plain(x) && keyOf(x) === keyOf(p)) : null;
 if (!cp || cp.rawSha256 !== p.rawSha256 || cp.rawBytes !== p.rawBytes) return no();
 }
 return { ok: true, cat: e.cat, theme, bufs: out };
 } catch (e3) { return no(); }
 }
 



 const FAIL_TTL = 7 * 86400e3, FAIL_BACKOFF = [600e3, 3600e3, 86400e3], SYNC_BACKOFF = [30e3, 120e3, 600e3, 3600e3], VERSION_FAULTS = ["init_failed", "integrity_failed"];
 let healthMem = null;
 const hP = () => path.join(assetsRoot, "health.json");
 function healthRead() {
 if (healthMem) return healthMem;
 let h = null;
 try { h = parseThemeJson(fs.readFileSync(hP()).toString("utf8"), 65536); } catch (e) {}
 healthMem = { failed: plain(h) && plain(h.failed) ? h.failed : {}, held: plain(h) && plain(h.held) ? h.held : {}, sync: plain(h) && plain(h.sync) ? h.sync : {} };
 return healthMem;
 }
 function healthWrite() {
 const h = healthRead(), empty = !Object.keys(h.failed).length && !Object.keys(h.held).length && !Object.keys(h.sync).length;
 try { if (empty) fs.unlinkSync(hP()); else wAtom(hP(), JSON.stringify({ schema: 1, failed: h.failed, held: h.held, sync: h.sync })); } catch (e) {}
 }
 

 const ident = (lock) => { if (!lock || !Array.isArray(lock.packages)) return null; const entry = lock.packages.find((p) => p.id === lock.themeId); return lock.themeId + "@" + lock.version + ":" + (entry ? entry.rawSha256 : lock.digest); };
 const failedNow = (d) => { const f = healthRead().failed[d]; return !!f && VERSION_FAULTS.indexOf(f.error) >= 0 && isInt(f.at) && f.at <= now() && now() - f.at < FAIL_TTL; };   
 const cooling = (d) => { const f = healthRead().failed[d]; return !!f && failedNow(d) && now() - f.at < FAIL_BACKOFF[Math.min(f.count || 1, FAIL_BACKOFF.length) - 1]; };
 const heldNow = (d) => !!healthRead().held[d];
 const markFailed = (d, error) => { if (!d) return; const h = healthRead(), prev = h.failed[d] || {}; h.failed[d] = { error, count: (prev.count || 0) + 1, at: now() }; healthWrite(); };
 const clearFailed = (d) => { if (!d || !healthRead().failed[d]) return; delete healthRead().failed[d]; healthWrite(); },
 markGood = (d) => { if (!d) return; const h = healthRead(); if (h.failed[d] || h.held[d]) { delete h.failed[d]; delete h.held[d]; healthWrite(); } };
 const markHeld = (d) => { if (!d) return; const h = healthRead(); if (!h.held[d]) { h.held[d] = { at: now() }; healthWrite(); } };
  
 function healthPrune(doc, files) {
 const h = healthRead(), live = new Set((files || []).map(ident));
 if (doc) { live.add(ident(doc.lock)); live.add(ident(doc.previous)); }
 let changed = false;
 for (const d of Object.keys(h.failed)) if (!live.has(d)) { delete h.failed[d]; changed = true; }
 for (const d of Object.keys(h.held)) if (!live.has(d)) { delete h.held[d]; changed = true; }
 if (changed) healthWrite();
 }
 const pickAmong = (list) => { const good = list.filter((l) => !failedNow(ident(l))); return (good.length ? good : list)[0] || null; };
 const pickLock = (doc, t, files) => (doc && doc.lock && doc.lock.themeId === t ? doc.lock : pickAmong(locksWith(t, files)));
 const keyMap = (list) => { const m = new Map(); for (const p of list) m.set(keyOf(p), p); return m; }, catByKey = (lock) => keyMap(catLoad(lock.catalogSequence).cat.packages);
 function topo(cat, theme) {
 const byKey = keyMap(cat.packages), done = new Set(), mark = new Set(), out = [];
 const visit = (k) => {
 if (done.has(k)) return;
 if (mark.has(k) || !byKey.has(k)) throw err("catalog_invalid");
 mark.add(k);
 for (const d of byKey.get(k).deps) visit(d);
 mark.delete(k);
 done.add(k);
 out.push(k);
 };
 visit(theme.entry);
 return out;
 }
 const mkLock = (cat, raw, theme) => {
 const lock = { schema: 1, themeId: theme.id, version: theme.version, hostApi: theme.hostApi, catalogSequence: cat.sequence, catalogDigest: sha(raw),
 packages: topo(cat, theme).map((k) => { const p = cat.packages.find((x) => keyOf(x) === k); return { id: p.id, version: p.version, rawSha256: p.rawSha256, rawBytes: p.rawBytes }; }) };
 lock.digest = TC.lockDigest(lock);
 return lock;
 };
 const netErr = (c) => c === "offline" || c === "not_found" || c === "timeout" || c === "ECONNRESET";
 const HEADERS = { "user-agent": UA, "accept-encoding": "identity" }; 
 function race(p, ms, onTimeout) {
 return new Promise((resolve, reject) => {
 let done = false;
 const t = opTimeout(() => { if (!done) { done = true; try { onTimeout && onTimeout(); } catch (e) {} reject(err("timeout")); } }, ms);
 Promise.resolve(p).then((v) => { if (!done) { done = true; clearTimeout(t); resolve(v); } }, (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
 });
 }
 


 const netFail = (e) => err(e && (e.code === "ECONNRESET" || /aborted|socket hang up/i.test(String(e.message))) ? "ECONNRESET" : e && e.code === "timeout" ? "timeout" : "offline");
 function httpsReq(o) {
 return new Promise((resolve, reject) => {
 let u;
 try { u = new URL(String(o.url)); if (u.protocol !== "https:" || u.username || u.password) throw 0; } catch (e) { reject(err("unsafe_redirect")); return; }
 if (!https || typeof https.request !== "function") { reject(err("offline")); return; }
 let done = false, killed = null;
 const kill = () => { killed = "timeout"; try { req.destroy(new Error("timeout")); } catch (e) {} };
 const req = https.request({ hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: "GET", headers: o.headers, agent: false }, (res) => {
 if (done) { res.destroy(); return; }
 const it = res[Symbol.asyncIterator]();
 done = true;
 resolve({ status: res.statusCode, headers: res.headers,
  
 read: () => it.next().then((x) => { if (x.done) { if (killed) throw err(killed); if (!res.complete) throw err("ECONNRESET"); return null; } return x.value; }, (e) => { throw err(killed || netFail(e).code); }),
 abort: () => { try { res.destroy(); req.destroy(); } catch (e) {} } });
 });
 const total = setTimeout(kill, TOTAL_MS);   
 if (total.unref) total.unref();
 req.on("close", () => clearTimeout(total));
 req.on("error", (e) => { if (!done) { done = true; reject(killed ? err(killed) : netFail(e)); } });
 req.setTimeout(CONN_MS, kill);   
 req.end();
 });
 }
 const treq = (o) => (transport && typeof transport.request === "function" ? Promise.resolve(transport.request(o)) : httpsReq(o));
 async function open(s, url, fl) {
 for (let hop = 0; ; hop++) {
 const badHop = hopOk(url, s);
 if (badHop) throw badHop;
 if (hop > HOPS) throw err("unsafe_redirect");
 const res = await race(treq({ url, headers: HEADERS }), TOTAL_MS, fl ? () => { try { fl.abortCurrent(); } catch (e) {} } : null);
 if (!res || typeof res.read !== "function") throw err("offline");
 if (fl) { fl.current = res; if (fl.aborted) { try { res.abort(); } catch (e) {} throw err("cancelled"); } }   
 const st = Number(res.status) || 0;
 if (st >= 300 && st < 400 && res.headers && res.headers.location) {
 if (fl) fl.current = null;
 try { res.abort(); } catch (e) {}   
 const next = redir(res.headers.location, url);
 if (!next) throw err("unsafe_redirect");
 url = next;
 continue;
 }
 if (st === 200) return res;
 try { res.abort(); } catch (e) {}
 if (st >= 500 || st === 429) throw err("offline");
 throw err("not_found");
 }
 }
 async function dl1(s, cp, fl, onDelta) {
 let url = objUrl(s, cp.assetName);
 for (;;) {
 const res = await open(s, url, fl);
 const cl = res.headers && res.headers["content-length"] !== undefined ? Number(res.headers["content-length"]) : null;
 if (cl !== null && Number.isFinite(cl) && cl !== cp.compressedBytes) throw corrupt();
 const tmp = path.join(stg(), rid(8) + ".part");
 let got = 0, first = true;
 const hash = crypto.createHash("sha256");
 try {
 fs.mkdirSync(stg(), { recursive: true, mode: 448 });
 for (;;) {
 if (fl.aborted) throw err("cancelled");
 const chunk = await res.read();
 if (chunk === null || chunk === undefined) break;
 got += chunk.length;
 if (got > cp.compressedBytes) { try { res.abort(); } catch (e) {} throw err("too_large"); }
 hash.update(chunk);
 if (first) { fs.writeFileSync(tmp, chunk, { mode: 384 }); first = false; } else fs.appendFileSync(tmp, chunk);
 if (onDelta) { try { onDelta(got); } catch (e) {} }
 }
 if (first) fs.writeFileSync(tmp, Buffer.alloc(0), { mode: 384 });
 } catch (e) {
 try { fs.unlinkSync(tmp); } catch (e2) {}
 if (e && (e.code === "ENOSPC" || e.code === "EBUSY" || e.code === "ETXTBSY")) throw err(fsErr(e));
 throw e;
 }
 fl.current = null;
 if (got !== cp.compressedBytes || hash.digest("hex") !== cp.compressedSha256) { try { fs.unlinkSync(tmp); } catch (e) {} throw corrupt(); }
 let rawBuf;
 try {
 const packed = fs.readFileSync(tmp);
 rawBuf = cp.compression === "br" ? zlib.brotliDecompressSync(packed, { maxOutputLength: cp.rawBytes }) : zlib.gunzipSync(packed, { maxOutputLength: cp.rawBytes });
 } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) {} throw err("too_large"); }
 try { fs.unlinkSync(tmp); } catch (e) {}
 if (rawBuf.length !== cp.rawBytes || sha(rawBuf) !== cp.rawSha256) throw corrupt();
 try { wAtom(oP(cp.rawSha256), rawBuf); } catch (e) { throw err(fsErr(e)); }   
 return rawBuf;   
 }
 }
 async function retries(s, cp, fl, onDelta) {
 for (let a = 0; ; a++) {
 try { return await dl1(s, cp, fl, onDelta); }
 catch (e) {
 const code = (e && e.code) || "offline";
 if (code === "cancelled" || fl.aborted) throw err("cancelled");
 if (!netErr(code) || a >= RETRY.length) throw e;
 await delay(RETRY[a]); 
 if (fl.aborted) throw err("cancelled");
 }
 }
 }
 const mkFlight = (key) => ({ key, waiters: new Set(), aborted: false, settled: false, current: null, promise: null, listeners: new Set(),
 abortCurrent() { try { if (this.current && typeof this.current.abort === "function") this.current.abort(); } catch (e) {} }, abort() { this.aborted = true; this.abortCurrent(); } });
 async function runFlight(fl, cp, onDelta) {
 const sources = srcs();
 if (!sources.length) throw err("channel_unconfigured", "channel closed");
 let last = null;
 for (const s of sources) {
 try { return await retries(s, cp, fl, onDelta); }
 catch (e) {
 if ((e && e.code) === "cancelled" || fl.aborted) throw err("cancelled");
 if (!netErr((e && e.code) || "")) throw e;
 last = e;
 }
 }
 if (last && last.code === "ECONNRESET") throw err("offline"); 
 throw last || err("offline");
 }
 async function dlShared(op, cp, base) {
 const key = cp.compressedSha256;
 let fl = flights.get(key);
 if (fl && fl.settled) { flights.delete(key); fl = null; } 
 if (!fl) {
 fl = mkFlight(key);
 flights.set(key, fl);
 fl.promise = runFlight(fl, cp, (n) => { for (const fn of fl.listeners) fn(n); }).finally(() => { if (flights.get(key) === fl) flights.delete(key); }); 
 }
 fl.waiters.add(op.id);
 op.flights.add(fl);
 const ln = (n) => { op.rcv = Math.min(op.tot, Math.max(op.rcv, base + n)); progress(op); };
 fl.listeners.add(ln);
 

 let off = null;
 const own = new Promise((_, reject) => { off = () => reject(err("cancelled")); op.cxs.add(off); });   
 try {
 const got = await Promise.race([fl.promise, own]); 
 op.tr += cp.compressedBytes;
 if (got && op.bufs) op.bufs.set(cp.rawSha256, got);   
 } catch (e) {
 if ((e && e.code) === "cancelled" && !op.cx) throw err("offline");
 throw e;
 } finally {
 op.cxs.delete(off);
 fl.listeners.delete(ln);
 fl.waiters.delete(op.id);
 op.flights.delete(fl);
 if (!fl.waiters.size && !fl.settled) { fl.settled = true; fl.abort(); } 
 }
 }
 function plan(op, lock, byKey) {
 const missing = [];
 let cached = 0;
 for (const p of lock.packages) { const b = objRead(p); if (!b) missing.push(p); else { op.bufs.set(p.rawSha256, b); cached += p.rawBytes; } }   
 op.tot = missing.reduce((n, p) => n + cbOf(byKey, p), 0);
 op.cached = cached; 
 op.rcv = 0;
 return missing;
 }
 function spaceOk(missing, byKey) { 

 try {
 let dir = assetsRoot;
 for (; !fs.existsSync(dir) && path.dirname(dir) !== dir; dir = path.dirname(dir));
 const st = fs.statfsSync(dir);
 return st.bsize * st.bavail >= 16777216 + missing.reduce((n, p) => n + p.rawBytes + cbOf(byKey, p), 0);
 } catch (e) { return true; }
 }
 async function dlMissing(op, missing, byKey) {
 if (!missing.length) return;
 if (!spaceOk(missing, byKey)) {   
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
 if (!spaceOk(missing, byKey)) throw err("no_space");
 }
 const px = [];
 let acc = 0;
 for (const p of missing) { px.push(acc); acc += cbOf(byKey, p); }
 let cursor = 0, stopped = false;
 const worker = async () => {
 for (;;) {
 if (op.cx || stopped) throw err("cancelled");
 const i = cursor++;
 if (i >= missing.length) return;
 const cp = byKey.get(keyOf(missing[i]));
 if (!cp) throw corrupt();
 try { await dlShared(op, cp, px[i]); } catch (e) { stopped = true; throw e; }
 op.rcv = Math.min(op.tot, Math.max(op.rcv, px[i] + cp.compressedBytes));
 step(op); 
 }
 };
 await Promise.all([worker(), worker()]); 
 }
 function progress(op, patch, force) {
 if (!op.wc || (op.finished && !patch)) return;   
 const stage = patch && patch.stage ? patch.stage : op.stage, terminal = stage === "done" || stage === "failed" || stage === "cancelled", t = now();
 if (!terminal && !force && t - op.lp < PUSH_MS) return;
 op.lp = t;
 pushThemeEvent(op.wc, Object.assign({ type: "progress", operationId: op.id, themeId: op.themeId, intent: op.intent, seq: ++op.seq, stage, received: op.rcv, total: op.tot, cancellable: op.canc }, patch || {}));
 }
 const mkOp = (wc, req) => ({ id: rid(12), wcId: wc && wc.id, wc, themeId: req.themeId, intent: req.intent, rev: req.expectedRevision,
 lang: req.lang === "en" ? "en" : "zh", tokens: req.tokens, stage: "resolve", seq: 0, rcv: 0, tot: 0, canc: true, cx: false,
 tr: 0, cached: 0, lock: null, byKey: null, instance: null, nonce: null, token: null, error: null, detail: null, finished: false, pf: false,
 lp: 0, rdy: null, cjc: null, tt: null, dw: [], flights: new Set(), cxs: new Set(), bufs: new Map(), rep: 0, changed: false });
 



 const sawDoc = (got) => { docOk = !!(got && got.ok); return got; };   
 const rawDoc = () => sawDoc(themeStore.get());
 


 const MIG = typeof themeStore.migrate === "function" && typeof themeContract.migrateSettings === "function";
 var migSig = null, migDone = false, migAt = 0, lastIncompatSig = null;
 const getDoc = () => {
 const got = MIG ? themeStore.get(schemas()) : themeStore.get();
 var incompatSig = got.ok && Array.isArray(got.incompatible) && got.incompatible.length ? got.incompatible.join(",") : null;
 if (incompatSig && incompatSig !== lastIncompatSig) { lastIncompatSig = incompatSig; try { LOG("theme settings incompatible with installed schema (kept as-is):", incompatSig); } catch (e) {} }
   else if (!incompatSig) lastIncompatSig = null;    
 if (MIG && got.ok && got.migrated) {
 const sig = JSON.stringify(got.doc.settings);
 if (migSig !== sig || (!migDone && now() - migAt >= 5000)) {
 migSig = sig; migDone = false; migAt = now();
 void Promise.resolve(themeStore.migrate(schemas())).then((res) => {
 if (!res || !res.ok) return;
 migDone = true;
 if (res.changed !== false && res.doc) { try { cast(res.doc); } catch (e) {} }
 }, () => {});
 }
 }
 return sawDoc(got);
 };
 

 let catFlight = null;
 const pullCat = async () => {
 if (!trustOk() || !srcs().length) throw err("channel_unconfigured");
 if (!catFlight) catFlight = fCat(srcs()).finally(() => { catFlight = null; });
 const out = accept(await catFlight);
 if (out.ok) syncRecovered();
 return out;
 };
 const syncCooling = () => { const b = healthRead().sync; return !!b.fails && isInt(b.at) && b.at <= now() && now() - b.at < SYNC_BACKOFF[Math.min(b.fails, SYNC_BACKOFF.length) - 1]; };   
 const syncFailed = () => { const h = healthRead(); h.sync = { fails: (h.sync.fails || 0) + 1, at: now() }; healthWrite(); };
 const syncRecovered = () => { const h = healthRead(); if (h.sync.fails) { h.sync = {}; healthWrite(); } };
 async function resolve(op) {
 const got = getDoc();
 if (!got.ok) throw err(cfgErr(got.error));
 if (got.doc.revision !== op.rev) throw err("revision_conflict");
 const have = pickLock(got.doc, op.themeId);
  
 const keep = async () => {
 op.lock = have;
 try { op.byKey = catByKey(have); return; } catch (e) {}
 let accepted = null;
 try { accepted = await pullCat(); } catch (e) {}
 op.byKey = accepted && accepted.ok ? catByKey(have) : null;
 if (!op.byKey) throw corrupt();
 };
 if (op.intent === "redownload") {
 if (!have) throw err("not_installed");
 op.lockBad = !readLock(have.digest + ".json");   
 await keep();
 return;
 }
 if (op.intent === "update") {
 if (!have) throw err("not_installed");
 const top = topCat();
 if (!top || catExpired(top.cat)) throw err(top ? "expired_catalog" : "offline"); 
 const theme = top.cat.themes.find((x) => plain(x) && x.id === op.themeId), st = catSt(top.cat);
 if (!theme) throw err("not_installed");
  
 if (!st || !st.inst.has(op.themeId)) throw err((st && st.te.get(op.themeId)) || "not_installed");
 if (!newer(theme.version, have.version)) { await keep(); op.same = true; return; }
 op.lock = mkLock(top.cat, top.bytes, theme);
 op.byKey = keyMap(top.cat.packages);
 return;
 }
 if (have) { await keep(); return; }
 const accepted = await pullCat();
 if (!accepted.ok) throw err(accepted.error);
 if (accepted.replayed) throw err("replayed_catalog");
 if (accepted.expired) throw err("expired_catalog");
 const te = accepted.inst.has(op.themeId) ? null : accepted.te.get(op.themeId) || "not_installed";
 if (te) throw err(te);
 op.lock = mkLock(accepted.cat, accepted.raw, accepted.cat.themes.find((x) => x.id === op.themeId));
 op.byKey = accepted.byKey;
 }
 async function fCat(sources) {
 let last = null;
 for (const s of sources) {
 try {
 const res = await open(s, s.cu, null), chunks = [];
 let size = 0;
 for (;;) {
 const chunk = await res.read();
 if (chunk === null || chunk === undefined) break;
 size += chunk.length;
 if (size > CAT_MAX) throw err("too_large");
 chunks.push(chunk);
 }
 return Buffer.concat(chunks);
 } catch (e) {
 const code = (e && e.code) || "offline";
 if (!netErr(code)) throw e;
 last = e;
 }
 }
 if (last && last.code === "ECONNRESET") last = err("offline"); 
 throw last || err("offline");
 }
 async function verify(op) {
 for (const p of op.lock.packages) {   
 live(op);
 if (!op.bufs.has(p.rawSha256)) { const b = objRead(p); if (!b) throw corrupt(); op.bufs.set(p.rawSha256, b); }
 }
 }
 

 function install(op) {
 const name = op.lock.digest + ".json";
 if (!readLock(name)) { try { wAtom(lP(op.lock.digest), JSON.stringify(op.lock)); } catch (e) { throw err(fsErr(e)); } }
 if (!readLock(name)) throw corrupt();
 }
 const execFail = (res) => (res && res.error === "unsupported_target" ? "unsupported_host" : res && res.error === "compile_failed" ? "integrity_failed" : "init_failed");
 async function trial(op) {
 const v = chain(op.lock, op.bufs);
 if (!v.ok) throw err(v.error);
 op.instance = rid(16); 
 op.nonce = rid(16);
 const res = await deliver(op.wc, op.lock, v, op.lang, op.tokens, op.instance, op.nonce, "zusage-theme-boot-" + op.lock.digest.slice(0, 12), () => live(op));
 if (!res || !res.ok) throw err(execFail(res), "exec failed");
 const doc = getDoc(), runtime = doc.ok && doc.doc.runtime ? doc.doc.runtime : { quality: "adaptive" };
 

 if (op.cx) {
 pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: rid(16), settings: trialSettings(op, doc), runtime });
 throw err("cancelled");
 }
 op.token = rid(16);
 tTok.set(op.token, { operationId: op.id, wcId: op.wcId });
 pushThemeEvent(op.wc, { type: "trial", operationId: op.id, themeId: op.themeId, lockDigest: op.lock.digest, instance: op.instance, nonce: op.nonce, token: op.token,
 settings: trialSettings(op, doc), runtime });
 step(op);
 await new Promise((resolve, reject) => {
 op.rdy = resolve;
 op.cjc = () => reject(err("cancelled"));
 op.tt = opTimeout(() => reject(err("init_failed", "boot timeout")), BOOT_MS);
 });
 clearTimeout(op.tt);
 op.tt = null;
 op.rdy = null;
 op.cjc = null;
 live(op);
 clearFailed(ident(op.lock));   
 }
 async function commit(op) {
 const res = await themeStore.commit({ protocol: 1, expectedRevision: op.rev, themeId: op.themeId, lock: op.lock, settings: settingsFor(op.themeId) });
 if (!res || !res.ok) throw err((res && res.error) || "io_error");
 op.changed = res.changed !== false;
 markGood(ident(op.lock));   
 if (op.changed) {
 let doc = res.doc;
 if (!doc) { const got = getDoc(); doc = got.ok ? got.doc : null; }
 try { if (doc) cast(doc); } catch (e) {}   
 }
 }
 function finish(op, error, detail) {
 if (op.finished) return;
 op.finished = true;
 op.error = error || null;
 op.detail = detail || null;
 if (op.tt !== null) { try { clearTimeout(op.tt); } catch (e) {} op.tt = null; }
 op.rdy = null;
 op.cjc = null;
 op.cxs.clear();
 for (const [token, entry] of Array.from(tTok)) if (entry.operationId === op.id) tTok.delete(token);
 op.bufs = null;   
 op.stage = error ? "failed" : op.cx ? "cancelled" : "done";
 

 if (error && !op.cx && VERSION_FAULTS.indexOf(error) >= 0 && op.lock) markFailed(ident(op.lock), error);
 



 if (error && error !== "cancelled" && !op.cx) synced = false;
 progress(op, { stage: op.stage, error: error || undefined, detail: detail || undefined, transferred: op.tr, cached: op.cached, cancellable: false }, true);
 op.endedAt = now();
 for (const w of op.dw.splice(0)) w();
 setTimeout(() => { ops.delete(op.id); }, KEEP_MS);   
 }
  
 function pruneOps() {
 const cutoff = now() - KEEP_MS;
 for (const [id, o] of ops) if (o.finished && isInt(o.endedAt) && o.endedAt < cutoff) ops.delete(id);
 }
 




 const drains = new Map();   
 const WRITES = ["theme-prepare", "theme-prefetch", "theme-remove", "theme-rollback", "theme-apply", "theme-reset-config"];
 function drainStart(wc) {
 if (!wc || typeof themeTakeRequests !== "function" || drains.has(wc)) return null;
 const d = { timer: null, stopped: false };
 const arm = () => { d.timer = null; if (!d.stopped) d.timer = opTimeout(tick, DRAIN_MS); };
 const tick = () => {
 d.timer = null;
 if (d.stopped || draining) return;
 let taken;
 try { taken = themeTakeRequests(wc); } catch (e) { taken = null; }
 Promise.resolve(taken).then((list) => {
  
 for (const req of Array.isArray(list) ? list : []) {
 if ((draining || d.stopped) && req && WRITES.indexOf(req.action) >= 0) { try { void deliverPluginRequest(wc, req.requestId, { ok: false, error: "unavailable" }); } catch (e) {} continue; }
 void handleRequest(req, wc).catch(() => {});    
 }
 if (draining || d.stopped) { if (drains.get(wc) === d) drains.delete(wc); return; }
 arm();
 }, arm);
 };
 drains.set(wc, d);
 arm();
 return d;
 }
 function drainStop(wc, d) {
 if (!d) return;
 d.stopped = true;
 if (d.timer !== null) clearTimeout(d.timer);
 if (drains.get(wc) === d) drains.delete(wc);
 }
 async function run(op) {
 const drain = drainStart(op.wc);
 try {
 step(op);
 await resolve(op);
 live(op);
 op.stage = "download";
 const missing = plan(op, op.lock, op.byKey);
 step(op);
 

 op.rep += missing.length;
 await dlMissing(op, missing, op.byKey);
 live(op);
 op.stage = "verify";
 step(op);
 await verify(op);
 if (op.intent === "redownload") {
 

 const lockBad = op.lockBad || !readLock(op.lock.digest + ".json");   
 const chk = chain(op.lock, op.bufs, true);   
 if (!chk.ok) throw err(chk.error);
 if (lockBad) op.rep++;
 if (!op.rep) return finish(op, null, { same: true, checked: op.lock.packages.length });
 }
 if (op.same) return finish(op, null, { same: true }); 
 live(op);
 op.stage = "install";
 step(op);
 install(op);
 live(op);
 if (op.pf) return finish(op, null, { prefetched: true });   
 drainStop(op.wc, drain);
 op.stage = "trial";
 step(op);
 await trial(op);
 live(op);
 op.stage = "commit";
 op.canc = false;
 step(op);
 await commit(op);
 finish(op, null, op.intent === "redownload" && op.rep ? { repaired: op.rep } : null);
 if (op.changed) gcLater();   
 } catch (e) {
 const code = (e && e.code) || "io_error";
  
 if (!e || !e.code) { try { LOG("theme operation failed:", String(e && e.stack || e).slice(0, 300)); } catch (e9) {} }
 if (code === "cancelled" || op.cx) { op.cx = true; finish(op, null); }
 else finish(op, code, e && e.detail);
 } finally { drainStop(op.wc, drain); }
 }
 function cancel(op) {
 if (op.finished || !op.canc) return false; 
 op.cx = true;
 for (const fl of op.flights) {
 fl.waiters.delete(op.id);
 if (!fl.waiters.size && !fl.settled) { fl.settled = true; fl.abort(); }
 }
 op.flights.clear();
 for (const off of Array.from(op.cxs)) { try { off(); } catch (e) {} }
 if (op.stage === "trial" && typeof op.cjc === "function") { try { op.cjc(); } catch (e) {} }
 return true;
 }
  
 let gcTimer = null, gcPending = false;
 const GC_MS = 30000;
 function gcRun() { gcTimer = null; gcPending = false; try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {} }
 function gcLater() {
 gcPending = true;   
 if (gcTimer !== null) return;
 gcTimer = setTimeout(gcRun, GC_MS) || null;
 }
 


 function gc(doc, drop) {
 if (!doc) return new Map();   
 const scan = scanLocks(), files = scan.ok, anchors = [], add = (l) => { if (l && str(l.digest) && HEX.test(l.digest)) anchors.push(l); };
 add(doc && doc.lock);
 if (!(drop && doc && doc.previous && doc.previous.themeId === drop)) add(doc && doc.previous); 
 loaded.forEach(add);
 ops.forEach((o) => { if (!o.finished) add(o.lock); });
 const newest = new Map();
 for (const l of files) { const c = newest.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) newest.set(l.themeId, l); }
 newest.forEach(add);
 const keep = new Set(anchors.map((l) => l.digest)), reach = new Set(), seqs = new Set();
 for (const l of files) {
 if (!keep.has(l.digest)) { try { fs.unlinkSync(lP(l.digest)); } catch (e) {} continue; }
 for (const p of l.packages) reach.add(p.rawSha256);
 seqs.add(l.catalogSequence);
 }
 for (const l of anchors) { for (const p of l.packages) reach.add(p.rawSha256); seqs.add(l.catalogSequence); }
 const refs = new Set(anchors.map((l) => l.digest)), stale = now() - 7 * 86400e3, stillBad = [];
 for (const b of scan.bad) {
 let referenced = refs.has(b.digest);
 try { referenced = referenced || fs.statSync(path.join(assetsRoot, "locks", b.name)).mtimeMs > stale; } catch (e) {}
 if (referenced) { stillBad.push(b); for (const d of b.keep) reach.add(d); }
 else { try { fs.unlinkSync(path.join(assetsRoot, "locks", b.name)); } catch (e) { stillBad.push(b); for (const d of b.keep) reach.add(d); } }   
 }
 scan.bad = stillBad;
 const names = ls("objects"), doomed = new Map();
 for (const name of names) if (HEX.test(name) && !reach.has(name)) { try { const n = fs.statSync(oP(name)).size; fs.unlinkSync(oP(name)); doomed.set(name, n); } catch (e) {} }
 const hist = cats(), maxSeq = hist.length ? hist[hist.length - 1].sequence : 0;
 if (!scan.bad.length) for (const s of hist) if (s.sequence < maxSeq && !seqs.has(s.sequence)) { try { fs.unlinkSync(eP(s.sequence)); } catch (e) {} }
 for (const name of ls("catalog")) if (/^[0-9]{1,9}\.env$/.test(name)) { try { fs.unlinkSync(path.join(assetsRoot, "catalog", name)); } catch (e) {} }   
 healthPrune(doc, files);
 sweep();
 return doomed;
}
 function devLocalCfg() {
  try {
   const cfgPath = path.join(assetsRoot, "..", "dev-local.json");
   const lst = fs.lstatSync(cfgPath);
   if (!lst.isFile() || lst.isSymbolicLink() || lst.size > 4096) return null;
   const cfg = parseThemeJson(fs.readFileSync(cfgPath, "utf8"), 4096);
   return plain(cfg) ? cfg : null;
  } catch (e) { return null; }
 }
 function devLocalEntry(themeId, version, cat) {
  try {
   const cfg = devLocalCfg();
   const repo = cfg && typeof cfg[themeId] === "string" ? cfg[themeId] : "";
   if (!repo || !path.isAbsolute(repo)) return null;
   const dir = path.join(repo, "src", "theme-pack", themeId);
   const ext = path.join(repo, "src", "overlay", "05-theme-external.js");
   if (!fs.existsSync(dir) || !fs.existsSync(ext)) return null;
   const parts = [fs.readFileSync(ext, "utf8")];
   for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".js")).sort()) parts.push(fs.readFileSync(path.join(dir, f), "utf8"));
   let body = parts.join("\n").replace(/^var PKG_VERSION = "[^"]+";$/m, 'var PKG_VERSION = "' + version + '";');
   

   for (const p of (cat && Array.isArray(cat.packages) ? cat.packages : [])) {
    if (!p || typeof p.id !== "string" || p.id === themeId || typeof p.version !== "string" || !/^[0-9A-Za-z._-]+$/.test(p.id)) continue;
    body = body.replace(new RegExp('__raxRequire\\("' + p.id + '@[^"]*"\\)', "g"), '__raxRequire("' + p.id + "@" + p.version + '")');
   }
   LOG("theme dev-local override:", themeId + "@" + version, dir);
   return "(function (__raxRequire, __raxExports) {\n\"use strict\";\n" + body + "\n})";
  } catch (e) { return null; }
 }
 




 const bootChains = new Map(), bootGen = new Map();   
 function bootScript(lock, cat, theme, lang, tokens, instance, nonce, bufs) {
 const boot = { instance, nonce, themeId: lock.themeId, version: lock.version, lockDigest: lock.digest, lang: lang === "en" ? "en" : "zh", tokens };
 const L = ["(function(){", "var BOOT=window.__raxBoot;",
 "if(!BOOT||!/^[0-9a-f]{32}$/.test(String(BOOT.instance))||!/^[0-9a-f]{32}$/.test(String(BOOT.nonce)))throw new Error('rax theme: boot missing');",   
 "var M=Object.create(null);",
 "function __raxRequire(k){var m=M[k];if(!m)throw new Error('rax theme: missing package '+k);return m;}",
 "function __raxRegister(k,f){var e={};f(__raxRequire,e);M[k]=Object.freeze(e);}", "var ENTRY=" + JSON.stringify(theme.entry) + ";"];
 for (const key of topo(cat, theme)) {
 const p = cat.packages.find((x) => keyOf(x) === key);
 const devSrc = key === theme.entry ? devLocalEntry(lock.themeId, lock.version, cat) : null;
 const verified = bufs && bufs.get(p.rawSha256);
 L.push("__raxRegister(" + JSON.stringify(key) + "," + (devSrc || (verified || fs.readFileSync(oP(p.rawSha256))).toString("utf8")) + ");");
 }
 L.push("var p=__raxRequire(ENTRY).pkg;", "if(!p||typeof p.activate!=='function')throw new Error('rax theme: entry missing pkg.activate');",
 "var inst=p.activate({instance:BOOT.instance,nonce:BOOT.nonce,themeId:BOOT.themeId,version:BOOT.version,lockDigest:BOOT.lockDigest,lang:BOOT.lang,tokens:BOOT.tokens,post:function(m){window.postMessage(m,'*');}});",
 "if(!inst||typeof inst.handle!=='function'||typeof inst.dispose!=='function')throw new Error('rax theme: bad instance');", "return BOOT.instance;", "})();");
 return { pre: "window.__raxBoot=" + JSON.stringify(boot) + ";", main: L.join("\n") };
 }
  
 async function deliver(wc, lock, v, lang, tokens, instance, nonce, label, gate) {
 const b = bootScript(lock, v.cat, v.theme, lang, tokens, instance, nonce, v.bufs), key = wc && wc.id, gen = bootGen.get(key) || 0;
 const moved = () => (bootGen.get(key) || 0) !== gen;
 const prev = bootChains.get(key) || Promise.resolve();
 const next = prev.then(async () => {
 if (moved()) return fail("unsupported_target");
 const pre = await themeExec(wc, b.pre, label + "-boot");
 if (!pre || !pre.ok) return pre;
 if (moved()) return fail("unsupported_target");   
 if (gate) gate();
 return themeExec(wc, b.main, label);
 });
 bootChains.set(key, next.catch(() => {}));
 return next;
 }
 function tokensOk(v) { 

 if (!plain(v) || Object.keys(v).length !== 2 || !plain(v.scene) || !plain(v.color)) return false; 
 let n = 2;
 const walk = (x, d) => {
 if (x === null || typeof x === "boolean") return true;
 if (typeof x === "number") return Number.isFinite(x);
 if (str(x)) return x.length <= 64;
 if (!plain(x) || d > 4) return false;
 for (const k of Object.keys(x)) { n++; if (n > 256 || !walk(x[k], d + 1)) return false; }
 return true;
 };
 return walk(v.scene, 2) && walk(v.color, 2);
 }
 const deltaOk = (d) => plain(d) && Object.keys(d).length > 0 && Object.keys(d).length <= 16 && Object.keys(d).every((k) => MET.test(k) && isInt(d[k]) && d[k] >= 0);
  
 const cfgErr = (e) => e === "io_error" || e === "unsupported_schema" ? e : "corrupt_config",  
 snap = (doc) => clone(doc), snapErr = (e) => fail(cfgErr(e), { revision: null });
  


 const cast = (doc) => { for (const [k, l] of loaded) if (!doc.lock || l.digest !== doc.lock.digest) loaded.delete(k); broadcastTheme(doc); };
 const wrap = (r, ch) => { if (r.ok && r.changed) { try { cast(r.doc); } catch (e) {} } if (!r.ok) { const bad = fail(r.error || "io_error"); if (r.doc) bad.snapshot = snap(r.doc); return bad; }   const out = { ok: true, snapshot: snap(r.doc) }; if (ch) out.changed = !!r.changed; return out; };
 const invalid = () => fail("invalid_request");
 

 const SCHEMA_SHELL = "(function (__raxRequire, __raxExports) {\n\"use strict\";\n__raxExports.schema = ";
 function schemaOf(text) {
 const c = text.startsWith("/* raxbox-theme-pkg ") ? text.indexOf("*/\n") : -1, body = c > 0 ? text.slice(c + 3) : text;
 if (body.indexOf(SCHEMA_SHELL) !== 0 || !body.endsWith(";\n})\n")) return null;
 const obj = parseThemeJson(body.slice(SCHEMA_SHELL.length, -5), 65536);
 return TC.validateSchemaAsset(obj) ? obj : null;
 }
 

 const settingsFor = (themeId) => { const got = getDoc(), cur = got.ok ? got.doc.settings[themeId] : null; return plain(cur) ? cur : (schemas()[themeId] || {}).defaults || {}; };
 


 function trialSettings(op, doc) {
 const cur = doc.ok && plain(doc.doc.settings[op.themeId]) ? doc.doc.settings[op.themeId] : null;
 const entry = op.lock && Array.isArray(op.lock.packages) ? op.lock.packages.find((p) => p.id === op.themeId + ".schema") : null;
 let schema = null;
 if (entry) { try { schema = schemaOf(fs.readFileSync(oP(entry.rawSha256)).toString("utf8")); } catch (e) {} }
 

 if (!schema) return (schemas()[op.themeId] || {}).defaults || {};
 if (!MIG) return cur || schema.defaults || {};
 const r = TC.migrateSettings(schema, cur || schema.defaults);
 return r.ok ? r.value : (cur || schema.defaults || {});
 }
 


 

 var schKey = null, schCache = null;
 function schemas() {
 const got = rawDoc(), key = (got.ok ? got.doc.revision + ":" + (got.doc.lock ? got.doc.lock.digest : "-") : "!") + "|" + ls("locks").filter((n) => /^[0-9a-f]{64}\.json$/.test(n)).sort().join(",");
 if (key === schKey && schCache) return schCache;
 const out = {}, seen = new Set(), take = (lock) => {
 if (!lock || seen.has(lock.themeId)) return;
 seen.add(lock.themeId);
 const entry = lock.packages.find((p) => p.id === lock.themeId + ".schema");
 if (!entry) return;
 try {
  const obj = schemaOf(fs.readFileSync(oP(entry.rawSha256)).toString("utf8"));
  if (obj) {
   const devCfg = devLocalCfg();
   if (devCfg && typeof devCfg[lock.themeId] === "string" && lock.themeId === "frostrink" && obj.fields && obj.fields.scene) {
    obj.fields.scene.values = ["hockey", "fishing", "kite", "skating", "random"];
   }
   out[lock.themeId] = obj;
  }
 } catch (e) {}
 };
 if (got.ok && got.doc.lock) take(got.doc.lock);
 for (const lock of locks().sort((a, b) => b.catalogSequence - a.catalogSequence)) take(lock);
 schKey = key; schCache = out;
 return out;
 }
 function list(wc) {
 pruneOps();
 


 const got = getDoc(), doc = got.ok ? got.doc : null, scan = scanLocks(), files = scan.ok, newest = new Map(), byTheme = new Map();
 for (const l of files) {
 const c = newest.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) newest.set(l.themeId, l);
 if (!byTheme.has(l.themeId)) byTheme.set(l.themeId, []);
 byTheme.get(l.themeId).push(l);
 }
 const top = topCat(), st = top ? catSt(top.cat) : null;   
 const none = { reclaimable: 0, shared: false }, themes = [Object.assign({ id: "builtin.native", state: "builtin", installedVersion: null, bytes: { raw: 0, compressed: 0 } }, none)];
 const listed = new Set(["builtin.native"]);
  
 const base = new Set(), digests = (set, l) => { if (l && Array.isArray(l.packages)) for (const p of l.packages) set.add(p.rawSha256); };
 loaded.forEach((l) => digests(base, l)); ops.forEach((o) => { if (!o.finished) digests(base, o.lock); });
 for (const b of scan.bad) for (const d of b.keep) base.add(d);
  
 const freed = (themeId, own) => {
 const reach = new Set(base), seen = new Set(); let bytes = 0, shared = false;
 digests(reach, doc && doc.lock);
 if (doc && doc.previous && doc.previous.themeId !== themeId) digests(reach, doc.previous);
 for (const [id, arr] of byTheme) if (id !== themeId) for (const l of arr) digests(reach, l);
 for (const l of own) for (const p of l.packages) { if (reach.has(p.rawSha256)) shared = true; else if (!seen.has(p.rawSha256)) { seen.add(p.rawSha256); bytes += p.rawBytes; } }
 return { reclaimable: bytes, shared };
 };
 const rollOk = !!(doc && doc.previous && readLock(doc.previous.digest + ".json"));
 const view = (id, active, own, bytes) => {
 const run = active ? doc.lock : pickAmong(own), top2 = newest.get(id);
 let latest;
 if (top && !catExpired(top.cat)) { const th = top.cat.themes.find((x) => plain(x) && x.id === id); if (th && (!run || newer(th.version, run.version)) && (!st || st.inst.has(id))) latest = { version: th.version, sequence: top.sequence }; }
 const f = run && top2 && top2.digest !== run.digest && failedNow(ident(top2)) ? healthRead().failed[ident(top2)] : null;
 return Object.assign({ id, state: active ? "active" : top2 ? (latest ? "update" : "installed") : "available", installedVersion: run ? run.version : null,
 bytes: bytes || (run ? { raw: run.packages.reduce((n, p) => n + p.rawBytes, 0), compressed: 0 } : { raw: 0, compressed: 0 }), latest, rollback: rollOk },
 f ? { failed: { error: f.error, count: f.count || 1, version: top2.version } } : null, top2 ? freed(id, own) : none);
 };
 let catalog = [];
 try { catalog = themeContract && typeof themeContract.catalog === "function" ? themeContract.catalog() || [] : []; } catch (e) {}
 for (const entry of catalog) {
 if (listed.has(entry.id) || !entry || typeof entry.id !== "string") continue;
 listed.add(entry.id);
 themes.push(view(entry.id, !!(doc && doc.lock && doc.lock.themeId === entry.id), byTheme.get(entry.id) || [], entry.bytes || { raw: 0, compressed: 0 }));
 }
 for (const [themeId, lock] of newest) {
 if (listed.has(themeId)) continue;
 listed.add(themeId);
 themes.push(view(themeId, !!(doc && doc.lock && doc.lock.themeId === themeId), byTheme.get(themeId) || []));
 }
 const operations = [];
 for (const op of ops.values()) operations.push({ operationId: op.id, themeId: op.themeId, intent: op.intent, stage: op.stage, seq: op.seq, received: op.rcv, total: op.tot, cancellable: op.canc && !op.finished && op.wcId === (wc && wc.id), own: op.wcId === (wc && wc.id), error: op.error });   
 return { ok: true, themes, operations, catalog: top ? { sequence: top.sequence, digest: top.digest, expiresAt: top.cat.expiresAt || null } : null,
 channel: trustOk() ? String(themeTrust.trust.channel || "") : null, diagnostics: { loadedWindows: loaded.size, flights: flights.size, corruptLocks: scan.bad.length, lockRepairs } };
 }
 async function check(req) {
 if (!tidOk(req.themeId)) return fail("invalid_request");
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return fail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return fail(accepted.error);
 if (accepted.replayed) return fail("replayed_catalog");
 if (accepted.expired) return fail("expired_catalog");
 const doc = getDoc(), existing = doc.ok ? pickLock(doc.doc, req.themeId) : null;
 const theme = accepted.cat.themes.find((x) => plain(x) && x.id === req.themeId);
 if (!theme || !accepted.inst.has(req.themeId)) return existing ? { ok: true, current: existing.version } : fail(accepted.te.get(req.themeId) || "not_installed");
 

 return { ok: true, current: existing ? existing.version : null, latest: existing && !newer(theme.version, existing.version) ? null : { version: theme.version, sequence: accepted.sequence } };
 }
 function prepare(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || ["apply", "update", "redownload"].indexOf(req.intent) < 0 || !isInt(req.expectedRevision) || req.expectedRevision < 0 || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en")) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 pruneOps();
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, req);
 ops.set(op.id, op);
 const p = run(op);
 if (typeof scope.track === "function") scope.track(p); else void p;
 return { ok: true, operationId: op.id };
 }
 



 async function syncAll() {
 if (synced) return { ok: true, skipped: true };
 const installed = new Map();
 for (const l of locks()) { const c = installed.get(l.themeId); if (!c || l.catalogSequence > c.catalogSequence) installed.set(l.themeId, l); }
 if (!installed.size) { synced = true; return { ok: true, themes: [] }; }
 

 if (!syncTried && syncCooling()) return { ok: true, skipped: true, backoff: true };
 syncTried = true;
 synced = true;   
 const bail = (error) => { synced = false; if (error !== "channel_unconfigured") syncFailed(); return fail(error); };   
 let accepted;
 try { accepted = await pullCat(); } catch (e) { return bail(e.code === "ECONNRESET" ? "offline" : e.code || "offline"); }
 if (!accepted.ok) return bail(accepted.error);
 if (accepted.replayed) return bail("replayed_catalog");
 if (accepted.expired) return bail("expired_catalog");
 const doc = getDoc();   
 const themes = [];
 for (const [themeId, lock] of installed) {
 const active = !!(doc.ok && doc.doc.lock && doc.doc.lock.themeId === themeId), cur = active ? doc.doc.lock : lock;
 const th = accepted.cat.themes.find((x) => plain(x) && x.id === themeId);
 let latest = null;
 if (th && accepted.inst.has(themeId) && newer(th.version, cur.version)) {
  
 try { const d = ident(mkLock(accepted.cat, accepted.raw, th)); if (!heldNow(d) && !cooling(d)) latest = { version: th.version, sequence: accepted.sequence }; } catch (e) {}
 }
 themes.push({ themeId, current: cur.version, active, latest });
 }
 return { ok: true, themes };
 }
 


 function prefetch(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision) || req.expectedRevision < 0) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.wcId === (wc && wc.id)) return fail("busy");
 const op = mkOp(wc, { themeId: req.themeId, intent: "update", expectedRevision: req.expectedRevision, lang: "zh", tokens: { scene: {}, color: {} } });
 op.pf = true;
 ops.set(op.id, op);
 const p = run(op);
 if (typeof scope.track === "function") scope.track(p); else void p;
 return { ok: true, operationId: op.id };
 }
 async function ready(req, wc) {
 const token = str(req.token) ? req.token : "", entry = tTok.get(token), op = entry ? ops.get(entry.operationId) : null;
 if (!entry || !op || entry.operationId !== req.operationId || entry.wcId !== (wc && wc.id) || op.stage !== "trial" || op.finished) return fail("unknown_operation");
 tTok.delete(token);
 if (typeof op.rdy === "function") { const r = op.rdy; op.rdy = null; r(true); }
 await new Promise((resolve) => { if (op.finished) resolve(); else op.dw.push(resolve); });
 if (op.error) return fail(op.error);
 if (op.cx) return fail("cancelled");
 const got = getDoc();
 return { ok: true, snapshot: got.ok ? snap(got.doc) : null };
 }
 async function load(req, wc) {
 if (!tidOk(req.themeId) || !tokensOk(req.tokens) || (req.lang !== undefined && req.lang !== "zh" && req.lang !== "en")) return invalid();
 if (removing.has(req.themeId)) return fail("busy");
 const got = getDoc(), lock = pickLock(got.ok ? got.doc : null, req.themeId);
 if (!lock) return fail("not_installed");
 const v = chain(lock, undefined, !!(got.ok && got.doc.lock && got.doc.lock.digest === lock.digest));
 if (!v.ok) return fail(v.error);
 const instance = rid(16), nonce = rid(16); 
 const res = await deliver(wc, lock, v, req.lang, req.tokens, instance, nonce, "zusage-theme-" + lock.digest.slice(0, 12));
 if (!res || !res.ok) return fail(execFail(res));
  
 if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return fail("unsupported_host");   
 if (!readLock(lock.digest + ".json")) return Object.assign(fail("not_installed"), { instance, nonce });   
 loaded.set(wc.id, lock);
 return { ok: true, instance, nonce, lockDigest: lock.digest, version: lock.version };
 }
 




 const removing = new Set();
 async function remove(req, wc) {
 if (req.protocol !== 1 || !tidOk(req.themeId) || !isInt(req.expectedRevision)) return invalid();
 void wc;
 const themeId = req.themeId;
 let doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return Object.assign(fail("revision_conflict"), { snapshot: snap(doc.doc) });
 if (doc.doc.lock && doc.doc.lock.themeId === themeId) return fail("busy");
 for (const op of ops.values()) if (!op.finished && op.themeId === themeId) return fail("busy");
 if (removing.has(themeId)) return fail("busy");
 const victim = locksWith(themeId);
 if (!victim.length) return fail("not_installed");
 if (doc.doc.previous && doc.doc.previous.themeId === themeId && typeof themeStore.prunePrevious === "function") {
 removing.add(themeId);
 let pruned;
 try { pruned = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.doc.revision, themeId }); } catch (e) { pruned = fail("io_error"); }
 removing.delete(themeId);
 if (!pruned.ok) { const bad = fail(pruned.error || "io_error"); if (pruned.doc) bad.snapshot = snap(pruned.doc); return bad; }
 if (pruned.changed !== false && pruned.doc) { try { cast(pruned.doc); } catch (e) {} }
 doc = getDoc();
 }
 const own = new Set();
 for (const l of victim) for (const p of l.packages) own.add(p.rawSha256);
 removing.add(themeId);
 try {
 for (const l of victim) { try { fs.unlinkSync(lP(l.digest)); } catch (e) { if (!e || e.code !== "ENOENT") return fail(delErr(e)); } }   
 const cur = getDoc();
 const doomed = gc(cur.ok ? cur.doc : null, themeId);
 let freed = 0;
 for (const [name, bytes] of doomed) if (own.has(name)) freed += bytes;
 try { if (cur.ok) cast(cur.doc); } catch (e) {}   
 return { ok: true, snapshot: cur.ok ? snap(cur.doc) : null, freed };
 } finally { removing.delete(themeId); }
 }
 

 function healPrevious() {
 if (typeof themeStore.prunePrevious !== "function") return false;
 const got = rawDoc();
 if (!got.ok || !got.doc.previous || fs.existsSync(lP(got.doc.previous.digest))) return false;   
 try {
 return Promise.resolve(themeStore.prunePrevious({ protocol: 1, expectedRevision: got.doc.revision, themeId: got.doc.previous.themeId })).then((r) => {
 if (r && r.ok && r.changed !== false && r.doc) { try { cast(r.doc); } catch (e) {} }
 return true;
 }, () => false);
 } catch (e) { return false; }
 }
 



 const DIAG_SCRIPT = "(function(){function rd(k,f){try{d[k]=f()||null;}catch(e){d.err=(d.err||\"\")+k+\";\";}}var d={};try{d.t=performance.now();}catch(e){}rd(\"theme\",function(){var h=window.__raxThemeDiag;if(typeof h!==\"function\")return null;d.instance=h.__zuInstance||null;return h();});rd(\"scene\",function(){return window.__raxSceneStats;});rd(\"last\",function(){return window.__raxDiag;});return JSON.stringify(d);})()";
 const DIAG_KEYS = {
 theme: ["instances", "tickers", "listeners", "textures", "canvases", "audioContexts", "phase", "scene", "sceneReason", "appearance", "frozen", "animPhase", "dropped", "generation"],
 scene: ["frames", "costMs", "qualityTier", "qualityReason", "backend", "flakePath", "flakePathFallback", "visibleFlakes", "totalFlakes", "crystalCount", "flocCount", "softCount", "bokehCount", "streakCount", "flakeInstances", "pileMode", "pileUploads", "pileUploadBytes", "pileVertices", "pileTriangles", "pileGlsl", "lights"],
 last: ["stage", "reason", "at", "failures"],
 };
 function diagPick(src, keys) {
 if (!plain(src)) return null;
 const out = {};
 for (const k of keys) {
  if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
  const v = src[k];
  if (typeof v === "number") { if (Number.isFinite(v)) out[k] = v; }
  else if (typeof v === "boolean" || v === null) out[k] = v;
  else if (str(v)) out[k] = v.slice(0, 80);
 }
 return out;
 }
 async function diagRun(wc) {
 const res = await themeExec(wc, DIAG_SCRIPT, "zusage-theme-diag");
 if (!res || !res.ok) return fail(execFail(res));
 let raw = null;
 try { raw = str(res.result) && res.result.length <= 16384 ? JSON.parse(res.result) : null; } catch (e) { raw = null; }
 if (!plain(raw)) return fail("diag_failed");
 return { ok: true, diag: { t: typeof raw.t === "number" && Number.isFinite(raw.t) ? raw.t : null, instance: str(raw.instance) && raw.instance.length <= 32 ? raw.instance : null,
  theme: diagPick(raw.theme, DIAG_KEYS.theme), scene: diagPick(raw.scene, DIAG_KEYS.scene), last: diagPick(raw.last, DIAG_KEYS.last) } };
 }
 

 const diagInflight = new Map();
 function diag(wc) {
 const key = wc && wc.id;
 if (key === undefined || key === null) return diagRun(wc);
 const running = diagInflight.get(key);
 if (running) return running;
 const p = diagRun(wc).finally(() => { diagInflight.delete(key); });
 diagInflight.set(key, p);
 return p;
 }
 const ACT = {
 "theme-get": () => { const got = getDoc(); return got.ok ? { ok: true, snapshot: snap(got.doc) } : snapErr(got.error); },
 "theme-apply": async (req) => (req.protocol !== 1 || !plain(req.candidate) || !isInt(req.expectedRevision) ? invalid() : wrap(await themeStore.apply({ protocol: 1, expectedRevision: req.expectedRevision, candidate: req.candidate }, { schemas: schemas() }), 1)),
 "theme-reset-config": async (req) => (req.confirmed !== true ? invalid() : wrap(await themeStore.reset({ confirmed: true }))),
 "theme-list": (req, wc) => list(wc),
 "theme-check": (req) => check(req),
 "theme-sync": () => syncAll(),
 "theme-prefetch": (req, wc) => prefetch(req, wc),
 "theme-prepare": (req, wc) => prepare(req, wc),
 "theme-cancel": (req, wc) => {
 let op = str(req.operationId) ? ops.get(req.operationId) : null;
 


 if (!op && req.operationId === undefined && tidOk(req.themeId)) for (const o of ops.values()) if (!o.finished && o.themeId === req.themeId && o.wcId === (wc && wc.id)) { op = o; break; }
 if (!op || op.finished || op.wcId !== (wc && wc.id)) return fail("unknown_operation");
 return cancel(op) ? { ok: true } : fail("unknown_operation");
 },
 "theme-ready": (req, wc) => ready(req, wc),
 "theme-rollback": async (req) => {
 if (req.protocol !== 1 || !isInt(req.expectedRevision)) return invalid();
 const doc = getDoc();
 if (!doc.ok) return snapErr(doc.error);
 if (doc.doc.revision !== req.expectedRevision) return Object.assign(fail("revision_conflict"), { snapshot: snap(doc.doc) });   
  
 if (doc.doc.previous && !readLock(doc.doc.previous.digest + ".json")) {
 const prev = doc.doc.previous;
 if (fs.existsSync(lP(prev.digest))) { if (!restoreLock(prev)) return fail("integrity_failed"); }   
 else {
 if (typeof themeStore.prunePrevious === "function") { const pr = await themeStore.prunePrevious({ protocol: 1, expectedRevision: doc.doc.revision, themeId: prev.themeId }); if (pr && pr.ok && pr.changed !== false && pr.doc) { try { cast(pr.doc); } catch (e) {} } }
 return fail("no_previous");
 }
 }
 if (doc.doc.previous && !chain(doc.doc.previous).ok) return fail("integrity_failed");
 const res = await themeStore.rollback({ protocol: 1, expectedRevision: req.expectedRevision });
  
 if (res && res.ok && res.doc && res.doc.previous) markHeld(ident(res.doc.previous));
 return wrap(res);
 },
 "theme-load": (req, wc) => load(req, wc),
 "theme-remove": (req, wc) => remove(req, wc),
 "theme-stats-get": () => themeStore.stats(null, false),
 "theme-stats-add": async (req) => (!plain(req.batch) || !deltaOk(req.batch.delta) ? invalid() : themeStore.stats(req.batch, false)),
 "theme-stats-clear": (req) => (req.confirmed !== true ? invalid() : themeStore.stats(null, true)),
 "theme-diag": (req, wc) => diag(wc),
 };
 async function handleRequest(req, wc) {
 let result;
 try {
 const fn = plain(req) && str(req.action) ? ACT[req.action] : null;
 result = fn ? await fn(req, wc) : invalid();
 } catch (e) {
 LOG("theme action failed:", req && req.action, (e && e.message) || e);
 result = fail("io_error");
 }
 try { await deliverPluginRequest(wc, req && req.requestId, result); } catch (e) {}
 return result;
 }
 function forget(wcId) {
 loaded.delete(wcId);
 bootChains.delete(wcId);
 bootGen.set(wcId, (bootGen.get(wcId) || 0) + 1);
 for (const op of ops.values()) if (!op.finished && op.wcId === wcId) { if (cancel(op)) synced = false; }   
 for (const [token, entry] of Array.from(tTok)) if (entry.wcId === wcId) tTok.delete(token);
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
 }
 function sweep() {
 try {
 const cutoff = now() - STAGE_AGE;
 for (const sub of ["locks", "catalog", "objects"]) {   
 for (const name of ls(sub)) if (/\.tmp-[0-9a-f]{12}$/.test(name)) { const abs = path.join(assetsRoot, sub, name); try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {} }
 }
 if (!fs.existsSync(stg()) || flights.size) return;
 for (const name of fs.readdirSync(stg())) {
 if (!/\.part$/.test(name)) continue;
 const abs = path.join(stg(), name);
 try { if (fs.statSync(abs).mtimeMs < cutoff) fs.unlinkSync(abs); } catch (e) {}
 }
 } catch (e) {}
 }
 function health() {
 try {
 for (const fn of [themeStore.get, themeStore.apply, themeStore.commit, themeStore.rollback, themeStore.reset, themeStore.stats, TC.lockDigest, TC.validateLock, TC.canonicalJson, parseThemeJson, deliverPluginRequest, broadcastTheme, themeExec, pushThemeEvent, onWebContentsGone]) {
 if (typeof fn !== "function") return { ok: false, detail: "theme deps missing" };
 }
 if (typeof assetsRoot !== "string" || !path.isAbsolute(assetsRoot) || !plain(themeTrust) || typeof themeTrust.configured !== "boolean") return { ok: false, detail: "theme wiring invalid" };
 return { ok: true };
 } catch (e) { return { ok: false, detail: "theme wiring invalid" }; }
 }
 return {
 activate(scopeArg) {
 try {
 const unsub = onWebContentsGone((wc) => { try { forget(wc && wc.id); } catch (e) {} });
 if (scopeArg && typeof scopeArg.addDisposer === "function") scopeArg.addDisposer(() => { try { unsub(); } catch (e) {} gcPending = false; if (gcTimer !== null) { try { clearTimeout(gcTimer); } catch (e) {} gcTimer = null; } });
 } catch (e) {}
 sweep();
 try { void healPrevious(); } catch (e) {}   
 try { const got = getDoc(); gc(got.ok ? got.doc : null); } catch (e) {}
 try {
 const devCfg = devLocalCfg();
 if (devCfg && typeof scope.watch === "function") {
  const watchers = [], timers = new Map();
  let bounceTimer = null;
  const bounce = (tid) => {
   try {
    const got = getDoc();
    if (!got.ok || !got.doc || got.doc.activeThemeId !== tid) return;
    broadcastTheme({ __devBounce: 1, themeId: tid });
   } catch (e) {}
  };
  for (const tid of Object.keys(devCfg)) {
   const repo = typeof devCfg[tid] === "string" ? devCfg[tid] : "";
   if (!tidOk(tid) || !repo || !path.isAbsolute(repo)) continue;
   const dir = path.join(repo, "src", "theme-pack", tid);
   if (!fs.existsSync(dir)) continue;
   try {
    const w = scope.watch(dir, { persistent: false }, (_evt, name) => {
     if (name && !String(name).endsWith(".js")) return;
     if (timers.has(tid)) clearTimeout(timers.get(tid));
     timers.set(tid, setTimeout(() => { timers.delete(tid); bounce(tid); }, 220));
    });
    if (w) watchers.push(w);
    setTimeout(() => bounce(tid), 150);
   } catch (e) {}
  }
  if (scopeArg && typeof scopeArg.addDisposer === "function") {
   scopeArg.addDisposer(() => {
    for (const w of watchers) { try { w.close(); } catch (e) {} }
    for (const t of timers.values()) { try { clearTimeout(t); } catch (e) {} }
    timers.clear();
    if (bounceTimer) { try { clearTimeout(bounceTimer); } catch (e) {} bounceTimer = null; }
   });
  }
 }
 } catch (e) {}
 },
 health,
 


 quiesce() {
 draining = true;
 if (gcTimer !== null) { try { clearTimeout(gcTimer); } catch (e) {} gcTimer = null; }
 for (const op of Array.from(ops.values())) if (!op.finished) cancel(op);
 return scope.idle();
 },
 resume() { draining = false; if (gcPending && gcTimer === null) gcLater(); },   
 api: { handleRequest, debugOps: () => ops },
 };
 },
 };