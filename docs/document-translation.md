---
description: "Translate PowerPoint, Word, Excel and PDF files into other languages and keep their design, with your own models."
audience: admin
type: how-to
adminPage: /admin/features
---

# Document Translation

People translate a whole PowerPoint, Word or Excel file and get the same kind of file back: same
layout, pictures, charts, tables, formulas and notes, in another language. The texts go to the models you configured in
iHub and to no translation service.

Document translation is a preview feature and off by default. It translates `.pptx`,
`.docx` and `.xlsx` files. PDF files have [their own switch](#pdf-files).

## Switch It On

1. Go to **Admin → Features** and switch on **Document translation** (`documentTranslation`).
2. For chats, agents and workflows, also switch on **Agent Skills** (`skills`) there.

3. To offer the app, open **Admin → Apps → Translate documents**. Check the languages and the model
   under **Basics → Translation**, and publish the app. It is shipped unpublished.

## Use the App

1. Open **Translate documents** and drop a PowerPoint, Word or Excel file on the page, or select **Choose file**.
2. Under **To**, pick the language. The page names the model that gets the text and the day the files
   are deleted.
3. Select **Translate**. You can leave the page. The translation goes on, and it stands in the list of
   the app.
4. Select **Download**, or first **Check … places**.

![The check of a translation: the slides, the original above its translation, and the text with the wrong number](assets/screenshots/document-translation-check.png)

**The check** goes slide by slide, and in a Word file section by section: a section starts at each
heading. **To check** shows the texts where iHub found something, for example a number that differs.
**All texts** shows every text of the slide or section.

- **Edit** changes a translation. Formatted words stand between signs such as `⟨1⟩` and `⟨/1⟩`. Keep the
  signs, and the formatting stays.
- **Fine as it is** takes a text off the list.
- **Next place** goes to the next open text. On the keyboard, use Alt + ↓ and Alt + ↑.

**Pictures of the slides or pages** stand beside the texts when your installation converts files to PDF
(see [Show Pictures of Slides and Pages](#show-pictures-of-slides-and-pages)). A red frame marks a text to check, a
blue frame the text you selected. Select a text in a picture to go to it. After a change, the picture
follows within seconds.

A translated Word file can have more pages than the original. The check shows the page with the same text
on both sides. Turn the pages with the arrows, or select a section or a text.

![The check of a Word file: the original page beside the translated page, and the text with the wrong number](assets/screenshots/document-translation-check-word.png)

**An Excel file** is checked sheet by sheet, in two tables with the row and column names of Excel. They
scroll together. No PDF service is needed. The tables show the texts and numbers, not the charts and
colours. Of a long sheet you see the first 1,000 rows and 50 columns; **All texts** lists every text.

![The check of an Excel file: the original table above the translated table, and the cell with the wrong number](assets/screenshots/document-translation-check-excel.png)

Every change is in the next download. **Translate into another language** takes the same file again.

## Show Pictures of Slides and Pages

Without pictures, people check the texts and open the download in Office. With them, they see the
slide or page before and after.

1. Connect a service that converts files to PDF, as described in
   [PDF Preview of Office Files](pdf-preview.md). It is one integration for chats and translations.
2. Install the fonts of your files on that service. With other fonts, lines break differently.
3. Reload the page. The check shows the pictures.

A translation never waits for the pictures, and never fails because of them. The PDF files are deleted
together with the translation. The service gets the content of the file, but not the file name or the person.

The pictures are not made by Office: lines and pages can break differently there. What counts are the places iHub found in the file itself.

## Use It in Chats

Translation comes as the system skill `translate-document`. Add the skill to an app under
**Admin → Apps → (app) → Skills**, and allow PowerPoint, Word and Excel files in the app's upload settings. The app
needs a model that can call tools.

Then a person uploads a file and writes "Translate this into German". The assistant starts the
translation, shows how far it is, and hands the file back in its answer. People see neither the
skill nor the job behind it.

- **Any PowerPoint, Word or Excel file of the chat works:** one the person uploaded, or one the assistant made.
- **Stop keeps the work.** Asked again, the translation goes on where it stopped. The texts that are
  done are not translated and paid for a second time. The same holds after a restart of the server
  and after a reached usage limit.
- **The assistant names what needs a look,** for example a slide, a section or a cell where
  a number differs from the original.

## Use It in Agents and Scheduled Tasks

An agent that may use skills translates files too, also in a [scheduled task](scheduled-tasks.md)
with an attached file. A scheduled task runs as its owner, with the owner's usage limits.

The agent asks before it creates the file, as before every file it writes. Select **Approve & allow for
this chat** to be asked only once.

## Use It in Workflows

1. Open **Admin → Workflows → (workflow) → Edit the steps**.
2. In **Start**, add an input for files.
3. Add an **Agent step**. Under **Options → Skills it works with**, tick `translate-document`.
4. Write what the step does, for example "Translate the presentation into German".

The person who starts the workflow adds a `.pptx`, `.docx` or `.xlsx` file in the start dialog. The translated file is a
download on the page of the run. Started from a chat, it is part of the answer.

Later steps can use the file too. The files of a run are deleted with the run.

## What Is Translated

| Part of the file | Translated |
| --- | --- |
| Titles, texts, tables, grouped shapes, text boxes | Yes |
| Speaker notes in PowerPoint | Yes |
| Headers, footers, footnotes and endnotes in Word | Yes |
| Table of contents in Word | Yes. Word asks to update it when the file is opened; that brings the page numbers up to date |
| Links | The words, not the address |
| Descriptions of pictures in Word | Yes |
| Titles, axes and labels of charts, with the data behind them | Yes |
| Texts of SmartArt diagrams | Yes |
| Texts in the cells of Excel, column names, drop-down lists, hints | Yes |
| Texts inside formulas in Excel | Yes, with the same word as in the cells (see [Formulas in Excel](#formulas-in-excel)) |
| Names of Excel sheets, pivot tables, print headers | No |
| Texts inside pictures, comments, texts of the slide design, fields that Word fills from the document properties | No. iHub names them |

In PowerPoint, a translated text is often too long for its box. iHub makes the letters of a text box smaller when the text would
not fit, down to a readable size. Below that size it leaves the text as it is and marks the slide. In Word, the text moves to the next line or page.

**Not accepted:** files with macros or a password, old `.ppt`, `.doc` and `.xls` files, and Word files with
tracked changes. Accept or reject the changes in Word first.

iHub checks every translation: numbers, addresses, lost formatting, texts that stayed in the original
language and texts that do not fit. The checks do not judge the wording. **A person has to read a
translation before it is used.**

## Formulas in Excel

A formula can look for a text: `=SUMIF(A:A,"Open",B:B)` adds up the rows with the word "Open". When only
the cells are translated, the sum becomes 0 and Excel shows no error. So iHub translates each text once for
the whole file, and uses the same word in cells, lists and formulas.

Some texts stay in the original language, because the formula would calculate something else:

- **Texts a formula takes apart or sorts by,** for example with `LEFT`, `SEARCH` or `EXACT`. The result
  page names how many.
- **Two texts with the same translation.** One of them stays and is a place to check. Give it another
  word.
- **Texts that are too long** for a drop-down list or a column name.

Excel calculates all formulas again when somebody opens the file.

**Compare the results before you use the numbers.** The result page says when formulas compare texts. Put
the original and the translation beside each other, and look at the totals.

## PDF Files

Switch on **Admin → Features → Document translation: PDF files** (`documentTranslationPdf`), in addition to
**Document translation**. It is off by default. Then the app, chats, agents and workflows take `.pdf` files too.
In a chat app, also allow PDF files in the upload settings.

**A translated PDF is for reading, not for sending out.** In a PDF, text cannot move to the next page. iHub takes out
the text of each paragraph and writes the translation in its place. Pictures, lines and colours stay as they are. If you have the
Word or PowerPoint file, translate that one: the result is better.

![The check of a PDF file: the original page beside the translated page, and the text with the wrong number](assets/screenshots/document-translation-check-pdf.png)

The check shows both pages beside each other. It needs no service that converts files.

- **Longer texts** first take the free room beside and below them. Then the letters get smaller, down to 70 %. Places with
  clearly smaller letters, or with text that still does not fit, are listed.
- **Fonts.** The translation uses free fonts with the same widths as Arial, Times New Roman, Calibri, Cambria, Georgia
  and Courier New. Open Sans and Roboto stay the same. Other fonts are replaced by the nearest one, unless you
  [upload them](#upload-the-fonts-of-your-company).
- **Languages.** iHub writes PDF files only in languages with Latin, Greek or Cyrillic letters. Other languages are not offered.
- **What stays in the original language:** scanned pages, texts inside pictures, comments and form fields. The result
  page names them.
- **What is removed:** digital signatures, because the content changed, and the hidden structure for screen readers. Do not
  publish a translated PDF where accessible files are required.

**Not accepted:** PDF files with a password or a protection against changes, and files that have only scanned pages.

### Upload the Fonts of Your Company

A translated PDF file keeps the font of your company when you upload that font.

1. Open **Admin → Document templates**. The section **Company fonts** is there when PDF translation is switched on.
2. Select **Upload fonts** and choose the files: `.ttf` or `.otf`, one for each style, up to 20 MB each and 100 in total.
3. Look at the list. It names the usual styles that are not uploaded. A free font is used for them.

![The section Company fonts with an uploaded font, two of its styles, and the note which styles are not there](assets/screenshots/company-fonts.png)

- iHub finds the font by the name inside the PDF file. A letter that the font does not have is written in a free font.
- **Check the licence.** It must allow the font on a server and inside PDF files. iHub refuses a font file that says it must
  not go into documents. It cannot check your contract.
- **Not accepted:** web fonts (`.woff`, `.woff2`), font collections (`.ttc`) and variable fonts. Ask for the single styles.
- **Where they are kept:** with the other stored files, on disk or [in S3](stored-files.md), encrypted when that is switched
  on. When you move to S3 later, copy the stored files as described there.
- After you delete a font, new translations use a free font. Finished files stay as they are.

## Settings of the App

Under **Admin → Apps → (app) → Basics → Translation**. An app of the type **Document translation** can
also be created a second time, for example with other languages for another group.

| Setting | Key in `translationConfig` | Default |
| --- | --- | --- |
| File types | `formats` | `pptx`, `docx`, `xlsx`, and `pdf` when PDF files are switched on |
| Languages people can translate into | `targetLanguages` | English, German, French, Spanish, Italian, Dutch, Polish, Portuguese |
| Extra instructions for the model | `styleNote` | none |
| Largest file | `maxFileSizeMB` | 25 MB |
| Most words in one file | `maxWords` | 50,000 |

The model is the one under **AI model** (`preferredModel`), else the first model the person may use.

## Settings of the Installation

| Setting | Where | Default |
| --- | --- | --- |
| Days a translation is kept after its last change | **Admin → Platform → Limits & retention** (`documentTranslation.retentionHours`) | 7 days |
| Translations at the same time | the same page (`documentTranslation.maxConcurrentJobs`) | 4 |
| Model calls of one translation at the same time | the same page (`documentTranslation.callsPerJob`) | 2 |
| Longest run of one translation | the same page (`documentTranslation.maxJobMinutes`) | 120 minutes |

One person runs one translation at a time and keeps up to 20. The tokens count in the usage limits
and usage reports of the person who asked for the translation.

## Who Can See a Translation

Only the person who started it. Administrators cannot open the files or texts of others. Document
texts and file names do not appear in the server log, the run log or telemetry. An
[export of the configuration](admin-ui.md#backup-restore) leaves translations out.

A translation of a chat is deleted with its chat. All translations of a person are deleted with
their account.

## Use the API

The endpoints below need a signed-in user and an app of the type `translation`. Every endpoint
returns `404` for a translation of another person.

| Request | What it does |
| --- | --- |
| `POST /api/services/documents/translations` | Uploads a file (`multipart/form-data` with `file` and `appId`). Returns `201` |
| `POST /api/services/documents/translations/{id}/_duplicate` | Takes the same file again, for another language. Returns `201` |
| `POST /api/services/documents/translations/{id}/_start` | Starts it, or goes on after a stop. Body: `targetLanguage`, optional `sourceLanguage`. Returns `202` |
| `GET /api/services/documents/translations` | Lists your translations, with `limit`, `cursor` and `appId` |
| `GET /api/services/documents/translations/{id}` | Status, progress and what needs a look |
| `POST /api/services/documents/translations/{id}/_cancel` | Stops it and keeps the finished texts |
| `GET /api/services/documents/translations/{id}/segments` | The texts with their translation. `open=true` lists only those to check, `part` those of one slide, section, sheet or page |
| `GET /api/services/documents/translations/{id}/sheets/{part}` | A sheet of an Excel file as a table. Its cells name the texts by `id` |
| `PATCH /api/services/documents/translations/{id}/segments/{segmentId}` | Changes a text (`text`, `applyToAll`) or marks it as checked (`checked`) |
| `GET /api/services/documents/translations/{id}/result` | Downloads the translated file |
| `GET /api/services/documents/translations/{id}/preview?side=…` | The original (`original`) or the translated file (`translation`) as PDF. Returns `503` when no service converts files; a PDF file needs none. Not for Excel files |
| `DELETE /api/services/documents/translations/{id}` | Deletes the translation and its files. Returns `204` |

## Check That It Works

The metric `ihub.translation.duration` counts translations by how they ended, and
`ihub.translation.findings` what the checks found. See
[Telemetry](telemetry.md#metrics).
