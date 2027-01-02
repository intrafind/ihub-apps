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

| 8 | Who notices that the rules read a page wrongly? | A model that sees the page looks at it a second time. It names blocks, never writes text, and the engine checks each correction. On by default when such a model exists | Of 50 pages without a flag, 24 were read wrongly |

## When a page goes to a person because of its structure

A needless flag costs a minute; a wrong page without a flag costs trust. So a flag is only left out when
the page itself shows that there is no doubt.

- **Reading order** is unsure when the file draws the text back and forth between columns, when rows are
  read from text that is written in blocks, when names lie scattered on a map or a chart, and when a tick
  box is torn from its words. Two columns that the file writes one after the other are not unsure.
- **Tables** are unsure when two numbers stand side by side in one cell, when tables touch without a gap,
  and when rows differ in their cells. So are tables of three columns and more without names of the columns, a
  row with nothing but one value, a head that looks like the values below it, names of columns that stayed
  outside, and bold headings between the rows. Heads in plain letters and years as names of rows are no doubt.
- **Rows without a name** (`engine/namelessRows.js`). A table can go on in a later part that leaves out the names of its rows. Two or
  more rows of numbers without a name, below rows that have one, get `unsure-table` after the second look, so the flag stays.
  No name is made up. One such row is a sum. Rows that say their names in `headers` are not meant, see the next point.
- **A later part without the names of its rows** (`engine/structure/laterParts.js`). When the rows match for sure, the parts become one
  table, and each value of the later part names its cells: the title of the part, the name of the row in the first part, and the
  head of its column. The writer makes `/ID` and `/Headers` of them, and an `/IDTree`. No text is added to the file. "For sure" means:
  at least three rows with different names, the same number of rows with the same steps, and a title or a head of its own. Without
  both it is only done when the first part has no head either. Everything else keeps the flag.
- **Two rows in one cell** (`engine/structure/meltedRows.js`): `1994` and `%` in one cell, `642` above `65.3` in the next ones. They are
  parted when a column of names has a line on the level of every value. Rows that nobody can part that way get `unsure-table`.
  A name that only goes on in a second line parts nothing.
- **Names that stand loose.** Names of columns with several lines each, as paragraphs above the table, become its head when every
  column of numbers has one, also above a row that counts the columns `1`, `2`, `3` (`namesAbove` in `engine/structure/tableNames.js`).
  Names of rows left of a table that has only numbers become its first column when each row has exactly one
  (`engine/structure/namesBeside.js`).
- **Short texts beside each other are no table** (`engine/structure/cards.js`). Columns that each hold an address, or a way to reach
  somebody, are read one after the other. So are columns where a large title begins in the middle of one. A list of
  addresses with a number in front of each row stays a table, and the number of a note stays with the note.
- **Names of columns in a strip of shapes** (`engine/structure/stripHeads.js`). Arrows or steps above a price table are no picture and no
  table of their own. At least three filled shapes side by side on one line, with a name in each and rows of numbers below, are
  the head of these rows, with lines around the cells or without.
- **Silent text** is a line that is drawn and that nobody hears. `engine/silentText.js` compares the finished plan
  with the letters on the pages, whatever step left them out, and flags the page (`silent-text`). Only known kinds
  may be silent: page numbers, lines that come back on other pages, letters drawn twice, white on white, and what
  lies outside of the page. A number at the edge is that of the page when at least three pages count on at one height. This
  also finds Roman numbers, and numbers beside a table. It took the pages with this flag from 122 to 113 in 240 files. In one
  file 41 pages keep it: each has another chart or map, with numbers of its own that its description leaves out. The writer looks at its finished instructions once more: a drawing without a mark
  becomes decoration, a text a paragraph at the end, and the page gets the same flag.
  The name of a section in the head of a page that no other page has is dropped as well, when other pages have one at that
  place and the same words are a heading on the page (`namesOfSections` in `structure/running.js`).
- **The head of the next part of a table** is left out only when each of its names is said in the head of the first part,
  apart from a break or the mark of a note. `Ansatz 2025` after `Ansatz 2024` is another name, and is read.
- **Signs that are explained** (`0`, `.`, `x`, `/` below each other, each with its words) are read line by line, and a
  lone dot among them is a sign, not a remnant (`isKey` in `structure/layout.js`, `isExplained` in `structure/page.js`).
- **Text beside a drawing** is read, not counted as its label. A long line that touches an emblem or a photo does
  not make the picture reach over the text beside it (`withoutLongRules` in `structure/shapes.js`). A sign smaller
  than 100 points only takes small letters with it, unless shares or a legend stand around it. The unit of a table and
  the names between two lines above its rows are never a running head, however many pages repeat them.
- **Numbers and names in a picture** are not read, only its description is. When more than two numbers and a fifth of
  them are neither in the description nor on the page, they are lost, and the page gets `silent-text`
  (`engine/silentLabels.js`). The same goes for more than four names and three tenths of them. Numbers of an axis, a scale,
  years, and keys or sheets that count up from one are no loss. An author who described the picture chose what matters:
  there the page is flagged when more than two numbers and three tenths of them are lost, or more than five names and half
  of them. On a photo with up to five names each name counts, because it says who is shown.
- **Text that nobody sees** is not read. A program that puts long pages into windows leaves the lines of the
  neighboring pages in the file; others leave old labels under a picture or zeros in the color of their cell.
  `engine/hiddenText.js` looks for texts that are cut away by a window, lie under a picture or an area, or have
  the color of their ground. That is only the suspicion. The proof is the page, drawn with and without them: a
  text is silent only when no pixel in its box changes. It stays in the file, marked as decoration.
  Something else at the same place can show the words, such as a picture or letters drawn as shapes. Unless the
  same letters are also there as visible text, or other text of the same window can be seen, the text is then read
  and the page gets `unseen-text`. So does a page with a text that is hardly to be seen. Text under the picture of
  a whole page is always read. Invisible text, the old text of scans and text at a link or a field are left as they
  are, and so is the structure of a file that is kept.
- **Fields** take their name from words beside, above or below them, or from the heads of their row and
  column. A box to tick after its words gets the first words of its row as well: `Yes, Alarm in the hall`.
  Fields for one letter each share one name and are numbered. Fields of a page with the same name also get
  the title over them. Words behind a box that go on in the next line are read to their end. A box
  that is called only `yes` or `no` gets its question as well. Only a field without any such words is unsure.
- **Larger names on a form** are no headings when six or more plain lines of one look stand on a page and
  hardly one of them has a text below it.
- **Columns of words in one drawn row** are read row by row when each line is an entry of its own. When some
  lines are and others may not be, the page gets `unsure-table` (`structure/levelRows.js`).
- **Columns of words without lines** are a table when their rows line up in every column. When only some lines
  do, or when two columns have names but nothing proves the rows, the page gets `unsure-table`. Two texts side
  by side, lists, addresses and cards are none (`structure/alignedRows.js`).
- **A passage below the heading of another column** makes the order unsure: both headings are read first, then
  both texts, and the nearer heading is not the one that was read last.
- **Names and units outside the lines of a table** are taken into it: names of columns right above it become
  its head, and a unit for all values (`in T€`) above it or in its corner becomes a part of its name.
- **What a table has lost to the page** is put back: rows below it in its step and columns, the first line of
  its first entry, a short remark beside one row. A name over an amount and its share counts for both rows
  (`structure/tableRests.js`).
- **The parts of a table** stay together (`structure/tableParts.js`): a part below a title over the whole width keeps the
  heads when its columns stand at the same places. The number of the page below the last row is no row. Days of a
  calendar that close up are parted where the numbers below them stand apart.
- **Tables that are drawn only in part** keep their columns: lines or stripes that are drawn cell by cell part the
  columns where their pieces meet (`structure/piecedRules.js`), coloured bands with several lines each are the rows
  (`structure/bandRows.js`), and ticks without lines stand below their names (`structure/tickRows.js`).
- **Names over two lines** are one row (`structure/wrappedNames.js`), and a name over several columns is said with
  each of them (`structure/headSpans.js`). The title of the document is no head of a column.
- **Two pages on one sheet** are read one after the other when both edges carry page numbers that follow each other
  (`structure/spreads.js`).
- **Whole sentences side by side** without lines between them are captions or columns of text and no table.
- **Letters drawn a second time** over the same ones are read once (`structure/drawnAgain.js`): bold made by drawing twice,
  shadows, and pieces of a line that old programs write again, shifted by less than a letter or from the middle of a
  word on. Where other letters stand over a line, both are read and the page gets `unsure-order`.
- **The names of the chapters** side by side at the top of each page are read once and as a whole row.
- **A title of several lines** that comes back on several pages is read whole or left out whole, never in part.
  A line at the top that is clearly larger than all other text of its page is a title and is read on each page,
  unless most pages of a long text carry it.

Known gap: without the second look, no flag covers wrong heading levels, for example when bold lines are no
headings.

## The second look

`engine/reviewPlan.js` runs it, `reviewBlocks.js` describes a page, `applyReview.js` checks and applies.

1. **Question.** The model gets the picture of the page, with a numbered frame around each block, and the list
   of the blocks as they are read. Pages with nearly no text are left out.
2. **Answer.** Right, wrong or unsure, and corrections: order, roles, blocks to join or split, heads of a table,
   a table laid again, a table that goes on from the page before, a table that is none.
3. **Check.** Each step is checked for itself. One that is not possible is left out, the others are done. In the
   end the page must have the same letters as before, or nothing is changed. Only the number of the page may fall
   silent, and a head or foot that is still read on another page: the last one stays. The rules can take the title
   of a section for a running head when it repeats on the next pages. A large one that no page reads is marked in the
   list of its first page, so the model can give it a role. So is a large or bold line right above a text or a table,
   unless it was read before or stands on more than half of the pages (`engine/unreadTitles.js`). If one stays
   silent after the last look, the page gets `silent-text`, also when the model calls it right.
   An answer that moves blocks and names no fault of headings, lists or paragraphs leaves every heading a heading.
4. **Second question.** A corrected page is shown once more, and so is one of which nothing could be corrected. The
   list then says what was not possible and why. When such an unchanged page is suddenly right, a person decides. When it is then right, it needs no person. There is
   no third look. When only headings, lists or paragraphs are left and all of it can be corrected, that is done
   without a flag. What is said of the order, tables, pictures or letters is applied where possible, and flagged.
5. **Proof.** Wrong letters need the wrong word and the word in the picture. They count only when the wrong word
   stands in that block and the other one differs in more than hyphens, quotation marks or capitals. The word of the
   model is only compared, never kept. An answer without anything to check is `unfounded` and adds no flag.
   A word that only has one or two spaces too much or missing is no wrong word, unless they part a number.
   Nor does a refused wish to silence a text (`would-be-silent`) add one. Both only when the model does not say `misleads`.
   An error in this step must not cost the file: the plan is again as before the look, and every page gets
   `not-looked-at`.
