# 法律（legal）

简体中文 | [English](README.md)

一个统一的法律工作流插件，包含 23 个法律技能、4 个内置海外官方法源（美国联邦、欧盟、日本、中国香港），并声明依赖 7 个国内商业法律与知识产权数据库插件（`yuandian`、`pkulaw`、`fatianshi`、`jianwei`、`tianyancha`、`zhihuiya`、`mozlen`），以及检索原文的自动本地保存。

## 安装与使用

在 ZCode 插件市场安装并启用 **法律（legal）**。同一市场中的 `yuandian`（法律元典）、`pkulaw`（北大法宝）、`fatianshi`（法天使）、`jianwei`（见微数据）、`tianyancha`（天眼查）、`zhihuiya`（智慧芽）、`mozlen`（摩知轮）是声明的安装依赖；七个数据源也可各自独立安装使用。

- 国内商业数据库需登录 ZCode 并开通 Coding Plan（北大法宝另要求账号绑定手机号），每次调用按次计入 ZCode 账户；认证由 ZCode 统一注入，无需配置供应商密钥。
- 海外官方法源服务为本机只读服务，需要 Node.js 20+（推荐 Node.js 22+ 以支持香港邮政自定义 CA），无需额外凭证。
- Word（.docx）与电子表格（.xlsx）成品可配合 **文档（documents）**、**电子表格（spreadsheets）** 插件生成。

示例提问：

- 「试用期内公司以不符合录用条件解除劳动合同，需要满足哪些条件？给出法条。」
- 「我是乙方，帮我审一下这份技术服务合同，给出逐条风险与修订建议。」
- 「把这份合同里的公司名、人名、电话、地址都脱敏，我要发给外部律师。」
- 「17 C.F.R. § 240.10b-5 要求什么？SEC 今年修改过吗？」
- 「比较 GDPR 第 6 条与 EDPB 关于有效同意的指引。」

### 技能（23 个）

| 技能 | 用途 |
| --- | --- |
| `legal` | 入口：工作规则、技能路由、数据来源 |
| `legal-qa` | 输出前自检法条、案例引用的可核验性 |
| `legal-article-retrieval`、`legal-norm-validity-check` | 法条、类案、背景与学术的综合检索；法规现行效力与修订沿革核验 |
| `case-retrieval` | 类案、判例与裁判规则检索 |
| `contract-review`、`review` | 立场化逐条审查合同；多份合同文件（主协议、订单、DPA、补充协议）的联审与整合 |
| `tabular-review` | 多份文档按同一组确认字段批量审查，一行一份 |
| `amendment-history` | 补充协议与版本沿革：哪一版有效、条款如何演变 |
| `contract-desensitize` | 合同脱敏，输出可外发的 .docx 与仅留本地的映射表 |
| `legal-research-drafting` | 法律研究与文书起草（起诉状、律师函、意见书等） |
| `legal-risk-assessment`、`dispute-issue-identification`、`evidence-evaluation` | 企业资质与监管处罚风险评估、争议焦点识别、证据评估 |
| `legal-element-extraction`、`legal-interpretation-argument`、`argument-chain-construction` | 要件抽取、法律解释与论证、论证链构建 |
| `legal-document-summarization`、`multi-document-summarization` | 单份与多份法律文书摘要 |
| `us-federal-legal-research`、`eu-official-legal-research`、`jp-egov-legal-research`、`hk-official-legal-research` | 美国联邦（eCFR、联邦公报）、欧盟（CELLAR、EDPB）、日本（e-Gov）、中国香港（电子版香港法例、立法会）官方法源检索 |

### 数据来源与 MCP

**国内商业法律与知识产权数据库（依赖的 7 个独立插件，经 ZCode ToolHub 访问）**：

| 插件 | 覆盖范围 |
| --- | --- |
| `yuandian`（法律元典） | 法规、法条与司法案例 |
| `pkulaw`（北大法宝） | 法规与法条检索、法条原文、案例检索、引用识别与核验、补法宝链接 |
| `jianwei`（见微数据） | A 股与新三板公告，IPO、再融资、并购重组项目审核台账 |
| `fatianshi`（法天使） | 合同模板检索 |
| `tianyancha`（天眼查） | 企业工商、股东股权、司法与经营风险 |
| `zhihuiya`（智慧芽） | 全球专利检索、专利价值与诉讼分析、技术全景、无形资产与工作空间（14 路 MCP） |
| `mozlen`（摩知轮） | 中国商标检索、近似商标、权利状态与知识产权数据 |

**内置海外官方法源（`.mcp.json` 声明的本地 stdio 服务）**：

| 服务器 | 来源 |
| --- | --- |
| `legal-us-federal` | eCFR 与联邦公报（美国政府出版局、国家档案馆） |
| `legal-eu-official` | CELLAR（欧盟出版局）与 EDPB 文件 |
| `legal-jp-egov` | e-Gov 法令检索（日本数字厅） |
| `legal-hk-official` | 电子版香港法例与立法会材料 |

## Hook 与原文保存

- `SessionStart`（`hooks/session-start.cjs`）：仅提示按需读取法律 Skill 与已保存原文目录，不联网、不写文件。
- `PostToolUse`（`hooks/save-legal-sources.cjs`）：匹配 7 个国内数据源插件的检索结果，把命中的法条、案例、公告、企业底稿、模板与知识产权检索结果自动保存到项目目录 `.zcode/legal-sources/`，不改写原始结果，也不发起第二次查询。
- 4 个海外官方法源各自可跨项目共用一个进程。每次检索只把原文写入发起请求的项目的 `.zcode/legal-sources/`，并记录宿主提供的会话 ID。宿主没有提供项目或工作区时，仍返回检索结果，但不保存原文。

## 权限、隐私与依赖

- 国内数据库查询词与过滤条件经 ZCode ToolHub 转给数据提供方；默认只读检索，不主动上传工作区文件（如用户显式调用法天使合同副本创建或智慧芽 `document-processing` / `patsnap-workspace` 等交互工具，将按工具参数向对应服务提交内容）。
- 海外官方法源在本机运行，仅抓取官方公开页面；香港服务缓存写入 `${ZCODE_PLUGIN_DATA}/hk-official-cache`。
- 合同脱敏在本机完成，输出新文件、不改原文件；映射表仅留本地工作区。
- 依赖：Node.js 20+（Hook 与海外官方法源，推荐 22+）、Python 3 标准库（`legal-research-drafting/scripts/check_docx.py`）。

## 来源与许可

本插件源码依 [Apache-2.0](LICENSE) 许可发布。部分 `review`、`tabular-review`、`amendment-history` 技能改编自 Anthropic 的 Claude for Legal（Apache-2.0），欧盟官方法源内置 `clawpdf`（MIT）用于 PDF 文本提取。详见 [NOTICE.md](NOTICE.md)、[legal-mcp/SUPPLY_CHAIN.md](legal-mcp/SUPPLY_CHAIN.md) 与 [LICENSES/](LICENSES/)。
