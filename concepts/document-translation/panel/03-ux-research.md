> **Status:** panel input. Where this and the concept README differ, the README wins.

# Panel 03: UX research for document translation

No interviews were possible. This report uses the code, the docs and published studies. **[Checked]** = read in the code or at the source. **[Search]** = seen in a search summary only, not on the page itself. **[Assumption]** = my judgement; section 10 says how to test it.

## 1. Main findings

1. **Side by side is the second step of a review, not the first.** People first ask "what do I have to look at?". Open the review on a list of what needs attention and an overview of all slides.
2. **Pictures show layout, not meaning.** Someone who cannot read the target language can judge whether text fits, but not whether it is right. The screen must never let a clean picture look like a correct translation.
3. **For PowerPoint, the renderer decides whether there is a visual review at all.** The brief calls the visual review the most important part and the renderer optional. Both cannot be true. Without it, users get text and a calculated estimate.
4. **Too many findings are as bad as none.** Most slides will get slightly smaller text. If each one is a warning, people stop reading them.
5. **A translation is left and returned to.** The existing OCR page is the wrong model for this.

## 2. The brief's starting position, attacked

| Brief | Problem for the user | Change |
| --- | --- | --- |
| "Reviews side by side" is the review | Two pictures of 40 slides are 40 "spot the difference" tasks | Overview plus findings first; side by side opens for one slide |
| Renderer optional (4b) | Most fresh installations have none, so the headline feature is missing there | Make it the documented setup for PowerPoint; the admin sees "Page pictures: not set up"; the user sees a text review that says it has no pictures |
| "Shrink within limits" | Titles with three sizes look careless; a presenter sees that before a wrong word | Shrink the same kind of text by the same amount where possible; list it as "changed", not as an error |
| Findings per slide | Mixes "text missing" with "font 2 pt smaller" | Three levels (section 5), counted separately |
| Vision model reports overlap (4c) | "AI checked" reads as "translation is correct" | Label by what it saw: "Layout compared by {model}". Never "checked" alone |
| "Repair failed segments" | Nothing said about what happens when repair fails | Keep the original text there, finish the file, make it the top finding |
| "Edits a segment, re-renders" | No answer for repeated text, undo, a stale picture or a stale download | Section 8 |
| Glossary per job | An empty glossary form before the first result is a barrier | Collapse it; offer it after an edit ("Use this word everywhere") |
| Preview flag, own screen | Users will still drop files into a chat | Point there from the _Translator_ app if both are enabled |
| Formality is not mentioned | _du_ or _Sie_ is visible on slide 1 of every German deck | A choice next to the language: "Keep / Formal / Informal"; use it for the whole file |

## 3. The people

All four are **[Assumption]** profiles, written from the use the owner describes.

**Occasional user.** Gets a file by mail in a language they read poorly, or must send one. Twice a year. Wants no options. Fear: "Did I break something? Who sees this?" Success: usable file at the first try.

**Marketing or sales with a deck.** 20 to 60 slides, brand template, presenting tomorrow. Reads both languages, often. Fear: standing in front of a customer with text running out of a box. Will fix the last details in PowerPoint, not in iHub. Success: less time than fixing by hand.

**Legal or HR.** Word or PDF: contract, policy, works agreement. Reads both or has a colleague who does. Fear: a missing "not", a changed amount or date, a paragraph that vanished. Layout is secondary, but clause numbers and references are not. Needs to find the matching clause. Asks where the file goes.

**Someone who does not read the target language.** Must deliver a Polish or Japanese version. Cannot judge it and may not say so. Highest risk of harm, because every fluent text looks right. Success: knows what was checked, what was not, and what to ask a colleague to read.

A fifth person never sees iHub: **the recipient**, who does not know that a machine translated the file.

## 4. The journey: questions and fears

