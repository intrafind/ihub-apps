---
description: "Set in one place what one person may use and store, how long chats, files and runs are kept, and how long runs may take."
audience: admin
type: reference
adminPage: /admin/limits
---

# Limits and Retention

**Admin → Platform → Limits & retention** (`/admin/limits`) holds every limit and retention period
that applies to the whole installation. It lists them in four groups:

- **Usage**: how many tokens one person may use across all models, and when the budgets reset.
- **Storage**: how much one person, one chat and the whole server may store in uploaded files.
- **Retention**: how long chats, files and runs are kept before the daily cleanup deletes them.
- **Runs**: how long one answer may take and how many scheduled runs execute at once.

Each group is a card that shows the values in force. **Edit** opens the group's settings. A
change applies right away, without a restart. The audit log records every change of a limit with
its old and its new value.

Below the cards, the page names the groups that change a value for their members, with a link to
each group. Who is close to a limit is shown under **Usage Reports → Limits & quotas**.

## Choices instead of special numbers

A field offers a choice instead of a number with a hidden meaning:

- **Limit to** a number, or **No limit**.
- **Delete after** a number of days, or **Keep forever**.
- Original files: **Delete after** a number of days, or **As long as the chat**.

Temporary chats always expire, so they have no "keep forever". Sizes are entered in MB or GB.

## All settings

The values stay at the keys the features read in `platform.json`; config-as-code keeps working. On
disk, "no limit" and "keep forever" are `0` for most keys and a missing key for the token budgets.

| Group | Setting | Key in `platform.json` | Default |
| --- | --- | --- | --- |
| Usage | Budget across all models per day, week, month | `usageLimits.allModels.day` / `week` / `month` | no limit |
| Usage | Reset schedule | `usageLimits.resets` | daily 00:00, Monday, 1st of the month |
| Storage | Files per person | `uploads.quotas.maxUserBytes` | 1 GB |
| Storage | When full, remove the oldest originals first | `uploads.evictOldestOriginalsOnQuota` | on |
| Storage | Files per chat, number of files per chat, largest file | `uploads.quotas.maxChatBytes`, `maxChatFiles`, `maxFileBytes` | 100 MB, 25, 25 MB |
| Storage | Messages per chat | `chats.maxMessagesPerChat` | 2,000 |
| Storage | Inference API files: number and size per person | `uploads.quotas.maxApiFiles`, `maxApiBytes` | 200, 1 GB |
| Storage | All uploaded files | `uploads.quotas.maxServerBytes` | 50 GB |
| Retention | Kept chats, counted from the last message | `chats.retentionDays` | 90 days |
| Retention | Chats per person | `chats.maxChatsPerUser` | 200 |
| Retention | Temporary chats | `chats.temporaryRetentionHours` | 24 hours, at most 720 |
| Retention | Original files | `uploads.originalRetentionDays` | 14 days |
| Retention | Finished workflow runs | `workflowState.retentionDays` | 30 days |
| Retention | Scheduled task runs | `scheduledTasks.runRetentionDays` | 90 days |
| Retention | Projects, counted from the last change | `projects.retentionDays` | keep forever |
| Retention | Run log | `runLog.retentionDays` | 90 days |
| Runs | Time limit of an answer, tool rounds per answer | `runs.interactive.*` | 60 minutes, 50 |
| Runs | Scheduled runs at the same time, per person, longest run | `runs.unattended.*` | 4, 1, 30 minutes |

The audit log and the provenance records are listed under **Retention → More** with their period.
Change the provenance period on **EU AI Act**. The audit log period has no admin page yet: set
`audit.retentionDays` in `platform.json` and restart the server.

### When a cleanup is off

Some periods only apply while their daily cleanup is on. While it is off, nothing is deleted, and
the card shows **Cleanup off**:

- **Finished workflow runs**: installations upgraded with existing workflow runs start with this
  cleanup off (`workflowState.cleanupEnabled`). Saving a period on this page turns it on;
  **Keep forever** leaves it off.
- **Run log**: the switch is **Delete old runs daily** on **Chat History** (`runLog.cleanupEnabled`).
- **Audit log**: `audit.cleanupEnabled` in `platform.json`. Usage reports keep their own
periods; see [Usage Reporting](usage-reporting.md#storage-and-retention).

Groups can lower token budgets, file storage and run limits for their members on the group's page.
See [Usage Limits](usage-limits.md#the-levels) and [Run limits](usage-limits.md#group-overrides).

## Where these settings were before

| Setting | Before |
| --- | --- |
| Budget across all models, reset schedule, run limits | **Usage Reports → Limits & quotas** |
| Chat retention, chats per person, messages per chat, temporary chats | **Chat History → Chat history** |
| File limits, original files, when full | **Chat History → Uploaded files** |
| Run log retention | **Chat History → Run ledger** |
| Scheduled task runs | **Scheduled Tasks** |
| Workflow runs, projects | `platform.json` only |

**Scheduled Tasks** keeps its other settings and links here for run retention and runs at the same
time. **Chat History** still switches the chat history, sharing, titles and the run ledger on and off,
and **Run retention now** still runs the cleanup on demand.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/admin/limits` | Every setting: `id`, `category`, `block`, `unit` (tokens, bytes, count, days, hours, minutes, switch), `default`, `min`, `max`, `none` (`noLimit`, `forever`, `withChat` or `null`), `readOnly` and `manageAt` (none: set in `platform.json`), `restartRequired`, `cleanupOff` (the
cleanup switch is off, so `effective` is `none`), `cleanupAt` and `cleanupTurnsOn`, and `saved` and `effective` as `{ mode, value }` with mode `default`, `none` or `set`. `groupOverrides` lists the groups that change a group of settings. The `ETag` header carries the revision of `platform.json`. |
| `PATCH /api/admin/limits` | A JSON Merge Patch keyed by id. A whole number sets the value in the base unit (bytes, tokens, days, hours, minutes). `"none"` sets no limit or keep forever. `null` restores the default. A switch takes `true` or `false`. An unknown or read-only id, or a value outside its range, returns `400 VALIDATION_FAILED` with one entry per field. A stale `If-Match` returns `412`. |

Example:

```http
PATCH /api/admin/limits
Content-Type: application/json

{ "retention.keptChats": 30, "storage.maxUserBytes": 209715200, "retention.projects": "none" }
```
