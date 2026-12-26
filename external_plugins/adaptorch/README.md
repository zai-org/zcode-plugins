# AdaptOrch for ZCode

Hosted review records and run evidence for AI coding agent changes through the AdaptOrch MCP service.

## Setup

Free MCP access requires an AdaptOrch API key issued after signup at https://adaptorch.com. Set it as the `ADAPTORCH_API_KEY` environment variable before starting ZCode; the plugin sends it as a bearer token to the hosted endpoint.

## What it does

- Start an AdaptOrch run from an explicit request and follow its status.
- Retrieve run artifacts and evidence for review.
- Cancel a run, and check plan and usage.

## Network and privacy

Network: https://adaptorch.com/mcp only. No local code execution, hooks, or file writes. Privacy: https://adaptorch.com/privacy.

## License

Proprietary, Copyright (c) 2026 ClassicMate. See [LICENSE](./LICENSE). The plugin is free to install; hosted runs may consume plan quota.
