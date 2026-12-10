# iHub in the iFinder family: UI design concept

Status: draft for discussion · Date: 2026-12-10 · Reviewed by: product, UX and UI design roles

## The proposal in short

iHub should look and behave like a member of the iFinder / iAssistant family, without becoming a copy and without losing what it does better.

We propose five moves:

1. **An "IntraFind" theme preset.** It uses iFinder's colours, Lato, its shapes and its focus ring, and adds a matching dark mode. Admins choose it in **Admin → UI Customization → Theme & styles** (`theme.preset`). Existing installs keep today's look ("Classic") until an admin switches.
2. **A token layer first.** Today iHub hard-codes its colours, so the customer theme colours in `ui.json` have no visible effect. Semantic tokens fix that, and they are what the preset runs on.
3. **The same screen layout as iFinder:** an icon rail, then a panel for the current area, then the content, then an optional right panel. Inside iFinder, iHub keeps its chat panel, so users can reach their apps and recent chats again.
4. **Inside iFinder, iHub takes iFinder's colours live.** iFinder sends its current design tokens to the iHub frame, including every customer override. When an admin changes iFinder's styling, the embedded iHub changes with it, without a second configuration in iHub.
5. **iAssistant's answer patterns:** a tinted question bubble, an answer marked "AI-generated", a toolbar that is always visible with thumbs feedback, green citation chips, and one "+" or "/" command menu.

