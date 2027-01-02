---
description: "Build multi-step automations from steps: searches, agents, checks and questions to a person."
audience: admin
type: how-to
adminPage: /admin/workflows
---

# Workflows

Workflows are multi-step automations. A new workflow is a list of [steps](workflow-steps.md) that run from top to bottom, such as "Find documents, for each document Extract data, Write result". You build it in **Admin → Workflows → New workflow**, in the [step list](#building-a-workflow-from-steps). Older workflows are graphs of nodes connected by edges. They no longer start, but you can [convert them to steps](#converting-a-legacy-workflow-to-steps). Workflows are stored as JSON files in `contents/workflows/`.

Default example workflows ship in `server/defaults/workflows/` and are copied into `contents/workflows/` at server startup when missing. Definitions are validated against the schema in `server/validators/workflowConfigSchema.js`.

**Who can run a workflow.** The **Visible to** column of **Admin → Workflows** lists the groups whose workflow permissions grant the workflow (all workflows, or this one by its ID) in **Admin → Groups**. **Admins only** means no group grants it: only administrators can run it. A group that inherits from a listed group can run it too. The built-in **Users** group may run every workflow (`"workflows": ["*"]`); people only in **Authenticated** need a grant. To limit Users, list the workflows in its permissions in **Admin → Groups**.

**Deleting a workflow.** Before you delete a workflow, the dialog lists the apps that offer it, the agents that run it, the groups that grant it by ID, and its own schedules and webhooks, which stop with it. Nothing blocks the delete: you are warned. Skills show the same list of apps, agents and groups.

**Whether workflows are used.** Above the list, **Admin → Workflows** shows four numbers for the last 30 days: the workflows that ran, the people who ran one, the share of ended runs that finished, and the median time a run waited for an answer. Tests from the editor do not count, and a scheduled run does not count its owner as a person. [What good looks like](telemetry.md#are-workflows-used) gives you values to compare with.

**How a workflow is doing.** The **Last 30 days** column of **Admin → Workflows** shows, for each workflow on the new engine, how many runs it had, how many failed and their share, the median time a run took, and what went wrong in the last failed run. Select the number of runs to open **Observability → Runs** with only that workflow's runs. A run that needs its owner's answer after a server stop counts as failed.

**Who can edit a workflow.** Administrators and content admins (groups with **Content Admin**) create, edit, switch on or off and delete workflows. Content admins see and change only the workflows their groups grant; a workflow they create is added to their content-admin groups. **Show runs**, the runs of all users, stays with administrators.

**Saving is all there is.** A saved workflow is the one that runs; there is no separate publish step.

## Which workflows run

A workflow runs when its file has `"schemaVersion": 2` and a list of [steps](workflow-steps.md). A file of nodes and edges, without `schemaVersion`, is a [legacy workflow](#legacy-workflows) and no longer starts.

- A file cannot mix the two: a `schemaVersion: 2` file with `nodes` or `edges`, a step kind that is not one of the ten, and any other `schemaVersion` are refused when you save or install them (`WORKFLOW_FORMAT_UNSUPPORTED`). Such a file that is already stored is not offered or started; admins still see it and can fix it.
- On the **Workflows** page, **Start workflow** asks for the inputs the **Start** step declares. An input with a default can be left empty. The run's page shows its progress under **Steps**.

### Legacy workflows

A workflow that has no `schemaVersion` is a **legacy workflow**: a graph of nodes and edges. iHub 6.0 removed the engine it ran on, so it no longer starts. Build each one you need again with [steps](workflow-steps.md), or [convert it](#converting-a-legacy-workflow-to-steps).

- It is not on the **Workflows** page, not offered to apps, and not available to `@` mentions, MCP clients or A2A agents.
- Its schedules do not start anything, and its webhook URLs return `404`.
- `POST /api/workflows/{id}/execute` returns `400` with the code `WORKFLOW_FORMAT_UNSUPPORTED` to a caller who may run it.
- A run that was not finished when the server was updated, also one that waited for a person, ends as failed. Its page says why, its question leaves **Notifications**, and it cannot be restarted. What it stored stays readable until its [retention](#execution-records-and-retention) ends.

For admins:

- **Admin → Workflows** shows how many legacy workflows you have and labels each one **Legacy**. **Show what uses them** lists them with:
  - where each came from: shipped with iHub, from the marketplace, or built here;
  - the old node types it uses;
  - what starts it or points at it: its schedules and webhooks, the chat tool, and the apps that list it. Such an app offers it as a tool and for `@` mentions while the workflow's chat integration is on; with it off, the app lists it but cannot use it.
- The list also names a file that cannot run at all, such as one that mixes steps with nodes, so you can fix or delete it.
- **Admin → Workflows → Show runs** labels runs of the old engine **Legacy**.
- At startup, while workflows are turned on, the server log names the legacy workflows once (`… workflow(s) use the old node types …`).
- The same list comes from `GET /api/admin/legacy-workflows`. It returns `{ items, nextCursor, totals }`; each item has `file`, `id`, `name`, `format` (`legacy` or `broken`), `origin` (`default`, `marketplace`, `custom`), `enabled`, `nodeTypes` and `references` (`schedules`, `webhooks`, `chatTool`, `apps` with `id` and `via`: `tool` and `mention`, or `listed` when chat integration is off). `GET /api/admin/workflows` and `GET /api/admin/workflows/executions` add `legacy: true|false` to each item.

No file is changed or deleted for you. The shipped workflows that are rebuilt with steps are new files next to the ones they replace.

The editor no longer opens a legacy workflow. Its page in **Admin → Workflows** offers **Convert to steps** where other workflows offer **Edit the steps**.

The file can still be changed through the API, for example to take a schedule out. A save that adds a node of an old type, or creates a new legacy workflow, returns `400` with the code `WORKFLOW_LEGACY_NODE_ADD`. Nodes are counted per type, so a node can change its ID but not turn into a type the workflow has fewer of.

#### Converting a legacy workflow to steps

**Admin → Workflows → Convert to steps** (in the **More actions** menu of a legacy workflow) gives you a draft of the same workflow, made of steps. You check the draft, fix what it names, and save it as a new workflow. The legacy workflow stays as it is.

![The draft of "Research with Approval" with its report: three old nodes need a look, three carried over](assets/screenshots/workflows/convert-report.png)

- The draft opens in the step editor, with a report above it. The report lists each old node with what it became:
  - **Converted**: one step does what the node did.
  - **Needs a look**: a step, but something is left to do by hand. The notes say what.
  - **Merged**: folded into another step, or into the results.
  - **Not needed**: the steps do without it.
  - **Rebuild by hand**: nothing was made. A decision with an expression, a loop with a condition, a transform that computes values and the nodes of planned mode are rebuilt by hand.
- The nodes that need you come first. **Carried over** folds away the rest.
- **Create** saves the draft as `<id>-steps`, switched off. Switch it on once you checked it.
- The draft has no schedules, webhooks or mailboxes. Set them again under **When it runs**, and give senders the new webhook address and secret. Then choose the new workflow in your apps. Delete the legacy one last: its schedules and webhooks go with it.
- A prompt node that searched the web becomes an Agent step with `web-search` in its tools.
- A tool node becomes an Action step when an installed integration offers that tool. Otherwise the note names the tool, and you pick its action.
- The texts of the draft are in the language of your admin page. A step keeps one language.
- The same draft comes from `POST /api/workflows/{id}/_convert` with `{ "language": "de" }`. It returns `{ workflow, report }` and saves nothing; each report entry has `nodeId`, `type`, `step`, `outcome` and `notes` (`code`, `values`, `text` in English). A workflow made of steps returns `400` with the code `WORKFLOW_FORMAT_UNSUPPORTED`.

### Building a workflow from steps

Open **Admin → Workflows → New workflow** to build a workflow from steps. It starts with a **Start** step. To change an existing workflow on the new steps, open it and select **Edit the steps**.

- **Add step** offers the nine steps you can add, each with one line on what it does. The new step goes to the end of the list and opens its form.
- The plus between two steps adds a step exactly there.
- Each step shows its kind as a picture, and a line on what it does: the start of its text, what it reads, its tools and skills. Earlier results stand there by their names.
- The steps of a **Branch** stand indented under it, marked **Yes** or **No**. Where a way has no steps yet, **Add a step for Yes** or **Add a step for No** adds the first one.
- The steps run from top to bottom: each step waits for the step above it. The arrows **Move up** and **Move down** change the order. A step cannot move above a step whose result it uses; the editor says why.
- A **For each** step has its own indented list: **Add a step inside** adds a step that runs once for each item. A For each cannot sit inside another.
- **Duplicate** copies a step below itself. A For each is copied with the steps inside it.
- **Remove** removes a step, and a For each with the steps inside it. While another step uses its result, the editor asks you to change that step first.
- A field that uses an earlier result, such as the documents an **Extract data** step reads, is a list: **Use result of step…** offers the inputs of **Start**, the results of the steps above, and inside a For each the entry it goes through. You never type a reference.
- Each form shows the fields a step needs first. **Options** holds the rest, such as the model or what happens when one item fails. A step that is still missing a field says so in the list.
- **Model** is a list of the models you may use. **Default model of the installation** is the first entry. A model that is not available any more stays in the step, marked, until you pick another.
- **Tools it may use** of an **Agent step**: select **Choose tools** and tick what the step may use. The list has a search. Tick an integration for all its actions, or open **Actions** and tick single ones.
- **Web search** in that list lets the step search as an app with web search on: with the model's own search where its provider has one, else with the first search engine the person may use. The step can also open the pages it finds. A personal workflow names its search engine instead.
- The file stores these tools as `jira` (all actions), `jira:search` (one action) and `web-search`.
- **Skills it works with** of an **Agent step**: select **Choose skills** and tick up to ten skills. The step then works on files as they are, for example it [translates a PowerPoint file](document-translation.md#use-it-in-workflows). It can use the files the run started with and the files earlier steps made. The list shows when **Admin → Features → Agent Skills** is on. The file stores the names under `skills`.
- **Action** of an **Action** step is a list of the actions of the installed integrations. **What the action gets** then shows one field for each input of that action, with its description: a list where only some values are allowed, **Yes** or **No**, a number, a date or a text. A star marks what the action needs. **Where … comes from** switches a field from **Typed in here** to **Result of a step**.
- **Insert a value…** above a text, such as the instructions of an Agent step or the text of a **Write result** step, puts the result of an earlier step where the cursor is. **Reads as** shows the text with the names of the results, and **Values it uses** lists them.
- **What the person starting it fills in**, in **Start**: write the label of an input, and the editor makes the internal name from it. Pick the type, and set a default value, a help text or the file types it takes. When you rename an input, the steps that use it follow.
- **Fields it returns** of an **Agent step** and the fields of **Extract data** are rows with a name, a type and what the field holds. Later steps can use each field on its own.
- **Collect from each item** of a **For each** is a list of what the steps inside return, down to a single field. The steps below get what you pick; without a choice, they get everything the last step inside returns.
- **Repeat the steps inside for each item** runs the steps of a **For each** again, round by round. **Stop after a round when** takes a condition on their results, and **At most this many rounds** ends it in any case. While it repeats, a step inside can also use the results of the round before.
- **Where to search** of **Find documents**: with **A project**, pick a project input of **Start** (**Asked at the start**) or one of your projects, which every run then searches. With **iFinder**, **Options → Search profile** picks the profile. Whoever runs the workflow needs access to the project or the profile.
- **Search again for what is missing** (**Find documents → Options**) lets the model read the titles found and add searches, for at most five rounds.
- **Stop after this many seconds** and **Longest answer, in tokens** limit an **Agent step**, **Extract data** or **Check**. A step that takes longer fails.
- **Text shown while it runs** appears below the step on the page of the run, for example "This can take a few minutes."
- **Condition** of a **Branch** compares a result with a value. Where the possible values are known, you pick one. **Add another condition** joins several: all of them must hold, or at least one.
- A step that waits for the steps of a **Branch** but is on neither way says **Runs whichever way “Approved?” goes, Yes or No**. Select **Run only for Yes** or **Run only for No** to change that.
- Every **Write result** step at the top level is a result of the workflow: the run returns its file.
- **Workflow** at the top sets the name, the description and **Sub-agents**: how much the Agent steps may hand to sub-agents (`delegation`).

Everything works with the keyboard: every button is reachable with Tab, a moved step keeps the focus on its button, and a screen reader hears what moved and where.

When you save, the server checks the whole workflow. A problem with one step shows under that step in the list. The file stores the steps in list order and writes `after` where a step does not already read the step above it, so the list order is the run order. A workflow written by hand opens in the order its steps can run; the editor saves it in that order.

### Change a workflow in a conversation

Select **Build or change it in a conversation** beside **List** and **Flow** in the step editor. Write what should change, for example "Then list the open questions". The assistant adds, changes or removes steps, marks them in the list, and says what it did. Nothing is saved until you select **Save Changes**, and **Undo last change** takes the last answer back.

- The assistant can add and change steps of every kind but **Write result**, and the inputs of **Start**. It keeps **Write result** steps, and can rename, move or remove them.
- It offers web search, actions of connected systems and skills only when they are set up and you may use them. It sees the names, descriptions and inputs of at most 40 actions and 40 skills: with more, those nearest to your words.
- **Left out** below an answer names what it did not build, with the reason. **Still to fill in by you** names the steps that cannot run yet.
- A branch with several conditions, or a result with nested fields, stays as you set it: change it in the step's form.
- When a test fails, **Fix it in the conversation** in the test panel sends the step and the error to the assistant.
- It cannot remove an input of **Start** or set when the workflow runs.
- Steps you connected by hand keep their connections. A new step gets the results of the steps above it.
- An instruction longer than 4,000 characters is never rewritten. In a workflow with very long instructions in many steps, this can hold for shorter ones too. Change such an instruction in the step's form.
- As with every edit in the list, the list order becomes the run order. A flow with parallel branches then runs one step after another.
- The conversation is there for workflows built from steps, not for legacy workflows, which have to be converted first. It is part of the list view.

### Test a workflow before you save it

Select **Test** at the top of the step editor. A panel opens beside the steps. Fill in what the **Start** step asks for and select **Start test**.

![The test panel beside the steps, with the input and output of each step](assets/screenshots/releases/workflow-test-panel.png)

- The test runs the steps as they stand in the editor, with your unsaved changes. It saves nothing to the workflow.
- A test is a real run with your rights. It calls models, searches documents and uses connected systems.
- Before an **Action** step runs, the test asks you, unless the action is known to only read. The question shows what the step would send.
- An **Agent step** with tools of connected systems uses them without asking. The panel names these steps before you start.
- While the test runs, each step shows its **Input** and **Output** (see [What a step read and returned](#what-a-step-read-and-returned)).
- **Test again** goes back to the inputs and keeps what you typed. A finished test cannot be resumed.
- Closing the panel does not stop the test. **Cancel test** does. Tests are listed under **Workflow runs** with the label **Test**, and do not count for the health of the workflow.

The same button is in the editor of a [personal workflow](personal-workflows.md#test-a-workflow). Legacy workflows have no test.

### Two views of a workflow

An admin can see a workflow built from steps as a **List** or as a **Flow**. The switch at the top of the editor changes the view, not the workflow: both views edit the same steps.

![The flow view: Start, a For each frame around Write a note, and Collect the notes](assets/screenshots/workflow-flow-editor.png)

- In the flow view each step is a box. An arrow means the lower step runs after the upper one; a dashed arrow means it uses that result. A **For each** is a frame around the steps it repeats.
- Select a step to open its form beside the canvas. **Runs after** lists the steps it can wait for: tick one to draw the arrow, clear it to remove the arrow. A step whose result it uses stays ticked; change that in its form. A step that already runs after this one is not offered, so no circle can form.
- You can also draw an arrow from the dot under one box to the box of another. A step inside a For each connects only to steps of the same For each.
- Drag a box, or select it and press the arrow keys, to move it. The editor keeps where each box stands (`layout` in the file); a workflow without it is laid out top to bottom. Runs ignore it.
- **Add step** adds a step that runs after the last step of its list. With a For each selected, it adds a step inside it.

The list always shows the steps in an order they can run. A workflow arranged as a flow opens in the list in that order, and its steps still run one at a time. An edit in the list makes the list order the run order again. When a move in the list takes away an arrow drawn in the flow view, the editor says so.

Users who build their own workflows use the list only.

### Shipped workflows

These workflows come with iHub:

| Workflow | Reads |
| --- | --- |
| **Summary and draft reply** (`summary-and-reply`) | the letter, mail or document you upload |
| **Meeting minutes** (`meeting-minutes`) | the notes or transcript you upload; you check the minutes before they are saved |
| **Law consultation: uploaded statements** (`law-consultation-upload`) | the files you upload (PDF, DOCX, TXT) |
| **Law consultation: statements in iFinder** (`law-consultation-ifinder`) | the statements iFinder finds for your focus, with your rights |
| **Web research with your review** (`iterative-research-human`) | the web, one topic of the plan at a time, with your review of the plan and of each topic |
| **Summary after your approval** (`approval-workflow`) | the web, for a topic you name, with your approval |
| **Questions about iHub** (`knowledge-qa`) | the projects `ihub-documentation` and `faq` |
| **Document analysis** (`document-analysis`) | the file you upload |
| **In-depth web research** (`autonomous-research`) | the web, one aspect per round, three to five rounds |
| **Quick web research** (`research-assistant`) | the web, two or three planned searches |
| **Topic overview** (`topic-deep-dive`) | what the model knows, one section of the outline at a time |
| **Report from all matching iFinder documents** (`corpus-analysis`) | every document iFinder finds for your question and topics, with your rights |
| **[Find overpaid supplier invoices](money-finder.md)** (`money-finder`) | the contracts and invoices iFinder finds with your rights, and the payment export you upload; you approve the draft letters |
| **Task with a second check** (`claude-style-agent`) | the web, for the task you name; a reviewer checks the result with its own searches |
| **Research report with a second check** (`claude-style-agent-phased`) | the web, one planned research task at a time, three at once; a reviewer checks the report |

- They start from **Workflows** like any other workflow. They need the **Workflows** preview feature.
- The card of a workflow says if it uses web search or iFinder, and warns if that is not set up for the person who looks at it. The first two and **Document analysis** need only a model.
- `icon` and `color` in the workflow file set the picture on the card.
- An installation that has updated gets them at its next start. A shipped workflow keeps a name or description you changed.

#### What happens to each old default workflow

The update puts the rebuilt workflows in place of the old ones:

- **Same id, new content:** `approval-workflow`, `knowledge-qa`, `document-analysis`, `research-assistant`, `topic-deep-dive`, `iterative-research-human`, `claude-style-agent` and `claude-style-agent-phased`. Permissions, apps, schedules and webhook addresses keep working. If you switched one off, it stays off.
- **Replaced by one workflow:** the old file is removed. Apps, group permissions and agent profiles that named it now name the new one.

| Old workflow | Replaced by |
| --- | --- |
| `corpus-analysis-direct`, `corpus-analysis-direct-v2`, `corpus-analysis-decomposed`, `corpus-analysis-decomposed-v2` | `corpus-analysis` |
| `iterative-research-auto`, `iterative-research-auto-v2` | `autonomous-research` |
| `stellungnahmen-review`, `stellungnahmen-review-v2` | `law-consultation-upload` |
| `stellungnahmen-review-ifinder`, `stellungnahmen-review-ifinder-v2` | `law-consultation-ifinder` |

- A workflow in this table that has a schedule or a webhook keeps its id and gets the new content instead, so the schedule and the webhook address keep working.
- The start data of a schedule follows the new input names, for example `userQuestion` becomes `question`. Values the new workflow has no input for are dropped.
- **What stays as it is:** a workflow you changed, and one you installed from the marketplace. It is a [legacy workflow](#legacy-workflows) and no longer starts.
- A program outside iHub that starts a workflow from the table by its id must use the new id. Programs that start any of these workflows with input values must use the new input names.

#### The approval example, knowledge Q&A and document analysis

- **Approval example** researches a topic on the web and asks you: **Approve and summarize**, **Reject** or **Request a revision**. A revision asks what to change and researches again, at most twice. In the third round, **Request a revision** summarizes the research as it is.
- **Knowledge Q&A** searches the shipped projects `ihub-documentation` and `faq` with your rights and answers only from what they say. The legacy workflow also classified the question first; the rebuild leaves that out, and answers in the language of the question.
- **Document analysis** reads one uploaded file with the focus you name (general, legal, technical, summary, or your own words) and writes the report. Each finding carries a quote, and the report says how many quotes are not in the document word for word.

#### The research workflows that run on their own

- **Autonomous research** researches in rounds. Each round picks the most important aspect that is still missing, searches the web for it, and adds what it found to the findings of the rounds before. It runs at least three rounds and stops when the findings give a full picture, at the latest after five. The report numbers its sources.
- **Research assistant** plans two or three web searches for your question, runs them in one step, and answers from the results with their sources.
- **Topic deep dive** splits a topic into three to six sections, analyses two sections at a time, and puts the analyses together into one report. It does not search the web, like the workflow it rebuilds.
- In both the autonomous research and the deep dive, a round or section that fails is tried once more before the run fails. Started from a chat, each may run for up to an hour.

#### The law consultation

The two law consultation workflows review statements on a draft law (Stellungnahmen).

- **Focus** names the law, paragraphs or topics. The report lists only the demanded changes on them, each with its paragraph and a verbatim quote, in one table per statement.
- The report says how many statements were found and read, how many had no readable text, and how many quotes are not found word for word in their statement.
- A statement longer than 50,000 characters is read up to there, and the report says so.
- The iFinder variant searches with your focus, then lets a model propose up to two more rounds of queries. A hit that cannot be loaded is counted, not a failure.
- You can also start both from a chat, as before. The upload variant reviews the files attached to your message.

#### The checked task and the planned research

Both work on a task you name and have the result checked by a second model that tries to break it.

- **Checked task** does the task with web search. A reviewer then checks the result with its own searches and lists the gaps it finds. The next round revises the draft and fixes each gap. The run stops when the reviewer finds no gap, at the latest after six rounds.
- **Planned research** splits the task into up to ten narrow research tasks and researches them on the web, three at a time. It writes one report with numbered sources from their findings. A reviewer checks the report; the next round researches each gap and revises the report, at most four rounds.
- The result is the last draft or report, also when the last review still found gaps.
- The legacy workflows read their task from an agent inbox and marked it done. The rebuilds take the task when you start them, or from your message in a chat.
- In the planned research, a research task does not see the results of the other tasks. The legacy planner could make one task wait for another.

#### The corpus analysis

The corpus analysis answers one question across the documents iFinder finds on it, at most 100.

- **Question** is also the first search. **Topics** are searched as written: name the paragraphs or terms the analysis must not miss.
- A model then splits the question into sub-questions and searches for the ones the titles found do not cover yet, in up to two more rounds. This replaces the two legacy variants: one workflow covers both the direct and the decomposed case.
- Each document is read once, up to 40,000 characters. The model extracts its key statements, its position and a verbatim quote for each statement. The report counts the quotes that are not found word for word in their document.
- A summary of all documents follows, with themes, the majority position, different positions and open points. A check grades it against three criteria, and the report shows the result of each criterion. The summary is not revised, because a revision could not see the documents.
- You can also start it from a chat, as you could start the legacy variants.

#### Research with review

The research with review plans the topics of your task and researches them on the web one at a time.

- After each round on a topic, the run asks you: **Include in the report**, or **Research further**. When you research further, it asks what the next round should look at. A topic gets at most three rounds: after the third, its findings go into the report whatever you answer.
- The next round reads the findings of the round before and your answer.
- The report has a summary, the findings by topic and numbered sources.
- Before the research starts, the run shows you the plan: **Start the research**, or **Revise the plan**. A revision asks what to change and plans again, at most twice. In the third round the research starts with the plan as it is.
- It needs a search engine under **Admin → Integrations**, or a model with its own web search. Without one, the model answers from what it knows.

### The definition a run executes

A run of a version 2 workflow keeps a copy of the workflow as it was when the run started. The run reads only that copy: at every step, while it waits for an answer, and after a server restart. When you edit or delete the workflow, new runs use the new version; runs that already started finish on the version they started with.

- The run page shows the run's steps with their status under **Steps**, and the short form of the version the run started with (**Version** followed by twelve characters). The same list comes from `GET /api/runs/{runId}/plan`, with the full hash in `definitionHash`.
- **Steps** also says how many tokens the run used and how many tools it called, in all and for each step. A **For each** includes its items, and a repeated try counts again. The numbers are saved when a step ends. **Workflow runs** shows the total once a run has ended. The plan route sends both as `usage` (`inputTokens`, `outputTokens`, `toolCalls`).
- The [evidence record](chat-evidence.md) of the run names the same hash in `workflow.definition`.
- The copy is deleted with the run: by [retention](#execution-records-and-retention), when the run is deleted, and when its user is deleted.
- A failed run started again with **Restart** continues from the step that failed. Steps that finished keep their output.
- If the copy is missing, the run cannot continue: it fails, and the plan returns `409 WORKFLOW_DEFINITION_MISSING`. Start the workflow again.

#### Plan revisions

A workflow run keeps the version it started with. A run that writes its own plan, such as a planned agent run, can change its plan while it runs. Each change is a new revision of the whole plan:

- A step that has started stays as it is. A change that would alter or remove it is refused with `PLAN_STEP_IMMUTABLE`. A finished step keeps its result, and new or changed open steps run.
- A plan that is not valid is refused with `400 PLAN_INVALID` and stores nothing.
- A plan over a limit of [`workflows.plan`](platform.md#workflows) is refused with `PLAN_LIMIT_REACHED`.
- A change written against an older revision is refused with `409 VERSION_CONFLICT`. A run that follows a fixed workflow refuses every change with `409 PLAN_LOCKED`.
- `GET /api/runs/{runId}/plan/revisions` returns every revision, oldest first, with the call that caused it and what it changed. `GET /api/runs/{runId}/plan/revisions/{revision}` returns the steps of one revision. A run of a fixed workflow has one revision: the version it started with.
- The revisions are deleted with the run.

### Finding and starting a workflow

**Agents & workflows** in the sidebar opens one list of the agents and workflows you may use. The entry shows when **Admin → Features → Workflows** or **Agents** is on, and is called **Workflows** or **Agents** when only one of them is.

- The list has sections: **Yours**, **Shared with you** and **Provided for you**. **All**, **Agents** and **Workflows** above it narrow it.

- Each card shows the workflow's name, what it does, and what it needs to start, such as **Needs: Topic, Audience**. Select the card to start the workflow.
- The search finds agents and workflows by their name and description. It shows from four entries on.
- The star keeps an agent or a workflow under **Favorites** at the top. What you used lately shows under **Recently used**. Both are kept in your browser.
- The start dialog asks first for what the workflow needs. What it does and **Show the steps** follow below. The steps leave out technical options, such as the model or how often a step tries again, unless **Show technical details** is on.

A workflow can take its documents from where they are:

- **Add files** in the start dialog uploads files from your device, or takes them from a connected storage, from a project or from iFinder. From a project you pick the whole project or some of its documents. Project and iFinder documents are read when the run starts, with your rights.
- An input of type **iFinder search** takes a search instead of documents. **Pick a search in iFinder** opens the search; **Use this search** keeps its words, filters and search profile. A **Find documents** step set to **In the search** goes through every document that search finds, up to its **At most this many documents** (1,000 when you pick the search in the simple editor). Use it when a workflow must work through all documents of a search, not a few you select.

The list, your runs and each run have their own address, so you can bookmark it or send it:

- `/workflows` lists agents and workflows, `/agents` starts on the agents, and `/workflows/runs` lists your runs. The filter is part of the address: `/workflows?show=workflows`.
- A run opens at `/workflows/runs/{runId}`. **Back to Workflows** returns to the list you opened it from.
- Old links to `/workflows/executions/{runId}` lead to the new address.

When you build a workflow on the new steps, the editor warns you if it gives no result yet. Add a **Write result** step (**Write a report** in a personal workflow) at the end, so a run has something to show and keep.

### Finding your runs

The tab **Workflow runs** of the page lists your runs. A run that waits for your answer is on top, under **Needs you**, with **Open the question**. Below it, your runs are grouped by the day they started (**Today**, **Yesterday**, then the date). Each row names the workflow and the value you started it with, such as **Tenant: Müller GmbH**, or the time it started when it has no such value. Select a row to open the run. Its **⋮** menu downloads the result of a run that ended, archives the run, or deletes it. Filter by **All**, **Running**, **Waiting for an answer**, **Done** or **Failed**, and show archived runs with **Show archived**.

### Following a run of the new steps

Before you start a workflow on the new steps, **Show the steps** in the start dialog lists what it will do: each step in order, its kind, and the options that matter, such as what a **For each** goes through and what happens when one item fails. The steps of a **For each** sit under it. Nothing in the list can be changed.

While the run runs, **Steps** on its run page shows each step with its kind and status:

- A **For each** shows one progress row however many items it has, for example **180 of 240 done · 3 failed · 4 running**. Items left out by its limit are counted too, and the bar is full only when every item was worked through. A **For each** that finished with failed or left-out items shows **Partly done**.
- **Show the failed items** lists each failed item with its number, its name (a document's title or file name, when it has one), the step it failed at and why. The list shows up to 100 items and counts the rest.
- Under each step you see what it does: its searches, the documents and pages it opened, the tools and connected systems it used and its sub-agents. The running step is open; a finished one is one line, which you can open. A step with more than 50 entries shows the newest, and an agent step inside a **For each** shows its 10 newest items. A line tells you when something is left out. Only the person who started the run sees this.
- The list updates every few seconds while the run runs.

A run on the old node types keeps its own view and shows the **Legacy** label next to its status (see [Legacy workflows](#legacy-workflows)).

In a chat, the list of workflow steps under an answer leaves out the **Start** step of a workflow, and the start and end of an old one. A **For each** shows as one line that counts up.

`GET /api/runs/{runId}/plan` returns the same data: every step has `chatVisible`, and a **For each** that listed its items has `progress`, `failedItems` and `failedItemsMore`. `leftOut` counts what all of them left out (`failed`, `overLimit`, `total`), or is null; `partial` marks the step. For the person who started the run, a step that did something also has `activity` (`items`, `more`, `moreRuns`, `waitingMs`).

### What a step read and returned

On the page of your own run, select a step under **Steps** to see its values:

- **Input** lists each value the step read, its name and where it comes from, such as an input of **Start** or an earlier step.
- **Output** is what the step returned. A step that failed shows its error instead.
- A step inside a **For each** shows one item at a time. **Previous item** and **Next item** move through the items. A normal run keeps these values only until its **For each** ends; a test keeps them.
- Long values are shortened. The run itself used the full value.

Only the person the run belongs to sees the values. A member of the [Governance group](governance.md) with an [open access](governance.md#read-the-chats-of-a-person) to that person sees the steps and their status, but not what they read and returned.

### The result of a run

A finished run opens on its result. The result card sits under the run's name, before anything else:

- A workflow on the new steps shows the results it names (`results` in its definition): a report, a written file, or one note per item of a **For each**. It never shows what you typed in as a result. A run of the old node types shows the Output of its end step.
- **Open** shows the result full screen, **Copy** copies it with its headings and lists, **Download** saves it as Markdown, HTML, PDF or Word, and **Ask about this result** starts a chat about it.
- Other files of the run show as tiles under the result. A click opens one.
- A Word, Excel or PowerPoint file a step made with a skill shows as a tile too. A click downloads it. You find it here even when the workflow names no result for it.
- When items of a **For each** failed, or were over its limit, the card says how many items the result leaves out, and so does what you copy or download. The run then shows **Partly done** instead of **Done**.
- The state of the run shows once, next to its name, in the words of the rest of the app: **Done**, **Partly done**, **Waiting for an answer**, **Failed**, **Stopped**. The steps and the lists of runs use the same words and colours.
- **Steps** folds to one line, such as **3 of 3 steps done · 2 items failed**. **What you gave** folds the same way. The line also shows the tokens and tool calls of the run. Counts, the model, tokens and **Download JSON** show with **Show technical details**.

A run that finished without a result says so, and its steps stay open.

### When a run failed

The run's page names the step that failed and says why in plain words, for example that the AI model had too many requests. In a **For each** it also names the item.

- **Resume from this step** goes on where the run stopped. Steps that finished keep their results.
- **Run again with the same inputs** starts a new run of the workflow as it is now, with what you gave the failed run. You need the right to run the workflow. A test, a run from a chat and an agent's plan do not have this button.
- **Message from the server** opens the technical message and the error code. Give both to your administrator when you need help.

Administrators find the failed step, the error code and the request ID in the details of the run on [the Runs page](background-runs.md#the-runs-page).

`GET /api/workflows/executions/{executionId}` returns this as `failure` (`step`, `code`, `category`) and `mayRunAgain`. `POST /api/workflows/executions/{executionId}/_run-again` starts the new run.

### When a run needs your answer

An **Ask a person** step stops its item and asks you. The run's page shows **Your answer is needed** first, and the run reads **Waiting for an answer** everywhere it is listed, also while other items of a **For each** go on.

- A choice answers in one click. For 5 seconds the card shows **Sending** and **Undo**; then the answer goes out. If you leave the page during those 5 seconds, the answer goes out at once.
- Clicks in the first moment after a new question appears are ignored, so a double click never answers two items.
- A choice the author marked **Ask the person to confirm this choice** asks again before it is sent, for an answer that cannot be undone.
- A question with free text, several choices or a form has a **Submit Response** button.
- The question takes the keyboard focus when you open the page on it, or when it follows your own answer. A question that arrives while you read is announced to screen readers and leaves your focus where it is.

### The order of the steps

A version 2 workflow has no edges. A step runs once every step it reads from has finished, and every step comes after **Start**. A step listed in `after` waits for those steps too, without reading them. Steps that do not depend on each other may run in either order.

A **Branch** step chooses an arm: the steps of the other arm, and every step that reads from them, are skipped. The run page shows them as **Skipped**.

- **A step that reads from both arms runs.** It gets the result of the arm that ran; the other value is empty.
- **A step that only comes after the arms runs whichever way the Branch goes**, also after a rejected approval. Put it into an arm if it should not.

### The time limit of a run

A run has no time limit unless you set one. Open the workflow under **Admin → Workflows**, edit its settings and fill in **Longest time a run may take (seconds)** (`config.maxExecutionTime`, in milliseconds). An empty field means no limit. A chat that starts such a workflow still waits 5 minutes for it.

- Only the time the steps work counts. The time a run waits for a person does not count.
- A run over the limit stops and fails. The page of the run says so.
- A failed run that continues gets the whole time again.
- A step that may have changed another system, such as a mail that was being sent, is not repeated by itself. The run asks its owner what to do.
- Some workflows iHub ships have a limit of 30 to 60 minutes.

### Runs that wait for an answer

A run with an **Ask a person** step waits until somebody answers. Admins see all of these runs under **Admin → Runs → Waiting for an answer**: the workflow, the step, who can answer and since when the run waits. The list does not show the question.

- **A group can answer:** select **Answer…** to read the question and answer for the group. The run continues with the rights of the person who started it.
- **The run belongs to no person:** an old schedule without an owner started it, for example. Select **Answer…**.
- **Only the person who started the run can answer:** tell them, or select **Stop run…**.

When an admin who is not in the group opens a question, the audit log records it.

### When the server stops during a run

A run that a signed-in person started continues from the step it was at: on another server when one is running, otherwise when the server starts again. A run started by a schedule, a webhook or an anonymous visitor continues only when the server starts again.

- A step that changes nothing outside the run runs again: **Start**, **Find documents**, **Extract**, **Check**, **Branch**, **For each**, **Ask a person** and **Write result**. So does an **Agent step** without tools or with web search only, and an **Action** that is known to only read.
- A step that may change something is never run twice by the server: every other **Action**, an **Agent step** with integrations or skills, and the Agent steps of an agent that plans its own work. If the server stopped while it ran, whether it took effect is not known. This holds for every run, however it was started. The run stops with **Needs attention**, and the step shows **Outcome unknown**. This also holds when the run cannot continue at all, for example because the server was down too long. If such a run already shows as failed, **Resume from this step** does not run the step again: the run switches to **Needs attention** instead.

The run page then shows the card of [a run that stopped during a write](background-runs.md#a-run-that-stopped-during-a-write). **Continue the run…** runs that step once more in the same run, and the run continues from there. The steps before it stay as they are. The card takes the place of the failure message and of **Resume from this step**. **Leave as is** keeps the run as it is, and the step is not run again.

For an **Action**, **Continue the run…** sends the other system the same [idempotency key](workflow-steps.md#action) as the first call. A system that knows such keys does not make the change twice. For any other system, and for every **Agent step**, check there first whether the change was made: an Agent step decides again what to call, and each of its calls is a new one.

A server that is stopped in an orderly way, for example for an update, never makes a run fail: the run goes on when a server takes it up again.

### When the model or a service is busy

When a model or a service has too many requests or cannot be reached for a moment, the step waits 15 seconds and tries again, then waits 60 seconds and tries once more. The page of the run says so while it waits. After that the step fails.

This holds for the steps that change nothing outside the run (the list above), except an Action. In a **For each**, one document waits like this, and documents that run at the same time go on after its wait. If it still fails, the other documents try once each, so a long list does not wait hours for a model that is down. They wait again as soon as the same step succeeds for one of them.

Only the person who started a run can use **Resume from this step**, because the run goes on with their rights. An admin can cancel, delete and archive the runs of other people. Each of these is written to **Admin → Audit Log**. An admin starts a run again only if it belongs to no person.

## Personal workflows

Users can build workflows of their own from the same steps, share them and run them. How users
work with them is in [Personal workflows](personal-workflows.md). This section is for admins.

Personal workflows are a preview and are off by default. To switch them on:

1. Switch on **Admin → Features → Workflows** and **Admin → Features → Personal workflows**
   (`workflows`, `userWorkflows`).
2. In **Admin → Groups**, check **Personal workflows** for the groups that may build and run
   them (`permissions.userWorkflows`), and **Personal workflow sharing** for the groups that may
   share them (`permissions.userWorkflowSharing`). A fresh installation grants both to signed-in
   users.

A personal workflow cannot set what only admins set: projects, groups or chat integration. Its owner can let it run by itself, if a group grants that: see
[When a workflow runs by itself](#when-a-workflow-runs-by-itself). It is stored as runtime data, never in `contents/workflows/`.

`platform.json` sets what personal workflows may use, under `userWorkflows`:

| Setting                                   | Default | Meaning                                                                      |
| ----------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| `limits.maxWorkflowsPerUser`              | `20`    | How many workflows one user may own; `0` means no limit.                     |
| `limits.maxVersions`                      | `20`    | How many saved versions are kept per workflow.                               |
| `sharing.allowUsers`, `allowGroups`       | `true`  | Whether workflows can be shared with users and with groups.                  |
| `sharing.allowEveryone`                   | `false` | Whether a workflow can be shared with everyone signed in.                    |
| `capabilities.modelChoice`                | `true`  | Whether an Agent step may choose a model.                                    |
| `capabilities.webSearch`                  | `false` | Whether steps may search the web.                                            |
| `capabilities.integrations`               | `[]`    | Connected systems and their actions, as `{ "id": "jira", "actions": ["create_issue"] }`. |
| `triggers.minIntervalMinutes`             | `60`    | How often a personal schedule may run at most: once per this many minutes.   |
| `triggers.webhookRunsPerHour`             | `20`    | How many runs one personal webhook may start per hour; `0` means no limit.   |

A run uses the rights of the person who starts it. A step that needs a model, a web search or an
action that the owner or the runner may not use stops the start and says which step it is.

## Projects in a workflow

A workflow reads [projects](projects.md) with the rights of the person who starts it.

- **Let the person choose.** Give the **Start** step an input of the type **Project**. The run dialog then shows the projects the person may use. See [Start](workflow-steps.md#start).
- **Search a project.** A **Find documents** step with **A project** as its place searches the chosen project, or one you set. See [Find documents](workflow-steps.md#find-documents).

A start with a project the person may not use is refused. A project input cannot be named `input`, because a chat run passes its message under that name.

## The output of a workflow

A workflow returns its **results**: what its **Write result** steps wrote, or the outputs its `results` name. This is what the run page and a chat show, and what an API, MCP or A2A caller receives. With one result, the caller gets that result. With several, the caller gets all of them by name. See [Write result](workflow-steps.md#write-result).

## Chat integration

Whether and how a workflow can be used from an app chat is set in its `chatIntegration` block, and
on the workflow page under **Admin → Workflows → a workflow → Chat integration**:

```json
{
  "chatIntegration": {
    "enabled": true,
    "outputFormat": "markdown",
    "toolDescription": { "en": "Checks a text against the house rules and corrects it." }
  }
}
```

| Field | Default | Effect |
| ----- | ------- | ------ |
| `enabled` | `false` | The workflow can be started with `@` in the apps that list it under `workflows`, and the app's model can call it as a tool (`workflow_<id>`). Both only work for a user whose groups grant the workflow (`permissions.workflows`): the model acts with the rights of the person who chats and is not even offered a workflow that person may not run. It is also offered to MCP and A2A clients whose groups may run it. |
| `outputFormat` | `markdown` | How the chat renders the answer: `markdown`, `text` or `json`. An answer that is JSON is always shown as JSON, whatever this says. |
| `toolDescription` | the workflow description | What the app's model is told about when to call the workflow. |

The answer needs no setting here: it is the result of the workflow. The workflow page warns about
a workflow that is assigned to apps but not available in chat.

A workflow called from chat always shows its answer as it is: the app's model does not rewrite it.

The step editor keeps the block as it is when it saves, but has no fields for it: the **Chat
integration** link in its header opens the workflow page. With unsaved changes,
the editor asks first whether to leave without saving.

### Start a workflow in a chat

A user can start a workflow in a chat from three places:

- **From the Workflows page.** The start form asks for the inputs. Below them, the user chooses **In a chat, where you can ask about the result** or **On its own run page**. iHub keeps the last choice.
- **From a chat**, with `@` and the name of the workflow. A workflow with several inputs, or with one that is not a plain text, opens its form. Any other one starts from the message itself.
- **From an app that opens with the form**, see [Start with the form of a workflow](apps.md#start-with-the-form-of-a-workflow).

The chat is offered when an app that the user may open lists the workflow and **Chat integration** is on. Personal workflows start in every app that lists at least one workflow. The user's message lists what they filled in, and the result is the answer.

![The start form of a workflow, with the choice to start it in a chat or on a run page](assets/screenshots/releases/workflow-start-in-chat.png)

### Ask about a run

After a workflow has run in a chat, the user can ask about it there. For example:

- "Why was the detailed check skipped?"
- "Which documents did you search, and with what query?"
- "What did the second step return?"

The model looks up the run and answers from what it recorded: inputs, steps, searches, documents, conditions and errors. The answer then names **Workflow run** as its basis.

- This needs a chat that iHub stores, and a model that can use tools.
- Only the person who started the run can ask for its details, also in a shared chat. The question and the answer themselves are shared with the chat.
- When the run is deleted after its retention time, its details are gone.

### How a JSON answer travels

A chat bubble holds text, so there the JSON is written out and shown as a JSON block. Everywhere
else it stays JSON, and callers get the answer and nothing else, not the run around it:

| Caller | Text answer | JSON answer |
| ------ | ----------- | ----------- |
| Web chat | the text, in the workflow's `outputFormat` | a formatted JSON block |
| Workflow result and tool endpoint | `output.output` | `output.output`, the JSON itself |
| MCP | a text content | `structuredContent` `{ "output": <the JSON> }`, plus the same JSON as a text content for clients that read only text |
| A2A | a text part | a `data` part `{ "output": <the JSON> }`, plus the same JSON as a text part |

A run that did not finish with an answer (failed, cancelled, timed out) is an error for MCP and
fails the A2A task.

## What a step can use

An **Agent step** uses the tools you tick under **Tools it may use**: installed integrations, single actions of them, and web search. An **Action** step runs one action of an integration. Both use them with the rights of the person the run acts for, as a chat does. See [Agent step](workflow-steps.md#agent-step) and [Action](workflow-steps.md#action).

A **Find documents** step searches iFinder in the search profile you pick under **Options → Search profile**. See [Find documents](workflow-steps.md#find-documents).

## When a workflow runs by itself

<a id="schedule-triggers"></a>

A workflow runs by hand, from **Workflows**. It can also run by itself: on a schedule, when
another system calls its webhook, or when a new mail arrives. You set this under **When it runs**,
below the steps in the workflow editor.

![When it runs in the workflow editor, with a daily schedule and a webhook](assets/screenshots/releases/workflow-triggers.png)

- **On a schedule**: pick every hour, every day, every weekday or once a week, a time and a time
  zone. **Custom** takes a cron pattern (`minute hour day-of-month month day-of-week`).
- **When another system calls it**: save the workflow, then select **Create secret**. The secret is
  shown once. The other system sends a signed `POST` with a JSON body to the address shown. The body
  becomes the input of the run, and iHub returns the run. The same call sent twice starts one run.
  **New secret** replaces the secret; the old one stops working at once.
  [Start a workflow from another system](workflow-webhooks.md) shows the call, how to follow the run
  and how to read its result.

A webhook without a secret refuses every call. No read of a workflow returns a secret: the
workflow API returns `hasSecret` instead. In the workflow file it is encrypted with the installation's
key. A file copied to another server needs a new secret there.

### Start on new mail

**Start on new mail** starts the workflow once for each new mail in an Outlook inbox. The button
shows if your groups may use an [Outlook Mail](outlook-mail-integration.md) integration.

![A workflow that starts on new mail in a shared mailbox](assets/screenshots/workflow-mail-trigger.png)

1. Select **Start on new mail** and choose the mailbox: your own, or a shared one.
2. Use the mail in the steps. The Start step gets an input for each part of a mail:

   | Input | Content |
   | --- | --- |
   | `mailSubject`, `mailFrom`, `mailReceivedAt` | Subject, sender and time |
   | `mailText` | The text of the mail |
   | `mailAttachments` | The names of the attached files. An **Action** step can [read their text](outlook-mail-integration.md#read-attachments) |
   | `mailbox`, `mailId` | Which mail it is, for an **Action** step that sets categories or saves a draft |

3. Save the workflow, and connect Outlook Mail under **Settings → Integrations** if you have not yet.

iHub looks into the inbox about every two minutes and starts up to ten runs each time, the oldest
mail first. More mails wait for the next look.

- Mail that is in the inbox before you save the trigger starts nothing.
- While the trigger or unattended runs are paused, new mail waits. It starts runs afterwards.
- If iHub cannot start a run for a mail after three tries, it leaves that mail out.
- If the server stops while it starts a run, the same mail can start a second one.
- In a personal workflow, mails count against `triggers.webhookRunsPerHour`, like webhook calls.

iHub reads the mailbox with the Microsoft sign-in of the person the run acts as. If that person has
to connect again, or lost access to the mailbox, the editor and **Runs by themselves** say so.

> [!IMPORTANT]
> Anyone can write to a mailbox, so a mail can try to give your workflow instructions. Give an
> **Agent** step in such a workflow only the tools it needs. Put an **Ask a person** step before an
> action that changes something, or let the run ask you: see
> [When a run asks before it changes something](#when-a-run-asks-before-it-changes-something).

### Whom a run acts as

A run that a trigger starts acts as the trigger's owner, with that person's rights, and shows in
their **My runs**. It never has admin rights, also when its owner is an admin: nobody is present
when a schedule, a webhook or a new mail starts a run. The run uses what the owner's groups allow, such as
apps, models, tools and sources. It keeps this when the owner later answers a question of the run
or starts it again, and so does a workflow that a step of the run starts. After an answer or a
restart of the server, iHub works out the owner's rights again. For a local account it reads the
current groups. For an account that signs in through an identity provider, it uses the groups from
the start of the run. If a local account was deleted or deactivated meanwhile, the run fails and
says so.

- In a workflow file, the owner is the admin who last saved the trigger. An unchanged trigger keeps
  its owner when another full admin saves the workflow. When a content admin saves it, they become
  the owner of every trigger, so the steps they changed run with their own rights. Each sign-in or request of the owner keeps their
  groups current on the trigger, so a trigger keeps running while its owner keeps using iHub.
- In a personal workflow, the owner is the workflow's owner. Only the owner sets its triggers, and
  only if a group grants **Personal workflows that run by themselves**
  (`permissions.userWorkflowTriggers`). A fresh installation grants it to admins only.

A trigger of a workflow file runs as the non-privileged `system` principal until an admin saves the
workflow in iHub if it was set before triggers had owners, or if it came another way: a marketplace
item, a copied or restored file, a hand edit. Such a file can never make a run act as a person.
A marketplace item never brings a webhook secret either.

### When a run asks before it changes something

A run never leaves a change out because nobody approved it. It waits and asks the person it acts for.
The question is on the run's page and under **Notifications**. **Run it** makes exactly the call that is
shown, once, and the step goes on. After **Don't run it**, an **Agent** step goes on and its model knows
that you said no. An **Action** step stops the run.

A run asks:

- when the approval mode of the action asks, in an **Action** step and in an **Agent** step
  ([Tool approval](tool-approval.md));
- in a run that nobody started and that read content from outside, before an **Agent** step uses a tool
  that changes an external system. Such content can try to give the model instructions. An action whose
  effect iHub does not know counts as a change. If it only reads, an admin can set **Side effect
  override** to **read** on its page under **Admin → Integrations**. An action that an admin set to
  **Never ask** runs without asking;
- in such a run, always before an **Agent** step deletes or overwrites something.

**What counts as content from outside:** web pages, web search, mail, open data, the text of a webhook
call, and remote servers that no admin has marked as trusted. The company's own content does not count:
documents in iFinder and in projects, and systems such as Jira or your file shares. An admin decides this
per system with **Content of this system** under **Admin → Integrations**.

A run that a webhook or a new mail started has read content from outside from the beginning. A
scheduled run has read it as soon as one of its steps did.

To let a workflow work without you, for example to create a ticket for each mail, select **Change other
systems without asking** at its schedule, webhook or mail under **When it runs**. It is off by default.

![A webhook with Change other systems without asking selected](assets/screenshots/workflows/without-asking.png)

- It counts only for the runs of that trigger. Runs that a person starts by hand still ask.
- The run still asks before it deletes or overwrites something, when a rule or hook of your
  administrator asks, and for an action that is new or changed since an administrator checked it.
- An admin who changes this setting becomes the owner of the trigger. In a personal workflow only the
  owner can change it. The audit log records it.
- In a workflow file it is `triggers[].withoutAsking`.

### When a trigger is paused

A trigger pauses itself, and starts nothing, when its owner is deactivated, deleted or has not
signed in for longer than **Runs** allows (`runs.principalMaxAgeDays`), when the owner may no longer
run the workflow or use its steps, when the owner lost **Personal workflows that run by themselves**,
or when a personal schedule runs more often than `triggers.minIntervalMinutes`. Such a pause ends by
itself at the next start that works. The editor says why a trigger is paused.

When someone the owner shared a personal workflow with changes its steps, its triggers pause too.
They run again once the owner saves the workflow or its triggers. When the owner of a trigger in a
workflow file is deleted, the trigger keeps nothing about them and starts nothing until an admin
saves it.

**Admin → Workflows → Runs by themselves** lists every schedule, webhook and mailbox, personal ones
included: whom it runs as, its next run, its last outcome and whether it is paused. **Pause** stops
a trigger until an admin selects **Resume**. A paused webhook returns `409`.

Schedules run on the same scheduler as [Scheduled Tasks](scheduled-tasks.md): one worker in the
cluster fires each slot once, the next run follows the trigger's time zone across daylight saving
time, and a change applies without a restart. A slot missed while the server was down is skipped,
not caught up. A personal webhook starts at most `triggers.webhookRunsPerHour` runs per hour and then
returns `429` with `Retry-After`, the seconds until the hour is over. A call that starts no run (for
example `503` while unattended runs are paused) does not count.

One webhook, personal or not, takes at most 60 calls a minute. Every call also counts against the general API limit per address
(**Admin → Security → Rate limits**, `rateLimit.publicApi`), because it comes without a sign-in.
Top-level keys of the body that start with `_` are dropped before the run starts: the engine keeps
its own fields under such names.

## Ask a person steps

An **Ask a person** step pauses the run until somebody answers. See [Ask a person](workflow-steps.md#ask-a-person) for the kinds of answers.

- The person who started the workflow answers, on the run's page, in the chat, or from **Notifications**.
- When the step names groups under **Who answers**, the members of those groups answer instead.
- When a schedule, webhook or mailbox started the run, the owner of the trigger answers. See [Whom a run acts as](#whom-a-run-acts-as).
- An admin who answers a step of a workflow that another person started gets `403 FORBIDDEN`: the run continues with the rights of the person who started it. See [Run ledger → Who may do what with a run](run-ledger.md#who-may-do-what-with-a-run).

When a run is cancelled, its open questions and approvals are cancelled with it.

## Who a run acts as after an answer

A workflow that waits for a person continues
as the principal it started with — the user who started it — never as the person who answered: an
approver group can hold many people, and none of them becomes the run's identity (their groups and
connected accounts are not used). Who answered is recorded on the answer (`answer.approver`).

## Execution records and retention

Every run of a workflow leaves two records behind, and until this release
nothing ever deleted either of them on a timer.

| Record          | Where it lives                                                                                                | What reads it                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| The **state**   | the `workflow-state` namespace — on the filesystem provider `contents/data/workflow-state/<executionId>.json`  | the execution detail page, a resume from checkpoint, the orphan sweep  |
| The **summary** | the `runs` namespace, owned by the user who started the run                                                     | *Workflow runs*, the admin execution list and its counts               |

The state is the expensive one: it carries the whole workflow definition and
every node result, so one finished run is tens to hundreds of kilobytes. Both
records used to be removed only by **Delete** on an execution — and a
sub-workflow (`wf-child-…`) has no delete button at all, so those simply
accumulated for the life of the installation.

Both records are shared across workers now rather than per-process, which is a
visible improvement of its own: with more than one worker (four by default) an
execution started on one worker could be missing from *Workflow runs* when the
next request landed on another. It is not any more.

### `workflowState.retentionDays`

```json
{
  "workflowState": {
    "retentionDays": 30,
    "cleanupEnabled": true
  }
}
```

| Key              | Default | Meaning                                                                        |
| ---------------- | ------- | ------------------------------------------------------------------------------ |
| `retentionDays`  | `30`    | A **terminal** execution older than this is deleted, state and summary together |
| `cleanupEnabled` | `true`  | Switches the sweep off without changing the window                             |

Set `retentionDays` to **zero or less to keep terminal executions forever** —
the behaviour every installation had before this release.

What the sweep deletes, precisely:

- **Only terminal executions**: `completed`, `failed` and `cancelled`. A
  `paused` execution is waiting for a person to answer a checkpoint and is
  never swept, however old; neither is one still `running` or `pending`.
- **Both records** of each: the state document and the run summary that lists it.
- **`wf-child-…` sub-workflow states included**, which nothing has ever
  deleted before.
- Nothing whose age or status cannot be established. Where a delete is
  concerned, an unreadable record is a reason to do nothing.

Age is measured from when the state was **last stored**, which in the steady
state is the moment the run finished: its last checkpoint is written as it
ends. Two things move that clock forward — the migration that imports legacy state
directories on the first start after upgrading from a release before 5.5.2, and
the orphan sweeper marking an interrupted run failed at boot — so a few runs are
kept one window longer than their age suggests. The sweep never errs in the other direction.

It runs once at startup, so a misconfigured window shows up in the log at boot
rather than a day later, and then every 24 hours. Like the chat and run-ledger
sweeps it runs on one worker only, and it re-reads `platform.workflowState` on
every tick, so an admin's change takes effect without a restart. Migration
V096 writes the section into an existing `platform.json`.

Deleting an execution in the UI is unchanged and still removes it immediately.
The execution's entry in the [run ledger](run-ledger.md) — the events of the
run itself — is **not** deleted with its state: it ages out under the ledger's
own, separate window (`platform.runLog.retentionDays`, 90 days by default).
