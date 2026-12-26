# Document translation

Upload a PowerPoint, Word, Excel or PDF file, get a translated copy, and see which places need a
second look. The installation's own models translate; no external translation service is used.

Status: concept, 2026-12-23. This page is the decision record. Where a panel report says something
else, this page wins.

| Document | What it holds |
| --- | --- |
| [panel/01-product.md](panel/01-product.md) | Scope, quality gates, comparison, rollout stages, product and launch pre-mortem |
| [panel/02-engineering.md](panel/02-engineering.md) | Spike results, architecture, rules per format, job, API, tests |
| [panel/03-ux-research.md](panel/03-ux-research.md) | People, journey, how a deck is reviewed, test plan |
| [panel/04-ui-design.md](panel/04-ui-design.md) | Screens, states, keyboard, phone, all strings in English and German |
| [panel/05-admin.md](panel/05-admin.md) | Setup, settings, model check, glossaries, privacy, complaints |
| [panel/06-operations.md](panel/06-operations.md) | Renderer, measurements, load, restart, storage, alerts, runbook, launch day |
| [mockups/translation-app.html](mockups/translation-app.html) | Clickable mockup: every screen, light and dark, English and German |

No user was interviewed, no real model was called and no file was opened in Microsoft Office for
this concept. Each of the three is a gate below.

## What we promise, and what we do not

- **Promise:** "a translated copy, and a list of what to look at".
- **Never say:** "the same file", "perfect", "checked by AI", "replaces …". The computed checks find
  missing text, changed numbers and text that does not fit. They do not find a wrong meaning.
- The original is never changed. A text that cannot be translated keeps the original wording and is
  listed. Nothing is dropped silently.

## Decisions

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| 1 | Which format first? | PowerPoint, then Word, Excel, PDF | The largest gap in what people have, and where the visual review counts most |
| 2 | Shape in the product | App type `translation`, preview feature `documentTranslation`, off by default. The shipped app `translate-documents` is not published until an admin does it | Turning on the feature must not publish an untested model to everyone |
| 3 | Answer format of the model | Tagged text (`<s17>…</s17>`), not JSON | A masked value with a quote breaks JSON; a cut-off answer keeps its finished texts; works with every model |
| 4 | Unit of translation | One paragraph, cell or shape paragraph, with markers for formatting (`<g1>…</g1>`, `<x1/>`) | Sentences get merged; runs split words |
| 5 | Evidence that text fits | Computed from the file, original and translation with the same method. Only what got worse is reported | A picture can hide the error (next section) |
| 6 | Making text smaller | To 80 % at most, never below 10 pt, written as real font sizes. Shown as a fact, not as an open place | People stop reading long lists of warnings |
| 7 | Findings on screen | Two levels: **open places**, sorted by harm, and **facts**. Each says where it comes from: *measured in the file* or *seen by AI in the picture* | Three levels are one too many |
| 8 | Page pictures | Office file → PDF (renderer) → page images (pdfium in iHub). One function "file in, PDF out", shared with document previews | One adapter for both features |
| 9 | Renderer | Separate container, optional, an installation of a new integration type `renderer`. Never in the iHub image or process | It reads hostile files; about 50 LibreOffice advisories in 2026 |
| 10 | Renderer missing or failing | The translation never fails or waits because of it. PowerPoint counts as *supported* only with a renderer | Both the file and the review are results of their own |
| 11 | Model looks at the pictures | Later slice, off by default, only for flagged slides | It must first beat the computed check on the test set |
| 12 | Guardrails | Apply. Masked values are restored; a leftover placeholder stops the job and names the rule | Document text leaves for a model like any other text |
| 13 | Run log | No document text in run log, server log, metrics or spans, ever | It keeps text for 90 days and admins can read it |
| 14 | Kept for | 7 days, one setting for the installation, *Delete now* always | Friday's work must survive the weekend. Redaction keeps 24 hours because its originals are sensitive by definition |
| 15 | Who can see a translation | The owner only. Admins see counts, no text, no file name, no download | |
| 16 | Glossaries | Own objects that apps link to, imported from CSV or Excel | A marketplace update overwrites the app |
| 17 | Load | 1 running translation per person, 4 per installation, 2 model calls at once per translation | 8 calls, a third of the 25 model slots chat uses |
| 18 | Budget | Counts against the person's usage limits. Estimate before the start; pause, not fail, when it ends | One long document can use up a month |
| 19 | PDF | With our own libraries, last slice, own feature flag. For reading, not for sending out | Spike: text is replaced, but fonts, sizes and centring suffer |

