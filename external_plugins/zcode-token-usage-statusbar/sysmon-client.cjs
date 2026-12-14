/* src/sysmon/00-sysmon-core.cjs —— 头部、常量、V1 配置归一与通用工具（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* sysmon-client.cjs —— 系统资源采样器（主进程热模块，issue #338 / statusbar-system-status.md（git 历史））。
 * 单例采样：CPU（os.cpus() tick 差分）、内存（平台口径）、磁盘（fs.statfs + 卷枚举）。
 * 订阅制：setSubscribed(true) 才启动轮询（CPU/内存 intervalMs、磁盘 diskIntervalMs 双链独立）；
 * want→0 停表，最近一帧保留供 view() 回读（渲染端按 ts 判过期）。多窗口/多分栏共享同一份缓存，
 * 绝不为每个 Tooltip/设置页单独采样。配置由渲染端经 inject-main 透传（normalizeSysmonConfig
 * clamp 后运行时生效），不落 config.json。容量一律原始字节，未知值显式 null/降级，绝不用 0 冒充。
 * 数据出口 onFrame(view())——由 inject-main 经 pushOnce 同款信任门推 window.__zusageSysmon。 */
"use strict";
const os = require("os");
const fs = require("fs");
const fsp = fs.promises;
const { execFile } = require("child_process");

const CPU_DEFAULT_MS = 5000, DISK_DEFAULT_MS = 60000;
const CPU_MIN_MS = 2000, CPU_MAX_MS = 60000, DISK_MIN_MS = 30000, DISK_MAX_MS = 600000;
const MAX_VOLS = 8;               // 系统卷/项目卷恒保留，其余本地卷裁到此上限
const STATFS_TIMEOUT_MS = 3000;   // 断连网络盘/慢卷不拖垮采样链
/* 规则 29（specs/perf-lag-reduction.md，issue #518 后台波峰）——与 fork/main 的单文件采样器逐字一致 */
const HIDDEN_MIN_MS = 30000;      // 全部窗口隐藏时采样间隔下限：max(intervalMs, 30000)
const SWAP_CACHE_MS = 60000;      // macOS `sysctl -n vm.swapusage` 结果缓存：子进程派生，60s 内不重复 spawn
const MEM_SUBPROCESS = process.platform === "darwin";   // 内存口径是否子进程派生（vm_stat / sysctl）

function clampInt(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  if (!isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}
/* 渲染端 normalizeSysmonCfg（00 分片）与这里语义对齐：一处管展示持久化、一处管采样运行时。 */
function normalizeSysmonConfig(raw) {
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const bool = (v, dflt) => (v === 0 || v === false ? false : v === 1 || v === true ? true : dflt);
  const th = c.thresholds && typeof c.thresholds === "object" ? c.thresholds : {};
  return {
    metrics: {
      cpu: bool(c.metrics && c.metrics.cpu, true),
      mem: bool(c.metrics && c.metrics.mem, true),
      disk: bool(c.metrics && c.metrics.disk, true),
    },
    format: ["auto", "full", "compact", "minimal"].indexOf(c.format) >= 0 ? c.format : "auto",
    intervalMs: clampInt(c.intervalMs, CPU_MIN_MS, CPU_MAX_MS, CPU_DEFAULT_MS),
    diskIntervalMs: clampInt(c.diskIntervalMs, DISK_MIN_MS, DISK_MAX_MS, DISK_DEFAULT_MS),
    warnColors: bool(c.warnColors, true),
    projectVol: bool(c.projectVol, true),
    systemVol: bool(c.systemVol, true),
    thresholds: {
      cpuWarn: clampInt(th.cpuWarn, 1, 100, 80),
      cpuCrit: clampInt(th.cpuCrit, 1, 100, 90),
      memWarn: clampInt(th.memWarn, 1, 100, 85),
      memCrit: clampInt(th.memCrit, 1, 100, 90),
      diskFreeWarn: clampInt(th.diskFreeWarn, 0, 100, 15),
      diskFreeCrit: clampInt(th.diskFreeCrit, 0, 100, 10),
    },
  };
}
function r1(n) { return Math.round(n * 10) / 10; }
function r2(n) { return Math.round(n * 100) / 100; }

function runCmd(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout: timeoutMs || 4000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ""), stderr: String(stderr || "") }));
    } catch (e) { resolve({ error: e, stdout: "", stderr: "" }); }
  });
}

/* ---------- 资源中心 V2：指标键、采集需求归一与并集、样本构造。
 * V1 信封（cpu/mem/disk）与 normalizeSysmonConfig 逐字保留；V2 只在其上叠加——订阅者未协商 proto:2 时
 * rc 为 null，整个服务的行为与 V1 完全一致（不排新采集组、帧不带 v2 成员）。 */
const RC_METRICS = ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime", "performance"];
const RC_SCOPES = ["system", "electron", "plugin"];
const RC_STATES = ["loading", "ok", "error", "unavailable", "notApplicable"];
/* 采集组 → [下限, 上限, 默认] 毫秒。cpu/disk 两组沿用 V1 定时器与既有常量（这里只为校验 rc.intervals）；
 * 其余为 V2 新增采集组。 */
const RC_GROUPS = {
  cpu: [CPU_MIN_MS, CPU_MAX_MS, CPU_DEFAULT_MS], disk: [DISK_MIN_MS, DISK_MAX_MS, DISK_DEFAULT_MS],
  dirs: [DISK_MIN_MS, DISK_MAX_MS, 120000], net: [2000, CPU_MAX_MS, 5000], io: [2000, CPU_MAX_MS, 5000],   // net 默认 2026-11-30 起 5s（对齐 cpu 拍），下限 2000 保留
  sys: [2000, CPU_MAX_MS, 5000], gpu: [3000, CPU_MAX_MS, 5000], temp: [5000, 120000, 10000], batt: [10000, DISK_MAX_MS, 30000],
  pnet: [10000, 60000, 10000],   // 应用范围的进程级网络：nettop 单次固定约 5 秒出结果，下限 10 秒
};
const RC_EXTRA_GROUPS = ["sys", "dirs", "net", "io", "gpu", "temp", "batt", "pnet"];   // V2 新增采集组（cpu/disk 走 V1 定时器）
const RC_FLUSH_MS = 500;           // V2 合并冲刷窗口：≤ 1 帧 / 500ms
const RC_FRAME_SOFT = 65536;       // 帧体积软上限：超出先剥离 detail
const RC_TIMEOUT = Symbol("rc-timeout");
var RC_COLLECTORS = [];   // 03/04 分片在模块顶层登记 {key, group, timeoutMs, run(ctx)}
function rcRegisterCollectors(list) { for (const c of list) RC_COLLECTORS.push(c); }
/* 主进程级稳定中继（跨热换存活）：额度 / 模型拉取 / Release 下载等自有请求入口上报收发字节，
 * inject-main 的 spawn 点登记自有常驻子进程。只记方向与字节数 / pid 与出生时刻——绝不记 URL、头、
 * 内容或命令行。采样器每次采 network:plugin 时按累计值差分结算。 */
function rcRelay() {
  const g = globalThis;
  if (!g.__zusageResmon || typeof g.__zusageResmon !== "object") {
    const relay = { txBytes: 0, rxBytes: 0, children: new Map() };   // children: pid → { born }
    relay.tx = (n) => { if (typeof n === "number" && isFinite(n) && n > 0) relay.txBytes += n; };
    relay.rx = (n) => { if (typeof n === "number" && isFinite(n) && n > 0) relay.rxBytes += n; };
    relay.track = (proc, meta) => {
      if (!proc || !(proc.pid > 0)) return;
      relay.children.set(proc.pid, Object.assign({ born: Date.now() }, meta && typeof meta === "object" ? meta : {}));
    };
    relay.untrack = (pid) => { if (pid > 0) relay.children.delete(pid); };
    g.__zusageResmon = relay;
  }
  return g.__zusageResmon;
}
/* 渲染端 sysmon-sub 的 cfg.rc 归一：proto 不是 2 / 非法块 → null（整块忽略，退回 V1 采集）；
 * metrics/scopes 只收白名单枚举且有界，intervals 按组 clamp。 */
function normalizeRc(raw) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  if (!r || r.proto !== 2) return null;
  const pick = (v, allowed, max) => Array.isArray(v)
    ? Array.from(new Set(v.filter((x) => typeof x === "string" && allowed.indexOf(x) >= 0))).slice(0, max) : [];
  const srcIv = r.intervals && typeof r.intervals === "object" && !Array.isArray(r.intervals) ? r.intervals : {};
  const intervals = {};
  for (const g of Object.keys(RC_GROUPS)) {
    const n = Number(srcIv[g]);
    if (isFinite(n) && n > 0) intervals[g] = clampInt(n, RC_GROUPS[g][0], RC_GROUPS[g][1], RC_GROUPS[g][2]);
  }
  return { proto: 2, metrics: pick(r.metrics, RC_METRICS, 16), scopes: pick(r.scopes, RC_SCOPES, 4), intervals, details: r.details === true };
}
function rcRcSig(rc) {
  return rc ? rc.metrics.join(",") + "|" + rc.scopes.join(",") + "|" + JSON.stringify(rc.intervals) + "|" + (rc.details ? 1 : 0) : "";
}
/* 多窗并集（inject-main 用）：metrics/scopes 并、intervals 每组取声明者中的最小、details 或；无人协商 → null */
function unionRc(list) {
  const rcs = (Array.isArray(list) ? list : []).map(normalizeRc).filter(Boolean);
  if (!rcs.length) return null;
  const intervals = {};
  for (const g of Object.keys(RC_GROUPS)) {
    const vals = rcs.map((x) => x.intervals[g]).filter((v) => typeof v === "number");
    if (vals.length) intervals[g] = Math.min(...vals);
  }
  return {
    proto: 2,
    metrics: RC_METRICS.filter((m) => rcs.some((x) => x.metrics.indexOf(m) >= 0)),
    scopes: RC_SCOPES.filter((s) => rcs.some((x) => x.scopes.indexOf(s) >= 0)),
    intervals, details: rcs.some((x) => x.details),
  };
}
/* 采集意愿 = 指标被需要 ∩ 范围被需要（纯展示配置不参与） */
function rcNeeds(rc, key) {
  if (!rc) return false;
  const i = key.indexOf(":");
  return i > 0 && rc.metrics.indexOf(key.slice(0, i)) >= 0 && rc.scopes.indexOf(key.slice(i + 1)) >= 0;
}
function rcInterval(rc, group) {
  if (rc && typeof rc.intervals[group] === "number") return rc.intervals[group];
  return (RC_GROUPS[group] || [0, 0, 5000])[2];
}
/* 样本值清洗：非有限数 → null（不进帧）、数组/对象有界（深度 ≤ 4、每层 ≤ 64 项）、字符串截 128、undefined 丢弃 */
function rcClean(v, depth) {
  const d = depth || 0;
  if (v === null) return null;
  const t = typeof v;
  if (t === "number") return isFinite(v) ? v : null;
  if (t === "boolean") return v;
  if (t === "string") return v.slice(0, 128);
  if (d >= 4) return null;
  if (Array.isArray(v)) return v.slice(0, 64).map((x) => rcClean(x, d + 1));
  if (t === "object") {
    const out = {};
    let n = 0;
    for (const k of Object.keys(v)) {
      if (n++ >= 64) break;
      const c = rcClean(v[k], d + 1);
      if (c !== undefined) out[k] = c;
    }
    return out;
  }
  return undefined;
}
/* 样本构造：state 与 quality 正交；ok 且非 measured 才带 quality；retryMs 供调度器延长该采集器的重探间隔 */
function mkSample(metricId, scope, f) {
  f = f && typeof f === "object" ? f : {};
  const state = RC_STATES.indexOf(f.state) >= 0 ? f.state : "error";
  const sample = { state, sampledAt: typeof f.sampledAt === "number" && isFinite(f.sampledAt) ? f.sampledAt : Date.now() };
  if (state === "ok" && (f.quality === "estimated" || f.quality === "partial")) sample.quality = f.quality;
  if (typeof f.sampleIntervalMs === "number" && isFinite(f.sampleIntervalMs)) sample.sampleIntervalMs = f.sampleIntervalMs;
  if (typeof f.unit === "string") sample.unit = f.unit.slice(0, 24);
  if (f.value !== undefined) sample.value = typeof f.value === "number" && isFinite(f.value) ? f.value : null;
  if (f.values !== undefined && f.values !== null) sample.values = rcClean(f.values, 0) || {};
  if (state !== "ok" && f.reason) sample.reason = String(f.reason).slice(0, 40);
  if (f.coverage) sample.coverage = String(f.coverage).slice(0, 40);
  if (f.source) sample.source = String(f.source).slice(0, 48);
  if (f.detail !== undefined && f.detail !== null) sample.detail = rcClean(f.detail, 0);
  if (typeof f.retryMs === "number" && isFinite(f.retryMs) && f.retryMs > 0) sample.retryMs = Math.min(Math.round(f.retryMs), 3600000);
  return sample;
}
/* 双时钟：单调毫秒（hrtime，睡眠期间停走）+ 墙钟毫秒。差分一律除以单调间隔。 */
function rcClock() {
  let mono = Date.now();
  try { mono = Number(process.hrtime.bigint() / 1000000n); } catch (e) { }
  return { monoMs: mono, wallMs: Date.now() };
}
/* 差分门（规格见 resource-metrics.md（git 历史））：时钟回拨 / 睡眠唤醒 → 返回 null，
 * 调用方重置基线并记 loading（不填 0、不出负数、不产假尖峰）。计数器回退由各采集器按源粒度自查。 */
function rcDelta(prev, cur, intervalMs) {
  if (!prev || !cur) return null;
  const wall = cur.wallMs - prev.wallMs, mono = cur.monoMs - prev.monoMs;
  if (!(mono > 0) || wall < 0 || wall < mono * 0.5) return null;                 // 回拨 / 墙钟异常
  if (wall > 3 * (intervalMs || 5000) && wall > mono * 2 + 1000) return null;    // 睡眠唤醒：单调钟几乎没走而墙钟大幅前进
  return mono;
}

/* src/sysmon/01-sysmon-cpu-mem.cjs —— 系统 CPU tick 差分与三平台内存口径（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* ---------- CPU：整机 tick 差分。首帧只有计数没有窗口 → loading；绝不把累计 tick 当百分比。 */
function cpuUsageFromTicks(prev, cur) {
  if (!Array.isArray(prev) || !Array.isArray(cur)) return null;
  let total = 0, idle = 0;
  const n = Math.min(prev.length, cur.length);
  for (let i = 0; i < n; i++) {
    const t = cur[i], p = prev[i];
    if (!t || !p) continue;
    const dt = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.idle - p.idle) + (t.irq - p.irq);
    const di = t.idle - p.idle;
    if (dt > 0) { total += dt; idle += di; }
  }
  if (total <= 0) return null;
  return Math.max(0, Math.min(100, r1((total - idle) / total * 100)));
}
function loadavgOr(work) {
  if (work === null) return null;                     // 平台无负载（win32）
  if (!isFinite(work[0]) || !isFinite(work[1]) || !isFinite(work[2])) return null;
  return [r2(work[0]), r2(work[1]), r2(work[2])];
}
function cpuSnapshot(prevTicks) {
  const cur = os.cpus();
  const cores = cur.length;
  const load = process.platform === "win32" ? null : loadavgOr(os.loadavg());
  const pct = cpuUsageFromTicks(prevTicks, cur.map((c) => c.times));
  if (pct === null) return { state: "loading", pct: null, cores, load, nextTicks: cur.map((c) => c.times) };
  return { state: "ok", pct, cores, load, nextTicks: cur.map((c) => c.times) };
}

/* ---------- 内存：三平台口径分立，缺字段显式 null（渲染端整行隐藏），不伪造。 */
function parseMemInfo(txt) {
  const kb = (k) => {
    const m = new RegExp("^" + k + ":\\s+(\\d+) kB", "m").exec(txt);
    return m ? parseInt(m[1], 10) * 1024 : null;
  };
  const total = kb("MemTotal");
  if (!total) return null;
  let avail = kb("MemAvailable");
  if (avail === null) {   // 旧内核无 MemAvailable：MemFree + Buffers + Cached + SReclaimable 近似
    avail = (kb("MemFree") || 0) + (kb("Buffers") || 0) + (kb("Cached") || 0) + (kb("SReclaimable") || 0);
  }
  const used = Math.max(0, total - avail);
  const st = kb("SwapTotal"), sf = kb("SwapFree");
  return {
    total, used, avail, pct: r1(used / total * 100), wired: null,
    swap_total: st || null,
    swap_used: st ? Math.max(0, st - (sf === null ? st : sf)) : null,
  };
}
function parseSwapusage(out) {
  /* "total = 3072.00M used = 2101.25M free = 970.75M"（M/G 档） */
  const unit = { K: 1024, M: 1024 * 1024, G: 1024 * 1024 * 1024, T: 1024 * 1024 * 1024 * 1024 };
  const pick = (k) => {
    const m = new RegExp(k + " = ([\\d.]+)([KMGT])").exec(out);
    return m ? Math.round(parseFloat(m[1]) * unit[m[2]]) : null;
  };
  const total = pick("total"), used = pick("used");
  if (total === null || used === null) return null;
  return { total, used: Math.min(total, used) };
}
function parseVmStat(out) {
  /* 页计数解析：行形如 "Pages active: 123456."（尾点属 macOS 输出格式，只取数字段）。
   * 页大小解析失败返回 0（不猜默认——arm 16384 / Intel 4096 差 4 倍），由调用方降 error。 */
  const page = (name) => {
    const m = new RegExp(name + ":\\s+(\\d+)").exec(out);
    return m ? parseInt(m[1], 10) : 0;
  };
  const ps = /page size of (\d+) bytes/.exec(out);
  return {
    pageSize: ps ? parseInt(ps[1], 10) : 0,
    active: page("Pages active"),
    wired: page("Pages wired down"),
    compressor: page("Pages occupied by compressor"),
  };
}
/* macOS 内存口径（纯函数，便于单测）：已用对齐活动监视器主口径 = active + wired + compressor（页 × 页大小），
 * 钳到物理总量（vm_stat 的页数在采样瞬间可能比 totalmem 多算：压缩 / 交接中的页），可用 = 总量 − 已用
 * （spec 的 avail=free+inactive+speculative 为另一等价面，展示层不混用）。 */
function memFromVmStat(v, swap) {
  const total = os.totalmem();
  const used = Math.min(total, (v.active + v.wired + v.compressor) * v.pageSize);
  return { state: "ok", total, used, avail: Math.max(0, total - used), pct: r1(used / total * 100), wired: v.wired * v.pageSize, swap_total: swap ? swap.total : null, swap_used: swap ? swap.used : null };
}
let swapCacheAt = 0, swapCacheValue;   // undefined = 尚无缓存（与「缓存了 null」区分）
/* 规则 29：swap 读数走 60s 缓存；force（tooltip 打开时的按需刷新）绕过缓存至多刷新一次。
 * 子进程失败不缓存——下一拍照常重试，不会把一次抖动放大成一分钟的空值。 */
async function readSwap(force) {
  if (!force && swapCacheValue !== undefined && Date.now() - swapCacheAt < SWAP_CACHE_MS) return swapCacheValue;
  const sw = await runCmd("sysctl", ["-n", "vm.swapusage"], 2000);
  if (sw.error) return null;
  swapCacheAt = Date.now();
  swapCacheValue = parseSwapusage(sw.stdout);
  return swapCacheValue;
}
async function sampleMem(opts) {
  /* opts.forceSwap（规则 29）：系统状态 tooltip 打开时的按需刷新，绕过 60s swap 缓存刷新一次 */
  const forceSwap = !!(opts && opts.forceSwap);
  try {
    if (process.platform === "linux") {
      const info = parseMemInfo(fs.readFileSync("/proc/meminfo", "utf8"));
      return info ? Object.assign({ state: "ok" }, info) : { state: "error", err: "meminfo parse" };
    }
    if (process.platform === "darwin") {
      const [vm, swap] = await Promise.all([runCmd("vm_stat", [], 3000), readSwap(forceSwap)]);
      if (vm.error || !vm.stdout) return { state: "error", err: "vm_stat unavailable" };
      const v = parseVmStat(vm.stdout);
      /* 页大小解析失败不猜（arm 16384 / Intel 4096，猜错即 4 倍失真）；页计数全零是解析
       * 成功形状假象（输出格式变体），一并降 error 不产假零（review m4）。 */
      if (!v.pageSize) return { state: "error", err: "vm_stat page size unparsed" };
      if (!(v.active + v.wired + v.compressor > 0)) return { state: "error", err: "vm_stat pages empty" };
      return memFromVmStat(v, swap);
    }
    if (process.platform === "win32") {
      const total = os.totalmem(), avail = os.freemem();   // GlobalMemoryStatusEx：dwAvailPhys 即可用物理内存
      const used = Math.max(0, total - avail);
      return { state: "ok", total, used, avail, pct: r1(used / total * 100), wired: null, swap_total: null, swap_used: null };
    }
  } catch (e) {
    return { state: "error", err: String((e && e.message) || e) };
  }
  return { state: "unavailable" };
}

