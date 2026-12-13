# Appendix B: Layout and interaction (UX designer brief)

Audit date: 2026-12-10. 
Paths: `IH` = `client/src` in ihub-apps, `IF` = `ifinder/webapp/searchbar/app` in the ifinder repository.

## Executive Summary

The two products already share more than it looks. Both have a 72 px icon rail
(`--ifs-app-bar-width: 72px` in `IF/styles/properties/css-layout.css`, `w-18` in
`IH/shared/components/AppSidebar.jsx:614`). Both have a list of past chats beside the
chat, and both use a "+" composer menu. Both care about accessibility: iFinder documents
WCAG/BITV in code comments, and iHub has an announcer, F6 regions and focus traps.

The differences that make them feel like two products:

1. **Shell model.** iFinder has a fixed 72 px rail for the product areas plus a panel
   (300 px, collapsible) that belongs to the current area. iHub has one sidebar that is
   either a 284 px panel or a 72 px rail, never both. Product areas (apps, chats,
   projects, tasks) and content (favourite apps, recent chats) are mixed in that one
   column.
2. **Embedding.** iFinder opens iHub in an iframe with `header=false, sidebar=false,
   footer=false` (`IF/js/default-config.js:872-875`). In `IH/shared/components/Layout.jsx`,
   `showSidebar` requires `showHeader`. So inside iFinder, iHub has **no navigation at
   all**: no apps, no recent chats, no new chat. Of everything here, this hurts the
   "one family" feeling most.
3. **Brand colour.** iHub's admin theme `primaryColor` is turned into `--ih-primary` by
   `server/routes/themeRoutes.js:36`, but the client never uses that variable (0 uses).
   Instead the client hard-codes indigo 2,406 times. iFinder uses green
   (`--ifs-primary-color: hsla(130,48%,35%)`) and the Lato font; iHub uses indigo and
   Inter. So today iHub cannot be given the family colour.
4. **Chat details.** The chat header, feedback (stars vs thumbs), when the answer
   toolbar is visible, the column width and where it sits, the side panel, and "/" vs
   "+" pickers all differ.

Target: one shell grammar for both products (**rail → area panel → content → optional
right panel**), one chat anatomy, one set of tokens. iHub keeps its dark mode, workspace
pane, run activity, AI-Act notices and accessibility work.

---

## 1. Information architecture and navigation

### iFinder searchbar
- **App bar (rail, 72 px)**: `IF/js/components/views/AppBar/app-bar.hbs`.
  - Top `<nav aria-label=app-navigation>`: Home (start page) and Search, then the
    configured `appBar` entries: Workspace/iAssistant (`sb_iassistant`), Smart
    Collections (`sb_smartcollections`) and iHub (`sb_ihub`, lightbulb icon). The default
    list is in `IF/js/default-config.js:187-207`.
  - Bottom: notification bell, help button, avatar menu.
  - Icon buttons have tooltips on the right and `aria-current="page"` (`AppBar.ts:59-64`).
  - Search stays **disabled until a search has results** (`disableSearchApp:
    !StateGetter.getResults()`). This is an odd state; iHub should not copy it.
  - Mobile (< 480 px, `_css-break-points.scss`): the settings move into a fixed top bar
    (`--ifs-mobile-header-height: 64px`), and the app bar becomes a bottom bar
    (`--ifs-mobile-app-bar-height: 60px`).
- **Area switching**: `AppMain.ts` swaps one view element (`app-search`,
  `app-ai-assistant-workspace`, `app-smart-collection`, `app-ihub`, `app-start-page`).
  The rail always stays.
- **Area panels**:
  - Search uses a three-column layout (`AppSearch/AppBody/body-wrapper.hbs`): filters
    310 px | results 310–900 px | context panel 400 px, or 50 px when collapsed. The
    header is 85 px and holds the searchbar.
  - The Workspace (`AppAiAssistantWorkSpace/app-ai-assistant-work-space.hbs`) has a
    thread panel (300 px, `--ifs-workspace-thread-panel-width`). It contains the title,
    a collapse button, "+ New chat" and the history grouped by date. Collapsed, it
    leaves a toolbar with expand and "+". `viewPanel.ts` makes the collapsed panel
    `inert` and the covered content `inert` while it overlays (≤ 800 px).
