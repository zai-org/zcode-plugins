"use strict";
/* ZCode 扩展入口（CommonJS）。宿主用 import() 加载本文件并取 activate / deactivate。
 * 放在插件顶层、用 .cjs 后缀，是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与
 * hooks/*.py、commands/*.md、skills/…；新建子目录或 .mjs/.html 会让旧版用户无法自动更新。 */
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const STATE_FILE = "ui-state.json";
/* 标准运行目录（与主桥 inject-main.cjs 的 HERE 同一位置；--dev 布局下主桥写在仓库根，这里的唤起请求
 * 与 python_path 都读不到——开发者布局的已知边界）。ZUSAGE_PLUGIN_RUNTIME 与安装器的同名接缝一致：
 * 宿主的扩展进程不会带它，只有测试用它把扩展指向临时目录（AGENTS.md §6：默认回归不碰个人运行目录）。 */
const RUNTIME_DIR = process.env.ZUSAGE_PLUGIN_RUNTIME || path.join(os.homedir(), ".zcode", "zcode-token-usage-statusbar");
const OPEN_REQ_DIR = RUNTIME_DIR;
const OPEN_REQ_FILE = "ext-open-request.json";
const OPEN_ACK_FILE = "ext-open-ack.json";
const EXT_STATUS_FILE = "ext-status.json";
const CAPTURE_FILE = "req-capture.json";
const CONFIG_FILE = "config.json";
const INSIGHTS_STATE_URI = "ui://zcode-token-usage-statusbar/insights/state";
const CONTEXT_STATE_URI = "ui://zcode-token-usage-statusbar/context/state";
const PERF_STATE_URI = "ui://zcode-token-usage-statusbar/perf/state";
const STALE_OPEN_REQ_MS = 15000;
/* 唤起请求轮询兜底的周期：fs.watch 之外的兜底，10 秒一拍，
 * 激活时读一次；watcher 报 error 时另立即补一拍。 */
const OPEN_REQ_POLL_MS = 10000;
/* 会话 id 的形状：ext-open-request.json 文件链与 zusage_open_context 工具入参同一道门
 * （与主桥写请求文件前的校验同款正则）。 */
const SESSION_ID_RE = /^sess_[A-Za-z0-9_-]{1,120}$/;

function readJsonSafe(filePath) {
  try {
    // 带字节序标记的 JSON 直接 parse 会整份读成 null：与主桥读宿主 config.json 同款先去掉开头的 U+FEFF
    return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/* 同步睡一小会儿：写入点都在异步流程里，最长不过百来毫秒，不值得把调用链改成 Promise。
 * Atomics.wait 在 Node 主线程与 worker 都可用；宿主若不允许（抛 TypeError），退化为忙等。 */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) { /* busy wait */ }
  }
}

/* 覆盖已存在目标的 rename 在 Windows 上会被瞬时句柄（杀毒、搜索索引、并发读者）拒绝（EPERM / EBUSY /
 * EACCES）：有界退避重试；始终失败时清掉临时文件再上抛，不在目录里留 .tmp。 */
function renameWithRetry(tmp, filePath, attempts = 5) {
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (e) {
      const transient = e && (e.code === "EPERM" || e.code === "EBUSY" || e.code === "EACCES");
      if (!transient || i >= attempts) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
      sleepSync(10 * i);
    }
  }
}