/* src/sysmon/02-sysmon-disk.cjs —— 磁盘卷枚举、statfs 容量与 APFS 共享容器标注（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* ---------- 磁盘：卷枚举（平台分立）+ fs.statfs 实测容量。禁递归扫描；同名设备去重。 */
const LINUX_REAL_FS = ["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "ntfs", "ntfs3", "exfat", "apfs", "ufs"];
function parseProcMounts(txt) {
  /* /proc/self/mounts：device mount type opts…。真实文件系统白名单；同设备留最短挂载点。 */
  const rows = [];
  for (const line of String(txt || "").split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    if (LINUX_REAL_FS.indexOf(parts[2]) < 0) continue;
    rows.push({ device: parts[0], mount: parts[1] });
  }
  rows.sort((a, b) => a.mount.length - b.mount.length);
  const seen = new Set(), out = [];
  for (const r of rows) {
    if (seen.has(r.device)) continue;
    seen.add(r.device);
    out.push(r);
  }
  return out;
}
function parseDfLocal(out) {
  /* df -klP：仅本地卷。跳过 devfs/map 自动挂载；同设备留最短挂载点。 */
  const rows = [];
  for (const line of String(out || "").split("\n").slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const dev = parts[0], mount = parts.slice(5).join(" ");
    if (/^(devfs|map|fdesc)/.test(dev)) continue;
    rows.push({ device: dev, mount });
  }
  rows.sort((a, b) => a.mount.length - b.mount.length);
  const seen = new Set(), outRows = [];
  for (const r of rows) {
    if (seen.has(r.device)) continue;
    seen.add(r.device);
    outRows.push(r);
  }
  return outRows;
}
function volNameOf(mount) {
  if (!mount || mount === "/" || mount === "\\") return "";
  const base = String(mount).replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  return base || "";   // Windows 盘符挂载 "C:\" → "C:"（盘符即卷名，平台语义如此）
}
/* 项目卷解析：路径前缀粗定位后，POSIX 用 st_dev 精确归卷——macOS firmlink 下 /Users 实际
 * 落在 /System/Volumes/Data（Data 卷），纯路径前缀会错判到系统快照卷。2026-11-30 起改走
 * statWithTimeout（异步、带三层防御）：主进程事件循环零同步 stat；取不到（stat 失败/超时/黑名单）
 * 逐项跳过、整体回退最长路径前缀，降级语义与同步版逐字一致。 */
async function pickProjectMount(cands, projectPath) {
  const prefix = longestMountPrefix(cands, projectPath);
  if (process.platform === "win32") return prefix;
  const pst = await statWithTimeout(projectPath, 1000);
  if (!pst) return prefix;
  let best = null;
  for (const c of cands) {
    const st = await statWithTimeout(c.mount, 1000);
    if (st && st.dev === pst.dev && (!best || c.mount.length > best.mount.length)) best = c;
  }
  return best || prefix;
}
function longestMountPrefix(mounts, p, platform) {
  let best = null;
  const windows = (platform || process.platform) === "win32";
  const project = windows ? String(p).replace(/\//g, "\\").toUpperCase() : p;   // 宿主可能上报正斜杠形态，比较前归一反斜杠
  for (const m of mounts) {
    const mount = m.mount || m;
    const prefix = windows ? String(mount).replace(/\//g, "\\").toUpperCase() : mount;
    if (project === prefix || project.startsWith(prefix.endsWith("/") || prefix.endsWith("\\") ? prefix : prefix + (windows ? "\\" : "/"))) {
      if (!best || mount.length > (best.mount || best).length) best = m;
    }
  }
  return best;
}
/* macOS 卷白名单（review M2）：df -klP 会列出 VM/Preboot/Update/Recovery/CoreSimulator
 * 等系统内部卷（实测 12 候选），只留根卷、Data 卷与 /Volumes/* 用户卷，防噪声挤占
 * MAX_VOLS 名额。 */
function darwinVolAllowed(mount) {
  const m = String(mount || "");
  return m === "/" || m === "/System/Volumes/Data" ||
    (m.startsWith("/Volumes/") && m !== "/Volumes/Recovery");   // Recovery 为系统噪声卷（若被挂载）
}
/* 编排核心（纯函数，供单测注入候选；sampleDisk 枚举后调用；2026-11-30 起 async——内部补解析走
 * 异步 pickProjectMount，事件循环零同步 stat）：系统/项目角色标注 → 目标过滤
 * （other 恒过；带角色的卷任一角色开关开着即保留——同卷双角色只关其一时不消失，review M1）
 * → 同挂载去重（Windows 盘符大小写不敏感，review m5）→ 系统卷→项目卷→其余排序 → 上限裁剪。 */
async function pickVolumes(cands, platform, projectPath, cfg, resolvedProject, maxVolumes) {
  const useSystem = cfg.systemVol !== false, useProject = cfg.projectVol !== false;
  if (platform !== "win32") {
    const root = cands.find((c) => c.mount === "/");
    if (root && root.roles.indexOf("system") < 0) root.roles.push("system");
  }
  let projectMount = null;
  if (projectPath && typeof projectPath === "string") {
    const hit = resolvedProject === undefined ? await pickProjectMount(cands, projectPath) : resolvedProject;
    if (hit) projectMount = hit;
  }
  if (projectMount && projectMount.roles.indexOf("project") < 0) projectMount.roles.push("project");
  else if (projectMount === null && projectPath && typeof projectPath === "string" && useProject) {
    const probe = platform === "win32" ? pathDriveMount(projectPath) : projectPath;
    if (probe) cands.push({ device: probe, mount: probe, roles: ["project"] });
  }
  let picked = cands.filter((c) => {
    if (c.roles.indexOf("system") < 0 && c.roles.indexOf("project") < 0) return true;
    return (c.roles.indexOf("system") >= 0 && useSystem) || (c.roles.indexOf("project") >= 0 && useProject);
  });
  const seenMount = new Set();
  picked = picked.filter((c) => {
    const key = platform === "win32" ? c.mount.toUpperCase() : c.mount;
    if (seenMount.has(key)) return false;
    seenMount.add(key);
    return true;
  });
  const roleRank = (c) => (c.roles.indexOf("system") >= 0 ? 0 : c.roles.indexOf("project") >= 0 ? 1 : 2);
  picked.sort((a, b) => roleRank(a) - roleRank(b));
  if (picked.length > (maxVolumes || MAX_VOLS)) picked = picked.slice(0, maxVolumes || MAX_VOLS);
  return picked;
}
/* APFS 共享容器标注（v362）：macOS firmlink 下 /（系统快照卷）与 /System/Volumes/Data
 * 共享同一 APFS 容器空间，fs.statfs 对两者返回相同容量——前端两行重复数值会误导
 * 「磁盘容量翻倍」。仅当两卷同时入选且设备名同 diskN 前缀（/dev/disk3s1s1 与
 * /dev/disk3s5 → disk3）才标 container；容量相同不作为判据（不同盘可能巧合相等），
 * 外置卷之间无法与「非 APFS 多分区盘」区分，保守不标（保留真实容量，前端不合并）。 */
function apfsContainerOf(dev) {
  const m = /^\/dev\/disk(\d+)s/.exec(String(dev || ""));
  return m ? "disk" + m[1] : null;
}
function markDarwinContainer(vols) {
  const root = vols.find((v) => v.mount === "/");
  const data = vols.find((v) => v.mount === "/System/Volumes/Data");
  if (!root || !data) return;
  const c = apfsContainerOf(root.dev);
  if (c && c === apfsContainerOf(data.dev)) { root.container = c; data.container = c; }
}
/* statfs 探测复用表（B1，review 2026-11-16）：fs.promises.statfs 底层 uv_fs_statfs 跑在
 * 共享 libuv 线程池上，Promise.race 超时只放弃 await 不取消底层调用——Windows 断连 SMB
 * 盘符挂死时逐 tick 重发会把线程池（默认 4 线程）堆满，拖停宿主进程全部异步 fs。
 * 三层防御：在途复用（同 mount 未返回前不再发）→ 连续超时计数 → 2 次超时进 5 分钟黑名单。
 * 模块级 Map：热换 purge 后随新模块实例自然清零。 */
const probeState = { pending: new Map(), timeouts: new Map(), blockedUntil: new Map() };
const PROBE_BLOCK_MS = 5 * 60 * 1000, PROBE_TIMEOUT_LIMIT = 2;
/* 项目卷 dev 归属的 stat 探测与 statfs 同款三层防御（在途复用 → 连续超时计数 → 2 次超时
 * 进 5 分钟黑名单）。pending 存的是 race 本身：超时即结算释放槽位——旧实现 pending 挂在
 * 底层 stat 上，不可中断 NFS/断连 UNC 永不结算会把 MAX_VOLS 个名额耗尽、项目卷定位整体
 * 降级；黑名单再拦住对同一慢目标的逐 tick 重发（底层迟到的成功会清零计数——黑名单只对
 * 永不结算目标累积，与 statfs 同款）。模块级 Map：热换 purge 后自然清零。 */
const statState = { pending: new Map(), timeouts: new Map(), blockedUntil: new Map() };
function statWithTimeout(target, timeoutMs) {
  const blocked = statState.blockedUntil.get(target) || 0;
  if (blocked > Date.now()) return Promise.resolve(null);   // 黑名单内：跳过底层调用
  const inflight = statState.pending.get(target);
  if (inflight) return inflight;   // 在途复用：不重发 uv 工作项
  if (statState.pending.size >= MAX_VOLS) return Promise.resolve(null);
  let timer = null, timedOut = false;
  const p = Promise.race([
    fsp.stat(target).then(
      (st) => { statState.timeouts.delete(target); return st; },
      () => null),
    new Promise((resolve) => {
      timer = setTimeout(() => { timedOut = true; resolve(null); }, timeoutMs || 1000);
      if (timer && typeof timer.unref === "function") timer.unref();
    }),
  ]).finally(() => {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
    statState.pending.delete(target);
    if (timedOut) {
      const n = (statState.timeouts.get(target) || 0) + 1;
      statState.timeouts.set(target, n);
      if (n >= PROBE_TIMEOUT_LIMIT) {
        statState.blockedUntil.set(target, Date.now() + PROBE_BLOCK_MS);
        statState.timeouts.delete(target);
      }
    }
  });
  p.catch(() => { });
  statState.pending.set(target, p);
  return p;
}
async function resolveProjectMount(cands, projectPath) {
  if (!projectPath) return null;
  if (process.platform === "win32") return longestMountPrefix(cands, projectPath);
  const project = await statWithTimeout(projectPath, 1000);
  if (!project) return null;
  const matches = [];
  for (let start = 0; start < cands.length; start += MAX_VOLS) {
    const batch = cands.slice(start, start + MAX_VOLS);
    const stats = await Promise.all(batch.map((candidate) => statWithTimeout(candidate.mount, 1000)));
    batch.forEach((candidate, index) => {
      if (stats[index] && stats[index].dev === project.dev) matches.push(candidate);
    });
  }
  return longestMountPrefix(matches, projectPath) || (matches.length === 1 ? matches[0] : null);
}
function statfsWithTimeout(mount, timeoutMs) {
  const blocked = probeState.blockedUntil.get(mount) || 0;
  if (blocked > Date.now()) return Promise.resolve(null);   // 黑名单内：跳过底层调用
  const inflight = probeState.pending.get(mount);
  if (inflight) return inflight;   // 在途复用：不重发 uv 工作项
  let timer = null, timedOut = false;
  const p = Promise.race([
    fsp.statfs(mount).then(
      (st) => { probeState.timeouts.delete(mount); return st; },
      () => null),
    new Promise((resolve) => { timer = setTimeout(() => { timedOut = true; resolve(null); }, timeoutMs || STATFS_TIMEOUT_MS); }),
  ]).finally(() => {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
    if (timer && typeof timer.unref === "function") timer.unref();
    probeState.pending.delete(mount);
    if (timedOut) {
      const n = (probeState.timeouts.get(mount) || 0) + 1;
      probeState.timeouts.set(mount, n);
      if (n >= PROBE_TIMEOUT_LIMIT) probeState.blockedUntil.set(mount, Date.now() + PROBE_BLOCK_MS);
    }
  });
  p.catch(() => { });
  probeState.pending.set(mount, p);
  return p;
}
async function sampleDisk(projectPath, cfg, projectPaths) {
  try {
    if (typeof fsp.statfs !== "function") return { state: "unavailable", vols: [] };
    let cands = [];   // [{device, mount, roles:[...]}]
    if (process.platform === "linux") {
      cands = parseProcMounts(fs.readFileSync("/proc/self/mounts", "utf8")).map((r) => ({ device: r.device, mount: r.mount, roles: [] }));
    } else if (process.platform === "darwin") {
      const df = await runCmd("df", ["-klP"], 4000);
      if (df.error) return { state: "error", err: "df unavailable", vols: [] };
      /* macOS 白名单（review M2）：df -klP 会列出 VM/Preboot/Update/Recovery/CoreSimulator
       * 等系统内部卷（实测 12 候选），只留根卷、Data 卷与 /Volumes/* 用户卷，防噪声挤占
       * MAX_VOLS 名额。 */
      cands = parseDfLocal(df.stdout)
        .filter((r) => darwinVolAllowed(r.mount))
        .map((r) => ({ device: r.device, mount: r.mount, roles: [] }));
    } else if (process.platform === "win32") {
      const sysDrive = String(process.env.SystemDrive || "C:").replace(/:$/, "").toUpperCase();
      for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
        const mount = letter + ":\\";
        const st = await statfsWithTimeout(mount, 900);
        if (st && st.blocks) cands.push({ device: letter + ":", mount, roles: letter === sysDrive ? ["system"] : [] });
      }
      if (!cands.length) return { state: "error", err: "no volumes", vols: [] };
    } else {
      return { state: "unavailable", vols: [] };
    }
    /* 角色/过滤/去重/排序/裁剪全部在 pickVolumes 纯编排核心（可单测注入候选）。 */
    const paths = Array.isArray(projectPaths) ? projectPaths : (projectPath ? [projectPath] : []);
    const projects = [];
    for (const project of paths) {
      const mount = await resolveProjectMount(cands, project);
      if (mount && !mount.roles.includes("project")) mount.roles.push("project");
      projects.push({ path: project, mount: mount ? mount.mount : null });
    }
    const picked = await pickVolumes(cands, process.platform, "", cfg, null, Math.max(MAX_VOLS, Math.min(33, projects.length + 1)));
    const vols = [];
    for (const c of picked) {
      const st = await statfsWithTimeout(c.mount, STATFS_TIMEOUT_MS);
      if (!st || !st.blocks || !(st.bsize > 0)) continue;
      const total = st.blocks * st.bsize;
      const avail = st.bavail * st.bsize;   // bavail=非特权可用（df Avail 同源）
      vols.push({
        id: c.mount, name: volNameOf(c.mount), mount: c.mount,
        role: c.roles.indexOf("project") >= 0 && cfg.projectVol !== false ? "project" : c.roles.indexOf("system") >= 0 && cfg.systemVol !== false ? "system" : "other",
        roles: c.roles.slice(),
        total, used: Math.max(0, (st.blocks - st.bfree) * st.bsize), avail,
        free_pct: total > 0 ? r1(avail / total * 100) : null,
        dev: c.device || null,
      });
    }
    if (process.platform === "darwin") markDarwinContainer(vols);   // v362：仅 macOS 系统卷对判 APFS 共享容器
    if (!vols.length) return { state: "error", err: "statfs failed", vols: [] };
    return { state: "ok", vols, projects };
  } catch (e) {
    return { state: "error", err: String((e && e.message) || e), vols: [] };
  }
}
function pathDriveMount(p) {
  const m = /^([a-zA-Z]):[\\/]/.exec(String(p));
  return m ? m[1].toUpperCase() + ":\\" : null;
}

/* src/sysmon/03-sysmon-system.cjs —— 系统范围采集器：网络 / 磁盘 I/O / GPU / 温度 / 电池 / 进程数 / 运行时长（由 scripts/build_sysmon.py 拼接进根 sysmon-client.cjs） */
/* macOS 分支按真机实测口径（规格见 resource-metrics.md（git 历史））：
 * netstat -ibn 只取 <Link#N> 行且仅 ^en\d+$（lo/utun/awdl/llw/bridge/ap/anpi/nan 不进主值）、
 * ioreg IOBlockStorageDriver 排除磁盘镜像实例、IOAccelerator 逐设备分列不相加、AppleSmartBattery 的
 * 65535 是「未知/不适用」哨兵、ps -axo pid= 只计数。Windows 分支 2026-11-30 于 Windows 11 实机核验：
 * CIM 网络字节计数只有 *Persec 字段名（详见 RC_WIN_CIM 注释）、GPU 用 Formatted 类、电池 71582788 是
 * 实测未知哨兵、管道输出须首句钉 UTF-8（中文 Windows cp936 否则乱码）；Linux 分支为设计口径。
 * 命令一律 execFile 参数数组（复用 runCmd：超时 + 1MB maxBuffer）；差分过 rcDelta
 * 三道门、计数器回退按源粒度重置；不输出完整路径 / URL / 用户内容，系统进程只计数不列明细。 */
/* 命令与文件访问统一经 rcSysIo()：生产走 RC_SYS_CMD（runCmd / fs.promises）；单测以
 * mod._internals.rcSysCmd = { run, readText, listDir, platform? } 运行时覆盖（platform 字段仅供
 * 单测强制分支）。模块顶层除登记采集器外无副作用，不在顶层执行任何命令。 */
var RC_SYS_CMD = {
  run: runCmd,
  readText: function (p) { return fsp.readFile(p, "utf8"); },
  listDir: function (p) { return fsp.readdir(p); },
};
function rcSysIo() {
  try {
    const I = typeof module !== "undefined" && module.exports && module.exports._internals;
    if (I && I.rcSysCmd && typeof I.rcSysCmd === "object") return I.rcSysCmd;   // 单测注入缝（运行时读取，兼容 05 分片后于本分片导出）
  } catch (e) { }
  return RC_SYS_CMD;
}
const RC_SYS_RETRY_MS = 600000;   // 稳定结论（无传感器 / 无电池 / CIM 类不存在）的延长重探间隔
/* Windows CIM 慢车道：查询串是常量（不拼任何用户输入），只走英文类名的 CIM（Get-Counter 路径随系统
 * 语言变化，禁用）。类不存在（CIM 报 not found / InvalidClass）→ unavailable + retryMs；其余失败 →
 * error（调度器按连续失败指数退避）。 */
const RC_WIN_CIM = {
  /* 字段名以真实 CIM 类为准（2026-11-30 Windows 11 实测）：Tcpip_NetworkInterface 只有 *Persec 后缀的
   * 原始累计字节计数（BytesReceived/BytesSent 不存在，取到 $null 会经 Number("") 变假 0）；
   * PerfDisk_PhysicalDisk 同理是 DiskReadBytesPersec/DiskWriteBytesPersec。GPU 用 Formatted 类：
   * Raw 类的 UtilizationPercentage 是原始累计（实测 2.7e9 ≫ 100），Formatted 才是 0–100 的当拍百分比。 */
  network: "Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch '^Loopback|^isatap|^TAP|^vEthernet' } | ForEach-Object { \"{0}|{1}|{2}\" -f $_.Name, $_.BytesReceivedPersec, $_.BytesSentPersec }",
  diskIo: "Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -ne '_Total' } | ForEach-Object { \"{0}|{1}|{2}\" -f $_.Name, $_.DiskReadBytesPersec, $_.DiskWriteBytesPersec }",
  gpu: "Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -match 'engtype_3D' } | ForEach-Object { \"{0}|{1}\" -f $_.Name, $_.UtilizationPercentage }",
  battery: "Get-CimInstance Win32_Battery | ForEach-Object { \"{0}|{1}|{2}\" -f $_.EstimatedChargeRemaining, $_.BatteryStatus, $_.EstimatedRunTime }",
  os: "Get-CimInstance Win32_OperatingSystem | ForEach-Object { \"{0}\" -f $_.NumberOfProcesses }",
};
function rcRunCimWin(io, query) {
  /* 首句钉 UTF-8 输出：中文 Windows（cp936）管道默认按 OEM 代码页编码，网卡名等非 ASCII 文本
   * 到 Node 侧按 UTF-8 解码即乱码（实测 "以太网" → 替换符）；数字字段不受影响，但明细名可读。 */
  return io.run("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + query], 5000);
}
function rcCimFailure(res) {
  if (res && !res.error && !String(res.stderr || "").trim()) return null;   // 成功（含空结果 = 无实例，如无电池）
  const err = String((res && res.stderr) || "");
  if (/not found|InvalidClass|InvalidNamespace|InvalidOperation/i.test(err)) return { state: "unavailable", reason: "cim-unavailable", retryMs: RC_SYS_RETRY_MS };
  return { state: "error", reason: "cim-failed" };
}
function rcParseCimRows(txt, cols) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const parts = line.replace(/\r$/, "").split("|");
    if (parts.length < cols) continue;
    out.push(parts);
  }
  return out;
}

/* ---------- 差分基线（网络 / 磁盘 I/O 共用）：三道门 + 源粒度计数器回退。基线存 ctx.state.prev，
 * 门失败或无基线 → 存新基线回 loading（不填 0、不出负速率）；单源计数器回退只重置该源（本拍该源
 * 速率为 null），其余源照常结算。速率 = Δ字节 ÷ Δ单调毫秒 × 1000。 */
function rcSysRateDiff(ctx, items, keyA, keyB) {
  const cur = { clock: ctx.now, src: {} };
  for (const it of items) cur.src[it.id] = [it[keyA], it[keyB]];
  const prev = ctx.state.prev;
  ctx.state.prev = cur;
  if (!prev) return { loading: true };
  const mono = rcDelta(prev.clock, ctx.now, ctx.intervalMs);
  if (mono === null) return { loading: true };   // 时钟回拨 / 睡眠唤醒：基线已重建
  const sec = mono / 1000;
  let a = 0, b = 0;
  const rows = [];
  for (const it of items) {
    const p = prev.src[it.id];
    let da = null, db = null;
    if (p) {
      const x = it[keyA] - p[0], y = it[keyB] - p[1];
      if (x >= 0 && y >= 0) { da = Math.round(x / sec); db = Math.round(y / sec); a += da; b += db; }   // 回退：仅重置该源
    }
    rows.push({ row: it, da, db });
  }
  return { loading: false, a, b, rows };
}

/* ---------- network:system（组 net）。macOS netstat -ibn：行格式 Name Mtu Network Address Ipkts
 * Ierrs Ibytes Opkts Oerrs Obytes Coll，MAC 地址列可有可无 → 取行尾 7 个数字列；同接口每地址族
 * 重复一行，只取 <Link#N> 行并去重。Linux /proc/net/dev 单文件原子快照优先于逐接口 sysfs。 */
function rcParseNetstatIbn(txt) {
  const out = [], seen = new Set();
  for (const line of String(txt || "").split("\n")) {
    const m = line.match(/^(\S+)\s+\d+\s+<Link#\d+>/);
    if (!m) continue;
    const id = m[1];
    if (!/^en\d+$/.test(id) || seen.has(id)) continue;   // 物理接口聚合口径：只统计 en*（lo0/utun*/bridge*/awdl0 等不进主值）
    const t = line.slice(m[0].length).match(/\d+/g);
    if (!t || t.length < 7) continue;   // 尾 7 列 = Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
    seen.add(id);
    out.push({ id, rxTotal: Number(t[t.length - 5]), txTotal: Number(t[t.length - 2]) });
  }
  return out;
}
const RC_NET_DEV_EXCLUDE = /^(lo|veth.*|docker0|br-.*|virbr.*|tun.*|tap.*|wg.*|zt.*|vmnet.*|can.*)$/;
function rcParseProcNetDev(txt) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const id = line.slice(0, i).trim();
    if (RC_NET_DEV_EXCLUDE.test(id)) continue;
    const t = line.slice(i + 1).trim().split(/\s+/);
    if (t.length < 16) continue;   // rx_bytes=[0]、tx_bytes=[8]
    const rx = Number(t[0]), tx = Number(t[8]);
    if (!isFinite(rx) || !isFinite(tx) || rx < 0 || tx < 0) continue;
    out.push({ id, rxTotal: rx, txTotal: tx });
  }
  return out;
}
function rcParseCimNetwork(txt) {
  const out = [];
  for (const row of rcParseCimRows(txt, 3)) {
    if (/^(Loopback|isatap|TAP|vEthernet)/i.test(row[0])) continue;
    const rx = Number(row[1]), tx = Number(row[2]);
    if (!isFinite(rx) || !isFinite(tx) || rx < 0 || tx < 0) continue;
    out.push({ id: row[0].slice(0, 40), rxTotal: rx, txTotal: tx });
  }
  return out;
}
async function rcSampleNetworkSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let ifaces = null, source = "netstat-ibn";
  if (plat === "darwin") {
    const res = await io.run("netstat", ["-ibn"], 4000);
    if (res.error) return { state: "error", reason: "netstat-failed" };
    ifaces = rcParseNetstatIbn(res.stdout);
    if (!ifaces.length) return { state: "error", reason: "parse-failed" };
  } else if (plat === "linux") {
    source = "proc-net-dev";
    let out = "";
    try { out = await io.readText("/proc/net/dev"); } catch (e) { return { state: "error", reason: "read-failed" }; }
    ifaces = rcParseProcNetDev(out);
    if (!ifaces.length) return { state: "error", reason: "parse-failed" };
  } else {
    source = "cim-network";
    const res = await rcRunCimWin(io, RC_WIN_CIM.network);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    ifaces = rcParseCimNetwork(res.stdout);
    if (!ifaces.length) return { state: "error", reason: "parse-failed" };
  }
  ifaces = ifaces.slice(0, 16);   // 明细有界（接口 ≤ 16）
  const diff = rcSysRateDiff(ctx, ifaces, "rxTotal", "txTotal");
  const out = {
    state: diff.loading ? "loading" : "ok", quality: "measured", unit: "bytes/s", source,
    coverage: "physical-interfaces",
    values: {
      rx: diff.loading ? null : diff.a, tx: diff.loading ? null : diff.b,
      rxTotal: ifaces.reduce((s, x) => s + x.rxTotal, 0), txTotal: ifaces.reduce((s, x) => s + x.txTotal, 0),
    },
  };
  if (ctx.details) {
    out.detail = { ifaces: diff.loading
      ? ifaces.map((x) => ({ id: x.id, rx: null, tx: null, rxTotal: x.rxTotal, txTotal: x.txTotal }))
      : diff.rows.map((r) => ({ id: r.row.id, rx: r.da, tx: r.db, rxTotal: r.row.rxTotal, txTotal: r.row.txTotal })) };
  }
  return out;
}

/* ---------- diskIo:system（组 io）。macOS ioreg IOBlockStorageDriver：Statistics 的
 * "Bytes (Read)"/"Bytes (Write)" 是 64 位累计字节；实例块内第一个 <class IOMedia> 子节点名用于排除
 * 磁盘镜像（Apple Disk Image / Apple UDIF），APFS 合成卷不是该类实例、天然无双重计数。
 * Linux /proc/diskstats 只聚合顶层设备（扇区 ×512，绝大多数设备如此）。 */
function rcParseIoregBlockStorage(txt) {
  const text = String(txt || "");
  const re = /^[\s|+]*\+-o IOBlockStorageDriver.*$/gm;
  const starts = [];
  let m;
  while ((m = re.exec(text)) !== null) starts.push(m.index);
  if (!starts.length) return [];
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const chunk = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined);
    const rd = chunk.match(/"Bytes \(Read\)"=(-?\d+)/), wr = chunk.match(/"Bytes \(Write\)"=(-?\d+)/);
    if (!rd || !wr) continue;
    const media = chunk.match(/\+-o\s+(.+?)\s+<class IOMedia/);   // 块内首个 IOMedia 子节点 = 整盘介质名
    const name = media ? media[1] : "unknown";
    if (/^Apple Disk Image Media|^Apple UDIF/.test(name)) continue;   // 镜像实例不入主值
    out.push({ id: name.slice(0, 40), readTotal: Number(rd[1]), writeTotal: Number(wr[1]) });
  }
  return out;
}
const RC_DISKSTATS_DEV = /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;   // 顶层设备；分区 pN、loop*/ram*/dm-*/zram/md 均不匹配
function rcParseProcDiskstats(txt) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length < 10 || !RC_DISKSTATS_DEV.test(t[2])) continue;
    const rs = Number(t[5]), ws = Number(t[9]);   // [5]=读扇区、[9]=写扇区
    if (!isFinite(rs) || !isFinite(ws) || rs < 0 || ws < 0) continue;
    out.push({ id: t[2], readTotal: rs * 512, writeTotal: ws * 512 });
  }
  return out;
}
function rcParseCimPhysicalDisk(txt) {
  const out = [];
  for (const row of rcParseCimRows(txt, 3)) {
    if (row[0] === "_Total") continue;   // 聚合实例与每物理盘并存，求和只取物理盘
    const rd = Number(row[1]), wr = Number(row[2]);
    if (!isFinite(rd) || !isFinite(wr) || rd < 0 || wr < 0) continue;
    out.push({ id: row[0].slice(0, 40), readTotal: rd, writeTotal: wr });
  }
  return out;
}
async function rcSampleDiskIoSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let devices = null, source = "ioreg-blockstorage";
  if (plat === "darwin") {
    const res = await io.run("ioreg", ["-r", "-c", "IOBlockStorageDriver", "-w", "0"], 4000);
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    devices = rcParseIoregBlockStorage(res.stdout);
    if (!devices.length) return { state: "error", reason: "parse-failed" };
  } else if (plat === "linux") {
    source = "proc-diskstats";
    let out = "";
    try { out = await io.readText("/proc/diskstats"); } catch (e) { return { state: "error", reason: "read-failed" }; }
    devices = rcParseProcDiskstats(out);
    if (!devices.length) return { state: "error", reason: "parse-failed" };
  } else {
    source = "cim-physicaldisk";
    const res = await rcRunCimWin(io, RC_WIN_CIM.diskIo);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    devices = rcParseCimPhysicalDisk(res.stdout);
    if (!devices.length) return { state: "error", reason: "parse-failed" };
  }
  devices = devices.slice(0, 16);   // 设备 ≤ 16
  const diff = rcSysRateDiff(ctx, devices, "readTotal", "writeTotal");
  const out = {
    state: diff.loading ? "loading" : "ok", quality: "measured", unit: "bytes/s", source,
    values: {
      read: diff.loading ? null : diff.a, write: diff.loading ? null : diff.b,
      readTotal: devices.reduce((s, d) => s + d.readTotal, 0), writeTotal: devices.reduce((s, d) => s + d.writeTotal, 0),
    },
  };
  if (ctx.details) out.detail = { devices: devices.map((d) => ({ id: d.id, readTotal: d.readTotal, writeTotal: d.writeTotal })) };
  return out;
}

/* ---------- gpu:system（组 gpu）。macOS ioreg IOAccelerator（-d 1 只取实例自身）：PerformanceStatistics
 * 里 "Device Utilization %"（键名含括号需转义）与 "In use system memory (driver)"（统一内存下空闲为
 * 0，无独立 VRAM）。逐设备分列不相加；质量 partial（空闲机未在负载下验证数值正确性）。
 * Windows GPUEngine 用 Formatted 类的当拍 UtilizationPercentage（Raw 类是原始累计，实测 2.7e9 ≫ 100，
 * 2026-11-30 实机核验）；多引擎/多进程求和会双计 → 取 engtype_3D 实例最大值，partial 兜底。 */
