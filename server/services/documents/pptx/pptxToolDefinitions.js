// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  changesParameter,
  filenameParameter,
  settingsParameter,
  textEditsParameter
} from '../editToolParameters.js';

/**
 * Definition of the tool the `pptx` system skill brings (see
 * `server/systemSkills/pptx`). Plain data: the handler lives in
 * `pptxTools.js` and is loaded when the tool runs.
 */

export const RESTYLE_PPTX_TOOL = {
  id: 'restyle_pptx',
  // Creates or changes a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  outputKind: 'presentation',
  name: { en: 'Restyle presentation', de: 'Präsentation umgestalten' },
  description: {
    en: "Move a PowerPoint deck the user uploaded into the company design, and give it back as a download. The deck's slides are put on the document template's slide master and layouts: titles, footers and slide numbers take the template's positions, fonts and colours, text alone on a slide takes the template's content area, and pictures, charts, tables and other shapes keep their arrangement, scaled into the content area. Pictures, charts with their data, tables and speaker notes are kept. Slide backgrounds and the old master are dropped. Pass the id of the uploaded .pptx (the id attribute of its <content> tag, only when can_use_as_template=\"true\"). Use it to move an existing deck into the corporate design; use create_pptx to write a new deck or to rewrite a deck's text.",
    de: 'Überführt eine vom Benutzer hochgeladene PowerPoint-Präsentation ins Unternehmensdesign und stellt sie als Download bereit. Die Folien werden auf den Folienmaster und die Layouts der Dokumentvorlage gelegt: Titel, Fußzeilen und Foliennummern übernehmen Positionen, Schriften und Farben der Vorlage, Text allein auf einer Folie nutzt den Inhaltsbereich der Vorlage, Bilder, Diagramme, Tabellen und andere Formen behalten ihre Anordnung und werden in den Inhaltsbereich skaliert. Bilder, Diagramme mit ihren Daten, Tabellen und Sprechernotizen bleiben erhalten. Folienhintergründe und der alte Master entfallen. Die ID der hochgeladenen .pptx übergeben (das id-Attribut ihres <content>-Tags, nur bei can_use_as_template="true"). Zum Überführen einer vorhandenen Präsentation ins Unternehmensdesign; für neue Präsentationen oder zum Umschreiben von Texten create_pptx verwenden.'
  },
  usesDocumentTemplate: true,
  brandParameters: [],
  parameters: {
    type: 'object',
    properties: {
      fileId: {
        type: 'string',
        description:
          'Id of the .pptx the user uploaded in this chat (the id attribute of its <content> tag, only when can_use_as_template="true").'
      },
      filename: {
        type: 'string',
        description: 'Download file name without extension, e.g. "q3-board-review-branded".'
      }
    },
    required: ['fileId']
  }
};

