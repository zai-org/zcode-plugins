---
name: wallfacer-collect
description: Generate read-only, open-standard security artifacts (SARIF 2.1.0, CycloneDX 1.5+, OCSF 2002/2003, evaluated IaC IR, Gateway & Policy IR) for Cyber Wallfacer ingestion with zero vendor lock-in.
---

# Cyber Wallfacer Open-Standards Collection Playbook

Use this playbook to collect **read-only, open-standard** snapshots from native OSS scanners and cloud/Kubernetes tooling into a Cyber Wallfacer workspace (`wallfacer.yaml`). All commands operate offline or read-only against local source trees, exported states, or rendered manifests.

> **Graceful Degradation (Zero External Scanners Required)**: If `semgrep`, `trivy`, `syft`, `prowler`, `terraform`, `helm`, or cloud/WAF/EDR snapshots are missing on the host, **do not stall on missing-tool errors**. Skip unavailable scanners, add absent planes (`waf`, `edr`, `host`, `cloud`) to `disabled_layers` in `wallfacer.yaml`, or run `wallfacer onboard <repo>` directly for zero-dependency analysis on the `code` layer alone.

## 1. SARIF 2.1.0 (`layer: code`, `provider: sarif`)

```bash
# Semgrep (local rules or registry config; run from inside ./app so URIs stay repo-relative)
(cd ./app && semgrep scan --config "$OLDPWD/dev/sast/lab.rules.yaml" --sarif --output "$OLDPWD/sources/sarif/semgrep.sarif" .)

# Trivy filesystem SARIF
trivy fs --offline-scan --format sarif --output sources/sarif/trivy.sarif ./app
```

> **Note**: Cyber Wallfacer clusters findings by `(file, rule_id)` while preserving `lines[]` and `occurrence_count`, strips `file://` / `../` traversal segments, and flags `/templates/` / `/fixtures/` / `/examples/` paths as template noise.

## 2. CycloneDX 1.5+ SBOM & VEX (`layer: host`, `provider: cyclonedx`)

```bash
# IMPORTANT: Trivy disables vulnerability scanning under --format cyclonedx
# unless --scanners vuln is passed explicitly.
trivy fs --scanners vuln --format cyclonedx --output sources/cyclonedx/sbom.cdx.json ./app

# Syft SBOM alternative (inventory only; pair with Grype/VEX if needed)
syft ./app -o cyclonedx-json=sources/cyclonedx/syft.cdx.json
```

> **Anti-hallucination rule**: Upstream `vulnerabilities[].analysis.state = "not_affected"` is stored as advisory `upstream_vex_status` only and never suppresses local code reachability verification.

## 3. OCSF 2002 / 2003 (`layer: host | cloud | edr`, `provider: ocsf`)

```bash
# Prowler read-only AWS compliance export (OCSF JSON array / NDJSON)
prowler aws -M json-ocsf -o sources/ocsf/
```

- Supports both JSON arrays (`.json`) and streaming NDJSON (`.ndjson` / `.jsonl`).
- Ingests `class_uid: 2002` (Vulnerability Finding) and `2003` (Compliance Finding); unrelated OCSF classes are skipped silently.
- Prowler `status_code` (`PASS` / `FAIL` / `MANUAL`) normalizes cleanly to `passed` / `failed` / `unknown`.

## 4. Evaluated IaC IR (`layer: cloud`, `provider: iac_ir`)

```bash
# Terraform evaluated JSON (no HCL evaluation inside Wallfacer)
terraform init -backend=false
terraform show -json > sources/iac_ir/terraform-show.json

# Rendered Kubernetes manifests (Helm / Kustomize multi-doc YAML)
helm template my-app ./chart > sources/iac_ir/helm-rendered.yaml
kustomize build ./overlays/prod > sources/iac_ir/kustomize-rendered.yaml
```

- Works with or without `PyYAML` installed (`_yaml_fallback.load_all_yaml_or_json`).
- Recursively walks Terraform `child_modules`, flags `0.0.0.0/0` / `::/0` security groups, decodes JSON-encoded IAM & S3 policies, and handles K8s `Service`, `Ingress`, `NetworkPolicy`, `ClusterRoleBinding`, `RoleBinding`, `Pod`, and `Deployment`.

## 5. Gateway & Policy IR (`layer: cloud | waf`, `provider: gateway_ir`)

Export Kubernetes `Ingress` / Gateway API `HTTPRoute` YAML alongside a normalized WAF policy JSON:

```json
{
  "policy_id": "gw-waf-prod",
  "service": "my-app",
  "mode": "block",
  "policy_rules": [
    {
      "rule_id": "WAF-SQLI-001",
      "action": "block",
      "mode": "block",
      "enabled": true,
      "scope_path": "/api",
      "tags": ["SQLi", "CWE-89"],
      "msg": "Block SQL injection"
    }
  ]
}
```

> Rules with `enabled: false`, `mode: detect_only`, or non-blocking actions (`log`, `pass`, `allow`, `detect`) are excluded from active blocking evaluation. Pure static `block` posture never emits OpenVEX `not_affected` without verified runtime receipts or `unused_in_code` proof.

## 6. Combined `wallfacer.yaml` Template

```yaml
project_id: my-app
name: My App (Open-Standards Funnel)
repo_paths:
  - repos/my-app
crown_jewel_ids:
  - aws_s3_bucket.prod_data
sources:
  - source_id: src-sarif
    layer: code
    provider: sarif
    mode: offline_snapshot
    location: sources/sarif
    options:
      service: my-app
      repo_paths:
        - repos/my-app
  - source_id: src-cyclonedx
    layer: host
    provider: cyclonedx
    mode: offline_snapshot
    location: sources/cyclonedx
    options:
      service: my-app
      image: my-org/my-app:latest
      network_scope: prod
  - source_id: src-ocsf
    layer: host
    provider: ocsf
    mode: offline_snapshot
    location: sources/ocsf
    options:
      service: my-app
      network_scope: prod
  - source_id: src-iac-ir
    layer: cloud
    provider: iac_ir
    mode: offline_snapshot
    location: sources/iac_ir
    options:
      network_scope: prod
      crown_jewel_ids:
        - aws_s3_bucket.prod_data
  - source_id: src-gateway-ir
    layer: waf
    provider: gateway_ir
    mode: offline_snapshot
    location: sources/gateway_ir
    options:
      service: my-app
      network_scope: prod
      waf_policy_id: gw-waf-prod
```

## 7. Verify & Export

```bash
wallfacer source catalog
wallfacer source check --workspace .
wallfacer source sync --workspace .
wallfacer align --workspace .
wallfacer workspace status --workspace .
wallfacer run --workspace . --include-cves --save-run --format json
wallfacer export --run-dir <run_dir> --format sarif --output report.sarif.json
wallfacer export --run-dir <run_dir> --format openvex --output vex.openvex.json
wallfacer export --run-dir <run_dir> --format risk-delta-md --output risk_delta.md
```
