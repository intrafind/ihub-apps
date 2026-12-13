---
description: "How versioned migrations update configuration files on server start."
audience: developer
type: reference
---

# Configuration Migrations

iHub Apps uses a versioned migration system (similar to Flyway) to evolve configuration files across releases. Migrations run automatically on server startup before `configCache` initializes.

## When to Write a Migration

Create a migration whenever you:

- Add new required or default fields to existing config files (e.g., a new section in `platform.json`)
- Rename or restructure fields in JSON config files
- Add default entries to `providers.json`, `groups.json`, `integrations.json`, etc.
- Remove or move configuration keys that existing installations may still have in the old format

**Every migration also changes `server/defaults` the same way.** A fresh install runs no migration (see [Fresh installs](#fresh-installs)), so a change that only the migration makes never reaches a new installation. `server/tests/migrations-defaults-current.test.js` seeds a contents directory from `server/defaults`, runs all migrations on it and fails, naming the file, when any of them changes something.

**Do NOT** create migrations for:

- Adding brand-new config files (handled by `performInitialSetup` copying from `server/defaults/`)
- Client-side changes or code-only changes with no config schema impact
- A change to what the installations of one integration definition store (an install field renamed, an action renamed or removed, a value that needs a default): the definition ships a **definition migration** for that, run per installation with a backup when the definition changes (an iHub release that updates a built-in definition, a marketplace update). See [Integrations → Migrations](integrations.md#migrations).

### What stays numbered

Numbered migrations stay for everything that is not an installation's own data: `platform.json`, apps, groups, models, providers, and also changes that span integrations, such as creating installations from an older config file, moving a setting from `platform.json` into an installation, or grants on the groups. When a release changes both, the numbered migration runs first (at startup, before anything loads), the definition migrations of the built-in definitions right after it, still before the workers start.

## How to Create a Migration

1. Find the next available version by checking `server/migrations/V*.js`.
2. Create `server/migrations/V{NNN}__{short_description}.js` (zero-padded to 3 digits, underscores in description):

```javascript
// server/migrations/V003__add_feature_flag.js
export const version = '003';
export const description = 'add_feature_flag';

// Optional: return false to skip (e.g., if the target file doesn't exist)
export async function precondition(ctx) {
  return await ctx.fileExists('config/platform.json');
}

export async function up(ctx) {
  const platform = await ctx.readJson('config/platform.json');

  // setDefault never overwrites values already set by the admin
  ctx.setDefault(platform, 'features.myNewFlag', false);

  await ctx.writeJson('config/platform.json', platform);
  ctx.log('Added features.myNewFlag default');
}
```

## Migration Context API (`ctx`)

| Method | Description |
| --- | --- |
| `ctx.readJson(path)` | Read JSON from `contents/{path}` |
| `ctx.writeJson(path, data)` | Atomically write JSON to `contents/{path}` |
| `ctx.fileExists(path)` | Check if `contents/{path}` exists |
| `ctx.readDefaultJson(path)` | Read JSON from `server/defaults/{path}` |
| `ctx.listFiles(dir, pattern)` | List files in `contents/{dir}` |
| `ctx.deleteFile(path)` | Delete `contents/{path}` |
| `ctx.moveFile(from, to)` | Move file within `contents/` |
| `ctx.setDefault(obj, dotPath, value)` | Set value only if path is missing |
| `ctx.removeKey(obj, dotPath)` | Remove key at dot-path |
| `ctx.renameKey(obj, oldPath, newPath)` | Move key from old to new path |
| `ctx.mergeDefaults(existing, defaults)` | Deep merge; existing values always win |
| `ctx.addIfMissing(array, item, idField)` | Push item if no match on `idField` |
| `ctx.removeById(array, id, idField)` | Remove first item matching `id` |
| `ctx.transformWhere(array, pred, fn)` | Apply `fn` to items matching `pred` |
| `ctx.log(msg)` / `ctx.warn(msg)` | Structured logging with version prefix |

## Fresh installs

A fresh install runs no migration. `server/defaults` is kept in the state every migration leaves it in (`server/tests/migrations-defaults-current.test.js`), so the runner records each migration as applied (`"freshInstall": true` on its history row) and writes the history once.

- **What counts as fresh**: `performInitialSetup()` found `contents/` missing, or holding nothing but empty directories (the Docker volumes for `data/` and `uploads/` on a new installation) and `lost+found`. Startup passes this to the runner (`createdFromDefaults`, `server/startup/bootstrap.js`); a backup import never does, so imported files are always migrated.
- **Not fresh**: a `contents/` that already held files, such as apps copied over from an older installation or a data volume with documents in it. Its migrations run as before, starting above the baseline.
- **Environment variables**: some migrations turned variables into configuration on a fresh install (the provider API keys → setup done, `IHUB_PLATFORM__I_FINDER__*` / `__I_ASSISTANT__*`, `AZURE_*`, `BRAVE_SEARCH_API_KEY`, `STAAN_API_KEY`, `MCP_SERVER_URL`). A new installation gets the same from `server/utils/firstStartEnvironment.js`, which runs once, right after the seeding. **A new migration that reads the environment must add the same to that module**, writing the current shape of the configuration.

## The IntraFind look migration (V276)

`server/migrations/V276__intrafind_look.js` ships with "iHub 6", the release that makes the IntraFind look the standard. It reads `config/ui.json`, calls `migrateUiToIntrafindLook(ui)` from `server/migrations/support/intrafindLookMigration.js`, logs one line per action, and writes the result only when an action changed something (not for `kept-custom` or `skipped-header-colour` alone). `server/defaults/config/ui.json` holds the result of the same function on the 5.x defaults: its stock theme values are gone, so `theme` is empty and a new install starts in the IntraFind look. Tests: `server/tests/migration-v276.test.js` (the migration) and `server/tests/intrafind-look-migration.test.js` (each rule).

What the function does with a `ui.json`:

| The install has… | Result |
| --- | --- |
| Stock theme values (`theme.*`, `theme.darkMode.*`) | Removed, so the look supplies its own |
| Theme colours an admin changed | Kept |
| A changed `header.defaultColor` | Copied into `theme.primaryColor` (not when the install stays on Classic, where it only ever coloured the header), if that is still stock and the colour is a plain colour (hex, `rgb()`, `hsl()` or a name; anything else is skipped). The stock primary `#4f46e5` goes to `theme.cssVariables.ih-primary` instead, because as `primaryColor` it would mean "not customised" |
| `customStyles.css` with more than white space and `/* … */` comments, and no `theme.look` | Kept; `theme.look` becomes `classic` and `theme.lookSetBy` becomes `migration`, so **Theme & styles** explains why. Picking a look there removes the marker |
| Nothing of the above | `theme.look` stays unset, which means IntraFind |

It is idempotent and does not change its input. A look an admin chose (`classic`, or `intrafind` on a nightly or demo install) is kept, also with custom CSS. The migration reads the stored `ui.json` only: custom CSS set through `IHUB_UI__CUSTOM_STYLES__CSS` is not seen, so such an install gets IntraFind.

## Baseline (squashed migrations)

Migrations up to the **baseline** have been deleted from the repository: the baseline is **V030**, the last migration of release **5.3.0**. `V031` and everything above stays, numbered as it was shipped. The runner (`server/migrations/runner.js`, `BASELINE_VERSION` / `BASELINE_RELEASE`) treats the baseline like this:

- **Fresh install** (`contents/` created from `server/defaults` by this start): recorded at V030 (a `baseline` row in the history) and every migration above it recorded as applied without running; see [Fresh installs](#fresh-installs). A `contents/` without a `platform.json` that already held other files gets the `baseline` row, and the migrations above V030 then run like on any other install.
- **Existing install at or above V030** (highest `success` or `skipped` row in the history): starts normally. History rows of removed versions, with their old checksums, are only history: they are never checksum-validated and never reported as "no longer on disk", even with `checksumValidation: strict`. A gap in numbers below the baseline is fine for `scripts/check-migration-versions.js`.
- **Existing install below V030**, or a `contents/` with a configuration but no migration history (it predates the migration system): the server logs an error and exits with code 1. The message tells the admin to upgrade to release 5.3.x first, start it once, and then upgrade to the current release. Nothing is migrated or written.

Supported upgrade path: from release 5.3.0 or newer straight to the latest release.

### Raising the baseline later

1. Pick the release R that is old enough that no supported install is below it. Its highest migration is the last `V*` file in `server/migrations/` at the tag of R (list it with `ls-tree --name-only vR:server/migrations` of the repository); that number is the new baseline.
2. Change `BASELINE_VERSION` and `BASELINE_RELEASE` in `server/migrations/runner.js`.
3. Delete the migration files up to the baseline and their `server/tests/migration-v<NNN>.test.js` files. Keep files that something else imports. `server/migrations/support/legacyRuntimeImport.js` stays: V219 imports it.
4. Keep the `RENAMED_MIGRATIONS` rows whose new version is above the baseline (they stop an install that ran a branch from re-applying the renumbered migration). Drop the rows whose new version is at or below it.
5. Check that migrations above the baseline do not read a `server/defaults` file that only a removed migration used to create, update the text above, and add a release note for the new minimum release.

## Rules

- **Never modify an applied migration** — checksums are tracked; mismatches trigger warnings or halt startup.
- Migrations are **forward-only**. To undo a change, create a new higher-versioned migration.
- History is stored at `contents/.migration-history.json`. Each entry records status, checksum, and timing.
- New migrations start at the next available number above the highest one in `server/migrations/`. The numbers up to the baseline (below) are gone from the repository and are never reused.
- **Version collisions are caught in CI.** Two branches opened from the same `main` both pick "highest + 1". The `Migration Version Check` workflow compares each PR's new migrations against the _current_ base branch and fails on a reused version, a version below the base's highest one, or an `export const version` that differs from the file name. When migrations land on `main`/`develop`, it re-runs the check on every open PR that adds migrations, so the second PR turns red as soon as the first merges. Fix by merging the base branch and renumbering to the next free version the check reports. Run it locally with `node scripts/check-migration-versions.js --base origin/main`.
