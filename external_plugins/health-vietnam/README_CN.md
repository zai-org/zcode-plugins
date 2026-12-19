# health-vietnam

[English](./README.md)

面向 [Health Vietnam](https://healthvietnam.com)（[GitHub 仓库](https://github.com/healthvietnam/healthvietnam.com)）的免鉴权远程 Streamable HTTP MCP 插件，为 ZCode 提供只读循证医学科普检索、ICD-10 疾病与 WHO ATC 药物/疫苗词条、41 项临床计算器与评估工具（含 16 项 WHO 亚太及国际核心计算器）、84,000+ 越南医疗机构目录以及医疗岗位/薪酬工具，覆盖 15 种语言（8 个正式站点语言版本 + 7 个网关本地化语言）。

## 插件能力

配置远程 Streamable HTTP MCP 服务 `health-vietnam`（端点 `https://healthvietnam.com/mcp`，无需 API Key 或凭据），提供 12 个只读工具（`readOnlyHint: true`）：

- **医学指南与知识图谱：** `search_medical_guides`、`get_medical_knowledge_graph`、`search_medical_hubs`、`list_health_topics`
- **循证医学计算器：** `recommend_clinical_tools`、`calculate_health_metric`、`get_clinical_methodology`、`get_health_quiz_methodology`
- **越南医疗机构目录与医疗职业：** `search_medical_directory`、`search_healthcare_jobs`、`calculate_vn_salary_benefits`、`get_career_knowledge_graph`

## 网络访问与依赖说明

- 仅在调用 MCP 工具时通过 Streamable HTTP 访问 `https://healthvietnam.com/mcp`。
- 无需配置密钥、账号、本地文件读写或命令执行权限。
- 医学内容与计算结果仅作参考，不能替代执业医师的面对面诊疗。

## 许可证

数据、医学内容与开放文档基于 [CC-BY-4.0](https://github.com/healthvietnam/healthvietnam.com) 协议发布（见 `./LICENSE`）。
