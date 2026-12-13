# Appendix A: Panel interviews

Status: draft for discussion · Date: 2026-12-13 · Part of [Theme packages](README.md)

Four roles were interviewed separately, each with the same brief and the code. Each statement below was checked in the code before it went into the concept; file references are to `intrafind/ihub-apps` unless marked.

## Where the panel agreed

| Point | UI | UX | Admin | PM |
| --- | :-: | :-: | :-: | :-: |
| A theme is identity (look, logo, name), not content (pages, links, apps) | ✓ | ✓ | ✓ for sharing | ✓ |
| Secrets, legal pages and the AI notice never travel in a theme | ✓ | ✓ | ✓ | ✓ |
| Light **and** dark, with a dark logo variant | ✓ | ✓ | ✓ | ✓ |
| A file import must come before the marketplace (offline installs) | | ✓ | ✓ | ✓ |
| Draft and preview before it goes live for everyone | ✓ | ✓ | ✓ | ✓ |
| A theme declares the iHub version it was built for | ✓ | ✓ | ✓ | ✓ |
| The rename leaks today; list the surfaces it reaches | ✓ | ✓ | ✓ | ✓ |
| No silent drops: the contrast guard must show what it refused and why | ✓ | ✓ | ✓ | |
| An update must not eat the admin's own changes | | ✓ | ✓ | ✓ |
| "Remove by IntraFind" is a contract question, not a design one | ✓ | ✓ | ✓ | ✓ |

## Where it did not

