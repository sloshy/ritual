---
title: 'ritual admin'
description: 'Start the admin site, a browser editor for your lists, with its own sign-in.'
sidebar:
  label: 'admin'
---

Start the web [admin site](/admin/) for managing Ritual from a browser.

This page covers the server: starting it, creating and recovering the admin account, its security options, and its config keys. What you can do once signed in is documented in the [Admin Site](/admin/) section.

## Usage

```bash
ritual admin [options]
ritual admin setup --username <username> [--password-stdin]
ritual admin reset-password [--username <username>] [--password-stdin]
ritual admin disable-totp
```

`ritual admin` starts the web admin server. The `setup`, `reset-password`, and `disable-totp` subcommands manage the admin account without starting a server. See [Account Recovery](#account-recovery).

## Options

| Option                   | Description                                                                                                                                                                                                                                         | Default   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `-p, --port <number>`    | Port to serve on                                                                                                                                                                                                                                    | `8080`    |
| `--host <address>`       | Host address to bind to                                                                                                                                                                                                                             | `0.0.0.0` |
| `--theme <name>`         | Initial theme. Append `-inverted` (e.g. `boros-inverted`) for the inverted variant. See [`build-site` themes](/commands/build-site/#themes) for the palettes; `--help` shows two examples, and an unknown name lists every theme.                   | `default` |
| `--refresh <mode>`       | Card cache **and buylist** refresh policy on startup: `ask` (prompt; skip when prompts are unavailable), `auto`, `no-bulk`, or `never`. Site builds the server runs (Build Site, MCP `build_site`) use the same mode, with `ask` answered as `auto` | `ask`     |
| `--mcp`                  | Also serve an [MCP](/commands/mcp/) endpoint in this process (requires `--mcp-token` or `--mcp-oauth`)                                                                                                                                              |           |
| `--mcp-port <number>`    | Port for the embedded MCP server (only with `--mcp`)                                                                                                                                                                                                | `8765`    |
| `--mcp-token <secret>`   | Bearer token for the embedded MCP endpoint (with `--mcp`); required unless `--mcp-oauth` is given                                                                                                                                                   |           |
| `--mcp-public-url <url>` | External origin a tunnel or reverse proxy forwards to the embedded MCP endpoint (only with `--mcp`). See [Embedded MCP Server](#embedded-mcp-server)                                                                                                |           |
| `--mcp-oauth`            | (Beta) Let MCP clients such as Claude sign in with OAuth as the admin user on the embedded endpoint (with `--mcp`; requires `--mcp-public-url` and an admin account). See [Embedded MCP Server](#embedded-mcp-server)                               |           |
| `--sell-mode`            | (Beta) Offer [sell mode](/public-site/sell/) for this run even when `site.sellMode` is off (enable-only). See [Sell mode](#sell-mode).                                                                                                              |           |

Before anything else, `admin` finishes a save that was [interrupted](/reference/troubleshooting/#a-save-was-interrupted). If a file of that save was edited since and there is no terminal to ask in (a service or container), it stops with exit `1` and names the file.

On startup, `admin`:

1. Runs the [card-ID backfill](/cli-conventions/#the-card-id-backfill), writing any missing `&N` card IDs into the list files, since the editors rely on them.
2. Checks whether the Scryfall card cache is missing or stale and offers to refresh it.
3. When [sell mode](#sell-mode) is on or [`priceSources`](/configuration/#price-stores-pricesources) includes `cardkingdom`, redownloads the [Card Kingdom buylist](/commands/sell/) if it is more than a day old. Startup only _updates_ a buylist: a workspace that has never downloaded one is left alone, with no prompt. A failed download keeps the older feed and warns instead of failing startup.
4. On a release build, prints the [update notice](/commands/self-update/#update-notice) from its cache if a newer Ritual is out, and refreshes that cache in the background.

`--refresh auto`, `no-bulk`, or `never` answers the cache prompt non-interactively; `no-bulk`/`never` also skip the buylist refresh. Under the default `ask`, a run where prompts are unavailable (see [When prompts are unavailable](/cli-conventions/#when-prompts-are-unavailable)) skips the refresh. `bun run dev admin` requires an explicit mode (see [Development → Dev Workflow](/development/#dev-workflow)).

## Sell mode

:::caution[Beta]
Sell mode on the sites is in beta and may change in any release. See [Sell Mode](/public-site/sell/).
:::

[Sell mode](/public-site/sell/) adds Card Kingdom buy prices in the editors, buylist filters and groupings, and the sell-cart export. It is off by default. Turn it on for the workspace with [`ritual config set site.sellMode true`](/configuration/#offering-sell-mode-sellmode), or for one run:

```bash
ritual admin --sell-mode
```

With sell mode **off**, and [`priceSources`](/configuration/#price-stores-pricesources) not naming `cardkingdom` (which uses the same feed), the admin server:

- skips the startup buylist refresh (no ~70 MB download);
- answers `404` on `/api/sell/report`, `/api/sell/cart`, `/api/sell/refresh`, `/api/buylist/status`, and `/api/buylist/quotes`. The setting is read per request, so a `config set` takes effect without a restart;
- hides the surfaces that call them: the editors' **Sell mode** toggle and buyer selector (see [Editors](/admin/editors/)), the **Refresh buylist** card on the [Refresh Cache](/admin/dashboard/#refresh-cache) page, and the sell controls on all three panes of [Move Cards](/admin/move-cards/).

The admin UI reads the effective value from [`GET /api/status`](/admin/api/auth/#server-status), so `--sell-mode` shows the surfaces even with nothing in the config file.

The [Settings](/admin/dashboard/#settings) page has an **Offer sell mode** checkbox for `site.sellMode` and **Price Stores** checkboxes for [`priceSources`](/configuration/#price-stores-pricesources). Checking the box stores `site.sellMode: true`. Unchecking removes the key, so `config get site.sellMode` reports it unset rather than an explicit `false`.

The change applies immediately, without a reload or restart: the routes re-read the config per request, and the save re-reads `GET /api/status`, so the sell surfaces appear or disappear. If that status read fails (the server went away between the save and the re-read), the surfaces keep their previous state; the save still landed, so reload to resynchronize. A server started with `--sell-mode` keeps offering sell mode whatever the checkbox says, since the flag overrides the stored key for that run.

Checking the box commits every later site build and cache refresh to downloading and indexing Card Kingdom's ~70 MB buylist.

[`ritual sell`](/commands/sell/) is unaffected by sell mode. Running it is itself the request for Card Kingdom prices.

## Embedded MCP Server

`--mcp` starts an [MCP](/commands/mcp/) (Model Context Protocol) endpoint in the **same process** as the web admin, on a separate port (`--mcp-port`, default `8765`). Both `--port` and `--mcp-port` must be 1–65535, and `--mcp-port` must differ from `--port`; otherwise the command exits with code 2 before starting:

```bash
ritual admin --mcp --mcp-token "$MCP_TOKEN"
#   http://<host>:8080/        web admin
#   http://<host>:8765/mcp     MCP (Streamable HTTP)
```

This is one process, not a second `ritual mcp` instance, so it shares the same config, card cache, and data directory. Authentication uses the **same model as the standalone server**: a bearer token, OAuth, or both. One of them is **required** because the admin binds `0.0.0.0` by default; with neither, the command exits with code 2 before starting:

- **Bearer token:** pass `--mcp-token <secret>` or set `RITUAL_MCP_TOKEN`. Every MCP request must then send `Authorization: Bearer <token>`; requests without it get `401`. The token is independent of the browser admin login.
- **OAuth (beta):** pass `--mcp-oauth` with `--mcp-public-url`, so hosted clients such as Claude's custom connectors can sign in as the admin user. It is the [`ritual mcp --oauth`](/commands/mcp/#oauth-sign-in-beta) authorization server, mounted on the MCP port, with the same endpoints, lifetimes, limits and `.logins/mcp-oauth.json` state. It needs the admin account to exist (exit `3` otherwise; create it with `ritual admin setup`), and behind a tunnel (a loopback `--host` with a non-loopback `--mcp-public-url`) it needs `admin.trustProxy` on (exit `2` otherwise). Its consent sign-ins follow the same `admin.*` delay, rate-limit, `trustProxy` and allow/deny settings as the admin login and write to the same audit log, but count per address on a limiter of their own, so wrong passwords from the internet cannot lock your address out of the admin. Only the global budget for wrong two-factor codes is shared (see [Rate Limiting](#rate-limiting)). Changing the admin password or turning TOTP on or off revokes every OAuth grant. Given a token as well, the endpoint accepts both.

```bash
ritual admin --host 127.0.0.1 --mcp --mcp-oauth --mcp-public-url https://mcp.example.com
```

To serve the endpoint behind a tunnel or reverse proxy that forwards a public hostname to a loopback bind (`--host 127.0.0.1`), pass `--mcp-public-url <url>`, an origin such as `https://mcp.example.com`. Its host is then accepted by the loopback `Host`/`Origin` checks, and the public endpoint (`https://mcp.example.com/mcp`) is printed at startup. It takes the same values as [`ritual mcp --public-url`](/commands/mcp/#behind-a-reverse-proxy-or-tunnel). An invalid value exits with code 2 even without `--mcp`; a valid one, like `--mcp-port`, does nothing without `--mcp`. On a non-loopback `--host` (including the default `0.0.0.0`) there is no `Host`/`Origin` check to widen, so the flag only prints the public endpoint (and, with `--mcp-oauth`, names the OAuth addresses).

The endpoint is stateless and serves both the 2026-07-28 and the 2025-era protocol. See [`ritual mcp` → HTTP](/commands/mcp/#http-streamable-http) for what that means for sessions, `GET`/`DELETE`, and error responses.

Both listeners stop together on `Ctrl-C` (`SIGINT`) or `SIGTERM`, so neither port is left bound.

The standalone [`ritual mcp`](/commands/mcp/) command is still the way to run MCP without the web admin (over stdio, or HTTP with a bearer token or OAuth).

## First-Time Setup

While no admin account exists, `ritual admin` prints a setup link when it starts:

```
No admin account yet. Create it at:
  http://localhost:8080/?setupToken=Qm9yb3NDaGFybUJvbHQxMjM0
(or run `ritual admin setup` in this workspace)
```

Open that link to create the account:

- **Username**: any username
- **Password**: 8–128 characters
- **Setup token**: filled in from the link. If you open the plain URL instead, paste the token from the terminal.

The account can only be created with that token. Because the admin binds every interface (`0.0.0.0`) by default, anyone on your network can reach a fresh server, and without the token the first person to open it would control it. The token is printed only to the terminal that started the server (in Docker, to `docker logs`). A new one is drawn on every start, and once an account exists the setup form is gone. To pin the token, for example to create the account from a provisioning script, set `RITUAL_ADMIN_SETUP_TOKEN`.

Credentials are hashed with bcrypt and stored in `.logins/admin-auth.json`. Later visits sign in with these credentials and get a session cookie.

You can also create the account ahead of time from the terminal with `ritual admin setup`, which needs no token. See [Account Recovery](#account-recovery).

## Account Recovery

Three subcommands manage the admin account without a running server. They read and write `.logins/admin-auth.json` directly, for scripted provisioning and for recovering access when you are locked out. All three support the standard [scripting options](/cli-conventions/#scripting) (`--output text|json|ndjson`, `--quiet`) and append an entry to the audit log (`.logins/admin-audit.log`).

### `ritual admin setup`

Create the admin account before opening the browser:

```bash
# Interactive password prompt
ritual admin setup --username ops

# Scripted: password piped on stdin (exactly one trailing newline is stripped)
printf '%s\n' "$ADMIN_PASSWORD" | ritual admin setup --username ops --password-stdin --output json
# → { "username": "ops", "created": true }
```

| Option                  | Description                                   |
| ----------------------- | --------------------------------------------- |
| `--username <username>` | Username for the new admin account (required) |
| `--password-stdin`      | Read the password from stdin (for scripting)  |

Exit code `1` if an admin user already exists. Exit code `2` for validation problems (missing username, password too short or too long) or when a password prompt is needed but stdin is not a terminal.

### `ritual admin reset-password`

Replace the stored password (and optionally the username) of the existing account:

```bash
printf '%s\n' "$NEW_PASSWORD" | ritual admin reset-password --password-stdin
# Also replace the username:
printf '%s\n' "$NEW_PASSWORD" | ritual admin reset-password --username root --password-stdin
```

| Option                  | Description                                |
| ----------------------- | ------------------------------------------ |
| `--username <username>` | Also replace the admin username (optional) |
| `--password-stdin`      | Read the new password from stdin           |

Everything else in the credentials file is kept, including a TOTP secret and any pending TOTP enrollment. Exit code `3` when no admin user exists yet (run `ritual admin setup` instead). A reset also revokes every [MCP OAuth](/commands/mcp/#oauth-sign-in-beta) grant (the registered clients stay), including on a server already running.

### `ritual admin disable-totp`

Remove the TOTP secret so login needs only the password again:

```bash
ritual admin disable-totp --output json
# → { "totpDisabled": true }
```

This clears **both** an active TOTP secret and a stuck `pending:` enrollment, such as one you started in the browser but never verified. Exit code `1` when no TOTP secret is stored, and `3` when no admin user exists. Clearing an active secret also revokes every [MCP OAuth](/commands/mcp/#oauth-sign-in-beta) grant.

### Recovery runbook

**Lost password** (with or without TOTP still working):

1. On the machine hosting Ritual, run `ritual admin reset-password` (interactive) or pipe the new password with `--password-stdin`.
2. Restart the admin server (see the caution below).
3. Sign in with the new password.

**Lost TOTP device** (or a broken half-finished TOTP enrollment):

1. Run `ritual admin disable-totp`.
2. Restart the admin server.
3. Sign in with username + password, then re-enroll TOTP from Settings → Two-Factor Authentication if desired.

**Lost everything**: delete `.logins/admin-auth.json` and run `ritual admin setup` (or restart `ritual admin` and open the setup link it prints) to start fresh.

:::caution
Browser sessions are held **in memory inside the running admin server**. Changing credentials on disk does not invalidate them. After any credential recovery, **restart the admin server** so stale sessions are dropped and logins are checked against the new credentials.
:::

## Configuration File

Settings are stored in `ritual.config.json` in the base directory. The file is shared by the whole app; see [Configuration](/configuration/) for the full reference and how it interacts with `--base-dir`. It is created the first time something writes a setting (a **Settings** page save, `config set`, `init-site`). Until then the [defaults](/configuration/#default-settings) apply.

Admin-server settings are under the `admin` key. Set them from the **Settings** page, with [`config set admin.<field>`](/commands/config/), or by hand.

## Git Integration

When git integration is enabled:

1. The admin checks whether the target directory (decks, collections, or config) is inside a git repository
2. After a file-modifying operation (editing decks or collections, importing decks, updating config), the changed files are staged and committed
3. Commit messages describe the action (for example, "Save 3 changes to burn.md")

Enable it on the Settings page by checking both **Enable Git integration** and **Auto-commit changes**.

If the commit or the push fails, your changes are still saved, and the page shows a warning with git's own message until you close it.

Auto-commit covers the admin web UI and the [MCP server](/commands/mcp/) only. CLI commands never auto-commit. See [Git integration](/configuration/#git-integration) for the keys and the `import-changes` exception.

## Security

### Network options

`admin.trustProxy` makes the server take the client address from `X-Forwarded-For` instead of the connection's own address, and the address the browser used from the last `X-Forwarded-Host` entry for the [cross-site check](#cross-site-requests). It governs the [MCP OAuth](/commands/mcp/#sign-in-protection) consent page's and registration's per-address limits too. Turn it on only behind a proxy you control.

The headers are believed only from a trusted proxy: a connection from this machine's loopback address (`127.0.0.0/8`, `::1`, or `::ffff:127.x.x.x`), or from an address in `admin.trustedProxies`. Any other connection, such as a LAN or VPN device that reaches the admin directly, is taken at its own address and its own `Host` header, whatever forwarding headers it sends, so it cannot dodge the login lockout or write a false address into the audit log. When the proxy runs on another machine or in another container (a Docker network, for example), list its address or range in `admin.trustedProxies`:

```bash
ritual config set admin.trustProxy true
ritual config set --add admin.trustedProxies 172.18.0.0/16
```

Each entry is an IPv4 or IPv6 address or CIDR range (`192.0.2.10`, `10.0.0.0/8`, `fd00::/8`). An entry that would trust every client is refused: a `/0` (`0.0.0.0/0`, `::/0`), or an IPv6 range that holds the whole IPv4-mapped block `::ffff:0:0/96` (such as `::/8` or `::ffff:0:0/96`), through which a dual-stack server sees every IPv4 client. An IPv4-mapped range narrower than that (`::ffff:10.0.0.0/104`) is stored as the IPv4 range it means (`10.0.0.0/8`). `ritual config set` and the admin Settings page refuse a malformed entry; one hand-edited into `ritual.config.json` is reported when the config loads and empties the list (trusting only loopback) without touching any other admin setting. Without `admin.trustProxy`, `admin.trustedProxies` has no effect.

**Which entry is the client.** Each proxy appends the address it was reached from to `X-Forwarded-For`. Ritual reads the header from the right and skips every entry that is itself a trusted proxy (loopback or `admin.trustedProxies`), so a chain such as a CDN in front of a local proxy resolves to the real client once the CDN's ranges are listed; the first entry outside the trusted set is the client, and entries to its left, which that client wrote, are never read. When every entry is a trusted proxy, the leftmost is taken. An entry that is not a plain IP address (`unknown`, `host:port`) stops the walk at the last trusted hop.

**What the proxy must do.** The proxy must append to, or overwrite, `X-Forwarded-For` and should overwrite `X-Forwarded-Host`, or a client can write them for it:

- cloudflared, Tailscale Serve and Caddy do this by default.
- nginx does not: by default it passes the client's own header through. Add `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` and `proxy_set_header X-Forwarded-Host $host;`.
- A loopback forwarder that does not rewrite HTTP headers (`ssh -L`, socat, a TCP-mode tunnel) passes a client's forged headers straight through and looks like loopback. Behind one of those, leave `admin.trustProxy` off.

`admin.secureCookies` marks the session cookie `Secure`, so browsers send it over HTTPS only. Before you make the admin reachable from other machines, see [Host Ritual Yourself](/hosting/) for how far to expose it.

### Failed Login Delay

Every failed authentication attempt is delayed (default: 3 seconds) before the server responds. The delay does not slow other requests. It applies to the [MCP OAuth consent page](/commands/mcp/#sign-in-protection) too.

### Rate Limiting

After a number of failed login attempts (default: 5) from one IP address within the rate-limit window (default: 5 minutes), that IP is locked out for the same duration. Each attempt is counted before its password is checked, so a burst of parallel guesses gets no more checks than the limit: the rest are answered as locked out. ("Password right, now enter your code" is not counted.) Wrong two-factor codes are also limited across every address: after 10 wrong codes in 15 minutes (each following a right password), no code is checked for anyone until the window passes, and the login answers as locked out, so the six-digit codes cannot be worked through from many addresses. The [MCP OAuth consent page](/commands/mcp/#sign-in-protection) draws on the same budget in the same process. The trade-off: someone who already has the password can keep code sign-ins refused for as long as they keep guessing; changing the password stops them, and sign-in works again once the current 15-minute window passes. Rate limiting can be disabled in settings; the budget for wrong two-factor codes stays on regardless, because it does not depend on client addresses. An IPv6 client is counted by its /64, the block one subscriber is normally given, so moving to another address inside it gets no fresh attempts; the audit log still records the full address.

| Config Field                   | Default | Description                                      |
| ------------------------------ | ------- | ------------------------------------------------ |
| `admin.rateLimitEnabled`       | `true`  | Enable/disable rate limiting                     |
| `admin.rateLimitMaxAttempts`   | `5`     | Failed attempts before lockout                   |
| `admin.rateLimitWindowMinutes` | `5`     | Counting window and lockout duration, in minutes |
| `admin.failedAuthDelayMs`      | `3000`  | Delay (ms) on failed auth                        |

Rate limit state is kept in memory and resets when the server restarts. The [MCP OAuth consent page](/commands/mcp/#sign-in-protection) follows these settings with a counter of its own, so failures there do not lock the admin login, and the other way round.

### Two-Factor Authentication (TOTP)

TOTP (Time-based One-Time Password) adds a second factor. When enabled, login requires your password and a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password, and the like).

**Setup:**

1. Go to Settings → Two-Factor Authentication
2. Click "Set Up TOTP". The server generates a secret key
3. Add the secret to your authenticator app (manual entry, or the `otpauth://` URI with a QR code generator)
4. Enter the current 6-digit code to verify and activate TOTP

**Login with TOTP:**
The login form shows an additional code field. For API access, include the `totpCode` field in the `POST /api/login` request body.

The TOTP secret is stored in `.logins/admin-auth.json` alongside the password hash. Turning TOTP on or off, like resetting the password, revokes every [MCP OAuth](/commands/mcp/#oauth-sign-in-beta) grant, since those were approved with the old credentials.

### Cross-site requests

A page on another website cannot make your browser act on the admin. Any API request a browser sends from another site, including a sibling site on another port or subdomain of the same host, is refused with `403 Forbidden` before any route runs, answered in the API's shared [error envelope](/admin/api/#error-responses) (`messageKey: admin.api.server.crossSite`). That covers creating the first account and signing in, which need no session, and the streams that sync or rebuild. The admin site's own requests always pass, and so do scripts that send no `Origin` or `Sec-Fetch-Site` header. Behind a reverse proxy that rewrites the `Host` header, turn on `admin.trustProxy` (and, for a proxy on another machine or in a container, list it in `admin.trustedProxies`) so older browsers that send only `Origin` are judged against the address they used. See [Authentication](/admin/api/#authentication) for the exact rule.

### IP Allow/Deny Lists

Control which IP addresses can access the admin interface (and the [MCP OAuth consent page](/commands/mcp/#sign-in-protection)):

- **Allow list**: if non-empty, only IPs matching a pattern can connect. All others get `403 Forbidden`, answered in the API's shared [error envelope](/admin/api/#error-responses) (`messageKey: admin.api.server.forbidden`).
- **Deny list**: IPs matching any pattern are blocked. Deny is checked before allow.

Patterns support simple wildcards: `192.168.1.*`, `10.0.*`, `*` (match all). Behind a proxy, the lists see the forwarded client address only when the proxy is trusted (see [Network options](#network-options)); otherwise they see the proxy's address.

### User-Agent Allow/Deny Lists

Control which browsers and clients can access the admin interface (and the MCP OAuth consent page):

- **Allow list**: if non-empty, only matching User-Agent strings can connect.
- **Deny list**: matching User-Agent strings are blocked.

A blocked client gets the same `403` [error envelope](/admin/api/#error-responses) as a blocked IP.

Patterns support wildcards: `*bot*` (blocks common bots), `Mozilla*` (allows browsers).

## HTTP API

Every admin page is backed by an HTTP route under `/api/`. The same routes serve the [MCP server](/commands/mcp/) and any client you write. See the [Admin API](/admin/api/) page.

## Examples

Start the admin on the default port:

```bash
ritual admin
```

Start on a custom port:

```bash
ritual admin --port 9090
```

Bind to localhost only:

```bash
ritual admin --host 127.0.0.1
```
