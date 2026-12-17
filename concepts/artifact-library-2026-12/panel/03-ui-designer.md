# Panel: UI designer — the screens of a central place for files

> **Status:** written independently, before the panel's discussion round and the first review. Where this report and the [README](../README.md) differ, the README wins (for example on the feed write order, deduplication, quota reservation, run filters and kept-file sharing).

**Lens:** navigation, page layout, row anatomy, detail view, actions, states, entry points, accessibility.
**Date:** 2026-12-17

## My position in one paragraph

Give people one page, **Files** (German **Dateien**), in the sidebar between **Scheduled** and **Projects**. It lists every file the assistant made for them, across chats and runs, newest first, grouped by recency. It is a list, not a grid: the name, where the file came from and when are what people search by, and German names need the width. A click opens the file in the **workspace pane we already ship**, docked on the right of the list, exactly as it docks next to a chat. No new viewer. One new verb carries the feature: **Keep** (German **Behalten**). A kept file survives the deletion of its chat; everything else stays as short-lived as today. The page gets three doors in: a link at the bottom of the chat's Files index, a file count on run results, and **From your files…** in the composer's attach button. I would not call the page "Library" (taken by prompts) or "Artifacts" (jargon in German too).

## 1. What is on main today (what I build on)

| Thing | Where | What it means for this design |
| --- | --- | --- |
| Sidebar nav: Activity, Browse all apps, Scheduled, Projects, Document search | `client/src/shared/components/AppSidebar.jsx:1027-1090` (expanded), `:722-860` (rail) | One `NavItem` more, same pattern, behind a feature flag like `activityEnabled` |
| **Library** label is taken | `AppSidebar.jsx:856` (`sidebar.library` → `/prompts`), `PromptsList.jsx:607` | The new page cannot be "Library"/"Bibliothek" |
| The pane already says **Files** | `workspace.emptyFiles`, `chatArtifacts.listLabel` "Files of this chat", `chatFiles.tabGenerated` "Generated"/"Erstellt" | "Files" is the word people already see. The pane title still says "Artifacts"/"Artefakte" (`chatArtifacts.title`); I'd align it to "Files" in the same change |
| `artifacts` is in `KNOWN_ROUTES` | `client/src/utils/runtimeBasePath.js:39` | The standalone viewer `/artifacts/:chatId/:artifactId` stays; the new page `/files` needs a new entry in both lists (CLAUDE.md rule) |
| Workspace pane is host-agnostic | `features/workspace/components/WorkspacePane.jsx:13-24` ("What is inside … is the host's business") | We can host it on `/files`. `ArtifactViewerHost.jsx` is chat-bound, so the library needs its own small host (guess: about 200 lines, reusing `workspaceState.js`) |
| Pane header with back, title switcher, copy, download, share, ⋯ | `PaneHeader.jsx:37-58`, docs/artifacts.md "The header" | Reused as is; `extra` slot takes **Open chat** |
| Activity page look | `features/activity/pages/ActivityPage.jsx:121-140` (`max-w-4xl`, `text-fg`, `border-line`, `bg-sunken-hover` skeleton with `motion-safe:animate-pulse`) | The new page copies this, it is the iHub 6 token style |
| Chat history page | `features/chat/pages/ChatHistoryPage.jsx:483-516` (Today/Yesterday groups), `:655-720` (tabs, search, group-by toggle) | Reuse the grouping logic and the search pattern. Do **not** copy its colours: it still uses `bg-indigo-600` and raw `gray-*` (`:41`, `:87`), off the token palette |
| Accent | `client/src/styles/looks/intrafind.css:145` `--if-primary: #2e843d`; a lighter primary in dark (`:242`) | Contrast of `#2e843d` on white is about 4.7:1 (my calculation), AA for text. Use `text-primary`/`bg-primary` tokens only |
| Composer attach | `ChatInput.jsx:1411-1423`, one paperclip button, hidden below `md` | Becomes a small menu when the feature is on (section 6) |

## 2. Where it lives

```
Sidebar (expanded, 260 px)          Rail (collapsed)
┌──────────────────────────┐        ┌────┐
│ iHub              [«]    │        │ iH │
│ [+ New chat]             │        │ +  │
│ [Search chats & apps]    │        │ 🔍 │
│ ▢ Activity          2    │        │ ▢  │
│ ⌂ Browse all apps        │        │ ⌂  │
│ ▦ Scheduled      1 new   │        │ ▦  │
│ ▤ Files                  │  NEW   │ ▤  │   icon: document-duplicate
│ ▭ Projects               │        │ ▭  │
│ ⌕ Document search        │        │ ⌕  │
│ APPS ▾ …                 │        │    │
└──────────────────────────┘        └────┘
```

