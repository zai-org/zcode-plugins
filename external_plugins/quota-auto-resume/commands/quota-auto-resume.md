---
description: 查看 quota-auto-resume 额度状态、建或重建恢复探测定时任务、试跑拦截
---

先运行 `node "${ZCODE_PLUGIN_ROOT}/hooks/auto-resume-hook.cjs" status`，把输出口头报告给用户（额度、是否拦截、待续跑会话数、阈值）。

再按用户的要求办事：

- 用户要“建/重建定时任务”：用 CronCreate 建 recurring=true、cron=`*/30 * * * *` 的任务，标题「每30分钟 quota-auto-resume 额度恢复探测」，prompt 为单行：「quota-auto-resume 额度恢复探测。按系统注入的 quota-auto-resume 提示判断：有待续会话且额度已恢复才用 SendToSession 续跑；否则只回复一行，不做任何别的事。」
- 用户要“改阈值”：编辑 `~/.zcode/quota-auto-resume/config.json`（`threshold` 阈值、`warnAt` 提醒线、`maxAgeMin` 快照有效期分钟、`highCost` 高消耗工具名正则），改完再跑一次 status 核对。改动前先把新值念给用户确认。
- 用户要“试跑拦截”：在临时目录放一份 config.json 把 `threshold` 设为 0，用 `QUOTA_AUTO_RESUME_HOME=<临时目录>` 跑下面两条，看输出；试完删掉临时目录。

```bash
echo '{"toolName":"Agent","sessionId":"test"}' | QUOTA_AUTO_RESUME_HOME=<临时目录> node "${ZCODE_PLUGIN_ROOT}/hooks/auto-resume-hook.cjs" PreToolUse
echo '{"toolName":"Read","sessionId":"test"}' | QUOTA_AUTO_RESUME_HOME=<临时目录> node "${ZCODE_PLUGIN_ROOT}/hooks/auto-resume-hook.cjs" PreToolUse
```

预期：第一条输出 deny 及收尾提示，第二条无输出（放行）。

- 用户要“停用拦截”：把 config.json 里 `threshold` 改成 100，或在 设置 → 插件 里停用本插件。
