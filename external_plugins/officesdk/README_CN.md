# OfficeSDK for ZCode

在 ZCode 侧栏打开 Word、Excel 或 PowerPoint 原件，和 Agent 一起编辑，保存回工作区。此版适用于 Apple 芯片 Mac，ZCode 需要能从 PATH 运行 Node.js 22.19 或以上版本。

## 开始使用

在本地工作区启用 OfficeSDK，打开聊天并输入「打开预算表.xlsx」或「新建一份会议议程，打开给我改」。在侧栏核对原件并保存，之后可重开同一文件继续修改。新建演示文稿时告诉 Agent 需要的页数。

![在 OfficeSDK 侧栏重开已修改的演示文稿](media/editor.png)

## 安装与数据访问

ZCode 首次启动本地 MCP 服务时，从 npm 下载 OfficeSDK 1.0.6 安装工具，核对固定的 SHA-512 摘要，再通过 macOS 自带的 tar 解包。安装工具从 officesdk.com 或 OfficeSDK 的 GitHub Release 获取固定版本的 ZCode 适配包和原生文档引擎，从 npm 获取编辑器资源。下载内容按发布摘要校验，文档引擎在本机启动，并在安装时执行版本检查。首次启动需要联网，并为解包预留时间和磁盘空间。之后直接使用 ZCode 插件数据目录中准备好的组件。

服务可以读写所选工作区中的办公原件、维护草稿，并处理用户在侧栏提交的选区。编辑器使用本机回环服务。请 Agent 读取或修改的内容可能发给 ZCode 配置的模型服务。OfficeSDK 无需单独注册账号或填写 API 密钥。高级幻灯片脚本可能使用本地 Python 依赖。主动运行可选的配图搜索脚本时，搜索词会发往 Openverse 或 Wikimedia Commons。

适配包、办公 Skills 和安装工具来自 [OfficeSDK 插件正式版](https://github.com/officesdk/officesdk-plugin/releases/tag/v1.0.6)。此集成使用 MIT 许可证，适配包与下载组件各自附带许可和第三方声明，包括编辑器与原生引擎条款。
