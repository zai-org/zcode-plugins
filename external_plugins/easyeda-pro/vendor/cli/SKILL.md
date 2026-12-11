---
name: easyeda-cli
description: >-
  Drive EasyEDA Pro (overseas edition; mainland: JLCEDA Pro / 嘉立创EDA专业版)
  through its built-in CLI: detect the client (Windows/macOS/Linux),
  read/write schematic data through the fast, async Source APIs (PCB source is
  alpha), awaiting the right barrier before reading derived results, create or
  modify .eprj3 projects, export netlist/BOM/Gerber/STEP/screenshot, or query
  the editor API and design-file format via the `doc` command family.
  Trigger on: "easyeda-pro", "lceda-pro", "EasyEDA CLI", "EDA CLI",
  "命令行操作嘉立创EDA", "命令行驱动EDA", "CLI", "Source API".
  Query docs progressively (`--search` → `--class-name` → `--method-name`);
  never dump a full `doc` namespace into context.
  This skill may lag; confirm usage with the installed client's `--help` and
  `doc` output.
  Scope: driving the editor via the CLI executable.
  In-editor JS / extension development / WebSocket bridge → easyeda-api skill;
  offline .eprj3 construction without the client → easyeda-eprj3 skill;
  generating EasyEDA format data → easyeda-format skill.
---

# EasyEDA Pro CLI (Command-Line Client)

This skill teaches an AI agent to drive the EasyEDA Pro desktop client through
its built-in command-line client. **Command names, options, and APIs change
between client versions.** The authoritative source is always the `--help`
output and the built-in `doc` command family of the installed version — never
memory, this file, or third-party documentation.

These instructions target the **international edition (`easyeda-pro`)** first,
because they are written for overseas use. The mainland edition (`lceda-pro`,
JLCEDA Pro / 嘉立创EDA专业版) exposes the same CLI, API, and file format; where an
example says `easyeda-pro`, substitute `lceda-pro` when that is what the
detector found.

> **Declaration: this skill may lag behind the API.**
> The CLI and the editor API evolve continuously. This document is a workflow
> guide, not an API reference. Before using any command, option, API method,
> enum, or design-file field, query the installed client itself:
>
> - `easyeda-pro --help` and `easyeda-pro <command> --help`
> - `easyeda-pro doc api ...` and `easyeda-pro doc format ...`
> - `easyeda-pro doctor` and `easyeda-pro mode query`
>
> **Query `doc` progressively.** `--search <keyword>` → `--class-name <Class>`
> → `--class-name <Class> --method-name <method>`. A bare `doc api` or
> `doc format` dumps the whole namespace (hundreds of entries, tens of
> thousands of tokens) and can exhaust the context window — never paste that
> output into the conversation. See “Query progressively” below.
>
> If this document conflicts with the installed version's help or `doc` output,
> **the installed output wins**. Treat every example here as an illustration,
> not as a stable API contract. Never copy a signature from this file without
> re-checking it against the running client.
>
> **Design-file formats are version-bound too.** Online documentation and
> examples in this skill may lag behind releases. Before reading or writing
> `.esch2` / `.epcb2` / `.epan2` records, query the installed client with
> `easyeda-pro doc format --class-name <type>`; that output is the only
> authority.

## Detect the installation (required at the start of every session)

Do not assume the installation path (never hardcode `C:\Program Files\...`),
and do not assume the command is on `PATH`. First run the read-only detector
shipped with this skill:

```bash
# Windows Git Bash / WSL / MSYS2, macOS, Linux (recommended)
bash <skill-dir>/scripts/detect-easyeda-cli.sh
```

```powershell
# Native Windows PowerShell (when Git Bash is unavailable)
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill-dir>\scripts\detect-easyeda-cli.ps1"
```

`<skill-dir>` is the directory containing `SKILL.md`. The default install
location is `~/.claude/skills/easyeda-cli` (Windows:
`C:\Users\<user>\.claude\skills\easyeda-cli`).

> **Windows: a quick probe by name usually works.** The Windows installer
> registers an uninstall entry with `InstallLocation` and puts the install
> directory on the machine `PATH`, so in a terminal opened **after**
> installation `lceda-pro --help` / `easyeda-pro --help` normally runs by name.
> Use that as a fast check, but still run the detector: it reports which
> editions are installed, gives the absolute `executable` (a terminal opened
> before the install keeps the old `PATH`, and `PATH` can carry a stale,
> broken or duplicate entry), and applies the version gate.
>
> **macOS: there is no registry.** The bundled `setup-cli.sh` only writes a
> shell alias into `~/.zshrc` / `~/.bashrc`, which non-interactive shells do
> not read or expand. There the detector's `.app` scan is the only reliable
> way to locate the executable; run it by absolute path.

The detector is read-only: it does not install, launch, or close the editor; it
only inspects files and runs `--help`. It prints JSON by default; add `--text`
for a human-readable summary. Options:

| Option | Purpose |
| --- | --- |
| `--text` | Human-readable summary (JSON is the default) |
| `--no-probe` | Do not run `--help`; rely on paths and the `version` file only |
| `--doctor` | Also run `doctor` to probe the running editor bridge |
| `--timeout <seconds>` | Per-probe timeout; default 20 |

### Result fields