## The visual review

This is the part that decides whether people trust the result, above all for PowerPoint.

**What the spikes showed**

1. PowerPoint stores "shrink text on overflow" as a number in the file. LibreOffice ignores it and
   calculates its own. A deck that overflows in PowerPoint can look perfect in our picture.
2. The number of lines can be computed: 98 % of 196 boxes were at most one line off **with the
   right font widths**, 63 % with the font iHub has today.
3. Without the company's fonts, pictures show wrong line breaks in both directions.

**So the review has three sources, in this order**

| Source | Needs | Finds |
| --- | --- | --- |
| Fit check from the file | nothing | Text too long for its box, a word wider than its box, text off the slide |
| Page pictures, original and translation | renderer | Lets a person see it. The picture is made from a *copy* in which sizes are fixed and autofit is off, so it shows what the file says |
| A model with vision | renderer and a vision model, later | Overlap, leftover text in the original language |

**On screen** (mockup `05-review-pptx`): slide strip with counts, the two pictures, the list of open
places. The list leads; a click marks the text in both pictures. Slides stand below each other
(579 px wide on a 1440 px screen, side by side only 377 px), Word pages stand side by side. Editing
a text saves at once; the old picture stays, says that it is old, and is replaced when the new one
is there. *Download* is never blocked. Missing fonts are named under the list.

**Without a renderer** (mockup `08`): the same list and the same editing, a sketch of the box
positions, and one sentence that says there are no pictures. The sketch goes if test users take it
for the slide.

**Excel** is reviewed as a table of cells, **PDF** pages are drawn by pdfium on every installation.

## What is translated

| | Translated | Kept and listed |
| --- | --- | --- |
| PowerPoint | Titles, text boxes, groups, tables, notes, hidden slides; charts and SmartArt only if every stored copy can be changed | Masters and layouts, text in pictures, comments |
| Word | Body, tables, headers, footers, foot- and endnotes, text boxes, contents entries, alternative texts | Fields, comments, embedded files. Open tracked changes: refused, with the way out |
| Excel | Text cells; column names, drop-down values and texts in formulas **only with one dictionary for the whole file** | Functions, references, sheet names, defined names, pivots |
| PDF | Text layer | Scans: refused. Text in pictures |

**Excel can go wrong silently.** Translating only the cells turned `=SUMIF(…,"North",…)` from 10 into
0 without an error. Excel ships only with the dictionary rule and a comparison of the calculated
numbers.

Refused before any model call, with a reason and the next step: passwords, macros, `.ppt`, `.doc`,
`.xls`, "Strict" Office files, files over the limits.

## Create, configure, run, operate, review

**Create an app.** Admin → Apps → New app → *Translate documents*. Several apps are the way to have
several policies: *Translate contracts* with an internal model for legal, *Translate marketing* with
another model and glossary.

**Configure.** Per app (`translationConfig`): `targetLanguages`, `formats`, `maxFileSizeMB` (25),
`maxWords` (50,000), `glossaries`, `allowUserTerms`, `styleNote`, later `visualCheckModel`. For the
installation (`platform.json` → `documentTranslation`): `retentionHours` (168), `maxJobMinutes`
(120), `maxConcurrentJobs` (4), `callsPerJob` (2). The renderer is an integration with address,
secret and **Test connection**. Batch size, temperature, a free prompt and a quality score are
deliberately not settings. Complete JSON: [panel/05-admin.md, section 4](panel/05-admin.md).

**Check before publishing.** *Check this app* runs a self-test (model, sample file, glossary,
renderer, list of fonts). A native speaker then reads 20 sentences and 3 slides per language: no
wrong meaning, at most 4 small fixes.

**Run.** Upload → summary of the file and the estimate → job on `RunExecutor` → read, translate in
saved batches, check, repair, write, fit, pictures → result. The person can leave the page. A
restart continues at the first unfinished batch.

**Operate.** Metrics for jobs, segments repaired and kept, findings, renderer; five alerts, a
dashboard, a runbook: [panel/06-operations.md, sections 8 and 9](panel/06-operations.md). The
number to watch is *repaired* and *kept* segments: it says whether the model is good enough.

**Review.** As above; findings first, pictures second, one-click download at any time.