6. **Flags.** Each doubt goes only by an answer about it. The list ends with what is not sure yet, and the model answers
   each of these in `doubts` with right, wrong or unsure: `order`, `tables`, `pictures`, `fields`, `letters`. Asked is what
   the rules doubt, what the look before found wrong, the order when five very short texts follow each other (labels of a
   chart or plan), the pictures when one of the page before has taken words of this page, and the fields when there are two
   or more. What is asked and not found right leaves its reason (`unsure-order`, `unsure-table`, `picture-text`,
   `form-label`), also when the page is called right: in a test a mended table took away the flag for a chart beside it.
   `read-from-scan` goes only when the letters were compared, the page has no table, and the recognition had no doubt.
   These stay: unreadable letters, unsure numbers, pictures without a description. On a page with form
   fields, a field without a sure name (`form-label`) stays, too, whatever the look says of the page.
   The model says what a mistake does to a listener. `misleads` in its last answer always leaves a flag, also when the
   mistake cannot be checked (rule 5) or could be corrected in the end (rule 4). `small` adds no flag, but takes none
   away. It does not count for tables, letters, missing pictures, and pages with a chart, a map or a diagram (a figure
   with at least three words or numbers in it): in the tests most faults there were called small and were not. An
   answer without the grade counts as `misleads`.
   A page with three or more places to write on or to tick that are only drawn (`drawnBlanks.js`) always gets
   `form-label`: no reader says them, and a look takes that for small.
7. **Picture.** 1,400 pixels on the longest side. Numbers stand where they cover no letters. Letters smaller than
   about 7 points on A4 are hard to read in it.

**What is not read.** The list shows texts and pictures that nothing reads, also a single year or value away from the
edges, and counts those beyond the twelfth. Words in a picture are shown as what nobody hears. A picture of the page
before that holds 20 letters or more of this page leaves `silent-text`, unless the pictures were found right.

**Two tables beside each other.** When the heads begin again in the same row (`Place, Phone, Place, Phone`), the rules
part the table (`engine/twoTables.js`): 6 tables in the build set, all of them right. Not when a title stands over the
columns, such as a year, or the table stands on two pages. For heads that differ, the model names the first column of the
second table (`apart`). It is refused when a cell lies across. When other heads stand further down and count from there
on, the model names their row (`below`), and the table is parted above it.

**Labels of a chart.** Names and numbers of a chart, map or plan that are read as loose words or as a table go into one
picture (`charts`), together with its own. That picture has no description yet, so the page keeps a flag until somebody
or a model describes it. It is refused for headings, sentences, texts of more than 90 letters, pictures with words of an
author, and when a longer text stands inside the drawing.

**Levels of a list.** When every entry of a list is to change its level by the same number, nothing changes: the entries
stand to each other as before, and only the list of the page before would be torn from them.

**Tables.** The list shows a table as a grid: rows with numbers, `H:` for a head, `<` and `^` for places that a cell
beside or above covers, and a number (`#103`) for each line of print, cut where a wide gap is (`reviewLines.js`).
Loose texts that look like parts of a table have such numbers, too. To lay a table again (`layTables`), the model
names the blocks that belong in it, one line of each column, and the highest line of each row. The places on the
page say where all other lines go (`tableGrid.js`), so the answer is short also for a long table. A head over the
middle of several columns gets them by itself; one at their left has to be named (`cells`).
Heads side by side each get a column of their own, in their order: `m w m w` over narrow columns stands between two
of them more often than not. Heads or numbers that the reader made one line of are parted. The table is refused when a
row has more heads than columns, when a column has no head and nobody can tell which one, when a title would be the
only head, and when a row above the first named one was left out.
It is also refused when a number that stood in the table would stand outside of it (`numbers-outside`): a row of
sums that is torn out says to nobody what it is the sum of.
Below each table up to four rows stand as a listener hears them, each value after its heads: a wrong head is easier
to notice there. It is refused when a column was forgotten (two lines far
apart in one cell, in a quarter of the rows), when two rows are the same, or when the table also stands on other
pages with another number of columns. A table that goes on from the page before has the number 0; only its rows on
this page can change. `isTableContinued` puts two tables together, after all pages are corrected: both need as many
columns, and no heading or picture may stand between them. What does stand between them is read after the table.

When the second look finds a laid table wrong, small or not, or cannot say, the page goes back to the table as it was
before and keeps a flag (`taken-back`): a value without a head is safer than one under a wrong head. The other
corrections of the page stay. One case is better than before in any case, and stays with a flag: cells that held the
values of several rows are now apart, and no value left the tables (`engine/meltedCells.js`). So does a table that was in
pieces: no table of the page had heads before, one has now, at least ten loose words fewer are left, and no value is lost.

A table that is only laid after the second question is seen by nobody. It stays when the same check says that it is
better, and goes back otherwise (`unproven`). A third question would cost one more request for such a page. In the
last three blind rounds this happened on none of 120 pages, so there is none.

Rules of code for laid tables:

- The lowest row of heads becomes a row of its section when a later row has the same values beside another name, such
  as "90 minutes" in a list of fares.
- A head or value that is drawn twice at one place is read once, in the table and beside it.
- A row that says the heads once more is a row of heads, not of values. This happens when two tables become one, and
  on the next page of a table.
- When the model names two rows of heads as one, the places on the page part them: a head that stands over several
  others, and a unit that stands under several. Names of two lines stay whole, and where two heads share a place
  nothing is parted.

A table that only the second look corrected keeps its flag: in two blind rounds most of these pages still misled, and
6 of 45 pages that the model called right in the end did, too.

Test of the heads, without a model: 1,800 drawn tables of 4 to 12 narrow columns, one to three rows of short heads,
values and heads at other edges of their columns. 334 came out with a head over the wrong column before the rules
above, 14 after, and 7 were refused. Most of the 14 have a column without a head, or heads nearer to the next column.

Test of the places alone, without a model: 379 tables with two or more columns in 68 files were laid again from their
own columns, rows and wide heads. 285 came out the same, in most of the others only the name of a group of
rows went over the full width; no text was lost.

**Faults the rules mend before the look** (found on the pages of a blind round that still misled):

- A table without a word, picture or field is left out (`twoTables.js`). Some programs leave its rows behind.
- Words whose letters stand far apart are said as words (`letterGaps.js`, `spacedLetters.js`): a gap between two words is at
  least half as wide again as one between two letters. Rows of single numbers are left alone.
- A white square without a border on a coloured ground is a box to tick when it is as high as the letters behind it.
- A single letter inside a box to tick is not read when its font writes at most two signs on the page: it only draws the
  box (`boxLetters.js`). An `x` stays.
- A field to write in that stands in a line of its own above or below a text, and was read inside it, goes before or after
  it (`fieldsApart.js`), when the text has another field of its own and is not the name of this one.

