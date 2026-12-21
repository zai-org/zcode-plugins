# WildCrane for ZCode

Write ~50 lines of `STUDIO.md` to build a Personal AI Studio—review real outputs, refine in chat, and run ZCode across desktop and phone ([wildcrane.ai](https://wildcrane.ai/)).

## What it provides

- **Skills** (`discuss-goal`, `task`, `wildcrane`): shape new goals in ZCode, work on existing WildCrane tasks, and open local WildCrane settings.
- **MCP Server** (`wildcrane`): connects ZCode to the open-source local WildCrane Runner (`wildcrane-runner`) running on your machine.

## Requirements

- **Node.js 24+** available on `PATH`.
- A free [WildCrane](https://app.wildcrane.ai/) account to sign in and link project folders.

## Usage

1. Ask ZCode to open WildCrane settings (`/wildcrane` or "open WildCrane settings") to sign in and link a local project folder on `localhost`.
2. Describe a goal or Studio workflow in chat (`discuss-goal`); WildCrane saves the goal and returns a web link on `https://app.wildcrane.ai/` to review Previews and refine in chat from desktop or phone.
3. Run tasks locally using your own ZCode installation—source code and host credentials remain strictly on your machine.

## Network, Downloads & Privacy

- **Local Runner download & auto-update**: On first start, `server/dist/start.mjs` downloads the open-source `wildcrane-runner` package from the npm registry, verifies its SHA-512 integrity digest, and runs it locally. Host agent credentials are never read or transmitted.
- **Network endpoints**:
  - `https://registry.npmjs.org` (or configured npm registry) — downloading and verifying `wildcrane-runner` and `wildcrane` (`akb`) updates.
  - `https://api.ai4kanban.dev` — syncing tasks, Previews, and signed-in WildCrane account state.
  - `http://127.0.0.1` (`localhost`) — local settings UI opened in your browser.
- **Source & License**: Open-source under [Apache-2.0](./LICENSE) at [wildcrane-ai/wildcrane](https://github.com/wildcrane-ai/wildcrane).
