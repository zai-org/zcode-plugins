---
description: 资源监控与性能优化中心体检：真实采样状态、完整报告、A/B 验收协议、只读还原指引
argument-hint: [status|report|benchmark|restore]
---
运行本插件的资源监控体检工具 `resmon_tool.py`，把返回的纯文本报表原样整理后回复；数字照抄，不要自行换算或补造。这是**只读**工具：除采样子进程自身在内存里的测量外不改任何文件、不写任何配置。

调用方式（插件根目录即本命令文件所在目录的上一级）：

- `zcode-python "<插件根目录>/resmon_tool.py" <子命令>`（解释器依次尝试 `zcode-python`、`python3`、`python`、`py -3`：机器没有独立安装 Python 时——Windows 的 `python3`/`python` 是 Microsoft Store 存根会静默失败——只有宿主自带的 `zcode-python` 能跑通；macOS/Linux 用 `python3`）
- 诊断与降级说明走 stderr；stdout 是机器可读纯文本报表，逐段转述即可。

子命令（$ARGUMENTS，缺省按 `status`）：

- `status`：插件版本/平台、运行目录状态，随后用 `node` 对 `sysmon-client.cjs` 做一次约 8 秒的真实采样，输出能力矩阵（`v2.caps`）与每个样本的 `state/quality/value/values` 摘要，再附运行目录最新 `diag-*.json` 的 `rc*/perf*/patch*` 字段与 `resmon-log/` 状态。采样失败时输出会标 `unavailable(...)`——如实转述原因（如未装 node、采样超时，或非 Linux 未安装可选 Fastfetch 传感器组件时的 `fastfetch-not-installed`），不要当 0 处理；取不到的字段一律「不可用」，绝不显示假 0。系统范围包含 Electron 与插件（范围不可相加）；`unavailable(shared-process)` 表示插件与宿主共享进程、无法归属，属正常口径。
- `report`：`status` 的全部内容，外加持久诊断日志按类别计数汇总（不回显原始行）。若输出「持久诊断日志未开启」，提醒用户完整报告请在 ⚙ → 资源与性能中心 → 维护诊断 导出。
- `benchmark`：只打印 A/B 性能验收协议（A 原版 / B 仅观测 / C 常规保护 / D 单项实验；每组 ≥3 次、交替顺序；场景清单；记录原始样本与 P50/P95/max；隐藏窗单列；实验收益门禁）与结果记录模板。**本命令不执行任何测量**；需要实测时按协议由用户自行安排，不要主动启动测量或改配置。
- `restore`：只读检查外部 lagfix 标记是否原样、打印「一键还原」的操作路径（⚙ → 资源与性能中心 → 性能优化 → 一键还原）与还原后的验证方法。补丁状态在渲染进程，本命令不做还原动作；若检测到外部 lagfix 存在，提醒用户本插件新增宿主补丁会保持暂停（fail-closed）。

边界（必须遵守）：

- 不接管外部 `/lagfix` 命令，也不引用它的输出；两者是独立插件。
- 不自动安装、升级或卸载任何外部插件（含上游 zcode-lagfix），不删除外部配置与日志。
- 不自动重启 ZCode，不修改 app.asar；需要重启/还原时只给出操作路径，等用户自己执行。
- 本命令只报告观察事实与候选方向；证据不足时如实说「证据不足」，不给虚构结论。

用户附加要求：$ARGUMENTS
