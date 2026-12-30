# PDF accessibility repair

Upload one PDF or an archive of PDFs, get copies that look the same and that a screen reader can
follow, plus a list of the pages a person must check.

Status: in development, 2026-12-29. This page is the decision record.

## Decisions

| # | Question | Decision | Why |
| --- | --- | --- | --- |
| 1 | App or service? | Both, on one engine: service `/api/services/documents/accessibility-repairs`, an app on top for one or a few PDFs, a background job for archives | Same shape as the document translation |
| 2 | What may change in the file? | Marks around drawing instructions, the structure tree, metadata, font programs and their tables, annotation descriptions. Never a drawing instruction itself | Pages must look identical |
| 3 | Who decides the structure? | Rules on geometry and fonts first. A model only describes pictures and decides unsure places, and never writes page text | Works without a model, cheap per page, no invented words |
| 4 | What does "done" mean? | PDF/UA-1 in veraPDF, page pictures equal, no letter lost, and unsure pages named. Passing the machine check is never called "accessible" | The check does not see a wrong reading order or a wrong picture description |
| 5 | Pictures without a description | The file is not reported as finished. The page is on the list for a person. No placeholder text | A placeholder passes the check and helps nobody |
| 6 | Signed, encrypted, damaged files | Refused with a reason | A change breaks a signature |
| 7 | Where does the engine run? | Pure ES modules without Node built-ins, so it runs on the server, in a worker and in the browser | The try-it page repairs files without an upload |

## When a page goes to a person because of its structure

A needless flag costs a minute; a wrong page without a flag costs trust. So a flag is only left out when
the page itself shows that there is no doubt.

- **Reading order** is unsure when the file draws the text back and forth between columns, when rows are
  read from text that is written in blocks, when names lie scattered on a map or a chart, and when a tick
  box is torn from its words. Two columns that the file writes one after the other are not unsure.
- **Tables** are unsure when two numbers stand side by side in one cell, when tables touch without a gap,
  and when rows differ in their cells. Heads in plain letters and years as names of rows are no doubt.
- **Fields** take their name from words beside, above or below them, or from the head of their column.
  Only a field without any such words is unsure.

Known gap: no flag covers wrong heading levels, for example when bold lines are no headings.

## Engine contract

Folder `server/services/documents/accessibility/engine/`. Rules: no `node:` imports, no file system;
fonts and pictures come in through functions. `repairPdf(bytes, options)` in `repairPdf.js`:

```js
/**
 * options: {
 *   fontProgram(name) => Promise<Uint8Array|null>,  // free font with the metrics of a font not embedded
 *   describeFigures?(figures) => Promise<Map<id, { alt, decorative, confidence }>>,
 *   readScan?({ page, bytes, width, height, language }) => Promise<{ lines, turn?, confidence }|null>,
 *   language?, title?, fileName?, onProgress?
 * }
 * returns { bytes, plan, report: { refused, pages, needsPerson: [{ page, reasons: [code] }], fixes, problems } }
 */
```

Steps: `openPdf` → `readPages` (from `translation/engine/pdfPages.js`) → scans, see below →
`planStructure(pages, doc)` →
`describeFigures` → `writeTags(doc, plan)` → `repairFonts(doc)` → `writeMetadata(doc, plan)` → save.

### The plan

