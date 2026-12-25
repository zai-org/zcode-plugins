# iquota-hotels

Search, quote and book independent hotels, apartments and villas with live prices through the [iQuota](https://iquota.io) remote MCP server. Bookings go directly to the owner, the guest pays at the property, and there is no commission.

Coverage is small today: a few properties in Spain. The current list is at https://iquota.io/.well-known/hotel.md.

## What it does

- Declares an `iquota` MCP server (Streamable HTTP, `https://iquota.io/mcp`, no API key) with these tools: `search_hotels`, `get_hotel`, `check_rate`, `book_hotel`, `get_booking` and `cancel_booking`.
- Ships a `book-independent-hotels` skill that tells the agent the booking flow: search, check the rate, show the traveller every condition, and book only after an explicit confirmation.

## Setup

1. Install the plugin. No configuration or key is needed.
2. Start a new session; the `iquota` MCP server is enabled together with the plugin.
3. Ask, for example: "Find an apartment in Zahara de los Atunes for two adults, 10-14 June 2027".

To try a booking without touching a real property, search with destination `demo`: bookings there are test bookings.

## Network access, dependencies, and side effects

- Every tool call sends the request (destination, dates, number of guests and, when booking, the guest's name, email and phone) to `https://iquota.io/mcp`, operated by iQuota. Privacy policy: https://iquota.io/privacy
- `book_hotel` creates a real booking request with the property; `cancel_booking` returns the traveller's own page to cancel it. The agent must get the traveller's explicit confirmation first.
- No payment card is ever requested: the guest pays at the property.
- The plugin writes no files, registers no hooks and runs no local commands or processes.

## Third-party components

| Component | License | Source |
| --- | --- | --- |
| iQuota MCP server | hosted service, free to use | https://iquota.io/developers |

The plugin itself is MIT. Contact: hello@iquota.io
