---
title: 'Development'
description: Set up the repository, run from source, and use the dev workflow, test suite, and pre-commit hook.
---

How to set up the project for local development and contribute to the codebase.

## Prerequisites

- [Bun](https://bun.sh) 1.4.5, the version `.bun-version` pins for CI and the Docker build
- Node.js 22.23.4 or newer, the minimum the docs site's Astro version accepts (CI uses Node 24)
- A platform Solid's native JSX compiler (`@solidjs/compiler`) ships a binary for: macOS (x64 or arm64), Linux with glibc (x64 or arm64), or Windows on x64. Building the browser apps from source needs it, and its WebAssembly fallback does not run under Bun, so musl Linux (Alpine) and Windows on arm64 cannot build or run Ritual from source. The release binaries and the Docker image still run there.

## Setup

Clone the repository and install dependencies:

```bash
git clone https://github.com/sloshy/ritual.git
cd ritual
bun install
```

## Running Locally

Run commands directly without building:

```bash
bun run index.ts --help
bun run index.ts new deck "Test Deck"
```

When run this way (via `bun` rather than the compiled `ritual` binary), [`admin`](/commands/admin/) and [`serve --build`](/commands/serve/) rebuild their browser code from `src/` on startup, through the Solid compiler (see [Prerequisites](#prerequisites)), in Solid's development mode, so the browser console shows Solid's diagnostics. No flag is needed. The compiled binary serves the pre-bundled assets baked into it.

## Dev Workflow

For iterative work on the `admin` interface or the static site:

```bash
bun run dev admin --refresh never   # auto-restart `admin`
bun run dev serve --refresh never   # auto-restart `serve --build`
```

This launches `scripts/dev.ts`, which:

- Spawns `bun index.ts <subcommand>` as a child process. For `serve`, it appends `--build` when absent.
- Watches `src/` (TypeScript, TSX, CSS, SVG) and, for `serve`, `decks/`, `collections/`, and `wanted/` (Markdown).
- Fully restarts the child on any change, so edits to any part of the codebase (core logic, server handlers, parsers, the sites' browser code, themes) take effect on the next request. Running from source, `admin` and `serve --build` rebuild their CSS and browser bundle on each start. There is no separate compile step; the gitignored `*.compiled.*` artifacts are only used by the compiled binary.
- **Live-reloads the browser** (`admin` only, source mode). The page holds an `EventSource` to a dev-only `/__dev_reload` endpoint carrying an id the server picks at each start, and reloads when that id changes (a real restart), not on every reconnect. The restarted server rebuilds `styles.css`/`app.js`, and the reload refetches them.
- Catches changes the OS file watcher drops. `fs.watch` can miss events under bursts (a formatter touching many files, "save all", atomic-rename saves). The orchestrator snapshots the watched tree at each build launch and re-checks it in a ~1s background scan; if any file drifted, the child restarts.

Extra arguments are forwarded to the underlying command:

```bash
bun run dev admin --port 9090 --theme boros
bun run dev serve --decks "Atraxa Superfriends" --price-sources tcgplayer
```

If `--base-dir <path>` is passed for `serve`, the watcher uses that base directory's data folders.

The dev orchestrator is a source-tree-only tool, not part of the compiled binary. Press `q` or `Ctrl+C` to stop it; the child process and its port are released before it exits.

### Answering cache prompts

The orchestrator owns the terminal, so the child cannot read interactive prompts such as the "Card cache is N days old, refresh?" prompt under the default `--refresh ask`. `bun run dev` therefore requires an explicit `--refresh` mode and exits with an error without one:

```bash
bun run dev serve --refresh auto     # refresh stale cache (bulk download allowed)
bun run dev serve --refresh no-bulk  # refresh prices per-card, no bulk download
bun run dev serve --refresh never    # use the existing cache as-is
```

The same applies to `bun run dev admin`. The flag is forwarded to [`serve`](/commands/serve/) / [`admin`](/commands/admin/) and behaves as documented there. `--refresh ask` does not count, since it restates the prompting default. `--no-input` also satisfies the check, because the child then skips the refresh instead of prompting. For day-to-day work use `--refresh never`. To refresh the Scryfall cache, use `--refresh auto` on the next restart or run `ritual cache preload-all` separately.

## Building

Create a compiled binary:

```bash
bun run build
```

This produces a `ritual` executable in the project root.

Every network surface of a running Ritual offers its source: the public site's footer, the admin's navigation, and the MCP server's instructions all link to the repository at the exact version (see [License and Attribution](/attribution/#source-code)). A fork sets `RITUAL_SOURCE_URL` to its own repository when it builds, so the link leads to the modified source, as the AGPL asks:

```bash
RITUAL_SOURCE_URL=https://github.com/you/ritual bun run build
```

The value must be an `http(s)` URL. The links take the form `<url>/tree/<tag or commit>`, which GitHub, GitLab, Gitea, and Forgejo all serve. The Docker build takes it as a build argument (`--build-arg RITUAL_SOURCE_URL=…`), and `scripts/build-docker.sh` passes it through.

To regenerate only the bundled front-end assets and the generated modules the type check reads (`src/generated/`: licenses and baked locales), without the slower `--compile` step:

```bash
bun run build:assets
```

`bun run test`, `bun run verify`, and `test:e2e` use this lighter build. Only `test:it`, which exercises the binary, builds the full executable.

## Testing

This project uses `bun test`.

Tests never touch your real [card cache](/card-cache/). The test preload (`test/preload.ts`) and `playwright.config.ts` set `RITUAL_CACHE_DIR=cache`, which resolves against each workspace, so every temporary workspace a test creates keeps its own `cache/` folder, and spawned CLIs inherit the setting, but only when the spawn passes `env` (`runCli` does): `Bun.spawn` without `env` hands a child the environment Bun started with, missing what the preload set. A test of the location itself passes its own environment.

### Local check suite

`bun run test` runs the whole-repo checks to run before pushing (**type check, lint, and unit tests**) concurrently, with an assets-only build:

```bash
bun run test
```

Unit tests run with `--parallel` (one worker per core), the type check is Bun's native checker (`bun check`), and lint uses two workers (`--concurrency 2`; each worker loads the whole TypeScript project, so more workers cost a lot of memory) plus `--cache`, so repeat runs take a few seconds. It does not check formatting; use `bun run check-format` or `bun run verify` for that.

### Integration Tests

Run the integration tests, which build the binary and drive it, the servers, and the file system end to end:

```bash
bun run test:it
```

Like the unit tests, they run with `--parallel`: each test works in its own temporary workspace.

### Playwright Tests

The browser tests build the public site from a synthetic workspace, start it and the admin site, and drive both in Chromium. Install the browser once, then run them:

```bash
bunx playwright install chromium
bun run test:e2e
```

Both sites are built from source for the run, so they use Solid's development build, which prints a diagnostic (`[CODE] message`) to the browser console when code misuses the reactive system. Every spec imports `test` and `expect` from `test/e2e/helpers/test.ts` rather than from `@playwright/test` (lint enforces it); that module's fixture fails a test whose page printed a Solid diagnostic or threw an uncaught error. A spec that provokes an error on purpose opts out for that code with `test.use({ allowDiagnostics: ['PAGE_ERROR'] })`; that is the only way to allow a page error, which can never go on the allowlist below. `test/e2e/public-site/diagnostics-fixture.spec.ts` tests the fixture itself: it provokes a diagnostic and an error in a page, a popup and a second browser context, and checks all three were heard.

The suite also turns on Solid's attribution engine, which reports structural problems the plain dev build cannot see, such as an effect that copies one signal into another (`EFFECT_RELAY_TEAR`) or a list that rebuilds every row on a refetch (`UNSTABLE_LIST_IDENTITY`). `RITUAL_E2E_ATTRIBUTION=0` turns it off for a run (the variable takes `0`, `1`, `true` or `false`; anything else fails the run). Findings that depend on timing or machine load (`SILENT_HOLD`, `HOT_SCOPE_TIME` and the rest of `ADVISORY_CODES` in `test/e2e/helpers/solid-diagnostics.ts`) never fail a test; a report run lists them separately. To see the same findings by hand in `serve --build` or `admin`, set `globalThis.__ritualSolidAttribution__ = {}` before the app loads (from the console, then reload). Production bundles carry no attribution code.

Diagnostics that predate the fixture are listed per Playwright project in `test/e2e/solid-diagnostics-allowlist.json`, which only shrinks. To see what the suite prints today, and to drop the entries that no longer occur:

```bash
RITUAL_E2E_DIAGNOSTICS=report bun run test:e2e      # collect; fails nothing
bun run scripts/e2e-diagnostics.ts --top 20         # counts and the top locations per code
bun run scripts/e2e-diagnostics.ts --check          # fail on a stale entry, an unlisted code or any page error
bun run scripts/e2e-diagnostics.ts --write          # rewrite the allowlist to what was seen
```

After a partial run (`--project`), `--write` keeps the entries of the projects it did not see and `--check` fails, naming them.

The servers listen on ports 3456 (public site) and 8456 (admin). To run the suite in two checkouts at once (git worktrees, say), give each its own ports, and cap the workers if the machine is busy:

```bash
RITUAL_E2E_SITE_PORT=3466 RITUAL_E2E_ADMIN_PORT=8466 RITUAL_E2E_WORKERS=4 bun run test:e2e
```

## Project Structure

```
ritual/
├── index.ts            # CLI entry point
├── src/
│   ├── commands/       # One module per CLI command (registry.ts is the command table)
│   ├── cli/            # Shared CLI plumbing: options, output, prompts
│   ├── card/, list/    # Card-line grammar and the list files
│   ├── changes/        # Change events and the .changes.md changelog
│   ├── scryfall/, cache/, cache-server/, cache-feed/   # Card data and the card cache
│   ├── pricing/, cardkingdom/, buylist/                # Prices and selling
│   ├── importers/, export/, deck-sync/, collection-sync/
│   ├── site/, site-build/, admin/, editor/, ui/        # The public and admin sites
│   ├── mcp/, skills/   # Agent-facing surfaces
│   ├── migrate/, update/  # Workspace migrations and self-update
│   └── i18n/           # Message catalog and t()
├── test/               # unit/, integration/, e2e/ (Playwright)
├── demo/               # The live demo's workspace
├── docs-site/          # This documentation (Starlight)
├── locales/            # Translations of the message catalog
├── eslint-rules/       # The project's own lint rules
├── scripts/            # Build, dev, install, lint and release scripts
├── vendor/             # Patched third-party code
└── .github/workflows/  # CI, release, and the docs deploy
```

## Code Style

This project formats with `bun fmt`, Bun's Prettier-compatible formatter, which reads `.prettierrc` and `.prettierignore` (and skips everything in `.gitignore`). The type check is `bun check`; the `typescript` package stays installed only for ESLint and editors.

```bash
bun run format        # Format all files
bun run check-format  # Check formatting
```

For format-on-save, point your editor at `bun fmt` or at any Prettier-compatible formatter; both read the same `.prettierrc`.

The browser apps are written in Solid 2. Their conventions (where state lives, how data is read and changed, which effects are allowed) are in [`src/ui/README.md`](https://github.com/sloshy/ritual/blob/main/src/ui/README.md), and `eslint-plugin-solid`'s `v2` config checks the web sources as part of `bun run lint`. Violations that predate it are recorded in `eslint-suppressions.json` (ESLint's bulk suppressions), which only shrinks: after fixing some, run `bun run lint --prune-suppressions`, and never add entries with `--suppress-rule` or `--suppress-all`. An inline `eslint-disable` comment may not name a `solid/` rule either; a unit test checks. `scripts/shrink-guard.ts`, part of every pre-commit mode, fails when that file or the Playwright diagnostics allowlist grows.

## Pre-commit Hook

A [Husky](https://typicode.github.io/husky/) `pre-commit` hook runs `bun run precommit` before each commit:

```bash
bun run precommit     # Hook: lint/format STAGED files; build + typecheck + unit tests over the project
bun run verify        # Full: lint/format the ENTIRE repo (use before pushing / in CI)
```

Both commands, and `bun run test`, share one orchestrator (`scripts/precommit.ts`) that runs the checks concurrently. The assets-only build runs alongside the build-independent checks (lint, unit tests, staged-scoped format). Only the type check, which reads the build-generated modules, waits for the build.

One build-independent check is the **message-catalog validator** (`scripts/check-locales.ts`). It validates every file in `locales/` against the English catalog: placeholders, plural categories, length budgets. It runs in all three modes, so a broken translation cannot be committed. Run it alone while working on a locale:

```bash
bun run scripts/check-locales.ts --report
```

See [Localization → Contributing a locale](/localization/#contributing-a-locale).

How the three modes differ:

- `bun run precommit` and `bun run test` add `--cache` to lint for a fast local loop. `bun run verify` runs lint **cold**, because type-aware rules can return a stale pass for a file whose type dependencies changed but whose own contents did not.
- `bun run precommit` scopes **lint** and **format** to the staged files. The build, type check, and unit tests still run over the whole project. When no `.js`/`.ts`/`.tsx` files are staged, only the staged files' format check, the message-catalog check, and the untranslated-baseline guard run.
- `bun run verify` lints and formats the entire repository. Run it before pushing to catch drift in files a commit did not touch; CI runs it on every pull request.

> **Note:** the hook checks the working-tree version of staged files. If you stage only part of a file (`git add -p`), the unstaged remainder is included in lint/format. Run `bun run verify` for a whole-repo check.

## Repository Lints

`bun run lint:repo` runs the linters that cover what ESLint and `bun fmt` do not: [shellcheck](https://www.shellcheck.net/) over `scripts/*.sh`, [actionlint](https://github.com/rhysd/actionlint) over the workflows, [hadolint](https://github.com/hadolint/hadolint) over the `Dockerfile`, and [typos](https://github.com/crate-ci/typos) over everything. `scripts/tools.sh` downloads each one, at the version CI uses, into `.tools/` on first run (Linux and macOS). A word typos flags that is deliberate, such as a search prefix a test types, goes in `_typos.toml`.

## Demo Site

The [live demo](https://ritual.rpeters.dev/demo/) is built from `demo/`, a Ritual workspace committed to the repository: a few made-up decks, a trade binder collection, and a wanted list, using real cards. Everything in it was written by Ritual's own commands (`import`, `add-card`, `set-card`, `set-list-image`, `metadata`), so the card lines, `&N` ids, front matter, `.changes.md` histories and `.sha256` files are all in canonical form. Change it the same way, with `--base-dir demo`, rather than by hand.

To rebuild it locally from the repository root:

```bash
bun run index.ts --base-dir demo build-site --refresh auto
bun run index.ts --base-dir demo serve
```

The demo keeps its card cache in its own folder rather than your shared per-user cache: its `ritual.config.json` sets [`cacheDir`](/configuration/#cache-directory-cachedir) to `cache`. So the first build downloads the Scryfall card cache into `demo/cache/` (about 80 MB), which is the path the docs workflow caches and the screenshot and recording scripts reuse. `demo/.gitignore` keeps the cache and the built `demo/dist/` out of git.

The screenshots in these docs (the homepage, the Public Site and Admin Site pages) and in the README are of the demo. To retake them after a visible change to either site:

```bash
bun run scripts/docs-screenshots.ts                  # needs the demo's card cache
bun run scripts/docs-screenshots.ts --refresh auto   # downloads it first
bun run scripts/docs-screenshots.ts --only trade,admin   # just these shots (name prefixes)
```

The script copies `demo/` into a temporary directory (linking its card cache), builds and serves it there so the build's card-ID backfill never touches the committed files, and writes WebP images in the site's dark and light themes to `docs-site/src/assets/screenshots/`. The price-store and sell-mode shots come from a second copy with the Cardmarket and Card Kingdom stores enabled, built with `--sell-mode`, so they need Card Kingdom's feed in the cache too. The admin shots run `ritual admin` on loopback against a copy, with an account the script creates there. The script uses the Playwright Chromium the end-to-end tests use (`bunx playwright install chromium`). The site's 🎨 theme button needs a color emoji font on the machine taking the screenshots. A docs page shows a shot with the `Screenshot` component (`docs-site/src/components/Screenshot.astro`), which picks the image for the reader's theme.

The docs' link-preview image (`docs-site/public/og.png`) and Apple touch icon are drawn from the app icon and the home screenshot. Retake them with `bun run scripts/docs-og-image.ts` after either changes.

`demo/` is a user workspace like any other. When a change adds a [`ritual migrate`](/commands/migrate/) migration, apply it to the demo in the same change (`bun run index.ts --base-dir demo migrate`). `test/integration/demo-workspace.test.ts` checks a copy of `demo/` with `migrate --check`, `detect-changes --verify` and `cleanup --check`, and fails until the demo is current.

### Terminal Recordings

The terminal recordings on the Start Here and command pages are [asciinema](https://asciinema.org/) casts, played in the page by asciinema-player. To record them again after a change to what those commands print:

```bash
bun run build                                      # the recordings run ./ritual
bun run scripts/docs-recordings.ts                 # all of them; needs the demo's card cache
bun run scripts/docs-recordings.ts --only price    # just one
```

Each recording types its commands into a shell in a 100-column pseudo-terminal, in a temporary copy of `demo/` with the card cache linked into its `cache/` folder (or an empty folder, for `first-deck`, with the cache linked as the fixed home directory's shared per-user cache), so nothing is written to the committed files. The shell has a fixed home directory, no rc files and no update check, and the script fails if a cast mentions a local path, user or host name. The steps for each recording are listed at the top of the script. The casts and `recordings.json` (title, length and poster frame) go to `docs-site/src/assets/recordings/`, and `<Recording name="…" />` (`docs-site/src/components/Recording.astro`) embeds one in an `.mdx` page. The `scry` recording searches Scryfall, so it needs a network connection and its results follow Scryfall's.

`--gif` also renders `<name>.gif` beside each cast with [agg](https://github.com/asciinema/agg), for places that cannot run the player. The README shows `first-deck.gif`: after re-recording `first-deck`, run `bun run scripts/docs-recordings.ts --only first-deck --gif` to update it. Install agg with `cargo install --locked --git https://github.com/asciinema/agg` or from its releases page; the `agg` crate on crates.io is a different tool.

## Continuous Integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`:

| Job                 | What it runs                                                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verify              | `bun run verify`                                                                                                                                                                                                                          |
| Integration tests   | `bun run test:it`                                                                                                                                                                                                                         |
| Playwright          | `bun run test:e2e` in Chromium; the HTML report is uploaded when it fails                                                                                                                                                                 |
| Docs site           | The Starlight build, whose link validator fails on a broken internal link                                                                                                                                                                 |
| Repository lints    | `bun run lint:repo`                                                                                                                                                                                                                       |
| Docker image builds | `docker build` of the `Dockerfile`, without pushing, then its health check against a running `cache server` and a one-shot command                                                                                                        |
| Binaries            | All six release binaries, cross-compiled on Linux and packed into their archives, then each archive unpacked and each binary started on its own OS and architecture (`scripts/smoke-binary.sh`); and the release SBOM (`scripts/sbom.sh`) |

## Docs Deploy

`.github/workflows/deploy-docs.yml` publishes the docs site and the [demo](#demo-site): it builds Ritual, then the demo into `docs-site/dist/demo/` after the Starlight build, and publishes both together. The card cache is kept between runs with `actions/cache`, keyed by day: the first build each day downloads fresh card data, and later builds that day reuse it.

Both are built from the **latest stable release**, not from `main`, so they describe the Ritual people install. A docs change merged to `main` goes live with the next release. The deploy runs:

- after each release: the release workflow starts it once the release is published;
- every Monday, so the demo's prices stay current;
- by hand from the Actions page ("Deploy Docs to GitHub Pages", **Run workflow**), which can also deploy a tag or branch you name, for example to fix a docs mistake between releases.

A prerelease never deploys on its own: a scheduled or post-release run always deploys GitHub's latest stable release, and fails if it cannot resolve one. The pull-request CI still builds the docs and checks their links on every change.

## Releasing

A release is published by pushing its tag; `.github/workflows/release.yml` does the rest.

1. Pick the version from the `Unreleased` notes in `CHANGELOG.md`, following [semantic versioning](https://semver.org/): a major (`X+1.0.0`) if any entry is under `### Breaking` (a change to a command, flag or option, exit code, `--output json|ndjson` key, MCP tool or schema, admin API route, export column or theme variable; experimental and beta features excepted), else a minor (`X.Y+1.0`) if anything was added, else a patch.
2. In one commit, set `version` in `package.json` to the new version and move the `Unreleased` notes in `CHANGELOG.md` under a `## [X.Y.Z] - <date>` heading, leaving an empty `## [Unreleased]` above it.
3. Tag that commit `vX.Y.Z` (`vX.Y.Z-rc1` and the like for a prerelease) and push the tag.

The workflow refuses a tag that disagrees with `package.json`, and a stable release without a `CHANGELOG.md` section (a prerelease without one gets GitHub's generated notes). It then runs the CI gates and `.github/workflows/build-binaries.yml`, which builds the six binaries with the tag's version, packs each into its compressed archive (`scripts/archive-binary.sh`: `<asset>.tar.gz` holding `ritual`, or `<asset>.zip` holding `ritual.exe` for Windows), smoke-tests each binary on its own OS after unpacking its archive there, and writes the CycloneDX SBOM (`scripts/sbom.sh`, which runs the [syft](https://github.com/anchore/syft) that `scripts/tools.sh` pins over `bun.lock`). The release job then records a provenance attestation for every archive and the SBOM, and an SBOM attestation binding `ritual-sbom.cdx.json` to every archive, and attaches them, each archive with its `.sha256` (of the archive as published), to a **draft** release. Only once everything is attached is the release published, so the installers and `ritual self-update` never see a release without its archives. Once it is published, the workflow starts the [docs deploy](#docs-deploy).

The Docker image is pushed last. Each architecture builds natively on a runner of its own (`ubuntu-latest` for `linux/amd64`, `ubuntu-24.04-arm` for `linux/arm64`; no QEMU) and is pushed by digest with an SBOM and full build provenance attached; a final job joins the two digests into one multi-arch image with `docker buildx imagetools create` and tags it: the version, plus `X.Y` and `X` for a stable release, and `latest` only for a stable release. The image compiles Ritual inside its own builder stage rather than copying a release binary in, because the release binaries link against glibc and the image is musl-based. The builder is Debian (`oven/bun:<version>-slim`), not Alpine: building the browser apps runs Solid's native JSX compiler, which publishes no musl binary, so the builder cross-compiles the binary for musl (`--target=bun-linux-<arch>-musl`, the arch taken from the image's `TARGETARCH`), and the runtime stage stays Alpine.

A release publishes only the archives, never the bare binaries; `self-update`, both install scripts and the generated deploy workflow download the archive and refuse a release without one (anything before 0.1.0-rc4).

To make the SBOM locally (Linux or macOS, where `scripts/tools.sh` fetches syft into `.tools/`; needs `jq`): `bun install --frozen-lockfile && bash scripts/sbom.sh ritual-sbom.cdx.json`.

A release you drafted for the tag beforehand, for example to write its notes by hand, is filled in and published as it stands. A failed run is re-run from the Actions page.