- Order: chats and Scheduled produce files; Projects curate them. Files sits between the two.
- Icon `document-duplicate` exists in `Icon.jsx`. `folder`/`folder-open` would collide with Projects.
- No counter badge: Activity already signals finished runs.
- Route `/files`, inside `Layout`. Detail state in the query: `/files?item=<id>` and `&view=full`, same history rules as the chat pane (docs/artifacts.md "URL and history").

## 3. The page

### Desktop, pane closed (1280 px)

```
┌ sidebar ┬──────────────────────────────────────────────────────────────────┐
│         │  Your files                                         (h1)         │
│         │  Files the assistant made for you in chats and runs. Kept files  │
│         │  stay when you delete their chat.                                │
│         │                                                                  │
│         │  [ Generated (214) ][ Uploaded (37) ]              (tabs)        │
│         │  ┌──────────────────────────────────────────┐ [App: All ▾]       │
│         │  │ 🔍 Search by name or chat…            ✕ │ [☐ Kept only]      │
│         │  └──────────────────────────────────────────┘                    │
│         │  (All) (Documents) (Pictures) (Code) (Archives)  ← toggle chips  │
│         │                                                                  │
│         │  TODAY                                               (h2)        │
│         │  ┌────────────────────────────────────────────────────────────┐  │
│         │  │☐ [DOC] Q3-board-summary.docx           14:32  📌Kept  [⤓][⋯]│  │
│         │  │        Word · 48 KB · Shared                               │  │
│         │  │        Chat "Board prep" · Writer · Answer 3               │  │
│         │  ├────────────────────────────────────────────────────────────┤  │
│         │  │☐ [img] logo-variants.png               11:05          [⤓][⋯]│  │
│         │  │        Picture · 1.2 MB                                     │  │
│         │  │        Scheduled task "Weekly brand check" · run of 17 Dec  │  │
│         │  └────────────────────────────────────────────────────────────┘  │
│         │  YESTERDAY                                                       │
│         │  …                                                               │
│         │  [ Load more files ]                                             │
└─────────┴──────────────────────────────────────────────────────────────────┘
```

### Desktop, a file open (pane docked)

```
┌ rail ┬──────────────────────────────┬┬─────────────────────────────────────┐
│      │ Your files                   ││ ‹ Files  [Q3-board-summary ▾] DOCX  │
│      │ [Generated][Uploaded]        ││ [Open chat] [Copy|▾] [⤓] [Share] ⤢ ✕⋯│
│      │ 🔍 Search…                   ││─────────────────────────────────────│
│      │ (All)(Docs)(Pics)…           ││                                     │
│      │ TODAY                        ││   (preview, as in the chat pane)    │
│      │ ▌Q3-board-summary.docx  ⋯   ││                                     │
│      │  Word · Chat "Board prep"    ││                                     │
│      │  logo-variants.png      ⋯   ││                                     │
│      │  Picture · Weekly brand…     ││                                     │
└──────┴──────────────────────────────┴┴─────────────────────────────────────┘
        list reflows, min 360 px      divider   pane 420–960 px
```

- The open row gets `aria-current="true"` and a 4 px primary marker on the left, the same marker as the sidebar (`--if-nav-marker`).
- No composer dock here: there is no chat. **Open chat** is the way to keep working on the file.

### Phone (390 × 844)

```
┌──────────────────────────────┐     ┌──────────────────────────────┐
│ ☰  Your files                │     │ ‹ Back to files               │
│ [Generated 214][Uploaded 37] │     │ Q3-board-summary.docx    DOCX │
│ ┌──────────────────────────┐ │     │ [Open chat] [⤓] [⋯]           │
│ │🔍 Search…              ✕ │ │     │───────────────────────────────│
│ └──────────────────────────┘ │     │                               │
│ [Filter (2)]   [☐ Kept only] │     │  No preview for this file     │
│ TODAY                        │     │  type. Download it to open    │
│ ┌──────────────────────────┐ │     │  it.                          │
│ │[DOC] Q3-board-summary.   │ │     │  [ Download ]                 │
│ │      docx           [⋯] │ │     │                               │
│ │ Word · 14:32 · 📌 Kept   │ │     │                               │
│ │ Chat "Board prep"        │ │     │                               │
│ └──────────────────────────┘ │     │                               │
│ ┌──────────────────────────┐ │     │                               │
│ │[img] logo-variants.png[⋯]│ │     │                               │
│ └──────────────────────────┘ │     └──────────────────────────────┘
└──────────────────────────────┘       full-screen sheet, focus trap
```

