# Engineering memo: notification center (iHub 6)

Author: software engineer on the panel. Grounded in the code as of Dec 2026.

## Position in one paragraph

Build one stored, per-user notification record with one producer, `notify()`. Store it in two new
runtime namespaces of the existing storage provider. Do not add PostgreSQL (#1496 asked for it; the
storage abstraction already gives us create-only writes, owner filters and cursors). Ship with
polling first, behind a single "something changed" hint. Add a per-user SSE stream in a later PR,
using the existing `server/clusterBus.js` for cross-worker fan-out. Do not use WebSockets.
`_notifications` and `ScheduledTaskNotifier` go away in one clean break, not behind a shim.

## 1. The record

Namespace `user-notifications`, key `<sortableTime>-<id>`, filed under `ownerId` (same key scheme as
`EventQueue.eventKey`, so newest-first listing is a prefix scan).

```
{ v: 1, id, ownerId, kind, textKey, params, fallback, link, groupKey, dedupeKey,
  source: { type, id }, createdAt, expiresAt }
```

- `kind` is a closed set in `shared/notifications/kinds.js`: `run.finished`, `run.failed`,
  `run.waiting` (approval or question), `run.needs_attention`, `notice` (notify_user),
  `subagent.reported`, `tool_job.ended`, later `share.received`, `announcement`.
  A new kind is a code change, reviewed.
- Text: the server builds `textKey` + `params` + English `fallback` (the pattern `myActivity.js`
  already uses). `params` hold only ids and enums, plus at most one `title` slot. The client
  resolves the title live from the linked object where it can. The model-written notice text is the
  one exception; it stays in `params.text` and is flagged `modelText: true` so no channel
  ever renders it as markup or pushes it off-box.
- `link` is a relative app path (`/apps/x/chat/y`, `/tasks/z`). Never absolute.
- `dedupeKey` = `<kind>:<source id>:<transition>` (for example `run.waiting:<runId>:<interactionId>`).
  It makes the write idempotent (section 5).
- `groupKey` lets the panel collapse repeats (ten runs of one task = one line, "+9").
- `expiresAt`: 30 days default; `run.waiting` expires when the wait ends (it is set done, see below).

State lives in a second namespace, `user-notification-state`, one document per user:
`{ readUpTo: <createdAt>, read: [ids newer than readUpTo], done: [ids], announcementsReadUpTo }`.
Why separate: the notification itself stays create-only and never rewritten, so two workers never
race on it. "Mark all read" is one write (move `readUpTo`), not N. The state doc is updated with an
etag compare-and-set and a retry, like `ScheduledTaskRepository.mutateTask`. States: unread, read,
done. "Done" means the thing behind it is resolved (approval answered, chat opened); the producer
side sets it, not only the user.

Retention cap: at most 200 records per user; `notify()` deletes the oldest past the cap. A sweep
on the existing retention timer deletes expired ones.

## 2. Global announcements: one record, not N copies

Admin announcements go in their own namespace `announcements`, one document each, with audience
(`groups` resolved with inheritance, or everyone), `startsAt`, `expiresAt`, severity, text in DE and
EN typed by the admin. The list endpoint merges active announcements the user's groups can see
into the page at read time. Read state is per user, in the same state doc (`announcementsRead`).
No fan-out writes, so 5,000 users cost one file. Deleting the announcement removes it for everyone.
Admin text is not model text and not personal data, so it may go to push later.

## 3. Producer API

`server/services/notifications/notify.js`:

```
notify({ ownerId, kind, source, textKey, params, fallback, link, groupKey, dedupeKey })
  -> { id, created: true } | { created: false, reason: 'duplicate' | 'disabled' | 'cap' }
```

Never throws into the caller (a failed notification must not fail a run). Callers:
- scheduled run ended: where `taskModel.js` pushes to `unseenRuns` today;
- `notify_user`: `notifyUser.js` keeps its checks and limits, but writes through `notify()`
  instead of a `notice` event in `chat-events`; `notice` leaves `QUEUE_EVENT_TYPES`;
- approval/question waiting and needs-attention: at the run state transition in `RunService`,
  not in `myActivity.js` (that is a read model and must stay one);
- sub-agent report: where the `delegate.report` event is created, only if the parent chat
  is not open (the server cannot know reliably, so: only when the parent run has ended);
