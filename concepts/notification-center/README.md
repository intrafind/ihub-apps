# Notification center

_Concept, 2026-12-17, decisions of 2026-12-19. Status: agreed direction, designs in review, for the iHub 6 tasks and workflows release._

A panel of four roles wrote this: a product manager, a UX researcher, a UI designer and a software
engineer. Each wrote a memo first (in this folder). This page is the result of the discussion: the
decisions, where the panel disagreed and how that was settled, the design, a premortem and the
questions only the product owner can answer.

It replaces the design of issue #1496 and of the closed draft PR #2057, answers the open question of
#3198 ("does the notification center ship first?": yes), and takes the place of #1498 for
notifications.

> **Changed on 2026-12-28:** Activity and notifications are one feature. The bell has one page,
> `/notifications`: what waits, runs and is scheduled, then what happened. The feature `activity`, its
> sidebar entry and the tabs on `/activity` are gone, and `notifications` is on by default. Where
> this document says otherwise, `docs/notifications.md` wins.

## Why now

iHub 6 moves work off the screen. Scheduled tasks, workflows, background sub-agents (#3196) and
follow-ups (#3197) finish, fail or wait for approval while the person is somewhere else. Today the
news reaches them through four channels that do not know about each other:

| Channel | What it shows | Problem |
|---|---|---|
| Activity page (`/activity`, #3782) | what runs or waits **now** | a finished run disappears from it |
| Toasts (`ScheduledTaskNotifier.jsx`) | scheduled run ended, `notify_user` notices | "seen" lives in localStorage per browser; a missed toast is gone |
| Chat dot in the sidebar | "this chat answered while you were away" | per chat only |
| `GET /api/schedules/_notifications` | unseen scheduled runs and notices | a scheduled-task endpoint that carries chat notices |

So "what happened while I was away, and what do I still owe?" has no single answer. Admins also have
no way to tell users "maintenance on Friday at 18:00" inside the product.

## The rule that decides everything

> **Activity is state. Notifications are history. Toasts are interruptions.**

- **Activity** shows what is true now: running, waiting for you.
- **Notifications** keep what happened while you did not watch, until you have seen it.
- **A toast** appears only when you are in iHub and the item matters now. A toast is an echo of a
  notification, never a channel of its own.

An event earns a notification only if the person did not see it happen **and** would act on it or
want to find it later.

## Decisions

### What goes in, and what is too much

| Event | Notification | Toast (if online) | Notes |
|---|---|---|---|
| Approval, question, plan approval, needs attention | live group "Waiting for you" | yes, stays until closed | read from Activity, not stored twice (see below) |
| Scheduled run finished | yes | no | rolled up per task and day |
| Scheduled run or workflow **failed** | yes | yes | never merged with successes |
| Workflow finished (new engine, #3788) | yes | no | |
| Background sub-agent reported, follow-up woke the chat | yes, one per wake | no | only when the parent turn ended without the person |
| `notify_user` notice | yes | yes | moves here from `_notifications` |
| Chat shared with me (`users` share, `/api/shares/with-me`) | yes | no | sharing to named users exists today |
| Added to a project, access level changed | yes | no | |
| Project documents added or removed, default app changed | yes, to **all members** except the one who did it | no | rolled up per project and day |
| Admin announcement | pinned or banner | no | see "Announcements" |
| Chat answer finished while I was away | yes, rolled up per chat | no | see "Chats done" |

**Never a notification:** run started or queued, progress and step events, tool calls; a run that
finished while the person watched it; a turn that ends as `no change` (#3197); a run the person
stopped; "artifact ready" on its own (the finished entry links to the result; a second entry doubles
the count); other edits inside a project (renames, notes, member list); system health for non-admins (that is monitoring).

**Repeats are the main source of fatigue**, more than total volume. So:

- One entry per scheduled task per day: "Press summary ran 3 times, 1 failed".
- Consecutive failures of one task become one entry: "failed 3 times since Monday".
- For a task that runs more often than daily, the default is **failures and approvals only**. Every
  entry offers "For this task: every run / only failures and approvals / never" in its menu.

### Results done, workflows done, chats done

- **Results done**: the entry is "Result ready: {task}" or "Workflow finished: {name}". Its action
  opens the result: the artifact if the run produced one, otherwise the chat. The artifacts library
  (separate concept) is the place to find results again later; the notification only gets you there
  once.
- **Workflows done**: same as scheduled runs. Failed gets a red icon, "Open run", and a toast.
- **Chats done**: in release 1 (decided 2026-12-19). The entry is "Chat answered: {title}" with
  "Open chat". The server writes it when a chat answer ends and **nobody was watching**: no stream of
  the chat's owner was attached to the chat when the answer ended, and the answer ran 30 seconds or
  longer. A person who watched the answer gets nothing. Several answers in one chat become one entry
  until it is read. Opening the chat marks the entry read and clears the sidebar dot at once. It
  adds the dot to the bell, never the count, and shows no toast. The "for this kind" mute in the
  entry's menu can turn it off.

### Marking read

Read state lives **on the server** and **follows the object**, not the panel.

- An entry becomes read when its target is opened, from the panel or any other way (sidebar,
  link, Teams tab). The server marks it on the request that loads the chat, run, task or share. The
  chat dot and the entry clear together.
- Opening the panel marks nothing. Closing a toast marks nothing (a toast is easy to close by
  accident).
- Per entry: "Mark as read / unread" and "Remove" ("Ausblenden" in German, never "Verwerfen", which
  reads as "reject").
- "Mark all as read" exists for the person who returns after a week. It never touches "Waiting for
  you".
- "Waiting for you" items cannot be read or removed. They leave when the person answers in the chat
  or task. Cleared must mean handled.
- This replaces the localStorage "seen" of `ScheduledTaskNotifier.jsx`. One state on every device.

### One number

Today one waiting approval can count three times: on Activity, on Tasks (`unseenTaskRuns`) and as a
chat dot. Three numbers for one fact teach people to ignore all of them.

- The **bell** carries the only count: items **waiting for you**, capped "9+".
- Unread history shows as a **dot** on the bell, not a number.
- The Activity entry keeps its "running" glyph and loses its amber count.
- The accessible name says it in words: "Notifications, 2 waiting for you, 5 unread".

### Where it lives

- A **bell** in the sidebar header, left of the collapse button; under the brand mark in the
  collapsed rail; in the mobile top bar (`Layout.jsx`). There is no top header on desktop any more,
  so #2057's placement no longer fits.
- The bell opens a **non-modal panel**, 400 px wide, next to the sidebar: "Waiting for you", then
  "Today", then "Earlier", and "Show all".
- "Show all" and phones (under `md`) go to a **Notifications tab of the Activity page**,
  `/activity/notifications`. Activity gets two tabs, "Now" (today's page) and "Notifications". No new
  top-level route, so no change to `KNOWN_ROUTES` and `index.html`; push (#3198) links here later.
- Not shown in embed mode, to anonymous users, or with the feature off.

### Announcements (global broadcast)

A new admin page, **Admin → Announcements**.

- Fields: text in German and English (plain text plus one optional link), audience (everyone or
  groups, with inheritance), start and end time (end is required), level `info` or `maintenance`.
- `info`: pinned at the top of the panel until removed; adds the dot once. No toast.
- `maintenance`: a banner at the top of the content pane, one at a time, dismissible per person; the
  dismissal is stored on the server. While a maintenance window is in progress the banner cannot be
  dismissed. A copy sits in the list under its date.
- It expires at its end time and disappears for everyone. Deleting it removes it for everyone.
- **Statistics** (decided): admins see how many people read or hid an announcement, never who. The
  count is computed from the users' state documents and shown from 5 people up. iFinder
  announcements show no count, because iFinder does not return one.
- Stored once, not copied per user (see "Persistence").

### Announcements from iFinder

iFinder 6.9 has a notification center of its own (Utilities service, library `if-notifications`,
preview). An iFinder admin with the admin feature `fa_notifications` publishes **broadcast**
notifications of type `ADMIN_ANNOUNCEMENT`: title and body per language, an optional `context`,
`activeFrom` and `expiresAt`. Every user keeps their own read and dismissed state on them. iHub
shows these announcements too, so an admin writes news once and it reaches people in both products.

- **How iHub reads them.** For each signed-in user with an iFinder installation configured, the
  server calls the public API `GET /public-api/notifications/api/v0/my-notifications` with the
  user's iFinder token (`iFinderTokenProvider.js`, both auth modes) and the user's
  `Accept-Language`, through `httpFetch()`. It keeps only `scope: BROADCAST` and
  `type: ADMIN_ANNOUNCEMENT`, and merges them into the list as announcements with source `ifinder`.
  Targeted iFinder notifications (for example `IASSISTANT_TASK_MESSAGE`) are left out in release 1.
- **One read state for both products.** Read and hide call iFinder's `_read` and `_dismiss` for the
  user. iHub stores nothing for these items, so an announcement read in the iFinder searchbar is
  read in iHub, and the other way round.
- **Cost and failure.** The answer is cached in memory per user for 5 minutes; opening the panel
  refreshes it. If iFinder does not answer, or the user has no iFinder token, the iFinder part is
  skipped without an error, and `ihub.notifications.source.errors` (label `source`) counts it.
- **Level.** iFinder announcements carry no level and no audience. iHub shows them as `info`, to
  everyone. A maintenance banner from iFinder needs one additive field: we propose that iFinder
  publishes `data.level: "maintenance"` and iHub honours it. This is a small change on the iFinder
  side, still to be agreed with its Core team.
- **Admin page.** Admin → Announcements gets a switch "Show announcements from iFinder" (per iFinder
  installation, on by default when the flag is on) and lists the active iFinder announcements read
  only, tagged "iFinder", with "Edit them in iFinder".
- **Later.** iHub admins could publish to iFinder as well (needs a service credential with
  `fa_notifications`), so one form serves both products. Not in release 1.

### iFinder's notification center as the storage layer

With the iFinder integration on, iHub can keep its notifications in iFinder's notification center
instead of its own files. Then both products show one bell with one read state, iAssistant task
messages appear in iHub, and storage, retention and cleanup run on OpenSearch, which also removes
the "million small files" risk of the premortem.

What iFinder 6.9 offers today (Utilities service, library `if-notifications`, preview):

| Need | iFinder today | Gap |
|---|---|---|
| List per user, newest first, cursor, `since`, `unread_count` | `GET /notifications/api/v0/my-notifications` | none |
| Mark read, hide | `POST …/{id}/_read`, `…/_dismiss` | no bulk "mark all as read", no mark unread |
| Admin broadcast with start and end, per language | Administration API `POST /v0/notifications`, `BROADCAST`, `fa_notifications` | no level, no audience by group |
| Notifications for one user (run finished, shared with you) | `TARGETED`, but only published **in-process** by Java services that import the library (ragtime does) | **no HTTP API to publish one**: iHub (Node) cannot write |
| Kinds | `type` is a free string in the library; the public API lists `ADMIN_ANNOUNCEMENT` and `IASSISTANT_TASK_MESSAGE` | iHub kinds must be added to the API |
| One notification per event | create always assigns a new id | no idempotency key |
| Retention | targeted: deleted after expiry, 90 days at most | fits |

How iFinder's own services write: they share the Java library `if-notifications`
(`ifinder/notifications`). The Utilities service hosts it and serves the HTTP API; ragtime imports
the same library and calls `NotificationService` in-process. The library writes straight to two
OpenSearch indexes, `index-notifications` and `index-notification-states`. iHub could in theory
write those indexes too, but it would be a second implementation of a document format that only
the library migrates and validates, so an HTTP API is the safer way.

So iFinder can be the store once it gains, on the iFinder side: (1) a service API to publish
`TARGETED` notifications for a user, with its own admin feature, separate from `fa_notifications`
so a broadcast admin still cannot read private ones (TCC-1819); (2) an idempotency key on create;
(3) bulk mark read; (4) iHub kinds in the type list; and for announcements `data.level` and an
audience by group.

How iHub uses it: `notify()` and the list go through one `NotificationRepository` interface with two
implementations, `local` (the namespaces below) and `ifinder`. iHub picks `ifinder` when an iFinder
installation is configured, its version has the endpoints above, and the admin switches it on.
iHub keeps building the text (`textKey`, `params` and `link` in `data`, title and body rendered in
German and English at write time), and keeps its per-task preferences locally. Writes from
background runs use a service credential, reads use the user's iFinder token. If iFinder is down,
`notify()` queues the write in the local store and replays it; the list shows what it has.

The older **global news** of iFinder live in the iFinder webapp: admins manage them through the
Administration API (`/v0/global-news`, stored in the Configstore), and the searchbar reads them from
`GET /api/v2/news/items?appLanguage=…&profileId=…` and shows them in the result list per search
profile. Which ones a person hid is kept in the searchbar's user state, not on the server. iHub can
read them with the user's token and a search profile, but cannot share the hidden state with
iFinder, so iHub would keep its own. We prefer the notification center for both products and ask
the iFinder Core team whether global news move into it. **Curated recommendations**
(`/v1/search-profiles/{id}/recommendations/_search`) are best bets matched to a search query; they
are not notifications and stay out of this concept.

### Delivery: polling first, SSE later, no WebSockets

- **Release 1 polls.** One `GET /api/notifications/_summary` per tab every 60 s (what the Activity
  badge already does), plus a refetch when the panel opens and when the tab regains focus. History
  tolerates a minute; urgent items already have a sticky toast. 2,000 open tabs cost about 33 cheap
  requests a second.
- **Later, a per-user SSE stream** (`GET /api/notifications/_stream`) that sends only a "changed"
  hint, after which the client re-reads. A write on one worker reaches the worker holding the stream
  through the existing `server/clusterBus.js` (the filesystem change notifier reaches only its own
  process). One leader tab holds the stream for all tabs (Web Locks + BroadcastChannel), because
  browsers allow six HTTP/1.1 connections per origin and chat streams already use some. A slow poll
  (5 min) stays on as fallback; two stream errors return the client to 60 s. Proxies get
  `X-Accel-Buffering: no` and the 30 s heartbeat chat streams already use.
- **No WebSockets.** The data flows one way, SSE is already in the product, and many on-premises
  reverse proxies lack the upgrade configuration WebSockets need.
- What changes this answer: more than about 5,000 concurrent users, or a storage provider shared
  across hosts (`multiInstance: true`), which then has to deliver change events itself.
- The UI never depends on the transport: it reads one client store that polling or SSE refreshes.

### Persistence

No PostgreSQL (#1496 assumed it). The storage provider already gives create-only writes, owner
filters and cursors, and the event queue (`server/services/run/events/EventQueue.js`) proves the
pattern.

- **Namespace `user-notifications`**: one create-only record per notification, key
  `<sortable time>-<id>`, filed under the owner. Never rewritten, so two workers never race on it.
- **Namespace `user-notification-state`**: one document per user with `readUpTo`, the ids read or
  removed since, per-task preferences and announcement dismissals. Updated with an etag
  compare-and-set and retry. "Mark all as read" is one write.
- **Namespace `announcements`**: one document per iHub announcement (iFinder announcements stay in
  iFinder, see above). The list merges active ones the
  user's groups can see at read time. 5,000 users cost one file.
- **Retention**: 30 days, at most 200 per user; the oldest is removed past the cap, and the existing
  retention timer sweeps expired ones.
- **User deletion**: one new step in `USER_CLEANUP_STEPS` (`server/services/userDeletion.js`)
  removes records, dedupe entries and the state document.

## Design

### The record

```js
{
  v: 1, id, ownerId,
  kind,                 // closed set in shared/notifications/kinds.js
  textKey, params, fallback,   // server-built text, like myActivity.js; params hold ids and enums
  modelText,            // only for notify_user: plain text <= 300 chars, never markup, never pushed
  link,                 // relative app path built by the server, never absolute
  source: { type, id }, // the run, task, chat, share or project it is about
  groupKey,             // collapses repeats in the list
  dedupeKey,            // `<kind>:<source id>:<transition>`, one notification per event
  createdAt, expiresAt
}
```

Kinds in release 1: `run.finished`, `run.failed`, `workflow.finished`, `workflow.failed`,
`subagent.reported`, `followup.woke`, `notice`, `chat.answered`, `share.received`, `project.added`,
`project.documents_changed`, `project.default_app_changed`. A new kind is a
reviewed code change. Titles are resolved by the client from the linked object where it can, so a
deleted chat leaves no title behind in the list.

### Waiting for you is not stored twice

The panel's "Waiting for you" group is read **live** from `GET /api/runs` (the Activity list, section
`needs_you`), not from stored records. One source, so Activity and the bell can never disagree, and
no stored entry goes stale when an approval is answered elsewhere. The toast for a new waiting item
comes from the same list. When push arrives (#3198), it hooks the same run state transition.

### One producer

```js
notify({ ownerId, kind, source, textKey, params, fallback, link, groupKey, dedupeKey })
// -> { id, created: true } | { created: false, reason: 'duplicate' | 'disabled' | 'muted' | 'cap' }
```

`server/services/notifications/notify.js`. It never throws into its caller: a failed notification
never fails a run. It writes a create-only dedupe entry first, so two workers that both see a run end
produce one notification. Callers: the scheduled run end (where `taskModel.js` writes `unseenRuns`
today), the new-engine workflow end, the `delegate.report` and follow-up wake when the woken turn
ends, `notifyUser.js` (keeps its checks and limits, writes through `notify()` instead of a `notice`
event), share creation for `users` shares, project membership changes, document and default-app changes of a project (fanned out to its members, without the actor), and the end of a chat answer that no stream watched. Never from
`myActivity.js`, which is a read model and stays one.

### REST API

```
GET   /api/notifications?limit&cursor&state=unread   -> { items, nextCursor }
GET   /api/notifications/_summary                    -> { unread, latestId }  (waiting: GET /api/runs)
POST  /api/notifications/_mark-read  { ids } | { upTo }   -> 204
POST  /api/notifications/{id}/_mark-unread           -> 204
DELETE /api/notifications/{id}                       -> 204  (remove from my list)
PUT   /api/notification-mutes/{sourceType}/{sourceId}  { mode }  -> 204
DELETE /api/notification-mutes/{sourceType}/{sourceId}          -> 204
GET   /api/notifications/_stream                     (SSE, later)

GET   /api/announcements                             -> { items }  (active, for my groups)
POST  /api/announcements/{id}/_mark-read             -> 204
POST  /api/announcements/{id}/_hide                  -> 204  (a banner I closed; reads it too)

GET    /api/admin/announcements           POST   /api/admin/announcements  -> 201 + Location
PATCH  /api/admin/announcements/{id}      DELETE /api/admin/announcements/{id} -> 204
```

Errors are `ServiceError` with registry codes in `shared/apiErrors.js` (`NOTIFICATION_NOT_FOUND`,
`ANNOUNCEMENT_NOT_FOUND`).

### The row

Kind icon (from the server's `kind`), server text, time (relative under 24 h, absolute in
`<time datetime>`), unread dot plus semibold title plus hidden "Unread" text, one server-sent primary
action (`Open result`, `Open run`, `Review`, `Open chat`), and a menu (read/unread, "For this
task: …", Remove). The title links to the same target; the row itself is not a click target.
A `notify_user` text is shown as a quote labelled "Message from the task", because no person typed it.
Collapsed groups open with a disclosure button (`aria-expanded`).

### Accessibility and language

- Bell: `button` with `aria-haspopup="dialog"`, `aria-expanded`, a name that carries the state.
  The panel takes focus on its heading; Esc closes it and returns focus to the bell. Real lists.
- New items while the panel is open are announced once through the page announcer ("2 new
  notifications") and never inserted above the focus. Badge changes are not announced.
- No meaning in colour or the dot alone; no bell shake; targets 24 px (44 px on phones).
- Toasts must not cover the focused element (WCAG 2.4.11): test at 200 % and 400 % zoom, and with
  the composer focused.
- German: "Benachrichtigungen", "Wartet auf Sie" (exists), "Ausblenden", formal "Sie". "Alle als
  gelesen markieren" moves into the menu below 440 px. Test "3 geplante Ausführungen abgeschlossen".

### Settings

No settings page in release 1. People rarely configure a matrix; they mute a source at the moment it
annoys them, so the per-task choice sits on the entry. A page `/settings/notifications` comes with
push, where quiet hours and per-browser opt-in matter.

### Telemetry

`ihub.notifications.created` (`notification.kind`, `outcome`: created, duplicate, muted, cap,
error), `ihub.notifications.source.errors` (`source`: ifinder), `ihub.notifications.read` (`notification.kind`, `via`: target, panel, mark_all, remove),
`ihub.notifications.streams` gauge (later), `ihub.notifications.delivery.lag` histogram in `s`. No
user ids, titles or text. The two labels go into `ALLOWED_METRIC_LABELS`, the signals into
`docs/telemetry.md`. Creating, editing and deleting an announcement is written to the audit log.

### Feature flag and migration

Flag `notifications`, preview and off during the preview, **on by default in the iHub 6 release**
(decided 2026-12-19; the release note lists it as a changed default), added by a migration and in `server/defaults/`. Announcements
sit under the same flag. New namespaces need no migration.

## What breaks

Said plainly, because the project asks before adding compatibility shims:

- `GET /api/schedules/_notifications` and `POST /api/schedules/_notifications/_mark-seen` are removed.
  Only iHub's own client calls them.
- `ScheduledTaskNotifier.jsx` and its localStorage key go away.
- The `notice` event type leaves the per-chat event queue.
- `task.unseenRuns` is no longer written; the Tasks page "new" marker reads notifications instead.

Decided on 2026-12-19: a **clean break without a shim**, switched together with the flag, plus a one-time
startup import that turns existing `unseenRuns` and pending notices into notifications, so nobody
loses an unread item. With the flag off, today's behaviour stays.

## Disagreements and how they were settled

| Topic | Positions | Settled as |
|---|---|---|
| Chats answered while away | PM and engineer: no, the dot covers it. UX and UI: yes, if away and the answer took over ~30 s | Panel proposed no; **the product owner decided yes**. "Away" is read on the server: no stream attached at the end of the answer. Dot only, no toast. |
| Where the full list lives | PM: Activity tabs. UI: new `/notifications` route | **Activity tab** `/activity/notifications`: one destination, no new top-level route. |
| Waiting items | Engineer: stored `run.waiting` records, closed by the producer. UX: the same list as Activity, one state | **Live from Activity**, not stored. Removes the "two truths" risk entirely. |
| Badge | UI and UX: count waiting only. PM: one number, waiting plus unread | **Count = waiting**, unread = dot. A count that includes "for your information" stops meaning "act". |
| Announcements | UI: banner. PM: pinned plus toast plus banner. UX: pinned for info, banner for critical, no toast | **Pinned for info, banner for maintenance, no toast.** |
| Frequent scheduled tasks | PM: roll up. UX: default failures only | **Both**: roll up per day, and default failures and approvals only for tasks running more than daily. |
| Settings page | UI: matrix page now. UX: per-item mute | **Per-item mute now**, page with push. |

## Premortem

_It is September 2027. The notification center shipped in iHub 6 and failed. Why?_

1. **The bell was never empty, so people stopped looking, and missed an approval that mattered.**
   Every hourly task wrote an entry. Mitigation: count only waiting items; roll-ups; failures-only
   default for frequent tasks; the per-task mute; metric "finished entries per active user per day"
   watched in preview, with a target set before GA.
2. **The bell and Activity disagreed.** Someone approved in the chat, the bell still showed it.
   Mitigation: waiting items are read live from the same list; no stored copy exists.
3. **Entries never became read.** The mark-read hook ran in the web client, but people opened
   chats from Teams, Outlook or a link. Mitigation: mark read on the server, in the request that
   loads the target, with a test for each entry path (web, Teams tab, Office add-in, share link).
4. **The file store choked.** 200 records times 5,000 users is a million small files; listing and
   backups slowed down. Mitigation: the cap and the sweep ship in release 1; a load test with 1M
   records before GA; if it fails, switch to one append file per user and day behind the same
   repository interface.
5. **Duplicates after a restart.** Two workers both saw a run end and wrote two entries, or a resumed
   run wrote again. Mitigation: the create-only dedupe key per transition; a fault-harness test
   (#3786) that kills a worker between run end and notify.
6. **People lost unread results at the switch.** The old endpoint was removed and the Tasks "new"
   marker went blank. Mitigation: the one-time import, and the Tasks page reads the new records in
   the same PR that removes the old ones.
7. **A prompt injection used `notify_user` to phish.** A web page made a woken run write "Your
   session expired, sign in at …". Mitigation: plain text only, no links except the server-built
   chat link, labelled "Message from the task", rate limits as today, never pushed off-box.
8. **The works council stopped the rollout.** Announcement read lists looked like surveillance, and
   stored titles were personal data kept too long. Mitigation: no per-person read lists; titles
   resolved live, not stored; 30 days retention; documented in `docs/pii-data-handling.md`.
9. **Admins used announcements as a marketing channel.** Banners every week, people ignored the one
   about real maintenance. Mitigation: end date required, one banner at a time, `info` never as a
   banner.
10. **The flag stayed off.** It was preview, nobody turned it on, nobody learned anything.
    Mitigation: on by default in the iHub 6 release (decided); the release note says so as a changed
    default.
11. **The panel hid the chat.** On a 1280 px laptop with the sidebar open, the panel covered the
    composer, and toasts covered the focused field. Mitigation: walkthrough at 1280 px with the
    composer focused; non-modal panel closes on Tab out; WCAG 2.4.11 check.
12. **Polling woke a thousand idle tabs.** Mitigation: poll only when the tab is visible, back off to
    5 minutes when hidden, and move to the SSE hint before raising tab counts.

## Slices

1. Record, namespaces, `notify()`, dedupe, retention, user-deletion step, metrics. No callers.
2. REST API, client store, bell, panel and the Activity tab, with polling. Behind the flag.
3. Producers for scheduled runs and `notify_user`; the import; removal of `_notifications` and
   `ScheduledTaskNotifier` (the clean break); Tasks "new" marker on the new records.
4. Producers for workflows, sub-agent reports, follow-up wakes, shares and project membership;
   chat answers nobody watched; server-side mark-read on target load; per-task preferences;
   roll-ups.
5. Admin announcements: store, admin page, banner and pinned entry, audit.
   Announcements from iFinder: fetch with the user's token, cache, read and hide through iFinder.
6. Per-user SSE stream with the cluster bus hint, leader tab and poll fallback.

Each slice ships a walkthrough (`tests/walkthrough/`), a release note entry in `docs/releases/next/`
once something is visible, and `docs/notifications.md` linked from `docs/SUMMARY.md`.

## Later

- **Browser push (#3198)** reads the same records: rendered `textKey` plus `link` only, never
  `params` titles or `modelText`. It adds `/settings/notifications` with quiet hours and per-browser
  opt-in.
- **Chats answered while the tab was only hidden**, once the per-user SSE stream reports tab
  visibility. Release 1 counts a person as present while their stream is attached.
- **E-mail or Teams digest** for waiting items and failures only, admin-configured, through
  `httpFetch()` and the SSL whitelist, when customers ask.

## Research before building

Two to three weeks, in parallel with slice 1:

1. **Count first**: per user and day, scheduled runs, failures, approvals, notices and long chat
   answers, as counts only. Real volume decides the roll-up and the defaults.
2. **Card sort** with 8 users: 25 event types into "interrupt me", "show in the list", "never".
3. **Prototype test** with 6 to 8 users, at least 4 native German speakers and 1 screen-reader user.
   Hypotheses with pass marks are in [ux-research.md](ux-research.md), section 9.

## Decisions of the product owner (2026-12-19)

1. **Clean break**: `_notifications` and `ScheduledTaskNotifier` go without a shim, with the
   one-time import.
2. **Chats answered while away**: in release 1.
3. **Default**: on by default when iHub 6 ships.
4. **Announcement statistics**: how many people read it, never who.
5. **Project members**: when documents are added or removed, or the default app changes, all
   members are notified, except the one who made the change.

## Open questions

1. **iFinder level**: may we ask the iFinder Core team for `data.level: "maintenance"` on
   announcements, so a maintenance window from iFinder shows as a banner in iHub?
2. **Storage in iFinder**: do we ask the iFinder Core team for the targeted publish API, the
   idempotency key and bulk read, so that iHub can store its notifications there when iFinder is
   connected? Until then iHub stores them locally.
3. **iFinder task messages**: should targeted iFinder notifications such as
   `IASSISTANT_TASK_MESSAGE` also appear in iHub later?
4. **Large projects**: a project with 200 members and a nightly import notifies 200 people a day.
   Built: one entry per project and day, and members can mute a project from the entry.
5. **Members by group or "everyone"**: the server cannot list who is in a group of the identity
   provider, so v1 tells the owner and the members named one by one. Proposed for later: a project
   change is stored once per project and read into the lists of everyone who can open the project
   when they load their notifications.

## Panel memos

- [pm.md](pm.md): product manager
- [ux-research.md](ux-research.md): UX researcher, with sources
- [ui-design.md](ui-design.md): UI designer, with wireframes
- [engineering.md](engineering.md): software engineer

The memos are the input. Where they differ from this page, this page applies.
