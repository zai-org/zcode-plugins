---
name: lm-detector
description: 使用 Dubias（原 lm-detector，CLI 名 lmfpd / fpd）的数字指纹检测 API 背后实际运行的大模型，包括直接检测 ZCode 里已配置的提供商和模型。支持 OpenAI Responses、Chat Completions、Anthropic Messages 和 Gemini，支持多模型顺序扫描、失败重试、tokenizer 探测、图片提示和离线分析。当用户怀疑中转站或代理"偷换模型"、想验证模型真伪、检查 ZCode 当前配置的模型、批量对比渠道，或分析已保存的模型回答时使用。
---

# Dubias（原 lm-detector）：检测 API 背后的真实模型

上游项目：[Ikaleio/dubias](https://github.com/Ikaleio/dubias)（MIT，原 `Ikaleio/lm-detector`），在线版 <https://lm.ikale.io>，npm 包仍为 `lmfpd`，命令为 `fpd`。
原理：让模型"凭第一反应"写出约 300 个 1–355 的整数，不同模型在整数分布、取值范围、末位数字和连续变化上有稳定偏好；把这份指纹与参考库比对，得到最接近的候选模型。

**结论只能表述为"最可能的模型"，不能表述为"已证明"。** 排名是参考库内的闭集排序，库外模型也会被套上最近邻；置信度是相对参考库而言的，不是身份证明。

## 适用与不适用

适用：

- 怀疑中转 API 把便宜模型伪装成贵模型。
- 对比同一 `model` 名称在官方与第三方渠道的返回是否一致。
- 批量扫描同一渠道的多个模型，或对结果不稳定的接口做多轮验证。
- 用户给出若干段模型回答（含大量整数），想离线判断来源。
- 需要复现 upstream 的 tokenizer 探测或参考样本采集流程。

不适用：

- 判断模型能力、质量、版本号（本工具不评测效果）。
- 要求 100% 确定的身份鉴定（做不到，需结合计费单、响应头、官方凭证等其他证据）。
- 没有 API key 且没有已保存回答时（无数据可分析）。

## 第 1 步：收集参数

向用户确认（缺失就改用环境变量，不要反复追问）：

| 参数 | 说明 | 环境变量 |
| --- | --- | --- |
| `baseUrl` | 完整端点或 base URL。只给域名时自动用 `/v1`；带路径则保留该路径。Gemini 用 `https://generativelanguage.googleapis.com/v1beta` | `BASE_URL` |
| `model` | 请求时使用的模型名，必须与 API 期望的完全一致；可传数组顺序扫描多个模型 | `MODEL` |
| `apiKey` | 接口密钥。**优先让用户设置环境变量**，避免在对话里明文传输 | `FPD_API_KEY` / `API_KEY` |
| `api` | 协议：`responses`（OpenAI Responses，默认）、`chatcompletion`（OpenAI Chat Completions）、`message`（Anthropic Messages）、`gemini`（Gemini generateContent） | — |

协议判断经验：Anthropic 官方或 `/v1/messages` 用 `message`；绝大多数 OpenAI 兼容中转用 `chatcompletion`；只有明确支持 Responses API 的才用默认 `responses`；Google Gemini 官方地址用 `gemini`。协议选错常表现为 404、400 或返回格式错误。

## 第 2 步：运行检测

优先调用 lm-detector MCP 服务的工具（ZCode 中通常显示为 `mcp__lm-detector__detect_model`，也可直接说 `detect_model`）：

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

要点：

- `count=3` 才会给出校准置信度；`count=1` 或 `2` 只有无置信度的部分排名。
- 中转结果不稳定时用 `repeat=2` 或 `3` 跑多轮，观察各轮首选是否一致。
- `retries` 是每个无效样本的额外尝试次数，上游默认 `1`，`0` 表示禁用。HTTP 错误、超时、拒答、截断、数字不足都会触发重试；每次重试都可能计费。
- 请求量粗略估算：每个模型约 `count × (1 + retries) × repeat` 次采样请求；`tokenizer: true` 额外约 12 次短请求。实际请求数取决于失败情况。
- 多模型：`model` 传数组（最多 8 个），上游会顺序逐个检测并返回批量报告；耗时和费用按模型累加。
- 流式接口被中转破坏时，传 `stream: false` 改用普通 JSON 响应。
- `strict: true` 只接受 3 个完整、未被截断的样本，任一失败则整轮无排名；只在需要严格证据时使用。
- 默认不发推理强度参数；某些推理模型需要 `effort` 才能正常作答时再传。Gemini 的 `effort` 映射为 thinking level 或 thinking budget。
- `image: true` 会把提示词画成 PNG 再发送，降低中转按提示词关键词路由的可能；模型必须支持图片输入，且参考库基于文本提示，结果可能偏移，属实验性选项。
- 检测失败时先调用 `mcp__lm-detector__check_environment`，确认 Node/npx 与 CLI 可运行。

## 第 2.5 步：直接检测 ZCode 已配置的模型（推荐）

用户想验证"ZCode 里配置的某个提供商/模型是不是真货"时，不需要手动索要 base URL 和 key：

1. 调用 `mcp__lm-detector__list_zcode_models`（可传 `query` 过滤），列出本机 ZCode 已配置的提供商、协议、base URL 和模型 ID。
   - 数据来自 `~/.zcode/v2/provider_config.json`（当前配置，优先）；缺失时才回退到较旧的 `config.json`。
   - 旧配置中的提供商会标注 `来源 config.json（可能较旧）`。
2. 调用 `mcp__lm-detector__detect_zcode_model`，传 `provider`（名称、ID 或唯一前缀）和 `model`（字符串或数组）：

   ```json
   {
     "provider": "my-provider",
     "model": ["my-model", "my-model-b"],
     "count": 3
   }
   ```

   - 工具会从本机配置读取该提供商的 base URL、协议和已保存的 API key，并直接运行检测。
   - 协议自动映射：`openai-chat-completions` → `chatcompletion`，`anthropic` → `message`，Gemini/Google 类型 → `gemini`；可用 `api` 参数覆盖。
   - 模型名不在配置列表时仍会按原样请求，并在结果中提示。
   - **只做检测，不修改 ZCode 配置、不切换当前模型。**

安全与限制：

- API key 只在本机内存中使用并传给 `fpd` 子进程（通过环境变量，不进入命令行），不会显示在列表、结果或错误信息中。
- 提供商使用 OAuth 登录、没有保存 API key 时，`detect_zcode_model` 会拒绝并提示改用 `detect_model`。
- 每次检测都会真实消耗该提供商的额度；多模型或重试会成倍增加请求，不要未经用户同意批量对所有提供商跑检测。
- 配置目录不是默认的 `~/.zcode/v2` 时，可设置 `LM_DETECTOR_ZCODE_DIR` 指向包含 `provider_config.json` 的目录。

## 第 3 步：解读结果

单模型结果包含：模型名、首选、置信度、判定（`decision`）、证据标签、参考库规模、候选、样本诊断、重试信息、tokenizer（如启用）。多模型返回批量摘要，每个模型一段。

解读规则：

1. 先看**有效样本数**：`3/3` 时置信度才有意义；1–2 个只能当粗略线索。
2. 看**首选与第二名差距**：差距小说明指纹区分度不足，不能下结论。
3. 看**跨轮一致性**：`repeat≥2` 时各轮首选一致才算稳定；来回跳动说明接口可能在做模型路由/负载均衡。
4. 看**判定字段**：正常排名通常给出 `Calibrated ranking`，此时 `evidence.insufficient` 只是提示"置信度是参考库内的闭集概率"，不是样本不足；`decision` 为 `not_model` 或 `unscorable`（结果为空）才表示回答不像语言模型或无法评分，此时不要输出模型名。
5. 候选的概率为空时会显示**排序分**（`score`），它只决定排序，不是校准概率，不能当作置信度引用。
6. `tokenizer` 只作参考：它不参与排名；多个模型共用同一 tokenizer，"tokenizer 一致"不能证明是同一模型。`baseline_drift` 为真时结果可能受影响。
7. 报告应写清楚：渠道、请求的模型名、协议、样本数、重试情况、首选、置信度、备选，以及"闭集排名"的限制。

示例结论措辞：

> 在 3/3 有效样本下，该接口最接近参考库中的 X（置信度 62%），其次为 Y（18%）。这只能说明指纹分布最接近 X，不能证明上游一定使用 X；建议再跑 2 轮并结合计费与响应头确认。

## 可选：tokenizer 探测

`detect_model` / `detect_zcode_model` 传 `tokenizer: true` 会在检测旁路额外发送约 12 个短请求（最多 `maxProbes + 2`），通过 usage 中的 input token 数推断上游 tokenizer 类别，并与请求的模型名比对。

- 只作参考：**不改变排名和置信度**，也不参与打分。
- 多个模型共用同一 tokenizer，因此"tokenizer 相同"不能证明是同一模型。
- 按请求计费的接口会产生额外费用。
- 只想知道 tokenizer 时可单独运行 CLI：`npx lmfpd@latest tokenizer -b ... -k ... -m ... -a cc`。

## 离线分析已保存的回答

用户提供 1–3 段回答文本时，调用 `mcp__lm-detector__analyze_outputs`：

```json
{
  "outputs": ["<回答1>", "<回答2>", "<回答3>"],
  "expectedCount": 300
}
```

- 不联网、不发请求、不需要 key。
- 每段需含 ≥80 个 1–355 的整数；数字之间的字母会切断连续段。
- 3 段有效文本 → 校准置信度；1–2 段 → 部分排名。
- `expectedCount` 填当初要求模型写出的数字个数（upstream 挑战为 292–332，默认 300）；不同回答可改用 `expectedCounts` 数组。
- 支持 `strict`，但纯文本输入无法证明原始回复是否完整，严格模式会保守拒绝。

## 常见失败与处理

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 401 / 403 | key 错误、无权限、额度耗尽 | 换 key；确认渠道支持该模型名 |
| 404 | base URL 或协议不对 | 试 `chatcompletion` / `message` / `gemini`；确认是否应为 `/v1`、`/v1beta` 或完整端点 |
| 400 / 422 | 协议参数不兼容（如 Responses 字段、Gemini thinking 参数） | 换协议；移除不支持的 `effort` / `serviceTier`；必要时 `stream: false` |
| 超时 | 渠道慢、流式卡住 | 提高 `timeoutSeconds`；或 `stream: false`；可保留重试 |
| 有效样本不足 / 数字太少 | 模型拒答、被审查、被截断、返回模板 | 换模型名；提高 `retries`；`strict: false`；检查渠道是否返回错误页 |
| 各轮结果乱跳 | 中转做模型池路由 | 增加轮次；在结论里注明不稳定 |
| 多模型批量只返回部分 | 批量被取消或某模型未开始 | 看 `completed_models` 与 `未返回结果` 提示；减少模型数后重跑 |
| 图片模式结果异常 | 模型不支持图片或参考库为文本采样 | 关闭 `image`；改用文本模式 |
| CLI 无法启动 | 无 Node / npx 被墙 / FPD_BIN 配置错误 | 运行 `check_environment`；设置 `FPD_BIN` 指向本地 `fpd` |
| 找不到 ZCode 提供商 | 配置目录不同或尚未写入 | 先 `list_zcode_models`；用 `LM_DETECTOR_ZCODE_DIR` 指定配置目录 |
| 该提供商无 API key | 使用 OAuth 登录，未保存 key | 改用 `detect_model` 手动提供凭据 |

## 安全与隐私

- API key 只通过参数或环境变量传递；**不要**在最终回答、日志或文件中回显 key。
- 工具已做 key 脱敏；仍建议优先用 `FPD_API_KEY` / `API_KEY` 环境变量。
- 检测会把挑战提示词发送到目标端点；不要对无权测试的第三方接口使用。
- 结果不保存到磁盘（离线分析使用临时文件，用后即删）。

## 高级流程（超出 MCP 工具时改用 CLI）

需要采集参考样本、扩充模型库、使用本地 Codex 登录或自定义 bank 时，直接运行 upstream CLI（Node ≥ 22）：

```bash
# 一次检测并保存完整报告 / 离线重放
npx lmfpd@latest -b https://api.example.com/v1 -m <model> --output result.json
npx lmfpd@latest --input result.json --json

# 多模型顺序扫描 / 查看上游模型列表
npx lmfpd@latest -b https://api.example.com/v1 -m model-a,model-b
npx lmfpd@latest models -b https://api.example.com/v1 -k <key>

# 用本地 Codex 登录采样（不走 HTTP API；Windows 需显式 codex.exe）
npx lmfpd@latest --codex-cli -m model-a -e low

# 参考样本采集 → 入库 → 重新训练
npx lmfpd@latest sample
npx lmfpd@latest enroll ./fpd-runs/<run> --data-dir ./reference-data
npx lmfpd@latest retrain --data-dir ./reference-data

# 自定义 bank 检测
npx lmfpd@latest -b ... -m ... --bank ./reference-data/unified_bank.json
```

密钥建议通过 `API_KEY`、`MODEL`、`BASE_URL` 环境变量传入，避免出现在 shell 历史和进程列表。
完整参数见 `npx lmfpd@latest --help`，文档见 <https://lm.ikale.io/docs/en/cli>。
