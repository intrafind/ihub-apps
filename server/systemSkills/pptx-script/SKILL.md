---
name: pptx-script
description: Create PowerPoint presentations (.pptx) by writing a PptxGenJS script that places every text, shape, table, chart and picture freely — for designed decks whose layout the regular slide fields cannot express. Use when the user asks for slides, a deck or a presentation and this skill is enabled. Do not activate only to summarize or answer questions about an uploaded .pptx.
metadata:
  author: IntraFind
  version: '0.5'
allowed-tools: create_pptx_script view_slides
---

# Presentations from a PptxGenJS script

You write JavaScript that builds the deck; `create_pptx_script` runs it and gives the user the file. The script gets a **kit** of designed building blocks in the company's colours. Build every slide from the kit, and draw shapes yourself only for what it does not have.

## The script

- It is the body of an `async` function. In scope: `kit` (the building blocks), `pres` (the PptxGenJS 4 presentation, sized to the company template) and `brand` (its colours and fonts). Nothing else: no `require`, `import`, files, network, `setTimeout` loops or `eval`.
- Do not call `pres.writeFile()` or `pres.write()`: the deck is saved for you.
- `console.log` output comes back in `log`; a failing script returns its error and line. Fix it and call the tool again with the whole corrected script, under the same `filename`.

## The kit

All rectangles are `{ x, y, w, h }` in inches. A block fills the rectangle it gets, picks the text size and warns when something does not fit. So you divide the slide and say what goes where; never compute positions by hand.

**The slide**

- `kit.cover({ title, subtitle })`: the first slide.
- `const { slide, area } = kit.slide({ kicker, title, lead, notes })`: a slide with its header; `area` is the room below it, down to the foot.
- `kit.rows(area, [1, 2, '0.55in'])` and `kit.columns(area, [3, 2])`: divide a rectangle. A number is a share, `'0.55in'` a fixed size. Both return the parts, and parts can be divided again.

**The blocks**, each `kit.<block>(slide, rect, …)`

| Block                              | What it draws                                                                                                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cards(slide, rect, items)`        | 1–8 boxes side by side; in a narrow rectangle stacked with the icon at the left                                                                                              |
| `steps(slide, rect, items)`        | 2–6 boxes in a row with an arrow between them: a process, a pipeline                                                                                                         |
| `box(slide, rect, item)`           | One box: a side note, a key message, a list with a heading                                                                                                                   |
| `metrics(slide, rect, items)`      | Big figures: `[{ value: '96 %', label: 'Seats taken at 4 pm', text: 'was 81 %', tone: 'red' }]`                                                                              |
| `chart(slide, rect, data)`         | A native chart: `{ type, title, categories, values, highlight, format }` or `series: [{ name, values }]`; type `column`, `bar`, `stacked`, `line`, `area`, `doughnut`, `pie` |
| `table(slide, rect, data)`         | `{ header, rows, highlight, widths }`                                                                                                                                        |
| `timeline(slide, rect, items)`     | `[{ date, title, text, tone }]` on a line                                                                                                                                    |
| `banner(slide, rect, item)`        | The bar at the foot with the conclusion: `{ lead: 'So what:', text: '…' }`                                                                                                   |
| `text(slide, rect, value)`         | Plain text, or a list from an array                                                                                                                                          |
| `heading(slide, rect, text, tone)` | A heading above a part; **returns the rectangle below it**                                                                                                                   |
| `arrow(slide, from, to)`           | An arrow from the edge of one box to the edge of another. `cards`, `steps`, `metrics` and `timeline` return the rectangles of their boxes, `box` its own                     |
| `icon(slide, rect, name, tone)`    | One icon                                                                                                                                                                     |
| `source(slide, rect, text)`        | A small source line at the foot of the rectangle                                                                                                                             |

- An **item** of cards, steps and `box`: `{ number, label, title, text, icon, tone, highlight }`, all optional. In `text`, a new line is a new paragraph, `- ` a list item, `**bold**` bold.
- **`tone`**: `light` (neutral), `dark`, `accent` (filled with the template's highlight colour), or `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `pink`: a pale box with a rule, label and icon in that colour of the template; `blue-solid` fills it. A colour the template lacks becomes the closest it has (`brand.hueNames` lists its own).
- **`highlight: true`** frames the one box that matters. In a chart, `highlight: '2026'` colours that bar and turns the others grey; in a table it names the header of a column or the first cell of a row.
- **Icons** are Heroicons outline names or common words: `rocket-launch`, `shield-check`, `light-bulb`, `chart-bar`, `users`, `sparkles`, `bolt`, `cog-6-tooth`, `globe-alt`, `lock-closed`, `magnifying-glass`, `clock`, `check-circle`, `cpu-chip`, `cloud`, `circle-stack`, `document-text`, `key`, `calendar`, `book-open`. Write the name as text in the script, not put together from parts.

