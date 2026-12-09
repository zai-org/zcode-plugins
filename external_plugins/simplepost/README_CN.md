# SimplePost

[English](README.md)

预览、起草、定时安排及发布社交媒体帖子到已连接的账号。

## 在 ZCode 中连接

在 **设置 → 插件** 中安装并启用插件。打开 **设置 → MCP 服务**，找到插件并选择 **打开授权**。在浏览器中登录 SimplePost，检查权限后授权。新建会话或执行 `/reload` 加载连接。

完成连接后，可以先查看已连接的社交账号及发布日历。保存草稿、安排定时发布或正式发布前，请先预览帖子。

## 权限与依赖

插件通过 HTTPS 连接到 `https://app.simplepost.social/mcp`，采用 Streamable HTTP 和浏览器 OAuth。使用时需要 SimplePost 账号及互联网连接，模型使用 ZCode 中已有的配置。插件不会安装本地可执行程序，也不会注册钩子。交互式工具界面取决于客户端支持。

在获得相应授权后，工具可以保存草稿、安排定时发布，或将帖子发布到外部社交媒体。

[产品网站](https://simplepost.social/) · [连接指南与文档](https://docs.simplepost.social/mcp)
