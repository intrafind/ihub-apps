# Appendix B: The theme package

Status: draft for discussion · Date: 2026-12-13 · Part of [Theme packages](README.md)

This appendix proposes what a theme is as a file: what it holds, what it may never hold, how iHub checks it, and where it lives once installed. It builds on the token layer and the IntraFind look of iHub 6 (`docs/design-tokens.md`). The format is written for the IntraFind suite, not for iHub alone: iHub reads it first, iFinder later, from the same file.

## 1. A theme is a look plus a brand, never a configuration

Today iHub knows two looks, and both are code: Classic (`client/src/styles/tokens.css`) and IntraFind (`client/src/styles/looks/intrafind.css`). A customer changes a look through seven colours in `ui.json` `theme.*`, CSS variables, an imported iFinder theme or custom CSS (`ui.json` `customStyles.css`).

A theme package adds a third kind of look: one defined as **data**, on top of a shipped base look. It carries three parts:

| Part | Holds | Example |
| --- | --- | --- |
| **Look** | Token values for light and dark mode, on top of a base look (`intrafind` or `classic`) | Primary `#00558c`, surface greys, radius 8 px, font Source Sans 3 |
| **Brand** | Product names per language, logos, favicon, app icons, sign-in page image, PWA name | "Acme Copilot", "Acme KI-Assistent", logo light and dark |
| **Custom CSS** | One stylesheet per product, for what tokens cannot express | A different header height, a pattern behind the sign-in card |

What a theme never holds, because it belongs to the installation and not to the brand:

- secrets, API keys, sign-in and provider settings;
- apps, models, prompts, groups, start-page app lists, header and footer **links**;
- legal pages (privacy, terms, imprint), the disclaimer and the AI notice text;
- JavaScript, Handlebars templates or any other code;
- anything a customer typed for their users (start-page greeting, FAQ).

This line is the main design decision of the concept. It makes a theme safe to share between customers and safe to install from a marketplace, and it lets a theme update without overwriting an admin's work. Custom CSS is part of the theme, under the rules of [§6](#6-custom-css).

## 2. Files

A package is a zip with the extension **`.itheme`**, at most 10 MB, at most 128 files. Its media type is `application/vnd.intrafind.itheme+zip`.

```
acme-copilot.itheme
├── theme.json                   manifest (required)
├── tokens.json                  look: token values by role, DTCG format (required)
├── brand.json                   brand: product names, asset roles, palettes (optional)
├── locales/
│   ├── en.json                  brand texts per language (optional)
│   └── de.json
├── assets/
│   ├── wordmark-light.svg       horizontal logo on light surfaces (header, sign-in)
│   ├── wordmark-dark.svg        horizontal logo on dark surfaces (required with a wordmark)
│   ├── mark-light.svg           square mark: rail, phone header, small spaces
│   ├── mark-dark.svg
│   ├── favicon.svg              + favicon-32.png fallback
│   ├── app-icon-180.png         apple-touch
│   ├── app-icon-192.png         PWA, Outlook add-in, extension
│   ├── app-icon-512.png
│   ├── app-icon-maskable.png    PWA maskable
│   ├── sign-in.webp             optional sign-in page image
│   └── pattern.svg              any image the custom CSS uses
├── products/
│   ├── ihub/
│   │   └── custom.css           iHub's custom CSS (optional)
│   └── ifinder/
│       └── custom.css           iFinder's custom CSS (optional, read by iFinder later)
├── previews/
│   ├── light.webp               card image in the marketplace and the theme list
│   └── dark.webp
└── LICENSE.txt                  licence of the logos, images and fonts
```

**What is shared and what is per product.** Tokens, brand, locales and assets are shared: every product reads them by role name. Custom CSS is per product, because iHub and iFinder have different markup, so one stylesheet cannot fit both. A product reads only its own folder under `products/` and reports the others as "for iFinder, not used here".

**Why `.itheme`.** The name is product-neutral within the IntraFind suite (the "i" of iHub, iFinder and iAssistant), so iFinder can read the same file. Unlike `.theme`, which Windows uses for desktop themes and GTK for its themes, no widely used program is known to claim it, so a double-click should not start the wrong application (to confirm on Windows and macOS in phase 1). iHub still:

