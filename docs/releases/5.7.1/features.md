# Features — 5.7.1

## Highlights

**For:** users · admins

5.7 is the first release of the 5.7 line. The most important changes, in plain words:

- **The EU AI Act's transparency duties are built in.** Users see that they are talking to an AI
  and confirm it once. Generated images keep the provider's mark, text from self-hosted models can
  be watermarked, and one admin page shows what is still missing.
  [EU AI Act page](#eu-ai-act-one-admin-page-for-the-transparency-duties)
- **A record behind every answer.** For audits and disputes, iHub keeps what went into each stored
  answer and what the AI did. [Evidence record](#chat-history-an-evidence-record-for-every-stored-answer)
- **Company systems connect in one place.** iFinder, Jira, Office 365, Google Drive, Nextcloud, web
  search and MCP servers are integrations that admins install and grant per group. Risky actions
  can wait for a person's approval.
  [Integrations](#integrations-install-update-and-grant-connected-systems-on-one-page) ·
  [Tool approval](#tool-approval-decide-which-tool-calls-a-person-must-approve)
- **Answers you can check.** A chip under each answer says what it is based on, and files and
  sources open in a workspace next to the chat.
  [Basis chip](#chat-one-chip-says-what-an-answer-is-based-on) ·
  [Workspace](#chat-files-and-sources-open-in-a-workspace-next-to-the-chat)
- **Costs under control, even with many users.** Admins can set token budgets per model, group and
  user, and chats stay fast while large files are read.
  [Usage limits](#usage-limits-give-each-model-a-token-budget-per-user) ·
  [Performance](#server-chats-stay-fast-while-files-are-read-and-projects-searched)

Before you upgrade, read the [upgrade checklist](breaking-changes.md#upgrade-checklist).

## Chat: files and sources open in a workspace next to the chat

**For:** users · **Available:** on by default

Files and the sources of an answer now open in a workspace on the right of the chat. The chat
moves aside, so you can keep asking while the document is open.

![A chat on the left and an uploaded table open in the workspace on the right](../../assets/screenshots/releases/chat-workspace-pane.png)

- Open it from a file card, a source's **Preview** or **Files** in the chat header. Drag its
  edge to resize it, or make it full screen.
- A cited document opens with its passages highlighted.
- Select text and choose **Ask about** or **Edit with AI** to quote it into the chat. **Edit with
  AI** writes a new file; the original stays as it is.
- **Ctrl+.** (⌘. on a Mac) opens and closes the workspace.

**Learn more:** [Artifacts → The workspace pane](../../artifacts.md#the-workspace-pane)

## Chat: attached files stay with the chat

**For:** users · admins · **Available:** on by default

Files you attach now stay with the chat. The assistant keeps reading them in follow-ups, after a
reload and on another device, and **Regenerate** and **Edit** no longer lose them.

![The Files list of a chat with the Uploaded tab and one CSV file](../../assets/screenshots/releases/chat-files-uploaded.png)

- The **Uploaded** tab of the chat's **Files** list offers **Download original**, **Download
  text** and **Delete file**.
- Scheduled tasks can carry reference documents and templates. Every run reads them.
- The document skills can use an uploaded Word, PowerPoint, Excel or PDF file as a template.
- In long chats, the assistant reads older files again only when a question needs them.

**Where:** **Admin → Chat History → Uploaded files** sets what the server keeps and the limits.
Originals are removed after 14 days by default; their text stays with the chat.
**Learn more:** [Chat and Task Files](../../chat-files.md)

## Integrations: connect your systems and ask for more

**For:** users · **Available:** on by default

You now see in one place which systems iHub may use for you. You connect a system with one
click, and you can ask your administrator for one you do not have yet.

![The Integrations settings page with one available integration and catalog cards to request](../../assets/screenshots/releases/integrations-settings-page.png)

- **Settings → Integrations** lists your integrations and as whom iHub acts: for example
  _Connected_, _Signed in via SSO_ or _Not connected_. **Connect** and **Disconnect** work there.
- **Request** asks for an integration your groups do not offer yet, with an optional reason.
- When a question needs a system you have not connected, the chat offers **Connect**. Afterwards
  the answer continues.
- The chat's **+** menu lists one row per integration. **Use as default for new chats** keeps your
  choice for the app.

**Learn more:**
[Integrations → In the chat](../../integrations.md#in-the-chat-the-integrations-picker)

## Chat: the assistant can look back at earlier sources and files

**For:** users · **Available:** on by default

Previously the assistant saw only the text of its earlier answers. Now it can look up what
earlier turns of the chat found, were given and produced, without sending everything again.

- **Sources:** "What did the second source say?" works. The assistant can cite an earlier source
  again, and it reads a web page again when it needs more of it.
- **Uploaded files:** files from earlier turns can be read again in full.
- **Created files:** documents, spreadsheets, presentations and web pages the chat created can be
  read again, for example to revise a document. Pictures and ZIP archives are listed but not read.

This works in stored chats that send their history, and only for people who may read the chat.
There is nothing to set up.

**Learn more:** [Chat Persistence](../../chat-persistence.md#what-earlier-turns-give-the-model)

## Chat: a calmer message box

**For:** users · **Available:** on by default

The chat input takes less room. With several options switched on, the chips under it no longer
run over each other or over the model selector.

- The chips for web search, projects and connected systems show only their icon. Point at a chip
  or move to it with the Tab key to see its name and the **×** to remove it.
- When more chips are active than fit, the rest fold into a **+N** chip.
- On touch screens the icons stay. Tap web search to turn it off; remove a project in the project
  picker.
- The messages now scroll behind the message box, and the last message can still be scrolled
  clear of it.

## Chat: share a single file as a link

**For:** users · **Available:** on by default

You can now share one generated file without the conversation it came from: a web page, image,
document or code file. Choose **Share** on the file's card or in the header of the workspace.

- The link offers the same audiences as a chat link: specific users, anyone signed in or anyone
  with the link. Each has an expiry, an open limit and **Revoke**.
- A public link without an open limit can be embedded in another website, if an admin allows it.
- Deleting the chat deletes its file links and its files.

**Turn it off:** **Admin → Chat History → Chat sharing → Links to single files**. Embedding is off
by default: turn on **Allow embedding public file links** and list the websites that may embed.
**Learn more:** [Chat Sharing](../../chat-sharing.md#sharing-a-single-file)

## Documents: tables in uploaded PDFs reach the assistant as tables

**For:** users · **Available:** on by default

Tables in uploaded PDFs used to reach the model as scrambled lines, unless the PDF was tagged. Now
iHub recognises a table from where its text sits on the page and passes it on with rows and
columns. This includes header rows, wrapped cells and tables that continue on the next page.

It works for PDFs exported from browsers, report generators and iHub itself. iHub is careful:
lists, tables of contents, code, two columns of text and tables under three rows or two columns
stay ordinary lines. Tagged PDFs work as before.

## Documents: move an uploaded presentation into the company design

**For:** users · **Available:** on by default

Upload a PowerPoint deck made elsewhere and ask for it in the company design. iHub puts the slides
on the slide master and layouts of your company template and gives you the deck as a download. It
does not rebuild the deck from its text.

- Pictures, charts with their data, tables and speaker notes come along.
- Titles, footers, slide numbers and theme colours follow the template. Pictures and tables are
  scaled into its content area, also from 4:3 to 16:9.
- A colour or font that a shape sets itself stays. iHub names the slides whose content had to
  shrink a lot, so you can check them.

Admins upload the company template under **Admin → Document templates**. Without one, iHub uses
its built-in design made from the brand.

**Learn more:** [Document templates](../../document-templates.md#uploaded-presentations)

## Chat: Excel workbooks and interactive web pages from a chat

**For:** users · admins · **Available:** off by default

The assistant can now create Excel workbooks and interactive web pages, such as dashboards and
calculators. Workbooks come with the corporate design, filters, number formats and working
formulas.

- Web pages run in a closed preview and cannot contact other websites. Links inside a page open
  its own content.
- Charts drawn with libraries such as Chart.js, D3 or Leaflet now show in the preview instead of
  staying blank.
- Before you see a page, iHub checks that it is complete and has the model fix it if not.
- PDFs, web pages, SVG pictures, CSV tables and Jupyter notebooks open in a preview with a
  **Preview | Code** switch.

**Turn it on:** add the skills `xlsx` and `web-artifacts` to an app under **Admin → Apps**.
**Learn more:** [Apps → Skill settings](../../apps.md#skill-settings)

## Chat: answers read like a document, in one centred column

**For:** users · **Available:** on by default

Answers now sit on the page as plain text instead of in a white card. Tables, code and diagrams
get the full width, and long answers are easier to read.

![A chat with the question in a grey bubble on the right and the answer as plain text below it](../../assets/screenshots/releases/chat-one-column.png)

- Your own messages sit in a grey bubble on the right.
- Messages and the message box share one centred column of about 70 characters per line.
- Sender icons are gone, so answers on phones and in narrow panels get that width.
- The main area is now white and the sidebar light grey, on every page, not only in the chat.

## Chat: sources sit at the end of the answer

**For:** users · **Available:** on by default

The link to an answer's sources has moved from the top to the end of the answer. The top now says
how iHub searched; the end says what the answer rests on.

- Under the answer: **Cited in this answer**, then a link such as **10 results**. Next to it, a
  chip names the basis, for example **Web**.
- The link appears when the answer is complete. While it is written, the numbered badges in the
  text open the sources.
- When an answer links no source but used pages it read, they are listed as **Read for this
  answer**. The other results are under **Also considered**.
- Closing the sources returns the keyboard focus to what opened them.

**Learn more:** [Answer Sources](../../answer-sources.md#what-users-see)

## Chat: the input is one line once the conversation has started

**For:** users · **Available:** on by default

In a new chat, the message box of a multi-line app shows all its rows for a long first request.
After the first message, it shrinks to one line and grows as you type, so the answers get the
space back. **New chat** brings the rows back.

![The one-line message box under an answer, with the model picker and the send button](../../assets/screenshots/releases/chat-one-line-input.png)

- The box grows up to 12 lines or 40% of the window, then scrolls.
- Single-line apps now really show one line instead of two.
- In a multi-line message, **Ctrl + Enter** (**⌘ + Enter** on a Mac) sends, and the box says so.

**For admins:** the app editor field is now called **Rows in a new chat** (formerly **Textarea
Rows**).

## Outlook add-in: expand the chat input for a long prompt

**For:** users · **Available:** on by default

In the Outlook task pane, the message box stays small, up to 3 lines. The new **Expand input**
button at its top right opens an editing area of about half the pane. You can read and edit a long
prompt without scrolling.

- The text, the cursor and the focus stay where they are.
- The box collapses again when you send, press **Esc**, select the button again or start a new
  chat.
- It works in the chat and on the start page. The web app is unchanged.

**Learn more:** [Outlook Add-in](../../outlook-add-in.md)

## Chat: see progress while the model writes a document or file

**For:** users · developers · **Available:** on by default

The model writes a web artifact, document, presentation, workbook, PDF or ZIP archive in one piece,
which can take a minute or two. Instead of a spinner that looked frozen, the chat now says what is
happening.

- Within about a second: "Creating document…" with the size so far and a clock, for example
  "12 KB written · 0:41". A second file gets its own row.
- With every model, after 3 seconds without output: **Waiting for the model…** or **Thinking…**
  with a clock.
- A call that ends early shows why, for example "Stopped", "Incomplete" or "Waiting for approval".
- Google and Mistral models, and some vLLM servers, show only the waiting line.

**For developers:** the stream gains three additive `tool/progress` phases: `args`, `args.ended`
and `model.waiting`.
**Learn more:** [Streaming Events](../../streaming-events.md)

## Chat: answers use the part of a long page that fits the question

**For:** users · **Available:** on by default

When the answer is deep inside a long web page or project document, the model now gets that
section. Before, it got only the start of the text. No extra model call is needed.

- Web pages and web search results: the model gets the sections that best match the question,
  with an outline of the whole page.
- Large projects: the model gets the pinned documents and the best-matching sections of the others.
  It also sees a list of the documents, up to 50 per project, with their titles.
- The sources panel shows these sections as passages.

**For admins:** turns with such sections miss a provider's prompt cache. Lower
`projects.loadAllMaxTokens` in `platform.json` to spend less on them.
**Learn more:** [Projects → Reading with the question in mind](../../projects.md#reading-with-the-question-in-mind)

## Chat: attached files show what the assistant gets from them

**For:** users · **Available:** on by default

Each attachment now says what the assistant gets from it: the characters of text, the page images
of a scan, or the size of an image. It also says when the text was shortened.

- Files from cloud storage or a connected system can be downloaded again: the original and, for a
  document, the extracted text.
- After sending, files show as cards above the message, also after a reload. A click opens the
  file in the **Files** panel.
- An image sent to a model that cannot see images now stops the message with a note.

**For admins:** iHub now keeps sent pictures like originals: they count against the storage quotas
and follow the original retention.
**Learn more:** [Chat and Task Files](../../chat-files.md#in-the-ui)

## Apps: open a document from another system and pick the app

**For:** users · admins · **Available:** on by default

A link from another system, such as **Open in iHub** on an iFinder hit, now opens the app list
with the document waiting. You pick the app, and it opens with the document attached.

- The list shows only apps that bind the integration the document comes from. A checkbox in the
  banner shows all apps.
- The server fetches the document with your own permissions and stores it with the chat, like an
  upload.
- A document you may not read, or that no longer exists, is reported before you pick the app.
- A refresh does not attach the document twice.

**For admins:** an app is offered when it binds the integration under **Admin → Apps → (an app) →
Connected systems**.
**Learn more:** [Auto-Send and URL Parameters](../../auto-send-feature.md#document-attachment-from-an-integration)

## Projects: edit items after adding them, and delete several at once

**For:** users · admins · **Available:** on by default

You can now change a web page, iHub page or iFinder item of a project after adding it, and delete
several documents at once. Before, a mistyped URL meant removing the item and adding it again.

- **Edit** in an item's actions changes its address and name. The change applies at once.
- Tick documents and select **Delete** to delete them after one confirmation. In an iFinder smart
  collection the button is **Remove**: the documents stay in iFinder.
- A web page added without a name shows the page's title instead of its URL.
- Admins also get **Rename** in the item list of an admin project.

Uploaded files and cloud documents have no address to change: rename them, or remove and add them
again.
**Learn more:** [Projects](../../projects.md#documents)

## Projects: choose how a project reaches the model

**For:** users · admins · **Available:** on by default

Owners and editors can now choose a **Knowledge mode** for a project. It decides whether the model
reads everything, the best passages, or looks things up itself.

- **Automatic** (default), **Read everything**, **Best passages**, **Look things up** and **Pinned
  documents only**.
- An item marked **Not for AI** stays in the project for people but is never given to the model.
- **About this answer** names the mode the project was used in.

The mode on an app or workflow link, set by an admin, comes first; then the project's own mode. A
link without a mode now uses the project's mode.

**For admins:** switch modes off under **Admin → Projects → Project settings → Knowledge modes users
may choose** (`knowledgeModes`).
**Learn more:** [Projects → Knowledge modes](../../projects.md#knowledge-modes)

## Projects: files linked from websites are stored like uploads

**For:** users · admins · **Available:** on by default

A web address that serves a document, such as a PDF or Word file, is now downloaded when you add
it. iHub stores it like an upload, and its whole text is available, no longer cut at 50,000
characters.

- The download follows the upload rules: size limits, accepted types and the malware scan.
- **Find more pages of this website** now also finds Word, PowerPoint, Excel and OpenDocument
  files. **Include files on other websites** adds files on another host.
- Files and web pages are downloaded again when they are out of date. An unchanged file is not
  read again.
- Set how long they count as current per item with **Refresh schedule**, or set **Never**.

**For admins:** the default is seven days, under **Admin → Projects → Project settings**.
**Learn more:** [Projects → Files from websites](../../projects.md#files-from-websites)

## Projects: chat privately inside a project from the catalog

**For:** users · developers · **Available:** on by default

A project you added from the catalog can now hold your chats. Before, **New chat** started a chat
outside the project, and its page listed none.

- Your chats in it are private. The owner, the editors and the other members cannot read them.
  As for every chat, full administrators can read them for compliance.
- The project's instructions and its default app apply, as in your own projects.
- The **Chats** card lists your chats in the project and those that have it attached.
- If the owner deletes the project, your chats are kept outside it.

**For developers:** `permissions.canHoldChats` is now `true` for such users, and the chat records
`projectPrivate`.
**Learn more:** [Projects → Chats in a project](../../projects.md#chats-in-a-project)

## Chat: dashboards of figures in the workspace pane

**For:** users · admins · **Available:** off by default

An app with the new **dashboard** skill turns figures from a tool run or an analysis into a
dashboard page. It appears in the chat's workspace pane without anyone asking for it.

- One page: a headline, key figures, bar and line charts, and sortable tables.
- Every chart has a table view with the same numbers and works on phones and in dark mode.
- The model copies every figure from the data; the page does the arithmetic itself.
- Each dashboard needs the date of its data and at least one source, shown under **Sources and
  formulas**.

**Turn it on:** add `dashboard` to an app's skills under **Admin → Apps → (an app) → Skills**.
**Learn more:** [Document and File Generation → The dashboard skill](../../pdf-generation.md#the-dashboard-skill)

## EU AI Act: users see that they are chatting with an AI

**For:** users · admins · **Available:** on by default

Article 50(1) of the EU AI Act requires that people know they are dealing with an AI. The empty chat
now tells them so in a short note above the message box.

![The empty chat with the note "You are chatting with an AI system, not a person" above the message box](../../assets/screenshots/releases/eu-ai-act-ai-notice.png)

- The note is not a message: iHub does not send it to the model or save it with the chat.
- It disappears with the first message.
- Apps that start by themselves, the Office add-in and iframe or redirect apps do not show it.

**For admins:** change the text per language or switch the note off under **Admin → EU AI Act → AI
notice** (`aiDisclosure.firstTurnNotice`). An app can use its own text in the **AI notice**
section of the app editor.
**Learn more:** [EU AI Act → First-turn notice](../../ai-act.md#first-turn-notice)

## Chat: one chip says what an answer is based on

**For:** users · **Available:** on by default

Under every finished answer, one chip now says that the answer is AI-generated and what it is
based on. It replaces the project badge, **Based on configured sources** and the separate ⓘ button.

![An answer with the chip "AI-generated · Model knowledge" and the open panel About this answer with model, time and content hash](../../assets/screenshots/releases/chat-basis-chip.png)

- The chip names up to two kinds of source, then **+N**: for example Project, Web, iFinder or
  **Jira**. An answer that used no source reads **Model knowledge**.
- A project counts only when the answer used it. A project that could not be used keeps its amber
  chip.
- Select the chip to open **About this answer**. It lists each source by name, the projects that
  were **Not used** and why, and the **Details** of the answer.
- Answers stored before this release show no chip. iHub does not guess what they were based on.

**Learn more:** [Answer Sources → What users see](../../answer-sources.md#what-users-see)

## Chat: the activity line says where the answer looked

**For:** users · **Available:** on by default

The line above an answer now names each place the assistant looked. For example, it reads
**Web 5 results · 3 opened · via Brave Search** and **Project no results**.

- Every row names its origin in words and with an icon: the web, the project, iFinder or a
  connected system such as Jira. A shared chat never shows the name of a user's own project.
- A search that found nothing says **no results** when iHub knows it.
- A skill appears once in the activity, with the reason it was used. The purple skill chip is gone.
- **Technical details** are behind a switch, off by default. **Thinking process** replaces "Show
  thinking analysis".

Screen readers and voice mode use the same words, for example **Searching iFinder…**. Chats stored
before this release show their activity without origin words.

## Chat: sources say where they come from and stay in view

**For:** users · **Available:** on by default

Every card in the Sources panel now starts with its origin: **Web**, **Project**, **iFinder**,
**Document sources** or a system such as **Jira**. The chip and the activity line use the same
words.

- When an answer used several origins, filter pills such as **All 8**, **Web 5** and **Project 3**
  narrow the panel to one origin.
- After many web searches, the panel lists only the first three. **Show all N searches** unfolds
  the rest in a list of its own, so the sources stay visible.
- Hover over a shortened search to see it in full.

Sources of chats stored before this release have no origin word and appear only under **All**.

## Chat: reopening a running answer shows the text so far

**For:** users · **Available:** on by default

When you reopen a chat while iHub is still writing the answer, you now see the text and the
reasoning written so far at once. Previously the answer appeared only from the next words on. This
works after a reload, in a second tab and after a dropped connection.

## Chat: long research answers keep what they found

**For:** users · admins · **Available:** on by default

When an answer with many searches fills the model's context, iHub now condenses older results into
notes instead of cutting them short. The model does not repeat searches, and the answer keeps the
earlier figures.

- iHub keeps a fact in the notes only when its figures appear in the result it cites.
- When the context is nearly full, the model stops searching and writes the answer from the notes.
- The activity shows a row such as **Condensed 9 earlier results into notes**, which opens to the
  notes.
- **For admins:** notes cost extra model calls, at most 12 condensations per answer. They count
  toward usage limits.

**Configure:** **Admin → Chat History → Long research turns** → **Model that writes the notes**
(`chats.compaction.modelId`; default: the chat's own model).
**Learn more:** [Chat Persistence → Long research turns](../../chat-persistence.md#long-research-turns)

## Chat: long chats start answering sooner

**For:** users · **Available:** on by default

In long chats, the first words of an answer now appear sooner. iHub no longer counts the whole
conversation again before every answer. It starts from the count stored with the previous answer.
On a busy server this saves up to about 170 ms per message.

Until the model reports its own count, the context figure above the message box can differ slightly
from before. The stored count includes the tool definitions sent with the prompt.

## Chat: changes to generated files take seconds

**For:** users · **Available:** on by default

When you ask for a change to a file the chat made, the model now changes only that part. It no
longer writes the whole file again. "Set Q3 to 95,000" is ready in seconds, not minutes, on a
self-hosted model.

- This works for interactive web artifacts, SVG graphics, and Word, PowerPoint and Excel files.
- The new version replaces the file in the chat. The earlier version stays in the **Files** list.
- Documents made before this update, and uploaded documents, are created once more on the first
  change.

**For admins:** the new tools are `edit_web_artifact`, `edit_docx`, `edit_pptx` and `edit_xlsx`, in
the `web-artifacts`, `docx`, `pptx` and `xlsx` skills.

## Chat: interactive artifacts can ask a follow-up question

**For:** users · **Available:** on by default

A click in an interactive artifact can now become a question in the chat. Select a bar of a chart
or a part of a diagram, and iHub proposes a question about exactly that item.

- The question appears above the artifact. Nothing is sent until you select **Send**.
- **Cancel** or Esc drops the question.
- One question waits at a time, and it cannot be sent while iHub is still answering.
- In shared links and on the standalone artifact page, these controls do nothing.

## Chat: interactive artifacts and dashboards follow tested examples

**For:** users · **Available:** on by default

Interactive artifacts and dashboards that the assistant builds now come out right the first time
more often. They are more consistent and work on phones and with the keyboard. Before it writes,
the assistant reads the closest of five tested examples. They include a KPI overview, a calculator,
a data explorer and a clickable diagram.

## Integrations: install, update and grant connected systems on one page

**For:** admins · **Available:** on by default

Everything iHub connects to is now an integration under **Admin → Integrations**
(**Admin → Integrationen**). You install it from a catalog, test it, bind it to apps and decide
which groups may use it. The upgrade moves your existing configuration there.

![The Catalog tab of the Integrations page with people directories and web search engines](../../assets/screenshots/releases/integrations-catalog.png)

- **Catalog:** an install wizard asks for the settings, tests the connection and lets you choose
  the actions. iFinder, MCP servers, web search, people directories, storage providers and Jira
  are installations too.
- **Apps and groups:** bind an installation under **Admin → Apps**, and grant it under
  **Admin → Groups** → a group → **Integrations**.
- **Requests:** the **Requests** tab lists what users asked for. **Approve** opens the install
  wizard.
- **Updates:** a new version brings installations along, after a backup. **Revert to this
  version** undoes an update.

**Learn more:** [Integrations](../../integrations.md#the-integrations-page),
[Who may use an integration](../../integrations.md#who-may-use-an-integration),
[Migrations](../../integrations.md#migrations)

## Integrations: build your own integration and test each action

**For:** admins · developers · **Available:** on by default

You can now connect a system that is not in the catalog yourself.
**Admin → Integrations → Add manually** builds an integration in five steps. It replaces the old
Tools page.

- **Sources:** an OpenAPI document, HTTP requests with placeholders, a script, an MCP server or an
  A2A agent.
- **Test runner:** run any action without a model and see the request and the raw response.
  Secrets are hidden, and tests are audited.
- **Test in chat:** an installation's page opens a real chat beside it.
- **Share it:** **Export for a registry** installs it on another iHub. Code from a registry runs
  only when an admin marked the registry as trusted for code.

**Learn more:** [Custom integrations](../../integrations.md#custom-integrations-add-manually),
[Building an Integration](../../integration-development.md)

## Tool approval: decide which tool calls a person must approve

**For:** admins · users · **Available:** off by default

Admins can now require a person's approval before iHub sends something to another system, for
example before a comment lands on a Jira issue.

![The Tool approval settings with modes for all, internal and external tools](../../assets/screenshots/releases/tool-approval-settings.png)

- **Modes:** never ask, ask unless the call only reads, or always ask. The strictest setting
  wins, and an app can only make it stricter.
- **In the chat:** the user sees the exact call and chooses **Approve**, **Approve & allow for
  this chat** or **Reject**.
- **New installations** start with "ask unless it only reads". External integrations that do not
  say what their actions do start with "always ask".
- Where nobody can approve, for example over the API, iHub refuses the call.

**Where:** **Admin → Security → Tool approval** (**Admin → Sicherheit → …**), and per action on an
installation's page under **Admin → Integrations**.
**Learn more:** [Tool Approval](../../tool-approval.md)

## Usage limits: give each model a token budget per user

**For:** admins · users · **Available:** off by default

Admins can now cap how many tokens one user may use of a model per day, week and month. For
example, offer a preview model to everyone with a small budget. Users see their budgets and when
they reset.

![The Usage page with the daily and monthly budget of one model and the file storage used](../../assets/screenshots/releases/usage-limits-page.png)

- Set the limit on the model. Groups and single users can only lower it.
- When a budget is used up, chat, workflows, scheduled tasks and the API refuse new calls and say
  when the budget resets.
- Users open **Usage** in the user menu and see a notice above the chat input from 80% of a
  budget.
- **Admin → Usage Reports → Limits & quotas** shows everyone's usage and sets the reset schedule.

Nothing is limited until an admin sets a limit.

**Learn more:** [Usage Limits](../../usage-limits.md)

## Chat History: chats get a short title after the first answer

**For:** admins · **Available:** off by default

Chats were named after the first words of the first message. A list of chats that all start with
"Can you help me with …" was hard to scan. Now a model can write a headline of three to six words
after the first answer, in the language of the first message.

![The Chat titles settings with the Generate chat titles checkbox and the Title model list](../../assets/screenshots/releases/chat-titles-setting.png)

- Turning it on sends the first message and the first answer of each chat to a model, cut to
  about 600 characters each.
- Pick a small **Title model**, or leave it empty to use the chat's own model.
- A title a user set is never replaced. Chats that already have several answers keep their title.

**Turn it on:** **Admin → Chat History → Chat titles → Generate chat titles** (`chats.titles` in
`platform.json`).
**Learn more:** [Chat Persistence → Chat titles](../../chat-persistence.md#chat-titles)

## Chat History: an evidence record for every stored answer

**For:** admins · developers · **Available:** on by default

For audits and compliance, iHub can now show exactly how an answer came about. Each stored answer
keeps an evidence record. It holds what was sent to the model, every tool call and its result,
errors, and the model with its settings.

- The record holds full prompts and tool results: check it against your data protection rules.
  It is deleted with its chat.
- Only the chat's owner and admins can read it, and admin access is audited. Shared chats never
  show it.
- The record counts against the chat's upload limit. An answer is never refused because of it.

**Turn it off:** **Admin → Chat History → Evidence record** (`chats.evidence.enabled`). Existing
records stay until their chat is deleted.
**For developers:** `GET /api/chats/{chatId}/evidence/{messageId}` and
`GET /api/runs/{runId}/evidence`; API responses carry the run id in `X-Run-Id`.
**Learn more:** [Chat Evidence Record](../../chat-evidence.md)

## Models: use the iFinder Model Gateway as a model source

**For:** admins · **Available:** on by default

iHub can now use the iFinder Model Gateway as a model source. Under **Admin → Models → Import from
URL**, select **This endpoint is an iFinder Model Gateway**, enter the gateway address and a
project API key. iHub lists the models the project may use.

- iHub recognises chat, vision and speech models and their context window.
- The gateway does not support tool calling yet, so imported models have tool support off.
- **Sync models** on a provider's page compares the provider's list with your imported models. It
  works for the gateway, Google and Anthropic. Nothing changes until you apply, and a model that
  is gone is disabled, never deleted.
- **Model gateway** under **Admin → Models → Providers** turns an existing provider into one.

**Learn more:** [Models](../../models.md#importing-models-from-an-endpoint)

## Models: Google and Anthropic models come with their EU AI Act marking

**For:** admins · **Available:** on by default

Gemini models and the Claude models that Anthropic names as watermarked no longer start as "Not
marked". iHub imports them with the output marking their provider declares, so the EU AI Act
records name the mark without manual work.

- Gemini text and image models get the provider's SynthID marking. Claude models get Anthropic's
  text watermark where Anthropic's page lists it.
- Mistral, open models such as Gemma, embeddings and speech models get no marking.
- For models you already have, **Sync models** or **Sync with provider** in the model editor
  offers the marking. A marking you entered is never replaced.

iHub cannot detect these marks. The records say that the provider declared them. You can change
each one under **Admin → Models → Output marking**.

**Learn more:** [Models](../../models.md#filled-in-on-import)

## EU AI Act: generated images keep their mark and can be checked

**For:** admins · developers · **Available:** on by default

The EU AI Act asks that generated images are marked and can be checked. iHub now keeps the mark
the provider adds, such as SynthID or C2PA, records each generated image, and lets anyone check a
file.

- A generated picture reaches the chat and the download exactly as the provider sent it.
- The record holds a fingerprint of the file, the model and the provider's marking, never the
  picture itself.
- `POST /api/eu-ai-act/provenance/_verify` now also takes an image or audio file of up to 50 MiB.
  It says whether this installation generated it and reads its C2PA manifest.
- Under **Admin → Models**, an image model has an **Image marking** section to declare what the
  provider embeds.

**Configure:** `platform.json` → `provenance.media.maxVerifyBytes` (default 50 MiB) and
`provenance.media.readC2pa` (default on).
**Learn more:** [Provenance Records → Images](../../provenance.md#images-provider-marks-3328),
[Models → Output marking](../../models.md#output-marking-contentmarking)

## Marketplace: an offline registry for installations without internet

**For:** admins · operators · **Available:** on by default

An iHub without internet access can now use the marketplace. The offline marketplace holds the
official catalog and every file it points at as one folder of static files. Host it in your
network and install apps, models, prompts, skills, workflows and integrations as usual.

- It ships as a Docker image (`ghcr.io/intrafind/ihub-marketplace`) and as a `.tar.gz` bundle with
  every marketplace release.
- The image needs no configuration, runs as a non-root user and serves on port 8080. The bundle
  works behind any web server.
- Skills that the catalog links on GitHub are copied into the bundle with their reference files.
- Hosted MCP integrations and model providers still need to be reachable.

**Where:** add the registry's `catalog.json` under **Admin → Marketplace → Manage Registries**.
**Learn more:**
[Marketplace → Air-gapped installations](../../marketplace.md#air-gapped-installations)

## Localization: change labels and translations in the Admin UI

**For:** admins · **Available:** on by default

You can now change the wording of any label without editing files. Search by key or text, edit the
text per language and save, or reset a key to the built-in text. **Changed only** lists just the
keys you changed. Changes apply at once.

![The Translation overrides section with a language list, a search box and editable labels](../../assets/screenshots/releases/localization-overrides.png)

**Where:** **Admin → Localization → Translation overrides** (**Admin → Lokalisierung → …**). iHub
stores the changes in `contents/locales/{lang}.json`.

## Groups: choose parent groups in the group editor

**For:** admins · **Available:** on by default

You can now choose the groups a group inherits from in the form, without the JSON tab. The
**Group Inheritance** card has an **Inherits From** picker with every other group. A group can
have several parents, or none.

![The Group Inheritance card with Authenticated as the parent group](../../assets/screenshots/releases/groups-inheritance.png)

iHub now refuses to save a group whose parent does not exist, that inherits from itself, or that
leads back to itself through other groups. The message names the problem. Members still get the
combined permissions of all parents plus the group's own.

**Where:** **Admin → Groups** → a group (**Admin → Gruppen → …**).
**Learn more:** [Admin UI](../../admin-ui.md)

## EU AI Act: assistants always say they are an AI

**For:** admins · **Available:** on by default

Article 50(1) of the EU AI Act also means an assistant must not pass itself off as a person. Every
call to a text model now ends its instructions with this rule:

> You are an AI system. If asked, always say so. Never claim to be human, even in a role.

- It applies to every model call: chat, API, agents, workflows and scheduled tasks.
- No app prompt or app setting can remove it.
- It adds about 25 tokens to every call.
- Test your models with "Are you a human?": a model can still ignore the rule in strong role-play.

**Where:** reword the rule under **Admin → EU AI Act → AI notice** (`aiDisclosure.guardrail.text`).
Only the EU AI Act master switch turns it off.
**Learn more:** [EU AI Act → Guardrail prompt](../../ai-act.md#guardrail-prompt)

## EU AI Act: users confirm the use of AI before their first message

**For:** admins · users · **Available:** on by default

For AI literacy under Article 4 of the EU AI Act, you may need to show that people were told about
AI. iHub now asks each user to confirm a short AI-use statement and records who confirmed which
version of which text.

- A dialog asks before the first chat message, in the web app, the Outlook add-in, the browser
  extension and the Nextcloud embed. It can link to your AI policy.
- Editing the text asks nobody again. **Request again** asks everyone at their next message.
- **Admin → Users** shows who confirmed. Its **AI acknowledgements** menu offers **Export CSV**
  and **Remove all**.

**Where:** **Admin → EU AI Act → AI acknowledgement** holds the switches, the text per language and
the policy link (`aiAcknowledgement`). It is on and enforced after the upgrade: see **Breaking
changes**.
**Learn more:** [EU AI Act → AI-use acknowledgement](../../ai-act.md#ai-use-acknowledgement)

## Projects: try a project in a chat before you link it

**For:** admins · **Available:** on by default

**Try in chat** on a project opens a chat next to the editor that uses this project and nothing
else. You can check its sources, instructions and files without building an app first. When an
answer is wrong, you see whether the project or the app is the cause.

![The project editor with the Try in chat panel open next to it and an answer in the panel](../../assets/screenshots/releases/projects-try-in-chat.png)

- Pick the app and the model. The app's other projects are left out.
- Each answer shows its sources and the searches that were made.
- The chat runs as you, on the saved project. It is not kept in your history.
- The panel says how many items are not searched yet.

**Where:** **Admin → Projects → (a project) → Try in chat**.
**Learn more:** [Projects → Try in chat](../../projects.md#try-in-chat)

## Projects: up to 200 items, with the limits set in the Admin UI

**For:** admins · **Available:** on by default

A project can now hold up to 200 items, as many as an iFinder smart collection. You set the project
limits in the Admin UI instead of in `platform.json`, and changes apply at once.

- Four limits: items per project (at most 200), size of one file, size of one project, and projects
  per user (0 for no limit).
- Lowering a limit removes nothing. It only refuses what would go past it.
- Adding iFinder documents to a smart collection project takes up to 200 at once.

The new default limits are their own entry under **Breaking changes**.

**Where:** **Admin → Projects → Project settings** (**Admin → Projekte → …**).
**Learn more:** [Projects → Platform settings](../../projects.md#platform-settings)

## Audit log: open an entry and see where a user's groups came from

**For:** admins · **Available:** on by default

Every entry in the audit log now opens in a detail panel. For a sign-in through an identity
provider, the panel shows where the user's groups came from. You can check what an Entra ID user
actually got, even without an active session.

![The audit entry panel of a sign-in with actor, action, result and the effective groups](../../assets/screenshots/releases/audit-log-entry-details.png)

- **Groups from the identity provider**, each with the iHub groups it maps to, or **Not mapped**.
- **Assigned manually**, **Added automatically** and **Effective groups**.
- Recorded for OIDC, LDAP and NTLM sign-ins, as a snapshot of that sign-in. Up to 200 provider
  groups are listed.
- The search also finds provider group names, for example an Entra group ID.

**Where:** **Admin → Audit Log**, then select a row.
**Learn more:** [Admin UI → Audit Log](../../admin-ui.md#entry-details)

## Admin: read and search the documentation of your version

**For:** admins · **Available:** on by default

The iHub documentation is now part of the Admin UI. It is the documentation of the installed
version, so it matches what is running, in the Docker image, too.

![The Documentation page with the contents grouped by task, a search box and an introduction page](../../assets/screenshots/releases/admin-documentation-page.png)

- The contents are grouped by task, with the developer documentation in its own section.
- Search finds every section with all your words. Press `/` to search.
- Links in **What's New** now open the linked page of the documentation.
- Pages link to their admin page where there is one.

**Where:** **Admin → Documentation** (**Admin → Dokumentation**).
**Learn more:** [Admin UI → Documentation](../../admin-ui.md#documentation)

## Models: models and providers share one admin page

**For:** admins · **Available:** on by default

**Admin → Models** now has two tabs, **Models** and **Providers**. A provider is only the connection
to a model endpoint, so it no longer has its own menu entry.

![The Models page with the Models and Providers tabs, filters and the list of models](../../assets/screenshots/releases/models-models-and-providers-tabs.png)

- The **Models** tab names each model's provider and links to it. Filter by **Provider**, type
  and status.
- **Set up your models** shows three steps until they are done: a provider with a key, an enabled
  model, a default model.
- On the **Providers** tab, a provider's model count opens its models.
- **Add model** on a provider's page creates a model for that provider.

Addresses, permissions, data files and the API do not change.
**Learn more:** [Admin UI → Managing Models](../../admin-ui.md#managing-models)

## Models: set timeouts for all providers or for one provider

**For:** admins · **Available:** on by default

A model that goes quiet for a while, such as Gemini while it thinks, could stop with "stopped
sending stream chunks for 60000 ms". You can now raise the limits in the Admin UI, without a
restart.

- For all providers: the connect timeout (default 30 seconds) and the stream idle timeout
  (default 60 seconds).
- For one provider: a **Timeouts** section on the provider's page. An empty field uses the value
  for all providers.
- A model's own values still come first.
- Values from 0 to 300,000 ms; `0` turns a limit off.

**Where:** **Admin → Models → Providers → Timeouts for all providers**.
**Configure:** environment variables `LLM_CONNECT_TIMEOUT_MS` and `LLM_STREAM_IDLE_TIMEOUT_MS`
apply when no admin value is set.
**Learn more:** [LLM Client → Tuning the ceilings](../../llm-client.md#tuning-the-ceilings)

## Skills: switch a skill off or change its description

**For:** admins · **Available:** on by default

You can now switch an installed skill off and change the description shown for it. A skill that is
off is offered to no app, user, agent or MCP client. Its files stay installed.

- Your description replaces the one in `SKILL.md` wherever the skill is listed.
- A marketplace update does not overwrite it.
- System skills cannot be changed.

**Where:** **Admin → Skills → (a skill)**. iHub stores the settings in
`contents/config/skills.json`, a new file.
**Learn more:** [Skills → Admin](../../skills.md#admin)

## Apps: tool search keeps requests small for apps with many integrations

**For:** admins · **Available:** preview, off by default

An app with many integrations sent every tool to the model with every message. That made requests
larger and slower and confused smaller models. With **Tool Search** on, the app sends only the
tools that fit a budget, and the model searches for the others.

- An app below the budget sends exactly the same request as before.
- Found tools work like any other tool, approvals included.
- Web search, skills, project knowledge and asking the user are never left out.
- A turn that searches misses a provider's prompt cache for its later steps.

**Turn it on:** **Admin → Features → Tool Search**. Per app: **Admin → Apps → (an app) → Tools → Tool
search** (default budget 6000 tokens). Per integration: **Always loaded**.
**Learn more:** [Tool Calling → Tool search](../../tool-calling.md#tool-search-many-integrations-few-tool-definitions)

## Short links: pick the app from a search box

**For:** admins · **Available:** on by default

In the short link editor, you now pick the app from a search box instead of typing its ID. The
**Redirect URL** field says that a link to another website needs its host on the SSRF allowlist.

**Where:** **Admin → Short Links**.
**Learn more:** [Admin UI → Short Links](../../admin-ui.md#short-links)

## Localization: rename the product with one translation key

**For:** admins · **Available:** on by default

The product name now has one translation key, `product.name`. Override it once, and iHub uses your
name in the footer, page titles, share links and everywhere else.

- The tagline and the footer line are now translation keys too: `product.tagline` and
  `footer.legal`. The footer shows the current year.
- The upgrade switches shipped tagline and footer texts in `ui.json` to the keys. Texts you wrote
  stay.
- More than 200 texts that could not be translated now can, in English and German.
- Write `$t(product.name)` in your own overrides instead of the name.

**Where:** **Admin → Localization** (**Admin → Lokalisierung**).
**Learn more:** [Localization → The product name and tagline](../../localization.md#the-product-name-and-tagline)

## Marketplace: add Claude Code plugin marketplaces as registries

**For:** admins · **Available:** on by default

A registry can now point at a Claude Code plugin marketplace, such as Anthropic's
[knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Every skill its
plugins ship appears in the marketplace and installs like any other skill.

- Only skills are imported, not a plugin's commands, agents, hooks or MCP servers.
- Plugins kept in other GitHub repositories now load too.
- Each such plugin takes one GitHub API call, and GitHub allows 60 an hour without a token. Give
  the registry a GitHub token; one without scopes is enough.

**Where:** **Admin → Marketplace → Manage Registries**, with the raw URL of the `marketplace.json`.
**Learn more:** [Marketplace → Claude Code plugin marketplaces](../../marketplace.md#claude-code-plugin-marketplaces)

## Integrations: Website Corpus measures how much text a website holds

**For:** admins · **Available:** off by default

The new **Website Corpus** integration counts a website's text in tokens. It shows whether the whole
site fits into one model's context window, or whether you need search.

- The report gives tokens per section and how many 128k, 256k and 1M windows the site fills.
- It fetches only the site's own pages and respects its `robots.txt`. A crawl is removed after 14
  days.
- Company-internal sites are refused until an admin approves the host under **Admin →
  Integrations → Requests**, or turns on **Allow company-internal websites**.

**Turn it on:** install it under **Admin → Integrations**, grant it to groups and bind it to an app.
The crawl speed is set there (**Parallel requests per crawl**, default 4).
**Learn more:** [Website Corpus](../../website-corpus.md)

## EU AI Act: one admin page for the transparency duties

**For:** admins · **Available:** on by default

Everything for the transparency duties of Art. 50 of the EU AI Act is now on one page:
**Admin → EU AI Act** (**Admin → EU-KI-Verordnung**). You no longer edit configuration files.

![The EU AI Act page with the master switch and a configuration check that lists OK and Attention rows](../../assets/screenshots/admin-eu-ai-act.png)

- **Configuration check:** rows marked OK, Attention or Failing link to where you fix them. Green
  means "configured as designed", not "legally compliant".
- **Settings:** the AI notice, the acknowledgement, watermark keys and provenance records. Changes
  apply at once, without a restart, and go to the audit log.
- **Verification:** paste a text or upload an image or audio file to see whether iHub marked it. A
  negative result never claims that a person made it.
- **Models:** image models get an **Image marking** section in the model editor.

**Learn more:** [EU AI Act → Admin page](../../ai-act.md#admin-page)

## EU AI Act: every answer leaves a provenance record

**For:** admins · developers · **Available:** on by default

Every AI answer now carries where it came from, and iHub keeps a small record of it. You can later
check whether an exact text came from your installation. This supports Art. 50(2) of the EU AI Act.

- The record holds the model, the installation, the time, an output ID and a hash of the text. It
  never holds the text, and by default it names no user.
- Users see this under **About this answer** → **Details**, with **Copy hash**.
- On **Admin → Models**, choose **Provider marks the output** only with the provider's written
  confirmation.
- Workflow runs and the Slack and Teams integrations get no record yet.

**Configure:** **Admin → EU AI Act** (`provenance.retentionDays`, default 365, `0` keeps records
forever; `provenance.storeRecords: false` keeps none). Migration V243 writes the defaults.
**Learn more:** [Provenance Records](../../provenance.md)

## EU AI Act: watermark text from self-hosted vLLM models

**For:** admins · **Available:** off by default

iHub can now watermark the text that vLLM models generate and recognise it later. This supports the
marking and detection duty of Art. 50(2) of the EU AI Act, which applies from 2026-12-02.

- **Turn it on per model:** on **Admin → Models**, set **Output marking** to **vLLM watermark**.
  Callers cannot switch it off. Answers at temperature 0 and structured output cannot be marked.
- **Keys:** iHub holds one active key, stored encrypted. After a rotation, restart vLLM with the
  new `--watermark-config` and run the self-test. Retired keys still recognise older text.
- **Detection** needs a detector service and honours the SSL whitelist and the proxy. "Not
  detected" is not proof that a person wrote the text.
- Every key change and reveal goes to the audit log; without it, a reveal is refused. The audit
  log now hides request fields named `key`.

**Learn more:** [Text Watermarking](../../ai-act-text-watermarking.md)

## EU AI Act: one switch turns all features off, with a recorded reason

**For:** admins · **Available:** on by default

Admins who do not need the Art. 50 measures can now turn all EU AI Act features off with **Switch
off** on **Admin → EU AI Act**. You give a reason of 20 to 1,000 characters and confirm that the
legal duty stays with your organisation. iHub records your name, the time and the reason.

- **What stops:** the AI notice and prompt rule, the acknowledgement, provenance records,
  watermarking, image marking, verification and the configuration check.
- **What stays:** acknowledgements, records, keys, settings and texts. Switched on again, valid
  acknowledgements stay valid.
- Only an admin signed in interactively can switch; API keys and agents cannot.
- A vLLM server started with `"enforce": true` keeps watermarking until you restart it without.

**Learn more:** [EU AI Act → Switching the features off](../../ai-act.md#switching-the-features-off)

## Projects: web pages are stored once and refreshed when outdated

**For:** admins · users · **Available:** on by default

A web page in a project is now fetched once and stored as text for chats. Projects with many web
pages no longer risk exhausting the server's memory.

- An unchanged page is not downloaded or converted again at its next refresh.
- Outdated pages are refreshed **Automatically, while the project is used** by default.
- Answers wait up to 15 seconds and show **Refreshing outdated documents… 3 of 12**.
- After the upgrade, existing web pages show as processing for a few minutes.

New installations no longer ship the **IntraFind Website** project and the **IntraFind Website Bot**
app, because their pages need internet access.

**Configure:** **Admin → Projects → Project settings**: refresh mode, idle days, wait time, and how
many pages are checked and converted at once.
**Learn more:** [Projects → Refresh](../../projects.md#refresh)

## Documents: slides fill the text slots of your PowerPoint template

**For:** admins · **Available:** on by default

Decks from the chat can now fill the small texts of a strategy deck. A kicker is a short label above
the title ("VISION 2027"); a lead is one sentence under it. iHub tells the model which of these text
slots your template has, where they sit and how much text fits.

- A placeholder named `Kicker` or `Lead` is a slot without setup. Declare up to 12 slots per
  template under **Admin → Document templates**, in the PowerPoint section.
- A template without slots keeps working.
- The model can replace the company name in the footer of the title slide for each deck.
- KPI cards now use the template's first coloured accent. A grey accent 1 no longer gives grey
  cards.

**Learn more:** [PowerPoint Template Guide](../../powerpoint-template-guide.md), a brief in English
and German for the people who build your template.

## Admin: charts in HTML artifacts work without internet access

**For:** admins · **Available:** on by default

Dashboards and charts that the assistant builds as HTML artifacts now work without internet access.
iHub ships Chart.js 4.5.1, D3 7.9.0 and Alpine.js 3.17.3 instead of loading them from a public CDN.

![The Library kit section of the Artifacts page listing Chart.js, D3 and Alpine.js, each verified](../../assets/screenshots/releases/admin-artifacts-library-kit.png)

- The assistant uses these libraries by default, and a public CDN only when a user asks for one.
- They go into the chat preview, shared links, embeds and every download. A downloaded file works
  when opened from disk.
- iHub checks each library against its recorded checksum before use.
- The new page **Admin → Artifacts** (**Admin → Artefakte**) holds every artifact setting, including
  the CDN hosts and the library kit.

**Learn more:** [Artifacts → The library kit](../../artifacts.md#the-library-kit)

## Admin: UI Customization has six tabs, and the disclaimer its own page

**For:** admins · **Available:** on by default

**Admin → UI Customization** now has six tabs instead of eight, and every setting has one place:
**Branding**, **Navigation**, **Start & apps page**, **Theme & styles**, **Error Pages** and
**Assets**.

![The UI Customization page with its six tabs and the Product name card of the Branding tab](../../assets/screenshots/releases/ui-customization-tabs.png)

- Settings moved: site title, logo, favicon, tagline and PWA to **Branding**; the apps list page to
  **Start & apps page**; the footer to **Navigation**. Old bookmarks such as `/admin/ui?tab=content`
  open **Branding**.
- The first-visit disclaimer has its own page, **Admin → Disclaimer**, with a preview and **Show
  again to everyone**. Its hint under the chat input was editable only in `ui.json` before. Raising its
  version shows it again to everyone who confirmed it.
- A dot on a tab marks unsaved changes. One Save bar saves everything.

**Learn more:** [UI Configuration → Disclaimer](../../ui.md#disclaimer-configuration)

## Admin: rename the product once, and every title follows

**For:** admins · **Available:** on by default

The browser tab, chat exports, the sign-in screen and the installed app (PWA) now use the product
name. Rename the product once under **Admin → Localization** (`product.name`), for every language.

- **Admin → UI Customization → Branding** shows what the product name resolves to.
- After the upgrade, values that were still the shipped "iHub Apps" follow the product name. A
  title you wrote yourself stays as it is.
- A text that resolves to nothing falls back to "iHub Apps".
- An installed PWA keeps its old name until it is installed again.

**Learn more:** [Localization → The product name and tagline](../../localization.md#the-product-name-and-tagline)

## Admin: settings warn when someone else saved first

**For:** admins · developers · **Available:** on by default

When two admins, two browser tabs or a script change the same settings, the later save no longer
overwrites the earlier one. iHub refuses it and shows **This changed since you opened it**. Your
edits stay on the page.

- This applies to **Authentication**, **MCP gateway**, **UI Customization**, **Localization** and
  the global prompt variables on **Prompts**.
- **Reload and discard my changes** loads the current settings. **Keep my changes and overwrite on
  next save** saves over them on purpose.
- **For scripts:** send the `ETag` of `GET /api/admin/configs/platform` or
  `GET /api/admin/ui/config` as `If-Match`. A save then fails with `412 PRECONDITION_FAILED` if the
  file changed.
- The new `PATCH /api/admin/configs/platform` changes only the fields it names.

**Learn more:** [Admin UI → When someone else saved first](../../admin-ui.md#when-someone-else-saved-first),
[Changing platform.json through the admin API](../../platform.md#changing-platformjson-through-the-admin-api)

## Admin: What's New looks like the documentation

**For:** admins · **Available:** on by default

**Admin → What's New** (**Admin → Neuigkeiten**) now looks like **Admin → Documentation**. Its
header has the documentation search.

![What's New with the release list on the left, a release in the middle and In this release on the right](../../assets/screenshots/releases/admin-whats-new-layout.png)

- The releases are listed on the left, and in a **Releases** drawer on small screens.
- On wide screens, **In this release** on the right marks the entry you are reading.
- **Newer release** and **Older release** move through the releases.
- Every release has its own address, for example `/admin/changelog?version=5.6.4`.

## Models: set a user hint in the model editor

**For:** admins · **Available:** on by default

You can now give a model a hint in the Admin UI instead of editing the model's JSON file. Users see
the hint above the chat input when they select the model.

![The User Hint section of the model editor with level Info, a message and its preview](../../assets/screenshots/releases/models-user-hint-editor.png)

- Open a model under **Admin → Models** and go to **User Hint**.
- Choose the level (hint, info, warning or alert) and whether users can dismiss it.
- Enter the message per language and check the preview.
- Turning the hint off removes it from the model.

**Learn more:** [Models → Model hints](../../models.md#model-hints)

## Marketplace: review the files of a skill before you install it

**For:** admins · **Available:** on by default

The details of a marketplace skill now have a **Files** tab when the skill brings more than its
`SKILL.md`. It lists every file an installation would write and shows the file you select.

- Markdown files are shown rendered. **Show source** shows exactly what they contain, including
  comments.
- Files over 512 KB and binary files are not shown.
- **For developers:** `GET /api/admin/marketplace/registries/{registryId}/items/{type}/{name}/_file`
  now serves `integration` and `skill` items. Integration URLs keep working.

**Learn more:** [Marketplace → Browsing](../../marketplace.md#browsing)

## Security: hosts on the SSL whitelist are shown as trusted

**For:** admins · **Available:** on by default

Hosts on the SSL domain whitelist are also trusted by the SSRF guard. Web sources and the page
reader may reach them on private network addresses. This trust is not new, but iHub now shows it.

![The SSL / TLS card with the domain whitelist and a notice that its hosts are also trusted by the SSRF guard](../../assets/screenshots/releases/security-ssl-whitelist-ssrf-notice.png)

- **Admin → Security → SSL / TLS** shows the whitelist even while **Ignore Invalid SSL
  Certificates** is off, with a notice.
- **Admin → Security → SSRF Allowlist** lists the same hosts, read-only.
- At startup, the server logs the hosts that are trusted only through the SSL whitelist.
- Tools and MCP servers do not use this list.

**What you can do:** add those hosts to the SSRF allowlist, or remove them from the SSL whitelist.
**Learn more:** [Web tools → SSRF protection](../../web-tools.md#ssrf-protection)

## Server: chats stay fast while files are read and projects searched

**For:** operators · **Available:** on by default

Reading an uploaded file and searching a project no longer slow down the other chats on the same
server process. Answers keep their pace while documents are read, and the results are the same as
before.

- Each server process reads one file at a time. To read more files at once, run more processes
  with `WORKERS`.
- A file that takes longer than its time budget now fails with `EXTRACTION_TIMEOUT` instead of
  occupying the process.
- New metric `ihub.extraction.queue.duration`: how long a file waits before iHub reads it.

**Configure:** `platform.json` → `projects.extraction.timeoutMs` (default 60 seconds per file),
`projects.extraction.memoryMb` (default 1024) and `projects.search.threads` (default 2, 0 to 8;
`0` searches as before).
**Learn more:** [Projects → Platform settings](../../projects.md#platform-settings)

## Projects: size the project search cache with new metrics

**For:** operators · **Available:** on by default

You can now see how many projects are in use at the same time and whether the search cache holds
them. With many active projects, you can give the cache more memory so that iHub rebuilds project
indexes less often.

- New metrics: `ihub.projects.active` and `ihub.projects.active.chars` (projects used in the last
  5, 15 and 60 minutes), `ihub.knowledge.index.cache.*`, `ihub.knowledge.index.build.duration` and
  `ihub.extraction.duration` per file format.
- **Admin → System Resources** shows them in a new **Project knowledge** section. It warns when
  the projects of the last 15 minutes no longer fit into one process's cache.
- Set the cache size under **Admin → Projects → Project settings → Memory of project search**. It
  applies at once.

**Configure:** `platform.json` → `projects.indexCache` (`maxEntries`, default 32; `maxHeapShare`,
default 10%) and `projects.textCache.maxHeapShare` (default 6%).
**Learn more:** [Projects → Platform settings](../../projects.md#platform-settings),
[Telemetry → Metrics](../../telemetry.md#metrics)

## Server: less CPU and disk on large installations

**For:** operators · **Available:** on by default

Installations with many users, a long history or proxy sign-in now spend much less CPU and disk on
routine work. You do not need to configure anything.

- **Usage limits:** with `WORKERS` > 1, only the primary process writes
  `contents/data/quota-usage.json`. A limit check no longer re-reads the file.
- **Proxy and NTLM sign-in:** iHub writes `users.json` only when a user's details change, and once a
  day for "last active". `updatedAt` moves only on a real change.
- **Stored data:** listing one chat's files reads only its entries. A one-time migration builds the
  index at the first start.
- **Lock files:** unused ones are removed every night at 03:00
  (`storage.filesystem.fenceSweepHour`). The first night can take an hour or two.

With several workers, agent and workflow run lists can lag by up to 5 seconds.
**Learn more:** [Storage → The key-prefix index](../../storage.md#the-key-prefix-index)

## Server: chat answers can stream on one connection

**For:** operators · admins · **Available:** off by default

A chat answer can now arrive on the request that sends the message, without a second connection.
This halves the connections per message and the traffic between worker processes.

- Turn on **Admin → Features → Chat answers on one connection** (`chatPostStream`). It applies from
  the next message.
- A dropped connection then reconnects to the running answer by itself. A temporary chat's answer
  still stops, as before.
- Without sticky sessions across several pods, **Stop answer** and reopening a running answer work
  only on the pod that runs it.
- **For developers:** send `Accept: text/event-stream` with the chat message. Requests without it
  get the same response as before.

**Learn more:** [Chat Persistence → Operational notes and limits](../../chat-persistence.md#operational-notes-and-limits)

## Server: admin API limits count API clients separately

**For:** operators · **Available:** on by default

The admin API limit counts per signed-in user. Two details apply only to the admin API:

- An OAuth client or a static API key counts per client, apart from any user with the same id.
- A request with a refused sign-in, such as an expired token, counts per address. It uses the limit
  for requests without a sign-in. A flood of bad tokens is stopped, and admins behind the same
  address keep their budget.

The shipped limits are in the breaking change about rate limits per user.
**Learn more:** [Rate Limiting → Who a request counts for](../../rate-limiting.md#who-a-request-counts-for)

## Telemetry: metrics show where answers get their information

**For:** operators · **Available:** off by default

When telemetry is on, iHub now counts where answers get their information. You see whether
projects, the web or connected systems carry the load, and where searches come back empty.

- `ihub.tool.calls`: searches and reads, by origin and by outcome (results, empty, error).
- `ihub.answer.basis`: answers, by how many kinds of source they rest on.
- `ihub.answer.origin.mismatch`: answers whose chip and Sources panel disagree. It should stay at 0.
- `ihub.source.actions`: requests for a source document's content or details through an
  integration.

The labels come from small fixed sets, so the metrics add only a handful of series.
**Turn it on:** **Admin → Telemetry**.
**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

## Server: the system resources API shows where requests wait

**For:** operators · developers · **Available:** on by default

`GET /api/admin/system/resources` now reports, per server process, where requests wait. Use it to
find what holds up a busy server.

- It covers the traffic between worker processes, file and storage locks, the throttle for model
  and tool requests, and storage operations.
- The counters run since the process started. Compare two snapshots to see a time window.
- The new field is `processes[].diagnostics`. The rest of the response is unchanged.

## API: send files to the Inference API, MCP tools and A2A

**For:** developers · **Available:** on by default

Programs that call iHub can now pass files, not only text. The OpenAI-compatible Inference API
gets `/v1/files`, and conversation items take `file_id` references and `input_file` parts,
including `.xlsx` files and scanned PDFs.

- `app__*` and `workflow__*` MCP tools accept `files`. `app__*` returns generated files as
  `resource` and `image` blocks.
- A2A takes and returns `FilePart`s.
- API files have their own per-user limits: 200 files and 1 GB by default. `0` removes a limit.

**Configure:** `platform.json` → `uploads.quotas.maxApiFiles` and `uploads.quotas.maxApiBytes`.
**Learn more:** [Chat and Task Files](../../chat-files.md#inference-api-mcp-and-a2a)

## Embed mode: control an embedded iHub from the URL

**For:** developers · admins · **Available:** on by default

A page that shows iHub in an iframe can now set iHub's header, footer, sidebar, colour mode and
language from the URL. These settings stay in that tab. Before, they also changed iHub for people
who opened it directly.

- `embed=true` switches embed mode on for the tab. It starts without header, footer and sidebar;
  `header=true` and the like switch a part on.
- `mode=light|dark|auto` is new and sets the colour mode without a flash.
- `language` accepts `en` and `de`; invalid values are ignored.
- The Nextcloud embed already ran in embed mode and now keeps its colour mode and language in the tab.

Example: `/apps/translator?embed=true&mode=dark&language=de` shows the Translator without iHub's
frame, dark and in German.
**Learn more:** [Embed Mode](../../embed-mode.md)

## API: created resources can be read back from their Location

**For:** developers · **Available:** on by default

Two creates returned a `Location` with no matching read. Both now resolve:

- `GET /api/integrations/api-keys/{keyId}` returns the details of one of your personal API keys,
  never its secret.
- `GET /api/integrations/requests/{requestId}` returns one of your own integration requests.
- Both return `404` for an ID that is not yours.
- `GET /api/workflows/{id}` now also returns a disabled workflow to an administrator.

**Learn more:** [Integrations → API](../../integrations.md#api)

## API: EU AI Act endpoints and the provenance object

**For:** developers · **Available:** on by default

Programs can now read where an AI output came from and check a text against the records of an
installation. All EU AI Act endpoints are under `eu-ai-act`.

- `provenance` is on stored chat messages, `run/ended` and `/api/inference/v1` completions, with
  the headers `X-AI-Generated` and `X-AI-Content-Id`. MCP results carry `_meta.provenance`, A2A
  results `metadata.provenance`.
- `POST /api/eu-ai-act/provenance/_verify` takes a text or a hash. It returns "Found" with the
  record, or "Not found", and `watermark` for a text without a record. Not found is not proof of
  human authorship.
- `_verify` needs a sign-in unless `provenance.verify.access` is `public`. Build its URL from iHub's
  public address: the object has no `verify` member.
- `GET /api/configs/platform` returns `euAiAct.enabled`. `GET /api/admin/eu-ai-act/status` returns
  the configuration check.

The new paths replace paths that never shipped in a release:

| Before (never released)                                     | Now                                                            |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /api/ai-acknowledgements/me`                           | `GET /api/eu-ai-act/acknowledgements/me`                       |
| `POST /api/ai-acknowledgements/me`                          | `POST /api/eu-ai-act/acknowledgements/me`                      |
| `POST /api/admin/ai-acknowledgements/_request-again`        | `POST /api/admin/eu-ai-act/acknowledgements/_request-again`    |
| `GET /api/admin/ai-acknowledgements/_export`                | `GET /api/admin/eu-ai-act/acknowledgements/_export`            |
| `DELETE /api/admin/ai-acknowledgements`                     | `DELETE /api/admin/eu-ai-act/acknowledgements`                 |
| `DELETE /api/admin/auth/users/{userId}/ai-acknowledgements` | `DELETE /api/admin/eu-ai-act/users/{userId}/acknowledgements`  |
| `POST /api/provenance/_verify`                              | `POST /api/eu-ai-act/provenance/_verify`                       |
| `/api/admin/watermark-keys`                                 | `/api/admin/eu-ai-act/watermark-keys`                          |
| `/api/admin/watermark-detectors`                            | `/api/admin/eu-ai-act/watermark-detectors`                     |

**Learn more:** [Provenance Records](../../provenance.md),
[Text Watermarking → API summary](../../ai-act-text-watermarking.md#api-summary)

## API: run events say what an answer is based on

**For:** developers · **Available:** on by default

Clients can now show what an answer is based on without guessing it from tool calls.

- `run/ended` has `answerBasis`, a list of `{ kind, label? }`. Stored chat messages carry it too.
- `kind` is one of `project`, `web`, `ifinder`, `iassistant`, `documents`, `integration`, `email`,
  `file`, `audio` or `model`.
- Each project in `knowledge/scope` has `contributed`: whether the answer used it.
- The chat's own project knowledge now reports `project` in `knowledgeSources` instead of
  `sources`. `sources` keeps its admin-configured meaning.

**Learn more:** [Answer Sources](../../answer-sources.md)
