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
