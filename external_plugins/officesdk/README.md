# OfficeSDK for ZCode

Open an existing Word, Excel or PowerPoint file in ZCode’s side panel, edit it with the agent, and save it back to the workspace. This release supports Apple silicon Macs with Node.js 22.19 or later on the ZCode process's PATH.

## Getting started

Enable OfficeSDK for a local workspace and open a chat. Try “Open budget.xlsx” or “Create a meeting agenda and open it for editing.” Use the side panel to review and save your changes. Reopen the original file to continue editing. For a presentation, tell the agent how many slides you need.

![PowerPoint file reopened after an edit in the OfficeSDK panel](media/editor.png)

## Installation and data access

When ZCode first starts the plugin’s local MCP server, it downloads the OfficeSDK 1.0.6 installer helpers from npm, verifies a pinned SHA-512 digest, and unpacks them with the macOS system tar utility. The helpers fetch the pinned ZCode adapter and native document engine from officesdk.com or the OfficeSDK GitHub release, and editor resources from npm. The adapter and component downloads are checked against release digests. The engine runs locally, including a version check at setup. Initial setup needs internet access, disk space and time to unpack the editor. Later launches reuse the prepared runtime in ZCode's plugin data directory.

The server can read or write documents in the selected workspace, maintain drafts and work with file selections provided through the panel. The editor uses a local loopback service. Content sent to the agent for reading or editing is available to the model provider configured in ZCode. OfficeSDK requires no separate account or API key. Advanced presentation scripts may use local Python dependencies. If you explicitly run the optional image search helper, it sends search terms to Openverse or Wikimedia Commons.

The adapter, office skills and runtime helpers come from the [OfficeSDK plugin release](https://github.com/officesdk/officesdk-plugin/releases/tag/v1.0.6). The integration is MIT-licensed. The adapter and downloaded components carry their own notices and licenses, including third-party editor and engine terms.
