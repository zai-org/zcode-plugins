# Context Format Spec

spec_version: 2. The format contract for context assets — the shapes that let
both an agent and `guster doctor` verify a document without reading minds.
Each rule carries a stable ID (markdownlint style) and names the finding that
mechanically enforces it. What no finding enforces is guidance for the agent
that writes the document.

## Open conventions this spec follows

- **AGENTS.md** (agents.md) — the open format for the tool-agnostic
  instruction file. Discovery is nested: hosts collect `AGENTS.md` files
  walking outward from the working directory and the nearest one wins. On
  that precedence CTX-01 stacks a stricter discipline: a nested file narrows
  the parent, never contradicts it. Guster reads `AGENTS.md` (and legacy
  `CLAUDE.md`) wherever a host reads them and does not invent a competing
  instruction format; a host that only knows `CLAUDE.md` is served with
  `ln -s AGENTS.md CLAUDE.md`.
- **llms.txt** (llmstxt.org) — index files as curated link lists. A knowledge
  index is an H1, a one-line blockquote summary, then one markdown link per
  file with a one-line description. Same shape, local files instead of URLs.
- **Structured YAML index** — a knowledge scope may carry `index.yaml` /
  `index.yml` at its root instead of a README index: a top-level `entries:`
  list of mappings, each naming the file's `path` relative to the scope root.
- **YAML front-matter** — the `---`-delimited metadata block; the de-facto
  standard Jekyll, Hugo and Gray Matter share. CTX-09 rides it rather than
  inventing a note format.
- **Stable rule IDs** (markdownlint) — spec rules are numbered `CTX-01..11`
  and only change meaning on a spec_version bump; findings report and
  `doctor.waivers` match the doctor **rule name** (e.g. `broken-pointer`), not
  the `CTX-XX` spec id.

## Rules

