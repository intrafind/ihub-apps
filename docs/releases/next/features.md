# Features — Unreleased

## All Limits and Retention Periods on One Page

**For:** admins · **Available:** on by default

**Admin → Platform → Limits & retention** shows in one place what one person may use and store, and
how long chats, files and runs are kept. Before, these settings were spread over Usage Reports, Chat
History, Scheduled Tasks and `platform.json`.

- Three cards, **Usage**, **Storage** and **Retention**, show the values in force. **Edit** opens one
  group at a time.
- Fields offer choices such as **Keep forever** or **No limit** instead of `0` or `-1`.
- Workflow runs and projects now have a field too.
- When a daily cleanup is off, the card says **Cleanup off** instead of a period that does not apply.
- The page names the groups that change a value for their members.
- Your values stay as they are.

**Learn more:** [Limits and Retention](../../limits-and-retention.md)

## Keep Chats Longer, or Shorter, for a Group

**For:** admins · **Available:** on by default

A group can now keep its members' chats and files for a different time than the rest of the
installation. For example, a legal team keeps chats for a year while everyone else keeps them for
90 days.

- On **Admin → Groups**, the new **Retention** section sets kept chats, chats per person, temporary
  chats and original files. Each field starts on **Default**.
- If a person is in several groups, the group that keeps longest counts.
- **Admin → Platform → Limits & retention → Retention → Longest a group may keep** caps what groups
  set.
- The cleanup uses the groups a person had at their last sign-in.

