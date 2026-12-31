# Blender

[中文](README_CN.md)

Official Blender CLI guidance and a lightweight 3D finished-model viewer plugin by Z.ai. It does not bundle or modify Blender and keeps no resident Blender process: modeling uses the official `blender` executable with `bpy` scripts, while finished models are showcased interactively inside ZCode's side panel through a stateless MCP 2.0 App.

## Quick Start

Ask the Agent:

- "Set up Blender" — the `setup` skill detects an existing installation or installs and verifies Blender after explicit consent.
- "Model a low-poly turtle in Blender and show me the result" — the `cli` skill writes `bpy` scripts to build and visually verify the model, then calls `show_model` to display the finished 3D asset in ZCode's side panel.
- "Show `models/chair.glb` (or `scene.blend`)" — opens the 3D viewer directly. You can also open the **Blender 3D** panel manually from the sidebar to pick workspace models.

## 3D Model Showcase Panel

- **Supported formats**: `.glb` (recommended — streamed directly without launching Blender), `.gltf` (local workspace `.bin` and texture URIs are inlined safely), and `.blend` (converted on demand by a short-lived `blender --background` export into bounded plugin cache without touching the source `.blend`).
- **Controls**: orbit / pan / zoom, auto-framing, Iso / Front / Side / Top camera presets, wireframe toggle, ground grid toggle, optional turntable spin (off by default), triangle and dimension stats, plus automatic ZCode theme and language syncing.
- **Stateless & low resource footprint**:
  - Built on MCP 2.0 (`@modelcontextprotocol/server@2.0.0` + `@modelcontextprotocol/ext-apps@2.0.0`) with a stateless server factory and `"isolation": "workspace"` so all sessions in a workspace share one lightweight Node process. No persistent Blender daemon, no filesystem watchers, and zero in-memory file buffering (4 MiB on-demand disk chunks).
  - Three.js renders on demand (near-zero idle GPU usage) and disposes WebGL resources when the panel closes.

## Tools and Settings

| Tool | Visibility | Purpose |
| --- | --- | --- |
| `show_model` | model & app | Open a workspace `.glb`, `.gltf`, or `.blend` file in the 3D viewer panel |
| `list_models` | app only | List displayable 3D files in the workspace for the panel picker (no model context overhead) |

- Optional `blenderPath` setting: full path to the official `blender` executable. Leave empty to auto-detect from `PATH` and common install locations. Previewing exported `.glb` files works even without Blender installed.

## CLI Workflow and Permissions

- Modeling, rendering, and export run headlessly with `--background` by default so the desktop Blender window does not pop up and interrupt your workflow; finished models are showcased inside ZCode's side panel. The desktop GUI is launched only when you explicitly ask to open or edit the project in Blender (in which case it follows Blender's normal save/close flow before reopening; see [skills/cli/SKILL.md](skills/cli/SKILL.md)).
- Installing Blender requires explicit user request or consent. No account or API key is needed. Exported `.blend` preview caches live inside plugin-owned data storage with automatic LRU pruning. Platform installation paths differ; Windows and Linux runtime behavior has not been validated for this plugin.
- References: [Blender downloads](https://www.blender.org/download/), [CLI manual](https://docs.blender.org/manual/en/latest/advanced/command_line/arguments.html), [Python API](https://docs.blender.org/api/current/).

## Changelog

- `0.5.2`: Switched the default CLI modeling workflow to headless `--background` execution paired with sidebar 3D preview so the Blender desktop app no longer pops up unless explicitly requested.
- `0.5.1`: Fixed LRU cache eviction ordering and `.gltf` external-asset cache invalidation, added pre-read `.gltf` asset size validation and atomic cache writes, guarded WebGL initialization failures with a bilingual error overlay, synced `.claude-plugin/plugin.json`, and hardened the fallback temp cache directory.
- `0.5.0`: Added a stateless MCP 2.0 Three.js 3D showcase side panel (`show_model`) while keeping the official Blender CLI `setup` and `cli` skills from `0.4.x`.
- This plugin retains the package GPL-3.0-or-later license; Blender is distributed separately under its upstream license; bundled runtime notices are shipped in `dist/THIRD_PARTY_NOTICES.txt`.
