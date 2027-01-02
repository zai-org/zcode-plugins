# Minimal example

A complete Galadon workspace that fits in five files. Copy this directory —
`check` writes into the tree, so do not run it in the shipped copy — replace
the `deploy.options` values, and the loop works end to end. The copy needs git:
the build stamps `git rev-parse --short HEAD` into `dist/commit.txt`, so `git init` and
commit it first.

```bash
cp -r examples/minimal /tmp/minimal && cd /tmp/minimal
git init -q && git add -A && git commit -qm init
bash <plugin-dir>/bin/galadon next
bash <plugin-dir>/bin/galadon check
# tick both criteria under ## Acceptance in spec/spec.md, then commit
git commit -am "acceptance verified"
bash <plugin-dir>/bin/galadon ship --env test --dry-run
```

`<plugin-dir>` is where the galadon plugin is installed; with the CLI on
`PATH`, plain `galadon` does.

`next` and `ship --dry-run` only read. `check` runs the two commands in
`galadon.yaml` and writes `.galadon/checks.json` and `verify/evidence.md`. Those
two are the only files it leaves behind, and the ship guard does not count them.
A real `galadon ship` waits until the acceptance criteria in `spec/spec.md` are
ticked.

`server.py` serves `GET /health.json` with the commit recorded in
`commit.txt`, which is what the probe checks after a deploy.