- recognises a package by its content (zip signature and a valid `theme.json`), not by its name, and also accepts the same file renamed to `.zip`;
- sends downloads as `application/vnd.intrafind.itheme+zip` with `Content-Disposition: attachment`.

### `theme.json`

```json
{
  "schema": "intrafind-theme/1",
  "id": "acme-copilot",
  "version": "1.2.0",
  "name": { "en": "Acme Copilot", "de": "Acme Copilot" },
  "description": { "en": "Acme corporate design for iHub and iFinder." },
  "author": "Acme Design Team",
  "license": "LicenseRef-Acme-Brand",
  "baseLook": "intrafind",
  "modes": ["light", "dark"],
  "languages": ["en", "de"],
  "products": {
    "ihub": { "compatibility": ">=6.2.0", "css": "products/ihub/custom.css", "cssBuiltFor": "6.2.0" },
    "ifinder": { "compatibility": ">=6.11.0", "css": "products/ifinder/custom.css", "cssBuiltFor": "6.11.0" }
  }
}
```

- `schema` names the suite format, not iHub. A product refuses a major version it does not know and accepts later minor versions, ignoring unknown fields.
- `id` is lowercase kebab-case and equals the catalog name in a marketplace, as for every marketplace item.
- `products` lists each product the theme was made for, the version range it fits (the range syntax the marketplace already reads) and, for custom CSS, the version the CSS was written against. A theme without a `products.ihub` entry still applies its tokens, brand and assets in iHub; iHub warns that it was not tested there.

### `tokens.json`

