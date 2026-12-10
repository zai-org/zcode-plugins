# 生成与幂等

支持真实生成。先按 [通用规则](rules.md) 的“目的优先”和 [输入校验与纠错](validation.md) 核对成片目的、出片方式和输入；只有当前任务明确要求生成视频成片，且本模式素材、创作要求、档位与价格/预算范围齐备时提交；“生成视频提示词”“帮我写分镜”“看看效果”“给套技能”“试连通”“先写方案”本身不能替代具体创建指令，同时明确要求据此出片时按完整语义判断。已有明确授权就继续执行，不重复审批；用户取消或改为策划时停止后续写操作。

先调用 get_creation_options(mode=所选模式) 核对当前可用档位与实际算力价格（mode=swap 时一并传 sourceVideoUrl），并可调用 get_account_balance 一并展示剩余算力。价格变化超出用户预算、档位不可用或 hasEnoughPoints=false 时停止提交并给出可选方案，不自行升级、充值或换账号。未知余额不能当余额充足。

本地商品图直接调用 upload_image(fileName, mimeType, imageBase64)，接收 {url} 后将实际地址放进 productImageUrls（ai/custom 为 1–9 张，swap 最多 1 张）；已有 HTTPS 商品图优先通过 upload_images(purpose=product) 登记。已上传的图片直接复用，不重复上传；场景、人物只使用已有的真实 ID，通用上传本身不创建它们。

只有本次编导可执行 create_smart_video。调用 create_smart_video 必填：mode、description、publicSlotId、idempotencyKey；ai/custom 另必填 productImageUrls（1–9）；swap 按 [元素替换](swap.md) 必填 sourceVideoUrl、materialConsentConfirmed=true、至少一项替换元素（productImageUrls+sameCategory / roleIpId / sceneId）及分段档位 confirmedPointsMax，画幅固定 9:16；native 的 0–9 张图片及视频/音频按 [全能参考](native.md) 核对；aspectRatio 只取实际支持的 9:16 或 16:9，可选 sceneId、roleIpId。时长通过 publicSlotId 选择，清晰度按已核实的档位能力确定（见 [统一选档规则](options.md)），不能把“1080p”等规格写进 description 冒充已匹配，也不能添加 duration、model、price、quality、resolution 等不存在的参数。创作方案由内部流程完成，不能虚构“预览接口”或要求逐张分镜确认。

description 按 [原文透传规则](prompt-integrity.md) 逐字使用用户直接提交的最终稿，或按其明确追加、替换、删除指令机械组合并经其核对确认的完整稿；助手写的方案、脚本、确认卡摘要和推荐案例都不能填入。调用前完成该文件的“提交前检查”，任一项不成立就暂停提交。

**用户侧回执保持清爽**：
- 提交成功拿到 taskId 后，用简洁白话告知任务已提交和当前实际状态，只在回复末尾附一行 `任务编号：<taskId>`，不要把大段英文参数名或 JSON 回执铺在对话正文里。随后按 [自动查询与交付](delivery.md) 从收到 taskId 起累计最多跟进 10 分钟，第 3 分钟首查，之后至少间隔 30 秒真实等待并查询原任务，直到取得可交付的成片、明确终态或符合停止条件；不能以“稍后回复查进度”作为正常提交后的终点。无法持续执行时明确说明自动查询未启动或已暂停。仅在服务提供可信预估时转述预计耗时，不写固定完成时间。
- 内部仍须严格遵守幂等规则：提交超时或连接断开且未拿到 taskId 时，使用完全相同参数和原 idempotencyKey 重放（自动重放最多两次）；仍不明确则停止自动提交，向用户说明“提交状态待确认，请先到 Aifroi 网站核对是否已生成任务，避免重复扣点”，切勿换新幂等键或改参数重提。用户改素材/改创意需要独立新任务授权与新键。

已有 taskId 后，查询异常、签名链接过期、对象存储 HTTP 403、下载到 XML/HTML/JSON 或文件类型不符都不触发创建重放；只用 get_smart_video_task 查询原任务刷新链接，最多刷新重试下载一次。只有任务明确返回 status=failed 才称任务失败，即使任务失败也不能自动补单。

OAuth 上传要求 mcp:upload，创建要求 mcp:create，基础查询要求 mcp:read。遇到 insufficient_scope 时保留原素材与原幂等键，按 [连接与权限](oauth.md) 友好引导用户亲自授权；授权完成后用原参数和原幂等键继续。HTTP 成功或拿到 taskId 都不代表成片成功。

本技能不负责退款、余额修复、批量生成、自动补单或跨环境重试。任务失败也不能擅自再开新付费任务。
