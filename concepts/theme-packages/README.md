# Theme packages: export, import, marketplace and designer-made brands for iHub

Status: draft for discussion · Date: 2026-12-12 · Panel: UI designer, UX designer, iHub admin and project consultant, product manager

## The proposal in short

An admin should be able to give iHub another brand with one file: colours for light and dark mode, logos, icons and the product name in every language. The same file moves from test to production, from one customer to the next, and from a marketplace into iHub. A designer builds it on top of the IntraFind look of iHub 6, without code and without access to production.

We propose six moves:

1. **A theme is identity, not content.** A theme package holds the look (token values, light and dark) and the brand (product name per language, logos, icons). It never holds secrets, legal pages, links, start-page content, apps or free CSS. This line makes a theme safe to share and safe to update. Format: [Appendix B](02-package-format.md).
2. **Themes are layers, not copies.** An installed theme lives in `contents/themes/<id>/`. The admin's own changes stay in `ui.json` and win over it. A theme update replaces the theme's folder and never touches the admin's changes, so no "detach" is needed and nothing is lost.
3. **File first, marketplace second.** Export and import of a `.ihubtheme` file in **Admin → UI Customization → Theme & styles**, and the same folder dropped in by Ansible, come first. Most government installations are offline. The marketplace gets a `theme` item type on top, mainly for private registries.
4. **Draft, preview, publish.** An import or install lands as a draft. The admin previews it on real screens (sign-in, start page, chat, dark mode, phone, Outlook, inside iFinder) and publishes it. Every switch keeps the previous theme for a one-click rollback.
5. **A rename reaches every surface, or we say where it does not.** Today the product name is a key in 270 texts, but at least 12 surfaces hard-code "iHub" or IntraFind's icons (OAuth consent pages, browser extension, Outlook add-in, Nextcloud app, Word metadata, PWA, the page title before load). Phase 1 makes them read the brand, and the docs list each surface as supported or not.
6. **Legal and accessibility are outside a theme's reach.** A theme cannot hide the AI notice, the licence notices or the about page, and cannot go below WCAG 2.2 AA. Whether a customer may remove "by IntraFind" is a contract decision, not an admin switch.