export const CREATE_PPTX_TOOL = {
  id: 'create_pptx',
  // Creates or changes a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  outputKind: 'presentation',
  // The company template's text slots and what each slide type has are added to the description.
  templateGuide: 'pptx',
  name: { en: 'Create presentation', de: 'Präsentation erstellen' },
  description: {
    en: 'Create a PowerPoint presentation (.pptx) on the server, on the company\'s slide template, and give it to the user as a download. Pass the slides as a JSON array in "slides"; each slide has a layout ("title", "section", "content", "two-column", "title-only", "blank"), a "title" and content: "text" (Markdown), "cards", "steps", "callout", "split", "metrics", "table", "chart" (native, editable), "image", a diagram ("matrix", "timeline", "funnel", "agenda", "quote") or free "shapes" (any PowerPoint shape, line, arrow, icon or text placed by percent), plus optional speaker "notes". Cards, steps, callouts and diagrams keep the structure of a designed slide; use them instead of turning boxes into bullets. A good slide has a short label above the heading ("slots": {"kicker": …}), the takeaway as title, a one-sentence lead in "text" and one form (cards with a sentence each, steps, metrics, a chart, a diagram); a title over bullets looks like a draft. Example: [{"layout":"title","title":"Q3 Review","subtitle":"Board meeting"},{"title":"Highlights","text":"- Revenue +12 %\\n- 40 new customers"},{"title":"Revenue","chart":{"type":"column","categories":["Q1","Q2"],"series":[{"name":"2026","values":[1.2,1.4]}]}}]. The user sees a download card in the chat, so do not paste a link. Activate the "pptx" skill first for the full slide grammar and design rules.',
    de: 'Erstellt eine PowerPoint-Präsentation (.pptx) auf dem Server, auf der Folienvorlage des Unternehmens, und stellt sie dem Benutzer als Download bereit. Die Folien als JSON-Array in "slides" übergeben; jede Folie hat ein Layout ("title", "section", "content", "two-column", "title-only", "blank"), einen "title" und Inhalt: "text" (Markdown), "cards", "steps", "callout", "split", "metrics", "table", "chart" (nativ, bearbeitbar), "image", ein Diagramm ("matrix", "timeline", "funnel", "agenda", "quote") oder freie "shapes" (jede PowerPoint-Form, Linie, Pfeil, Icon oder Text, in Prozent platziert), dazu optional Sprechernotizen "notes". Karten, Schritte, Hervorhebungen und Diagramme erhalten die Struktur einer gestalteten Folie; sie statt Aufzählungen verwenden. Eine gute Folie hat ein kurzes Label über der Überschrift ("slots": {"kicker": …}), die Kernaussage als Titel, einen einleitenden Satz in "text" und eine Form (Karten mit je einem Satz, Schritte, Kennzahlen, ein Diagramm); ein Titel über Aufzählungen wirkt wie ein Entwurf. Beispiel: [{"layout":"title","title":"Q3-Bericht","subtitle":"Vorstandssitzung"},{"title":"Highlights","text":"- Umsatz +12 %\\n- 40 Neukunden"}]. Der Benutzer sieht im Chat eine Download-Karte – keinen Link einfügen. Für die vollständige Folien-Grammatik und Gestaltungsregeln zuerst den Skill "pptx" aktivieren.'
  },
  usesDocumentTemplate: true,
  brandParameters: ['primaryColor'],
  parameters: {
    type: 'object',
    properties: {
      filename: {
        type: 'string',
        description: 'Download file name without extension, e.g. "q3-board-review".'
      },
      title: { type: 'string', description: 'Presentation title (document properties).' },
      author: { type: 'string', description: 'Optional author for the document properties.' },
      language: {
        type: 'string',
        description: 'Language code of the content, e.g. "en-US" or "de-DE" (spell checking).'
      },
      // JSON text rather than a schema'd array: the slide fields are
      // alternatives, which providers with a strict schema mode would turn
      // into "every key required".
      slides: {
        type: 'string',
        description:
          'JSON array of slides (at most 60). Slide fields: layout, title, subtitle (title and section slides; other slides only when the tool description lists a subtitle for their slide type), slots (text by slot id for the text slots the company template has besides title and content, e.g. {"kicker":"VISION 2027","lead":"One sentence of context."}; use only the slot ids listed in the tool description, and "kicker" for a short label above the heading, which works on every template), footer (the strip text of a title slide, e.g. "Strategy 2027 · November 2026"), text (Markdown: bullets "- ", numbered "1. ", **bold**), metrics (1–4 KPI callout cards: [{"value":"+18 %","label":"Revenue YoY","note":"vs. +11 % plan","tone":"green"}]), table {"header":[…],"rows":[[…]],"align":["left","right"],"highlight":"header of a column or first cell of a row"}, chart {"type":"column|bar|line|pie|doughnut|area","categories":[…],"series":[{"name":…,"values":[…]}],"stacked":false,"showValues":true,"numberFormat":"#,##0","title":…,"highlight":"the category that stands out"}, image {"data":"data:image/png;base64,…","caption":…}, cards (1–6 boxes side by side, 5–6 in two rows: [{"label":"MARKET","title":"Glean moves to the context layer","text":"One or two sentences.","number":"01","icon":"users","tone":"blue","highlight":true}]), steps (2–6 boxes in a row, a process or timeline: [{"label":"2027","title":"Intent detection","text":"…","tone":"dark"}]), callout (1–2 boxes for a key message, quote or result: {"label":"Positioning","title":"You build the agents, we deliver the search.","text":"…","tone":"dark"}), split (a bar of 2–4 parts by share: [{"value":"~60 %","label":"planned","share":60},{"value":"~40 %","label":"open","share":40}]), source (a small source or footnote line), icon (on a card, step or callout: a Heroicons outline name such as "rocket-launch", "shield-check", "light-bulb", "chart-bar", "users", "sparkles"), one diagram: matrix {"xAxis":"Effort","yAxis":"Impact","quadrants":[4× {"title","text","icon","tone"}, top left, top right, bottom left, bottom right]}, timeline (2–8 [{"date":"Q1","title","text","icon","current":true}]), funnel (2–6 stages [{"value":"1,200","title":"Leads","text"}]), agenda (1–8 items, strings or {"title","text","current":true}), quote {"text","author","role"}; shapes (a free canvas on top of the other content of the slide, drawn in order: [{"type":"rect|roundRect|ellipse|triangle|diamond|hexagon|chevron|pentagon|arrow|star|line|text|icon|image" or another PowerPoint preset name,"x":0,"y":0,"w":30,"h":20 (percent of the content area; "area":"slide" for the whole slide),"fill":"light|dark|accent|accent1…accent6|dk2|lt2|none|#RRGGBB","line":colour,"lineWidth":pt,"dash":"dash|dot","text":Markdown,"size":pt,"bold":true,"align":"left|center|right","valign":"top|middle|bottom","color":colour,"rotation":deg}; a line has x, y, x2, y2 and "arrow":"end|start|both"; an icon has "icon"; an image has "data" and "fit":"contain|cover"]), left/right for two-column slides (each {"heading","text","metrics","table","chart","image","cards","steps","callout","split","source", a diagram, "shapes"}; with them, the other content fields of the slide are left out, but its "source" runs under both columns), rows (several forms on one slide, up to 4 rows of up to 4 columns: [{"columns":[{"width":3,"heading":…,"chart":{…}},{"width":2,"cards":[…]}],"arrows":true},{"callout":{…}}]; a column holds one block like left/right, "arrows" joins the columns of a row), notes (speaker notes). tone is "light" (default for cards and steps), "dark" (default for callouts), "accent" (filled with the highlight colour) or a colour name for a pale box in that colour of the template: red, orange, yellow, green, teal, blue, purple, pink (with "-solid" filled); "highlight": true marks the one box that matters. Placement: metrics, split and steps run across the top; then the text, with callouts beside it (or text beside a table, chart or image); then cards; callouts without other text form a banner at the foot; one short paragraph with steps or split is their introduction above them. Fields a slide does not have are left out and reported in the warnings.'
      },
      footer: {
        type: 'string',
        description:
          'Footer text on every slide but the title slide (if the template has a footer).'
      },
      slideNumbers: { type: 'boolean', description: 'Slide numbers (default true).' },
      aspectRatio: {
        type: 'string',
        enum: ['16:9', '4:3'],
        description: 'Slide format when no company slide template is used (default 16:9).'
      },
      primaryColor: {
        type: 'string',
        description: 'Hex accent colour when no company template is used, e.g. "#0f766e".'
      },
      templateFileId: {
        type: 'string',
        description:
          'Optional id of a .pptx the user uploaded in this chat (the id attribute of its <content> tag, only when can_use_as_template="true"). Its slide master, layouts and theme are used for the new slides.'
      },
      templateMode: {
        type: 'string',
        enum: ['styles_only', 'append'],
        description:
          'How to use templateFileId. "styles_only" (default) builds the new slides on the deck\'s master and layouts and drops its existing slides; "append" keeps its existing slides and adds the new ones after them.'
      }
    },
    required: ['filename', 'title', 'slides']
  }
};

