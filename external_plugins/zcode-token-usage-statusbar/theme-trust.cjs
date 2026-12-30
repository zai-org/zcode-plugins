"use strict";
/* 信任根：见 docs/theme-packages.md §4 */
module.exports = {
 schema: 1, channel: "stable",
 sources: [{ id: "github", redirectHosts: ["release-assets.githubusercontent.com", "objects.githubusercontent.com"],
  catalog: "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-catalog/<channel>.json",
  objects: "https://github.com/ByteRax/zcode-token-usage-statusbar/releases/download/themes-objects/<assetName>" }],
 test: false,
};