```js
kit.cover({ title: 'City Library 2027', subtitle: 'Programme for the council' });

const { slide, area } = kit.slide({
  kicker: 'WHERE WE STAND',
  title: 'More visitors, but the building is at its limit',
  lead: 'Visits grew for the third year in a row, while seats and hours stayed the same.'
});
const [top, main, foot] = kit.rows(area, ['1.35in', 1, '0.55in']);
kit.metrics(slide, top, [
  { value: '412,000', label: 'Visits in 2026', text: '+ 9 % on 2025', tone: 'blue' },
  { value: '96 %', label: 'Seats taken at 4 pm', text: 'was 81 % in 2024', tone: 'red' },
  { value: '54 h', label: 'Open per week', text: 'unchanged since 2019', tone: 'purple' }
]);
const [left, right] = kit.columns(main, [3, 2]);
kit.chart(slide, left, {
  type: 'column',
  title: 'Visits per year (thousand)',
  categories: ['2023', '2024', '2025', '2026'],
  values: [301, 340, 378, 412],
  highlight: '2026'
});
kit.cards(slide, right, [
  { icon: 'users', title: 'Students stay longer', text: '95 minutes on average.', tone: 'blue' },
  {
    icon: 'clock',
    title: 'Evenings are missing',
    text: 'One in three asks for hours after 7 pm.',
    tone: 'red'
  }
]);
kit.banner(slide, foot, {
  lead: 'So what:',
  text: 'the next step is room and hours, not more books.'
});
```

An architecture is three columns with arrows (use a block `{ … }` per slide so names can repeat):

```js
{
  const { slide, area } = kit.slide({
    kicker: 'ARCHITECTURE',
    title: 'One member account connects every service'
  });
  const [l, m, r] = kit.columns(area, 3, 0.7);
  const channels = kit.cards(slide, kit.heading(slide, l, 'Channels', 'blue'), [
    { icon: 'phone', title: 'App', text: 'Search, renew, book rooms', tone: 'blue' },
    { icon: 'globe-alt', title: 'Website', text: 'Catalogue and events', tone: 'blue' }
  ]);
  const core = kit.box(slide, kit.heading(slide, m, 'Core', 'purple'), {
    icon: 'key',
    title: 'Member account',
    text: 'One login for all services.\n- Loans\n- Room bookings\n- Entry after 7 pm',
    tone: 'dark'
  });
  const systems = kit.cards(slide, kit.heading(slide, r, 'Systems', 'green'), [
    { icon: 'circle-stack', title: 'Catalogue', text: '1.4 million titles', tone: 'green' },
    { icon: 'calendar', title: 'Room planner', text: 'Six rooms, two halls', tone: 'green' }
  ]);
  channels.forEach(box => kit.arrow(slide, box, core));
  systems.forEach(box => kit.arrow(slide, core, box));
}
```

## The company design: `onTemplate`

- **When the deck should be in the company design** (the user's or company's template, a deck for customers, partners or management): set `onTemplate: true`. The slides are moved onto the template's master, with its logo, footer, slide numbers and background. Then draw **none** of these yourself. The first slide goes onto the template's cover: only its title and subtitle are kept, so use `kit.cover`.
- **`onTemplate: false`** (the default) keeps exactly what you drew, in the template's colours: for a deck the user wants in a free design.
- For a deck that must follow the template's own layouts slide for slide, `create_pptx` (if offered) is the better tool.
- `kit.slide` keeps to the right area in both cases. If you place shapes yourself, stay inside its `area`, or inside `kit.page` for a slide without a header.

## Drawing yourself: PptxGenJS

Use `pres` and the slide for what the kit does not have: a hub with spokes, a map, a cycle, annotations. Mix both on a slide.

