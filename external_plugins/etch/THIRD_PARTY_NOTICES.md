# Third-party notices

Etch (ZCode plugin) bundles a portable Python runtime and helper packages
so that users do not need to install Python separately.

| Component | License | License file |
|---|---|---|
| Python 3.11 embeddable runtime | PSF License | `runtime/LICENSE.txt` |
| cryptography | Apache-2.0 OR BSD-3-Clause | `runtime/LICENSES/cryptography/` |
| cffi | MIT | `runtime/LICENSES/cffi/` |
| pycparser | BSD-3-Clause | `runtime/LICENSES/pycparser/` |
| click | BSD-3-Clause | `runtime/LICENSES/click/` |
| colorama | BSD-3-Clause | `runtime/LICENSES/colorama/` |
| @modelcontextprotocol/ext-apps 2.0.0 (bundled with `@modelcontextprotocol/client` 2.6.0 and `@modelcontextprotocol/core` 2.6.0) | MIT (package metadata) for ext-apps; Apache-2.0 for client/core; the distributed LICENSE carries the MCP project's MIT-to-Apache-2.0 transition notice plus both license texts | `LICENSES/mcp-apps/ext-apps-LICENSE.txt` |
| zod 4.6.7 | MIT | `LICENSES/mcp-apps/zod-LICENSE.txt` |

The Python runtime license files above are copied from the project virtualenv
during the plugin runtime build (`scripts/build_zcode_plugin.py`).

The MCP Apps SDK files under `LICENSES/mcp-apps/` are copied verbatim from the
npm packages used to build the bundled MCP Apps page SDK
(`src/etch/mcp_apps_sdk.js`, generated with esbuild 0.25.12 from
`@modelcontextprotocol/ext-apps` 2.0.0 and its installed runtime dependencies:
`@modelcontextprotocol/client` 2.6.0, `@modelcontextprotocol/core` 2.6.0, and
`zod` 4.6.7). The bundle also embeds a `content-type` parser whose MIT notice is
retained in its source comment. See the project root `LICENSE` for Etch's own
license (Apache-2.0).
