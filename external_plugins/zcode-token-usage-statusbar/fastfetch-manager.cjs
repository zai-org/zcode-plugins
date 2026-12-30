"use strict";

/**
 * Fastfetch 可选硬件传感器增强 — 主进程安装与运行时管理器（热换单文件模块）
 * 契约：fastfetch-sensor-enhancement.md（git 历史）（含修订 v2）
 * 零第三方依赖，仅使用 Node.js 标准库。
 */

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const os = require("node:os");
const https = require("node:https");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const { spawn, execFile } = require("node:child_process");

const API_VERSION = 1;

const ERROR_CODES = Object.freeze({
  NETWORK_TIMEOUT: "network-timeout",
  NETWORK_FAILED: "network-failed",
  CHECKSUM_MISMATCH: "checksum-mismatch",
  ARCHIVE_INVALID: "archive-invalid",
  UNSUPPORTED_PLATFORM: "unsupported-platform",
  ARCHITECTURE_MISMATCH: "architecture-mismatch",
  VERSION_MISMATCH: "version-mismatch",
  EXECUTION_FAILED: "execution-failed",
  PERMISSION_LIMITED: "permission-limited",
  CANCELLED: "cancelled",
  USER_DECLINED: "user-declined",
  TOO_LATE: "too-late",
  STALE_OPERATION: "stale-operation",
  BUSY: "busy",
  DISK_SPACE: "disk-space",
  READ_ONLY_PATH: "read-only-path",
  INTEGRITY_FAILED: "integrity-failed",
  MANIFEST_UNAPPROVED: "manifest-unapproved",
  NOT_INSTALLED: "not-installed",
  DEPENDENCY_UNAVAILABLE: "dependency-unavailable",
});

function deepFreeze(obj) {
  if (!obj || typeof obj !== "object") return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

const LICENSE_SHA256 = "f30fab2451411172d78522346e91eae63ef1ea11c3487bc9acd0a68acd8c9571";

const MANIFEST = deepFreeze({
  schemaVersion: 1,
  approved: true,
  repository: "fastfetch-cli/fastfetch",
  version: "2.72.0",
  tag: "2.72.0",
  commit: "27b8f8bb21f19241b7b68f79af49f35ad61f4edc",
  releaseId: 461339180,
  publishedAt: "2026-11-28T05:58:37Z",
  downloadBaseUrl: "https://github.com/fastfetch-cli/fastfetch/releases/download/2.72.0/",
  allowedDownloadHosts: [
    "github.com",
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
  ],
  assets: {
    "win32-x64": {
      id: "win32-x64",
      enabled: true,
      name: "fastfetch-windows-amd64.zip",
      size: 1515589,
      sha256: "97f71d460f514acb8405aa861e7a957b8378d79f91ce17adfb1193e32a6b4038",
      binaryName: "fastfetch.exe",
      runtimeFiles: [
        {
          archivePath: "fastfetch.exe",
          installName: "fastfetch.exe",
          size: 2224432,
          sha256: "3be67fb80881ad3821170504899dcd0f7e1ce642c9ad790b8fc07891ffca437c",
          mode: 0o755,
          executable: true,
        },
        {
          archivePath: "LICENSE",
          installName: "LICENSE",
          size: 1112,
          sha256: LICENSE_SHA256,
          mode: 0o644,
          executable: false,
        },
      ],
    },
    "win32-arm64": {
      id: "win32-arm64",
      enabled: true,
      name: "fastfetch-windows-aarch64.zip",
      size: 1420886,
      sha256: "0ea242ab86978c0a8faab0e836160f86c1dee95eecd62596a374aae797815e1d",
      binaryName: "fastfetch.exe",
      runtimeFiles: [
        {
          archivePath: "fastfetch.exe",
          installName: "fastfetch.exe",
          size: 1957688,
          sha256: "6686a37cb6b3c5071b104b1cd331031f055fbf469d643652e4d99d5fb872ec53",
          mode: 0o755,
          executable: true,
        },
        {
          archivePath: "LICENSE",
          installName: "LICENSE",
          size: 1112,
          sha256: LICENSE_SHA256,
          mode: 0o644,
          executable: false,
        },
      ],
    },
    "darwin-universal": {
      id: "darwin-universal",
      enabled: true,
      name: "fastfetch-macos-universal.zip",
      size: 2120897,
      sha256: "275723951b5ab6127991e98a7270864a0e513367409b78fc7dba3a3aa78f5955",
      binaryName: "fastfetch",
      runtimeFiles: [
        {
          archivePath: "fastfetch-macos-universal/usr/bin/fastfetch",
          installName: "fastfetch",
          size: 3933664,
          sha256: "b6c8d07835df3bf4003177f4414c086eaa851159e3bec6c0395bc0bf5bb1cf05",
          mode: 0o755,
          executable: true,
        },
        {
          archivePath: "fastfetch-macos-universal/usr/share/licenses/fastfetch/LICENSE",
          installName: "LICENSE",
          size: 1112,
          sha256: LICENSE_SHA256,
          mode: 0o644,
          executable: false,
        },
      ],
    },
  },
});

const SENSOR_CONFIG_FULL = JSON.stringify({
  logo: { type: "none" },
  display: { pipe: true, stat: false },
  general: { detectVersion: false },
  modules: [
    { type: "cpu", temp: true },
    { type: "gpu", temp: true, driverSpecific: false },
  ],
});

const SENSOR_CONFIG_GPU = JSON.stringify({
  logo: { type: "none" },
  display: { pipe: true, stat: false },
  general: { detectVersion: false },
  modules: [
    { type: "gpu", temp: true, driverSpecific: false },
  ],
});

const MAX_ARCHIVE_ENTRIES = 512;
const MAX_SINGLE_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 200;
const MAX_STDOUT_BYTES = 1024 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const INSTALL_VERSION_TIMEOUT_MS = 8000;
const INSTALL_SAMPLE_TIMEOUT_MS = 15000;
// 等锁 helper 回就绪行的上限：与 plugin-updater.cjs 的更新锁一致取 10s。Windows 上解释器首次冷启动（Defender 扫描）
// 在 CI 上实测 3.5s 以上、偶发超过 5s——取 5s 会把慢机器上的首次安装误判成 dependency-unavailable
const LOCK_ACQUIRE_TIMEOUT_MS = 10000;
const LOCK_RELEASE_TIMEOUT_MS = 3000;
const PROBE_BARRIER_TIMEOUT_MS = 4000;   // 必须 > 探测寿命（DEFAULT_PROBE_TIMEOUT_MS + SIGKILL 宽限 500ms）
const DETECT_COOLDOWN_MS = 5000;
const PROGRESS_THROTTLE_MS = 250;
const WIN_RENAME_DELAYS = [100, 200, 300, 500, 800];
const VERSION_DIR_RE = /^versions\/[A-Za-z0-9._-]+$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const INSTALL_NAME_RE = /^[A-Za-z0-9._-]+$/;
const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\.|$)/i;
const WIN_ILLEGAL_CHARS_RE = /[<>"|?*]/;
const WIN_SYSROOT_RE = /^[A-Za-z]:\\[^<>:"|?*]+$/;
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true });

// =============================================================================
// 工具函数：CRC32（纯 JS，不依赖 zlib.crc32）、SHA256、随机 ID、重试
// =============================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc, buf) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function crc32(buf) {
  return crc32Update(0, buf);
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

const SENSOR_CONFIG_FULL_SHA256 = sha256Buffer(Buffer.from(SENSOR_CONFIG_FULL));
const SENSOR_CONFIG_GPU_SHA256 = sha256Buffer(Buffer.from(SENSOR_CONFIG_GPU));

async function sha256File(filePath, fsPromises = fsp) {
  const hash = crypto.createHash("sha256");
  const fh = await fsPromises.open(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(65536);
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  return hash.digest("hex");
}

function randomId(randomBytesImpl = crypto.randomBytes) {
  return randomBytesImpl(16).toString("hex");
}

function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") t.unref();
  });
}

async function retryWinBusy(fn, delays = WIN_RENAME_DELAYS) {
  let lastErr;
  for (let i = 0; i <= delays.length; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = err && err.code;
      if ((code !== "EPERM" && code !== "EBUSY") || i === delays.length) {
        throw err;
      }
      await sleep(delays[i]);
    }
  }
  throw lastErr;
}

function mapFsError(err) {
  const code = err && err.code;
  if (code === "ENOSPC") return ERROR_CODES.DISK_SPACE;
  if (code === "EACCES" || code === "EROFS" || code === "EPERM") return ERROR_CODES.READ_ONLY_PATH;
  return ERROR_CODES.EXECUTION_FAILED;
}

// =============================================================================
// 清单校验与平台映射
// =============================================================================
function validateManifest(manifest = MANIFEST) {
  if (!manifest || typeof manifest !== "object") {
    return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: "missing manifest" };
  }
  if (manifest.approved !== true) {
    return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: "not approved" };
  }
  if (typeof manifest.version !== "string" || !manifest.version || typeof manifest.tag !== "string" || !manifest.tag) {
    return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: "missing version/tag" };
  }
  if (typeof manifest.commit !== "string" || !COMMIT_SHA_RE.test(manifest.commit)) {
    return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: "invalid commit" };
  }
  if (typeof manifest.downloadBaseUrl !== "string" || !manifest.downloadBaseUrl.startsWith("https://github.com/fastfetch-cli/fastfetch/releases/download/")) {
    return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: "invalid base url" };
  }
  if (!manifest.assets || typeof manifest.assets !== "object") {
    return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: "missing assets" };
  }
  for (const [id, asset] of Object.entries(manifest.assets)) {
    if (!asset || typeof asset !== "object") {
      return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: `bad asset ${id}` };
    }
    if (typeof asset.name !== "string" || !asset.name || !Number.isInteger(asset.size) || asset.size <= 0) {
      return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: `bad size ${id}` };
    }
    if (typeof asset.sha256 !== "string" || !SHA256_RE.test(asset.sha256)) {
      return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: `bad sha256 ${id}` };
    }
    if (!Array.isArray(asset.runtimeFiles) || asset.runtimeFiles.length === 0) {
      return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: `empty runtimeFiles ${id}` };
    }
    for (const rf of asset.runtimeFiles) {
      if (
        !rf || typeof rf.archivePath !== "string" || !rf.archivePath ||
        typeof rf.installName !== "string" || !rf.installName ||
        !INSTALL_NAME_RE.test(rf.installName) || rf.installName === "." || rf.installName === ".." ||
        !Number.isInteger(rf.size) || rf.size <= 0 ||
        typeof rf.sha256 !== "string" || !SHA256_RE.test(rf.sha256)
      ) {
        return { ok: false, errorCode: ERROR_CODES.MANIFEST_UNAPPROVED, detail: `bad runtimeFile in ${id}` };
      }
    }
  }
  return { ok: true };
}

function resolveTarget(opts = {}) {
  const platform = opts.platform || process.platform;
  const arch = opts.arch || process.arch;
  const osRelease = opts.osRelease !== undefined ? opts.osRelease : os.release();
  const manifest = opts.manifest || MANIFEST;
  const allowUnverifiedTargets = opts.allowUnverifiedTargets === true;

  const check = validateManifest(manifest);
  if (!check.ok) {
    return { os: platform, arch, target: null, asset: null, supported: false, reason: "manifest-unapproved" };
  }

  if (platform === "linux") {
    return { os: platform, arch, target: null, asset: null, supported: false, reason: "linux-hwmon" };
  }

  if (platform === "darwin") {
    const major = parseInt(String(osRelease || ""), 10);
    if (!Number.isFinite(major) || major < 24) {
      return { os: platform, arch, target: null, asset: null, supported: false, reason: "os-too-old" };
    }
    if (arch === "arm64" || arch === "x64") {
      const asset = manifest.assets["darwin-universal"];
      if (!asset || (!asset.enabled && !allowUnverifiedTargets)) {
        return { os: platform, arch, target: `darwin-${arch}`, asset: null, supported: false, reason: "target-disabled" };
      }
      return { os: platform, arch, target: `darwin-${arch}`, asset, supported: true, reason: null };
    }
    return { os: platform, arch, target: null, asset: null, supported: false, reason: "unknown-platform" };
  }

  if (platform === "win32") {
    if (arch === "x64") {
      const asset = manifest.assets["win32-x64"];
      if (!asset || (!asset.enabled && !allowUnverifiedTargets)) {
        return { os: platform, arch, target: "win32-x64", asset: null, supported: false, reason: "target-disabled" };
      }
      return { os: platform, arch, target: "win32-x64", asset, supported: true, reason: null };
    }
    if (arch === "arm64") {
      const asset = manifest.assets["win32-arm64"];
      if (!asset || (!asset.enabled && !allowUnverifiedTargets)) {
        return { os: platform, arch, target: "win32-arm64", asset: null, supported: false, reason: "target-disabled" };
      }
      return { os: platform, arch, target: "win32-arm64", asset, supported: true, reason: null };
    }
    return { os: platform, arch, target: null, asset: null, supported: false, reason: "unknown-platform" };
  }

  return { os: platform, arch, target: null, asset: null, supported: false, reason: "unknown-platform" };
}

// =============================================================================
// ZIP 安全解析与流式提取（零依赖，完整复刻安全门 + Data Descriptor 三方校验）
// =============================================================================
function validateEntryName(rawName) {
  if (typeof rawName !== "string" || rawName.length === 0) {
    return { ok: false, reason: "empty name" };
  }
  // 拒绝 NUL、C0/DEL 与 C1 控制字符
  for (let i = 0; i < rawName.length; i++) {
    const code = rawName.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return { ok: false, reason: "control char" };
    }
  }
  if (rawName.includes("\\")) {
    return { ok: false, reason: "backslash" };
  }
  if (rawName.startsWith("/")) {
    return { ok: false, reason: "absolute or UNC path" };
  }
  if (rawName.includes(":")) {
    return { ok: false, reason: "colon (drive or ADS)" };
  }
  if (WIN_ILLEGAL_CHARS_RE.test(rawName)) {
    return { ok: false, reason: "windows illegal char" };
  }

  const isDir = rawName.endsWith("/");
  const trimmed = isDir ? rawName.slice(0, -1) : rawName;
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty trimmed name" };
  }

  const parts = trimmed.split("/");
  const normParts = [];
  for (const seg of parts) {
    if (!seg || seg === "." || seg === "..") {
      return { ok: false, reason: "invalid path segment" };
    }
    if (seg.endsWith(".") || seg.endsWith(" ")) {
      return { ok: false, reason: "trailing dot or space" };
    }
    if (WIN_RESERVED_RE.test(seg)) {
      return { ok: false, reason: "windows reserved device name" };
    }
    normParts.push(seg.normalize("NFC").toLowerCase());
  }

  return {
    ok: true,
    isDir,
    cleanPath: trimmed,
    normKey: normParts.join("/"),
    normParts,
  };
}

