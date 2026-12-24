# SuperSwarm

[简体中文](README_CN.md) · [Source project](https://github.com/Qiyuanqiii/super-swarm)

Use ZCode agents to split work, track dependencies and check the evidence for each revision. When a prerequisite changes, SuperSwarm reopens affected tasks and preserves unrelated reviews.

## Try the board

Install **SuperSwarm** from the plugin marketplace and enable the `team` MCP server. Node.js 24 or newer must be on PATH. In a new ZCode session, select **SuperSwarm** in the sidebar. The example runs in memory without reading your project or calling a model. Open the task graph or replay events to see a reviewer request changes and accept a revision.

To run a read-only task, open a project with a README and a package manifest, then enter:

```text
/swarm Compare the README setup instructions with package.json. Assign one reader to each file. Have an independent reviewer check the original files. Do not edit files.
```

| Command | Result |
| --- | --- |
| `/swarm demo` | Open a separate example through the chat tool. |
| `/swarm board` | View the active board and get a private loopback link. |
| `/swarm status` or `/swarm tasks` | Inspect progress or the task list. |
| `/swarm list` | List runs for the current workspace. |

The coordinator assigns work to `super-swarm:worker`. A fresh `super-swarm:verifier` checks the requirements and original artifacts. Only reviews for the current revision count. Keep the coordinating session to resume a private run. A list entry alone does not grant access.

## Access and data

- Chat commands use your current ZCode model and can consume its quota. Parallel work needs ZCode's Agent tool and permission to use the local MCP tools. SendMessage is used when available. File scopes are coordination agreements. ZCode controls file and shell permissions.
- ZCode starts `node server.mjs` over stdio. The plugin has no hooks, telemetry, separate API key, cloud account or outbound API calls. Agents may use tools and services you authorize in ZCode. The browser board listens on a random port on `127.0.0.1` while its MCP process is active.
- Real runs write tasks, messages, evidence and review history to `boards.sqlite` under the data directory assigned by ZCode. Keep the database, invitations, role keys and board links private. The browser stores display preferences locally.
- If the panel is missing, verify Node.js and the MCP connection, then reopen the session. When switching from a local distribution, enable only one copy. The marketplace may assign a separate data directory. Keep your previous data until you verify the switch.

## Credits

SuperSwarm is an independent community project. [MIT](LICENSE) covers the plugin code. The installed package lists the bundled MCP Apps SDK dependencies and their licenses in `dist/THIRD_PARTY_NOTICES.txt`.

**The portraits and stickers require attribution and are for non-commercial use only.** The original GLM fox character design and illustration are by [ZipZipPipe](https://space.bilibili.com/4168597). See [Bilibili, image 3](https://www.bilibili.com/opus/1233069202138464289) and [Pixiv, image 7 and terms of use](https://www.pixiv.net/artworks/148186519).

The [portraits and review stickers](https://github.com/Qiyuanqiii/super-swarm/tree/v2.2.0/zcode/zcode-swarm/ui) were redrawn for SuperSwarm with the [AI Moe Atlas GLM turnaround](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/public/generated/super-chibi-v1/glm/turnaround-v1.png) as an additional reference. Neither the original illustration nor the reference sheet is bundled. Both the [Atlas license](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/LICENSE) and this plugin's [MIT license](LICENSE) exclude the character artwork.