- **iAssistant inside search**: a floating button that opens an overflow panel
  (`AiAssistantOverFlow/ai-assistant-over-flow.hbs`). It shows a badge with the number
  of documents.

### iHub
- `/` redirects (`IH/App.jsx:366`) to `/start`, `/apps`, a CMS page or an app; the admin
  chooses which.
- **Sidebar** (`AppSidebar.jsx`, documented in `docs/ui.md:130`):
  - Expanded, 284 px (`w-71`):
    - brand, then **New chat** (the primary button, which goes to the start page), a
      search toggle and a Create (+) menu;
    - nav: Browse all apps, Scheduled tasks, Projects, configured links;
    - **Apps** (collapsible, favourites first, star toggle, "All apps (n)");
    - **Recents** (5 chats, rename/delete on hover, unseen and running markers, "All chats");
    - footer: account, language, dark mode.
  - Collapsed, a 72 px rail: logo/home, expand, New chat, search, apps, chats, tasks,
    projects, library, links, up to N app shortcuts, and at the bottom dark mode and
    account.
- **Mobile**: a 48 px top bar (`Layout.jsx`, `md:hidden h-12`) opens the sidebar as a
  drawer (`role=dialog`, `aria-modal`).
- **Admin** has its own layout and sidebar with "Back to iHub" (`features/admin/components/AdminSidebar.jsx`).
  The main sidebar is hidden on `/admin`.
- Workflows and agents are created only in Admin. Prompts and skills are under "Library" (`/prompts`).
- **Embedded/legacy header** (Teams, Office, Nextcloud, `sidebar=false`): a coloured top
  bar with links (`Layout.jsx`, the third branch). It uses a per-app `headerColor`.

### Findings
| # | Finding | Evidence |
|---|---------|----------|
| N1 | In iHub, product areas and content share one column. The rail and the panel are two states of one thing. iFinder separates "where am I" (rail) from "what is in this area" (panel). | `AppSidebar.jsx:614` (rail) vs `:1177` (panel); `app-bar.hbs` + `app-ai-assistant-work-space.hbs` |
| N2 | Inside iFinder, iHub has no navigation: `header=false` also turns off the sidebar. A user who opens one app from the iFinder start page cannot reach another app or their chats, except through the app's back button (`ChatHeader.jsx:91`). | `Layout.jsx` `showSidebar = … && showHeader && …`; `IF/js/default-config.js:872` |
| N3 | iHub's account, help and notifications sit in the panel footer. iFinder puts them at the bottom of the rail. iHub has no help entry. | `AppSidebar.jsx:1156`; `app-bar.hbs:60-66` |
| N4 | iHub has no link to iFinder Search or Workspace, while iFinder has an iHub entry. The family link works in one direction only. | `default-config.js:203` |
| N5 | "New chat" in iHub leads to the start page. In the iFinder Workspace it opens an empty conversation in place. Both are fine, but the label promises the second. | `docs/ui.md:138` |

## 2. Start / landing experience

- **iFinder** (`views/AppStartPage/app-start-page.hbs`, `_app-start-page.scss`):
  - The page is up to 1215 px wide. It has a logo (40 px), a hidden h1, and a heading
    and intro that are hidden (`display:none !important`, APPS-1364).
  - Then **starter cards**, two per row when wider than 850 px:
    - **SearchStarter**: icon, title, a help (?) button that opens a "read more" modal,
      a sub-header, the searchbar, and recent searches.
    - **WorkspaceStarter**: the same structure with the iAssistant input and recent conversations.
    - **iHub teaser** (`starters/IHub/ihub.hbs`), full width: an app button per
      configured app, and "Go to iHub".
    - **ConversationStarter** lists profiles with a "Start" button each.
  - Footer: the version.
  - The Workspace home (`WorkSpaceHomeView`) shows a 48 px icon, "iAssistants", a
    profile card grid (label, name, description, "Select →", info), "See all", then the
    composer.