- **Filter** opens a bottom `Drawer` with kind, app and "Kept only". The button shows the number of active filters.
- No checkboxes on the phone. Multi-select is a desktop task (ZIP download).
- Download moves into ⋯ on the row; it stays visible in the detail.

### List, not grid

A grid shows pictures well and everything else badly: names cut at 20 characters, no room for the source. Most files are documents and code (guess, to verify). When **Pictures** is the only active chip, the list becomes a grid of 160 px tiles. No separate view toggle in version 1.

### Grouping and sorting

Groups **Today, Yesterday, Earlier this week, Earlier this month, Older**, as in chat history (`ChatHistoryPage.jsx:483-516`). Newest first, fixed. Search results keep the groups.

## 4. The row

| Part | Content | Rule |
| --- | --- | --- |
| Checkbox | "Select {{name}}" (`chatArtifacts.selectNamed`) | Desktop only; selecting shows `ItemSelectionBar`: "2 selected · Download .zip · Clear" |
| Thumbnail | 40 × 40, radius `--if-radius-control`. Pictures: a real thumbnail. Others: kind icon plus a type label (`DOC`, `PDF`, `MD`, `ZIP`) | Decorative (`aria-hidden`); the kind is also in text on line 2 |
| Name | Bold, `text-fg`, up to 2 lines then ellipsis, full name in the accessible name | The name is the row's one link/button: "Open". The row itself is not a giant button |
| Line 2 | Kind word · size · badges | Badges: **Kept** (tone `accent`), **Shared** (tone `info`), later **v3** (Phase 2c, #3559) |
| Line 3: source | `Chat "Board prep" · Writer · Answer 3`, or `Scheduled task "Weekly brand check" · run of 17 Dec`, or `Workflow "Onboarding" · run of 12 Dec` | Muted (`text-fg-tertiary`). "Chat deleted" in the same place when the source is gone (section 7) |
| Time | `14:32` today, `Mon 14:32` this week, `12 Dec` older; `<time datetime>` | No relative "2 h ago": it goes stale on an open tab and reads badly in German |
| Download | Icon button, 32 × 32 | Accessible name "Download {{name}}" (`chatArtifacts.downloadNamed`) |
| ⋯ | `ActionMenu`, label "Actions for {{name}}" | Section 5 |

Row height about 76 px desktop (3 lines + 16 px padding). Spacing on the 4 px grid: `px-4 py-3`, `gap-3` between thumbnail and text, `divide-y divide-line` between rows, `rounded-lg border border-line` around a group, as on Activity.

## 5. Actions

| Action | Where | Notes |
| --- | --- | --- |
| **Open** | Name click, Enter | Docks the pane (desktop) or opens the sheet (phone) |
| **Download** | Row icon, pane header | Unchanged API |
| **Open chat** / **Open task** | Row ⋯, pane header `extra` | Goes to `/apps/:appId/c/:chatId?artifact=<id>` so the chat opens with the file in its pane. Disabled with reason when the source is deleted |
| **Keep** / **Don't keep** | Row ⋯, pane ⋯, also in the chat pane's ⋯ | A toggle. Toast: "Kept. This file stays when you delete its chat." The badge appears in place, no re-sort |
| **Share…** | Row ⋯, pane header | Existing `ArtifactShareDialog` |
| **Copy to project…** | Row ⋯, pane ⋯ | Existing `CopyToProjectDialog` |
| **Use in app…** | Row ⋯, pane ⋯ | Existing `UseInAppDialog` |
| **Delete…** | Row ⋯, last, separated, danger tone | `ConfirmDialog`. The text must say the consequence: "The file is removed from the chat 'Board prep' too. The chat stays." Only if the engineer can make the chat card show a tombstone; otherwise leave Delete out of version 1 (question 2) |

The primary visible actions are only Open and Download. Everything else is in ⋯. Seven visible icon buttons per row would fail on German and on the phone.

## 6. Entry points

**a) From the chat's Files index** (`ArtifactsPanel.jsx`). A footer link under the list: "All your files ›" ("Alle Ihre Dateien ›"). And **Keep** in the detail's ⋯, so a person can keep a file without leaving the chat. The chat's file card shows the **Kept** badge too, so the two places never disagree.

