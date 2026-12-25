# Changelog

## 0.4.1 (2026-12-14)

Checker and protocol fixes from a review of 0.4.0. no-git mode can no
longer read or write outside its target, three checks close (a single
file target that disappeared, a files count that did not add up, and an
impossible calendar date), and the skill text states the failed-round
revert command and the limits the checker enforces. Exit codes and the
ledger format are unchanged.

- **no-git containment is checked by path, not by string.** `backup` and
  `fail` decided whether a path was inside the target with a textual
  relative check, so a symlinked folder inside the target could copy an
  outside file in or overwrite it on fail, and a backup manifest could
  name `../` and write outside the directory. Every component from the
  target down is now checked: a symlink on the way to a round file — or
  in mabb's own state under `.agents/mabb` — is refused before anything
  is read or written, and each path in a backup manifest must still be an
  ordinary path inside the target that is not mabb's state.
- **A single-file target that vanished can still be failed.** `fail` (and
  no-git `check`) treated a missing target as an error, so deleting or
  renaming the one file a round was polishing blocked the rollback even
  though the backup and manifest sat next to it. Both now fall back to
  the target's parent folder when that is a directory and print which
  folder they used; `backup` still requires the target to exist.
- **A files cell's `+N` must add up.** The overflow count was parsed and
  never checked, so a row could claim any leftover number (even `+0`) and
  still pass. `check` now requires the listed files plus `+N` to equal
  the number of files the commit changed, and the format rejects `+0`,
  duplicate paths and empty items.
- **Failed rounds give the exact revert command.** The skill asked for a
  second `mabb #N: revert` commit without showing how, and a plain
  `git revert` produces `Revert "mabb #N: …"` — a subject `check` does
  not count. The skill now carries
  `git revert --no-commit <round hash> && git commit -m "mabb #N: revert"`,
  and the finding for a plain revert names the subject to reword it to.
- **Each command refuses options that are not its own.** `check` silently
  ignored `--round` and stray file arguments, and `fail` and `backup`
  accepted flags they never used. Unknown or misplaced options now exit 2
  with the usage text before doing any work.
- **Dates must be real calendar days.** Format checking only matched the
  YYYY-MM-DD shape, so `2026-99-99` or `2026-02-30` passed. Table rows
  and both ends of an Archive range are now checked by calendar round
  trip.
