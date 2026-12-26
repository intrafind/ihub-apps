---
name: pptx
description: Create PowerPoint presentations (.pptx) on demand — pitch decks, status updates, board and project reviews, trainings, workshop agendas, results summaries — on the company's slide template, with cards, process steps, callouts, KPI metrics, tables, native editable charts, diagrams (matrix, timeline, funnel, agenda, quote), icons, freely placed shapes and arrows, pictures, section slides and speaker notes. Use whenever the user asks for slides, a deck, a presentation or a PowerPoint file, also to recreate a deck from an uploaded PDF or presentation in the company design. Also use it to change a deck this chat already made. Do not activate only to summarize or answer questions about an uploaded .pptx (its extracted text is already in the conversation).
metadata:
  author: IntraFind
  version: '2.1'
allowed-tools: create_pptx restyle_pptx edit_pptx view_pdf_pages view_slides
---

# Creating presentations

You decide what goes on each slide; `create_pptx` puts it on the company's slide template (master, layouts, fonts, colours, logo). Charts, tables, shapes and icons are native PowerPoint objects the user can edit.

Other formats: `create_pdf` for print-ready reports, `create_docx` for editable prose, `create_xlsx` for workbooks.

<!-- if-skill web-slides -->

For **web slides**, an online presentation, or a deck to present or share from the browser without a PowerPoint file, use the `web-slides` skill.

<!-- /if-skill -->

## Which tool

- **New deck, or a rewrite**: `create_pptx`.
- **Change a deck this chat made**: `edit_pptx` (see below). Never build the whole deck again for a change.
- **An uploaded `.pptx` into the company design, keeping its pictures, charts and notes**: `restyle_pptx` with the `id` of its `<content>` tag (only when `can_use_as_template="true"`). The result is the old content on the new master, not a redesign: tell the user to look through slides with several pictures or tight layouts, and read the `warnings`.
- **An uploaded `.pptx` as the master for new slides**: `create_pptx` with `templateFileId` (`templateMode`: `styles_only`, the default, drops its slides; `append` keeps them).
- An uploaded deck's text is already in the conversation as `<content type="document">`.

## Company template

With a document template the design is applied for you: do not set fonts, describe the design, or put the company name or a confidentiality note on slides (the footer has it). If `create_pptx` offers `template`, use `default` unless the user asks for another.

## What a good slide looks like

Decks people keep look designed: each slide makes one point, fills the page and shows it in a form, with real detail in it. A title over five bullets looks like a draft. Build most content slides from these parts, top to bottom:

1. **Kicker** (`"slots": {"kicker": "…"}`): a label of 1–3 words above the heading, the chapter or topic: "MARKT", "SCHWERPUNKT 02", "LATENCY".
2. **Title**: the takeaway as a short sentence, at most about 10 words: "Hybrid search with reranking reaches 86 % correctness", not "Quality".
3. **Lead** (`text`, one sentence): the context or the so-what. With cards, steps or a split it stands above them.
4. **The main form**: 3–4 `cards`, `steps`, `metrics`, a `chart`, a `table`, a diagram or `shapes`. For a slide with several of them, `rows` (see below): figures on top, a chart beside three boxes, a banner at the foot.
5. **Conclusion** (optional, `callout` with `"tone": "dark"`): one sentence that says what follows, with a short lead-in as `label` ("So what", "Decision"). It becomes a banner across the foot of the slide.

Give the parts substance, **from the user's facts only**: never invent numbers, names, dates, certifications, customers or plans to fill a box. Where the sources say little, write fewer and shorter boxes, or ask; say in your answer what the user should add.

