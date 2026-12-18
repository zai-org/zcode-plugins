 







"use strict";
const os = require("os");
const fs = require("fs");
const fsp = fs.promises;
const { execFile } = require("child_process");

const CPU_DEFAULT_MS = 5000, DISK_DEFAULT_MS = 60000;
const CPU_MIN_MS = 2000, CPU_MAX_MS = 60000, DISK_MIN_MS = 30000, DISK_MAX_MS = 600000;
const MAX_VOLS = 8;               
const STATFS_TIMEOUT_MS = 3000;   
 
const HIDDEN_MIN_MS = 30000;      
const SWAP_CACHE_MS = 60000;      
const MEM_SUBPROCESS = process.platform === "darwin";   

function clampInt(v, lo, hi, dflt) {
  const n = Math.floor(Number(v));
  if (!isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}
 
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




const RC_METRICS = ["cpu", "memory", "storage", "network", "diskIo", "gpu", "temperature", "battery", "processes", "uptime", "performance"];
const RC_SCOPES = ["system", "electron", "plugin"];
const RC_STATES = ["loading", "ok", "error", "unavailable", "notApplicable"];


const RC_GROUPS = {
  cpu: [CPU_MIN_MS, CPU_MAX_MS, CPU_DEFAULT_MS], disk: [DISK_MIN_MS, DISK_MAX_MS, DISK_DEFAULT_MS],
  dirs: [DISK_MIN_MS, DISK_MAX_MS, 120000], net: [2000, CPU_MAX_MS, 5000], io: [2000, CPU_MAX_MS, 5000],   
  sys: [2000, CPU_MAX_MS, 5000], gpu: [3000, CPU_MAX_MS, 5000], temp: [5000, 120000, 10000], batt: [10000, DISK_MAX_MS, 30000],
  pnet: [10000, 60000, 10000],   
};
const RC_EXTRA_GROUPS = ["sys", "dirs", "net", "io", "gpu", "temp", "batt", "pnet"];   
const RC_FLUSH_MS = 500;           
const RC_FRAME_SOFT = 65536;       
const RC_TIMEOUT = Symbol("rc-timeout");
var RC_COLLECTORS = [];   
function rcRegisterCollectors(list) { for (const c of list) RC_COLLECTORS.push(c); }



function rcRelay() {
  const g = globalThis;
  if (!g.__zusageResmon || typeof g.__zusageResmon !== "object") {
    const relay = { txBytes: 0, rxBytes: 0, children: new Map() };   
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
 
function rcNeeds(rc, key) {
  if (!rc) return false;
  const i = key.indexOf(":");
  return i > 0 && rc.metrics.indexOf(key.slice(0, i)) >= 0 && rc.scopes.indexOf(key.slice(i + 1)) >= 0;
}
function rcInterval(rc, group) {
  if (rc && typeof rc.intervals[group] === "number") return rc.intervals[group];
  return (RC_GROUPS[group] || [0, 0, 5000])[2];
}
 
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
 
function rcClock() {
  let mono = Date.now();
  try { mono = Number(process.hrtime.bigint() / 1000000n); } catch (e) { }
  return { monoMs: mono, wallMs: Date.now() };
}


function rcDelta(prev, cur, intervalMs) {
  if (!prev || !cur) return null;
  const wall = cur.wallMs - prev.wallMs, mono = cur.monoMs - prev.monoMs;
  if (!(mono > 0) || wall < 0 || wall < mono * 0.5) return null;                 
  if (wall > 3 * (intervalMs || 5000) && wall > mono * 2 + 1000) return null;    
  return mono;
}

 
 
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
  if (work === null) return null;                     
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

 
function parseMemInfo(txt) {
  const kb = (k) => {
    const m = new RegExp("^" + k + ":\\s+(\\d+) kB", "m").exec(txt);
    return m ? parseInt(m[1], 10) * 1024 : null;
  };
  const total = kb("MemTotal");
  if (!total) return null;
  let avail = kb("MemAvailable");
  if (avail === null) {   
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



function memFromVmStat(v, swap) {
  const total = os.totalmem();
  const used = Math.min(total, (v.active + v.wired + v.compressor) * v.pageSize);
  return { state: "ok", total, used, avail: Math.max(0, total - used), pct: r1(used / total * 100), wired: v.wired * v.pageSize, swap_total: swap ? swap.total : null, swap_used: swap ? swap.used : null };
}
let swapCacheAt = 0, swapCacheValue;   


async function readSwap(force) {
  if (!force && swapCacheValue !== undefined && Date.now() - swapCacheAt < SWAP_CACHE_MS) return swapCacheValue;
  const sw = await runCmd("sysctl", ["-n", "vm.swapusage"], 2000);
  if (sw.error) return null;
  swapCacheAt = Date.now();
  swapCacheValue = parseSwapusage(sw.stdout);
  return swapCacheValue;
}
async function sampleMem(opts) {
   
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
      

      if (!v.pageSize) return { state: "error", err: "vm_stat page size unparsed" };
      if (!(v.active + v.wired + v.compressor > 0)) return { state: "error", err: "vm_stat pages empty" };
      return memFromVmStat(v, swap);
    }
    if (process.platform === "win32") {
      const total = os.totalmem(), avail = os.freemem();   
      const used = Math.max(0, total - avail);
      return { state: "ok", total, used, avail, pct: r1(used / total * 100), wired: null, swap_total: null, swap_used: null };
    }
  } catch (e) {
    return { state: "error", err: String((e && e.message) || e) };
  }
  return { state: "unavailable" };
}

 
 
const LINUX_REAL_FS = ["ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "ntfs", "ntfs3", "exfat", "apfs", "ufs"];
function parseProcMounts(txt) {
   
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
  return base || "";   
}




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
  const project = windows ? String(p).replace(/\//g, "\\").toUpperCase() : p;   
  for (const m of mounts) {
    const mount = m.mount || m;
    const prefix = windows ? String(mount).replace(/\//g, "\\").toUpperCase() : mount;
    if (project === prefix || project.startsWith(prefix.endsWith("/") || prefix.endsWith("\\") ? prefix : prefix + (windows ? "\\" : "/"))) {
      if (!best || mount.length > (best.mount || best).length) best = m;
    }
  }
  return best;
}



function darwinVolAllowed(mount) {
  const m = String(mount || "");
  return m === "/" || m === "/System/Volumes/Data" ||
    (m.startsWith("/Volumes/") && m !== "/Volumes/Recovery");   
}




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





const probeState = { pending: new Map(), timeouts: new Map(), blockedUntil: new Map() };
const PROBE_BLOCK_MS = 5 * 60 * 1000, PROBE_TIMEOUT_LIMIT = 2;





const statState = { pending: new Map(), timeouts: new Map(), blockedUntil: new Map() };
function statWithTimeout(target, timeoutMs) {
  const blocked = statState.blockedUntil.get(target) || 0;
  if (blocked > Date.now()) return Promise.resolve(null);   
  const inflight = statState.pending.get(target);
  if (inflight) return inflight;   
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
  if (blocked > Date.now()) return Promise.resolve(null);   
  const inflight = probeState.pending.get(mount);
  if (inflight) return inflight;   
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
    let cands = [];   
    if (process.platform === "linux") {
      cands = parseProcMounts(fs.readFileSync("/proc/self/mounts", "utf8")).map((r) => ({ device: r.device, mount: r.mount, roles: [] }));
    } else if (process.platform === "darwin") {
      const df = await runCmd("df", ["-klP"], 4000);
      if (df.error) return { state: "error", err: "df unavailable", vols: [] };
      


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
      const avail = st.bavail * st.bsize;   
      vols.push({
        id: c.mount, name: volNameOf(c.mount), mount: c.mount,
        role: c.roles.indexOf("project") >= 0 && cfg.projectVol !== false ? "project" : c.roles.indexOf("system") >= 0 && cfg.systemVol !== false ? "system" : "other",
        roles: c.roles.slice(),
        total, used: Math.max(0, (st.blocks - st.bfree) * st.bsize), avail,
        free_pct: total > 0 ? r1(avail / total * 100) : null,
        dev: c.device || null,
      });
    }
    if (process.platform === "darwin") markDarwinContainer(vols);   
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

 











var RC_SYS_CMD = {
  run: runCmd,
  readText: function (p) { return fsp.readFile(p, "utf8"); },
  listDir: function (p) { return fsp.readdir(p); },
};
function rcSysIo() {
  try {
    const I = typeof module !== "undefined" && module.exports && module.exports._internals;
    if (I && I.rcSysCmd && typeof I.rcSysCmd === "object") return I.rcSysCmd;   
  } catch (e) { }
  return RC_SYS_CMD;
}
const RC_SYS_RETRY_MS = 600000;   



const RC_WIN_CIM = {
  



  network: "Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch '^Loopback|^isatap|^TAP|^vEthernet' } | ForEach-Object { \"{0}|{1}|{2}\" -f $_.Name, $_.BytesReceivedPersec, $_.BytesSentPersec }",
  diskIo: "Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -ne '_Total' } | ForEach-Object { \"{0}|{1}|{2}\" -f $_.Name, $_.DiskReadBytesPersec, $_.DiskWriteBytesPersec }",
  gpu: "Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -match 'engtype_3D' } | ForEach-Object { \"{0}|{1}\" -f $_.Name, $_.UtilizationPercentage }",
  battery: "Get-CimInstance Win32_Battery | ForEach-Object { \"{0}|{1}|{2}\" -f $_.EstimatedChargeRemaining, $_.BatteryStatus, $_.EstimatedRunTime }",
  os: "Get-CimInstance Win32_OperatingSystem | ForEach-Object { \"{0}\" -f $_.NumberOfProcesses }",
};
function rcRunCimWin(io, query) {
  

  return io.run("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; " + query], 5000);
}
function rcCimFailure(res) {
  if (res && !res.error && !String(res.stderr || "").trim()) return null;   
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




function rcSysRateDiff(ctx, items, keyA, keyB) {
  const cur = { clock: ctx.now, src: {} };
  for (const it of items) cur.src[it.id] = [it[keyA], it[keyB]];
  const prev = ctx.state.prev;
  ctx.state.prev = cur;
  if (!prev) return { loading: true };
  const mono = rcDelta(prev.clock, ctx.now, ctx.intervalMs);
  if (mono === null) return { loading: true };   
  const sec = mono / 1000;
  let a = 0, b = 0;
  const rows = [];
  for (const it of items) {
    const p = prev.src[it.id];
    let da = null, db = null;
    if (p) {
      const x = it[keyA] - p[0], y = it[keyB] - p[1];
      if (x >= 0 && y >= 0) { da = Math.round(x / sec); db = Math.round(y / sec); a += da; b += db; }   
    }
    rows.push({ row: it, da, db });
  }
  return { loading: false, a, b, rows };
}




function rcParseNetstatIbn(txt) {
  const out = [], seen = new Set();
  for (const line of String(txt || "").split("\n")) {
    const m = line.match(/^(\S+)\s+\d+\s+<Link#\d+>/);
    if (!m) continue;
    const id = m[1];
    if (!/^en\d+$/.test(id) || seen.has(id)) continue;   
    const t = line.slice(m[0].length).match(/\d+/g);
    if (!t || t.length < 7) continue;   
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
    if (t.length < 16) continue;   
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
  ifaces = ifaces.slice(0, 16);   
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
    const media = chunk.match(/\+-o\s+(.+?)\s+<class IOMedia/);   
    const name = media ? media[1] : "unknown";
    if (/^Apple Disk Image Media|^Apple UDIF/.test(name)) continue;   
    out.push({ id: name.slice(0, 40), readTotal: Number(rd[1]), writeTotal: Number(wr[1]) });
  }
  return out;
}
const RC_DISKSTATS_DEV = /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;   
function rcParseProcDiskstats(txt) {
  const out = [];
  for (const line of String(txt || "").split("\n")) {
    const t = line.trim().split(/\s+/);
    if (t.length < 10 || !RC_DISKSTATS_DEV.test(t[2])) continue;
    const rs = Number(t[5]), ws = Number(t[9]);   
    if (!isFinite(rs) || !isFinite(ws) || rs < 0 || ws < 0) continue;
    out.push({ id: t[2], readTotal: rs * 512, writeTotal: ws * 512 });
  }
  return out;
}
function rcParseCimPhysicalDisk(txt) {
  const out = [];
  for (const row of rcParseCimRows(txt, 3)) {
    if (row[0] === "_Total") continue;   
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
  devices = devices.slice(0, 16);   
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
  const pick = cards.indexOf("card0") >= 0 ? ["card0"] : cards;   
  const out = [];
  for (const c of pick) {
    const base = "/sys/class/drm/" + c + "/device/";
    let busy = NaN, memUsed = NaN, memTotal = NaN;
    try { busy = parseInt(await io.readText(base + "gpu_busy_percent"), 10); } catch (e) { }   
    if (!isFinite(busy)) continue;
    try { memUsed = parseInt(await io.readText(base + "mem_info_vram_used"), 10); } catch (e) { }
    try { memTotal = parseInt(await io.readText(base + "mem_info_vram_total"), 10); } catch (e) { }
    out.push({ id: c, model: "drm", util: Math.min(100, Math.max(0, busy)), memUsed: isFinite(memUsed) ? memUsed : null, memTotal: isFinite(memTotal) ? memTotal : null });
  }
  return out;
}




const RC_GPU_DEV_ARGS = ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"];
let rcGpuDevTick = null;   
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
    const res = await rcGpuDevUtilRead(ctx);   
    if (res.error) return { state: "error", reason: "ioreg-failed" };
    devices = rcParseIoregIoaccelerator(res.stdout);
    if (devices === null) return { state: "unavailable", reason: "no-gpu", retryMs: RC_SYS_RETRY_MS };
    if (!devices.length) return { state: "error", reason: "parse-failed" };   
  } else if (plat === "linux") {
    source = "sysfs-drm";
    devices = await rcGpuDevicesLinux(io);
    if (devices === null || !devices.length) return { state: "unavailable", reason: "no-gpu-sysfs", retryMs: RC_SYS_RETRY_MS };
  } else {
    source = "cim-gpu-engine";
    const res = await rcRunCimWin(io, RC_WIN_CIM.gpu);
    const fail = rcCimFailure(res);
    if (fail) return fail;
    let util = null;   
    for (const row of rcParseCimRows(res.stdout, 2)) {
      if (row[0].indexOf("engtype_3D") < 0) continue;   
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
      const c = Number(raw) / 1000;   
      if (!isFinite(c)) continue;
      const n = f.match(/^temp(\d+)_input$/)[1];
      let label = "";
      try { label = String(await io.readText(base + "temp" + n + "_label")).trim(); } catch (e) { }
      out.push({
        name: (label || chip + " temp" + n).slice(0, 40), c: r1(c),
        cpu: cpu && (!label || /Tctl|Tdie|Package/i.test(label)) ? true : undefined,
      });
      if (out.length >= 16) return out;   
    }
  }
  return out;
}
 
const RC_FF_PROBE_TIMEOUT_MS = 3000;   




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

 
function rcFfCleanName(raw) {
  return String(raw === undefined || raw === null ? "" : raw)
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

 
function rcFfValidTemp(v) {
  return typeof v === "number" && Number.isFinite(v) && v > -50 && v < 150;
}
function rcFfR1(n) {
  const v = r1(n);
  return v === 0 ? 0 : v;   
}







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
    if (entry.error !== undefined && entry.error !== null) continue;   
    const r = entry.result;
    if (type === "cpu") {
      if (!r || typeof r !== "object" || Array.isArray(r)) continue;   
      if (cpu === null && rcFfValidTemp(r.temperature)) cpu = rcFfR1(r.temperature);
    } else {
      if (!Array.isArray(r)) continue;
      for (const g of r) {
        if (!g || typeof g !== "object" || !rcFfValidTemp(g.temperature)) continue;   
        if (gpus.length >= 64) break;   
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
    if (out.length >= 16) break;   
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
    value: hasCpu ? parsed.cpu : sensors[0].c,   
    values: { sensors, primaryKind: hasCpu ? "cpu" : "gpu", sensorKind },
  };
  const quality = coverage === "cpu+gpu" ? (plat === "win32" ? "partial" : "") : "partial";   
  if (quality) out.quality = quality;
  if (ctx.details) out.detail = { sensors };
  return out;
}

async function rcSampleTemperatureSystem(ctx) {
  const io = rcSysIo();
  const plat = io.platform || ctx.platform || process.platform;
  if (plat === "linux") {   
    const sensors = await rcHwmonSensors(io);
    if (!sensors.length) return { state: "unavailable", reason: "no-sensor", unit: "celsius", retryMs: RC_SYS_RETRY_MS };
    const pick = sensors.find((s) => s.cpu === true) || sensors[0];   
    const out = { state: "ok", quality: "measured", unit: "celsius", value: pick.c, values: { sensors }, source: "hwmon" };
    if (ctx.details) out.detail = { sensors };
    return out;
  }
  return rcSampleTemperatureFastfetch(ctx, plat);
}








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
  if (k.CurrentCapacity === undefined) return null;   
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
  if (!bat) return null;   
  const root = "/sys/class/power_supply/" + bat + "/";
  const read = async (f) => { try { return String(await io.readText(root + f)).trim(); } catch (e) { return ""; } };
  const num = (s) => { if (!s) return null; const n = Number(s); return isFinite(n) ? n : null; };   
  const status = await read("status");
  let powerW = num(await read("power_now"));   
  if (powerW !== null) powerW = r1(powerW / 1e6);
  else {
    const v = num(await read("voltage_now")), a = num(await read("current_now"));   
    powerW = v !== null && a !== null ? r1(Math.abs(v * a) / 1e12) : null;
  }
  let external = null;   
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
    const res = await io.run("ioreg", ["-r", "-n", "AppleSmartBattery"], 4000);   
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
 







const RC_EL_WINDOW_MS = 2000;      
const RC_RETRY_STABLE = 600000;    
const RC_MAX_ROWS = 40;            
const RC_LINUX_CLK_TCK = 100;      
const RC_DIR_MAX_ENTRIES = 20000;  
const RC_DIR_MAX_DEPTH = 8;        
const RC_DIR_TIMEOUT_MS = 10000;   
const RC_DIR_CONCURRENCY = 4;      
 
const RC_USER_SUBDIRS = ["Cache", "Code Cache", "GPUCache", "Session Storage", "Local Storage", "IndexedDB"];
const RC_USER_LABELS = {
  "Cache": "网页缓存 / Web cache", "Code Cache": "代码缓存 / Code cache", "GPUCache": "GPU 缓存 / GPU cache",
  "Session Storage": "会话存储 / Session storage", "Local Storage": "本地存储 / Local storage", "IndexedDB": "IndexedDB",
};


var RC_EL = {
  app: undefined,        
  metrics: null,         
  metricsGen: 0,
  probe: null,           
  probeGen: 0,
  scanFs: null,          
  ps: null,              
  platform: null,        
  here: null,            
  pluginCache: null,     
  tree: null,            
  treePending: null,     
  treeErr: null,          
  treeGen: 0,            
  treeProbe: null,       
  rootPid: null,         
  python: null,          
  pythonCmd: null,       
  pythonCmdPending: null, 
  rusageWorker: null,    
  rusageWorkerLastErr: null, 
  rusageSpawn: null,     
  scanTimeoutMs: null,   
  collectors: null,      
  hostDbFile: null,      
};
var RC_EV = { h: null, enabled: false };   
function rcFs() { return RC_EL.scanFs || fsp; }
function rcPathJoin() {
  const parts = [];
  for (let i = 0; i < arguments.length; i++) { const s = String(arguments[i] || ""); if (s) parts.push(s); }
  return parts.length ? parts.join("/").replace(/\/{2,}/g, "/") : "";
}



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
  try { p95 = h.percentile(95) / 1e6; } catch (e) { p95 = null; }   
  try { max = h.max / 1e6; } catch (e) { max = null; }
  try { h.reset(); } catch (e) { }
  if (count === 0) return { p95: null, max: null, empty: true };   
  return { p95: typeof p95 === "number" && isFinite(p95) ? p95 : null, max: typeof max === "number" && isFinite(max) ? max : null, empty: false };
}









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
      if (code === "ENOENT" || code === 3 || code === "3" || code === 9009 || code === "9009") probe.helperState = "no-helper";   
      else { probe.failed = true; probe.helperReason = "helper-failed"; }   
    } else {
      const rows = res ? rcParseWinProbe(res.stdout) : null;
      if (!rows || (!rows.size && kids.length)) { probe.failed = true; probe.helperReason = "parse-failed"; }   
      else for (const kid of kids) {
        const row = rows.get(kid.pid);
        if (!row) continue;   
        if (kid.born !== null && Math.abs(row.bornMs - kid.born) > RC_WIN_PID_TOL_MS) { probe.reused.push(kid.pid); continue; }   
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
    if (probe.reused && probe.reused.indexOf(kid.pid) >= 0) row.reused = true;   
    rows.push(row);
  }
  rows.sort((a, b) => (b.cpu || 0) - (a.cpu || 0));
  return rows.slice(0, RC_MAX_ROWS);
}






const RC_PS_TREE_ARGS = ["-axo", "pid=,ppid=,rss=,cputime=,lstart=,comm="];
const RC_NETTOP_ARGS = ["-P", "-L", "1", "-x", "-J", "bytes_in,bytes_out"];
const RC_TREE_MAX = 2048;          
const RC_RETRY_HELPER = 60000;     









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



const RC_WIN_PID_TOL_MS = 5000;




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


function rcRusageWorkerKill(w) {
  const child = w.child;
  w.child = null;
  w.buf = "";
  w.closed = true;
   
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
  return Math.min(30000 * Math.pow(2, Math.max(0, failures)), 300000);   
}
function rcRusageWorkerSpawn(cmd) {
  return new Promise((resolve) => {
    let child = null;
    try {
      const spawnFn = RC_EL.rusageSpawn || require("child_process").spawn;   
      child = spawnFn(cmd, ["-B", "-I", "-c", RC_PY_RUSAGE_WORKER], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (e) { resolve({ spawnErr: e }); return; }
    if (!child || !child.stdout || typeof child.on !== "function") { resolve({ spawnErr: new Error("no child") }); return; }
    const w = rcRusageWorkerState();
    w.child = child;
    w.buf = "";
    w.closed = false;
    


    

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
    


    child.on("error", (e) => {
      if (w.child !== child) return;
      w.child = null;
      w.closed = true;
      w.lastErrCode = (e && e.code) || "helper-failed";   
      if (w.wait) { const r = w.wait; w.wait = null; r("exit", { code: e && e.code }); }
      else { w.failures++; w.nextSpawnAt = Date.now() + rcRusageBackoffMs(w.failures); }
    });
    resolve({ child });
  });
}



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
      if (end < 0) return;   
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
    w.wait("data");   
  });
}





async function rcRusageRead(pidLine) {
  if (RC_EL.ps) {   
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
      if (!rcRusageWorkerAlive()) {   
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
    if (spawnErr) return { stdout: "", error: spawnErr };   
  }
   
  return rcElRun(await rcPythonCmd(), ["-B", "-I", "-c", RC_PY_RUSAGE, pidLine], 4000);
}
 
async function rcElRun(cmd, args, timeoutMs) {
  if (RC_EL.ps) return RC_EL.ps(cmd, args, timeoutMs);
  return rcSysIo().run(cmd, args, timeoutMs);
}
 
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







const RC_PS_TOKEN = /(\S+)(\s+|$)/g;                       
const RC_PS_TIME = /^\d{1,2}:\d{2}:\d{2}$/;               
const RC_PS_YEAR = /^(?:\D*(?:19|20)\d{2}\D*)$/;          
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
    if (ends[end] < rest.length) return { ident: rest.slice(0, ends[end]).trim(), comm: rest.slice(ends[end]) };   
    break;
  }
  return { ident: "", comm: /^-(?:\s+|$)/.test(rest) ? rest.replace(/^-(?:\s+|$)/, "") : rest };   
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
 
function rcTreeCpuDelta(prevBase, curBase, monoMs, cores) {
  let totalSec = 0, counted = 0;
  const perPid = new Map();
  const dtSec = monoMs / 1000, n = cores || 1;
  for (const [key, cur] of curBase) {
    const before = prevBase ? prevBase.get(key) : null;
    if (!before) continue;
    const d = cur.cpuSec - before.cpuSec;
    if (!(d >= 0)) continue;   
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
 
function rcParseRusage(out) {
  const rows = new Map();
  for (const line of String(out || "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (m && Number(m[1]) > 0) rows.set(Number(m[1]), { read: Number(m[2]), write: Number(m[3]) });
  }
  return rows;
}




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


function rcParseGpuUsage(out) {
  const text = String(out || "");
  const starts = [];
  const re = /^[ \|]*\+-o /gm;
  let m;
  while ((m = re.exec(text)) !== null) starts.push(m.index);
  if (!starts.length) return null;
  const perPid = new Map();
  let creators = 0;   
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

 
async function rcSampleCpuElectron(ctx) {
  const metrics = rcElectronMetrics(ctx.now);
  if (metrics === null) return { state: "unavailable", unit: "percent", reason: "no-electron", retryMs: RC_RETRY_STABLE };
  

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
  if (!diff.counted) return { state: "loading", unit: "percent", values, coverage: rcTreeCoverage(snap) };   
  const dtSec = d / 1000;
  const pct = dtSec > 0 ? diff.totalSec / (dtSec * cores) * 100 : null;   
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
    if (typeof ws === "number" && isFinite(ws) && ws > 0) { workingSet += ws * 1024; procs++; }   
    const pb = p.memory.privateBytes;
    if (typeof pb === "number" && isFinite(pb) && pb > 0) privateBytes = (privateBytes || 0) + pb * 1024;   
  }
   
  const snap = await rcTreeProbe(ctx.now);
  let treeProcs = 0;
  for (const [pid, row] of snap.rows) {
    if (!snap.tree.has(pid) || snap.electron.has(pid)) continue;
    if (typeof row.rssKB === "number" && isFinite(row.rssKB) && row.rssKB > 0) { workingSet += row.rssKB * 1024; procs++; treeProcs++; }
  }
   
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
      cpu: perPid.has(p.pid) ? perPid.get(p.pid) : null,    
      rss: p.memory && typeof p.memory.workingSetSize === "number" && isFinite(p.memory.workingSetSize) ? p.memory.workingSetSize * 1024 : null,
      ageSec: typeof p.creationTime === "number" && isFinite(p.creationTime) && p.creationTime > 0 ? Math.max(0, Math.round((ctx.now.wallMs - p.creationTime) / 1000)) : null,
    });
  }
   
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
  let stop = "";   
  const capped = () => stop !== "";
  



  const fileKey = async (st, p) => {
    if (!st.ino) return "";
    if (Number.isSafeInteger(st.ino)) return (st.dev || 0) + ":" + st.ino;
    try {
      const b = p ? await F.lstat(p, { bigint: true }) : null;
      if (b && typeof b.ino === "bigint") return b.dev + ":" + b.ino;
    } catch (e) {   }
    return "";
  };
  const addFile = async (role, st, p) => {
    const key = await fileKey(st, p);
    if (key) { if (seenIno.has(key)) return; seenIno.add(key); }   
    if (typeof st.size === "number" && st.size > 0) { role.bytes += st.size; out.total += st.size; }
  };
  for (const r of kept) {   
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
      if (errCode !== "ENOENT") { role.bad = true; out.partial = true; }   
      return;
    }
    for (const d of dirents) {
      if (capped()) return;
      if (signal && signal.aborted) { stop = "aborted"; return; }
      const name = d && typeof d.name === "string" ? d.name : "";
      if (!name || name === "." || name === "..") continue;
      const full = rcPathJoin(task.path, name);
      if (exclude && exclude.has(full)) continue;
      if (typeof d.isSymbolicLink === "function" && d.isSymbolicLink()) { entries++; continue; }   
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
    const batch = queue.splice(0, concurrency);   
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
  const res = await rcScanDirs(roles, { fs: RC_EL.scanFs || undefined, signal: ctx.signal });   
  return { state: "ok", quality: "partial", unit: "bytes", value: res.total,
    values: { scanned: res.scanned, partial: res.partial || missing },
    coverage: "whitelisted-dirs", source: "getAppMetrics+fs",
    detail: ctx.details ? { dirs: res.dirs } : undefined };
}
 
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
      if (typeof before !== "number" || ticks < before) continue;   
      const pct = dtSec > 0 ? (ticks - before) / RC_LINUX_CLK_TCK / dtSec * 100 : 0;
      if (pct >= 0) { perPid.set(pid, r2(pct)); total += pct; }
    }
    return { state: "ok", quality: "partial", unit: "percent", value: r2(Math.max(0, total)), values,
      coverage: "attributable-processes", source: "procfs",
      detail: ctx.details ? { list: rcPlugRows(probe, perPid) } : undefined };
  }
  if (probe.platform === "win32") {
    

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
      if (typeof before !== "number" || sec < before) continue;   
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
    if (raw && typeof raw.rssKB === "number") { total += raw.rssKB * 1024; procs++; }   
    else if (raw && typeof raw.wsBytes === "number" && raw.wsBytes > 0) {   
      total += raw.wsBytes; procs++;
      priv = (priv || 0) + (raw.privBytes > 0 ? raw.privBytes : 0);
    }
  }
  const values = { procs };
  if (priv !== null) values.privateBytes = priv;   
  return { state: "ok", quality: "partial", unit: "bytes", value: total, values,
    coverage: "attributable-processes", source: probe.platform === "linux" ? "procfs" : probe.platform === "win32" ? "winapi" : "ps" };
}
async function rcSampleProcessesPlugin(ctx) {
   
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
 
function rcPluginCacheDir() {
  if (typeof RC_EL.pluginCache === "string") return RC_EL.pluginCache;
  let base = "";
  try {
    const env = process.env || {};
    base = typeof env.ZCODE_STORAGE_DIR === "string" && env.ZCODE_STORAGE_DIR ? env.ZCODE_STORAGE_DIR : rcPathJoin(os.homedir(), ".zcode");
  } catch (e) { return ""; }
  return base ? rcPathJoin(base, "cli", "plugins") : "";
}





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
   
  let topNames = null;
  try { topNames = await rcFs().readdir(here, { withFileTypes: true }); } catch (e) { topNames = null; }
  if (topNames) {
    for (const d of topNames) {
      const name = d && typeof d.name === "string" ? d.name : "";
      if (/^(\.pre-|\.tmp-)/.test(name)) {
        const full = rcPathJoin(here, name);
        exclude.add(full);
        roots.push({ id: "backups", label: "备份 / Backups", path: full, noDedup: true });   
      }
    }
  } else { partial = true; }
  const cacheDir = rcPluginCacheDir();
  if (cacheDir) {
    let st = null;
    try { st = await rcFs().lstat(cacheDir); } catch (e) { st = null; }
    if (st && typeof st.isDirectory === "function" && st.isDirectory()) roots.push({ id: "pluginCache", label: "插件缓存 / Plugin cache", path: cacheDir });
    else partial = true;   
  } else { partial = true; }
  const res = await rcScanDirs(roots, { fs: RC_EL.scanFs || undefined, exclude, signal: ctx.signal });   
  partial = partial || res.partial;
  const dirs = res.dirs.slice();
  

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
  ctx.state.prev = { clock: ctx.now, tx: cur.tx, rx: cur.rx };   
  const d = prev ? rcDelta(prev.clock, ctx.now, ctx.intervalMs) : null;
  if (!prev || !d) return { state: "loading", unit: "bytes/s", values: { rxTotal: cur.rx, txTotal: cur.tx } };
  const dtSec = d / 1000;
  const rx = cur.rx - prev.rx, tx = cur.tx - prev.tx;
  if (rx < 0 || tx < 0) return { state: "loading", unit: "bytes/s",   
    values: { rxTotal: cur.rx, txTotal: cur.tx } };
  return { state: "ok", quality: "partial", unit: "bytes/s",
    values: { rx: Math.round(rx / dtSec), tx: Math.round(tx / dtSec),
      rxTotal: cur.rx, txTotal: cur.tx },
    coverage: "owned-request-layer", source: "owned-requests" };
}
async function rcSampleDiskIoPlugin(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform === "win32") {
    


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
      if (!before) continue;   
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
    try { txt = await F.readFile("/proc/" + kid.pid + "/io", "utf8"); } catch (e) { txt = null; }   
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



async function rcSampleNetworkElectron(ctx) {
  const platform = rcPlatformOf(ctx);
  if (platform !== "darwin") return { state: "unavailable", unit: "bytes/s", reason: "no-process-traffic", retryMs: RC_RETRY_STABLE };
  const snap = await rcTreeProbe(ctx.now);
  if (!snap.tree.size) return { state: "unavailable", unit: "bytes/s", reason: "no-process-tree", retryMs: RC_RETRY_STABLE };
   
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
  if (!diff.deltas.size) return { state: "loading", unit: "bytes/s", values };   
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
    

    const res = await rcRusageRead(Array.from(snap.tree).join(","));
    if (res.error) {
      const code = res.error && res.error.code;
      if (code === "ENOENT" || code === 3 || code === "3") return { state: "unavailable", unit: "bytes/s", reason: "no-helper", retryMs: RC_RETRY_HELPER };   
      if (code === 4 || code === "4") return { state: "unavailable", unit: "bytes/s", reason: "helper-mismatch", retryMs: RC_RETRY_HELPER };   
      return { state: "error", reason: "helper-failed" };
    }
    for (const [pid, r] of rcParseRusage(res.stdout)) cur.set(pid, r);
  } else {
    const F = rcFs();
    for (const pid of snap.tree) {
      let txt = null;
      try { txt = await F.readFile("/proc/" + pid + "/io", "utf8"); } catch (e) { txt = null; }   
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
  if (!diff.deltas.size) return { state: "loading", unit: "bytes/s", values };   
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
  

  const diff = rcPidCountersDiff(prev.rows, rows, ["ns"]);
  if (!diff.deltas.size) return { state: "loading", unit: "percent", values };   
  const dAll = diff.sum.ns;
  let dTree = 0;
  for (const [pid, x] of diff.deltas) if (snap.tree.has(pid)) dTree += x.ns;
  if (dAll === 0) return { state: "ok", quality: "partial", unit: "percent", value: 0, values, coverage: "gpu-time-share", source: "ioreg-userclient" };   
  if (deviceUtil === null) return { state: "error", reason: "ioreg-failed", values };
  return { state: "ok", quality: "partial", unit: "percent", value: r1(Math.min(100, Math.max(0, dTree / dAll * deviceUtil))), values,
    coverage: "gpu-time-share", source: "ioreg-userclient" };
}
 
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
   
  { key: "network:electron", group: "pnet", timeoutMs: 9000, run: rcSampleNetworkElectron },
  { key: "diskIo:electron", group: "io", timeoutMs: 6000, run: rcSampleDiskIoElectron },
  { key: "gpu:electron", group: "gpu", timeoutMs: 5000, run: rcSampleGpuElectron },
]);




(function () {
  const relay = rcRelay();
  try { if (relay.electron && typeof relay.electron.rusageRelease === "function") relay.electron.rusageRelease(); } catch (e) { }
  if (typeof relay.startedAt !== "number" || !(relay.startedAt > 0)) relay.startedAt = Date.now();
  RC_EL.collectors = RC_COLLECTORS;
  RC_EL.ev = RC_EV;   
  RC_EL.rusageRelease = rcRusageRelease;   
  relay.electron = RC_EL;
})();
 
 
function createSysmonClient(opts) {
  const onFrame = typeof (opts && opts.onFrame) === "function" ? opts.onFrame : null;
  const log = (opts && opts.log) || (() => { });
   
  const memFn = (opts && typeof opts.memFn === "function") ? opts.memFn : sampleMem;
  const diskFn = (opts && typeof opts.diskFn === "function") ? opts.diskFn : sampleDisk;
   
  const collectors = (opts && Array.isArray(opts.collectors)) ? opts.collectors : RC_COLLECTORS;
  

  const fastfetchOpt = opts && (typeof opts.fastfetch === "object" || typeof opts.fastfetch === "function") ? opts.fastfetch : null;
  const resolveFastfetch = () => {
    if (!fastfetchOpt) return null;
    if (typeof fastfetchOpt === "function") {
      try { const v = fastfetchOpt(); return v && typeof v === "object" ? v : null; } catch (e) { return null; }
    }
    return fastfetchOpt;
  };
  

  RC_EL.hostDbFile = opts && typeof opts.hostDbFile === "function" ? opts.hostDbFile : null;   
  let cfg = normalizeSysmonConfig(null);
  let rc = null;   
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
  




  let hidden = false;
  const memDivisor = clampInt(opts && opts.memTickDivisor, 1, 8,
    opts && typeof opts.memFn === "function" ? 1 : (MEM_SUBPROCESS ? 2 : 1));
  let memTickParity = 0;
  const cpuIntervalMs = () => (hidden ? Math.max(cfg.intervalMs, HIDDEN_MIN_MS) : cfg.intervalMs);
  


  const groupIntervalOf = (group) => { const base = rcInterval(rc, group); return hidden ? Math.max(base, HIDDEN_MIN_MS) : base; };
   
  const samples = {};   
  const collectorState = {};   
  const runState = {};   
  let extraTickSeq = 0;  
  const extraTimers = {}, extraBusy = {}, extraGen = {}, extraSig = {}, extraAcs = {};
  let v2Gen = 0, v2Seq = 0, flushTimer = null, flushPending = false;

  const buildFrame = () => {
    lastFrame = {
      v: 1, ts: Date.now(),
      cpu: lastCpu || { state: "loading", pct: null, cores: null, load: null },
      mem: lastMem || { state: "loading" },
      disk: lastDisk || { state: "loading", vols: [] },
    };
    if (rc) lastFrame.v2 = packV2(lastFrame.ts);   
    return lastFrame;
  };
  const emit = () => {
    if (!subscribed || disposed || !onFrame) return;
    try { onFrame(buildFrame()); } catch (e) { log("sysmon onFrame failed:", (e && e.message) || e); }
    armFlushWindow();
  };
  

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
  



  const kick = (force) => { cpuTick(undefined, force); diskTick(); };

   
  

  const rcV1MemSource = () => {
    const p = (typeof RC_EL === "object" && RC_EL && typeof RC_EL.platform === "string" && RC_EL.platform) || process.platform;
    if (p === "darwin") return "vm_stat";
    if (p === "linux") return "procfs";
    if (p === "win32") return "os.totalmem";
    return "";
  };
  

  const syncV1Samples = () => {
    if (lastCpu) samples["cpu:system"] = mkSample("cpu", "system", { state: lastCpu.state, sampledAt: lastCpu.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "percent", value: lastCpu.pct, values: { cores: lastCpu.cores, load: lastCpu.load }, source: "os.cpus" });
    if (lastMem) samples["memory:system"] = mkSample("memory", "system", { state: lastMem.state, sampledAt: lastMem.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "bytes", reason: lastMem.err, source: rcV1MemSource(),
      value: typeof lastMem.used === "number" ? lastMem.used : null,
      values: { total: lastMem.total, used: lastMem.used, avail: lastMem.avail, pct: lastMem.pct, wired: lastMem.wired, swapTotal: lastMem.swap_total, swapUsed: lastMem.swap_used } });
    if (lastDisk) samples["storage:system"] = mkSample("storage", "system", { state: lastDisk.state, sampledAt: lastDisk.sampledAt, sampleIntervalMs: cfg.diskIntervalMs, unit: "bytes", reason: lastDisk.err, source: "statfs" });
     
    if (lastCpu) samples["performance:system"] = Array.isArray(lastCpu.load)
      ? mkSample("performance", "system", { state: "ok", sampledAt: lastCpu.sampledAt, sampleIntervalMs: cfg.intervalMs, unit: "load", value: lastCpu.load[0], values: { load1: lastCpu.load[0], load5: lastCpu.load[1], load15: lastCpu.load[2] }, source: "os.loadavg" })
      : mkSample("performance", "system", { state: "unavailable", sampledAt: lastCpu.sampledAt, unit: "load", reason: "platform-unsupported", source: "os.loadavg" });
  };
  



  const RC_STATIC = {
    "gpu:electron": ["unavailable", "no-attribution"], "gpu:plugin": ["unavailable", "no-attribution"],
    "network:electron": ["unavailable", "no-process-traffic"], "diskIo:electron": ["unavailable", "no-process-io"],
    "temperature:electron": ["notApplicable", "scope-not-applicable"], "temperature:plugin": ["notApplicable", "scope-not-applicable"],
    "battery:electron": ["notApplicable", "scope-not-applicable"], "battery:plugin": ["notApplicable", "scope-not-applicable"],
  };
  const CAP_OF = { ok: "available", error: "error", unavailable: "unavailable", notApplicable: "notApplicable" };
   
  const packV2 = (ts, noSeq) => {
    const s = {}, caps = {};
    for (const key of Object.keys(samples)) {
      const sample = samples[key];
      const cap = sample.state === "ok" ? (sample.quality === "partial" ? "partial" : "available") : CAP_OF[sample.state];
      if (cap) caps[key] = cap;   
      if (!rcNeeds(rc, key)) continue;   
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
      


      if (caps[key] === undefined) caps[key] = CAP_OF[RC_STATIC[key][0]];
      if (s[key] || !rcNeeds(rc, key)) continue;
      s[key] = { state: RC_STATIC[key][0], sampledAt: ts, reason: RC_STATIC[key][1] };
    }
    const v2 = { v: 2, gen: v2Gen, seq: noSeq ? v2Seq : ++v2Seq, ts, caps, s };
    if (rc.details && JSON.stringify(v2).length > RC_FRAME_SOFT) {
      for (const key of Object.keys(v2.s)) delete v2.s[key].detail;   
    }
    return v2;
  };
  const neededKey = (key) => rcNeeds(rc, key);
  const collectorsOf = (group) => collectors.filter((c) => c && c.group === group && neededKey(c.key));
  const groupSig = (group) => collectorsOf(group).map((c) => c.key).join(",") + "@" + rcInterval(rc, group);
  const stopGroup = (group) => { if (extraTimers[group]) { clearTimeout(extraTimers[group]); delete extraTimers[group]; } };
  

  const stopExtras = () => {
    for (const group of RC_EXTRA_GROUPS) stopGroup(group);
    if (typeof rcRusageRelease === "function") { try { rcRusageRelease(); } catch (e) { } }
  };
  const storeSample = (key, sample) => {
    const prev = samples[key];
    if (prev && typeof prev.sampledAt === "number" && sample.sampledAt < prev.sampledAt) return;   
    samples[key] = sample;
  };
  



  const runOne = async (c, generation, tickId) => {
    const now = rcClock();
    const rs = runState[c.key] || (runState[c.key] = { failures: 0, nextAt: 0 });
    if (now.wallMs < rs.nextAt) return;   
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
        tick: tickId,   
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
      if (ac) { try { ac.abort(); } catch (e) { } }   
      return;   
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
    if (generation !== extraGen[group]) { if (subscribed) runExtra(group); return; }   
    if (!subscribed) return;
    markDirty();
    if (extraTimers[group]) return;
    extraTimers[group] = setTimeout(() => { delete extraTimers[group]; runExtra(group); }, groupIntervalOf(group));
    if (extraTimers[group] && typeof extraTimers[group].unref === "function") extraTimers[group].unref();
  };
  

  const syncExtras = () => {
    if (!subscribed || disposed) { stopExtras(); return; }
    for (const group of RC_EXTRA_GROUPS) {
      const sig = groupSig(group);
      if (sig === extraSig[group] && (extraTimers[group] || extraBusy[group])) continue;
      extraSig[group] = sig;
      stopGroup(group);
      if (sig.charAt(0) === "@") continue;   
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
  



  const evGateWanted = () => !!(rc && subscribed && !disposed && rcNeeds(rc, "cpu:electron")
    && (extraTimers.sys || extraBusy.sys));
  const syncEvGate = () => {
    if (typeof rcEvEnsure !== "function" || typeof rcEvDisable !== "function") return;
    if (evGateWanted()) rcEvEnsure();
    else rcEvDisable();
  };

  return {
    

    setHidden(want) {
      want = !!want;
      const was = hidden;
      hidden = want;
      if (disposed || !subscribed || was === want || !cpuTimer) return;
      clearTimeout(cpuTimer);
      cpuTimer = null;
      if (want) schedCpu();
      else { cpuTick(undefined, true); kickExtras(); }   
    },
    setSubscribed(want) {
      want = !!want;
      if (disposed || want === subscribed) return;
      subscribed = want;
      if (subscribed) {
        prevCpuTicks = null;   
        v2Gen++;   
        kick(true);            
        syncExtras();
        syncEvGate();
      } else {
        cpuGeneration++;
        diskGeneration++;
        stopTimers();   
        syncExtras();   
        syncEvGate();   
      }
    },
    applyConfig(rawCfg, rawProjectPath) {
      let cpuChanged = false, cpuNeeded = null, diskChanged = false, diskIntervalChanged = false;
       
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
      syncEvGate();   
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
      if (subscribed && !disposed) { kick(true); kickExtras(); }   
    },
    invalidateGroup,
    view() { return lastFrame; },
     
    samples() { return Object.assign({}, samples); },
    capabilities() {
      if (!rc) return {};
      return packV2(Date.now(), true).caps;   
    },
    dispose() {
      disposed = true;
      subscribed = false;
      stopTimers();
      stopExtras();
      for (const group of RC_EXTRA_GROUPS) abortGroupAcs(group);
      syncEvGate();   
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      flushPending = false;
      lastFrame = null;
    },
  };
}

module.exports = {
  createSysmonClient,
  normalizeSysmonConfig,
  unionRc,   
  normalizeRc,
   
  _internals: {
    cpuUsageFromTicks, cpuSnapshot, loadavgOr,
    parseMemInfo, parseSwapusage, parseVmStat, readSwap, memFromVmStat,
    parseProcMounts, parseDfLocal, longestMountPrefix, pickProjectMount, volNameOf, pathDriveMount, statfsWithTimeout,
    sampleMem, sampleDisk, pickVolumes, resolveProjectMount, statWithTimeout, darwinVolAllowed, apfsContainerOf, markDarwinContainer,
     
    mkSample, rcClean, rcDelta, rcClock, rcNeeds, rcInterval, rcRcSig, rcRelay,
    RC_METRICS, RC_SCOPES, RC_GROUPS, RC_EXTRA_GROUPS,
     
    rcFastfetchParse, rcFastfetchFacade: undefined,
     
    rcParsePsCpuSec, rcBaseName, rcTreeFromRows, rcParsePsTree, rcParseProcStatRow, rcTreeCpuBase, rcTreeCpuDelta,
    rcParseNettop, rcParseRusage, rcParseGpuUsage, rcPidCountersDiff, RC_PY_RUSAGE, RC_PY_RUSAGE_WORKER,
    rcPythonCmd, rcRusageRead, rcRusageRelease, rcRusageWorkerAlive,
    LIMITS: { CPU_DEFAULT_MS, DISK_DEFAULT_MS, CPU_MIN_MS, CPU_MAX_MS, DISK_MIN_MS, DISK_MAX_MS, MAX_VOLS, HIDDEN_MIN_MS, SWAP_CACHE_MS },
  },
};
