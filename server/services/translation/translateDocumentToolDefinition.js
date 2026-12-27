// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The tool of the system skill `translate-document`. Plain data: the handler
 * is in `translateDocumentTool.js` and is loaded when the tool runs.
 */
export const TRANSLATE_DOCUMENT_TOOL = {
  id: 'translate_document',
  requiresFeature: 'documentTranslation',
  // Creates a file of the chat (`utils/toolApproval`).
  sideEffect: 'write',
  outputKind: 'document',
  name: { en: 'Translate document', de: 'Dokument übersetzen' },
  description: {
    en: 'Translate a whole PowerPoint (.pptx), Word (.docx), Excel (.xlsx) or, where it is switched on, PDF file into another language and give it back as a file with the same design: layouts, pictures, charts, tables, formulas, links and notes stay. The server translates every text itself, so never translate or repeat the content yourself. Works for a file the user uploaded ("fileId") and for a file made in this chat ("filename"). It takes from half a minute to several minutes; call it once and wait. If it was stopped, the same call goes on where it ended. The user sees a download card in the chat, so do not paste a link.',
    de: 'Übersetzt eine ganze PowerPoint- (.pptx), Word- (.docx), Excel- (.xlsx) oder, wo eingeschaltet, PDF-Datei in eine andere Sprache und gibt sie als Datei mit derselben Gestaltung zurück: Layouts, Bilder, Diagramme, Tabellen, Formeln, Links und Notizen bleiben. Der Server übersetzt alle Texte selbst; den Inhalt nie selbst übersetzen oder wiederholen. Funktioniert für eine hochgeladene Datei ("fileId") und für eine in diesem Chat erstellte Datei ("filename"). Das dauert eine halbe Minute bis mehrere Minuten; einmal aufrufen und warten. Wurde es gestoppt, macht derselbe Aufruf dort weiter. Der Benutzer sieht im Chat eine Download-Karte – keinen Link einfügen.'
  },
  parameters: {
    type: 'object',
    properties: {
      fileId: {
        type: 'string',
        description:
          'Id of the file the user uploaded in this chat (the id attribute of its <content> tag, only when can_use_as_template="true").'
      },
      filename: {
        type: 'string',
        description: 'Instead of "fileId": the name of the file, as it stands in this chat.'
      },
      targetLanguage: {
        type: 'string',
        description: 'Language code to translate into, such as "de", "en" or "pt-BR".'
      },
      sourceLanguage: {
        type: 'string',
        description: 'Optional language code of the file. Leave it out when you are not sure.'
      }
    },
    required: ['targetLanguage']
  }
};
