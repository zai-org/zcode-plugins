# ZCode 的 AgentMemory 插件

跨会话保存项目决策。本插件通过 MCP 将 ZCode 连接到本地 [AgentMemory](https://github.com/rohitg00/agentmemory) 服务器，并提供 `project-memory` 技能。

## 试用

1. 安装带 npm 的 Node.js 20 或更高版本。在单独的终端启动服务器并保持运行。

   ```sh
   npx -y @agentmemory/agentmemory@0.9.41
   ```

2. 在 ZCode 中安装并启用 AgentMemory。只保留一个 AgentMemory MCP 连接。如果之前手动配置过，请禁用重复的连接。
3. 新建会话，输入“请为 checkout 项目记住，重试窗口为 37 分钟，因为任务会在 40 分钟后过期。”检查返回的记录 ID。
4. 在另一个会话中询问“checkout 项目为什么选择 37 分钟的重试窗口？”确认回答提到了 40 分钟的过期时间。

技能使用相同的项目名调用 `memory_save` 和 `memory_recall`。支持 MCP 交互界面的客户端还可以展示交互式工具结果。如果工具不可用，请检查服务器是否在同一用户下运行，以及插件能否找到 `npx`。

## 访问权限与存储

启用插件会通过标准输入输出运行 `npx -y @agentmemory/mcp@0.9.41`。npm 可能下载代码并写入缓存。桥接程序默认访问 `http://localhost:3111`，并读取本地服务器生成的凭据。继承的 `AGENTMEMORY_URL` 或 `AGENTMEMORY_SECRET` 可能改变目标地址或凭据。发送私密数据前请核对目标地址。

工具会把查询或用户提供的内容发送至配置的服务器。服务器在磁盘上保存记录，支持读取、修改和删除。项目名用于筛选该存储中的结果。请只连接可信服务器。本插件不安装自动采集钩子。服务器不可用时，`AGENTMEMORY_FORCE_PROXY=1` 会阻止写入独立的备用存储。禁用插件不会停止服务器或删除数据。

本地关键词检索无需模型密钥。服务器上可选的模型和嵌入服务可能会接收内容。[服务器和桥接程序](https://github.com/rohitg00/agentmemory/tree/v0.9.41) 使用 Apache-2.0 许可证。插件未捆绑第三方二进制文件。
