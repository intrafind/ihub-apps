> **Status:** panel input. Where this and the concept README differ, the README wins.

# Panel 04: UI design for document translation

Mockup: [`../mockups/translation-app.html`](../mockups/translation-app.html). Open it in a browser; the dark bar on top switches screen, light and dark, English and German. Clicking, editing and most keys work; the arrangement is chosen by hand there, not by window size. All content is invented. **[Checked]** = read in the code or measured in the mockup. **[Guess]** = my judgement.

## 1. Main decisions

1. **Findings lead, pictures explain.** The list of open places is the main control of the review. A click on a place selects it in both pictures, and the other way round.
2. **Slides stand below each other, pages side by side.** On a 1440 × 900 screen a slide is 579 px wide below each other and 377 px side by side (section 4).
3. **The summary comes before the review, not after it.** Many people only want the file. "Your translation is ready" says what is open and offers *Check 5 places* and *Download*. Download is never blocked.
4. **Only PowerPoint and Word need the renderer.** pdfium already draws PDF pages inside iHub, and Excel is better as a table of cells.
5. **Saving a text never waits for the picture.** The old picture stays, says that it is old, and is replaced when the new one is there.
6. **One status word per colour, always with an icon and text.** The product's red and orange cannot be told apart (section 7).

## 2. The brief, attacked

| Brief | Problem | Change |
| --- | --- | --- |
| "Side by side" for everything (4b) | Two slides next to each other are too small to read on a laptop | Three arrangements: *Below each other* (default for slides), *Side by side* (default for pages), *One at a time* (default below 800 px height, with a swap between original and translation in the same place) |
| The renderer gives the pictures (4b) | True for pptx and docx only. `PdfService.js:191` `renderPagePreview` already makes a page image from a PDF | PDF pictures work on every installation. Excel gets no picture: printed pages of a wide sheet do not show what the user knows |
| "Fit check: findings per slide" (4a) | An estimate and a seen fault look the same | Every finding carries its origin from the server: *Measured in the file* or *Seen by AI in the picture* |
| "Shrink within limits" | Listed as findings, it drowns the real ones | A fact in the summary and in *All texts*, never counted as open |
| "The user … re-renders" | A button to press after every edit; people forget it | The picture updates by itself. A button *Update picture* appears only if that failed |
| "Upload, options, progress, review, download" as steps | A wizard forces the review on people who do not want it | Four places, not steps: start, progress, result, review. Each has its own address and can be reopened |
| App type `translation` | The app editor knows three types; only *Basics* and *Who can use this app* show for a type that is no chat (`editorGroups.js:18-38`) | New editor groups for the type (section 8). The test panel of the editor must be hidden, it opens a chat |
| "Job" | The glossary forbids *job* in the UI (`docs/glossary.md`) | *Translation*, *text*, *place*, *term*. Never *job*, *segment*, *finding*, *glossary*, *render* |

I agree with the UX report on findings first. I use two levels on screen, not three: *open places*, sorted by harm, and *facts*. A third label is one more thing to learn. I also differ on this: the UX report wants no drawn stand-in without a renderer. I show a small map of the text boxes, because "text 5 on slide 3" does not say where. It holds no text and is labelled as a sketch. If tests show that people take it for the slide, remove it.

## 3. Screens and states

| Screen | PNG in `mockups/` | What matters |
| --- | --- | --- |
| Start | `01-start`, `p1-start` | Drop zone and the earlier translations on one page. Limits are visible before the choice |
| Start, file refused | `14-start-refused` | The message says what to do. The drop zone stays, nothing else is lost |
| Start, file chosen | `02-options`, `p2-options` | Only the target language is required. Options are closed for a new user and stay as the person left them. The model and the deletion date stand above the button |
| Progress | `03-progress`, `p3-progress` | Five steps in words, a count of texts, "You can leave this page". No time estimate |
| Result | `04-result`, `18-…-dark-german`, `p4-result` | Pictures of the slides with open places, two buttons, then the facts. After an incomplete run the first button is *Translate the 3 missing texts* (`12-partial`) |
| Review, PowerPoint | `05` to `07`, `17-…-dark-german`, `p5`, `p6` | Section 4 |
| Review without a renderer | `08-review-no-renderer`, `p7` | Same list, same edit, a map instead of pictures. AI findings from pictures do not exist here and are not mentioned |
| Review, Word, Excel, PDF | `09`, `10`, `11`, `p8` | Section 5 |
| Failed or stopped | `13-failed` | What is kept, *Continue where it stopped*, download of the part that is done, a reference for the admin |
| Admin: app editor, renderer | `15`, `16`, `p9`, `p10` | Section 8 |

