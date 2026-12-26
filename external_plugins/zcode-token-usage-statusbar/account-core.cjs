'use strict';
/* 账号管家核心（多账号快照 / 身份指纹 / 登录通道）——usage-statusbar 内置账号管理的数据面。
 *
 * 来源与许可：从 jyhua/zcode-account-hub（MIT，前身 smartlizi/zcode-account-switcher，MIT）
 * 的 scripts/lib/{paths,fingerprint,manager,zcodeCrypto,channels 部分} 移植改造，见 THIRD_PARTY_NOTICES.md。
 * 主要改造：
 *   - 引擎跑在宿主主进程内（不再是独立 CLI），切换在最终 quit 事件落盘并安排 relaunch（见 inject-main.cjs），
 *     因此不移植 switcher 的进程查杀/拉起（tasklist/taskkill 等平台专属实现一并去掉）。
 *   - 凭据解密复用 quota-client.cjs 的宿主解密器（@napi-rs/keyring 读宿主系统凭据库，
 *     Windows CredMan / macOS Keychain / Linux Secret Service 三平台同一实现），
 *     不再移植 zcodeCrypto 的 Windows-only keychain 读取，也不保留本地的 v1 解密副本。
 *   - 自动签发的短时查询令牌缓存为 0600 明文 JSON（quota-secrets.json 同款取舍：
 *     短时令牌约 3.7h 过期、文件权限保护；enc:v2:os 加密写需要密钥写权限，收益不抵复杂度）。
 *   - 快照与切换备份随存「当前登录家族的团队套餐选择」（setting.json 的 team-coding-plan 新式 /
 *     legacy 键的最小还原形态），切换事务里与套餐家族合并为同一步原子写回 setting.json；
 *     旧快照 / 备份缺该字段按个人处理（清掉目标家族的两个团队键），避免跨账号串用团队项目。
 *   - 数据目录独立：~/.zcode/zusage-accounts/（env ZUSAGE_ACCOUNTS_DIR 可覆盖），
 *     与 zcode-account-hub 插件（~/.zcode/account-switcher/）互不读写。
 *   - 模块加载期零文件 I/O：宿主凭据路径在本进程首次使用时才解析。
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFile, execFileSync } = require("child_process");

const HOME = process.env.ZCODE_DESKTOP_HOME_DIR || os.homedir();
const SETTING_FILE = path.join(HOME, ".zcode", "v2", "setting.json");

function parseJsonText(text) {
  try { return text ? JSON.parse(text.replace(/^\uFEFF/, "")) : null; } catch (e) { return null; }
}

function readJsonFile(filePath) {
  try { return parseJsonText(fs.readFileSync(filePath, "utf8")); } catch (e) { return null; }
}

/* ---------------- 宿主凭据路径（首次使用才解析）与解密（复用宿主解密器，三平台） ----------------
 * 宿主 credentials.json 的字段是 enc:v1 / enc:v2:{os|env} 密文。v2:os 的 32 字节密钥
 * 存宿主系统凭据库（account = sha256(宿主 credentials.json 绝对路径).hex）——快照是宿主
 * 文件的字节拷贝，密文 keyId 同样按宿主路径寻址，因此解密器必须绑定宿主真实路径，
 * 而不是快照路径。makeHostDecryptor 的 keychain 读取异步，解密点全同步：
 * 引擎初始化时 ensureKey() 预热一次，未热/换钥时 decrypt 返回 null（调用方按解不开处理）。 */
/* loader 的夹具会真实加载本模块：加载期不读任何文件（不碰开发者真实的 setting.json），
 * 凭据路径在本进程首次使用账号管家时才解析并缓存；之后宿主改了数据目录由 hostSettingsForSwitch 判为迁移中。 */
let host = null;
function quotaClient() { return require("./quota-client.cjs"); }   // 使用时才取：quota-client 热换后跟随新实例
function hostPaths(settings) {
  const base = typeof settings?.dataBaseDir === "string" ? settings.dataBaseDir.trim() : "";
  return quotaClient().resolveQuotaPaths({ defaultHome: HOME, dataBaseDir: path.isAbsolute(base) ? base : undefined });
}
function hostOnce() {
  if (host) return host;
  const paths = hostPaths(readJsonFile(SETTING_FILE));
  host = { ZCODE_V2_DIR: paths.credsDir, CREDENTIALS_FILE: paths.credsPath, CONFIG_FILE: path.join(paths.credsDir, "config.json") };
  return host;
}
let decMod = null, dec = null;
function decryptor() {
  const mod = quotaClient(), h = hostOnce();
  if (decMod !== mod || !dec) {
    const swapped = !!dec && decMod !== mod;   // quota-client 热换：新实例的 v2 密钥缓存是空的
    decMod = mod;
    dec = mod.makeHostDecryptor({ credsPath: h.CREDENTIALS_FILE, credsDir: h.ZCODE_V2_DIR });
    // 重建即预热：否则热换后的第一次解密会因密钥未热落空，等下一拍刷新才恢复。
    // 首次构建不在这里预热——启用时由 ensureV2KeyWarm 负责，未启用的加载路径不碰钥匙串。
    if (swapped) { try { Promise.resolve(dec.ensureKey()).catch(() => { }); } catch (e) { } }
  }
  return dec;
}
function ensureV2KeyWarm() {
  return decryptor().ensureKey();
}

/** 解密单字段：v1 / v2 分发与未知 enc:* 代际的拒绝都在宿主解密器里（单一实现）；解不开（未热/密钥缺失）返回 null，不抛出 */
function safeDecrypt(value) {
  if (typeof value !== "string") return value == null ? null : String(value);
  try { return decryptor().decrypt(value, decMod.deriveCipherKey(process.env)); } catch (e) { return null; }
}

function decryptJson(value) {
  const plain = safeDecrypt(value);
  if (typeof plain !== "string" || !plain) return null;
  try { return JSON.parse(plain); } catch (e) { return null; }
}

/* ---------------- 登录通道注册表（官方源码口径，与 account-hub 同源） ---------------- */

const CHANNELS = {
  bigmodel: { id: "bigmodel", family: "bigmodel", label: "BigModel", host: "https://bigmodel.cn" },
  zai_cn: { id: "zai_cn", family: "bigmodel", label: "Z.ai 国内", host: "https://bigmodel.cn" },
  zai: { id: "zai", family: "zai", label: "Z.ai 国际", host: "https://api.z.ai" },
};
const FAMILY_HOST = { bigmodel: "https://bigmodel.cn", zai: "https://api.z.ai" };

