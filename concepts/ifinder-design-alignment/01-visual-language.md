# Appendix A: Visual language (UI designer brief)

Visual design audit.
Author role: UI (visual) designer. Date: 2026-12-10.

Path abbreviations used below:

- `IH` = the ihub-apps repository root
- `SB` = `ifinder/webapp/searchbar/app` in the ifinder repository
- `IA` = `SB/js/components/AiAssistantOverFlow/iAssistantView`

The tags **[read]** and **[inferred]** mark where a statement comes from. **[read]** means I saw it in the code. **[inferred]** means it is my reasoning and has not been checked in a browser.

---

## Executive summary

1. **iFinder has no dark mode.** No stylesheet in the searchbar reacts to `prefers-color-scheme` or `[data-theme]`. Teams sets `data-theme` (`SB/features/Teams/Teams.ts:62-65`), but no CSS reads it. **[read]** Every dark value in section 4 is therefore new design work. I derived it from iFinder's grey ramp (hue 210, saturation 7-14 %) and its green.
2. **The customer theme in `ui.json` changes almost nothing today.** `server/routes/themeRoutes.js:35-44, 61-71` turns `theme.primaryColor` and the other theme keys into `--ih-primary`, `--ih-bg` and similar variables. Not one file in `IH/client/src` reads an `--ih-*` variable (rg: 0 hits). **[read]** The only colour a customer controls is `header.defaultColor`, and that applies only to the classic top header (`Layout.jsx:152-153, 316`). `docs/ui.md:707` says the theme colours "affect the entire application". They do not. This is a real opportunity: the new token layer can be the first thing that makes customer theming work.
3. **Migration effort is driven by hard-coded Tailwind colours.** I counted 25,660 palette-colour utilities in 1,304 JS/JSX files. 14,974 of them (58 %) are in `features/admin`. 10,690 are `dark:` variants. The only semantic tokens are `admin-*` (551 uses in 111 files). **So remap the palette first, then migrate component by component.** Redefining `--color-indigo-*`, `--color-gray-*` and `--color-slate-*` in `@theme` reskins about 75 % of the UI without changing any class names.
4. **Key visual differences:**
   - Accent: indigo `#4f46e5` vs green `#2e843d` (`hsla(130,48%,35%)`).
   - Neutrals: Tailwind's blue-grey vs iFinder's flatter grey.
   - Font: Inter vs Lato. iFinder switches font *families* to change weight.
   - Corners: iFinder is rounder on large containers (16 px starters, 25 px search field) and tighter on controls (6 px).
   - Shadows: iFinder uses three softer elevation levels.
   - Focus: iFinder uses a 2 px *inset* ring in a teal focus colour; iHub uses an indigo outline or ring.
   - Chat question bubble: green tint with a square bottom-right corner in iFinder; neutral grey pill in iHub.
   - Citations: iFinder uses a green-tint inline chip with a 4 px radius; iHub uses an indigo round pill.
5. **iFinder's own palette has AA gaps that we should not copy:**
   - Primary text on `primary-light` is 4.17:1. This is the ghost-button hover.
   - `semantic-success` text on white is 4.20:1.
   - `semantic-info` (3.29:1) and `semantic-warning` (3.52:1) are fine for icons, but not for text.
   - The sample theme `searchbar-theme/app/theme/css/custom-overrides.scss` has drifted: it still has `font-color__lightest: grey-400` (3.75:1) and `focus-color: hsl(198,38%,83%)`.

   The proposed tokens fix all of these.
6. **Font recommendation: adopt Lato, with one technical change.** Use a single `Lato` family with real weights 400, 500, 600 and 700, served as woff2. Do not copy iFinder's one-family-per-weight approach. iHub uses `font-medium` 1,863 times. Lato as iFinder ships it has no 500 weight, so the browser would draw all of these as regular. Keep Inter in the fallback stack, and add a `theme.fontFamily` option for customers.

---

## 1. Token inventory side by side

### 1.1 Colour

All iFinder values are in `SB/styles/properties/css-color.css`. I converted the HSL values to hex with a script.

