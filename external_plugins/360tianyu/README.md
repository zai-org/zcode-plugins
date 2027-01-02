# 360TianYu ZCode Plugin

[简体中文](README_CN.md)

Use 360TianYu in ZCode for application hardening, security scans, task tracking, artifact and report retrieval, risk queries, and AI interpretation. Version `0.1.19` is listed under `developer-tools`.

## Contents

- [Usage](#usage)
- [Manual and quick start](#manual-and-quick-start)
- [Consistent replies and command tips](#consistent-replies-and-command-tips)
- [Credential setup](#credential-setup)
- [Dependencies, permissions, and side effects](#dependencies-permissions-and-side-effects)
- [Offline content and updates](#offline-content-and-updates)
- [Provenance and verification](#provenance-and-verification)

## Usage

Install and enable `360tianyu` from this project's local marketplace. Describe the task naturally, or use:

```text
/360tianyu:help
/360tianyu:quickstart APK hardening
/360tianyu:setup Configure the environment for Android hardening
/360tianyu:jiagu Harden release.apk in the workspace with 360TianYu
/360tianyu:scan Scan release.apk and summarize security findings
/360tianyu:status Check Android scan task <taskId>
/360tianyu:details Show only risk findings for Android scan task <taskId>
/360tianyu:download Download the artifact for Android APK hardening task <taskId>
/360tianyu:ai-analysis Explain the risks in Android scan task <taskId>
```

Provide the real task ID for queries, or the input file and required options for a new task. Replace the example placeholders with actual IDs. Commands pass natural-language requests to the `360tianyu` Skill and load the relevant business references; they do not use a fixed CLI option protocol.

| Command | Scope |
| --- | --- |
| [`/360tianyu:help`](commands/help.md) | Standard user manual or instructions for a specific topic or command |
| [`/360tianyu:quickstart`](commands/quickstart.md) | Short first-use steps and examples tailored to a business goal |
| [`/360tianyu:run`](commands/run.md) | General routing, consultation, and combinations of authorized workflows |
| [`/360tianyu:setup`](commands/setup.md) | Working directory, tool capabilities, credential guidance, and readiness checks; creates no business tasks |
| [`/360tianyu:jiagu`](commands/jiagu.md) | Application hardening, progress, artifacts, and the task report; resumes an existing task when supplied |
| [`/360tianyu:scan`](commands/scan.md) | Security scans within actual product coverage, results, and the task report; resumes an existing task when supplied |
| [`/360tianyu:status`](commands/status.md) | Status of existing hardening, scan, or AI interpretation tasks |
| [`/360tianyu:details`](commands/details.md) | Existing hardening details, full scan details, or risk findings only |
| [`/360tianyu:download`](commands/download.md) | Existing hardening artifacts or platform scan report content for inclusion in the single task report |
| [`/360tianyu:ai-analysis`](commands/ai-analysis.md) | Create or resume AI interpretation for an existing scan; merge results into its task report |

`status`, `details`, and `download` never create tasks. AI status queries also need the existing analysis ID. New tasks require the corresponding user request, inputs, and authorization for resource use. Consultation alone creates no tasks. Use `/360tianyu:run` for combined workflows, such as a scan followed by AI interpretation. See the [command guide](COMMANDS.md) for parameters, shared execution requirements, and recovery.

- [Skill entry](skills/360tianyu/SKILL.md)
- [Offline reference index](skills/360tianyu/references/index.md)
- [ZCode tools and credential setup](ZCODE.md)
- [Working directories, shells, and privileges](skills/360tianyu/references/execution-environment.md)
- [One report per task and feature states](skills/360tianyu/references/task-report.md)
- [Hardening report template](skills/360tianyu/assets/report-templates/hardening.md) / [Scan report template](skills/360tianyu/assets/report-templates/detection.md)

Each hardening or scan task produces one complete, self-contained report with a table of contents and a summary. Its task process records business steps, parameters, feature states, results, and recovery information, without a separate parameter record. Reports omit concrete API identifiers, request addresses, and call logs in every section, including error summaries and appendices. For address parameters, retain the field and configuration status while replacing the address as required by the report rules. Redact sensitive values and mark unknowns.

Use the bundled hardening or scan template for the selected business. Across platforms, subtypes, and repeated tasks, keep the same title, chapter order, fixed steps, basic fields, and table headers; put service differences in the relevant content and retain unexecuted or inapplicable steps with an explanation. Record process times to the second as `yyyy-mm-dd HH:MM:SS`, using 24-hour time and one time zone stated in the report. Mark missing historical times instead of inventing seconds. Default to one Markdown report in `output/` in the confirmed working directory, or the final format specified by the user. Include AI interpretation in the same scan report.

The business references are in Chinese; these English examples invoke the same workflows.

## Manual and quick start

Use `/360tianyu:help` to display the standard manual with a table of contents in the conversation, or ask for a topic with `/360tianyu:help jiagu` or `/360tianyu:help credential setup`. Use `/360tianyu:quickstart` for the five first-use steps, or specify a goal such as `/360tianyu:quickstart application scans`.

Both commands provide instructions and examples only. They do not probe the environment, read credentials, create business directories, or send business requests. Use `setup` for actual configuration checks and the appropriate business command for execution. Bundled guides in Chinese: [User manual](MANUAL.md) / [Quick start](QUICKSTART.md). Explanations follow the user's language while preserving command and parameter names.

## Consistent replies and command tips

Selecting this Skill from the `/` menu (often called `/360tianyu`), or invoking `run`, without a request displays the same capabilities, ten commands, examples, and next step. For a specific request, replies follow `Current request → Result / status → Next step → Command tips`, ending with `help`, `quickstart`, and at most one relevant command. See the [reply rules](OUTPUT.md). Task reports retain their business templates.

## Credential setup

Keep the actual API_ID and API_KEY values out of chat. This plugin uses command tools in the current ZCode session to read process environment variables; follow the [supported configuration steps](ZCODE.md#本插件的配置步骤). It provides no MCP server or credential form, so do not use MCP settings or model-provider API Key settings for these business credentials. See the [official capability check](ZCODE.md#官方配置能力核对) for the scope of each configuration mechanism.

For the current ZCode session, use [temporary credentials without restarting](TEMPORARY-CREDENTIALS.md). The user enters both values privately in an independent terminal using the bundled Shell or PowerShell helper. A restricted reference is valid for one hour and supplies only the current business process; clear it when finished. This route does not require Python. Reuse an existing usable configuration.

The conventional [Windows](skills/360tianyu/references/credential-setup/windows.md) and [macOS/Linux](skills/360tianyu/references/credential-setup/macos-linux.md) environment routes remain available: restart after setting Windows user variables, or launch a fresh client with the hidden-input helper. Verify readiness in the actual business tool without creating a task. If the temporary route is unavailable, explain the limitation and use a viable conventional route without changing policy or installing an interpreter.

## Dependencies, permissions, and side effects

The Agent in the current ZCode session follows the Skill and command, using the session's existing tools for files and HTTP requests. Execution requires suitable file read/write and command or HTTP permissions, valid 360TianYu product resources, and APIId/APIKey credentials for the requested operation. Check the API response to determine whether the operation is authorized. See [ZCode setup](ZCODE.md) for configuration; keep both ID and KEY values out of project files and chat.

Confirm a dedicated working directory before execution. If the user has none and agrees, use `.tianyu` in the current project. Keep necessary helper scripts together in the current task's temporary directory and reuse them. The [execution policy](skills/360tianyu/references/execution-environment.md) defines directory boundaries, the Windows PowerShell probe and silent cmd fallback, ordinary privileges by default, and the two privilege exceptions.

This plugin includes no standalone HTTP execution service, MCP server, Hook, UI panel, additional model service, or plugin dependency. Python 3.9+ is for maintenance, validation, and builds; guidance and temporary credentials do not require it. The Shell helper uses Bash 3.2+ and system utilities; the Windows helper requires permitted PowerShell script execution and system encryption. Users enter values in an independent local terminal. See the [temporary configuration guide](TEMPORARY-CREDENTIALS.md) for permissions, storage, expiry, and cleanup.

Uploads and business requests use `https://api.tianyu.360.cn`, or the deployment address configured by the user. They send the selected application and required parameters and may incur charges or consume purchased quota. Execution tools save business artifacts and the single complete report for each task in the confirmed working directory or a separately authorized output location. On request, documentation checks access public resources at `https://jiagu.360.cn` and `s0–s4.ssl.qhimg.com`, writing candidates to the current task's dedicated temporary directory. Original documentation images are bundled for offline use.

## Offline content and updates

The package includes all required references, examples, images, source snapshots, and maintenance scripts: 14 endpoints, 48 error codes, 144 hardening parameter rows, and 127 detection response field definitions. Load only the relevant reference fragments during normal use.

Official API documentation: [360TianYu API center](https://jiagu.360.cn/#/global/api/center). Use the bundled [documentation update procedure](skills/360tianyu/references/updates.md) to inspect public updates and rebuild local references. When installation content changes, bump the plugin manifest and marketplace versions together and rebuild the ZCode package.

## Provenance and verification

To verify the unpacked plugin files, run `shasum -a 256 -c SHA256SUMS` or `sha256sum -c SHA256SUMS` from the plugin root.

Format reference: [ZCode plugin development guide](https://github.com/zai-org/zcode-plugins/blob/0cc58d6aa29644f50af1d7ac2fa4c4eb7ada95d9/docs/PLUGIN_DEVELOPMENT.md). See [NOTICE.md](NOTICE.md) for material sources and licensing notes.

Validate plugin structure, installation packages, command names and Skill bindings, and documentation integrity in the source directory. Runtime acceptance in ZCode should verify Skill discovery, all ten commands, credential access, signing, and actual results; documentation checks do not establish successful API integration.
