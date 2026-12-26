"use strict";


const crypto = require("crypto");
const { parseThemeJson } = require("./theme-json.cjs");
var MAXR = 9007199254740990;
var ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/, VER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, HEX = /^[0-9a-f]{64}$/, MET = /^[a-z][A-Za-z0-9]{0,31}$/;
var QUAL = ["adaptive", "balanced", "eco"];
var DK = "schemaVersion revision activeThemeId lock previous runtime settings".split(" ");
var LK = "schema themeId version hostApi catalogSequence catalogDigest packages digest".split(" ");
var PK = ["id", "version", "rawSha256", "rawBytes"], CK = ["activeThemeId", "runtime", "settings"];
var SK = ["schema", "key", "fields", "defaults", "stats"], QK = ["quality"], RK = ["protocol", "expectedRevision"];
 
var CATALOG = [{ id: "snowtale", name: { zh: "SnowTale · 冬日物语", en: "SnowTale" }, blurb: { zh: "输入框与工作区飘雪、积雪、雪人与铲雪车", en: "Snow, drifts, snowmen and plows on your workspace" }, hostApi: 1, version: "1.5.6", packages: ["pixi@8.23.0", "fx@1.1.0", "snowtale@1.5.6", "snowtale.schema@1.1.1"], bytes: { raw: 1835268, compressed: 397143 } }, { id: "frostrink", name: { zh: "FrostRink · 冰霜待机", en: "FrostRink" }, blurb: { zh: "输入框闲置结霜毛玻璃与像素冰球、放风筝小动画", en: "Frosted composer idle overlay with pixel ice hockey and kite scenes" }, hostApi: 1, version: "1.1.2", packages: ["frostrink@1.1.2", "frostrink.schema@1.0.2"], bytes: { raw: 295555, compressed: 68519 } }];
var IDS = new Set(CATALOG.map(t => t.id));
var obj = v => v !== null && typeof v === "object" && !Array.isArray(v), sv = v => typeof v === "string";
var has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
var keys = Object.keys, ai = Array.isArray;
var exact = (v, ks) => obj(v) && keys(v).length === ks.length && ks.every(k => has(v, k));
var str = (v, re) => sv(v) && re.test(v), arrOk = (a, f) => ai(a) && a.length > 0 && a.every(f), evOk = v => sv(v) || Number.isSafeInteger(v); 
var isId = v => str(v, ID) && !v.startsWith("builtin.");
var revOk = v => Number.isSafeInteger(v) && v >= 0 && v <= MAXR, uniq = a => new Set(a).size === a.length;
var runtimeOk = r => exact(r, QK) && QUAL.includes(r.quality);
var settingsOk = s => obj(s) && keys(s).every(k => IDS.has(k) && obj(s[k]));
 
function ser(v, s) {
 if (sv(v) || typeof v === "boolean" || v === null || typeof v === "number") { if (typeof v === "number" && s && !Number.isSafeInteger(v)) throw new TypeError("n"); return JSON.stringify(v); }
 if (ai(v)) return "[" + v.map(x => ser(x, s)).join(",") + "]";
 if (obj(v)) return "{" + keys(v).sort().map(k => JSON.stringify(k) + ":" + ser(v[k], s)).join(",") + "}";
 throw new TypeError("u");
}
var canonicalJson = v => ser(v, true);
var lockDigest = lock => { if (!obj(lock)) return null; var c = { ...lock }; delete c.digest; try { return crypto.createHash("sha256").update(ser(c, true)).digest("hex"); } catch (e) { return null; } };
function validateLock(lock) {
 try {
  if (!exact(lock, LK) || lock.schema !== 1 || !isId(lock.themeId) || !str(lock.version, VER) || lock.hostApi !== 1 || !Number.isSafeInteger(lock.catalogSequence) || lock.catalogSequence < 1 || !str(lock.catalogDigest, HEX)) return false;
  var seen = new Set();
  return ai(lock.packages) && lock.packages.length > 0 && lock.packages.every(p => exact(p, PK) && str(p.id, ID) && str(p.version, VER) && str(p.rawSha256, HEX) && Number.isSafeInteger(p.rawBytes) && p.rawBytes >= 1 && !seen.has(p.id) && seen.add(p.id) !== undefined) && lock.digest === lockDigest(lock);
 } catch (e) { return false; }
}
 
