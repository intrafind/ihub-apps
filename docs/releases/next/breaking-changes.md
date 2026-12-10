# Breaking Changes — Unreleased

## Server: log lines name the user by pseudonym, not by login

**For:** admins · operators · **Action:** required after upgrading, only if you search logs by
user

**Affects you if:** your saved log queries or alerts (console, `logs/app.log`, Loki or another log
store) filter on the `userId` field.

Every log line written during a request carried the user's login in clear text. Log lines now
follow **Admin → Telemetry → User on spans**, also when telemetry is off:

- **Pseudonymised** (default): `user.hash`, the same value as on the user's spans. No `userId`.
- **Not recorded**: no user.
- **Clear text user id**: `userId`, as before.

Log calls that name a user themselves, such as the account an admin changed, are not changed.

**What to do:**

1. Switch log queries on `userId` to `user.hash`. A user's spans show their `user.hash`.
2. Or choose **Clear text user id**, where your works agreement allows it.

**If you do nothing:** queries on `userId` find only the lines that name a user themselves.
**Configure:** `telemetry.spans.userIdMode`: `pseudonymised` (default), `off` or `clear`; no
restart needed.
**Learn more:** [Logging → Automatic request context](../../logging.md#automatic-request-context-user-oauthclientid-ip)

## Scheduled tasks: a task keeps its own tools when you save it

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** your users have scheduled tasks and you change the default integrations or web
search of their apps. Check under **Admin → Scheduled Tasks**.

A task that is saved in the form now keeps the integrations and web search it shows. Later changes
to the app's defaults no longer change what it uses. A task that was set to use the app's
defaults keeps following them until its owner saves it again.

Web search is now its own setting of a task. Older tasks that list web search tools run with web
search on, as before.

**What to do:** nothing. To give saved tasks a new default, ask their owners to switch it on in the
task form.

**If you do nothing:** saved tasks keep running with the tools they were saved with.
**Learn more:** [Scheduled tasks](../../scheduled-tasks.md#tools-and-web-search)
