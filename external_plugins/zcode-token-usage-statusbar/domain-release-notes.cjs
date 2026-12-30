"use strict";
/* 主进程业务域 release-notes：⚙ 更新页的更新日志卡片（v202）。原 inject-main.cjs 的 initReleaseNotes 段与
 * handleReleaseNotesRequest，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启。
 * plugin-release.cjs 是既有热主模块：域不 require 它，每次用时经内核访问器取当前模块实例（热换后自动切新）。
 * 域内状态只有更新日志服务句柄（缓存落运行目录 plugin-notes-cache.json，不在内存），换代时新代重建服务即可。
 * 下方实现逐字节取自内核，差异只有：两处 require("./plugin-release.cjs") 换成 pluginRelease()、
 * 顶层 initReleaseNotes() 调用挪进 activate()、文末补模块导出。 */
const { LOG, path, deps: { HERE, app, deliverPluginRequest, pluginRelease } } = __zusageBind(module);

/* ---------- v202 更新日志：⚙ 更新页按需拉取当前 Release 渠道的发布说明。独立 try：
 * 拉取/缓存失败只少日志卡片，不拖垮更新链。渲染进程只传 version/force，flavor 与
 * repository 一律取自主进程读到的注册渠道，绝不接收页面提供的地址。缓存落运行目录
 * plugin-notes-cache.json（身份键 flavor|repo|version，TTL 1h，非发布素材不进分发链）。 */
let releaseNotes = null;
function initReleaseNotes() {
  try {
    const { createNotesService, createNotesCache } = pluginRelease();
    releaseNotes = createNotesService({ cache: createNotesCache({ file: path.join(HERE, "plugin-notes-cache.json") }) });
    return releaseNotes;
  } catch (e) {
    releaseNotes = null;
    LOG("release notes unavailable:", e.message);
    return null;
  }
}

/* 渠道门控：Release 渠道取本渠道 Release；market（源码）渠道取注册仓库的同号 Release，
 * 响应带 verified:false 由浮层标注「参考/未核实」；local 无仓库身份回 unsupported-channel。 */
async function handleReleaseNotesRequest(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  try {
    if (!releaseNotes) { respond({ ok: false, reason: "unsupported" }); return; }
    let channel = null;
    try { channel = pluginRelease().readChannel(app.getPath("home")); } catch (e) { channel = null; }
    // release 渠道取本渠道 Release；market（源码）渠道取注册仓库的**同号 Release** 作参考正文
    // （响应带 verified:false，浮层据此标注「未核实与本渠道一致」）；local 无仓库身份仍拒绝。
    if (!channel || channel.kind === "local" || !channel.repository) { respond({ ok: false, reason: "unsupported-channel" }); return; }
    const flavor = channel.flavor === "gitcode" ? "gitcode" : "github";
    const repository = channel.repository || "";
    const verified = channel.kind === "release";
    if (req.action === "release-notes-list") {
      const result = await releaseNotes.getList({ flavor, repository, force: req.force === true });
      respond(result.ok ? { ...result, verified } : result);
      return;
    }
    const version = typeof req.version === "string" ? req.version.slice(0, 32) : "";
    const result = await releaseNotes.getNotes({ flavor, repository, version, force: req.force === true });
    respond(result.ok ? { ...result, verified } : result);
  } catch (e) {
    LOG("release notes request failed:", e.message);
    respond({ ok: false, reason: "error", message: String((e && e.message) || e).slice(0, 300) });
  }
}

module.exports = { id: "release-notes", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { initReleaseNotes(); },
      health() { return { ok: true }; },   // 服务装配失败只让请求回 unsupported（与原行为同），不算域不健康
      api: { handleReleaseNotesRequest, reinit: initReleaseNotes },
    };
  },
};