function rcParseIoregIoaccelerator(txt) {
  const text = String(txt || "");
  const re = /^[\s|+]*\+-o (\S+)\s+<class \S+/gm;
  const starts = [];
  let m;
  while ((m = re.exec(text)) !== null) starts.push({ idx: m.index, name: m[1] });
  if (!starts.length) return null;
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const chunk = text.slice(starts[i].idx, i + 1 < starts.length ? starts[i + 1].idx : undefined);
    const u = chunk.match(/"Device Utilization %"=(-?\d+)/);
    if (!u) continue;
    let util = Number(u[1]);
    if (!isFinite(util)) continue;
    util = Math.min(100, Math.max(0, util));
    const mm = chunk.match(/"In use system memory \(driver\)"=(-?\d+)/);
    const name = starts[i].name.slice(0, 40);
    out.push({ id: name, model: name, util, memUsed: mm ? Number(mm[1]) : null, memTotal: null });
  }
  return out;
}
async function rcGpuDevicesLinux(io) {
  let cards;
  try { cards = (await io.listDir("/sys/class/drm")).filter((c) => /^card\d+$/.test(c)).sort(); } catch (e) { return null; }
  if (!cards.length) return null;
  const pick = cards.indexOf("card0") >= 0 ? ["card0"] : cards;   // cardN>0 是同卡渲染节点：跳过防双计
  const out = [];
  for (const c of pick) {
    const base = "/sys/class/drm/" + c + "/device/";
    let busy = NaN, memUsed = NaN, memTotal = NaN;
    try { busy = parseInt(await io.readText(base + "gpu_busy_percent"), 10); } catch (e) { }   // AMD 原生；Intel/NVIDIA 无标准 sysfs
    if (!isFinite(busy)) continue;
    try { memUsed = parseInt(await io.readText(base + "mem_info_vram_used"), 10); } catch (e) { }
    try { memTotal = parseInt(await io.readText(base + "mem_info_vram_total"), 10); } catch (e) { }
    out.push({ id: c, model: "drm", util: Math.min(100, Math.max(0, busy)), memUsed: isFinite(memUsed) ? memUsed : null, memTotal: isFinite(memTotal) ? memTotal : null });
  }
  return out;
}
/* 设备级 GPU 利用率的同拍共享（gpu 组：gpu:system 与 gpu:electron 同拍并发启动）。这个读数是瞬时采样、噪声很大——
 * 2026-11-30 真机七拍里有三拍是「同一拍 20ms 内一次 0、一次 30~40」，两个范围各自读一次时 Tooltip 自相矛盾。
 * 同一拍只读一次：键 = 调度器给 ctx 的拍号（不用时间窗：测试里相邻两拍只隔几十毫秒，会互相复用），在途共享；
 * runner 缺省走 rcSysIo().run，04 分片传自己的命令出口（单测替身）。拿不到拍号就各自读。 */
const RC_GPU_DEV_ARGS = ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"];
let rcGpuDevTick = null;   // { id, promise }
function rcGpuDevUtilRead(ctx, runner) {
  const run = () => Promise.resolve()
    .then(() => (runner ? runner() : rcSysIo().run("ioreg", RC_GPU_DEV_ARGS, 4000)))
    .catch((e) => ({ error: e, stdout: "", stderr: "" }));
  const id = ctx && ctx.tick;
  if (id === undefined || id === null) return run();
  if (rcGpuDevTick && rcGpuDevTick.id === id && rcGpuDevTick.promise) return rcGpuDevTick.promise;
  rcGpuDevTick = { id, promise: run() };
  return rcGpuDevTick.promise;
}
async function rcSampleGpuSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let devices = null, source = "ioreg-ioaccelerator";
  if (plat === "darwin") {
    const res = await rcGpuDevUtilRead(ctx);   // 与 gpu:electron 同拍共用同一次读数
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    devices = rcParseIoregIoaccelerator(res.stdout);
    if (devices === null) return { state: "unavailable", reason: "no-gpu", retryMs: RC_SYS_RETRY_MS };
    if (!devices.length) return { state: "error", reason: "parse-failed" };   // 有实例但无利用率键：输出变形
  } else if (plat === "linux") {
    source = "sysfs-drm";
    devices = await rcGpuDevicesLinux(io);
    if (devices === null || !devices.length) return { state: "unavailable", reason: "no-gpu-sysfs", retryMs: RC_SYS_RETRY_MS };
  } else {
    source = "cim-gpu-engine";
    const res = await rcRunCimWin(io, RC_WIN_CIM.gpu);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    let util = null;   // 多引擎/多进程求和会双计 → 取 engtype_3D 实例当拍百分比最大者（Formatted 类 0–100，2026-11-30 实机核验）
    for (const row of rcParseCimRows(res.stdout, 2)) {
      if (row[0].indexOf("engtype_3D") < 0) continue;   // 仅 3D 引擎实例（查询与解析双保险）
      const v = Number(row[1]);
      if (isFinite(v) && v >= 0 && (util === null || v > util)) util = v;
    }
    if (util === null) return { state: "error", reason: "parse-failed" };
    devices = [{ id: "engtype_3D", model: "engtype_3D", util, memUsed: null, memTotal: null }];
  }
  devices = devices.slice(0, 16);
  let top = null;
  for (const d of devices) if (d.util !== null && (top === null || d.util > top)) top = d.util;
  if (top === null) return { state: "error", reason: "parse-failed" };
  const out = { state: "ok", quality: "partial", unit: "percent", value: top, values: { devices }, coverage: "device-utilization", source };
  if (ctx.details) out.detail = { devices };
  return out;
}

/* ---------- temperature:system（组 temp）。Linux hwmon 原样：milli-℃ ÷1000，优先 coretemp/
 * k10temp/zenpower 的 Tctl/Tdie/Package。其它平台经可选组件 Fastfetch 采集 CPU/GPU 温度
 * ：进程执行、凭据与单飞全部归 fastfetch-manager.cjs
 * （A05），本分片只做纯解析（rcFastfetchParse，导出进 _internals 供 manager 的 test() 复用）与
 * 样本构造；无 facade / 无运行时一律纯内存返回（不扫磁盘、不 spawn）。 */
async function rcHwmonSensors(io) {
  let dirs;
  try { dirs = (await io.listDir("/sys/class/hwmon")).filter((d) => /^hwmon\d+$/.test(d)).sort(); } catch (e) { return []; }
  const out = [];
  for (const dir of dirs) {
    const base = "/sys/class/hwmon/" + dir + "/";
    let chip = "";
    try { chip = String(await io.readText(base + "name")).trim(); } catch (e) { continue; }
    let files;
    try { files = await io.listDir("/sys/class/hwmon/" + dir); } catch (e) { continue; }
    const cpu = chip === "coretemp" || chip === "k10temp" || chip === "zenpower";
    for (const f of files.filter((x) => /^temp\d+_input$/.test(x)).sort()) {
      let raw = "";
      try { raw = String(await io.readText(base + f)).trim(); } catch (e) { continue; }
      const c = Number(raw) / 1000;   // milli-℃
      if (!isFinite(c)) continue;
      const n = f.match(/^temp(\d+)_input$/)[1];
      let label = "";
      try { label = String(await io.readText(base + "temp" + n + "_label")).trim(); } catch (e) { }
      out.push({
        name: (label || chip + " temp" + n).slice(0, 40), c: r1(c),
        cpu: cpu && (!label || /Tctl|Tdie|Package/i.test(label)) ? true : undefined,
      });
      if (out.length >= 16) return out;   // 传感器 ≤ 16
    }
  }
  return out;
}
/* ---------- Fastfetch 解析层。 ---------- */
const RC_FF_PROBE_TIMEOUT_MS = 3000;   // 严格小于 temp 组外层 4000ms：预留 ≥1s 终止与收尾余量（规格 §8）

/* facade 解析：单测注入缝（_internals.rcFastfetchFacade，默认 undefined）→ 实例选项（runOne 经
 * ctx.fastfetch 传入，inject-main 以动态 getter 提供，热换后经 invalidateGroup 触发新采样）→ null。
 * 本模块绝不 require("./fastfetch-manager.cjs")。 */
function rcFfUnwrap(v) {
  if (typeof v === "function") {
    try { v = v(); } catch (e) { return null; }
  }
  return v && typeof v === "object" ? v : null;
}
function rcFfFacadeOf(ctx) {
  try {
    const I = typeof module !== "undefined" && module.exports && module.exports._internals;
    if (I && I.rcFastfetchFacade !== undefined && I.rcFastfetchFacade !== null) {
      const f = rcFfUnwrap(I.rcFastfetchFacade);
      if (f) return f;
    }
  } catch (e) { }
  return rcFfUnwrap(ctx && ctx.fastfetch);
}

/* 名称清洗：剥控制字符（\x00-\x1f 与 \x7f）、合并空白、截 40 字；HTML 转义归渲染端 zuRcEsc，解析层不做 */
function rcFfCleanName(raw) {
  return String(raw === undefined || raw === null ? "" : raw)
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

/* 温度严格门：仅接受有限数字且开区间 (-50, 150)；绝不 Number()/parseFloat()，显式数值 0 是有效读数 */
function rcFfValidTemp(v) {
  return typeof v === "number" && Number.isFinite(v) && v > -50 && v < 150;
}
function rcFfR1(n) {
  const v = r1(n);
  return v === 0 ? 0 : v;   // 避免 -0.01 经 r1 产出 -0
}

/* Fastfetch --format json 输出 → ParsedTemps：
 * {ok, cpu:number|null, gpus:[{name,c}], reason:null|"parse-failed"|"empty", sensorState:"available"|"partial"|"unavailable"|"error"}。
 * 根必须为数组；上游配置错误时把根替换为 {"error":…} 单对象且退出码仍 0（A01 §2a 实测）→ parse-failed。
 * 模块 type 大小写不敏感；带 error 或 result 类型不符（CPU 非对象、GPU 非数组）的模块跳过、不牵连另一模块。
 * GPU 剔除 temperature 无效的条目（含 Rosetta 幽灵条目），按 (index 有限否则 Infinity, 归一化名, 原始位置)
 * 稳定排序，同名第 2 个起加 " #2"（总长仍 ≤40）；绝不输出 deviceId。platform 入参属冻结签名（当前各平台规则一致）。 */
function rcFastfetchParse(stdout, platform) {
  const fail = () => ({ ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" });
  if (typeof stdout !== "string") return fail();
  let root;
  try { root = JSON.parse(stdout); } catch (e) { return fail(); }
  if (!Array.isArray(root)) return fail();
  let cpu = null;
  const gpus = [];
  for (const entry of root) {
    if (!entry || typeof entry !== "object") continue;
    const type = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
    if (type !== "cpu" && type !== "gpu") continue;
    if (entry.error !== undefined && entry.error !== null) continue;   // 模块级 error：跳过该模块
    const r = entry.result;
    if (type === "cpu") {
      if (!r || typeof r !== "object" || Array.isArray(r)) continue;   // result 类型不符：跳过
      if (cpu === null && rcFfValidTemp(r.temperature)) cpu = rcFfR1(r.temperature);
    } else {
      if (!Array.isArray(r)) continue;
      for (const g of r) {
        if (!g || typeof g !== "object" || !rcFfValidTemp(g.temperature)) continue;   // 无读数条目（含幽灵）剔除
        if (gpus.length >= 64) break;   // 解析层防御上界（异常超大输出）；样本层恒再裁 ≤16
        gpus.push({
          name: rcFfCleanName(typeof g.name === "string" ? g.name : "") || "GPU",
          c: rcFfR1(g.temperature),
          index: typeof g.index === "number" && Number.isFinite(g.index) ? g.index : Infinity,
          pos: gpus.length,
        });
      }
    }
  }
  gpus.sort((a, b) => {
    if (a.index !== b.index) return a.index < b.index ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return a.pos - b.pos;
  });
  const seen = {};
  const out = [];
  for (const g of gpus) {
    const nth = seen[g.name] || 0;
    seen[g.name] = nth + 1;
    const suffix = nth ? " #" + (nth + 1) : "";
    const name = suffix ? (g.name.slice(0, 40 - suffix.length).replace(/\s+$/, "") + suffix) : g.name;
    out.push({ name, c: g.c });
    if (out.length >= 16) break;   // 传感器 ≤ 16（与 hwmon 一致）
  }
  return {
    ok: true,
    cpu,
    gpus: out,
    reason: cpu === null && !out.length ? "empty" : null,
    sensorState: cpu !== null ? (out.length ? "available" : "partial") : (out.length ? "partial" : "unavailable"),
  };
}

function rcFfUnavailable(reason) {
  return { state: "unavailable", reason, unit: "celsius", source: "none", retryMs: RC_SYS_RETRY_MS };
}
function rcFfError(reason) {
  return { state: "error", reason, unit: "celsius", source: "fastfetch" };
}

/* 非 Linux 温度采集（specs §10 样本表）：全程纯内存判断 + facade 的受控 probe（单飞、AbortSignal、
 * 3s 预算都在 manager 侧）。无运行时不调用 probe：纯内存查 status().error 区分「完整性失败」与
 * 「未安装」；有运行时调 probe({signal, timeoutMs:3000})，并发竞态下 probe 若回 integrity-failed /
 * no-runtime 同样按 unavailable 归一，其余错误按 timeout/aborted/busy/cmd-failed 归一。 */
async function rcSampleTemperatureFastfetch(ctx, plat) {
  const ff = rcFfFacadeOf(ctx);
  if (!ff) return rcFfUnavailable("fastfetch-not-installed");
  let rt = null;
  try { rt = typeof ff.getRuntime === "function" ? await ff.getRuntime() : null; } catch (e) { rt = null; }
  if (!rt || typeof rt !== "object") {
    let st = null;
    try { st = typeof ff.status === "function" ? ff.status() : null; } catch (e) { st = null; }
    if (st && typeof st === "object") {
      if (st.operation && typeof st.operation === "object") return rcFfError("busy");
      if (st.component === "uninstalling" || st.component === "authorizing") return rcFfError("busy");
      if (st.error === "integrity-failed") return rcFfUnavailable("integrity-failed");
      // 带着 source 的 null 是瞬态（读取跨越了提交/卸载栅栏，或实例正在销毁）：按 busy 短退避，不能落 600s 的「未安装」
      if (st.source || st.component === "ready") return rcFfError("busy");
    }
    return rcFfUnavailable("fastfetch-not-installed");
  }
  if (typeof ff.probe !== "function") return rcFfUnavailable("fastfetch-not-installed");
  let pr = null;
  try { pr = await ff.probe({ signal: ctx.signal, timeoutMs: RC_FF_PROBE_TIMEOUT_MS }); } catch (e) { pr = { ok: false, errorCode: "spawn-failed" }; }
  if (!pr || typeof pr !== "object" || pr.ok !== true) {
    const code = pr && typeof pr === "object" ? pr.errorCode : null;
    if (code === "integrity-failed") return rcFfUnavailable("integrity-failed");
    if (code === "no-runtime") return rcFfUnavailable("fastfetch-not-installed");
    return rcFfError(code === "timeout" || code === "aborted" || code === "busy" ? code : "cmd-failed");
  }
  const parsed = rcFastfetchParse(pr.stdout, plat);
  try { if (typeof ff.noteSensor === "function") ff.noteSensor(parsed); } catch (e) { }
  if (!parsed.ok) return rcFfError("parse-failed");
  if (parsed.sensorState === "unavailable") {
    return { state: "unavailable", reason: "no-sensor", unit: "celsius", source: "fastfetch", coverage: "none", retryMs: RC_SYS_RETRY_MS };
  }
  /* sensorKind：提权 GPU-only 运行时专用标注；win32 CPU 读数可能是 ACPI 温区（不断言封装/核心）；
   * darwin 是 SMC 聚合读数（非逐核心）。新元数据一律放 values（mkSample/packV2 顶层白名单不收）。 */
  const sensorKind = rt.mode === "gpu-only" ? "elevated-gpu-only" : (plat === "darwin" ? "smc" : "acpi-or-unknown");
  const sensors = [];
  if (parsed.cpu !== null) sensors.push({ name: "CPU", c: parsed.cpu, cpu: true, kind: "cpu" });
  for (const g of parsed.gpus.slice(0, parsed.cpu !== null ? 15 : 16)) {
    sensors.push({ name: g.name, c: g.c, cpu: false, kind: "gpu" });
  }
  const hasCpu = parsed.cpu !== null;
  const coverage = hasCpu ? (parsed.gpus.length ? "cpu+gpu" : "cpu-only") : "gpu-only";
  const out = {
    state: "ok", unit: "celsius", source: "fastfetch", coverage,
    value: hasCpu ? parsed.cpu : sensors[0].c,   // 仅 GPU 时主值 = 首个稳定排序的 GPU（标签必须是 GPU 温度）
    values: { sensors, primaryKind: hasCpu ? "cpu" : "gpu", sensorKind },
  };
  const quality = coverage === "cpu+gpu" ? (plat === "win32" ? "partial" : "") : "partial";   // CPU+GPU 在 win32 下来源未确认 → partial；darwin 省略
  if (quality) out.quality = quality;
  if (ctx.details) out.detail = { sensors };
  return out;
}

async function rcSampleTemperatureSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  if (plat === "linux") {   // Linux 恒 hwmon 原样：零回归，绝不触发 Fastfetch
    const sensors = await rcHwmonSensors(io);
    if (!sensors.length) return { state: "unavailable", reason: "no-sensor", unit: "celsius", retryMs: RC_SYS_RETRY_MS };
    const pick = sensors.find((s) => s.cpu === true) || sensors[0];   // CPU 传感器优先（无则首个）
    const out = { state: "ok", quality: "measured", unit: "celsius", value: pick.c, values: { sensors }, source: "hwmon" };
    if (ctx.details) out.detail = { sensors };
    return out;
  }
  return rcSampleTemperatureFastfetch(ctx, plat);
}

/* ---------- battery:system（组 batt）。macOS AppleSmartBattery：只取行首顶层键，避免嵌套 dict 里的
 * 同名键（ChargerData.IsCharging=0）盖掉顶层值；TimeRemaining=65535 是「未知/不适用」哨兵 → null；
 * 功率 W = |Voltage(mV) × InstantAmperage(mA)| / 1e6。无节点或缺 CurrentCapacity → notApplicable
 * （比按机型名猜测稳）。Linux /sys/class/power_supply/BAT*，power_now(µW) 优先于 voltage_now(µV) ×
 * current_now(µA)。Windows Win32_Battery：BatteryStatus 6–9 = Charging*（文档枚举；2026-11-30 实机
 * UPS 实例 status=2/AC、外接供电判定与枚举一致），EstimatedRunTime 0xFFFFFFFF 与 71582788（2^32/60，
 * 驱动侧实测未知哨兵）→ null。 */
function rcIoregTopKeys(txt) {
  const keys = {};
  for (const line of String(txt || "").split("\n")) {
    const m = line.match(/^[\s|+]*"([^"]+)"\s*=\s*(\S.*)$/);
    if (m && keys[m[1]] === undefined) keys[m[1]] = m[2].trim();
  }
  return keys;
}
function rcParseAppleSmartBattery(txt) {
  const k = rcIoregTopKeys(txt);
  if (k.CurrentCapacity === undefined) return null;   // 无电池节点 / 无电量键
  const num = (s) => { s = String(s === undefined || s === null ? "" : s).trim(); if (!s) return null; const n = Number(s); return isFinite(n) ? n : null; };
  const yes = (s) => /^(Yes|1)$/i.test(String(s || "").trim());
  const level = num(k.CurrentCapacity);
  let tr = num(k.TimeRemaining);
  if (tr === null || tr === 65535 || tr < 0) tr = null;
  const voltage = num(k.Voltage), amp = num(k.InstantAmperage);
  return {
    level: level === null ? null : Math.min(100, Math.max(0, level)),
    charging: k.IsCharging === undefined ? null : yes(k.IsCharging),
    external: k.ExternalConnected === undefined ? null : yes(k.ExternalConnected),
    fullyCharged: k.FullyCharged === undefined ? null : yes(k.FullyCharged),
    timeRemainingMin: tr,
    cycleCount: num(k.CycleCount),
    powerW: voltage !== null && amp !== null ? r1(Math.abs(voltage * amp) / 1e6) : null,
  };
}
async function rcBatteryInfoLinux(io) {
  let dirs;
  try { dirs = (await io.listDir("/sys/class/power_supply")).sort(); } catch (e) { return null; }
  const bat = dirs.find((d) => /^BAT/.test(d));
  if (!bat) return null;   // 无 BAT* → notApplicable
  const root = "/sys/class/power_supply/" + bat + "/";
  const read = async (f) => { try { return String(await io.readText(root + f)).trim(); } catch (e) { return ""; } };
  const num = (s) => { if (!s) return null; const n = Number(s); return isFinite(n) ? n : null; };   // 空读 = 键缺失 → null（不冒充 0）
  const status = await read("status");
  let powerW = num(await read("power_now"));   // µW 优先
  if (powerW !== null) powerW = r1(powerW / 1e6);
  else {
    const v = num(await read("voltage_now")), a = num(await read("current_now"));   // µV × µA
    powerW = v !== null && a !== null ? r1(Math.abs(v * a) / 1e12) : null;
  }
  let external = null;   // AC 线 A*/online（phase0 §10）
  for (const d of dirs) {
    if (!/^A/.test(d) || /^BAT/.test(d)) continue;
    try {
      const v = String(await io.readText("/sys/class/power_supply/" + d + "/online")).trim();
      if (v === "1") external = true;
      else if (v === "0") external = false;
    } catch (e) { }
  }
  const level = num(await read("capacity"));
  return {
    level: level === null ? null : Math.min(100, Math.max(0, level)),
    charging: status === "Charging" ? true : status === "Discharging" || status === "Not charging" || status === "Full" ? false : null,
    external,
    fullyCharged: status === "Full" ? true : null,
    timeRemainingMin: null,
    cycleCount: num(await read("cycle_count")),
    powerW,
  };
}
async function rcSampleBatterySystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let info = null, source = "apple-smart-battery";
  if (plat === "darwin") {
    const res = await io.run("ioreg", ["-r", "-n", "AppleSmartBattery"], 4000);   // 实测：-w 0 与 -n 同用会输出空，故按 phase0 原样不带 -w（管道输出本就不折行）
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    info = rcParseAppleSmartBattery(res.stdout);
    if (info === null) return { state: "notApplicable", reason: "no-battery", unit: "percent", retryMs: RC_SYS_RETRY_MS };
  } else if (plat === "linux") {
    source = "power-supply";
    info = await rcBatteryInfoLinux(io);
    if (info === null) return { state: "notApplicable", reason: "no-battery", unit: "percent", retryMs: RC_SYS_RETRY_MS };
  } else {
    source = "cim-battery";
    const res = await rcRunCimWin(io, RC_WIN_CIM.battery);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    const rows = rcParseCimRows(res.stdout, 3);
    if (!rows.length) return { state: "notApplicable", reason: "no-battery", unit: "percent", retryMs: RC_SYS_RETRY_MS };
    const level = Number(rows[0][0]), status = Number(rows[0][1]);
    let tr = Number(rows[0][2]);
    /* 0xFFFFFFFF 是文档未知哨兵；71582788 = 2^32/60 向下取整，是驱动侧「未知/满电」的实测哨兵
     * （2026-11-30 台式机 UPS 实例返回该值，若放行会显示「剩余 136 年」） */
    if (!isFinite(tr) || tr === 4294967295 || tr === 71582788 || tr < 0) tr = null;
    info = {
      level: isFinite(level) ? Math.min(100, Math.max(0, level)) : null,
      charging: isFinite(status) ? status >= 6 && status <= 9 : null,
      external: isFinite(status) ? status >= 2 && status <= 11 : null,
      fullyCharged: isFinite(status) ? status === 3 : null,
      timeRemainingMin: tr, cycleCount: null, powerW: null,
    };
  }
  const out = { state: "ok", quality: "measured", unit: "percent", value: info.level, values: info, source };
  if (ctx.details) out.detail = Object.assign({}, info);
  return out;
}

/* ---------- processes:system（组 sys）。macOS ps -axo pid=（17ms@5s，占空比 ≈0.34% 单核）只计数；
 * Linux readdir("/proc") 数值目录（毫秒级，免 spawn）；Windows 随 CIM Win32_OperatingSystem。
 * 只计数，不列系统进程明细（无 detail）。 */
async function rcSampleProcessesSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  let count = 0, source = "ps-pid-list";
  if (plat === "darwin") {
    const res = await io.run("ps", ["-axo", "pid="], 4000);
    if (res.error) return { state: "error", reason: "ps-failed" };
    count = res.stdout.split("\n").filter((l) => l.trim()).length;
    if (!count) return { state: "error", reason: "parse-failed" };
  } else if (plat === "linux") {
    source = "proc-readdir";
    try { count = (await io.listDir("/proc")).filter((d) => /^\d+$/.test(d)).length; } catch (e) { return { state: "error", reason: "read-failed" }; }
    if (!count) return { state: "error", reason: "parse-failed" };
  } else {
    source = "cim-os";
    const res = await rcRunCimWin(io, RC_WIN_CIM.os);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    const rows = rcParseCimRows(res.stdout, 1);
    count = rows.length ? Number(rows[0][0]) : NaN;
    if (!isFinite(count) || count <= 0) return { state: "error", reason: "parse-failed" };
  }
  return { state: "ok", quality: "measured", unit: "count", value: count, source };
}

/* ---------- uptime:system（组 sys）。os.uptime()（boottime 语义、含睡眠，Linux 同 /proc/uptime 口径）；
 * bootWallMs = 现在墙钟 − 开机秒数，供展示「自 HH:MM 起」。Windows 也走 os.uptime（LastBootUpTime
 * 交叉核对省略，避免双查询）。 */
function rcSampleUptimeSystem(ctx) {
  const up = os.uptime();
  if (!isFinite(up) || up <= 0) return { state: "error", reason: "os-uptime" };
  return {
    state: "ok", quality: "measured", unit: "seconds", value: r1(up),
    values: { bootWallMs: Date.now() - up * 1000 },
    source: "os.uptime",
  };
}

