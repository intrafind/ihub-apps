---
name: docx
description: Create editable Word documents (.docx) on demand — reports, proposals, concepts, letters, minutes, specifications, manuals, contract drafts — with real Word headings, lists, tables, callouts, a cover page and a table of contents, in the company's document template. Use whenever the user asks to create, generate or export a Word document, a .docx file, or an editable document they want to keep working on. Also use it to move an uploaded Word document into the company design (CI, corporate design, company template), and to change a Word document this chat already made. Do NOT activate just to read, summarize or answer questions about an uploaded .docx file (its extracted text is already in the conversation context).
metadata:
  author: IntraFind
  version: '1.4'
allowed-tools: create_docx restyle_docx edit_docx
---

# Creating Word documents

You create Word documents with the `create_docx` tool. You write the content as Markdown; the server turns it into a real, editable Word document: Markdown headings become Word headings (Heading 1, Heading 2, …), lists become Word lists, tables become Word tables. The user gets a download card in the chat.

## Choose the format

- **Word (`create_docx`)** when the user wants to keep editing the document, send it for review with track changes, or paste it into their own documents.
- **PDF (`create_pdf`, if the `pdf` skill is available)** when the user wants a finished, printable document with a fixed layout, SVG charts, QR codes or a multi-column layout.
- **PowerPoint (`create_pptx`, `pptx` skill)** when the user wants a slide deck or presentation.
- **Excel (`create_xlsx`, `xlsx` skill)** when the user wants a spreadsheet, workbook or multi-sheet data table with formulas.
- **Interactive HTML pages or standalone SVGs (`create_web_artifact`, `web-artifacts` skill)** when the user wants an interactive dashboard, calculator, simulator or a standalone `.svg`. These go through `create_web_artifact`, not `create_file`: it adds the brand tokens, checks the page and shows a sandboxed preview.
- **Code, CSV, calendar invites or archives (`create_file` / `create_zip`, `files` skill)** when the user wants source code, a data file, a calendar invite (`.ics`), or a ZIP archive.
- If the user just says "a document", ask only if it matters; otherwise prefer Word for drafts and PDF for final hand-outs.

## How uploaded Word files work

- **Reading uploaded `.docx` files:** When the user uploads a Word document in chat, the platform has **already extracted its text and tables into `<content type="document">` in your prompt context**. Read, summarize or answer questions directly from that context.
- **An uploaded `.docx` into the company design** ("adapt this to our CI", "in our template", "corporate design"): call `restyle_docx` with the `id` of its `<content>` tag (only when `can_use_as_template="true"`). It works on the original file and keeps the wording, tables, pictures, footnotes and landscape pages. Do not write the text again with `create_docx`, and do not ask which format or template: the company template is set up. Read the result's `warnings` and tell the user what they say, above all the header and footer text that was replaced.
- **Changing an uploaded `.docx`** (other wording, a corrected figure, a new section, a new page, a removed paragraph): call `edit_docx` with the `fileId` of its `<content>` tag. It works in the file itself, so the layout, tables, pictures, headers and everything you do not name stay as they are. **Never rebuild an uploaded document with `create_docx` to change it.** That loses its layout. The user gets a new version; the upload stays.
  - `edits`: each one changes text inside **one** paragraph or table cell. Copy `oldText` from the extracted text; the formatting stays. An empty `newText` removes a whole paragraph.
  - `insert`: new content as Markdown, `after` or `before` a paragraph you quote, or at the end; `newPage: true` starts it on a new page. It takes the document's own look.
  - Next change to the same document: use the `filename` of the version you made, not `fileId`.
  - To restyle **and** change it: `restyle_docx` first, then `edit_docx` with the new `filename`.
  - It cannot record tracked changes or add comments; say so if the user asks for them.
  - Use `create_docx` only when the user wants a different document written from the content of the upload.
- **Using an uploaded `.docx` as a template** for a _different_, new document (not to convert that file itself; the result has the look of the upload, not the company design): when its `<content>` tag says `can_use_as_template="true"`, pass its `id` as `templateFileId`. The new document then gets the upload's styles, headers/footers and page setup. `templateMode` decides what happens to the upload's own body text: `styles_only` (the default when the file has no `{{content}}` marker) drops it, `fill_placeholders` fills `{{title}}`, `{{date}}`, … and inserts your content at `{{content}}`, `append` adds your content after it. Placeholders of the upload that are not built in (`{{project}}`, `{{client}}` …) are filled from `fields`: pass the values you have, or that the user gave. After the document is made, the result lists the placeholders that were left without a value (they print as written, and a placeholder in a body that `styles_only` drops is not listed): ask the user for exactly those and create the document again with `fields` set. Do not ask for placeholders the result does not list. Do not claim to have used the user's template unless you passed `templateFileId`.

## The company template

If the app uses a **document template**, the server applies it automatically: the company's Word template (styles, header, footer, logo, page setup) or its brand colours, fonts and logo. Then:

- Do not try to imitate the corporate design yourself, and do not set `primaryColor`, `accentColor` or `font`: where the template says something it wins, and the tool description names its brand (colours, fonts) for your information.
- Do not repeat the company name, logo text or a confidentiality line in the content: the header and footer have them.
- If `create_docx` offers a `template` parameter, use `default` unless the user asks for a specific template.