Plain JSON. `planStructure` makes it, a person or model can change it, `writeTags` writes it.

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
  scope?: 'Column'|'Row', colSpan?, rowSpan?,   // cells
  numbering?: 'Disc'|'Decimal'|…,               // L
  box?: [l, b, r, t], confidence?: 0..1
}
```

A **key** is the address of one drawn object: a prefix for forms in forms (`0/` = first form drawn by
the page, `0/2/` = third form drawn by that form), then a kind and a number, counted in the order of the
instructions: none = text object (one per instruction that shows at least one character), `p` = painted
path, `i` = picture (image XObject or inline image), `s` = shading. A bare `0/` means the whole form.
What no node names becomes an artifact. A key stands in one node only. `readPages` already gives keys to
texts and paths; pictures and shadings get theirs in the same walk.

### Scanned pages

`planStructure` names pages without text `scanned`: one picture, or letters drawn as outlines. For these
the engine asks `readScan` for the words, each with its box in points of the page. `engine/textLayer.js`
writes them onto the page as text that is not drawn, one text per word and fitted to its box, and the
document is read again. The structure is then found from the words as if they were printed; the picture
they came from becomes an artifact.

- The page gets the reason `read-from-scan` instead of `scanned`: a person has to compare it. Pictures
  that are part of a scan are not found.
- The words are kept in `plan.scans`. Writing the copy again from the plan needs no second reading, and the
  keys of the plan stay right.
- On the server `scanReader.js` reads with tesseract.js, which runs in the process: no page leaves the
  machine. One recognition reads all pages of a file, for at most 60 % of the time a file may take.
- German and English data are used one at a time. With both at once, umlauts came out wrong.
- The size of the letters is measured from the boxes and evened out. Bold letters are not known, so
  headings that differ only in weight are missed.

### Fonts that do not say what their letters are

Some files embed a font but leave out the table from codes to text. The repair then needs evidence for
each letter. Without evidence it writes U+FFFD ("unknown"), because a wrong letter is worse than a
missing one, and the page stays on the list for a person (`unreadable-text`).

The code is in `engine/fonts/`: `readers.js` finds free fonts to compare with, `codeReading.js` decides.

1. **How codes become letters.** Candidates are the usual encodings (Windows, Macintosh, Standard), the
   usual orders of glyphs (glyph 3 is the space, so glyph 36 is `A`; fonts from Adobe begin with the
   space), and any constant shift. `likeness.js` compares each outline with a free font. Under the right
   candidate about nine of ten outlines look like their letter, under a wrong one nearly none.
2. **When a candidate counts.** At least 4 outlines and 60 % must agree; for a shift that is not a usual
   order 8 and 70 %. With fewer than 8 or less than 70 % the text is written, but the problem
   `unsure-character` puts the pages on the list.
3. **Outline against code.** Where both could be right (`I` and `l`), the code decides. An outline that
   clearly shows another letter wins. This corrects umlauts and `ß` when Macintosh and Windows codes were
   mixed up. Outside the usual letters each glyph must prove itself.
4. **No candidate fits.** Only a free font of the same design may read the outlines (`twinShapes.js`). It is
   chosen by the name, or by widths and outlines when at least 80 % of the glyphs match.
5. **Picture fonts.** Wingdings, Wingdings 2 and 3, Webdings and Symbol have tables from code to character
   (`symbolFonts.js`), after the Unicode mapping of these fonts. Where the file only has numbers of glyphs,
   the outline is compared with DejaVu Sans, and a person has to check the page.
6. **Proven orders.** When at least 20 usual letters and 90 % of them agree, the order is also trusted for
   rarer characters (umlauts, `fi`, `fl`, small raised digits). Their outline must be at most 0.05 behind the
   best one, and closer than letters that differ only in the accent.
7. **Words as a second proof.** Display and brush fonts look like no other font. From 6 outlines and 35 %
   agreement on, a candidate also counts when the text reads like German or English. `wordTest.js` knows
   about 150 usual pairs of letters and no word list: in real text they make up at least 70 % of all pairs, in
   mixed up text less than half. For a shift, the capitals, small letters and digits each need their own proof. A letter whose outline clearly shows another one stays unknown.

#### Files that are wrong about their letters

The same test runs on fonts that do say what their codes mean. In 1,135 fonts, true names agreed with the
outlines in 97 % of the letters (middle value), and never more than 14 % were clearly another letter. Mixed up
names agreed in 17 %, and 64 % were clearly another letter.

- **False:** at most 35 % agree, at least 35 % are clearly another letter, and the text does not read like
  words. Names of glyphs and encodings are then replaced by what the outlines say. This needs 8 outlines and
  70 % agreement; otherwise the claim stays and the problem `text-against-outline` puts the pages on the list.
- **Doubtful:** less than half agree and at least 25 % are clearly another letter. The page goes on the list.
- **A list of texts (`ToUnicode`)** is never replaced, only reported.
- Capitals drawn for small letters, picture fonts and characters outside the usual letters keep their claims.

#### Hidden text from an old text recognition

Where a page has more hidden than drawn text, the words of the hidden text are tested. From 30 words on, a page
with at least 25 % impossible words gets the problem `badly-recognised`. A good recognition has at most 21 %.

Test: the text tables of the 65 development files were removed and the result compared with them.
Numbers are right / wrong / unknown letters, counted once per font.

| Fonts | Before | After |
| --- | --- | --- |
| Composite, TrueType | 1947 / 2 / 197 | 2050 / 2 / 94 |
| Composite, CFF | 0 / 0 / 345 | 342 / 0 / 3 |
| Simple TrueType, encoding removed too | 4936 / 21 / 400 | 5315 / 21 / 21 |

The 21 are small letters that the font draws as capitals and calls capitals itself. Limits: Type 1 fonts
are read by the names of their glyphs only, and a font of an unknown design without any order stays unknown.

To test the check of claims, the letters of every font were mixed up. In the 65 development files 252 of 254
wrong lists of texts were reported, in 75 files that nobody had looked at 498 of 503. The missed ones are fonts
with 7 to 18 letters. None of the 215 unchanged files had a font reported or a letter changed. Limits: a font
in which only a few letters are swapped is not noticed, nor is a recognition whose errors look like words.
