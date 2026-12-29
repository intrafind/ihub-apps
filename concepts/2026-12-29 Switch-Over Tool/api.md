# Switch-over: API contract

For whoever builds the client (**Admin → Switch-over**). Everything below `/api/admin/switch-overs`
exists on the server; the examples are answers of a running server, shortened where marked `…`.

- **Feature:** `switchOver` (preview, off by default). Off: `403 FEATURE_DISABLED`.
- **Who:** content admins and full admins; otherwise `401 AUTH_REQUIRED` or `403 FORBIDDEN`. Every content
  admin sees every switch-over. Only who uploaded it, or a full admin, can delete it. Connections (integrations) are created only when a **full admin** imports.
- **Errors:** `application/problem+json`; read `detail`, branch on `code` and `details.reason`.
- **Order of work:** upload → look at assistants and report → import (background) → compare (background) → rate.

| Method and path (below `/api/admin/switch-overs`) | Answers |
|---|---|
| `POST /` | `201` switch-over |
| `GET /?limit&cursor` | list, newest first (default 50, at most 100) |
| `GET /{id}` | switch-over |
| `DELETE /{id}` | `204` |
| `GET /{id}/assistants/{key}` | one assistant as an iHub app |
| `GET /{id}/report?format=json\|csv&assistant={key}&limit&cursor` | report (default 200 lines, at most 1,000) |
| `POST /{id}/_import` | `202` import |
| `GET /{id}/imports/{importId}` | import |
| `POST /{id}/imports/{importId}/_cancel` | import |
| `POST /{id}/_compare` | `202` comparison |
| `GET /{id}/comparisons?limit&cursor` | list, newest first (default and at most 50) |
| `GET /{id}/comparisons/{comparisonId}` | comparison |
| `DELETE /{id}/comparisons/{comparisonId}` | `204` |
| `POST /{id}/comparisons/{comparisonId}/_cancel` | comparison |
| `POST /{id}/comparisons/{comparisonId}/_rate` | comparison |
| `POST /{id}/comparisons/{comparisonId}/_reveal` | comparison |

An assistant's `key` is an opaque text: encode it in a path (`encodeURIComponent`).

## 1. Upload an export

`POST /api/admin/switch-overs`, `multipart/form-data`:

| Field | |
|---|---|
| `files` | one or more files (repeat the field): a ZIP, or the single files of an export |
| `language` | optional; the language the texts are stored under. Default: the installation's |
| `models` | optional; JSON text, old model name → iHub model ID: `{"gpt-4o":"claude-sonnet"}` |

Limits: 20 files, 200 MB together; unpacked 5,000 files and 500 MB. The installation's own request limit
(`requestBodyLimitMB`, 50 MB by default) does not apply to this upload. A reverse proxy in front of the
server can still refuse it first.

An export is read in a process of its own with at most 1.5 GB of memory and 5 minutes; in a container it takes a
third of the container's memory at most. Three uploads are taken in side by side, one is read at a time. An upload
waits up to a minute for the one before it, and one that stands still for a minute ends with `408 REQUEST_TIMEOUT`.

`201`, `Location: /api/admin/switch-overs/{id}`:

```json
{
  "id": "swo_0my8spykjdc731dd8",
  "product": "custom-gpt",
  "productName": "Custom GPT",
  "language": "en",
  "createdAt": "2026-12-29T14:22:59.395Z",
  "updatedAt": "2026-12-29T14:22:59.395Z",
  "uploads": [{ "name": "gpts.json", "bytes": 1021 }, { "name": "policy.txt", "bytes": 10 }],
  "totals": {
    "entered": 29,
    "accounted": 29,
    "byOutcome": { "moved": 6, "changed": 1, "manual": 3, "lost": 1, "info": 14 },
    "unknown": 0
  },
  "canDelete": true,
  "counts": { "assistants": 1, "imported": 0 },
  "assistants": [
    {
      "key": "g-1",
      "name": "Travel desk",
      "model": "",
      "files": 1,
      "webPages": 0,
      "integrations": 1,
      "pastAnswers": 0,
      "outcomes": { "moved": 6, "changed": 1, "manual": 3, "lost": 1, "info": 13 },
      "imported": null
    }
  ],
  "lastImport": null,
  "leftovers": []
}
```

