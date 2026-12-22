# 元素替换

mode=swap，保留原视频的镜头与节奏，将其中的商品、人物或场景替换为新素材，画幅固定 9:16 竖屏（不要传 16:9）。

先核对用户确实希望保留原片镜头与节奏、替换指定元素（见 [通用规则](rules.md) 的“目的优先”）；只发了视频不自动进入本模式。用户明确选择本模式但缺少素材时，保留其选择，指出实际缺项，不静默改走爆款智作或全能参考。例如用户只发了新背包图，可提示：“新背包图已收到。换品还需要 1 条原视频，并说明替换什么、保留什么。可以这样说：‘保留这条原视频的镜头和节奏，把其中的背包换成已发的新背包，人物和场景不变。’换商品需要原片商品与新商品属于同品类。”已收到的素材和已明确的要求不重复索要。

## 顺滑引导（先收齐素材，再一次确认）

- **用户只说“我想做元素替换”但还没发素材**：用一句话说明怎么发最省事——“请发我 **1 条原视频**，再告诉我你想换什么：换商品就发 **1 张同品类的新商品图**，换人物或场景就告诉我，我帮你从素材库里挑（画幅固定为 9:16 竖屏）。”
- **原视频（必填）**：收到原视频后先通过 upload_media(mediaType=video, purpose=swap-source, ...) 上传并登记到当前账号（仅支持视频，最大 200MiB），把返回的 url 传给 sourceVideoUrl。不能直接传第三方公网地址，也不能复用全能参考上传的视频。
- **要替换的元素（三项至少选一项）**：
  - **换商品**：productImageUrls 最多 1 张当前账号已上传的商品图，同时必须传 sameCategory（布尔值）。仅支持**同品类**商品替换；若用户要跨品类替换或服务返回 REPLICA_SWAP_CROSS_CATEGORY，用白话说明“元素替换目前只支持同品类商品（比如瓶装水换瓶装水），不同品类建议用爆款智作或全能参考来制作”，不强行提交。
  - **换人物**：传当前账号已有的人物 ID（roleIpId，静默调用 list_reference_assets(kind=person) 供用户挑选）。
  - **换场景**：传当前账号已有的场景 ID（sceneId，静默调用 list_reference_assets(kind=scene) 供用户挑选）。

## 合并一轮报价与授权确认

1. 收到原视频并上传后，先静默调用 get_creation_options(mode=swap, sourceVideoUrl=原片url) 和 get_account_balance，算出针对这条原片的准确点数（分段档位按原片秒数计价）。未传 sourceVideoUrl 时仅作参考，不能作为分段档位最终报价。
2. **把报价、同品类、素材授权合并成一次确认**，不要拆成多轮反问。在一张简明确认卡里向用户展示：
   - 原视频已就绪 + 准备替换的元素（新商品/人物/场景）+ 画幅固定 9:16
   - 推荐档位与本条原片准确算力报价 + 当前账号剩余算力
   - 明确请用户一并确认：①（换商品时）新商品与原视频商品属于**同品类**；② 已获得原视频和人物素材的**合法使用授权**
   - 收口引导：“确认以上两项且报价没问题，直接回复 **‘确认授权并生成’** 我就立刻开始制作。”
3. **严格底线**：只有用户明确同意授权后才可设 materialConsentConfirmed=true，不得默认开启或替用户确认。

## 提交与进度跟进

1. 调用 create_smart_video(mode=swap, ...) 必填：description（按 [原文透传规则](prompt-integrity.md) 使用用户本人写的替换要求原文或其确认的组合稿，助手不代写替换说明）、publicSlotId、sourceVideoUrl、idempotencyKey、materialConsentConfirmed=true，以及至少一项替换元素（productImageUrls+sameCategory、roleIpId 或 sceneId）。
2. 分段档位必须把 get_creation_options(mode=swap, sourceVideoUrl=...) 返回的 pointsCostMax（无则取 pointsCost）原样传为 confirmedPointsMax。若提交返回 409 REPLICA_SWAP_QUOTE_CHANGED，向用户展示最新算力报价，等用户确认后再用新报价提交。
3. 拿到 taskId 后按 [自动查询与交付](delivery.md) 从收到 taskId 起累计最多跟进 10 分钟，第 3 分钟首查，之后至少间隔 30 秒，用 get_smart_video_task 跟进。元素替换正式生成前会先做原片分析与审核，返回 preparing 及 preparationStage 时用白话告知当前阶段（如“正在分析原视频镜头”），正常等待即可；若审核未通过返回 REPLICA_SWAP_MODERATION_FAILED，如实转达服务端原因，不自动重试或换素材代提。