| Role | iFinder token (line) | Value | iHub today (file:line) | Value |
|---|---|---|---|---|
| Page background | `--ifs-page-color-background` (2) | `#ffffff` | `Layout.jsx:221` `bg-white dark:bg-gray-900` | `#fff` / `#111827` |
| Primary | `--ifs-primary-color` (4) | `hsl(130 48% 35%)` = **#2e843d** | `tailwind.css:46` `admin-accent`, `:66` indigo-600 | **#4f46e5** |
| Primary hover | `__hover` (5) | `#2a7937` | indigo-700 (`tailwind.css:67`) | `#4338ca` |
| Primary active | `__active` (6) | `#256a31` | indigo-800 | `#3730a3` |
| Primary light (selection, hover, query bubble) | `-light` (8), `-light__active` (10), `-lightest` (11) | `#ebf4ec`, `#c0ddc5`, `#f5faf6` | indigo-50 / 100 | `#eef2ff`, `#e0e7ff` |
| Secondary | `--ifs-secondary` (13), `-light` (15) | `#32808f`, `#ebf2f4` | none (ui.json `accentColor` `#10b981` is not used) | n/a |
| Neutral ramp | `--ifs-grey-25 … 900` (18-33) | 25 `#f9fafa`, 50 `#f4f5f6`, 75 `#eef0f1`, 100 `#e1e3e5`, 200 `#b5bbbf`, 300 `#979ea5`, 400 `#7c858d`, 450 `#656d76`, 500 `#6a727c`, 550 `#5d656f`, 600 `#5c6570`, 700 `#3e444c`, 800 `#292e33`, 900 `#14171a` | Tailwind `gray-*` (default v4 oklch ramp, not overridden) and some `slate-*` | gray-50 `#f9fafb` … 900 `#111827` |
| Body text | `--ifs-font-color__standard` → grey-700 (51) | `#3e444c` | `text-gray-900` / `gray-800` (markdown: `App.css:318`) | `#111827` / `#1f2937` |
| Strong text | `__dark` → grey-900 (53) | `#14171a` | gray-900 | `#111827` |
| Muted text | `__light` → grey-600 (54), `__lighter` → 550 (55) | `#5c6570`, `#5d656f` | gray-500 / 600 | `#6b7280`, `#4b5563` |
| Placeholder | `__lightest` → grey-450 (57) | `#656d76` (5.25:1) | `tailwind.css:109-112` gray-400 | `#9ca3af` (**2.54:1, fails 1.4.3**) |
| Disabled text | `__disabled` → grey-200 (58) | `#b5bbbf` | gray-400 / opacity-50 | mixed |
| Decorative border | `--ifs-border-color` → grey-100 (42) | `#e1e3e5` | `tailwind.css:105` gray-200, `admin-border` | `#e5e7eb` |
| Control border (1.4.11) | `--ifs-control-border-color` → grey-500 (45) | `#6a727c` (4.87:1) | admin: `admin-control-border` = gray-500 (`tailwind.css:87`). End-user composer: `border-gray-300` (`ChatInput.jsx:1100`) | `#6b7280` / `#d1d5db` (**1.47:1**) |
| Focus | `--ifs-focus-color` (75) | `hsl(198 70% 35%)` = **#1b7298** | `ring-indigo-500` (419 uses), `admin-accent` outline (`App.css:173`) | `#6366f1` / `#4f46e5` |
| Links | none global. Hit titles `--ifs-hit-title` (60), sources `--ifs-source-title` (61), visited (62) | `#0c3c9d`, `#0052cc`, `#681daa` | `.markdown-content a` indigo-600 / 400 (`App.css:435-441`) | `#4f46e5` / `#818cf8` |
| Search-term highlight | `--ifs-keyword-highlight` (100), used by `mark` (`ifs.scss:91-101`, bold) | primary at 15 % (≈ `#e0ede2`) | citation passage: yellow 18 % (`StreamingMarkdown.css:211-221`) | `rgba(250,204,21,.18)` |
| Success | `--ifs-semantic-success` (82), `__dark` (83) | `#008f40`, `#00662c` | green-100 / 800 (Badge) | Tailwind green |
| Info | `semantic-info` (85), `__dark` (86), `__light` (87) | `#2799be`, `#1e7794`, `#eef8fc` | blue-100 / 800 | Tailwind blue |
| Warning | `semantic-warning` (89) | `#f1521e` (orange-red) | amber-100 / 800 | Tailwind amber |
| Error | `semantic-error` (91), `__dark` (92), `__light` (93) | `#d1000e`, `#9e000b`, `#fff0f1` | red-500 / 600 / 100 | Tailwind red |
| Star / favourite | `--ifs-star-selected` (94) | `#ffb700` | `text-yellow-500` (`AppCard.jsx:62`) | `#eab308` (v4 oklch) |
| Tag background | `--ifs-tag-bg-color` (66) | `hsl(215 20% 93%)` = `#eaedf1` | gray-100 | `#f3f4f6` |
| Modal scrim | `--ifs-modal__wrapper-background-color` (104) | `hsla(0,0%,80%,.7)`, a **light** scrim. On mobile, grey-550 at .7 (`shared/Dialog/_dialog.scss:4-12`) | `Modal.jsx:99` `bg-gray-600/50`, a **dark** scrim | |
| Brand header | none (white chrome) | | `ui.json header.defaultColor` `rgb(0,53,87)` (IntraFind navy) | classic header only |

**Dark mode.**

- iFinder: none. **[read]**
- iHub: complete. It uses `@custom-variant dark` on `[data-theme='dark']` (`tailwind.css:31`), sets it before first paint (`index.html:104-140`) and has 10,690 `dark:` colour classes. The admin area has hand-tuned dark values such as `admin-accent-fg-dark #818cf8` at 4.92:1 on gray-800 (`tailwind.css:54-56`).

### 1.2 Typography

| | iFinder (`SB/styles/properties/css-typography.css`) | iHub |
|---|---|---|
| Family | `LatoLatinWeb, Arial, Helvetica, sans-serif` (line 16). **Each weight is its own family**: `LatoLatinWebSemibold` (17), `LatoLatinWebBold` (18), with woff files only (lines 1-14). There is no italic and no 500 weight, and the files cover the Latin subset only. | `Inter` via `IH/client/public/fonts/Inter Web/inter.css` (21 faces, woff2, `font-display: swap`), loaded in `index.html:146`. `body` falls back to `'Inter var'` when variable fonts are supported (`index.html:164-168`). Tailwind `--font-sans` starts with Inter (`tailwind.css:71-73`). Mono: JetBrains Mono (`:74-76`). |
| How weight is set | Changing `font-family`, e.g. `font-family: var(--ifs-font__semi-bold)` (`_app-starter-common.scss:29`). `font-weight` stays `normal`. | `font-weight` utilities: medium 1,863, semibold 588, bold 116, normal 45. |
| Base size | `--ifs-font-base: 1rem` (line 22). Body text `--ifs-font-size__standard` = **14 px** (23). | `text-sm` (14 px) 3,469 uses. `text-xs` (12 px) 1,868 uses. |
| Size scale | xsmall 10, small 12, standard 14, medium 16, large 18, xlarge 20, xxlarge 22 (lines 23-29) | Tailwind xs 12, sm 14, base 16, lg 18, xl 20, 2xl 24, 3xl 30 (lg 278, 2xl 84, xl 53, base 83 uses) |
| Line height | Answer text 170 % (`IA/.../Answer/_answer.scss:48`). Query bubble 1.7 (`_article.scss:67`). Composer `14px * 1.7` (`_ai-assistant-search.scss:6-8`). Markdown body 1.3 (`presentation/markdown.scss:9`). | Tailwind defaults (sm = 20/14 ≈ 1.43). Composer 1.5 (`ChatInput.css:19`). |
| Headings | Starter title: semibold, `clamp(16px, 2vw, 22px)`, line-height 1 (`_app-starter-common.scss:27-34`). Markdown h1 1.5em, h2 1.2em with rules above and below, both semibold. h1 colour = secondary (`markdown.scss:2, 22-34`). | Markdown h1 `text-2xl font-bold`, h2 `text-xl`, h3 `text-lg` (`App.css:325-335`) |

### 1.3 Radius