function validate(d) {
 try {
  if (!exact(d, DK) || d.schemaVersion !== 2 || !revOk(d.revision) || d.activeThemeId !== "builtin.native" && !isId(d.activeThemeId)) return false;
  if (d.lock === null ? d.activeThemeId !== "builtin.native" : !validateLock(d.lock) || d.lock.themeId !== d.activeThemeId) return false;
  if (d.previous !== null && !validateLock(d.previous)) return false;
  if (d.lock !== null && d.previous !== null && d.lock.digest === d.previous.digest) return false; return runtimeOk(d.runtime) && settingsOk(d.settings);
 } catch (e) { return false; }
}
 
function ruleOk(key, r) {
 if (!obj(r) || !sv(r.type)) return false;
 if (r.type === "boolean") return exact(r, ["type"]);
 if (r.type === "enum") return exact(r, ["type", "values"]) && (arrOk(r.values, sv) || arrOk(r.values, Number.isSafeInteger)) && uniq(r.values);
 if (r.type !== "number" && r.type !== "integer") return false;
 var lg = has(r, "legacy");
 if (!exact(r, lg ? ["type", "min", "max", "legacy"] : ["type", "min", "max"]) || !Number.isFinite(r.min) || !Number.isFinite(r.max) || r.min > r.max) return false;
 return !lg || (key === "density" && arrOk(r.legacy, sv));
}
function valOk(r, v) {
 if (r.type === "boolean") return typeof v === "boolean";
 if (r.type === "enum") return evOk(v) && r.values.indexOf(v) >= 0;
 if (r.type === "number") return typeof v === "number" && Number.isFinite(v) && v >= r.min && v <= r.max || ai(r.legacy) && sv(v) && r.legacy.indexOf(v) >= 0;
 return r.type === "integer" && Number.isInteger(v) && v >= r.min && v <= r.max;
}
var valsOk = (f, v) => obj(v) && keys(v).length === keys(f).length && keys(f).every(k => has(v, k) && valOk(f[k], v[k]));
function validateSchemaAsset(s) {
 try {
  if (!exact(s, SK) || s.schema !== 1 || !isId(s.key) || !obj(s.fields)) return false;
  var ks = keys(s.fields);
  if (ks.length < 1 || !ks.every(k => ruleOk(k, s.fields[k])) || !valsOk(s.fields, s.defaults)) return false;
  return exact(s.stats, ["metrics"]) && arrOk(s.stats.metrics, m => str(m, MET)) && uniq(s.stats.metrics);
 } catch (e) { return false; }
}
var validateSettings = (s, v) => { try { return validateSchemaAsset(s) && valsOk(s.fields, v); } catch (e) { return false; } };








var SETTINGS_MIGRATIONS = { snowtale: { add: { aiWeatherEnabled: false, pointerWindEnabled: false } } };
function migrateSettings(s, v) {
 try {
  if (!validateSchemaAsset(s)) return { ok: false, error: "corrupt_config" };
  if (validateSettings(s, v)) return { ok: true, value: v, changed: false };
  if (!obj(v)) return { ok: false, error: "corrupt_config" };
  var mig = has(SETTINGS_MIGRATIONS, s.key) ? SETTINGS_MIGRATIONS[s.key] : null;
  if (!mig) return { ok: false, error: "corrupt_config" };
  var add = keys(mig.add), S = keys(s.fields);
  var unknown = keys(v).filter(k => !S.includes(k)), missing = S.filter(k => !has(v, k));
  if (unknown.length === 0 && missing.length > 0 && missing.every(k => add.includes(k))) {
   var up = Object.assign({}, v);
   missing.forEach(k => { up[k] = s.defaults[k]; });
   return validateSettings(s, up) ? { ok: true, value: up, changed: true } : { ok: false, error: "corrupt_config" };
  }
  if (missing.length === 0 && unknown.length > 0 && unknown.every(k => add.includes(k))) {
   if (!unknown.every(k => v[k] === mig.add[k])) return { ok: true, value: v, changed: false, incompatible: true };
   var down = {};
   keys(v).forEach(k => { if (!add.includes(k)) down[k] = v[k]; });
   return validateSettings(s, down) ? { ok: true, value: down, changed: true } : { ok: false, error: "corrupt_config" };
  }
  return { ok: false, error: "corrupt_config" };
 } catch (e) { return { ok: false, error: "corrupt_config" }; }
}
var revReq = (q, ks) => exact(q, ks) && q.protocol === 1 && revOk(q.expectedRevision);
 
