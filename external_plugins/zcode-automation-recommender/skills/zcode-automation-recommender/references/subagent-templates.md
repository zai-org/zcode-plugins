# ZCode Subagent 参考

<!-- 改编自 Anthropic 的 claude-code-setup（Apache-2.0），为 ZCode 重写 -->

Subagent 是带独立上下文的专职 agent：主会话用 Agent 工具按 `subagent_type` 派发，可并行，只有最终报告回到主会话。适合专项审查、大体量分析、需要隔离上下文的活。

## 文件与位置

- 用户级：`~/.zcode/agents/<name>.md`；插件可带 agents（manifest `agents` 字段）。图形界面：**Settings → Subagents**。
- frontmatter 字段：`name`、`description`（写成触发条件）、`tools`（白名单，支持 `Bash(git diff *)` 这类带模式的项）、`model`（`provider/model`，省略用默认）、`thoughtLevel`、`color`。

## 模板：security-reviewer

`~/.zcode/agents/security-reviewer.md`：

```markdown
---
name: security-reviewer
description: 审查涉及鉴权、支付、敏感数据的改动时使用。只读安全审查，输出分级报告，不修改代码。
tools:
  - Read
  - Grep
  - Glob
  - Bash(git diff *)
---

# 安全审查

审查范围由派发指令给出：只看本次改动涉及的文件及其直接调用方。

## 检查项
- 鉴权与授权：接口是否校验身份与权限，有无越权路径
- 注入：SQL 拼接、命令拼接、模板注入
- 敏感数据：日志与响应里是否泄露密钥、token、个人数据；有无硬编码密钥
- 支付与金额：幂等、签名校验、金额精度
- 新增依赖的已知漏洞

## 输出
🔴 阻断 / 🟠 重要 / 💡 建议三级，每条给出 `文件:行号`、问题、修复建议。只读，不改代码。
```

## 信号 → Subagent

| 画像信号 | 推荐 | 关注点 |
|---|---|---|
| 鉴权、支付代码 | `security-reviewer` | 注入、越权、敏感数据 |
| 源码文件 > 500 | `code-reviewer` | 并行审查大 diff |
| API 项目 | `api-documenter` | OpenAPI 与实现是否一致 |
| 性能敏感（缓存、批处理、实时） | `performance-reviewer` | N+1、锁竞争、热点循环 |
| 前端占比高 | `ui-reviewer` | 可访问性、响应式、状态泄漏 |
| 测试覆盖率低 | `test-writer` | 按既有风格补测试 |

先查 `~/.zcode/agents/` 已有哪些：已有的（如语言 reviewer）不重复推荐，缺的专项才建。