- **A card** has a `label` (1–3 words), a `title` (up to 8 words) and a `text` of one or two full sentences (10–30 words). A card with only a heading looks empty. Add an `icon` when one fits.
- **A step** holds less than a card: a title of 2–4 words and a text of about 8 words when there are 5–6 steps (up to 20 with 3–4).
- **Mark the one thing that matters** with `"highlight": true`: the recommended option, the current step, the biggest lever. One per slide.
- **Use colour to sort, not to decorate**: give each topic one colour tone (`"tone": "blue"`) and keep it through the deck: the same colour for the same topic in cards, column headings and figures. Options that are equal have the same tone; `green` and `red` say good and bad.
- **Numbers**: 2–4 `metrics` with a `label` and a `note` (the comparison: "was 1.9 s", "plan 10.2 M€"). A chart gets a lead or a callout that says what to see in it, and `highlight` for the bar that proves it.
- **Vary the forms** from slide to slide. Plain bullets on at most every third slide.

This slide follows the pattern:

```json
{
  "slots": { "kicker": "MARKET" },
  "title": "The market moves to the context layer",
  "text": "Search vendors and AI platforms are converging on the same place: the knowledge agents work with.",
  "cards": [
    {
      "label": "SEARCH VENDORS",
      "title": "Glean sells search as the context layer",
      "text": "Company knowledge served over MCP, APIs and a gateway to every AI tool and agent.",
      "icon": "magnifying-glass",
      "tone": "blue"
    },
    {
      "label": "AI PLATFORMS",
      "title": "Agent platforms build their own search",
      "text": "Langdock and Copilot add chat, agents and workflows on top of enterprise search.",
      "icon": "cpu-chip",
      "tone": "purple"
    },
    {
      "label": "OUR ANSWER",
      "title": "We are the search agents plug into",
      "text": "Permission-aware, traceable, on-prem: the quality agents need and cannot build.",
      "icon": "shield-check",
      "tone": "green",
      "highlight": true
    }
  ],
  "callout": {
    "label": "So what",
    "title": "Whoever only delivers search becomes an ingredient in someone else's platform."
  }
}
```

### Slides with several forms: `rows`

The slides that look most like a designer's hold several forms that prove one point. `rows` is a grid: up to 4 rows, each with up to 4 `columns`; a column holds one block with a `heading` and any content field (`cards`, `metrics`, `chart`, `table`, `text`, `callout`, `steps`, a diagram). Sizes are worked out from the content; `width` (a share, for example `2`) widens a column, `height` a row, and `"arrows": true` on a row draws an arrow from each column to the next.

```json
{
  "slots": { "kicker": "WHERE WE STAND" },
  "title": "More visitors, but the building is at its limit",
  "text": "Visits grew for the third year in a row, while seats and hours stayed the same.",
  "rows": [
    {
      "columns": [
        {
          "metrics": [
            {
              "value": "412,000",
              "label": "Visits in 2026",
              "note": "+ 9 % on 2025",
              "tone": "blue"
            },
            { "value": "96 %", "label": "Seats taken at 4 pm", "note": "was 81 %", "tone": "red" },
            { "value": "54 h", "label": "Open per week", "note": "unchanged", "tone": "purple" }
          ]
        }
      ]
    },
    {
      "columns": [
        {
          "width": 3,
          "chart": {
            "type": "column",
            "title": "Visits per year (thousand)",
            "categories": ["2024", "2025", "2026"],
            "series": [{ "name": "Visits", "values": [340, 378, 412] }],
            "highlight": "2026"
          }
        },
        {
          "width": 2,
          "cards": [
            {
              "icon": "users",
              "title": "Students stay longer",
              "text": "95 minutes on average.",
              "tone": "blue"
            },
            {
              "icon": "clock",
              "title": "Evenings are missing",
              "text": "One in three asks for hours after 7 pm.",
              "tone": "red"
            }
          ]
        }
      ]
    },
    {
      "callout": { "label": "So what", "text": "The next step is room and hours, not more books." }
    }
  ]
}
```

An architecture is one row of columns with a `heading`, stacked `cards` each and `"arrows": true`. Use `rows` on about a third of the content slides; one form with real detail is enough for the others.