rcRegisterCollectors([
  { key: "network:system", group: "net", timeoutMs: 6000, run: rcSampleNetworkSystem },
  { key: "diskIo:system", group: "io", timeoutMs: 6000, run: rcSampleDiskIoSystem },
  { key: "gpu:system", group: "gpu", timeoutMs: 6000, run: rcSampleGpuSystem },
  { key: "temperature:system", group: "temp", timeoutMs: 4000, run: rcSampleTemperatureSystem },
  { key: "battery:system", group: "batt", timeoutMs: 6000, run: rcSampleBatterySystem },
  { key: "processes:system", group: "sys", timeoutMs: 6000, run: rcSampleProcessesSystem },
  { key: "uptime:system", group: "sys", timeoutMs: 4000, run: rcSampleUptimeSystem },
]);
/* src/sysmon/04-sysmon-electron.cjs —— 应用（ZCode 进程树）/ 插件范围采集器：进程树探针、进程 CPU·内存·明细、进程级网络 / 磁盘 I/O / GPU、事件循环延迟、自有请求字节、受控目录扫描、自有子进程归属（由 scripts/build_sysmon.py 拼接进根 sysmon-client.cjs） */
/* ---------- 资源中心：Electron 与插件范围。
 * Electron 语义（v44.7.0 文档）：CPUUsage.cumulativeCPUUsage 单位「秒」（进程启动以来累计，
 * 推荐差分原语）、percentCPUUsage 每次调用重开测量窗；MemoryInfo 单位 KB、privateBytes 仅
 * Windows；ProcessMetric.creationTime 毫秒 epoch，与 pid 组成官方 PID 复用防护键；type 含 Tab。
 * getAppMetrics() 每次调用把所有进程的测量窗重开——整个主进程只允许这里在 sys 组拍点调用一次
 * （2000ms 同拍窗口内四个 electron 采集器共享一次结果）。归一化 CPU = ΣΔ累计秒 ÷ (Δt 秒 ×
 * os.cpus().length) × 100，不再除核数。 */
const RC_EL_WINDOW_MS = 2000;      // getAppMetrics / 插件探针的同拍共享窗（同拍各采集器 now 相差毫秒级）
const RC_RETRY_STABLE = 600000;    // 稳定结论（无 Electron / 平台不支持）的延长重探
const RC_MAX_ROWS = 40;            // 进程明细行上限（超过截断并标 truncated）
const RC_LINUX_CLK_TCK = 100;      // Linux 用户态 _SC_CLK_TCK 几乎恒为 100（/proc stat tick 换算）
const RC_DIR_MAX_ENTRIES = 20000;  // 受控目录扫描条目上限
const RC_DIR_MAX_DEPTH = 8;        // 受控目录扫描深度上限
const RC_DIR_TIMEOUT_MS = 10000;   // 受控目录扫描单轮总时限（采集器超时另有 20s 兜底）
const RC_DIR_CONCURRENCY = 4;      // 受控目录扫描并发目录数
/* userData 只扫这些固定子目录名，绝不扫 userData 根（宿主会话数据可能在根下，只认具名子集） */
const RC_USER_SUBDIRS = ["Cache", "Code Cache", "GPUCache", "Session Storage", "Local Storage", "IndexedDB"];
const RC_USER_LABELS = {
  "Cache": "网页缓存 / Web cache", "Code Cache": "代码缓存 / Code cache", "GPUCache": "GPU 缓存 / GPU cache",
  "Session Storage": "会话存储 / Session storage", "Local Storage": "本地存储 / Local storage", "IndexedDB": "IndexedDB",
};
/* 模块级注入缝：生产为 null/undefined（走真实实现）；单测经 globalThis.__zusageResmon.electron
 * 替换假 app / 假 fs / 假 ps 输出，绝不触真实系统命令。metricsGen/probeGen 供测试强制跨拍重探。 */
var RC_EL = {
  app: undefined,        // undefined=未解析（rcElectronApp 惰性 require）；null=确认无；对象=注入替身
  metrics: null,         // getAppMetrics 单例缓存 { at, gen, list }
  metricsGen: 0,
  probe: null,           // 插件子进程探针缓存 { at, gen, pidsKey, platform, kids, procs, failed }
  probeGen: 0,
  scanFs: null,          // 目录扫描 / /proc 读取的 fs.promises 替身
  ps: null,              // async (cmd,args,timeoutMs) => ({ error, stdout }) 替身
  platform: null,        // 覆盖 process.platform（单测强制 linux/win32 分支）
  here: null,            // 覆盖 __dirname（storage:plugin 运行目录根）
  pluginCache: null,     // 覆盖插件缓存目录定位（空串=定位不到）
  tree: null,            // 进程树探针缓存 { at, gen, platform, ok, source, tree, electron, rows }（同拍共享）
  treePending: null,     // 在途的进程树探测（同拍并发调用共享同一个 promise）
  treeErr: null,          // 最近一次探测自身抛出的错误（诊断用；正常为 null）
  treeGen: 0,            // 进程树探针代际（单测强制跨拍重探）
  treeProbe: null,       // 覆盖进程树探针：(now) => 快照 | null（null = 走真实实现；单测默认给「探针失败」替身，不触真实 ps）
  rootPid: null,         // 覆盖进程树的根 pid（缺省 process.pid = 运行本采样器的 Electron 主进程）
  python: null,          // 覆盖磁盘 I/O 助手的 Python 解释器命令
  pythonCmd: null,       // 解析结果缓存（config.json 的 python_path → 平台默认）
  pythonCmdPending: null, // 解析在途去重（rcPythonCmd 异步化后防并发双读）
  rusageWorker: null,    // 常驻磁盘 I/O 助手（rcRusageWorkerState 惰性建；随 RC_EL 换代）
  rusageWorkerLastErr: null, // 上一次 spawn 失败的原始 code（error 事件早于首次 ask 时还原用）——实际挂在 rusageWorker.lastErrCode
  rusageSpawn: null,     // 覆盖常驻助手的 spawn（单测注入假 child 验生命周期；空 = 生产真实 spawn）
  scanTimeoutMs: null,   // 覆盖扫描时限（单测收紧以验证超时 partial）
  collectors: null,      // 顶层登记后的 RC_COLLECTORS 引用（单测按键过滤，不触 03 分片采集器）
  hostDbFile: null,      // 宿主用量库路径来源：() => string（inject-main 经 createSysmonClient 传入与统计链同源的解析结果）；null = 独立运行，走内置镜像
};
var RC_EV = { h: null, enabled: false };   // 事件循环延迟直方图（懒创建；启停由 05 分片调度器按订阅状态驱动）
function rcFs() { return RC_EL.scanFs || fsp; }
function rcPathJoin() {
  const parts = [];
  for (let i = 0; i < arguments.length; i++) { const s = String(arguments[i] || ""); if (s) parts.push(s); }
  return parts.length ? parts.join("/").replace(/\/{2,}/g, "/") : "";
}
/* Electron 取用守卫（phase0 §2）：字符串（误装 electron npm 包）与非对象一律当无 Electron；
 * MODULE_NOT_FOUND（纯 Node 测试）→ null → 采集器降级 unavailable，绝不抛。require 结果被 Node
 * 缓存，热换 purge 本仓文件不受影响。 */
function rcElectronApp() {
  if (RC_EL.app !== undefined) return RC_EL.app;
  let found = null;
  try {
    const e = require("electron");
    found = e && typeof e === "object" && e.app && typeof e.app.getAppMetrics === "function" ? e.app : null;
  } catch (e) { found = null; }
  RC_EL.app = found;
  return found;
}
/* getAppMetrics() 单例：同一拍（RC_EL_WINDOW_MS 窗内、同代际）只调用一次，四个 electron 采集器
 * 共用结果。任何第二处调用都会打碎 percentCPUUsage 的测量窗（phase0 §1），这里不允许第二处。 */
function rcElectronMetrics(now) {
  const gen = RC_EL.metricsGen || 0;
  const at = now && typeof now.monoMs === "number" ? now.monoMs : rcClock().monoMs;
  const cached = RC_EL.metrics;
  if (cached && typeof cached.at === "number" && cached.gen === gen
    && (at - cached.at) <= RC_EL_WINDOW_MS && (cached.list === null || Array.isArray(cached.list))) return cached.list;
  const app = rcElectronApp();
  let list = null;
  if (app) { try { const got = app.getAppMetrics(); list = Array.isArray(got) ? got : null; } catch (e) { list = null; } }
  RC_EL.metrics = { at, gen, list };
  return list;
}
/* 事件循环延迟（perf_hooks 标准库，非 Electron 特有）：20ms 分辨率直方图，读数即 reset（口径为
 * 「本采样周期内」而非启动以来累计）。启停契约（review 01 M-1）：由 05 分片调度器按订阅状态统一
 * 驱动——任一订阅方需要 cpu:electron 且 sys 组在跑才 enable（幂等）；全部 V2 组停采或 dispose
 * 必须 disable（幂等）。本分片采集器只读数，绝不在此启停（采集拍会停，惰性 disable 无从发生）。 */
function rcEvHistogram() {
  if (RC_EV.h !== null) return RC_EV.h;
  try {
    const ph = require("perf_hooks");
    RC_EV.h = ph && typeof ph.monitorEventLoopDelay === "function" ? ph.monitorEventLoopDelay({ resolution: 20000000 }) : null;
  } catch (e) { RC_EV.h = null; }
  return RC_EV.h;
}
function rcEvEnsure() {
  const h = rcEvHistogram();
  if (!h || RC_EV.enabled) return;
  try { h.enable(); RC_EV.enabled = true; } catch (e) { RC_EV.enabled = false; }
}
function rcEvDisable() {
  const h = RC_EV.h;
  if (!h || !RC_EV.enabled) return;
  try { h.disable(); } catch (e) { }
  RC_EV.enabled = false;
}
function rcEvReadMs() {
  const h = RC_EV.h;
  if (!h || !RC_EV.enabled) return { p95: null, max: null, empty: true };
  let count = -1;
  try { count = typeof h.count === "number" ? h.count : -1; } catch (e) { count = -1; }
  let p95 = null, max = null;
  try { p95 = h.percentile(95) / 1e6; } catch (e) { p95 = null; }   // 纳秒 → 毫秒
  try { max = h.max / 1e6; } catch (e) { max = null; }
  try { h.reset(); } catch (e) { }
  if (count === 0) return { p95: null, max: null, empty: true };   // 首拍无样本：不发假 0（review m-4）
  return { p95: typeof p95 === "number" && isFinite(p95) ? p95 : null, max: typeof max === "number" && isFinite(max) ? max : null, empty: false };
}
/* ---------- 插件自有子进程归属：中继登记（inject-main 的 spawn 点 track / 退出 untrack）+ 探针。
 * macOS：ps pcpu 是衰减均值不是窗口差分 → quality partial；Linux：/proc utime+stime tick 差分
 * （measured 窗口）+ VmRSS；Windows：内嵌 Python ctypes 助手一次读 GetProcessTimes（CPU 累计
 * 100ns）+ GetProcessMemoryInfo（工作集 / PrivateUsage）+ GetProcessIoCounters（传输字节），
 * 每拍一个 -c 子进程（不复用 macOS 常驻 worker：那个机制与 proc_pid_rusage 助手源、单请求等待
 * 槽绑定，与 io 组 diskIo:electron worker 并发争用；resource-metrics.md（git 历史） §4 插件范围平台差异）。
 * Windows 的 PID 会被复用：助手输出内核创建时间，与登记 born 比对（±5s 容差：登记发生在 spawn
 * 返回后的毫秒级窗口，另留调度与计时粒度裕量），对不上按 pid-reused 跳过并标 detail。进程消失即
 * 从 relay 摘除。 */
function rcPlatformOf(ctx) { return RC_EL.platform || ctx.platform || process.platform; }
function rcPluginKids() {
  const relay = rcRelay();
  const kids = [], dead = [];
  for (const [pid, meta] of relay.children) {
    let alive = true;
    try { process.kill(pid, 0); } catch (e) { alive = !!(e && e.code === "EPERM"); }
    if (!alive) { dead.push(pid); continue; }
    kids.push({
      pid,
      born: meta && typeof meta.born === "number" && meta.born > 0 ? meta.born : null,
      id: meta && typeof meta.id === "string" && meta.id ? meta.id : "pid:" + pid,
    });
  }
  for (const pid of dead) relay.untrack(pid);
  return kids;
}
function rcPlugEtimeSec(s) {
  const d = /^([0-9]+)-([0-9]+):([0-9]+):([0-9]+)$/.exec(s), h = /^([0-9]+):([0-9]+):([0-9]+)$/.exec(s), m = /^([0-9]+):([0-9]+)$/.exec(s);
  if (d) return (+d[1] * 24 + +d[2]) * 3600 + +d[3] * 60 + +d[4];
  if (h) return +h[1] * 3600 + +h[2] * 60 + +h[3];
  if (m) return +m[1] * 60 + +m[2];
  return null;
}
function rcPlugParsePs(out) {
  const rows = [];
  for (const line of String(out || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length < 4) continue;
    const pid = Number(t[0]), pcpu = Number(t[1]), rssKB = Number(t[2]);
    if (!(pid > 0) || !isFinite(pcpu) || !isFinite(rssKB)) continue;
    rows.push({ pid, pcpu: Math.max(0, pcpu), rssKB: Math.max(0, rssKB), etimeSec: rcPlugEtimeSec(t.slice(3).join(":")) });
  }
  return rows;
}
/* /proc/<pid>/stat：comm 可含空格与括号，取最后一个 ")" 之后；其后第 11/12 个字段是 utime/stime */
function rcPlugParseStatTicks(txt) {
  const rest = String(txt || "").slice(String(txt || "").lastIndexOf(")") + 1).trim().split(/\s+/);
  if (rest.length < 13) return null;
  const ut = Number(rest[11]), st = Number(rest[12]);
  return isFinite(ut) && isFinite(st) && ut >= 0 && st >= 0 ? ut + st : null;
}
function rcPlugParseStatusRss(txt) {
  const m = /^VmRSS:[ \t]*([0-9]+)[ \t]*kB/m.exec(String(txt || ""));
  return m ? Number(m[1]) : null;
}
function rcPlugParseIoBytes(txt) {
  const r = /^read_bytes:[ \t]*([0-9]+)/m.exec(String(txt || "")), w = /^write_bytes:[ \t]*([0-9]+)/m.exec(String(txt || ""));
  return r && w ? { read: Number(r[1]), write: Number(w[1]) } : null;
}
/* 同拍探针共享（与 getAppMetrics 同纪律）：ps / /proc / win32 助手每拍只探一次，cpu/memory/diskIo:plugin 共用 */
async function rcPluginProbe(now) {
  const kids = rcPluginKids();
  const platform = RC_EL.platform || process.platform;
  const pidsKey = kids.map((k) => k.pid).join(",");
  const gen = RC_EL.probeGen || 0;
  const at = now && typeof now.monoMs === "number" ? now.monoMs : rcClock().monoMs;
  const cached = RC_EL.probe;
  if (cached && cached.gen === gen && cached.pidsKey === pidsKey && cached.platform === platform
    && typeof cached.at === "number" && (at - cached.at) <= RC_EL_WINDOW_MS) return cached;
  const probe = { at, gen, pidsKey, platform, kids, procs: new Map(), failed: false, helperState: "", helperReason: "", reused: [] };
  if (kids.length && platform === "darwin") {
    const args = ["-o", "pid=,pcpu=,rss=,etime=", "-p", pidsKey];
    const res = RC_EL.ps ? await RC_EL.ps("ps", args, 4000) : await runCmd("ps", args, 4000);
    const rows = res && !res.error ? rcPlugParsePs(res.stdout) : null;
    if (!rows) probe.failed = true;
    else for (const row of rows) probe.procs.set(row.pid, row);
  } else if (kids.length && platform === "linux") {
    const F = rcFs();
    for (const kid of kids) {
      let statTxt = null, statusTxt = null;
      try { statTxt = await F.readFile("/proc/" + kid.pid + "/stat", "utf8"); } catch (e) { statTxt = null; }
      try { statusTxt = await F.readFile("/proc/" + kid.pid + "/status", "utf8"); } catch (e) { statusTxt = null; }
      const ticks = statTxt ? rcPlugParseStatTicks(statTxt) : null;
      const rssKB = statusTxt ? rcPlugParseStatusRss(statusTxt) : null;
      if (ticks !== null || rssKB !== null) probe.procs.set(kid.pid, { pid: kid.pid, ticks, rssKB });
    }
  } else if (kids.length && platform === "win32") {
    const res = await rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_WINPROBE, pidsKey], 4000);
    if (res && res.error) {
      const code = res.error && res.error.code;
      if (code === "ENOENT" || code === 3 || code === "3" || code === 9009 || code === "9009") probe.helperState = "no-helper";   // 起不来解释器 / 无 winapi / Windows Store 存根（零输出退出 9009）：环境里没有解释器，不是瞬时错误
      else { probe.failed = true; probe.helperReason = "helper-failed"; }   // 非零退出 / 超时 / 崩溃
    } else {
      const rows = res ? rcParseWinProbe(res.stdout) : null;
      if (!rows || (!rows.size && kids.length)) { probe.failed = true; probe.helperReason = "parse-failed"; }   // 退出 0 但一个 pid 都没读到：不冒充「无占用」
      else for (const kid of kids) {
        const row = rows.get(kid.pid);
        if (!row) continue;   // OpenProcess 失败（权限）/ 进程恰在退出：只跳过该 pid
        if (kid.born !== null && Math.abs(row.bornMs - kid.born) > RC_WIN_PID_TOL_MS) { probe.reused.push(kid.pid); continue; }   // PID 复用守卫
        probe.procs.set(kid.pid, row);
      }
    }
  }
  RC_EL.probe = probe;
  return probe;
}
function rcPlugRows(probe, perPid) {
  const wall = rcClock().wallMs;
  const rows = [];
  for (const kid of probe.kids) {
    const raw = probe.procs.get(kid.pid) || null;
    const diffCpu = perPid && typeof perPid.get(kid.pid) === "number" ? perPid.get(kid.pid) : null;
    const row = {
      id: kid.id, pid: kid.pid,
      cpu: raw && typeof raw.pcpu === "number" ? raw.pcpu : diffCpu,
      rss: raw && typeof raw.rssKB === "number" ? raw.rssKB * 1024 : raw && typeof raw.wsBytes === "number" ? raw.wsBytes : null,
      ageSec: kid.born ? Math.max(0, Math.round((wall - kid.born) / 1000)) : null,
    };
    if (probe.reused && probe.reused.indexOf(kid.pid) >= 0) row.reused = true;   // PID 复用守卫跳过（win32）：明细里标出
    rows.push(row);
  }
  rows.sort((a, b) => (b.cpu || 0) - (a.cpu || 0));
  return rows.slice(0, RC_MAX_ROWS);
}
/* ---------- ZCode 进程树：应用范围 = 运行本采样器的 Electron 主进程及其
 * 全部后代（渲染 / GPU / 网络服务、Host / Agent CLI、它们拉起的任务与 MCP 进程）。macOS 用 ps -axo 取
 * pid / ppid / rss / 累计 CPU 时间 / 可执行名，Linux 扫 /proc/<pid>/stat；Windows 没有轻量进程表 → 进程树不可用，
 * 当拍退回「仅 Electron 自身进程」并在 coverage 标明，不整拍作废。
 * 与 getAppMetrics 同拍共享（RC_EL_WINDOW_MS 窗内只探一次）；非 sys 组的采集器只读缓存，绝不在别的组拍点
 * 触发 getAppMetrics。只取 pid / ppid / rss / 累计 CPU / 可执行名基名——不读命令行参数、环境变量与任何文件内容。 */
const RC_PS_TREE_ARGS = ["-axo", "pid=,ppid=,rss=,cputime=,lstart=,comm="];
const RC_NETTOP_ARGS = ["-P", "-L", "1", "-x", "-J", "bytes_in,bytes_out"];
const RC_TREE_MAX = 2048;          // 进程树节点上限（异常进程表 / 环不空转）
const RC_RETRY_HELPER = 60000;     // Python 助手暂不可用时的重探间隔
/* 磁盘 I/O 助手：Python 标准库 ctypes 调 libproc 的 proc_pid_rusage（Node / Electron 没有这个接口）。
 * 参数：逗号分隔的 pid 列表；输出每行「pid 读字节 写字节」（物理磁盘 I/O 累计值，命中缓存的读不计）。
 * 找不到 libproc 或符号时输出 no-libproc 并以 3 退出（调用方判 unavailable no-helper，不是瞬时错误）；
 * 结构体大小对不上或内核写得比声明的多时输出 bad-layout / overflow 并以 4 退出（调用方判 unavailable helper-mismatch）。
 * 源码内嵌在分片里经 -c 传入：不新增分发文件。
 * **请求的 flavor 必须与声明的结构体版本严格一致**：内核按 flavor 把该版本整个结构写进缓冲区，且同一个 flavor
 * 的大小随系统版本增长（macOS 27 的 v6 在 uuid 之后有 56 个 uint64）。这里逐字段声明 rusage_info_v2（磁盘计数从 v2
 * 起才有；v2 布局自 10.9 冻结）并请求 RUSAGE_INFO_V2。曾请求 6 却只声明到 v3 的字段——内核越界写坏栈，助手段错误，
 * 只传 1 个 pid 时碰巧不崩，单测因此是绿的。结构体后面另放哨兵，运行期再核对一次。 */
const RC_PY_RUSAGE = [
  "import ctypes, sys",
  "F = ['ri_uuid', 'ri_user_time', 'ri_system_time', 'ri_pkg_idle_wkups', 'ri_interrupt_wkups', 'ri_pageins', 'ri_wired_size', 'ri_resident_size', 'ri_phys_footprint', 'ri_proc_start_abstime', 'ri_proc_exit_abstime', 'ri_child_user_time', 'ri_child_system_time', 'ri_child_pkg_idle_wkups', 'ri_child_interrupt_wkups', 'ri_child_pageins', 'ri_child_elapsed_abstime', 'ri_diskio_bytesread', 'ri_diskio_byteswritten']",
  "FLAVOR = 2",
  "class R(ctypes.Structure):",
  "    _fields_ = [('ri_uuid', ctypes.c_uint8 * 16)] + [(n, ctypes.c_uint64) for n in F[1:]]",
  "SIZE = ctypes.sizeof(R)",
  "if SIZE != 16 + 18 * 8:",
  "    sys.stdout.write('bad-layout\\n')",
  "    sys.exit(4)",
  "try:",
  "    lib = ctypes.CDLL('/usr/lib/libproc.dylib')",
  "    fn = lib.proc_pid_rusage",
  "except Exception:",
  "    sys.stdout.write('no-libproc\\n')",
  "    sys.exit(3)",
  "fn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]",
  "fn.restype = ctypes.c_int",
  "TAIL = b'\\xa5' * 64",
  "out = []",
  "for a in sys.argv[1].split(','):",
  "    pid = int(a)",
  "    buf = ctypes.create_string_buffer(SIZE + len(TAIL))",
  "    ctypes.memmove(ctypes.addressof(buf) + SIZE, TAIL, len(TAIL))",
  "    ri = R.from_buffer(buf)",
  "    if fn(pid, FLAVOR, ctypes.byref(ri)) == 0:",
  "        if ctypes.string_at(ctypes.addressof(buf) + SIZE, len(TAIL)) != TAIL:",
  "            sys.stdout.write('overflow\\n')",
  "            sys.exit(4)",
  "        out.append('%d %d %d' % (pid, ri.ri_diskio_bytesread, ri.ri_diskio_byteswritten))",
  "sys.stdout.write('\\n'.join(out) + ('\\n' if out else ''))",
].join("\n");
/* 常驻助手（2026-11-30 空载治理）：diskIo:electron 被订阅
 * 期间只按需起**一个**长驻 stdin/stdout Python 子进程，循环读一行逗号分隔 pid、输出同款「pid 读 写」行 +
 * 哨兵行 END——省掉每拍 ~10-80ms 的解释器冷启动。声明头（flavor/字段/哨兵）与单次版逐字共享：三道锁
 * （静态契约、多 pid 真跑、越界哨兵替身）对两个形态同样成立。stdin EOF（父进程关流 / 退出 / 崩溃）即
 * 优雅退出；no-libproc / bad-layout 仍在启动期以 3 / 4 退出。 */
const RC_PY_RUSAGE_WORKER = [
  "import ctypes, sys",
  "F = ['ri_uuid', 'ri_user_time', 'ri_system_time', 'ri_pkg_idle_wkups', 'ri_interrupt_wkups', 'ri_pageins', 'ri_wired_size', 'ri_resident_size', 'ri_phys_footprint', 'ri_proc_start_abstime', 'ri_proc_exit_abstime', 'ri_child_user_time', 'ri_child_system_time', 'ri_child_pkg_idle_wkups', 'ri_child_interrupt_wkups', 'ri_child_pageins', 'ri_child_elapsed_abstime', 'ri_diskio_bytesread', 'ri_diskio_byteswritten']",
  "FLAVOR = 2",
  "class R(ctypes.Structure):",
  "    _fields_ = [('ri_uuid', ctypes.c_uint8 * 16)] + [(n, ctypes.c_uint64) for n in F[1:]]",
  "SIZE = ctypes.sizeof(R)",
  "if SIZE != 16 + 18 * 8:",
  "    sys.stdout.write('bad-layout\\n')",
  "    sys.exit(4)",
  "try:",
  "    lib = ctypes.CDLL('/usr/lib/libproc.dylib')",
  "    fn = lib.proc_pid_rusage",
  "except Exception:",
  "    sys.stdout.write('no-libproc\\n')",
  "    sys.exit(3)",
  "fn.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]",
  "fn.restype = ctypes.c_int",
  "TAIL = b'\\xa5' * 64",
  "w = sys.stdout",
  "while True:",
  "    line = sys.stdin.readline()",
  "    if not line:",
  "        break",
  "    out = []",
  "    for a in line.strip().split(','):",
  "        if not a:",
  "            continue",
  "        try:",
  "            pid = int(a)",
  "        except Exception:",
  "            continue",
  "        buf = ctypes.create_string_buffer(SIZE + len(TAIL))",
  "        ctypes.memmove(ctypes.addressof(buf) + SIZE, TAIL, len(TAIL))",
  "        ri = R.from_buffer(buf)",
  "        if fn(pid, FLAVOR, ctypes.byref(ri)) == 0:",
  "            if ctypes.string_at(ctypes.addressof(buf) + SIZE, len(TAIL)) != TAIL:",
  "                w.write('overflow\\n')",
  "                w.flush()",
  "                sys.exit(4)",
  "            out.append('%d %d %d' % (pid, ri.ri_diskio_bytesread, ri.ri_diskio_byteswritten))",
  "    w.write('\\n'.join(out) + ('\\n' if out else '') + 'END\\n')",
  "    w.flush()",
].join("\n");
/* Windows 插件范围助手（2026-12-04）：Python 标准库
 * ctypes 调 kernel32 / psapi——OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) + GetProcessTimes
 * （创建时刻与内核 / 用户 CPU 累计，100ns 单位）+ GetProcessMemoryInfo（工作集与 PrivateUsage，
 * PROCESS_MEMORY_COUNTERS_EX 布局，cb=sizeof 填满即得）+ GetProcessIoCounters（Read/WriteTransferCount
 * 传输字节——含命名管道 / 网络 / 设备 I/O，不等于物理磁盘，只在 diskIo:plugin 以 partial +
 * process-io-counters 呈现并在 Tooltip 注明）。参数：逗号分隔 pid（argv[1]，与 macOS 助手同形）；
 * 输出每行「pid 创建时刻(epoch ms) 内核100ns 用户100ns 工作集字节 PrivateUsage字节 读传输 写传输」。
 * ARM64 / x64 同源：句柄一律 wintypes.HANDLE、计数 c_size_t / c_uint64，不写死指针宽度。
 * OpenProcess 失败（权限）只跳过该 pid；kernel32 / psapi 取不到（非 Windows 误调）输出 no-winapi
 * 并以 3 退出（调用方按 no-helper 分类）。源码内嵌在分片里经 -c 传入：不新增分发文件；按拍单次
 * 冷启动，不复用 macOS 常驻 worker（等待槽与助手源绑定，理由见 rcPluginProbe 注释）。 */