function channelOf(providerId) { return Object.hasOwn(CHANNELS, providerId) ? CHANNELS[providerId] : null; }
function channelLabel(providerId) {
  const ch = CHANNELS[providerId];
  if (ch) return ch.label;
  return providerId ? String(providerId) : "未知通道";
}
/** 登录类型 → 套餐家族（官方 renderer Ei()：zai_cn 归 bigmodel） */
function familyOfLoginProvider(providerId) {
  if (providerId === "zai") return "zai";
  if (providerId === "bigmodel" || providerId === "zai_cn") return "bigmodel";
  return null;
}

/**
 * 从 credentials.json（已 JSON.parse）解析通道上下文（不解网络、纯本地）。
 * 返回 { known, provider, label, family, host, userId, userInfo, familyToken, familyTokenVia,
 *        familyMaterial, accountIdentity, linked, zcodeJwt }，字段语义见 account-hub channels.readChannel。
 */
function readChannel(credentials) {
  const cred = credentials || {};
  const dec = (k) => safeDecrypt(cred[k]) || "";
  const provider = dec("oauth:active_provider");
  const ch = channelOf(provider);
  const base = {
    known: !!ch, provider, label: channelLabel(provider), family: ch ? ch.family : null, host: ch ? ch.host : null,
    userId: null, userInfo: null, familyToken: "", familyTokenVia: "", familyMaterial: false, accountIdentity: null, linked: false,
    zcodeJwt: dec("zcodejwttoken"),
  };
  if (!ch) return base;
  // user_info 键因通道而异：bigmodel=id/username/displayName；zai、zai_cn=user_id/name/email
  const userInfo = decryptJson(cred[`oauth:${provider}:user_info`]);
  const ownToken = dec(`oauth:${provider}:access_token`);
  const payload = decodeJwt(ownToken);
  const uid = [userInfo?.user_id, userInfo?.id, payload?.user_id, payload?.sub].find((value) =>
    (typeof value === "string" && value.trim() && value.trim().toLowerCase() !== "unknown") || Number.isSafeInteger(value));
  const userId = uid == null ? null : String(uid).trim();
  // linked_bigmodel 只在 userId 与当前账号一致时才认（官方 tokenSetFromSnapshot）
  const linkedRaw = decryptJson(cred["oauth:linked_bigmodel"]);
  const linked = !!(ch.family === "bigmodel" && linkedRaw?.userId === userId && userId &&
    typeof linkedRaw.customerId === "string" && linkedRaw.customerId.trim() &&
    typeof linkedRaw.accessToken === "string" && linkedRaw.accessToken.trim());
  const direct = provider === "zai" || provider === "bigmodel";
  const familyToken = linked ? linkedRaw.accessToken : direct ? ownToken : "";
  const via = linked ? "oauth:linked_bigmodel.accessToken" : direct ? `oauth:${provider}:access_token` : "";
  const identity = linked ? linkedRaw.customerId.trim() : direct ? userId : null;
  return Object.assign(base, { userId, userInfo, familyToken, familyTokenVia: via, familyMaterial: !!familyToken, accountIdentity: identity, linked });
}

/** 当前登录态的通道上下文（读宿主 credentials.json） */
function currentChannel() {
  return readChannel(readJsonFile(hostOnce().CREDENTIALS_FILE));
}

/* ---------------- 短时查询令牌缓存（明文 0600，不含长效凭据） ---------------- */

const TOKEN_SAFETY_MS = 5 * 60 * 1000;          // 剩余不足 5 分钟视为过期
let privateReady = false;
let dataDirAclSet = false;

// Node 的 mode 在 Windows 上不限制其他用户。脚本只生成目录 ACL（DirectorySecurity + 可继承 ACE）：
// 账号管家只收紧数据目录根，文件靠继承，没有文件级 ACL 分支。
function windowsAclScript() {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User",
    "$acl = New-Object System.Security.AccessControl.DirectorySecurity",
    "$acl.SetAccessRuleProtection($true,$false)",
    "$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')",
    "$acl.AddAccessRule($rule)",
    "Set-Acl -LiteralPath $env:ZUSAGE_ACCESS_CONTROL_PATH -AclObject $acl",
  ].join("\n");
}
function windowsPowerShell() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
/** 数据目录是否落在用户 profile 下：是则目录默认继承 profile 的私有 ACL，收紧失败可以只记日志继续。
 *  pathMod / home / dir 可注入：本机 path 是 POSIX，Windows 的大小写与盘符语义要靠 path.win32 单独验。 */
function aclInheritsProfile(pathMod = path, home = HOME, dir = DATA_DIR) {
  const rel = pathMod.relative(pathMod.resolve(home), pathMod.resolve(dir));
  // 兄弟目录（..evil）不是上级：只有「..」本身或以「..<sep>」开头才算 profile 外
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + pathMod.sep) && !pathMod.isAbsolute(rel));
}
/* 异步执行（execFile）：同步冷启 PowerShell 每次 1.5–2 秒，会阻塞主线程——期间已发出的
 * 凭据读句柄关不上，宿主 OAuth 写 credentials.json（renameWithRetry 总预算约 1.55 秒）
 * 全部 EPERM（issue #638）。profile 下的数据目录失败只记日志（继承的私有 ACL 仍在，
 * 与 pet-library 同款取舍）；自定义目录没有这层继承，走下面的同步 fail-closed 版本。 */
