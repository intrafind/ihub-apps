# Features — Unreleased

## Projects: search, filter and add many iFinder documents at once

**For:** users · **Available:** on by default

**Add documents → iFinder** is now a document browser. Search one of your iFinder search profiles,
narrow the results with filters, preview a document, and tick as many as the project has room for,
across pages and profiles. **Review and add** shows how many fit and, in a shared project, that
each member's iFinder rights apply; one click links them all.

- A document that could not be added is listed with the reason; **Retry failed** tries again.
- After adding, a message offers **Undo** until you close it, and the new rows say **New**.
- An empty project offers **Search iFinder**; Ctrl+Enter adds up to three documents directly.
- Smart collections use the same browser, with all your search profiles.

**Learn more:** [Projects → Adding documents from iFinder](../../projects.md#adding-documents-from-ifinder)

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
(`ihub.ifinder.browser.duration`). An admin sees whether
users add iFinder content to projects, and whether a failed read comes from a missing grant, from
iFinder, or from a timeout.

**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)

## Projects: add up to 200 iFinder documents in one request

**For:** developers · **Available:** on by default

`POST /api/projects/{projectId}/items` and `POST /api/admin/projects/{id}/items` take
`{ "items": [...] }` with up to 200 iFinder documents. iHub checks with iFinder, with the caller's
rights, that each document exists, names it after its iFinder title, and adds what fits in one
write.

- The answer lists the documents `added`, the ones the project held already (`alreadyMember`) and
  the ones `skipped`, each with its reason: not found, a search profile the caller may not use, or
  no room left.
- One invalid entry refuses the whole batch with `400`, and nothing is written.
- The iFinder routes of the old project pickers (`GET /api/projects/pickers/ifinder/profiles`,
  `GET /api/projects/pickers/ifinder/search` and `GET /api/projects/pickers/ifinder/metadata`) are
  gone and answer `404`. The iFinder browser's routes under
  `/api/integrations/ifinder/` and this batch add replace them.

**Learn more:** [Projects → API](../../projects.md#adding-ifinder-documents-in-one-request)
