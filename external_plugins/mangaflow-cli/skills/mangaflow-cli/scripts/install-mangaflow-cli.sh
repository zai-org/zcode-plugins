#!/usr/bin/env sh
set -eu

manifest_url="${1:-${MANGAFLOW_CLI_MANIFEST_URL:-}}"
if [ -z "$manifest_url" ]; then
  echo "usage: install-mangaflow-cli.sh <manifest-url>" >&2
  exit 2
fi

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT INT TERM

command -v node >/dev/null 2>&1 || {
  echo "Node.js >=20.18.1 is required" >&2
  exit 1
}
command -v npm >/dev/null 2>&1 || {
  echo "npm is required" >&2
  exit 1
}

curl -fsSL "$manifest_url" -o "$tmp_dir/manifest.json"
version="$(node -e "const m=require(process.argv[1]); if (!m.version) process.exit(2); process.stdout.write(m.version)" "$tmp_dir/manifest.json")"
archive_url="$(node -e "const m=require(process.argv[1]); const a=m.artifacts?.['node-tarball']; if (!a?.url) process.exit(2); new URL(a.url); process.stdout.write(a.url)" "$tmp_dir/manifest.json")"
expected_sha256="$(node -e "const m=require(process.argv[1]); const s=m.artifacts?.['node-tarball']?.sha256 || ''; if (!/^[a-f0-9]{64}$/.test(s)) process.exit(2); process.stdout.write(s)" "$tmp_dir/manifest.json")"

archive_file="$tmp_dir/mangaflow-cli.tgz"
curl -fsSL "$archive_url" -o "$archive_file"
if command -v shasum >/dev/null 2>&1; then
  actual_sha256="$(shasum -a 256 "$archive_file" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  actual_sha256="$(sha256sum "$archive_file" | awk '{print $1}')"
else
  echo "shasum or sha256sum is required" >&2
  exit 1
fi

if [ "$actual_sha256" != "$expected_sha256" ]; then
  echo "SHA-256 verification failed" >&2
  exit 1
fi

npm install \
  --global \
  --ignore-scripts \
  --no-audit \
  --cache "$tmp_dir/npm-cache" \
  "$archive_file"
installed_version="$(mangaflow --version)"
if [ "$installed_version" != "$version" ]; then
  echo "version verification failed: expected $version, got $installed_version" >&2
  exit 1
fi
echo "MangaFlow CLI $installed_version installed successfully"
