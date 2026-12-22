// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedString } from '../../../utils/localize.js';

/**
 * What the model is told about the slide template: which text slots a slide
 * can fill besides its title and content, where each one is, how much text
 * fits, and what the slide types (`layout` values) offer. Built from the
 * analysis of the template (`analyzePowerpointTemplate`), so the model fills
 * what the template has and puts nothing where it has no place.
 */

const KIND_LAYOUT_VALUE = {
  title: 'title',
  section: 'section',
  content: 'content',
  twoColumn: 'two-column',
  titleOnly: 'title-only',
  blank: 'blank'
};

const KIND_ORDER = ['title', 'section', 'content', 'twoColumn', 'titleOnly'];

const TEXT = {
  en: {
    intro:
      'The slide template has text slots besides title and content. Fill them with the slide field "slots", an object of text by slot id, and use only these ids:',
    introDefault: name =>
      `The default template "${name}" has these text slots besides title and content (other templates can have others: a slot id a template does not have is reported in the warnings). Fill them with the slide field "slots", an object of text by slot id:`,
    choice: sets => `slots, from one of these sets per slide: ${sets}`,
    upload:
      'This applies to the company template. A deck the user uploaded as template (templateFileId) has its own placeholders and the slot ids are ignored, except "kicker".',
    above: 'Above the title.',
    below: 'Below the title.',
    at: (v, h) =>
      `${{ top: 'At the top', middle: 'In the middle', bottom: 'At the bottom' }[v]}${h}.`,
    horizontal: { left: ' left', centre: ' centre', right: ' right' },
    fits: (lines, chars) =>
      `Fits ${lines === 1 ? 'one line' : `${lines} lines`}, about ${chars} characters.`,
    drop: 'Left out when the slide type has no such slot.',
    text: 'Becomes the first paragraph of the text when the slide type has no such slot.',
    label:
      'Becomes a small label at the top of the content area when the slide type has no such slot (left out on title and section slides).',
    kicker:
      'A short label of one line above the heading, such as the chapter or topic ("SCHWERPUNKT 01"), goes into the slide field "slots": {"kicker": "…"}. The template has no placeholder for it: it becomes a small label at the top of the content area (left out on title and section slides). Never make it a slide of its own.',
    kinds: 'Slide types ("layout") and what each has:',
    title: 'title',
    subtitle: 'subtitle',
    area: (w, h) => `text, table, chart or picture area (${w} × ${h} in)`,
    areas: (n, w, h) => `${n} content areas side by side (${w} × ${h} in each)`,
    slot: (id, where) => `slot "${id}" (${where})`,
    strip: text =>
      text
        ? `footer strip text (slide field "footer"; "${text}" if unset)`
        : 'footer strip text (slide field "footer")',
    decimal: '.',
    others: 'Other templates can differ.',
    where: { 'above-title': 'above the title', 'below-title': 'below the title' },
    named:
      'The template\'s own layouts: "layout" can also be one of these names. Pick the one whose purpose and fields fit the slide; a slide that names one is built on it as the slide type in brackets:',
    picture: 'picture placeholder (the slide\'s "image" goes there)',
    headings: n => `${n} column headings`,
    mixedAreas: sizes => `content areas of ${sizes}`,
    pictures: n => `${n} picture placeholders`,
    example: 'Example in the template',
    exampleRole: {
      title: 'title',
      subtitle: 'subtitle',
      heading: 'column heading',
      content: 'text',
      slot: id => `slot "${id}"`
    }
  },
  de: {
    intro:
      'Die Folienvorlage hat Textfelder neben Titel und Inhalt. Sie werden mit dem Folienfeld "slots" gefüllt, einem Objekt mit Text je Feld-ID; nur diese IDs verwenden:',
    introDefault: name =>
      `Die Standardvorlage "${name}" hat diese Textfelder neben Titel und Inhalt (andere Vorlagen können andere haben: eine Feld-ID, die eine Vorlage nicht hat, wird in den Warnungen gemeldet). Sie werden mit dem Folienfeld "slots" gefüllt, einem Objekt mit Text je Feld-ID:`,
    choice: sets => `Felder, je Folie aus einer dieser Gruppen: ${sets}`,
    upload:
      'Das gilt für die Unternehmensvorlage. Eine vom Benutzer hochgeladene Präsentation als Vorlage (templateFileId) hat eigene Platzhalter; die Feld-IDs werden dann ignoriert, außer "kicker".',
    above: 'Über dem Titel.',
    below: 'Unter dem Titel.',
    at: (v, h) => `${{ top: 'Oben', middle: 'In der Mitte', bottom: 'Unten' }[v]}${h}.`,
    horizontal: { left: ' links', centre: ' mittig', right: ' rechts' },
    fits: (lines, chars) =>
      `Passt ${lines === 1 ? 'eine Zeile' : `${lines} Zeilen`}, etwa ${chars} Zeichen.`,
    drop: 'Entfällt, wenn der Folientyp kein solches Feld hat.',
    text: 'Wird zum ersten Absatz des Textes, wenn der Folientyp kein solches Feld hat.',
    label:
      'Wird zu einem kleinen Label oben im Inhaltsbereich, wenn der Folientyp kein solches Feld hat (entfällt auf Titel- und Kapitelfolien).',
    kicker:
      'Ein kurzes, einzeiliges Label über der Überschrift, etwa Kapitel oder Thema ("SCHWERPUNKT 01"), gehört in das Folienfeld "slots": {"kicker": "…"}. Die Vorlage hat dafür keinen Platzhalter: Es wird zu einem kleinen Label oben im Inhaltsbereich (entfällt auf Titel- und Kapitelfolien). Nie eine eigene Folie daraus machen.',
    kinds: 'Folientypen ("layout") und was sie haben:',
    title: 'Titel',
    subtitle: 'Untertitel',
    area: (w, h) => `Bereich für Text, Tabelle, Diagramm oder Bild (${w} × ${h} in)`,
    areas: (n, w, h) => `${n} Inhaltsbereiche nebeneinander (je ${w} × ${h} in)`,
    slot: (id, where) => `Feld "${id}" (${where})`,
    strip: text =>
      text
        ? `Text im Fußzeilenstreifen (Folienfeld "footer"; "${text}", wenn leer)`
        : 'Text im Fußzeilenstreifen (Folienfeld "footer")',
    decimal: ',',
    others: 'Andere Vorlagen können abweichen.',
    where: { 'above-title': 'über dem Titel', 'below-title': 'unter dem Titel' },
    named:
      'Die eigenen Layouts der Vorlage: "layout" kann auch einer dieser Namen sein. Das Layout wählen, dessen Zweck und Felder zur Folie passen; eine Folie, die eines nennt, wird darauf als der Folientyp in Klammern gebaut:',
    picture: 'Bildplatzhalter (dorthin kommt "image" der Folie)',
    headings: n => `${n} Spaltenüberschriften`,
    mixedAreas: sizes => `Inhaltsbereiche von ${sizes}`,
    pictures: n => `${n} Bildplatzhalter`,
    example: 'Beispiel in der Vorlage',
    exampleRole: {
      title: 'Titel',
      subtitle: 'Untertitel',
      heading: 'Spaltenüberschrift',
      content: 'Text',
      slot: id => `Feld "${id}"`
    }
  }
};

