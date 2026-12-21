# Local project archive

One-off generations need no bookkeeping. When work turns systematic — the canonical pipeline, a multi-asset design effort, or a free-generation series the user treats as one design project — treat the agent session as that project's editing system. Propose a local project archive before the first paid step, showing the user the **exact base location and project folder name**; create folders only after they authorize that path. Persist the answer as `projectArchive: true|false` in `.mangaflow-preferences.json`; if declined, proceed without it and do not re-ask for the same project unless the user raises it.

Naming contract: the archive base location is **pure Chinese** — default `./漫画流工作区/` under the working directory unless the user names another location — so the folder is obvious and easy to manage for the user. Every folder the agent creates below it is **mixed Chinese-English** (`<中文>-<slug>`), never pure Chinese or pure English. Files keep technical names.

```text
漫画流工作区/<项目名-project-slug>/
├── 项目文档-PROJECT.md     # handover document — always current
├── 记录-edit-log.md        # append-only abstracted edit record
└── 资产-assets/
    ├── 人物-characters/<name>/v<n>_<resourceId>.<ext>
    ├── 场景-scenes/<name>/v<n>_<resourceId>.<ext>
    ├── 道具-props/<name>/v<n>_<resourceId>.<ext>
    └── 分镜-storyboards/<shotId>/img_v<n>_<resourceId>.<ext> · video_v<n>_<resourceId>.<ext>
```

- `v<n>` increments per successful generation of the same target; the resource ID keeps every file traceable via `resource show`.
- After each `finalize`/selection (or one-shot stage completion), `resource download` the kept candidate into its slot. Rejected candidates are skipped by default; save them with an `x_` prefix only if the user asks.

**Docs are handover documents, not private notes.** Long tasks outlive one agent session and agents may switch mid-project; a fresh agent must be able to resume from the archive alone, with zero conversation context:

- `项目文档-PROJECT.md` always reflects the current state and is updated at every stage boundary: goal, chosen models with one-line rationale, interaction mode and budget status (ceiling / spent / remaining), stage progress (done / current / next, with chapter/shot IDs), standing user preferences and decisions, recovery pointers — in-flight task refs with their submit time, estimate and next check, the watcher on duty (mechanism, identifier, how to cancel), pending quote IDs and idempotency keys — and web UI links.
- `记录-edit-log.md` appends one abstracted entry per paid action and selection: what was requested, what was done and why, outcome (`kept`/`rejected`/`retry`), points, and what the next agent should know — including the exact agent-authored prompt text or its file pointer. Restate user instructions instead of referencing them ("用户刚才说的" is meaningless to the next reader); no raw JSON dumps, no unresolved pronouns.
- The archive mirrors the product; the server remains the source of truth. Never present the local copy as a replacement for product state, and never let archive maintenance delay a stage gate.