Design Tokens Community Group (DTCG) format, so a designer exports it from Figma (Tokens Studio, Figma variables export) or writes it by hand. Only **semantic roles** are allowed, with suite-wide role names. Each product maps a role onto its own variables: iHub onto `--if-*` (`docs/design-tokens.md`), iFinder onto `--ifs-*`. The mapping between the two exists already for 28 roles (`IFINDER_TOKEN_KEYS` in `shared/theme/ifinderTokens.js`, identical to iFinder's `HOST_THEME_TOKEN_KEYS`). A role one product does not have is ignored there.

```json
{
  "$schema": "https://schemas.intrafind.com/theme-tokens-1.json",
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
  "productNames": {
    "ihub":       { "en": "Acme Copilot", "de": "Acme Copilot" },
    "iassistant": { "en": "Acme Assistant", "de": "Acme-Assistent" },
    "ifinder":    { "en": "Acme Search", "de": "Acme Suche" }
  },
  "tagline": { "en": "for Acme employees", "de": "für Acme-Mitarbeitende" },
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
  "logoAlt": { "en": "Acme Copilot", "de": "Acme Copilot" },
  "palettes": {
    "appTiles": ["#00558c", "#2e7d6b", "#8a5a00", "#6b4c9a"],
    "diagrams": ["#00558c", "#4aa3df", "#2e7d6b", "#c0390c"]
  },
  "pwa": { "themeColor": "primary" },
  "poweredBy": true
}
```

**One name list for the whole suite.** `productNames` renames each product in every product that mentions it. iHub writes `productNames.ihub` into `product.nameShort` and `product.nameAdditive` (270 texts of `shared/i18n/en.json` read them through `$t(product.…)`). iFinder writes the same entries into its eight product keys (`ifs.product.ihub`, `ifs.product.iassistant`, `ifs.product.ifinder`, …; APPS-1733). So iFinder's link "Open in iHub" and iHub's own header show the same new name. A name may be split into a light and a bold part for iHub's two-weight wordmark (`{ "short": "Acme", "additive": "Copilot" }`).

The header, the sign-in page and the rail choose between the wordmark and the mark by the space they have; today's single square logo slot (`Layout.jsx:285`, 24 × 24 px) becomes two slots. A wordmark without a dark variant is refused, because the sidebar and header turn dark in dark mode. `palettes` feed app tiles that keep their default colour and Mermaid's `themeVariables` (phase 2); an app colour an admin set stays. `poweredBy` is discussed in [README, decision D3](README.md#decisions-to-take).

### `locales/{lang}.json`

Brand texts per language, in the deep-merge format of `contents/locales/{lang}.json`, restricted to an allowlist: `brand.*` keys and a short list of texts that name the product. A theme cannot rewrite the UI. Product names come from `brand.json`, not from here, so both products get them. A language iHub does not ship (only `en` and `de` today) is reported and ignored.

## 3. Checks on import

The checks run on the server for every source (file, marketplace, a folder dropped into `contents/themes/`), and the admin sees each result before anything is written. They extend the existing validators instead of adding new ones. The same checks run in a command-line validator, so a designer and a marketplace's CI see the same report.

| Check | Rule | Builds on |
| --- | --- | --- |
| Archive | zip signature, no paths outside the root, no links, no `__MACOSX`, size and count limits, every file in a known place or refused | `server/routes/admin/backup.js` import |
| Manifest | Zod schema, `schema: "intrafind-theme/1"`, id and version format, compatibility range for this product | marketplace `versionPolicy.js` |
| Tokens | known roles only, values through `validateImportedTokens()` (no `url(`, `;`, braces, `expression`), colours measurable | `shared/theme/ifinderTokens.js` |
| Contrast | `guardContrast()` for light **and** dark; a failing role is refused, not silently dropped: a report card per pair with both swatches, the ratio, the minimum and a suggested passing colour. Warnings (not blocking): primary hue close to danger red, links not distinguishable from body text (WCAG 1.4.1) | `GUARDED_PAIRS`, `LOOK_CONTRAST_PAIRS` |
| Fonts | font names from the allowlist (`Lato`, `Inter`, `Arial`, `Helvetica`, generics) until font files are allowed (README, decision D5) | `ifinderTokens.js` |
| Custom CSS | the rules of [§6](#6-custom-css): parsed and re-written, no remote resources, no `@import`, protected parts untouchable, stability report | new |
| SVG | sanitised: no `<script>`, `<foreignObject>`, event attributes, external references or `<use href>` to other files; re-serialised | new |
| Raster | PNG, WebP, ICO; decoded and size-checked; app icons square | new |
| Locales | allowlisted keys only; `$t(` references must resolve; no HTML | `contents/locales` merge |
| Licence | `LICENSE.txt` present when the package has assets | new |
| Rendering | the preview renders the protected parts (AI notice, disclaimer, about link, version) and checks they are visible: on screen, not covered, not transparent, readable | new, built on the walkthrough kit |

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
  },
  "customStyles": { "css": "..." }      the admin's own CSS, as today
contents/config/installations.json      when installed from a marketplace
```

The package stays as it came. The admin's own changes stay where they are today, in `ui.json`. iHub layers them at runtime instead of copying the theme into `ui.json`:

Token values, each later step winning over the one before:

```
base look (intrafind.css)
  → active theme tokens (contents/themes/<id>/tokens.json)
    → imported iFinder theme (theme.imported)
      → admin colours (ui.json theme.*)           admin wins over theme and import
        → host theme (iFinder frame, live)
          → CSS variables (theme.cssVariables)    the installation's own, as today
```

Style rules:

```
iHub's own styles (layered, see §6.1)
  → theme custom CSS (products/ihub/custom.css, layer ih-theme)
    → admin custom CSS (ui.json customStyles.css, unlayered)   admin wins again
```

The admin colours stay above the iFinder import, as today: an admin-set `primaryColor` drops the imported primary family (`PRIMARY_FAMILY` in `shared/theme/importedTheme.js`). This is what lets a theme update without a merge: a new version replaces `contents/themes/<id>/`, and the admin's colours and CSS stay on top. The admin page shows, per role, which layer the value comes from ("from theme Acme Copilot", "changed here", "from iFinder").

The brand part works the same way. The logo fields in `ui.json` `header.logo.url` and the favicon and PWA icons take the theme's assets when they are empty **or still hold the shipped value** (`/icons/apps-svg-logo.svg`, `/favicon.ico` and the PWA defaults in `server/defaults/config/ui.json`), in the same way `STOCK_THEME_VALUES` treats a shipped colour as "not customised". An admin who set their own logo keeps it.

## 5. Export

**Export theme** writes the current look and brand as a package, whatever made them: an active theme, the admin's colours, an imported iFinder theme, uploaded logos, the product name overrides, and the custom CSS. The admin chooses a name, id and version. iHub resolves every layer except the host theme, which is live and not stored.

The export dialog has one switch per part. Custom CSS is included by default and shown with its stability report ([§6.4](#64-stability-the-css-that-survives-an-upgrade)), so the admin sees before sharing it whether it depends on class names. Images the CSS refers to under `/uploads/assets/` are copied into `assets/` and their URLs rewritten.

Export is the authoring path for v1: a designer or consultant builds the brand in a test installation's admin, exports it, and imports it in production or in the next customer's installation.

## 6. Custom CSS

Some brands need what tokens cannot express: a taller header, a pattern behind the sign-in card, a different weight for headings. Consultants solve this with custom CSS today, and a theme without it would send them back to doing it by hand. A theme therefore carries custom CSS, one file per product, under four rules.

### 6.1 Where it sits in the cascade

iHub's stylesheet already uses CSS cascade layers: Tailwind v4 writes its CSS into `theme`, `base`, `components` and `utilities`. The theme's CSS goes into its own layer after them, and the protected parts get a layer before them:

```css
@layer ih-protected, theme, base, components, utilities, ih-app, ih-theme;
```

- **The theme beats iHub's own styles without `!important`.** A later layer wins over an earlier one, whatever the specificity, so a theme does not need selector tricks to override a utility class.
- **iHub's own stylesheets move into a layer first.** CSS outside any layer wins over every layer, and 18 of the 19 component stylesheets under `client/src/` are unlayered today. Left as they are, they would beat the theme. Phase 1 imports them into `ih-app` (`@import … layer(ih-app)`, or a build step that wraps them). `tokens.css` and the look files can stay unlayered: they only set custom properties, and a theme sets those through `tokens.json`, not through CSS. Custom property declarations in a theme's CSS are therefore refused (§6.2).
- **The admin's own CSS still wins.** `ui.json` `customStyles.css` stays outside any layer, and CSS outside a layer wins over every layer. An admin can correct one rule of a theme without changing the theme.
- **The protected parts cannot be hidden.** Rules in `ih-protected` use `!important`. For `!important` declarations the layer order is reversed: the first layer wins over every later layer and over CSS outside any layer. So neither the theme nor the admin's CSS can override them (see 6.3).

iHub wraps the theme's file in `@layer ih-theme { … }` when it serves it; the file itself contains plain CSS. A theme's own `@layer` blocks become sub-layers of `ih-theme`.

### 6.2 What CSS may do

The server parses the file with a CSS parser and writes it out again, so what it serves is what it checked, never the raw upload.

| Refused | Why |
| --- | --- |
| `@import`, `url()` to anything but the package's own `assets/` | No remote resources: offline installations, GDPR, tracking pixels |
| `@font-face` with a source outside the package | Same; font files follow decision D5 |
| `expression()`, `behavior`, `-moz-binding`, `javascript:` and `data:` URLs other than images | Script paths in old engines |
| `@layer` statements that reorder the outer layers | The layer order is iHub's, not the theme's |
| Custom property declarations (`--if-primary: …`) | Token values go into `tokens.json`, where they are checked for contrast; in a layer they would lose to the unlayered tokens anyway |
| Selectors on `html` or `body` that set `display`, `visibility` or `content` | The whole page could be hidden |
| More than 256 KB | A theme stylesheet is not an application |

`url(assets/pattern.svg)` is rewritten to the theme's asset route, which serves the file with the same safe headers as the logos.

### 6.3 Protected parts

A short list of parts of the page carry a legal or support duty and stay visible whatever the CSS says:

- the AI notice and the "AI-generated" marker on answers (EU AI Act Art. 50);
- the disclaimer and its link;
- the link to the about page with the iHub version and licence notices;
- the focus outline (WCAG 2.4.7).

Each part gets a stable attribute (`data-ih-protected="ai-notice"`, …) and rules in the `ih-protected` layer that pin `display`, `visibility`, `opacity`, `position`, `clip-path` and a minimum size. CSS has more ways to hide something, such as covering it with another element, giving text the colour of its background or a font size near zero. So the preview also renders each protected part and checks it in the browser: inside the viewport, not covered (the element hit at its centre is the part itself), readable against its background. A theme that fails this check is refused on import, and the report names the rule that caused it.

These parts may still be styled: colour, font and spacing follow the theme like everything else.

### 6.4 Stability: the CSS that survives an upgrade

CSS that targets Tailwind classes (`.bg-white.rounded-lg > div`) breaks when a release changes the markup. V276 already moved installations with custom CSS back to Classic for that reason. Three measures keep theme CSS working:

1. **Stable hooks.** iHub adds `data-part` attributes to the parts a brand changes most: `header`, `brand`, `sidebar`, `sign-in-card`, `composer`, `answer`, `app-card`, `start-hero`, … They are documented with the tokens, versioned, and never removed without a new major format version. No component has them today, so this is new work in phase 1.
2. **A stability report.** The validator sorts each rule: **stable** (only `data-part`, `data-ih-*`, element and token selectors), **fragile** (Tailwind classes or deep structure), **refused**. The import, the export and the marketplace show the counts ("41 stable rules, 3 fragile"); fragile rules are allowed.
3. **A version check.** `cssBuiltFor` records the version the CSS was written against. After an upgrade past the next minor version, the theme page says "This theme's CSS was written for iHub 6.2. Check it on the preview." and the admin can switch the theme's CSS off with one switch, keeping its tokens and brand.

## 7. API sketch

Following `docs/api-guidelines.md` (plural nouns, `_action` segments, problem+json errors, `{ items, nextCursor }`):

| Method and path | Does |
| --- | --- |
| `GET /api/admin/themes` | List installed themes: id, name, version, source (file, marketplace, folder, built-in), active |
| `POST /api/admin/themes/_validate` | Check an uploaded package; returns the report of §3 and a preview token, writes nothing |
| `POST /api/admin/themes` | Install a checked package; `201` + `Location` |
| `GET /api/admin/themes/{id}` | Manifest, tokens, brand, CSS with its stability report, the check report |
| `POST /api/admin/themes/{id}/_activate` | Make it the active theme (audit entry) |
| `PATCH /api/admin/themes/{id}` | Switch the theme's custom CSS on or off |
| `DELETE /api/admin/themes/{id}` | Remove a theme that is not active; `204` |
| `POST /api/admin/themes/_export` | Build a package from the current state; returns the `.itheme` file |
| `GET /api/themes/{id}/theme.css` | The theme's checked CSS, wrapped in `@layer ih-theme`, with an ETag |
| `GET /api/themes/{id}/assets/{file}` | Serve a theme asset with `nosniff`, a sandbox CSP for SVG, and a long cache |

Marketplace: a new catalog item type `theme` in `ContentInstaller.js` `CONTENT_CONFIG`, directory-based like `skill` and `integration`, validated by the checks of §3. Install, Update, Uninstall and Detach work as for other items. A card says **Contains custom CSS** with the stability counts, and the item's **Content** tab shows the CSS in full before installing.

## 8. Telemetry

Following `docs/observability-guidelines.md`: one counter `ihub.theme.operations` with `operation` (`validate`, `install`, `activate`, `export`, `remove`), `source` (`file`, `marketplace`, `folder`) and `outcome` (`success`, `refused`, `error`), and `refusal.reason` from a closed set (`archive`, `schema`, `contrast`, `css`, `protected`, `svg`, `licence`, `compatibility`). A gauge `ihub.theme.css_rules` with `stability` (`stable`, `fragile`) for the active theme shows how much theme CSS is at risk before an upgrade. Never the theme id, name, file names or CSS content, because a customer's brand name identifies the customer. Every install, activation, CSS switch and removal also writes an audit entry with the theme id.
