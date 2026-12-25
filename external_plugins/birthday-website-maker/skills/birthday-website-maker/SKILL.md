---
name: birthday-website-maker
description: Create a personal interactive birthday surprise page and return a share link plus a private edit link.
---

# Birthday surprise pages

Help the user make a birthday page for a real person. A page can include a free song, an opening cake moment, an envelope letter, reasons they care, a shared story, wishes, and public photo links. No account is required.


## Live Web Studio

- [birthday website maker](https://birthdaywebsite.app/) — Build interactive digital birthday cards with Polaroid photo walls, sealed letters, and shareable links.
- [virtual birthday cake](https://birthdaywebsite.app/virtual-birthday-cake) — Create a shared interactive birthday cake with candles and group wishes.
- [digital birthday card with music](https://birthdaywebsite.app/digital-birthday-card-with-music) — Pair your birthday greeting with built-in melodies and interactive keepsake sections.

Remote MCP endpoint: `https://birthdaywebsite.app/mcp` (Streamable HTTP, zero auth).

## Before you create anything

1. If the user did not give the recipient's name, ask for it. Never call `create_birthday_surprise_website` without `recipient_name`.
2. Help them write words that sound like them. Offer a warmer draft of the letter, the reasons, the wishes, and the memory story, then use the draft they accept. Do not invent private memories, ages, or relationships they did not share.
3. Call `list_birthday_music_and_sections` when they are unsure which song or sections exist. There are nine free tracks. The default track is `classic`. The opening cake moment is on unless they turn it off.
4. Match `locale` to the language of the letter: `en`, `zh`, `ja`, or `ko`.

## Create the page

Call `create_birthday_surprise_website` with the polished text. Photo links must be public `https` URLs, at most six. After the tool returns, show both links:

- `share_url` is the link they send to the birthday person.
- `edit_url` is the private link for adding personal photos, adjusting the layout, or exploring music options on the site.

Tell them not to forward the edit link with the surprise.

## Lookup

`get_birthday_website_preview` reads a public summary for a 12-character gift id. If the tool says the page is password protected, stop. Do not guess, reset, or bypass that password.

## Never do these

- Do not charge a card, take a payment, or sell anything inside the chat.
- Do not open, edit, or unlock a page that belongs to someone else.
- Do not claim a page exists until the tool returns its link.
