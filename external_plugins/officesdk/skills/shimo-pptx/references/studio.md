# 命令和输入格式

Python 3.10+。规划只用标准库，生成和修订依赖 [requirements.txt](../scripts/requirements.txt)，PDF 提取与独立预览另用 PyMuPDF，预览还需 LibreOffice。读取现有运行时，缺项先说明并选择宿主可用路径。本地生成无需外部服务或模型密钥。以下以 S 表示当前 Skill 绝对目录，输入输出放在任务工作目录中。

```sh
python3 "$S/scripts/studio.py" intake 材料.docx > source.json
python3 "$S/scripts/studio.py" plan brief.json > planned.json
python3 "$S/scripts/studio.py" build brief.json deck.pptx
python3 "$S/scripts/studio.py" check deck.pptx
python3 "$S/scripts/studio.py" preview deck.pptx review
```

intake 支持可提取文字的 PDF、DOCX、PPTX、XLSX、TXT、CSV 和 Markdown。只读文案和表格缓存值，公式缺缓存时为空。Agent 负责分析资料并编写 brief。计划输出可审查的逐页对象、分组、样式、来源和字号修正。build 的输入始终用 brief。写入全新文件，旁边生成 `deck.state.json`，两者配套保存，状态文件包含输入资料。

## 最小示例

```json
{
 "audience":"门店主管","objective":"确认每周备货量","mode":"balanced",
 "label":"门店周报",
 "data":{"units":{"source":"演示用模拟数据","unit":"件","ordered":true,
   "categories":["第一周","第二周","第三周"],"series":[{"name":"出货","values":[40,45,52]}]}},
 "sections":[
  {"id":"main","title":"第三周出货 {{units.latest}} 件","dataset":"units",
   "value":"{{units.sum}}","insight":"三周累计出货量","notes":"核对下周可用库存。"},
  {"id":"facts","title":"逐周出货量","relation":"table","dataset":"units","labelColumn":"周次"},
  {"id":"steps","title":"交班前确认两件事","relation":"sequence","animate":true,
   "items":[{"id":"stock","title":"清点库存","body":"确认可用量。"},{"id":"order","title":"确认补货","body":"对照订单安排补货。"}]}
 ]
}
```

- `id` 用英文字母起始，允许数字、下划线和短横线，共不超过 48 字符。条目 ID 全稿唯一。可设置 `count` 校验确切总页数。超容量时按完整单元分页，`keepWithNext:true` 的条目与下一条同页。单一超长内容需要 Agent 拆分后再计划。
- 主题 `theme` 可覆盖 `ink, accent, paper, muted, pop, soft` 六位十六进制色值和 `font` 字体名。样式包固定模板用 host 流程。自由排版读取所选包的 style.json，映射到主题，逐一核对。文字颜色可用主题名或自定义 RRGGBB。
- 每一节至少需要 id 和 title。常用可选字段包括 label、body、source、notes、transition（fade / wipe / push）。不指定 relation 时，优先识别 objects、rows、image、dataset、items。不同类型应各自成节。无法直接表达的多区构图选 custom。
- `cover / closing` 为大标题和可选图片。 `statement` 为一段主张。 `photo` 需 image，可选 insight 和 anchor（center / top / bottom / left / right）。图片用相对 brief 的路径或授权的绝对路径。
- `sequence / comparison / metrics / list` 使用 items，每项可填 id、title、body、tag。metrics 另填 value。animate 为 true 时从第二组起逐次揭示。纯阅读稿优先静态。
- `chart` 需 dataset，可选 chart 为 column、bar、area、line、pie 或 donut。指定 trend 默认折线，composition 默认环形。可配一组 value 和 insight。数据每个系列有同样的分类和长度，拒绝非有限数、缺来源、负值饼图和不受支持的图类。八系列可走文件生成，仍需核对图例和投影可读性。瀑布图不伪装为普通柱图。
- `table` 用 dataset 或含表头的二维 rows。每页最多 8 行数据，续页重复表头。表过宽按共同键拆列。无数据来源时不可把演示值当事实。
- `custom` 的 objects 决定全部可见内容，标题也要作为对象提供。普通页可以追加 objects。使用 960×540 逻辑坐标，box 是左、上、宽、高。可用元素写法如下。

