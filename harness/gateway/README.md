# Asterow gateway

The gateway lets people I invite use Asterow Workbench with my models and Brave Search, running on my own Mac, without ever holding one of my keys or needing their own. Each person signs in once with a single-use invite and gets a device token that only my gateway accepts and that I can revoke at any time. The gateway checks who is asking and what they ask for, enforces quotas and spending caps, and only then passes the request to Docker Model Runner, to a provider I have turned on, or to Brave. Workspace tools (reading, editing, running commands) still run on the user's own computer, under Workbench's own permission modes.

It runs as five small containers from `compose.yaml`, reached from the internet only through a Cloudflare tunnel at `https://api.lighting.directory`. Nothing listens on a public port of the Mac.

## How a request flows

| Step | Before the gateway | With the gateway |
|---|---|---|
| Start | `asterow` reads `~/.asterow/config.json` and flags (`src/cli.ts`, `src/config.ts`) | the same; `login` stored a device token in the Keychain |
| Model choice | registry `models/asterow.json` plus Model Runner's `/models` (`src/provider/models.ts`) | the gateway's `/v1/models`: aliases only, never upstream IDs (`src/app/wire.ts`) |
| Each reply | `POST 127.0.0.1:12434/engines/v1/chat/completions` (`src/provider/docker.ts`) | `POST /v1/chat` with the token; the gateway streams it back (`src/provider/gateway.ts`) |
| Tool calls | run on the user's machine (`src/agent/toolrun.ts`) | unchanged: still on the user's machine |
| Web search | Brave's MCP server started locally with `BRAVE_API_KEY` from the user's environment (`src/web/brave.ts`) | `POST /v1/search`; the key lives only in the `search` container |
| Response | streamed text and tool calls into the loop (`src/agent/loop.ts`) | the same events, from the gateway's SSE stream |

Where credentials entered before: only `BRAVE_API_KEY`, from my shell (out of the Keychain), passed into the local Brave server's environment. Model Runner has no key. Nothing secret was ever in the repository, its history or the release (checked 12 Dec: the only hit in the tree, the current history and the pre-rewrite backups is the fake PEM header in `test/f2.redact.test.ts`).

```
user's Mac                                  my Mac (Docker Desktop)
asterow ──HTTPS──▶ Cloudflare ──tunnel──▶ [tunnel] ─edge─▶ [gateway] ─backend─▶ [search]
 tools run here                                               │  │                  │
                                                              │  └──backend──▶ [egress] ◀──┘ ──▶ api.search.brave.com:443 only
                                                              └──models───▶ [modelrelay] ──▶ Model Runner, 127.0.0.1:12434 on the host
```

`edge`, `backend` and `models` are internal networks with no route out. Each container that leaves the machine has a network of its own: `egress` (an HTTPS allowlist), `modelrelay` (one fixed relay to Model Runner, reachable only from the gateway) and `tunnel`. On a Mac, containers get no GPU, so Model Runner stays on the host.

## Files

| Path | What |
|---|---|
| `src/server.ts` | the HTTP API: `/v1/health`, `/v1/enroll`, `/v1/me`, `/v1/logout`, `/v1/models`, `/v1/chat`, `/v1/search`, `/v1/search/tools` |
| `src/validate.ts` | strict request checks: unknown fields, model IDs, URLs and headers are refused |
| `src/limits.ts` | quotas, spending caps, reservations, the concurrency gate and queue |
| `src/routes.ts` | the routes file: aliases, where each runs, prices, limits; reloaded when it changes |
| `src/store.ts` | SQLite: users, devices, invites (hashes only), usage |
| `src/upstream.ts` | Model Runner, an OpenAI-compatible provider, Brave's MCP server over HTTP |
| `src/egress.ts` | the allowlist proxy (egress) and the fixed relay (modelrelay, and the dev entrance) |
| `src/admin.ts` | invite, users, revoke, revoke-device, usage (local only) |
| `config/routes.example.json` | the routes template; `routes.json` is the live copy (not committed) |
| `config/cloudflared.example.yml` | the tunnel template; `cloudflared.yml` is the live copy (not committed) |
| `secrets/` | owner-only secret files, mounted into the one container that uses each (not committed) |
| `scripts/secrets.ts` | `init`, `sync-brave`, `check` |

All commands below run from `harness/gateway` unless they start with `bun gateway/` or `bin/`, which run from `harness/`. `docker` is in `~/.docker/bin`.

## Local testing (nothing exposed)

