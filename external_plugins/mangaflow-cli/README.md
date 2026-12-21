# MangaFlow CLI (`mangaflow-cli`)

A ZCode plugin that lets the Agent operate MangaFlow canvases, episodes and the Film Center through the official `mangaflow` command-line interface.

## What it does

- Model and point quotes, including lowest-cost comparison per task
- Canvas and episode production: prompts, node editing, media generation, imports, pipelines and recovery
- Automatic editing and the Film Center: film cutting, subtitle and voice configuration at submission, downloads
- Timeline, subtitle text/timing, timbre and reread edits, shot candidate auditions
- Workflow batch quotes, submission, progress, pause/stop, retry and recovery
- AI film review, review issues, comments, review links and exports

## Requirements

- The `mangaflow` CLI must be installed and available on `PATH`.
- Node.js with npm is required to install the CLI (it ships as an npm tarball).
- A MangaFlow account: run `mangaflow login web` to authorize, `mangaflow auth status` to check.

The skill bundles installer scripts (`skills/mangaflow-cli/scripts/`) for Windows (`install-mangaflow-cli.bat` / `.ps1`) and macOS/Linux (`install-mangaflow-cli.sh`). Each script takes the manifest URL provided by your MangaFlow deployment or product documentation, verifies the SHA-256 checksum, installs the tarball, and checks the installed version.

## Network access

The CLI communicates with the MangaFlow API and web app over HTTPS, and returns `webUrl` links that open in the signed-in side panel.

## Permissions and side effects

- The plugin stores no credentials. Authentication is handled entirely by the `mangaflow` CLI (`mangaflow login web`).
- Operations create and modify resources (canvases, episodes, nodes, uploads, saved edits) inside the user's authorized MangaFlow workspace.
- Media generation, batch and film tasks consume MangaFlow points. Before any paid work the skill obtains and presents a quote, follows the module's confirmation method, and reports actual billed, refunded and net points from the receipt. Destructive actions require the user's explicit intent.
- Capability discovery (`mangaflow capabilities`, `deployment --features`) degrades gracefully on older servers.

## How to trigger

Ask ZCode in natural language, for example:

- "Create a MangaFlow canvas and generate the first episode"
- "Quote the lowest-cost video model for this shot"
- "Check my MangaFlow login status"

The Agent loads the `mangaflow-cli` skill automatically for MangaFlow requests, or you can select it from the composer skill picker.

## Contents

- `skills/mangaflow-cli/SKILL.md` — operating rules, routing and confirmation policy
- `skills/mangaflow-cli/commands/` — 32 command reference documents
- `skills/mangaflow-cli/examples/` — end-to-end walkthroughs
- `skills/mangaflow-cli/scripts/` — CLI installer scripts

## License

MIT — see [LICENSE](./LICENSE).
