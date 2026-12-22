# ProductShot AI — 远程 MCP 服务器与 Agent Skills

[English README](./README.md) · [官网](https://productshotai.app) · [技术支持](https://productshotai.app/email-support/)

> 通过 ProductShot AI 远程 MCP 在不破坏商品轮廓、材质与包装文字的前提下，一键生成纯白底主图、影棚布光图、生活方式场景图、模特展示图与高清放大图。

- **远程 MCP 端点（Streamable HTTP）**：`https://productshotai.app/mcp`
- **鉴权方式**：支持标准 OAuth 2.1 动态客户端注册（连接您的 ProductShot AI 账号即可使用；单次生图或高清放大消耗 10 积分）。
- **交互预览**：兼容支持 MCP Apps 的客户端卡片预览。

## 快速接入

### Claude Code / Cursor / Windsurf / ZCode（`.mcp.json`）

```json
{
  "mcpServers": {
    "productshot-ai": {
      "type": "http",
      "url": "https://productshotai.app/mcp"
    }
  }
}
```

### 安装 Agent Skills（`skills.sh`）

```bash
npx skills add 1sadjlk/productshot-ai-mcp --skill create-product-photos --skill get-started
```

## 工具列表

| 工具名 | 说明 |
|--------|------|
| `get_account_credits` | Check available credits, paid credits, membership tier, and per-photo credit cost. |
| `generate_product_shot` | Generate a white-background, studio-shot, lifestyle-scene, marketplace-main-image, or fashion-model product photo while locking original product shape, logos, and label text. |
| `upscale_product_image` | Create a sharper, higher-resolution version of a submitted product photo while preserving framing and label legibility. |
| `get_product_shot_status` | Poll progress and retrieve the result URL for an in-progress `psjob_` render owned by the connected account. |

## 相关链接

- 官网：https://productshotai.app
- 邮件支持：https://productshotai.app/email-support/（support@productshotai.app）
- 隐私政策：https://productshotai.app/privacy/
- 服务条款：https://productshotai.app/terms/

## 许可证

MIT
