# Skill Funnel（三层漏斗懒加载路由）

[English](./README.md)

**Skill Funnel** 是一个零第三方依赖的 ZCode 插件，通过 **三层漏斗按需加载机制** 与 **延迟 MCP 路由提示**，替代启动时全量注入所有 `SKILL.md` 元数据的做法。

当本地积累了数十个 `SKILL.md` 时，ZCode 原生全量技能列表很容易触及 20,000 字符上限并触发截断。Skill Funnel 在主提示词之外维护轻量索引，仅在触达匹配文件或相关需求时按需注入最精准的技能。

## 工作原理

```text
SessionStart (compact|clear) ──► 清空本会话去重缓存（压缩后可重新激活）
PreToolUse (Read|Edit|Write) ──► L1：路径 glob 条件激活 + Monorepo 子目录懒发现（纯本地，0 外部调用）
UserPromptSubmit             ──► L2：显式 @skill:<name> / #<name> 与正则 triggers 短路直达
                             ──► L3：本地 BM25 + 可选 TypeSafe Jev / 本地 OpenAI 兼容模型语义精排
                             ──► 延迟 MCP 意图提示（引导按需调用 LocalToolSearch）
常驻 MCP (alwaysLoad)        ──► skill_search / skill_load / skill_status / mcp_hint_search
```

- **L1（`PreToolUse: Read|Edit|Write`）**：纯本地毫秒级路径条件匹配（支持 frontmatter `paths` glob），并沿目标文件目录向上自动发现 `<subdir>/.zcode/lazy-skills/` 子目录技能。
- **L2（`UserPromptSubmit` 前置短路）**：识别 `@skill:<name>`、`#<name>`（支持唤醒 `mode: manual` 技能）或 frontmatter `triggers` 正则，命中后直接注入正文并跳过 L3。
- **L3（`UserPromptSubmit` 语义路由）**：自动过滤“好的/谢谢/ok”等低信号短句；外发前先脱敏（移除代码块、API Key、Bearer Token、长十六进制串及系统用户名路径并截断至 500 字符）；支持 TypeSafe Jev 校准概率精排（单次请求同时评估 `exists` 门禁与 `best` 分布）、本地 OpenAI 兼容模型或纯本地 BM25（`rerankProvider: "none"`）。超时或异常静默降级回本地 BM25，绝不阻塞对话。
- **按体积分级注入与压缩重置**：高置信（`>= 0.75`）且正文 `<= 6 KB`（单轮预算 `<= 12 KB`）时直接注入正文；大文件或中置信（`>= 0.35`）自动降级为轻量 `<lazy-skill-hints>`，由模型按需调用 `skill_load` 拉取。`SessionStart (compact|clear)` 自动清空会话去重状态。
- **完整三阶渐进式加载**：Level 1 离线/内存索引元数据（不占启动 System Prompt）；Level 2 按需注入或经 `skill_load({"id": ...})` 加载 `SKILL.md` 正文（含 L1 动态发现的子目录大技能）并回写会话去重记录；Level 3 递归索引技能目录下的 `references/`、`templates/`、`scripts/` 等附属文件，由模型按需调用 `skill_load({"id": ..., "file": ...})` 分片读取。
- **注入可见性与 `/skill-status` 命令**：注入与加载的技能均附带极简约定，引导模型在回复中标出 `> [skill-funnel] Active skill: ...`；Hook 运行时显示 `statusMessage` 状态提示；随时输入 `/skill-status` 可一键查看当前会话已注入、已按需加载和已提示的技能与路由统计。
- **延迟 MCP 懒加载联动**：仅自身 4 个极简工具设为 `alwaysLoad: true`，配合 ZCode 的 `toolSearchMode: "auto"`，在相关请求中注入 `<deferred-mcp-hints>` 提醒模型通过 `LocalToolSearch` 按需唤起延迟 MCP。

## 安装方式

### 方式一：ZCode 官方插件市场

待官方收录后，直接在 ZCode **插件市场** 搜索 **Skill Funnel / 三层漏斗懒加载路由** 一键安装。

### 方式二：通过 GitHub 仓库直接安装

1. 在 ZCode 中打开 **插件市场 → 添加 → 添加插件市场**。
2. 添加 GitHub 仓库 `joslynSmall/skill-funnel`（或克隆到本地后添加目录）。
3. 安装并启用 **Skill Funnel**，随后新建任务生效。

## 技能目录约定

插件按以下优先级扫描并按技能 `id` 去重（先命中者优先）：

1. `<project>/.zcode/lazy-skills/`
2. `~/.zcode/lazy-skills/`
3. `~/.agents/skills/`
4. 插件配置 `extraSkillDirs` 中指定的额外目录（逗号分隔）

