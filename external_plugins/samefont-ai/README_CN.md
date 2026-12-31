# SameFont AI — 远程 MCP 服务器与 Agent Skills

[English README](./README.md) · [官网首页](https://samefontai.com/zh) · [定价与积分](https://samefontai.com/zh/pricing) · [邮件支持](https://samefontai.com/support)

> SameFont AI（https://samefontai.com）官方远程 MCP 与 Agent Skills 仓库。无需 TTF/OTF 字体文件或 PSD/Figma 源文件，即可在浏览器中在线修改 PNG、JPG/JPEG 与 WebP 图片中的文字并匹配原字体：通过 50+ 语种 OCR 点选编辑与手动 Box-Select 框选、像素采样字体匹配及 Pixel-Lock 合成技术，保持未编辑人脸、图标与背景清晰锐利，支持导出 PNG、JPG、WebP 或左右对比 Before/After Proof Card。标准 AI 改字或擦除每次消耗 10 积分（Google 新登录账号赠送 10 免费试用积分），浏览器本地文字模糊/打码（/blur-text-in-image）支持免登录、零上传且 0 积分使用。免鉴权只读 Streamable HTTP 端点（https://samefontai.com/mcp）提供 4 个工具（plan_image_text_edit、list_samefont_workflows、estimate_edit_credits、check_edit_compliance），并严格禁止修改护照、身份证件、驾照、学历证书、银行流水、税务记录或付款凭证。

- **远程 MCP 端点（Streamable HTTP）**：`https://samefontai.com/mcp`
- **官方 MCP Registry 命名空间**：`com.samefontai/samefont-ai`
- **鉴权说明**：免登录、免密钥的公开只读规划与合规检索端点。

## 核心工作台入口

- [edit text in image with same font](https://samefontai.com/)（[中文首页](https://samefontai.com/zh)）— 无需 TTF/OTF 字体文件或 PSD 图层，在线按原字体修改 PNG/JPG/WebP 图片文字。
- [edit text in screenshot](https://samefontai.com/edit-text-in-screenshot)（[修改截图文字](https://samefontai.com/zh/edit-text-in-screenshot)）— 修改界面截图数字与文案，Pixel-Lock 保持图标与周边文字清晰锐利。
- [edit text in jpg](https://samefontai.com/edit-text-in-jpg)（[修改 JPG 图片文字](https://samefontai.com/zh/edit-text-in-jpg)）— 匹配压缩颗粒与渐变背景，支持 PNG/JPG/WebP 或左右对比图导出。
- [blur text in image](https://samefontai.com/blur-text-in-image)（[本地模糊图片文字](https://samefontai.com/zh/blur-text-in-image)）— 100% 浏览器本地 Canvas 模糊/马赛克打码，零上传、免登录、0 积分。

## 快速接入（`.mcp.json`）

```json
{
  "mcpServers": {
    "samefont-ai": {
      "type": "http",
      "url": "https://samefontai.com/mcp"
    }
  }
}
```

## 安装 Agent Skills

```bash
npx skills add windycylind/samefont-ai-mcp --skill image-text-edit-planner --skill get-started
```

## 开源协议

MIT
