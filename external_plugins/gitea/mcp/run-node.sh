#!/bin/sh
# Resolve a Node runtime (>= 18) for the gitea plugin's MCP server.
# ZCode Desktop may be launched without the user's shell PATH (no nvm), so
# try PATH first, then the newest nvm install, then common system locations.
if command -v node >/dev/null 2>&1; then
  exec node "$@"
fi
node_bin=$(ls -1 "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1)
if [ -n "$node_bin" ]; then
  exec "$node_bin" "$@"
fi
for cand in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
  if [ -x "$cand" ]; then
    exec "$cand" "$@"
  fi
done
echo "gitea plugin: no Node runtime found (need Node >= 18 on PATH, nvm, or Homebrew)" >&2
exit 127
