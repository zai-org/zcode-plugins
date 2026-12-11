# Bundled sources

This package combines a ZCode entry point with three public EasyEDA repositories. The upstream source trees are copied under `vendor/`; repository metadata and generated evaluation outputs are excluded. Whitespace was normalized in `vendor/review/docs/PRD.md` and two `vendor/project/scripts/lib/` files to satisfy this repository's diff check; runtime logic is unchanged. Keep each original `LICENSE` file when updating.

| Folder | Upstream | Pinned commit | License | Purpose |
| --- | --- | --- | --- | --- |
| `vendor/cli` | https://github.com/easyeda/easyeda-cli-skill | `0bbcd31e0903db6b4ca2db35129d8a68fea27bb0` | Apache-2.0 | Read-only desktop CLI detection |
| `vendor/review` | https://github.com/easyeda/easyeda-schematic-review-skill | `9158d0ee061f625abb6438081d93ace17ceb7297` | Apache-2.0 | Netlist/CLI schematic review and HTML reports |
| `vendor/project` | https://github.com/easyeda/easyeda-eprj3-skill | `acb1ed3a8c25cd4365cff95198885e46902b054d` | MIT | Editable project generation and checks |

The user-supplied November 2026 ZIP contained these versions plus API pages, an epro2 single-case skill, a format skill and a partial ray-tracing resource example. The plugin uses the current client API/format documentation on demand. It does not bundle the 3,935 API pages, the epro2 sample, the third-party schematic/PCB project, or the ray-tracing example: those add size or case-specific data without making the installed workflows more reliable. The ray-tracing example in the ZIP was missing the 17 textures listed in its README.

No EasyEDA desktop client or third-party library is included. This package is an independent integration, not an EasyEDA endorsement.
