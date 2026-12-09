// 远程工作区桥接(WSL 等):桌面端和 usage 库分处两岸时——桌面端在 Windows、会话在
// WSL——扩展宿主既拿不到远端会话的生成事件(桌面端只把本地工作区的会话登记给扩展),
// 也读不到远端的 usage 库(经 \\wsl.localhost 只读打开报 database is locked)。
// 改由两段配合,数据沿用大屏服务已有的 /api/sessions:
//   会话主机  钩子在每次提问时确保大屏服务在运行(ensureBridge,只监听 127.0.0.1)
//   桌面端    扩展按秒轮询该接口,把各远端会话的速率与首字延迟按会话写进底栏
// Windows 经 localhost 转发访问 WSL 里的同一端口,两端不需要任何路径或地址配置。
// usage 库只在一段请求完成后才记一行,所以桥接给不出上游那样的流式估算:底栏按
// 本轮已完成段汇总均速,本轮暂无有效样本时回退到最近一段的真实速率。

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = 7423;
// 桌面端开着就会每秒轮询,服务不会闲置;关掉桌面端后至多再存活这么久
const BRIDGE_IDLE_EXIT_MIN = 30;

export function bridgePort() {
  return Number(process.env.TPS_BRIDGE_PORT) || DEFAULT_PORT;
}

// 桌面端扩展轮询的地址
export function bridgeUrl() {
  return process.env.TPS_BRIDGE_URL || `http://127.0.0.1:${bridgePort()}`;
}

function bridgeFlag() {
  return String(process.env.TPS_BRIDGE ?? "").toLowerCase();
}

// 会话主机是否拉起桥接服务:WSL 里默认开启,其余环境保持原生行为(TPS_BRIDGE 显式开关)
export function serveBridge() {
  const flag = bridgeFlag();
  if (["0", "off", "false"].includes(flag)) return false;
  if (["1", "on", "true"].includes(flag)) return true;
  return process.platform === "linux" && /microsoft|wsl/i.test(os.release());
}

// 桌面端是否轮询桥接:默认开启,探不到服务就退避;桌面端无从得知会话主机在不在远端
export function pollBridge() {
  return !["0", "off", "false"].includes(bridgeFlag());
}

// 大屏服务的 PID 文件(监听成功后写入、退出时删除)
function dashboardPidFile() {
  return (
    process.env.TPS_MONITOR_DASHBOARD_PID ||
    path.join(os.homedir(), ".zcode", "tps-monitor.dashboard.pid")
  );
}

export function bridgeRunning() {
  try {
    const pid = Number(fs.readFileSync(dashboardPidFile(), "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// 钩子里调用:服务不在就拉起一个脱离钩子进程的大屏服务,并立刻返回,不占钩子时限
export function ensureBridge() {
  if (bridgeRunning()) return true;
  if (!serveBridge()) return false;
  const server = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "dashboard", "server.mjs");
  const child = spawn(
    process.execPath,
    [server, "--port", String(bridgePort()), "--idle-exit", String(BRIDGE_IDLE_EXIT_MIN)],
    { detached: true, stdio: "ignore" }
  );
  // 钩子随即退出,服务自成进程组;拉起失败(如 node 缺失)只吞掉,绝不让钩子报错
  child.on("error", () => {});
  child.unref();
  return false;
}

let lastError = null;

// 最近一次取数失败的原因,取数成功后清空(排障日志用)
export function bridgeLastError() {
  return lastError;
}

// 桌面端取一轮远端会话;桥接服务不在(会话主机不是远端、钩子还没跑过)时返回 null
export async function fetchBridgeSessions(timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${bridgeUrl()}/api/sessions`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const sessions = (await res.json())?.sessions;
    if (!Array.isArray(sessions)) throw new Error("/api/sessions 没有返回会话列表");
    lastError = null;
    return sessions;
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
