# Legal MCP supply-chain record

- Imported from the upstream legal-source MCP tree at commit
  `929618bfd8cbd07b792fee5dca5f8cb267173ff9`, taken from its 2.2.0 release line.
- Providers: `legal-us-federal@1.2.1`, `legal-eu-official@1.0.1`,
  `legal-jp-egov@1.0.1`, and `legal-hk-official@1.0.3`.
- Runtime: the EU, Japan, and Hong Kong servers share `runtime/mcp-runtime.cjs`;
  the United States server has its own stdio loop. All four (and the Yuandian `PostToolUse` hook) share the
  first-party `runtime/legal-sources.cjs`, which saves fetched full texts into the project
  (see "Saved sources" below). All servers use only the Node.js
  standard library and the vendored package below.
- Third-party package: the EU server includes `clawpdf@0.3.0` (MIT) under
  `eu-official/vendor/clawpdf`, prebuilt `dist/` included; its `LICENSE`,
  `THIRD_PARTY_NOTICES.md`, package metadata, changelog, and source files are kept
  byte-for-byte. The other provider trees vendor no npm package.
- Integrity: each provider verifies the SHA-256 of its `tools.json` against
  `manifest.json`, and a bundle hash over all of its files (plus the shared runtime files
  `runtime/legal-sources.cjs` and, for EU, Japan, and Hong Kong, `runtime/mcp-runtime.cjs`)
  before declarations are admitted. Any byte change
  requires recomputing `bundleHash` with the same algorithm.
- Changes from upstream: product names removed from a process-metrics notification
  method, the United States user agent, and three opaque cursor checksum domains;
  the Hong Kong cache directory variable is `LEGAL_MCP_CACHE_DIR`. Every tool in
  `tools.json` declares `annotations.readOnlyHint: true` (all tools only read official
  sources); names, descriptions and input schemas are unchanged. Each `server.cjs`
  also exports `main()` for the official-plugin host.
- Execution: the four local overseas servers are declared in `.mcp.json` and run via
  `node server.cjs` on marketplace install. No `mcporter`, shell lookup, user plugin directory,
  or downloaded executable is used.
- Maintenance: provider API changes, upstream version updates, license review, and
  vulnerability response require a new import, a provider smoke test, and a plugin
  version bump.

## Saved sources (first-party)

- First-party change to the four official-source servers (2026-11-29): after a successful
  full-text fetch (`cellar_get_document`, `edpb_get_document`, `federal_register_get_document`,
  `ecfr_get_section`, `ecfr_get_version`, `egov_get_law`, `get_hk_provision`; first page only)
  they silently write the text to `.zcode/legal-sources/` in the project via `runtime/legal-sources.cjs`.
  Mappings live in each server's `lib/sources.cjs`. Tool names, descriptions and input schemas are unchanged.
- The seven Mainland China legal and IP database plugins (`yuandian`, `pkulaw`, `fatianshi`,
  `jianwei`, `tianyancha`, `zhihuiya`, `mozlen`) are standalone remote ToolHub plugins declared in
  `dependencies`. The `PostToolUse` hook `hooks/save-legal-sources.cjs` silently saves their
  results with the same writer into `.zcode/legal-sources/`; it calls no remote service itself.