function parseCentralDirectory(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "too small" };
  }

  // EOCD 必须严格位于文件末尾，零尾字节、零注释
  const eocdOffset = buf.length - 22;
  if (buf.readUInt32LE(eocdOffset) !== 0x06054b50) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "missing eocd at EOF (trailing bytes or comment forbidden)" };
  }

  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const commentLen = buf.readUInt16LE(eocdOffset + 20);

  if (commentLen !== 0) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "eocd comment forbidden" };
  }
  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntries !== totalEntries) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "multi-disk archive forbidden" };
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "zip64 forbidden" };
  }
  // 检查是否存在 ZIP64 EOCD Locator (0x07064b50) 紧邻 EOCD 之前
  if (eocdOffset >= 20 && buf.readUInt32LE(eocdOffset - 20) === 0x07064b50) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "zip64 locator forbidden" };
  }
  if (totalEntries > MAX_ARCHIVE_ENTRIES) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "too many entries" };
  }
  if (cdOffset + cdSize !== eocdOffset) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "central directory out of bounds or gap before eocd" };
  }

  const entries = [];
  const seenKeys = new Map(); // normKey -> isDir
  const fileDirs = new Set(); // 所有隐式/显式目录前缀
  const fileKeys = new Set(); // 所有文件 normKey
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdOffset + cdSize) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "truncated central directory" };
    }
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "bad central directory signature" };
    }

    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const entryCommentLen = buf.readUInt16LE(pos + 32);
    const extAttr = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const nextPos = pos + 46 + nameLen + extraLen + entryCommentLen;
    if (nextPos > cdOffset + cdSize) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "entry overflows central directory" };
    }

    if ((flags & ~(0x0008 | 0x0800)) !== 0) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "unsupported or encrypted flags forbidden" };
    }
    if (method !== 0 && method !== 8) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: `unsupported method ${method}` };
    }
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "zip64 field forbidden" };
    }

    // 检查 extra field 中是否含 ZIP64 (0x0001)
    const extraStart = pos + 46 + nameLen;
    let ex = extraStart;
    const extraEnd = extraStart + extraLen;
    while (ex + 4 <= extraEnd) {
      const headerId = buf.readUInt16LE(ex);
      const dataSize = buf.readUInt16LE(ex + 2);
      if (headerId === 0x0001) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "zip64 extra field forbidden" };
      }
      ex += 4 + dataSize;
    }

    let rawName;
    try {
      rawName = UTF8_FATAL_DECODER.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    } catch {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "invalid utf-8 entry name" };
    }
    const nameCheck = validateEntryName(rawName);
    if (!nameCheck.ok) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: `invalid name: ${nameCheck.reason}` };
    }

    // 跨 create_system 判定文件类型：拒绝 symlink/特殊文件/SUID/SGID/Sticky/reparse/DOS 卷标与目录位伪装
    const unixMode = (extAttr >>> 16) & 0xffff;
    const dosAttr = extAttr & 0xffff;
    if ((dosAttr & 0x0400) !== 0) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "reparse point forbidden" };
    }
    if ((dosAttr & 0x0008) !== 0) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "dos volume label forbidden" };
    }
    if (!nameCheck.isDir && (dosAttr & 0x0010) !== 0) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "dos directory attribute on file" };
    }
    if (unixMode !== 0) {
      if ((unixMode & 0o7000) !== 0) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "suid/sgid/sticky forbidden" };
      }
      const ftype = unixMode & 0o170000;
      if (ftype !== 0) {
        if (ftype !== 0o100000 && ftype !== 0o040000) {
          return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "symlink or special file forbidden" };
        }
        if (nameCheck.isDir && ftype !== 0o040000) {
          return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "dir entry has non-dir mode" };
        }
        if (!nameCheck.isDir && ftype !== 0o100000) {
          return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "file entry has non-file mode" };
        }
      }
    }

    // 重复条目与 NFC+casefold 碰撞
    if (seenKeys.has(nameCheck.normKey)) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "duplicate or colliding entry" };
    }
    seenKeys.set(nameCheck.normKey, nameCheck.isDir);

    if (nameCheck.isDir) {
      if (fileKeys.has(nameCheck.normKey)) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "file/dir prefix conflict" };
      }
      fileDirs.add(nameCheck.normKey);
    } else {
      if (fileDirs.has(nameCheck.normKey)) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "file/dir prefix conflict" };
      }
      fileKeys.add(nameCheck.normKey);
    }

    // 所有父目录前缀检查冲突
    for (let d = 1; d < nameCheck.normParts.length; d++) {
      const prefix = nameCheck.normParts.slice(0, d).join("/");
      if (fileKeys.has(prefix)) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "file/dir prefix conflict" };
      }
      fileDirs.add(prefix);
    }

    // 大小与压缩比上限
    if (uncompSize > MAX_SINGLE_FILE_BYTES) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "single file exceeds limit" };
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "total uncompressed exceeds limit" };
    }
    if (uncompSize > 0 && uncompSize / Math.max(compSize, 1) > MAX_COMPRESSION_RATIO) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "compression ratio exceeds limit" };
    }

    // Local File Header 一致性校验
    if (localHeaderOffset + 30 > cdOffset) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "local header out of bounds" };
    }
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "bad local header signature" };
    }
    const lhFlags = buf.readUInt16LE(localHeaderOffset + 6);
    const lhMethod = buf.readUInt16LE(localHeaderOffset + 8);
    const lhCrc = buf.readUInt32LE(localHeaderOffset + 14);
    const lhCompSize = buf.readUInt32LE(localHeaderOffset + 18);
    const lhUncompSize = buf.readUInt32LE(localHeaderOffset + 22);
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);

    if (lhFlags !== flags || lhMethod !== method || lhNameLen !== nameLen) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "local header metadata mismatch" };
    }
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > cdOffset) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "entry data out of bounds" };
    }
    let lhName;
    try {
      lhName = UTF8_FATAL_DECODER.decode(buf.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lhNameLen));
    } catch {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "invalid utf-8 local header name" };
    }
    if (lhName !== rawName) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "local header name mismatch" };
    }

    let dataEnd = dataStart + compSize;
    const hasDataDescriptor = (flags & 0x0008) !== 0;
    if (!hasDataDescriptor) {
      if (lhCrc !== crc || lhCompSize !== compSize || lhUncompSize !== uncompSize) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "local header size/crc mismatch" };
      }
    } else {
      if (lhCrc !== 0 || lhCompSize !== 0 || lhUncompSize !== 0) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "non-zero local header fields with data descriptor" };
      }
      // Data Descriptor (flags & 0x08)：支持 16 字节（带签名 0x08074b50）或 12 字节无签名，三方交叉校验
      let ddCrc, ddComp, ddUncomp, ddLen;
      if (dataEnd + 16 <= cdOffset && buf.readUInt32LE(dataEnd) === 0x08074b50) {
        ddCrc = buf.readUInt32LE(dataEnd + 4);
        ddComp = buf.readUInt32LE(dataEnd + 8);
        ddUncomp = buf.readUInt32LE(dataEnd + 12);
        ddLen = 16;
      } else if (dataEnd + 12 <= cdOffset) {
        ddCrc = buf.readUInt32LE(dataEnd);
        ddComp = buf.readUInt32LE(dataEnd + 4);
        ddUncomp = buf.readUInt32LE(dataEnd + 8);
        ddLen = 12;
      } else {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "truncated data descriptor" };
      }
      if (ddCrc !== crc || ddComp !== compSize || ddUncomp !== uncompSize) {
        return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "data descriptor mismatch with central directory" };
      }
      dataEnd += ddLen;
    }

    entries.push({
      name: rawName,
      isDir: nameCheck.isDir,
      method,
      crc32: crc,
      compressedSize: compSize,
      uncompressedSize: uncompSize,
      localHeaderOffset,
      dataStart,
      dataEnd,
    });

    pos = nextPos;
  }

  if (pos !== cdOffset + cdSize) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "central directory trailing bytes" };
  }

  // 检查所有条目物理区间首尾相接：禁止前置 SFX/polyglot 字节、条目间夹带字节、末条目到中央目录之间夹带字节
  const sorted = entries.slice().sort((a, b) => a.localHeaderOffset - b.localHeaderOffset);
  // 0 条目的归档同样不许带前置字节：首条目必须是归档的第 0 字节（没有条目时就是中央目录自己）
  if ((sorted.length > 0 ? sorted[0].localHeaderOffset : cdOffset) !== 0) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "leading prefix before first entry forbidden" };
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].localHeaderOffset !== sorted[i - 1].dataEnd) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "overlapping archive entries or gap between entries" };
    }
  }
  if (sorted.length > 0 && sorted[sorted.length - 1].dataEnd !== cdOffset) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "gap between last entry and central directory" };
  }

  return { ok: true, entries };
}

async function inspectArchive(zipPath, opts = {}) {
  const fsPromises = opts.fsPromises || fsp;
  try {
    const st = await fsPromises.stat(zipPath);
    if (st.size > MAX_SINGLE_FILE_BYTES) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: "archive exceeds size limit" };
    }
    const buf = await fsPromises.readFile(zipPath);
    return parseCentralDirectory(buf);
  } catch (err) {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID, reason: err.message };
  }
}

function inflateEntryStream(compBuf, method, expectedSize, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(Object.assign(new Error("cancelled"), { errorCode: ERROR_CODES.CANCELLED }));
      return;
    }
    if (method === 0) {
      if (compBuf.length !== expectedSize || compBuf.length > MAX_SINGLE_FILE_BYTES) {
        reject(Object.assign(new Error("stored size mismatch"), { errorCode: ERROR_CODES.ARCHIVE_INVALID }));
        return;
      }
      resolve({
        buf: compBuf,
        crc: crc32(compBuf),
        sha256: sha256Buffer(compBuf),
        bytes: compBuf.length,
      });
      return;
    }

    const maxOut = Math.min(expectedSize, MAX_SINGLE_FILE_BYTES);
    const inflater = zlib.createInflateRaw({ maxOutputLength: maxOut });
    const hash = crypto.createHash("sha256");
    const chunks = [];
    let total = 0;
    let crc = 0;
    let done = false;

    const finishErr = (err) => {
      if (done) return;
      done = true;
      inflater.destroy();
      reject(err);
    };

    const onAbort = () => finishErr(Object.assign(new Error("cancelled"), { errorCode: ERROR_CODES.CANCELLED }));
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    inflater.on("data", (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxOut) {
        finishErr(Object.assign(new Error("decompressed exceeds expected size"), { errorCode: ERROR_CODES.ARCHIVE_INVALID }));
        return;
      }
      crc = crc32Update(crc, chunk);
      hash.update(chunk);
      chunks.push(chunk);
    });
    inflater.on("error", () => {
      finishErr(Object.assign(new Error("inflate error"), { errorCode: ERROR_CODES.ARCHIVE_INVALID }));
    });
    inflater.on("end", () => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      if (total !== expectedSize) {
        reject(Object.assign(new Error("uncompressed size mismatch"), { errorCode: ERROR_CODES.ARCHIVE_INVALID }));
        return;
      }
      resolve({
        buf: Buffer.concat(chunks, total),
        crc,
        sha256: hash.digest("hex"),
        bytes: total,
      });
    });

    inflater.end(compBuf);
  });
}

async function extractFiles(zipPath, destDir, runtimeFiles, opts = {}) {
  const fsPromises = opts.fsPromises || fsp;
  const signal = opts.signal;
  const platform = opts.platform || process.platform;

  let buf;
  try {
    const st = await fsPromises.stat(zipPath);
    if (st.size > MAX_SINGLE_FILE_BYTES) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
    }
    buf = await fsPromises.readFile(zipPath);
  } catch {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
  }

  const parsed = parseCentralDirectory(buf);
  if (!parsed.ok) return parsed;

  // 校验 destDir 非符号链接
  try {
    const dstStat = await fsPromises.lstat(destDir);
    if (!dstStat.isDirectory() || dstStat.isSymbolicLink()) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
    }
  } catch {
    return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
  }

  const entryMap = new Map();
  for (const e of parsed.entries) {
    entryMap.set(e.name, e);
  }

  // 确认所有 runtimeFiles 均精确存在
  for (const rf of runtimeFiles) {
    const entry = entryMap.get(rf.archivePath);
    if (!entry || entry.isDir) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
    }
  }

  let totalExtracted = 0;
  const extracted = {};

  for (const rf of runtimeFiles) {
    if (signal && signal.aborted) {
      return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    }
    const entry = entryMap.get(rf.archivePath);
    const compBuf = buf.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
    let out;
    try {
      out = await inflateEntryStream(compBuf, entry.method, entry.uncompressedSize, signal);
    } catch (err) {
      return { ok: false, errorCode: err.errorCode || ERROR_CODES.ARCHIVE_INVALID };
    }

    totalExtracted += out.bytes;
    if (totalExtracted > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
    }
    if ((out.crc >>> 0) !== (entry.crc32 >>> 0)) {
      return { ok: false, errorCode: ERROR_CODES.ARCHIVE_INVALID };
    }
    if (out.bytes !== rf.size || out.sha256 !== rf.sha256) {
      return { ok: false, errorCode: ERROR_CODES.CHECKSUM_MISMATCH };
    }

    const outPath = path.join(destDir, rf.installName);
    let openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
    if (platform !== "win32" && typeof fs.constants.O_NOFOLLOW === "number") {
      openFlags |= fs.constants.O_NOFOLLOW;
    }

    let fh;
    try {
      fh = await fsPromises.open(outPath, openFlags, rf.mode || 0o644);
      await fh.writeFile(out.buf);
      await fh.sync();
    } catch (err) {
      return { ok: false, errorCode: mapFsError(err) };
    } finally {
      if (fh) await fh.close();
    }

    if (platform !== "win32" && rf.mode) {
      try {
        await fsPromises.chmod(outPath, rf.mode);
      } catch {
        // ignore
      }
    }
    extracted[rf.installName] = { size: out.bytes, sha256: out.sha256 };
  }

  return { ok: true, files: extracted };
}

// =============================================================================
// 下载器：流式落盘 + 边下边算 SHA256 + 逐跳校验 + 超时 + AbortController
// =============================================================================
function validateDownloadUrl(rawUrl, allowedHosts) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false };
  }
  if (u.protocol !== "https:") return { ok: false };
  if (u.username || u.password) return { ok: false };
  if (u.port !== "") return { ok: false };
  const host = u.hostname.toLowerCase();
  if (!allowedHosts.includes(host)) return { ok: false };
  return { ok: true, url: u.toString() };
}

// 瞬时、幂等的失败做有界重试：
// 连接被重置/超时/被拒/socket hang up/HTTP 5xx/429/流截断最多再试 2 次（退避 1s、3s 带抖动，
// 退避总预算有界，不把最坏等待无界放大）；校验和不符、404 等其它 4xx、重定向越界、
// Content-Length 矛盾、超量流、本地文件错误与取消等确定性失败绝不重试。
const DOWNLOAD_RETRY_DELAYS_MS = [1000, 3000];
const DOWNLOAD_RETRY_JITTER = 0.3;
const DOWNLOAD_RETRY_BACKOFF_BUDGET_MS = 8000;
const RETRYABLE_NET_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ECONNABORTED", "EPIPE"]);

function isRetryableNetError(err) {
  if (!err) return false;
  if (err.code && RETRYABLE_NET_CODES.has(err.code)) return true;
  return /socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT/i.test(String(err.message || ""));
}

