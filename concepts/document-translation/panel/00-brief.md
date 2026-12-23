> **Status:** panel input, kept to show what the panel started from. The [README](../README.md) wins.

# Brief for the panel: a document translation app

## What the owner asked (2026-12-23)

Users upload a Word, Excel, PowerPoint or PDF file and get the same file back in another language,
layout and formatting kept. "Everything has to work with our own tools": no DeepL, Azure or other
external translation service; the installation's own configured models translate. The owner wants
the spec, changes, designs and configurations; how to create, configure, run, operate and review a
translation; a pre-mortem per role and for the launch. The owner's strongest hint: **the visual
review matters most, especially for PowerPoint.** Implementation starts right after this panel.

## Facts from the code (verify what you rely on; cite path:line)

- Today `translator` (server/defaults/apps/translator.json) answers in chat text only.
- `server/services/documents/ooxml/opcPackage.js`: open/write OOXML packages safely, limits, rels.
- `server/services/documents/docx/wordTemplate.js` `replaceInParagraph`: text replacement across
  runs. `xlsx/mergeWorkbook.js`: keeps an uploaded workbook. `pptx/restylePptx.js`: changes an
  uploaded deck. `edit_docx/pptx/xlsx` only work on files iHub made (embedded source).
- `shared/documentExtraction/**`: reads docx, pptx, xlsx, pdf into text.
- `server/services/documents/renderService.js`: fresh worker thread per document, 45 s, 2 at once.
- `server/services/run/jobs/*`: RunExecutor/JobStore: durable queued jobs with quotas, cluster-safe
  takeover, stop, recipes per source. `server/routes/toolsService/*`: older OCR job page.
- `server/services/loop/LLMClient.js` `complete()`: model calls with usage, quota, guardrails.
- PDF: `@hyzyla/pdfium` (render pages, read), `pdfjs-dist`, `pdf-lib` + `@pdf-lib/fontkit`; DejaVu
  fonts only (no CJK, no Arabic). OCR returns text without positions.
- `client/src/features/slides/*`: draws decks iHub made, from the embedded plan. It cannot draw an
  uploaded or translated deck.
- App types today: chat, redirect, iframe (`appConfigSchema.js`, `AppRouterWrapper.jsx`).
- Sibling: redaction app, issue #4436, spec in concepts/guardrails-and-ai-monitoring/panel/05-redaction-app.md
  (upload, job, review, download; app type + preview flag). Not built. Share the frame, do not wait.
- #4004: engine for documents larger than the context window. Parked. Do not wait for it.
- Guardrails now exist (`server/services/guardrails/*`, content masking and blocking): a mask
  must not corrupt a translation.
- The image is `node:26-trixie-slim`. iHub also ships as npm/binary for Windows, macOS, Linux.
- iFinder's Access service converts Office to PDF (Apryse, licensed), only for documents of a
  connected source: no upload endpoint. Not usable for this without an iFinder change.
- LibreOffice (first lookup, 24.2 headless, simple files): docx, xlsx, pptx to PDF work. Per-slide
  images need pptx → PDF → page images (pdfium does that in iHub). PDF → docx gives fixed text
  boxes and loses tables: not a base for PDF translation.

## Starting position, to attack

1. A new app type `translation` behind a preview feature flag, off by default. Own screen: upload,
   target language, options, progress, review, download. Not a chat.
2. A translation job: read file → numbered segments (paragraph, cell, shape paragraph) → batches to
   the model as structured output → check (nothing missing, inline markers and numbers kept, length)
   → repair failed segments → write back into a copy of the original → fit → render → review.
3. Office first (docx, pptx, xlsx). PDF with our own tools too, in a later slice, honest about limits.
4. Visual review in three layers:
   a. always: a fit check computed from the file (text box size against text), shrink within limits,
      findings per slide;
   b. with an optional renderer (LibreOffice in its own container, "document renderer", never in the
      iHub image or process): page images of original and translation side by side;
   c. optionally a model with vision compares page pairs and reports overflow, overlap, leftovers.
   The user reviews side by side, edits a segment's text, re-renders, downloads.
5. Glossary: terms per app (admin) and per job (user); do-not-translate list.

## Rules

- Read CLAUDE.md of the repo; its rules on API design, observability, SSL whitelist, docs apply.
- Plain English, short sentences. Say what you checked, and mark guesses as guesses.
- The repository may be read by others: no customer names, no person's name.
- Write only your own report file; do not change code, do not commit, do not post to GitHub.
