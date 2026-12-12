# Appendix B: The theme package

Status: draft for discussion · Date: 2026-12-12 · Part of [Theme packages](README.md)

This appendix proposes what a theme is as a file: what it holds, what it may never hold, how iHub checks it, and where it lives once installed. It builds on the token layer and the IntraFind look of iHub 6 (`docs/design-tokens.md`).

## 1. A theme is a look plus a brand, never a configuration

Today iHub knows two looks, and both are code: Classic (`client/src/styles/tokens.css`) and IntraFind (`client/src/styles/looks/intrafind.css`). A customer changes a look through seven colours in `ui.json` `theme.*`, CSS variables, an imported iFinder theme or free custom CSS.

A theme package adds a third kind of look: one defined as **data**, on top of a shipped base look. It carries two parts:

| Part | Holds | Example |
| --- | --- | --- |
| **Look** | Token values for light and dark mode, on top of a base look (`intrafind` or `classic`) | Primary `#00558c`, surface greys, radius 8 px, font Source Sans 3 |
| **Brand** | Product name per language, logos, favicon, app icons, sign-in page image, PWA name | "Acme Copilot", "Acme KI-Assistent", logo light and dark |

What a theme never holds, because it belongs to the installation and not to the brand:

- secrets, API keys, sign-in and provider settings;
- apps, models, prompts, groups, start-page app lists, header and footer **links**;
- legal pages (privacy, terms, imprint), the disclaimer and the AI notice text;
- free custom CSS and JavaScript (see [§6](#6-custom-css-the-escape-hatch-stays-local));
- anything a customer typed for their users (start-page greeting, FAQ).

This line is the main design decision of the concept. It makes a theme safe to share between customers and safe to install from a marketplace, and it lets a theme update without overwriting an admin's work.

## 2. Files

A package is a zip with the extension `.ihubtheme`, at most 10 MB, at most 64 files.

```
acme-copilot.ihubtheme
├── theme.json                 manifest (required)
├── tokens.json                look: token values, DTCG format (required)
├── brand.json                 brand: names, asset roles, PWA (optional)
├── locales/
│   ├── en.json                text overrides, product.* and brand.* keys only (optional)
│   └── de.json
├── assets/
│   ├── wordmark-light.svg     horizontal logo on light surfaces (header, sign-in)
│   ├── wordmark-dark.svg      horizontal logo on dark surfaces (required with a wordmark)
│   ├── mark-light.svg         square mark: rail, phone header, small spaces
│   ├── mark-dark.svg
│   ├── favicon.svg            + favicon-32.png fallback
│   ├── app-icon-180.png       apple-touch
│   ├── app-icon-192.png       PWA, Outlook add-in, extension
│   ├── app-icon-512.png
│   ├── app-icon-maskable.png  PWA maskable
│   └── sign-in.webp           optional sign-in page image
├── previews/
│   ├── light.webp             card image in the marketplace and the theme list
│   └── dark.webp
└── LICENSE.txt                licence of the logos, images and fonts
```

### `theme.json`

```json
{
  "schema": "ihub-theme/1",
  "id": "acme-copilot",
  "version": "1.2.0",
  "name": { "en": "Acme Copilot", "de": "Acme Copilot" },
  "description": { "en": "Acme corporate design for iHub." },
  "author": "Acme Design Team",
  "license": "LicenseRef-Acme-Brand",
  "baseLook": "intrafind",
  "compatibility": { "ihub": ">=6.2.0" },
  "modes": ["light", "dark"],
  "languages": ["en", "de"]
}
```

`id` is lowercase kebab-case and equals the catalog name in a marketplace, as for every marketplace item. `compatibility.ihub` uses the range syntax the marketplace already reads.

### `tokens.json`

Design Tokens Community Group (DTCG) format, so a designer exports it from Figma (Tokens Studio, Figma variables export) or writes it by hand. Only **semantic roles** are allowed, named as in `docs/design-tokens.md` without the `--if-` prefix. Raw Tailwind ramps (`indigo-500`) and component internals are not.

```json
{
  "$schema": "https://ihub.intrafind.com/schemas/theme-tokens-1.json",
  "light": {
    "primary":       { "$type": "color", "$value": "#00558c" },
    "primary-hover": { "$type": "color", "$value": "#004470" },
    "bg":            { "$type": "color", "$value": "#ffffff" },
    "surface":       { "$type": "color", "$value": "#f5f7f9" },
    "fg":            { "$type": "color", "$value": "#1d2833" }
  },
  "dark": {
    "primary":       { "$type": "color", "$value": "#4aa3df" }
  },
  "shared": {
    "font-sans":      { "$type": "fontFamily", "$value": ["Lato", "sans-serif"] },
    "radius-control": { "$type": "dimension", "$value": "6px" },
    "radius-card":    { "$type": "dimension", "$value": "12px" }
  }
}
```

Three tiers, so a theme can be small:

1. **Seed** (minimum): `primary` only. Everything else comes from the base look; the ramp, tints, hover colours and readable text colours are derived as today (`buildPrimaryRamp`, `buildThemeVariables`).
2. **Brand** (typical): the public set of about 25 roles per mode (primary, secondary, page, surface, text, muted text, border, link, focus, status colours), font and radii. The other tokens derive from these; several are near-duplicates today (IntraFind light sets `fg`, `fg-item`, `fg-secondary` and `fg-secondary-strong` to the same `#3e444c`).
3. **Full**: every semantic role of the token table, light and dark.

A role the theme leaves out keeps the base look's value. A dark value left out is derived from the light primary, as the iFinder import does today.

### `brand.json`

```json
{
  "productName": {
    "short":    { "en": "Acme", "de": "Acme" },
    "additive": { "en": "Copilot", "de": "Copilot" },
    "tagline":  { "en": "for Acme employees", "de": "für Acme-Mitarbeitende" }
  },
  "assets": {
    "wordmarkLight": "assets/wordmark-light.svg",
    "wordmarkDark": "assets/wordmark-dark.svg",
    "markLight": "assets/mark-light.svg",
    "markDark": "assets/mark-dark.svg",
    "favicon": "assets/favicon.svg",
    "appIcon192": "assets/app-icon-192.png",
    "appIcon512": "assets/app-icon-512.png",
    "signIn": "assets/sign-in.webp"
  },
  "palettes": {
    "appTiles": ["#00558c", "#2e7d6b", "#8a5a00", "#6b4c9a"],
    "diagrams": ["#00558c", "#4aa3df", "#2e7d6b", "#c0390c"]
  },
  "logoAlt": { "en": "Acme Copilot", "de": "Acme Copilot" },
  "pwa": { "themeColor": "primary" },
  "poweredBy": true
}
```

`productName` writes the `product.nameShort`, `product.nameAdditive` and `product.tagline` keys, which 270 texts of `shared/i18n/en.json` already read through `$t(product.…)`. `poweredBy` is discussed in [README, decision D3](README.md#decisions-to-take).

The header, the sign-in page and the rail choose between the wordmark and the mark by the space they have; today's single square logo slot (`Layout.jsx:285`, 24 × 24 px) becomes two slots. A wordmark without a dark variant is refused, because the sidebar and header turn dark in dark mode. `palettes` feed app tiles that keep their default colour and Mermaid's `themeVariables` (phase 2); an app colour an admin set stays.

### `locales/{lang}.json`

The same deep-merge format as `contents/locales/{lang}.json`, restricted to an allowlist of key namespaces: `product.*`, `brand.*` and a short list of texts that name the product. A theme cannot rewrite the UI. A language that iHub does not ship (only `en` and `de` today) is reported and ignored.

## 3. Checks on import

The checks run on the server for every source (file, marketplace, API), and the admin sees each result before anything is written. They extend the existing validators instead of adding new ones.

| Check | Rule | Builds on |
| --- | --- | --- |
| Archive | zip only, no paths outside the root, no links, no `__MACOSX`, size and count limits, every file listed in §2 or refused | `server/routes/admin/backup.js` import |
| Manifest | Zod schema, `schema: "ihub-theme/1"`, id and version format, compatibility range | marketplace `versionPolicy.js` |
| Tokens | known roles only, values through `validateImportedTokens()` (no `url(`, `;`, braces, `expression`), colours measurable | `shared/theme/ifinderTokens.js` |
| Contrast | `guardContrast()` for light **and** dark; a failing role is refused, not silently dropped: a report card per pair with both swatches, the ratio, the minimum and a suggested passing colour. Warnings (not blocking): primary hue close to danger red, links not distinguishable from body text (WCAG 1.4.1) | `GUARDED_PAIRS`, `LOOK_CONTRAST_PAIRS` |
| Fonts | font names from the allowlist (`Lato`, `Inter`, `Arial`, `Helvetica`, generics) until font files are allowed (README, decision D5) | `ifinderTokens.js` |
| SVG | sanitised: no `<script>`, `<foreignObject>`, event attributes, external references or `<use href>` to other files; re-serialised | new |
| Raster | PNG, WebP, ICO; decoded and size-checked; 192 and 512 px icons square | new |
| Locales | allowlisted keys only; `$t(` references must resolve; no HTML | `contents/locales` merge |
| Licence | `LICENSE.txt` present when the package has assets | new |

## 4. Where an installed theme lives

```
contents/themes/acme-copilot/          the package, unpacked and checked
contents/config/ui.json
  "theme": {
    "active": "acme-copilot",           which theme is on
    "look": "intrafind",                kept for installs without a theme
    "primaryColor": "...",              the admin's own changes, as today
    "imported": { ... },                the iFinder import, as today
    "cssVariables": { ... }
  }
contents/config/installations.json      when installed from a marketplace
```

The package stays as it came. The admin's own changes stay where they are today, in `ui.json` `theme.*`. iHub layers them at runtime instead of copying the theme into `ui.json`:

```
base look (intrafind.css)
  → active theme (contents/themes/<id>/tokens.json)
    → admin colours (ui.json theme.*)          admin wins over the theme
      → imported iFinder theme (theme.imported)
        → host theme (iFinder frame, live)
          → CSS variables (theme.cssVariables)
            → custom CSS (customStyles.css)
```

This is what lets a theme update without a merge: a new version replaces `contents/themes/<id>/`, and the admin's colours stay on top. The admin page shows, per role, which layer the value comes from ("from theme Acme Copilot", "changed here", "from iFinder").

The brand part works the same way. The logo fields in `ui.json` `header.logo.url` and the favicon and PWA icons default to the theme's assets when empty. An admin who set their own logo keeps it.

## 5. Export

**Export theme** writes the current look and brand as a package, whatever made them: an active theme, the admin's colours, an imported iFinder theme, uploaded logos, the product name overrides. The admin chooses a name, id and version. iHub resolves every layer except the host theme (live, not stored) and custom CSS (local), and says so in the dialog.

Export is the authoring path for v1: a designer or consultant builds the brand in a test installation's admin, exports it, and imports it in production or in the next customer's installation.

## 6. Custom CSS: the escape hatch stays local

Free CSS can hide the AI notice, restyle the disclaimer away or load remote resources. It also breaks with every release that renames a class. A package therefore does not carry it. An installation can still have `customStyles.css`; the export dialog says that it was left out.

If the panel decides otherwise (README, decision D4), the only acceptable form is an `unsafe.css` file that the import shows in full, that a marketplace refuses, and that needs a second confirmation.

## 7. API sketch

Following `docs/api-guidelines.md` (plural nouns, `_action` segments, problem+json errors, `{ items, nextCursor }`):

| Method and path | Does |
| --- | --- |
| `GET /api/admin/themes` | List installed themes: id, name, version, source (file, marketplace, built-in), active |
| `POST /api/admin/themes/_validate` | Check an uploaded package; returns the report of §3 and a preview token, writes nothing |
| `POST /api/admin/themes` | Install a checked package; `201` + `Location` |
| `GET /api/admin/themes/{id}` | Manifest, tokens, brand, report |
| `POST /api/admin/themes/{id}/_activate` | Make it the active theme (audit entry) |
| `DELETE /api/admin/themes/{id}` | Remove a theme that is not active; `204` |
| `POST /api/admin/themes/_export` | Build a package from the current state; returns the zip |
| `GET /api/themes/{id}/assets/{file}` | Serve a theme asset with `nosniff`, a sandbox CSP for SVG, and a long cache |

Marketplace: a new catalog item type `theme` in `ContentInstaller.js` `CONTENT_CONFIG`, directory-based like `skill` and `integration`, validated by the checks of §3. Install, Update, Uninstall and Detach work as for other items.

## 8. Telemetry

Following `docs/observability-guidelines.md`: one counter `ihub.theme.operations` with `operation` (`validate`, `install`, `activate`, `export`, `remove`), `source` (`file`, `marketplace`) and `outcome` (`success`, `refused`, `error`), and `refusal.reason` from a closed set (`archive`, `schema`, `contrast`, `svg`, `licence`, `compatibility`). Never the theme id, name or file names, because a customer's brand name identifies the customer. Every install, activation and removal also writes an audit entry with the theme id.
