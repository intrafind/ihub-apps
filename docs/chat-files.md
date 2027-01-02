---
description: "Where iHub stores files attached to chats and scheduled tasks, and how long it keeps them."
audience: admin
type: reference
---

# Chat and Task Files

Files users attach to a chat or to a scheduled task are stored by the server, so the assistant keeps
reading them on every later turn, after a reload and on other devices. The design is in
[`concepts/chat-files/README.md`](../concepts/chat-files/README.md).

The files of earlier turns go back to the model in full only while they fit a quarter of the
context window. An older file is named in the prompt but not repeated, and the model reads it
with the `chat_files_read` tool when it needs it (see
[What earlier turns give the model](chat-persistence.md#what-earlier-turns-give-the-model)).

## Calculate with uploaded tables

Ask for totals, averages, rankings or comparisons over a CSV, TSV or Excel file, and the answer is
calculated, not estimated. The model writes one database query (SQL) and iHub runs it with the
`chat_files_query` tool. Nothing has to be switched on. The model must support tools, and the chat
must be stored.

- Each text file is one table, and so is each sheet of a workbook. A file with one table is also found
  by its file name.
- German and English numbers are both read, such as `1.234,56` and `1,234.56`. If a column can be
  read both ways, iHub takes the form of the table's other columns. If they don't show one, the
  column stays text, and the model is told so.
- If rows are in a table twice, as after a double export, the model is told how many. It can then count
  each of them once.
- Percentages become fractions: `12%` is `0.12`, as in Excel. The model is told so.
- Numbers with a leading zero, such as postcodes, and numbers of more than 15 digits stay text.
- From 20,000 characters on, the model gets the first rows of the table instead of the whole text. It
  calculates with the tool, and can read the rest. Answers are faster and cost fewer tokens.
- A query only reads. It runs in a process of its own, without network access, without the server's
  secrets and with limits: 20 seconds with reading the files, 30 MB of files and
  200 result rows.
- Models whose own web search takes no other tools, such as Gemma and Gemini before version 3,
  calculate instead. In a chat with a table they search the web only with an installed search engine.
- iHub reads the original file. If it is no longer kept, a CSV file is read from its stored text. If
  that text is only the beginning of the file, the model is told that totals are too low. An Excel
  file cannot be calculated with. If your server keeps only the text of uploads
  (`uploads.storageMode`), use CSV files.

Each call counts in the tool metrics under the tool name `chat_files_query`, with its duration and
its outcome. The wait for a free place has its own metrics, see
[Telemetry](telemetry.md).

## What is stored

Every file has a metadata document, the extracted text, optional page images (scanned PDFs) and
optionally the original. Scopes:

| Scope  | Belongs to                               | Original TTL                | Removed with                  |
| ------ | ---------------------------------------- | --------------------------- | ----------------------------- |
| `chat` | a chat (uploads, e-mails, meetings, pages, tool results) | `originalRetentionDays`     | the chat, or the file         |
| `task` | a scheduled task definition              | none (kept while it exists) | the task, or the file         |
| `user` | a user of the Inference API (`/v1/files`) | `originalRetentionDays`     | `DELETE /v1/files/:id`        |

## In the UI

![An attached file under the composer: name, size and the text extracted from it](assets/screenshots/chat-file-attached.png)

- **Composer.** A file is uploaded in the background as soon as it is attached (not when the message is
  sent) and the message then names it by id. In `client_text_only` mode only the text the browser
  extracted is uploaded.
- **Attachment chips.** Each chip under the composer says what the assistant gets from the file: the
  characters of text extracted from a document, the page images sent instead for a scan without a text
  layer, the size an image is sent in; once the server stored the file it also says when only the text is
  kept or the text was shortened. A file that came from a cloud storage or an integration (such as an
  iFinder document opened from a link) has buttons to **download the original** and, for a document,
  **the extracted text** as `<name>.txt`; a local file is the user's own already and has none.
- **iFinder documents…** in the composer's **+** menu opens the iFinder browser over the chat, in
  apps that bind iFinder: picked documents are attached as files, and an attached search makes the
  chat's iFinder searches run only inside it (see
  [iFinder → Attach from iFinder in a chat](iFinder-Integration.md#attach-from-ifinder-in-a-chat)).
- **Files in a message.** The files of a sent message are shown as cards above it, never as markup
  inside its text: a message's content is exactly the text that was typed. A card shows the name,
  the type and, while the original is kept, the size. For a message sent in the current session it
  also says what the assistant got from the file (the same line as the composer chip) and an image
  has a thumbnail. After a reload the same cards show name, type and size, and the same line for
  a document the server stored (the characters or page images it read, shortened, text only): the
  server keeps those numbers on the file's descriptor. A message stored before that shows no line
  rather than a guess. A picture is kept by the server too (see [Pictures](#pictures)), so after
  a reload an image shows its thumbnail again, and its card opens the picture in the
  [workspace pane](artifacts.md#the-workspace-pane), as a document's card does; a picture sent in
  the current session is shown from memory and opens from the next reload on. A stored document
  opens in the pane with a click or Enter, and its card is highlighted while it is open there.
  Audio is not stored: it is a card without a player. More than four cards fold into **+N more
  files** (more than three on a narrow screen). In a shared chat a card follows the share: a file
  the owner did not share is marked as such and does not open.
- **In the Outlook task pane and the browser extension.** The cards open their file in the same
  workspace pane, which there is always a full-screen sheet over the chat with **Back to chat**.
  While a mail is being written, **Attach to email** is a visible button of its header.
- **Which files a model takes.** Images are offered only when the selected model has vision, audio
  only when it takes audio (or is a transcription model); documents are offered to every model
  but a transcription one. An image attached before the model was switched to one without vision
  stops the message with a note, as audio does. When the app allows an image, sound or video and the
  selected model cannot take it, the uploader says so ("… is not supported by the selected model.
  Please choose a different model"); when the app itself does not offer the type, it answers with the
  list of formats it does accept.
- **Files in the workspace pane.** The chat header's **Files** button (or Ctrl/Cmd+.) opens the
  Files index of the [workspace pane](artifacts.md#the-workspace-pane) next to the chat, with the tabs
  **Generated**, **Uploaded** (what the user and the add-ins put into the chat, including e-mails,
  meetings and pages) and **Sources**. Each uploaded file shows its type, size, pages and storage
  state (original saved, original removed, text only); a click opens its detail: a preview of the
  text the assistant reads (or the pages of a Word file or presentation, with a
  [PDF conversion service](pdf-preview.md)), **Download original** in the header, and **Download text** and **Delete
  file** in its ⋯ menu. A file card above a message opens the file's detail directly; its back
  link leads to the list. While a mail is being written in the Outlook task pane, **Attach to
  email** attaches the file to it (in ⋯ elsewhere). Text selected in an uploaded file can be quoted
  into the composer with **Ask about**.
- **Export.** The JSON and JSONL export of a chat carry a message's text and, for a message with
  files, a short list per file (id, kind, name, type and size; no size once only the text is kept).
  They never carry the contents of a file, the images or the audio, which a message sent in the
  current session still holds in memory. Markdown, HTML and text exports are unchanged.
- **Task editor.** A scheduled task's form has a **Sources** section. It adds files, texts, web
  pages, iHub pages, documents of connected systems and documents of projects. What comes from
  another place can be read again before every run; if that fails, the run uses the last stored
  version and says so (see [Scheduled Tasks](scheduled-tasks.md#sources)).
- **E-mail attachments.** The same attachment is stored once per chat: a second copy with the same
  name and content (byte hash, or text hash when no original is kept) is recognised and not stored
  again.
- **Large tool results.** A binary file a tool returns is moved out of the model's context into the
  chat's files before it is logged, so a large result never reaches the transcript as base64.

## Pictures

A picture the user attaches to a message (a photo, a screenshot) is sent to the model inline. So
that its thumbnail survives a reload, the server also keeps it, as it was sent to the model (the
resized copy), in the chat's files with the origin `image`.

- **Policy.** A picture follows the policy of an original: it is stored only in the
  `original_and_text` mode (an app's `uploads.storageMode` counts), and not when uploads are off.
  In `server_text_only` and `client_text_only` nothing of a picture is kept, and the card stays a
  named tile after a reload. Only PNG, JPEG, GIF, WebP and BMP are kept, recognised by their
  bytes, never SVG; anything else is still sent to the model and just not kept.
- **Quotas.** Its bytes count against the per-file, per-chat, per-user and server limits like any
  file. It takes **no file slot** (`maxChatFiles`): a chat of screenshots still has room for
  documents. A picture a quota refuses never stops the message; it is only not kept. It never
  makes room by evicting: when the user or the server is full, a picture is simply not stored, and
  the oldest originals of documents are evicted only to make room for a document.
- **Retention.** It lives as long as an original (`originalRetentionDays`, default 14, and it is
  among the first to go when `evictOldestOriginalsOnQuota` needs room). When its original goes, the
  whole file goes with it, since nothing else is stored; the card then shows its tile. A chat share
  that includes the file keeps it while the share is active.
- **Privacy.** Only the owner of the chat reads it. It appears in **Files → Uploaded** with
  preview, **Download original** and **Delete file** (deleting it also removes its thumbnail from
  the cards), and is removed with the chat. In a [chat share](chat-sharing.md) a viewer sees its
  thumbnail and can open it only when the owner shared the originals (`uploadedFilesAccess:
  original`) and left the picture ticked; with text-only access a picture has nothing to share and
  is not listed.
- **The model.** A picture is not a document: the model does not list it with `chat_files_list`,
  and later turns do not repeat it as a file. Sending the same picture again (a resend, a
  regenerated answer) does not store it twice.
- **Regenerating after a reload.** The browser no longer holds the picture's data after a reload,
  so a turn regenerated then goes to the model **without the picture** (this was already so before
  pictures were stored; the card used to vanish). The card keeps its thumbnail but no longer says
  "sent to the model" for that turn (`sentToModel: false` on its descriptor). Sending the stored
  picture again would need the server to check that the selected model takes images; it does not.

## Text recognition in chats

By default a picture goes to the model as an image, and a scanned PDF (no text layer) as up to five
page images, on **every** turn; a model without vision cannot read either. With **Read images and
scanned PDFs in chats as text** switched on (`platform.uploads.recognizeText`, or per app
`app.uploads.recognizeText`) and a text recognition engine ready (a model, `platform.ocr.modelId`, or
an OCR integration, `platform.ocr.engine`; see
[Projects → Images and scanned PDFs](projects.md#images-and-scanned-pdfs)):

- An attached image (PNG, JPEG, GIF, WebP) is stored as a document: the recognition engine reads its
  text **once**, and the chat model gets that text on every turn, also a model without vision.
- A PDF without a text layer is read the same way instead of being sent as page images; a PDF with
  some scanned pages gets the recognized text in place of those pages, and per
  `platform.ocr.pages` the pages with large pictures or drawings, or all pages, are read too (see
  [Projects → Images and scanned PDFs](projects.md#images-and-scanned-pdfs)). No page images are
  kept.
- The file says so (`meta.recognized`: model or OCR integration, pages, date; "Text recognized" on
  its card). At most
  `platform.ocr.maxPages` pages are read per file.
- A failure refuses the upload: `OCR_FAILED` (502, the engine refused or failed), `OCR_UNAVAILABLE`
  (400, the engine is not available: a model that cannot read images, an OCR integration switched
  off), `OCR_NO_TEXT` (400, no text found).
- The pages go to the engine when the file is attached: the provider of the model, or the OCR
  service.

Switched off, nothing changes: pictures and scanned PDFs are sent as images, as described above.

## Platform settings (`platform.uploads`)

Edited in **Admin → Chat history → Uploaded files**.

| Setting                       | Default        | Meaning                                                                                  |
| ----------------------------- | -------------- | ---------------------------------------------------------------------------------------- |
| `enabled`                     | `true`         | Store uploaded files on the server                                                       |
| `storageMode`                 | `original_and_text` | `original_and_text`, `server_text_only` or `client_text_only` (app override: `app.uploads.storageMode`) |
| `originalRetentionDays`       | `14`           | Days an original is kept; `0` keeps it as long as the chat. The text stays with the chat (a picture goes whole) |
| `evictOldestOriginalsOnQuota` | `true`         | When a user or the server is full, drop the oldest chat originals before refusing        |
| `recognizeText`               | `false`        | Read images and scanned PDFs as text with the text recognition engine (app override: `app.uploads.recognizeText`); see [Text recognition in chats](#text-recognition-in-chats) |
| `quotas.maxFileBytes`         | 25 MB          | One file                                                                                 |
| `quotas.maxChatBytes` / `maxChatFiles` | 100 MB / 25 | One chat or one task                                                                  |
| `quotas.maxUserBytes`         | 1 GB           | One user (chats, tasks, API files)                                                       |
| `quotas.maxServerBytes`       | 50 GB          | The whole server                                                                         |
| `quotas.maxApiFiles` / `maxApiBytes` | 200 / 1 GB | One Inference API user's files (`/v1/files`, scope `user`); they do not use the per-chat limits |

The server-wide total is a counter document in the `chat-files` storage namespace, adjusted with a
compare-and-set on every put, delete and original discard, so several server instances sharing one
storage enforce `maxServerBytes` together. It is recounted from the file documents when it is missing,
older than five minutes, or when an upload comes within 10 % of the limit.

Zero or less switches a limit off. A refused upload answers `413` (`QUOTA_FILE_BYTES`,
`QUOTA_CHAT_FILES`, `QUOTA_CHAT_BYTES`, `QUOTA_API_FILES`, `QUOTA_API_BYTES`, `QUOTA_USER_BYTES`) or `507` (`QUOTA_SERVER_BYTES`).

## HTTP API

- `POST /api/chats/:chatId/files`, `POST /api/schedules/:taskId/files`: a multipart `file`, or
  JSON with `text`, `pageImages`, base64 `data`, or `source`.
- `GET /api/chats/:chatId/files`, `GET .../files/:fileId` (`?format=text` for the text,
  `?download=1` to download the original — without it the original is served inline; `410 ORIGINAL_DISCARDED` when only the text is kept), and
  `DELETE .../files/:fileId`. The same under `/api/schedules/:taskId/files`.
- A chat message names stored files with `fileIds`; `fileData` still works and is stored from the
  message.
- `GET /api/shares/:shareId/files[/:fileId]`: what a share lets viewers open. Creating a share takes
  `uploadedFilesAccess` (`none` by default, `extracted_text`, `original`) and `sharedFileIds`.

### Files from connected systems

```json
{ "source": { "kind": "nextcloud", "ref": { "providerId": "nc", "path": "/Documents/brief.docx" }, "refreshOnRun": true } }
```

`kind` is `nextcloud`, `office365`, `google-drive` or `ifinder-document`; `ref` is the one the
project items use. The server downloads the file with the user's stored credentials. On a task file
`refreshOnRun` fetches it again at the start of every run with the task owner's credentials.

A task also takes a website and an iHub page. A chat refuses these two (`SOURCE_INVALID`):

```json
{ "name": "Price list", "source": { "kind": "url", "ref": { "url": "https://example.com/prices" }, "refreshOnRun": true } }
{ "source": { "kind": "page", "ref": { "pageId": "faq", "language": "en" }, "refreshOnRun": true } }
```

`name` is optional and only read for these two. Without it, the file is named after the page.
Addresses in the internal network are refused as for project items.

### Files copied from iHub ("Use in app")

```json
{ "appId": "offer-writer", "source": { "kind": "chat-artifact", "ref": { "chatId": "…", "artifactId": "…" } } }
{ "appId": "offer-writer", "source": { "kind": "chat-answer", "ref": { "chatId": "…", "messageId": "…" } } }
{ "appId": "offer-writer", "source": { "kind": "project-item", "ref": { "projectId": "prj_…", "itemId": "…" } } }
```

- `chat-artifact` copies a file the assistant generated in a chat you may read (your own, a chat of
  a project you are a member of). For a chat or file shared with you, use
  `{ "shareId", "artifactId" }`; only a file the share names can be copied.
- `chat-answer` copies an answer of a chat you may read as a Markdown file. `messageId` is the
  answer's stored id, or the exchange id your client sent with its question. For a chat shared with
  you, use `{ "shareId", "messageId" }`. The file starts with a front matter block that names its
  origin (`source`, `app`, `chat`, `answered`, `model`, `question`) and is named after the chat. The
  stored file keeps the same origin under `meta.answer`, and a message's attachment descriptor keeps
  `answer` (app, chat title and time, not the question). A question, an error or an empty answer is
  `SOURCE_GONE` (404).
- `project-item` copies a project document of a project you may use: its original when the project
  kept one, else its text as a Markdown file. A document marked _Not for AI_ and a link item are
  refused.
- The file is a **copy**, stored under the chat's app policy like an upload (`origin: "connector"`,
  `source.kind` says which). Deleting the source chat, revoking the share or deleting the project
  document leaves it. A chat never refreshes it. On a scheduled task, a `project-item` with `refreshOnRun` is
  read again before every run; for the other two kinds `refreshOnRun` is ignored.
- ZIP archives are refused (`UNSUPPORTED_TYPE`), as for an upload; so are images, unless the app
  reads them as text ([Text recognition in chats](#text-recognition-in-chats)). `SOURCE_GONE` (404)
  covers both "does not exist" and "not yours to read"; `SOURCE_FORBIDDEN` (403) a document marked
  _Not for AI_ or user projects that are switched off.

## Using a file in the document skills

The model sees `id="…"` and `can_use_as_template="true"` on the file's `<content>` tag.

- `create_docx({ templateFileId, templateMode, fields })`: `styles_only` (default when the file has no
  `{{content}}` marker), `fill_placeholders`, `append`. The built-in placeholders (`{{title}}`,
  `{{date}}`, `{{year}}` …) are filled by the server; the file's other placeholders (`{{project}}` …)
  are filled from `fields`, and the ones left without a value are reported to the model, which asks the
  user and tries again. They stay as written in the document until then.
- `create_pptx({ templateFileId, templateMode })`: `styles_only` (default) or `append`.
- `restyle_pptx({ fileId })`: moves the uploaded deck onto the document template's master and layouts and keeps its content ([details](document-templates.md#uploaded-presentations)); the result is a new file.
- `create_pdf({ templateFileId, fillFormFields, flattenForm })`: fills the form fields in place;
  without `fillFormFields` the new document is printed on the file as letterhead.
- `create_xlsx({ sourceFileId })`: keeps the workbook and replaces or adds the sheets given.

An app that pins a `documentTemplate` keeps it unless it sets `allowUserTemplateUploads: true`.

## Inference API, MCP and A2A

- **Inference API:** `/api/inference/v1/files` (`POST`, `GET`, `GET /:id`, `GET /:id/content`,
  `DELETE /:id`) stores files per user; `file_id` works in `/v1/responses` (`input_file`) and
  `/v1/chat/completions` (`file` parts). Inline files, `.xlsx` and scanned PDFs included, go through
  the same extraction as uploads. A file in a `/v1/responses` conversation turn is stored in the
  chat, so the web UI and API turns on the same chat see each other's files.
  `POST /v1/conversations/{id}/items` (and `POST /v1/conversations` with `items`) take `input_file` /
  `file` parts with `file_data` or `file_id` on user items the same way; the files are stored in the
  conversation and named on the item (`attachments`).
- **MCP client:** binary `resource` and `image` blocks a tool returns are stored in the chat and
  appear in the Files drawer; the model sees `{ fileId, name, mimeType, bytes }` instead of base64.
- **MCP server:** `app__*` and `workflow__*` tools take optional `files` (`name`, `mimeType`,
  `data` base64 or `text`). `app__*` tools return generated files and pictures as MCP `resource` and
  `image` blocks. `workflow__*` tools return the workflow's answer only: a workflow run has no output
  path for generated files (its result is the `output`, text or JSON; no workflow node hands files to
  the run), so none are returned.
- **A2A:** the server accepts inbound `FilePart`s (`bytes` or an https `uri`), advertises file types
  on the Agent Card and returns generated files as `FilePart` artifacts. The A2A tools take
  `fileIds` to forward chat files and store the files a remote agent returns.
