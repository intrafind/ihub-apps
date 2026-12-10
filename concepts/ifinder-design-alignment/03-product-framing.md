# Appendix C: Product framing and rollout (product manager brief)

Author: PM (agent). Date: 2026-12-10. Status: draft for discussion with the UI and UX designers.

> **Superseded in part.** This brief proposed the IntraFind look as an opt-in preset. The product decision since is to make it the standard look for every install, switched on in one release with a migration. See [How the new look ships](README.md#how-the-new-look-ships). The rest of this brief stands.


---

## 0. Key facts that shape this plan (read first)

| # | Fact | Evidence |
|---|------|----------|
| F1 | iHub's admin theme colours (`ui.json` → `theme.*`) are emitted as `--ih-primary`, `--ih-bg`, … by `GET /api/theme.css`, but **no client file consumes a `--ih-*` variable**. The UI is painted with hard-coded Tailwind utilities: ~2,436 `*-indigo-*` and ~1,093 `*-blue-*` class uses in `client/src`, `office`, `extension`, `nextcloud`. | `server/routes/themeRoutes.js:36-71`; grep over `client/`; the gap was already known: `concepts/Theme-Color-Implementation-Plan.md` ("theme colors can be configured … but are not applied") |
| F2 | Brand colour lives in 4 places (`header.defaultColor`, `theme.*`, `pwa.themeColor`, document-template `brand.*`). `header.defaultColor` (`rgb(0,53,87)`) only shows in the classic header (Teams, Office, Nextcloud, `?sidebar=false`). | `concepts/admin-ui-review-2026-11/06-customization.md` CU-PM1, CU-ADMIN1; `docs/ui.md:111,160` |
| F3 | Customer re-branding in practice runs through **Custom CSS** (`ui.json` → `customStyles.css`), which targets Tailwind class names. Any class rename breaks it silently. | `server/routes/themeRoutes.js:214`, `client/src/shared/contexts/UIConfigContext.jsx:137-149`, `docs/ui.md:748` |
| F4 | All 4 client surfaces share one Tailwind config (`client/tailwind.css`, imported by each entry CSS). Nextcloud renders the full `App` (gets theme + custom CSS). Office task pane and browser extension render `OfficeApp` without `UIConfigProvider`, so they appear **not** to load `theme.css` / custom CSS at all (to be confirmed by the UI designer). | `client/tailwind.css:1-20`, `client/office/taskpane-entry.jsx`, `client/extension/sidepanel-entry.jsx`, `client/nextcloud/full-app-entry.jsx`, `client/src/features/apps/components/AppProviders.jsx:39` |
| F5 | iFinder searchbar has a clean semantic token set: `--ifs-*` colour, typography (Lato, rem-based per BITV 11.7), radius, spacing. Primary = green `hsla(130,48%,35%)`, secondary teal. Customers override the same variables in `searchbar-theme/app/theme/css/custom-overrides.scss`. | `ifinder/webapp/searchbar/app/styles/properties/css-*.css`, `ifinder/webapp/searchbar-theme/` |
| F6 | iFinder has **no dark mode**, but has an **Enhanced Accessibility** mode (`.ifs-enhanced-accessibility`, toggle in the profile menu since 6.8/6.9). iHub has light/dark/auto and no enhanced-contrast mode. | `searchbar/app/styles/a11y/_ally.scss:97+`; iFinder `docs/releases/6.9.0/features/features-apps.adoc`; `client/src/hooks/useDarkMode.js` |
| F7 | Since iFinder 6.9.1 iFinder shows iHub in a frame (app bar entry + start-page teaser) and sends `mode=auto` by default. iHub can therefore render **dark inside a light-only iFinder shell**. | `ihub-apps/docs/iFinder-Integration.md` "iHub inside iFinder"; `searchbar/app/js/services/ihub/iHubConfig.ts:187`, `components/views/AppIHub/` |
| F8 | Both products are converging functionally: iFinder 6.9 iAssistant Workspace (side panel, sources panel, document skills, running tasks, smart collections as context) vs iHub 5.7 (workspace pane, sources panel, skills, projects from iFinder smart collections, iAssistant as model). Same concepts, two visual languages. | iFinder `docs/releases/6.9.0/*apps*.adoc`; iHub `docs/releases/5.7.1/features.md`, `5.6.2` |
| F9 | Fonts: iHub Inter; iFinder Lato. Radius: iHub Tailwind defaults; iFinder 6/8/12 px. Focus colour: iHub indigo; iFinder `hsl(198,70%,35%)`. | `client/tailwind.css` `@theme`; `css-typography.css`, `css-radius.css`, `css-color.css` |
| F10 | Languages: iHub ships EN/DE only; iFinder searchbar ships 28 locales. | `shared/i18n/`, `searchbar/app/i18n/` |

Consequence: **"re-skin with tokens" is not a config change in iHub today; it first requires making the UI token-driven** (F1). That single fact drives effort and sequencing below.

---

## 1. Why align

### Who sees both products
1. **iHub inside iFinder (frame)** — iFinder ≥ 6.9.1 + iHub ≥ 5.7: users move between iFinder search, iFinder's own iAssistant chat, and iHub's chat in one browser tab, one app bar. Highest pain; growing with every iFinder 6.9 rollout.
2. **iFinder/iAssistant inside iHub (sources)** — iHub's `ifinder` and `iassistant` integrations: iFinder Search app, iAssistant model, search-profile picker, Sources panel with iFinder documents, "Open in iHub" from iFinder hits (`docs/iFinder-Integration.md`). Users see iFinder documents and iAssistant answers rendered in iHub's style, then click a deep link into iFinder's style.
3. **Customers running both side by side** — same tenant, same SSO (shared OIDC / token exchange, `concepts/2026-10-29 Shared OIDC Provider for iFinder (Token Exchange).md`), separate URLs. Sold as "one IntraFind platform" (README.md:13 "unified platform of search, knowledge-based answers and creative AI applications").
4. **OEM / white-label** — partners and large customers rebrand both. Today that means two unrelated theming systems (`--ifs-*` SCSS overrides vs `ui.json` + custom CSS), maintained twice, drifting on every upgrade.
5. **Pre-sales / demos** — IntraFind demos both; mismatch reads as "two acquisitions bolted together".

### Problems the mismatch causes
- **Perceived quality / trust**: an indigo, Inter, dark-capable chat inside a green, Lato, light-only frame (F7) looks like a third-party widget. For an AI product, "is this ours / is this safe" matters.
- **Two chats for one backend**: iAssistant answers look and behave differently in iFinder's iAssistant view vs iHub's chat (citations, sources cards, feedback, legal/AI notice). Users must relearn; support must document both.
- **Accessibility inconsistency**: iFinder's Enhanced Accessibility toggle does not reach the iHub frame; iHub's dark mode does not exist in iFinder. For BITV/BFSG tenders, the combined product must hold up as one UI.
- **Branding cost**: customers brand iFinder once (`custom-overrides.scss`) and then re-do it in iHub across 4 places (F2), with no effect from `theme.*` (F1) and nothing on Office/extension (F4).
- **Docs and screenshots**: two visual vocabularies in sales decks, manuals and release notes.

---

## 2. Goals and non-goals

### Goals (MoSCoW)
- **Must**: iHub can look like an IntraFind product: iFinder colour roles, typography, radius, focus style, semantic colours, in light mode — on all 4 surfaces.
- **Must**: one brand source of truth in iHub admin (fixes F1/F2): set the brand once, every surface follows.
- **Must**: zero regression for existing installs on upgrade (customer `ui.json`, custom CSS, screenshots) unless an admin opts in.
- **Must**: WCAG 2.2 AA in light, dark and (new) enhanced-contrast for the new preset; axe baseline in `tests/e2e/accessibility.spec.js` does not get worse.
- **Should**: iHub inside iFinder follows iFinder's light mode, language and enhanced-accessibility setting.
- **Should**: shared-concept components (sources/citations, iAssistant answer, feedback, AI-use notice, workspace pane) follow the same interaction and visual pattern in both products.
- **Should**: "Import iFinder theme": an admin pastes the `:root { --ifs-… }` block from their iFinder `custom-overrides.scss` and iHub maps it.
- **Could**: shared design-token source consumed by both repos.
- **Won't (this programme)**: see non-goals.

### Explicit non-goals
- Not merging codebases or frameworks (React/Tailwind/Vite vs TypeScript/Handlebars/SCSS/Webpack, Maven monorepo).
- Not rewriting iHub's 5.7 chat layout (centred column, calm composer, workspace pane — shipped in 5.7.1); we align details, not structure.
- Not removing iHub's dark mode. We design an IntraFind dark variant (iFinder has none).
- Not breaking `ui.json` themes or `customStyles.css` for existing installs; no silent default change.
- Not adding iFinder's 28 languages to iHub.
- Not re-skinning the iHub **admin** UI in phase 1–3 (it has its own `admin-*` tokens and an ongoing rework: `concepts/admin-ui-rework-2026-11/`). It inherits tokens later.
- Not changing iFinder's look (beyond the small embed parameters asked of the iFinder Apps team).

---

## 3. Constraints

| Area | Constraint | Source |
|------|------------|--------|
| Customer theming (iHub) | `ui.json` theme/header/pwa, `customStyles.css` (class-name based), `contents/` overrides survive upgrades; never edit `server/defaults` per install | `docs/customization.md`, `docs/ui.md` |
| Customer theming (iFinder) | `--ifs-*` overrides in `searchbar-theme`; customers expect their iFinder brand, not IntraFind green, inside the frame | `searchbar-theme/app/theme/css/custom-overrides.scss` |
| White-label | Product name, tagline "by IntraFind", logo all configurable (`product.*` i18n keys, `header.logo`); the IntraFind preset must not hard-wire IntraFind marks | `shared/i18n/en.json` `product`, migration `V274__brand_product_name_references.js` |
| 4 surfaces | Web, Office add-in (own Appearance setting following Outlook theme, fluid root font size), browser extension, Nextcloud embed. Same Tailwind config, different providers (F4). Teams/Office/Nextcloud use the classic header | `client/office/office.css`, `docs/outlook-add-in.md:427`, `docs/ui.md:160` |
| Accessibility | iHub targets WCAG 2.2 AA, EN 301 549, BITV 2.0, BFSG; axe in CI; jsx-a11y lint. iFinder: BITV-driven rem typography, 3:1 control borders, focus 3:1, Enhanced Accessibility | `docs/accessibility.md`, `.github/workflows/accessibility.yml`, `_ally.scss`, `css-color.css` comments |
| Contrast check (quick math) | iFinder green `#2E843D` on white ≈ 4.7:1 (passes AA text, barely); on iHub dark bg `#1a1a2e` ≈ 3.7:1 (fails text). An IntraFind dark palette needs its own lighter green | computed from `css-color.css` and `ui.json` |
| i18n | Every new label EN + DE (`shared/i18n/en.json`, `de.json`); German strings are ~30% longer (sidebar, chips) | `docs/localization.md` |
| Docs & screenshots | 123 PNGs in `docs/assets`; screenshots via `scripts/docs-screenshot.mjs`, light theme; release-note screenshots never overwritten | ihub `CLAUDE.md` "Writing Docs", `docs/documentation-guidelines.md` |
| PR evidence | Each visible PR adds/updates a walkthrough; colours → `dark` look, texts → `de` look, layout → `phone` | `docs/walkthroughs.md`, `tests/walkthrough/kit.js` |
| Config change process | New/changed fields in `ui.json` need a Flyway migration in `server/migrations/` (latest V275) **and** the same change in `server/defaults/` (enforced by `server/tests/migrations-defaults-current.test.js`) | ihub `CLAUDE.md` "Config Migrations" |
| Release cadence | iHub patch releases frequently (5.7.1 → 5.7.11); iFinder minors quarterly, patches every 1–2 weeks (`release-6.x`) | `docs/releases/`, ifinder `AGENTS.md` |
| Telemetry | A preset-adoption signal must use a closed label set (`classic`/`intrafind`/`custom`) via `server/telemetry/metrics.js` | `docs/observability-guidelines.md` |

---

## 4. Options

### (A) Re-skin iHub with iFinder tokens only
Introduce semantic tokens in iHub, map them to iFinder values, ship as a preset. No component/pattern changes.
- **Pros**: smallest change; mostly CSS. Tailwind v4 `@theme` lets us redefine the existing `--color-indigo-*` ramp (already overridden in `client/tailwind.css`) to `var(--ih-brand-*)`, re-colouring all ~2,400 uses **without renaming classes**, so customer custom CSS keeps working (F3). Also finally makes `theme.*` work (F1). Fixes Office/extension by loading the same tokens there.
- **Cons**: colours and font only; iAssistant answers, sources cards, app bar, buttons, density still differ. `blue-*` uses mix "primary" and "info" meaning and need a manual pass. "Indigo" classes carrying the brand is technical debt.
- **Effort**: S–M for iHub (≈ 3–5 dev weeks incl. contrast work, dark variant, 4 surfaces, walkthroughs). No iFinder work.

### (B) Re-skin + align shell and chat patterns
(A) plus pattern alignment where users meet both products: answer/citation/source-card look, iAssistant-specific affordances, feedback, AI-use notice, app bar/brand mark in frame, button/input/chip shapes, radius, density, focus ring, enhanced-contrast mode; embed handshake (mode, enhanced accessibility).
- **Pros**: fixes what users actually notice (F7, F8); tangible "one product" feel in the frame; components get a semantic token layer that makes later (C) cheap.
- **Cons**: touches components shipped in 5.7.1; needs UX decisions per pattern (whose pattern wins); more walkthrough/screenshot churn; small iFinder asks (default `mode=light`, pass enhanced-accessibility param).
- **Effort**: M–L (≈ 8–12 dev weeks iHub + designer time; ≈ 1 week iFinder Apps team).

### (C) Shared design-token package consumed by both
One token source (e.g. W3C design-token JSON) published as an npm package; generates `--ifs-*` for iFinder and the iHub Tailwind `@theme`; a customer brand file themes both.
- **Pros**: single source of truth long-term; OEM/white-label brand once for both; prevents drift.
- **Cons**: cross-team governance, versioning across two release trains and two build systems (Vite vs Webpack/Maven), iFinder customer `custom-overrides.scss` contract must not break; iFinder has no dark tokens; highest coordination cost before any user sees a change.
- **Effort**: L–XL (≈ 1–2 quarters, two teams), mostly non-visible.

### Recommendation: **B, built so that C is a later extraction, not a rewrite**
- Do A's token layer first (it is the prerequisite for everything and unblocks the existing broken `theme.*` promise).
- Name iHub's semantic tokens after iFinder's roles (primary, primary-light, secondary, font-standard/light, border, control-border, focus, semantic success/info/warning/error) so the mapping to `--ifs-*` is 1:1 and a shared package later only replaces the source of values.
- Then align the few patterns users see in both products (sources/citations/iAssistant answer, frame chrome, focus/contrast), not the whole UI.
- Decide on C at the end of phase 3 with the iFinder Apps team, based on how often the mapping needed manual updates.

---

## 5. Rollout plan

### Theme preset strategy
- New `ui.json` field `theme.preset`: `"classic"` (today's look, indigo/Inter) | `"intrafind"` (iFinder roles, Lato, iFinder radius/focus, designed IntraFind dark variant) | `"custom"` (preset values overridden by admin colours).
- Admin: **Admin → UI Customization → Theme & styles** gets a preset picker with live preview (light/dark/enhanced) and "Import iFinder colours" (paste `:root` block). Aligns with the planned single **Branding** tab in `concepts/admin-ui-review-2026-11/06-customization.md` §6 — coordinate, do not build a parallel UI.
- Migration (new `V2xx__add_theme_preset.js`): existing installs get `preset: "classic"` written explicitly (no visual change). Fresh installs: defaults keep `classic` until phase 4 decides; then `server/defaults/config/ui.json` switches to `intrafind` (the migration only fills an absent field, so defaults-current test stays green — verify with the `create-migration` skill).
- Development gating: a preview flag in `features.json` (Preview category, `concepts/2026-02-19 Preview Features UI Design.md`) hides the `intrafind` option until phase 3 is complete.
- Embed: when iFinder frames iHub, iFinder can request the preset and accessibility state via URL (`embed=true` already keeps settings tab-local, `docs/embed-mode.md`). Whether a frame may override the admin's preset is an open question (Q5).

### Phases and milestones
| Phase | Scope | Visible? | Exit criteria |
|-------|-------|----------|---------------|
| **0 Discovery** (2 wks) | Brand decision (Q1); token mapping table `--ifs-*` ↔ iHub roles; designers' audits; survey of customer `customStyles.css` selectors (support/PS); confirm F4 on Office/extension | No | Signed-off mapping table + preset spec; list of patterns for phase 3 |
| **1 Token foundation** (3–4 wks) | Semantic tokens in `client/tailwind.css`; remap `indigo-*` ramp and primary `blue-*` uses to tokens (no class renames); `theme.*` drives tokens; `header.defaultColor`/`pwa.themeColor` derive from brand when unset; load theme + custom CSS in Office/extension; `classic` values = today's pixels | **No** for defaults (pixel-identical classic) | Visual regression diff ≈ 0 on walkthrough screens; axe baseline unchanged |
| **2 IntraFind preset** (3–4 wks, behind preview flag) | `intrafind` preset light + dark + enhanced-contrast; Lato bundled (licence: SIL OFL, check `REUSE.toml`); radius/focus; Import iFinder colours; admin preview; migration | Opt-in only | WCAG AA contrast table for all three modes; walkthroughs `dark`, `de`, `phone`; EN/DE strings |
| **3 Pattern alignment** (4–6 wks) | Sources/citation cards, iAssistant answer view, feedback, AI-use notice, frame chrome (no double headers), focus ring, chips; iFinder asks: default `iHub.params.mode=light`, pass enhanced-accessibility param | Yes, under `intrafind` preset; classic gets only neutral fixes | Usability test (frame scenario) passes; iFinder 6.10/6.11 ticket(s) merged |
| **4 GA + default decision** (1 release) | Remove preview flag; decide fresh-install default; docs + screenshots; decide on option C | Yes | Release notes + breaking-change entries published; go/no-go on C |

### What counts as a breaking change for admins (ihub `CLAUDE.md` "Release Changelog": removes something, changes a default/access/approvals, or needs an admin to act)
- Switching the **fresh-install default** preset to `intrafind` → breaking (changes a default).
- Any change to existing installs' look without opt-in → breaking; avoided by migration writing `classic`.
- **`theme.*` colours starting to take effect** (phase 1): installs that set them earlier (when they did nothing) will suddenly change colour → treat as breaking with **Affects you if** / **What to do** / **If you do nothing**.
- Renaming/removing Tailwind classes or DOM structure that custom CSS targets → breaking; avoided in phases 1–3 by keeping class names.
- Deprecating/removing `header.defaultColor` or `pwa.themeColor` → breaking; ask the user before adding any compat shim (ihub `CLAUDE.md` "Breaking Changes").
- New font download (Lato) — not breaking, but operator note if a CSP/proxy restricts font hosting (self-hosted, so likely none).

### Release-note needs
- `docs/releases/next/features.md`: "UI Customization: choose the IntraFind look" (admins), "iHub inside iFinder follows iFinder's light mode and accessibility setting" (admins/users), "Office add-in and browser extension follow your brand colours" (admins) — via `/document-feature`, ≤120 words, **For:** label line, screenshots to `docs/assets/screenshots/releases/`.
- `docs/releases/next/breaking-changes.md`: theme colours now apply (phase 1, if any visible effect); default preset change (phase 4).
- Docs: update `docs/ui.md` (Theme Configuration), `docs/admin-ui.md:528`, `docs/iFinder-Integration.md` "iHub inside iFinder", `docs/embed-mode.md`, `docs/accessibility.md`; refresh screenshots only when a preset is shown (classic screenshots stay valid).
- iFinder side: `docs/releases/{version}/apps/` AsciiDoc entry for the changed `iHub.params` default (`/document-release`).

### Success metrics
- **Token coverage**: share of colour utilities in shared components resolved through tokens → 100 % for brand/surface/text/border/focus by end of phase 1 (lint rule or grep check in CI).
- **Zero regression**: no customer-reported theming break after upgrade (support tickets tagged theming) for two patch releases after phase 1.
- **Accessibility**: axe violations ≤ baseline; contrast table passes AA in light/dark/enhanced for `intrafind`.
- **Adoption**: share of installs with the iFinder integration enabled that use `intrafind` (gauge `ihub.ui.theme_preset` labelled `classic|intrafind|custom`, per observability rules) — target ≥ 50 % within two minors of GA.
- **Branding effort**: steps to brand iHub (today ~21, `06-customization.md` T1) → ≤ 5 with import.
- **Perceived consistency**: moderated test, frame scenario (search in iFinder → ask in iHub → open source): "felt like one product" ≥ 4/5; SEQ for "find the sources" equal in both.
- **Sales/PS**: fewer custom-CSS PS hours per combined deployment (PS estimate before/after).

### Risks
| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|-----------|
| Customer custom CSS breaks (F3) | M | H | Keep class names; remap via variables; collect selectors in phase 0 |
| Dormant `theme.*` values wake up (F1) | M | M | Detect non-default `theme.*` at migration, write `preset: "custom"` vs `"classic"` deliberately; release-note breaking entry |
| iFinder green fails contrast in dark/large surfaces | H | M | Separate dark palette; contrast badge in admin (planned `ColorField`) |
| iFinder customers have their own brand, so "IntraFind preset" in frame still mismatches | H | M | "Import iFinder colours"; later shared token file (C) |
| Scope creep into the 5.7 chat redesign | M | M | Phase 3 limited to the agreed pattern list; classic unaffected |
| Two release trains drift (iFinder quarterly) | M | M | iFinder asks are small URL-param changes; iHub tolerates missing params |
| Screenshot/doc churn | H | L | Classic stays default until phase 4; refresh screenshots once |
| Lato licensing/REUSE | L | L | OFL text in `LICENSES/`, glob in `REUSE.toml` |
| Office/extension theming exposes new auth/config fetch | L | M | Reuse existing `/configs/ui` call (already used by sidepanel per `sidepanel-entry.jsx:17`) |

### Open questions for stakeholders
1. **Which "IntraFind look"?** iFinder's default green product theme, or the IntraFind corporate identity (navy `rgb(0,53,87)` already in iHub's `header.defaultColor`; red used in document-template placeholders)? Marketing/brand owner to decide.
2. Should the iFinder-framed iHub default to iFinder's look regardless of the iHub admin's preset (frame wins), or always follow the iHub admin?
3. Should fresh installs default to `intrafind` (breaking default change) or stay `classic`?
4. Is the iFinder Apps team willing to (a) default `iHub.params.mode` to `light` until iFinder has dark mode, (b) pass the Enhanced Accessibility state, (c) co-own a token package (option C) — and in which 6.x?
5. May a frame URL select a preset (`theme=intrafind`), or is that a server-side decision only?
6. Does the iHub admin UI follow the preset, or keep its own `admin-*` palette?
7. Which iAssistant patterns win when the two products differ (citation badges, source cards, feedback, legal notice)? UX designer to propose; product to arbitrate.
8. Do OEM partners need a preset that carries **no** IntraFind marks (logo, tagline "by IntraFind")?
9. Office add-in: does the preset override Outlook-theme-following Appearance, or only colours within it?
10. Do we commit to an "enhanced accessibility" mode in iHub for all users (not only in the frame)? It is a BITV selling point for iFinder already.

---

## Files relied on
- iHub: `README.md`; `CLAUDE.md`; `client/tailwind.css`; `client/office/office.css`; `client/office/taskpane-entry.jsx`; `client/extension/sidepanel-entry.jsx`; `client/nextcloud/full-app-entry.jsx`; `client/src/shared/contexts/UIConfigContext.jsx`; `client/src/hooks/useDarkMode.js`; `client/src/features/apps/components/AppProviders.jsx`; `server/routes/themeRoutes.js`; `server/defaults/config/ui.json`; `server/defaults/config/features.json`; `docs/ui.md`; `docs/customization.md`; `docs/admin-ui.md`; `docs/accessibility.md`; `docs/iFinder-Integration.md`; `docs/ifinder-iassistant-admin-guide.md`; `docs/iFinder-Quick-Reference.md`; `docs/embed-mode.md`; `docs/outlook-add-in.md`; `docs/walkthroughs.md`; `docs/releases/5.7.1`–`5.7.11`, `5.6.2`, `5.5.0`, `next/`; `concepts/2026-02-26 Theming and Branding System.md`; `concepts/Theme-Color-Implementation-Plan.md`; `concepts/admin-ui-review-2026-11/06-customization.md`; `concepts/2026-02-19 Preview Features UI Design.md`; `shared/i18n/en.json`.
- iFinder: `AGENTS.md`; `.agents/ARCHITECTURE.md`; `.agents/Team-Apps.md`; `ifinder/webapp/searchbar/app/styles/properties/css-color.css`, `css-typography.css`, `css-radius.css`, `css-spacing.css`; `searchbar/app/styles/a11y/_ally.scss`; `searchbar/app/js/components/AiAssistantOverFlow/` (iAssistantView and subcomponents); `searchbar/app/js/services/ihub/iHubConfig.ts`; `searchbar/app/js/components/views/AppIHub/`; `searchbar/app/i18n/`; `ifinder/webapp/searchbar-theme/README.adoc`, `app/theme/css/custom-overrides.scss`; `docs/releases/6.8.0`, `6.9.0`, `6.9.1`.
