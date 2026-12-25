---
name: aml-report
description: Build an AML risk report for several wallet addresses. Use when the user pastes a list of addresses, asks for a batch screen, or wants one compliance-style summary of many wallets.
---

Build one report from a list of wallet addresses.

1. Repeat the addresses and the blockchain for each one. Ask for any blockchain the user has not named. Use Bitcoin, Ethereum, or Tron, and only the blockchain the user names.
2. Tell the user that each finished check uses one check on the signed-in account. Ask them to confirm before you check more than three addresses.
3. Call `check_address_risk` once for each confirmed address. Pass the network as `btc`, `eth`, or `tron`.
4. Call `get_risk_categories` once. Where a category in a check matches a category in that list, compare its percent with the recommended limit.
5. Reply with one short table or list: address, blockchain, score, risk level, and the categories at or above their recommended limit. Then add a short summary of the highest scores.
6. Say that the report is a risk indicator and not a legal, sanctions, or compliance decision.
7. If the account runs out of checks, stop and say how many addresses remain. Call `create_checkout_link` only after the user asks to buy more checks.