| Field | Meaning |
| --- | --- |
| `ok` | Whether an installation was found; never pretend the CLI is usable when `false` |
| `distribution` | `easyeda-pro` (international) or `lceda-pro` (mainland China) |
| `edition` | `international` / `mainland` |
| `product` | Product name: `EasyEDA Pro` / `JLCEDA Pro` |
| `installDir` | Installation directory (forward slashes; safe for path joins) |
| `executable` | Full path to the directly executable binary |
| `command` | Command name (`easyeda-pro` / `lceda-pro`) |
| `onPath` | Whether that executable is on `PATH` |
| `version` | Client version parsed from the `--help` header |
| `buildId` | Build id from the installation's `version` file, if present |
| `cliCapable` / `probed` | Whether the CLI works / whether probing ran; `null` means not probed |
| `ambiguous` | Whether both editions are installed |
| `selectedReason` | Why this installation was selected |
| `installations` | All installations found (possibly multiple versions/editions) |
| `warnings` | Warnings that must be read and respected |
| `doctor` | Present only with `--doctor`: bridge connection, endpoint, bridgeVersion |

### Decision rules

1. `ok:false` → stop. Ask the user to install the **desktop client v4.1.70+**
   (international edition: easyeda.com; mainland edition: lceda.cn).
   **Never download or install the client yourself.**
2. `ok:true` → record `distribution`, `installDir`, `executable`, and `version`.
   - `onPath:true`: use `command` directly (for example, `easyeda-pro`).
   - `onPath:false`: use the quoted absolute path, for example
     `"C:/Program Files/easyeda-pro/easyeda-pro.exe" --help`.
   - Examples in this skill use `easyeda-pro`; when the detector reports
     `lceda-pro`, substitute that name verbatim.
3. `ambiguous:true` → both editions are installed. Tell the user which two were
   found and **ask which one to drive**; never mix sessions from different
   editions.
4. `version` below `4.1.70` → the CLI is not supported; ask the user to upgrade
   before continuing. Source APIs and their wait barriers have higher gates —
   see “Source API version gates” below.
5. `warnings` is non-empty → read every warning and comply; do not ignore
   “not on PATH”, “outdated version”, and similar messages.
6. Re-run the detector at the start of every new session; installations may
   have changed.

Report the result to the user in one sentence, for example:
“Detected the international edition easyeda-pro 4.1.123 at `C:/Program Files/easyeda-pro`.”

### Confirm the running environment and run mode

File detection proves the client is installed, not that an editor is running.
Before acting on a project, probe the local bridge and read the run mode:

```bash
"<executable>" doctor
"<executable>" mode query
# or: bash scripts/detect-easyeda-cli.sh --doctor
```

`doctor` returns the usual JSON envelope. Important fields under `value`:

| Field | Meaning |
| --- | --- |
| `endpoint` | Local endpoint id; never hardcode it |
| `connected` | `true` only while an editor window is running |
| `bridgeVersion` | Version of the running bridge; `null` when disconnected |
| `versionMatch` | Whether the CLI and bridge versions match |
| `resultChannel` | Implementation detail; usually `null` |

The detector's `--doctor` mode returns a normalized `doctor` object with
`ok`, `connected`, `endpoint`, `bridgeVersion`, and `raw` at its top level.

- `connected:false` → no editor is running. Ask the user to open the client, or
  create a session with `open` if the task may open a new window.
- `versionMatch:false` → ask the user to restart the editor; if it persists,
  upgrade the client so the CLI and bridge versions agree.
- A successful `doctor` does **not** mean a project is open. Use `session list`
  to see sessions, their `origin` (`cli`/`user`), and project paths.

`mode query` returns `{ "mode": "ONLINE" | "OFFLINE" | "HALF_OFFLINE" }`:

| Mode | Meaning |
| --- | --- |
| `ONLINE` | Online mode; cannot be switched to another mode |
| `HALF_OFFLINE` | Half-offline; online services may be available, local files are used |
| `OFFLINE` | Fully offline; assume no cloud/team services |

- `mode switch --target offline|half_offline` changes the mode immediately,
  globally for every window, and persists it to `config.json`. It does not
  restart the editor or reload windows; in-flight invocations keep running.
- `ONLINE` can be neither a switch target nor switched away from.
- The **browser edition** of EasyEDA has no CLI at all. The **desktop client**
  supports the CLI in all three run modes; do not confuse the browser edition
  with desktop ONLINE mode.
- To read the editor runtime version, use `eda.sys_Environment.getEditorCurrentVersion()`
  in an `invoke`; `mode query` is the authoritative source for the run mode and
  works without an open project or session.

### Editor runtime version and write scope

| What | How |
| --- | --- |
| CLI/client version | `--help` header (`EasyEDA Pro 4.1.x.abcdef01`), or the detector's `version` |
| Build id | The `version` file inside `installDir`, or the detector's `buildId` |
| Bridge version | `doctor` → `value.bridgeVersion`; check `versionMatch` at the same time |
| Editor runtime version | `eda.sys_Environment.getEditorCurrentVersion()` via `invoke` |

Inside a session, confirm the runtime version and (as a cross-check) the
environment flags:

```javascript
return {
  version: eda.sys_Environment.getEditorCurrentVersion(),
  isClient: eda.sys_Environment.isClient(),
  isHalfOfflineMode: eda.sys_Environment.isHalfOfflineMode()
};
```

