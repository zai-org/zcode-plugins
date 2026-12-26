# Namefi

Search, register, and manage domains and DNS in ZCode using Namefi's hosted MCP
service. Includes guided dynamic DNS and HTTPS setup workflows.

## Install and authenticate

Install and enable **Namefi** from the ZCode marketplace once published. For
review, build this repository, add `dist/local-marketplace` as a local marketplace,
and install Namefi from that source. This submission is not yet a published listing.

Open **Settings → MCP**, select `plugin:namefi:namefi-mcp`, and use **Open
authorization** to sign in to Namefi and approve access. Alternatively, create an
API key at https://namefi.io/api-key and configure the `x-api-key` connection header.
Do not paste keys into chat or commit them to a repository.

The connection uses Streamable HTTP at `https://api.namefi.io/mcp`. All calls,
including searches, require authentication. No credentials are bundled.

## Use

Ask ZCode to use a skill by its name, or describe the task:

| Skill | Purpose |
| --- | --- |
| `namefi-domains` | Availability/pricing, registration/order tracking, owned domains, DNS, forwarding, parking, auto-renew, and outbound lead workflows. |
| `namefi-dyndns` | Choose a dynamic DNS approach and check inbound reachability. |
| `namefi-dyndns-with-cli` | Configure dynamic DNS using the Namefi CLI. |
| `namefi-dyndns-with-ddclient` | Configure dynamic DNS using ddclient. |
| `namefi-dyndns-without-tooling` | Use existing curl and OS scheduling tools for dynamic DNS. |
| `namefi-https-and-routing` | Configure HTTPS and reverse proxy routing with Caddy or Traefik. |

Examples:

- “Use namefi-domains to check availability and pricing for my domain shortlist.”
- “List my domains and show the DNS records for one I choose.”
- “Use namefi-dyndns to plan access to my home server before changing anything.”
- “Use namefi-https-and-routing to serve my application over HTTPS.”

The live MCP tool schemas determine available operations. Paid registrations
require confirmation of the exact domain, term, and price. Read DNS before writes
and review proposed changes. Purchases and some domain operations are irreversible.

## Dependencies, permissions, and side effects

ZCode supplies the model and tool execution. A Namefi account and network access
to `api.namefi.io` and `namefi.io` are required. Searches, domain/account data,
DNS changes, order details, and any submitted registration or lead inputs go to
Namefi. The service may perform paid purchases and change domains, DNS, renewal,
parking, and forwarding settings when authorized.

Installation adds Markdown skills and a remote MCP declaration. It bundles no
local server, binary, hook, or automatic startup command. When a user invokes a
setup workflow, the agent may run shell commands, install optional tools, write
credential/configuration files, create cron/systemd/launchd jobs, configure router
port forwarding or firewall rules, and start/reload services. These actions may
need administrator privileges and can expose a local service to the internet.
Review the plan and authorize changes before execution.

Optional tools include Namefi CLI, ddclient, curl, Caddy, Traefik, and OS scheduling
utilities. Workflows may contact public DNS/IP services (such as ipify), external
reachability probes (such as check-host.net), package repositories, and ACME
certificate authorities. Use only the dependencies needed for the chosen workflow.
Credentials belong in protected files or the OS keyring, not logs or chat.

## Provenance and support

Adapted from [Namefi's ZCode plugin](https://github.com/d3servelabs/namefi-zcode-plugins),
maintained by Namefi by D3Serve Labs Inc. Package content is MIT licensed; the
Namefi logo belongs to Namefi. No third-party executable code is bundled. Optional
external software retains its own license (for example, curl: curl license;
ddclient: GPL-2.0-or-later; Caddy and Traefik: Apache-2.0).

- [Support](https://namefi.io/agent-plugin-support)
- [Privacy Policy](https://namefi.io/privacy)
- [Terms of Service](https://namefi.io/tos)

## Reviewer checks

Install this package in ZCode, confirm all six skills and the MCP connection,
authenticate, and try an availability query and a read of owned-domain DNS.
Test write workflows only with an explicitly approved test domain and budget.
Check proposed dynamic DNS/HTTPS commands before applying them.

Authenticated runtime testing in ZCode remains outstanding for this submission.
The unauthenticated endpoint correctly rejects access; that check does not verify
registration, payments, DNS writes, or local deployment workflows.
