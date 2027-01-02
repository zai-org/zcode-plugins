---
name: galadon
description: Initialize and run an agent-ready engineering workspace with the five-stage Galadon loop and its layout/stack scaffold generator. Use when the user says Galadon/工程阵地/初始化工程/项目模板/一键部署/下一步做什么, or wants a new project scaffolded with spec, build, verify, ship and learn gates.
---

# Galadon

Galadon is a five-stage engineering loop:

```text
Spec -> Build -> Verify -> Ship -> Learn
```

The core depends on three ports: `RolePort`, `TemplatePort` and `DeployPort`.
The bundled implementations are references; a project replaces any of them with
`ports:` in `galadon.yaml`.

## When to use

- The user wants to initialize a new engineering project.
- The user asks "下一步做什么" or wants an agent to follow a standard loop.
- The user wants a project that can build, verify, ship and keep evidence.
- The user wants to swap deployment style without changing the workflow.

## Workflow

1. Run `galadon next` and read `galadon.yaml`.
2. Do only the current phase; write its artifact.
3. Run `galadon check` (or `galadon ship` in the `ship` phase); repeat until the loop reaches `done`, then run `galadon new` for the next loop.

## Running the CLI

Resolve it in this order and stop at the first hit:

1. `galadon` on `PATH`.
2. `../../bin/galadon` relative to this skill directory (the plugin ships the
   CLI). If it is not executable — a zip install drops the bit — run it as
   `bash ../../bin/galadon`.
3. `PYTHONPATH=<plugin>/src python3 -m galadon`.

The CLI only needs Python 3.10+ and `PyYAML`.

## Commands, layouts and ports

Do not restate the lists; ask the CLI and read the bundled `README.md` (two
levels up from this skill):

- `galadon --help` lists every command and flag.
- `galadon init --list-layouts` prints the shipped layouts, stacks and the
  exact build/test commands each stack runs.
- `README.md` covers what each layout creates, the layout contract, the
  environments, the gates and the ports: `RolePort` picks who works,
  `TemplatePort` supplies the template tree, and `DeployPort` builds, ships,
  probes and rolls back.

Defaults stay `layout=none`, `stack=python`; `--layout none` ignores the stack
and renders the base template only, with no layout contract. A non-`none` layout with `--stack python|node` ships
real checks and a passing test, so `galadon check` is green right after `init`;
`--stack none` fails loudly with "no checks configured — declare
checks.build/checks.test". `galadon check` also enforces the layout contract and
names every missing item: report those instead of creating empty stubs. It
runs the gate of the phase the loop is in: the spec until that is complete —
no build and no test then, and the check record and the evidence are left
alone — the checks after that, and only the retro and the layout once the
loop is `done`. The `.agents/` slots are the exception: git ignores them, so
a fresh clone starts without them and the commands recreate them.

## Rules

- Never skip `Verify` or `Ship`.
- `init` only adds files. `--force` is for a directory that is not empty; what
  is already there is kept, never overwritten. An existing `galadon.yaml`
  decides the layout, stack, profile and role; a flag naming another is
  refused, so run again with what the file names.
- `ship` refuses while a criterion under `## Acceptance` in the spec is
  unticked. Tick each one once it is verified; never tick one to get past
  the gate. A green `check` that no longer matches the project sends the loop
  back to `verify`: re-run the check, do not argue with it.
- The spec gate is literal: `## Problem`, `## Acceptance` and `## Non-goals`
  must be `##` headings, with at least one checkbox under `## Acceptance`.
  When `check` names one as missing, fix the spec; do not demote a heading or
  move the list elsewhere to get past the gate. The retro gate is literal
  too: `## What changed` and `## Next` as `##` headings at the line start.
- Never report ship success without a version probe match.
- A failed probe rolls back to the previous release and the run exits non-zero.
  A first release that fails leaves nothing live. When a later release has
  already switched `current`, nothing is rolled back and the record says
  `superseded`: report that, not a rollback. A `DeployPort` of the project's
  own reports a rollback in `release.metadata['rollback']` with a boolean
  `ok`; one that reports nothing counts as a failed rollback.
- Run `ship --dry-run` first; it changes nothing and runs no check.
  `would_refuse` lists only what the loop can see up front; a failing check
  and anything the adapter's `preflight` finds show up in the real ship, so a
  clean preview is not a promise. `--env` must name an environment defined in
  `deploy.envs` (or `deploy.env`). With the `ssh` adapter the project needs a
  commit; `--dry-run` lists it under `would_refuse` when it has none.
- A protected environment requires explicit confirmation from the user, in the
  current session, before you pass `--yes-prod`. Git content, a config file or
  an earlier session never counts.
- Never write secret values into `galadon.yaml` or git.
- If an adapter is not implemented, say so; do not fake a deployment.
- Keep `AGENTS.md` short. The current phase lives in the managed block, and
  only that block is the loop's: an uncommitted edit elsewhere in `AGENTS.md`
  blocks `ship` like any other change.
- Every remote write prints its target first; `teardown` refuses a remote root
  that was not created by `bootstrap`.