**After Download** a line stays on the page if places are open. No dialog. **Delete** asks once with `ConfirmDialog`; it removes original and translation. **Two tabs:** an edit in one tab shows in the other after a reload; a save of a text that changed meanwhile is refused with both versions shown **[Guess: needs a version per text]**.

## 4. The PowerPoint review

Three columns: slide strip (164 px), pictures, texts (384 px). The main sidebar collapses to its narrow form while the review is open; the person's own setting comes back afterwards.

Width of one slide, measured in the mockup **[Checked]**:

| Window | Below each other | Side by side | One at a time |
| --- | --- | --- | --- |
| 1366 × 768 | 461 px | 340 px | 694 px |
| 1440 × 900 | 579 px | 377 px | 768 px |
| 1920 × 1080 | 739 px | 617 px | 1248 px |

- **Strip.** Pictures of the translation with number and count of open places; a check mark when none is left. All slides are listed. Pictures load when they come into view.
- **Zoom.** Both pictures zoom and scroll together. 50 to 400 %, *Fit* returns. Above 150 % the page asks for a larger picture.
- **Marks.** Red frame with "!" for an open place, blue frame for the selected text, dashed line where the text box ends. The frame goes around the whole text, also the part that runs out. It sits outside the letters, so it hides none. *Marks* switches them off.
- **Position of marks.** For pptx the box of a shape is in the file, so marks need no text search in the picture. Shapes that grow with their text, groups and table cells need the position from the rendered PDF **[Guess: engineering to confirm]**.
- **Texts.** Two filters: *To check* and *All texts*. Each entry shows original, translation, what is wrong, where that comes from, and actions only on the selected entry: *Edit*, *Fine as it is*, *Suggest a shorter text*. Speaker notes are the last entries, with a label.
- **Edit.** In the list, not on the picture. The field shows how many characters fit. A text that appears more than once offers to change all. *Undo* stays on the entry.
- **New picture.** Save closes the field at once. The old picture stays under a dark line "This picture still shows the old text. Updating the picture…". Several edits within two seconds are one request **[Guess]**. *Download* always holds the newest texts, also while a picture is old.
- **Fonts.** If the server lacks a font of the file, a notice under the list names it. Without it, people hunt faults that are not in the file, or miss real ones.
- **Large decks.** Over 100 slides the strip and the list draw only what is visible.

## 5. Word, Excel, PDF

| | Word | Excel | PDF |
| --- | --- | --- | --- |
| Picture | Renderer: docx to PDF, shown page by page | None. A table drawn by iHub from the cells | pdfium, on every installation |
| Left strip | Pages of the translation | None. Tabs for the sheets with counts | Pages |
| Arrangement | Side by side | Side by side, scroll together | Side by side |
| What links both sides | The paragraph. Page numbers drift, so the original follows the paragraph and may show another page. A notice says so | The cell (`C3`) | The text block |
| Marks | Text search in the page, as `documentPreview/utils/passageMatcher.js` does today | Cell frame | Position from the file |
| Typical places | A number or term that differs; a table that grew over the page | Column too narrow; sheet name over 31 characters or used twice; text used in a formula | Text does not fit; missing letters of a script |
| Without a renderer | Texts by heading, no map | No difference | No difference |
| Told before the start | Text in pictures stays | Charts and formulas stay | "Looks similar, not identical" |

## 6. Keyboard, focus, screen reader

| Key | Where | Does |
| --- | --- | --- |
| Tab | Review | Header, slide strip (one stop), arrangement and zoom, pictures (one stop, arrow keys scroll), texts, notice |
| ↑ ↓ Home End | Slide strip | Changes the slide |
| Enter | A text in the list | Selects it in both pictures |
| Alt + ↓, Alt + ↑ | Review | Next, previous open place, also across slides |
| Ctrl/Cmd + Enter, Esc | Edit field | Save, cancel. Both return the focus to the entry |

