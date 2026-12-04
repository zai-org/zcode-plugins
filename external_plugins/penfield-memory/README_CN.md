# ZCode 的 Penfield Memory 插件

在 Penfield 工作区中查找已保存的项目决策，并打开相关记录以核实来源。

## 连接

1. 在 ZCode 中安装并启用 **penfield-memory**，然后打开新会话。
2. 打开插件的 **penfield** MCP 连接，在浏览器中使用保存这些记录的 Penfield 账号登录。连接使用 Streamable HTTP，地址为 `https://mcp.penfield.app/`。[Penfield 连接指南](https://docs.penfield.app/mcp/mcp-integration/#connecting)
3. 试着提问：“请用 Penfield 查找我们上次关于发布时间的决策，并附上来源。” 请将“发布时间”换成你的账号中已保存的话题。

**penfield-recall** 技能搜索匹配的记录，按 ID 读取相关记录，并引用其网址或 ID。没有找到匹配结果时，技能会明确说明。

## 权限与影响

插件使用 ZCode 的 MCP 客户端和 Penfield 托管服务。搜索词会发送至 Penfield，选中的记录会返回 ZCode，供当前对话使用。回顾决策时，技能只使用读取操作。连接还可能提供账号权限允许的其他工具。如果另有修改记录的请求，请先审核再授权。

插件仅包含配置和技能说明，不包含钩子、Shell 命令、本地服务器、写入文件的工具，也不捆绑第三方代码或素材。安装及连接状态由 ZCode 管理。请通过浏览器登录，勿将令牌写入插件文件或聊天提示。[Penfield 工具说明](https://docs.penfield.app/mcp/mcp-integration/) · [服务条款](https://www.penfield.app/terms)
