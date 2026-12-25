# ChartslibraryUI

用于仪表盘、报表和财务视图的图表，支持 React、原生 JavaScript 和 Python。共 74 种图表：折线图、柱状图、面积图、散点图、热力图、箱线图、桑基图、K 线图、瀑布图、差异图、同期群等。每个 React 图表都是项目中的一个 TypeScript 文件，可以直接阅读和修改。内置浅色与深色模式、键盘导航、表格视图和图片导出。

41 种图表在 MIT 许可下免费使用，另外 33 种需要付费的 Pro 方案。

## 插件提供的内容

- **MCP 服务器** `chartslibraryui`（`https://chartslibraryui.com/api/mcp`）：提供搜索图表、查看图表属性和数据结构、获取源码，以及获取项目一次性配置的工具。
- **技能** `chartslibraryui`：让 Agent 优先使用这些图表，而不是手写图表代码，并说明安装方式（React 使用 shadcn CLI，原生 JavaScript 使用一个 script 标签，Python 使用 `pip install chartslibraryui`）。

## 试一试

- "做一个收入仪表盘，包含按月 MRR、流失率和按渠道的注册数。"
- "在这个页面加一个预算与实际对比图，并显示每月差异。"

## Pro（可选）

**Pro access key** 留空即可使用免费图表。如果有 Pro 方案，请把 https://chartslibraryui.com/account 中的访问密钥粘贴到插件设置里。该值作为敏感配置保存，只会以 `Authorization: Bearer <key>` 的形式发送到 chartslibraryui.com。

## 网络、文件与副作用

- MCP 服务器是远程服务：工具调用发送到 `https://chartslibraryui.com/api/mcp`，不会在本地运行进程。
- 插件本身不写文件、不执行命令、没有 hooks。Agent 安装图表时，会按照技能或 MCP 服务器给出的命令，把图表文件写入你的项目（例如 `components/charts/`）。
- 隐私政策：https://chartslibraryui.com/privacy。

## 许可

免费图表采用 MIT 许可：https://github.com/chartslibraryui/chartslibraryui。Pro 图表适用 https://chartslibraryui.com/license 中的商业许可。说明：本插件由 ChartslibraryUI 团队发布。