**Learn more:** [Keep chats longer for a group](../../limits-and-retention.md#keep-chats-longer-for-a-group)

## See When a Chat Is Deleted

**For:** users · **Available:** on by default

You can now see how long your chats are kept, and get a warning before one is deleted.

- **Settings → Usage → Kept for** says how long your chats, temporary chats and original files are
  kept.
- A chat that is deleted within 14 days shows **Deleted on** and the date in your chat history and
  above the message field.
- Send a message to keep the chat longer: the date then moves.

**Learn more:** [What users see](../../usage-limits.md#what-users-see)

## draw.io: Use Your Own draw.io Server

**For:** admins · **Available:** on by default

The built-in **draw.io** integration can now use a draw.io MCP server in your own network. Before,
it always used the public server `mcp.draw.io`, and a private server needed a second integration.

- Open **Admin → Integrations → draw.io** and enter your server in **Server URL**. Empty means the
  public server, so nothing changes until you enter one.
- For a server started with a token, choose **Shared service account** under **Sign-in** and paste
  the token.
- The **draw.io Diagrams** app keeps working without a change.

**Learn more:** [Self-hosted draw.io diagrams](../../drawio-self-hosted.md)

## Set Up Scheduled Tasks for Users

**For:** admins · **Available:** where scheduled tasks are switched on

Admins can now set up a scheduled task for one user or for many, such as a daily summary for a team.
Open **Admin → Scheduled Tasks → Set up for users**.

- Each user gets a copy that runs as them, with their permissions. Its results appear on their
  **Scheduled** page, not yours.
- The form offers everything a user's own task has: model, tools and integrations (starting from the
  app's defaults), where integrations search, attached files, notes and how long runs are kept.
- Everything is checked for each user. You cannot give a user an app or a tool their groups do not
  allow.
- **Change** updates every copy at once. You can also add or remove users later.
- Users see who set it up. They can run, pause or delete their copy, but not change it.
- The audit log records who created and changed each task.

**Learn more:** [Scheduled → Tasks set up for users](../../scheduled-tasks.md#tasks-set-up-for-users)

## Save Files from Interactive Views to the Chat

**For:** users · **Available:** in apps with an MCP App view, such as **draw.io Diagrams**

An interactive view in a chat can now save what it made as a file of the chat. In the draw.io
view, **Export** offers the diagram as a `.drawio` file, a PNG or an SVG. Before anything is saved,
you confirm under the view.

- The file is stored with the answer, like the files an answer generates: it is listed under
  **Files**, you can download it, and **Use in app…** opens it in another app.
- It goes with the answer: deleting the answer or the chat deletes it. A link you shared
  keeps the file until you delete the chat.
- Only files go in, never links. Each file is kept with the integration and the tool that made it.

**Learn more:** [MCP Apps → Saving files](../../mcp-integration.md#saving-files)

## Edit draw.io Diagrams from the Chat

**For:** users · admins · **Available:** on by default; admins set it under **Admin → Artifacts → draw.io editor**

You can now change a diagram the chat made. Open a `.drawio` file from the chat's **Files** and
select **Edit in draw.io**. The diagram opens in the draw.io editor. **Save & Exit** keeps your
changes as a new file next to the original, such as `plan v2.drawio`. The original stays as it was.

- Only the chat's owner can edit. The new file is listed, shared and deleted with the answer,
  like the original.
- Admins choose the editor. The public `https://embed.diagrams.net/` is the default. Enter the
  address of your own draw.io server to keep the editor inside your network, or switch the
  button off.
- With the default, users' browsers load the editor from `embed.diagrams.net` and hand it the
  diagram. If browsers have no internet access, or diagrams must stay in your network, set your
  own editor or switch the button off before you upgrade.

**Learn more:** [Self-hosted draw.io diagrams → Edit diagrams in draw.io](../../drawio-self-hosted.md#edit-diagrams-in-drawio)

## Use an Answer in Another App

**For:** users · **Available:** on by default

You can now hand a chat answer to another app and continue your work there. Under the answer, open
**More actions** and choose **Use in app…**, then pick the app.

- The app's new chat starts with the answer attached as a Markdown file.
- Under the file name you see where it comes from: the app, the chat and the time of the answer.
  The message you send keeps this line.
- The file repeats its origin at the top, so the other app's model knows it too.
- It works for your own chats and for chats shared with you.

**Learn more:** [User guide → Messages](../../user-guide.md)

## Scheduled Tasks Are Now Called Scheduled

**For:** users · **Available:** on by default, where scheduled tasks are switched on

The sidebar entry and the page of your scheduled tasks are now called **Scheduled**
(German: **Geplant**). The page lives at `/scheduled`. Old links and bookmarks to `/tasks` still open
the same page.

- The notes a task keeps between runs are now called **Notes** on the task page, no longer
  **Memory**.
- The state of a run looks the same as everywhere else in iHub, for example **Done** or
  **Waiting for an answer**.
- Your tasks, their schedules and their runs do not change.

**Learn more:** [Scheduled](../../scheduled-tasks.md)

## Projects: search, filter and add many iFinder documents at once

**For:** users · **Available:** on by default

**Add documents → iFinder** is now a document browser. Search one of your iFinder search profiles
or browse its folder tree, narrow the results with filters, preview a document, and tick as many as
the project has room for, across pages and profiles. **Review and add** shows how many fit and, in a shared project, that
each member's iFinder rights apply; one click links them all.

- A document that could not be added is listed with the reason; **Retry failed** tries again.
- After adding, a message offers **Undo** until you close it, and the new rows say **New**.
- An empty project offers **Search iFinder**; Ctrl+Enter adds up to three documents directly.
- Smart collections use the same browser, with all your search profiles.
- A filter group can leave its ticked values out: **Include · Exclude** beside, for example, **File
  type** turns "only PDFs" into "no PDFs", and the chip reads **File type: not PDF**. A saved search
  keeps the choice.
- **Cancel** in the browser's footer and a **✕** in the dialog's corner (on every tab of **Add
  documents**) close the dialog; with documents ticked, they ask first.

**Learn more:** [Projects → Adding documents from iFinder](../../projects.md#adding-documents-from-ifinder)

## Chat: attach iFinder documents, or search only inside an iFinder search

**For:** users · **Available:** on by default, in apps that use iFinder

In a chat, **+ → iFinder documents…** opens the iFinder browser of projects, titled **Attach from
iFinder**. Search, filter and tick documents as in a project, then choose **Review and attach**.

![The iFinder browser over a chat, with two documents ticked and "Review and attach (2)"](../../assets/screenshots/releases/chat-attach-from-ifinder.png)

- Each document arrives under the message box as a file, read from iFinder with your rights. You
  can attach up to 20 at once.
- **Attach this search** attaches no documents. The chat then searches iFinder only inside that
  search: its words, filters and search profile. The message box shows it as **Search in:**, and
  **✕** removes it.
- A document that is already attached is marked and left out.

**Learn more:** [iFinder → Attach from iFinder in a chat](../../iFinder-Integration.md#attach-from-ifinder-in-a-chat)

## Disclaimer: signed-in users confirm it once, not in every browser

**For:** users · **Available:** on by default

When you are signed in, iHub stores your confirmation of the disclaimer with your account. You are
no longer asked again in another browser, on another device, in a private window or after clearing
your browser data. When your administrator publishes a new version of the disclaimer, you are asked
once more.

- If you already confirmed it in your browser, your next visit there stores it for you.
- Anonymous visitors are still asked once per browser.

**Learn more:** [UI → Disclaimer](../../ui.md#disclaimer-configuration)


## API: every response names its request

**For:** developers · admins · **Available:** on by default

Every response now carries an `X-Request-Id` header, and every error body carries the same id as
`requestId`. Quote it when you report a problem: the server log and the audit log hold the same id
for the request, so an admin finds what happened.

- iHub creates the id itself. An `X-Request-Id` header sent by a client is not taken over.

**Learn more:** [Error Responses](../../error-responses.md)

## Telemetry: see how projects and the iFinder browser are used and where they fail

**For:** admins · **Available:** when metrics export is on

Projects count the items added and the reads that failed, with the reason
(`ihub.projects.items.linked`, `ihub.projects.items.unreadable`). The iFinder browser counts its
requests by outcome (`ihub.ifinder.browser.requests`) and their duration
(`ihub.ifinder.browser.duration`). An admin sees whether
users add iFinder content to projects, and whether a failed read comes from a missing grant, from
iFinder, or from a timeout.

**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

## Projects: add up to 200 iFinder documents in one request

**For:** developers · **Available:** on by default

`POST /api/projects/{projectId}/items` and `POST /api/admin/projects/{id}/items` take
`{ "items": [...] }` with up to 200 iFinder documents. iHub checks with iFinder, with the caller's
rights, that each document exists, names it after its iFinder title, and adds what fits in one
write.

- The response lists the documents `added`, the ones the project held already (`alreadyMember`) and
  the ones `skipped`, each with its reason: not found, a search profile the caller may not use, or
  no room left.
- One invalid entry refuses the whole batch with `400`, and nothing is written.

**Learn more:** [Projects → API](../../projects.md#adding-ifinder-documents-in-one-request)

## Projects: keep an iFinder search with its filters, and edit it in the browser

**For:** users · admins · **Available:** on by default, where projects take saved iFinder searches

In the iFinder browser, **Keep this search** keeps the search on screen, with its filters and its
order, as one item that the project reads again each time it is asked. The review shows how many
documents match now and the top 5, lets you choose how many of the best documents the project uses
(20 by default, up to 100), and says how many items of the project the search counts as.

- **Keep this search instead** in the review of selected documents keeps the search rather than the
  documents.
- The search is named after its filters and search profile, never after its query, because
  everyone who can open the project sees item names. You can change the name before keeping it.
- **Edit search** on the row of a saved search opens the browser with its search profile, query,
  filters and order, with one line under the title that says what to do. **Save search** in the
  footer, next to **Cancel**, opens the review that changes the same item: the words, the search
  profile, the filters, the order or only the number of documents. Saving without a change changes
  nothing. The **Edit** dialog of a saved search changes its name and **For the AI**.
- Each time the project is used, the filters are checked against the search profile with the rights
  of the person asking. A search whose filters no longer fit its profile is shown as unreadable
  with that reason; it reads nothing until it is edited.
- A date filter is kept as the dates it covered when the search was kept: "Last 30 days" does not
  move along.
- A saved search with filters needs this release to be read: after a downgrade to an older
  release, such an item can no longer be read.

**Learn more:** [Projects → Saved iFinder searches](../../projects.md#saved-ifinder-searches)

## Projects: iFinder documents with unusual ids can be added

**For:** users · **Available:** on by default

Some iFinder sources give documents ids with spaces, quotes or brackets, such as Confluence Data
Center or custom ids of the iFinder Indexing API. You can now add these documents to a project, read
them in a chat and download them. Before, iHub refused many of them.

- iHub sends each id to iFinder as one exact value, as iFinder does itself. It never matches other
  documents.
- Ids with `/` or over 100 characters also fit a smart collection.
- Ids with a line break, another control character or an invisible character (such as a
  zero-width space or a text-direction mark), ids of spaces only and ids over 1,024 characters are
  still refused.
- With iFinder 6.9 or older, the text of such a document may not be found. Details and the download
  work.

**Learn more:** [iFinder → Document ids](../../iFinder-Integration.md#document-ids)

## Apps: new app cards, and Help in the account menu

**For:** users · **Available:** on by default

The apps page shows your apps as clearer cards. Each card shows the app's icon, its name and up to
two lines of description, with the favourite star on the right. The cards sit in up to three
columns. The Outlook add-in's app list uses the same card.

- Click a card to start a chat in the app. The star still makes it a favourite.
- **Help** in the account menu opens the user guide and the FAQ. You can search them and read
  them without leaving iHub.

**Learn more:** [User guide](../../user-guide.md#getting-help)

## Projects: one meter shows the item and storage limits

**For:** users · admins · **Available:** on by default

A project's documents now show one meter, **Project limits**, instead of two bars. It reads, for
example, **3 of 6 items · 212 B of 500 MB**. The bar fills up to whichever limit is closer.

![The Project limits meter at 5 of 6 items and 152 B of 500 MB, with the warning "Nearly full: 1 item left"](../../assets/screenshots/releases/projects-limits-meter.png)

- From 80 % a line under the meter says what this means. Examples are **Nearly full: 1 item
  left** and **2 items over the limit**.
- The add dialog shows the same meter. It counts the iFinder documents you pick, for example
  **3 + 3 of 6 items**.
- Screen readers hear the amounts and the state as one sentence.

**Learn more:** [Projects → The Projects page](../../projects.md#the-projects-page)

## Help for everyone who uses iHub, and a switch to turn it off

**For:** admins · **Available:** on by default

Everyone who uses iHub now finds **Help** in the account menu, not only administrators. Help shows
the user guide and the FAQ of this version. Pages written for administrators stay in
**Admin → Documentation**.

If you do not want Help, turn it off under **Admin → Features → Help** (`help`). The menu item
then disappears, and the Help page shows "not found".

**Learn more:** [UI configuration](../../ui.md#help)

## Embed: iHub inside iFinder follows iFinder's colours and keeps its chat panel

**For:** admins · **Available:** on by default, with iFinder 6.10 or later

iHub inside iFinder now looks like part of iFinder. It shows iFinder's colours and font, and
follows every change of iFinder's styling without a reload. People also
keep iHub's chat panel there, so they reach New chat, their apps and their recent chats again.

- iHub takes colours only from the sites under **Admin → Integrations → iHub in another site**,
  and only while **Allow sign-in when iHub is shown in another site** is on there.
- If a colour would make text hard to read, iHub keeps its own colour for that part.
- To keep iHub's own colours, switch off **Take the colours of the site that shows iHub**
  (`embedAuth.hostTheme`). An iHub that is already open in iFinder picks this up when it loads
  next.

**Learn more:** [iHub inside iFinder](../../embed-mode.md#ihub-inside-ifinder-hosted-mode-and-colours)

## Outlook add-in: the bundled Office.js copy now gets updates

**For:** admins · **Available:** on by default

If you set **Admin → Office Integration → Office.js Source** to **Bundled copy**, the Outlook add-in
now uses a current version of Microsoft's Office JavaScript library. Before, the bundled copy was
frozen at an old version and never received fixes.

- iHub now builds the Outlook part of Microsoft's library into the add-in. It still needs no
  network access, and it is updated with every iHub release.
- The iHub download is about 85 MB smaller, because the old full copy is no longer included.
- The other Office.js sources work as before.

**Learn more:** [Outlook add-in](../../outlook-add-in.md#networks-that-block-microsofts-cdn)

## Integrations: iFinder's search page inside iHub

**For:** admins · **Available:** off by default

Your users can now search iFinder without leaving iHub. Turn on **Search page in iHub** on the
iFinder installation under **Admin → Integrations** (`searchUiEnabled`). Signed-in users whose
groups may use iFinder then find **Document search** in the sidebar. It opens iFinder's own search
page, with the results and the iAssistant, next to the iHub sidebar. The sidebar stays usable, also
when it is collapsed.

- iHub signs users in to iFinder. There is no second sign-in.
- The page comes from your iFinder server, so it always matches your iFinder version.
- The page shows iHub's colours, font and corners, so you customize it in iHub's theme. To keep
  iFinder's own theme, set **Colours of the search page** to *iFinder's colours*.
- To change iFinder's web UI for iHub, set **iFinder web UI configuration** (another config.json),
  **Complete iFinder web UI configuration** (the whole config.json, kept in iHub) or **iFinder web
  UI settings** (single settings, one `key=value` per line).
- iFinder must allow iHub's address: add it to `searchbar.api.cors.whitelist` in iFinder.
- iFinder must accept iHub's tokens from the browser: turn on its OAuth2 resource server. If the
  iFinder tools work with *JWT signed by iHub*, it is on already.

**Learn more:** [iFinder inside iHub](../../iFinder-Integration.md#ifinder-inside-ihub)

## Authentication: local users can change their own password

**For:** admins · **Available:** off by default

Users with a local account can now change their password themselves, so they no longer need an
admin for it. Turn on **Users can change their own password** under **Admin → Authentication →
Local Authentication** (`localAuth.allowPasswordChange`). Users who signed in with a local account
then find **Change password** in the user menu.

- Users must enter their current password. Wrong entries count towards the account lockout.
- After a change, the user stays signed in on that device and is signed out on all other devices.
- Accounts from single sign-on, LDAP, Windows or proxy sign-in are not affected.

**Learn more:** [Local authentication](../../platform.md#localauth)

## Deployment: switch features on or off with environment variables

**For:** operators · **Available:** on by default

You can now switch a feature on or off for a deployment with an environment variable, for example
`IHUB_FEATURES__TOOLS=false`. The variable wins over **Admin → Features**, so a Docker or
Kubernetes setup keeps the same features after every restart.

- Write the feature id in upper case with underscores. Use `true` or `false` (also `1`/`0`,
  `on`/`off`, `yes`/`no`); iHub ignores any other value and logs a warning.
- **Admin → Features** shows such a feature with the label **Set by the server**, and its switch
  cannot be changed there.

**Learn more:** [Environment variables](../../environment-variables.md#features)

## Telemetry: a new metric shows which look and theme the UI uses

**For:** operators · **Available:** on by default

When telemetry is on, iHub now exports the gauge `ihub.ui.theme`. It tells you which look your
users see and whether an admin changed the theme colours. Its value is always 1.

- The label `ui.look` is `intrafind` or `classic`. The label `ui.theme_source` is `default`,
  `custom`, `imported`, `synced` or `host`.
- Every worker exports the same value. Take the `max` across workers, for example
  `max without (cluster_worker_id) (ihub_ui_theme)` in Prometheus.
- No colour value or CSS is exported.

**Learn more:** [Telemetry](../../telemetry.md#ui-theme)

## Projects: the token estimate measures against the default model

**For:** admins · users · **Available:** on by default

**Estimate tokens** now compares a project with what the default model may load in full: 40 % of
its context window, but never more than the platform limit (`loadAllMaxTokens`) when an admin set
one. The panel names the bound that applies, for example "21 % of the 51.2K tokens GPT-5 (the
default model) loads in full" or "… a prompt may load in full (platform limit)".

- On a user's project page the estimate uses a model the user may use: their default model, else
  the first model they may use; never a model their groups exclude.
- Without a model with a known context window and without a platform limit, the estimate assumes
  50,000 tokens and says so.
- The estimate's response adds `budgetModel` and `budgetLimitedBy` (`model`, `platform` or
  `fallback`).

**Learn more:** [Projects](../../projects.md)

## Show iHub inside another web application

**For:** developers · admins · **Available:** preview, on by default

You can now show the iHub UI inside a page of another web application, without an iframe. Add one
script from your iHub server to the page and place the element `<ihub-app>`.

- The script is at `/packages/ihub-app/umd/bundle.js` on every installed iHub server. The ES module is at
  `/packages/ihub-app/es/ihub-app.js`.
- The page always shows the version of the iHub server. There is nothing to copy or update.
- The page and the iHub server must be on the same site. Only local and LDAP accounts can sign in
  inside the element.

**Set it up:** add the page's origin under **Admin → CORS**.
**Learn more:** [The `<ihub-app>` Element](../../ihub-app-element.md)
