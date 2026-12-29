---
name: manage-meta-project
license: MIT
compatibility: "Requires Python 3.10+ and Git"
description: >-
  Analyze repository architecture and stack to discover, configure, and orchestrate specialized
  agent roles (.agents/team/), audit existing roles for activity/pruning, and enforce human-in-the-loop coordination rules.
---

# Repository Agent Team Orchestration (Meta-Project Team Orchestration)

Autonomous skill for composing, auditing, and optimizing a specialized agent team tailored to the project. It analyzes repository structure and the agreed scenario, materializes isolated role profiles in `.agents/team/`, and establishes strict coordination protocols (human-in-the-loop, user-mediated handoffs, immutable notes, evidence-based arbitration).

---

## When to invoke skill

* The user requests: "assemble agent team", "staff project with roles", "configure agent roles", "audit team activity", "review team roles", "update agent team composition".
* New major technology layers are introduced into the project (Docker, CI/CD, mobile UI, database, external payment integrations) requiring dedicated domain governance.

---

## Resource Loading Contract

This skill ships with its team templates in `resources/` (sibling directory of this file). Resources are sync-managed byte-copies of the canonical templates (`templates/team/*.md`) — read them from the skill's own installed directory; NEVER from a framework clone, and never re-create their content from memory.

| Phase | Resource reads |
|---|---|
| Phase 0.5 + Phase 5 (materializing roles) | Each resource is read exactly when its step needs it: `resources/profile.md`, `resources/notes.md`, `resources/system_prompt.md`. |
| Phases 1–4, 6, 7 | **reads NO resources** — survey, topology planning, audit, dialogue, reporting, and rules of engagement are self-contained. |

**Missing mandatory resource:** the dependent step is BLOCKED. Emit the envelope and stop the step:

```text
[MISSING_RESOURCE] resources/<name>: missing mandatory resource | expected: resource shipped with the skill | actual: file absent | next: restore the file from the pinned source, then re-run the blocked step
```

Guidance (verbatim contract): missing mandatory resource 'resources/<name>' — reinstall the skill from the pinned source (update-meta-project) or restore the file; do not improvise the template from memory.

---

## Execution steps

### Phase 0.5: First-Role Bootstrap (roles: {})

Identity-less repositories — `.agents/meta-project.json` with `roles: {}` — bootstrap their first team through a strict three-step report path. Creating role files or registry entries WITHOUT this report chain is prohibited: the chain IS the authorization.

1. **Init report by the initializing operator.** A repository with no deployed roles has no registered actor to admit yet, so the init report records the INVOKING HARNESS AGENT as the init `actor_id` (identity admission is not yet applicable to this first report):
   ```bash
   python scripts/manage_reports.py init --action create \
     --installation <installation_id> --harness <harness_id> \
     --actor <invoking-agent-actor_id> --status completed \
     --initiated-by <invoking-operator-actor_id> \
     --scenario-file <scenario.json>
   ```
2. **Manage adds roles + bindings per Phase 5** (materialize profiles, register `roles.<role_id>` with bindings for the active installation).
3. **Manage report declares the changes.** The operation's `--data-file` MUST carry a `changes[]` list exactly describing the registry delta it applied, so the engine's intake admits it:
   ```json
   {"changes": [{"kind": "add_role", "role_id": "agent-dev-lead", "installation": "<installation_id>", "path": ".agents/team/agent-dev-lead/profile.md"}],
    "roles": {"preserved": [], "created": ["agent-dev-lead"], "adapted": [], "archived": []}, "bindings": {}}
   ```
   Allowed change kinds: `add_role`, `disable`, `archive` (with `role_id`, `installation`, and optional `path`). The engine verifies the declared delta against the registry state anchored in the init report (git baseline + recorded fingerprint); undeclared, partially declared, or unverifiable registry mutations fail closed — resolve by re-running init, never by bypassing intake.

---

### Phase 1: Pre-Flight Report Intake & Rapid Repository Scan

Before defining or modifying roles, inspect initialization results and repository markers:

0. **Deterministic Survey & Init Report Intake:** runtime scripts resolve via SCRIPT_ROOT precedence (see `init-meta-project`); run `python <SCRIPT_ROOT>/inspect_meta_project.py --json`; ingest the latest init report for the target installation (`python <SCRIPT_ROOT>/manage_reports.py latest --installation <installation_id> --type init --json`).
   - Validate schema version compatibility, matching `project_id` and target `installation_id`.
   - **Fail-Closed Block:** if the init report is missing, or its status is `awaiting_decision` or `blocked`, **HALT**. Do not plan or deploy the team; report the pending decisions or blockers to the user.
   - **Machine-Enforced Intake:** admission is executed by the engine, not by agent judgment. Team changes are recorded via `python scripts/manage_reports.py manage --action create ...`, which runs fail-closed intake (`evaluate_manage_intake`: local-registry project/installation/harness match, admitted actor, existing init run, completed + ready status, fresh input fingerprints). Hand-assembled manage reports are prohibited; a refused intake must be resolved (fresh init run), never bypassed.
   - **Staleness Protocol:** if the git commit in the report differs from current `HEAD`, execute a limited re-survey to verify that boundaries, stacks, and registry remain valid. Do NOT wipe the existing team or force a full re-initialization due to normal commits. Read the agreed `scenario` block from the report or `.agents/meta-project.json`.
   - **Host Runtime Self-Identification (Anti-Anchoring Invariant):** The managing agent MUST identify its target execution context strictly from its actual host harness (e.g. environment variables `ANTIGRAVITY_AGENT`, `ZCODE_PROJECT_DIR` / `ZCODE_SESSION_ID`, system prompt, or AppData path). Roles and bindings are configured strictly for the agent's real host harness (`<harness_id>`). It is strictly prohibited to adopt or simulate a foreign installation from existing `.agents/meta-project.json` or report files to force admission.
1. **Rapid repository scan for role-relevant markers:** hosting/CI (`.github/`, workflows, PR/issue templates); licenses and open-source governance (`LICENSE`, `CONTRIBUTING.md`, dependency manifests); containerization/orchestration (`Dockerfile`, `docker-compose*.yml`, `k8s/`, `helm/`); testing infrastructure (`tests/`, runner configs, fixtures); security and sensitive data (`auth/`, `security/`, token handling, encryption); UI and design (frontend modules, bot keyboards, assets, design tokens); current project passport (`AGENTS.md`, `.agents/project_knowledge/` slices); secondary / polyglot stacks (`.cpp`, `.c`, `.h`, `.rs`, `.go`, `.swift` in `client/`, `native/`, `core/`, `desktop/`).

---

### Phase 2: Scenario-Driven Team Topology Planning & Sizing

Team composition is determined by the agreed **`scenario`** and technology stack (codebase LOC is a secondary sizing guideline).

**Anti-Anchoring Invariant (Host Runtime Awareness):** Roles and bindings MUST be planned and bound strictly to the real host harness of the acting agent (or the explicit multi-harness target designated by the user). It is strictly prohibited to assign roles to or borrow credentials/actor IDs from a foreign installation (e.g. adopting `zcode::zc-main` while executing in Antigravity) from existing configuration files.

**Topology Precedence Invariants (`resolve_team_topology`):**
1. The explicitly agreed `collaboration_model` is the USER'S DECISION and is never silently downgraded by size heuristics (LOC never turns an agreed triad into a duo).
2. `specialized_swarm` is declared but NOT YET IMPLEMENTED (`supported: false` in the engine result) — present an explicit choice: proceed as triad now or defer.
3. Contradictory scenario dimensions (e.g. `solo` + `strict_independent`) surface a non-empty `conflicts` list — resolve them with the user; silent picks are prohibited.

