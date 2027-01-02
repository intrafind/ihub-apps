# Breaking Changes — Unreleased

## Administrators Need the Governance Group to Read Other People's Chats

**For:** admins · **Action:** review the members after upgrading

**Affects you if:** you have administrators, or a script that exports a backup or reads other people's
chats or runs. Until now every administrator could read every chat through the API. Now this takes
membership in the new group **Governance**, which holds single people only, and a reason for each
person whose chats a member reads. Members open the **Governance** page of the admin area even without
administrator rights, and no other page.

**What to do:** open **Admin → Governance** and remove everyone who does not need the right.
The update adds all existing administrators, so nobody loses access at first. People who are signed
in with single sign-on (SSO) sign out and in again to use the right. A script that reads chats or runs
first calls `POST /api/admin/governance/accesses` with the person and the reason. In a script that calls
`GET /api/admin/backup/export` as another administrator, add
`?include=configuration,users,keys,logs`.

**If you do nothing:** your existing administrators can still read other people's chats, but only after
they give a reason. Scripts get `404` for chats and `403` for runs.
Administrators you add later cannot, and their backups hold no chats and files. A full export
without the right returns `403`.

![The Governance page: what members can do, and the list of members](../../assets/screenshots/releases/governance-page.png)

**Learn more:** [Who may read other people's chats](../../governance.md)

## Update Every Server of a Cluster at Once

**For:** operators · **Action:** required before upgrading, only if several iHub servers share one
storage

**Affects you if:** you run more than one iHub server on the same storage and update them one after
another. In this release, people can schedule an agent. A server that is not updated yet does not
know such tasks. If it picks one up, it finds no app to run and pauses the task.

**What to do:** stop all servers, update them, and then start them again. Do not let old and new
servers run side by side.

**If you do nothing:** while old and new servers run together, scheduled tasks of agents can pause.
Resume them when every server is updated.

**Learn more:** [Schedule an agent](../../scheduled-tasks.md#schedule-an-agent)

## The Docker Tag `latest` Is the Newest Stable Release

**For:** operators · **Action:** check, only if you pull `ghcr.io/intrafind/ihub-apps:latest`

**Affects you if:** you install or update iHub with the `latest` tag. Until now `latest` moved
whenever someone started an image build on the main branch, so it could hold code that was not
released yet, and a release did not move it.

**What to do:** nothing if you want the newest stable release. To follow the main branch, use the
`main` tag. For production, pin a version tag such as `5.8.0`.

**If you do nothing:** your next pull of `latest` gets the newest stable release. A pre-release
never moves `latest`.
**Learn more:** [Installation](../../INSTALLATION.md)

## iHub Does Not Start Without a Master Key It Can Keep

**For:** operators · **Action:** required before upgrading, only if one of the two cases below
applies

**Affects you if:** `TOKEN_ENCRYPTION_KEY` is not set, and either `contents/.encryption-key`
exists but cannot be read or does not hold a 64-character hex key, or there is no key file and
iHub cannot write one, for example because the contents folder is read-only. Until now iHub
started with a key that was lost at the next restart, together with every secret, token and file
encrypted under it.

**What to do:** restore a damaged key file from a backup, or set `TOKEN_ENCRYPTION_KEY` to the
key it held; `npm run storage:check` fails on a damaged key file. Without a key file, make the
contents folder writable or set `TOKEN_ENCRYPTION_KEY` (generate one with `openssl rand -hex 32`).
The check does not test whether the folder is writable, so it can pass in this case.

**If you do nothing:** the server stops at start with a `Cannot start:` line in the log that names
the problem.
**Learn more:** [Encryption Key Management](../../encryption-key-management.md#troubleshooting)

## The Docker Image Is Built on Debian Instead of Alpine

**For:** operators · **Action:** check, only if you build your own image on top of ours

**Affects you if:** your own Dockerfile starts `FROM` the iHub image and installs packages with
`apk`, or calls `/sbin/tini` or other Alpine paths.

The iHub Docker image now uses Debian slim (`node:26-trixie-slim`) instead of Alpine. Entity models
for guardrails then run on the native runtime, about five times faster. The user keeps UID 100 and
GID 101, so mounted volumes work as before. The image is about 150 MB larger.

**What to do:** in your own Dockerfile, install packages with
`apt-get update && apt-get install -y <package>` instead of `apk add`. `tini` is now
`/usr/bin/tini`.

**If you do nothing:** building your own image fails at the `apk` step. Images that only run iHub
need no change.
**Learn more:** [Docker Quick Reference](../../DOCKER-QUICK-REFERENCE.md)

## New installations encrypt stored files

**For:** operators · **Action:** check, only if you install iHub fresh

**Affects you if:** you install iHub fresh. Existing installations keep their setting.

A new installation now encrypts uploaded files, extracted text, artifacts and answer evidence on
disk (`storage.encryption.enabled` is `true` in the shipped `platform.json`). They are encrypted
with the master key in `contents/.encryption-key` or `TOKEN_ENCRYPTION_KEY`.

**What to do:** back up the master key with the contents folder. To encrypt the files of an
existing installation too, see the guide below.

**If you do nothing:** a new installation whose master key is lost cannot read its stored files.
**Learn more:** [Stored Files: S3 and Encryption](../../stored-files.md)

## An unknown key provider for project documents stops ingestion

**For:** operators · **Action:** check, only if you changed `projects.encryption.keyProvider`

**Affects you if:** `projects.encryption.keyProvider` in `platform.json` names anything other
than `local-file`. Until now iHub quietly used `local-file` instead.

**What to do:** set `projects.encryption.keyProvider` to `local-file`, the only key provider in
this version.

**If you do nothing:** adding documents to a project fails with an error that names the unknown key
provider. Documents already stored stay readable.
**Learn more:** [Encryption Key Management](../../encryption-key-management.md)

## The Users Group May Run Every Workflow

**For:** admins · **Action:** none, unless only some people should run workflows

**Affects you if:** you use workflows and the built-in **Users** group lists no workflows in
**Admin → Groups**.

Until now no built-in group granted workflows, so only administrators could run one. The update now
gives the **Users** group every workflow (`"workflows": ["*"]`). Its members see and run every
enabled workflow wherever workflows are on. People only in **Authenticated**, and guests, still need
a grant. A list you already set on **Users**, also an empty one, stays as it is.

**What to do:** nothing. To limit it, open **Admin → Groups → Users** and list only the workflows
its members may run, or none.

**If you do nothing:** every member of **Users** can run every enabled workflow.
**Learn more:** [Workflows](../../workflows.md#workflows)

## Chat Questions Are No Longer in the Log at Level Info

**For:** operators · **Action:** only if you read users' questions from the server log

**Affects you if:** you read the `query` field of `CHAT_REQUEST` log lines, for example in a log
search or a dashboard.

The `CHAT_REQUEST` line that every chat writes now carries the length of the question
(`queryLength`), not its text. Before, it held the first 1,000 characters of every question at the
default level `info`, so each question ended up in whatever collects the server's output.

**What to do:** to see questions while you troubleshoot, set the log level to `debug` in
**Admin → Logging** (`logging.level`). A `CHAT_REQUEST_TEXT` line with the same `id` then
carries the text. Set the level back afterwards.

**If you do nothing:** the server log no longer holds the text of users' questions.
**Learn more:** [Logging](../../logging.md#json-format-default)

## Notifications: a bell is in everyone's sidebar

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** people sign in to iHub.

Every signed-in person now has a bell in the sidebar. It shows what waits for them, what runs, and
what happened while they were away. It replaces two things: the pop-up about finished scheduled
tasks, and the number of new runs on **Scheduled** in the sidebar.

**What to do:** nothing. To switch the bell off, open **Admin → Features → Notifications**
(`features.notifications`). A choice you saved there before stays as it is.

**If you do nothing:** people see the bell after the upgrade. With the bell off, nobody is told that a
scheduled task finished, failed or waits; **Scheduled** still marks tasks with new runs.

**Also removed:** `GET /api/schedules/_notifications` and
`POST /api/schedules/_notifications/_mark-seen`. Scripts read `GET /api/notifications` and call
`POST /api/notifications/_mark-read` instead.

**Learn more:** [Notifications](../../notifications.md)

## Workflows on the Old Node Types No Longer Start

**For:** admins · **Action:** required if you use workflows built with nodes and edges

**Affects you if:** **Admin → Workflows** shows the notice "… workflows use the old node types".
Every workflow built with nodes and edges, shipped or your own, is such a legacy workflow.

iHub 6.0 removes the old workflow engine and the canvas its workflows were edited on. Legacy workflows are no longer offered in **Workflows**,
apps, `@` mentions, MCP and A2A. Their schedules and mailboxes start nothing, and their webhook URLs
return `404`. A legacy run that is not finished at the update ends as failed and says why, also one that waits
for a person. Old runs stay readable.

**What to do:** before the update:

1. Back up the `contents` folder. The backup and your earlier version together bring everything back.
2. Finish or cancel the runs that wait for a person.
3. List the affected workflows: `grep -L '"schemaVersion": *2' contents/workflows/*.json`. The next
   entry says which shipped ones iHub replaces for you.

After the update, open **Admin → Workflows** and choose **Show what uses them**. For each workflow you need, choose
**Convert to steps**, check the draft and switch it on. The draft has no schedules, webhooks or
mailboxes: set them again under **When it runs**, give senders the new webhook address and secret,
and choose the new workflow in your apps. Delete the old one last.
The workflows iHub shipped need nothing: see the next entry.

**If you do nothing:** your legacy workflows, their schedules, webhooks and mailboxes do not
start. Their files stay as they are.
**Learn more:** [Workflows → Legacy workflows](../../workflows.md#legacy-workflows)

## Shipped Workflows Get New Content, and Ten of Them Are Merged into Four

**For:** admins · **Action:** required if a program outside iHub starts a shipped workflow

**Affects you if:** you use the workflows iHub ships, such as **Knowledge Base Q&A**.

The update replaces every shipped workflow you did not change with its new version made of steps.
Eight keep their id. Ten are merged: the four corpus analyses into `corpus-analysis`, the two
autonomous researches into `autonomous-research`, and the four "Stellungnahmen" reviews into
`law-consultation-upload` and `law-consultation-ifinder`. Apps, permissions and schedules follow.

**What to do:** in programs that start a workflow through the API, MCP or A2A, use the new ids and
input names. If you changed a shipped workflow, it stays as it is and no longer starts: convert it.

**If you do nothing:** calls with a merged id fail. Calls with an old input name can miss a value.
**Learn more:** [Workflows → Shipped workflows](../../workflows.md#what-happens-to-each-old-default-workflow)

## Workflow Triggers Run as the Admin Who Set Them; Webhook Secrets Are No Longer Returned

**For:** admins · API developers · **Action:** check your triggers when you next save a workflow

**Affects you if:** a workflow has a `schedule` or `webhook` trigger, or a script reads a webhook's
`secret` from `GET /api/workflows` or `GET /api/workflows/{id}`.

A run that a schedule or webhook starts now acts as the trigger's owner: the admin who last saved
the trigger, with that admin's rights as a user, never with admin rights. Before, it acted as the
non-privileged `system` principal.
A trigger saved before this release keeps running as `system` until someone saves the workflow.
So does a trigger in a file that was installed from the marketplace, copied or edited by hand.
The workflow API no longer returns a webhook's secret: it returns `hasSecret`. A new secret is made
with **Create secret** in the editor and shown once.

**What to do:** after you save a workflow with triggers, check under **Admin → Workflows → Runs by
themselves** whom each trigger runs as. Keep the webhook secrets of your callers where they are, or
make new ones.

**If you do nothing:** triggers run as `system` until the next save of their workflow. A script
that reads the secret from the API gets none.

**Learn more:** [Workflows → When a workflow runs by itself](../../workflows.md#when-a-workflow-runs-by-itself)

## A suspended MCP client stays suspended when it registers again

**For:** admins · **Action:** check, only if you suspended a dynamically registered client

**Affects you if:** dynamic client registration is on and you suspended a client on
**Admin → OAuth → Clients**, for example Claude or Cursor.

Until now, the same software could register again and got a new, active client. Now it gets the
suspended client back. Users who connect it see a page that says the client is blocked.

**What to do:** check the suspended dynamic clients on **Admin → OAuth → Clients** (kind filter
**All kinds**). Activate a client people should use again, or delete it to let the software register
anew.

**If you do nothing:** software whose only client you suspended can no longer connect.
**Learn more:** [MCP integration → De-duplication](../../mcp-integration.md#de-duplication)

## New installations generate the demo account passwords

**For:** operators · **Action:** check, only if you script the first sign-in of a new installation

**Affects you if:** you install iHub fresh and sign in, or let a script sign in, as `admin` or
`user` with the password older versions shipped. Existing installations keep their passwords.

A new installation now gives the demo accounts `admin` and `user` random passwords on first start,
so no two installations share one. While the login page lists the demo accounts, it shows these
passwords, and the admin area warns that it does. They are also in `demo-credentials.txt` in the
contents folder, readable by the server's user only (on Windows, by whoever may read that
folder). No password is shipped any more. The admin area still warns while an older installation
uses the old password.

**What to do:** take the passwords from the login page or the file. Before others can reach iHub,
change them under **Admin → Users** and turn off **Show Demo Accounts in Login Form**. To choose
them yourself, set `IHUB_DEMO_ADMIN_PASSWORD` and `IHUB_DEMO_USER_PASSWORD` before the first start.

**If you do nothing:** the old password does not sign in on a new installation.
**Learn more:** [Getting started → Run the setup wizard](../../GETTING_STARTED.md#2-run-the-setup-wizard)

## Projects: the document an iFinder item links to can no longer be changed

**For:** users · admins · **Action:** none — behaviour changes

**Affects you if:** you change which iFinder document an item of a project links to.

The **Edit** dialog of an iFinder document changes its name and **For the AI**, but no longer
which document it links to. The admin project editor works the same way.

**What to do:** to link another document, remove the item, add the document from
**Add documents → iFinder**, and set **For the AI** again if needed.

**If you do nothing:** existing items keep working and keep the document they link to.
**Learn more:** [Projects → Adding documents from iFinder](../../projects.md#adding-documents-from-ifinder)

## Projects: iFinder items in projects need the iFinder grant

**For:** admins · **Action:** required before upgrading, only if a group narrows its integrations

**Affects you if:** a group whose members use iFinder in projects lists single integrations in its
**Integrations** permission instead of `*`. The shipped groups grant `*`, so they see no change.

iFinder documents and saved iFinder searches in projects now need the iFinder grant, as the iFinder
tools in a chat already did. The **Integrations** permission must hold `*`, `ifinder` or
`com.intrafind/ifinder`.

- Without the grant, adding or changing an iFinder item and creating a smart collection return
  403 `INTEGRATION_NOT_GRANTED`; so does a project's iFinder browser when iFinder is configured
  (without iFinder it returns 404 `INTEGRATION_NOT_CONFIGURED` to everyone). Such a user sees no
  smart collections, so changing one returns 404, as for any project the user cannot see.
- A member without the grant can open a shared project, but its iFinder items are unavailable and
  iHub sends iFinder no request. A chat answers without them and does not name them. The project
  page still lists them by name.
- A document linked from another project is named after its original. Such a member does not see
  that name in a chat or in the link's details when the original is an iFinder item, or when iHub
  cannot check it for them because its project was deleted or is not theirs.
- A refused browser request or change counts as the security event `integration_not_granted`;
  reading a shared project's iFinder items without the grant is not refused and is not counted.

**What to do:** in **Admin → Groups**, add `ifinder` to the **Integrations** permission of each
such group.

**If you do nothing:** the members of those groups lose their iFinder documents in projects.
**Learn more:** [Projects → Who can read a project](../../projects-data-protection.md#who-can-read-a-project)

## iFinder: documents open only in a search profile the user may use

**For:** admins · **Action:** recommended, only if iHub cannot read your users' search profiles

**Affects you if:** users open iFinder documents found outside the default search profile, and
some of these documents are now refused with 403 `INTEGRATION_SCOPE_NOT_ALLOWED`. The server log
line `Could not read the search profiles of the user` helps to confirm the cause; at the default log
level it may not be written.

A document's preview, download and details could open in a search profile the user was not offered.
They now open only in a profile iHub knows the user may use. This closes a gap, but some requests
that worked before are now refused with 403 `INTEGRATION_SCOPE_NOT_ALLOWED`.

- A document opens in the installation's default profile. When **Users may change the search
  profile** is on, it also opens in one of the user's own profiles on the allow-list; when it is
  off, granting `fi_ifinder_allow` does not open another profile.
- The profile an app pins or starts in also opens, but only when the request names that app and the
  user may use it. Attaching a document to a chat or a scheduled task of the app names the app, and
  so does refreshing the task's file before a run. iHub's previews, downloads and details do not
  name the app yet, so there a document in an app's profile outside the user's own profiles is
  refused for now. The iFinder project browser names the app once it ships.
- iHub no longer reads the document in the pinned profile instead of the one asked for.
- When iHub cannot read the user's profiles from iFinder, only the default profile opens, and an
  app's profile under the same condition. Before, any profile was passed on.

**What to do:** find out why iHub cannot read the users' profiles. If iFinder refuses the request,
give users the feature `fi_ifinder_allow` in iFinder. If iFinder cannot be reached or answers with
an error, the feature does not help: repair the connection or the iFinder service.

**If you do nothing:** for those users, documents from other profiles do not open. Search still
works.
**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## iFinder: requests now end after the request timeout

**For:** admins · **Action:** recommended, only if iFinder answers slowly

**Affects you if:** iFinder takes longer than 30 seconds to answer a search, or longer than
60 seconds to send a document's text.

iHub did not enforce the iFinder setting **Request timeout (ms)** before: a slow iFinder kept a
request open as long as it took. Every iFinder request now ends after that time, 30 seconds by
default. Reading a document's text gets 30 seconds more, 60 seconds by default.

- A request that runs out fails with *iFinder request timed out* in a chat, and with
  `504 TIMEOUT` in a project's iFinder browser.
- A project's iFinder browser still waits at most 10 seconds, whatever the setting.

**What to do:** in **Admin → Integrations**, open the iFinder installation and raise
**Request timeout (ms)** if your iFinder is slow.

**If you do nothing:** searches and document reads that took longer than the timeout fail instead
of answering late.
**Learn more:** [iFinder → Installation fields](../../iFinder-Integration.md#ifinder-installation-fields)

## Projects: a saved iFinder search counts as its hits

**For:** admins · **Action:** recommended, only if projects hold saved iFinder searches

**Affects you if:** users keep saved iFinder searches in their projects or in admin projects.

A saved iFinder search now takes as many places of a project's item limit as the documents it
reads: its number of results, or 10 when none is set. Before, it counted as one item. In a project
of 100 items, a search for 20 results leaves room for 80 more items.

- Adding, uploading, importing, copying or moving an item, creating an admin project with items,
  and asking a saved search for more results are refused when the project has no room for them:
  413 `QUOTA_FILES`, with the weight used so far in `details.used`.
- A project that is over its limit after the upgrade keeps every item. Only adding more is refused
  until items are removed or searches ask for fewer results.
- The usage bar of a project counts a saved search by its hits too, so it shows the room the limit
  leaves. The API reports this as `usage.weight`; `usage.items` stays the number of items.

**What to do:** check the projects that hold saved iFinder searches. If they need room, raise
**Items per project** in **Admin → Projects → Project settings** (`projects.limits.maxFiles`),
or lower the number of results of their searches. Saved searches and iFinder documents may take 200
items of a project at most.

**If you do nothing:** users of a full project cannot add items until they remove some.
**Learn more:** [Projects → Platform settings](../../projects.md#platform-settings)

## API: the iFinder routes of the project pickers are removed

**For:** developers · **Action:** required before upgrading, only if scripts call them

**Affects you if:** scripts of your own call one of the removed endpoints below. iHub's web client
no longer does: a project's iFinder browser replaced the old pickers.

| Removed | Use instead |
| --- | --- |
| `GET /api/projects/pickers/ifinder/profiles` | `GET /api/integrations/ifinder/profiles` |
| `GET /api/projects/pickers/ifinder/search` | `POST /api/integrations/ifinder/documents/_search` |
| `GET /api/projects/pickers/ifinder/metadata` | `GET /api/integrations/ifinder/files/{id}` |

The other routes under `/api/projects/pickers/` stay. Adding many iFinder documents to a project
takes one request: `POST /api/projects/{projectId}/items` with `{ "items": [...] }`.

**What to do:** change scripts to the routes in the right column. The search takes its parameters
in a JSON body, not in the query string.

**If you do nothing:** these calls return `404`.
**Learn more:** [Projects → API](../../projects.md#api)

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
- **Clear text user id**: `userId` in the local log, as before. Logs exported through OpenTelemetry
  (to Loki, for example) carry the login as `user.id`.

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
   for admin actions on an account). A user's spans show their `user.hash`. With **Not recorded**
   there is no `user.hash`: choose **Pseudonymised** first, where your policy allows it.
2. Or choose **Clear text user id**, where your works agreement allows it. Lines that used to
   carry `username` or `email` then carry the `userId`; queries on exported logs use `user.id`.

**If you do nothing:** queries on `userId`, `username` or `email` find nothing.
**Configure:** `telemetry.spans.userIdMode`: `pseudonymised` (default), `off` or `clear`; no
restart needed.
**Learn more:** [Logging → Automatic request context](../../logging.md#automatic-request-context-user-oauthclientid-ip),
[Logging → Logging a user yourself](../../logging.md#logging-a-user-yourself-userlogfields)

## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Required

| Check | Affects you if |
| --- | --- |
| [Install Node.js 26](#server-ihub-needs-nodejs-26-or-later) | you run iHub from source with a Node.js you installed yourself |
| [Give iHub a master key it can keep](#ihub-does-not-start-without-a-master-key-it-can-keep) | `TOKEN_ENCRYPTION_KEY` is not set and `contents/.encryption-key` is damaged, or missing on a read-only contents folder |
| [Stop all but one server on each contents directory](#a-second-server-on-the-same-contents-directory-refuses-to-start) | you run more than one server or container on one contents directory |
| [Move scripts from `GET /api/runs` to `GET /api/admin/runs`](#the-admin-run-list-moves-to-apiadminruns) | a script lists runs with `GET /api/runs` or stops other users' runs through `human-events` |
| [Move scripts from `/api/scheduled-tasks` to `/api/schedules`](#api-scheduled-tasks-move-to-apischedules) | a script or custom client calls `/api/scheduled-tasks` or `/api/admin/scheduled-tasks` |
| [Use the generated or preset demo passwords](#new-installations-generate-the-demo-account-passwords) | a script signs in to a new installation as `admin` or `user` with the old shipped password |
| [Activate or delete suspended dynamic MCP clients](#a-suspended-mcp-client-stays-suspended-when-it-registers-again) | you suspended a dynamically registered client, such as Claude or Cursor, on **Admin → OAuth → Clients** |

### Recommended

| Check | Affects you if |
| --- | --- |
| [Back up `contents/config/ui.json`, then check the look](#the-intrafind-look-is-the-standard-for-every-install) | you upgrade an existing iHub |
| [Check your theme colours in light and dark mode](#theme-the-colours-under-theme--styles-now-take-effect) | you changed a colour under **Theme & styles** |
| [Check your custom CSS in the add-ins](#theme-custom-css-now-applies-in-the-outlook-add-in-browser-extension-and-nextcloud) | **Theme & styles → Custom CSS** is not empty |
| [Let Agent Factory runs finish and copy what you still need](#the-agent-factory-is-removed) | you use **Admin → Agents** (agent profiles, their memory or agent runs) |
| [Grant workflows and projects to the owners of scheduled tasks](#scheduled-tasks-unattended-runs-never-use-admin-rights) | an admin owns scheduled tasks that use workflows or projects |
| [Raise the time limit for long answers; set the moved scheduled-run limits](#run-limits-move-to-platformruns-watched-answers-end-after-60-minutes) | answers take longer than an hour, or a script sets `scheduledTasks.maxConcurrentRuns` |
| [Let scripts that post to the app chat handle `409 CHAT_BUSY`](#the-app-chat-post-waits-for-a-running-answer) | a script or custom client posts to `POST /api/apps/{appId}/chat/{chatId}` |
| [Read the new AI-use notice text](#eu-ai-act-the-ai-use-notice-now-uses-ifinders-wording) | you kept the AI-use notice text iHub shipped |
| [Check your proxy URL patterns](#proxy-url-patterns-are-matched-without-the-query-string) | a proxy URL pattern matches text after `?` or `#`, or ends in `$` |
| [Back up `contents/` and check the startup log](#apps-app-and-workflow-ids-with-uppercase-letters-become-lowercase) | an app or workflow ID has an uppercase letter, such as `MyApp` |
| [Back up `contents/` and check the startup log](#models-model-ids-with-uppercase-letters-become-lowercase) | a model ID has an uppercase letter, such as `GPT-Custom` |

## API: scheduled tasks move to /api/schedules

**For:** developers · **Action:** change scripts that call the old path

**Affects you if:** a script or custom client calls `/api/scheduled-tasks` or
`/api/admin/scheduled-tasks`. The iHub pages already use the new path.

The scheduled-tasks API has a new path. The resources, ids and error codes stay the same, and
your tasks keep their schedules, notes, files and run history.

| Old path | New path |
| --- | --- |
| `/api/scheduled-tasks/...` | `/api/schedules/...` |
| `/api/admin/scheduled-tasks/...` | `/api/admin/schedules/...` |

This covers every route, also `/api/scheduled-tasks/{_preview,_apps}` and
`/api/admin/scheduled-tasks/settings`. Only `/api/scheduled-tasks/_notifications` and its
`_mark-seen` are gone, see [Notifications](#notifications-a-bell-is-in-everyones-sidebar).

Every list now returns `{ items, nextCursor }`. The task list and the files of a task come in one
page, so their `nextCursor` is `null`.

**What to do:** replace the path prefix in your scripts. Nothing else changes in their requests.

**If you do nothing:** calls to the old path return `404 NOT_FOUND`.
**Learn more:** [Scheduled tasks → API](../../scheduled-tasks.md#api)

## The Admin Run List Moves to /api/admin/runs

The list of every run and the admin's stop of another user's run have their own API now, under
`/api/admin/runs`. Every admin stop is written to the audit log.

- **List:** `GET /api/runs` no longer lists every run. With the preview feature `activity` on it
  is every signed-in user's list of their own running and waiting runs (an admin, too, gets only
  their own); with it off it answers `403 FEATURE_DISABLED`. The admin list is
  `GET /api/admin/runs`. It lists the
  runs of the run service (scheduled runs, and the answers of stored chats when
  `platform.runs.chatJobs` is on) with their state, the server process that runs them, how often
  they were started, whom they run as and the model; no message text. The response is
  `{ items, nextCursor, unattendedPause }` with `limit` and `cursor` (it was
  `{ items, persisted }`). Filters: `kind`, `user` (the id of the user a run runs as; it was
  `principalId`), `state`, `needsAttention`, `from`, `to`.
- **Not in the new list:** the old list held every run of the run record. The new one leaves out
  chat answers while `platform.runs.chatJobs` is off (it is on by default), legacy workflow and agent
  executions (they are under **Workflows → Executions**, `GET /api/admin/workflows/executions`), and runs
  from before the upgrade. A page looks at no more than 2000 runs, so a filtered page can be empty
  and still have a `nextCursor`.
- **Stop:** an admin stops another user's run with `POST /api/admin/runs/{runId}/_cancel`. It also
  stops the runs it started, and every call is written to the audit log with the admin, the run and
  whom it runs as. `POST /api/runs/{runId}/human-events` with `kind: "stop"` is the owner's only
  and answers `403 FORBIDDEN` to an admin who is not the owner.
- **Pause before an upgrade:** `POST /api/admin/runs/_pause-unattended` with `{ "drainMinutes": n }`
  stops new unattended runs from starting (scheduled runs, also **Run now**, and the schedule and
  webhook triggers of workflows) and lets running ones finish for `n` minutes. Chat is not
  affected. The pause stays on after a restart until `POST /api/admin/runs/_resume`. See
  [Background runs](../../background-runs.md).
- **Webhooks while paused:** a legacy workflow's webhook answers `503 UNATTENDED_RUNS_PAUSED`
  during a pause and its payload is not kept. A sender that does not retry on `503` (many do not)
  loses the event. Whether webhooks should be held instead is an open decision of the product
  owner.

**Before upgrading:** Change scripts that read `GET /api/runs` to `GET /api/admin/runs` and
follow `nextCursor` until it is `null`. A script that also needs chat answers (with
`platform.runs.chatJobs` off) or legacy workflow and agent runs finds them no longer listed; read
workflow and agent executions from `GET /api/admin/workflows/executions`. Change scripts that stop other
users' runs through `human-events` to `POST /api/admin/runs/{runId}/_cancel`. Before you pause
unattended runs, stop or redirect workflow webhook senders that do not retry on `503`: their
deliveries during the pause are lost.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## The Agent Factory Is Removed

The Agent Factory, a preview feature, is gone: its admin pages, its API and its switch. Nothing
replaces it in this release. Workflows keep running, also those with memory, inbox or planner
steps such as the shipped law consultation workflows.

- **Admin pages:** everything under **Admin → Agents** (profiles, memory, inboxes, runs, and
  **Pending Approvals & Questions**) shows the not-found page. The sidebar entry is gone.
- **The list of open workflow questions moved:** **Pending Approvals & Questions** also listed the
  open steps of workflow runs. They are now under **Admin → Runs → Waiting for an answer**.
- **API:** `/api/agents/{runs,profiles}` (start, list, read, stream, artifacts, cancel and resume
  of agent runs) and `/api/admin/agents/{profiles,inboxes,memory/shaper-prompt}` (profiles, their
  memory, inboxes) answer `404` with an `application/problem+json` body and the code
  `NOT_FOUND`, as every API path no route serves now does (it used to be an HTML page).
- **Switch:** **Agent Factory** is no longer in **Admin → Features**; the upgrade removes its
  value from `features.json` (migration V278).
- **Shipped profiles:** `claude-style-agent` and `claude-style-agent-phased` are no longer
  installed on a new installation.
- **Runs not finished at the upgrade** (running, waiting to start, or paused at an approval or a
  question) are cancelled when the server starts, with the reason `AGENT_FACTORY_REMOVED`, and are
  not resumed. Their open approvals and questions are withdrawn. Finished runs stay as they are.
  **Restart** on such a run's page, also on one that had failed, answers `409 CONFLICT`. Workflow
  runs that only wrote artifacts are no Agent Factory runs and are resumed as before.
- **Stored files stay on disk** and are neither moved nor deleted: agent profiles
  (`contents/agents/profiles/`), memory files (`contents/agents/memory/*.md`), inboxes
  (`contents/data/agent-inboxes/`), artifacts (`contents/data/agent-artifacts/`) and the agent runs
  in the `workflow-state` namespace (`contents/data/workflow-state/`).
- **App tools in workflows:** a prompt step with a list of `apps` offered them as tools only inside
  an Agent Factory run, so no workflow run offers them any more.

**Before upgrading:** Let running Agent Factory runs finish, or accept that they are cancelled.
Copy what you still need from the runs' artifacts and the memory files; afterwards no page shows
them. See
[Agent Factory (Removed)](../../agent-factory-removed.md).

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Scheduled tasks: unattended runs never use admin rights

**For:** admins · **Action:** recommended before upgrading

**Affects you if:** an admin owns scheduled tasks that use workflows or projects (check **Admin →
Scheduled Tasks** or `GET /api/admin/schedules`).

A scheduled run now gets only the workflows its owner's groups grant, also when the owner is an
admin. It loses the admin's compliance access to other people's projects: it reaches the projects
the owner owns or is a member of. An enabled admin project stays usable when an app, workflow or
agent that the owner may use links it. This also holds for a run started with **Run now**. Chats
are unchanged.

**What to do:**

1. Grant the workflows to a group of the owner (**Admin → Groups**).
2. Add the owner to the projects.
3. (Optional, this release only) set `"runs": { "chatOnRunService": false }` in `platform.json`
   and restart the server to get the old behaviour back.
4. Resume each task that already paused with `TOOL_NOT_AVAILABLE` (**Admin → Scheduled Tasks**).
   A paused task has no next run, so steps 1 to 3 alone do not start it again. Done before the
   upgrade, they prevent the pause.

**If you do nothing:** such tasks pause with `TOOL_NOT_AVAILABLE` or no longer reach those
projects.

**Learn more:** [Schedule an agent](../../scheduled-tasks.md#schedule-an-agent)

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Run Limits Move to platform.runs; Watched Answers End After 60 Minutes

Every limit on how long a run may take and how many runs execute at once is now in one block,
`platform.json → runs`, edited under **Admin → Usage Reports → Limits & quotas → Run limits**.
A change applies to the next run, without a restart. Two things change for existing
installations.

- **An answer a person waits for ends after 60 minutes.** This holds for a chat answer and for an
  app called through the OpenAI-compatible API, whether the chat is stored or not. Until now an
  answer in an unstored chat had no time limit and one in a stored chat ended after 30 minutes
  as a failed answer. At the limit the answer is now stopped as if **Stop answer** had been
  pressed: what it wrote is kept, the chat says that it stopped at the time limit and names the
  minutes, and **Continue** under the answer sends a new message that picks it up. An app called
  through the API answers with what it wrote, cut short: `finish_reason: "length"` on
  `/v1/chat/completions`, `status: "incomplete"` on `/v1/responses`, both marked
  `ihub_stop_reason: "time_limit"`. The limit is
  `runs.interactive.maxWallClockMinutes` (1 to 120 minutes). Scheduled runs keep their limit:
  the task's `maxRunMinutes`, at most 30 minutes.
- **How many scheduled runs execute at once moved.** `scheduledTasks.maxConcurrentRuns` is now
  `runs.unattended.maxConcurrent`, and `scheduledTasks.maxConcurrentRunsPerUser` is now
  `runs.unattended.maxConcurrentPerUser`. Migration V279 copies an admin's values one to one
  (a value already set under `runs.unattended` wins) and removes the old keys. The two fields
  are gone from **Admin → Scheduled Tasks → Limits**, and
  `PUT /api/admin/schedules/settings` answers `400` when a body still names them;
  `GET /api/admin/schedules` no longer returns them in `settings`. An environment override
  of an old key (`IHUB_PLATFORM__SCHEDULED_TASKS__MAX_CONCURRENT_RUNS…`) has no effect any more;
  use `IHUB_PLATFORM__RUNS__UNATTENDED__MAX_CONCURRENT` and `…__MAX_CONCURRENT_PER_USER`.
- **Groups** can lower the per-user and per-run limits for their members with `runLimits` in
  `groups.json` (the group's JSON view), resolved like the token limits: the most generous
  group counts, and no group goes above the installation's value.

The table of all run limits, with their defaults, ranges and which of them this version
enforces, is in [Usage Limits](../../usage-limits.md#all-run-limits).

**Before upgrading:** If users run answers that take longer than an hour (long research with many
tool calls), raise `runs.interactive.maxWallClockMinutes` for the installation; a group cannot
raise it, only lower it, so give groups that should keep a shorter limit a lower value with
`runLimits`. Scripts and
configuration management that set `scheduledTasks.maxConcurrentRuns` or
`maxConcurrentRunsPerUser` must set `runs.unattended.maxConcurrent` and `maxConcurrentPerUser`
instead.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Scheduled Runs of Single-Sign-On Users Pause After 30 Days Without Sign-In

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** owners of scheduled tasks sign in through an identity provider (OIDC, a
proxy, LDAP, Teams, NTLM). Tasks of local accounts are not affected.

A scheduled task acts with the groups its owner had when iHub last saw the owner. Nothing
refreshed them while the owner stayed away, so a person who left the company kept running tasks
with their old rights. Now a task whose owner has not been seen for 30 days pauses, with the
reason **Sign in again**.

- **Resuming:** the owner's next request resumes the task; missed slots are not caught up.
- **At the upgrade** no task pauses: the 30 days count from the first start.

**What to do:** tell owners whose tasks matter, or change it under **Admin → Usage Reports → Limits
& quotas → Run limits** (`platform.runs.principalMaxAgeDays`; `0` switches it off).

**If you do nothing:** their tasks pause after 30 days without a request.

**Learn more:** [Owners who stay away](../../scheduled-tasks.md#owners-who-stay-away)

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Scheduled Runs Over the Limit of Waiting Approvals End

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** one owner has many scheduled runs waiting for an approval at once.

`platform.runs.maxWaitingPerUser` (default **50**) is now enforced. A scheduled run that asks for
an approval while its owner already has that many runs waiting ends as failed (**You had as many
runs waiting for approval as allowed**) instead of waiting. A group can lower the limit for its
members.

**What to do:** raise `maxWaitingPerUser` under **Admin → Usage Reports → Limits & quotas → Run
limits** if owners keep more runs waiting.

**If you do nothing:** runs over the limit end instead of waiting for an approval.

**Learn more:** [Run limits](../../usage-limits.md#run-limits),
[Scheduled tasks](../../scheduled-tasks.md#platform-limits)

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## A Second Server on the Same Contents Directory Refuses to Start

**For:** operators · **Action:** required before upgrading, only if two servers share a contents
directory

**Affects you if:** you run more than one server or container on one contents directory (with
any number of processes, `WORKERS`, in one server).

Nothing enforced one server per directory, so a second container on a shared volume ran beside the
first and both executed the same scheduled runs. Now every start writes a record to
`contents/data/run-boots/` and refuses while the server of the previous record still runs.

- **Another host or container:** the start watches the record for 30 seconds before it listens.
  This happens only after a crash; a clean shutdown marks the record.
- **Override:** start once with `IHUB_FORCE_BOOT=1` when you are sure no other server uses the
  directory. The start is logged and audited (`force_boot`).

**What to do:** stop one of the servers before the upgrade. On Kubernetes, add a `startupProbe`,
so the liveness probe does not kill a start that waits.

**If you do nothing:** the second server refuses to start.

**Learn more:** [Multi-Server Deployment](../../multi-server-deployment.md),
[Kubernetes](../../scaling.md#kubernetes)

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## The App Chat POST Waits for a Running Answer

Answers in a kept chat now run as stored runs by default (`platform.runs.chatJobs` is on, see
"Answers Continue After a Server Restart" under Features). This changes what the app chat POST
(`POST /api/apps/{appId}/chat/{chatId}`) answers to a caller that sends a message while an answer
is still being written. A script or a custom client that calls the route directly (for example
through the browser-extension token proxy) may need a change:

- **A second message waits.** Until now it replaced the running answer at once. Now it stops the
  running answer, waits until that has ended (up to 15 seconds) and then starts its own. When the
  running answer does not end in that time, or another message took the chat meanwhile, it is
  refused with `409 CHAT_BUSY` (problem+json, `details.runId` names the run) and not stored.
- **JSON instead of a stream.** A stored run that the server process could not start at once (no
  place is free, or another process took it) is answered with `{ status: 'streaming', chatId }` as
  JSON, also when the request asked for `text/event-stream`. Its frames come over the chat's
  stream (`GET /api/apps/{appId}/chat/{chatId}`), as they do for a JSON request.
- **Chat messages count against `runs.maxQueuedPerUser`.** When an admin set that limit, a message
  over it is refused with `429 RUN_QUEUE_FULL`. Without the limit (the default) nothing changes.

Every other route is unchanged. See
[Chat Persistence → Sending a message](../../chat-persistence.md#sending-a-message).

**Before upgrading:** check scripts and custom clients that post to the app chat route: let them
handle `409 CHAT_BUSY` (send again once the answer has ended, or stop it first with
`POST /api/apps/{appId}/chat/{chatId}/stop`) and a JSON answer to a stream request. To keep the
v5.7.2 behaviour instead, set `"runs": { "chatJobs": false }` in `platform.json` before the first
start of the new version (a server restart applies it); answers then end as interrupted when the
server stops, as before.

Upgrade with the procedure in [Background Runs → Upgrading](../../background-runs.md#upgrading):
pause unattended runs, let them drain, upgrade, resume.

## Proxy: URL patterns are matched without the query string

**For:** admins · **Action:** recommended, only if a URL pattern matches the query string or ends in `$`

**Affects you if:** a pattern in **Admin → Security → Outbound Proxy** (`proxy.urlPatterns`) matches
text after `?` or `#`, such as `api-version=` or a full URL with its query, or ends in `$`.

Each pattern was tested against the whole URL, query string included, so text a user typed, such as
an iFinder search, could decide whether a request went through the proxy. Patterns now see the URL
cut at its first `?` or `#`; everything before it is tested as before.

The change works in both directions:

- **A pattern that matched only through the query now misses.** `openai\.azure\.com.*api-version=`
  no longer matches, so those requests go direct.
- **A pattern anchored at the end of the path now matches requests with a query.** `/models$`
  used to miss `/v1/models?stream=1`; now that request goes through the proxy.

**What to do:** rewrite query patterns to match the host or the path, for example
`openai\.azure\.com` instead of `openai\.azure\.com.*api-version=`. Check patterns ending in `$`
and confirm the requests they now also match should use the proxy.

**If you do nothing:** requests that matched only through their query string go direct instead of
through the proxy; where the network allows outbound traffic only through the proxy, they fail.
Requests to a path a `$` pattern names now use the proxy even when they carry a query.
**Learn more:** [Proxy configuration → `proxy.urlPatterns`](../../proxy-configuration.md#proxyurlpatterns)

## The IntraFind look is the standard for every install

**For:** admins · **Action:** recommended before and after upgrading; check your custom CSS

**Affects you if:** you upgrade an existing iHub. The chat page changes in both looks.

![Theme & styles of an install with custom CSS: Classic is chosen, and a note explains how to switch](../../assets/screenshots/releases/ihub6-classic-custom-css.png)

The upgrade moves your installation to the IntraFind look: the colours, font and shapes of
iFinder. Colours you changed stay. An installation with custom CSS stays on **Classic**, unless an
admin already chose a look. Answers get a toolbar and thumbs instead of stars, `+` and `/` open
one menu, and the chat has a new header.

**What to do:**

1. Before upgrading, back up `contents/config/ui.json`. The upgrade rewrites it for good.
2. After upgrading, check your colours in light and dark mode.
3. Check custom CSS on a test installation in both looks, as [Look](../../ui.md#look) lists. Then
   choose a look under **Admin → UI Customization → Theme & styles → Look** and save.
4. Custom CSS only in `IHUB_UI__CUSTOM_STYLES__CSS`, or `IHUB_FEATURES__INTRAFIND_LOOK=false`? The
   installation gets IntraFind. To keep Classic, choose **Look → Classic** and save. Then remove
   `IHUB_FEATURES__INTRAFIND_LOOK`: it has no effect now.

**If you do nothing:** an installation with custom CSS keeps Classic, but some of its rules may no
longer apply. Every other installation shows the IntraFind look. Apps show thumbs unless set to
stars: **Admin → Apps → (app) → Response Feedback → Rating → Five stars**.

**Learn more:** [Look](../../ui.md#look) · [iHub inside iFinder](../../embed-mode.md#ihub-inside-ifinder-hosted-mode-and-colours)

## Theme: the colours under Theme & styles now take effect

**For:** admins · **Action:** recommended after upgrading, only if you changed theme colours

**Affects you if:** a colour under **Admin → UI Customization → Theme & styles** differs from its
placeholder value, or **CSS Variables** lists an entry (`theme` in `ui.json`). If all colours still
have their shipped values, nothing changes for you.

Until now these colours had no visible effect outside the theme preview. iHub now applies them
in light and dark mode to buttons, links, selected items, the page, menus, dialogs and text.
Shipped values still mean "not customised". The editor warns when text on your colours is hard to
read.

**What to do:**

1. Open iHub in light and in dark mode and check your colours.
2. Fix any pair the editor marks as too low, for example with a lighter dark-mode primary colour.
3. Check custom CSS that reads `--ih-*` variables, colours marked as invalid, and CSS variables
   you use in dark mode, as **Learn more** describes.

**If you do nothing:** your colours apply as you set them. Custom CSS that reads an `--ih-*`
variable may get no colour, and you cannot save the UI settings while a colour is invalid.
**Learn more:** [UI Configuration](../../ui.md#after-upgrading-from-a-version-where-the-colours-had-no-effect)

## Theme: custom CSS now applies in the Outlook add-in, browser extension and Nextcloud

**For:** admins · **Action:** recommended after upgrading, only if you use custom CSS

**Affects you if:** **Admin → UI Customization → Theme & styles → Custom CSS** is not empty
(`customStyles.css` in `ui.json`) and you use the Outlook add-in, the browser extension or the
Nextcloud integration.

Until now only the web app loaded your custom CSS and theme colours. The Outlook add-in, the
browser extension and the Nextcloud sign-in page now load them too, so a rule written for the web
app can change them.

**What to do:**

1. Open the Outlook add-in, the browser extension and Nextcloud and check how they look.
2. Limit a rule with the surface marker: `html[data-surface='office'] .my-rule` applies only in
   the Outlook add-in, `html:not([data-surface='office']) .my-rule` everywhere else. The markers
   are `office`, `extension` and `nextcloud`.
3. If your custom CSS has a relative `url()`, such as `url(../uploads/assets/logo.png)`, write
   the path from the site root instead, with your path prefix if iHub runs under one:
   `url(/ihub/uploads/assets/logo.png)`. A relative path now starts at the page, not at
   `/api/theme.css`.

**If you do nothing:** your custom CSS applies on all these surfaces as written. An image with a
relative `url()` may not load.
**Learn more:** [UI Configuration](../../ui.md#css-variables-and-custom-css)

## Chat: links not from a source ask before they open

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** users open links in answers. This is every installation.

A web page or document the assistant reads can ask it to add a link to an answer. Such a link can
lead to a fake website or send data from the chat. Now only links to a source of the chat, and
plain links to pages of iHub, open with one click. Every other link has a dotted underline and an
icon. A click shows the website and the full address, and the user chooses **Open link**, **Copy
address** or **Cancel**.

![The dialog "Open link to collect.example?" with the website, the full address, Copy address, Cancel and Open link](../../assets/screenshots/releases/chat-link-not-from-source-dialog.png)

Exported chats (HTML, PDF), Outlook mail actions, **Copy as HTML** and the canvas show these links
as text with their address, whatever the setting. A link to a source now opens the address stored
with the source.

**What to do:** nothing. To show these links as text, or to open them without asking, choose under
**Admin → Security → Links in answers**.

**If you do nothing:** users confirm before a link that is not from a source opens.
**Configure:** `platform.answers.unverifiedLinks` (`confirm`, `text` or `allow`; default `confirm`).
**Learn more:** [Answer sources → Links in answers](../../answer-sources.md#links-in-answers)

## Models: model IDs with uppercase letters become lowercase

**For:** admins · **Action:** recommended after upgrading

**Affects you if:** a model ID has an uppercase letter, such as `GPT-Custom`. You can check with
`grep -l '"id": *"[^"]*[A-Z]' contents/models/*.json`.

The admin API and a file you edit by hand could hold such an ID, but the model then ran without
newer default settings. The upgrade now changes the ID to lowercase, renames the file and updates
the configuration that names the model. The provider's model name stays as it is. New model IDs
must be lowercase.

**What to do:**

1. Back up `contents/` before upgrading: the upgrade rewrites and renames files.
2. After upgrading, look for `Left the models in` in the startup log. Such a warning names two
   models whose IDs differ only in case. Rename or delete one of them.

**If you do nothing:** a pair of such models stays unchanged and runs without newer defaults.
**Learn more:** [Models](../../models.md#ids-with-uppercase-letters)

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

## Projects: large-window models load more project text in full

**For:** admins · **Action:** recommended, only if token cost matters to you

**Affects you if:** projects are used in **Read everything** or **Automatic** mode with a model
whose context window is larger than 125,000 tokens.

A request loads project text in full up to 40 % of the model's context window. Before, it never
loaded more than 50,000 tokens (`projects.loadAllMaxTokens`, 50,000 by default). That limit now
has no default: unless an admin sets one, only the context window bounds the budget.

- A model with a 200,000-token window now loads up to 80,000 tokens of project text instead of
  50,000; a model with a 1,000,000-token window up to 400,000. Each such request costs more input
  tokens, and projects that were searched before can now be loaded in full.
- Models with a window up to 125,000 tokens load the same as before.
- A model without a known context window still loads up to 50,000 tokens.
- The upgrade removes `projects.loadAllMaxTokens` from `platform.json` when it holds 50000, the old
  default. Any other value is kept and still applies.
- **Estimate tokens** says when no model with a known context window is available and 50,000
  tokens are assumed.

**What to do:** to keep the old behaviour, enter 50000 under **Most tokens loaded in full per
request** in **Admin → Projects → Project settings**, or set it in `platform.json`:

```json
{ "projects": { "loadAllMaxTokens": 50000 } }
```

**If you do nothing:** requests with large-window models put more project text into the prompt,
which uses more tokens.
**Learn more:** [Projects → Load in full or search](../../projects.md#load-in-full-or-search)

## Apps: the iFinder Search app has a single-line input

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** your users use the **iFinder Search** app, and its input in **Admin → Apps**
is still the shipped **Multi Line** field with 5 rows.

The **iFinder Search** app now has a single-line input instead of five rows, because a search is
one line. Enter sends the search; before, it started a new line. The upgrade switches the app only
where its input is still the shipped five-row field.

**What to do:** to get the five-row field back:

1. Open **Admin → Apps** and choose **Edit** on **iFinder Search**.
2. Under **Input and voice**, set **Input Type** to **Multi Line** and **Rows in a new chat** to 5.
3. Save the app. No restart is needed.

**If you do nothing:** the app shows a single-line field. An input type or row count an admin
changed stays as it is.
**Learn more:** [Apps → Input Mode](../../apps.md#input-mode)

## Shared Agents Stay for 30 Days When Their Owner's Account Is Deleted

**For:** admins · **Action:** check, only if **Admin → Features → Agents** is switched on

**Affects you if:** you delete accounts of people who shared an agent. Until now their agents were
deleted at once. Now an agent they shared is paused and kept for 30 days. Its goal and instructions
stay as the person wrote them. Everything else of the person is removed. Agents they did not share
are still deleted at once.

**What to do:** ask your data protection officer whether you may keep the goal and instructions. If
an agent is needed, open it under **Admin → Agents** and select **Give to a new owner** or **Make it
a provided agent**.

**If you do nothing:** iHub deletes the agent after 30 days. Until then nobody can use it, and the
people it was shared with see why.
**Learn more:** [When an owner leaves](../../agents.md#when-an-owner-leaves)

## Groups: the Unused Group "Agent Operators" Is Removed

**For:** admins · **Action:** check, only if you gave rights through this group

**Affects you if:** you named the group **Agent Operators** (`agent-operators`) somewhere, for
example when you shared something with it or made it the approvers of a workflow step. The group
never controlled agents: who may use them is the permission **Use agents** under
**Admin → Groups**.

The upgrade removes the group when nothing uses it: no members in iHub's own user list, no mapping
from your identity provider, no sign-in method that gives it by default, no group that inherits
from it, and no admin access. Otherwise it stays, and the server log says why.

**What to do:** before the upgrade, open **Admin → Groups → Agent Operators**. If people still need
its rights, add a mapping to keep the group. Or move them to another group and name that group in
every place that names **Agent Operators** today, such as the approvers of a workflow step.

**If you do nothing:** a place that still names the removed group gives no rights through it. Every
other group stays as it is, also the group **Agents**.
**Learn more:** [Access control](../../access-control.md)

## Workflows: a Run Has No Time Limit Unless You Set One

**For:** admins · **Action:** none, unless you rely on the limit of 5 minutes

**Affects you if:** you have workflows whose time limit nobody chose. iHub stopped their runs after
5 minutes of work. Now such a run goes on until it is done. A limit you set yourself still stops the
run. The time a run waits for a person does not count.

The upgrade removes the limit of exactly 5 minutes from your workflow files, because iHub wrote it
there by itself.

**What to do:** to limit a workflow, open it under **Admin → Workflows**, go to its settings and fill
in **Longest time a run may take (seconds)** (`config.maxExecutionTime`, in milliseconds). Do this
also if you chose 5 minutes on purpose.

**If you do nothing:** long runs finish instead of failing. A chat that starts such a workflow still
waits 5 minutes for it.
**Learn more:** [Workflows → The time limit of a run](../../workflows.md#the-time-limit-of-a-run)

## Workflows: Only the Owner Starts a Failed Run Again

**For:** admins · **Action:** check, only if admins restart other people's workflow runs

A workflow run goes on with the rights of the person who started it. So only that person can start
it again now. What an admin does to another person's workflow run is written to
**Admin → Audit Log**: cancel, delete and archive.

**Affects you if:** an admin, or a script with an admin account, starts failed workflow runs of
other people again (**Resume from last step**, or `POST /api/workflows/executions/{id}/_restart`).

**What to do:** ask the owner to open the run under **Agents & workflows → Workflow runs** and select **Resume from
last step**. Admins can still start a run again that belongs to no person, for example one
that an old schedule without an owner started. This is written to the audit log too.

**If you do nothing:** the call returns `403 FORBIDDEN`, and the run stays as it is.
**Learn more:** [Who may do what with a run](../../run-ledger.md#who-may-do-what-with-a-run)

## Workflow Webhooks: a Call Returns the Run, and the Same Call Starts One Run

**For:** admins · API developers · **Action:** check the systems that call a workflow webhook

A webhook call now returns `202` with the run it started. Before, it returned `204` without a body.
The same call sent twice starts one run. The secret in the workflow file is encrypted.

**Affects you if:** another system calls the webhook of a workflow, and it does one of these:

- It accepts only the status `204`.
- It sends the same body again to start another run. Within 30 days, iHub now returns
  `409 WEBHOOK_REPLAYED`.
- It reads the error code of a wrong signature: `WEBHOOK_SIGNATURE_INVALID`, before `AUTH_REQUIRED`.
- It sends more than 60 calls a minute to one webhook.

You are also affected if you copy workflow files between servers: a webhook secret works only on the
server that encrypted it.

**What to do:** accept every `2xx` status. If the body does not change, sign the calls with a time and a
unique id, as described in the new guide. After you copy a workflow file, create a new secret.

**If you do nothing:** the secrets and `X-Hub-Signature-256` keep working. A repeated body starts
nothing.

**Learn more:** [Start a workflow from another system](../../workflow-webhooks.md)

## Workflows That Run by Themselves: Agent Steps Ask Before They Change Another System

**For:** admins · users with personal workflows · **Action:** decide which workflows may work without asking

A mail, a webhook call or a web page can carry hidden instructions for the model. When a workflow that runs by itself has read such content, an **Agent** step now waits before a tool changes an
external system. The run asks the person it acts for.

**Affects you if:** a workflow starts by a webhook, a mail or a schedule, and an **Agent** step in it uses
a tool that writes to an external system, that deletes, or whose effect iHub does not know. On a
schedule, this counts only after a step has read something from outside. Documents in iFinder and
projects, and company systems such as Jira, do not count as outside.

**What to do:** open the workflow and go to **When it runs**. Select **Change other systems without
asking** if its runs should make such changes on their own. Or set the action to **Never ask** under
**Admin → Integrations**. For a remote server that only your people write in, set **Content of this
system** to **Trusted (company content)** there. Deleting still asks.

**If you do nothing:** each of these runs waits until its owner answers. The question is on the run's page and
under **Notifications**.

**Learn more:** [When a run asks before it changes something](../../workflows.md#when-a-run-asks-before-it-changes-something)

## New Installations Start with Web Search, Files and Sub-Agents in the Chat App

**For:** admins · operators · **Action:** check, only if you set up a new installation

**Affects you if:** you install iHub new. The **Chat** app now searches the web by default, if the
model has its own web search or you installed a search engine. It accepts uploads, creates Word,
Excel, PowerPoint and PDF files, and can hand work to sub-agents. Questions can reach the web search
of the model's provider or your search engine. An update changes none of this in an existing
installation.

**What to do:** if your people must not search the web, open **Admin → Apps → Chat** and switch off
web search before you invite them. Switch off **Agent Skills** and **Sub-agents** under
**Admin → Features** if you don't want them, for example with a small model on your own server. Both
need more tokens per answer. A model that cannot call tools still works in **Chat**, without all of them.

**If you do nothing:** a new installation uses all of them. An existing one stays as it is. To get the
same there, switch on both features, and web search and uploads in the **Chat** app. Assign the skills
`docx`, `xlsx`, `pptx` and `pdf` to the app as well.

**Learn more:** [Skills](../../skills.md) · [Sub-agents](../../sub-agents.md) ·
[Web search](../../web-tools.md)

## Workflows: the Workflows page starts a workflow in a chat where it can

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you attached workflows to an app. Until now, a workflow started from the
**Workflows** page always opened on its own run page. Now its form offers a chat of that app first.
Users can choose **On its own run page** instead, and iHub keeps their last choice.

**What to do:**

1. Tell your users that they can ask about the result in this chat.
2. To keep a workflow out of chats, switch off its **Chat integration** under **Admin → Workflows**.
   It then no longer works with `@` or as a tool of an app either.

**If you do nothing:** workflows that no app lists start as before. For the others, the chat is
preselected.

**Learn more:** [Start a workflow in a chat](../../workflows.md#start-a-workflow-in-a-chat)

## Web Search Reads Three Pages per Search

**For:** admins · **Action:** check, only if you raised the number of results

**Affects you if:** an app searches the web with Brave, Staan or SearXNG. Until now a search read the
page of every result. Now it returns up to ten results with their short excerpts and reads three
pages. If a page cannot be read, the next result takes its place. The model gets less text with more
results in it, which helps small local models most.

**What to do:** if an app needs more pages, open **Admin → Apps**, edit the app and raise
**Web Search → Pages Read per Search**.

**If you do nothing:** apps with the former standard of five results get ten results and three pages.
Apps with other values keep their number of results and read three pages.

![The web search settings of an app, with ten results and three pages read per search](../../assets/screenshots/releases/web-search-pages-per-search.png)

**Learn more:** [Web tools](../../web-tools.md#result-shape-and-filters)

## Local Models Decide First Whether to Search the Web

**For:** admins · **Action:** check, only if you use a local model in apps with web search

**Affects you if:** you have a model with the provider `local` and apps that search the web. Before an
answer in such an app, iHub now asks the model in a short extra call whether a search is needed. Small
models then search when they should, instead of answering from memory. An answer without a search
takes about one second longer.

**What to do:** nothing, if you want this. To switch it off, open **Admin → Models**, edit the model
and clear **Decide first whether to search** (`decideSearchFirst`).

**If you do nothing:** local models make the extra call. All other models work as before.

**Learn more:** [Decide first whether to search](../../models.md#decide-first-whether-to-search)