function restrictWindowsAccess(file) {
  const program = windowsPowerShell();
  const script = windowsAclScript();
  // 只记日志，且日志通道自身出错（stderr 已关闭等）也不能抛：execFile 回调里的异常不受 Promise 约束，
  // 会直接成为主线程的未捕获异常
  const fail = (error) => { try { console.error("[zusage] 无法保护账号数据的 Windows 文件权限:", (error && error.message) || error); } catch (e) { } };
  return new Promise((resolve) => {
    try {
      execFile(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...process.env, ZUSAGE_ACCESS_CONTROL_PATH: file },
        windowsHide: true, timeout: 15000, stdio: "ignore",
      }, (error) => { if (error) fail(error); resolve(); });
    } catch (error) { fail(error); resolve(); }
  });
}
/** 自定义数据目录（profile 外）没有可继承的私有 ACL：收紧失败必须拦下，不能静默写出可读数据 */
function restrictWindowsAccessSync(file) {
  try {
    execFileSync(windowsPowerShell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsAclScript()], {
      env: { ...process.env, ZUSAGE_ACCESS_CONTROL_PATH: file },
      windowsHide: true, timeout: 15000, stdio: "ignore",
    });
  } catch (e) { throw new Error("无法保护账号数据的 Windows 文件权限", { cause: e }); }
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory()) throw new Error("账号数据目录无效");
  if (process.platform === "win32") {
    /* 只保护数据目录根（每进程一次 PowerShell）：带继承标志的「仅当前用户」ACE 由系统自动传播到
     * 已有的子目录与文件，新建的文件同样继承——不逐个文件另起子进程（N 个账号曾是 2N+6 次同步冷启）。
     * 异步执行：先记账再启动，失败也不重试（重试只会把 1.5–2 秒的主线程阻塞再放大一遍）。 */
    if (dir === DATA_DIR && !dataDirAclSet) {
      if (aclInheritsProfile()) {
        dataDirAclSet = true;   // 先记账：异步失败也不重试（重试只会把主线程阻塞再放大一遍）
        restrictWindowsAccess(DATA_DIR).catch(() => { });   // 失败已在内部记日志，这里只防未处理的 rejection
      } else {
        restrictWindowsAccessSync(DATA_DIR);   // 失败即抛：记账放在成功之后，后续每次调用仍会拦下
        dataDirAclSet = true;
      }
    }
  } else if ((stat.mode & 0o777) !== 0o700) {
    fs.chmodSync(dir, 0o700);
  }
}

function protectExistingFile(file) {
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (e) { if (e.code === "ENOENT") return; throw e; }
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("账号数据文件无效");
  if (process.platform !== "win32" && (stat.mode & 0o777) !== 0o600) fs.chmodSync(file, 0o600);   // Windows 靠数据目录 ACL 继承
}

function ensureDataDir() {
  if (privateReady) { ensurePrivateDir(DATA_DIR); return; }
  const cacheFile = /^(?:last-switch|token-cache|quota-cache|remote-control-state)\.json(?:\.tmp|\.zusage-[0-9a-f-]+\.tmp)?$/;
  try {
    if (fs.lstatSync(DATA_DIR).isSymbolicLink()) throw new Error("账号数据目录不能是链接");
    if (DATA_DIR !== DEFAULT_DATA_DIR && fs.readdirSync(DATA_DIR).some((name) => name !== "accounts" && name !== ".last" && !cacheFile.test(name))) {
      throw new Error("请为账号管家使用独立的数据目录");
    }
  } catch (e) { if (e.code !== "ENOENT") throw e; }
  ensurePrivateDir(DATA_DIR);
  for (const entry of fs.readdirSync(DATA_DIR)) {
    const file = path.join(DATA_DIR, entry);
    if (entry === "accounts" || entry === ".last") {
      ensurePrivateDir(file);
      const known = entry === "accounts" ? /\.(?:meta|snap)\.json(?:\.zusage-[0-9a-f-]+\.tmp)?$/ : /^(?:snapshot|credentials|config)\.json(?:\.zusage-[0-9a-f-]+\.tmp)?$/;
      for (const child of fs.readdirSync(file)) if (known.test(child)) protectExistingFile(path.join(file, child));
    } else if (cacheFile.test(entry)) {
      protectExistingFile(file);
    }
  }
  privateReady = true;
}

/* 插件数据目录：快照 / 缓存 / 切换记录。不放插件运行目录 —— 那里随插件更新被整体替换 */
const DEFAULT_DATA_DIR = path.resolve(HOME, ".zcode", "zusage-accounts");
const DATA_DIR = path.resolve(process.env.ZUSAGE_ACCOUNTS_DIR || DEFAULT_DATA_DIR);
const STORE_DIR = path.join(DATA_DIR, "accounts");
const BACKUP_DIR = path.join(DATA_DIR, ".last");
const BACKUP_FILE = path.join(BACKUP_DIR, "snapshot.json");
const LAST_SWITCH_FILE = path.join(DATA_DIR, "last-switch.json");
const TOKEN_CACHE_FILE = path.join(DATA_DIR, "token-cache.json");
const QUOTA_CACHE_FILE = path.join(DATA_DIR, "quota-cache.json");

function readTokenCache() {
  return readJsonFile(TOKEN_CACHE_FILE) || {};
}

function writeTokenCache(cache) {
  ensureDataDir();
  atomicWrite(TOKEN_CACHE_FILE, JSON.stringify(cache, null, 2));
}

/** 凭据指纹：退避与它绑定，重新登录换了令牌即解冻 */
function credFingerprint(channel) {
  return crypto.createHash("sha256").update(JSON.stringify([channel.provider, channel.familyToken || ""])).digest("hex").slice(0, 16);
}

/** 缓存摘要（不含令牌本体），供账号列表展示「自动凭据」状态 */
function tokenSummary(accountKey) {
  if (!accountKey) return null;
  const e = readTokenCache()[accountKey];
  if (!e) return null;
  const valid = !!(e.token && e.expiresAt && e.expiresAt - Date.now() > TOKEN_SAFETY_MS);
  return { valid, expiresAt: e.expiresAt || null, mintedAt: e.mintedAt || null, lastError: e.lastError || null, lastTriedAt: e.lastTriedAt || null };
}

function cachedToken(accountKey) {
  if (!accountKey) return null;
  const e = readTokenCache()[accountKey];
  if (!e || !e.token || !e.expiresAt) return null;
  if (e.expiresAt - Date.now() <= TOKEN_SAFETY_MS) return null;
  return { token: e.token, expiresAt: e.expiresAt };
}

function rememberToken(accountKey, channel, minted) {
  if (!accountKey) return;
  const cache = readTokenCache();
  cache[accountKey] = {
    provider: channel.provider,
    fp: credFingerprint(channel),
    keyId: minted.keyId,
    organizationId: minted.organizationId,
    projectId: minted.projectId,
    team: minted.team === true,   // 团队 PAT 标记：切回个人后按个人口径查额度时，据此判旧团队令牌不可复用
    token: minted.accessToken,   // 明文短时令牌（约 3.7h 过期）；文件 0600，取舍见文件头注释
    expiresAt: minted.expiresAt,
    mintedAt: Date.now(),
    lastError: null,
    lastTriedAt: null,
  };
  writeTokenCache(cache);
}