- `canDelete`: whether the caller may delete it (who uploaded it, or a full admin).
- `product`: `custom-gpt`, `copilot-studio`, `langdock`, `open-webui`, `librechat`.
- One upload can hold exports of several products. Each is read on its own and no file is read twice. `product` is
  then the first of them, `productName` names all (`Open WebUI + LibreChat`), and the report has one `info` line per
  product with its files.
- `totals.entered` and `accounted` count **values** of the export and are equal: nothing is missing from the
  report. `byOutcome` and `outcomes` count **lines** of the report (one line can stand for several values).
- `totals.byOutcome` can be larger than the sum of the assistants: some lines belong to no assistant.
- `name` and `model` can be empty. Show a placeholder.

| Error | When |
|---|---|
| `400 SWITCH_OVER_EXPORT_INVALID` | no export iHub reads; `detail` says why, `details.reason`: `unknownFormat`, … |
| `400 VALIDATION_FAILED` | no file, bad `language` or `models`, unknown model |
| `400 BAD_REQUEST` | the form is broken (for example a file in another field) |
| `409 SWITCH_OVER_LIMIT` | 50 are stored (`details.max`): delete one |
| `408 REQUEST_TIMEOUT` | the upload stood still for a minute |
| `413 SWITCH_OVER_TOO_LARGE` | too large packed or unpacked; `details.reason` `memory` or `timeout`: too much to read at once |
| `429 SWITCH_OVER_BUSY` | other exports are being uploaded or read; `Retry-After` |

## 2. List, get, delete

`GET /` answers `{ "items": [ … ], "nextCursor": null }`; an item is the object above without `assistants`,
`lastImport` and `leftovers`. `GET /{id}` answers it whole. After an import an assistant has:

```json
"imported": {
  "at": "2026-12-29T14:23:08.330Z",
  "language": "en",
  "appId": "travel-desk",
  "projectId": "travel-desk-files",
  "integrationIds": ["api-example-com"],
  "earlier": { "projectIds": [], "integrationIds": [] },
  "appExists": true,
  "stillThere": { "projectIds": ["travel-desk-files"], "integrationIds": ["api-example-com"] }
}
```

`projectId` is `null` when no file or page was kept. `appExists: false`: someone deleted the app since; the
assistant can be imported again. That makes its project and connections once more: `stillThere` names those of
earlier imports that exist, so do not choose such an assistant for the admin. `lastImport` is the newest import (section 5) or `null`: use it to show a
running import after a reload.

`leftovers`: `[{ "type": "app" | "project" | "integration", "id" }]`, what failed imports made and iHub could not
remove yet. The server tries again when switch-overs are read, at most once a minute, and leaves alone what somebody
uses or changed by then.

`DELETE /{id}` removes the converted export, its files, the report and the comparisons. **Imported apps,
projects and connections stay.** `409 SWITCH_OVER_STATE` (`reason: "jobActive"`) while something runs, or
(`reason: "leftovers"`, `details.leftovers`) when a failed import left something that cannot be removed.
`403 FORBIDDEN`: neither uploaded by the caller nor a full admin.

Unknown ID: `404 SWITCH_OVER_NOT_FOUND`.

## 3. One assistant

`GET /{id}/assistants/{key}`: what will be created.

```json
{
  "key": "g-1",
  "name": "Travel desk",
  "model": "",
  "app": { "id": "travel-desk", "name": { "en": "Travel desk" }, "system": { "en": "Be brief." }, "enabled": false, "…": "the app configuration" },
  "project": {
    "name": "Travel desk (files)",
    "files": [{ "name": "policy.txt", "bytes": 10 }],
    "webPages": [{ "url": "https://example.com/travel", "title": "Travel" }]
  },
  "integrations": [
    {
      "id": "api-example-com",
      "name": { "en": "api.example.com" },
      "source": "openapi",
      "url": "https://rooms.example.com",
      "host": "rooms.example.com",
      "signIn": "bearer",
      "actions": [{ "name": "listRooms", "description": { "en": "All rooms" }, "sideEffect": "read" }]
    }
  ],
  "pastAnswers": [{ "question": "What is the hotel limit?", "answer": "150 euros.", "variables": { "city": "Bonn" } }]
}
```

