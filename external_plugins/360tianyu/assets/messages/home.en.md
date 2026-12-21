# 360TianYu

Use application hardening, security scans, existing task queries, and AI interpretation in ZCode. Choose a command below and describe the request in natural language.

## Contents

- [Capabilities](#capabilities)
- [Commands](#commands)
- [Examples](#examples)
- [Next step](#next-step)

## Capabilities

- Application hardening: review options, submit a task, track progress, and retrieve artifacts.
- Security scans: retrieve findings, evidence, and a task report within actual product coverage.
- Existing tasks: check status and details, retrieve results, or resume AI interpretation using real task identifiers.
- Guidance: read the manual or quick start and configure working directories, tools, and credentials.

## Commands

| Command | Purpose |
| --- | --- |
| `/360tianyu:help` | Standard manual, optionally for a topic or command |
| `/360tianyu:quickstart` | Quick start, optionally for a business goal |
| `/360tianyu:setup` | Environment, credentials, and readiness checks |
| `/360tianyu:jiagu` | Application hardening, progress, and artifacts |
| `/360tianyu:scan` | Security scans, findings, and reports |
| `/360tianyu:status` | Status of existing hardening, scan, or AI tasks |
| `/360tianyu:details` | Existing task details or risk findings only |
| `/360tianyu:download` | Existing hardening artifacts or platform scan report content |
| `/360tianyu:ai-analysis` | Create or resume AI interpretation for an existing scan |
| `/360tianyu:run` | General entry point and combined workflows |

## Examples

```text
/360tianyu:quickstart APK hardening
/360tianyu:help credential setup
/360tianyu:setup Configure temporary hardening credentials without restarting ZCode
/360tianyu:jiagu Harden release.apk in the workspace after reviewing the required options
```

Replace the example `release.apk` with the actual input path. New tasks may consume product quota. Enter API ID and API KEY privately on your machine, keeping their values out of chat. Each hardening or scan task has one complete report; AI interpretation is included in its scan report.

## Next step

Use `/360tianyu:quickstart` for first-use steps or `/360tianyu:setup` to prepare execution. For an existing task, provide its business category, platform, and real task ID.

**Command tips**: Manual `/360tianyu:help`; quick start `/360tianyu:quickstart`.