- **Skill text matches the checker.** The enforced caps now list Archive
  lines (100 characters, a range's note 80), the files overflow rule
  includes "or fewer to fit" and the comma-free `a, b, c +2` example, and
  repeat failures are named (`failed/N`, `N-2`, …). The file is 15,495
  characters, and a contract test keeps 400 characters of headroom under
  the 16,000 cap.
- **Tests** — `npm test`, 95 of them (was 83): 31 on the ledger format,
  47 on the helper (31 `check`, 16 `backup`/`fail`), 17 contract tests.
  Each fix above carries a regression test.

## 0.4.0

Checker and protocol fixes from a review of 0.3.0. One check got stricter
(a reverted round recorded as landed) and one more lenient (a remainder
marker on an archived slice); three crashes are gone. The exit-code set
and the ledger format are unchanged.

- **No crash on large repositories.** Git output was read into Node's
  default 1 MiB buffer. From 25,576 commits on, `rev-list --all`
  overflowed it — and so did a single commit touching about 20,000 long
  paths — and `check` died with a raw `spawnSync git ENOBUFS` stack, an
  empty stdout and exit 1, the code that means "findings to repair". Git
  output now has a 256 MiB ceiling.
- **Unexpected errors are one line and exit 4.** Any uncaught exception
  in the helper (an unreadable ledger, an oversized `Archive` range) is
  reported as `ledger: internal error — <message>` with exit 4, the
  "gate (stop)" code the skill already treats as stop, instead of a
  stack trace and exit 1.
- **Skill text checked out with CRLF line endings.** With
  `core.autocrlf=true` the checkout delivered a CRLF `SKILL.md` and the
  checker could not read its vocabulary (`0 dimension seeds, 0 lenses`)
  on every run. The vocabulary is read after normalising line endings,
  and a `.gitattributes` (`* text=auto eol=lf`) keeps every checkout LF.
- **A reverted round recorded as landed is a finding.** `check` only
  verified the revert commit once the angle already said
  `failed, reverted`; a row citing a round that has an `mabb #N: revert`
  commit passed in any other spelling. It is now reported, with the
  angle to write and the commit to cite.
- **After a history rewrite, the hint names the right commit.** The
  "now lives at" hint dropped revert commits even for a failed row,
  which must cite the revert, and counted `mabb #N: ledger` commits as
  the round — a team tracking its ledger was told to write `lost`, then
  told to put the hash back. A failed row is pointed at the new revert
  commit; any other row at the round commit that is neither a revert nor
  a ledger commit.
- **no-git: a round can fail more than once.** `fail` refused whenever
  `.agents/mabb/failed/N/` existed, so a round reopened after a late
  file was refused could not be failed again and its red changes stayed
  in the tree; a restore that stopped on an error could not be rerun
  either. Each attempt keeps its copies in the first free directory
  (`failed/N`, `failed/N-2`, …) and never overwrites an earlier one; on a
  rerun a file that is already back to its original gets no "after"
  copy. A new file that turned into a folder or a symlink is told to be
  deleted by hand — it never had a backup copy to restore from.
- **Skill order: the team-repo rule comes before the first commit.** It
  used to sit after "Ledger privacy", whose ignore-line commit is the
  first commit a run can make, so a team repository got
  `mabb: ignore the ledger` on main before "never commit to main" was
  decided. The rule now sits with the repo gate, and that commit says it
  waits for the confirmed branch in a team repo.
- **Legacy-ledger conversion guidance matches the checker.** The exit 3
  `how:` line said to keep dimension, angle and evidence as written;
  following it produced a ledger the same `check` rejects (non-seed
  dimensions, cells over 80 characters). The line now states the caps it
  enforces, taken from the validator's own limits, how older rows fold
  into `Archive`, and what a failed v1 row becomes. It also says where
  `files` come from: a v1 `change` cell is prose, so copying it into a
  row that keeps its hash — the usual state of a repository whose history
  was never rewritten — was rejected as `not in commit`. A row that keeps
  its hash (`v1 <hash>` included) takes its files from that commit with
  the command `check` itself uses, so a path outside ASCII comes out as
  written; more than four files, or paths too long to fit, end in ` +N`.
  A `lost` row keeps the old change text.
- **A remainder marker survives archiving.** Folding a `[slices IB-n]`
  row into `Archive`, as the skill requires once over budget, made the
  checker reject the entry's `— remainder after #N` marker. A marker
  whose round is archived and that no full row slices anymore is
  accepted; one pointing at a round that does not exist, or left behind
  by a later slice, is still reported.
- **Tests** — `npm test`, 83 of them (was 69): 29 on the ledger format,
  38 on the helper (26 `check`, 12 `backup`/`fail`), 16 contract tests.
  Each fix above carries a test that was red before it. The
  legacy-conversion test converts rows whose commits are still in the
  repository — kept as `v1 <hash>` too, with a path outside ASCII and a
  five-file commit — and not only lost ones. Two enforced rules that had
  no test of their own are covered as well — a brainstorm that names more
  pool lenses than the cap allows, and a new round's backup clearing the
  previous round's copies — and the contract test reads the skill's cell
  caps from the checker's limits instead of a typed copy of the numbers.

## 0.3.0

Ledger 2.0. The bookkeeping had been text-only conventions; after 47 real
rounds across five target repos every long-running ledger had drifted
somewhere, and nothing checked.

- **Backlog**: small candidates that were not picked get a ranked home (the
  top 8; ids follow rank, `B-1` first) instead of being re-derived by every
  brainstorm and squeezed into the one-line next-round hint. Lenses are
  asked for net-new candidates only; carried entries are checked against
  the product before they count. Cost is defined against the round cap: S
  fits it, M and L go straight to the Icebox.
- **Aging**: a backlog entry three or more rounds past its `since` is taken
  this round (the best one; other aged ones are iced or dropped), and aged
  entries are never dropped by the cap. One docs candidate had been
  re-proposed and skipped six rounds running.
- **Ledger validator** — `scripts/ledger.mjs check`, zero dependencies, run
  before every round and after every ledger write. It enforces the format
  (cell caps, section order, ids, seed dimensions, pool lenses, a 12 KB
  budget with an `Archive` for old rows and range lines for old archives)
  and what prose could not hold:
  - commit integrity: a row's commit must still be reachable from a branch
    (a dangling object counts as gone), cite its round by whole number, and
    contain the listed files (non-ASCII paths included); a
    round commit without a row is reported on any branch, and a round whose
    commit was rewritten is pointed at its new hash. A `failed, reverted`
    row must cite a real `mabb #N: revert` commit. Publishing had squashed
    three repos' histories and left 44 of 44 ledger commit references
    unreachable, silently.
  - a `lost` row is a record, not proof: when its change is gone from the
    tree as well, the check says so and the angle returns to the Backlog,
    so a real rough edge is never blocked as "already done".
  - ledger privacy: the ledger must be ignored or tracked before the first
    commit can sweep it in.
  - icebox lifecycle: `[lands IB-n]` requires the entry gone; `[slices IB-n]`
    requires a `— remainder after #k` entry at the end of the line. An idea
    may be sliced more than once and its remainder landed later; a partial
    landing no longer deletes the rest of the idea.
- **Legacy ledgers** (no v2 marker) exit 3 with the conversion spelled out
  and one line per row saying what its commit became (`lost`, `v1 <hash>`
  or keep); they are converted at Ground, before any round work, and the
  old file is kept as `ledger.v1.md`.
- **Gates moved and narrowed**:
  - the ledger-ignore rule appends `.agents/mabb/` — not the whole
    `.agents/`, which silently ignored the shared skills a target repo kept
    there — and commits that line on its own as `mabb: ignore the ledger`,
    so a failed round's revert cannot undo it. A `.gitignore` carrying
    someone else's change is never touched (`.git/info/exclude` instead); a
    ledger the team already tracks is left alone and committed per round as
    `mabb #N: ledger`.
  - working-tree gate: other people's uncommitted changes are never staged
    or edited; a check that was already red at the baseline is not blamed
    on (or reverted for) the round.
  - "team repo" has explicit criteria, including repo instructions that
    reserve main for merges.
- **no-git mode** (opt-in, by name): a non-git directory or a single file
  can be polished; `backup` and `fail` keep one backup and the before/after
  copies of a failed round instead of commits. The file list is declared
  once per round, symlinks are refused, and `fail` checks everything before
  it restores anything.
- **Skill text**: capped by characters (16,000) and line length (400)
  instead of by lines — the line count had stayed at 117 while lines grew to
  764 characters. Long bullets split; the ledger's limits are stated in the
  text, not only in the validator. The `speed` dimension seed is now
  `speed (felt and real)`: its comma broke the comma-separated list of
  dimensions touched.
- **Brainstorm**: lenses are drawn at random from those the previous round
  did not use; a lens that cannot return three candidates may be swapped;
  widening uses 3 unused lenses; a thin brainstorm's lenses are recorded at
  once so the retry never redraws them; an in-session fallback brainstorm is
  noted in the round report.
- **Trigger word** `mabb` added to the skill description.
- **README** is a summary again: the seven protocol steps went from 459
  words to about 235 that defer to `SKILL.md` (stated: where the two
  differ, the skill text wins).
- **Tests** — `npm test`, 69 of them: 26 on the ledger format, 29 on the
  helper (20 `check`, 9 `backup`/`fail`), 14 contract tests over versions,
  vocabulary, the ledger template, report fields and the bilingual mirror.
  This repo had none while five of its previous seven releases were drift
  fixes.
- **Codex manifest** (`.codex-plugin/plugin.json`); `engines.node >=18.13`.

## 0.2.8

- Docs only: the README news section (both languages) now states its window
  in one line — the two most recent entries stay, the full history lives in
  this file. The rule was real (0.2.2 set "one line of news"; 0.2.7 rolled
  it to two and 0.2.5 left the window) but lived only in this changelog's
  wording, so a rolling exit read as a lost entry — 0.2.7's round report
  even claimed the 0.2.5 line was preserved. The stated window makes the
  next roll self-explaining.

## 0.2.7

- README bilingual news had stalled at 0.2.5: both languages now list 0.2.6
  (the icon round) and this entry, keeping the README one-glance history in
  step with this file.
- The ledger section (both languages) states its boundary in one sentence:
  dedup against old angles, stable `IB-N` ids and the `stalled` overwrite are
  skill-text conventions with no script enforcing them.

## 0.2.6

- New icon: 1-bit monochrome pixel hammer cracking a rough block into a
  polished one. Part of the shared pixel family across the six plugins; no
  code changes.

## 0.2.5

- SKILL Trial section: the 2-round suggested prompt now expects "up to two"
  committed improvements with a ledger row per round and notes that a
  self-stop or a reverted round yields fewer — the fixed "two improvements and
  a ledger with 2 entries" was a promise the protocol itself can break (two
  consecutive thin brainstorms stop the run with no round row), and it had
  missed 0.2.4's "up to N" calibration of the README quick start.

