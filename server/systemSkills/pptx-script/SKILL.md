---
name: pptx-script
description: Create PowerPoint presentations (.pptx) by writing a PptxGenJS script that places every text, shape, table, chart and picture freely — for designed decks whose layout the regular slide fields cannot express. Use when the user asks for slides, a deck or a presentation and this skill is enabled. Do not activate only to summarize or answer questions about an uploaded .pptx.
metadata:
  author: IntraFind
  version: '0.1'
allowed-tools: create_pptx_script
---

# Presentations from a PptxGenJS script

You write JavaScript that builds the deck with PptxGenJS 4; `create_pptx_script` runs it and gives the user the file. You place everything yourself, so you also own the layout: nothing is moved or shrunk for you.

## The script

- It is the body of an `async` function. In scope: `pres` (the presentation, already sized to the company template) and `brand`. Nothing else: no `require`, `import`, files, network, `setTimeout` loops or `eval`.
- `brand.slide.width` × `brand.slide.height`: the slide in inches (13.333 × 7.5 for 16:9). All positions and sizes are inches.
- `brand.colors`: the template's theme colours as hex **without `#`** (`dk1`, `lt1`, `dk2`, `lt2`, `accent1` … `accent6`). `brand.tones.light|dark|accent`: a `fill` and the readable `text` colour on it. `brand.muted`: grey text. `brand.fonts.heading`, `brand.fonts.body`.
- Do not call `pres.writeFile()` or `pres.write()`: the deck is saved for you.
- `console.log` output comes back in `log`; a failing script returns its error and line. Fix it and call the tool again with the whole corrected script, under the same `filename`.

## PptxGenJS traps

- **Colours**: six hex digits, no `#`, never eight digits (no alpha in the string). Transparency is `transparency: 0–100` in a fill.
- **Option objects are changed by PptxGenJS.** Build a new object for every call (a function that returns the options), never reuse one object for two shapes.
- **Shapes**: `slide.addShape(pres.ShapeType.roundRect, { x, y, w, h, fill: { color }, line: { color, width }, rectRadius: 0.1 })`. Lines: `pres.ShapeType.line` with `line: { color, width, endArrowType: 'triangle' }`; a line going up or left needs `flipV` / `flipH`, never a negative `w` or `h`.
- **Shadows**: `shadow: { type: 'outer', blur: 3, offset: 2, angle: 45, color: '000000', opacity: 0.2 }`; `offset` and `blur` must not be negative.
- **Text**: `slide.addText(text or runs, { x, y, w, h, fontFace, fontSize, color, bold, align, valign, margin })`. Runs: `[{ text: 'Bold', options: { bold: true, breakLine: true } }, { text: 'normal' }]`. Bullets: `options: { bullet: true }` per run, `{ bullet: { type: 'number' } }` for numbers; `paraSpaceAfter` for spacing. `fit: 'shrink'` only takes effect when PowerPoint opens the file: size text so it fits.
- **How much text fits**: a line holds about `w × 144 / fontSize` characters, a line is `fontSize × 1.2 / 72` inches high. Check every box before you write it.
- **Tables**: `slide.addTable(rows, { x, y, w, colW: [...], fontSize, border: { type: 'solid', color, pt: 0.5 } })`; `rows` is an array of arrays of `{ text, options: { bold, fill: { color }, color, align } }`. Give `colW` so the widths add up to `w`.
- **Charts**: `slide.addChart(pres.ChartType.bar, [{ name, labels: [...], values: [...] }], { x, y, w, h, barDir: 'col', chartColors: [hex, …], showValue: true, catAxisLabelFontSize: 12, valAxisLabelFontSize: 12 })`. Stacked: `barGrouping: 'stacked'`, and then no `dataLabelPosition: 'outEnd'`. Charts stay native and editable: never draw a chart from shapes.
- **Images**: only `data: 'image/png;base64,…'` (no `path`, no URLs). Keep the aspect ratio: give `w` and `h` in the image's ratio, or `sizing: { type: 'cover', w, h }`.
- **No gradients**: PptxGenJS cannot write gradient fills; use flat fills.
- **Speaker notes**: `slide.addNotes('…')`.

## Design

- One message per slide; the title states the takeaway, at most about 8 words, at 28–36 pt in `brand.fonts.heading`.
- A grid: margins of 0.5–0.6 in, the same left edge for titles and content on every slide, 0.2–0.3 in gaps.
- Body text at least 14 pt, never under 10 pt. At most 6 bullets of about 10 words.
- Colours from `brand` only, unless the user asks: `dk2` or `dk1` for text, one accent colour for what stands out, `tones` for boxes. Text on a fill uses the tone's `text` colour.
- Give each slide a visual: cards, a process, a chart, a table, a diagram of shapes and arrows. Vary the layouts; never the same bullet slide twice in a row.
- A title slide first, a summary or next steps last.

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

## After the tool returns

Read the `warnings`: a shape beyond the slide, text under 10 pt, unfinished text. Fix the script and call the tool again. Then answer briefly: the file name, the number of slides and the storyline in one sentence. No link: the chat shows a download card.