| iFinder (`css-radius.css`) | iHub usage (rg counts) |
|---|---|
| `--ifs-border-radius` 6 px (line 3): buttons, inputs, modals | `rounded-md` 6 px: 775 |
| `--ifs-radius-s` 4 (6): citation chip, starter profile | `rounded-sm` 4 px: 514. Bare `rounded` 4 px: 167 |
| `--ifs-radius-m` 8 (7), `__section` 8 (4): conversation starter, source cards | `rounded-lg` 8 px: 932 |
| `--ifs-radius-l` 12 (8): iAssistant composer (`_ai-assistant-search.scss:19`), iHub teaser buttons | `rounded-xl` 12 px: 132 |
| `--ifs-radius-xl` 16 (9): starter cards (`_app-starter-common.scss:4`), query bubble (`_article.scss:62`) | `rounded-2xl` 16 px: 12 (the composer, `ChatInput.jsx:1097`) |
| `--ifs-radius-max` 999 (10): avatars | `rounded-full`: 464 |
| Ad hoc: search field 25 px (`Searchbar/_searchbar.scss:16`), pill button 25 px (`css-components.css:83-86`), chip 12 px (`Chip/_chip.scss:6`) | user bubble 20 px (`ChatMessage.css:36`) |

**Takeaway:** the scales are almost the same. The difference is in how each side applies them. iFinder's controls use 6 px (`rounded-md`), its large surfaces use 12-16 px, and its search field is a capsule.

### 1.4 Spacing

- iFinder: `css-spacing.css:3-9` sets xs 4, s 8, m 12, l 16, xl 24, 2xl 32, 3xl 48. Layout gaps in `css-layout.css:25-34` are 4/6/8/12/14/16/24. The 6 and 14 are off the 4-px grid.
- iHub: the Tailwind 4-px scale.
- **Both use the same 4-px grid**, so no change is needed. Note that `w-18` (72 px) for the iHub rail (`AppSidebar.jsx:614`) equals iFinder's `--ifs-app-bar-width: 72px` (`css-layout.css:40`).

### 1.5 Elevation and shadows

- iFinder (`SB/styles/mixins/_effects.scss`):
  - `elevation1` (34-38): `0 1px 3px rgba(0,0,0,.08), 0 1px 2px rgba(0,0,0,.14)`. Used on cards and starters.
  - `elevation2` (40-45): 1/3 plus `0 10px 15px -5px .08` and `0 7px 7px -5px .07`. Used on the search field and popovers.
  - `elevation3` (47-52): the same with a 20/25 px blur. Used on modals.
  - All shadows are neutral black at 7-14 % alpha.
- iHub: Tailwind `shadow` 362, `shadow-sm` 140, `shadow-lg` 67, `shadow-xl` 37, `shadow-md` 27. AppCard uses `shadow-lg` → `hover:shadow-xl` (`AppCard.jsx:144`). Modal uses `shadow-xl` (`Modal.jsx:107`).
- **Takeaway:** iFinder's shadows are flatter. Map sm → e1, md/lg → e2, xl → e3.

### 1.6 Borders

- iFinder separates two kinds of border. Decorative borders use grey-100 at 1.29:1. Control borders use grey-500 at 4.87:1, a deliberate choice for WCAG 1.4.11 (`css-color.css:44-45`). Its separators are often drawn with box-shadow (`_effects.scss:80-103`).
- iHub makes the same separation **only in admin**, through `[data-surface='admin']` rules (`App.css:44-66`). End-user controls use gray-300 at 1.47:1. The composer shows this (`ChatInput.jsx:1100`).

### 1.7 Icons

| | iFinder | iHub |
|---|---|---|
| Set | Own icon font plus SVGs. 125 SVGs in `SB/js/components/shared/IconFont/svgs`, 24×24, filled outlines. Names like `arrow-back-up` and `adjustments-check` and the 2-unit round-capped stroke geometry match **Tabler Icons** with stroke 2. **[inferred from names and paths]** | `@heroicons/react` 2.2.0, outline (stroke 1.5) plus solid (`Icon.jsx:6-77`) |
| Default size | 18 px (`--ifs-default-icon-size`, `css-layout.css:46`). Compact 16 (47). Hit area 26 (48). Effective stroke about 1.5 px. | xs 12, sm 16, **md 20**, lg 24, 2xl 48 (`Icon.jsx:513-519`). Effective stroke at md about 1.25 px. |
| Colour | Muted `font-color__light` (grey-600). Primary when selected. | gray-500 / indigo-600 |

**Takeaway:** Heroicons at 20 px look thinner and lighter than iFinder's Tabler-style icons at 18 px. Two options: switch to `@tabler/icons-react` (stroke 2 at 24 px, or 1.75 at 20 px) behind the existing `Icon` component, or keep Heroicons and render the default at 18 px. Swapping the set is contained, because every icon goes through `Icon.jsx`.

### 1.8 Motion

- iFinder has no motion tokens. Durations are ad hoc: 100-800 ms with `ease` / `ease-in-out`, and 200-300 ms opacity fades are the most common (`transition: opacity 300ms ease-in-out` ×4). Skeleton shimmer is 5 s (`services/loaders/skeletonLoader/templates/_skeletonLoading.scss:55`). I found no `prefers-reduced-motion` handling in the searchbar SCSS I sampled. **[inferred from sample]**
- iHub: 150 ms `cubic-bezier(.4,0,.2,1)` in admin (`App.css:658-667`), `duration-200` / `300`, `animate-workspace-in` 220 ms ease-out (`tailwind.css:150-161`). Global `prefers-reduced-motion` (`App.css:676-686`), `prefers-contrast` (688) and `forced-colors` (702) blocks.
- **Takeaway:** keep iHub's motion and accessibility media queries. Add tokens `--if-duration-fast: 150ms`, `--if-duration: 200ms` and `--if-ease: cubic-bezier(.4,0,.2,1)`.

### 1.9 Focus indicator

- iFinder: `outlineAlly` is `box-shadow: inset 0 0 0 2px var(--ifs-focus-outline)` (`_effects.scss:149-152`). It is applied globally to all focusable elements (`styles/a11y/_ally.scss`). Focus `#1b7298` is 5.38:1 on white and 4.70:1 on grey-75. On a primary button it is only 1.15:1 against the green fill, so iFinder switches the focused primary button to a light background (`css-components.css:56-59`).
- iHub: `ring-2 ring-indigo-500` with `ring-offset`, and the admin uses an outline (`App.css:173-201`).
- **Recommendation:** keep iHub's outer ring with offset, because it is more robust than an inset ring on filled controls. Colour it with the iFinder focus teal.

---

## 2. Visual differences by component