## 0.2.4

- Quick start: the expectation line after the 5-round example says "up to N
  committed small improvements" again (both languages) — it had drifted to
  "up to 3" when the example was added, but each round lands at most one
  improvement, so N rounds yield at most N (0.2.1 already said "up to N").
- `.gitignore` drops `build/`, `__pycache__/` and `*.pyc` — template leftovers
  from the initial commit; this is a pure-JS skill repo with no Python files
  and no build step.

## 0.2.3

- README 双语的 DSH 版本要求补上上界，改为 `>=0.2.1-rc.2 <0.3.0`，与
  `package.json` 的 `engines.dsh` 同口径：原文「0.2.1-rc.2 or newer / 或更新」
  漏了 `<0.3.0` 上限，DSH 0.3.x 用户按文档以为兼容，实际会被安装闸挡下。

## 0.2.2

- The repo gate now requires `target` to be the repository root: a directory
  nested inside another repository fails the gate and reports both paths,
  instead of silently committing rounds into the parent repo.
- This changelog is the single release history: the README keeps one line of
  news and points here (it had drifted — the README listed 0.2.1/0.2.0/0.1.0
  while this file only had 0.2.2).
- `package.json` declares `engines.dsh` and the skill-filesystem peer, so an
  incompatible DSH blocks install and activation instead of failing at runtime.

