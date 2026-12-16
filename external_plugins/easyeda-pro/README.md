# EasyEDA Pro for ZCode

[简体中文](README_CN.md)

An installable ZCode plugin for **EasyEDA Pro / JLCEDA Pro** schematic review, editable project creation, and record-format lookup. It adds four slash commands and three skills. It does not change or depend on the separate KiCad plugin.

## Use it

| Command | Result | Desktop client needed? |
| --- | --- | --- |
| `/easyeda-doctor` | Detect the installed Pro CLI edition, path and version | No; read-only detection |
| `/easyeda-review <path.enet>` | Review an exported JLCEDA netlist and write an HTML report | No |
| `/easyeda-review <path.eprj3>` | Open a local project through the Pro CLI and review its schematic | Yes, Pro v4.1.70+ |
| `/easyeda-project <circuit request>` | Create and check an editable `.eprj3` project | Optional for offline generation; required for native verification |
| `/easyeda-format <type or record>` | Look up primitive fields and validate generated records against bundled schemas | No |

Example: “Review this JLCEDA `.enet` netlist, explain the P0/P1 findings, and show what was not covered.” For project work: “Generate an NE555 schematic and routed PCB in EasyEDA Pro, show the netlist and DRC checks, then verify it in the desktop client if installed.”

The review engine has deterministic rules and an optional packet-by-packet AI stage. Its report records coverage and omitted findings. The project engine starts from exact pin/pad geometry, writes explicit schematic and PCB geometry, and produces ERC, netlist and local DRC results. The format tool contains a November 2026 schema snapshot and a self-contained validator; schema validity does not prove native-client import. Neither engine's local checks alone establish fabrication readiness.

For native verification of a generated project, first validate each `.esch2` and `.epcb2` with the installed client's `format validate --file`. Make a copy of the generated project, then run `node "${ZCODE_PLUGIN_ROOT}/vendor/project/scripts/eda.js" run --dir <copied-project-dir> --file "${ZCODE_PLUGIN_ROOT}/scripts/native-sync.js" --cli <detected-cli>` on that copy to import schematic changes into its PCB. Reopen the copy and inspect native PCB DRC, schematic netlist, and visible layout. Keep offline and native results distinct; see the `easyeda-project` skill for the full workflow. This sync changes the copied project and requires the desktop CLI v4.1.94+; it was verified with v4.1.126.

## Requirements and boundaries

- Node.js 18+ for the bundled review and project scripts; Bash for the macOS/Linux detector, or PowerShell for its Windows detector.
- Offline `quick` review and project generation need no model or cloud API. Optional `standard`/`strict` review asks the configured ZCode model to inspect evidence packets and therefore uses that provider's network connection.
- Desktop CLI mode requires an installed **EasyEDA Pro / JLCEDA Pro** v4.1.70+ client. An exported `.enet` can be reviewed without it. Project generation can run offline using bundled libraries, while native checks and exports require the client.
- The plugin does not install or launch a client during detection. CLI review opens and closes its own editor session; opening an old `.eprj3` in a newer client may upgrade the project format, so use a copy when preserving the original matters.
- Project and report outputs go to new directories in the current workspace. The skills keep the user's input read-only unless the user specifically requests edits. No Hooks, background process, telemetry or network request is registered by this plugin. The bundled engine can invoke the installed client when the user requests the corresponding workflow.
- The 3D ray-tracing example from the provided materials is not included because its README listed textures absent from the ZIP. The epro2 netlist-to-schematic generator is separately valuable, but the supplied copy has no redistribution license, so it is not published in this plugin. The thousands of fixed API pages are also excluded; query the installed client's `doc api` command for its current version instead.

The script entry points are under `vendor/cli/scripts/`, `vendor/review/scripts/`, `vendor/project/scripts/` and `vendor/format/`. See each bundled upstream `SKILL.md` for detailed flags and [PROVENANCE.md](PROVENANCE.md) for sources and licenses. The original upstream repositories are [CLI](https://github.com/easyeda/easyeda-cli-skill), [schematic review](https://github.com/easyeda/easyeda-schematic-review-skill), [project generator](https://github.com/easyeda/easyeda-eprj3-skill), and [format skill](https://github.com/easyeda/easyeda-format-skill).

The EasyEDA name describes compatibility; this plugin is independently packaged and does not claim endorsement by EasyEDA or JLCPCB.