| Component | iFinder / iAssistant | iHub today | Alignment action |
|---|---|---|---|
| **Primary button** | 36 px high, 6 px radius, 14 px Lato, label padding 18 px, white on green, hover `#2a7937` (`css-components.css:10-59`, `Button/_button.scss:1-74`) | Usually `px-4 py-2 rounded-md bg-indigo-600 text-white` (about 36-40 px), font-medium | Token `bg-primary hover:bg-primary-hover`. Use a 36 px height and 6 px radius in one shared `Button` component. iHub has **no shared Button component** in `shared/components`. Add one. |
| **Secondary / default button** | Filled grey-50 `#f4f5f6`, text grey-600, hover text grey-700, pressed grey-100. **No border** (`css-components.css:16-35`). `--contour` variant has a grey-200 border (`_button.scss:182-185`). | `border border-gray-300 bg-white text-gray-700 hover:bg-gray-50` | Switch to the filled-subtle look. Keep a border only where the button must be found by its edge. |
| **Ghost / icon button** | Transparent; hover grey-50. Primary ghost hover: green text on `primary-light` (**4.17:1, below AA**). | `p-2 rounded-lg hover:bg-gray-100` | Hover `bg-subtle`. Use `primary-hover` text (4.80:1) where the label is green. |
| **Pill button** | 32 px, radius 25 (`css-components.css:83-86`) | `rounded-full` chips and pills | Map to `rounded-full`, h-8. |
| **Search field** | Capsule (25 px radius), 1 px control border grey-500, `elevation2`, padding 5 (`Searchbar/_searchbar.scss:11-17`) | `SearchModal` / `SmartSearch` with Tailwind rounded-lg | Capsule for the global search pill. |
| **Chat composer** | 12 px radius, 1 px grey-500 border, **grey-75 fill** `#eef0f1`. When focused: white fill plus 2 px **primary** outline (`_ai-assistant-search.scss:17-37`). Send button: 32 px square, grey-700 fill. Disabled: grey-400 (3.28:1 vs grey-75) (135-160). Stop button: grey-800 (189-201). | 16 px radius, white fill, gray-300 border (1.47:1), `focus-within:ring-2 ring-indigo-500`. Send: indigo-500 with white icon (4.47:1); processing: red-500 (`ChatInput.jsx:1097-1100, 1522-1529`) | Use a 12 px radius, `bg-sunken` at rest, `bg-surface` when focused, and a `border-control` border (fixes 1.4.11). Make the send button neutral dark (`bg-fg`) so it differs from the green primary actions. Make the stop button neutral, not red. |
| **Input / textarea** | 36 px, 6 px radius, grey-500 border, label 12 px grey-600 above, helper and error text 12 px, invalid → 1 px error outline (`Input/_input.scss`) | Admin only (`App.css:44-66`). End-user forms vary. | A shared `Field` look from tokens. Extend the admin control rule to the end-user surface. |
| **Chips / tags** | 24 px high, 12 px radius, 12 px text, grey-50 fill, grey-600 text, no border. Inverted variant: white plus grey-600 border (`Chip/_chip.scss`). | `Badge.jsx` tones on Tailwind 100 / 800 pairs, `rounded-full`. Source pill: white, gray-300 border (`AnswerSources.jsx:146`). | The neutral chip becomes `bg-subtle text-fg-muted h-6 rounded-xl text-xs`. Badge tones map to the semantic tokens. |
| **Cards: app tiles vs starters** | Starter container: grey-50 fill, 1 px grey-100 border, **16 px radius**, padding 32/16, no shadow (`_app-starter-common.scss:2-7`). Conversation-starter profile: white, 4 px radius, `elevation1`, hover grey-50 (`_conversation-starter.scss:22-41`). The iHub teaser in iFinder: neutral 40 px buttons, 12 px radius, grey-20 border (`starters/IHub/_ihub.scss:58-74`). | `AppCard.jsx`: white, `rounded-lg`, `shadow-lg hover:shadow-xl`. A **solid per-app colour block** (`app.color`) with a white icon fills the top 96 px or the left 80 px (106-110). Compact variant: shadow-sm (40). | Biggest visual change. Use a neutral surface card with a 12 px radius and `elevation1`. Put the app colour only in a 40 px rounded icon tile (white icon on the app colour, checked ≥ 3:1), not in a full-bleed block. Keep the app colour, because customers set it per app. |
| **Header / top bar** | White, 58 px iAssistant header, 16 px semibold title, grey-600 icons, hover primary-light (`AiAssistantHeader/_ai-assistant-header.scss`). Desktop has no coloured top bar; the app bar sits on the left. | With the sidebar: no top bar on desktop; mobile 48 px white bar (`Layout.jsx:251`). Classic header: 64 px **brand-coloured** (`rgb(0,53,87)` default) with white text (`Layout.jsx:316-318`). | Already close in sidebar mode. The classic header stays customer-coloured. Leave it. |
| **Sidebar / app bar** | 72 px rail. Active app: **4 px left primary marker** plus primary text, not a filled tile (`views/AppBar/_app-bar.scss:91-140`). Thread list: grey-50 panel; the selected row is white with an inset 4 px primary marker and semibold text (`AiAssistantThread/_work-space-thread.scss:99-104`, "not by colour alone"). | 72 px rail, gray-50. Active = `bg-indigo-50 text-indigo-600 rounded-xl` tile (`AppSidebar.jsx:127-132`). "New" button = solid indigo tile (641). 284 px panel `w-71`, gray-50 (1177). | Use iFinder's active pattern: a 4 px primary inset marker plus a `bg-surface` row. It meets WCAG 1.4.1 better than a tint alone. The "new chat" button becomes primary green. |
| **Modals** | White, 6 px radius, `elevation3`, sizes 375/640/768/1024, title 18 px regular, **light scrim** (`js/plugins/Modal/modal.scss:5-46, 80`) | `rounded-lg shadow-xl`, `bg-gray-600/50` scrim (`Modal.jsx:99-107`) | Use an 8 px radius (12 px would also be fine), `elevation3`, and a scrim of `rgb(20 23 26 / .4)`. I recommend a darker scrim than iFinder's 80 % grey: the light one is hard to tell from page content. |
| **Popovers / dialogs** | White, 1 px grey-100 border, `elevation2`, 10 px arrow (`shared/Dialog/_dialog.scss:15-45`) | `rounded-lg border-gray-200 bg-white shadow-lg` (`ChatInput.jsx:1492`) | Same structure; change the shadow token. |
| **Chat: user turn** | Green tint `primary-light #ebf4ec`, radius `16 16 0 16` (square bottom-right "tail"), padding 16, min-height 56, line-height 1.7, max-width `min(100%, max(50%, 500px))` (`_article.scss:55-71`) | Neutral `#eef0f4`, radius 20, padding 10/16 (`ChatMessage.css:29-45`). Dark `#2b303b`. | Use `bg-primary-subtle` with the tail-corner radius. Text grey-700 on it is 8.75:1. Dark: `primary-subtle` dark (text 10.4:1). |
| **Chat: answer** | No bubble. Article padding 16. Text 14 px, line-height 170 %. Turns after the first get a **4 px primary top border** (`AiConversationBlock/_conversation_block.scss:25-28`). | No bubble (`ChatMessage.css:51-58`). Markdown gray-800, sm or base size, default leading. | Raise the line-height to 1.7 for the answer body. The rest already matches. |
| **Citations (inline)** | `cite`: 14 px, grey-600 text, `primary-light` background, **4 px radius**, padding `.05em .3em .1em`. Hover `primary-light__active` (`ifs.scss:68-77`, `Answer/_answer.scss:17-24`). | `a.source-citation`: 0.65rem, 600 weight, **round pill**, indigo-100 / indigo-700. Active = solid indigo with white text (`StreamingMarkdown.css:169-209`). | Use `bg-primary-subtle text-fg-muted rounded-sm`. Active becomes `bg-primary-subtle-strong`. Keep the iHub sizing for the superscript position. The passage highlight changes from yellow to `--if-highlight` (primary at 15 %). |
| **Source cards / list** | The title is a **blue link** `--ifs-source-title #0052cc` (6.82:1), 16 px, single line, max 258 px. 20 px file-type icon. Metadata 14 px grey-600. Hover reveals a checkbox (`SourceCard/_source-card.scss:5-130`). | A pill trigger "N results" with favicons. The list is gray (`AnswerSources.jsx:146-170, 261-390`). | Adopt the `--if-link` blue for source titles, and keep iHub's structure. iFinder file-type SVGs (`SB/styles/svgs/*.svg`: word, excel, confluence…) could be reused. Check their licence/ownership first. **[inferred: same company]** |
| **Avatars** | 32 px circle, initial in white, 700 weight, 16 px (`UserAvatar/_user-avatar.scss`). 20 px on mobile. | Various per place | Use a 32 px circle with the background from a primary-derived ramp. |
| **Badges** | No dedicated badge. Chips and `tag-bg #eaedf1` are used instead. | `Badge.jsx:10-55`: 7 tones × soft/outline, Tailwind 100/800 pairs | Keep the Badge API. Point its tones at the semantic tokens (section 4). |
| **Empty states** | `__no-item`: 14 px grey-600, centred, padding 16 (`_app-starter-common.scss:88-94`). Plus an illustration SVG (`device-sad.svg`). | Varies per page | One `EmptyState` look: a muted 48 px icon, a 16 px semibold title, and a 14 px muted line. |
| **Loading** | **Skeletons** per content type (answer, related question, entry…) on grey-75, with a 5 s shimmer (`shared/LoadingIndicator/LoadingIndicator.ts:1-24`, `_skeletonLoading.scss`). The button busy state puts a loader in the icon slot (`_button.scss:26-44`). | `LoadingSpinner.jsx:12`: 48 px `border-indigo-200 border-t-indigo-600` ring. Streaming uses `.animate-pulse` blink (`App.css:300-314`). | Use skeletons for page and list loads. Keep a smaller spinner, coloured `primary` on `primary-subtle`, for in-place actions. |
| **Toasts** | Top 3 px marker in the type colour, icon in the type colour, max 380 px (`Toaster/Toast/_toast.scss:15-45`) | `ToastHost.jsx` (Tailwind colours) | Use the same marker pattern with the semantic tokens. |