function writeJsonAtomic(filePath, obj) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}`);
  fs.writeFileSync(tmp, JSON.stringify(obj), "utf8");
  renameWithRetry(tmp, filePath);
}

/* 请求抓包开关：运行目录 req-capture.json 的 enabled===true。引擎 prologue（engine-patch.cjs
 * CAPTURE_PROLOGUE）每次模型请求前读它（5 秒 mtime 缓存）；只落 system 与工具 schema。 */
function readCaptureConfig(configPath) {
  // 文件缺失、损坏或 enabled 不是布尔 true，一律按关闭
  try {
    const d = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return { enabled: Boolean(d && typeof d === "object" && d.enabled === true) };
  } catch {
    return { enabled: false };
  }
}

function writeCaptureConfig(configPath, enabled) {
  writeJsonAtomic(configPath, { enabled: enabled === true });   // 与 readCaptureConfig 同样严格：只有布尔 true 才写开启
  return readCaptureConfig(configPath);
}

/* 侧边栏「上下文洞察」入口开关：运行目录 config.json 的
 * insights_entry_enabled 只有布尔 false 才隐藏左侧主导航的条目；缺字段与其它值（"false" 字符串、0、null）、
 * 缺失或损坏的配置一律显示。 */
function insightsEntryHidden(cfg) {
  return Boolean(cfg && typeof cfg === "object" && cfg.insights_entry_enabled === false);
}

/* context_browser 入参 → zusage.py session-browser 的选项（单个 JSON 位置参数）：
 * 逐轮模式（turnId）与游标翻页（before=上一页最老一条的 sequence/time/id）；越界或畸形值不透传。 */
function browserOptions(input) {
  const num = (v, dflt, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
  const opts = { limit: num(input && input.limit, 80, 1, 300), offset: num(input && input.offset, 0, 0, 1e6) };
  const tid = input && typeof input.turnId === "string" ? input.turnId : "";
  if (tid && tid.length <= 128) opts.turnId = tid;
  const b = input && input.before;
  const s = b && typeof b === "object" ? b.s : undefined;
  const sOk = typeof s === "number" || (typeof s === "string" && s.trim() !== "");   // Number(null)/Number("") 会变成 0，不能当游标
  if (sOk && Number.isFinite(Number(s))) {
    opts.before = { s: Number(s), t: Number(b.t) || 0, id: String(b.id || "").slice(0, 128) };
  }
  return opts;
}

/* performance_trace 入参钳位（与 browserOptions 同款纪律：越界或畸形值不透传）。
 * limit 钳成 1..200 的小页——runZusageCli 是 15s 超时的一次性 execFile，trace 必须小页
 * （P3 冻结 §5）；游标是不透明串，只限长度、不解析；turn_id 与 zusage.py 同界（≤160）。 */
function perfTraceOptions(input) {
  const opts = { limit: 200 };
  const n = Number(input && input.limit);
  if (Number.isFinite(n)) opts.limit = Math.max(1, Math.min(200, n));
  const cur = input && typeof input.cursor === "string" ? input.cursor.trim() : "";
  if (cur && cur.length <= 1024) opts.cursor = cur;
  const sid = input && typeof input.sessionId === "string" ? input.sessionId.trim() : "";
  if (sid && !SESSION_ID_RE.test(sid)) return { ok: false, error: "invalid sessionId" };
  if (sid) opts.sessionId = sid;
  const tid = input && typeof input.turnId === "string" ? input.turnId.trim() : "";
  if (tid) {
    if (tid.length > 160) return { ok: false, error: "invalid turnId" };
    opts.turnId = tid;
  }
  return { ok: true, opts };
}

function expandHome(p, homeDir) {
  if (typeof p !== "string" || !p) return "";
  if (p === "~") return homeDir;
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(homeDir, p.slice(2));
  return p;
}

function existsSafe(p) {
  if (!p || typeof p !== "string") return false;
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

function isUnderRoot(targetPath, rootPath) {
  if (!targetPath || !rootPath) return false;
  const rel = path.relative(rootPath, targetPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function detectAppResourcesDir() {
  if (typeof process.resourcesPath === "string" && existsSafe(process.resourcesPath)) {
    return process.resourcesPath;
  }
  const exec = typeof process.execPath === "string" ? process.execPath : "";
  const appIdx = exec.indexOf(".app/Contents/");
  if (appIdx > 0) {
    const cand = path.join(exec.slice(0, appIdx + 4), "Contents", "Resources");
    if (existsSafe(cand)) return cand;
  }
  if (process.platform === "darwin" && existsSafe("/Applications/ZCode.app/Contents/Resources")) {
    return "/Applications/ZCode.app/Contents/Resources";
  }
  return "";
}

function loadInstalledPlugins(homeDir) {
  const regPath = path.join(homeDir, ".zcode", "cli", "plugins", "installed_plugins.json");
  const raw = readJsonSafe(regPath);
  if (!raw || !Array.isArray(raw.plugins)) return [];
  return raw.plugins.filter((p) => p && typeof p.installPath === "string" && p.installPath);
}

function resolveSkillPath(skillName, { workspaceDir, homeDir, installedPlugins, appResourcesDir }) {
  if (!skillName || typeof skillName !== "string" || skillName === "skills_listing") return "";
  const raw = skillName.trim();
  if (!raw || raw.includes("..") || raw.includes("/") || raw.includes("\\")) {
    const expanded = expandHome(raw, homeDir);
    if (path.isAbsolute(expanded) && existsSafe(expanded)) return expanded;
    return "";
  }
  let pluginPrefix = "";
  let bareName = raw;
  const colonIdx = raw.indexOf(":");
  if (colonIdx > 0) {
    pluginPrefix = raw.slice(0, colonIdx);
    bareName = raw.slice(colonIdx + 1);
  }
  const pickExisting = (dir) => {
    if (!dir) return "";
    const skillMd = path.join(dir, "SKILL.md");
    if (existsSafe(skillMd)) return skillMd;
    if (existsSafe(dir)) return dir;
    return "";
  };

  if (pluginPrefix) {
    for (const plug of installedPlugins) {
      if (plug.name === pluginPrefix || (typeof plug.id === "string" && plug.id.startsWith(pluginPrefix + "@"))) {
        const hit = pickExisting(path.join(plug.installPath, "skills", bareName));
        if (hit) return hit;
      }
    }
  }

  const bases = [];
  if (workspaceDir) {
    bases.push(
      path.join(workspaceDir, ".zcode", "skills", bareName),
      path.join(workspaceDir, ".claude", "skills", bareName),
      path.join(workspaceDir, ".agents", "skills", bareName),
    );
  }
  if (homeDir) {
    bases.push(
      path.join(homeDir, ".zcode", "skills", bareName),
      path.join(homeDir, ".claude", "skills", bareName),
      path.join(homeDir, ".agents", "skills", bareName),
      path.join(homeDir, ".codex", "skills", bareName),
      path.join(homeDir, ".codex", "skills", ".system", bareName),
    );
  }
  for (const cand of bases) {
    const hit = pickExisting(cand);
    if (hit) return hit;
  }

  for (const plug of installedPlugins) {
    const hit = pickExisting(path.join(plug.installPath, "skills", bareName));
    if (hit) return hit;
  }

  if (appResourcesDir) {
    const pkgsDir = path.join(appResourcesDir, "glm", "packages");
    const bundledHit = pickExisting(path.join(pkgsDir, "bundled-skills", "skills", bareName));
    if (bundledHit) return bundledHit;
    const directPkgHit = pickExisting(path.join(pkgsDir, `${bareName}-plugin`, "skills", bareName));
    if (directPkgHit) return directPkgHit;
    try {
      for (const entry of fs.readdirSync(pkgsDir)) {
        const hit = pickExisting(path.join(pkgsDir, entry, "skills", bareName));
        if (hit) return hit;
      }
    } catch { /* ignore */ }
  }
  return "";
}

function resolveMcpToolPath(toolName, { workspaceDir, homeDir, installedPlugins }) {
  if (typeof toolName !== "string" || !toolName.startsWith("mcp__")) return "";
  const parts = toolName.split("__");
  const serverName = parts[1] || "";
  if (!serverName) return "";

  for (const plug of installedPlugins) {
    if (serverName.includes(plug.name)) {
      const mcpJson = path.join(plug.installPath, ".mcp.json");
      if (existsSafe(mcpJson)) return mcpJson;
      if (existsSafe(plug.installPath)) return plug.installPath;
    }
    const mcpJson = path.join(plug.installPath, ".mcp.json");
    const cfg = readJsonSafe(mcpJson);
    const servers = (cfg && (cfg.mcpServers || cfg)) || null;
    if (servers && typeof servers === "object" && Object.prototype.hasOwnProperty.call(servers, serverName)) {
      return mcpJson;
    }
  }
  if (workspaceDir) {
    const wsMcp = path.join(workspaceDir, ".mcp.json");
    if (existsSafe(wsMcp)) return wsMcp;
  }
  if (homeDir) {
    const userCfg = path.join(homeDir, ".zcode", "cli", "config.json");
    if (existsSafe(userCfg)) return userCfg;
  }
  return "";
}

function enrichContextPaths(composition, opts = {}) {
  const homeDir = opts.homeDir || os.homedir();
  const workspaceDir = typeof opts.workspaceDir === "string" && existsSafe(opts.workspaceDir) ? opts.workspaceDir : "";
  const appResourcesDir = opts.appResourcesDir !== undefined ? opts.appResourcesDir : detectAppResourcesDir();
  const installedPlugins = Array.isArray(opts.installedPlugins) ? opts.installedPlugins : loadInstalledPlugins(homeDir);

  const contextPaths = {
    homeDir,
    workspaceDir,
    categories: {},
    itemPaths: {},
  };
  if (!composition || !Array.isArray(composition.categories)) return contextPaths;

  const pushUnique = (arr, labelZh, labelEn, targetPath) => {
    if (!targetPath || !existsSafe(targetPath)) return;
    if (!arr.some((x) => x.path === targetPath)) {
      arr.push({ labelZh, labelEn, path: targetPath });
    }
  };

  for (const cat of composition.categories) {
    if (!cat || !cat.id) continue;
    const catPaths = [];
    const itemMap = {};

    if (cat.id === "meta_user_context") {
      if (workspaceDir) {
        pushUnique(catPaths, "项目 AGENTS.md", "Project AGENTS.md", path.join(workspaceDir, "AGENTS.md"));
        pushUnique(catPaths, ".zcode/AGENTS.md", ".zcode/AGENTS.md", path.join(workspaceDir, ".zcode", "AGENTS.md"));
        pushUnique(catPaths, "项目 CLAUDE.md", "Project CLAUDE.md", path.join(workspaceDir, "CLAUDE.md"));
      }
      if (homeDir) {
        pushUnique(catPaths, "全局 AGENTS.md", "Global AGENTS.md", path.join(homeDir, ".zcode", "AGENTS.md"));
        pushUnique(catPaths, "记忆目录", "Memories", path.join(homeDir, ".zcode", "cli", "memories", "projects"));
      }
    } else if (cat.id === "skills") {
      if (workspaceDir) pushUnique(catPaths, "项目技能目录", "Project skills", path.join(workspaceDir, ".zcode", "skills"));
      if (homeDir) pushUnique(catPaths, "全局技能目录", "Global skills", path.join(homeDir, ".zcode", "skills"));
    } else if (cat.id === "mcp_tool_schemas") {
      if (workspaceDir) pushUnique(catPaths, "项目 .mcp.json", "Project .mcp.json", path.join(workspaceDir, ".mcp.json"));
      if (homeDir) pushUnique(catPaths, "全局 MCP 配置", "Global MCP config", path.join(homeDir, ".zcode", "cli", "config.json"));
    } else if (cat.id === "system_prompt" || cat.id === "tool_prompt" || cat.id === "system_tool_schemas") {
      if (appResourcesDir) {
        const glmEntry = path.join(appResourcesDir, "glm", "zcode.cjs");
        pushUnique(catPaths, "内置引擎", "Built-in engine", existsSafe(glmEntry) ? glmEntry : appResourcesDir);
      }
    } else if (cat.id === "messages" && workspaceDir) {
      pushUnique(catPaths, "会话工作区", "Workspace", workspaceDir);
    }

    for (const it of cat.items || []) {
      if (!it || typeof it.name !== "string") continue;
      const expanded = expandHome(it.name, homeDir);
      if (path.isAbsolute(expanded) && existsSafe(expanded)) {
        itemMap[it.name] = expanded;
        continue;
      }
      if (cat.id === "skills") {
        const sp = resolveSkillPath(it.name, { workspaceDir, homeDir, installedPlugins, appResourcesDir });
        if (sp) itemMap[it.name] = sp;
      } else if (cat.id === "mcp_tool_schemas" || cat.id === "deferred_tool_schemas") {
        const mp = resolveMcpToolPath(it.name, { workspaceDir, homeDir, installedPlugins });
        if (mp) itemMap[it.name] = mp;
      } else if (cat.id === "reminders") {
        if ((it.name === "environment" || it.name === "session_context") && workspaceDir) {
          itemMap[it.name] = workspaceDir;
        } else if (it.name === "agent_listing_delta") {
          const wsAgents = workspaceDir ? path.join(workspaceDir, ".zcode", "agents") : "";
          const globalAgents = homeDir ? path.join(homeDir, ".zcode", "cli", "agents") : "";
          if (existsSafe(wsAgents)) itemMap[it.name] = wsAgents;
          else if (existsSafe(globalAgents)) itemMap[it.name] = globalAgents;
        } else if (it.name === "hook_context") {
          const wsHooks = workspaceDir ? path.join(workspaceDir, ".zcode") : "";
          const globalCfg = homeDir ? path.join(homeDir, ".zcode", "cli", "config.json") : "";
          if (existsSafe(wsHooks)) itemMap[it.name] = wsHooks;
          else if (existsSafe(globalCfg)) itemMap[it.name] = globalCfg;
        }
      }
    }

    if (catPaths.length) contextPaths.categories[cat.id] = catPaths;
    if (Object.keys(itemMap).length) contextPaths.itemPaths[cat.id] = itemMap;
  }

  return contextPaths;
}

function revealOrOpenFolder(rawPath, { allowedRoots = [], platform = process.platform, execFn = execFile, homeDir = os.homedir() } = {}) {
  return new Promise((resolve) => {
    if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) {
      resolve({ ok: false, error: "invalid-path" });
      return;
    }
    const expanded = path.resolve(expandHome(rawPath.trim(), homeDir));
    const normalizedRoots = allowedRoots
      .filter((r) => typeof r === "string" && r.trim())
      .map((r) => path.resolve(r));
    if (!normalizedRoots.some((root) => isUnderRoot(expanded, root))) {
      resolve({ ok: false, error: "forbidden-path" });
      return;
    }

    let target = expanded;
    let st = null;
    try {
      st = fs.statSync(target);
    } catch {
      const parent = path.dirname(target);
      if (normalizedRoots.some((root) => isUnderRoot(parent, root))) {
        try {
          const pst = fs.statSync(parent);
          if (pst.isDirectory()) {
            target = parent;
            st = pst;
          }
        } catch { /* ignore */ }
      }
    }
    if (!st) {
      resolve({ ok: false, error: "path-not-found" });
      return;
    }

    const isFile = st.isFile();
    let realTarget = target;
    if (!isFile) {
      try { realTarget = fs.realpathSync(target); } catch { /* keep target */ }
    }
    // 符号链接：目录换成真实目标后必须仍在受信根内（根内链接指向根外时不揭示）。两边都按真实路径比，
    // 否则 /var → /private/var 这类系统级链接会把根内的普通目录误判成根外。
    const realRoots = normalizedRoots.map((root) => {
      try { return fs.realpathSync(root); } catch { return root; }   // 逐个换真实路径；不存在的根保留原值，不拖累其它根
    });
    if (realTarget !== target && !realRoots.some((root) => isUnderRoot(realTarget, root))) {
      resolve({ ok: false, error: "forbidden-path" });
      return;
    }

    if (platform === "darwin") {
      const args = isFile || realTarget.endsWith(".app") ? ["-R", isFile ? target : realTarget] : [realTarget];
      execFn("open", args, { timeout: 8000 }, (err) => {
        if (err && isFile) {
          execFn("open", [path.dirname(target)], { timeout: 8000 }, (err2) => {
            resolve(err2 ? { ok: false, error: err2.message || "open-failed" } : { ok: true, path: path.dirname(target) });
          });
          return;
        }
        resolve(err ? { ok: false, error: err.message || "open-failed" } : { ok: true, path: isFile ? target : realTarget });
      });
      return;
    }

    if (platform === "win32") {
      const args = isFile ? [`/select,${target}`] : [realTarget];
      execFn("explorer.exe", args, { timeout: 8000, windowsHide: true }, () => {
        // explorer.exe often exits with code 1 even after opening the window successfully
        resolve({ ok: true, path: isFile ? target : realTarget });
      });
      return;
    }

    const dirToOpen = isFile ? path.dirname(target) : realTarget;
    execFn("xdg-open", [dirToOpen], { timeout: 8000 }, (err) => {
      resolve(err ? { ok: false, error: err.message || "open-failed" } : { ok: true, path: dirToOpen });
    });
  });
}

/* 解释器候选与主桥同源（inject-main.cjs readCfg）：运行目录 config.json 的 python_path 优先——安装与
 * 每次 SessionStart 都把 sys.executable 写回它，一定指向带 sqlite3 的那个解释器，状态条与 hooks 走的
 * 就是它；配置里没有时先试主桥的平台默认（Windows 是 python、其它是 python3），再按 hooks 的回退链
 * （hooks/hooks.json 全平台同一串 zcode-python → python3 → python → py -3；本候选链为 Windows 把主桥
 * 平台默认 python 排到 python3 前，其余平台按 hooks 链序）补齐其余候选。
 * 此前这里是一套自写的 python → python3 且只认 ENOENT：Windows 上 PATH 里的 python 常是应用商店的
 * 占位别名——能启动、不报 ENOENT，退出码 9009 并提示去商店安装——于是状态条与 hooks 正常、洞察页
 * 和上下文页却没有数据。zcode-python 打头是为「机器没有独立安装 Python」的形态（PATH 里 python3/python
 * 都是商店存根、也没有 py 启动器，旧链三个候选全部失败）：有 zcode-python 的宿主（3.19.0+ 预装工具就绪）
 * 挂不上它就是 ENOENT，照样让位给后面的用户解释器，互不干扰。 */
function pythonCandidates(runtimeDir, platform = process.platform) {
  const candidates = [];
  const cfg = readJsonSafe(path.join(runtimeDir, "config.json"));
  const configured = cfg && typeof cfg.python_path === "string" ? cfg.python_path.trim() : "";
  if (configured) candidates.push([configured]);
  // 宿主托管稳定入口：运行目录锚点派生绝对路径，
  // 扩展宿主没被注入 preinstalled bin PATH 时也能用（bin 由宿主维护、跨资源版本存活）。
  // 只在入口真实存在时列入：机器没有托管资源时不给每次 CLI 调用加两次注定 ENOENT 的尝试。
  if (runtimeDir) {
    const exeName = platform === "win32" ? "zcode-python.exe" : "zcode-python";
    for (const release of ["production", "preview"]) {
      const entry = path.join(path.dirname(path.resolve(runtimeDir)), "preinstalled-tools", release, "bin", exeName);
      try {
        if (!fs.statSync(entry).isFile()) continue;
      } catch (e) { continue; }
      if (!candidates.some((x) => x[0] === entry)) candidates.push([entry]);
    }
  }
  const chain = platform === "win32" ? [["zcode-python"], ["python"], ["python3"], ["py", "-3"]] : [["zcode-python"], ["python3"], ["python"], ["py", "-3"]];
  for (const c of chain) {
    if (!candidates.some((x) => x.join(" ") === c.join(" "))) candidates.push(c);
  }
  return candidates;
}

/* 候选解释器「不可用」而不只是 ENOENT：没有执行权限；.cmd / .bat 垫片不经 shell 执行报 EINVAL；
 * 应用商店占位别名的退出码 9009。这些都要让位给下一个候选；脚本自身的非零退出不在此列。
 * execFile 的错误对象上：拉不起来的 code 是字符串（ENOENT 等），子进程非零退出的 code 是数值的退出码
 * （没有 status 字段）——9009 必须按数值比。 */
function interpreterUnusable(err) {
  if (!err) return false;
  return err.code === "ENOENT" || err.code === "EACCES" || err.code === "EINVAL" || err.code === "ENOTDIR"
    || err.code === 9009;
}

function runZusageCli(pluginPath, args, hooks) {
  const scriptPath = path.join(pluginPath, "zusage.py");
  const exec = (hooks && hooks.execFile) || execFile;
  const pyCandidates = (hooks && hooks.candidates) || pythonCandidates(RUNTIME_DIR);
  return new Promise((resolve) => {
    let idx = 0;
    const unusable = [];
    function tryNext() {
      if (idx >= pyCandidates.length) {
        // 带上各候选的不可用原因：只报 python not found 会丢掉真实原因（无权限 / 垫片 / 9009）
        const error = "python not found" + (unusable.length ? " (" + unusable.join("; ") + ")" : "");
        resolve({ ok: false, error });
        return;
      }
      const [py, ...preArgs] = pyCandidates[idx++];
      // -X utf8：zusage.py 只把 stdout 钉成 UTF-8，回溯里的本地化文字按区域代码页写 stderr，
      // 这里按 UTF-8 解码会乱码并显示进视图
      exec(
        py,
        [...preArgs, "-B", "-X", "utf8", scriptPath, ...args],
        { timeout: 15000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
        (err, stdout) => {
          if (err) {
            if (interpreterUnusable(err)) {
              unusable.push(py + ": " + (typeof err.code === "number" ? "exit " + err.code : err.code || "unusable"));
              tryNext();
              return;
            }
            resolve({ ok: false, error: err.message || "zusage failed" });
            return;
          }
          try {
            resolve(JSON.parse(stdout));
          } catch (e) {
            resolve({ ok: false, error: "invalid json from zusage.py" });
          }
        },
      );
    }
    tryNext();
  });
}

/* deps 是可选的测试注入面（如 { marketEngine }），透传给市场挂载模块；生产路径不传。 */
async function activate(ctx, deps = {}) {
  const disposables = [];
  const contextViews = new Map();
  const insightsViews = new Set();
  const perfViews = new Set();
  const insightsCache = new Map(); // days -> { data, ts }
  const insightsInflight = new Map(); // days -> Promise
  const INSIGHTS_TTL_MS = 30000;
  const bootAt = Date.now();
  let lastHandledReqId = "";
  let wroteExtStatus = false;
  let currentLocale = "zh-CN";
  let currentSessions = [];
  let watcher = null;
  let watchTimer = null;
  let insightsTimer = null;   // 入口开关的防抖定时器：停用时清掉
  let pollTimer = null;
  let disposed = false;
  const pollMs = OPEN_REQ_POLL_MS;   // 轮询周期：激活时读一次
  const warmTimers = new Set();   // 视图打开后的洞察预热定时器：停用时统一清掉，且不拖住进程

  const uiStatePath = path.join(ctx.extension.dataPath, STATE_FILE);
  const captureConfigPath = path.join(OPEN_REQ_DIR, CAPTURE_FILE);
  let uiState = readJsonSafe(uiStatePath) || {};
  /* 会话跳转授权是宿主 granted 列表的投影：宿主没有只读查询接口，request() 会弹框，不能冷启动调用。
   * 授权成功后把结果持久到 ui-state.json，扩展重启（ZCode 重启）后读回，避免状态回退成未授权。 */
  let sessionsGranted = typeof uiState.sessionsGranted === "boolean" ? uiState.sessionsGranted : null;

  try {
    const env = await ctx.env.get();
    if (env && typeof env.locale === "string" && env.locale) currentLocale = env.locale;
  } catch { /* host-unavailable */ }

  try {
    const list = await ctx.workbench.visibleSessions();
    if (Array.isArray(list)) currentSessions = list;
  } catch { /* host-unavailable */ }

  /* 侧边栏「上下文洞察」入口的可见性。宿主的插槽动态值只在内存里
   * （停用与进程重启即清空），所以每次激活都按当前配置重打；运行中由 watcher 与轮询盯 config.json（见
   * scheduleInsightsEntry），改了就再打，不用重启 ZCode。只藏这一个条目：视图、命令与唤起链都照常注册。
   * 激活时读不出配置（缺失、损坏）按显示处理；之后某一次读不出则保持现状——配置正写到一半时，不因一次
   * 读失败把入口闪回去。恢复显示打 visible:null（清除覆盖），值没变不发补丁；宿主拒收时同样保持原状。 */
  let insightsEntryHiddenNow = false;
  function applyInsightsEntry() {
    const cfg = readJsonSafe(path.join(OPEN_REQ_DIR, CONFIG_FILE));
    const hidden = cfg === null ? insightsEntryHiddenNow : insightsEntryHidden(cfg);
    if (hidden === insightsEntryHiddenNow) return;
    try {
      ctx.slots.update("insights", { visible: hidden ? false : null }, "app");
      insightsEntryHiddenNow = hidden;
    } catch { /* ignore */ }
  }
  applyInsightsEntry();

  if (!uiState.insightsSeen) {
    try {
      ctx.slots.update("insights", { badge: "dot" }, "app");
    } catch { /* ignore */ }
  }

  function markInsightsSeen() {
    if (uiState.insightsSeen) return;
    uiState = { ...uiState, insightsSeen: true, seenAt: Date.now() };
    try {
      writeJsonAtomic(uiStatePath, uiState);
    } catch { /* ignore */ }
    try {
      ctx.slots.update("insights", { badge: null }, "app");
    } catch { /* ignore */ }
  }

  function extractWorkspacePath(ws) {
    if (!ws) return "";
    if (typeof ws === "string") return ws;
    if (typeof ws === "object") {
      for (const k of ["rootPath", "path", "directory", "cwd"]) {
        if (typeof ws[k] === "string" && ws[k]) return ws[k];
      }
    }
    return "";
  }

  function pickTargetSession(view) {
    if (view && view.sessionId) {
      const matched = currentSessions.find((s) => s.sessionId === view.sessionId);
      return {
        sessionId: view.sessionId,
        isDraft: matched ? Boolean(matched.isDraft) : false,
        inWorkbench: Boolean(matched),
        workspaceDir: matched ? extractWorkspacePath(matched.workspace) : "",
      };
    }
    const focused = currentSessions.find((s) => s.focused) || currentSessions[0] || null;
    if (!focused) return { sessionId: "", isDraft: false, inWorkbench: false, workspaceDir: "" };
    return {
      sessionId: focused.sessionId,
      isDraft: Boolean(focused.isDraft),
      inWorkbench: true,
      workspaceDir: extractWorkspacePath(focused.workspace),
    };
  }

  async function buildContextSnapshot(view) {
    const target = pickTargetSession(view);
    if (!target.sessionId) {
      return {
        status: "no-session",
        sessionId: "",
        isDraft: false,
        locale: currentLocale,
        composition: null,
        stats: null,
        contextPaths: null,
        capture: readCaptureConfig(captureConfigPath),
      };
    }
    const [compRes, statsRes] = await Promise.allSettled([
      ctx.context.get({ sessionId: target.sessionId }),
      runZusageCli(ctx.extension.path, ["session-stats", target.sessionId]),
    ]);
    const composition = compRes.status === "fulfilled" ? compRes.value : null;
    const stats = statsRes.status === "fulfilled" && statsRes.value && statsRes.value.ok ? statsRes.value : null;
    const workspaceDir = (stats && stats.session && stats.session.directory) || target.workspaceDir || "";
    const contextPaths = composition ? enrichContextPaths(composition, { workspaceDir }) : null;
    const status = composition ? "ready" : (stats ? "stats-only" : (target.inWorkbench ? "unsupported" : "unavailable"));
    return {
      status,
      sessionId: target.sessionId,
      isDraft: target.isDraft,
      locale: currentLocale,
      composition,
      stats,
      contextPaths,
      capture: readCaptureConfig(captureConfigPath),
    };
  }

  async function buildContextBrowser(view, input) {
    const target = pickTargetSession(view);
    if (!target.sessionId) return { ok: false, error: "no-session" };
    return runZusageCli(ctx.extension.path, ["session-browser", target.sessionId, JSON.stringify(browserOptions(input))]);
  }

  /* 性能追踪页的一页跨度：入参钳位 → `perf trace`（单个 JSON 位置参数，无 shell）。
   * 不带 sessionId 时跟随焦点会话（与 context_snapshot 同口径）；显式给的 sessionId
   * 形状不对是入参错误而不是静默回退。KPI 由 zusage.py 按窗口全量算（include_kpi
   * 服务端默认 true），这里不传也不算，页面只对筛选/选区做本地镜像重算。 */
  async function buildPerformanceTrace(view, input) {
    const parsed = perfTraceOptions(input);
    if (!parsed.ok) return parsed;
    const opts = parsed.opts;
    const sid = opts.sessionId || pickTargetSession(view).sessionId;
    if (!sid) return { ok: false, error: "no-session" };
    const req = {
      scope: opts.turnId
        ? { kind: "turn", session_id: sid, turn_id: opts.turnId }
        : { kind: "session", session_id: sid },
      limit: opts.limit,
    };
    if (opts.cursor) req.cursor = opts.cursor;
    const data = await runZusageCli(ctx.extension.path, ["perf", "trace", JSON.stringify(req)]);
    // locale 跟快照走（P0 审计坑 11）：成功与失败信封都带，页面按它选 zh/en
    return { ...data, locale: currentLocale };
  }

  /* P4 overview 路由页（specs/01-product-ui.md §Extension overview 行）的数据工具：
   * 概览＝perf overview（范围/粒度钳位）＋perf models（可比组排行）＋perf diagnostics
   * （P5 规则摘要）＋perf recent（会话 KPI/近期执行）。全部一次性只读 CLI，15s 超时同款。
   * G12 查询减负：四路工具的 CLI 结果按 (op+请求体) 做 TTL 缓存＋在途合并——同一份请求
   * 在 TTL 内重复到达（页面多卡同时拉、资源事件连发）只跑一次 CLI。TTL 与主进程域的
   * 查询缓存同源（overview 5s、models/diagnostics 60s、recent 2s）；只缓存 ok 信封，
   * 失败不占位（下次照常重试）；条目上限 64（Map 序即 LRU 序）。 */
  const perfToolCache = new Map();
  const perfToolInflight = new Map();
  const PERF_TOOL_CACHE_MAX = 64;
  function perfToolTtlMs(op) {
    return op === "overview" ? 5000 : op === "recent" ? 2000 : 60000;
  }
  async function runPerfToolCached(op, makeReq) {
    const req = makeReq();
    const key = op + "\u001f" + JSON.stringify(req);
    const hit = perfToolCache.get(key);
    if (hit && Date.now() - hit.at < perfToolTtlMs(op)) {
      perfToolCache.delete(key); perfToolCache.set(key, hit);   // R1-P3：命中重插＝真 LRU（Map 序即逐出序）
      return { ...JSON.parse(hit.text), locale: currentLocale };
    }
    let p = perfToolInflight.get(key);
    if (!p) {
      p = runZusageCli(ctx.extension.path, ["perf", op, JSON.stringify(req)]).then((data) => {
        if (data && data.ok === true) {
          perfToolCache.set(key, { at: Date.now(), text: JSON.stringify(data) });
          while (perfToolCache.size > PERF_TOOL_CACHE_MAX) {
            perfToolCache.delete(perfToolCache.keys().next().value);
          }
        }
        return data;
      }).finally(() => { perfToolInflight.delete(key); });
      perfToolInflight.set(key, p);
    }
    const data = await p;
    return { ...data, locale: currentLocale };
  }
  function perfOverviewOptions(input) {
    const out = { ok: true, opts: {} };
    const days = Number(input && input.days);
    out.opts.days = Number.isFinite(days) ? Math.max(1, Math.min(30, Math.round(days))) : 7;
    const g = input && input.granularity;
    out.opts.granularity = g === "hour" ? "hour" : "day";
    if (input && input.sessionId !== undefined && input.sessionId !== null && input.sessionId !== "") {
      if (typeof input.sessionId !== "string" || !/^sess_[A-Za-z0-9_-]{1,120}$/.test(input.sessionId)) {
        return { ok: false, error: "invalid sessionId" };
      }
      out.opts.sessionId = input.sessionId;
    }
    return out;
  }
  async function buildPerformanceOverview(view, input) {
    const parsed = perfOverviewOptions(input);
    if (!parsed.ok) return parsed;
    const opts = parsed.opts;
    return runPerfToolCached("overview", () => (opts.sessionId
      ? { schema_version: 1, scope: { kind: "project", session_id: opts.sessionId }, granularity: opts.granularity, days: opts.days, tz_offset_min: -new Date().getTimezoneOffset() }
      : { schema_version: 1, scope: { kind: "all" }, granularity: opts.granularity, days: opts.days, tz_offset_min: -new Date().getTimezoneOffset() }));
  }
  async function buildPerformanceModels(view, input) {
    void input;
    return runPerfToolCached("models", () => ({ schema_version: 1, scope: { kind: "all" } }));
  }
  async function buildPerformanceDiagnostics(view, input) {
    const parsed = perfOverviewOptions(input);
    if (!parsed.ok) return parsed;
    const sid = parsed.opts.sessionId || pickTargetSession(view).sessionId;
    return runPerfToolCached("diagnostics", () => (sid
      ? { schema_version: 1, scope: { kind: "session", session_id: sid }, tz_offset_min: -new Date().getTimezoneOffset() }
      : { schema_version: 1, scope: { kind: "all" }, tz_offset_min: -new Date().getTimezoneOffset() }));
  }
  async function buildPerformanceRecent(view, input) {
    const parsed = perfOverviewOptions(input);
    if (!parsed.ok) return parsed;
    const sid = parsed.opts.sessionId || pickTargetSession(view).sessionId;
    if (!sid) return { ok: false, error: "no-session" };
    return runPerfToolCached("recent", () => ({ session_id: sid, tz_offset_min: -new Date().getTimezoneOffset() }));
  }

  function notifyAllContextViews() {
    for (const view of contextViews.values()) {
      try { view.notify(CONTEXT_STATE_URI); } catch { /* ignore */ }
    }
  }

  function notifyAllInsightsViews() {
    for (const view of insightsViews) {
      try { view.notify(INSIGHTS_STATE_URI); } catch { /* ignore */ }
    }
  }

  function notifyAllPerfViews() {
    for (const view of perfViews) {
      try { view.notify(PERF_STATE_URI); } catch { /* ignore */ }
    }
  }

  function fetchInsightsCached(days) {
    const key = Number.isFinite(Number(days)) ? Number(days) : 7;
    const cacheable = key === 0 || key === 1 || key === 7 || key === 30;   // 只缓存视图用到的档位，别的 days 不占内存
    const hit = cacheable ? insightsCache.get(key) : undefined;
    if (hit && Date.now() - hit.ts < INSIGHTS_TTL_MS) {
      return Promise.resolve({ ...hit.data, locale: currentLocale, extensionVersion: ctx.extension.version });
    }
    if (insightsInflight.has(key)) return insightsInflight.get(key);
    const p = runZusageCli(ctx.extension.path, ["insights", String(key)]).then((data) => {
      insightsInflight.delete(key);
      if (cacheable && data && data.ok) insightsCache.set(key, { data, ts: Date.now() });
      return { ...data, locale: currentLocale, extensionVersion: ctx.extension.version };
    }, (err) => {
      insightsInflight.delete(key);
      return { ok: false, error: err && err.message ? err.message : "insights failed" };
    });
    insightsInflight.set(key, p);
    return p;
  }

  function warmInsightsAll() {
    for (const d of [1, 7, 30, 0]) {
      const hit = insightsCache.get(d);
      if (!hit || Date.now() - hit.ts >= INSIGHTS_TTL_MS) {
        void fetchInsightsCached(d);
      }
    }
  }

  disposables.push(
    ctx.views.register("insights", {
      entry: "./extension-view-insights.js",
      onDidOpen(view) {
        insightsViews.add(view);
        markInsightsSeen();
        const warmTimer = setTimeout(() => {
          warmTimers.delete(warmTimer);
          warmInsightsAll();
        }, 150);
        warmTimers.add(warmTimer);
        if (typeof warmTimer.unref === "function") warmTimer.unref();
        view.onDidClose(() => insightsViews.delete(view));
      },
      tools: {
        insights_snapshot: {
          description: "Read cross-session context insights snapshot",
          inputSchema: {
            type: "object",
            properties: {
              days: { type: "number" },
            },
          },
          run: async (input) => {
            const raw = input && input.days !== undefined ? Number(input.days) : 7;
            const days = raw === 0 ? 0 : (Number.isFinite(raw) ? Math.max(1, Math.min(365, raw)) : 7);
            return fetchInsightsCached(days);
          },
        },
        insights_open_session: {
          description: "Attempt to open a session by sessionId",
          inputSchema: {
            type: "object",
            properties: {
              sessionId: { type: "string" },
            },
            required: ["sessionId"],
          },
          run: async (input) => {
            const sid = input && typeof input.sessionId === "string" ? input.sessionId : "";
            if (!sid) return { ok: false, error: "missing sessionId" };
            // 与 ext-open-request.json 文件链同一道门：只接受会话 id 的形状
            if (!SESSION_ID_RE.test(sid)) return { ok: false, error: "invalid sessionId" };
            try {
              if (ctx.sessions && typeof ctx.sessions.openSession === "function") {
                await ctx.sessions.openSession({ session: { kind: "app", sessionId: sid } });
                return { ok: true };
              }
            } catch (e) {
              return { ok: false, error: e && e.code ? e.code : "unavailable" };
            }
            return { ok: false, error: "unavailable" };
          },
        },
      },
      resources: {
        [INSIGHTS_STATE_URI]: {
          mimeType: "application/json",
          read: async () => JSON.stringify({ ts: Date.now(), locale: currentLocale }),
        },
      },
    }),
  );

  disposables.push(
    ctx.views.register("context", {
      entry: "./extension-view-context.js",
      onDidOpen(view) {
        contextViews.set(view.id, view);
        view.onDidClose(() => contextViews.delete(view.id));
      },
      tools: {
        context_snapshot: {
          description: "Read current session context composition and stats",
          inputSchema: { type: "object", properties: {} },
          run: async (_input, call) => buildContextSnapshot(call.view),
        },
        context_browser: {
          description: "Read current session messages, tool calls, file activity and events",
          inputSchema: {
            type: "object",
            properties: {
              limit: { type: "number" },
              offset: { type: "number" },
              turnId: { type: "string", description: "Only this turn's messages, oldest first" },
              before: {
                type: "object",
                description: "Cursor of the oldest loaded message; returns older messages",
                properties: { s: { type: "number" }, t: { type: "number" }, id: { type: "string" } },
              },
            },
          },
          run: async (input, call) => buildContextBrowser(call.view, input),
        },
        context_open_folder: {
          description: "Reveal file or open folder in system file manager",
          inputSchema: {
            type: "object",
            properties: {
              path: { type: "string" },
            },
            required: ["path"],
          },
          run: async (input, call) => {
            const rawPath = input && typeof input.path === "string" ? input.path : "";
            const homeDir = os.homedir();
            const allowedRoots = [homeDir, detectAppResourcesDir()].filter(Boolean);
            for (const s of currentSessions) {
              const wp = extractWorkspacePath(s && s.workspace);
              if (wp) allowedRoots.push(wp);
            }
            const expanded = path.resolve(expandHome(rawPath.trim(), homeDir));
            if (!allowedRoots.some((r) => isUnderRoot(expanded, path.resolve(r)))) {
              const target = pickTargetSession(call && call.view);
              if (target.sessionId) {
                const st = await runZusageCli(ctx.extension.path, ["session-stats", target.sessionId]);
                if (st && st.ok && st.session && typeof st.session.directory === "string" && st.session.directory) {
                  allowedRoots.push(st.session.directory);
                }
              }
            }
            return revealOrOpenFolder(rawPath, { allowedRoots, homeDir });
          },
        },
        context_capture_set: {
          description: "Turn request capture on or off (stores system prompt and tool schemas only, never message bodies)",
          inputSchema: {
            type: "object",
            properties: { enabled: { type: "boolean" } },
            required: ["enabled"],
          },
          run: async (input) => {
            if (!input || typeof input.enabled !== "boolean") return { ok: false, error: "missing enabled" };
            try {
              return { ok: true, ...writeCaptureConfig(captureConfigPath, input.enabled) };
            } catch (e) {
              return { ok: false, error: e && e.message ? e.message : "write failed" };
            }
          },
        },
      },
      resources: {
        [CONTEXT_STATE_URI]: {
          mimeType: "application/json",
          read: async () => JSON.stringify({ ts: Date.now(), locale: currentLocale }),
        },
      },
    }),
  );

  /* 性能中心（specs/raxbox-performance.md §9）的追踪路由页：数据全走 performance_trace
   * 工具（小页＋游标），页面内不做第二次定时器——实时跟随靠资源更新推送（浏览中暂停是
   * 页面自己的状态），不新增 setInterval/fs.watch（宿主单定时器不变量）。 */
  disposables.push(
    ctx.views.register("performance", {
      entry: "./extension-view-perf.js",
      onDidOpen(view) {
        perfViews.add(view);
        view.onDidClose(() => perfViews.delete(view));
      },
      tools: {
        performance_open_models: {
          description: "Open the performance models lab page",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input) => { await ctx.views.open("performance-models", input && input.sessionId ? { sessionId: input.sessionId } : undefined); return { ok: true }; },
        },
        performance_open_overview: {
          description: "Open the performance overview page",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input) => { await ctx.views.open("performance-overview", input && input.sessionId ? { sessionId: input.sessionId } : undefined); return { ok: true }; },
        },
        performance_trace: {
          description: "Read one page of performance trace spans for the focused or given session",
          inputSchema: {
            type: "object",
            properties: {
              sessionId: { type: "string", description: "Trace this session; defaults to the focused session" },
              turnId: { type: "string", description: "Only this turn's spans" },
              limit: { type: "number", description: "Page size, clamped to 1..200" },
              cursor: { type: "string", description: "Opaque next_cursor from the previous page" },
            },
          },
          run: async (input, call) => buildPerformanceTrace(call.view, input),
        },
      },
      resources: {
        [PERF_STATE_URI]: {
          mimeType: "application/json",
          read: async () => JSON.stringify({ ts: Date.now(), locale: currentLocale }),
        },
      },
    }),
  );

  /* P4 overview 路由页：与 trace 同构沙箱页（数据工具见上）。perfViews 共享 PERF_STATE_URI
   * 的资源推送（页面不做第二次定时器，宿主单定时器不变量不变）。 */
  disposables.push(
    ctx.views.register("performance-overview", {
      entry: "./extension-view-perf-overview.js",
      onDidOpen(view) {
        perfViews.add(view);
        view.onDidClose(() => perfViews.delete(view));
      },
      tools: {
        performance_overview: {
          description: "Aggregated performance overview buckets (scope/session or all)",
          inputSchema: {
            type: "object",
            properties: {
              sessionId: { type: "string", description: "Default to project scope via this session; omit for all" },
              days: { type: "number", description: "1..30, default 7" },
              granularity: { type: "string", description: "hour | day, default day" },
            },
          },
          run: async (input, call) => buildPerformanceOverview(call.view, input),
        },
        performance_models: {
          description: "Comparable model groups with percentile gates (paged bounds apply)",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input, call) => buildPerformanceModels(call.view, input),
        },
        performance_diagnostics: {
          description: "Local diagnostics rules D01-D13 (no LLM, no network, pull-only)",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input, call) => buildPerformanceDiagnostics(call.view, input),
        },
        performance_recent: {
          description: "Lean recent projection for the focused or given session",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input, call) => buildPerformanceRecent(call.view, input),
        },
        performance_open_trace: {
          description: "Open the performance trace page",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input) => { await ctx.views.open("performance", input && input.sessionId ? { sessionId: input.sessionId } : undefined); return { ok: true }; },
        },
        performance_open_models: {
          description: "Open the performance models lab page",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input) => { await ctx.views.open("performance-models", input && input.sessionId ? { sessionId: input.sessionId } : undefined); return { ok: true }; },
        },
      },
      resources: {
        [PERF_STATE_URI]: {
          mimeType: "application/json",
          read: async () => JSON.stringify({ ts: Date.now(), locale: currentLocale }),
        },
      },
    }),
  );

  /* P4 models 路由页：气泡图＋分位明细（数据 perf models）。perfViews 共享资源推送。 */
  disposables.push(
    ctx.views.register("performance-models", {
      entry: "./extension-view-perf-models.js",
      onDidOpen(view) {
        perfViews.add(view);
        view.onDidClose(() => perfViews.delete(view));
      },
      tools: {
        performance_models: {
          description: "Comparable model groups with percentile gates",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input, call) => buildPerformanceModels(call.view, input),
        },
        performance_open_overview: {
          description: "Open the performance overview page",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input) => { await ctx.views.open("performance-overview", input && input.sessionId ? { sessionId: input.sessionId } : undefined); return { ok: true }; },
        },
        performance_open_trace: {
          description: "Open the performance trace page",
          inputSchema: { type: "object", properties: { sessionId: { type: "string" } } },
          run: async (input) => { await ctx.views.open("performance", input && input.sessionId ? { sessionId: input.sessionId } : undefined); return { ok: true }; },
        },
      },
      resources: {
        [PERF_STATE_URI]: {
          mimeType: "application/json",
          read: async () => JSON.stringify({ ts: Date.now(), locale: currentLocale }),
        },
      },
    }),
  );

  disposables.push(
    ctx.commands.register("open-insights", async () => {
      await ctx.views.open("insights", "app");
    }),
  );

  disposables.push(
    ctx.commands.register("open-context", async (call) => {
      const scope = call && call.scope && call.scope.kind === "session" && call.scope.sessionId
        ? { sessionId: call.scope.sessionId }
        : undefined;
      await ctx.views.open("context", scope);
    }),
  );

  disposables.push(
    ctx.env.onDidChange((e) => {
      if (e && typeof e.locale === "string" && e.locale) {
        currentLocale = e.locale;
        notifyAllContextViews();
        notifyAllInsightsViews();
        notifyAllPerfViews();
      }
    }),
  );

  disposables.push(
    ctx.workbench.onDidChange((e) => {
      if (e && Array.isArray(e.sessions)) {
        currentSessions = e.sessions;
        notifyAllContextViews();
        notifyAllPerfViews();   // 焦点会话切换：追踪页的跟随目标可能变了（浏览中由页面自行暂停）
      }
    }),
  );

  disposables.push(
    ctx.context.onDidChange((e) => {
      if (!e || !e.sessionId) return;
      for (const view of contextViews.values()) {
        const target = pickTargetSession(view);
        if (target.sessionId === e.sessionId) {
          try { view.notify(CONTEXT_STATE_URI); } catch { /* ignore */ }
        }
      }
      for (const view of perfViews) {
        if (pickTargetSession(view).sessionId === e.sessionId) {
          try { view.notify(PERF_STATE_URI); } catch { /* ignore */ }
        }
      }
    }),
  );

  /* 运行目录共享事件源：把既有 ext-open-request.json 的目录
   * 监听与 10 秒轮询转发给行情设置监听，扩展宿主全程只有一个周期定时器与一个 fs.watch 句柄。
   * watcher 事件带 filename 原样转发（可能是 null），每轮询拍以空 filename 调用一次；
   * 订阅者（行情挂载模块）在自身 deactivate 时退订。 */
  const runtimeDirListeners = new Set();
  const onRuntimeDirEvent = (listener) => {
    if (typeof listener !== "function") return () => {};
    runtimeDirListeners.add(listener);
    return () => { runtimeDirListeners.delete(listener); };
  };
  const emitRuntimeDirEvent = (filename) => {
    for (const l of runtimeDirListeners) { try { l(filename); } catch { /* ignore */ } }
  };

  /* 市场行情中心挂载模块：同一激活事务内惰性 require 并激活，
   * 失败吞掉只记日志——市场模块任何异常都不得影响 insights / context / usage 的注册与停用。
   * market-engine.cjs 由挂载模块在首次需要时自己加载；这里不触碰引擎。 */
  let marketMount = null;
  let marketMountError = null;   /* v661 三态自诊断：挂载失败原因随 ext-status.json 下发（面板区分「文件缺失/启动失败/未运行」） */
  try {
    const { createMarketMount } = require("./extension-market.cjs");
    marketMount = createMarketMount(ctx, { ...deps, onRuntimeDirEvent });
    await marketMount.activate();
  } catch (e) {
    try { ctx.log.error("market mount disabled:", e && e.message ? e.message : String(e)); } catch { /* ignore */ }
    marketMountError = { missing: !!(e && e.code === "MODULE_NOT_FOUND"), message: String((e && e.message) || e || "market mount failed").slice(0, 300) };
    marketMount = null;
  }

  /* 会话资源中心挂载模块（specs/session-assets-invoke.md §5.1）：与行情挂载同款——同一激活事务内惰性 require
   * 并激活，失败吞掉只记原因；该模块任何异常都不得影响 insights / context / usage 与行情模块的注册与停用。
   * 开关 session_assets_enabled 缺省关：关闭时它不注册视图、不读请求文件、不写任何文件（只把启动器条目藏起来）。
   * 解释器候选链与本文件的 CLI 调用同一条（worker 由它启动）。 */
  function assetsStatusChanged() {
    /* 模块状态在激活之后又变了（开关在运行期切换等）：重写 ext-status.json，主桥才读得到新的 sessionAssets。
     * writeExtStatus 自己在运行目录没有主桥（零补丁）时拒绝落盘，这里的纪律与激活时一致。模块回调里的异常不得外溢。 */
    try { writeExtStatus(); } catch { /* ignore */ }
  }
  let assetsMount = null;
  try {
    const { createAssetsMount } = require("./extension-assets.cjs");
    assetsMount = createAssetsMount(ctx, { ...deps, onRuntimeDirEvent, onStatusChange: assetsStatusChanged,
      runtimeDir: RUNTIME_DIR, pythonCandidates });   // 候选链是函数：模块每次启动 worker 时调用
    await assetsMount.activate();
  } catch (e) {
    try { ctx.log.error("assets mount disabled:", e && e.message ? e.message : String(e)); } catch { /* ignore */ }
    assetsMount = null;
  }
  function assetsMountReady() {
    try {
      const status = assetsMount && typeof assetsMount.status === "function" ? assetsMount.status() : null;
      return !!(status && status.state === "active");
    } catch { return false; }
  }

  function writeRuntimeJsonAtomic(fileName, data) {
    try {
      const dst = path.join(OPEN_REQ_DIR, fileName);
      const tmp = path.join(OPEN_REQ_DIR, `.${fileName}.tmp.${process.pid}.${Date.now()}`);
      fs.writeFileSync(tmp, JSON.stringify(data), "utf8");
      renameWithRetry(tmp, dst);
      return true;
    } catch {
      return false;
    }
  }
  function writeOpenAck(id, ok, error, extra) {
    if (!id) return;
    const payload = Object.assign({ id, ok: !!ok, ts: Date.now() }, extra || null);
    if (error) payload.error = String(error);
    writeRuntimeJsonAtomic(OPEN_ACK_FILE, payload);
  }
  function writeExtStatus() {
    if (!fs.existsSync(path.join(OPEN_REQ_DIR, "inject-main.cjs"))) return false;
    return writeRuntimeJsonAtomic(EXT_STATUS_FILE, {
      v: 1,
      openSession: !!(ctx.sessions && typeof ctx.sessions.openSession === "function"),
      grantRequest: !!(ctx.grants && typeof ctx.grants.request === "function"),
      sessionsGranted,
      /* 会话资源中心：挂载模块处于启用态（视图已注册）才为 true——主桥据此决定要不要给浮层下发入口能力
       *（specs/session-assets-invoke.md §2.3）；模块缺席、停用或宿主不支持一律 false。 */
      sessionAssets: assetsMountReady(),
      /* 行情挂载失败原因（v661 三态自诊断）：挂载成功为 null；missing=依赖文件缺失（部署不完整），
       * 否则为启动失败。旧主桥不认识该键会忽略，向后兼容。 */
      marketMountError: marketMountError,
      ts: Date.now(),
    });
  }
  function updateSessionsGranted(val) {
    if (typeof val !== "boolean") return;
    sessionsGranted = val;
    if (!val && assetsMount && typeof assetsMount.revokeGrant === "function") {
      try { assetsMount.revokeGrant(); } catch { /* ignore */ }   // 授权被拒：已绑定的实例立即进入 permission-denied（specs/session-assets-invoke.md §5.7）
    }
    uiState = { ...uiState, sessionsGranted: val };
    try { writeJsonAtomic(uiStatePath, uiState); } catch { /* 持久化失败不影响本会话状态 */ }
    if (wroteExtStatus) writeExtStatus();
  }
  /* 仅在运行目录已有主桥（inject-main.cjs）时登记扩展就绪状态，遵守 zero-patch-mode 不在纯原生模式写入额外文件。 */
  try {
    wroteExtStatus = writeExtStatus();
  } catch { /* ignore */ }

  async function processOpenRequestFile() {
    const reqPath = path.join(OPEN_REQ_DIR, OPEN_REQ_FILE);
    const req = readJsonSafe(reqPath);
    if (!req || typeof req !== "object") return;
    const reqId = typeof req.id === "string" ? req.id : "";
    const ts = typeof req.ts === "number" ? req.ts : 0;
    if (!reqId || reqId === lastHandledReqId) return;
    if (ts < bootAt - STALE_OPEN_REQ_MS) return;
    lastHandledReqId = reqId;
    const viewId = req.viewId === "insights" ? "insights"
      : req.viewId === "context" ? "context"
        : req.viewId === "session" ? "session"
          : req.viewId === "grant" ? "grant"
            : req.viewId === "market" ? "market"
              : req.viewId === "performance" ? "performance" : "";
    if (!viewId) return;
    try {
      if (viewId === "insights") {
        await ctx.views.open("insights", "app");
      } else if (viewId === "market") {
        await ctx.views.open("market", "app");   // v661 行情芯片点击：与 open-market 命令/sidePane 入口同效
      } else if (viewId === "performance") {
        await ctx.views.open("performance", "app");   // 固定面板「在扩展中打开」：追踪路由（P3 冻结 §4/§5）
      } else if (viewId === "grant") {
        if (!(ctx.grants && typeof ctx.grants.request === "function")) {
          writeOpenAck(reqId, false, "grant_unsupported");
        } else {
          const gRes = await ctx.grants.request();
          const list = Array.isArray(gRes && gRes.granted) ? gRes.granted : [];
          const granted = list.includes("sessions.write") || list.includes("sessions.fullAccess");
          updateSessionsGranted(granted);
          writeOpenAck(reqId, true, undefined, { granted });
        }
      } else if (viewId === "session") {
        const rawSid = typeof req.sessionId === "string" ? req.sessionId.trim() : "";
        const sid = SESSION_ID_RE.test(rawSid) ? rawSid : "";
        if (!sid) {
          writeOpenAck(reqId, false, "invalid_session_id");
        } else if (ctx.sessions && typeof ctx.sessions.openSession === "function") {
          /* 跳转成功不代表已授权：宿主可能用其它方式放行（旧授权、内部白名单），这里不据此改写授信状态。
           * 状态只由 grant 回复的 granted 列表与 not-granted 失败决定，避免把一次成功跳转误记成已授权。 */
          await ctx.sessions.openSession({ sessionId: sid });
          writeOpenAck(reqId, true);
        } else {
          writeOpenAck(reqId, false, "no_verified_navigation");
        }
      } else {
        const rawSid = typeof req.sessionId === "string" ? req.sessionId.trim() : "";
        const sid = SESSION_ID_RE.test(rawSid) ? rawSid : "";
        await ctx.views.open("context", sid ? { sessionId: sid } : undefined);
      }
    } catch (err) {
      if (viewId === "session") {
        const code = err && err.code ? err.code : "open_failed";
        if (code === "not-granted") updateSessionsGranted(false);
        writeOpenAck(reqId, false, code);
      } else if (viewId === "grant") {
        writeOpenAck(reqId, false, err && err.code ? err.code : "grant_failed");
      }
      ctx.log.warn("open view from overlay failed:", err && err.message ? err.message : String(err));
    }
  }

  let openReqMtime = -1;
  let openReqSeeded = false;
  let lastErrorPollAt = 0;   // 上一次由 watcher error 触发的补轮询时刻
  function scheduleOpenRequest() {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      watchTimer = null;
      void processOpenRequestFile();
    }, 30);
  }
  /* 入口开关的防抖：watcher 事件走这里，30ms 内合并后读一次配置，值没变时 applyInsightsEntry 不发补丁。
   * 轮询不走这里而是每拍直接重读（pollOpenRequest）——既是兜底就不能被密集事件挂起的防抖往后推；轮询也不比对
   * config.json 的 mtime：时钟粒度粗的文件系统上同一粒度内的连续两次写入 mtime 相同，比对会漏掉第二次。 */
  function scheduleInsightsEntry() {
    if (insightsTimer) clearTimeout(insightsTimer);
    insightsTimer = setTimeout(() => {
      insightsTimer = null;
      applyInsightsEntry();
    }, 30);
  }
  /* 轮询兜底：Windows 上 fs.watch 可能漏事件，报过 error 之后更是不再派发——每 10 秒（OPEN_REQ_POLL_MS）
   * 比对一次请求文件的 mtime（异步 stat，不阻塞扩展进程的事件循环），watcher 不在场时顺带重建。
   * 激活时已在的请求文件不当成新请求（否则扩展进程在一次点击后 15 秒内重启会把那次打开重放一遍：
   * processOpenRequestFile 只拒绝 15 秒前的请求，lastHandledReqId 只在内存里）：轮询这条路上它的
   * mtime 只作种子；真正的门是 seedOpenRequest 记下的 id，watcher 路径同样被它去重。 */
  function pollOpenRequest() {
    if (runtimeDirListeners.size) emitRuntimeDirEvent("");   // 轮询拍：空 filename 通知订阅者（漏事件兜底）
    applyInsightsEntry();   // 入口开关每拍直接重读一次配置：轮询是兜底，不走防抖（密集事件可能把防抖一直往后推）
    fs.stat(path.join(OPEN_REQ_DIR, OPEN_REQ_FILE), (err, st) => {
      if (disposed) return;
      if (!watcher) startOpenRequestWatcher(false);
      const mtime = err || !st ? -1 : st.mtimeMs;
      const first = !openReqSeeded;
      openReqSeeded = true;
      if (mtime === openReqMtime) return;
      openReqMtime = mtime;
      if (!first) scheduleOpenRequest();
    });
  }
  function startOpenRequestWatcher(ensureDir) {
    try {
      if (ensureDir) fs.mkdirSync(OPEN_REQ_DIR, { recursive: true });
      const w = fs.watch(OPEN_REQ_DIR, (_eventType, filename) => {
        // 有的平台 filename 给 null：两个文件都查一遍
        if (!filename || filename === CONFIG_FILE) scheduleInsightsEntry();
        if (!filename || filename === OPEN_REQ_FILE) scheduleOpenRequest();
        emitRuntimeDirEvent(filename);   // 转发给行情设置监听（订阅者自己按 filename 过滤）
      });
      watcher = w;
      w.on("error", () => {
        // 报 error 后 watcher 不再派发事件：关掉，留给轮询去重建
        if (watcher === w) watcher = null;
        try { w.close(); } catch { /* ignore */ }
        // 周期已是 10 秒：error 之后立即补一次轮询（核对请求文件并重建监听），不让这个周期里的
        // 唤起请求干等。一个周期内只补这一次：刚重建又报错的 watcher 不再连环触发，否则
        // error → 重建 → error 会转成忙循环，那种情况交给周期轮询去重建。不是快轮询档。
        if (Date.now() - lastErrorPollAt >= pollMs) {
          lastErrorPollAt = Date.now();
          pollOpenRequest();
        }
      });
    } catch { /* 目录暂不可用：轮询时再试 */ }
  }
  /* 激活时已在的请求文件，把它的 id 记成已处理——必须同步完成（fs.watch 的事件最早也要到下一轮事件循环
   * 才派发），且对 watcher 路径同样成立：
   * macOS 的 fs.watch（FSEvents 经 fseventsd 异步派发）会把建监听之前刚落盘的那次写入补发给新 watcher
   * （实测确定性复现，事件在建监听后约 10ms 到达），只给轮询种 mtime 挡不住它。之后不论事件从哪条路
   * 来，processOpenRequestFile 都按 id 去重；新请求带新 id，照常处理。 */
  (function seedOpenRequest() {
    const req = readJsonSafe(path.join(OPEN_REQ_DIR, OPEN_REQ_FILE));
    if (req && typeof req === "object" && typeof req.id === "string") lastHandledReqId = req.id;
  })();
  startOpenRequestWatcher(true);
  pollOpenRequest();   // 激活即取一次种子
  pollTimer = setInterval(pollOpenRequest, pollMs);
  if (pollTimer.unref) pollTimer.unref();

  return {
    dispose() {
      /* 停用路径先收会话资源中心挂载模块（终止它的 worker、退订运行目录事件），再收市场挂载模块
       *（同步、≤300ms、自身吞错），再走原有清理。两个模块都自身吞错。 */
      if (assetsMount) {
        try { assetsMount.deactivate(); } catch { /* ignore */ }
        assetsMount = null;
      }
      if (marketMount) {
        try { marketMount.deactivate(); } catch { /* ignore */ }
        marketMount = null;
      }
      disposed = true;
      if (wroteExtStatus) {
        try { fs.unlinkSync(path.join(OPEN_REQ_DIR, EXT_STATUS_FILE)); } catch { /* ignore */ }
        wroteExtStatus = false;
      }
      for (const t of warmTimers) clearTimeout(t);
      warmTimers.clear();
      if (watchTimer) {
        clearTimeout(watchTimer);
        watchTimer = null;
      }
      if (insightsTimer) {
        clearTimeout(insightsTimer);
        insightsTimer = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (watcher) {
        try { watcher.close(); } catch { /* ignore */ }
        watcher = null;
      }
      for (const d of disposables) {
        try { d.dispose(); } catch { /* ignore */ }
      }
    },
  };
}

function deactivate() {
  /* resources are disposed via returned Disposable */
}

module.exports = { activate, deactivate, enrichContextPaths, revealOrOpenFolder, readCaptureConfig, writeCaptureConfig, browserOptions, perfTraceOptions,
  pythonCandidates, interpreterUnusable, runZusageCli, renameWithRetry, readJsonSafe, runtimeDir: RUNTIME_DIR };
