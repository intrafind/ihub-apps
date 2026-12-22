# Notifications in iFinder's OpenSearch (spike)

**Result:** iHub can keep its notifications in iFinder's Notification Center by writing iFinder's
OpenSearch indexes directly. Checked against iFinder's own library from `main` (commit `21ce7767`,
OpenSearch 3.10.1): iFinder lists what iHub wrote, in English and German, and every read, unread,
"mark all", remove and dismiss shows on the other side. All 29 checks of
`scripts/notifications-opensearch/check.mjs` pass.

**Recommendation:** keep `local` as the default and treat `opensearch` as a bridge for tests and
pilots. The direct path works, but it copies iFinder's rules into iHub, needs write access to
iFinder's search cluster, and breaks silently when iFinder changes its data model. The
`ifinder` adapter on the HTTP API from the TCC ticket (`ifinder-targeted-publish-ticket.md`) stays
the target.

## How it is built

`getNotificationStore()` returns the repository that `platform.notifications.storage.type`
chooses (`server/services/notifications/repositories/index.js`), set on **Admin → OpenSearch**.
The connection is the shared `platform.opensearch` block (password and API key encrypted at rest),
so later features can use the same cluster. The repository is rebuilt when the settings change, so
no restart is needed. Every repository has the
interface of `NotificationStore`, so routes, `notify()`, producers, retention and user deletion do
not change.

| Type         | Where notifications live                       | State                                                   |
| ------------ | ---------------------------------------------- | ------------------------------------------------------- |
| `local`      | iHub's storage provider (filesystem default)   | iHub's state document                                   |
| `opensearch` | `index-notifications`, one TARGETED document each | read and dismissed in `index-notification-states`; mutes and announcement marks stay local |
| `ifinder`    | iFinder's HTTP API (later)                     | today: falls back to `local` and logs an error          |

An iHub record becomes an iFinder document like this:

- `type` is `IHUB_` plus the kind (`IHUB_RUN_FINISHED`). iHub's lists filter on this prefix, so
  iFinder's own notifications (ragtime tasks, admin announcements) stay out of iHub's list.
- `context` is `ihub:<source type>:<source id>`, so a later publisher can retract by context.
- `title` is rendered on the server in English and German from `shared/i18n`, because iFinder's
  bell shows stored text and cannot translate iHub's keys. `body` stays empty.
- Everything iHub needs (text key, parameters, link, source, group key, dedupe key, model text) is
  under `data.ihub`, which iFinder stores without indexing.
- The id is derived from the person and the event (UUID-shaped hash) and written create-only. That
  is the dedupe, since iFinder has no idempotency key.

## What iFinder's Java code does that the direct path has to copy

Each of these lives in `ifinder/notifications` and is enforced only by its Java code. The direct
path copies it; an iFinder change to any of them needs the same change in iHub.

1. **`activeFrom` is always set.** iFinder sorts and filters on it, and its V1→V2 migration
   backfilled it. iHub sets it to the creation time.
2. **Exact date bounds are epoch millis.** OpenSearch rounds date strings in `lte`/`gt` up to the
   end of their last unit.
3. **Notification writes wait for the refresh** (`refresh=wait_for`), so the next list shows them.
4. **The state document is keyed by the user id** and holds `read` and `dismissed` as keyword lists
   plus times in the unindexed `at`. Writes use `if_seq_no`/`if_primary_term` with retries and no
   refresh; reads are real-time GETs.
5. **Delete on last dismiss.** A TARGETED notification is deleted once every recipient dismissed
   it, checked after the dismissal is written and deleted only at the version read before. iHub
   addresses one person per notification, so its own dismissal deletes it; the code still checks
   the other recipients as iFinder does.
6. **State pruning.** A state document with more than 500 entries drops those whose notification
   is deleted or expired on its next write, so its ids stay below `index.max_terms_count`.
7. **Ids are never reused** in iFinder, because a deleted notification leaves its states behind.
   iHub reuses an id only for the same event and person, so the state left behind is still right.
8. **Cleanup.** iFinder's cleanup job deletes expired TARGETED notifications, including iHub's
   (checked). iHub's daily sweep does the same where iFinder's Utilities Service does not run.
9. **Index creation and migration belong to iFinder.** iHub never creates or migrates the indexes
   in an installation. The check script creates them only with `--create-indexes`, for a bare
   OpenSearch.

## What does not map

- **"Mark all as read"** has no iFinder equivalent. It becomes one read mark per notification it
  covers.
- **"Mark unread"** is not in iFinder's API. The direct path removes the read mark from the
  document; the HTTP adapter will need a new endpoint or must drop the action.
- **Mutes and announcement marks** have no iFinder field. They stay in iHub's local storage.
- **iFinder's bell labels every unknown type "Announcement"** and shows no link, because the
  default template is used. A searchbar template for `IHUB_*` types would fix both.
- **Model-written text** (`notify_user`) is stored in iFinder's index under `data.ihub`. iFinder
  does not show it, but it now lives in the search cluster.

## Risks of the direct path

- iHub needs credentials with write access to iFinder's OpenSearch. Today iHub needs none.
- A schema change in iFinder (a V3 migration) is not seen by iHub. The check script fails when the
  data model version is not the one iHub was written for.
- Two codebases enforce one set of rules, with no shared tests in CI.
- User ids must match: iHub's user id has to be the user id iFinder resolves for the same person
  (same identity provider and subject claim).

## Deployed iFinder

Not checked yet: this cloud session cannot reach IntraFind's internal hosts (the proxy refuses
them), and no OpenSearch credentials for a deployed iFinder were available. The script runs from
any machine that reaches the cluster:

```bash
OPENSEARCH_URL=https://<cluster>:9200 OPENSEARCH_USERNAME=… OPENSEARCH_PASSWORD=… \
  node scripts/notifications-opensearch/check.mjs --ifinder ../ifinder
```

It writes only notifications of made-up users (`ihub-check-…`) and removes them again.