---

## 3. Hard-coded colour classes in iHub (`IH/client/src`)

Method: `rg -o` over `*.{js,jsx,css}`. Prefixes counted: bg, text, border, ring, from, to, via, fill, stroke, divide, outline, placeholder, accent, caret, decoration, shadow and ring-offset, each followed by a palette name and a shade (`-<palette>-<shade>`).

| Palette | Occurrences | Files |
|---|---|---|
| gray | 16,492 | 651 |
| indigo | 2,437 | 373 |
| red | 2,362 | 352 |
| blue | 1,095 | 155 |
| amber | 975 | 170 |
| green | 961 | 174 |
| slate | 526 | 20 |
| yellow | 290 | 54 |
| purple | 200 | 32 |
| orange / emerald / teal / sky / violet / rose / cyan | 79 / 70 / 43 / 51 / 38 / 24 / 17 | — |
| **Total** | **25,660** | out of 1,304 JS/JSX files |

More counts:

- `dark:` colour variants: **10,690**, about 42 % of the total.
- `bg-/text-/border-white|black`: 1,521.
- Semantic tokens in use: only `admin-*`, with 551 occurrences in 111 files. `--ih-*`: **0**. `var(--color-primary)`: 1, in `VoiceInput.css:75`.
- Raw hex/rgb in the 17 CSS files: 326. The largest are `AdminDocsPage.css` (93), `AppCanvas.css` (79), `auth-gate.css` (31) and `App.css` (15). Quoted hex literals in JS/JSX: 162.
- By area: admin 14,974; chat 2,460; workflows 1,424; shared 1,305; projects 992; tasks 648; apps 605; office 529; prompts 525; settings 440.
- Most-used indigo shades: `ring-indigo-500` 419, `text-indigo-600` 338, `text-indigo-400` 231, `bg-indigo-600` 181, `bg-indigo-900` 158, `bg-indigo-700` 146.
- End-user files with the most hits: `WorkflowExecutionPage.jsx` 275, `SetupWizard.jsx` 182, `ExecutionProgress.jsx` 180, `AnswerSources.jsx` 179, `ToolActivity.jsx` 151, `AppSidebar.jsx` 144, `ChatInput.jsx` 118.

**What this means for the effort:** rewriting class names by hand is not realistic as a first step. Use three phases:

1. **Phase A – palette remap. No class changes, 1 file.** In `tailwind.css`, redefine:
   - `--color-indigo-50…950` as a ramp derived from `var(--if-primary)`.
   - `--color-gray-*` and `--color-slate-*` as the iFinder grey ramp.
   - `--color-blue-*`, `--color-green-*`, `--color-amber-*` and `--color-red-*` as the iFinder semantic hues (optional).

   This changes about 75 % of all colour on screen at once, including dark mode. The existing `--color-indigo-*` override at `tailwind.css:58-69` shows this mechanism already works in the codebase.
