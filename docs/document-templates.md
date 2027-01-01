---
description: "Apply your corporate design to the documents iHub creates."
audience: admin
type: how-to
adminPage: /admin/document-templates
---

# Document Templates

A **document template** is your company's corporate design for the files iHub creates: PDFs, Word documents, PowerPoint presentations and Excel workbooks. Every document a model creates with the [`pdf`, `docx`, `pptx` and `xlsx` system skills](pdf-generation.md) (the `web-artifacts` skill takes the brand colours and font as CSS variables), and every PDF export of a chat or Markdown, uses it — so all documents look the same, whoever asked for them.

Admins manage templates under **Admin → Customization → Document templates**.

## What a template holds

The design of a template lives in **its Word, PowerPoint and PDF files**. The template itself holds only what a file cannot:

| Part | Used for | Notes |
|---|---|---|
| **Word template** (`.dotx`/`.docx`) | Word, and the page of PDFs | Styles, headers and footers (logo, letterhead, page numbers), page setup, theme, `{{placeholders}}` |
| **PowerPoint template** (`.potx`/`.pptx`) | PowerPoint | Slide masters and layouts, theme, logos, backgrounds, footers, slide numbers |
| **PDF template** (`.pdf`, one page) | PDF | Printed under every page of PDFs: logo, colour bands, footer lines. Its page size sets the size of PDFs |
| **Company name** | All formats | Author of documents without one, `{{company}}`, the footer of PDFs |
| **Primary, accent and text colour** | PDF, Excel, charts, web pages; Word and PowerPoint where no file sets them | Read from the themes of the files; set one here only to override it |
| **PDF margins** | PDF | Left, top, right, bottom in points; prefilled from the Word template |
| **Fields** | Word | Placeholders of your own, such as `{{classification}}` |

Every part is optional. A template with only a company name and colours already gives every format a consistent look; the Word and PowerPoint templates make generated files indistinguishable from hand-made ones.

**Colours, palette and fonts are resolved, not copied.** Each value is the template's own value if one is set, else the theme of the PowerPoint template, else the theme of the Word template, else a neutral default. (A Word document follows the Word template's theme first, so the content matches the template's styles.) The **palette** (up to six colours, greys last) and the **heading and body font** are always read from the files and cannot be edited; the editor shows each value with its source ("From the PowerPoint template"). The model is told the colours, the palette, the font names and the template's fields. A font is only a name: it must be installed on the computers that open Word and PowerPoint files, and web artifacts use a fallback stack.

**Take colours from this file:** on the editor page, a button next to the colour fields copies the primary, accent and text colour of the Word or PowerPoint template's theme into the fields (unsaved until you save). The primary colour is the first theme accent that is a real colour rather than a grey; the accent colour is the next accent that clearly differs from it; the text colour is the theme's dark text colour.

## Which template a document gets

1. **The app's template** (**Admin → Apps → Edit → Document template**, `documentTemplate` in the app config). The app's documents always use it; the model cannot pick another one, and the export dialog shows it as fixed.
2. Otherwise **the template the model or the user picked**. The tools offer a `template` parameter listing the enabled templates, and the export dialog lists them under **Company templates**.
3. Otherwise **the default template** (one template can be marked as default).
4. Otherwise iHub's built-in design.

Where a template says something, it wins over what the model asks for: its colours, the styles, headers, footers and page setup of its Word template, the layouts of its PowerPoint template. What a template leaves open stays with the model (for example a landscape page for a wide table). When an app pins a template, the tools do not offer the model the colour, theme and font parameters.

## PDF

PDFs are made by iHub's own PDF engine, not from the Word template, because the server has no Office renderer. A PDF therefore carries the brand through its colours, its page, a footer and the PDF template:

