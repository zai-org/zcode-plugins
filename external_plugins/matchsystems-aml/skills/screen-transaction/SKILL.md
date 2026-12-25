---
name: screen-transaction
description: Screen a blockchain transaction for AML risk. Use when the user shares a transaction hash, asks whether a transfer looks risky, or wants a check before acting on a payment.
---

Screen one transaction.

1. Ask which blockchain the transaction is on when the user has not named one. Use Bitcoin, Ethereum, or Tron, and only the blockchain the user names.
2. Call `check_transaction_risk` with that network and the transaction hash. Pass the network as `btc`, `eth`, or `tron`.
3. Call `get_risk_categories`. Where a category in the check result matches a category in that list, compare its percent with the recommended limit.
4. Reply with the score, the risk level, the categories at or above their recommended limit, and what those categories mean in plain language.
5. Say that the result is a risk indicator and not a legal, sanctions, or compliance decision.
6. If the account has no checks left, say so. Call `create_checkout_link` only after the user asks to buy more checks.