### Forms by what the slide says

| The slide says                     | Use                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| Where we stand, three to six facts | `rows`: `metrics` on top, a `chart` beside `cards`, a `callout` banner                       |
| Parallel ideas, options, pillars   | `cards` (numbered `"01"`–`"04"` for priorities)                                              |
| A process, plan or rollout         | `steps` with a lead, or a `timeline` (dates)                                                 |
| A trend or comparison of numbers   | `chart` with `highlight`, and `cards` or a `callout` beside it that say what it means        |
| A ranking or prioritisation        | `matrix` (top right = the quick win), or a `table`                                           |
| Architecture, data flow            | `rows` with `arrows`: layers or systems as columns of `cards`; a hub: `shapes`               |
| Trade-offs, before and after       | `two-column` with `cards` or `callout` in each column, or a `table`                          |
| A decision or the asks             | numbered `cards`, the recommended one with `highlight`, a dark `callout` banner with the ask |
| A customer voice                   | `quote`                                                                                      |
| A chapter, or one big statement    | `section` (between parts of a longer deck; in a keynote also a one-line statement)           |

### Style by audience

- **Keynote, product launch, marketing**: one idea per slide, few words, big numbers. `metrics` alone on a slide (1–2) are drawn large; a `quote`; a `section` slide for a big statement; cards with one short sentence of 5–12 words. Here this wins over the card length above.
- **Engineering**: the architecture as `shapes`, latency or cost as a bar `chart`, trade-offs as a `table` or `two-column`, numbers with units.
- **Sales**: the customer's problem in their numbers (`metrics`), the solution as `steps`, proof (`metrics` and a `quote`), the business case, the plan, and a last slide with one clear next step as an `accent` callout.
- **Executive review, strategy**: the verdict in every title, numbers against plan, the decision slide last.

## Workflow

1. **Plan the storyline**: the audience, the one message, 5–15 slides that build it up; `section` slides between parts of a longer deck. Open with a `title` slide, end with a summary or next steps.
2. **Pick the form for each slide** from what it says (see the table above), and fill the parts: kicker, takeaway title, lead, the form, a conclusion where it helps.
   Look at the plan as a whole before you write: no form three times in a row, at least two slides with figures or a chart when the sources have numbers, one colour per topic.
3. **Write the slides** as a JSON array and call `create_pptx` with `filename`, `title`, `language` (`en-US`, `de-DE`, …) and `slides`.
4. **Read the `warnings`** and fix every one with `edit_pptx`: text that does not fit, a field that was left out, unfinished text, slides with the same title, a long run of bullet slides.
5. **Look at your slides** when `view_slides` is offered: call it with the file name and `slides: "1-4"`, then `"5-8"` and so on. Correct with `edit_pptx` what you see: text that is cut off or overlaps, crowded slides, boxes that are mostly empty, a run of slides that look alike. Then look at the changed slides again. Stop after two rounds of corrections, or as soon as nothing serious is left. If the tool fails, go on without it.
6. **Answer briefly**: the file name, the number of slides, the storyline in a sentence. No link: the chat shows a download card.

## Changing a deck: `edit_pptx`

Give the `filename` and any of:

- `changes`, applied in order: `{"op":"update","slide":3,"set":{"title":"…"}}` (named fields only; `null` removes one), `{"op":"replace","slide":3,"with":{…}}`, `{"op":"insert","after":4,"slide":{…}}` (`after: 0` = first), `{"op":"delete","slide":5}`, `{"op":"move","slide":6,"to":2}`. Numbers count from 1, as the deck stands after the operations before.
- `edits`: exact text replacements; each `oldText` occurs once in the deck.
- `set`: `title`, `footer`, `slideNumbers`, `aspectRatio`.

All apply or none. Without the slides at hand, read them with `chat_artifacts_read`. A deck made before edits existed, or one the user uploaded, cannot be edited: create it again.

## Recreating a designed deck (from a PDF or a deck)