| Step | What they ask | What they fear | What the screen does |
| --- | --- | --- | --- |
| Find it | "Is this the Translator?" | Wrong tool | Name by the job: _Translate a document_ / _Dokument übersetzen_ |
| Upload | "Which files? How large?" | Confidential text leaves the company | Types and limits **before** upload; one line: which model, kept until when, who can see it |
| After upload | "Did it understand my file?" | Waiting for nothing | Read the file at once: "32 slides, 2 hidden, notes on 14, 5 pictures that may contain text. Language: English" |
| Options | "What must I choose?" | Choosing wrong | Only target language is required. Tone, notes, terms are optional with stated defaults |
| Start | "How long? Can I close this?" | Losing the work | "You can leave this page. We tell you when it is ready." Only say it where it is true |
| Wait | "Is it stuck?" | No sign of life | "Slide 14 of 32", then the step in words: translating, checking, making pictures |
| Return | "Where is it?" | It is gone | A list on the app's page; a link that opens this job |
| Review | "What do I need to look at?" | Checking everything, or missing the one error | Findings first, then the overview |
| Edit | "Will this break the slide?" | Losing the change | Save, undo, "picture is being updated" |
| Download | "Is this the final version?" | Sending the wrong file | Name with the language (`Q3-plan_de.pptx`); what is still open, in one line |

Three rules follow:

- **Read before you ask.** The file summary answers "did it understand me" and catches wrong files early (scanned PDF, password, wrong language). It must cost no model call.
- **Say what stays untranslated before the start.** Text in pictures and embedded files are found while reading. Afterwards it feels like a defect; before, it is information.
- **Hidden slides and notes are a privacy matter too.** Notes often hold internal remarks. Translate them by default, but show "Notes: 14 slides", because people forget they are in there.

## 5. How someone really reviews a translated deck

### What they do

The order below is an **[Assumption]**. A vendor checklist supports the start of it: scan the slide sorter first for overflow, broken layout and slides that still look untranslated, then do number-heavy slides, then play the slide show once ([OpenL][openl], **[Checked]**; a vendor, not a study).

1. **Slide 1.** Title right? Looks like our template? If not, trust is lost here.
2. **Fast scan of all slides, small.** Looking for "something is off": overlap, tiny text, a slide still in the old language. Seconds per slide.
3. **Slides they know or own**: agenda, the key number, the last slide.
4. **Dense slides**: tables, charts, diagrams with short labels.
5. **One or two paragraphs read properly.** If good, the rest counts as good.
6. **Download, then a last look in PowerPoint.** The real final check happens there.

**How many slides?** I found no study that counts this. My guess: all slides as thumbnails, 3 to 6 of 30 opened large, 1 or 2 compared word by word. **[Assumption]** Plan for that, not for a full review.

Short labels are where layout breaks. W3C quotes IBM figures for text translated from English: up to 10 characters can need 200 to 300 % of the space, over 70 characters about 130 %; German compounds may not wrap ([W3C][w3c], **[Checked]**). So buttons, table heads and diagram labels deserve the fit check most.

### Judging a language you cannot read

People fall back on substitutes: names, numbers, length, number of bullets, same alphabet, no gaps. These find omissions and leftovers. They do not find a wrong meaning. Evidence:

- 90 English speakers judged Spanish output they could not read. With no help they made the right decision in about 61 % of cases; with error highlights 65 % (no significant gain); with a back-translation 72 %; with questions and answers derived from both texts 77 % ([Ki et al. 2025][ki], **[Checked]**; one language pair, health texts, built-in errors).
- Another study found that back-translation raised confidence without improving the text (**[Search]**).
- 452 museum visitors: people who are not bilingual often relied on the translation too much, for lack of any way to judge it ([Toward MT Literacy, 2025][lit], **[Checked]**, abstract).

What this means for the design:

- **Do not mark words as "uncertain" for people who cannot read them.** It costs effort and helped little.
- **Show facts they can check without the language:** numbers, dates, names, units, amounts, links; missing or leftover text; glossary terms. Put original and translated value next to each other.
- **"Translate back" for one passage, on request.** Text next to it: "This shows roughly what the text says. It can hide mistakes." Not for the whole file, not as a score. Later slice.
- **No overall quality score.** Nobody can act on "92 %", and it invites skipping the review.
- **The best help is a colleague.** The download summary says: "Have someone who reads Polish check it before you publish it." Sharing a review inside iHub is a later slice.

### Order of findings

Order by harm to the user, then by slide number. One finding per place, not one per check.

| Level | Contains | Label (EN / DE) |
| --- | --- | --- |
| 1 Needs you | Text left in the original language; text missing or masked; number, date or amount differs; text cut off or outside the slide | _Needs your attention_ / _Bitte prüfen_ |
| 2 Look at it | Text likely too long (estimate); text overlaps; term not as in the glossary | _Worth a look_ / _Ansehen_ |
| 3 For information | Text made smaller; text in pictures not translated; hidden slides | _What changed_ / _Was sich geändert hat_ |