function forgetToken(accountKey, rejectedToken) {
  if (!accountKey) return;
  const cache = readTokenCache();
  const entry = cache[accountKey];
  if (entry?.token !== rejectedToken) return;
  delete entry.token;
  delete entry.expiresAt;
  writeTokenCache(cache);
}

function rememberFailure(accountKey, channel, code) {
  if (!accountKey) return;
  const cache = readTokenCache();
  const prev = cache[accountKey] || {};
  cache[accountKey] = Object.assign({}, prev, { provider: channel.provider, lastError: code, lastTriedAt: Date.now(), fp: credFingerprint(channel) });
  writeTokenCache(cache);
}

/** 长效 key「<32hex>.<16位>」的前 32 位就是 keyId；只有 keyId 对得上才说明这把 key 属于该账号 */
function ownsConfigKey(accountKey, key) {
  if (!accountKey || !isApiKey(key)) return false;
  const known = readTokenCache()[accountKey];
  return !!(known && known.keyId && known.keyId === key.slice(0, 32));
}

/** config.json 里 enabled 优先的 provider apiKey（解密 enc:v1/v2）；没有则 null */
function isApiKey(value) { return typeof value === "string" && /^[a-f0-9]{32}\.[A-Za-z0-9]{16}$/.test(value); }

/** 归属已确认的 config.json provider apiKey：raw 是宿主原存储形态（密文原样），plain 只在此处解密出来做归属判定 */
function pickConfigKeyEntry(config, accountKey) {
  const providers = config && config.provider && typeof config.provider === "object" ? config.provider : {};
  const entries = Object.entries(providers).sort((a, b) => ((b[1] && b[1].enabled) ? 1 : 0) - ((a[1] && a[1].enabled) ? 1 : 0));
  for (const [, p] of entries) {
    const raw = p && p.options && p.options.apiKey;
    if (typeof raw !== "string" || raw.length < 20) continue;
    const plain = safeDecrypt(raw);
    if (ownsConfigKey(accountKey, plain)) return { raw, plain };
  }
  return null;
}

function pickConfigKey(config, accountKey) {
  return (pickConfigKeyEntry(config, accountKey) || {}).plain || null;
}

/* ---------------- 账号指纹（身份判定唯一真相 = credentials 当前通道 user_info） ---------------- */

/** 解析 JWT payload（不验签，仅解码） */
function decodeJwt(jwt) {
  if (!jwt || typeof jwt !== "string") return null;
  const parts = jwt.split(".");
  if (parts.length < 2) return null;
  try {
    let p = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (p.length % 4) p += "=";
    return JSON.parse(Buffer.from(p, "base64").toString("utf8"));
  } catch (e) { return null; }
}

/** JWT 临期判断：exp 已过或距 now 不足 margin → true；不带 exp 的令牌恒 false */
function jwtExpiring(token, marginMs = 0) {
  const exp = decodeJwt(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) && exp * 1000 - Date.now() <= marginMs;
}

function accountKeyOf(channel) {
  if (!channel?.known || !channel.userId) return null;
  return "ah2-" + crypto.createHash("sha256").update(JSON.stringify([channel.provider, channel.userId])).digest("hex");
}

function planKeyOf(channel) {
  const account = accountKeyOf(channel);
  if (!account || !channel.accountIdentity) return null;
  return "plan1-" + crypto.createHash("sha256").update(JSON.stringify([account, channel.family, channel.linked, channel.accountIdentity])).digest("hex");
}

function extractFingerprint(source) {
  const raw = source ? parseJsonText(source.credentialsText) : readJsonFile(hostOnce().CREDENTIALS_FILE);
  const ch = readChannel(raw);
  const accountKey = accountKeyOf(ch);
  if (!accountKey) return null;
  const user = ch.userInfo || {};
  const email = typeof user.email === "string" ? user.email : null;
  const name = user.displayName || user.name || user.username || null;
  const shortId = accountKey.slice(4, 12);
  return { accountKey, planKey: planKeyOf(ch), shortId, userId: ch.userId, provider: ch.provider, family: ch.family,
    channelLabel: ch.label, email, name, label: name || email || ("账号-" + shortId) };   // 昵称优先：phone 登录的 email 是 xxx@phone.local，不当显示名
}

/* ---------------- 快照读 / 写 / 备份 / 恢复 ---------------- */

const RENAME_RETRY_ERRORS = new Set(["EPERM", "EBUSY", "EACCES"]);
function sleepSync(ms) {   // 原子替换全程同步调用（quit 处理器内），退避只能同步等
  if (typeof Atomics !== "undefined" && typeof SharedArrayBuffer !== "undefined") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  else { const until = Date.now() + ms; while (Date.now() < until) { } }
}
/** Windows 上目标被杀软 / 索引器 / 读者的短开句柄占用时 rename 报 EPERM / EBUSY / EACCES：这些占用是微秒级，
 *  短退避重试（同 runtime_lock._replace_retrying）；永久性拒绝只是多等约 250ms 再上抛同一异常。 */
function replaceFile(tmp, file) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      if (process.platform !== "win32" || !RENAME_RETRY_ERRORS.has(e.code) || attempt >= 4) throw e;
      sleepSync(25 * (attempt + 1));
    }
  }
}

function atomicWrite(file, content) {
  const tmp = file + ".zusage-" + crypto.randomUUID() + ".tmp";
  let created = false;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, content, "utf8");
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    // 临时文件与目标同目录：继承所在目录的权限（宿主文件与宿主自己写出的同级，插件自有文件靠数据目录 ACL），不另行收紧
    replaceFile(tmp, file);
    created = false;
  } finally {
    if (created) try { fs.unlinkSync(tmp); } catch (e) { }
  }
}

function readOptional(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

// 宿主 OAuthCredentialRepo 的会话组；同一文件里的远端工作区等凭据不属于账号切换。
function isLoginCredential(key) {
  return key === "zcodejwttoken" || /^oauth:(?:active_provider|session_revision|linked_bigmodel|login_attribution|(?:bigmodel|zai|zai_cn):(?:access_token|refresh_token|user_info))$/.test(key);
}

function selectCredentials(credentials, selectLogin) {
  return Object.fromEntries(Object.entries(credentials).filter(([key]) => isLoginCredential(key) === selectLogin));
}

function readSnapshot() {
  const raw = readOptional(hostOnce().CREDENTIALS_FILE);
  const credentials = raw === null ? {} : parseJsonText(raw);
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) throw new Error("宿主凭据文件格式无效");
  // 当前登录通道所属家族的团队选择随快照走（还原切换时写回 setting.json）；家族未知按个人处理存 null
  const family = familyOfLoginProvider(readChannel(credentials).provider);
  return { credentials: JSON.stringify(selectCredentials(credentials, true)), config: readJsonFile(hostOnce().CONFIG_FILE),
    teamSelection: family ? readTeamSelection(family) : null };
}

