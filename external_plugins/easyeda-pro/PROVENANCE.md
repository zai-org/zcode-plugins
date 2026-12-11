# Bundled sources

This package combines a ZCode entry point with three public EasyEDA repositories and the MIT-licensed format skill from the user-supplied November 2026 ZIP. The upstream source trees are copied under `vendor/`; repository metadata and generated evaluation outputs are excluded. Whitespace was normalized in several documentation/source files. The project generator has local compatibility fixes verified against JLCEDA Pro 4.1.126: remove a title-block image with no bundled BLOB, add a schematic CANVAS, supply current required PCB fields, and reuse schematic device UUIDs. `scripts/native-sync.js` is original integration code. Keep each original `LICENSE` file when updating.

| Folder | Upstream | Pinned commit | License | Purpose |
| --- | --- | --- | --- | --- |
| `vendor/cli` | https://github.com/easyeda/easyeda-cli-skill | `0bbcd31e0903db6b4ca2db35129d8a68fea27bb0` | Apache-2.0 | Read-only desktop CLI detection |
| `vendor/review` | https://github.com/easyeda/easyeda-schematic-review-skill | `9158d0ee061f625abb6438081d93ace17ceb7297` | Apache-2.0 | Netlist/CLI schematic review and HTML reports |
| `vendor/project` | https://github.com/easyeda/easyeda-eprj3-skill | `acb1ed3a8c25cd4365cff95198885e46902b054d` | MIT | Editable project generation and checks |
| `vendor/format` | https://github.com/easyeda/easyeda-format-skill | Supplied ZIP snapshot, skill v1.0.0 (no commit metadata) | MIT | Type index, schema and primitive references, examples, validator |

The format snapshot includes its original `validate.js` and a self-contained `validate.bundle.cjs` built from that source with esbuild. The bundle includes Ajv 8.20.0, ajv-formats 2.1.1, fast-deep-equal 3.1.3, fast-uri 3.1.7, json-schema-traverse 1.0.0 and require-from-string 2.0.2. Their license texts are under `vendor/format/third_party_licenses/` (MIT except fast-uri, BSD-3-Clause). No runtime `npm install` is needed.

The user-supplied November 2026 ZIP also contained 3,935 API pages, a generic netlist-to-epro2 schematic generator with a case fixture, a third-party schematic/PCB project, and a partial ray-tracing resource example. The plugin queries the installed client's current API documentation on demand instead of bundling the API snapshot. The epro2 generator is useful but its supplied folder has no redistribution license and no public source repository could be confirmed, so it is not published here; it should not be described as merely a single-case tool. The case fixture and third-party project are excluded for privacy and relevance. The ray-tracing example was missing the 17 textures listed in its README.

No EasyEDA desktop client or third-party library is included. This package is an independent integration, not an EasyEDA endorsement.
