# Simple Photo Gallery

[English](README.md)

将照片和视频整理成相册草稿，再选择可以查看相册的人。

## 在 ZCode 中连接

在 **设置 → 插件** 中安装并启用插件。打开 **设置 → MCP 服务**，找到插件并选择 **打开授权**。在浏览器中登录 Simple Photo Gallery，检查权限后授权。新建会话或执行 `/reload` 加载连接。

完成连接后，先查看你的相册列表。选择一个草稿，请助手建议分组或封面；确认后再应用修改或分享。

## 权限与依赖

插件通过 HTTPS 连接到 `https://app.simple.photo/api/mcp`，采用 Streamable HTTP 和浏览器 OAuth。使用时需要 Simple Photo Gallery 账号及互联网连接，模型使用 ZCode 中已有的配置。插件不会安装本地可执行程序，也不会注册钩子。交互式工具界面取决于客户端支持。

授权范围决定工具能否读取照片库、编辑草稿、发布相册、修改访问权限或删除素材。只授予所需权限。

[产品网站](https://simple.photo/) · [连接指南与文档](https://simple.photo/connect-ai/)
