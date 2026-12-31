# EditForAI

[English](./README.md)

EditForAI（早期版本名为 SnapSpec）把带标注的截图整理成编号修改需求。本插件是 **普通插件（Standard plugin，不是 UI 插件）**，把 EditForAI Chrome 扩展导出的 `spec.json` 接入 ZCode：在本机重建完整的截图修改提示词。

## 包含的组件

| 组件 | 名称 | 用途 |
| --- | --- | --- |
| MCP 服务器 | `spec`（stdio） | 提供工具 `editforai_spec_to_prompt` |
| 技能 | `editforai-spec-to-prompt` | 引导 ZCode 找到 EditForAI 导出文件并调用工具 |
| 命令 | `/editforai:spec-to-prompt` | 接受 `spec.json` 路径的快捷命令 |

插件不提供 UI 页面，也不包含 Hooks。

## 环境要求

- 支持社区插件的 ZCode。
- `PATH` 中有 Node.js 18 或更高版本（命令名为 `node`）。MCP 服务器只使用 Node.js 内置模块，没有 npm 依赖。
- 一个由 EditForAI Chrome 扩展导出的 `spec.json`。Chrome 扩展是独立的配套产品，不包含在本插件中。

不需要账号、API Key 或网络服务。

## 使用方式

1. 在 EditForAI Chrome 扩展中给截图添加标注，然后导出 **AI 素材包（.zip）** 并解压出 `spec.json`；如需实际改代码，可同时保留标注图作为视觉参考。
2. 在 ZCode 任务中执行：

   ```text
   /editforai:spec-to-prompt exports/checkout/spec.json
   ```

   也可以自然语言提问，例如：

   > 用 EditForAI 技能把 `exports/checkout/spec.json` 转成截图修改提示词。

3. 工具会返回与扩展原生格式一致的 Markdown 提示词，其中包含页面信息、统一编号的区域与画图动作、修改要求、可选的元素级信息、整体补充和执行要求。
4. 如果你让 ZCode 继续实现这些修改，它可以把返回的提示词作为任务说明。需要视觉参考时，再附上同一素材包中的标注图。

相对路径基于 ZCode 项目目录（`ZCODE_PROJECT_DIR`）或 MCP 服务器工作目录解析。`spec.json` 在项目外时请传绝对路径。

## 支持的导出格式

- `editforai/v1`：单张截图。
- `editforai/v2`：工作页中的一张或多张截图。

可选的 MCP 参数 `include_element`（默认 `true`）控制是否在提示词中包含捕获到的 DOM 元素信息。

## 权限、数据与副作用

- 启用插件后，会通过 stdio 启动一个本机 Node.js MCP 子进程。
- 工具只读取传给它的 `spec.json` 文件；非普通文件、非法 JSON、不支持的 schema 和大于 4 MiB 的文件都会被拒绝。
- 不写文件、不保存数据、不发起网络请求、不发送遥测，也不需要任何凭证或 API Key。
- 不额外调用模型；唯一的模型活动是 ZCode 正常处理对话与工具结果。
- 规格文件可能包含页面标题、URL、视口信息、可选的 DOM 元素信息、批注文字和几何坐标。工具据此生成的提示词只返回当前 ZCode 对话，插件不会把它发送到其他位置。
- 插件不包含 Hooks，也不会执行额外的 shell 命令；它只启动随插件分发的 `node` MCP 服务器。

## 限制

- 本插件不负责截图、画标注、语音转写或渲染标注图，这些由 EditForAI Chrome 扩展完成。
- 只接受 EditForAI 的 `spec.json` 导出（`editforai/v1` 或 `editforai/v2`），不接受任意 JSON 或手写批注列表。
- 生成结果的标题与固定指令沿用扩展原生提示词模板；批注原文保持不变。

## 源码与验证

- 用于投稿的插件源码位于 [EditForAI 仓库](https://github.com/chhaimvchh-del/EditForAI) 的 `zcode-plugin/`。
- 提交到 ZCode 官方市场时的目录为 `zai-org/zcode-plugins/external_plugins/editforai/`。
- 未打包任何第三方代码；提示词生成代码来自同一 MIT 项目，MCP 服务器仅使用 Node.js 内置模块。

## 许可证

MIT
