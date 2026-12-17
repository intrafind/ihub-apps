# UX research memo: notification center for iHub 6

Author: UX researcher (panel). Status: input for discussion. Based on the brief, the code it names
and published research (sources at the end). No user data from iHub yet; claims about iHub users are
hypotheses to test.

## 1. Mental model: an inbox of things for you, not a feed

People treat a bell in three ways:

- **Feed** (Teams Activity, Slack Activity). It scrolls, nothing needs clearing, and people stop
  reading it once it gets busy.
- **Inbox** (GitHub, Linear). Items arrive, you triage them, and you clear them ("Done").
- **To-do.** An item leaves the list when the work is done, not when you click it.

iHub has two kinds of item, and they need different models. Mixing them is the main design risk.

1. **Waiting for you**: approvals, questions, failed runs that need a decision. This is a to-do list.
   The item leaves the list when the person acts in the chat or task. Clicking "Done" must not
   resolve it. The Activity section "needs_you" (`server/services/run/myActivity.js`) already works
   this way. The bell must show the same list, not a copy with its own state.
2. **While you were away**: a scheduled result is ready, a long answer or workflow finished, a
   `notify_user` notice arrived, someone added you to a project. This is an inbox. "Read" and
   "Done" apply here.

Admin announcements are a third kind. Keep them out of both lists (see section 6).

I disagree with #1496 and PR #2057 on one point: they built a generic event feed (`job.*`) with
progress toasts. A feed of job events reproduces Teams' Activity tab, which people mute.

## 2. Personas

- **Knowledge worker** (most users). Uses chat, has two or three scheduled tasks ("Monday press
  summary"). Wants to know when a result is ready and when something failed. Checks the bell a few
  times a day. Risk: a daily task produces 20 "finished" items a month that train them to ignore
  the bell.
- **Power user** (agents, workflows, sub-agents). Runs many things in parallel. Needs "waiting for
  you" to be fast and exact. Hates per-step noise. Wants per-task control and a full history (the
  Activity page).
- **Admin.** Needs a way to broadcast (maintenance, new apps). Their personal bell should not fill
  with system health. Operations alerts belong in monitoring, not the bell.
- **Occasional user** (once a week). Comes back to a pile of items. Needs a short summary
  ("3 results, 1 failed") and a one-click "Mark all as read". Without it they never open the
  panel again.

## 3. PO questions: what goes in, what is too much

**In:**
- Every "waiting for you" item, each with its reason and action. This is already a project rule.
- Scheduled task finished, failed or waiting for approval. This is the most valuable item; today it
  is a one-off toast per browser.
- `notify_user` notices.
- A chat answer or workflow that finished **while you were away**: you left the chat, or the tab was
  hidden, and the run took longer than about 30 s. If you watched it finish, no item.
- Being added to a project, or a change of your access level.

**Too much (do not notify):** started, queued or progress events. Sub-agent completions (roll them
into the parent). Runs with `no change`. Every success of a task that runs more often than daily
(default: notify only on failure or approval). Edits by others inside a project. System health for
non-admins.