2. **Phase B – semantic utilities in shared components.** Move about 15 shared components to `bg-surface`, `text-fg-muted`, `border-control` and `bg-primary`, which removes their `dark:` pairs. Start with `Button` (new), `Modal`, `Badge`, `AppCard`, `AppSidebar`, `ChatInput`, `ChatMessage`, `AnswerSources`, `StreamingMarkdown.css`, `LoadingSpinner` and `Layout`. Together these are about 1,300 class occurrences.
3. **Phase C – feature by feature**, driven by a lint rule that blocks new palette classes, for example `eslint-plugin-tailwindcss` `no-restricted-classnames` or a custom rg check in CI. Admin goes last; it already has `admin-*`.

**Risk of the remap:** components that use indigo as a *highlight* or *selection* colour, rather than as the brand, turn green. Examples are ephemeral-chat violet and workflow states. Purple and violet are separate palettes and stay untouched. The 10,690 dark variants were tuned for indigo. A green derived ramp needs contrast checks on the shades actually used: 300, 400, 600 and 700 on gray-800 and gray-900. Section 4 gives those values.

---

## 4. Proposed unified token set

### 4.1 Naming and layering

```
ui.json theme.*  ──server──▶  --ih-*            (customer input, /api/theme.css, already exists)
                               │
client tokens.css  ─────────▶  --if-*            (semantic, light + [data-theme=dark] defaults,
                               │                 built from --ih-* via var() + color-mix())
tailwind.css @theme ────────▶  --color-*, --radius-*, --shadow-*, --font-*  (utilities)
```

- **`--if-*`** is a shared semantic vocabulary with iFinder's `--ifs-*`. It is a different prefix, so the two never collide when iHub is embedded in or next to the searchbar. A later step could ship the same `--if-*` file to the searchbar.
- `--ih-*` stays the customer input layer. This keeps `ui.json`, `IHUB_UI__THEME__*` env overrides (`server/utils/configOverrides.js:60`) and the admin Style Editor working without changing the schema.
- **Cascade issue to fix:** `UIConfigContext.jsx:176-182` inserts `/api/theme.css` *before* the first stylesheet. Any client `:root` variable with the same name would therefore win over the customer's. Keep the names apart (`--ih-*` vs `--if-*`), as proposed. Customer `theme.cssVariables` (`themeRoutes.js:47-56`) can then override `--if-*` only if theme.css is loaded *after* the app CSS, or emits `:root:root`. Move the link to the end of `<head>` or raise its specificity.
- **Server defaults must change.** `themeRoutes.js` always emits values; for example it falls back to `#4f46e5` at lines 36-44. Because of that, a `var(--ih-primary, …)` fallback in the client never applies. Change the defaults in `themeRoutes.js`, `server/defaults/config/ui.json` and `docs/ui.md`. Installs whose `ui.json` still holds the stock indigo values need a migration (with the same change in `server/defaults`). This changes visible behaviour, so **ask the user** whether stock values should be rewritten or kept, as `CLAUDE.md` "Breaking Changes" requires.

### 4.2 Values (light and dark)

Contrast ratios come from the WCAG 2.x relative-luminance formula. They were computed with a small script during the audit; colour mixes are `color-mix(in oklab, …)`. Every dark value is a **new proposal**, because iFinder has no dark mode.