**b) From a run result.** The scheduled task's run list and an Activity row that finished with files show a chip "2 files" ("2 Dateien"). The chip goes to `/files?source=task:<taskId>` with the source filter set and shown as a removable chip: "From: Weekly brand check ✕". Workflow results join once they are stored at all (docs/artifacts.md "What has not moved yet", #3919); until then they cannot be listed, and the page must not pretend otherwise.

**c) From the composer.** When the feature is on, the paperclip opens a two-item menu:

```
[📎] ┌─────────────────────────────┐
     │ ⬆ Upload from computer      │
     │ ▤ From your files…          │
     └─────────────────────────────┘
```

**From your files…** opens a `Modal` "Attach from your files": the same search, kind chips and compact rows (no line 3, no ⋯), multi-select, and **Attach (2)**. Attaching copies the file into the chat, the same server path as **Use in app** (`POST /api/chats/:chatId/files` with a `chat-artifact` source, docs/artifacts.md "Keeping a file beyond its chat"). The attachment chip shows the name and "from your files". The phone gets the item in the existing mobile overflow menu of the composer.

Cost: one more click for a plain upload; drag and drop and paste stay one step.

## 7. States

| State | What the person sees | Notes |
| --- | --- | --- |
| Loading | Heading, controls, then 5 skeleton rows (`bg-sunken-hover motion-safe:animate-pulse`) | `aria-busy="true"` on the list, one `role="status"` text "Loading your files…" |
| First use, nothing yet | Illustration-free empty state: "No files yet. Files the assistant creates for you appear here, from every chat." Button **Start a chat** | Short. No tutorial |
| Nothing matches | "No files match your search." **Clear filters** | Same keys as chat history (`chatHistory.noResults` pattern) |
| Load failed | `role="alert"`: "Your files could not be loaded." **Try again** | Keeps controls usable |
| Source chat deleted, file kept | Line 3: "Chat deleted" (muted), **Open chat** disabled with `aria-describedby` "The chat was deleted. The file is kept." | The point of Keep |
| Source chat deleted, not kept | The row is gone | Today's lifetime. The empty space is honest |
| Still being saved | Row shows "Saving…" instead of size; Share and Keep disabled | Reuses `chatArtifacts.shareNotStored` |
| File gone while the pane is open | The pane shows `workspace.itemGone`, adapted: "This file is no longer available." **Back to files** | Same pattern as in the chat |
| Pagination | **Load more files**, cursor-based (`{items, nextCursor}`) | A button, not infinite scroll: keyboard and screen-reader users need an end. Focus moves to the first new row |

## 8. Accessibility (WCAG 2.2 AA, BITV 2.0)

- **Structure.** One `h1` "Your files"; one `h2` per group; each group a `ul`. Tabs **Generated / Uploaded** as `role="tablist"` with arrow keys, like `ArtifactsPanel.jsx:486-526`.
- **Filters.** Kind chips are toggle buttons with `aria-pressed`, as the group-by switch in `ChatHistoryPage.jsx:707-715`. The app filter is a native `select`. "Kept only" is the existing `Switch` with a visible label.
- **Results.** One polite live region announces the count after search or filter: "38 files" / "38 Dateien". Debounced 500 ms, never per keystroke.
- **Keyboard path.** Tab: tabs → search → filters → first row's checkbox → name → download → ⋯ → next row. F6 cycles sidebar → list → pane, as in the chat (docs/artifacts.md "Keyboard and screen readers"). Esc closes the innermost layer, only with focus in the pane.
- **Focus.** Opening a file moves focus to the pane heading; closing returns it to the row's name. After Delete, focus goes to the next row's name, or to the group heading if the group is empty. Focus rings use `--color-focus`, 2 px, never removed.
- **Names.** Every icon button has a name that includes the file: "Download Q3-board-summary.docx". Badges are text, not colour alone. The kept pin icon is decorative; the word "Kept" carries it.
- **Target size (2.5.8).** Icon buttons 32 × 32 on desktop, 44 × 44 on touch. Chips at least 32 px high.
- **Reflow (1.4.10).** At 320 CSS px and 400 % zoom the phone layout applies; the pane becomes the sheet, as it already does below 1024 px.
- **Dark mode.** Tokens only. The primary in dark is the lighter primary (`intrafind.css:242`), because `#2e843d` is below 3:1 on gray-800. Thumbnails of pictures get a 1 px `border-line` so dark pictures do not melt into the dark surface.
- **German.** Labels wrap; only file and chat names truncate. Test the row at 390 px with "Der Chat wurde gelöscht. Die Datei bleibt erhalten."

