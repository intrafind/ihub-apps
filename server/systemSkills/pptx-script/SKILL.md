---
name: pptx-script
description: Create PowerPoint presentations (.pptx) by writing a PptxGenJS script that places every text, shape, table, chart and picture freely — for designed decks whose layout the regular slide fields cannot express. Use when the user asks for slides, a deck or a presentation and this skill is enabled. Do not activate only to summarize or answer questions about an uploaded .pptx.
metadata:
  author: IntraFind
  version: '0.3'
allowed-tools: create_pptx_script view_slides
---

# Presentations from a PptxGenJS script

You write JavaScript that builds the deck with PptxGenJS 4; `create_pptx_script` runs it and gives the user the file. You place everything yourself, so you also own the layout: nothing is moved or shrunk for you.

## The script

- It is the body of an `async` function. In scope: `pres` (the presentation, already sized to the company template) and `brand`. Nothing else: no `require`, `import`, files, network, `setTimeout` loops or `eval`.
- `brand.slide.width` × `brand.slide.height`: the slide in inches, from the template (13.333 × 7.5 for a standard 16:9, but a template can differ). Read them; never write sizes for 13.333 × 7.5 by hand. All positions and sizes are inches.
- `brand.colors`: the template's theme colours as hex **without `#`** (`dk1`, `lt1`, `dk2`, `lt2`, `accent1` … `accent6`). `brand.tones.light|dark|accent`: a `fill` and the readable `text` colour on it. `brand.muted`: grey text. `brand.fonts.heading`, `brand.fonts.body`.
- Do not call `pres.writeFile()` or `pres.write()`: the deck is saved for you.
- `console.log` output comes back in `log`; a failing script returns its error and line. Fix it and call the tool again with the whole corrected script, under the same `filename`.

## The company design: `onTemplate`

- **When the deck should be in the company design** (the user's or company's template, a deck for customers, partners or management): set `onTemplate: true`. The slides are moved onto the template's master: its logo, footer, slide numbers and background are added, and your content is scaled into its content area.
  - Then draw **no** footer, logo, slide number, page background or full-slide colour block yourself: the template has them, and yours would be doubled or scaled into the content area.
  - Draw each slide inside **`brand.area`** (`x`, `y`, `w`, `h` in inches): the room between the template's frame, logo and footer. Everything you draw, title included, is scaled into it, so a slide drawn for the full page shrinks and gets wide margins; one drawn inside `brand.area` keeps its size. Label, title, lead and content all go inside it, the title at its top left.
  - The first slide goes onto the template's cover with its picture: only your largest text (the title) and the next smaller one (the subtitle) are kept. Put the deck's title and one subtitle line there, nothing else.
- **`onTemplate: false`** (the default) keeps exactly what you drew: for a deck the user wants in a free design (a keynote look, a dark deck), not in the company template.
- For a deck that must look like the company template slide for slide, `create_pptx` (if offered) is the better tool: it builds on the template's own layouts.

## PptxGenJS traps

- **Colours**: six hex digits, no `#`, never eight digits (no alpha in the string). Transparency is `transparency: 0–100` in a fill.
- **Option objects are changed by PptxGenJS.** Build a new object for every call (a function that returns the options), never reuse one object for two shapes.
- **Shapes**: `slide.addShape(pres.ShapeType.roundRect, { x, y, w, h, fill: { color }, line: { color, width }, rectRadius: 0.1 })`. Lines: `pres.ShapeType.line` with `line: { color, width, endArrowType: 'triangle' }`; a line going up or left needs `flipV` / `flipH`, never a negative `w` or `h`.
- **Shadows**: `shadow: { type: 'outer', blur: 3, offset: 2, angle: 45, color: '000000', opacity: 0.2 }`; `offset` and `blur` must not be negative.
- **Text**: `slide.addText(text or runs, { x, y, w, h, fontFace, fontSize, color, bold, align, valign, margin })`. Runs: `[{ text: 'Bold', options: { bold: true, breakLine: true } }, { text: 'normal' }]`. Bullets: `options: { bullet: true }` per run, `{ bullet: { type: 'number' } }` for numbers; `paraSpaceAfter` for spacing. `fit: 'shrink'` only takes effect when PowerPoint opens the file: size text so it fits.
- **How much text fits**: a line holds about `w × 144 / fontSize` characters, a line is `fontSize × 1.2 / 72` inches high. Check every box before you write it.
- **Tables**: `slide.addTable(rows, { x, y, w, colW: [...], fontSize, border: { type: 'solid', color, pt: 0.5 } })`; `rows` is an array of arrays of `{ text, options: { bold, fill: { color }, color, align } }`. Give `colW` so the widths add up to `w`.
- **Charts**: `slide.addChart(pres.ChartType.bar, [{ name, labels: [...], values: [...] }], { x, y, w, h, barDir: 'col', chartColors: [hex, …], showValue: true, catAxisLabelFontSize: 12, valAxisLabelFontSize: 12 })`. Stacked: `barGrouping: 'stacked'`, and then no `dataLabelPosition: 'outEnd'`. Charts stay native and editable: never draw a chart from shapes.
  - Percentages: give the values as numbers (`61`, not `"61 %"`) and `dataLabelFormatCode: '0"%"'` / `valAxisLabelFormatCode: '0"%"'`; shares between 0 and 1 take `'0%'`.
  - Doughnut and pie: `holeSize: 60`, `showPercent: true`, `showValue: false`, `showLegend: true, legendPos: 'b'`; the share that matters in the accent colour, the rest in `brand.tones.light.fill`.
  - On a dark background: `catAxisLabelColor`, `valAxisLabelColor`, `dataLabelColor` and `legendColor` in a light colour, `valGridLine: { color: '4A4A4A', size: 0.5 }`, or `valAxisHidden: true` with `showValue: true`.