- `project` can be `null`. IDs are plans: the import picks a free one when an ID is taken.
- `source`: `openapi` or `mcp` (an MCP server has no `actions` here). `url` can be `null`. `host`: where
  requests of this connection go, with the port if it is not the usual one; `null` when the export names no address.
- `signIn`: `none`, `basic`, `bearer`, `header`, `query`, `oauth-user`, `oauth-client`, `unknown`.
- `integrations[].id` is the key for `credentials` of the import.
- `404 NOT_FOUND` for an unknown key.

## 4. Report

`GET /{id}/report` (`format=json`): the lines in pages, `limit` (default 200, at most 1,000) and `cursor`. The number of
lines never changes, so a page that counts them reads all pages.

**Language:** `?lang=de` or, without it, `Accept-Language`. There is English (`en`) and German (`de`); any other
language gets English. The answer names the language it has in `language` and in the header `Content-Language`.

```json
{
  "language": "en",
  "totals": { "…": "as in section 1, always of the whole export" },
  "items": [
    {
      "assistantKey": "g-1",
      "assistant": "Travel desk",
      "what": "File policy.txt",
      "outcome": "moved",
      "why": "",
      "to": "project › policy.txt",
      "file": "policy.txt",
      "path": "",
      "preview": "policy.txt, 10 bytes, checksum 16e93e67",
      "record": "",
      "values": 2,
      "count": 2,
      "parts": [
        { "path": "/files/0/name", "value": "policy.txt" },
        { "path": "", "value": "10 bytes, checksum 16e93e67" }
      ],
      "moreParts": 0
    }
  ],
  "nextCursor": null
}
```

- `outcome`: `moved` (the same value is in iHub), `changed` (in another form, `why` says how), `manual` (a
  person has to finish it), `lost` (iHub does not have it), `info` (not part of what the assistant does).
- `assistantKey` is `null` for lines of no assistant. `why`, `to`, `path` and `preview` can be empty.
- `record`: what the line is about, by name, e.g. `Tool Calculator` or `Base model GPT-4o`. For a line of an
  assistant often its name again. Empty when the importer does not know it.
- A line can stand for several values of one thing with the same fate, such as three tags. `count` is how many
  entries were put together, `values` how many single values of the export they hold (empty ones included).
  `preview` lists them in one line of at most 160 characters. **`parts` holds all of them**, each with its place in
  the file. It is `[]` when `preview` already shows all there is. A single text is cut after 2,000 characters
  (with `…`). A line lists at most 5,000 values, which only old chats and logs reach: `moreParts` says how many more
  it stands for. A chat message counts as one value. When the values come from several things or files, each entry also has
  `record` and `file`, and `record` of the line is empty. Show the first few and offer the rest, e.g. "HR, internal and 12 more".
- Values of secrets show as `••••` in `preview` and `parts`. So do e-mail addresses of people, except on lines about
  access, where a person has to grant it again.
- Empty values beside filled ones are counted in `values` but left out of `preview` and `parts`.
- **Before the import the lines are a plan, afterwards what really happened:** a file iHub refused turns
  `lost` with iHub's reason, a web page says whether it was read, a connection says what is left to do.
- `what`, `why`, `to`, `record` and the importer's own words in `preview` and `parts` are in the language of the answer. `outcome` and all other names stay the same in every
  language, and values of the export are never translated. Exports read before the report had a German text answer
  with `"language": "en"`. Do not compare `what` or `why` with a fixed text.

`format=csv` answers a file (`Content-Disposition: attachment`), UTF-8 with a byte order mark, with the columns
`assistant, what, outcome, why, to, file, path, preview, record, count, parts` (`parts`: one value per line in
the cell, cut after 32,000 characters because a spreadsheet cell takes no more). The names of the columns and of `outcome` are English in every language; `lang` works as above. A value that would start a formula gets a leading `'`.
Every cell is in quotes, so a spreadsheet that splits at `;` does not cut a value in two. The file holds all lines;
`limit` and `cursor` do not apply. Use a plain link for the download. Another `format`: `400 VALIDATION_FAILED`.

## 5. Import

`POST /{id}/_import`:

```json
{
  "assistants": ["g-1"],
  "language": "de",
  "models": { "gpt-4o": "claude-sonnet" },
  "credentials": { "api-example-com": { "credential": "rooms-key", "host": "rooms.example.com" } }
}
```