- `isClient()` should be `true` for the desktop client; `false` indicates a
  browser/web environment.
- `isHalfOfflineMode()` is a runtime cross-check; when it is `true`, do not
  assume team libraries or cloud storage are available. `mode query` remains
  the authoritative run-mode source.
- Record the version; later command/API conclusions apply only to that version.

In half-offline/offline mode the client data directory is:

```text
%USERPROFILE%\Documents\EasyEDA-Pro      (Windows, international edition)
%USERPROFILE%\Documents\LCEDA-Pro        (Windows, mainland edition)
```

`config.json` in that directory lists project roots under `APP_PROJECT_DIR`.
The `SYS_FileSystem` APIs can read and write **only inside those roots and their
subdirectories**. Query them at runtime instead of hardcoding paths:

```javascript
return {
  projects: await eda.sys_FileSystem.getProjectsPaths(),
  eda: await eda.sys_FileSystem.getEdaPath(),
  libraries: await eda.sys_FileSystem.getLibrariesPaths()
};
```

- Write exports under `projects/<project>/`; confirm the target with the user
  before writing.
- `saveFileToFileSystem(uri, fileData, fileName?)`: the current help exposes
  three parameters. A `uri` ending in `/` means a directory (then `fileName`
  names the file); otherwise `uri` is the full file name and `fileName` is
  ignored. It returns a boolean; there is **no `force` parameter** in current
  builds — if overwrite matters, check the result and delete the existing file
  first. Older examples that pass a fourth `force` argument may not match the
  installed version.
- `.eprj3` is a folder project with **two-way sync**: editor saves land on disk
  immediately, and direct disk edits are reloaded by the editor. Always verify
  files on disk after saving.

## Distribution editions

This skill targets the **overseas edition**: `easyeda-pro`, product `EasyEDA
Pro`, downloaded from easyeda.com. The domestic edition `lceda-pro` (same CLI,
editor API and design-file format) is mentioned only for detection and
substitution; unless a mainland-specific value is called out, every command,
path, data directory and help header in this document uses the overseas naming.

| Edition | Executable | Product name | Market | Download site |
| --- | --- | --- | --- | --- |
| International | `easyeda-pro` | EasyEDA Pro | International | easyeda.com |
| Mainland China | `lceda-pro` | JLCEDA Pro / 嘉立创EDA专业版 | Mainland China | lceda.cn |

- Both editions share the same CLI, editor API, and design-file format. They
  differ only in distribution channel, default servers, and UI language.
  Detection is based on the **executable name**; the product name and version
  in the `--help` header confirm it.
- Legacy **standard editions** (`lceda.exe` / `easyeda.exe` 6.x) have no CLI;
  the detector ignores them. If the user points to such an installation,
  explain that the Pro edition is required and guide them to install it.
- Use the official English name **EasyEDA** and the Chinese name **嘉立创EDA**;
  do not use variant spellings.

### Using the right executable in commands

Both editions expose the same commands under different executable names.
Examples below use the international edition; substitute `lceda-pro` when the
detector reports the mainland edition:

| Purpose | International edition | Mainland edition |
| --- | --- | --- |
| Show help | `easyeda-pro --help` | `lceda-pro --help` |
| Probe the bridge | `easyeda-pro doctor` | `lceda-pro doctor` |
| Read the run mode | `easyeda-pro mode query` | `lceda-pro mode query` |
| Open a session | `easyeda-pro open` | `lceda-pro open` |
| List sessions | `easyeda-pro session list` | `lceda-pro session list` |
| Close a session | `easyeda-pro session close --session <id> --destroy` | `lceda-pro session close --session <id> --destroy` |
| Run JavaScript | `easyeda-pro invoke --session <id> --code "..."` | `lceda-pro invoke --session <id> --code "..."` |
| Query the API | `easyeda-pro doc api --class-name DMT_Project` | `lceda-pro doc api --class-name DMT_Project` |
| Query the file format | `easyeda-pro doc format --class-name TMSchComponent` | `lceda-pro doc format --class-name TMSchComponent` |
| Validate generated source | `easyeda-pro format validate --file page.esch2` | `lceda-pro format validate --file page.esch2` |

For scripts, bind the detected absolute path once instead of repeating the
edition name:

```bash
# Replace with the executable returned by the detector.
CLI="C:/Program Files/easyeda-pro/easyeda-pro.exe"      # international example
# CLI="C:/Program Files/lceda-pro/lceda-pro.exe"        # mainland example

"$CLI" --help
"$CLI" doctor
"$CLI" mode query
"$CLI" open --path "C:/Users/<user>/Documents/EasyEDA-Pro/projects/MyBoard/MyBoard.eprj3"
```

- Use only the edition reported by the detector; never mix `easyeda-pro` and
  `lceda-pro` in the same task or session.
- When `onPath:false`, always use the quoted absolute `executable` path.
- Windows executables are `easyeda-pro.exe` / `lceda-pro.exe`; in Git Bash or
  PowerShell, the `.exe` suffix may be omitted when the command is on `PATH`.

## Hard facts