function validateApply(q) {
 try {
  if (!revReq(q, RK.concat(["candidate"]))) return false;
  var c = q.candidate;
  if (!exact(c, CK) || c.activeThemeId !== "builtin.native" && !isId(c.activeThemeId)) return false; return runtimeOk(c.runtime) && settingsOk(c.settings);
 } catch (e) { return false; }
}
 
var CK2 = RK.concat(["themeId", "lock", "settings"]);
var validateCommit = q => { try { return (revReq(q, RK.concat(["themeId", "lock"])) || revReq(q, CK2) && obj(q.settings)) && isId(q.themeId) && validateLock(q.lock); } catch (e) { return false; } };
var validateRollback = q => { try { return revReq(q, RK); } catch (e) { return false; } };
 
var validatePrune = q => { try { return revReq(q, RK.concat(["themeId"])) && isId(q.themeId); } catch (e) { return false; } };
 
var base = (doc, id) => ({ schemaVersion: 2, revision: doc.revision, activeThemeId: id, lock: doc.lock, previous: doc.previous, runtime: doc.runtime, settings: doc.settings });
function applyDoc(doc, q, schemas) {
 try {
  if (!validate(doc) || !validateApply(q)) return null;
  var c = q.candidate;
  if (c.activeThemeId !== doc.activeThemeId && c.activeThemeId !== "builtin.native") return null;
  var next = base(doc, c.activeThemeId); next.runtime = c.runtime; next.settings = c.settings;
  if (c.activeThemeId === "builtin.native" && doc.activeThemeId !== "builtin.native") { next.previous = doc.lock; next.lock = null; }
  if (!keys(c.settings).every(k => { var b = has(doc.settings, k) ? doc.settings[k] : undefined; return b !== undefined && ser(b, false) === ser(c.settings[k], false) || validateSettings(obj(schemas) ? schemas[k] : null, c.settings[k]); })) return null;
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
 
function commitDoc(doc, themeId, lock, settings) {
 try {
  if (!validate(doc) || !isId(themeId) || !validateLock(lock)) return null;
  var next = base(doc, themeId); next.lock = lock; next.previous = doc.lock !== null && doc.lock.digest !== lock.digest ? doc.lock : doc.previous;
  if (next.previous !== null && next.previous.digest === lock.digest) next.previous = null;
  if (obj(settings) && !has(doc.settings, themeId)) { next.settings = Object.assign({}, doc.settings); next.settings[themeId] = settings; }
  if (!revOk(next.revision) || next.revision >= MAXR) return null;
  next.revision++;
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
 
function prunePreviousDoc(doc, themeId) {
 try {
 if (!validate(doc) || !isId(themeId) || doc.previous === null || doc.previous.themeId !== themeId) return null;
 var next = base(doc, doc.activeThemeId); next.previous = null;
 return validate(next) ? next : null;
 } catch (e) { return null; }
}
 
function rollbackDoc(doc) {
 try {
  if (!validate(doc) || doc.previous === null) return null;
  var next = base(doc, doc.previous.themeId); next.lock = doc.previous; next.previous = doc.lock;
  return validate(next) ? next : null;
 } catch (e) { return null; }
}
var defaults = () => ({ schemaVersion: 2, revision: 0, activeThemeId: "builtin.native", lock: null, previous: null, runtime: { quality: "adaptive" }, settings: {} });
var catalog = () => JSON.parse(JSON.stringify(CATALOG));
function zuThemeContract() {
 return { schemaVersion: 2, catalog, defaults, validate, validateLock, validateSchemaAsset, validateSettings, migrateSettings, validateApply, validateCommit, validateRollback, validatePrune, canonicalJson, lockDigest, applyDoc, commitDoc, rollbackDoc, prunePreviousDoc };
}
module.exports = { zuThemeContract, parseThemeJson };
