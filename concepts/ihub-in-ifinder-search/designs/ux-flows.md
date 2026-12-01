# UX flows: iHub content in iFinder search (2026-12-01)

Flows, states, copy and keyboard notes for screens S1 to S7 of the concept (`../README.md`). The visual
mockups are a separate document. Copy is English. Every string needs an i18n key in
`shared/i18n/en.json` and `de.json` (iHub), or in `app/i18n/*/initMessages.json` (iFinder searchbar,
about 25 languages). Proposed key prefixes are given per screen. Accessibility target: WCAG 2.2 AA.

Decisions I took myself are marked **[own]**. The review (`../reviews/ux-designer.md`) lists them with
reasons.

## S1. "Already in iFinder?" when adding a file

**Where today.** `AddProjectItemDialog.jsx` with the Upload tab (`ItemFormBody.jsx`, several files
allowed) and the cloud tabs (`CloudItemTab.jsx`). No drag and drop on the project page.

**Flow.**

1. The user chooses files, or picks files in a cloud tab, and presses **Add**.
2. Each file row shows "Checking iFinder…". Picked files are checked by `url`. Uploads are checked by
   `contentHash`, or by name and size as a fallback.
3. The check has a time limit (proposal: 5 s per batch). On timeout or error, the file is copied as today
   and the row says so. **[own]** The check never blocks adding.
4. Files without a match are added at once.
5. Files with a match stay in a **review list** inside the same dialog. **[own]** One list for the
   batch, never one modal per file.
6. The user picks per row **Link the iFinder document** or **Keep a copy**, then presses **Add**.

```mermaid
flowchart TD
  A[Add pressed] --> B{iFinder reachable<br/>within 5 s?}
  B -- no --> C[Copy as today<br/>row: 'Not checked']
  B -- yes --> D{Match?}
  D -- none --> C2[Copy as today]
  D -- exact url / hash --> E[Review row<br/>preselect: Link]
  D -- name + size only --> F[Review row<br/>nothing preselected]
  E --> G[User confirms Add]
  F --> G
  G --> H[Added: link items and copies]
```

**States per file row.**

| State | Shown | Default choice |
|---|---|---|
| Checking | Spinner, "Checking iFinder…" | — |
| Not found | Added, no message | Copy |
| Found, exact (`url` or hash) | Both cards side by side | Link |
| Found, name and size only | Both cards, "Possibly the same file" | None. Add stays disabled until chosen. |
| Several candidates | Up to 3 candidates as radio options, plus "None of these" | None |
| Found, but the user may not read it | **Not a state.** The search runs as the user, so iFinder returns nothing. Shown as "Not found". **[own]** | Copy |
| Check failed or timed out | "Could not check iFinder. Added as a copy." | Copy |

**Wireframe (review list).**

```
+--------------------------------------------------------------------+
| Add item                                                       [x] |
| [Upload] [Text] [Web page] [SharePoint] ...                        |
|--------------------------------------------------------------------|
| 2 of 5 files are already in iFinder                                |
| Linking keeps one current version and follows its permissions.     |
|                                                                    |
| Travel policy 2026.pdf  (412 KB, your file)                        |
|  Same as: Travel policy 2026.pdf                                   |
|           SharePoint > HR > Policies   changed 3 Nov 2026          |
|  (o) Link the iFinder document  ( ) Keep a copy                    |
|                                                                    |
| Budget.xlsx  (88 KB)                                               |
|  Possibly the same file: Budget.xlsx                               |
|           File share > Finance > 2026   changed 12 Oct 2026        |
|  ( ) Link the iFinder document  ( ) Keep a copy                    |
|                                                                    |
| (i) This project is shared with 12 members. A linked document is  |
|     shown only to members who may read it in iFinder.              |
|--------------------------------------------------------------------|
|                                         [Cancel]  [Add 2 files]    |
+--------------------------------------------------------------------+
```

The audience note appears only when the project is shared. Its count comes from the same rule as
`CopyToProjectDialog.jsx` ("Only you", "N members", "Everyone signed in").

**Copy** (`projects.duplicateCheck.*`):