| Fact | Description |
| --- | --- |
| Product | Only the **desktop client** supports the CLI (v4.1.70+); the browser edition does not. Desktop ONLINE, HALF_OFFLINE, and OFFLINE modes all support it |
| Executable | The same binary starts the GUI and serves CLI commands |
| Bridge | Commands that act on an editor window talk to it through a local bridge; `--help`, `doctor`, `doc api`, `doc format` and `format validate` work without a running editor |
| Session | One editor window = one session. A command creates a session and returns its ID; later commands need that ID; close it when done |
| Response | Every command returns the same JSON envelope. **Check the top-level `ok` first**; on failure read `error` and adapt — never continue as if it succeeded |
| Source API | Prefer it for schematic data: it operates on project source data directly, does not need the target page open, and is much faster than canvas APIs. It is asynchronous — await the call **and** the matching wait barrier. PCB source is alpha; keep the canvas fallback |
| Source of truth | The installed version's `--help` output plus the built-in `doc api` / `doc format` commands. Online documentation may lag behind releases |
| Windows caveat | In Git Bash, `easyeda-pro` works directly and stdout is captured normally. PowerShell **cannot capture this program's stdout** (`$x = & easyeda-pro --help` is empty); use `\| Out-String` or `Start-Process -Wait -RedirectStandardOutput` instead. Prefer bash |
| Paths | Always use forward slashes: `C:/Users/...`. Backslashes are easily mangled by shells and JSON |

### Response envelope

Success:

```json
{ "ok": true, "value": {}, "logs": [], "durationMs": 12 }
```

Failure:

```json
{ "ok": false, "error": { "code": "<COMMAND_SPECIFIC_CODE>", "message": "..." } }
```

The error `code` is command-specific (for example `DOC_QUERY_FAILED`,
`INVALID_ARGS`, `REQUEST_TIMEOUT`, `VALIDATION_ERROR`); read the actual code
rather than assuming a fixed value.

Normally the top-level `ok` decides success or failure; `logs` and `durationMs`
are diagnostic. Two exceptions:

- For `invoke`, `ok:true` means the JavaScript **ran**, not that the operation
  inside it succeeded — inspect `value`.
- For `format validate`, the command can return top-level `ok:true` while
  `value.ok:false` when validation found errors. Inspect `value.ok` and
  `value.summary` there.

**Source methods return their own result object.** Inside the invoked code, a
Source call resolves to `{ ok: true, value: ... }` or
`{ ok: false, error: { code, message } }`. Check that inner `ok` and throw on
failure, so a business failure becomes a failed invocation:

```javascript
const res = await eda.sch_SourcePrimitiveWire.add({ /* options */ });
if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
return res.value;
```

## Prefer Source APIs

The `Source` API family is the fast path for reading and writing project data.
It addresses data by project/schematic/page identity, does **not** depend on
which page is currently open, does not render the canvas, and is noticeably
faster than the canvas (`SCH_Primitive*` / `PCB_Primitive*`) APIs.

Public Source classes in current builds (verify with
`easyeda-pro doc api --search Source` and inspect each class):

| Class | `callPath` (runtime object) | Typical use |
| --- | --- | --- |
| `SCH_SourceDocument` | `sch_SourceDocument` | Function groups, `getPersistState`, `waitForPersistReady` |
| `SCH_SourcePrimitiveComponent` | `sch_SourcePrimitiveComponent` | `add`, `addNetFlag`, `update`, `updateAttribute`, `replace`, `remove`, `removeNetFlag`, `get` |
| `SCH_SourcePrimitiveWire` | `sch_SourcePrimitiveWire` | `add`, `remove`, `removePinWires` |
| `SCH_SourcePrimitiveAttribute` | `sch_SourcePrimitiveAttribute` | `addNetLabel`, `updateNetLabel`, `removeNetLabel` (net labels live here, not in the text class) |
| `SCH_SourcePin` | `sch_SourcePin` | `getGeometry`, `setNoConnect` |

Also present as geometry helpers: `SCH_SourcePrimitiveArc`,
`SCH_SourcePrimitiveCircle`, `SCH_SourcePrimitivePolygon`,
`SCH_SourcePrimitiveRectangle`, `SCH_SourcePrimitiveText`. Verify each class's
`callPath` with `doc api --class-name <Class>` rather than assuming a pattern.

> **PCB / DMT source is alpha.** `PCB_SourcePrimitiveComponent`,
> `DMT_SourceProject`, `DMT_SourceSchematic`, `DMT_SourcePcb`, `DMT_SourceBoard`
> and `SCH_SourceDrc` exist at runtime in current builds, but their methods may
> be marked alpha and therefore absent from `doc api` (“存在，但没有任何方法下
> 发到 help”). `PCB_SourceDocument` does not exist in the `eda` namespace.
> Probe any such class at runtime if the user explicitly needs it; otherwise
> use the stable `PCB_Primitive*` canvas APIs. Never assume a PCB/DMT source
> class is available just because the schematic one is.

### Addressing

Source methods have no implicit “current page”. Every call must carry the full
identity triple:

```javascript
const projectId = (await eda.dmt_Project.getCurrentProjectInfo()).uuid;
const schematic = (await eda.dmt_Schematic.getAllSchematicsInfo())[0];
const page = schematic.page[0];

const identity = {
  projectId,
  schematicName: schematic.name,  // unique inside the project
  pageName: page.name             // unique inside its schematic
};
```

- `schematicName` is unique inside the project; `pageName` is unique inside its
  schematic. The combination is globally unique.
