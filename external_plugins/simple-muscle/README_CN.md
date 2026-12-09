# Simple Muscle

[English](README.md)

制定力量训练计划，查看通过 Simple Muscle 记录的训练。

## 在 ZCode 中连接

在 **设置 → 插件** 中安装并启用插件。打开 **设置 → MCP 服务**，找到插件并选择 **打开授权**。在浏览器中登录 Simple Muscle，检查权限后授权。新建会话或执行 `/reload` 加载连接。

完成连接后，先查看已有训练计划或最近一次训练记录。告诉助手你的目标和器械，生成计划并在保存前审阅。

## 权限与依赖

插件通过 HTTPS 连接到 `https://api.simplemuscle.ai/mcp`，采用 Streamable HTTP 和浏览器 OAuth。使用时需要 Simple Muscle 账号及互联网连接，模型使用 ZCode 中已有的配置。插件不会安装本地可执行程序，也不会注册钩子。交互式工具界面取决于客户端支持。

在获得相应授权后，工具可以保存训练计划并调整未来的训练。已完成的训练记录仅供查看。查看 iPhone 上记录的训练需要启用 Sync。

[产品网站](https://simplemuscle.ai/) · [连接指南与文档](https://simplemuscle.ai/connect)
