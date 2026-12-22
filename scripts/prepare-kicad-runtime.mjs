import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createConnection } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";

const PROXY_PROBE_TARGET = "pypi.org:443";
const DEFAULT_PROXY_PROBE_TIMEOUT_MS = 5000;

// Probe the optional CI build proxy before passing it to uv: proxy nodes can
// drift or refuse connections even when direct egress works.
export function probeBuildProxy(proxyUrl, timeoutMs = DEFAULT_PROXY_PROBE_TIMEOUT_MS) {
  const raw = String(proxyUrl ?? "").trim();
  if (!raw) return Promise.resolve(false);
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return Promise.resolve(false);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const defaultPort = url.protocol === "https:" ? 443 : url.protocol.startsWith("socks") ? 1080 : 80;
  const port = Number(url.port) || defaultPort;
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false);

  return new Promise((resolve) => {
    let settled = false;
    const socket = createConnection({ host, port });
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.on("error", () => finish(false));
    socket.on("close", () => finish(false));
    socket.on("connect", () => {
      if (url.protocol !== "http:") {
        finish(true);
        return;
      }
      const headers = [
        `CONNECT ${PROXY_PROBE_TARGET} HTTP/1.1`,
        `Host: ${PROXY_PROBE_TARGET}`,
      ];
      if (url.username || url.password) {
        const creds = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
        headers.push(`Proxy-Authorization: Basic ${Buffer.from(creds).toString("base64")}`);
      }
      let response = "";
      socket.on("data", (chunk) => {
        response += chunk.toString("latin1");
        const lineEnd = response.indexOf("\n");
        if (lineEnd !== -1) {
          finish(/^HTTP\/\d\.\d\s+2\d\d\b/.test(response.slice(0, lineEnd).trimEnd()));
        } else if (response.length > 4096) {
          finish(false);
        }
      });
      socket.write(`${headers.join("\r\n")}\r\n\r\n`);
    });
  });
}

// Keep network access in an explicit preparation phase, outside MCP's 60s
// request deadline. Do not inherit unrelated CI credentials into the plugin.
export async function prepareKicadRuntime(launcher, cwd, options = {}) {
  const source = options.env ?? process.env;
  const env = Object.fromEntries([
    "PATH", "HOME", "USER", "LANG", "UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
    "http_proxy", "https_proxy", "all_proxy", "no_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "UV_NATIVE_TLS", "ZCODE_KICAD_PYTHON",
  ].filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
  // CI already supplies this egress for dependency builds. Reuse it only in
  // preparation when it is reachable, and preserve an explicitly selected HTTPS proxy.
  if (!env.HTTPS_PROXY && !env.https_proxy && source.CRAFT_HTTPS_PROXY) {
    const probe = options.probeProxy ?? ((url) => probeBuildProxy(url, options.probeTimeoutMs));
    if (await probe(source.CRAFT_HTTPS_PROXY)) {
      env.HTTPS_PROXY = source.CRAFT_HTTPS_PROXY;
      env.https_proxy = source.CRAFT_HTTPS_PROXY;
      process.stderr.write("kicad: using build proxy for Python runtime preparation\n");
    } else {
      process.stderr.write("kicad: build proxy unreachable; using direct egress for Python runtime preparation\n");
    }
  }
  // HOME is deliberately disposable. Keep uv's managed Python installations
  // outside it, just like the launcher's shared wheel cache, so each artifact
  // check does not download the same interpreter again. Respect an override.
  env.UV_PYTHON_INSTALL_DIR ||= join(userInfo().homedir, ".cache", "zcode-plugins", "uv-python");
  env.HOME = cwd; // Preserve isolation of plugin data and all other home files.
  process.stderr.write("kicad: preparing Python runtime before MCP artifact check\n");
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [launcher, "--prepare-runtime"], { cwd, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "inherit"] });
    let stdout = "";
    const timer = setTimeout(() => {
      // Kill the provisioning group too, so a timed-out uv download cannot linger.
      try {
        if (process.platform === "win32") child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
      } catch (error) { if (error.code !== "ESRCH") reject(error); }
    }, options.timeoutMs ?? 540000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const path = stdout.trim();
      if (code !== 0 || path !== "ready") {
        reject(new Error(`kicad: Python runtime preparation failed (${signal ?? code}); see dependency diagnostics above`));
      } else resolve(path);
    });
  });
  // Warm-cache resolution is allowed; network work must stay outside the handshake.
  return {
    ...Object.fromEntries(["UV_CACHE_DIR", "UV_PYTHON_INSTALL_DIR", "ZCODE_KICAD_PYTHON"]
      .filter((key) => env[key] !== undefined).map((key) => [key, env[key]])),
    UV_OFFLINE: "1",
  };
}

export function assertKicadRuntimeTools(tools) {
  assert.ok(tools.some((tool) => tool.name === "pcb_build"),
    "kicad: artifact check requires the Python server, not the missing-runtime fallback");
}