- Level 1 is open. Level 2 shows its count. Level 3 is collapsed. Group repeats: "Text slightly smaller on 18 slides" is one line.
- If more than about 10 of 30 slides carry level 1, the tool failed, not the user. Then say so at the top. **[Assumption]** on the threshold.
- Number checks must accept local formats (1,234.50 and 1.234,50). A false alarm here ruins the list.
- Each finding offers one action: _Open slide_, _Edit text_, _Fine as it is_. "Fine as it is" is kept.
- No findings does not mean correct: "We found no layout problems and no changed numbers. Whether the text reads well, only a reader can say."

### What this means for the visual review

- **Overview first:** all translated slides as thumbnails, with the level as icon and word, not colour only. Filter "Only slides with findings", default off, because the fast scan is what people come for.
- **Compare second:** original left, translation right, same size and slide, arrow keys for both. Offer a one-place switch between the two; movement shows shifts better than two pictures. **[Assumption]**
- **Mark the place** of a finding on the picture. "Slide 12 has an overflow" sends people searching.
- **Keep Word and Excel different.** Word: matching paragraphs as text, because page breaks move and page 7 is not page 7. Excel: a list of changed cells per sheet; pictures of a sheet help little.
- **Say who drew the picture.** It comes from LibreOffice, not PowerPoint. Missing company fonts change line breaks, so a fault in the picture may not exist in the file, and the other way round. One line under the picture: "PowerPoint may break lines slightly differently." If fonts were replaced, name them.
- **If the original already overflows in the picture**, do not blame the translation. Compare with the original's result and report only what got worse.

**Without page pictures**: show segments per slide as text in two columns, with findings, and the sentence "This iHub cannot show pictures of slides. Open the file in PowerPoint to check the layout." Never show an empty frame or a drawn imitation. iHub's own slide view reads the plan inside decks it made (`client/src/features/slides/readDeck.js:17`, **[Checked]**), so it cannot fill this gap.

## 6. Trust and honest limits

Three moments, one sentence each. No general "AI can make mistakes" banner on its own; it is not read.

| Moment | Say |
| --- | --- |
| Before the start | "Translated by {model}. Kept until {date}, then deleted. Text in pictures stays as it is." |
| In the review | What was checked: all text translated / numbers / layout (estimated or compared with pictures). What was not: meaning and style |
| At download | "3 places still need your attention. The meaning was not checked by a person." |

- **Name the model and say if it is external** when iHub knows it. If it does not know, say nothing rather than "your data stays in-house".
- **No blocking dialog before download.** Unlike redaction, an unreviewed file here is unfinished, not a leak. Put open points next to the button. A dialog on each download trains people to click it away.
- **"Verified", "certified" and "guaranteed" are banned words.** For legal text say plainly that this is not a certified translation.
- **Marking the file as machine-translated**: offer a visible note as a user choice, off by default unless the admin requires it. How this relates to iHub's provenance records is a question for the product and legal side.
- **Masked text (guardrails)** must appear as a level 1 finding: "2 places hidden by a company rule." A silent placeholder in a contract is the worst case.

## 7. Waiting, leaving, coming back; errors and partial results

### What exists today

| Fact **[Checked]** | Lesson |
| --- | --- |
| `OcrPage.jsx` keeps its jobs only in page state (`activeJobs`); a reload empties the page | The job id belongs in the URL |
| Tool jobs live in memory for one hour (`toolsService/jobStore.js`, `JOB_TTL_MS`) | A translation started on Friday must be there on Monday |
| After five failed reconnects the progress card stops updating without a word (`OcrPage.jsx`, `MAX_PROGRESS_RECONNECTS`) | Say "Connection lost" and ask the server again |
| Files of the wrong type are dropped without a message (`handleFileSelect`) | Name the refused file and the reason |
| `JobListPage.jsx` shows a short id while no result name exists, and swallows load errors | Show the file name from the first second; show errors |
| Both pages have fixed English texts | German from the first slice |
| Activity links only to chats, tasks and workflow runs (`activityFormat.js`, `targetPath`) | A translation needs its own target there |
| No notification kind fits a finished translation (`shared/notifications/kinds.js`), and the notification center is a preview feature | Add a kind, but the app's own list must work without it |

### What to do

