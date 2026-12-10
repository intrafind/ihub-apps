# Breaking Changes — Unreleased

## Projects: adding a saved iFinder search is not offered for now

**For:** users · admins · **Action:** none — behaviour changes

**Affects you if:** you add saved iFinder searches to projects, or change which iFinder document an
item of a project links to.

**Add documents → iFinder** is now a document browser. It adds iFinder documents, not saved iFinder
searches; adding a saved search from it follows in a later release. The admin project editor uses
the same dialog.

- Saved searches a project already holds stay, keep working, and can still be changed in their
  **Edit** dialog.
- The **Edit** dialog of an iFinder document changes its name and **For the AI**, but no longer
  which document it links to.

**What to do:**

1. For a different search, change a saved search the project already holds in its **Edit** dialog.
2. To link another document, remove the item, add the document from **Add documents → iFinder**,
   and set **For the AI** again if needed.

**If you do nothing:** existing items keep working, but no new saved iFinder search can be added.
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
**Items per project** in **Admin → Projects → Project settings** (`projects.limits.maxFiles`,
at most 200), or lower the number of results of their searches.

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