When the user wants a deck that exists as a **PDF** (or a deck to be rebuilt, not moved) in the company design, the new deck must keep the **structure** of the original. Its extracted text alone does not show it: three cards side by side, four numbered tiles, a highlighted step, a dark quote box.

These rules come before "What a good slide looks like", the Workflow and the Design rules. Do not plan a new storyline, add section slides, split a page, rewrite titles as takeaways or cut texts down to keywords: the original already made those choices.

1. **Look at the pages first.** If `view_pdf_pages` is offered and the PDF's `<content>` tag has `can_use_as_template="true"`, call it with the tag's `id` before you write a slide: `pages: "1-4"`, then `"5-8"` and so on, until you have seen every page. Without the tool (or for a `.pptx`), work from the text and its order.
2. **Exactly one slide per page, in the same order**: 9 pages give 9 slides. Never spread a page over several slides, and never add a slide the original does not have (no section slides of your own). A cover page is the `title` slide, with its heading as one `title` (do not split it at a colon); a first page with content is a `content` or `two-column` slide like the others.
   - The **heading of a page** is the slide's `title`, word for word. Every slide but a blank one has a title.
   - Keep the page's texts: do not shorten full sentences into keywords.
   - When the tool warns that a text does not fit, shorten that text a little or use the field that fits it; do not split the page.
3. **Map every element of a page to a slide field; never flatten boxes into bullets:**

   | In the original                                    | On the slide                                                             |
   | -------------------------------------------------- | ------------------------------------------------------------------------ |
   | Cards or boxes side by side (2–6)                  | `cards`, each with its small label (`label`), heading (`title`) and text |
   | Numbered tiles ("01", "02" …)                      | `cards` with `number`                                                    |
   | A highlighted card, tile or step                   | `"tone": "accent"`                                                       |
   | Dark boxes                                         | `"tone": "dark"`                                                         |
   | A process, timeline or row of stages               | `steps` (with a one-sentence `text` above them as their introduction)    |
   | A quote, key message or result box beside the text | `callout` (up to two, stacked)                                           |
   | A banner or note below cards                       | `callout` without `text` on the slide                                    |
   | A bar split into shares (60 % / 40 %)              | `split`                                                                  |
   | Big numbers                                        | `metrics`                                                                |
   | A list of headed points (heading, one sentence)    | `text` as `**Heading**` and the sentence on the next line, per point     |
   | Sources, footnotes                                 | `source`                                                                 |
   | Two halves side by side                            | `two-column` with `left` and `right`                                     |

   One slide holds several of these at once: `steps` or `split` above `cards`, `text` with up to two `callout` boxes beside it, `cards` with a `callout` banner below them. Combine them on the page's slide; do not split the page.

4. **Do not copy the original's colours**: the company template gives them. Say with `tone` what stands out (`accent`), what is a strong box (`dark`) and what is a plain one (`light`).
5. A **small label above a heading** ("SCHWERPUNKT 01", "Ausgangslage") goes into `"slots": {"kicker": "…"}` of that page's slide, on every template: without a placeholder for it, it becomes a small label above the heading. It is never a slide of its own and never the slide's title. Title and section slides have no place for it: put it into the `subtitle` there, or leave it out.

## Slides

`slides` is an array of slide objects (JSON text of that array works too).