1. Secrets and routes:

   ```sh
   bun scripts/secrets.ts init
   bun scripts/secrets.ts sync-brave        # or leave it empty: searches then fail closed
   cp config/routes.example.json config/routes.json
   ```

   In `routes.json`, set `"enabled": true` on `qwen3.5-9b` and `"defaultModel": "qwen3.5-9b"` until Asterow Code runs on the Studio.

2. Start it with the test entrance on `127.0.0.1:8787` (this Mac only):

   ```sh
   docker compose -f compose.yaml -f compose.dev.yaml up -d --build
   docker compose -f compose.yaml -f compose.dev.yaml ps
   curl -s http://127.0.0.1:8787/v1/health
   ```

   With a placeholder Brave key, add `EGRESS_ALLOW=example.com:443` in front of `docker compose` so no request with it ever reaches Brave.

3. Invite yourself, sign in, use it:

   ```sh
   docker compose exec gateway bun gateway/src/admin.ts invite "Test user"
   ASTEROW_GATEWAY=http://127.0.0.1:8787 ../bin/asterow login
   ASTEROW_GATEWAY=http://127.0.0.1:8787 ../bin/asterow doctor
   ASTEROW_GATEWAY=http://127.0.0.1:8787 ../bin/asterow -p "say hello"
   ```

4. Automated tests (fake upstreams, no Docker needed except for the Compose check): from `harness/`, `bun test gateway/ test/f17.gateway.test.ts`.

5. Stop: `docker compose -f compose.yaml -f compose.dev.yaml down` (`-v` also deletes the test users and usage).

## Deploying at api.lighting.directory

Not run yet: these need my Cloudflare login and change DNS. They add one record, `api`, and touch nothing else in the zone; the lighting.directory site is not affected.

1. Install and log in to Cloudflare (opens the browser; pick the `lighting.directory` zone):

   ```sh
   brew install cloudflared
   cloudflared tunnel login
   cloudflared tunnel create asterow-api
   ```

2. Move the tunnel's credentials into the secrets folder and fill in the config (the ID is printed by `create`):

   ```sh
   install -m 600 ~/.cloudflared/<TUNNEL-ID>.json secrets/tunnel_credentials.json
   cp config/cloudflared.example.yml config/cloudflared.yml   # then set tunnel: <TUNNEL-ID>
   ```

3. The one DNS change, a proxied CNAME `api` → `<TUNNEL-ID>.cfargotunnel.com`:

   ```sh
   cloudflared tunnel route dns asterow-api api.lighting.directory
   ```

4. Real Brave key and routes, then start everything with the tunnel:

   ```sh
   bun scripts/secrets.ts sync-brave
   bun scripts/secrets.ts check
   docker compose --profile tunnel up -d --build
   curl -s https://api.lighting.directory/v1/health
   ```

5. Keep the Mac awake while it serves: System Settings > Energy > "Prevent automatic sleeping when the display is off". In Docker Desktop, Settings > Resources > File sharing, share only `~/Source/asterow/harness/gateway` instead of all of `/Users`.

6. Optional, in the Cloudflare dashboard: a rate-limiting rule on `api.lighting.directory/v1/enroll` (for example 10 requests a minute per IP).

7. Build what you hand out: `bun scripts/pack-client.ts` from `harness/` makes `dist/asterow` (macOS arm64, unsigned, so the first launch needs right-click > Open) and a source tarball (needs Bun), and fails if any secret on this Mac is inside either.

## Enrolling a user

```sh
docker compose exec gateway bun gateway/src/admin.ts invite "Ana"              # single use, expires in 3 days
docker compose exec gateway bun gateway/src/admin.ts invite "Ana" --days 7
```

