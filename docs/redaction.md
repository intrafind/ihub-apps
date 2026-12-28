---
description: "Let people black out or label personal data in a document before they share it: the Redact a document app."
audience: admin
type: how-to
---

# Redact a Document

People upload a document, check what iHub found, and download a copy in which personal data is
blacked out or replaced by labels such as `NAME_1`. iHub checks the copy before anyone can download
it: none of the redacted values may be left in it.

This is a preview feature. It is off until you switch it on. It takes PDF files, Word files
(`.docx`) and text files (`.txt`, `.md`, `.csv`).

![The review: the document with what was found highlighted, and the list of what will be redacted](assets/screenshots/releases/redaction-review.png)

## Switch it on

1. Open **Admin → Features** and switch on **Redaction** (`redaction`).
2. The app **Redact a document** appears for everyone whose groups may use it. Change who may use
   it in **Admin → Apps**, as for any app.

## What people do

1. **Choose a file.** The file is stored encrypted. Only the person who uploaded it can open it.
2. **Check the list.** iHub highlights what it found in the document and lists it under
   **What will be redacted**. A click on an entry shows its place in the document, and a click on a
   highlighted place shows its entry in the list. People untick what should stay.
3. **Add what was missed.** In a text or Word file, select text in the document. The page says how
   often the text appears and how many of its places are already redacted. People then choose
   **Redact only this one** or **Redact all**. In a PDF, drag across a
   page to black out an area, such as a signature, a stamp or a photo. In both, type a word under
   **Redact a word or phrase everywhere**. **Everywhere** next to a finding adds its other places
   too.
4. **Choose what replaces it.** **Black bars** replace each place with `██████`. **Labels** replace
   each value with a label such as `NAME_1`, the same label for the same value. People then get a
   table that maps the labels back, once.
5. **Download.** If the check finds a redacted value in the result, nobody gets the file and the
   page says so.

## PDF files

- People see a picture of each page, with a box over each place that will be blacked out. A click
  on a box shows its entry in the list, where people untick it.
- The redacted PDF has a picture of each page and nothing else: no text, links, form fields,
  comments or attachments are left. The pages keep their size. People can no longer select or
  search text in it.
- iHub checks the result before anyone can download it. Each redacted character must have a place
  on the page, that place must show the character's ink, and it must be black in the result. The
  redacted values must also not be readable in the result's text. If one check fails, nobody gets
  the file.
- On a phone or tablet, a swipe scrolls through the pages. To draw a box with a finger, people tap
  **Draw boxes with your finger** first.
- A very long scan at a high resolution can be too large to keep. The page then says so. People
  upload fewer pages, or an admin lowers **Resolution of redacted PDF pages** for the app.
- With **Labels**, the label is written in white inside the black box.
- Values of form fields and comments are searched like the rest of the page.
- **Scanned pages** have their text in a picture. This includes a scan with a few words printed on
  it, such as a fax header or a page number. iHub reads them with text recognition, in English and
  German, and searches them like other pages. Text recognition can misread letters, so the review
  names these pages and asks people to check them. People draw boxes over anything that was missed.
  A page where recognition finds no text, such as a photo, is named too.
- **Signed PDFs** lose their signature, because any change breaks it. The review says so.
- PDFs protected by a password are refused. People remove the password and upload the file again.

## Word files

- People see the text of the document, one paragraph per line: the body, then the headers,
  footers, footnotes, endnotes and comments.
- **Pictures** are listed as findings named **Picture** and are ticked. A ticked picture becomes a
  grey box of the same size, and loses its name and alt text. People untick a picture to keep it,
  such as a logo.
- The redacted Word file keeps its layout and formatting. Only the redacted text changes.
- **Tracked changes** are accepted first, so deleted text never comes back. The review says so.
- **Embedded objects**, such as a spreadsheet inside the document or the data behind a chart, are
  removed, because iHub cannot check them. The review says so.
- Author names of comments and changes, and the document properties (author, title, subject,
  keywords, company, custom properties), are removed. So are the preview picture of the first page,
  the path of the attached template, and the data that content controls and SharePoint columns keep
  in the file.
- Redacted values are also taken out of link targets, field codes and picture descriptions.
- iHub checks the result: none of the redacted values may be left in its text, links, field codes,
  picture descriptions or properties.
- Word files protected by a password, and old `.doc` files, are refused. People remove the password,
  or save the file as `.docx`, and upload it again.

## What finds personal data

| Search | Finds | Needs |
| --- | --- | --- |
| Patterns | E-mail addresses, phone numbers, IBANs, credit card numbers, German tax IDs, and the word lists and patterns of your enabled [guardrails](guardrails.md) | Nothing |
| Name search | Names, places, organisations and dates of birth | An entity model under **Admin → Models**. Without one, the review says that the name search is not available, and the patterns still run |
| AI search | Personal data of any kind, also without a fixed format, such as a pet's name or an ID in free text | A chat model you pick on the app's **Redaction** card. Slower than the other searches, and it uses tokens |

## The AI search

- You pick the model under **Admin → Apps → Redact a document → Redaction**: tick **AI search**
  and choose **Model of the AI search** (`redactionConfig.engines` with `llm`,
  `redactionConfig.llmModel`). Any chat model works that can answer in a fixed JSON form; the list offers only those.
- **Cloud models:** the card warns when the model may run outside your organisation, because the
  whole text of every document is sent to it. A model counts as your own when its address is on
  this server or in a private network, or when you set its hosting to internal
  (`dataHandling.hosting: "internal"` in the model's settings).
- **Users always see the model.** The upload page names it before people choose a file, the
  waiting page shows how far it has read, and the review says which model was used.
- The model only names values. iHub then finds every place where each value is written, so the
  model can never mark text the document does not contain.
- **Guardrails only observe this call.** They record what they find, but they never mask or block
  it, because personal data is what the search is for.
- If the model fails or is switched off, the other searches still run and the review says so.
- Calls show in the usage report under the surface **Redaction**, and count against the person's
  usage limit.
- `redactionConfig.llmInstruction` adds your own request in the model's instructions, such as
  `{"en": "Also redact the names of pets."}`.

## Settings of the app

Open the app in **Admin → Apps**. The **Redaction** card sets:

- which searches run (`redactionConfig.engines`),
- what people may replace data with (`redactionConfig.outputs`),
- the largest file (`maxFileSizeMB`, 1 to 200, default 50),
- how long files are kept (`retentionHours`, 1 to 168, default 24),
- the resolution of a redacted PDF page (`pdfDpi`, 100 to 300, default 150). A higher value gives sharper
  pages and larger files,
- whether scanned pages are read with text recognition (`ocr`, default on). Switched off, scanned
  pages are not searched, and people draw boxes on them.

A PDF may have at most `maxPages` pages, and a text or Word file at most `maxPages` × 50 lines or
paragraphs (default 200 pages).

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
- Text recognition runs on the iHub server with tesseract.js and needs no internet access: the
  English and German language data ships with iHub. On first use iHub links it into
  `contents/data/tmp/ocr-languages`, so a read-only root file system works. It takes about two seconds and
  about 400 MB of memory per scanned page, one page at a time per job. The packages add about
  70 MB to the installation.
