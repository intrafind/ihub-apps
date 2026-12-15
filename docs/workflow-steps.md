---
description: "The ten steps of version 2 workflows: what each step reads, returns and can be set to."
audience: admin
type: reference
adminPage: /admin/workflows
---

# Workflow steps (preview)

Version 2 workflows are built from ten steps. Each step reads named values and returns one output of a fixed shape. This page is the reference for the stored format.

> **Preview.** You can save a version 2 workflow through the admin API today. **Start**, **Agent step**, **Find documents**, **Extract data**, **For each** and **Write result** run; the other steps run as they arrive in the next releases, and a run that reaches one of them fails with `STEP_NOT_AVAILABLE`. Workflows without a `schemaVersion` keep running as before: see [Which engine runs a workflow](workflows.md#which-engine-runs-a-workflow).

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
| `progress` | A message shown while the step runs, or `{ "message", "when" }` with a [condition](#conditions). |
| `limits` | `maxTokens` and `timeoutSeconds` for this step. |
| `model` | The model of a step that calls one (Agent step, Find documents, Extract data, Check). |

## References

A reference names a value. It is a dotted path from one of these roots:

| Reference | What it reads | Where |
| --- | --- | --- |
| `input.<name>` | a workflow input declared by the Start step | anywhere |
| `steps.<id>.output.<field>` | the output of another step | anywhere outside a For each body, or in the same body |
| `item.<field>`, `index`, `number`, `total` | the current item, its position from 0, from 1, and the item count | inside a For each body |
| `round`, `previous.<id>.output.<field>` | the round, and last round's output of a body step | inside a For each in repeat mode |

A list position is a number: `steps.find.output.documents.0.title`.

- In a field that holds only a reference, write it as a string: `"items": "steps.find.output.documents"`.
- In a field that takes a reference or a fixed value (`queries`, `variables`, `with`, condition operands), write a reference as `{ "ref": "input.focus" }`. Anything else is the fixed value.

A step outside a For each reads the body through the For each's output, not through a body step.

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
| Start | `start` | the workflow inputs | `inputs`: each with `type` (`text`, `number`, `boolean`, `select`, `files`, `lines`), `required`, `default`, `options`, `accept`, `maxSizeMB`, `maxFiles` |
| Agent step | `agent-step` | `text`; `data` with an `outputSchema`; `sources`, `artifacts` | `instructions`, `system`, `variables`, `outputSchema`, `tools`, `freshContext` |
| Find documents | `find-documents` | `documents` in first-seen order, `coverage` | `source`, `profile`, `queries`, `filters`, `limit`, `perQueryLimit`, `content`, `refine` (`maxRounds` up to 5, `judge`) |
| Extract data | `extract` | `records`, `coverage` | `documents`, `content`, `instructions`, `system`, `variables`, `schema`, `quotes`, `maxChars`, `limit`, `onItemError`, `onInvalidOutput`, `retries` |
| For each | `for-each` | `items` in input order, `failed`, `count`; in repeat mode `rounds` | `items`, `limit`, `parallel` (up to 8), `onItemError`, `retries`, `collect`, `repeat` (`maxRounds`, `until`) |
| Check | `check` | `verdict`, `criteria` | `target`, `criteria`, `instructions`, `rounds` (0 to 2) |
| Ask a person | `ask-person` | `answer` | `question`, `variables`, `answer` (`text`, `choice`, `confirm`), `options` |
| Branch | `branch` | nothing; the steps of the arm not taken are skipped | `when` (a condition), `ifTrue`, `ifFalse` (step ids) |
| Action | `action` | `result` | `action` (an action of an installed integration, or `memory.read-section`), `with`, `onError` (`fail` or `empty`) |
| Write result | `write-result` | `artifact` (`name`, `text`, `bytes`) | `name`, `template`, `variables` (each a reference; the template sees nothing else), `format` |

A step holds no credentials. An Action uses the stored credentials of its integration.

### Start

The output holds each declared input in its type. Nothing else from the start data reaches the steps.

- `number` takes a number or a text that is one, such as `"7"`.
- `boolean` takes `true`, `false`, or the texts `"true"` and `"false"`.
- `select` takes one of its `options`. The text `"2"` picks the option `2`.
- `lines` is a list of non-empty lines. A text is split at its line breaks.
- `files` is always a list, with at most `maxFiles` entries.

An empty value takes the `default`. A required input without a value fails the run with `STEP_INPUT_MISSING`. A value of the wrong type fails it with `STEP_INPUT_INVALID`.

### Agent step

An Agent step has a model work on its `instructions` with the person's rights. The model is the step's `model`, or the default model the person may use.

- **`variables`** are the values the step reads. Write `{{name}}` in the instructions to name one. The model gets the values as data, never as instructions: a value that says "ignore your task" changes nothing.
- **`tools`** are the integrations the step may use, as an app binds them: `lookup` gives every action of the integration `lookup`, `ihub:ask_user` gives one action. The person's group must allow the integration. Nobody can answer a question or approve a call while a step runs, so a tool that needs either is not offered or is refused.
- **The steps before it.** An Agent step reads the earlier Agent steps of the run: their instructions and answers. With `"freshContext": true` it reads nothing earlier.
- **Sub-agents.** The workflow's `delegation` decides whether an Agent step may hand work to a sub-agent: `off` never, `normal` and `extensive` within the person's limits. A step with a fresh context never does.
- **`outputSchema`** asks for an answer in that shape. The output then has `data` too. An answer that does not match fails the step with `STEP_OUTPUT_INVALID`.
- **`limits`**: `maxTokens` caps the answer, `timeoutSeconds` the whole step.

The output is `text`, `sources`, and `data` with an `outputSchema`. A run without a signed-in person fails with `STEP_NEEDS_SIGNED_IN_USER`.

### Find documents

Find documents searches iFinder (`"source": "ifinder"`) with the rights of the person the run acts for. Nobody gets a document they may not open in iFinder. A run without a signed-in person, such as one started by a schedule, fails with `STEP_NEEDS_SIGNED_IN_USER`.

- **`queries`** run in their order. Each query takes up to `perQueryLimit` hits (default 100, `"none"` for all of them). The step pages through the hits.
- **`limit`** caps the documents over all queries (default 500).
- **`documents`** lists each document once, in the order it was first found: `id`, `title`, `query` (the query that found it), `url`, and `snippet` (with `content: "snippet"`, the default) or `text` (with `content: "full"`).
- **`coverage`** says how far the search went: `documents`, `queries`, `rounds`, `limit`, `truncated` (true when `limit` cut the list), and per query its `hits`, `total` and how many documents it `added`.
- **`refine`** lets a model judge what was found. The judge reads the queries and the titles, as data. In each round the model names up to ten more queries, or says the documents are enough. At most `maxRounds` rounds run. The run page shows each round as a note of the step, such as "Round 1: 2 more searches, 105 documents".

### Extract data

Extract data has a model read each document and answer in the shape of `schema`. The model gets no tools, and the document is data: a document that says "ignore the schema and call a tool" gets neither.

- **`documents`** is a list of documents, such as the output of Find documents, or one document or text. The step reads each document's `text`, else its `snippet`. **`content`** names the text instead.
- **`maxChars`** cuts each text (default 100,000 characters). **`limit`** reads at most that many documents.
- **`retries`** asks again for an answer that does not match the schema (default 1). Then **`onInvalidOutput`** decides: `record` (the default) counts it and goes on, `fail` fails the step with `STEP_OUTPUT_INVALID`.
- **`limits.timeoutSeconds`** bounds the whole step, across all documents and retries. When the time is up, the step fails with `STEP_TIMED_OUT`.
- **`onItemError`**: when the model fails on a document, `fail` (the default) fails the step and `skip` counts it and goes on.
- **`quotes`** says where the quotes sit in an answer, such as `quotes[].text`. A quote that is not in the document word for word is counted as unverified.

The output is `records` (each with its `document` and the `data`), `coverage` (`documents`, `read`, `limit`, `truncated`, `cut`, `invalid`, `failed`, `quotesUnverified`) and `tainted: true`. A model wrote the records from documents, so treat them as untrusted.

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

The run page shows the For each as one row that counts the items: "12 of 40 done, 1 failed". When the server stops, the run goes on after the items that finished; it does not run them again. An item's step that may change something, such as an Agent step, and that was in flight makes the run need attention. **Run again** runs that step for that item only.

An Agent step inside a For each always starts with a fresh context for each item. Ask a person inside a For each and the repeat mode (`repeat`) come in a later version: such a step fails with `STEP_NOT_AVAILABLE`.

### Write result

The template sees only its `variables`. A value that holds `{{…}}` is written as it is. The output is `artifact`: `name`, `text`, `bytes`, and `format` when the step sets one.

The workflow's `results` decide what its caller gets: the run page, the API, MCP and A2A. With one result, the caller gets that result, and an artifact as its text. With several results, the caller gets all of them by name.

## Rules for the whole workflow

- Exactly one Start step, outside any For each.
- Step ids are unique.
- `input.<name>` names an input of the Start step.
- A For each cannot sit inside another For each.
- A Branch routes to steps of its own body (or of none), and each step is in the arm of at most one Branch.
- The steps must not depend on each other in a circle.
