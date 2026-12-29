# 共享静态资源（图标等）

[English](README.md)

本目录下的文件会在合入 main 时由发布流水线按原目录结构同步到 OSS/CDN：

```
assets/<plugin-name>/icon.png
  -> https://cdn-zcode.z.ai/zcode/official-plugin/assets/<plugin-name>/icon.png
```

客户端 / 市场条目里直接引用 CDN URL，例如：

```
icon: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/android-emulator/icon.png"
```

约定：

- 每个插件一个子目录，目录名与插件名一致（kebab-case）。
- 图标：`icon.png`，正方形，建议 256×256（或更大的 2 的幂）。
- 支持实色或透明背景；圆角裁切由客户端负责。
- `tests/test_icon_assets.py` 统一检查 PNG 完整性、正方形画布、CDN 引用和来源哈希。
  单个插件测试不再固定尺寸、透明通道或图片哈希；修改已记录资产时同步更新 `icon-sources.json`。
- 资源是**可变的**：同路径提交新内容会原地重新上传并刷新 CDN 缓存
  （浏览器缓存最长 1 小时过期）。
- 从本目录删除文件**不会**删除 OSS 上的对象；确有需要时手动清理。
- 点开头的文件和这两个 README 不会被上传。

## 官方插件图标配置 v1

在 `icon.png` 旁可选添加 [icon.json](zcode-site/icon.json)。内置插件也可使用，无需市场条目。配置只用于展示，不修改安装包版本。

- `bg` 只控制彩色图标容器的底色。填 `"#RRGGBB"` 或同时提供 light、dark 两色。输入框裸图与单色入口不使用底色。尺寸、圆角和留白由客户端控制。
- `svg` 用于单色入口。可写 Lucide 节点数组（见 Sites，默认 24 格、线宽 2、圆端圆角、无填充），也可写 SVG 字符串。两个字段至少填一个，省略的字段使用客户端默认行为。

```json
{
  "bg": "#173451",
  "svg": "<svg viewBox=\"0 0 16 16\" fill=\"currentColor\"><circle cx=\"8\" cy=\"8\" r=\"6\"/></svg>"
}
```

SVG 使用平铺的 path、circle、ellipse、line、rect、polygon、polyline，坐标使用数字。颜色仅限 currentColor 和 none，支持线宽、端点、连接、填充规则。禁止样式、引用、脚本、实体和嵌套元素。每份配置最多 16 KiB、64 个图形。

构建和增量发布共用同一生成器。源 icon.json 不上传，先发布图片，再发布 `assets/icons.v1.json`。示例输出：
```json
{"version":1,"icons":{"example":{"bg":"#173451","svg":{"viewBox":"0 0 16 16","nodes":[["circle",{"cx":"8","cy":"8","r":"6","fill":"currentColor"}]]}}}}
```
索引为完整快照，只匹配官方市场的同名插件。节点使用 React 属性名，未设置的绘制属性沿用 SVG 默认值。删除配置后重新生成索引，最后一项删除后仍发布空表。运行 `python3 -m unittest discover -s tests -p 'test_icon*.py'` 校验。
