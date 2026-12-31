# Blender

[English](README.md)

Z.ai 提供的官方 Blender CLI 引导与轻量 3D 成品展示插件。不捆绑或修改 Blender，不常驻 Blender 后台进程；建模沿用官方 `blender` 可执行文件与 `bpy` 脚本，成品通过无状态 MCP 2.0 App 在 ZCode 侧栏交互展示。

## 快速开始

向 Agent 说：

- “帮我安装 Blender”——由 `setup` Skill 探测本机安装，并在你明确授权后安装与验证。
- “用 Blender 建一只低多边形小乌龟并展示成品”——由 `cli` Skill 编写 `bpy` 脚本完成建模、看图验收并导出成品，最后调用 `show_model` 在 ZCode 侧栏直接展示可交互的 3D 模型。
- “在侧栏展示 `models/chair.glb`（或 `scene.blend`）”——直接打开 3D 预览面板。也可以从 ZCode 侧栏手动打开 **Blender 3D** 面板并选择工作区内的模型。

## 3D 成品展示面板

- **支持格式**：`.glb`（推荐，直读免启动 Blender）、`.gltf`（自动内联同工作区本地贴图与 `.bin`）以及 `.blend`（按需启动一次短命 `blender --background` 导出只读预览，绝不修改原 `.blend`）。
- **交互功能**：鼠标旋转 / 平移 / 缩放、自动居中构图、等轴/正/侧/顶预设视角、线框切换、网格地面开关、自动转盘展示（默认关闭）、三角面与尺寸统计，并自动跟随 ZCode 深浅主题与中英文。
- **低资源无状态设计**：
  - 基于 MCP 2.0（`@modelcontextprotocol/server@2.0.0` + `@modelcontextprotocol/ext-apps@2.0.0`）无状态服务端工厂与 `"isolation": "workspace"` 工作区共享进程，不按会话堆叠进程，不常驻 Blender，不常驻文件监听器，也不在内存中囤积大文件字节（4 MiB 磁盘流式分片）。
  - Three.js 视口采用按需渲染，静止时几乎零 GPU 占用；关闭面板即释放 WebGL 资源。

## 工具与配置

| 工具 | 可见性 | 用途 |
| --- | --- | --- |
| `show_model` | 模型与面板 | 在侧栏展示工作区内的 `.glb` / `.gltf` / `.blend` 模型 |
| `list_models` | 仅面板 | 列出工作区可展示的 3D 文件供下拉切换（不占用模型上下文） |

- 插件配置 `blenderPath`（可选）：指定官方 `blender` 可执行文件路径；留空时自动从 `PATH` 和常见系统目录探测。预览已导出的 `.glb` 文件时无需安装 Blender。

## CLI 建模说明与权限

- 建模、渲染与导出默认使用 `--background` 后台无弹窗模式运行，不会弹出 Blender 桌面窗口打断操作，成品直接在 ZCode 侧栏 3D 面板交互展示；仅在你明确要求在 Blender 桌面应用中打开或手动编辑时才启动前台窗口，并在修改前按正常保存/关闭流程处理旧窗口（详见 [skills/cli/SKILL.md](skills/cli/SKILL.md)）。
- 安装官方 Blender 需用户明确要求或授权；无需账号或 API Key。预览缓存写入插件私有数据目录并自动淘汰，不污染用户工作区。平台安装路径不同，本插件尚未在 Windows 和 Linux 平台验证运行效果。
- 官方资料：[下载](https://www.blender.org/download/)、[命令行](https://docs.blender.org/manual/en/latest/advanced/command_line/arguments.html)、[Python API](https://docs.blender.org/api/current/)。

## 版本说明

- `0.5.2`：将默认 CLI 建模流程改为 `--background` 无弹窗后台执行并配合侧栏 3D 展示，除非用户明确要求，否则不再弹出 Blender 桌面应用。
- `0.5.1`：修复缓存 LRU 淘汰顺序与 `.gltf` 外部资源变更缓存失效问题，新增 `.gltf` 资源体积预检与原子写入，补齐 WebGL 初始化失败提示、`.claude-plugin/plugin.json` MCP 清单同步及临时缓存目录安全加固。
- `0.5.0`：新增基于 MCP 2.0 无状态架构的 Three.js 3D 成品展示侧栏（`show_model`），保留 `0.4.x` 的官方 Blender CLI `setup` / `cli` 技能。
- 本插件沿用包的 GPL-3.0-or-later 许可；Blender 软件独立发行并遵循其上游许可；打包的第三方前端/服务端依赖许可随 `dist/THIRD_PARTY_NOTICES.txt` 分发。