We recommend four phases (see [Roadmap](#roadmap)). Phase 1 delivers what the consultants need today: the format, export, import with preview, and a rename that does not leak.

Detailed parts:

- [Appendix A: Panel interviews](01-panel.md): what the four roles said, where they agreed and where they did not.
- [Appendix B: The theme package](02-package-format.md): files, checks, storage, layers, API, telemetry.
- [Appendix C: Open questions, silent assumptions and premortem](03-premortem.md).

## Why now

- **The base exists.** iHub 6 moved every colour, radius, shadow and font into semantic tokens and made the IntraFind look the default (`docs/design-tokens.md`, PRs #4234, #4237, #4241). A look can now be data. Before iHub 6, the theme colours in `ui.json` had no visible effect.
- **Customers ask for it, and we do it by hand.** GRS wants its logo and colours "in iFinder and iHub" (GRS-34); a project manager did it manually. BRH runs iHub through Ansible and asks that updates do not break its configuration (BRH-148). iFinder just moved its product names into message keys so partners can rename products (APPS-1733); iHub's own name was out of scope there.
- **The admin UI review found the rebrand is the weakest task** in this part of the admin: about 21 steps over 5 tabs, the brand colour in 4 places, logos pasted as URLs, no preview, and a "Backup Config" button that writes a file nobody can download (`concepts/admin-ui-review-2026-11/06-customization.md`, T1, CU-PM1, CU-PM2, CU-PM7).

## What we found

| # | Finding | Evidence |
|---|---|---|
| 1 | **The token layer is ready for themes as data.** Three layers (`--ih-*` input → `--if-*` tokens → utilities), two shipped looks, derived ramps and readable text colours, and a contrast guard for imports. | `docs/design-tokens.md`; `shared/theme/`; `shared/looks.js` |
| 2 | **Looks are code.** Classic and IntraFind are CSS files; `parseLook()` knows only those two names. A third look needs a data path. | `client/src/styles/looks/intrafind.css`; `shared/looks.js:44` |
| 3 | **The product name is mostly a key.** `$t(product.nameShort)` appears 248 times and `$t(product.name)` 22 times in `en.json`. 15 to 22 values still spell "iHub" or "IntraFind" out, among them the default disclaimer hint. | `shared/i18n/en.json`; `server/defaults/config/ui.json:104` |
| 4 | **At least 12 surfaces cannot be renamed or re-iconed from `contents/`.** | `client/index.html:165` (`<title>iHub Apps</title>`); `server/routes/oauthAuthorize.js:128-368` (consent and error pages); `browser-extension/manifest.json:3-17`; `server/routes/integrations/officeAddin.js` (`ProviderName` intrafind, fixed icon files); `nextcloud-app/appinfo/info.xml:5` ("iHub Chat"); `server/services/documents/docx/buildDocx.js:477-480` (creator "iHub Apps"); `server/services/pwa/PwaService.js:14`; `client/src/auth-gate/auth-gate.js:544`; chat export defaults |
| 5 | **One logo, in a square slot, no dark variant.** `header.logo.url` is one pasted URL, drawn at 24 × 24 px, so a horizontal wordmark shrinks until it is unreadable. The sign-in page takes the same logo and `header.defaultColor`, has its own tokens and follows the system's dark mode, not the user's. | `BrandingCustomization.jsx:156-193`; `client/src/shared/components/Layout.jsx:285`; `server/routes/auth.js:822-829`; `client/src/auth-gate/auth-gate.css` |
| 5a | **Colours outside the tokens survive a rebrand.** App tiles carry their colour in each app's JSON (the default chat app is indigo), Mermaid diagrams use Mermaid's default theme, and the fallback logo has a fixed green-to-teal gradient. | `server/defaults/apps/chat.json:13`; `client/src/hooks/useMermaidRenderer.js:186`; `client/src/shared/components/IHubLogo.jsx:31` |
| 6 | **Uploaded SVGs are served as active content.** `/uploads/` is plain `express.static`, without the sandbox headers chat files get. Fine while only admins upload; not fine for files from a marketplace or a third party. | `server/routes/staticRoutes.js:97`; `server/utils/activeContentHeaders.js` |
| 7 | **The full backup is no way to move a brand.** It zips all of `contents/`, including the encryption key, JWT keys and password hashes. | `server/routes/admin/backup.js` |
| 8 | **`ui.json` has only basic validation.** No schema, so an imported brand cannot be checked against one today. | `server/routes/admin/ui.js:290` (`validateUIConfig`) |
| 9 | **The marketplace installer is a type table.** A `theme` type joins `CONTENT_CONFIG` like `skill` and `integration`. But its update rule "local edits are overwritten, detach first" is the wrong default for a brand. | `server/services/marketplace/ContentInstaller.js:128`; `docs/marketplace.md` |
| 10 | **iFinder themes are developer builds**, not files an admin can move: SCSS, Handlebars and fonts compiled with npm. iHub's iFinder import reads 28 colour tokens, light mode only. | `ifinder/webapp/searchbar-theme/README.adoc`; `shared/theme/ifinderTokens.js` |
| 11 | **Fonts stop at an allowlist.** Lato, Inter, Arial, Helvetica and generic families. No font upload. Most corporate designs have their own typeface. | `shared/theme/ifinderTokens.js`; `docs/design-tokens.md` |
| 12 | **Only English and German ship.** A locale override needs a shipped base file, so a theme with French names is ignored. | `docs/customization.md` |

## Two things, not one

The panel disagreed on what an export should carry. The consultant wants custom CSS, document templates, footer links and, for a test-to-production move, the legal pages. Product and UX want a file that holds the brand only, so it can go to another customer or a marketplace without leaking an imprint.

Both are right, about two different jobs. We propose two artifacts:

| | **Theme** (`.ihubtheme`) | **Environment transfer** (later) |
| --- | --- | --- |
| Job | Give iHub a brand; share it; update it | Move one installation's setup from test to production |
| Holds | Look, brand, product-name texts | A chosen selection of `contents/`: pages, start page, links, custom CSS, document templates, apps |
| Never holds | Secrets, legal pages, links, apps, free CSS | Secrets, keys, password hashes, user data |
| Goes to | Any installation, a marketplace | The same customer's other installations |
| Phase | 1 | 3 |

Phase 1 builds the theme only. Until the environment transfer exists, the consultant moves the other parts as files, as today.

## How it works for each role

**Designer (or agency).** Starts from the IntraFind look: downloads the starter kit (a sample package, the DTCG token file, a Figma variables collection with the same role names, logo templates with safe areas). Sets one brand colour, or as many roles as wanted. Delivers a light and a dark logo, a square mark and the product name per language. Checks the package with the validator (CLI and in iHub) before handing it over. Needs no admin account in production.

**Admin.** **Theme & styles → Themes** lists the shipped looks (IntraFind, Classic), installed themes and the current state. **Import theme** checks the file and shows four groups: taken over, refused with the reason, what replaces your own values, and a preview. **Publish** makes it live; **Switch back** restores the previous theme. **Export theme** writes the current look and brand as a file, whatever made them.

**Consultant with config as code.** Commits `contents/themes/acme/` with fixed file names and sets `theme.active` in `ui.json`. iHub checks the folder at start and on reload and logs every refusal; the admin page shows the same report.

**Marketplace.** A **Themes** tab shows cards with light and dark previews and the logo. **Install** adds the theme to the library; activating it is a separate step through the draft and preview. A private registry is the expected channel for customer brands.

## Who wins inside iFinder

When iHub runs inside iFinder 6.10, iFinder sends its colours live (the host theme bridge) and they win over iHub's own theme. The bridge sends colours, radius and font, never a logo or a name. Inside iFinder, iHub therefore shows iFinder's colours with the theme's logo and name.

We propose this as the rule, stated on the theme page and in the docs: **inside iFinder the host owns the colours, the theme owns the identity.** An admin who wants the theme's colours inside iFinder too switches the bridge to `ignore` (`embedAuth.hostTheme`). Theme packages may not set `cssVariables`, because those would silently beat the host.

## Decisions to take

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | Primary target of v1 | (a) PS and customer co-branding; (b) partners and OEM white label; (c) both | **(a)**: proven, frequent, measurable. The format supports (b), but OEM waits for D3. |
| D2 | What a theme holds | (a) look only; (b) look and brand; (c) look, brand and content | **(b)**, as in [Two things, not one](#two-things-not-one) |
| D3 | May a theme remove "by IntraFind"? | (a) never; (b) by contract, as a server licence setting; (c) any admin | **(b)**. The AI notice, licence notices and an "About" page with the iHub version stay in every case. Needs legal and sales. |
| D4 | Custom CSS in a theme | (a) never; (b) file export only, with a warning; (c) everywhere | **(a)** for v1. CSS breaks on upgrades and can hide legal texts. |
| D5 | Font files in a theme | (a) allowlist only; (b) WOFF2 with a licence declaration; (c) any font | **(a)** in phase 1, **(b)** in phase 2, with a hard licence field and the self-hosting rules of `client/public/fonts/` |
| D6 | Update after local changes | (a) overwrite, detach first (as other marketplace items); (b) layer, admin wins, conflicts shown | **(b)** |
| D7 | One theme for iFinder and iHub | (a) iHub only; (b) shared format and role names, iHub first; (c) build both now | **(b)**: agree role names and the manifest with the iFinder Apps team before the format is frozen |
| D8 | Languages beyond en and de | (a) ignore; (b) allow brand keys for any language with English fallback; (c) full new languages | **(b)** for `product.*` and `brand.*` only |
| D9 | Themes per group or tenant | now or later | **Later**, together with multi-tenant work |
| D10 | Is `classic` a theme? | keep as a look; turn into a shipped theme package | Keep it a look in phase 1; consider shipping both looks as packages once the format is stable |

## Roadmap

| Phase | Delivers | Visible to |
| --- | --- | --- |
| **0: Decide** (1 week) | D1–D8 decided; role names agreed with iFinder Apps; sample brands from two real projects (GRS-type) | nobody |
| **1: Theme file** | Package format v1 and validator (server, CLI); `contents/themes/` and `theme.active`; layers with "admin wins"; import with report (no silent drops) and preview; export; draft, publish, rollback; asset roles (light and dark logo, wordmark and mark slots, favicon, app icons) with stable names; sign-in page on the shared tokens; SVG sanitising and safe serving; the 12 hard-coded surfaces read the brand; supported-surfaces table in the docs; CI check against new hard-coded product names | admins |
| **2: Designer kit** | Starter kit (sample package, Figma variables, logo templates); preview gallery of real screens incl. Outlook and iFinder frame; share-preview link for non-admin reviewers; font files with licence (D5); app-tile and diagram palettes from the theme; brand for document templates ("start from the iHub brand") | designers, admins |
| **3: Distribution** | Marketplace `theme` type with update dialog and conflicts; private registry guide; offline bundle; environment transfer (test → production) | admins, partners |
| **4: Suite** | One theme for iFinder and iHub; themes per group or tenant | customers of both |

## Impact

- **Observability:** one counter `ihub.theme.operations` (operation, source, outcome, refusal reason; closed sets, never a theme or product name) and audit entries for install, activation and removal. See [Appendix B §8](02-package-format.md#8-telemetry).
- **Security:** a new trust boundary: files from outside the installation become part of every page. SVG sanitising, sandboxed serving, zip limits and the token validator are part of phase 1, not hardening later.
- **Accessibility:** the contrast guard runs for light and dark on import and refuses, it does not silently drop; the preview gallery includes the focus ring and placeholder text.
- **Migration:** existing `ui.json` theme values and the iFinder import keep working and stay on top of any theme. No migration is needed until `theme.active` exists; adding it is a new optional key.
- **Docs:** `docs/ui.md` (themes), `docs/design-tokens.md` (theme layer), `docs/marketplace.md` (theme type), a new designer guide, and release notes per phase.