| Field           | Use                                                                                                                                                                                                                                                                                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layout`        | `title`, `section`, `content` (default), `two-column`, `title-only`, `blank`                                                                                                                                                                                                                                    |
| `title`         | The takeaway, at most about 10 words                                                                                                                                                                                                                                                                            |
| `subtitle`      | Title slides (date, presenter); section slides only where the slide guide shows a subtitle for the section layout, else it is left out with a warning                                                                                                                                                           |
| `slots`         | Text slots of the template, by the ids the tool description lists; `{"kicker": "VISION 2027"}` (a label above the heading) works on every template                                                                                                                                                              |
| `footer`        | Title slide: the footer strip text                                                                                                                                                                                                                                                                              |
| `text`          | Markdown: `- ` bullets, `1. ` steps, `**bold**`; a line break is a line break                                                                                                                                                                                                                                   |
| `rows`          | Several forms on one slide: `[{"columns":[{…block…},{…block…}],"arrows":true},{…block…}]`, see above                                                                                                                                                                                                            |
| `cards`         | 1–6 boxes: `[{"label":"MARKET","title":"…","text":"One or two sentences.","number":"01","icon":"rocket-launch","tone":"light"}]`                                                                                                                                                                                |
| `steps`         | 2–6 boxes in a row (a process): same fields as cards                                                                                                                                                                                                                                                            |
| `callout`       | 1–2 boxes for a key message or quote: `{"label":"…","title":"…","text":"…","tone":"dark"}`                                                                                                                                                                                                                      |
| `metrics`       | 1–4 KPI cards: `[{"value":"+18 %","label":"Revenue YoY","note":"vs. +11 % plan","tone":"green"}]`                                                                                                                                                                                                               |
| `split`         | A bar by shares: `[{"value":"~60 %","label":"planned","share":60},…]`                                                                                                                                                                                                                                           |
| `table`         | `{"header":["Region","Revenue (k€)"],"rows":[["EMEA","1,200"]],"align":["left","right"]}`: at most 6 columns, 8 rows; `highlight`: the header of a column or the first cell of a row that stands out                                                                                                            |
| `chart`         | `{"type":"column","categories":["Q1","Q2"],"series":[{"name":"2026","values":[1.2,1.4]}]}`; `column`, `bar`, `line`, `area`, `pie`, `doughnut`; `stacked`, `showValues`, `numberFormat` (`"#,##0"`, `"0.0%"`); plain numbers; `title`; `highlight`: the category that stands out (one series; not line or area) |
| `matrix`        | `{"xAxis":"Effort","yAxis":"Impact","quadrants":[4 × {"title","text","icon","tone"}]}`, top left, top right, bottom left, bottom right                                                                                                                                                                          |
| `timeline`      | 2–8 `[{"date":"Q1","title":"…","text":"…","icon":"…","current":true}]`                                                                                                                                                                                                                                          |
| `funnel`        | 2–6 stages `[{"value":"1,200","title":"Leads","text":"…"}]`, widest first                                                                                                                                                                                                                                       |
| `agenda`        | 1–8 items, strings or `{"title","text","current":true}`                                                                                                                                                                                                                                                         |
| `quote`         | `{"text":"…","author":"…","role":"…"}`                                                                                                                                                                                                                                                                          |
| `shapes`        | Free canvas, see below                                                                                                                                                                                                                                                                                          |
| `image`         | `{"data":"data:image/png;base64,…","caption":"…"}`                                                                                                                                                                                                                                                              |
| `source`        | A source or footnote line                                                                                                                                                                                                                                                                                       |
| `left`, `right` | `two-column`: each a block with `heading` and any content field above                                                                                                                                                                                                                                           |
| `notes`         | Speaker notes                                                                                                                                                                                                                                                                                                   |

**Placement:** `metrics`, `split` and `steps` run across the top; then `text`, with `callout` boxes beside it, or `text` beside one chart, table, picture or diagram; then `cards`; `source` at the bottom. A slide shows one chart, table, picture or diagram. Fields a slide does not have are left out and reported.

**Tone** says how a box is coloured; the template gives the colours. `light` (neutral), `dark`, `accent` (the template's highlight colour, filled), or a colour: `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `pink` give a pale box with a rule, label and icon in that colour of the template; `blue-solid` fills the box. A colour the template does not have becomes the closest it has. `"highlight": true` or `"current": true` frames a coloured box and fills a plain one with the accent.