## Pre-mortem, all roles together

Ordered by damage. Each role's full list is in its report.

| # | It is June 2027 and it failed, because … | Raised by | What we do now |
| --- | --- | --- | --- |
| 1 | a workbook calculated wrong numbers and somebody used them | Engineering | Excel after PowerPoint and Word; dictionary rule; number comparison |
| 2 | document text was found in the run log or a backup | Admin, engineering | No run id and no automatic run for these calls; a marker-sentence test over log, spans, metrics, backup |
| 3 | Office asked to repair a file | Product, engineering | Only text, sizes and language change; structure test; real Office before each stage; one failure stops the launch |
| 4 | it looked fine in iHub and overflowed in PowerPoint | All | Fit check from the file is the evidence; fixed copy for pictures; fonts named |
| 5 | a fluent but wrong sentence went to a customer | UX, UI, admin | "Meaning was not checked"; no score; languages only after a person's check |
| 6 | a part stayed in the original language and nobody had said so | Product | Complete list of what was not translated; silent misses are a no-go |
| 7 | the small local model broke the formatting | Product, engineering | Tags, small batches, repair, plain text as fallback, a named minimum model |
| 8 | translations made chat slow, or used up people's budgets | Operations, admin | Caps, estimate, pause; load test beside chat |
| 9 | nobody rebuilt the renderer and a known hole was used | Operations | No network, no secrets, a named owner; without an owner, Gotenberg |
| 10 | a rule left `[NAME_1]` in a letter | Admin, engineering | Search every answer and every result for placeholders |
| 11 | too many findings; people clicked through | UX, UI | Two levels, repeats grouped, only what got worse |
| 12 | results were gone on Monday, or an edit was lost | UX | 7 days, address with the id, a person's text always wins |

## Launch

**Pre-mortem of the launch week**

| What happened | Prevention |
| --- | --- |
| It was announced as "Office and PDF"; the first files were scans, `.ppt` files and decks made of pictures | Announce PowerPoint only. Say before the upload what is not translated |
| Admins turned it on without the renderer; every demo looked half finished | Setup page shows model, renderer and fonts as ready or missing. Demos with the company's own template |
| 300 uploads on the first morning; the queue showed two hours | Pilot group first; place in the queue visible; announce per department; not before holidays |
| The default model broke the format on day one | The app needs a chosen model that passed the self-test |
| "Where does the file go?" stopped it | One page for the data protection officer before stage 1 |
| A defect damaged files and only all or nothing could be turned off | Switches for the feature, for one format and for the renderer, rehearsed in stage 1 |

**Stages**

| Stage | Who | Goes on when |
| --- | --- | --- |
| 0 Proof | Team, 60 invented or openly licensed files, three models, one of them local | PowerPoint gates pass; under 75 % *ready to send*: stop and rethink |
| 1 Internal | Own staff, two weeks | 30 files, none damaged, no silent miss |
| 2 Pilot | 3 to 5 organisations, one with a local model, four weeks | 200 files, at most 3 % failed, 75 % positive, switches rehearsed |
| 3 Preview | Flag, off by default | Gates pass for Word and Excel too |
| 4 General | No longer preview, still set up by the admin | The owner decides with the numbers of stage 3 |

**No-go at every stage:** a file Office wants to repair, a silent miss, a file seen by another person,
document text in a log or metric, files that remain after deletion.

**Gates for stage 0:** 100 % open in Office without repair, 100 % of texts translated or listed, at
least 99 % translated with a strong model and 97 % with the minimum model, at most 2 % of boxes that
newly overflow without a finding, at least 90 % of slides ready to send after at most one small fix.

## Slices

| # | Content | Result |
| --- | --- | --- |
| 1 | Engine for PowerPoint: read, markers, batches, checks, repair, write, fit check. Script that uses the installation's models | Real decks can be translated and opened. Go or no-go before any screen |
| 2 | Shrinking, font width tables, notes, charts, SmartArt | The deck is complete |
| 3 | Store, job, API, feature, app type, limits, retention, telemetry | Works without a screen |
| 4 | Screens: start, progress, result, review as text, edit, download | First version for users |
| 5 | Renderer and page pictures | The visual review. PowerPoint is *supported* from here |
| 6 | Word | |
| 7 | Excel with dictionary rule and number comparison | |
| 8 | Glossary objects, self-test, setup page, dashboard, Translator hint | Ready for stage 3 |
| 9 | PDF, own flag | |
| 10 | Model looks at flagged slides | Only if it beats the computed check |