Repeated alerts are the best-supported driver of alert fatigue. Clinical decision support has
override rates of 50 to over 90%. Response fell about 2.7% a week under repeated exposure. Cutting
repeats is a more promising fix than cutting total volume. So: **collapse repeats**. One item per
task per day ("Press summary: ran 3 times, 1 failed"). One item for consecutive failures ("failed
3 times since Monday"), not three.

## 4. What "read", "done" and "dismissed" mean to people

- **Read** means "I have seen it". Mark an item read when the person opens its target (the chat,
  task or result), not when the panel opens. Opening the panel clears only the badge's "new"
  highlight. GitHub keeps read items in the inbox; people understand that.
- **Done** means "out of my list". This applies only to inbox items. Done items stay findable
  under a filter (GitHub keeps them for months).
- **Dismiss** is ambiguous. On an approval it reads as "reject". Never offer it on "waiting for
  you" items. For those, the only exits are acting, or snoozing if we must.
- **Mark all as read** must exist. **Mark all as done** is a separate, explicit action.
- **One state on all devices.** Today `ScheduledTaskNotifier.jsx` keeps "seen" in localStorage, per
  browser. People expect read state to follow them from laptop to phone. Opening a chat must clear
  both the sidebar dot and the bell item, as one state.
- **Badge:** show the count of "waiting for you" only. Show a plain dot for unread "while away"
  items. A count that includes FYI items inflates and stops meaning "act".

## 5. Preferences people actually use

People rarely configure global matrices. They use two things:
- **A per-source mute at the moment of annoyance.** Put it on the item: "Notify me for this task:
  every run / only failures and approvals / never".
- **Quiet hours.** These matter for push and email (#3198), not for an in-app list the person opens
  themselves. In-app, the rule is: toast only when the person is present and the item is "waiting
  for you" or a failure. Everything else goes into the list silently.

The evidence for batching is mixed. Mark et al. found no stress reduction from email batching.
Horvitz's "bounded deferral" (hold an alert briefly, deliver it at a break) is a better fit: hold
FYI toasts while the person is typing in a chat.

## 6. Global announcements (admin broadcast)

People read announcements that are rare, short, targeted, have an end date, and appear once. People
stop seeing permanent banners. Proposal:
- An admin creates an announcement with text (DE and EN), audience groups, severity (info or
  critical), start and end date. Admin text is not model text.
- **Info:** pinned at the top of the panel, not counted in the badge after the first view.
- **Critical** (maintenance window): one dismissible banner above the app header, at most one at a
  time, dismissal stored on the server.
- No announcement toasts.

## 7. Accessibility (WCAG 2.2 AA, BITV)

- Bell button: the accessible name includes the state ("Notifications, 2 waiting for you"). Do not
  announce every badge change.
- New "waiting for you" items: one polite announcement through the existing announcer (SC 4.1.3).
  Throttle bursts into one sentence ("3 new items").
- Panel: a disclosure or a non-modal dialog. Focus moves to its heading. Esc returns focus to the
  bell. Items are a real list. Every action is a button with item context in its name (the
  existing toast close label does this well).
- No meaning in colour or the dot alone. No bell shake (respect `prefers-reduced-motion`).
- Show absolute time in a `<time datetime>` element next to the relative time.
- Toasts at bottom right can cover the focused element (SC 2.4.11, Focus Not Obscured). Check this
  with zoom at 200% and 400%.
- "Waiting for you" toasts stay until closed (SC 2.2.1). `needsYou` already does this.

## 8. Wording pitfalls (DE/EN)

- "Posteingang" (inbox) suggests email. Use **"Benachrichtigungen"** for the bell and the panel
  title. It has 18 characters, so test the layout. Reuse the existing **"Wartet auf Sie"** for the
  to-do section.
- "Verwerfen" (dismiss) sounds like "reject". Use **"Ausblenden"**, or avoid the action entirely.
- "Erledigt" (done) on an approval suggests the approval happened. Show it on inbox items only.
- Keep the formal "Sie", as the existing strings do. "Wiedervorlage" (follow-up) is already used and
  well understood.
- Say "chat", not "thread", per the project rules. Say "result" rather than "run" to occasional
  users.
- No titles or model text in a toast or (later) push payload, per #3198. Inside the
  authenticated panel, titles are needed to tell items apart. Confirm this with privacy.

## 9. Research plan (before building, 2 to 3 weeks)

1. **Count first.** Measure per user per day: scheduled runs, failures, approvals, notices,
   long chat answers. Use counts only, no content. This tells us real volume before we guess.
2. **Card sort (8 users).** Sort 25 event types into "interrupt me / show in list / never".
3. **Prototype test (6 to 8 users).** Include all four personas, at least 4 native German speakers
   and 1 screen-reader user. Use a clickable bell and panel with seeded data, including a returning
   occasional user with 15 items.

Hypotheses, each with a pass mark:
- H1: Users expect an approval to leave the list only when they act. 6 of 8 users do not click
  "Done" to resolve it.
- H2: Opening the panel should not mark items read. Most users are surprised when unopened items
  turn read.
- H3: A badge counting only "waiting for you" is understood. 6 of 8 users explain it correctly.
- H4: Grouped daily task items beat one item per run. Users prefer them and find the failure
  faster.
- H5: Users find the bell and the Activity page understandable as "short list" and "full view".
  If not, merge them.
- H6: "Ausblenden" and "Erledigt" are understood without being read as "reject" or "approved".
- H7: A screen-reader user can find, open and act on an approval in under 1 minute without help.

## 10. Three biggest risks

1. **Two lists for one thing.** If the bell and Activity's "needs_you" have separate state, people
   act in one place and the other still nags them. Trust in both collapses.
2. **Fatigue from scheduled successes.** Daily and hourly tasks flood the list. People stop opening
   it and then miss approvals.
3. **Read state per browser.** Keeping today's localStorage approach means items return on every
   device and "read" feels broken.

## 11. Three open questions

1. Does the "while away" rule use a server notion of presence (open SSE or a recent poll), or the
   client's tab visibility? This changes what counts as "away".
2. Do project members get items when another member's shared task fails, or only the owner?
3. How long are done items kept? This is a retention and privacy decision for public-sector
   customers.

## Sources

- Gloria Mark on interruptions (on average 23 min before interrupted work is resumed):
  [Gallup](https://news.gallup.com/businessjournal/23146/too-many-interruptions-work.aspx),
  [Fast Company](https://www.fastcompany.com/944128/worker-interrupted-cost-task-switching)
- GitHub inbox, Read vs Done:
  [docs](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox)
- Alert fatigue, override rates and repeats:
  [PMC5387195](https://pmc.ncbi.nlm.nih.gov/articles/PMC5387195),
  [JAMIA 25(5):476](https://academic.oup.com/jamia/article/25/5/476/4569609),
  [PMC4187095](https://pmc.ncbi.nlm.nih.gov/articles/PMC4187095)
- Pielot et al., 63.5 notifications a day, viewed within minutes:
  [MobileHCI 2014](https://ic.unicamp.br/~oliveira/doc/MHCI2014_An-in-situ-study-of-mobile-phone-notifications.pdf)
- Iqbal and Horvitz, notifications off:
  [CSCW 2010](https://www.erichorvitz.com/shamsi_iqbal-eric_horvitz_cscw_2010.pdf).
  Mark et al., batching does not lower stress:
  [MSR](https://microsoft.com/en-us/research/?p=238239).
  Bounded deferral: [MSR](https://www.microsoft.com/en-us/research/?p=152855)