function phrases(language) {
  return TEXT[String(language || 'en').slice(0, 2)] || TEXT.en;
}

/** "above the title", "at the bottom right" … */
function whereOf(position, t) {
  if (t.where[position]) return t.where[position];
  const [vertical, horizontal] = position.split('-');
  return t
    .at(vertical, t.horizontal[horizontal] || '')
    .replace(/\.$/, '')
    .toLowerCase();
}

function sentenceWhere(position, t) {
  if (position === 'above-title') return t.above;
  if (position === 'below-title') return t.below;
  const [vertical, horizontal] = position.split('-');
  return t.at(vertical, t.horizontal[horizontal] || '');
}

function slotLine(slot, elements, t, language) {
  const element = elements.find(e => e.slot === slot.id);
  const description = getLocalizedString(slot.description, language) || '';
  const parts = [`- "${slot.id}":`];
  if (description) parts.push(description.replace(/\s+$/, ''));
  if (element) {
    parts.push(sentenceWhere(element.position, t));
    if (element.capacity) parts.push(t.fits(element.capacity.lines, element.capacity.chars));
  }
  parts.push({ text: t.text, label: t.label }[slot.ifMissing] || t.drop);
  return parts.join(' ');
}

function sizeInches(element, t) {
  const format = value => String(Math.round(value * 10) / 10).replace('.', t.decimal);
  return [format(element.width), format(element.height)];
}