## 0.2.1 (2026-11-03)

- The skill text carries a soft cap (150 lines): growth past the cap pays for
  itself by distilling existing lines, so every round stays loadable for
  small-context agents.
- README answers "why not just ask an agent to improve it?" up front — the three
  structural guarantees an ad-hoc prompt can't give.
- Quick start expectations calibrated: up to N committed improvements; a
  self-stop (`stalled` ledger line) or a reverted round (`failed, reverted`) is
  the loop being honest, not broken.
- A round whose red check can't be fixed ships nothing, in exactly two commits —
  the round's commit plus its revert; the failed diff and its failing evidence
  stay in git history for the fix workflow.

## 0.2.0 (2026-11-03)

Protocol hardened by 13 self-hosted rounds (mabb polishing itself):

- Verify honesty: a red check is fixed within the round cap or reverted with a
  reversing commit and logged as `failed, reverted`; "verification pending" is
  distinct from a missing toolchain; a repo with no verification surface gets a
  manual smoke, never an invented check.
- Safety gates: non-git targets are rejected before any work; the ledger's
  `.agents/` home is verified gitignored before recording; a repo without docs
  grounds on entry-point code + tree, never an improvised summary.
- `focus` now shapes generation in every lens and ranks in-focus candidates
  first — end to end, not just where the round grounds.
- Fixed-shape reporting: every round ends with the same six-field report, every
  run closes with a four-field summary; the ledger carries a dimensions-coverage
  view and next-round hint, and a self-stopped run leaves a dated `stalled`
  marker.
- Icebox lifecycle: thin brainstorms promote a sliceable icebox idea instead of
  stopping early; entries carry stable short ids (`IB-N`) and are deleted when
  landed.

## 0.1.0

Initial release: the 7-step round protocol, lens pool, ledger and icebox.