function downloadOnce(opts) {
  const {
    url,
    destPath,
    expectedSize,
    expectedSha256,
    allowedHosts = MANIFEST.allowedDownloadHosts,
    signal,
    onProgress,
    httpsImpl = https,
    idleTimeoutMs = 30000,
    totalTimeoutMs = 120000,
    maxRedirects = 5,
  } = opts;

  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve({ ok: false, errorCode: ERROR_CODES.CANCELLED });
      return;
    }

    let settled = false;
    let activeReq = null;
    let activeRes = null;
    let ws = null;
    let idleTimer = null;
    let totalTimer = null;

    const cleanup = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      if (totalTimer) { clearTimeout(totalTimer); totalTimer = null; }
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const fail = (errorCode, retryable) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { if (activeReq) activeReq.destroy(); } catch {}
      try { if (activeRes) activeRes.destroy(); } catch {}
      try { if (ws) ws.destroy(); } catch {}
      resolve({ ok: false, errorCode, retryable: retryable === true });
    };

    const onAbort = () => fail(ERROR_CODES.CANCELLED);
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(ERROR_CODES.NETWORK_TIMEOUT, true), idleTimeoutMs);
      if (typeof idleTimer.unref === "function") idleTimer.unref();
    };

    totalTimer = setTimeout(() => fail(ERROR_CODES.NETWORK_TIMEOUT, true), totalTimeoutMs);
    if (typeof totalTimer.unref === "function") totalTimer.unref();

    const doRequest = (currentUrl, hops) => {
      if (settled) return;
      const check = validateDownloadUrl(currentUrl, allowedHosts);
      if (!check.ok) {
        fail(ERROR_CODES.NETWORK_FAILED);
        return;
      }
      resetIdle();

      const reqOpts = {
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        headers: {
          "User-Agent": "zcode-token-usage-statusbar",
          "Accept-Encoding": "identity",
        },
      };

      const req = httpsImpl.get(check.url, reqOpts, (res) => {
        activeRes = res;
        if (settled) {
          res.destroy();
          return;
        }
        resetIdle();

        const status = res.statusCode || 0;
        if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
          res.resume();
          const loc = res.headers && res.headers.location;
          if (!loc || typeof loc !== "string" || hops >= maxRedirects) {
            fail(ERROR_CODES.NETWORK_FAILED);
            return;
          }
          let nextUrl;
          try {
            nextUrl = new URL(loc, check.url).toString();
          } catch {
            fail(ERROR_CODES.NETWORK_FAILED);
            return;
          }
          doRequest(nextUrl, hops + 1);
          return;
        }

        if (status !== 200) {
          res.resume();
          // 5xx / 429 是服务端瞬时形态，重试有价值；404 等其余 4xx 是确定性失败
          fail(ERROR_CODES.NETWORK_FAILED, status >= 500 || status === 429);
          return;
        }

        // Content-Encoding 检查：存在且非 identity 即拒绝
        const ce = res.headers && res.headers["content-encoding"];
        if (ce !== undefined && String(ce).trim().toLowerCase() !== "identity") {
          res.destroy();
          fail(ERROR_CODES.NETWORK_FAILED);
          return;
        }

        // Content-Length 检查：若存在必须是单个纯数字且等于 expectedSize
        const cl = res.headers && res.headers["content-length"];
        if (cl !== undefined) {
          if (typeof cl !== "string" || !/^\d+$/.test(cl.trim()) || Number(cl.trim()) !== expectedSize) {
            res.destroy();
            fail(ERROR_CODES.NETWORK_FAILED);
            return;
          }
        }

        const hash = crypto.createHash("sha256");
        let received = 0;
        ws = fs.createWriteStream(destPath, { flags: "wx", mode: 0o600 });

        ws.on("error", (err) => fail(mapFsError(err)));
        res.on("error", (err) => fail(ERROR_CODES.NETWORK_FAILED, isRetryableNetError(err)));

        res.on("data", (chunk) => {
          if (settled) return;
          resetIdle();
          received += chunk.length;
          if (received > expectedSize) {
            fail(ERROR_CODES.NETWORK_FAILED);
            return;
          }
          hash.update(chunk);
          if (!ws.write(chunk)) {
            res.pause();
            ws.once("drain", () => {
              if (!settled) res.resume();
            });
          }
          if (typeof onProgress === "function") {
            onProgress(received, expectedSize);
          }
        });

        res.on("end", () => {
          if (settled) return;
          if (res.complete === false) {
            // 响应流中途截断（连接被打断的常见形态）：瞬时失败，重试
            fail(ERROR_CODES.NETWORK_FAILED, true);
            return;
          }
          ws.end(() => {
            if (settled) return;
            cleanup();
            settled = true;
            const digest = hash.digest("hex");
            if (received !== expectedSize || digest !== expectedSha256) {
              resolve({ ok: false, errorCode: ERROR_CODES.CHECKSUM_MISMATCH });
              return;
            }
            resolve({ ok: true, bytes: received, sha256: digest });
          });
        });
      });

      activeReq = req;
      req.on("error", (err) => fail(ERROR_CODES.NETWORK_FAILED, isRetryableNetError(err)));
    };

    doRequest(url, 0);
  });
}

function delayWithAbort(ms, signal) {
  /* 退避等待：被取消立即返回 true（不再发起新请求）；定时器结算即清（事件循环卫生）。 */
  return new Promise((resolve) => {
    let timer = null;
    const onAbort = () => done(true);
    function done(aborted) {
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve(aborted);
    }
    if (signal && signal.aborted) {
      resolve(true);
      return;
    }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => done(false), ms);
    if (typeof timer.unref === "function") timer.unref();
  });
}

async function downloadPinned(opts) {
  /* 公开入口：downloadOnce 的有界重试包装。结果带 attempts（实际尝试次数 ≥1）；
   * 重试参数可经 opts 注入（retryDelaysMs / retryJitter），离线测试据此加速。 */
  const delays = Array.isArray(opts.retryDelaysMs) && opts.retryDelaysMs.length
    ? opts.retryDelaysMs
    : DOWNLOAD_RETRY_DELAYS_MS;
  const jitter = typeof opts.retryJitter === "number" ? opts.retryJitter : DOWNLOAD_RETRY_JITTER;
  let waitedMs = 0;
  let attempts = 0;
  for (;;) {
    attempts += 1;
    if (typeof opts.onAttempt === "function") {
      try { opts.onAttempt(attempts); } catch { /* 观测回调不挡下载 */ }
    }
    const res = await downloadOnce(opts);
    if (res.ok || !res.retryable) return { ...res, attempts };
    if (attempts > delays.length) return { ...res, attempts };   // 初次 + delays.length 次重试用尽
    if (opts.signal && opts.signal.aborted) return { ...res, attempts };
    // 丢弃残缺的临时文件再从头下载：删不掉时下一次尝试按既有 wx 独占创建失败如实上报
    try { await fsp.unlink(opts.destPath); } catch { }
    let delay = delays[Math.min(attempts - 1, delays.length - 1)];
    delay = delay * (1 + (Math.random() * 2 - 1) * jitter);
    delay = Math.max(0, Math.min(delay, DOWNLOAD_RETRY_BACKOFF_BUDGET_MS - waitedMs));
    if (delay <= 0) return { ...res, attempts };   // 退避总预算耗尽，不再等待重试
    waitedMs += delay;
    if (await delayWithAbort(delay, opts.signal)) {
      return { ok: false, errorCode: ERROR_CODES.CANCELLED, attempts };
    }
  }
}

// =============================================================================
// 跨进程锁：复用 runtime_lock.py --hold（OS advisory 锁，绝不删锁文件）
// =============================================================================
async function acquireInstallLock(opts) {
  const {
    runtimeDir,
    lockPath,
    python,
    spawnImpl = spawn,
    timeoutMs = LOCK_ACQUIRE_TIMEOUT_MS,
    signal,
  } = opts;
  /* 事务的 AbortSignal（可选）：取消 / dispose() 能立即打断「等 helper 回就绪行」——清定时器、杀子进程、
   * 解绑监听，按 cancelled 结算，不必等满 timeoutMs（等就绪行的上限已放宽到 10s，不接 signal 的话
   * 取消最长要干等 10s）。拿到裁决那一刻监听即解绑：事务中途的取消走事务自己的放锁路径，不许从这里杀掉持锁进程。 */
  const cancelled = () => ({ ok: false, errorCode: ERROR_CODES.CANCELLED });

  if (signal && signal.aborted) return cancelled();

  if (typeof python !== "function") {
    return { ok: false, errorCode: ERROR_CODES.DEPENDENCY_UNAVAILABLE };
  }

  let pySpec;
  try {
    pySpec = await python();
  } catch {
    return { ok: false, errorCode: ERROR_CODES.DEPENDENCY_UNAVAILABLE };
  }
  if (!pySpec || typeof pySpec.cmd !== "string" || !pySpec.cmd) {
    return { ok: false, errorCode: ERROR_CODES.DEPENDENCY_UNAVAILABLE };
  }

  const helperPath = path.join(runtimeDir, "runtime_lock.py");
  const pre = Array.isArray(pySpec.pre) && pySpec.pre.length
    ? pySpec.pre
    : (Array.isArray(pySpec.args) ? pySpec.args : []);
  const args = [
    ...pre,
    helperPath,
    "--hold",
    lockPath,
  ];

  const lockDir = path.dirname(lockPath);
  const relLockDir = path.relative(path.resolve(runtimeDir), path.resolve(lockDir));
  if (relLockDir && !relLockDir.startsWith("..") && !path.isAbsolute(relLockDir)) {
    await ensureManagedDirChain(runtimeDir, relLockDir.split(path.sep).filter(Boolean));
  } else {
    await fsp.mkdir(lockDir, { recursive: true });
  }
  if (signal && signal.aborted) return cancelled();   // 上面跨了 await：起 helper 之前再核一次

  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(pySpec.cmd, args, {
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      resolve({ ok: false, errorCode: ERROR_CODES.DEPENDENCY_UNAVAILABLE });
      return;
    }

    let settled = false;
    let output = "";

    const detach = () => {
      if (!signal) return;
      try { signal.removeEventListener("abort", onAbort); } catch {}
    };
    let killTimer = null;
    let helperGone = false;   // helper 自己已退出，或根本没起来：没有进程可收拾，也不必挂 SIGKILL 兜底
    const killHelper = () => {
      if (helperGone) return;
      try { child.stdin.destroy(); } catch {}
      // SIGKILL 兜底（与放锁路径同款）：包装进程无视默认终止信号时也不留孤儿。先挂好再发信号；子进程一退出（close）就清
      if (!killTimer) {
        killTimer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, LOCK_RELEASE_TIMEOUT_MS);
        if (typeof killTimer.unref === "function") killTimer.unref();
      }
      try { child.kill(); } catch {}
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      detach();
      clearTimeout(timer);
      killHelper();
      resolve({ ok: false, errorCode: ERROR_CODES.CANCELLED });
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      detach();
      killHelper();
      resolve({ ok: false, errorCode: ERROR_CODES.DEPENDENCY_UNAVAILABLE });
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    const failDep = () => {
      if (settled) return;
      settled = true;
      detach();
      clearTimeout(timer);
      killHelper();
      resolve({ ok: false, errorCode: ERROR_CODES.DEPENDENCY_UNAVAILABLE });
    };

    if (child.stdin) child.stdin.on("error", () => {});
    if (child.stdout) child.stdout.on("error", () => {});
    if (child.stderr) {
      child.stderr.on("error", () => {});
      child.stderr.resume();
    }
    child.once("error", () => { helperGone = true; failDep(); });   // 没起来（或终止信号发不出去）：同样按依赖不可用收尾
    child.once("close", () => {
      helperGone = true;
      clearTimeout(killTimer);
      killTimer = null;
      if (!settled) failDep();
    });
    if (!child.stdout) {   // 没有输出管道就永远等不到就绪行：按依赖不可用收尾（已拉起的 helper 一并杀掉）
      failDep();
      return;
    }
    if (signal) {
      try { signal.addEventListener("abort", onAbort, { once: true }); } catch { onAbort(); }
    }

    child.stdout.on("data", (chunk) => {
      if (settled) return;
      output += chunk.toString("utf8");
      if (output.length > 1000) {
        failDep();
        return;
      }
      const nl = output.indexOf("\n");
      if (nl === -1) return;
      let data;
      try {
        data = JSON.parse(output.slice(0, nl).trim());
      } catch {
        failDep();
        return;
      }
      if (!data || typeof data.locked !== "boolean" || Object.keys(data).length !== 1) {
        failDep();
        return;
      }
      settled = true;
      detach();
      clearTimeout(timer);
      if (!data.locked) {
        try { child.stdin.end(); } catch {}
        resolve({ ok: false, errorCode: ERROR_CODES.BUSY });
        return;
      }

      let releasing = null;
      const release = () => {
        if (releasing) return releasing;
        releasing = new Promise((done) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            done();
            return;
          }
          const relTimer = setTimeout(() => {
            try { child.kill("SIGKILL"); } catch {}
            done();
          }, LOCK_RELEASE_TIMEOUT_MS);
          if (typeof relTimer.unref === "function") relTimer.unref();
          child.once("close", () => {
            clearTimeout(relTimer);
            done();
          });
          try { child.stdin.end(); } catch {}
        });
        return releasing;
      };

      resolve({ ok: true, release });
    });
  });
}

// =============================================================================
// 执行边界：safeEnv、runFastfetch、Rosetta、Windows 提权检测、外部路径探测
// =============================================================================
function safeEnv(platform, cwd, baseEnv = process.env) {
  if (platform === "win32") {
    const sysRoot = baseEnv.SystemRoot || baseEnv.WINDIR || "C:\\Windows";
    return {
      SystemRoot: sysRoot,
      WINDIR: sysRoot,
      SYSTEMDRIVE: baseEnv.SYSTEMDRIVE || "C:",
      TEMP: baseEnv.TEMP || os.tmpdir(),
      TMP: baseEnv.TMP || os.tmpdir(),
      PATH: `${sysRoot}\\System32;${sysRoot}`,
      NO_CONFIG: "1",
      NO_COLOR: "1",
    };
  }
  return {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: cwd,
    XDG_CONFIG_HOME: cwd,
    LANG: "C",
    LC_ALL: "C",
    NO_CONFIG: "1",
    NO_COLOR: "1",
  };
}