export const EDIT_PPTX_TOOL = {
  id: 'edit_pptx',
  // Creates or changes a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  name: { en: 'Edit presentation', de: 'Präsentation bearbeiten' },
  description: {
    en: 'Change a presentation this chat created with create_pptx instead of building it again: slide operations ("changes": replace, update, insert, delete or move a slide), exact text replacements in its slide texts ("edits"), new settings ("set": title, footer, slideNumbers, aspectRatio, …), or a combination. Slide numbers are 1-based and refer to the deck as the operations before them left it. All changes apply or none. The deck is built again under the same name, on the same template. If you do not have its slides, read it with chat_artifacts_read first. Use create_pptx only for a new deck or a rewrite.',
    de: 'Ändert eine Präsentation, die dieser Chat mit create_pptx erstellt hat, statt sie neu zu bauen: Folienoperationen ("changes": eine Folie ersetzen, aktualisieren, einfügen, löschen oder verschieben), exakte Textersetzungen in den Folientexten ("edits"), neue Einstellungen ("set": title, footer, slideNumbers, aspectRatio, …) oder eine Kombination. Foliennummern beginnen bei 1 und beziehen sich auf den Stand nach den vorherigen Operationen. Alle Änderungen werden übernommen oder keine. Die Präsentation wird unter demselben Namen auf derselben Vorlage neu erzeugt. Fehlen die Folien, zuerst mit chat_artifacts_read lesen. create_pptx nur für eine neue Präsentation oder eine Neufassung.'
  },
  parameters: {
    type: 'object',
    properties: {
      filename: filenameParameter('strategy-2027.pptx', 'presentation'),
      changes: changesParameter(
        'Slide operations, applied in order: {"op":"replace","slide":3,"with":{…slide…}}, {"op":"update","slide":2,"set":{"title":"New title","chart":{…}}} (null removes a field), {"op":"insert","after":4,"with":{…slide…}} (after 0 = first), {"op":"delete","slide":5}, {"op":"move","slide":6,"to":2}. A slide is written as in create_pptx.',
        ['replace', 'update', 'insert', 'delete', 'move'],
        {
          slide: {
            type: 'integer',
            description:
              'The number of the slide to change. Needed by every operation except insert.'
          },
          with: {
            type: 'string',
            description: 'replace, insert: the new slide as JSON, written as in create_pptx.'
          },
          set: {
            type: 'string',
            description:
              'update: the fields of the slide to change as JSON, e.g. {"title":"New title"}; null removes a field.'
          },
          after: {
            type: 'integer',
            description: 'insert: the slide number to insert after; 0 makes it the first.'
          },
          to: { type: 'integer', description: 'move: the new slide number.' }
        }
      ),
      edits: textEditsParameter(
        'Replacements in the texts of the slides (titles, bullets, table cells, notes), applied after "changes". Each oldText must occur exactly once in all of them.'
      ),
      set: settingsParameter(
        'Settings to change, as in create_pptx (e.g. {"footer": "Internal"}); null removes one. The slides change through "changes" and "edits".'
      )
    },
    required: ['filename']
  }
};