function kindLine(kind, analysis, t) {
  const layouts = analysis.layouts.filter(l => l.kind === kind);
  if (!layouts.length) return null;
  const base = layouts.find(l => l.name === analysis.mapping?.[kind]) || layouts[0];
  const parts = [];
  // On a title or section slide the text placeholder under the title is its subtitle. On
  // other slides a subtitle needs a subtitle placeholder or the one strip under the title
  // (several strips head columns), as `subtitleLine` in pptxTemplate.js decides.
  const headline = kind === 'title' || kind === 'section';
  const subtitles = base.elements.filter(e => e.role === 'subtitle');
  if (base.elements.some(e => e.role === 'title')) parts.push(t.title);
  if (
    headline
      ? subtitles.length || base.elements.some(e => e.role === 'content')
      : subtitles.some(e => e.type === 'subTitle') || subtitles.length === 1
  ) {
    parts.push(t.subtitle);
  }
  const areas = headline ? [] : base.elements.filter(e => e.role === 'content');
  if (areas.length === 1) parts.push(t.area(...sizeInches(areas[0], t)));
  else if (areas.length > 1) parts.push(t.areas(areas.length, ...sizeInches(areas[0], t)));
  // The slots a slide of this kind can fill: those of one layout. Layouts with different slots
  // are alternatives, not one capability.
  const sets = layouts
    .map(layout => [...new Set(layout.elements.filter(e => e.role === 'slot').map(e => e.slot))])
    .filter(ids => ids.length)
    .filter(
      (ids, i, all) =>
        !all.some(
          (other, j) =>
            j !== i &&
            other.length >= ids.length &&
            ids.every(id => other.includes(id)) &&
            (other.length > ids.length || j < i)
        )
    );
  if (sets.length === 1) {
    for (const id of sets[0]) {
      const element = layouts.flatMap(l => l.elements).find(e => e.slot === id);
      parts.push(t.slot(id, whereOf(element.position, t)));
    }
  } else if (sets.length > 1) {
    parts.push(t.choice(sets.map(ids => ids.map(id => `"${id}"`).join(' + ')).join(' | ')));
  }
  const strip =
    kind === 'title' &&
    [base, ...layouts].flatMap(l => l.elements).find(e => e.role === 'footer' && e.text);
  if (strip) parts.push(t.strip(strip.text));
  return parts.length ? `- ${KIND_LAYOUT_VALUE[kind]}: ${parts.join('; ')}` : null;
}

/** How many named layouts the guide lists. */
const MAX_NAMED_LAYOUTS = 30;
/** How much text of an example the guide quotes per placeholder. */
const MAX_EXAMPLE_QUOTE = 90;

/** What a layout has, in a few words: title, subtitle, text and picture areas, slots. */
function layoutFields(layout, t) {
  const parts = [];
  const { elements } = layout;
  // The kind the slide is built as on this layout, which can differ from what its type says.
  const kind = layout.namedKind || layout.kind;
  const headline = kind === 'title' || kind === 'section';
  if (elements.some(e => e.role === 'title')) parts.push(t.title);
  // Several strips under the title head columns; one is the subtitle.
  const strips = elements.filter(e => e.role === 'subtitle');
  if (
    strips.some(e => e.type === 'subTitle') ||
    strips.length === 1 ||
    (headline && elements.some(e => e.role === 'content'))
  ) {
    parts.push(t.subtitle);
  } else if (strips.length > 1) {
    parts.push(t.headings(strips.length));
  }
  if (!headline) {
    const areas = elements.filter(e => e.role === 'content' && e.type !== 'pic');
    const sizes = areas.map(area => sizeInches(area, t).join(' × '));
    if (areas.length === 1) parts.push(t.area(...sizeInches(areas[0], t)));
    else if (areas.length > 1 && new Set(sizes).size === 1) {
      parts.push(t.areas(areas.length, ...sizeInches(areas[0], t)));
    } else if (areas.length > 1)
      parts.push(t.mixedAreas(sizes.map(size => `${size} in`).join(', ')));
  }
  const pictures = elements.filter(e => e.role === 'content' && e.type === 'pic');
  if (pictures.length === 1) parts.push(t.picture);
  else if (pictures.length > 1) parts.push(t.pictures(pictures.length));
  for (const id of new Set(elements.filter(e => e.role === 'slot').map(e => e.slot))) {
    const element = elements.find(e => e.slot === id);
    parts.push(t.slot(id, whereOf(element.position, t)));
  }
  return parts;
}