const RC_PY_WINPROBE = [
  "import ctypes, ctypes.wintypes as wt, sys",
  "try:",
  "    k32 = ctypes.WinDLL('kernel32')",
  "    psapi = ctypes.WinDLL('psapi')",
  "except Exception:",
  "    sys.stdout.write('no-winapi\\n')",
  "    sys.exit(3)",
  "PROCESS_QUERY_LIMITED_INFORMATION = 0x1000",
  "class PMC(ctypes.Structure):",
  "    _fields_ = [('cb', wt.DWORD), ('PageFaultCount', wt.DWORD), ('PeakWorkingSetSize', ctypes.c_size_t), ('WorkingSetSize', ctypes.c_size_t), ('QuotaPeakPagedPoolUsage', ctypes.c_size_t), ('QuotaPagedPoolUsage', ctypes.c_size_t), ('QuotaPeakNonPagedPoolUsage', ctypes.c_size_t), ('QuotaNonPagedPoolUsage', ctypes.c_size_t), ('PagefileUsage', ctypes.c_size_t), ('PeakPagefileUsage', ctypes.c_size_t), ('PrivateUsage', ctypes.c_size_t)]",
  "class IOC(ctypes.Structure):",
  "    _fields_ = [(n, ctypes.c_uint64) for n in ('ReadOperationCount', 'WriteOperationCount', 'OtherOperationCount', 'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount')]",
  "op = k32.OpenProcess",
  "op.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]",
  "op.restype = wt.HANDLE",
  "gt = k32.GetProcessTimes",
  "gt.argtypes = [wt.HANDLE, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]",
  "gt.restype = wt.BOOL",
  "gm = psapi.GetProcessMemoryInfo",
  "gm.argtypes = [wt.HANDLE, ctypes.c_void_p, wt.DWORD]",
  "gm.restype = wt.BOOL",
  "gio = k32.GetProcessIoCounters",
  "gio.argtypes = [wt.HANDLE, ctypes.c_void_p]",
  "gio.restype = wt.BOOL",
  "ch = k32.CloseHandle",
  "ch.argtypes = [wt.HANDLE]",
  "ch.restype = wt.BOOL",
  "out = []",
  "for a in sys.argv[1].split(','):",
  "    try:",
  "        pid = int(a)",
  "    except Exception:",
  "        continue",
  "    h = op(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)",
  "    if not h:",
  "        continue",
  "    try:",
  "        ct = wt.FILETIME(); et = wt.FILETIME(); kt = wt.FILETIME(); ut = wt.FILETIME()",
  "        if not gt(h, ctypes.byref(ct), ctypes.byref(et), ctypes.byref(kt), ctypes.byref(ut)):",
  "            continue",
  "        born = int(((ct.dwHighDateTime << 32) | ct.dwLowDateTime) // 10000) - 11644473600000",
  "        ker = (kt.dwHighDateTime << 32) | kt.dwLowDateTime",
  "        usr = (ut.dwHighDateTime << 32) | ut.dwLowDateTime",
  "        ws = 0; pr = 0",
  "        pmc = PMC(); pmc.cb = ctypes.sizeof(PMC)",
  "        if gm(h, ctypes.byref(pmc), ctypes.sizeof(PMC)):",
  "            ws = pmc.WorkingSetSize; pr = pmc.PrivateUsage",
  "        rdb = 0; wrb = 0",
  "        ic = IOC()",
  "        if gio(h, ctypes.byref(ic)):",
  "            rdb = ic.ReadTransferCount; wrb = ic.WriteTransferCount",
  "        out.append('%d %d %d %d %d %d %d %d' % (pid, born, ker, usr, ws, pr, rdb, wrb))",
  "    finally:",
  "        ch(h)",
  "sys.stdout.write('\\n'.join(out) + ('\\n' if out else ''))",
].join("\n");
/* Windows 的 PID 复用守卫容差：登记 born 是 spawn 返回后 track 点的系统时钟读数，助手输出的是内核
 * 创建时刻——同源时钟相差毫秒级，另留调度迟滞与 Windows 计时粒度（~15.6ms）裕量；同 pid 在 5 秒内
 * 被系统复用在 Windows 的 PID 分配下实际不可遇，容差取 ±5000ms。 */
const RC_WIN_PID_TOL_MS = 5000;
/* 常驻助手的父进程侧状态（挂 RC_EL 随热换换新一代；下一代顶层会把上一代的在册实例关掉）。
 * 异常退出回退单次模式并指数退避（30s×2^n，封顶 300s——封顶值与调度器退避同族），正常应答清零；
 * 空闲 120s 自关（io 组最长间隔 60s（clamp 上限）×2 拍留裕量，退订/停采由 stopExtras 立即收）。
 * 单请求应答窗 3s（远小于采集器 6s 超时）。 */
const RC_RUSAGE_WORKER_IDLE_MS = 120000;
const RC_RUSAGE_WORKER_ASK_MS = 3000;
function rcRusageWorkerState() {
  if (!RC_EL.rusageWorker) {
    RC_EL.rusageWorker = { child: null, buf: "", wait: null, failures: 0, nextSpawnAt: 0, lastUsedAt: 0, idleTimer: null, closed: false };
  }
  return RC_EL.rusageWorker;
}
function rcRusageWorkerAlive() {
  const w = RC_EL.rusageWorker;
  return !!(w && w.child && w.child.exitCode === null && !w.closed && typeof w.child.kill === "function");
}
function rcRusageWorkerIdleArm(w) {
  if (w.idleTimer || typeof setTimeout !== "function") return;
  w.idleTimer = setTimeout(() => {
    w.idleTimer = null;
    if (Date.now() - w.lastUsedAt >= RC_RUSAGE_WORKER_IDLE_MS) rcRusageRelease();
    else rcRusageWorkerIdleArm(w);
  }, RC_RUSAGE_WORKER_IDLE_MS);
  if (w.idleTimer && typeof w.idleTimer.unref === "function") w.idleTimer.unref();
}
/* 关 stdin + SIGTERM；等进程自然退出（stdin EOF 或 SIGTERM），不补 SIGKILL——Python 循环对两种路径都会退，
 * 残留兜底是进程退出时的 EOF。句柄随即摘除，退出事件只清状态不再复发。 */
function rcRusageWorkerKill(w) {
  const child = w.child;
  w.child = null;
  w.buf = "";
  w.closed = true;
  /* 在途请求立即按助手故障结算（wait 契约是 (ev, payload)：kill 的迟到 exit 由 spawn 的 wasLive 门挡住） */
  if (w.wait) { const r = w.wait; w.wait = null; r("exit", { code: "helper-failed" }); }
  if (!child) return;
  try { if (child.stdin && typeof child.stdin.end === "function") child.stdin.end(); } catch (e) { }
  try { if (typeof child.kill === "function") child.kill(); } catch (e) { }
}
function rcRusageRelease() {
  const w = rcRusageWorkerState();
  if (w.idleTimer) { try { if (typeof clearTimeout === "function") clearTimeout(w.idleTimer); } catch (e) { } w.idleTimer = null; }
  if (w.child) rcRusageWorkerKill(w);
}
function rcRusageBackoffMs(failures) {
  return Math.min(30000 * Math.pow(2, Math.max(0, failures)), 300000);   // 30s、60s、120s…封顶 300s
}
function rcRusageWorkerSpawn(cmd) {
  return new Promise((resolve) => {
    let child = null;
    try {
      const spawnFn = RC_EL.rusageSpawn || require("child_process").spawn;   // 单测注入缝：假 child（生命周期用例）不触真实进程
      child = spawnFn(cmd, ["-B", "-I", "-c", RC_PY_RUSAGE_WORKER], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (e) { resolve({ spawnErr: e }); return; }
    if (!child || !child.stdout || typeof child.on !== "function") { resolve({ spawnErr: new Error("no child") }); return; }
    const w = rcRusageWorkerState();
    w.child = child;
    w.buf = "";
    w.closed = false;
    /* stderr 只排空不读（traceback 写满 64KB 管道会卡死 worker；主进程 stderr 本就看不到，不进日志）。
     * stdout 数据 / exit / error 三个事件都以「w.child === child」为门：被 kill 或已被换代的旧 child
     * 迟到事件不得污染新一代的缓冲与在途请求（kill 已把该代的等待结算过）。 */
    /* 流上的异步 error 与 spawn 同类（EPIPE 等，try/catch 接不到）：stdin 写进已死进程的窄窗口里落在
     * Writable 上——吞掉并把在途请求按助手故障结算；stdout/stderr 各挂空 error 兜底。 */
    if (child.stdin && typeof child.stdin.on === "function") {
      child.stdin.on("error", () => {
        if (w.child === child && w.wait) { const r = w.wait; w.wait = null; r("exit", { code: "helper-failed" }); }
      });
    }
    if (child.stdout && typeof child.stdout.on === "function") child.stdout.on("error", () => { });
    if (child.stderr && typeof child.stderr.on === "function") { child.stderr.on("data", () => { }); child.stderr.on("error", () => { }); }
    child.stdout.on("data", (chunk) => {
      if (w.child !== child) return;
      w.buf += String(chunk);
      if (w.wait) { const r = w.wait; w.wait = null; r("data"); }
    });
    child.on("exit", (code) => {
      const wasLive = w.child === child;
      if (wasLive) { w.child = null; w.closed = true; }
      if (wasLive && w.wait) { const r = w.wait; w.wait = null; r("exit", { code }); }
    });
    /* spawn 失败（ENOENT 等）走异步 error 事件，try/catch 接不到：不带监听就是主进程未捕获异常。
     * 在途请求带原始 code 结算（调用方照旧 ENOENT → no-helper 分类）；失败/退避统一由 rcRusageRead
     * 记账（wait 在场时这里不双计），无在途请求的迟到失败就地记账，防止退避窗内连续重 spawn。 */
    child.on("error", (e) => {
      if (w.child !== child) return;
      w.child = null;
      w.closed = true;
      w.lastErrCode = (e && e.code) || "helper-failed";   // spawn 与首次 ask 之间就失败时，read 用它还原原始 code
      if (w.wait) { const r = w.wait; w.wait = null; r("exit", { code: e && e.code }); }
      else { w.failures++; w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures); }
    });
    resolve({ child });
  });
}
/* 单次应答：写一行 pid，等 stdout 出现 END 哨兵；期间进程退出（含启动期 no-libproc=3 / bad-layout=4）立即带
 * 退出码结算，超时按助手故障结算并杀进程。错误形状与单次模式一致：{code:3|4|"ENOENT"…} 由调用方分类。
 * 失败计数与退避一律归 rcRusageRead 记账，ask 自身只结算不计数。 */
function rcRusageWorkerAsk(w, pidLine) {
  return new Promise((resolve) => {
    let timer = null, settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      w.wait = null;
      resolve(res);
    };
    w.wait = (ev, payload) => {
      if (ev === "exit") { finish({ stdout: "", error: { code: payload && payload.code } }); return; }
      const end = w.buf.indexOf("END\n");
      if (end < 0) return;   // 还没到哨兵：继续等下一块 stdout
      const out = w.buf.slice(0, end);
      w.buf = w.buf.slice(end + 4);
      finish({ stdout: out, error: null });
    };
    timer = setTimeout(() => {
      rcRusageWorkerKill(w);
      finish({ stdout: "", error: { code: "helper-failed" } });
    }, RC_RUSAGE_WORKER_ASK_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
    try { w.child.stdin.write(pidLine + "\n"); } catch (e) { finish({ stdout: "", error: { code: "helper-failed" } }); return; }
    w.wait("data");   // 已有半截缓冲（理论上不该有）先试一次
  });
}
/* diskIo:electron 的助手读出口（单次模式与常驻模式的共同门面，2026-11-30 起常驻优先）：
 * 注入缝（单测）走单次模式——RC_EL.ps 是既有替身夹具的命令出口、RC_EL.rusageSpawn 覆盖 worker 的
 * spawn（生命周期单测用）；生产（两者皆空）才起真实常驻进程。在册 worker 活着 → 走单次应答；没有且
 * 不在退避窗 → 先解析解释器（异步缓存）再按需起一个（起失败按原 error 返回，调用方分类 no-helper）；
 * 异常退出后的退避窗内回退单次模式（现拍数据不断流）。永不 reject。 */
async function rcRusageRead(pidLine) {
  if (RC_EL.ps) {   // 单测替身（既有 ps 夹具）：单次模式同一出口；生产为空才起真实常驻进程
    return rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_RUSAGE, pidLine], 4000);
  }
  const w = rcRusageWorkerState();
  if (rcRusageWorkerAlive()) {
    const r = await rcRusageWorkerAsk(w, pidLine);
    if (r.error) {
      w.failures++;
      w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures);
    } else {
      w.failures = 0;
      w.lastUsedAt = Date.now();
      rcRusageWorkerIdleArm(w);
    }
    return r;
  }
  if (Date.now() >= w.nextSpawnAt) {
    const cmd = await rcPythonCmd();
    const { child, spawnErr } = await rcRusageWorkerSpawn(cmd);
    if (child) {
      if (!rcRusageWorkerAlive()) {   // spawn 的异步 error 在首次 ask 前就到（ENOENT 等）：带原始 code 返回
        return { stdout: "", error: { code: w.lastErrCode || "helper-failed" } };
      }
      const r = await rcRusageWorkerAsk(w, pidLine);
      if (r.error) {
        w.failures++;
        w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures);
      } else {
        w.failures = 0;
        w.lastUsedAt = Date.now();
        rcRusageWorkerIdleArm(w);
      }
      return r;
    }
    if (spawnErr) return { stdout: "", error: spawnErr };   // 起不来（ENOENT 等）：调用方按原分类落 no-helper
  }
  /* 退避窗内：回退单次模式（每拍冷启动由调度器退避限频） */
  return rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_RUSAGE, pidLine], 4000);
}
/* 命令出口：单测优先走 RC_EL.ps 替身（与插件探针同一签名），生产走 03 分片的 rcSysIo（可被 _internals.rcSysCmd 覆盖） */
async function rcElRun(cmd, args, timeoutMs) {
  if (RC_EL.ps) return RC_EL.ps(cmd, args, timeoutMs);
  return rcSysIo().run(cmd, args, timeoutMs);
}
/* ps 的累计 CPU 时间：[[dd-]hh:]mm:ss[.cc]——分钟数不封顶（73:50.59），10ms 分辨率；解析不了回 null */
function rcParsePsCpuSec(v) {
  const m = /^(?:(\d+)-)?((?:\d+:)?\d+:\d+(?:\.\d+)?)$/.exec(String(v || "").trim());
  if (!m) return null;
  const parts = m[2].split(":");
  let sec = 0;
  for (let i = 0; i < parts.length; i++) sec = sec * 60 + Number(parts[i]);
  return isFinite(sec) ? sec + (m[1] ? Number(m[1]) * 86400 : 0) : null;
}
function rcBaseName(comm) {
  const c = String(comm || "").trim();
  return c.slice(Math.max(c.lastIndexOf("/"), c.lastIndexOf("\\")) + 1).slice(0, 40);
}
/* 进程树：根及其全部后代（按父进程号广度优先）；有界且对环 / 自指免疫 */
function rcTreeFromRows(rows, rootPid) {
  const kids = new Map();
  for (const row of rows.values()) {
    if (!kids.has(row.ppid)) kids.set(row.ppid, []);
    kids.get(row.ppid).push(row.pid);
  }
  const tree = new Set(), queue = [rootPid];
  for (let i = 0; i < queue.length && i < RC_TREE_MAX; i++) {
    const pid = queue[i];
    if (tree.has(pid)) continue;
    tree.add(pid);
    const ks = kids.get(pid);
    if (ks) for (let k = 0; k < ks.length; k++) if (!tree.has(ks[k])) queue.push(ks[k]);
  }
  return tree;
}
/* `ps -axo pid=,ppid=,rss=,cputime=,lstart=,comm=`：可执行名含空格（ZCode Helper (Renderer)），取前 4 列数字之后是
 * lstart，其余整体为 comm。lstart 用区域相关的 %c 格式、字段数与字段顺序随宿主语言变（英文「Sat Nov 28 23:46:43 2026」、
 * 中文「六 11月/28 23:46:43 2026」、12 小时制多一个 AM/PM），所以不按字段数、也不按英文月名切：以其中的「时刻」字段
 * （时:分:秒）为锚，时刻之后紧挨的年字段（可隔一个 AM/PM）一并并入；年写在日期里的布局到时刻为止。
 * 认不出时刻（横线 / 突变格式 / 不带 lstart 的旧格式行）→ ident 留空、整段当 comm。
 * lstart 是进程创建时刻——存活期间不变，作 PID 复用防护键（与 /proc 的 starttime、Electron 的 creationTime 同义）：
 * 同名进程在两次采样之间复用了同一 pid 时键不同，不拿旧进程的累计 CPU 当基线。 */
const RC_PS_TOKEN = /(\S+)(\s+|$)/g;                       // 逐字段推进（连同其后的空白）
const RC_PS_TIME = /^\d{1,2}:\d{2}:\d{2}$/;               // lstart 的时刻字段
const RC_PS_YEAR = /^(?:\D*(?:19|20)\d{2}\D*)$/;          // 独立四位年或带分隔符的年：2026 / 28/11/2026
const RC_PS_AMPM = /^[AP]\.?M\.?$/i;
function rcSplitPsLstart(rest) {
  const toks = [], ends = [];
  RC_PS_TOKEN.lastIndex = 0;
  let m;
  while (toks.length < 8 && (m = RC_PS_TOKEN.exec(rest)) !== null && m[0].length) { toks.push(m[1]); ends.push(RC_PS_TOKEN.lastIndex); }
  for (let k = 1; k < toks.length && k <= 4; k++) {
    if (!RC_PS_TIME.test(toks[k])) continue;
    let end = k;
    if (k + 1 < toks.length && RC_PS_YEAR.test(toks[k + 1])) end = k + 1;
    else if (k + 2 < toks.length && RC_PS_AMPM.test(toks[k + 1]) && RC_PS_YEAR.test(toks[k + 2])) end = k + 2;
    if (ends[end] < rest.length) return { ident: rest.slice(0, ends[end]).trim(), comm: rest.slice(ends[end]) };   // lstart 之后必须还有 comm
    break;
  }
  return { ident: "", comm: /^-(?:\s+|$)/.test(rest) ? rest.replace(/^-(?:\s+|$)/, "") : rest };   // 取不到创建时刻（横线）时横线不混进可执行名
}
function rcParsePsTree(out, rootPid) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    if (!line.trim()) continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), ppid = Number(m[2]), rssKB = Number(m[3]);
    if (!(pid > 0) || !isFinite(ppid) || !isFinite(rssKB)) continue;
    const split = rcSplitPsLstart(m[5]);
    rows.set(pid, { pid, ppid, rssKB: Math.max(0, rssKB), cpuSec: rcParsePsCpuSec(m[4]), name: rcBaseName(split.comm), ident: split.ident });
  }
  return { rows, tree: rcTreeFromRows(rows, rootPid) };
}
/* /proc/<pid>/stat：comm 之后的第 2 个字段是 ppid，第 20 个是 starttime（PID 复用防护键） */
function rcParseProcStatRow(txt) {
  const t = String(txt || "");
  const close = t.lastIndexOf(")");
  if (close < 0) return null;
  const head = /^\s*(\d+)\s+\(/.exec(t);
  const rest = t.slice(close + 1).trim().split(/\s+/);
  if (!head || rest.length < 20) return null;
  const pid = Number(head[1]), ppid = Number(rest[1]), ut = Number(rest[11]), st = Number(rest[12]);
  if (!(pid > 0) || !isFinite(ppid) || !isFinite(ut) || !isFinite(st)) return null;
  return { pid, ppid, rssKB: 0, cpuSec: (ut + st) / RC_LINUX_CLK_TCK, name: t.slice(head[0].length, close).slice(0, 40), ident: String(Number(rest[19])) };
}
/* 同拍共享：同组采集器并发启动时缓存还没落地，必须共享同一个在途探测（否则各起一个 ps）。
 * 快照里并入了 getAppMetrics 的同拍缓存（Electron 进程的精确累计 CPU / 工作集），缓存键必须跟着那份缓存走：
 * 同窗内 metricsGen 推进重取了新的 getAppMetrics 结果时，旧快照不能复用（否则 Δ 恒 0）。 */
function rcTreeProbe(now) {
  const platform = RC_EL.platform || process.platform;
  const gen = RC_EL.treeGen || 0;
  const at = now && typeof now.monoMs === "number" ? now.monoMs : rcClock().monoMs;
  const mc = RC_EL.metrics;
  const metricsAt = mc && typeof mc.at === "number" ? mc.at : -1;
  const metricsGen = mc ? (mc.gen === undefined ? -1 : mc.gen) : -1;
  const same = (x) => x && x.gen === gen && x.platform === platform && x.metricsAt === metricsAt && x.metricsGen === metricsGen;
  const cached = RC_EL.tree;
  if (same(cached) && typeof cached.at === "number" && (at - cached.at) <= RC_EL_WINDOW_MS) return Promise.resolve(cached);
  const pending = RC_EL.treePending;
  if (pending && same(pending) && pending.promise) return pending.promise;
  const entry = { gen, platform, metricsAt, metricsGen, promise: null };
  RC_EL.treeErr = null;
  /* 探测自身抛错不外溢（退回空快照 → 仅 Electron 自身进程），但把错误留痕给诊断，不静默吞掉 */
  entry.promise = rcTreeProbeRun(at, gen, platform, metricsAt, metricsGen)
    .catch((e) => { RC_EL.treeErr = String((e && e.message) || e).slice(0, 120); return { at, gen, platform, metricsAt, metricsGen, ok: false, source: "", tree: new Set(), electron: new Map(), rows: new Map() }; });
  RC_EL.treePending = entry;
  return entry.promise;
}
async function rcTreeProbeRun(at, gen, platform, metricsAt, metricsGen) {
  const snap = { at, gen, platform, metricsAt, metricsGen, ok: false, source: "", tree: new Set(), electron: new Map(), rows: new Map() };
  let rootPid = 0;
  try { rootPid = RC_EL.rootPid || process.pid; } catch (e) { rootPid = 0; }
  if (!(rootPid > 0)) { RC_EL.tree = snap; return snap; }
  /* Electron 自身进程：只读 getAppMetrics 的同拍缓存，不在非 sys 组的拍点触发新调用 */
  const mc = RC_EL.metrics;
  const list = mc && typeof mc.at === "number" && (at - mc.at) <= RC_EL_WINDOW_MS && Array.isArray(mc.list) ? mc.list : null;
  if (list) {
    for (const p of list) {
      if (!p || typeof p !== "object" || !(p.pid > 0)) continue;
      const ct = typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0 ? p.creationTime : 0;
      const cum = p.cpu && typeof p.cpu.cumulativeCPUUsage === "number" && isFinite(p.cpu.cumulativeCPUUsage) && p.cpu.cumulativeCPUUsage >= 0 ? p.cpu.cumulativeCPUUsage : null;
      const wsKB = p.memory && typeof p.memory.workingSetSize === "number" && isFinite(p.memory.workingSetSize) && p.memory.workingSetSize > 0 ? p.memory.workingSetSize : 0;
      snap.electron.set(p.pid, { key: p.pid + ":" + ct, creationTime: ct || null, cum, wsKB,
        type: typeof p.type === "string" && p.type ? p.type : "Unknown",
        service: (typeof p.serviceName === "string" && p.serviceName) || (typeof p.name === "string" && p.name) || null });
    }
  }
  if (RC_EL.treeProbe) {
    /* 单测替身只替换「系统进程表」这一半；Electron 自身进程的合并与退回路径照常走 */
    try {
      const o = await RC_EL.treeProbe({ monoMs: at, wallMs: Date.now() });
      if (o && o.rows && o.tree && o.rows.size) { snap.rows = o.rows; snap.tree = o.tree; snap.ok = true; snap.source = o.source || "override"; }
    } catch (e) { }
  } else if (platform === "darwin") {
    const res = await rcElRun("ps", RC_PS_TREE_ARGS, 4000);
    if (!res.error) {
      const parsed = rcParsePsTree(res.stdout, rootPid);
      if (parsed.rows.size) { snap.rows = parsed.rows; snap.tree = parsed.tree; snap.ok = true; snap.source = "ps"; }
    }
  } else if (platform === "linux") {
    const F = rcFs();
    let names = [];
    try { names = await F.readdir("/proc"); } catch (e) { names = []; }
    const all = new Map();
    for (let i = 0; i < names.length && all.size < RC_TREE_MAX; i++) {
      if (!/^\d+$/.test(String(names[i]))) continue;
      let txt = null;
      try { txt = await F.readFile("/proc/" + names[i] + "/stat", "utf8"); } catch (e) { txt = null; }
      const row = txt ? rcParseProcStatRow(txt) : null;
      if (row) all.set(row.pid, row);
    }
    if (all.size) {
      snap.tree = rcTreeFromRows(all, rootPid);
      for (const pid of snap.tree) {
        const row = all.get(pid);
        let rssKB = null;
        try { rssKB = rcPlugParseStatusRss(await F.readFile("/proc/" + pid + "/status", "utf8")); } catch (e) { rssKB = null; }
        row.rssKB = rssKB === null ? 0 : rssKB;
        snap.rows.set(pid, row);
      }
      snap.ok = true; snap.source = "procfs";
    }
  } else {
    snap.source = "unsupported";
  }
  /* 合并 Electron 自身进程：不在进程表里的补一行；在的用 Electron 的精确累计 CPU / 工作集覆盖 */
  for (const [pid, e] of snap.electron) {
    snap.tree.add(pid);
    const row = snap.rows.get(pid) || { pid, ppid: rootPid, rssKB: 0, cpuSec: null, name: "", ident: "" };
    if (e.cum !== null) row.cpuSec = e.cum;
    if (e.wsKB > 0) row.rssKB = e.wsKB;
    row.name = row.name || e.service || e.type || "";
    row.electron = true;
    snap.rows.set(pid, row);
  }
  RC_EL.tree = snap;
  return snap;
}
/* 逐进程差分基线：Electron 进程键 = pid:creationTime，其余 = pid:可执行名 / starttime；只收树成员 */
function rcTreeCpuBase(snap) {
  const base = new Map();
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || typeof row.cpuSec !== "number") continue;
    const e = snap.electron.get(pid);
    const key = e ? e.key : pid + ":" + (row.ident || row.name);
    base.set(key, { pid, cpuSec: row.cpuSec, electron: !!e });
  }
  return base;
}
/* 逐进程差分：新键不计（本拍只建基线）、计数倒退视为新进程不计；返回 ΣΔ秒与每 pid 的归一化 CPU% */
function rcTreeCpuDelta(prevBase, curBase, monoMs, cores) {
  let totalSec = 0, counted = 0;
  const perPid = new Map();
  const dtSec = monoMs / 1000, n = cores || 1;
  for (const [key, cur] of curBase) {
    const before = prevBase ? prevBase.get(key) : null;
    if (!before) continue;
    const d = cur.cpuSec - before.cpuSec;
    if (!(d >= 0)) continue;   // 倒退：同一键下换了进程，本拍不计、下拍从新基线起
    totalSec += d;
    counted++;
    perPid.set(cur.pid, dtSec > 0 ? r2(d / (dtSec * n) * 100) : null);
  }
  return { totalSec, counted, perPid };
}
function rcTreeCoverage(snap) { return snap.ok ? "process-tree" : "electron-processes-only"; }
function rcTreeSource(snap) {
  if (!snap.ok) return "getAppMetrics";
  return snap.source === "procfs" ? "getAppMetrics+procfs" : "getAppMetrics+ps";
}
/* 磁盘 I/O 助手的解释器：注入缝 → config.json 的 python_path（与主桥 readCfg 同一条缺省规则：win32=python，其它=python3）。
 * 读配置走 fs.promises（2026-11-30 零同步 FS）：解析结果仍缓存在 RC_EL.pythonCmd，只在首次（或上次未缓存出
 * 默认值）读一次，在途去重防并发双读；config.json 不存在/损坏时按平台默认值缓存，语义与同步版逐字一致。 */