### Slice 1 as built

Try it on a real deck, with a model of the installation:
`node scripts/translate-document.mjs deck.pptx --to=de --model=<id>`. `--dry-run` only lists what the
deck holds and what is not translated.

The engine is in `server/services/translation/`. It differs from the engineering paper in two points:
the paragraph code is `engine/paragraphs.js`, and the last attempt without formatting translates the
pieces between breaks and fields, so these stay in place.

Not covered: languages written from right to left (the paragraphs keep their direction).

### Slice 2 as built

Speaker notes, charts and SmartArt are translated, and text that no longer fits is made smaller.

- **Size.** The engine tries 95, 90, 85 and 80 % and takes the first size at which nothing is worse
  than in the original. All text of a box, or of a table, gets smaller together. The script lists it
  under *Made smaller to fit*, apart from the places to check. The fallback "ask the model for a
  shorter text" is not built.
- **Widths.** `engine/fontWidths.json` holds the widths of Arial, Times New Roman, Calibri and
  Cambria. `scripts/generate-font-widths.mjs` makes it from the free fonts with the same widths. All
  other fonts are still an estimate.
- **Charts.** Titles and text boxes are always translated. Names of series and categories also stand
  in the chart's Excel file, and are changed in both places. They stay as they are, and the chart is
  counted as left out, when that file is linked, cannot be read, contains formulas, feeds a pivot
  table or holds other texts than the chart. The newer chart types (waterfall, treemap, funnel and
  others) are left out as a whole.
- **SmartArt.** The data and the drawing are changed together. A diagram whose drawing is missing or
  shows other texts is left out.

Checked with LibreOffice, and with a sample deck in Microsoft PowerPoint: the translated text stays
after *Edit data* in a chart and a click into the SmartArt.

### Slice 3 as built

A translation is a record with its files, and a job of the run service translates it. The app, the
API and the chats use the same service (`server/services/translation/TranslationService.js`).

- **API.** The paths start with `/api/services/documents/translations`, not `/api/translations` as in the
  engineering paper: that path already serves the texts of the user interface, and the longer one has
  room for other services for documents.
- **Chats and agents.** The system skill `translate-document` brings the tool `translate_document`.
  It starts the same job, shows the progress in the chat and hands the file back. The user sees
  neither the skill nor the job. One file of a chat and one language make one translation, so the
  same question after a stop goes on where it ended.
- **Nothing stays behind.** Translation calls are `confidential`: a request a provider refuses is
  not saved for diagnosis, and its words do not reach the log. Backups leave translated files out.
- **Workflows.** An Agent step has a list of skills (`skills`). The run keeps the Office files it was
  started with and the files its steps make, and hands the made files back as results. They are
  deleted with the run.
- **Screens (slice 4).** Start, options, progress, result, stopped and check, each with its address
  (`?translation=…&view=review`). Not built from the design: form of address, own terms and the
  switch for speaker notes (no part of the engine yet), and the sketch of the boxes, because the
  pictures take its place.
- **Pictures (slice 5).** The browser draws the pages of a PDF, instead of images made by the server:
  one request per file, sharp at every zoom. The PDF comes from the shared integration `pdf-conversion`,
  not from an own renderer. It is made of a copy with fixed text sizes in which hidden slides are shown,
  or the pages would not match the slides. It is made when somebody opens the check, and again after a
  change. Not built: naming the missing fonts (a general note stands below the pictures).
- **Formatting in the text field.** A person sees `⟨1⟩bold⟨/1⟩`. A text that lost a sign cannot be saved.
- **A changed text is not checked by itself.** What iHub finds in the new text is an open place again.
- **Agents ask first.** The tool writes a file, so an agent asks before the call, as for every file.

### Slice 6 as built

Word files go through the same job, screens and chat tool. The engine is `engine/docxAdapter.js`; the
code for paragraphs is `engine/wordParagraphs.js`, on the same markers as PowerPoint.

- **Sections.** A Word file has no pages in the file. The check goes by sections: a new one at each
  heading of level 1 or 2, or after 40 texts. The last section holds what stands beside the text:
  headers, footers, notes, charts and descriptions of pictures.
