# SuperSwarm

[简体中文](README_CN.md) | English · [Project home](https://github.com/Qiyuanqiii/super-swarm)

Use `/swarm` to split a job among ZCode agents and have a separate agent check their work. Open **SuperSwarm** in the sidebar to see who’s working on each task and why a reviewer approved a revision or sent it back.

## Using SuperSwarm

You’ll need Node.js 24 or later and a ZCode Desktop build with plugin panel support. Install and enable **SuperSwarm** in the marketplace, check that the `team` MCP server is connected, then start a new session.

Open **SuperSwarm** in the sidebar to try the example. The first draft of a setup guide lists `npm ci` and `npm start` but leaves out the Node.js version required by `package.json`. Replay the review to see what the reviewer caught and how the second draft fixed it. The example runs in memory without reading project files or calling a model.

Try this in a project with a README and a `package.json` file.

```text
/swarm Can I get this project running by following the README? Have one agent read the setup steps, another check package.json, and a third cross-check their findings. Read files only. Don't run commands or edit anything.
```

| Command | What it does |
| --- | --- |
| `/swarm demo` | Open the example board in chat. |
| `/swarm board` | Open the current board and get a local browser link. |
| `/swarm status` | Check overall progress. |
| `/swarm tasks` | See the status of each task. |
| `/swarm list` | List runs in this workspace. |

A review applies only to the revision the reviewer saw. If a test task depends on an API specification and you reopen the specification task, SuperSwarm reopens the test task too. Unrelated tasks keep their approvals.

## Permissions and local data

- SuperSwarm uses ZCode’s Agent tool, local MCP permissions and your current model quota. ZCode controls file and shell access. Agents can use the tools and services you’ve authorized.
- ZCode runs `node server.mjs` over standard input and output. The plugin needs no additional account or API key. It has no hooks or telemetry and makes no external API calls. The board listens on a random port on `127.0.0.1`. Its link expires when the MCP server stops.
- Tasks, messages, reviews and supporting evidence are stored in `boards.sqlite` in the plugin data directory. The browser saves display preferences locally. Keep the database, board links, invitations and role keys private.
- Resume a run in the session that started it. `/swarm list` only lists runs. If you switch from a local installation to the marketplace version, enable one copy at a time and keep the old data. The two installations may use different directories.

If the panel is missing, check `node --version` and the `team` connection, then start a new session.

## Credits and license

[ZipZipPipe](https://space.bilibili.com/4168597) designed and illustrated the original GLM fox character. See [Bilibili, image 3](https://www.bilibili.com/opus/1233069202138464289) and [Pixiv, image 7 and terms of use](https://www.pixiv.net/artworks/148186519). **Credit the artist when using the portraits and stickers. They are for non-commercial use only.**

The [portraits and stickers](https://github.com/Qiyuanqiii/super-swarm/tree/v2.2.0/zcode/zcode-swarm/ui) were redrawn for SuperSwarm, with the [AI Moe Atlas GLM model sheet](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/public/generated/super-chibi-v1/glm/turnaround-v1.png) as an additional reference. Neither the original illustration nor the model sheet is included.

The [MIT license](LICENSE) covers the plugin code. Neither it nor the [Atlas code license](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/LICENSE) covers the character artwork. The installed package lists licenses for the MCP Apps SDK and its dependencies in `dist/THIRD_PARTY_NOTICES.txt`.