async function rcPythonCmd() {
  if (typeof RC_EL.python === "string" && RC_EL.python) return RC_EL.python;
  if (typeof RC_EL.pythonCmd === "string" && RC_EL.pythonCmd) return RC_EL.pythonCmd;
  if (RC_EL.pythonCmdPending) return RC_EL.pythonCmdPending;
  RC_EL.pythonCmdPending = (async () => {
    let cmd = "";
    try {
      const here = typeof RC_EL.here === "string" && RC_EL.here ? RC_EL.here : __dirname;
      const cfg = JSON.parse(await fsp.readFile(require("path").join(here, "config.json"), "utf8"));
      if (cfg && typeof cfg.python_path === "string" && cfg.python_path.trim()) cmd = cfg.python_path.trim();
    } catch (e) { cmd = ""; }
    if (!cmd) cmd = (RC_EL.platform || process.platform) === "win32" ? "python" : "python3";
    RC_EL.pythonCmd = cmd;
    RC_EL.pythonCmdPending = null;
    return cmd;
  })();
  return RC_EL.pythonCmdPending;
}
/* nettop -P -L 1 -x -J bytes_in,bytes_out：表头 `,bytes_in,bytes_out,`，每行 `名.pid,收,发,`（累计值）；没有表头回 null */
function rcParseNettop(out) {
  const lines = String(out || "").split("\n");
  if (!lines.some((l) => /^,bytes_in,bytes_out,?\s*$/.test(l.trim()))) return null;
  const rows = new Map();
  for (const line of lines) {
    const m = /^(.+)\.(\d+),(\d+),(\d+),?\s*$/.exec(line.trim());
    if (!m) continue;
    const pid = Number(m[2]);
    if (pid > 0) rows.set(pid, { rx: Number(m[3]), tx: Number(m[4]) });
  }
  return rows;
}
/* 助手输出：每行「pid 读字节 写字节」 */
function rcParseRusage(out) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (m && Number(m[1]) > 0) rows.set(Number(m[1]), { read: Number(m[2]), write: Number(m[3]) });
  }
  return rows;
}
/* Windows 助手输出：每行「pid 创建时刻(epoch ms) 内核100ns 用户100ns 工作集字节 PrivateUsage字节
 * 读传输 写传输」共 8 列；列数不对 / 非 / 负数的行整行跳过（畸形输出按行丢弃，有效行照常采——
 * 与 rcPlugParsePs 的按行宽容一致；整份输出无有效行由调用方按 parse-failed 处理）。
 * 内核+用户 100ns 在此合成秒（÷1e7，浮点一次到位），CPU 差分直接用秒、不再有 CLK_TCK 换算。 */
function rcParseWinProbe(out) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length !== 8) continue;
    const pid = Number(t[0]);
    if (!(pid > 0)) continue;
    let ok = true;
    const n = [];
    for (let i = 1; i < 8; i++) { const v = Number(t[i]); if (!isFinite(v) || v < 0) { ok = false; break; } n.push(v); }
    if (!ok) continue;
    rows.set(pid, { bornMs: n[0], cpuSec: (n[1] + n[2]) / 1e7, wsBytes: n[3], privBytes: n[4], ioRead: n[5], ioWrite: n[6] });
  }
  return rows;
}
/* ioreg -r -c AGXDeviceUserClient：每个 GPU 上下文一个节点，IOUserClientCreator 带创建者 pid、AppUsage 里各 API 的
 * accumulatedGPUTime（纳秒）求和为该进程累计 GPU 时间。一个创建者都没有（没有输出 / 没有 GPU）回 null。 */
function rcParseGpuUsage(out) {
  const text = String(out || "");
  const starts = [];
  const re = /^[ \|]*\+-o /gm;
  let m;
  while ((m = re.exec(text)) !== null) starts.push(m.index);
  if (!starts.length) return null;
  const perPid = new Map();
  let creators = 0;   // 有创建者但没有累计时间的上下文不算「没有 GPU」：那种情况占比是 0，不是 unavailable
  for (let i = 0; i < starts.length; i++) {
    const chunk = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : undefined);
    const c = /"IOUserClientCreator" = "pid (\d+),/.exec(chunk);
    if (!c) continue;
    creators++;
    let sum = 0;
    const tr = /"accumulatedGPUTime"=(\d+)/g;
    let t;
    while ((t = tr.exec(chunk)) !== null) sum += Number(t[1]);
    if (sum > 0) perPid.set(Number(c[1]), (perPid.get(Number(c[1])) || 0) + sum);
  }
  return creators ? perPid : null;
}
/* 逐 pid 计数器差分：只结算前后两拍都在的 pid；任一计数倒退的 pid 本拍不计（换进程），其余照常 */
function rcPidCountersDiff(prev, cur, keys) {
  const out = { deltas: new Map() };
  let sum = {};
  for (const k of keys) sum[k] = 0;
  for (const [pid, c] of cur) {
    const p = prev ? prev.get(pid) : null;
    if (!p) continue;
    let ok = true;
    const d = {};
    for (const k of keys) { d[k] = c[k] - p[k]; if (!(d[k] >= 0)) ok = false; }
    if (!ok) continue;
    for (const k of keys) { sum[k] += d[k]; }
    out.deltas.set(pid, d);
  }
  out.sum = sum;
  return out;
}

/* ---------- Electron 采集器 ---------- */
async function rcSampleCpuElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "percent", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  /* 同一测量窗被重入复用（refreshNow/applyConfig 挤进 2s 同拍窗，review m-5）：getAppMetrics 未重开
     测量窗，ΣΔ恒 0——本拍回 loading 并仍推进基线，等下一个真实窗，绝不报 0% 冒充实测。 */
  const mAt = RC_EL.metrics && typeof RC_EL.metrics.at === "number" ? RC_EL.metrics.at : -1;
  const reusedWin = ctx.state.lastMetricsAt === mAt;
  ctx.state.lastMetricsAt = mAt;
  const snap = await rcTreeProbe(ctx.now);
  const cores = os.cpus().length || 1;
  const base = rcTreeCpuBase(snap);
  const prev = ctx.state.base;
  ctx.state.base = { clock: ctx.now, base };
  const values = { procs: snap.tree.size, electronProcs: snap.electron.size, treeProcs: Math.max(0, snap.tree.size - snap.electron.size), evP95Ms: null, evMaxMs: null, counted: 0 };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d || reusedWin) {
    const ev = rcEvReadMs();
    values.evP95Ms = ev.p95; values.evMaxMs = ev.max;
    return { state: "loading", unit: "percent", values, coverage: rcTreeCoverage(snap), reason: reusedWin && prev && d ? "metrics-window-reuse" : undefined };
  }
  const diff = rcTreeCpuDelta(prev.base, base, d, cores);
  const ev = rcEvReadMs();
  values.evP95Ms = ev.p95; values.evMaxMs = ev.max; values.counted = diff.counted;
  if (!diff.counted) return { state: "loading", unit: "percent", values, coverage: rcTreeCoverage(snap) };   // 没有任何进程有基线（全是新进程）：不报 0%
  const dtSec = d / 1000;
  const pct = dtSec > 0 ? diff.totalSec / (dtSec * cores) * 100 : null;   // 已按核数归一，绝不二次除核
  return { state: "ok", unit: "percent", value: pct === null ? null : r2(Math.max(0, pct)), values,
    coverage: rcTreeCoverage(snap), source: rcTreeSource(snap) };
}
async function rcSampleMemoryElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "bytes", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  let workingSet = 0, privateBytes = null, procs = 0;
  for (const p of metrics) {
    if (!p || typeof p !== "object" || !p.memory || typeof p.memory !== "object") continue;
    const ws = p.memory.workingSetSize;
    if (typeof ws === "number" && isFinite(ws) && ws > 0) { workingSet += ws * 1024; procs++; }   // KB → 字节
    const pb = p.memory.privateBytes;
    if (typeof pb === "number" && isFinite(pb) && pb > 0) privateBytes = (privateBytes || 0) + pb * 1024;   // 仅 Windows
  }
  /* ZCode 进程树的其余进程：常驻内存（ps rss / /proc VmRSS），工作集与 RSS 混合求和，共享内存可能重复计数 */
  const snap = await rcTreeProbe(ctx.now);
  let treeProcs = 0;
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || snap.electron.has(pid)) continue;
    if (typeof row.rssKB === "number" && isFinite(row.rssKB) && row.rssKB > 0) { workingSet += row.rssKB * 1024; procs++; treeProcs++; }
  }
  /* quality partial：工作集（Electron）与 RSS（进程表）混合求和，共享内存可能重复计数（与其它进程树样本同一口径） */
  return { state: "ok", quality: "partial", unit: "bytes", value: workingSet, values: { workingSet, privateBytes, procs, electronProcs: snap.electron.size, treeProcs },
    coverage: rcTreeCoverage(snap) === "process-tree" ? "process-tree" : "electron-processes-only", source: rcTreeSource(snap) };
}
async function rcSampleProcessesElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "count", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  const base = rcTreeCpuBase(snap);
  const prev = ctx.state.base;
  ctx.state.base = { at: snap.at, clock: ctx.now, base };
  const mono = prev && prev.at !== snap.at ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  const perPid = mono ? rcTreeCpuDelta(prev.base, base, mono, os.cpus().length || 1).perPid : new Map();
  const rows = [], seen = new Set();
  for (const p of metrics) {
    if (!p || typeof p !== "object" || !(p.pid > 0)) continue;
    seen.add(p.pid);
    rows.push({
      type: typeof p.type === "string" && p.type ? p.type : "Unknown",
      service: (typeof p.serviceName === "string" && p.serviceName) || (typeof p.name === "string" && p.name) || null,
      pid: p.pid,
      cpu: perPid.has(p.pid) ? perPid.get(p.pid) : null,   /* 与进程树其余行同一口径：本拍窗口差分的归一化 CPU%（没有新窗口时为 null，不拿 percentCPUUsage 混口径） */
      rss: p.memory && typeof p.memory.workingSetSize === "number" && isFinite(p.memory.workingSetSize) ? p.memory.workingSetSize * 1024 : null,
      ageSec: typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0 ? Math.max(0, Math.round((ctx.now.wallMs - p.creationTime) / 1000)) : null,
    });
  }
  /* ZCode 进程树的其余进程（Agent / MCP / 任务进程）：可执行名基名；全表 CPU 同为本拍窗口差分的归一化百分比 */
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || seen.has(pid)) continue;
    rows.push({ type: "Process", service: row.name || null, pid, cpu: perPid.has(pid) ? perPid.get(pid) : null,
      rss: typeof row.rssKB === "number" && isFinite(row.rssKB) && row.rssKB > 0 ? Math.round(row.rssKB * 1024) : null, ageSec: null });
  }
  rows.sort((a, b) => (b.cpu || 0) - (a.cpu || 0));
  const truncated = rows.length > RC_MAX_ROWS;
  const out = { state: "ok", unit: "count", value: rows.length, coverage: rcTreeCoverage(snap), source: rcTreeSource(snap) };
  if (ctx.details) { out.detail = { list: truncated ? rows.slice(0, RC_MAX_ROWS) : rows }; if (truncated) out.detail.truncated = true; }
  return out;
}
async function rcSampleUptimeElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "seconds", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  let browser = null;
  for (const p of metrics) {
    if (p && typeof p === "object" && p.type === "Browser" && typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0) { browser = p; break; }
  }
  if (!browser) return { state: "unavailable", unit: "seconds", reason: "no-browser-process" };
  return { state: "ok", unit: "seconds", value: Math.max(0, Math.round((ctx.now.wallMs - browser.creationTime) / 1000)),
    values: { startedAt: browser.creationTime }, source: "getAppMetrics" };
}
/* ---------- 受控目录扫描：异步、白名单根、父子去重、
 * lstat 不跟符号链接、hardlink (dev,ino) 去重、条目/深度/时限/并发上限、可取消、权限错误标 partial；
 * 输出逻辑字节，不与 statfs 使用量相加。绝不读任何文件内容（只 lstat/stat 取大小）。 */
async function rcScanDirs(roots, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const F = o.fs || rcFs();
  const maxEntries = typeof o.maxEntries === "number" && o.maxEntries > 0 ? o.maxEntries : RC_DIR_MAX_ENTRIES;
  const maxDepth = typeof o.maxDepth === "number" && o.maxDepth > 0 ? o.maxDepth : RC_DIR_MAX_DEPTH;
  const concurrency = Math.max(1, Math.min(8, o.concurrency || RC_DIR_CONCURRENCY));
  const timeoutMs = typeof o.timeoutMs === "number" && o.timeoutMs > 0 ? o.timeoutMs
    : (typeof RC_EL.scanTimeoutMs === "number" && RC_EL.scanTimeoutMs > 0 ? RC_EL.scanTimeoutMs : RC_DIR_TIMEOUT_MS);
  const signal = o.signal || null;
  const exclude = o.exclude && typeof o.exclude.has === "function" ? o.exclude : null;
  const startMono = o.now && typeof o.now.monoMs === "number" ? o.now.monoMs : rcClock().monoMs;
  const deadline = startMono + timeoutMs;
  const out = { total: 0, scanned: 0, partial: false, dirs: [] };
  if (!Array.isArray(roots) || !roots.length) return out;
  /* 根解析：lstat 不跟符号链接（符号链接根不计）；ENOENT 根跳过，其它错误标 partial */
  const resolved = [];
  for (const r of roots) {
    if (!r || typeof r.path !== "string" || !r.path || !r.id) continue;
    let st = null, errCode = "";
    try { st = await F.lstat(r.path); } catch (e) { errCode = (e && e.code) || ""; }
    if (!st) { if (errCode && errCode !== "ENOENT") out.partial = true; continue; }
    const isDir = typeof st.isDirectory === "function" ? st.isDirectory() : false;
    const isFile = typeof st.isFile === "function" ? st.isFile() : false;
    if (!isDir && !isFile) { out.partial = true; continue; }
    resolved.push({
      id: String(r.id), label: typeof r.label === "string" && r.label ? r.label : String(r.id), path: r.path, isFile,
      noDedup: r.noDedup === true,
      size: isFile && typeof st.size === "number" && st.size > 0 ? st.size : 0,
      dev: typeof st.dev === "number" ? st.dev : 0, ino: typeof st.ino === "number" ? st.ino : 0,
    });
  }
  /* 父子去重：短路径（祖先）优先保留，后代与重复路径剔除；noDedup 根（调用方已用 exclude
   * 保证祖先扫描不重复计，如插件备份子目录单列角色行）不参与后代剔除 */
  resolved.sort((a, b) => a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  const kept = [];
  for (const r of resolved) {
    if (kept.some((u) => u.path === r.path)) continue;
    if (!r.noDedup && kept.some((u) => r.path.length > u.path.length && r.path.indexOf(u.path) === 0
      && (r.path.charAt(u.path.length) === "/" || r.path.charAt(u.path.length) === "\\"))) continue;
    kept.push(r);
  }
  const roles = new Map();
  const roleOf = (id, label) => {
    let e = roles.get(id);
    if (!e) { e = { id, label, bytes: 0, bad: false }; roles.set(id, e); }
    return e;
  };
  const seenIno = new Set();
  let entries = 0;
  let stop = "";   // "" | "entries" | "deadline" | "aborted"
  const capped = () => stop !== "";
  /* 文件身份键（hardlink 只计一次）：Stats.ino 是 Number。NTFS 的文件引用号常超过 2^53，Number 存不下精确值，
   * 同批新建的相邻文件取整后会落到同一个键，被当成硬链接并掉——Windows 实测三个新文件里两个共用一个键，
   * 目录字节数少算。ino 不是安全整数时改用 bigint stat 取精确身份；取不到就宁可不去做重（硬链接多算
   * 也好过把不同文件并掉）。POSIX 上 ino 通常远小于 2^53，键与原先逐字节相同。 */
  const fileKey = async (st, p) => {
    if (!st.ino) return "";
    if (Number.isSafeInteger(st.ino)) return (st.dev || 0) + ":" + st.ino;
    try {
      const b = p ? await F.lstat(p, { bigint: true }) : null;
      if (b && typeof b.ino === "bigint") return b.dev + ":" + b.ino;
    } catch (e) { /* 精确身份取不到：不做去重 */ }
    return "";
  };
  const addFile = async (role, st, p) => {
    const key = await fileKey(st, p);
    if (key) { if (seenIno.has(key)) return; seenIno.add(key); }   // hardlink 只计一次
    if (typeof st.size === "number" && st.size > 0) { role.bytes += st.size; out.total += st.size; }
  };
  for (const r of kept) {   // 文件根：直接计大小
    if (!r.isFile) continue;
    entries++;
    if (entries > maxEntries) { stop = "entries"; break; }
    await addFile(roleOf(r.id, r.label), { size: r.size, dev: r.dev, ino: r.ino }, r.path);
  }
  const queue = [];
  for (const r of kept) if (!r.isFile) queue.push({ path: r.path, id: r.id, label: r.label, depth: 0 });
  const scanOne = async (task) => {
    const role = roleOf(task.id, task.label);
    let dirents = null, errCode = "";
    try { dirents = await F.readdir(task.path, { withFileTypes: true }); } catch (e) { errCode = (e && e.code) || ""; }
    if (!dirents) {
      if (errCode !== "ENOENT") { role.bad = true; out.partial = true; }   // EACCES/EPERM：该子树标 partial 继续
      return;
    }
    for (const d of dirents) {
      if (capped()) return;
      if (signal && signal.aborted) { stop = "aborted"; return; }
      const name = d && typeof d.name === "string" ? d.name : "";
      if (!name || name === "." || name === "..") continue;
      const full = rcPathJoin(task.path, name);
      if (exclude && exclude.has(full)) continue;
      if (typeof d.isSymbolicLink === "function" && d.isSymbolicLink()) { entries++; continue; }   // 符号链接/Junction：不计不递归
      if (typeof d.isDirectory === "function" && d.isDirectory()) {
        entries++;
        if (task.depth + 1 > maxDepth) { role.bad = true; out.partial = true; continue; }
        if (entries > maxEntries) { stop = "entries"; return; }
        queue.push({ path: full, id: task.id, label: task.label, depth: task.depth + 1 });
        continue;
      }
      entries++;
      if (entries > maxEntries) { stop = "entries"; return; }
      let st = null;
      try { st = await F.lstat(full); } catch (e) { role.bad = true; out.partial = true; continue; }
      if (st && typeof st.isDirectory === "function" && st.isDirectory()) {
        if (task.depth + 1 > maxDepth) { role.bad = true; out.partial = true; continue; }
        queue.push({ path: full, id: task.id, label: task.label, depth: task.depth + 1 });
        continue;
      }
      await addFile(role, st || {}, full);
    }
  };
  while (queue.length && !capped()) {
    if (signal && signal.aborted) { stop = "aborted"; break; }
    if (rcClock().monoMs > deadline) { stop = "deadline"; break; }
    const batch = queue.splice(0, concurrency);   // 并发 ≤ N，异步不阻塞主线程、不递归同步调用
    await Promise.all(batch.map(scanOne));
  }
  if (capped()) out.partial = true;
  out.scanned = entries;
  out.dirs = Array.from(roles.values()).map((e) => ({ id: e.id, label: e.label, bytes: e.bytes, quality: e.bad ? "partial" : "ok" }));
  return out;
}
async function rcSampleStorageElectron(ctx) {
  const app = rcElectronApp();
  if (!app) return { state: "unavailable", unit: "bytes", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  const getPath = (name) => { try { const p = app.getPath(name); return typeof p === "string" ? p : ""; } catch (e) { return ""; } };
  let missing = false;
  const roles = [];
  const add = (id, label, p) => { if (p) roles.push({ id, label, path: p }); else missing = true; };
  add("logs", "日志 / Logs", getPath("logs"));
  add("cache", "缓存 / Cache", getPath("cache"));
  add("temp", "临时文件 / Temp", getPath("temp"));
  add("crashDumps", "崩溃转储 / Crash dumps", getPath("crashDumps"));
  const ud = getPath("userData");
  for (const name of RC_USER_SUBDIRS) {
    if (!ud) { missing = true; continue; }
    roles.push({ id: "userData-" + name, label: RC_USER_LABELS[name] || name, path: rcPathJoin(ud, name) });
  }
  const res = await rcScanDirs(roles, { fs: RC_EL.scanFs || undefined, signal: ctx.signal });   // 代际/超时中止（review m-6）
  return { state: "ok", quality: "partial", unit: "bytes", value: res.total,
    values: { scanned: res.scanned, partial: res.partial || missing },
    coverage: "whitelisted-dirs", source: "getAppMetrics+fs",
    detail: ctx.details ? { dirs: res.dirs } : undefined };
}
/* ---------- 插件范围采集器 ---------- */
async function rcSampleCpuPlugin(ctx) {
  const probe = await rcPluginProbe(ctx.now);
  if (probe.failed) return { state: "error", reason: probe.helperReason || "ps-failed" };
  if (probe.helperState === "no-helper") return { state: "unavailable", unit: "percent", reason: "no-helper", retryMs: RC_RETRY_HELPER };
  const values = { procs: probe.procs.size };
  if (probe.platform === "linux") {
    const cur = new Map();
    for (const [pid, raw] of probe.procs) if (raw && typeof raw.ticks === "number") cur.set(pid, raw.ticks);
    values.procs = cur.size;
    const prev = ctx.state.base;
    ctx.state.base = { clock: ctx.now, ticks: cur };
    const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
    if (!prev || !d) return { state: "loading", unit: "percent", values };
    const dtSec = d / 1000;
    let total = 0;
    const perPid = new Map();
    for (const [pid, ticks] of cur) {
      const before = prev.ticks.get(pid);
      if (typeof before !== "number" || ticks < before) continue;   // 新子进程 / 计数回退：本拍不计
      const pct = dtSec > 0 ? (ticks - before) / RC_LINUX_CLK_TCK / dtSec * 100 : 0;
      if (pct >= 0) { perPid.set(pid, r2(pct)); total += pct; }
    }
    return { state: "ok", quality: "partial", unit: "percent", value: r2(Math.max(0, total)), values,
      coverage: "attributable-processes", source: "procfs",
      detail: ctx.details ? { list: rcPlugRows(probe, perPid) } : undefined };
  }
  if (probe.platform === "win32") {
    /* GetProcessTimes 内核+用户 100ns 已在解析时合成秒：单核百分比（÷实际间隔，不按逻辑核数归一化，
     * 与 Linux 同口径）；首拍 / 时钟回拨 / 睡眠唤醒回 loading，单 pid 计数倒退只跳过该 pid。 */
    const cur = new Map();
    for (const [pid, raw] of probe.procs) if (raw && typeof raw.cpuSec === "number") cur.set(pid, raw.cpuSec);
    values.procs = cur.size;
    const prev = ctx.state.base;
    ctx.state.base = { clock: ctx.now, sec: cur };
    const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
    if (!prev || !d) return { state: "loading", unit: "percent", values };
    const dtSec = d / 1000;
    let total = 0;
    const perPid = new Map();
    for (const [pid, sec] of cur) {
      const before = prev.sec.get(pid);
      if (typeof before !== "number" || sec < before) continue;   // 新子进程 / 计数回退：本拍不计
      const pct = dtSec > 0 ? (sec - before) / dtSec * 100 : 0;
      if (pct >= 0) { perPid.set(pid, r2(pct)); total += pct; }
    }
    return { state: "ok", quality: "partial", unit: "percent", value: r2(Math.max(0, total)), values,
      coverage: "attributable-processes", source: "winapi",
      detail: ctx.details ? { list: rcPlugRows(probe, perPid) } : undefined };
  }
  let total = 0;
  for (const [, raw] of probe.procs) if (raw && typeof raw.pcpu === "number") total += Math.max(0, raw.pcpu);
  return { state: "ok", quality: "partial", unit: "percent", value: r2(total), values,
    coverage: "attributable-processes", source: "ps",
    detail: ctx.details ? { list: rcPlugRows(probe, null) } : undefined };
}
async function rcSampleMemoryPlugin(ctx) {
  const probe = await rcPluginProbe(ctx.now);
  if (probe.failed) return { state: "error", reason: probe.helperReason || "ps-failed" };
  if (probe.helperState === "no-helper") return { state: "unavailable", unit: "bytes", reason: "no-helper", retryMs: RC_RETRY_HELPER };
  let total = 0, procs = 0, priv = null;
  for (const [, raw] of probe.procs) {
    if (raw && typeof raw.rssKB === "number") { total += raw.rssKB * 1024; procs++; }   // macOS / Linux：RSS
    else if (raw && typeof raw.wsBytes === "number" && raw.wsBytes > 0) {   // Windows：工作集；PrivateUsage 汇入 values
      total += raw.wsBytes; procs++;
      priv = (priv || 0) + (raw.privBytes > 0 ? raw.privBytes : 0);
    }
  }
  const values = { procs };
  if (priv !== null) values.privateBytes = priv;   // 与 memory:electron 同形（values.privateBytes 仅 Windows）
  return { state: "ok", quality: "partial", unit: "bytes", value: total, values,
    coverage: "attributable-processes", source: probe.platform === "linux" ? "procfs" : probe.platform === "win32" ? "winapi" : "ps" };
}
async function rcSampleProcessesPlugin(ctx) {
  /* 三平台同源：中继登记 + process.kill(pid,0) 存活校验即可计数，Windows 无需助手。 */
  const kids = rcPluginKids();
  return { state: "ok", quality: "partial", unit: "count", value: kids.length,
    coverage: "attributable-processes", source: "rcRelay" };
}
async function rcSampleUptimePlugin(ctx) {
  const relay = rcRelay();
  if (typeof relay.startedAt !== "number" || !(relay.startedAt > 0)) relay.startedAt = Date.now();
  return { state: "ok", unit: "seconds", value: Math.max(0, Math.round((ctx.now.wallMs - relay.startedAt) / 1000)),
    values: { startedAt: relay.startedAt }, source: "rcRelay" };
}
/* 插件缓存目录定位（plugin-storage 同级简化：env 覆盖 → HOME/.zcode，config storageKey 细级覆盖不追） */
function rcPluginCacheDir() {
  if (typeof RC_EL.pluginCache === "string") return RC_EL.pluginCache;
  let base = "";
  try {
    const env = process.env || {};
    base = typeof env.ZCODE_STORAGE_DIR === "string" && env.ZCODE_STORAGE_DIR ? env.ZCODE_STORAGE_DIR : rcPathJoin(os.homedir(), ".zcode");
  } catch (e) { return ""; }
  return base ? rcPathJoin(base, "cli", "plugins") : "";
}
/* 宿主用量库路径：宿主（inject-main）经 opts.hostDbFile 给出与统计链同源的解析结果（resolveHostDbDir 的四层
 * 宿主会话库镜像，tests/inject-db-dir.test.cjs 锁定）时直接用——这里不 import zusage，也不再抄第四份解析。
 * 独立运行（单测 / 其它嵌入方）没有这一来源，才走内置的 env → HOME 两级镜像，语义与 zusage.resolve_db_path
 * 第 1 级一致（2026-11-30 审查：此前「按键序取先」且不认 ~/ 与相对路径）：双别名按 env 键序取后，后到的是空值
 * 就弃用整个 env 来源；只采纳 ~ 展开（~/）与绝对路径，相对路径回落 HOME 默认库。取不到返回空串（该行不列） */
function rcHostDbPath() {
  const injected = RC_EL.hostDbFile;
  if (typeof injected === "function") {
    try { const v = injected(); if (typeof v === "string" && v) return v; } catch (e) { }
  }
  const env = process.env || {};
  let picked = "";
  for (const k of Object.keys(env)) {
    if (k === "ZCODE_SESSION_DB_PATH" || k === "ZCODE_SESSION_DB") picked = String(env[k] == null ? "" : env[k]).trim();
  }
  let home = "";
  try { home = os.homedir(); } catch (e) { home = ""; }
  if (picked) {
    let cand = "";
    if (picked.startsWith("~/")) cand = home ? rcPathJoin(home, picked.slice(2)) : "";
    else if (picked.startsWith("/") || /^[a-z]:[\\/]/i.test(picked) || picked.startsWith("\\\\")) cand = picked;
    if (cand) return cand;
  }
  return home ? rcPathJoin(home, ".zcode", "cli", "db", "db.sqlite") : "";
}
async function rcSampleStoragePlugin(ctx) {
  const here = typeof RC_EL.here === "string" && RC_EL.here ? RC_EL.here : __dirname;
  let partial = false;
  const roots = [{ id: "runtime", label: "运行目录 / Runtime", path: here }];
  const exclude = new Set();
  /* 备份/临时文件（.pre-*、.tmp-*）归 backups 角色行：先列顶层把它们抠出 runtime 扫描（父子去重生效） */
  let topNames = null;
  try { topNames = await rcFs().readdir(here, { withFileTypes: true }); } catch (e) { topNames = null; }
  if (topNames) {
    for (const d of topNames) {
      const name = d && typeof d.name === "string" ? d.name : "";
      if (/^(\.pre-|\.tmp-)/.test(name)) {
        const full = rcPathJoin(here, name);
        exclude.add(full);
        roots.push({ id: "backups", label: "备份 / Backups", path: full, noDedup: true });   // 祖先 runtime 已排除该路径
      }
    }
  } else { partial = true; }
  const cacheDir = rcPluginCacheDir();
  if (cacheDir) {
    let st = null;
    try { st = await rcFs().lstat(cacheDir); } catch (e) { st = null; }
    if (st && typeof st.isDirectory === "function" && st.isDirectory()) roots.push({ id: "pluginCache", label: "插件缓存 / Plugin cache", path: cacheDir });
    else partial = true;   // 定位到路径但目录不存在/不可读 → 跳过并标 partial
  } else { partial = true; }
  const res = await rcScanDirs(roots, { fs: RC_EL.scanFs || undefined, exclude, signal: ctx.signal });   // 代际/超时中止（review m-6）
  partial = partial || res.partial;
  const dirs = res.dirs.slice();
  /* 宿主用量库：插件只读使用、非插件所有——只 stat 三个文件大小单列 shared 行，绝不扫描、绝不读内容
   * （quota-secrets.json 等运行目录文件同样只取大小，不读内容）。 */
  const dbPath = rcHostDbPath();
  if (dbPath) {
    let dbBytes = 0, dbSeen = false, dbBad = false;
    for (const suffix of ["", "-wal", "-shm"]) {
      let st = null;
      try { st = await rcFs().stat(dbPath + suffix); } catch (e) { st = null; if (e && e.code && e.code !== "ENOENT") dbBad = true; }
      if (st && typeof st.size === "number" && st.size > 0) { dbBytes += st.size; dbSeen = true; }
    }
    dirs.push({ id: "hostDb", label: "宿主用量库 / Host usage DB", bytes: dbBytes, quality: dbBad ? "partial" : "ok", shared: true });
    if (dbSeen) res.total += dbBytes;
  }
  return { state: "ok", unit: "bytes", value: res.total, values: { scanned: res.scanned, partial }, source: "fs",
    detail: ctx.details ? { dirs } : undefined };
}
async function rcSampleNetworkPlugin(ctx) {
  const relay = rcRelay();
  const prev = ctx.state.prev;
  const cur = { tx: relay.txBytes, rx: relay.rxBytes };
  ctx.state.prev = { clock: ctx.now, tx: cur.tx, rx: cur.rx };   // 基线一律重建
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values: { rxTotal: cur.rx, txTotal: cur.tx } };
  const dtSec = d / 1000;
  const rx = cur.rx - prev.rx, tx = cur.tx - prev.tx;
  if (rx < 0 || tx < 0) return { state: "loading", unit: "bytes/s",   // 计数回退：与 rcSysRateDiff 同款，本拍回 loading 不记 0（review m-1）
    values: { rxTotal: cur.rx, txTotal: cur.tx } };
  return { state: "ok", quality: "partial", unit: "bytes/s",
    values: { rx: Math.round(rx / dtSec), tx: Math.round(tx / dtSec),
      rxTotal: cur.rx, txTotal: cur.tx },
    coverage: "owned-request-layer", source: "owned-requests" };
}
async function rcSampleDiskIoPlugin(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform === "win32") {
    /* GetProcessIoCounters 的 Read/WriteTransferCount 含文件、命名管道、网络与设备 I/O，不等于
     * 物理磁盘——如实 partial + process-io-counters 呈现（Tooltip 插件页注明口径），绝不冒充磁盘读写。
     * 计数器与 CPU 同拍共享一个探针：首拍 loading、回拨 loading、新 pid 只建基线、倒退只跳过该 pid。 */
    const probe = await rcPluginProbe(ctx.now);
    if (probe.failed) return { state: "error", reason: probe.helperReason || "helper-failed" };
    if (probe.helperState === "no-helper") return { state: "unavailable", unit: "bytes/s", reason: "no-helper", retryMs: RC_RETRY_HELPER };
    const cur = new Map();
    for (const [pid, raw] of probe.procs) if (raw && typeof raw.ioRead === "number") cur.set(pid, { read: raw.ioRead, write: raw.ioWrite });
    const prev = ctx.state.prev;
    ctx.state.prev = { clock: ctx.now, io: cur };
    const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
    if (!prev || !d) return { state: "loading", unit: "bytes/s" };
    const dtSec = d / 1000;
    let read = 0, write = 0;
    for (const [pid, io] of cur) {
      const before = prev.io.get(pid);
      if (!before) continue;   // 新子进程：本拍只建基线
      read += Math.max(0, io.read - before.read);
      write += Math.max(0, io.write - before.write);
    }
    return { state: "ok", quality: "partial", unit: "bytes/s",
      values: { read: Math.round(read / dtSec), write: Math.round(write / dtSec) },
      coverage: "process-io-counters", source: "GetProcessIoCounters" };
  }
  if (platform !== "linux") return { state: "unavailable", unit: "bytes/s", reason: "no-process-io", retryMs: RC_RETRY_STABLE };
  const kids = rcPluginKids();
  const F = rcFs();
  const cur = new Map();
  for (const kid of kids) {
    let txt = null;
    try { txt = await F.readFile("/proc/" + kid.pid + "/io", "utf8"); } catch (e) { txt = null; }   // 需权限，读不到跳过
    const io = txt ? rcPlugParseIoBytes(txt) : null;
    if (io) cur.set(kid.pid, io);
  }
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, io: cur };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s" };
  const dtSec = d / 1000;
  let read = 0, write = 0;
  for (const [pid, io] of cur) {
    const before = prev.io.get(pid);
    if (!before) continue;
    read += Math.max(0, io.read - before.read);
    write += Math.max(0, io.write - before.write);
  }
  return { state: "ok", quality: "partial", unit: "bytes/s",
    values: { read: Math.round(read / dtSec), write: Math.round(write / dtSec) },
    coverage: "attributable-processes", source: "procfs-io" };
}
/* ---------- ZCode 进程树的进程级网络 / 磁盘 I/O / GPU。
 * 三者都是「每进程累计计数器 → 逐 pid 差分 → 对树成员求和」；首拍只有基线回 loading，时钟回拨 / 睡眠唤醒回 loading，
 * 某 pid 计数倒退只跳过该 pid。取不到按平台如实 unavailable，不填 0。 ---------- */
