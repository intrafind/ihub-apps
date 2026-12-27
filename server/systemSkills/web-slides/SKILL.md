---
name: web-slides
description: Create presentations that are shown, presented and changed in the browser, without a PowerPoint file — pitch decks, status updates, reviews, trainings, workshop agendas, keynotes — in the company's slide design, with cards, process steps, metrics, tables, charts, diagrams, icons, speaker notes, slide transitions and content that appears step by step. Use when the user asks for web slides, HTML slides, an online or browser presentation, or for a deck to present or share as a link. Also use it to change a web deck (.slides) this chat already made.
metadata:
  author: IntraFind
  version: '1.0'
allowed-tools: create_web_slides edit_web_slides
---

# Creating web slides

You decide what goes on each slide; `create_web_slides` lays it out in the company's slide design (background, logo, fonts, colours) as a deck that opens in the browser. The user looks through it in the chat, presents it on the whole screen, shares it with a link, and changes it by asking you.

<!-- if-skill pptx -->

## Web slides or PowerPoint

- The user asks for a **PowerPoint file** (`.pptx`), wants to go on working in PowerPoint, or gives you a `.pptx` to change or restyle: use the `pptx` skill.
- The user asks for **web slides**, an online presentation, or a deck to present or share from the browser: this skill.
- The user says only "slides" or "a presentation": use this skill when the deck is for presenting, `pptx` when they will hand over the file. When you cannot tell, use `pptx`.

<!-- /if-skill -->

A web deck can always be downloaded as PowerPoint later, from the viewer's menu. Transitions and step-by-step content are left out there.

## Workflow

1. **Plan the storyline**: the audience, the one message, 5–15 slides that build it up; `section` slides between parts of a longer deck. Open with a `title` slide, end with a summary or next steps.
2. **Pick the form for each slide** from what it says (see the tables below), and fill the parts: kicker, takeaway title, lead, the form, a conclusion where it helps. No form three times in a row, one colour per topic.
3. **Write the slides** as a JSON array and call `create_web_slides` with `filename`, `title`, `language` (`en-US`, `de-DE`, …) and `slides`. If it offers `template`, use `default` unless the user asks for another.
4. **Read the `warnings`** and fix every one with `edit_web_slides`: text that does not fit, a field that was left out, slides with the same title.
5. **Answer briefly**: the file name, the number of slides, the storyline in a sentence. No link: the chat shows the deck.

## Only on the web: transitions and step-by-step content

- `transition` (for the deck): `fade` (default), `slide` or `none`.
- `reveal: true` on a slide: its parts (cards, steps, bullets, metrics, rows of an agenda, funnel stages, callouts) appear one after another while presenting, with a click or the arrow key. Use it where the presenter talks the audience through the parts: a process, a build-up, a question and its answer. Set it on a few slides, not on the whole deck, unless the user asks for that (`reveal: true` for the deck).

Readers who look through the deck, and people who prefer less motion, see everything at once.

## Shapes on the web

A web deck draws the shape types named under "Shapes: the free canvas" below, except `cube`. Do not use `cube` or any other PowerPoint preset name: it would show as a plain rectangle.

## Changing a deck: `edit_web_slides`

Give the `filename` and any of:

- `changes`, applied in order: `{"op":"update","slide":3,"set":{"title":"…"}}` (named fields only; `null` removes one), `{"op":"replace","slide":3,"with":{…}}`, `{"op":"insert","after":4,"slide":{…}}` (`after: 0` = first), `{"op":"delete","slide":5}`, `{"op":"move","slide":6,"to":2}`. Numbers count from 1, as the deck stands after the operations before.
- `edits`: exact text replacements; each `oldText` occurs once in the deck.
- `set`: `title`, `footer`, `slideNumbers`, `aspectRatio`, `transition`, `reveal`.

All apply or none. Without the slides at hand, read them with `chat_artifacts_read`. Never write the whole deck again for a change.

<!-- include-sections pptx | What a good slide looks like | Slides | Shapes: the free canvas | Design rules | Quality checklist -->