- **iHub `/start`** (`features/apps/pages/StartPage.jsx`): a single 672 px column
  (`max-w-2xl`, centred vertically).
  - A greeting that depends on the time of day, with the user's name, and a subtitle.
  - **The default app's composer**, with "Open full app →".
  - "Jump into an app": a 2-column grid of tiles (40 px coloured icon, name, description)
    with "Browse all apps →".
  - "Pick up where you left off": chips of recent chats.
  - `/apps` (`AppsList.jsx`) is a 6xl catalogue with search, sort, scope radiogroup, category chips and favourites.

| # | Finding |
|---|---------|
| S1 | iHub's start page puts one composer first; iFinder's puts one card per area first. iHub's is clearer for chat, and both are fine. The difference is mainly visual: iFinder uses bordered cards with an icon, an h2 and a help button. |
| S2 | iFinder has "recent" lists under each input. iHub has chips. Same idea in a different shape. |
| S3 | iHub's tiles and iFinder's profile cards both mean "start an assistant", but they look nothing alike: iHub has a coloured square icon and two truncated lines; iFinder has a small "iAssistant profile" label, a name, a 3-line description, "Select →" and info. |
| S4 | iFinder's iHub teaser shows only labels, no icons, colours or descriptions. That is why iHub apps look second-class on the iFinder start page. |

## 3. Chat experience

| Aspect | iFinder Workspace / iAssistant | iHub `AppChat` |
|---|---|---|
| Page header | 64 px: mobile panel toggle, **editable chat title** (`ifs-content-editable`), kebab menu (Rename, Delete). `work-space-chat-view.hbs` | `ChatHeader.jsx`: app icon (40 px circle), h1 app name with info, description, then up to **7 round grey 40 px icon buttons** (canvas, new chat, export, share, artifacts, compare, …) and a kebab menu on mobile. Uses `mb-4 pb-4 border-b` instead of a fixed height. |
| Column | Grid `2fr | minmax(300px,680px) | panel | 3fr`, so the chat sits **left of centre** and leaves room for the panel (`_work-space-chat-view.scss:12`). | Reading column `max-w-3xl` (768 px), centred (`ChatMessageList.jsx`, `AppChat.jsx:3596`) |
| User turn | Green-tint bubble with radius 16/16/0/16, max `min(100%, max(50%,500px))`, an sr-only "Your question:" prefix, and an edit pencil that appears on hover or keyboard focus. `_article.scss:55`, `_header.hbs` | Neutral grey bubble (`#eef0f4`), radius 20, max 95%, editable (`ChatMessage.css`). **No text prefix that names the sender for screen readers.** Avatars are optional. |
| Answer | `<article>`: a "AI answer" header with icon, "Thoughts" accordion, then the answer as `role=group aria-label="AI-generated"` with the `ai-disclosure="ai-generated"` attribute. | No bubble, full column width (good for tables and code). `AnswerBasis` badge "AI-generated" and the answer basis in the footer row. |
| Run activity | "Thoughts" pill-accordion with a spinner (`Thoughts/thoughts.hbs`) and long-running task cards. | `ActivityProgress`, `ToolActivity`, `RunAnnouncer`, `PendingWorkStrip`, steering while running ("Add an instruction for the running answer…", Alt+Enter menu). **Clearly ahead.** |
| Sources | Button "Sources (n)" under the answer that opens the **right panel** (250–480 px column) with sources, context or artifacts. Sources are selectable: "New chat from selection". `article.hbs`, `right-side-panel.hbs` | "N results" entry with source icons that opens the sources panel (a side panel on desktop, a bottom sheet on phones). Cited sources are listed like footnotes (`AnswerSources.jsx:70-80`). The workspace pane is resizable: 420–960 px by default, min 360, split view from 1024 px (`workspace/utils/workspaceState.js`). |
| Context / scope | "Context" and "Artifacts" pill buttons **above the composer**, an info banner about the profile scope, attached-document chips in the composer, and a "from sources" lock notice. | Integration chips and web-search chip in the composer toolbar; project chips; the "+" menu turns integrations on and off. |
| Composer | Rounded field: **"+" (command menu)** · textarea · clear · send (circle, arrow-up) / stop. A prompt-guidelines button sits outside. `ai-assistant-search.hbs` | Floating composer (`FloatingComposer.jsx`). Rows: status line (send hint · incognito notice · tokens), textarea, then a toolbar: **"+" actions menu** · project picker · chips · paperclip · magic prompt · voice · model selector · send/stop/split-send · incognito toggle. Disclaimer hint below. |
| "/" command | "+" and typing "/" open **the same menu** (`role=menu`): icon, label, `/command` hint, chevron. Selecting drills into a panel (collection picker, summarise, skills) with back navigation. `AiAssistantCommandMenu/*` | "/" opens **PromptSearch** (prompts and skills). "@" opens workflow and integration mentions. "+" opens a separate actions menu. **Three pickers that look different.** |
| Model / source | Chosen through the profile; no model picker. | `ModelSelector` in the toolbar. |
| Feedback | Thumbs up / thumbs down. Thumbs down opens a small anchored dialog with a comment field, Cancel and Skip/Send. The toolbar is **always visible**. `article.hbs`, `FeedBack/feed-back.hbs` | **5-star** `StarRating`. A click opens a **modal** (`ChatMessage.jsx:1521`) that has **no `role=dialog`, no dark style (`bg-white`), and shows errors with `alert()`**. The action row stays at `opacity-0` until hover or focus, even on the latest answer (`:1343`). |
| Copy / export | `ifs-copy-button` and a kebab menu (favourite, forward). | Copy with a split menu (text / Markdown / HTML), copy link, save as prompt or skill, read aloud. Export dialog in the header. The copy buttons have `title` only and no `aria-label` (`:1347-1360`). |
| Legal | A one-time **legal screen** inside the iAssistant panel with Accept & continue (`AiAssistantLegal`). | A layered set: `DisclaimerPopup` (`role=alertdialog`), `AiAcknowledgementDialog` (blocking, admin text, policy link, readOnly reopen), `AiFirstTurnNotice` (EU AI Act Art. 50 notice in an empty chat), and the `AIDisclaimerBanner` hint under the composer. **Ahead.** |

