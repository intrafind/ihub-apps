---
name: translate-document
description: Translate a whole PowerPoint (.pptx), Word (.docx), Excel (.xlsx) or PDF file into another language and hand it back as a file with the same design. Use whenever the user wants a presentation, deck, document, report, PDF, spreadsheet or workbook they uploaded, or that this chat made, in another language. Do not activate to translate a text the user pasted, or to explain in another language what a file says.
metadata:
  author: IntraFind
  version: '1.0'
allowed-tools: translate_document
---

# Translating files

`translate_document` translates the whole file on the server. Layouts, pictures, charts, tables, formulas, links and notes stay.

1. Find the file: the `id` of its `<content>` tag (`fileId`, only when `can_use_as_template="true"`), or the name of a file this chat made (`filename`).
2. Find the language. If the user did not name one, ask. Pass a code such as `de`, `en-GB` or `pt-BR`.
3. Call the tool **once** and wait. Several languages: one call after the other.
4. Never translate the content yourself, and never build the file again with another tool.

## The answer

Keep it to a few sentences:

- The file is ready, and into which language. The download card is already there.
- If `textsToCheck` is not 0, say how many texts need a look and name the slides, sections, pages, or sheets and cells from `places`, in plain words:
  - `untranslated`: the original text stayed
  - `numbersDiffer`, `addressDiffers`: a number or an address is not the same
  - `textOffSlide`, `textTooLong`, `wordTooWide`: the text needs more room than there is
  - `formattingLost`: bold, colours or links inside the text are gone
  - `unchanged`: the text came back as it was
  - `sameAsAnother` (Excel): two different texts got the same translation, which would change what a formula finds, so this one stayed in the original language; it needs another word
  - `textDoesNotFit` (Excel): Excel allows no text this long in this place, so the original stayed
  - `textNotSet` (PDF): the text could not be put into the page, so the original stayed
  - `columnTooNarrow` (Excel): the column is too narrow for the translated text
- If `notTranslated` names something, say it: text in pictures, comments, texts of the slide design, pivot tables and fields filled from elsewhere stay in the original language. `keptTexts` are texts in Excel that a formula takes apart or sorts by; translated, the formula would calculate something else. Names of sheets always stay. In a PDF, `scannedPages`, `formFields` and `unreadableTexts` stay, and `signatures` are removed, because they are not valid for the translated file.
- For a PDF, say that the result looks similar, not the same, and is meant for reading. If the user has the Word or PowerPoint file, that gives a better result.
- If `message` says that formulas compare texts, tell the user to compare the results with the original before they use the numbers.

Say that a person should read the translation before it is sent on.

## When it does not work

Tell the user the reason from `error`. After a stop or a reached usage limit, the same call goes on where it ended. `.pptx`, `.docx` and `.xlsx` always work. PDF works only where an administrator switched it on, and only into languages with Latin, Greek or Cyrillic letters; if the tool refuses a PDF, say the reason and ask for the Word or PowerPoint file. An old `.doc` or `.xls` has to be saved in the new format first, and tracked changes have to be accepted or rejected in Word. For another file type say so, and offer to translate its text in the chat.
