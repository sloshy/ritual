---
title: 'Docker'
description: Run Ritual in a container, for a cache server or a hosted public site.
---

Ritual is published as a Docker image. It is most useful for self-hosting the [cache server](/commands/cache/#server) or the [public site with a live backend](/public-site/hosted/), but any command works. The image's entry point is `ritual`, so whatever you put after the image name is the command. For which servers are safe to expose and how far, see [Host Ritual Yourself](/hosting/).

## Quick Start

Pull the image:

```sh
docker pull ghcr.io/sloshy/ritual
```

Run a command against the [workspace](/workspace/) in the current folder by mounting it at `/app`, the container's working folder:

```sh
docker run --rm -it -v "$PWD:/app" ghcr.io/sloshy/ritual lists
```

The container runs as a user named `ritual`, not as root. If it cannot write to your folder, add `-u "$(id -u):$(id -g)"` so it runs as you. In the container the card cache is `/app/cache`, so with the whole workspace mounted it lands in the workspace's `cache/` folder (see [Directory Mounts](#directory-mounts)).

To serve a built site on port 3000:

```sh
docker run --rm -p 3000:3000 -v "$PWD:/app" ghcr.io/sloshy/ritual serve
```

## Image Tags

Each release publishes an image for `linux/amd64` and `linux/arm64` to the GitHub Container Registry, `ghcr.io/sloshy/ritual`:

- `latest` is the newest stable release. Prereleases never move it.
- Every release is also tagged with its version (`1.0.0`, or `1.1.0-rc1` for a prerelease).
- A stable release is also tagged with its minor line (`1.0`) and its major line (`1`), so you can pin as tightly as you like. Only a major release breaks anything (see [Upgrading](/reference/upgrading/#version-numbers)), so `1` is safe to follow; `latest` moves to the next major too.

## Updating

To update, pull a newer image (`docker pull ghcr.io/sloshy/ritual`) instead of updating the binary inside it. The image sets `RITUAL_INSTALL=docker`, so [`ritual self-update`](/commands/self-update/) refuses inside a container (`--check` included) and says so, and no [update notice](/commands/self-update/#update-notice) is ever shown. The [releases page](https://github.com/sloshy/ritual/releases) lists what is available. After pulling a newer image, run [`ritual migrate`](/commands/migrate/) in it if your workspace has pending updates.

## Health Check

The image has a `HEALTHCHECK`, so `docker ps` shows a server container as `healthy` once it answers, and Compose's `depends_on: condition: service_healthy` can wait for it. It reads the container's own command line to find what to check, so it follows a `--port` or `--host` you pass:

| Command           | It checks                                    |
| :---------------- | :------------------------------------------- |
| `serve`           | `GET /` on the serve port (default 3000)     |
| `admin`           | `GET /api/status` on its port (default 8080) |
| `cache server`    | `GET /health` on its port (default 4000)     |
| `cache feed host` | `GET /health` on its port (default 4010)     |

Any other command passes without being checked: a one-shot such as `lists`, and the [MCP server](/commands/mcp/), which has no health route (give it a `--health-cmd` of your own if you want one). A server is checked every 30 seconds; for the first five minutes, while `serve --api` may still be building the site, a failure does not count against it, and on Docker 25 or newer it is checked every 5 seconds meanwhile.

An `admin` container with an [`ipAllowList`](/commands/admin/) that leaves out `127.0.0.1` refuses the check's own request and reports `unhealthy`; add `127.0.0.1` to the list, or replace the check. To check something else, replace it: `docker run --health-cmd '…'`, or a `healthcheck:` in Compose. To turn it off, `--no-healthcheck` or `healthcheck: { disable: true }`.

## Docker Compose

### Example `docker-compose.yml`

This example runs the [cache server](/commands/cache/#server) with common options. The cache server has unauthenticated write routes, so the port is published on the host's loopback address only; reach it from other containers on the same Compose network, or widen the mapping only on a network you trust:

```yaml
services:
  ritual:
    image: ghcr.io/sloshy/ritual
    ports:
      - '127.0.0.1:4000:4000'
    volumes:
      - ./dist:/app/dist
      - ./decks:/app/decks
      - ./collections:/app/collections
      - ./cache:/app/cache
      - ./.logins:/app/.logins
    command: cache server --host 0.0.0.0 --port 4000 --verbose --cards-refresh weekly --prices-refresh weekly
```

Both examples report their health through the image's [health check](#health-check), so another service can wait for them with `depends_on: { ritual: { condition: service_healthy } }`.

### Hosting the public site with a live backend

:::caution[Beta]
Hosting with a live backend is in beta and may change in any release. See [Hosting with a Live Backend](/public-site/hosted/).
:::

To self-host the [hosted public site](/public-site/hosted/) (live list data plus card search from the cache), run [`serve --api`](/commands/serve/#live-api-mode---api) instead. Mount the list directories and a pre-populated cache:

```yaml
services:
  ritual:
    image: ghcr.io/sloshy/ritual
    ports:
      - '3000:3000'
    volumes:
      - ./dist:/app/dist
      - ./decks:/app/decks
      - ./collections:/app/collections
      - ./wanted:/app/wanted
      - ./cache:/app/cache
    command: serve --api --host 0.0.0.0 --port 3000 --refresh never
```

`--refresh never` stops the container from downloading anything on startup. The default `ask` would offer the bulk download an empty or week-old cache needs, and a container has no terminal to answer it, so it is declined. Populate the cache first with `ritual cache preload-all`, point the container at a shared cache server with `--cache-server`, or pass `--refresh auto` to let the container download what it needs on startup.

An empty `dist/` mount is fine: `--api` builds the site on startup when there is none. That build needs card data, so with `--refresh never` and an empty cache it fails and the container exits 1. Add `--build` to rebuild the site on every start.

`--refresh never` also skips the startup [buylist](/commands/sell/) refresh, which runs only when [sell mode](/public-site/sell/) is enabled. A long-lived container then quotes the feed it started with until you refresh it from the admin site or a CLI run.

### Behind a reverse proxy container

When the admin site or the [MCP endpoint](/commands/mcp/#oauth-sign-in-beta) runs in a container behind a proxy, turn on `admin.trustProxy` so rate limits and the audit log see each client's address. Ritual believes the proxy's `X-Forwarded-For` and `X-Forwarded-Host` only from a trusted proxy, and inside a container a proxy is never loopback: a proxy container connects from its Compose network address, and a proxy on the host reaching a published port connects from the network's gateway address. So list that network in `admin.trustedProxies`. Give the network a fixed subnet so the entry stays right. If a proxy on the host reaches the container through a published port, publish that port on `127.0.0.1` only (`'127.0.0.1:8765:8765'`): on Docker Desktop and some Linux setups, every client of a published port arrives from the gateway address too, and would then be trusted. The proxy must also append to or overwrite `X-Forwarded-For` and overwrite `X-Forwarded-Host` (Caddy does; nginx needs `proxy_set_header`, see [A reverse proxy](/hosting/#a-reverse-proxy)).

The example below runs the proxy as a container on the same network:

```yaml
services:
  ritual:
    image: ghcr.io/sloshy/ritual
    volumes:
      - .:/app
    command: mcp --transport http --host 0.0.0.0 --port 8765 --public-url https://mcp.example.com --oauth
    networks: [proxied]
  caddy:
    image: caddy:2
    ports:
      - '443:443'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile
    networks: [proxied]

networks:
  proxied:
    ipam:
      config:
        - subnet: 172.30.0.0/24
```

Here the `Caddyfile` is `mcp.example.com { reverse_proxy ritual:8765 }`, and the workspace needs the admin account (`ritual admin setup`) as on any [OAuth](/commands/mcp/#oauth-sign-in-beta) host. Turn the proxy settings on in that workspace:

```sh
docker run --rm -v "$PWD:/app" ghcr.io/sloshy/ritual config set admin.trustProxy true
docker run --rm -v "$PWD:/app" ghcr.io/sloshy/ritual config set --add admin.trustedProxies 172.30.0.0/24
```

Without the entry, Ritual ignores the proxy's headers and takes every client to be the proxy: one shared login lockout and the proxy's address in the audit log. List only the network the proxy is on. Anything else that can connect from a listed address can claim any client address. See [Network options](/commands/admin/#network-options).

## Directory Mounts

Mount these directories to keep your data and work with the files Ritual uses:

| Host Directory  | Container Directory | Purpose                                                                                                                                                                                                                                                                               |
| :-------------- | :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `./dist`        | `/app/dist`         | The generated static website files.                                                                                                                                                                                                                                                   |
| `./decks`       | `/app/decks`        | Your Magic: The Gathering deck files (`.md`).                                                                                                                                                                                                                                         |
| `./collections` | `/app/collections`  | Your card collection files.                                                                                                                                                                                                                                                           |
| `./wanted`      | `/app/wanted`       | Your wanted-list files.                                                                                                                                                                                                                                                               |
| `./art`         | `/app/art`          | [Custom card art](/custom-art/) (optional).                                                                                                                                                                                                                                           |
| `./cache`       | `/app/cache`        | Cached card data and images from Scryfall (the image sets `RITUAL_CACHE_DIR=/app/cache`).                                                                                                                                                                                             |
| `./.logins`     | `/app/.logins`      | Sign-ins: the admin account, Archidekt tokens, MCP OAuth clients and the audit log.                                                                                                                                                                                                   |
| `./.trash`      | `/app/.trash`       | Lists you [delete](/commands/delete/#restoring-a-deleted-list), kept for restoring.                                                                                                                                                                                                   |
| `./.backups`    | `/app/.backups`     | Copies [`ritual migrate`](/commands/migrate/#numbered-migrations) takes before a migration, and what was replaced or left over when an [interrupted save](/reference/troubleshooting/#a-save-was-interrupted) was settled, or a list changed on disk was saved over in `ritual edit`. |
| `./.journal`    | `/app/.journal`     | A save in progress, so one cut short by a crash can be [finished](/reference/troubleshooting/#a-save-was-interrupted).                                                                                                                                                                |

Outside a container, the [card cache](/card-cache/) is in one per-user folder every workspace shares. The image instead sets `RITUAL_CACHE_DIR=/app/cache`, so the cache is the `/app/cache` mount and survives the container being recreated; a `cacheDir` in a mounted `ritual.config.json` does not move it, because the variable outranks the key. Set `RITUAL_CACHE_DIR` (`-e` or `environment:`) to keep it somewhere else. Several containers can mount the same cache directory: cache refreshes take a lock in it, so they wait for one another.

Without the last three mounts, deleted lists, backups and the record of a save in progress are kept in the container's own filesystem and are lost when the container is recreated. Mount directories rather than single files: Ritual saves a file by writing a new copy and renaming it into place, which a single-file bind mount does not allow, so such a file is written in place instead, without that protection.

## Building the Image

To build your own image from a checkout, for example for a fork, use the provided script so the image build injects `GIT_VERSION` from the current git ref:

```sh
sh scripts/build-docker.sh
```

By default it builds `ghcr.io/sloshy/ritual:<git-ref>`. You can override the image and tag, and optionally push:

```sh
IMAGE=ghcr.io/<owner>/ritual TAG=v1.2.3 PUSH=true sh scripts/build-docker.sh
```

If git metadata is unavailable, the script falls back to a short commit SHA, then `unknown`. A fork sets `RITUAL_SOURCE_URL` to its repository so the image's [source offer](/attribution/#source-code) links to it, and `GIT_VERSION` pins the version it reports:

```sh
RITUAL_SOURCE_URL=https://github.com/you/ritual sh scripts/build-docker.sh
```

Building the image needs network access beyond `bun install`: the builder stage cross-compiles the binary for the Alpine runtime, so `bun build --compile` downloads the musl Bun runtime for the image's architecture.

To use your own image in the Compose examples above, replace the `image:` line with `build: .` (run from the checkout) or with your image's name.
