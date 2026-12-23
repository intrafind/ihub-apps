// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Definition of the tool the `pptx-script` system skill brings (see
 * `server/systemSkills/pptx-script`). Plain data: the handler lives in
 * `pptxScriptTools.js` and is loaded when the tool runs.
 */

export const CREATE_PPTX_SCRIPT_TOOL = {
  id: 'create_pptx_script',
  // Creates a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  outputKind: 'presentation',
  name: { en: 'Create presentation from a script', de: 'Präsentation per Skript erstellen' },
  description: {
    en: 'Create a PowerPoint presentation (.pptx) by running a PptxGenJS script you write, and give it to the user as a download. The script is the body of an async function with `kit` in scope, designed building blocks in the company\'s colours (slide header, cards, steps with arrows, figures, charts, tables, banners, rows and columns), and `pres` (a PptxGenJS presentation) and `brand` (colours, fonts) for what the kit does not have; images as data URIs only. Do not call pres.writeFile(): the deck is saved for you. No require, files or network. Activate the "pptx-script" skill first for the rules. If the script fails, the error names the line: fix it and call again.',
    de: 'Erstellt eine PowerPoint-Präsentation (.pptx), indem ein von dir geschriebenes PptxGenJS-Skript ausgeführt wird, und stellt sie dem Benutzer als Download bereit. Das Skript ist der Rumpf einer async-Funktion mit `kit`, gestalteten Bausteinen in den Unternehmensfarben (Folienkopf, Karten, Schritte mit Pfeilen, Kennzahlen, Diagramme, Tabellen, Banner, Zeilen und Spalten), sowie `pres` (eine PptxGenJS-Präsentation) und `brand` (Farben, Schriften) für alles, was das kit nicht hat; Bilder nur als Data-URIs. pres.writeFile() nicht aufrufen: Die Präsentation wird automatisch gespeichert. Kein require, keine Dateien, kein Netzwerk. Zuerst den Skill "pptx-script" aktivieren. Schlägt das Skript fehl, nennt der Fehler die Zeile: korrigieren und erneut aufrufen.'
  },
  // Offered only while this Preview feature is on (`systemSkillTools.js`).
  requiresFeature: 'pptxScripts',
  usesDocumentTemplate: true,
  brandParameters: [],
  parameters: {
    type: 'object',
    properties: {
      filename: {
        type: 'string',
        description: 'Download file name without extension, e.g. "q3-board-review".'
      },
      title: { type: 'string', description: 'Presentation title (document properties).' },
      script: {
        type: 'string',
        description:
          "JavaScript: the body of an async function. In scope: kit, pres (PptxGenJS presentation) and brand (colors, highlight, tones, hues, fonts). Build slides from the kit and divide them with kit.rows and kit.columns instead of computing positions. Example: kit.cover({ title: 'Q3 review', subtitle: 'Board meeting' }); const { slide, area } = kit.slide({ kicker: 'RESULT', title: 'Revenue grew 12 %', lead: 'Services carried the quarter.' }); const [main, foot] = kit.rows(area, [1, '0.55in']); const [left, right] = kit.columns(main, [3, 2]); kit.chart(slide, left, { type: 'column', title: 'Revenue (M€)', categories: ['Q2', 'Q3'], values: [9.1, 10.2], highlight: 'Q3' }); kit.cards(slide, right, [{ icon: 'users', title: 'Services', text: 'Up 18 % on last year.', tone: 'green' }]); kit.banner(slide, foot, { lead: 'Next:', text: 'raise the plan for Q4.' });"
      },
      onTemplate: {
        type: 'boolean',
        description:
          "Move the slides onto the company template's master afterwards (its footer, logo and slide numbers; content is scaled into the template's content area). Default false: the slides keep exactly what the script drew."
      }
    },
    required: ['filename', 'title', 'script']
  }
};