- **Colours**: six hex digits, no `#`, never eight digits (no alpha in the string). Transparency is `transparency: 0–100` in a fill.
- **Option objects are changed by PptxGenJS.** Build a new object for every call (a function that returns the options), never reuse one object for two shapes.
- **Shapes**: `slide.addShape(pres.ShapeType.roundRect, { x, y, w, h, fill: { color }, line: { color, width }, rectRadius: 0.1 })`.
- **Lines**: `slide.addShape(pres.ShapeType.line, { x, y, x2, y2, line: { color, width, endArrowType: 'triangle' } })`, from point to point. A line runs from the edge of one box to the edge of the next, never through a box; `kit.arrow` does that for two boxes.
- **Shadows**: `shadow: { type: 'outer', blur: 3, offset: 2, angle: 45, color: '000000', opacity: 0.2 }`; `offset` and `blur` must not be negative.
- **Text**: `slide.addText(text or runs, { x, y, w, h, fontFace, fontSize, color, bold, align, valign, margin })`. Runs: `[{ text: 'Bold', options: { bold: true, breakLine: true } }, { text: 'normal' }]`. Bullets: `options: { bullet: true }` per run, never a typed "•"; `{ bullet: { type: 'number' } }` for numbers; `paraSpaceAfter` for spacing. `fit: 'shrink'` only takes effect when PowerPoint opens the file: size text so it fits.
- **How much text fits**: a line holds about `w × 144 / fontSize` characters, a line is `fontSize × 1.2 / 72` inches high. Check every box before you write it.
- **Tables**: `slide.addTable(rows, { x, y, w, colW: [...], fontSize, border: { type: 'solid', color, pt: 0.5 } })`; `rows` is an array of arrays of `{ text, options: { bold, fill: { color }, color, align } }`. Give `colW` so the widths add up to `w`.
- **Charts**: `slide.addChart(pres.ChartType.bar, [{ name, labels: [...], values: [...] }], { x, y, w, h, barDir: 'col', chartColors: [hex, …], showValue: true, catAxisLabelFontSize: 12, valAxisLabelFontSize: 12 })`. Stacked: `barGrouping: 'stacked'`, and then no `dataLabelPosition: 'outEnd'`. Charts stay native and editable: never draw a chart from shapes.
  - Percentages: give the values as numbers (`61`, not `"61 %"`) and `dataLabelFormatCode: '0"%"'` / `valAxisLabelFormatCode: '0"%"'`; shares between 0 and 1 take `'0%'`.
  - Doughnut and pie: `holeSize: 60`, `showPercent: true`, `showValue: false`, `showLegend: true, legendPos: 'b'`; the share that matters in `brand.highlight`, the rest in greys.
  - On a dark background: `catAxisLabelColor`, `valAxisLabelColor`, `dataLabelColor` and `legendColor` in a light colour, `valGridLine: { color: '4A4A4A', size: 0.5 }`, or `valAxisHidden: true` with `showValue: true`.
- **Images**: only `data: 'image/png;base64,…'` (no `path`, no URLs). Keep the aspect ratio: give `w` and `h` in the image's ratio, or `sizing: { type: 'cover', w, h }`.
- **No gradients**: PptxGenJS cannot write gradient fills; use flat fills.
- **Speaker notes**: `slide.addNotes('…')`.

- `brand` for your own shapes: `brand.colors` (theme colours as hex **without `#`**: `dk1`, `lt1`, `dk2`, `lt2`, `accent1` … `accent6`; **`accent1` of a template can be a grey**, so take `brand.highlight` for what stands out), `brand.tones` and `brand.hues` by name, each `{ fill, text, label, rule }` (`brand.hues.blue.solid` for the filled one; `brand.hues` is empty when the template has only greys, `kit.tone` always gives colours), `brand.muted`, `brand.fonts.heading`, `brand.fonts.body`, `brand.slide` (`width`, `height`). `kit.tone('blue')` gives the same by any tone name.

## Design

Decks people keep look designed: each slide makes one point, fills the page and shows it in a form, with real detail. A title over bullets looks like a draft.

Use the user's facts only: never invent numbers, names, dates, certifications or plans to fill a box. Where the sources say little, draw fewer and shorter boxes.

- **Header**: a kicker of 1–3 words (the chapter or topic), the title as the takeaway (a short sentence, at most about 10 words), one lead sentence.
- **Prove the point in two or three ways** on the main slides: figures on top, a chart beside three short boxes, a banner with the conclusion. One form with real detail is enough for the others.
- **Text in boxes**: a title of 2–8 words and one or two sentences of 8–25 words, or 2–4 list items. A box with only a heading looks empty.
- **Vary the forms** from slide to slide, no form three times in a row; plain text on at most every third slide.
- **Fill the slide**: divide the whole `area`. If the tool says that boxes have little text for their room, give them a smaller row and add what proves the point.
- **Colour sorts, it does not decorate**: one colour per topic, the same through the deck; `green` and `red` say good and bad; equal options look equal. One highlight per slide.
- Start with `kit.cover`, end with a summary, a decision or the next step.

## Look at your slides

When `view_slides` is offered, look at the deck after the `warnings` are fixed: call it with the file name and `slides: "1-4"`, then `"5-8"` and so on. Correct in the script what you see: text that is cut off or overlaps, a line across text, crowded slides, empty areas. Run the corrected script under the same `filename` and look at the changed slides again. Stop after two rounds of corrections, or as soon as nothing serious is left. If the tool fails, go on without it.

## After the tool returns

Read the `warnings`: text that does not fit, a line across a text, empty room, text that cannot be read, a shape beyond the slide, unfinished text. Fix each one in the script and call the tool again. Then answer briefly: the file name, the number of slides and the storyline in one sentence. No link: the chat shows a download card.
