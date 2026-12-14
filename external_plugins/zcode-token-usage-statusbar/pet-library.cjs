/* ZCode Pet v2 宠物素材库 · 解析分片（specs/pet-library.md；冻结合同 §2/§4/§5/§9）。
 *
 * 职责：安装命令 / 详情页链接 / 裸 slug 的纯解析、petdex 安装脚本的惰性资源对提取、
 * 严格 JSON 解析与 pet.json manifest 校验。零依赖、零副作用、零网络、零磁盘：
 * 本分片产生的 plan 永不含 URL——在线资源 URL 只由 03-fetch（D）按 PROVIDERS 固定
 * 模板或 parsePetdexScript 的输出发起，且都要再过主机白名单。
 *
 * 转写来源：开发包 prototype/pet-core.cjs（参考实现）+ 2026-12-02 画廊实抓证据
 * （install-command.mjs、install-pet.sh 官方用法行、petdex 安装脚本的公开形态）。证据文本只有 MIT 部分
 * 存入 tests/fixtures/pet-gallery/；画廊 manifest、petdex 脚本与 openai/skills 合同文档原文不入库。
 * 与参考实现的差异按合同 §9 落实，函数注释逐条标注。
 *
 * 错误：一律 throw petErr(code[, detail])，code ∈ PET_ERR（全链唯一错误码表，合同 §4）。
 * 调用方捕获后装进 {ok:false, error, stage, detail} 回执信封；message 仅作日志。
 * 导出接线归 06-service（合同 §2）：本分片不写 module.exports。 */
'use strict';

/* 全链唯一错误码（合同 §4，按 stage 分组注释）。键=值（恒等映射），消费方
 * petErr(PET_ERR.xxx)。新增错误码须先改冻结合同，不得就地加。 */
const PET_ERR = Object.freeze({
  /* parse */
  empty: "empty",
  too_long: "too_long",
  multiline: "multiline",
  control_char: "control_char",
  second_command: "second_command",
  unsupported_input: "unsupported_input",
  bad_id: "bad_id",
  unsupported_flag: "unsupported_flag",
  duplicate_flag: "duplicate_flag",
  bad_raw_base: "bad_raw_base",
  mixed_refs: "mixed_refs",
  unsafe_url: "unsafe_url",
  unsupported_host: "unsupported_host",
  unsupported_provider: "unsupported_provider",
  ambiguous_pair: "ambiguous_pair",
  script_too_large: "script_too_large",
  /* fetch */
  network: "network",
  timeout: "timeout",
  http_error: "http_error",
  too_large: "too_large",
  redirect_rejected: "redirect_rejected",
  /* verify */
  bad_json: "bad_json",
  duplicate_json_key: "duplicate_json_key",
  proto_key: "proto_key",
  manifest_not_object: "manifest_not_object",
  manifest_conflict: "manifest_conflict",
  manifest_bad_field: "manifest_bad_field",
  unknown_manifest_key: "unknown_manifest_key",
  unsafe_sheet_path: "unsafe_sheet_path",
  bad_sprite_version: "bad_sprite_version",
  manifest_atlas_mismatch: "manifest_atlas_mismatch",
  bad_atlas: "bad_atlas",
  id_mismatch: "id_mismatch",
  hash_mismatch: "hash_mismatch",
  size_mismatch: "size_mismatch",
  bad_image: "bad_image",
  animated_image: "animated_image",
  bad_zip: "bad_zip",
  /* store */
  exists: "exists",
  conflict: "conflict",
  limit: "limit",
  not_found: "not_found",
  corrupt: "corrupt",
  unsupported_schema: "unsupported_schema",
  io_error: "io_error",
  /* 任务 / 请求 */
  busy: "busy",
  cancelled: "cancelled",
  invalid: "invalid",
  token_expired: "token_expired",
  token_invalid: "token_invalid",
  unsupported: "unsupported",
});

/* 固定 provider 路由模板与主机白名单（合同 §8/§9）。这里只有常量与语法信息，
 * 不是可发请求的端点对象；03-fetch 按模板自行拼 URL 并逐跳重验。 */
const PROVIDERS = Object.freeze({
  hosts: Object.freeze(["raw.githubusercontent.com", "petdex.dev", "assets.petdex.dev", "codexpet.top", "codex-pets.net"]),
  "awesome-codex-pet": Object.freeze({
    keyPrefix: "acp",
    rawHost: "raw.githubusercontent.com",
    rawPathPrefix: "/legeling/awesome-codex-pet/",
    refRule: /^(?:main|[0-9a-f]{40})$/,   // 合同 §9：只认 main 或完整 40 位 SHA（上游生成器允许任意 ref，有意收紧）
    indexTemplate: "/legeling/awesome-codex-pet/<ref>/install-manifest.json",
    manifestTemplate: "/legeling/awesome-codex-pet/<ref>/pets/<id>/pet.json",
    atlasTemplate: "/legeling/awesome-codex-pet/<ref>/pets/<id>/spritesheet.webp",
  }),
  "petdex": Object.freeze({
    keyPrefix: "petdex",
    scriptTemplate: "https://petdex.dev/install/<id>",
    assetHost: "assets.petdex.dev",
    assetReferer: "https://petdex.dev/",   // 真实安装脚本带 -e referer（2026-12-02 boba 脚本）；固定常量，非用户输入
    /* 两种实证形态并存（boba=curated/-v2、mochi=pets/<slug>-<hash>/经典名），后缀必须成对 */
    pairForms: Object.freeze([
      Object.freeze(["petjson.json", "sprite.webp"]),
      Object.freeze(["petjson-v2.json", "sprite-v2.webp"]),
    ]),
  }),
  /* codex-pets.net（npm codex-pets 0.3.0 源码实证，2026-12-03）：share-data 查 id/元数据，
   * downloadUrl 缺省 /api/pets/<id>/download，ZIP 内恰 pet.json + spritesheet.webp（V1/V2 同尺寸判定）。 */
  "codex-pet-share": Object.freeze({
    keyPrefix: "cxp",
    apiBase: "https://codex-pets.net",
    shareTemplate: "https://codex-pets.net/api/pets/<id>/share-data",
    downloadTemplate: "https://codex-pets.net/api/pets/<id>/download",
  }),
});

/* 统一错误工厂：{code, detail?, message}。字符串 detail 去控制字符并截 120
 * （合同 §3：detail 是 ≤120 字符安全串，信封直接透传，所以必须在工厂里消毒，
 * 不能只消毒 message）；非字符串（如 exists 的 {key,...}）原样透传，由服务层序列化。 */
function petErr(code, detail) {
  const safe = typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120) : detail;
  const e = new Error(code + (typeof detail === "string" && safe ? ": " + safe : code));
  e.code = code;
  if (detail !== undefined) e.detail = safe;
  return e;
}

/* 内部键（合同 §5）：provider→前缀映射 + NFKC/小写折叠。键只作目录名与索引主键，
 * 永不由不可信路径拼出；不合键语法的输入一律 bad_id。 */
function isPetKey(s) {
  return typeof s === "string" && /^(?:acp|petdex|local|cxp)-[a-z0-9][a-z0-9_-]{0,118}$/.test(s);
}
function petKeyOf(provider, id) {
  const prefix = provider === "awesome-codex-pet" ? "acp" : provider === "petdex" ? "petdex" : provider === "codex-pet-share" ? "cxp" : provider === "local" ? "local" : null;
  if (!prefix) throw petErr("bad_id", "provider");
  const key = prefix + "-" + (typeof id === "string" ? id.normalize("NFKC").toLowerCase() : "");
  if (!isPetKey(key)) throw petErr("bad_id");
  return key;
}

/* id 安全校验：[a-z0-9-]、≤128、不以 - 结尾、NFKC 恒等（拒全角/同形字非规范形式）、
 * Windows 保留名拒绝（整体或 slug 首段；合同 fixture 要求 con--x 也拒，比 Windows
 * 实际语义更严，有意 fail-closed）。不含 codex 双段结构校验——那是各 provider 语法层的事。 */
function safePetId(id) {
  if (typeof id !== "string" || id.length < 1 || id.length > 128) return false;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || id.charCodeAt(id.length - 1) === 45) return false;
  if (id.normalize("NFKC") !== id) return false;
  const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  if (reserved.test(id)) return false;
  const dd = id.indexOf("--");
  if (dd > 0 && reserved.test(id.slice(0, dd))) return false;
  return true;
}

/* id 显式归一化（仅本地导入）：NFKC → 小写 → 非 [a-z0-9]+ 连跑折叠为 - → 掐头尾 - → 截 128。
 * 归一结果仍须过 safePetId 全量校验（含 Windows 保留名与 NFKC 恒等），归一不出合法 id 返回 null。 */
function petNormalizePetId(raw) {
  if (typeof raw !== "string") return null;
  let s = raw.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "");
  if (s.length > 128) s = s.slice(0, 128);
  s = s.replace(/-+$/, "");
  if (!s || !safePetId(s)) return null;
  return s;
}

/* 图集版本只由尺寸判定（合同 §5）：V1=1536×1872（9 行）、V2=1536×2288（11 行）。
 * 其余一律 bad_atlas，绝不静默猜测。 */
function atlasVersion(w, h) {
  if (w === 1536 && h === 1872) return 1;
  if (w === 1536 && h === 2288) return 2;
  throw petErr("bad_atlas");
}

/* ---------- 严格 JSON（合同 §9：拒重复键 / 原型污染键 / NaN·Infinity） ---------- */
/* 手写递归下降解析器：JSON.parse 的 reviver 看不到已被折叠的重复键，1e999 会静默
 * 变 Infinity，只能文法级拒绝。深度帽 64 防 hostile 嵌套爆栈。 */
function parsePetJson(text) {
  if (typeof text !== "string" || !text.length) throw petErr("bad_json");
  let pos = 0;
  const fail = () => { throw petErr("bad_json"); };
  function ws() {
    while (pos < text.length) {
      const c = text.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) pos++;
      else break;
    }
  }
  function value(depth) {
    if (depth > 64) throw petErr("bad_json", "depth");
    ws();
    if (pos >= text.length) fail();
    const c = text[pos];
    if (c === "{") return objValue(depth);
    if (c === "[") return arrValue(depth);
    if (c === '"') return strValue();
    if (c === "t" && text.startsWith("true", pos)) { pos += 4; return true; }
    if (c === "f" && text.startsWith("false", pos)) { pos += 5; return false; }
    if (c === "n" && text.startsWith("null", pos)) { pos += 4; return null; }
    if (c === "-" || (c >= "0" && c <= "9")) return numValue();
    fail();
  }
  function objValue(depth) {
    pos++;   // '{'
    const out = {};
    const seen = new Set();
    ws();
    if (pos < text.length && text[pos] === "}") { pos++; return out; }
    for (;;) {
      ws();
      if (pos >= text.length || text[pos] !== '"') fail();
      const key = strValue();
      if (seen.has(key)) throw petErr("duplicate_json_key", key);
      seen.add(key);
      if (key === "__proto__" || key === "constructor" || key === "prototype") throw petErr("proto_key", key);
      ws();
      if (pos >= text.length || text[pos] !== ":") fail();
      pos++;
      out[key] = value(depth + 1);
      ws();
      if (pos >= text.length) fail();
      if (text[pos] === ",") { pos++; continue; }
      if (text[pos] === "}") { pos++; return out; }
      fail();
    }
  }
  function arrValue(depth) {
    pos++;   // '['
    const out = [];
    ws();
    if (pos < text.length && text[pos] === "]") { pos++; return out; }
    for (;;) {
      out.push(value(depth + 1));
      ws();
      if (pos >= text.length) fail();
      if (text[pos] === ",") { pos++; continue; }
      if (text[pos] === "]") { pos++; return out; }
      fail();
    }
  }
  function strValue() {
    pos++;   // opening quote
    let out = "";
    for (;;) {
      if (pos >= text.length) fail();
      const c = text[pos];
      if (c === '"') { pos++; return out; }
      if (c === "\\") {
        pos++;
        if (pos >= text.length) fail();
        const e = text[pos];
        if (e === '"' || e === "\\" || e === "/") { out += e; pos++; continue; }
        if (e === "b") { out += "\b"; pos++; continue; }
        if (e === "f") { out += "\f"; pos++; continue; }
        if (e === "n") { out += "\n"; pos++; continue; }
        if (e === "r") { out += "\r"; pos++; continue; }
        if (e === "t") { out += "\t"; pos++; continue; }
        if (e === "u") {
          const hex = text.slice(pos + 1, pos + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail();
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 5;
          continue;
        }
        fail();
      }
      if (text.charCodeAt(pos) < 0x20) fail();
      out += c;
      pos++;
    }
  }
  const numRe = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;   // sticky，避免大文本反复 slice
  function numValue() {
    numRe.lastIndex = pos;
    const m = numRe.exec(text);
    if (!m || !m[0]) fail();
    const n = Number(m[0]);
    if (!Number.isFinite(n)) throw petErr("bad_json", "non-finite number");   // 1e999 → Infinity，文法合法但值非法
    pos += m[0].length;
    return n;
  }
  const out = value(0);
  ws();
  if (pos !== text.length) fail();   // 顶层值后不得有余文（含 BOM——\uFEFF 不是空白）
  return out;
}

/* manifest 校验（合同 §5/§9）。dims={width,height} 缺省则跳过尺寸对账；在线来源
 * 声明与实际不一致一律拒绝（manifest_atlas_mismatch），缺版本的历史 V2 仅本地导入
 * 显式 allowLegacyV2 时规范化（返回带 legacyV2Normalized:true，服务层转 warnings）。
 * 违规 id 同样仅本地导入显式 allowIdNormalize 时归一化（先按 id 自身、不行再按
 * displayName，返回带 idNormalized:true），在线渠道不传、行为零变化。 */
/* 合同 §9 冻结七键（含 pet_id/display_name 旧别名）：校验与渠道边界归一化共用同一集合（单一事实源）。
 * codex-pet-share 的上游 pet.json 带画廊自有字段（如 kind），在渠道适配层经 petNormalizeManifestKeys
 * 重建为只含允许键的清单后再进校验链——validator 的未知键拒绝语义保持全 provider 一致，不放宽。 */
const PET_MANIFEST_ALLOWED_KEYS = new Set(["id", "pet_id", "displayName", "display_name", "description", "spritesheetPath", "spriteVersionNumber"]);

function petNormalizeManifestKeys(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw petErr("manifest_not_object");
  const out = {};
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (PET_MANIFEST_ALLOWED_KEYS.has(keys[i])) out[keys[i]] = obj[keys[i]];
  }
  return out;
}

function validatePetManifest(obj, dims, opts) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw petErr("manifest_not_object");
  /* 未知顶层键拒绝（detail 带键名）；允许集 = 合同 §9 冻结七键（含 pet_id/display_name 旧别名） */
  /* 用 Set 而不是普通对象：普通对象查表会把 toString / hasOwnProperty / valueOf 这类继承来的键名当成「已知」
   * （第一轮审查 J-R1-MAIN-10） */
  const allowed = PET_MANIFEST_ALLOWED_KEYS;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (!allowed.has(keys[i])) throw petErr("unknown_manifest_key", keys[i]);
  }
  if (obj.id != null && obj.pet_id != null && obj.id !== obj.pet_id) throw petErr("manifest_conflict");
  let id = obj.id != null ? obj.id : obj.pet_id;
  const displayName = obj.displayName != null ? obj.displayName : obj.display_name != null ? obj.display_name : id;
  let idNormalized = false;
  if (!safePetId(id)) {
    /* 仅本地导入（allowIdNormalize）显式归一化：先按 id 自身，归一不出再按 displayName 兜底
     * （displayName 在上行走 id 兜底值时与 id 同源，兜底自然同败）；在线渠道不传、原 throw 保留。 */
    if (!opts || !opts.allowIdNormalize) throw petErr("manifest_bad_field", "id");
    let nid = petNormalizePetId(typeof id === "string" ? id : null);
    if (nid == null) nid = petNormalizePetId(displayName);
    if (nid == null) throw petErr("manifest_bad_field", "id");
    id = nid;
    idNormalized = true;
  }
  /* displayName：≤120、去首尾空格非空、禁控制字符与双向/隐形控制符
   * （C0/C1、U+202A-202E、U+2066-2069、U+200B-200F、U+2060-2064、U+FEFF、行/段分隔符 U+2028/U+2029，合同 §9；
   * C1 与 U+2028/2029 由第一轮审查 J-R1-MAIN-14 补上） */
  const unsafeText = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
  if (typeof displayName !== "string" || !displayName.trim() || displayName.length > 120 || unsafeText.test(displayName)) {
    throw petErr("manifest_bad_field", "displayName");
  }
  let description = "";
  if (obj.description != null) {
    /* description 与 displayName 同等对待：类型、控制/双向/隐形控制符（合同 §9），仅多 500 截断 */
    if (typeof obj.description !== "string" || unsafeText.test(obj.description)) {
      throw petErr("manifest_bad_field", "description");
    }
    description = obj.description.slice(0, 500);
  }
  const sp = obj.spritesheetPath != null ? obj.spritesheetPath : "spritesheet.webp";
  if (sp !== "spritesheet.webp" && sp !== "spritesheet.png" && sp !== "sprite.webp") throw petErr("unsafe_sheet_path");
  let version = obj.spriteVersionNumber;
  if (version !== undefined && version !== 1 && version !== 2) throw petErr("bad_sprite_version");
  let legacyNormalized = false;
  if (dims && dims.width !== undefined && dims.height !== undefined) {
    const actual = atlasVersion(dims.width, dims.height);
    if (version === undefined && actual === 2 && opts && opts.allowLegacyV2) { version = 2; legacyNormalized = true; }
    if ((version === undefined ? 1 : version) !== actual) throw petErr("manifest_atlas_mismatch");
  }
  const out = { id: id, displayName: displayName, description: description, spritesheetPath: sp, spriteVersionNumber: version === undefined ? 1 : version };
  if (legacyNormalized) out.legacyV2Normalized = true;
  if (idNormalized) out.idNormalized = true;
  return out;
}

/* ---------- petdex 安装脚本（惰性文本）的资源对提取 ---------- */
/* 只从文本抽 assets.petdex.dev 的 URL 并逐个过白名单校验；脚本里其它 URL
 * （如真实 boba 脚本头部的 petdex.dev 详情链接）是惰性文本，忽略不拒。
 * 资源对必须：manifest 与 image 各恰一个、后缀成对（-v2 同有同无）、同目录、查询串一致。
 * 未观测的后缀（-v1/-v3/…）不进白名单 → 找不到配对 → ambiguous_pair，fail-closed。 */
function parsePetdexScript(text) {
  if (typeof text !== "string" || text.length > 2 * 1024 * 1024) throw petErr("script_too_large");
  const raws = [];
  const re = /https:\/\/assets\.petdex\.dev\/[^\s"'<>\\]+/g;
  let m;
  while ((m = re.exec(text))) {
    if (raws.indexOf(m[0]) < 0) raws.push(m[0]);
  }
  const manifests = [];
  const images = [];
  for (let i = 0; i < raws.length; i++) {
    const u = petParseHttpsUrl(raws[i], [PROVIDERS.petdex.assetHost]);
    const last = u.pathname.slice(u.pathname.lastIndexOf("/") + 1);
    if (last === "petjson.json" || last === "petjson-v2.json") manifests.push(u);
    else if (last === "sprite.webp" || last === "sprite-v2.webp") images.push(u);
  }
  if (manifests.length !== 1 || images.length !== 1) throw petErr("ambiguous_pair");
  const man = manifests[0];
  const img = images[0];
  const manV2 = man.pathname.endsWith("petjson-v2.json");
  const imgV2 = img.pathname.endsWith("sprite-v2.webp");
  if (manV2 !== imgV2) throw petErr("ambiguous_pair");
  const dir = (u) => u.pathname.slice(0, u.pathname.lastIndexOf("/"));
  if (dir(man) !== dir(img) || man.search !== img.search) throw petErr("ambiguous_pair");
  return { provider: "petdex", kind: "pair", manifestUrl: man.href, imageUrl: img.href };
}

/* ---------- 安装命令 / 链接解析 ---------- */
/* plan 形状（合同 §3/§9 + C P0 §5）：{provider, kind, id, ref?, replaceRequested,
 * requiresProviderConfirmation}，provider/kind 在「裸简单 slug 待确认」时为 null。
 * 裸 slug 的 provider 归属：pet--author 双段语法唯一指向 awesome-codex-pet（参考
 * 实现 pet-core.test.cjs:2 同语义），直接给 acp plan；纯简单 slug 才 provider 歧义，
 * 返回 requiresProviderConfirmation:true，由渲染端带 provider 走 parsePetInputAs 重发。 */
function petParsePrevalidate(text) {
  if (typeof text !== "string") throw petErr("unsupported_input");
  /* 上限 4096：字符数与 UTF-8 字节双重帽（合同 §9；usage-detail 先例：多字节文本字符数可能达标而字节超限） */
  if (text.length > 4096 || Buffer.byteLength(text, "utf8") > 4096) throw petErr("too_long");
  if (/[\r\n]/.test(text)) throw petErr("multiline");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw petErr("control_char");
  const s = text.trim();
  if (!s) throw petErr("empty");
  return s;
}
function petParseHttpsUrl(raw, hosts) {
  if (typeof raw !== "string" || raw.length > 2048 || !raw.startsWith("https://")) throw petErr("unsafe_url");
  if (/[\u0000-\u0020\u007f\\]/.test(raw)) throw petErr("unsafe_url");
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) throw petErr("unsafe_url");   // 编码点段/编码反斜杠/编码 NUL/编码 %
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(raw.slice(8))) throw petErr("unsafe_url");   // 明文 . / .. 段（跳过 "https://"）
  if (raw.slice(8).split(/[/?#]/, 1)[0].indexOf(":") >= 0) throw petErr("unsafe_url");   // 显式端口（含 :443）：new URL() 归一化后看不出来（J-R1-MAIN-09）
  let u;
  try { u = new URL(raw); } catch (e) { throw petErr("unsafe_url"); }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) throw petErr("unsafe_url");
  if (hosts.indexOf(u.hostname) < 0) throw petErr("unsupported_host", u.hostname);
  return u;
}
/* --raw-base 与历史 shell 的 raw URL 都必须钉在 legeling/awesome-codex-pet 的
 * main 或 40 位 SHA 上（合同 §9）；主机不对 → unsupported_host，路径/ref 不对 → bad_raw_base。 */
function petParseSourceRef(raw) {
  const u = petParseHttpsUrl(raw, ["raw.githubusercontent.com"]);
  const m = u.pathname.match(/^\/legeling\/awesome-codex-pet\/(main|[0-9a-f]{40})$/);
  if (!m || u.search) throw petErr("bad_raw_base");
  return m[1];
}
function petParseAcpPlan(id, ref, replaceRequested) {
  return { provider: "awesome-codex-pet", kind: "pair", id: id, ref: ref || "main", replaceRequested: !!replaceRequested, requiresProviderConfirmation: false };
}
function petParsePetdexPlan(id) {
  return { provider: "petdex", kind: "petdex-script", id: id, replaceRequested: false, requiresProviderConfirmation: false };
}
function petParseSharePlan(id) {
  return { provider: "codex-pet-share", kind: "share-zip", id: id, replaceRequested: false, requiresProviderConfirmation: false };
}
function parsePetInput(text) {
  const s = petParsePrevalidate(text);
  /* 1) codex npm（@legeling/codex-pet[@semver] / cpet / codex-pet，官方生成器 install-command.mjs 形态）。
   *    整体锚定匹配：分号/反引号/命令替换/重定向根本进不了任何已知形态。flag 仅
   *    --force（覆盖提示，真正覆盖仍由 token+replaceApproved 决定）、--no-stats（惰性，
   *    我们永不发统计）、--raw-base <固定 trusted repo 的 main|40hex URL>。 */
  let m = s.match(/^(?:(?:npx(?: --yes| -y)? @legeling\/codex-pet(?:@[0-9]+\.[0-9]+\.[0-9]+)?|cpet|codex-pet) install )?([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*--[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)((?: +[^ \t]+)*)$/);
  if (m) {
    let ref = "main";
    let replaceRequested = false;
    /* flag 严格逐 token 校验：未知 → unsupported_flag、重复 → duplicate_flag、
     * --raw-base 缺值 → bad_raw_base；这样错误码比「整体不匹配」精确。 */
    const flags = m[2].trim().split(/ +/).filter(Boolean);
    const seen = new Set();
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      if (/[;&|`<>()$]/.test(f)) throw petErr("second_command", f);   // 重定向/管道/命令替换借 flag 位混入
      if (seen.has(f)) throw petErr("duplicate_flag", f);
      seen.add(f);
      if (f === "--raw-base") {
        i++;
        if (i >= flags.length) throw petErr("bad_raw_base", "missing value");
        ref = petParseSourceRef(flags[i]);
      } else if (f === "--force") {
        replaceRequested = true;   // 仅 UI 提示；真正覆盖由 token + replaceApproved 决定
      } else if (f !== "--no-stats") {   // 惰性：我们永不发画廊安装统计
        throw petErr("unsupported_flag", f);
      }
    }
    if (!safePetId(m[1])) throw petErr("bad_id");
    return petParseAcpPlan(m[1], ref, replaceRequested);
  }
  /* 2) petdex CLI（petdex-docs.html 实证：petdex install <名> / npx [-y] [--yes] petdex[@semver] install <名>） */
  m = s.match(/^(?:npx(?: --yes| -y)? petdex(?:@latest|@[0-9]+\.[0-9]+\.[0-9]+)? install |petdex install )([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)$/);
  if (m) {
    if (!safePetId(m[1])) throw petErr("bad_id");
    return petParsePetdexPlan(m[1]);
  }
  /* 2.5) codex-pets CLI（npm codex-pets 0.3.0 源码实证：npx [-y] [--yes] codex-pets[@latest|@semver] add <slug>；
   *    上游 slug 语法 ^[a-z0-9]+(-[a-z0-9]+)*$，safePetId 恒等收紧） */
  m = s.match(/^(?:npx(?: --yes| -y)? codex-pets(?:@latest|@[0-9]+\.[0-9]+\.[0-9]+)? add |codex-pets add )([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)$/);
  if (m) {
    if (!safePetId(m[1])) throw petErr("bad_id");
    return petParseSharePlan(m[1]);
  }
  /* 3) petdex curl 一键脚本（文档实证：curl -sSf https://petdex.dev/install/<名> | sh；bash 同型） */
  m = s.match(/^curl (?:-sSf|-fsSL) (https:\/\/petdex\.dev\/(?:zh\/)?install\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)) \| (?:sh|bash)$/);
  if (m) {
    if (!safePetId(m[2])) throw petErr("bad_id");
    return petParsePetdexPlan(m[2]);
  }
  /* 4) 历史 shell（install-pet.sh 官方用法行的惰性语法；--proto/--tlsv1.2、--force、
   *    --no-stats、--raw-base 全部按数据接受，绝不执行——上游脚本 install-pet.sh:112-157
   *    真实支持这些 flag）。URL 内 ref 与 --raw-base 指向不同 revision → mixed_refs。 */
  m = s.match(/^curl -fsSL(?: --proto '=https' --tlsv1\.2)? (https:\/\/raw\.githubusercontent\.com\/legeling\/awesome-codex-pet\/(main|[0-9a-f]{40})\/scripts\/install-pet\.sh) \| bash -s --(?: --raw-base ([^ \t]+))?((?: --(?:force|no-stats))*) ([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*--[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)$/);
  if (m) {
    let ref = m[2];
    if (m[3] !== undefined) {
      ref = petParseSourceRef(m[3]);
      if (ref !== m[2]) throw petErr("mixed_refs");
    }
    let replaceRequested = false;
    const shellFlags = m[4].trim().split(/ +/).filter(Boolean);
    const shellSeen = new Set();
    for (let i = 0; i < shellFlags.length; i++) {
      const f = shellFlags[i];
      if (shellSeen.has(f)) throw petErr("duplicate_flag", f);
      shellSeen.add(f);
      if (f === "--force") replaceRequested = true;
      else if (f !== "--no-stats") throw petErr("unsupported_flag", f);
    }
    if (!safePetId(m[5])) throw petErr("bad_id");
    return petParseAcpPlan(m[5], ref, replaceRequested);
  }
  /* 5) 裸 slug：双段 → provider 语法唯一，直接 acp；简单式 → provider 歧义，待确认 */
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) {
    if (!safePetId(s)) throw petErr("bad_id");
    return petParseAcpPlan(s, "main", false);
  }
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) {
    if (!safePetId(s)) throw petErr("bad_id");
    return { provider: null, kind: null, id: s, replaceRequested: false, requiresProviderConfirmation: true };
  }
  /* 6) URL 形态。先识别历史画廊 codex-pets.net（不在主机白名单内、永不联网，
   *    识别即 unsupported_provider）；http:// 交给 petParseHttpsUrl 按协议违规回
   *    unsafe_url。codexpet.top 详情页只认 https://codexpet.top/pets/<slug--author>
   *    （合同 §9：A 实测 /zh/pets/… 404，www 不收）；petdex 详情/安装链接可带 zh/。 */
  if (/^https?:\/\//.test(s)) {
    if (/^https?:\/\/(?:www\.)?codex-pets\.net\//i.test(s)) throw petErr("unsupported_provider", "codex-pets.net");
    const u = petParseHttpsUrl(s, PROVIDERS.hosts);
    if (u.hostname === "petdex.dev") {
      m = u.pathname.match(/^\/(?:zh\/)?(?:pets|install)\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
      if (m && !u.search) {
        if (!safePetId(m[1])) throw petErr("bad_id");
        return petParsePetdexPlan(m[1]);
      }
    } else if (u.hostname === "codexpet.top") {
      m = u.pathname.match(/^\/pets\/([a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*)\/?$/);
      if (m && !u.search) {
        if (!safePetId(m[1])) throw petErr("bad_id");
        return petParseAcpPlan(m[1], "main", false);
      }
    } else if (u.hostname === "codex-pets.net" || u.hostname === "www.codex-pets.net") {
      throw petErr("unsupported_provider", u.hostname);
    }
    throw petErr("unsupported_input");
  }
  /* 6.5) curl … <url> | sh|bash 形态（不含其它 shell 元字符）：在兜底前先对 URL 做
   *      https 协议与主机白名单校验——非 https（含协议相对 //host）抛 unsafe_url，
   *      主机不在允许列表抛 unsupported_host，避免落入第 7 步因含 '|' 误报 second_command。
   *      主机合法但参数/形状没命中步骤 2~4（如非官方的 -sSL）→ 同样只有一条命令，
   *      报 unsupported_input（「暂不支持这种写法」），不落回第 7 步误报 second_command。 */
  m = s.match(/^curl\s+([^;&|`<>()$]+?)\s*\|\s*(?:sh|bash)(?:\s+-s\s+--[^;&|`<>()$]*)?$/);
  if (m) {
    const parts = m[1].trim().split(/\s+/);
    let galleryUrl = false;
    for (let i = 0; i < parts.length; i++) {
      let tok = parts[i];
      if (tok.length >= 2 && ((tok[0] === "'" && tok[tok.length - 1] === "'") || (tok[0] === '"' && tok[tok.length - 1] === '"'))) {
        tok = tok.slice(1, -1);
      }
      if (/^(?:[a-z][a-z0-9+.-]*:\/\/|\/\/)/i.test(tok)) {
        petParseHttpsUrl(tok, PROVIDERS.hosts);   // 非法 URL 在这里抛 unsafe_url / unsupported_host
        galleryUrl = true;
      }
    }
    if (galleryUrl) throw petErr("unsupported_input", "curl shape");
  }
  /* 7) 兜底分流：标识符形状（大小写错/下划线/超长/保留名等）→ bad_id；
   *    shell 元字符 → second_command；其余 → unsupported_input。 */
  if (/^[a-z0-9_-]+$/i.test(s)) throw petErr("bad_id");
  if (/[;&|`<>()$]/.test(s)) throw petErr("second_command");
  throw petErr("unsupported_input");
}

/* 裸 slug 二次确认专用（合同 §3：渲染端带 provider 重发）：只接受规范简单 slug；
 * provider 枚举外 → unsupported_provider，非简单 slug → bad_id。acp 侧不要求双段
 * —— slug 结构由画廊 index 查找兜底，这里只锁定语法与身份。 */
function parsePetInputAs(provider, text) {
  if (provider !== "awesome-codex-pet" && provider !== "petdex" && provider !== "codex-pet-share") {
    throw petErr("unsupported_provider", typeof provider === "string" ? provider : "");
  }
  const s = petParsePrevalidate(text);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) || !safePetId(s)) throw petErr("bad_id");
  if (provider === "awesome-codex-pet") return petParseAcpPlan(s, "main", false);
  if (provider === "codex-pet-share") return petParseSharePlan(s);
  return petParsePetdexPlan(s);
}
/* 01-zip.cjs（D）——本地导入 ZIP 读取：零依赖，只信 central directory，只取白名单两文件。
 * 合同 §8：拒绝 zip64、加密位、条目 >128、多余条目（非目录条目集合必须恰为 manifest+图集）、
 * 重复名、大小写折叠冲突、危险路径、symlink/设备、CRC 不符、local/central 不一致、
 * 解压超限（单条 16MiB、总量 32MiB、压缩比 >100×）、data descriptor 与 central 不一致。
 * 布局裁决（P1）：根目录两文件布局与「单一顶层目录 + 两文件」都接受；目录条目只允许那一个
 * 共同前缀；__MACOSX/ 前缀条目（AppleDouble 资源叉）忽略不提取，其余多余条目一律拒绝。
 * 依赖 00-parse 的 petErr。 */
const petZlib = require("zlib");

const PET_ZIP_LIMITS = {
  maxZipBytes: 16 * 1024 * 1024,
  maxEntries: 128,
  maxFileBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxRatio: 100,
  maxManifestBytes: 256 * 1024,
  maxDirName: 64,
};

let PET_ZIP_CRC_TABLE = null;

function petZipBuildCrcTable() {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
}

function petZipCrc32(buf) {
  if (!PET_ZIP_CRC_TABLE) PET_ZIP_CRC_TABLE = petZipBuildCrcTable();
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = PET_ZIP_CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function petZipU16(b, o) { return b[o] | (b[o + 1] << 8); }
function petZipU32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function petZipBad(detail) { return petErr("bad_zip", detail); }

/* 安全的 detail：条目名只留可打印 ASCII，截断 */
function petZipSafeName(name) {
  const s = String(name || "").replace(/[^\x20-\x7e]/g, "?");
  return s.slice(0, 60);
}

function petZipFindEocd(buf) {
  const len = buf.length;
  const start = Math.max(0, len - 22 - 65535);
  for (let pos = len - 22; pos >= start; pos--) {
    if (petZipU32(buf, pos) !== 0x06054b50) continue;
    if (petZipU16(buf, pos + 20) !== len - pos - 22) continue;   // 注释长度必须正好补齐到文件尾
    const total = petZipU16(buf, pos + 10);
    const cdSize = petZipU32(buf, pos + 12);
    const cdOffset = petZipU32(buf, pos + 16);
    /* zip64 哨兵：只有紧跟 zip64 end locator 才认可（petZipCentralEntries 里正式拒绝） */
    if (total === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      if (pos >= 20 && petZipU32(buf, pos - 20) === 0x07064b50) return { zip64: true, pos, total, cdSize, cdOffset, disk: 0 };
      continue;
    }
    /* CD 自洽：central directory 必须紧邻 EOCD——文件中段巧合的 0x06054b50 + commentLen
     * 凑巧相等也不足以冒充 EOCD（对抗截尾/伪造） */
    if (cdOffset + cdSize !== pos) continue;
    return {
      disk: petZipU16(buf, pos + 4),
      total,
      cdSize,
      cdOffset,
      pos,
    };
  }
  return null;
}

/* 解析 central directory 全部条目；违规 throw petErr("bad_zip")。 */
function petZipCentralEntries(buf, eocd) {
  if (eocd.zip64) throw petZipBad("zip64");
  if (eocd.disk !== 0) throw petZipBad("multi-disk");
  /* zip64：EOCD 前的 zip64 end locator，或任何 0xFFFFFFFF 哨兵字段 */
  if (eocd.pos >= 20 && petZipU32(buf, eocd.pos - 20) === 0x07064b50) throw petZipBad("zip64");
  if (eocd.total === 0xFFFF || eocd.cdSize === 0xFFFFFFFF || eocd.cdOffset === 0xFFFFFFFF) throw petZipBad("zip64");
  if (eocd.cdOffset + eocd.cdSize > buf.length) throw petZipBad("cd out of range");
  const entries = [];
  let pos = eocd.cdOffset;
  for (let i = 0; i < eocd.total; i++) {
    if (pos + 46 > buf.length) throw petZipBad("cd truncated");
    if (petZipU32(buf, pos) !== 0x02014b50) throw petZipBad("cd signature");
    const e = {
      flags: petZipU16(buf, pos + 8),
      method: petZipU16(buf, pos + 10),
      crc: petZipU32(buf, pos + 16),
      csize: petZipU32(buf, pos + 20),
      usize: petZipU32(buf, pos + 24),
      nameLen: petZipU16(buf, pos + 28),
      extraLen: petZipU16(buf, pos + 30),
      commentLen: petZipU16(buf, pos + 32),
      extAttr: petZipU32(buf, pos + 38),
      offset: petZipU32(buf, pos + 42),
    };
    if (pos + 46 + e.nameLen + e.extraLen + e.commentLen > buf.length) throw petZipBad("cd entry truncated");
    e.name = buf.toString("latin1", pos + 46, pos + 46 + e.nameLen);
    entries.push(e);
    pos += 46 + e.nameLen + e.extraLen + e.commentLen;
  }
  if (entries.length !== eocd.total) throw petZipBad("cd count mismatch");
  return entries;
}

/* 逐条通用校验：加密 / 方法 / 条目类型（symlink、设备）/ 尺寸上限 / 重复与大小写折叠。 */
function petZipValidateEntries(entries) {
  const fold = new Map();
  let total = 0;
  for (const e of entries) {
    if (e.flags & 1) throw petZipBad("encrypted: " + petZipSafeName(e.name));
    if (e.method !== 0 && e.method !== 8) throw petZipBad("method: " + petZipSafeName(e.name));
    /* 条目类型白名单：外部属性高 16 位只许 0（DOS / 未标）或普通文件 0x8000；符号链接、字符/块设备、FIFO、
     * socket 一律拒绝（此前是黑名单，漏了 FIFO 与 socket——第一轮审查 J-R1-MAIN-14） */
    const fmt = (e.extAttr >>> 16) & 0xF000;
    if (fmt !== 0 && fmt !== 0x8000) throw petZipBad("entry type: " + petZipSafeName(e.name));
    const isDir = e.name.endsWith("/");
    if (!isDir && (e.extAttr & 0x10)) throw petZipBad("dos dir flag: " + petZipSafeName(e.name));
    if (!isDir) {
      if (e.usize > PET_ZIP_LIMITS.maxFileBytes) throw petZipBad("entry too large: " + petZipSafeName(e.name));
      total += e.usize;
      if (total > PET_ZIP_LIMITS.maxTotalBytes) throw petZipBad("total too large");
      /* 压缩比炸弹：声明级检查（解压级由 maxOutputLength 与 CRC 兜底） */
      if (e.method === 8 && e.usize > PET_ZIP_LIMITS.maxRatio * Math.max(e.csize, 1)) {
        throw petZipBad("ratio: " + petZipSafeName(e.name));
      }
    } else if (e.method !== 0 || e.usize !== 0) {
      throw petZipBad("dir entry: " + petZipSafeName(e.name));
    }
    const foldKey = e.name.normalize("NFC").toLowerCase();
    if (fold.has(foldKey)) throw petZipBad("duplicate: " + petZipSafeName(e.name));
    fold.set(foldKey, e.name);
  }
}

/* 布局裁决：根布局（pet.json + spritesheet.webp|png）或单一顶层目录布局。
 * 返回 { manifestName, atlasName, atlasExt, dirPrefix(null=根) }；违规 throw。 */
function petZipPickLayout(entries) {
  /* __MACOSX/ 前缀条目（AppleDouble 资源叉，目录与文件条目都算）忽略不提取、不参与布局裁决，
   * 前缀匹配不区分大小写；其余多余条目照旧拒绝（issue #672）。 */
  const live = entries.filter((e) => !/^__macosx\//i.test(e.name));
  const files = live.filter((e) => !e.name.endsWith("/"));
  const dirs = live.filter((e) => e.name.endsWith("/"));
  const roots = new Set(files.map((f) => (f.name.includes("/") ? f.name.slice(0, f.name.indexOf("/") + 1) : "")));
  if (roots.size > 1) throw petZipBad("multiple top-level dirs");
  const prefix = roots.size === 1 ? roots.values().next().value : "";
  const want = new Set([prefix + "pet.json", prefix + "spritesheet.webp"]);
  const wantAlt = new Set([prefix + "pet.json", prefix + "spritesheet.png"]);
  const names = files.map((f) => f.name);
  const match = (set) => names.length === set.size && names.every((n) => set.has(n));
  if (!match(want) && !match(wantAlt)) throw petZipBad("layout: " + petZipSafeName(names.join(",")));
  const atlasName = prefix + (match(want) ? "spritesheet.webp" : "spritesheet.png");
  /* 目录条目只允许那一个共同前缀（根布局时一个都不许有） */
  for (const d of dirs) {
    if (d.name !== prefix) throw petZipBad("extra dir entry: " + petZipSafeName(d.name));
  }
  if (prefix) {
    const dirName = prefix.slice(0, -1);
    if (!dirName || dirName.length > PET_ZIP_LIMITS.maxDirName || dirName.includes("/")) throw petZipBad("bad top dir");
    if (dirName === "." || dirName === ".." || /[\\:\x00-\x1f]/.test(dirName)) throw petZipBad("bad top dir");
    if (!/^[\x21-\x7e]+$/.test(dirName)) throw petZipBad("bad top dir");
  }
  return {
    manifestName: prefix + "pet.json",
    atlasName,
    atlasExt: match(want) ? "webp" : "png",
    dirPrefix: prefix || null,
  };
}

/* 提取单个条目：local header 与 central 对账，解压限长，CRC 校验，descriptor 对账。 */
function petZipExtractEntry(buf, e) {
  if (e.offset >= buf.length) throw petZipBad("local offset out of range");
  if (petZipU32(buf, e.offset) !== 0x04034b50) throw petZipBad("local signature");
  const nameLen = petZipU16(buf, e.offset + 26);
  const extraLen = petZipU16(buf, e.offset + 28);
  const localFlags = petZipU16(buf, e.offset + 6);
  const localMethod = petZipU16(buf, e.offset + 8);
  const localName = buf.toString("latin1", e.offset + 30, e.offset + 30 + nameLen);
  if (localName !== e.name) throw petZipBad("name mismatch: " + petZipSafeName(e.name));
  if (localMethod !== e.method) throw petZipBad("method mismatch: " + petZipSafeName(e.name));
  const localCsize = petZipU32(buf, e.offset + 18);
  const localUsize = petZipU32(buf, e.offset + 22);
  const localCrc = petZipU32(buf, e.offset + 14);
  const hasDescriptor = (localFlags & 8) !== 0;
  const descriptorPlaceholders = hasDescriptor && localCsize === 0 && localUsize === 0 && localCrc === 0;
  if (!descriptorPlaceholders && (localCsize !== e.csize || localUsize !== e.usize || (!hasDescriptor && localCrc !== e.crc))) {
    throw petZipBad("local/central mismatch: " + petZipSafeName(e.name));
  }
  const dataStart = e.offset + 30 + nameLen + extraLen;
  if (dataStart + e.csize > buf.length) throw petZipBad("data out of range: " + petZipSafeName(e.name));
  const data = buf.subarray(dataStart, dataStart + e.csize);
  let out;
  if (e.method === 0) {
    if (data.length !== e.usize) throw petZipBad("store size: " + petZipSafeName(e.name));
    out = Buffer.from(data);   // 拷贝一份，避免持有整包引用
  } else {
    try {
      out = petZlib.inflateRawSync(data, { maxOutputLength: e.usize });
    } catch (err) {
      throw petZipBad("inflate: " + petZipSafeName(e.name));
    }
    if (!Buffer.isBuffer(out) || out.length !== e.usize) throw petZipBad("inflate size: " + petZipSafeName(e.name));
  }
  if (petZipCrc32(out) !== e.crc) throw petZipBad("crc: " + petZipSafeName(e.name));
  if (hasDescriptor) {
    const dStart = dataStart + e.csize;
    if (dStart + 16 > buf.length) throw petZipBad("descriptor out of range");
    let dOff = dStart;
    if (petZipU32(buf, dOff) === 0x08074b50) dOff += 4;
    if (petZipU32(buf, dOff) !== e.crc || petZipU32(buf, dOff + 4) !== e.csize || petZipU32(buf, dOff + 8) !== e.usize) {
      throw petZipBad("descriptor mismatch: " + petZipSafeName(e.name));
    }
  }
  return out;
}

/* 入口：buf = ZIP 全部字节 → { manifestText, manifestName, atlas, atlasName, atlasExt }。
 * 任何违规 throw petErr("bad_zip", detail)。 */
function petZipRead(buf) {
  if (!Buffer.isBuffer(buf)) throw petZipBad("not a buffer");
  if (buf.length < 22) throw petZipBad("too small");
  if (buf.length > PET_ZIP_LIMITS.maxZipBytes) throw petZipBad("zip too large");
  const eocd = petZipFindEocd(buf);
  if (!eocd) throw petZipBad("no eocd");
  const entries = petZipCentralEntries(buf, eocd);
  if (entries.length > PET_ZIP_LIMITS.maxEntries) throw petZipBad("too many entries");
  petZipValidateEntries(entries);
  const layout = petZipPickLayout(entries);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const manifestEntry = byName.get(layout.manifestName);
  const atlasEntry = byName.get(layout.atlasName);
  if (manifestEntry.usize > PET_ZIP_LIMITS.maxManifestBytes) throw petZipBad("manifest too large");
  const atlasBuf = petZipExtractEntry(buf, atlasEntry);
  const manifestBuf = petZipExtractEntry(buf, manifestEntry);
  return {
    manifestText: manifestBuf.toString("utf8"),
    manifestName: layout.manifestName,
    atlas: atlasBuf,
    atlasName: layout.atlasName,
    atlasExt: layout.atlasExt,
  };
}
/* 02-image.cjs（D）——图集头部解析与真实解码二次确认。零依赖（nativeImage 经参数注入）。
 * 合同 §8：WebP（RIFF/WEBP、VP8/VP8L/VP8X，VP8X 动画位拒绝）、PNG（IHDR，acTL/APNG 拒绝）；
 * 只认 1536×1872（V1）/ 1536×2288（V2）；魔数 ↔ 扩展名必须一致；PNG 由 Electron
 * nativeImage.createFromBuffer 二次确认尺寸（替身注入，普通 Node 测试可跑）；WebP 不在 nativeImage 的
 * 支持范围（只有 PNG/JPEG，v554 真机验收：对画廊图集直接抛错），真实解码走 petImageVerifyReal 交给
 * 请求方可信渲染进程的 Chromium 解码器。依赖 00-parse 的 petErr。 */

const PET_IMAGE_LIMITS = {
  maxBytes: 16 * 1024 * 1024,
  width: 1536,
  heights: [1872, 2288],
};

function petImageBad(detail) { return petErr("bad_image", detail); }

function petImageU16le(b, o) { return b[o] | (b[o + 1] << 8); }
function petImageU24le(b, o) { return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16); }
function petImageU32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }

function petImageFourcc(b, o) { return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]); }

/* WebP（RFC 9649）：RIFF 容器遍历。尺寸取自 VP8X 画布（canvas-1，24 位）、VP8 关键帧（14 位原值，
 * RFC 6386 §9.1 不减一）或 VP8L（14 位 minus-one）。动画一律拒绝：VP8X 的 Animation 位是 0x02——
 * 0x10 是 Alpha 位（第一轮审查 J-R1-MAIN-02：此前把透明位当动画位，合法透明静态图集被误拒、动态图
 * 反被放行；测试里手工伪造的缓冲区与实现犯了镜像错误），且见到 VP8X 后继续遍历，任何 ANIM / ANMF
 * chunk 都拒绝。保留位（0xC0 / 0x01）非零同样拒绝。 */
function petImageWebpHeader(buf) {
  if (buf.length < 21) throw petImageBad("webp too small");   // RIFF 头 12 + chunk 头 8 + 最短 payload
  if (petImageFourcc(buf, 0) !== "RIFF" || petImageFourcc(buf, 8) !== "WEBP") throw petImageBad("webp magic");
  if (petImageU32leRiff(buf, 4) !== buf.length - 8) throw petImageBad("riff size mismatch");
  let pos = 12, dims = null, sawImage = false;
  while (pos + 8 <= buf.length) {
    const fourcc = petImageFourcc(buf, pos);
    const size = petImageU32leRiff(buf, pos + 4);
    if (pos + 8 + size > buf.length) throw petImageBad("riff chunk out of range");
    const p = pos + 8;   // payload 起点
    if (fourcc === "ANIM" || fourcc === "ANMF") throw petErr("animated_image", "webp " + fourcc + " chunk");
    if (fourcc === "VP8X") {
      if (dims) throw petImageBad("duplicate image header chunk");
      if (size < 10) throw petImageBad("vp8x too small");
      const flags = buf[p];
      if (flags & 0x02) throw petErr("animated_image", "vp8x animation flag");
      if (flags & 0xC1) throw petImageBad("vp8x reserved flags");
      dims = { width: petImageU24le(buf, p + 4) + 1, height: petImageU24le(buf, p + 7) + 1 };
    } else if (fourcc === "VP8 " || fourcc === "VP8L") {
      if (sawImage) throw petImageBad("multiple image chunks");
      sawImage = true;
      let d;
      if (fourcc === "VP8 ") {
        if (size < 10 || (buf[p] & 1) !== 0) throw petImageBad("vp8 not keyframe");
        if (buf[p + 3] !== 0x9d || buf[p + 4] !== 0x01 || buf[p + 5] !== 0x2a) throw petImageBad("vp8 sync");
        d = { width: petImageU16le(buf, p + 6) & 0x3FFF, height: petImageU16le(buf, p + 8) & 0x3FFF };
      } else {
        if (size < 5 || buf[p] !== 0x2f) throw petImageBad("vp8l signature");
        const b0 = petImageU16le(buf, p + 1);
        const b1 = petImageU16le(buf, p + 3);
        d = { width: (b0 & 0x3FFF) + 1, height: ((b1 & 0x0FFF) << 2 | (b0 >>> 14)) + 1 };
      }
      if (!dims) dims = d;   // 简单格式：图像块自带尺寸；扩展格式以 VP8X 画布为准
    }
    pos += 8 + size + (size & 1);   // RIFF 奇数长度补齐字节
  }
  if (!dims || !sawImage) throw petImageBad("no vp chunk");
  return dims;
}

function petImageU32leRiff(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

/* PNG：签名 + IHDR 尺寸 + acTL（APNG）拒绝。 */
function petImagePngHeader(buf) {
  if (buf.length < 33) throw petImageBad("png too small");
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) { if (buf[i] !== sig[i]) throw petImageBad("png magic"); }
  if (petImageFourcc(buf, 12) !== "IHDR") throw petImageBad("first chunk not IHDR");
  const width = petImageU32be(buf, 16);
  const height = petImageU32be(buf, 20);
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = petImageU32be(buf, pos);
    const type = petImageFourcc(buf, pos + 4);
    if (pos + 12 + len > buf.length) throw petImageBad("png chunk out of range");
    if (type === "acTL") throw petErr("animated_image", "png apng actl");
    if (type === "IEND") break;
    pos += 12 + len;
  }
  return { width, height };
}

/* 头部解析入口：buf + 声明扩展名（"webp"|"png"）→ { format, mime, width, height }。
 * 魔数与扩展名不符、尺寸不在两种合法值内、动画图一律拒绝。 */
function petImageParseHeader(buf, ext) {
  if (!Buffer.isBuffer(buf)) throw petImageBad("not a buffer");
  if (buf.length > PET_IMAGE_LIMITS.maxBytes) throw petImageBad("too large");
  const isWebp = buf.length >= 12 && petImageFourcc(buf, 0) === "RIFF" && petImageFourcc(buf, 8) === "WEBP";
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isWebp && !isPng) throw petImageBad("magic");
  const extNorm = ext === "webp" || ext === "png" ? ext : "";
  if (!extNorm) throw petImageBad("extension");
  if (isWebp && extNorm !== "webp") throw petImageBad("extension mismatch");
  if (isPng && extNorm !== "png") throw petImageBad("extension mismatch");
  const dims = isWebp ? petImageWebpHeader(buf) : petImagePngHeader(buf);
  if (dims.width !== PET_IMAGE_LIMITS.width || PET_IMAGE_LIMITS.heights.indexOf(dims.height) < 0) {
    throw petImageBad("dims " + dims.width + "x" + dims.height);
  }
  return { format: extNorm, mime: extNorm === "webp" ? "image/webp" : "image/png", width: dims.width, height: dims.height };
}

/* 校验入口：头部解析 + 声明尺寸（provider 记录/manifest）对账 + Electron nativeImage 解码确认。
 * dims = {width, height}（可 null：仅做白名单校验）；nativeImage = { createFromBuffer } 或 null。 */
function petImageVerify(buf, ext, dims, nativeImage) {
  const head = petImageParseHeader(buf, ext);
  if (dims && (head.width !== dims.width || head.height !== dims.height)) {
    throw petImageBad("declared dims " + dims.width + "x" + dims.height);
  }
  if (nativeImage && typeof nativeImage.createFromBuffer === "function") {
    let img;
    try { img = nativeImage.createFromBuffer(buf); } catch (e) { throw petImageBad("decode"); }
    if (!img || img.isEmpty()) throw petImageBad("decode");
    const size = img.getSize();
    if (!size || size.width !== head.width || size.height !== head.height) throw petImageBad("decoder dims mismatch");
  }
  return head;
}

/* 服务层用的真实解码入口（返回 Promise<head>）。WebP：头部与声明尺寸先在本进程过，再交
 * decodeInRenderer(buf, "image/webp") → Promise<{width,height}>（Chromium 解码器）对账宽高；
 * 解码器缺席（测试替身 / 无 executeJavaScript 的调用方）时退回 nativeImage——替身能解，真实
 * Electron 会判 bad_image "decode"（fail-closed，不静默放行）。PNG 与其它情况沿用同步的
 * petImageVerify。第 4 参可以是旧形状的 nativeImage，也可以是 {nativeImage, decodeInRenderer}。 */
function petImageVerifyReal(buf, ext, dims, opts) {
  const o = opts && typeof opts === "object" && typeof opts.createFromBuffer !== "function" ? opts : { nativeImage: opts || null };
  const decode = typeof o.decodeInRenderer === "function" ? o.decodeInRenderer : null;
  if (ext !== "webp" || !decode) {
    return Promise.resolve().then(function () { return petImageVerify(buf, ext, dims, o.nativeImage); });
  }
  let head;
  try { head = petImageVerify(buf, ext, dims, null); } catch (e) { return Promise.reject(e); }
  return Promise.resolve().then(function () { return decode(buf, "image/webp"); }).then(function (r) {
    if (!r || r.width !== head.width || r.height !== head.height) throw petImageBad("decoder dims mismatch");
    return head;
  }, function () { throw petImageBad("decode"); });
}
/* 03-fetch.cjs（D）——受限下载传输。合同 §8：Node https.get + 自定义 lookup（解析全部地址 →
 * 逐个过 isPublicIp → 只回合规地址给连接，防 DNS 重绑定），TLS 校验默认开，手动重定向 ≤3 跳
 * 且每跳重验主机/路径/解析；总时限 20s、空闲 30s；流式累计超限即断；请求头只许固定 UA 与
 * petdex 资产的常量 Referer；不走系统代理（fail-closed；本机 TUN 的 fake-ip 段 198.18.0.0/15
 * 单独放行，见 petIsFakeIpV4）。路由白名单由服务层（06）构造传入，
 * 本分片只做校验。零依赖 Node 内置；transport / lookupImpl 可注入打桩（测试零联网）。
 * 依赖 00-parse 的 petErr。 */
const petHttps = require("https");
const petDns = require("dns");
const petNet = require("net");

const PET_FETCH_LIMITS = {
  totalMs: 20000,
  idleMs: 30000,
  maxHops: 3,
  urlMax: 512,
  manifestBytes: 256 * 1024,
  scriptBytes: 2 * 1024 * 1024,
  atlasBytes: 16 * 1024 * 1024,
  zipBytes: 20 * 1024 * 1024,   // codex-pet-share：单 ZIP 含 manifest+atlas（store 压缩=两者之和+开销）
};
const PET_FETCH_UA = "zcode-token-usage-statusbar-pet-library";
const PETDEX_REFERER = "https://petdex.dev/";
/* transport 拒绝里允许原样上抛的既有 petErr code（其余非 petErr 归 network / cancelled） */
const PET_FETCH_ERR_CODES = {};
["network", "timeout", "http_error", "too_large", "redirect_rejected", "cancelled", "unsupported_host",
  "unsafe_url"].forEach(function (c) { PET_FETCH_ERR_CODES[c] = true; });

function petFetchLimitBytes(kind) {
  if (kind === "manifest") return PET_FETCH_LIMITS.manifestBytes;
  if (kind === "script") return PET_FETCH_LIMITS.scriptBytes;
  if (kind === "atlas") return PET_FETCH_LIMITS.atlasBytes;
  if (kind === "zip") return PET_FETCH_LIMITS.zipBytes;
  return 0;
}

/* ---------- IP 分类 ---------- */

function petIpParseV4(str) {
  if (typeof str !== "string") return null;
  const parts = str.split(".");
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!/^[0-9]{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/* 返回 8 组 16 位字或 null（非法/带 scope）。支持 :: 缩写与尾部嵌入 IPv4。 */
function petIpParseV6(input) {
  let s = String(input).toLowerCase();
  if (s.indexOf("%") >= 0) return null;
  const lastColon = s.lastIndexOf(":");
  if (s.lastIndexOf(".") > lastColon) {
    const v4 = petIpParseV4(s.slice(lastColon + 1));
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + (((v4[0] << 8) | v4[1]).toString(16)) + ":" + (((v4[2] << 8) | v4[3]).toString(16));
  }
  const dc = s.indexOf("::");
  let head, tailParts;
  if (dc >= 0) {
    if (s.indexOf("::", dc + 2) >= 0) return null;
    const l = s.slice(0, dc);
    const r = s.slice(dc + 2);
    head = l ? l.split(":") : [];
    tailParts = r ? r.split(":") : [];
  } else {
    head = s.split(":");
    tailParts = [];
  }
  const fill = 8 - head.length - tailParts.length;
  if (fill < 0) return null;
  if (dc < 0 && fill !== 0) return null;
  const words = [];
  for (let i = 0; i < head.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(head[i])) return null;
    words.push(parseInt(head[i], 16));
  }
  for (let i = 0; i < fill; i++) words.push(0);
  for (let i = 0; i < tailParts.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(tailParts[i])) return null;
    words.push(parseInt(tailParts[i], 16));
  }
  return words.length === 8 ? words : null;
}

function petIpV4Public(p) {
  const a = p[0], b = p[1], c = p[2];
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;           // CGNAT
  if (a === 169 && b === 254) return false;                     // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0) return false;                       // 192.0.0/24 + 192.0.2/24 TEST-NET
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;        // benchmark
  if (a === 198 && b === 51 && c === 100) return false;         // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;          // TEST-NET-3
  if (a >= 224) return false;                                   // 组播 + 保留
  return true;
}

/* 只允许明确公网地址；一切保留/私网/环回/链路本地/组播/映射与 NAT64 嵌入私网都拒绝。 */
function petIsPublicIp(ip) {
  if (typeof ip !== "string" || !ip) return false;
  const v4 = petIpParseV4(ip);
  if (v4) return petIpV4Public(v4);
  const w = petIpParseV6(ip);
  if (!w) return false;
  const v4FromTail = [ (w[6] >> 8) & 255, w[6] & 255, (w[7] >> 8) & 255, w[7] & 255 ];
  /* IPv6：白名单 2000::/3（全球单播）再排除 IANA 特殊用途段；IPv4 嵌入形只认两种前缀逐字相等的形态
   * （v4-mapped ::ffff:0:0/96、NAT64 64:ff9b::/96），且只认尾 32 位为公网。此前是黑名单式，漏放行一批非公网段
   * （第一轮审查 J-R1-MAIN-08）；第二轮 J-R2-MAIN-01 又指出前 6 个字必须逐字校验：只看第 6 字 = 0xFFFF 会把
   * fe80::ffff:x / fc00::ffff:x / ff02::ffff:x 这类尾 32 位像公网 IPv4 的链路本地、ULA、组播全部放行，
   * RFC 2765 SIIT ::ffff:0:0:0/96 也不是公网地址。 */
  const v4Embedded = (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xFFFF) ||   // ::ffff:0:0/96
    (w[0] === 0x64 && w[1] === 0xFF9B && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0);                     // 64:ff9b::/96
  if (v4Embedded) return petIpV4Public(v4FromTail);
  if ((w[0] & 0xE000) !== 0x2000) return false;                                   // 只认 2000::/3
  if (w[0] === 0x2001 && (w[1] & 0xFE00) === 0) return false;                      // 2001::/23 IETF 保留（Teredo / benchmarking / ORCHID）
  if (w[0] === 0x2001 && w[1] === 0x0DB8) return false;                            // 2001:db8::/32 文档
  if (w[0] === 0x2002) return false;                                              // 2002::/16 6to4（内嵌 IPv4 不可信）
  if (w[0] === 0x3FFF && (w[1] & 0xF000) === 0) return false;                      // 3fff::/20 文档
  return true;
}

/* ---------- URL 路由校验 ---------- */

/* route = { hosts: [hostname...], pathRe: RegExp }；isRedirect=true 时违规统一 redirect_rejected。 */
/* 原始字符串预检（绝对 URL 与重定向 Location 共用）：new URL() 会把 /a/../b 归一成 /b、把 :443 抹掉、
 * 把 %2e 当成 .，归一化之后再查就全查不出来（第一轮审查 J-R1-MAIN-09；第二轮 J-R2-MAIN-04 指出重定向的
 * Location 同样必须先查原始串）。返回 detail，干净则返回 null。与 00-parse.petParseHttpsUrl 同口径。 */
function petRawUrlProblem(raw) {
  if (raw.indexOf("\\") >= 0) return "backslash";
  if (/[\x00-\x20\x7f]/.test(raw)) return "control char";
  if (/%(?:2e|2f|5c|00|25)/i.test(raw)) return "encoded separator";
  const rest = raw.replace(/^(?:https?:)?\/\/+/i, "");
  if (/(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rest)) return "dot segment";
  if (raw.indexOf("#") >= 0) return "fragment";
  if (rest !== raw && rest.split(/[/?#]/, 1)[0].indexOf(":") >= 0) return "explicit port";   // 绝对与协议相对（//）形态都查显式端口（J-R2F-02）
  return null;
}

function petAssertAllowedUrl(raw, route, isRedirect) {
  const code = isRedirect ? "redirect_rejected" : "unsafe_url";
  const bad = (detail) => petErr(code, detail);
  if (typeof raw !== "string" || !raw) throw bad("empty");
  if (raw.length > PET_FETCH_LIMITS.urlMax) throw bad("too long");
  const problem = petRawUrlProblem(raw);
  if (problem) throw bad(problem);
  let u;
  try { u = new URL(raw); } catch (e) { throw bad("parse"); }
  if (u.protocol !== "https:") throw bad("protocol");
  if (u.username || u.password) throw bad("userinfo");
  if (u.port) throw bad("port");
  if (u.hash) throw bad("fragment");
  const host = u.hostname.toLowerCase();
  if (petNet.isIP(host)) throw bad("ip literal");
  const allowed = route && Array.isArray(route.hosts) && route.hosts.indexOf(host) >= 0;
  if (!allowed) throw petErr(isRedirect ? "redirect_rejected" : "unsupported_host", "host " + host.slice(0, 60));
  const segs = u.pathname.split("/");
  for (let i = 0; i < segs.length; i++) {
    let dec = segs[i];
    try { dec = decodeURIComponent(segs[i]); } catch (e) { throw bad("encoding"); }
    if (dec === "." || dec === "..") throw bad("dot segment");
  }
  if (route.pathRe && !route.pathRe.test(u.pathname)) {
    throw petErr(isRedirect ? "redirect_rejected" : "unsupported_host", "path");
  }
  return u;
}

/* ---------- DNS 守卫：解析结果与连接地址绑定 ---------- */

/* fake-ip 兼容（v554 隔离实例真机验收发现）：Clash / Mihomo / sing-box 等本机 TUN 代理的 fake-ip 模式下，
 * 系统解析器把**一切**域名都解析到 198.18.0.0/15（RFC 2544 基准测试段，公网不可路由），连接由本机
 * TUN 设备按域名截走。严格按 isPublicIp 判，会让这类网络环境下画廊安装必然失败（EPETDNS）。
 * 这里只对这一个段放行：它不是任何内网编址，普通网络下连过去也没有服务可达；端到端安全性仍由
 * TLS 主机名校验保证（握手不过就不会发出任何请求）。其余私网 / 回环 / 链路本地 / 组播 / 其它
 * 保留段照旧拒绝；解析结果里混进任何其它非公网地址也整条拒绝。isPublicIp 本身保持严格。 */
function petIsFakeIpV4(addr) {
  const v4 = petIpParseV4(addr);
  return !!v4 && v4[0] === 198 && (v4[1] & 0xFE) === 18;   // 198.18.0.0/15
}

function petMakeGuardedLookup(lookupImpl) {
  const impl = lookupImpl || petDns.lookup;
  return function petGuardedLookup(host, opts, cb) {
    if (typeof opts === "function") { cb = opts; opts = {}; }
    opts = opts || {};
    impl(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) { cb(err); return; }
      if (!Array.isArray(addrs) || addrs.length === 0) {
        const empty = new Error("empty dns result");
        empty.code = "EPETDNS";
        cb(empty);
        return;
      }
      for (let i = 0; i < addrs.length; i++) {
        const addr = addrs[i] && addrs[i].address;
        if (!petIsPublicIp(addr) && !petIsFakeIpV4(addr)) {
          const e = new Error("dns policy blocked " + String(addr || "?").slice(0, 40));
          e.code = "EPETDNS";
          cb(e);
          return;
        }
      }
      /* 按调用方要的形状回：Node ≥20 的 autoSelectFamily 默认开，net 连接时带 all:true 来要整个数组
       * （只回单个地址会得到 ERR_INVALID_IP_ADDRESS，v554 真机验收发现）；旧的二元形状照旧支持。 */
      const list = [];
      for (let j = 0; j < addrs.length; j++) {
        const a = addrs[j] && typeof addrs[j].address === "string" ? addrs[j].address : "";
        if (a) list.push({ address: a, family: addrs[j].family || (a.indexOf(":") >= 0 ? 6 : 4) });
      }
      if (!list.length) { const e = new Error("empty dns result"); e.code = "EPETDNS"; cb(e); return; }
      if (opts.all === true) cb(null, list);
      else cb(null, list[0].address, list[0].family);
    });
  };
}

/* ---------- 默认单跳传输（Node https） ---------- */

function petHttpsTransport(urlStr, reqOpts) {
  return new Promise((resolve, reject) => {
    let req = null;
    let settled = false;
    let onAbort = null;
    const cleanupSignal = () => {
      if (onAbort && reqOpts.signal) {
        try { reqOpts.signal.removeEventListener("abort", onAbort); } catch (e) { /* 旧宿主 signal 无 removeEventListener */ }
      }
    };
    try {
      const u = new URL(urlStr);
      req = petHttps.get(u, { headers: reqOpts.headers, lookup: reqOpts.lookup, agent: false }, (res) => {
        if (settled) { res.destroy(); return; }
        settled = true;
        cleanupSignal();
        resolve({
          statusCode: res.statusCode,
          headers: res.headers || {},
          stream: res,
          abort: () => { try { res.destroy(); } catch (e) { /* 已毁 */ } },
        });
      });
    } catch (e) { reject(e); return; }
    req.on("error", (e) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(e);
    });
    req.setTimeout(reqOpts.idleMs || PET_FETCH_LIMITS.idleMs, () => {
      req.destroy(petErr("timeout", "idle socket"));
    });
    if (reqOpts.signal) {
      onAbort = () => { try { req.destroy(petErr("cancelled")); } catch (e) { /* 已毁 */ } };
      if (reqOpts.signal.aborted) onAbort();
      else reqOpts.signal.addEventListener("abort", onAbort);
    }
  });
}

/* 读响应体：流式累计上限、空闲喂狗、signal 检查。 */
function petReadBody(res, limitBytes, onProgress, bumpIdle, signal) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    let done = false;
    const declaredRaw = Number(res.headers && res.headers["content-length"] || 0);
    const declared = Number.isSafeInteger(declaredRaw) && declaredRaw > 0 ? declaredRaw : null;
    const stream = res.stream;
    const finish = (err, buf) => {
      if (done) return;
      done = true;
      try { stream.destroy(); } catch (e) { /* 已毁 */ }
      if (err) reject(err);
      else resolve(buf);
    };
    stream.on("data", (c) => {
      if (done) return;
      if (signal && signal.aborted) { finish(petErr("cancelled")); return; }
      received += c.length;
      if (received > limitBytes) { finish(petErr("too_large", "stream")); return; }
      chunks.push(c);
      if (typeof onProgress === "function") { try { onProgress(received, declared); } catch (e) { /* 进度回调自吞 */ } }
      bumpIdle();
    });
    stream.on("end", () => {
      if (done) return;
      if (declared && received !== declared) finish(petErr("network", "incomplete"));
      else finish(null, Buffer.concat(chunks));
    });
    stream.on("aborted", () => finish(petErr("network", "aborted")));
    stream.on("close", () => { if (!done) finish(petErr("network", "closed before end")); });
    stream.on("error", (e) => {
      if (done) return;
      finish(e && e.code === "EPETDNS" ? petErr("network", "dns policy") : petErr("network", e && e.code ? e.code : "read"));
    });
  });
}

/* 有界下载：fetchBounded(url, {route, limitBytes, signal?, onProgress?, transport?, lookupImpl?,
 * maxHops?, totalMs?, idleMs?, referer?}) → Promise<{bytes, finalUrl, hops}>。
 * 每跳 assertAllowedUrl + transport 内每跳 guardedLookup；301/302/303/307/308 手动跟随 ≤maxHops。 */
function petFetchBounded(urlStr, opts) {
  opts = opts || {};
  const transport = opts.transport || petHttpsTransport;
  const maxHops = opts.maxHops != null ? opts.maxHops : PET_FETCH_LIMITS.maxHops;
  const totalMs = opts.totalMs != null ? opts.totalMs : PET_FETCH_LIMITS.totalMs;
  const idleMs = opts.idleMs != null ? opts.idleMs : PET_FETCH_LIMITS.idleMs;
  let totalTimer = null;
  let idleTimer = null;
  let abortCurrent = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
      reject(err);
    };
    totalTimer = setTimeout(() => fail(petErr("timeout", "total")), totalMs);
    if (totalTimer && typeof totalTimer.unref === "function") totalTimer.unref();
    const bumpIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(petErr("timeout", "idle")), idleMs);
      if (idleTimer && typeof idleTimer.unref === "function") idleTimer.unref();
    };
    (async () => {
      try {
        let current = String(urlStr || "");
        const hops = [];
        for (let hop = 0; ; hop++) {
          if (opts.signal && opts.signal.aborted) throw petErr("cancelled");
          const u = petAssertAllowedUrl(current, opts.route, hop > 0);
          hops.push(u.href);
          if (hop > maxHops) throw petErr("redirect_rejected", "too many redirects");
          bumpIdle();
          const headers = { "User-Agent": PET_FETCH_UA };
          if (opts.referer) headers["Referer"] = opts.referer;
          let res;
          try {
            res = await transport(u.href, {
              headers,
              lookup: petMakeGuardedLookup(opts.lookupImpl),
              signal: opts.signal,
              idleMs,
            });
          } catch (e) {
            /* transport 拒绝：petErr 原样上抛；cancelled（signal/destroy 语义）优先；其余归 network */
            if (e && typeof e.code === "string" && Object.prototype.hasOwnProperty.call(PET_FETCH_ERR_CODES, e.code)) throw e;
            if ((e && e.code === "cancelled") || (opts.signal && opts.signal.aborted)) throw petErr("cancelled");
            throw petErr("network", e && e.code ? String(e.code).slice(0, 40) : "transport");
          }
          abortCurrent = res.abort || null;
          const status = res.statusCode;
          if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
            if (abortCurrent) { try { abortCurrent(); } catch (e) { /* 已毁 */ } abortCurrent = null; }
            const loc = res.headers && res.headers.location;
            if (!loc) throw petErr("http_error", "redirect without location");
            if (hop === maxHops) throw petErr("redirect_rejected", "too many redirects");
            const locRaw = String(loc);
            const locProblem = petRawUrlProblem(locRaw);   // 先查原始 Location，再做 URL 归一化（J-R2-MAIN-04）
            if (locProblem) throw petErr("redirect_rejected", locProblem);
            try { current = new URL(locRaw, u.href).href; } catch (e) { throw petErr("redirect_rejected", "bad location"); }
            continue;
          }
          if (status !== 200) {
            const e = petErr("http_error", "status " + status);
            e.httpStatus = status;
            throw e;
          }
          const declaredRaw = Number(res.headers && res.headers["content-length"] || 0);
          if (Number.isSafeInteger(declaredRaw) && declaredRaw > 0 && declaredRaw > opts.limitBytes) {
            throw petErr("too_large", "content-length");
          }
          bumpIdle();
          const bytes = await petReadBody(res, opts.limitBytes, opts.onProgress, bumpIdle, opts.signal);
          settled = true;
          if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
          if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
          abortCurrent = null;
          resolve({ bytes, finalUrl: hops[hops.length - 1], hops });
          return;
        }
      } catch (err) {
        fail(err);
      }
    })();
  });
}
/* ---------------------------------------------------------------------------
 * ZCode Pet v2 · 长期库存储（specs/pet-library.md「存储层」，实现合同 §6，E）
 *
 * 库根 ~/.zcode/zusage-pets/（env ZUSAGE_PETS_DIR 覆盖，ZCODE_DESKTOP_HOME_DIR 定 home）：
 * 不写运行目录（install.py --remove 会 rmtree）、不写插件缓存、不写 asar。
 * 布局：index.json（权威索引，同目录 tmp + rename 原子替换）、config.json（05-config 所有）、
 * packages/<key>/gen-<n>/（不可变代际目录，gen 号取该键既有最大号 +1）、
 * tmp/stage-<pid>-<rand>/.owner（写入暂存 + 归属标记）、index.json.lock（跨进程锁）。
 *
 * 写序：校验完整 stage → rename 进 packages/<key>/gen-<n>（目标号唯一，绝不覆盖）
 * → 原子替换 index.json → 返回 → GC 旧代际（index 无引用且超龄才删）。
 * 并发：进程内 Promise 队列串行 + O_EXCL 锁文件（pid 存活主判据、30s 锁龄兜底，
 * rename 接管后必须核对内容，照 zupicoApply；锁内重读最新 index 再判定）。
 * Windows：rename 替换已存在文件是原子的（MOVEFILE_REPLACE_EXISTING），但目标被杀软/
 * 索引器瞬时占用会 EPERM/EBUSY —— 有界重试（照 runtime_lock._replace 语义）。
 * 崩溃恢复 recover() 幂等：只清自己 tmp/ 命名空间下带本进程风格 .owner 标记且超龄的
 * stage、超龄的 index tmp 残留、index 无引用且超龄的 gen；index 损坏 = corrupt
 * fail-closed 保留原字节（不 GC）。GC/清理绝不碰库根之外的目录，也绝不删不认识的文件。
 * 顶层只声明（const/function），零副作用；错误一律 throw petErr(code, detail?)（00-parse）。
 * ------------------------------------------------------------------------- */

const petStoreFs = require("fs");
const petStorePath = require("path");
const petStoreOs = require("os");
const petStoreCrypto = require("crypto");

const PET_STORE_CAPS = { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 };   // §5 冻结（v557 起上限 16，原 8）
const PET_STORE_GC_AGE_MS = 30 * 60 * 1000;      // stage/tmp 残留/gen 的超龄线：不确定则保留
const PET_STORE_LOCK_STALE_MS = 30000;           // 锁龄兜底接管（活写者的锁靠 pid 判据保护）
const PET_STORE_LOCK_TRIES = 40;                 // 有界等待 ≈4s，仍拿不到按 busy
const PET_STORE_LOCK_TICK_MS = 100;
const PET_STORE_REPLACE_RETRIES = 10;            // Windows rename 目标被占用的有界重试
const PET_STORE_STAGE_PREFIX = "stage-";         // 只清本命名空间：tmp/ 下以它开头
const PET_STORE_OWNER_NS = "pet-store";          // .owner 标记内容归属

/* 库根定位：env ZUSAGE_PETS_DIR 显式覆盖（测试隔离入口），支持 "~/x" 相对 home 展开；
 * 否则 <home>/.zcode/zusage-pets，home 取 ZCODE_DESKTOP_HOME_DIR || os.homedir()
 * （与账号管家 account-core.cjs:24 同款，测试可用 env 指到隔离目录）。 */
function petStoreDefaultRoot(env) {
  const e = env || process.env;
  const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
  const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
    ? e.ZCODE_DESKTOP_HOME_DIR : petStoreOs.homedir();
  if (override) {
    if (override === "~" || override.indexOf("~/") === 0) return petStorePath.join(home, override.slice(2));
    return petStorePath.resolve(override);
  }
  return petStorePath.join(home, ".zcode", "zusage-pets");
}

function petStoreSleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* 无 Atomics 就自旋让出无效，重试退化为立即 */ }
}

function petStoreSha256(buf) {
  return petStoreCrypto.createHash("sha256").update(buf).digest("hex");
}

/* 入参字节归一：Buffer 原样；ArrayBuffer/TypedArray 转 Buffer；其余 invalid。 */
function petStoreToBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(new Uint8Array(bytes));
  throw petErr("invalid", "bytes");
}

/* Windows 私有目录 ACL（照 account-core.cjs:153-171：只在目录根设一次可继承「仅当前用户」
 * FullControl ACE；$ErrorActionPreference=Stop，5s 超时，stdio ignore，失败抛出由调用方
 * 记日志不阻塞——权限收紧失败不该让素材库不可用）。child_process 是 Node 内置模块，
 * 函数内惰性 require（普通 Node 测试在非 win32 平台不会走到）。 */
/* 会话级记账（照 account-core）：首装首建只发生一次，但用户删库重建会再走到 !existed 分支——
 * 异步失败也不重试，同一会话内至多冷启一次。 */
var petStoreAclStarted = false;

function petStoreRestrictWindowsAccess(dir, log) {
  let cp;
  try { cp = require("child_process"); } catch (e) { return; }
  const program = petStorePath.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl = New-Object System.Security.AccessControl.DirectorySecurity",
    "$acl.SetAccessRuleProtection($true,$false)",
    "$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')",
    "$acl.AddAccessRule($rule)",
    "Set-Acl -LiteralPath $env:ZUSAGE_PETS_ACL_PATH -AclObject $acl",
  ].join("\n");
  /* 异步 execFile（照 account-core.cjs 的 issue #638 修法）：同步冷启 PowerShell 每次 1.5–2 秒，
   * 会阻塞主进程——首建库发生在 inject-main 模块加载路径上，期间全部窗口无响应。失败只记日志
   * 不阻塞（权限维持默认是既有语义，profile 下目录默认继承私有 ACL）；回调里不抛（记日志通道
   * 自身出错也不能变成主线程未捕获异常）。 */
  const fail = (e) => { try { if (log) log("pet store: Windows ACL 设置失败（继续，权限维持默认）:", e && e.message); } catch (e2) { } };
  try {
    cp.execFile(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
      env: Object.assign({}, process.env, { ZUSAGE_PETS_ACL_PATH: dir }),
      windowsHide: true, timeout: 5000, stdio: "ignore",
    }, (error) => { if (error) fail(error); });
  } catch (e) { fail(e); }
}

/* 建库根：mkdir 0700；win32 设 ACL；非 win32 权限不符再 chmod（不逐文件收紧，
 * 文件继承目录权限）。返回目录是否真实新建（首次用）。 */
function petStoreEnsureRoot(fsMod, root, log) {
  const existed = fsMod.existsSync(root);
  fsMod.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fsMod.lstatSync(root);
  if (!stat.isDirectory()) throw petErr("io_error", "library root is not a directory");
  if (process.platform === "win32") {
    if (!existed && !petStoreAclStarted) {
      petStoreAclStarted = true;   // 先记账（照 account-core）：异步失败也不重试
      petStoreRestrictWindowsAccess(root, log);
    }
  } else if ((stat.mode & 0o777) !== 0o700) {
    fsMod.chmodSync(root, 0o700);
  }
}

/* O_EXCL 锁：pid 存活是主判据（kill(pid,0) ESRCH=死主；EPERM=活着但不同会话也算活），
 * 锁龄 30s 只兜进程清单不可得的场景；接管用 rename 原子覆盖死主锁，接管后核对内容
 * 是自己的 marker 才进临界区（两个竞争接管者先后 rename，后写者覆盖前者的标记）。
 * 有界等待 ≈4s，拿不到 throw busy。index.json.lock 与 config.json.lock 各护各的文件；
 * 既有锁序只有 index→config 一向（prune 在 index 锁内拿 config 锁），config 侧绝不
 * 反向拿 index 锁，无死锁。 */
function petStoreAcquireLock(fsMod, lockPath, marker) {
  for (let i = 0; i < PET_STORE_LOCK_TRIES; i++) {
    try {
      const fd = fsMod.openSync(lockPath, "wx");
      try { fsMod.writeFileSync(fd, marker); } finally { fsMod.closeSync(fd); }
      return lockPath;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw petErr("io_error", (e && e.message) || "lock");
      /* 先量锁龄，再单独解析内容：空 / 截断 / 非法 JSON 的锁是崩溃留下的（写在 openSync(wx) 与 writeFileSync
       * 之间），没有 pid 可查，只能按锁龄判——刚建的空锁（毫秒级）是在途持有者，超过阈值才接管。此前解析失败
       * 就跳过判定，锁会永久死锁（第一轮审查 J-R1-MAIN-05）。 */
      let stale = false;
      let age = NaN;
      try { age = Date.now() - fsMod.statSync(lockPath).mtimeMs; } catch (e3) { /* 锁刚被释放：下一轮重试 */ }
      if (Number.isFinite(age)) {
        let owner = null, parsed = false;
        try { owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8")); parsed = !!(owner && typeof owner === "object"); } catch (e3) { /* 空 / 截断 */ }
        if (!parsed) {
          stale = age > PET_STORE_LOCK_STALE_MS;
        } else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_STORE_LOCK_STALE_MS;
        }
      }
      if (stale) {
        try {
          const tmp = lockPath + ".tmp." + process.pid;
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) { /* 覆盖失败再走普通重试 */ }
      }
    }
    petStoreSleepSync(PET_STORE_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet store lock");
}

/* 只释放内容核对是自己 marker 的锁；崩溃残留留给下次接管（照 zupicoApply finally）。 */
function petStoreReleaseLock(fsMod, lockPath, marker) {
  try {
    if (fsMod.readFileSync(lockPath, "utf8") === marker) fsMod.unlinkSync(lockPath);
  } catch (e) { }
}

/* 同目录 tmp + rename 原子替换；Windows 上目标被瞬时占用（杀软/索引器/读者句柄）会
 * EPERM/EBUSY —— 有界重试（照 runtime_lock.py 的 os.replace 重试语义）。 */
/* rename 前对来源文件 fsync：掉电窗口内「无 fsync 的 rename」可留下零字节/半截目标——
 * index.json 损坏按规格 fail-closed 不重建，等价整个素材库变砖，值得一次 fsync。
 * 尽力而为：来源是目录、stub 无 openSync/fsyncSync、文件系统不支持时一律忽略。 */
function petStoreSyncFile(fsMod, file) {
  let fd = -1;
  try {
    if (typeof fsMod.openSync === "function" && typeof fsMod.fsyncSync === "function") {
      fd = fsMod.openSync(file, "r+");
      fsMod.fsyncSync(fd);
    }
  } catch (e) { }
  if (fd >= 0) { try { fsMod.closeSync(fd); } catch (e2) { } }
}

function petStoreReplaceFile(fsMod, from, to) {
  petStoreSyncFile(fsMod, from);
  let last = null;
  for (let i = 0; i < PET_STORE_REPLACE_RETRIES; i++) {
    try { fsMod.renameSync(from, to); return; } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") break;
    petStoreSleepSync(50 + i * 25);
  }
  try { fsMod.unlinkSync(from); } catch (e) { }
  throw petErr("io_error", (last && last.message) || "replace");
}

/* 读 index.json：缺文件 = 全新空库（ok/revision 0）；解析/形状坏 = corrupt；
 * schemaVersion 非 1 = unsupported-schema。fail-closed：绝不按空库覆盖坏文件。 */
function petStoreReadIndex(fsMod, root) {
  const file = petStorePath.join(root, "index.json");
  let text;
  try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
    if (e && e.code === "ENOENT") return { state: "ok", fresh: true, revision: 0, packages: [] };
    throw petErr("io_error", (e && e.message) || "read index");
  }
  let st;
  try { st = JSON.parse(text); } catch (e) { return { state: "corrupt" }; }
  if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt" };
  if (st.schemaVersion !== 1) return { state: "unsupported-schema" };
  if (!Array.isArray(st.packages) || typeof st.revision !== "number" || st.revision < 0 || Math.floor(st.revision) !== st.revision) {
    return { state: "corrupt" };
  }
  for (let i = 0; i < st.packages.length; i++) {
    const p = st.packages[i];
    if (!p || typeof p !== "object" || !isPetKey(p.key) || typeof p.rev !== "number" || typeof p.gen !== "number" ||
        !p.manifest || typeof p.manifest.sha256 !== "string" || typeof p.manifest.bytes !== "number" ||
        !p.atlas || typeof p.atlas.sha256 !== "string" || typeof p.atlas.bytes !== "number") {
      return { state: "corrupt" };
    }
  }
  return { state: "ok", revision: st.revision, packages: st.packages };
}

/* index 条目 → §5 冻结的 pkg 形状（剥掉内部 gen 字段，回执/列表不泄内部布局）。 */
function petStorePublicPkg(p) {
  return {
    key: p.key, provider: p.provider, id: p.id, displayName: p.displayName,
    author: p.author == null ? null : p.author, license: p.license == null ? null : p.license,
    format: p.format, width: p.width, height: p.height, createdAt: p.createdAt, rev: p.rev,
    sourceUrl: p.sourceUrl == null ? null : p.sourceUrl,
    manifest: { name: p.manifest.name, sha256: p.manifest.sha256, bytes: p.manifest.bytes },
    atlas: { name: p.atlas.name, mime: p.atlas.mime, sha256: p.atlas.sha256, bytes: p.atlas.bytes },
  };
}

function petStoreTotalBytes(packages) {
  let sum = 0;
  for (let i = 0; i < packages.length; i++) sum += (packages[i].manifest.bytes || 0) + (packages[i].atlas.bytes || 0);
  return sum;
}

/* 写 index：tmp 与目标同目录（同卷，杜绝 EXDEV）+ rename 有界重试。写失败时 tmp
 * 自清；旧 index 仍指旧有效代际 —— 读者永远只见完整新旧之一。 */
function petStoreWriteIndexAtomic(fsMod, root, revision, packages) {
  const file = petStorePath.join(root, "index.json");
  const body = JSON.stringify({ schemaVersion: 1, revision: revision, packages: packages }, null, 2) + "\n";
  const tmp = file + ".tmp." + process.pid + "." + Date.now();
  fsMod.writeFileSync(tmp, body, "utf8");
  petStoreReplaceFile(fsMod, tmp, file);
}

/* packages/<key>/ 下既有 gen-<n> 最大号 +1（崩溃孤儿代际占过的号不复用）。 */
function petStoreNextGen(fsMod, pkgDir) {
  let max = 0;
  let names;
  try { names = fsMod.readdirSync(pkgDir); } catch (e) { return 1; }
  for (let i = 0; i < names.length; i++) {
    const m = /^gen-(\d+)$/.exec(names[i]);
    if (m) { const n = parseInt(m[1], 10); if (n > max) max = n; }
  }
  return max + 1;
}

/* 递归删除（目录或文件）；逐项重试一次以扛 Windows 瞬时占用；失败上抛由调用方决定。 */
function petStoreRmPath(fsMod, target) {
  try {
    fsMod.rmSync(target, { recursive: true, force: true });
  } catch (e) {
    petStoreSleepSync(50);
    fsMod.rmSync(target, { recursive: true, force: true });
  }
}

/* GC 单个键目录下无引用的 gen：只认 gen-<n> 命名；referenced = 该键当前 index 引用号集合。
 * index 非 ok 时不动任何 gen（没有引用真值，不确定则保留）。 */
function petStoreGcPackage(fsMod, pkgDir, referenced, cut) {
  /* cut = now() - GC 宽限（注入时钟算出）：此前这里写死 Date.now()，测试推进假时钟后孤儿代际不回收（J-R1-MAIN-15）；
   * 第二轮 J-R2-MAIN-02：installOnce 漏传 cut 时 undefined 比较恒 false → 刚被替换的旧代际被秒删。不确定则保留。 */
  if (!referenced || !Number.isFinite(cut)) return;
  let names;
  try { names = fsMod.readdirSync(pkgDir); } catch (e) { return; }
  for (let i = 0; i < names.length; i++) {
    const m = /^gen-(\d+)$/.exec(names[i]);
    if (!m) continue;   // 不认识的条目绝不碰
    if (referenced.has(parseInt(m[1], 10))) continue;
    const full = petStorePath.join(pkgDir, names[i]);
    try { if (fsMod.statSync(full).mtimeMs > cut) continue; } catch (e) { continue; }
    try { petStoreRmPath(fsMod, full); } catch (e) { }
  }
}

/* §5：移除包时同步从 config.json 的 enabledCustomIds 剔除该键（最小改动：只替换该数组
 * 并 bump revision，其余字段原样保留；config 损坏/不可读 = 跳过不修——05-config 会
 * fail-closed，这里绝不重建）。写前拿 config.json.lock（与 05-config 同一把锁）并在锁内
 * 重读，防与 pet-config-set 互相覆盖；锁序恒 index→config 一向，无死锁。 */
function petStorePruneEnabledIds(fsMod, root, key) {
  const file = petStorePath.join(root, "config.json");
  let st;
  try { st = JSON.parse(fsMod.readFileSync(file, "utf8")); } catch (e) { return; }
  if (!st || typeof st !== "object" || !Array.isArray(st.enabledCustomIds)) return;
  const next = st.enabledCustomIds.filter((k) => k !== key);
  if (next.length === st.enabledCustomIds.length) return;
  const marker = JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS });
  const lockPath = petStoreAcquireLock(fsMod, file + ".lock", marker);
  try {
    let fresh;
    try { fresh = JSON.parse(fsMod.readFileSync(file, "utf8")); } catch (e) { return; }   // 锁内重读，锁外读可能已错位
    if (!fresh || typeof fresh !== "object" || !Array.isArray(fresh.enabledCustomIds)) return;
    fresh.enabledCustomIds = fresh.enabledCustomIds.filter((k2) => k2 !== key);
    fresh.revision = (typeof fresh.revision === "number" ? fresh.revision : 0) + 1;
    const body = JSON.stringify(fresh, null, 2) + "\n";
    const tmp = file + ".tmp." + process.pid + "." + Date.now();
    fsMod.writeFileSync(tmp, body, "utf8");
    petStoreReplaceFile(fsMod, tmp, file);
  } finally {
    petStoreReleaseLock(fsMod, lockPath, marker);
  }
}

/* 长期库门面（合同 §6 冻结签名）。root 缺省取 petStoreDefaultRoot()；fs/now/log 可注入
 * （测试替身）。view/readAsset 是无锁读者（index 原子替换保证只见完整新旧之一）；
 * install/remove/recover 经进程内队列 + 跨进程锁串行。 */
function createPetStore(opts) {
  const o = opts || {};
  const fsMod = o.fs || petStoreFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petStorePath.resolve(o.root) : petStoreDefaultRoot(process.env);
  petStoreEnsureRoot(fsMod, root, log);
  let queue = Promise.resolve();

  function enqueue(job) {
    const run = queue.then(job, job);
    queue = run.then(function () { }, function () { });
    return run;
  }

  function lockMarker() {
    return JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS });
  }

  function view() {
    const st = petStoreReadIndex(fsMod, root);
    if (st.state !== "ok") return { state: st.state, revision: -1, packages: [], totalBytes: 0 };
    return {
      state: "ok", revision: st.revision,
      packages: st.packages.map(petStorePublicPkg),
      totalBytes: petStoreTotalBytes(st.packages),
    };
  }

  /* 安装/替换（合同 §6 input 形状）。语义：
   * - 同键同 manifest+atlas 哈希 → 幂等返回现有包（replaced:false，不写盘）；
   * - 同键不同哈希且未 replaceApproved → throw exists（detail 带 key/displayName/format）；
   * - replaceApproved 且 expectedRev 给定但既有包 rev 已变 → throw conflict（防 ABA）；
   * - 包数/总量超 caps → throw limit；
   * - signal 中止 → throw cancelled 且不留临时目录；
   * - 成功 → revision 单调 +1，旧代际留给超龄 GC。 */
  function installOnce(input) {
    if (!input || typeof input !== "object") throw petErr("invalid", "input");
    if (!isPetKey(input.key)) throw petErr("invalid", "key");
    if (input.signal && input.signal.aborted) throw petErr("cancelled");
    const mBytes = petStoreToBuffer(input.manifest && input.manifest.bytes);
    const aBytes = petStoreToBuffer(input.atlas && input.atlas.bytes);
    if (!mBytes.length || !aBytes.length) throw petErr("invalid", "empty bytes");
    const mSha = petStoreSha256(mBytes);
    const aSha = petStoreSha256(aBytes);
    if (input.manifest.sha256 && input.manifest.sha256 !== mSha) throw petErr("hash_mismatch", "manifest");
    if (input.atlas.sha256 && input.atlas.sha256 !== aSha) throw petErr("hash_mismatch", "atlas");
    if (typeof input.manifest.name !== "string" || !input.manifest.name ||
        input.manifest.name.indexOf("/") >= 0 || input.manifest.name.indexOf("\\") >= 0 ||
        input.manifest.name.indexOf("..") >= 0) throw petErr("invalid", "manifest name");
    if (typeof input.atlas.name !== "string" || !input.atlas.name ||
        input.atlas.name.indexOf("/") >= 0 || input.atlas.name.indexOf("\\") >= 0 ||
        input.atlas.name.indexOf("..") >= 0) throw petErr("invalid", "atlas name");

    const marker = lockMarker();
    const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
    let stageDir = null;
    try {
      const st = petStoreReadIndex(fsMod, root);   // 锁内重读：不信任锁外状态
      if (st.state === "corrupt") throw petErr("corrupt", "index.json");
      if (st.state === "unsupported-schema") throw petErr("unsupported_schema", "index.json");

      let idx = -1;
      for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === input.key) { idx = i; break; }
      if (idx >= 0) {
        const ex = st.packages[idx];
        if (ex.manifest.sha256 === mSha && ex.atlas.sha256 === aSha &&
            ex.manifest.bytes === mBytes.length && ex.atlas.bytes === aBytes.length) {
          return { ok: true, revision: st.revision, package: petStorePublicPkg(ex), replaced: false };
        }
        if (!input.replaceApproved) {
          const err = petErr("exists");
          err.detail = { key: input.key, displayName: ex.displayName, format: ex.format };
          throw err;
        }
        if (input.expectedRev != null && input.expectedRev !== ex.rev) throw petErr("conflict", "package rev changed");
      } else if (input.expectedRev != null && input.expectedRev > 0) {
        /* 调用方带着「替换既有包 rev=N（N>0）」的预期来，包却不在了（异步下载期间被别的窗口删除）：不得静默复活（J-R2-MAIN-03）；
         * expectedRev === 0 表示 resolve 时包本就不存在，带 replaceApproved:true 的新包正常安装（J-R2F-01）。 */
        throw petErr("conflict", "package removed since resolve");
      }

      const isNew = idx < 0;
      if (st.packages.length + (isNew ? 1 : 0) > PET_STORE_CAPS.maxPackages) throw petErr("limit", "maxPackages");
      const replacedBytes = isNew ? 0 : st.packages[idx].manifest.bytes + st.packages[idx].atlas.bytes;
      if (petStoreTotalBytes(st.packages) - replacedBytes + mBytes.length + aBytes.length > PET_STORE_CAPS.maxTotalBytes) {
        throw petErr("limit", "maxTotalBytes");
      }

      if (input.signal && input.signal.aborted) throw petErr("cancelled");
      const rev = st.revision + 1;
      const stageRel = PET_STORE_STAGE_PREFIX + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      stageDir = petStorePath.join(root, "tmp", stageRel);
      fsMod.mkdirSync(stageDir, { recursive: true });
      fsMod.writeFileSync(petStorePath.join(stageDir, ".owner"),
        JSON.stringify({ pid: process.pid, ts: Date.now(), ns: PET_STORE_OWNER_NS }), "utf8");
      fsMod.writeFileSync(petStorePath.join(stageDir, input.manifest.name), mBytes);
      if (input.signal && input.signal.aborted) throw petErr("cancelled");
      fsMod.writeFileSync(petStorePath.join(stageDir, input.atlas.name), aBytes);
      // 完整性复核：字节在内存里刚哈希过，这里校验落盘尺寸一致（防截断写）。
      if (fsMod.statSync(petStorePath.join(stageDir, input.manifest.name)).size !== mBytes.length ||
          fsMod.statSync(petStorePath.join(stageDir, input.atlas.name)).size !== aBytes.length) {
        throw petErr("io_error", "stage size mismatch");
      }
      if (input.signal && input.signal.aborted) throw petErr("cancelled");

      const pkgDir = petStorePath.join(root, "packages", input.key);
      fsMod.mkdirSync(pkgDir, { recursive: true });
      const genNum = petStoreNextGen(fsMod, pkgDir);
      // 目录 rename 同样走有界重试（目标号唯一，无覆盖歧义）：Windows 上杀软/索引器瞬时持有
      // 刚写完的 stage 目录会让无重试的 rename 直接 EPERM，整次安装 io_error（同文件
      // petStoreReplaceFile 的既有纪律）。
      petStoreReplaceFile(fsMod, stageDir, petStorePath.join(pkgDir, "gen-" + genNum));
      stageDir = null;   // 已发布；此后失败只留 index 无引用的 gen，交给 GC
      const entry = {
        key: input.key,
        provider: typeof input.provider === "string" ? input.provider : "local",
        id: typeof input.id === "string" ? input.id : input.key,
        displayName: typeof input.displayName === "string" ? input.displayName : input.key,
        author: input.author == null ? null : input.author,
        license: input.license == null ? null : input.license,
        format: input.format === 2 ? 2 : 1,
        width: input.width, height: input.height,
        createdAt: now(), rev: rev, sourceUrl: input.sourceUrl == null ? null : input.sourceUrl,
        gen: genNum,
        manifest: { name: input.manifest.name, sha256: mSha, bytes: mBytes.length },
        atlas: { name: input.atlas.name, mime: input.atlas.mime || "application/octet-stream", sha256: aSha, bytes: aBytes.length },
      };
      const packages = st.packages.slice();
      if (idx >= 0) packages[idx] = entry; else packages.push(entry);
      petStoreWriteIndexAtomic(fsMod, root, rev, packages);
      petStoreGcPackage(fsMod, pkgDir, new Set([genNum]), now() - PET_STORE_GC_AGE_MS);   // 旧代际留给宽限期内的无锁读者
      return { ok: true, revision: rev, package: petStorePublicPkg(entry), replaced: idx >= 0 };
    } finally {
      if (stageDir) { try { petStoreRmPath(fsMod, stageDir); } catch (e) { } }   // cancelled/io_error 不留临时目录
      petStoreReleaseLock(fsMod, lockPath, marker);
    }
  }

  function install(input) {
    return enqueue(function () { return installOnce(input); });
  }

  /* 移除：unpublish（index 先去掉条目）→ 删目标包目录（失败留待 GC）→
   * 从 config enabledCustomIds 剔除（§5）。expectedRev 是库 revision（st.revision，
   * 与 view 帧/回执里的 revision 一致；包自身的 rev 只用于 install/replace 的 ABA 判定），
   * 不符 throw conflict；键不存在 throw not_found。只删这一个键的目录。 */
  function removeOnce(key, expectedRev) {
    if (!isPetKey(key)) throw petErr("invalid", "key");
    const marker = lockMarker();
    const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
    try {
      const st = petStoreReadIndex(fsMod, root);
      if (st.state === "corrupt") throw petErr("corrupt", "index.json");
      if (st.state === "unsupported-schema") throw petErr("unsupported_schema", "index.json");
      let idx = -1;
      for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === key) { idx = i; break; }
      if (idx < 0) throw petErr("not_found", key);
      if (st.revision !== expectedRev) throw petErr("conflict", "revision");
      const packages = st.packages.slice();
      packages.splice(idx, 1);
      const rev = st.revision + 1;
      petStoreWriteIndexAtomic(fsMod, root, rev, packages);   // 先 unpublish
      try { petStoreRmPath(fsMod, petStorePath.join(root, "packages", key)); } catch (e) { log("pet store: remove dir failed:", e && e.message); }
      try { petStorePruneEnabledIds(fsMod, root, key); } catch (e) { log("pet store: prune enabledCustomIds failed:", e && e.message); }
      return { ok: true, revision: rev };
    } finally {
      petStoreReleaseLock(fsMod, lockPath, marker);
    }
  }

  function remove(key, expectedRev) {
    return enqueue(function () { return removeOnce(key, expectedRev); });
  }

  /* 读图集字节：包在库但 gen 文件读不到（被外部清掉）→ null；index 非 ok → fail-closed。 */
  function readAsset(key) {
    const st = petStoreReadIndex(fsMod, root);
    if (st.state !== "ok") throw petErr(st.state === "corrupt" ? "corrupt" : "unsupported_schema", "index.json");
    let entry = null;
    for (let i = 0; i < st.packages.length; i++) if (st.packages[i].key === key) { entry = st.packages[i]; break; }
    if (!entry) return null;
    let bytes;
    try {
      bytes = fsMod.readFileSync(petStorePath.join(root, "packages", key, "gen-" + entry.gen, entry.atlas.name));
    } catch (e) { return null; }
    return { bytes: bytes, mime: entry.atlas.mime, sha256: entry.atlas.sha256, name: entry.atlas.name };
  }

  /* 启动恢复（幂等，可重复调）：清超龄的 stage（必须带本命名空间 .owner 标记）、
   * 超龄的 index tmp 残留、index 无引用且超龄的 gen；index 损坏只清 tmp 不动 gen。
   * 全程在锁内，且绝不碰 tmp/packages 之外或不符合命名的东西。 */
  function recover() {
    return enqueue(function () {
      const marker = lockMarker();
      const lockPath = petStoreAcquireLock(fsMod, petStorePath.join(root, "index.json.lock"), marker);
      try {
        const st = petStoreReadIndex(fsMod, root);
        const cut = now() - PET_STORE_GC_AGE_MS;
        const tmpDir = petStorePath.join(root, "tmp");
        let names = null;
        try { names = fsMod.readdirSync(tmpDir); } catch (e) { }
        if (names) {
          for (let i = 0; i < names.length; i++) {
            if (names[i].indexOf(PET_STORE_STAGE_PREFIX) !== 0) continue;
            const full = petStorePath.join(tmpDir, names[i]);
            let okOwner = false, old = false;
            try {
              const stat = fsMod.statSync(full);
              old = stat.mtimeMs <= cut;
              const owner = JSON.parse(fsMod.readFileSync(petStorePath.join(full, ".owner"), "utf8"));
              okOwner = owner && owner.ns === PET_STORE_OWNER_NS;
            } catch (e) { }
            if (old && okOwner) { try { petStoreRmPath(fsMod, full); } catch (e2) { } }
          }
        }
        // root 下的 index tmp 残留（只认自己的前缀，超龄才删）
        let rootNames = null;
        try { rootNames = fsMod.readdirSync(root); } catch (e) { }
        if (rootNames) {
          for (let i = 0; i < rootNames.length; i++) {
            if (rootNames[i].indexOf("index.json.tmp.") !== 0) continue;
            const full = petStorePath.join(root, rootNames[i]);
            try { if (fsMod.statSync(full).mtimeMs <= cut) petStoreRmPath(fsMod, full); } catch (e) { }
          }
        }
        if (st.state === "ok") {
          const ref = new Map();   // key -> Set(gen)
          for (let i = 0; i < st.packages.length; i++) {
            const p = st.packages[i];
            if (!ref.has(p.key)) ref.set(p.key, new Set());
            ref.get(p.key).add(p.gen);
          }
          const pkgRoot = petStorePath.join(root, "packages");
          let keys = null;
          try { keys = fsMod.readdirSync(pkgRoot); } catch (e) { }
          if (keys) {
            for (let i = 0; i < keys.length; i++) {
              const refSet = ref.get(keys[i]) || new Set();
              petStoreGcPackage(fsMod, petStorePath.join(pkgRoot, keys[i]), refSet, cut);
            }
            // index 已无此键 → 整键目录内 gen 全部无引用，逐个走超龄判定
            for (let i = 0; i < keys.length; i++) {
              if (ref.has(keys[i])) continue;
              const dir = petStorePath.join(pkgRoot, keys[i]);
              let gens = null;
              try { gens = fsMod.readdirSync(dir); } catch (e) { }
              if (!gens) continue;
              for (let j = 0; j < gens.length; j++) {
                if (!/^gen-(\d+)$/.test(gens[j])) continue;
                const full = petStorePath.join(dir, gens[j]);
                try { if (fsMod.statSync(full).mtimeMs > cut) continue; } catch (e) { continue; }
                try { petStoreRmPath(fsMod, full); } catch (e2) { }
              }
              try {
                if (fsMod.readdirSync(dir).length === 0 && fsMod.statSync(dir).mtimeMs <= cut) petStoreRmPath(fsMod, dir);
              } catch (e) { }
            }
          }
        }
      } finally {
        petStoreReleaseLock(fsMod, lockPath, marker);
      }
    });
  }

  function dispose() {
    /* 释放引用：在途 job 由队列自然排干（同步 job 无法中断）；重启后由新实例 recover 接管。 */
    queue = Promise.resolve();
  }

  return { view: view, install: install, remove: remove, readAsset: readAsset, recover: recover, dispose: dispose };
}
/* ---------------------------------------------------------------------------
 * ZCode Pet v2 · 宠物配置（specs/pet-library.md「配置」，实现合同 §5/§6，E）
 *
 * config.json（库根）= 跨窗口共享的活跃配置，主进程权威 + revision CAS：
 *   {schemaVersion:1, revision, enabledCustomIds:[], placement, lookEnabled, hoverEnabled,
 *    radius, scalePercent, freePositions}
 * patch 只许 §5 白名单键（不含 schemaVersion/revision，多余键 invalid）；值域校验全在这里。
 * 缺文件 = 默认值，首次读取即写入（幂等，默认保持——老用户/新用户默认行为不变）；
 * 文件损坏 = corrupt fail-closed 保留原字节，绝不默默重建。
 * 并发：config.json.lock（O_EXCL，pid 存活 + 30s 龄兜底接管，照 zupicoApply）；
 * 04-store 的 prune 在 index 锁内拿同一把 config 锁（锁序恒 index→config，无死锁）。
 * 本分片自足：不调用 04-store 的内部函数（跨分片只走合同 §6 冻结的 createPetStore /
 * createPetConfig），因此锁/原子替换在这里有小段同型实现。顶层只声明，零副作用。
 * ------------------------------------------------------------------------- */

const petCfgFs = require("fs");
const petCfgPath = require("path");
const petCfgOs = require("os");

const PET_CFG_LOCK_STALE_MS = 30000;
const PET_CFG_LOCK_TRIES = 40;
const PET_CFG_LOCK_TICK_MS = 100;
const PET_CFG_REPLACE_RETRIES = 10;
const PET_CFG_NS = "pet-config";

/* §5 冻结默认（与合同 JSON 一字不差）。 */
function petConfigDefaults() {
  return {
    schemaVersion: 1, revision: 0,
    enabledCustomIds: [],
    placement: "composer",
    lookEnabled: true, hoverEnabled: true,
    radius: 220, scalePercent: 100,
    freePositions: {},
  };
}

const PET_CFG_PATCH_KEYS = {
  enabledCustomIds: true, placement: true, lookEnabled: true, hoverEnabled: true,
  radius: true, scalePercent: true, freePositions: true,
};

/* patch 校验与归一：返回只含合法键的子集对象；违规 throw invalid（detail=键名）。
 * - enabledCustomIds：数组 ≤16（v557 起原 8）、元素全是合法键（isPetKey）、不重复；
 * - placement ∈ {"composer","free"}；
 * - lookEnabled/hoverEnabled 严格布尔；
 * - radius 整数 100–500；scalePercent 整数 50–150；
 * - freePositions：≤32 项，键=合法键，值恰为 {nx,ny} 且各是 [0,1] 有限数。 */
function petConfigValidatePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw petErr("invalid", "patch");
  const out = {};
  const keys = Object.keys(patch);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!Object.prototype.hasOwnProperty.call(PET_CFG_PATCH_KEYS, k)) throw petErr("invalid", k);   // 含 schemaVersion/revision 与继承键名一并拒绝
    const v = patch[k];
    if (k === "enabledCustomIds") {
      if (!Array.isArray(v) || v.length > 16) throw petErr("invalid", k);   // v557 起上限 16（原 8）
      const seen = new Set();
      for (let j = 0; j < v.length; j++) {
        const id = v[j];
        if (typeof id !== "string" || !isPetKey(id)) throw petErr("invalid", k);
        if (seen.has(id)) throw petErr("invalid", k + ":duplicate");
        seen.add(id);
      }
      out[k] = v.slice();
    } else if (k === "placement") {
      if (v !== "composer" && v !== "free") throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "lookEnabled" || k === "hoverEnabled") {
      if (typeof v !== "boolean") throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "radius") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 100 || v > 500) throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "scalePercent") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 50 || v > 150) throw petErr("invalid", k);
      out[k] = v;
    } else if (k === "freePositions") {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw petErr("invalid", k);
      const fks = Object.keys(v);
      if (fks.length > 32) throw petErr("invalid", k + ":too-many");
      const fp = {};
      for (let j = 0; j < fks.length; j++) {
        const fk = fks[j];
        if (!isPetKey(fk)) throw petErr("invalid", k + ":key");
        const pos = v[fk];
        if (!pos || typeof pos !== "object" || Array.isArray(pos)) throw petErr("invalid", k + ":value");
        const pk = Object.keys(pos);
        if (pk.length !== 2 || pk.indexOf("nx") < 0 || pk.indexOf("ny") < 0) throw petErr("invalid", k + ":value");
        const nx = pos.nx, ny = pos.ny;
        if (typeof nx !== "number" || !isFinite(nx) || nx < 0 || nx > 1) throw petErr("invalid", k + ":nx");
        if (typeof ny !== "number" || !isFinite(ny) || ny < 0 || ny > 1) throw petErr("invalid", k + ":ny");
        fp[fk] = { nx: nx, ny: ny };
      }
      out[k] = fp;
    }
  }
  return out;
}

/* 存量 config 的读侧校验（宽容未知键做前向兼容，已知键逐个验型）。 */
function petConfigCheckStored(st) {
  if (!st || typeof st !== "object" || Array.isArray(st)) return false;
  if (typeof st.revision !== "number" || st.revision < 0 || Math.floor(st.revision) !== st.revision) return false;
  if (!Array.isArray(st.enabledCustomIds) || st.enabledCustomIds.length > 16) return false;
  for (let i = 0; i < st.enabledCustomIds.length; i++) if (!isPetKey(st.enabledCustomIds[i])) return false;
  if (st.placement !== "composer" && st.placement !== "free") return false;
  if (typeof st.lookEnabled !== "boolean" || typeof st.hoverEnabled !== "boolean") return false;
  if (typeof st.radius !== "number" || !Number.isInteger(st.radius) || st.radius < 100 || st.radius > 500) return false;
  if (typeof st.scalePercent !== "number" || !Number.isInteger(st.scalePercent) || st.scalePercent < 50 || st.scalePercent > 150) return false;
  if (!st.freePositions || typeof st.freePositions !== "object" || Array.isArray(st.freePositions)) return false;
  const fks = Object.keys(st.freePositions);
  if (fks.length > 32) return false;
  for (let i = 0; i < fks.length; i++) {
    if (!isPetKey(fks[i])) return false;
    const pos = st.freePositions[fks[i]];
    if (!pos || typeof pos !== "object") return false;
    if (typeof pos.nx !== "number" || !isFinite(pos.nx) || pos.nx < 0 || pos.nx > 1) return false;
    if (typeof pos.ny !== "number" || !isFinite(pos.ny) || pos.ny < 0 || pos.ny > 1) return false;
  }
  return true;
}

function petCfgSleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { }
}

/* 同目录 tmp + rename 原子替换；Windows EPERM/EBUSY 有界重试（照 runtime_lock 语义）。 */
function petCfgReplaceFile(fsMod, from, to) {
  petStoreSyncFile(fsMod, from);   // rename 前 fsync（WDA：掉电防半截 config；尽力而为）
  let last = null;
  for (let i = 0; i < PET_CFG_REPLACE_RETRIES; i++) {
    try { fsMod.renameSync(from, to); return; } catch (e) { last = e; }
    if (last && last.code !== "EPERM" && last.code !== "EBUSY" && last.code !== "EACCES") break;
    petCfgSleepSync(50 + i * 25);
  }
  try { fsMod.unlinkSync(from); } catch (e) { }
  throw petErr("io_error", (last && last.message) || "replace");
}

/* O_EXCL 锁（照 zupicoApply：pid 存活主判据 + 30s 龄兜底 + 接管后内容核对）。 */
function petCfgAcquireLock(fsMod, lockPath, marker) {
  for (let i = 0; i < PET_CFG_LOCK_TRIES; i++) {
    try {
      const fd = fsMod.openSync(lockPath, "wx");
      try { fsMod.writeFileSync(fd, marker); } finally { fsMod.closeSync(fd); }
      return lockPath;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw petErr("io_error", (e && e.message) || "lock");
      /* 先量锁龄，再单独解析内容：空 / 截断 / 非法 JSON 的锁是崩溃留下的（写在 openSync(wx) 与 writeFileSync
       * 之间），没有 pid 可查，只能按锁龄判——刚建的空锁（毫秒级）是在途持有者，超过阈值才接管。此前解析失败
       * 就跳过判定，锁会永久死锁（第一轮审查 J-R1-MAIN-05）。 */
      let stale = false;
      let age = NaN;
      try { age = Date.now() - fsMod.statSync(lockPath).mtimeMs; } catch (e3) { /* 锁刚被释放：下一轮重试 */ }
      if (Number.isFinite(age)) {
        let owner = null, parsed = false;
        try { owner = JSON.parse(fsMod.readFileSync(lockPath, "utf8")); parsed = !!(owner && typeof owner === "object"); } catch (e3) { /* 空 / 截断 */ }
        if (!parsed) {
          stale = age > PET_CFG_LOCK_STALE_MS;
        } else {
          let alive = true;
          if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
            try { process.kill(owner.pid, 0); alive = true; } catch (e2) { alive = !!e2 && e2.code === "EPERM"; }
          }
          stale = !alive || age > PET_CFG_LOCK_STALE_MS;
        }
      }
      if (stale) {
        try {
          const tmp = lockPath + ".tmp." + process.pid;
          fsMod.writeFileSync(tmp, marker);
          fsMod.renameSync(tmp, lockPath);
          if (fsMod.readFileSync(lockPath, "utf8") === marker) return lockPath;
        } catch (e4) { }
      }
    }
    petCfgSleepSync(PET_CFG_LOCK_TICK_MS);
  }
  throw petErr("busy", "pet config lock");
}

function petCfgReleaseLock(fsMod, lockPath, marker) {
  try {
    if (fsMod.readFileSync(lockPath, "utf8") === marker) fsMod.unlinkSync(lockPath);
  } catch (e) { }
}

/* 建库根（仅 mkdir 0700 / 非 win32 chmod；win32 的目录根 ACL 由 04-store 统一设一次，
 * 服务层 createPetLibraryDefault 总是同时装配 store+config，不重复起 PowerShell）。 */
function petCfgEnsureRoot(fsMod, root) {
  fsMod.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = fsMod.lstatSync(root);
  if (!stat.isDirectory()) throw petErr("io_error", "library root is not a directory");
  if (process.platform !== "win32" && (stat.mode & 0o777) !== 0o700) fsMod.chmodSync(root, 0o700);
}

/* 库根定位：与 04-store.petStoreDefaultRoot 同款（env ZUSAGE_PETS_DIR 覆盖 + ~ 展开；
 * ZCODE_DESKTOP_HOME_DIR 定 home）。本分片自足复制，独立加载（无 04-store）也能定位。 */
function petCfgDefaultRoot(env) {
  const e = env || process.env;
  const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
    ? e.ZCODE_DESKTOP_HOME_DIR : petCfgOs.homedir();
  const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
  if (override) {
    if (override === "~" || override.indexOf("~/") === 0) return petCfgPath.join(home, override.slice(2));
    return petCfgPath.resolve(override);
  }
  return petCfgPath.join(home, ".zcode", "zusage-pets");
}

/* 配置门面（合同 §6 冻结签名）。root 缺省同库根；fs/now 可注入。 */
function createPetConfig(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const now = o.now || Date.now;

  /* 只读解析（不拿锁、不落盘）：缺文件返回 null；损坏/未来 schema = fail-closed 状态。
   * set() 在锁内用它重读——不能调 get()，get() 的首次落盘也要拿同一把锁（同一进程内不可重入）。 */
  function readState() {
    const file = petCfgPath.join(root, "config.json");
    let text;
    try { text = fsMod.readFileSync(file, "utf8"); } catch (e) {
      if (e && e.code !== "ENOENT") throw petErr("io_error", (e && e.message) || "read config");
      return null;
    }
    let st;
    try { st = JSON.parse(text); } catch (e) { return { state: "corrupt", revision: -1, config: null }; }
    if (!st || typeof st !== "object" || Array.isArray(st)) return { state: "corrupt", revision: -1, config: null };
    if (st.schemaVersion !== 1) return { state: "unsupported-schema", revision: -1, config: null };
    if (!petConfigCheckStored(st)) return { state: "corrupt", revision: -1, config: null };
    return { state: "ok", revision: st.revision, config: st };
  }

  /* 读：缺文件 = 默认值并落盘（首次读取即写入，幂等）。
   * 首次落盘在 config.json.lock 内做并二次检查：此前无锁地 tmp+rename，会把并发 set() 刚写出的
   * revision:1 整份盖回默认值（第一轮审查 J-R1-MAIN-15）。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const st = readState();
    if (st !== null) return st;
    const file = petCfgPath.join(root, "config.json");
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_CFG_NS });
    const lockPath = petCfgAcquireLock(fsMod, file + ".lock", marker);
    try {
      const fresh = readState();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const cfg = petConfigDefaults();
      const tmp = file + ".tmp." + process.pid + "." + now();
      fsMod.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
      petCfgReplaceFile(fsMod, tmp, file);
      return { state: "ok", revision: 0, config: cfg };
    } finally { petCfgReleaseLock(fsMod, lockPath, marker); }
  }

  /* CAS 写：锁内重读 → revision 比对 → 合并 patch → revision+1 原子写。
   * 参数校验失败也返回 rejected promise（契约：set 恒返回 Promise）。 */
  function set(expectedRevision, patch) {
    let valid;
    try {
      valid = petConfigValidatePatch(patch);   // 先验参，不碰磁盘
    } catch (e) { return Promise.reject(e); }
    return new Promise(function (resolve, reject) {
      const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PET_CFG_NS });
      let lockPath;
      try {
        lockPath = petCfgAcquireLock(fsMod, petCfgPath.join(root, "config.json.lock"), marker);
      } catch (e) { reject(e); return; }
      try {
        let cur = readState();
        if (cur === null) cur = { state: "ok", revision: 0, config: petConfigDefaults() };   // 缺文件：以默认值为基底直接写出 revision 1
        if (cur.state === "corrupt") throw petErr("corrupt", "config.json");
        if (cur.state === "unsupported-schema") throw petErr("unsupported_schema", "config.json");
        const base = cur.config || petConfigDefaults();
        if (base.revision !== expectedRevision) throw petErr("conflict", "revision");
        const merged = Object.assign({}, base, valid);
        merged.schemaVersion = 1;
        merged.revision = base.revision + 1;
        const file = petCfgPath.join(root, "config.json");
        const tmp = file + ".tmp." + process.pid + "." + now();
        fsMod.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", "utf8");
        petCfgReplaceFile(fsMod, tmp, file);
        resolve({ ok: true, revision: merged.revision, config: merged });
      } catch (e) {
        reject(e);
      } finally {
        petCfgReleaseLock(fsMod, petCfgPath.join(root, "config.json.lock"), marker);
      }
    });
  }

  return { get: get, set: set };
}
/* 06-service.cjs（D）——宠物素材库服务编排：协议动作、计划 token、并发闸、取消、
 * 进度与分块推送。合同 §3/§7/§8。零 Electron require：nativeImage/dialog/BrowserWindow
 * 经 deps 注入；wc 只用 wc.id；推送与回执一律经 deps.push / deps.deliver / deps.broadcast。
 * 依赖：00-parse（PET_ERR/petErr/parsePetInput/parsePetInputAs/parsePetdexScript/parsePetJson/
 * validatePetManifest/atlasVersion/petKeyOf/isPetKey/safePetId）、01-zip（petZipRead）、
 * 02-image（petImageVerify）、03-fetch（petFetchBounded/petFetchLimitBytes/PET_FETCH_LIMITS）、
 * 04-store（createPetStore）、05-config（createPetConfig）。 */

const petCrypto = require("crypto");
const petFs = require("fs");
const petPath = require("path");
const petOs = require("os");

const PET_PROTOCOL = 1;
const PET_LIB_CAPS = { maxVisible: 16, maxPackages: 50, maxTotalBytes: 134217728 };   // v557 起 maxVisible 16（原 8）
const PET_LIB_PLAN_TTL_MS = 10 * 60 * 1000;
const PET_LIB_PROGRESS_MIN_MS = 200;
const PET_LIB_CHUNK_BYTES = 262144;
const PET_LIB_MAX_TASKS = 2;
const PET_LIB_TASKS_PER_WC = 1;
const PET_LIB_TOKENS_PER_WC = 4;     /* 计划令牌每窗/全局上限：令牌可携带本地导入缓冲（≤16MiB），不能无限囤积 */
const PET_LIB_TOKENS_MAX = 16;
const PET_LIB_PROVIDERS = ["awesome-codex-pet", "petdex", "codex-pet-share"];
/* PC4 V2 共享单例（P7 换挂）：pc4ChatService 由 10-companion-coordinator 按 typeof 探测委托
 * chat-*（13 分片工厂在装配期经 deps 适配注入，见 createPetLibraryDefault）；pc4StoreShared 是
 * 协调器与通知服务 V2 配置视图共用的唯一 store 实例（装配期创建，零 I/O；读在 peek/get）。 */
var pc4ChatService = null;
var pc4StoreShared = null;
/* G 扩展动作键表（P7 换挂后的最终键集 = 素材库 PET_LIB_REQ_KEYS + 通知 + anim 清单；V1 bhv 键
 * 已随 10-behavior-service 删除，env/weather/chat 走 pc4-* 直路由不在本表）。惰性合并：11/14
 * 分片声明各自的 PET_*_REQ_KEYS（const，拼接序在本分片之后），只有调用期 typeof 探测才安全。 */
let PET_EXT_REQ_KEYS = null;
function petExtReqKeys() {
  if (PET_EXT_REQ_KEYS === null) {
    PET_EXT_REQ_KEYS = Object.assign({},
      typeof PET_NOTIFY_REQ_KEYS !== "undefined" ? PET_NOTIFY_REQ_KEYS : {},
      typeof PET_ANIM_REQ_KEYS !== "undefined" ? PET_ANIM_REQ_KEYS : {});
  }
  return PET_EXT_REQ_KEYS;
}
function petExtHasAction(action) {
  return typeof action === "string" && Object.prototype.hasOwnProperty.call(petExtReqKeys(), action);
}
const PET_LIB_ACP_API_HOST = "api.github.com";
const PET_LIB_SHA_RE = /^[0-9a-f]{64}$/;

/* 主进程分发键集严格白名单（多余键 = invalid；action/requestId 是泵传输层字段） */
const PET_LIB_REQ_KEYS = {
  "pet-lib-list": ["action", "requestId"],
  "pet-config-get": ["action", "requestId"],
  "pet-config-set": ["action", "requestId", "expectedRevision", "patch"],
  "pet-lib-resolve": ["action", "requestId", "text", "provider"],
  "pet-lib-import-local": ["action", "requestId"],
  "pet-lib-install": ["action", "requestId", "token", "replaceApproved"],
  "pet-lib-cancel": ["action", "requestId", "taskId"],
  "pet-lib-remove": ["action", "requestId", "key", "expectedRevision"],
  "pet-lib-get-asset": ["action", "requestId", "key", "sha256"],
};

/* 错误码 → 失败信封 stage（合同 §4 分组） */
const PET_LIB_STAGE_BY_CODE = {};
["empty", "too_long", "multiline", "control_char", "second_command", "unsupported_input", "bad_id",
  "unsupported_flag", "duplicate_flag", "bad_raw_base", "mixed_refs", "unsafe_url", "unsupported_host",
  "unsupported_provider", "ambiguous_pair", "script_too_large"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "parse"; });
["network", "timeout", "http_error", "too_large", "redirect_rejected"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "fetch"; });
["bad_json", "duplicate_json_key", "proto_key", "manifest_not_object", "manifest_conflict", "manifest_bad_field",
  "unknown_manifest_key", "unsafe_sheet_path", "bad_sprite_version", "manifest_atlas_mismatch", "bad_atlas",
  "id_mismatch", "hash_mismatch", "size_mismatch", "bad_image", "animated_image", "bad_zip"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "verify"; });
["exists", "conflict", "limit", "not_found", "corrupt", "unsupported_schema", "io_error"].forEach(function (c) { PET_LIB_STAGE_BY_CODE[c] = "store"; });

/* acp 的固定路由（合同 §8；URL 只在这里与服务层构造，渲染端永不见） */
function petLibAcpRawRoute(ref) {
  return { hosts: ["raw.githubusercontent.com"], pathRe: new RegExp("^/legeling/awesome-codex-pet/" + (ref === "main" ? "main" : String(ref)) + "/(?:install-manifest\\.json|pets/[a-z0-9][a-z0-9-]{0,127}/(?:pet\\.json|spritesheet\\.webp))$") };
}
const PET_LIB_ACP_API_ROUTE = { hosts: [PET_LIB_ACP_API_HOST], pathRe: /^\/repos\/legeling\/awesome-codex-pet\/commits\/main$/ };
const PET_LIB_ACP_API_COMMIT_URL = "https://" + PET_LIB_ACP_API_HOST + "/repos/legeling/awesome-codex-pet/commits/main";
const PET_LIB_PETDEX_SCRIPT_ROUTE = { hosts: ["petdex.dev"], pathRe: /^\/install\/[a-z0-9][a-z0-9-]{0,127}$/ };
const PET_LIB_SHARE_API_ROUTE = { hosts: ["codex-pets.net"], pathRe: /^\/api\/pets\/[a-z0-9][a-z0-9-]{0,127}\/share-data$/ };
const PET_LIB_SHARE_DL_ROUTE = { hosts: ["codex-pets.net"], pathRe: /^\/api\/pets\/[a-z0-9][a-z0-9-]{0,127}\/download$/ };
const PET_LIB_SHARE_API_BASE = "https://codex-pets.net";   // 固定常量（PROVIDERS["codex-pet-share"].apiBase 同源）
const PET_LIB_PETDEX_ASSET_ROUTE = { hosts: ["assets.petdex.dev"], pathRe: /^\// };

function petLibNewToken() { return petCrypto.randomBytes(18).toString("base64url"); }
function petLibNewTaskId() { return "t-" + petCrypto.randomBytes(9).toString("base64url"); }

/* detail 安全化：字符串清洗截 120；exists 的对象 detail 原样透传给 UI（渲染端转义展示），
 * 但进回执前经 JSON 序列化截断防超大对象。 */
function petLibSafeDetail(v) {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
  if (typeof v === "object") {
    try { return JSON.stringify(v).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120); } catch (e) { return "[object]"; }
  }
  return String(v).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 120);
}

function petLibEnvelope(e, fallbackStage) {
  /* 查表一律 own-property：普通对象查表会把 constructor / toString 这类继承键名当成「已知」（J-R1-MAIN-10） */
  const has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  const code = e && typeof e.code === "string" && has(PET_ERR, e.code) ? e.code : "io_error";
  const env = { ok: false, error: code };
  const stage = (has(PET_LIB_STAGE_BY_CODE, code) && PET_LIB_STAGE_BY_CODE[code]) || fallbackStage;
  if (stage) env.stage = stage;
  if (e && e.httpStatus) env.httpStatus = e.httpStatus;
  const d = petLibSafeDetail(e && e.detail);
  if (d !== undefined) env.detail = d;
  return env;
}

function petLibBasename(name) {
  const i = String(name || "").lastIndexOf("/");
  return i >= 0 ? String(name).slice(i + 1) : String(name || "");
}

/* ---------- 在线记录校验 ---------- */

/* codexpet index 记录（合同 §8）：记录自有属性逐项对账。 */
function petLibValidateAcpIndexRecord(obj, id) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw petErr("manifest_not_object", "index");
  if (obj.schemaVersion !== 1) throw petErr("unsupported_schema", "index schemaVersion");
  if (!obj.pets || typeof obj.pets !== "object" || Array.isArray(obj.pets)) throw petErr("manifest_bad_field", "pets");
  const rec = obj.pets[id];
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) throw petErr("not_found", "index " + id);
  const need = ["petJsonSha256", "petJsonBytes", "spritesheetSha256", "spritesheetBytes", "spriteVersionNumber", "spritesheetWidth", "spritesheetHeight"];
  for (let i = 0; i < need.length; i++) {
    if (rec[need[i]] === undefined) throw petErr("manifest_bad_field", need[i]);
  }
  if (!PET_LIB_SHA_RE.test(rec.petJsonSha256) || !PET_LIB_SHA_RE.test(rec.spritesheetSha256)) throw petErr("manifest_bad_field", "sha256");
  if (!Number.isSafeInteger(rec.petJsonBytes) || rec.petJsonBytes <= 0 || rec.petJsonBytes > PET_FETCH_LIMITS.manifestBytes) throw petErr("manifest_bad_field", "petJsonBytes");
  if (!Number.isSafeInteger(rec.spritesheetBytes) || rec.spritesheetBytes <= 0 || rec.spritesheetBytes > PET_FETCH_LIMITS.atlasBytes) throw petErr("manifest_bad_field", "spritesheetBytes");
  if (rec.spriteVersionNumber !== 1 && rec.spriteVersionNumber !== 2) throw petErr("bad_sprite_version");
  return rec;
}

function petLibValidatePetdexManifest(obj, id, dims) {
  const out = validatePetManifest(obj, dims || undefined, { allowLegacyV2: false });
  if (out.id !== id) throw petErr("id_mismatch");
  return out;
}

/* 默认 head-sha 解析：GET commits/main → {sha:40hex}。测试可经 deps.resolveHeadSha 打桩。 */
function petLibResolveHeadShaDefault(fetchBounded, signal, log) {
  return fetchBounded(PET_LIB_ACP_API_COMMIT_URL, {
    route: PET_LIB_ACP_API_ROUTE, limitBytes: petFetchLimitBytes("manifest"), signal: signal,
  }).then(function (res) {
    const obj = parsePetJson(res.bytes.toString("utf8"));
    const sha = obj && obj.sha;
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) throw petErr("manifest_bad_field", "head sha");
    return sha;
  });
}

/* ---------- 服务实例 ---------- */

function createPetLibrary(deps) {
  const store = deps.store;
  const config = deps.config;
  const fetchBounded = deps.fetchBounded || petFetchBounded;
  const push = deps.push || function () { return Promise.resolve(false); };
  const deliver = deps.deliver || function () { return Promise.resolve(false); };
  const broadcast = deps.broadcast || null;   // 可选：库/配置变更广播；缺省退化为只推发起窗
  const log = deps.log || function () { };
  const now = deps.now || Date.now;
  const caps = deps.caps || PET_LIB_CAPS;
  // v558 种子只在默认装配显式开启时执行；直接构造内层工厂的测试与替代装配不种子
  const nativeImage = deps.nativeImage || null;
  const dialog = deps.dialog || null;
  const BrowserWindow = deps.BrowserWindow || null;
  const resolveHeadSha = deps.resolveHeadSha || petLibResolveHeadShaDefault;
  const makeDecoder = deps.makeDecoder || petLibMakeRendererDecoder;   // WebP 真实解码：请求方可信渲染进程（见 petLibRendererDecode）
  const extHandle = deps.extHandle || null;   // G 扩展分发器（createPetLibraryDefault 装配；直接构造内层工厂不接扩展，零行为变化）
  const extDispose = deps.extDispose || null;
  const extCancelByWc = deps.extCancelByWc || null;   // G 扩展分发器的窗口级收口（F：中止该窗在途聊天）

  const tokens = new Map();   // token → entry（绑定 wcId + 计划 + TTL；单次消费）
  const tasks = new Map();    // taskId → task
  const resolves = new Map(); // 序号 → { wcId, controller }：在途 resolve，cancelByWc / disposeAll 同步中止
  let resolveSeq = 0;

  function wcIdOf(wc) { return wc && typeof wc.id !== "undefined" ? wc.id : null; }

  function deliverOk(wc, requestId, result) {
    return Promise.resolve().then(function () { return deliver(wc, requestId, result); }).catch(function () { });
  }

  function pushMsg(wc, msg) {
    return Promise.resolve().then(function () { return push(wc, msg); }).catch(function () { return false; });
  }

  /* H 受信动画扩展（smart-pet-animations.md（git 历史）；roles/H-integration.md §1.3）：装配送块 io——petAnimExtRoutePre
   * 复用与 handleGetAsset 逐字节同款的回执 + chunk/chunk-end 协议送内置扩展图集。分片缺席（子集夹具）时
   * typeof 守卫跳过；14 分片自带 io 不全 → 置空的降级（RoutePre 恒 false，落回原 get-asset 流程）。 */
  if (typeof petAnimExtSetIo === "function") {
    try { petAnimExtSetIo({ deliverOk: deliverOk, pushMsg: pushMsg, protocol: PET_PROTOCOL, chunkBytes: PET_LIB_CHUNK_BYTES }); } catch (e) { }
  }

  /* 有 broadcast（inject-main 装配：petPush 扇出到全部可信主窗口）→ 广播；否则只推发起窗口，
   * 发起窗口至少自己一致（status().broadcast 仍为 false，不谎报跨窗能力）。 */
  function broadcastMsg(msg, wc) {
    if (broadcast) return Promise.resolve().then(function () { return broadcast(msg); }).catch(function () { });
    return wc ? pushMsg(wc, msg) : Promise.resolve();
  }

  function libView() { return store.view(); }

  /* 广播帧严格按合同 §3 形状（state 只在 list/config-get 回执里增补，广播不带） */
  function viewFrame(st) {
    return { protocol: PET_PROTOCOL, kind: "view", revision: st.revision, packages: st.packages, totalBytes: st.totalBytes, caps: caps };
  }

  function cfgFrame(st) {
    return { protocol: PET_PROTOCOL, kind: "config", revision: st.revision, config: st.config };
  }

  /* ---------- token ---------- */

  function peekToken(token, wcId) {
    const t = tokens.get(token);
    if (!t) return { error: "token_invalid" };
    if (t.expiresAt <= now()) { tokens.delete(token); return { error: "token_expired" }; }
    if (t.wcId !== wcId) return { error: "token_invalid" };
    return { entry: t };
  }

  function consumeToken(token) { tokens.delete(token); }

  function sweepTokens() {
    const t0 = now();
    tokens.forEach(function (t, tok) { if (t.expiresAt <= t0) tokens.delete(tok); });
  }

  function evictOldestToken(wcId) {   // wcId 为 null = 全局
    let oldest = null;
    tokens.forEach(function (t, tok) {
      if (wcId !== null && t.wcId !== wcId) return;
      if (!oldest || t.expiresAt < oldest.t.expiresAt) oldest = { tok: tok, t: t };
    });
    if (oldest) tokens.delete(oldest.tok);
  }

  function issueToken(wcId, entry) {
    sweepTokens();
    let mine = 0;
    tokens.forEach(function (t) { if (t.wcId === wcId) mine++; });
    while (mine >= PET_LIB_TOKENS_PER_WC) { evictOldestToken(wcId); mine--; }   // 同窗旧计划让位（旧令牌再用 = token_invalid → 重新 resolve）
    while (tokens.size >= PET_LIB_TOKENS_MAX) evictOldestToken(null);
    const token = petLibNewToken();
    entry.wcId = wcId;
    entry.expiresAt = now() + PET_LIB_PLAN_TTL_MS;
    tokens.set(token, entry);
    return token;
  }

  /* 同键同内容 = 幂等（合同 §6）：计划携带的哈希/字节（acp index 记录或本地缓冲）与既有包逐项一致。
   * petdex 无校验和记录 → null（不能判定，按 exists 走确认）。 */
  function sameContentAs(existing, entry) {
    if (!existing || !existing.manifest || !existing.atlas) return false;
    let m = entry.manifestRecord ? { sha256: entry.manifestRecord.sha256, bytes: entry.manifestRecord.bytes } : null;
    let a = entry.atlasRecord ? { sha256: entry.atlasRecord.sha256, bytes: entry.atlasRecord.bytes } : null;
    if (entry.buffers) {
      const mb = Buffer.from(entry.buffers.manifestText, "utf8");
      m = { sha256: petCrypto.createHash("sha256").update(mb).digest("hex"), bytes: mb.length };
      a = { sha256: petCrypto.createHash("sha256").update(entry.buffers.atlasBuf).digest("hex"), bytes: entry.buffers.atlasBuf.length };
    }
    if (!m || !a) return false;
    return existing.manifest.sha256 === m.sha256 && existing.manifest.bytes === m.bytes &&
      existing.atlas.sha256 === a.sha256 && existing.atlas.bytes === a.bytes;
  }

  /* ---------- 计划构造 ---------- */

  function planFrame(entry, token) {
    const st = store.view();
    let existing = null;
    let row = null;
    if (entry.key) {
      for (let i = 0; i < st.packages.length; i++) {
        if (st.packages[i].key === entry.key) {
          row = st.packages[i];
          existing = { key: row.key, displayName: row.displayName, format: row.format };
          entry.existingRev = row.rev;
          break;
        }
      }
      if (!row) entry.existingRev = 0;   // resolve 时不存在 = 0：install 时若已被别的窗口装上（ABA）一律 conflict
    }
    const same = row ? sameContentAs(row, entry) : false;
    return {
      token: token, provider: entry.provider || null, id: entry.id || null,
      displayName: entry.displayName || null, author: entry.author || null, license: entry.license || null,
      format: entry.format || null, source: entry.source || null,
      bytes: entry.bytes || null, existing: existing,
      replaceRequested: !!existing && !same, sameContent: same, requiresProviderConfirmation: !!entry.needsConfirm,
      warnings: entry.warnings || [],
    };
  }

  /* ---------- resolve（在线 provider） ---------- */

  function resolveOnline(entry, signal, wc) {
    if (entry.provider === "awesome-codex-pet") return resolveAcp(entry, signal, wc);
    if (entry.provider === "codex-pet-share") return resolveShare(entry, signal);
    return resolvePetdex(entry, signal, wc);
  }

  function resolveAcp(entry, signal, wc) {
    let shaPromise;
    if (entry.ref === "main") {
      shaPromise = Promise.resolve().then(function () { return resolveHeadSha(fetchBounded, signal, log); });
    } else {
      shaPromise = Promise.resolve(entry.ref);   // 40hex 已由 parse 钉死
    }
    return shaPromise.then(function (sha) {
      entry.ref = sha;
      const url = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + sha + "/install-manifest.json";
      return fetchBounded(url, { route: petLibAcpRawRoute(sha), limitBytes: petFetchLimitBytes("manifest"), signal: signal });
    }).then(function (res) {
      const index = parsePetJson(res.bytes.toString("utf8"));
      const rec = petLibValidateAcpIndexRecord(index, entry.id);
      entry.manifestRecord = { sha256: rec.petJsonSha256, bytes: rec.petJsonBytes };
      entry.atlasRecord = { sha256: rec.spritesheetSha256, bytes: rec.spritesheetBytes, width: rec.spritesheetWidth, height: rec.spritesheetHeight };
      entry.format = rec.spriteVersionNumber;
      entry.bytes = { manifest: rec.petJsonBytes, atlas: rec.spritesheetBytes };
      entry.displayName = null;
      entry.author = entry.id.indexOf("--") > 0 ? entry.id.slice(entry.id.indexOf("--") + 2) : null;
      entry.license = null;
      entry.warnings = [];
      return entry;
    });
  }

  function resolvePetdex(entry, signal, wc) {
    const scriptUrl = "https://petdex.dev/install/" + entry.id;
    return fetchBounded(scriptUrl, {
      route: PET_LIB_PETDEX_SCRIPT_ROUTE, limitBytes: petFetchLimitBytes("script"), signal: signal,
    }).then(function (res) {
      const pair = parsePetdexScript(res.bytes.toString("utf8"));
      entry.manifestUrl = pair.manifestUrl;
      entry.atlasUrl = pair.imageUrl;
      const m = pair.manifestUrl.match(/\/([a-z0-9][a-z0-9-]*)\.json$/);
      return fetchBounded(pair.manifestUrl, {
        route: PET_LIB_PETDEX_ASSET_ROUTE, limitBytes: petFetchLimitBytes("manifest"), signal: signal,
        referer: PROVIDERS.petdex.assetReferer,
      }).then(function (mres) {
        const obj = parsePetJson(mres.bytes.toString("utf8"));
        const out = petLibValidatePetdexManifest(obj, entry.id, null);
        entry.manifestRecord = null;
        entry.atlasRecord = null;
        entry.format = out.spriteVersionNumber;
        entry.displayName = out.displayName;
        entry.author = null;
        entry.license = null;
        entry.manifestBytes = mres.bytes.length;
        entry.bytes = { manifest: mres.bytes.length, atlas: null };
        entry.warnings = ["no_upstream_checksum"];
        return entry;
      });
    });
  }

  /* codex-pets.net（npm codex-pets 0.3.0 实证）：share-data → {pet:{id, downloadUrl?, displayName, ...}}；
   * pet.id 必须与请求 slug 严格一致；downloadUrl 只认同站绝对 https URL 或 / 开头相对路径，
   * 缺省回 /api/pets/<id>/download。无上游校验和 → warnings=["no_upstream_checksum"]（petdex 同款）。 */
  function resolveShare(entry, signal) {
    const shareUrl = PET_LIB_SHARE_API_BASE + "/api/pets/" + entry.id + "/share-data";
    return fetchBounded(shareUrl, {
      route: PET_LIB_SHARE_API_ROUTE, limitBytes: petFetchLimitBytes("manifest"), signal: signal,
    }).then(function (res) {
      const obj = parsePetJson(res.bytes.toString("utf8"));
      const pet = obj && typeof obj === "object" && !Array.isArray(obj) ? obj.pet : null;
      if (!pet || typeof pet !== "object" || typeof pet.id !== "string" || pet.id !== entry.id) throw petErr("bad_json", "pet.id");
      let dl = typeof pet.downloadUrl === "string" && pet.downloadUrl ? pet.downloadUrl : "/api/pets/" + entry.id + "/download";
      if (/^https:\/\/codex-pets\.net\//i.test(dl)) {
        let du;
        try { du = new URL(dl); } catch (e) { throw petErr("bad_json", "downloadUrl"); }
        dl = du.pathname + (du.search || "");
      } else if (dl.charCodeAt(0) !== 47) {
        throw petErr("bad_json", "downloadUrl");
      }
      if (!/^\/api\/pets\/[a-z0-9][a-z0-9-]{0,127}\/download$/.test(dl.split("?")[0])) throw petErr("bad_json", "downloadUrl");
      entry.manifestUrl = PET_LIB_SHARE_API_BASE + dl;
      entry.format = typeof pet.spriteVersionNumber === "number" ? pet.spriteVersionNumber : null;
      entry.displayName = typeof pet.displayName === "string" ? pet.displayName : null;
      entry.author = typeof pet.ownerName === "string" ? pet.ownerName : null;
      entry.license = null;
      entry.manifestBytes = 0;
      entry.bytes = { manifest: null, atlas: null };
      entry.warnings = ["no_upstream_checksum"];
      return entry;
    });
  }

  /* ---------- install 资产获取 ---------- */

  function makeProgressReporter(task, wc) {
    let lastAt = 0;
    return function report(phase, received, total, force) {
      task.phase = phase;
      const t = now();
      if (!force && t - lastAt < PET_LIB_PROGRESS_MIN_MS) return Promise.resolve();
      lastAt = t;
      return pushMsg(wc, { protocol: PET_PROTOCOL, kind: "progress", taskId: task.taskId, phase: phase, received: received, total: total });
    };
  }

  function fetchWithProgress(url, routeOpts, task, wc, baseReceived, totalKnown) {
    let last = 0;
    return fetchBounded(url, {
      route: routeOpts.route, limitBytes: routeOpts.limitBytes, signal: task.controller.signal,
      referer: routeOpts.referer,
      onProgress: function (received, declared) {
        /* 只有总量已知（acp：index 记录的两文件字节数）才允许按声明长度锁定 total；
         * petdex 无字节数记录（totalExpected=null）→ total 保持 null（合同 §3：总量未知时 total:null），
         * 绝不把首文件的 Content-Length 当总量（多文件会超 100%） */
        if (task.totalKnown == null && declared && task.totalExpected > 0) {
          task.declaredSeen = (task.declaredSeen || 0) + declared;
          if (task.declaredSeen >= task.totalExpected) task.totalKnown = task.declaredSeen;
        }
        last = baseReceived + received;
        task.report("download", last, task.totalKnown != null ? task.totalKnown : (totalKnown || null));
      },
    }).then(function (res) {
      task.baseReceived = baseReceived + res.bytes.length;
      return res;
    });
  }

  function acquireOnlineAssets(entry, task, wc) {
    if (entry.provider === "codex-pet-share") {
      /* 单 ZIP 双件：pet.json + spritesheet.webp（petZipRead 复用本地导入的安全解包与成对校验） */
      task.totalKnown = null;
      task.totalExpected = null;
      task.baseReceived = 0;
      return fetchWithProgress(entry.manifestUrl, {
        route: PET_LIB_SHARE_DL_ROUTE, limitBytes: petFetchLimitBytes("zip"),
      }, task, wc, 0, null).then(function (zres) {
        entry.manifestBytes = zres.bytes.length;
        const zip = petZipRead(zres.bytes);
        if (zip.atlasName !== "spritesheet.webp") throw petErr("bad_zip", zip.atlasName);
        /* 上游 pet.json 带画廊自有字段（实测 kind/description，2026-12-03）：渠道边界按合同七键
         * 归一化后再进校验链——validator 的未知键拒绝语义不放宽，上游新增字段在此被剥除 */
        const manifestBuf = Buffer.from(JSON.stringify(petNormalizeManifestKeys(parsePetJson(zip.manifestText))), "utf8");
        return { manifestBuf: manifestBuf, atlasBuf: zip.atlas, atlasExt: "webp", atlasName: "spritesheet.webp" };
      });
    }
    if (entry.provider === "awesome-codex-pet") {
      const base = "https://raw.githubusercontent.com/legeling/awesome-codex-pet/" + entry.ref + "/pets/" + entry.id + "/";
      task.totalExpected = entry.bytes.manifest + entry.bytes.atlas;
      task.totalKnown = task.totalExpected;
      task.baseReceived = 0;
      return fetchWithProgress(base + "pet.json", { route: petLibAcpRawRoute(entry.ref), limitBytes: petFetchLimitBytes("manifest") }, task, wc, 0, task.totalExpected)
        .then(function (m) {
          return fetchWithProgress(base + "spritesheet.webp", { route: petLibAcpRawRoute(entry.ref), limitBytes: petFetchLimitBytes("atlas") }, task, wc, m.bytes.length, task.totalExpected)
            .then(function (a) { return { manifestBuf: m.bytes, atlasBuf: a.bytes, atlasExt: "webp", atlasName: "spritesheet.webp" }; });
        });
    }
    /* petdex：manifestUrl/atlasUrl 由 resolve 时 parsePetdexScript 抽出（内存，不进 plan） */
    task.totalKnown = null;
    task.totalExpected = null;   // 两文件字节数均无记录：进度只报 received，total 恒 null
    task.baseReceived = 0;
    return fetchWithProgress(entry.manifestUrl, {
      route: PET_LIB_PETDEX_ASSET_ROUTE, limitBytes: petFetchLimitBytes("manifest"), referer: PROVIDERS.petdex.assetReferer,
    }, task, wc, 0, null).then(function (m) {
      entry.manifestBytes = m.bytes.length;
      return fetchWithProgress(entry.atlasUrl, {
        route: PET_LIB_PETDEX_ASSET_ROUTE, limitBytes: petFetchLimitBytes("atlas"), referer: PROVIDERS.petdex.assetReferer,
      }, task, wc, m.bytes.length, null).then(function (a) {
        const name = petLibBasename(entry.atlasUrl.split("?")[0]);
        return { manifestBuf: m.bytes, atlasBuf: a.bytes, atlasExt: name.slice(-5) === ".webp" ? "webp" : "png", atlasName: name };
      });
    });
  }

  /* 发起窗口的渲染端解码器；窗口拿不到 executeJavaScript（测试替身 / 已销毁）→ null → 退回 nativeImage */
  function decoderFor(wc) {
    try { if (!wc || typeof wc.executeJavaScript !== "function" || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return null; } catch (e) { return null; }
    return makeDecoder(wc);
  }

  /* 校验链（合同 §8）：JSON → 图集头/解码 → manifest 对账 → id → 声明尺寸/哈希/字节。 */
  function verifyAssets(entry, assets, wc) {
    const manifestObj = parsePetJson(assets.manifestBuf.toString("utf8"));
    return petImageVerifyReal(assets.atlasBuf, assets.atlasExt, null, { nativeImage: nativeImage, decodeInRenderer: decoderFor(wc) }).then(function (head) {
    return verifyAssetsWithHead(entry, assets, manifestObj, head);
    });
  }
  function verifyAssetsWithHead(entry, assets, manifestObj, head) {
    const mout = validatePetManifest(manifestObj, { width: head.width, height: head.height }, { allowLegacyV2: entry.provider === "local", allowIdNormalize: entry.provider === "local" });
    if (mout.legacyV2Normalized && entry.warnings.indexOf("legacy_v2_normalized") < 0) entry.warnings.push("legacy_v2_normalized");
    if (mout.idNormalized && entry.warnings.indexOf("id_normalized") < 0) entry.warnings.push("id_normalized");
    /* spritesheetPath 与实际图集文件名（基名）的一致性：
     * - acp / 本地 ZIP：声明名 == 实际文件名；
     * - petdex：资产文件名是 sprite.webp（V1）/ sprite-v2.webp（V2），清单声明的是安装后的逻辑名
     *   spritesheet.webp——官方安装脚本就是 `curl … sprite-v2.webp -o "$PET_DIR/spritesheet.webp"`
     *   （https://petdex.dev/install/boba，2026-12-02 实抓）。所以按版本配对核对下载文件名，入库用声明的逻辑名。
     *   v554 真机验收：此前按「声明名 == 下载名」判，petdex 两种形态 100% 被误杀。 */
    const sheetName = petLibBasename(assets.atlasName);
    const declaredSheet = petLibBasename(mout.spritesheetPath);
    if (!declaredSheet.endsWith("." + head.format)) {
      throw petErr("manifest_atlas_mismatch", declaredSheet + " vs " + head.format);
    }
    if (entry.provider === "petdex") {
      const petdexFile = mout.spriteVersionNumber === 2 ? "sprite-v2.webp" : "sprite.webp";
      if (sheetName !== petdexFile) throw petErr("manifest_atlas_mismatch", petdexFile + " vs " + sheetName);
      assets.atlasName = declaredSheet;   // 入库用清单声明的逻辑名
    } else if (declaredSheet !== sheetName) {
      throw petErr("manifest_atlas_mismatch", declaredSheet + " vs " + sheetName);
    }
    if (mout.id !== entry.id) throw petErr("id_mismatch");
    /* 上游对账：仅 awesome-codex-pet 有记录（petdex 无校验和；local 无外部记录） */
    if (entry.manifestRecord) {
      const mSha = petCrypto.createHash("sha256").update(assets.manifestBuf).digest("hex");
      const aSha = petCrypto.createHash("sha256").update(assets.atlasBuf).digest("hex");
      if (mSha !== entry.manifestRecord.sha256) throw petErr("hash_mismatch", "manifest");
      if (aSha !== entry.atlasRecord.sha256) throw petErr("hash_mismatch", "atlas");
      if (assets.manifestBuf.length !== entry.manifestRecord.bytes) throw petErr("size_mismatch", "manifest");
      if (assets.atlasBuf.length !== entry.atlasRecord.bytes) throw petErr("size_mismatch", "atlas");
    }
    if (entry.atlasRecord && (head.width !== entry.atlasRecord.width || head.height !== entry.atlasRecord.height)) {
      throw petErr("manifest_atlas_mismatch", "record dims");
    }
    return { manifestObj: manifestObj, head: head, manifestOut: mout };
  }

  function persistPackage(entry, assets, verified, replaceApproved, signal) {
    return store.install({
      key: entry.key,
      provider: entry.provider === "local" ? "local" : entry.provider,
      id: entry.id,
      displayName: verified.manifestOut.displayName,
      author: entry.author || null,
      license: entry.license || null,
      sourceUrl: null,
      format: verified.manifestOut.spriteVersionNumber,
      width: verified.head.width,
      height: verified.head.height,
      manifest: { name: "pet.json", bytes: assets.manifestBuf, sha256: entry.manifestRecord ? entry.manifestRecord.sha256 : undefined },
      atlas: { name: petLibBasename(assets.atlasName), mime: verified.head.mime, bytes: assets.atlasBuf, sha256: entry.atlasRecord ? entry.atlasRecord.sha256 : undefined },
      replaceApproved: !!replaceApproved,
      expectedRev: replaceApproved ? (entry.existingRev != null ? entry.existingRev : null) : null,
      signal: signal,
    });
  }

  /* ---------- 动作实现 ---------- */

  function handleList(req, wc) {
    const st = store.view();
    return deliverOk(wc, req.requestId, {
      ok: true, protocol: PET_PROTOCOL, revision: st.revision, packages: st.packages,
      totalBytes: st.totalBytes, caps: caps, state: st.state,
    });
  }

  function handleConfigGet(req, wc) {
    const st = config.get();
    return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: st.revision, config: st.config, state: st.state });
  }

  function handleConfigSet(req, wc) {
    if (!Number.isInteger(req.expectedRevision) || req.expectedRevision < 0) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    if (!req.patch || typeof req.patch !== "object" || Array.isArray(req.patch)) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    return config.set(req.expectedRevision, req.patch).then(function (out) {
      broadcastMsg(cfgFrame({ revision: out.revision, config: out.config, state: "ok" }), wc);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: out.revision, config: out.config });
    }).catch(function (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    });
  }

  function handleResolve(req, wc) {
    const wcId = wcIdOf(wc);
    let plan;
    try {
      if (typeof req.text !== "string" || !req.text.length) throw petErr("empty");
      if (req.provider != null && PET_LIB_PROVIDERS.indexOf(req.provider) < 0) throw petErr("unsupported_provider", String(req.provider).slice(0, 40));
      plan = req.provider ? parsePetInputAs(req.provider, req.text) : parsePetInput(req.text);
    } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "parse"));
    }
    const entry = {
      provider: plan.provider, id: plan.id, ref: plan.ref || null, kind: plan.kind || null,
      needsConfirm: !!plan.requiresProviderConfirmation,
      source: plan.provider || null, warnings: [],
    };
    if (entry.needsConfirm) {
      entry.key = null;
      const token = issueToken(wcId, entry);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, plan: planFrame(entry, token) });
    }
    if (!plan.provider || !plan.id) {
      return deliverOk(wc, req.requestId, petLibEnvelope(petErr("unsupported_input"), "parse"));
    }
    try { entry.key = petKeyOf(entry.provider, entry.id); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "parse"));
    }
    try { checkConcurrency(wcId); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    }
    const rid = ++resolveSeq;
    const taskCtx = { wcId: wcId, controller: new AbortController() };
    resolves.set(rid, taskCtx);
    return resolveOnline(entry, taskCtx.controller.signal, wc).then(function () {
      if (taskCtx.controller.signal.aborted) throw petErr("cancelled");   // 窗口已销毁/导航/热换：不再签发令牌
      const token = issueToken(wcId, entry);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, plan: planFrame(entry, token) });
    }).catch(function (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "fetch"));
    }).then(function () { resolves.delete(rid); });
  }

  function handleImportLocal(req, wc) {
    const wcId = wcIdOf(wc);
    if (!dialog || !BrowserWindow || typeof dialog.showOpenDialog !== "function" || typeof BrowserWindow.fromWebContents !== "function") {
      return deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    }
    const owner = BrowserWindow.fromWebContents(wc);
    if (!owner) return deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    try { checkConcurrency(wcId); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    }
    /* 与 resolve 同款在途登记与并发限流（J-R2-MAIN-05 / J-R2F-04）：选文件 / 渲染端解码期间占 1 槽位；
     * 本窗销毁、主帧导航或模块热换 → cancelByWc / disposeAll 中止，之后不再为已死的窗口签发令牌（令牌可钉住 ≤16MiB 缓冲直到 TTL） */
    const rid = ++resolveSeq;
    const ctx = { wcId: wcId, controller: new AbortController() };
    resolves.set(rid, ctx);
    const aborted = function () { return ctx.controller.signal.aborted; };
    const finish = function (res) {
      resolves.delete(rid);
      return deliverOk(wc, req.requestId, res);
    };
    const run = Promise.resolve().then(function () {
      return dialog.showOpenDialog(owner, {
        title: "import pet",
        filters: [{ name: "Pet package", extensions: ["zip"] }],
        properties: ["openFile"],
      });
    }).then(function (picked) {
      if (aborted()) return finish(petLibEnvelope(petErr("cancelled"), "fetch"));   // 选文件期间被取消：直接回执，不进内层校验链
      const file = picked && !picked.canceled && Array.isArray(picked.filePaths) && picked.filePaths.length === 1 ? picked.filePaths[0] : null;
      if (!file) return finish({ ok: true, protocol: PET_PROTOCOL, cancelled: true });
      return petReadZipBounded(file).then(function (buf) {
        if (aborted()) throw petErr("cancelled");
        const zip = petZipRead(buf);   // bad_zip / 超限
        const manifestObj = parsePetJson(zip.manifestText);
        return petImageVerifyReal(zip.atlas, zip.atlasExt, null, { nativeImage: nativeImage, decodeInRenderer: decoderFor(wc) }).then(function (head) {
          if (aborted()) throw petErr("cancelled");
        const mout = validatePetManifest(manifestObj, { width: head.width, height: head.height }, { allowLegacyV2: true, allowIdNormalize: true });
        const warnings = [];
        if (mout.legacyV2Normalized) warnings.push("legacy_v2_normalized");
        if (mout.idNormalized) warnings.push("id_normalized");
        const entry = {
          provider: "local", id: mout.id, key: petKeyOf("local", mout.id), ref: null, kind: "local",
          source: "local", warnings: warnings,
          displayName: mout.displayName, author: null, license: null, format: mout.spriteVersionNumber,
          bytes: { manifest: Buffer.byteLength(zip.manifestText, "utf8"), atlas: zip.atlas.length },
          buffers: { manifestText: zip.manifestText, atlasBuf: zip.atlas, atlasExt: zip.atlasExt, atlasName: zip.atlasName },
        };
        const token = issueToken(wcId, entry);
        return finish({ ok: true, protocol: PET_PROTOCOL, plan: planFrame(entry, token) });
        });
      }).catch(function (e) {
        return finish(petLibEnvelope(e, "verify"));
      });
    }).catch(function (e) {
      return finish(petLibEnvelope(petErr("io_error", "dialog"), "store"));
    });
    return run.then(function (r) { resolves.delete(rid); return r; }, function (e) { resolves.delete(rid); throw e; });
  }

  /* 本地 ZIP 读取（J-R2-MAIN-06 / J-R2F-05）：先 stat 给出可读的拒绝原因（目录 / FIFO / 设备 / 超限都不读进内存），
   * 再非阻塞 open 拿句柄后按句柄 fstat 并循环有界读至 EOF 或超 max（扛 FUSE/SMB 短读与 stat 后文件增长，
   * 累计超过 max 立即拒为 bad_zip）。FIFO 以非阻塞方式打开，免得没有写端时 open 永久挂起。 */
  async function petReadZipBounded(file) {
    const max = PET_ZIP_LIMITS.maxZipBytes;
    const chunkCap = 256 * 1024;
    try {
      const st = await petFs.promises.stat(file);
      if (!st.isFile()) throw petErr("bad_zip", "not a regular file");
      if (st.size > max) throw petErr("bad_zip", "zip too large");
      const flags = petFs.constants.O_RDONLY | (petFs.constants.O_NONBLOCK || 0);
      const fh = await petFs.promises.open(file, flags);
      try {
        const st2 = await fh.stat();
        if (!st2.isFile()) throw petErr("bad_zip", "not a regular file");
        if (st2.size > max) throw petErr("bad_zip", "zip too large");
        let cur = Buffer.allocUnsafe(Math.max(0, Math.min(st2.size, max)) + 1);
        let curOff = 0;
        let total = 0;
        let chunks = null;
        while (true) {
          if (curOff === cur.length) {
            if (!chunks) chunks = [];
            chunks.push(cur);
            const want = Math.min(chunkCap, max + 1 - total);
            cur = Buffer.allocUnsafe(want);
            curOff = 0;
          }
          const r = await fh.read(cur, curOff, cur.length - curOff, total);
          if (!r || !(r.bytesRead > 0)) break;
          curOff += r.bytesRead;
          total += r.bytesRead;
          if (total > max) throw petErr("bad_zip", "zip too large");
        }
        if (!chunks) return cur.subarray(0, curOff);
        if (curOff > 0) chunks.push(cur.subarray(0, curOff));
        return Buffer.concat(chunks, total);
      } finally {
        await fh.close();
      }
    } catch (e) {
      if (e && typeof e.code === "string" && Object.prototype.hasOwnProperty.call(PET_ERR, e.code)) throw e;   // petErr 原样
      throw petErr("io_error", "read zip");
    }
  }

  function checkConcurrency(wcId) {
    if (tasks.size + resolves.size >= PET_LIB_MAX_TASKS) throw petErr("busy", "global");
    let perWc = 0;
    tasks.forEach(function (t) { if (t.wcId === wcId) perWc++; });
    resolves.forEach(function (r) { if (r.wcId === wcId) perWc++; });
    if (perWc >= PET_LIB_TASKS_PER_WC) throw petErr("busy", "sender");
  }

  function handleInstall(req, wc) {
    const wcId = wcIdOf(wc);
    const peek = peekToken(req.token, wcId);
    if (peek.error) return deliverOk(wc, req.requestId, { ok: false, error: peek.error });
    const entry = peek.entry;
    if (entry.needsConfirm) return deliverOk(wc, req.requestId, { ok: false, error: "invalid", detail: "provider confirmation required" });
    /* 替换判定（合同 §3/§6）：
     * - 同键同内容（哈希+字节与既有包一致）→ 幂等成功，不下载不写盘；
     * - 既有包 rev 与 resolve 时记下的不同（含 resolve 时不存在、现在已被别的窗口装上）→ conflict；
     * - 既有包在且未带 replaceApproved → exists（token 保留，确认后重发）。 */
    const st = store.view();
    let existingRev = null;
    let existingRow = null;
    if (entry.key) {
      for (let i = 0; i < st.packages.length; i++) {
        if (st.packages[i].key === entry.key) { existingRev = st.packages[i].rev; existingRow = st.packages[i]; break; }
      }
    }
    const replaceApproved = req.replaceApproved === true;
    if (existingRow && sameContentAs(existingRow, entry)) {
      consumeToken(req.token);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: st.revision, package: existingRow, taskId: null });
    }
    if ((existingRev == null ? 0 : existingRev) !== entry.existingRev) {   // 不存在按 0 比：resolve 后被装上/被删都算变过
      return deliverOk(wc, req.requestId, petLibEnvelope(petErr("conflict", "package changed since resolve"), "store"));
    }
    if (existingRev != null && !replaceApproved) {
      const e = petErr("exists");
      e.detail = { key: entry.key, displayName: entry.displayName || entry.id, format: entry.format };
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "store"));
    }
    try { checkConcurrency(wcId); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e));
    }
    consumeToken(req.token);
    const task = {
      taskId: petLibNewTaskId(), wcId: wcId, phase: "download",
      controller: new AbortController(), entry: entry, startedAt: now(),
    };
    tasks.set(task.taskId, task);
    task.report = makeProgressReporter(task, wc);
    const run = Promise.resolve().then(function () {
      let assets;
      if (entry.buffers) {
        assets = { manifestBuf: Buffer.from(entry.buffers.manifestText, "utf8"), atlasBuf: entry.buffers.atlasBuf, atlasExt: entry.buffers.atlasExt, atlasName: entry.buffers.atlasName };
      } else {
        assets = null;
      }
      let got = assets;
      const p = got ? Promise.resolve(got) : acquireOnlineAssets(entry, task, wc);
      return p.then(function (res) {
        got = res;
        task.report("verify", got.manifestBuf.length + got.atlasBuf.length, got.manifestBuf.length + got.atlasBuf.length, true).catch(function () { });
        return verifyAssets(entry, got, wc);
      }).then(function (verified) {
        task.report("save", got.manifestBuf.length + got.atlasBuf.length, got.manifestBuf.length + got.atlasBuf.length, true).catch(function () { });
        return persistPackage(entry, got, verified, replaceApproved, task.controller.signal).then(function (out) {
          tasks.delete(task.taskId);
          broadcastMsg(viewFrame(store.view()), wc);
          return deliverOk(wc, req.requestId, {
            ok: true, protocol: PET_PROTOCOL, revision: out.revision, package: out.package, taskId: task.taskId,
          });
        });
      });
    }).catch(function (e) {
      tasks.delete(task.taskId);
      const env = petLibEnvelope(e, "fetch");
      if (env.error === "cancelled") { env.stage = env.stage || "fetch"; }
      log("pet install failed:", env.error, env.detail || "");
      return deliverOk(wc, req.requestId, env);
    });
    return run;
  }

  function handleCancel(req, wc) {
    const wcId = wcIdOf(wc);
    const task = tasks.get(req.taskId);
    if (!task || task.wcId !== wcId) return deliverOk(wc, req.requestId, { ok: true, cancelled: false });
    task.controller.abort();
    return deliverOk(wc, req.requestId, { ok: true, cancelled: true });
  }

  /* ---------- v558 内置素材包（specs/pet-library.md「内置素材包」） ----------
   * 随插件分发的素材包在服务创建时幂等落库，默认不启用（用户经「我的宠物」一键启用）。
   * 校验按内容指纹钉死（manifest/atlas 的 sha256 与字节数常量，随发布审计）；不做渲染端真实
   * 解码——内置字节随发布链走、开发期已过全链验收，指纹对上即视为通过。用户主动移除后记入
   * builtin-state.json 的 removedKeys，不再重播；同键存在（无论内容）一律不覆盖。素材字节内嵌于 07-builtin-asset.cjs。 */
  const PET_BUILTIN = {
    zipSha256: "0f2aaf9bbf696ccadc789af03dd6e076c2d52330aa1dae663789ccca4e5dbac9",   // 内嵌 zip 字节的 SHA-256（07-builtin-asset 解码后必须一致）
    id: "glm-girl",
    manifestSha256: "f3a37ca8a3683b7066da41d3d9352bf46e5bfcf55e566bd2211ae055d657e3a9",
    manifestBytes: 234,
    atlasSha256: "4af10adf01d2532ce6db37270793a07f50fbfa0a20eceb81b45d0250c1632771",
    atlasBytes: 18894,
    width: 1536, height: 2288,
  };
  function petBuiltinStateFile() {
    // 优先 deps.root（与 store/config 同源，测试注入）；缺省与 04-store petStoreDefaultRoot 同款解析，两处需同步
    if (deps.root && typeof deps.root === "string") return petPath.join(petPath.resolve(deps.root), "builtin-state.json");   // resolve 与 store 建库对称
    const e = process.env || {};
    const override = typeof e.ZUSAGE_PETS_DIR === "string" ? e.ZUSAGE_PETS_DIR.trim() : "";
    const home = typeof e.ZCODE_DESKTOP_HOME_DIR === "string" && e.ZCODE_DESKTOP_HOME_DIR.trim()
      ? e.ZCODE_DESKTOP_HOME_DIR : petOs.homedir();
    const root = override
      ? (override === "~" || override.indexOf("~/") === 0 ? petPath.join(home, override.slice(2)) : petPath.resolve(override))
      : petPath.join(home, ".zcode", "zusage-pets");
    return petPath.join(root, "builtin-state.json");
  }
  function petBuiltinState() {
    try {
      const j = JSON.parse(petFs.readFileSync(petBuiltinStateFile(), "utf8"));
      return j && typeof j === "object" && !Array.isArray(j) ? j : {};
    } catch (e) { return {}; }
  }
  function petBuiltinMarkRemoved(key) {
    const st = petBuiltinState();
    const removed = Array.isArray(st.removedKeys) ? st.removedKeys.slice() : [];
    if (removed.indexOf(key) < 0) removed.push(key);
    st.removedKeys = removed;
    try {
      const f = petBuiltinStateFile();
      petFs.mkdirSync(petPath.dirname(f), { recursive: true });
      petFs.writeFileSync(f + ".tmp", JSON.stringify(st, null, 2) + "\n", "utf8");
      petStoreSyncFile(petFs, f + ".tmp");   // rename 前 fsync：掉电窗口防半截 state（尽力而为）
      let done = false, last = null;   // Windows 上目标被瞬时占用：与 04-store 的有界重试同款
      for (let i = 0; i < 10 && !done; i++) {
        try { petFs.renameSync(f + ".tmp", f); done = true; }
        catch (eR) { last = eR; petStoreSleepSync(50 + i * 25); }
      }
      if (!done) throw last || new Error("rename failed");
    } catch (e) { log("pet builtin state write failed:", (e && e.message) || e); }
  }
  function seedBuiltinPackage() {
    try {
      const key = petKeyOf("local", PET_BUILTIN.id);
      if ((petBuiltinState().removedKeys || []).indexOf(key) >= 0) return;
      const view = store.view();
      for (let i = 0; i < view.packages.length; i++) {
        if (view.packages[i].key === key) return;   // 已在库：同内容（含用户自己导入）不重装，异内容更不覆盖
      }
      const buf = Buffer.from(PET_BUILTIN_ZIP_B64, "base64");   // v558：内嵌字节（07-builtin-asset），不落临时文件
      if (petCrypto.createHash("sha256").update(buf).digest("hex") !== PET_BUILTIN.zipSha256) throw petErr("hash_mismatch", "builtin zip");
      const zip = petZipRead(buf);
      const mBuf = Buffer.from(zip.manifestText, "utf8");
      if (petCrypto.createHash("sha256").update(mBuf).digest("hex") !== PET_BUILTIN.manifestSha256 ||
          mBuf.length !== PET_BUILTIN.manifestBytes) throw petErr("hash_mismatch", "builtin manifest");
      if (petCrypto.createHash("sha256").update(zip.atlas).digest("hex") !== PET_BUILTIN.atlasSha256 ||
          zip.atlas.length !== PET_BUILTIN.atlasBytes) throw petErr("hash_mismatch", "builtin atlas");
      const manifestObj = parsePetJson(zip.manifestText);
      const mout = validatePetManifest(manifestObj, { width: PET_BUILTIN.width, height: PET_BUILTIN.height }, { allowLegacyV2: true });
      const entry = {
        provider: "local", id: mout.id, key: petKeyOf("local", mout.id), ref: null, kind: "local", source: "builtin",
        warnings: [], displayName: mout.displayName, author: null, license: null, format: mout.spriteVersionNumber,
        existingRev: null,
        manifestRecord: { sha256: PET_BUILTIN.manifestSha256, bytes: PET_BUILTIN.manifestBytes },
        atlasRecord: { sha256: PET_BUILTIN.atlasSha256, bytes: PET_BUILTIN.atlasBytes },
        buffers: { manifestText: zip.manifestText, atlasBuf: zip.atlas, atlasExt: zip.atlasExt, atlasName: zip.atlasName },
      };
      const assets = { manifestBuf: mBuf, atlasBuf: zip.atlas, atlasName: zip.atlasName };
      const verified = {
        manifestObj: manifestObj,
        head: { width: PET_BUILTIN.width, height: PET_BUILTIN.height, mime: zip.atlasExt === "png" ? "image/png" : "image/webp", format: mout.spriteVersionNumber },
        manifestOut: mout,
      };
      persistPackage(entry, assets, verified, false, null).then(function (out) {
        log("pet builtin seeded:", key, "revision", out && out.revision);
        broadcastMsg(viewFrame(store.view()), null);
      }).catch(function (e) { log("pet builtin seed install failed:", (e && e.message) || e); });
    } catch (e) {
      if (!e || e.code !== "ENOENT") log("pet builtin seed failed:", (e && e.message) || e);   // 素材文件缺席是正常态（如同步未达），静默跳过
    }
  }

  function handleRemove(req, wc) {
    if (!isPetKey(req.key) || !Number.isInteger(req.expectedRevision) || req.expectedRevision < 0) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    return store.remove(req.key, req.expectedRevision).then(function (out) {
      if (req.key === petKeyOf("local", PET_BUILTIN.id)) petBuiltinMarkRemoved(req.key);   // v558：用户移除内置宠不再重播
      broadcastMsg(viewFrame(store.view()), wc);
      const cfg = config.get();
      broadcastMsg(cfgFrame(cfg), wc);
      return deliverOk(wc, req.requestId, { ok: true, protocol: PET_PROTOCOL, revision: out.revision });
    }).catch(function (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "store"));
    });
  }

  function handleGetAsset(req, wc) {
    if (!isPetKey(req.key) || typeof req.sha256 !== "string" || !PET_LIB_SHA_RE.test(req.sha256)) {
      return deliverOk(wc, req.requestId, { ok: false, error: "invalid" });
    }
    let asset;
    try { asset = store.readAsset(req.key); } catch (e) {
      return deliverOk(wc, req.requestId, petLibEnvelope(e, "store"));
    }
    if (!asset) return deliverOk(wc, req.requestId, { ok: false, error: "not_found", stage: "store" });
    if (asset.sha256 !== req.sha256) return deliverOk(wc, req.requestId, { ok: false, error: "hash_mismatch", stage: "verify" });
    const chunks = Math.ceil(asset.bytes.length / PET_LIB_CHUNK_BYTES);
    return deliverOk(wc, req.requestId, {
      ok: true, protocol: PET_PROTOCOL, key: req.key, kind: "atlas", mime: asset.mime,
      sha256: asset.sha256, bytes: asset.bytes.length, chunkBytes: PET_LIB_CHUNK_BYTES, chunks: chunks,
    }).then(function () {
      let seq = 0;
      function next() {
        if (seq >= chunks) {
          return pushMsg(wc, { protocol: PET_PROTOCOL, kind: "chunk-end", key: req.key, sha256: asset.sha256, bytes: asset.bytes.length });
        }
        const off = seq * PET_LIB_CHUNK_BYTES;
        const b64 = asset.bytes.slice(off, off + PET_LIB_CHUNK_BYTES).toString("base64");
        const cur = seq;
        seq++;
        return pushMsg(wc, { protocol: PET_PROTOCOL, kind: "chunk", key: req.key, sha256: asset.sha256, seq: cur, total: chunks, b64: b64 }).then(function (ok) {
          if (ok === false) return false;   // 窗口已毁/导航：停止推送（渲染端超时兜底）
          return next();
        });
      }
      return next();
    }).catch(function () { });
  }

  /* ---------- 分发 ---------- */

  function handle(req, wc) {
    if (!req || typeof req !== "object" || !wc || typeof wc.id === "undefined") return;
    if (!store || !config) {
      if (typeof req.requestId === "string" && req.requestId.length <= 120) {
        deliverOk(wc, req.requestId, { ok: false, kind: "unavailable", error: "restart required" });
      }
      return;
    }
    if (typeof req.requestId !== "string" || !req.requestId || req.requestId.length > 120) return;   // 无法回执，静默丢弃
    const action = typeof req.action === "string" ? req.action : "";
    if (action.indexOf("pet-lib-") !== 0 && action.indexOf("pet-config-") !== 0) {
      deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
      return;
    }
    if (extHandle && petExtHasAction(action)) {
      return extHandle(action, req, wc);   // G 扩展动作（notify/anim-list）：键集校验在分发器内；V1 bhv/env/chat 已随 V1 分片删除（X14，env/chat 走 pc4-* 直路由）
    }
    const allowed = Object.prototype.hasOwnProperty.call(PET_LIB_REQ_KEYS, action) ? PET_LIB_REQ_KEYS[action] : null;
    if (!allowed) {
      deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
      return;
    }
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { deliverOk(wc, req.requestId, { ok: false, error: "invalid" }); return; }
    }
    /* H 扩展图集送块管线（主 Agent addendum #2）：仅 pet-lib-get-asset 精确命中内置扩展哈希时
     * 由 14-anim-ext 复用既有送块管线并返回 true；键集校验已在上方完成，多余键不会被这里绕过。 */
    if (typeof petAnimExtRoutePre === "function" && petAnimExtRoutePre(action, req, wc)) return;
    switch (action) {
      case "pet-lib-list": return handleList(req, wc);
      case "pet-config-get": return handleConfigGet(req, wc);
      case "pet-config-set": return handleConfigSet(req, wc);
      case "pet-lib-resolve": return handleResolve(req, wc);
      case "pet-lib-import-local": return handleImportLocal(req, wc);
      case "pet-lib-install": return handleInstall(req, wc);
      case "pet-lib-cancel": return handleCancel(req, wc);
      case "pet-lib-remove": return handleRemove(req, wc);
      case "pet-lib-get-asset": return handleGetAsset(req, wc);
      default:
        deliverOk(wc, req.requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    }
  }

  function cancelByWc(wcId) {
    if (extCancelByWc) { try { extCancelByWc(wcId); } catch (e) { } }   // 扩展子服务（notify 在途无窗任务；pc4 聊天由装配方 cancelByWc 包装承接）
    const doomedRes = [];
    resolves.forEach(function (r, id) { if (r.wcId === wcId) doomedRes.push(id); });
    doomedRes.forEach(function (id) {
      const r = resolves.get(id);
      resolves.delete(id);
      try { r.controller.abort(); } catch (e) { }
    });
    const doomed = [];
    tasks.forEach(function (t, id) { if (t.wcId === wcId) doomed.push(id); });
    doomed.forEach(function (id) {
      const t = tasks.get(id);
      tasks.delete(id);
      try { t.controller.abort(); } catch (e) { }
    });
    const deadTokens = [];
    tokens.forEach(function (t, tok) { if (t.wcId === wcId) deadTokens.push(tok); });
    deadTokens.forEach(function (tok) { tokens.delete(tok); });
  }

  function disposeAll() {
    resolves.forEach(function (r) { try { r.controller.abort(); } catch (e) { } });
    resolves.clear();
    tasks.forEach(function (t) { try { t.controller.abort(); } catch (e) { } });
    tasks.clear();
    tokens.clear();
    if (extDispose) {
      try { extDispose(); } catch (e) { log("pet ext dispose failed:", e && e.message); }   // G 扩展子服务（notify）统一回收
    }
    if (typeof petAnimExtDisposeAll === "function") { try { petAnimExtDisposeAll(); } catch (e) { } }   // H 动画扩展（本期无在途资源，保契约）
  }

  function status() {
    const taskRows = [];
    tasks.forEach(function (t) { taskRows.push({ taskId: t.taskId, wcId: t.wcId, phase: t.phase }); });
    return { protocol: PET_PROTOCOL, tasks: taskRows, tokens: tokens.size, broadcast: !!broadcast };
  }

  if (deps.seedBuiltin === true) seedBuiltinPackage();   // v558：内置素材包幂等落库（默认不启用；仅默认装配传入 seedBuiltin 时执行）

  return {
    handle: handle,
    cancelByWc: cancelByWc,
    disposeAll: disposeAll,
    view: function () {
      const st = store.view();
      return { revision: st.revision, packages: st.packages, totalBytes: st.totalBytes, caps: caps, state: st.state };
    },
    status: status,
  };
}

/* ---------- WebP 真实解码（请求方可信渲染进程） ---------- */

/* Electron nativeImage 只解 PNG/JPEG（v554 真机验收：对画廊 WebP 图集直接抛错，两画廊的宠物都装不进去）。
 * 改由发起请求的可信窗口渲染进程用 Chromium 解码器确认：executeJavaScript 里只嵌 base64（字符集先校验）
 * 与固定 MIME，解码用页面自带的 createImageBitmap，位图读完宽高即 close，不留引用。窗口中途销毁 / 导航 /
 * 超时一律 reject → 调用方判 bad_image "decode"（fail-closed）。不新开窗口、不落盘、不走网络。 */
function petLibRendererDecoder(wc, timeoutMs) {
  const ms = timeoutMs || 15000;
  return function (buf, mime) {
    try {
      if (!wc || typeof wc.executeJavaScript !== "function" || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return Promise.reject(new Error("no renderer"));
      if (!Buffer.isBuffer(buf)) return Promise.reject(new Error("bad buffer"));
      const b64 = buf.toString("base64");
      if (!/^[A-Za-z0-9+/=]*$/.test(b64)) return Promise.reject(new Error("bad b64"));
      const m = mime === "image/webp" ? "image/webp" : mime === "image/png" ? "image/png" : null;
      if (!m) return Promise.reject(new Error("bad mime"));
      const js = "(function(){var s=atob(" + JSON.stringify(b64) + ");var u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);" +
        "return createImageBitmap(new Blob([u],{type:" + JSON.stringify(m) + "})).then(function(x){var r={width:x.width,height:x.height};if(x.close)x.close();return r;});})()";
      return new Promise(function (resolve, reject) {
        let timer = null;
        if (typeof setTimeout === "function") {
          timer = setTimeout(function () { reject(new Error("decode timeout")); }, ms);
          if (timer && typeof timer.unref === "function") timer.unref();
        }
        Promise.resolve().then(function () { return wc.executeJavaScript(js, false); }).then(function (r) {
          resolve(r);
        }, function (e) { reject(e); }).finally(function () { if (timer && typeof clearTimeout === "function") clearTimeout(timer); });
      });
    } catch (e) { return Promise.reject(e); }
  };
}
function petLibMakeRendererDecoder(wc) { return petLibRendererDecoder(wc, 15000); }

/* ---------- 默认组装（inject-main 用） ---------- */

function createPetLibraryDefault(opts) {
  const o = opts || {};
  const root = o.root || undefined;   // 缺省走 store/config 自身默认（ZUSAGE_PETS_DIR env / 用户目录）
  const electron = o.electron || {};
  const store = createPetStore(root ? { root: root } : undefined);
  const config = createPetConfig(root ? { root: root } : undefined);
  const log = o.log || function () { };
  const push = o.push;
  /* 广播缺省（J-R1-MAIN-03）：库/配置变更帧扇出到全部 webContents，逐个经 push（inject-main 的 petPush
   * 自带可信主窗口门，单窗失败不拖累其余）。装配方既没给 webContents 也没给 broadcast（测试替身）时为 null，
   * 服务层退化为只推发起窗口。扇出逻辑留在本热模块，inject-main 只转发 Electron 能力。 */
  const wcs = electron.webContents || null;
  const broadcast = o.broadcast || (typeof push === "function" && wcs && typeof wcs.getAllWebContents === "function"
    ? function (msg) { return Promise.all(wcs.getAllWebContents().map(function (w) { return push(w, msg); })).then(function () { return true; }); }
    : null);
  try { store.recover().catch(function (e) { log("pet store recover failed:", e && e.message); }); } catch (e) { log("pet store recover failed:", e && e.message); }
  /* PC4 V2 共享 store（装配期即建，零 I/O）：协调器与通知服务的 V2 配置视图共用同一实例。 */
  pc4StoreShared = (typeof pc4CreateStore === "function") ? pc4CreateStore({ root: root, now: o.now, log: log }) : null;
  /* G 扩展上下文（PC4 Beta P7 换挂）：V1 行为分发器（10-behavior-service petBhvExtAssemble）已随
   * V1 分片删除（X14）。保留路径只剩 notify（11 分片惰性装配）与 anim-list（14 分片只读清单）；
   * env/weather/chat 走 pet-lib-pc4-* 前缀直路由协调器（见下方 PC4 接线）。通知配置读 V2 store 的
   * notifications 段（只读视图映射到 11 分片期望的 doc.notification 形状）；运行态睡眠表缺席
   * （V2 睡眠权威在渲染端投影/协调器，缺席不猜睡 = 不抑制，11 分片既有语义）。装配期零 I/O。 */
  const ext = (function () {
    const ctx = {
      root: root,
      push: push,
      deliver: o.deliver,
      broadcast: broadcast || null,
      log: log,
      now: o.now,
      electron: electron,
      deps: o.deps || {},
      services: {},
      disposed: false,
    };
    /* 通知服务的只读配置视图：V2 doc.notifications → 11 分片的 doc.notification（字段名差映射）；
     * store 缺席/损坏抛错按「冻结默认开关 + store:false」降级（11 分片 storeGet 的既有吞错语义）。 */
    ctx.bhvStore = {
      get: function () {
        const st2 = pc4StoreShared && typeof pc4StoreShared.peek === "function" ? pc4StoreShared.peek() : null;
        const doc = st2 && st2.doc && typeof st2.doc === "object" ? st2.doc : null;
        return { doc: { notification: doc && doc.notifications && typeof doc.notifications === "object" ? doc.notifications : null }, sleep: null };
      },
    };
    function deliver2(wc, requestId, result) {
      const d2 = ctx.deliver || function () { return Promise.resolve(false); };
      return Promise.resolve().then(function () { return d2(wc, requestId, result); }).catch(function () { });
    }
    function unsupported(wc, requestId) {
      return deliver2(wc, requestId, { ok: false, kind: "unsupported", error: "unsupported" });
    }
    function ensureNotify() {
      if (ctx.disposed) return null;
      if (!ctx.services.notify && typeof petNotifyCreate === "function") {
        ctx.services.notify = petNotifyCreate(ctx);
      }
      return ctx.services.notify || null;
    }
    function handle(action, req, wc) {
      try {
        if (ctx.disposed || !req || typeof req !== "object") return unsupported(wc, req && req.requestId);
        const allowed = petExtReqKeys()[action];
        if (!allowed) return unsupported(wc, req.requestId);
        const keys = Object.keys(req);
        for (let i = 0; i < keys.length; i++) {
          if (allowed.indexOf(keys[i]) < 0) return deliver2(wc, req.requestId, { ok: false, error: "invalid" });
        }
        if (action.indexOf("pet-lib-notify-") === 0) {
          const svc = ensureNotify();
          if (!svc || typeof svc.handle !== "function") return unsupported(wc, req.requestId);
          const requestId = req.requestId;
          return svc.handle(action, req, wc, function (result) { return deliver2(wc, requestId, result); });
        }
        if (action === "pet-lib-anim-list") {
          const out = typeof petAnimList === "function" ? petAnimList() : { extensions: [], caps: { supported: false } };
          return deliver2(wc, req.requestId, { ok: true, protocol: 1, extensions: out.extensions || [], caps: out.caps || { supported: false } });
        }
        return unsupported(wc, req.requestId);
      } catch (e) {
        if (typeof ctx.log === "function") ctx.log("pet ext handle failed:", e && e.message);
        return deliver2(wc, req && req.requestId, petLibEnvelope(e));
      }
    }
    return {
      ctx: ctx,
      handle: handle,
      cancelByWc: function () { },   // notify 无按窗在途任务（report 状态按 sid/turn 记账，不需要窗口取消）
      dispose: function () {
        ctx.disposed = true;
        const keys2 = Object.keys(ctx.services);
        for (let i = keys2.length - 1; i >= 0; i--) {
          const svc = ctx.services[keys2[i]];
          try { if (svc && typeof svc.dispose === "function") svc.dispose(); } catch (e) {
            if (typeof ctx.log === "function") ctx.log("pet ext dispose failed:", e && e.message);
          }
        }
        ctx.services = {};
      },
      /* inject-main fireDbEvent → petLibrary.onDbEvent 的转发管道：惰性创建通知服务（缺席 no-op）、
       * dispose 后 no-op、异常吞掉只记日志（事件不得拖垮 watchDb）。 */
      onDbEvent: function () {
        if (ctx.disposed) return;
        let svc = null;
        try { svc = ensureNotify(); } catch (e) {
          if (typeof ctx.log === "function") ctx.log("pet notify lazy create failed:", e && e.message);
          return;
        }
        if (!svc || typeof svc.onDbEvent !== "function") return;
        try { svc.onDbEvent(); } catch (e) {
          if (typeof ctx.log === "function") ctx.log("pet notify onDbEvent failed:", e && e.message);
        }
      },
      /* PC4 goal 终态只读镜像（pet-events 水位吸收表；complete→verified 映射在协调器）。
       * 惰性创建 notify（DB 事件未到过时镜像为空 → 协调器按 unconfirmed fail-closed）。 */
      goalStatusOf: function (sid) {
        if (ctx.disposed) return null;
        let svc = null;
        try { svc = ensureNotify(); } catch (e) { return null; }
        return svc && typeof svc.goalStatusOf === "function" ? svc.goalStatusOf(sid) : null;
      },
    };
  })();
  const lib = Object.assign(createPetLibrary({
    root: root,   // v558：内置种子的 builtin-state.json 与库同目录（deps.root 此前无消费者）
    store: store,
    config: config,
    nativeImage: electron.nativeImage || null,
    dialog: electron.dialog || null,
    BrowserWindow: electron.BrowserWindow || null,
    push: push,
    deliver: o.deliver,
    broadcast: broadcast,
    log: log,
    now: o.now,
    seedBuiltin: o.builtinSeed !== false,   // 测试与替代装配用 builtinSeed:false 显式关闭（specs/pet-library.md「内置素材包」）
    extHandle: ext.handle,
    extDispose: ext.dispose,
    extCancelByWc: ext.cancelByWc,
  }), { onDbEvent: ext.onDbEvent });   // addendum：inject-main fireDbEvent（watchDb 去抖）→ 通知服务转发管道
  /* PC4 V2 协调器接线（P1/A02'）：pet-lib-pc4-* 前缀直路由 10 分片协调器（后置于 06，分发期
   * typeof 惰性探测工厂符号；分片缺席/旧构建 → unavailable fail-closed，restartRequired:false；
   * deps 全注入、10 分片零 Electron require；V1 行为路径零改动）。 */
  let pc4Coord = null;
  const pc4Deliver = o.deliver || function () { return Promise.resolve(false); };
  const pc4Reply = function (wc, requestId, result) { return Promise.resolve().then(function () { return pc4Deliver(wc, requestId, result); }).catch(function () { }); };
  const pc4EnsureCoord = function () {
    if (pc4Coord) return pc4Coord;
    if (typeof pc4CreateCoordinator !== "function" || !pc4StoreShared) return null;
    const d = o.deps || {};
    pc4Coord = pc4CreateCoordinator({
      store: pc4StoreShared, now: o.now, log: log,
      focusWindow: typeof d.windowActivity === "function" ? d.windowActivity : null,
      /* goal 终态复核源（audit-host-signals 口径；complete→verified 映射在协调器）：缺省接
       * 11 分片 notify 的 goalStatusOf 只读镜像（pet-events 水位查询吸收表）——不动冷文件。
       * 镜像为空（DB 事件未到过/notify 未建）→ 协调器按 unconfirmed fail-closed。 */
      notifySource: (typeof d.pc4NotifySource === "function" ? d.pc4NotifySource
        : (ext && typeof ext.goalStatusOf === "function"
          ? function (q) {
            const g = ext.goalStatusOf(q && q.sid);
            return Promise.resolve(g ? { status: g.status } : null);
          }
          : null)),
      petPush: broadcast,
    });
    /* PC4 聊天服务单例挂表（A03 工厂 × P7 接线）：10 协调器按 typeof 探测 pc4ChatService 委托
     * chat-*。puller 通道按调用期解析（deps 函数转发注入主进程的 modelPuller，热换即生效）；
     * 语料缺省回共享作用域 PC4_CORPUS_DATA（16 分片），root 供 V1 历史只读播种与预算文件。 */
    if (pc4ChatService === null && typeof pc4CreateChatService === "function") {
      try {
        pc4ChatService = pc4CreateChatService({
          now: o.now, log: log, root: root,
          puller: {
            chatComplete: typeof d.chatComplete === "function" ? d.chatComplete : null,
            chatModelCandidates: typeof d.chatModels === "function" ? d.chatModels : null,
          },
        });
      } catch (eCh) {
        pc4ChatService = null;
        log("pet pc4 chat service create failed:", eCh && eCh.message);
      }
    }
    /* 天气城市落盘（PC4 Beta D4）：候选坐标只有 env 服务持有，经 store 特权写通道进 V2 doc
     * （渲染端 patch 白名单不含 city，rendererView 永无坐标）。12 分片单例后置，分发期探测。 */
    if (typeof pc4WeatherService !== "undefined" && pc4WeatherService && typeof pc4WeatherService.setPersistCity === "function") {
      pc4WeatherService.setPersistCity(function (cityOrNull) { return pc4StoreShared.setWeatherCity(cityOrNull); });
    }
    return pc4Coord;
  };
  const pc4RawHandle = lib.handle;
  lib.handle = function (req, wc) {
    const action = req && typeof req.action === "string" ? req.action : "";
    if (action.indexOf("pet-lib-pc4-") !== 0) return pc4RawHandle(req, wc);
    const coord = pc4EnsureCoord();
    if (!coord || typeof coord.pc4Handle !== "function") {
      if (typeof req.requestId === "string" && req.requestId && req.requestId.length <= 120) pc4Reply(wc, req.requestId, { ok: false, error: "unavailable", restartRequired: false });
      return;
    }
    return coord.pc4Handle(action, req, wc, function (result) { return pc4Reply(wc, req.requestId, result); });
  };
  const pc4RawDispose = lib.disposeAll;
  lib.disposeAll = function () {
    if (pc4Coord && typeof pc4Coord.dispose === "function") { try { pc4Coord.dispose(); } catch (e) { } }
    pc4Coord = null;
    if (pc4ChatService && typeof pc4ChatService.dispose === "function") { try { pc4ChatService.dispose(); } catch (e) { } }
    pc4ChatService = null;
    return pc4RawDispose();
  };
  /* 窗口销毁/主帧导航：pc4 聊天在途按窗取消（V1 extCancelByWc 链的 V2 对应面）。 */
  const pc4RawCancelByWc = lib.cancelByWc;
  lib.cancelByWc = function (wcId) {
    if (pc4ChatService && typeof pc4ChatService.cancelByWc === "function") { try { pc4ChatService.cancelByWc(wcId); } catch (e) { } }
    return pc4RawCancelByWc(wcId);
  };
  return lib;
}

const PET_LIB_INTERNALS = {
  REQ_KEYS: PET_LIB_REQ_KEYS,
  CAPS: PET_LIB_CAPS,
  PLAN_TTL_MS: PET_LIB_PLAN_TTL_MS,
  CHUNK_BYTES: PET_LIB_CHUNK_BYTES,
  PROGRESS_MIN_MS: PET_LIB_PROGRESS_MIN_MS,
  MAX_TASKS: PET_LIB_MAX_TASKS,
  TASKS_PER_WC: PET_LIB_TASKS_PER_WC,
  ACP_API_ROUTE: PET_LIB_ACP_API_ROUTE,
  ACP_API_COMMIT_URL: PET_LIB_ACP_API_COMMIT_URL,
  PETDEX_SCRIPT_ROUTE: PET_LIB_PETDEX_SCRIPT_ROUTE,
  PETDEX_ASSET_ROUTE: PET_LIB_PETDEX_ASSET_ROUTE,
  acpRawRoute: petLibAcpRawRoute,
  safeDetail: petLibSafeDetail,
  envelope: petLibEnvelope,
  basename: petLibBasename,
  validateAcpIndexRecord: petLibValidateAcpIndexRecord,
  isPublicIp: petIsPublicIp,
  assertAllowedUrl: petAssertAllowedUrl,
};

module.exports = { createPetLibrary: createPetLibrary, createPetLibraryDefault: createPetLibraryDefault, PET_PROTOCOL: 1, _internals: PET_LIB_INTERNALS };
/* 07-builtin-asset.cjs（v558）——内置素材包字节（specs/pet-library.md「内置素材包」）。
 * 智谱娘 · 小谱 V2 包（pet.json + spritesheet.webp 的 zip）以 base64 原样内嵌：旧版解包器只放行
 * .py/.cjs/.js 顶层文件，.zip 不能进插件包，内嵌是唯一不放宽契约的分发形态。字节完整性由
 * 06-service seedBuiltinPackage 的 SHA-256 钉死（解码后应等于下方源 zip 的 sha256）。
 * 素材来源与公开分发授权：THIRD_PARTY_NOTICES.md「智谱娘 · 小谱」节（维护者 2026-12-03 决定）。 */
const PET_BUILTIN_ZIP_B64 =
  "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";
/* ---------------------------------------------------------------------------
 * 08-companion-config.cjs（PC4 V2）——陪伴配置 V2 纯逻辑（PC4 Beta 重构，CONTRACT_LOCK §2）：
 * contracts/config.schema.json + config.defaults.json 逐字采纳。PC4_SCHEMA_VERSION=2、
 * pc4Defaults()（冻结默认一字不差）、pc4PetKeyValid（V2 冻结正则）、pc4ValidateDoc（全层
 * additionalProperties:false 严格校验 + 跨字段：chat/balance fixed 模式身份、DND 起止不同、
 * pets≤512 / freePositions≤16 / enabledKeys≤16）、PC4_PATCH_PATHS（叶子路径白名单；
 * environment.weather.city 由天气服务独占写，不进 patch 白名单）、pc4NormalizePatch
 * （扁平 {"a.b.c": v} 与 ≤3 层嵌套归一到规范扁平路径；pets 裸路径 null 删整项、对象视为
 * 嵌套容器归一到叶子；未知路径/危险段/重复目标/pets 父子混写/值域违规一律拒）、
 * pc4ApplyPatch（纯函数，假定已归一）、pc4SanitizeForRenderer（天气城市坐标只留主进程，渲染端
 * view 永不见 latitude/longitude）。
 * 与 V1 的 08-behavior-config 共存期（P7 才删）符号互不冲突：本分片一律 pc4* / PC4_* 前缀，
 * 仅复用保留分片 00-parse 的 petErr（非 V1 符号）。顶层只声明，零副作用。
 * ------------------------------------------------------------------------- */

const PC4_SCHEMA_VERSION = 2;

/* V2 冻结宠物身份键（schema propertyNames 同款正则；主进程与渲染端同款） */
const PC4_PET_KEY_RE = /^(native:(g|c|k|d|w|m[012]?)|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
const PC4_HM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

function pc4PetKeyValid(key) {
  return typeof key === "string" && PC4_PET_KEY_RE.test(key);
}

function pc4DangerKey(k) {
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

function pc4IsPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/* 冻结默认（contracts/config.defaults.json 逐字采纳）。 */
function pc4Defaults() {
  return {
    schemaVersion: 2,
    revision: 0,
    companion: { idleMode: "normal", customMin: 8, workMode: "chatty", memeMode: "enabled" },
    privacy: { localTaskText: false },
    care: { enabled: true, sedentary: true, stalled: true, returnGreeting: true, lateNight: false },
    quietHours: { enabled: true, start: "23:00", end: "06:00" },
    sleep: { autoDoze: true, dreamMode: "normal", defaultPose: "random" },
    appearance: { placement: "composer", scalePercent: 100, freePositions: {} },
    environment: {
      dayNight: true,   // v729 恢复十一款昼夜摆件：默认开（与渲染端 PC4_CFG_DEFAULTS 逐字镜像）
      weather: { enabled: false, city: null, consent: false, refreshMode: "manual", effectScope: "off", chatContextConsent: false },   // v764 enabled=天气总开关，默认关（12-11 用户明令；与渲染端逐字镜像；存量文档缺席按关读，读路径补显式 false）
    },
    interaction: {
      hoverFeedback: true, lookAround: true, lookRadius: 220, physicsPreset: "bouncy",
      slingshot: true, collide: true, freeThrow: false, freeGravity: false,
    },
    chat: { mode: "follow", providerId: null, modelId: null, historyRounds: 6, outputLimit: 512, dailyLimit: 20 },
    roster: { primaryPetKey: null, enabledKeys: ["native:g"] },
    pets: {},
    balance: { enabled: true, sourceMode: "follow", fixedSourceKey: null, lowThreshold: 20, cooldownMin: 30 },
    notifications: { enabled: false, whenFocused: false, completion: false, goal: true, waiting: true, error: true, exhausted: true },
  };
}

/* ---------- 值规格 ---------- */

const PC4_T_BOOL = { type: "bool" };
function pc4TInt(min, max) { return { type: "int", min: min, max: max }; }
function pc4TEnum(list) { return { type: "enum", list: list }; }
function pc4TStrNull(max) { return { type: "str_or_null", max: max }; }
function pc4TPattern(re) { return { type: "pattern", re: re }; }
const PC4_T_TEXT = { type: "text", max: 2000 };
const PC4_T_PETKEY_OR_NULL = { type: "petkey_or_null" };
const PC4_T_PETKEY_ARRAY = { type: "petkey_array", max: 16 };
const PC4_T_POSITION_OR_NULL = { type: "position_or_null" };
const PC4_T_POSITIONS = { type: "positions", max: 16 };
const PC4_T_WEATHER_CITY = { type: "weather_city" };
const PC4_T_PRESET_ENUM = pc4TEnum(["default", "worker", "tech", "gentle", "playful", "calm"]);
const PC4_T_SLEEP_POSE_ENUM = pc4TEnum(["inherit", "crouch", "prone"]);
const PC4_PETS_FIELDS = { personaPreset: PC4_T_PRESET_ENUM, personaText: PC4_T_TEXT, sleepPose: PC4_T_SLEEP_POSE_ENUM };

/* 边界字符串（providerId/modelId/fixedSourceKey/placeId 等身份/来源键）：无控制字符、码点
 * 长度受限、拒 URL/路径形态（://、前导 / \、盘符、../ ..\）——数据边界，不是路径。 */
function pc4StrOk(s, max, allowEmpty) {
  if (typeof s !== "string") return false;
  if (!allowEmpty && !s.length) return false;
  if (s.length > max && Array.from(s).length > max) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  if (s.indexOf("://") >= 0) return false;
  if (s.charAt(0) === "/" || s.charAt(0) === "\\") return false;
  if (/^[A-Za-z]:[\\/]/.test(s)) return false;
  if (s.indexOf("../") >= 0 || s.indexOf("..\\") >= 0) return false;
  return true;
}

/* 散文文本（personaText）：无控制字符 + 码点长度；不拒 URL 形态（是用户写的 prose）。 */
function pc4TextOk(s, max) {
  if (typeof s !== "string") return false;
  if (s.length > max && Array.from(s).length > max) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

function pc4PositionOk(v) {
  if (!pc4IsPlainObject(v)) return false;
  const ks = Object.keys(v);
  if (ks.length !== 2 || ks.indexOf("x") < 0 || ks.indexOf("y") < 0) return false;
  return typeof v.x === "number" && isFinite(v.x) && v.x >= 0 && v.x <= 1 &&
    typeof v.y === "number" && isFinite(v.y) && v.y >= 0 && v.y <= 1;
}

/* 单值按类型校验（布尔/整数严格、枚举精确、null 联合显式、位置恰 {x,y} 有限数）。 */
function pc4CheckValue(spec, v) {
  if (!spec) return false;
  if (spec.type === "bool") return typeof v === "boolean";
  if (spec.type === "int") return typeof v === "number" && Number.isInteger(v) && v >= spec.min && v <= spec.max;
  if (spec.type === "enum") return typeof v === "string" && spec.list.indexOf(v) >= 0;
  if (spec.type === "pattern") return typeof v === "string" && spec.re.test(v);
  if (spec.type === "str_or_null") return v === null || pc4StrOk(v, spec.max, false);
  if (spec.type === "petkey_or_null") return v === null || (pc4PetKeyValid(v) && !pc4DangerKey(v));
  if (spec.type === "petkey_array") {
    if (!Array.isArray(v) || v.length > spec.max) return false;
    const seen = new Set();
    for (let i = 0; i < v.length; i++) {
      const k = v[i];
      if (!pc4PetKeyValid(k) || pc4DangerKey(k) || seen.has(k)) return false;
      seen.add(k);
    }
    return true;
  }
  if (spec.type === "text") return pc4TextOk(v, spec.max);
  if (spec.type === "position_or_null") return v === null || pc4PositionOk(v);
  if (spec.type === "positions") {
    if (!pc4IsPlainObject(v)) return false;
    const ks = Object.keys(v);
    if (ks.length > spec.max) return false;
    for (let i = 0; i < ks.length; i++) {
      const k = ks[i];
      if (pc4DangerKey(k) || !pc4PetKeyValid(k) || !pc4PositionOk(v[k])) return false;
    }
    return true;
  }
  if (spec.type === "weather_city") {
    if (v === null) return true;
    if (!pc4IsPlainObject(v)) return false;
    const ks = Object.keys(v);
    if (ks.length !== 6) return false;
    const want = ["placeId", "city", "admin1", "countryCode", "latitude", "longitude"];
    for (let i = 0; i < want.length; i++) if (ks.indexOf(want[i]) < 0) return false;
    if (!pc4StrOk(v.placeId, 120, false) || !pc4StrOk(v.city, 80, false) || !pc4StrOk(v.admin1, 100, true)) return false;
    if (typeof v.countryCode !== "string" || !/^[A-Z]{2}$/.test(v.countryCode)) return false;
    if (typeof v.latitude !== "number" || !isFinite(v.latitude) || v.latitude < -90 || v.latitude > 90) return false;
    if (typeof v.longitude !== "number" || !isFinite(v.longitude) || v.longitude < -180 || v.longitude > 180) return false;
    return true;
  }
  return false;
}

/* ---------- 文档校验 ---------- */

const PC4_TOP_KEYS = ["schemaVersion", "revision", "companion", "privacy", "care", "quietHours", "sleep",
  "appearance", "environment", "interaction", "chat", "roster", "pets", "balance", "notifications"];

const PC4_DOC_SECTIONS = {
  companion: {
    idleMode: pc4TEnum(["off", "normal", "lively", "custom"]),
    customMin: pc4TInt(2, 120),
    workMode: pc4TEnum(["chatty", "quiet", "status", "animation", "off"]),
    memeMode: pc4TEnum(["enabled", "manual", "off"]),
  },
  privacy: { localTaskText: PC4_T_BOOL },
  care: { enabled: PC4_T_BOOL, sedentary: PC4_T_BOOL, stalled: PC4_T_BOOL, returnGreeting: PC4_T_BOOL, lateNight: PC4_T_BOOL },
  quietHours: { enabled: PC4_T_BOOL, start: pc4TPattern(PC4_HM_RE), end: pc4TPattern(PC4_HM_RE) },
  sleep: { autoDoze: PC4_T_BOOL, dreamMode: pc4TEnum(["off", "normal", "low"]), defaultPose: pc4TEnum(["random", "crouch", "prone"]) },
  appearance: { placement: pc4TEnum(["composer", "free"]), scalePercent: pc4TInt(50, 150), freePositions: PC4_T_POSITIONS },
  interaction: {
    hoverFeedback: PC4_T_BOOL, lookAround: PC4_T_BOOL, lookRadius: pc4TInt(100, 500),
    physicsPreset: pc4TEnum(["off", "steady", "bouncy", "playful"]),
    slingshot: PC4_T_BOOL, collide: PC4_T_BOOL, freeThrow: PC4_T_BOOL, freeGravity: PC4_T_BOOL,
  },
  chat: {
    mode: pc4TEnum(["local", "follow", "fixed"]), providerId: pc4TStrNull(120), modelId: pc4TStrNull(200),
    historyRounds: pc4TInt(0, 20), outputLimit: pc4TInt(64, 1024), dailyLimit: pc4TInt(0, 500),
  },
  roster: { primaryPetKey: PC4_T_PETKEY_OR_NULL, enabledKeys: PC4_T_PETKEY_ARRAY },
  balance: {
    enabled: PC4_T_BOOL, sourceMode: pc4TEnum(["follow", "fixed"]), fixedSourceKey: pc4TStrNull(120),
    lowThreshold: pc4TInt(1, 95), cooldownMin: pc4TInt(5, 240),
  },
  notifications: {
    enabled: PC4_T_BOOL, whenFocused: PC4_T_BOOL, completion: PC4_T_BOOL, goal: PC4_T_BOOL,
    waiting: PC4_T_BOOL, error: PC4_T_BOOL, exhausted: PC4_T_BOOL,
  },
};

/* 分区键集与值全检（键恰为 spec 子键、无危险键、值全过 pc4CheckValue）。 */
function pc4SectionOk(sec, spec) {
  if (!pc4IsPlainObject(sec)) return false;
  const keys = Object.keys(sec);
  const want = Object.keys(spec);
  if (keys.length !== want.length) return false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (pc4DangerKey(k) || !Object.prototype.hasOwnProperty.call(spec, k)) return false;
    if (!pc4CheckValue(spec[k], sec[k])) return false;
  }
  return true;
}

function pc4DocBad(path) {
  return { ok: false, error: "invalid", path: path };
}

/* 严格存量校验（fail-closed，不做前向兼容宽容读）：顶层键集恰为 15 键、每分区键恰为其
 * spec 子键、pets≤512 且键全过 V2 冻结正则、跨字段 fixed 模式身份 / DND 起止不同。 */
function pc4ValidateDoc(doc) {
  if (!pc4IsPlainObject(doc)) return pc4DocBad("doc");
  if (doc.schemaVersion !== PC4_SCHEMA_VERSION) return pc4DocBad("schemaVersion");
  if (typeof doc.revision !== "number" || !Number.isInteger(doc.revision) || doc.revision < 0) return pc4DocBad("revision");
  const top = Object.keys(doc);
  if (top.length !== PC4_TOP_KEYS.length) return pc4DocBad("top");
  for (let i = 0; i < top.length; i++) {
    if (pc4DangerKey(top[i]) || PC4_TOP_KEYS.indexOf(top[i]) < 0) return pc4DocBad(top[i]);
  }
  for (const sec in PC4_DOC_SECTIONS) {
    if (!Object.prototype.hasOwnProperty.call(PC4_DOC_SECTIONS, sec)) continue;
    if (!pc4SectionOk(doc[sec], PC4_DOC_SECTIONS[sec])) return pc4DocBad(sec);
  }
  if (!pc4IsPlainObject(doc.environment)) return pc4DocBad("environment");
  const envKeys = Object.keys(doc.environment);
  if (envKeys.length !== 2 || envKeys.indexOf("dayNight") < 0 || envKeys.indexOf("weather") < 0) return pc4DocBad("environment");
  if (typeof doc.environment.dayNight !== "boolean") return pc4DocBad("environment.dayNight");
  const w = doc.environment.weather;
  if (!pc4IsPlainObject(w)) return pc4DocBad("environment.weather");
  const wKeys = Object.keys(w);
  /* v764 增量键 enabled（天气总开关）：读取可选——存量 5 键文档按「缺席=true」语义放行，
   * 新写 6 键文档必含且必为 boolean；其余键集两侧形态都不得增删（fail-closed 不变）。 */
  const hasWxEnabled = wKeys.indexOf("enabled") >= 0;
  if ((hasWxEnabled ? wKeys.length !== 6 : wKeys.length !== 5) ||
      wKeys.indexOf("city") < 0 || wKeys.indexOf("consent") < 0 ||
      wKeys.indexOf("refreshMode") < 0 || wKeys.indexOf("effectScope") < 0 || wKeys.indexOf("chatContextConsent") < 0) {
    return pc4DocBad("environment.weather");
  }
  if (!pc4CheckValue(PC4_T_WEATHER_CITY, w.city)) return pc4DocBad("environment.weather.city");
  if (typeof w.consent !== "boolean" || typeof w.chatContextConsent !== "boolean") return pc4DocBad("environment.weather");
  if (hasWxEnabled && typeof w.enabled !== "boolean") return pc4DocBad("environment.weather.enabled");
  if (w.refreshMode !== "manual" && w.refreshMode !== "auto") return pc4DocBad("environment.weather.refreshMode");
  if (w.effectScope !== "off" && w.effectScope !== "local" && w.effectScope !== "window") return pc4DocBad("environment.weather.effectScope");
  /* 跨字段：fixed 模式必须给出身份；DND 起止相同无效（schema 语义由主进程补）。 */
  if (doc.chat.mode === "fixed" && (doc.chat.providerId === null || doc.chat.modelId === null)) return pc4DocBad("chat");
  if (doc.balance.sourceMode === "fixed" && doc.balance.fixedSourceKey === null) return pc4DocBad("balance");
  if (doc.quietHours.start === doc.quietHours.end) return pc4DocBad("quietHours");
  if (!pc4IsPlainObject(doc.pets)) return pc4DocBad("pets");
  const petKeys = Object.keys(doc.pets);
  if (petKeys.length > 512) return pc4DocBad("pets");
  for (let i = 0; i < petKeys.length; i++) {
    const k = petKeys[i];
    if (pc4DangerKey(k) || !pc4PetKeyValid(k)) return pc4DocBad("pets");
    if (!pc4SectionOk(doc.pets[k], PC4_PETS_FIELDS)) return pc4DocBad("pets." + k);
  }
  return { ok: true };
}

/* ---------- patch 白名单与归一 ---------- */

const PC4_PATCH_PATHS = {
  "companion.idleMode": pc4TEnum(["off", "normal", "lively", "custom"]),
  "companion.customMin": pc4TInt(2, 120),
  "companion.workMode": pc4TEnum(["chatty", "quiet", "status", "animation", "off"]),
  "companion.memeMode": pc4TEnum(["enabled", "manual", "off"]),
  "privacy.localTaskText": PC4_T_BOOL,
  "care.enabled": PC4_T_BOOL, "care.sedentary": PC4_T_BOOL, "care.stalled": PC4_T_BOOL,
  "care.returnGreeting": PC4_T_BOOL, "care.lateNight": PC4_T_BOOL,
  "quietHours.enabled": PC4_T_BOOL, "quietHours.start": pc4TPattern(PC4_HM_RE), "quietHours.end": pc4TPattern(PC4_HM_RE),
  "sleep.autoDoze": PC4_T_BOOL, "sleep.dreamMode": pc4TEnum(["off", "normal", "low"]), "sleep.defaultPose": pc4TEnum(["random", "crouch", "prone"]),
  "appearance.placement": pc4TEnum(["composer", "free"]), "appearance.scalePercent": pc4TInt(50, 150),
  "environment.dayNight": PC4_T_BOOL,
  "environment.weather.consent": PC4_T_BOOL,
  "environment.weather.refreshMode": pc4TEnum(["manual", "auto"]),
  "environment.weather.effectScope": pc4TEnum(["off", "local", "window"]),
  "environment.weather.chatContextConsent": PC4_T_BOOL,
  "environment.weather.enabled": PC4_T_BOOL,   // v764 天气总开关
  "interaction.hoverFeedback": PC4_T_BOOL, "interaction.lookAround": PC4_T_BOOL,
  "interaction.lookRadius": pc4TInt(100, 500), "interaction.physicsPreset": pc4TEnum(["off", "steady", "bouncy", "playful"]),
  "interaction.slingshot": PC4_T_BOOL, "interaction.collide": PC4_T_BOOL,
  "interaction.freeThrow": PC4_T_BOOL, "interaction.freeGravity": PC4_T_BOOL,
  "chat.mode": pc4TEnum(["local", "follow", "fixed"]),
  "chat.providerId": pc4TStrNull(120), "chat.modelId": pc4TStrNull(200),
  "chat.historyRounds": pc4TInt(0, 20), "chat.outputLimit": pc4TInt(64, 1024), "chat.dailyLimit": pc4TInt(0, 500),
  "roster.primaryPetKey": PC4_T_PETKEY_OR_NULL, "roster.enabledKeys": PC4_T_PETKEY_ARRAY,
  "balance.enabled": PC4_T_BOOL, "balance.sourceMode": pc4TEnum(["follow", "fixed"]),
  "balance.fixedSourceKey": pc4TStrNull(120), "balance.lowThreshold": pc4TInt(1, 95), "balance.cooldownMin": pc4TInt(5, 240),
  "notifications.enabled": PC4_T_BOOL, "notifications.whenFocused": PC4_T_BOOL,
  "notifications.completion": PC4_T_BOOL, "notifications.goal": PC4_T_BOOL, "notifications.waiting": PC4_T_BOOL,
  "notifications.error": PC4_T_BOOL, "notifications.exhausted": PC4_T_BOOL,
};

/* patch 键 → 路由：固定表精确命中；动态段——自由位置 appearance.freePositions.<petKey>（值
 * {x,y} 或 null 删）、pets.<petKey>.<field>（三叶子）、pets.<petKey> 裸路径（null 删整项）。 */
function pc4ResolvePath(key) {
  if (typeof key !== "string" || !key.length) return null;
  if (Object.prototype.hasOwnProperty.call(PC4_PATCH_PATHS, key)) {
    return { path: key, spec: PC4_PATCH_PATHS[key], zone: null, petKey: null, del: false };
  }
  let m = key.match(/^appearance\.freePositions\.(.+)$/);
  if (m) {
    const pk = m[1];
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) return null;
    return { path: key, spec: PC4_T_POSITION_OR_NULL, zone: "positions", petKey: pk, del: false };
  }
  m = key.match(/^pets\.(.+)\.(personaPreset|personaText|sleepPose)$/);
  if (m) {
    const pk = m[1];
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) return null;
    return { path: key, spec: PC4_PETS_FIELDS[m[2]], zone: "pets", petKey: pk, field: m[2], del: false };
  }
  m = key.match(/^pets\.(.+)$/);
  if (m) {
    const pk = m[1];
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) return null;
    return { path: key, spec: null, zone: "pets", petKey: pk, del: true };
  }
  return null;
}

/* patch 归一：入参可为扁平 {"a.b.c": v}，也接受 ≤3 层嵌套容器（位置条目 {x,y} 视为叶子），
 * 统一归一到规范扁平路径；同一目标出现两次（嵌套与扁平混写撞路径）拒绝。返回
 * {ok:true, patch}（规范扁平对象）或 {ok:false, error:"invalid", path, invalidKeys}。 */
function pc4NormalizePatch(patch) {
  if (!pc4IsPlainObject(patch)) return { ok: false, error: "invalid", path: "patch", invalidKeys: ["patch"] };
  const flat = {};
  const seen = new Map();
  const invalid = [];
  function bad(path, reason) {
    invalid.push(path);
    if (reason && invalid.reason !== reason) invalid.reason = reason;
  }
  function leaf(path, res, v) {
    if (seen.has(path)) { bad(path, "duplicate"); return; }
    seen.set(path, true);
    flat[path] = v;
  }
  function walk(obj, prefix, depth) {
    const keys = Object.keys(obj);
    for (let i = 0; i < keys.length; i++) {
      const seg = keys[i];
      const path = prefix ? prefix + "." + seg : seg;
      const segs = path.split(".");
      let danger = false;
      for (let j = 0; j < segs.length; j++) {
        if (pc4DangerKey(segs[j])) { danger = true; break; }
      }
      if (danger) { bad(path); continue; }
      const v = obj[seg];
      const res = pc4ResolvePath(path);
      if (res && res.del) {
        if (v === null) { leaf(path, res, v); continue; }
        /* pets 裸路径给对象 = 嵌套容器，继续下行到叶子（与 environment 三层嵌套同规）。 */
        if (pc4IsPlainObject(v) && depth < 3) { walk(v, path, depth + 1); continue; }
        bad(path); continue;
      }
      if (res) {
        if (!pc4CheckValue(res.spec, v)) { bad(path); continue; }
        leaf(path, res, v);
        continue;
      }
      if (pc4IsPlainObject(v) && depth < 3) { walk(v, path, depth + 1); continue; }
      bad(path);
    }
  }
  walk(patch, "", 0);
  if (invalid.length) {
    return { ok: false, error: "invalid", path: invalid[0], invalidKeys: invalid, reason: invalid.reason || undefined };
  }
  /* K1：pets 父子互斥——裸删（pets.<key>:null）与同键叶子写混写时净结果取决于 apply 的键序，
   * 一律拒绝（同一目标一次 patch 只许一个意图）。裸删/叶子写按 pc4ResolvePath 同款解析归类：
   * 宠物键自身可含「.」（PC4_PET_KEY_RE 允许 petdex-a.b 形态），按「键里有没有第二个点」的
   * 字符串启发式会把点号键的裸删误判成叶子写而漏判冲突。到 flat 为止的裸删值恒为 null
   * （非 null 对象已在 walk 下行到叶子，非对象标量已判 bad）。 */
  const delPets = {};
  const delPaths = {};
  const leafPets = [];
  const fk = Object.keys(flat);
  for (let i = 0; i < fk.length; i++) {
    const r = pc4ResolvePath(fk[i]);
    if (!r || r.zone !== "pets") continue;
    if (r.del) { delPets[r.petKey] = true; delPaths[r.petKey] = fk[i]; }
    else leafPets.push({ petKey: r.petKey, path: fk[i] });
  }
  for (let j = 0; j < leafPets.length; j++) {
    if (delPets[leafPets[j].petKey]) {
      return { ok: false, error: "invalid", path: leafPets[j].path, invalidKeys: [delPaths[leafPets[j].petKey], leafPets[j].path], reason: "conflicting-pets-path" };
    }
  }
  const keys = Object.keys(flat);
  if (!keys.length) return { ok: false, error: "invalid", path: "patch", invalidKeys: ["patch"] };
  return { ok: true, patch: flat };
}

/* 应用已归一的扁平 patch（假定已过 pc4NormalizePatch；未归一的非法键抛 invalid）。
 * 纯函数：深拷贝入参后改写，返回新 doc；revision/schemaVersion 归存储层。
 * pets 叶子补默认条目 {personaPreset:"default", personaText:"", sleepPose:"inherit"}（V1 同款）。 */
function pc4ApplyPatch(doc, patch) {
  if (!pc4IsPlainObject(patch)) throw petErr("invalid", "patch");
  const out = JSON.parse(JSON.stringify(doc === undefined ? null : doc));
  if (!pc4IsPlainObject(out)) throw petErr("invalid", "doc");
  const keys = Object.keys(patch);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const r = pc4ResolvePath(key);
    if (!r) throw petErr("invalid", key);
    const v = patch[key];
    if (r.zone === "pets") {
      if (!pc4IsPlainObject(out.pets)) out.pets = {};
      if (r.del) {
        if (v !== null) throw petErr("invalid", key);
        delete out.pets[r.petKey];
      } else {
        let entry = out.pets[r.petKey];
        if (!pc4IsPlainObject(entry)) { entry = { personaPreset: "default", personaText: "", sleepPose: "inherit" }; out.pets[r.petKey] = entry; }
        entry[r.field] = v;
      }
    } else if (r.zone === "positions") {
      if (!pc4IsPlainObject(out.appearance)) out.appearance = {};
      if (!pc4IsPlainObject(out.appearance.freePositions)) out.appearance.freePositions = {};
      if (v === null) delete out.appearance.freePositions[r.petKey];
      else out.appearance.freePositions[r.petKey] = { x: v.x, y: v.y };
    } else {
      /* 按段逐层下行（environment.weather.* 是三层路径，不能只回退一层取分区）。 */
      const segs = key.split(".");
      let sec = out;
      for (let s = 0; s < segs.length - 1; s++) {
        sec = sec ? sec[segs[s]] : undefined;
        if (!pc4IsPlainObject(sec)) throw petErr("invalid", key);
      }
      sec[segs[segs.length - 1]] = v;
    }
  }
  return out;
}

/* 渲染端视图：深拷贝 + 天气城市坐标置除（坐标只存主进程，CONTRACT_LOCK §2 实现裁决）。 */
function pc4SanitizeForRenderer(doc) {
  const out = JSON.parse(JSON.stringify(doc === undefined ? null : doc));
  if (pc4IsPlainObject(out) && pc4IsPlainObject(out.environment) &&
      pc4IsPlainObject(out.environment.weather) && pc4IsPlainObject(out.environment.weather.city)) {
    delete out.environment.weather.city.latitude;
    delete out.environment.weather.city.longitude;
  }
  return out;
}

/* V2 能力表（pc4-get 回执用）：依赖缺席一律显式 false，不静默假真。 */
function pc4Caps(parts) {
  const p = parts || {};
  return {
    protocol: 2,
    schemaVersion: PC4_SCHEMA_VERSION,
    focusTracked: !!p.focusTracked,
    grants: !!p.focusTracked,
    sleepSync: true,
    eventIngest: true,
  };
}
/* ---------------------------------------------------------------------------
 * 09-companion-store.cjs（PC4 V2 · Beta 重构 P1/A02'）——companion-config-v2.json 存储分片。
 * 契约：CONTRACT_LOCK §2（V2 唯一权威、不双读双写）+ FILE_MAP §A（本分片职责表）+ A02' brief
 * 冻结接口：pc4CreateStore({now, fs, log, root}) → {get, peek, set(expectedRevision, patch),
 * rendererView}。复用既有同作用域 helper（本分片自身仅 require crypto，命名 pc4Crypto 防撞）：
 *   05-config：petCfgFs/petCfgPath/petCfgAcquireLock/petCfgReleaseLock/petCfgReplaceFile/
 *              petCfgEnsureRoot/petCfgDefaultRoot（O_EXCL 锁、同目录 tmp+rename 原子替换、0600）
 *   00-parse：parsePetJson（重复键/原型键/NaN·Infinity 文法级拒绝）、petErr
 *   08-companion-config：pc4Defaults/pc4ValidateDoc/pc4NormalizePatch/pc4ApplyPatch/
 *              pc4SanitizeForRenderer/pc4CheckValue/pc4DangerKey/pc4PetKeyValid/pc4IsPlainObject/
 *              PC4_SCHEMA_VERSION/PC4_DOC_SECTIONS/PC4_PETS_FIELDS
 * 纪律（与 V1 09-behavior-store 同款）：缺文件 = 锁内首建 pc4Defaults()（幂等）；损坏或
 * schemaVersion≠2 = 显式报错 + 安全备份 .corrupt-<ts>-<pid>（同内容只备一次），绝不按默认覆盖；
 * 读侧 0600 自愈、写侧恒 0600；set 恒 resolve 不 reject（CAS revision_conflict 附权威 doc）。
 * 一次性 V1 迁移（marker .pc4-migrated.json 幂等：中断重启不重复迁移、不重复备份；V1 缺席
 * 不建 marker 不迁移）：仅当 V1 behavior-config.json 存在且文法合法时读一次，逐字段防御式
 * 映射（映射表见 pc4MigrateDocFromV1 注释；天气城市/授权/通知/AI 自动参数/运行态一律不迁）；
 * 产物须过 pc4ValidateDoc，不过则放弃迁移（走默认首建）并在 marker 记 reason；迁移成功写
 * marker（源 sha256 前 16 位）→ 备份 V1 原文件一次（.pre-pc4-migration-<ts>）——marker 先于
 * 备份，崩溃窗口至多丢备份不产生双备份（V1 原文件从不改写，备份只是双保险）。
 * 顶层只声明+工厂，零副作用、零定时器、零加载期文件 I/O（首建/迁移都发生在首次 get/set）。
 * ------------------------------------------------------------------------- */

const pc4Crypto = require("crypto");

const PC4_STORE_FILE = "companion-config-v2.json";
const PC4_V1_FILE = "behavior-config.json";
const PC4_MARKER_FILE = ".pc4-migrated.json";
const PC4_STORE_NS = "pet-companion";
/* 体量上界按最坏合法文档估算：pets ≤512 × personaText ≤2000 字符（全星形区字符 JSON 转义最坏
 * 每字符 12 字节）≈ 12MB，取 16MiB 留余量；超界不读入内存（V1 sidecar 256KiB 同纪律按 V2 放大）。 */
const PC4_STORE_MAX_BYTES = 16 * 1024 * 1024;

/* marker 迁移记账用的源指纹：sha256 前 16 位（足够识别「同一份 V1」防重复迁移）。 */
function pc4Sha16(text) {
  return pc4Crypto.createHash("sha256").update(Buffer.from(String(text), "utf8")).digest("hex").slice(0, 16);
}

function pc4CreateStore(opts) {
  const o = opts || {};
  const fsMod = o.fs || petCfgFs;
  const now = o.now || Date.now;
  const log = o.log || function () { };
  const root = o.root ? petCfgPath.resolve(o.root) : petCfgDefaultRoot(process.env);
  const filePath = petCfgPath.join(root, PC4_STORE_FILE);
  const v1Path = petCfgPath.join(root, PC4_V1_FILE);
  const markerPath = petCfgPath.join(root, PC4_MARKER_FILE);
  let lastBackupKey = null;   // 同内容的损坏态只备份一次（重复 get 不刷备份文件）
  let v1BackupDone = false;   // 进程内 V1 迁移备份只做一次（跨进程幂等由 marker 守护）

  function fail(code, detail) { throw petErr(code, detail); }
  function storeErr(e) {
    return { ok: false, error: e && typeof e.code === "string" ? e.code : "io_error" };
  }

  /* 损坏内容取证备份：companion-config-v2.json.corrupt-<时间戳>-<pid>，内容 = 原字节；
   * 备份失败只记日志——绝不因备份失败改报其它错或改写原文件。 */
  function backupCorrupt(text) {
    if (text === lastBackupKey) return;
    lastBackupKey = text;
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
      fsMod.writeFileSync(filePath + ".corrupt-" + stamp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) { log("pet companion sidecar backup failed:", e && e.message); }
  }

  /* 同目录 tmp（0600）+ rename 原子替换；读者只见完整新旧之一，断电不留半写目标。 */
  function writeAtomic(file, text) {
    const tmp = file + ".tmp." + process.pid + "." + now();
    fsMod.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600 });
    petCfgReplaceFile(fsMod, tmp, file);
  }

  /* 内部读（不建根、不拿锁）：缺文件 = null；空/半写/截断/重复键/危险键/坏形状 = corrupt；
   * schemaVersion 在场但 !== 2 = unsupported_schema——都先取证备份再抛（fail-closed，绝不
   * 按默认覆盖未知数据，matrix T009/T010）。 */
  function readDoc() {
    let st;
    try { st = fsMod.statSync(filePath); } catch (e) {
      if (e && e.code === "ENOENT") return null;
      fail("io_error", (e && e.message) || "stat companion sidecar");
    }
    if (!st.isFile()) fail("corrupt", "not a regular file");
    if (st.size > PC4_STORE_MAX_BYTES) fail("corrupt", "sidecar too large");
    let text;
    try { text = fsMod.readFileSync(filePath, "utf8"); } catch (e) { fail("io_error", (e && e.message) || "read companion sidecar"); }
    if (process.platform !== "win32" && typeof st.mode === "number" && (st.mode & 0o077)) {
      try { fsMod.chmodSync(filePath, 0o600); } catch (e2) { /* 权限自愈失败不阻塞读 */ }
    }
    let doc;
    try { doc = parsePetJson(text); } catch (e) { backupCorrupt(text); fail("corrupt", "parse"); }
    if (!pc4IsPlainObject(doc)) { backupCorrupt(text); fail("corrupt", "not an object"); }
    if (!Object.prototype.hasOwnProperty.call(doc, "schemaVersion")) { backupCorrupt(text); fail("corrupt", "no schemaVersion"); }
    if (doc.schemaVersion !== PC4_SCHEMA_VERSION) { backupCorrupt(text); fail("unsupported_schema", String(doc.schemaVersion)); }
    if (!pc4ValidateDoc(doc).ok) { backupCorrupt(text); fail("corrupt", "strict validation"); }
    /* v764 天气总开关：存量 5 键文档读取即按默认补 enabled=false（默认关，12-11 用户明令；
     * 纯内存归一、不回写盘）——下游（pc4-get 视图/CAS/面板回填）恒见 6 键形态；
     * 5 键宽容只存在于本层校验一处。 */
    if (pc4IsPlainObject(doc.environment) && pc4IsPlainObject(doc.environment.weather) &&
        !Object.prototype.hasOwnProperty.call(doc.environment.weather, "enabled")) {
      doc.environment.weather.enabled = false;
    }
    return { revision: doc.revision, doc: doc };
  }

  /* ---------- 一次性 V1 迁移 ---------- */

  function markerRead() {
    try {
      const j = parsePetJson(fsMod.readFileSync(markerPath, "utf8"));
      return pc4IsPlainObject(j) ? j : null;
    } catch (e) { return null; }
  }

  function markerWrite(obj) {
    writeAtomic(markerPath, JSON.stringify(obj, null, 2) + "\n");
  }

  function backupV1Once(text) {
    if (v1BackupDone) return;
    v1BackupDone = true;
    try {
      const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
      fsMod.writeFileSync(v1Path + ".pre-pc4-migration-" + stamp, text, { encoding: "utf8", mode: 0o600 });
    } catch (e) { log("pet companion v1 backup failed:", e && e.message); }
  }

  /* V1 → V2 逐字段防御式映射（brief 冻结表；每字段独立过 V2 值规格，非法值静默弃用保持默认）：
   *   whisper.customMin → companion.customMin
   *   whisper.mode === "off" → companion.idleMode = "off"（其余值一律不迁，保持默认 normal）
   *   physics.preset → interaction.physicsPreset；physics.slingshot/collide → 同名
   *   pets.<key>.persona → pets.<key>.personaText；pets.<key>.sleepSetId → sleepPose
   *     （crouch/prone 同名迁，default/未知 → "inherit"）
   *   chat.mode/providerId/modelId/historyRounds/outputLimit 同名迁移（dailyLimit V1 无来源，
   *     保持默认）；balance.enabled/sourceMode/fixedSourceKey/lowThreshold/cooldownMin 同名迁移
   *   天气城市/授权、任务文本、通知、AI 自动参数（autoAI/dailyMax/aiDream）、work.*、sleep.*、
   *     运行态一律不迁移（重置冻结默认）。
   * pets 身份键须过 V2 冻结正则（V1 native:gg 这类旧键被剥除）；整表超 512 防御性放弃。 */
  function pc4MigrateDocFromV1(v1) {
    const doc = pc4Defaults();
    const whisper = pc4IsPlainObject(v1.whisper) ? v1.whisper : null;
    if (whisper) {
      if (pc4CheckValue(PC4_DOC_SECTIONS.companion.customMin, whisper.customMin)) doc.companion.customMin = whisper.customMin;
      if (whisper.mode === "off") doc.companion.idleMode = "off";
    }
    const phys = pc4IsPlainObject(v1.physics) ? v1.physics : null;
    if (phys) {
      if (pc4CheckValue(PC4_DOC_SECTIONS.interaction.physicsPreset, phys.preset)) doc.interaction.physicsPreset = phys.preset;
      if (typeof phys.slingshot === "boolean") doc.interaction.slingshot = phys.slingshot;
      if (typeof phys.collide === "boolean") doc.interaction.collide = phys.collide;
    }
    if (pc4IsPlainObject(v1.pets)) {
      const keys = Object.keys(v1.pets);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (pc4DangerKey(k) || !pc4PetKeyValid(k)) continue;
        const e = v1.pets[k];
        if (!pc4IsPlainObject(e)) continue;
        const entry = { personaPreset: "default", personaText: "", sleepPose: "inherit" };
        if (pc4CheckValue(PC4_PETS_FIELDS.personaText, e.persona)) entry.personaText = e.persona;
        if (e.sleepSetId === "crouch" || e.sleepSetId === "prone") entry.sleepPose = e.sleepSetId;
        doc.pets[k] = entry;
      }
      if (Object.keys(doc.pets).length > 512) doc.pets = {};
    }
    const ch = pc4IsPlainObject(v1.chat) ? v1.chat : null;
    if (ch) {
      if (pc4CheckValue(PC4_DOC_SECTIONS.chat.mode, ch.mode)) doc.chat.mode = ch.mode;
      if (ch.providerId === null || pc4CheckValue(PC4_DOC_SECTIONS.chat.providerId, ch.providerId)) doc.chat.providerId = ch.providerId;
      if (ch.modelId === null || pc4CheckValue(PC4_DOC_SECTIONS.chat.modelId, ch.modelId)) doc.chat.modelId = ch.modelId;
      if (pc4CheckValue(PC4_DOC_SECTIONS.chat.historyRounds, ch.historyRounds)) doc.chat.historyRounds = ch.historyRounds;
      if (pc4CheckValue(PC4_DOC_SECTIONS.chat.outputLimit, ch.outputLimit)) doc.chat.outputLimit = ch.outputLimit;
    }
    const bal = pc4IsPlainObject(v1.balance) ? v1.balance : null;
    if (bal) {
      if (typeof bal.enabled === "boolean") doc.balance.enabled = bal.enabled;
      if (pc4CheckValue(PC4_DOC_SECTIONS.balance.sourceMode, bal.sourceMode)) doc.balance.sourceMode = bal.sourceMode;
      if (bal.fixedSourceKey === null || pc4CheckValue(PC4_DOC_SECTIONS.balance.fixedSourceKey, bal.fixedSourceKey)) doc.balance.fixedSourceKey = bal.fixedSourceKey;
      if (pc4CheckValue(PC4_DOC_SECTIONS.balance.lowThreshold, bal.lowThreshold)) doc.balance.lowThreshold = bal.lowThreshold;
      if (pc4CheckValue(PC4_DOC_SECTIONS.balance.cooldownMin, bal.cooldownMin)) doc.balance.cooldownMin = bal.cooldownMin;
    }
    return doc;
  }

  /* 首建路径内调用（锁内）：返回迁移产物 doc（已落盘，revision 0）或 null（走默认首建）。
   * marker 在场 = 迁移已定账：既不迁移也不备份（幂等）。V1 缺席/暂不可读：不建 marker
   * 不迁移（可读后下次首建再迁）。 */
  function migrateIfNeededLocked() {
    if (markerRead()) return null;
    let text;
    try { text = fsMod.readFileSync(v1Path, "utf8"); } catch (e) { return null; }
    if (text.length > PC4_STORE_MAX_BYTES) {
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_too_large", ts: now() });
      return null;
    }
    let v1;
    try { v1 = parsePetJson(text); } catch (e) {
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_invalid", sourceSha256: pc4Sha16(text), ts: now() });
      return null;
    }
    if (!pc4IsPlainObject(v1)) {
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "v1_invalid", sourceSha256: pc4Sha16(text), ts: now() });
      return null;
    }
    const mapped = pc4MigrateDocFromV1(v1);
    const chk = pc4ValidateDoc(mapped);
    const sha = pc4Sha16(text);
    if (!chk.ok) {
      /* 产物不过严格校验 = 放弃迁移走默认首建；marker 记 reason（T005/T006：幂等不重试）。 */
      markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: false, reason: "migration_invalid", path: chk.path, sourceSha256: sha, ts: now() });
      backupV1Once(text);
      return null;
    }
    writeAtomic(filePath, JSON.stringify(mapped, null, 2) + "\n");
    markerWrite({ ns: PC4_STORE_NS, v: 1, migrated: true, sourceSha256: sha, ts: now() });
    backupV1Once(text);
    return mapped;
  }

  /* 读：缺文件 = 锁内首建（先试一次性 V1 迁移，再退默认；与 05-config 同款防并发覆盖：
   * 无锁 tmp+rename 会把并发 set() 刚写出的 revision:1 盖回默认值）。损坏/未知 schema 抛
   * petErr，由服务层映射回执。 */
  function get() {
    petCfgEnsureRoot(fsMod, root);
    const cur = readDoc();
    if (cur !== null) return cur;
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PC4_STORE_NS });
    const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
    try {
      const fresh = readDoc();
      if (fresh !== null) return fresh;   // 等锁期间别的写者已经落盘
      const migrated = migrateIfNeededLocked();
      if (migrated) return { revision: 0, doc: migrated };
      const cfg = pc4Defaults();
      writeAtomic(filePath, JSON.stringify(cfg, null, 2) + "\n");
      return { revision: 0, doc: cfg };
    } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
  }

  /* CAS 写：验参（不碰磁盘）→ 归一 → 锁内重读（缺文件先迁移）→ revision 比对（conflict 附
   * 权威 doc）→ 应用 → 整文档严格校验 → revision+1 原子写（0600）。schemaVersion/revision 不在
   * patch 白名单（08 分片），恒由本层钉 2 / baseRev+1。set 恒 resolve，绝不 reject。 */
  function set(expectedRevision, patch) {
    return new Promise(function (resolve) {
      try {
        if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
          resolve({ ok: false, error: "invalid", path: "expectedRevision" });
          return;
        }
        const norm = pc4NormalizePatch(patch);
        if (!norm.ok) {
          resolve({ ok: false, error: "invalid", path: norm.path, invalidKeys: norm.invalidKeys, reason: norm.reason });
          return;
        }
        petCfgEnsureRoot(fsMod, root);
        const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PC4_STORE_NS });
        const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
        try {
          let cur;
          try { cur = readDoc(); } catch (e) { resolve(storeErr(e)); return; }
          let base, baseRev;
          if (cur !== null) {
            base = cur.doc;
            baseRev = cur.revision;
          } else {
            const migrated = migrateIfNeededLocked();
            base = migrated || pc4Defaults();
            baseRev = 0;
          }
          if (baseRev !== expectedRevision) {
            resolve({ ok: false, error: "revision_conflict", revision: baseRev, doc: base });
            return;
          }
          const merged = pc4ApplyPatch(base, norm.patch);
          merged.schemaVersion = PC4_SCHEMA_VERSION;
          merged.revision = baseRev + 1;
          const chk = pc4ValidateDoc(merged);
          if (!chk.ok) { resolve({ ok: false, error: "invalid", path: chk.path }); return; }
          writeAtomic(filePath, JSON.stringify(merged, null, 2) + "\n");
          resolve({ ok: true, revision: merged.revision, doc: merged });
        } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
      } catch (e) { resolve(storeErr(e)); }
    });
  }

  /* 只读窥视（不建根、不建文件、不拿锁、不迁移）：缺文件回冻结默认（revision 0）；损坏/未知
   * schema 与 get 同样抛错（fail-closed），由调用方按能力不可用处理。 */
  function peek() {
    const cur = readDoc();
    return cur !== null ? cur : { revision: 0, doc: pc4Defaults() };
  }

  /* 特权写（主进程内部通道）：天气城市落盘。渲染端 patch 白名单不含 environment.weather.city
   * （坐标只存主进程，08 分片裁决）；城市由天气服务在 select/清空/冷恢复认领成功时经本通道
   * 写入——city 过 PC4_T_WEATHER_CITY 值规格（恰 6 键含坐标，来自 08 分片共享作用域），
   * null 即清空。与 set() 同款：锁内重读（缺文件先迁移）→ revision+1 → 整文档严格校验 →
   * 原子写（0600）；恒 resolve，绝不 reject。 */
  function setWeatherCity(city) {
    return new Promise(function (resolve) {
      try {
        if (city !== null && !pc4CheckValue(PC4_T_WEATHER_CITY, city)) {
          resolve({ ok: false, error: "invalid", path: "environment.weather.city" });
          return;
        }
        petCfgEnsureRoot(fsMod, root);
        const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: PC4_STORE_NS });
        const lockPath = petCfgAcquireLock(fsMod, filePath + ".lock", marker);
        try {
          let cur;
          try { cur = readDoc(); } catch (e) { resolve(storeErr(e)); return; }
          let base, baseRev;
          if (cur !== null) {
            base = cur.doc;
            baseRev = cur.revision;
          } else {
            const migrated = migrateIfNeededLocked();
            base = migrated || pc4Defaults();
            baseRev = 0;
          }
          if (!pc4IsPlainObject(base.environment) || !pc4IsPlainObject(base.environment.weather)) {
            resolve({ ok: false, error: "invalid", path: "environment.weather" });
            return;
          }
          const merged = JSON.parse(JSON.stringify(base));
          merged.environment.weather.city = city === null ? null : JSON.parse(JSON.stringify(city));
          merged.schemaVersion = PC4_SCHEMA_VERSION;
          merged.revision = baseRev + 1;
          const chk = pc4ValidateDoc(merged);
          if (!chk.ok) { resolve({ ok: false, error: "invalid", path: chk.path }); return; }
          writeAtomic(filePath, JSON.stringify(merged, null, 2) + "\n");
          resolve({ ok: true, revision: merged.revision, doc: merged });
        } finally { petCfgReleaseLock(fsMod, filePath + ".lock", marker); }
      } catch (e) { resolve(storeErr(e)); }
    });
  }

  /* 渲染端视图：pc4SanitizeForRenderer(权威文档)——天气城市坐标（latitude/longitude）只存
   * 主进程，任何渲染端回执都经这里裁剪（CONTRACT_LOCK §2 实现裁决）。内部 get() 允许首建。 */
  function rendererView() {
    const cur = get();
    return pc4SanitizeForRenderer(cur.doc);
  }

  /* 本存储无定时器/无监听器/无句柄：dispose 幂等占位（bookkeeping 归协调器）。 */
  function dispose() { }

  return { get: get, peek: peek, set: set, setWeatherCity: setWeatherCity, rendererView: rendererView, dispose: dispose };
}
/* ---------------------------------------------------------------------------
 * 10-companion-coordinator.cjs（PC4 V2 · Beta 重构 P1/A02'）——应用级权威协调器。
 * 契约：CONTRACT_LOCK §1/§5/§7 + contracts/host-events.json、state-machine.json（协议 2）
 * + A02' brief 冻结接口：pc4CreateCoordinator(deps) → {pc4Handle(action, req, wc, reply),
 * dispose, …}；deps 注入 {store, now, log, focusWindow, notifySource, petPush, rng}——
 * 不 require Electron，宿主访问全部经注入（可测试性第一）；rng 只喂 appSessionId/grantId
 * 生成（缺省 Math.random，测试注入固定序列）。
 * V2 action 分发（06-service 按 pet-lib-pc4- 前缀路由到这里）：
 *   get / patch / sleep / grant / ack / event / state + weather-* / chat-*。
 *   weather-* / chat-* 是 fail-closed 桩：typeof 探测后置分片单例 pc4WeatherService /
 *   pc4ChatService（P4 已落 12-env-service、P5 待落），委托时剥掉 pc4- 前缀（P1 冻结接缝：
 *   svc.handle("weather-get"…, req, wc) → Promise<result>；兼容旧回调式 handle 第四参），
 *   缺席 → {ok:false,error:"unavailable",restartRequired:false}；本分片零网络逻辑。
 * 协议握手（D17）：所有回执带 protocol:2；req.protocol !== 2 一律
 *   {ok:false,error:"protocol_mismatch",restartRequired:true}，不半兼容。
 * 单权威 grant（autoGrantPerApp=1）：任一在途租约未结 → 拒新 grant；租约表 ≤8 防御帽；
 *   每类候选仅最新 1；冷却按 kind 固定键（work=chatty 窗下限 15s、idle=lively 下限 180s、
 *   care 四类共享 900s、meme 30s）+ 应用级 globalAutoGap 8s，全部以渲染端 ack/displayed
 *   时间戳记账；DND 夜段 [23:00,06:00)（读权威文档 quietHours，缺/坏回退冻结值；夜段 key =
 *   起点 23:00 所在日期；care.lateNight 显式例外每夜 key 一次、pause 优先）；sender scope
 *   复查（req.windowKey/focusGeneration/stageGeneration/configRevision 与记账一致，fail-closed）；
 *   dropped / 丢 ack（租约过期无人 ack，惰性 sweep）→ 保守锁 grantTtl+该类最短冷却；
 *   ack 幂等（ackedIds 有界 64，重复 ack 不二次记账）。
 * task.terminal(goal) verified 复核：notifySource 注入的 DB 管道回调（P7 接 zusage pet-events
 *   链）按 audit-host-signals 口径映射 session_target.status——complete→verified、
 *   budget_limited→paused（DB CHECK 死分支 status=="verified"/"failed" 口径不继承）；渲染端
 *   声称的 verified 不作为事实，复核确认后才经 pc4-event 回执/petPush 下发 verified。
 *   其余事件（task.snapshot/progress、goal.state、user.activity、window.focus、roster.changed、
 *   submitted.meta、pause、lifecycle）只做镜像记账，不做台词决策（决策在渲染端纯核心）。
 * 簿记有界（租约 ≤8 / acked 64 / 镜像表固定帽）且零定时器：过期清理在下次 grant/ack/event/
 *   state 调用时惰性 sweep。
 * appSessionId：进程内一次性生成（rng 12 字符 + 首次 now base36），挂 globalThis 固定键使
 *   热换（pet-library.cjs 模块重载）保留同一值——取舍：字符串不可弱引用，常驻至进程完全
 *   退出，泄漏面一个字符串，可接受；不用模块级缓存（热换即丢，违背 D17 稳定标识）。
 * 扩展键表（P7 收口记录）：06-service 自带最终键表（素材库 PET_LIB_REQ_KEYS + 通知 + anim 清单，
 *   V1 bhv 键已删；env/weather/chat 走 pc4-* 直路由，键校验在 pc4Handle 内）——A02' 预留的
 *   pc4ExtReqKeys 合并表未被选用，已随 P7 删除。
 * 顶层只声明+工厂，零副作用、零定时器、零文件 I/O、零网络。
 * ------------------------------------------------------------------------- */

const PC4_PROTOCOL = 2;
const PC4_GRANT_TTL_MS = 2000;            // state-machine.json grantTtlMs
const PC4_GLOBAL_AUTO_GAP_MS = 8000;      // globalAutoGapMs（应用级自动发言最小间隔）
const PC4_CARE_COOLDOWN_MS = 900000;      // careCooldownMs（四类关怀共享）
const PC4_MEME_COOLDOWN_MS = 30000;       // memeCooldownMs（从实际展示计）
const PC4_WORK_COOLDOWN_MIN_MS = 15000;   // workChattyMs[0]（work 类最短冷却，brief 冻结口径）
const PC4_IDLE_COOLDOWN_MIN_MS = 180000;  // idleLivelyMs[0]（idle 类最短冷却，brief 冻结口径）
const PC4_LEASES_MAX = 8;                 // maxima.pendingCandidates（防御帽）
const PC4_ACKED_MAX = 64;                 // ack 幂等记账上限（FIFO 驱逐）
const PC4_MIRROR_MAX = 256;               // 逐 sid 镜像表（task/goal 相位）上限
const PC4_RECENT_MAX = 1024;              // 终态/提交去重表上限（CONTRACT_LOCK §1 终态去重 1024）
/* R1-2(c)：kind 词表对齐引擎细粒度（05-pet-companion-core 效果词表）；冷却按基类共享
 * （care 四子类共享 900s；greeting→idle；terminal→work；dream 独立）。 */
const PC4_GRANT_KINDS = ["work", "idle", "greeting", "terminal", "care", "sedentary", "stalled",
  "return", "lateNight", "meme", "dream"];
const PC4_CD_BASE = { work: "work", terminal: "work", idle: "idle", greeting: "idle",
  care: "care", sedentary: "care", stalled: "care", return: "care", lateNight: "care",
  meme: "meme", dream: "dream" };
const PC4_DND_DEF_START = "23:00";        // state-machine.json nightStart/End（quietHours 坏值时回退）
const PC4_DND_DEF_END = "06:00";

/* 核心七动作的键集精确白名单（多余键 = invalid；weather-* / chat-* 键契约归 P4/P5 分片，
 * 本层只门 protocol 后整包透传）。 */
const PC4_REQ_KEYS = {
  "pet-lib-pc4-get": ["action", "requestId", "protocol"],
  "pet-lib-pc4-patch": ["action", "requestId", "protocol", "expectedRevision", "patch"],
  "pet-lib-pc4-sleep": ["action", "requestId", "protocol", "petKey", "intent", "on", "epoch"],
  "pet-lib-pc4-grant": ["action", "requestId", "protocol", "candidateId", "kind", "windowKey",
    "focusGeneration", "stageGeneration", "configRevision", "actorKey", "sid", "turnId",
    "semanticId", "generation", "expiresAt", "meta"],   // meta：runtime 生产载荷自带（e.meta||{}）
  "pet-lib-pc4-ack": ["action", "requestId", "protocol", "grantId", "result", "focusGeneration", "stageGeneration"],
  /* pc4-event 键集 = 两种 wire 形状的并集：包裹形只多 event 键；平铺形（runtime :184/:232/:249
   * 生产现状，client 原样透传）多 type + 三载荷全部键（boot-greet-done/window.focus/roster.changed）；
   * 键门后由 handleEvent 归一（fail-closed 不变：类型表仍精确）。 */
  "pet-lib-pc4-event": ["action", "requestId", "protocol", "event", "type", "windowKey",
    "focusGeneration", "focused", "visible", "keys", "primaryKey", "stageGeneration"],
  "pet-lib-pc4-state": ["action", "requestId", "protocol"],
};

/* pc4-event 接受的结构化事件类型（host-events.json 事件表 + pause；未知类型 invalid）。 */
const PC4_EVENT_TYPES = ["task.snapshot", "task.progress", "task.terminal", "goal.state",
  "user.activity", "window.focus", "roster.changed", "submitted.meta", "pause", "lifecycle"];

/* appSessionId 的 globalThis 固定键（热换保留；完全重启自然清零）。 */
const PC4_APP_SESSION_GKEY = "__zuPc4AppSessionId";

/* 回执统一补 protocol（不覆盖子服务已带的 protocol）。 */
function pc4Rep(base) {
  const out = Object.assign({}, base);
  if (out.protocol === undefined) out.protocol = PC4_PROTOCOL;
  return out;
}

/* HH:MM → 当日分钟；非法回 null。 */
function pc4HmMinutes(s) {
  if (typeof s !== "string" || !PC4_HM_RE.test(s)) return null;
  return parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(3, 5), 10);
}

function pc4CreateCoordinator(deps) {
  const d = deps || {};
  const store = d.store || null;
  const now = d.now || Date.now;
  const log = d.log || function () { };
  const focusWindow = typeof d.focusWindow === "function" ? d.focusWindow : null;
  const notifySource = typeof d.notifySource === "function" ? d.notifySource : null;
  const petPush = typeof d.petPush === "function" ? d.petPush : null;
  const rng = typeof d.rng === "function" ? d.rng : Math.random;

  /* ---- 有界簿记（全部零定时器，惰性 sweep） ---- */
  const leases = new Map();        // grantId → 在途租约（≤8；displayed/dropped/过期后移出）
  const acked = new Map();         // grantId → {kind, result, at}（幂等记账，FIFO ≤64）
  const kindCd = {};               // 冷却基类 → {cooldownUntil, lockUntil, lastDisplayAt}（子类共享基类账本）
  let lastGlobalDisplayAt = 0;     // displayed ack 起算的应用级 globalAutoGap 锚点
  let paused = false;              // policy paused（pause 事件；优先于 lateNight 例外）
  const lastFocus = { windowKey: null, focusGeneration: 0, focused: false, visible: false, at: 0 };
  const roster = { keys: [], primaryKey: null, stageGeneration: 0, at: 0 };
  let lastActivity = null;         // user.activity 镜像（最近一次；无独立持久）
  let lastLifecycle = null;        // lifecycle 镜像（最近一次）
  const sleepIntents = new Map();  // petKey → {intent, on, epoch, at}
  const taskPhase = new Map();     // sid → {phase, turnId, at}（渲染端相位镜像，仅排期输入）
  const goalMirror = new Map();    // sid → {status, at}（goal.state 镜像）
  const recentKeys = new Map();    // 终态/提交去重 key → at（FIFO ≤1024）
  let nightUsedKey = null;         // care.lateNight 本夜段 key（每夜一次）
  let disposed = false;

  for (let i = 0; i < PC4_GRANT_KINDS.length; i++) {
    kindCd[PC4_CD_BASE[PC4_GRANT_KINDS[i]]] = { cooldownUntil: 0, lockUntil: 0, lastDisplayAt: 0 };
  }

  /* 最短冷却按 PC4_CD_BASE 基类映射取（terminal→work 档、greeting→idle 档、care 子类→care 档）；
   * meme / dream：契约未冻结 dream 独立最短冷却值，维持既有 30s 档（引擎侧 dream 窗
   * [15,30]min+ 远高于此 floor，数值行为不变）。 */
  function kindMinCooldown(kind) {
    const base = PC4_CD_BASE[kind] || "meme";
    if (base === "work") return PC4_WORK_COOLDOWN_MIN_MS;
    if (base === "idle") return PC4_IDLE_COOLDOWN_MIN_MS;
    if (base === "care") return PC4_CARE_COOLDOWN_MS;
    return PC4_MEME_COOLDOWN_MS;
  }

  function mapTrim(m, max) {
    while (m.size > max) {
      let first = null;
      m.forEach(function (v, k) { if (first === null) first = k; });
      if (first === null) break;
      m.delete(first);
    }
  }

  /* 惰性 sweep：过期未 ack 租约 → 该类保守锁（grantTtl+最短冷却，锁到 sweep 时点起算）并移出；
   * 有界表顺手裁剪。绝无定时器。 */
  function sweep(t) {
    leases.forEach(function (lease, gid) {
      if (lease.expiresAt < t) {
        const cd = kindCd[PC4_CD_BASE[lease.kind]] || null || null;
        if (cd) cd.lockUntil = t + PC4_GRANT_TTL_MS + kindMinCooldown(lease.kind);
        leases.delete(gid);
        if (typeof log === "function") log("pet pc4 lease lost-ack:", lease.kind);
      }
    });
    mapTrim(acked, PC4_ACKED_MAX);
    mapTrim(recentKeys, PC4_RECENT_MAX);
    mapTrim(taskPhase, PC4_MIRROR_MAX);
    mapTrim(goalMirror, PC4_MIRROR_MAX);
    mapTrim(sleepIntents, 64);
  }

  function readDocSafe() {
    if (!store || typeof store.peek !== "function") return null;
    try {
      const snap = store.peek();
      return snap && snap.doc ? snap : null;
    } catch (e) { return null; }   // sidecar 损坏：DND/config 门回退冻结值，不在事件路径抛错
  }

  function pushFrame(frame) {
    if (typeof petPush !== "function") return;
    try { Promise.resolve(petPush(frame)).catch(function () { }); } catch (e) { }
  }

  let idSeq = 0;   // 进程内单调序号：grantId 唯一性不依赖 rng 质量（固定序列桩/弱熵源也不碰撞）

  function newId(prefix) {
    let s = "";
    for (let i = 0; i < 8; i++) s += Math.floor(rng() * 36).toString(36);
    return prefix + "-" + s + "-" + (++idSeq).toString(36);
  }

  function appSessionId() {
    let cached = null;
    try { cached = typeof globalThis !== "undefined" ? globalThis[PC4_APP_SESSION_GKEY] : null; } catch (e) { }
    if (typeof cached === "string" && cached) return cached;
    let s = "";
    for (let i = 0; i < 12; i++) s += Math.floor(rng() * 36).toString(36);
    const id = s + "-" + Math.floor(now()).toString(36);
    try { if (typeof globalThis !== "undefined") globalThis[PC4_APP_SESSION_GKEY] = id; } catch (e) { }
    return id;
  }

  /* DND 夜段（本地墙钟）：读权威文档 quietHours（缺/坏回退冻结 23:00/06:00；enabled=false
   * = 关闭）；夜段 key = 窗口起点所在日期（凌晨半段属前一夜段）。返回 null = 不在夜段。 */
  function nightAt(t) {
    const snap = readDocSafe();
    const qh = snap && snap.doc && pc4IsPlainObject(snap.doc.quietHours) ? snap.doc.quietHours : null;
    if (qh && qh.enabled === false) return null;
    let startMin = qh ? pc4HmMinutes(qh.start) : null;
    let endMin = qh ? pc4HmMinutes(qh.end) : null;
    if (startMin === null) startMin = pc4HmMinutes(PC4_DND_DEF_START);
    if (endMin === null) endMin = pc4HmMinutes(PC4_DND_DEF_END);
    if (startMin === endMin) { startMin = pc4HmMinutes(PC4_DND_DEF_START); endMin = pc4HmMinutes(PC4_DND_DEF_END); }
    const dt = new Date(t);
    const m = dt.getHours() * 60 + dt.getMinutes();
    const inNight = startMin > endMin ? (m >= startMin || m < endMin) : (m >= startMin && m < endMin);
    if (!inNight) return null;
    const anchor = startMin > endMin && m < endMin ? new Date(t - 86400000) : dt;
    return { key: anchor.getFullYear() + "-" + (anchor.getMonth() + 1) + "-" + anchor.getDate() };
  }

  /* R1-3：冻结夜窗（state-machine.json 23:00/06:00，恒生效不随 quietHours.enabled）。
   * 与配置窗取并集由调用方（nightAt(t) || frozenNightAt(t)）完成；夜段 key=23:00 所在日期。 */
  function frozenNightAt(t) {
    const startMin = pc4HmMinutes(PC4_DND_DEF_START);
    const endMin = pc4HmMinutes(PC4_DND_DEF_END);
    const dt = new Date(t);
    const m = dt.getHours() * 60 + dt.getMinutes();
    const inNight = m >= startMin || m < endMin;   // 跨午夜半开 [23:00,06:00)
    if (!inNight) return null;
    const anchor = m < endMin ? new Date(t - 86400000) : dt;
    return { key: anchor.getFullYear() + "-" + (anchor.getMonth() + 1) + "-" + anchor.getDate(), frozen: true };
  }

  function safeStrOk(s, max) {
    if (typeof s !== "string" || !s.length || s.length > max) return false;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x20 || c === 0x7f) return false;
    }
    return true;
  }

  /* ---------- grant / ack ---------- */

  function denyGrant(reply, reason) {
    reply(pc4Rep({ ok: false, reason: reason }));
  }

  function handleGrant(req, wc, reply) {
    const t = now();
    sweep(t);
    const kind = req.kind;
    if (PC4_GRANT_KINDS.indexOf(kind) < 0) return denyGrant(reply, "kind");
    /* 能力门：焦点探测缺席 = grants 能力 false（pc4Caps 同口径），fail-closed。 */
    if (!focusWindow) return denyGrant(reply, "caps");
    if (paused) return denyGrant(reply, "paused");
    if (leases.size >= PC4_LEASES_MAX) return denyGrant(reply, "lease_full");
    /* 单权威：任一在途租约（任何 kind）未结 → 拒新 grant；同类候选另有在途同款拒。 */
    if (leases.size > 0) {
      let sameKind = false;
      leases.forEach(function (l) { if (l.kind === kind) sameKind = true; });
      return denyGrant(reply, sameKind ? "candidate_pending" : "grant_pending");
    }
    /* sender scope 复查（06 层已保证可信窗口；这里对记账）：windowKey/焦点代际/舞台代际/配置代际。 */
    if (lastFocus.windowKey === null) return denyGrant(reply, "no_focus");
    if (req.windowKey !== lastFocus.windowKey || req.focusGeneration !== lastFocus.focusGeneration) return denyGrant(reply, "focus_stale");
    if (!lastFocus.focused) return denyGrant(reply, "not_focused");
    try { if (focusWindow() !== "focused") return denyGrant(reply, "not_focused"); } catch (e) { return denyGrant(reply, "not_focused"); }
    if (!(roster.stageGeneration > 0)) return denyGrant(reply, "no_stage");
    if (req.stageGeneration !== roster.stageGeneration) return denyGrant(reply, "stage_stale");
    const snap = readDocSafe();
    if (!snap || typeof snap.revision !== "number" || req.configRevision !== snap.revision) return denyGrant(reply, "config_stale");
    if (!safeStrOk(req.windowKey, 120) || !safeStrOk(req.actorKey, 120)) return denyGrant(reply, "scope");
    /* DND 夜段（R1-3）：冻结夜窗 23:00-06:00 恒生效（D2 §4「深夜只允许显式 lateNight」，
     * 与用户 quietHours 配置窗取并集）；care.lateNight 显式例外每夜 key 一次（pause 优先已拦截）。 */
    const night = nightAt(t) || frozenNightAt(t);
    if (night) {
      const lateOk = kind === "lateNight" && snap && snap.doc && pc4IsPlainObject(snap.doc.care) && snap.doc.care.lateNight === true;
      if (!lateOk) return denyGrant(reply, "dnd");
      if (nightUsedKey === night.key) return denyGrant(reply, "night_used");
      nightUsedKey = night.key;   // 例外消费记账：本夜段（起点日期）只此一次
    }
    /* 冷却（displayed 起算）与保守锁取较大者；再过应用级 globalAutoGap。 */
    const cd = kindCd[PC4_CD_BASE[kind]] || null;
    const blockUntil = Math.max(cd.cooldownUntil, cd.lockUntil);
    if (t < blockUntil) return denyGrant(reply, "cooldown");
    if (lastGlobalDisplayAt > 0 && t - lastGlobalDisplayAt < PC4_GLOBAL_AUTO_GAP_MS) return denyGrant(reply, "gap");
    const grantId = newId("g");
    const lease = {
      grantId: grantId, candidateId: typeof req.candidateId === "string" && req.candidateId ? req.candidateId : req.requestId,
      kind: kind, windowKey: req.windowKey, focusGeneration: req.focusGeneration,
      actorKey: req.actorKey, sid: typeof req.sid === "string" ? req.sid : null,
      turnId: typeof req.turnId === "string" ? req.turnId : null,
      expiresAt: t + PC4_GRANT_TTL_MS,
    };
    leases.set(grantId, lease);
    reply(pc4Rep({ ok: true, grantId: grantId, candidateId: lease.candidateId, kind: kind, expiresAt: lease.expiresAt }));
  }

  function bookDisplay(kind, t) {
    const cd = kindCd[PC4_CD_BASE[kind]] || null;
    cd.cooldownUntil = t + kindMinCooldown(kind);
    cd.lastDisplayAt = t;
    lastGlobalDisplayAt = t;
  }

  function bookConservativeLock(kind, t) {
    const cd = kindCd[PC4_CD_BASE[kind]] || null;
    if (cd) cd.lockUntil = t + PC4_GRANT_TTL_MS + kindMinCooldown(kind);
  }

  function handleAck(req, wc, reply) {
    const t = now();
    sweep(t);
    const gid = req.grantId;
    if (typeof gid !== "string" || !gid) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
    if (acked.has(gid)) { reply(pc4Rep({ ok: true, duplicate: true })); return; }   // 幂等：重复 ack 不二次记账
    const lease = leases.get(gid);
    if (!lease) { reply(pc4Rep({ ok: false, error: "not_found" })); return; }
    if (lease.expiresAt < t) {
      /* 迟到 ack：按丢 ack 同款保守锁后拒绝（渲染端以 expiresAt 判定重试无效）。 */
      bookConservativeLock(lease.kind, t);
      leases.delete(gid);
      reply(pc4Rep({ ok: false, error: "expired" }));
      return;
    }
    if (req.result === "displayed") {
      /* 焦点代际不符 = 旧窗 ack 无效（T139）：按撤下处理（保守锁），不记 displayed 冷却。 */
      if (req.focusGeneration !== undefined && req.focusGeneration !== lease.focusGeneration) {
        bookConservativeLock(lease.kind, t);
        leases.delete(gid);
        reply(pc4Rep({ ok: false, error: "focus_stale" }));
        return;
      }
      bookDisplay(lease.kind, t);
    } else if (req.result === "dropped") {
      bookConservativeLock(lease.kind, t);
    } else {
      reply(pc4Rep({ ok: false, error: "invalid" }));
      return;
    }
    leases.delete(gid);
    acked.set(gid, { kind: lease.kind, result: req.result, at: t });
    mapTrim(acked, PC4_ACKED_MAX);
    reply(pc4Rep({ ok: true, duplicate: false, kind: lease.kind, result: req.result }));
  }

  /* ---------- sleep 意图（广播记账，运行态不持久） ---------- */

  function handleSleep(req, wc, reply) {
    const t = now();
    const pk = req.petKey;
    if (!pc4PetKeyValid(pk) || pc4DangerKey(pk)) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
    if (!safeStrOk(req.intent, 32) || typeof req.on !== "boolean" ||
        typeof req.epoch !== "number" || !Number.isInteger(req.epoch) || req.epoch < 0) {
      reply(pc4Rep({ ok: false, error: "invalid" }));
      return;
    }
    const cur = sleepIntents.get(pk);
    if (cur && req.epoch < cur.epoch) {
      reply(pc4Rep({ ok: false, error: "stale_epoch", sleep: sleepMirror() }));
      return;
    }
    sleepIntents.set(pk, { intent: req.intent, on: req.on, epoch: req.epoch, at: t });
    pushFrame({ protocol: PC4_PROTOCOL, kind: "pc4-sleep", intents: sleepList() });
    reply(pc4Rep({ ok: true, sleep: sleepMirror() }));
  }

  function sleepList() {
    const out = [];
    sleepIntents.forEach(function (v, k) { out.push({ petKey: k, intent: v.intent, on: v.on, epoch: v.epoch }); });
    return out;
  }

  function sleepMirror() {
    const out = {};
    sleepIntents.forEach(function (v, k) { out[k] = { intent: v.intent, on: v.on, epoch: v.epoch, at: v.at }; });
    return out;
  }

  /* ---------- 结构化事件（验证终态复核 + 镜像记账，无台词决策） ---------- */

  /* notifySource 回执 → verified 裁决：complete→verified、budget_limited/paused→paused；
   * 其余（active/未知/缺席/异常）= 未确认（verified:null，绝不信渲染端声称值）。 */
  function verdictOf(src) {
    const status = src && typeof src.status === "string" ? src.status : "";
    if (status === "complete") return { verified: true, goalState: "verified" };
    if (status === "budget_limited" || status === "paused") return { verified: false, goalState: "paused" };
    return { verified: null, goalState: null };
  }

  function handleEvent(req, wc, reply) {
    const t = now();
    sweep(t);
    /* 形状归一：包裹形 {event:{type,…}}（seam/测试与后续接线）与平铺形 {type,…}（runtime
     * :184/:232/:249 生产现状，client pc4Request 原样透传）都收——req 无 event 键但有 type
     * 键时按 {event:req} 处理；两种形状都必须先过上面键集并集白名单，事件类型仍走
     * PC4_EVENT_TYPES 精确表（fail-closed 不变）。 */
    const ev = pc4IsPlainObject(req.event) ? req.event
      : (!Object.prototype.hasOwnProperty.call(req, "event") && typeof req.type === "string" ? req : null);
    if (!pc4IsPlainObject(ev) || PC4_EVENT_TYPES.indexOf(ev.type) < 0) {
      reply(pc4Rep({ ok: false, error: "invalid" }));
      return;
    }
    if (ev.type === "window.focus") {
      if (!safeStrOk(ev.windowKey, 120) || typeof ev.focusGeneration !== "number" || !Number.isInteger(ev.focusGeneration) || ev.focusGeneration < 0) {
        reply(pc4Rep({ ok: false, error: "invalid" }));
        return;
      }
      lastFocus.windowKey = ev.windowKey;
      lastFocus.focusGeneration = ev.focusGeneration;
      lastFocus.focused = ev.focused === true;
      lastFocus.visible = ev.visible === true;
      lastFocus.at = t;
      reply(pc4Rep({ ok: true, focusGeneration: lastFocus.focusGeneration }));
      return;
    }
    if (ev.type === "roster.changed") {
      const keys = Array.isArray(ev.keys) ? ev.keys.filter(function (k) { return pc4PetKeyValid(k) && !pc4DangerKey(k); }) : [];
      if (keys.length > 16) keys.length = 16;
      roster.keys = keys;
      roster.primaryKey = ev.primaryKey !== undefined && pc4PetKeyValid(ev.primaryKey) ? ev.primaryKey : (keys.length ? keys[0] : null);
      roster.stageGeneration = typeof ev.stageGeneration === "number" && Number.isInteger(ev.stageGeneration) && ev.stageGeneration > 0 ? ev.stageGeneration : roster.stageGeneration + 1;
      roster.at = t;
      reply(pc4Rep({ ok: true, roster: { keys: roster.keys, primaryKey: roster.primaryKey, stageGeneration: roster.stageGeneration } }));
      return;
    }
    if (ev.type === "pause") {
      paused = ev.paused === true;
      reply(pc4Rep({ ok: true, paused: paused }));
      return;
    }
    if (ev.type === "user.activity") {
      lastActivity = { windowKey: typeof ev.windowKey === "string" ? ev.windowKey : null, composing: ev.composing === true, modal: ev.modal === true, activeAt: t };
      reply(pc4Rep({ ok: true }));
      return;
    }
    if (ev.type === "lifecycle") {
      lastLifecycle = { kind: typeof ev.kind === "string" ? ev.kind.slice(0, 32) : "", at: t };
      reply(pc4Rep({ ok: true }));
      return;
    }
    if (ev.type === "task.snapshot" || ev.type === "task.progress" || ev.type === "goal.state") {
      const sid = typeof ev.sid === "string" ? ev.sid.slice(0, 160) : "";
      if (!sid) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
      if (ev.type === "task.snapshot") taskPhase.set(sid, { phase: typeof ev.phase === "string" ? ev.phase.slice(0, 32) : "", turnId: typeof ev.turnId === "string" ? ev.turnId.slice(0, 160) : "", at: t });
      if (ev.type === "task.progress") taskPhase.set(sid, { phase: typeof ev.progressMarker === "string" ? "progress" : "", turnId: typeof ev.turnId === "string" ? ev.turnId.slice(0, 160) : "", marker: typeof ev.progressMarker === "string" ? ev.progressMarker.slice(0, 160) : "", at: t });
      if (ev.type === "goal.state") goalMirror.set(sid, { status: typeof ev.status === "string" ? ev.status.slice(0, 32) : "", at: t });
      mapTrim(taskPhase, PC4_MIRROR_MAX);
      mapTrim(goalMirror, PC4_MIRROR_MAX);
      reply(pc4Rep({ ok: true }));
      return;
    }
    if (ev.type === "submitted.meta") {
      const key = "sub:" + (typeof ev.sid === "string" ? ev.sid : "") + ":" + (typeof ev.turnId === "string" ? ev.turnId : "") + ":" + (typeof ev.messageId === "string" ? ev.messageId : "");
      if (recentKeys.has(key)) { reply(pc4Rep({ ok: true, dup: true })); return; }
      recentKeys.set(key, t);
      reply(pc4Rep({ ok: true }));
      return;
    }
    /* task.terminal：goal 范围走主进程复核（notifySource DB 管道），turn 范围只记账去重。 */
    const tid = typeof ev.terminalKind === "string" ? ev.terminalKind.slice(0, 32) : "";
    const key = "term:" + (typeof ev.sid === "string" ? ev.sid : "") + ":" + (typeof ev.turnId === "string" ? ev.turnId : "") + ":" + tid + (ev.goalId ? ":" + ev.goalId : "");
    if (recentKeys.has(key)) { reply(pc4Rep({ ok: true, dup: true })); return; }
    recentKeys.set(key, t);
    if (ev.isWholeGoal !== true) {
      reply(pc4Rep({ ok: true, event: { type: "task.terminal", sid: ev.sid || null, turnId: ev.turnId || null, terminalKind: tid, verified: null }, confirmed: false }));
      return;
    }
    const goalId = typeof ev.goalId === "string" ? ev.goalId.slice(0, 160) : null;
    const frame = function (v, gs) {
      return { type: "task.terminal", sid: typeof ev.sid === "string" ? ev.sid : null, turnId: typeof ev.turnId === "string" ? ev.turnId : null, goalId: goalId, terminalKind: tid, verified: v, goalState: gs };
    };
    if (!notifySource) {
      reply(pc4Rep({ ok: true, event: frame(null, null), confirmed: false }));
      return;
    }
    let src;
    try { src = notifySource({ sid: typeof ev.sid === "string" ? ev.sid : null, goalId: goalId, turnId: typeof ev.turnId === "string" ? ev.turnId : null }); } catch (e) { src = null; }
    return Promise.resolve(src).then(function (row) {
      const v = verdictOf(row);
      const f = frame(v.verified, v.goalState);
      if (v.verified !== null) pushFrame({ protocol: PC4_PROTOCOL, kind: "pc4-evt", event: f });
      reply(pc4Rep({ ok: true, event: f, confirmed: v.verified !== null }));
    }).catch(function () {
      reply(pc4Rep({ ok: true, event: frame(null, null), confirmed: false }));
    });
  }

  /* ---------- 只读/配置 action ---------- */

  function handleGet(req, wc, reply) {
    try {
      const cur = store.get();
      reply(pc4Rep({
        ok: true, revision: cur.revision, appSessionId: appSessionId(),
        doc: store.rendererView(),   // 坐标只留主进程（渲染端视图）
        caps: pc4Caps({ focusTracked: !!focusWindow }),
      }));
    } catch (e) {
      /* 损坏/未知 schema：显式错误码回执（corrupt/unsupported_schema），绝不按默认假成功。 */
      reply(pc4Rep({ ok: false, error: e && typeof e.code === "string" ? e.code : "io_error" }));
    }
  }

  function handlePatch(req, wc, reply) {
    const er = req.expectedRevision;
    if (typeof er !== "number" || !Number.isInteger(er) || er < 0) { reply(pc4Rep({ ok: false, error: "invalid", path: "expectedRevision" })); return; }
    if (!pc4IsPlainObject(req.patch)) { reply(pc4Rep({ ok: false, error: "invalid", path: "patch" })); return; }
    return store.set(er, req.patch).then(function (out) {
      if (!out.ok) {
        /* conflict 附权威 doc 同样要裁坐标：渲染端永不见 latitude/longitude。 */
        const safe = Object.assign({}, out);
        if (safe.doc) safe.doc = pc4SanitizeForRenderer(safe.doc);
        reply(pc4Rep(safe));
        return;
      }
      pushFrame({ protocol: PC4_PROTOCOL, kind: "pc4-evt", event: { type: "config.changed", revision: out.revision, changedPaths: Object.keys(req.patch) } });
      /* 回执只带渲染端视图：权威 doc（含坐标）不出主进程。 */
      reply(pc4Rep({ ok: true, revision: out.revision, doc: pc4SanitizeForRenderer(out.doc) }));
    }).catch(function () {
      reply(pc4Rep({ ok: false, error: "io_error" }));
    });
  }

  function handleState(req, wc, reply) {
    const t = now();
    sweep(t);
    let configRevision = -1;
    try {
      const snap = store.peek();
      configRevision = typeof snap.revision === "number" ? snap.revision : -1;
    } catch (e) { configRevision = -1; }
    reply(pc4Rep({
      ok: true, appSessionId: appSessionId(), configRevision: configRevision,
      focusGeneration: lastFocus.focusGeneration,
      roster: { keys: roster.keys, primaryKey: roster.primaryKey, stageGeneration: roster.stageGeneration },
      primary: roster.primaryKey,
      paused: paused,
    }));
  }

  /* ---------- weather / chat fail-closed 桩（P1 冻结接缝） ---------- */

  /* 委托：剥 pc4- 前缀（"pet-lib-pc4-weather-get" → "weather-get"，A06 12-env 冻结接缝）；
   * protocol 是本协调器的传输门（pc4Handle 已校验），转发前剥除——后置服务的键白名单
   * （A06 12-env / A03 13-chat）不含它。兼容两种子服务形态——Promise 式 handle(action, req, wc)
   * （P4 已落）与旧回调式 handle(action, req, wc, reply)；once 守卫保证只回执一次。 */
  function delegateSvc(svc, action, req, wc, reply) {
    if (!svc || typeof svc.handle !== "function") {
      reply(pc4Rep({ ok: false, error: "unavailable", restartRequired: false }));
      return;
    }
    let done = false;
    const once = function (r) {
      if (done) return;
      done = true;
      reply(pc4Rep(r && typeof r === "object" ? r : { ok: false, error: "io_error" }));
    };
    const fwd = {};
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] !== "protocol") fwd[keys[i]] = req[keys[i]];
    }
    let out;
    try { out = svc.handle(action.slice("pet-lib-pc4-".length), fwd, wc, once); } catch (e) {
      if (typeof log === "function") log("pet pc4 delegate failed:", e && e.message);
      once({ ok: false, error: "io_error" });
      return;
    }
    return Promise.resolve(out).then(function (r) {
      if (r && typeof r === "object") once(r);
    }, function () { once({ ok: false, error: "io_error" }); });
  }

  /* ---------- 分发 ---------- */

  function pc4Handle(action, req, wc, reply) {
    if (disposed) { reply(pc4Rep({ ok: false, error: "unavailable", restartRequired: true })); return; }
    if (!req || typeof req !== "object" || Array.isArray(req) || req.protocol !== PC4_PROTOCOL) {
      /* D17：协议不一致不半兼容——停用 4.0 表现，提示完整重启。 */
      reply(pc4Rep({ ok: false, error: "protocol_mismatch", restartRequired: true }));
      return;
    }
    if (typeof action !== "string" || action.indexOf("pet-lib-pc4-") !== 0) {
      reply(pc4Rep({ ok: false, kind: "unsupported", error: "unsupported" }));
      return;
    }
    /* weather-* / chat-*：键契约归后置分片，本层只门 protocol 后透传（缺席 fail-closed 桩）。 */
    if (action.indexOf("pet-lib-pc4-weather-") === 0) {
      delegateSvc(typeof pc4WeatherService === "undefined" ? null : pc4WeatherService, action, req, wc, reply);
      return;
    }
    if (action.indexOf("pet-lib-pc4-chat-") === 0) {
      delegateSvc(typeof pc4ChatService === "undefined" ? null : pc4ChatService, action, req, wc, reply);
      return;
    }
    const allowed = Object.prototype.hasOwnProperty.call(PC4_REQ_KEYS, action) ? PC4_REQ_KEYS[action] : null;
    if (!allowed) { reply(pc4Rep({ ok: false, kind: "unsupported", error: "unsupported" })); return; }
    const keys = Object.keys(req);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { reply(pc4Rep({ ok: false, error: "invalid" })); return; }
    }
    if (action === "pet-lib-pc4-get") return handleGet(req, wc, reply);
    if (action === "pet-lib-pc4-patch") return handlePatch(req, wc, reply);
    if (action === "pet-lib-pc4-sleep") return handleSleep(req, wc, reply);
    if (action === "pet-lib-pc4-grant") return handleGrant(req, wc, reply);
    if (action === "pet-lib-pc4-ack") return handleAck(req, wc, reply);
    if (action === "pet-lib-pc4-event") return handleEvent(req, wc, reply);
    return handleState(req, wc, reply);
  }

  /* dispose：簿记全清（热换/窗口销毁路径）；appSessionId 不清（globalThis 保留跨热换）。 */
  function dispose() {
    disposed = true;
    leases.clear();
    acked.clear();
    sleepIntents.clear();
    taskPhase.clear();
    goalMirror.clear();
    recentKeys.clear();
    paused = false;
  }

  return {
    pc4Handle: pc4Handle,
    dispose: dispose,
    /* 测试/集成观察面（只读；非契约）：租约/冷却/镜像簿记。 */
    _internals: {
      leases: leases,
      acked: acked,
      kindCd: kindCd,
      state: function () {
        return {
          appSessionId: appSessionId(), paused: paused, lastGlobalDisplayAt: lastGlobalDisplayAt,
          lastFocus: Object.assign({}, lastFocus), roster: Object.assign({}, roster),
          nightUsedKey: nightUsedKey, lastActivity: lastActivity, lastLifecycle: lastLifecycle,
        };
      },
      /* 白盒注入位（租约防御帽测试）：直接登记一条在途租约。 */
      _addLease: function (lease) { leases.set(lease.grantId, lease); },
      _markNightUsed: function (key) { nightUsedKey = key; },
    },
  };
}
/* 11-notify-service.cjs（E）——宠物系统通知服务（Pet 3.0 · 主进程权威）。
 * 自包含分片：零 require、零 06-service 内部引用；顶层只有 const/function 声明，module.exports
 * 仍只在 06 末尾——G 的扩展分发器经 petNotifyCreate(ctx) 装配，inject-main 只注入 deps
 * （windowActivity/Notification/runPython/zusagePy/dbFile/quotaView/focusTrustedWindow/lang/now，
 * 见 roles/E-integration.md §2）。事件源（interfaces §8③）：
 *   ① DB 观察器：inject-main watchDb 去抖回调 → petLibrary.petNotifyOnDbEvent() → 本分片
 *      onDbEvent()——总开关 off 立即返回（零工作）；聚焦只记 focusHint 时间戳不查询；未聚焦且
 *      距上次查询 ≥2s 才 runPython zusage.py pet-events（只读 turn_usage/session_target）。
 *      不恢复 hidden renderer 请求泵（review R02）；不读聊天正文；不新增高频轮询。
 *   ② 渲染端 report 上报 waiting（只在有可见渲染端时有效）。
 *   ③ 额度耗尽：ctx.deps.quotaView()（quota-client.view() 同步只读，不触发网络）。
 * 去重表 TTL 24h / max 2048（LRU）；键 sessionId:turnId:kind / sessionId:goal:<status>:<time_updated>
 * / quota:<sourceId>:<windowKey>:<epoch>:exhausted。全部宠物睡 / 全下场 → 抑制；文案 zh/en 通用
 * （不含路径/代码/正文/error 详情）；点击只 focusTrustedWindow()（无可信会话导航接口，不跳转）；
 * .show() 成功 ≠ OS 送达（UI 如实区分），失败不重试。服务内零定时器：节流/冷却用时间戳对比，
 * 去重清扫在插入路径机会性执行；dispose 后迟到回执按代数丢弃。R01：活跃 goal 会话的
 * completed 轮一律不发 completion（中间轮）；cancelled 不通知；未知 goal 状态值一律忽略。 */

const PET_NOTIFY_PROTOCOL = 1;
const PET_NOTIFY_DEDUP_MAX = 2048;
const PET_NOTIFY_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;
const PET_NOTIFY_QUERY_MIN_MS = 2000;
const PET_NOTIFY_QUERY_TIMEOUT_MS = 8000;
const PET_NOTIFY_MAX_WAIT_RESOLVED = 256;
const PET_NOTIFY_GOAL_SIDS_MAX = 4096;

/* 动作白名单（键集精确；action/requestId 是泵传输层字段，由 G 的分发器与本表共同把关） */
const PET_NOTIFY_REQ_KEYS = {
  "pet-lib-notify-status": ["action", "requestId"],
  "pet-lib-notify-test": ["action", "requestId", "category"],
  "pet-lib-notify-report": ["action", "requestId", "sessionId", "turnId", "state"],
};
const PET_NOTIFY_ACTIONS = ["pet-lib-notify-status", "pet-lib-notify-test", "pet-lib-notify-report"];

/* 通用文案（interfaces §8：默认文案通用、不含路径/命令/代码/回复/令牌） */
const PET_NOTIFY_TEXTS = {
  completion: { zh: "回复已完成", en: "Reply completed" },
  goal: { zh: "Goal 已完成", en: "Goal completed" },
  goalFailed: { zh: "任务失败", en: "Task failed" },
  waiting: { zh: "等待你的确认", en: "Waiting for your approval" },
  error: { zh: "这一轮出错了", en: "A turn failed" },
  exhausted: { zh: "套餐额度已用完", en: "Plan quota used up" },
};
const PET_NOTIFY_BODY = { zh: "来自桌面伙伴的后台提醒", en: "From your desktop pet" };
/* sidecar notification 缺省值（interfaces §4 冻结默认；bhvStore 缺席时即用此表并在 caps 标注 store:false） */
const PET_NOTIFY_DEFAULTS = {
  enabled: false, whenFocused: false, completion: false,
  goal: true, waiting: true, error: true, exhausted: true,
};

/* 去重表：TTL 24h / max 2048（LRU 驱逐）。零定时器——过期判定与清扫都在 check 插入路径做。 */
function petNotifyDedupCreate(opts) {
  var o = opts || {};
  var max = typeof o.max === "number" && o.max >= 1 ? Math.floor(o.max) : PET_NOTIFY_DEDUP_MAX;
  var ttlMs = typeof o.ttlMs === "number" && o.ttlMs >= 1 ? o.ttlMs : PET_NOTIFY_DEDUP_TTL_MS;
  var nowFn = typeof o.now === "function" ? o.now : Date.now;
  var map = typeof Map === "function" ? new Map() : null;
  function trim(limit) {
    if (!map) return;
    while (map.size > limit) {
      var oldest = null;
      map.forEach(function (v, k) { if (oldest === null) oldest = k; });
      if (oldest === null) break;
      map.delete(oldest);
    }
  }
  return {
    /* true = 命中（24h 内已发过）；false = 放行并登记。 */
    check: function (key, now) {
      if (!map || typeof key !== "string" || !key) return false;
      var ts = typeof now === "number" && isFinite(now) ? now : nowFn();
      if (map.has(key)) {
        var at = map.get(key);
        if (ts - at < ttlMs) {
          map.delete(key);
          map.set(key, at);   // LRU：命中挪到最新
          return true;
        }
        map.delete(key);      // 过期放行
      }
      map.set(key, ts);
      trim(max);
      return false;
    },
    forget: function (key) {
      if (map && typeof key === "string") map.delete(key);
    },
    size: function () { return map ? map.size : 0; },
  };
}

/* 权益纪元（与渲染端 zuPetQuotaEntitlementEpoch 同款拼接；主进程独立实现，无跨端共享）：
 * subscription.validStart > plan.validStart > windows.plan.resetsAt > plan.validEnd。 */
function petNotifyQuotaEpoch(src) {
  if (!src || typeof src !== "object") return "";
  var sub = src.subscription && typeof src.subscription === "object" ? src.subscription : null;
  var plan = src.plan && typeof src.plan === "object" ? src.plan : null;
  var wins = src.windows && typeof src.windows === "object" ? src.windows : null;
  if (sub && typeof sub.validStart === "number" && isFinite(sub.validStart)) return String(sub.validStart);
  if (plan && typeof plan.validStart === "number" && isFinite(plan.validStart)) return String(plan.validStart);
  if (wins && wins.plan && typeof wins.plan.resetsAt === "number" && isFinite(wins.plan.resetsAt)) return String(wins.plan.resetsAt);
  if (plan && typeof plan.validEnd === "number" && isFinite(plan.validEnd)) return String(plan.validEnd);
  return "";
}

/* 服务实例。ctx = { deps:{windowActivity,Notification,runPython,zusagePy,dbFile,quotaView,
 * focusTrustedWindow,lang,now,enabledPetKeys?}, bhvStore?, push?, log? }（§4.1 契约；
 * bhvStore 缺席 = 冻结默认开关 + 无睡眠信息 + caps.store:false）。 */
function petNotifyCreate(ctx) {
  var deps = (ctx && typeof ctx === "object" && ctx.deps && typeof ctx.deps === "object") ? ctx.deps : {};
  var push = ctx && typeof ctx.push === "function" ? ctx.push : null;
  var log = ctx && typeof ctx.log === "function" ? ctx.log : function () { };
  var st = {
    disposed: false, gen: 0, inFlight: false,
    turnRowid: 0, goalTs: 0,
    focusHintAt: 0,          // 聚焦期发生过 DB 事件的时刻：期间的终态在下次查询按时间丢弃
    lastQueryAt: 0,
    goalStatus: {},          // sid -> {status, timeUpdated}（上次见到的 goal 状态）
    waiting: null,           // renderer 上报的在途 waiting {key, at}
    resolvedKeys: [],        // resolved 记录（有界；防 resolved 后立刻重复 open 的旧帧）
    dedup: petNotifyDedupCreate({
      max: PET_NOTIFY_DEDUP_MAX, ttlMs: PET_NOTIFY_DEDUP_TTL_MS,
      now: typeof deps.now === "function" ? deps.now : Date.now,
    }),
    unsupported: "",         // pet-events 报 unsupported（schema 漂移）后停用 DB 观察器
  };

  function nowMs() { try { return typeof deps.now === "function" ? deps.now() : Date.now(); } catch (e) { return 0; } }

  /* ---------- 行为配置（G 的 sidecar store）与睡眠 ---------- */

  function storeGet() {
    try {
      if (typeof ctx.bhvStore !== "undefined" && ctx.bhvStore && typeof ctx.bhvStore.get === "function") {
        var snap = ctx.bhvStore.get();
        if (snap && typeof snap === "object") return snap;
      }
    } catch (e) { }
    return null;
  }

  function notifCfg() {
    var snap = storeGet();
    var doc = snap && snap.doc && typeof snap.doc === "object" ? snap.doc : null;
    var n = doc && doc.notification && typeof doc.notification === "object" ? doc.notification : null;
    var out = {};
    for (var k in PET_NOTIFY_DEFAULTS) {
      if (!Object.prototype.hasOwnProperty.call(PET_NOTIFY_DEFAULTS, k)) continue;
      out[k] = n && typeof n[k] === "boolean" ? n[k] : PET_NOTIFY_DEFAULTS[k];
    }
    return out;
  }

  function sleepMap() {
    var snap = storeGet();
    var s = snap && snap.sleep && typeof snap.sleep === "object" && !Array.isArray(snap.sleep) ? snap.sleep : null;
    return s;
  }

  /* 全部已启用宠物睡 → true；sleep 表空 = 重启默认全醒 → false（缺席不猜睡）。 */
  function allAsleep() {
    var s = sleepMap();
    var any = false;
    for (var k in s) {
      if (!Object.prototype.hasOwnProperty.call(s, k)) continue;
      any = true;
      var e = s[k];
      var state = e && typeof e === "object" ? e.state : null;
      if (state !== "asleep") return false;
    }
    return any;
  }

  /* 全下场（无启用宠物）→ true；deps 未提供 enabledPetKeys 时无法判定 → false（不静音）。 */
  function rosterEmpty() {
    try {
      if (typeof deps.enabledPetKeys === "function") {
        var keys = deps.enabledPetKeys();
        return Array.isArray(keys) && keys.length === 0;
      }
    } catch (e) { }
    return false;
  }

  /* ---------- 能力面 ---------- */

  function notifSupported() {
    try {
      return !!(deps.Notification && typeof deps.Notification.isSupported === "function" && deps.Notification.isSupported());
    } catch (e) { return false; }
  }
  function hasWindowActivity() { return typeof deps.windowActivity === "function"; }
  function supportedFlag() { return notifSupported() && hasWindowActivity(); }
  function permissionOf() { return notifSupported() ? "granted" : "unsupported"; }
  function eventSourceOf() { return hasWindowActivity() && !st.unsupported ? "db-observer" : "none"; }
  function caps() {
    var ok = supportedFlag();
    var c = {
      supported: ok,
      permission: permissionOf(),
      eventSource: eventSourceOf(),
      store: storeGet() !== null,
    };
    if (!ok) c.reason = "restart-required";
    return c;
  }

  /* ---------- 通知出口 ---------- */

  function lang() {
    try { return typeof deps.lang === "function" && deps.lang() === "en" ? "en" : "zh"; } catch (e) { return "zh"; }
  }

  function broadcast(type, category, reason) {
    if (!push) return;
    var ev = { type: type, category: category };
    if (reason) ev.reason = reason;
    try { push(null, { protocol: PET_NOTIFY_PROTOCOL, kind: "notify", event: ev, at: nowMs() }); } catch (e) { }
  }

  /* 创建并 .show()。返回 true = show() 未抛错（≠ OS 送达）；false = 失败（不重试）。
   * textKey 与 frame category 解耦：goal 失败播 error 类别但用独立标题「任务失败」。 */
  function showNow(textKey) {
    var texts = PET_NOTIFY_TEXTS[textKey] || PET_NOTIFY_TEXTS.completion;
    if (!notifSupported() || typeof deps.Notification !== "function") return false;
    var n = null;
    try {
      n = new deps.Notification({ title: texts[lang()], body: PET_NOTIFY_BODY[lang()] });
    } catch (e) {
      log("pet notify create failed:", e && e.message);
      return false;
    }
    try {
      if (typeof n.on === "function") {
        n.on("click", function () {
          /* 只恢复可信窗口：无可信会话导航接口，不跳转（interfaces §8）。 */
          try { if (typeof deps.focusTrustedWindow === "function") deps.focusTrustedWindow(); } catch (e2) { }
        });
      }
    } catch (e) { }
    try {
      n.show();
      return true;
    } catch (e) {
      log("pet notify show failed:", e && e.message);
      return false;
    }
  }

  /* 统一出口：类别开关 → 睡眠/全下场抑制 → 去重 → show → 广播 notify 帧。 */
  function emit(category, dedupKey, textKey) {
    if (st.disposed || typeof dedupKey !== "string" || !dedupKey) return;
    var cfg = notifCfg();
    var on = category === "goal" ? cfg.goal : category === "waiting" ? cfg.waiting :
      category === "error" ? cfg.error : category === "exhausted" ? cfg.exhausted : cfg.completion;
    if (!cfg.enabled || !on) return;
    var suppress = allAsleep() ? "sleeping" : (rosterEmpty() ? "empty" : "");
    if (suppress) { broadcast("suppressed", category, suppress); return; }
    if (st.dedup.check(dedupKey, nowMs())) { broadcast("suppressed", category, "duplicate"); return; }
    if (showNow(textKey || category)) broadcast("shown", category, "");
    else broadcast("failed", category, "show-failed");
  }

  /* ---------- 额度耗尽（事件源③） ---------- */

  function checkQuotaExhausted(cfg) {
    if (!cfg.exhausted || typeof deps.quotaView !== "function") return;
    var view = null;
    try { view = deps.quotaView(); } catch (e) { return; }
    if (!view || typeof view !== "object" || !view.sources || typeof view.sources !== "object") return;
    for (var sid in view.sources) {
      if (!Object.prototype.hasOwnProperty.call(view.sources, sid)) continue;
      var src = view.sources[sid];
      if (!src || typeof src !== "object") continue;
      var wins = src.windows && typeof src.windows === "object" && !Array.isArray(src.windows) ? src.windows : null;
      if (!wins) continue;
      var epoch = petNotifyQuotaEpoch(src);
      for (var wk in wins) {
        if (!Object.prototype.hasOwnProperty.call(wins, wk)) continue;
        var w = wins[wk];
        var pct = w && typeof w === "object" && typeof w.percent === "number" && isFinite(w.percent) ? w.percent : NaN;
        if (!(pct >= 100)) continue;   // 窗口已用% 到 100（每窗口纪元一次）
        emit("exhausted", "quota:" + sid + ":" + wk + ":" + epoch + ":exhausted");
      }
    }
  }

  /* ---------- DB 观察器（事件源①） ---------- */

  function trimGoalSids() {
    var keys = Object.keys(st.goalStatus);
    if (keys.length <= PET_NOTIFY_GOAL_SIDS_MAX) return;
    for (var i = 0; i < keys.length - PET_NOTIFY_GOAL_SIDS_MAX; i++) delete st.goalStatus[keys[i]];
  }

  function absorb(data, queryAt) {
    var cfg = notifCfg();   // 查询期间配置可能变化：以通知时点的开关为准
    var goals = data && Array.isArray(data.goals) ? data.goals : [];
    var turns = data && Array.isArray(data.turns) ? data.turns : [];
    var activeGoal = {};
    var newGoalTs = st.goalTs;
    for (var g = 0; g < goals.length; g++) {
      var gr = goals[g];
      if (!gr || typeof gr !== "object") continue;
      var sid = typeof gr.session_id === "string" ? gr.session_id : "";
      var status = typeof gr.status === "string" ? gr.status : "";
      var ts = typeof gr.time_updated === "number" && isFinite(gr.time_updated) && gr.time_updated > 0 ? gr.time_updated : 0;
      if (!sid || !status || !ts) continue;
      if (ts > newGoalTs) newGoalTs = ts;
      if (status === "active" || status === "verifying") activeGoal[sid] = true;
      var prev = st.goalStatus[sid];
      var prevStatus = prev ? prev.status : "";
      st.goalStatus[sid] = { status: status, timeUpdated: ts };
      if (prev && prevStatus === status) continue;        // 同状态重放不重发
      if (ts <= st.focusHintAt) continue;                 // 聚焦期发生：只记录不补发
      /* DB session_target.status 实际只有 active/paused/budget_limited/complete（CHECK 约束，
       * audit-host-signals 口径）：complete→verified 发 goal 庆祝；budget_limited→paused 只记录
       * 不通知（额度暂停不是任务失败，额度耗尽另有 exhausted 类别经 quotaView 发声）——旧
       * 「verified/failed」过滤在 DB CHECK 下永不成立（smart-pet-quota-notify.md（git 历史） §口径修正，
       * P7/X11 不继承死分支）；其余（active/paused/未知值）一律只记录不通知。 */
      if (status === "complete") emit("goal", sid + ":goal:verified:" + ts);
    }
    st.goalTs = newGoalTs;
    trimGoalSids();
    var newRowid = st.turnRowid;
    for (var i = 0; i < turns.length; i++) {
      var r = turns[i];
      if (!r || typeof r !== "object") continue;
      var rowid = typeof r.rowid === "number" && isFinite(r.rowid) ? r.rowid : 0;
      if (rowid > newRowid) newRowid = rowid;
      var sid2 = typeof r.session_id === "string" ? r.session_id : "";
      var tid = typeof r.turn_id === "string" ? r.turn_id : "";
      var status2 = typeof r.status === "string" ? r.status : "";
      if (!sid2 || !tid) continue;                        // 缺身份不通知（水位照推进，§02 缺 ID 不发）
      if (status2 === "cancelled") continue;              // 取消不通知
      var finishedAt = typeof r.completed_at === "number" && isFinite(r.completed_at) && r.completed_at > 0
        ? r.completed_at
        : (typeof r.started_at === "number" && isFinite(r.started_at) && r.started_at > 0 ? r.started_at : 0);
      if (finishedAt && finishedAt <= st.focusHintAt) continue;   // 聚焦期终态不补发（清醒后不补旧通知）
      if (status2 === "completed") {
        if (activeGoal[sid2]) continue;                   // R01：goal 会话中间轮一律不发 completion
        emit("completion", sid2 + ":" + tid + ":completion");
      } else if (status2 === "error") {
        emit("error", sid2 + ":" + tid + ":error");
      }
    }
    st.turnRowid = newRowid;
    /* waiting 在途：失焦后补弹（聚焦期间 report 的保持在途）。先 check 登记、命中即弃；
     * 未命中 forget 后交 emit 统一出口（emit 内部还会查一次，避免这里双登记吃掉通知）。 */
    if (st.waiting && st.waiting.key) {
      var dup = st.dedup.check(st.waiting.key, nowMs());
      if (!dup) {
        st.dedup.forget(st.waiting.key);
        emit("waiting", st.waiting.key);
      }
      st.waiting = null;
    }
    checkQuotaExhausted(cfg);
  }

  function onDbEvent() {
    if (st.disposed) return null;
    var cfg = notifCfg();
    if (!cfg.enabled) return null;                 // 总开关 off：零工作（默认 off）
    if (!hasWindowActivity()) return null;
    var activity = "";
    try { activity = deps.windowActivity(); } catch (e) { return null; }
    var now = nowMs();
    if (activity === "focused") { st.focusHintAt = now; return null; }   // 聚焦只推进水位（时间化）不查询
    if (st.inFlight) return null;                  // 单飞
    if (st.lastQueryAt && now - st.lastQueryAt < PET_NOTIFY_QUERY_MIN_MS) return null;   // 节流 ≥2s
    if (st.unsupported) return null;               // schema 漂移后停用
    var zusagePy = typeof deps.zusagePy === "string" ? deps.zusagePy : "";
    var dbFile = typeof deps.dbFile === "function" ? deps.dbFile() : "";
    if (!zusagePy || !dbFile || typeof deps.runPython !== "function") { st.unsupported = "deps-missing"; return null; }
    st.inFlight = true;
    st.lastQueryAt = now;
    var gen = ++st.gen;
    var args = [zusagePy, "pet-events", "--db", String(dbFile),
      "--since-turn-rowid", String(st.turnRowid), "--since-target-ts", String(st.goalTs)];
    var p;
    try { p = deps.runPython(args, PET_NOTIFY_QUERY_TIMEOUT_MS); } catch (e) {
      st.inFlight = false;
      log("pet notify spawn failed:", e && e.message);
      return null;
    }
    /* 返回链永不 reject（spawn 失败已在 reject 分支吸收）：调用方 await 本返回值即可与
     * absorb 完成同步，且不会有 unhandled rejection。 */
    var settled = Promise.resolve(p).then(function (out) {
      if (gen !== st.gen || st.disposed) return;   // dispose/换代：迟到回执丢弃
      st.inFlight = false;
      if (typeof out !== "string" || !out) return; // 失败静默保留水位（下次重查）
      var data = null;
      try { data = JSON.parse(out); } catch (e) { return; }
      if (!data || typeof data !== "object") return;
      if (data.unsupported) { st.unsupported = String(data.unsupported); return; }
      absorb(data, now);
    }, function () {
      if (gen !== st.gen || st.disposed) return;
      st.inFlight = false;
    });
    return settled;
  }

  /* ---------- 协议动作 ---------- */

  function handle(action, req, wc, reply) {
    var respond = typeof reply === "function" ? reply : function () { };
    if (!req || typeof req !== "object") { respond({ ok: false, error: "invalid" }); return; }
    var allowed = Object.prototype.hasOwnProperty.call(PET_NOTIFY_REQ_KEYS, action) ? PET_NOTIFY_REQ_KEYS[action] : null;
    if (!allowed) { respond({ ok: false, kind: "unsupported", error: "unsupported" }); return; }
    var keys = Object.keys(req);
    for (var i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) { respond({ ok: false, error: "invalid" }); return; }
    }
    if (st.disposed) { respond({ ok: false, error: "unsupported" }); return; }
    if (action === "pet-lib-notify-status") {
      var c = caps();
      var cfg = notifCfg();
      var out = {
        ok: true, protocol: PET_NOTIFY_PROTOCOL,
        supported: c.supported, permission: c.permission,
        source: { turn: cfg.completion, goal: cfg.goal, waiting: cfg.waiting },
        eventSource: c.eventSource, store: c.store,
      };
      if (c.reason) out.reason = c.reason;
      respond(out);
      return;
    }
    if (action === "pet-lib-notify-test") {
      /* 测试通知是用户显式点击：直发、绕过总开关与焦点门、不进去重表、不广播帧。 */
      if (!supportedFlag()) { respond({ ok: false, error: "unsupported" }); return; }
      var cat = req.category;
      if (cat !== "goal" && cat !== "waiting" && cat !== "error" && cat !== "exhausted") {
        respond({ ok: false, error: "invalid" });
        return;
      }
      if (showNow(cat)) respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL, shown: true, supported: true });
      else respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL, shown: false, supported: true, reason: "show-failed" });
      return;
    }
    /* pet-lib-notify-report */
    var sid = req.sessionId;
    var tid = req.turnId;
    var state = req.state;
    if (typeof sid !== "string" || !sid || typeof tid !== "string" || !tid ||
        (state !== "open" && state !== "resolved")) {
      respond({ ok: false, error: "invalid" });
      return;
    }
    var key = sid + ":" + tid + ":waiting";
    if (state === "open") {
      st.waiting = { key: key, at: nowMs() };
      onDbEvent();   // 失焦即弹；聚焦则保持在途（失焦后的 onDbEvent 补弹）
    } else {
      st.waiting = null;
      st.dedup.forget(key);   // resolved 后允许再次 open
      st.resolvedKeys.push(key);
      if (st.resolvedKeys.length > PET_NOTIFY_MAX_WAIT_RESOLVED) st.resolvedKeys.shift();
    }
    respond({ ok: true, protocol: PET_NOTIFY_PROTOCOL });
  }

  function dispose() {
    st.disposed = true;
    st.gen++;                 // 迟到的 runPython 回执按代数丢弃
    st.inFlight = false;
    st.waiting = null;
    st.goalStatus = {};
    st.resolvedKeys.length = 0;
    st.dedup = petNotifyDedupCreate({
      max: PET_NOTIFY_DEDUP_MAX, ttlMs: PET_NOTIFY_DEDUP_TTL_MS,
      now: typeof deps.now === "function" ? deps.now : Date.now,
    });
  }

  return {
    handle: handle,
    onDbEvent: onDbEvent,
    dispose: dispose,
    caps: caps,
    /* PC4 只读镜像：goal 终态最新值（absorb 表，trimGoalSids 有界）。协调器的 pc4NotifySource
     * 复核链消费（complete→verified 映射在 10-companion-coordinator，audit-host-signals 口径）。 */
    goalStatusOf: function (sid) {
      var g = sid && st.goalStatus ? st.goalStatus[sid] : null;
      return g ? { status: g.status, timeUpdated: g.timeUpdated } : null;
    },
  };
}
/* ---------------------------------------------------------------------------
 * ZCode Pet 4.0 Beta · 天气服务（D4 04-weather-environment（PC4 Beta 工作包文档，未入库），PC4 Beta 重建）
 *
 * 仅城市选择（旧 IP 定位、ipwho.is 端点、IP 同意字段与 IP 缓存全部删除）。只与两个白名单
 * 端点通信（HTTPS GET 固定路径+固定参数）：
 *   https://geocoding-api.open-meteo.com/v1/search   （地名候选，≤10 条）
 *   https://api.open-meteo.com/v1/forecast           （当前天气，缓存 1h）
 * 安全网络骨架沿用 03-fetch 的 petFetchBounded（HTTPS 强制 / host+路径白名单 / DNS 防重绑定 /
 * 非预期 redirect 逐跳重验 / 256KiB 体积上限 / 10s 总时限 / AbortController 取消）。
 *
 * 注入式工厂 pc4CreateWeatherService(deps)：deps={now,https,log,root}（可测试性第一，缺省
 * 真实实现；root 暂无落盘需求，仅保留；另注 setTimeout/clearTimeout 供定时器打桩）。测试注入
 * 假 https/假钟即零联网。应用级单例 pc4WeatherService 在本分片末尾创建（创建期零定时器零网络
 * 零文件 I/O）；10-companion-coordinator 以 typeof 探测 pc4WeatherService 后委托，action 名
 * 不带 pc4- 前缀（weather-get|weather-search|weather-select|weather-refresh|weather-cancel，
 * P1 冻结接缝）。handle(action, req, wc) → Promise<result>（回调式 reply 已废除，wc 仅留接缝
 * 兼容）。
 *
 * 授权语义（D4）：req.consent !== true 一律零网络（含预览/聊天/启动/配置回填）；显式
 * req.consent === false 视为撤权：bump placeEpoch、中止在途、清快照/缓存/候选、停自动刷新。
 * 单一城市：select 只认本会话 search 返回的 placeId（候选注册表精确匹配，不按城市名偷换
 * 同名地点）；select/清空/撤权 bump placeEpoch，先清旧快照、取消在途，旧回包即使成功也按
 * 代际丢弃（不采用 newest-any-city）。天气缓存键 = placeId + epoch，1h（now<expiresAt 才
 * 新鲜）；地名缓存 ≤7d（LRU 有界）；失败退避 60s/5m/15m/30m→cap 1h（按端点+placeId）；
 * 全应用单飞（同地同 epoch 合并在途）；手动刷新同走缓存/退避。自动刷新只在 城市已选+
 * consent+auto+应用可见 时由唯一的应用级 deadline 定时器驱动（停用/全窗隐藏/休眠取消，
 * 恢复至多一次合格刷新，无补发风暴）。
 *
 * 快照严格有限数校验：null/undefined 不转 0，缺值不推断；坐标只在主进程内存（候选注册表
 * 与 forecast URL 拼接），给渲染端的 view/candidates 永不含 latitude/longitude。主进程重启
 * 后的恢复：weather-get 带入 store rendererView 的已选身份（placeId，坐标已被剥除），按
 * placeId 在重新 search 的候选里精确认领，认领不到即失败，绝不按城市名换地点。七类 FX 映射
 * 逐字镜像 contracts/semantic-registry.json 的 weatherPriority（数组顺序=优先级）。许可归属
 * 常量 PC4_WEATHER_ATTRIBUTION 供 UI 常驻展示。日志不含坐标/城市外正文。
 * ------------------------------------------------------------------------- */

const PC4_WEATHER_PROTOCOL = 2;
const PC4_WEATHER_LIMIT_BYTES = 256 * 1024;
const PC4_WEATHER_TOTAL_MS = 10000;
const PC4_WEATHER_SNAP_TTL_MS = 3600 * 1000;              // 天气缓存 1h（now < expiresAt 才新鲜）
const PC4_WEATHER_GEO_TTL_MS = 7 * 24 * 3600 * 1000;      // 地名缓存 ≤7d
const PC4_WEATHER_OBS_MAX_AGE_MS = 7 * 24 * 3600 * 1000;  // observedAt 合理性窗口（±7d）
const PC4_WEATHER_GEO_CACHE_MAX = 32;
const PC4_WEATHER_WX_CACHE_MAX = 8;
const PC4_WEATHER_CANDIDATES_MAX = 10;
const PC4_WEATHER_REGISTRY_MAX = 64;                      // 本会话候选注册表（含坐标，私有）
const PC4_WEATHER_TASKS_MAX = 2;
const PC4_WEATHER_AUTO_FIRST_MS = 5000;                   // 有选中城市但无新鲜快照时的自动刷新时延
const PC4_WEATHER_QUERY_MAX_CP = 80;
const PC4_WEATHER_BACKOFF_STEPS_MS = [60000, 300000, 900000, 1800000];
const PC4_WEATHER_BACKOFF_CAP_MS = 3600000;

const PC4_WEATHER_ATTRIBUTION = { text: "Weather data by Open-Meteo.com", url: "https://open-meteo.com/" };

const PC4_WEATHER_GEO_ROUTE = { hosts: ["geocoding-api.open-meteo.com"], pathRe: /^\/v1\/search$/ };
const PC4_WEATHER_FORECAST_ROUTE = { hosts: ["api.open-meteo.com"], pathRe: /^\/v1\/forecast$/ };
const PC4_WEATHER_GEO_URL = "https://geocoding-api.open-meteo.com/v1/search?name=";
const PC4_WEATHER_FORECAST_URL = "https://api.open-meteo.com/v1/forecast?latitude=";
const PC4_WEATHER_FORECAST_QUERY = "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&temperature_unit=celsius&wind_speed_unit=kmh&timezone=auto";

const PC4_WEATHER_REQ_KEYS = {
  "weather-get": ["action", "requestId", "consent", "city"],
  "weather-search": ["action", "requestId", "consent", "query"],
  "weather-select": ["action", "requestId", "consent", "placeId"],
  "weather-refresh": ["action", "requestId", "consent", "mode", "auto", "visible"],
  "weather-cancel": ["action", "requestId", "consent"],
};
const PC4_WEATHER_ACTIONS = ["weather-get", "weather-search", "weather-select", "weather-refresh", "weather-cancel"];

/* 七类 FX（contracts/semantic-registry.json weatherPriority 逐字镜像；数组顺序=优先级，
 * heat/wind 无高优先级：仅当前面各类都不命中且字段为有效有限数时才判定）。 */
const PC4_WEATHER_FX_CLASSES = [
  { id: "thunder", codes: [95, 96, 99] },
  { id: "snow", codes: [71, 73, 75, 77, 85, 86] },
  { id: "rain", codes: [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82] },
  { id: "frost", codes: [48] },
  { id: "fog", codes: [45] },
  { id: "heat", codes: [], minTempC: 35 },
  { id: "wind", codes: [], minWindKph: 40 },
];

/* ---------- 纯函数 ---------- */

function pc4WeatherFail(code, extra) {
  const e = petErr(code, code);
  if (extra && typeof extra === "object") {
    const ks = Object.keys(extra);
    for (let i = 0; i < ks.length; i++) e[ks[i]] = extra[ks[i]];
  }
  return e;
}

function pc4WeatherNumIn(v, lo, hi) {
  if (typeof v !== "number" || !isFinite(v) || v < lo || v > hi) return null;
  return v;
}

/* 城市名归一（与渲染端 zuPetEnvNormCity 同规则）：小写、去空白、去一个「市/县/区/旗」后缀
 * （去后不足 2 码点则保留原名）。只作缓存键/查询归一，不作地点身份（身份=placeId）。 */
function pc4WeatherNormCity(s) {
  let t = String(s || "").trim().toLowerCase().replace(/\s+/g, "");
  const stripped = t.replace(/(市|县|区|旗)$/, "");
  if (stripped.length >= 2) t = stripped;
  return t;
}

function pc4WeatherPlaceLabel(name, admin1, country) {
  const parts = [];
  if (typeof name === "string" && name) parts.push(name);
  if (typeof admin1 === "string" && admin1) parts.push(admin1);
  if (typeof country === "string" && country) parts.push(country);
  return parts.join(" · ");
}

/* Open-Meteo geocoding 响应 → 校验后的候选（含坐标，私有；≤10 条）。缺 id/名字/坐标的剔除：
 * placeId 必须来自服务端稳定 id，不合成——身份不合成才能保证 select 不被同名偷换。 */
function pc4WeatherCandidatesFromGeo(json) {
  const raw = json && typeof json === "object" && Array.isArray(json.results) ? json.results : [];
  const out = [];
  for (let i = 0; i < raw.length && out.length < PC4_WEATHER_CANDIDATES_MAX; i++) {
    const r = raw[i];
    if (!r || typeof r !== "object") continue;
    if (!Number.isInteger(r.id) || r.id <= 0) continue;
    const name = typeof r.name === "string" && r.name.trim() ? r.name.trim() : null;
    const lat = pc4WeatherNumIn(r.latitude, -90, 90);
    const lon = pc4WeatherNumIn(r.longitude, -180, 180);
    if (!name || lat === null || lon === null) continue;
    const admin1 = typeof r.admin1 === "string" && r.admin1 ? r.admin1 : null;
    const country = typeof r.country === "string" ? r.country : null;
    const cc = typeof r.country_code === "string" ? r.country_code.toUpperCase() : null;
    out.push({
      placeId: String(r.id),
      name: name,
      admin1: admin1,
      country: country,
      countryCode: cc,
      label: pc4WeatherPlaceLabel(name, admin1, country),
      latitude: lat,
      longitude: lon,
    });
  }
  return out;
}

/* 候选 → 渲染端形状：剥坐标（坐标只在主进程内存+持久化私有）。 */
function pc4WeatherCandidateView(c) {
  return {
    placeId: c.placeId,
    name: c.name,
    admin1: c.admin1,
    country: c.country,
    countryCode: c.countryCode,
    label: c.label,
  };
}

/* Open-Meteo forecast → 快照（严格校验；缺字段=null 不转 0；current 整块缺失=null）。
 * observedAt 须可解析且与抓取时刻相差 ≤7d（「合理」），否则按缺失。 */
function pc4WeatherSnapshotFromForecast(json, place, placeEpoch, fetchedAt) {
  const o = json && typeof json === "object" && !Array.isArray(json) ? json : null;
  const cur = o && o.current && typeof o.current === "object" && !Array.isArray(o.current) ? o.current : null;
  if (!cur) return null;
  const wc = typeof cur.weather_code === "number" && Number.isInteger(cur.weather_code) &&
    cur.weather_code >= 0 && cur.weather_code <= 99 ? cur.weather_code : null;
  let oa = null;
  if (typeof cur.time === "string" && cur.time) {
    const t = Date.parse(cur.time);
    if (!isNaN(t) && Math.abs(fetchedAt - t) <= PC4_WEATHER_OBS_MAX_AGE_MS) oa = cur.time;
  }
  return {
    placeId: place.placeId,
    label: place.label,
    city: place.city,
    admin1: place.admin1,
    country: typeof place.country === "string" ? place.country : null,
    countryCode: place.countryCode,
    weatherCode: wc,
    temperatureC: pc4WeatherNumIn(cur.temperature_2m, -90, 60),
    apparentC: pc4WeatherNumIn(cur.apparent_temperature, -90, 60),
    windKph: pc4WeatherNumIn(cur.wind_speed_10m, 0, 500),
    humidityPercent: pc4WeatherNumIn(cur.relative_humidity_2m, 0, 100),
    observedAt: oa,
    fetchedAt: fetchedAt,
    expiresAt: fetchedAt + PC4_WEATHER_SNAP_TTL_MS,
    stale: false,
    timezone: typeof o.timezone === "string" && o.timezone ? o.timezone : null,
    placeEpoch: placeEpoch,
  };
}

/* 七类判定（只按 PC4_WEATHER_FX_CLASSES 表；缺值不推断，其余代码→null 氛围类）。 */
function pc4WeatherFxCategory(snap) {
  if (!snap || typeof snap !== "object") return null;
  const code = typeof snap.weatherCode === "number" && Number.isInteger(snap.weatherCode) &&
    snap.weatherCode >= 0 && snap.weatherCode <= 99 ? snap.weatherCode : null;
  for (let i = 0; i < PC4_WEATHER_FX_CLASSES.length; i++) {
    const c = PC4_WEATHER_FX_CLASSES[i];
    if (c.codes.length) {
      if (code !== null && c.codes.indexOf(code) >= 0) return c.id;
    } else if (c.id === "heat") {
      const t = typeof snap.temperatureC === "number" && isFinite(snap.temperatureC) ? snap.temperatureC : null;
      const a = typeof snap.apparentC === "number" && isFinite(snap.apparentC) ? snap.apparentC : null;
      if ((t !== null && t >= c.minTempC) || (a !== null && a >= c.minTempC)) return c.id;
    } else if (c.id === "wind") {
      const w = typeof snap.windKph === "number" && isFinite(snap.windKph) ? snap.windKph : null;
      if (w !== null && w >= c.minWindKph) return c.id;
    }
  }
  return null;
}

/* 传输层错误归类（复用 petErr code 集）：
 * cancelled/timeout/rate_limited 原样；429 → rate_limited；http_error/白名单外/重定向拒绝/
 * 超限/坏 JSON → unavailable；其余 → network。cancelled 与确定性 not_found 不进退避。 */
function pc4WeatherClassify(e) {
  const code = e && typeof e.code === "string" ? e.code : "";
  if (code === "cancelled") return { error: "cancelled" };
  if (code === "timeout") return { error: "timeout" };
  if (code === "busy") return { error: "busy" };
  if (code === "rate_limited") return { error: "rate_limited" };
  if (code === "http_error" && e && e.httpStatus === 429) return { error: "rate_limited" };
  if (code === "http_error" || code === "unsupported_host" || code === "unsafe_url" ||
    code === "redirect_rejected" || code === "too_large" || code === "bad_json") {
    return { error: "unavailable" };
  }
  return { error: "network" };
}

function pc4WeatherGeoUrl(query) {
  return PC4_WEATHER_GEO_URL + encodeURIComponent(query) + "&count=" + PC4_WEATHER_CANDIDATES_MAX + "&language=zh&format=json";
}

function pc4WeatherForecastUrl(lat, lon) {
  return PC4_WEATHER_FORECAST_URL + encodeURIComponent(Number(lat.toFixed(4))) +
    "&longitude=" + encodeURIComponent(Number(lon.toFixed(4))) + PC4_WEATHER_FORECAST_QUERY;
}

/* 缺省传输：petFetchBounded（03-fetch）。route 白名单在此传入，URL 一律由本服务按模板拼装。 */
function pc4WeatherDefaultHttps(url, opts) {
  return petFetchBounded(url, {
    route: opts && opts.route,
    limitBytes: PC4_WEATHER_LIMIT_BYTES,
    totalMs: PC4_WEATHER_TOTAL_MS,
    signal: opts && opts.signal,
  });
}

/* ---------- 服务实例 ---------- */

function pc4CreateWeatherService(deps) {
  const d = deps || {};
  const now = typeof d.now === "function" ? d.now : Date.now;
  const log = typeof d.log === "function" ? d.log : function () { };
  const httpsFetch = typeof d.https === "function" ? d.https : pc4WeatherDefaultHttps;
  const root = typeof d.root === "string" && d.root ? d.root : null;   // 保留：当前无落盘需求
  let persistCityFn = typeof d.persistCity === "function" ? d.persistCity : null;   // 城市落盘钩子（06 接线注入 store 特权写；可后置 setPersistCity）
  const setTimer = typeof d.setTimeout === "function" ? d.setTimeout : function (fn, ms) {
    const t = setTimeout(fn, ms);
    if (t && typeof t.unref === "function") t.unref();
    return t;
  };
  const clearTimer = typeof d.clearTimeout === "function" ? d.clearTimeout : function (t) { clearTimeout(t); };

  let seq = 0;
  let epoch = 0;                 // placeEpoch：select/清空/撤权 bump；快照带此戳，渲染端比对
  let authorized = false;        // 上一次收到的授权态（显式 false 触发撤权清理）
  let selected = null;           // {placeId,city,admin1,country,countryCode,label,latitude,longitude}
  let autoOn = false;            // 配置 refreshMode === "auto"
  let autoVisible = false;       // 应用可见（全窗隐藏/休眠时 false）
  let armed = false;             // 自动刷新武装（唯一 deadline 定时器的驱动条件）
  let timer = null;
  let dueAt = null;

  const geoCache = new Map();    // normQuery → { candidates(含坐标), at }，TTL 7d，LRU
  const weatherCache = new Map();// placeId|epoch → { snapshot, at }，LRU；新鲜度看 expiresAt
  const registry = new Map();    // placeId → 候选（本会话 search 结果，含坐标，私有）
  const backoff = new Map();     // "geo:<q>" | "wx:<placeId>" → { stage, until }
  const inflight = new Map();    // key → { promise, controller, epoch }

  /* ---------- 基础设施 ---------- */

  function cachePut(map, key, value, max) {
    map.set(key, value);
    while (map.size > max) {
      let oldest = null;
      map.forEach(function (v, k) { if (!oldest || v.at < oldest.v.at) oldest = { k: k, v: v }; });
      if (oldest) map.delete(oldest.k); else break;
    }
  }

  function abortAll() {
    inflight.forEach(function (t) { try { t.controller.abort(); } catch (e) { } });
    inflight.clear();
  }

  /* 全应用单飞：同 key 合并在途；任务捕获启动时代际（随 fn 第二参传入），旧代际回包在
   * 任务体内按代际丢弃。 */
  function runTask(key, fn) {
    const ex = inflight.get(key);
    if (ex) return ex.promise;
    if (inflight.size >= PC4_WEATHER_TASKS_MAX) throw pc4WeatherFail("busy", { detail: "global" });
    const controller = new AbortController();
    const taskEpoch = epoch;
    const task = { controller: controller, epoch: taskEpoch, promise: null };
    const p = Promise.resolve().then(function () { return fn(controller.signal, taskEpoch); }).then(
      function (v) { if (inflight.get(key) === task) inflight.delete(key); return v; },
      function (e) { if (inflight.get(key) === task) inflight.delete(key); throw e; }
    );
    task.promise = p;
    inflight.set(key, task);
    return p;
  }

  /* JSON 有界取回：注入 https 返回 {bytes}；体积上限双保险（petFetchBounded 流式断 + 本处
   * 复核，后者保证注入替身同样受 256KiB 约束）。 */
  function jsonFetch(url, route, signal) {
    return Promise.resolve().then(function () {
      return httpsFetch(url, { route: route, signal: signal });
    }).then(function (res) {
      const bytes = res && res.bytes;
      if (!bytes || typeof bytes.length !== "number") throw pc4WeatherFail("network", "no body");
      if (bytes.length > PC4_WEATHER_LIMIT_BYTES) throw pc4WeatherFail("too_large", "body");
      let obj;
      try { obj = JSON.parse(bytes.toString("utf8")); } catch (e) { throw pc4WeatherFail("bad_json", "env"); }
      return obj;
    });
  }

  /* ---------- 退避（按端点+placeId；60s/5m/15m/30m → cap 1h） ---------- */

  function backoffCheck(key) {
    const b = backoff.get(key);
    if (!b) return null;
    const n = now();
    if (n < b.until) return { retryAfterSec: Math.max(1, Math.ceil((b.until - n) / 1000)) };
    return null;
  }

  function backoffRecord(key) {
    const b = backoff.get(key) || { stage: 0, until: 0 };
    const step = b.stage < PC4_WEATHER_BACKOFF_STEPS_MS.length
      ? PC4_WEATHER_BACKOFF_STEPS_MS[b.stage]
      : PC4_WEATHER_BACKOFF_CAP_MS;
    b.stage = Math.min(b.stage + 1, PC4_WEATHER_BACKOFF_STEPS_MS.length);
    b.until = now() + step;
    backoff.set(key, b);
    return Math.round(step / 1000);
  }

  function backoffClear(key) { backoff.delete(key); }

  /* 网络类失败才晋级退避；cancelled / not_found / invalid / busy 不进。 */
  function backoffAdvanceOn(cls, key) {
    if (cls.error === "rate_limited" || cls.error === "timeout" ||
      cls.error === "network" || cls.error === "unavailable") {
      return backoffRecord(key);
    }
    return null;
  }

  /* ---------- 状态机 ---------- */

  function stopTimer() {
    if (timer) { try { clearTimer(timer); } catch (e) { } timer = null; }
  }

  function stopAuto() {
    armed = false;
    autoOn = false;
    autoVisible = false;
    dueAt = null;
    stopTimer();
  }

  function revoke() {
    epoch++;
    stopAuto();
    selected = null;
    abortAll();
    geoCache.clear();
    weatherCache.clear();
    registry.clear();
    backoff.clear();
    log("pc4 weather: consent revoked, epoch", epoch);
  }

  /* 城市落盘钩子（特权通道由 06 接线注入 store.setWeatherCity）：selected 含坐标，渲染端 view
   * 永不含（D4）。钩子缺席（隔离测试/未接线）静默跳过；异步失败只记日志，不参与回执语义。 */
  function persistCitySafe(cityOrNull) {
    if (typeof persistCityFn !== "function") return;
    try {
      const r = persistCityFn(cityOrNull);
      if (r && typeof r.catch === "function") r.catch(function (e) { log("pc4 weather: persist city failed:", e && e.message); });
    } catch (e) { log("pc4 weather: persist city failed:", e && e.message); }
  }

  /* selected → V2 doc 城市对象（schema 恰 6 键：placeId/city/admin1/countryCode/latitude/longitude）。 */
  function pc4WeatherCityDoc() {
    return selected ? {
      placeId: selected.placeId, city: selected.city, admin1: selected.admin1,
      countryCode: selected.countryCode, latitude: selected.latitude, longitude: selected.longitude,
    } : null;
  }

  function clearCity() {
    epoch++;
    stopAuto();
    selected = null;
    abortAll();
    geoCache.clear();
    weatherCache.clear();
    registry.clear();
    backoff.clear();
    log("pc4 weather: city cleared, epoch", epoch);
  }

  /* 授权位（R1-1 修复）：显式 consent === false 触发清理并复位 authorized（撤权后能力位归零，
   * 旧实现只清数据不清位 → 撤权后缺省请求仍可联网，D4「req.consent !== true 一律零网络」被绕过）。
   * 各 action 的网络门一律按「当次 req.consent === true」判定（见 613/659/668/712 四门）。 */
  function syncAuth(req) {
    if (req.consent === false) {
      if (authorized) revoke();
      authorized = false;
    } else if (req.consent === true) {
      authorized = true;
    }
  }

  /* 自动刷新武装条件（D4）：城市已选 + consent + auto + 应用可见。 */
  function rearm() {
    stopTimer();
    armed = !!(authorized && selected && autoOn && autoVisible);
    if (!armed) { dueAt = null; return; }
    const n = now();
    const hit = weatherCache.get(selected.placeId + "|" + epoch);
    let due;
    if (hit && n < hit.snapshot.expiresAt) due = hit.snapshot.expiresAt;
    else {
      const bo = backoff.get("wx:" + selected.placeId);
      if (bo && bo.until > n) due = bo.until;
      else due = n + PC4_WEATHER_AUTO_FIRST_MS;
    }
    dueAt = due;
    timer = setTimer(function () {
      timer = null;
      autoPass();
    }, Math.max(0, due - n));
  }

  function autoPass() {
    if (!armed || !authorized || !selected) return;
    serveOrFetch(null).then(function () { rearm(); }, function () { rearm(); });
  }

  /* ---------- 结果形状 ---------- */

  function snapshotOut(raw) {
    const out = Object.assign({}, raw);
    out.stale = !(now() < raw.expiresAt);   // 过期 =「历史天气/已过期」语义，保留展示
    return out;
  }

  function okSnapshot(reqId, raw, cached) {
    return {
      ok: true,
      protocol: PC4_WEATHER_PROTOCOL,
      requestId: reqId || null,
      snapshot: snapshotOut(raw),
      cached: cached === true,
      placeEpoch: epoch,
      attribution: PC4_WEATHER_ATTRIBUTION,
    };
  }

  function errResult(reqId, code, retryAfterSec, fallbackSnap) {
    const r = {
      ok: false,
      error: code,
      requestId: reqId || null,
      placeEpoch: epoch,
      attribution: PC4_WEATHER_ATTRIBUTION,
      snapshot: fallbackSnap || null,
    };
    if (retryAfterSec != null) r.retryAfterSec = retryAfterSec;
    return r;
  }

  /* ---------- 读取与拉取（weather-get / manual refresh / 自动刷新共用） ---------- */

  /* 新鲜缓存直出（零网络）→ 退避期内拒绝（附过期旧快照）→ 单飞拉取（旧代际丢弃）。 */
  function serveOrFetch(reqId) {
    const sel = selected;
    if (!sel) {
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        snapshot: null, reason: "no_place", placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    const n = now();
    const ck = sel.placeId + "|" + epoch;
    const hit = weatherCache.get(ck);
    if (hit && n < hit.snapshot.expiresAt) return Promise.resolve(okSnapshot(reqId, hit.snapshot, true));
    const fallback = hit ? snapshotOut(hit.snapshot) : null;
    const boKey = "wx:" + sel.placeId;
    const bo = backoffCheck(boKey);
    if (bo) return Promise.resolve(errResult(reqId, "backoff", bo.retryAfterSec, fallback));
    const taskKey = "wx:" + ck;
    return runTask(taskKey, function (signal, taskEpoch) {
      return jsonFetch(pc4WeatherForecastUrl(sel.latitude, sel.longitude), PC4_WEATHER_FORECAST_ROUTE, signal)
        .then(function (json) {
          if (epoch !== taskEpoch) throw pc4WeatherFail("cancelled", "stale epoch");
          const snap = pc4WeatherSnapshotFromForecast(json, sel, taskEpoch, now());
          if (!snap) throw pc4WeatherFail("unavailable", { detail: "forecast" });
          cachePut(weatherCache, ck, { snapshot: snap, at: now() }, PC4_WEATHER_WX_CACHE_MAX);
          backoffClear(boKey);
          return snap;
        });
    }).then(function (snap) {
      return okSnapshot(reqId, snap, false);
    }, function (e) {
      const cls = pc4WeatherClassify(e);
      const retry = backoffAdvanceOn(cls, boKey);
      return errResult(reqId, cls.error, retry, fallback);
    });
  }

  /* ---------- 地名搜索 ---------- */

  function registerCandidates(cands) {
    for (let i = 0; i < cands.length; i++) registry.set(cands[i].placeId, cands[i]);
    while (registry.size > PC4_WEATHER_REGISTRY_MAX) {
      let oldest = null;
      registry.forEach(function (v, k) { if (!oldest || v.at < oldest.at) oldest = { k: k, at: v.at }; });
      if (oldest) registry.delete(oldest.k); else break;
    }
  }

  function doSearch(reqId, query) {
    const norm = pc4WeatherNormCity(query);
    const geoKey = "geo:" + norm;
    const hit = geoCache.get(norm);
    if (hit && now() - hit.at <= PC4_WEATHER_GEO_TTL_MS) {
      registerCandidates(hit.candidates);
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        query: query, candidates: hit.candidates.map(pc4WeatherCandidateView),
        cached: true, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    const bo = backoffCheck(geoKey);
    if (bo) return Promise.resolve(errResult(reqId, "backoff", bo.retryAfterSec, null));
    return runTask(geoKey, function (signal, taskEpoch) {
      return jsonFetch(pc4WeatherGeoUrl(norm), PC4_WEATHER_GEO_ROUTE, signal)
        .then(function (json) {
          if (epoch !== taskEpoch) throw pc4WeatherFail("cancelled", "stale epoch");
          const cands = pc4WeatherCandidatesFromGeo(json);
          if (!cands.length) throw pc4WeatherFail("not_found", { detail: "geocode" });
          const at = now();
          for (let i = 0; i < cands.length; i++) cands[i].at = at;
          cachePut(geoCache, norm, { candidates: cands, at: at }, PC4_WEATHER_GEO_CACHE_MAX);
          registerCandidates(cands);
          backoffClear(geoKey);
          return cands;
        });
    }).then(function (cands) {
      return {
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        query: query, candidates: cands.map(pc4WeatherCandidateView),
        cached: false, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      };
    }, function (e) {
      if (e && e.code === "not_found") return errResult(reqId, "not_found", null, null);
      const cls = pc4WeatherClassify(e);
      const retry = backoffAdvanceOn(cls, geoKey);
      return errResult(reqId, cls.error, retry, null);
    });
  }

  /* ---------- 地点采用与恢复 ---------- */

  function adoptPlace(c) {
    selected = {
      placeId: c.placeId,
      city: c.name,
      admin1: c.admin1,
      country: c.country,
      countryCode: c.countryCode,
      label: c.label,
      latitude: c.latitude,
      longitude: c.longitude,
    };
  }

  /* req.city 是 V2 store rendererView 的 environment.weather.city（坐标已被 pc4SanitizeForRenderer
   * 剥除）：{placeId, city, admin1, countryCode} | null。形状非法按无城市处理（零网络）。
   * 注册表命中（本会话搜过且同名）→ 直接恢复；否则返回待认领标记，由调用方重新 search 后按
   * placeId 精确认领（认领不到即失败，绝不按城市名偷换同名地点）。 */
  function restoreFromCity(cityObj) {
    if (!cityObj || typeof cityObj !== "object" || Array.isArray(cityObj)) return null;
    if (typeof cityObj.placeId !== "string" || !cityObj.placeId) return null;
    if (typeof cityObj.city !== "string" || !cityObj.city) return null;
    if (cityObj.admin1 != null && typeof cityObj.admin1 !== "string") return null;
    if (typeof cityObj.countryCode !== "string" || !/^[A-Z]{2}$/.test(cityObj.countryCode)) return null;
    const known = registry.get(cityObj.placeId);
    if (known && pc4WeatherNormCity(known.name) === pc4WeatherNormCity(cityObj.city)) return known;
    return { pending: cityObj };
  }

  function claimPending(pending) {
    const known = registry.get(pending.placeId);
    if (known && pc4WeatherNormCity(known.name) === pc4WeatherNormCity(pending.city)) return known;
    return null;
  }

  /* ---------- 动作 ---------- */

  function actionGet(reqId, req) {
    syncAuth(req);
    if (req.consent !== true) {   // R1-1：授权门按当次请求判定（非「曾授权过」）
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        authorized: false, snapshot: null, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    const cityReq = req.city;
    /* store 明确回 city:null（用户已清空）：同步作废服务侧选择（bump 代际，渲染端据此丢弃
     * 旧城市视觉）；破坏性清理（清缓存/候选/定时器）仍只归 weather-select(null)。 */
    if ("city" in req && cityReq === null && selected) {
      epoch++;
      selected = null;
      abortAll();
    }
    const needRestore = !selected || (cityReq && typeof cityReq === "object" && !Array.isArray(cityReq) &&
      typeof cityReq.placeId === "string" && cityReq.placeId !== selected.placeId);
    if (needRestore) {
      const rest = restoreFromCity(cityReq);
      if (!rest) {
        return Promise.resolve({
          ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
          authorized: true, snapshot: null, reason: "no_place",
          placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
        });
      }
      if (rest.pending) {
        /* 冷恢复 / 身份切换：按 placeId 重新 search 认领（带授权+已选城市的显式读取路径；
         * 缓存/退避/单飞全程生效）。认领不到 → place_gone，绝不按城市名换地点。 */
        return doSearch(reqId, rest.pending.city).then(function (res) {
          if (!res.ok) return res;
          const picked = claimPending(rest.pending);
          if (!picked) return errResult(reqId, "place_gone", null, null);
          if (selected && picked.placeId !== selected.placeId) epoch++;   // 换了地点=新代际
          adoptPlace(picked);
          persistCitySafe(pc4WeatherCityDoc());   // 冷恢复认领成功：坐标补落盘（迁移/首建后首次）
          return serveOrFetch(reqId);
        });
      }
      if (selected && rest.placeId !== selected.placeId) epoch++;
      adoptPlace(rest);
    }
    return serveOrFetch(reqId);
  }

  function actionSearch(reqId, req) {
    syncAuth(req);
    if (req.consent !== true) return Promise.resolve(errResult(reqId, "consent_required", null, null));
    if (typeof req.query !== "string") return Promise.resolve(errResult(reqId, "invalid", null, null));
    const q = req.query.trim();
    if (!q || Array.from(q).length > PC4_WEATHER_QUERY_MAX_CP) return Promise.resolve(errResult(reqId, "invalid", null, null));
    return doSearch(reqId, q);
  }

  function actionSelect(reqId, req) {
    syncAuth(req);
    if (req.consent !== true) return Promise.resolve(errResult(reqId, "consent_required", null, null));
    if (req.placeId === null) {
      clearCity();
      persistCitySafe(null);   // 清空城市真实写 null（V2 doc 同步）
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        cleared: true, snapshot: null, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    if (typeof req.placeId !== "string" || !registry.has(req.placeId)) {
      return Promise.resolve(errResult(reqId, "unknown_place", null, null));
    }
    const c = registry.get(req.placeId);
    epoch++;                       // 选择变更：先 bump 代际，旧在途/旧快照全部作废
    stopTimer();
    armed = false;
    dueAt = null;
    selected = null;
    abortAll();
    backoffClear("wx:" + c.placeId);   // 显式用户选择覆盖既有退避（下次失败从 60s 重新晋级）
    adoptPlace(c);
    persistCitySafe(pc4WeatherCityDoc());   // 选择落盘（含坐标，主进程私有）
    log("pc4 weather: selected", c.placeId, "epoch", epoch);
    return serveOrFetch(reqId).then(function (res) {
      rearm();                     // 若此前 auto+visible 仍成立，按新城市重排下次刷新
      return res;
    }, function (e) {
      rearm();
      throw e;
    });
  }

  function actionRefresh(reqId, req) {
    syncAuth(req);
    if (req.mode === "auto") {
      autoOn = req.auto === true;
      autoVisible = req.visible === true;
      rearm();
      return Promise.resolve({
        ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
        armed: armed, nextRefreshAt: armed ? dueAt : null,
        placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
      });
    }
    if (req.consent !== true) return Promise.resolve(errResult(reqId, "consent_required", null, null));
    if (!selected) return Promise.resolve(errResult(reqId, "no_place", null, null));
    return serveOrFetch(reqId);
  }

  function actionCancel(reqId, req) {
    /* R2-04：weather-cancel 同接撤权链——req.consent 显式 false 与四读动作一样走 syncAuth
     * （revoke 清数据并复位授权位），不只在途中止；consent 缺席/true 不动授权态。 */
    syncAuth(req);
    let n = 0;
    inflight.forEach(function () { n++; });
    abortAll();
    return Promise.resolve({
      ok: true, protocol: PC4_WEATHER_PROTOCOL, requestId: reqId || null,
      cancelled: n > 0, placeEpoch: epoch, attribution: PC4_WEATHER_ATTRIBUTION,
    });
  }

  function handle(action, req, wc) {
    const r = req && typeof req === "object" && !Array.isArray(req) ? req : {};
    const reqId = typeof r.requestId === "string" ? r.requestId : null;
    const allowed = PC4_WEATHER_REQ_KEYS[action];
    return Promise.resolve().then(function () {
      if (!allowed) {
        return { ok: false, error: "unsupported", requestId: reqId || null, attribution: PC4_WEATHER_ATTRIBUTION };
      }
      const keys = Object.keys(r);
      for (let i = 0; i < keys.length; i++) {
        if (allowed.indexOf(keys[i]) < 0) return errResult(reqId, "invalid", null, null);
      }
      if (action === "weather-get") return actionGet(reqId, r);
      if (action === "weather-search") return actionSearch(reqId, r);
      if (action === "weather-select") return actionSelect(reqId, r);
      if (action === "weather-refresh") return actionRefresh(reqId, r);
      return actionCancel(reqId, r);
    }).catch(function (e) {
      /* 兜底：同步抛出的 petErr（如全局任务上限 busy）按归类落码，不让异常冒泡成 unhandled。 */
      const cls = pc4WeatherClassify(e);
      return errResult(reqId, cls.error, null, null);
    });
  }

  function dispose() {
    stopAuto();
    authorized = false;
    selected = null;
    epoch = 0;
    abortAll();
    geoCache.clear();
    weatherCache.clear();
    registry.clear();
    backoff.clear();
  }

  return {
    handle: handle,
    dispose: dispose,
    caps: function () { return { supported: true, protocol: PC4_WEATHER_PROTOCOL }; },
    /* 城市落盘钩子注入（06 接线：store.setWeatherCity 特权写；传 null/非函数即摘除）。 */
    setPersistCity: function (fn) { persistCityFn = typeof fn === "function" ? fn : null; },
    attribution: PC4_WEATHER_ATTRIBUTION,
    fxCategory: pc4WeatherFxCategory,
    epoch: function () { return epoch; },
    /* 诊断视图：坐标永不出服务。 */
    selected: function () {
      return selected
        ? { placeId: selected.placeId, city: selected.city, admin1: selected.admin1, countryCode: selected.countryCode, label: selected.label }
        : null;
    },
  };
}

/* ---------- 测试/诊断内部件导出 ---------- */

const PC4_WEATHER_INTERNALS = {
  PROTOCOL: PC4_WEATHER_PROTOCOL,
  REQ_KEYS: PC4_WEATHER_REQ_KEYS,
  ACTIONS: PC4_WEATHER_ACTIONS,
  GEO_ROUTE: PC4_WEATHER_GEO_ROUTE,
  FORECAST_ROUTE: PC4_WEATHER_FORECAST_ROUTE,
  GEO_URL: PC4_WEATHER_GEO_URL,
  FORECAST_URL: PC4_WEATHER_FORECAST_URL,
  FORECAST_QUERY: PC4_WEATHER_FORECAST_QUERY,
  LIMIT_BYTES: PC4_WEATHER_LIMIT_BYTES,
  TOTAL_MS: PC4_WEATHER_TOTAL_MS,
  SNAP_TTL_MS: PC4_WEATHER_SNAP_TTL_MS,
  GEO_TTL_MS: PC4_WEATHER_GEO_TTL_MS,
  BACKOFF_STEPS_MS: PC4_WEATHER_BACKOFF_STEPS_MS,
  BACKOFF_CAP_MS: PC4_WEATHER_BACKOFF_CAP_MS,
  CANDIDATES_MAX: PC4_WEATHER_CANDIDATES_MAX,
  FX_CLASSES: PC4_WEATHER_FX_CLASSES,
  normCity: pc4WeatherNormCity,
  placeLabel: pc4WeatherPlaceLabel,
  candidatesFromGeo: pc4WeatherCandidatesFromGeo,
  candidateView: pc4WeatherCandidateView,
  snapshotFromForecast: pc4WeatherSnapshotFromForecast,
  classify: pc4WeatherClassify,
  fxCategory: pc4WeatherFxCategory,
  geoUrl: pc4WeatherGeoUrl,
  forecastUrl: pc4WeatherForecastUrl,
  defaultHttps: pc4WeatherDefaultHttps,
};

/* 应用级单例：创建期零副作用（无定时器/无网络/无文件 I/O）；coordinator 以 typeof 探测后
 * 按 action 委托（P1 冻结接缝）。 */
var pc4WeatherService = pc4CreateWeatherService({});
/* ---------------------------------------------------------------------------
 * PC4 Beta · 聊天服务（03-dialogue-topic-meme（PC4 Beta 工作包文档，未入库） §5，CONTRACT_LOCK §5，X01/X07 重写）
 *
 * 只有显式用户发送才进本服务；任何自动行为（行为核心 / 梦话 / 碎碎念）都没有 chatComplete
 * 可达路径——V1 的 reserveAuto() 与 whisper.autoAI 配置读取已整体删除，本文件不再提供任何
 * 自动预留口。两条路径：
 *   本地聊天（mode==="local" 或 model.providerId==="local" 哨兵）：零模型调用、零预算、
 *     零写盘——从唯一语料 PC4_CORPUS_DATA（16-corpus-data.cjs 生成，禁止第二份词库）取
 *     category==="chat" 条目，按意图子型（轻量关键词表 → greeting/question/cheer/night，
 *     由 subtype 承载）+ req.lang + persona 过滤、避开本轮已展示（内存环，池尽重开）、
 *     固定种子加权抽 1 条；回复 {ok, kind:"local", line:{id,text,lang,subtype}}。
 *   AI 聊天：仅 req 显式 mode!=="local" 且 providerId/modelId 过白名单
 *     （deps.puller.chatModelCandidates，即 chatModelCandidates 名单）才发起；先解析模型
 *     （失败不烧预算），再原子预留每日预算（0–500，默认 20；发起请求即计一次，取消/失败
 *     不退回，记账如实返回 {budget:{used,limit}}），再经 deps.puller.chatComplete 发请求；
 *     输出限长 req.outputLimit（64–1024）；回复净化为纯文本（硬危险形态 unsafe_reply 拒绝）；
 *     模型不可用显示真实原因（model_unavailable / unavailable），绝不隐式换模型或隐式
 *     fallback 到本地——用户可手动切本地。
 * 历史：按 petKey 隔离、只存 {role,text}（无时间/来源/usage 元数据）、内存上限 20 轮、
 *   显式 delete。用户文本只在本服务内存中存在，不落日志、不进诊断、不写盘；V1 历史文件
 *   （<root>/chat/<safePetKey>.json）若已有，只读播种一次、保持既有 0600 与路径、绝不扩大，
 *   显式 delete 时按同一路径移除。预算文件（chat-budget.json）不含用户文本，原子预留复用
 *   05-config 的 petCfgAcquireLock/petCfgReplaceFile（同一拼接作用域）。
 * 取消/迟到回包：AbortController + 代际（sends 表移除即失效）；chat-cancel / cancelByWc /
 *   sync / dispose 一律移除在途任务并 abort，迟到的 chatComplete 回包只按 cancelled 结束，
 *   不落历史、不改预算。零定时器（超时由 puller chatComplete 的逐腿超时兜底）；顶层只声明，
 *   零副作用；加载期零 I/O。
 * 接口：pc4CreateChatService(deps) 工厂，deps 注入 {now, log, puller, root, fs, corpus}；
 *   实例 pc4ChatService.handle(action, req, wc) → Promise<result>，action ∈
 *   "chat-history"|"chat-send"|"chat-cancel"|"chat-delete"|"chat-models"（不带 pc4- 前缀，
 *   10-companion-coordinator 以 typeof 探测本分片后委托）。测试可经 deps.corpus 注入语料桩，
 *   缺省回共享作用域 PC4_CORPUS_DATA。
 * ------------------------------------------------------------------------- */

const petChatFs = require("fs");
const petChatPath = require("path");

const PC4_CHAT_PROTOCOL = 2;
const PC4_CHAT_TEXT_MAX = 4000;
const PC4_CHAT_PERSONA_MAX = 2000;
const PC4_CHAT_CONTEXT_MAX_CHARS = 24000;
const PC4_CHAT_ROUNDS_STORE_MAX = 20;      // 内存历史上限（轮）；historyRounds 设置同为 0–20
const PC4_CHAT_ROUNDS_DEFAULT = 6;
const PC4_CHAT_OUTPUT_MIN = 64;
const PC4_CHAT_OUTPUT_MAX = 1024;
const PC4_CHAT_OUTPUT_DEFAULT = 512;
const PC4_CHAT_DAILY_MAX = 500;
const PC4_CHAT_DAILY_DEFAULT = 20;
const PC4_CHAT_LEGACY_FILE_MAX_BYTES = 2 * 1024 * 1024;   // V1 历史文件只读播种的尺寸上限
const PC4_CHAT_TASKS_MAX = 2;              // 全局在途 ≤2；每 pet/窗 ≤1

const PC4_CHAT_ACTIONS = ["chat-history", "chat-send", "chat-cancel", "chat-delete", "chat-models"];

/* V2 冻结宠物身份键（08-companion-config 的 pc4PetKeyValid 同款；拼接缺 08 分片时用本地同款正则） */
const PC4_CHAT_KEY_RE = /^(native:(g|c|k|d|w|m[012]?)|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;

function pc4ChatKeyValid(s) {
  if (typeof s !== "string") return false;
  if (typeof pc4PetKeyValid === "function") { try { return pc4PetKeyValid(s) === true; } catch (e) { } }
  return PC4_CHAT_KEY_RE.test(s);
}

function pc4ChatSafeKey(petKey) {
  const safe = String(petKey).replace(/[^a-z0-9._-]/g, "_");
  if (!/^[a-z0-9._][a-z0-9._-]{0,119}$/.test(safe)) throw pc4ChatFail("invalid", "petKey");
  return safe;
}

function pc4ChatCodePoints(s) { return Array.from(s).length; }

const PC4_CHAT_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

function pc4ChatFail(code, extra) {
  const e = petErr(code, code);
  if (extra && typeof extra === "object") {
    const ks = Object.keys(extra);
    for (let i = 0; i < ks.length; i++) e[ks[i]] = extra[ks[i]];
  }
  return e;
}

function pc4ChatClampInt(v, lo, hi, dflt) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.floor(v) !== v) return dflt;
  return v < lo ? lo : v > hi ? hi : v;
}

function pc4ChatLocalDate(ms) {
  const d = new Date(ms);
  const p = function (n) { return n < 10 ? "0" + n : String(n); };
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

/* ---------- 回复净化（渲染端 05-pet-chat-core.js 的 zuPetChatSanitizeReply 同规则：
 * 文档为单一规则源，两侧各自实现并各自测试输出一致）---------- */

function pc4ChatSanitizeReply(text) {
  let t = String(text || "");
  t = t.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
  t = t.replace(/```[^\n]*\n?/g, "");
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[(?:动作|图|action|image)[:：][^\]]*\]/gi, "");
  t = t.replace(/<[^>\n]{1,200}>/g, "");
  t = t.replace(/https?:\/\/\S+/g, "");
  t = t.replace(/^#{1,6}\s+/gm, "");
  t = t.replace(/^[\t ]*[-*•]\s+/gm, "");
  t = t.replace(/\*\*([^*\n]+)\*\*/g, "$1");
  t = t.replace(/`([^`\n]+)`/g, "$1");
  return t;
}

function pc4ChatReplyDanger(text) {
  const t = String(text || "");
  if (/<script/i.test(t) || /javascript:/i.test(t)) return true;
  if (PC4_CHAT_CONTROL_RE.test(t)) return true;
  return false;
}

/* ---------- 本地选句（唯一语料 PC4_CORPUS_DATA；选择逻辑为轻量自实现——渲染端
 * 05-pet-chat-core.js 对 ZU_PC4_CORPUS 另有同源轻实现，两端数据同源）---------- */

/* 意图关键词表（轻量启发，顺序即优先级）：night / greeting / cheer 命中显式意图词，
 * question 兜底问句形态，都未命中回 ""（不过滤子型，全 chat 池选）。 */
const PC4_CHAT_INTENT_RE = [
  ["night", /晚安|该睡了|去睡了|睡觉了|困了|好困|打瞌睡|夜深了|深夜|good ?night|bedtime|go to bed|sleepy/i],
  ["greeting", /你好|您好|哈喽|哈罗|嗨[呀啊，,。！!]|在吗|在么|早上好|中午好|下午好|晚上好|(^|[^\w])(hi|hello|hey|yo|good ?(morning|afternoon|evening))([^\w]|$)/i],
  ["cheer", /加油|辛苦了|干得好|做得好|真棒|好厉害|坚持住|别灰心|好样的|你可以的|重新来过|good ?job|well done|keep going|hang in there|you got this|cheer up/i],
  ["question", /[?？]|是什么|为什么|怎么办|怎么样|怎么看|怎么办呀|能不能|会不会|是不是|^(what|how|why|when|where|who|which|can|could|do|does|did|is|are|should)\b/i],
];

function pc4ChatIntentOf(text) {
  const s = String(text || "");
  for (let i = 0; i < PC4_CHAT_INTENT_RE.length; i++) {
    if (PC4_CHAT_INTENT_RE[i][1].test(s)) return PC4_CHAT_INTENT_RE[i][0];
  }
  return "";
}

/* FNV-1a 32 位字符串种子 + mulberry32（与渲染端 ZU_PC4_CORE 的 hashSeed/mulberry32 同款算法，
 * 本地轻实现以避免对后置分片的加载期依赖；只用于固定种子抽样，无 Math.random）。 */
function pc4ChatHash32(str) {
  let h = 0x811c9dc5;
  const s = String(str == null ? "" : str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function pc4ChatMulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pc4ChatClampWeight(w) {
  if (typeof w === "number" && Number.isFinite(w)) {
    w = Math.floor(w);
    if (w >= 1 && w <= 5) return w;
  }
  return 1;
}

function pc4ChatWeightedPick(pool, rng) {
  const ws = [];
  let total = 0;
  for (let i = 0; i < pool.length; i++) { ws.push(pc4ChatClampWeight(pool[i].weight)); total += ws[i]; }
  let r = rng();
  if (typeof r !== "number" || !Number.isFinite(r) || r < 0) r = 0;
  if (r > 1) r = 1;
  let acc = 0;
  for (let i = 0; i < pool.length; i++) {
    acc += ws[i];
    if (r * total < acc) return pool[i];
  }
  return pool[pool.length - 1];
}

/* 从 chat 条目池选 1 条（q = {lang, persona, subtype, excludeIds}）。放宽链（场景不放，逐级放宽
 * 人格 / 子型）：subtype+persona → 仅 subtype → 仅 persona → 仅语言；每级先避开 excludeIds，
 * 全部为空回 null（调用方决定是否重开展示环）。纯函数，无副作用。 */
function pc4ChatPickFrom(entries, q) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const lang = q.lang === "en" ? "en" : "zh";
  const subtype = typeof q.subtype === "string" && q.subtype ? q.subtype : "";
  const persona = typeof q.persona === "string" && q.persona ? q.persona : "";
  const exclude = {};
  if (q.excludeIds) {
    const list = q.excludeIds;
    for (let i = 0; i < list.length; i++) if (typeof list[i] === "string" && list[i]) exclude[list[i]] = 1;
  }
  const tiers = [
    function (e) { return (!subtype || e.subtype === subtype) && (!persona || e.personas.indexOf(persona) >= 0); },
    function (e) { return !subtype || e.subtype === subtype; },
    function (e) { return !persona || e.personas.indexOf(persona) >= 0; },
    function () { return true; },
  ];
  for (let t = 0; t < tiers.length; t++) {
    const fresh = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!e || e.category !== "chat" || typeof e[lang] !== "string" || !e[lang] || !Array.isArray(e.personas)) continue;
      if (!tiers[t](e) || exclude[e.id]) continue;
      fresh.push(e);
    }
    if (fresh.length) {
      const rng = pc4ChatMulberry32(pc4ChatHash32("pc4-chat-local\u241f" + (q.seedText || "") + "\u241f" + t));
      return pc4ChatWeightedPick(fresh, rng);
    }
  }
  return null;
}

/* ---------- chatComplete 结果 kind → 协议 error 枚举 ---------- */

function pc4ChatErrorFromKind(kind) {
  if (kind === "timeout") return "timeout";
  if (kind === "cancelled") return "cancelled";
  if (kind === "network") return "network";
  if (kind === "auth" || kind === "plan_auth" || kind === "team_auth") return "unauthorized";
  return "unavailable";
}

/* ---------- 服务实例 ---------- */

function pc4CreateChatService(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const now = typeof d.now === "function" ? d.now : Date.now;
  const log = typeof d.log === "function" ? d.log : function () { };
  const fsMod = typeof d.fs === "object" && d.fs !== null ? d.fs : petChatFs;
  const root = d.root ? petChatPath.resolve(d.root) : null;
  const puller = d.puller && typeof d.puller === "object" ? d.puller : null;
  /* puller 通道按调用期解析（model-puller 热换 / 测试替换 puller 对象成员后立即生效）。 */
  function chatCompleteFn() {
    return puller && typeof puller.chatComplete === "function" ? puller.chatComplete : null;
  }
  function chatModelsList() {
    if (!puller) return undefined;
    /* 白名单函数名：model-puller 模块导出为 chatModelCandidates（V1 ctx 适配器名 chatModels 兼容）。 */
    const fn = typeof puller.chatModelCandidates === "function" ? puller.chatModelCandidates
      : typeof puller.chatModels === "function" ? puller.chatModels : null;
    if (!fn) return undefined;
    try { const list = fn(); return Array.isArray(list) ? list : []; } catch (e) { return []; }
  }
  /* 唯一语料：deps.corpus 桩优先（测试），缺省用共享作用域 PC4_CORPUS_DATA（16 分片，加载在后，
   * 调用时已就绪）；两者都缺席 → 空池（本地路径 fail-closed 报 unavailable，宁可不说）。 */
  const corpusData = d.corpus && Array.isArray(d.corpus.entries) ? d.corpus
    : (typeof PC4_CORPUS_DATA !== "undefined" && PC4_CORPUS_DATA && Array.isArray(PC4_CORPUS_DATA.entries) ? PC4_CORPUS_DATA : { entries: [] });

  let seq = 0;
  const sends = new Map();        // id → { wcId, petKey, controller }
  const hists = new Map();        // petKey → [{role,text}]（内存历史，只存 role/text，≤20 轮）
  const histSeeded = new Set();   // 已做过 V1 历史文件只读播种的 petKey
  const shownLocal = new Map();   // petKey → Set(已展示本地台词 id，本轮去重；池尽重开)

  function chatDir() {
    const r = root || petCfgDefaultRoot(process.env);
    return petChatPath.join(r, "chat");
  }

  /* ---------- 内存历史（V1 文件只读播种；此后绝不写盘） ---------- */

  function legacyHistFile(petKey) {
    return petChatPath.join(chatDir(), pc4ChatSafeKey(petKey) + ".json");
  }

  /* V1 历史文件只读播种：同路径、不改字节、不建目录；损坏 / 超限 / 非法形状一律按空处理。 */
  function seedFromLegacy(petKey) {
    histSeeded.add(petKey);
    const file = legacyHistFile(petKey);
    let st = null;
    try { st = fsMod.statSync(file); } catch (e) { return; }
    if (!st || !st.isFile() || st.size > PC4_CHAT_LEGACY_FILE_MAX_BYTES) return;
    let text = "";
    try { text = fsMod.readFileSync(file, "utf8"); } catch (e) { return; }
    let doc = null;
    try { doc = JSON.parse(text); } catch (e2) { return; }
    if (!doc || typeof doc !== "object" || Array.isArray(doc) || !Array.isArray(doc.messages)) return;
    const msgs = [];
    for (let i = 0; i < doc.messages.length; i++) {
      const m = doc.messages[i];
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      if ((m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string" || !m.text) continue;
      msgs.push({ role: m.role, text: m.text });
    }
    /* 只取最近 20 轮（40 条），从最旧整轮丢弃。 */
    while (msgs.length > PC4_CHAT_ROUNDS_STORE_MAX * 2) msgs.shift();
    if (msgs.length) hists.set(petKey, msgs);
  }

  function histOf(petKey) {
    if (!histSeeded.has(petKey)) seedFromLegacy(petKey);
    let msgs = hists.get(petKey);
    if (!msgs) { msgs = []; hists.set(petKey, msgs); }
    return msgs;
  }

  function appendPair(petKey, userText, assistantText) {
    const msgs = histOf(petKey);
    msgs.push({ role: "user", text: userText });
    msgs.push({ role: "assistant", text: assistantText });
    while (msgs.length > PC4_CHAT_ROUNDS_STORE_MAX * 2) msgs.splice(0, 2);
  }

  /* ---------- 预算（chat-budget.json，当地日期，原子预留；文件不含用户文本） ---------- */

  function budgetFile() { return petChatPath.join(chatDir(), "chat-budget.json"); }

  function budgetReserve(dailyLimit) {
    const file = budgetFile();
    const dir = petChatPath.dirname(file);
    fsMod.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const marker = JSON.stringify({ pid: process.pid, ts: now(), ns: "pc4-chat-budget" });
    const lockPath = petCfgAcquireLock(fsMod, file + ".lock", marker);
    try {
      const today = pc4ChatLocalDate(now());
      let doc = null;
      try {
        const j = JSON.parse(fsMod.readFileSync(file, "utf8"));
        if (j && typeof j === "object" && !Array.isArray(j) && j.schemaVersion === 1 && typeof j.used === "number" && Number.isInteger(j.used) && j.used >= 0) doc = j;
      } catch (e) { doc = null; }
      if (!doc) doc = { schemaVersion: 1, date: today, used: 0 };
      if (doc.date !== today) { doc.date = today; doc.used = 0; }
      doc.max = dailyLimit;
      if (doc.used >= dailyLimit) {
        const e = pc4ChatFail("budget_exhausted", { budget: { used: doc.used, limit: dailyLimit } });
        throw e;
      }
      doc.used++;
      const tmp = file + ".tmp." + process.pid + "." + now();
      fsMod.writeFileSync(tmp, JSON.stringify(doc), { encoding: "utf8", mode: 0o600 });
      petCfgReplaceFile(fsMod, tmp, file);
      return { used: doc.used, limit: dailyLimit };
    } finally {
      petCfgReleaseLock(fsMod, lockPath, marker);
    }
  }

  function budgetPeek(dailyLimit) {
    const today = pc4ChatLocalDate(now());
    let used = 0;
    try {
      const j = JSON.parse(fsMod.readFileSync(budgetFile(), "utf8"));
      if (j && typeof j === "object" && !Array.isArray(j) && j.date === today && typeof j.used === "number" && Number.isInteger(j.used) && j.used >= 0) used = j.used;
    } catch (e) { used = 0; }
    return { used: used, limit: dailyLimit };
  }

  /* ---------- 模型白名单（chatModelCandidates 即白名单；不隐式换模型） ---------- */

  function modelListed(providerId, modelId) {
    const list = chatModelsList();
    if (!Array.isArray(list)) return false;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m && m.providerId === providerId && m.modelId === modelId) return true;
    }
    return false;
  }

  const PC4_CHAT_SYS_BOUNDARY = "你是用户的桌面宠物伙伴，只能进行文字聊天；你没有工具，不能执行操作，不能读取主会话、文件或网络内容，不知道的事实就说不知道。" +
    "You are the user's desktop pet companion: text chat only, no tools, no access to the main session, files, or network; say you don't know when you don't know a fact.";

  /* AI 请求装配：system（自由人设 + 边界声明）+ 最近 historyRounds 轮 {role,text} + 本次输入。
   * 总字符超限时从最旧整轮裁起；0 轮 = 不带历史。天气等环境上下文不在本链（需独立授权的
   * 新鲜城市级天气，见 specs §5；未接线前不传，宁缺勿滥）。 */
  function assembleMessages(persona, historyMsgs, rounds, userText) {
    const sysParts = [];
    if (persona) sysParts.push(persona);
    sysParts.push(PC4_CHAT_SYS_BOUNDARY);
    const systemText = sysParts.join("\n");
    const pairs = pc4ChatClampInt(rounds, 0, PC4_CHAT_ROUNDS_STORE_MAX, PC4_CHAT_ROUNDS_DEFAULT);
    const startIdx = Math.max(0, historyMsgs.length - pairs * 2);
    const tail = [];
    for (let i = startIdx; i < historyMsgs.length; i++) {
      const m = historyMsgs[i];
      if (m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string") tail.push({ role: m.role, content: m.text });
    }
    let total = systemText.length + userText.length;
    for (let i = 0; i < tail.length; i++) total += tail[i].content.length;
    while (total > PC4_CHAT_CONTEXT_MAX_CHARS && tail.length >= 2) {
      total -= tail[0].content.length + tail[1].content.length;
      tail.splice(0, 2);
    }
    const messages = [{ role: "system", content: systemText }];
    for (let i = 0; i < tail.length; i++) messages.push(tail[i]);
    messages.push({ role: "user", content: userText });
    return messages;
  }

  /* ---------- 在途管理（AbortController + 代际；移除即失效 → 迟到回包丢弃） ---------- */

  function wcIdOf(wc) { return wc && typeof wc.id !== "undefined" ? wc.id : null; }

  function dropTask(id) {
    const t = sends.get(id);
    if (!t) return false;
    sends.delete(id);
    try { t.controller.abort(); } catch (e) { }
    return true;
  }

  function abortSends(filterWcId) {
    let n = 0;
    sends.forEach(function (t, id) {
      if (filterWcId === undefined || filterWcId === null || t.wcId === filterWcId) {
        if (dropTask(id)) n++;
      }
    });
    return n;
  }

  /* ---------- 动作 ---------- */

  function okResult(extra) {
    return Object.assign({ ok: true, protocol: PC4_CHAT_PROTOCOL }, extra || {});
  }

  function errResult(error, extra) {
    return Object.assign({ ok: false, error: error }, extra || {});
  }

  function handleChatHistory(req) {
    if (!pc4ChatKeyValid(req.petKey)) return Promise.resolve(errResult("invalid"));
    const msgs = histOf(req.petKey);
    let rounds = 0;
    for (let i = 0; i < msgs.length; i++) if (msgs[i].role === "user") rounds++;
    return Promise.resolve(okResult({ petKey: req.petKey, messages: msgs.slice(), rounds: rounds }));
  }

  /* 本地聊天：零模型、零预算、零写盘。语料池尽（整轮都展示过）先重开展示环再选。
   * persona 过滤用人格预设 id（req.personaPreset，对应语料 personas 数组）；自由人设
   * （personaText）只进 AI 请求的 system，与本路径无关。 */
  function sendLocal(req) {
    const entries = Array.isArray(corpusData.entries) ? corpusData.entries : [];
    const text = typeof req.text === "string" ? req.text : "";
    const lang = req.lang === "en" ? "en" : req.lang === "zh" ? "zh" : (/[\u4e00-\u9fff]/.test(text) ? "zh" : "en");
    const persona = typeof req.personaPreset === "string" ? req.personaPreset : "";
    let shown = shownLocal.get(req.petKey);
    if (!shown) { shown = new Set(); shownLocal.set(req.petKey, shown); }
    const q = { lang: lang, persona: persona, subtype: pc4ChatIntentOf(text), excludeIds: Array.from(shown), seedText: req.petKey + "\u241f" + text };
    let hit = pc4ChatPickFrom(entries, q);
    if (!hit && shown.size) {
      /* 展示环已覆盖本轮池：重开一轮（「避开最近 5 条已展示」由新环的空集起点自然满足）。 */
      shown.clear();
      hit = pc4ChatPickFrom(entries, Object.assign({}, q, { excludeIds: [] }));
    }
    if (!hit) return Promise.resolve(errResult("unavailable", { detail: "no local line" }));
    shown.add(hit.id);
    /* 展示环以整轮去重实现：环大小自然 ≤ chat 池大小，「避开最近 5 条已展示」是其真子集，
     * 且同轮内选句不重复直到池尽（池尽重开）。 */
    const line = { id: hit.id, text: lang === "en" ? hit.en : hit.zh, lang: lang, subtype: typeof hit.subtype === "string" ? hit.subtype : "" };
    return Promise.resolve(okResult({ kind: "local", line: line }));
  }

  function handleChatSend(req, wc) {
    if (!pc4ChatKeyValid(req.petKey)) return Promise.resolve(errResult("invalid"));
    const text = typeof req.text === "string" ? req.text : "";
    const cps = pc4ChatCodePoints(text);
    if (cps < 1 || cps > PC4_CHAT_TEXT_MAX) return Promise.resolve(errResult("invalid"));
    if (PC4_CHAT_CONTROL_RE.test(text)) return Promise.resolve(errResult("invalid"));

    const wantsLocal = req.mode === "local" || (!!req.model && typeof req.model === "object" && !Array.isArray(req.model) && req.model.providerId === "local");
    if (wantsLocal) return sendLocal(req);

    /* AI 路径：无 chatComplete（缺 model-puller）→ 明确不可用（本地不受影响，见上方早退）。 */
    if (!chatCompleteFn()) return Promise.resolve(errResult("unavailable", { reason: "restart-required" }));

    const wcId = wcIdOf(wc);
    let perPair = 0;
    sends.forEach(function (t) { if (t.petKey === req.petKey && t.wcId === wcId) perPair++; });
    if (perPair >= 1) return Promise.resolve(errResult("busy", { detail: "sender" }));
    if (sends.size >= PC4_CHAT_TASKS_MAX) return Promise.resolve(errResult("busy", { detail: "global" }));

    /* 无隐式 fallback：模型先解析（失败不烧预算），再原子预留预算，再发起请求。 */
    const m = req.model;
    if (!m || typeof m !== "object" || Array.isArray(m) || typeof m.providerId !== "string" || !m.providerId || m.providerId.length > 120 || typeof m.modelId !== "string" || !m.modelId || m.modelId.length > 200) {
      return Promise.resolve(errResult("invalid"));
    }
    if (!modelListed(m.providerId, m.modelId)) return Promise.resolve(errResult("model_unavailable"));

    const dailyLimit = pc4ChatClampInt(req.dailyLimit, 0, PC4_CHAT_DAILY_MAX, PC4_CHAT_DAILY_DEFAULT);
    let budget;
    try { budget = budgetReserve(dailyLimit); } catch (e) {
      const err = errResult(e && e.code === "budget_exhausted" ? "budget_exhausted" : "io_error");
      if (e && e.budget) err.budget = e.budget;
      return Promise.resolve(err);
    }

    /* 自由人设（personaText）：剥控制字符、钳 2000 码点，只进 AI system。 */
    const personaRaw = typeof req.persona === "string" ? req.persona.replace(PC4_CHAT_CONTROL_RE, "") : "";
    const persona = personaRaw ? (pc4ChatCodePoints(personaRaw) > PC4_CHAT_PERSONA_MAX ? Array.from(personaRaw).slice(0, PC4_CHAT_PERSONA_MAX).join("") : personaRaw) : "";
    const rounds = pc4ChatClampInt(req.historyRounds, 0, PC4_CHAT_ROUNDS_STORE_MAX, PC4_CHAT_ROUNDS_DEFAULT);
    const outputLimit = pc4ChatClampInt(req.outputLimit, PC4_CHAT_OUTPUT_MIN, PC4_CHAT_OUTPUT_MAX, PC4_CHAT_OUTPUT_DEFAULT);
    const messages = assembleMessages(persona, histOf(req.petKey), rounds, text);

    const id = "s" + (++seq);
    const task = { wcId: wcId, petKey: req.petKey, controller: new AbortController() };
    sends.set(id, task);

    return Promise.resolve().then(function () {
      return chatCompleteFn()(m.providerId, m.modelId, messages, { maxTokens: outputLimit, signal: task.controller.signal });
    }).then(function (res) {
      /* 迟到回包丢弃：任务已被 cancel / cancelByWc / sync / dispose 移除（代际失效）→
        * 只按 cancelled 结束；不落历史、不写盘、预算不退（发起即计一次）。 */
      if (sends.get(id) !== task || task.controller.signal.aborted) {
        dropTask(id);
        return errResult("cancelled", { budget: budget });
      }
      sends.delete(id);
      if (!res || res.ok !== true) {
        const kind = res && typeof res.kind === "string" ? res.kind : "unavailable";
        return errResult(pc4ChatErrorFromKind(kind), { budget: budget });
      }
      const raw = typeof res.text === "string" ? res.text : "";
      if (pc4ChatReplyDanger(raw)) return errResult("unsafe_reply", { budget: budget });
      const clean = pc4ChatSanitizeReply(raw).trim();
      if (!clean) return errResult("unavailable", { detail: "empty reply", budget: budget });
      const usage = validUsageOf(res.usage);
      const model = typeof res.serverModel === "string" && res.serverModel ? res.serverModel : (typeof res.model === "string" ? res.model : null);
      appendPair(req.petKey, text, clean);
      const msgs = histOf(req.petKey);
      let rounds2 = 0;
      for (let i = 0; i < msgs.length; i++) if (msgs[i].role === "user") rounds2++;
      return okResult({
        kind: "model",
        reply: { text: clean, source: "model", usage: usage, model: model },
        budget: budget,
        rounds: rounds2,
      });
    }, function (e) {
      const wasAborted = task.controller.signal.aborted;
      sends.delete(id);
      if (wasAborted) return errResult("cancelled", { budget: budget });
      const kind = e && typeof e.kind === "string" ? e.kind : "";
      log("pc4 chat complete failed:", kind || "unknown");   // 只记分类码：用户文本与上游响应体不进日志
      return errResult(kind ? pc4ChatErrorFromKind(kind) : "network", { budget: budget });
    });
  }

  function validUsageOf(u) {
    if (!u || typeof u !== "object" || Array.isArray(u)) return null;
    const ok = function (n) { return typeof n === "number" && Number.isFinite(n) && n >= 0; };
    if (!ok(u.inputTokens) && !ok(u.outputTokens) && !ok(u.totalTokens)) return null;
    return { inputTokens: ok(u.inputTokens) ? u.inputTokens : null, outputTokens: ok(u.outputTokens) ? u.outputTokens : null, totalTokens: ok(u.totalTokens) ? u.totalTokens : null };
  }

  function handleChatCancel(req, wc) {
    const wcId = wcIdOf(wc);
    /* 窗口身份缺席不退化成「取消全部窗口在途」：按非法请求拒绝（真实桥恒带 wc.id）。 */
    if (wcId === null || wcId === "") return Promise.resolve(errResult("invalid"));
    const n = abortSends(wcId);
    return Promise.resolve(okResult({ cancelled: n }));
  }

  function handleChatDelete(req) {
    if (!pc4ChatKeyValid(req.petKey)) return Promise.resolve(errResult("invalid"));
    /* I-P2b：显式删除连带取消该宠全部在途 send（迟到回包按 cancelled 结束、不落历史）。 */
    sends.forEach(function (t, id) {
      if (t && t.petKey === req.petKey) dropTask(id);
    });
    hists.delete(req.petKey);
    histSeeded.delete(req.petKey);
    shownLocal.delete(req.petKey);
    /* 显式删除连带清掉 V1 遗留历史文件（同路径；ENOENT 视为已删）。绝不创建或改写其它文件。 */
    try { fsMod.unlinkSync(legacyHistFile(req.petKey)); } catch (e) {
      if (e && e.code !== "ENOENT") return Promise.resolve(errResult("io_error"));
    }
    return Promise.resolve(okResult({ petKey: req.petKey }));
  }

  function handleChatModels() {
    const list = chatModelsList();
    if (!Array.isArray(list)) return Promise.resolve(errResult("unavailable"));
    const models = [];
    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || typeof m.providerId !== "string" || !m.providerId || typeof m.modelId !== "string" || !m.modelId) continue;
        models.push({ providerId: m.providerId, modelId: m.modelId, providerName: typeof m.providerName === "string" ? m.providerName : "" });
      }
    }
    return Promise.resolve(okResult({ models: models }));
  }

  /* I-P2a：每 action 键集白名单（fail-closed）。action/requestId/protocol 是传输键，生产链泵
   * 会烙进 req 整包转发（R7 probe7 实证），handle() 入口统一剥除（见下），键表只收载荷键，
   * 未知载荷键仍 invalid。 */
  const PC4_CHAT_REQ_KEYS = {
    "chat-history": ["petKey"],
    "chat-send": ["petKey", "text", "mode", "model", "outputLimit", "historyRounds", "dailyLimit", "persona", "personaPreset", "lang"],
    "chat-cancel": ["wcId"],
    "chat-delete": ["petKey"],
    "chat-models": [],
  };
  function handle(action, req, wc) {
    /* I-P2a：入口先浅拷贝剥传输键（action/requestId/protocol）再走键表——原 req 不动，
     * 回执路由归调用方闭包（协调器 delegateSvc 持原始 req，本服务从不回显 requestId）。 */
    const raw = req && typeof req === "object" && !Array.isArray(req) ? req : {};
    const r = Object.assign({}, raw);
    delete r.action;
    delete r.requestId;
    delete r.protocol;
    const allowed = Object.prototype.hasOwnProperty.call(PC4_CHAT_REQ_KEYS, action) ? PC4_CHAT_REQ_KEYS[action] : null;
    if (!allowed) return Promise.resolve({ ok: false, kind: "unsupported", error: "unsupported" });
    const keys = Object.keys(r);
    for (let i = 0; i < keys.length; i++) {
      if (allowed.indexOf(keys[i]) < 0) return Promise.resolve(errResult("invalid"));
    }
    if (action === "chat-history") return handleChatHistory(r);
    if (action === "chat-send") return handleChatSend(r, wc);
    if (action === "chat-cancel") return handleChatCancel(r, wc);
    if (action === "chat-delete") return handleChatDelete(r);
    if (action === "chat-models") return handleChatModels(r);
    return Promise.resolve({ ok: false, kind: "unsupported", error: "unsupported" });
  }

  return {
    handle: handle,
    dispose: function () { abortSends(undefined); sends.clear(); },
    caps: function () {
      if (!chatCompleteFn()) return { supported: false, reason: "restart-required" };
      return { supported: true };
    },
    cancelByWc: function (wcId) { abortSends(wcId); },
    sync: function () { abortSends(undefined); },
  };
}
/* ZCode Pet v2 · 受信动画扩展分片。
 *
 * 职责：pet-animations.json（schemaVersion 1）的严格校验、哈希钉死加载、
 * `pet-lib-anim-list` 分发回执（extensions + caps）与 `pet-lib-get-asset` 扩展图集前置路由
 * （petAnimExtRoutePre，复用 06 的 chunk/chunk-end 协议，经 petAnimExtSetIo 注入 io）。
 * 扩展素材字节内嵌于 15-anim-ext-asset.cjs（07 同款构建期常量，typeof 守卫引用）；不开放第三方
 * 扩展 ZIP，标准 V1/V2 合同不放宽。与包指纹绑定（requirePackage.sha256）：同键换包后旧扩展一律拒绝。
 *
 * 边界：零依赖零网络零磁盘（不读包库、不解码图集——图集逐帧 QA 由 scripts/pet_atlas_qa.py --ext
 * 离线复核）；顶层只声明 const/function（interfaces §0.3），module.exports 仍只在 06-service 末尾；
 * G 的扩展分发器在 PET_LIB_REQ_KEYS 查表前先查 PET_ANIM_REQ_KEYS 并转 petAnimExtHandle，
 * handle() 的 get-asset 分支前先试 petAnimExtRoutePre。无 15 分片（分片子集测试）时优雅降级为
 * 「无扩展」：caps 如实报 supported:false + reason:"no-licensed-assets"。 */
'use strict';

const PET_ANIM_EXT_SCHEMA_VERSION = 1;
const PET_ANIM_EXT_PETKEY_RE = /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/;
const PET_ANIM_EXT_ACTION_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const PET_ANIM_EXT_ASSET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:png|webp)$/;
const PET_ANIM_EXT_HEX64_RE = /^[0-9a-f]{64}$/;
const PET_ANIM_EXT_STD_ROWS = ["idle", "running", "running-left", "running-right", "waving", "jumping", "failed", "waiting", "review"];
const PET_ANIM_EXT_EVENT_KEYS = ["thinking", "typing", "building", "compacting", "subagent", "result", "waiting", "success", "error"];
const PET_ANIM_EXT_MAX_ACTIONS = 64;
const PET_ANIM_EXT_MAX_FRAMES_PER_ACTION = 32;
const PET_ANIM_EXT_MAX_TOTAL_FRAMES = 512;
const PET_ANIM_EXT_MIN_FRAME_MS = 40;
const PET_ANIM_EXT_MAX_FRAME_MS = 2000;
const PET_ANIM_EXT_MAX_DECODE_BYTES = 32 * 1024 * 1024;
const PET_ANIM_EXT_MAX_JSON_BYTES = 64 * 1024;
/* 受信内置扩展素材：字节内嵌于 15-anim-ext-asset.cjs（07 同款形态，构建期常量，绝不接受运行期传入）。
 * 本分片经 typeof 守卫引用（分片子集加载时优雅降级为「无扩展」）；字节完整性由加载时
 * SHA-256 钉死（sidecar + 图集双层），与内置整包指纹绑定（同键换包不套用旧扩展）。 */

let PET_ANIM_EXT_SIDECAR_MEMO = null;   // sidecar 校验结果 memo（字节恒定，永不替换引用语义）
let PET_ANIM_EXT_ASSET_MEMO = null;      // 图集字节 memo {petKey,sha256,bytes,mime}
let PET_ANIM_EXT_IO = null;              // 分发 io（deliverOk/pushMsg/protocol/chunkBytes），由工厂装配

/* 主进程分发挂钩（G 分发器消费）：键集与动作名，形状同 06-service 的 PET_LIB_REQ_KEYS。 */
const PET_ANIM_REQ_KEYS = {
  "pet-lib-anim-list": ["action", "requestId"]
};
const PET_ANIM_ACTIONS = ["pet-lib-anim-list"];

function petAnimExtFail(error, detail) {
  return { ok: false, error: error, detail: detail === undefined ? undefined : String(detail).slice(0, 120) };
}

function petAnimExtIsBadInt(v, lo, hi) {
  return typeof v !== "number" || !isFinite(v) || Math.floor(v) !== v || v < lo || v > hi;
}

/* 纯校验器：obj 是已解析对象，manifest = { petKey, packageSha256, sidecarSha256? }。
 * 返回 { ok:true, ext } 或 { ok:false, error, detail? }；fail-closed，绝不部分采用。 */
function petAnimExtValidate(obj, manifest) {
  if (!manifest || typeof manifest !== "object") return petAnimExtFail("anim_bad_json", "manifest");
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return petAnimExtFail("anim_bad_json", "not-object");
  for (const key of Object.keys(obj)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    if (["schemaVersion", "petKey", "requirePackage", "atlas", "actions", "animations"].indexOf(key) < 0) {
      return petAnimExtFail("anim_unknown_key", key);
    }
  }
  if (obj.schemaVersion !== PET_ANIM_EXT_SCHEMA_VERSION) return petAnimExtFail("anim_schema_version", obj.schemaVersion);
  if (typeof obj.petKey !== "string" || !PET_ANIM_EXT_PETKEY_RE.test(obj.petKey)) return petAnimExtFail("anim_bad_pet_key", obj.petKey);
  if (manifest.petKey !== undefined && obj.petKey !== manifest.petKey) return petAnimExtFail("anim_package_mismatch", obj.petKey);
  const req = obj.requirePackage;
  if (!req || typeof req !== "object" || Array.isArray(req)) return petAnimExtFail("anim_unknown_key", "requirePackage");
  for (const key of Object.keys(req)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
  }
  if (Object.keys(req).length !== 1 || !PET_ANIM_EXT_HEX64_RE.test(String(req.sha256))) {
    return petAnimExtFail("anim_unknown_key", "requirePackage.sha256");
  }
  if (manifest.packageSha256 !== undefined && req.sha256 !== manifest.packageSha256) {
    return petAnimExtFail("anim_package_mismatch", "requirePackage.sha256");
  }
  const atlas = obj.atlas;
  if (!atlas || typeof atlas !== "object" || Array.isArray(atlas)) return petAnimExtFail("anim_bad_atlas");
  for (const key of Object.keys(atlas)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
  }
  const atlasKeys = ["path", "sha256", "width", "height", "cellWidth", "cellHeight", "cols", "rows"];
  if (Object.keys(atlas).length !== atlasKeys.length) return petAnimExtFail("anim_unknown_key", "atlas");
  for (const key of atlasKeys) {
    if (!(key in atlas)) return petAnimExtFail("anim_unknown_key", "atlas." + key);
  }
  if (typeof atlas.path !== "string" || !PET_ANIM_EXT_ASSET_RE.test(atlas.path)) {
    return petAnimExtFail("anim_bad_asset_path", atlas.path);
  }
  if (!PET_ANIM_EXT_HEX64_RE.test(String(atlas.sha256))) return petAnimExtFail("anim_bad_atlas", "sha256");
  for (const key of ["width", "height", "cellWidth", "cellHeight", "cols", "rows"]) {
    if (petAnimExtIsBadInt(atlas[key], 1, 100000)) return petAnimExtFail("anim_bad_atlas", key);
  }
  if (atlas.cols * atlas.cellWidth !== atlas.width || atlas.rows * atlas.cellHeight !== atlas.height) {
    return petAnimExtFail("anim_bad_atlas", "geometry");
  }
  if (atlas.width * atlas.height * 4 > PET_ANIM_EXT_MAX_DECODE_BYTES) {
    return petAnimExtFail("anim_budget_exceeded", atlas.width * atlas.height * 4);
  }
  const actions = obj.actions;
  if (!actions || typeof actions !== "object" || Array.isArray(actions)) return petAnimExtFail("anim_bad_actions");
  const actionIds = Object.keys(actions);
  if (!actionIds.length || actionIds.length > PET_ANIM_EXT_MAX_ACTIONS) return petAnimExtFail("anim_bad_actions", actionIds.length);
  for (const key of actionIds) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    if (!PET_ANIM_EXT_ACTION_ID_RE.test(key)) return petAnimExtFail("anim_bad_actions", key);
    if (PET_ANIM_EXT_STD_ROWS.indexOf(key) >= 0) return petAnimExtFail("anim_bad_actions", "standard-row:" + key);
  }
  let totalFrames = 0;
  for (const id of actionIds) {
    const body = actions[id];
    if (!body || typeof body !== "object" || Array.isArray(body)) return petAnimExtFail("anim_bad_actions", id);
    for (const key of Object.keys(body)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    }
    if (Object.keys(body).length !== 1 || !(body.frames instanceof Array) || !body.frames.length) {
      return petAnimExtFail("anim_bad_actions", id);
    }
    if (body.frames.length > PET_ANIM_EXT_MAX_FRAMES_PER_ACTION) {
      return petAnimExtFail("anim_too_many_frames", id + ":" + body.frames.length);
    }
    totalFrames += body.frames.length;
    if (totalFrames > PET_ANIM_EXT_MAX_TOTAL_FRAMES) return petAnimExtFail("anim_budget_exceeded", totalFrames);
    for (const fr of body.frames) {
      if (!(fr instanceof Array) || fr.length !== 3) return petAnimExtFail("anim_bad_actions", id + ":frame");
      if (petAnimExtIsBadInt(fr[0], 0, atlas.rows - 1) || petAnimExtIsBadInt(fr[1], 0, atlas.cols - 1)) {
        return petAnimExtFail("anim_cell_out_of_range", id + ":[[" + fr[0] + "," + fr[1] + "]]");
      }
      if (petAnimExtIsBadInt(fr[2], PET_ANIM_EXT_MIN_FRAME_MS, PET_ANIM_EXT_MAX_FRAME_MS)) {
        return petAnimExtFail("anim_frame_ms", id + ":" + fr[2]);
      }
    }
  }
  const anims = obj.animations;
  if (!anims || typeof anims !== "object" || Array.isArray(anims)) return petAnimExtFail("anim_unknown_key", "animations");
  const animKeys = Object.keys(anims);
  for (const key of animKeys) {
    if (["sleep", "balance", "events", "click", "impact", "whisper", "weather"].indexOf(key) < 0) {
      return petAnimExtFail("anim_unknown_key", "animations." + key);
    }
  }
  const checkRef = (id, where) => {
    if (typeof id !== "string" || !(id in actions)) return petAnimExtFail("anim_unknown_action", where + ":" + id);
    return null;
  };
  const balance = anims.balance;
  if (!(balance instanceof Array) || balance.length !== 6 || balance.some((id) => checkRef(id, "balance"))) {
    return petAnimExtFail("anim_bad_balance");
  }
  const events = anims.events;
  if (!events || typeof events !== "object" || Array.isArray(events)) return petAnimExtFail("anim_bad_events");
  const eventKeys = Object.keys(events);
  if (eventKeys.length !== PET_ANIM_EXT_EVENT_KEYS.length) return petAnimExtFail("anim_bad_events");
  for (const key of eventKeys) {
    if (PET_ANIM_EXT_EVENT_KEYS.indexOf(key) < 0) return petAnimExtFail("anim_bad_events", key);
    const bad = checkRef(events[key], "events." + key);
    if (bad) return bad;
  }
  const sleep = anims.sleep;
  const sleepSets = [];
  if (!(sleep instanceof Array) || sleep.length < 1 || sleep.length > 4) return petAnimExtFail("anim_bad_sleep");
  for (const set of sleep) {
    if (!set || typeof set !== "object" || Array.isArray(set)) return petAnimExtFail("anim_bad_sleep");
    for (const key of Object.keys(set)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") return petAnimExtFail("anim_proto_key", key);
    }
    if (Object.keys(set).length !== 4 || !PET_ANIM_EXT_ACTION_ID_RE.test(String(set.id))) {
      return petAnimExtFail("anim_bad_sleep", set.id);
    }
    const loop = set.loop;
    if (!(loop instanceof Array) || !loop.length || loop.length > 8) return petAnimExtFail("anim_bad_sleep", set.id + ":loop");
    const start = set.start === undefined ? [] : set.start;
    const end = set.end === undefined ? [] : set.end;
    if (!(start instanceof Array) || !(end instanceof Array) || start.length > 8 || end.length > 8) {
      return petAnimExtFail("anim_bad_sleep", set.id);
    }
    for (const ref of loop.concat(start, end)) {
      const bad = checkRef(ref, "sleep." + set.id);
      if (bad) return bad;
    }
    sleepSets.push(set.id);
  }
  for (const pool of ["click", "impact", "whisper", "weather"]) {
    const pv = anims[pool];
    if (pv === undefined) continue;
    if (!(pv instanceof Array) || pv.length < 1 || pv.length > 8) return petAnimExtFail("anim_bad_pool", pool);
    for (const ref of pv) {
      const bad = checkRef(ref, pool);
      if (bad) return bad;
    }
  }
  return {
    ok: true,
    ext: {
      petKey: obj.petKey,
      schemaVersion: PET_ANIM_EXT_SCHEMA_VERSION,
      actionsList: actionIds.slice().sort(),
      sleepSets: sleepSets,
      atlas: atlas,
      actions: actions,
      animations: anims
    }
  };
}

/* 加载：严格 JSON（复用 00-parse 的 parsePetJson——重复键/原型键/NaN 文法级拒绝）
 * + sidecar sha256 钉死 + 校验。rawText 是 UTF-8 文本。 */
function petAnimExtLoad(rawText, manifest) {
  if (typeof rawText !== "string" || !rawText.length) return petAnimExtFail("anim_bad_json", "empty");
  if (Buffer.byteLength(rawText, "utf8") > PET_ANIM_EXT_MAX_JSON_BYTES) return petAnimExtFail("anim_bad_json", "too-large");
  let obj;
  try {
    obj = parsePetJson(rawText);
  } catch (e) {
    return petAnimExtFail("anim_bad_json", (e && e.code) || "parse");
  }
  if (manifest && manifest.sidecarSha256 !== undefined) {
    let digest = "";
    try {
      digest = require("crypto").createHash("sha256").update(rawText, "utf8").digest("hex");
    } catch (e) {
      return petAnimExtFail("anim_bad_json", "hash");
    }
    if (digest !== manifest.sidecarSha256) return petAnimExtFail("anim_sidecar_hash", digest);
  }
  return petAnimExtValidate(obj, manifest);
}

/* pet-lib-anim-list 的分发处理（G 挂钩转调）。req 已按 PET_ANIM_REQ_KEYS 白名单键校验。
 * 无失败分支：内置扩展恒只读，坏条目跳过计数，不把错误细节外泄给渲染端。 */
function petAnimExtEmbeddedRaw() {
  if (typeof PET_ANIM_EXT_SIDECAR_JSON !== "string" || !PET_ANIM_EXT_SIDECAR_JSON.length) return null;
  return {
    json: PET_ANIM_EXT_SIDECAR_JSON,
    b64: typeof PET_ANIM_EXT_ASSET_B64 === "string" ? PET_ANIM_EXT_ASSET_B64 : null,
    atlasSha256: typeof PET_ANIM_EXT_ASSET_SHA256 === "string" ? PET_ANIM_EXT_ASSET_SHA256 : null,
    sidecarSha256: typeof PET_ANIM_EXT_SIDECAR_SHA256 === "string" ? PET_ANIM_EXT_SIDECAR_SHA256 : null,
    packageSha256: typeof PET_ANIM_EXT_PACKAGE_SHA256 === "string" ? PET_ANIM_EXT_PACKAGE_SHA256 : null,
    petKey: typeof PET_ANIM_EXT_PETKEY === "string" ? PET_ANIM_EXT_PETKEY : null
  };
}

function petAnimExtSidecar() {
  if (PET_ANIM_EXT_SIDECAR_MEMO) return PET_ANIM_EXT_SIDECAR_MEMO;
  const raw = petAnimExtEmbeddedRaw();
  if (!raw || !raw.petKey) {
    PET_ANIM_EXT_SIDECAR_MEMO = { ok: false, error: "absent" };
    return PET_ANIM_EXT_SIDECAR_MEMO;
  }
  PET_ANIM_EXT_SIDECAR_MEMO = petAnimExtLoad(raw.json, {
    petKey: raw.petKey,
    packageSha256: raw.packageSha256,
    sidecarSha256: raw.sidecarSha256
  });
  return PET_ANIM_EXT_SIDECAR_MEMO;
}

function petAnimList() {
  const extensions = [];
  let skipped = 0;
  const sc = petAnimExtSidecar();
  if (sc && sc.ok) {
    const atlas = sc.ext.atlas;
    const framesMap = { };
    const actions = sc.ext.actions;
    for (const id of sc.ext.actionsList) {
      if (actions[id] && actions[id].frames) framesMap[id] = actions[id].frames;
    }
    extensions.push({
      petKey: sc.ext.petKey,
      schemaVersion: sc.ext.schemaVersion,
      actions: sc.ext.actionsList,
      actionFrames: framesMap,
      sleepSets: sc.ext.sleepSets,
      /* animations 映射（smart-pet-animations.md（git 历史） §8.2：events 九相位 / balance 六档 / sleep 两套 /
       * click·impact·whisper·weather 池）随列表下发——渲染端 resolve 据此把语义动作翻译成专属动作 id。
       * 不下发则 23 个专属动作只有睡姿段可达（语义 id 永远对不上 actions 表，集成期实证）。 */
      animations: sc.ext.animations,
      atlas: {
        path: atlas.path, sha256: atlas.sha256, width: atlas.width, height: atlas.height,
        cellWidth: atlas.cellWidth, cellHeight: atlas.cellHeight, cols: atlas.cols, rows: atlas.rows
      }
    });
  } else if (sc && sc.error && sc.error !== "absent") {
    skipped++;
  }
  const supported = extensions.length > 0;
  const caps = supported
    ? { supported: true }
    : { supported: false, reason: "no-licensed-assets" };
  return { ok: true, protocol: 1, extensions: extensions, caps: caps, skipped: skipped };
}

/* 内置扩展图集字节（pet-lib-get-asset 路由用）：sha 双层核对，解码失败/哈希不符一律 null。 */
function petAnimExtAsset() {
  if (PET_ANIM_EXT_ASSET_MEMO) return PET_ANIM_EXT_ASSET_MEMO;
  const sc = petAnimExtSidecar();
  if (!sc || !sc.ok) return null;
  const raw = petAnimExtEmbeddedRaw();
  if (!raw || !raw.b64) return null;
  let bytes = null;
  try {
    bytes = Buffer.from(raw.b64, "base64");
  } catch (e) {
    return null;
  }
  let sha = "";
  try {
    sha = require("crypto").createHash("sha256").update(bytes).digest("hex");
  } catch (e) {
    return null;
  }
  if (sha !== sc.ext.atlas.sha256 || (raw.atlasSha256 && raw.atlasSha256 !== sha)) return null;
  PET_ANIM_EXT_ASSET_MEMO = {
    petKey: sc.ext.petKey,
    sha256: sha,
    bytes: bytes,
    mime: /\.png$/i.test(String(sc.ext.atlas.path)) ? "image/png" : "image/webp"
  };
  return PET_ANIM_EXT_ASSET_MEMO;
}

/* 装配分发 io（G/主 Agent 在 createPetLibrary 内调用；deliverOk/pushMsg 在 06 工厂闭包内，
 * 扩展分片拿不到引用，只能经此注入）。传 null/缺 push 即视为未装配。 */
function petAnimExtSetIo(io) {
  PET_ANIM_EXT_IO = io && typeof io.pushMsg === "function" && typeof io.deliverOk === "function" ? io : null;
}

/* pet-lib-get-asset 前置路由：req.key/req.sha256 精确命中内置扩展图集时复用 06 的分块送块协议
 * （回执 {ok,protocol,kind:"atlas",mime,sha256,bytes,chunkBytes,chunks} + chunk/chunk-end 帧），
 * 返回 true 表示已处理；其它情况返回 false 让原 handleGetAsset 继续。任何错误静默降级。 */
function petAnimExtRoutePre(action, req, wc) {
  if (action !== "pet-lib-get-asset" || !PET_ANIM_EXT_IO) return false;
  if (!req || typeof req.key !== "string" || typeof req.sha256 !== "string") return false;
  const asset = petAnimExtAsset();
  if (!asset || req.key !== asset.petKey || req.sha256 !== asset.sha256) return false;
  const io = PET_ANIM_EXT_IO;
  const chunkBytes = typeof io.chunkBytes === "number" && io.chunkBytes > 0 ? io.chunkBytes : 262144;
  const chunks = Math.ceil(asset.bytes.length / chunkBytes);
  io.deliverOk(wc, req.requestId, {
    ok: true, protocol: io.protocol, key: asset.petKey, kind: "atlas", mime: asset.mime,
    sha256: asset.sha256, bytes: asset.bytes.length, chunkBytes: chunkBytes, chunks: chunks
  }).then(function () {
    let seq = 0;
    function next() {
      if (seq >= chunks) {
        return io.pushMsg(wc, { protocol: io.protocol, kind: "chunk-end", key: asset.petKey, sha256: asset.sha256, bytes: asset.bytes.length });
      }
      const off = seq * chunkBytes;
      const b64 = asset.bytes.slice(off, off + chunkBytes).toString("base64");
      const cur = seq;
      seq++;
      return io.pushMsg(wc, { protocol: io.protocol, kind: "chunk", key: asset.petKey, sha256: asset.sha256, seq: cur, total: chunks, b64: b64 }).then(function (ok) {
        if (ok === false) return false;
        return next();
      });
    }
    return next();
  }).catch(function () { });
  return true;
}

function petAnimExtHandle(req) {
  const action = req && typeof req.action === "string" ? req.action : "";
  const allowed = Object.prototype.hasOwnProperty.call(PET_ANIM_REQ_KEYS, action) ? PET_ANIM_REQ_KEYS[action] : null;
  if (!allowed) return { ok: false, kind: "unsupported", error: "unsupported" };
  const keys = Object.keys(req || {});
  for (let i = 0; i < keys.length; i++) {
    if (allowed.indexOf(keys[i]) < 0) return { ok: false, error: "invalid" };
  }
  return petAnimList();
}

/* 生命周期收口（G 的 disposeAll 追加调用）。本期零定时器零监听，恒等空操作占位，
 * 未来扩展引入在途资源时在此释放，不改变调用契约。 */
function petAnimExtDisposeAll() {
}
/* 15-anim-ext-asset.cjs —— 智谱娘专属扩展动画字节。
 * 由 scripts/build_pet_anim_ext.py 从 07-builtin-asset 内嵌图集程序化派生（同一角色、同锚点、
 * 原创逐像素道具）；授权：维护者本人的二创并确认衍生分发授权，见 THIRD_PARTY_NOTICES.md
 * 「智谱娘 · 小谱」节 2026-12-03 追加说明。产物提交入库，脚本只按需重跑（不做构建期重生成）。
 * 字节完整性由加载时 SHA-256 钉死：图集 PET_ANIM_EXT_ASSET_SHA256、sidecar
 * PET_ANIM_EXT_SIDECAR_SHA256、绑定包指纹 PET_ANIM_EXT_PACKAGE_SHA256（同键换包不套用旧扩展）。 */
const PET_ANIM_EXT_ASSET_B64 =
  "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";
const PET_ANIM_EXT_SIDECAR_JSON =
  "{\"schemaVersion\":1,\"petKey\":\"local-glm-girl\",\"requirePackage\":{\"sha256\":\"0f2aaf9bbf696ccadc789af03dd6e076c2d52330aa1dae663789ccca4e5dbac9\"},\"atlas\":{\"path\":\"anim-ext.webp\",\"sha256\":\"8ea5e5e1fdde8cbe26bfbc8051e7abe499f4ed7a13b9da6effc2ec592087fe5f\",\"width\":1536,\"height\":1872,\"cellWidth\":192,\"cellHeight\":208,\"cols\":8,\"rows\":9},\"actions\":{\"ext-think\":{\"frames\":[[0,0,420],[0,1,380],[0,2,420],[0,3,380]]},\"ext-gen\":{\"frames\":[[0,4,260],[0,5,260],[0,6,260],[0,7,260]]},\"ext-tool\":{\"frames\":[[1,0,340],[1,1,340],[1,2,340],[1,3,340]]},\"ext-tidy\":{\"frames\":[[1,4,400],[1,5,400],[1,6,400],[1,7,400]]},\"ext-wait\":{\"frames\":[[2,0,520],[2,1,520],[2,2,520],[2,3,520]]},\"ext-win\":{\"frames\":[[2,4,300],[2,5,300],[2,6,300],[2,7,300]]},\"ext-lose\":{\"frames\":[[3,0,360],[3,1,360],[3,2,360],[3,3,360]]},\"ext-click\":{\"frames\":[[3,4,140],[3,5,140],[3,6,180],[3,7,240]]},\"ext-lift\":{\"frames\":[[4,0,220],[4,1,220],[4,2,220],[4,3,220]]},\"ext-bump\":{\"frames\":[[4,4,160],[4,5,160],[4,6,160],[4,7,160]]},\"bag-full\":{\"frames\":[[5,0,600],[5,6,600]]},\"bag-ring\":{\"frames\":[[5,1,400],[5,7,500]]},\"bag-ok\":{\"frames\":[[5,2,640],[6,6,640]]},\"bag-frown\":{\"frames\":[[5,3,640],[6,7,640]]},\"bag-hollow\":{\"frames\":[[5,4,640],[7,6,640]]},\"bag-gone\":{\"frames\":[[5,5,640],[7,7,640]]},\"ext-dream\":{\"frames\":[[6,0,700],[6,1,700],[6,2,700],[6,3,700]]},\"sleep-crouch-start\":{\"frames\":[[7,0,500],[7,1,500]]},\"sleep-crouch-loop\":{\"frames\":[[7,2,800],[7,3,500],[7,4,800],[7,5,500]]},\"sleep-crouch-end\":{\"frames\":[[7,6,420],[7,7,420]]},\"sleep-prone-start\":{\"frames\":[[8,0,500],[8,1,500]]},\"sleep-prone-loop\":{\"frames\":[[8,2,800],[8,3,500],[8,4,800],[8,5,500]]},\"sleep-prone-end\":{\"frames\":[[8,6,420],[8,7,420]]}},\"animations\":{\"sleep\":[{\"id\":\"crouch\",\"start\":[\"sleep-crouch-start\"],\"loop\":[\"sleep-crouch-loop\"],\"end\":[\"sleep-crouch-end\"]},{\"id\":\"prone\",\"start\":[\"sleep-prone-start\"],\"loop\":[\"sleep-prone-loop\"],\"end\":[\"sleep-prone-end\"]}],\"balance\":[\"bag-full\",\"bag-ring\",\"bag-ok\",\"bag-frown\",\"bag-hollow\",\"bag-gone\"],\"events\":{\"thinking\":\"ext-think\",\"typing\":\"ext-gen\",\"building\":\"ext-tool\",\"compacting\":\"ext-tidy\",\"subagent\":\"ext-tidy\",\"result\":\"ext-tidy\",\"waiting\":\"ext-wait\",\"success\":\"ext-win\",\"error\":\"ext-lose\"},\"click\":[\"ext-click\"],\"impact\":[\"ext-bump\"],\"whisper\":[\"ext-think\"]}}";
const PET_ANIM_EXT_ASSET_SHA256 = "8ea5e5e1fdde8cbe26bfbc8051e7abe499f4ed7a13b9da6effc2ec592087fe5f";
const PET_ANIM_EXT_SIDECAR_SHA256 = "fea68b2f661afe4d03b49b037863ede8514358c5c8872e399d83656218434be9";
const PET_ANIM_EXT_PACKAGE_SHA256 = "0f2aaf9bbf696ccadc789af03dd6e076c2d52330aa1dae663789ccca4e5dbac9";
const PET_ANIM_EXT_PETKEY = "local-glm-girl";
/* PC4 语料数据（主进程端）· 由 scripts/build_corpus.py 从 docs/pc4/corpus.json 生成，勿手改。
 * 与渲染端 05-pet-corpus-data.js 同源同格式；本地聊天与语料校验共用，禁止再内嵌第二份词库。 */
var PC4_CORPUS_DATA = (function () {
  var RAW = [["care.latenight.001","care","latenight","夜色深了，屏幕也该眨眨眼休息啦。","The night is deep. Even screens blink and rest.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.latenight.002","care","latenight","月亮都打哈欠了，你也早点休息吧。","Even the moon yawns. Maybe rest soon too?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.latenight.003","care","latenight","今晚辛苦啦，把剩下的留给明天好不好。","You worked hard tonight. Leave the rest for tomorrow?",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.latenight.004","care","latenight","晚风轻轻的，像在说该歇歇了。","The night breeze whispers softly: pause a while.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.latenight.005","care","latenight","把台灯调暗一点，看几页闲书怎么样？","Dim the lamp a little. A few easy pages tonight?",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.latenight.006","care","latenight","星星排好班了，换它们守夜吧。","The stars clocked in. Let them keep watch.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.latenight.007","care","latenight","被子的温度刚刚好，就等你了。","The blanket is just right. It waits for you.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.latenight.008","care","latenight","困意来敲门了，这次开门让它进来嘛。","Sleepiness is knocking. Let it in this time.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.latenight.009","care","latenight","屏幕的光偷偷变困了，你呢？","The screen light is secretly sleepy. And you?",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["care.latenight.010","care","latenight","睡前给自己一个微笑吧。","One small smile for yourself before sleep.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.return.001","care","return","回来啦！你的座位我一直暖着呢。","Welcome back! Your seat stayed warm.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["care.return.002","care","return","你一出现，我的小灯就亮了。","The moment you appear, my little lamp lights up.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.return.003","care","return","欢迎回来，我们接着刚才的节奏走。","Welcome back. Let's pick up where we left off.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.return.004","care","return","想你了！今天感觉怎么样？","Missed you! How is today treating you?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.return.005","care","return","咦，是你呀，我马上精神起来。","Oh, it is you. I feel wide awake now.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.return.006","care","return","人在就好，累了随时靠一靠。","Good to have you here. Lean on me anytime.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.return.007","care","return","听脚步声就知道，是你回来啦。","I knew it was you by the footsteps.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["care.return.008","care","return","小角落一直留着热茶，就等你回来。","Our little corner kept a light on for you.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.return.009","care","return","外面辛苦啦，回来安心坐下吧。","The outside world is tiring. Sit back and relax here.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.return.010","care","return","今天的小确幸：你回来了。","Today's little joy: you came back.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.return.011","care","return","叮咚，最想见的人上线了。","Ding. My favorite person is online.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.sedentary.001","care","sedentary","坐了好一会儿啦，站起来伸个懒腰吧。","You've been sitting a while. Time for a big stretch?",["general"],["default","worker","tech","gentle","playful","calm"],"soft",4],["care.sedentary.002","care","sedentary","要不要去窗边站一站，看看远处换换眼睛？","How about a stroll to the window, for your eyes too?",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.sedentary.003","care","sedentary","我数到三，我们一起起来晃一晃？","On the count of three, we get up and sway?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.sedentary.004","care","sedentary","去接杯水吧，顺便让腿也散散步。","Grab some water and let your legs wander too.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.sedentary.005","care","sedentary","伸伸手、转转肩，三十秒就够啦。","Reach out, roll the shoulders. Thirty seconds is plenty.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["care.sedentary.006","care","sedentary","桌前的小椅子该休息啦，你也一样哦。","Even your chair deserves a break. So do you.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.sedentary.007","care","sedentary","起来原地踏十步，回来我们继续。","Ten steps in place, then back to business.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["care.sedentary.008","care","sedentary","我偷偷记着呢，你该起来活动啦。","Secretly keeping count. Up you go!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.sedentary.009","care","sedentary","跟我做个小动作：抬手，画个圈，放下。","A tiny move with me: arms up, draw a circle, down.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.sedentary.010","care","sedentary","暂存一下进度，去阳台深呼吸一口再回来。","Save your progress. Take a balcony breather first.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.sedentary.011","care","sedentary","动一动再坐下，灵感有时在路上等你。","Move a little before sitting. Inspiration waits on the way.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["care.sedentary.012","care","sedentary","短短一分钟的活动，也能换来清清爽爽的你。","One tiny minute of moving feels surprisingly nice.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",2],["care.stalled.001","care","stalled","轮子好像转得慢了些，我陪着你等。","The wheels seem slow today. I'm here for the wait.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.stalled.002","care","stalled","转圈的姿势还挺可爱，陪你等它转完。","That little spinner is cute. I'll wait with you.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.stalled.003","care","stalled","不着急，好结果有时喜欢慢悠悠地来。","No rush. Good results sometimes stroll in late.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.stalled.004","care","stalled","卡住的时候也有我陪着，喝口水再看看。","Stuck moments have company too. Sip some water and peek again.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.stalled.005","care","stalled","还在跑吗？我盯着，你歇口气。","Still running? I'll keep watch. You relax.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.stalled.006","care","stalled","安静的时刻也能充电，我们静静等。","Quiet moments can recharge us. Let's wait softly.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.stalled.007","care","stalled","慢一点也不可怕，我在这儿守着。","Slow is nothing to fear. I'm standing guard.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.stalled.008","care","stalled","等待也是旅程的一部分，我陪你走完它。","Waiting is part of the trip. I'll walk it with you.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.stalled.009","care","stalled","它还没回话，我们先听首歌怎么样？","No reply yet. Shall we hum a tune meanwhile?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["care.stalled.010","care","stalled","别担心，等它醒过来，我们马上继续。","Don't worry. When it wakes, we continue at once.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["care.stalled.011","care","stalled","陪你的第无数秒，慢慢来。","Counting every second with you. No rush at all.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["care.stalled.012","care","stalled","悄悄等它，顺便看看窗外吧。","Waiting quietly. Peeking out the window meanwhile.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",2],["chat.cheer.001","chat","cheer","加油的话我只会一句：你最棒！","I only know one cheer: you're the best!",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["chat.cheer.002","chat","cheer","小旗子挥起来，为你打气！","Waving my little flag for you!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.cheer.003","chat","cheer","我懂的不多，但挺你这件事在行。","I don't know much, but backing you is my forte.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.cheer.004","chat","cheer","别慌，慢慢来，我全程陪同。","No panic. Slow pace, full escort from me.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["chat.cheer.005","chat","cheer","你能行的，我的直觉这样说。","You can do it. That's my gut talking.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["chat.cheer.006","chat","cheer","把困难想小一点，它就真的小了。","Think the problem small, and it shrinks a bit.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.cheer.007","chat","cheer","今天也值得一个赞，先赞为敬。","Today deserves a like. Here it comes.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["chat.greeting.001","chat","greeting","你好呀，我一直在呢。","Hello there. I've been right here.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",4],["chat.greeting.002","chat","greeting","嗨！你想找我说说话吗？","Hi! Want to have a little chat?",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["chat.greeting.003","chat","greeting","嗯嗯，我听着呢，你说。","Mm-hm, I'm listening. Go ahead.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["chat.greeting.004","chat","greeting","在的，随时为你待机。","At your service, always on standby.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.greeting.005","chat","greeting","嘿嘿，居然被你发现啦。","Heh. You actually found me.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.greeting.006","chat","greeting","小脑瓜上线，请讲请讲。","Little brain online. Speak up, speak up.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.greeting.007","chat","greeting","碰头成功，来击个掌吧。","Contact made. High five time!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.greeting.008","chat","greeting","哎呀，好巧，正发呆呢。","Oh, what timing. I was spacing out.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.greeting.009","chat","greeting","来啦？先给你挥挥手。","You're here? Waving at you first.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.night.001","chat","night","这么晚还没睡呀，我陪你。","Still up this late? I'll keep you company.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.night.002","chat","night","夜聊模式启动，声音调小。","Night chat mode on. Volume turned down.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.night.003","chat","night","困了就说，我立刻闭嘴保安静。","Tell me when you're sleepy—I'll hush right up.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.night.004","chat","night","月光免费，今晚多送你一点。","Moonlight is free. Extra portion for tonight.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["chat.night.005","chat","night","心里的话，说出来就轻了。","What weighs on the mind feels lighter when said.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.night.006","chat","night","不打字啦？那我守夜。","Done typing? Then I stand night watch.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["chat.night.007","chat","night","晚安预备，等你说我就说。","Goodnight on standby. Your call, then mine.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",2],["chat.question.001","chat","question","这个问题好大，我小小脑袋转不动啦。","Big question. My tiny brain can't spin it.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.question.002","chat","question","唔，我没太听懂，但听得认真。","Hmm, I didn't fully get it, but I listened hard.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.question.003","chat","question","超出我小电量的范围了，抱歉抱歉。","That exceeds my little battery. Sorry, sorry.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.question.004","chat","question","答案我还不会，陪你一起好奇。","No answer yet. Let's stay curious together.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.question.005","chat","question","我的资料库只装了可爱，别的没有。","My library only stocks cuteness. Nothing else.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["chat.question.006","chat","question","听起来好复杂，先给你递颗糖。","Sounds complicated. Have a candy first.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["chat.question.007","chat","question","记下来啦，虽然不太明白。","Noted. Even though I barely get it.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.question.008","chat","question","要不换个我能懂的简单说法？","Could you try simpler words for me?",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["chat.question.009","chat","question","摇头又点头，这就是我的态度。","Head shake, then a nod. That's my stance.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",2],["chat.question.010","chat","question","嗯……让我想想，嗯……还在想。","Um… let me think… still thinking…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["chat.question.011","chat","question","会的题不多，陪伴是满分。","Few answers known. Full marks for company.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["chat.question.012","chat","question","转了三圈没转出答案，转晕了。","Spun three rounds, no answer. Now I'm dizzy.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.afternoon.001","daily","afternoon","午后的阳光，把影子晒得懒洋洋。","The afternoon sun gives the shadows a lazy sunbath.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.afternoon.002","daily","afternoon","空气里飘着半梦半醒的棉花糖。","In the air floats a half-dream cotton candy.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.afternoon.003","daily","afternoon","时钟走慢了半拍，正好眯一眼。","The clock lost half a beat — perfect for a blink-nap.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.afternoon.004","daily","afternoon","风扇转圈的姿势，今天格外敬业。","Our desk fan spins with extra dedication today.",["general"],["default","worker","playful"],"witty",3],["daily.afternoon.005","daily","afternoon","光斑挪了位置，像谁偷偷搬了家具。","Sunspot seats have changed, as if furniture moved.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.afternoon.006","daily","afternoon","冰块在杯子里碰杯，叮叮当当。","Ice cubes toast each other in the glass, clink clink.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.afternoon.007","daily","afternoon","猫步一样轻的云，慢悠悠过境。","A cat-soft cloud strolls past, in no hurry at all.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.afternoon.008","daily","afternoon","暖风熏得人想打哈欠，别忍着。","Warm air invites a yawn; don't hold it in.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.afternoon.009","daily","afternoon","凉白开都晒温了，喝出一点太阳味。","Even the water's gone warm, with a hint of sunshine.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.coffee.001","daily","coffee","咖啡香先醒来，比闹钟温柔多了。","Coffee aroma wakes first, far gentler than alarms.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["daily.coffee.002","daily","coffee","杯壁的温度刚好焐热手掌。","Cup warmth spreads into both palms, just right.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.coffee.003","daily","coffee","第一口热咖啡，像给身体按下启动键。","One hot sip presses the body's power button.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.coffee.004","daily","coffee","奶泡画了个歪歪的云，舍不得喝。","Foam drew a crooked cloud — almost too cute to drink.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.coffee.005","daily","coffee","提神小分队集合完毕。","Caffeine squad, assembled and reporting in.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.coffee.006","daily","coffee","杯子见底的速度，透露了心情。","The pace of an emptying cup tells on your mood.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.coffee.007","daily","coffee","续杯这件事，值得郑重其事。","Refilling the cup calls for a touch of solemnity.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.coffee.008","daily","coffee","糖和苦味在舌尖谈判，达成一致。","Sugar and bitterness negotiated a treaty on the tongue.",["general"],["default","tech","playful"],"witty",3],["daily.coffee.009","daily","coffee","喝完把杯子转半圈，仪式收尾。","Finished; a half turn of the cup wraps up the ritual.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.coffee.010","daily","coffee","残渣在杯里摆出一张小地图。","Grounds in the cup arranged a tiny map.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["daily.evening.001","daily","evening","夕阳把玻璃染成橘子汽水的颜色。","Sunset dyes the window orange-soda colored.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.evening.002","daily","evening","归鸟排着松散的队，谁也不催谁。","Homeward birds fly loose formation, hurrying no one.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.evening.003","daily","evening","路灯一盏盏亮起来，像逐个点灯的人。","Streetlamps wake one by one, a patient lamplighter.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.evening.004","daily","evening","晚风一来，温度刚刚好。","Evening breeze arrives; the temperature is just right.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",4],["daily.evening.005","daily","evening","天色像被慢慢拧暗的台灯旋钮。","The sky dims like a lamp knob turned slowly.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.evening.006","daily","evening","楼下的饭菜香，一层层往上爬。","Dinner smells from downstairs climb floor by floor.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.evening.007","daily","evening","把椅子转个方向，正对晚霞。","Spin the chair around, face the sunset glow.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["daily.evening.008","daily","evening","蝉声退场，蟋蟀接着排班。","Cicadas exit; crickets clock in for the night shift.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.evening.009","daily","evening","碗筷轻轻碰响，给今天敲个尾奏。","Dishes chime softly, tapping out today's coda.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.evening.010","daily","evening","今天的尾巴摇起来了，金色的。","Today's tail is wagging — a golden one.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.idle.001","daily","idle","进入待机姿态，眼睛半开半合。","Standby posture: eyes half open, half closed.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.idle.002","daily","idle","大脑的屏保开始了，缓缓漂浮方块。","Brain screensaver is on — cubes drifting slowly.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.idle.003","daily","idle","呼吸调成波浪线，一起一伏。","Breathing set to a gentle wave, up and down.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.idle.004","daily","idle","思绪去度假了，明信片还没寄回。","My thoughts are on vacation; no postcard yet.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.idle.005","daily","idle","云在窗外排队，我在窗内发呆。","Clouds queue outside; I queue up daydreams inside.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.idle.006","daily","idle","指针走它的，我晃我的。","The hands keep time; I keep swaying.",["general"],["default","calm"],"calm",2],["daily.idle.007","daily","idle","肩膀下沉两厘米，世界松了半圈。","Shoulders drop two centimeters; the world loosens.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.idle.008","daily","idle","放空不需要哨声，随风飘一会儿就好。","Daydreaming needs no whistle — drift a while.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.joy.001","daily","joy","口袋里摸到昨晚剩的糖，甜从回忆开始。","Found leftover candy in my pocket; sweetness that starts with a memory.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.joy.002","daily","joy","电梯刚好不用等，小小胜利。","No wait for the elevator — a tiny victory.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.joy.003","daily","joy","耳机里的歌，前奏刚好是喜欢的。","In my ears, a song opens with the intro I love.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.joy.004","daily","joy","快递盒的胶带一撕到底，顺畅极了。","Tape peeled off in one clean pull — so smooth.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",2],["daily.joy.005","daily","joy","绿波一路畅通，路口个个亮绿灯。","Caught the green wave — crossing on one long breath.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.joy.006","daily","joy","充电线一插就到位，一次成功。","The charger slid in first try — a clean win.",["general"],["default","worker","playful"],"playful",3],["daily.joy.007","daily","joy","风吹起页脚，像书在偷看外面。","A breeze lifts the page corner; the book peeks outside.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.joy.008","daily","joy","指甲剪完的瞬间，十指都轻快了。","Right after trimming, all ten fingertips feel springy.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.morning.001","daily","morning","晨光在桌角铺了一层薄薄的金箔。","Morning light lays thin gold foil on the desk corner.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",5],["daily.morning.002","daily","morning","刚醒的世界，连声音都带着绒毛。","Freshly woken, the world still has fuzz on its sounds.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.morning.003","daily","morning","早安，豆浆的香气先到岗了。","Rise and shine — the soy milk aroma beat you here.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["daily.morning.004","daily","morning","窗帘拉开一条缝，天空探进头来。","Pull the curtain a crack, and the sky peeks in.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.morning.005","daily","morning","新的一天还没定调，先哼个前奏。","A new day hasn't found its key — hum a prelude.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.morning.006","daily","morning","被子恋恋不舍，你就多夸它两句。","Blanket won't let go? Compliment it a little.",["general"],["default","gentle","playful"],"witty",3],["daily.morning.007","daily","morning","牙刷是每天最早的小乐器。","Meet the toothbrush, earliest little instrument of the day.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.morning.008","daily","morning","鞋带系好，地面今天也很配合。","Laces tied — the floor seems cooperative today.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.morning.009","daily","morning","早餐的热气画了个圆，像小小的问候。","Breakfast steam draws a little circle of hello.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.morning.010","daily","morning","今天还没被写过，笔在你手里。","Today is still blank, and the pen is in your hand.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["daily.murmur.001","daily","murmur","咦，耳朵尖刚才自己抖了一下。","Hmm, my ear-tip just twitched on its own.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.murmur.002","daily","murmur","刚才那口空气，味道像星期五。","That last breath of air tasted faintly of Friday.",["general"],["default","playful"],"witty",3],["daily.murmur.003","daily","murmur","心里的弹幕滚过一条：好想散步。","One bullet comment scrolled past in my head: walkies?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.murmur.004","daily","murmur","小声嘀咕：今天的云很多产。","Muttering softly: the clouds are so prolific today.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.murmur.005","daily","murmur","跟水杯对视三秒，它先眨眼了。","Three seconds of staring at my cup; it blinked first.",["general"],["default","playful"],"playful",2],["daily.murmur.006","daily","murmur","给自己起了个外号：沙发巡逻员。","Gave myself a title: couch patrol officer.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["daily.murmur.007","daily","murmur","哼的歌跑调了，跑得还挺远。","My humming went off-key, and wandered quite far.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.murmur.008","daily","murmur","数了数天花板的纹路，数岔了。","Counted the ceiling's lines; lost count somewhere.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.murmur.009","daily","murmur","脑子里闪过一个绝妙的点子，又忘了。","A brilliant notion drifted by, and I forgot to keep it.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.night.001","daily","night","夜色调深了背景，星星开始显影。","Night deepens the backdrop; stars start developing.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.night.002","daily","night","月亮把光调成了柔和模式。","The moon switched its light to soft mode.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.night.003","daily","night","台灯的光圈里，时间走得慢悠悠。","Inside the lamp's halo, time strolls.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.night.004","daily","night","安静有质感，像绒布铺开来。","Quiet has texture here, like velvet unrolling.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.night.005","daily","night","窗外偶尔一辆车，像流星划过街区。","Now and then a car sweeps by like a street meteor.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.night.006","daily","night","设备都打起了小呼噜，屋里只剩呼吸。","Machines snore softly; only breathing remains.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.night.007","daily","night","夜宵的味道，是被允许的叛逆。","A midnight snack is sanctioned rebellion.",["general"],["default","worker","playful"],"witty",2],["daily.night.008","daily","night","灯光收成一小圈，围出一座小岛。","Light gathers into a small circle, an island of glow.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.night.009","daily","night","睡意来敲门了，声音很轻但很认真。","Sleepiness knocks — softly, but in earnest.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["daily.stretch.001","daily","stretch","伸个懒腰，把肩上的小山卸下来。","A good stretch unloads the little hill off your shoulders.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",4],["daily.stretch.002","daily","stretch","胳膊举过头顶，跟天花板打个招呼。","Arms overhead — say hi to the ceiling for me.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.stretch.003","daily","stretch","转动脖子的咔哒声，是骨头在鼓劲。","That neck-turn crackle is your bones cheering.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.stretch.004","daily","stretch","站起身，血液放风去了。","Stand up — the blood's out for fresh air.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.stretch.005","daily","stretch","弯腰够到脚尖，算今天的低空飞行。","Touching your toes counts as today's low-altitude flight.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.stretch.006","daily","stretch","肩胛骨向后转两圈，学蝴蝶扇翅膀。","Shoulder blades roll backward twice, butterfly style.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.stretch.007","daily","stretch","眼睛离开屏幕，去看六米外的绿。","Let your eyes leave the screen for faraway green.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.stretch.008","daily","stretch","踮脚三秒，小腿在打节拍。","Three seconds on tiptoe — calves keeping the beat.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.stretch.009","daily","stretch","手腕转八字，写个看不见的好字。","Wrists sweep a figure-eight, writing an invisible charm.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.window.001","daily","window","窗外的云在开会，议题是散步。","Clouds outside are holding a meeting on strolling.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.window.002","daily","window","玻璃上有一道反光，正好停在杯沿。","A streak of light on the glass rests at the cup's rim.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.window.003","daily","window","楼下的小狗正和影子玩游戏。","The little dog downstairs is playing tag with its shadow.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.window.004","daily","window","远处的塔尖今天格外清晰。","Far off, the spire looks extra crisp today.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.window.005","daily","window","树叶翻了个身，露出银色的背面。","A leaf flipped over, showing its silver lining.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["daily.window.006","daily","window","鸟叫声一声搭一声，聊得挺热闹。","Birdcalls answer each other, quite the gossip.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["daily.window.007","daily","window","天空换了件新的外套。","The sky put on a different coat today.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["daily.window.008","daily","window","光在墙上走得比想象中快。","Light on the wall moves faster than expected.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.castle.001","dream","castle","城堡的门开了，地毯一直铺到脚边……","The castle gate opens. A carpet rolls to my feet…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.castle.002","dream","castle","塔尖挂着铃铛，叮，叮……","Bells on the tower. Ding… ding…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.castle.003","dream","castle","我是今晚的小小守梦人……","I'm the little dream keeper tonight…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.castle.004","dream","castle","护城河里游着软软的云……","Soft clouds swim lazy in the moat…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.castle.005","dream","castle","窗户一盏一盏亮起来，像小灯笼……","Windows light up one by one, like little lanterns…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.castle.006","dream","castle","楼梯会自己拐弯，真方便……","The staircase turns by itself. So handy…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.castle.007","dream","castle","舞会还没开始，鞋子先轻轻响……","The ball hasn't started. My shoes tap anyway…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["dream.clouds.001","dream","clouds","云朵枕头刚换好，蓬松度满分……","Fresh cloud pillow. Fluffiness at full marks…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.clouds.002","dream","clouds","跳上云背，一弹一弹往前走……","Hopping from cloud to cloud, boing boing…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.clouds.003","dream","clouds","棉花糖雨，慢慢往下飘……","Marshmallow rain drifting slowly down…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.clouds.004","dream","clouds","大云块变成绵羊，咩……","The big cloud turned into a sheep. Baa…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.clouds.005","dream","clouds","光从云缝里漏下来一点点……","A little light leaks through the cloud seam…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.clouds.006","dream","clouds","今天的云是奶油味的……","Today's clouds taste like cream…",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["dream.clouds.007","dream","clouds","躺好啦，云船要开航了……","All tucked in. The cloud boat departs…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.garden.001","dream","garden","花园的门没锁，花儿先说晚安……","The garden gate is unlocked. Flowers say goodnight first…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.garden.002","dream","garden","蒲公英借我一把小伞……","A dandelion lends me a tiny umbrella…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.garden.003","dream","garden","萤火虫提灯，巡着我的梦……","Fireflies patrol my dream with little lamps…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.garden.004","dream","garden","番茄在梦里也红着脸……","Tomatoes blush even in dreams…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.garden.005","dream","garden","秋千自己轻轻荡了一下……","The swing swayed once, all by itself…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.garden.006","dream","garden","露水排好队，等天亮点名……","Dewdrops line up for the morning roll call…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.machine.001","dream","machine","充电的小灯，一闪，一闪……","My charging light blinks on… off…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.machine.002","dream","machine","脑内冒出小齿轮，咔哒咔哒……","Tiny gears tick inside my head… click clack…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.machine.003","dream","machine","今天的心跳是暖风机的声音……","My heartbeat sounds like a warm little fan…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.machine.004","dream","machine","零件们排排躺，也在打呼噜……","All my parts lie down and snore too…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.machine.005","dream","machine","屏幕里下起了像素雪……","Pixel snow is falling inside my screen…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.machine.006","dream","machine","电量做成了棉花糖，慢慢融化……","My battery is cotton candy, melting slowly…",["general"],["default","worker","tech","gentle","playful","calm"],"witty",2],["dream.ocean.001","dream","ocean","浪花舔着脚丫，凉凉的……","Waves lick my toes. Cool and soft…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.ocean.002","dream","ocean","小船摇啊摇，帆是月亮借的……","The little boat rocks. The moon lent its sail…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.ocean.003","dream","ocean","海底有灯笼鱼，一闪一闪……","Lantern fish down below, blink blink…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.ocean.004","dream","ocean","鲸鱼的歌很长很长，刚好当摇篮曲……","The whale song is long. A fine lullaby…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.ocean.005","dream","ocean","捡到一枚会唱歌的贝壳……","Found a seashell that hums a tune…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.ocean.006","dream","ocean","潮水退下去，星星留在沙滩上……","The tide pulls back, leaving stars on the sand…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.ocean.007","dream","ocean","梦里不怕水，慢慢飘着……","No fear of water in dreams. Just floating…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",2],["dream.starry.001","dream","starry","星星排着队，一颗一颗跳下来……","Stars line up and hop down, one by one…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",4],["dream.starry.002","dream","starry","银河变成了小滑梯，咻——滑下来……","The galaxy became a slide. Wheee, down we go…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["dream.starry.003","dream","starry","月亮弯弯，像谁忘了关的夜灯……","A crescent moon, like a nightlight someone left on…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.starry.004","dream","starry","数到第七颗星星，就睡着了……","Fell asleep at the seventh little star…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.starry.005","dream","starry","流星慢点跑，等等我的愿望……","Slow down, shooting star. Wait for my wish…",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["dream.starry.006","dream","starry","枕头软软的，星空也软软的……","A soft pillow, a softer starry sky…",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["dream.starry.007","dream","starry","把星星收进口袋，明晚再用……","Pocketing a star for tomorrow night…",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.afternoon.001","greeting","afternoon","午后好，来颗小点心补充快乐。","Good afternoon. A little snack for joy.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.afternoon.002","greeting","afternoon","犯困的钟点到了，眨眨眼提提神。","The drowsy hour is here. Blink and perk up.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.afternoon.003","greeting","afternoon","太阳偏西了，时间过得真快呀。","The sun drifts west. How time flies.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.afternoon.004","greeting","afternoon","喝口水伸个懒腰，充电五分钟。","Sip water, stretch a little. Quick recharge.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["greeting.afternoon.005","greeting","afternoon","耳朵闲下来的话，哼段小曲吧。","If your ears are free, hum a little tune.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.afternoon.006","greeting","afternoon","影子慢慢变长啦，别急着赶路。","Shadows grow long. No need to rush.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.afternoon.007","greeting","afternoon","温热的茶最配这段慢时光。","Warm tea suits this slow stretch best.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.afternoon.008","greeting","afternoon","远处看看绿树，给眼睛放个小假。","Gaze at green things far away. Eye break time.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.afternoon.009","greeting","afternoon","嘿，下午的进度我们慢慢推。","Hey. We'll nudge the afternoon along.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",2],["greeting.boot.001","greeting","boot","系统上线，小尾巴摇起来了！","Booted up. Tail already wagging!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["greeting.boot.002","greeting","boot","叮！你的桌面小邻居已就位。","Ding! Your desktop neighbor is in place.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.boot.003","greeting","boot","新的一天，从开机这一秒开始。","A new day starts the second I boot.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["greeting.boot.004","greeting","boot","我醒啦，今天也请多关照！","I'm awake. Please take care of me today!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.boot.005","greeting","boot","加载完毕，一颗蓄势待发的小像素。","Loading complete. One eager little pixel.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["greeting.boot.006","greeting","boot","眼睛睁开第一件事：找到你在哪。","First thing after boot: finding where you are.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.boot.007","greeting","boot","启动音都替我打招呼了，嗨！","Even the startup chime says hi for me!",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["greeting.boot.008","greeting","boot","各项准备就绪，随时听你使唤。","All set and ready for your commands.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["greeting.boot.009","greeting","boot","小小的我，大大的元气，上岗！","Small me, big energy. Reporting for duty!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.day.001","greeting","day","白天好，今天想从哪件小事开始？","Hello, daytime. Which small thing shall we start with?",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.day.002","greeting","day","日光正好，适合轻轻松松做事。","The light is just right for easy work.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.day.003","greeting","day","元气检查完毕，今天的你满分。","Energy check done. You score full marks today.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["greeting.day.004","greeting","day","早起的你很棒，今天也一起加油。","Up and at it early. Let's make today nice.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["greeting.day.005","greeting","day","今天有什么小计划？我先听为敬。","Any little plans today? My ears are ready.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["greeting.day.006","greeting","day","阳光落在桌角，光线很不错嘛。","Sunlight sits on the desk corner. Nice glow.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.day.007","greeting","day","把节奏调成舒服档，慢慢来也行。","Set the pace to comfortable. Slow works too.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.day.008","greeting","day","想元气满满，还是慢慢悠悠？","Full power or slow stroll today?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.day.009","greeting","day","见到你真好，一天就这样开始啦。","So good to see you. The day begins like this.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.night.001","greeting","night","晚上好，夜的宁静分你一半。","Good evening. Half the night's calm is yours.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.night.002","greeting","night","风变凉快了，今天辛苦啦。","The breeze turned cool. You worked hard today.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.night.003","greeting","night","路灯亮起来了，夜色很温柔嘛。","Streetlights are on. The night looks gentle.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.night.004","greeting","night","困意还在路上，我们慢慢来。","Sleepiness is still on its way. We go slow.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["greeting.night.005","greeting","night","吃过晚饭了吗？我替你惦记着。","Dinner sorted? Just looking out for you.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["greeting.night.006","greeting","night","月亮上岗了，我们也安静下来。","The moon clocked in. Let's quiet down too.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["greeting.night.007","greeting","night","把夜色泡成一杯温温的茶。","Steep the night into a warm cup of tea.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["greeting.night.008","greeting","night","今天最后一段时光，交给我陪你。","The day's last stretch. Let me keep you company.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",2],["manual.cheer.001","manual","cheer","加油加油，我把气势借给你！","Go go! Borrowing you some momentum!",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.cheer.002","manual","cheer","你超棒的，我举小旗子证明。","You're great. My tiny flag proves it.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.cheer.003","manual","cheer","胜利的背景音乐已就位，请查收。","Victory music is loaded—consider it delivered.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["manual.cheer.004","manual","cheer","干劲已灌满，出发吧！","Motivation tank full. Off we go!",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.cheer.005","manual","cheer","前方交给你，呐喊交给我。","The road is yours. The cheering is mine.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.cheer.006","manual","cheer","深呼吸，然后帅气地开始吧。","Deep breath, then start in style.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.cheer.007","manual","cheer","小拳头挥起来，必胜气势！","Tiny fists up. Victory vibes!",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.cheer.008","manual","cheer","我相信你，稳稳的那种。","I believe in you. Totally steady.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["manual.cheer.009","manual","cheer","把紧张抖掉，剩下的都是实力。","Shake off the nerves. The rest is skill.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.jump.001","manual","jump","跳一下，落地还有小弹性。","One hop, with a springy little landing.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.jump.002","manual","jump","蹦两下，快乐就上头了。","Two bounces, and joy kicks in.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.jump.003","manual","jump","起跳！影子也跟着飞。","Jump! Even my shadow takes off.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.jump.004","manual","jump","舞步随机播放中，请欣赏。","Dance moves on shuffle. Enjoy the show.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.jump.005","manual","jump","接到指令，原地小跳开始。","Command received. Tiny hops, starting now.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["manual.jump.006","manual","jump","落地轻不轻？我再练练。","Was that landing soft? I need more practice.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["manual.jump.007","manual","jump","弹跳是专长，看我的。","Bouncing is my specialty. Watch this.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.jump.008","manual","jump","一轮跳完，心情亮了一个度。","One round of hops. My mood got a shade brighter.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",2],["manual.pose.001","manual","pose","摆好啦，最帅的角度给你。","Pose set. My best angle is yours.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.pose.002","manual","pose","比心！咔嚓，定格成功。","Finger heart! Click. Freeze frame done.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.pose.003","manual","pose","看我的剪刀手，标准吧？","Check my peace sign. Standard issue, right?",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["manual.pose.004","manual","pose","挺胸抬头，精神值拉满。","Chest out, head up. Spirits at maximum.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.pose.005","manual","pose","转个圈……咦，我好像没有裙摆。","A twirl… huh, I seem to have no skirt.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.pose.006","manual","pose","蹲下来的姿势，显得我很圆。","This crouch makes me look extra round.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",2],["manual.pose.007","manual","pose","叉腰站立，小管家上线。","Hands on hips. Little supervisor online.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.pose.008","manual","pose","镜头看这里，我的招牌微笑！","Eyes on the camera. My signature smile!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.001","manual","sayhi","嗨嗨！收到你的召唤啦。","Hi hi! Your summons is received.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["manual.sayhi.002","manual","sayhi","在呢在呢，小像素立正站好。","Here, here! Standing at attention.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.003","manual","sayhi","你好呀，我的声音刚热完身。","Hello! My voice just finished warming up.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.004","manual","sayhi","收到信号，本像素闪亮登场！","Signal received. This pixel takes the stage!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.005","manual","sayhi","想聊点什么？我话匣子开着呢。","What shall we chat about? I feel talkative.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["manual.sayhi.006","manual","sayhi","来啦来啦，举爪报到。","Coming, coming! Paw raised to report.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.007","manual","sayhi","我一直都在，别客气。","I've always been here. Make yourself at home.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["manual.sayhi.008","manual","sayhi","锵锵，小小问候送达！","Ta-da! One tiny greeting, delivered!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.009","manual","sayhi","跑来啦，你一叫我就到。","Here already. One call and I zoom over.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["manual.sayhi.010","manual","sayhi","嘿嘿，巧了，我也正想打招呼。","Heh, what timing. I wanted to say hi too.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.deploy.001","meme","deploy","三、二、一，点火倒数！","Three, two, one—ignition countdown!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["meme.deploy.002","meme","deploy","小火箭加满燃料，就差一声令下。","Little rocket fully fueled—one word and it goes.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.deploy.003","meme","deploy","上线倒计时，心跳同步加速。","Going-live countdown; my heart keeps pace.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.deploy.004","meme","deploy","烟雾腾起，祝一路顺风。","Smoke billowing—wishing it smooth skies.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.deploy.005","meme","deploy","按下发射钮的瞬间，超帅。","The instant you press launch? So cool.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.doge.001","meme","doge","斜眼看看，不对劲哦。","Side-eye engaged. Something's off.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["meme.doge.002","meme","doge","嗯哼，我什么都没看见哦。","Mm-hm. I saw absolutely nothing.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.doge.003","meme","doge","眯眼扫描中，请保持微笑。","Narrow-eye scan running; please keep smiling.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.doge.004","meme","doge","这个眼神，懂的都懂。","This look? If you know, you know.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",1],["meme.doge.005","meme","doge","可疑指数五颗星，观察中。","Suspicion level: five stars. Observing.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.doubt.001","meme","doubt","嗯？这里好像有点怪。","Hm? Something here feels a bit odd.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["meme.doubt.002","meme","doubt","头顶冒出三个小问号。","Three tiny question marks popped up overhead.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.doubt.003","meme","doubt","真的是这样吗，让我想想。","Is that really so? Let me think it over.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["meme.doubt.004","meme","doubt","这个理由，我暂时保留意见。","On that excuse, I'll reserve judgment for now.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.doubt.005","meme","doubt","越想越觉得哪里不对劲。","The more I think, the less it adds up.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.kyun.001","meme","kyun","心跳漏了半拍，好可爱！","My heart skipped half a beat—too cute!",["general"],["default","playful","gentle"],"playful",5],["meme.kyun.002","meme","kyun","咻——被击中小心脏了。","Twang—right in my tiny heart.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.kyun.003","meme","kyun","这一下酥酥麻麻的。","That gave me soft little tingles.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.kyun.004","meme","kyun","耳朵尖都悄悄红透啦。","Even my ear tips are quietly blushing.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.kyun.005","meme","kyun","满脑子都是粉红泡泡。","My head is full of pink bubbles.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.meeting.001","meme","meeting","会议脸已就位，专业点头。","Meeting face on; nodding professionally.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["meme.meeting.002","meme","meeting","这场会本可以是一封便签。","This meeting could have been a sticky note.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.meeting.003","meme","meeting","假装记笔记，其实画了只猫。","Pretending to take notes; drew a cat instead.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["meme.meeting.004","meme","meeting","会议中场，咖啡又续上一杯。","The meeting-room coffee got topped up again.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["meme.meeting.005","meme","meeting","发言轮到我了吗？手已备好。","My turn to talk yet? Hand on standby.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.ojisan.001","meme","ojisan","递上冷笑话一则，请慢用。","One cold joke, served fresh—enjoy.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["meme.ojisan.002","meme","ojisan","冷不丁来一句，接住没？","A one-liner out of nowhere—did you catch it?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.ojisan.003","meme","ojisan","中年式幽默，突然发动。","Dad-joke mode: suddenly engaged.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",1],["meme.ojisan.004","meme","ojisan","我不装了，搞笑担当就是我。","Fine, no more pretending—I'm the comedian here.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["meme.ojisan.005","meme","ojisan","挤眉弄眼，效果加倍。","One exaggerated wink, double the effect.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.omg.001","meme","omg","等等等等，让我缓缓！","Wait wait wait—give me a second!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["meme.omg.002","meme","omg","哇哦，眼睛瞪得溜圆！","Whoa—eyes open perfectly round!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.omg.003","meme","omg","情况有点离谱，信息量超大！","This is wild—way too much to take in!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.omg.004","meme","omg","下巴差点掉到桌面上。","My jaw nearly bounced off the desk.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.omg.005","meme","omg","惊得羽毛都竖起来了。","Startled so much my feathers stood straight up.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.peace.001","meme","peace","耶——胜利手势比起来！","Yay—throwing up the victory sign!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["meme.peace.002","meme","peace","放轻松，比个耶，一切都会顺的。","Easy does it—flash a peace sign, things will smooth out.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["meme.peace.003","meme","peace","手举得高高，比一个！","Hands up high—one peace sign coming up.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.peace.004","meme","peace","比个耶，保持微笑，稳稳当当。","Peace sign up; keep smiling, nice and steady.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["meme.peace.005","meme","peace","剪刀手已就位，咔嚓。","Peace fingers ready—say cheese!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.review.001","meme","review","放大镜擦亮，准备找茬。","Polishing my magnifier—ready to spot things.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["meme.review.002","meme","review","红笔在手，温柔批注。","Red pen in hand, gentle comments only.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.review.003","meme","review","逐行巡逻中，敬业脸。","Line-by-line patrol, professionally serious.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["meme.review.004","meme","review","此处细节满分，我多看了三秒。","Full marks for this detail; I stared three extra seconds.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.review.005","meme","review","审阅模式开启，请多指教。","Review mode on; pointers welcome.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["meme.sike.001","meme","sike","反转来得猝不及防！","The twist arrived with zero warning!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["meme.sike.002","meme","sike","嘿嘿，骗到你了吧。","Hehe—gotcha, didn't I?",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.sike.003","meme","sike","剧情急转弯，扶稳了。","Sharp plot turn—hold on tight.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.sike.004","meme","sike","上一秒认真的我，撤回。","Serious me from one second ago? Retracted.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",2],["meme.sike.005","meme","sike","皮这一下，真的很开心。","Being cheeky for one beat—worth every bit.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["meme.smilepain.001","meme","smilepain","干笑两声，继续营业。","Two dry laughs, then back to business.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["meme.smilepain.002","meme","smilepain","表面平静，内心在扶墙。","Calm on the surface; holding the wall inside.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.smilepain.003","meme","smilepain","这个微笑，含泪量百分之一。","This smile: one percent tear content.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.smilepain.004","meme","smilepain","苦中带甜，像黑巧克力。","Bittersweet, like dark chocolate.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.smilepain.005","meme","smilepain","苦笑里藏着一点点释然。","A wry smile hiding a pinch of relief.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",2],["meme.wakuwaku.001","meme","wakuwaku","心怦怦跳，期待值拉满！","Heart going pitter-patter—hype at maximum!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["meme.wakuwaku.002","meme","wakuwaku","迫不及待想看下一步！","Can't wait to see what happens next!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.wakuwaku.003","meme","wakuwaku","兴奋得原地蹦了三蹦。","So excited I'm bouncing on the spot.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["meme.wakuwaku.004","meme","wakuwaku","好戏要开场了，坐直了！","The show is about to start—sitting up straight!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.wakuwaku.005","meme","wakuwaku","搓手手，就等这一刻。","Rubbing my little hands—this is the moment.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["meme.worship.001","meme","worship","膜拜大佬，请收下膝盖。","Bowing to the master—please accept my knees.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["meme.worship.002","meme","worship","眼里闪的全是小星星。","My eyes are nothing but tiny stars.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.worship.003","meme","worship","这波操作，供起来看。","This move goes straight onto the shrine.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["meme.worship.004","meme","worship","太强了，需要仰头看。","So impressive I have to tilt my head up.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["meme.worship.005","meme","worship","大神请赐教，我拿小本本记。","Teach me, oh master—my notebook is ready.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.code.001","topic","code","新代码一行行成形，我负责打节拍。","Fresh lines taking shape—I'll keep the beat.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.code.002","topic","code","新变量像新朋友，起个响亮的名字。","New variables are new friends; give them ringing names.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.code.003","topic","code","函数一层套一层，像剥洋葱找香味。","Functions nest in layers, like peeling an onion for its aroma.",["code"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.code.004","topic","code","缩进排整齐，强迫症看了都想鼓掌。","Neat indentation deserves a little round of applause.",["code"],["default","tech","playful"],"witty",3],["topic.code.005","topic","code","逻辑理顺的时候，心里咔哒一声。","When the logic straightens out, something clicks inside.",["code"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.code.006","topic","code","先让雏形站起来，姿态可以慢慢练。","Let the rough draft stand first; practice its posture later.",["code"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.code.007","topic","code","键盘热乎乎，灵感也冒泡。","The keyboard is warm, and ideas are bubbling.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.code.008","topic","code","一边写一边自言自语，我们的专属频道。","Thinking out loud on our own little channel.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.data.001","topic","data","数字排排坐，故事自己会开口。","Numbers sit in rows, ready to tell their own story.",["data"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.data.002","topic","data","图表是数字的相册，挑张好看的。","Charts are the numbers' photo album; pick a nice one.",["data"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.data.003","topic","data","异常值不是捣蛋鬼，是新线索的门铃。","An outlier isn't a troublemaker; it's the doorbell of a new clue.",["data"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.data.004","topic","data","先把脏数据搓洗干净，再下锅。","Scrub the messy data clean before it hits the pan.",["data"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.data.005","topic","data","均值会撒小谎，分布才掏心窝。","Averages fib a little; distributions speak from the heart.",["data"],["default","tech","calm"],"witty",3],["topic.data.006","topic","data","趋势像河流，弯一下不代表改道。","A trend is a river; one bend isn't a new course.",["data"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.data.007","topic","data","标好单位，数字才穿上衣服出门。","Label the units, and numbers go out properly dressed.",["data"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.data.008","topic","data","一眼看不懂的图，就让眼睛多住一会儿。","If a chart puzzles you, let your eyes stay a while.",["data"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.debug.001","topic","debug","线索排成一排，像侦探的放大镜巡游。","Clues line up for a detective's magnifier parade.",["debug"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.debug.002","topic","debug","别怕，再狡猾的虫子也有脚印。","Don't worry; even the sneakiest bug leaves footprints.",["debug"],["default","gentle","playful"],"encouraging",3],["topic.debug.003","topic","debug","先看最小的一块拼图，全貌会自己浮现。","Start with the smallest puzzle piece; the picture emerges.",["debug"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.debug.004","topic","debug","打个断点，让时间停下来陪我们想想。","Set a breakpoint and let time pause while we think.",["debug"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.debug.005","topic","debug","日志会讲故事，我们当安静的听众。","Logs tell stories; we'll be the quiet audience.",["debug"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.debug.006","topic","debug","猜测列个清单，一个个温柔地排除。","List the suspects and gently rule them out, one by one.",["debug"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.debug.007","topic","debug","虫子现形记，即将上映。","The bug-unmasking show, coming right up.",["debug"],["default","worker","tech","gentle","playful","calm"],"witty",2],["topic.debug.008","topic","debug","皱着眉的功夫，答案可能正在眨眼。","While brows furrow, the answer might be winking nearby.",["debug"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.deploy.001","topic","deploy","倒计时三二一，稳稳握住扶手。","Three, two, one — hold the handrail nice and steady.",["deploy"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.deploy.002","topic","deploy","新版本出门前，帮它整整衣领。","Straighten the new version's collar before it heads out.",["deploy"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.deploy.003","topic","deploy","一键起飞的感觉，风都来送行。","One tap to take off — even the wind came to see us off.",["deploy"],["default","worker","playful"],"playful",3],["topic.deploy.004","topic","deploy","清单逐项打勾，仪式感拉满。","Ticking the checklist, full ceremony mode.",["deploy"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.deploy.005","topic","deploy","灰度就像浅水区，先试试水温。","A gradual rollout is the shallow end — try the water first.",["deploy"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.deploy.006","topic","deploy","发布说明写温暖点，读的人会笑。","Write release notes warmly, and readers will smile.",["deploy"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.deploy.007","topic","deploy","回滚按钮是安全气囊，存在就安心。","The rollback button is our airbag; it calms just by existing.",["deploy"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.deploy.008","topic","deploy","想象彩带飘落的样子，先在心里撒一把。","Imagining the confetti — sprinkling some in my heart first.",["deploy"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.design.001","topic","design","留白不是空着，是给眼睛的休息区。","Whitespace isn't empty; it's a rest stop for the eyes.",["design"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.design.002","topic","design","色盘上的邻居，牵手才好看。","Palette neighbors look best holding hands.",["design"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.design.003","topic","design","圆角是把尖锐的话说温柔。","Rounded corners are sharp words spoken softly.",["design"],["default","gentle","playful"],"soft",2],["topic.design.004","topic","design","字号有台阶，一级一级慢慢上。","Type sizes form stairs — climb one gentle step at a time.",["design"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.design.005","topic","design","对齐线是隐形的尺子，心里要有。","Guides are invisible rulers; keep them in your heart.",["design"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.design.006","topic","design","调好对比度，每个字都站得笔直。","With good contrast, every letter stands tall.",["design"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.design.007","topic","design","挪两像素，整个画面忽然松了口气。","Nudge it two pixels, and the whole scene exhales.",["design"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.design.008","topic","design","图标小小的，脾气要大大的好。","Tiny icons should have the sunniest temperament.",["design"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.general.001","topic","general","你在忙的时候，我安静地陪着。","While you're busy, I'll keep quiet company.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",5],["topic.general.002","topic","general","一步一步来，节奏由你定。","Step by step; you set the pace.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",4],["topic.general.003","topic","general","卡壳的时候，发会儿呆也算休息。","On stuck days, zoning out a little counts as rest.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.general.004","topic","general","我把疑问都装进口袋，需要时再掏。","I've pocketed all the questions, ready when you are.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.general.005","topic","general","深呼吸一口，让思路自己摆回原位。","One deep breath lets the thoughts settle back in place.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.general.006","topic","general","不管风从哪边来，都当成顺风。","Whichever way the wind blows, call it a tailwind.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.general.007","topic","general","陪跑的意义就是：你抬头时我在。","That's what a pacer is for — here when you look up.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.general.008","topic","general","小小的坚持，攒着攒着会发光。","Little bits of persistence add up to a glow.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.general.009","topic","general","有不懂的就喊我，喊声不大也听得见。","Call if anything's unclear; even a soft call carries.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.general.010","topic","general","完成任务的是你，负责欢呼的是我。","You do the finishing; I handle the cheering.",["general"],["default","worker","playful"],"playful",3],["topic.git.001","topic","git","分岔的小路都记得来时的方向。","Even forked paths remember where they came from.",["git"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.git.002","topic","git","每次小步记录，都是给未来的存档点。","Each small commit is a save point for future-you.",["git"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.git.003","topic","git","历史不会说谎，时光机就在手边。","History never fibs, and the time machine is right here.",["git"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.git.004","topic","git","合并前先喝口水，冲突也能好好聊。","Sip some water before merging; conflicts can be talked out.",["git"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.git.005","topic","git","标签一枚，钉住今天的坐标。","One little tag, pinning today's coordinates.",["git"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.git.006","topic","git","暂存区像候车室，上车前再检查一次。","Staging area as waiting room — one last look before boarding.",["git"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.git.007","topic","git","主干道在远方，捎句问候给它。","The main branch is far away; send it a little hello.",["git"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.git.008","topic","git","写清楚来龙去脉，未来的我们会感谢现在。","Spell out the why, and future-us will send thanks.",["git"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.planning.001","topic","planning","大石头先画地图，再一块块搬。","Map the big rock first, then move it piece by piece.",["planning"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.planning.002","topic","planning","任务列长了别慌，从头念一遍。","Long list? Don't panic — read it to yourself once.",["planning"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.planning.003","topic","planning","优先级是乐队指挥，跟着手势走。","Priority is the conductor; follow the baton.",["planning"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.planning.004","topic","planning","今天的尽头画条线，明天的事明天说。","Draw a line at today's edge; tomorrow waits its turn.",["planning"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.planning.005","topic","planning","估时间留点余量，像汤留点沸腾空间。","Pad your time estimates like leaving room in the pot.",["planning"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.planning.006","topic","planning","先挑一颗最软的柿子捏。","Start with the lowest-hanging fruit on the tree.",["planning"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.planning.007","topic","planning","里程碑是小旗子，插上去就很提气。","Milestones are little flags; plant one, feel the lift.",["planning"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.planning.008","topic","planning","计划是草稿，允许它被橡皮擦修改。","Plans are drafts; let the eraser have a say.",["planning"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.research.001","topic","research","顺着参考文献一路寻宝去。","Following the references on a treasure hunt.",["research"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.research.002","topic","research","读不懂的段落先泡壶茶，回来就熟了。","Steep the tricky paragraph like tea; it mellows on return.",["research"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.research.003","topic","research","把问题圈出来，地图一下小了一半。","Circle the question, and the map shrinks by half.",["research"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.research.004","topic","research","笔记是第二大脑，随手喂它两口。","Notes are the second brain; toss it a snack now and then.",["research"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.research.005","topic","research","三个来源点头，事情才算数。","When three sources nod along, it counts.",["research"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.research.006","topic","research","换个关键词敲门，说不定有人应。","Knock with a different keyword; someone may answer.",["research"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.research.007","topic","research","别人的结论是路牌，不是终点。","Others' conclusions are signposts, not destinations.",["research"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["topic.research.008","topic","research","好奇心带路，岔道也是风景。","Let curiosity lead; even detours are scenery.",["research"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.review.001","topic","review","逐行慢慢看，像逛画展不赶时间。","Reading line by line, like strolling a gallery unhurried.",["review"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.review.002","topic","review","好问题比好答案更闪亮，尽管举手。","Good questions outshine good answers — raise yours.",["review"],["default","tech","playful"],"witty",3],["topic.review.003","topic","review","细小的闪光也值得被看见，我们慢慢扫。","Even tiny sparkles deserve a slow, careful sweep.",["review"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.review.004","topic","review","意见是礼物，包装朴素也真心。","Feedback is a gift, even in plain wrapping.",["review"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.review.005","topic","review","接缝处多看两眼，风最爱从那里溜。","Check the seams twice; wind loves sneaking through.",["review"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.review.006","topic","review","名字念得顺口，整段读起来像小诗。","When names read smoothly, the whole passage sings.",["review"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.review.007","topic","review","妙笔一处，记进小本本。","One clever stroke, noted in my little notebook.",["review"],["default","worker","tech","gentle","playful","calm"],"playful",2],["topic.review.008","topic","review","优点先说，建议排着队温柔补上。","Praise first, then gentle suggestions in a tidy queue.",["review"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.test.001","topic","test","让测试小队先跑一圈，我们在终点挥手。","Let the test squad run a lap; we'll wave at the finish.",["test"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.test.002","topic","test","每一个用例都是小小守门员。","Every test case is a tiny goalkeeper.",["test"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.test.003","topic","test","红灯绿灯都是信号，慢慢读它们的话。","Red and green are both signals; read them calmly.",["test"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.test.004","topic","test","覆盖率高一点，睡觉踏实一点点。","Slightly more coverage, slightly sounder sleep.",["test"],["default","worker","playful"],"encouraging",3],["topic.test.005","topic","test","边界情况是藏在角落的小精灵，挨个问好。","Edge cases are sprites in corners; greet them one by one.",["test"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.test.006","topic","test","模拟一场小雨，试试伞结实不。","Simulate a little rain and see if the umbrella holds.",["test"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.test.007","topic","test","测试不是考试，是给代码系的安全带。","Tests aren't exams; they're the seatbelt for your code.",["test"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.test.008","topic","test","跑一遍全量，像给花园浇一次透水。","A full run waters the whole garden, deep and slow.",["test"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.write.001","topic","write","第一句话最难，先轻轻推它一把。","The first sentence is hardest; give it a gentle push.",["write"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.write.002","topic","write","删掉也是一种写作，剪刀也算笔。","Deleting is writing too — scissors count as pens.",["write"],["default","worker","tech","gentle","playful","calm"],"witty",3],["topic.write.003","topic","write","想到啥先倒出来，整理交给下一遍。","Pour the thoughts out first; tidying comes next pass.",["write"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["topic.write.004","topic","write","卡住了？从结尾绕条小路。","Stuck? Take the little detour through the ending.",["write"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.write.005","topic","write","好句子是捡来的，兜里先装满碎纸条。","Good lines are found objects; pocket every scrap.",["write"],["default","worker","tech","gentle","playful","calm"],"playful",3],["topic.write.006","topic","write","读者在对面坐着，写的时候看着他笑。","Picture the reader across the table, smiling along.",["write"],["default","worker","tech","gentle","playful","calm"],"soft",3],["topic.write.007","topic","write","标题慢慢会长出来，别急着拔苗。","Titles grow in their own time; no yanking allowed.",["write"],["default","worker","tech","gentle","playful","calm"],"calm",3],["topic.write.008","topic","write","写完读出声，耳朵会抓出小疙瘩。","Read it aloud; your ears will catch the little bumps.",["write"],["default","worker","tech","gentle","playful","calm"],"witty",3],["weather.fog.001","weather","fog","雾把远处的楼藏起来了，捉迷藏呢。","The fog hides the towers. A round of hide and seek.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.fog.002","weather","fog","白蒙蒙的一片，世界像蒙上了纱。","A pale white veil drapes over the whole world.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.fog.003","weather","fog","路灯成了毛茸茸的光球，一颗一颗。","Streetlamps turn into fuzzy orbs, one by one.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.fog.004","weather","fog","出门慢些走，我在这里替你看家。","Take it slow out there. I'll mind the home front.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.fog.005","weather","fog","这种天气适合发呆，眼睛也想放假。","This weather suits daydreaming. Even eyes want a break.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.fog.006","weather","fog","等雾散开，景色会像礼物一样展开。","When the fog lifts, the view unwraps like a gift.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.frost.001","weather","frost","窗花开了，冰做的蕾丝边。","Frost flowers bloomed on the window. Icy lace.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.frost.002","weather","frost","呼出的气都变白了，冬天的小魔法。","Your breath turns white. A little winter magic.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.frost.003","weather","frost","草地镀了层薄薄的银，亮晶晶。","The grass wears a thin silver coat. So sparkly.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.frost.004","weather","frost","手套围巾都上岗了，装备很齐全嘛。","Gloves and scarves on duty. Full winter gear!",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["weather.frost.005","weather","frost","霜天的阳光看着就很脆，透亮透亮的。","Frosty sunlight looks crisp and clear.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",2],["weather.frost.006","weather","frost","捧杯热可可，给手指找个暖和的家。","Hold some cocoa. Give your fingers a warm home.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.heat.001","weather","heat","太阳好卖力呀，我们也放慢半拍吧。","The sun works overtime. Let's slow down a beat.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.heat.002","weather","heat","好想喝一口冰柠檬水呀。","Craving one icy sip of lemonade right now.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.heat.003","weather","heat","风扇转圈圈的样子，像在跳舞给我看。","The fan spins around like it's dancing for me.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.heat.004","weather","heat","树荫是个好去处，凉快又安静。","Tree shade is a great spot. Cool and quiet.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.heat.005","weather","heat","热热的午后，适合窝着少动弹。","A hot afternoon suits staying cozy and still.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.heat.006","weather","heat","西瓜切成小月牙，看着就凉快。","Watermelon wedges look cool all by themselves.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.rain.001","weather","rain","雨点在窗上打小鼓，听得多认真。","Raindrops drum on the window. Listen closely.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["weather.rain.002","weather","rain","雨天适合把台灯调成暖色，泡杯热茶。","Rainy days call for warm lamp light and hot tea.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.rain.003","weather","rain","玻璃上的雨画，每一幅都不重样。","Every rain drawing on the glass is one of a kind.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.rain.004","weather","rain","屋里干干净净，雨声交给窗外。","We stay snug inside. The rain can serenade the street.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.rain.005","weather","rain","好像有雨的气味飘进来了，清清爽爽。","A fresh rainy scent seems to drift in. So crisp.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.rain.006","weather","rain","门口的雨伞排好队了，出门带一把吧。","The umbrellas lined up at the door. Take one along.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.rain.007","weather","rain","把雨声当背景音，专心这件事交给你。","Rain as background music. Focus is your act.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.rain.008","weather","rain","窗边的位置今天最抢手，雨景限定。","The window seat is in demand today. Rain view only.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["weather.snow.001","weather","snow","外面白茫茫的，像撒了一层糖霜。","Everything outside looks dusted with sugar.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.snow.002","weather","snow","雪落得好轻，怕吵醒谁似的。","Snow falls so gently, as if afraid to wake someone.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.snow.003","weather","snow","想堆一个小雪人，给它围我的围巾。","I want to build a tiny snowman and lend it my scarf.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.snow.004","weather","snow","哈一口气，在玻璃上画个笑脸吧。","Breathe on the glass and draw a smiley face.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.snow.005","weather","snow","窝进毯子里，把雪天的冷关在门外。","Curl into the blanket. The chill stays outside.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.snow.006","weather","snow","脚下的雪咯吱咯吱，像在打拍子。","Snow squeaks underfoot, keeping the beat.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.snow.007","weather","snow","手心里接一朵雪花，看它慢慢变水滴。","Catch a snowflake. Watch it become a tiny drop.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.thunder.001","weather","thunder","轰隆一声，天空在打大鼓呢。","Boom. The sky is playing a big drum.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.thunder.002","weather","thunder","雷声有点响，我把音量调小一点陪你。","The thunder is loud. I'll stay close and hushed.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.thunder.003","weather","thunder","闪电画了一下，天空亮了一瞬。","A flash drew a line. The sky blinked once.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.thunder.004","weather","thunder","打雷的夜晚，我们紧挨着坐。","On a thunder night, we sit close together.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.thunder.005","weather","thunder","雨点跟着雷声跑，热闹了一阵。","Raindrops chase the thunder. Quite a parade.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["weather.thunder.006","weather","thunder","别怕别怕，我在你旁边，一起听。","Don't be scared. I'm right beside you, listening.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.wind.001","weather","wind","窗帘被风吹得鼓鼓的，像一面小帆。","The curtain billows in the wind like a little sail.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.wind.002","weather","wind","听风穿过树叶，沙沙的悄悄话。","Hear the wind in the leaves. Rustling secrets.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.wind.003","weather","wind","有风的日子，帽子要按住才安心。","On windy days, hold your hat down tight.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["weather.wind.004","weather","wind","云朵被风推着跑，天空今天很热闹。","Clouds get pushed along. The sky is busy today.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["weather.wind.005","weather","wind","关半扇窗，留一条缝给风声听。","Leave the window a crack, just for wind songs.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["weather.wind.006","weather","wind","头发被吹乱了，也顺便吹走了烦恼。","Wind ruffles your hair and tidies worries away.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.compacting.001","work","compacting","上下文有点满，帮你叠叠整齐。","The context is getting full—let me fold it neat for you.",["write"],["default","worker","tech","gentle","playful","calm"],"soft",4],["work.compacting.002","work","compacting","衣柜整理中，常穿的放最外层。","Wardrobe tidy-up in progress; the everyday pieces go up front.",["write"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.compacting.003","work","compacting","把厚厚的笔记压成一张小抄。","Pressing a thick stack of notes into one cheat sheet.",["write"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.compacting.004","work","compacting","书页合上，精华做成书签。","Pages close; the best parts become a bookmark.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.compacting.005","work","compacting","瘦身时间到，留下的都是干粮。","Slim-down time—what stays is all trail food.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.compacting.006","work","compacting","树枝修一修，来年长得更好。","Prune the branches a little; next season grows better.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.compacting.007","work","compacting","浓缩的都是精华，小杯更够味。","Condensed means concentrated—a small cup, bigger flavor.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.compacting.008","work","compacting","行李箱重新打包，轻装上路。","Repacking the suitcase—traveling light from here.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",4],["work.compacting.009","work","compacting","桌面归置归置，抽屉喘口气。","Tidy the desk a bit; let the drawers catch a breath.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.compacting.010","work","compacting","茶叶沉底，茶汤更清亮了。","Tea leaves settle, and the cup turns clearer.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.compacting.011","work","compacting","书架重新排一遍，找书更快。","Reshelve the books and everything is easier to find.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.compacting.012","work","compacting","弹簧压到底，是为了跳更远。","The spring compresses fully, all to leap farther.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.compacting.013","work","compacting","地图折小了，路都还认得。","The map folds small, but it still knows every road.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.compacting.014","work","compacting","长话短说，故事还接着讲。","Long story made short—we keep right on telling it.",["write"],["default","worker","tech","gentle","playful","calm"],"soft",3],["work.compacting.015","work","compacting","扫帚挥一挥，角落也亮堂。","One sweep of the broom, and the corners brighten.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.compacting.016","work","compacting","背包减重，步子更轻快了。","Backpack lightened; the steps turn bouncier.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.compacting.017","work","compacting","收纳盒各归各位，清爽。","Everything boxed back in place—so refreshing.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.error.001","work","error","这轮没成，先不急着下结论。","This round didn't land—no hurry to conclude anything.",["debug"],["default","worker","tech","gentle","playful","calm"],"soft",4],["work.error.002","work","error","小磕绊而已，我们慢慢来。","Just a little stumble; we'll take it slow.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",4],["work.error.003","work","error","深呼吸，问题最喜欢被温柔对待。","Deep breath—problems respond best to gentle handling.",["debug"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.error.004","work","error","别灰心，卡住的回合常有。","Chin up—stuck rounds happen to everyone.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.error.005","work","error","我在这儿，陪你一起看回放。","I'm right here—we can watch the replay together.",["debug"],["default","gentle","calm"],"soft",3],["work.error.006","work","error","弯路也是路，风景不亏。","Detours are roads too, with scenery to boot.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.error.007","work","error","摔了一小跤，拍拍灰再出发。","A tiny fall—brush off the dust and off we go.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",4],["work.error.008","work","error","回合先记上一笔，下局再战。","Let's log this round and rally for the next.",["debug"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.error.009","work","error","没关系，这种小状况很常见。","It's okay—little hiccups like this are common.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["work.error.010","work","error","小螺丝松了点，拧一拧再试试。","A tiny screw came loose—tighten it and try again.",["debug"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.error.011","work","error","停一下没关系，节奏由你定。","Pausing is fine; you set the tempo.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.error.012","work","error","这道题先倔着，喝口水再聊。","This one's being stubborn; sip some water and we'll chat.",["debug"],["default","worker","tech","gentle","playful","calm"],"soft",3],["work.error.013","work","error","翻篇也是一种本事，不纠结。","Turning the page is a skill of its own—no dwelling.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.error.014","work","error","哦豁，小插曲来串门了，不怕。","Oh-ho, a little interlude came knocking—no fear.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.error.015","work","error","慢慢排查，线索会自己浮上来。","Take the sleuthing slow; clues float up on their own.",["debug"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.error.016","work","error","云散了自然见晴，不急这一时。","Clouds clear when they clear; no rush this minute.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.error.017","work","error","一时卡壳不算数，故事还长。","One stuck beat doesn't count against a long story.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.subagent.001","work","subagent","任务小队整装出发，口袋都鼓鼓的。","The task squad sets out with plump little pockets.",["planning"],["default","worker","tech","gentle","playful","calm"],"playful",4],["work.subagent.002","work","subagent","兵分几路，脚步声都听得见。","Split into several columns—I can hear every footstep.",["planning"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.003","work","subagent","蜂群倾巢出动，这波调度真利索。","The whole swarm takes flight—tidy dispatching.",["planning"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.subagent.004","work","subagent","起跑线上挤满了小选手。","The start line is packed with little runners.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.005","work","subagent","左手一只，右手一只，热闹了。","One in each hand—what a lively handful.",["general"],["default","playful","gentle"],"playful",3],["work.subagent.006","work","subagent","分身有术，一眼看不过来啦。","So many clones at once—my little eyes can't keep up.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.007","work","subagent","蚂蚁们扛着任务，排队过独木桥。","Ants carrying their tasks, lining up across the log bridge.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.008","work","subagent","好几条线同时通电，灯一起亮了。","Several lines powered at once—the lamps light up together.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.subagent.009","work","subagent","多点开花，每朵都有进展。","Blooming from several points; every bud is moving along.",["research"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.subagent.010","work","subagent","风筝放上去好几只，线还在你手里。","Several kites aloft, strings all in your hand.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",4],["work.subagent.011","work","subagent","车道全开，谁也不堵谁。","All lanes open—nobody stuck behind anybody.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.subagent.012","work","subagent","一支舰队各自巡航，回港时再碰头。","A fleet cruising its own waters, regrouping back at port.",["planning"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.subagent.013","work","subagent","几口井同时打水，浇各自的田。","Several wells drawing water, each for its own field.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.014","work","subagent","齐头并进的感觉，真踏实。","Advancing abreast like this feels so solid.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",4],["work.subagent.015","work","subagent","帷幕拉开，几位配角一起登场。","Curtain up—several supporting actors take the stage.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.016","work","subagent","陀螺们一起转，没有一只偷懒。","The spinning tops whirl together; not one slacks off.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.subagent.017","work","subagent","声部一层叠一层，和声厚起来了。","Voice over voice—the harmony stacks up rich.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.success.001","work","success","这一轮漂亮收官，撒花！","A clean finish this round—confetti time!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",4],["work.success.002","work","success","为这一步，来段庆祝舞。","A little victory dance for this step.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.003","work","success","收工提示音：叮！","Wrap-up chime: ding!",["general"],["default","worker","tech","gentle","playful","calm"],"playful",5],["work.success.004","work","success","进度条又前进一格，开心。","The bar moved one more notch—happy about that.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.success.005","work","success","给这轮表现盖个小红花。","One flower stamp, earned this round.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.006","work","success","唰——记分牌添了一分。","Swoosh—up goes one more point on the scoreboard.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.007","work","success","落地干脆，掌声先鼓为敬。","Clean landing—applause first, as a courtesy.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.success.008","work","success","咔嚓，给此刻拍张纪念照。","Click—a keepsake photo of this very moment.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.009","work","success","又翻过一座小山坡，歇口气。","Another little hill crossed—time for a breather.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.success.010","work","success","哒哒，小蹄子踩出胜利步点。","Tap-tap—little hooves prancing out a victory beat.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.011","work","success","这波配合默契，值得击掌。","Smooth teamwork there—high five earned.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.success.012","work","success","星星贴纸，奖励这一程。","A star sticker to mark this stretch.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.013","work","success","阶段小旗插好了，风景不错。","A stage flag planted—the view from here is nice.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.success.014","work","success","干得利索，我尾巴都翘起来了。","So slick my tail is curling with pride.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.success.015","work","success","这一下，稳稳放进「已完成」。","This one goes neatly into the done pile.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.success.016","work","success","你瞧，成果正在发光呢。","Look—what you made is glowing.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",4],["work.success.017","work","success","小小的完成感，最治愈了。","A small sense of done goes a long way.",["general"],["default","gentle","calm"],"soft",3],["work.thinking.001","work","thinking","别吵别吵，脑细胞正在加班。","Shh—the little brain cells are working overtime.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.thinking.002","work","thinking","猜不到它在想什么，只知道相当认真。","No clue what it's mulling, just that it's deep in it.",["general"],["default","worker","tech","gentle","playful","calm"],"soft",3],["work.thinking.003","work","thinking","思绪像雪花，一片片飘向答案。","Thoughts drift like snowflakes toward an answer.",["research"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.thinking.004","work","thinking","小灯泡忽明忽暗，灵感在路上。","The little bulb flickers; inspiration is en route.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.thinking.005","work","thinking","这份专注，值得我安静地守着。","Focus like this deserves my quiet company.",["general"],["default","gentle","calm"],"calm",4],["work.thinking.006","work","thinking","谜题正在一层层拆开包装。","The riddle is unwrapping itself layer by layer.",["planning"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.thinking.007","work","thinking","好答案喜欢吊胃口，再等等。","Good answers love the suspense—give it a bit more.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.thinking.008","work","thinking","我踮脚偷看，还是没跟上思路。","I tiptoe up for a peek, still can't follow the thread.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.thinking.009","work","thinking","前奏还没停，正曲更值得等。","The prelude isn't over; the main tune is worth the wait.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.thinking.010","work","thinking","心里的小闹钟滴答替它计时。","My little clock ticks along, keeping time for it.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.thinking.011","work","thinking","想法在里面搭积木呢，搭好会响。","Ideas are stacking blocks in there; you'll hear the click.",["planning"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.thinking.012","work","thinking","快看，专注值正在拉满。","Look, the focus meter is maxing out.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",4],["work.thinking.013","work","thinking","安静点，答案正在敲最后一个字。","Hush—the answer is typing its final word.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.thinking.014","work","thinking","思考中的它，像一头深潜的鲸。","Right now it dives deep, whale-deep in thought.",["research"],["default","calm","gentle"],"calm",3],["work.thinking.015","work","thinking","脑内风暴过境，总会留下彩虹。","A brainstorm just passed; rainbows tend to follow.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.thinking.016","work","thinking","等一个豁然开朗的瞬间。","Waiting for the aha moment to land.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.thinking.017","work","thinking","沉住气，转折点常常来得突然。","Steady now—the turning point loves a surprise.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.thinking.018","work","thinking","听，思考的嗡嗡声又响起来了。","Listen—the hum of hard thinking is back.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",2],["work.tool.001","work","tool","工具跑起来啦，先给它点时间。","The tool is off and running; let's give it a moment.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",4],["work.tool.002","work","tool","等结果的空档，我帮你盯着转圈。","While it runs, I'll keep watch and do the waiting spin.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.tool.003","work","tool","咕嘟咕嘟，锅里炖着什么呢？","Bubble bubble—what's simmering in that pot, I wonder?",["research"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.tool.004","work","tool","这一步转得挺稳，我盯着呢。","Turning along nicely; I'm keeping an eye on it.",["test"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.tool.005","work","tool","让子弹再飞一会儿，不急。","Let it run its course a little longer—no rush.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.tool.006","work","tool","接力棒在半空中，下一棒蓄势待发。","The baton is mid-air; the next runner is all set.",["test"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.tool.007","work","tool","神秘的黑匣子，正在酝酿发言。","The mysterious black box is composing its remarks.",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.tool.008","work","tool","种子刚埋下，发芽需要一点耐心。","Seeds just tucked in; sprouting takes a bit of patience.",["research"],["default","worker","tech","gentle","playful","calm"],"soft",3],["work.tool.009","work","tool","传送带缓缓前进，货还在路上。","The conveyor belt creeps along; the goods are en route.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.tool.010","work","tool","我趴在旁边看，眼睛都不眨。","Watching from up close without blinking.",["general"],["default","playful","gentle"],"playful",3],["work.tool.011","work","tool","钓鱼要有耐心，浮漂动就有惊喜。","Fishing rewards patience—one nibble and there's a surprise.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.tool.012","work","tool","蛋壳轻轻晃，小家伙快出来了。","The shell is wobbling—something's about to hatch.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.tool.013","work","tool","嗡——引擎预热中，别打扰它。","Vrrm—engine warming up; let it be for now.",["general"],["default","worker","tech","gentle","playful","calm"],"neutral",3],["work.tool.014","work","tool","矿灯戴好，下面正在挖宝。","Helmet lamp on—treasure is being mined down there.",["data"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.tool.015","work","tool","结果还蒙着红盖头，猜猜看？","The result still wears its red veil—care to guess?",["general"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.tool.016","work","tool","拼图一块块归位，我看得入迷。","Piece by piece the puzzle settles—I can't look away.",["general"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.tool.017","work","tool","轻点声，关键一步进行中。","Softly now—a key step is underway.",["general"],["default","gentle","calm"],"soft",3],["work.typing.001","work","typing","键盘哒哒哒，是最解压的鼓点。","Tap-tap-tap—the most soothing drumline.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",5],["work.typing.002","work","typing","代码一行行落下，像场小雨。","Lines of code settling down like gentle rain.",["code"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.typing.003","work","typing","唰唰唰，屏幕上的字追着光标跑。","Whoosh—the words chase the cursor across the screen.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.typing.004","work","typing","这个节奏，稳得像老织布机。","Steady as an old loom, this rhythm.",["code"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.typing.005","work","typing","手速起飞啦，我在旁边鼓掌。","Fingers taking off; I'll clap from the sidelines.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.typing.006","work","typing","一段接一段，小火车载客前进。","Car after car, the little train rolls on with passengers.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.typing.007","work","typing","别看字飞得快，落点都很准。","Fast strokes, but every one lands true.",["code"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.typing.008","work","typing","敲码的声音，是我最爱的白噪音。","The sound of typing is my favorite white noise.",["code"],["default","worker","tech","gentle","playful","calm"],"soft",4],["work.typing.009","work","typing","光标一闪一闪，像只安家的萤火虫。","The cursor blinks like a firefly settling in.",["code"],["default","worker","tech","gentle","playful","calm"],"calm",3],["work.typing.010","work","typing","字符一颗颗跳出，像爆米花开花。","Characters popping out one by one, like popcorn blooming.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.typing.011","work","typing","新函数盖到一半，脚手架先留着。","The new function is half-built; keep the scaffolding up.",["code"],["default","worker","tech","gentle","playful","calm"],"witty",3],["work.typing.012","work","typing","指尖的马拉松，配速刚刚好。","A fingertip marathon at just the right pace.",["code"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.typing.013","work","typing","咔哒咔哒，密码锁一格格对上了。","Click-clack—the little lock's dials line up.",["code"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.typing.014","work","typing","屏幕那边，烟花是彩色的字符。","On your side of the screen, fireworks made of characters.",["general"],["default","worker","tech","gentle","playful","calm"],"playful",3],["work.typing.015","work","typing","输出行云流水，看得我入迷。","Such a smooth flow—watching it is mesmerizing.",["code"],["default","worker","tech","gentle","playful","calm"],"calm",4],["work.typing.016","work","typing","稳住，一鼓作气的手感来了。","Keep it rolling—your typing groove is kicking in.",["general"],["default","worker","tech","gentle","playful","calm"],"encouraging",3],["work.typing.017","work","typing","砰砰砰，每一键都像盖邮戳。","Thump-thump—every keystroke stamps its little postmark.",["code"],["default","worker","tech","gentle","playful","calm"],"witty",3]];
  function decode(row) {
    return {
      id: row[0],
      category: row[1],
      subtype: row[2],
      zh: row[3],
      en: row[4],
      topics: row[5],
      personas: row[6],
      tone: row[7],
      weight: row[8]
    };
  }
  var ENTRIES = RAW.map(decode);
  return { version: 1, count: ENTRIES.length, entries: ENTRIES };
})();
