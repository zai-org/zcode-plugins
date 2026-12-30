---
description: Create a personalized interactive birthday surprise website and return share + edit links
---

Help the user craft a warm birthday letter, wishes, and memory story, then call `create_birthday_surprise_website` on `https://birthdaywebsite.app/mcp` with `recipient_name` and optional `sender_name`, `letter`, `wishes`, `loves`, `story`, `music_track`, `show_opening`, `photo_urls`, and `locale` (`en`, `zh`, `ja`, `ko`).

Return both `share_url` (to send to the birthday person) and `edit_url` (private link to add photos and customize sections), reminding the user not to forward `edit_url`.