- **Images**: only `data: 'image/png;base64,…'` (no `path`, no URLs). Keep the aspect ratio: give `w` and `h` in the image's ratio, or `sizing: { type: 'cover', w, h }`.
- **No gradients**: PptxGenJS cannot write gradient fills; use flat fills.
- **Speaker notes**: `slide.addNotes('…')`.

## Design

Decks people keep look designed: each slide makes one point, fills the page and shows it in a form, with real detail. A title over bullets looks like a draft.

Use the user's facts only: never invent numbers, names, dates, certifications or plans to fill a box. Where the sources say little, draw fewer and shorter boxes.

- **Anatomy of a content slide**, top to bottom: a small label in capitals above the heading (the chapter or topic, 10–11 pt, accent colour); the title as the takeaway (a short sentence, at most about 10 words, 26–32 pt in `brand.fonts.heading`); one lead sentence (14–16 pt); the main form; often a dark banner at the bottom with the conclusion.
- **Forms**: 3–4 cards (a label, a heading, one or two sentences each, a thin accent rule on top), a row of steps, 2–4 big numbers (36–60 pt) with a label and a comparison ("was 1.9 s"), a native chart with a sentence that says what to see, a table, or a diagram of boxes and arrows. Vary them; plain bullets on at most every third slide.
- **Fill the slide**: the content runs down to about 0.6 in above the bottom edge. Cards share the free height; nothing ends halfway down the page.
- **One highlight per slide**: the recommended option, the current step, the bar that matters, in `brand.tones.accent`; everything else in `light` or `dark`. A chart of one series has one colour, with the highlighted bar in the accent.
- **A grid**: margins of 0.5–0.6 in, the same left edge for titles and content on every slide, 0.2–0.3 in gaps.
- **Text**: body at least 12 pt, never under 10 pt. Check every box with the fit rule above; long German words need more room.
- Colours from `brand` only, unless the user asks: `dk2` or `dk1` for text, `tones` for boxes; text on a fill uses the tone's `text` colour.
- A title slide first, a summary or the next step last.

Use helper functions for repeated parts (a title, a card, a footer), so every slide follows the same grid:

```js
const W = brand.slide.width;
const M = 0.6;
const title = (slide, text) =>
  slide.addText(text, {
    x: M,
    y: 0.35,
    w: W - 2 * M,
    h: 0.9,
    fontFace: brand.fonts.heading,
    fontSize: 30,
    bold: true,
    color: brand.colors.dk2 || '1F2937'
  });
const card = (slide, x, y, w, h, head, body, tone = 'light') => {
  const t = brand.tones[tone];
  slide.addShape(pres.ShapeType.rect, {
    x,
    y,
    w,
    h,
    fill: { color: t.fill },
    line: { color: t.fill }
  });
  slide.addText(
    [
      { text: head, options: { bold: true, fontSize: 16, breakLine: true } },
      { text: body, options: { fontSize: 13 } }
    ],
    {
      x: x + 0.15,
      y: y + 0.15,
      w: w - 0.3,
      h: h - 0.3,
      valign: 'top',
      color: t.text,
      fontFace: brand.fonts.body
    }
  );
};
const s = pres.addSlide();
title(s, 'Three bets carry the 2027 plan');
['Growth', 'Trust', 'Platform'].forEach((head, i) =>
  card(s, M + i * 4.1, 1.6, 3.9, 2.4, head, 'One or two sentences.', i === 1 ? 'accent' : 'light')
);
```

## Look at your slides

When `view_slides` is offered, look at the deck after the `warnings` are fixed: call it with the file name and `slides: "1-4"`, then `"5-8"` and so on. Correct in the script what you see: text that is cut off or overlaps, a line across text, crowded slides, empty areas. Run the corrected script under the same `filename` and look at the changed slides again. Stop after two rounds of corrections, or as soon as nothing serious is left. If the tool fails, go on without it.

## After the tool returns

Read the `warnings`: a shape beyond the slide, text under 10 pt, unfinished text. Fix the script and call the tool again. Then answer briefly: the file name, the number of slides and the storyline in one sentence. No link: the chat shows a download card.
