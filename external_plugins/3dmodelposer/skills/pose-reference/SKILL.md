---
name: pose-reference
description: Search 3D Model Poser's curated 136-pose library for drawing references, display multi-angle WebP images with 3D editor links, and plan timed gesture practice.
---

# 3D Model Poser Reference Workflow

Use the `3dmodelposer` MCP tools when the user requests drawing pose references or timed gesture practice:

1. Start with `search_poses`. Convert non-English queries into short English keywords (set `locale: "ja"` for Japanese output). Do not pass `mood`, `difficulty`, or `relationship` with `type: "hand"`.
2. Call `get_pose_reference` with the selected pose `id` (and optional `angles`) to show reference images and share `editorUrl`. Only mention a drawing tip when `tip` is present (hand poses omit `tip`). Keep the CC BY 4.0 hand attribution (`Hand model adapted from "Female Hand" by yanix, CC BY 4.0`) and its link for hand poses.
3. Call `create_practice_session` (`warmup`, `ladder`, or `hands_warmup`) for timed gesture lists; note it does not run a live timer and the web practice page draws a fresh random set.
4. If no pose matches, say so honestly without inventing poses, links, or tips. Do not call tools for generating original illustrations, converting photos into 3D models, or medical/stretching plans.
