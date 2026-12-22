# AIBeSee Video Studio (ZCode Plugin)

**Get 20 free welcome points on sign-up!** New users automatically receive 20 trial points on their first WeChat QR login (actual balance is returned live by the API). Connect your AIBeSee account via OAuth 2.1 (PKCE + DCR) to plan and generate AI creative short videos across five modes: video transformation, single/multi-stage beat-sync, talking-head, text-to-video, and outfit swap.

## Bundled Skills

- `aibesee-video-plan`: Mode comparison, material checks, balance and live quotes without creating tasks.
- `aibesee-video-transform`: Protagonist and scene video transformation (`video`).
- `aibesee-kadian-video`: Single-cut and 2-to-6-stage beat-sync reveals (`kadian`).
- `aibesee-koubo-text-video`: Talking-head (`koubo`) and 1-to-1200-char text-driven (`text`) videos.
- `aibesee-outfit-video`: Outfit-only or combined outfit/person/scene videos (`fuzhuang`).
- `aibesee-asset-delivery`: Person/video library management, video link import, work history, and playback delivery.

## Remote MCP & Authorization

- Endpoint: `https://jimeng.yunzhi-union.cn/aibesee-open/mcp` (Streamable HTTP, OAuth 2.1 + PKCE, no embedded credentials).
- Open **Settings -> MCP Servers -> Plugin-provided servers**, select `aibesee`, click **Open authorization**, complete WeChat QR login and choose scopes (`mcp:read`, optional `mcp:upload`, `mcp:create`, `mcp:manage`), then run `/reload` in active sessions.
- All six skills work standalone for planning, timelines, and scripts even before authorizing.

## Side Effects, Network & Compliance

- Network calls go only to `https://jimeng.yunzhi-union.cn/aibesee-open/mcp` and AIBeSee browser pages under `https://jimeng.yunzhi-union.cn/`.
- Authorizing and read-only queries consume no points. Paid video generation requires live quote preview plus explicit user confirmation in the AIBeSee browser confirmation page.
- No local shell scripts or hooks are executed by this plugin. Users must only upload materials with valid portrait and voice rights.
- Privacy policy: https://jimeng.yunzhi-union.cn/website/privacy-policy.html
- License & attribution: First-party AIBeSee plugin and brand artwork; no third-party assets bundled.
