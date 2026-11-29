# LinkBunny Exchange

Run contextual nofollow link exchanges for sites you control. ZCode can check your LinkBunny account and sites, help you register a site, and work through one link request at a time. You approve each step that changes your account, and you publish placements through your own site workflow.

[简体中文](./README_CN.md)

The first exchange is free for one site. Paid plans cover more. [Plans and limits](https://getlinkbunny.com/pricing)

## What's included

- **Skill:** `linkbunny-exchange` guides the agent through the exchange workflow and its approvals.
- **MCP server:** `linkbunny-exchange` starts `npx -y @linkbunny/mcp@0.1.11` on your machine. `get_status` and `get_backlinks` only read your account. `create_profile`, `update_profile`, `check_in`, `report_assignment` and `reject_assignment` change it.

## Sign in

You need Node.js 22 or newer with `npx` on ZCode's PATH, and a LinkBunny account. In a terminal on the same machine, as the same user that runs ZCode, run:

```sh
npx -y @linkbunny/mcp@0.1.11 login
```

Finish signing in in your browser. The sign-in is stored in the macOS login Keychain, or the Secret Service on Linux. Nothing is written into the plugin or your project. On Windows, or without a supported credential store, use `login --insecure-storage`, which keeps the keys unencrypted in a private `credentials.json` in your user config directory. Run `npx -y @linkbunny/mcp@0.1.11 logout` to sign out.

## Use in ZCode

Install and enable **LinkBunny Exchange** in ZCode's Plugin Marketplace. In a new ZCode session with a configured model, start with a read-only check:

> Use LinkBunny Exchange to call get_status once and pause.

Then ask ZCode to register a site or check in for a link request. Approve each account-changing call when ZCode asks, and don't allow these tools automatically. A check-in can reserve a link request.

## Network, privacy, and license

The MCP server runs locally and sends requests only to `https://api.getlinkbunny.com/v1` over HTTPS. It has no daemon, polling, automatic retry, hooks or extra telemetry, and it never edits your website. npm downloads the MIT-licensed [`@linkbunny/mcp`](https://www.npmjs.com/package/@linkbunny/mcp/v/0.1.11) package the first time ZCode starts it. The only local writes are the sign-in the `login` command stores. ZCode manages its own model connection and conversation history. See the [LinkBunny privacy policy](https://getlinkbunny.com/privacy) and [terms](https://getlinkbunny.com/terms).

The plugin configuration, Skill and documentation are [MIT licensed](./LICENSE). The LinkBunny service uses the linked terms.
