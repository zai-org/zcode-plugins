# LM Detector（Dubias）— ZCode 插件

非官方 ZCode 插件，用于 [Dubias](https://github.com/Ikaleio/dubias)（原 **lm-detector**）。上游通过 npm 包 [`lmfpd`](https://www.npmjs.com/package/lmfpd) 发布，命令为 `fpd`。

插件会让模型"凭第一反应"写出约 300 个 1–355 的整数，把这份数字分布与参考库比对，返回最接近的已知模型。适用于怀疑中转、代理或第三方 API 实际返回的模型与宣称不符的场景。

> 这是社区项目，与 Dubias 作者或 Z.ai 没有隶属、背书或维护关系。上游为 MIT 许可证，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 功能

- 检测 OpenAI Responses、OpenAI Chat Completions、Anthropic Messages 或 Google Gemini 接口背后的模型。
- 直接检测 ZCode 里已配置的提供商和模型，使用 ZCode 本地保存的 base URL 与 API key。
- 一次顺序扫描最多 8 个模型，并分别给出摘要。
- 可控制样本数、轮次、重试、流式、严格模式、推理强度和服务等级。
- 可选 tokenizer 探测（仅作参考，不改变模型排名）。
- 实验性图片模式：把提示词画成 PNG 后发送。
- 离线分析 1–3 段已保存回答，不联网、不需要 key。
- 首次运行前的环境诊断。

## 环境要求

- 支持插件的 ZCode Desktop。
- ZCode 主机上安装 **Node.js 22 或更高版本**。MCP 服务是零依赖 Node 脚本。
- 首次使用需要访问 npm registry：插件运行 `npx lmfpd@latest`，会下载约 37 MB 的 CLI 和参考数据。
- 能访问要检测的 API。
- 直接检测需要 API key；`detect_zcode_model` 使用 ZCode 本地保存的 key。

## 安装

### 从官方 Community 市场安装

如果插件已被收录到 ZCode Community 区，打开 **插件市场 → Community**，找到 **LM Detector (Dubias)**，点击安装。

### 从本仓库安装（Personal 市场）

1. 打开 **插件市场 → 添加 → 添加插件市场**。
2. 输入仓库地址 `your-github-name/zcode-dubias-detector`（或 Git URL）。
3. 打开 **个人 → zcode-dubias-detector → LM Detector (Dubias)**，点击 **安装**。
4. 之后可在 **设置 → 插件** 中管理或禁用。

安装后新建任务；插件能力会在新会话中加载。

## 使用

插件提供一个斜杠命令、一个技能和一个 MCP 服务。

### 斜杠命令

```text
/lm-detect <provider> <model>
/lm-detect <baseUrl> <model> [apiKey]
```

示例：

```text
/lm-detect my-provider my-model
/lm-detect https://api.example.com/v1 gpt-6.2-sol
```

### 直接对 Agent 说

- “用 lm-detector 检测 ZCode 里「my-provider」的 my-model 是不是真的。”
- “扫描「my-provider」的两个已配置模型，比较实际返回的模型。”
- “检测 https://api.example.com/v1 的 gpt-6.2-sol，协议 chatcompletion。”
- “离线分析这 3 段回答，每段约 300 个整数。”

### MCP 工具

| 工具 | 用途 |
| --- | --- |
| `list_zcode_models` | 列出 ZCode 已配置的提供商、协议、base URL 和模型 ID，不返回 API key。 |
| `detect_zcode_model` | 使用 ZCode 提供商保存的 base URL、协议和 key 检测一个或多个模型。 |
| `detect_model` | 用显式 `baseUrl`、`model`、`apiKey` 检测任意接口。 |
| `analyze_outputs` | 离线分析 1–3 段已保存回答。 |
| `check_environment` | 检查 Node、npx 以及 `lmfpd` CLI 能否启动。 |

直接检测示例：

```json
{
  "baseUrl": "https://api.example.com/v1",
  "model": "gpt-6.2-sol",
  "api": "chatcompletion",
  "count": 3,
  "repeat": 1,
  "retries": 1
}
```

ZCode 已配置模型示例：

```json
{
  "provider": "my-provider",
  "model": ["my-model", "my-model-b"],
  "count": 3
}
```

## 原理

每个样本要求模型生成一串 1–355 的整数。不同模型在偏好数值、取值范围、末位数字和连续变化上有差异。Dubias 将回答与参考库比对，返回最接近的候选。

结果是**闭集排名**，不是身份证明：

- 参考库之外的模型也会得到最近邻结果。
- 只有 3 个有效样本才有校准置信度；1–2 个样本只有无置信度的排名。
- 首选与第二名差距很小时，不能下结论。
- tokenizer 探测仅作参考，不改变排名。
- 应结合计费记录、响应元数据和渠道说明一起判断。

## ZCode 已配置提供商

`list_zcode_models` 和 `detect_zcode_model` 会读取本地 ZCode 提供商配置：

```text
~/.zcode/v2/provider_config.json
```

如果该文件不存在，会回退到同目录下的 `config.json`。插件不会修改 ZCode 配置，也不会切换当前模型。

如果 ZCode 使用其他配置目录，可设置 `LM_DETECTOR_ZCODE_DIR`，指向包含 `provider_config.json` 或 `config.json` 的目录。

## 安全与隐私

- 直接检测时，API key 来自参数或 `FPD_API_KEY` / `API_KEY`；`detect_zcode_model` 使用 ZCode 本地配置中的 key。
- key 通过环境变量传给子进程 `fpd`，不出现在命令行参数中，并会从工具输出中脱敏。
- key 不会写入磁盘、日志或最终报告。
- `list_zcode_models` 只返回提供商名称、base URL、协议和模型 ID，不返回 key。
- 插件没有遥测。
- 离线分析会写临时输入文件，运行结束后删除。
- 插件通过 `npx` 执行第三方 npm 包 `lmfpd`。可用 `FPD_PACKAGE=lmfpd@<version>` 固定版本，或设置 `FPD_BIN` 使用本地可执行文件 / `bin/fpd.js`。

网络访问目标：

- 首次运行和 `npx` 解析 `lmfpd@latest` 时访问 npm registry / 缓存；
- 用户指定要检测的 API。

插件为子进程设置 `FPD_NO_UPDATE_CHECK=1` 和 `NO_UPDATE_NOTIFIER=1`，因此上游 CLI 在插件运行期间不会自行检查更新。

## 请求量与费用

每个模型的大致请求数：

```text
count × (1 + retries) × repeat
```

- `count` 默认 3。
- `retries` 默认 1，只对无效样本生效（HTTP 错误、超时、拒答、截断、数字不足）。
- `repeat` 默认 1。
- `tokenizer: true` 额外约 12 次短请求。
- 多模型检测按模型数累加。

每次请求都会真实发送到所选提供商，可能产生费用。插件不会对成功样本重试。

## 配置项

| 变量 | 用途 |
| --- | --- |
| `FPD_API_KEY` / `API_KEY` | `detect_model` 的 API key 回退值。 |
| `FPD_BIN` | 本地 `fpd` 可执行文件或 `bin/fpd.js` 路径；跳过 `npx`。 |
| `FPD_PACKAGE` | 要执行的 npm 包规格，默认 `lmfpd@latest`。 |
| `FPD_NPX_JS` | 自动检测失败时，npm `npx-cli.js` 的路径。 |
| `LM_DETECTOR_ZCODE_DIR` | 包含 ZCode `provider_config.json` / `config.json` 的目录。 |

## 限制

- 闭集排名，不能证明模型身份。
- 参考库使用文本提示采样；图片模式为实验性，结果可能偏移。
- 模型拒答、被严格过滤或截断时，无法产生有效样本。
- 插件需要 Node.js 和网络，不是零依赖二进制。
- 上游包和参考库会更新，不同版本的结果可能变化。

## 排障

| 现象 | 检查 |
| --- | --- |
| CLI 无法启动 | 运行 `check_environment`；确认 Node ≥ 22、npm registry 可访问、`FPD_BIN` 正确。 |
| 401 / 403 | 检查 key、模型名和渠道权限。 |
| 404 / 400 | 换协议（`chatcompletion`、`message`、`gemini`）；确认 base URL 和 `/v1`、`/v1beta` 路径。 |
| 超时 | 增大 `timeoutSeconds`、关闭流式，或保留重试。 |
| 有效数字太少 | 模型可能拒答或被截断；换模型名或增加重试。 |
| 找不到 ZCode 提供商 | 运行 `list_zcode_models`；必要时设置 `LM_DETECTOR_ZCODE_DIR`。 |
| 提供商没有 key | 可能使用 OAuth；改用 `detect_model` 显式提供 key。 |

## 开发

MCP 服务是单个零依赖 ES 模块：

```text
mcp/server.mjs
```

语法检查：

```bash
node --check mcp/server.mjs
```

本地市场测试时，把 ZCode 市场条目指向本目录，刷新市场后重新安装/更新插件。插件能力在新任务中加载。

## 上游与许可证

- 上游：[Ikaleio/dubias](https://github.com/Ikaleio/dubias)（原 `Ikaleio/lm-detector`），MIT，Copyright (c) 2026 xqy2006。
- npm 包：[`lmfpd`](https://www.npmjs.com/package/lmfpd)，同一项目。
- 本插件是非官方包装器，不打包上游源码，只在运行时调用已发布的 CLI。
- 插件许可证：MIT。见 [LICENSE](./LICENSE) 和 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

版本：0.3.0
