# 离线覆盖与在线更新

接口资料核验于 **2026-12-03**。返回 [总索引](index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

## 目录

- [离线范围与目录层次](#离线范围与目录层次)
- [日常使用](#日常使用)
- [检查线上变化](#检查线上变化)
- [审核并更新文档](#审核并更新文档)
- [原文保留与差异处理](#原文保留与差异处理)

## 离线范围与目录层次

使用文档覆盖天御 OpenAPI 的业务接口、受支持的字段、枚举、频率限制、请求和响应示例、公共说明、签名与 Postman 步骤，以及 6 张说明截图和时序图。

| 层次 | 用途 | 普通任务是否加载 |
| --- | --- | --- |
| [SKILL.md](../SKILL.md) | 短入口和必需约束 | 激活时 |
| [总索引](index.md)、业务／字段组索引 | 意图、端点、平台、字段导航 | 只读所需分支 |
| [凭证接入](credentials.md)、[Windows 配置](credential-setup/windows.md)、[macOS／Linux 配置](credential-setup/macos-linux.md) | 私密配置路径、当前平台步骤与最小就绪检查；Bash 隐藏输入工具随包提供 | 缺少配置时只加载当前平台所需内容 |
| 单接口页、平台参数页、字段组页 | 精确执行定义 | 下一步需要时 |
| `references/examples/` | 请求和响应示例、Postman 文字脚本，由各接口页链接 | 需核对示例时 |
| `assets/*.png` | 原始 6 张官方图片，正文已提取关键语义，各相关页提供链接 | 需看图时 |
| [加固报告模板](../assets/report-templates/hardening.md)、[检测报告模板](../assets/report-templates/detection.md) | 固定报告章节、业务步骤、基础字段与表头，填写要求见 [任务报告规则](task-report.md) | 生成报告时只加载对应业务的模板 |
| [来源清单](../sources/origin.json) | 官方 URL、核验日期、正文资源及图片来源／SHA-256 | 更新维护时 |
| [原始文档快照](../sources/openapi.json) | 公开文档数据的完整记录，保留原示例及其错误 | 维护审计和工具内部比对 |
| [内容清单](../sources/manifest.json)、[覆盖映射](../sources/coverage.json) | 内容计数、端点索引、源 JSON Pointer 到本地页映射 | 更新／审计时 |

使用文档覆盖 **14 个实际端点（加固 5 个、检测 9 个，其中包括 3 个 AI 解读子端点）、48 条错误码、144 条加固参数、127 条检测响应字段**。两平台共用字段保留各自的来源关联。源数据的 **2162 个叶节点**均有本地映射。

天御 OpenAPI 暂不提供隐私合规业务。Android 和 iOS 的 `detail.Compliance` 字段定义以及示例中的该字段仅保存在原始文档快照中，用于维护比对。业务 Agent 按 [扫描响应处理](detection/interpretation.md#扫描响应处理) 读取筛选后的结果。

2026-12-03 核验时，[鸿蒙 NEXT 加固参数表](hardening/params/harmony-next.md) 新增了 VMP 保护参数 `vmp` 和定制文件字段 `vmpClassesFile`。官网明确 `antiProxy` 在开启 `rasp` 后生效。复用选了 `antiProxy` 的旧配置时，按 [已选功能有变动](hardening/parameter-review.md#已选功能有变动) 说明条件，并请用户决定如何处理。

2026-11-19 核验时，官网已从 [安卓 APK 加固参数表](hardening/params/android-apk.md) 移除开屏广告参数 `adTorch`。旧配置仍选用该功能时，先说明变化，再按 [已选功能有变动](hardening/parameter-review.md#已选功能有变动) 请用户决定如何处理。

## 日常使用

新加固任务及其参数选择按 [加固参数核对](hardening/parameter-review.md) 查阅官网并比较本地版本。一般接入说明、已有任务查询和其他业务按需使用本地公共规范及接口文档。用户要求最新信息、实际响应与快照不符或维护文档时，再按下文检查官方更新。实际业务调用需要网络、相应工具和有效凭证。

## 检查线上变化

先按 [执行环境约定](execution-environment.md) 确认工作目录和命令环境，再从业务工作目录调用已安装的文档工具。下例中的 Skill 路径需替换为实际路径，`python3` 需替换为当前环境已验证可用的 Python 3 命令。候选文件放入本次任务的专用临时子目录：

```sh
python3 "<Skill 安装目录>/scripts/check_updates.py" --output "./tmp/docs-candidate"
```

将示例的 `docs-candidate` 替换为本次任务选定的子目录，输出目录需为新建或空目录，且位于当前 Skill 安装目录之外；不得借此写入未经许可的其他目录。工具访问官方页面使用的公开只读文档数据源 `POST https://jiagu.360.cn/api/protect/doc`，不携带 APIId／APIKey，不上传应用，不调用产品业务。该路径是**页面文档数据源**，不是业务 OpenAPI；业务调用的基础地址见 [HTTP](openapi.md)。数据源发生变化时，从保留的官方入口重新查找文档数据源，不能推测产品端点。

工具保存候选 `openapi.json`、`report.json` 和公共页面 JS 文本；比较各业务章节的数据摘要及公共说明页面资源指纹，**不会替换已安装的文档**，也不会执行下载的 JavaScript。`snapshot_changed` 与 `common_page_changed` 分开报告。如果公共页面资源的构建方式变化导致检查无法完成，工具会报告检查不完整（退出码 2），此时需用浏览器阅读页面，不能声称已确认无更新。资源指纹变化提示人工复核，并不证明正文每一处均改变。

## 审核并更新文档

先核对候选内容与官方文档，再更新本地文件。检查内容包括接口定义、公共说明、示例、图片及各级索引。

以下涉及 Skill 文件写入的步骤仅供维护使用：先取得用户对具体维护目录和用途的许可，再从已确认的工作目录调用工具。仅查询更新时保留候选文件，不改写已安装内容；不能因为安装目录不可写就自动提权。

1. 查看候选 `report.json` 中列出的变更章节，对照官方页面核实路径、HTTP 方法、条件必填、状态、示例及图片是否变化。公共说明页使用前端静态内容，不能只更新业务 JSON 就声称全量同步。
2. 确认来源后，将候选文档数据保存为 `sources/openapi.json`；更新 `sources/origin.json` 的核验日期、公共页面资源 URL／指纹，图片变化时重新下载并更新来源及哈希。同步维护人工整理的公共说明、执行规则和差异说明。
3. 新参数类型、新响应字段组或新目录出现时，先调整 [生成器](../scripts/build_docs.py) 的路由和必要注记；不忽略未识别字段。生成器遇到不支持的数据结构会报错，原始快照仍供审阅。
4. 运行生成与检查：

```sh
python3 "<已获准维护的 Skill 目录>/scripts/build_docs.py"
python3 "<已获准维护的 Skill 目录>/scripts/build_docs.py" --check
```

生成器依据本地快照重建接口、平台参数、响应分片、业务示例、索引和覆盖清单。`--check` 只校验生成内容、源叶节点映射、相对链接、代码块及图片哈希。需要生成候选文档时，可分别用 `--snapshot` 和 `--origin` 指定输入文件，用 `--output` 指定临时输出目录，审核后再同步。

5. 更新 Skill 及对应人工文档的日期和覆盖计数，记录尚待核实的差异并再次运行检查。涉及业务联调时，先确认用户授权。

## 原文保留与差异处理

本地说明文字中的明显错字、病句和格式问题按 [生成器](../scripts/build_docs.py) 中的规则校订。参数名、请求路径、HTTP 方法和枚举值按原文记录。业务示例按当前服务范围呈现，完整原文保存在来源快照中供维护核对。

原始文档快照保留文档数据源的响应字段 `errCode/errMsg`，其中 `errCode=0` 仅表示文档获取成功，和业务 OpenAPI 的 `code=100000` 不同。人工公共说明按技能用途改写，保留全部技术信息；官方签名演示中的明文 Secret 用示例标识替代。Postman 页面示例脚本保留原行为，截图中额外输出签名原文的日志明确禁用。

已知编码／path／变量作用域差异见 [签名](signing.md)；AI POST 方法、100508、无效 JSON 等见 [AI 各接口](detection/ai.md)；safety、类型和示例之间的冲突见 [检测解读](detection/interpretation.md)；H5 tc、dl、webview 参数缺口见 [加固索引](hardening/index.md) 及对应参数页。保留差异而不擅自“修正”原始示例，真实联调结果另行记录。