- No shortcuts with a single letter (WCAG 2.1.4). *Next place* does the same by mouse.
- **Focus.** A new screen puts it on the heading. *Edit* puts it in the field. *Fine as it is* keeps it on the entry; it never jumps to the next slide by itself. The update of a picture never takes it (`shared/utils/focusPolicy.js`).
- **Announced** through `shared/announce/AnnouncerProvider.jsx`: each progress step (not each text), "Saved. 4 left to check", "Picture updated". The progress bar has a name and a value.
- **Pictures** carry "Slide 3, original" as name. The marks on them are for the mouse only; everything they do is in the list. The strip is a list box with "Slide 3, 2 to check".
- Every text has its own `lang`, so a screen reader changes the voice. For Arabic and Hebrew also `dir="rtl"` on text, field and page picture order.
- Dragging a file is never the only way. Targets are 24 px or more, 44 px on phones.

## 7. Look, contrast, dark mode, phone

- Uses the tokens of the standard look (`client/src/styles/looks/intrafind.css`), so Classic and customer colours work. Only semantic classes in new code (`bg-primary`, `text-fg-muted`), no `blue-600`.
- **Orange and red are the same to the eye.** `--if-warning` against `--if-danger` in light mode is 1.03:1, computed with `shared/theme/contrast.js` **[Checked]**. So: triangle for "check this", circle with a cross for "failed", and the word next to it.
- Computed **[Checked]**: body text 9.8:1, grey text 5.9:1, grey text on a selected entry 5.2:1, white on the green button 4.7:1, warning icon on a selected entry 4.8:1; dark mode: 15.0, 8.4, 6.9, warning 6.3:1.
- **Marks on pictures have fixed colours in both modes**, because the picture does not change. The blue frame reaches only 1.7:1 on a dark slide. A white line on both sides of every frame gives 9.1:1.
- **Dark mode** never inverts or dims a page picture. The surface behind it is darker, with a thin frame.
- **Phone.** One picture at a time with *Original / Translation* in the same place, then the list. The picture stays visible while the list scrolls. No strip; arrows change the slide. Editing works. The empty and progress screens need nothing special.
- **820 px (tablet).** Strip 104 px, list 330 px, pictures below each other.
- German is up to a third longer. The tool row wraps; buttons do not get cut off. Checked at 390, 820 and 1200 px in both languages.

## 8. Admin screens

**App editor** (`/admin/apps/:id`), groups for the type: *Basics* · *Languages and wording* · *Model* · *Terms* · *Checks and pictures* · *Files and limits* · *Who can use this app*. Same cards, save bar and "changed" labels as today. *Show pictures* shows the state of the renderer and a link, and is disabled with a reason if none is connected. *Files and limits*: file types, size, slides, translations at the same time per person, days until deletion. The instruction of iHub itself is not editable, only an addition; a broken one would lose markers.

**Document renderer** gets its own page under **Admin → Platform**, next to *Voice Input*, which is also one service with one test. It is not an integration: people do not connect to it and no model calls it. The page has: switch, address, key, time limit, files at the same time, *Test connection*. The test sends a small presentation, not only a ping, and shows pages and seconds. An untrusted certificate links to the SSL settings (`ConnectionErrorDetails.jsx` does this today). The font table is the part admins need most: which fonts were asked for, which were replaced. It counts files and holds no file names.

If the feature is on and no renderer is connected, the app editor and this page say what people miss. No red warning: it is a valid setup.

## 9. Components