- `summary`: "{{count}} of {{total}} files are already in iFinder"
- `why`: "Linking keeps one current version and follows its permissions."
- `exact`: "Same as:" / `possible`: "Possibly the same file:"
- `link`: "Link the iFinder document" / `copy`: "Keep a copy"
- `copyHint` (tooltip or help text): "A copy freezes this version. Everyone in the project can read it."
- `audienceShared`: "This project is shared with {{count}} members. A linked document is shown only to
  members who may read it in iFinder."
- `notChecked`: "Could not check iFinder. Added as a copy."
- `chooseFirst`: "Choose link or copy for each file."

**Keyboard and accessibility.**

- Each row is a `fieldset` with a `legend` naming the file. The choices are a native radio group.
- The batch summary is in a `role="status"` region, announced once after the check, not per file.
- Focus moves to the first unresolved row's legend after the check. The **Add** button names the count.
- The disabled **Add** button keeps a visible reason (`chooseFirst`) linked with `aria-describedby`.
- "Checking" is never conveyed by spinner alone: text and `aria-busy="true"` on the list.

## S2. Ctrl/Cmd+K global search

**Where today.** `SmartSearch.jsx` mounted in `Layout.jsx` (not on admin routes). It fuzzy-filters the
app list in the browser through `SearchModal.jsx`. There is no visible button: only the shortcut opens it.

**Proposal.**

- A visible **Search** button in the header or sidebar, showing the shortcut. **[own]** It is the only
  entry point on touch devices and for users who do not know the shortcut.
- **Local first, iFinder second. [own]** Apps and the user's project names are matched in the browser,
  instantly, from data iHub already has. Project documents, chats and project content come from
  iFinder. Results are merged by id, so a project found locally is not listed twice.
- Groups in a fixed order: Apps, Projects, Documents, Chats. Up to 5 hits per group, "Show more" per
  group.
- Type filter chips: All, Apps, Projects, Documents, Chats.
- Footer link **Search everything in iFinder** opens the iFinder search bar with the query, when the
  installation has an iFinder URL.

**Flow.**

1. Open with Ctrl/Cmd+K or the button. With no query: recent apps and recent projects (as today's
   favorites and recents).
2. Typing filters local groups at once. After 250 ms without typing, and from 2 characters on, iHub
   queries iFinder.
3. iFinder groups show a skeleton until the answer arrives. Local groups never wait.
4. Enter opens the selected hit. Ctrl/Cmd+Enter opens it in a new tab.

**Hit targets.** App: `/apps/:id`. Project: `/projects/:id`. Document: `/projects/:id?item=:itemId` (S4).
Chat: `/apps/:appId/c/:chatId`.

**Wireframe.**

```
+------------------------------------------------------------+
| (search) travel pol|                                   [x] |
| [All] [Apps] [Projects] [Documents] [Chats]                |
|------------------------------------------------------------|
| APPS                                                       |
|  [*] Travel assistant      Answers travel questions        |
| PROJECTS                                                   |
|  [#] HR policies           Shared · 14 documents           |
| DOCUMENTS                                                  |
|  [d] Travel policy 2026.pdf   HR policies                  |
|      "...the travel policy applies to all trips..."        |
| CHATS (only you)                                           |
|  [c] Hotel limits for Munich   Travel assistant · 2 Nov    |
|------------------------------------------------------------|
| New content can take a few minutes to appear.              |
| Search everything in iFinder ->                 Esc close  |
+------------------------------------------------------------+
```

**States.**

| State | Shown |
|---|---|
| Empty query | Recent apps and projects. No iFinder call. |
| Loading (iFinder) | Local groups, plus skeleton rows under "Documents" and "Chats". `aria-busy` on those groups. |
| Results | As above. |
| No results anywhere | "Nothing found for “{{query}}”." plus the iFinder footer link. |
| iFinder down or timed out (proposal: 4 s) | Local groups only, plus a note: "Documents and chats cannot be searched right now. Apps and project names still work." |
| Anonymous user | Today's behaviour: apps only. Placeholder "Search apps…". No note. |
| Signed in, but no iFinder identity (no JWT subject) | As anonymous, plus a one-time note: "Search in documents is not available for your account." |
| Search index off | As today, plus local project names. No note. |
| Lag | A permanent, quiet footer line: "New content can take a few minutes to appear." It is not an error state. |
| Hit no longer accessible | The target page shows its own state (S4). |

