# Gateway secrets

Each file here is mounted read-only at `/run/secrets/<name>` in the one container that uses it, and nowhere else. None is committed (see `harness/.gitignore`) or copied into an image (each Dockerfile has an allowlist `.dockerignore`).

| File | Used by | What |
|---|---|---|
| `brave_api_key` | search | the Brave Search API key, copied from the Keychain item `brave-search-api` by `bun gateway/scripts/secrets.ts sync-brave` |
| `provider_api_key` | gateway | an enabled OpenAI-compatible provider's key (empty while no provider is enabled) |
| `tunnel_credentials.json` | tunnel | the Cloudflare tunnel's credentials from `cloudflared tunnel create` |

`bun gateway/scripts/secrets.ts init` makes missing ones as empty, owner-only placeholders; `check` shows which are set, never a value.
