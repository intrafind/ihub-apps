# Features — Unreleased

## Usage Reports Show Where a Call Came From

**Admin → Usage Reports** now records for every model call what started its work, next to the
surface it ran on, so the calls of scheduled tasks can be told apart from what people ask.

- **Requests** shows an **Origin** column (**Interactive** or **Scheduled task**) and filters by
  it. The details of a call name its scheduled task and what started the run: its schedule,
  **Run now** or a catch-up after downtime.
- **Raw events CSV** gains the columns `origin`, `agentId`, `taskId` and `trigger` at the end;
  the JSON export carries the same fields. Records written before the upgrade export as before,
  with these cells empty.
- Interactive covers chat turns, app turns of the Inference API and apps that MCP clients or A2A
  agents call. A workflow carries the origin of the chat turn or the scheduled run that started
  it; only a workflow started on its own, the magic prompt and plain model calls of the API carry
  no origin.
- In `anonymous` tracking mode the scheduled task is a one-way fingerprint (`task_…`), never read
  as a user's `usr_…`. In the default `pseudonymous` mode it is kept as it is.

## A Run Stopped During a Write Asks Before Anything Is Repeated

When the server stops while an answer or a scheduled run is in the middle of an action that may
change something (sending a mail, writing a ticket), iHub no longer guesses whether the action took
effect. It never repeats the action by itself: the run ends as **Needs attention**, and a card under
the answer, and on the scheduled run's detail, says which action was in flight, where and when, and
what you can do.

- **Leave as is** comes first: nothing is repeated.
- **Run again…** asks for confirmation, then repeats the action once in a new answer of the same
  chat. The action asks for approval again where it needs one, and the evidence record of the new
  answer links it to the action whose outcome was unknown.
- Writing a message instead repeats nothing either: the model is told that the action's outcome is
  unknown, and the card no longer offers **Run again…**.
- Only the person the run belongs to sees the card and can choose; anyone else, an admin
  included, is refused.
- See [Background Runs](../../background-runs.md).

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

## Integrations: iFinder's search page inside iHub

**For:** admins · **Available:** off by default

Your users can now search iFinder without leaving iHub. Turn on **Search page in iHub** on the
iFinder installation under **Admin → Integrations** (`searchUiEnabled`). Signed-in users whose
groups may use iFinder then find **Document search** in the sidebar. It opens iFinder's own search
page, with the results and the iAssistant, next to the iHub sidebar.

- iHub signs users in to iFinder. There is no second sign-in.
- The page comes from your iFinder server, so it always matches your iFinder version.
- The page shows iHub's colours, font and corners, so you customize it in iHub's theme. To keep
  iFinder's own theme, set **Colours of the search page** to *iFinder's colours*.
- iFinder must allow iHub's address: add it to `searchbar.api.cors.whitelist` in iFinder.
- iFinder must accept iHub's tokens from the browser: turn on its OAuth2 resource server. If the
  iFinder tools work with *JWT signed by iHub*, it is on already.

**Learn more:** [iFinder inside iHub](../../iFinder-Integration.md#ifinder-inside-ihub)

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
