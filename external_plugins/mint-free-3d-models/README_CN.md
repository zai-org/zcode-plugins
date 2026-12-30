# Mint 免费 3D 模型库

[English](README.md)

为游戏、3D 场景或网页查找免费的 3D 模型。插件可搜索 700 多个 CC0 模型，作者包括 Poly Haven、Kenney、Quaternius 和史密森尼学会，全部由真人制作或扫描。`free-3d-models` 技能会帮助智能体选择风格统一的模型，下载后按真实尺寸放入 three.js、React Three Fiber、Babylon.js、Unity、Unreal、Godot 或 Blender。

## 使用方法

1. 在 ZCode 安装并启用插件，然后新建会话。无需登录。
2. 直接说出项目需要什么，例如：
   - 「为我的 three.js 农场场景找低多边形松树、谷仓和拖拉机。」
   - 「把我游戏里的方块换成风格统一的真实 CC0 模型。」
   - 「找一个写实的皮沙发 GLB，并按真实尺寸放进场景。」

智能体会使用 `mint-free-models` 服务的两个只读工具：

- `search_free_3d_models`：用一两个简单的英文单词搜索模型，返回作者、风格、尺寸（米）、三角面数、许可证、预览图和下载链接。
- `show_free_3d_model`：返回某个模型的尺寸、来源页面和文件链接。支持 MCP Apps 的客户端还会显示可交互的 3D 预览。

模型库并非对每个词都有完全匹配的结果。返回内容会说明模型是名称相符，还是仅仅相近。

## 权限与数据

- 需要网络连接，以及支持工具调用的 ZCode 模型。无需账号、API 密钥或付费。
- 远程 HTTP MCP 服务 `https://mcp.mint.gg/mcp/library` 会收到搜索词和模型名称。预览图和 GLB 文件来自 `mint.gg`。其中 272 个低多边形模型在 GitHub 上有副本：[mintdotgg/free-low-poly-models](https://github.com/mintdotgg/free-low-poly-models)。
- 插件不包含钩子、脚本或本地服务。当你需要模型时，智能体会把用到的 GLB 文件下载到你的项目中。
- 几乎所有模型都是静态的，只有少数带有动画。

## 许可证

技能说明和配置采用 MIT 许可证。模型采用 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)：可商用，无需署名。托管服务由 [Mint](https://mint.gg) 运营，并非开源，也不包含在本插件中。参见 Mint 的[隐私政策](https://docs.mint.gg/privacy)和[服务条款](https://docs.mint.gg/terms-of-service)。

Mint 另有使用付费 Credits、根据文字或图片生成 3D 模型的服务。该服务独立提供，不属于本插件。