## 9. Components: reuse vs build

| Reuse as is | Reuse with a small change | Build new |
| --- | --- | --- |
| `WorkspacePane`, `PaneDivider`, `PaneHeader`, `PaneMenu` | `ArtifactsPanel` (footer link, Keep in ⋯) | `FilesPage` (`/files`) |
| `ArtifactViewer` (`mode="pane"` and `"page"`), `ArtifactPreview` | `ChatInput` paperclip → menu | `LibraryPaneHost` (pane state + URL for `/files`) |
| `ArtifactShareDialog`, `CopyToProjectDialog`, `UseInAppDialog` | `AppSidebar` (one `NavItem` + rail link) | `FileRow` (full and compact variant) |
| `ActionMenu`, `Badge`, `Switch`, `ConfirmDialog`, `Modal`, `Drawer`, `ToastHost` | Chat history grouping helper, moved to a shared util | `FileFilters` (search, chips, app select, kept switch) |
| `ItemSelectionBar` (projects) | Scheduled run list and `ActivityRow` (file count chip) | `AttachFromFilesDialog` |
| `ArtifactPage` (`/artifacts/:chatId/:artifactId`) for **Open in new tab** | `chatArtifacts.title` "Artifacts" → "Files" | `KeepToggle` (one hook used by row, pane and chat card) |

Routing: add `files` to `KNOWN_ROUTES` and to the inline list in `client/index.html` (`tests/unit/client/known-routes-sync.test.jsx`). Glossary: add **Files / Dateien** (the page) and **Keep / Behalten** (the action) to `docs/glossary.md`. Walkthrough: one journey — open Files, filter Pictures, open a file, Keep it, delete its chat, see "Chat deleted" — in light desktop, phone, dark and German.

## My premortem

It is March 2028. The Files page shipped and failed. The most likely reasons:

1. **The page was a graveyard.** Hundreds of throwaway drafts buried the five files that mattered. *Early sign:* median list over 200 rows while under 10 % use "Kept only". *Mitigation:* offer Keep at the moment of value (the chat's file card, after a download), and default to kept files once a person has kept five.
2. **Keep meant nothing to people.** They did not grasp that unkept files vanish with their chat, deleted a chat, and lost a file they thought was "in Files". *Early sign:* support tickets "my file disappeared". *Mitigation:* the delete-chat dialog names the unkept files it removes and offers **Keep all** in the same dialog.
3. **Two places, two truths.** The chat card, the pane and the page disagreed about Kept, Shared and later versions. *Early sign:* walkthrough screens with different badges for the same file. *Mitigation:* one `KeepToggle` hook and one server field; badges come from the server, never derived in the client.
4. **It became a second Projects.** We added folders, tags and renames, and nobody knew which place to use. *Early sign:* folder requests within three months. *Mitigation:* Files finds and keeps; Projects organises and shares; ⋯ offers **Copy to project…**.
5. **Workflow and agent results were missing.** People looked for a run's deliverable and did not find it, because those are not stored (#3919). *Early sign:* searches with zero results right after a workflow run. *Mitigation:* ship #3919 before or with this page, or say on the page which results are not listed yet.
6. **The composer menu slowed uploads.** The paperclip menu annoyed frequent uploaders. *Early sign:* complaints, slower uploads in tests. *Mitigation:* remember the last choice, or a separate button.

## Questions for the owner

1. Should the page list only generated files, or uploaded files too (my proposal: both, as two tabs, mirroring the pane)?
2. Can a person delete a single file from the page, removing it from its chat as well, or is version 1 delete-free except through Keep and the chat?
3. Is **Files / Dateien** acceptable as the page name, and may we rename the pane's "Artifacts" title to match?
4. Must files from shared chats a person opened appear in their Files, or only their own?

## Where I expect to disagree with the others

- **Against a new viewer or a new detail route.** The engineer may want `/files/:id` as its own page. I want the docked pane plus the existing `/artifacts/…` page for a new tab; two viewers would drift.
- **Against folders, tags and rename in version 1.** The product manager or researcher may hear "organise" in interviews. I think curation belongs to Projects, and one verb (Keep) is all this page can teach.
- **On "keep everything by default".** An engineer may prefer to keep every file forever and skip the verb. That breaks today's lifetime promise (docs/artifacts.md "Lifetime") and turns the page into a graveyard; I'd rather keep the explicit act.
- **On the composer entry.** The researcher may rank it lower than the Files index link. I think reuse in a new chat is the most valuable path and deserves the composer.
