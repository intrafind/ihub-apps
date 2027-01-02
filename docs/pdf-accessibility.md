---
description: "Repair whole archives of PDF files for screen readers: same look, with headings, tables, reading order and picture descriptions."
audience: admin
type: how-to
adminPage: /admin/features
---

# PDF Accessibility

People upload one PDF, a few, or a ZIP archive with thousands. They get copies that look the same and
that a screen reader can follow. The copies have headings, lists, tables, a reading order, a language,
names of form fields and descriptions of pictures.

**A program cannot decide alone whether a document is accessible.** iHub repairs what it can find out,
and lists the pages it is not sure about. A person checks these pages before the files are published.

- **Default:** off. This is a preview feature.
- **Where:** **Admin → Features → PDF accessibility repair** (`features.pdfAccessibility`).
- **Who may use it:** signed-in people whose group has the app **Repair PDFs for accessibility**.
- **Restart:** not for the feature and the app. Restart the server after you edit `platform.json`.
- **Impact:** a repair keeps processors busy, and each file is stored twice until the repair is deleted.
  With a model, pictures of the pages go to that model.
- **Undo:** turn the feature off. iHub deletes the files that are still stored when their time is over.

## Turn it on

1. Open **Admin → Features** and turn on **PDF accessibility repair**.
2. Open **Admin → Apps → Repair PDFs for accessibility** and enable the app. iHub ships it turned off.
3. For descriptions of pictures and a check of each page, set up a model that reads images. See
   [What a model does](#what-a-model-does).
4. For the technical check, connect veraPDF. See [The automatic check](#the-automatic-check).

Start with a small archive to see how long your server takes.

## Use the app

1. Open **Repair PDFs for accessibility**.
2. Choose the **Language of the files**, or let iHub take it from each file.
3. Leave **Let an AI model help** selected when a model may see the pages.
4. Drop PDF files or a ZIP archive on the page, or select **Choose files**. The repair starts right after
   the upload. You can leave the page.
5. Look at the list of files. **Repaired, please look at it** means that pages wait for you.
6. Select **Download all as ZIP**. The archive has the same folders as yours, and a report.

![The files of an archive: two are repaired and have pages to look at, one is damaged, and one is not a PDF](assets/screenshots/pdf-accessibility-result.png)

Every file of your archive is in the download. Files that iHub could not repair are in it as they came, and
the report says why. Only files over the size limit are missing; the report names them.

The column **Good to know** of the report names three more cases:

- The original was protected against changes or copying. The copy has no such protection.
- iHub could not write your last changes into the copy. You get the copy from before them. iHub keeps your
  changes and tries again at a download one hour later, or after your next change.
- There is no repaired copy in the archive, so the file is the original.

### Look at a page

Select **Look at it** beside a file. **Pages to look at** lists the pages with the reason. Look at a few
other pages too before you publish a file: a page that is not on the list can still be read wrongly.

- **Before and after** shows the original page beside the copy.
- **Reading order** numbers the blocks of the page. The list beside it shows what a screen reader says.
- **Pictures** has the description of each picture. Write or correct it, or mark the picture as decoration.
- **Title and language** is what a screen reader says and uses first.
- **This page is fine, I have looked at it** takes the page off the list.
- **Correct this page** changes how the page is read. See [Correct a page](#correct-a-page).

![The page of a file with numbers in the reading order, and the picture that needs a description](assets/screenshots/pdf-accessibility-order.png)

| Reason | What to do |
| --- | --- |
| The reading order is not certain | Compare the numbers with the page. If they are wrong, select **Correct this page** |
| A table may be read wrongly | Check the header cells and the order of the cells in the list. Set the header rows and columns under **Correct this page** |
| The page is a picture without text | iHub found no text on this scan. Check the page or replace it |
| The text was read from a scan and may contain errors | Compare the list with the page. Look at names, numbers and stamps first |
| Numbers in the scan could not be read reliably. Some may be missing or wrong | Compare every number with the page. iHub leaves out a number that it cannot read for sure |
| Some text is drawn as shapes, so a screen reader cannot read it | Write down what the drawn letters say in the description of the picture |
| A picture needs a description | Write one, or mark the picture as decoration |
| A form field has no clear name | Give the field a name in the program that made the form |
| A link does not say where it leads | Change the words of the link in the source document |
| A text may be read out with wrong letters | Compare the list with the page. The font of the file does not say which letters it shows |
| A text on the page may not be read out | Look for words and numbers that the list leaves out. Numbers in a picture belong in its description |
| A text may be read out that cannot be seen on the page | If a text in the list is not on the page, select **Correct this page** and **Do not read** |
| The page may look different from the original | Compare the two pictures |
| The model could not check how this page is read | Compare the order of the list with the page. The check by the model ended with an error |

### Correct a page

Select **Correct this page** beside the list of what a screen reader says. Each block of the page has a
number, which is also on the picture of the page. Everything works with the keyboard.

![A page with numbered blocks, and beside it a list to move each block and to say what it is](assets/screenshots/pdf-accessibility-correct.png)

- **The arrows** move a block up or down in the reading order.
- **The list of kinds** says what a block is: text, a heading with its level, a list entry, a caption or a
  picture. When a text becomes a picture, its words become the description.
- **Join with the next one** makes one block of two, for example when a paragraph is cut in half.
- **Do not read** leaves a block out. **Read it** takes it back.
- **Header rows** and **Header columns** say which cells of a table name the others. If it is no table,
  choose whether its cells are read row by row or column by column.

**Undo** takes back one step. **Save the page** saves all steps at once and takes the page off your list,
unless a picture on it still needs a description. iHub then writes the copy again from the original.

No text can get lost, and nobody can change the words. iHub closes gaps between heading levels: after level 1,
a level 4 becomes level 2.

You cannot do these things here:

- Change single cells of a table, or cut a paragraph or a table in two.
- Change the words of the text. Correct them in the source document.
- Take a joined block apart after you saved it.
- Correct a text that began on an earlier page. Correct it on the page where it starts.

## Scanned pages

iHub reads the text of scanned pages and puts it invisibly behind the picture of the page. A screen reader can
then read the page, and people can search it. This text recognition runs on your server; no page leaves it.

- It reads German and English, and turns sheets that lie on their side.
- It can misread letters. The page is on the list, unless a model compared its words and found them right.
- One page takes several seconds. Reading stops after 60% of the time for one file, which is about 60
  pages with the default. The other pages stay pictures and are on the list.
- For longer scans, raise **Longest repair of one file**. One single page gets at most two minutes.
- Maps, drawings and photos on a scan become one picture that needs a description. Stamps, signatures and
  most words on a large map are not read.
- iHub skips empty pages, such as the back of a sheet.
- Some scans have text from an older program. iHub compares it with its own reading, keeps the better words,
  and lists the page when a number stays unclear.

To turn the reading off, set `pdfAccessibility.readScans` to `false` in `platform.json`.

## What iHub does not repair

- **Signed files.** Every change breaks the signature. Repair the file first, and sign the copy.
- **Files that open only with a password,** damaged files, and dynamic XFA forms.
- **Files over the limits** for size, pages or time.
- **Everything that is not a PDF,** and archives inside an archive.

One bad file never stops the others.

## What a model does

A model helps only when the person leaves **Let an AI model help** selected, and may use a model that reads
images.

iHub takes the model named in the app's configuration (`preferredModel`). Without one, it takes
`pdfAccessibility.modelId` in `platform.json`, and then the first model that reads images. The model gets
pictures of whole pages with their texts, so choose one that may see these files.
[Guardrails](guardrails.md) and usage limits apply as in a chat.

Without a model, people write all descriptions, and pages stay as the rules of iHub read them.

iHub respects the context window of the model (`contextWindow`). With a small window, it asks about a large map in
parts. When a question leaves no room for a useful answer, iHub does not ask. The picture then stays on the list for a
person, and the server log has a warning.

### Descriptions of pictures

The model describes only pictures that have no useful description yet. A file name or a repeated caption does
not count as one. Plain backgrounds and pictures that come back on each page are decoration.

- **Charts** get a sentence and a list of their values. iHub compares each value with the numbers in the
  file, and leaves out a value that does not fit. Values that are read off an axis are called "about".
- **Maps** get their legend, their scale and the places with their class. iHub compares the names with the file.
- **Organisation charts and other diagrams** get the words of their boxes from the file. iHub follows the
  lines to say which box belongs under which. What only the model saw starts with "Nicht sicher" (not certain).
- **Text in a picture**, such as a date or an address, becomes part of the description.

The page goes on your list when iHub left something out or the model was not sure. It also does when the file has
nothing to compare with. The last case is usual for charts and maps that are photos or scans. A description says
openly what is missing. It holds 12,000 characters at most.

### A second look at each page

iHub finds the reading order, headings, lists and tables by rules. The model then compares each page with what a
screen reader says.

- **It never writes or changes the text of a page.** It can only move, name and group what is there. iHub refuses
  a correction that would lose or repeat a text.
- **It can take a page off your list** when iHub doubted only the order, a table or clean text from a scan.
  The model has to find exactly that right. Pages with other reasons stay.
- **It can put a page on your list** when it finds a mistake that it cannot correct, or is not sure. On a
  form, that includes fields that are not read beside their own question.
- **It skips** pages with almost no text.

One look takes about 4,000 to 5,000 tokens, and a corrected page takes two looks. To turn the second look off for
everybody, set `pdfAccessibility.reviewPages` to `false` in `platform.json`.

## The automatic check

iHub can send each copy to a [veraPDF](https://verapdf.org) service that you run. It checks the technical
rules of the standard PDF/UA-1.

1. Run the REST service of veraPDF in your network.
2. Enter its address in `platform.json`, and restart the server:

   ```json
   { "pdfAccessibility": { "veraPdfUrl": "http://verapdf.example.com:8080" } }
   ```

The list then says **Passes the automatic check** or **The automatic check found problems**. The service gets the
content of the file, but not its name or the person. If the service does not respond, the repair goes on and the
list says so. For a certificate of your own, add the host to the [SSL settings](ssl-certificates.md).

**A pass is not a verdict.** The check does not know whether the reading order makes sense or a description is
right. Look at the listed pages in any case.

## Limits and settings

| Setting | Where | Default |
| --- | --- | --- |
| Days a repair is kept after its last change | **Admin → Limits & retention** (`pdfAccessibility.retentionHours`) | 7 days |
| Repairs at the same time | the same page (`pdfAccessibility.maxConcurrentJobs`) | 2 |
| Files at the same time per repair | the same page (`pdfAccessibility.filesAtOnce`) | 2 |
| Files per repair | the same page (`pdfAccessibility.maxFiles`) | 2,000 |
| Pages per file | the same page (`pdfAccessibility.maxPagesPerFile`) | 2,000 |
| Longest repair of one file, without the time a model needs | the same page (`pdfAccessibility.maxMinutesPerFile`) | 10 minutes |
| Largest upload. Its archives may hold four times as much when unpacked | `pdfAccessibility.maxUploadMB` in `platform.json` | 500 MB |
| Largest file | `pdfAccessibility.maxFileMB` in `platform.json` | 100 MB |
| Reading of scanned pages | `pdfAccessibility.readScans` in `platform.json` | On |
| Second look at each page by a model | `pdfAccessibility.reviewPages` in `platform.json` | On |

- **Memory.** Each file is repaired in a process of its own, which gets none of the server's settings and keys.
  iHub ends the process at the time limit, or when it holds 2 GB. Plan for 2 GB times the files at the same time
  times the repairs at the same time: 8 GB with the defaults. Most files need less than 0.5 GB. On a small
  server, set both numbers to 1.
- **Uploads.** A proxy in front of iHub has its own limit for uploads. Raise it to the size of your archives.
- **Per person.** One person runs one repair at a time and keeps up to 20.
- **Slow files.** After three files in a row that took too long, each of the next ones gets a tenth of the time.
  A whole repair ends after the time of six files at their limit, plus 15 seconds for each repaired page. That is 60
  minutes with the default. iHub keeps the finished files, and **Continue** goes on with the others.
- **Waiting.** After 10 minutes, a repair makes room when another person waits, and goes on afterwards.
- **Restart of the server.** A repair goes on with the first file that is not finished. Files that were open when the
  server stopped run alone first. iHub gives up a file that stops the server twice.

## Who can see a repair

Only the person who started it. Administrators cannot open the files of others. File names and texts do not appear
in the server log or telemetry. The audit log records who uploaded, downloaded, changed and deleted a repair.

An [export of the configuration](admin-ui.md#backup-restore) leaves repairs out. iHub deletes all repairs of a
person with their account.

## Use the API

The endpoints need a signed-in user. Every endpoint returns `404` for a repair of another person.

```bash
curl -b cookies.txt -F "appId=repair-pdfs" -F "files=@archive.zip" -F "language=de" \
  https://ihub.example.com/api/services/documents/accessibility-repairs
```

The usual steps, each after `/api/services/documents/accessibility-repairs`:

| Request | What it does |
| --- | --- |
| `POST` | Uploads `files` for the app `appId` and starts. Optional: `language`, `describePictures`, `reviewPages`. Without `reviewPages`, the value of `describePictures` counts. Returns `202` |
| `GET /{id}` | Status, counts, and where it is now |
| `GET /{id}/files` | The files, with `limit`, `cursor` and `status` |
| `GET /{id}/report?format=…` | The report as `json` or `csv` |
| `GET /{id}/archive` | All files as a ZIP archive with the report |
| `DELETE /{id}` | Deletes the repair and its files. Returns `204` |

You can also stop and resume a repair, describe pictures, and correct pages. The API reference of your server at
`/api/docs` has every request with its fields and error codes.

## Check that it works

The metric `ihub.pdf_accessibility.file.duration` counts files by what became of them, and
`ihub.pdf_accessibility.pages_to_check` the pages for a person. `ihub.pdf_accessibility.page_steps` counts pages
that were read from a scan, looked at by a model or corrected by a person. See
[Telemetry → Metrics](telemetry.md#metrics).
