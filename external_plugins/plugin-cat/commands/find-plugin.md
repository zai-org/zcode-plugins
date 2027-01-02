---
description: 插件猫：对当前项目/计划做一次能力检查，推荐最合适的插件
argument-hint: "[项目或计划描述]"
---

使用 plugin-cat（插件猫）技能，对下面的项目/计划做一次能力检查，并按技能要求输出推荐卡。

- 宿主按当前会话填写：ZCode 填 `zcode`，Claude Code 填 `claude-code`。
- 若下面没有参数，先读取对话中最近一次项目计划；仍没有就询问用户要做什么。

项目/计划：
$ARGUMENTS
