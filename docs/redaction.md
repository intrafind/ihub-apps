---
description: "Let people black out or label personal data in a document before they share it: the Redact a document app."
audience: admin
type: how-to
---

# Redact a Document

People upload a document, check what iHub found, and download a copy in which personal data is
blacked out or replaced by labels such as `NAME_1`. iHub checks the copy before anyone can download
it: none of the redacted values may be left in it.

This is a preview feature. It is off until you switch it on, and it takes text files (`.txt`, `.md`,
`.csv`) for now. PDF and Word files come later.

![The review: the document with what was found highlighted, and the list of what will be redacted](assets/screenshots/releases/redaction-review.png)

## Switch it on

1. Open **Admin → Features** and switch on **Redaction** (`redaction`).
2. The app **Redact a document** appears for everyone whose groups may use it. Change who may use
   it in **Admin → Apps**, as for any app.

## What people do

1. **Choose a file.** The file is stored encrypted. Only the person who uploaded it can open it.
2. **Check the list.** iHub highlights what it found in the document and lists it under
   **What will be redacted**. People untick what should stay.
3. **Add what was missed.** Select text in the document, or type a word under **Redact a word or
   phrase everywhere**. **Everywhere** next to a finding adds its other places too.
4. **Choose what replaces it.** **Black bars** replace each place with `██████`. **Labels** replace
   each value with a label such as `NAME_1`, the same label for the same value. People then get a
   table that maps the labels back, once.
5. **Download.** If the check finds a redacted value in the result, nobody gets the file and the
   page says so.

## What finds personal data

| Search | Finds | Needs |
| --- | --- | --- |
| Patterns | E-mail addresses, phone numbers, IBANs, credit card numbers, German tax IDs, and the word lists and patterns of your enabled [guardrails](guardrails.md) | Nothing |
| Name search | Names, places, organisations and dates of birth | An entity model under **Admin → Models**. Without one, the review says that the name search is not available, and the patterns still run |

## Settings of the app

Open the app in **Admin → Apps**. The **Redaction** card sets:

- which searches run (`redactionConfig.engines`),
- what people may replace data with (`redactionConfig.outputs`),
- the largest file (`maxFileSizeMB`, 1 to 200, default 50),
- how long files are kept (`retentionHours`, 1 to 168, default 24).

A text file may have at most `maxPages` × 50 lines (default 200 pages).

## What is kept, and for how long

- The original, the list of findings, the result and the label table are stored encrypted, each
  with its own key.
- Nobody but the owner can open a job, administrators included.
- When people tick **Delete my original when I download the result**, the original and the list of
  findings are deleted at the first download.
- The label table is deleted when it is downloaded.
- Everything is deleted after the retention time, or at once with **Delete now**.
- Each person can run one job at a time.

## For operators

- Metrics: `ihub.redaction.jobs` and `ihub.redaction.duration`, uploads in `ihub.upload.requests`
  with `upload.kind: redaction`. See [Telemetry](telemetry.md).
- API: `/api/redaction-jobs`, for signed-in users only. Errors have `REDACTION_*` codes.