function readLastBackup() {
  if (fs.existsSync(BACKUP_FILE)) return JSON.parse(fs.readFileSync(BACKUP_FILE, "utf8"));
  const credentials = readOptional(path.join(BACKUP_DIR, "credentials.json"));
  return credentials === null ? null : { credentials };
}

function hasLastBackup() {
  try { return !!extractFingerprint({ credentialsText: readLastBackup()?.credentials }); } catch (e) { return false; }
}

function validateSwitchTarget(target, now = Date.now()) {
  const credentials = parseJsonText(target?.credentials);
  const channel = readChannel(credentials);
  const profile = extractFingerprint({ credentialsText: target?.credentials });
  if (!profile || !channel.userInfo) throw new Error("无法恢复目标账号，请重新登录后更新快照");
  if (channel.provider !== "bigmodel" && !channel.zcodeJwt.trim()) throw new Error("目标账号缺少登录凭据，请重新登录后更新快照");
  const tokens = [channel.zcodeJwt];
  if (channel.provider !== "zai_cn") tokens.push(safeDecrypt(credentials[`oauth:${channel.provider}:access_token`]));
  if (tokens.some((token) => jwtExpiring(token, 0))) throw new Error("目标账号的登录凭据已过期，请重新登录后更新快照");
  return profile;
}

function hostSettingsForSwitch() {
  const raw = readOptional(SETTING_FILE);
  const settings = raw === null ? {} : parseJsonText(raw);
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("宿主设置格式无效");
  if (hostPaths(settings).credsPath !== hostOnce().CREDENTIALS_FILE) throw new Error("宿主数据目录已更改，请先完成迁移重启");
  return { raw, settings };
}

const LABEL_MAX = 24;   // 与输入框 maxlength 一致
function cleanLabel(value) {
  if (typeof value !== "string") throw new Error("账号备注名必须是文本");
  const v = value.trim();
  if (v.length > LABEL_MAX) throw new Error("账号备注名不能超过 24 个字符");
  return v;
}

/** 从已解析的 setting.json 对象里读 family 家族的「切到团队套餐」选择，只留还原所需的最小形态
 *  （整个 selection 对象可能带宿主内部键，如 productId，不原样入快照）。读取口径与 quota 链的
 *  teamSelectionOf 同源：新式键（kind=team-coding-plan）→ {family,kind,organizationId,projectId}；
 *  legacy 键（team-plan:builtin:{fam}-coding-plan:{display}:{org}:{project}，各段 URL 编码）→
 *  {family,legacy:原始字符串}（不解码，还原时逐字写回）；没切团队 / 形状不符 → null。
 *  返回值含义：对象=记录的团队选择；null=明确未切团队。 */
function teamSelectionInSettings(settings, family) {
  const sel = (settings.providerFamilyConnectionSelections || {})[family];
  // 新式选择键：kind 必须是 team-coding-plan 才算团队（个人套餐的选择形状不同，不做还原）
  if (sel && typeof sel === "object" && sel.kind === "team-coding-plan") {
    const organizationId = String(sel.organizationId || "").trim();
    const projectId = String(sel.projectId || "").trim();
    // 形状不全（缺 org/project）：宿主读到也会按个人链走，这里同口径存 null
    return organizationId && projectId ? { family, kind: sel.kind, organizationId, projectId } : null;
  }
  // 新式键不是团队形状（或没有）：与宿主读取口径一致，继续看 legacy 键
  // legacy 选择键只认段数正确的形状（display 段宿主也忽略）；原样整串存入，解码只由使用方做
  const legacy = String((settings.modelProviderFamilySelectedKeys || {})[family] || "").trim();
  const legacyPrefix = "team-plan:builtin:" + family + "-coding-plan:";
  if (legacy.indexOf(legacyPrefix) === 0 && legacy.slice(legacyPrefix.length).split(":").length === 3) {
    return { family, legacy };
  }
  // 两个键都没有有效的团队选择：显式 null（切换时清掉该家族的两个键）
  return null;
}

/** 读 setting.json 里 family 家族的团队选择（快照用）。setting.json 读不到（未生成 / JSON 损坏）
 *  → undefined：快照缺省该字段，还原时按个人清键。 */
function readTeamSelection(family) {
  // 家族未知（登录通道不认识）：没有可同步的家族键，按个人处理
  if (!family) return null;
  const settings = readJsonFile(SETTING_FILE);
  // setting.json 还没生成 / 读不出来：无法判定，快照缺省该字段（undefined 序列化时被丢弃）
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return undefined;
  return teamSelectionInSettings(settings, family);
}

/** 套餐家族字段同步（仅启动期对账用：写盘中断后按已落盘的登录通道补齐 providerFamilyDomain；
 *  切换路径走 familyTeamWrite + applyTeamSelection，团队选择随切换事务落盘，对账没有快照在手、不碰团队选择）。
 *  返回事务步骤 [文件, 原文, 新文]。 */
function familyWrite(rawSetting, settings, family) {
  settings.providerFamilyDomain = family;
  settings.providerFamilyDomainUpdatedAt = Date.now();
  settings.providerFamilyDomainMigrated = true;
  return [SETTING_FILE, rawSetting, JSON.stringify(settings, null, 2)];
}

/** 把 settings 里 family 家族的团队选择就地同步为快照记录的值，返回是否发生变更（没变就不写 setting.json）。
 *  - 快照记录了团队选择（family 匹配、形状完整）→ 按记录形态写回：与捕获时同形态逐字还原——宿主当初
 *    为该账号写的就是这个形态，换形态落盘等于替宿主做格式迁移，还会丢掉 selection 上的宿主内部键；
 *    同时清掉另一形态的同家族键（两键并存时宿主按新式键优先，不清会读错）。
 *  - 显式 null / 旧快照缺字段（undefined）/ 形状不符 → 删掉该家族的两个键：旧快照宁可让用户重新选一次
 *    团队，也不能把上一个账号的团队项目串给新登录的账号用。
 *  另一个家族的键、以及与团队无关的内容一律不动；父对象删空即移除，不留空壳。 */
