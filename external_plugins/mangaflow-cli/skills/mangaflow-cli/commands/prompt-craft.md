# Prompt craft (agent-authored prompts)

These formats apply when **the agent authors the prompt itself**: free generation (images, image sets, clips, edits) and explicit prompt-writing requests. Inside the canonical pipeline, prompts are server-owned (`imagePrompt`/`videoPrompt` with `@资产` tags) and must not be rewritten — the two domains never mix.

For requests with specific art direction or style requirements, use relevant guidance from the environment's skill library while following the format for the selected mode below.

## Image generation in natural language

For text-to-image and new images generated with references, follow the [image prompt guide](image-prompt-writing.md).

## Image editing — preservation list

For edits to an existing source image:

1. Define `<Subject 1>` as the whole source image, then **enumerate everything that must stay unchanged** (background, text, clothing, object positions…).
2. State only what changes: `Only X and Y change`.
3. Close with one paragraph describing the **target finished image** — output is driven by this paragraph.
4. Multi-image: `<Picture 1>` is the image being edited; `<Picture 2+>` are style/reference images (`Replace the … in <Picture 1> with … in the style of <Picture 2>`).

## H3 video — base modes (T2VA / I2VA / FL2VA / L2VA)

Three core fields, in this order:

```text
integrated_multimodal_description: [Shot 1] …

overall_soundscape: …

non_diegetic_music: …
```

- `integrated_multimodal_description`: visuals, actions, shots, speakers, dialogue, singing, and diegetic audio along the timeline.
- `overall_soundscape`: ambient sound, physical action sounds, non-verbal human sounds.
- `non_diegetic_music`: background music only the audience hears (MangaFlow projects default to banning it → `N/A`).

Keyframe modes prepend an alignment instruction as the first line, then one blank line:

- **I2VA**: `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.` Then develop forward: first-frame anchor → action onset → continuous development → result.
- **FL2VA**: `How the reference pictures align with the target video — Picture 1 (from Shot 1) aligns with the 0.00-second mark; Picture 2 (from Shot N) aligns with the S.SS-second mark.` Describe the continuous path between frames.
- **L2VA**: same alignment form with `<Picture 1>` (from `[Shot N]`) at the `S.SS` mark; converge from a plausible preceding state to the supplied last frame.

`S.SS` is the effective duration with exactly two decimals. Match the described timeline to the requested duration (4–15 seconds).

## H3 video — full-reference mode (Ref2VA) six sections

```text
subject_definitions:
summary:
retention_analysis:
detailed_description:
overall_soundscape:
non_diegetic_music:
```

Reference labels — one meaning per label, consistent across all six sections:

| Label | Meaning |
|---|---|
| `<Subject N>` | Reusable visible content abstracted from references (person, environment, clothing, style, action) |
| `<Picture N>` | A reference image used as a concrete frame/keyframe/composition anchor |
| `<Video N>` | A reference video providing editing source, continuation point, or temporal structure |
| `<Audio N>` | Referenced audio |

Rules that make or break the format:

- `subject_definitions` gives each tracked item one line: what the label denotes, its reference role, and the features to follow (`<Subject 1> is the woman whose appearance comes from <Picture 1> and whose walking motion comes from <Video 1>.`). An image used only to define a character/scene/style is cited inside that subject's line, not as a standalone `<Picture>`.
- `detailed_description` must be maximally explicit per shot: current composition, subject appearance and position, environment and lighting, actions and state changes, camera movement, current sound, and the exact points where referenced content takes effect. Never collapse into a plot summary.
- Write sections in English; keep dialogue/lyrics and visible scene text in the original language inside `<d>` tags.
- Unresolved reference labels and timing that contradicts the requested duration are hard failures.

## Workflow

1. Identify the mode: image generation, image editing, T2VA, I2VA/FL2VA/L2VA, or full-reference.
2. Draft using the guidance for the selected mode. Preserve required labels and section order for H3 video.
3. Self-review against the rules (duration match, label consistency, preservation completeness).
4. Quote with the drafted prompt, generate, show the candidate, and refine on the user's feedback — each refinement is a new quote.