建议将个人技能从 ZCode 原生预加载列表移出：
- 将 `~/.zcode/skills/` 中独有技能移入 `~/.zcode/lazy-skills/`；
- 若 `~/.agents/skills/` 需供其他工具共享，可保留磁盘原样，在 `~/.zcode/cli/config.json` 中对对应 `SKILL.md` 设置 `skill["<path>/SKILL.md"] = { "enable": false }` 关闭原生预加载。

### 可选 Frontmatter 字段

```yaml
---
name: deploy-guard
description: 部署与反向代理配置检查清单
when_to_use: 修改 Nginx 配置、systemd 服务或发布脚本时
paths:
  - "deploy/nginx*.conf"
  - "deploy/**/*.sh"
triggers:
  - "(?i)canary|rollback"
mode: auto # auto | path-only | manual
priority: 10
---
```

### 自定义延迟 MCP 提示（可选）

可在 `~/.zcode/lazy-skills/mcp-hints.json` 为任意延迟 MCP 自定义说明和触发关键词：

```json
{
  "my-mcp-server": {
    "description": "内部文档与任务看板工具。",
    "keywords": ["接口文档", "看板"]
  }
}
```

## 插件配置（`userConfig`）

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `rerankProvider` | `jev` | L3 语义精排后端：`jev`（TypeSafe Jev）、`openai-compatible`（本地/自定义模型）或 `none`（纯本地 BM25） |
| `typesafeApiKey` | `""` | 可选覆盖 `TYPESAFE_API_KEY`（敏感项）；留空时自动读取环境变量 `TYPESAFE_API_KEY` 或 `~/.zcode/skill-funnel.env`（`0600`） |
| `localLlmBaseUrl` | `""` | `rerankProvider` 为 `openai-compatible` 时的接口地址（如 `http://127.0.0.1:11434/v1`） |
| `localLlmModel` | `""` | `rerankProvider` 为 `openai-compatible` 时的模型 ID |
| `rerankTimeoutMs` | `5500` | L3 精排超时（毫秒），超时后静默降级为本地 BM25 |
| `autoInjectThreshold` | `0.75` | 直接注入正文所需的最低校准得分（`0–1`） |
| `hintThreshold` | `0.35` | 注入轻量 `skill_load` 提示所需的最低得分（`0–1`） |
| `extraSkillDirs` | `""` | 逗号分隔的额外懒加载技能目录 |
| `enableMcpHints` | `true` | 是否为已配置的延迟 MCP 输出按需加载提示 |

## 运行依赖、权限与副作用说明

- **运行环境**：Node.js `>= 20.0.0`，**零第三方 npm 依赖**（仅使用 Node.js 内置模块）。
- **注册的 Hook**：`SessionStart`（`startup|resume|compact|clear`）、`PreToolUse`（`Read|Edit|Write`）和 `UserPromptSubmit`。
- **MCP 服务**：启动本地 stdio MCP 服务（`src/mcp-server.mjs`），提供 `skill_search`、`skill_load`、`skill_status`、`mcp_hint_search` 四个工具；同时在 `127.0.0.1` 随机端口启动仅限本机带随机 Token（`0600` 文件）认证的 HTTP 桥接，供短生命周期 Hook 进程复用内存索引。
- **文件读取**：扫描上述懒加载技能目录与 `<subdir>/.zcode/lazy-skills/`，只读 `~/.zcode/cli/config.json`（用于识别已配置的延迟 MCP 名称）、`~/.zcode/lazy-skills/mcp-hints.json` 及可选 `~/.zcode/skill-funnel.env`（`0600`，读取 `TYPESAFE_API_KEY`）。
- **文件写入**：仅写入插件数据目录（`ZCODE_PLUGIN_DATA`，回退为 `~/.zcode/local-plugins/.skill-funnel-data/`）：`bridge.json`（`0600`）、`index-cache.json` 和会话去重文件 `sessions/<sessionId>.json`（7 天自动清理），不修改用户仓库文件。
- **网络访问**：
  - `rerankProvider` 设为 `none` 时：**完全无任何外部网络请求**（100% 本地运行）。
  - `rerankProvider` 设为 `jev` 且配置了 Key 时：将**脱敏后的**提问摘要（≤ 500 字符，剥离代码块、密钥、Token、本机用户名路径）与候选技能简短摘要发送至 `https://api.typesafe.ai/v1/systemone`（或环境变量 `TYPESAFE_BASE_URL`）。
  - `rerankProvider` 设为 `openai-compatible` 时：发送至用户自行配置的 `localLlmBaseUrl`。
- **第三方代码与素材**：无。全部源码与 `assets/icon.png` 均为原创，采用 [MIT 许可证](./LICENSE) 开源。

## 本地测试

```bash
node test/smoke-test.mjs
# 可选真实 TypeSafe Jev 联调测试（需设置 TYPESAFE_API_KEY）：
SKILL_FUNNEL_LIVE_JEV_TEST=1 node test/smoke-test.mjs
```

## 许可证

[MIT](./LICENSE)