- The project must be open in a session, but the target page need not be the
  active tab.
- Read names from `DMT_Schematic.getAllSchematicsInfo()` /
  `getAllSchematicPagesInfo()`; do not guess them.

### Writing: await the call, then the right barrier

A Source write returns when the change enters the persistence queue, **not**
when it reaches disk or when the read model refreshes.

```javascript
const identity = { projectId, schematicName, pageName };

const res = await eda.sch_SourcePrimitiveWire.add({
  ...identity,
  line: [[0, 0], [100, 0]],   // exact shape: doc api --class-name ISCH_SourcePrimitiveWireAddOptions
  net: 'GND'
});
if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);

// Disk freshness (folder .eprj3 projects; cloud projects return notApplicable)
const persisted = await eda.sch_SourceDocument.waitForPersistReady({ projectId });
if (!persisted.ok) throw new Error(`persist: ${persisted.error.code}`);

// Canvas/read-model freshness (netlist, DRC, region queries, ratlines)
await eda.sch_Document.waitForAllDocsConsistent({ timeoutMs: 60000 });
```

The two barriers are independent — pick the one your next step depends on:

| Need | Call | Notes |
| --- | --- | --- |
| Disk file is current (close project, switch session, hand off, another process reads the `.eprj3`) | `SCH_SourceDocument.waitForPersistReady({ projectId, docIds?, timeoutMs? })` | Folder (`.eprj3`) projects only; cloud returns `{ notApplicable: true }`, which is success. `timeoutMs` default `30000`, max `120000`. Errors: `PERSIST_TIMEOUT` (retry with a longer timeout), `PERSIST_FAILED` (real failure), `INTERNAL_ERROR` |
| Canvas/read model is current (netlist, DRC, region queries, ratlines) | `SCH_Document.waitForAllDocsConsistent({ timeoutMs? })` | Default `60000`. Only available while the **schematic editor is active**; otherwise it returns `ok:false, timeout:false` with zero duration (unavailable, not a timeout). Await the write first |
| Project tree is current (after create/rename/delete/move) | `DMT_Project.waitForReady(projectUuid?, timeoutMs?)` | Default `60000`; pass the target project UUID during project switches. Returns `false` on timeout or if the project is no longer current |
| A canvas document is loaded | `DMT_EditorControl.waitForDocumentReady(documentUuidOrTabId, timeoutMs?)` | For canvas work after opening a document; lazy tabs do not load until activated |

Quick checks:

- `SCH_SourceDocument.getPersistState({ projectId })` — fast snapshot; “still
  persisting” when `pendingDocs` is non-empty **or** `pendingManifest` is true.
- Right after a Source write, use the Source `get` / `getGeometry` methods to
  verify the data. Netlist/DRC/region reads usually need about 1 second or
  `waitForAllDocsConsistent`; an immediately-read old snapshot does not mean the
  write failed.
- Source writes are literal: they do not snap, merge, or clean up existing
  geometry. Wire endpoints must match exactly to connect, a wire merely passing
  over a pin does not connect it, crossings are not connected by default, and
  wire segments must be horizontal or vertical. Read the method remarks before
  drawing.
- `SCH_SourcePin.getGeometry()` returns all pins' `side`, `length`, `direction`
  and `bodyBBox` (with rotation/mirror already applied); use it to derive
  correct lead wires and avoid adjacent-pin geometry collisions.
- Do not pass internal component keys (`Symbol`, `Device`, `Footprint`,
  `Unique ID`, and similar) inside `properties`; they are rejected. Read the
  option type and remarks with `doc api`.

### Source API version gates

Query the installed version first; use Source features only when present:

| Feature | Added |
| --- | --- |
| `DMT_Project.waitForReady`, `DMT_EditorControl.waitForDocumentReady` | v4.1.79 |
| Schematic `SCH_Source*` create/update APIs | v4.1.83 |
| `SCH_SourcePin.getGeometry` | v4.1.91 |
| `SCH_SourceDocument.waitForPersistReady` / `getPersistState` | v4.1.106 |
| `SCH_Document.waitForAllDocsConsistent` | v4.1.118 |

If a wait barrier is missing on an older client, fall back to the canvas API
and verify artifacts explicitly; do not silently read stale data.

## Core principle: discover first, then act

**Never assume commands or APIs from memory or from this document.** This skill
may be older than the installed client. Whenever help output conflicts with
memory, this file, or any other document, trust the installed version's help
output.

### 1. List all commands

```bash
easyeda-pro --help        # or the executable returned by the detector
```

The help header prints the exact product name and version — record it, because
later conclusions apply only to that version. The command list is the
authoritative set of available commands. Current builds also expose:

- `mode query|switch` — run mode (offline / half_offline / online);
- `format validate --file <path>` — validate a generated `.esch2` / `.epcb2` /
  `.epan2` source stream before opening or saving it;
- `functions --session <id>` — list extensions known to the session;
- `doc api`, `doc external`, `doc format` — API and file-format reference.

### 2. Find a command by keyword

```bash
easyeda-pro --search <keyword>
```

Use **English** keywords (for example `netlist`, `bom`, `gerber`,
`screenshot`, `session`). For the editor API and design format, use
`easyeda-pro doc api --search <keyword>` and
`easyeda-pro doc format --search <keyword>` (see below).

### 3. Read a command's usage

