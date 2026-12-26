# Agenteca

[中文说明](./README_CN.md)

Search, inspect, install and update AI agent packages (skills, agents, commands, hooks, MCP servers) from the [Agenteca](https://agenteca.org) catalog, without leaving ZCode. Every change is shown as a plan before anything is written.

## What it does

- Declares the `agenteca` MCP server, hosted at `https://agenteca.org/mcp`. It only reads the public catalog: `catalog_search`, `package_info`, `catalog_uses` and `catalog_packs`. No account and no key.
- Ships the `hub` skill. Ask the agent `/hub search <words>`, `/hub info <package>`, `/hub install <package>`, `/hub packs` (ready-made sets of packages by profession, installed with `/hub install pack:<name>`), `/hub update`, `/hub remove <package>`, `/hub list` or `/hub outdated`, or simply ask it to find or install a skill, an agent or an MCP server.

## How installing works

Installing, updating and removing go through `ahub`, the open-source Agenteca command line (Apache-2.0, [Agenteca/agenteca-cli](https://github.com/Agenteca/agenteca-cli)):

1. The agent runs `npx -y @agenteca/cli@0.8.6 add <package> --tool zcode --dry-run --json`. Nothing is written.
2. It shows you the whole plan: the tools that receive the package, every file written or removed, every configuration entry changed, every hook and MCP server with its exact command, and the result of the security scan.
3. Only after you agree does it run the same command with `--yes --expect-plan <planHash>`, which applies exactly that plan or stops if anything changed.

Every package is scanned before installation (hidden Unicode characters, downloads executed directly, encoded commands…); a critical finding blocks it. Files you edited by hand are never overwritten without your file-by-file agreement.

## Network access, dependencies and side effects

- **Network**: searches and package names go to `agenteca.org`. `npx` downloads `@agenteca/cli` from the npm registry on first use; `ahub` then reads the chosen package from its git repository (only the folder it needs, when the host allows it) or from the catalog.
- **Dependencies**: Node.js 22 or later (for `npx`) and `git`.
- **Commands**: the skill runs `npx -y @agenteca/cli@0.8.6 …` in your project folder, and only for what you ask. ZCode asks before each command.
- **Files**: installing writes the package's files into your project (or your user folder with `-g`), under the paths ZCode reads (`.agents/skills`, `.zcode/agents`, `.zcode/commands`, `.zcode/config.json`), plus `apm.yml` and `apm.lock.yaml` so that it can be updated or removed cleanly.
- **Install counts**: after an installation, `ahub` may send an anonymous count (package, version, tool) to the catalog. It says so the first time, before sending anything; turn it off with `npx -y @agenteca/cli@0.8.6 config set install-count off`.
- The plugin itself registers no hooks.

## Third-party components and license

| Component | License | Source |
| --- | --- | --- |
| `hub` skill and plugin manifest | Apache-2.0 | https://github.com/Agenteca/agenteca-zcode |
| `@agenteca/cli` (`ahub`) | Apache-2.0 | https://github.com/Agenteca/agenteca-cli |
| Agenteca MCP server (`agenteca.org/mcp`) | AGPL-3.0 (server code) | https://github.com/Agenteca/agenteca-server |

Packages installed from the catalog keep their own licenses, shown on each package page.

Privacy policy: https://agenteca.org/privacy
