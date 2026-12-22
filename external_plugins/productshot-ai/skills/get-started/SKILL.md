---
name: get-started
description: Connect a ProductShot AI account and pick the right product photo tool.
---

# Get started with ProductShot AI

ProductShot AI helps e-commerce sellers produce catalog-ready product imagery while keeping the original shape, color, material, logos, and label text.

Connecting the user's ProductShot AI account is required before any tool runs. The plugin only uses images the user actively submits and the connected account.

## Tools

- `get_account_credits` reads available credits, paid credits, membership tier, and the 10-credit cost of one product photo.
- `generate_product_shot` creates a white-background, studio, lifestyle, marketplace, or fashion-model photo.
- `upscale_product_image` creates a sharper, larger version of a submitted product photo.
- `get_product_shot_status` reads progress for a `psjob_` id that belongs to the connected account.

## How to start

1. If the account is not connected, ask the user to connect ProductShot AI. Do not invent a balance or a finished image.
2. Ask for a product photo before generating or upscaling. An upload or a public HTTPS image URL the user provides is enough.
3. Tell the user that one photo uses 10 credits from the connected account.
4. Finished and in-progress photos appear in a before/after card. A studio render usually takes 60–120 seconds, and the card keeps checking.
5. The card can open the ProductShot AI workbench at https://productshotai.app.

## Do not

- Do not take payment, sell credits, or send the user to a checkout page.
- Do not delete an account.
- Do not look up another person's images or jobs.
- Do not generate a product photo when the user has not provided an image.
