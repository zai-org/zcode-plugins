---
name: cli
description: Create or edit Blender scenes headlessly with the official CLI (--background) and bpy, inspect rendered preview images before refining the same project, and showcase finished 3D models (.glb, .gltf, .blend) inside ZCode's interactive 3D viewer panel. Only launches the desktop Blender GUI when explicitly requested.
---

# Blender CLI 与成品展示

使用官方 `blender` 可执行文件与普通 bpy 脚本，不创建自定义 CLI 或常驻 Blender 桥接进程。首次使用或环境不明确时先按 [setup](../setup/SKILL.md) 检查环境。参数查 `blender --help`；建模 API 查 https://docs.blender.org/api/current/ ，无需复制整套官方教程。

## 建模流程

- 一个任务固定一个主 `.blend` 路径。新建脚本创建场景并保存；后续脚本加载该文件、修改已有对象、保存回同一路径。不要每轮新增项目副本或重复叠加整套模型。
- **默认使用无弹窗后台模式（`--background`）建模、渲染预览与导出**，并搭配 `--python-exit-code 1`（新建场景建议同时加 `--factory-startup`），避免弹出 Blender 桌面应用打断用户节奏。
- 每轮脚本保存主 `.blend` 并渲染预览图；脚本退出码非 0 即视为失败，不得误报成功。
- 实际用宿主图片读取工具查看渲染预览图，而不是仅检查文件存在。检查轮廓、比例、穿插、材质和构图；必要时看侧面或局部。根据图像决定是否修改，不机械地增加轮数。不能读取图片时明确说明视觉验收未完成。
- **仅当用户明确要求“在 Blender 桌面应用中打开 / 用桌面界面交互查看或手动编辑”时，才省略 `--background` 启动前台窗口**。前台启动时通过 shell 的进程管理以非阻塞方式启动，记录 PID、启动时间、二进制路径和项目路径，不要把持久 GUI 进程交给会超时杀进程的调用；需要修改已打开的前台窗口时，CLI 无法检测实时未保存状态，只能通过宿主界面工具走 Blender 正常关闭流程，或请用户保存并关闭窗口后等待确认，禁止使用 SIGTERM/SIGKILL、kill、taskkill、全应用 quit 或按名称批量关闭替代，确认关闭前不得从另一进程覆盖主项目。

示例（路径需替换；脚本负责保存、渲染预览和导出）：

```bash
# 默认后台无弹窗建模与迭代（推荐）
blender --background --factory-startup --python-exit-code 1 --python create.py
blender --background --python-exit-code 1 project.blend --python adjust.py

# 仅在用户明确要求打开 Blender 桌面应用时启动前台窗口
blender project.blend
```

## 成品 3D 展示（`show_model`）

当宿主环境启用了本插件随附的轻量无状态 MCP App 侧栏面板（`Blender 3D`）且 `show_model` 工具可用时，可在 ZCode 对话旁直接交互旋转、缩放和检查成品模型，全程无需弹出 Blender 桌面应用：

- 建模定稿后，**优先在最终 bpy 脚本中顺手导出一个 `.glb` 成品**（例如 `bpy.ops.export_scene.gltf(filepath=..., export_format='GLB', export_apply=True)`），再调用 `show_model(path="...glb", title="...")` 展示——服务端直接流式读取 `.glb`，无需再次启动 Blender，秒开且零额外开销。
- 如果只有 `.blend`（或用户直接要求预览已有 `.blend` / `.gltf`），也可以直接调用 `show_model(path="...blend")`，服务端会通过一次短命的 `blender --background` 导出预览用 `.glb` 到插件缓存目录后自动退出，绝不修改原始 `.blend`。
- `show_model` 仅用于只读展示成品，不替代建模脚本或真实渲染看图验收；如果模型使用了复杂 Cycles/EEVEE 程序化节点材质且在 GLB 中与最终渲染有差异，可同时交付 Blender 渲染预览图。