We recommend building it in five phases (see [Roadmap](#roadmap)). Phase 1 changes nothing visible and fixes customer theming on the way. The visual concept with a switchable mockup (today, IntraFind light, IntraFind dark) and before-and-after components is in [visual-concept.html](visual-concept.html); open it in a browser.

Detailed briefs:

- [Appendix A: Visual language](01-visual-language.md): tokens, values and contrast, component differences, migration of colour classes.
- [Appendix B: Layout and interaction](02-ux-patterns.md): navigation, home page, chat, panels, accessibility, target UX specification.
- [Appendix C: Product framing](03-product-framing.md): why, goals, constraints, options, rollout, metrics, risks.
- [Appendix D: Host theme bridge](04-host-theme-bridge.md): how iHub inside iFinder takes iFinder's colours live, including protocol, mapping, security and tests.

## What we found

| # | Finding | Evidence |
|---|---|---|
| 1 | **The customer theme colours do nothing.** The server turns `theme.primaryColor` and the other theme keys into `--ih-*` variables, but no client file reads them. Only `header.defaultColor` reaches the screen. `docs/ui.md` says the colours "affect the entire application". | `server/routes/themeRoutes.js:35-71`; 0 hits for `var(--ih-` in `client/` |
| 2 | **The theme stylesheet loads in the wrong order.** `/api/theme.css` is inserted *before* the app CSS, so an app variable with the same name would override the customer's value. | `client/src/shared/contexts/UIConfigContext.jsx:176-182` |
| 3 | **Colours are hard-coded everywhere.** 25,660 palette classes in 1,304 files: gray 16,492, indigo 2,437, red 2,362, blue 1,095. 58 % sit in the admin UI. Semantic tokens: 551 `admin-*` uses. | `client/src/**` |
| 4 | **Two visual languages.** iFinder: green `#2e843d`, Lato, neutral grey cards, light shadows, 6 px controls, inset focus ring. iHub: indigo `#4f46e5`, Inter, app-coloured cards with `shadow-lg`, round grey buttons. | `searchbar/app/styles/properties/*.css`; `client/tailwind.css` |
| 5 | **Inside iFinder, iHub has no navigation.** iFinder opens iHub with `header=false, sidebar=false`, and iHub shows its sidebar only together with the header. Users cannot get to another app, a recent chat or "New chat". | `ifinder/.../searchbar/app/js/default-config.js:872`; `Layout.jsx:144` |
| 6 | **iHub can turn dark inside a light iFinder.** iFinder sends `mode=auto`, and iFinder itself has no dark mode. | same config; UI brief §1 |
| 7 | **The same features look different.** Both products have sources panels, skills, running tasks and chat history, each in its own style. The chat header (seven round buttons vs. title plus kebab menu), feedback (stars vs. thumbs) and the "+" menu differ most. | UX brief §3 |
| 8 | **Office and the browser extension seem not to load customer theming.** They render without `UIConfigProvider`. To be confirmed in phase 0. | PM brief §0 |

## Design principles

1. **One family, not a clone.** Same colours, type, shapes, layout and answer patterns. iHub keeps its own features: dark mode, run activity, the workspace pane, compare, canvas, voice, incognito.
2. **Calm surfaces, green as a signal.** Grey and white carry the layout. The primary colour marks the main action, the current place and the user's own words. No coloured card fills, no heavy shadows.
3. **Tokens, not classes.** Every colour, radius, shadow and font comes from a named role. Customers change the role, and every surface follows.
4. **Accessibility is not traded for looks.** Every pair meets WCAG 2.2 AA in light, dark and high-contrast modes. Where iFinder's own values fail, we do not copy them.
5. **No surprises for existing customers.** The new look is opt-in. Custom CSS that targets today's classes keeps working.

## Target look

### Colour

One primary colour drives the whole accent family through `color-mix`. The preset sets it to iFinder green; a customer can set their own.

| Role | Today (iHub) | IntraFind preset, light | IntraFind preset, dark (new) |
|---|---|---|---|
| Primary fill (main button, active marker) | indigo `#4f46e5` | `#2e843d` (white text 4.68:1) | `#2e843d` |
| Primary text (links on tint, active nav) | indigo-600/700 | `#2a7937` (5.40:1) | `#85b589` (7.68:1) |
| Primary tint (question bubble, citations, selection) | gray `#eef0f4`, indigo-50 | `#eaf3eb` | `#1b2b22` |
| Body text | gray-900 | `#3e444c` (9.83:1) | `#e9ebec` |
| Muted text | gray-500/600 | `#5c6570` (5.91:1) | `#acb2b9` |
| Placeholder | gray-400 (2.54:1, **fails**) | `#656d76` (5.25:1) | `#979ea5` |
| Page / surface | white, gray-50 | `#ffffff` / `#f4f5f6` | `#14171a` / `#1b1f22` |
| Decorative border | gray-200 | `#e1e3e5` | `#3c4248` |
| Control border | gray-200/300 (1.47:1 on the composer, **fails**) | `#6a727c` (4.87:1) | `#7c858d` |
| Focus ring | indigo ring | `#1b7298`, 2 px outer ring + 2 px offset | `#5ab9e2` |
| Link | indigo | `#0052cc` | `#7aafff` |
| Success / info / warning / danger | Tailwind green/blue/amber/red | `#00662c` / `#1e7794` / `#c0390c` / `#d1000e` | `#4dcb86` / `#5ebede` / `#f59047` / `#f76e77` |

All dark values are new, because iFinder has no dark mode. They follow iFinder's grey hue (210) and green. Full table with every role: [Appendix A §4.2](01-visual-language.md#42-values-light-and-dark).

### Type

- **Lato**, as in iFinder, with Inter and the system font as fallbacks for scripts Lato's Latin subset lacks (Greek, Cyrillic, CJK).
- Self-host it as woff2 under one family name, with 400, 500, 600 and 700 plus italics. iFinder ships only Regular, Semibold and Bold as woff. Without a 500 weight, iHub's 1,863 `font-medium` uses would render as regular.
- Base size 14 px (already iHub's main size). Scale 12 / 14 / 16 / 18 / 20 / 22. Answers and the question bubble use line height 1.7, like iAssistant.
- An optional `theme.fontFamily` lets customers set their own font.

### Shape, depth and icons

- **Radius:** controls 6 px, cards and menus 8–12 px, starter cards and bubbles 16 px, search and pills fully round. Tailwind's default scale already matches; only the radius each component uses changes.
- **Shadows:** iFinder's three soft levels (7–14 % black) replace `shadow-lg/xl`. In dark mode, lighter surfaces show depth.
- **Icons:** stay with iHub's set for now, at 18–20 px. Switching to iFinder's Tabler-style icons is a separate decision (see Decisions).
- **Loading:** skeletons for content that has a known shape, the spinner only for short actions.

### Components

| Component | Today | Target |
|---|---|---|
| Buttons | No shared component; indigo fills, round grey icon buttons | One `Button`: 36 px high, 6 px radius. Primary = green fill; secondary = grey-50 fill, no border; ghost for toolbars |
| Composer | White box, 16 px radius, light border, indigo send | Grey-75 fill at rest, 12 px radius, control border; white with a 2 px primary outline when focused; dark grey 32 px send button |
| Question (user turn) | Neutral grey pill, 20 px radius | Primary tint, radius 16/16/4/16, line height 1.7, hidden "You said:" for screen readers |
| Answer | No header; toolbar appears on hover | Small header marked "AI-generated"; toolbar always visible on the latest answer and on touch devices |
| Citation | Indigo round pill | Primary-tint chip, 4 px radius |
| Feedback | 5 stars opening a modal | Thumbs up records at once; thumbs down opens a small anchored popover for a comment |
| App card | Whole block in the app colour, `shadow-lg` | Neutral surface, 12 px radius, app colour only on a 40 px icon tile, no shadow until hover |
| Sidebar active item | Indigo tinted tile | 4 px primary marker + semibold text + light tint |
| Modal | `bg-gray-600/50` scrim | Darker neutral scrim, largest shadow level, 12 px radius |
| Chat header | Up to seven 40 px grey circles | Editable chat title, two ghost buttons (Share, Sources), kebab menu for the rest |

### Layout

```
┌──────┬────────────────┬──────────────────────────────────────┬──────────────────┐
│ Rail │ Area panel     │ Page header: title · Share · Sources · ⋮                │
│ 72px │ 280px          ├──────────────────────────────────────┤ Right panel      │
│      │ + New chat     │        Chat column, max 720 px        │ 360–960 px       │
│ Home │ Search         │        (left of centre when the       │ Sources (n)      │
│ Chat │ Apps (favs)    │         right panel is open)          │ Context          │
│ ...  │ Recents        │                                       │ Artifacts        │
│      │  Today         │        ┌ Composer ───────────────┐    │                  │
│ Help │  Yesterday     │        │ context chips           │    │                  │
│ 👤   │ All chats      │        │ [+] text …        [send]│    │                  │
└──────┴────────────────┴──────────────────────────────────────┴──────────────────┘
```

- **Rail (72 px, like iFinder's app bar):** Home, Chat, Projects, Tasks, Library; then links to iFinder Search and Workspace from config; at the bottom Admin, Help (new), notifications and the account menu. Dark mode and language move into the account menu.
- **Area panel (280 px, collapsible):** the content of the current area. In Chat: New chat, search, favourite apps, recent chats grouped by date, All chats. In Admin: today's admin navigation, so admin uses the same shell.
- **Chat:** column up to 720 px (iFinder 680, iHub 768 today). The right panel keeps iHub's resize, full screen, F6 and skip link, and gets iFinder's tab names.
- **Home:** keeps the greeting and the default app's composer, then two starter cards side by side (Apps, Recent chats), plus an optional "Search with iFinder" card.
- **Inside iFinder:** a new hosted mode (`embed=true&mode=family`) hides iHub's rail, brand and account controls, because iFinder's rail is already there, but keeps the area panel. This needs a small change in iFinder's `iHub.params`.

### Inside iFinder, iFinder's styling wins

Customers style iFinder by overriding about 80 `--ifs-*` design tokens in one `:root` block (`searchbar-theme/app/theme/css/custom-overrides.scss`). The browser therefore knows iFinder's final colours, and the embedded iHub can use them:

1. iHub, in the frame, tells iFinder it is ready.
2. iFinder reads its computed `--ifs-*` values, its font, and its Enhanced Accessibility setting, and sends them to the iHub frame with `postMessage`, addressed only to iHub's origin.
3. iHub accepts the message only from an allowed host origin. It validates every value: colours must be valid CSS colours, and `url()` and stray CSS are refused. It then maps the values onto its own tokens, which carry iFinder's role names, so the mapping is one line per role.
4. iFinder sends again when its styling or the accessibility setting changes. The embedded iHub follows without a reload.

Two safeguards apply:

- **Readability.** If a customer colour would make text unreadable, iHub falls back to a derived value for that one role.
- **Admin control.** The iHub admin can switch the bridge off under **Admin → Integrations → iHub in another site** (`embedAuth.hostTheme`), and can still pin single values with `cssVariables`.

iFinder needs about 100 lines in its iHub view; no customer theme has to change. Details: [Appendix D](04-host-theme-bridge.md).

Full specification with sizes, states and keyboard behaviour: [Appendix B, Target UX](02-ux-patterns.md#target-ux-for-ihub).

### What must not get worse

Dark mode; run activity and adding instructions while an answer runs; the workspace pane (resize, full screen, mobile sheet, F6, skip link); cited sources and the answer-basis badge; the layered AI notices; full-width answers for tables and code; copy formats, export, sharing, canvas, compare, incognito and voice; the single screen-reader announcer and the axe baseline.

### Accessibility fixes that come with it

- Hidden sender labels on messages ("You said:", "AI-generated answer").
- `aria-label` on the copy, copy-options and magic-prompt buttons, which have only a `title` today.
- The feedback dialog gets `role="dialog"`, a dark style, and inline errors instead of `alert()`.
- No text below 12 px (several are 9–11 px today).
- Collapsed and overlaying panels become `inert`, as in iFinder.
- Placeholder and control-border contrast reach AA (they fail today).

## Theming and customers

- `ui.json` gets `theme.preset`: `classic` (today's look), `intrafind`, or `custom`.
- A migration writes `classic` for existing installs, or `custom` where non-default `theme.*` values are set. The same default goes into `server/defaults/`.
- One `primaryColor` derives the whole accent family. The Style Editor shows a contrast warning when a derived value fails. For example, IntraFind navy `#003557` gives dark-mode text at only 4.42:1.
- `theme.css` loads after the app CSS, so customer values win. `cssVariables` stays the escape hatch.
- Office and the browser extension load the same theme as the web app.
- The preset carries no IntraFind marks (logo, "by IntraFind"), so white-label partners can use it.
- An admin can paste the `:root` block from their iFinder overrides to import their iFinder colours.

## Roadmap

| Phase | What ships | Visible? | Size |
|---|---|---|---|
| 0. Discovery | Brand decision; `--ifs-*` → iHub role mapping; survey of the selectors customers use in custom CSS; confirm Office/extension theming | No | 2 weeks |
| 1. Token foundation | Semantic tokens in `tailwind.css`; Tailwind's indigo and gray ramps point at the tokens (no class renames); shared components use tokens; `theme.*` takes effect; `theme.css` order fixed; Office and extension load theming; accessibility fixes above; lint rule against new palette classes | Only the accessibility fixes. Classic stays pixel-identical on walkthrough screens | 3–4 weeks |
| 2. IntraFind preset (preview) | Light, dark and enhanced-contrast variants; Lato; Style Editor preset picker with live preview and iFinder colour import | Opt-in | 3–4 weeks |
| 3. Pattern alignment | Answer header and toolbar, thumbs feedback, citation chips, one command menu, chat header, right-panel tabs; hosted mode and host theme bridge inside iFinder (with the iFinder Apps team) | Yes | 4–6 weeks |
| 4. Shell and home | Rail + area panel; admin in the same shell; starter cards; one shared app card | Yes | 3–4 weeks |
| 5. General availability | Remove the preview flag; decide the fresh-install default; update docs and screenshots; decide on a shared token package with iFinder | Yes | 1–2 weeks |

Every phase with a visible change adds a walkthrough under `tests/walkthrough/` (light, dark, German, phone where the layout changes) and a release-note entry in `docs/releases/next/`. Phases 1–2 add a gauge `ihub.ui.theme_preset` with the closed label set `classic | intrafind | custom`.

**Why not just recolour (option A) or a shared package first (option C)?** Recolouring alone leaves the differences users notice most (navigation inside iFinder, the chat header, feedback, citations). A shared package needs both teams and both release trains before anything is visible. We name iHub's tokens after iFinder's roles, so a shared package later only swaps where the values come from. Comparison: [Appendix C §4](03-product-framing.md#4-options).

## Decisions needed

| # | Question | Recommendation | Who |
|---|---|---|---|
| 1 | Which colour is "IntraFind": iFinder product green, or corporate navy `rgb(0,53,87)` (iHub's current `header.defaultColor`)? | iFinder green for the product; navy stays available as a custom primary | Product, marketing |
| 2 | Should fresh installs default to the IntraFind preset? This is a breaking default change. | Yes, at phase 5, with a breaking-change release note | Product |
| 3 | Thumbs feedback changes the stored data (today a 1–5 scale). Store up = 5, down = 1, or add a new field? | Store 5 / 1 so reports keep working; keep stars behind an app setting | Product, analytics |
| 4 | `theme.*` colours that customers set earlier start to take effect in phase 1. Accept, or reset them in a migration? | Accept, announce as a breaking change with "If you do nothing" | Product |
| 5 | Inside iFinder, whose look wins: iFinder's, or the iHub admin's preset? | **Decided: iFinder's.** The host theme bridge carries iFinder's current styling into iHub; the iHub admin can switch it off | Product, iFinder Apps team |
| 6 | Will the iFinder Apps team send `mode=family`, keep the sidebar on, and send the host theme and Enhanced Accessibility state (Appendix D)? In which 6.x release? | Ask for 6.10 | iFinder Apps team |
| 7 | Icons: switch to iFinder's Tabler-style set, or keep Heroicons at 18 px? | Keep Heroicons now; revisit with a shared package | UI design |
| 8 | Does the admin UI follow the preset? | Tokens yes (phase 1); layout in phase 4 | Product |
| 9 | Should every user get an enhanced-contrast mode, not only inside the frame? | Yes, in the account menu | UX |

## Risks

- **Custom CSS breaks.** Mitigation: no class or DOM renames; the selector survey in phase 0.
- **Dormant theme colours suddenly apply.** Mitigation: decision 4 and a release note.
- **Green fails contrast in dark mode.** Mitigation: separate dark values, checked in CI.
- **Customers who override iFinder classes rather than tokens.** Those changes do not reach iHub through the bridge. Mitigation: iFinder's theme project already steers customers to tokens; see Appendix D, open question 3.
- **A host colour that makes iHub unreadable.** Mitigation: the contrast guard in the bridge.
- **The 5.7 chat layout gets reopened.** Mitigation: phase 3 changes components, not the chat's structure.
- **Many screenshots go stale.** Mitigation: the preset is opt-in until phase 5; docs screenshots change once.
