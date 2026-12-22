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
    en: 'Create a PowerPoint presentation (.pptx) by running a PptxGenJS script you write, and give it to the user as a download. The script is the body of an async function with `pres` (a PptxGenJS presentation; its slide size is the company template\'s) and `brand` (the template\'s colours as hex without "#", fonts and tones) in scope: add slides with pres.addSlide() and place text, shapes, tables, charts and images (data URIs only) yourself. Do not call pres.writeFile(): the deck is saved for you. No require, files or network. Activate the "pptx-script" skill first for the rules. If the script fails, the error names the line: fix it and call again.',
    de: 'Erstellt eine PowerPoint-Präsentation (.pptx), indem ein von dir geschriebenes PptxGenJS-Skript ausgeführt wird, und stellt sie dem Benutzer als Download bereit. Das Skript ist der Rumpf einer async-Funktion mit `pres` (eine PptxGenJS-Präsentation im Folienformat der Unternehmensvorlage) und `brand` (Farben der Vorlage als Hex ohne "#", Schriften und Töne): Folien mit pres.addSlide() anlegen und Texte, Formen, Tabellen, Diagramme und Bilder (nur Data-URIs) selbst platzieren. pres.writeFile() nicht aufrufen: Die Präsentation wird automatisch gespeichert. Kein require, keine Dateien, kein Netzwerk. Zuerst den Skill "pptx-script" aktivieren. Schlägt das Skript fehl, nennt der Fehler die Zeile: korrigieren und erneut aufrufen.'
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
          'JavaScript: the body of an async function. In scope: pres (PptxGenJS presentation), brand ({ colors: { dk1, lt1, dk2, lt2, accent1 … accent6 }, fonts: { heading, body }, tones: { light|dark|accent: { fill, text } }, slide: { width, height }, area: { x, y, w, h } } in inches; with onTemplate draw each slide inside brand.area). Example: const s = pres.addSlide(); s.addText("Revenue grew 12 %", { x: 0.6, y: 0.4, w: brand.slide.width - 1.2, h: 0.9, fontFace: brand.fonts.heading, fontSize: 32, bold: true, color: brand.colors.dk2 });'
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