/** The first example slide of a layout, quoted briefly. */
function exampleOf(name, examples, t) {
  const example = (examples || []).find(e => e.layout === name);
  if (!example) return '';
  const quote = text =>
    text.length > MAX_EXAMPLE_QUOTE ? `${text.slice(0, MAX_EXAMPLE_QUOTE).trimEnd()}…` : text;
  const parts = example.texts.slice(0, 4).map(entry => {
    const role = entry.role === 'slot' ? t.exampleRole.slot(entry.slot) : t.exampleRole[entry.role];
    return `${role} "${quote(entry.text)}"`;
  });
  return parts.length ? `${t.example}: ${parts.join(', ')}.` : '';
}

/**
 * The template's own layouts by name, with what each has, what it is for (the
 * admin's description) and how the template itself fills it. Hidden layouts
 * and layouts without a title or any area are left out.
 */
function namedLayoutLines(analysis, t, lang, layoutNotes) {
  const lines = [];
  // A template with only the layouts its slide types use needs no list of names.
  const mapped = new Set(Object.values(analysis.mapping || {}));
  if (analysis.layouts.every(layout => mapped.has(layout.name))) return lines;
  const seen = new Set();
  for (const layout of analysis.layouts) {
    if (lines.length >= MAX_NAMED_LAYOUTS) break;
    const name = String(layout.name || '').trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const note = layoutNotes?.[name] || {};
    if (note.hidden || (layout.namedKind || layout.kind) === 'blank') continue;
    seen.add(name.toLowerCase());
    const fields = layoutFields(layout, t);
    if (!fields.length) continue;
    const description = (getLocalizedString(note.description, lang) || '').trim();
    const kind = KIND_LAYOUT_VALUE[layout.namedKind || layout.kind];
    const parts = [`- "${name}" (${kind}): ${fields.join('; ')}.`];
    if (description) parts.push(/[.!?]$/.test(description) ? description : `${description}.`);
    const example = exampleOf(layout.name, analysis.examples, t);
    if (example) parts.push(example);
    lines.push(parts.join(' '));
  }
  return lines;
}

/**
 * The text that tells the model what the slide template offers.
 *
 * @param {Object} analysis - From `analyzePowerpointTemplate`.
 * @param {Object} [options]
 * @param {string} [options.language]
 * @param {boolean} [options.others] - Other templates can be chosen: say they can differ.
 * @param {Object} [options.layoutNotes] - The admin's notes by layout name: `description`, `hidden`.
 * @returns {string} Empty when there is nothing to tell.
 */
export function buildSlideGuide(
  analysis,
  { language = 'en', others = false, templateName = '', userUploads = false, layoutNotes = {} } = {}
) {
  if (!analysis?.layouts?.length) return '';
  // One language key for the fixed texts and the admin's descriptions: "de-DE" is "de".
  const lang = String(language || 'en').slice(0, 2);
  const t = phrases(lang);
  const lines = [];
  const slots = (analysis.slots || []).filter(slot => slot.layouts.length);
  if (slots.length) {
    lines.push(others && templateName ? t.introDefault(templateName) : t.intro);
    const elements = analysis.layouts.flatMap(layout => layout.elements);
    for (const slot of slots) lines.push(slotLine(slot, elements, t, lang));
  }
  // A kicker works without a placeholder too; without this the model has no place for the
  // label above a heading and makes it a section slide.
  if (!slots.some(slot => slot.id === 'kicker')) lines.push(t.kicker);
  const kinds = KIND_ORDER.map(kind => kindLine(kind, analysis, t)).filter(Boolean);
  if (kinds.length) {
    lines.push(t.kinds, ...kinds);
  }
  // The template's named layouts, when it has more than the six slide types.
  const named = namedLayoutLines(analysis, t, lang, layoutNotes);
  if (named.length) lines.push(t.named, ...named);
  if (!lines.length) return '';
  if (others && !(slots.length && templateName)) lines.push(t.others);
  if (userUploads) lines.push(t.upload);
  return lines.join('\n');
}
