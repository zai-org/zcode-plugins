# Carbonstop CCDB

[中文](README_CN.md)

Find emission factors for corporate inventories and product footprints. The `ccdb` skill compares sources, units, regions, reporting years and system boundaries before recommending a match.

## Get started

1. Install and enable Carbonstop CCDB in ZCode. Open the MCP settings for the plugin's `carbonstop-ccdb` server and select **Open authorization** when prompted.
2. Sign in to Carbonstop in the browser and grant search and detail access. Return to ZCode and check that the two tools have loaded. Keep tokens out of prompts and configuration files.
3. In a new session, ask “Find Chinese electricity emission factors in CCDB for a corporate inventory. Compare up to three candidates by year, unit and source. Check the boundary of the most relevant one.”

The agent uses `search_emission_factors` for candidates and `get_emission_factor_detail` for a selected record. If no record fits, refine the activity or filters. A restricted value is unavailable for calculations. If authorization expires, reconnect in MCP settings.

## Access and data

- Requires a tool-capable ZCode model, internet access and a Carbonstop account with CCDB access. No additional model key or local CLI is needed.
- The remote HTTP MCP service at `https://gateway.carbonstop.com/mcp/ccdb` receives search terms, filters and selected factor IDs. Browser authorization uses Carbonstop OAuth with `ccdb.factor.search` and `ccdb.factor.read`. Use generic activity names and omit confidential business data.
- Lookups are read-only and may consume account quota. The plugin declares no hooks or executable scripts, runs no local commands and writes no project files. It does not create carbon models or reports.
- This package contains the skill and connection metadata under the repository's Apache-2.0 license. [Carbonstop](https://www.carbonstop.com) operates CCDB. Its service terms and data licensing apply separately. The database and server code are not bundled.
