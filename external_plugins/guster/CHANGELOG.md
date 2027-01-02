# Changelog

## 0.11.3 — 2027-01-02

- **Host instruction entries join the pointer scan.** `guster doctor` now
  extracts and resolves the pointers in the host-level instruction files it
  already budgets (`~/.zcode/AGENTS.md`, `~/.dsh/AGENTS.md`,
  `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md`), so a broken or non-verifiable
  pointer in the global entry raises `broken-pointer` / `naked-pointer` like
  any repository entry and counts toward PHR. Symlinks to one file and an
  entry already reached through a workspace root are counted once. Hub scope
  is unchanged: it still covers hub content only. `doctor --json` reports the
  covered entries as `stats.pointer_files_resident`.

## 0.11.2 — 2027-01-02

- **Structured YAML knowledge indexes (`index.yaml` / `index.yml`).** Hub
  knowledge, local wiki (`~/.agents/wiki`), and project `.agents/` directories
  now accept a structured YAML index alongside `README.md`. The parser anchors
  strictly to column-0 `entries:` and `meta.exempt_dirs`, supports nested block
  lists, bare `-` items, inline `#` comments, quote-aware flow mappings,
  single-quoted `''` escapes, plain string lists, inline lists (`[a/, b/]`),
  and `{path: ...}` mappings, and normalizes leading `./` and `\` in exempt
  directory prefixes. Project `.agents/index.yaml` and `.agents/index.yml` are
  recognized as valid `.agents/` indexes without raising `misplaced-artifact`.
  Strict `guster hub validate` now checks unindexed notes whenever any index
  file (`README.md`, `index.yaml`, `index.yml`) exists — including empty
  `entries: []` or empty `README.md`.
- **Host-qualified remote pointers.** Pointers written as `host:/path` or
  `host:~/path` (hostname length ≥ 2, excluding Windows drive paths such as
  `C:/...` and `D:\...`, URLs, and colon-bearing local segments) are extracted
  even without a file suffix and counted as unverified rather than broken. The
  Markdown report unverified note reflects both host-qualified remote paths and
  bare relative paths.
- **Protocol-only `.agents/` exemption.** Project `.agents/` directories
  containing only protocol-level entries (`skills/`, `plugins/`, `mabb/`,
  `openspec/`, `todos.*`, `spec.md`) are excluded from `.agents/` context-layer
  compliance and index scoring.
- **`register/ports.yaml` range pools and port bounds.** Active port-range pool
  rows (`spec.port: N-M`) and retired rows may omit `spec.url` or leave it
  empty; port numbers and ranges are validated within `1–65535` with
  `start <= end`.
- **Python 3.9 readability and preflight symlink safety.** Structured index
  probes now route unreadable directories into `scan-incomplete` instead of
  raising `PermissionError` on Python 3.9. `executor.preflight()` checks move
  destinations with `os.path.lexists()`, refusing dangling symlink destinations
  consistently with `plan move`.
- **Docs, manifest metadata and cleanup.** Clarified zone entry-doc checks
  (pointer checks only), `--limit` exit-code semantics (display cap only),
  English `Last updated:`/`updated:` and `mtime` fallback in `metrics.md`,
  `todos.yml` and `index.yaml`/`index.yml` in `.agents/` docs, aligned
  `marketplace.json` English/Chinese display metadata and example prompts, and
  removed unused entries from `.gitignore`.

## 0.11.1 — 2026-12-14

- **Per-target waivers on every aggregated finding.** Path waivers previously
  matched only a finding's representative path, so waiving one file could
  silently green sibling files in the same aggregated rule. `knowledge-format`,
  `see-also-broken`, `duplicate-knowledge-id`, `duplicate-canonical`,
  `tmp-overdue`, `git-unavailable`, `scan-incomplete`, `governance-overlap`,
  `skill-copy-drift`, `skill-plugin-shadow` and `host-manifest-drift` now
  partition targets per waiver: waived targets move to `waived` (one entry per
  target) while unwaived siblings stay in `findings`.
- **`knowledge/v1` impossible calendar dates are reported, not crashed on.**
  `as_of`/`updated` values matching `YYYY-MM-DD` are checked against the real
  calendar (e.g. `2026-02-31`, `2026-13-01` become `knowledge-format` issues
  instead of crashing freshness calculation with `ValueError` and exit 1). The
  parsed date object drives ordering and staleness checks.
- **`plan move` never follows a final symlink.** `plan_move()` now resolves only
  the parent directory, keeping the link itself as the operation target so
  moving a symlink moves the link (not the file it points at) and a dangling
  symlink destination is still refused; symlinked parent dirs are resolved.
- **`hub validate` and the scanner agree on index-exempt knowledge files.** Both
  now share one `COMMON_KNOWLEDGE_NAMES` set (`README.md`, `AGENTS.md`,
  `index.md`, `SKILL.md`), so strict `hub validate` no longer reports the three
  non-README names as unindexed while `doctor` exempts them.
- **`spec.path: ./` placeholder rows are never "unscanned".** Register rows
  using the legal no-directory `./`/`.` placeholder no longer trigger false
  `registry-drift` when the Hub itself is a git repository outside configured
  roots.
- **`register/v1` empty-scalar validation and ports checks.** The YAML subset
  parser distinguishes an empty scalar from a nested block (`<block>` is only
  set when indented content follows), so unquoted empty required `spec` values
  (e.g. `host:`, `ssh:`) are flagged like quoted `''`. Active `ports` rows now
  check both `host` and `url` empties; retired rows may leave them empty.
- **Absent `hub.yaml` `schema_version` means schema 1 everywhere.** `hub
  validate`, layout resolution and `hub.schema.json` now share one contract
  (`schema_version` optional, absent = 1); an unsupported explicit version is
  still rejected.
- **Scoped `scan-incomplete` sees every unreadable directory.** The scan
  registry keeps the full error list (`scan_errors.errors`) alongside the
  capped `examples`, so scope filtering and counts no longer depend on a
  10-entry truncation when outside-scope errors fill the examples.
- **Docs and CLI help match behavior.** README/README_CN and the Hub skill
  describe git-Hub descent into project/tool containers with non-project trees
  skipped; `guster state prune` help and READMEs state that a plan survives only
  when it is both among the newest `--keep-plans` and within `--keep-days`;
  CTX-02/CTX-10/CTX-11 specs and the knowledge/v1 contract reflect the above.

## 0.11.0 — 2026-12-12

- **Bytecode-free plugin execution & `.gitignore` hygiene.** `bin/guster` now
  invokes Python with `PYTHONDONTWRITEBYTECODE=1` and `-B`, so running inside a
  read-only or byte-verified plugin cache (`~/.zcode/cli/plugins/cache/...` or
  `~/.codex/plugins/cache/...`) never writes `__pycache__/*.pyc` files. Added
  `.agents/plugins/marketplace.json` tracking rule to `.gitignore`.
- **Nested git-root discovery inside Hub repositories & clean `hub/projects/`
  boundaries.** When a Hub itself is a git repository under configured `roots`,
  `find_git_roots()` records the Hub root and continues descending into project
  and tool containers (skipping Hub non-project trees such as `knowledge/`,
  `register/`, `reports/`, `handoff/`, `output/`, `archive/`, `tmp/`), so nested
  repositories are discovered instead of collapsing `PCR`/`ICR` and triggering
  false `registry-drift` unscanned rows. `scan_hub_knowledge()` prunes
  registered project workspaces and untracked non-card directories under
  `hub/projects/`, and exempts subdirectory `README.md`/`AGENTS.md`/`index.md`/
  `SKILL.md` files from the `knowledge_total` ICR denominator.
- **Plugin-installed skills in `scan_skills`, RBR breakdown & shadow collision
  detection (`skill-plugin-shadow`).** `scan_skills()` now discovers enabled
  ZCode (`~/.zcode/cli/plugins/installed_plugins.json`) and Codex
  (`~/.codex/config.toml` + `~/.codex/plugins/cache/`) plugin skills plus
  `~/.config/<tool>/assets/skills` when present. `skill-budget` reports the
  host-vs-plugin description character breakdown, and `skill-plugin-shadow`
  flags loose host skill directories that shadow an enabled plugin skill of the
  same name.
- **Flexible `.agents/` contract, full `register/v1` sibling validation, pointer
  hygiene & configurable resident budget.**
  - Recognized `.agents/` top-level entries now include `todos.yaml`,
    `todos.yml`, `todos.md`, `spec.md`, `mabb/`, `openspec/` and `plugins/`,
    plus optional `doctor.extra_agents_slots` in `config.json`.
  - `register/v1` now validates `ports.yaml`, `launchd.yaml`, `mini-pc.yaml` and
    `servers.yaml` envelopes, dates, status vocabularies, required `spec` keys
    and `launchd` `spec.host` cross-references instead of emitting `info`
    unvalidated-kind noise; planned pre-repo rows in `register/projects.yaml`
    and covered non-git workspaces under Hub/roots/zones no longer raise false
    `registry-drift`.
  - Pointer extraction ignores retired directory mentions in historical prose
    and generic `.agents/<slot>` conventions inside a Hub root `AGENTS.md`.
  - Added optional `doctor.resident_byte_budget` in `config.json` (default
    `20000`).
- **Agent-oriented filtering, compact output, `guster state prune` & multiline
  `SKILL.md` frontmatter in `index.js`.**
  - `doctor` and `check` accept `--severity <threshold|csv>`, `--rule <csv>`,
    `--limit <N>` and `--compact` (human one-line summary + findings, or
    minified JSON with `--json`); exit codes reflect the filtered findings.
  - Added `guster state prune` (`--dry-run`, `--keep-days`, `--keep-plans`,
    `--max-metrics-lines`, `--json`) to clean stale `scoped/<hash>/` dirs, old
    plans/backups and compact `metrics.jsonl`.
  - Deduplicated scan + evaluation orchestration across `doctor`, `score`,
    `check`, `plan findings` and `export`.
  - Fixed `parseFrontmatter` in `index.js` to support YAML folded (`>`, `>-`)
    and literal (`|`, `|-`) multiline blocks.
- **Tri-host manifests & repo-root marketplace definitions.** Added repo-root
  `marketplace.json` (with relative `./assets/guster/icon.png`),
  `.agents/plugins/marketplace.json`, `assets/guster/` in `package.json` `files`,
  and complete Codex `interface` fields in `.codex-plugin/plugin.json`.

## 0.10.0 — 2026-12-09

- **Per-target scope filtering and waivers for aggregated findings.** Multi-file
  rules (`secret-outside-root`, `secret-undeclared`, `orphan-knowledge`,
  `knowledge-stale`, `stale-state`, `registry-drift` unregistered projects)
  previously matched scope and path waivers only against their first
  representative path — a zone `.env` could hide an in-scope project's
  `secret-outside-root` in `--root` runs (exit 0 instead of 2), and waiving one
  file silently waived every unwaived sibling in the same group. Targets are now
  partitioned by scope and waiver individually before aggregation.
- **Clean `knowledge-stale` path and strict waiver validation.** `knowledge-stale`
  now puts the real file path in `finding.path` (instead of appending
  `(updated YYYY-MM-DD)`), so file-level waivers and `plan findings` checklists
  work. `doctor.waivers` in `hub.yaml` now validates rule names against a single
  rule registry (`src/guster/rules.py`) — unknown names or `CTX-XX` IDs fail
  loud instead of silently doing nothing — and resolves relative waiver paths
  against the hub root instead of the caller's working directory.
- **Unified YAML subset helper (`yaml_lite.py`).** Inline `#` comments are now
  stripped consistently across `hub.yaml` (`paths`, `governance_docs`,
  `doctor.waivers`), `knowledge/v1` headers (fixing `see_also: []  # ...` copied
  from the shipped skeleton) and `register/v1` rows; `load_waivers` only enters
  `waivers:` inside a top-level `doctor:` block.
- **`apply` write boundaries cover declared zones and external hub sections.**
  Plans targeting files inside configured `zones` or schema-2 external hub
  sections are no longer refused at preflight.
- **CLI contract tightening & UX consistency (breaking for ignored flags).**
  - Non-scan commands (`zones`, `plan move`, `apply`, `hub`, `credentials`, and
    `init` for `--scope`/`--hub`) no longer silently accept ignored scan flags;
    `argparse` rejects them with exit 2.
  - `status --quiet` now suppresses output; fresh `status` no longer prints CHI
    twice; `auto_roots` banner still shows after `hub init` before `init --root`
    pins roots.
  - `check --json` now includes `"trend"`, matching `score --trend --json`.
  - `export --json` acts as `--format json`; unreadable or non-UTF-8
    `metrics.jsonl` no longer crashes `status` / `score --trend` / `check`.
  - Markdown report summary excludes workspace containers from the
    "projects without `.agents/`" count and omits the `.agents/` line in hub
    scope.
  - Bare relative pointers whose first segment exists in no anchor are now
    counted as `pointers_unverified` and surfaced in the Markdown report instead
    of vanishing silently after a directory move.
  - `is_indexed` disambiguates same-named files across subzones and tolerates
    Markdown `#anchor` and `"title"` link suffixes.
- **Archive-safe skill invocation & packaging cleanup.** Both `SKILL.md` files
  document `bash <plugin dir>/bin/guster` so installs from zip archives that
  clear the execute bit (`0644`) work out of the box; README adds `mkdir -p
  ~/.local/bin` and uninstall cleanup notes; removed the non-functional
  `pyproject.toml`.
- **Modular internal layout.**
  Consolidated `config.json` validation into `src/guster/config.py`, centralized
  rules into `src/guster/rules.py`, and split `util.py`, `discover.py`,
  `policy.py` and `cli.py` into focused modules while keeping top-level module
  exports backward-compatible.

## 0.9.8 — 2026-12-06

- **Unreadable directories are reported, not skipped.** Only the two file
  walks noticed one before, and only as a counter; every other probe read it
  as "not there" on newer Pythons and stopped the run with `Permission denied`
  on Python 3.9. Every probe and listing in the discovery stage now reports
  into one list, each directory once: the one `high` `scan-incomplete` finding,
  so `doctor`/`check` exit 2 until read access is restored, alike on Python
  3.9 and 3.14. It sits outside CHI; a scoped run counts its own directories.
  With the same rule: a readable but unsearchable directory is reported and no
  empty record is invented for its files; a root, zone or hub under an
  unreadable parent is refused as `<label> cannot be checked: <path>
  (<reason>)` (exit 1, was "does not exist" or `Permission denied`);
  `credentials` and `zones list` refuse an unreadable directory (exit 1)
  instead of an empty list or a count without it. Not scan results: a state
  directory that cannot be created still stops the command (exit 1), and an
  unreadable directory four or more levels below a project root under
  `.agents/tmp/` is not reported.
- **The ZCode payload ships `package.json`.** The plugin self-check compares
  the Codex, ZCode and package manifests. The ZCode marketplace payload is
  copied from the npm `files` list, which did not name `package.json`, so a
  marketplace install always reported two `high` `host-manifest-drift`
  findings. An installed 0.9.7 copy clears once its payload is rebuilt from
  this version.
- **Credentials in repositories the scan does not list as projects.** "Is
  this file tracked" is answered by the repository that encloses the file,
  found by walking up from it. A committed `.env` inside a tool repository in
  a zone or in the hub's `tools/` section, or inside a nested repository under
  a project that is itself a git root, was read as untracked and never raised
  `secret-in-git`. The lookup also no longer tries every scanned project for
  each credential file.
- **`type` given as a list no longer crashes.** A knowledge/v1 file with
  `type: [howto]` made `doctor`, `check` and `score` fail with a `TypeError`
  and an empty `--json` output. It is a `knowledge-format` finding that names
  the file.
- **`--scope hub` sees the sections declared outside the hub.** A section
  declared with an absolute or `~/` path was scanned and then dropped by the
  hub-scope filter, so `doctor --scope hub` reported a clean hub while the
  machine run reported the findings about the same files. Hub scope is now the
  hub directory plus its external sections.
- **`init --root` completes a config that has no roots yet.** `hub init`,
  `hub attach` and `zones add` write a `config.json` that carries only their
  own key, and `init --root` refused it as invalid, so those commands could
  only come after `init`. The config is completed with the given or the
  conventional roots and its other keys are kept. A corrupt config, a
  non-object, a bad `roots` entry or a bad `hub` entry is still refused.
- **Front-matter keys named like credentials are dropped at the source.** A
  scanned document's front-matter was stored whole in `registry.json`, printed
  by `scan --json` and, apart from five exact key names, exported. A key whose
  name contains password/passwd/pwd, token, secret, api/access/private key,
  authorization, credential or bearer (case and separators ignored) is
  removed before the record is written; other metadata and the fields derived
  from the header are unchanged.
- Docs: the quick start passes `--root <dir>` and says when it can be left
  out; the `roots` bullet describes the rootless-config completion; the health
  model names `scan-incomplete`; the Lite Hub section says hub scope includes
  external sections; the safety section mentions the front-matter filter.
- **Rollback restores a moved symbolic link as a link.** When a plan moved a
  symbolic link and a later operation failed, the rollback treated the moved
  link as the directory it pointed to and called `rmtree` on it, which refuses
  a symlink. The rollback stopped there: an earlier `write` stayed rewritten
  and the link stayed moved, with a "rollback also failed" error. A move now
  records that its source is a link and where it points; undo removes the
  moved link and recreates the source as a link. Moving a regular file or
  directory is unchanged.
- **register rows the reader skips are reported.** A register whose rows were
  indented by more than two spaces, or whose rows opened with a key other
  than `id`, parsed as zero rows without a word: `doctor` reported nothing,
  `scan` counted no registered project and `hub validate` said OK. A table
  that parses zero rows while containing such list items is now a `medium`
  `registry-format` finding that says how many items were not read and the
  expected shape. The reader is unchanged, and a header-only table stays
  quiet.
- **The hub's own `AGENTS.md` and `README.md` join the pointer check.** Both
  say that `guster doctor` verifies their paths, but the hub scan never
  registered them: a broken link in `<hub>/AGENTS.md` was not reported, while
  the same link in `knowledge/README.md` raised `broken-pointer`. They are now
  instruction artifacts like the knowledge index, in hub scope and in the
  machine-wide run. A hub whose root entry documents carry broken paths
  reports them from this version on.
- **A quoted date counts as declared.** `verified_at: "2026-12-05"` and the
  scaffolded register's own `updated: '2026-12-05'` were not recognized as a
  date declaration, so such a document fell through to the git date or mtime
  and could be reported stale. A single or double quote between the colon and
  the date is accepted.
- **`score --json --trend` prints one JSON document.** `--trend` appended its
  text block after the metrics object, so the output could not be parsed as
  JSON. With `--json` the last ten snapshots are the `trend` field of the
  metrics object. The text output is unchanged.
- **A corrupt registry baseline is reported by the run that replaces it.**
  The commands that evaluate findings (`doctor`, `check`, `score`, `export`
  and `plan findings`) rewrite `registry.json` before the policy runs, and the
  policy then read that fresh file as its baseline, so "Machine registry
  baseline is corrupt" appeared under `--no-write` only. The read failure is
  now captured before the overwrite and reported on the write path as the
  same finding; the file is still rewritten. `status` keeps its
  warning-and-rescan behaviour.
- **A damaged plugin manifest is a finding, not a pass.** The plugin
  self-check read each manifest with read and parse errors swallowed. A
  manifest that was invalid JSON, not a JSON object or without a `version` was
  left out of the version comparison, so `doctor` stayed at exit 0 while a
  deleted manifest was two `high` findings. Such a manifest is now one `high`
  `host-manifest-drift` finding that names the file and the reason, and it
  counts as no version in the comparison. Each manifest record in
  `registry.json` carries an `error` field, `null` when the file was read.
- Docs: the Lite Hub section, the hub skill and the guster skill's scope table
  say the hub's own entry documents are pointer-checked; the health model says
  a quoted date counts; the commands table says where `--trend` goes under
  `--json`; the safety section says a corrupt registry is reported by the run
  that replaces it; the plugin hosts section says what the manifest self-check
  reports; the format spec's CTX-04 accepts quoted values and CTX-10 names the
  row shapes that raise `registry-format`.
- **A relative `hub` in `config.json` is refused, not read two ways.** `scan`,
  `doctor` and the other commands that build a scan config accepted a relative
  `hub` and resolved it against the current directory — the registry recorded
  `hubcwd` — while `apply` refused the same config with "must be an absolute
  path". Both sides now apply one rule: a relative `hub` in the config is
  refused by every command with that message, and a relative `--hub` argument
  is made absolute before it is used, so the registry and the scoped state key
  no longer depend on the working directory.
- **`git-unavailable` says why git could not answer.** A missing git binary, a
  timeout and a non-zero exit were all folded into "could not be queried;
  tracked state and commit dates are unknown", with a suggestion to fix git
  access for the repository. Each project record now carries `git_error` (why
  `git ls-files` failed, `null` when it answered) and the finding names the
  cause per query: git not on the `PATH`, a timeout with its seconds, or the
  exit status with the first line of git's error output. It claims only what is
  missing — tracked state where `git ls-files` failed, commit dates alone
  where only `git log` did, in which case SIR is unaffected — and suggests
  installing git when that is the cause. `git log` output is decoded with replacement instead
  of strictly, so a path that is not valid UTF-8 (with `core.quotePath` off)
  no longer stops `doctor`, `check` and `score` with a codec error. The rule
  name, the severity, the exit codes and both timeouts are unchanged.
- **`guster credentials` no longer scans the machine.** It ran a full scan and
  rewrote `registry.json` to print a table that comes from one file: on a
  60-repository fixture that was 60 git processes, and with `--root` the
  machine-wide `registry.json` was replaced by a project-scoped table. It now
  reads `~/.agents/credentials/registry.md` alone. The output is unchanged.
- **`read_text(limit)` reads only what the limit allows.** It read the whole
  file and then sliced it, so reading one million characters of a 419 MB JSON
  artifact cost about 840 MB of resident memory. It now reads `limit`
  characters off the file handle with the same decoding and newline handling
  (1.8 MB on the same file); a call without a limit is unchanged.
- **`--no-write` writes nothing and takes no lock.** `scan`, `doctor`, `score`
  and `check` with `--no-write` still created `plans/`, `backups/` and `.lock`
  under the state directory, held the lock for the whole scan, and exited 1 on
  a read-only state directory or HOME. Such a run now creates no directory and
  takes no lock: it reads the baseline when one is stored, then scans. The
  write path is unchanged.
- Docs: both skills say where the CLI lives — `bin/guster`, two levels above
  the SKILL.md, or the full path when `guster` is not on the `PATH`. The README
  states the git prerequisite, the absolute `hub` rule, what `git-unavailable`
  reports, that `credentials` reads one file, and what a `--no-write` run
  leaves behind.
- **A rolled-back `write` leaves no empty directories.** A `write` whose
  target parents did not exist created them, but only the file was recorded
  for undo: when a later operation failed, the rollback removed the file and
  left every new directory behind. The parents are now recorded ahead of the
  write, as a `move`'s destination directories are, and removed once the file
  is gone.
- **`plan.schema.json` says what an `id` may be.** `apply` refuses an id with
  a space or a path separator, while the published schema accepted any
  non-empty string, so a plan that passed a schema check was still refused at
  the dry-run. The schema's `id` now carries the same pattern the CLI
  enforces.
- **The example in a plan contract error is a complete plan.** It showed
  `version` and `operations` only, so a plan written after it was refused
  again for the missing `id`, `created_at`, `title` and `notes`. The example
  carries all six required keys, uses absolute path placeholders and satisfies
  the contract itself; the reformat playbook names the six keys too.
- **`init --project` lists each operation once in a dry run.** The eight
  operations were printed twice.
- **Files a first run creates are 0600.** The first-run `config.json`,
  `metrics.jsonl` and the config backup that `hub attach` writes before it
  changes the hub path were created with the umask default, while
  `registry.json`, `findings.json` and the plans were 0600. A `write` that
  creates a new file inside the state directory, an appended metric line and
  the backup now create the file 0600; an existing file keeps its mode.
- Docs: exit code 2 also covers a command-line usage error, which announces
  itself on stderr (README, README_CN and the skill); `init` creates the
  state directory and its config, and the `.agents/` layout is
  `init --project`'s; the three `hub init` path arguments accept Hub-relative
  paths only, and an external section is declared by editing `hub.yaml`; the
  plugin's agent instructions say that `export` always writes a report.
## 0.9.7 — 2026-11-26

- **Hub sections stop at nested repositories.** The hub walk over the project
  state root, `register/`, `handoff/`, `reports/`, `output/` and the knowledge
  subzones no longer descends into a directory that is itself a git root, and
  a project's instruction-file walk stops at a nested repository the same way.
  A repository checked out inside a hub section is a project with its own
  scan, never hub state or knowledge. On a hub whose project tree holds
  checkouts this removes almost the whole scan — in one such hub
  `doctor --scope hub` went from about 27 seconds to under half a second and
  the registry from about 16 MB to 0.1 MB — and takes the pointer findings
  about those repositories' `AGENTS.md` out of the hub report. To audit a
  nested repository as a project, add its parent directory as a root.
- **`guster init --root` adds a root on an initialized machine.** It used to
  print `APPLIED` and exit 0 while leaving the directory out of the config,
  which made the `registry-drift` hint that names it a dead end. The directory
  is merged into `roots` (deduplicated by resolved path, so `~/code` and its
  absolute spelling are one root); other config keys and the spelling of
  existing roots are untouched, a root that is already configured says so, and
  an invalid config is still refused.
- **The owning repository answers "is this file tracked".** When a scanned
  root carries a project marker and holds repositories of its own, a tracked
  `.env` inside one of them was judged against the outer container and read
  as untracked, so `secret-in-git` never fired. The nearest enclosing git root
  answers now.
- **Wider credential detection.** `.env` variants (`.env.local`,
  `.env.production`, ...) are credential files, with `example`, `sample`,
  `template` and `dist` placeholders excepted. The host-config key pattern
  reads JSON spelling (`"ACME_API_KEY": "..."`) as well as TOML and YAML; the
  key vocabulary is unchanged. A token shorter than 16 characters is masked as
  `****` instead of being reproduced in full by a first/last reveal.
- **The documented registry row works as printed.** Backticks around a table
  cell are formatting now; copying the README example used to raise
  `secret-missing` and count the declared file as undeclared.
- **register/v1 parsing.** A block-style list anywhere in a row no longer
  swallows the keys after it (`spec.path`, `as_of`, `status`), a sub-mapping
  under `spec` no longer overrides `path`, and an inline `spec: {path: ...}`
  is read. A flow-style row (`- {id: ...}`) is reported through
  `registry-format` instead of parsing as zero rows.
- **Writes keep file permissions.** `apply` and the scaffolds handed back
  every file as 0600, which dropped the executable bit of a rewritten script.
  An existing file keeps its mode and a new one gets the umask default. Guster
  state files stay 0600; the JSON export is written like a report.
- **Rollback and plan contract.** A `move` that creates destination
  directories records them for undo, so a rolled-back hand-written plan leaves
  no empty directories behind. A `manual` op's `path` is free text, as
  `schemas/plan.schema.json` states; only `mkdir`, `move` and `write` need an
  absolute path. `GUSTER_EXTRA_SKILL_ROOTS` directories must be absolute.
- **Command face.** `status` rescans with a warning when the cached registry
  has an unexpected shape instead of failing with a traceback, and
  `status --json` carries `zones`, `unconfigured` and `auto_roots`.
  `credentials --json` includes `parse_warnings`. `zones add`/`remove` blame a
  relative path on the argument. A dry run says `would apply` instead of
  `applied`. The stale-state checklist lists every stale document, and the
  unscanned-row hint names `guster init --root <dir>`.
- **Capped findings are announced.** `secret-in-git` is listed for the first
  20 files and each pointer rule for the first 100; the rest collapse into one
  info `finding-cap` that names the total. The cap is computed after scope
  filtering and waivers.
- Docs: a scoped report omits the dimensions outside CHI instead of labeling
  them; `zones add`/`remove` and the root-adding `init` are listed as writers
  of Guster config; the scaffold tree no longer lists `.agents/plans/`, which
  the scaffold does not create; the scaffold `.gitignore` ignores `.agents/`;
  the tools index drops the retired profile wording; the hub schema
  description no longer names a removed metric. The pip console entry is
  removed — the wheel never carried the templates, schemas or skills, so the
  installed command could not scaffold a hub.
## 0.9.6 — 2026-11-23

- **Legacy hub layout names removed from the scanner.** The hub scan still
  compat-scanned six directory names carried over from an early private layout —
  `provision/`, `manuals/`, `cron-tasks/`, `openspec/`, `archive/` and the
  `Human Output/` alias of `output/` — which no documented layout creates. The
  scan now covers exactly the documented sections: the configured project state
  root, `register/`, `handoff/`, `reports/`, `output/`, `.agents/plans/` and
  `strategy.md`; other hub directories are not scanned. `provision/` also leaves
  the FRS state prefixes, so the freshness denominator and the scan agree. A hub
  that keeps content under one of the old names moves it under a documented
  section (state documents: `register/` or the project state root).
- Docs: the pointer-check skip rule is described by pattern (`draft-NNN.md`,
  `report-YYYY-MM-DD.md`, `0X-xxx.md`) instead of one hub's file names.

## 0.9.5 — 2026-11-19

- **apply/plan safety hardening**: plans are validated for schema
  equivalence before execution, path boundaries keep every operation inside
  its intended root (paths are resolved first, so a symlink cannot smuggle
  a write past the boundary into the allowed roots), the legacy `pointer`
  operation is removed from the executor, backups can no longer be
  overwritten by a later plan, and a failed `mkdir` rolls back with the
  rest of the plan.
- **Drift baseline fixed**: the machine↔disk drift check compares against
  the registry captured *before* this scan overwrites it (the old code read
  the file back after its own write, so write-path runs never saw drift);
  a corrupt baseline is a visible finding instead of a silent skip.
- **Crash fix**: `sk-`-shaped tokens no longer crash the scan.
- **Index shape recognition**: llms.txt-style index forms are recognized for
  index coverage.
- **Removed command surface** (breaking): the `upgrade` subcommand, the
  `plan init` subcommand, the explicit `--dry-run` flag and the `--home`
  flag are gone. DRY-run-by-default and `--yes` semantics are unchanged;
  `guster init --project <path>` replaces `plan init` for scaffolding.
- **`hub init` preflight exits 4**: a plan refused at preflight (non-empty
  target, bad type) now returns exit code 4, aligned with `apply`/`init`.
- **CLI polish**: `score --fail-under` failures emit a JSON error envelope
  under `--json` (exit 2 unchanged); `init` refuses an existing broken
  `config.json` instead of returning a success-shaped no-op;
  credential-registry warnings no longer echo the broken row's text.
- **Documentation alignment and skill simplification**: the docs describe
  the current architecture only (hub schema 2 declarative paths, five FRS
  state prefixes, scaffold-shaped placement tree, CTX-09 date-key list,
  credential-registry precondition); legacy directory names are marked as
  compat-scan-only; the `guster` skill is compressed to 150 lines and the
  reformat playbook to 75 without dropping commands, workflow, gates, exit
  codes or rule IDs.

## 0.9.4 — 2026-11-19

The hub contract is updated and the format spec gains its first
structured-knowledge contract. The plugin still ships no organization policy —
it discovers what exists and validates what files declare.

- **Root README.md is optional** (relaxation): required root files are now
  `AGENTS.md` + `hub.yaml`; an existing root README.md stays untouched (no
  check depends on it), and `hub init` still scaffolds one.
- **Hub scan alias `output/`** joins `Human Output/` (kept as the legacy
  alias) for evidence/deliverables directories.
- **Knowledge subzones are discovered, not enumerated**: the scanner no
  longer hardcodes `general/` + `projects/` + `workgroups/` under the
  knowledge root. Every first-level directory (`machines/`, or anything) is
  scanned as knowledge and index-checked against `knowledge/README.md`.
  Strict validation now index-checks `.yaml`/`.yml` notes, not only `.md`,
  and only requires the knowledge root plus its README — no specific subzone
  names.
- **CTX-10 becomes register/v1** (breaking, spec_version 2): the hub's human
  project table moves from `projects/_registry.md` (markdown table) to
  `register/projects.yaml` — a `schema: register/v1` + `kind: projects` +
  `updated:` header with one row per project (`id`, `status`, `as_of`,
  `name`, `spec.path`). `hub init` scaffolds it; validation requires it; the
  three-way drift diff (machine table ↔ register ↔ disk) and the entry
  counter follow. New `registry-format` finding: wrong `schema`/`kind`, duplicate ids,
  missing `spec.path` or non-date `as_of`/`status` (a missing `updated`
  date is caught by strict `hub validate`, not by the finding).
- **register/v1 shape errors fail loud**: a register whose body carries
  column-0 `id:`/`name:` mapping keys but parses zero `- id:` rows (the flat
  single-project map) now raises `registry-format` instead of silently
  validating nothing. `hub validate`'s `updated:` check is strict ISO at the
  same time — `2026/1/5` no longer passes, only `2026-01-05`.
- **register/v1 vocabulary clarified**: `status` adds `on-hold`; `as_of` is
  optional (checked when present); `name` is optional and never validated;
  `spec.path: ./` is the legal placeholder for a row that owns no directory
  of its own; unknown row keys and `spec` subkeys are ignored and never
  validated — the vocabulary only grows, semantics change only on a
  spec_version bump. Another register/ YAML declaring register/v1 with a
  foreign `kind:` gets an info finding: accepted as register data, never
  validated.
- **CTX-11: the knowledge/v1 contract** (new, opt-in): a YAML knowledge file
  that declares `schema: knowledge/v1` gets strict checks — required metadata
  (`id` = file stem, `type` required with vocabulary, optional in-vocabulary
  `status`, non-empty `topic`,
  YYYY-MM-DD `as_of`/`updated` with `updated` ≥ `as_of`), `see_also` bare-id
  cross-references resolved against the knowledge root, one-id-one-file, and
  a 90-day freshness SLA for active `state`/`index` files. Plain notes are
  never touched. Findings: `knowledge-format`, `see-also-broken`,
  `duplicate-knowledge-id`, `knowledge-stale`.
- **knowledge/v1 typos stay visible**: a knowledge file that declares a
  `knowledge/*` or `register/*` schema other than knowledge/v1 reports an
  info finding instead of silently opting out of every check, and a
  `see-also-broken` reference whose file exists without the v1 header says
  so in the finding. CTX-02 accepts an equivalent two-column markdown index
  (backticked path + topic). The hub scaffold gains an all-commented
  knowledge/v1 skeleton (`knowledge/general/knowledge-v1-skeleton.txt`) and
  the register template a commented example row.
- **Dependency-free metadata parsing**: `parse_yaml_head` /
  `parse_register_rows` read only the column-0 metadata face of YAML files
  (scalars, one inline list, nested `spec.path`); the prose body is never
  parsed, so the plugin still runs on a stock Python install.
- All CTX-11/registry-format findings stay outside CHI (the registry-drift
  discipline), so health scores remain comparable across the upgrade.
- **`plan move` stops writing pointers** (breaking for plan outputs): the
  plan is mkdir + move with a backup; the automatic `<name>.moved.md`
  transition pointer at the old location is gone. It outlived its
  referencers, re-triggered `misplaced-artifact`, and read as reversible
  after the source was gone — update the referencers in the same pass
  instead.
- **`guster link` removed**: the standalone pointer listing duplicated what
  `doctor`'s `broken-pointer` finding already reports. The command, its
  exit-code row and the report hint are gone.
- **Zone and hub `profile` retired**: `zones add --profile` is gone and
  `config.json` zone entries are `{path}` only (a legacy `profile` key is
  tolerated and ignored); `hub.yaml` loses `profile` (a leftover key is
  ignored, and unknown top-level manifest keys no longer fail the JSON
  Schema — local extensions validate too).
- **GCR leaves every output**: after 0.9.3 made it reported-only, the
  governance metric is deleted — no `metrics.gcr`, no report footnote. The
  `hub.yaml` `governance_docs` declaration and the `governance-overlap`
  finding (more than 4 framework docs) stay.
- **Score output says what it measured**: a CHI that cannot be computed
  prints how many dimensions were (`n/a / 100 (5/7 dims scored)`), trend
  lines render `n/a` instead of `None`, and the output points at
  `skills/guster/reference/metrics.md` for definitions and targets. The
  machine-scope summary labels its skills line "(user-level roots only)",
  `guster init`'s dry run lists the files it would create, and finding
  paths resolve to one spelling (`/private/tmp` vs `/tmp` no longer mix).
- **Templates and both SKILL playbooks rewritten for the register (the
  new-project onboarding step now drafts a register/v1 row); `project cards`
  vocabulary retired across docs.
- **Migration from 0.9.3**: create `register/projects.yaml` (header:
  `schema: register/v1`, `kind: projects`, `updated:` date; then one row per
  project), delete the old `projects/_registry.md`, and re-run
  `guster hub validate`. Until then `hub attach`/`hub status` refuse the hub
  and doctor reports `registry-drift: Hub has no register/projects.yaml`.

## 0.9.3 — 2026-11-18

The honest-third-party release: no measurement ships with a built-in list of
the author's own documents, no version drift can hide between the CLI and the
manifests, and no flag pretends to do something it does not.

- **GCR is configured, not hardcoded** (breaking for the metric): the
  governance complexity ratio counted five fixed framework doc names that only
  exist in the original author's hub, so every third-party install measured
  `0` and still looked scored. The list is now the hub's own `governance_docs`
  key in `hub.yaml` (added to `schemas/hub.schema.json`); a hub that declares
  no list reports GCR as `n/a` through the same empty-evidence rule as every
  other dimension. `scores.gcr` no longer exists in any output — GCR was
  documented as "reported, never scored", and now the JSON agrees. The
  `governance-overlap` finding (more than 4 framework docs) still fires when
  the list is declared.
- **`upgrade` compares the CLI too**: the command only diffed the three
  manifests against each other, so a CLI that drifted from all of them stayed
  green. The CLI `__version__` is now part of the comparison set and any
  disagreement exits 2; `--json` reports a `versions` object (`cli`, `codex`,
  `zcode`, `package`) instead of the old `manifests` map.
- **`export --format json` writes only the JSON report** (behavior change):
  it used to write the Markdown report unconditionally and add a `.json`
  sibling; with `--format json` the Markdown file is no longer produced.
  `--format md` (the default) is unchanged.
- **Removed the dead `score --write` flag**: `cmd_score` never read it —
  writing metrics is the default and `--no-write` is the real opt-out.
- **`.release-gate.json` left public tracking**: the local release-gate
  allowlist now lives in the gitignored `.agents/` directory; the gate tool
  reads it from either location.
- All five version sources (CLI, `pyproject.toml`, both plugin manifests,
  `package.json`) realigned at 0.9.3.

Notable changes. Earlier history is in `git log`.

## 0.9.2 — 2026-11-18

- New icon: a 1-bit pixel directory-tree base patrolled by four glowing
  sparks — the audited-order home with agents shuttling between levels.
  Part of the shared pixel family across the six plugins; no code changes.

Notable changes. Earlier history is in `git log`.

## 0.9.1 — 2026-11-14

The format-spec release: the context format contract is now externally
deliverable — schema-checked in the editor, sourced to open conventions, and
stated in attributable vocabulary.

- **JSON Schema contracts**: `schemas/hub.schema.json` and
  `schemas/plan.schema.json` (draft 2020-12, derived from the code that
  reads and writes each format) pin the `hub.yaml` manifest and the plan
  JSON. The scaffolded `hub.yaml` ships a yaml-language-server modeline on
  its first line, so the VS Code YAML extension validates it with zero
  configuration, and an agent hand-writing a batch plan has the exact field
  contract to check against before the `apply` dry-run.
- **CTX-09 optional keys**: a note header may carry `name` and `description`
  (the one-fact-per-file shape inspired by the Claude Code memory tool) and
  `superseded_by`, the path or stem of the note that replaced this one — pure
  metadata, never part of the pointer scan, no new finding. The naked-pointer
  scan now skips front-matter, so `superseded_by` values are not misread as
  naked pointers. `spec_version` stays 1.
- **Open conventions, sourced**: the spec's conventions section now states
  AGENTS.md as an open format (nearest-wins nested discovery, the same
  narrow-never-contradict discipline as CTX-01, plus the
  `ln -s AGENTS.md CLAUDE.md` recipe) and YAML front-matter as the de-facto
  standard Jekyll, Hugo and Gray Matter share.
- **README positioning**: both READMEs gain a schema-contracts chapter, the
  conventions sourcing, a compact prior-art section (Cline Memory Bank,
  Claude Code memory tool, Letta, Mem0, Zep — inspired-by wording
  throughout), and the Anthropic vocabulary (structured note-taking,
  'just in time' context, context rot, compaction); the project tree lists
  `schemas/`. English and Chinese stay semantically aligned.

## 0.9.0 — 2026-11-14

The "installed and fully usable" release: the new-user journey is closed end
to end — first run, configuration, onboarding a project, and the patrol loop.

- **First run without a config**: guster probes the conventional roots
  (`~/Projects`, `~/code`, `~/dev`, `~/src`), scans hits under an
  "Unconfigured" banner telling you to run `guster init`, and fails loud
  (exit 1, pointing at `init --root`) when none exists. The silent fallback
  to scanning the whole home directory is gone. `init` now writes the
  detected roots instead of hardcoding `~/`; a bare `init` with no candidates
  requires `--root`.
- **`guster check`**: `scan` → `doctor` → `score --trend` in one pass, one
  report; the exit code carries the doctor semantics (2 high, 3 critical).
  Human-driven patrol only — no scheduled runs.
- **`guster zones list|add|remove`**: manage the machine zones in
  `config.json` with the same fail-loud validation as the rest of the config.
- **Config validation is uniform**: `roots` must be a list of existing
  absolute paths (a bare string is a type error, never a list of characters),
  `roots: []` is rejected, as are relative paths, missing zone directories
  and a `hub` that is not a directory.
- **Default hub de-privatized**: nothing defaults to a private layout anymore;
  without a config there is no hub and the banner says so. `hub status`
  prints "no hub attached" and exits 0; `--hub` pointing at a non-hub
  directory is a `hub-manifest-missing` finding instead of a silent clean
  report. Hub wording: "missing" → "absent".
- **Registry drift (CTX-10)**: the machine table (`registry.json`), the hub's
  human table (`projects/_registry.md`, read through its path column) and the
  git roots on disk are three-way diffed; dead rows, unscanned rows and
  unregistered projects are findings, never a CHI dimension. `host:/path`
  remote rows are counted apart.
- **Data safety**: state writes are atomic (tmp + `os.replace`) and serialized
  by an flock on `<state_dir>/.lock`; `--no-write` genuinely suppresses the
  state file of `scan`, `doctor`, `score` and `check`; a corrupt registry
  warns and rescans instead of silently self-healing.
- **Freshness and dates**: `verified_at` is the canonical date key; English
  prose keys (`Last updated:`/`updated:`) join the Chinese family; without a
  declared date the ladder falls back to the last git commit and then to file
  mtime (labeled in the raw column). Index matching requires the backtick
  form, so `a.md` no longer hits `data.md`.
- **Credentials**: rows with too few columns raise parse warnings instead of
  vanishing; `guster credentials` prints bilingual scope labels; the fixed
  9-column order is documented with a copyable sample (README and spec).
- **Plans and recovery**: a bad plan reports the expected schema shape;
  `.moved.md` pointers carry a `verified_at` date; only the newest 10 plan
  backup directories are kept; a failed apply rolls back automatically, and
  if the rollback itself fails the error names the backup directory for
  manual recovery (there is no separate rollback command — the README now
  says exactly this).
- **Skill**: new "New project onboarding" playbook (inventory roots/zones →
  propose placement → user confirms → create + `init --project` → draft the
  CTX-10 registry row → `scan`/`doctor` close the loop; git operations follow
  the user's own git conventions). Waivers now state explicitly that a waiver
  greens the gate, not the score. "Company repository" wording is replaced by
  the mechanism: tracked files you do not own or have no authority over.
  Private skill references are gone.
- **Docs**: README/README_CN gain a roots-and-zones configuration chapter
  (including `scan_max_depth`), the `check` command, a full exit-code table
  (0–4, shared with the skill), and the four fixed inaccuracies (backups
  manual recovery, five state files, `export`'s default output path, the
  credential sample row). Hub templates emit `verified_at` dates. The main
  `guster --help` carries a one-line epilog about state writes and exit codes.

## 0.8.0 — 2026-11-14

- **Declarative hub contract (schema 2)**: `hub.yaml` sections are now
  declared, not prescribed. A schema-2 hub declares what it has — only
  `knowledge` and `projects` are mandatory — so a hub without a `tools`
  section validates instead of failing. Declared sections may point outside
  the hub with an absolute or `~/` path (validated for existence, not
  containment). Schema-1 manifests behave exactly as before.
- **Machine zones with governance profiles** (`config.json` `zones`):
  `{path, profile}` entries describe tool areas that are not repositories.
  The `light` profile scans AGENTS.md/README.md entry docs (pointer health,
  freshness) and `.env` secrets without demanding `.agents/` slots — a
  non-git tool layer is governed without pretending each tool is a project.
  Registry and `status` carry the zone summary; bad zone config fails loud.
- **Tool entry docs join pointer checks**: artifacts of kind `tool` (hub
  tools sections and machine zones) are now pointer-scanned like other entry
  documents; previously only their AGENTS.md was seen.
- Pointer scan cap raised from 200 to 500 files per run.
- `status` warns when the cached registry was written by a different CLI
  version, and prints declared zones.
- Default workspace roots no longer include the private `~/ZCodeProject`;
  candidates are the `IdeaProjects` and `Projects` directories under home (config overrides).
- `hub init` template now emits a schema-2 manifest.

## 0.7.4 — 2026-11-12

- **CTX-09 opt-in now wins over malformedness** (`parse_note_header`): a
  header that never declares `type:` can no longer report
  `note-header-malformed`. Previously the parser bailed out as malformed
  before reaching the `type:` gate, so legacy prose notes that merely open
  with `---` (unclosed fence, prose inside the fence, a `----` opener, plain
  non key:value lines) were flagged against the documented contract. The
  opening fence is now strictly `---` (the same rule `parse_frontmatter`
  applies), and only headers that opted in can be malformed.
- Note headers parse literal/folded block scalars (`updated: |` with an
  indented block, `>` folded), aligning `parse_note_header` with
  `parse_frontmatter` — a legal block-scalar date was previously reported
  as a malformed line.
- **Apply rollback leaves no lying artifacts**: a `move` with a `.moved.md`
  pointer now registers the pointer write in the undo list — a pre-existing
  pointer is backed up and restored, a freshly written one is deleted — and
  fresh `write` targets register an undo entry too. A failed batch now
  restores sources, removes destinations, pointers and fresh writes, matching
  the documented "backs up every touched path and rolls back on failure".

## 0.7.3 — 2026-11-11

- **Legacy context reformat playbook** (`skills/guster/reference/reformat.md`):
  step-by-step guidance for bringing a scattered, pre-spec context site under
  the format contract — the piece the 0.7.0 spec lacked. Four passes:
  inventory and classify (doctor findings as the worklist, one destination
  class per artifact, duplicates pick a canonical copy), placement first
  (`plan init` for the slots, `plan move` or one hand-written batch plan —
  apply backs up every path and rolls back), content second (the CTX symptom
  → transform table: index lines, naked paths to links, date lines, duplicate
  to pointer card), then verify (`doctor` zero new findings, `score --trend`
  before/after). Principles are explicit: meaning-preserving (no invented
  facts), classify-before-touch (garbage is proposed for deletion, not
  formatted), placement before content (paths final before pointers are
  written). Deletions and distillations ride the classification table for
  user approval; company-tracked files are never migration targets.
  Lessons from two real projects — search referencers by stem before moving,
  override shape-based slot suggestions by classification, delete `.moved.md`
  transition pointers after referencers update — are folded into the playbook.
- SKILL.md wiring: trigger phrases for scattered/legacy context, a
  "Reformatting legacy context" section, and the reference entry.

## 0.7.2 — 2026-11-09

- **CTX-09 structured note headers** (opt-in): knowledge notes may carry YAML
  front-matter following the Obsidian properties convention — the interchange
  format Foam/Quartz/Logseq also accept, so guster defines no schema of its
  own. A header that declares `type:` is machine-checked (`note-header-malformed`):
  it must parse and carry a machine-readable date (`updated`/`date`/`lastmod`/
  `created`, YYYY-MM-DD), and the note's body then joins the CTX-03 pointer
  scan so a pointer card's truth links are verified. Truth sources live in the
  body as ordinary links, never as invented header keys. Legacy prose notes
  without `type:` are unaffected.

## 0.7.1 — 2026-11-09

- Fixed the placement tree in `reference/framework.md`: the three arrows for
  status/proof/durable-understanding questions pointed at the wrong plane
  numbers (4/5/6 instead of 5/6/4), contradicting the plane definitions in the
  same file.
- Documentation now teaches bare commands instead of the no-op flags
  `score --write` and `init --home`: the flags are still accepted for existing
  scripts, but writing metrics and initializing the state home are the defaults
  with or without them (README, README_CN, AGENTS.md, SKILL.md, doctor's
  next-action hint.

## 0.7.0 — 2026-11-09

- **Context format spec v1** (`skills/guster/reference/spec.md`): the format
  contract behind the metrics, written down and versioned — eight rules
  (`CTX-01..08`, markdownlint-style stable IDs) covering instruction files,
  indexes, pointers, dates, slots, single-source, skill metadata and
  credentials, each naming the finding that enforces it. Follows open
  conventions: `AGENTS.md` (agents.md) for instruction files, llms.txt-shaped
  link indexes, stable rule IDs. The skill cites it when writing or moving
  context assets; project and hub scaffolds now state the pointer rule.
- **New finding `naked-pointer` (medium)**: file paths left outside a markdown
  link or code span in an instruction or index document are reported — until
  now such paths were invisible to the pointer check, so a broken link written
  in prose never fired. Directory references in prose are deliberately not
  flagged. Advisory only: no CHI dimension changes, scores stay comparable.
- `metrics.raw.naked_pointers` counts the new finding; the guster skill
  workflow adds a post-apply `doctor` pass and triggers on 上下文格式/格式规范.

## 0.6.1 — 2026-11-05

- **Workspace and group roots are no longer scored as projects.** A directory
  that holds other scanned projects (a per-user workspace root, a per-group
  checkout root) carries group-level `AGENTS.md` files but is not a project: counting it
  inflated `Projects:` and turned one container's partial `.agents/` into a
  permanent placement failure. `registry.json` marks `container`, PCR/ICR skip
  them, and the report reads `Projects: 62 (workspace containers: 2)`.
- **PCR explains itself.** The raw column breaks a shortfall into extra
  top-level entries / missing slots / missing index. "9/41 · 25 extra entries"
  is actionable; "21.4%" alone reads like a crisis.
- Two boundaries are now written down instead of being implicit, so they stop
  coming back as "bugs": PCR's denominator is adopters only (a repo whose sole
  context asset is one well-placed `AGENTS.md` has nothing to place — demanding
  six empty slot directories there would be structure theater, and
  `<repo>/skills/` is product source in a skill repository, not unplaced
  context), and SIR does not scan arbitrary file content for token shapes (the
  release gate owns that; SIR only claims host configuration it actually read).

## 0.6.0 — 2026-11-05

Measurement honesty pass. Every change below removes a case where the score
claimed knowledge it did not have.

- **An empty denominator is now `n/a`, not 1.0.** A dimension with no evidence
  is dropped and the remaining weights are renormalized; a scope with no
  evidence reports `CHI: n/a`. This reverses the 0.5.5 behavior ("empty
  denominators still print `0/0` and score 1.0"), which let a scope with fewer
  artifacts outrank a measured one. `project`/`group` CHI therefore drops when
  their denominators are empty, and scores are no longer comparable across
  scopes with different coverage. RBR follows the same rule per component: a
  missing entry file is not a perfect budget.
- **Git probe failures are loud instead of clean.** `git ls-files` and
  `git log` returning an error used to look like "no tracked files" and "no
  commit dates": credentials read as isolated and state documents read as
  undated. Both now return `None`, surface as a new `git-unavailable` finding,
  and SIR counts the affected credentials as unverified. `registry.json`
  records `git_state` per project.
- **SIR stops punishing registered credentials.** The numerator is now
  unregistered-outside + tracked + unverified + inline, so a file declared in
  `~/.agents/credentials/registry.md` no longer costs points; previously 30 of
  31 in-place company `.env` files were counted as failures while the matching
  finding was suppressed. The `secret-outside-root` finding and SIR finally
  share one definition.
- **Dates are read where a freshness claim actually lives.** A filename date
  must open the name (`2026-11-05-x`, `20261105-x`); `ticket-20261105-notes.md`
  no longer counts as today's work. `最后更新` is matched in the first 40 lines
  only, so prose mentioning another file cannot date this one.
- **PHR sees directory pointers** (`knowledge/general/`) and resolves paths
  against the enclosing repository root, so `.claude/CLAUDE.md` and
  `.agents/README.md` stop reporting root-relative links as broken. The report
  states when the 200-file pointer cap narrowed the scan.
- **RBR probes the host that is actually installed.** It used to read
  `~/.zcode/AGENTS.md` only; a DSH-only machine measured 0 bytes and scored
  full marks. It now sums the entry files that exist, deduplicated by real path.
- **Wider credential detection, same read-only boundary.** `.env` discovery
  goes two levels deep instead of one, and inline detection covers `api_key`,
  `secret_key`, `auth_token` and `sk-…` shapes besides `Bearer`. Values stay
  redacted and are never printed.
- **ICR requires a non-empty index**: an empty `README.md` no longer counts as
  indexing `.agents/`.
- **`status` reports a snapshot instead of mixing two scans.** It used to run
  fresh policy against a cached registry; it now prints the cached registry plus
  the last `metrics.jsonl` entry, and says so.
- **`score --fail-under N`** turns CHI into an opt-in gate (exit 2). `score`
  still exits 0 by default.
- **`metrics.jsonl` records the scope and both value sets** (raw `metrics` and
  capped `scores`), so a trend line no longer mixes a budget ratio with a score.
- Knowledge files up to 8 MB are hashed (was 2 MB); oversized ones are counted
  in `knowledge_unhashed` instead of silently skipping single-source checks.
- The report now prints how many projects have no `.agents/` directory, which
  dimension had no evidence, and when the pointer scan was truncated.

## 0.5.5 — 2026-11-05

- FRS now counts state documents under the hub project root (`projects/`),
  `handoff/`, `provision/` and `.agents/plans/`, not only `kind: state`.
  Project `.agents/plans/*` therefore enters the FRS denominator, so a project
  or group with a stale plan loses freshness points instead of reporting
  `100.0 (0/0)`. Plans use the existing 90-day rule: a declared
  `verified_at`/`最后更新` or filename date, otherwise the last git commit of the
  repository that owns them. Stale-state findings now point at the offending
  in-scope document, so a project/group report explains the lost points instead
  of filtering the finding out as hub-level. Empty denominators still print
  `0/0` and score 1.0.
- `doctor --scope hub` reports the project cards known to the hub
  (`Projects: 3 (scanned roots: 0)`) instead of the number of scanned roots, and
  omits the empty `Workspaces:` header line when the scope has no workspaces.

## 0.5.4 — 2026-11-04

- Removed three skill sub-pages that nothing pointed at: `init/SETUP.md`,
  `use/OPERATE.md`, `test/SELFTEST.md`. `SKILL.md` carries the workflow itself;
  the sub-pages had drifted and were never loaded.

## 0.5.3 — 2026-11-04

- `doctor` reports exactly the dimensions that enter CHI for the run's scope.
  `--scope hub` no longer prints RBR/PCR/SIR rows it never scores, and the
  always-informational GCR value is labeled `Not counted in CHI`.
- `project` and `group` runs now apply one boundary to artifacts and findings:
  hub knowledge, hub state documents and the machine-level local wiki no longer
  sit in ICR/FRS/PHR denominators while their findings are filtered out. A
  denominator now only contains documents that can raise an in-scope finding,
  so those scopes no longer inherit a score from out-of-scope health.
- Removed the unused `templates/` file skeletons and `schema/*.json`: nothing
  read them, and the project `AGENTS.md` / `.agents/README.md` text already
  lives in `planner.py`. `templates/hub/` is the only shipped template set and
  `package.json` no longer ships `schema/`.

## 0.5.2 — 2026-11-04

- Bad plan files no longer crash: a non-object plan, a malformed operation, or an
  unreadable plan path fails through the `[guster] ...` / plan-error output and a
  non-zero exit.
- `guster apply --dry-run` is accepted as the documented explicit dry run and is
  rejected when combined with `--yes`.
- A missing `--root` workspace and an unreadable or non-object Guster config now
  fail loud instead of silently scanning defaults.
- Pointer health counts each target once per file, so a link whose text is also
  inline code is no longer double-counted.
- Project `.agents/README.md` and hub knowledge indexes are now actually
  pointer-checked; the filter listed them but they were never scanned.
- A refused `apply`, `init` or `hub init` prints `FAILED` instead of `APPLIED`.
- The home directory is no longer classified as a project just because it holds
  the user-level `~/.agents/`; a fresh `init --home` setup scores clean.
- The setup skill points at the shipped `skills/` directory.

## 0.5.1 — 2026-11-03

- Added reasoned `doctor.waivers` and precise pointer checks.
- Fixed double-counting of linked wiki files and OpenSpec state.
- Added `GUSTER_EXTRA_SKILL_ROOTS` for additional skill hosts.