```json
[
 {"kind":"text","id":"title","box":[48,42,850,80],"size":36,"bold":true,"runs":[{"text":"新增 "},{"text":"{{units.latest}}","color":"accent"}]},
 {"kind":"path","id":"arc","box":[48,170,480,200],"fill":"ink","gradient":["ink","accent"],"commands":[["M",0,200],["C",80,0,400,0,480,200],["Z"]]},
 {"kind":"rect","id":"band","box":[48,390,480,3],"fill":"accent","group":"legend"},
 {"kind":"text","id":"caption","box":[48,400,480,42],"text":"模拟样例","size":16,"group":"legend"}
]
```

text 可用 text 或 runs。align 为 left / center / right，valign 为 top / middle / bottom。rect、ellipse、path 使用 fill，可带两个色标的 gradient 和方向 angle。路径命令为局部绝对坐标 M、L、Q、C、Z。image 用 path、anchor，可用 gif 指向本地动态文件替换静帧。相同 group 的对象需连续排列。节上的 clicks 例如 `[[{"target":"legend","effect":"fly-up","duration_ms":550}]]`，目标是本页组或对象 ID。同一内层数组为同次点击，支持 delay_ms、fade、fly-up。已有稿的手工编排见 [时间线](motion.md)。

## 实时写入

```sh
python3 "$S/scripts/studio.py" live brief.json current-read.json ops.json
python3 "$S/scripts/studio.py" bind ops.json saved-read.json > ids.json
```

普通实时稿在 brief 顶层设置 `target: "live"`，让封面采用矩形色带、列表按独立元素写入；需要物理组合时用文件流程。事先按计划建立相同数量的空白页。current-read 使用 OfficeSDK 返回的 summary，需 slideSize、slides、真实 id、shapes。逐批将 batches 中的 ops 和 completedSlideIds 加上当前 viewId 及宿主需要的 readToken 交给编辑工具。成功后保存，重开再读，用 bind 以页 ID、位置和文字核对对象。重复匹配、人工移动或分页变化后重新绑定，不沿用旧 ID。实时入口支持基础文本、矩形、椭圆和已裁切配图，布局按画布缩放。完整点击组、备注、图表等使用文件路径。不要将一个失败的批次部分提交。

## 数据更新

```sh
python3 "$S/scripts/studio.py" edit deck.pptx deck.state.json patch.json revised.pptx
```

patch 示例 `{"values":{"units":{"出货":{"第三周":56}}}}`。定点改字示例 `{"text":{"main.title":{"from":"第三周出货 52 件","to":"已确认第三周出货量"}}}`。用 `check` 与状态文件确认对象；同一批不要对同一标题同时改数据和强制改字。全部操作只写新副本。

在标题、说明、条目、表格、讲稿和分段文字中使用 `{{数据ID.字段.系列下标}}`。末段可省略，默认第 0 系列。字段可为从 0 起的分类下标、first、latest、sum、delta、growth（首末变化百分比，含符号）、winner（并列最高分类）、mean、min、max、unit。更新目前针对既有分类中的数值。新增系列、删列或重排先重新规划。数据源与工作簿、图表缓存或表格冲突时停止核对。protected 表示保留了手改项，reviewClaims 中的文字必须逐项复核，尤其是没有绑定的判断。修订后改用新状态文件。

## 提炼母版和验收

```sh
python3 "$S/scripts/studio.py" extract source.pptx master.pptx
python3 "$S/scripts/studio.py" build brief.json new.pptx --master master.pptx
```

提取 16:9 原生母版、主题、版式和占位符信息。新稿选择占位符最少的版式承载自由布局，源稿中只存在于普通页面的装饰不属于母版。沿用指定模板槽位时按 [已有模板](host.md) 填充。模板供内部复用，交给他人前另查隐藏字段、母版文字、标志和媒体。

check 核对包关系、对象 ID、动画目标、页面边界和部分文字框交叉；preview 以 LibreOffice 渲染 PDF 和逐页 PNG。字体不全先解决缺字。macOS 的无头渲染器可通过 PPT_FONT_DIR 指定额外字体目录，已经设置 FONTCONFIG_FILE 时沿用该文件。自动检查无法判断图意、文字是否真实、段落语义、图表内部碰撞或真实放映效果，需查看最终渲染及目标客户端。
