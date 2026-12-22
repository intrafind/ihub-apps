# UI design memo: notification center ("Notifications")

Author: UI designer on the panel. Read-only look at `AppSidebar.jsx`, `Layout.jsx`,
`ToastHost.jsx`, `features/activity/`. Words in the UI: "chat", "Sub-agent", "Wartet auf Sie" (Sie,
as in `shared/i18n/de.json`).

## 1. Entry point: a bell in the sidebar header, not a second Activity badge

Activity and the inbox answer two questions. Activity is **live state**: what runs and what waits
right now. The inbox is **history**: what happened while I was away. I keep both, but the person
sees **only one number**.

- A bell button sits in the sidebar header, left of the collapse button (`AppSidebar.jsx`,
  expanded header, around line 936). In the collapsed rail it goes under the brand mark. On mobile
  it goes in the top bar in `Layout.jsx` (line 275), right side.
- The bell carries the count. The Activity entry **loses its amber count** and keeps only the
  "running" glyph. Today the same "needs you" item would count on Activity, on Tasks
  (`unseenTaskRuns`) and on a chat dot. Three numbers for one fact teach people to ignore all of
  them.
- Prior art (#2057) put the bell in a top header. iHub has no top header any more on desktop, so
  that placement is wrong now.

```
Expanded sidebar                     Collapsed rail
+--------------------------------+   +------+
| [logo] iHub Apps   (bell 2) [<]|   | [lg] |
|                                |   |(bl 2)|
| [ + New chat ] [v] [search]    |   | [>]  |
|                                |   | [+]  |
|  Activity            (spinner) |   | [act]|
|  Chats                     .   |   | [cht]|
|  Tasks                         |   | ...  |
+--------------------------------+   +------+
bell 2 = amber-700 pill, white text (same token pair as today's Activity badge)
bell .  = 8 px dot, primary colour, when only informational items are unread
```

## 2. Badge rules

- **Count** = items in "Needs you" (approval, question, paused run). Capped "9+".
- **Dot** = at least one unread informational item and nothing needs you.
- Nothing = nothing unread. Failures count as informational: they want attention but no answer.
- Accessible name says it in words: "Notifications, 2 waiting for you, 5 unread". The pill and dot
  are `aria-hidden`, as the Activity rail item does today (line 762).
- A badge change is **not** announced. The toast already says it once.

## 3. Panel on desktop, full page on mobile, plus a real route

- Desktop (md and up): a non-modal panel, 400 px wide, opening right of the sidebar, full height
  of the shell. `role="dialog"`, `aria-modal="false"`, labelled by its heading. Outside click or
  Esc closes.
- A route **`/notifications`** shows the same list as a page. "Show all" in the panel goes there.
  Mobile (under md) opens the route directly, full screen. Web Push (#3198) needs a relative
  landing link, and the tray must be that target, so the route is needed anyway. Add it to
  `KNOWN_ROUTES` and the `index.html` copy.

```
Desktop, panel open
+-----------+------------------------------------------+---------------------
| sidebar   | Notifications            [Mark all read] [gear] [x] |  content
|  (bell 2) |  [All] [Unread]                          |  (dimmed? no,
|           |------------------------------------------|   stays usable)
|           | WAITING FOR YOU (2)                      |
|           | [!] Approval needed  . 5 min             |
|           |     "Quarterly report" wants to send an  |
|           |     email.            [Review]   [...]   |
|           | [?] Sub-agent asks a question . 1 h      |
|           |     "Contract check"  [Answer]   [...]   |
|           |------------------------------------------|
|           | TODAY                                    |
|           | [cal] 3 scheduled runs finished . 08:00 *|
|           |       Daily news, Inbox triage, +1  [v]  |
|           | [x]  Workflow failed: "Invoice flow" 07:42*|
|           |       [Open run]                  [...]  |
|           | [chat] Chat answered: "Budget Q1" 07:10  |
|           |------------------------------------------|
|           | EARLIER                                  |
|           | [i] Maintenance on 20 Dec, 18:00 . Mon   |
|           |------------------------------------------|
|           |               Show all notifications ->  |
+-----------+------------------------------------------+
* = unread dot
```

```
Mobile 390 px, /notifications
+----------------------------------+
| [=]  Notifications   [gear] [...]|  <- [...] holds "Mark all as read"
| [All] [Unread]                   |
|----------------------------------|
| WAITING FOR YOU (2)              |
| [!] Approval needed       5 min  |
|     "Quarterly report" wants to  |
|     send an email.               |
|     [ Review              ] [...]|  <- primary action full width, 44 px
|----------------------------------|
| TODAY                            |
| [cal] 3 scheduled runs   08:00 * |
|       finished             [v]   |
+----------------------------------+
```

## 4. One row

Left to right: kind icon (decorative), text block, time, unread dot. Under the text: one primary
action and an overflow button.

- **Icon by kind**, from the server's `kind`: chat, calendar (scheduled), workflow, check-circle
  (result ready), x-circle red (failed), alert amber (needs you), megaphone (announcement).
- **Text** is server-sent and localized from a template key plus parameters, like
  `serverText()` in `activityFormat.js`. The client never builds a sentence from a tool id. Model
  text from `notify_user` shows as a quote in a muted line, labelled "Message from the task".
  Text no person typed is data, not the user's voice.
- **Time**: relative under 24 h ("5 min", "vor 5 Min."), then date. `<time datetime>`.
- **Unread**: 8 px dot plus semibold title, and visually hidden "Unread" before the title.
  Colour alone never carries it.
- **Primary action**: one, server-sent (`Review`, `Answer`, `Open chat`, `Open run`,
  `Open result`). The title is a link to the same target. The whole row is **not** a click
  target: no nested interactive elements.
- **Overflow menu**: Mark as read/unread, "Turn off notifications like this" (links to the
  setting), Remove. Needs-you items have no "Remove".

## 5. Done items, by kind

- **Chat answered while away**: "Chat answered: {title}". Only if the person was not on that chat.
  Several collapse into "3 chats answered while you were away". The sidebar dot stays.
- **Workflow finished / failed**: "Workflow finished: {name}" with the outcome line if the server
  has one; failed gets the red icon and "Open run". A failure is never collapsed with successes.
- **Result ready** (artifact, report): "Result ready: {name}", action "Open result". It goes to
  the artifact, not the chat. It belongs with the artifacts library thread.
- **Scheduled runs**: replace the localStorage toasting in `ScheduledTaskNotifier.jsx`. Repeats
  of the same kind and outcome within one group collapse: "3 scheduled runs finished", with a
  disclosure button (`aria-expanded`) that shows the three.
- `no change` creates nothing, as #3782 decided.

## 6. Grouping

"Waiting for you" (server state, always on top, never collapsed), "Today", "Earlier". Group
headings are `h2` on the page and `h3` in the panel. Needs-you rows leave the group when the
server says they are resolved, not when read.

## 7. Marking read

Read state follows the **object**, not the panel.

- Following the action or link marks the item read. Visiting the chat or run by any route also
  marks it read (server side), so the chat dot and the inbox item clear together.
- Opening the panel marks nothing. "Mark all as read" in the header marks informational items
  only. Needs-you items cannot be marked read; they end when answered.
- Mark as read/unread per row in the overflow menu.
- Dismissing a toast does not mark the item read. A toast is easy to close by accident.

## 8. Toasts

A toast is an **ephemeral echo of a new inbox item**: same id, same text, same action. Rules:

- Shown once, when the item is new and the person is not on its target page.
- Not shown while the panel or `/notifications` is open; the list shows "2 new, show" instead of
  pushing rows down under the focus.
- Needs-you toasts stay (`needsYou`), as today. Each toast gets a "View all" link to the inbox.
- A collapsed group toasts once: "3 scheduled runs finished".

## 9. Global announcements (admin broadcast)

Not in a toast. They show as a **banner at the top of the content pane**, above the page, info
or warning tone, dismissible per announcement. A copy sits in the inbox under its date so the
person can find it again. "Critical" announcements (maintenance in progress) cannot be dismissed
and do not count in the badge. The banner is a `region` with a label, not `role="alert"`; the
announcer says it once per session.

## 10. States

- **Loading**: three skeleton rows, `aria-busy="true"` on the list, text "Loading
  notifications…" (pattern from `ActivityPage.jsx`, line 132).
- **Empty**: "You are all caught up." plus one line: "We tell you here when a task, workflow or
  chat needs you or finishes." Link to settings.
- **Unread filter empty**: "No unread notifications."
- **Error**: red notice with "Try again", said once by the announcer. The bell keeps the last
  known badge.
- **Switched off by admin** (feature flag off): no bell, no route entry in the sidebar; a direct
  load of `/notifications` shows "Notifications are turned off on this server." Toasts fall back
  to today's behaviour.

## 11. Settings page

No user settings page exists today. Add "Notification settings" to `UserAuthMenu` (sidebar
footer) and the gear in the panel header. Route `/settings/notifications`.

```
+--------------------------------------------------------------+
| Notification settings                                        |
| Choose what reaches you and how.                             |
|                                                              |
|                               In the list   Pop-up           |
| Waiting for you (approvals,     [x] locked   [x]             |
|   questions)                                                 |
| Scheduled runs finished          [x]         [ ]             |
| Scheduled or workflow failed     [x]         [x]             |
| Workflows finished               [x]         [ ]             |
| Chats answered while away        [x]         [ ]             |
| Results ready                    [x]         [x]             |
| Messages from tasks              [x]         [x]             |
|                                                              |
| Browser notifications   Not available on this server.  (lock)|
|                                                              |
| Set by your administrator: (lock) rows are fixed.            |
+--------------------------------------------------------------+
```

It is a table with row headers and real checkboxes, each labelled "{kind}, {channel}". Saved on
change with a polite "Saved". "Waiting for you" in the list cannot be turned off. On mobile
each kind becomes a fieldset with two switches stacked.

## 12. Keyboard and screen reader

- Bell: `button`, `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls`.
- Open: focus moves to the panel heading (`tabindex="-1"`). Tab order: filter, header actions,
  then each row's title link, primary action, overflow. Esc closes and returns focus to the bell.
- Focus does not get trapped (non-modal), but leaving the panel with Tab closes it.
- List is `ul` and `li`. Each row is labelled by its title. No `role="feed"`.
- New items while open: announced through the page announcer ("2 new notifications"), never
  inserted above the focus.
- Optional shortcut: none in v1. Single-key shortcuts fail WCAG 2.1.4 without a setting.
- Targets 24 px minimum (2.5.8), 44 px on mobile.

## 13. Dark mode and German

- Use tokens: `bg-surface`, `border-line`, `text-fg`, `text-fg-tertiary`. The needs-you pill
  keeps the amber-700 and white pair in both modes (4.5:1). Red failure icon uses
  `text-red-600 dark:text-red-400` like `ToastHost`. Unread dot needs 3:1 against both surfaces.
- German runs about 35 % longer. "Alle als gelesen markieren" does not fit a 400 px header with
  three icons: below 440 px it moves into the overflow menu. Group headings like "Wartet auf Sie"
  fit. Titles wrap (`break-words`), never truncate the server reason. Test with the longest
  string: "3 geplante Ausführungen abgeschlossen".

## Three biggest risks

1. **Badge noise.** If chats-answered and scheduled successes count, the badge is never zero and
   people stop looking. Keep the count for needs-you only.
2. **Two truths.** Activity, the chat dot, Tasks and the inbox drift apart if read state lives in
   the client. Read state must be server-side and follow the object.
3. **Panel overlaps content on small laptops** (1280 px with sidebar open leaves little room).
   Test the panel over a chat with the composer focused.

## Three open questions

1. Do we really drop the Activity count badge, or does the PO want Activity to stay the "home" of
   needs-you items with the bell only for history?
2. Do admin announcements need targeting by group in v1, and an expiry date?
3. Should chats answered while away appear in the inbox at all, given the sidebar dot already
   says it? I lean yes, but off for pop-ups by default.