**Copy** (`smartSearch.*`): `placeholder` "Search apps, projects, documents and chats",
`placeholderApps` "Search apps…", `groups.apps|projects|documents|chats`, `chatsOnlyYou` "only you",
`noResults`, `unavailable`, `noIdentity`, `lag`, `openInIFinder` "Search everything in iFinder",
`showMore` "Show {{count}} more", `resultCount` "{{count}} results".

**Keyboard and accessibility.** `SearchModal.jsx` needs these fixes for WCAG 2.2 AA:

- The input becomes `role="combobox"` with `aria-expanded`, `aria-controls` (the listbox) and
  `aria-activedescendant` (the selected option's id). Today the arrow keys move a highlight that screen
  readers do not hear.
- Group headers move out of the `option` elements. Each group is `role="group"` with `aria-labelledby`
  its header. Today the header is inside the first option, so it is read as part of that hit.
- A polite live region announces the result count once results settle ("12 results"), and the iFinder
  outage note.
- The dialog label changes from "Search applications" to "Search".
- Arrow keys move within and across groups. Home/End jump to the first/last hit. Tab moves between input,
  filter chips and footer link. Escape closes and returns focus to the trigger.
- Selection uses `click`, not `onMouseDown`, so a pointer cancel works (WCAG 2.5.2).
- Each hit's accessible name includes its type: "Document: Travel policy 2026.pdf, in HR policies".

## S3. iFinder result cards for iHub hits

**Where today.** `resultCardTemplateFactory.ts` picks templates by `application` and `sourceType`. The
default title (`hit-default__title.hbs`) is a link to `accessInfo.deepLink`. Hit menu actions come
from `buildHitMenuItems.ts`. The embedded iHub is the view `AppIHub.ts`.

**Important fact.** `InternalClientApi.selectIHub` switches the whole application view to iHub. It does
not open a panel beside the results. **[own]** I therefore name the action **Open in iFinder** (iHub
inside iFinder), not "Open beside". If a real side panel is wanted, it is new work.

**Card anatomy.**

```
+------------------------------------------------------------------+
| [doc] Travel policy 2026.pdf                         [thumbnail] |
|       iHub > HR policies                                         |
|       "...the travel policy applies to all trips..."             |
|       PDF · 412 KB · changed 3 Nov 2026                          |
|       [Open in iHub]  [Open in iFinder]  [Preview]  [...]        |
+------------------------------------------------------------------+
| [proj] HR policies                                    iHub project|
|       14 documents · updated 3 Nov 2026                          |
|       "Policies for travel, expenses and leave..."               |
|       [Open in iHub]  [Open in iFinder]  [Chat with project]     |
+------------------------------------------------------------------+
| [chat] Hotel limits for Munich             iHub chat · only you  |
|       Travel assistant · 2 Nov 2026                              |
|       "...the limit for Munich is..."                            |
|       [Open in iHub]  [Open in iFinder]                          |
+------------------------------------------------------------------+
| [app]  Travel assistant                                 iHub app |
|       Answers questions about travel and expenses                |
|       [Start chat]  [Open in iFinder]                            |
+------------------------------------------------------------------+
```

**Actions.**

| Action | Does | Shown when |
|---|---|---|
| Open in iHub (title link) | Opens the deep link in iHub, in a new tab, like other source links | Always |
| Open in iFinder | `selectIHub(path)`: iHub inside the iFinder tab | The user has role `sb_ihub` |
| Preview | iFinder's own preview through the `ihub` access source | Documents |
| Chat with project | Opens the project page with the composer focused | Projects |
| Start chat | Opens the app with the query **prefilled, not sent**. **[own]** | Apps |

**States.** "Open in iHub" to a project the user lost in iHub, while iFinder's cache still lists it, lands
on S4's no-access state. A chat card always says "only you" so nobody fears it is shared.

**Copy** (`ifs.ihub.result.*`): `open-in-ihub`, `open-in-ifinder`, `chat-with-project`, `start-chat`,
`type.project|document|chat|app`, `only-you`, `documents-count`.

**Accessibility.** Buttons get names with context, for example
`aria-label="Open Travel policy 2026.pdf in iHub"` (the existing `ifs.a11y.*` pattern). The type badge is
text, not colour only. "Open in iFinder" must move focus to the iHub view's heading, and Back must return
to the result list with focus on the same card (to verify: the view does not sync its path to the router
today).

## S4. Project page opened at an item (`?item=`)

**Where today.** `ProjectPage.jsx` shows "This project does not exist or you no longer have access to it."
for a missing project. Item previews are `ProjectItemTextDialog.jsx` and the document preview actions in
`ProjectItemsTable.jsx`.

**Flow.**

1. The page loads the project as today.
2. Project missing or no access: today's message, unchanged. It does not tell the two apart, so it does
   not reveal that a project exists. **[own]**
3. Item found: scroll the row into view, mark it as selected, and open its preview. **[own]** Closing the
   preview returns focus to the row's name. The URL drops `?item=` with `replace`, so Back does not open
   the preview again.
4. Item not in the project: the project opens, with a banner.
5. Item still processing or failed: the row is selected, the preview is not opened, the row's status text
   explains.

**States and copy** (`projects.page.itemLink.*`):

| State | Copy |
|---|---|
| Loading | Today's "Loading…" |
| Item gone | Banner, `role="status"`: "The document you opened is no longer in this project." |
| Came from search, no access | Under today's message: "Search results can take up to a day to catch up after a project is unshared." |
| Item processing | Row status (existing `ProjectItemStatus.jsx`), no dialog |
| Chat whose app is gone | Needs the fallback route of concept section 8. Copy: "The app of this chat no longer exists. You can still read the chat." |

**Accessibility.** The selected row has `aria-current="true"` and a visible outline in addition to the
background colour (WCAG 1.4.11, 2.4.13). The highlight does not fade away: motion and timing must not be
the only signal.

## S5. Admin: Search index

**Placement. [own]** A new page `/admin/search-index`, under Admin → Integrations, after the iFinder
integration. Its structure follows `AdminChatHistoryPage.jsx`: status first, settings below. An admin
route needs no `KNOWN_ROUTES` change (it sits under `/admin`), but it needs the nav entry in
`AdminSidebarNavData.js` and `AdminCommandPalette.jsx`.

**Wireframe.**

```
Search index                                         [Test connection]
Make iHub projects, documents, apps and chats searchable in iFinder.

STATUS: Degraded                                    (text + icon, not colour only)
 [ok]  iHub can write to iFinder            last push 2 min ago
 [ok]  iFinder fetched content from iHub    last fetch 4 min ago
 [!!]  iFinder asked for permissions        never  -> How to set up
 Outbox: 312 waiting, oldest 18 min   Failures (24 h): 7  [View]
 Last reconcile: today 03:10, 4 fixed   [Reconcile now]  [Re-index all]

SETTINGS
 [x] Index iHub content in iFinder
     (!) Text is stored unencrypted in iFinder's index.
 What is indexed          Indexed  Waiting  Failed
 [x] Projects               210       3       0
 [x] Project documents     4,812     309      7
 [x] Apps                    96       0       0
 [ ] Chats  (off: owner ids are pseudonymized)
 Who is "everyone"?
  (o) A directory group  [ CN=All-Employees,...      ]
  ( ) Everyone in iFinder (S-1-1-0)
  Name shown to users: [ All employees ]
 Credential for writing to iFinder: [ ifinder-index-writer v ] (credential store)

FOR THE iFINDER ADMIN  (copy buttons)
 Source name        ihub-7f3a
 Content endpoint   https://ihub.example.com/api/search-index/documents/{id}/content
 Permissions        https://ihub.example.com/api/search-index/principals/{userId}
```

**Design points.**

- **Two-sided health. [own]** iHub can see whether its pushes succeed. It cannot see iFinder's
  extraction. It can see whether iFinder calls the content and principals endpoints. Those
  timestamps are the evidence that the iFinder half is set up.
- **Credentials** are picked from the central credential store (`AdminCredentialsPage.jsx`), never typed
  here.
- **Destructive actions confirm with numbers.** Turning an entity off: "This deletes 4,812 documents from
  iFinder. They come back only with a full re-index." Re-index all: shows the count and the expected
  duration at the push rate.
- **Changing the Global token** re-pushes every project shared with everyone. The confirm says how many.
- **Chats** cannot be switched on when `runLog.identityMode` pseudonymizes owners. The switch is
  disabled with the reason visible as text, not only in a tooltip.
- Failures list: entity type, reason code, time, retry. No titles or user ids, matching the concept's
  privacy rule for logs.

**Copy** (`admin.searchIndex.*`): `title`, `intro`, `status.ok|degraded|failing|off|settingUp`,
`check.push|content|principals`, `never`, `outbox`, `failures`, `reconcile`, `reindexAll`,
`plaintextWarning`, `entity.*`, `global.group|everyone|label`, `credential`, `forIFinderAdmin`,
`confirm.disableEntity`, `confirm.reindex`, `confirm.globalChange`, `chatsBlockedPseudonymized`.

**Accessibility.** Status uses text plus icon. The table of counts is a real `<table>` with header
cells. Background actions (reconcile, re-index) report progress in a `role="status"` region.

## S6. Sharing dialog: what sharing means for search

**Where today.** `ProjectMembersSection.jsx` opens `PromptShareDialog.jsx` with project labels. The
dialog has an `extra` slot that receives the shares while they are edited. The note goes there. No new
dialog is needed.

**The note**, chosen by the shares being edited (only when indexing is on):

| Shares | Note (`projects.members.search.*`) |
|---|---|
| Private | "Only you can find this project and its documents in search." |
| Users or groups | "Members can find this project and its documents in iHub and iFinder search." |
| Everyone | "Everyone in {{globalLabel}} can find this project and its documents in iFinder search." |
| Someone removed (diff against the saved list) | "People you remove lose access in iHub at once. iFinder can still show them these documents, including previews, for up to one day." |
| Someone added | "New members can find it in iFinder search within a day." |

`globalLabel` is the admin's "Name shown to users" from S5. **[own]**

```
| Shared with                                         |
|  [group] Finance            [Can use v]   [x]      |
|  [globe] Everyone signed in [Can use v]   [x]      |
| “Can use” makes someone a user: ...                 |
| (search) Everyone in All employees can find this    |
|   project and its documents in iFinder search.      |
```

**Accessibility.** The note is plain text inside the dialog, linked to the share list with
`aria-describedby`. When the note changes because of an edit, a polite live region announces the new
text once. The removal warning uses text and an icon, not colour alone.

## S7. Chat indexing

**Admin.** The Chats switch in S5. Off by default. Turning it on asks for confirmation:
"Chats of all users become searchable in iFinder, each by its owner only. Text is stored unencrypted
in the index. Temporary chats are never indexed."

**User, how they know. [own]**

- **`/chats` page header**: one line with an icon: "Your chats are searchable in iFinder. Only you see
  them." with a link **Manage**.
- **Settings → Search**: one switch "Include my chats in search" (default on when the admin enabled
  chats).
- **Per chat**: "Hide from search" in the chat's actions menu (`ChatActionsMenu.jsx`). A hidden chat
  shows a small "Not in search" label in the chat header. The temporary-chat toggle already implies "not
  in search": its tooltip says so.
- Changing the switch deletes the chat from iFinder. The toast says: "Removed from search. This can take
  a few minutes."

**Copy** (`chats.search.*`): `banner`, `manage`, `settingLabel`, `settingHelp` ("Only you can find your
chats. Temporary chats are never included."), `hide`, `show`, `hiddenBadge`, `removedToast`,
`temporaryTooltip`.

**Accessibility.** The menu item is a `menuitemcheckbox` with `aria-checked`. The header label is text.
