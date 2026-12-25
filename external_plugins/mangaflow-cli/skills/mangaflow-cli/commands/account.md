# Login, account, and workspace

```bash
mangaflow login web
mangaflow login web --no-open --timeout 300 --client-name WorkBuddy
mangaflow auth status
mangaflow account info
mangaflow workspace list
mangaflow workspace show <workspaceId>
mangaflow workspace use <workspaceId>
mangaflow logout
```

`login web` prints the verification URL and user code to stderr. Never ask the user to paste the resulting access token. `workspace use` validates access remotely, writes the public workspace ID to local context, and clears narrower project/episode context.

New CLI access tokens expire 12 hours after issuance. Run `mangaflow login web` again when the token expires. Previously issued tokens keep their stored expiration time.

Browser authorization links expire 3 minutes (180 seconds) after creation. Opening or refreshing the page does not extend the deadline; the page shows the remaining time. After expiration, run `mangaflow login web` again to create a new link. The server rejects expired links even if a page was left open. `--timeout` can shorten the CLI polling period but cannot extend the server's authorization deadline.

CLI 0.1.21 adds `auth status`: it returns JSON with `loggedIn` and, when false, a `reason` (`not_logged_in`, `invalid_credentials`, `expired`, or `unauthorized`). Exit code 0 means server-verified authorization; exit code 1 with a false result means reconnection is needed. Transport/server errors remain errors on stderr, and do not invalidate stored credentials. Status does not refresh tokens or change local context; server validation has a five-second deadline and no retries. Never print or inspect the credential file to check login.

`login web --timeout <seconds>` accepts an integer from 1 to 600 (default 600). `--no-open` leaves browser handling to the host while still printing the verification URL. WorkBuddy uses `authWaitForExit:true` so this process can poll until authorization completes and persist credentials. The existing MangaFlow device-code endpoints are not a declaration of RFC 8628 compatibility.

The global `--profile <name>` option explicitly selects `~/.mangaflow-<name>` for credentials, overriding `MANGAFLOW_CONFIG_DIR`. Names allow 1–64 lowercase letters, digits and hyphens and must start with a letter or digit. WorkBuddy uses its own profile plus an explicit `--api-base-url` on every command, including task recovery; this works even when the conversation shell does not inherit connector environment variables. Public resource context remains in the nearest `.mangaflow.json`.

`logout` revokes the current token before clearing local credentials. Missing or already-invalid authorization is an idempotent success. Network/server failure preserves credentials so revocation can be retried; use `logout --local-only` only when the user explicitly wants local removal without revocation.

CLI 0.1.22 also clears malformed credential files on normal `logout`. In that case it returns `loggedOut:true`, `localOnly:true`, `reason:"invalid_credentials"` and `remoteRevoked:false`: local cleanup succeeded, but a remote token could not be revoked. Tell the user to revoke the old device from MangaFlow's device-management page if needed. Filesystem access errors remain errors and do not discard credentials.

Non-JSON HTTP errors retain their HTTP status and return `HTTP_ERROR` without echoing the response body. A successful HTTP response with malformed JSON returns `CLI_INVALID_RESPONSE` and is not automatically retried: a write may already have completed, so read back the original resource/task before deciding how to recover.

## Installation and upgrades

The cross-platform `release/install.cjs` bootstrap requires Node.js >=20.18.1 and npm. It detects Windows, Linux, or macOS at execution time, verifies the manifest's `artifacts.node-tarball` SHA-256, installs that self-hosted archive, and copies its bundled matching Skill. The default Skill path honors `CODEX_HOME`; use `node install.cjs --channel production --skill-dir "<Agent skill directory>/mangaflow-cli"` to target another Agent. Restart that Agent after installation. Test artifacts require `--channel test`; configure test API and credentials separately.

CLI 0.1.21's installer supports `--cli-only` for hosts such as WorkBuddy that manage their own Skill. It never copies or replaces an Agent Skill in this mode. `--manifest-url <https-url> --expected-version <version>` installs one pinned release and rejects version mismatch before npm runs. Check the published release manifest for the matching CLI version.