export const VIEW_SLIDES_TOOL = {
  id: 'view_slides',
  // Renders slides of a file of the chat; changes nothing (`utils/toolApproval`).
  sideEffect: 'read',
  name: { en: 'View slides', de: 'Folien ansehen' },
  description: {
    en: 'See the slides of a presentation this chat created, as the user will see them, in one image (up to 4 slides, two a row, left to right and top to bottom). Use it after you created a deck and after you corrected it, to find what only the eye finds: text that is cut off or overlaps, lines across text, empty areas, crowded slides. Pass the file name and the slides, e.g. "1-4"; call it again for the next slides.',
    de: 'Zeigt die Folien einer in diesem Chat erstellten Präsentation so, wie der Benutzer sie sehen wird, als ein Bild (bis zu 4 Folien, zwei je Reihe, von links nach rechts und von oben nach unten). Nach dem Erstellen und nach einer Korrektur verwenden, um zu finden, was nur das Auge findet: abgeschnittener oder überlappender Text, Linien über Text, leere Flächen, überladene Folien. Den Dateinamen und die Folien übergeben, z. B. "1-4"; für die nächsten Folien erneut aufrufen.'
  },
  requiresImageInput: true,
  // Offered only while an integration that converts Office files is switched on.
  requiresPdfConversion: true,
  parameters: {
    type: 'object',
    properties: {
      filename: {
        type: 'string',
        description:
          'The presentation: its file name as created (e.g. "strategy-2027.pptx") or its id.'
      },
      slides: {
        type: 'string',
        description: 'The slides, at most 4: "1-4", "5,7" or "3" (default "1-4").'
      }
    },
    required: ['filename']
  }
};

export const VIEW_PDF_PAGES_TOOL = {
  id: 'view_pdf_pages',
  // Renders pages of a file the user uploaded; changes nothing (`utils/toolApproval`).
  sideEffect: 'read',
  name: { en: 'View PDF pages', de: 'PDF-Seiten ansehen' },
  description: {
    en: 'See pages of a PDF the user uploaded, rendered as one image (up to 4 pages, two a row, left to right and top to bottom). Its extracted text is already in the conversation; this shows its design: cards, highlighted boxes, steps, colours and layout. Use it before you recreate a slide deck or another designed document from a PDF, so the new slides keep its structure. Pass the id of the uploaded PDF (the id attribute of its <content> tag, only when can_use_as_template="true") and the pages, e.g. "1-4"; call it again for the next pages.',
    de: 'Zeigt Seiten eines vom Benutzer hochgeladenen PDFs als ein Bild (bis zu 4 Seiten, zwei je Reihe, von links nach rechts und von oben nach unten). Sein Text steht bereits im Gespräch; das Bild zeigt die Gestaltung: Karten, hervorgehobene Kästen, Schritte, Farben und Aufteilung. Vor dem Nachbauen einer Präsentation oder eines anderen gestalteten Dokuments aus einem PDF verwenden, damit die neuen Folien seine Struktur behalten. Die ID des hochgeladenen PDFs übergeben (das id-Attribut seines <content>-Tags, nur bei can_use_as_template="true") und die Seiten, z. B. "1-4"; für die nächsten Seiten erneut aufrufen.'
  },
  requiresImageInput: true,
  parameters: {
    type: 'object',
    properties: {
      fileId: {
        type: 'string',
        description:
          'Id of the PDF the user uploaded in this chat (the id attribute of its <content> tag, only when can_use_as_template="true").'
      },
      pages: {
        type: 'string',
        description: 'The pages, at most 4: "1-4", "5,7" or "3" (default "1-4").'
      }
    },
    required: ['fileId']
  }
};