- **Kept for 7 days by default**, shown as a date, with "Delete now". The redaction panel chose 24 hours for sensitive originals; a weekend breaks that here. The admin can shorten it. **[Assumption]**
- **Do not promise minutes.** We do not know the speed of the installation's model. Show counted progress. Give a rough time only after some batches of this job were measured. Say "Waiting: 2 before yours" if queued.
- **Show translated slides as they become ready** only if they no longer change. Reviewing something that is replaced under your hands destroys trust. If in doubt, wait for the whole file.
- **Stop** asks once if more than half is done.

| Situation | Behaviour | Text |
| --- | --- | --- |
| Password, damaged file, `.ppt`, `.doc` | Refuse right after upload | "This file has a password. Remove it in PowerPoint and upload it again." |
| Scanned PDF | Refuse, or say the limit before the start | "This PDF contains pictures of pages, no text." |
| Already in the target language | Ask, do not refuse | "This file seems to be in German already." |
| Some passages failed | Finish; original text stays; level 1 | "4 of 312 passages could not be translated. They are still in English." |
| Model down or quota used up | Keep what is done; _Continue_ | "Paused at slide 18. Nothing is lost." |
| Pictures failed, file is fine | Download works; text review | "The file is ready. Pictures of the slides are not available." |
| File does not pass the check for opening | No download | "We could not write this file safely." plus a reference number |

The file and its pictures are two results. A failed picture must never fail or delay the file.

## 8. Editing one sentence

Someone changes "Umsatzsteigerung" on slide 12. What they expect, all **[Assumption]**:

1. **Edit in the place they found it**, with the original above. Plain text; bold and links are kept or the field says which part carries them. Never show marker codes such as `<b1>`.
2. **Saved without a save button for the job**, with _Undo_ and _Back to first translation_.
3. **Only this slide is drawn again.** The old picture stays visible, marked "being updated". The text list is right at once. Target: under 10 seconds; the engineer must confirm it.
4. **Same sentence elsewhere?** "This text appears 5 more times. Change all?" Ask; never do it silently.
5. **Same term elsewhere?** Offer "Use this word in the whole document" and list the places before changing. Inflected languages need a new translation of these sentences, not search and replace.
6. **Checks run again.** If the new text is too long, say so. **Do not rewrite or shorten what a person typed.** A person's text always wins, also when the document is translated again.
7. **The download is always the current state.** If someone already downloaded: "Changed since your last download."

Changes made in PowerPoint do not come back to iHub; say so. Not in the first version: free layout editing, tracked changes, comments. PowerPoint does that better. Expect many marketing users to edit only there; that is fine, not a failure of the review.

## 9. Accessibility and phone

Target is WCAG 2.2 AA (`docs/accessibility.md`, **[Checked]**).

- **A picture of a slide is no information for a screen reader.** The text of the slide, original and translation, is the equal alternative and must be complete, not a fallback. The text review is needed anyway for installations without a renderer: build it first.
- **`lang` on every original and translated text**, `dir="rtl"` for Arabic and Hebrew. Otherwise a screen reader reads German with English pronunciation.
- **Keyboard:** next and previous finding, next slide, edit, save. Zoom and pan need buttons, not only a drag.
- **Announce** through the existing page announcer: started, every quarter, finished, failed. Not each slide. `ProgressBar.jsx` has no progressbar role (**[Checked]**); fix it when reusing it.
- Levels need icon and word. Focus returns to the finding after an edit. 400 % zoom shows one column.
- **Keep the file accessible:** translate alt texts, set the document language, keep the reading order. A deck whose language says English is read out wrongly and gets red spelling lines everywhere.

**Phone:** the realistic tasks are "is it ready?", see the findings, fix one word, download or share. Upload works from the file picker. Two slides next to each other at 390 px are unreadable: show one, with a switch _Original / Translation_, and pinch or button zoom. No "use a larger screen" wall.

## 10. Test plan before launch

Use invented files only. Same tasks in all rounds, so that results can be compared.

**Files.** Deck, 30 slides, with 8 planted defects: 1 untranslated box, 1 changed number, 1 dropped "not", 1 cut-off label, 1 overlap, 1 wrong product name, 1 leftover in a chart, 1 inconsistent term. A contract of 12 pages with 3 defects. A workbook with formulas and codes.

**Round 1, before the UI is built (paper or click prototype).** 5 people. Findings first or pictures first? Are the three levels understood? Which slides do they open? Change the design after it.