function applyTeamSelection(settings, family, teamSelection) {
  const before = JSON.stringify([settings.providerFamilyConnectionSelections?.[family], settings.modelProviderFamilySelectedKeys?.[family]]);
  const selections = settings.providerFamilyConnectionSelections;
  const legacyKeys = settings.modelProviderFamilySelectedKeys;
  // 判断快照是否带可还原的团队选择：legacy 字符串 / 新式对象二选一；undefined（旧快照）与 null 同按个人处理
  const recorded = teamSelection && teamSelection.family === family && typeof teamSelection.legacy === "string" && teamSelection.legacy.trim()
    ? { legacy: teamSelection.legacy }
    : teamSelection && teamSelection.family === family && teamSelection.kind === "team-coding-plan"
      && typeof teamSelection.organizationId === "string" && teamSelection.organizationId.trim()
      && typeof teamSelection.projectId === "string" && teamSelection.projectId.trim()
      ? { kind: teamSelection.kind, organizationId: teamSelection.organizationId, projectId: teamSelection.projectId }
      : null;
  if (recorded && recorded.legacy !== undefined) {
    // legacy 形态：原样写回 legacy 键，清除新式键以免二义
    if (!settings.modelProviderFamilySelectedKeys) settings.modelProviderFamilySelectedKeys = {};
    settings.modelProviderFamilySelectedKeys[family] = recorded.legacy;
    if (selections && Object.hasOwn(selections, family)) delete selections[family];
  } else if (recorded) {
    // 新式形态：最小对象写回新式键（只含还原所需字段），清除 legacy 键以免二义
    if (!settings.providerFamilyConnectionSelections) settings.providerFamilyConnectionSelections = {};
    settings.providerFamilyConnectionSelections[family] = recorded;
    if (legacyKeys && Object.hasOwn(legacyKeys, family)) delete legacyKeys[family];
  } else {
    // null / 旧快照：删掉该家族的两个团队键（另一个家族的键原样保留）
    if (selections && Object.hasOwn(selections, family)) delete selections[family];
    if (legacyKeys && Object.hasOwn(legacyKeys, family)) delete legacyKeys[family];
  }
  // 父对象删空即移除，不留空壳（restore 分支刚写入目标家族时非空，不会触发）
  for (const key of ["providerFamilyConnectionSelections", "modelProviderFamilySelectedKeys"]) {
    if (settings[key] && !Object.keys(settings[key]).length) delete settings[key];
  }
  return before !== JSON.stringify([settings.providerFamilyConnectionSelections?.[family], settings.modelProviderFamilySelectedKeys?.[family]]);
}

/** 切换路径的 setting.json 写入步骤：目标家族的团队选择已由 applyTeamSelection 就地应用进 settings，
 *  这里补齐套餐家族字段并成形，返回事务步骤 [文件, 原文, 新文]。家族字段与团队选择因此合在
 *  同一份 JSON、事务里的同一步原子写——写盘中断不会出现「家族换了、团队选择没换」的中间态。 */
function familyTeamWrite(rawSetting, settings, family) {
  settings.providerFamilyDomain = family;
  settings.providerFamilyDomainUpdatedAt = Date.now();
  settings.providerFamilyDomainMigrated = true;
  return [SETTING_FILE, rawSetting, JSON.stringify(settings, null, 2)];
}

/** 在已确认退出时替换账号。全局 config.json 保持原样。
 *  写盘前先落待决记录（state:"pending"）：写盘中途断电 / 被杀时，下次启用由 reconcileLastSwitch 收尾。 */
function switchSnapshot(target, restart, record) {
  const { raw: rawSetting, settings } = hostSettingsForSwitch();
  const current = readOptional(hostOnce().CREDENTIALS_FILE);
  const currentCredentials = current === null ? {} : parseJsonText(current);
  if (!currentCredentials || typeof currentCredentials !== "object" || Array.isArray(currentCredentials)) {
    throw new Error("宿主凭据文件格式无效");
  }
  const targetProfile = validateSwitchTarget(target);
  ensureDataDir();
  ensurePrivateDir(BACKUP_DIR);
  const journal = Object.assign({}, record || {}, { state: "pending", at: Date.now(), targetKey: targetProfile.accountKey });
  writeLastSwitch(journal);

  const family = targetProfile.family;
  const updateFamily = settings.providerFamilyDomain !== family;
  const previousBackup = readOptional(BACKUP_FILE);
  // 切换前当前登录家族的团队选择随备份走（从 hostSettingsForSwitch 已解析的 settings 里取，不再读一次盘，
  // 也不多占一次 setting.json 的读取——切换事务的读回比对按读取次数计数）：回滚时据此写回
  const beforeTeamSelection = teamSelectionInSettings(settings, familyOfLoginProvider(readChannel(currentCredentials).provider));
  const beforeLogin = JSON.stringify(selectCredentials(currentCredentials, true));
  const targetLogin = selectCredentials(parseJsonText(target.credentials), true);
  const nextCredentials = JSON.stringify({ ...selectCredentials(currentCredentials, false), ...targetLogin }, null, 2);
  const changes = [
    [BACKUP_FILE, previousBackup, JSON.stringify({ credentials: beforeLogin, teamSelection: beforeTeamSelection })],
    [hostOnce().CREDENTIALS_FILE, current, nextCredentials],
  ];
  // 目标家族的团队选择就地应用进 settings 并判定是否需要写盘（快照缺字段/未切团队=清键；没变就不写）
  const updateTeam = applyTeamSelection(settings, family, target.teamSelection);
  // 家族字段或团队选择任一有变化都要写 setting.json：合并为同一份 JSON、事务里的同一步原子写（不拆两次写）
  if (updateFamily || updateTeam) changes.push(familyTeamWrite(rawSetting, settings, family));
  const applied = [];
  try {
    for (const change of changes) {
      if (readOptional(change[0]) !== change[1]) throw new Error("宿主或账号数据已变更");
      atomicWrite(change[0], change[2]);
      applied.push(change);
    }
    // 家族与团队选择都无需写时也要核对设置原文未变，避免迁移在切换期间发生。
    if (!(updateFamily || updateTeam) && readOptional(SETTING_FILE) !== rawSetting) throw new Error("宿主设置已变更");
    if (restart && restart() === false) throw new Error("无法安排重启");
  } catch (e) {
    let recoveryFailed = false;
    for (const [file, original, written] of applied.reverse()) {
      if (file === BACKUP_FILE && recoveryFailed) continue;
      try {
        if (readOptional(file) !== written) { recoveryFailed = true; continue; }
        if (original === null) fs.unlinkSync(file);
        else atomicWrite(file, original);
      } catch (restoreError) { recoveryFailed = true; }
    }
    const message = recoveryFailed ? "切换失败，自动恢复未完成" : "切换失败，原登录态已保留";
    writeLastSwitch(Object.assign({}, journal, { state: "done", ok: false, error: message }));
    throw new Error(message, { cause: e });
  }
  writeLastSwitch(Object.assign({}, journal, { state: "done", ok: true }));
}

