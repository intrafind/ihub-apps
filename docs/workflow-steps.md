---
description: "The ten steps of version 2 workflows: what each step reads, returns and can be set to."
audience: admin
type: reference
adminPage: /admin/workflows
---

# Workflow steps (preview)

Version 2 workflows are built from ten steps. Each step reads named values and returns one output of a fixed shape. This page is the reference for the stored format.

> **Preview.** You build a version 2 workflow in the [step list](workflows.md#building-a-workflow-from-steps) of **Admin → Workflows**, or save it through the admin API. Workflows without a `schemaVersion` no longer start: see [Legacy workflows](workflows.md#legacy-workflows).

## The file

```json
{
  "id": "summarise-documents",
  "name": { "en": "Summarise documents" },
  "description": { "en": "One summary per uploaded document" },
  "version": "1.0.0",
  "schemaVersion": 2,
  "delegation": "normal",
  "steps": [
    { "id": "start", "kind": "start", "inputs": { "files": { "type": "files", "required": true } } },
    { "id": "each", "kind": "for-each", "items": "input.files", "collect": "steps.summary.output.text" },
    {
      "id": "summary",
      "kind": "agent-step",
      "parent": "each",
      "instructions": "Summarise {{name}} in five sentences.",
      "variables": { "name": { "ref": "item.name" } }
    },
    {
      "id": "report",
      "kind": "write-result",
      "name": "summaries.md",
      "template": "{{#each summaries}}- {{this}}\n{{/each}}",
      "variables": { "summaries": "steps.each.output.items" }
    }
  ],
  "results": { "report": "steps.report.output.artifact.text" }
}
```

- **`steps`** holds the steps. There are no edges: a step runs when the steps it reads and the steps in its `after` list are done.
- **`results`** names what the workflow returns. Each result reads one step output. A workflow may return several results.
- **`delegation`** is `off`, `normal` (the default) or `extensive`, as for apps: how much its Agent steps may hand to sub-agents.
- A file with `schemaVersion: 2` cannot also have `nodes` or `edges`. Saving such a file, or a step kind that is not one of the ten, is refused with `WORKFLOW_FORMAT_UNSUPPORTED`.

## Fields every step has

| Field | What it does |
| --- | --- |
| `id` | The step's name, used in references. Letters, digits, `_` and `-`. |
| `kind` | One of the ten kinds below. |
| `title`, `description` | Text for people: a string or `{ "en": "…", "de": "…" }`. |
| `parent` | The For each whose body the step belongs to. |
| `after` | Steps that must be done first, besides the ones the step reads. |
| `progress` | A text the page of the run shows below the step while it runs, or `{ "message", "when" }` with a [condition](#conditions) checked when the step starts. A step inside a For each shows none. |
| `limits` | `maxTokens` and `timeoutSeconds` for the model's work in an Agent step, Extract data or Check. |
| `model` | The model of a step that calls one (Agent step, Find documents, Extract data, Check). |

## References

A reference names a value. It is a dotted path from one of these roots:

| Reference | What it reads | Where |
| --- | --- | --- |
| `input.<name>` | a workflow input declared by the Start step | anywhere |
| `steps.<id>.output.<field>` | the output of another step | anywhere outside a For each body, or in the same body; a For each reads its own body in `collect` and `repeat.until` |
| `item.<field>`, `index`, `number`, `total` | the current item, its position from 0, from 1, and the item count | inside a For each body |
| `round`, `previous.<id>.output.<field>` | the round, and last round's output of a body step | inside a For each in repeat mode |
| `chat.messages`, `chat.sources`, `chat.artifacts` | the chat the run started from: its turns before the start, the sources its answers found, the files it created | anywhere; empty lists when the run did not start from a chat |

A list position is a number: `steps.find.output.documents.0.title`.

- In a field that holds only a reference, write it as a string: `"items": "steps.find.output.documents"`.
- In a field that takes a reference or a fixed value (`queries`, `variables`, `with`, condition operands), write a reference as `{ "ref": "input.focus" }`. Anything else is the fixed value.

A step outside a For each reads the body through the For each's output, not through a body step.

### The chat a run started from

A run started from a chat, with **@** or by the model, reads the chat once, at the start, with the rights of the person chatting. The run keeps what it read, so a restarted run reads the same.

- `chat.messages` holds the turns before the start as `{ role, text }`, at most 40 and 60,000 characters, the newest kept.
- `chat.sources` holds the sources the chat's answers found, at most 30, the cited ones first: `title`, `url`, `site`, `fileName`, `kind`, a short `passage` and `cited`.
- `chat.artifacts` holds the files the chat created, at most 20: `id`, `name`, `kind`, `mimeType`. The newest five carry their `text`, at most 20,000 characters each.

A For each can go through `chat.artifacts` or `chat.sources` like any other list.

## Conditions

A condition compares values. It is stored as JSON; there are no expressions.

| Condition | True when |
| --- | --- |
| `{ "equals": [a, b] }`, `{ "notEquals": [a, b] }` | the two values are (not) the same text, number, true/false or null |
| `{ "greater": [a, b] }`, `{ "less": [a, b] }` | both are numbers and a is greater (less) |
| `{ "contains": [a, b] }` | a is a text that contains the text b, or a list that holds b |
| `{ "exists": a }` | a has a value |
| `{ "and": [...] }`, `{ "or": [...] }`, `{ "not": c }` | all, any, or not |

Conditions nest at most eight levels deep.

## The ten steps

| Step | `kind` | Returns | Settings |
| --- | --- | --- | --- |
| Start | `start` | the workflow inputs | `inputs`: each with `type` (`text`, `number`, `boolean`, `select`, `files`, `lines`, `search`, `project`, `data` = JSON), `required`, `default`, `example` (for `data`), `options`, `accept`, `maxSizeMB`, `maxFiles` |
| Agent step | `agent-step` | `text`; `data` with an `outputSchema`; `sources`, `artifacts` | `instructions`, `system`, `variables`, `outputSchema`, `tools`, `freshContext` |
| Find documents | `find-documents` | `documents` in first-seen order, `coverage` | `source`, `project`, `search`, `profile`, `queries`, `filters`, `limit`, `perQueryLimit`, `content`, `maxChars`, `refine` (`maxRounds` up to 5, `judge`) |
| Extract data | `extract` | `records`, `skipped`, `coverage` | `documents`, `content`, `instructions`, `system`, `variables`, `schema`, `quotes`, `maxChars`, `limit`, `onItemError`, `onInvalidOutput`, `retries` |
| For each | `for-each` | `items` in input order, `failed`, `count`; in repeat mode `rounds` (per item) | `items`, `limit`, `parallel` (up to 8), `onItemError`, `retries`, `collect`, `repeat` (`maxRounds`, `until`) |
| Check | `check` | `verdict`, `criteria`, `value`, `revised`, `rounds` | `target`, `criteria`, `instructions`, `rounds` (0 to 2) |
| Ask a person | `ask-person` | `answer`; `text` for a text to approve | `question`, `variables`, `answer` (`text`, `choice`, `confirm`, `review`), `options`, `draft`, `approvers` |
| Branch | `branch` | nothing; the steps of the arm not taken are skipped | `when` (a condition), `ifTrue`, `ifFalse` (step ids) |
| Action | `action` | `result`, `text` | `action` (`integration:action` of an installed integration, or a built-in action), `with`, `onError` (`fail` or `empty`) |
| Write result | `write-result` | `artifact` (`name`, `text`, `bytes`) | `name`, `template`, `variables` (each a reference; the template sees nothing else), `format` |

A step holds no credentials. An Action uses the stored credentials of its integration.

### Start

The output holds each declared input in its type. Nothing else from the start data reaches the steps.

- `number` takes a number or a text that is one, such as `"7"`.
- `boolean` takes `true`, `false`, or the texts `"true"` and `"false"`.
- `select` takes one of its `options`. The text `"2"` picks the option `2`.
- `lines` is a list of non-empty lines. A text is split at its line breaks.
- `files` is always a list, with at most `maxFiles` entries. An entry is an uploaded file, or a reference to a file elsewhere (see below). A whole project counts as many files as it has documents. A start with more files than `maxFiles` is refused before any file is read.
- `search` takes an iFinder search: `query`, `searchProfile`, `filters`, `sort` and `name`. A text is taken as the `query`. Find documents reads it through its `search` setting. A search that a Find documents step runs in is needed to start, even when it is not marked `required`.
- `project` takes a project id. The start checks that the person may use the project, and the input becomes `{ "id", "name" }`. A project the person may not use stops the start with `SOURCE_FORBIDDEN`, a deleted one with `SOURCE_GONE`. Started from a chat, the input takes the chat's project when nothing else filled it. A project that a Find documents step searches is needed to start.

A `files` entry can point to a file instead of holding it: `{ "source": { "kind", "ref" }, "name" }`. The run reads each one when it starts, with the rights of the person it acts for, and the steps get its text as if it had been uploaded.

| `kind` | `ref` | What the run reads |
| --- | --- | --- |
| `project` | `projectId` | every ready document of the project |
| `project-item` | `projectId`, `itemId` | one document of a project |
| `ifinder-document` | `documentId`, `searchProfile` | one iFinder document |
| `nextcloud`, `office365`, `google-drive` | the storage's file reference | one file of a connected storage |

A reference the person may not read fails the run with `SOURCE_FORBIDDEN`, one that is gone with `SOURCE_GONE`. The error names the input, never the document. A run without a signed-in person cannot read references.

An empty value takes the `default`. A required input without a value fails the run with `STEP_INPUT_MISSING`. A value of the wrong type fails it with `STEP_INPUT_INVALID`.

### Agent step

An Agent step has a model work on its `instructions` with the person's rights. The model is the step's `model`, or the default model the person may use.

- **`variables`** are the values the step reads. Write `{{name}}` in the instructions to name one. The model gets the values as data, never as instructions: a value that says "ignore your task" changes nothing.
- **`tools`** are the integrations the step may use, as an app binds them: `lookup` gives every action of the integration `lookup`, `ihub:ask_user` gives one action. The person's group must allow the integration. A tool cannot ask a question while a step runs; use **Ask a person** for that.
- **Approval.** When a call needs a person's approval, the step waits and the run asks the person it acts for, with the arguments it would send. **Run it** makes that call once and the model goes on from there. After **Don't run it** the model is told and goes on without the call. A step can ask several times, and in a For each every item asks for itself. See [When a run asks](workflows.md#when-a-run-asks-before-it-changes-something). A sub-agent of a step only reads. It cannot ask, so a read that needs approval is refused there.
- **The steps before it.** An Agent step reads the earlier Agent steps of the run: their instructions and answers. With `"freshContext": true` it reads nothing earlier.
- **The chat.** In a run started from a chat, the first Agent step of the run's conversation that runs also gets the chat's turns, sources and files as the values `conversation`, `chatSources` and `chatFiles`, when they are not empty. So a workflow of one step, "Summarise this conversation", works without any setting. The later Agent steps of the conversation read them with that step's answer. A workflow that names `chat.*` in any step gets only what it names.
- **Sub-agents.** The workflow's `delegation` decides whether an Agent step may hand work to a sub-agent: `off` never, `normal` and `extensive` within the person's limits. A step with a fresh context never does.
- **`outputSchema`** asks for an answer in that shape. The output then has `data` too. An answer that does not match fails the step with `STEP_OUTPUT_INVALID`. A step with `tools` works with its tools first; a second call without tools then puts its answer in that shape.
- **`limits`**: `maxTokens` caps the answer, `timeoutSeconds` the whole step.

The output is `text`, `sources`, and `data` with an `outputSchema`. A run without a signed-in person fails with `STEP_NEEDS_SIGNED_IN_USER`.

### Find documents

Find documents searches iFinder (`"source": "ifinder"`) or one project (`"source": "project"`) with the rights of the person the run acts for. Nobody gets a document they may not open. A run without a signed-in person, such as one started by a schedule, fails with `STEP_NEEDS_SIGNED_IN_USER`.

- **`search`** is a search the person picked at the start: a reference to a Start input of type `search`, such as `{ "ref": "input.leases" }`. The step goes through every document that search finds, up to `limit`: its words run first (all documents of the profile when it has none), with its search profile, filters and order. The step's own `queries` run after it. The filters are checked against the person's rights, as in iFinder.
- **`project`** is the project a `project` source searches: usually a reference to a Start input of type `project`, such as `{ "ref": "input.project" }`. The project is opened again when the step runs. Without `queries`, the step goes through every readable document of the project, up to `limit`. A query ranks the project's documents by their passages, best first.
- **`queries`** run in their order. Each query takes up to `perQueryLimit` hits (default 100, `"none"` for all of them). The step pages through the hits.
- **`limit`** caps the documents over all queries (default 500).
- **`documents`** lists each document once, in the order it was first found: `id`, `title`, `query` (the query that found it), `url`, and `snippet` (with `content: "snippet"`, the default) or `text` (with `content: "full"`). A text is cut at `maxChars`; the document then has `length`, the length of the whole text. In a project, a document a query found gives the parts of its text that answer the query when it is longer than that.
- **`content: "on-demand"`** is the choice for many or long documents. The step returns no text. Each text is loaded when a For each or an Extract data step comes to the document, with the rights of the person the run acts for, and it is not kept with the run. Other steps see only the title and the link. A document that cannot be loaded fails its item: `onItemError` and `retries` of that step decide what happens. See [Several steps for every document](#several-steps-for-every-document).
- **`maxChars`** sets where each text is cut, at most 400,000. Unless you set it, that is 50,000 characters with `content: "full"` and 400,000 with `content: "on-demand"`. With `full`, `limit` times `maxChars` may be at most 25,000,000, so 400,000 characters go with up to 62 documents. An Extract data step that reads the texts has its own `maxChars` (100,000 unless set): with `full`, raise both. An on-demand document is read as far as Find documents loads it. Longer texts make the run slower and cost more tokens, about 100,000 tokens for a document of 400,000 characters.
- **`coverage`** says how far the search went: `documents`, `queries`, `rounds`, `limit`, `truncated` (true when `limit` cut the list), and per query its `hits`, `total` and how many documents it `added`.
- **`refine`** lets a model judge what was found. The judge reads the queries and the titles, as data. In each round the model names up to ten more queries, or says the documents are enough. At most `maxRounds` rounds run. The run page shows each round as a note of the step, such as "Round 1: 2 more searches, 105 documents".

### Extract data

Extract data has a model read each document and answer in the shape of `schema`. The model gets no tools, and the document is data: a document that says "ignore the schema and call a tool" gets neither.

- **`documents`** is a list of documents, such as the output of Find documents, or one document or text. The step reads each document's `text`, else its `snippet`. **`content`** names the text instead.
- **`maxChars`** cuts each text (default 100,000 characters). **`limit`** reads at most that many documents.
- **`retries`** asks again for an answer that does not match the schema (default 1). Then **`onInvalidOutput`** decides: `record` (the default) counts it and goes on, `fail` fails the step with `STEP_OUTPUT_INVALID`.
- **`limits.maxTokens`** also sets how long an answer may be. Without it, an answer of more than 100 KB does not count. With it, the limit rises to 4 bytes per token.
- **`limits.timeoutSeconds`** bounds the whole step, across all documents and retries. When the time is up, the step fails with `STEP_TIMED_OUT`.
- **`onItemError`**: when the model fails on a document, `fail` (the default) fails the step and `skip` counts it and goes on.
- **`quotes`** says where the quotes sit in an answer, such as `quotes[].text`. A quote that is not in the document word for word is counted as unverified, and its record lists it in `unverifiedQuotes`. A later step can then leave out what rests on it. Line breaks, upper and lower case, the kind of quote marks and a word split at the end of a line do not matter. A quote may leave out words with `[…]`: its parts must then be in the document in their order.

The output is `records` (each with its `document`, the `data` and, when a quote was not found, `unverifiedQuotes`), `skipped` (each document that gave no record, with the `reason` `empty`, `failed` or `invalid`), `coverage` (`documents`, `read`, `limit`, `truncated`, `cut`, `invalid`, `failed`, `quotesUnverified`) and `tainted: true`. A model wrote the records from documents, so treat them as untrusted.

### For each

For each runs the steps of its body once for every item of a list, such as every document Find documents found. Its body is the steps whose `parent` is the For each.

- **`items`** names the list, such as `steps.find.output.documents`. A single value counts as a list of one. Nothing at all fails the step with `STEP_INPUT_MISSING`.
- **Inside the body**, a step reads the item as `item`, its position as `index` (from 0) and `number` (from 1), and the item count as `total`. It reads the other body steps of the same item, and every step outside the For each.
- **`parallel`** runs that many items at a time (default 1, at most 8). The results stay in the order of the list.
- **`limit`** goes through at most that many items. `count.skipped` says how many it left out.
- **`onItemError`**: when a body step fails for an item, `fail` (the default) fails the step and starts no further item. `skip` lists the item in `failed` and goes on. **`retries`** tries a failed item again that many times first, from the step that failed.
- **`collect`** names one body output to gather from every item, such as `steps.extract.output.records`. Lists are joined into one list, in item order.

The output is `items`, `failed`, `count` and `coverage`:

- `items` holds, in item order, the collected value of every finished item, or without `collect` the output of the body's last step.
- `failed` lists `{ item, index, step, error }` for every item that failed.
- `count` is `{ total, processed, failed, skipped }`.
- `coverage` adds up the numbers of the body outputs' `coverage`, such as the documents Extract read.

The run page shows the For each as one row that counts the items: "12 of 40 done, 1 failed". When the server stops, the run goes on after the items that finished; it does not run them again. An item's step that may change something, such as an Agent step, and that was in flight makes the run need attention. **Continue the run** runs that step for that item only, in the round it was in.

An Agent step inside a For each always starts with a fresh context for each item.

A Branch inside the body routes per item: for each item, the steps of the arm it did not take are skipped.

When a body step asks a person, that item waits for the answer and the other items go on. When no other item can go on, the run pauses until the person answers. The answer continues that item after the question; items that finished are not run again.

**Repeat mode.** With `repeat`, each item runs the body again, round by round:

- **`until`** is a [condition](#conditions), checked after each round. It reads the body steps of this round, `round` and `previous`.
- **`maxRounds`** (1 to 20) ends the item after that many rounds, even when `until` never holds.
- A round reads the round before as `previous.<id>.output`, and its own number as `round`.
- The output adds `rounds`: how many rounds each item took, in item order. `items` holds what the last round of each item gave.

A question asked in a round continues in that round after the answer.

#### Several steps for every document

A common workflow searches, does something with every document found, and writes one result at the end:

1. **Find documents** with `content: "on-demand"`.
2. **For each** over `steps.find.output.documents`. Its steps read the document as `item`: Extract data takes `documents: "item"`, an Agent step a variable `{ "ref": "item.text" }`. `collect` names what to keep of each document.
3. **Agent step** or **Write result** over `steps.each.output.items`.

```json
{ "id": "find", "kind": "find-documents", "source": "ifinder", "search": { "ref": "input.search" }, "content": "on-demand" },
{ "id": "each", "kind": "for-each", "items": "steps.find.output.documents", "parallel": 4, "onItemError": "skip", "collect": "steps.extract.output.records" },
{ "id": "extract", "kind": "extract", "parent": "each", "documents": "item", "instructions": "…", "schema": { "type": "object" } },
{ "id": "report", "kind": "write-result", "name": "report.md", "template": "{{#each records}}…{{/each}}", "variables": { "records": "steps.each.output.items" } }
```

Each step of each document starts with a fresh context, so one long document does not take room from the next. A document must still fit the context window of the model.

### Check

Check lets a model grade a value against your criteria. It answers once, without tools.

- **`target`** names the value, such as `steps.draft.output.text`.
- **`criteria`** is a list of texts, or of `{ "id", "text" }`. A criterion without an id gets `c1`, `c2`, … by position.
- **`instructions`** adds to what the grader is told.
- **`rounds`** (0 to 2, default 0): after a failed grading, the model revises the text so that it meets the failed criteria, and the revision is graded again. Only a text is revised. There are never more than two rounds.

The output:

- `verdict`: `pass` when every criterion is met, else `fail`. A criterion the grading leaves out counts as not met.
- `criteria`: `{ id, text, met, reason }` for each criterion, in order.
- `value`: what was graded last: the target, or its last revision. `revised` says which.
- `rounds`: the verdict and criteria of every grading.

Read the revision as `steps.<id>.output.value`. Route on the verdict with a Branch: `{ "equals": [{ "ref": "steps.check.output.verdict" }, "pass"] }`.

### Ask a person

Ask a person stops the run and asks the person who started it, or the groups you name under **Who answers**.

- **`question`** is a template. It sees only its `variables`, such as `{ "title": { "ref": "item.title" } }`.
- **`answer`**: `text` (default), `choice` with `options` (`value` and `label`), `confirm`, or `review`.
- **`draft`**: the text to approve, for `review`. See [A text to approve](#a-text-to-approve).
- **`approvers`** (**Who answers**): group IDs, such as `["legal"]`. Members of these groups answer instead of the person who started the run. The question waits for them on their **Notifications** page under **Waiting for your group**, and one answer from any member continues the run. The person who started the run answers only as a member of one of these groups. Only workflows in **Admin → Workflows** can name groups; a personal workflow cannot.

The question appears on the run's page, and in the chat when a chat started the run. The answer becomes the output `answer`: the text, the chosen option's `value`, or the confirmation. A question that was skipped gives `null`.

The run pauses while it waits. A server restart does not lose the question, and the step does not ask again.

#### A text to approve

Choose **A text to approve** under **Answer** (`answer: "review"`) when a person must check a text before a step uses it, such as a drafted mail. The person sees the question and the text. They can change the text, then select **Approve** or **Reject**.

![A drafted answer in an editable field, with Approve and Reject](assets/screenshots/workflow-steps/text-approval.png)

- **`draft`** is a template with the same `variables` as the question, for example `{{answer}}`.
- Put what the person needs to decide into the question, for example the mail the text answers.
- The output is `answer`, which is `approve` or `reject`, and `text`, the text as the person approved it. After a rejection `text` is `null`.
- Add a **Branch** after the step: go on when `answer` equals `approve`. Later steps then use `text`, not the first draft.

> [!NOTE]
> Everyone in the groups under **Who answers** sees the question and the text, also when they cannot open the source, such as a mailbox. Name only groups that may see it.

### Branch

Branch picks one of two lists of steps.

- **`when`** is a [condition](#conditions).
- **`ifTrue`** names the steps that run when it holds, **`ifFalse`** the steps that run when it does not.

The output is `arm`: `ifTrue` or `ifFalse`. The steps of the other arm are skipped, and so is every step that reads a skipped step. Two kinds of steps join the arms again and run either way: a step that reads a result of **both** arms, which gets the result of the arm that ran, and a step that only waits for a skipped step (`after`).

### Action

An Action calls one action of an installed integration, without a model. Name it as `integration:action`, such as `jira:create-issue` or `e2e-counter:e2e_counter_write`. The integration part is the installation id, as **Admin → Integrations** lists it. `with` holds the action's arguments: fixed values, or references such as `{ "ref": "input.key" }`.

- The action runs as the person the run acts for. Their group must grant the integration, and the integration signs the call with its stored credentials. An action the person may not use stops the step with `ACTION_NOT_AVAILABLE`.
- When the integration's tool approval asks for a person (**Admin → Integrations → Tool approval**), the run asks its owner first: "Should the workflow run the action …?", with the arguments it would send. **Run it** calls the action once. **Don't run it** calls nothing and stops the step with `STEP_ACTION_NOT_APPROVED`. A scheduled run waits for the answer like any question, unless its trigger may [change other systems without asking](workflows.md#when-a-run-asks-before-it-changes-something).

  ![A run asks whether to run an action, with Run it and Don't run it](assets/screenshots/workflow-steps/action-approval.png)

- The output is `result`, what the action returned, and `text`, the result as text (JSON when it is not text), cut at 200,000 characters.
- When the person has not connected their account to the system yet, the step stops with `STEP_ACTION_NOT_CONNECTED`. They connect it under **Settings → Integrations** and start the run again.
- An action that fails stops the run. With `onError: "empty"` the run goes on, and the output is `{ "result": null, "text": "", "error": { "code", "message" } }`.
- An Action that may change something never runs twice by itself: a server that stops during the call marks the run "needs attention". Only an Action that is known to read runs again.
- The other system gets an idempotency key with every call that may change something. **Continue the run…** sends the same key again. HTTP and OpenAPI integrations send it as the header `Idempotency-Key`, MCP servers get it in the call's `_meta` as `ihub-apps/idempotency-key`, and A2A agents as the message id. A header `Idempotency-Key` that the integration sets itself stays.

`memory.read-section` needs no integration. It reads the section of the person's notes whose heading is `with.section`, up to the next heading of the same level. It returns empty text when there are no notes or no such section. Personal workflows cannot use it.

`money.check-files`, `money.match-tasks`, `money.open-cases`, `money.open-reviews`, `money.find` and `money.report` need no integration either. They are the calculations of the shipped workflow [`money-finder`](money-finder.md) and only read. Personal workflows cannot use them.

A workflow cannot call a free URL. Call a system through an integration instead.

### Write result

The template sees only its `variables`. A value that holds `{{…}}` is written as it is. The output is `artifact`: `name`, `text`, `bytes`, and `format` when the step sets one.

When the run ends, every artifact among its `results` (one, or each of a list) is also kept as a file of the run, named after `name` with the extension of its `format` (`.md`, `.txt`, `.json`). The result then carries `artifactId`, and `GET /api/workflows/executions/{executionId}/artifacts/{artifactId}` returns the file. The files are deleted with the run. A run started with **@** in a chat also adds them to its answer as files of the chat.

The workflow's `results` decide what its caller gets: the run page, the API, MCP and A2A. With one result, the caller gets that result, and an artifact as its text. With several results, the caller gets all of them by name.

## Rules for the whole workflow

- Exactly one Start step, outside any For each.
- Step ids are unique.
- `input.<name>` names an input of the Start step.
- A For each cannot sit inside another For each.
- A Branch routes to steps of its own body (or of none), and each step is in the arm of at most one Branch.
- The steps must not depend on each other in a circle.
