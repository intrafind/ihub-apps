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

## Localization: the short product name reaches every text and the header

**For:** admins · **Available:** on by default

You can now rename "iHub" and "Apps" with two translation keys, and every text follows. The more
than 200 texts that said "iHub", such as "iHub is busy" or "the iHub server", now use the short
name. The header brand shows the short name and the second part.

- `product.nameShort` is "iHub", and `product.nameAdditive` is "Apps".
- `product.name` is built from the two. Override it as well to give the full name its own wording.
- The names of the Outlook add-in, the browser extension, the Nextcloud embed and the Copilot agent,
  and the default PDF watermark, follow the product name too.
- In the admin pages, these fields offer **Use the product name** or your own text.
- The upgrade switches the shipped texts in `ui.json` and `platform.json` to the keys. Texts you
  wrote stay.

**Where:** **Admin → Localization** (**Admin → Lokalisierung**).
**Learn more:** [Localization → The product name and tagline](../../localization.md#the-product-name-and-tagline)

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
- Only the person the run belongs to can choose; an admin sees the card without the buttons, with a
  line that says so, and the action's details only with secrets such as passwords and tokens in
  links removed.
- See [Background Runs](../../background-runs.md).