```bash
easyeda-pro <command> --help
easyeda-pro <command> <subcommand> --help
```

Read it before running anything; do not guess option names or argument shapes.
If a value requires a user decision (project name, target path, what to export),
ask the user instead of inventing one.

## Discover the editor API and file format: the `doc` command family

The CLI serves the editor's reference documentation, so no memorized API
knowledge is needed. It uses progressive disclosure — always start narrow:

```bash
easyeda-pro doc api --search createBoard              # 1. find by keyword (cheap)
easyeda-pro doc api --class-name DMT_Board            # 2. one class: methods + callPath
easyeda-pro doc api --class-name DMT_Board --method-name createBoard   # 3. one method in full
easyeda-pro doc api --class-name EPCB_LayerId         # enum values
easyeda-pro doc format --search stroke                # find format types by keyword
easyeda-pro doc format --class-name TMSchComponent    # one type: field definitions
# Avoid: `easyeda-pro doc api` / `doc format` with no flags — full namespace dump
```

- `callPath` maps a class to the runtime object: class `DMT_Project` is called
  as `eda.dmt_Project`; class `SCH_SourcePrimitiveWire` is called as
  `eda.sch_SourcePrimitiveWire`.
- Method entries include a runnable `example` where available; prefer it over
  guessing. Some methods (for example `DMT_Project.getCurrentProjectInfo` and
  `SCH_ManufactureData.getPngFile`) have no example — fall back to the signature
  and `returns`.
- Interfaces, enums, and types share the same `--class-name` entry: interfaces
  return `fields`, enums return `values` (the `writeAs` column is the code
  spelling).
- Class prefixes group domains: `DMT_` (projects / boards / editor), `SCH_`,
  `PCB_`, `LIB_`, `SYS_`, `E*_` (enums), and `Source` classes
  (`SCH_Source*`).
- `doc external` queries extension-injected APIs under the `external` global;
  it requires a session. `doc external` is the right place to discover APIs
  registered by third-party extensions. It has the same shape: bare call lists
  groups, `--class-name <group>` lists interfaces, `--method-name` shows one.
- `doc api --search <keyword>` and `doc format --search <keyword>` find classes,
  methods and types by name or doc text. Results include `name`, `comment`,
  `visibility` and `matchedMethods` (only when a method name matched); open the
  exact entry with `--class-name` / `--method-name`.
- `doc external --session <id>` explores extension-injected API and requires a
  live session.
- Start with `easyeda-pro doc --help`, then follow the subcommand help level by
  level. **Read the relevant signature or format type before writing code that
  uses it**; re-check after the client is upgraded.

### Query progressively — never dump a namespace

`doc` output goes straight into the conversation, so its size is your context
budget. Measured on a v4.1.124 client:

| Command | Result |
| --- | --- |
| `doc api` (no flags) | Every class/interface/enum/type — 714 entries, ~62 000 characters on one line. **Do not run it into the conversation** |
| `doc format` (no flags) | Every format type — 199 entries, ~67 000 characters. **Do not run it into the conversation** |
| `doc api --search <keyword>` | At most 50 matches (`total` reports the real count; if `total` > 50, narrow the keyword). Usually a few KB |
| `doc api --class-name <Class>` | One class's method list only (`name`, `comment`, `visibility`, `hasRemarks`) — ~1–2 KB |
| `doc api --class-name <Class> --method-name <method>` | One method in full (`title`, `remarks`, `params`, `returns`, `example`, `isAsync`) — ~2–3 KB |
| `doc format --class-name <type>` | One type in full (`comment` + `fields`, or `values` for enums) |

Rules:

1. **Search first, then narrow.** `--search` → `--class-name` →
   `--method-name`. Open only the entries the current step actually needs.
2. **Never run a bare `doc api` / `doc format` (or `doc external`) and let it
   reach the conversation.** If a full listing is genuinely unavoidable
   (for example, to discover an unknown class name), redirect it to a file
   under the project's `tmp/` and read back only the lines you need.
3. **One class, then one method.** `--class-name` alone returns just the method
   list; add `--method-name` only for the methods you are about to call.
4. **Don't re-query what you already have.** Keep the narrowed results for the
   current step instead of repeating broader queries; re-query only after a
   client upgrade or when a signature conflicts.
5. **Search is mutually exclusive with the narrowing flags** — do not combine
   `--search` with `--class-name` / `--method-name`.
6. `doc --help`, `doc api --help`, `doc format --help` and
   `doc external --help` are small; read them freely.

### Design-file format is version-bound

Online documentation, community posts, and examples in this skill can be older
than the installed client. Always query the installed client before reading or
writing project files:

```bash
easyeda-pro doc format --search wire            # find the type name (cheap)
easyeda-pro doc format --class-name TMSchComponent
easyeda-pro doc format --class-name TSchAttr
easyeda-pro doc format --class-name TWire
# Avoid the bare `easyeda-pro doc format`: it lists all ~199 types at once
```

- The installed version's `doc format` output is the authority; ignore field
  lists copied from online docs or from this skill.
