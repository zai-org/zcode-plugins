# LinkBunny Exchange

为你管理的网站进行上下文相关的 nofollow 链接交换。ZCode 可以查看你的 LinkBunny 账户和网站状态，帮你登记网站，并一次处理一个链接请求。每一步会更改账户的操作都需要你批准；链接由你通过自己的网站发布流程上线。

[English](./README.md)

一个网站的首次交换免费，付费方案可覆盖更多网站。[方案与限制](https://getlinkbunny.com/pricing)

## 包含内容

- **Skill：** `linkbunny-exchange` 引导智能体完成交换流程及其中的批准步骤。
- **MCP 服务器：** `linkbunny-exchange` 在你的电脑上运行 `npx -y @linkbunny/mcp@0.1.11`。`get_status` 和 `get_backlinks` 只读取账户；`create_profile`、`update_profile`、`check_in`、`report_assignment` 和 `reject_assignment` 会更改账户。

## 登录

需要 Node.js 22 或更高版本（ZCode 的 PATH 中可找到 `npx`）以及一个 LinkBunny 账户。在同一台电脑上、以运行 ZCode 的同一用户身份，在终端中运行：

```sh
npx -y @linkbunny/mcp@0.1.11 login
```

在浏览器中完成登录。登录信息保存在 macOS 登录钥匙串或 Linux 的 Secret Service 中，不会写入插件或项目。在 Windows 上或没有受支持的凭据存储时，请使用 `login --insecure-storage`，它会把密钥以未加密形式保存在用户配置目录中的私有 `credentials.json` 里。运行 `npx -y @linkbunny/mcp@0.1.11 logout` 可退出登录。

## 在 ZCode 中使用

在 ZCode 插件市场中安装并启用 **LinkBunny Exchange**。在已配置模型的新 ZCode 会话中，先做一次只读检查：

> Use LinkBunny Exchange to call get_status once and pause.

然后让 ZCode 登记网站或为链接请求签到（check-in）。ZCode 请求时逐一批准会更改账户的调用，不要设置为自动允许。一次签到可能会预留一个链接请求。

## 网络、隐私与许可

MCP 服务器在本地运行，只通过 HTTPS 向 `https://api.getlinkbunny.com/v1` 发送请求。它没有守护进程、轮询、自动重试、钩子或额外遥测，也不会修改你的网站。ZCode 首次启动它时，npm 会下载采用 MIT 许可的 [`@linkbunny/mcp`](https://www.npmjs.com/package/@linkbunny/mcp/v/0.1.11) 包。唯一的本地写入是 `login` 命令保存的登录信息。ZCode 自行管理其模型连接和对话记录。参见 [LinkBunny 隐私政策](https://getlinkbunny.com/privacy) 和 [服务条款](https://getlinkbunny.com/terms)。

插件配置、Skill 和文档采用 [MIT 许可](./LICENSE)。LinkBunny 服务适用上述条款。