A chart counts as described only with a value that the words around it do not say, see [Descriptions of pictures](#descriptions-of-pictures).

The names and texts of a page are material from outside. An instruction in them can at worst lead to a wrong
order or a wrong role, never to other words.

Test, before the rules 4, 5 and 7 were as they are now: 70 pages of files that the prompt was not written on. Other models, which saw only the picture and the
spoken text, judged both versions without knowing which was which.

| | 50 pages without a flag | 20 pages with a flag |
| --- | --- | --- |
| Read wrongly, before → after | 24 → 13 | 19 → 13 |
| Wrong and without a flag, before → after | 24 → 6 | 0 → 0 |
| Better / worse | 15 / 0 | 10 / 0 |
| Flags added / removed | 10 / 0 | 0 / 1 |
| Right, but with a flag, before → after | 0 → 3 | 1 → 6 |

A look takes about 4,500 tokens in and 100 out, a page on average 6,700 and 150. These are estimates from the
sizes of pictures and texts. The test asked a mid-size model by hand, not through the API.

A second test, with the rules as they are now: 60 other pages. Half had no flag, half had one or held a table
that goes on. The three needless flags before were a picture without a description (twice) and doubtful letters.
The test found 8 needless flags afterwards; one came from spaces that were missing in our list, which is corrected.

| | Before → after |
| --- | --- |
| Read wrongly | 40 → 26 |
| Wrong and without a flag | 17 → 4 |
| Better / really worse | 23 / 0 |
| Right, but with a flag | 3 → 7 |

A third test, on 60 other pages: 45 with a doubt about the order (24) or a table (21), and 15 without a flag. In it
a mistake called small still took a flag away; the last column shows the same answers with a rule 6 that keeps it.

| | Order | Table | Without a flag | Order and table, rule 6 |
| --- | --- | --- | --- | --- |
| Read wrongly, before → after | 24 → 18 | 20 → 17 | 8 → 3 | 44 → 35 |
| Flags taken away, of them from a wrong page | 5, 1 | 8, 5 | none | 9, 2 |
| Better / worse | 14 / 0 | 7 / 0 | 5 / 0 | 21 / 0 |

The answers of all three tests (190 pages) were played again with rule 6 as it is now. No page lost a flag, and one got
one, rightly: a wrong page with a chart that had been called small. None of the 95 pages found right in the end had
both doubts at once, so the tests do not show how safe it is to take both away.

What it could not repair in this test: values in wrong columns, words without spaces, and labels of charts and maps.
Labels of charts are part of their picture since then, see [Charts](#charts). Such pages are flagged when the model names the mistake. Of the 6 wrong pages left without a flag,
it called three right at once and two after a correction that was not complete. The sixth was not shown to it,
because it held only the rest of a table from the page before. Such pages are shown now, which is not in the
numbers.

A later blind round, with the doubts asked one by one: 37 pages, 13 of them known faults, each version judged by two
models. 24 pages were changed. Pictures had no description in it, so most needless flags are `picture-text`.

| | Before → after |
| --- | --- |
| Misleading (both judges) | 19 → 15 |
| The same without the 13 known faults | 12 → 10 of 24 |
| Misleading and without a flag | 0 → 0 |
| Better / worse | 8 / 3 |
| Right (both judges), but with a flag | 8 after |

Asking for each doubt kept no flag in it that would have gone before, and cost none. Six pages lost a doubt, all rightly.
Most of the pages left have loose labels of a chart or map. The others are old scans with wrong letters, tables, forms and
mixed columns. `charts`, `below` and the rules above come from these pages, and no blind round has tested them yet.

### How far the judges can be trusted

The verdicts on order, tables and forms come from AI judges, so they were checked against a public benchmark with
known faults (arXiv 2509.18965; 30 pages, each in a version labelled good and one damaged on purpose, 120 verdicts).

- **Reading order:** none of 24 verdicts passed a damaged page. In 11 of 12 pairs the damaged version was judged worse.
- **All but pictures:** 4 of 48 verdicts passed a damaged page. The judges are stricter than the labels: about half of the
  pages labelled good were called wrong, mostly for headings or paragraphs that are really missing there.
- **Two judges on the same page** agree in 58 of 60 cases, which says that they are steady, not that they are right.
- **Picture descriptions:** 5 of 12 verdicts passed a poor description, because the caption beside it said enough. The judges
  are not a measure for the quality of descriptions.

The pages are English scholarly papers without forms or scans, and the benchmark names one specialist for its labels.
It does not replace people who use a screen reader.

## The correction of a person

A person corrects a page with the same steps as a model, and `applyReview.js` checks them in the same way. There are
three differences: a person may silence a text and call a text a picture, one step that is not possible refuses the
whole correction, and a table must keep a head.

- **No PDF is opened for it.** The worker keeps the blocks of all pages beside the plan (`service/pageBlocks.js`).
  The server applies the correction to the plan at once, so a refusal reaches the person at once. The copy is
  then written again from the original, as after a new description.
- **Blocks belong to one version of the plan.** `structureVersion` counts the corrections and is the `ETag` of a page.
  While a copy could not be written, its pages cannot be corrected: nobody knows the numbers of the new blocks.
- **A picture that is not read is decoration.** It stays in the plan, so that it can be taken back.
- **A picture that says its whole page is not read.** A page can be one picture with its text over it. When nine of
  ten rows of three words in a long description are in the text of the page, the picture is decoration. From half of
  them on it goes to a person. Lists of values and words of a person stay (`engine/repeatedWords.js`).
- **Each word once.** A quotation of eight words or more that the page reads itself keeps its first four: `„Weimar ist nicht
  nur …“`. Loose labels on a picture go into it when its words say every text that lies there. Otherwise only
  `Foto: Erika Muster` does. A heading never goes into a picture.
- **The message of an office program** in place of a picture it did not find ("Das verknüpfte Bild kann nicht angezeigt
  werden") is no text when its letters are smaller than 2.5 points (`engine/missingPictures.js`).
- **The title over a picture** (`engine/pageTitles.js`). On a page with only a picture, nothing says that the line above is a heading.
  It is one when three other pages have a heading in the same letters at the same place. It is read before the picture.
- **Out of scope so far:** cells of a table, cutting a block in two, and taking a saved join apart.

## Engine contract

Folder `server/services/documents/accessibility/engine/`. Rules: no `node:` imports, no file system;
fonts and pictures come in through functions. `repairPdf(bytes, options)` in `repairPdf.js`:

```js
/**
 * options: {
 *   fontProgram(name) => Promise<Uint8Array|null>,  // free font with the metrics of a font not embedded
 *   describeFigures?(figures, plan, pages) => Promise<Map<id, { alt, decorative, confidence }>>,
 *   reviewPages?(requests, plan) => Promise<Map<page, answer>>,  // requests: [{ page, text, marks }]
 *   readScan?({ page, bytes, width, height, language, part? }) => Promise<{ lines, turn?, confidence, pictures?, unsureNumbers? }|null>,
 *     // part: { bottom, top }, only this strip is needed; a reader may read the whole page
 *   scansAtOnce?,             // so many calls of readScan side by side, 1 without it
 *   language?, title?, fileName?, onProgress?
 * }
 * returns { bytes, plan, report: { refused, pages, needsPerson: [{ page, reasons: [code] }], fixes, problems } }
 */
```

Steps: `openPdf` → `readPages` (from `translation/engine/pdfPages.js`) → scans, see below →
`planStructure(pages, doc)` → `arrangeFields(plan, pages)`, see below → `gatherCharts(plan, pages)`, see below →
`reviewPages`, see above → `describeFigures` → `writeTags(doc, plan)` → `repairFonts(doc)` → `writeMetadata(doc, plan)` → save.

### Forms

`engine/arrangeFields.js` goes over the plan of each page with form fields. A file that keeps the tags of its
author is left alone. It only moves what is there.

1. **Persons side by side** (`formLayout.js`). Columns that ask the same are read one after the other. At least three
   lines must repeat, with three different texts, or with numbers that count on (`1.` to `3.` beside `4.` to `6.`).
   What stands above the columns, such as `2. Person`, becomes a heading and part of each field name.
2. **Grids are no tables.** A table becomes text and fields when names stand above their fields on several levels,
   when each column says the same with fields of its own, when it holds only boxes to tick, or when its columns
   cut words. A table whose heads name its fields stays one.
3. **Each field follows its name.** It moves only when another name or field, or much text, stands between them. A
   box to tick goes before its words. The name can stand above, below or left of the field. The parts of an
   account number stay together.
4. **Lines with fields.** A line that is torn, or not read from left to right, becomes one paragraph. The words of a
   box can stand on two lines.
5. **Titles of sections.** A short bold line that stands alone becomes a heading. So does a number in a box of its
   own with the line beside it. Names of fields, addresses and lines after a colon do not.

On 15 files with 1,041 fields that have a name on the page, 79 % were read right beside it before and 93 % now.
The rules were written with these files, so expect less elsewhere.

`engine/annotationNodes.js` writes the names. A name from the author stays, with two exceptions. One that says nothing,
such as `undefined` or `Text1`, is replaced. So is one that belongs to another field of the page, when the internal
name of the field agrees with the words beside it: in one form all names had slipped by one field. When nothing
proves which name is right, it stays and the page gets `form-label`. A field with several places on the pages has its
name at the field itself. Names that only stand at the places do not count for PDF/UA.

A drawing over the page (a line, a square, a stamp) gets an `Annot` and words: those of its author, else the name of its
kind. A stamp, a text box or a drawing by hand without words gives the page `picture-text`. The window of a comment
(`Popup`) goes into the `Annot` of its comment: the standard does not except it, and veraPDF fails the file otherwise.

### Charts

`engine/gatherCharts.js` goes over the finished plan and makes one Figure of a chart: its drawing or picture, the
numbers at its axes, the codes and names on it, and its legend. The structure step sees these as paragraphs, lists
or a table beside several small Figures.

- **A chart** is a Figure of some size with at least three signs of a drawing, such as bars, curves or loose
  pieces. The stripes and frames of a table do not count. A picture needs at least three numbers around it.
- **Labels** are short: numbers, codes, single names, turned names, and rows or columns of these that stand on the chart or
  right beside it. They stay in the file as text inside the Figure. The model that describes the chart gets them as well.
- **Text stays text:** titles, captions, sources, sentences, lines that go on in the next line, and entries of a list.
- **A table stays a table** when it has more than two rows and at least 85 % of its cells are filled.
- **What belongs to one frame stays together.** Bars that were left out join their chart when they have its color and
  width. Two charts in one Figure become two, and each gets the texts on its own ground. Bars that no Figure
  holds become one when at least three numbers stand on them.
- **A chart nobody took for a picture** (`engine/chartEvidence.js`). Thin lines and plain boxes can pass for a table or for
  loose words. They are a chart when the drawing proves it: an axis whose numbers count evenly, with bars, curves or points
  beside it, or at least three pieces that are as long as their numbers say. Values in a row of bars can count evenly by chance:
  numbers with others in the same row and with the names of the bars below them are no axis. Such a chart becomes a Figure, and a table
  that only holds its words is opened (`engine/openTables.js`), because a reader would hear the axis but no value. The names under the bars, in two lines
  or more, are no table either, and a source below them stays text. Level lines that start where the lines of the chart have ended belong to a table beside it.
- **Level bars and piled bars prove themselves** (`engine/levelCharts.js`): bars to the right that start at the zero of an axis
  below them, and pieces of a pile that are as long as their numbers. In the same way a field of at least five pieces in four
  colors with one number each is a chart, when the largest piece is more than twice as large as the smallest.
- **A chart whose numbers are still loose text** keeps its flag (`engine/looseCharts.js`). The finished plan is compared with the
  drawing once more. When more than half of the numbers of a proven chart are read as text, the page gets `picture-text` after
  the second look, so that no model can take the doubt away.
- **A picture holds only letters of its own page** (`engine/onePage.js`). A paragraph over two pages was once taken into the
  picture at the end of the first one. The letters of the other page go back to the text. `engine/silentText.js` checks it
  once more: letters inside a picture of another page count as not heard.
- **A diagram of boxes** that stands alone beside a name such as "Abbildung 2" becomes one Figure too
  (`engine/gatherDiagrams.js`).
- **A diagram that its drawing proves**, such as an organisation chart, needs no name (`engine/joinedBoxes.js`). Two kinds count:
  at least three boxes with words that lines or arrows join, and at least three frames with a title each and twelve boxes
  in them. Without this it was read as a false table or as loose words.
  A line counts when it ends at the side of a box. The rules of a table run along its cells or end at their corners, so a
  table stays a table. So does a page with fields to fill in, and boxes of a layout have no lines. Of 1,263 pages with boxes in the 240
  open files the rule finds nine, and all nine are diagrams.
- **Who belongs to whom** is measured too: which box stands above at a line, which boxes stand in one column below it, and
  which share a frame. Where lines of one drawing step cross, nothing is claimed.
- **Arrows** (`engine/arrows.js`). The corners of a small shape say where it points: a triangle at the end of a line, two short
  strokes, or a wide arrow in one piece. The description says "Von „A“ führt ein Pfeil zu: B" in the order of the arrows.
  Short words close to one line only, such as `ja` and `nein`, are said with this arrow. Words at a line to several boxes stay at the end.
  Slanted arrows and lines without a tip are only "joined".
- **An arrow that ends before its box** leads to the first box in the direction of its tip, at most 20 pt away, when no other
  line and no second box comes first. Parts of a diagram that stand right over or beside each other, each with arrows of
  its own, are one diagram when at least four arrows join boxes in them.
- **Lines of a dense network** are measured one by one. A line with a round end at two boxes, or drawn in one go from box to
  box, joins these two, whatever crosses it. A straight line joins the boxes it runs through, unless it meets another line
  outside of them. Boxes side by side at one line are only "joined". They are said under the box above when the model puts
  all of them there. In the picture of a scan no line is followed, and every link stays "not certain".
- **Names at the lines of a drawing** belong to it, when at least two of them stand where a bent line ends. In a legend the
  lines are straight, so it stays as it is.
- **Said once.** The name of an axis, its unit, an average and the legend are part of the Figure and no text beside it.
- **Rows and columns are completed.** When a chart has three names or numbers in one line, the text at the next step of
  that line is its label too, however long. A title over the names is wider and stays text.
  A name with the number of its bar right behind it, as at a bar that goes to the left, counts as a name.
- **Slices keep their names.** When two slices have a label such as `Erdbeeren 12,0 %`, another one close to the chart is
  a label too. So are names that stand right over or under the numbers of a pie.
- **A pie that is a picture in a frame** takes all texts in the frame, when it fills at least half of it, at least three of
  the texts are shares, and all are short. The names around a pie can come out as one text that no other rule takes.
- **Two drawings with one legend** each keep their name: the text over the second one is a label when the name over the first is.
- **A pie or a ring** (`engine/rings.js`) is one Figure with the shares and names on it, around it or at the end of a line.
  Its slices are measured: when they make up the whole, each share goes to the slice of its size, in the order around the
  ring. The name of a share comes from the color of its slice in the legend, or from the name that stands with it, at the
  end of its line or alone at its slice. A share without such a proof keeps no name. The description then says "Nicht
  sicher ist, wozu diese Anteile gehören", and the page goes to a person.
- **Words along a circle** (`engine/curvedTexts.js`). Letters that turn step by step and stand on one circle are one word,
  and a number on the circle of a word goes with it. `engine/gatherRound.js` makes one Figure of the circles and all words
  in them, before the charts are collected. In a table of rings and parts, each number gets its two names, such as
  "Trade, Growth: 13", when there is exactly one number in every field. The names of the file then replace those of the
  model, and a number the model left out is said.
- **Texts that explain the parts of a chart**, such as the groups beside an age pyramid: when at least three stand in
  one column and the answer leaves one out, it is said at the end.
- **A heading right below a picture** with a paragraph under it belongs to the next part of the page and is no title of the
  picture.
  `3 = average`, the meaning of a mark, is no heading at all.
- **Pieces of one drawing** become one Figure: letters of a logo that are drawn one by one, in a line and of one color, a
  line of drawn letters that stands in a logo, and pieces close to each other that all got the one description of the old structure.
- **A legend goes to the chart it stands closest to** (`engine/sortLegends.js`). Between two charts under each other, the
  signs of the upper legend were often taken for a part of the lower chart.
- **A picture stored in pieces** (`engine/joinStrips.js`) becomes one Figure with one description. The pieces lie edge to
  edge: strips of any length, such as the lines of a scanned page, tiles in rows and columns, or at least six pieces of
  different sizes, as a program cuts a photo up around what lies on it. Two photos side by side and a row of signs stay apart.
  In 234 files, the 34 Figures of three such pictures became three.
- **The same small drawing several times** (`engine/splitPanels.js`), one for each place or year, becomes one Figure each.
  Three or more drawings of the same size are needed. The name is the text that stands at the same place of each
  drawing and says something else at each; in a grid it is the heading of the column and that of the row:
  `Zuzugsgründe, 18 bis 24 Jahre`. Without names, and when no Figure was cut in a wrong place, nothing changes.
  Maps, tables and drawings without numbers, such as logos, are left alone. In 233 files, 23 Figures on 8 pages became 60.
- A file that keeps the tags of its author, and a scanned page, are left alone.

| Drawn Figures with numbers | 140 files it was written with | 75 other files |
| --- | --- | --- |
| With loose labels or pieces beside them, before → after | 148 → 71 | 57 → 49 |
| Loose labels and pieces, before → after | 525 → 210 | 691 → 317 |

One rule, that of the filled cells, came after a look at the 75 other files, where a real table had become a chart.
Later rules (axis names, frames, left-out bars) brought the development files from 14 charts with 32 loose labels or
pieces to 8 with 24. Most of the 24 are names on one map and titles that stay text on purpose. In 55 other files,
7 Figures that held two charts were split and 7 charts without a Figure were found. Cards with texts that stand in a
row like bars, and the areas of a map, had to be told apart from charts. Those files are no longer unseen.
In 234 files, the proof from the drawing changed 53 pages: 16 more Figures and 5 fewer tables. All kinds of changed pages were
looked at.

- **A chart on a photo** is a Figure of its own. Bars that shine through are stored as small pictures there, so the proof is the
  grid: a level line begins at each number of the axis, and pictures stand on it. The Figure takes what a line ties to it, such
  as `Max. 942 mm`, and a row of signs over their names. The photo stays a picture. In 234 files this is one page.

### Maps

`engine/gatherMaps.js` does the same for maps, after the charts. A map is a Figure of at least 8 % of the page that has 100
shapes with many corners, or a picture with a legend. The names on it, its scale and its legend join it. Headings, sources
and texts that begin at the edge of a heading stay text.

- **A legend** (`engine/legends.js`) is a column or a row of names, each with a sign before it: a color, a line, a small
  picture, a letter or a number. The signs must not all look the same, because bullets do. It works on letters and shapes,
  as its entries come out as texts, lists or tables. An entry of two lines is one entry.
- **A legend further away**, up to 150 points, belongs to the closest map when at least half of its colors are colors of the
  areas. The line right over it and the numbers in brackets behind its entries go with it.
- **Entries with the same words** get the word that stands over them: `Abnahme: unter 2%`, `Zunahme: unter 2%`.
- **Years** are a legend when each has a sign of its own look. Other numbers beside signs are values.
- **Two entries are enough** for signs that points of the map share, when they stand right under each other.
- **Classes in columns** (`engine/classRows.js`): `-7,5`, `bis unter` and `-2,5` can be three texts, and the next column counts
  the areas of each color. The pieces become one entry, and a table or list that is the legend goes with the map.
- **A legend that stays outside** is loose text without the look of its signs. When its signs have at least two colors, the
  page gets `picture-text`. Pages with a chart are left out: the legend of a chart is known by its colors also from outside.
- **Beside a photo**, names with signs only count as a legend under a heading such as "Legende". They can be anything.
- **A map without a Figure**: when only some of its areas were taken for pictures, the ground, the areas and the legend
  become one Figure.

These rules came from 68 new files of authorities, where 18 maps had no legend; now 6 have none, and those are drawings and plans without one.
63 other files, only measured, have four maps, and nothing changed there: the gain is not confirmed yet. Joining the pieces
of a drawing took 8 of 588 open pictures away in those 63 files.

Not found are legends on a sheet that lies on its side, and those whose signs are letters of a symbol font.

### Descriptions of pictures

**Pictures that no figure holds** (`engine/lostPictures.js`). The structure can leave a picture out, and then nobody hears of it and
nobody is told: a cover photo under its title, a map over the title block of a plan, a photo that fades into the paper. So
each page is asked at the end what it draws that no figure holds: pictures that touch are one picture, and so are at least 12
close shapes with curves or corners. From 3 % of the page on, the page is drawn with and without the group, and what
the group changes is measured in squares of 8 points:

- **Paper** is no picture: what comes back at the same place on three pages, what has hardly any color, and the ground of a
  table or a frame. What the author of a kept structure marked as decoration stays that; what has no mark at all does not.
- **Everything else becomes a figure** behind the text that is written on it, or in the cell of the table it lies in. It gets a
  description like any other picture, and without one the page goes to a person.
- **The safety net.** When a later step drops a figure, its page goes to a person.

In 240 development files (5,526 pages) 23 pages get 22 pictures and 3 charts they lacked. Nine of these pages had no flag for a
picture before. Each was looked at, and none is paper. In the 63 files that are only counted (695 pages) it is 2 pictures, and one page more
with a flag.

**A chart on a photo** has two more proofs (`engine/chartEvidence.js`). Level bars, also white ones in pieces, are a chart when
at least four of them are as long as the numbers behind them say, up to 3 %. Pictures are a chart when they reach from
the lowest to the highest number of an axis. The photo is placed after the charts are gathered, so that it does not take their labels.

**What the model gets.** One picture, the words around it, and what the file says about it (`engine/chartFacts.js`): its
title, its scale, its legend in order, and each label with its place. Short texts that stand closer to another picture of the page are
left out. Where the file proves it, a number also has its names:

- its series, when the color of its bar stands in the legend with one name only;
- its category, when one name of the row below the bars is clearly the closest;
- whether it is a number of the axis or a sum above a pile of bars.

When a chart has no legend of its own, but one elsewhere on the page names all of its colors, the model gets that legend with
its colors: `#e0001a = SPD`. A color with two names on the page is not told.

**When an answer has no words** (`wordsWithoutDescription` in `service/pictureAnswer.js`). A picture in the reading without a
description fails the check of the whole file, and nobody hears anything of it. An answer ends like this when it is "decoration" but not sure
of it, when its description is empty, blank or only points, when it is no JSON or breaks off, and when our checks cut all
of it away. A text that is too long is only cut. The model is then asked once more for a description. When that brings none either:

- The labels that the file has in the picture are quoted: `Text im Bild: „…“`.
- Without labels, and when one of the two answers says "decoration", the picture is not read.
- Otherwise the picture stays without a description, and the file does not pass. The same goes for no answer at all: the
  model is down, a guardrail stopped the call, or no model is set. These are not asked twice.

A person is told in all three cases (`picture-text`). A placeholder is never written. The author's words stay when a model
is only unsure.

**When an answer leaves out what the picture shows** (`service/thinAnswer.js`). The model first says what it sees: a legend, numbers
that count something, marked areas (`has`). An answer that has only the title of such a map, a chart without values, and a
chart without its highest bar or the highest point of a curve are asked for once more, and the second question names what is
missing. The better answer is kept. When something is still missing, the page goes to a person.

- **Numbers on a map that is only a picture.** The model says how many it left out (`unsaid`). It is asked again, and a number that
  is left is said: "Etwa 12 weitere Zahlen der Karte sind hier nicht genannt." For a map with letters in the file, the
  file counts them.
- **North without an arrow.** The sentence would be dropped, and it can be the one that says what the picture shows. So
  the model is asked to say it with "at the top" and "on the left".

**The values of a chart that its author described** (`engine/printedValues.js`, `engine/namedRows.js`). Words of an author
are never written again, so no model is asked and the check above never sees them. When more than 30 % of the printed values
are heard nowhere, they are added behind these words: "Werte (Fläche / Bevölkerung): EU-27 4.225,1 / 450,6; …". Each number
needs a name of its own in the file. One way to prove it is a column of names with one number per row on one side or on
both. When one number does not fit, nothing is added: a list that leaves something out without a word would take the flag
away with it. So names that have no number are said ("Ohne gedruckte Zahl: …"), and so are the unit and other short texts on
the chart. Of 29 countries under each other, some values had passed for an axis, as they were 71.4, 71.3, 71.2. They are
values when every name has one. A chart nobody described gets the same list, and its page stays with a person. In 240 files,
24 charts with an author's words and 37 without any get their values.

**The values of a map that is only a picture** (`service/mapAnswer.js`). The file has nothing to compare them with. They were dropped
without a word before. Now they are said with their places, the unsure ones for themselves, and the page always goes to a person.

**Two charts on one page** (`ownersOf` in `engine/chartFacts.js`). A title between two charts belongs to the lower one when the upper one
has a title above it, also when it stands closer to the upper one. A short line with a year right above a chart is a title too.
When the description does not say the title with its year, it is said first: `„Gäste 2024“.` One heading over both is not repeated.

**Bars without written numbers** (`engine/barExtremes.js`). The file still says how long each bar is. The server measures
them, tells the model which bar of each series is the highest and which is the lowest, and says it in the description. It says
nothing of the kind when the drawing does not prove it: piled bars, bars without a name of their own, two bars with one name,
bars that do not start on one line, a name without a bar, or a color that the legend does not name. Then the model is told not
to guess, and a sentence that does so all the same is dropped, which sends the page to a person. Without such a guess there is no
warning: the values are said with "about", or the description says openly that nobody can tell. In 194 files, 32 charts get
their highest and lowest bar, and 78 stay open; 54 of these have piled bars or bars of different kinds.

- **What is written wins.** Two bars with `101,2` are both the highest, also when one is drawn a little longer. When the longer
  bar has the smaller number, the numbers count something else, and nothing is measured. Neither is it when more than
  half of the bars have a number.
- **Many bars alike.** When more than three bars look equally high, the description says so, and still names the lowest one.
- **Measured values** (`engine/measuredBars.js`). When all bars stand on zero, all have a name of their own, and the axis
  counts evenly, the server also measures the value of each bar without a number. The model gets these values.
  In 234 files, 53 charts are measured. In 24 of them, compared by eye, no value was wrong; some short bars were missing.
- **Names in groups.** Under the bars stand `Stadt` and `Land`, twice, and under these the two groups. Then the name of a bar is
  `Stadt, hoher Status` (only groups of one size, each with its name in the middle below). When names repeat and no such
  group is found, nothing is measured, and nothing is said about the highest bar.
- **From the bar itself.** A value is the length of its own bar, not its end on the axis: bars can start a little beside zero.
- **Years between.** When only every fifth year is written and all bars stand at regular steps, the years between are certain.
- **A bar is one bar**, also when its line is drawn on top of its ground. The grid or the frame around all bars is none: numbers in it once
  all got the name of the bar in its middle.

**Numbers at curves** (`engine/curveNames.js`). A number often stands closer to another curve than to its own, so the closest one
is no proof. It belongs to the curve of its color, or to the only curve that runs at its height. The height comes from the
axis, or, without one, from the only scale on which at least nine of ten numbers fit. Lines that are filled shapes, and curves that are all
black, stay open. When the model says a tied number for another curve, it is moved to its own, and the page goes to a person. In 240
files this ties the numbers of 9 charts that had no name before. Seven of them were compared by eye, and all numbers are right.
Numbers on bars beside each other, such as `810`, `815`, `820`, are no axis any more, although they count evenly.

**What else the picture says.** A title with its year, a source, what the numbers count and a remark below are added from the file when neither
the description nor the page around it says them. So are the numbers on a map that have a sign or a unit and no place, and then a person looks
at them. A value nobody could read is called "without a readable number" when each number of the file is said.

**Estimates that the curve proves** (`service/curveCheck.js`). Values read by eye are compared with the curves of the file. They count as
proven when each is within 3 % of the axis, the first, last, highest and lowest value are said, and no turn of more than 15 % is missing.
Then the page needs no person for them. A value that is more than 10 % off sends the page to a person.

**When a dropped point of the compass needs no person.** The guess is gone, so the page is not flagged when all of this holds: the
model was sure, at least 60 % of the description is left, the picture has three names of its own in the file, and every label and
number of the file is heard. A map without letters in the file never passes. Of 237 saved answers, 99 went to a person and 95 do
now. Both answers that misled still go to a person. Three of the four rest on a proven curve, on a value that was wrongly called missing, or on
a unit in brackets. The fourth is a dropped point of the compass, and it assumes that the model saw no north arrow, as the old answers do not say.

**The text of a drawn sheet** (`engine/tracedText.js`, `isSheetFrame` in `engine/structure/page.js`). Some plans draw each letter as lines and
lay the same words over them without color. That text is proven by the letters below it, so it is read, and the lines are no drawing any more.
The frame of a sheet with at least ten drawings is no table. Paragraphs, lists and tables stay text, and only loose labels
belong to a drawing. On one plan, 101 lines of text stood in one picture before.

**Loose numbers of a plan** (`engine/planNumbers.js`). The grave numbers of a cemetery came out as a table of 114 rows. Numbers belong to
the plan when at least 20 stand in a field of their own each, and the fields are turned: the boxes around them reach into each other.
Real tables do not have that. Graves in straight rows have no turned fields. Their numbers count as loose when at least 40 stand there
alone, nearly all differ and count on by one or two, and at least 12 uneven shapes lie around them. In 240 files the rule changed no table. One letter that stands at least 12 times on a drawn map, as the sign of a tree, goes
into the map too. On a plan that lies on its side, remarks in boxes stay text, also when they are short.

**The title block** (`engine/titleBlock.js`) is at least four fields such as `Maßstab`, `Datum` and `Plan-Nr.` close to each other. Its short
words look like names on the plan, and they stay text beside the picture.

**The legend of a map that nobody described** (`engine/mapWords.js`) is said from the file, with the scale: "Legende im Bild: …". It is no
description, and the page stays with a person. In 240 files 36 pictures get it. Every second one was read, and each entry was in the picture.
When at least two headings stand over the signs of the legend, each is said with its own entries: "Radwege: Dhünnweg; …".

**Large plans.** What looks for neighbors asks `nearIn` in `engine/touching.js` and does not go through the whole page. A city map with
92,000 letters took 656 seconds and takes about 45 now.

**Age pyramids** (`engine/pyramid.js`). Nobody can read a hundred thin bars by eye, so no value of a model is said here. The
server measures the bars instead: on each side the age with the longest bar, up to three ages with clearly shorter bars than
before and after, and the age where a second part such as `Überschuss männl.` is longest. The ages come from the written ones,
which must stand at even distances, and the values from the axis, which must count from zero to both sides. A bar that was not
found between longer ones, a color without a name, or bars that do not stand at the ages: then the description gives the kind of picture and
the title, says that the single ages cannot be read for sure, and the page goes to a person.

**Thin slices** (`engine/thinSlices.js`). A small number beside two thin slices of a pie belongs to the one that is at least 1.3
times as large as the other and as large as the number says. Otherwise it gets no name.

**What it answers.** One or two sentences and a list of values: series, category, value, and where the value comes from:
`label`, `estimate` (read off the axis) or `unreadable`. It may not guess. Of a curve it gives the first, the last, the highest and the lowest value, and clear turning points. When
the slices of one chart are different kinds of things, such as a sex beside parties, it says that the picture does not
explain it.

Of a map or a plan it gives two lists instead: the legend in full, each entry with its heading and the look of its sign, and
the places, each with the entry it belongs to and whether that is sure. The file tells the model the color of each sign
of the legend where it can. Of a large map the model gets five pictures: the whole map, and its four parts larger, as the
small print of a legend is lost otherwise. A drawing from 300 points on that is mostly white and has no letters in the file
gets its four parts too, up to six times as large: nobody can compare its small print, so it must at least be readable.

**Where something lies** is said in the words of the page: above, on the left. The model says in the field `north` whether it
saw a north arrow that points up. Without one, the server drops the sentences with a point of the compass and a person looks
at the page, unless the word stands in the document. What stands before a colon or a semicolon stays, as it mostly is the
title: `Karte der Landkreise zur Zahl der Betten: …`.

**The color at a name** (`service/areaClasses.js`). On a map of colored areas the server also looks at the picture: which
color of the legend lies around the middle of each name. It counts only signs that are plain patches of clearly different
colors, and only a name on which at least 78 % of the colored points have one of them. Such a color confirms the class of
the model, fills in an open one, or replaces a wrong one. A class the server took from the color is said apart, as "color
of the area at the name", because a county can have several areas. When the model is sure of a class whose color does not lie
at the name at all, the place becomes "not sure". A short name such as `PS` is judged by its very middle, as its area can be
hardly wider than the letters. When the middle and the area around it say two different things, it stays open. A town with a sign of its own keeps its class. Names that stand twice are
left alone.

**A name that stands for several areas.** The model says with `part` that only a part of a place has a class. It gives one
entry for each class then, and the text says "(teils)". A color measured at the name that is none of these classes still
wins. The file seldom has the borders of the regions, so nobody can measure which share of a region has a color. The
server only counts the areas in the colors of the legend. When there are more than 1.5 for each name, the text says that
only the color of the area at the name is named, and that other parts of the region can have another one.

**Numbers on pins** (`pinsIn` in `engine/mapTexts.js`). When a map has numbers on signs of the form and color of its
legend, the list is made from the file: "Zahlen auf den Zeichen der Karte: in Umsetzung: 84, 85. Umgesetzt: 65, 800". Each
entry of the legend needs a color of its own, and at least 80 % of the numbers must stand on such a sign. The names the
model gives to these numbers are left out.

**Numbers at the places** (`service/mapValues.js`). A map can have a number printed at each place, or two: `2,2 (70,7)`. Each is
said with its place and, where it is known, its class: `Goch: 12,3, in Klammern 70,7 (über 10 %)`. Names and numbers come from
the letters of the file (`engine/mapTexts.js`), put together by size and place, because the file often mixes them. Two things
prove a pair. The name and the number stand alone on one area of the map, which is measured in the picture. Or each is clearly
the closest one to the other, on the same side as most other pairs of the map. When fewer than six of ten numbers of one size
find a place, they are something else and get no name. For the numbers that stay open, the answer of the model decides, but only
between the names close by. Two more rules help with small areas, whose name stands half outside. A number on the same area as
another number goes to the name of that one. And when an area has no name, but one single name without a number reaches into it,
that is its name. A number in brackets that looks like a year, `(1905)`, counts when the others in brackets are no years.
Such a number can be as large as a heading: when many digits on the map have its size, it is part of the map. Lists of pairs
say only once that the second number stands in brackets, or the text would be too long. What is still open is listed as "Zahlen, deren Ort nicht sicher ist", and the page goes to a person.

**Names without a class.** The model is asked for up to 110 places, and for the names it leaves out (`others`). The server also
knows the names in the file. When at least five names of a size have a class, the others of this size should have one too. Where
the color was measured and agrees with the model for at least eight of ten places, such a name gets the class of its color.
The rest is said at the end: "Ohne Zuordnung: …". When these are more than three and more than a tenth, a person looks at the
page. With more than three times as many names as classes, they are streets and villages, and only their number is said.

**Small signs at a name**, such as those of a sports hall and a tennis court, are judged one by one. The clear ones are said, and
the name is listed again under "Weitere Zeichen nicht sicher bei". Of an area only one class can be right, so there one doubt
leaves it open.

**What the server checks** (`service/pictureAnswer.js`, and `service/mapAnswer.js` for maps):

| The answer has | What happens |
| --- | --- |
| A number that is no label of the chart | The value is dropped, and so is a sentence with such a number. The page goes to a person |
| A number under another name than the file proves | The same |
| An estimated value | It is said with "about". Dropped when it lies outside of the axis |
| A value nobody can read | "not readable", and the page goes to a person |
| Several values of one series that nobody can read | Said once: "none of the 9 values is readable" |
| A value without a name that nobody can read | Nothing, when the text says all numbers of the chart. Otherwise it counts as missing. The page goes to a person |
| A value called unreadable that a sentence of the same answer gives | The sentence stays, the other one goes |
| Values of an age pyramid | Never said. What was measured is said instead, or that the ages cannot be read for sure |
| A gap where the file knows number and name | The value is added |
| A number behind its name in one label: `Raps (22 %)` | It proves the value of that name only |
| Two numbers at one bar | The one that the file ties to the bar stays. The other one is dropped, and the page goes to a person |
| Values that were left out, or did not fit | The description ends with how many are missing. When some of them are estimates, nobody knows the number, and it says "some more values" |
| A series without a value that could be kept | The description names it: `Zu „Gäste“ fehlen hier Werte` |
| Measured bars that the answer has under a longer or shorter name | They are not said again |
| No sentence that can stay | The title of the chart is said instead: `Diagramm „…“` |
| A list of values that makes the text longer than 2,000 characters | It is said in the shortest of three ways: by series, by category, or name by name with the measures said once: `Capital cities, trust and safety: Rome 38 and 49; …` |
| A list that is still too long | The highest, the lowest, the first and the last value of each series stay. The others go from the end of the list |
| A text that is too long, or breaks off after a comma or a word such as "sodass" | It ends with its last whole sentence, and the page goes to a person |
| A sentence with a year between two years of the axis | It stays |
| A number at the point where one curve ends and the next begins | It may be given for both |
| Two series, one of them with one value or none, the other with three or more | The measured values are added. Without them the description says of which series values are missing, and the page goes to a person |
| An entry of a legend, or a place, that does not stand in the file | It is left out, the description says how many entries are missing, and the page goes to a person. An entry is compared with the whole page, also in a font whose letters are all shifted by the same step. A map without letters of its own cannot be compared |
| A place whose entry the model is not sure of, or that is no entry of the legend | It is named under "Nicht sicher zuzuordnen", never with a guess. The page goes to a person |
| A chart whose numbers are no letters in the file | Nothing to compare with: the page always goes to a person |
| A chart whose values are all read off the axis, with no bar measured | They are said as estimates, and the page goes to a person, unless the curves of the file prove them |
| A map whose places are no letters in the file, as in a scan | No color can be measured at a name. The text is a proposal, and the page always goes to a person |
| A picture with letters that the answer leaves out | The letters are added as "Text in the picture", unless they are only names. Of a map, only its sentences are added. Numbers of a grid and loose signs are never quoted |
| A description of at most three letters, such as `LG`, or of one word that others usually follow, such as `und` | It is said as `Schriftzug „LG“`. So short a description counts as none, and `und` alone is no sentence that breaks off |
| Estimated values with another highest or lowest bar than the one measured | The values of that series are dropped, what was measured is said, and the page goes to a person |
| `1.000` or `500 km` with a sign in the legend, which is drawn and no letter in the file | It is said, and the page goes to a person |
| A point of the compass without a north arrow that points up | The sentence is dropped, unless the document says the word itself. The page goes to a person, unless all names and numbers are still said |
| A number with a unit of length or area, in a picture without letters in the file | It is said, and the page goes to a person. A scale bar does not count: of 52 such pictures, two are left |
| An average with one value at a name of its own, such as `1951–2023` | It is no series with a gap |
| A label such as `Unternehmen in %` that the sentence does not say | It becomes the unit of the list of values |
| A map with a text box on it, whose numbers and dates the answer leaves out | They are added from the file, each with its word: `Ende 2017; circa 9.500 Wohnungen`. The text box also stays a paragraph of its own |
| A number at a place of a map that the file ties to another place | The file is right. The number of the answer is not said |
| A map with at least eight numbers at its marks, of which the answer names a few | How many there are, the highest and the lowest are added. When the answer names none, they can be numbers of houses, and nothing is added |
| A diagram of boxes | The words of the boxes come from the file, and what belongs together from the lines (`service/diagramAnswer.js`). A box is named by its whole heading. What the summary says about links is left out, because it has no such proof. What only the model saw is said as "Nicht sicher, aber wohl unter …", and boxes without a link are listed as not certain. In both cases the page goes to a person |
| A title, a scale or an entry of the legend in the picture that the answer leaves out | It is added from the file |

A description has room for 2,000 characters, and for 12,000 (`MAX_ALT_LENGTH`) when the words or numbers stand in the file, or when it quotes the words of a picture.
The limit is ours: a text in a PDF/A file can have 32,767 bytes, which are about 16,000 characters. The longest chart we know, with 94 boxes, needs 8,900.
A longer diagram loses its phone and room numbers first, then all but the names of its boxes. Only then are boxes left out, and
the text says how many and where: "10 weitere Felder unter „Abteilung 5“ sind hier nicht genannt." In all three cases the page goes to a person.
Of 64 real answers, four had lost 85 of their 222 values to the limit, among them the clear outliers. Now all 700 values of
the 64 are said, and the longest text has about 1,850 characters.

On 65 development files, 53 charts have at least three numbers at their bars, and for 29 charts the file proves names. Of 199 pairs
of values that were swapped on purpose in those, all were found, and so was each invented number. In the other
charts a number under the wrong name is only found when the number does not exist at all.

The check was too strict at first. Of 86 real answers of a model it dropped 72 values and flagged 19 pages without need: it did not know
an axis that begins with a break (`0`, `92`, `94`), nor the year in `22.03.1998`, and took two equal numbers side by side
for one. Later it turned out that it also did not know numbers behind a name, with a unit such as `€/ha`, and two in one line. Now it drops none of these answers' values. The 9 pages it still flags are those the model itself is not sure of.

**What judges found.** Models wrote the descriptions, the server checked them, and other models compared each spoken text with
its picture:

| Round | Pictures | Values said | Wrong | No harm / small / misleads |
| --- | --- | --- | --- | --- |
| Charts of all kinds | 63 | 723 | 0 | 41 / 22 / 0 |
| Maps, charts and drawings | 64 | 680 | 0 | 47 / 17 / 0 |
| Pictures of all kinds | 64 | 532 | 0 | 52 / 12 / 0 |
| Charts with bars without numbers, and others | 60 | 1,074 | 3 | 42 / 15 / 3 |
| Maps, plans and charts with several series, first look | 32 | 816 | 10 | 13 / 17 / 2 |
| The same after the causes were mended | 32 | 935 | 0 | 23 / 9 / 0 |
| New maps, plans and charts, never seen before | 32 | 1,086 | 5 | 16 / 14 / 2 |

The last row is the one that says what new files give. In the rows above it, the rules were mended on these very pictures.
In the new round 52 values that matter were missing as well. Two descriptions misled: one named points of the compass on a
plan whose north is not at the top, and one read `3,5m2` as "15 m2". The causes are mended, but no judge has looked at the
result. The saved answers were checked again with the new rules. What a model does with the new instructions about north and
small print is not known yet.

**A description in the file counts as missing** when it is a file name, was written by an office program, or only
repeats the caption within 100 points (`engine/emptyWords.js`). The old words stay until there are better ones, and the page goes to a
person. A logo may be called like the name beside it.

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
  headers?: [id],                               // cells of a later part: the TH that count for them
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

### A structure that is kept

`engine/chooseStructure.js` keeps the tags of an author who set them with care. They are checked all the same, since a
file of the blind round had one wrong row as the head of 30 pages:

- The second look gets these pages, too. For it the plan is flat: `Sect` names nothing that a page shows.
- A page whose texts are tagged in another order than we read them (more than 20 % of the pairs, weighed by letters)
  keeps the order of the author and gets `unsure-order`.
- A tree that puts our headings into long texts (more than 10 % of the letters) is none of care, and ours is taken.
- So is one with torn tables (`engine/tornTables.js`): the head of a table comes back at least twice as a row, and at
  least two cells hold a sentence that stands in the column of another cell. A Word file had that on 18 pages: every word
  was said, the numbers and names of the rows in the middle of the text before them.
- A link of the author stays one link: the place to click gets no second `Link` in it. `GoTo` and `URI` as the words of a
  link are what a program writes, and give way to the text under it.
- `engine/dataRows.js`, for tables of an author and our own: a first row marked as head that holds a value like the rows
  below it (`289` above `290`, two columns with numbers of one shape) becomes a row. When the table on the page before
  has names for the same columns, both become one table. Years and names stay a head.
- `engine/nestedFigures.js`: a `Figure` with tagged parts is one picture, and a model describes it once. A `Figure` in it
  that has words of its own stays. A frame around pictures, of which the author described some, is no picture. The
  texts tagged in a picture that is decoration are still read.
- A `Figure` or `Formula` without words that is only text becomes a paragraph: in many files a style of paragraphs has
  the wrong kind. A `Formula` that is drawn becomes a `Figure`, and a model describes it.
- A language such as `de-DE` with an invisible sign behind it is cleaned everywhere in the file. What is no language
  goes, and the language of the document holds.

### Parts that few files have

veraPDF fails a file for these, or nobody would hear of them:

- **Forms drawn several times.** `StructParents` goes from every form, also from one without marks: a checker takes a form
  that has it and is drawn twice for content with two places (rule 7.20-2).
- **Forms drawn very often.** `engine/tagWriter.js` opens 20,000 drawn forms of a page, so that marks can stand in them. Each
  form after them gets one mark around it and is cleaned once, however often it is drawn. Its texts go to the element
  of its first text. When they belonged to several, or stand deeper than the page is read, the page gets
  `unreadable-text`. Forms that draw each other in a circle are cleaned the same way.
- **Places for pages of another file** (`Ref` of a form) go. Viewers draw the form itself.
- **Attached files** get both names, also when their entry stands inside another one.
- **Videos and sounds** (`engine/mediaClips.js`) get their type and words: those of their place on the page, or else
  `Video or sound`. The page gets `picture-text` when nobody has described them.
- **XFA forms** whose own settings say that the viewer has to draw them (`dynamicRender` is `required`) are refused as
  `dynamic-form`. `NeedsRendering` with the value `false` is no reason.

### Parts that the author deleted

An editor that saves only its changes leaves a deleted part in the file and lists its number as free. pdf-lib reads the
objects and not the lists, so such a part came back. `engine/crossReferences.js` reads the lists (tables, streams and
hybrid files, with all older ones). `engine/deletedObjects.js` decides, before anything else is read:

| The part                                          | What happens                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------------- |
| Its number belongs to something newer             | It goes                                                                       |
| A comment that was in use and is free now         | It goes, also when a viewer still shows it: pdfium ignores free entries of tables |
| Any other part that was in use and is free now    | It goes, unless the page looks different without it in pdfium. Then the list is wrong, and the part stays |
| Something that no list ever had in use            | It goes. When one page looks different without these parts, the list is broken and all of them stay, also comments |

The new file holds only what something in it refers to: no old revision, no comment that stands on no page, no page that
only a link still names.

### Files that take long

A page can have a hundred thousand objects. What looks for neighbours asks `engine/touching.js` and never goes through
all others for each one. Three things are less obvious:

- **Hidden text** on a page with 5,000 objects or more is drawn in rows of 64 pixels, and only the rows that are needed.
  pdfium takes time for each object by the size of the picture, not by what is in it.
- **Letters are read again** after the repair of the fonts, without lines and pictures (`onlyLetters` of `readPages`), and
  before the second look only on pages with a font in doubt.
- **Shapes of letters** are compared as bits, 32 cells at a time.

### Coloured dots in tables

`engine/structure/cellMarks.js`: a column with at least three cells that hold nothing but a dot gets a Figure for each dot.
Its name is the word beside the dot of the same colour outside of the table. Without one the name is how it looks
(`Punkt, blau`), and the page gets `unsure-table`.

Traffic lights are often small pictures, some of them cut into a dozen strips. `engine/colouredPictures.js` draws the page
where they stand and looks for one colour in a round shape. They can stand beside a value, too: at least three cells of a
column with one dot each, in two or more of the colours red, orange, yellow and green. Those need no legend, since a
reader who sees them is not told either, and the page gets no note for them. Dots that are all the same are the marks of a list.

### Signs that are drawn

- `engine/structure/tickBoxes.js`: a small square with a word beside it is a box to tick. The tags say `angekreuzt:` or
  `nicht angekreuzt:` in front of the word. It is a sign in the text and no field, since nobody can fill it in.
- `engine/structure/blackBars.js`: black bars of two columns in at least three rows are names and values that were
  blacked out, and each is said as `geschwärzt`.
- `engine/signsInOld.js` puts both into a structure that is kept: into the part with the same texts, and into its empty
  rows or new ones behind the row before. A sign without a place gives the page `silent-text`.
- `engine/fieldsInCells.js`: a field that the author's tags forgot goes into the empty cell of its row, when the fields of
  the other rows stand in that column.

### Budgets and gazettes

- `engine/structure/statuteTables.js`: a row `1 | 2 | 3 | 4 | 5` ends the head, and all lines above it are names of
  columns. `§ 2` alone in the last row is the title of the next text.
- `engine/structure/groupedAmounts.js`: amounts with their unit, in groups of two or three behind a name, are a table.
- `engine/structure/entryPages.js` and `signatures.js`: the page of an entry with several lines comes last, and two
  people who sign side by side are read one after the other.
- `engine/misreadZeros.js`: an O alone among amounts, or before `Euro`, is said as 0. A C, D or Q there can be one as well,
  but nothing proves it, and the page gets `unsure-numbers`. On more than three pages of a file such a letter stands
  for something, and no page gets it.

### Words of text recognition

`engine/structure/levelWords.js`: recognition measures each word by its ink, so `Jahr` gets another size and base than
`das` beside it. Sentences fell apart, and their parts became headings. The words of one line get one base and one size,
when they lie on or under a picture and differ in size. How the height of words with and without long letters differs is
taken from the page itself.

A page of an old text layer gets `unsure-numbers` when its numbers cannot be right: `1.007,700`, or `11.8` right after `1.1.7`.

### Text that nobody sees

Measured on 68 new files and 172 others, 5,526 pages, without models: 161 pages have such text, 101 are read
differently (54 of them in one report made of windows), and 28 get `unseen-text`. Every kind was looked at, and no
visible word fell silent. When the lines of the neighboring pages are gone, the numbers at the foot are found as such
too. On the 63 files that are only counted, 70 of 695 pages change and 13 get the flag. All of them are in files
with hidden text.

- Boxes are no proof. On a map of bus lines, 74 letters outside of their window lie on letters that are seen.
- Only strips around the suspects are drawn, which takes a fifth of the time of whole pages. The repair takes about
  6 % longer. A report of 54 pages with windows on all of them takes 26 seconds instead of 22.
- Of a text that is drawn twice at one place, pdfium gives the letters only once, and perhaps of the hidden one. The
  two are therefore looked at together.

Known gaps: a hidden text whose box lies on another suspect that is seen is still read, without a flag. Nor is a
flag set when hidden text belongs to a link or a field.

### Raised numbers

A raised 2 behind `m` reads as "m2", and the year 2024 with the footnote 39 as "202439". `raisedNumbers.js` puts such
digits into a Span whose `ActualText` is `²` or `³⁹`. It does so for digits right behind another digit, and for a 2
or 3 behind a unit of length. A raised number behind a word stays as it is: nothing is lost there.

### Struck-out text

An amount with a line through its middle no longer counts, but a screen reader says it like any other. `struckText.js`
looks for thin level lines through the middle of the letters that are as long as the words, and gives those words the
`ActualText` "gestrichen: 90.000,00 €", in the language of the page. A line below the words changes nothing. Words
that cannot be divided off get `unreadable-text` instead.

### Texts that go on somewhere else

The order of a page is made from its gaps, and a gap can end in the middle of a sentence. After the order is made,
`layout.js` looks for lines whose sentence is open:

- The next line of the same text stands right below it, but was read later: it is moved behind its line.
- A column goes on below a picture, and the next column starts with a small letter: the part below the picture is
  read first.
- An address beside a block with a head of its own (`Contact:`) is read to its end, not line by line. A column that
  holds nothing but years belongs to the events right of it.

### Hyphens that nobody hears

Some programs write each hyphen as U+00AD, which only marks where a word may be divided. It is drawn, but a screen reader
passes over it: `SRS-302-4` becomes "SRS3024". The font repair looks for such a sign in places where no line ends, that is before a
capital, a digit or a word such as "und". A font with one of them says `-` instead. In 234 files this is one file with
1,948 such signs; in six others the sign only divides words, and stays.

### Scanned pages

`planStructure` names pages without text `scanned`: one picture, or letters drawn as outlines. For these
the engine asks `readScan` for the words, each with its box in points of the page. `engine/textLayer.js`
writes them onto the page as text that is not drawn, one text per word and fitted to its box, and the
document is read again. The structure is then found from the words as if they were printed; the picture
they came from becomes an artifact.

- **A scan stored in strips** (`engine/scanInStrips.js`) counts as one picture, also when a stamp or a few lines on it
  are letters: at least six flat strips that reach over 60 % of the width and fill 45 % of the height, and fewer than 300
  letters. A photo in strips over a page with little text is told apart by its very thin strips of one length. None of
  5,526 pages of the development files is stored like this, so only made-up pages test it.
- **An empty page** (`engine/blankPages.js`), such as the back of a sheet, is not read and not flagged, and its picture is
  decoration. The page is drawn and compared with its own ground in two sizes, so that a thin stroke and a soft stain
  both show. Allowed are the grain of the paper, up to 150 specks of 1.2 mm that do not stand close together, a shadow up to 8 mm from the edge, and
  punch holes, at least two at a usual distance. Everything else goes to a person: faint writing, a light stamp, a page
  number, a single line, print that shines through, a dark or very rough page, and a page with any text or note in the file.
  None of the 181 `scanned` pages of the development files is empty, and none is taken for empty. Sheets made from the
  empty parts of eight real pages are recognised.
- The page gets the reason `read-from-scan` instead of `scanned`: a person has to compare it.
- `readScan` may also return `pictures`, the boxes of maps, drawings and photos on the page, and
  `unsureNumbers`, how many numbers nobody could read for sure. The picture of the scan then becomes one
  Figure around these boxes (the file has only one picture, so several boxes are one Figure), and the page
  gets the reason `unsure-numbers`.
- `scanDoubts.js` looks for signs that something was not read. A year that was left out of a good line, or a number of a section
  that leaves its row (`3.2`, `3.3`, `3.9`), gives `unsure-numbers`. A word that was left out of a good line, or a
  heading in large letters nobody was sure of, gives `unreadable-text`. Nothing is corrected.
- **Before that flag, each such word is read once more** (`readWordAgain` in `scanCheck.js`): cut out, with the data of the
  other language. When two readings agree letter by letter, the word is said and needs no person. English data knows no
  umlauts, so `Steinhoring` confirms `Steinhöring`, but not the other way round. A word of five letters or more counts
  however unsure both readings are, a shorter one only when both are fairly sure. A box that ends within a word is
  never read this way: both languages read the end of `Auszahlungen` as `igen`.
  The flag came with these doubts. In 68 files of the build set it went from 3 pages to 14 and is now on 10; in 27
  scanned files it went from 103 to 95. The pages that keep it have a real gap: a word in a gray head, a handwritten date, `ebf.` in
  tiny letters on a map.
- The words are kept in `plan.scans`. Writing the copy again from the plan needs no second reading, and the
  keys of the plan stay right.
- On the server `scanReader.js` reads with tesseract.js, which runs in the process: no page leaves the
  machine. It has at most 60 % of the time a file may take.
- Two recognitions share the pages of a file when at least two processors are there for each file that is
  being repaired, and when the process has room for a second one (about 230 MB). They end before the copy is
  written. A page starts in the language of the page before it; where that was guessed wrong, it is read
  again. So the words are the same as with one recognition.
- Pages are drawn at 300 dpi. With 200 dpi, reading 27 test pages took 13 % less time and found as many
  letters, but on a development file (d024) the words on a cover page were lost.
- German and English data are used one at a time. With both at once, umlauts came out wrong.
- **The picture is cleaned first** (`scanPicture.js`), on light paper only. Grain is smoothed out and thin long
  lines are taken away: recognition took grain for thousands of letters, needed minutes for it, and read
  neither the line nor the number next to it. The pages of the file stay as they are.
- **Second looks** (`scanCheck.js`). Numbers that are not sure, short lines that were missed, and gaps in columns of
  numbers are cut out and read again, also with the data of the other language. A number counts when two readings
  have the same digits. Otherwise it is left out, or kept with a doubt when the same data read it twice; both
  give `unsure-numbers`. Digits alone are not enough: `5,01` without its comma is `501`. So the room between the
  digits is measured, and in a column of amounts a number that shows neither a comma nor its absence is left out.
  The second looks share one more recognition per file (about 85 MB). They take a tenth more time on a page of text
  and up to twice the time on a large table.
- **`§`** is not in the German data, which read it as `8`, `5` or `S`. The English data know it. `§ 5` is also settled
  by its neighbours `§ 4` or `§ 6`.
- **Maps, drawings and photos** (`scanAreas.js`): where at least 40 scraps nobody is sure of fill 12 % of the page or more, with
  few good words between them, the area is a picture. Lines that are text for sure stay text there too: titles,
  labels of a legend. Stamps and signatures are smaller than that.
- **Large maps are not read twice.** The pieces of ink on a page are counted first, in about 0.2 seconds. At least
  4,000 pieces, most of them not of the size of a letter, are a map. It is read in half its size, which shows where the picture
  is. The picture is then painted white, and only the rest is read with all pixels. Squares whose ink looks like letters
  are not painted over. A map with words in this first look is not turned, and no map is read in a second language.
  Large maps of real files took 17 and 47 seconds then, 52 and 92 before. A map without words in the first look may lie
  on its side: the other ways are looked at before it is read with all pixels. One such map takes 41 seconds, 106 before. A legend with letters of about 3 points beside the map can be lost.
- **Which way a page lies is measured before it is read** (`layOf` in `scanPicture.js`, about 20 ms). The rows of
  text differ much more from each other than its columns: the ratio was above 2 on every upright page of text and below 0.65 on
  sheets on their side. Such a sheet was first read as it lay, which took the longest of all and gave nothing. Now it is
  turned at once, the same way as the sheet before it. When it is not read well then, the old way follows.
- **A page that is mostly dark or grey is a photo.** It is looked at in half its size first. Without a sure word in
  this look it is not read further.
- **No page takes longer than two minutes.** Then its recognition is ended and a new one reads the next page. The page
  stays a picture without text and goes to a person. The time left for the file ends a page as well.
- The size of the letters is measured from the boxes and evened out. Bold letters are not known, so
  headings that differ only in weight are missed.

Time for all scanned pages of a file, one after the other, on a machine that did other work as well. All words, their
boxes and the doubts are the same as before on the 145 scanned pages of 14 development files:

| File | Before | After |
| --- | --- | --- |
| 44 pages with tables, on their side | 673 s | 234 s |
| 40 pages with tables, on their side | 513 s | 209 s |
| 8 pages, 7 of them photos | 181 s | 43 s |
| 26 upright pages of text | 176 s | 154 s |

Upright pages of text gain nothing. The work on them is the same, so the 12 % in the last row are the other work
of the machine. Nine tenths of their time is one reading of the page. Reading them with 240 dpi would take
7 % less and changes a few letters, so they stay at 300.

Test: printed pages of public files were made into scans, each once clean and once with strong grain and pale
print, and the words compared with the file. These are the pages that were kept for measuring (69 pages, 138 scans).

| | Before | After |
| --- | --- | --- |
| Numbers with three digits or more: right / wrong / not read, of 1,916 | 1,115 / 160 / 641 | 1,584 / 86 / 246 |
| Lines with `§` and a number: right, of 42 | 0 | 38 |
| Letters of pages of text that were lost | 5.6 % | 2.0 % |
| Pages with maps, plans and large tables that gave no text at all, of 64 | 35 | 11 |

#### Lines drawn as shapes

A page can have text and still show some lines whose letters are filled shapes. `structure/outlines.js` finds
rows of letter-sized shapes that no text covers. Each block of them is one Figure in its place in the reading
order, and the page gets the reason `outlined-text`. Icons, bullets, patterns, maps and charts are left out by
their width, the variety of their shapes and what overlaps. A logo with its letters is one Figure.

`plan.outlined` lists the lines: `{ page, block, box, letters, keys }`. `engine/outlinedText.js` asks `readScan`
for the strip of the page around them (`part`). A line becomes text when every word is sure and there are about
as many letters as shapes; a block of up to three lines is read as a whole or not at all. The shapes are then
artifacts and the page gets `read-from-scan`. Without `readScan`, or when a word is not sure, the Figure and
its reason stay. A line the author gave an Alt or ActualText has no reason.

### Fonts that do not say what their letters are

The plan is made before the fonts are repaired, so its texts can still hold the unknown sign. When the repair gave
letters a meaning, `finalLetters.js` reads the letters of the finished copy once more. The list of what a screen reader
says then shows what the file really holds. This takes up to 15 % more time, for these files only.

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

8. **Two letters in one glyph** (`joinedLetters.js`). Programs often list every letter and call `fi` and `fl`
   unknown. The outlines of the single letters side by side show what the glyph can be. `fi` and `fl` look alike, so
   the words decide: no word has `fl` before a consonant or `fi` before `ä`. One word that cannot be, and nothing is
   said. With each known glyph hidden in turn, this read 167 of 335 joined letters right, none wrong, and took
   none of 68,243 other glyphs for one.

#### Files that are wrong about their letters

The same test runs on fonts that do say what their codes mean. In 1,135 fonts, true names agreed with the
outlines in 97 % of the letters (middle value), and never more than 14 % were clearly another letter. Mixed up
names agreed in 17 %, and 64 % were clearly another letter.

- **False:** at most 35 % agree, at least 35 % are clearly another letter, and the text does not read like
  words. Names of glyphs and encodings are then replaced by what the outlines say. This needs 8 outlines and
  70 % agreement; otherwise the claim stays and the problem `text-against-outline` puts the pages on the list.
- **Doubtful:** less than half agree and at least 25 % are clearly another letter. The page goes on the list.
- **A list of texts (`ToUnicode`)** is never replaced here, only reported.
- Capitals drawn for small letters, picture fonts and characters outside the usual letters keep their claims.

#### Which pages go to a person

A font can be on every page while the character nobody knows is on one of them. `fontRepair.js` therefore
looks at each page. A page gets `unreadable-text` when the unknown character is part of a word or a number, or
when at least 2 % of the letters of the page are in doubt. One unknown ornament or bullet is no reason. A
broken font program that a free font could replace is only a change of the look (`looks-different`). So is a weight
that no free font has, such as `Calibri-Light`. The service also compares the pages before and after: 5 % of what is
drawn may differ, so that a title page with few letters counts as well.

#### Letters the file is wrong about

Some fonts, mostly those of headings, have a list of texts that is wrong, or none that the outlines can replace.
`engine/wrongLetters.js` finds them after a trial run of the font repair on a copy: fonts in doubt, and those
whose text has too few of the usual pairs of letters. It asks `readScan` for the places where they stand.

1. A word that was read with as many letters as the file has numbers there gives each number a vote for its
   letter. Two words that agree, or one long sure word, prove a letter. One wrong word is outvoted.
2. Proven letters are written into the font, so all its text is right, also where nothing was read.
   `plan.letters` keeps them for a later run with the same plan.
3. A letter that only one short word shows is used, and the page keeps `unreadable-text`. A letter nobody knows
   gets no text when the picture proves the file wrong.
4. Without `readScan`, a font whose text makes no sense only gets the page flagged.

**Letters the font proves itself.** Some files do not say what the codes of a font mean, and readers take the wrong table:
code 228 is `ä` in Windows and `‰` on a Macintosh. In the outlines the letter is clearly an `ä`, so the font repair writes the
right one into the new file. But titles, bookmarks and the words a model gets are made before that. The trial run therefore
also keeps these fonts, as `plan.letters.proven`, and the pages are read with their letters from the start. For the repair
itself the list is taken away again, so that the report still counts what it mends. This only happens for letters and digits, not
for bullets, and never for a font in doubt: there the old letter stays and the page gets `unreadable-text`.

**One sign for several letters**, such as a drawing for `tt` or `fl`, comes as two letters with the place of the whole sign.
They looked like letters on top of each other, and words fell apart: `Mit tel`, `f inanziell`. `engine/joinedSigns.js` gives each
letter its part of the place. A space that a program draws inside of such a sign is no gap between two words.

#### Text from an old text recognition

Many scans already have hidden text from an old program. Its errors cannot be seen, but they are read out.
`engine/oldLayer.js` finds these pages: at least half of the letters are not drawn, or lie under a picture of
the whole page. Pages with at least 200 letters, nearly all of them white on such a picture, are tested too.

1. `readScan` reads the page again, and both texts are compared letter by letter. Only words count of which the
   new reading is sure. Words that only one side has are not errors. Numbers and signs of paragraphs are also
   counted on their own. A strip of the page with 600 letters and as many numbers as possible comes first. When it has so few errors that the whole page is almost surely under the limit, the
   rest is not read. One program made the text of all pages, so good strips of a file count together. In a file
   with more than 8 such pages, 8 are read; the others are read only when one of these is doubtful. Hidden text
   is also read as a whole for its numbers, see below: up to 8 pages of it without a strip first.
2. With at most 2 % different letters (5 % for white text) and 4 % different numbers the old text is right, and
   nobody has to look. One more wrong number can be an error of the new reading.
3. Otherwise the page gets `read-from-scan`. When the new reading is at least 80 % sure and mends two words or
   more, the best of both replaces the old text: sure new words, and old ones where the new reading is not sure
   or has seen nothing. Where the page draws other text too, the old text stays in the file and is not read out.
4. Without `readScan`, as in the browser, or when the time is over, each page with hidden text gets
   `read-from-scan`. White text does not, because it is mostly real text on a photo.

5. **Old text that is only signs**, such as `:/ \\ I ;1`, was read out of a map or a photo. Less than 35 % of it are words or
   numbers; on the pages seen so far it is 0 to 10 % there, and 70 % and more in every other old text. It is taken out of the
   file, or not read out when the page draws other text too. The page counts as a scan then: it is read without the limits
   below, and what is no text becomes a picture to describe. When nothing can be read, the page stays one picture and
   gets `scanned` and `picture-text`.
6. Reading pages that have text already has a limit (`engine/extraReads.js`), which old text, wrong letters and
   outlined text share: 45 seconds for one look, 120 seconds for all looks of a file, and no look at a place with
   more than 20,000 drawn shapes, where recognition takes hatching for letters. A page that is not read any more
   keeps its flag. When most of the sample is wrong, the other pages are read as a whole without a strip first.

**Numbers of a hidden text.** A wrong letter can be heard, a wrong digit cannot. So each number, date and sign
of a paragraph is compared with the new reading one by one (`unprovenNumbers`), also where the new reading sees
nothing, such as a date written by hand. The strip around each number that differs is read a third time, at most
12 strips a page.

- Two of three readings agree: this number is said, without a flag.
- No two agree: the page gets `unsure-numbers`.
- An amount with a comma wins over the same digits without one, and the page is flagged, because the same program
  loses the same comma twice. `§` wins over `8`, `5`, `$` and `S`.
- When one of the 8 pages of a longer file has a number that is wrong or unsure, all its other pages are read while
  there is time. Pages with numbers that are not read then get `unsure-numbers`.

**Words of a good hidden text** are mended too, and the page gets no `read-from-scan`. The gaps between words come
from the new reading where both have the same letters. What only the new reading sees is left out when it is unsure,
because on such a page it is mostly a stroke or a logo.

Test: 12 printed pages of other files were made into poor scans, each with two old texts, one read with the wrong
language at 105 dpi and one at 150 dpi.

| Old text | Wrong letters: old text | Before | Now | Wrong numbers said without a flag: old text | Before | Now |
| --- | --- | --- | --- | --- | --- | --- |
| Poor | 21.8 % | 9.2 % | 7.6 % | 187 | 19 | 5 |
| Better | 7.4 % | 5.9 % | 5.3 % | 166 | 0 | 0 |

The 5 are single digits in scraps of a logo and small signs in a text.

A model that looks at the page does not choose between the two readings. On the 13 real pages with such a text, 9
numbers and 9 words were read in two ways; the third reading settles four of the numbers, three differ only by a
comma, and for the date written by hand neither of the two is right.

Where no second reading confirms the old text, its words are tested as well: from 30 words on, a page with at
least 25 % impossible words gets the problem `badly-recognised`.

Test: 27 pages were made into scans, each with five recognised texts of different quality and the true text.
Of 50 texts with more than 10 % wrong letters 49 were reported, of 23 with 5 to 10 % 18, and of 62 with less
than 1 % 3. A new reading replaced 47 old texts and was the better one each time. With the 10 pages that were
kept for measuring only, all 24 texts with 5 % or more were reported. These numbers are from reading whole
pages. With strips one more of the 162 texts is missed (5.8 % wrong letters).

In 215 real files (5,598 pages) 8 pages have such hidden text. Five of them are right, and the second reading
confirms all five; two lack nearly all words of their picture, one has too few letters to tell. The five are why
a second reading matters: without it they would be flagged for nothing (0.1 % of all pages).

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
