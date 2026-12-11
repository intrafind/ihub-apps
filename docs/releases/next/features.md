# Features — Unreleased

## API: every response names its request

**For:** developers · admins · **Available:** on by default

Every response now carries an `X-Request-Id` header, and every error body carries the same id as
`requestId`. Quote it when you report a problem: the server log and the audit log hold the same id
for the request, so an admin finds what happened.

- iHub creates the id itself. An `X-Request-Id` header sent by a client is not taken over.

**Learn more:** [Error Responses](../../error-responses.md)

## Telemetry: see how projects and the iFinder pickers are used and where they fail

**For:** admins · **Available:** when metrics export is on

Projects count the items added and the reads that failed, with the reason
(`ihub.projects.items.linked`, `ihub.projects.items.unreadable`). The iFinder pickers count their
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

- The answer lists the documents `added`, the ones the project held already (`alreadyMember`) and
  the ones `skipped`, each with its reason: not found, a search profile the caller may not use, or
  no room left.
- One invalid entry refuses the whole batch with `400`, and nothing is written.

**Learn more:** [Projects → API](../../projects.md#adding-ifinder-documents-in-one-request)

## Apps: new app cards, and Help in the account menu

**For:** users · **Available:** on by default

The apps page shows your apps as clearer cards. Each card shows the app's icon, its name and up to
two lines of description, with the favourite star on the right. The cards sit in up to three
columns. The Outlook add-in's app list uses the same card.

- Click a card to start a chat in the app. The star still makes it a favourite.
- **Help** in the account menu opens the user guide and the FAQ. You can search them and read
  them without leaving iHub.

**Learn more:** [User guide](../../user-guide.md#getting-help)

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
