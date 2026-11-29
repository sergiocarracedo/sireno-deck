# Releasing

Sireno Deck uses [release-please](https://github.com/googleapis/release-please) to
bump versions in a release PR, then GitHub Actions + npm
Trusted Publishing ship each changed package to npm.

## Packages

Six packages live under the [`@sirenodeck`](https://www.npmjs.com/org/sirenodeck)
organization. Each one tracks its own version and ships independently. A
manual Release Please run can combine selected packages into one release PR.

| Package                           | Path                            | Builds before publish? |
| --------------------------------- | ------------------------------- | ---------------------- |
| `@sirenodeck/sirenodeck`          | `packages/cli`                  | Yes (tsdown)           |
| `@sirenodeck/addon-app-shortcuts` | `packages/addons/app-shortcuts` | Yes                    |
| `@sirenodeck/addon-pomodoro`      | `packages/addons/pomodoro`      | Yes                    |
| `@sirenodeck/addon-calendar`      | `packages/addons/calendar`      | Yes                    |
| `@sirenodeck/theme-neon-grids`    | `packages/themes/neon-grids`    | No                     |
| `@sirenodeck/theme-riptide`       | `packages/themes/riptide`       | No                     |

Private (not published): `sirenodeck-workspace` (root), `sirenodeck-web`,
`@sirenodeck/docs`.

`packages/themes/folio` is a source-only third-party theme shown on the website.
It is **not published** or configured for automated release; use a local path to
try it. Do not publish it through this workflow until npm Trusted Publishing
and release configuration have been set up separately.

### `@sirenodeck/sirenodeck` build & runtime

The CLI is bundled via `tsdown` into an ESM entry at `dist/main.mjs` and any
lazy-loaded chunks under `dist/`. The full `dist/` directory must be included
in release archives because the entry imports generated chunks at runtime. The
`bin/sirenodeck.js` wrapper spawns the entry with `process.execPath`. Native
deps (`sharp`, `@elgato-stream-deck/node`, `dbus-next`, `usocket`,
`@julusian/jpeg-turbo`) are kept external — they ship prebuilt
`.node` binaries that a JS bundle cannot embed.

Real-mode rendering (Playwright headless screenshots of the frontend SPA)
expects a pre-built `frontend/dist/`. The vite frontend build emits an empty
stub due to a pre-existing config issue (`assetsInclude: ["**/*.html"]` in
`frontend/vite.config.ts`). To enable real mode on a published install:

```sh
# After npm install -g @sirenodeck/sirenodeck
git clone https://github.com/sergiocarracedo/sireno-deck.git
cd sireno-deck/packages/cli
pnpm install
pnpm run build:frontend build:emulator   # vite build, fixed-config TBD
# Then point the daemon at the local clone, or run from source.
```

Emulator-mode and the daemon CLI commands (`start`, `stop`, `status`, `logs`)
work without the frontend bundle.

## Flow

```
push to main
  ├─ CI                lint · format · typecheck · test
  └─ website           deploys to GitHub Pages for relevant changes

push to main / manually run release-please
  └─ release-please    opens one release PR for packages with releasable changes
merge release PR       manually, after reviewing the version bumps/changelog
  ├─ tag pushed        e.g. @sirenodeck/sirenodeck-0.1.0-alpha.0
  └─ release           publishes each tagged package independently
                        ├─ publish-npm    npm publish --provenance --access public
                        └─ website        redeploys after a successful release
```

`main` is the staging branch. It is safe to push there without publishing a new
package version. The website still deploys from every relevant `main` push.

The website itself is private and has no npm version. Packages with no
releasable changes are omitted from the combined release PR.

## One-time setup (npm Trusted Publishing)

For each of the six packages listed above, the npm Trusted Publisher must be
configured once at <https://www.npmjs.com/>:

1. Open the package page (under the `@sirenodeck` org).
2. **Settings → Publishing access → Trusted Publishers → Add a trusted publisher.**
3. Provider: **GitHub Actions**.
4. Repository: `sergiocarracedo/sireno-deck`.
5. Workflow filename: `release.yml`.
6. Allow direct `npm publish` (new trusted-publisher configurations may default
   to staged publishing only).

The calendar package exists on npm, but its Trusted Publisher configuration
must be verified before relying on automated publication.

The Calendar release also requires the repository Actions secret
`SIRENO_GOOGLE_CLIENT_SECRET` containing the shared Google OAuth desktop client
secret. The release build embeds this public-client credential in the addon;
it must not contain user refresh tokens or other private user credentials. The
publish workflow refuses to build the Calendar package if the secret is missing
or the client-secret placeholder is not replaced.

This enables `npm publish --provenance` via OIDC — no `NPM_TOKEN` secret to
manage or leak. The publish job runs directly in `release.yml`: npm Trusted
Publishing does not accept a reusable workflow (`workflow_call`) as the
publisher identity. If a package is missing this configuration, npm rejects
the publish with an OIDC permission error.

## Daily workflow

Merge PRs with [Conventional Commit](https://www.conventionalcommits.org/)
titles. CI and the website deployment run from `main`; npm publishing only
happens after a manually requested release PR is merged.

If a release PR is sitting open with `0 packages changed`, your commits since
the last tag don't include any changes that release-please recognizes (no
`feat`, `fix`, `perf`, or `revert` after a 0.x bump). Use `chore` and `docs`
freely — they don't trigger bumps but still appear in the changelog.

## Creating a release

1. Merge the intended changes to `main`; release-please also supports a manual
   run from **Actions → release-please**.
2. Review the generated release PR and merge it manually.
3. The resulting package tags trigger npm publishing automatically.

Grouped release PRs use the literal title `chore: release`; package versions
are recorded per component in the release PR body. The group title pattern
must still contain a `${component}` placeholder: Release Please turns the
pattern into a regular expression and only parses a merged release title when
that expression has a named capture group. A pattern with no placeholder
renders the same title but cannot be read back, so the release is never
tagged and the merged release PR blocks every later one. One-time `release-as`
overrides should be removed after the target versions are recorded in the
manifest.

Do not edit package versions manually. The release PR owns version bumps,
changelogs, and the manifest update.

## Homebrew tap

CLI releases build and attach the packed CLI tarball to the GitHub Release, then
update `sergiocarracedo/homebrew-tap` with a formula sourced from that asset.
The Homebrew update runs independently of npm publishing. Configure a
fine-grained `HOMEBREW_TAP_TOKEN` secret with Contents write access to that
repository. Homebrew still uses npm to install the CLI's runtime dependencies.
Users install it with:

```sh
brew install sergiocarracedo/tap/sirenodeck
```

## Adding a new package

1. Create the package under the matching `packages/*` directory with a
   `package.json` whose `name` starts with `@sirenodeck/`.
2. Add the entry to [`release-please-config.json`](release-please-config.json).
3. Add the matching entry to [`release-please-manifest.json`](release-please-manifest.json)
   at the current version (often `0.1.0`).
4. Add the tag pattern to [`.github/workflows/release.yml`](.github/workflows/release.yml)
   (`detect` job) so the right package path and `needs-build` flag are picked.
5. Claim the npm name under `@sirenodeck` and configure the Trusted Publisher.