function runFastfetch(opts) {
  const {
    binary,
    args = [],
    cwd,
    env,
    prefix = [],
    timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
    maxBuffer = MAX_STDOUT_BYTES,
    signal,
    spawnImpl = spawn,
    platform = process.platform,
  } = opts;

  const start = Date.now();

  const execOnce = (usePrefix) => new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve({ ok: false, errorCode: "aborted", durationMs: Date.now() - start });
      return;
    }

    const cmd = usePrefix && prefix.length > 0 ? prefix[0] : binary;
    const finalArgs = usePrefix && prefix.length > 0 ? [...prefix.slice(1), binary, ...args] : args;

    let child;
    try {
      child = spawnImpl(cmd, finalArgs, {
        cwd,
        env: env || safeEnv(platform, cwd),
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({ ok: false, errorCode: "spawn-failed", durationMs: Date.now() - start, prefixFailed: usePrefix && prefix.length > 0 });
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    let killReason = null;
    let killTimer = null;
    let timeoutTimer = null;

    const cleanup = () => {
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (killTimer) { clearTimeout(killTimer); killTimer = null; }
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const terminate = (reason) => {
      if (killReason) return;
      killReason = reason;
      try { child.kill("SIGTERM"); } catch {}
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 500);
      if (typeof killTimer.unref === "function") killTimer.unref();
    };

    const onAbort = () => terminate("aborted");
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    timeoutTimer = setTimeout(() => terminate("timeout"), timeoutMs);
    if (typeof timeoutTimer.unref === "function") timeoutTimer.unref();

    if (child.stdin) child.stdin.on("error", () => {});
    if (child.stdout) child.stdout.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      if (killReason) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBuffer) {
        terminate("output-too-large");
        return;
      }
      chunks.push(chunk);
    });
    // stderr 丢弃不外泄
    if (child.stderr) {
      child.stderr.on("error", () => {});
      child.stderr.resume();
    }

    child.once("error", () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        ok: false,
        errorCode: "spawn-failed",
        durationMs: Date.now() - start,
        prefixFailed: usePrefix && prefix.length > 0,
      });
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      const durationMs = Date.now() - start;
      if (killReason) {
        resolve({ ok: false, errorCode: killReason, durationMs });
        return;
      }
      if (code !== 0) {
        resolve({ ok: false, errorCode: "nonzero-exit", durationMs });
        return;
      }
      resolve({ ok: true, stdout: Buffer.concat(chunks, totalBytes).toString("utf8"), durationMs });
    });
  });

  return execOnce(prefix.length > 0).then((res) => {
    if (!res.ok && res.prefixFailed) {
      return execOnce(false);
    }
    return res;
  });
}

function isElevated(opts = {}) {
  const platform = opts.platform || process.platform;
  const execFileImpl = opts.execFileImpl || execFile;
  const baseEnv = opts.env || process.env;
  if (platform !== "win32") return Promise.resolve(false);
  const rawSysRoot = baseEnv.SystemRoot || baseEnv.WINDIR || "";
  const sysRoot = WIN_SYSROOT_RE.test(rawSysRoot) ? rawSysRoot : "C:\\Windows";
  const sys32 = path.win32.join(sysRoot, "System32");
  const whoami = path.win32.join(sys32, "whoami.exe");
  return new Promise((resolve) => {
    try {
      execFileImpl(
        whoami,
        ["/groups"],
        { windowsHide: true, timeout: 3000, cwd: sys32, env: safeEnv("win32", sys32, baseEnv) },
        (err, stdout) => {
          if (err) {
            resolve(true); // fail-closed
            return;
          }
          const out = String(stdout || "");
          resolve(out.includes("S-1-16-12288") || out.includes("S-1-16-16384"));
        }
      );
    } catch {
      resolve(true);
    }
  });
}

function isRosettaTranslated(opts = {}) {
  const platform = opts.platform || process.platform;
  const arch = opts.arch || process.arch;
  const execFileImpl = opts.execFileImpl || execFile;
  if (platform !== "darwin" || arch !== "x64") return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      execFileImpl("/usr/sbin/sysctl", ["-n", "sysctl.proc_translated"], { timeout: 2000 }, (err, stdout) => {
        if (err) { resolve(false); return; }
        resolve(String(stdout || "").trim() === "1");
      });
    } catch {
      resolve(false);
    }
  });
}

function samePath(a, b, platform = process.platform) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/* 绝对路径按平台语义判定。Windows 只认「盘符根」写法（C:\ 或 C:/）：无盘符的根相对路径（\foo、/foo）与盘符相对路径（C:foo）
 * 都随当前盘符 / 当前目录解析，不是固定位置，一律不算绝对（安全复核 R5-m1） */
function isAbsoluteFor(p, platform = process.platform) {
  if (typeof p !== "string" || !p) return false;
  return platform === "win32" ? /^[A-Za-z]:[\\/]/.test(p) : path.posix.isAbsolute(p);
}

/* 把调用方 signal 与实例生命周期 signal 合成一个：任一触发即中止。Node 20.3 起有 AbortSignal.any；
 * 更老的运行时退化为手工转发，此时返回的 cleanup 必须在用完后调用，否则每次探测都会在两个源 signal 上各留一个监听器 */
function linkSignals(a, b) {
  if (!a) return { signal: b, cleanup() {} };
  if (typeof AbortSignal.any === "function") return { signal: AbortSignal.any([a, b]), cleanup() {} };
  const out = new AbortController();
  const onAbort = () => out.abort();
  if (a.aborted || b.aborted) {
    out.abort();
  } else {
    a.addEventListener("abort", onAbort, { once: true });
    b.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: out.signal,
    cleanup() {
      a.removeEventListener("abort", onAbort);
      b.removeEventListener("abort", onAbort);
    },
  };
}

/* POSIX 上不作为「可信外部安装位置」的临时目录（按规范化后的真路径比较） */
const POSIX_UNSAFE_PREFIXES = Object.freeze(["/tmp", "/var/tmp", "/private/tmp", "/private/var/tmp"]);

/* 外部二进制所在位置是否仍然可信。入参必须是规范路径本身（realpath(p) === p）：这里刻意不做「先规范化再比较」，
 * 否则 /./tmp、相对段、中间目录符号链接这些变形写法会让下面的前缀与属主检查去校验一条和实际执行不同的路径
 * （安全审查 R3-M1 / R4-M1） */
async function isSafeExternalTarget(realPath, platform = process.platform, fsPromises = fsp) {
  if (typeof realPath !== "string" || !realPath) return false;
  // UNC / 设备路径 / 非绝对路径一律不接受，Windows 也不放过：远程共享上的二进制绝不能被当作本机外部版本执行
  if (isUncOrDevicePath(realPath) || !isAbsoluteFor(realPath, platform)) return false;
  // Windows：盘符冒号之后再出现冒号只可能是 NTFS 备用数据流写法（C:\dir\fastfetch.exe:stream），不单靠 realpath 剥掉流名后的逐字比对去拒
  if (platform === "win32" && realPath.indexOf(":", 2) !== -1) return false;
  const real = await fsPromises.realpath(realPath).catch(() => null);
  if (!samePath(real, realPath, platform)) return false;

  const st = await fsPromises.lstat(realPath);
  if (!st.isFile() || st.isSymbolicLink()) return false;
  if (platform === "win32") {
    // Windows 的目录 ACL 不体现在 mode 位：这里只锁路径形态与文件类型，内容身份由指针里的 SHA256 逐拍核对
    return true;
  }
  if (POSIX_UNSAFE_PREFIXES.some((p) => real === p || real.startsWith(p + "/"))) return false;
  const myUid = typeof process.getuid === "function" ? process.getuid() : null;
  if ((st.mode & 0o002) !== 0) return false;
  if (myUid !== null && st.uid !== myUid && st.uid !== 0) return false;
  // 自根逐级向下：每一级祖先都必须是真实目录、非符号链接、没有不带 sticky 位的全局可写位、属主为当前用户或 root。
  // 只看直接父目录不够——祖父目录全局可写时间接可写
  // 根目录本身也要过：它全局可写或属主不是 root 时，下面任何一级都不可信（安全复核 R5 建议）
  const rootSt = await fsPromises.lstat("/");
  if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) return false;
  if ((rootSt.mode & 0o002) !== 0) return false;
  if (myUid !== null && rootSt.uid !== 0) return false;
  const segments = realPath.split("/").filter(Boolean);
  let dir = "";
  for (const seg of segments.slice(0, -1)) {
    dir += "/" + seg;
    const dirSt = await fsPromises.lstat(dir);
    if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return false;
    if ((dirSt.mode & 0o002) !== 0 && (dirSt.mode & 0o1000) === 0) return false;
    if (myUid !== null && dirSt.uid !== myUid && dirSt.uid !== 0) return false;
  }
  return true;
}

async function detectExternal(opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const fsPromises = opts.fsPromises || fsp;
  const customPaths = opts.externalPaths;

  let candidatesSpec = [];
  if (Array.isArray(customPaths)) {
    candidatesSpec = customPaths;
  } else if (platform === "darwin") {
    candidatesSpec = [
      { path: "/opt/homebrew/bin/fastfetch", label: "homebrew-arm" },
      { path: "/usr/local/bin/fastfetch", label: "homebrew-intel" },
      { path: "/opt/local/bin/fastfetch", label: "macports" },
    ];
  } else if (platform === "win32") {
    // 按 Windows 规则拼接：UNC 形态必须原样保留到下面的合法性预筛（POSIX 宿主上的 path.join 会把 //host/share 折成 /host/share）
    const joinWin = path.win32.join;
    if (env.ProgramFiles) {
      candidatesSpec.push({ path: joinWin(env.ProgramFiles, "fastfetch", "fastfetch.exe"), label: "program-files" });
    }
    if (env.LOCALAPPDATA) {
      candidatesSpec.push({ path: joinWin(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "fastfetch.exe"), label: "winget" });
    }
    if (env.USERPROFILE) {
      candidatesSpec.push({ path: joinWin(env.USERPROFILE, "scoop", "shims", "fastfetch.exe"), label: "scoop" });
    }
  }

  const found = [];
  const seenReal = new Set();
  for (const item of candidatesSpec) {
    // 候选路径本身就不合法（UNC / 设备路径 / 相对路径）时不 stat、不解析：远程共享上的「候选」连碰都不碰
    if (typeof item.path !== "string" || isUncOrDevicePath(item.path) || !isAbsoluteFor(item.path, platform)) continue;
    try {
      const st = await fsPromises.stat(item.path);
      if (!st.isFile()) continue;
      const real = await fsPromises.realpath(item.path);
      if (!(await isSafeExternalTarget(real, platform, fsPromises))) continue;
      if (seenReal.has(real)) continue;
      seenReal.add(real);
      found.push({
        candidateId: randomId(),
        label: item.label,
        _absPath: item.path,
        _realpath: real,
      });
    } catch {
      // ignore missing
    }
  }
  return found;
}

// =============================================================================
// 路径安全：逐级 lstat 防符号链接、安全删除托管目录、原子写 JSON
// =============================================================================
function isRealPathInside(targetReal, baseReal, platform = process.platform) {
  const normBase = platform === "win32" ? baseReal.toLowerCase() : baseReal;
  const normTarget = platform === "win32" ? targetReal.toLowerCase() : targetReal;
  const prefix = normBase.endsWith(path.sep) ? normBase : normBase + path.sep;
  return normTarget.startsWith(prefix);
}

async function ensureManagedDirChain(baseDir, segments, platform = process.platform, fsPromises = fsp) {
  const baseSt = await fsPromises.lstat(baseDir);
  if (baseSt.isSymbolicLink() || !baseSt.isDirectory()) {
    const err = new Error("managed baseDir is not a real directory");
    err.errorCode = ERROR_CODES.INTEGRITY_FAILED;
    throw err;
  }
  const baseReal = await fsPromises.realpath(baseDir);
  let cur = baseDir;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    try {
      await fsPromises.mkdir(cur, { recursive: false, mode: 0o700 });
    } catch (err) {
      if (!err || err.code !== "EEXIST") throw err;
    }
    const st = await fsPromises.lstat(cur);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      const err = new Error("managed directory segment is symlink or non-directory");
      err.errorCode = ERROR_CODES.INTEGRITY_FAILED;
      throw err;
    }
    const curReal = await fsPromises.realpath(cur);
    if (!isRealPathInside(curReal, baseReal, platform)) {
      const err = new Error("managed directory escaped baseDir");
      err.errorCode = ERROR_CODES.INTEGRITY_FAILED;
      throw err;
    }
  }
  return cur;
}

async function assertNoSymlinkChain(baseDir, relParts, fsPromises = fsp) {
  let cur = baseDir;
  const baseStat = await fsPromises.lstat(cur);
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) return false;
  for (let i = 0; i < relParts.length; i++) {
    cur = path.join(cur, relParts[i]);
    const st = await fsPromises.lstat(cur);
    if (st.isSymbolicLink()) return false;
    if (i < relParts.length - 1 && !st.isDirectory()) return false;
  }
  return true;
}

async function safeRemoveManagedTree(targetPath, allowedParentDir, fsPromises = fsp, opts = {}) {
  const platform = opts.platform || process.platform;
  const resolvedParent = path.resolve(allowedParentDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedParent + path.sep)) {
    throw new Error("refuse to remove outside managed parent");
  }
  if (opts.runtimeDir) {
    const resolvedBase = path.resolve(opts.runtimeDir);
    const relParent = path.relative(resolvedBase, resolvedParent);
    if (!relParent || relParent.startsWith("..") || path.isAbsolute(relParent)) {
      throw new Error("allowedParentDir outside runtimeDir");
    }
    const chainOk = await assertNoSymlinkChain(resolvedBase, relParent.split(path.sep).filter(Boolean), fsPromises).catch(() => false);
    if (!chainOk) {
      throw new Error("symlink detected in managed parent chain");
    }
    const baseReal = await fsPromises.realpath(resolvedBase);
    const parentReal = await fsPromises.realpath(resolvedParent);
    if (!isRealPathInside(parentReal, baseReal, platform)) {
      throw new Error("allowedParentDir realpath escaped runtimeDir");
    }
  } else {
    const parentSt = await fsPromises.lstat(resolvedParent);
    if (parentSt.isSymbolicLink() || !parentSt.isDirectory()) {
      throw new Error("allowedParentDir is symlink or non-directory");
    }
  }
  let st;
  try {
    st = await fsPromises.lstat(resolvedTarget);
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    await fsPromises.unlink(resolvedTarget);
    return;
  }
  if (st.isDirectory()) {
    const entries = await fsPromises.readdir(resolvedTarget);
    for (const name of entries) {
      await safeRemoveManagedTree(path.join(resolvedTarget, name), resolvedTarget, fsPromises, { platform });
    }
    await retryWinBusy(() => fsPromises.rmdir(resolvedTarget));
  } else {
    await retryWinBusy(() => fsPromises.unlink(resolvedTarget));
  }
}