| Token | Light | Source | Dark (proposed) | Notes / contrast |
|---|---|---|---|---|
| `--if-bg` (page) | `#ffffff` | page-color-background | `#14171a` (grey-900) | |
| `--if-surface` (cards, composer focus) | `#ffffff` | white | `#1b1f22` hsl(210 12% 12%) | |
| `--if-surface-raised` (popover, modal) | `#ffffff` + shadow | | `#24292d` hsl(210 11% 16%) | elevation is shown by lightness in dark mode |
| `--if-sunken` (sidebar, starters, composer rest) | `#f4f5f6` (grey-50) | grey__lightest | `#14171a` | |
| `--if-subtle` (hover, chip, button secondary) | `#f4f5f6` / pressed `#e1e3e5` | grey-50 / 100 | `#2d3339` hsl(210 11% 20%) | |
| `--if-fg` (body) | `#3e444c` (grey-700) | font-color__standard | `#e9ebec` | 9.83 on white · 15.04 on dark bg · 13.87 on dark surface |
| `--if-fg-strong` (headings) | `#14171a` | __dark | `#f7f7f8` | 17.99 · 13.72 on raised |
| `--if-fg-muted` | `#5c6570` (grey-600) | __light | `#acb2b9` | 5.91 white · 5.42 on grey-50 · dark 7.76 on surface, 6.87 on raised |
| `--if-fg-subtle` (placeholder, meta) | `#656d76` (grey-450) | __lightest | `#979ea5` | 5.25 white · 4.81 grey-50 · 4.59 grey-75 · dark 6.12 surface, 5.42 raised |
| `--if-fg-disabled` | `#b5bbbf` | __disabled | `#5c6570` | exempt from 1.4.3 |
| `--if-border` (decorative) | `#e1e3e5` | border-color | `#3c4248` | 1.29 / 1.63: decorative only |
| `--if-border-control` (1.4.11) | `#6a727c` (grey-500) | control-border-color | `#7c858d` | 4.87 on white · 4.26 on grey-75 · dark 4.42 surface, 3.91 raised |
| `--if-primary` (fill) | `var(--ih-primary)` → `#2e843d` | primary-color | same fill `#2e843d` | white on it **4.68** (AA text). As a boundary on the dark bg: 3.84 (≥ 3) |
| `--if-primary-hover` | `color-mix(in oklab, var(--if-primary) 90%, black)` → `#277234` | ≈ __hover `#2a7937` | `color-mix(... 85%, white)` | white 5.93 |
| `--if-primary-fg` (green text, links on tint, active nav) | `#2a7937` (= __hover) | | `color-mix(in oklab, var(--ih-primary) 60%, white)` → `#85b589` | light: 5.40 white, **4.80 on primary-subtle** (iFinder's own pairing is 4.17). Dark: 7.68 bg, 7.09 surface |
| `--if-on-primary` | `#ffffff` | | `#ffffff` | |
| `--if-primary-subtle` (query bubble, selection, citation) | `color-mix(in oklab, var(--ih-primary) 10%, white)` → `#eaf3eb` | reproduces primary-light `#ebf4ec` | `color-mix(... 20%, #14171a)` → `#1b2b22` | fg on it 8.67 light / 12.41 dark |
| `--if-primary-subtle-strong` (hover, active citation) | `#c0ddc5` | primary-light__active | `#2d4d33` | fg-muted on it 4.05 (**fails for text**). Use `--if-fg` (≈ 7.4) for text on it |
| `--if-secondary` | `#32808f` | secondary | `color-mix(... 60%, white)` | 4.55 on white |
| `--if-focus` | `#1b7298` | focus-color | `#5ab9e2` | 5.38 white · 4.70 grey-75 · dark 8.12 bg, 6.62 raised. Use as an **outer** 2 px ring plus 2 px offset; it is 1.15:1 against the green fill, so it must not sit inside the button |
| `--if-link` | `#0052cc` | source-title | `#7aafff` | 6.82 · dark 7.43 |
| `--if-link-visited` | `#681daa` | hit-title-visited | `#caa0ee` | 8.96 · dark 7.72 |
| `--if-highlight` (mark, cited passage) | `color-mix(in oklab, var(--ih-primary) 15%, transparent)` ≈ `#e0ede2` | keyword-highlight | same at 25 % on dark | fg on it 8.14 |
| `--if-success` (text, icon) | `#00662c` | success__dark | `#4dcb86` | 7.15 · dark 8.06. Don't use `#008f40` for text (4.20) |
| `--if-success-subtle` | `#e8f5ee` **[new]** | | `#16291e` **[new]** | |
| `--if-info` | `#1e7794` | info__dark | `#5ebede` | 5.10 · dark 7.82. `#2799be` (3.29) is for icons only |
| `--if-info-subtle` | `#eef8fc` | info__light | `#132a33` **[new]** | info on it 4.72 |
| `--if-warning` | `#c0390c` hsl(15 88% 40%) **[new, darker]** | from semantic-warning `#f1521e` (3.52, icon-only) | `#f59047` | 5.48 · on subtle 4.93 · dark 7.08 |
| `--if-warning-subtle` | `#fef0ec` | **[new]** | `#33190f` **[new]** | |
| `--if-danger` | `#d1000e` | semantic-error | `#f76e77` | 5.65 · on subtle 5.11 · dark 5.89, on subtle 5.34 |
| `--if-danger-strong` | `#9e000b` | error__dark | | 7.72 on subtle |
| `--if-danger-subtle` | `#fff0f1` | error__light | `#43191c` | |
| `--if-star` | `#ffb700` | star-selected | `#ffb700` | icon only (1.9 on white; it needs an outline) |
| `--if-scrim` | `rgb(20 23 26 / .4)` **[new]** | iFinder uses light grey .7 | `rgb(0 0 0 / .6)` | |

Values marked **[new]** are my own picks, built from iFinder's hues. Not yet checked in a rendered UI.

**Radius:** `--radius-xs` 2, `--radius-sm` 4, `--radius-md` 6 (the control default, = `--ifs-border-radius`), `--radius-lg` 8, `--radius-xl` 12, `--radius-2xl` 16, `--radius-pill` 999. These match the Tailwind v4 defaults (sm 4, md 6, lg 8, xl 12, 2xl 16), so **no override is needed**. Alignment is a matter of *which* radius each component uses (section 2).

**Shadows:** override in `@theme`: `--shadow-sm` = elevation1, `--shadow-md` and `--shadow-lg` = elevation2, `--shadow-xl` = elevation3 (values in section 1.5). Dark: the same shadows at double alpha, plus the surface lightness steps.

**Type:** `--font-sans: Lato, Inter, ui-sans-serif, system-ui, …`. Base text 14 px (`text-sm`) is already the dominant size. Add `--leading-prose: 1.7` for answers and the query bubble.

**Motion:** `--if-duration-fast: 150ms`, `--if-duration: 200ms`, `--if-ease: cubic-bezier(.4,0,.2,1)`.

### 4.3 Wiring into Tailwind v4 (sketch, not applied)

```css
/* client/src/styles/tokens.css: semantic layer, loaded by every entry point */
:root {
  --if-primary: var(--ih-primary, #2e843d);
  --if-primary-hover: var(--ih-primary-dark, color-mix(in oklab, var(--if-primary) 90%, black));
  --if-primary-fg: color-mix(in oklab, var(--if-primary) 92%, black);
  --if-primary-subtle: color-mix(in oklab, var(--if-primary) 10%, white);
  --if-bg: #fff; --if-surface: #fff; --if-sunken: #f4f5f6; --if-subtle: #f4f5f6;
  --if-fg: var(--ih-text, #3e444c); --if-fg-muted: #5c6570; --if-fg-subtle: #656d76;
  --if-border: #e1e3e5; --if-border-control: #6a727c; --if-focus: #1b7298; --if-link: #0052cc;
  /* … semantic colours as in the table … */
}
[data-theme='dark'] {
  --if-primary-fg: color-mix(in oklab, var(--ih-primary, #2e843d) 60%, white);
  --if-primary-subtle: color-mix(in oklab, var(--ih-primary, #2e843d) 20%, #14171a);
  --if-bg: #14171a; --if-surface: #1b1f22; --if-surface-raised: #24292d; --if-sunken: #14171a; --if-subtle: #2d3339;
  --if-fg: #e9ebec; --if-fg-muted: #acb2b9; --if-fg-subtle: #979ea5;
  --if-border: #3c4248; --if-border-control: #7c858d; --if-focus: #5ab9e2; --if-link: #7aafff;
}

/* client/tailwind.css */
@theme inline {
  --color-primary: var(--if-primary);
  --color-primary-hover: var(--if-primary-hover);
  --color-primary-fg: var(--if-primary-fg);
  --color-primary-subtle: var(--if-primary-subtle);
  --color-bg: var(--if-bg); --color-surface: var(--if-surface); --color-sunken: var(--if-sunken);
  --color-subtle: var(--if-subtle);
  --color-fg: var(--if-fg); --color-fg-muted: var(--if-fg-muted); --color-fg-subtle: var(--if-fg-subtle);
  --color-line: var(--if-border); --color-line-control: var(--if-border-control);
  --color-focus: var(--if-focus); --color-link: var(--if-link);
  /* Phase A remap: legacy classes follow the brand */
  --color-indigo-50: color-mix(in oklab, var(--if-primary) 6%, white);
  --color-indigo-100: var(--if-primary-subtle);
  --color-indigo-600: var(--if-primary);
  --color-indigo-700: var(--if-primary-hover);
  /* …400/300 from mixes with white for dark-mode text… */
  --color-gray-50: #f9fafa; --color-gray-100: #f4f5f6; --color-gray-200: #e1e3e5;
  --color-gray-300: #cdd1d5; /* [new] interpolated, iFinder has no step here */
  --color-gray-400: #979ea5; --color-gray-500: #6a727c; --color-gray-600: #5c6570;
  --color-gray-700: #3e444c; --color-gray-800: #292e33; --color-gray-900: #14171a;
  --color-admin-accent: var(--if-primary);
}
```

`@theme inline` makes each utility resolve the variable chain at the element. That way `bg-primary/30` opacity modifiers (`color-mix`) and the `[data-theme=dark]` overrides keep working. Browser floor for `color-mix()` and oklab: Chrome 111, Firefox 113, Safari 16.2. Check this against the Office task-pane WebView (Edge WebView2 is fine; older Outlook on the Mac Safari engine may not be) and the Nextcloud embed. **[inferred]**

Caveat from the gray remap: iFinder's grey-600 (`#5c6570`) is *lighter* than Tailwind gray-600 (`#4b5563`). Text set in `text-gray-600` goes from 7.56:1 to 5.91:1. That still passes AA.

### 4.4 Customer theming keeps working, and starts to work properly

- `theme.primaryColor` drives the whole accent family through `color-mix`: fill, hover, text, subtle, highlight and focus ring stay separate tokens. A customer sets one colour; the system derives the rest.
- Derived contrast is not guaranteed for every colour. With IntraFind navy `#003557` as primary, the dark-mode text derivation gives 4.42:1 on the dark background, which fails. With red `#e30613`, white on the fill is 4.88 (passes). The **Admin → UI Customization → Theme & styles** editor (`StyleEditor.jsx`) should therefore compute and show contrast for white on the primary fill, `primary-fg` on the background, and the dark-mode equivalents. It should warn below 4.5, and let admins set `darkMode.primaryColor` explicitly (the key already exists).
- `theme.backgroundColor`, `surfaceColor`, `textColor` and `textMutedColor` map to `--if-bg`, `--if-surface`, `--if-fg` and `--if-fg-muted`.
- `theme.cssVariables` and `darkMode.cssVariables` remain the escape hatch, for example to set `--if-focus` or `--if-link`, once theme.css wins the cascade (see 4.1).
- Proposed new optional keys: `theme.fontFamily` (string) and `theme.radiusScale` (`compact` | `default` | `rounded`). These need a schema change, docs and a release-note entry.
- `header.defaultColor` stays as it is: the classic header only.

### 4.5 Lato or Inter?

**Recommendation: adopt Lato as the default UI font, so iHub and iFinder look like one product. Keep Inter as the first fallback.**

Conditions:

1. **Self-host** Lato 2.0 "LatoLatin" (OFL) as **woff2**, with weights 400, **500 (Medium)**, 600 and 700, plus italic 400 and 700, under one family name `Lato`. Use `font-display: swap`.
   - iFinder ships woff only, with Regular, Semibold and Bold as separate family names and no italics (`css-typography.css:1-14`).
   - Without a 500 face, iHub's 1,863 `font-medium` uses resolve to 400 by the CSS font-matching rules, and the hierarchy flattens.
   - Without italic faces, `<em>` in answers is synthesised. **[inferred]**
2. **Coverage:** "LatoLatin" covers Latin Extended only. Answers in Greek, Cyrillic or CJK fall back to the next font in the stack. Keep `Inter, system-ui` behind Lato so the fallback stays clean.
3. **Size:** Lato has a smaller x-height than Inter, so 12 px (`text-xs`, 1,868 uses) reads smaller. Check that 12 px labels stay legible, and consider 13 px for meta text in dense lists. Check before switching that Lato's `tnum` works for the `tabular-nums` counters (`ChatInput.jsx:1352`). **[unverified]**
4. **Keep the mono font** (JetBrains Mono).
5. **Customers** who brand with their own font set `theme.fontFamily`, proposed in 4.4.

If loading time or multilingual coverage matters more than looking like iFinder, keep Inter. Then align only colour, radius, elevation and component patterns. Most of the visual unity comes from those, not from the font.

---

## 5. Accessibility notes for the implementer

- Do not copy these iFinder pairings: primary text on primary-light (4.17), `#008f40` success text (4.20), info and warning hues as text (3.29 and 3.52), and the `fg-muted` on `primary-light__active` hover (4.05).
- The end-user composer border and the global placeholder colour fail today (1.47:1 and 2.54:1). The tokens fix both: `--if-border-control` gives 4.26-4.87, and `--if-fg-subtle` gives 4.59-5.25.
- Selected and active states must not rely on colour alone (WCAG 1.4.1). Copy iFinder's 4 px inset marker plus semibold text for the rail, thread list and tabs.
- Focus: an outer ring with offset in `--if-focus`. It must never sit on a primary fill without the offset.
- Keep iHub's `prefers-reduced-motion`, `prefers-contrast` and `forced-colors` blocks (`App.css:676-720`). iFinder has fewer of them.
- Run `tests/e2e/accessibility.spec.js` (axe baseline) after phase A. The remap changes contrast on every screen. The `a11y-audit` skill covers keeping that baseline honest.

## 6. Open questions and loose ends

1. Should the default iHub brand become iFinder green? Or should IntraFind navy `rgb(0,53,87)`, already the `header.defaultColor`, be the primary, with green reserved for iFinder? Navy as a fill gives white 12.75:1, but its dark-mode text derivation fails (4.42).
2. A migration for existing `ui.json` files with the stock indigo theme: rewrite them or keep them? Ask the user (breaking-change rule).
3. Switch the icon set to Tabler (to match iFinder's stroke) or keep Heroicons at 18 px?
4. iFinder's `searchbar-theme/.../custom-overrides.scss` has drifted from `css-color.css` (focus colour, `font-color__lightest`). This is worth a ticket in the iFinder repo.
5. iFinder admin-ui (`ifinder/admin-ui`) is **not** a useful reference. It uses Roboto, Bootstrap 5.1.3 CSS with 5.3.3 in package.json, `.btn-primary #72b5cc` and error `#ab0d19` (`src/main/resources/styles/bootstrap-override.css:8, 328-329`), and Glyphicons. It matches neither the searchbar nor iHub.