- **Colours** of headings, table headers and bullets from the resolved brand; **fonts** are the bundled ones (DejaVu Sans, Serif and Sans Mono). A font name such as `Arial` maps to the closest bundled font.
- **PDF template:** upload a PDF with one page under **PDF template**. It is printed under every page, the cover page too, so the text sits on top of it. Use it for what belongs on every page: a logo, colour bands, footer lines. Set the margins so that the text stays clear of it. A PDF the user uploads in the chat as stationery replaces it for that document.
- **Page:** the size and orientation of the PDF template's page, else of the Word template's last section, else A4 portrait. A PDF template of a size iHub does not know is scaled to fit the page. Then the **margins**. The margins are the template's own (**Word template → Margins**), else those of the Word template, else 50, 62, 50, 62 points. The editor shows the four values with their source and prefills them from the Word template; **Use the Word template's margins** takes your own values back. The engine keeps at least 36 points at the top and bottom, where the header and footer sit.
- **Footer:** the company name and "Page X of Y". With a PDF template only "Page X of Y", because the PDF template brings its own footer lines.
- **No first-page letterhead and no own fonts.** The PDF template is the same on every page. A letterhead that differs on the first page belongs in the first-page header of the Word template. To get the design of the Word template exactly, create a Word document (`create_docx`).

The chat export's built-in **default, professional and minimal** designs (without a template) are separate from document templates: see [PDF export](pdf-generation.md#server-side-pdf-export).

## Word

**Without a Word template**, iHub builds the document's styles from the brand: fonts, colours, heading sizes, a footer with the company name and "Page X of Y", and an optional cover page.

**With a Word template** (`.dotx` or `.docx`), the generated content is merged into it:

- The template's **styles** format the content. Styles are matched by Word's built-in names (`heading 1`, `Title`, `List Paragraph`, `Quote`, …), so templates saved by a German, French or any other Word work — their style ids differ, the names do not. Styles the template lacks are added; headings among them use the template's theme fonts and accent colour.
- The template's **headers, footers, first-page header, page size and margins** stay as they are. This is where the logo and the letterhead go.
- **Where the content goes:** at a paragraph that holds only `{{content}}`. Without one, after the template's own text — or, when the template body is empty (the usual `.dotx`), as the whole body.
- **A table of contents** goes at a paragraph that holds only `{{toc}}`. Without one, `toc: true` puts it at the start of the content. Word fills it when the user confirms the update-fields prompt on opening; viewers that do not update fields show it empty.
- Templates with macros (`vbaProject.bin`) are refused.

### Uploaded Word documents

