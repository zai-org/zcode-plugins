# Simple Listen

[English](README.md)

将文章、笔记、新闻简报和 AI 的完整回答转换为私人播客节目。

## 在 ZCode 中连接

在 **设置 → 插件** 中安装并启用插件。打开 **设置 → MCP 服务**，找到插件并选择 **打开授权**。在浏览器中登录 Simple Listen，检查权限后授权。新建会话或执行 `/reload` 加载连接。

完成连接后，先查看你的播客订阅源。选择一个订阅源并确认需要朗读的文本，然后创建节目。可查看生成状态，或在兼容的播客应用中收听。

## 权限与依赖

插件通过 HTTPS 连接到 `https://simplelisten.com/mcp`，采用 Streamable HTTP 和浏览器 OAuth。使用时需要 Simple Listen 账号及互联网连接，模型使用 ZCode 中已有的配置。插件不会安装本地可执行程序，也不会注册钩子。交互式工具界面取决于客户端支持。

创建节目会将所选内容发送给 Simple Listen 以生成语音，并消耗账号的朗读额度。请妥善保管播客订阅链接。

[产品网站](https://simplelisten.com/) · [连接指南与文档](https://simplelisten.com/llms.txt)