| ID | Rule | Enforced by |
|---|---|---|
| CTX-01 | `AGENTS.md` is the instruction file; nested ones narrow, never contradict. Budgets: hub ≤50 lines, user entry ≤150 lines, resident total ≤20 KB (configurable via `doctor.resident_byte_budget` in `config.json`). | `resident-budget` |
| CTX-02 | Every knowledge scope has an index. A README index in llms.txt shape lists every knowledge file verbatim, as `- [title](path): one-line description`; an equivalent two-column markdown table (backticked path + topic) is accepted. A structured YAML index (`index.yaml` / `index.yml` in the scope root) is the machine-readable alternative: its top-level `entries:` list carries one mapping per file with a scalar `path` relative to the scope root (flow or block style), and its optional `meta.exempt_dirs` directory prefixes are left out of the index requirement and the ICR denominator. Exempt index files (`README.md`, `AGENTS.md`, `index.md`, `SKILL.md`) are excluded from the ICR denominator, and strict `guster hub validate` exempts the same four names. | `orphan-knowledge` |
| CTX-03 | Any file path in an instruction or index document is machine-verifiable: a markdown link or inline code, never naked in prose. A pointer also states when to read the target. A path on another machine is written host-qualified (`remote-host:/path`, `build-box:~/path`); Guster counts it unverified, never broken. Placeholder tokens (`<name>`) mark examples and templates. The host instruction entries (`~/.zcode/AGENTS.md`, `~/.dsh/AGENTS.md`, `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`) are instruction documents too: their pointers are checked in every scope except `hub`, once per distinct file. | `broken-pointer`, `naked-pointer` |
| CTX-04 | State documents carry a machine-readable date. The canonical key is `verified_at: YYYY-MM-DD`; the Chinese prose keys (`最后更新`/`更新时间`/`更新于`/`最近核实`/`最后核实`/`已核实`) and the English prose keys (`Last updated:`/`updated:`) are accepted equivalents within the first 40 lines, with or without quotes around the value, as is a date that opens the filename. Without a declared date the ladder falls back to the repository's last git commit, then to file mtime; no signal at all means stale. | `stale-state` |
| CTX-05 | `.agents/` has the six standard slots — `plans/`, `wiki/`, `evidence/`, `skills/`, `tmp/`, `archive/` — plus `README.md`/`AGENTS.md`/`index.yaml`/`index.yml`, recognized top-level project files/tool dirs (`todos.yaml`, `todos.yml`, `todos.md`, `spec.md`, `mabb/`, `openspec/`, `plugins/`), and any custom names declared in `config.json` `doctor.extra_agents_slots`. Generated `openspec/` subtrees inside slots are skipped. Task bundles live in a slot, never at the top level. A project `.agents/` holding only protocol-level entries (`skills/`, `plugins/`, `mabb/`, `openspec/`, `todos.*`, `spec.md`) is not scored as a context layer. | `misplaced-artifact` |
| CTX-06 | One home per fact. Same topic, same filename stem; the second home becomes a pointer to the first. Copies are either byte-identical or a mistake, and a loose host skill directory must not shadow an enabled plugin skill of the same name. | `duplicate-canonical`, `skill-copy-drift`, `skill-plugin-shadow` |
| CTX-07 | Skill frontmatter carries `name` and `description` only; one trigger sentence, ≤500 chars each, ≤6,000 chars across unique host + enabled plugin skills. | `skill-budget` |
| CTX-08 | Credentials appear by reference — a path in the registry under the canonical root — never as a value in a document, a config or git. | `secret-in-git`, `secret-outside-root`, `secret-inline`, `secret-undeclared`, `secret-missing` |
| CTX-09 | A knowledge note may carry YAML front-matter following the Obsidian properties convention (the interchange format Foam/Quartz/Logseq also accept). The header is opt-in: it is machine-checked only when it declares `type:`. A checked header must parse and carry a machine-readable date (`updated`/`date`/`lastmod`/`created` as YYYY-MM-DD), and the note's body then joins the CTX-03 pointer scan — truth sources go in the body as links, never as invented header keys. Optional keys: `name` and `description` state what the note is (the one-fact-per-file shape inspired by the Claude Code memory tool), and `superseded_by` names the path or stem of the note that replaced this one; that key is metadata about the note, not a truth source, so it never joins the pointer scan and never raises a finding. | `note-header-malformed`, `broken-pointer`, `naked-pointer` |
| CTX-10 | The hub's project register (`register/projects.yaml`) follows the register/v1 format: a `schema: register/v1` + `kind: projects` + `updated:` header, then one row per project — top-level `- id:` list items under `projects:` or `entries:` — with `id` (unique), `status` (active, pending, planned, on-hold, stale, retired; optional but in-vocabulary), `as_of` (YYYY-MM-DD, optional; checked when present), `name` (optional) and `spec.path`. Planned pre-repo rows (`status: planned`/`pending`, `spec.repo_status: planned`, or explicit pre-repo note) are exempted from dead-path drift until created. Sibling `register/v1` tables for `ports`, `launchd`, `mini-pc` and `servers` are validated against their envelope and required `spec` keys (including `spec.host` cross-references against `mini-pc`/`servers`); an empty `spec` value is rejected however it is spelled (quoted `''` or empty), and an active `ports` row needs both `host` and `url` (a valid `spec.port` range pool within `1–65535` may omit or leave `url` empty; the broker hands out individual ports); unknown custom kinds get an `info` finding. `spec.path` resolves `~/...` against home, relative against the hub root, `./` as a no-directory placeholder (never reported as unscanned), and counts remote `host:/path` or URLs apart. | `registry-drift`, `registry-format` |
| CTX-11 | A YAML knowledge file may declare `schema: knowledge/v1` to opt into the structured knowledge contract. An opted-in file must carry, at the top level: `id` (equal to the file stem), `type` (state, howto, principle, pitfall, decision, index, reference), `status` (active, dormant, superseded, archived; optional but must be in-vocabulary), `topic` (non-empty one-liner), `as_of` and `updated` (YYYY-MM-DD and a real calendar date, `updated` ≥ `as_of`), and optionally `see_also` — an inline list of **ids of other files in the same knowledge root** (bare ids only; path-like references belong in the body under CTX-03). Local extensions (zone, host, history, ...) are allowed and ignored. Freshness: active `state`/`index` files older than 90 days (`updated`) raise `knowledge-stale`. | `knowledge-format`, `see-also-broken`, `duplicate-knowledge-id`, `knowledge-stale` |

### CTX-10 in detail

The register is read through `spec.path`, so a row is only as good as its
path. Conventions that keep the three-way diff (machine table `registry.json`
↔ this register ↔ git roots on disk) meaningful:

- One project per row; `spec.path` names the project **directory** (or a
  knowledge-backed entry such as a topic file — `spec.path: ./` is the legal
  placeholder when the row owns no directory), not an arbitrary file.
- `~/`-relative paths resolve against the user's home; bare relative paths
  resolve against the **hub root**; absolute paths resolve as-is.
- A malformed header (wrong `schema`/`kind`), a duplicated `id`, a missing
  `spec.path` or a non-date `as_of` raises `registry-format` (medium); so does
  a register that parses zero rows while column-0 `id:`/`name:` keys betray a
  flat single-project map, and so does one that parses zero rows while list
  items sit more than two spaces in or open with a key other than `id`. The
  header `updated:` date is not part of that check — strict `guster hub
  validate` reports it instead, doctor does not.
- Unknown row keys and `spec` subkeys (owner, repo, priority, tags, ...) are
  ignored and never validated; the vocabulary only grows — semantics change
  only on a spec_version bump.
- Rows are written one `- id:` list item per line, indented at most two spaces
  under `projects:`, with `id` as the first key. Block-style lists under any
  key (`aliases:` with indented `- name` lines) are fine wherever they sit in
  the row; a flow-style row (`- {id: ...}`) is not read and raises
  `registry-format`.
