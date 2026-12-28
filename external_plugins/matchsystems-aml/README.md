# MatchSystems AML

MatchSystems AML checks a crypto wallet address or a blockchain transaction and reports the AML risk from ZCode. The result is a score from 0 to 100, a risk level, and the risk categories found. Address checks and transaction checks cover Bitcoin, Ethereum, and Tron. Sign in with your Match Systems account, and name the blockchain when you ask for a check.

A finished check uses one check on the signed-in account. The result is a risk indicator. It is not a legal, sanctions, or compliance decision.

## What this plugin contacts

The plugin registers one remote MCP server and does not run a local process.

- Endpoint: `https://mcp.matchsystems.com/mcp`
- Transport: HTTP (Streamable HTTP). No `Authorization` header is set, so ZCode can start browser OAuth.
- Sign-in: OAuth on `https://mcp.matchsystems.com`. No API key and no static bearer token.
- The plugin sends the blockchain name and the wallet address or transaction hash to that server. Match Systems stores the result with the signed-in account so it can be opened later in check history.
- A checkout link, when the user asks for one, opens `https://payments.matchsystems.com`. Payment happens there, not inside ZCode.

## Tools

- `check_address_risk` scores one wallet address on `btc`, `eth`, or `tron`.
- `check_transaction_risk` scores one transaction hash on `btc`, `eth`, or `tron`.
- `get_risk_categories` returns the category list and the recommended limits.
- `get_credits` returns the remaining checks for the signed-in account.
- `create_checkout_link` creates a payment link only after the user asks for one.
- `get_payment_status` reads the status of one order for the signed-in account.

The network is required. The plugin does not guess it.

## Skills

- `screen-address` checks one wallet address and compares the result with the recommended category limits.
- `screen-transaction` checks one transaction hash the same way.
- `aml-report` checks a confirmed list of addresses and writes one summary. Each finished address check uses one check. The skill asks for confirmation before checking more than three addresses.

## Install and sign in

1. Install the plugin from the marketplace.
2. Open Settings, then MCP Servers.
3. On the MatchSystems AML row, choose Open authorization and finish sign-in in the browser.
4. Ask for a check and name the blockchain. For example: check this Ethereum address for AML risk: `0x3711570B68fb01d51713Fc45347d2F1390cb2364`.

ZCode Desktop 3.15.1 has an open bug where the Open authorization button never appears for an HTTP server that needs OAuth (`zai-org/zcode-plugins` issue 88). If the row stays pending and no button appears, that bug is in that desktop build. This plugin still declares the server as `type: http` with no `Authorization` header, which is the configuration ZCode uses to offer that button.

## Terms

Use of the service follows [Terms](https://matchsystems.com/terms) and the [Privacy Policy](https://matchsystems.com/privacy-policy). AML/CFT notice: <https://matchsystems.com/aml-cft-policy>. Support: info@matchsystems.com.

The mark in `assets/matchsystems-aml/icon.png` is the Match Systems logo.
