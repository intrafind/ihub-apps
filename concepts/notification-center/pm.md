# PM memo: notification center ("Inbox") for iHub 6

## The problem, and who has it

iHub 6 moves work off the screen. Scheduled tasks, workflows, background sub-agents (#3196) and
follow-ups (#3197) finish, fail or wait for approval while the person is elsewhere. Today the news
arrives through four channels that do not know about each other:

- the Activity page (`/activity`): only what is live now ("Needs you", "Running");
- toasts: they vanish, and "seen" lives in localStorage (`ScheduledTaskNotifier.jsx`), so a second
  browser shows them again and a missed toast is gone;
- the unseen dot per chat in the sidebar;
- `notify_user` notices, riding on the scheduled-task endpoint (`GET /api/schedules/_notifications`).

So "what happened while I was away, and what do I still owe?" has no single answer. A finished run
leaves "Running" and then exists only as a toast you may have missed.

**End users** run a daily briefing, a weekly report workflow, a research sub-agent. In the morning
they need results and blockers in one place.

**Admins of on-prem installs** cannot tell users "maintenance Friday 18:00" or "model X replaces
model Y" inside the product. Email or Teams needs integration their IT may refuse. They need one
reliable channel that works air-gapped.

## Jobs to be done

1. "When I come back, show me what finished, failed or waits for me since I last looked." (core)
2. "When something blocks on me, make sure I notice." (Activity + sticky toast already do half)
3. "When a background run is done, take me to the result in one click."
4. "When the platform changes in a way that affects me, tell me once."
5. "Let me clear it all, and trust that cleared means handled."

## What goes in, what is too much (PO Q1, Q3)

Rule: **Activity is state (true now). The Inbox is history (happened, not yet seen). Toasts are
interruptions (I am here and it matters now).** An event earns an entry only if the person did not
see it happen and would act on it or want it later.

| Event | Inbox | Activity | Toast |
|---|---|---|---|
| Run needs approval / question / review | yes, closes itself when resolved | "Needs you" | sticky |
| Scheduled task finished | yes | no | if online |
| Workflow finished | yes | no | if online |
| Run failed or stalled (not a user stop) | yes | while stalled | yes |
| Background sub-agent / follow-up answered | yes, one per wake | while running | if online |
| `notify_user` notice | yes (moves here) | | if online |
| Admin announcement | yes, pinned until dismissed | | once |
| Chat answer finished while away | **no**: sidebar dot | | |
| Added to a project | release 2 | | |

**Too much, never an entry:** run started, step progress, tool calls; a run that finished while
the person watched it; `no change` follow-up checks (#3197 rule); a run the user stopped; "artifact
ready" as its own entry (the artifact is the run's result, so the finished entry links to it; a
second entry doubles the count); config changes, logins, quota below limit.

**Chats done:** I keep foreground chat answers out. The person started them and the sidebar dot
already says "answered while you were away". Putting every chat answer in the Inbox would make it
the noisiest type within a day. Revisit only if the metrics show people miss long answers.

I disagree with #1496: it made progress toasts and every `job.*` event a notification. That is noise.

## Global announcements (PO Q2)

Admin broadcast lives in **Admin → Announcements** (new admin page) and shows to users in two places:
an Inbox entry pinned on top until dismissed, plus a one-time toast. A `warning` level also shows a
dismissible banner above the content, for maintenance windows. Fields: DE and EN text (plain text plus
optional link), audience (all or groups, using group inheritance), start and end time, level
info/warning. No markup, no images in release 1. Announcements expire at end time and disappear for
everyone. Nothing exists in the code today (`AdminStatusNotice.jsx` is admin-only), so this is new.

## Read semantics (PO Q4)

- Two states per entry: unread, read. Read state lives on the server, so it holds in every browser.
  This replaces the localStorage "seen".
- An entry becomes read when the person opens it from the panel **or** opens its target anywhere
  (the chat, the run, the task result). Opening the result is the real signal; asking people to
  clear the Inbox by hand as well is busywork.
- Opening the bell panel does not mark entries read; it only shows them.
- "Mark all read" and per-entry dismiss. Dismiss hides; read only dims.
- "Needs you" entries cannot be cleared away: marking read dims them, but they stay listed (and on
  Activity) until the need is resolved, then show as "done". Cleared must mean handled.
- Announcements: read on first view, removed only by dismiss or expiry.

## Activity: merge, beside, or replace?

**One destination, two tabs.** `/activity` gets tab "Now" (today's sections, unchanged) and tab
"Inbox" (history, unread first). The bell in the header opens a short panel with the latest entries
and "Open all" to `/activity?tab=inbox`. The sidebar badge shows one number: "Needs you" plus unread.

Why: #3782 already made the tray the landing target, and no new top-level route is needed. Replacing
Activity loses the live view; a separate `/notifications` page splits attention again.

## Delivery and storage (PO Q5, Q6; engineer decides details)

Polling is fine to start: history tolerates a minute, and "needs you" has its sticky toast. Reuse the
60 s badge poll. No WebSockets: SSE already exists per chat and fits one-way news; a per-user stream
is release 2 if polling cost shows up. Persist per user as JSON under `contents/data/`, entries hold
references (run id, chat id) and server-decided label keys, not titles or model text; the client
resolves titles on render, so a deleted chat leaves nothing behind. Retention 30 days, cap ~200 per
user, in release 1. `notify_user` text is the one stored text, already capped at 300 characters.

## Scope

**Release 1 (Q1 2027, flag `notifications`, preview, off):** server-side Inbox store and read state;
types from the table; bell, panel, Inbox tab; mark read, mark all, dismiss; admin announcements;
polling; retention.

**Release 2:** project membership, chat/prompt sharing (once sharing exists), per-type mute, per-user
stream.

**Later:** Web Push (#3198) reads the same store with its fixed-template payload; answer to its open
question: the Inbox ships first. Email/Teams digest for "needs you" and failures only, admin-
configured, through `httpFetch()` and the SSL whitelist, when customers ask.

**Won't:** other people's runs, read receipts, mentions, anything model-triggered beyond `notify_user`.

## Success metrics measurable on-prem

No analytics leave the install, so metrics are server counters with bounded labels (`type`, `outcome`):
- entries created by type; noise check: finished entries per active user per day;
- opened vs dismissed-unread by type; target >50% for "needs you" and failures, <10% flags noise;
- time from "needs you" to resolved, before and after the flag; target a lower median;
- share of scheduled results never opened within 7 days; should fall;
- 3 to 5 customer interviews in preview; tickets "where did my result go".

## Three biggest risks

1. **Noise.** If every run writes an entry, people mark all read and stop looking.
2. **Two truths.** Inbox and Activity computed separately will disagree. Both derive from the run service.
3. **JSON storage growth** with many users times many scheduled runs. Caps ship in release 1.

## Open questions (incl. my own for the PO)

1. Does person-to-person chat sharing ship in iHub 6? If not, "shared with me" waits.
2. Does a high-frequency scheduled task (hourly) write one entry per run, or one rolled-up entry
   ("3 runs finished") until read? I propose rolling up per task.
3. Should admins see delivery stats for an announcement (how many read it), or is that surveillance
   for works councils? I propose aggregate counts only.
