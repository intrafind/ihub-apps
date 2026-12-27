---
description: "Let users attach files, images, audio and cloud documents to a chat, configured per app."
audience: admin
type: reference
adminPage: /admin/apps
---

# File Upload

## Overview

iHub Apps supports a unified upload system that enables users to attach files, images, audio recordings, and cloud storage documents to their AI conversations. All upload types are configured together under the `upload` key in the app configuration.

## Upload Types

Four upload sub-types are available, each independently enabled; files from storage providers come through the app's binding (see [Files from Storage Providers](#files-from-storage-providers)):

| Type | Description | Default size limit |
|------|-------------|--------------------|
| `fileUpload` | Text documents, PDFs, Office files, email files | 20 MB |
| `imageUpload` | JPEG, PNG, GIF, WebP, TIFF images | 10 MB |
| `audioUpload` | MP3, WAV, FLAC, OGG, M4A/MP4 audio | 20 MB |
| `videoUpload` | MP4, MOV, WebM video; its audio track is extracted in the browser | 50 MB (up to 50 GB) |

Each type has its own size limit, and a file is held to the limit of its own type (see [Size Limits](#size-limits)).

## Configuration

All upload types share a single `upload` object in the app configuration:

```json
{
  "upload": {
    "enabled": true,
    "allowMultiple": false,
    "fileUpload": { "enabled": true },
    "imageUpload": { "enabled": true },
    "audioUpload": { "enabled": true }
  },
  "integrations": {
    "type:storage": { "required": false }
  }
}
```

### Top-Level Options

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | boolean | `false` | Master switch — must be `true` for any upload to work |
| `allowMultiple` | boolean | `false` | Allow selecting multiple files at once (applies to all types) |

### `fileUpload` Options

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable document/file attachment |
| `maxFileSizeMB` | number (1–100) | `20` | Maximum file size in megabytes |
| `supportedFormats` | string[] | See below | MIME types accepted for upload |
| `trackedChanges` | `"accepted"` \| `"markup"` | `"accepted"` | Word documents: `markup` writes tracked insertions and deletions into the text as `{++added++}` and `{--removed--}` (see [Tracked changes and comments](#tracked-changes-and-comments-opt-in)) |
| `comments` | `"ignore"` \| `"inline"` | `"ignore"` | Word documents: `inline` writes comments as `{>>Author: text<<}` after the text they belong to |
| `speakerNotes` | `"ignore"` \| `"include"` | `"ignore"` | PowerPoint and OpenDocument presentations: `include` adds the speaker notes of a slide as `[Notes]` after its text (see [PowerPoint and spreadsheets](#powerpoint-and-spreadsheets)) |

Default `supportedFormats` for `fileUpload`:

```
text/plain, text/markdown, text/csv, text/vtt, application/json, text/html,
text/css, text/javascript, application/javascript, text/xml, message/rfc822,
application/pdf,
application/vnd.openxmlformats-officedocument.wordprocessingml.document,
application/vnd.ms-outlook,
application/vnd.oasis.opendocument.text,
application/vnd.oasis.opendocument.spreadsheet,
application/vnd.oasis.opendocument.presentation
```

### `imageUpload` Options

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable image attachment |
| `resizeImages` | boolean | `true` | Resize to max 1024 px and convert to JPEG before sending |
| `maxFileSizeMB` | number (1–100) | `10` | Maximum file size in megabytes |
| `supportedFormats` | string[] | `['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']` | Must match `image/*` |

TIFF images (`image/tiff`, `image/tif`) are supported when added to `supportedFormats` — they are converted to PNG before being sent to the model. Multi-page TIFFs produce one image per page.

### `audioUpload` Options

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable audio attachment |
| `maxFileSizeMB` | number (1–2000) | `20` | Maximum file size in megabytes |
| `supportedFormats` | string[] | `['audio/mpeg', 'audio/wav', 'audio/mp3', 'audio/flac', 'audio/ogg', 'audio/mp4']` | Must match `audio/*` |

The system can also extract the audio track from video files using the Web Audio API, as a 16 kHz mono WAV (see [Audio File Support → Video uploads](audio-file-support.md#video-uploads-audio-extraction)).

### `videoUpload` Options

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `enabled` | boolean | `false` | Enable video attachment |
| `extractAudio` | boolean | `true` | Extract the audio track in the browser (16 kHz mono WAV) instead of sending the video |
| `maxFileSizeMB` | number (1–51200) | `50` | Maximum file size in megabytes, up to 50 GB |
| `supportedFormats` | string[] | `['video/mp4', 'video/webm', 'video/quicktime']` | Must match `video/*` |

The video itself never leaves the browser when `extractAudio` is on. An **MP4 or MOV can be up to 50 GB**: only its index and its audio are read, not the picture. Other containers (WebM, MKV, ...) and videos sent as they are (`extractAudio: false`) work up to about 2 GB, which is all a browser can read into memory. See [Audio File Support → Large videos](audio-file-support.md#large-videos-mp4-and-mov-up-to-50-gb).

> [!NOTE]
> Audio upload requires a model that supports audio input. OpenAI (GPT-4o Audio models) and Google Gemini support audio; Anthropic Claude does not.

### Files from Storage Providers

The cloud file picker offers the storage providers the app **binds** in `integrations` — `"type:storage"` for all of them, a provider's definition id (`com.intrafind/office365`, `com.intrafind/google-drive`, `com.intrafind/nextcloud`) for all its installations, or one installation id — among those the user's groups grant. Each provider is an installed integration with its own OAuth app (**Admin → Integrations**; several installations per provider are possible):

- [Microsoft Office 365](office365-integration.md) (OneDrive, SharePoint, Teams)
- [Google Drive](google-drive-integration.md)
- [Nextcloud](nextcloud-integration.md)

Picked files are processed like uploads (`upload.enabled` must not be `false`; the `fileUpload` extraction options apply). The former switch `upload.cloudStorageUpload` was replaced by the binding in migration V206 and is refused by the app schema. See [Apps → Files from storage providers](apps.md#files-from-storage-providers).

## Supported File Types

### Documents and Text Files

| Extension | MIME Type | Processing library |
|-----------|-----------|-------------------|
| `.txt`, `.md`, `.csv`, `.json`, `.html`, `.css`, `.js`, `.xml` | `text/*` / `application/json` | Read directly as text |
| `.vtt` | `text/vtt` | WebVTT (e.g. Microsoft Teams transcripts), read directly as text |
| any extension | `text/*` ("Any text file") | Read as text; rejected if the content is binary — see below |
| `.pdf` | `application/pdf` | Text extracted via the legacy build of `pdfjs-dist` (library and worker, both served locally, so it also works in browsers without `Map.prototype.getOrInsertComputed`) with `[Page N]` markers and real lines — see [Extracted text format](#extracted-text-format); falls back to rendering each page as an image |
| `.docx` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | Converted to Markdown via `mammoth`, `jszip` and `turndown`: headings, lists, tables, footnotes, links and page breaks are kept — see [Extracted text format](#extracted-text-format) |
| `.xlsx` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | Cell content extracted via `xlsx`: a sheet with a header row becomes a Markdown table, see [PowerPoint and spreadsheets](#powerpoint-and-spreadsheets) |
| `.xls` | `application/vnd.ms-excel` | Cell content extracted via `xlsx`, as `.xlsx` |
| `.pptx` | `application/vnd.openxmlformats-officedocument.presentationml.presentation` | Slide text extracted from the OOXML slides via `jszip`, in the order of the presentation, with titles and tables |
| `.ppt` | `application/vnd.ms-powerpoint` | Not supported: the legacy binary format is rejected with "Unsupported file format" |
| `.odt` | `application/vnd.oasis.opendocument.text` | Converted to Markdown via `jszip`: headings, lists with their numbers, tables, footnotes, links and page breaks are kept — see [OpenDocument files](#opendocument-files-odt-ods-odp) |
| `.ods` | `application/vnd.oasis.opendocument.spreadsheet` | Sheets like `.xlsx`: a sheet with a header row becomes a Markdown table — see [OpenDocument files](#opendocument-files-odt-ods-odp) |
| `.odp` | `application/vnd.oasis.opendocument.presentation` | Slides like `.pptx`, in the order of the file, with titles and tables — see [OpenDocument files](#opendocument-files-odt-ods-odp) |
| `.msg` | `application/vnd.ms-outlook`, `application/x-msg` | Subject, sender/recipients (SMTP addresses preferred), date, attachment names, and body extracted via `@kenjiuno/msgreader`. Body falls back across plain text → HTML → compressed RTF, so HTML-only emails (e.g. newsletters) are read correctly |
| `.eml` | `message/rfc822` | Read as-is (RFC 822 format) |

#### Any text file (`text/*`)

Adding the wildcard `text/*` to `fileUpload.supportedFormats` accepts any file whose content is
plain text, whatever its extension or the MIME type the browser reports (browsers report none for
many formats, e.g. `.log`, `.yaml`, `.srt`). With it enabled:

- the file picker is not filtered by type;
- a file matching another listed format is processed as before (e.g. PDF text extraction);
- any other file is read as plain text and rejected with "Unsupported file format" if it looks
  binary (NUL bytes or undecodable characters). Format-specific extractors are never used for it,
  so a `.docx` is only extracted when the DOCX type itself is listed.

`text/*` is off by default and has to be selected explicitly in the admin format selector
("Any text file").

> [!NOTE]
> `.xlsx`, `.xls`, `.pptx`, and `.ppt` are fully supported by the processing engine but are not included in the default `supportedFormats` list. Add their MIME types explicitly to enable them. Agents and personal apps with uploads on take `.xlsx` and `.pptx` without a setting.

### Images

| Extension | MIME Type | Notes |
|-----------|-----------|-------|
| `.jpg`, `.jpeg` | `image/jpeg` | |
| `.png` | `image/png` | |
| `.gif` | `image/gif` | |
| `.webp` | `image/webp` | |
| `.tiff`, `.tif` | `image/tiff` | Converted to PNG; multi-page supported |

### Audio

| Extension | MIME Type |
|-----------|-----------|
| `.mp3` | `audio/mpeg`, `audio/mp3` |
| `.wav` | `audio/wav` |
| `.flac` | `audio/flac` |
| `.ogg` | `audio/ogg` |
| `.m4a`, `.mp4` (audio) | `audio/mp4` |

Browsers report some audio files under alternative MIME types (`audio/x-m4a` for `.m4a`, `audio/x-wav` for `.wav`) or none at all. The upload treats these as the listed type, so `audio/mp4` in `supportedFormats` also accepts QuickTime "Audio Only" exports. See [Audio File Support](audio-file-support.md#alternative-mime-types).

## Extracted text format

The model receives a document as text inside a `<content type="document" …>` block (see [Apps](apps.md), "What `{{content}}` contains"). For Word files this text is **Markdown that keeps the structure of the document**, so a prompt can ask for "section 2.1" or compare two files heading by heading; for PDF files it carries **page markers**, so answers can cite pages.

### Word documents (.docx)

| In the document | In the text |
|---|---|
| Headings: built-in `Heading 1–6`, custom heading styles and paragraphs that carry an outline level in Word | `#` … `######` (level 7–9 is shown as `######`) |
| Paragraphs | Separated by a blank line (no more words glued across paragraphs) |
| Lists | `1.` / `-` items, nested with indentation |
| Numbered paragraphs and headings (`1.`, `1.2.3`, `a)`, `(iii)`, `Article I`, `§ 3`) | The label Word shows is written in front of the text: `## 2.1 Scope`, `a) …`, `§ 3 …`. Labels follow Word's own counting: restarts, start-at values, skipped levels, lists that continue each other, and legal numbering. Chapter numbers are therefore part of the text and can be cited |
| Tables | A Markdown table; the first row is the header. A merged cell spans its columns (text in the first, the others empty) or rows (text repeated in each row), so every row stays complete. A pipe character in a cell is escaped with a backslash (backslashes in that cell are doubled); several paragraphs in a cell are joined with `<br>` |
| Footnotes and endnotes | `[^1]` in the text, `[^1]: …` at the end (endnotes `[^e1]`) |
| Headers and footers (letterhead, document number, confidentiality note, address in a text box) | `[Header] …` and `[Footer] …` lines before the body, one per paragraph (table cells joined with ` \| `), each distinct line once even when several sections repeat it. Only what Word shows is read: a first-page header needs "Different first page", an even-page header needs "Different odd & even pages"; hidden text and tracked deletions are skipped, images dropped. Page-number fields (`PAGE`, `NUMPAGES`, `SECTIONPAGES`) are dropped: their stored value belongs to whichever page was rendered last, and a line that only held "Page 3 of 10" disappears |
| Links | `[text](https://…)`; links inside the document (table of contents) keep only their text |
| Images | `[Image: alt text]` when the image has alt text, otherwise nothing — pictures are never sent as base64 data |
| Explicit page break, page-break-before, new-page section break | `[Page break]` on its own line. Word does not store page numbers (it computes them when laying out), so Word files get no `[Page N]` markers |
| Text that was moved with track changes | Appears once, at its new position |
| Tracked changes, comments | By default not sent: the text is the accepted view (insertions count, deletions are gone) and comments are left out. An app can opt in, see below |
| Hidden text (Word's "Hidden" font attribute) | Not sent |
| Soft hyphens, non-breaking hyphens | Soft hyphens are removed, non-breaking hyphens become `-` |

Markdown characters in the document text are not escaped, so `1.`, `[1]` or `a_b` arrive exactly as typed. Text that happens to look like Markdown (`# not a heading`) stays as typed as well.

#### Tracked changes and comments (opt-in)

Documents that are reviewed in Word carry the review in two places: tracked changes (who added or removed what) and comments. The model sees neither by default, so a contract review would not know what the other side changed. An app can ask for them in its upload settings (Admin → Apps → Upload Configuration → *Word: tracked changes* / *Word: comments*, or `upload.fileUpload.trackedChanges` / `upload.fileUpload.comments`):

| Setting | In the text |
|---|---|
| `trackedChanges: "markup"` | `{++inserted text++}` and `{--deleted text--}` ([CriticMarkup](https://criticmarkup.com/)); a replacement reads `{--old--}{++new++}`. A deleted paragraph or table row stays where it was, its text marked as deleted; moved text is a deletion where it was and an insertion where it is. Changes that only affect formatting are not marked. Deleted paragraphs take no number, so the numbers of the other paragraphs are the ones of the accepted view |
| `comments: "inline"` | `{>>Author: comment<<}` right after the text the comment is attached to. Replies follow in order; the paragraphs of a comment are joined with a space, and a comment is cut after 2,000 characters |

```text
Der Preis {--100--}{++120++} Euro{>>Anna Beispiel: Mit dem Kunden abgestimmt<<}
```

Both settings only apply to Word documents and only while *Structured document extraction* is switched on. They are off unless an app sets them, and changing them does not affect other apps. The author of a tracked change and its date are not part of the text. Comments inside footnotes, headers and footers are not read. Prompts of such an app should say what the marks mean ("`{--…--}` is deleted, `{++…++}` is new text") when the task depends on them.

#### Numbering

Word does not store list and chapter numbers as text; it computes them when displaying the document. The extraction recomputes them from the numbering definitions of the file, following Word's rules (verified against LibreOffice as an independent renderer):

- Numbers continue across a document wherever Word continues them, restart where Word restarts them, and count only what Word shows (hidden paragraphs and tracked deletions take no number)
- Formats: `1`, `01`, `a`, `A`, `i`, `I`, `1st`, with the repeated-letter sequence Word uses after `z` (`aa`, `bb`, …); legal numbering (`1.1`) shows every level as an Arabic number; other formats (for example counting words or Asian numerals) count in plain `1, 2, 3`
- Bullet lists stay Markdown lists (`-`); a bullet below a numbered level is written as a `-` paragraph
- **No label rather than a wrong one:** levels that restart by a custom rule (`w:lvlRestart`), and levels whose label refers to such a level, are left unnumbered. Text of numbered paragraphs is never changed

### PDF files (.pdf)

```text
[Page 1 (printed: i)]
# Inhaltsverzeichnis

[Page 2 (printed: 1)]
## 1. Geltungsbereich
Dieser Vertrag gilt für alle Parteien und re-
gelt die Zusammenarbeit.

| Feld | Typ |
| --- | --- |
| enabled | boolean |

Seite 1 von 3

[Page 3: no extractable text]
```

| In the document | In the text |
|---|---|
| Each page | A `[Page N]` line with the physical page number (first page = 1), followed by the text of the page |
| Printed page numbers (roman front matter, a cover that is not counted) | `[Page 2 (printed: 1)]` when the PDF defines page labels and the label differs from the physical number, so "see page 3" can be matched to what is printed on the page |
| Lines | One line of text per line of the page. Words are no longer separated by double spaces; a hyphen at the end of a line stays where it is (`re-` / `gelt`) |
| A page without a text layer inside a PDF that has text elsewhere | `[Page 2: no extractable text]`, so a missing page is visible |
| Headings | `#` … `######`, **when the PDF tells where its headings are** (see below) |
| Tables | A Markdown table when the PDF is tagged, or when the position of the text shows one (see below); otherwise the cells of a row are one line |
| Running headers and footers (`Page 3 of 10`) | Kept as ordinary text |
| Scanned PDF (no text, or less than 50 characters of real text — markers do not count) | No text; the first five pages are rendered as images for vision models, as before. Text on a later page is kept instead, so it is not lost |

**Where headings and tables come from.** A PDF has no headings of its own, so they are only marked where the file says so. The sources are tried in this order, and the first one that yields headings is used for the whole document:

1. **Tags** — PDFs exported from Word, LibreOffice, InDesign and most other tools with "tagged PDF" / "accessible PDF" switched on carry `H1`…`H6` and table structure. Headings keep their level; tables become Markdown tables with the columns of the original (an empty cell stays an empty column; a table continued from the previous page starts without a header row). Cells that span columns or rows are not reported by the PDF, so the rows are padded to the widest row.
2. **Outline** (bookmarks) — the entries of the outline are looked up as lines on the page they point to; the nesting depth is the heading level. The outline is only used when at least half of its entries are found in the text of their pages.
3. **Font size** — a last resort for untagged PDFs without an outline: short lines that are clearly larger than the body text (at least 15 %; 5 % for a numbered line such as `2.1 Geltungsbereich`) become headings, the largest size is `#`. Nothing is marked when a clear picture is missing — large text that makes up a fifth of the document, more than four sizes, sentences that end in a period, lines that repeat on most pages (running headers), code in a fixed-width font. Headings set in bold at body size cannot be recognised this way; the model sees them as ordinary lines.

**Tables without tags.** A page of an untagged PDF is also searched for tables by where the text sits: cells that line up in columns from row to row, with the lines of a wrapped cell joined into one row. The first row is marked as the header (a `---` row follows it) when it is set in another font or size than the rows below; a table that continues on the next page starts again with its repeated header. Detection is conservative and leaves the lines as they are when the picture is not clear: fewer than three rows or two columns, lists with bullets or numbers, a table of contents (titles with page numbers), code in a fixed-width font, justified text and two columns of prose. Tags win: a page with a tagged table is read from the tags only. A line that ends in a hyphen keeps a space after it inside a cell, as everywhere else.

Heading levels from the outline and from the font size are relative (a document that starts with a level 2 heading shows it as `#`); levels from tags are the ones in the file. No text is dropped, and outside a recognised table nothing is reordered: the structure only adds `#` and `|`.

Multi-column layouts are read in the order the PDF stores the text, which is not always the reading order.

### PowerPoint and spreadsheets

```text
[Slide 1]
# Quarterly report
Revenue up 12 %

| Region | Revenue |
| --- | --- |
| North | 1.2 M |

[Slide 2 (hidden)]
# Backup: assumptions
```

| In the file | In the text |
|---|---|
| Slides (.pptx) | `[Slide N]`, numbered as the presentation orders them (the file names only say in which order the slides were created, so a moved slide used to keep its old number). A deck without a slide list is read in the order of its file names, as before |
| Hidden slides | Kept, flagged `[Slide 3 (hidden)]` — the author hid it from the slide show, not from the deck. Its number stays |
| Slide title | `# Title`, first on the slide (title and centred-title placeholders) |
| Tables on a slide | A Markdown table. A first row marked as header row gets the separator row; a table without one is written as rows only. A merged cell spans columns (text in the first, the others empty) or rows (text repeated) |
| Line breaks inside a paragraph | A space (the words of two lines no longer run together). Automatic slide numbers and dates are dropped |
| Speaker notes | **Not sent by default.** An app can opt in (`upload.fileUpload.speakerNotes: "include"`, Admin → Apps → Upload Configuration → *PowerPoint: speaker notes*): the notes follow their slide as `[Notes]` |
| Sheets (.xlsx, .xls) | `[Sheet: name]` followed by the sheet. A sheet whose first row names the columns (at least two columns, text that is not a number or date, a row of data below; a title merged across the header columns counts) is a Markdown table; any other sheet stays tab-separated |
| Merged cells in a sheet | A cell that spans rows shows its text in each row, so every row stays complete; one that spans columns keeps it in the first column |
| Hidden sheets | Kept, flagged `[Sheet: name (hidden)]` |
| Large sheets | At most 2,000 rows per sheet and 300,000 characters per workbook; what is left out is said: `[… 1500 more rows omitted]`, or `[… 800 rows omitted]` for a whole sheet. A spreadsheet's text can be far larger than its file, and the file size limit does not protect the context window. An `.xlsx` is read only as far as the row limit (plus one row, to tell whether the sheet goes on), so a very large workbook no longer blocks the server while it is parsed; the omitted-rows notice and the truncated flag are the same |

Formulas show the value the spreadsheet last calculated, as before; cell formatting (bold, colours) is not sent.

### OpenDocument files (.odt, .ods, .odp)

LibreOffice and OpenOffice files are read like their Microsoft counterparts — the same Markdown and the same markers, so a prompt does not need to know which office suite the file came from. The kind of document is read from the file itself, not from its name.

| In the file | In the text |
|---|---|
| Text (.odt): headings by outline level, paragraphs, tables, footnotes and endnotes, links, images with alt text, page breaks | As in a Word document: `#` … `######`, a blank line between paragraphs, Markdown tables (a table with header rows has a header row; merged cells keep every row complete), `[^1]` notes, `[text](https://…)`, `[Image: alt text]`, `[Page break]` |
| Lists | `-` for bullets and the label Writer shows for numbered lists (`1.`, `a)`, `Teil I:`, `2.1`), nested with indentation. Numbers follow Writer's own counting: a list restarts unless it continues another one (`continue-list`, `continue-numbering`), start values, a level shown with its parents (`2.1.3`). Chapter numbers of the outline style and numbered headings inside lists are written in front of the heading |
| Constructs whose counting is not certain (a list with a header item, a style override on a nested level or next to a start value, labels that mix levels of different list styles) | The item gets **no** number rather than a possibly wrong one — the numbers were compared with LibreOffice's own rendering of randomly generated documents, and every case that differed is left unnumbered |
| Tracked changes | The accepted view: deleted text is not sent, inserted text is. (Review marks as in Word's opt-in are not available for OpenDocument files.) Hidden text and the automatic page number and page count are not sent |
| Spreadsheets (.ods) | `[Sheet: name]`, a header row becomes a Markdown table, merged cells, hidden sheets (`(hidden)`) and the limits are the same as for Excel files (see above). A cell shows what the sheet showed when it was saved (`25.6%`, `15.01.2026`), cell comments are not part of the text. Empty rows and columns that the format stores as a repeat count cost nothing |
| Presentations (.odp) | `[Slide N]` in the order of the file, a title placeholder as `# Title`, text of text boxes, shapes and groups in the order of the file, lists with their bullets, tables (the first row is the header when the table says so), hidden slides flagged `[Slide 3 (hidden)]`, speaker notes only for apps that opt in (`speakerNotes: "include"`). Slide numbers and dates are dropped |

Text, spreadsheets and presentations from the OpenDocument family are also accepted through the [API](openai-compatible-api.md#documents).

### Admin switch

**Admin → Features → Structured document extraction** (on by default) turns the structured extraction off and restores the plain text of before. Browsers read the setting when the page loads, so a change reaches users after a reload, at the latest after 30 minutes. If the structured extraction ever fails for a file, the plain text extraction is used instead and the upload still works; the browser console shows `structured extraction failed, using legacy`.

Structured text is somewhat longer than plain text (Markdown syntax). The document-size warning estimates tokens from the extracted text, so it follows.

## LLM Provider Support

| Provider | Images | Audio | Files (text) |
|----------|:------:|:-----:|:------------:|
| OpenAI (GPT-4o, GPT-4 Vision, etc.) | ✅ | ✅ (GPT-4o Audio) | ✅ |
| Anthropic (Claude) | ✅ | ❌ | ✅ |
| Google Gemini | ✅ | ✅ | ✅ |
| Mistral | ✅ | ❌ | ✅ |
| Local (vLLM, LM Studio, Jan.ai) | ✅ | ❌ | ✅ |

File content (text documents, PDFs, etc.) is always converted to plain text and prepended to the message, so it works with any text-capable model regardless of multimodal support.

## How It Works

### Processing Pipeline

With `storageMode: client_text_only` all file processing happens **client-side** before content is sent to the server. In the default mode (`original_and_text`) the server stores the file with the chat, extracts the text itself and keeps reading it on later turns; see [Chat and Scheduled-Task Files](chat-files.md).

1. **Selection** — User clicks the paperclip (files), camera (images), or microphone icon (audio).
2. **Validation** — MIME type and file size are checked against the app's upload configuration. File extension is used as a fallback when the browser reports an incorrect MIME type.
3. **Processing** (type-specific):
   - **Text files** — Read directly as UTF-8 text.
   - **PDF** — Text extracted via PDF.js, page by page with a `[Page N]` marker, one line per line of the page, and headings and tables where the PDF marks them. If the extracted text is empty or minimal (less than 50 characters outside the markers, e.g. a scanned document), each page is rendered as an image instead.
   - **DOCX** — Converted to Markdown: mammoth reads the Word file, an OOXML pass first fixes what mammoth drops (custom heading styles, page breaks, moved text, hidden text), Turndown writes the Markdown. With the admin switch off, mammoth's HTML is flattened to plain text as before.
   - **XLSX / XLS** — Cell content extracted via the xlsx library: a sheet with a header row as a Markdown table, other sheets tab-separated, rows and characters limited.
   - **PPTX** — Slide text extracted from the OOXML slides via jszip, in the order of the presentation, with the slide title as a heading and tables as Markdown. **PPT** (legacy binary) is rejected.
   - **ODT / ODS / ODP** — `content.xml` read via jszip: Markdown for a text (headings, lists with Writer's numbers, tables), tables for a sheet, slides for a presentation. With the admin switch off, the text nodes of the XML as before.
   - **MSG** — Headers (subject, sender, recipients, date, attachment names) plus the body extracted via msgreader. The body is resolved across every format Outlook may store it in — plain text, HTML (`PidTagHtml`/`PidTagBodyHtml`), or compressed RTF — so HTML-only emails like newsletters extract their full content instead of just headers.
   - **EML** — Read as-is.
   - **Images** — Optionally resized to max 1024 px and converted to JPEG; TIFF images converted to PNG first.
   - **Audio** — Base64-encoded and sent natively to the model.
   - **Video** — Audio track extracted via the Web Audio API, then processed as audio.

   Processing that takes more than a moment shows a progress panel above the message box with the file name, the step, a progress bar and a **Stop** button. Stopping attaches nothing for that file and shows no error; files attached before stay. Sending is held back until the attachment is there. What the panel reports depends on the format:

   - **PDF, PPTX, DOCX, TIFF** — real progress and a real Stop. A PDF names the page it reads (_Page 12 of 340_), a PowerPoint the slide (_Slide 3 of 40_), a TIFF the page it converts; Word reports its steps (opening, converting, finishing up). Stop lands at the next page, slide or step: pdf.js is told to destroy the document, which ends its worker, and the plain text extraction does not start in its place. A scanned PDF reports the pages it renders as images (the first five) as a step of its own
   - **Text, images, audio, video** — how much of the file has been read; for a video, the steps of [extracting its audio](audio-file-support.md#progress-and-stop)
   - **XLSX/XLS, ODT/ODS/ODP, MSG** — how much of the file has been read, then an animated bar without a value: a single call of a library takes the file apart. Stop returns at once, and what the browser is still doing is dropped when it ends
   - The percentage never goes down, and a document of any number of pages is reported at most once per percent point (the page counter itself, at most ten times a second)
   - The cloud storage picker, source documents opened from the chat and the Office add-in read the file as before and show no panel
4. **Preview** — Attached files are displayed with a preview before sending.
5. **Sending** — File content is packed into the message:
   - Text file content → prepended to `message.content` as `[File: filename.ext (type)]\n<content>`
   - Image data → `imageData` property (base64)
   - Audio data → `audioData` property (base64)
6. **Provider formatting** — The server reformats data per provider:
   - **OpenAI** — `image_url` content parts (images) or `input_audio` parts (audio)
   - **Anthropic** — `image` source blocks with base64 data
   - **Google** — `inlineData` parts with MIME type and base64

### Size Limits

| Type | Default | Configurable range | What else limits it |
|------|---------|--------------------|---------------------|
| Files | 20 MB | 1–100 MB | In `client_text_only` mode documents are read in the browser and the text is sent, not the file; otherwise the server's `platform.uploads` limits also apply (see [Chat files](chat-files.md#platform-settings-platformuploads)) |
| Images | 10 MB | 1–100 MB | The image is sent in the request: 50 MB (see below) |
| Audio | 20 MB | 1–2000 MB | The audio is sent in the request (50 MB, see below) unless it is transcribed in the browser; a data URL of more than about 400 MB cannot be built |
| Video | 50 MB | 1–51200 MB (50 GB) | MP4/MOV with extracted audio: nothing but the limit. Other containers, and videos sent as they are: about 2 GB |

**Each file is held to the limit of its own type.** A PDF is refused above the `fileUpload` limit and a photo above the `imageUpload` limit, even when the video limit is 50 GB; the message names the limit that applied ("File too large. Maximum size is 20MB."). In front of that, the uploader lets a file in only up to the largest of the limits, and names that one.

**The request body.** What is sent in a chat request must fit `requestBodyLimitMB` in `platform.json` (default: 50 MB): images, audio and videos sent as they are, and extracted audio sent to a multimodal model, all as base64. That does not limit the video itself, which is never uploaded, nor audio that an app [transcribes](voice-transcription.md) in the browser (only the text is sent). Raise the limit of a type beyond that only where it does not apply.

**A reverse proxy in front of iHub has its own limit** that is checked first. nginx refuses anything above 1 MB (`client_max_body_size`) with an HTML `413` page, which is why images (sent as base64 inside the chat request, and unresized for PNG screenshots or with `resizeImages: false`) fail behind an untuned nginx while short texts pass. Raise it to at least `requestBodyLimitMB`; see [Request Body Size](production-reverse-proxy-guide.md#request-body-size).

## Example Configurations

### Full-featured (all upload types)

```json
{
  "upload": {
    "enabled": true,
    "allowMultiple": true,
    "imageUpload": {
      "enabled": true,
      "resizeImages": true,
      "maxFileSizeMB": 10,
      "supportedFormats": [
        "image/jpeg", "image/jpg", "image/png",
        "image/gif", "image/webp", "image/tiff"
      ]
    },
    "audioUpload": {
      "enabled": true,
      "maxFileSizeMB": 20
    },
    "fileUpload": {
      "enabled": true,
      "maxFileSizeMB": 20
    }
  },
  "integrations": {
    "type:storage": { "required": false }
  }
}
```

### Document summarizer (PDF and Office files only)

```json
{
  "upload": {
    "enabled": true,
    "fileUpload": {
      "enabled": true,
      "maxFileSizeMB": 10,
      "supportedFormats": [
        "application/pdf",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
      ]
    }
  }
}
```

### Audio transcription

```json
{
  "upload": {
    "enabled": true,
    "audioUpload": {
      "enabled": true,
      "maxFileSizeMB": 20,
      "supportedFormats": [
        "audio/mpeg", "audio/mp3", "audio/wav",
        "audio/flac", "audio/ogg", "audio/mp4"
      ]
    }
  }
}
```

### Image analysis (no resizing)

```json
{
  "upload": {
    "enabled": true,
    "allowMultiple": true,
    "imageUpload": {
      "enabled": true,
      "resizeImages": false,
      "maxFileSizeMB": 10
    }
  }
}
```

### Minimal (file upload with all defaults)

```json
{
  "upload": {
    "enabled": true,
    "fileUpload": { "enabled": true }
  }
}
```

## Frontend Components

| Component | Purpose |
|-----------|---------|
| `UnifiedUploader.jsx` | Main upload coordinator; auto-detects file type and routes to the correct handler |
| `ImageUploader.jsx` | Image resizing, TIFF-to-PNG conversion, base64 encoding |
| `Uploader.jsx` | Generic file handling with drag-and-drop and MIME validation |
| `AttachedFilesList.jsx` | Preview display for attached files; allows individual removal |
| `CloudStoragePicker.jsx` | Cloud storage provider selection dialog |
| `GoogleDriveFileBrowser.jsx` | Google Drive file browser |
| `Office365FileBrowser.jsx` | OneDrive / SharePoint file browser |
| `NextcloudFileBrowser.jsx` | Nextcloud file browser |

## Security Considerations

- In `client_text_only` mode all file processing happens client-side and only extracted text or base64-encoded data is transmitted to the server; nothing is stored beyond the conversation.
- In the default `original_and_text` mode (and `server_text_only`) the server stores the extracted text, and in the first mode the original, with the chat, under the retention and quotas described in [Chat and Scheduled-Task Files](chat-files.md).
- File content is included in conversation logs if server-side logging is enabled.
- MIME type and file size are validated before processing begins.
- File extension is used as a secondary validation when the browser reports an incorrect MIME type.