- Read every field's name, type, and `required` flag before writing a record.
- Re-query after a client update; fields can be added, removed, or renamed.
- After generating or editing a complete `.esch2` / `.epcb2` / `.epan2` source
  file, run `easyeda-pro format validate --file <path>` before opening or
  saving it. The validator expects a **DOCHEAD record stream** (whole-file /
  whole-project export), not a `.eprj3` folder manifest. Inspect the nested
  `value.ok`, `value.summary`, and `value.problems`: the top-level `ok` can stay
  `true` while `value.ok` is `false` when ERRORs remain. Use `--lenient` only
  for legacy editor files and `--max-problems` to limit the report.

## Sessions, invocation and MCP

### Sessions

| Command | Notes |
| --- | --- |
| `open [--path <project>] [--headless true\|false]` | Opens a window and returns `value.sessionId`, `renderId`, `path`, `headless`. `--path` accepts `.eprj`, `.eprj2`, `.eprj3`, `.elib`. Without `--path` it opens a bare editor; `--headless true` hides the window |
| `session list` | Shows every session with `origin` (`cli`/`user`), project `path`, and `title`; do not rely on a `status` field |
| `session close --session <id> --destroy` | Closes the session and its window. **Always pass `--destroy`** for sessions your script created — without it a visible CLI-opened window stays open and keeps a renderer alive |
| `session abort --session <id>` | Last resort for a stuck session; unsaved edits are lost. Never use it on a user-opened window without asking |
| `stop` | Gracefully stops the local service. Use only when the user explicitly asks; never as routine cleanup |
| `activate [--new-window true\|false]` | Brings the server window up and focuses it; `--new-window true` opens a new editor window instead |

- One editor window equals one session. Sessions with `origin:user` belong to
  the user; do not close or abort them.
- `.eprj3` folder projects opened with `--path` stay in two-way sync with the
  editor.
- Close every session you created before finishing so windows do not pile up.

### `invoke` essentials

```bash
"<executable>" invoke --session <session-id> \
  --args '{"key":"value"}' \
  --code-file tmp/operation.js
```

| Item | Rule |
| --- | --- |
| `--session` | Required; the session ID returned by `open` or `session list` |
| `--code` | Source snippet: an **async function body**; use `return` and `await`; the return value is serialized to JSON. The OS command-line limit is about 32 KB on Windows (`ENAMETOOLONG` before the CLI starts) — do not inline large code |
| `--code-file` | Read source from a file (or `-` for stdin). **Use this for large or generated code** instead of `--code "$(cat ...)"` |
| `--fn` | Function name; default `run` |
| `--args` | JSON **object** exposed inside the code as `__CLI__.args`. Non-objects are rejected; omit it to leave `__CLI__.args` undefined |
| `--timeout` | Invocation budget in ms: integer `1-86400000`, default `60000`. On expiry the CLI returns `REQUEST_TIMEOUT` but **does not interrupt the code**; its late result is discarded. Check `error.cause.executionState`. It cannot override `PCB_Document.autoRouting()`'s fixed 900-second cap |
| `ok:true` | For `invoke` this means the code ran, **not** that the operation succeeded. Inspect the returned `value`; throw inside the code on business failure |

- The CLI defaults to the editor extension identity with full permissions; no
  extension-id flag is needed.
- After `save()` or opening a document, do not rely on a fixed sleep. Use
  `SCH_Document.waitForAllDocsConsistent()`,
  `DMT_EditorControl.waitForDocumentReady(tabId)`, and the Source wait APIs
  before reading results.
- Use forward slashes in every path passed into JavaScript.
- To return a `File`/`Blob` through JSON, convert it first:

```javascript
const b64 = await new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.readAsDataURL(blob);
});
```

### MCP server mode

The CLI can also run as an MCP server for agents that prefer tools over shell
commands:

```bash
easyeda-pro --mcp stdio                          # local agents (Claude Code, Cursor, ...)
easyeda-pro --mcp http --port 3030 --token <t>   # remote/browser agents
```

Confirm the current syntax with `easyeda-pro --mcp --help`.

## Execution rules

1. **Discover from the installed client, never from memory or this file.** This
   skill may lag behind API changes; every command, option, argument, API
   signature, and format field must be confirmed from the installed version's
   `--help` or `doc` output. Record the version you are targeting.
2. **Check `ok` on every response.** On failure, read `error.code` and
   `error.message` and adapt; do not continue as if the step succeeded. For
   `invoke`, also inspect `value`: top-level `ok:true` only means the code ran.
   For Source APIs, check the method's own `ok` and throw on failure.
3. **Prefer Source APIs for schematic data**, then await the right barrier:
   `waitForPersistReady` before disk reads/handoff, `waitForAllDocsConsistent`
   before netlist/DRC/region reads. Do not assume a returned write is visible
   to the next read. PCB source is alpha; use canvas APIs unless it works.
4. **Verify artifacts on disk.** When a command claims to write files, confirm
   the files actually exist; for generated source, run `format validate`.
5. **Confirm values and write targets that require user decisions.** Project
   name, target directory, and build/export content must never be invented.
6. **Use forward slashes in paths**; quote paths that contain spaces.
7. **Write only inside the allowed project roots** returned by
   `SYS_FileSystem.getProjectsPaths()`; never write outside them.
8. **Announce long operations** to the user before running them, and raise
   `--timeout` for long `invoke` calls (maximum `86400000` ms).
9. **Close sessions you created** with `session close --session <id> --destroy`
   when done, so editor windows do not pile up. Never close or abort a session
   with `origin:user`.
