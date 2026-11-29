# odoo-file-manual (odoo规范手册)

A ZCode plugin that initializes an "odoo file manual" (odoo规范手册) folder in the current project and generates a **long-lived** set of file specification standards for it: standards documents, per-language usage knowledge bases extracted from real source code, bundled default standards calibrated to the project's actual Odoo version, plus a binding AGENTS.md section that makes all future feature development in the project follow the manual automatically.

Built for multi-version Odoo maintenance and custom module development (version calibration for Odoo 14/16/17/18/19/20); it also degrades gracefully for non-Odoo projects (generic standards).

## Features

- **Standards documents 01–08**: after analyzing the project's stack, directory layout, lint/editor config, naming conventions and git state, the plugin generates five standards — file naming, directory structure, coding, documentation, version control & changes. Odoo projects additionally get three **operational process standards**: module upgrade (06), module install & testing (07), and module creation from scratch (08). After initialization, creating / upgrading / install-testing modules follows these processes.
- **Per-language usage summaries**: scans the project's real source and generates an entry-style knowledge base per language actually used (`source: path:line` + a 5–20 line verbatim source fence + key points); chapters are derived from patterns actually found (for Odoo JS that means OWL component syntax). Languages already covered by an existing knowledge base (e.g. `odoo19用法.md`) are referenced instead of duplicated. Every entry must come from real project source — fabrication is forbidden.
- **Bundled default standards (shipped with the plugin, 11 files in 4 categories)**:
  - **Format standards**: `py格式标准.txt`, `xml格式标准.txt` (entry-style usage-document format & management rules)
  - **Standards templates**: five templates (naming / directory / coding / documentation / version control) used as blueprints for documents 01–05, each with a version-sensitive verification checklist to be filled in from the project's real source
  - **Process templates**: three placeholder-based process templates (upgrade / install-test / create) covering pre-flight checks, deprecated-API audit tables, porting steps, install verification, an 8-mode problem-triage section, fix loops and checklists
  - **Version-difference reference**: `odoo14-20版本差异汇总.txt` — full cross-version differences for Odoo 14/16/17/18/19/20 (per-version timelines, Python/XML cross-version index, errata, migration checklist), every boundary verified by grepping source
- **Version calibration**: the bundled defaults are pinned to the Odoo 19 baseline and act as a **baseline reference only** — version-agnostic methodology (entry templates, fence detection, validation commands) applies directly, while version-specific conventions are first located via the 14–20 difference reference and then verified one by one against the project's real source; anything unverifiable is marked "待定 (pending)". Priority: **project source > project-own standards > bundled defaults**.
- **AGENTS.md long-term binding**: on initialization the plugin writes a marker-wrapped section into the project-root `AGENTS.md` (idempotent, never duplicated) declaring that any future feature work must read the relevant standards first, consult the usage summaries, and follow the matching operational process for module creation/upgrade/install-testing — so the standards keep binding future sessions. Content outside the markers is never touched.

Initialization is fully idempotent: an existing folder only gains missing items, nothing is overwritten; apart from the controlled AGENTS.md section, the plugin writes only inside the `odoo规范手册/` folder.

## Install

Plugin Marketplace → search **odoo-file-manual (odoo规范手册)** → Install.

For local development, add this directory (it contains `marketplace.json`) as a plugin marketplace root in ZCode, then install from your personal list.

## Usage

Start a new task and send:

> 在当前项目初始化 odoo规范手册

or use the command: `/init-odoo-file-manual` (optional argument sets the folder name; default `odoo规范手册`, e.g. `odoo-file-manual` for an English name).

**Expected result**: an `odoo规范手册/` folder (structure below) and an AGENTS.md binding section appear at the project root; afterwards, when you ask the assistant to add features or create/upgrade/install-test modules in this project, it reads the matching standards and process first.

```text
odoo规范手册/
├── README.md                  # manual overview: binding statement + action→chapter map + index
├── 01-文件命名规范.md … 05-版本控制与变更规范.md
├── 06-模块升级流程模版.md      # Odoo projects
├── 07-模块安装测试流程.md      # Odoo projects
├── 08-模块创建流程.md          # Odoo projects
├── 用法汇总/                   # js用法.md, scss用法.md, python用法.md, xml用法.md …
└── 默认标准/                   # verbatim copies of the 11 bundled standards + a README
```

## Version history (highlights)

0.1.0 initial six standards docs｜0.2.0 bundled defaults｜0.3.0 repositioned as a version-calibrated baseline reference｜0.4.0 AGENTS.md binding｜0.5.0 per-language usage summaries｜0.6.0–0.7.0 upgrade process, multi-category defaults｜0.8.0–0.9.0 renamed to odoo-file-manual / odoo规范手册｜0.10.0–0.12.0 install-test process, module-creation process, ORM semantic-difference triage｜0.13.0–0.16.0 version-difference reference, standards templates, install-test 8 modes (incl. browser-automation channel failures)｜0.16.1 release finalization (author, license, public docs)

## Author & License

Author: 何卜永 (He Buyong) · License: [MIT](LICENSE)