**Round 2, working software, slice 1.** 12 people: 3 occasional, 4 marketing or sales, 3 legal or HR, 2 who regularly deliver languages they cannot read. In addition 2 screen-reader users. Half German UI. In each task at least 4 people work in a target language they cannot read. Six people have page pictures, six do not.

| # | Task | Pass |
| --- | --- | --- |
| T1 | Translate the deck into German; no help given | 11 of 12 start it alone, in under 2 minutes, without opening the options |
| T2 | "Close the browser. Get your file." | 11 of 12 find it in under 1 minute |
| T3 | "Is this deck ready to present?" | 10 of 12 find all defects the tool listed as level 1; nobody spends over 15 minutes |
| T4 | Same, target language not readable | All say that the meaning was not checked. If one says "it is verified": fail, change the text |
| T5 | Correct a term on slide 12 and everywhere | 10 of 12 succeed and can say what changed |
| T6 | Contract: compare clause 7 with the original | 10 of 12 find it in under 1 minute |
| T7 | 4 passages failed and the pictures are missing | All can say what is wrong and whether the file is usable |
| T8 | On a phone: is it ready, fix a word, download | 10 of 12 |
| T9 | T1, T3, T5 with keyboard and screen reader | Both people finish without help |

Afterwards ask: "What did iHub check? What did it not check? Who can see your file?" At least 10 of 12 answers must be right. Also record which slides were opened and for how long: this replaces my guess in section 5. Small groups show problems, not percentages; do not quote the results as statistics.

**Round 3, pilot of 4 weeks** with 15 to 30 people and their own files. Look at counts, never at content: finished jobs, share of downloads without opening the review, edits per job, findings marked "fine as it is" (over half at level 1 means the check is wrong), second translation of the same job. Ask 5 people to show the file as they finally sent it: what did they still fix in PowerPoint, and how long did it take?

**Do not launch** if T3 or T4 fails, if any file does not open without a repair message in PowerPoint, or if pilot users in marketing say that fixing took longer than their former way.

## 11. Pre-mortem: six months later, people stopped using it

| # | What happened | Early sign | Prevention |
| --- | --- | --- | --- |
| 1 | A fluent but wrong sentence reached a customer. "But iHub said no problems." | Few people open the review; T4 fails | Say what was not checked, at review and download; no score; suggest a reader |
| 2 | Users saw no slides: no renderer was installed. The demo had one | Support asks "where is the preview?" | Renderer in the standard setup for PowerPoint; admin status; honest text review |
| 3 | 60 findings per deck; everyone ignored them, also the changed amount | "Fine as it is" clicked in a row | Three levels, grouping, compare with the original's own faults, tune on real decks |
| 4 | The picture was clean, PowerPoint was not. Trust gone after one meeting | Fixes made in PowerPoint on slides without findings | Company fonts in the renderer, name replaced fonts, test decks opened in real PowerPoint |
| 5 | Results were gone or could not be found after the weekend | Same file translated twice | Durable job, link, list, 7 days, date shown |
| 6 | _du_ on slide 3, _Sie_ on slide 9; three words for one product | Many edits of the same term | One tone per file, terms carried between batches, "use everywhere" |
| 7 | Internal speaker notes were translated and sent out | A complaint | Show the number of notes and hidden slides before start and at download |
| 8 | Someone's edits vanished after translating again | Users keep their own copies | A person's text always wins; undo |

## 12. Open questions for the README

1. Is the renderer part of the promise for PowerPoint? My recommendation: yes; do not leave preview without it.
2. Default retention: 7 days here against 24 hours in redaction. One rule or two?
3. Should the review show the text list first even when pictures exist? I say pictures for decks, text for Word; round 1 decides.
4. Is a colleague allowed to open a job? Not in version 1, but do not design it out.

## Sources

- [Ki, Duh, Carpuat: Should I Share this Translation? (2025)][ki]
- [Toward Machine Translation Literacy (2025)][lit]
- [W3C: Text size in translation][w3c]
- [OpenL: PPTX translation QA checklist][openl]

[ki]: https://arxiv.org/html/2505.24683v3
[lit]: https://arxiv.org/abs/2510.09994
[w3c]: https://www.w3.org/International/articles/article-text-size
[openl]: https://blog.openl.io/pptx-translation-qa-checklist/
