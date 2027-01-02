# Features — Unreleased

## Test a Workflow While You Build It

**For:** admins · users · **Available:** with **Admin → Features → Workflows** switched on

Workflows now have a **Test** button, as apps do. Open a workflow in **Admin → Workflows → Edit the steps**, or one of your own under **Agents & workflows**, and select **Test**. The steps run as they stand, before you save.

- Each step shows what it read and what it returned, while the test runs.
- The test is a real run. It asks you before an **Action** step changes something in a connected system.
- The page of each of your own runs shows the same values. Administrators do not see the values of other people's runs.

![The test panel beside the steps of a workflow, with the input and output of each step](../../assets/screenshots/releases/workflow-test-panel.png)

**Learn more:** [Test a workflow before you save it](../../workflows.md#test-a-workflow-before-you-save-it)

## Workflows: start from a form and ask about the result in a chat

**For:** users · admins · **Available:** preview, off by default

You can now fill in the form of a workflow and get its result in a chat. There you go on chatting and ask about the run, for example why a step was skipped or which documents were searched.

- On the **Workflows** page, choose below the form whether the workflow starts in a chat or on its own page.
- In a chat, type `@` and pick a workflow. If it needs more than a text, its form opens.
- **Admins** can let an app open with the form of a workflow, under **Start chats with a form**.

Only the person who started a run can ask about its details.

**Turn it on:** **Admin → Features → Workflows**.

![The start form of a workflow, with the choice to start it in a chat or on a run page](../../assets/screenshots/releases/workflow-start-in-chat.png)

**Learn more:** [Start a workflow in a chat](../../workflows.md#start-a-workflow-in-a-chat)

## Admin: See Which Workflow Runs Wait for an Answer

**For:** admins · **Available:** with **Admin → Features → Workflows** switched on

**Admin → Runs** has a new tab, **Waiting for an answer**. It lists every workflow run that waits for a person, the oldest first.

- Each row names the workflow, the step, who can answer and since when the run waits. The question itself is not in the list.
- You can answer for a group, and for a run that belongs to no person. Select **Answer…**.
- Any other question only the person who started the run can answer. You can stop such a run here.

People find their own questions, and those of their groups, in **Notifications**.

![Admin → Runs with the tab Waiting for an answer: two workflow runs, who can answer them and since when they wait](../../assets/screenshots/releases/admin-runs-waiting.png)

**Learn more:** [Runs that wait for an answer](../../workflows.md#runs-that-wait-for-an-answer)

## Chat: save an answer as a file for support

**For:** users · admins · **Available:** off by default

When an answer goes wrong, you can now save how it was made as one file and give it to support. The file shows the steps, tools, times, token counts and errors. iHub sends nothing by itself.

- **Admins** can do this at once: they select **Save case file** in **Admin → Runs** or **Admin → Feedback**. Their file never holds a text of the chat, and the download is in the audit log.
- **Users** can do this after an admin switches on **Admin → Features → Case Files**. They select **More actions → Save for support** below their own answer. They can include the texts. iHub then replaces e-mail addresses, phone and account numbers, links and keys, and shows the whole file first.

iHub does not find names of other people. Read a file with texts before you give it to anyone.

![The dialog with the choice between a file with and without texts, and the preview of the file](../../assets/screenshots/releases/case-file-dialog.png)

**Learn more:** [Case Files](../../case-files.md)

## Governance: read a chat with a reason

**For:** admins · **Available:** on by default, for members of the Governance group

When somebody reports a wrong answer or a misuse, you can now open the chats of this person in iHub. You
select the person and give a reason in **Admin → Governance**.

- Chats are read-only: messages, sources and files.
- An access ends after 1, 7 or 30 days. You can limit it to a period of chats.
- The audit log records the person, the reason and each chat you open.
- All members see the open accesses and can end them.
- Members who also publish agents see why a lesson check of a provided agent found a run better or worse.
- iHub does not tell the person. Agree on the rules with your works council first.

![A chat of another person, opened with a reason](../../assets/screenshots/releases/governance-chat.png)

**Learn more:** [Read the chats of a person](../../governance.md#read-the-chats-of-a-person)

## Export your own chats

**For:** users · admins · **Available:** off by default

You can now save all your chats with their files, for example before you leave a project. Open **Your
chats** and select **Export chats**. You get ZIP files with each chat as a text to read and as JSON.

- An admin or a member of Governance first switches on **People can export their own chats** in
  **Admin → Governance**.
- An export holds only your own chats. Chats of apps that do not allow exports are left out.
- The files have no password. iHub deletes them from the server after 24 hours.
- The audit log records each export. Nobody else can download it.

![The export of the own chats, with a finished export](../../assets/screenshots/releases/own-chat-export.png)

**Learn more:** [Let people export their own chats](../../chat-export.md#let-people-export-their-own-chats)

## Governance: export chats

**For:** admins · **Available:** on by default, for members of the Governance group

You can now save the chats of everybody, or of one person, as encrypted ZIP files. This helps when
somebody asks for their data, or when you need an archive. You find it in **Admin → Governance**.

- Each chat comes as a text to read and as JSON, with its files, sources and ratings.
- The export runs on the server and continues after a restart. You get a notification when it ends.
- iHub shows the password once and deletes the files after 24 hours.
- The audit log records each export. The other members hear about an export of all chats.
- Temporary chats are included. The note in a temporary chat now says so.

![The export card on the Governance page, with a finished export](../../assets/screenshots/releases/chat-export.png)

**Learn more:** [Export chats](../../chat-export.md)

## Admin: choose what goes into a backup

**For:** admins · **Available:** on by default

You now decide which parts of iHub a backup holds. Select configuration, user accounts, keys, usage and logs, or chats and files in **Admin → Backup & Restore**. You can, for example, move only the configuration from a test system to production.

- A restore replaces only the parts in the file. Your users and chats stay when you restore a configuration.
- Chats and files are not selected at first. Only members of the Governance group can include them.
- The audit log records which parts a backup held.

![The parts of a backup with their descriptions; chats and files are locked](../../assets/screenshots/releases/backup-sections.png)

**Learn more:** [Backup & Restore](../../admin-ui.md#backup--restore)

## Navigation: a shorter sidebar

**For:** users · **Available:** on by default

The sidebar has fewer entries, so your apps and recent chats are easier to reach.

- **All**, beside **Apps**, opens the full list of apps. It replaces **Browse all apps** and
  **All apps**.
- **All**, beside **Recents**, opens your full chat history. Both links stay when you fold the
  section.
- **More links** holds the pages your administrator added, such as FAQ and Documentation, when there
  are three or more.

![The sidebar with the All links beside Apps and Recents, and More links](../../assets/screenshots/releases/sidebar-short.png)

**Learn more:** [The sidebar](../../user-guide.md#the-sidebar)

## Presentations: slides that look designed, not like a draft

**For:** users · **Available:** on by default, in apps with the `pptx` skill

Generated presentations now look more like decks people design by hand.

- One slide can combine several forms: figures on top, a chart beside cards, and the decision in a
  banner at the foot.
- Boxes, arrows, tables and charts use the colours of your template. A chart can highlight the one
  bar that matters.
- Each slide states its point in the title, and its boxes are sized to fit their text.
- On some company masters, slide titles did not appear. Every slide now shows its title.

**Learn more:** [Document templates → PowerPoint](../../document-templates.md#powerpoint)

## The Assistant Checks How Its Slides Look

**For:** users · admins · **Available:** with a PDF conversion service and a model that reads images

The assistant can now look at a presentation it made and correct it before you get it. It finds text
that is cut off, crowded slides and empty areas, changes these slides and looks again.

A presentation takes a little longer this way, and uses more tokens of the model.

**Admins:** install **PDF conversion** under **Admin → Integrations → Catalog**. Without it,
presentations are made as before.

**Learn more:** [PDF preview](../../pdf-preview.md)

## Look Through and Present Generated Presentations in the Browser

**For:** users · **Available:** on by default, in apps with the `pptx` skill

A presentation the assistant makes now opens in the file pane as slides, in the look of your template: its colours, fonts, background, logo and layouts. Select **Present** to show it on the whole screen and step through it with the arrow keys; **Speaker notes** shows the notes under each slide. Download the PowerPoint file as before to edit it or send it on.

**Learn more:** [Artifacts → iHub Slides](../../artifacts.md#ihub-slides)

## Web Slides: Presentations Without a PowerPoint File (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Agent Skills** switched on, in apps with the `web-slides` skill

The assistant can now make a presentation that lives in the browser, in the look of your company template.

- Present it on the whole screen. The parts of a slide can appear one after another.
- Ask for a change, and the assistant changes that slide only.
- Share it with a link, or download it as a web page that also works offline.
- **Download as PowerPoint** still gives you a file to edit. Steps and transitions are left out there.

The PowerPoint skills stay as they are. Administrators add the new skill to an app under **Admin → Apps → Skills**.

![A web presentation in the file pane, with the Present button](../../assets/screenshots/releases/web-slides.png)

**Learn more:** [Artifacts → Web slides](../../artifacts.md#web-slides)

## Chat: Word files and presentations open with their layout

**For:** admins · **Available:** off by default; connect a conversion service to switch it on

Users can now read Word files and presentations in a chat as they look in Office, with pages, tables
and pictures. Before, iHub showed only the text of an uploaded file.

![A Word report next to the chat, with its heading, table and list](../../assets/screenshots/releases/chat-word-file-as-pdf.png)

The access service of iFinder 6.10 or later turns the files into PDF. Another service with the same
endpoint works too, for example one that runs LibreOffice. Install **PDF conversion** under
**Admin → Integrations → Catalog** and enter the address of the service. Your files go only to that
service, without their name.

**Learn more:** [PDF Preview of Office Files](../../pdf-preview.md)

## Presentations Use All the Layouts of Your Slide Template

**For:** admins · **Available:** on by default, with a PowerPoint template

The assistant can now build a slide on any layout of your PowerPoint template, such as **Agenda**, **Quote** or **Picture right**, not only on the six standard slide types. It knows each layout's fields and sees the sample slides in your file as examples. In **Admin → Customization → Document templates**, open **Layouts the model can choose** to say what a layout is for, or to hide one.

**Learn more:** [Document templates → PowerPoint](../../document-templates.md#powerpoint)

## Notifications: one bell for what waits, runs and happened

**For:** users · admins · **Available:** on by default

A bell in the sidebar tells you what waits for you, what runs for you, and what happened while you
were elsewhere.

- The number counts what waits: an approval, a question, a run that stopped, or a workflow that asks your group.
- A dot means news: tasks and workflows that ended, chats that answered, shares and project changes.
- The **Notifications** page has it all in one list. Stop a run there, or answer a question for your group.
- Mark news as read, remove it, or mute a task, chat or project.

**Admin → Announcements** sends news or maintenance notices to everyone or some groups. iFinder's announcements can show too.

![The Notifications page: a running task, two scheduled tasks and what happened](../../assets/screenshots/releases/notifications-page.png)

**Learn more:** [Notifications](../../notifications.md)

## Diagrams, Shapes and Icons in Generated Presentations

**For:** users · **Available:** on by default, in apps with the `pptx` skill

Presentations the assistant creates are no longer limited to text, cards and charts. A slide can now
show a 2 × 2 matrix, a timeline, a funnel, an agenda or a quote, icons on cards and steps, and freely
placed shapes with lines and arrows, such as a hub with spokes or an architecture.

Everything stays an editable PowerPoint shape in your template's colours. Before you get the deck,
the assistant also checks it for unfinished text, repeated titles and long runs of bullet slides.

![Generated slides with icons on cards, a matrix, a timeline and shapes with arrows](../../assets/screenshots/releases/pptx-diagrams-shapes-icons.png)

**Learn more:** [Document Templates → PowerPoint](../../document-templates.md#powerpoint)

## Translate whole PowerPoint, Word and Excel files and check them (Preview)

**For:** admins · users · **Available:** with **Admin → Features → Document translation** and **Agent Skills** switched on

Upload a PowerPoint, Word or Excel file and get it back in another language. The design stays: layout, pictures, charts, tables, links and notes.

![Checking a translated slide: original, translation and the number that differs](../../assets/screenshots/releases/document-translation-check.png)

- **In the new app Translate documents:** pick a language, download the file, and check and correct single texts. The app is not published until you publish it.
- **With pictures:** connect a service that converts files to PDF, and the check shows each slide or page before and after. Excel sheets are shown as tables, without a service.
- **In a chat, an agent or a workflow:** write "Translate this into German" with the file.

- The texts go only to the models you configured, not to a translation service.
- iHub checks numbers, lost formatting and texts that no longer fit. The answer names the slides or sections that need a look.
- In Excel, a word is the same in cells, lists and formulas, so sums keep working. Compare the results before you use the numbers.
- Stop a translation and ask again later: it goes on where it stopped.
- Agents and scheduled tasks can translate files too. Agents and personal apps now take PowerPoint and Excel files.
- PDF files are possible too, for reading: switch on **Admin → Features → Document translation: PDF files**. The result looks similar, not the same. Upload the fonts of your company under **Admin → Document templates** to keep them.
- In a workflow, tick the skill under **Options → Skills it works with** of an **Agent step**. The run hands the file back as a download.

Add the skill `translate-document` to the apps that should offer it. A person has to read a translation before it is used.

**Learn more:** [Document Translation](../../document-translation.md)

## Test Presentations Built From Scripts

**For:** admins · **Available:** off by default (Preview)

To compare a freer way of building decks, switch on **Admin → Features → Presentations from
scripts** (`pptxScripts`) and add the `pptx-script` skill to a test app. The model then writes a
PptxGenJS script that places every shape itself, in your template's colours and fonts.

The script can use ready-made cards, steps, figures, charts and banners. iHub draws lines where the
script means them, and reports lines across text, unreadable text and empty areas.

The script runs on the iHub server in its own process, without file writes or network. This is no
full sandbox: use it only with models and users you trust.

For decks in the company design, the model moves the slides onto your template: the first slide
becomes the template's cover, and the others fill the room between its frame, logo and footer.

**Learn more:** [Document Templates → Presentations from scripts](../../document-templates.md#presentations-from-scripts-preview)

## Print Your Company's PDF Template Under Every PDF Page

**For:** admins · **Available:** on by default; upload a PDF template to use it

A document template can hold a **PDF template** again: a PDF with one page, such as your logo,
colour bands and footer lines. iHub prints it under every page of the PDFs it creates, the cover
page too, and PDFs take its page size. Upload it in **Admin → Customization → Document templates →
PDF template**, then set the PDF margins so that the text stays clear of it.

A first-page letterhead and a following-pages letterhead are not coming back: the PDF template is the
same on every page.

**Learn more:** [Document templates → PDF](../../document-templates.md#pdf)

## See which model wrote each answer

**For:** users · **Available:** on by default

Open **About this answer** under an answer to see the name of the model that wrote it. You see it
on every answer, also after you reopen a chat. When automatic model routing picks the model for you
later, this is where you see its choice. Answers written before this update show no model.

**Learn more:** [Answer Sources](../../answer-sources.md)

## See how sensitive chats are before automatic model routing

**For:** admins · **Available:** off by default; switch it on under **Admin → Models → Routing**

Automatic model routing will send each chat turn only to models you cleared for how sensitive it
is. Its first part, **observe mode**, counts how many turns contain bank details, tax ids, secrets
or your own words, and whether a cleared model exists for them. It changes nothing: chats keep
their models.

- Clear a model with `dataHandling.maxSensitivity` in its configuration.
- The counts are in the telemetry metric `ihub.routing.decisions`, without text or names.

Switch it on under **Admin → Models → Routing** (mode **Observe**).

**Learn more:** [Automatic Model Routing](../../model-routing.md)

## Let iHub pick a cleared model for each message

**For:** admins · **Available:** off by default; switch it on under **Admin → Models → Routing**

Your users can choose **Automatic** (Automatisch) in the model picker. iHub then runs each message
on a model you cleared for how sensitive the chat is. A chat never goes down a level, and a message
with no cleared model is refused instead of sent elsewhere.

- **About this answer** names the model and says that Automatic picked it and why.
- A chat above the lowest level shows a lock with the level's name in its header.
- Chat titles and summaries also go only to cleared models.

Switch it on under **Admin → Models → Routing** (mode **Route**), or for one app in `appModes`.

**Learn more:** [Automatic Model Routing](../../model-routing.md)

## Another model answers when one is busy or down

**For:** admins · **Available:** on for **Automatic**; for a model picked by hand, once you list
the models that may take over

When a model is overloaded, rate limited or cannot be reached, your users no longer only see an
error. The failed answer offers **Answer with …** another model, and one click sends the message
again. Set the mode to `auto`, and iHub switches on its own and says so in **About this answer**.

- Only models cleared for the same level take over, and an internal model never fails over to an
  external one.
- A model is offered only when the user's usage limit and the guardrails for it let the message
  through.
- Users can tick **Every time in this chat**, and later failovers in that chat happen on their own.
- Scheduled runs switch without asking, because nobody is there to answer.
- Models that keep failing are skipped for a minute.

**Automatic** switches among the models it may pick, with no list. For a model picked by hand,
list the models that may take over on each model (`failover.models`). Set the mode in
`contents/config/modelRouting.json` (`failover.mode`); `off` there, or for an app in
`failover.appModes`, turns failover off.

**Learn more:** [Automatic Model Routing](../../model-routing.md#when-a-model-is-busy-or-down)

## Automatic picks the right model for code, contracts and other kinds of requests

**For:** admins · **Available:** off until you add routes

You can now tell **Automatic** which models suit which kind of request. A route has a name, a
description, examples, optional patterns and a list of models. A message that matches a pattern
goes to the route's first cleared model. Optionally, a small local model, the judge, picks the route
when no pattern matches.

- Routes only choose among the models cleared for the chat's level.
- **About this answer** names the route, for example "Programming".
- A chat stays on its model unless a route moves it.

Add routes under **Admin → Models → Routing**, in **Kinds of request**.

**Learn more:** [Automatic Model Routing](../../model-routing.md#routes-the-right-model-for-the-kind-of-request)

## Set up automatic model choice on its own admin page

**For:** admins · **Available:** under **Admin → Models → Routing**

You no longer edit a file to set up **Automatic**. The new **Routing** tab shows which models
Automatic may pick at each level, and warns about a level with no model or a route that names an
unknown model.

- Switch between **Off**, **Observe** and **Route**.
- Add kinds of request with their examples, patterns and models, and set up the judge and failover.
- **Try a message** shows the level, the route and the model Automatic would pick, before you save.

You still clear a model for a level in its configuration (`dataHandling.maxSensitivity`).

**Learn more:** [Set up routing in the admin UI](../../model-routing.md#set-up-routing-in-the-admin-ui)

## Check models picked by hand against how sensitive the chat is

**For:** admins · **Available:** off by default; choose **Enforce** under **Admin → Models → Routing**

In enforce mode, a model your users pick by hand must be cleared for the chat's level, as with
**Automatic**. If it is not, nothing is sent, and the chat shows why and what the user can do:

- answer with an approved model, in one click;
- mask the values that raised the level and send the message again;
- **Send anyway**, for members of the groups you name, with a reason if you ask for one;
- **The classification is wrong**, for soft rules such as the shipped `many-emails` rule. It stays
  set aside for the rest of the chat.

Instead of blocking, a cleared model can answer, or users can confirm up to a level you choose.
Each send-anyway is stored with the message and in the audit log. Calls to the OpenAI-compatible API
are checked too: a model that is not cleared returns `403` (`model_not_cleared`) with the models
the caller may use instead. Workflow steps and apps that MCP or A2A clients call fail instead of
sending to a model that is not cleared.

**Learn more:** [Check models picked by hand](../../model-routing.md#check-models-picked-by-hand-enforce)

## Let Users Ask for a Model to Be Approved for a Chat

**For:** admins · **Available:** on in enforce mode; switch it off under **Admin → Models → Routing**

When enforce mode blocks a model, the user can ask an administrator to approve it for that chat,
with a reason. The request carries a copy of the chat and the text of its files, and marks what was
found, such as an IBAN. You can download the original of each attached file. You find it under
**Admin → Models → Approval requests**.

- **Approve for this chat** lets the chat use the model for 7 days. The user sends again.
- **Reject** with a reason from a list, and a note if you like.

When notifications are on, the user is told about the decision in the bell.

Business experts can review too: add reviewer groups and choose which requests each sees, by
level, app or the user's group. Reviewers get no other admin rights, and the bell tells them when
a new request comes in.

Someone else decides your own requests. Every view and decision is in the audit log. The
copy is deleted 30 days after the decision, or sooner when the user withdraws or deletes the chat.

**Learn more:** [Approval requests](../../model-routing.md#approval-requests)

## Let a Review Model Decide Which Tool Calls Need a Person

**For:** admins · **Available:** off by default; switch it on and choose a model

People who approve every tool call stop reading the cards. With **Review before asking**, a model
you choose looks at a call first. If the call is plainly what the person asked for, it runs without
an approval card. Otherwise the card appears as before.

- **Always ask** rules, hooks that ask, new or changed actions and runs nobody started still ask a
  person every time.
- If the review fails or takes too long, the card appears.
- In the chat, the call says **approved by the automatic review**. Every decision is in the audit log.

Switch it on in **Admin → Security → Tool approval** (`toolApproval.review`).

**Learn more:** [Tool Approval → Review before asking](../../tool-approval.md#review-before-asking)

## See What Fills a Chat's Context and How Many Tokens It Used

**For:** users · **Available:** on by default

Select the ring to the right of **Incognito mode** to see how many tokens the chat has used so far. Its sub-agents have
their own line, so you see how much of the total is theirs.

- The ring fills with the model's context window. Its panel lists what is in there: instructions,
  tools, the conversation and tool results, and what is still free.
- Each finished sub-agent shows its tokens in its row.
- **AI-generated** under an answer shows the total of the chat.
- For agents and workflows you also see how many tools were called. Look at a plan and its steps, the
  agent's list of chats, **Workflow runs** and the page of a run.

The ring replaces the token counter above the chat input.

![The panel of the ring with the tokens of the chat and its sub-agents](../../assets/screenshots/releases/chat-token-usage.png)

![A finished plan with the tokens and tool calls of each step](../../assets/screenshots/releases/agents-plan-usage.png)

**Learn more:** [User Guide → The chat input](../../user-guide.md#the-chat-input)

## Decide for Many Tools at Once, and Ask Your Own Policy Service

**For:** admins · **Available:** on by default; nothing changes until you add a rule or hook

In **Admin → Security → Tool approval → Rules and hooks** you can now name tools by pattern.

- **Never run**, **Always ask** and **Run without asking**, for example `mcp:*:delete_*` for every delete tool on every MCP server. Never run wins.
- A tester shows which rule matches a tool.
- Hooks send a matching call to your policy service. Before the call it answers allow, deny or ask. After the call it can replace the result, for example to remove personal data. A sign-in request from one of your integrations is never sent to a hook. A hook needs an https address, unless the service runs on the same machine.
- Every refusal is written to the audit log.

![Rules and hooks with the tester](../../assets/screenshots/releases/tool-rules-and-hooks.png)

**Learn more:** [Tool Approval → Rules by pattern](../../tool-approval.md#rules-by-pattern)

## Keep Stored Files in S3, Encrypted

**For:** operators · **Available:** when you configure it

iHub can now keep uploaded files, extracted text, artifacts and answer evidence in an S3 bucket
instead of on local disk. Any S3-compatible service works, such as AWS S3, MinIO or Ceph. Set
`storage.blobs.provider` to `s3` in `platform.json` and restart.

- With `storage.encryption.enabled`, every stored file is encrypted before it is written, on local
  disk and in the bucket, with the installation's master key.
- `npm run storage:check` checks the settings before a restart and names what is wrong.
- `npm run storage:copy-blobs` copies the files already on disk into the bucket.
- `npm run storage:encrypt` encrypts files that were stored before encryption was on.

**Learn more:** [Stored Files: S3 and Encryption](../../stored-files.md)

## Ask a Group to Approve a Workflow Step (Preview)

**For:** admins · users · **Available:** with **Admin → Features → Workflows** switched on

A workflow can now ask a group, not only the person who started it.

- In an **Ask a person** step, tick the groups under **Who answers**, such as Legal.
- Members of those groups see the question on their **Notifications** page under **Waiting for your group**, with the workflow's name, and answer it there.
- One answer from any member continues the run. The run's page names the groups that answer.

**Learn more:** [Workflow steps → Ask a person](../../workflow-steps.md#ask-a-person)

## See What Uses a Workflow or Skill Before You Delete It

**For:** admins · **Available:** on by default

Deleting a workflow or a skill now tells you what loses it.

- The dialog lists the apps that offer it, the agents that use it and the groups that grant it by name.
- For a workflow, it also says that its schedules and webhooks stop.
- Nothing is blocked: you are warned and decide.

**Learn more:** [Workflows](../../workflows.md#workflows)

## Read and Change a Tool Call's Arguments Before You Approve It

**For:** users · **Available:** on by default, wherever the chat asks you to approve a tool call

The approval card now lists what the assistant wants to send in plain words, one row per value,
instead of JSON. Select **Edit** to change a value before it is sent, such as the title or the
labels of a GitHub issue. Then select **Approve with my changes**. The tool runs with your values,
and the assistant continues from there.

- Text, numbers, yes/no values and lists can be changed. Nested values are shown but stay as they
  are.
- **Show the exact arguments (JSON)** still shows exactly what the tool gets.

**Learn more:** [Tool approval → In the chat](../../tool-approval.md#in-the-chat)

## Switch Off Interactive Views for One Integration

**For:** admins · **Available:** under **Admin → Integrations**, on each MCP server

You can now decide per integration whether its interactive views (MCP Apps) show in the chat.
Edit the integration and clear **Show the server's interactive views in the chat**. The server is
then told that the chat shows text only, and its tools answer in text. Before, only the generic
**MCP server** integration had this setting.

**Learn more:** [MCP integration → Enabling and disabling](../../mcp-integration.md#enabling-and-disabling)

## Content Guardrails Check What Goes to a Model and What Comes Back

**For:** admins · **Available:** new installations block secrets; an update adds the shipped guardrails switched off

You can now stop content from reaching a model or an answer, or only watch for it.

- A guardrail looks for patterns such as IBANs or e-mail addresses, words of a list, your own pattern, or the secrets of this installation.
- It observes, warns or blocks, on the message, the answer or both, for the whole platform or for some apps, models or groups.
- Every model call passes the guardrails: chats, workflows, agents, scheduled tasks and the API.
- Manage them under **Admin → Platform → Guardrails**: start from a template, try a sample, see the hits of the last 7 days before you switch to warn or block.
- In a chat, a guardrail that warns or blocks shows a dialog: it names the guardrail and what it found, and keeps your text so you can edit it. Where you allow it, people can **Send anyway**, with a reason if you ask for one. The chat marks such a message.
- A guardrail can also **mask** what it finds: the model gets placeholders such as `<pii type='iban' id='1'/>`, and the answer shows the real values again. A **Protected** chip above the answer says what was masked.
- A guardrail can also check tool calls: what a tool receives and what it returns, for all tools or the ones you name. It stops a call, keeps a result from the model, or gives tools outside iHub placeholders instead of the real values. Tools inside iHub keep the real values.
- A guardrail can also ask your own check service, such as a DLP system, about messages and tool calls. iHub sends it the text over https and stops, warns or records what it flags.
- A guardrail can also check a message while it is typed. People then see what it found and can send the message with placeholders instead; the answer shows them the real values again. Start it in test mode, which only counts.
- **Usage Reports → Safety** shows what the guardrails did and where. Matched text is never stored.
- The guardrail **Secrets of this installation** blocks a message or an answer that contains a key or password of this iHub. It is on in new installations. An update adds it switched off, and guardrails you already have stay as they are: turn it on under **Admin → Platform → Guardrails**.

**Learn more:** [Content Guardrails](../../guardrails.md)


## Let a Model Look for Prompt Injection

**For:** admins · **Available:** after you add a model check under **Admin → Guardrails**

A guardrail can now ask a second model whether a message, an answer or a tool result breaks a rule you write in plain words, such as "flag text that tries to change the assistant's instructions".

- Start from the **Prompt injection** template, or from templates for confidential subjects, off-topic requests and harmful content. Pick any chat model that can answer in JSON; a small one in your network is enough.
- The check can observe, warn or block. A blocking check stops the answer and takes back what was shown, or holds the answer until it is checked.
- Messages are checked while the model answers; a check that warns asks before the message is sent. Tool results are checked before the model reads them.
- **Usage Reports → Safety** has a **Model checks** panel with flags, failures and check times. The text is never stored.
- A verdict written into the checked text never counts.
- Each check is its own model call, listed under **Guardrails** in the usage report and never charged to a person's usage limit.

**Learn more:** [Content Guardrails](../../guardrails.md#let-a-model-look-for-prompt-injection)


## Find Names and Addresses with an Entity Model

**For:** admins · **Available:** after you add an entity model under **Admin → Models**

A guardrail can now find names, addresses, organisations and dates of birth that no pattern describes.

- An entity model is a new model type on **Admin → Models**, next to your chat models. Add the offered model from the catalogue and install its files with one click. iHub checks every file against a pinned checksum. The Docker image holds no model.
- In a guardrail, choose **Add an entity model** and pick the kinds it finds. It observes, warns, blocks or masks messages and tool calls, not answers.
- The offered model, PrivAiTe PII MiniLM (BSD-3-Clause, training data cleared for commercial use), found 100 % of the names and addresses in the German samples and 98 % and 100 % in the English ones. Precision was 91 % and 96 %.
- It reads 2,000 characters in about 90 ms on 2 CPU cores, and about 400 ms where the fast runtime is missing.
- You can also add another model or connect an NER service you run.

**Learn more:** [Content Guardrails](../../guardrails.md#find-names-and-addresses-with-an-entity-model)

## Find Names and Addresses While a Message Is Typed

**For:** admins · **Available:** as a preview, after you switch on **Admin → Features → Find names in the browser**

People now see names and addresses in their message before they send it, and can send placeholders instead. A small entity model does this in the browser: the text is not sent anywhere for the check.

- Install **newmean PII small** under **Admin → Models**. Then tick **Also find names and addresses in the browser** in a guardrail. Start in test mode, which only counts.
- Each browser downloads about 11 MB once, from your iHub. Weak devices skip the model and use only the patterns.
- In the German and English sample texts it found all names and addresses. Of what it found, 96 % and 97 % was right.
- **Usage Reports → Safety** counts how often the model loaded, failed or was skipped.

![The line "Looks like: 1 name and 1 address" under a message that is being typed](../../assets/screenshots/releases/guardrail-browser-names.png)

**Learn more:** [Names and addresses in the browser](../../guardrails.md#names-and-addresses-in-the-browser)


## Redact Personal Data in a Document Before You Share It (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Redaction** switched on

The new app **Redact a document** blacks out personal data in a copy of a PDF, Word or text file, or replaces it with labels such as `NAME_1`.

- iHub highlights the e-mail addresses, phone numbers, IBANs and names it finds. Admins can add an AI search with a model they choose; the page always tells you which model reads your file. You untick what should stay. Mark what was missed: the page tells you how often it appears, and you redact one place or all.
- In a PDF you see each page with the boxes that will be blacked out. Drag across a page to black out a signature or a stamp. Scanned pages are read with text recognition, and the review asks you to check them.
- In a Word file, pictures are listed too and become grey boxes unless you untick them. Tracked changes are accepted, and author names are removed.
- Before you can download the copy, iHub checks that none of the redacted values is left in it. A redacted PDF has pictures of its pages only, so no hidden text stays behind.
- Your file is stored encrypted, only you can open it, and it is deleted after 24 hours by default. Your administrator can change this time.

PDF, Word (`.docx`) and text files (`.txt`, `.md`, `.csv`) work.

![The review: the document with what was found highlighted, and the list of what will be redacted](../../assets/screenshots/releases/redaction-review.png)

**Learn more:** [Redact a Document](../../redaction.md)

## Measure a Guardrail Before It Warns or Blocks

**For:** admins · **Available:** under **Admin → Platform → Guardrails → Evaluation**

You can now test a guardrail on sample texts before it acts on real messages.

- Pick a set of sample texts, German or English, and the guardrails to measure.
- Write your own sample texts and mark what a guardrail should find, or upload them as a JSONL or CSV file.
- The result shows per kind how much was found, missed or found by mistake, as precision and recall.
- Select a number to read the texts behind it.
- The guardrail list and the switch to warn or block show the last result, and **Stale** after a change.
- Measure an entity model or an NER service you run yourself, for names and addresses. iHub ships none.
- Compare two evaluations to see whether a change helped, and see for a model which minimum confidence gives the best balance.

The shipped sample texts are made up, and your own are stored encrypted. Nothing of a real chat is used.

![Result of the guardrail Personal data on the German sample texts: per kind the expected, right, missed and invented passages, precision and recall](../../assets/screenshots/releases/guardrail-evaluation-result.png)

**Learn more:** [Evaluate a Guardrail](../../guardrails-evaluation.md)
## Let a Workflow Run by Itself, on a Schedule or When Another System Calls It (Preview)

**For:** admins · users · **Available:** with **Admin → Features → Workflows** switched on

A workflow can now start without anyone clicking **Run**.

- Under **When it runs** in the workflow editor, add a schedule, such as every weekday at 08:00, or a webhook that another system calls. A webhook's secret is shown once.
- A webhook call returns the run it started, and the same call sent twice starts one run. A Start input of the type **Structured data (JSON)** takes the whole call.
- Each run acts as the trigger's owner, with their rights, and shows in their **Workflow runs**.
- Owners of personal workflows can do the same if a group grants **Personal workflows that run by themselves**.
- **Admin → Workflows → Runs by themselves** lists every trigger and pauses one.

![When it runs with a schedule and a webhook](../../assets/screenshots/releases/workflow-triggers.png)

**Learn more:** [Workflows → When a workflow runs by itself](../../workflows.md#when-a-workflow-runs-by-itself) · [Start a workflow from another system](../../workflow-webhooks.md)

## Your Workflow Runs, with What Needs You on Top (Preview)

**For:** users · **Available:** with **Admin → Features → Workflows** switched on

**Workflow runs** shows first what waits for you, then your runs by day.

- A run that waits for your answer is on top, with **Open the question**.
- Your other runs are grouped by day. Each row names the workflow and the value you started it with, such as the tenant or the topic.
- Select a row to open the run. Its menu downloads the result, archives the run or deletes it.

![Workflow runs with a run that waits for an answer on top](../../assets/screenshots/releases/workflow-my-runs.png)

**Learn more:** [Workflows → Finding your runs](../../workflows.md#finding-your-runs)

## See How Each Workflow Is Doing, and Find the Runs That Failed (Preview)

**For:** admins · **Available:** with **Admin → Features → Workflows** switched on

You can now tell at a glance which workflows work and which ones fail.

- **Admin → Workflows** shows for each workflow its runs in the last 30 days, how many failed, the median time and what went wrong last.
- Select the number of runs to open **Observability → Runs** with only that workflow's runs. Workflow runs are listed there with the kind **Workflow**.
- **Only runs that failed or are stuck** narrows the list. The details of a failed run say what went wrong in plain words.

![The Last 30 days column on Admin → Workflows](../../assets/screenshots/releases/workflow-run-health.png)

**Learn more:** [Background Runs → The Runs page](../../background-runs.md#the-runs-page)

## Workflows Take Files from Projects and iFinder, and Work Through a Search (Preview)

**For:** users · **Available:** with **Admin → Features → Workflows** switched on

A workflow now takes its documents from where they are, as a chat does.

- **Add files** in the start dialog uploads from your device or takes files from a connected storage, a project or iFinder.
- From a project, take the whole project or some of its documents.
- A workflow can ask for an **iFinder search** instead of documents. Its **Find documents** step then goes through every document of that search, up to the step's **At most this many documents**, with your rights.

![The start dialog with a picked search and two project documents](../../assets/screenshots/releases/workflow-file-sources.png)

**Learn more:** [Workflows → Finding and starting a workflow](../../workflows.md#finding-and-starting-a-workflow)

## Workflows Are Built from Ten Steps (Preview)

**For:** admins · **Available:** with **Admin → Features → Workflows** switched on

A workflow is now a list of steps instead of a graph of nodes. The shipped workflows are
rebuilt this way: the law consultation (upload and iFinder), **Corpus
analysis** (replaces the four **Corpus Completeness Analysis** workflows), **Research with review**,
the **Approval example**, **Knowledge Q&A**, **Document analysis**, **Autonomous research**,
the **Research assistant**, the **Topic deep dive**, the **Checked task** and the **Planned research**.

- The law consultation writes one table of demanded changes per statement, with paragraph and quote.
- The corpus analysis writes a checked summary and the key statements of each document, with quotes.
- The research with review lets you revise the plan, then asks after each topic whether to include it or research it further.
- The checked task and the planned research have a second model try to break the result, and revise it until it holds.
- The autonomous research researches three to five rounds on its own, one missing aspect per round.
- **Workflows** in the docs lists what replaces each legacy default workflow.
- An Agent step searches the web when you tick **Web search** in its tools.
- The law consultation and the corpus analysis say what was found and read, and how many quotes are not in their document.
- **Extract data** names the quotes it did not find and the documents it could not read, so a later step can leave them out.
- **Find documents** can read long documents: raise **Read at most this many characters** from 50,000 to up to 400,000.
- Work through hundreds of long documents: with **The whole text, one document at a time**, each text is loaded only when a **For each** or **Extract data** comes to it.
- Build your own in **Admin → Workflows → New workflow**: add steps to a list, set what each step
  uses from a list of earlier results, and nest steps in a **For each**, all by keyboard if you like.
- See at a glance what each step does and which steps run for **Yes** and for **No**, and add a step between two others with the plus.
- Pick a step's model, tools and action from lists; an action then shows one field for each input it takes.
- Insert earlier results into a text from a list, and build conditions and returned fields row by row. No IDs, braces or JSON.
- Let a **For each** repeat until a condition holds, limit a step's time, and search one fixed project or search profile.
- Or say it: **Build or change it in a conversation** opens an assistant beside the list that adds, changes or removes steps of every kind but **Write result**. When a test fails, **Fix it in the conversation** sends it the error.
- Admins switch between the **List** and a **Flow** of boxes and arrows; both edit the same steps.
- While your run works, its page shows under each step the searches, tools and connected systems it uses.

![The steps of a workflow with a line on what each does, and the steps for Yes and No under a Branch](../../assets/screenshots/releases/workflow-step-list.png)

**Learn more:** [Workflows → Building a workflow from steps](../../workflows.md#building-a-workflow-from-steps)

## Convert a Workflow on the Old Node Types into Steps (Preview)

**For:** admins · **Available:** with **Admin → Features → Workflows** switched on

You can now move a legacy workflow to steps without building it again from nothing.

- **Admin → Workflows → Convert to steps** opens a draft of the workflow in the step editor.
- A report above it lists each old node with what it became and what is left to do, such as a tool to name or a loop to rebuild.
- **Create** saves the draft as a new workflow, switched off. The legacy file stays as it is; it no longer starts.

![The draft of a converted workflow with its report](../../assets/screenshots/releases/workflow-convert.png)

**Learn more:** [Workflows → Converting a legacy workflow to steps](../../workflows.md#converting-a-legacy-workflow-to-steps)

## A Failed Workflow Run Says Where It Stopped and What to Do (Preview)

**For:** users and admins · **Available:** with **Admin → Features → Workflows** switched on

When a workflow run fails, you now see which step failed and why, in your language.

- **Resume from this step** goes on where the run stopped.
- **Run again with the same inputs** starts a new run, so you do not have to enter everything again.
- The technical message is still there, under **Message from the server**.
- When a workflow does not start, the start dialog says why in plain words.
- For admins, the run's details on **Observability → Runs** name the failed step, the error code and the request ID for the server log.

![A failed run that names its step](../../assets/screenshots/releases/workflow-run-failed.png)

**Learn more:** [Workflows → When a run failed](../../workflows.md#when-a-run-failed)

## A Finished Workflow Run Opens on Its Result (Preview)

**For:** users · **Available:** with **Admin → Features → Workflows** switched on

A finished workflow run now shows its result first, right under its name.

- Open it full screen, copy it with its formatting, download it as Word, PDF, HTML or Markdown, or ask about it in a chat.
- When items failed, the result says how many it leaves out, also in what you copy or download.
- The run's state shows once, and the steps fold to one line you can open.

**Learn more:** [Workflows → The result of a run](../../workflows.md#the-result-of-a-run)

## Workflow Pages Use One Word for One Thing (Preview)

**For:** users and admins · **Available:** with **Admin → Features → Workflows** switched on

A workflow run that left something out no longer looks like a complete one.

- **Partly done** is a new state, in amber. A run shows it when items of a **For each** failed or were over its limit. The result says how many of how many items are missing, and the progress bar is not full.
- A run is called **run** everywhere, and its parts are **steps**. "Execution" and "node" are gone, also under **Admin → Workflows**.
- **Waiting for an answer** has one name and one colour, on the page of the run, in its steps and in the lists.
- Your own workflows and the ones in **Admin → Workflows** use the same names for steps: **Ask the assistant** is now **Agent step**, and **For each result** is **For each**.

![A finished workflow run marked Partly done, with a note that the result leaves out two of four items](../../assets/screenshots/releases/workflow-partly-done.png)

**Learn more:** [Workflows → The result of a run](../../workflows.md#the-result-of-a-run)

## Admin → Workflows: See Whether Workflows Are Used (Preview)

**For:** admins and operators · **Available:** with **Admin → Features → Workflows** switched on

You can now see at a glance whether people use workflows and get to the end of them.

- Above the list, **Admin → Workflows** shows four numbers for the last 30 days: the workflows that ran, the people who ran one, the share of runs that finished, and how long runs waited for an answer. Tests from the editor do not count.
- With telemetry on, three new metrics count workflows saved (by chat, by hand or converted), runs started, and runs given up at a question. No name of a person or workflow is in them.
- The documentation says what good looks like three months after you switch workflows on.

![Four numbers above the workflow list: workflows that ran, people who ran one, runs that finished and the wait for an answer](../../assets/screenshots/releases/workflow-use.png)

**Learn more:** [Telemetry → Are workflows used?](../../telemetry.md#are-workflows-used)

## Navigation: agents and workflows on one page (Preview)

**For:** users · **Available:** with **Admin → Features → Agents** or **Workflows** switched on

Agents and workflows now share one entry in the sidebar, **Agents & workflows**, and one list. You no
longer need to know which of the two you are looking for.

- The list shows what is yours, what others shared with you and what your organization provides.
  **Agents** and **Workflows** above it show only one kind.
- Search the list, star what you use, and find what you used lately under **Recently used**.
- A workflow's card says what it needs. Select the card to start it.
- **Workflow runs** lists your runs. Each run has an address you can bookmark or share.

![The page with agents and workflows in one list](../../assets/screenshots/releases/agents-and-workflows.png)

**Learn more:** [Finding and starting a workflow](../../workflows.md#finding-and-starting-a-workflow)

## Answer a Workflow's Question in One Click (Preview)

**For:** users · **Available:** with **Admin → Features → Workflows** switched on

When a workflow run needs you, its page says **Your answer is needed**, and the run reads **Waiting for an answer** wherever it is listed.

- A choice answers in one click, with 5 seconds to undo it.
- Authors can mark a choice that cannot be undone, such as sending a mail; it asks you to confirm first.

**Learn more:** [Workflows → When a run needs your answer](../../workflows.md#when-a-run-needs-your-answer)

## Build and Share Workflows of Your Own (Preview)

**For:** users · **Available:** when an admin switches on **Admin → Features → Personal workflows**

You can now write down the steps of a task you repeat, such as "find the documents, summarise each
one, write a report", and run it whenever you need it.

- **Agents & workflows** lists your workflows and the ones shared with you.
- **New workflow**, or **+ → Workflow** in the sidebar, opens a conversation beside a list of steps. Say what the workflow should do, and the assistant builds the steps, also questions to you, approvals, branches, and actions of connected systems. Ask for changes, or change the steps yourself. A saved workflow opens with the same conversation, so you can change it later in a sentence. Each step is written in your own words; the steps pass their results down by themselves.
- **Share** gives people or groups **Can use** (run and copy) or **Can edit**. A workflow you shared stays for 30 days when your account is deleted, so that others can copy it.
- A workflow runs with the rights of the person who starts it.
- Type **@** in a chat to start one: the rest of your message is its input, and the report is the answer. Its first step also reads the chat above, so "Summarise this conversation" works as one step.
- A workflow can work through one of your projects: pick it in **Find documents**, or let **Start** ask for it.
- The assistant can search the web or use a connected system in a step, where your administrator allows it.
- A file the workflow writes comes with its answer in the chat, and stays with the chat and the run.
- Admins choose who may build and share them in **Admin → Groups**.

**Learn more:** [Personal workflows](../../personal-workflows.md)

## Approve Dynamically Registered MCP Clients

**For:** admins · **Available:** when you switch it on under **Admin → MCP gateway → Client identification**

You can now decide which MCP clients that register themselves may be used. Set **New registered
clients** to **Require approval**, and a new client waits until you approve it.

- Waiting clients are listed first on **Admin → OAuth → Clients**. Select **Approve** to let them
  in, or delete them.
- A user who connects a waiting client is asked to contact an administrator. No token is issued.
- **Approve automatically for these hosts** lets known software through: a client is approved
  when all its redirect URIs are HTTPS addresses on a listed host. It ships with `claude.ai`.
- The default stays **Approve automatically**, so nothing changes until you switch it.

**Learn more:** [MCP integration → Administrator approval](../../mcp-integration.md#administrator-approval)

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

## A Chat Can Come Back to You Later (Preview)

**For:** users · admins · **Available:** when an admin switches on **Admin → Features → Follow-ups in a chat**

Ask a chat to check something again later, and it does: "look again tomorrow at 9 whether the
ticket was closed" gets an answer in the same chat at 9, without you.

- A chip above the message field shows the follow-up. Open it to see the time and what iHub will
  do; **×** cancels it.
- iHub answers with the whole conversation. A line above the answer says which follow-up started it.
- When you write in the chat first, a follow-up that waits for your reply is cancelled.
- The later answer can send you a short notice, with a link to the chat.
- The **Notifications** page lists waiting follow-ups and the next runs of your scheduled tasks under **Scheduled**.
- **Unattended work** now also covers follow-ups: only users whose groups allow it get them, and
  only in a saved chat.
- Admins set the limits in `platform.json` under `followUps` and see the waiting follow-ups in
  `GET /api/admin/follow-ups`.

**Learn more:** [Follow-ups in a chat](../../scheduled-tasks.md#follow-ups-in-a-chat)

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

## Scheduled Tasks Read Websites, OneDrive Files and Whole Projects

**For:** users · **Available:** on by default, where scheduled tasks are switched on

A scheduled task can now read the same sources as a project, not only uploaded files. In the task,
go to **Sources** and select **Add source**: a file, a text, a web page, an iHub page, a document
from iFinder, OneDrive, Google Drive or Nextcloud, or a project.

- **Whole project:** every run works with the documents the project holds at that time.
- **Single documents:** pick only the ones the task needs.
- **Read again before every run** keeps a page or document up to date.

![Adding a whole project to a scheduled task](../../assets/screenshots/releases/scheduled-task-add-source.png)

**Learn more:** [Scheduled Tasks → Sources](../../scheduled-tasks.md#sources)

## Make a Skill Available in All Apps

**For:** admins · **Available:** with skills switched on

You can now add a skill to every app at once, instead of listing it in each app. Open the skill in
**Admin → Skills**, go to **Configuration** and check **Available in all apps**.

- Every app that has skills switched on offers the skill, also apps added later.
- Apps with skills switched off do not get it.
- The skill's group access still decides who can use it.

**Learn more:** [Skills → Admin](../../skills.md#admin)

## Chats Hand Parts of a Task to Sub-Agents (Preview)

**For:** users · **Available:** preview, off by default

For research that takes many searches, a chat can now hand parts of the task to sub-agents. Each
sub-agent works on its own and writes a report; the answer uses the reports. Your administrator
switches sub-agents on for an app.

- A sub-agent has the tools of the chat: web search, your projects and the connected systems. It asks
  you before it changes something there, unless your administrator lets that tool run without asking.
- A sub-agent gets up to 80,000 characters of a file with its task and can read on by itself.
- A line above the answer says what the sub-agents came to: **3 sub-agents · 2 done · 1 running**.
- Select it to see a row per sub-agent, with its steps. **Report** opens its report beside the chat.
- A sub-agent can ask you a question, on a card under the answer.
- **Stop answer and 2 sub-agents** stops them together. The switch **Sub-agents** in the **+** menu
  turns them off for one chat.

![A chat with two finished sub-agents and the report of one beside it](../../assets/screenshots/releases/chat-sub-agents.png)

**Learn more:** [User Guide → Sub-agents](../../user-guide.md#sub-agents)

## Sub-Agents: Decide Which Apps Use Them and What They May Cost (Preview)

**For:** admins · **Available:** preview, off by default

Switch on **Admin → Features → Sub-agents**. You then decide per app how much a chat may hand to sub-agents, and you set the limits.

- **Admin → Apps → an app → Knowledge and tools → Tools → Delegation to sub-agents**: **Off**,
  **Normal** or **Extensive**. Only **Chat** and **Web Chat** start at **Normal**.
- A model can lower the level for its chats, and a group can lower the limits for its members.
- With the shipped limits, the sub-agents of one answer have a budget of about 300,000 tokens
  at **Normal** and 2,000,000 at **Extensive**. The last step of a sub-agent can go over it.
- **Admin → Runs**, the audit log and four metrics show what sub-agents do. A sub-agent can also go
  on after the answer, when you allow it under **Admin → Platform → Limits & retention**.

**Learn more:** [Sub-agents](../../sub-agents.md)

## Waiting Messages Survive a Server Restart

**For:** users · **Available:** with **Admin → Features → Messages while iHub is working**

A message you send while iHub is still writing an answer is now kept when the server restarts.
Before, a waiting message was lost.

- After the restart, the answer goes on and reads your message at its next step. A message you
  sent with **Send after this answer** is sent when the answer ends.
- The waiting message stays in the chat, and you can still remove it with **×** until iHub reads
  it. If iHub reads it first, the removal says so.
- iHub reads each message once, even when another server takes over the answer.

**Learn more:** [User Guide](../../user-guide.md#chatting)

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

## Admin: One Page for All Running Work, with Pause Before an Upgrade

**Admin → Runs** (`/admin/runs`, under **Observability**) lists every run on the server: the runs
of scheduled tasks, and the answers of stored chats while `platform.runs.chatJobs` is on (the default). Before, an
administrator saw the runs of one scheduled task at a time and stopped or paused them only through
the API.

- Each row shows whom the run runs as, its chat or task, its kind, its state, when it started, how
  long it runs and its last sign of life; never what was written. Filters for kind, state, user ID
  and "needs attention" are kept in the address.
- **Show details** says in plain words which server process picked the run up, until when it is
  reserved for it, how often it was started, whom it runs as and its model.
- **Stop run…** stops anybody's run after a confirmation, and the stop is in the audit log.
- The **Unattended runs** card pauses the runs of scheduled tasks before an upgrade or during an
  incident, with a drain time for the runs that are running, and resumes them. Both ask first. The
  pause stays on after a restart, and the card shows it after a reload.
- Each page of the list is sorted newest first; filter it to find a run, as the newest run can be
  on a later page.
- The **Runs** button of a task under **Admin → Scheduled Tasks** now opens this page, filtered to
  the runs of all scheduled tasks of the task's owner, instead of a window with the task's run
  history. Skipped and missed runs of a task are no longer shown there.
- Workflow runs of the legacy engine keep their page, linked as **Workflow runs (old engine)**.

See [Background Runs](../../background-runs.md#the-runs-page).

## Answers Continue After a Server Restart

An answer that iHub is writing in a kept chat now continues when the server restarts or crashes in
the middle of it. Before, the answer ended with "The server stopped while this answer was being
written", and the person had to ask again.

- After the restart the chat shows one answer, the whole one, with the line *Continued at {time}
  after the server restarted while this answer was being written*, also after a reload. Nothing
  already written is shown twice.
- An action that may have changed something (sending a mail, writing a ticket) and was running at
  the crash is never repeated: the answer stops as **Needs attention** and asks the person.
- With several server processes on one host (`WORKERS`), another process continues an answer whose
  process stopped responding.
- An answer continues when the server is back within `platform.runs.resumeMaxAgeMinutes` (30
  minutes). Temporary and guest chats, messages with pictures or sound, the OpenAI-compatible API,
  MCP and A2A callers and legacy workflows are not continued.
- The answers that are being written are listed on **Admin → Runs** (kind **Chat answer**), and a
  user's on **Notifications**.
- A script that posts to the app chat route while an answer is still being written now waits for
  that answer to end and may get `409 CHAT_BUSY`; see "The App Chat POST Waits for a Running
  Answer" under Breaking Changes.
- On by default. To get the earlier behaviour back, set `"runs": { "chatJobs": false }` in
  `platform.json` and restart; a value already set there is kept. Supported settings, topology and
  the upgrade procedure: [Background Runs](../../background-runs.md).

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
- A filter group can leave its ticked values out: the **Exclude (is not)** button in the header of,
  for example, **File type** turns "only PDFs" into "no PDFs"; the heading then shows **not**, PDF
  is struck through, and the chip reads **File type: not PDF**. The **Folder** group can be
  excluded the same way: **Not in: SharePoint › Einkauf** shows everything outside that folder. A
  saved search keeps the choice.
- **+ Add filter** filters on a field the search profile does not show, such as **Region**, from
  iFinder's list of fields; up to five per search. A saved search keeps these filters too.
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
(`ihub.ifinder.browser.duration`), and the filters added with **+ Add filter** by kind
(`ihub.ifinder.browser.added_filters`). An admin sees whether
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

## iFinder: a document without a preview shows its text

**For:** users · **Available:** on by default

When iFinder cannot create a preview of a document or web page, you now see its text, with the
cited passages highlighted. Before, you saw only an error.

![The document preview with a line that explains the missing PDF, above the extracted text](../../assets/screenshots/releases/ifinder-preview-text.png)

- A line above the text says why there is no preview.
- Without a text either, you see the reason and only the actions that can work: **Try again**,
  **Open original** and **Download**.
- iHub waits longer for slow previews, such as those of web pages.

**Learn more:** [Documents without a PDF preview](../../iFinder-Integration.md#documents-without-a-pdf-preview)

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

## Projects: add large websites, with up to 1,000 items per project

**For:** users · admins · **Available:** on by default; admins raise the limits

When you add pages of a website to a project, the list now says how large the website is, such as
"100 of about 1,340 pages found". **Find more** goes on where the search stopped.

![The website search lists 100 of about 1,340 pages and offers Find more](../../assets/screenshots/releases/projects-large-website.png)

- **Stop** ends a search or the adding of pages, and keeps what is there.
- The limits stay as they were: 100 items per project and 200 pages per search. Raise them in
  **Admin → Projects → Project settings** (**Items per project**, **Pages per website search**),
  each up to 1,000.
- A project takes at most 200 documents from iFinder, whatever its item limit is.

**Learn more:** [Projects → Large websites](../../projects.md#large-websites)

## Projects: a German search finds word forms and compounds

**For:** users · **Available:** on by default

Answers from German project documents miss less. A search for **Steuer** now also finds
**Umsatzsteuer**, **Haus** finds **Häuser**, and **Buch** finds **Bücher** and **Kinderbuch**. Before,
iHub mostly found the word only as you wrote it.

- Passages with the word as written still come first.
- Look-alikes such as **Reis** and **Reise** are kept apart.
- Long web pages that iHub reads for your question are searched the same way.
- English documents are searched as before.

**Learn more:** [German word forms and compounds](../../projects.md#german-word-forms-and-compounds)

## Help for everyone who uses iHub, and a switch to turn it off

**For:** admins · **Available:** on by default

Everyone who uses iHub now finds **Help** in the account menu, not only administrators. Help shows
the user guide and the FAQ of this version. Pages written for administrators stay in
**Admin → Documentation**.

If you do not want Help, turn it off under **Admin → Features → Help** (`help`). The menu item
then disappears, and the Help page shows "not found".

**Learn more:** [UI configuration](../../ui.md#help)

## Admin: see how much file storage each user takes, and the total

**For:** admins · **Available:** on by default

You can now see how much space uploaded files take on the whole server and per user. The new
**Storage** tab under **Admin → Usage Reports** shows the total against the server limit, the number
of files and users, and every user with files, largest first, with their share and their own
limit. Before, you saw storage only one user at a time in the **Limits & quotas** list.

The admin start page shows the total and the three largest users in a new **Uploaded files** card.

**Learn more:** [Usage Reporting](../../usage-reporting.md#storage)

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
groups may use iFinder then get the app **Document search**. It opens iFinder's own search page, with
the results and the iAssistant, next to the iHub sidebar.

- iHub signs users in to iFinder. There is no second sign-in.
- A group that does not grant all apps also needs the app **Document search** (**Admin → Groups**).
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

## Telemetry: step-based workflows show in traces, metrics and alerts

**For:** operators · **Available:** when telemetry is on

You now see how workflows built from steps run, how long they take and where they fail. Until now
only workflows in the old format sent this. The metric names stay the same, so your dashboards keep
working:

- Each run has a trace with one span per step.
- `ihub.workflow.executions` and `ihub.workflow.duration` also say what started the run, such as a
  person, a schedule or a webhook (`ihub.workflow.started_by`).
- `ihub.hitl.wait.duration` measures how long a run waited for a person, also across a restart.
- The dashboard **Turns, tools and workflows** has three new panels, and the new alert rule
  `IHubWorkflowRunsFailing` fires when more than 20 % of runs fail.

Import the dashboard and the alert rules again to get them.

**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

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
- The attribute `mode` sets the colour scheme (`light`, `dark` or `auto`), so the element can match
  the page.
- The page and the iHub server must be on the same site. Only local and LDAP accounts can sign in
  inside the element.

**Set it up:** add the page's origin under **Admin → CORS**.
**Learn more:** [The `<ihub-app>` Element](../../ihub-app-element.md)

## Server: HTTPS with a PFX certificate file

**For:** operators · **Available:** off by default

iHub can now serve HTTPS straight from a PFX file (`.pfx` / `.p12`), the format Windows uses to
export certificates. You no longer need OpenSSL to convert it to PEM files first.

- Set `SSL_PFX` to the path of the file and, if it has one, `SSL_PFX_PASSPHRASE`.
- Existing PEM setups keep working. If you set both, iHub uses the PEM files and logs a warning.
- `SSL_CA` works with a PFX file too.

**Learn more:** [Running with SSL/HTTPS](../../ssl-https-setup.md#using-a-pfx--pkcs12-file-for-example-on-windows)

## Agents That Work on a Goal for You (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Agents** switched on and the group permission **Use agents**

People can now create agents of their own under **Agents & workflows** in the sidebar. An agent has a name, a
goal and instructions. Every chat with it starts from those and from what it remembers.

- An agent runs as the person who created it, with their rights and connections. Nobody else sees it unless they share it.
- **Share** on the agent's page gives people or groups **Can use**. They find it under **Shared with you** and chat with it as themselves, with their own chats and memory. Only the owner changes it. Admins choose who may share under **Admin → Groups** (**Share agents**). The same dialog hands the agent over to a new owner.
- In a chat with an agent, select the agent's name to open its page.
- When an answer uses one of your earlier chats with the agent, it links that chat. Switch off **Earlier chats** under **What it can use** to keep the agent from searching them.
- Its page shows what each chat ended with (**Done**, **Nothing to do**, **Blocked**, **Needs attention**), what is still open, and the chats that wait for you.
- Its **Memory** can be read and changed.
- For a task of several steps, the agent keeps a to-do list. The answer's activity shows it as a checklist of what is done, in progress and open.
- An agent can follow a fixed procedure: one of your workflows, at the version you chose. Every message starts the workflow.
- Under **What it can use**, an agent gets web search, files, projects, skills and connected systems, with only the actions you switch on. You search projects, skills, systems and models in a list, and the form shows only what you picked.
- Admins can provide agents to groups under **Admin → Agents** (permission **Publish agents**; the page itself needs admin access for now). People in those groups find them under **Provided for you**, run them as themselves, and may change the model or skills for their own chats if the admin allows it.
- You can schedule an agent: **Schedule this agent** on its **Scheduled** tab, or **An agent** under **Scheduled → New task**. Each run is a new chat of the agent that knows how the last run ended.
- An admin can let a provided agent run its scheduled tasks as its own identity, with groups and token limits of its own instead of the rights of a person. The admin names who may read its chats and answer its questions.
- Once a scheduled run of an agent has read content from outside, it asks you under **Needs you** before any step that sends something out or deletes something. Approving runs that step once, with exactly the values shown. The owner can let the agent act without asking; that stops counting when its tools change. Tasks without an agent work as before.
- An admin can add a **Webhook** to a scheduled task of such an agent. Another system then starts a run with a signed call; what it sends is data for the agent, never an instruction. Each call starts at most one run.
- **Hand over to an agent** in a chat's menu gives the chat to one of your agents. The agent gets a copy of the conversation and its files, reads them as information, and goes on with your task in a chat of its own. You can also type `@` and the agent's name in the message box.

The upgrade gives **Use agents** and **Share agents** to the groups **Admins**, **Users** and
**Authenticated**. Once you switch on **Admin → Features → Agents**, every signed-in person can
create and share agents. To start with a pilot group, take both permissions away from **Users** and
**Authenticated** under **Admin → Groups** first, and give them to the pilot group.

**Learn more:** [Agents](../../agents.md)

## Keep Track of Agents as an Administrator (Preview)

**For:** admins · **Available:** with **Admin → Features → Agents** switched on

You can now see every agent of your installation, which agent a run belongs to, and what an agent changed. **Needs attention** says which agents have a problem and who can solve it. You can pause one agent when it does something wrong.

- **Admin → Agents → Overview** lists provided, shared and private agents: the owner's user ID, state, what each can reach, and the model. Agents without an owner come first.
- **Needs attention** finds agents that fail repeatedly, go in circles, wait too long for a person, are blocked, or did not run as planned. iHub tells the person who can solve it, once per cause.
- **Activity** shows for a period how the runs ended, why runs failed, and how many tokens each model and each agent used. Runs are counted from this version on.
- The page of an agent has **Pause agent**, and **Withdraw** for the permission to act without asking.
- **Model outages** counts the scheduled runs that failed because a model did not answer. One button starts those again that changed nothing.
- **Admin → Runs** has a column and a filter **Agent**. The filter also finds the sub-agents an agent started.
- The details of a run say whether the agent is provided, shared or private.
- An agent with its own identity is shown as itself, not as the administrator who set up its task.
- A paused agent starts nothing until you resume it, and everyone who uses it sees your reason.
- You can give a shared agent to a new owner when its owner left, or make it a provided agent. Owners hand over their agents themselves under **Share**.
- **What it changed** lists every action of an agent that may have changed something, for 12 months: when, where, for whom, and who allowed it. The list stays when the chat or the agent is deleted, and you can export it as CSV.

You never see the instructions, memory or chats of an agent, and private agents share one figure of use without a name. When a member of the Governance group reads another person's chat or run, the audit log records it. A list of all agents can need the agreement of the works council.

![Admin → Agents with every agent](../../assets/screenshots/releases/admin-agents-overview.png)

![Agents that need attention, with the cause and who can solve it](../../assets/screenshots/releases/admin-agents-attention.png)

![Agent activity: runs per day by how they ended](../../assets/screenshots/releases/admin-agents-activity.png)

![Admin → Runs with the agent of each run](../../assets/screenshots/releases/admin-runs-agent.png)

![An agent without an owner, with the two ways to keep it](../../assets/screenshots/releases/agents-no-owner.png)

**Learn more:** [See every agent](../../agents.md#see-every-agent-of-your-installation) · [Find agents that need attention](../../agents.md#find-agents-that-need-attention) · [See what the agents did and what they used](../../agents.md#see-what-the-agents-did-and-what-they-used) · [The Runs page](../../background-runs.md#the-runs-page) · [Start runs again after a model outage](../../agents.md#start-runs-again-after-a-model-outage) · [Pause one agent](../../agents.md#pause-one-agent) · [See what an agent changed](../../agents.md#see-what-an-agent-changed) · [When an owner leaves](../../agents.md#when-an-owner-leaves)

## Scheduled Tasks Get Through a Model Outage

**For:** users · admins · **Available:** on by default

A scheduled task no longer fails when its model is overloaded or unreachable for a while. The run uses a backup model when there is one. Without a backup, it waits up to 24 hours and starts when the model answers.

- The run history shows **Waiting for the model**. You can cancel the run.
- A run that may have changed something, such as sent a mail, does not wait. It fails, so that nothing happens twice.
- Failures during an outage no longer pause the task.
- Admins change the time under **Admin → Scheduled Tasks → Settings** (`scheduledTasks.modelWaitHours`). `0` switches waiting off.

**Learn more:** [When the model does not answer](../../scheduled-tasks.md#when-the-model-does-not-answer)

## Agents Work Until Your Goal Is Reached (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Work Until Done** switched on, in chats with an agent

In a chat with an agent, people can now select **Work until done** and send a goal, optionally with
**Done when**. The agent keeps working on its own. After each answer a check decides whether the
goal is met. If not, the agent gets the reason and goes on.

- The agent stops when the goal is met, when it cannot be reached (**Blocked**), or when it makes no progress (**Needs attention**).
- The answer lists every check with its reason.
- A goal has larger limits than a normal answer: 4 hours, 1000 tool rounds and 500,000 tokens by default, set under **Admin → Platform → Limits & retention → Runs**. At a limit the agent goes on by itself in a new run, once by default. Only then does the chat need attention, and it says which limit it reached.
- The agent can search an earlier, shortened tool result for a word instead of reading it again in full.

Each check is one extra model call, charged to the person in the chat.

**Learn more:** [Agents](../../agents.md#let-an-agent-work-until-done)

## Agents Can Plan Their Work First (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Agents With a Plan** switched on

An agent can now work **With a plan**. It first reads what it needs with tools that change nothing,
then writes its steps and what "done" means. The plan runs step by step, and a final check compares
the result with it.

- If you choose **Ask me to approve each plan before it runs**, the chat shows the plan with a cost estimate. Approve it, change it yourself with **Edit plan**, or tell the agent what to change. The agent searches the web and uses connected systems only after you approve.
- A plan can repeat steps for each item it found, ask you to choose between two ways, and call a tool directly. A loop that calls a tool needing approval asks you once, with every item listed.
- While a plan runs, the agent can change the steps that have not started. Your approval covers these changes unless you switch that off; then the chat asks you again.
- Scheduled runs of an agent that asks for approval wait for you each time.
- The answer shows the plan in one card: each step with its status, and a history of what the agent changed and why. A reopened chat shows the same while the run is still kept.
- Under each step you see what it does, as in a chat: its searches, the pages and documents it opened, and the connected systems it used. You can leave the chat and come back while the plan runs.
- To start quickly, select **New agent** and use the **Planning assistant** template. It fills the form with a planning agent that you can change before you save it.
- When a plan has finished, **Save as workflow** on its card keeps it as one of your own workflows and opens it in the step editor (with **Admin → Features → Personal workflows** switched on).

![The form for a new agent offers the Planning assistant template](../../assets/screenshots/releases/agents-planning-assistant-template.png)

![A plan in the chat, opened for editing](../../assets/screenshots/releases/agents-plan-edit.png)

![A running plan in the chat: under each step the connected system it used](../../assets/screenshots/releases/agents-plan-step-activity.png)

**Learn more:** [Agents](../../agents.md#let-an-agent-plan-its-work)

## Agents Learn from Their Own Runs (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Agents That Learn** switched on

An agent can now propose lessons from its runs, so it does not repeat a mistake. Turn it on in the
agent's **Lessons** tab. Once a day the agent reads its finished runs and proposes a rule for its
instructions when it saw the same thing in at least 3 runs within 30 days. A lesson says how the
agent works better, never a fact: facts are loaded fresh in each run.

- You approve, edit or reject every lesson. Nothing changes the agent without you.
- Up to three new proposals of each look are checked at once, the others on request: up to three
  of the runs a lesson came from are answered again with and without it, and the proposal says
  whether it made the answers better, the same or worse. Add up to three check tasks of your own,
  and every check answers them too.
- An approved rule is a new version of the agent, so the version history undoes it.
- Something critical is proposed after one run.
- Chats that read web pages, documents or other outside content are never used.
- Provided agents learn too: their publishers decide under **Admin → Agents**. They never learn
  from what people wrote.

**Learn more:** [Agents](../../agents.md#let-an-agent-learn-from-its-runs)

## Choose whether an agent has one memory per person or one for everyone

**For:** users · admins · **Available:** on by default, for agents

The owner of a shared agent, or the publisher of a provided agent, now chooses under **Memory** in
the agent's form whose memory a chat starts from:

- **One per person** (the default): each person who uses the agent keeps a memory of their own.
  Nothing one person keeps reaches another.
- **Shared by everyone**: everyone reads the same memory, and only the owner changes it. For a
  provided agent, publishers change it under **Admin → Agents**.

Use a shared memory for what everyone should know, never for one person's data.

**Learn more:** [Agents → Memory](../../agents.md#memory)

## Let an agent keep its own notes

**For:** users · admins · **Available:** off by default, per agent

Switch on **Agent keeps its own notes** in an agent's form, and the agent writes down facts and
what it did last, for its next chats. Its notes sit beside your memory on the **Memory** tab, where
you correct or clear them. The agent never changes your own text.

A chat that read content from outside, or a colleague's chat on a memory shared by everyone, only
proposes notes. You edit, approve or reject them on the **Memory** tab. For a provided agent,
publishers decide under **Admin → Agents**.

**Learn more:** [Agents → Let the agent keep its own notes](../../agents.md#let-the-agent-keep-its-own-notes)

## Long Chats Keep What Earlier Turns Found

**For:** users · **Available:** on by default, in every stored chat

When a long answer fills the model's context, iHub condenses older search and tool results into short notes. These notes and the results they came from are now kept with the chat (a large result is kept shortened). When the app sends the chat history, the next message in the same chat starts from them, and the assistant can read a full result again instead of searching once more. Before, they were gone once the answer was finished.

Incognito chats keep no notes or results for later messages. Their messages are stored only until the chat is deleted or its retention ends.

**Learn more:** [Agent loop → Findings digest](../../agent-loop.md)

## Choose What Happens to Images in Answers

**For:** admins · **Available:** with a guardrail that checks answers

Guardrails read the text of an answer, not the images a model creates. You can now choose per guardrail what happens to such images: let them through, let them through and record it in the Safety report, or refuse the answer. Open the guardrail under **Admin → Platform → Guardrails** and choose under **Images in answers**. Nothing changes until you do.

**Learn more:** [Images in answers](../../guardrails.md#images-in-answers)

## Use a Presidio Analyzer as an Entity Model

**For:** admins · **Available:** on by default

If you already run a Presidio analyzer, guardrails can use it to find names, addresses and other personal data. Add it on **Admin → Models** as an entity model with the provider **Presidio analyzer**, enter its address and the languages to ask it in. Then choose it in a guardrail as you would any entity model.

**Learn more:** [Find names and addresses with an entity model](../../guardrails.md#find-names-and-addresses-with-an-entity-model)

## Guardrails Find More Personal Numbers and Addresses

**For:** admins · **Available:** with a guardrail that uses built-in patterns

Guardrails can now find more kinds of personal data: German social security numbers, health insurance numbers, VAT IDs, ID card and passport numbers, tax numbers, number plates, commercial register numbers and postal codes, and also IP addresses, MAC addresses and Bitcoin addresses. Numbers with a check digit count only when it is right. Numbers without one, such as postal codes, count only right after a word that names them.

Each built-in pattern now shows its rule, and you can copy it as a pattern of your own to change it.

New installations have most of them in the **Personal data** guardrail. In an existing guardrail, open it under **Admin → Platform → Guardrails** and tick the new patterns.

**Learn more:** [Built-in patterns](../../guardrails.md#built-in-patterns)

## Read, sort and draft mail in Outlook

**For:** admins · **Available:** off by default; install it under **Admin → Integrations**

Apps, agents and workflows can now work with Outlook mail in Microsoft 365. They read and search
mail and the text of attached files, set categories and save answers as drafts. iHub never sends mail: a person sends the draft
from Outlook.

- Each person signs in with their own Microsoft account.
- You list the shared mailboxes iHub offers. A person needs access to them in Exchange.
- One switch makes the integration read only.

The inbox of a Microsoft 365 group is not supported. Use a shared mailbox instead.

![Settings of the Outlook Mail integration with one shared mailbox](../../assets/screenshots/releases/integrations-outlook-mail.png)

**Learn more:** [Outlook Mail Integration](../../outlook-mail-integration.md)

## Ask about your calendar and prepare for meetings

**For:** users · admins · **Available:** needs setup

You can now ask an app about your own Outlook calendar, for example "What is on my calendar
tomorrow?" or "Prepare me for my next meeting". For a meeting, the assistant reads the invitation,
looks for related mail and tells you what is open and what to have ready.

iHub reads only your own calendar and never changes it.

Admins switch on **Read people's own calendars** in the Outlook Mail integration, and add the
permission `Calendars.Read` to the app registration in Microsoft Entra.

![The switch for people's own calendars in the settings of Outlook Mail](../../assets/screenshots/releases/integrations-outlook-calendar.png)

**Learn more:** [Read the calendar](../../outlook-mail-integration.md#read-the-calendar)

## Install agents from the marketplace

**For:** users · admins · **Available:** needs setup

You can now start with a ready-made agent. The first one is the **Mail and calendar assistant**. It
sorts your inbox, drafts answers and prepares you for your meetings.

- **Admins** install an agent under **Admin → Marketplace → Agents**. Nobody gets an agent by this:
  it is a template.
- **You** find it under **Agents → New agent** and select **Use this template**. Check the filled
  form, then create your agent. It works with your own mail and calendar.

The assistant sends no mail. It saves an answer as a draft after you allow it. It needs the Outlook
Mail integration.

![The form for a new agent offers the Mail and calendar assistant](../../assets/screenshots/releases/agents-marketplace-template.png)

**Learn more:** [Start from a template](../../agents.md#start-from-a-template)

## Workflows: start on new mail

**For:** users · admins · **Available:** needs setup

A workflow can now start by itself for each new mail in your own or a shared Outlook mailbox. The
steps get the subject, the sender and the text, for example to classify the mail or draft an answer.

- Open a workflow and select **Start on new mail** under **When it runs**. Then choose the mailbox.
- iHub looks for new mail about every two minutes. Mail that is already there starts nothing.
- The run uses the rights and the Microsoft sign-in of the person who set it up.
- **Admin → Workflows → Runs by themselves** lists these workflows and lets you pause them.

It needs the Outlook Mail integration.

![A workflow that starts on new mail in a shared mailbox](../../assets/screenshots/releases/workflow-mail-trigger.png)

**Learn more:** [Start on new mail](../../workflows.md#start-on-new-mail)

## Workflows: approve or change a text before it is used

**For:** users · admins · **Available:** with **Admin → Features → Workflows** switched on

A workflow can now show a person a text to approve, such as a drafted mail. They can change it first.
The next steps use the text they approved.

- Add an **Ask a person** step and choose **A text to approve** under **Answer**.
- Under **Who answers**, an admin can name groups. Their members find the text under
  **Notifications → Waiting for your group**.
- After **Reject**, the text is empty. Use a **Branch** step to decide what happens then.

Everyone in these groups sees the question and the text.

![A drafted answer in an editable field, with Approve and Reject](../../assets/screenshots/releases/workflow-text-approval.png)

For mail, the marketplace has a ready-made workflow: **Answer a mailbox: sort, draft, approve, save**.

**Learn more:** [A text to approve](../../workflow-steps.md#a-text-to-approve) · [The ready-made mail workflow](../../outlook-mail-integration.md#use-the-ready-made-workflow)

## A Shorter, Clearer List of Workflows (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Workflows** switched on

The workflows that come with iHub have short names, and their descriptions say what you get.

- **Summary and draft reply** reads a letter or mail and drafts the answer.
- **Meeting minutes** turns notes or a transcript into minutes. You check the text before it is saved.
- Each kind of work has its own icon and colour.
- A card says if a workflow uses web search or iFinder, and warns if that is not set up.

A name or description you changed stays as it is.

![Three workflow cards: one uses web search, one says that iFinder is not set up, one needs only the uploaded statements](../../assets/screenshots/releases/workflow-catalogue.png)

**Learn more:** [Workflows → Shipped workflows](../../workflows.md#shipped-workflows)

## Workflows Ask You Before an Agent Step Changes Something (Preview)

**For:** users · admins · **Available:** with **Admin → Features → Workflows** switched on

An **Agent** step can now create a ticket, save a draft or change a record in a connected system. When
the call needs your approval, the run waits and shows you what it would send. Before, the step went
on without the call.

- **Run it** makes exactly this call, once. After **Don't run it**, the step goes on without it.
- To let a workflow work without you, for example to create a ticket for each mail, select **Change
  other systems without asking** under **When it runs**. Deleting still asks.

![A run asks whether an Agent step may call an action, with Run it and Don't run it](../../assets/screenshots/releases/workflow-agent-approval.png)

**Learn more:** [When a run asks before it changes something](../../workflows.md#when-a-run-asks-before-it-changes-something)

## Jira: Decide What iHub May Do in Each Project

**For:** admins · **Available:** on by default, nothing changes until you set something

You can now decide per Jira project what chats, agents and workflows may do. Open **Admin → Integrations → Atlassian Jira**. The **Projects** card lists the projects your own Jira account sees.

- Choose **Read and change**, **Read only** or **Not used** for a project, and one default for all others.
- Mark a project as **From outside**, such as a customer portal. An unwatched run then asks before it changes another system.
- The new action **Create an issue** is off until you switch it on under **Settings → Actions**.

Nobody gets more rights than their own Jira account has.

![The Projects card of the Jira integration, with access and content for three projects](../../assets/screenshots/releases/jira-projects.png)

**Learn more:** [Settings per project](../../JIRA_INTEGRATION.md#settings-per-project)

## Admin: Run One Model on Several Servers

**For:** admins · operators · **Available:** on by default

You can now add several servers to one model, for example one per graphics card. iHub spreads the chats over them, so you need no load balancer in between. In **Admin → Models**, open a model and select **Add another server**.

- Each chat stays on one server, which keeps its history in the cache.
- A full server passes new calls on to the next one.
- iHub skips a server that fails. If no word of the answer was written yet, the next server takes over.
- **Test** checks every server, and a server can use a model name of its own.

This works for chat models, except on AWS Bedrock. Models with one API URL work as before.

![The servers of a model: two addresses, the second with its own model name and limit](../../assets/screenshots/releases/model-several-servers.png)

**Learn more:** [Run One Model on Several Servers](../../models.md#run-one-model-on-several-servers)

## Project chats: serve more users with your own model server

**For:** admins · operators · **Available:** off by default

If you run your own models, chats with large projects can now cost your model server much less work.
Until now, every question changed the start of the prompt, so the server read almost the whole prompt
again. With the new setting the sections found for a question stand next to that question, and
the server reads only what is new.

- A minimum match leaves out sections that fit the question poorly.
- You can send only the matching paragraphs of a section instead of all of it.
- Two more settings keep the start of the prompt the same: one for the tools of a chat, one for
  earlier answers of Qwen3.6 on vLLM.

![The project settings, with the sections placed next to the question](../../assets/screenshots/releases/projects-excerpts.png)

**Set it up:** **Admin → Projects → Project settings → Sections of searched projects in the prompt**.
**Learn more:** [Projects](../../projects.md#excerpts-next-to-the-question) ·
[Local LLM providers](../../local-llm-providers.md#keep-the-prompt-cache-of-your-model-server)

## Admin: keep short questions fast while others send very long files

**For:** admins · operators · **Available:** off by default

On your own model server, one very long file can hold up the short questions of everyone else. Three new
options in **Admin → Models** help. Open a model to find them.

- **Short questions first** lets short questions overtake very long files while the server is busy.
  vLLM must run with `--scheduling-policy priority`.
- **One very long file at a time** lets very long files wait for each other. Such a file can then wait
  a minute or more.
- **Longest file (tokens)** sets how long an uploaded file may be before iHub sends only its matching
  parts. Answers about a longer file can miss something. Users see a note when they attach one.

![The two options for very long files in the model form](../../assets/screenshots/releases/model-long-files.png)

**Learn more:** [Local LLM providers](../../local-llm-providers.md#let-short-questions-overtake-long-files)

## Gemini: Web Search and the App's Other Tools in One Answer

**For:** users · admins · **Available:** on by default with Gemini 3 and later

Gemini can now search the web and use the app's other tools in the same answer. For example, it looks up current figures and puts them into an Excel file. Before, an app with Google Search on could not create files.

- Older Gemini models still search only.
- Google calls this combination a preview. If your Google endpoint rejects it, set `nativeWebSearch.withTools` to `false` in the model configuration.

**Learn more:** [Native web search](../../models.md#native-web-search)

## Exact Results from Uploaded Tables

**For:** users · **Available:** on by default

Upload a CSV or Excel file and ask for totals, averages, rankings or comparisons. iHub now calculates the result from the rows of your file. It tells the model when only the beginning of a file is stored. Before, the model added up the rows itself, which was slow and could be wrong.

- German and English number formats both work.
- If rows are in the file twice, iHub tells the model, so that it does not count them twice by mistake.
- Your file is only read, never changed.
- The model must support tools.

**Learn more:** [Calculate with uploaded tables](../../chat-files.md#calculate-with-uploaded-tables)

## The Chat App Gives Finished, Clearer Answers

**For:** users · admins · **Available:** on by default

The **Chat** app now delivers a finished result you can use, and commits to one recommendation. It points out figures that contradict each other, and says what it assumes, for example the country.

- If you changed the instructions of the **Chat** app in one language, that text stays as it is.
- To change the new text, open **Admin → Apps → Chat** and edit the system prompt.

## Local Models Search the Web When Needed, and Show Their Sources

**For:** admins · users · **Available:** on by default for models of a local server

Small local models often answered from memory, even with web search on, and gave old prices, rates or
versions. iHub now asks the model before each answer whether a web search is needed. If it is, the
search comes first.

- If the model names no sources, iHub links the amounts, rates and dates in the answer to the pages it
  found them on.
- Both work in chats that search with Brave, Staan or SearXNG.
- An answer without a search takes about one second longer.
- To switch it off, or on for another small model, open **Admin → Models**, edit the model and change
  **Decide first whether to search**.

![The setting "Decide first whether to search" of a model](../../assets/screenshots/releases/model-decide-search-first.png)

**Learn more:** [Decide first whether to search](../../models.md#decide-first-whether-to-search)