## 4. Density, layout grid, responsive behaviour, panels

- **Spacing**: both use a 4 px base. iFinder: `--ifs-space-xs…3xl` = 4/8/12/16/24/32/48,
  plus off-grid gaps of 6 and 14. iHub: Tailwind steps, with the same off-grid 6 and
  14 (`py-1.5`, `py-3.5`).
- **Type**:
  - iFinder: Lato; base text 14 px (`--ifs-font-size__standard`); scale 10/12/14/16/18/20/22;
    sizes in rem (BITV 11.7).
  - iHub: Inter, mostly 14 px, but with many one-off sizes: 9 px tagline
    (`text-[0.5625rem]`, `Layout.jsx`), 10 px, 11 px uppercase section labels, 12.5 px,
    13 px, 14.5 px (`StartPage.jsx`, `AppSidebar.jsx`).
  - **Neither has semantic text tokens** (for example, label, body, title).
- **Colour**:
  - iFinder: green primary, teal secondary, cool greys; focus colour `hsl(198,70%,35%)`
    with 3:1 documented. **No dark mode.**
  - iHub: indigo primary, a colour per app, full dark mode, and an admin theme that the
    components do not use (see the summary).
- **Radius**: iFinder 4/6/8/12/16. iHub uses `rounded-lg/xl` (8/12) plus 20 px bubbles.
- **Responsive**:
  - iFinder uses container queries throughout. Its breakpoints are 480 (mobile
    fullscreen), 630, 890 (the panel replaces the chat), 1024, 1090 (filters), 1280
    (context panel).
  - iHub uses viewport breakpoints: `md` 768 for the sidebar drawer and 1024 for the
    workspace split. The `h-shell` utility uses dvh.
- **Panels**:
  - iFinder: a two-column grid whose first column is a slider, plus the right panel as a
    grid column that animates (`prefers-reduced-motion` respected). Narrow: the overlay
    or the panel takes the full width.
  - iHub: a resizable split pane with a divider; below 1024 px a full-screen
    `role=dialog` sheet. Full-screen toggle.
  - iHub's panel can be resized; iFinder's cannot.
- **Density verdict**: iFinder is slightly denser in chrome (64 px header, compact ghost
  buttons, 26 px icon areas). iHub uses 40 px filled grey circles in the chat header,
  which take a lot of space and look like actions of equal weight.

## 5. Accessibility

