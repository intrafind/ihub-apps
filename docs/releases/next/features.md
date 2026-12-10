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
  filters and order, and **Save search** changes the same item. Saving without a change changes
  nothing. The **Edit** dialog of a saved search changes its name and **For the AI**.
- Each time the project is used, the filters are checked against the search profile with the rights
  of the person asking. A search whose filters no longer fit its profile is shown as unreadable
  with that reason; it reads nothing until it is edited.
- A date filter is kept as the dates it covered when the search was kept: "Last 30 days" does not
  move along.
- A saved search with filters needs this release to be read: after a downgrade to an older
  release, such an item can no longer be read.

**Learn more:** [Projects → Saved iFinder searches](../../projects.md#saved-ifinder-searches)
