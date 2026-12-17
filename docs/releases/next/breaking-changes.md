# Breaking Changes — Unreleased

## Content admins manage only the apps and prompts their groups grant

**For:** admins · **Action:** check, only if a content-admin group lists single apps or prompts

**Affects you if:** a group with **Content Admin** lists single apps or prompts instead of `*`.
The shipped **Content Admins** group grants `*`, so its members see no change.

Content admins now see and manage only the apps and prompts their groups grant, by the same rules
as the app catalog. Others are hidden from their lists, and opening, editing, publishing,
unpublishing or deleting them returns 403. An app or prompt a content admin creates is added to
their content-admin groups, so they keep it. Full administrators keep access to everything.

**What to do:** give each content-admin group the apps and prompts its members should manage, or `*`.

**If you do nothing:** content admins lose access to the apps and prompts their groups do not list.
**Learn more:** [Access control → Who can change access](../../access-control.md#who-can-change-access)

## Content admins also manage skills, workflows and marketplace content

**For:** admins · **Action:** check who is a content admin

**Affects you if:** a group has the permission **Content Admin**, such as the shipped
**Content Admins** group.

Content admins could manage apps, prompts and projects. They now also manage skills and workflows,
and install, update and remove apps, prompts, skills and workflows from the **Marketplace**.
Models, integrations, registries and workflow executions stay with administrators. Content
admins manage only the skills and workflows their groups grant, and what they install or create is
added to their content-admin groups. On a fresh install every signed-in user gets every skill, but no
group grants workflows, so content admins start with no workflows to manage.

**What to do:** in **Admin → Groups**, check which groups have **Content Admin**. Remove the
permission from a group whose members should not get the new pages. Give a content-admin group the
skills and workflows its members should manage, or `*`.

**If you do nothing:** members of these groups see **Skills**, **Workflows** and **Marketplace** in
the admin area after the update.
**Learn more:** [Admin UI → Content admins](../../admin-ui.md)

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

## EU AI Act: the AI-use notice now uses iFinder's wording

**For:** admins · **Action:** recommended, only if you kept the shipped notice text

**Affects you if:** the text under **Admin → EU AI Act → AI acknowledgement** is still the text iHub
shipped, in English or German.

The AI-use notice users confirm before their first message now says the same as iFinder's notice.
The dialog is titled **Notice: This platform uses AI**, lists four short rules, and ends with the
confirmation sentence and an **Accept** button. The upgrade replaces the shipped text in each
language you did not change. A text you wrote yourself is kept.

**What to do:** read the new text under **Admin → EU AI Act → AI acknowledgement**, and adapt it if
your organisation needs other wording.

**If you do nothing:** users see the new wording. Confirmations already given stay valid, so nobody
is asked again.
**Learn more:** [EU AI Act → AI-use acknowledgement](../../ai-act.md#ai-use-acknowledgement)


## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Required

| Check | Affects you if |
| --- | --- |
| [Install Node.js 26](#server-ihub-needs-nodejs-26-or-later) | you run iHub from source with a Node.js you installed yourself |
| [Move scripts from `/api/scheduled-tasks` to `/api/schedules`](#api-scheduled-tasks-move-to-apischedules) | a script or custom client calls `/api/scheduled-tasks` or `/api/admin/scheduled-tasks` |

### Recommended

| Check | Affects you if |
| --- | --- |
| [Back up `contents/config/ui.json`, then check the look](#the-intrafind-look-is-the-standard-for-every-install) | you upgrade an existing iHub |
| [Check your theme colours in light and dark mode](#theme-the-colours-under-theme--styles-now-take-effect) | you changed a colour under **Theme & styles** |
| [Check your custom CSS in the add-ins](#theme-custom-css-now-applies-in-the-outlook-add-in-browser-extension-and-nextcloud) | **Theme & styles → Custom CSS** is not empty |
| [Check your proxy URL patterns](#proxy-url-patterns-are-matched-without-the-query-string) | a proxy URL pattern matches text after `?` or `#`, or ends in `$` |
| [Back up `contents/` and check the startup log](#apps-app-and-workflow-ids-with-uppercase-letters-become-lowercase) | an app or workflow ID has an uppercase letter, such as `MyApp` |
| [Read the new AI-use notice text](#eu-ai-act-the-ai-use-notice-now-uses-ifinders-wording) | you kept the AI-use notice text iHub shipped |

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

This covers every route, also `/api/scheduled-tasks/{_preview,_notifications,_apps}`,
`/api/scheduled-tasks/_notifications/_mark-seen` and `/api/admin/scheduled-tasks/settings`.

Every list now returns `{ items, nextCursor }`. The task list, the files of a task and the
notifications come in one page, so their `nextCursor` is `null`.

**What to do:** replace the path prefix in your scripts. Nothing else changes in their requests.

**If you do nothing:** calls to the old path return `404`.
**Learn more:** [Scheduled tasks → API](../../scheduled-tasks.md#api)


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
