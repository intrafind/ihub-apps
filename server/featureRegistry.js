import { ServiceError } from './utils/ServiceError.js';
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Feature Registry
 *
 * Central registry of all toggleable platform features.
 * Single source of truth for feature IDs, names, descriptions,
 * categories, and default states.
 *
 * @module featureRegistry
 */

export const featureRegistry = [
  {
    id: 'skills',
    name: { en: 'Agent Skills', de: 'Agent Skills' },
    description: {
      en: 'Folder-based skill definitions following the Agent Skills standard (agentskills.io)',
      de: 'Ordnerbasierte Skill-Definitionen nach dem Agent Skills Standard (agentskills.io)'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'workflows',
    name: { en: 'Workflows', de: 'Workflows' },
    description: {
      en: 'Agentic workflow automation for multi-step AI tasks',
      de: 'Agentische Workflow-Automatisierung für mehrstufige KI-Aufgaben'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'marketplace',
    name: { en: 'Marketplace', de: 'Marktplatz' },
    description: {
      en: 'Registry-based content discovery and one-click installation of apps, models, prompts, skills, workflows, and integrations',
      de: 'Registry-basierte Inhaltserkennung und Ein-Klick-Installation von Apps, Modellen, Prompts, Skills, Workflows und Integrationen'
    },
    category: 'content',
    default: true
  },
  {
    id: 'appGenerator',
    name: { en: 'App Drafts with AI', de: 'App-Entwürfe mit KI' },
    description: {
      en: 'Let people who manage apps describe a new app in a few sentences and have an AI model prepare the draft (Admin → Apps → New app). Each draft is a model call that counts against the usage limit of the person who asked for it; a person can prepare 30 drafts per hour. Turn it off to remove the description box; templates and empty apps stay available',
      de: 'Personen, die Apps verwalten, beschreiben eine neue App in wenigen Sätzen und lassen ein KI-Modell den Entwurf vorbereiten (Admin → Apps → Neue App). Jeder Entwurf ist ein Modellaufruf, der auf das Nutzungslimit der anfragenden Person angerechnet wird; eine Person kann 30 Entwürfe pro Stunde vorbereiten. Ausschalten entfernt das Beschreibungsfeld; Vorlagen und leere Apps bleiben verfügbar'
    },
    category: 'content',
    default: true
  },
  {
    // The conversation in the app editors (`POST /api/admin/apps/_revise`, `POST /api/apps/_revise`).
    // It hides or shows the conversation only: the routes are gated by `appGenerator`, so
    // "Improve with AI" on the instructions keeps working with this one off.
    id: 'appBuilderChat',
    name: { en: 'Change apps in a conversation', de: 'Apps im Gespräch ändern' },
    description: {
      en: 'People who edit an app tell an AI model in a conversation what to change, answer its questions and apply the change it proposes, next to the test chat of the app. Each turn of the conversation is a model call that counts against the usage limit of the person who asked; a person can ask for 60 turns per hour. Needs App Drafts with AI. Turn it off to hide the conversation; the form and "Improve with AI" stay available',
      de: 'Personen, die eine App bearbeiten, sagen einem KI-Modell im Gespräch, was es ändern soll, beantworten seine Rückfragen und übernehmen die vorgeschlagene Änderung, neben dem Test-Chat der App. Jeder Gesprächsschritt ist ein Modellaufruf, der auf das Nutzungslimit der anfragenden Person angerechnet wird; eine Person kann 60 Schritte pro Stunde anfragen. Erfordert App-Entwürfe mit KI. Ausschalten blendet das Gespräch aus; das Formular und „Mit KI verbessern“ bleiben verfügbar'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'integrations',
    name: { en: 'Integrations', de: 'Integrationen' },
    description: {
      en: 'External service integrations (Jira, Cloud Storage)',
      de: 'Externe Dienst-Integrationen (Jira, Cloud Storage)'
    },
    category: 'preview',
    default: true,
    preview: true
  },
  {
    id: 'promptsLibrary',
    name: { en: 'Prompts Library', de: 'Prompt-Bibliothek' },
    description: {
      en: 'Browsable library of reusable prompt templates',
      de: 'Durchsuchbare Bibliothek wiederverwendbarer Prompt-Vorlagen'
    },
    category: 'content',
    default: true
  },
  {
    // Help in the account menu (`/help`, `GET /api/help/*`): the user pages of the documentation.
    id: 'help',
    name: { en: 'Help', de: 'Hilfe' },
    description: {
      en: 'Help in the account menu: everyone who uses iHub can read and search the user guide and the FAQ that ship with this version. Turn it off to remove Help for users; admins still find the full documentation under Admin → Documentation',
      de: 'Hilfe im Kontomenü: Alle, die iHub nutzen, können das Benutzerhandbuch und die FAQ dieser Version lesen und durchsuchen. Ausschalten entfernt die Hilfe für Benutzer; Admins finden die vollständige Dokumentation weiterhin unter Admin → Dokumentation'
    },
    category: 'content',
    default: true
  },
  {
    id: 'usageTracking',
    name: { en: 'Usage Tracking', de: 'Nutzungsverfolgung' },
    description: {
      en: 'Track token usage, request counts, and costs per user/model',
      de: 'Token-Nutzung, Anfragenzählung und Kosten pro Benutzer/Modell verfolgen'
    },
    category: 'analytics',
    default: true
  },
  {
    id: 'tools',
    name: { en: 'Tool Calling', de: 'Tool-Aufrufe' },
    description: {
      en: 'Allow AI models to call external tools and functions',
      de: 'KI-Modellen erlauben, externe Tools und Funktionen aufzurufen'
    },
    category: 'ai',
    default: true
  },
  {
    id: 'toolSearch',
    name: { en: 'Tool Search', de: 'Tool-Suche' },
    description: {
      en: 'An app with more integration tools than fit a request sends its biggest integrations as a list and a search instead of in full: the model finds a tool with search_tools and the tools it finds are added to the request. Keeps requests small and tool choice sharp on apps with many integrations. Each app can switch it off or keep an integration always loaded',
      de: 'Eine App mit mehr Integrations-Tools, als in eine Anfrage passen, sendet ihre größten Integrationen als Liste und Suche statt vollständig: Das Modell findet ein Tool mit search_tools, und die gefundenen Tools werden der Anfrage hinzugefügt. Hält Anfragen klein und die Tool-Wahl treffsicher bei Apps mit vielen Integrationen. Jede App kann es abschalten oder eine Integration immer geladen halten'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'projects',
    name: { en: 'Projects', de: 'Projekte' },
    description: {
      en: 'Admin projects: knowledge linked to apps, workflows and agents (the successor of sources)',
      de: 'Admin-Projekte: Wissen, das mit Apps, Workflows und Agenten verknüpft ist (Nachfolger der Quellen)'
    },
    category: 'ai',
    default: true
  },
  {
    id: 'userProjects',
    name: { en: 'User Projects', de: 'Benutzerprojekte' },
    description: {
      en: 'Projects users create themselves: documents, instructions and chats, shared with roles',
      de: 'Projekte, die Benutzer selbst anlegen: Dokumente, Anweisungen und Chats, geteilt mit Rollen'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'userApps',
    name: { en: 'Personal apps', de: 'Persönliche Apps' },
    description: {
      en: 'Apps users build themselves, share with roles and publish',
      de: 'Apps, die Benutzer selbst erstellen, mit Rollen teilen und veröffentlichen'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'userWorkflows',
    name: { en: 'Personal workflows', de: 'Persönliche Workflows' },
    description: {
      en: 'Step-by-step workflows users build, share with roles and run themselves. Requires Workflows',
      de: 'Schritt-für-Schritt-Workflows, die Benutzer selbst erstellen, mit Rollen teilen und ausführen. Erfordert Workflows'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'agents',
    name: { en: 'Agents', de: 'Agenten' },
    description: {
      en: 'Agents users create themselves: a goal, instructions and tools, with chats that keep their work. Needs the group permission Use agents',
      de: 'Agenten, die Benutzer selbst anlegen: ein Ziel, Anweisungen und Werkzeuge, mit Chats, die ihre Arbeit behalten. Erfordert die Gruppenberechtigung Agenten nutzen'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'goalRuns',
    name: { en: 'Work Until Done', de: 'Bis zum Ergebnis arbeiten' },
    description: {
      en: 'In a chat of an agent, the user can give a goal: the agent works turn after turn, and a check after each turn decides whether the goal is met. Needs Agents',
      de: 'Im Chat eines Agenten kann der Benutzer ein Ziel vorgeben: Der Agent arbeitet Runde um Runde, und eine Prüfung nach jeder Runde entscheidet, ob das Ziel erreicht ist. Erfordert Agenten'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'agentPlannedMode',
    name: { en: 'Agents With a Plan', de: 'Agenten mit Plan' },
    description: {
      en: 'An agent can work with a plan: it looks around first, writes a plan of steps with the criteria the result must meet, and the plan runs step by step, optionally after your approval. Needs Agents',
      de: 'Ein Agent kann mit einem Plan arbeiten: Er sieht sich zuerst um, schreibt einen Plan aus Schritten mit den Kriterien, die das Ergebnis erfüllen muss, und der Plan läuft Schritt für Schritt, auf Wunsch erst nach Ihrer Freigabe. Erfordert Agenten'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'agentLearning',
    name: { en: 'Agents That Learn', de: 'Lernende Agenten' },
    description: {
      en: 'Once a day, an agent whose owner turned it on reads its finished runs and proposes lessons it saw again and again: a rule for its instructions or a note for its memory. The owner approves, edits or rejects each one. Needs Agents',
      de: 'Einmal am Tag liest ein Agent, bei dem sein Besitzer es eingeschaltet hat, seine abgeschlossenen Läufe und schlägt Lektionen vor, die er immer wieder gesehen hat: eine Regel für seine Anweisungen oder eine Notiz für sein Gedächtnis. Der Besitzer übernimmt, ändert oder lehnt jede ab. Erfordert Agenten'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'compareMode',
    name: { en: 'Compare Mode', de: 'Vergleichsmodus' },
    description: {
      en: 'Compare responses from two different AI models side-by-side',
      de: 'Antworten von zwei verschiedenen KI-Modellen nebeneinander vergleichen'
    },
    category: 'ai',
    default: false
  },
  // `chatHistoryPreview` lived here and gated a sidebar section and a /chats
  // page backed by fixtures. The history UI is now driven by the durable-chat
  // store, so `chatPersistence` is the single switch for keeping chats and
  // showing them (every chat is stored; without it each one is temporary). A
  // saved `chatHistoryPreview: true` is deliberately *not* promoted to it — the preview showed sample data, and this one writes real
  // conversations to disk — so V097 warns instead of deciding.
  {
    id: 'chatPersistence',
    name: { en: 'Chat History', de: 'Chatverlauf' },
    description: {
      en: 'Keep chats in a history signed-in users can reopen on any device — a run keeps going when the browser closes and its answer is waiting in the chat. Every chat is stored on the server either way; without this, each one is temporary: never listed, and deleted after the temporary-chat retention period (24 hours by default)',
      de: 'Chats in einem Verlauf behalten, den angemeldete Benutzer auf jedem Gerät wieder öffnen können — ein Lauf geht weiter, wenn der Browser geschlossen wird, und seine Antwort wartet im Chat. Gespeichert wird jeder Chat ohnehin auf dem Server; ohne diese Funktion ist jeder temporär: nie aufgelistet und nach der Aufbewahrungsdauer für temporäre Chats gelöscht (standardmäßig 24 Stunden)'
    },
    category: 'content',
    default: true
  },
  {
    id: 'chatSharing',
    name: { en: 'Chat Sharing', de: 'Chats teilen' },
    description: {
      en: 'Let users share a stored chat as a read-only link — with users they pick, with anyone signed in, or publicly without sign-in. Requires Chat History. Which of the three is offered, and the limits on a link, are set under Admin → Chat History',
      de: 'Nutzer können einen gespeicherten Chat als schreibgeschützten Link teilen — mit ausgewählten Nutzern, mit allen Angemeldeten oder öffentlich ohne Anmeldung. Erfordert den Chatverlauf. Welche der drei Varianten angeboten werden und die Grenzen eines Links werden unter Admin → Chat-Verlauf festgelegt'
    },
    category: 'content',
    default: false
  },
  {
    id: 'scheduledTasks',
    name: { en: 'Scheduled Tasks', de: 'Geplante Aufgaben' },
    description: {
      en: 'Let users save a prompt as a task that runs by itself — once, on an interval, daily, weekly, monthly, by cron or on demand — as the user, with the app’s tools and integrations. Every run is its own chat. Requires Chat History. Who may create tasks is a group permission; limits are set under Admin → Scheduled Tasks',
      de: 'Nutzer speichern einen Prompt als Aufgabe, die von selbst läuft — einmalig, im Intervall, täglich, wöchentlich, monatlich, per Cron oder auf Abruf — als der Nutzer, mit den Tools und Integrationen der App. Jeder Lauf ist ein eigener Chat. Erfordert den Chatverlauf. Wer Aufgaben anlegen darf, ist eine Gruppenberechtigung; Grenzen werden unter Admin → Geplante Aufgaben festgelegt'
    },
    category: 'content',
    default: true
  },
  {
    id: 'shortLinks',
    name: { en: 'Short Links', de: 'Kurzlinks' },
    description: {
      en: 'Create short URLs linking directly to specific apps',
      de: 'Kurz-URLs erstellen, die direkt zu bestimmten Apps führen'
    },
    category: 'content',
    default: true
  },
  {
    id: 'feedback',
    name: { en: 'Response Feedback', de: 'Antwort-Feedback' },
    description: {
      en: 'Let users rate AI responses with stars and an optional comment. Individual apps can opt out with `features.feedback: false`; storing what was submitted is controlled separately by Feedback Tracking',
      de: 'Benutzer KI-Antworten mit Sternen und einem optionalen Kommentar bewerten lassen. Einzelne Apps können sich mit `features.feedback: false` abmelden; die Speicherung des Eingereichten steuert separat das Feedback-Tracking'
    },
    category: 'content',
    default: true
  },
  {
    id: 'export',
    name: { en: 'Export', de: 'Export' },
    description: {
      en: 'Enable exporting chat conversations and canvas content in various formats (JSON, JSONL, Markdown, HTML, PDF)',
      de: 'Exportieren von Chat-Unterhaltungen und Canvas-Inhalten in verschiedenen Formaten (JSON, JSONL, Markdown, HTML, PDF) aktivieren'
    },
    category: 'content',
    default: true
  },
  {
    id: 'structuredDocumentExtraction',
    name: { en: 'Structured document extraction', de: 'Strukturierte Dokumentextraktion' },
    description: {
      en: 'Keep headings, chapter and list numbers, tables, footnotes, headers and footers of Word files, slide titles and tables of PowerPoint files, OpenDocument files (LibreOffice), spreadsheets as tables (Excel files in uploads only) and page markers, headings and tables of PDF files when uploaded files — and files sent through the API — are turned into text for the model. Turn off to return to plain text extraction; users get the change after reloading the page (at the latest after 30 minutes).',
      de: 'Überschriften, Kapitel- und Listennummern, Tabellen, Fußnoten, Kopf- und Fußzeilen von Word-Dateien, Folientitel und Tabellen von PowerPoint-Dateien, OpenDocument-Dateien (LibreOffice), Tabellenblätter als Tabellen (Excel-Dateien nur bei Uploads) sowie Seitenmarker, Überschriften und Tabellen von PDF-Dateien beibehalten, wenn hochgeladene und über die API gesendete Dateien für das Modell in Text umgewandelt werden. Ausschalten stellt die reine Textextraktion wieder her; Nutzer erhalten die Änderung nach dem Neuladen der Seite (spätestens nach 30 Minuten).'
    },
    category: 'content',
    default: true
  },
  {
    id: 'toolsService',
    name: { en: 'Tools Service', de: 'Tools-Dienst' },
    description: {
      en: 'Background processing tools like AI OCR with progress tracking',
      de: 'Hintergrund-Verarbeitungstools wie AI-OCR mit Fortschrittsverfolgung'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'redaction',
    name: { en: 'Redaction', de: 'Schwärzen' },
    description: {
      en: 'Apps that find personal data in a document, let the user review it and return the document redacted',
      de: 'Apps, die personenbezogene Daten in einem Dokument finden, sie prüfen lassen und das Dokument geschwärzt zurückgeben'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'voiceMode',
    name: { en: 'Voice Mode', de: 'Sprachmodus' },
    description: {
      en: 'Spoken conversation with an app: talk, hear the answer read aloud, and interrupt at any time. Needs a speech-to-text and a text-to-speech model (Admin → Voice Input).',
      de: 'Gesprochene Unterhaltung mit einer App: sprechen, die Antwort vorgelesen bekommen und jederzeit unterbrechen. Benötigt ein Speech-to-Text- und ein Text-to-Speech-Modell (Admin → Spracheingabe).'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'runLog',
    name: { en: 'Run Ledger (RunLog)', de: 'Run-Ledger (RunLog)' },
    description: {
      en: 'Persist an append-only per-run event ledger (chats, workflows, agents, inference) under contents/data/run-log for audit, replay and durable interactions',
      de: 'Ein anhängbares Ereignis-Ledger pro Lauf (Chats, Workflows, Agenten, Inferenz) unter contents/data/run-log für Audit, Replay und dauerhafte Interaktionen speichern'
    },
    // On by default and not `preview`: durable chats depend on the ledger. A
    // feature that leaves preview also leaves the Preview category — a row
    // under that heading without the badge reads as an oversight in the one
    // place an admin decides what to trust.
    category: 'platform',
    default: true
  },
  {
    id: 'chatPostStream',
    name: { en: 'Chat answers on one connection', de: 'Chat-Antworten über eine Verbindung' },
    description: {
      en: 'The browser receives a chat answer on the request that sent the message, instead of opening a second stream connection first. Fewer connections per message and less traffic between server workers; turn it off to go back to the separate stream',
      de: 'Der Browser empfängt eine Chat-Antwort über die Anfrage, mit der die Nachricht gesendet wurde, statt zuerst eine zweite Stream-Verbindung zu öffnen. Weniger Verbindungen pro Nachricht und weniger Verkehr zwischen den Server-Workern; ausschalten, um zum separaten Stream zurückzukehren'
    },
    category: 'platform',
    // Off until measured (rollout phase 5 turns it on).
    default: false
  },
  {
    id: 'parallelToolCalls',
    name: {
      en: 'Read-only tool calls side by side',
      de: 'Lesende Tool-Aufrufe nebeneinander'
    },
    description: {
      en: 'When a model asks for several tool calls in one step and all of them only read (a search, a page read, a document lookup), a chat runs up to four of them at the same time instead of one after the other. A call that changes something, asks a question or needs an approval still runs alone. A model can be excluded in its settings',
      de: 'Fordert ein Modell in einem Schritt mehrere Tool-Aufrufe an, die alle nur lesen (eine Suche, das Lesen einer Seite, das Nachschlagen in Dokumenten), führt ein Chat bis zu vier davon gleichzeitig aus statt nacheinander. Ein Aufruf, der etwas ändert, eine Frage stellt oder eine Freigabe braucht, läuft weiterhin allein. Ein Modell kann in seinen Einstellungen ausgenommen werden'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'steering',
    name: {
      en: 'Messages while iHub is working',
      de: 'Nachrichten während der Antwort'
    },
    description: {
      en: 'While an answer is being written, the person it is written for can send a message into it: iHub reads it at its next step, or sends it as the next message once the answer is done. A message that waits can be removed until iHub has read it. The chat page offers it in its input (Stop and Send are then two buttons); the Outlook add-in and the browser extension do not',
      de: 'Während eine Antwort geschrieben wird, kann die Person, für die sie geschrieben wird, eine Nachricht hineinschicken: iHub liest sie beim nächsten Schritt oder sendet sie als nächste Nachricht, sobald die Antwort fertig ist. Eine wartende Nachricht kann entfernt werden, bis iHub sie gelesen hat. Die Chat-Seite bietet dies in ihrer Eingabe an (Stoppen und Senden sind dann zwei Schaltflächen); das Outlook-Add-in und die Browser-Erweiterung nicht'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'subAgents',
    name: {
      en: 'Sub-agents',
      de: 'Sub-Agenten'
    },
    description: {
      en: 'A chat can hand parts of a task to sub-agents: each works on its own with read-only tools and reports back to the chat. Each app sets how much it may delegate (Delegation in the app editor). A sub-agent works in a hidden chat that is not listed and is deleted with the chat it worked for',
      de: 'Ein Chat kann Teile einer Aufgabe an Sub-Agenten übergeben: Jeder arbeitet selbstständig mit lesenden Tools und berichtet dem Chat. Jede App legt fest, wie viel sie übergeben darf (Delegation im App-Editor). Ein Sub-Agent arbeitet in einem verborgenen Chat, der nicht aufgelistet und mit dem Chat gelöscht wird, für den er gearbeitet hat'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'followUps',
    name: {
      en: 'Follow-ups in a chat',
      de: 'Wiedervorlagen im Chat'
    },
    description: {
      en: 'A chat can come back to itself once at a later time, without the user: asked to check again tomorrow at 9, iHub answers in the same chat then. Only in a saved chat, only for users whose groups allow unattended work, and never for guests. Requires Scheduled Tasks. Limits are set in platform.json under followUps',
      de: 'Ein Chat kann einmal zu einer späteren Zeit von selbst weitermachen, ohne den Nutzer: gebeten, morgen um 9 noch einmal nachzusehen, antwortet iHub dann im selben Chat. Nur in einem gespeicherten Chat, nur für Nutzer, deren Gruppen unbeaufsichtigte Ausführung erlauben, und nie für Gäste. Erfordert geplante Aufgaben. Grenzen werden in platform.json unter followUps festgelegt'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'documentTranslation',
    name: {
      en: 'Document translation',
      de: 'Dokumente übersetzen'
    },
    description: {
      en: 'People can translate whole PowerPoint, Word and Excel files with a model of this installation and get the file back with its design. Turns on apps of the type "Translate documents" and the skill "translate-document" for chats and agents. Files are kept for a limited time (Admin → Limits & retention)',
      de: 'Ganze PowerPoint-, Word- und Excel-Dateien mit einem Modell dieser Installation übersetzen und die Datei mit ihrer Gestaltung zurückbekommen. Schaltet Apps vom Typ „Dokumente übersetzen“ und den Skill „translate-document“ für Chats und Agenten ein. Die Dateien werden begrenzte Zeit aufbewahrt (Admin → Limits & Aufbewahrung)'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'documentTranslationPdf',
    name: {
      en: 'Document translation: PDF files',
      de: 'Dokumente übersetzen: PDF-Dateien'
    },
    description: {
      en: 'Also translate PDF files. Needs "Document translation". In a PDF, text cannot move to the next page: the translation looks similar, not the same, and is meant for reading. Scanned pages stay as they are',
      de: 'Auch PDF-Dateien übersetzen. Braucht „Dokumente übersetzen“. In einem PDF kann Text nicht auf die nächste Seite rücken: Die Übersetzung sieht ähnlich aus, nicht gleich, und ist zum Lesen gedacht. Gescannte Seiten bleiben, wie sie sind'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'pptxScripts',
    name: {
      en: 'Presentations from scripts',
      de: 'Präsentationen per Skript'
    },
    description: {
      en: 'Apps with the "pptx-script" skill can have the model write a PptxGenJS script that builds a presentation, with every shape placed freely. The script runs on this server in a separate Node.js process that cannot write files, start programs or reach the network, with a time and memory limit. Only for testing alongside the regular presentation tool: Node.js limits what the script can reach, but this is no full sandbox',
      de: 'Apps mit dem Skill "pptx-script" können das Modell ein PptxGenJS-Skript schreiben lassen, das eine Präsentation erstellt und jede Form frei platziert. Das Skript läuft auf diesem Server in einem eigenen Node.js-Prozess, der keine Dateien schreiben, keine Programme starten und nicht ins Netzwerk kann, mit Zeit- und Speichergrenze. Nur zum Testen neben dem regulären Präsentationswerkzeug: Node.js begrenzt, was das Skript erreicht, ist aber keine vollständige Sandbox'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    id: 'caseFiles',
    name: { en: 'Case Files', de: 'Falldateien' },
    description: {
      en: 'Signed-in people can save one of their own answers as a file for support (More actions → Save for support). The file shows what iHub did, step by step. The person chooses whether it holds the texts too, with personal data and keys replaced, and reads it before saving. Nothing is sent. Administrators can save files without texts in Admin → Runs and Admin → Feedback whether this is on or off',
      de: 'Angemeldete Personen können eine ihrer eigenen Antworten als Datei für den Support speichern (Weitere Aktionen → Für den Support speichern). Die Datei zeigt Schritt für Schritt, was iHub getan hat. Die Person entscheidet, ob sie auch die Texte enthält, in denen personenbezogene Daten und Schlüssel ersetzt sind, und liest sie vor dem Speichern. Es wird nichts versendet. Administratoren können Dateien ohne Texte unter Admin → Läufe und Admin → Feedback speichern, auch wenn dies aus ist'
    },
    category: 'content',
    default: false
  },
  {
    id: 'activity',
    name: {
      en: 'Activity',
      de: 'Aktivität'
    },
    description: {
      en: 'An Activity entry in the sidebar opens a page where each signed-in person sees their own running and waiting work: what needs them (an approval, a question, a run that stopped and waits for their choice) and what is running, across chats and scheduled tasks. A row opens the chat or task where the person answers; a running row can be stopped. The number on the entry counts only what needs the person. With Notifications on, the bell opens the page instead of an entry of its own. Until you set it, it is on wherever Workflows is on',
      de: 'Ein Eintrag „Aktivität“ in der Seitenleiste öffnet eine Seite, auf der jede angemeldete Person ihre eigene laufende und wartende Arbeit sieht: was auf sie wartet (eine Freigabe, eine Frage, ein Lauf, der angehalten hat und auf ihre Entscheidung wartet) und was läuft, über Chats und geplante Aufgaben hinweg. Eine Zeile öffnet den Chat oder die Aufgabe, in der die Person antwortet; eine laufende Zeile kann gestoppt werden. Die Zahl am Eintrag zählt nur, was auf die Person wartet. Sind Benachrichtigungen an, öffnet die Glocke die Seite statt eines eigenen Eintrags. Solange Sie es nicht festlegen, ist es überall dort an, wo Workflows an ist'
    },
    category: 'preview',
    default: false,
    // Until an admin sets it, Activity is on wherever workflows are: a run that
    // waits for a person's answer then shows in the sidebar's count.
    defaultFrom: 'workflows',
    preview: true
  },
  {
    id: 'notifications',
    name: {
      en: 'Notifications',
      de: 'Benachrichtigungen'
    },
    description: {
      en: 'A bell in the sidebar lists what happened while a person was away: scheduled tasks and workflows that finished or failed, chats that answered, messages from tasks, chats shared with them and changes to their projects. Each person marks them as read on every device; opening the chat or result marks it too. Admins can publish announcements',
      de: 'Eine Glocke in der Seitenleiste listet, was passiert ist, während eine Person nicht da war: geplante Aufgaben und Workflows, die fertig oder fehlgeschlagen sind, Chats, die geantwortet haben, Nachrichten von Aufgaben, mit ihr geteilte Chats und Änderungen an ihren Projekten. Jede Person markiert sie auf allen Geräten als gelesen; das Öffnen des Chats oder Ergebnisses tut das auch. Admins können Ankündigungen veröffentlichen'
    },
    category: 'preview',
    default: false,
    preview: true
  },
  {
    // The model of the browser check (#4437, `services/guardrails/browserModel.js`).
    id: 'guardrailBrowserModel',
    name: {
      en: 'Find names in the browser',
      de: 'Namen im Browser finden'
    },
    description: {
      en: 'Guardrails can find names and addresses while a message is typed, with a small entity model that runs in the browser. Nothing is sent for this check. Needs an entity model offered to browsers (Admin → Models) and a guardrail that uses it. Each browser downloads about 11 MB once',
      de: 'Guardrails können Namen und Adressen schon beim Tippen finden, mit einem kleinen Entitätenmodell, das im Browser läuft. Für diese Prüfung wird nichts gesendet. Benötigt ein Entitätenmodell, das Browsern angeboten wird (Admin → Modelle), und eine Guardrail, die es nutzt. Jeder Browser lädt einmalig etwa 11 MB herunter'
    },
    category: 'preview',
    default: false,
    preview: true
  }
];

export const featureCategories = {
  preview: { name: { en: 'Preview', de: 'Vorschau' }, order: 1 },
  ai: { name: { en: 'AI Capabilities', de: 'KI-Funktionen' }, order: 2 },
  content: { name: { en: 'Content', de: 'Inhalte' }, order: 3 },
  analytics: { name: { en: 'Analytics', de: 'Analytik' }, order: 4 },
  platform: { name: { en: 'Platform', de: 'Plattform' }, order: 5 }
};

/**
 * Resolve all features with their current enabled state.
 * Merges registry defaults with the saved feature configuration.
 *
 * @param {Object} featureConfig - Saved feature flags from features.json
 * @returns {Object[]} Array of feature objects with `enabled` field
 */
export function resolveFeatures(featureConfig = {}) {
  return featureRegistry.map(f => ({
    ...f,
    enabled: isFeatureEnabled(f.id, featureConfig)
  }));
}

/**
 * The state of a feature an admin has not set: its `default`, or, for an entry
 * with `defaultFrom`, the state of the feature it follows.
 *
 * @param {Object} entry - A registry entry.
 * @param {Object} featureConfig - Saved feature flags from features.json
 * @returns {boolean}
 */
function defaultOf(entry, featureConfig) {
  if (entry.defaultFrom) return isFeatureEnabled(entry.defaultFrom, featureConfig);
  return entry.default;
}

/**
 * Check if a specific feature is enabled.
 *
 * @param {string} featureId - Feature ID to check
 * @param {Object} featureConfig - Saved feature flags from features.json
 * @returns {boolean} True if the feature is enabled
 */
export function isFeatureEnabled(featureId, featureConfig = {}) {
  const entry = featureRegistry.find(f => f.id === featureId);
  if (!entry) return true; // Unknown features are enabled by default
  return featureConfig[featureId] ?? defaultOf(entry, featureConfig);
}

/**
/** The ids of all registered features. */
export const FEATURE_IDS = featureRegistry.map(f => f.id);

/**
 * Whether every feature an app lists in `requiredFeatures` is on. An app whose
 * features are not all on is unavailable to users, like a disabled app. An id
 * the registry does not know (a typo) counts as off, so the app stays hidden.
 *
 * @param {Object} app - App config
 * @param {Object} featureConfig - Saved feature flags from features.json
 * @returns {boolean} True if the app requires no feature that is off
 */
export function areAppFeaturesEnabled(app, featureConfig = {}) {
  const required = Array.isArray(app?.requiredFeatures) ? app.requiredFeatures : [];
  return required.every(
    featureId => FEATURE_IDS.includes(featureId) && isFeatureEnabled(featureId, featureConfig)
  );
}

/**
 * Express middleware factory that gates a route behind a feature flag.
 * Returns 403 with code FEATURE_DISABLED when the feature is off.
 *
 * @param {string} featureId - Feature ID to check
 * @returns {Function} Express middleware
 */
export function requireFeature(featureId) {
  // Lazy import to avoid circular dependency at module load time
  let _configCache;
  return async (req, res, next) => {
    if (!_configCache) {
      _configCache = (await import('./configCache.js')).default;
    }
    if (!isFeatureEnabled(featureId, _configCache.getFeatures())) {
      return next(new ServiceError('FEATURE_DISABLED', `Feature '${featureId}' is not enabled`));
    }
    next();
  };
}
