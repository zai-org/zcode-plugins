# Gitea

[English](./README.md)

ZCode 的 Gitea 集成：基于令牌认证，通过 Gitea REST API（`/api/v1`）管理
Issue、Pull Request、仓库、标签、里程碑、Release、组织和 Gitea Actions。
同时支持 gitea.com 与自托管实例。

在 Gitea 有对应功能的范围内，覆盖面与 GitHub 插件一致（Gitea 核心不提供
Codespaces 和 Gist，因此不包含这两项）。

## 组成

- **MCP 服务器**（`mcp/server.mjs`）：零依赖的 Node.js（≥ 18）stdio 服务器，
  共 33 个工具。即使 ZCode Desktop 启动时没有继承 shell 的 `PATH`，
  `mcp/run-node.sh` 也能找到 Node 运行时（依次检查 `PATH`、nvm、Homebrew
  与系统目录）。该脚本为 POSIX shell 脚本，支持 macOS 和 Linux。
- **Skills**：`setup`、`issue`、`pr`、`repo`、`release`、`actions`。

## 环境要求

- Node.js 18 或更高版本。
- 一个 Gitea 实例及其 API 令牌。

## 配置

插件本身不保存任何密钥。环境变量优先于配置文件：

| 来源 | 键 |
|---|---|
| 环境变量 | `GITEA_URL`、`GITEA_TOKEN`（可选 `GITEA_MCP_CONFIG`） |
| 配置文件 | `~/.config/gitea/mcp.json` → `{"url": "...", "token": "..."}`（权限 0600） |

在 Gitea 的 **设置 → 应用 → 访问令牌** 中创建限定权限的令牌：`read:user`、
`read/write:repository`、`read/write:issue`、`read:organization`（创建组织
仓库时还需 `write:organization`），可选 `read:misc` 用于读取实例版本。

`setup` skill 会引导完成上述配置，并用 `whoami` 工具验证。

常见权限陷阱：

- 只有 `write:repository` 的令牌（常用于 git 推送自动化）**无法读取 Issue**。
  这时出现的 403 是令牌权限范围问题，而不是仓库权限问题。
- 令牌的权限范围在创建时固定，重新生成不会扩大旧令牌的范围。

## 工具

whoami；list_repos、search_repos、get_repo、create_repo、edit_repo、
delete_repo（需确认）、list_branches、list_tags；list_issues、
search_issues、get_issue（含最近评论）、create_issue、edit_issue
（关闭/重新打开）、add_comment；list_labels、create_label、
set_issue_labels（整体替换）；list_milestones、create_milestone、
edit_milestone；list_prs、get_pr（含状态检查，可选 diff）、create_pr、
edit_pr、merge_pr（merge/rebase/rebase-merge/squash/ff-only）；
list_releases、create_release；list_orgs；list_action_runs、
dispatch_workflow、list_secrets、set_secret。

## 精简输出

Gitea 的原始响应体积很大：一个 Pull Request 内嵌两个完整的仓库对象，每个
用户对象都带有头像和资料字段。每个工具都会把响应映射为 Agent 真正需要的
字段：

- **列表**先输出一行 `{page,count,more,total}`，随后每项一行紧凑 JSON。
  列表行不含正文。用 `page` 和 `limit`（≤ 50）分页。
- **创建和编辑**类工具只返回编号或 id、标题、状态和 URL。
- **`get_issue`** 返回 Issue 及最近 20 条评论（可用 `last_comments` 调整）。
  正文截断为 6000 字符，评论截断为 1500 字符；`full: true` 返回完整内容。
- **`get_pr`** 包含可合并状态、变更统计和 head 提交的状态检查。
  `include_diff: true` 会附加原始 diff，按 `max_diff_chars`（默认 20000）
  截断。

在真实实例上实测：`create_pr` 的输出从约 12,000 字符降到约 200 字符；
20 条的 `list_issues` 从超过 60,000 字符（此前会被截断）降到约 3,700 字符。

## 网络访问与副作用

- **网络**：MCP 服务器只向你配置的 Gitea URL 发送 HTTPS 请求，不连接其他
  服务，也不收集遥测数据。
- **读取的文件**：`~/.config/gitea/mcp.json`（或 `GITEA_MCP_CONFIG` 指定的
  路径）。插件不写任何文件；`setup` skill 会给出命令，由你在自己的终端
  中创建该文件，令牌不会经过对话。
- **执行的命令**：`run-node.sh` 启动 Node.js。Skills 可能执行只读的 `git`
  命令（如 `git remote get-url origin`）来确定仓库。
- **对 Gitea 的写操作**：创建、编辑、合并、删除类工具会修改实例上的数据。
  Skills 要求 Agent 在每次写操作前先征得你的确认；`delete_repo` 还必须
  传入 `confirm: true`。
- **密钥**：`set_secret` 的值会经过对话和工具日志；高价值密钥请在 Gitea
  网页界面中设置。`list_secrets` 只返回名称。
- 不安装任何 hook。

## 许可证

Apache-2.0，见 [LICENSE](./LICENSE)。未捆绑任何第三方代码或资源。
