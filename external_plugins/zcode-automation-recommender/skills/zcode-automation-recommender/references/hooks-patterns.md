# ZCode Hooks 参考

<!-- 改编自 Anthropic 的 claude-code-setup（Apache-2.0），为 ZCode 重写 -->

Hook：在工具事件的特定时机自动执行脚本。配置来源两处，形状略有不同：

| 来源 | 位置 | 形状 |
|---|---|---|
| 配置文件（用户级 / 项目级） | `~/.zcode/cli/config.json`、`<repo>/.zcode/config.json` 的 `hooks` 键 | `hooks: { enabled, events: { <Event>: [...] } }` |
| 插件 | `<plugin>/hooks/hooks.json` | 外层再包一层 `hooks`，没有 `enabled` / `events` |

## 配置文件示例

```json
{
  "hooks": {
    "enabled": true,
    "events": {
      "PostToolUse": [
        {
          "matcher": "Edit|Write",
          "hooks": [
            {
              "type": "command",
              "command": "bash \"$ZCODE_PROJECT_DIR/.zcode/hooks/format.sh\"",
              "timeout": 30,
              "statusMessage": "格式化中…"
            }
          ]
        }
      ]
    }
  }
}
```

## 规则

- **`enabled: true` 必须显式写**。配置文件 hook 默认关闭；只有插件贡献了 hook，runner 才自动开启。漏掉这一项，hook 静默不跑。
- **事件只有 7 个**：`SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PostToolUseFailure`、`Stop`。`SubagentStop`、`PreCompact`、`Notification` 不存在，写了就是死配置。
- **`matcher` 是区分大小写的正则**，工具事件拿它匹配工具名：`"Edit|Write"`、`"Bash"`；省略则全匹配；写错的表达式永远不匹配且无报错。别名：`Task` ≡ `Agent`，`ApplyPatch` ≡ `Write` / `Edit`。
- **两种类型的字段不能混用**：`type: "command"` 用 `command`（shell 字符串）、`shell`、`timeout`（**秒**）、`timeoutMs`（毫秒，优先）；`type: "process"` 用 `command` + `args[]` + `timeoutMs`，不经 shell，跨平台首选。
- **模板变量**：`${ZCODE_PROJECT_DIR}`、`${ZCODE_SESSION_ID}`，同时以环境变量注入；`${ZCODE_PLUGIN_ROOT}` 仅插件 hook 可用。
- **脚本必须消费 stdin**，否则可能挂起。
- **退出码**：`0` 放行；`2` 阻断（`PreToolUse` / `PermissionRequest` 的拒绝）；其他非零按错误处理。
- **stdout JSON**（可选；schema 严格，多一个键就校验失败，不输出也行）：

  ```json
  { "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": "注入对话的文字" } }
  ```

  `additionalContext` 会注入对话——`SessionStart` / `UserPromptSubmit` 用它带项目约定最省事。`{"suppressOutput": true}` 可抑制输出。
- `async` 字段无运行时效果，hook 一律同步执行。
- **hooks 在会话开始时快照**：改完配置要开新会话才生效。
- **stdin 是一个 JSON 事件对象**，工具事件形如 `{"hook_event_name":"PreToolUse","tool_name":"Write","tool_input":{"file_path":"…"}}`，`SessionStart` 带 `source`（`startup` / `resume` / `clear` / `compact`）与 `session_id`（与官方 `example-plugin` 的 `hooks/pre-tool-use.mjs` 一致）。

## 信号 → Hook

| 画像信号 | 推荐 | 事件 |
|---|---|---|
| prettier 配置 | 改完自动格式化 | PostToolUse `Edit\|Write` |
| eslint / ruff / checkstyle | 改完自动 `--fix` | PostToolUse `Edit\|Write` |
| tsconfig.json | 改完类型检查 | PostToolUse `Edit\|Write` |
| 测试目录 | 改完跑相关测试 | PostToolUse `Edit\|Write` |
| `.env*`、`*.pem`、密钥目录 | 拦截敏感文件写入 | PreToolUse `Edit\|Write` |
| lock 文件 | 拦截手改 lock 文件 | PreToolUse `Edit\|Write` |
| AGENTS.md / docs 有约定 | 会话开始注入约定摘要 | SessionStart |
| 要求任务结束前测试通过 | 结束前检查 | Stop |

## 模板：拦截敏感文件写入

下面的模板依赖 bash + jq（macOS / Linux）；Windows 或没有 jq 的环境改用 `type: "process"` 配 node / python 脚本。

`<repo>/.zcode/hooks/block-sensitive-files.sh`：

```bash
#!/usr/bin/env bash
# PreToolUse：命中敏感路径则 exit 2 阻断，否则放行；模板文件（.env.example 等）允许编辑
path=$(jq -r '.tool_input.file_path // ""')
case "$path" in
  */.env.example|*/.env.sample|*/.env.template) exit 0 ;;
  */.env|*/.env.*|*/id_rsa*|/*.pem|*/secrets/*)
    echo "拒绝写入敏感文件：$path" >&2
    exit 2 ;;
esac
exit 0
```

对应的 `events` 条目：

```json
"PreToolUse": [
  {
    "matcher": "Edit|Write",
    "hooks": [
      { "type": "command", "command": "bash \"$ZCODE_PROJECT_DIR/.zcode/hooks/block-sensitive-files.sh\"", "timeout": 10 }
    ]
  }
]
```

## 模板：改完自动格式化

`<repo>/.zcode/hooks/format.sh`，按后缀分发给项目已有的工具（Java、Go 等按项目实际工具补分支）；任何失败都不阻断编辑：

```bash
#!/usr/bin/env bash
# PostToolUse：格式化刚被改动的文件
cd "$ZCODE_PROJECT_DIR" || exit 0
path=$(jq -r '.tool_input.file_path // ""')
[ -f "$path" ] || exit 0
case "$path" in
  *.js|*.ts|*.jsx|*.tsx|*.vue|*.json|*.css|*.scss|*.md) npx --no-install prettier --write "$path" >/dev/null 2>&1 ;;
  *.py) ruff format "$path" >/dev/null 2>&1 ;;
esac
exit 0
```

## 模板：会话开始注入约定

`<repo>/.zcode/hooks/inject-conventions.sh`：

```bash
#!/usr/bin/env bash
# SessionStart：把 docs/conventions.md 全文注入对话
cat >/dev/null  # 消费 stdin
file="$ZCODE_PROJECT_DIR/docs/conventions.md"
[ -f "$file" ] || exit 0
printf '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":%s}}' "$(jq -Rs . < "$file")"
```