function writeLastSwitch(record) {
  try {
    ensureDataDir();
    atomicWrite(LAST_SWITCH_FILE, JSON.stringify(Object.assign({}, record), null, 2));
  } catch (e) { }
}

function readLastSwitch() {
  return readJsonFile(LAST_SWITCH_FILE);
}

/** 待决记录指向的切换目标（回滚＝备份；普通切换＝按 id 取快照）。读不到返回 null（按个人处理）。 */
function targetOfJournal(rec) {
  try {
    if (rec.mode === "rollback") return readLastBackup();
    if (typeof rec.id === "string" && rec.id) return loadSnapshot(rec.id);
  } catch (e) { }
  return null;
}

/** 启动期对账：上次切换停在写盘中途（待决记录没收尾）。登录态已是目标账号时，
 *  按已落盘的登录通道补齐 providerFamilyDomain，并按切换目标（快照 / 备份）还原团队选择；
 *  其余情况（还没写到凭据、已全部写完）只把记录收尾。
 *  返回 { interrupted, repaired } 或 null（没有待决记录）。 */
function reconcileLastSwitch() {
  ensureDataDir();
  const rec = readLastSwitch();
  if (!rec || rec.state !== "pending") return null;
  const finish = (extra) => writeLastSwitch(Object.assign({}, rec, { state: "done", interrupted: true }, extra));
  try {
    const current = readOptional(hostOnce().CREDENTIALS_FILE);
    const credentials = current === null ? {} : parseJsonText(current);
    if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) throw new Error("宿主凭据文件格式无效");
    const channel = readChannel(credentials);
    if (!rec.targetKey || accountKeyOf(channel) !== rec.targetKey || !channel.family) {
      finish({ ok: false, outcome: "not-applied" });
      return { interrupted: true, repaired: false };
    }
    const raw = readOptional(SETTING_FILE);
    const settings = raw === null ? {} : parseJsonText(raw);
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("宿主设置格式无效");
    // 团队选择同样要还原：写盘顺序是 备份 → 凭据 → setting.json，进程可能在「凭据已写、setting.json 未写」时中断，
    // 那时盘上是目标账号的登录态配上一个账号的团队选择。目标读不到（快照已删 / 旧记录无 id）按个人处理，
    // 与切换时「旧快照缺字段＝清掉目标家族的两个团队键」同口径——宁可让用户重选一次团队，也不串用别人的团队项目。
    const target = targetOfJournal(rec);
    const updateFamily = settings.providerFamilyDomain !== channel.family;
    const updateTeam = applyTeamSelection(settings, channel.family, target ? target.teamSelection : null);
    if (!updateFamily && !updateTeam) {
      finish({ ok: true, outcome: "consistent" });
      return { interrupted: true, repaired: false };
    }
    const [file, original, text] = familyTeamWrite(raw, settings, channel.family);
    // 写前读回比对（与 switchSnapshot 同款）：宿主此刻也在写 setting.json 就放弃这次补齐，下次启动再试
    if (readOptional(file) !== original) return { interrupted: true, repaired: false, conflict: true };
    atomicWrite(file, text);
    finish({ ok: true, outcome: "repaired" });
    return { interrupted: true, repaired: true };
  } catch (e) {
    // 读盘 / 解析 / 写入出错（文件被占、设置写到一半、写入被拒）：不收尾，下次启用再试；
    // 调用方每次都会把「对账未完成」提示给用户，确定性错误（凭据文件损坏）也只是每次启动多读一次。
    return { interrupted: true, repaired: false, failed: true };
  }
}

/* ---------------- 快照管理（list / capture / load / remove / rename / apikey） ---------------- */

function checkedId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error("账号 ID 无效");
  return id;
}
function metaPath(id) { return path.join(STORE_DIR, checkedId(id) + ".meta.json"); }
function snapPath(id) { return path.join(STORE_DIR, checkedId(id) + ".snap.json"); }

function ensureStore() {
  ensureDataDir();
  ensurePrivateDir(STORE_DIR);
}

/** 展示名：备注 > 昵称 > 指纹 label。没填备注的快照 meta.label 存的是指纹 label，而旧快照的指纹 label 按邮箱优先
 *  （手机号登录是 xxx@phone.local）——带 @ 的旧值在有昵称时让位给昵称。meta.label 不区分备注与指纹 label：
 *  备注本身含 @ 时同样会被昵称顶替。 */
function displayLabel(meta, fp, id) {
  const raw = meta?.label || fp?.label || id;
  const nick = fp?.name || meta?.name;
  return nick && typeof raw === "string" && raw.includes("@") ? nick : raw;
}

function listAccounts() {
  ensureStore();
  const result = [];
  const ids = new Set(fs.readdirSync(STORE_DIR).map((file) => /^(.*)\.(?:meta|snap)\.json$/.exec(file)?.[1]).filter(Boolean));
  for (const id of ids) {
    let meta = null, fp = null;
    try {
      checkedId(id);
      try { meta = accountMeta(id); } catch (e) { }
      try { fp = extractFingerprint({ credentialsText: loadSnapshot(id).credentials }); } catch (e) { }
      result.push({
        id, accountKey: fp?.accountKey || null, shortId: fp?.shortId || meta?.shortId,
        provider: fp?.provider || null, family: fp?.family || null,
        channelLabel: fp?.channelLabel || null,
        label: displayLabel(meta, fp, id),
        email: fp?.email || meta?.email,
        name: fp?.name || meta?.name, note: meta?.note, capturedAt: meta?.capturedAt,
        autoToken: tokenSummary(fp?.planKey), hasApiKey: !!meta?.apiKey, complete: !!(meta && fp),
      });
    } catch (e) { }
  }
  return result.sort((a, b) => (a.capturedAt || 0) - (b.capturedAt || 0));
}