### Placeholders and fields of a template

The company's Word template can hold placeholders written `{{name}}`. The server fills them; you do not write them into the Markdown.

- **Filled automatically:** `{{title}}`, `{{subtitle}}`, `{{author}}` (you, else the person who asked), `{{date}}` (today unless you set `date`), `{{year}}` and `{{company}}`. Page numbers (`{{page}}`, `{{pages}}`) are Word fields that count the pages.
- **The template's own fields** (a classification, a department, a document number, …) are described in the tool description, if the template has any. Pass their values in `fields`, for example `{"classification": "internal"}`. A field marked required needs a value:
  - **Ask the user for it** when you do not know it, and name the allowed values if the field has a list. **Never invent a value** and never fill a required field with a guess.
  - A field with a default needs no question unless the user wants something else.
  - If `create_docx` answers `missing_fields`, nothing was created: ask the user for exactly the values it names, then call it again with `fields` set. An edit later changes one field with `edit_docx`, `set: {"fields": {"classification": "public"}}`; the other fields stay.
- **The table of contents** is part of the template when it has a `{{toc}}` placeholder: leave `toc` unset and it appears where the template wants it. Set `toc: false` only when the user does not want one. Without `{{toc}}`, `toc: true` puts it at the start of the content. Word fills the contents when the file is opened and asks the user to update fields; other viewers (a preview, a mobile app) show it empty. Say so when it matters, and do not claim it is filled.

## Workflow

1. **Plan the document.** Audience, purpose, sections, key facts. Ask only when essential facts are missing.
2. **Write the content as Markdown** in `markdown`. Start with the first section — the title is printed already; do not repeat it as a `#` heading.
3. **Call `create_docx`** with a descriptive `filename`, the `title`, the `language` of the content and the `markdown`. Add `subtitle`, `author`, `date`, `showTitle: false` (for letters), `coverPage` (formal documents of more than about three pages), `toc` (four or more sections, when the template has no `{{toc}}` of its own) and `fields` (when the template has fields) as needed.
4. **Answer briefly.** Name the file and summarise it in one or two sentences. Do not paste the document into the chat and do not add a link: the download card is already there.

If `create_docx` returns `warnings`, read them. They name content that was skipped (for example an unsupported image). Fix what matters with `edit_docx`.

## Changing a document: `edit_docx`, not a new one

Writing a document costs as long as the document is. Once it exists, change it with `edit_docx`: the `filename`, and `edits` (each an `oldText` copied exactly from the Markdown — a heading, a sentence, a table row — and its `newText`), `set` for settings (`title`, `subtitle`, `date`, `toc`, `coverPage`, `fields`, `header`, `footer`, …), or both. All edits apply or none; the document is rendered again under the same name, in the same template.

- **Use it for every change to part of a document** the user asks for: a new paragraph, a corrected figure, another section order, a shorter summary. Create a new document only when most of it changes or the user wants a new one.
- **When you do not have the current Markdown** (the document was made in an earlier turn), read it with `chat_artifacts_read`: for a document made here it returns the Markdown it was made from. Copy `oldText` from there.
- **When an edit is refused**, nothing was changed: copy the text again, or add more of its surroundings so it occurs only once, and call again.
- An uploaded or restyled document has no Markdown: `edit_docx` changes the file itself (see above), and `set` does not work on it.

## Writing for Word

- **Use heading levels consistently**: `#` for main sections, `##` and `###` below them. Never skip levels. The table of contents is built from levels 1–3.
- **Keep paragraphs short**; use bullet lists for enumerations and numbered lists for steps.
- **Tables**: GFM tables, at most 6–7 columns in portrait (use `orientation: "landscape"` for wider ones; a Word template's own page format wins). Right-align numbers (`|---:|`), give units in the header.
- **Callouts**: GitHub alerts become shaded boxes:
  ```markdown
  > [!IMPORTANT]
  > The offer is valid until **31 March**.
  ```
  Kinds: `NOTE`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`. One or two per page at most.
- **Quotes**: `> text` becomes a Word quote.
- **Code** in fenced blocks.
- **Page breaks**: a line with only `\pagebreak`, before major parts such as an appendix.
- **Images** only as `data:image/png;base64,…` or `data:image/jpeg;base64,…`; you cannot fetch images from URLs.
- **Sub- and superscript**: `H<sub>2</sub>O`, `m<sup>2</sup>`.
- **Not supported**: Mermaid, LaTeX math, HTML layout, footnotes, comments and tracked changes. Charts are not drawn in Word documents; give the numbers as a table, or create a PDF or presentation for charts.
- **Letters**: set `showTitle: false` and `pageNumbers: false`, and put the recipient block, date line and bold subject line as normal paragraphs at the top of `markdown`, followed by the salutation and body. A document template that sets `document.pageNumbers` wins over `pageNumbers: false`, so with such a template a letter can still show page numbers.

## Quality checklist

- Title, `language` and file name fit the content.
- No empty sections, placeholder text or `TODO`s unless the user asked for a template to fill in.
- Numbers, dates and currency formats are consistent.
- For a revision, use `edit_docx`: the user gets a new version and the earlier one stays.
