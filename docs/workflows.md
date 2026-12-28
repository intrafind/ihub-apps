---
description: "Build multi-step automations as graphs of prompt, tool, decision and human nodes."
audience: admin
type: how-to
adminPage: /admin/workflows
---

# Workflows

Workflows are multi-step automations. A new workflow is a list of [steps](workflow-steps.md) that run from top to bottom, such as "Find documents, for each document Extract data, Write result". You build it in **Admin → Workflows → New workflow**, in the [step list](#building-a-workflow-from-steps). Older workflows are graphs of nodes connected by edges; they open on a canvas, where you can change and remove their nodes but not add new ones (see [Legacy workflows](#legacy-workflows)). Workflows are stored as JSON files in `contents/workflows/`.

Default example workflows ship in `server/defaults/workflows/` and are copied into `contents/workflows/` at server startup when missing. Definitions are validated against the schema in `server/validators/workflowConfigSchema.js`.

**Who can run a workflow.** The **Visible to** column of **Admin → Workflows** lists the groups whose workflow permissions grant the workflow (all workflows, or this one by its ID) in **Admin → Groups**. **Admins only** means no group grants it: only administrators can run it. A group that inherits from a listed group can run it too. The built-in **Users** group may run every workflow (`"workflows": ["*"]`); people only in **Authenticated** need a grant. To limit Users, list the workflows in its permissions in **Admin → Groups**.

**Deleting a workflow.** Before you delete a workflow, the dialog lists the apps that offer it, the agents that run it, the groups that grant it by ID, and its own schedules and webhooks, which stop with it. Nothing blocks the delete: you are warned. Skills show the same list of apps, agents and groups.

**How a workflow is doing.** The **Last 30 days** column of **Admin → Workflows** shows, for each workflow on the new engine, how many runs it had, how many failed and their share, the median time a run took, and what went wrong in the last failed run. Select the number of runs to open **Observability → Runs** with only that workflow's runs. A run that needs its owner's answer after a server stop counts as failed.

**Who can edit a workflow.** Administrators and content admins (groups with **Content Admin**) create, edit, switch on or off and delete workflows. Content admins see and change only the workflows their groups grant; a workflow they create is added to their content-admin groups. **View Executions**, the runs of all users, stays with administrators.

**Saving is all there is.** A saved workflow is the one that runs; there is no separate publish step.

## Which engine runs a workflow

Two workflow engines run side by side while the new workflow steps are built. The file decides which one runs a workflow:

| The workflow file | Engine | What runs |
| --- | --- | --- |
| has no `schemaVersion` (a [legacy workflow](#legacy-workflows)) | the current engine | nodes and edges, exactly as before |
| has `"schemaVersion": 2` and `steps` | the new engine (preview) | the [ten workflow steps](workflow-steps.md); today every step runs except **Action**: a run that reaches it fails with `STEP_NOT_AVAILABLE` |

- A file cannot mix the two: a `schemaVersion: 2` file with `nodes` or `edges`, a step kind that is not one of the ten, and any other `schemaVersion` are refused when you save or install them (`WORKFLOW_FORMAT_UNSUPPORTED`). Such a file that is already stored is not offered or started; admins still see it and can fix it.
- The choice comes only from the saved file. Nothing in a start request and nothing a model writes can move a run to the other engine.
- Every later action on a run (cancel, restart, delete, recovery after a server restart) goes to the engine that started it. The execution record says which one in `engine` (`legacy` or `v2`).
- Both engines keep their runs in the same place, so **My Executions**, the execution page and [retention](#execution-records-and-retention) treat them alike.
- On the **Workflows** page, a version 2 workflow is started like any other: **Start workflow** asks for the inputs its **Start** step declares. An input with a default can be left empty. The run's page shows its progress under **Steps**.


### Legacy workflows

A workflow that has no `schemaVersion` is a **legacy workflow**. It runs as before, but a later release removes the engine it runs on. From then on it no longer starts. Rebuild each legacy workflow with [steps](workflow-steps.md) before that release.

- **Admin → Workflows** shows how many legacy workflows you have and labels each one **Legacy**. **Show what uses them** lists them with:
  - where each came from: shipped with iHub, from the marketplace, or built here;
  - the old node types it uses;
  - what starts it or points at it: its schedules and webhooks, the chat tool, and the apps that list it. Such an app offers it as a tool and for `@` mentions while the workflow's chat integration is on; with it off, the app lists it but cannot use it.
- The list also names a file that cannot run at all, such as one that mixes steps with nodes, so you can fix or delete it.
- **Admin → Workflows → View Executions** labels runs of the old engine **Legacy**.
- At startup, while workflows are turned on, the server log names the legacy workflows once (`… workflow(s) use the old node types …`).
- The same list comes from `GET /api/admin/legacy-workflows`. It returns `{ items, nextCursor, totals }`; each item has `file`, `id`, `name`, `format` (`legacy` or `broken`), `origin` (`default`, `marketplace`, `custom`), `enabled`, `nodeTypes` and `references` (`schedules`, `webhooks`, `chatTool`, `apps` with `id` and `via`: `tool` and `mention`, or `listed` when chat integration is off). `GET /api/admin/workflows` and `GET /api/admin/workflows/executions` add `legacy: true|false` to each item.

Nothing is changed or deleted for you: every legacy file keeps running until the removal. The shipped workflows that are rebuilt with steps ship as new files next to the ones they replace.

Old node types can no longer be added. A legacy workflow opens on its canvas, where you can change and remove its nodes, but the canvas has no list of nodes to add. A save that adds a node of an old type, or creates a new legacy workflow, returns `400` with the code `WORKFLOW_LEGACY_NODE_ADD`. Nodes are counted per type, so a node can change its ID but not turn into a type the workflow has fewer of.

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
- **Create** saves the draft as `<id>-steps`, switched off. Switch it on once you checked it, and switch the legacy one off.
- A prompt node that searched the web becomes an Agent step with `web-search` in its tools.
- A tool node becomes an Action step when an installed integration offers that tool. Otherwise the note names the tool, and you pick its action.
- The texts of the draft are in the language of your admin page. A step keeps one language.
- The same draft comes from `POST /api/workflows/{id}/_convert` with `{ "language": "de" }`. It returns `{ workflow, report }` and saves nothing; each report entry has `nodeId`, `type`, `step`, `outcome` and `notes` (`code`, `values`, `text` in English). A workflow made of steps returns `400` with the code `WORKFLOW_FORMAT_UNSUPPORTED`.

### Building a workflow from steps

Open **Admin → Workflows → New workflow** to build a workflow from steps. It starts with a **Start** step. To change an existing workflow on the new steps, open it and select **Edit the steps**.

- **Add step** offers the nine steps you can add, each with one line on what it does. The new step goes to the end of the list and opens its form.
- The steps run from top to bottom: each step waits for the step above it. **Move up** and **Move down** change the order. A step cannot move above a step whose result it uses; the editor says why.
- A **For each** step has its own indented list: **Add a step inside** adds a step that runs once for each entry. A For each cannot sit inside another.
- **Duplicate** copies a step below itself. A For each is copied with the steps inside it.
- **Remove** removes a step, and a For each with the steps inside it. While another step uses its result, the editor asks you to change that step first.
- A field that uses an earlier result, such as the documents an **Extract data** step reads, is a list: **Use result of step…** offers the inputs of **Start**, the results of the steps above, and inside a For each the entry it goes through. You never type a reference.
- Each form shows the fields a step needs first. **Options** holds the rest, such as the model or what happens when one entry fails. A step that is still missing a field says so in the list.
- **Model** is a list of the models you may use. **Default model of the installation** is the first entry. A model that is not available any more stays in the step, marked, until you pick another.
- **Tools it may use** of an **Agent step**: select **Choose tools** and tick what the step may use. The list has a search. Tick an integration for all its actions, or open **Actions** and tick single ones.
- **Web search** in that list lets the step search as an app with web search on: with the model's own search where its provider has one, else with the first search engine the person may use. The step can also open the pages it finds. A personal workflow names its search engine instead.
- The file stores these tools as `jira` (all actions), `jira:search` (one action) and `web-search`.
- **Skills it works with** of an **Agent step**, under **Options**: tick up to ten skills. The step then works on files as they are, for example it [translates a PowerPoint file](document-translation.md#use-it-in-workflows). It can use the files the run started with and the files earlier steps made. The list shows when **Admin → Features → Agent Skills** is on. The file stores the names under `skills`.
- **Action** of an **Action** step is a list of the actions of the installed integrations. **What the action gets** then shows one field for each input of that action, with its description: a list where only some values are allowed, **Yes** or **No**, a number, a date or a text. A star marks what the action needs. **Where … comes from** switches a field from **Typed in here** to **Result of a step**.
- **Insert a value…** above a text, such as the instructions of an Agent step or the text of a **Write result** step, puts the result of an earlier step where the cursor is. **Values it uses** below lists what the text uses.
- **What the person starting it fills in**, in **Start**: write the label of an input, and the editor makes the internal name from it. Pick the type, and set a default value, a help text or the file types it takes. When you rename an input, the steps that use it follow.
- **Fields it returns** of an **Agent step** and the fields of **Extract data** are rows with a name, a type and what the field holds. Later steps can use each field on its own.
- **Collect from each entry** of a **For each** is a list of what the steps inside return, down to a single field. The steps below get what you pick; without a choice, they get everything the last step inside returns.
- **Repeat the steps inside for each entry** runs the steps of a **For each** again, round by round. **Stop after a round when** takes a condition on their results, and **At most this many rounds** ends it in any case. While it repeats, a step inside can also use the results of the round before.
- **Where to search** of **Find documents**: with **A project**, pick a project input of **Start** (**Asked at the start**) or one of your projects, which every run then searches. With **iFinder**, **Options → Search profile** picks the profile. Whoever runs the workflow needs access to the project or the profile.
- **Search again for what is missing** (**Find documents → Options**) lets the model read the titles found and add searches, for at most five rounds.
- **Stop after this many seconds** and **Longest answer, in tokens** limit an **Agent step**, **Extract data** or **Check**. A step that takes longer fails.
- **Text shown while it runs** appears below the step on the page of the run, for example "This can take a few minutes."
- **Condition** of a **Branch** compares a result with a value. Where the possible values are known, you pick one. **Add another condition** joins several: all of them must hold, or at least one.
- Every **Write result** step at the top level is a result of the workflow: the run returns its file.
- **Workflow** at the top sets the name, the description and **Sub-agents**: how much the Agent steps may hand to sub-agents (`delegation`).

Everything works with the keyboard: every button is reachable with Tab, a moved step keeps the focus on its button, and a screen reader hears what moved and where.

When you save, the server checks the whole workflow. A problem with one step shows under that step in the list. The file stores the steps in list order and writes `after` where a step does not already read the step above it, so the list order is the run order. A workflow written by hand opens in the order its steps can run; the editor saves it in that order.

### Change a workflow in a conversation

Select **Build or change it in a conversation** beside **List** and **Flow** in the step editor. Write what should change, for example "Then list the open questions". The assistant adds, changes or removes steps, marks them in the list, and says what it did. Nothing is saved until you select **Save Changes**, and **Undo last change** takes the last answer back.

- The assistant can add four kinds of steps: **Find documents**, **For each**, **Agent step**, and an Agent step whose answer is a result of the run. It cannot add steps of other kinds or change their settings, but it keeps them, and it can rename, move or remove them.
- Steps you connected by hand keep their connections. A new step gets the results of the steps above it.
- An instruction longer than 4,000 characters is never rewritten. In a workflow with very long instructions in many steps, this can hold for shorter ones too. Change such an instruction in the step's form.
- As with every edit in the list, the list order becomes the run order. A flow with parallel branches then runs one step after another.
- The conversation is there for workflows built from steps, not for legacy workflows. It is part of the list view.

### Test a workflow before you save it

Select **Test** at the top of the step editor. A panel opens beside the steps. Fill in what the **Start** step asks for and select **Start test**.

![The test panel beside the steps, with the input and output of each step](assets/screenshots/releases/workflow-test-panel.png)

- The test runs the steps as they stand in the editor, with your unsaved changes. It saves nothing to the workflow.
- A test is a real run with your rights. It calls models, searches documents and uses connected systems.
- Before an **Action** step runs, the test asks you, unless the action is known to only read. The question shows what the step would send.
- An **Agent step** with tools of connected systems uses them without asking. The panel names these steps before you start.
- While the test runs, each step shows its **Input** and **Output** (see [What a step read and returned](#what-a-step-read-and-returned)).
- **Test again** goes back to the inputs and keeps what you typed. A finished test cannot be resumed.
- Closing the panel does not stop the test. **Cancel test** does. Tests are listed under **My Executions** with the label **Test**, and do not count for the health of the workflow.

The same button is in the editor of a [personal workflow](personal-workflows.md#test-a-workflow). Legacy workflows on the canvas have no test panel.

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

### Shipped workflows on the new engine

These shipped workflows run on the new engine. Each ships next to the legacy workflows it rebuilds, which keep running as before:

| Workflow | Reads | Rebuild of |
| --- | --- | --- |
| **Law consultation: review statements** (`law-consultation-upload`) | the files you upload (PDF, DOCX, TXT) | `stellungnahmen-review-v2` |
| **Law consultation: review statements in iFinder** (`law-consultation-ifinder`) | the statements iFinder finds for your focus, with your rights | `stellungnahmen-review-ifinder-v2` |
| **Research with review: one topic at a time** (`iterative-research`) | the web, one topic of the plan at a time, with your review of the plan and of each topic | `iterative-research-human` |
| **Approval example: research, review, summarize** (`approval-example`) | the web, for a topic you name, with your approval | `approval-workflow` |
| **Knowledge Q&A: answer from the documentation** (`knowledge-qa-steps`) | the projects `ihub-documentation` and `faq` | `knowledge-qa` |
| **Document analysis: findings, risks and next steps** (`document-analysis-steps`) | the file you upload | `document-analysis` |
| **Autonomous research: research until the picture is complete** (`autonomous-research`) | the web, one aspect per round, three to five rounds | `iterative-research-auto`, `iterative-research-auto-v2` |
| **Research assistant: plan, search, answer** (`research-assistant-steps`) | the web, two or three planned searches | `research-assistant` |
| **Topic deep dive: outline, analyse each section, report** (`topic-deep-dive-steps`) | what the model knows, one section of the outline at a time | `topic-deep-dive` |
| **Corpus analysis: answer a question across iFinder** (`corpus-analysis`) | every document iFinder finds for your question and topics, with your rights | `corpus-analysis-direct`, `corpus-analysis-direct-v2`, `corpus-analysis-decomposed`, `corpus-analysis-decomposed-v2` |
| **Checked task: do a task, then have it reviewed until it holds** (`checked-task`) | the web, for the task you name; a reviewer checks the result with its own searches | `claude-style-agent` |
| **Planned research: split a task, research each part, review the report** (`planned-research`) | the web, one planned research task at a time, three at once; a reviewer checks the report | `claude-style-agent-phased` |

- They start from **Workflows** like any other workflow. They need the **Workflows** preview feature.
- An installation that has updated gets them at its next start; nothing replaces the old workflows.

#### What happens to each legacy default workflow

| Legacy workflow | Replaced by |
| --- | --- |
| `approval-workflow` | `approval-example` |
| `knowledge-qa` | `knowledge-qa-steps` |
| `document-analysis` | `document-analysis-steps` |
| `corpus-analysis-direct`, `corpus-analysis-direct-v2`, `corpus-analysis-decomposed`, `corpus-analysis-decomposed-v2` | `corpus-analysis` |
| `iterative-research-human` | `iterative-research` |
| `stellungnahmen-review`, `stellungnahmen-review-v2` | `law-consultation-upload` |
| `stellungnahmen-review-ifinder`, `stellungnahmen-review-ifinder-v2` | `law-consultation-ifinder` |
| `iterative-research-auto`, `iterative-research-auto-v2` | `autonomous-research` |
| `research-assistant` | `research-assistant-steps` |
| `topic-deep-dive` | `topic-deep-dive-steps` |
| `claude-style-agent` | `checked-task` |
| `claude-style-agent-phased` | `planned-research` |

The legacy files stay and keep running. Switch one off under **Admin → Workflows** once its replacement works for you.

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
- You can also start both from a chat, as you could start the legacy workflows. The upload variant reviews the files attached to your message.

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

- The execution page shows the run's steps with their status under **Steps**, and the short form of the version the run started with (**Version** followed by twelve characters). The same list comes from `GET /api/runs/{runId}/plan`, with the full hash in `definitionHash`.
- **Steps** also says how many tokens the run used and how many tools it called, in all and for each step. A **For each** includes its items, and a repeated try counts again. The numbers are saved when a step ends. **My Executions** shows the total once a run has ended. The plan route sends both as `usage` (`inputTokens`, `outputTokens`, `toolCalls`).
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

**Workflows** in the sidebar, under the apps, opens the list of the workflows you may run. It shows whenever **Admin → Features → Workflows** is on.

- Each card shows the workflow's name, what it does, and what it needs to start, such as **Needs: Topic, Audience**. Select the card to start the workflow.
- **Search workflows** finds workflows by their name and description. It shows from four workflows on.
- The star keeps a workflow under **Favorites** at the top. Workflows you started lately show under **Recently used**. Both are kept in your browser.
- The start dialog asks first for what the workflow needs. What it does and **Show the steps** follow below. The steps leave out technical options, such as the model or how often a step tries again, unless **Show technical details** is on.

A workflow can take its documents from where they are:

- **Add files** in the start dialog uploads files from your device, or takes them from a connected storage, from a project or from iFinder. From a project you pick the whole project or some of its documents. Project and iFinder documents are read when the run starts, with your rights.
- An input of type **iFinder search** takes a search instead of documents. **Pick a search in iFinder** opens the search; **Use this search** keeps its words, filters and search profile. A **Find documents** step set to **In the search** goes through every document that search finds, up to its **At most this many documents** (1,000 when you pick the search in the simple editor). Use it when a workflow must work through all documents of a search, not a few you select.

Each tab and each run has its own address, so you can bookmark it or send it:

- `/workflows` lists the workflows, `/workflows/mine` your own (see [Personal workflows](#personal-workflows)), and `/workflows/runs` your runs.
- A run opens at `/workflows/runs/{runId}`. **Back to Workflows** returns to the tab you opened it from.
- Old links to `/workflows/executions/{runId}` lead to the new address.

When you build a workflow on the new steps, the editor warns you if it gives no result yet. Add a **Write result** step (**Write a report** in a personal workflow) at the end, so a run has something to show and keep.

### Finding your runs

**Workflows → My Executions** lists your runs. A run that waits for your answer is on top, under **Needs you**, with **Open the question**. Below it, your runs are grouped by the day they started (**Today**, **Yesterday**, then the date). Each row names the workflow and the value you started it with, such as **Tenant: Müller GmbH**, or the time it started when it has no such value. Select a row to open the run. Its **⋮** menu downloads the result of a run that ended, archives the run, or deletes it. Filter by **All**, **Running**, **Waiting for you**, **Done** or **Failed**, and show archived runs with **Show archived**.

### Following a run of the new steps

Before you start a workflow on the new steps, **Show the steps** in the start dialog lists what it will do: each step in order, its kind, and the options that matter, such as what a **For each** goes through and what happens when one item fails. The steps of a **For each** sit under it. Nothing in the list can be changed.

While the run runs, **Steps** on its execution page shows each step with its kind and status:

- A **For each** shows one progress row however many items it has, for example **180 of 240 done · 3 failed · 4 running**. Items left out by its limit are counted too.
- **Show the failed items** lists each failed item with its number, its name (a document's title or file name, when it has one), the step it failed at and why. The list shows up to 100 items and counts the rest.
- Under each step you see what it does: its searches, the documents and pages it opened, the tools and connected systems it used and its sub-agents. The running step is open; a finished one is one line, which you can open. A step with more than 50 entries shows the newest, and an agent step inside a **For each** shows its 10 newest items. A line tells you when something is left out. Only the person who started the run sees this.
- The list updates every few seconds while the run runs.

A run on the old node types keeps its own view and shows the **Legacy** label next to its status (see [Legacy workflows](#legacy-workflows)).

In a chat, the list of workflow steps under an answer leaves out the **Start** step of a workflow, and the start and end of an old one. A **For each** shows as one line that counts up.

`GET /api/runs/{runId}/plan` returns the same data: every step has `chatVisible`, and a **For each** that listed its items has `progress`, `failedItems` and `failedItemsMore`. For the person who started the run, a step that did something also has `activity` (`items`, `more`, `moreRuns`, `waitingMs`).

### What a step read and returned

On the page of your own run, select a step under **Steps** to see its values:

- **Input** lists each value the step read, its name and where it comes from, such as an input of **Start** or an earlier step.
- **Output** is what the step returned. A step that failed shows its error instead.
- A step inside a **For each** shows one item at a time. **Previous item** and **Next item** move through the items. A normal run keeps these values only until its **For each** ends; a test keeps them.
- Long values are shortened. The run itself used the full value.

Only the person the run belongs to sees the values. A member of the [Governance group](governance.md) sees the steps and their status of other people's runs, but not what they read and returned.

### The result of a run

A finished run opens on its result. The result card sits under the run's name, before anything else:

- A workflow on the new steps shows the results it names (`results` in its definition): a report, a written file, or one note per item of a **For each**. It never shows what you typed in as a result. A run of the old node types shows the Output of its end step.
- **Open** shows the result full screen, **Copy** copies it with its headings and lists, **Download** saves it as Markdown, HTML, PDF or Word, and **Ask about this result** starts a chat about it.
- Other files of the run show as tiles under the result. A click opens one.
- A Word, Excel or PowerPoint file a step made with a skill shows as a tile too. A click downloads it. You find it here even when the workflow names no result for it.
- When items of a **For each** failed, the card says how many items the result leaves out, and so does what you copy or download.
- The state of the run shows once, next to its name, in the words of the rest of the app: **Done**, **Waiting for an answer**, **Failed**, **Stopped**.
- **Steps** folds to one line, such as **3 of 3 steps done · 2 items failed**. **What you gave** folds the same way. The line also shows the tokens and tool calls of the run. Counts, the model, tokens and **Download JSON** show with **Show technical details**.

A run that finished without a result says so, and its steps stay open.

### When a run needs your answer

An **Ask a person** step stops its item and asks you. The run's page shows **Your answer is needed** first, and the run reads **Waiting for an answer** everywhere it is listed, also while other items of a **For each** go on.

- A choice answers in one click. For 5 seconds the card shows **Sending** and **Undo**; then the answer goes out. If you leave the page during those 5 seconds, the answer goes out at once.
- Clicks in the first moment after a new question appears are ignored, so a double click never answers two items.
- A choice the author marked **Ask the person to confirm this choice** asks again before it is sent, for an answer that cannot be undone.
- A question with free text, several choices or a form has a **Submit Response** button.
- The question takes the keyboard focus when you open the page on it, or when it follows your own answer. A question that arrives while you read is announced to screen readers and leaves your focus where it is.

### The order of the steps

A version 2 workflow has no edges. A step runs once every step it reads from has finished, and every step comes after **Start**. A step listed in `after` waits for those steps too, without reading them. Steps that do not depend on each other may run in either order.

A **Branch** step chooses an arm: the steps of the other arm, and every step that reads from them, are skipped. The execution page shows them as **Skipped**.

### When the server stops during a run

A run that a signed-in person started continues from the step it was at: on another server when one is running, otherwise when the server starts again. A run started by a schedule, a webhook or an anonymous visitor continues only when the server starts again.

- A step that only reads (**Start**, **Find documents**, **Extract**, **Check**, **Branch**, **For each**, **Ask a person**) runs again.
- A step that may change something (**Write result**, **Action**, **Agent step**) is never run twice by the server. If the server stopped while it ran, whether it took effect is not known. This holds for every run, however it was started. The run stops with **Needs attention**, and the step shows **Outcome unknown**. This also holds when the run cannot continue at all, for example because the server was down too long. If such a run already shows as failed, **Resume from last step** does not run the step again: the run switches to **Needs attention** instead.

The execution page then shows the card of [a run that stopped during a write](background-runs.md#a-run-that-stopped-during-a-write). **Run again…** runs that step once more in the same run, and the run continues from there. The card takes the place of the failure message and of **Resume from last step**. **Leave as is** keeps the run as it is, and the step is not run again.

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

A personal workflow cannot set what only admins set: projects, groups, chat integration
or a canvas of nodes. Its owner can let it run by itself, if a group grants that: see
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

## Loop containers (iterate over results)

> This section and the ones after it describe the nodes of legacy workflows. You can no longer add such nodes; a workflow on the new steps uses a [For each](workflow-steps.md#for-each) step.

A `loop` node repeats a body of nodes. Since the introduction of visual loop containers, the loop body can be built directly on the canvas: the loop node is rendered as a resizable container, and any node dragged inside it becomes part of the loop body.

### Building a loop in the visual editor

1. Add a **Loop** node from the node palette and resize the container to taste (its `size: { width, height }` is persisted).
2. Drag other nodes (e.g. a prompt node) **into the container**. They become loop-body children: they carry the loop node's ID as `parentId` and their `position` becomes relative to the container's top-left corner. Dragging a node back out releases it into the top-level graph again.
3. Connect the **container** to the rest of the workflow (incoming edge into the loop node, outgoing edge from it). Body nodes are entered implicitly by the loop on each iteration — edges may **not** cross the container boundary. Body children therefore don't need an incoming edge; if the body has several nodes, connect them to each other to define their order.

A container child in the JSON definition looks like this:

```json
{
  "id": "analyze-section",
  "type": "prompt",
  "name": { "en": "Analyze Section" },
  "parentId": "analyze-sections",
  "position": { "x": 40, "y": 80 },
  "config": {
    "prompt": {
      "en": "[Section {{_loopHuman}}/{{_loopTotal}}] Analyze \"{{_loopItem}}\" of the topic \"{{topic}}\"."
    },
    "outputVariable": "sectionAnalysis"
  }
}
```

### Loop configuration

The loop node's `config` controls the iteration:

| Option           | Description                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`           | `forEach` (iterate an array from state), `for` (fixed `count`), or `while` (JavaScript `condition` evaluated before each iteration).                             |
| `array`          | `forEach` only: the state variable holding the array. Plain names (`sections`), nested paths (`outline.sections`), and `$.`-prefixed paths are all supported.    |
| `outputVariable` | State variable that receives the **collected results** — one entry per iteration, each being the output of the last body node (for prompt nodes an object whose `content` field holds the text). |
| `maxIterations`  | Safety cap on iterations (default 50, hard ceiling 500).                                                                                                          |
| `concurrency`    | `forEach` only: number of iterations run in parallel (1–10, default 1 = sequential). See the parallel-mode caveat below.                                          |
| `itemVariable`   | Optional name for the current item, so body steps can write `{{document}}` instead of `{{_loopItem}}`. Also restored to its previous value when a nested loop finishes.  |
| `countInto`      | Optional state path the loop increases by one after every finished round (e.g. `coverage.processed`). The loop defines the path as `0` before the first round, so a `while` condition may read it straight away.  |
| `onItemError`    | `stop` (default) ends the loop at the first failed round; `skip` moves on to the next item. A pass over documents wants `skip`: one file the corpus cannot read should not cost you the rest. |
| `recordFailuresInto` | Optional state path collecting one entry per skipped round (`{ iteration, item, failedAtNodeId, error }`), so a report can say what was left out. |

### Loop variables

During each iteration the loop injects these variables into workflow state, usable in any `{{...}}` template inside the body (they are removed again after the loop):

| Variable     | Meaning                                                             |
| ------------ | ------------------------------------------------------------------- |
| `_loopItem`  | The current array element (`forEach` mode only).                    |
| `_loopIndex` | 0-based iteration index.                                            |
| `_loopHuman` | 1-based counterpart of `_loopIndex`, for user-facing progress text. |
| `_loopTotal` | Total number of iterations (`-1` in `while` mode).                  |

Set `itemVariable` on the loop to give the current item a name of its own. `{{_loopItem}}` keeps working, but a named item reads far better in prompts and progress notes, and it is what makes a nested loop's body legible:

```json
{
  "id": "analyse-documents",
  "type": "loop",
  "config": { "mode": "forEach", "array": "_corpus", "itemVariable": "_currentDoc" }
}
```

Body steps then use `{{_currentDoc.displayName}}`. Like the four built-in loop variables, a named item is scoped to its own loop and restored when an inner loop finishes.

### Conditional steps inside a loop body

Body children may also be connected **to each other**, and those sibling edges carry conditions exactly like edges in the outer graph — clicking an edge in the editor opens the same condition editor. That turns a single iteration into a small graph of its own, so a step can be skipped or an iteration can end early.

- When the body contains at least one edge between two of its own nodes, the iteration becomes a **walk**: it starts at the body's entry node (the child with no incoming sibling edge) and after each step follows the **first** outgoing edge whose condition holds. Edges are tried in definition order, so place the more specific branch first.
- A step whose outgoing edges all evaluate to false simply **ends that iteration**. The loop then moves on to the next item (or re-evaluates the `while` condition). This is how an early exit inside the body is expressed — no `end` node is involved.
- Because the walk starts at the entry node, a body node that no satisfied edge leads to is **skipped** for that iteration. Once a body has edges, connect every step into the chain; a step left dangling never runs.
- If the body has **no** edges at all, every child runs once per iteration in container order — the original behaviour, and also how legacy inline `config.body` arrays work (they carry no edges and always run straight through).
- A per-iteration step cap (ten steps per body node, plus ten) guards against body edges that form a cycle: the iteration is stopped and a warning is logged.

Two sibling edges leaving the same step form a branch. The example below (from `stellungnahmen-review-ifinder-v2`) emits a progress notice only when the fetched document had to be truncated, and otherwise jumps straight to the extraction step:

```json
{
  "edges": [
    {
      "id": "e-mark-truncation-announce-truncation",
      "source": "mark-truncation",
      "target": "announce-truncation",
      "condition": { "type": "expression", "expression": "$.data._currentDoc.truncated === true" }
    },
    {
      "id": "e-mark-truncation-extract-evidence",
      "source": "mark-truncation",
      "target": "extract-evidence",
      "condition": { "type": "expression", "expression": "$.data._currentDoc.truncated !== true" }
    },
    {
      "id": "e-announce-truncation-extract-evidence",
      "source": "announce-truncation",
      "target": "extract-evidence"
    }
  ]
}
```

Both branches converge again on `extract-evidence`, so the rest of the iteration is written only once. The same workflow uses the other pattern too: its search-refinement loop leaves `refine-decision` through a single conditional edge, so when the model reports that the query plan is good enough, no edge matches and the round simply ends.

All condition types available in the outer graph work on body edges (`always`, `never`, `expression`, `equals`, `contains`, `exists`); an edge without a `condition` is always followed.

### Nested loop containers

A loop container may itself be a body node of another container — the inner loop node just carries the outer loop's ID as its `parentId`, like any other body child. The inner loop then runs to completion once per outer iteration.

```json
{
  "id": "analyse-documents",
  "type": "loop",
  "parentId": "per-subquestion",
  "config": { "mode": "forEach", "array": "_corpus", "maxIterations": 500 }
}
```

Loop variables are **scoped to their own loop**. When an inner loop finishes it restores `_loopItem`, `_loopIndex`, `_loopHuman` and `_loopTotal` to the enclosing loop's values, so body steps placed after the inner container still see the outer item. After a top-level loop finishes the variables are removed again, as before.

> [!CAUTION]
> While the inner loop is running, `_loopItem` (and its three companions) refer to the **inner** item. A step inside the inner body that also needs the outer item must read it under a name of its own — give each loop an `itemVariable`.

The shipped `corpus-analysis-decomposed-v2` does exactly this: the outer container names its item `_subQuestion`, the inner one names its item `_currentDoc`.

```json
{
  "id": "per-subquestion",
  "type": "loop",
  "config": { "mode": "forEach", "array": "_queryPlan.topics", "itemVariable": "_subQuestion" }
}
```

Its inner extraction prompt therefore uses `{{_subQuestion}}` for the outer item, `{{_currentDoc}}` for the inner one, and `{{_loopHuman}}` / `{{_loopTotal}}` for its own per-document counter.

Nesting works on the canvas like any other containment: drag a loop container into another container to nest it, or add a loop from the palette while the viewport centre sits inside a container. A container can never be dropped into itself or into its own body.

### Knowing which variables exist

Guessing a variable name is the easiest way to break a workflow quietly: a misspelled `{{topci}}` renders as an empty string and the run continues as if nothing happened. Two things in the editor remove the guesswork.

**The Variables tab.** Selecting a step and opening its **Variables** tab lists every name that step can read, grouped by where it comes from — workflow inputs, the output of each earlier step, the enclosing loops' items and counters, and the run metadata the engine provides. Click a name to copy it as `{{name}}`.

**The run's message: `{{input}}`.** Every step after the start can read `{{input}}`, the message the run was started with: the chat message of a run started from a chat, or the **Message** box of the run dialog for a workflow without input variables. The Variables tab lists it as built-in. When the start step declares input variables, the run dialog shows their fields instead of the **Message** box and sends no message, so `{{input}}` is set only for a run started from a chat; the Variables tab then marks it "chat runs only". Scheduled and webhook runs never set it. In such a workflow, read the input variables instead.

**The unknown-name warning.** The canvas shows a warning listing any `{{name}}` or `$.data.name` reference that no step in the workflow defines; clicking one selects the step it appears in. It understands the names steps write beyond `outputVariable` — a corpus search's `corpusVar`/`coverageVar`, a loop's `itemVariable`/`countInto`, a transform's operation targets, a human step's `humanResponse_<id>`, a start step's `inputVariables`/`inputMapping`/`defaults` — and the scopes some steps render against, such as a report template's `records`/`coverage`/`synthesis` and a prompt's `{{sources}}` placeholder. References inside a Handlebars block (`{{#each …}}`) are left alone, since names there resolve against the block rather than workflow state.

### Variables you do not have to define

A step that owns a variable creates it, so seeding it first is unnecessary:

| Variable                             | Created by                                                    |
| ------------------------------------ | ------------------------------------------------------------- |
| A loop's `countInto` path            | The loop, set to `0` before its first round.                  |
| `_records` (or a `recordsVar`)       | The first record a **Collect record** step writes.            |
| `_corpus` / `_coverage`              | The **Corpus search** step, which builds the coverage object. |
| A step's `outputVariable`            | The step itself, when it produces its result.                 |

What remains are genuine constants — a search-round budget, a threshold. Those belong in the Start step's **defaults**, not in a transform step at the top of the graph: they are settings for the run, not work the workflow performs.

### When one item fails

By default a loop stops at the first round that fails, which is right for a sequence where each round builds on the last. It is wrong for a pass over a corpus: a single file in an unsupported format — a zip among the PDFs — would end the run with every remaining document unread.

Set `onItemError: "skip"` on such a loop, and name a `recordFailuresInto` path so the skipped items are visible rather than silently missing from the counts:

```json
{
  "id": "analyse-documents",
  "type": "loop",
  "config": {
    "mode": "forEach",
    "array": "_corpus",
    "itemVariable": "_currentDoc",
    "countInto": "_coverage.processed",
    "onItemError": "skip",
    "recordFailuresInto": "_coverage.failed"
  }
}
```

`countInto` counts only rounds that completed, so processed and failed together account for every item. All four shipped per-document loops are configured this way. The editor exposes it as **If a round fails**.

### Progress notes on any step

Any step can announce itself in chat while it runs. Add a `progress` object to its config instead of putting a separate announcement step in front of it:

```json
{
  "id": "fetch-doc",
  "type": "tool",
  "config": {
    "toolId": "iFinder_getContent",
    "progress": { "message": "📄 Loading {{_loopHuman}} / {{_loopTotal}} — \"{{_currentDoc.displayName}}\"" }
  }
}
```

| Field     | Description                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `message` | Required. The text to show, with `{{...}}` templates resolved against workflow state (including loop variables and the named item). |
| `when`    | Optional condition (`$.data.…`). The note is skipped when it evaluates false, which is how a step announces itself only in some rounds. |
| `status`  | Optional status label carried on the emitted event (default `running`).                                                        |

`message` may be a plain string or a localized object — `{ "en": "…", "de": "…" }` — resolved against the language the run was started in, like every other author-written string in a workflow. A German-only note would otherwise be shown verbatim to an English reader. The editor's **Progress note** field offers the same **+ i18n** control as the other localized fields.

The note is emitted just **before** the step runs, both for top-level steps and for steps inside a loop body. It is shown even when the step itself sets `chatVisible: false` — that combination is the point: hide the mechanical step, show the one line that means something to the reader. The editor exposes the note as **Progress note** at the bottom of every step's form.

`stellungnahmen-review-ifinder-v2` uses both variants: `fetch-doc` always announces the document it is about to load, while `extract-evidence` carries a `when`-guarded note that only appears for documents whose full text had to be truncated.

The standalone `progress` node type still exists and is unchanged — use it for an announcement that is not tied to a particular step, such as a phase heading between two blocks of work.

### Parallel mode caveat

With `concurrency` greater than 1, each iteration runs against a **snapshot of the pre-loop state**. State updates made inside the body (e.g. a body node's `outputVariable`) are **not propagated** across iterations or back into the workflow — only the results collected into the loop's `outputVariable` (and step logs) survive. This keeps parallel runs deterministic. Use sequential mode (`concurrency: 1` or omitted) when later iterations must see state written by earlier ones.

### Consuming the collected results

Downstream nodes reference the collected array like any other state variable. For prompt-node bodies, iterate the entries and use their `content` field:

```text
{{#each sectionAnalyses}}
---
{{this.content}}
{{/each}}
```

### Inline bodies

The previous way of defining a loop body inline as `config.body` (an array of node definitions inside the loop node's config) remains fully supported. When `config.body` is non-empty it takes precedence; otherwise the body is resolved from the container children.

### Shipped example: `topic-deep-dive`

The default workflow **Topic Deep Dive** (`server/defaults/workflows/topic-deep-dive.json`) is the reference example for loop containers: the user enters a topic, an outline prompt produces `outline.sections` (3–6 section titles via a structured-output schema), a loop container iterates the sections with `concurrency: 2` — its child prompt analyzes one `{{_loopItem}}` per iteration — and a final prompt composes the collected `sectionAnalyses` into a report.

### Modernized example workflows

Several default workflows now ship in a second, container-based variant alongside the original. They do the same work, but replace the old cursor idiom (a cursor variable, a decision node and a back-edge) with visual loop containers, which makes them far easier to read and edit on the canvas. Each variant is a separate workflow with its own ID; the originals remain available unchanged.

| Workflow                           | Loop containers used                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stellungnahmen-review-v2`         | One `forEach` container over the uploaded documents (`itemVariable: _currentDoc`), two steps long: extract evidence, then record it. The counter and the announcement are loop and step options. |
| `stellungnahmen-review-ifinder-v2` | Two containers: a `while` container running up to three search-refinement rounds (counting them via `countInto`), and a `forEach` container per document — fetch, extract, record — that announces each load and flags truncated ones with a `when`-guarded note. Seven steps at the top level, none of them plumbing. |
| `corpus-analysis-direct-v2`        | One `forEach` container over the search result set (`_corpus`) — the flat completeness pattern: one search, cycle over results.                                                 |
| `corpus-analysis-decomposed-v2`    | **Nested**: a `forEach` container per planned sub-question (`_subQuestion`), containing a second `forEach` container per document of that sub-question's search (`_currentDoc`). |
| `iterative-research-auto-v2`       | One `while` container for the think → research → refine cycle, with a conditional sibling edge that ends the round before the researcher once the thinker reports completeness. |

Like all defaults, these files live in `server/defaults/workflows/` and are copied into `contents/workflows/` at the next server start when missing.

All of them run **sequentially** — none sets `concurrency`. Each round accumulates shared state (collected evidence records, the coverage counter, the merged corpus), and as described under **Parallel mode caveat** above, body state updates are not propagated in parallel mode. Raising `concurrency` on these loops would silently discard that accumulated state.

## Projects in a workflow

A workflow reads knowledge from **projects** (Admin → Projects, and the projects users keep) the
way an app does (see [Projects](projects.md) for items, modes and settings). Three things bring a
project into a run:

- **Links.** The workflow's `projects` list, with the same shape as on an app: a project id, or
  `{ "id", "mode", "write" }`. `mode` is `context` (the text goes into the prompt), `tools` (the
  model searches it with `knowledge_search`, `knowledge_read` and `knowledge_list`) or `auto`
  (loaded in full while it fits the budget, searched otherwise). A prompt, planner or verifier
  step may carry its own `config.projects`, which replaces the workflow's list for that step. The
  rendered block replaces `{{projects}}` in the step's system prompt, or is appended when the
  placeholder is absent.
- **An input of type `project`.** A start-step input variable with `"type": "project"` lets the
  person who starts the run pick a project they may use; the run dialog shows a picker. The id
  lands in state like every other input (`$.data.<name>` / `{{<name>}}`), the project joins the
  links of every step in mode `auto`, and the three project steps below accept the reference as
  their `project` — including the tasks a planner step generates. The server refuses a run whose
  project input names a project the caller may not use. A run started from a chat puts the
  message into the first text input, never into a project input. A project input cannot be named
  `input`: a chat run passes its message under that name, so the editor flags it and the server
  refuses to save it.
- **The project steps.** They name a project directly or through a reference, and reach it with
  the running user's rights. An admin project chosen from the list in the editor also gets a
  read-only link in the step's own `projects` (`{ "id": "faq", "mode": "auto", "write": false }`),
  so whoever may run the workflow reaches it and the project lists the workflow as a dependency;
  a link the step already has to that project is kept as it is. A typed id or a `$.data`
  reference adds no link.

### Project steps: list, read, write back

| Step              | Config                                                                                                                                                         | Output                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `project-items`   | `project`, `filter` (`kinds`, `status` — default `ready` and `stale` —, `pinned`, `origin`), `limit` (default 500), `outputVariable` (default `_projectItems`) | The matching documents as a list in `outputVariable`; the step output adds `count` and `total`.  |
| `project-read`    | `project`, `document` (an item id, usually `$.data._loopItem.id`), `section`, `maxChars`, `outputVariable` (default `_projectDocument`)                       | `{ project, document, name, text, chars, retrieval, doc }`.                                       |
| `project-write`   | `project`, `name`, `text`, `contentType` (default `text/markdown`), `pinned`, `wait` (default true), `outputVariable` (default `_writtenDocument`)              | The stored document, with provenance `written` and the run (`executionId`, step id) that wrote it. |

`name` and `text` of a write accept `$.data.<var>` references and `{{…}}` templates over the
state; inside a loop `{{item.name}}` is the current item. Only the configured template is
rendered: a value it inserts (such as a model's answer holding `{{…}}`) is stored as it is, never
rendered again. A document that fits the read budget
comes back whole whatever `section` says; a longer one is cut to the section, and the
`retrieval` field says which happened. A longer document without a `section` fails the step
with `SECTION_REQUIRED` (and with `SECTION_NOT_FOUND` when the section is not in it) rather
than passing on its outline as its text: name a section or raise `maxChars`.

Together with a loop container the three steps make the common shape "one memo per document":

```json
{ "id": "list", "type": "project-items",
  "config": { "project": "$.data.case", "outputVariable": "docs" } },
{ "id": "each", "type": "loop",
  "config": { "mode": "forEach", "array": "$.data.docs", "itemVariable": "_doc", "onItemError": "skip" } },
{ "id": "read", "type": "project-read", "parentId": "each",
  "config": { "project": "$.data.case", "document": "$.data._doc.id", "outputVariable": "page" } },
{ "id": "summarize", "type": "prompt", "parentId": "each",
  "config": { "prompt": "Summarize:\n\n{{page.text}}", "outputVariable": "memo" } },
{ "id": "store", "type": "project-write", "parentId": "each",
  "config": { "project": "$.data.case", "name": "Memo {{item.name}}", "text": "$.data.memo" } }
```

**Who may write.** A `project-write` into a user project needs the running user to be its owner
or an editor. An admin project takes writes only through a link that says so: `{ "id": "faq",
"mode": "tools", "write": true }` on the workflow (or on the step's own `projects`); a read-only
step link to the project does not take away the workflow link's grant. There is no
chat tool that writes into a project: a write happens in a step the author placed, with the
run recorded as the document's provenance. A failed step reports the reason as its error code
(`PROJECT_NOT_FOUND`, `FORBIDDEN`, `ITEM_NOT_FOUND`, `INVALID_REF`, `SECTION_REQUIRED`,
`SECTION_NOT_FOUND`, or the ingest error such as
`SCAN_REJECTED` or a quota).

Agent profiles carry the same `projects` list; it reaches every prompt step of the generated
workflow, and an agent writes back through a `project-write` step of its workflow.

## The output of a workflow

Every workflow ends with an output. Each **end step** has an **Output**, the answer of the
workflow: it is what a chat shows as it is, and what an API, MCP or A2A caller receives. There is
nothing to select and nothing that is guessed. An end step can pass on more next to it, such as
variables or metadata, but that is additional information; the answer is always its Output.

```json
{
  "id": "end",
  "type": "end",
  "config": { "output": "finalReport", "outputVariables": ["topic", "finalReport"] }
}
```

In the visual editor the Output is the first field of the end step, with the variables that reach
the step as suggestions. The step's card says **No output set** while it has none.

`output` is one of:

| Form                      | Example                 | The output is                                    |
| ------------------------- | ----------------------- | ------------------------------------------------ |
| A variable                | `finalReport`           | the variable, as it is                           |
| A path into a variable    | `report.markdown`       | the field                                        |
| A state path              | `$.data.finalReport`    | the value at that path                           |
| A single `{{variable}}`   | `{{findings}}`          | the variable, as it is (same as the first row)   |
| A text with variables     | `Done: {{count}} items` | the text, built from the variables               |
| An object of those        | `{ "topic": "topic", "report": "finalReport" }` | a JSON object with those fields |

- **JSON stays JSON.** A variable, a path or a single `{{variable}}` keeps its type: an object stays
  an object and a list stays a list. Only a text with more in it than one variable is text.
- **An object gives a JSON object.** Each field is a variable, a path, a state path or a text with
  variables, resolved like a text output, and may itself be an object. A field whose variable was
  never set is left out, as a listed variable always was. In the visual editor choose **Several
  fields** under the Output and give each field a name and a value.

  ```json
  { "id": "end", "type": "end", "config": { "output": { "topic": "topic", "report": "finalReport" } } }
  ```

- **It is required.** A workflow with an end step without an output is refused when it is saved,
  and a run that reaches such a step fails with a message that names the step.
- A variable that was never set (a branch that did not run) gives an empty output, not an error.
- An end step's own `outputFormat` shapes what is passed on next to the answer, never where the
  answer is: it is always the `output` of the result. `json` (the default) passes the answer and
  the additional information, `raw` the answer alone as it is, and `text` the answer alone as text
  (a JSON answer is written out).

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

The answer needs no setting here: it is the Output of the end step. The workflow page warns about
a workflow that is assigned to apps but not available in chat, and about an end step without an
output.

A workflow called from chat always shows its answer as it is: the app's model does not rewrite it.

The visual editor keeps the block as it is when it saves, but has no fields for it: the **Chat
integration** link in its header opens the workflow page. With unsaved changes on the canvas,
the editor asks first whether to leave without saving.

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

### Upgrading

Migration V166 gives every end step of an existing workflow an `output` and removes
`chatIntegration.primaryOutput`, which no longer exists, and `chatIntegration.passthroughResult`,
which no code ever read. For an end step without an `output` it takes, in this order:

1. the `primaryOutput` of the workflow (translated through the `outputMapping` of an end step that
   has one);
2. the first of `finalReport`, `report`, `content`, `output`, `result`, `summary`, `text` and
   `message` that the end step passes on. This is what the chat looked for before;
3. for the workflows that ship with iHub, the answer the migration knows for the few that name it
   differently (`answer`, `draft`);
4. otherwise an object of what the end step passes on, one field per variable:
   `{ "topic": "topic", "findings": "findings" }`. A workflow that passed on several variables and
   named none of them as its answer used to give them all as one JSON object, and it still does.
   The migration logs these end steps; name the single answer in the workflow editor if you want to.

The variables of an end step that passes on everything are the ones the steps of the workflow
define, as the visual editor lists them: the output variable of a step, what a transform sets, the
counter of a loop, the values a start step defaults, and so on. A path that starts at the run
state (`$.executionId`, `$.data.x`) keeps its meaning; one that starts at nothing (`$.finalReport`)
never found anything and names the variable.

Some end steps cannot be decided: one that passes on nothing that can be named, one that maps a key
to a literal instead of to a `$.` path (also when that key is the `primaryOutput`), and one that
passes on everything of a workflow with a planner, a memory or inbox finalizer or a quote
validator, whose variables cannot all be listed. They are listed in the server log and left
without an output. The workflow keeps loading, a run that reaches that step fails with a message
that names it, and it cannot be saved until you set the step's Output in the visual editor.

What callers receive changes in one way: for MCP and A2A, a JSON answer now arrives as JSON
(`structuredContent`, a `data` part) next to the text, and the answer is the Output only, not the
run around it.

## What a step can use: integrations, platform tools, web search

A step has no tool list (removed in #3275). A prompt (agent) or verifier step, an agent profile and a
planner's `taskTemplate` say what the model may call with three fields:

| Field | Meaning |
| --- | --- |
| `integrations` | Installed integrations the step binds, as an app does: `{ "ifinder": { "actions": ["search"] }, "type:web-search": {} }`. The group's grant of the installation applies, as in a chat. |
| `webSearch` | `true` gives the step web search: native search where the model runs it, else the search tool of the first web search engine the user may use. |
| `systemTools` | Platform tools of workflows and agents (`write_artifact`, `read_memory`, `write_memory`, `read_inbox`, `write_inbox`, `create_task`, `list_tasks`, `mark_task_done`, `evidence`, `read_url`): plain tools, not integrations. |

A planner picks, per task, from what its template offers (the integration keys, the platform tools and
`webSearch`). A `tool` step still names one action by its tool id (`toolId`). Migration V230 rewrote
existing `tools` lists into these fields.

## Integration scopes in a node

A prompt (agent) step or a tool step can bind its integration tools to a scope:
the iFinder search profile its `iFinder_*` calls search, or the scope of an
installed integration's actions. Set `integrationScopes` in the step's
`config`, `{ "<integration id>": "<scope id>" }`, with each value fixed or read
from the workflow state, usually a workflow input:

```json
{ "id": "search", "type": "tool",
  "config": {
    "toolId": "iFinder_search",
    "parameters": { "query": "$.data.question" },
    "integrationScopes": { "ifinder": "contracts" } } }
```

```json
{ "id": "research", "type": "agent",
  "config": {
    "integrations": { "ifinder": { "actions": ["search", "getContent"] } },
    "integrationScopes": { "ifinder": "$.data.searchProfile" } } }
```

- The engine hands the scopes to every tool call of the step after the tool's
  arguments, as a chat does: the model, or a tool step's `parameters`, cannot
  pick another profile. An agent step is told the profile is fixed and is not
  offered `iFinder_listProfiles`.
- When the step runs, the scopes are checked as the user the run belongs to,
  against what each integration offers them. A scope they may not use, or one
  of an integration that is not installed and enabled, **fails the step** with
  `INTEGRATION_SCOPE_NOT_ALLOWED` and a message naming the scope, even for an
  `optional` tool step; nothing is searched elsewhere. A profile the iFinder
  installation pins replaces the one named.
- A `$.data.…` reference that resolves to nothing (an optional input left
  empty) leaves that integration unscoped, as a step without the setting is:
  its tools search the default profile, or the one the model names after the
  usual checks.
- A run started by a [schedule or webhook](#when-a-workflow-runs-by-itself) acts
  as the trigger's owner, so its scopes are checked for that person (for a
  trigger without an owner, the `system` principal).

## When a workflow runs by itself

<a id="schedule-triggers"></a>

A workflow runs by hand, from **Workflows**. It can also run by itself: on a schedule, when
another system calls its webhook, or when a new mail arrives. You set this under **When it runs**,
below the steps in the workflow editor.

![When it runs in the workflow editor, with a daily schedule and a webhook](assets/screenshots/releases/workflow-triggers.png)

- **On a schedule**: pick every hour, every day, every weekday or once a week, a time and a time
  zone. **Custom** takes a cron pattern (`minute hour day-of-month month day-of-week`).
- **When another system calls it**: save the workflow, then select **Create secret**. The secret is
  shown once. The other system sends a `POST` with a JSON body to the address shown and signs the
  body with the secret: the header `X-Hub-Signature-256` holds `sha256=` and the HMAC-SHA256 of the
  body. The body becomes the input of the run. **New secret** replaces the secret; the old one stops
  working at once.

A webhook without a secret refuses every call. No read of a workflow returns a secret: the
workflow API returns `hasSecret` instead.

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
   | `mailAttachments` | The names of the attached files, not their content |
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
> action that changes something.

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

Every webhook call, personal or not, also counts against the general API limit per address
(**Admin → Security → Rate limits**, `rateLimit.publicApi`), because it comes without a sign-in.
Top-level keys of the body that start with `_` are dropped before the run starts: the engine keeps
its own fields under such names.

## Ask a Person steps

An **Ask a Person** (`human`) step pauses the run until someone picks one of its options. In the step's panel, each option has a value (what later steps and branch conditions see) and a label per language; switch the language tab above the label to edit it in another language without touching the others.

A step needs at least one option: without one nobody could answer it, so the panel flags it and saving is refused with the step's name. A new step from the palette starts with one **Continue** option. A step with no options list at all (in the JSON) offers a single **Continue** too.

Who answers: the person who started the workflow, on the run's page. A member of the [Governance group](governance.md) can read the step in the list of pending interactions (`GET /api/interactions/pending`; no page shows that list across runs since the Agent Factory's **Pending Approvals & Questions** page was removed, so a step a trigger-started run waits on is found on its run's page under **Workflows → Executions**), and an admin reads and answers it only when the run belongs to no person (a workflow that a trigger started) or when the step names approver groups; then the members of those groups answer too. An admin who answers a step of a workflow another user started gets `403 FORBIDDEN`: the run continues with the rights of the person who started it, so nobody else gives the answer. See [Run Ledger → Who may do what with a run](run-ledger.md#who-may-do-what-with-a-run).

When the run is cancelled, its open questions and approvals are cancelled with it and leave the list of pending interactions.

## Who a run acts as after an answer

A workflow paused on a `human` node (or a question or a [tool approval](tool-approval.md)) continues
as the principal it started with — the user who started it — never as the person who answered: an
approver group can hold many people, and none of them becomes the run's identity (their groups and
connected accounts are not used). Who answered is recorded on the interaction's answer
(`answer.approver`) and in the execution's answer log. A run started before this was recorded fails
with `EXECUTION_PRINCIPAL_UNKNOWN` when it is resumed and has to be started again. Details:
[Tool Approval → Who a workflow acts as after an answer](tool-approval.md#who-a-workflow-acts-as-after-an-answer).

## Execution records and retention

Every run of a workflow leaves two records behind, and until this release
nothing ever deleted either of them on a timer.

| Record          | Where it lives                                                                                                | What reads it                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| The **state**   | the `workflow-state` namespace — on the filesystem provider `contents/data/workflow-state/<executionId>.json`  | the execution detail page, a resume from checkpoint, the orphan sweep  |
| The **summary** | the `runs` namespace, owned by the user who started the run                                                     | *My Executions*, the admin execution list and its counts               |

The state is the expensive one: it carries the whole workflow definition and
every node result, so one finished run is tens to hundreds of kilobytes. Both
records used to be removed only by **Delete** on an execution — and a
sub-workflow (`wf-child-…`) has no delete button at all, so those simply
accumulated for the life of the installation.

Both records are shared across workers now rather than per-process, which is a
visible improvement of its own: with more than one worker (four by default) an
execution started on one worker could be missing from *My Executions* when the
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