async function rcSampleNetworkElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin") return { state: "unavailable", unit: "bytes/s", reason: "no-process-traffic", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "bytes/s", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
  /* 单次调用固定约 5 秒出结果；常驻流式模式要 145% CPU，禁止。每次新起一个进程只取第一个样本。 */
  const res = await rcElRun("nettop", RC_NETTOP_ARGS, 8000);
  if (res.error) return { state: "error", reason: "nettop-failed" };
  const parsed = rcParseNettop(res.stdout);
  if (parsed === null) return { state: "error", reason: "parse-failed" };
  const cur = new Map();
  for (const [pid, r] of parsed) if (snap.tree.has(pid)) cur.set(pid, r);
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, rows: cur };
  let rxTotal = 0, txTotal = 0;
  for (const r of cur.values()) { rxTotal += r.rx; txTotal += r.tx; }
  const values = { rx: null, tx: null, rxTotal, txTotal, procs: cur.size };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values };
  const diff = rcPidCountersDiff(prev.rows, cur, ["rx", "tx"]);
  if (!diff.deltas.size) return { state: "loading", unit: "bytes/s", values };   // 有套接字的进程全是新出现的：没有任何基线，不拿 0 冒充「没流量」
  const dtSec = d / 1000;
  values.rx = Math.round(diff.sum.rx / dtSec);
  values.tx = Math.round(diff.sum.tx / dtSec);
  return { state: "ok", quality: "partial", unit: "bytes/s", values, coverage: "process-tree-nettop", source: "nettop" };
}
async function rcSampleDiskIoElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin" && platform !== "linux") return { state: "unavailable", unit: "bytes/s", reason: "no-process-io", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "bytes/s", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
  const cur = new Map();
  let source = "procfs-io";
  if (platform === "darwin") {
    source = "proc_pid_rusage";
    /* 2026-11-30 起常驻助手优先：rcRusageRead 内部在 worker 缺席的
     * 退避窗回退本拍单次冷启动（下一行注释保留单次模式的错误分类契约）。 */
    const res = await rcRusageRead(Array.from(snap.tree).join(","));
    if (res.error) {
      const code = res.error && res.error.code;
      if (code === "ENOENT" || code === 3 || code === "3") return { state: "unavailable", unit: "bytes/s", reason: "no-helper", retryMs: RC_RETRY_HELPER };   // 起不来解释器 / 没有 libproc：不是瞬时错误
      if (code === 4 || code === "4") return { state: "unavailable", unit: "bytes/s", reason: "helper-mismatch", retryMs: RC_RETRY_HELPER };   // 结构体大小对不上 / 内核越界写：这台系统上不能用，停用而不是读坏值
      return { state: "error", reason: "helper-failed" };
    }
    for (const [pid, r] of rcParseRusage(res.stdout)) cur.set(pid, r);
  } else {
    const F = rcFs();
    for (const pid of snap.tree) {
      let txt = null;
      try { txt = await F.readFile("/proc/" + pid + "/io", "utf8"); } catch (e) { txt = null; }   // 需权限，读不到跳过
      const io = txt ? rcPlugParseIoBytes(txt) : null;
      if (io) cur.set(pid, io);
    }
  }
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, rows: cur };
  const values = { read: null, write: null, procs: cur.size };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values };
  const diff = rcPidCountersDiff(prev.rows, cur, ["read", "write"]);
  if (!diff.deltas.size) return { state: "loading", unit: "bytes/s", values };   // 被统计到的进程全是新出现的：没有任何基线
  const dtSec = d / 1000;
  values.read = Math.round(diff.sum.read / dtSec);
  values.write = Math.round(diff.sum.write / dtSec);
  return { state: "ok", quality: "partial", unit: "bytes/s", values, coverage: "process-tree", source };
}
async function rcSampleGpuElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin") return { state: "unavailable", unit: "percent", reason: "no-attribution", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "percent", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
  /* 每进程 GPU 上下文是一条命令（IOAccelerator 加深度也拿不到 AppUsage）；设备级利用率与 gpu:system 同拍共用同一次读数
   * （rcGpuDevUtilRead，03 分片）——各读一次会得到两个相差很大的瞬时值，同一拍里「系统 40%、应用按 0 算」 */
  const res = await rcElRun("ioreg", ["-r", "-w", "0", "-c", "AGXDeviceUserClient"], 4000);
  if (res.error) return { state: "error", reason: "ioreg-failed" };
  const perPid = rcParseGpuUsage(res.stdout);
  if (perPid === null) return { state: "unavailable", reason: "no-gpu", retryMs: RC_SYS_RETRY_MS };
  const dev = await rcGpuDevUtilRead(ctx, () => rcElRun("ioreg", RC_GPU_DEV_ARGS, 4000));
  let deviceUtil = null;
  if (!dev.error) {
    const devices = rcParseIoregIoaccelerator(dev.stdout);
    for (const d of devices || []) if (d.util !== null && (deviceUtil === null || d.util > deviceUtil)) deviceUtil = d.util;
  }
  let treeGpu = 0, allGpu = 0, procs = 0;
  for (const [pid, ns] of perPid) { allGpu += ns; if (snap.tree.has(pid)) { treeGpu += ns; procs++; } }
  const rows = new Map();
  for (const [pid, ns] of perPid) rows.set(pid, { ns });
  const prev = ctx.state.prev;
  ctx.state.prev = { clock: ctx.now, rows };
  const values = { treeGpuMs: r1(treeGpu / 1e6), allGpuMs: r1(allGpu / 1e6), deviceUtil, procs };
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "percent", values };
  /* 逐 pid 差分（与进程级网络 / 磁盘 I/O 同一原语）：只结算前后两拍都在的进程；上下文重建（计数倒退）的进程只跳过它自己，
   * 退出的进程自然出表——都不整拍重置（总和相减会把「某个上下文退出」误判成计数回退）。 */
  const diff = rcPidCountersDiff(prev.rows, rows, ["ns"]);
  if (!diff.deltas.size) return { state: "loading", unit: "percent", values };   // 没有任何进程有基线：不拿 0 冒充「设备空闲」
  const dAll = diff.sum.ns;
  let dTree = 0;
  for (const [pid, x] of diff.deltas) if (snap.tree.has(pid)) dTree += x.ns;
  if (dAll === 0) return { state: "ok", quality: "partial", unit: "percent", value: 0, values, coverage: "gpu-time-share", source: "ioreg-userclient" };   // 设备空闲 / 没有归属到用户态上下文的占用
  if (deviceUtil === null) return { state: "error", reason: "ioreg-failed", values };
  return { state: "ok", quality: "partial", unit: "percent", value: r1(Math.min(100, Math.max(0, dTree / dAll * deviceUtil))), values,
    coverage: "gpu-time-share", source: "ioreg-userclient" };
}
/* ---------- 采集器登记（顶层只登记与声明，无其它副作用） ---------- */
rcRegisterCollectors([
  { key: "cpu:electron", group: "sys", timeoutMs: 4000, run: rcSampleCpuElectron },
  { key: "memory:electron", group: "sys", timeoutMs: 4000, run: rcSampleMemoryElectron },
  { key: "processes:electron", group: "sys", timeoutMs: 4000, run: rcSampleProcessesElectron },
  { key: "uptime:electron", group: "sys", timeoutMs: 4000, run: rcSampleUptimeElectron },
  { key: "cpu:plugin", group: "sys", timeoutMs: 4000, run: rcSampleCpuPlugin },
  { key: "memory:plugin", group: "sys", timeoutMs: 4000, run: rcSampleMemoryPlugin },
  { key: "processes:plugin", group: "sys", timeoutMs: 4000, run: rcSampleProcessesPlugin },
  { key: "uptime:plugin", group: "sys", timeoutMs: 4000, run: rcSampleUptimePlugin },
  { key: "storage:electron", group: "dirs", timeoutMs: 20000, run: rcSampleStorageElectron },
  { key: "storage:plugin", group: "dirs", timeoutMs: 20000, run: rcSampleStoragePlugin },
  { key: "network:plugin", group: "net", timeoutMs: 4000, run: rcSampleNetworkPlugin },
  { key: "diskIo:plugin", group: "io", timeoutMs: 4000, run: rcSampleDiskIoPlugin },
  /* ZCode 进程树的进程级指标：网络单次 nettop 约 5 秒，独立组 + 9 秒超时 */
  { key: "network:electron", group: "pnet", timeoutMs: 9000, run: rcSampleNetworkElectron },
  { key: "diskIo:electron", group: "io", timeoutMs: 6000, run: rcSampleDiskIoElectron },
  { key: "gpu:electron", group: "gpu", timeoutMs: 5000, run: rcSampleGpuElectron },
]);
/* 顶层唯一副作用：插件启动时刻（热换存活，模块重载不重置）与采集器/注入缝挂到跨热换中继上
 * （00 分片的 rcRelay 不感知本分片；单测经 globalThis.__zusageResmon.electron 注入替身）。
 * 热换时先把上一代 RC_EL 的常驻磁盘 I/O 助手关掉（关 stdin + SIGTERM），再换新代——旧模块的
 * 定时器/子进程不得越过代际存活（规则 21）。 */