| Area | iFinder | iHub |
|---|---|---|
| Skip navigation | A menu of skip targets: search, filters, domains, news, results, iAssistant (`shared/A11ySkipNavigation`). | One "Skip to main content", plus a "Skip to workspace" slot when the pane is open (`Layout.jsx`). Admin has its own. **F6 cycles** sidebar → chat log → composer → pane. |
| Current page | `aria-current="page"` on rail entries. | `aria-current="page"` on rail, nav, apps and recents. |
| Panels | `aria-expanded` on toggles; collapsed panel `inert`; covered content `inert` (`viewPanel.ts`). | Drawer and sheets are modal dialogs with a focus trap; split is not modal (`WorkspacePane.jsx`). |
| Live regions | Per component. | One polite announcer (`AnnouncerProvider`), `RunAnnouncer`; message list is `role=log aria-live=polite`. **Check** that streaming tokens are not read twice (log plus announcer). |
| Sender / AI marking | sr-only "Your question:"; answers `role=group aria-label="AI-generated"` plus `ai-disclosure`. | Visual "AI-generated" badge in AnswerBasis only. **No sender prefix for screen readers** (WCAG 1.3.1). |
| Icon buttons | `aria-label` on all of them. | Mostly `aria-label`, but some have `title` only: the copy and copy-options buttons, the magic prompt button (`ChatInput.jsx` ~1285). |
| Dialogs | `ifs-dialog`, listbox menus with correct `role=none`/`menuitem`. | Most are good (`alertdialog`, sheet). The feedback modal in `ChatMessage.jsx:1521` has no dialog role and no focus management. |
| Contrast | Tokens annotated for 1.4.3 and 1.4.11; `forced-colors` handled. | Admin tokens annotated (`tailwind.css`). The 9–11 px text in the sidebar and headers is a legibility risk. Placeholder `gray-400` on white is about 2.5:1 (`tailwind.css` base layer). Check it against 1.4.3 if the placeholder carries meaning. |
| Other | Session timeout warning (2.2.1), reduced motion, rem fonts. | Reduced motion (`motion-safe`), dvh, `aria-keyshortcuts`, axe baseline test. |

## 6. Where iHub is ahead: do not regress

1. **Dark mode** everywhere, including admin. The family tokens must have dark values. iFinder has none to borrow.
2. **Run activity and steering**: activity progress, tool activity, steering while running, the split send menu, pending work, approvals, clarification cards, MCP elicitation.
3. **Workspace pane**: resizable, full-screen, sheet below 1024 px, focus trap, "Skip to workspace", F6 regions.
4. **Answer basis and cited sources**: the server decides what each source is; footnote-style citations; a bottom sheet on phones.
5. **AI-Act layering**: acknowledgement dialog, first-turn notice, disclaimer hint.
6. **The answer has no bubble** and uses the full column width for tables, code and diagrams.
7. **Copy formats, export, share links, canvas, compare mode, incognito, voice.**
8. **The sidebar's unseen and running markers** on recent chats, and the scheduled task notifier.
9. **Configurable home** (`resolveHomePath`) and the admin start-page controls.
10. **One announcer** and the axe baseline in CI.

---

## Target UX for iHub

Principle: **the same grammar as iFinder (rail → area panel → content → right panel)**,
with iHub's own capabilities inside it. All sizes below are on the 4 px grid. The
breakpoint names follow iFinder's.

### Component Hierarchy (new or changed)

#### FamilyRail (replaces the collapsed AppSidebar rail; always shown at md and up)
- **Purpose**: product-level navigation. It looks and behaves exactly like iFinder's `ifs-app-bar`.
- **Regions, top to bottom**: width 72 px; 12 px top padding.
  1. Brand mark (32 px, links to Home).
  2. `<nav aria-label="Product navigation">`: Home, **Chat** (apps and chats), Projects\*,
     Tasks\*, Library\*, a divider, then **family links** from config (iFinder Search,
     iFinder Workspace, Smart Collections) with external or new-tab markers.
  3. Flexible space.
  4. Admin (gear, admins only), Help (new), Notifications (unseen tasks), Account avatar (32 px).
  5. The dark mode and language controls move into the Account menu, as iFinder does with
     settings in the avatar menu.

  \* = shown only when the feature is on.