10. **GUI-only steps belong to the user.** If a step requires interaction with
    the client UI, stop and ask the user.
11. **Never run `stop`, `session abort`, or `activate` without an explicit user
    request.** `stop` shuts down the local service; `abort` can destroy unsaved
    edits.
12. **Never trust online docs or this skill for file-format fields.** Before
    reading or writing `.esch2` / `.epcb2` / `.epan2`, query
    `easyeda-pro doc format --class-name <type>` on the installed client; online
    documentation may not be updated in time.
13. **Query `doc` progressively and keep the context small.** Use
    `--search` → `--class-name` → `--method-name`; never let a bare
    `doc api` / `doc format` / `doc external` listing into the conversation. If a
    full listing is unavoidable, write it to a file under `tmp/` and read back
    only the needed lines.
14. **Use the detected executable and edition.** Examples here use
    `easyeda-pro`; for a `lceda-pro` installation, substitute that name verbatim.
    Never assume one edition exists, and never mix the two.
15. **PCB source is alpha.** Do not rely on `PCB_SourcePrimitiveComponent`
    without probing it at runtime; keep the canvas `PCB_Primitive*` path as the
    fallback.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Command not found / not on `PATH` | Re-run the detector; use the absolute `executable` path, or add `installDir` to `PATH` |
| `doctor` returns `connected:false` or times out | The editor is not running; ask the user to open the client, or start a session with the CLI's open command |
| `doctor` returns `versionMatch:false` | The CLI and bridge versions disagree; ask the user to restart the editor, and upgrade the client if it persists |
| Detector reports `ambiguous:true` | Both mainland and international editions exist; ask the user which one to drive and never mix them |
| `invoke` returns `ok:true` but the expected result is missing | `ok` only means the code ran. Inspect `value`, check the session ID, and confirm a project/document is open |
| Source write returns `ok:true` but the next read is stale | The write is queued, not visible yet. For disk reads call `waitForPersistReady`; for netlist/DRC/region reads call `waitForAllDocsConsistent`; or re-read through Source `get`/`getGeometry` |
| `waitForPersistReady` returns `PERSIST_TIMEOUT` | The queue did not drain; retry with a larger `timeoutMs` (max `120000`). `PERSIST_FAILED` is a real failure and usually will not succeed on retry |
| `waitForAllDocsConsistent` returns `ok:false, timeout:false` with zero duration | The schematic editor is not active; activate/open the schematic, or read through Source APIs instead |
| Source call fails with `PARAM_INVALID` | A reserved key is present (for example `Symbol`, `Device`, `Footprint`, `Unique ID` in `properties`), or an argument shape is wrong. Re-read `doc api --class-name <options-type>` |
| A file write is rejected or invisible | The path is outside the allowed roots. Query `SYS_FileSystem.getProjectsPaths()` and write under `projects/<project>/` |
| `invoke` times out | Raise `--timeout` (integer `1-86400000` ms) and split large operations into batches. The code is **not** interrupted on timeout; check `error.cause.executionState` and avoid re-running side effects blindly |
| Long PCB autorouting times out or leaves 0/0 primitives | `PCB_Document.autoRouting()` blocks and has a fixed 900-second cap that `--timeout` cannot override. Use the `PCB_Document.startAutoRouting` job model and poll `getAutoJobStatus` instead |
| `--code` fails with `ENAMETOOLONG` | The command line is too long; move the source to a file and use `--code-file` |
| File-format fields do not match an example | Online docs and this skill may be stale; query `easyeda-pro doc format --class-name <type>` and re-check the `required` fields |
| `format validate` reports ERROR | Validation is nested: top-level `ok` may stay `true` while `value.ok:false`. Inspect `value.ok` / `value.summary` / `value.problems`, fix the record, line, field and hint, then re-run before opening/saving. Use `--lenient` only for legacy files |
| PowerShell stdout is empty | Use bash instead, or pipe through `\| Out-String` in PowerShell |
| macOS app will not open / Linux AppImage will not execute | macOS: the user must approve it in Finder on first launch; AppImage: it needs `chmod +x` and FUSE support — let the user handle it |
| WSL detects only the Windows client | Prefer running the CLI on the Windows side or in Git Bash so it can reliably reach the desktop editor window |
| `mode switch` refuses a target | ONLINE mode is fixed: it can be neither a target nor switched away from. Only `offline` and `half_offline` are switchable |
| Help output differs from this document | Trust the local `--help`; this skill targets v4.1.70+ and Source APIs from v4.1.83+ |
| Context is filling up after a `doc` query | A bare `doc api` / `doc format` dumped the whole namespace. Query again with `--search` → `--class-name` → `--method-name`; if a full listing is required, redirect it to a file under `tmp/` and read only the needed lines |
| `--search` returns fewer entries than `total` | Results are capped at 50 matches; `total` is the real count. Narrow the keyword (or use a class prefix such as `SCH_` / `PCB_` / `DMT_`) and search again |

## Report when done

Report concisely:

- the detected edition, installation directory, executable, and client version;
- the `doctor` result (endpoint, `connected`, `versionMatch`) and the run mode
  reported by `mode query`;
- whether Source APIs were used, and which wait barrier was awaited;
- the commands actually run (or the final help-derived workflow);
- the produced artifacts and their absolute paths;
- the session shutdown result, plus any failed step and its error message.