| Need | Reuse | Note |
| --- | --- | --- |
| Buttons, badges, state | `shared/components/Button.jsx`, `Badge.jsx`, `RunStateBadge.jsx` | *5 left to check* is a second `Badge`, not a run state |
| Choice of language | `SearchPicker.jsx` | Search in the list; the mockup shows a plain select |
| Menu, dialog, notice | `ActionMenu.jsx`, `ConfirmDialog.jsx`, `Modal.jsx`, `ToastHost.jsx` | |
| Rows of translations | pattern of `features/activity/components/ActivityRow.jsx` | Also list running ones on the **Activity** page |
| "Ready" message | `shared/notifications/kinds.js` | New kinds; today's do not fit |
| PDF and Word pages | parts of `features/documentPreview/components/PdfPassageViewer.jsx` | It draws a PDF in the browser with pdf.js, sharp at every zoom. For Word and pptx the server could send the PDF instead of pictures **[Guess: compare with images on speed and size]** |
| Drop zone | new, small | `features/upload/components/Uploader.jsx` reads files into text for a chat; here the file goes to the server as it is |
| Admin | `AdminEditPageShell.jsx`, `AdminSaveBar.jsx`, `EditorGroup.jsx`, `Switch.jsx`, `ConnectionErrorDetails.jsx` | |
| **Do not reuse** | `features/tools/pages/OcrPage.jsx`, `JobListPage.jsx`, `StatusBadge.jsx`, `ProgressBar.jsx` | Texts are English only, `StatusBadge` prints the raw server word (`:18`), `ProgressBar` has a fixed blue and no role for screen readers (`:12`, `:26`) |