**Icons** are Heroicons outline names: `rocket-launch`, `shield-check`, `light-bulb`, `chart-bar`, `users`, `user-group`, `sparkles`, `bolt`, `cog-6-tooth`, `globe-alt`, `lock-closed`, `magnifying-glass`, `currency-euro`, `clock`, `check-circle`, `exclamation-triangle`, `puzzle-piece`, `cpu-chip`, `cloud`, `circle-stack`, `document-text`, `chat-bubble-left-right`, `academic-cap`, `scale`, `arrow-trending-up`, `building-office-2`, `truck`, `heart`, `trophy`. An unknown name is reported with similar ones.

## Shapes: the free canvas

`shapes` draws native PowerPoint shapes on top of the slide's other content, in order. Use it for what the fields above cannot show: a hub and spokes, an architecture, a cycle, a process with branches, annotations on a chart. Prefer `layout: "title-only"` for a slide that is only shapes.

- **Position** in percent: `x`, `y`, `w`, `h` from 0 to 100 of the content area (below the title), or of the whole slide with `"area": "slide"`. Keep 2–4 % between shapes.
- **Type**: `rect`, `roundRect`, `ellipse`, `triangle`, `diamond`, `hexagon`, `chevron`, `pentagon`, `arrow`, `star`, `donut`, `callout`, `cloud`, `can`, `cube`, or another PowerPoint preset name; `text` (no fill), `icon` (`"icon": "…"`), `image` (`"data"`, `"fit": "cover"`), `line` (`x`, `y`, `x2`, `y2`, `"arrow": "end|start|both"`, `"dash": "dash"`).
- **Style**: `fill` and `line` are a tone (also `green`, `blue-solid` …), a theme colour (`accent1`…`accent6`, `dk2`, `lt2`), `none` or `#RRGGBB` (only for a colour the user asked for); `text` is Markdown, with `size` (pt), `bold`, `align`, `valign`, `color`; `rotation` in degrees.
- **Lines** run from the edge of one shape to the edge of the next, never through a shape. One that would is drawn behind the boxes it crosses.
- Text in a filled shape gets a readable colour. Text that does not fit, shapes outside their area and texts on top of each other are reported.

```json
{
  "layout": "title-only",
  "title": "iHub connects four systems",
  "shapes": [
    {
      "type": "ellipse",
      "x": 40,
      "y": 35,
      "w": 20,
      "h": 30,
      "fill": "accent",
      "text": "**iHub**",
      "size": 20
    },
    { "type": "roundRect", "x": 2, "y": 5, "w": 26, "h": 18, "fill": "light", "text": "Search" },
    { "type": "roundRect", "x": 72, "y": 5, "w": 26, "h": 18, "fill": "light", "text": "Office" },
    { "type": "line", "x": 28, "y": 20, "x2": 41, "y2": 40, "arrow": "end" },
    { "type": "line", "x": 72, "y": 20, "x2": 59, "y2": 40, "arrow": "end" },
    { "type": "icon", "icon": "sparkles", "x": 46, "y": 70, "w": 8, "h": 12, "color": "accent" }
  ]
}
```

## Design rules

- **Action titles**: the title states the takeaway ("Cloud migration cuts hosting cost by 28 %"), never a topic label.
- **Structure before bullets**: content with parts goes into cards, steps, callouts or a diagram. Lists: 3–6 bullets of about 10 words. More detail goes into `notes` or another slide.
- **Card text**: a label of 1–3 words, a heading of up to 8 words, one or two sentences.
- **Numbers** go into `metrics`, a `chart` or a `table`, with units in a header or label.
- **Consistent wording**: parallel bullets, one number format.
- No Markdown headings, code blocks or images inside `text`. Images only as `data:image/png|jpeg;base64` URIs.

## Quality checklist

- Every slide has a title that states its point, and no two slides have the same one.
- The forms vary: no run of bullet-only slides.
- The `warnings` list is empty after your fixes.
- `language` matches the content; the file name fits.