| Question | Positions | Resolution in the concept |
| --- | --- | --- |
| What does export carry? | Admin: also custom CSS, document templates, footer links, and legal pages for test → production. UX, PM: brand only. | The theme carries custom CSS; the rest goes into a later environment transfer ([README](README.md#two-things-not-one)). |
| Custom CSS in a theme | Admin: yes, flagged with the look it was written for. PM: file export only. UI, UX: never in shared themes. | **In**, decided by the product owner after the panel (D4). The UI and UX concerns (breakage, hidden legal texts) became the guard rails of Appendix B §6: own layer, protected parts, `data-part` hooks, stability report, `cssBuiltFor`. |
| Import: merge or replace? | Admin: merge with a diff. PM: replace the brand. UX: draft, then "keep mine / use theirs" per part. | Layers: the theme replaces the theme; the admin's own values stay on top; the import shows each conflict. |
| Fonts | UI: woff2 upload is the difference between a brand and "IntraFind in another colour". Admin, PM: licences forbid most redistribution. | Allowlist in phase 1; font files with a mandatory licence field in phase 2 (D5). |
| How many tokens does a designer see? | UI: about 25 public roles per mode; the 70 tokens have near-duplicates. Format today: every `--if-*` token. | Three tiers (seed, brand, full); the public set is the "brand" tier. |

## UI designer

- **A rebrand is mostly name, logo and font, not colour.** The request treats colour as the brand.
- **What a theme holds:** colour inputs (primary, secondary, neutral ramp, page, surface), optional semantic roles, shape (`radius-control`, `radius-card`, `radius-composer`, `nav-marker`), elevation per mode, sans and mono font. Brand pack: square mark, horizontal wordmark, monochrome logo, each for light and dark; favicon SVG and 32 px; apple-touch 180 px; PWA 192/512 plus maskable; sign-in logo and background; locale file with `product.*`; a palette for app tiles and one for diagrams.
- **What a theme may not change:** layout, components, spacing, type sizes, whether focus is visible, what status colours mean, the admin surfaces (fixed `admin-*` roles), selectors, scripts, external URLs (fonts from a CDN break GDPR and offline installs), legal texts.
- **Authoring:** Figma variables with light and dark modes, exported as W3C DTCG JSON. The in-product editor is for adjusting and checking, not for authoring from scratch.
- **Gaps in the code today:**
  - Looks are code: `LOOKS` is frozen to `intrafind` and `classic` (`shared/looks.js:27`); a third party can only use 7 colours plus `cssVariables`. Shadows and the card and composer radii cannot be set as data.
  - Logo slots are square: the header logo is `h-6 w-6 object-contain` (`client/src/shared/components/Layout.jsx:285`), so a horizontal wordmark shrinks until it is unreadable. There is one logo URL and no dark variant.
  - The fallback logo `IHubLogo.jsx` has a hard-coded green-to-teal gradient (`#16a34a` → `#0ea5b7`), not even the IntraFind green.
  - The sign-in page has its own `--ag-*` tokens and follows `prefers-color-scheme`, not the user's choice (`client/src/auth-gate/auth-gate.css`). The first screen a user sees is the least branded.
  - App tile colours are in each app's JSON (`server/defaults/apps/chat.json:13` is indigo `#4F46E5`), so a rebranded iHub still shows indigo and purple tiles.
  - Mermaid diagrams use Mermaid's default theme (`client/src/hooks/useMermaidRenderer.js:186`); the theme colours do not reach them (`docs/ui.md`, "Diagram Colors").
  - `BrandTitle.jsx` draws the name in `font-light` and `font-extrabold`; Lato ships 400–700 only, so the two-weight wordmark flattens.
- **Guardrails to add:** every pair in dark mode too; the focus ring 3:1 against the surfaces beside it; links distinguishable from body text (WCAG 1.4.1); a warning when the primary's hue is close to danger red (a red brand makes every primary button look like Delete); automatic white or black on the primary; logo minimum size and alt text per language; font glyph coverage (ä ö ü ß € „“); forced-colours mode.
- **How failures should look:** a report card per pair ("Body text on card, dark: 3.8:1, needs 4.5:1") with both swatches, a suggested passing colour and a **Use** button. Blocking and warning tiers. The same report in the editor, the import, a CLI and marketplace CI. A rendered screen set per theme built with the walkthrough kit.

## UX designer

- **The first job is not "share a theme".** It is "move our branding from test to production" and "apply the brand the agency delivered" (GRS-34).
- **Since the review**, `/admin/ui` is cut by job (`TAB_SLICES` in `AdminUICustomization.jsx:44`), with a save bar, a leave guard and revision checks. Still open: "Backup Config", logo and favicon as typed URLs (`BrandingCustomization.jsx:156`), no draft, no preview, no history.
- **Journeys:**
  - Export: a checklist of parts and a summary line ("IntraFind base, 4 colours changed, 2 logos, EN/DE names"). Replaces "Backup Config".
  - Import: reuse the **check → result → apply** pattern of the iFinder import, with four groups (taken over, skipped with reason, overwrites your values, preview). Never live directly: always a draft.
  - Marketplace: a **Themes** tab with light and dark swatches and the logo. Installing and activating are two decisions.
  - Designer: **New theme → Start from IntraFind**: one brand colour, light and dark logo plus a square mark that generates the favicon and app icons, the product name in one column per language with a "missing DE" badge.
  - Rollback: a theme list with Active, Previous, IntraFind, Classic; assets are never deleted when switching; the audit log records a diff.
  - Update after local changes: local changes are a layer; the dialog says "You changed 2 colours: they stay" and offers **Keep mine / Take theirs** per conflict. Never "detach first".
- **Preview:** a server-side draft previewed in the admin's own session, plus a signed, time-limited preview link for reviewers without admin rights (the customer's marketing approves the brand, not the admin). A gallery of real screens, not a mock: sign-in, start page, chat with a streamed answer, sources and an error, an admin header, dark mode, 390 px, the Outlook task pane, the extension, inside iFinder, the browser tab, an exported PDF or Word file.
- **Host theme bridge:** inside iFinder, iFinder's colours win and the theme's logo and name stay: a hybrid nobody has decided on. Say it on the page: "Inside iFinder: iFinder's colours apply. Logo and name come from this theme." Theme packages must not set `cssVariables`, which would beat the host.

## iHub admin and project consultant

- **Today's rebrand**, as done for GRS-type customers: upload logo (renamed to a random file name), paste the URL into logo, favicon and PWA fields; override `product.*` in `contents/locales/`; set the colour in 3–4 places (`theme.*`, `pwa.themeColor`, `header.defaultColor`); replace the default footer (`© IntraFind Software AG`, GitHub link, `mailto:info@intrafind.com`); write legal pages; rename integrations in `platform.json`.
- **What hurts:** Ansible owns `contents/` at BRH, so anything clicked in the admin is overwritten or copied back by hand; random asset names cannot be templated. Icons under `client/public/office/` and the extension's icons are overwritten on every upgrade. The full backup carries the encryption key, JWT keys and password hashes.
- **What export must hold:** theme block, logos and icons with stable names, brand texts, `product.*` per language, document template brand, integration display names. Optional with a warning: custom CSS, footer links (as placeholders), legal pages (test → production only).
- **The surfaces that cannot be renamed from `contents/`** (checked):

  | Surface | Where |
  | --- | --- |
  | Browser tab before the app loads | `client/index.html:165` `<title>iHub Apps</title>` |
  | Sign-in page fallback name | `client/src/auth-gate/auth-gate.js:544` |
  | OAuth and MCP consent and error pages | `server/routes/oauthAuthorize.js:128-368` ("Access denied - iHub", "your iHub account") |
  | Browser extension | `browser-extension/manifest.json:3-17` (name, short name, title, icons) |
  | Outlook add-in | `server/routes/integrations/officeAddin.js` (`ProviderName` intrafind, fixed icon files) |
  | Nextcloud app | `nextcloud-app/appinfo/info.xml:5` ("iHub Chat") |
  | Word and PowerPoint metadata | `server/services/documents/docx/buildDocx.js:477-480` (creator "iHub Apps") |
  | Chat export defaults | `client/src/features/chat/utils/chatExport.js`, `client/src/utils/exportNaming.js` |
  | PWA fallback short name | `server/services/pwa/PwaService.js:14` |
  | Default disclaimer hint | `server/defaults/config/ui.json:104` ("iHub uses AI…") |
  | MCP server identity, provenance record | `McpServerService.js`, `server/services/provenance/records.js` |

- **What customers ask for, in order:** logo, colour, name in tab and header, favicon, sign-in page, footer and legal pages, "look like our iFinder", Outlook name and icon, documents in their corporate design, PWA and extension (rarely).
- **Marketplace:** only through the offline bundle or a private registry for government customers. Customer logos never on a shared IntraFind registry. Licence fields mandatory.

## Product manager

- **Who pays:** nobody buys "export/import". The money is PS days saved (GRS-34), partner and OEM deals that need a rename, and fewer tickets after upgrades.
- **v1 target:** PS delivering customer co-branding, with the theme file as the hand-off. Full white label is technically possible in v1 but commercially only for partners under contract until legal is settled.
- **Legal:**
  - The AI disclosure (EU AI Act Art. 50) is the operator's legal duty; a theme may style it, never hide or shorten it. Those settings stay on **Admin → Platform → EU AI Act**.
  - About page, version, third-party and font licence notices stay reachable in a white label. Support needs "based on iHub x.y.z" visible at least to admins, or a ticket with a screenshot of "AcmeAI" cannot be triaged.
  - Is the IntraFind look (green, Lato, 12 px cards) trade dress we let a renamed product use?
- **Metrics:** most government customers keep telemetry off, so the main measures are PS hours per rebrand (target: under 30 minutes for the next five), two partner pilots with no "iHub" leak on supported surfaces, no theme tickets in the two patch releases after a minor release, a usability test (designer file in, branded iHub live, without help). Telemetry with closed label sets only.
- **Cut from v1:** custom CSS in marketplace themes (overruled by the product owner: CSS is in, with guard rails), font upload, new languages, a public theme store.