Only `assistants` is required. `language` relabels the texts (it does not translate them); default: the
language of the upload. `credentials` maps a planned integration to a credential stored under
**Admin → Credentials**; only for full admins. The address of a connection comes from the export, so `host` is the
`integrations[].host` the admin saw. Show it beside the choice. The server refuses another one, and a credential for a
connection without a host.

`202`, `Location: …/{id}/imports/{importId}`. Poll it (every 1 to 2 seconds) until `state` is none of
`queued` and `running`:

```json
{
  "id": "job_0my8sq5046efe997a",
  "switchOverId": "swo_0my8sq4z9a3268243",
  "state": "done",
  "progress": { "done": 1, "total": 1 },
  "createdAt": "2026-12-29T14:23:07.732Z",
  "startedAt": "2026-12-29T14:23:07.739Z",
  "endedAt": "2026-12-29T14:23:08.339Z",
  "cancelRequested": false,
  "assistants": [
    {
      "key": "g-1",
      "state": "done",
      "appId": "travel-desk",
      "projectId": "travel-desk-files",
      "integrationIds": ["api-example-com"],
      "earlier": { "projectIds": [], "integrationIds": [] },
      "error": null,
      "leftovers": []
    }
  ]
}
```

- Import `state`: `queued`, `running`, `done`, `failed`, `cancelled`, `interrupted` (the server stopped).
  `done` means the job went through: single assistants can still have failed.
- Assistant `state`: `waiting`, `running`, `done`, `failed` (`error` holds a sentence to show). A failed one
  is taken back whole: its app, project, connections, the permission of the importing content admin's groups, and the
  lines of the report. `leftovers` names what could not be removed yet (see section 2). It can be imported again.
- `earlier`: what an earlier import of this assistant made and is still there.
- **Every app is created switched off.** Link to its edit page; the admin publishes it.
- **Every connection is created switched off**, with a `manual` line in the report that says where it leads and what is
  left to do. For a content admin, or with the feature Integrations off, it is not created and `manual`.
- With the feature Projects off, files and pages are `lost`; the app is still created.
- `POST …/imports/{importId}/_cancel` (no body) finishes the current assistant first; what was imported stays.

| Error | When |
|---|---|
| `400 VALIDATION_FAILED` | unknown assistant, model or credential; a model that cannot run the app (for example without tools); a `host` the connection does not lead to; `details.issues[].path` |
| `403 FORBIDDEN` | `credentials` without being a full admin |
| `404 SWITCH_OVER_JOB_NOT_FOUND` | unknown import |
| `409 SWITCH_OVER_STATE` | `reason`: `alreadyImported` (`details.assistants`: keys), `importActive`, `ended` (cancel) |
| `429 SWITCH_OVER_BUSY` | five jobs wait; `Retry-After` |

## 6. Compare

`POST /{id}/_compare`:

```json
{
  "assistant": "g-1",
  "questions": [
    { "question": "What is the hotel limit?", "oldAnswer": "150 euros.", "variables": { "city": "Bonn" } }
  ],
  "skipCompared": true,
  "modelId": "claude-sonnet",
  "judgeModelId": "gpt-5"
}
```

- Only `assistant` is required, and it must be imported. The app may still be switched off.
- Without `questions`, the export's past answers are used (the first 100). None there: `400`.
- `skipCompared: true` leaves out the questions that this app has answered in earlier comparisons of the assistant
  that are still kept (same text and same `variables`). None left: `409`, `reason` `allCompared`.
- `oldAnswer` is optional; without it there is nothing to rate. `variables`: values for the app's input fields. An
  app with a start form gets them as its form sends them. An app gets no prompt with fields that nobody filled in.
- `modelId`: default is the app's. One that cannot run the app is refused with `400`. `judgeModelId`: no judge
  without it. At most 100 questions, 8,000 characters each.
- An answer has 10 minutes, and each call of a model the time of the chat (`REQUEST_TIMEOUT`). iHub keeps up to
  40,000 characters of an answer. An answer that hits a limit does not count, see `incomplete` below.
- The app runs with the caller's rights and quota. Nobody is there to approve a tool: tools that need an
  approval are refused in a comparison, so such answers can be worse than in the chat.

`202`, `Location: …/{id}/comparisons/{comparisonId}`; poll like an import. States and `_cancel` are the same.
A question whose two answers nobody rated yet is **blind**:

```json
{
  "id": "job_0my8sq5h85109ccc6",
  "switchOverId": "swo_0my8sq4z9a3268243",
  "assistant": "g-1",
  "assistantName": "Travel desk",
  "appId": "travel-desk",
  "modelId": null,
  "judgeModelId": "gpt-5",
  "state": "done",
  "progress": { "done": 1, "total": 1 },
  "createdAt": "2026-12-29T14:23:08.348Z",
  "startedAt": "2026-12-29T14:23:08.355Z",
  "endedAt": "2026-12-29T14:23:08.452Z",
  "cancelRequested": false,
  "revealed": false,
  "counts": { "questions": 1, "failed": 0, "incomplete": 0, "rated": 0, "unrated": 1 },
  "people": null,
  "judge": null,
  "questions": [
    {
      "n": 1,
      "question": "What is the hotel limit?",
      "variables": {},
      "state": "answered",
      "counted": true,
      "blind": true,
      "answers": { "A": "150 euros.", "B": "Up to 150 euros." }
    }
  ]
}
```

`GET /{id}/comparisons` lists the same objects without `questions`. The newest 50 are kept. A comparison is for
those who may manage its app: others get `403`, and the list leaves it out. After the app was deleted, only a full
admin and people whose groups still grant its ID can open it.

While a comparison waits or runs, `oldAnswer` of a question that is not answered yet is `null`: whoever read it
before would not rate blind.

### Rate and reveal

`POST …/_rate` with `{ "question": 1, "better": "A" }` (`A`, `B` or `same`; `question` is `n`). Rating is possible
while the comparison still runs. It is final. The answer is the comparison; the question is now open:

```json
{
  "n": 1,
  "question": "What is the hotel limit?",
  "variables": {},
  "state": "answered",
  "counted": true,
  "blind": false,
  "oldAnswer": "150 euros.",
  "newAnswer": "Up to 150 euros.",
  "incomplete": null,
  "newSide": "B",
  "sources": [{ "title": "policy.txt", "url": null }],
  "error": null,
  "model": "claude-sonnet",
  "durationMs": 5700,
  "judge": { "verdict": "same", "reason": "Both give the limit." },
  "rating": "worse"
}
```

- `rating` and `judge.verdict` speak about **iHub's answer**: `better`, `worse`, `same`. A `judge.verdict` of
  `failed` means the judge gave no usable verdict. The judge's `reason` uses the same sides A and B.
- `state`: `waiting`, `answered`, `failed` (then `error: { code, message }`). Questions without an old answer,
  waiting and failed ones are never blind; `oldAnswer`, `newAnswer`, `newSide` are then `null` where there is none.
- `counted` is `false` for a question that has no two whole answers. It cannot be rated, no model judges it, and it
  is in no result. `incomplete` says why, when there are two: `time` (the app ran out of time) or `length` (an answer
  reached its maximum length). A blind question has no `incomplete`, because it could give the sides away. It opens
  when nothing is left to rate.
- `model` is the model that answered.
- `people` and `judge` of the comparison are `{ "verdict", "better", "same", "worse" }` (counts, and which of the two
  is more frequent). Both stay `null` until every question that counts is rated or revealed.

`POST …/_reveal` (no body) opens all questions. What is not rated by then can no longer be rated.

| Error | When |
|---|---|
| `400 VALIDATION_FAILED` | unknown assistant or model, a model that cannot run the app, no questions, a bad rating |
| `403 FORBIDDEN` | the caller's groups do not grant the app |
| `404 SWITCH_OVER_JOB_NOT_FOUND` | unknown comparison |
| `409 SWITCH_OVER_STATE` | `reason`: `notImported`, `allCompared`, `rated`, `notRatable`, `revealed`, `ended` (cancel), `jobActive` (delete) |
| `429 SWITCH_OVER_BUSY` | five jobs wait; `Retry-After` |

## What is stored

The converted export, its files, the report and the texts of comparisons are encrypted in the storage of the
installation until someone deletes the switch-over; the uploaded files themselves are not kept. Who uploaded,
imported, compared or deleted is only in the audit log (resource `switchOver`); who rated is not recorded. To know who
may delete a switch-over, it keeps a hash of its own ID and the ID of who uploaded it, and no name.