- **Item**: a 48×48 hit area, a 24 px icon, a tooltip on the right, a 4 px active
  indicator bar plus a tinted background.
- **States**: default, hover, focus-visible (2 px ring, family focus colour, 3:1),
  active (`aria-current="page"`), with badge, disabled (never used for a destination;
  do not copy iFinder's disabled Search).
- **Props**: `items: RailItem[]`, `familyLinks: {id,label,icon,url,openIn}[]`, `current: string`, `badges: Record<string,number>`.
- **Keyboard**: Tab through the items, Enter to activate. Optional ↑/↓ roving focus, with Home and End keys.
- **Screen reader**: an item with a badge reads "Tasks, 2 new" (exists today).

#### AreaPanel (replaces the expanded AppSidebar body)
- **Purpose**: the content of the current area. It matches iFinder's Workspace thread panel.
- **Width**: 280 px; collapsible to 0, with a "show panel" button in the page header.
  Remember the state per area.
- **Chat area order**:
  1. Header row, 56 px: area title "Chat", then the collapse button (`layout-sidebar-left-collapse`).
  2. **New chat** (full width, primary).
  3. Search field ("Search chats & apps").
  4. **Apps**: favourites, then "All apps (n)".
  5. **Recents**, grouped by date like iFinder (Today, Yesterday, Last 7 days), with
     rename and delete in a kebab menu. The kebab is always visible on touch devices.
  6. "All chats".
- **Other areas**: Library shows prompts and skills with categories; Projects shows the
  project list; Admin shows today's admin navigation, so admin keeps the rail and loses
  its "Back to iHub" link.
- **Accessibility**: `<nav aria-label="Chat history">` (iFinder names its nav the same
  way). When collapsed, set `inert`. While it overlays the content on a narrow screen,
  set `inert` on the content.
- **Collapsed state**: show a 48 px toolbar with expand and "+ New chat", as in iFinder.

#### Hosted mode (`?embed=true&mode=family`, the `mode` parameter of iFinder release note APPS-1654 / ihub-apps#3335)
- **Purpose**: iHub inside iFinder's iHub view.
- The host's rail is the only rail: **no FamilyRail, no brand, no account or theme
  controls.**
- **The AreaPanel is shown** (collapsed by default below 1090 px), so that apps, recents
  and new chat can be reached. This fixes N2.
- iFinder's `iHub.params` would send `mode=family` and keep `sidebar` on. That needs a
  config change in iFinder `default-config.js:872`.

#### PageHeader (chat), replaces the ChatHeader / SharedAppHeader top area
- **Height**: 56 px desktop, 48 px mobile; 1 px bottom border; 16 px side padding.
- **Order, left to right**:
  1. AreaPanel toggle (only when collapsed or on mobile).
  2. App icon (24 px tile).
  3. **Chat title**, editable inline; falls back to the app name. The app name is a
     secondary text link that opens app info.
  4. Flexible space.
  5. Up to 2 visible **ghost** icon buttons, 36 px: **Share**, then **Sources/Workspace**
     (toggles the right panel, `aria-expanded`, `aria-controls`).
  6. **Kebab menu**: New chat, Export, Canvas, Compare, Parameters, Edit app, Artifacts,
     Delete chat.
- **Replaces**: the seven 40 px filled grey circles.

#### Chat body
- **Grid**: `[gutter 2fr] [chat minmax(320px, 720px)] [right panel 0 | 360–960 resizable] [gutter 3fr]`.
  The chat sits left of centre the way iFinder's does, and stays centred while the panel
  is closed. 720 px is a compromise between 680 and 768. Keep iHub's resizable divider
  and the switch to a sheet below 1024 px.
- **User turn**: bubble with a primary tint at 10 % (family token, with a dark variant),
  radius 16/16/4/16, max `min(100%, max(60%, 520px))`. Add an sr-only "You said:".
- **Answer**:
  1. Small header row (16 px icon and the app name or "AI answer"); the group gets
     `aria-label="AI-generated answer"`.
  2. Activity strip (today's run activity, styled as iFinder's "Thoughts" pill).
  3. Body without a bubble.
  4. Cited sources.
  5. **Answer toolbar, always visible on the latest answer** and on touch devices:
     Copy (split) · 👍 · 👎 · "Sources (n)" pill · Answer basis badge · kebab (copy link,
     read aloud, save as prompt or skill, insert).
- **Feedback**: thumbs up records at once. Thumbs down opens an **anchored popover**
  (`role=dialog`, focus moves to the textarea, Esc closes) with the comment and
  Cancel/Send.
  - The star scale stays available behind an app setting so that feedback reports keep
    working: thumbs up stores 5, thumbs down stores 1.
  - **This changes the stored data. Ask the product owner first** (breaking-change rule).

#### Composer (`ChatInput`, inside a FloatingComposer as today)
- **Above the field**: the **context row** of pills: project chips, integration and
  web-search chips, "Context" (opens the right panel on the context tab).
- **Field row**: [+] · textarea (1–8 lines) · send / stop / split-send.
- **Toolbar row** (left to right): [+] menu · paperclip (desktop) · model selector ·
  flexible space · voice · incognito · send.
- **One command menu**: "+" and a typed "/" open **the same `role=menu`**. Its sections:
  Attach (upload, cloud), Tools and integrations (toggles), Prompts, Skills, Workflows
  ("@" keeps working as a filter).
  - Each row: icon · label · `/hint` · chevron for items that drill in.
  - Drilling in opens a panel with a Back button, as in iFinder's command menu.
  - Keyboard: ↑/↓, Enter, → to drill in, ← or Backspace on an empty query to go back, Esc to close.
- **Below the field**: one 20 px status line: disclaimer hint (left) · incognito notice
  (centre) · tokens (right).

#### Right panel (WorkspacePane; tabs aligned with iFinder)
- **Tabs**: Sources (n) · Context (app, model, projects, attached files) · Artifacts. The
  last two map to iFinder's searchContext and result views.
- **Header**: title, count, close. The description can link back to its message ("Sources of
  [this answer]"), as in iFinder's `right-side-panel-header.hbs`.
- **Keep**: resize, full screen, skip link, F6.

### Home (`/start`)
- The page is up to 960 px wide, centred, with 48 px top padding.
- **Order**:
  1. Greeting (h1), then the subtitle.
  2. **The default app's composer**, with "Open full app →". This is today's behaviour; keep it.
  3. **Starter cards**, 2 columns when wider than 850 px (a container query, as in
     iFinder), each with an icon, an h2, a help (?) button and a recents list:
     - "Apps": 4 favourite or featured tiles, then "Browse all apps →";
     - "Recent chats": the 5 most recent, with the app icon;
     - optional "Search with iFinder", with a link or iFinder's searchbar teaser when the
       family link is configured.
- **Tile**: one family card used here, in `/apps` and (proposed) in iFinder's
  teaser and profile cards.
  - Contents: 40 px icon tile, name (14 px semibold), description (2 lines, 12 px),
    a small kind label ("App", "Workflow", "iAssistant profile"), info button
    top right, and the whole card as the link.

### App and workflow pages
- They have the same shell: rail, AreaPanel (Chat area), then content.
- **Apps catalogue (`/apps`)**: a 1200 px container. Header row: h1 and the count,
  search (flexible width), sort, scope. Category chips below, then a 3-column grid of
  family cards (1 column below 640 px). Favourite star in the top-right corner of a card.
- **Workflow runs and executions**: the same PageHeader (56 px). In the body, the step
  indicator becomes a left column of 240 px, beside the run output (720 px) and the right
  panel for artifacts. This mirrors iFinder's task and artifacts panel
  (`Message/Task`, `RightSidePanel`).
- Iframe and redirect apps get the PageHeader and keep the AreaPanel.

### Admin
- The rail is kept, with Admin active. The AreaPanel becomes the admin navigation (today's
  AdminSidebar content, grouped). Content: a 1200 px max-width form column.
  Cmd/Ctrl+K stays.
- Drop the "Back to iHub" link: the rail does that job.

### User Flow

```mermaid
flowchart LR
  subgraph iFinder["iFinder shell (72px app bar)"]
    H[Start page] -->|iHub teaser tile| V[app-ihub view: iframe]
    S[Search results] -->|Open in iHub, up to 20 docs| V
    W[Workspace] -.family link.-> V
  end
  V -->|embed=true&mode=family| P{{iHub: AreaPanel + content, no rail}}
  P --> C[App chat]
  C -->|+ or /| M[Command menu → drill-in panel]
  C -->|Sources n / Context / Artifacts| R[Right panel]
  C -->|thumbs down| F[Feedback popover]
  P -->|Recents| C2[Earlier chat]
  subgraph iHubStandalone["iHub standalone (FamilyRail)"]
    R1[Rail: Home / Chat / Projects / Tasks / Library / iFinder links / Admin]
  end
  R1 -.iFinder Search link.-> S
```

### Design Specifications
- **Tokens (phase 1)**:
  - Add a `primary` ramp in `tailwind.css` `@theme` that points to the theme variables
    (`--ih-primary`, `--ih-primary-dark`), and then move `indigo-*` to `primary-*` with a
    codemod (2,406 places).
  - Give the default family theme iFinder's green (`hsl(130 48% 35%)`) and a dark variant
    that passes 4.5:1 on gray-900. Compute it; do not guess.
  - Focus ring: `--ih-focus` with default `hsl(198 70% 35%)`, the same as `--ifs-focus-color`.
- **Type scale**: 12 caption, 14 body (base), 16 lead, 18 h3, 20 h2, 24 h1. Remove the
  9, 10, 11, 12.5, 13 and 14.5 px one-offs. Make the font configurable (Lato for the
  family, Inter by default).
- **Spacing**: 4/8/12/16/24/32/48. Rail 72, AreaPanel 280, PageHeader 56 (mobile 48), chat column ≤ 720, right panel 360–960.
- **Radius**: 4 (chips), 8 (buttons and inputs), 12 (cards), 16 (bubbles), full (pills).

### Accessibility Requirements (with the changes)
- 1.3.1: add an sr-only sender prefix to each turn and `aria-label` to the answer group.
- 4.1.2: give every icon button an `aria-label`; fix the copy, copy-options and magic prompt buttons.
- 2.4.3 / 4.1.2: give the feedback popover `role=dialog`, a label, initial focus, Esc and
  return focus. Remove `alert()`.
- 1.4.3: no text below 12 px. Check the placeholder contrast.
- 2.4.1: keep the single skip link plus the workspace link. Optionally add iFinder-style
  skip targets: navigation, chat, composer, panel. These would reuse the F6 regions.
- 2.4.11 (focus not obscured): the floating composer must not cover a focused message. `--chat-composer-clearance` already handles this; keep it.
- Inert handling of collapsed and overlaying panels, following `viewPanel.ts`.
- The hosted mode must not repeat the host's landmarks: no second "Product navigation"
  nav, and only one `main`.

## Implementation Notes (phased)
1. **Phase 1, low risk (tokens and fixes)**:
   - primary ramp mapped to the theme variables; focus token; type-scale cleanup;
   - a11y fixes (sender prefix, aria-labels, feedback dialog semantics and dark mode);
   - answer toolbar visible on the latest answer and on touch;
   - chat header buttons changed to ghost 36 px, with the overflow in the kebab menu.
2. **Phase 2, hosted mode**: `mode=family` shows the AreaPanel without a rail inside
   iFinder. Coordinate with the iFinder `iHub.params` change. The biggest family win for
   the least code.
3. **Phase 3, shell**:
   - FamilyRail plus AreaPanel split, family links config, Help entry;
   - admin inside the shell;
   - recents grouped by date.
   - Update `docs/ui.md` and add walkthroughs (desktop, phone, dark, German).
4. **Phase 4, chat**:
   - unified command menu; context pills row;
   - right panel tabs (Sources, Context, Artifacts); left-of-centre grid;
   - thumbs feedback. **Ask first: it changes the feedback data.**
5. **Phase 5, home and catalogue**:
   - starter cards and the family card;
   - propose to the iFinder Apps team that the iHub teaser uses family cards (icon,
     colour, description) through an iHub endpoint.

Risks:
- The indigo → primary codemod touches about 400 files. Do it in one mechanical PR with
  a visual walkthrough diff.
- Hosted mode depends on an iFinder release, and the two products ship at different times.
- Feedback-scale migration.
- Users who remember the current sidebar or rail state need a one-time migration of
  `ihub_sidebar_collapsed`.