A user can upload a `.docx` and ask for it in the company design. The `restyle_docx` tool of the `docx` skill moves the document itself into the Word template (or into iHub's built-in design when there is none). The model does not write the text again, so the wording stays.

- **Title and cover:** the document's title, and a short line under it, fill `{{title}}` and `{{subtitle}}`.
- **Headings** take the template's heading styles. When a document has no Word headings, iHub recognises short bold lines that stand out, and the numbers in front of them (`§ 1`, `1.1`). The model then asks the user to check the headings.
- **Lists:** typed bullets become a Word list.
- **Colours and fonts:** the document's main colour becomes the template's primary colour. Other colours, such as a red or green table cell, stay. Fonts follow the template.
- **Pages:** landscape pages stay landscape. Tables keep the proportions of their columns and are fitted to the page.
- **Page breaks:** a typed table of contents gets a page of its own. When most chapters start on a new page, all of them do. A short section moves to the next page as a whole instead of splitting.
- **Kept:** pictures, charts, footnotes, links, page breaks. **Replaced:** the document's own headers and footers. The model names their text to the user.
- **Tracked changes** are accepted, and comments are removed.
- **Table of contents:** `{{toc}}` stays empty when the document has a typed list of contents.

For the best result, give the template a `{{title}}`, a `{{content}}` and, if you want one, a `{{toc}}` paragraph, and remove sample text. Without `{{content}}`, the document starts after the template's own text.

To change an uploaded document without a new design, see [Change a Word document](pdf-generation.md#edit_docx-change-a-word-document).

### Placeholders

All placeholders are `{{name}}`, typed as plain text in the body, headers and footers of the Word file (also when Word split them into several runs while you typed). A name is a letter followed by letters, digits or underscores, up to 32 characters, without regard to case.

| Placeholder | Filled with |
|---|---|
| `{{content}}` | The generated content (a paragraph of its own) |
| `{{toc}}` | A table of contents (a paragraph of its own) |
| `{{title}}`, `{{subtitle}}` | The document's title and subtitle. When the template has `{{title}}`, iHub does not add a title or cover page of its own |
| `{{author}}` | The author, else the name of the signed-in user |
| `{{date}}`, `{{year}}` | The date (today unless given) and its year |
| `{{company}}` | The template's company name |
| `{{page}}`, `{{pages}}` | Word's page number and page count (real fields, so Word counts) |
| anything else | A **field** of the template |

### Fields

A field is any `{{name}}` that is not built in: `{{classification}}`, `{{department}}`, `{{version}}`, `{{docId}}`. Uploading a Word template declares the fields it contains, as optional free text, so nothing is ever printed with its braces; a Word template with more than 50 different fields is refused. In **Fields** you give each one a **label**, a **description** (told to the model), a list of **allowed values**, a **default** and whether it is **required**. A declared field that the Word template no longer contains is shown with a warning.

The model is told each template's fields (in the description of `create_docx` and of its `template` parameter) and passes values in the `fields` argument. Author, date, year and company are never asked for. When a **required** field has no value and no default, or a value is not one of the allowed values, `create_docx` creates no file: it reports the missing fields and tells the model to **ask the user and not to invent a value**. `edit_docx` can change one field and keeps the others. Fields exist for Word only; PowerPoint has none.

## PowerPoint

For how the template file itself should be built — layouts, placeholders, theme, text slots — and a brief to hand to the people who maintain it, see the [PowerPoint Template Guide](powerpoint-template-guide.md).

Presentations are always built by **filling a template**: your PowerPoint template, or iHub's built-in one made from the brand colours (a master with an accent bar, the footer and slide number, and title, section, content, two-content, title-only and blank layouts).

- Every slide uses one of the template's **layouts**, and titles and text go into the layout's own **placeholders** — so fonts, sizes, colours, bullets, logos and backgrounds come from the template, and users can switch layouts in PowerPoint as usual.
- **Layouts are chosen automatically** by their type (`title`, `secHead`, `obj`, `twoObj`, `titleOnly`, `blank`), then by their placeholders, then by their name. After uploading, the editor lists the layout found for each kind of slide and the slide format; to change a choice, change the template (name or type of the layout). Slide size and format come from the template.
- **Tables, charts and pictures** are placed in the layout's content area. Tables use the template's accent colour; charts are native, editable PowerPoint charts in the theme's accent colours and body font.
- **Layouts by name:** besides the six slide types, the model can name any layout of the template in a slide's `layout`, such as `"Agenda"` or `"Picture right"` (case does not matter). The slide is built on that layout as the slide type it serves. When a layout has a picture placeholder beside one text area, the slide's picture goes into the picture placeholder and its text into the text area. An unknown name is reported in the tool's `warnings` with the template's layout names.
- **Layout notes:** under **Admin → Customization → Document templates → PowerPoint template → Layouts the model can choose**, write what a layout is for ("the agenda at the start of the deck"), or tick **Do not use** so the model can no longer build slides on it. A layout one of the six slide types is built on shows what it is used for instead, and stays in use. Notes are stored by layout name (`pptx.layoutNotes`); renaming a layout in PowerPoint drops its note.
- **Sample slides** in the template file are not copied. Neither are custom shows and sections that refer to them. The model sees them as examples instead: for each layout, how the first sample slide on it fills its title, text and slots.
- **Footer and slide numbers** come from the layout's own placeholders: a slide number on every slide that has a slide-number placeholder (the model can turn them off), and footer text where the model passes `footer` and the layout has a footer placeholder. Neither is set on the template page.
- **Text slots:** besides its title and content, a slide can fill **text slots** of its layout: a short label above the title (`kicker`) and one sentence under it (`lead`). A slot is a body placeholder of a layout that is **named** `Kicker` or `Eyebrow` (kicker), or `Lead`, `Einleitung` or `Teaser` (lead) — name them in PowerPoint's Selection Pane; the editor lists the slots it found. The model is told which slots the template has, where each one is (above or below the title, bottom left …) and how much text fits, and passes the text in the slide field `slots`: `{ "kicker": "VISION 2027", "lead": "One sentence of context." }`.
  - **Layout choice:** a slide that fills slots uses the layout of its kind that has most of them, then the fewest others; slides without slots keep the layout chosen for their kind. Slots are no content areas. Give the placeholders their own font size, colour and no bullet in the layout, and leave room for them between the title and the content area.
  - **Without a slot in the layout:** a `kicker` becomes a small label in the accent colour above the slide title. On title, section and empty blank slides it is left out, and the tool warns. A `lead` becomes the first paragraph of the slide's text. On a title or section slide it becomes the subtitle; title-only and blank slides leave it out. A slot id the template does not have is ignored and reported in the tool's `warnings`.
- **Subtitle lines:** a thin body placeholder directly under the title is a **subtitle**, not a content area. It is thin when it is at most 0.8 in high and a content area below it is at least four times as high. Title and section slides put their subtitle there, and so do other slides that have a `subtitle`; without one, the line stays empty. A layout with several such lines has column headings, not a subtitle line. A two-column slide uses a layout with two real content areas.
- **Title slide strip:** a title layout whose footer placeholder holds text (for example the company name) shows that text on every title slide, or the title slide's own `footer`, such as `Strategy 2027 · November 2026`. A placeholder with a white fill hides a static text of the layout underneath it.
- **What the model knows:** the description of `create_pptx` lists the slots of the template that applies (the app's, else the default one) with where they are and how much fits, and what each slide type (`layout`) has: title, subtitle, content areas, slots, the footer strip. When the template has more layouts than the slide types use, it also lists each layout by name with its fields, the admin's note and an example from the template's sample slides. It is built from the uploaded PowerPoint file, so it follows the template when it changes.
- **Diagrams, shapes and icons:** besides cards and steps, a slide can hold one ready-made **diagram** (a 2 × 2 matrix, a timeline, a funnel, an agenda or a quote) and free **shapes** that the model places by percent of the content area: any PowerPoint preset shape, lines and arrows, text boxes, pictures and icons. All of them are native, editable shapes. Their colours are the three tones of the template (`light`, `dark`, `accent`) or its theme colours; the model uses its own colour only when the user asks for one. Icons are the Heroicons outline set that iHub's user interface uses, drawn as freeforms in a theme colour. The tool reports shapes that reach beyond their area, text that does not fit its shape and texts on top of each other.
- **Checks of the whole deck:** the tool also reports text that looks unfinished ("Lorem ipsum", "[Insert …]", "TODO"), slides with the same title, four or more bullet-only slides in a row, and slides that leave most of their page empty, so the model can fix them before the user sees the deck.
- **Several forms on one slide:** `rows` divides a slide into up to four bands, each with its own content, such as figures on top, a chart beside cards in the middle and a banner with the decision at the foot. iHub sizes the bands, so they fill the slide.
- **Colours of boxes:** cards, steps, figures and callouts are `light`, `dark` or `accent`, or take a colour name such as `green` or `blue`. Named colours come only from the template's theme: a pale fill with a rule and a label in the colour, or the full colour with `-solid`. If the theme has no such colour, the closest one is used.
- **Highlight colour:** `accent`, the rules of light boxes and single-colour charts use the first accent of the theme that is not a grey. A theme whose accent 1 is grey still gets colourful slides. `highlight` in a chart keeps one bar or share in this colour and turns the others grey.
- **Speaker notes** use the template's notes master; a template without one gets a plain one.
- Without a PowerPoint template, the model can choose the **slide format** (16:9 or 4:3).
- **The whole design belongs in the template.** A cover photo, edge strips, logos, a footer bar, background pictures and a coloured title slide are shapes and backgrounds of the master and its layouts (`Titelfolie`, `Titel und Inhalt`, …); every deck built on the template gets them, and nothing else has to be set up in iHub.

### Uploaded presentations

A user can upload a `.pptx` made elsewhere and ask for it in the company design. The `restyle_pptx` tool of the `pptx` skill moves the deck onto the template's master and layouts (or, without a PowerPoint template, onto iHub's built-in design made from the brand) and keeps its content:

- **Layout.** Each slide gets the template's layout for its kind (title, section, content, two content, title only, blank), judged from the layout it had.
- **Titles, subtitles, footers and slide numbers** take the template's placeholders, so their positions, fonts and colours are the template's. A text in a thin subtitle line under the title goes to the template's subtitle line, never into its content area. Slide numbers are added where the slide has none and the template's layout has a slide-number placeholder (not on the title slide).
- **Text alone on a slide** takes the template's content placeholder.
- **Everything else** (pictures, charts, tables, text boxes, groups, and text next to them) keeps its arrangement: the shapes are scaled together, by one factor, into the template's content area. Decks of another size (4:3 to 16:9) are fitted the same way. Text shrinks with a shape that shrinks.
- **Kept:** pictures, charts with their data, tables, speaker notes, links, transitions. **Dropped:** slide backgrounds, review comments and the old master, layouts and theme.
- **Colours** the deck took from its old theme (accent colours, text and background colours) follow the template's theme, also inside charts. A colour or font a shape sets itself stays as it is.

It is a move onto a new master, not a redesign: slides with several pictures or tight arrangements can need a look afterwards. The tool reports a slide whose content had to shrink below half its size, and a slide with a shape that cannot be moved (an equation, ink or a 3-D model: it stays where it was). To rewrite a deck instead (new titles, fewer words), use `create_pptx`: the deck is rebuilt from its text, and its pictures are not carried over.

### Presentations from scripts (Preview)

For testing a freer way to build decks next to `create_pptx`, an admin can switch on **Admin → Features → Presentations from scripts** (`pptxScripts`) and add the `pptx-script` skill to an app. Its tool, `create_pptx_script`, has the model write a [PptxGenJS](https://gitbrent.github.io/PptxGenJS/) script that places every text, shape, chart and table itself.

- **Brand:** the script gets the template's slide size, theme colours, fonts and tones. With `onTemplate`, the finished slides are moved onto the template's master like an uploaded deck (see above); without it, they keep exactly what the script drew, without the template's footer, logo or layouts.
- **Where the script runs:** in a separate Node.js process on the iHub server, started for each deck under Node's permission model. It can read only its own code and the server's `node_modules`, cannot write files, start programs or threads, or load native modules, gets no environment variables, and cannot reach the network (Node.js 25 and later deny it; on older versions iHub cuts the network modules itself). It stops after 60 seconds or 256 MB of memory, and at most two scripts run at once.
- **Not a sandbox.** Node's permission model limits what ordinary code reaches; it is no guarantee against code written to break out. Use it only with models and users you trust, and switch it off when the test is over.
- **Building blocks:** the script also gets a kit with cards, steps with arrows, figures, banners, timelines, tables and charts in the template's colours. The kit sets sizes, distances and colours, so a script only says what goes where. The script can still draw everything itself.
- **Corrections:** iHub puts common mistakes right: a line given by its end point is drawn to that point, and typed "•" characters become real bullets.
- **Checks:** the tool reports lines that run across text, text that does not fit or cannot be read on its background, texts on top of each other, large empty areas, shapes beyond the slide, text under 10 pt and unfinished text. The model can then correct the script.

## Excel

Workbooks from the `xlsx` skill take the resolved brand colours and the body font of the template for header rows, totals and accents; the Word and PowerPoint files themselves do not apply. Without a template the model can pass a brand colour, accent colour and font.

## Using a file the user uploaded

A user can also attach a Word, PowerPoint, PDF or Excel file to a chat and ask the model to build on it — as styles for a new document, to fill placeholders, or to fill in a PDF form. This is separate from the company's templates; an app that **pins** a document template keeps it unless the app sets `allowUserTemplateUploads`. See [Chat files → Using a file in the document skills](chat-files.md#using-a-file-in-the-document-skills).

An uploaded Word file has the built-in placeholders, but no declared fields: nothing says which of its other placeholders are required or what they may hold. The model passes values for them in `fields`, and a placeholder left without a value stays as written; the tool reports it so the model can ask the user.

## Fonts

A template has no font settings: the heading and body font are those of the theme of its PowerPoint (else Word) file, shown read-only in the editor. Word and PowerPoint files **name** their fonts and the computer that opens them draws them, so a brand font must be installed there, otherwise Word and PowerPoint substitute a similar one. PDFs use the bundled fonts, and Excel files the body font's name.

The **Company fonts** on the same page are for [translated PDF files](document-translation.md#upload-the-fonts-of-your-company) only. Documents that iHub creates do not use them.

## Previews

The editor's **Preview** renders sample documents with the saved template: the first page of a sample PDF in the page, and a sample PDF, Word document and presentation to download. Pending changes are saved first.

## Storage and API

Templates live in `contents/document-templates/<id>/`: `template.json` and the files it names (`word-template.dotx`, `powerpoint-template.potx`, `pdf-template.pdf`). Files are checked when they are uploaded — Word and PowerPoint files are unpacked with limits on the unpacked size (enforced while unpacking, not taken from what the archive declares), and refused when they contain macros. A PDF template must open without a password and have exactly one page.

| Endpoint | |
|---|---|
| `GET /api/admin/document-templates` | Every template |
| `POST /api/admin/document-templates` | Create one (`id`, `name`, …) |
| `GET/PUT/DELETE /api/admin/document-templates/:id` | Read (with what its Office templates hold and `resolved`: the brand and the PDF margins with their sources), save the settings, delete. A save keeps the stored files: files are only added or removed through the file endpoints |
| `POST/DELETE /api/admin/document-templates/:id/files/:slot` | Upload (multipart `file`) or remove a file. Slots: `wordTemplate`, `powerpointTemplate`, `pdfTemplate` |
| `POST /api/admin/document-templates/:id/files/:slot/_read-brand` | The colours and fonts of the theme of a Word or PowerPoint file, for "Take colours from this file". Saves nothing |
| `POST /api/admin/document-templates/:id/sample/:format` | A sample `pdf`, `png`, `docx` or `pptx` |
| `GET /api/document-templates` | Enabled templates for the export dialog (signed-in users); with `appId`, also the template that app pins |

Template ids use `a-z`, `0-9` and `-`. `default`, `professional`, `minimal` and `new` are reserved: the first three name the chat export's built-in designs.

### template.json

```json
{
  "id": "acme",
  "name": { "en": "ACME corporate design", "de": "ACME Unternehmensdesign" },
  "enabled": true,
  "default": true,
  "brand": {
    "companyName": "ACME GmbH",
    "primaryColor": "#E30613",
    "accentColor": "#374151",
    "textColor": "#1F2937"
  },
  "docx": { "template": "word-template.dotx" },
  "pptx": {
    "template": "powerpoint-template.potx",
    "layoutNotes": {
      "Agenda": { "description": { "en": "The agenda at the start of the deck" } },
      "Legal notice": { "hidden": true }
    }
  },
  "pdf": { "margins": [71, 110, 71, 80], "template": "pdf-template.pdf" },
  "fields": {
    "classification": {
      "label": { "en": "Classification", "de": "Klassifizierung" },
      "description": { "en": "How sensitive the document is" },
      "required": true,
      "options": ["public", "internal", "confidential"],
      "default": "internal"
    }
  }
}
```

The colours are optional overrides (read from the files when unset). The schema is strict: a `template.json` with settings that no longer exist (a logo, fonts, `document`, `pdf.theme`, `pdf.letterhead`, `pptx.layouts`, `pptx.slots` …) is refused. [Migration V265](configuration-migrations.md) removes them from existing templates on startup.