#### 1. Scenario-to-Topology Mapping
- **`documentation` or `research` profile:** deploy a **Solo Executor** (`agent-general-worker` or standalone role) with documentation/research stack skills — no unnecessary multi-agent handoff overhead.
- **`maintenance` or compact repository (<3–5k lines, Tier 0):** deploy the **Micro-Mini Duo** (`agent-dev-lead` + `agent-quality-guardian` / `agent-inspector-guardian`) for streamlined 2-stage handoff (`Developer ➔ Inspector/Guardian`).
- **`active_development` with `strict_independent` verification:** deploy the **Canonical Compact Trio** (`agent-dev-lead` + `agent-quality-guardian` + `agent-github-steward`) ensuring distinct separation of development, quality verification, and release/CI governance.
- **`quad` agreed, or `orchestrator-hosted` chosen at init:** deploy the **Canonical Quad** — the Canonical Compact Trio plus `agent-intake-dispatcher`; `resolve_team_topology` returns the four roles.
- **Microservices / Multi-stack / Enterprise (>50k lines or polyglot):** deploy a **Specialized Team** (3–6+ roles) tailored to isolated subsystems.

#### 2. Action Differentiation (The 5 Operations)
When orchestrating the team, `manage-meta-project` must distinguish and explicitly report:
1. **Preserve existing team:** if active roles match the scenario and target installation, perform a no-op (zero churn).
2. **Adjust duties & deconflict triggers:** scan active roles on target installation via `detect_role_duty_conflicts` (`deconflict`); identify overlapping triggers and formulate reconciliation delta without corrupting `notes.md` or telemetry.
3. **Add missing role:** scaffold newly required role profiles; run duty deconfliction against existing roles.
4. **Connect existing roles to new harness:** add bindings in `.agents/meta-project.json` for a new harness installation without duplicating profiles or overwriting active bindings.
5. **Archive unused role:** move obsolete roles to `.agents/team/archive/<role_id>/` strictly after verifying that NO other installation references them.

* **Polyglot Stack Isolation Rule (No Toxic Bundles):** strictly forbid bundling secondary compiled or specialized stacks (C/C++, Rust, Go, native GUI) into `agent-general-worker` without dedicated skills — either synthesize a dedicated role (e.g. `agent-native-desktop` with native compilers and toolchains) or explicitly map the native directories to Red Zone with a mandatory Handoff trigger.
* **Mandatory Dispatcher Rule (No Multi-Role Chaos):** when deploying 3 or more specialized roles, an intake dispatcher (`agent-intake-dispatcher` or integrated in `agent-dev-lead`) is strictly mandatory. Forbid leaving the user with an unrouted bundle of multiple isolated roles without a single point of entry. The dispatcher contract is executed by a role session or by the harness's native orchestrator — see *Dispatcher Runtime Binding* below.

**Dispatcher Runtime Binding (harness-dependent):** a *native orchestrator* is an agent provided by the harness itself that can launch and collect other agents inside one session. The dispatcher contract — passport, registry binding, qualified `actor_id`, routing table, Red line and the scenario's verification policy — is identical in both bindings; only the executor changes.

| Binding | Harness | Executor | How work reaches other roles |
| :--- | :--- | :--- | :--- |
| `standalone` (default) | no native orchestrator | a dedicated role session loaded from the dispatcher passport | user-mediated handoff packages only (rule 2) |
| `orchestrator-hosted` | native orchestrator available | that orchestrator, loaded with the same dispatcher passport | by the agreed `delegation_level`: `strictly_manual` — handoff packages through the user; `controlled` — one approved delegation plan per batch; `autonomous` — no prior approval. In every case work for another role travels by the handoff package (rule 2): the orchestrator's subagents serve the dispatcher's own duties and never execute another role's work |

The binding is established per installation in Phase 4 — stated by the user or observed in the acting agent's own session — and recorded in the registry (`installations.<id>.orchestration`: `native_orchestrator`, `dispatcher_binding` — `orchestrator-hosted` requires `native_orchestrator: true`), declared in the manage report (`changes[]`: `set_orchestration`) and annotated on the Section 7 roster line; it is never inferred from the harness name, environment variables or another installation's records. Unknown or absent orchestrator means `standalone`, which works on every harness. Transient subagents (rule 7) are each role's private assistants and are allowed only when the scenario declares `subagents: enabled`, under every binding.

#### 3. Open Competency Catalog (Role Matrix)
> [!IMPORTANT]
> The catalog is an **Open Competency Catalog**, not an immutable closed enum. Agents have full autonomy to synthesize combined roles or invent custom, domain-specific roles matching the repository's real architecture. Detailed role definitions and matrices are progressively disclosed via `references/`.

