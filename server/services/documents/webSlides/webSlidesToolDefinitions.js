// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  SLIDE_TRANSITIONS,
  WEB_SLIDES_EXTENSION,
  WEB_SLIDES_TOOL
} from '../../../../shared/webSlides.js';
import { filenameParameter } from '../editToolParameters.js';
import { CREATE_PPTX_TOOL, EDIT_PPTX_TOOL } from '../pptx/pptxToolDefinitions.js';

/**
 * Definitions of the tools the `web-slides` system skill brings (see
 * `server/systemSkills/web-slides`). Plain data: the handlers live in
 * `webSlidesTools.js` and are loaded when a tool runs.
 *
 * A web deck is written with the same slides as a PowerPoint deck, so their
 * parameters are taken from `create_pptx`: what that skill learns, this one has.
 */

const { slides, title, language, footer, slideNumbers, aspectRatio, primaryColor } =
  CREATE_PPTX_TOOL.parameters.properties;

export const CREATE_WEB_SLIDES_TOOL = {
  id: WEB_SLIDES_TOOL,
  // Creates or changes a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  outputKind: 'presentation',
  // The company template's text slots and what each slide type has are added to the description.
  templateGuide: 'pptx',
  name: { en: 'Create web slides', de: 'Web-Folien erstellen' },
  description: {
    en: 'Create a presentation that is shown and presented in the browser, in the company\'s slide design. No PowerPoint file is made; the user can still download the deck as a web page or as PowerPoint. Pass the slides as a JSON array in "slides"; each slide has a layout ("title", "section", "content", "two-column", "title-only", "blank"), a "title" and content: "text" (Markdown), "cards", "steps", "callout", "split", "metrics", "table", "chart", "image", "rows", a diagram ("matrix", "timeline", "funnel", "agenda", "quote") or free "shapes", plus optional speaker "notes". Example: [{"layout":"title","title":"Q3 Review","subtitle":"Board meeting"},{"title":"Revenue grew by 12 %","metrics":[{"value":"+12 %","label":"Revenue"}]}]. The deck opens in the chat, so do not paste a link. Activate the "web-slides" skill first for the full slide grammar and design rules.',
    de: 'Erstellt eine Präsentation, die im Browser gezeigt und präsentiert wird, im Foliendesign des Unternehmens. Es entsteht keine PowerPoint-Datei; der Benutzer kann die Präsentation trotzdem als Webseite oder als PowerPoint herunterladen. Die Folien als JSON-Array in "slides" übergeben; jede Folie hat ein Layout ("title", "section", "content", "two-column", "title-only", "blank"), einen "title" und Inhalt: "text" (Markdown), "cards", "steps", "callout", "split", "metrics", "table", "chart", "image", "rows", ein Diagramm ("matrix", "timeline", "funnel", "agenda", "quote") oder freie "shapes", dazu optional Sprechernotizen "notes". Beispiel: [{"layout":"title","title":"Q3-Bericht","subtitle":"Vorstandssitzung"},{"title":"Umsatz wuchs um 12 %","metrics":[{"value":"+12 %","label":"Umsatz"}]}]. Die Präsentation öffnet sich im Chat – keinen Link einfügen. Für die vollständige Folien-Grammatik und Gestaltungsregeln zuerst den Skill "web-slides" aktivieren.'
  },
  usesDocumentTemplate: true,
  brandParameters: ['primaryColor'],
  parameters: {
    type: 'object',
    properties: {
      filename: {
        type: 'string',
        description: 'File name without extension, e.g. "q3-board-review".'
      },
      title: { ...title, description: 'Presentation title.' },
      language: { ...language, description: 'Language code of the content, e.g. "en-US".' },
      slides: {
        ...slides,
        description: `${slides.description} Also on every slide: reveal (true or false): whether its parts appear one after another while presenting.`
      },
      footer,
      slideNumbers,
      aspectRatio,
      primaryColor,
      transition: {
        type: 'string',
        enum: [...SLIDE_TRANSITIONS],
        description:
          'How one slide follows another while presenting: "fade" (default), "slide" or "none".'
      },
      reveal: {
        type: 'boolean',
        description:
          'Whether the parts of every slide (cards, steps, bullets, metrics) appear one after another while presenting (default false). A slide\'s own "reveal" wins.'
      }
    },
    required: ['filename', 'title', 'slides']
  }
};

const { changes, edits, set } = EDIT_PPTX_TOOL.parameters.properties;

export const EDIT_WEB_SLIDES_TOOL = {
  id: 'edit_web_slides',
  // Creates or changes a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  name: { en: 'Edit web slides', de: 'Web-Folien bearbeiten' },
  description: {
    en: 'Change a web deck this chat created with create_web_slides instead of writing it again: slide operations ("changes": replace, update, insert, delete or move a slide), exact text replacements in its slide texts ("edits"), new settings ("set": title, footer, transition, reveal, …), or a combination. Slide numbers are 1-based and refer to the deck as the operations before them left it. All changes apply or none. If you do not have its slides, read it with chat_artifacts_read first. Use create_web_slides only for a new deck or a rewrite.',
    de: 'Ändert eine Web-Präsentation, die dieser Chat mit create_web_slides erstellt hat, statt sie neu zu schreiben: Folienoperationen ("changes": eine Folie ersetzen, aktualisieren, einfügen, löschen oder verschieben), exakte Textersetzungen in den Folientexten ("edits"), neue Einstellungen ("set": title, footer, transition, reveal, …) oder eine Kombination. Foliennummern beginnen bei 1 und beziehen sich auf den Stand nach den vorherigen Operationen. Alle Änderungen werden übernommen oder keine. Fehlen die Folien, zuerst mit chat_artifacts_read lesen. create_web_slides nur für eine neue Präsentation oder eine Neufassung.'
  },
  parameters: {
    type: 'object',
    properties: {
      filename: filenameParameter(`strategy-2027.${WEB_SLIDES_EXTENSION}`, 'web deck'),
      changes: {
        ...changes,
        description: changes.description.replaceAll(CREATE_PPTX_TOOL.id, WEB_SLIDES_TOOL)
      },
      edits,
      set: {
        ...set,
        description:
          'Settings to change, as in create_web_slides (e.g. {"footer": "Internal", "transition": "slide"}); null removes one. The slides change through "changes" and "edits".'
      }
    },
    required: ['filename']
  }
};
