# Breaking Changes — Unreleased

## Server: log lines name the user by pseudonym, not by login

**For:** admins · operators · **Action:** required after upgrading, only if you search logs by
user

**Affects you if:** your saved log queries or alerts (console, `logs/app.log`, Loki or another log
store) filter on the `userId`, `username` or `email` field, or on a login in the message text.

Log lines carried the user's login, email address or Windows name in clear text. Every log line
now follows **Admin → Telemetry → User on spans**, also when telemetry is off:

- **Pseudonymised** (default): `user.hash`, the same value as on the user's spans. No `userId`,
  `username` or `email`.
- **Not recorded**: no user.
- **Clear text user id**: `userId`, as before.

This covers the user of a request and the lines that name a user themselves: sign-ins (NTLM,
LDAP, OIDC, proxy), OAuth tokens and consents, integrations, MCP, workflows, voice and admin
actions. A line that names a second person, such as the account an admin changed, names them by
role: `target.user.hash` (or `targetUserId` in clear text mode) next to the admin's `user.hash`;
the account whose tokens, consents or connections were revoked is `account.user.hash`. An actor
that is not a person (dynamic client registration, user deletion, an agent or a run) is written in
clear as `actorKind`. The iFinder JWT subject is no longer in the message text; it is `subject.user.hash`. The audit log
is not changed.

**What to do:**

1. Switch log queries on `userId`, `username` or `email` to `user.hash` (and `target.user.hash`
   for admin actions on an account). A user's spans show their `user.hash`.
2. Or choose **Clear text user id**, where your works agreement allows it. Lines that used to
   carry `username` or `email` then carry the `userId`.

**If you do nothing:** queries on `userId`, `username` or `email` find nothing.
**Configure:** `telemetry.spans.userIdMode`: `pseudonymised` (default), `off` or `clear`; no
restart needed.
**Learn more:** [Logging → Automatic request context](../../logging.md#automatic-request-context-user-oauthclientid-ip),
[Logging → Logging a user yourself](../../logging.md#logging-a-user-yourself-userlogfields)