Send the code over a private channel. They run `asterow login`, paste it (it doesn't echo), and `asterow doctor` shows their account and usage. Inviting an existing name adds a device for that person. Their token is stored in their Keychain (Linux: `secret-tool`; otherwise an owner-only file).

## Revoking access

```sh
docker compose exec gateway bun gateway/src/admin.ts users
docker compose exec gateway bun gateway/src/admin.ts revoke "Ana"              # every device; a running stream ends within 5 s
docker compose exec gateway bun gateway/src/admin.ts revoke-device dev_1a2b3c4d5e6f
```

A revoked name can't be invited again (so old devices stay locked out); invite the person under a new name. Revoking one user never affects another.

## Changing models, routes and limits

Edit `config/routes.json`. The gateway reloads it within 2 seconds, with no restart and no new client build; a broken edit is logged (`docker compose logs gateway`) and the last good file stays in force. Limits: per user a day (`requestsPerDay` and `tokensPerDay`, `null` by default so model use is unlimited, then `searchesPerDay`, `usdPerDay` and `concurrent`), for everyone (`usdPerDay`, `usdPerMonth`, `concurrentChats`, `concurrentSearches`, `queue`, `queueWaitMs`), and per request (body size, messages, tools, output tokens, timeouts). Days reset at 00:00 UTC (4 PM Pacific). Each search costs `usdPerSearch` (0.005: Brave charged $5 per 1,000 on 11 Dec), and local models cost nothing; their tokens are counted for the doctor's usage line but capped only if you set a number.

Turning on a provider: pick one and price it first, put its key in `secrets/provider_api_key`, set `baseUrl` and `enabled: true` under `providers`, set the alias's prices and `enabled`, and allow its host in egress: `PROVIDER_EGRESS=api.provider.example:443` in `harness/gateway/.env`, then `docker compose up -d egress`.

## Rotating credentials

- Brave key: make a new key in Brave's dashboard, update the Keychain item, then `bun scripts/secrets.ts sync-brave` and `docker compose up -d --force-recreate search`. Delete the old key in Brave's dashboard.
- Provider key: overwrite `secrets/provider_api_key` (the gateway reads it on every request, so no restart), then revoke the old key at the provider.
- Tunnel: `cloudflared tunnel create asterow-api-2`, `install -m 600` its JSON over `secrets/tunnel_credentials.json`, set the new ID in `config/cloudflared.yml`, `cloudflared tunnel route dns --overwrite-dns asterow-api-2 api.lighting.directory`, `docker compose --profile tunnel up -d --force-recreate tunnel`, then `cloudflared tunnel delete asterow-api`.
- A user's token: revoke the user and send a new invite under a new name.

If a key ever leaks, rotate it first, then find where it went: run from `harness/`, `bun scripts/pack-client.ts` and `bun scripts/check-publish.ts` scan the client and the repository without printing values.

## Rollback

- Off the internet at once: `docker compose stop tunnel`. Clients then report the gateway as offline; nothing falls back anywhere.
- Everything off: `docker compose --profile tunnel down` (add `-v` to delete users and usage).
- Undo the DNS change: delete the `api` CNAME in Cloudflare's dashboard, then `cloudflared tunnel delete asterow-api`.
- An earlier version: check out the earlier `harness/` and `docker compose --profile tunnel up -d --build`. The database only ever gains tables, so an older gateway reads it.
- Back up users and usage first: `docker compose stop gateway && docker compose cp gateway:/data/gateway.sqlite ./gateway-backup.sqlite && docker compose start gateway`.

## Risks of running this on my own Mac

- **It is an internet-facing service.** The tunnel means no open port, but anyone can reach the gateway's API through Cloudflare. A bug in the gateway or in Bun could be exploited. The containers limit what that buys: non-root, read-only, no capabilities, no Docker socket, no host files beyond the routes file and their own secret, and no way out except the allowlist.
- **Docker Desktop shares `/Users` with its VM by default.** A container escape into the VM could read my home folder. Narrowing file sharing (deployment step 5) closes most of that.
- **Model Runner has no authentication.** It listens on `127.0.0.1:12434`, so any program or account on this Mac can use it (as before this change). Of the containers, only the gateway can reach it, through modelrelay.
- **Brave's server has no authentication** on its internal port; only the gateway and egress share its network.
- **Sign-in guessing** is limited per caller address (10 failures in 10 minutes); invite codes are 144-bit, so guessing is hopeless anyway, and nobody can lock other people out.
- **Shared hardware.** A user's long prompts load the GPU and slow my own work. `concurrentChats: 1` and the token quotas bound it; lower them if the Mac feels slow. This 16 GB mini can hold one model of up to 11 GB, so until the Studio it can serve only a small stand-in, such as the 9B model in `config/routes.example.json` (pulled first); Asterow Chat, Asterow Code and Studywick need the Studio.
- **Privacy.** Users' prompts and code pass through my Mac in memory and through Cloudflare, which terminates TLS. The gateway stores no prompt, reply or search result (only per-user counts and metadata in its log); Model Runner's own logging is unverified. Tell users this before they sign in.
- **Availability.** When the Mac sleeps, restarts or loses its connection, clients get "offline" until it is back.
- **Terms.** Whether Brave's Search API plan allows serving searches to other people through my app is unverified; check before inviting anyone. Brave results still never go into training or evaluation data.
- **A stolen device token** works until revoked, within that user's quota.

## Not verified yet

A live Brave search (no key on this Mac), the tunnel and DNS (not run), an external provider (none chosen), the Linux `secret-tool` store, a Mac other than this one, and Asterow Chat, Asterow Code or Studywick (they wait for the Studio).