function captureSnapshot({ label } = {}) {
  const snap = readSnapshot();
  const fp = extractFingerprint({ credentialsText: snap.credentials });
  if (!fp) throw new Error("无法确认当前账号身份，请重新登录或稍后再试");
  const existing = listAccounts().find((a) => a.accountKey === fp.accountKey || (a.id === fp.accountKey && !a.accountKey));
  const id = existing?.id || fp.accountKey;
  let oldMeta = null;
  if (existing) {
    try { oldMeta = accountMeta(id); }
    catch (e) { if (fs.existsSync(metaPath(id))) throw e; }
  }
  const clean = label === undefined || label === null ? undefined : cleanLabel(label);
  // config.json 里的查询 Key 仅保留已确认属于本账号的一条（宿主原存储形态，密文原样、使用时才解密），避免复制全局自定义供应商的凭据。
  const owned = pickConfigKeyEntry(snap.config, fp.planKey);
  const config = owned ? JSON.stringify({ provider: { account: { options: { apiKey: owned.raw } } } }) : null;
  if (!oldMeta) {
    if (!existing && (fs.existsSync(metaPath(id)) || fs.existsSync(snapPath(id)))) throw new Error("已有同名快照无法读取，请先检查账号列表");
    const meta = { id, shortId: fp.shortId, label: clean || fp.label, capturedAt: Date.now() };
    atomicWrite(metaPath(id), JSON.stringify(meta, null, 2));
  }
  try {
    // teamSelection 是可选字段（读不到 setting.json 时为 undefined，序列化后省略，旧快照形状不变）
    atomicWrite(snapPath(id), JSON.stringify({ credentials: snap.credentials, config, teamSelection: snap.teamSelection }));
  } catch (e) {
    if (!oldMeta) try { fs.unlinkSync(metaPath(id)); } catch (cleanupError) { }
    throw e;
  }
  return { id, label: oldMeta?.label || clean || fp.label, updated: !!existing };
}

function loadSnapshot(id) {
  const p = snapPath(id);
  protectExistingFile(p);
  if (!fs.existsSync(p)) throw new Error("找不到账号快照: " + id);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function accountMeta(id) {
  protectExistingFile(metaPath(id));
  if (!fs.existsSync(metaPath(id))) throw new Error("找不到账号: " + id);
  return JSON.parse(fs.readFileSync(metaPath(id), "utf8"));
}

/** 设置/清除账号的手填长效 apiKey（存在 meta；格式校验 32hex.16位） */
function setApiKey(id, apiKey, accountKey) {
  const m = accountMeta(id);
  const v = String(apiKey || "").trim();
  if (v) {
    if (!accountKey || !isApiKey(v)) throw new Error("apiKey 格式不对（应为 32位hex.16位字母数字，在 bigmodel.cn 控制台复制）");
    m.apiKey = v;
    m.apiKeyAccount = accountKey;
  } else {
    delete m.apiKey;
    delete m.apiKeyAccount;
  }
  atomicWrite(metaPath(id), JSON.stringify(m, null, 2));
  return m;
}

function getApiKey(id, accountKey) {
  try {
    const meta = accountMeta(id);
    return accountKey && meta.apiKeyAccount === accountKey ? meta.apiKey || null : null;
  } catch (e) { return null; }
}

function removeSnapshot(id) {
  ensureStore();
  let removed = 0;
  for (const f of [snapPath(id), metaPath(id)]) {
    protectExistingFile(f);   // 目录与目标文件都过校验（非链接、普通文件）再删
    try { fs.unlinkSync(f); removed++; }
    catch (e) { if (e.code !== "ENOENT") throw new Error("无法删除账号快照，请重试", { cause: e }); }
  }
  return removed > 0;
}

function renameAccount(id, label, note) {
  const m = accountMeta(id);
  if (label) m.label = cleanLabel(label);
  if (note !== undefined) {
    if (typeof note !== "string" || note.length > 200) throw new Error("账号备注不能超过 200 个字符");
    m.note = note;
  }
  atomicWrite(metaPath(id), JSON.stringify(m, null, 2));
  return m;
}

/** 当前登录态指纹 */
function currentAccount() {
  return extractFingerprint();
}

module.exports = {
  // 路径
  HOME, SETTING_FILE, DATA_DIR, STORE_DIR, BACKUP_DIR, BACKUP_FILE, LAST_SWITCH_FILE, TOKEN_CACHE_FILE, QUOTA_CACHE_FILE,
  // 解析与解密
  parseJsonText, readJsonFile, ensureV2KeyWarm, safeDecrypt, decryptJson, aclInheritsProfile,
  // 通道
  CHANNELS, FAMILY_HOST, channelOf, channelLabel, familyOfLoginProvider,
  readChannel, currentChannel,
  // 令牌缓存
  tokenSummary, cachedToken, forgetToken, rememberToken, rememberFailure, credFingerprint, ownsConfigKey, pickConfigKey, pickConfigKeyEntry,
  readTokenCache, writeTokenCache, TOKEN_SAFETY_MS,
  // 指纹
  decodeJwt, jwtExpiring, extractFingerprint, accountKeyOf, planKeyOf, isApiKey,
  // 快照与登录态
  readSnapshot, readLastBackup, switchSnapshot, hasLastBackup, hostSettingsForSwitch, validateSwitchTarget,
  atomicWrite, ensureDataDir, writeLastSwitch, readLastSwitch, reconcileLastSwitch,
  // 快照管理
  listAccounts, captureSnapshot, loadSnapshot, accountMeta, setApiKey, getApiKey,
  removeSnapshot, renameAccount, currentAccount, metaPath, snapPath, cleanLabel, LABEL_MAX,
};
// 宿主凭据路径与解密器按首次使用才解析（见上），以访问器导出
for (const name of ["ZCODE_V2_DIR", "CREDENTIALS_FILE", "CONFIG_FILE"]) {
  Object.defineProperty(module.exports, name, { enumerable: true, get() { return hostOnce()[name]; } });
}
Object.defineProperty(module.exports, "ahDec", { enumerable: true, get() { return decryptor(); } });
