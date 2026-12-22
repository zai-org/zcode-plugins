---
name: create-product-photos
description: Create and upscale ProductShot AI catalog photos from a submitted product image.
---

# Create product photos

Use this skill when the user wants a catalog photo, a scene change, a fashion-model showcase, or a sharper version of a product image they already provided.

## Required input

Call `generate_product_shot` or `upscale_product_image` only after the user provides one of these:

- an uploaded product photo
- a public HTTPS `image_url`

If neither is present, ask for the product photo and stop. Do not invent a product or a result URL.

## generate_product_shot

Pass the image, then choose:

- `output_goal`: `white-background`, `studio-shot`, `lifestyle-scene`, `marketplace-main-image`, or `fashion-model`. Default is `studio-shot`.
- `scene_description`: optional. Presets are `pure-white`, `ecom-softbox`, `life-cafe`, and `outdoor-beach`. Any other short scene note is a custom hint. White-background and marketplace main images stay on a clean light background.
- `aspect_ratio`: `1:1`, `3:4`, `4:5`, `9:16`, or `16:9`. Default is `1:1`.

White-background and marketplace requests should keep the product centered on a clean light plate. Lifestyle requests can use a real scene such as a cafe. Fashion-model requests are visual showcases of the submitted product, not size or fit measurements.

One photo uses 10 credits. Product shape, color, material, logos, and label text stay locked.

## upscale_product_image

Pass the same kind of image. This creates a sharper, larger version and also uses 10 credits. It keeps framing, color, logos, and label text.

## Preview card and status

The tool returns a before/after card at `ui://productshot/studio-card.html`.

- While the photo is rendering, the card shows progress and a `psjob_` id.
- When it is ready, the user can switch Generated and Original, download the image, or open https://productshotai.app.
- If the card cannot update, call `get_product_shot_status` with that `psjob_` id. Only jobs owned by the connected account can be read.
- A typical render takes 60–120 seconds. Do not claim the photo is finished until the tool returns a result URL.

## Do not

- Do not take payment or offer a credit purchase link.
- Do not delete an account or read another person's photos.
- Do not expose internal job identifiers. Only share the `psjob_` id the tool returned.
