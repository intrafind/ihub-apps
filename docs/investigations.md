---
description: "Put the documents of a case together and get a timeline, conflicting statements, links and a draft report. Every sentence names its source."
audience: admin
type: how-to
adminPage: /admin/features
---

# Investigation Workspace

Police, tax and audit offices put the documents of a case together. iHub reads them and proposes a timeline, conflicting statements, links and a draft report. Every sentence iHub writes names the document and page it comes from.

iHub rates neither people nor statements. It gives no score and names no suspect. A person checks every sentence and writes the conclusion.

This is a preview feature and off by default.

## Switch It On

1. Set up a model that runs in your organization, for example with [vLLM](vllm-server-parameters.md) or as a [local model](local-llm-providers.md). Choose one that supports structured output.
2. Give the people who work on cases access to this model through their [groups](external-authentication.md).
3. Open **Admin → Features** and switch on **Investigation workspace**.

People must be signed in. Anonymous visitors have no cases.

**Cloud models are refused.** A run only accepts a model that iHub recognizes as running in your organization. The same rule applies to the model that reads scans.

## What Goes into a Case

| File | What iHub reads |
| --- | --- |
| PDF | The text of each page |
| Scanned PDF | The text of each page, if [text recognition](ocr-feature.md) is set up |
| Word (`.docx`) | The text of each page, if a conversion to PDF is set up. Without it, the text has no page numbers |
| Text (`.txt`) and email (`.eml`) | The text, without page numbers |
| ZIP with a load file | The documents that the load file (`.dat` or `.csv`) names |
| iFinder documents | The PDF view of each document, read with the person's own rights |

If a file has no page numbers, iHub names the document only. It never invents a page.

One case holds up to 2,000 documents and 10,000 pages. A person can have 100 cases. One upload holds up to 20 files of 100 MB each. The [request size limit](limits-and-retention.md) of the server also applies, and is often lower.

## What a Run Does

A person selects a model and starts the run. It takes minutes to hours, depending on the number of pages and the speed of the model.

- **A restart of the server does not lose the work.** The run goes on with the answers it already has.
- **Stop ends the run.** The answers so far are deleted. The next run starts from the beginning.
- **A usage limit pauses the run.** Start it again later, and it goes on where it stopped.
- **A second run keeps the review.** A decision stays if the sentence and its source are the same. Other sentences must be checked again.

## Open a Case

People open **Cases** in the sidebar (`/investigations`). The entry is only there while the feature is on.

1. Select **New case**. Enter a title, a reference number if there is one, and the language of the report.
2. Select **Add files**, or **Add from iFinder** if iFinder is connected. iFinder adds up to 25 hits of a search at once. Files that cannot be read are listed with the reason.
3. Select a model and then **Start**. The page shows the step the run is at. You can leave it; the run goes on.
4. The result opens when the run is done. Select a sentence to see the page it comes from.

**Documents and model** leads back to the documents. If you add or remove one, iHub says that the result is outdated. Select **Read the case again** to include the change.

## Check and Export

A person keeps, changes or removes each sentence, and can add their own. iHub records who decided what, and when. Decisions are saved while you work. If the review was changed in another window, iHub loads it again and tells you.

Select **Export report** for the draft.

The export is a Word file, marked as a draft:

- The first page says how many sentences nobody has checked yet.
- Every sentence of iHub is followed by its source, such as `[D03, p. 2]`.
- A table at the end lists the sources with their quotes. It marks sentences that a person changed or wrote.
- Removed sentences are left out.
- The conclusion holds only what a person typed. Without it, the file says that the conclusion is still to be written.

## Privacy and Retention

- **Only the owner sees a case.** There is no sharing, and administrators cannot open a case in iHub.
- **Cases are encrypted.** Title, reference, page texts, results and reviews are stored with a key of their own for each case.
- **iHub does not keep the uploaded files,** only the text of their pages. Keep the originals in your own system.
- **Cases are deleted 180 days after the last change.** You can change this period. Deleting a user also deletes their cases.
- **The audit log records** who created, ran, exported or deleted a case. It holds no title and no content.
- **Logs and telemetry hold no text of a case,** even if you record prompts for other calls.

Services that you connect to iHub see the text they work on: the model, the text recognition, the conversion to PDF and external [guardrails](guardrails.md). Check that they run in your organization. iHub checks this only for the models.

## Settings

These settings have no admin page yet. Set them in `platform.json` under `investigations`, and restart the server.

| Key | What it does | Default |
| --- | --- | --- |
| `investigations.retentionDays` | Days a case is kept after its last change | 180 |
| `investigations.maxConcurrentJobs` | Runs at the same time on this installation | 1 |
| `investigations.callsPerJob` | Model calls at the same time in one run | 2 |
| `investigations.maxJobMinutes` | Longest run, in minutes | 480 |
| `investigations.allowCloudModels` | Accept models outside your organization, also for scans and for guardrails that check with a model | `false` |
| `investigations.conflictModelId` | A second, larger model that checks each conflict again before it is shown. It makes the run longer and removes many false conflicts. The check is left out when a person runs the case with this same model | none |

## API

All endpoints need a signed-in person. A case of another person returns `404`.

| Endpoint | What it does |
| --- | --- |
| `GET`, `POST /api/investigations` | List your cases, create a case |
| `GET`, `PATCH`, `DELETE /api/investigations/{id}` | Read a case with its progress, change it, delete it |
| `GET`, `POST /api/investigations/{id}/documents` | List the documents, add files (form field `files`) |
| `POST /api/investigations/{id}/documents/_import-ifinder` | Add documents from iFinder |
| `DELETE /api/investigations/{id}/documents/{documentId}` | Take a document out |
| `POST /api/investigations/{id}/_run`, `_stop` | Start a run with `{ "modelId": "…" }`, stop it |
| `GET /api/investigations/{id}/result` | Read the result of the last finished run |
| `GET`, `PUT /api/investigations/{id}/review` | Read and save the decisions |
| `POST /api/investigations/{id}/_export` | Download the Word draft |

Saving a review needs the `revision` you read. If somebody saved in the meantime, you get `409` with the code `INVESTIGATION_REVIEW_CONFLICT`.

## Limits You Should Know

- iHub can miss an event or a conflict. Finding none does not mean that there is none.
- The result says how many answers of the model could not be used, and which documents were read only in part. Look at these places yourself.
- iHub leaves out passages that are marked as classified, and names where they are.
