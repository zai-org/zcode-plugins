# 输入与页面配方

所有页面共用已选母版的字体、色彩与安全边距。输入约定如下，图片数只计算实际可用且与内容相关的素材。

```json
{"pages":[
  {"id":"making","relation":"sequence","item_count":3,"image_count":3},
  {"id":"views","relation":"comparison","item_count":2,"image_count":2},
  {"id":"result","relation":"trend","item_count":4,"verified_numbers":true}
]}
```

| relation | 可选构图 | 写入与排版 |
|---|---|---|
| cover | 封面 | 按母版填写标题与副标题，用现有品牌资产。 |
| sequence | 配图步骤、文字步骤 | 逐步对应图、动作和一句说明，单张图不足以代表全部步骤时使用文字步骤。 |
| comparison | 双视角、对照栏 | 两图同尺度、同朝向基准；其他情况按同一属性对齐并列。内容超容量时拆分完整比较项。 |
| showcase | 局部动图、主图与说明、文字主张 | 有动图且确实表现变化时填 motion_asset=true。按素材比例预留运动范围；标题独立于媒体。 |
| palette | 带标签的连续色带 | 填 colors_verified=true，色值来自材料。深色块用浅字、浅色块用深字。 |
| trend / measures | 折线 / 条形加结论 | 填 verified_numbers=true 并核验单位和口径。先使用编辑器支持的图表；数据缺失时用材料可支持的文字。 |
| detail | 局部标注、文字主张 | 标注尽量贴近结构；可编辑标签与引线归入对应单元。 |
| summary | 结论与支撑项 | 结论优先，说明只保留支撑该结论的内容。 |

item_count 按应当完整保留的单元计算；趋势页的容量还须核对真实轴标签、单位和图例。脚本只负责推荐页型，Agent 继续按真实素材和用户给定的母版完成布局。
