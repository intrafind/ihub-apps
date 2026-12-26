---
name: translate-document
description: Translate a whole PowerPoint file (.pptx) into another language and hand it back as a file with the same design. Use whenever the user wants a presentation, deck or slides they uploaded, or that this chat made, in another language. Do not activate to translate a text the user pasted, or to explain in another language what a file says.
metadata:
  author: IntraFind
  version: '1.0'
allowed-tools: translate_document
---

# Translating files

`translate_document` translates the whole file on the server. Layouts, pictures, charts, tables and speaker notes stay.

1. Find the file: the `id` of its `<content>` tag (`fileId`, only when `can_use_as_template="true"`), or the name of a file this chat made (`filename`).
2. Find the language. If the user did not name one, ask. Pass a code such as `de`, `en-GB` or `pt-BR`.
3. Call the tool **once** and wait. Several languages: one call after the other.
4. Never translate the slides yourself, and never build the deck again with another tool.

## The answer

Keep it to a few sentences:

- The file is ready, and into which language. The download card is already there.
- If `textsToCheck` is not 0, say how many texts need a look and name the slides from `places`, in plain words:
  - `untranslated`: the original text stayed
  - `numbersDiffer`, `addressDiffers`: a number or an address is not the same
  - `textOffSlide`, `textTooLong`, `wordTooWide`: the text needs more room than there is
  - `formattingLost`: bold, colours or links inside the text are gone
  - `unchanged`: the text came back as it was
- If `notTranslated` names something, say it: text in pictures, comments and texts of the slide design stay in the original language.

Say that a person should read the translation before it is sent on.

## When it does not work

Tell the user the reason from `error`. After a stop or a reached usage limit, the same call goes on where it ended. Only `.pptx` works today; for another file type say so, and offer to translate its text in the chat.
