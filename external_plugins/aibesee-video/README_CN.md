# AIBeSee 创意视频工作室（ZCode 插件）

**新用户免费送 20 点！** 首次微信扫码登录自动获赠 20 点体验额度（约可免费体验 20 秒创意视频，以接口实际返回余额为准）。通过 OAuth 2.1（PKCE + DCR）微信扫码连接本人 AIBeSee 账号，覆盖五种 AI 创意变身短视频模式（视频变身、单/多段卡点变身、口播变身、文本变身与服装换装）及素材库、成片交付管理。

## 包含的 6 个技能

- `aibesee-video-plan`：变身方案诊断、五种模式对比、余额与实时报价查询（不建单）。
- `aibesee-video-transform`：视频变身（`video`，主角替换与可选换景/换装）。
- `aibesee-kadian-video`：卡点变身（`kadian`，单卡点与 2–6 段多卡点节奏变装）。
- `aibesee-koubo-text-video`：口播与文本变身（`koubo` / `text`，结合 ≤30 秒授权参考音频）。
- `aibesee-outfit-video`：服装变身（`fuzhuang`，纯换装或叠加换人/换景）。
- `aibesee-asset-delivery`：人物库/视频库管理、抖音/TikTok 链接导入、作品进度与同域成片播放交付。

## 远程 MCP 与授权方式

- 服务地址：`https://jimeng.yunzhi-union.cn/aibesee-open/mcp`（Streamable HTTP，OAuth 2.1 + PKCE，不含任何静态凭据）。
- 授权步骤：在 ZCode「设置 → MCP 服务器 → 插件提供的服务器」找到 `aibesee`，点击「打开授权」完成微信扫码登录并按需勾选权限（`mcp:read` 必选，`mcp:upload`/`mcp:create`/`mcp:manage` 按需），已打开的会话发送 `/reload` 刷新连接。
- 未授权时，6 个技能仍可独立交付策划方案、卡点时间表、口播稿与选图清单。

## 网络访问、副作用与合规声明

- 仅访问 `https://jimeng.yunzhi-union.cn/aibesee-open/mcp` 及同域 AIBeSee 浏览器授权/上传/确认/播放页；本插件不包含 Hook、不写入本机文件、不执行本机安装脚本。
- 授权与只读查询不扣点数；付费生成必须先展示实时报价并经本人在浏览器确认页确认后才扣点提交。
- 严禁上传或使用未经授权的他人肖像与音色。隐私政策：https://jimeng.yunzhi-union.cn/website/privacy-policy.html
- 来源与许可：AIBeSee 官方提供插件正文与品牌图标，不含第三方受版权限制素材。