async function writeExclusiveFile(filePath, data, mode = 0o644, platform = process.platform, fsPromises = fsp) {
  let flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  if (platform !== "win32" && typeof fs.constants.O_NOFOLLOW === "number") {
    flags |= fs.constants.O_NOFOLLOW;
  }
  const fh = await fsPromises.open(filePath, flags, mode);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/* UNC 与设备路径一律不接受（导入源、外部二进制真路径共用）。
 * 逐字匹配两种分隔符：\\、//、\/、/\ 四种「双分隔符开头」都算 UNC（Win32 对正反斜杠一视同仁，只认字面 \\ 会漏），
 * \\?\UNC\、\??\、\\.\ 三种 NT 路径前缀同样拒绝；含 NUL 的路径直接判非法 */
function isUncOrDevicePath(p) {
  if (typeof p !== "string" || !p) return true;
  if (p.includes("\0")) return true;
  // NT 前缀两种分隔符都认：\??/UNC/、/??\UNC\、\./pipe/ 这类混合写法同样是设备 / UNC 路径（安全复核 R5-m1）
  return /^[\\/]{2}/.test(p) || /^[\\/](\?[\\/]UNC[\\/]|\?\?[\\/]|\.[\\/])/i.test(p);
}

async function copyRegularFileExclusive(srcPath, dstPath, expectedSize, platform = process.platform, fsPromises = fsp, signal = null) {
  // 中止即停：导入源可能很大，复制循环每一圈都要看得到 signal（取消 / 销毁），不能等整份拷完才回绝
  const abortCopy = () => {
    const err = new Error("import copy aborted");
    err.errorCode = ERROR_CODES.CANCELLED;
    throw err;
  };
  if (signal && signal.aborted) abortCopy();
  if (isUncOrDevicePath(srcPath)) {
    const err = new Error("import source UNC or device path forbidden");
    err.errorCode = ERROR_CODES.ARCHIVE_INVALID;
    throw err;
  }
  let srcFlags = fs.constants.O_RDONLY;
  if (platform !== "win32" && typeof fs.constants.O_NOFOLLOW === "number") {
    srcFlags |= fs.constants.O_NOFOLLOW;
  }
  let dstFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  if (platform !== "win32" && typeof fs.constants.O_NOFOLLOW === "number") {
    dstFlags |= fs.constants.O_NOFOLLOW;
  }
  let srcFh;
  try {
    srcFh = await fsPromises.open(srcPath, srcFlags);
  } catch (err) {
    if (err && (err.code === "ELOOP" || err.code === "EISDIR")) {
      const e = new Error("import source is symlink or directory");
      e.errorCode = ERROR_CODES.ARCHIVE_INVALID;
      throw e;
    }
    throw err;
  }
  let dstFh = null;
  try {
    const st = await srcFh.stat();
    if (!st.isFile()) {
      const err = new Error("import source is not a regular file");
      err.errorCode = ERROR_CODES.ARCHIVE_INVALID;
      throw err;
    }
    if (st.size !== expectedSize) {
      const err = new Error("import source size mismatch");
      err.errorCode = ERROR_CODES.CHECKSUM_MISMATCH;
      throw err;
    }
    dstFh = await fsPromises.open(dstPath, dstFlags, 0o600);
    const hash = crypto.createHash("sha256");
    const buf = Buffer.allocUnsafe(65536);
    let total = 0;
    while (true) {
      if (signal && signal.aborted) abortCopy();
      const { bytesRead } = await srcFh.read(buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > expectedSize) {
        const err = new Error("import stream exceeds expected size");
        err.errorCode = ERROR_CODES.CHECKSUM_MISMATCH;
        throw err;
      }
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
      await dstFh.write(buf, 0, bytesRead);
    }
    if (total !== expectedSize) {
      const err = new Error("import stream shorter than expected size");
      err.errorCode = ERROR_CODES.CHECKSUM_MISMATCH;
      throw err;
    }
    await dstFh.sync();
    return { bytes: total, sha256: hash.digest("hex") };
  } finally {
    if (dstFh) await dstFh.close();
    await srcFh.close();
  }
}

async function atomicWriteText(filePath, payload, mode = 0o600, platform = process.platform, fsPromises = fsp) {
  const tmpPath = `${filePath}.${process.pid}.${randomId().slice(0, 8)}.tmp`;
  await writeExclusiveFile(tmpPath, payload, mode, platform, fsPromises);
  try {
    await retryWinBusy(() => fsPromises.rename(tmpPath, filePath));
  } catch (err) {
    await fsPromises.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function atomicWriteJson(filePath, data, fsPromises = fsp, platform = process.platform) {
  const payload = JSON.stringify(data, null, 2) + "\n";
  await atomicWriteText(filePath, payload, 0o600, platform, fsPromises);
}

// =============================================================================
// 工厂：createFastfetchManager
// =============================================================================
function getSharedSlot(isolated) {
  if (isolated) return { generation: 1, seq: 0 };
  if (!globalThis.__zusageFastfetchManagerSlot) {
    globalThis.__zusageFastfetchManagerSlot = { generation: 0, seq: 0 };
  }
  globalThis.__zusageFastfetchManagerSlot.generation += 1;
  if (typeof globalThis.__zusageFastfetchManagerSlot.seq !== "number") {
    globalThis.__zusageFastfetchManagerSlot.seq = 0;
  }
  return globalThis.__zusageFastfetchManagerSlot;
}

function createFastfetchManager(options) {
  if (!options || typeof options.runtimeDir !== "string" || !options.runtimeDir) {
    throw new Error("runtimeDir is required");
  }
  if (typeof options.parse !== "function") {
    throw new Error("parse callback is required");
  }

  const deps = options._deps || {};
  const runtimeDir = path.resolve(options.runtimeDir);
  const rootDir = path.join(runtimeDir, "tools", "fastfetch");
  const currentJsonPath = path.join(rootDir, "current.json");
  const versionsDir = path.join(rootDir, "versions");
  const stagingDir = path.join(rootDir, "staging");
  const trashDir = path.join(rootDir, "trash");
  const lockPath = path.join(rootDir, "locks", "install.lock");

  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const osRelease = options.osRelease !== undefined ? options.osRelease : os.release();
  const env = options.env || process.env;
  const manifest = deps.manifest || MANIFEST;
  const allowUnverifiedTargets = options.allowUnverifiedTargets === true;
  const parse = options.parse;
  const confirm = typeof options.confirm === "function" ? options.confirm : async () => false;
  const pickFile = typeof options.pickFile === "function" ? options.pickFile : async () => null;
  const onEvent = typeof options.onEvent === "function" ? options.onEvent : () => {};
  const onRuntimeChanged = typeof options.onRuntimeChanged === "function" ? options.onRuntimeChanged : () => {};
  const python = options.python || deps.python;
  const httpsImpl = deps.httpsImpl || https;
  const spawnImpl = deps.spawnImpl || spawn;
  const execFileImpl = deps.execFileImpl || execFile;
  const isElevatedImpl = deps.isElevatedImpl || (() => isElevated({ platform, execFileImpl }));
  const isRosettaImpl = deps.isRosettaImpl || (() => isRosettaTranslated({ platform, arch, execFileImpl }));

  const slot = getSharedSlot(deps.isolatedSlot === true);
  const myGeneration = slot.generation;

  const targetInfo = resolveTarget({ platform, arch, osRelease, manifest, allowUnverifiedTargets });

  let seq = slot.seq || 0;
  let component = targetInfo.supported ? "absent" : "unsupported";
  let sensor = "unknown";
  let source = null;
  let version = null;
  let elevated = null;
  let operation = null;
  let lastOperation = null;
  let externalList = []; // 完整列表含 _absPath/_realpath
  let error = null;

  let disposed = false;
  const lifeAbort = new AbortController();   // dispose() 时中止：在途探测的子进程立即被杀，而不是干等超时
  let opGuardBusy = false; // 同步闸门：任何 await 前置真
  let activeOpAbort = null;
  let activeOpPromise = null;
  let samplingPaused = false;
  let runtimeEpoch = 0;           // 磁盘上的运行时每次被替换/卸载、以及 dispose 时递增；跨越 await 的旧读取一律作废
  let activeProbePromise = null;
  let activeProbeIdentity = null;
  let lastDetectAt = 0;
  let activeDetectPromise = null;
  let cachedPointer = null;
  let cachedPointerStat = null;
  let cachedIdentityMeta = null;
  let winSampleCount = 0;
  let cachedPrefix = null;
  let lastProgressEmitAt = 0;

  // 构造时尝试轻量同步读取已有 current.json（<1KB，不阻塞）
  try {
    if (targetInfo.supported && fs.existsSync(currentJsonPath)) {
      const raw = JSON.parse(fs.readFileSync(currentJsonPath, "utf8"));
      if (raw && raw.schemaVersion === 1 && (raw.source === "managed" || raw.source === "external")) {
        cachedPointer = raw;
        source = raw.source;
        version = raw.version || null;
        component = "ready";
      }
    }
  } catch {
    // 损坏指针留待 getRuntime 报告 integrity-failed
  }

  function isCurrentGeneration() {
    return !disposed && slot.generation === myGeneration;
  }

  /* 销毁与取消同义：事务执行体每次 await 恢复后都要再看一眼，任何一道闸命中都在下一次写盘 / 起进程之前退出
   * （第四轮复核 R4-1 / R4-M2：dispose() 返回之后，旧实例不得再删盘、写盘、拉锁或弹框） */
  const gone = (ac) => disposed || Boolean(ac && ac.signal.aborted);

  function buildSnapshot() {
    seq = (slot.seq = (slot.seq || 0) + 1);
    const pinnedVersion = manifest.version || null;
    return {
      apiVersion: API_VERSION,
      seq,
      component,
      sensor,
      source,
      version,
      pinnedVersion,
      updateAvailable: Boolean(source && version && pinnedVersion && version !== pinnedVersion),
      platform: {
        os: targetInfo.os,
        arch: targetInfo.arch,
        target: targetInfo.target,
        supported: targetInfo.supported,
        reason: targetInfo.reason,
      },
      asset: targetInfo.asset
        ? { id: targetInfo.asset.id, name: targetInfo.asset.name, bytes: targetInfo.asset.size }
        : null,
      elevated,
      operation: operation ? { ...operation } : null,
      lastOperation: lastOperation ? { ...lastOperation } : null,
      external: externalList.map((e) => ({ candidateId: e.candidateId, label: e.label })),
      error,
    };
  }

  function emit(force = true) {
    if (!isCurrentGeneration()) return;
    if (!force) {
      const now = Date.now();
      if (now - lastProgressEmitAt < PROGRESS_THROTTLE_MS) return;
      lastProgressEmitAt = now;
    }
    try {
      onEvent(buildSnapshot());
    } catch {
      // 忽略订阅者异常
    }
  }

  async function ensureElevatedChecked() {
    if (elevated === null) {
      elevated = await isElevatedImpl();
    }
    return elevated;
  }

  async function ensurePrefixChecked() {
    if (cachedPrefix === null) {
      const rosetta = await isRosettaImpl();
      cachedPrefix = rosetta ? ["/usr/bin/arch", "-arm64"] : [];
    }
    return cachedPrefix;
  }

  async function waitForProbeBarrier() {
    samplingPaused = true;
    if (!activeProbePromise) return;
    let timer;
    await Promise.race([
      activeProbePromise.catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, PROBE_BARRIER_TIMEOUT_MS);
        if (typeof timer.unref === "function") timer.unref();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  function runExclusiveFastfetch(opts) {
    activeProbeIdentity = "__op__";
    const p = runFastfetch(opts).finally(() => {
      if (activeProbePromise === p) {
        activeProbePromise = null;
        activeProbeIdentity = null;
      }
    });
    activeProbePromise = p;
    return p;
  }

  async function cleanupOrphansUnderLock(keepDirName) {
    // 仅在持锁且无活跃事务时清理 staging/*, trash/* 与无指针引用的 versions/*
    for (const seg of ["staging", "trash"]) {
      const dir = path.join(rootDir, seg);
      try {
        const chainOk = await assertNoSymlinkChain(runtimeDir, ["tools", "fastfetch", seg]).catch(() => false);
        if (!chainOk) continue;
        const items = await fsp.readdir(dir);
        for (const name of items) {
          await safeRemoveManagedTree(path.join(dir, name), dir, fsp, { runtimeDir, platform }).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    try {
      const verChainOk = await assertNoSymlinkChain(runtimeDir, ["tools", "fastfetch", "versions"]).catch(() => false);
      if (!verChainOk) return;
      const vers = await fsp.readdir(versionsDir);
      for (const name of vers) {
        if (keepDirName && name === keepDirName) continue;
        const srcPath = path.join(versionsDir, name);
        const dstPath = path.join(trashDir, `${Date.now()}-${randomId().slice(0, 6)}`);
        try {
          await ensureManagedDirChain(runtimeDir, ["tools", "fastfetch", "trash"], platform);
          await retryWinBusy(() => fsp.rename(srcPath, dstPath));
          await safeRemoveManagedTree(dstPath, trashDir, fsp, { runtimeDir, platform }).catch(() => {});
        } catch {
          // 留待下次持锁清理
        }
      }
    } catch {
      // ignore
    }
  }

  function status() {
    return buildSnapshot();
  }

  function noteSensor(parsed) {
    if (!isCurrentGeneration() || !parsed || typeof parsed !== "object") return;
    if (typeof parsed.sensorState === "string" && parsed.sensorState !== sensor) {
      sensor = parsed.sensorState;
      emit(true);   // 只在状态变化时广播：每拍的相同状态不再向所有窗口推帧，也不再把卡片上的短时提示抹掉
    }
  }

  function isBusy() {
    return opGuardBusy || operation !== null;
  }

  function invalidate() {
    cachedPointer = null;
    cachedPointerStat = null;
    cachedIdentityMeta = null;
    winSampleCount = 0;
  }

  async function detect() {
    if (!targetInfo.supported) {
      return { ok: false, errorCode: ERROR_CODES.UNSUPPORTED_PLATFORM };
    }
    if (disposed) return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    if (activeDetectPromise) return activeDetectPromise;
    const now = Date.now();
    if (now - lastDetectAt < DETECT_COOLDOWN_MS && lastDetectAt > 0) {
      return { ok: true, status: buildSnapshot() };
    }
    activeDetectPromise = (async () => {
      try {
        const found = await detectExternal({
          platform,
          env,
          externalPaths: deps.externalPaths,
        });
        if (!isCurrentGeneration()) return { ok: false, errorCode: ERROR_CODES.STALE_OPERATION };
        externalList = found;
        lastDetectAt = Date.now();
        if (component === "absent" && found.length > 0) {
          component = "external-found";
        } else if (component === "external-found" && found.length === 0) {
          component = "absent";   // 外部程序已被删：不能停在「发现系统版本」
        }
        const snap = buildSnapshot();
        emit(true);
        return { ok: true, status: snap };
      } finally {
        activeDetectPromise = null;
      }
    })();
    return activeDetectPromise;
  }

  async function runInstallTransaction({ kind, importZipPath }) {
    const prevReady = component === "ready" && source !== null;
    const prevComponent = component;
    const prevError = error;
    const opId = randomId();
    const ac = new AbortController();
    activeOpAbort = ac;

    operation = {
      id: opId,
      generation: myGeneration,
      kind,
      phase: "resolving",
      receivedBytes: 0,
      totalBytes: targetInfo.asset.size,
      cancellable: true,
      startedAt: Date.now(),
      errorCode: null,
    };
    if (!prevReady) component = "installing";
    error = null;
    emit(true);

    let lock = null;
    let opStagingDir = null;

    const finishOp = (finalPhase, errCode = null) => {
      operation = null;
      lastOperation = { id: opId, kind, phase: finalPhase, errorCode: errCode, endedAt: Date.now() };
      if (finalPhase === "done") {
        component = "ready";
        error = null;
      } else if (prevReady && source !== null) {
        // 事务期间指针已被外部删除（getRuntime() 已把 source 同步为空）时不能凭进入时的快照恢复成 ready：
        // 那会留下 component:"ready" + source:null 的半截状态，采样、卸载与重装全部锁死（第四轮复核 R4-2）
        component = "ready";
        error = null;
      } else if (finalPhase === "cancelled" && prevComponent === "failed") {
        component = "failed";   // 取消不改写进入前的失败态（如完整性异常）：否则会得到挂着旧 source 的 absent
        error = prevError;
      } else if (finalPhase === "cancelled") {
        component = externalList.length > 0 ? "external-found" : "absent";
        error = null;
      } else {
        component = "failed";
        error = errCode;
      }
      if (!disposed) samplingPaused = false;   // 已销毁的实例不再恢复采样
      emit(true);
      if (isCurrentGeneration()) {
        if (finalPhase === "failed") {
          onRuntimeChanged("op-failed");
        } else if (finalPhase === "cancelled") {
          onRuntimeChanged("op-cancelled");
        }
      }
    };

    try {
      // 1. 取跨进程锁
      lock = await acquireInstallLock({ runtimeDir, lockPath, python, spawnImpl, signal: ac.signal });
      if (!lock.ok) {
        // 取锁期间被取消 / 销毁（等锁的 helper 已被打断）：按 cancelled 收尾，不把用户取消记成「依赖不可用」——与授权、卸载两个入口同款
        if (ac.signal.aborted || lock.errorCode === ERROR_CODES.CANCELLED) finishOp("cancelled", ERROR_CODES.CANCELLED);
        else finishOp("failed", lock.errorCode);
        return;
      }
      if (ac.signal.aborted) {
        finishOp("cancelled", ERROR_CODES.CANCELLED);
        return;
      }

      // 2. 创建私有 staging/<opId> 与 payload（自 runtimeDir 起逐级校验非符号链接与 realpath 归属）
      await ensureManagedDirChain(runtimeDir, ["tools", "fastfetch", "staging"], platform);
      opStagingDir = path.join(stagingDir, opId);
      const payloadDir = path.join(opStagingDir, "payload");
      await fsp.mkdir(opStagingDir, { mode: 0o700 });
      const opDirSt = await fsp.lstat(opStagingDir);
      if (!opDirSt.isDirectory() || opDirSt.isSymbolicLink()) {
        finishOp("failed", ERROR_CODES.ARCHIVE_INVALID);
        return;
      }
      await fsp.mkdir(payloadDir, { mode: 0o700 });
      const payDirSt = await fsp.lstat(payloadDir);
      if (!payDirSt.isDirectory() || payDirSt.isSymbolicLink()) {
        finishOp("failed", ERROR_CODES.ARCHIVE_INVALID);
        return;
      }

      const archivePath = path.join(opStagingDir, "archive.zip");
      const asset = targetInfo.asset;

      // 3. 下载或导入（导入先复制到 staging 独占副本，单句柄校验大小并边拷边算 SHA256，消除 TOCTOU）
      if (importZipPath) {
        operation.phase = "verifying";
        emit(true);
        let copyRes = null;
        try {
          // 建完 staging 先看一眼：导入源可能很大，复制开始前与复制过程中都要能被取消 / 销毁打断
          if (disposed || ac.signal.aborted) {
            const err = new Error("import copy aborted");
            err.errorCode = ERROR_CODES.CANCELLED;
            throw err;
          }
          if (typeof deps.copyImportImpl === "function") {
            await deps.copyImportImpl(importZipPath, archivePath, asset.size, ac.signal);
          } else {
            copyRes = await copyRegularFileExclusive(importZipPath, archivePath, asset.size, platform, fsp, ac.signal);
          }
        } catch (err) {
          const copyCode = err && err.errorCode ? err.errorCode : mapFsError(err);
          finishOp(copyCode === ERROR_CODES.CANCELLED ? "cancelled" : "failed", copyCode);
          return;
        }
        const stagedSt = await fsp.lstat(archivePath);
        if (!stagedSt.isFile() || stagedSt.isSymbolicLink() || stagedSt.size !== asset.size) {
          finishOp("failed", ERROR_CODES.CHECKSUM_MISMATCH);
          return;
        }
        const stagedSha = (copyRes && copyRes.sha256) ? copyRes.sha256 : await sha256File(archivePath);
        if (stagedSha !== asset.sha256) {
          finishOp("failed", ERROR_CODES.CHECKSUM_MISMATCH);
          return;
        }
      } else {
        operation.phase = "downloading";
        emit(true);
        const dlUrl = `${manifest.downloadBaseUrl}${asset.name}`;
        const dlRes = await downloadPinned({
          url: dlUrl,
          destPath: archivePath,
          expectedSize: asset.size,
          expectedSha256: asset.sha256,
          allowedHosts: manifest.allowedDownloadHosts,
          signal: ac.signal,
          httpsImpl,
          onAttempt: (n) => {
            // 重试可观测（specs §6 operation.attempts 可选字段）：旧浮层不读也不出错——热文件可能先于冷文件部署
            if (!operation || operation.id !== opId) return;
            operation.attempts = n;
            emit(false);
          },
          onProgress: (rec, tot) => {
            if (!operation || operation.id !== opId) return;
            operation.receivedBytes = rec;
            operation.totalBytes = tot;
            emit(false);
          },
        });
        if (!dlRes.ok) {
          if (operation && operation.id === opId && typeof dlRes.attempts === "number") {
            operation.attempts = dlRes.attempts;
          }
          finishOp(dlRes.errorCode === ERROR_CODES.CANCELLED ? "cancelled" : "failed", dlRes.errorCode);
          return;
        }
      }

      if (ac.signal.aborted) {
        finishOp("cancelled", ERROR_CODES.CANCELLED);
        return;
      }

      // 4. 安全解压并逐文件复核 SHA256
      operation.phase = "extracting";
      emit(true);
      const exRes = await extractFiles(archivePath, payloadDir, asset.runtimeFiles, {
        signal: ac.signal,
        platform,
      });
      if (!exRes.ok) {
        finishOp(exRes.errorCode === ERROR_CODES.CANCELLED ? "cancelled" : "failed", exRes.errorCode);
        return;
      }

      // 写入受控配置文件（独占写入）并计算哈希
      const cfgFullPath = path.join(payloadDir, "sensor-config.json");
      const cfgGpuPath = path.join(payloadDir, "sensor-config-gpu.json");
      await writeExclusiveFile(cfgFullPath, SENSOR_CONFIG_FULL, 0o644, platform);
      await writeExclusiveFile(cfgGpuPath, SENSOR_CONFIG_GPU, 0o644, platform);

      const filesRecord = {
        ...exRes.files,
        "sensor-config.json": { size: Buffer.byteLength(SENSOR_CONFIG_FULL), sha256: sha256Buffer(Buffer.from(SENSOR_CONFIG_FULL)) },
        "sensor-config-gpu.json": { size: Buffer.byteLength(SENSOR_CONFIG_GPU), sha256: sha256Buffer(Buffer.from(SENSOR_CONFIG_GPU)) },
      };

      // 5. testing：--version-raw 与最小采样（先过探测栅栏并纳入单飞，保证同一时刻最多一个 Fastfetch 进程）
      operation.phase = "testing";
      emit(true);
      await waitForProbeBarrier();
      if (ac.signal.aborted) {
        finishOp("cancelled", ERROR_CODES.CANCELLED);
        return;
      }
      const binPath = path.join(payloadDir, asset.binaryName);
      const prefix = await ensurePrefixChecked();
      const elev = await ensureElevatedChecked();
      const envObj = safeEnv(platform, payloadDir, env);

      const verRes = await runExclusiveFastfetch({
        binary: binPath,
        args: ["--version-raw"],
        cwd: payloadDir,
        env: envObj,
        prefix,
        timeoutMs: INSTALL_VERSION_TIMEOUT_MS,
        signal: ac.signal,
        spawnImpl,
        platform,
      });
      if (!verRes.ok) {
        finishOp(verRes.errorCode === "aborted" ? "cancelled" : "failed",
          verRes.errorCode === "aborted" ? ERROR_CODES.CANCELLED : ERROR_CODES.EXECUTION_FAILED);
        return;
      }
      const actualVer = verRes.stdout.trim().split(/\s+/)[0];
      if (actualVer !== manifest.version) {
        finishOp("failed", ERROR_CODES.VERSION_MISMATCH);
        return;
      }

      const testCfg = (platform === "win32" && arch === "x64" && elev) ? cfgGpuPath : cfgFullPath;
      const sampleRes = await runExclusiveFastfetch({
        binary: binPath,
        args: ["--config", testCfg, "--format", "json", "--pipe", "true"],
        cwd: payloadDir,
        env: envObj,
        prefix,
        timeoutMs: INSTALL_SAMPLE_TIMEOUT_MS,
        signal: ac.signal,
        spawnImpl,
        platform,
      });
      if (!sampleRes.ok) {
        finishOp(sampleRes.errorCode === "aborted" ? "cancelled" : "failed",
          sampleRes.errorCode === "aborted" ? ERROR_CODES.CANCELLED : ERROR_CODES.EXECUTION_FAILED);
        return;
      }

      const parsed = parse(sampleRes.stdout, platform);
      if (!parsed || !parsed.ok) {
        finishOp("failed", ERROR_CODES.EXECUTION_FAILED);
        return;
      }

      // 6. 写 install.json
      const installedAt = new Date().toISOString();
      const installRecord = {
        schemaVersion: 1,
        version: manifest.version,
        tag: manifest.tag,
        commit: manifest.commit,
        assetId: asset.id,
        archiveSha256: asset.sha256,
        files: filesRecord,
        installedAt,
      };
      await writeExclusiveFile(path.join(payloadDir, "install.json"), JSON.stringify(installRecord, null, 2) + "\n", 0o644, platform);

      // 7. 提交栅栏：最后一次检查取消，未取消则同步置 committing + cancellable:false
      if (ac.signal.aborted) {
        finishOp("cancelled", ERROR_CODES.CANCELLED);
        return;
      }
      operation.phase = "committing";
      operation.cancellable = false;
      emit(true);

      // 暂停采样并等在途探测退出
      await waitForProbeBarrier();

      await ensureManagedDirChain(runtimeDir, ["tools", "fastfetch", "versions"], platform);
      const verDirName = `${manifest.version}-${asset.id}-${opId.slice(0, 8)}`;
      const finalVerDir = path.join(versionsDir, verDirName);
      await retryWinBusy(() => fsp.rename(payloadDir, finalVerDir));

      const pointer = {
        schemaVersion: 1,
        source: "managed",
        version: manifest.version,
        assetId: asset.id,
        dir: `versions/${verDirName}`,
        installedAt,
      };
      await atomicWriteJson(currentJsonPath, pointer, fsp, platform);

      runtimeEpoch += 1;
      cachedPointer = pointer;
      cachedIdentityMeta = null;
      source = "managed";
      version = manifest.version;
      sensor = parsed.sensorState || "unknown";
      if (!disposed) samplingPaused = false;

      if (isCurrentGeneration()) onRuntimeChanged("commit");
      await cleanupOrphansUnderLock(verDirName);
      finishOp("done", null);
    } catch (err) {
      if (!disposed) samplingPaused = false;
      finishOp("failed", err && err.errorCode ? err.errorCode : mapFsError(err));
    } finally {
      if (!disposed) samplingPaused = false;
      if (opStagingDir) {
        await safeRemoveManagedTree(opStagingDir, stagingDir, fsp, { runtimeDir, platform }).catch(() => {});
      }
      if (lock && lock.ok) {
        await lock.release().catch(() => {});
      }
      activeOpAbort = null;
      activeOpPromise = null;
      opGuardBusy = false;
    }
  }

  async function install(kind = "install") {
    if (!targetInfo.supported) {
      return { ok: false, errorCode: ERROR_CODES.UNSUPPORTED_PLATFORM };
    }
    // 已销毁的实例（退出 / 热换后迟到的调用）不弹原生确认框
    if (disposed) return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    if (kind !== "install" && kind !== "update" && kind !== "reinstall") {
      return { ok: false, errorCode: ERROR_CODES.EXECUTION_FAILED };
    }
    if ((kind === "update" || kind === "reinstall") && (source !== "managed" || component !== "ready")) {
      return { ok: false, errorCode: ERROR_CODES.NOT_INSTALLED };
    }
    // 同步闸门：任何 await 之前置忙
    if (opGuardBusy || operation) {
      return { ok: false, errorCode: ERROR_CODES.BUSY };
    }
    opGuardBusy = true;

    try {
      const ok = await confirm(kind, {
        version: manifest.version,
        assetName: targetInfo.asset.name,
        bytes: targetInfo.asset.size,
      });
      if (!ok) {
        opGuardBusy = false;
        return { ok: false, errorCode: ERROR_CODES.USER_DECLINED };
      }
      if (disposed) {
        opGuardBusy = false;
        return { ok: false, errorCode: ERROR_CODES.CANCELLED };   // 对话框期间实例被销毁（退出/热换）：不再启动事务与下载
      }
      const p = runInstallTransaction({ kind, importZipPath: null });
      activeOpPromise = p;
      const opId = operation ? operation.id : null;
      return { ok: true, operationId: opId };
    } catch {
      // 确认框抛异常时实例已销毁（退出 / 热换）：按 cancelled 回执，与卸载、授权两个入口同款（R5 收口的对称面）
      opGuardBusy = false;
      return { ok: false, errorCode: disposed ? ERROR_CODES.CANCELLED : ERROR_CODES.EXECUTION_FAILED };
    }
  }

  async function importZip() {
    if (!targetInfo.supported) {
      return { ok: false, errorCode: ERROR_CODES.UNSUPPORTED_PLATFORM };
    }
    // 已销毁的实例（退出 / 热换后迟到的调用）不弹原生文件选择框
    if (disposed) return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    if (opGuardBusy || operation) {
      return { ok: false, errorCode: ERROR_CODES.BUSY };
    }
    opGuardBusy = true;

    try {
      const picked = await pickFile();
      if (!picked || typeof picked !== "string") {
        opGuardBusy = false;
        return { ok: false, errorCode: ERROR_CODES.USER_DECLINED };
      }
      if (disposed) {
        opGuardBusy = false;
        return { ok: false, errorCode: ERROR_CODES.CANCELLED };
      }
      const p = runInstallTransaction({ kind: "import", importZipPath: picked });
      activeOpPromise = p;
      const opId = operation ? operation.id : null;
      return { ok: true, operationId: opId };
    } catch {
      // 文件选择框抛异常时实例已销毁（退出 / 热换）：按 cancelled 回执，与卸载、授权两个入口同款
      opGuardBusy = false;
      return { ok: false, errorCode: disposed ? ERROR_CODES.CANCELLED : ERROR_CODES.EXECUTION_FAILED };
    }
  }

  async function cancel(operationId) {
    if (!operation || operation.id !== operationId) {
      return { ok: false, errorCode: ERROR_CODES.STALE_OPERATION, cancelled: false };
    }
    if (!operation.cancellable || operation.phase === "committing") {
      return { ok: false, errorCode: ERROR_CODES.TOO_LATE, cancelled: false };
    }
    if (activeOpAbort) {
      activeOpAbort.abort();
    }
    return { ok: true, cancelled: true };
  }

  async function useExternal(candidateId) {
    if (!targetInfo.supported) {
      return { ok: false, errorCode: ERROR_CODES.UNSUPPORTED_PLATFORM };
    }
    // 已销毁的实例（退出 / 热换后迟到的调用）不弹原生确认框
    if (disposed) return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    if (opGuardBusy || operation) {
      return { ok: false, errorCode: ERROR_CODES.BUSY };
    }
    const cand = externalList.find((c) => c.candidateId === candidateId);
    if (!cand) {
      return { ok: false, errorCode: ERROR_CODES.STALE_OPERATION };
    }
    opGuardBusy = true;
    const ac = new AbortController();
    activeOpAbort = ac;
    // 对话框阶段还没有任何在途事务：从这个阶段离开时由这里放开同步闸门与中止句柄
    const releaseEntry = () => {
      if (activeOpAbort === ac) activeOpAbort = null;
      opGuardBusy = false;
    };
    let confirmRealpath = "";
    try {
      // 候选路径本身就不合法（UNC / 设备路径 / 相对路径）时不进确认框、也不去解析它：远程共享上的二进制连问都不问
      if (isUncOrDevicePath(cand._absPath)) {
        releaseEntry();
        return { ok: false, errorCode: ERROR_CODES.INTEGRITY_FAILED };
      }
      confirmRealpath = cand._realpath || await fsp.realpath(cand._absPath).catch(() => "");
      if (isUncOrDevicePath(confirmRealpath)) {
        releaseEntry();
        return { ok: false, errorCode: ERROR_CODES.INTEGRITY_FAILED };
      }
      const ok = await confirm("use-external", { label: cand.label, realpath: confirmRealpath });
      if (!ok) {
        releaseEntry();
        return { ok: false, errorCode: ERROR_CODES.USER_DECLINED };
      }
    } catch (err) {
      releaseEntry();
      return { ok: false, errorCode: disposed ? ERROR_CODES.CANCELLED : mapFsError(err) };
    }
    // 对话框期间实例被销毁（退出 / 热换）：即使收到确认也不取锁、不建目录、不起子进程
    if (gone(ac)) {
      releaseEntry();
      return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    }
    // 确认之后的执行体登记为在途事务：dispose() 等它收尾、放锁之后才返回，热换的忙态判定也能看见它
    const p = runUseExternal(cand, confirmRealpath, ac).finally(() => {
      if (activeOpPromise === p) activeOpPromise = null;
    });
    activeOpPromise = p;
    return p;
  }

  async function runUseExternal(cand, confirmRealpath, ac) {
    const cancelled = () => ({ ok: false, errorCode: ERROR_CODES.CANCELLED });

    let lock = null;
    const prevComponent = component;
    let enteredAuthorizing = false;
    let pausedSampling = false;
    let notifiedRuntimeChange = false;
    let succeeded = false;
    try {
      lock = await acquireInstallLock({ runtimeDir, lockPath, python, spawnImpl, signal: ac.signal });
      if (!lock.ok) {
        return gone(ac) ? cancelled() : { ok: false, errorCode: lock.errorCode };
      }
      if (gone(ac)) return cancelled();   // 取锁期间被销毁：不进入验证、不写盘

      component = "authorizing";
      enteredAuthorizing = true;
      emit(true);

      pausedSampling = true;
      await waitForProbeBarrier();
      if (gone(ac)) return cancelled();   // 栅栏期间被销毁

      const real = await fsp.realpath(cand._absPath);
      if (gone(ac)) return cancelled();
      // 用户确认的是 confirmRealpath：持锁后真路径必须与之一致，否则按完整性失败处理（安全审查 R3-m2）
      if (!samePath(real, confirmRealpath, platform)) {
        return { ok: false, errorCode: ERROR_CODES.INTEGRITY_FAILED };
      }
      const st = await fsp.stat(real);
      if (!st.isFile() || !(await isSafeExternalTarget(real, platform, fsp))) {
        return { ok: false, errorCode: ERROR_CODES.INTEGRITY_FAILED };
      }
      if (gone(ac)) return cancelled();
      const sha = await sha256File(real);
      if (gone(ac)) return cancelled();
      const cwd = path.dirname(real);
      const prefix = await ensurePrefixChecked();
      if (gone(ac)) return cancelled();
      const envObj = safeEnv(platform, cwd, env);

      const verRes = await runExclusiveFastfetch({
        binary: real,
        args: ["--version-raw"],
        cwd,
        env: envObj,
        prefix,
        timeoutMs: INSTALL_VERSION_TIMEOUT_MS,
        signal: ac.signal,
        spawnImpl,
        platform,
      });
      if (!verRes.ok) {
        return { ok: false, errorCode: disposed || ac.signal.aborted ? ERROR_CODES.CANCELLED : ERROR_CODES.EXECUTION_FAILED };
      }
      const actualVer = verRes.stdout.trim().split(/\s+/)[0];
      if (disposed || ac.signal.aborted) {
        return { ok: false, errorCode: ERROR_CODES.CANCELLED };   // 版本检查期间被销毁：不写外部配置、不落指针
      }
      if (actualVer !== manifest.version) {
        return { ok: false, errorCode: ERROR_CODES.VERSION_MISMATCH };
      }

      // 在受控目录原子写入外部配置（逐级防符号链接 + O_EXCL|O_NOFOLLOW）
      await ensureManagedDirChain(runtimeDir, ["tools", "fastfetch"], platform);
      if (gone(ac)) return cancelled();
      const extCfgFull = path.join(rootDir, "external-sensor-config.json");
      const extCfgGpu = path.join(rootDir, "external-sensor-config-gpu.json");
      await atomicWriteText(extCfgFull, SENSOR_CONFIG_FULL, 0o644, platform, fsp);
      if (gone(ac)) return cancelled();
      await atomicWriteText(extCfgGpu, SENSOR_CONFIG_GPU, 0o644, platform, fsp);
      if (gone(ac)) return cancelled();

      const elev = await ensureElevatedChecked();
      if (gone(ac)) return cancelled();
      const testCfg = (platform === "win32" && arch === "x64" && elev) ? extCfgGpu : extCfgFull;
      const sampleRes = await runExclusiveFastfetch({
        binary: real,
        args: ["--config", testCfg, "--format", "json", "--pipe", "true"],
        cwd,
        env: envObj,
        prefix,
        timeoutMs: INSTALL_SAMPLE_TIMEOUT_MS,
        signal: ac.signal,
        spawnImpl,
        platform,
      });
      if (!sampleRes.ok) {
        return { ok: false, errorCode: disposed || ac.signal.aborted ? ERROR_CODES.CANCELLED : ERROR_CODES.EXECUTION_FAILED };
      }
      if (disposed || ac.signal.aborted) {
        return { ok: false, errorCode: ERROR_CODES.CANCELLED };
      }
      const parsed = parse(sampleRes.stdout, platform);
      if (!parsed || !parsed.ok) {
        return { ok: false, errorCode: ERROR_CODES.EXECUTION_FAILED };
      }

      const pointer = {
        schemaVersion: 1,
        source: "external",
        version: actualVer,
        binary: cand._absPath,
        realpath: real,
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        ino: st.ino,
        dev: st.dev,
        sha256: sha,
        authorizedAt: new Date().toISOString(),
      };
      // 落指针是这次授权的提交点：提交前最后一刻再看一眼
      if (gone(ac)) return cancelled();
      await atomicWriteJson(currentJsonPath, pointer);
      runtimeEpoch += 1;
      cachedPointer = pointer;
      cachedIdentityMeta = null;
      source = "external";
      version = actualVer;
      component = "ready";
      sensor = parsed.sensorState || "unknown";
      error = null;
      succeeded = true;
      if (!disposed) samplingPaused = false;
      if (isCurrentGeneration()) onRuntimeChanged("external");
      notifiedRuntimeChange = true;
      const snap = buildSnapshot();
      emit(true);
      return { ok: true, status: snap };
    } catch (err) {
      return { ok: false, errorCode: disposed ? ERROR_CODES.CANCELLED : mapFsError(err) };
    } finally {
      if (!disposed) samplingPaused = false;
      if (enteredAuthorizing && !succeeded) {
        component = prevComponent;
        emit(true);
      }
      if (pausedSampling && !notifiedRuntimeChange && isCurrentGeneration()) {
        onRuntimeChanged("op-failed");
      }
      if (lock && lock.ok) await lock.release().catch(() => {});
      if (activeOpAbort === ac) activeOpAbort = null;
      opGuardBusy = false;
    }
  }

  async function uninstall() {
    // 已销毁的实例（退出 / 热换后迟到的调用）不弹原生确认框
    if (disposed) return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    if (opGuardBusy || operation) {
      return { ok: false, errorCode: ERROR_CODES.BUSY };
    }
    if (!source && !fs.existsSync(currentJsonPath)) {
      return { ok: false, errorCode: ERROR_CODES.NOT_INSTALLED };
    }
    opGuardBusy = true;
    const ac = new AbortController();
    activeOpAbort = ac;
    // 对话框阶段还没有任何在途事务：从这个阶段离开时由这里放开同步闸门与中止句柄
    const releaseEntry = () => {
      if (activeOpAbort === ac) activeOpAbort = null;
      opGuardBusy = false;
    };
    let confirmed = false;
    try {
      confirmed = (await confirm("uninstall", { source, version })) === true;
    } catch (err) {
      releaseEntry();
      // 与 useExternal 入口对齐：对话框期间实例被销毁，一律按「已取消」回执，不把底层错误码透出去（安全复核 R5 建议）
      return { ok: false, errorCode: disposed ? ERROR_CODES.CANCELLED : mapFsError(err) };
    }
    if (!confirmed) {
      releaseEntry();
      return { ok: false, errorCode: ERROR_CODES.USER_DECLINED };
    }
    // 对话框期间实例被销毁（退出 / 热换）：即使收到确认也不取锁、不删任何东西
    if (gone(ac)) {
      releaseEntry();
      return { ok: false, errorCode: ERROR_CODES.CANCELLED };
    }
    // 确认之后的执行体登记为在途事务：dispose() 等它收尾、放锁之后才返回
    const p = runUninstall(ac).finally(() => {
      if (activeOpPromise === p) activeOpPromise = null;
    });
    activeOpPromise = p;
    return p;
  }

  async function runUninstall(ac) {
    const cancelled = () => ({ ok: false, errorCode: ERROR_CODES.CANCELLED });

    let lock = null;
    const prevComponent = component;
    let enteredUninstalling = false;
    let pausedSampling = false;
    let notifiedRuntimeChange = false;
    let succeeded = false;
    try {
      lock = await acquireInstallLock({ runtimeDir, lockPath, python, spawnImpl, signal: ac.signal });
      if (!lock.ok) {
        return gone(ac) ? cancelled() : { ok: false, errorCode: lock.errorCode };
      }
      if (gone(ac)) return cancelled();

      component = "uninstalling";
      enteredUninstalling = true;
      emit(true);

      pausedSampling = true;
      await waitForProbeBarrier();
      if (gone(ac)) return cancelled();   // 栅栏期间被销毁：指针与版本目录原样保留

      let ptr = null;
      try {
        ptr = JSON.parse(await fsp.readFile(currentJsonPath, "utf8"));
      } catch {
        // ignore
      }
      if (gone(ac)) return cancelled();   // 不可逆删除前的最后一道闸

      await fsp.unlink(currentJsonPath).catch(() => {});
      runtimeEpoch += 1;
      let partialCleanup = false;

      if (ptr && ptr.source === "managed" && typeof ptr.dir === "string" && VERSION_DIR_RE.test(ptr.dir)) {
        const targetVerDir = path.join(rootDir, ptr.dir);
        try {
          await safeRemoveManagedTree(targetVerDir, versionsDir, fsp, { runtimeDir, platform });
        } catch {
          partialCleanup = true;
        }
      }
      // external 模式绝不删外部文件

      cachedPointer = null;
      cachedIdentityMeta = null;
      source = null;
      version = null;
      sensor = "unknown";
      error = null;
      component = externalList.length > 0 ? "external-found" : "absent";
      succeeded = true;
      if (!disposed) samplingPaused = false;

      if (isCurrentGeneration()) onRuntimeChanged("uninstall");
      notifiedRuntimeChange = true;
      emit(true);
      return partialCleanup ? { ok: true, partialCleanup: true } : { ok: true };
    } catch (err) {
      return { ok: false, errorCode: disposed ? ERROR_CODES.CANCELLED : mapFsError(err) };
    } finally {
      if (!disposed) samplingPaused = false;
      if (enteredUninstalling && !succeeded) {
        component = prevComponent;
        emit(true);
      }
      if (pausedSampling && !notifiedRuntimeChange && isCurrentGeneration()) {
        onRuntimeChanged("op-failed");
      }
      if (lock && lock.ok) await lock.release().catch(() => {});
      if (activeOpAbort === ac) activeOpAbort = null;
      opGuardBusy = false;
    }
  }

  /**
   * 异步获取并校验当前受控运行时描述符（逐级 lstat、版本目录封闭性、指针新鲜度与元数据/SHA256 核对）。
   * @returns {Promise<object|null>} RuntimeDescriptor 或 null
   */
  async function getRuntime() {
    if (!targetInfo.supported || samplingPaused || disposed) return null;
    const myEpoch = runtimeEpoch;
    /* 跨越 await 的一致性守卫（功能审查 R3 NF-1）：读取期间若运行时已被提交/授权/卸载替换、进入采样暂停，
     * 或实例已销毁，这次读取观测到的是旧世界——静默返回 null，绝不把状态改写成「完整性异常」。 */
    const stale = () => disposed || samplingPaused || runtimeEpoch !== myEpoch;
    const markStale = () => null;

    /* 完整性失败：只在读取仍然新鲜时落状态（进入 failed/integrity-failed 并清掉缓存），否则按过期读取静默返回 */
    const markIntegrityFailed = () => {
      if (stale()) return markStale();
      cachedPointer = null;
      cachedPointerStat = null;
      cachedIdentityMeta = null;
      component = "failed";
      error = ERROR_CODES.INTEGRITY_FAILED;
      emit(true);
      return null;
    };

    let ptrSt;
    try {
      ptrSt = await fsp.lstat(currentJsonPath);
    } catch (err) {
      if (stale()) return markStale();
      // 只有「指针文件不存在」才是未安装；权限异常等其它文件系统错误按完整性失败处理，绝不清空状态面（第四轮复核 R4-2 / R4-m1）
      if (!err || err.code !== "ENOENT") return markIntegrityFailed();
      cachedPointer = null;
      cachedPointerStat = null;
      cachedIdentityMeta = null;
      if (source !== null || component === "ready") {
        // 指针文件被外部删除：状态面跟上磁盘事实，不让卡片停在「已安装」而采样说未安装
        source = null;
        version = null;
        sensor = "unknown";
        error = null;
        // 候选列表是上次 detect() 的快照，可能同样过期：清空并回到 absent，下一次 detect() 再如实转移
        externalList = [];
        component = "absent";
        emit(true);
      }
      return null;
    }
    if (stale()) return markStale();
    if (!ptrSt.isFile() || ptrSt.isSymbolicLink()) {
      return markIntegrityFailed();
    }

    const pointerChanged = !cachedPointer || !cachedPointerStat ||
      ptrSt.mtimeMs !== cachedPointerStat.mtimeMs ||
      ptrSt.size !== cachedPointerStat.size ||
      ptrSt.ino !== cachedPointerStat.ino;

    if (pointerChanged) {
      let parsedPointer = null;
      try {
        parsedPointer = JSON.parse(await fsp.readFile(currentJsonPath, "utf8"));
      } catch {
        return markIntegrityFailed();
      }
      if (stale()) return markStale();
      cachedPointer = parsedPointer;
      cachedPointerStat = { mtimeMs: ptrSt.mtimeMs, size: ptrSt.size, ino: ptrSt.ino };
      cachedIdentityMeta = null;
    }

    const ptr = cachedPointer;
    if (!ptr || ptr.schemaVersion !== 1) {
      return markIntegrityFailed();
    }

    /* 状态面只在运行时校验全部通过后才跟上指针：校验中途作废（stale）或失败的读取不得留下 source / ready 的半截状态
     * （第四轮复核 R4-m1）。 */
    const syncStateFace = () => {
      source = ptr.source;
      version = ptr.version || null;
      if (component === "absent" || component === "external-found") {
        component = "ready";
        error = null;
      }
    };

    /* 运行时重新有效（文件被还原；或上次安装 / 更新 / 重试的失败记录还挂着、但磁盘上的版本其实完好）：回到 ready，
     * 失败记录留在 lastOperation；从未有过运行时（source 为空）的失败态不在这里恢复。只在确实处于失败态时发一次事件。 */
    const noteRuntimeRecovered = () => {
      if (stale()) return;
      if (component !== "failed" || source === null) return;
      error = null;
      component = "ready";
      emit(true);
    };

    if (ptr.source === "managed") {
      if (typeof ptr.dir !== "string" || !VERSION_DIR_RE.test(ptr.dir)) {
        return markIntegrityFailed();
      }
      if (ptr.version !== manifest.version) {
        return markIntegrityFailed();
      }
      const verDirName = ptr.dir.slice("versions/".length);
      const asset = manifest.assets[ptr.assetId];
      if (!asset) return markIntegrityFailed();

      // 自 runtimeDir 起逐级 lstat：tools -> fastfetch -> versions -> <verDirName> -> binary
      const chainOk = await assertNoSymlinkChain(runtimeDir, ["tools", "fastfetch", "versions", verDirName, asset.binaryName]).catch(() => false);
      if (!chainOk) return markIntegrityFailed();

      const verDir = path.join(versionsDir, verDirName);
      const binPath = path.join(verDir, asset.binaryName);
      const installJsonPath = path.join(verDir, "install.json");
      const cfgFullPath = path.join(verDir, "sensor-config.json");
      const cfgGpuPath = path.join(verDir, "sensor-config-gpu.json");

      // install.json 与两份受控配置文件必须为常规文件、非符号链接，且配置 SHA256 精确匹配硬编码常量
      for (const p of [installJsonPath, cfgFullPath, cfgGpuPath]) {
        let fSt;
        try {
          fSt = await fsp.lstat(p);
        } catch {
          return markIntegrityFailed();
        }
        if (!fSt.isFile() || fSt.isSymbolicLink()) return markIntegrityFailed();
      }
      const cfgFullSha = await sha256File(cfgFullPath).catch(() => null);
      const cfgGpuSha = await sha256File(cfgGpuPath).catch(() => null);
      if (cfgFullSha !== SENSOR_CONFIG_FULL_SHA256 || cfgGpuSha !== SENSOR_CONFIG_GPU_SHA256) {
        return markIntegrityFailed();
      }

      let installRec;
      try {
        installRec = JSON.parse(await fsp.readFile(installJsonPath, "utf8"));
      } catch {
        return markIntegrityFailed();
      }

      // 冻结 MANIFEST 交叉核对：install.json 中每个 runtimeFiles 哈希必须等于冻结值
      for (const rf of asset.runtimeFiles) {
        const rec = installRec && installRec.files && installRec.files[rf.installName];
        if (!rec || rec.sha256 !== rf.sha256) return markIntegrityFailed();
        if (rf.installName !== asset.binaryName) {
          const rfPath = path.join(verDir, rf.installName);
          let rfSt;
          try {
            rfSt = await fsp.lstat(rfPath);
          } catch {
            return markIntegrityFailed();
          }
          if (!rfSt.isFile() || rfSt.isSymbolicLink()) return markIntegrityFailed();
        }
      }

      // 版本目录封闭性检查：禁止出现清单外文件（如旁落 VERSION.dll）
      const allowedNames = new Set([
        ...asset.runtimeFiles.map((f) => f.installName),
        "sensor-config.json",
        "sensor-config-gpu.json",
        "install.json",
      ]);
      let dirEntries;
      try {
        dirEntries = await fsp.readdir(verDir);
      } catch {
        return markIntegrityFailed();
      }
      for (const name of dirEntries) {
        if (!allowedNames.has(name)) {
          return markIntegrityFailed();
        }
      }

      let st;
      try {
        st = await fsp.lstat(binPath);
      } catch {
        return markIntegrityFailed();
      }
      if (!st.isFile() || st.isSymbolicLink()) return markIntegrityFailed();

      const expectedBinRf = asset.runtimeFiles.find((rf) => rf.installName === asset.binaryName);
      if (!expectedBinRf || !SHA256_RE.test(expectedBinRf.sha256)) return markIntegrityFailed();

      winSampleCount += 1;
      const metaChanged = !cachedIdentityMeta ||
        cachedIdentityMeta.binary !== binPath ||
        cachedIdentityMeta.size !== st.size ||
        cachedIdentityMeta.mtimeMs !== st.mtimeMs ||
        cachedIdentityMeta.ctimeMs !== st.ctimeMs ||
        cachedIdentityMeta.ino !== st.ino ||
        cachedIdentityMeta.dev !== st.dev ||
        (platform === "win32" && winSampleCount % 60 === 0);

      if (metaChanged) {
        const actualSha = await sha256File(binPath).catch(() => null);
        if (actualSha !== expectedBinRf.sha256) return markIntegrityFailed();
        for (const rf of asset.runtimeFiles) {
          if (rf.installName === asset.binaryName) continue;
          const rfSha = await sha256File(path.join(verDir, rf.installName)).catch(() => null);
          if (rfSha !== rf.sha256) return markIntegrityFailed();
        }
        if (stale()) return markStale();   // 算哈希期间运行时已被替换：不把这次旧读取写进缓存
        cachedIdentityMeta = {
          binary: binPath,
          size: st.size,
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          ino: st.ino,
          dev: st.dev,
          sha256: actualSha,
        };
      }
      syncStateFace();
      noteRuntimeRecovered();

      if (stale()) return markStale();
      const elev = await ensureElevatedChecked();
      const prefix = await ensurePrefixChecked();
      if (stale()) return markStale();
      return {
        version: ptr.version,
        source: "managed",
        binary: binPath,
        cwd: verDir,
        config: cfgFullPath,
        configGpuOnly: cfgGpuPath,
        mode: (platform === "win32" && arch === "x64" && elev) ? "gpu-only" : "full",
        identity: expectedBinRf.sha256.slice(0, 16),
        prefix,
      };
    }

    if (ptr.source === "external") {
      if (typeof ptr.realpath !== "string" || !SHA256_RE.test(ptr.sha256 || "")) {
        return markIntegrityFailed();
      }
      // 授权时的条件每次采样都要继续成立：版本等于 pin；真路径是规范的绝对路径——不是 UNC / 设备路径，不含 /./ 与相对段，
      // 中间没有符号链接（先解析再与指针里的写法逐字比对，变形写法一律不接受）；仍在非临时、非全局可写且属主可信的位置
      //（安全审查 R3-M1 / R4-M1）
      if (ptr.version !== manifest.version || isUncOrDevicePath(ptr.realpath) || !isAbsoluteFor(ptr.realpath, platform)) return markIntegrityFailed();
      const real = await fsp.realpath(ptr.realpath).catch(() => null);
      if (stale()) return markStale();
      if (!samePath(real, ptr.realpath, platform)) return markIntegrityFailed();
      if (!(await isSafeExternalTarget(real, platform, fsp).catch(() => false))) return markIntegrityFailed();
      const extCfgFull = path.join(rootDir, "external-sensor-config.json");
      const extCfgGpu = path.join(rootDir, "external-sensor-config-gpu.json");
      for (const [cfgName, cfgPath, expectedSha] of [
        ["external-sensor-config.json", extCfgFull, SENSOR_CONFIG_FULL_SHA256],
        ["external-sensor-config-gpu.json", extCfgGpu, SENSOR_CONFIG_GPU_SHA256],
      ]) {
        const okChain = await assertNoSymlinkChain(runtimeDir, ["tools", "fastfetch", cfgName]).catch(() => false);
        if (!okChain) return markIntegrityFailed();
        let cSt;
        try {
          cSt = await fsp.lstat(cfgPath);
        } catch {
          return markIntegrityFailed();
        }
        if (!cSt.isFile() || cSt.isSymbolicLink()) return markIntegrityFailed();
        const cSha = await sha256File(cfgPath).catch(() => null);
        if (cSha !== expectedSha) return markIntegrityFailed();
      }
      let st;
      try {
        st = await fsp.lstat(ptr.realpath);
      } catch {
        return markIntegrityFailed();
      }
      if (!st.isFile() || st.isSymbolicLink()) return markIntegrityFailed();

      winSampleCount += 1;
      const metaChanged = !cachedIdentityMeta ||
        cachedIdentityMeta.binary !== ptr.realpath ||
        cachedIdentityMeta.size !== st.size ||
        cachedIdentityMeta.mtimeMs !== st.mtimeMs ||
        cachedIdentityMeta.ctimeMs !== st.ctimeMs ||
        cachedIdentityMeta.ino !== st.ino ||
        cachedIdentityMeta.dev !== st.dev ||
        (platform === "win32" && winSampleCount % 60 === 0);

      if (metaChanged) {
        const actualSha = await sha256File(ptr.realpath).catch(() => null);
        if (actualSha !== ptr.sha256) return markIntegrityFailed();
        if (stale()) return markStale();   // 算哈希期间运行时已被替换：不把这次旧读取写进缓存
        cachedIdentityMeta = {
          binary: ptr.realpath,
          size: st.size,
          mtimeMs: st.mtimeMs,
          ctimeMs: st.ctimeMs,
          ino: st.ino,
          dev: st.dev,
          sha256: actualSha,
        };
      }
      syncStateFace();
      noteRuntimeRecovered();

      if (stale()) return markStale();
      const elev = await ensureElevatedChecked();
      const prefix = await ensurePrefixChecked();
      if (stale()) return markStale();
      return {
        version: ptr.version,
        source: "external",
        binary: real,
        cwd: path.dirname(real),
        config: path.join(rootDir, "external-sensor-config.json"),
        configGpuOnly: path.join(rootDir, "external-sensor-config-gpu.json"),
        mode: (platform === "win32" && arch === "x64" && elev) ? "gpu-only" : "full",
        identity: ptr.sha256.slice(0, 16),
        prefix,
      };
    }

    // 走到这里只可能是 schemaVersion 为 1 但 source 不是 managed / external 的畸形指针：按完整性失败报告，
    // 不能静默返回 null——那会让采样面停在「有运行时却永远 busy」（第四轮复核 R4-2 / R4-m1）
    return markIntegrityFailed();
  }

  async function probe(opts = {}) {
    const start = Date.now();
    if (disposed || samplingPaused) {
      return { ok: false, errorCode: "busy", durationMs: Date.now() - start };
    }
    const rt = await getRuntime();
    // getRuntime() 期间进入了采样暂停（卸载/授权/提交栅栏）或实例被销毁：这次探测作废，绝不在栅栏之后再起进程
    if (disposed || samplingPaused) {
      return { ok: false, errorCode: "busy", durationMs: Date.now() - start };
    }
    if (!rt) {
      // 只有「从未有过运行时」才是 no-runtime；带着 source 的 null 属于瞬态（过期读取/栅栏窗口），按 busy 走短退避
      const transient = source !== null || component === "ready";
      return {
        ok: false,
        errorCode: error === ERROR_CODES.INTEGRITY_FAILED ? "integrity-failed" : transient ? "busy" : "no-runtime",
        durationMs: Date.now() - start,
      };
    }

    if (activeProbePromise) {
      if (activeProbeIdentity === rt.identity) {
        return activeProbePromise;
      }
      return { ok: false, errorCode: "busy", durationMs: Date.now() - start };
    }

    const cfgPath = rt.mode === "gpu-only" ? rt.configGpuOnly : rt.config;
    activeProbeIdentity = rt.identity;
    // 调用方的 signal 与实例生命周期 signal 合并：dispose() 立即杀掉在途探测的子进程，
    // 热换 / 退出时旧实例的探测不会和新实例的探测短暂并发（第四轮复核 R4-6 / R4-M2）
    const linked = linkSignals(opts.signal, lifeAbort.signal);
    const p = runFastfetch({
      binary: rt.binary,
      args: ["--config", cfgPath, "--format", "json", "--pipe", "true"],
      cwd: rt.cwd,
      env: safeEnv(platform, rt.cwd, env),
      prefix: rt.prefix,
      timeoutMs: opts.timeoutMs || DEFAULT_PROBE_TIMEOUT_MS,
      signal: linked.signal,
      spawnImpl,
      platform,
    }).finally(() => {
      linked.cleanup();
      // 只清自己的槽位：栅栏超时后事务的 runExclusiveFastfetch 可能已经接管，晚退出的旧探测不得把它清掉
      if (activeProbePromise === p) {
        activeProbePromise = null;
        activeProbeIdentity = null;
      }
    });
    activeProbePromise = p;
    return p;
  }

  async function test() {
    const res = await probe({ timeoutMs: DEFAULT_PROBE_TIMEOUT_MS });
    if (!res.ok) {
      return { ok: false, errorCode: res.errorCode };
    }
    const parsed = parse(res.stdout, platform);
    noteSensor(parsed);
    // 跑不起来或输出解析不了（Fastfetch 报错对象、非法 JSON）：如实报失败——主进程只在该动作 ok 时作废 temp 组（规格 §9「失败不触发」）
    if (!parsed || parsed.ok !== true) {
      return { ok: false, errorCode: ERROR_CODES.EXECUTION_FAILED };
    }
    return { ok: true, status: buildSnapshot(), sample: parsed };
  }

  async function dispose() {
    disposed = true;
    runtimeEpoch += 1;
    samplingPaused = true;
    lifeAbort.abort();   // 在途探测的子进程立即被杀：下面的栅栏不必等到探测超时
    if (activeOpAbort) {
      activeOpAbort.abort();
    }
    if (activeOpPromise) {
      await activeOpPromise.catch(() => {});
    }
    if (activeProbePromise) {
      await waitForProbeBarrier();
    }
  }

  return {
    status,
    detect,
    install,
    importZip,
    useExternal,
    cancel,
    uninstall,
    test,
    getRuntime,
    probe,
    noteSensor,
    isBusy,
    invalidate,
    dispose,
    _waitForIdle: () => activeOpPromise || Promise.resolve(),
  };
}

const _internals = Object.freeze({
  validateManifest,
  resolveTarget,
  crc32,
  crc32Update,
  validateEntryName,
  parseCentralDirectory,
  inspectArchive,
  extractFiles,
  downloadPinned,
  acquireInstallLock,
  runFastfetch,
  safeEnv,
  isElevated,
  isRosettaTranslated,
  detectExternal,
  safeRemoveManagedTree,
  writeExclusiveFile,
  copyRegularFileExclusive,
  isSafeExternalTarget,
  LOCK_ACQUIRE_TIMEOUT_MS,   // 只读常量：测试据此锁住「等就绪行」的下限（Windows 上解释器冷启动偶发 >5s）
});

module.exports = {
  createFastfetchManager,
  MANIFEST,
  API_VERSION,
  ERROR_CODES,
  _internals,
};
