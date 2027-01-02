# PDF accessibility repair

Upload one PDF or an archive of PDFs, get copies that look the same and that a screen reader can
follow, plus a list of the pages a person must check.

Status: in development, 2027-01-02. This page is the decision record: what was decided, why, and how we
know whether it works. Single rules and their limits are explained in the code that holds them. How to set up and
use the feature is in [`docs/pdf-accessibility.md`](../../docs/pdf-accessibility.md).

- [Decisions](#decisions)
- [What it does](#what-it-does)
- [The pipeline](#the-pipeline)
- [The plan](#the-plan)
- [Kinds of rules](#kinds-of-rules)
- [When a page goes to a person](#when-a-page-goes-to-a-person)
- [What a model may do](#what-a-model-may-do)
- [Scans and fonts](#scans-and-fonts)
- [Why we build this ourselves](#why-we-build-this-ourselves)
- [How we test](#how-we-test)
- [How to add a rule](#how-to-add-a-rule)
- [Limits](#limits)
- [Open points](#open-points)

## Decisions

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| 1 | App or service? | Both, on one engine: the service `/api/services/documents/accessibility-repairs`, an app on top of it, and a background job for archives | Same shape as the document translation |
| 2 | What may change in the file? | Marks around drawing instructions, the structure tree, metadata, font programs and their tables, descriptions of annotations, and text that is not drawn (read from scans). Parts the author deleted go. A visible drawing instruction never changes | Pages must look the same |
| 3 | Who decides the structure? | Rules on geometry and fonts first. A model describes pictures and corrects unsure places. It never writes the text of a page | Works without a model, costs little per page, invents no words |
| 4 | What does "done" mean? | PDF/UA-1 in veraPDF, equal pictures of the pages, no letter lost, and unsure pages named. We never call a file "accessible" | The check does not see a wrong reading order or a wrong description |
| 5 | What about pictures without a description? | The file is not finished, and the page goes to a person. No placeholder text | A placeholder passes the check and helps nobody |
| 6 | What about signed, locked and damaged files? | Refused with a reason. Protection that needs no password to open the file is taken off, and the report says so | A change breaks a signature |
| 7 | Where does the engine run? | Pure ES modules without Node built-ins: on the server in a process per file, and in a browser | A page can try a repair without an upload. iHub has no such page yet, see [Open points](#open-points) |
| 8 | Who notices that the rules read a page wrongly? | A model that sees the page looks at it a second time. It names blocks, and the engine checks each correction. On by default when such a model exists | In the first blind test, 24 of 50 pages without a flag were read wrongly |
| 9 | Keep the tags of an author? | Yes, when they cover the page, agree with what is drawn and show care. Otherwise ours replace them, and take over the author's words for pictures | Careful tags are better than ours. But of the 100 files of our last test only 2 passed the check as they came |
| 10 | Build or buy? | Build, and compare with the open tools at each of their releases | See [Why we build this ourselves](#why-we-build-this-ourselves) |
| 11 | How far do rules go? | A rule needs a count of the pages it helps on unseen files. Without one, the page gets a flag | Rules for single files made the engine large and did not move the result, see [How to add a rule](#how-to-add-a-rule) |

Two principles stand behind them:

- **A needless flag costs a minute, a wrong page without a flag costs trust.** In doubt the page goes to a person.
- **Nothing disappears without a word.** What the engine leaves out is counted, and somebody is told.

## What it does

**For a person.** Upload files, leave the page, come back to a list. Each file is repaired, repaired with pages to
look at, or refused with a reason. On a page the person sees the original beside the copy, the reading order as
numbers, and the words a screen reader says. They can correct order, kinds of blocks, heads of tables, descriptions,
title and language. Each change writes the copy again from the original.

**For a file.** The copy gets:

- a structure tree with headings, paragraphs, lists, tables with heads, tables of contents, figures, captions, links
  and form fields, in reading order;
- text behind scanned pages;
- fonts that are embedded and say which letters they show;
- descriptions of pictures, charts, maps and diagrams, when a model or a person gives them;
- title, language, names of fields and links, and the mark of PDF/UA-1.

**What is refused.** Files that are no PDF, damaged, signed, or open only with a password, and XFA forms that
only a viewer draws. Limits for size, pages and time are settings or constants in `service/repairSettings.js`.

## The pipeline

The engine is in `server/services/documents/accessibility/`: `repairPdf.js` runs the steps, `engine/` holds them, `service/`
holds the job, the calls of a model and the check. One call repairs one file:

```js
/**
 * options: {
 *   fontProgram(name) => Promise<Uint8Array|null>,  // free font with the metrics of a font not embedded
 *   describeFigures?(figures, plan, pages) => Promise<Map<id, { alt, decorative, confidence }>>,
 *   reviewPages?(requests, plan) => Promise<Map<page, answer>>,  // requests: [{ page, text, marks }]
 *   readScan?({ page, bytes, width, height, language, part? }) => Promise<Object|null>,
 *   scansAtOnce?, language?, title?, fileName?, onProgress?,
 *   plan?                                          // a plan from before: written again, not decided again
 * }
 * returns { bytes, plan, pages, reading, report: { refused, needsPerson: [{ page, reasons }], … } }
 */
repairPdf(bytes, options);
```

Everything that touches the world (fonts, models, text recognition) comes in through these functions. So a test needs
no network, and the same engine runs in a browser.

```mermaid
flowchart TD
  A[Open: refuse, take off protection, drop deleted parts] --> B[Read letters, shapes, pictures, annotations]
  B --> C[Text for what has none: scans, drawn lines, wrong letters, old recognised text]
  C --> D[Plan: order, headings, lists, tables, figures]
  D --> E{Good tags of the author?}
  E -- yes --> F[Keep them, check them]
  E -- no --> G[Ours: fields, charts, maps, diagrams, lost pictures]
  F --> H[Put the plan in order]
  G --> H
  H --> I[Second look by a model]
  I --> J[Words: signs, numbers, descriptions]
  J --> K[Nets: what would nobody hear or see?]
  K --> L[Write marks, tree, fonts, metadata]
  L --> M[Service: compare pictures of the pages, veraPDF]
```

What each step stands on:

| Step | Where | Stands on |
| --- | --- | --- |
| Open and read | `engine/readDocument.js`, `deletedObjects.js`, `drawnPages.js` | pdf-lib for objects, pdfium for letters and pictures, the reader of the document translation |
| Text for scans | `scanReader.js`, `scan*.js`, `engine/textLayer.js`, `oldLayer.js` | tesseract.js, in the same process |
| Plan | `engine/planStructure.js`, `engine/structure/` | our rules |
| Tags of the author | `engine/oldStructure.js`, `chooseStructure.js` | pdf-lib |
| Drawings | `engine/gatherCharts.js`, `gatherMaps.js`, `gatherDiagrams.js`, `lostPictures.js` | our rules |
| Second look | `engine/reviewPlan.js`, `applyReview.js`, `service/reviewPages.js` | a model of the installation |
| Descriptions | `service/describePictures.js`, `pictureAnswer.js`, `mapAnswer.js`, `diagramAnswer.js` | a model, checked against the file |
| Nets | `engine/silentText.js`, `silentLabels.js`, `hiddenText.js`, `lostPictures.js` | letters and pixels of the page |
| Writing | `engine/tagWriter.js`, `engine/fontRepair.js`, `engine/fonts/`, `metadata.js` | pdf-lib for objects, own code for font programs |
| Check | `service/pagePictures.js`, `service/veraPdfCheck.js` | pdfium, a veraPDF service of the operator |

**The job.** Each file runs in a process of its own with a limit for time and memory, without settings and keys of the
server. One bad file never stops an archive. Files that take long have shares of the time, so that an archive of slow
files ends.

**Large pages.** A page can have a hundred thousand objects. What looks for neighbours asks `engine/touching.js` and never
goes through all objects for each object. That is the first thing to check in a slow file.

## The plan

Plain JSON. `planStructure` makes it, a model or a person changes it, `writeTags` writes it. It is the contract between
all steps, and it is stored: a correction changes the plan, and the copy is written again from the original.

```js
plan = {
  language: 'de-DE', title: '…',
  pages: [{ width, height, rotation, reasons: ['unsure-order', …] }],
  children: [Node]           // reading order of the whole document
}
Node = {
  id,                        // number, unique
  role,                      // H1..H6 P L LI Lbl LBody Table THead TBody TR TH TD Figure Caption
                             // TOC TOCI Link Form Note Span Quote Sect
  children?: [Node],
  content?: [{ page, keys: ['12', '0/4', 'p7', 'i2'] } | { page, annotation: 3 }],
  text?,                     // what a screen reader says, for the report only
  alt?, lang?, actualText?,
  scope?: 'Column'|'Row', colSpan?, rowSpan?,                   // cells
  numbering?: 'Disc'|'Decimal'|…,                               // L
  box?: [l, b, r, t], confidence?: 0..1
}
```

A **key** is the address of one drawn object. It is a prefix for forms in forms (`0/` is the first form that the page
draws, `0/2/` the third one that this form draws), then a kind and a number in the order of the instructions. Without
a letter it is a text, `p` a painted path, `i` a picture, `s` a shading. A bare `0/` means the whole form.

- A key stands in one node only.
- What no node names becomes an artifact. The nets then ask whether somebody would miss it.

## Kinds of rules

Rules are many, and single ones come and go. They are of these kinds. Each kind says what it may claim, and what it does
in doubt.

| Kind | What it claims | In doubt |
| --- | --- | --- |
| **Order** | Blocks and columns from gaps, rows, and sentences that go on elsewhere | `unsure-order` |
| **Headings and lists** | Size, weight, numbering and position | The model looks. Without one, wrong levels have no flag |
| **Running heads** | What comes back at the same place on several pages is read once or not at all | Read |
| **Tables with lines** | Cells from drawn grids, stripes and bands | `unsure-table` |
| **Tables without lines** | Rows and columns from the places of words, only when they line up | Text, with `unsure-table` when some rows line up |
| **Heads of tables** | Which cells name others, over several rows, columns, pages and parts | `unsure-table` |
| **Forms** | Each field after its question, a name for each field from the words beside it | `form-label` |
| **Drawings** | One figure for a chart, map, plan or diagram, with its own labels | `picture-text` |
| **Measured values** | Lengths of bars, shares of slices, heights of curves, ends of arrows | The value is not said |
| **Words** | Signs that are heard wrongly: raised numbers, struck-out amounts, spaced letters, boxes to tick | Left as it is |
| **Tags of an author** | Repairs of wrong kinds, heads and torn tables in a tree that is kept | The author's tags stay, with a flag |
| **Nets** | Text nobody hears, text nobody sees, pictures in no figure, numbers lost in a picture | Always a flag |

Three properties hold for all of them:

1. **No rule changes a letter without proof.** Proof is the outline of the letter, a second reading, the page as it is
   drawn with and without something, or for a few signs what stands around them.
2. **A claim needs evidence on the page itself.** A bar chart is one because its bars are as long as its numbers say, not because
   it looks like one.
3. **The nets run last and do not ask which step caused a loss.** They are the reason why a wrong rule mostly
   costs a flag and not a word. Keep them when rules go.

## When a page goes to a person

Each reason is a code in `plan.pages[].reasons`. The docs page lists what a person does about each.

| Code | Set by |
| --- | --- |
| `unsure-order`, `unsure-table` | The rules, when they see a doubt, or the second look |
| `scanned`, `read-from-scan`, `unsure-numbers`, `outlined-text` | Text recognition |
| `unreadable-text` | Fonts that do not say, or say wrongly, which letters they show |
| `silent-text` | The net for text and numbers that are drawn and that nobody hears |
| `unseen-text` | The net for text that is read and perhaps cannot be seen |
| `picture-text` | A picture, chart or map without a sure description |
| `form-label`, `link-text` | A field or link without clear words |
| `looks-different` | The comparison of the page before and after, or a replaced font |
| `not-looked-at` | The second look ended with an error |

Apart from a person, only the second look takes a flag away, and only `unsure-order`, `unsure-table` and `read-from-scan`. It must have answered that very
doubt with "right". When one fault is mended, this says nothing about another one on the page.

## What a model may do

A model gets two jobs. Without one, both are skipped, and the pages concerned go to a person.

**The second look.** The model gets a picture of the page with numbered frames, and the list of blocks as they are read.

1. It answers right, wrong or unsure, with corrections: order, roles, blocks to join or split, heads of a table, a table laid
   again, labels that belong to a drawing.
2. The engine checks each correction alone. An impossible one is left out. At the end the page must have the same letters
   as before, or nothing changes.
3. A corrected page is shown once more. There is no third look.
4. A table that the model laid again only stays when it is found right or is provably better. Otherwise the old one comes back,
   with a flag.
5. Each doubt is asked by itself and goes only by its own answer. An answer that says a page misleads always leaves a flag.

A person corrects a page with the same steps and the same checks. Three things differ. A person may silence a text or call it a
picture, one impossible step refuses the whole correction, and a table must keep a head.

**Descriptions.** The model gets the picture, the words around it, and what the file says about it: labels with their
places, the legend, measured bars. It answers in fields (values, legend, places, boxes), not in free text. Then the
server compares:

- A number or name that the file does not have, or has at another place, is left out.
- A value that the file proves and the answer lacks is added.
- What only the model saw is said as an estimate or as not certain.
- An answer without any use is asked for once more. After that, the picture stays open.
- What was left out is counted in the description, and the page goes to a person.

When the file has nothing to compare with, as with a photo of a chart, the description is a proposal and the page always goes to a
person.

**Instructions in a file.** Names and texts of a page come from outside. An instruction in them can at worst lead to a wrong
order, a wrong role or a wrong description. It can never change the words of the page.

## Scans and fonts

**Scans.** tesseract.js reads in the process of the file: no page leaves the machine. The words go onto the page as text that is
not drawn, and the page is then planned like a printed one.

- Numbers matter most, because nobody hears a wrong digit. Unsure ones are cut out and read again. Without two
  equal readings a number is left out or flagged.
- Maps, photos and drawings on a scan become a picture. Empty pages are skipped.
- Old recognised text is compared with a new reading, letter by letter, and the better words stay.
- Reading has limits for a page, for a file and for second looks. What is over a limit stays open and is flagged.

**Fonts.** PDF/UA needs embedded fonts that say which letters they show. Many files have neither.

- A missing font is replaced by a free one with the same widths. Its letters can look a little different.
- A font without a table of letters gets one from evidence: usual encodings, usual orders of glyphs, and a comparison of the
  outlines with free fonts. Without evidence the letter stays "unknown", because a wrong letter is worse than a missing one.
- A font that lies about its letters is corrected only when its outlines clearly say so. Otherwise it is flagged.
- The engine changes single widths and glyphs in a font program and leaves every other byte alone. No library we found
  does that.

## Why we build this ourselves

At the start nobody looked for an open tool that writes tags. That was a mistake, because there was one: the auto-tagging of
OpenDataLoader, today called Accessure, was published on 30 April 2026. We compared it on 2 January 2027.

### What we need that rules tools out

- **No cloud.** Many installations may not send a document out.
- **No second runtime.** iHub is one Node.js program. Java or Python with model files would come on top for every operator.
- **A license that allows shipping it with iHub.**
- **The list of unsure pages.** The result for us is not only a file that passes, but to know where it is wrong.

### The comparison with Accessure

Same 65 open development files (650 pages), same scorer, no model for pictures. Accessure 1.0.3 got 32 lines of our own around it,
which set title, language, tab order, names of links and fields and the PDF/UA mark.

| | Ours | Accessure with our 32 lines |
| --- | --- | --- |
| Passes PDF/UA-1, or lacks only descriptions of pictures | 62 | 40 |
| Passes completely, without any model | 20 | 12 |
| No output | 3 (signed) | 3 (protected) |
| Files that fail the comparison of letters | 0 | 5 |
| Pages that look exactly the same | 487 of 621 | 632 of 634 |
| Pictures left to describe | 487 | 7,245 |
| Head cells, in tables | 3,248 in 187 | 717 in 186 |
| Seconds per file, median | 6.5 | 7.0, mostly the start of Java |

How to read it:

- **Our numbers are flattered.** The engine was mended on these files. The order is safe, the distance is not.
- **Running text is equal.** Statutes, letters and papers came out with the same words in the same order.
- **Tables, forms, flyers and scans are clearly better here.** These are most of what authorities publish.
- **Fonts decide about one file in three.** Accessure leaves fonts that are not embedded as they are. This also explains our pages that
  do not look exactly the same: 130 of them show letters of a replacement font, and 4 really differ.
- **Size.** The published sources of Accessure, its core and the layout library below it have about 53,000 lines, without charts, maps,
  fonts and scans. Ours had about as many at the time, with all of these. The task is large. The comparison does not
  say that each of our lines is needed.

### The alternatives

| Tool | License | Why not today |
| --- | --- | --- |
| [Accessure](https://github.com/opendataloader-project/opendataloader-pdf-accessure) | Apache-2.0 | Java. Good on running text, weaker on tables and forms, no fonts, no scans of its own. We use it as a yardstick |
| [Docling](https://github.com/docling-project/docling) | MIT, its models Apache-2.0 or CDLA-Permissive-2.0 | Python and 2.2 GB of libraries and models. With its models Accessure found a table without lines, and put wrong values into the rows of another one |
| [PDFix SDK](https://www.npmjs.com/package/pdfix-sdk) | Commercial | Runs in Node.js and in a browser, offline. The trial hides letters, so we have no fair number |
| [Nutrient](https://www.nutrient.io), [Apryse](https://apryse.com), [Foxit](https://www.foxit.com) | Commercial | Can run on an own server. Not tried |
| [Adobe Auto-Tag API](https://developer.adobe.com/document-services) | Commercial | Cloud only |
| [MuPDF, PyMuPDF](https://mupdf.com) | AGPL-3.0 or commercial | License |
| [qpdf](https://github.com/qpdf/qpdf) | Apache-2.0 | Drops deleted parts as we do. It would replace about 150 lines and add a WebAssembly program |
| [fontkit](https://github.com/foliojs/fontkit), [HarfBuzz](https://github.com/harfbuzz/harfbuzzjs), [opentype.js](https://github.com/opentypejs/opentype.js) | MIT | They read font programs as well as ours do, or nearly. None changes one width or glyph and leaves the rest alone |

What we do take from others: pdf-lib, pdfium, tesseract.js, and [veraPDF](https://verapdf.org) (GPL-3.0-or-later or MPL-2.0) for the
check, as a service of the operator.

We found no independent numbers for the quality of written tags. Published benchmarks mostly score text extraction.

### When to compare again

Run the same scorer again, on files nobody has worked on, when one of these happens:

- Accessure has a new minor or major release, or can use another engine for tables.
- Decision 7 falls, or iHub ships Java for another reason.
- A layout model with a permissive license runs in Node.js at a few seconds per page. It could give a second opinion on unsure pages.
- Before anybody starts a larger rebuild of tables or layout.

**Switch** when a tool is as good on tables and forms of unseen files, loses no letters, and leaves us fonts, scans, drawings, nets
and the list for a person. The plan is the seam: a tool that fills it replaces `engine/structure/` and nothing else.

## How we test

Four kinds of tests, from cheap to dear.

1. **Made-up PDFs** in `server/tests/accessibility-*.test.js`. Each rule has pages that it must change, and pages that look alike and
   that it must leave alone. They run with every pull request.
   `accessibility-golden.test.js` also compares what is heard of about 240 small PDFs with what was accepted before.
2. **Open development files.** Published PDFs of authorities, outside of this repository. Everybody who writes rules may look at them.
   Numbers on them only show that nothing got worse.
3. **Files that are only counted.** Random published PDFs, to see how often a rule changes something at all.
4. **A sealed set.** Files that nobody who writes rules opens. Only totals leave it. Its result is the only one that says what new
   files give. The last result comes from files that were new to everybody.

The scorer compares each copy with its original:

- PDF/UA-1 in veraPDF;
- letters lost or changed;
- pages pixel by pixel;
- signs of a hollow result, such as untagged text, most of the text in figures, or headings nobody set.

Passing veraPDF alone proves little, so two more questions are asked. Judges, which are AI models, answer questions about a document
from the spoken text alone. And judges compare the spoken text of single pages with their picture, without knowing which version is the
old one.

### The last sealed result

100 files with 1,519 pages, never repaired or scored before, measured on 1 January 2027, with descriptions of pictures by a model.
The engine has changed since.

| | Original | Repaired |
| --- | --- | --- |
| Files that pass PDF/UA-1 | 2 | 94 |
| Questions answered right from the spoken text, of 120 | 66 | 107 |
| The same, answered wrongly | not counted | 0 |
| Of 59 judged pages: misleading / small faults / right | 22 / 24 / 13 | 13 / 24 / 22 |

- **The other 6 files:** 4 failed a rule, 1 was refused, 1 ended with an error that is mended.
- **Letters:** none lost.
- **Look:** of 1,489 compared pages 1,127 are the same, 356 differ only in letters of a replacement font, and 6 more than that.
- **Without descriptions by a model,** 22 files pass.
- **People still have much to do.** 613 pages (40%) in 94 files were flagged. Only 2 files were fully usable without a person.
- **Flags:** of 75 flagged pages that two judges looked at, 38 needed a person, 22 had small faults, 8 needed nobody, and the judges
  differed on 7.
- **What the flags miss:** 2 of the 13 pages that still mislead had no flag.
- **Time:** 12 seconds per file (median), 98 seconds for the slowest 5%, 192 seconds at most.

The faults that were left: tables joined, shifted or without their heads; charts built from text and read as loose numbers; text lost on scans and in
diagrams; a form with boxes and questions torn apart.

**How far to trust the judges.** On a public benchmark of pages that were damaged on purpose (arXiv 2509.18965), none
of their 24 verdicts passed a page with a damaged order. But 5 of 12 verdicts passed a poor description of a picture, so they do not
measure the quality of descriptions. They do not replace people who use a screen reader.

## How to add a rule

Most rules of the past were written for one file. Switched off one by one, many changed no page in hundreds of other files. So:

1. **Count first.** On files that nobody has worked on, count the pages with this fault. Write the number down.
2. **Ask whether a flag is enough.** When the fault is rare, detect it and flag the page. A detector is shorter than a repair, and a
   person or the second look mends the page.
3. **Look for the step that made the fault.** Mend it there. Do not add a step that corrects an earlier one.
4. **Write it with both kinds of tests:** pages that must change, and pages that look alike and must not.
5. **Count again on unseen files:** pages better, pages worse, flags more, flags fewer. Look at each changed page, or at a random
   sample of 30. `scripts/compare-pdf-repairs.mjs` compares two versions of the repair on a folder of PDFs, see
   [`docs/run-testing.md`](../../docs/run-testing.md).
6. **Put the count into the commit message and the pull request.** Without a count the rule does not go in.

A rule goes out again when it changes no page on a new unseen set, or makes as many pages worse as better. Its detector may
stay as a flag. Before you delete one, run the sealed set or a fresh one with and without it.

**Never trade a net for a rule.** `silentText`, `silentLabels`, `hiddenText`, `lostPictures` and the comparison of the pages stay, whatever else goes.

## Limits

- **Without a model,** wrong heading levels have no flag, and all descriptions wait for a person.
- **Text recognition** reads German and English. It does not know bold letters, so headings that differ only in weight are missed.
  Handwriting, and legends with very small letters beside large maps, are lost or flagged.
- **Fonts:** a font in which only a few letters are swapped is not noticed. A font of an unknown design without any order stays unknown.
  Type 1 fonts are read by the names of their glyphs only.
- **Hidden text** of a link or a field gets no flag.
- **Maps and charts that are plain images** cannot be compared with anything. Their descriptions are proposals.
- **A person cannot** change single cells, cut a block in two, or take a saved join apart.
- **Languages:** the rules were written with German files. The words the engine adds exist in German and
  English. We have not measured files in other languages.
- **Judgement:** nobody who uses a screen reader every day has judged the results yet.

## Open points

1. **Fewer rules.** Rules that help no page on unseen files go, kind by kind. The sealed result must not fall.
2. **Tables and charts are decided in several places.** A page can be laid as a table first and opened again as a chart later.
   One decision per page would be smaller and safer. That is a rebuild, so first [compare again](#when-to-compare-again).
3. **Is decision 7 worth its price?** No page of iHub runs the engine in a browser today. The decision rules out Java and native programs.
   No check in CI keeps Node built-ins out of `engine/`, either.
4. **A test with people who use a screen reader,** on tables, forms and descriptions.
5. **The share of flagged pages.** 40% is too much for large archives. Half of these pages have `picture-text`.
