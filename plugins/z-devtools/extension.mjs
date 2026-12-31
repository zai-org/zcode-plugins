// Z DevTools 的入口：场景扩展 API 2.0（engines.zcode ^2.0.0）。只读：不写会话，不发输入。
// 状态都在 Devtools 里（lib/devtools.mjs）；底部多插槽映射、分项差分与缓存诊断是 ui/js/derive.mjs 的纯函数。页面在 ui/。
import { Devtools } from "./lib/devtools.mjs";

/** @param {import("@zcode/extension-api").ExtensionContext} ctx */
export async function activate(ctx) {
  await new Devtools(ctx).start();
  ctx.log.info("Z DevTools activated");
}