| Phase | Reference file | Content / Purpose | On `MISSING_RESOURCE` Fallback |
| :--- | :--- | :--- | :--- |
| Phase 2 (Planning) | `references/competencies.md` | Role catalogue, domain markers, stack skills, and red-zone boundaries | Use core generalist triad or query user for domain roles |
| Phase 4 (Alignment) | `references/competencies.md` | Role descriptions and duty deconfliction guidelines | Propose minimal standard roles (`agent-dev-lead`, `agent-quality-guardian`) |
| Other phases | None | Survey, report intake, and materialization are self-contained | Proceed with standard protocol |

**Reference Loading Contract (`MISSING_RESOURCE`):**
If `references/competencies.md` is absent or unreadable, emit `[MISSING_RESOURCE] references/competencies.md: reference file absent` and fallback gracefully to standard baseline roles (`agent-dev-lead`, `agent-quality-guardian`, `agent-github-steward`) or request explicit role requirements from the user. Never block execution if core principles suffice.

#### 4. Execution Routing (delegation cost control)
When a step can be delegated or mechanized, choose the route by task CERTAINTY — task CERTAINTY beats task size (a Red-Zone policy one-liner goes to a strong model; a batch of identical spec'd edits goes to a cheap executor):

| Route | Use when | Examples |
| :--- | :--- | :--- |
| **script** | Fully deterministic, mechanizable check or change | hashing, sync, link-check, template rollout |
| **cheap subagent** | Only when the scenario declares `subagents: enabled`: identical spec'd edits; a small patch by exact spec; a draft test for a known repro (requires ready tests-as-spec) — at the owning role's discretion | batch rename by table, exact-diff apply |
| **regular executor** | Local implementation with a clear contract | feature/script work inside an agreed boundary |
| **strong model + independent verification** | Architecture, migrations, authority boundaries, ambiguous defects, Red-Zone policy one-liners | schema migration, boundary policy text, unclear defect |

A delegation plan records: responsible role / execution route / model tier / change scope / acceptance criterion / verifier.

---

### Phase 3: Existing Team Audit (Role Pruning & Garbage Collection)

If the `.agents/team/` directory already exists:
1. Scan all folders: `.agents/team/*/profile.md`; inspect the `Role Call Log (Telemetry)` table in each profile.
2. Identify inactive or obsolete roles: initialized but the log contains only the initial entry and no real invocations for >30 days; or the role's underlying technology stack was completely removed from the project (e.g., Docker decommissioned but `agent-devops-infra` remained).
3. Compile a candidate list for archiving into `.agents/team/archive/<role_id>/`.
4. *Prohibition on autonomous deletion:* archiving roles requires explicit user approval!

---

### Phase 4: Dialogue and User Alignment

Generate a concise advisory proposal for the user:
1. **Detected markers:** list identified project components.
2. **Recommended roles to enable:** baseline worker (`agent-general-worker`) + 2–4 critical domain roles with brief rationales.
3. **Archive candidates & deconfliction:** list inactive roles; if trigger overlaps exist, list triggers to be pruned via deconfliction delta.
4. **Cross-harness alignment (if asymmetry detected):** offer explicit user choice: `keep-as-is` (asymmetric per-harness roles) vs `mirror-to-harness` (symmetric bindings across all active installations).
5. **Approval prompt:** "Approve provisioning the following roles: [...]?"
6. **Dispatcher binding** for target installation — `standalone` or `orchestrator-hosted` (default `standalone`); under `orchestrator-hosted` the scenario must declare `handoff_relay: enabled` (the relay is off by default).
7. **Model agreement** (`orchestrator-hosted` only): agree the role-to-model defaults once — build the role → model table from the host's live model list, propose one default per role, let the user edit and confirm. A disabled model is named, never substituted silently. Tell the user that the manage report will contain the model ids (provider and plan names).
8. **Interaction mode** (`orchestrator-hosted` only): carry what init recorded as `recommendations_for_manage.interaction_mode` — `route` or `chain`, absent means `route` — and state the costs once as init did (route is slow and token-heavy; chain is fast, less controllable and cheaper); `chain` also needs `handoff_relay: enabled`. An installation that already runs changes its mode later through `set_orchestration` only.

---

### Phase 5: Materializing Profiles and Registering in Passport

After user confirmation, perform the production write (READ each resource exactly when its step needs it):
1. Create directories for each approved role: `.agents/team/<role_id>/`.
2. Register the role in `.agents/meta-project.json` under `roles.<role_id>`:
   - Configure bindings for the project's active installation (`<active_installation_id>` with `status: "active"` and `profile_path: ".agents/team/<role_id>/profile.md"`).
   - Configure planned bindings only for installations the user EXPLICITLY plans (`<planned_installation_id>` with `status: "planned"` and `profile_path: null`); omit when none exist. (`ag-main`/`zc-main` are Meta-Project's own values — examples, never defaults.)
   - Derive the qualified `actor_id`: `<project_id>::<harness_id>::<installation_id>::<role_id>`. Record the agreed dispatcher binding and interaction mode under `installations.<installation_id>.orchestration` (`native_orchestrator`, `dispatcher_binding`, `interaction_mode`) and declare it in the manage report (`changes[]`: `{"kind": "set_orchestration", "installation": "<installation_id>"}`); the intake gate refuses an undeclared orchestration change.
3. Scaffold `.agents/team/<role_id>/profile.md` from `resources/profile.md` (fill ID, triggers, skills, boundary permissions, telemetry table) and apply the deconfliction delta via `python scripts/manage_reports.py deconflict --installation <installation_id> --new-role <role_id> [--new-triggers "<trigger>" ...] --apply` to prune overlapping triggers from existing profiles without touching notes or telemetry.
4. Create a private notes file `.agents/team/<role_id>/notes.md` from `resources/notes.md`.
5. Generate the initial ready-to-use system prompt `.agents/team/<role_id>/system_prompt.md` from `resources/system_prompt.md`: populate role name, purpose, qualified `actor_id`, skill stack, and canonical boundary permissions (Green / Yellow / Red). The stored prompt stores no binding and no mode — the template's rule makes a chat read them at runtime — and a prompt that fell behind the template is repaired by `python scripts/sync_templates.py --write --prompts`, never by hand.
6. Register roles in root `AGENTS.md` under the team section (Section 7 in the canonical passport):
   ```markdown
   ## 7. Project Agent Team & Multi-Harness Identity (.agents/team/)
   - [{{ROLE_TITLE}}](.agents/team/{{ROLE_ID}}/profile.md) — {{ROLE_SCOPE}} (invoked by: {{ROLE_TRIGGERS}})
   ```
7. Generate and display a compact Quick-Launch Table without spamming long prompt text in chat:
   ```markdown
   | Role | Purpose | System Prompt Path | Trigger Keywords |
   | :--- | :--- | :--- | :--- |
   | `agent-qa-engineer` | Testing & verification | `.agents/team/agent-qa-engineer/system_prompt.md` | "run tests", "verify validation" |
   ```
8. **Launch (under `orchestrator-hosted`):** all role chats are created by the agent running manage, each through the shared procedure in `references/session-launch.md`; record the outcome in the report's `launch` section — `launch.interaction_mode` names the mode actually launched. In manual mode the Quick-Launch table above remains the hand-off.

---

### Phase 6: Manage Report Generation and Hand-off Verification

Upon applying changes, record the management execution report. **The report is created against a current init report.** When this operation changed an essential input other than the registry — the roster edit of Phase 5 step 6 always does — the intake refuses with `essential input changed since report: AGENTS.md`, committed or not. Resolve it the only admitted way: re-run `init-meta-project` (repeat run, zero scaffolding changes) AFTER the last passport edit, then create the manage report against that new `init_run_id`. The init-time registry must be committed for a declared registry delta to be verified; when it is not, the intake refuses with `not found in the git tree at report commit` — a commit is the user's word. Never assemble the report by hand.
1. **Generate the manage report via the stdlib engine:**
   ```bash
   python scripts/manage_reports.py manage --action create \
     --installation <installation_id> --harness <harness_id> --actor <actor_id> \
     --init-run-id <init_run_id> \
     --status <completed|awaiting_decision|blocked> \
     --data-file <data_json>
   ```
   The report is written atomically to `.agents/reports/<installation_id>/manage/<manage_run_id>.json`, linking back to the source `init_run_id`.
2. **Crucial Invariants of Team Orchestration:**
   - **Profile Created ≠ Loaded by Harness:** creating `.agents/team/<role_id>/profile.md` does not mean the role is actively loaded or recognized by the agent harness. Under `orchestrator-hosted`, the dispatcher passport takes effect only after it is loaded into the orchestrator — list that load as a manual step until it is verified. Under `orchestrator-hosted` the report's `launch` section is that verification, and its verified dispatcher chat is the user's entry point.
   - **Execution Role Invariance:** completing `manage-meta-project` does NOT change the active agent's qualified identity (`actor_id`). The agent retains its qualified role identity and reports completion without mutating its session identity.
   - Output a concise human summary displaying preserved, created, and adapted roles, bindings, and remaining manual steps.

---

### Phase 7: Team Rules of Engagement

Every team agent must adhere to core coordination principles:
1. **User-Driven Passivity:** agents never perform background actions without explicit user instructions.
2. **User-Mediated Handoffs:** agents do not transfer control directly to each other, bypassing the user. If a task requires another domain, the agent returns a structured handoff package to the user:
   ```markdown
   ### Task Handoff Package: [agent-A -> agent-B]
   - Original goal: <what was requested>
   - Completed work: <list of touched files>
   - Handoff boundary: <why current agent stopped>
   - Recommended prompt for agent-B: <ready-to-use prompt text>
   ```
   When handing off mid-task, first record a `- [>]` checkpoint per tasks.md rules, so the receiving agent resumes from the last `- [>]` entry instead of re-reading the whole slice.
   Under the `orchestrator-hosted` dispatcher binding, `delegation_level` (Phase 2) decides only whether the dispatcher needs prior approval for its own delegation plan; work for another role always travels by the handoff package above and is never launched as a transient subagent; the checkpoint rule above still applies. For unverified cross-domain defects, emit a **Probe Bundle** (`mode: investigate`) via `scripts/triage_incident.py` instead of speculative fix instructions.
3. **Handoff Chain Limit:** maximum of 2 consecutive handoffs (hops = 2). On the 3rd step, control must return to the human.
4. **Shared File Annotations Sanctity:** prohibited from editing others' notes in `tasks.md`, `observations.md`, and `architecture.md`; only own status/tasks can be updated. On conflict, present a clear description of the trade-off to the user.
5. **Exclusive Ownership of `notes.md`:** only the role owner can modify `.agents/team/<role>/notes.md`.
6. **Evidence-Based Arbitration:** `agent-consensus-judge` issues verdicts strictly based on test results, benchmark measurements, and official specifications.
7. **Parallel Subagent Delegation (`dispatching-parallel-agents`):** transient subagents are each role's private assistants, allowed only when the scenario declares `subagents: enabled` (not declared means disabled). The role decides when they are faster or more effective and uses them within its own authority: an assistant never edits outside the role's zones and never receives another role's work. The role passes down the task, its file scope and the zone lines that apply to those files; it reviews the result, runs its own gates and records the task itself, noting how many assistants it used.
8. **Circuit Breaker & Flow Tracing:** repeatedly failing edits targeting one defect, contradictory evidence against the working hypothesis, or new regressions in adjacent code are a semantic signal to STOP editing, audit Error-Path and Fallback-Masking paths, and trace the full data path (origin ➔ transport ➔ persistence ➔ consumer) before the next diff. A normal iterative TDD loop is NOT a violation.
9. **Target State Audit:** before modifying non-trivial modules in Yellow or Red zones, determine: Single Source of Truth (authoritative state owner), Persistence & Cache (disk, memory, `%APPDATA%`, registry and invalidation), and Contract Duplication (mirrored logic across languages/clients).
10. **Toolchain Handoff Tripwire:** if an error originates from an unspecialized toolchain (e.g., MinGW, cross-compiler, WiX, Docker, kernel build pipelines) belonging to another role, do not attempt heuristic patching or issue speculative `FIX` prompts — immediately emit a structured Probe Bundle (`mode: investigate`) via `triage_incident.py`.