New: `PagePair` (arrangements, zoom, marks), `PageStrip`, `TextList` with `TextEntry`, `CellGrid`, `TranslationProgress`, `TranslationResult`. Build `PagePair`, `PageStrip` and the list without words of translation in them, so the redaction app (#4436) can use them.

## 10. Pre-mortem

It is June and the app is switched off again. Why?

| # | What happened | Seen early by | Prevent |
| --- | --- | --- | --- |
| 1 | The picture looked fine, the file in PowerPoint did not. Another font broke the lines. Trust was gone after one meeting | Share of files with a replaced font | Font notice in the review, font table for the admin, company fonts in the setup guide before the first user |
| 2 | 60 places in a deck of 30 slides. People pressed Download and never opened the review again | Open places per slide; share of reviews opened | Shrinking is no finding; report only what got worse than the original; group repeats; one level for "check" |
| 3 | A new picture took 20 seconds after every edit, because the whole deck is converted | Seconds from save to new picture | Never block; collect edits; engineering tests a conversion of one slide only |
| 4 | Most installations had no renderer, saw a list of texts and called the feature unfinished | Share of review pages without pictures | Name the renderer in the feature description, ship it as one command, use PDF and Excel to prove the review without it |
| 5 | "No open places" was read as "the translation is right". A wrong clause went out | Interviews; feedback | The words never say *correct* or *approved*; "Translated by AI" on the result; origin on every finding |
| 6 | On small laptops nobody could read the slides | Window size in the walkthrough tests | Arrangement by window size, *One at a time* with swap, narrow sidebar |
| 7 | Marks pointed to the wrong place in grouped shapes and tables | Test decks with groups, turned shapes, tables | No mark is better than a wrong one: then mark the whole slide in the strip and the text in the list |
| 8 | An edit was lost because the download was made from an older state | Test: save, download at once | One state on the server; Download waits for open saves |
| 9 | Screen reader users could not review, since the review was pictures | axe check and one real test before the preview ends | The list is complete without pictures |

**For the launch:** show it with a deck in the company's own template and fonts, not with a demo file. Walkthrough journey: start to download with PowerPoint (light), review without a renderer, partial result, both admin pages; phone, dark and German for the review.

## 11. Open questions

1. PDF to the browser, or images? PDF is sharper and gives text positions, images start faster. Needs a test with a 100-slide deck.
2. May the renderer page be reused by other features (previews of uploaded files in chats)? Then its name and place are right; if not, it could live in the app.
3. Who checks the French, Italian and other UI languages of these texts?

## 12. Strings

English / German. `{n}` is a number; every count needs a singular form. Numbers and names in the examples are placeholders. Keys are short names for this report.

| Area | English | German |
| --- | --- | --- |
| Start | Translate a document **·** Drop a file here or choose one **·** Choose file **·** Remove file **·** 8 slides · 34 texts · with speaker notes **·** From | Dokument übersetzen **·** Datei hier ablegen oder auswählen **·** Datei auswählen **·** Datei entfernen **·** 8 Folien · 34 Texte · mit Vortragsnotizen **·** Von |
| Start | To **·** Detected: English **·** English **·** German **·** French **·** Options | Nach **·** Erkannt: Englisch **·** Englisch **·** Deutsch **·** Französisch **·** Optionen |
| Start | Form of address **·** Formal (Sie) **·** Informal (du) **·** As in the original **·** Translate speaker notes **·** Make text smaller where it does not fit | Anrede **·** Förmlich (Sie) **·** Persönlich (du) **·** Wie im Original **·** Vortragsnotizen übersetzen **·** Text verkleinern, wo er nicht passt |
| Start | Your terms for this translation **·** Translate | Ihre Begriffe für diese Übersetzung **·** Übersetzen |
| Start | Get the same file back in another language. Layout and formatting stay. | Sie erhalten dieselbe Datei in einer anderen Sprache. Layout und Formatierung bleiben erhalten. |
| Start | PowerPoint, Word, Excel or PDF · up to 50 MB and 200 slides or pages | PowerPoint, Word, Excel oder PDF · bis 50 MB und 200 Folien oder Seiten |
| Start | Never below 12 pt and never by more than 20 %. | Nie unter 12 pt und nie um mehr als 20 %. |
| Start | One per line: original = translation. Write only the word to keep it as it is. | Einer pro Zeile: Original = Übersetzung. Nur das Wort allein bleibt unverändert. |
| Start | 24 terms of your organisation are always used. | 24 Begriffe Ihrer Organisation gelten immer. |
| Start | The text is translated by Company GPT, a model on our own servers. You can delete the files at any time; otherwise they are deleted after 30 days. | Der Text wird von Company GPT übersetzt, einem Modell auf unseren eigenen Servern. Sie können die Dateien jederzeit löschen; sonst werden sie nach 30 Tagen gelöscht. |
| Start | A PDF has no movable text. The translated PDF looks similar, not identical. If you have the Word or PowerPoint file, translate that instead. | In einer PDF ist der Text nicht verschiebbar. Die übersetzte PDF sieht ähnlich aus, nicht gleich. Wenn Sie die Word- oder PowerPoint-Datei haben, übersetzen Sie besser diese. |
| Start | Choose the language to translate into. | Wählen Sie die Sprache, in die übersetzt werden soll. |
| File problems | “plan.ppt” is in the old PowerPoint format. Open it in PowerPoint, save it as .pptx and add it again. | „plan.ppt“ hat das alte PowerPoint-Format. Öffnen Sie die Datei in PowerPoint, speichern Sie sie als .pptx und fügen Sie sie erneut hinzu. |
| File problems | This file is protected with a password. Remove the password in Office and add the file again. | Diese Datei ist mit einem Kennwort geschützt. Entfernen Sie das Kennwort in Office und fügen Sie die Datei erneut hinzu. |
| File problems | This file has 74 MB. The limit is 50 MB. Compress the pictures or split the file. | Diese Datei hat 74 MB. Erlaubt sind 50 MB. Komprimieren Sie die Bilder oder teilen Sie die Datei. |
| File problems | This PDF holds only scanned pages and no text. Recognise the text first, then add the new file. | Diese PDF enthält nur gescannte Seiten und keinen Text. Lassen Sie zuerst den Text erkennen und fügen Sie dann die neue Datei hinzu. |
| File problems | There is no text to translate in this file. | In dieser Datei gibt es keinen Text zum Übersetzen. |
| Progress | Translating **·** Read the file **·** Translate the texts **·** 21 of 34 texts **·** Check numbers, terms and missing texts **·** Fit the texts to the layout | Wird übersetzt **·** Datei lesen **·** Texte übersetzen **·** 21 von 34 Texten **·** Zahlen, Begriffe und fehlende Texte prüfen **·** Texte an das Layout anpassen |
| Progress | Make the pictures for the review **·** Stop **·** Translate another file | Bilder für die Prüfung erstellen **·** Stoppen **·** Weitere Datei übersetzen |
| Progress | You can leave this page. We tell you when the translation is ready. | Sie können diese Seite verlassen. Wir sagen Ihnen Bescheid, wenn die Übersetzung fertig ist. |
| Progress | Waiting: 2 translations are before yours. | Wartet: 2 Übersetzungen sind vor Ihrer an der Reihe. |
| Progress | Stop this translation? The texts translated so far are kept. | Diese Übersetzung stoppen? Die bisher übersetzten Texte bleiben erhalten. |
| Result | Your translation is ready **·** All 34 texts are translated **·** 31 of 34 texts are translated **·** 5 places to check on 4 slides **·** 1 text was made smaller to fit **·** Not translated: text inside 1 picture | Ihre Übersetzung ist fertig **·** Alle 34 Texte sind übersetzt **·** 31 von 34 Texten sind übersetzt **·** 5 Stellen zu prüfen auf 4 Folien **·** 1 Text wurde verkleinert, damit er passt **·** Nicht übersetzt: Text in 1 Bild |
| Result | Check 5 places **·** Download **·** Translate the 3 missing texts **·** Deleted automatically on 22 January 2027 **·** Delete now **·** The translation did not finish | 5 Stellen prüfen **·** Herunterladen **·** Die 3 fehlenden Texte übersetzen **·** Wird am 22. Januar 2027 automatisch gelöscht **·** Jetzt löschen **·** Die Übersetzung wurde nicht fertig |
| Result | Continue where it stopped **·** Download with 13 texts in English | An dieser Stelle fortsetzen **·** Mit 13 Texten auf Englisch herunterladen |
| Result | Your translation is ready, but 3 texts are missing | Ihre Übersetzung ist fertig, aber 3 Texte fehlen |
| Result | 3 texts on slide 5 are still in English: the model did not answer. | 3 Texte auf Folie 5 sind noch auf Englisch: Das Modell hat nicht geantwortet. |
| Result | Text that does not fit, a split word, a number that differs. | Text, der nicht passt, ein getrenntes Wort, eine abweichende Zahl. |
| Result | Text in a picture cannot be changed. Slide 6. | Text in einem Bild lässt sich nicht ändern. Folie 6. |
| Result | Translated by AI. Read it before you send it to others. | Von KI übersetzt. Lesen Sie den Text, bevor Sie ihn weitergeben. |
| Result | 2 places are not checked yet. The file is complete and can be used. | 2 Stellen sind noch nicht geprüft. Die Datei ist vollständig und verwendbar. |
| Result | The model Company GPT has not answered for 10 minutes. 21 of 34 texts are translated and kept. Your file is not damaged. | Das Modell Company GPT antwortet seit 10 Minuten nicht. 21 von 34 Texten sind übersetzt und gespeichert. Ihre Datei ist nicht beschädigt. |
| Result | If this happens again, tell your administrator. Reference: TR-4F2A. | Wenn das wieder passiert, sagen Sie es Ihrer Administration. Kennung: TR-4F2A. |
| Review | Check the translation **·** Original **·** Translation **·** Slides **·** Pages **·** Sheets | Übersetzung prüfen **·** Original **·** Übersetzung **·** Folien **·** Seiten **·** Tabellenblätter |
| Review | Slide **·** Page **·** of **·** Previous slide **·** Next slide **·** Below each other | Folie **·** Seite **·** von **·** Vorherige Folie **·** Nächste Folie **·** Untereinander |
| Review | Side by side **·** One at a time **·** Zoom in **·** Zoom out **·** Fit **·** Marks | Nebeneinander **·** Einzeln **·** Vergrößern **·** Verkleinern **·** Einpassen **·** Markierungen |
| Review | To check **·** All texts **·** {n} left to check **·** No open places **·** Next place **·** Edit | Zu prüfen **·** Alle Texte **·** Noch {n} zu prüfen **·** Keine offenen Stellen **·** Nächste Stelle **·** Bearbeiten |
| Review | Fine as it is **·** Suggest a shorter text **·** Save **·** Cancel **·** Undo **·** Change the same text in 3 other places too | Passt so **·** Kürzeren Text vorschlagen **·** Speichern **·** Abbrechen **·** Rückgängig **·** Denselben Text auch an 3 anderen Stellen ändern |
| Review | {n} characters · about {m} fit **·** Edited by you **·** Checked **·** Updating the picture… **·** This picture still shows the old text. **·** Update picture | {n} Zeichen · etwa {m} passen **·** Von Ihnen geändert **·** Geprüft **·** Bild wird aktualisiert… **·** Dieses Bild zeigt noch den alten Text. **·** Bild aktualisieren |
| Review | Texts on this slide **·** Saved. {n} left to check. **·** Picture updated. | Texte auf dieser Folie **·** Gespeichert. Noch {n} zu prüfen. **·** Bild aktualisiert. |
| Review | Font “Hausschrift Sans” is missing on the server. The pictures use a similar font; in PowerPoint, lines can break differently. | Die Schrift „Hausschrift Sans“ fehlt auf dem Server. Die Bilder nutzen eine ähnliche Schrift; in PowerPoint können Zeilen anders umbrechen. |
| Review | There are no pictures of the slides on this installation. The places below are measured from the file. Open the download in PowerPoint to see the result. | In dieser Installation gibt es keine Bilder der Folien. Die Stellen unten sind aus der Datei berechnet. Öffnen Sie den Download in PowerPoint, um das Ergebnis zu sehen. |
| Review | Where the texts are on the slide. This is a sketch, not a picture. | Wo die Texte auf der Folie stehen. Dies ist eine Skizze, kein Bild. |
| Review | The translation has 5 pages, the original 4. Both sides follow the same paragraph, not the page number. | Die Übersetzung hat 5 Seiten, das Original 4. Beide Seiten folgen demselben Absatz, nicht der Seitenzahl. |
| Review | Cell contents as a table, without charts and page layout. Formulas and numbers are not changed. | Zellinhalte als Tabelle, ohne Diagramme und Seitenlayout. Formeln und Zahlen werden nicht geändert. |
| Review | The picture could not be updated. Your text is saved. | Das Bild konnte nicht aktualisiert werden. Ihr Text ist gespeichert. |
| Review | This text was changed in another window. Choose which one to keep. | Dieser Text wurde in einem anderen Fenster geändert. Wählen Sie, welcher bleiben soll. |
| Findings | Text does not fit **·** About 1 line too long for its box. **·** Word is split **·** Text covers another element **·** Number differs **·** Term not used | Text passt nicht **·** Etwa 1 Zeile zu lang für das Textfeld. **·** Wort wird getrennt **·** Text verdeckt ein anderes Element **·** Zahl weicht ab **·** Begriff nicht verwendet |
| Findings | Not translated **·** Made smaller: 18 pt to 15 pt **·** Column is too narrow **·** Sheet name is longer than 31 characters **·** Measured in the file **·** Seen by AI in the picture | Nicht übersetzt **·** Verkleinert: 18 pt auf 15 pt **·** Spalte ist zu schmal **·** Blattname ist länger als 31 Zeichen **·** Aus der Datei berechnet **·** Von KI im Bild gesehen |
| Findings | Two sheets have the same name **·** The font has no letters for this language | Zwei Tabellenblätter haben denselben Namen **·** Die Schrift hat keine Zeichen für diese Sprache |
| Findings | “Instandhaltungsplanung” is wider than its box. | „Instandhaltungsplanung“ ist breiter als das Textfeld. |
| Findings | Original: 1.5 million. Translation: 15 Millionen. | Original: 1.5 million. Übersetzung: 15 Millionen. |
| Findings | Text in a picture stays in the original language | Text in einem Bild bleibt in der Originalsprache |
| List | Your translations **·** Open **·** More actions **·** Translate into another language **·** Done **·** Running | Ihre Übersetzungen **·** Öffnen **·** Weitere Aktionen **·** In eine andere Sprache übersetzen **·** Fertig **·** Läuft |
| List | Failed **·** Stopped **·** deleted in {n} days | Fehlgeschlagen **·** Gestoppt **·** wird in {n} Tagen gelöscht |
| List | Your translations appear here until they are deleted. | Hier stehen Ihre Übersetzungen, bis sie gelöscht werden. |
| List | Delete the original and the translation? You cannot undo this. | Original und Übersetzung löschen? Das lässt sich nicht rückgängig machen. |
| Notification | “Annual plan 2027.pptx” is translated into German. 5 places to check. | „Annual plan 2027.pptx“ ist ins Deutsche übersetzt. 5 Stellen zu prüfen. |
| Notification | The translation of “Annual plan 2027.pptx” did not finish. You can continue it. | Die Übersetzung von „Annual plan 2027.pptx“ wurde nicht fertig. Sie können sie fortsetzen. |
| Admin app editor | Basics **·** Languages and wording **·** Model **·** Terms **·** Checks and pictures **·** Files and limits | Grundlagen **·** Sprachen und Wortwahl **·** Modell **·** Begriffe **·** Prüfung und Bilder **·** Dateien und Grenzen |
| Admin app editor | Who can use this app **·** Target languages **·** Leave empty to offer every language. **·** Extra instructions for the model **·** Original **·** Translation | Wer diese App nutzen kann **·** Zielsprachen **·** Leer lassen, um alle Sprachen anzubieten. **·** Zusätzliche Anweisungen für das Modell **·** Original **·** Übersetzung |
| Admin app editor | stays as it is **·** Add term **·** Import a CSV file **·** Smallest text size **·** Show pictures of slides and pages **·** Open Document renderer | bleibt unverändert **·** Begriff hinzufügen **·** CSV-Datei importieren **·** Kleinste Schriftgröße **·** Bilder von Folien und Seiten zeigen **·** Dokument-Renderer öffnen |
| Admin app editor | Let a model look at the pictures **·** You have unsaved changes **·** Discard | Ein Modell die Bilder ansehen lassen **·** Sie haben ungespeicherte Änderungen **·** Verwerfen |
| Admin app editor | What people can choose, and what the model is told. | Was Personen wählen können und was das Modell vorgegeben bekommt. |
| Admin app editor | Tone and wording only. iHub adds the rules for markers and numbers itself. | Nur Ton und Wortwahl. Die Regeln für Markierungen und Zahlen ergänzt iHub selbst. |
| Admin app editor | These terms apply to every translation. A person can add terms for one translation. | Diese Begriffe gelten für jede Übersetzung. Eine Person kann Begriffe für eine Übersetzung ergänzen. |
| Admin app editor | What iHub looks at before a person sees the result. | Was iHub prüft, bevor eine Person das Ergebnis sieht. |
| Admin app editor | Needs the document renderer. It is connected. | Braucht den Dokument-Renderer. Er ist verbunden. |
| Admin app editor | No document renderer is connected. People see the measured places without pictures. | Es ist kein Dokument-Renderer verbunden. Personen sehen die berechneten Stellen ohne Bilder. |
| Admin app editor | Finds overlaps and leftovers. Costs one more model call per slide. | Findet Überlappungen und Reste. Kostet einen weiteren Modellaufruf pro Folie. |
| Admin app editor | People get the change as soon as you save. | Personen erhalten die Änderung, sobald Sie speichern. |
| Admin renderer page | Document renderer **·** Use the document renderer **·** Address **·** Access key **·** Stop after **·** Files at the same time | Dokument-Renderer **·** Dokument-Renderer verwenden **·** Adresse **·** Zugriffsschlüssel **·** Abbrechen nach **·** Dateien gleichzeitig |
| Admin renderer page | Test connection **·** Open SSL settings **·** Fonts **·** Installed **·** Missing, shown as {f} **·** {n} files | Verbindung testen **·** SSL-Einstellungen öffnen **·** Schriften **·** Installiert **·** Fehlt, dargestellt als {f} **·** {n} Dateien |
| Admin renderer page | How to add fonts | Schriften hinzufügen |
| Admin renderer page | A separate service that turns PowerPoint and Word files into pictures, so people can check a translation. iHub works without it. Excel and PDF never need it. | Ein eigener Dienst, der aus PowerPoint- und Word-Dateien Bilder macht, damit Personen eine Übersetzung prüfen können. iHub funktioniert auch ohne ihn. Excel und PDF brauchen ihn nie. |
| Admin renderer page | Stored encrypted. Leave empty to keep the current key. | Wird verschlüsselt gespeichert. Leer lassen, um den aktuellen Schlüssel zu behalten. |
| Admin renderer page | Connected. The test presentation was turned into 3 pictures in 2.4 s. | Verbunden. Aus der Testpräsentation wurden in 2,4 s 3 Bilder. |
| Admin renderer page | iHub cannot reach the service. The certificate is not trusted. | iHub erreicht den Dienst nicht. Dem Zertifikat wird nicht vertraut. |
| Admin renderer page | Fonts that translated files asked for in the last 30 days. A missing font makes the pictures differ from Office. | Schriften, die übersetzte Dateien in den letzten 30 Tagen verlangt haben. Fehlt eine Schrift, weichen die Bilder von Office ab. |
| Admin renderer page | No document renderer is connected. PowerPoint and Word translations are checked without pictures. | Es ist kein Dokument-Renderer verbunden. PowerPoint- und Word-Übersetzungen werden ohne Bilder geprüft. |