(function () {
  const relay = rcRelay();
  try { if (relay.electron && typeof relay.electron.rusageRelease === "function") relay.electron.rusageRelease(); } catch (e) { }
  if (typeof relay.startedAt !== "number" || !(relay.startedAt > 0)) relay.startedAt = Date.now();
  RC_EL.collectors = RC_COLLECTORS;
  RC_EL.ev = RC_EV;   // 直方图状态供测试观测（启停由 05 分片调度器驱动，review M-1）
  RC_EL.rusageRelease = rcRusageRelease;   // 下一代热换 / 主控巡检用它收回本代助手
  relay.electron = RC_EL;
})();
/* src/sysmon/05-sysmon-client.cjs —— 采样器实例：订阅启停、分组调度与帧组装（由 scripts/build_sysmon.py 按字典序拼接为根目录 sysmon-client.cjs；改分片后运行 python3 sync_plugin.py，勿直接改根文件） */
/* ---------- 采样器实例：订阅启停 + 分组调度 + 帧组装。 */
function createSysmonClient(opts) {
  const onFrame = typeof (opts && opts.onFrame) === "function" ? opts.onFrame : null;
  const log = (opts && opts.log) || (() => { });
  /* 采样函数注入缝（单测 mock timers 驱动订阅启停用，生产不传走真实现） */
  const memFn = (opts && typeof opts.memFn === "function") ? opts.memFn : sampleMem;
  const diskFn = (opts && typeof opts.diskFn === "function") ? opts.diskFn : sampleDisk;
  /* V2 采集器注入缝：缺省取 03/04 分片登记的 RC_COLLECTORS（单测传替身，不触真实系统命令） */
  const collectors = (opts && Array.isArray(opts.collectors)) ? opts.collectors : RC_COLLECTORS;
  /* 可选组件 Fastfetch facade：由 inject-main 注入
   * （{getRuntime, probe, noteSensor, status?} 对象或返回它的动态 getter）；本模块绝不 require("./fastfetch-manager.cjs") */
  const fastfetchOpt = opts && (typeof opts.fastfetch === "object" || typeof opts.fastfetch === "function") ? opts.fastfetch : null;
  const resolveFastfetch = () => {
    if (!fastfetchOpt) return null;
    if (typeof fastfetchOpt === "function") {
      try { const v = fastfetchOpt(); return v && typeof v === "object" ? v : null; } catch (e) { return null; }
    }
    return fastfetchOpt;
  };
  /* 宿主用量库路径来源：inject-main 传入的是与统计链同源的解析结果（resolveHostDbDir 四层宿主会话库镜像）；
   * 独立运行不传，04 分片回落内置的 env → HOME 镜像（2026-11-30 审查：不再让采样器自己抄第四份解析） */
  RC_EL.hostDbFile = opts && typeof opts.hostDbFile === "function" ? opts.hostDbFile : null;   // 每次建实例都定死：不沿用同模块里上一个实例的来源
  let cfg = normalizeSysmonConfig(null);
  let rc = null;   // V2 采集需求：订阅者协商 proto:2 才有；为 null 时整个服务按 V1 行为运行
  let projectPath = "";
  let projectPaths = null;
  let subscribed = false;
  let disposed = false;
  let cpuTimer = null, diskTimer = null, cpuBusy = false, diskBusy = false;
  let prevCpuTicks = null;
  let lastCpu = null, lastMem = null, lastDisk = null;
  let lastFrame = null;
  let cpuGeneration = 0;
  let diskGeneration = 0;
  /* 规则 29：全部窗口隐藏时 CPU/内存链间隔放宽到 max(intervalMs, HIDDEN_MIN_MS)（由 inject-main 的
   * 窗口状态对账经 setHidden 通知）；子进程派生的内存指标常规采样隔拍计算——memDivisor=2 时每两拍
   * 真采一次、中间沿用 lastMem，os.* 的廉价指标（CPU tick）每拍照旧。首拍、重新启用内存指标、
   * tooltip 按需刷新（refreshNow）不受隔拍约束。缺省档位：生产走真采样时按平台取（darwin=2）；
   * 注入 memFn 替身的测试缺省 1（既有逐拍断言在各平台不变），显式 opts.memTickDivisor 优先。 */
  let hidden = false;
  const memDivisor = clampInt(opts && opts.memTickDivisor, 1, 8,
    opts && typeof opts.memFn === "function" ? 1 : (MEM_SUBPROCESS ? 2 : 1));
  let memTickParity = 0;
  const cpuIntervalMs = () => (hidden ? Math.max(cfg.intervalMs, HIDDEN_MIN_MS) : cfg.intervalMs);
  /* 规则 29 对 V2 采集组同样成立（fork/main 的规则只写了 V1 的 intervalMs，目的是压全部窗口隐藏时的后台负载——
   * 进程表 / netstat / ioreg / Python 助手 / nettop 不跟随的话，合并后等于在这条规则上开倒车）：
   * 隐藏档下每个采集组的实际间隔 = max(组间隔, HIDDEN_MIN_MS)，样本的 intervalMs 如实标注；恢复可见由 setHidden 补采。 */
  const groupIntervalOf = (group) => { const base = rcInterval(rc, group); return hidden ? Math.max(base, HIDDEN_MIN_MS) : base; };
  /* V2 运行态（全部归本实例闭包，dispose 即清；不落盘、不进 config） */
  const samples = {};   // "metric:scope" → 最近样本（V1 结果镜像 + 采集器产出）
  const collectorState = {};   // 采集器私有基线（差分 prev 等），按键隔离
  const runState = {};   // 采集器运行态：连续失败计数与退避截止
  let extraTickSeq = 0;  // 采集组拍号：同拍并发的采集器共享「按拍缓存」的键（GPU 设备利用率一拍只读一次）
  const extraTimers = {}, extraBusy = {}, extraGen = {}, extraSig = {}, extraAcs = {};
  let v2Gen = 0, v2Seq = 0, flushTimer = null, flushPending = false;

  const buildFrame = () => {
    lastFrame = {
      v: 1, ts: Date.now(),
      cpu: lastCpu || { state: "loading", pct: null, cores: null, load: null },
      mem: lastMem || { state: "loading" },
      disk: lastDisk || { state: "loading", vols: [] },
    };
    if (rc) lastFrame.v2 = packV2(lastFrame.ts);   // 仅订阅者协商 V2 时才带 v2 成员（旧渲染端忽略未知键）
    return lastFrame;
  };
  const emit = () => {
    if (!subscribed || disposed || !onFrame) return;
    try { onFrame(buildFrame()); } catch (e) { log("sysmon onFrame failed:", (e && e.message) || e); }
    armFlushWindow();
  };
  /* V2 合并冲刷：首个脏立即发，窗口内的后续脏合并为窗口末一帧（≤ 1 帧 / RC_FLUSH_MS）。
   * V1 的 cpu/disk 两拍仍走 emit 即发，节奏与语义不变。 */
  const markDirty = () => {
    if (!rc || !subscribed || disposed) return;
    if (flushTimer) { flushPending = true; return; }
    emit();
  };
  const armFlushWindow = () => {
    if (!rc || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      if (flushPending) { flushPending = false; if (subscribed && !disposed) emit(); }
    }, RC_FLUSH_MS);
    if (flushTimer && typeof flushTimer.unref === "function") flushTimer.unref();
  };
  const schedCpu = () => {
    if (!subscribed || disposed || cpuTimer || (!cfg.metrics.cpu && !cfg.metrics.mem)) return;
    cpuTimer = setTimeout(() => { cpuTimer = null; cpuTick(); }, cpuIntervalMs());
    if (cpuTimer && typeof cpuTimer.unref === "function") cpuTimer.unref();
  };
  const schedDisk = () => {
    if (!subscribed || disposed || diskTimer || !cfg.metrics.disk) return;
    diskTimer = setTimeout(() => { diskTimer = null; diskTick(); }, cfg.diskIntervalMs);
    if (diskTimer && typeof diskTimer.unref === "function") diskTimer.unref();
  };
  const cpuTick = async (needed, force) => {
    if (!subscribed || disposed || cpuBusy || (!cfg.metrics.cpu && !cfg.metrics.mem)) { schedCpu(); return; }
    cpuBusy = true;
    const generation = cpuGeneration;
    try {
      if (cfg.metrics.cpu && (!needed || needed.cpu)) {
        const snap = cpuSnapshot(prevCpuTicks);
        prevCpuTicks = snap.nextTicks;
        lastCpu = { state: snap.state, pct: snap.pct, cores: snap.cores, load: snap.load, sampledAt: Date.now() };
      }
      if (cfg.metrics.mem && (!needed || needed.mem)) {
        memTickParity++;
        const sample = force || (needed && needed.mem) || !lastMem || memDivisor <= 1 || memTickParity % memDivisor === 1;
        if (sample) {
          try {
            const memory = await memFn(force ? { forceSwap: true } : undefined);
            if (generation === cpuGeneration) lastMem = Object.assign({}, memory, { sampledAt: Date.now() });
          } catch (e) {
            if (generation === cpuGeneration) lastMem = { state: "error", err: String((e && e.message) || e), sampledAt: Date.now() };
          }
        }
      }
    } catch (e) {
      log("sysmon cpu/mem tick failed:", (e && e.message) || e);
    } finally {
      cpuBusy = false;
    }
    if (generation !== cpuGeneration && subscribed && !disposed) cpuTick();
    else { if (rc) syncV1Samples(); emit(); schedCpu(); }
  };
  const diskTick = async () => {
    if (!subscribed || disposed || diskBusy || !cfg.metrics.disk) { schedDisk(); return; }
    diskBusy = true;
    const generation = diskGeneration;
    try {
      const result = await diskFn(projectPath, cfg, projectPaths);
      if (generation === diskGeneration) lastDisk = Object.assign({}, result, { sampledAt: Date.now() });
    } catch (e) {
      log("sysmon disk tick failed:", (e && e.message) || e);
      if (generation === diskGeneration) lastDisk = { state: "error", err: String((e && e.message) || e), vols: [], sampledAt: Date.now() };
    } finally {
      diskBusy = false;
    }
    if (generation !== diskGeneration && subscribed && !disposed) diskTick();
    else { if (rc) syncV1Samples(); emit(); schedDisk(); }
  };
  const stopTimers = () => {
    if (cpuTimer) { clearTimeout(cpuTimer); cpuTimer = null; }
    if (diskTimer) { clearTimeout(diskTimer); diskTimer = null; }
  };
  /* kick(force)：订阅/配置变化后的立即起采；force 同时让内存真采并绕过 swap 缓存（tooltip 按需刷新）。
   * 旧代 tick 仍在途时退化为「完成即重入」：kick 早退只排下一拍，新一代采样
   * 由 tick 尾部代际失配分支接棒（review 2026-11-28：重订「立即」为尽力语义，旧结果
   * 不会被误用）。 */
  const kick = (force) => { cpuTick(undefined, force); diskTick(); };

  /* ---------- V2：V1 结果镜像、采集组调度与帧组装 ---------- */
  /* memory:system 的 source 按 sampleMem 实际采集路径标注（review m-2）：不同平台/回退路径各写真实
   * 来源；平台经 04 分片 RC_EL.platform 缝可覆盖（单测强制分支），未知平台留空（样本不带 source）。 */
  const rcV1MemSource = () => {
    const p = (typeof RC_EL === "object" && RC_EL && typeof RC_EL.platform === "string" && RC_EL.platform) || process.platform;
    if (p === "darwin") return "vm_stat";
    if (p === "linux") return "procfs";
    if (p === "win32") return "os.totalmem";
    return "";
  };
  /* V1 结果镜像成 V2 样本：V1 采样器与帧语义不变，V2 只是同一份数据的另一种读法。
   * 存储的卷表/项目卷映射留在 V1 的 frame.disk（主桥已按窗裁剪），不在此重复。 */
  const syncV1Samples = () => {
    if (lastCpu) samples["cpu:system"] = mkSample("cpu", "system", { state: lastCpu.state, sampledAt: lastCpu.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "percent", value: lastCpu.pct, values: { cores: lastCpu.cores, load: lastCpu.load }, source: "os.cpus" });
    if (lastMem) samples["memory:system"] = mkSample("memory", "system", { state: lastMem.state, sampledAt: lastMem.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "bytes", reason: lastMem.err, source: rcV1MemSource(),
      value: typeof lastMem.used === "number" ? lastMem.used : null,
      values: { total: lastMem.total, used: lastMem.used, avail: lastMem.avail, pct: lastMem.pct, wired: lastMem.wired, swapTotal: lastMem.swap_total, swapUsed: lastMem.swap_used } });
    if (lastDisk) samples["storage:system"] = mkSample("storage", "system", { state: lastDisk.state, sampledAt: lastDisk.sampledAt, sampleIntervalMs: cfg.diskIntervalMs, unit: "bytes", reason: lastDisk.err, source: "statfs" });
    /* 性能的系统范围 = 整机平均负载（与窗口帧分属两个口径）；win32 无负载 → unavailable */
    if (lastCpu) samples["performance:system"] = Array.isArray(lastCpu.load)
      ? mkSample("performance", "system", { state: "ok", sampledAt: lastCpu.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "load", value: lastCpu.load[0], values: { load1: lastCpu.load[0], load5: lastCpu.load[1], load15: lastCpu.load[2] }, source: "os.loadavg" })
      : mkSample("performance", "system", { state: "unavailable", sampledAt: lastCpu.sampledAt, unit: "load", reason: "platform-unsupported", source: "os.loadavg" });
  };
  /* 无采集器的键的静态声明（首拍之前先给一个如实结论；2026-11-30 起 network / diskIo / gpu:electron 有了采集器，
   * 这里只在采集器尚未落样时兜底）；温度 / 电池对非
   * 系统范围没有这个概念。sampledAt 取帧时刻（它们是声明不是采样，永不过期）。
   * 插件范围的 CPU / 内存由采集器给出「可归属独立进程」的部分值（quality:partial），不在此声明。 */
  const RC_STATIC = {
    "gpu:electron": ["unavailable", "no-attribution"], "gpu:plugin": ["unavailable", "no-attribution"],
    "network:electron": ["unavailable", "no-process-traffic"], "diskIo:electron": ["unavailable", "no-process-io"],
    "temperature:electron": ["notApplicable", "scope-not-applicable"], "temperature:plugin": ["notApplicable", "scope-not-applicable"],
    "battery:electron": ["notApplicable", "scope-not-applicable"], "battery:plugin": ["notApplicable", "scope-not-applicable"],
  };
  const CAP_OF = { ok: "available", error: "error", unavailable: "unavailable", notApplicable: "notApplicable" };
  /* noSeq：诊断读取（capabilities）不消耗帧序号——seq 只由正式帧推进（review m-3） */
  const packV2 = (ts, noSeq) => {
    const s = {}, caps = {};
    for (const key of Object.keys(samples)) {
      const sample = samples[key];
      const cap = sample.state === "ok" ? (sample.quality === "partial" ? "partial" : "available") : CAP_OF[sample.state];
      if (cap) caps[key] = cap;   // caps 是能力探测沉淀（specs §4.2），不随订阅收窄——设置页「当前能力」要全范围读
      if (!rcNeeds(rc, key)) continue;   // 收窄范围：样本不下发（陈旧样本不入帧），能力照带
      const out = { state: sample.state, sampledAt: sample.sampledAt };
      if (sample.sampleIntervalMs !== undefined) out.sampleIntervalMs = sample.sampleIntervalMs;
      if (sample.unit) out.unit = sample.unit;
      if (sample.quality) out.quality = sample.quality;
      if (sample.value !== undefined) out.value = sample.value;
      if (sample.values) out.values = sample.values;
      if (sample.reason) out.reason = sample.reason;
      if (sample.coverage) out.coverage = sample.coverage;
      if (sample.source) out.source = sample.source;
      if (rc.details && sample.detail) out.detail = sample.detail;
      s[key] = out;
    }
    for (const key of Object.keys(RC_STATIC)) {
      /* 静态声明恒进 caps（能力沉淀，不依赖订阅范围），但只补缺：同一键已有采样沉淀的能力（如
       * network:electron 真跑到 partial）以采样为准——静态「unavailable」不得覆盖（sysmon-electron
       * 契约锁：caps 是能力探测沉淀，先到先得、实测优先）。 */
      if (caps[key] === undefined) caps[key] = CAP_OF[RC_STATIC[key][0]];
      if (s[key] || !rcNeeds(rc, key)) continue;
      s[key] = { state: RC_STATIC[key][0], sampledAt: ts, reason: RC_STATIC[key][1] };
    }
    const v2 = { v: 2, gen: v2Gen, seq: noSeq ? v2Seq : ++v2Seq, ts, caps, s };
    if (rc.details && JSON.stringify(v2).length > RC_FRAME_SOFT) {
      for (const key of Object.keys(v2.s)) delete v2.s[key].detail;   // 体积超软上限：先剥明细
    }
    return v2;
  };
  const neededKey = (key) => rcNeeds(rc, key);
  const collectorsOf = (group) => collectors.filter((c) => c && c.group === group && neededKey(c.key));
  const groupSig = (group) => collectorsOf(group).map((c) => c.key).join(",") + "@" + rcInterval(rc, group);
  const stopGroup = (group) => { if (extraTimers[group]) { clearTimeout(extraTimers[group]); delete extraTimers[group]; } };
  /* 退订 / dispose / 无订阅对账统一走到这里（P17 零残留）：顺手收回常驻磁盘 I/O 助手
   * （04 分片的 rcRusageRelease，关 stdin + SIGTERM；分片缺席的切片夹具 typeof 守卫）。 */
  const stopExtras = () => {
    for (const group of RC_EXTRA_GROUPS) stopGroup(group);
    if (typeof rcRusageRelease === "function") { try { rcRusageRelease(); } catch (e) { } }
  };
  const storeSample = (key, sample) => {
    const prev = samples[key];
    if (prev && typeof prev.sampledAt === "number" && sample.sampledAt < prev.sampledAt) return;   // 乱序丢弃
    samples[key] = sample;
  };
  /* 单采集器：不重入、独立超时（兜底定时器结算即清）、连续失败指数退避、unavailable/notApplicable 按
   * retryMs 延长重探（温度这类「本机没有」的结论不必每拍重跑命令）、旧代结果丢弃。永不 reject。
   * 每次运行带一个代际 AbortController（review m-6）：采集超时或结果因需求变更/销毁被丢弃时 abort，
   * 在途的目录扫描等长工作随 ctx.signal 中止，不留悬挂异步面。 */
  const runOne = async (c, generation, tickId) => {
    const now = rcClock();
    const rs = runState[c.key] || (runState[c.key] = { failures: 0, nextAt: 0 });
    if (now.wallMs < rs.nextAt) return;   // 退避 / 延长重探中：本拍跳过
    const groupInterval = groupIntervalOf(c.group);
    let sample = null, timer = null, ac = null;
    try {
      if (typeof AbortController === "function") { try { ac = new AbortController(); } catch (e) { ac = null; } }
      if (ac) (extraAcs[c.group] || (extraAcs[c.group] = new Set())).add(ac);
      const ctx = {
        key: c.key, group: c.group, intervalMs: groupInterval, log, cfg, rc, projectPath, projectPaths,
        platform: process.platform, now, details: !!(rc && rc.details),
        state: collectorState[c.key] || (collectorState[c.key] = {}),
        signal: ac ? ac.signal : null,
        tick: tickId,   // 同一拍（同组并发启动）的采集器拿到同一个拍号
        fastfetch: resolveFastfetch(),
      };
      sample = await Promise.race([
        Promise.resolve().then(() => c.run(ctx)),
        new Promise((resolve) => {
          timer = setTimeout(() => { if (ac) { try { ac.abort(); } catch (e) { } } resolve(RC_TIMEOUT); }, c.timeoutMs || 4000);
          if (timer && typeof timer.unref === "function") timer.unref();
        }),
      ]).finally(() => {
        if (timer && typeof clearTimeout === "function") clearTimeout(timer);
        if (ac && extraAcs[c.group]) extraAcs[c.group].delete(ac);
      });
    } catch (e) {
      sample = { state: "error", reason: String((e && e.message) || e).slice(0, 40) };
    }
    if (sample === RC_TIMEOUT) sample = { state: "error", reason: "timeout" };
    else if (!sample || typeof sample !== "object") sample = { state: "error", reason: "collector-error" };
    if (disposed || generation !== extraGen[c.group]) {
      if (ac) { try { ac.abort(); } catch (e) { } }   // 旧代在途工作随信号中止
      return;   // 在途期间需求变更 / 已销毁：旧代结果不落地
    }
    const i = c.key.indexOf(":");
    const out = mkSample(c.key.slice(0, i), c.key.slice(i + 1), Object.assign({}, sample, { sampledAt: Date.now(), sampleIntervalMs: groupInterval }));
    if (out.state === "error") {
      rs.failures++;
      rs.nextAt = now.wallMs + Math.min(groupInterval * Math.pow(2, Math.min(rs.failures, 6)), 300000);
    } else {
      rs.failures = 0;
      rs.nextAt = now.wallMs + (out.retryMs || 0);
    }
    storeSample(c.key, out);
  };
  /* 采集组：一组一条定时器，组内采集器并发；不重入（忙则等下一拍）；代际门控下旧代不排下一拍。 */
  const runExtra = async (group) => {
    if (!subscribed || disposed || extraBusy[group]) return;
    const list = collectorsOf(group);
    if (!list.length) return;
    const generation = extraGen[group];
    extraBusy[group] = true;
    try {
      const tickId = ++extraTickSeq;
      await Promise.all(list.map((c) => runOne(c, generation, tickId)));
    } finally {
      extraBusy[group] = false;
    }
    if (disposed) return;
    if (generation !== extraGen[group]) { if (subscribed) runExtra(group); return; }   // 新一代接棒
    if (!subscribed) return;
    markDirty();
    if (extraTimers[group]) return;
    extraTimers[group] = setTimeout(() => { delete extraTimers[group]; runExtra(group); }, groupIntervalOf(group));
    if (extraTimers[group] && typeof extraTimers[group].unref === "function") extraTimers[group].unref();
  };
  /* 需求 / 间隔变化的组清表并立即重采；未变的组定时器不动（纯展示配置变更不触发重采）。
   * 首订阅起采、末订阅停采；退订先于校验摘账。 */
  const syncExtras = () => {
    if (!subscribed || disposed) { stopExtras(); return; }
    for (const group of RC_EXTRA_GROUPS) {
      const sig = groupSig(group);
      if (sig === extraSig[group] && (extraTimers[group] || extraBusy[group])) continue;
      extraSig[group] = sig;
      stopGroup(group);
      if (sig.charAt(0) === "@") continue;   // 该组已无需求：停表
      extraGen[group] = (extraGen[group] || 0) + 1;
      runExtra(group);
    }
  };
  const kickExtras = () => {
    if (!subscribed || disposed) return;
    for (const group of RC_EXTRA_GROUPS) {
      if (!collectorsOf(group).length || extraBusy[group]) continue;
      for (const c of collectorsOf(group)) { if (runState[c.key]) runState[c.key].nextAt = 0; }
      stopGroup(group);
      extraGen[group] = (extraGen[group] || 0) + 1;
      runExtra(group);
    }
  };
  /* 定向失效单个 V2 采集组：
   * 仅放行 RC_EXTRA_GROUPS；清 runState（即时绕过 600s retryMs）与 collectorState；按 clearSample
   * 决定是否删 samples（安装/授权/卸载传 true、热换重绑传 false）；停组定时器、递增 extraGen 并
   * 中止在途控制器使旧代结果丢弃；仅在已订阅且该组有需求时立即 runExtra（在途忙则由 runExtra 尾部
   * 代际失配接棒），无订阅/无需求零定时器零进程。其它采集组完全不受牵连。 */
  const abortGroupAcs = (group) => {
    if (!extraAcs[group]) return;
    for (const ac of extraAcs[group]) { try { ac.abort(); } catch (e) { } }
    extraAcs[group].clear();
  };
  const invalidateGroup = (group, invOpts) => {
    if (disposed || typeof group !== "string" || RC_EXTRA_GROUPS.indexOf(group) < 0) return;
    const clearSample = !(invOpts && invOpts.clearSample === false);
    for (const c of collectors) {
      if (!c || c.group !== group) continue;
      runState[c.key] = { failures: 0, nextAt: 0 };
      delete collectorState[c.key];
      if (clearSample) delete samples[c.key];
    }
    stopGroup(group);
    extraGen[group] = (extraGen[group] || 0) + 1;
    abortGroupAcs(group);
    if (subscribed && collectorsOf(group).length > 0) {
      if (!extraBusy[group]) runExtra(group);
    } else if (subscribed && rc && clearSample) {
      markDirty();
    }
  };
  /* 事件循环直方图启停统一由订阅状态驱动（review 01 M-1）：任一订阅需要 cpu:electron 且 sys 组在跑
   * 才 enable（幂等）；全部 V2 组停采（退订 / 需求关 / dispose）必须 disable（幂等）——不能依赖采集
   * 拍惰性停用，退订后没有任何拍会再执行，enabled 直方图的 uv 句柄会把热换后的旧实例持活泄漏。
   * rc 缺席（纯 V1）时恒为 no-op。 */
  const evGateWanted = () => !!(rc && subscribed && !disposed && rcNeeds(rc, "cpu:electron")
    && (extraTimers.sys || extraBusy.sys));
  const syncEvGate = () => {
    if (typeof rcEvEnsure !== "function" || typeof rcEvDisable !== "function") return;
    if (evGateWanted()) rcEvEnsure();
    else rcEvDisable();
  };

  return {
    /* 规则 29：全部窗口隐藏时 CPU/内存链间隔放宽到 max(intervalMs, 30000)——只影响下一次排程；
     * 恢复可见立即补采一拍并回到原间隔。由 inject-main 的窗口状态对账调用（磁盘链 ≥30s 不变）。 */
    setHidden(want) {
      want = !!want;
      const was = hidden;
      hidden = want;
      if (disposed || !subscribed || was === want || !cpuTimer) return;
      clearTimeout(cpuTimer);
      cpuTimer = null;
      if (want) schedCpu();
      else { cpuTick(undefined, true); kickExtras(); }   // 恢复可见：V1 立即真采一拍，V2 采集组同样立即补采
    },
    setSubscribed(want) {
      want = !!want;
      if (disposed || want === subscribed) return;
      subscribed = want;
      if (subscribed) {
        prevCpuTicks = null;   // 重新订阅从新差分窗口起步，避免长窗均值冒充实测
        v2Gen++;   // 新采样会话：渲染端据此重置 seq 基线
        kick(true);            // 规则 29：重新订阅立即真采一拍（不受隔拍约束）
        syncExtras();
        syncEvGate();
      } else {
        cpuGeneration++;
        diskGeneration++;
        stopTimers();   // 最近一帧保留：view() 仍可回读，渲染端按 ts 判过期
        syncExtras();   // 退订：停全部采集组
        syncEvGate();   // 退订即停直方图（review M-1）
      }
    },
    applyConfig(rawCfg, rawProjectPath) {
      let cpuChanged = false, cpuNeeded = null, diskChanged = false, diskIntervalChanged = false;
      /* V2 需求块：cfg.rc 缺席 / 非法 → null（V1 采集）；details 翻转只影响打包，不触发重采 */
      let nextRc = rc;
      if (rawCfg && typeof rawCfg === "object" && !Array.isArray(rawCfg)) {
        const next = normalizeSysmonConfig(rawCfg);
        nextRc = normalizeRc(rawCfg.rc);
        if (cfg.metrics.cpu !== next.metrics.cpu || cfg.metrics.mem !== next.metrics.mem) cpuGeneration++;
        cpuChanged = cfg.intervalMs !== next.intervalMs || (!cfg.metrics.cpu && next.metrics.cpu) || (!cfg.metrics.mem && next.metrics.mem);
        if (cfg.intervalMs === next.intervalMs) cpuNeeded = { cpu: !cfg.metrics.cpu && next.metrics.cpu, mem: !cfg.metrics.mem && next.metrics.mem };
        diskIntervalChanged = cfg.diskIntervalMs !== next.diskIntervalMs;
        if (!cfg.metrics.cpu && next.metrics.cpu) prevCpuTicks = null;
        diskChanged = cfg.projectVol !== next.projectVol || cfg.systemVol !== next.systemVol || cfg.metrics.disk !== next.metrics.disk;
        cfg = next;
      }
      if (typeof rawProjectPath === "string") {
        if (rawProjectPath.length <= 4096 && rawProjectPath !== projectPath) { projectPath = rawProjectPath; diskChanged = true; }
      }
      const rcChanged = rcRcSig(nextRc) !== rcRcSig(rc);
      rc = nextRc;
      if (diskChanged) { diskGeneration++; lastDisk = null; }
      if (rcChanged && subscribed && !disposed) syncExtras();
      syncEvGate();   // 需求/订阅变化后重判直方图启停（review M-1）
      if (subscribed && !disposed) {
        if (cpuChanged || (!cfg.metrics.cpu && !cfg.metrics.mem)) {
          if (cpuTimer) clearTimeout(cpuTimer);
          cpuTimer = null;
          if (cpuChanged) cpuTick(cpuNeeded);
        }
        if (diskChanged || diskIntervalChanged) {
          if (diskTimer) clearTimeout(diskTimer);
          diskTimer = null;
          diskTick();
        }
      }
    },
    setProjectPaths(paths) {
      const next = Array.isArray(paths) ? Array.from(new Set(paths.filter((value) => typeof value === "string" && value && value.length <= 4096))).sort().slice(0, 32) : [];
      if (projectPaths && JSON.stringify(projectPaths) === JSON.stringify(next)) return;
      projectPaths = next;
      diskGeneration++;
      lastDisk = null;
      if (subscribed && !disposed) { if (diskTimer) clearTimeout(diskTimer); diskTimer = null; diskTick(); }
    },
    refreshNow() {
      if (subscribed && !disposed) { kick(true); kickExtras(); }   // 规则 29：tooltip 打开时的按需刷新绕过 swap 缓存与隔拍
    },
    invalidateGroup,
    view() { return lastFrame; },
    /* V2 只读诊断（/resource-monitor status 与单测用）：最近样本浅拷贝与能力表 */
    samples() { return Object.assign({}, samples); },
    capabilities() {
      if (!rc) return {};
      return packV2(Date.now(), true).caps;   // 诊断路径不推进 seq（review m-3）
    },
    dispose() {
      disposed = true;
      subscribed = false;
      stopTimers();
      stopExtras();
      for (const group of RC_EXTRA_GROUPS) abortGroupAcs(group);
      syncEvGate();   // 销毁即停直方图：热换后旧实例不得被 enabled 直方图的 uv 句柄持活（review M-1）
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      flushPending = false;
      lastFrame = null;
    },
  };
}

module.exports = {
  createSysmonClient,
  normalizeSysmonConfig,
  unionRc,   // V2 多窗采集需求并集（inject-main.cjs 的 sysmonSyncSubscribed 用）
  normalizeRc,
  /* 纯函数导出（单测注入文本/计数，不碰真实系统）： */
  _internals: {
    cpuUsageFromTicks, cpuSnapshot, loadavgOr,
    parseMemInfo, parseSwapusage, parseVmStat, readSwap, memFromVmStat,
    parseProcMounts, parseDfLocal, longestMountPrefix, pickProjectMount, volNameOf, pathDriveMount, statfsWithTimeout,
    sampleMem, sampleDisk, pickVolumes, resolveProjectMount, statWithTimeout, darwinVolAllowed, apfsContainerOf, markDarwinContainer,
    /* 资源中心 V2 */
    mkSample, rcClean, rcDelta, rcClock, rcNeeds, rcInterval, rcRcSig, rcRelay,
    RC_METRICS, RC_SCOPES, RC_GROUPS, RC_EXTRA_GROUPS,
    /* 可选组件 Fastfetch 温度解析与单测注入缝 */
    rcFastfetchParse, rcFastfetchFacade: undefined,
    /* ZCode 进程树：解析器与纯函数 */
    rcParsePsCpuSec, rcBaseName, rcTreeFromRows, rcParsePsTree, rcParseProcStatRow, rcTreeCpuBase, rcTreeCpuDelta,
    rcParseNettop, rcParseRusage, rcParseGpuUsage, rcPidCountersDiff, RC_PY_RUSAGE, RC_PY_RUSAGE_WORKER,
    rcPythonCmd, rcRusageRead, rcRusageRelease, rcRusageWorkerAlive,
    LIMITS: { CPU_DEFAULT_MS, DISK_DEFAULT_MS, CPU_MIN_MS, CPU_MAX_MS, DISK_MIN_MS, DISK_MAX_MS, MAX_VOLS, HIDDEN_MIN_MS, SWAP_CACHE_MS },
  },
};