- **Pages.** The browser looks for the texts in the finished PDF, in the order of the file, and so
  knows page and place of each text. The original and the translation show the page with the same
  text, also when the translation has more pages.
- **Fields.** Page numbers, dates and references are made by Word and stay. The words of a link are
  translated. An entry of the table of contents is the same text as its heading, so both get the same
  translation. Word is asked to update the fields when it opens the file.
- **Text boxes.** The file holds each of them twice, for new and for old programs. Both get the text.
- **No smaller text.** Word lays the text out again, so nothing is measured.

Tried on 19 Word files from Word, LibreOffice and generators: apart from the bookmark of the last
edit, the same elements stand in the file before and after. Not tried yet: a real model, and the
result in real Word.

### Slice 7 as built

Excel files go through the same job, screens and chat tool. The engine is `engine/xlsxAdapter.js`.

- **A text is an entry of a dictionary, not a cell.** Each text is translated once for the whole file,
  and capitals make no difference, as in Excel. The same word stands in cells, lists, column names,
  conditions and formulas.
- **Formulas are read, not searched.** Each formula becomes a tree. A text that is only shown or
  compared as a whole is translated with the dictionary, also when it stands only in formulas. A text
  that is taken apart, sorted or compared letter by letter (`LEFT`, `SEARCH`, `<`, `EXACT`, wildcards,
  approximate lookups, unknown functions) stays, with every cell it can come from.
- **Two texts must not become one.** When formulas compare texts and two get the same translation, one
  stays and is an open place.
- **Results.** Saved results of formulas are changed or taken out, and Excel calculates again when it
  opens the file.
- **Number comparison.** It is a check of the development, not a step of each translation: that would
  need a program that calculates Excel files. The user gets a warning instead when formulas compare
  texts.
- **The check** shows the sheet as two tables, drawn from the file itself. It needs no PDF service.

Checked with LibreOffice, which calculated the files before and after: 510 made-up workbooks with 2,542
results, no difference (when only the cells were translated: 10 differences in the first 120), and about
310 files of public test collections, where only random numbers differed. Not tried yet: a real model, and
the result in real Excel.

### Slice 9 as built

PDF files go through the same job, screens and chat tool, behind the feature `documentTranslationPdf`. The
engine is `engine/pdfAdapter.js`.

- **Only the text is touched.** pdfium reads letters, lines and colours. The instructions that draw a translated
  paragraph are taken out of the page, everything else stays byte for byte. The translation is added at the
  end of the page.
- **Paragraphs are found by geometry.** A PDF knows letters and places, no paragraphs. On our own test
  files, between 82 and 100 % of the paragraphs are found as a person would mark them.
- **Longer text** takes free room first, then gets smaller in steps down to 70 %. Below 90 % it is named.
- **Fonts** are Arimo, Tinos, Carlito, Caladea, Gelasio and Cousine, free and with the usual widths, and Open
  Sans and Roboto. They are embedded.
- **Fonts of the company** can be uploaded (`server/services/documents/fonts/`, `/api/admin/fonts`). The files
  are blobs of the shared storage, so S3 and encryption apply. A font is found by its name in the PDF. A style
  that is not uploaded stays with the free font, so bold text stays bold.
- **The check** draws the two PDF files directly, and needs no service that converts files.
- **Removed:** the tags for screen readers, which would describe the old text, and signatures.

Tried on 416 files of public test collections: about 300 were translated and written, the others are
scans, protected or damaged and are refused.

Known limits: some fonts of web pages lose bold; a text that grows by a line can touch the heading below; a
word divided at the end of a line with a real hyphen loses it; text over a text that is drawn twice counts
twice. Languages written from right to left, Chinese, Japanese and Korean cannot be written. Not tried yet: a
real model, and the result in Acrobat.

## Decisions for the owner

Work goes on with the default until somebody objects.

| # | Question | Default |
| --- | --- | --- |
| O1 | Which 3 to 5 organisations pilot this, with which languages and models? | Needed before stage 2 |
| O2 | Who maintains a renderer image with a weekly rebuild? | Nobody named: use Gotenberg behind the same call. iFinder's converter can be a second engine once it has an upload endpoint |
| O3 | Who opens the results in real PowerPoint, Word and Excel before each stage? | Needed before stage 1 |
| O4 | Is PDF still wanted as "for reading, not for sending out"? | Yes, last |
| O5 | Should the file carry a visible note that a machine translated it? | No visible note; a document property is set |