- A row whose path does not exist on disk is a dead row (`registry-drift`,
  medium), unless marked as planned/pre-repo (`status: planned`/`pending` or
  `spec.repo_status: planned`); a row that exists outside the configured roots
  and zones is unscanned (medium); a scanned project with no row is unregistered
  (low). Remote references are counted apart instead of drifting forever.
- register/v1 validates `projects`, `ports`, `launchd`, `mini-pc` and `servers`
  tables (`kind` matching file stem, unique `id`, valid `status`, `YYYY-MM-DD`
  `updated` ≥ max `as_of`, required `spec` fields, and `launchd` `spec.host`
  against `local` + registered hosts). Any other `register/*.yaml` declaring
  `register/v1` with an unknown `kind:` reports an `info` finding.

### CTX-11 in detail

The knowledge/v1 contract is opt-in and metadata-only: the plugin reads the
column-0 keys of the YAML file (scalars, one inline list for `see_also`) and
never parses the `body`. That keeps the check dependency-free and the prose
free-form. A minimal complete file, saved as a `.yaml` under the knowledge
root (e.g. `knowledge/general/deploy-checklist.yaml`):

```yaml
schema: knowledge/v1
id: deploy-checklist
type: howto
status: active
topic: One-line topic
as_of: 2026-01-01
updated: 2026-01-01
see_also: [ci-pipeline]
body: |
  Free-form prose; the checker never parses past the metadata face.
```

- `see_also` accepts bare ids; each id must belong to a file that also
  declares knowledge/v1 in the same knowledge root (reference a plain note
  and the checker cannot see its id — a see_also id whose file exists without
  the header says so in the finding). Path-like or remote references are
  left to CTX-03 and never flagged here.
- One id, one file: the same id in two files (even across subzones) raises
  `duplicate-knowledge-id`.
- A file that declares a `knowledge/*` or `register/*` schema other than
  knowledge/v1 reports an info finding (declares X — current supported is
  knowledge/v1): a typo'd declaration stays visible instead of silently
  opting out of every check.
- A date that matches YYYY-MM-DD but names no real day (for example
  `2026-02-31`) is a `knowledge-format` issue: the file is reported, not
  crashed on, and it takes no part in the freshness window.
- Freshness applies only to active `state` and `index` types — principles and
  references do not rot. The 90-day window is fixed, not configurable from
  hub.yaml; setting `status: dormant` (or `superseded`/`archived`) is the
  only way to take a file out of the SLA deliberately.
- Subzones under the knowledge root are discovered, not enumerated:
  `general/`, `projects/`, `machines/` or any first-level directory is scanned
  and index-checked the same way.

### Credential registry table

CTX-08's registry (`~/.agents/credentials/registry.md`) is a markdown table
with a fixed column order; only paths and variable **names** live here,
never values. When the file is missing (or parses zero rows) the
`secret-undeclared`/`secret-missing` checks do not apply — create the table
with its header plus at least one row to enable them:

| # | Column | Required |
|---|---|---|
| 1 | ID | yes |
| 2 | scope (`company`/`personal`) | yes |
| 3 | site | yes |
| 4 | account | yes |
| 5 | kind | yes |
| 6 | locations | yes |
| 7 | keys (variable names) | no |
| 8 | used_by | no |
| 9 | status | no |

A pipe row with fewer than the six required columns is a parse warning, not
silence; `guster credentials` prints it. Backticks around a cell are
formatting and are ignored.

## Why a format contract

The metrics are static: filename stems, content hashes, path resolution, git
dates. A document that ignores the contract is not scored lower — it is
invisible. A naked path in prose never reaches the pointer check; a date
written as "last week" falls back to git; an index without filenames counts as
missing. The contract is what makes measurement possible, and the score is
what keeps the contract from drifting. Both directions are load-bearing.

## Writing guide (no finding enforces this)

When creating or moving a context asset:

1. Pick the home by CTX-06, the slot by CTX-05, the index entry by CTX-02; a
   new project gets its register row by CTX-10.
2. Write pointers as `[label](relative/path.md)` in indexes and `` `path` ``
   in prose; add when-to-read in the same sentence.
3. Add the date line before saving a state document; run `guster doctor`
   after edits — a new finding names the rule you just broke.
4. A note that summarizes knowledge whose truth lives elsewhere (a pointer
   card) opts into CTX-09: standard front-matter (`type: pointer`, a date
   key, `tags` if useful) plus a truth section of ordinary markdown links.
   `name` and `description` are optional metadata; so is `superseded_by`,
   which marks the note a better one replaced — the chain is for readers;
   the scanner never resolves it. Volatile values (latest numbers, current
   picks) stay out of the card and are read from the truth sources instead.

## Versioning

Additive changes keep spec_version; a rule that changes meaning bumps it and
gets a CHANGELOG entry. Doctor rule names stay stable across additive updates
so waivers never silently re-target an existing finding.
