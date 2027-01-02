---
description: "Repair whole archives of PDF files for screen readers: same look, with headings, tables, reading order and picture descriptions."
audience: admin
type: how-to
adminPage: /admin/features
---

# PDF Accessibility

People upload one PDF, a few, or a ZIP archive with thousands. They get copies that look the same and
that a screen reader can follow: with headings, lists, tables, a reading order, a language, names of
form fields and descriptions of pictures. iHub lists the pages a person has to look at.

**A program cannot decide alone whether a document is accessible.** iHub repairs what it can find out,
and names what it is not sure about. A person checks these pages before the files are published.

PDF accessibility repair is a preview feature and off by default.

## Switch It On

1. Go to **Admin → Features** and switch on **PDF accessibility repair** (`pdfAccessibility`).
2. Open **Admin → Apps → Repair PDFs for accessibility** and publish the app. It is shipped unpublished.
3. If you want descriptions of pictures and a second look at each page, set up a model that reads
   images. See [Descriptions of Pictures](#descriptions-of-pictures) and
   [A Second Look at Each Page](#a-second-look-at-each-page).
4. If you want the automatic check, connect veraPDF. See [The Automatic Check](#the-automatic-check).

The repair needs no other service. It runs on your iHub server and keeps processors busy, so start with
a small archive. To switch it off, switch off the feature. Files that are still kept are deleted when
their time is over.

## Use the App

1. Open **Repair PDFs for accessibility**.
2. Choose the language of the files, or let iHub take it from each file.
3. Drop PDF files or a ZIP archive on the page, or select **Choose files**. The repair starts right after
   the upload. You can leave the page.
4. Look at the list of files. **Repaired, please look at it** means that pages wait for you.
5. Select **Download all as ZIP**. The archive has the same folders as yours, and a report.

![The files of an archive: two are repaired and have pages to look at, one is damaged, and one is not a PDF](assets/screenshots/pdf-accessibility-result.png)

Every file of your archive is in the download. Files that could not be repaired are in it as they came.
The report says which ones, and why. Files over the size limit are only named in the report.

The column **Good to know** of the report names three more cases:

- The original was protected against changes or copying. The copy has no such protection.
- Your last changes could not be written into the copy. You get the copy from before them. iHub keeps your
  changes and tries again at a download one hour later, or after your next change.
- There is no repaired copy in the archive, so the file is the original.

### Look at a Page

Select **Look at it** beside a file. **Pages to look at** lists the pages with the reason.

A page that is not on the list can still be read wrongly, most often where a page has side headings,
prices or wide tables. Look at a few of these pages too before you publish a file.

- **Before and after** shows the original page beside the copy.
- **Reading order** draws numbers on the page. The list beside it shows what a screen reader says.
- **Pictures** has the description of each picture on the page. Write or correct it, or mark the picture
  as decoration. iHub then writes the copy again from the original.
- **Title and language** is what a screen reader says and uses first.
- **Form fields** keep the names from the author. iHub replaces a name only when it says nothing, such as
  "undefined", or clearly belongs to another field.
- **This page is fine, I have looked at it** takes the page off the list.
- **Correct this page** changes how the page is read. See the next section.

![The page of a file with numbers in the reading order, and the picture that needs a description](assets/screenshots/pdf-accessibility-order.png)

| Reason | What to do |
| --- | --- |
| The reading order is not certain | Compare the numbers with the page. If they are wrong, select **Correct this page** |
| A table may be read wrongly | Check the header cells and the order of the cells in the list. You can set the header rows and columns under **Correct this page** |
| The page is a picture without text | The page is a scan, and iHub found no text on it. A person has to check it or replace it |
| The text was read from a scan and may contain errors | Compare the list with the page. Look at names, numbers and stamps first |
| Some text is drawn as shapes, so a screen reader cannot read it | The letters of a heading, a line or a logo are drawings. Write down what they say in the description of the picture |
| Numbers in the scan could not be read reliably. Some may be missing or wrong | Compare every number with the page. iHub leaves out a number when it cannot read it for sure |
| A picture needs a description | Write one, or mark the picture as decoration. When the model was not sure that a picture is decoration, a screen reader skips it until you decide |
| A form field has no clear name | Give the field a name in the program that made the form |
| A link does not say where it leads | Change the words of the link in the source document |
| A text may be read out with wrong letters | Compare the list with the page. The font of the file does not say which letters it shows |
| A text on the page may not be read out | Look for words and numbers that the list leaves out. Numbers in a picture belong in its description |
| A text may be read out that cannot be seen on the page | Compare the list with the page. If a text in the list is not on the page, select **Correct this page** and **Do not read** |
| The page may look different from the original | Compare the two pictures |
| The model could not check how this page is read | Compare the order of the list with the page. The automatic check by the model ended with an error |

### Correct a Page

Select **Correct this page** beside the list of what a screen reader says. Each block of the page has a number,
which is also on the picture of the page. Everything works with the keyboard.

![A page with numbered blocks, and beside it a list to move each block and to say what it is](assets/screenshots/pdf-accessibility-correct.png)

- **The arrows** move a block up or down in the reading order.
- **The list of kinds** says what a block is: text, a heading with its level, a list entry, a caption or a picture.
  When a text becomes a picture, its words become the description.
- **Join with the next one** makes one block of two, for example when a paragraph is cut in half.
- **Do not read** leaves a block out. You find it under **Not read on this page**, and **Read it** takes it back.
- **Header rows** and **Header columns** say which cells of a table name the others. If it is no table,
  choose whether its cells are read row by row or column by column.

**Undo** takes back one step. **Save the page** saves all steps at once. The page then leaves your list, unless
one of its pictures still needs a description. iHub writes the copy again from the original, which looks the same as before.

iHub checks a correction in the same way as one of a model: no text can get lost, and you cannot change the words.
A heading level cannot be skipped. After a heading of level 1, iHub makes level 2 of a level 4.

These corrections are not possible here:

- Cells of a table one by one, and a paragraph or a table that has to be cut in two.
- The words of the text. Correct them in the source document.
- A joined block, once it is saved, cannot be taken apart again.
- A text that began on an earlier page. Correct it on the page where it starts.

## Scanned Pages

iHub reads the text of scanned pages and puts it invisibly behind the picture of the page. A screen
reader can then read the page, and people can search it. The text recognition runs on your server; no
page leaves it.

- It reads German and English. It can misread letters, so every page it read stays on the list for a person.
- One page takes several seconds. Reading stops after 60 % of the time for one file, about 60 pages with
  the default, and more when the server has free processors. The other pages stay pictures and are on the list. For longer scans, raise **Longest repair of one file**.
- A large map, drawing or photo on a scanned page becomes a picture that needs a description. Several on one
  page are one picture. Stamps and signatures are not described. Most words on a large map are not read.
- An empty page, such as the back of a sheet, is skipped and is not on the list. A page with faint writing, a light
  stamp or only a page number stays on the list.
- Sheets that were scanned on their side are turned and read. They take about as long as upright ones.
- Some scans already have text from an older program. When it has errors, iHub reads the page again and keeps
  the better words of both texts. A number or date that the two texts read differently is read a third time. When
  it stays unclear, the page is on the list for a person.
- Some fonts say the wrong letters. iHub reads them from the picture of the page and corrects the text. When it
  is not sure, the page stays on the list.
- Reading one page stops after two minutes. The page then stays a picture and is on the list.
- When the old text of a scan is only signs, as on many scanned maps, iHub removes it. The map becomes a picture that
  needs a description.

To switch the reading off, set `pdfAccessibility.readScans` to `false` in `platform.json`.

## What Is Not Repaired

- **Signed files.** Every change breaks the signature. Repair the file first, and sign the copy.
- **Files with a password** to open them, damaged files, and dynamic XFA forms.
- **Files over the limits** for size, pages or time.
- **Everything that is not a PDF,** and archives inside an archive.

One bad file never stops the others.

### Files That Take Too Long

- After three files in a row that took too long, each of the next ones gets a tenth of the time.
- A repair ends when it used up its time: that of six files at their limit (60 minutes with the default),
  and 15 seconds more for each repaired page. The finished files are kept. **Continue** goes on with the others.
- After 10 minutes, a repair makes room when another person waits. It goes on after that one.

## Descriptions of Pictures

A picture without a description goes to a model only when both are true:

- The person leaves **Let an AI model describe pictures** selected.
- There is a model that reads images and that the person may use.

The model gets the picture and the words close to it, not the whole file. It describes only what it sees.
When it is not sure, the picture stays on the list for a person.

iHub also finds pictures that lie behind text, in the cell of a table or in several strips. Plain backgrounds and pictures
that come back on each page are decoration.

A text that stands in a picture and beside it is read once. The description then quotes only its first words.

**Charts.** A chart is one picture together with its numbers and names. Its description is a sentence and a list of its values.
iHub compares each value with the numbers in the file:

- A number that does not stand in the chart, or belongs to another bar, is left out. The page is on your list.
- When values are left out, the description says how many are missing.
- In a pie or ring chart, iHub measures the slices to find the name of each share. When a name cannot be proven, the
  description says that it is not sure. The page is on your list.
- Words that run along a circle are read as whole words. In a chart of rings, the description says each number with the
  names of its ring and its part, when every field has one number.
- Texts beside a chart that explain its parts are said too, when the model leaves one out.
- A long list is said in a short form: the names of the measures come once, then each place with its values.
  When it is still too long, the highest, the lowest, the first and the last value of each series stay.
- A value the model read off the axis is called "about". One it cannot read is called "not readable".
- When the bars have no written numbers, the description says which bar is the highest and which is the lowest. iHub
  measures this in the drawing. When it cannot tell for sure, the description says so.
- An age pyramid has too many bars to read each one. iHub measures them and says for both sides at which age the longest
  bar is, and at which ages the bars are clearly shorter. When it cannot measure them, the description gives no values,
  and the page is on your list.
- Some bars have no written number. When iHub can measure all bars of the chart for sure, the description says their
  values.
- iHub checks which curve a written number belongs to. When the model named another curve, iHub corrects it, and the page is
  on your list.
- iHub adds the source, the date and the unit from the picture when the model leaves them out.
- When a chart compares two groups and values of one group are missing, the description says so. The page is on your list.
- When a page shows the same small chart several times, each one has its own description, with its heading as its name.
- When a page shows two charts, the description of each one begins with its title and year, unless it says them already.
- When the model leaves out the values, the highest value or the legend, iHub asks it once more. When they are still missing, the page is on your
  list.
- When numbers of a chart are still read as loose text, the page is always on your list.
- Sometimes the author described a chart without its values. iHub keeps these words and adds the values, when the file
  shows which name each number belongs to.
- When the chart is a photo or a scan, there is nothing to compare with. Its page is always on your list.

**Curves.** The description names the first, the last, the highest and the lowest value, and clear peaks and slumps.

**Drawn plans.** Paragraphs, lists, tables and the title block of a plan stay text. Only the loose labels belong to its drawings.

**Maps.** A map is one picture together with the names on it, its scale and its legend. Its description says each entry
of the legend. When the model leaves out an entry, the scale or the title in the picture, iHub adds it from the file. The same goes for
the numbers and dates of a text box on the map. Of many numbers on a map, the description says how many there are, the
highest and the lowest.

- The description also says which entry of the legend a place on the map belongs to, for example a district and its color.
- When a number is printed at each place, the description says it with the name of the place. iHub takes both from the
  file. Numbers whose place is not sure are listed for themselves, and the page is on your list.
- iHub compares the names with the words in the file. A name that does not stand there is left out.
- Names on the map that have no entry are listed at the end, under "Ohne Zuordnung" (without a class). When there are many, the
  page is on your list.
- iHub also measures the color at the name of a place. Where the model was wrong or not sure and the color is clear, the
  description gives the entry of this color, under "Farbe der Fläche am Namen" (color of the area at the name).
- A name on a map can stand for several areas with different colors. The description then says "(teils)" (partly) after
  the name. When a map has many more areas than names, the description says that it names only the color at the name.
- When numbers stand on colored signs, such as pins, and the legend names the colors, the description lists the
  numbers for each entry of the legend. iHub reads them from the file.
- When the color of a place is not clear, the description names the place and says that it could not be matched for
  sure. The page is on your list.
- When the map is a plain image, iHub cannot compare its places with the file. The description is then a proposal, and the
  page is always on your list. The same goes for a chart whose values can only be read by eye,
  unless its curves in the file prove them.
- On such an image, the description lists the numbers the model read, each with its place. When the model left numbers out,
  the description says about how many.
- When nobody and no model has described a map, iHub still says the entries of its legend, under their headings, and its scale. The page stays on your
  list.
- The description says "at the top" or "on the left". It names north or south only when the map has a north arrow that
  points up, or when the document says so. Otherwise iHub asks the model once more. When iHub leaves out a sentence for
  this reason, the page is on your list, unless the rest still says every name and number of the picture.

**Organisation charts and other diagrams of boxes.** A diagram is one picture together with the words in its boxes. iHub takes
the words from the file, and follows the lines in the drawing to say which box belongs under which.

- The description also says where an arrow leads to, with the words at the arrow: "Von „Antrag prüfen“ führt ein Pfeil zu:
  Bescheid (am Pfeil steht „ja“)". It says so only for arrows that iHub can measure in the file.
- What only the model saw in the picture starts with "Nicht sicher" (not certain). Boxes without a clear line are listed
  for themselves. In both cases the page is on your list.
- A very large chart can be too long for one description, which holds 12,000 characters. Phone and room numbers are left out
  first. When boxes are missing, the description says how many, and the page is on your list.

**Long descriptions** always end with a whole sentence. When something had to be left out, the page is on your list.

**Text in a picture**, such as a date or an address, is part of the description word for word.
When the picture has no text in the file, iHub cannot compare it. A size in it, such as "3.5 m²", puts the page on your list. A scale bar does not.

**Descriptions in the file.** One that only repeats the caption or is a file name counts as missing. It stays until
you or the model write a better one.

[Guardrails](guardrails.md) and usage
limits apply as in a chat. Without such a model, a person writes all descriptions.

iHub takes the model named in the app's configuration (`preferredModel`). Without one, it takes
`pdfAccessibility.modelId` in `platform.json`, and then the first model that reads images.

## A Second Look at Each Page

**Timetables and price tables in parts.** A later part of a table can leave out the names of its rows, such as the stops. When its
rows match the first part for sure, iHub links each value to the names in the first part. Screen readers that
support these links say the names. When iHub is not sure, the page is on your list.

iHub finds the reading order, headings, lists and tables by rules. A model that reads images can then
compare each page with what a screen reader says, and correct it. This happens only when both are true:

- The person leaves **Let an AI model check how pages are read** selected.
- There is a model that reads images and that the person may use. It is the same model that describes pictures.

The model gets a picture of the whole page and a list of its texts. Use a model that may see these files.

- **It never writes or changes text.** It can only move, name and group what is on the page. iHub checks each
  correction, and refuses one that would lose or repeat a text.
- **It can repair tables.** It says where the rows, columns and heads are, and iHub puts each text where it stands on
  the page. A table that goes on from the page before gets the heads from there. Two
  tables side by side that were read as one become two tables, and so do two tables below each other.
- **It can put loose labels back into their chart.** Names and numbers of a chart or map that were read as single words go
  into its picture. The page stays on your list until the picture has a description.
- **A corrected page is looked at again.** When the model then finds it right, the page is not on your list.
- **Small last wishes are applied.** When only headings, lists or paragraphs are left to correct after the
  second look, iHub corrects them, and does not put the page on your list for it. Order, tables, pictures and letters put it there, and so does a mistake that misleads a listener.
- **It can take a page off your list.** This happens when the page was there only because iHub doubted the order
  or a table, and the model finds exactly that right. iHub asks about each doubt by itself: a corrected table does not
  settle a doubt about a chart beside it. A clean scan without tables leaves the list when the model has compared its
  words. Pages with another reason stay on your list, such as a form field without a clear name.
- **It is asked about fields.** On a form with two or more fields, the page is on your list unless the model finds each
  field beside its own question.
- **Small mistakes need nobody.** When the model says that a mistake does not mislead a listener, the page is not
  put on your list for it. A page that iHub doubted itself stays there. Mistakes in tables, wrong letters, missing
  pictures and mistakes on pages with a chart always put it there.
- **Pages it is not sure about** are on your list, also when the rules had no doubt.
- **A wrong letter needs an example.** The model must name the wrong word and the word in the picture. iHub
  checks that the wrong word is on the page. The word of the model is never written into the file.
- **It is not asked about every page.** Pages with almost no text are left out.
- **Files that somebody tagged well** keep their own structure. The model does not look at them.

One look takes about 4,000 to 5,000 tokens. A corrected page takes two looks. [Guardrails](guardrails.md) and usage
limits apply as in a chat. When the model does not answer, the page stays as the rules read it.

To switch the second look off for everybody, set `pdfAccessibility.reviewPages` to `false` in `platform.json`.

## The Automatic Check

iHub can send each copy to a [veraPDF](https://verapdf.org) service that you run. It checks the technical
rules of the standard PDF/UA-1.

1. Run the REST service of veraPDF in your network.
2. Enter its address in `platform.json`, and restart the server:

   ```json
   { "pdfAccessibility": { "veraPdfUrl": "http://verapdf.example.com:8080" } }
   ```

The list then says **Passes the automatic check** or **The automatic check found problems**. The service
gets the content of the file, but not its name or the person. If the service does not answer, the
repair goes on and the list says so. For a certificate of your own, add the host to the
[SSL settings](ssl-certificates.md).

**A pass is not a verdict.** The check does not know whether the reading order makes sense or a description
is right. Look at the listed pages in any case.

## Settings of the Installation

| Setting | Where | Default |
| --- | --- | --- |
| Days a repair is kept after its last change | **Admin → Platform → Limits & retention** (`pdfAccessibility.retentionHours`) | 7 days |
| Repairs at the same time | the same page (`pdfAccessibility.maxConcurrentJobs`) | 2 |
| Files at the same time per repair | the same page (`pdfAccessibility.filesAtOnce`) | 2 |
| Files per repair | the same page (`pdfAccessibility.maxFiles`) | 2,000 |
| Pages per file | the same page (`pdfAccessibility.maxPagesPerFile`) | 2,000 |
| Longest repair of one file | the same page (`pdfAccessibility.maxMinutesPerFile`) | 10 minutes |
| Reading of scanned pages | `pdfAccessibility.readScans` in `platform.json` | On |
| Second look at each page by a model | `pdfAccessibility.reviewPages` in `platform.json` | On |
| Largest upload | `pdfAccessibility.maxUploadMB` in `platform.json` | 500 MB |
| Largest archive when unpacked | `pdfAccessibility.maxUnpackedMB` in `platform.json` | 2,048 MB |
| Largest file | `pdfAccessibility.maxFileMB` in `platform.json` | 100 MB |
| JavaScript memory for one file | `pdfAccessibility.workerMemoryMB` in `platform.json` | 1,024 MB |

Each file is repaired in a process of its own, which gets none of the server's settings and keys. iHub ends the
process at the time limit, or when it holds twice its JavaScript memory (2 GB with the default). Plan for this
memory times the files at the same time and the repairs at the same time: 8 GB at most with the defaults. Most
files need less than 0.5 GB. On a small server, set both numbers to 1.

One person runs one repair at a time and keeps up to 20. A proxy in front of iHub has a limit for
uploads of its own. Raise it to the size of your archives.

The storage holds each file twice, original and copy, until the repair is deleted.

After a restart of the server, a repair goes on with the first file that is not finished. Files that were open
when the server ended run alone first. A file that ends the server twice in this way is given up.

## Who Can See a Repair

Only the person who started it. Administrators cannot open the files of others. File names and texts do
not appear in the server log or telemetry. The audit log records who uploaded, downloaded, changed and
deleted a repair. An [export of the configuration](admin-ui.md#backup-restore) leaves repairs out.

All repairs of a person are deleted with their account.

## Use the API

The endpoints need a signed-in user. Every endpoint returns `404` for a repair of another person.

```bash
curl -b cookies.txt -F "appId=repair-pdfs" -F "files=@archive.zip" -F "language=de" \
  https://ihub.example.com/api/services/documents/accessibility-repairs
```

| Request | What it does |
| --- | --- |
| `POST /api/services/documents/accessibility-repairs` | Uploads PDF files or ZIP archives and starts (`multipart/form-data` with `files` and `appId`, the app you use, optional `language`, `describePictures`, `reviewPages`). Without `reviewPages`, the value of `describePictures` counts. Returns `202` |
| `GET /api/services/documents/accessibility-repairs` | Lists your repairs, with `limit` and `cursor` |
| `GET /api/services/documents/accessibility-repairs/{id}` | Status, counts, and where it is now |
| `POST /api/services/documents/accessibility-repairs/{id}/_cancel` | Stops it and keeps the finished files |
| `POST /api/services/documents/accessibility-repairs/{id}/_resume` | Goes on, and tries failed files again |
| `GET /api/services/documents/accessibility-repairs/{id}/report?format=…` | The report as `json` or `csv` |
| `GET /api/services/documents/accessibility-repairs/{id}/archive` | All files as a ZIP archive with the report |
| `GET /api/services/documents/accessibility-repairs/{id}/files` | The files, with `limit`, `cursor` and `status` |
| `GET /api/services/documents/accessibility-repairs/{id}/files/{fileId}` | Pages to look at, pictures, and what the automatic check found |
| `PATCH /api/services/documents/accessibility-repairs/{id}/files/{fileId}` | Changes `title`, `language`, `pictures` or `checkedPages` |
| `GET /api/services/documents/accessibility-repairs/{id}/files/{fileId}/reading-list` | What a screen reader says, in its order. `page` limits it to one page |
| `GET /api/services/documents/accessibility-repairs/{id}/files/{fileId}/pages/{page}` | The blocks of a page in their order, and what is not read. The `ETag` names the version |
| `POST /api/services/documents/accessibility-repairs/{id}/files/{fileId}/pages/{page}/_correct` | Corrects how the page is read, with `order`, `roles`, `join` and `tables`. Needs the `ETag` as `If-Match`. Does all steps or none |
| `GET /api/services/documents/accessibility-repairs/{id}/files/{fileId}/result` | The copy. The path `original` returns the upload |
| `DELETE /api/services/documents/accessibility-repairs/{id}` | Deletes the repair and its files. Returns `204` |

## Check That It Works

The metric `ihub.pdf_accessibility.file.duration` counts files by what became of them.
`ihub.pdf_accessibility.pages_to_check` counts the pages for a person, and
`ihub.pdf_accessibility.reviewed_pages` what a model said about the pages.
`ihub.pdf_accessibility.corrected_pages` counts the corrections of people, saved and refused. See
[Telemetry](telemetry.md#metrics).
