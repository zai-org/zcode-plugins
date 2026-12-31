---
name: wallfacer
description: Blue-team white-box security onboarding, Kill Chain reverse deduction, isolated verification, and proof-of-closure using Cyber Wallfacer CLI and stdio MCP server.
---

# Cyber Wallfacer (面壁者) — Blue-Team Agent Playbook

Start the zero-dependency stdio JSON-RPC 2.0 MCP server confined to your workspace root:

```bash
wallfacer mcp --allow-root /path/to/workspace
```

## Graceful Degradation (Zero External Scanners Required)

If `semgrep`, `trivy`, Docker, or cloud/WAF/EDR snapshots are absent on the host, **do not stall on missing-tool errors**:
- Run `wallfacer onboard <repo>` directly for a zero-dependency, no-Docker first-screen report.
- Or call `wallfacer_workspace(action="init", directory="<repo>", disabled_layers=["waf", "edr", "host", "cloud"])` to record absent planes explicitly and proceed immediately on the `code` layer.
- Only `code` is required; treat missing optional planes as coverage gaps rather than hard blockers.

## Non-Negotiable Safety Guardrails

1. **Never attack production directly.** Collectors are read-only; active probes run strictly inside isolated sandboxes (`local_rule`, `twin`, or authorized staging/lab `live` targets).
2. **Evidence-backed verdicts only.** Every finding, link, refutation, or chain closure MUST pass mechanical verification (`LayeredAnchor` or `HttpReceipt` + benign control check). Unanchored writes are rejected with structured `{rejected: true, error_type, reason}`.
3. **Never ask for plaintext secrets in chat.** Use `UPPER_SNAKE_CASE` env var names (`secret_env_keys`, `auth_headers_env`, `${ENV_VAR}` placeholders in `auth_profiles`), generate `.env.local.example`, and instruct the user to fill `.env.local` (`chmod 600`) locally.

## Server-Driven `_state` Envelope (Follow This, Not Memorized Steps)

Every call to the 10 canonical MCP tools returns a compact `_state` object (~40–60 tokens):

```json
{
  "pending_review_count": 4,
  "top_frontier_chain": "proj:sqli:orders",
  "epistemic_status": "effective",
  "missing_for_closure": ["verified_poc_receipt", "benign_control_pass"],
  "next_tool": "wallfacer_sandbox_http"
}
```

Treat `_state` as the authoritative workflow cursor—even after context compaction or when other MCP servers are active:
- Resolve `pending_review_count > 0` before stopping (verify via `wallfacer_verify_anchor`, then confirm/refute via `wallfacer_graph_write`).
- Follow `next_tool` and satisfy every entry in `missing_for_closure` before reporting closure.
- Only treat `epistemic_status: "verified"` with `missing_for_closure: []` as closed proof.

## Exposed MCP Tools (10 Orthogonal Primitives)

- `wallfacer_workspace(action=...)` — `discover` | `init` | `configure_source` (pass `source_action`) | `readiness` | `status`.
- `wallfacer_orient(view=...)` — `review_queue` | `gaps` | `coverage`.
- `wallfacer_graph_query(view=...)` — `context` | `layer_signals` | `exposure_corridors` | `unconsumed_signals` | `priority_frontier`.
- `wallfacer_verify_anchor` — mechanically verify a `LayeredAnchor` (`code_quote` | `config_quote` | `cloud_receipt` | `runtime_window`) without mutating the graph.
- `wallfacer_graph_write(action=...)` — `assert_finding` | `assert_link` | `refute_item` | `record_stateful_finding` | `anchor_observation` | `refute_observation`.
- `wallfacer_run_pipeline` — sync, align, deduce (incl. `assume_breach_node_id`, `include_crown_jewels`, `include_cves`), rank Choke Points, resume incrementally, and optionally verify.
- `wallfacer_plan_choke_points` — rank single-point mitigations by least-resistance frontier risk reduction.
- `wallfacer_sandbox_http(action=...)` — `request` | `diff` | `reset` inside the isolated stateful HTTP sandbox with content-addressed receipts.
- `wallfacer_sandbox_probe(action=...)` — `verify_gate` | `verify_cve_runtime` | `submit` | `poll` | `cancel`.
- `wallfacer_closure(action=...)` — `brief` | `close_chain` | `replay_stateful`.

## Key Operational Notes

- **Optional defense planes**: Only `code` is required; pass unused planes (`waf`, `edr`, `host`, `cloud`) in `disabled_layers`.
- **Pipeline depth**: Default `verify=true` uses zero LLM tokens; add `use_llm=true` (targeted recon) or `audit_code=true` (deep semantic audit) only when needed.
- **Benign controls & HTTP 200 authz traps**: Always pair live probes with a benign `control` request and verify RBAC/IDOR outcomes with body markers, not HTTP status codes alone.
- **Manifest & proxy hygiene**: Keep only the active proxy config under `sources/waf/proxy/`; editing an anchored file automatically reverts its review status to `unreviewed`.
- **No-MCP CLI fallback**: Clients without MCP enabled (such as native `pi` or shell-only agents) can run the full workflow directly via bash using `wallfacer onboard .`, `wallfacer run --workspace <workspace-dir> --verify --close`, and `wallfacer gate --workspace <workspace-dir>`.
- **Long-task timeout guardrail**: Clients with 60s–150s default MCP tool timeouts (such as `zcode` and `kimi`) should prefer single-step tools (`wallfacer_orient`, `wallfacer_graph_query`, `wallfacer_verify_anchor`, `wallfacer_sandbox_probe(action="submit"/"poll")`) or configure the MCP server `timeout` to `>= 180000` ms before invoking `wallfacer_run_pipeline`.

## Equivalent CLI Quick Reference

```bash
wallfacer discover <target-dir> --dry-run --json
wallfacer skill install --target agy
wallfacer gaps --workspace <workspace-dir> --json
wallfacer source check --workspace <workspace-dir>
wallfacer run --workspace <workspace-dir> --verify --close --save-run --format markdown
```

<!-- wallfacer-contract: {
  "name": "wallfacer_blue_team_skill",
  "covers_vuln_types": [
    "SQLi",
    "CMD_INJECTION",
    "CODE_EXEC",
    "SSRF",
    "PATH_TRAVERSAL",
    "XSS",
    "SSTI",
    "XXE",
    "DESERIALIZATION",
    "OPEN_REDIRECT",
    "IDOR",
    "AUTH_BYPASS"
  ],
  "touches_gates": [
    "objective_impact",
    "lateral_movement",
    "edr_evasion",
    "persistence",
    "privilege_escalation",
    "initial_access",
    "waf_bypass",
    "perimeter_exposure"
  ],
  "verification_ceiling": "live",
  "mcp_tools": [
    "wallfacer_workspace",
    "wallfacer_orient",
    "wallfacer_graph_query",
    "wallfacer_verify_anchor",
    "wallfacer_graph_write",
    "wallfacer_run_pipeline",
    "wallfacer_plan_choke_points",
    "wallfacer_sandbox_http",
    "wallfacer_sandbox_probe",
    "wallfacer_closure"
  ],
  "non_destructive_only": true
} -->
