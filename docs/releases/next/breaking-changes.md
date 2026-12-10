# Breaking Changes — Unreleased

## Projects: iFinder items in projects need the iFinder grant

**For:** admins · **Action:** required before upgrading, only if a group narrows its integrations

**Affects you if:** a group whose members use iFinder in projects lists single integrations in its
**Integrations** permission instead of `*`. The shipped groups grant `*`, so they see no change.

iFinder documents and saved iFinder searches in projects now need the iFinder grant, as the iFinder
tools in a chat already did. The **Integrations** permission must hold `*`, `ifinder` or
`com.intrafind/ifinder`.

- Without the grant, a project's iFinder pickers, adding or changing an iFinder item, and creating
  a smart collection return 403 `INTEGRATION_NOT_GRANTED`. Such a user sees no smart collections,
  so changing one answers 404, as for any project the user cannot see.
- A member without the grant can open a shared project, but its iFinder items are unavailable and
  iHub sends iFinder no request. A chat answers without them and does not name them. The project
  page still lists them by name.
- A document linked from another project is named after its original. Such a member does not see
  that name in a chat or in the link's details when the original is an iFinder item, or when iHub
  cannot check it for them because its project was deleted or is not theirs.
- A refused picker request or change counts as the security event `integration_not_granted`;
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
  `504 TIMEOUT` in a project's iFinder picker.
- A project's iFinder picker still waits at most 10 seconds, whatever the setting.

**What to do:** in **Admin → Integrations**, open the iFinder installation and raise
**Request timeout (ms)** if your iFinder is slow.

**If you do nothing:** searches and document reads that took longer than the timeout fail instead
of answering late.
**Learn more:** [iFinder → Installation fields](../../iFinder-Integration.md#ifinder-installation-fields)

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
