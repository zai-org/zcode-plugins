# Cyber Wallfacer Plugin for ZCode

Blue-team-first, white-box AI security agent for reverse attack-chain deduction, multi-layer verification, and proof-of-closure.

## Dependencies

- Python 3.10+
- Zero-dependency package installation:

```bash
pip install cyber-wallfacer
```

Optional tools (`semgrep`, `trivy`, Docker, cloud/WAF/EDR exports) are not required; missing planes degrade gracefully via `disabled_layers`.

## Components

- **MCP Server (`.mcp.json`)**: Runs `wallfacer mcp --allow-root .` over `stdio` with `timeoutMs: 180000` (3 minutes) to accommodate full pipeline runs safely. Exposes 10 orthogonal tools covering workspace onboarding, graph queries, `LayeredAnchor` verification, reverse deduction, Choke Point planning, isolated sandbox probing, and proof-of-closure.
- **Skills (`skills/`)**:
  - `wallfacer`: White-box blue-team playbook (with `_state` cursor workflow, CLI fallback, and timeout guidance).
  - `wallfacer-collect`: Read-only artifact export and open-standard ingestion guide.

## Network, Permissions & Side Effects

- **Offline by default**: Local onboarding, static alignment, and `local_rule` deduction perform **no outbound network access**.
- **Read-only local access**: Confined strictly to `--allow-root .`. Collectors never modify target source code or attack production endpoints.
- **No plaintext credentials**: Zero API keys or tokens are stored in this plugin. Live staging sandboxes or optional BYOK LLM calls read environment variable names only.
- **Side effects**: When explicitly initialized, writes workspace metadata/audit artifacts only inside the authorized workspace directory.

## Links

- Repository: https://github.com/kentzjh-cmd/cyber-wallfacer
- License: MIT