- tool job ended: the tools-service terminal event (what PR #2057 covered).
A chat answer that finished while the user was away: no notification. The sidebar dot already
covers it; a bell entry for every answer is noise. Opt-in later if users ask.

## 4. Replacing `_notifications` and the notifier

What breaks, said plainly: `GET /api/schedules/_notifications` and `POST .../_mark-seen` are removed;
`task.unseenRuns` stops being written; pending `notice` events in `chat-events` are not shown.
Callers are only our own client (`client/src/api/endpoints/scheduledTasks.js`). No external caller
is known, so I propose a clean break with no shim. The product owner must confirm (CLAUDE.md:
ask before compat). A one-time startup import (pattern of `runtime-imports`) copies existing
`unseenRuns` and pending notices into records, so nobody loses an unread item. `unseenRuns` stays
on stored tasks until a later migration removes the field. The Tasks page "new" badge reads the new
records.

## 5. Idempotency across workers

`notify()` writes the record create-only under key `dedupe/<hash(dedupeKey)>` in a small index
namespace first; the loser of the create returns `duplicate`. This is the claim-by-create pattern
`EventQueue` already proves. Two workers that both see a run end produce one notification.

## 6. Delivery: polling vs SSE vs WebSockets

Polling is fine to start. Cost: one `GET /api/notifications/_summary` (unread count + newest id)
per tab every 60 s, already what the Activity badge does. It reads one state doc and one prefix
listing. With 2,000 open tabs that is about 33 requests/s of cheap file reads.

SSE later, not WebSockets. WebSockets need proxy upgrade config that on-prem reverse proxies often
lack; we carry no bidirectional need. SSE costs:
- one long-lived connection per tab. HTTP/1.1 browsers allow six per origin; chat streams already
  use some. Mitigation: one leader tab holds the stream (Web Locks + BroadcastChannel).
- multiple workers: the stream sits on one worker, the write may happen on another.
  `FilesystemChangeNotifier` is in-process only. Use `clusterBus.publish('notification.changed',
  { ownerId })` as a hint; the worker holding the user's stream sends `changed` and the client
  re-reads. A lost hint costs one poll interval.
- proxies that buffer: send `X-Accel-Buffering: no` and the 30 s heartbeat chat streams already use.
Fallback: the client keeps a slow poll (5 min) while SSE is up and returns to 60 s when the stream
errors twice. What changes the answer: >5k concurrent users, or a multi-host provider
(`multiInstance: true`), which needs `notifications: 'push'` from the provider instead of the bus.

## 7. REST API

```
GET   /api/notifications?limit&cursor&state=unread   -> { items, nextCursor }
GET   /api/notifications/_summary                    -> { unread, latestId }
POST  /api/notifications/_mark-read  { ids? | upTo }  -> 204
POST  /api/notifications/{id}/_dismiss               -> 204   (done)
GET   /api/notifications/_stream                     (SSE, PR 5)
admin: GET/POST /api/admin/announcements, PATCH/DELETE /api/admin/announcements/{id}
```
Errors as `ServiceError` with new codes in `shared/apiErrors.js` (`NOTIFICATION_NOT_FOUND`).

## 8. User deletion

Add one `content` step to `USER_CLEANUP_STEPS` in `userDeletion.js`: delete all keys filed under
the user in `user-notifications`, the dedupe index entries, and the state doc. Announcements are
not the user's; their read marks go with the state doc.

## 9. Push (#3198) on the same record

Push reads the same record but sends only `textKey` rendered in the user's language + `link`.
Never `params.title`, never `params.text`. Because the record separates key, params and model text,
this rule is enforceable in one function and testable.

## 10. Telemetry

`ihub.notifications.created` (labels `notification.kind`, `outcome`: created|duplicate|cap|error),
`ihub.notifications.read` (`notification.kind`, `via`: click|mark_all|done), gauge
`ihub.notifications.streams` (open SSE connections per worker), histogram
`ihub.notifications.delivery.lag` (s, create to first summary read showing it). Add the two labels
to `ALLOWED_METRIC_LABELS`. No user ids, no titles.

## 11. Flag and migrations

Feature flag `notifications` (preview, off), added to `features.json` by a migration and in
`server/defaults/`. Announcements under the same flag. New namespaces need no migration.
With the flag off, the old notifier keeps working: the removal PR flips both together.

## 12. PR slices

1. Record, namespaces, `notify()`, dedupe, retention, user-deletion step, metrics. No callers.
2. REST list/summary/mark-read/dismiss + bell + panel (polling), behind the flag.
3. Producers: scheduled runs and `notify_user`; import of `unseenRuns`/notices; remove
   `_notifications` and `ScheduledTaskNotifier` (clean break, flag-gated).
4. Producers: waiting, needs attention, sub-agent report, tool job ended; producer-side "done".
5. Per-user SSE stream with clusterBus hint, leader tab, poll fallback.
6. Admin announcements (store, admin UI, merge at read time).

## Risks

1. Double sources of truth: the Activity page (live) and the bell (stored) disagree about a waiting
   approval. Producer-side "done" must fire on every resolution path, or stale items pile up.
2. SSE connection budget and buffering proxies at customers. That is why polling ships first.
3. Notice text is model-written and may hold personal data; it must never leak into push, logs or
   metrics.

## Open questions

1. Can we break `_notifications` without a shim (only our client calls it)?
2. Should a finished chat answer ever create a notification, or only the sidebar dot?
3. Do project members get notifications for other members' runs (share/edit access), or only owners?
