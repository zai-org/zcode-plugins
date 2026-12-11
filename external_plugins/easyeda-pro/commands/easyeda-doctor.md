---
description: Detect the installed EasyEDA Pro desktop CLI and report available workflows
---

Run `bash "${ZCODE_PLUGIN_ROOT}/vendor/cli/scripts/detect-easyeda-cli.sh" --json` and report the detected edition, executable, version, and whether CLI review is available. Detection is read only. If no client is installed, explain that exported JLCEDA `.enet` files can still be reviewed offline and bundled project fixtures can be built offline. Do not install or launch the editor automatically. Reply in the user's language. Optional context: $ARGUMENTS
