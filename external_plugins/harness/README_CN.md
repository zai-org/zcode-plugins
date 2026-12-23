# Harness for ZCode

给 Agent 一个目标和可验证的验收标准。把检查结果和剩余工作留给下个会话。

在 macOS 或 Linux 上单独安装 [Harness CLI](https://github.com/Danceiny/harness/releases/tag/v0.2.2)，加入 PATH，运行 `harness doctor`。在临时仓库运行 `harness init`。请 ZCode 使用 harness 技能记录任务，用 `git status --short` 验证并保存检查点。新开会话，请它运行 `harness brief` 并指出未完成的工作。

技能使用 ZCode 已配置的模型和终端，不附带 Hook、MCP 服务、遥测或额外 API，不强制拦截审批。CLI 安装器从 GitHub 下载程序，可能配置 Agent 工具。初始化写入 AGENTS.md 等项目文件，任务与证据默认写入 ~/.harness。请在运行前检查命令。项目检查可能写文件或联网。移除技能会保留 CLI 和数据。

技能来自 [Danceiny/harness v0.2.2](https://github.com/Danceiny/harness/tree/v0.2.2)，采用 MIT 许可证，见 LICENSE。
