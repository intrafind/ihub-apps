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

## Apps: app and workflow IDs with uppercase letters become lowercase

**For:** admins · **Action:** recommended after upgrading

**Affects you if:** an app or workflow ID has an uppercase letter, such as `MyApp`. You can check
with `grep -l '"id": *"[^"]*[A-Z]' contents/apps/*.json contents/workflows/*.json`.

Since 5.5.2 you could not save these apps and workflows in the admin pages, and they ran without
newer default settings. The upgrade now changes their IDs to lowercase, renames their files and
updates the configuration that names them. Links, chats and favorites that use the old case still
open the item. MCP tool names and A2A skill IDs follow the new case, such as `app__myapp`.

**What to do:**

1. Back up `contents/` before upgrading: the upgrade rewrites and renames files.
2. After upgrading, look for `Left the apps in` or `Left the workflows in` in the startup log.
   Such a warning names two items whose IDs differ only in case. Rename or delete one of them.

**If you do nothing:** a pair of such items stays unchanged and still cannot be saved.
**Learn more:** [Apps](../../apps.md#ids-with-uppercase-letters)

## Server: iHub needs Node.js 26 or later

**For:** operators · **Action:** required before upgrading, only if you run iHub from source

**Affects you if:** you start iHub with `npm start`, a systemd unit or another process manager on
a machine where you installed Node.js yourself. Check with `node --version`. The Docker image and
the standalone binaries bring their own Node.js, so nothing changes for you if you use them.

iHub now requires Node.js 26, the current long-term support line. Node.js 24 gets fixes later
than Node.js 26 and is no longer supported by iHub. There is no transition period.

**What to do:**

1. Install Node.js 26, for example with `nvm install 26`.
2. Point your service at it: a systemd unit or process manager may call a fixed path such as
   `/usr/bin/node`, which `nvm` does not replace. Run that path with `--version` and check that
   it prints v26.
3. Run `npm run install:all` again, then restart iHub.

**If you do nothing:** `npm install` warns with `EBADENGINE`, and building a standalone binary
stops with an error. iHub is no longer tested on Node.js 24, so it may fail at any later update.
**Learn more:** [Installation](../../INSTALLATION.md#prerequisites-installation)

## Server: workers in a container get a larger heap

**For:** operators · **Action:** none — behaviour changes

**Affects you if:** you run several workers in a container with a memory limit and do not set
`--max-old-space-size`, `--max-heap-size` or `--max-semi-space-size` yourself.

Node.js 26 reserves less memory for short-lived objects than Node.js 24. iHub now gives that
memory to each worker's heap instead: with a memory limit above 2 GiB, each worker gets 96 MB
more heap. The total memory a worker is planned with stays the same.

**Learn more:** [Scaling](../../scaling.md)
