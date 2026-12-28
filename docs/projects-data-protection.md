---
description: "What iHub does with the documents in projects: encryption, storage, deletion, retention, audit and data flows."
audience: admin
type: reference
adminPage: /admin/projects
---

# Projects: Data Protection Statement

This page states what iHub does with the data in [projects](projects.md): how it is stored and
encrypted, where it goes, how it is deleted and what is audited. It describes the current version
of iHub, and only what the code does today. What is designed but not built is listed separately
under [Planned, not available yet](#planned-not-available-yet). The page describes features. It is
not legal advice and certifies nothing; see [Compliance Overview](compliance-overview.md) for what
stays your responsibility.

## Summary

- **Self-hosted storage.** Project data is stored on the server that runs iHub, under `contents/`.
  iHub uses no external database and no external storage service for projects.
- **Encrypted documents.** The text that iHub extracts from a document, and the original file of an
  upload, are encrypted at rest with AES-256-GCM. Each stored file has its own random 256-bit data
  key. That key is wrapped (encrypted) with the installation's master key.
- **Master key held by the operator.** The master key is the installation's
  `TOKEN_ENCRYPTION_KEY`, or the file `contents/.encryption-key`. The operator of the installation
  holds it. iHub has no other key provider in this version.
- **Metadata is not encrypted.** Project names, descriptions, instructions, members, document names
  and titles, source addresses and who added what are stored in plain JSON.
- **Links stay links.** Linked content (iFinder documents and searches, iHub pages, documents of
  other projects) is not copied into the project. It is read when it is used, with the reading
  user's rights. A project of an iFinder smart collection stores no document.
- **Project text goes to the model you configure.** When a model reads a project, the text goes to
  that model's provider. Search inside a project runs in iHub and calls no external service.
- **No training by iHub.** iHub trains no model on project data. Whether a model provider uses
  prompts for training depends on that provider's terms.
- **Deletion removes the stored files.** Removing a document or deleting a project deletes its
  encrypted files and the wrapped keys at once. Chats, and the copies of project text they hold,
  are kept and follow the chat retention.
- **Retention is off by default.** With `platform.projects.retentionDays` above 0, user projects
  without activity for that many days are deleted.
- **Audited.** Creating, changing, sharing, transferring and deleting projects and documents is
  written to the audit log. Reads of a document's text are audited when `platform.audit.logReads`
  is `true`.

## Where project data is stored

| Data | Where (filesystem storage provider, default paths) | Encrypted by iHub |
| --- | --- | --- |
| Admin project: settings, document list, metadata | `contents/projects/<id>.json` | No |
| User project: settings, members, document list, metadata | `contents/data/user-projects/` | No |
| Member, catalog and chat markers (an index of who reaches which project, and which chats are in it) | `contents/data/user-project-shares/`, `contents/data/project-chats/` | No |
| Extracted text of a document | `contents/data/blobs/project-files/<projectId>__<itemId>__<version>` | Yes |
| Original file of an upload | `contents/data/blobs/project-files/` (same key scheme) | Yes |
| An upload while it is processed | `contents/data/tmp/project-uploads/`, deleted when processing ends; leftovers older than an hour are swept | No |
| Master key | `TOKEN_ENCRYPTION_KEY`, or `contents/.encryption-key` | — |

The only storage provider shipped is the filesystem provider. Its directory is `contents/data/`
unless `storage.filesystem.dataDir` moves it. See
[Storage Providers](storage.md#the-filesystem-provider).

While a server process uses a project, it keeps decrypted texts, search indexes and unwrapped data
keys in memory. An unwrapped data key is reused for at most ten minutes. iHub writes none of this to
disk.

## Encryption at rest

### How a document is encrypted

1. When iHub stores a text or an original file, it creates a random 32-byte **data key** for that
   one file.
2. The file is encrypted with the data key in the streaming AEAD format of Google Tink
   (`AesGcmHkdfStreaming`): AES-256-GCM in 1 MiB segments, with the segment key derived from the
   data key by HKDF-SHA256. The derivation includes the project id, the item id and the version, so
   an encrypted file copied onto another item does not decrypt.
3. The data key is **wrapped** with the master key (AES-256-GCM, with the same project, item and
   version as associated data). The wrapped key and the id of the master key are stored in the
   item's entry in the project document, not next to the encrypted file.
4. iHub records the SHA-256 hash of the plaintext and checks it on every read. A file that was
   changed, truncated or swapped fails to decrypt or fails that check and is not returned.

A refresh or an edit stores the new text under a new version with a new data key and deletes the
previous version. A project keeps no older versions of a document.

What is **not** encrypted: the project document with everything in it except the files. This
includes the project name, description and instructions, the members, each document's name, title,
description and reference (a URL, an iFinder document id, a cloud file id), the record of who added
it and when, the size and character count, and the SHA-256 hash of the plaintext. The hash lets
someone who already has a copy of a document confirm that a project holds the same text.

### Key custody

`platform.projects.encryption.keyProvider` selects who wraps the data keys. The only provider in
this version is `local-file`, the default. Any other value is treated as `local-file`.

With `local-file`, the master key is the key iHub already uses to encrypt secrets in its
configuration (see [Encryption Key Management](encryption-key-management.md)):

- `TOKEN_ENCRYPTION_KEY`, a 64-character hex value in the environment, when it is set;
- otherwise `contents/.encryption-key`, created on first start with file mode `600`.

The key is operated by whoever runs the installation. iHub runs no key service and calls none. When
the key is in `contents/.encryption-key`, every copy of `contents/` (a backup, a volume snapshot)
holds the key next to the encrypted files, and the encryption does not protect that copy. To keep
them apart, supply the key through `TOKEN_ENCRYPTION_KEY` from your secret store and back it up
separately from `contents/`.

**Losing the master key loses every project document.** The wrapped keys cannot be opened without
it.

### Key rotation

A new master key wraps new files only. Files wrapped under the old key stay readable while the old
key is in `TOKEN_ENCRYPTION_KEY_PREVIOUS`. iHub does not yet rewrap existing files under the new
key, and it reads only one previous key, so the previous key must stay configured, and a second
rotation has to wait until a rewrap exists. Steps: [Encryption Key Management → Key
Rotation](encryption-key-management.md#key-rotation).

## What each kind of document stores

| Document | What iHub stores | Read with the rights of |
| --- | --- | --- |
| Upload (`upload`) | The extracted text, encrypted. The original file, encrypted, while `platform.uploads.storageMode` is `original_and_text` (the default). With `server_text_only` or `client_text_only`, the original is discarded after extraction. | — |
| Written text (`upload`, written in the dialog or by a workflow) | The text, encrypted | — |
| Web page (`url`) and file from a website (`web-file`) | A text snapshot, encrypted, refreshed after `refreshTtl`. The source URL in the metadata. No original. | — |
| Picked cloud file (`office365`, `google-drive`, `nextcloud`) | A text snapshot taken at pick time, encrypted. No original. | The user who picked it, also for a refresh |
| iHub page (`page`), iFinder document or search (`ifinder-document`, `ifinder-query`), document of another project (`project-item`) | Only the reference. The content is fetched when it is used and cached in server memory for a limited time (iFinder text for up to two hours per user). | The reading user |

The originals of project uploads are kept as long as the document. The age limit for chat file
originals (`platform.uploads.originalRetentionDays`) does not apply to projects.

**The iFinder tier.** A project of an iFinder smart collection
([The iFinder tier](projects.md#the-ifinder-tier-smart-collections)) stores in iHub only its
settings (name, default app, instructions) and its chats. The documents stay in iFinder and are read
with the reading user's own iFinder token. Creating or renaming such a project sends its name and
description to iFinder. Removing a document from the collection removes the membership, never the
document. Uploading files into a smart collection is not available.

## Who can read a project

- A user project is visible to its owner, to the members it is shared with (users, groups, or
  everyone signed in) and, when published, to users who add it from the catalog. Roles and their
  rights: [Roles and sharing](projects.md#roles-and-sharing). Chats started from the catalog are
  private to the person who started them.
- An admin project is used by everyone who may use an app, workflow or agent that links it.
- Full administrators may read, delete and transfer any user project for compliance; they cannot
  edit it. They do not see the chats in it: that takes the
  [Governance group](governance.md) and a reason.
- A document marked **Not for AI** (`excludedFromAi`) is never given to a model; see
  [Knowledge modes](projects.md#knowledge-modes).
- Linked documents are checked against the reading user's own rights each time. An iFinder document
  the user may not open is left out of that user's answer.
- iFinder documents and searches need the iFinder grant: the reading user's groups must allow the
  iFinder integration (`permissions.integrations` holds `*`, `ifinder` or `com.intrafind/ifinder`)
  to add one, to use the iFinder pickers of a project, to open a smart collection, and to read one.
  For a member without the grant, iHub makes no iFinder request, and a citation's preview,
  download or details of such an item answer 403 `INTEGRATION_NOT_GRANTED`. In a chat the item is
  unavailable and unnamed: the model's list of the project's documents (`knowledge_list` and the
  document list of the system prompt) shows it without its name, title or link, because a saved
  search is named after its search terms by default and a document after its title. The project's
  item list on the project page still shows the names until a later release (S9) hides them there
  too.
- A document linked from another project carries its original's name, so for a member without the
  iFinder grant a link counts as an iFinder item when its original is one. When iHub cannot load the
  original for that member (its project was deleted, or it is one they may not open), it cannot
  tell the original's kind and treats the link the same way: unnamed in a chat, and its details
  answer 403 `INTEGRATION_NOT_GRANTED`. A member with the grant sees such a link as before.
- The project browser's search (`POST /api/integrations/ifinder/documents/_search`) runs with the
  user's own iFinder token, so it finds only what the user may read in iFinder. It reads a project
  only to mark the hits already in it, and only one the user may use; for any other project the
  whole search answers 404. iHub writes the search terms, filter values, titles, and document,
  profile and project ids on no log line, metric or span; iFinder records the search in its own
  query log as it does for every search iHub makes (its query logging setting decides).
- The browser keeps a selection in the tab's session storage as document ids and profiles, without
  titles. Restoring it asks the same search route with those ids (`documentIds`), again with the
  user's own token: titles come back only for the documents the user can open now, and the answer
  does not say which ids are missing. iHub asks iFinder not to log these lookups; iFinder still
  records them in its query log today, because iHub leaves the setting out and iFinder then logs
  by default.

## Where project text goes

Project text leaves iHub only in the following cases:

| Destination | When | What is sent |
| --- | --- | --- |
| The model provider of the chat, workflow or agent | A model reads the project | The text loaded into the prompt, or the passages returned by the knowledge tools |
| The text recognition engine (`platform.ocr.engine`) | When text recognition is set up and an image or scanned PDF is added | The page images; see [Images and scanned PDFs](projects.md#images-and-scanned-pdfs) |
| iFinder | Link items and the iFinder tier | Requests made with the reading user's token; for the iFinder tier, the name and description of a collection |
| MCP clients connected to iHub's MCP server | A client with the `mcp:resources:read` scope reads `ihub://project/<id>` | The text of an admin project linked by an app the caller may use; never a user project |
| OpenTelemetry collector | Only with telemetry on and the content events opted in | See [Telemetry](telemetry.md#privacy--security) |

iHub sends nothing to cloud storage providers or websites; it only downloads from them. Search
inside a project (`knowledge_search`, the excerpts of large projects) is a keyword search (BM25) that
runs in the iHub process. It uses no embedding model and no external search service.

**No training.** iHub trains no model, and project data is not used to train one by iHub. Whether a
model provider or an OCR service uses what it receives for training, how long it keeps it and where
it processes it, is set by that provider's terms. With a model or OCR engine that runs on your own
servers, project text does not leave your infrastructure.

**Logs.** iHub does not write the text of project documents to its log. The log line of a chat
request holds the user's question (its first 1,000 characters), with the text of attached documents
replaced by its length (see [Logging](logging.md)). Audit entries name projects and documents, but
never contain their text.

## Copies of project text outside the project

When a model reads a project in a chat, parts of the project text become part of that chat. These
copies are not encrypted by iHub, and they are deleted with the chat, not with the project:

- the answers the model wrote from the documents;
- the [chat evidence record](chat-evidence.md) of each answer, which stores the system prompt (with
  the loaded documents or excerpts) and the results of the knowledge tools;
- documents handed from a project to a chat with **Use in app**, which become
  [chat files](chat-files.md);
- the run journal of the answer, deleted 15 minutes after the run ended.

Chats follow `chats.retentionDays` (90 days by default) and `chats.temporaryRetentionHours`; see
[Chat Persistence](chat-persistence.md).

## Deletion

| Event | What is deleted | What stays |
| --- | --- | --- |
| A document is removed | Its entry in the project document, with the wrapped data keys; its encrypted text and original; its cached text and keys in memory | Audit entries; copies in chats |
| A project is deleted | The project document, its member and chat markers, and every encrypted file of the project | The project's chats: they leave the project and stay in their owners' chat history. Audit entries. For an admin project, the change history (below). For an iFinder project, the collection, unless the owner also deletes it in iFinder; the documents in iFinder always stay. |
| A member leaves or is removed | Their access | The documents they added, which still name them as the person who added them |
| The owner's account is deactivated | Nothing | The project stays readable for its members; nobody can change it until a full administrator transfers it |
| The user's account is deleted | Their projects, as for a project deletion; their membership as a named user in other projects; their chats (in any project) | Their id and name in the records of documents and projects of other people (`provenance.by`, `createdBy`, `updatedBy`); audit entries |
| Retention deletes an abandoned project | As for a project deletion | As for a project deletion |

Details:

- **Order and retries.** The encrypted files are deleted right after the project document. If a
  file cannot be deleted, the error is logged and a sweep that runs every 15 minutes removes files
  no document names any more, once they are an hour old.
- **Admin projects in use.** An admin project that apps, workflows or agents link cannot be deleted
  (`PROJECT_IN_USE`).
- **Change history of admin projects.** Admin projects are configuration. Each change, and the
  deletion, saves a snapshot of the project document under `contents/data/change-history/project/`,
  the last 20 per project. The snapshots hold the document metadata, not the document text.
- **Keys.** There is no separate key destruction. The wrapped data key of a file is deleted with the
  file's entry. The master key is not changed by any deletion.
- **Disk.** iHub deletes files through the file system. It does not overwrite the disk blocks.
- **Backups.** iHub does not manage backups. A backup taken before a deletion still holds the project
  document with its wrapped keys and the encrypted files. With the master key, that backup can be
  decrypted. Deletion from backups follows your backup retention.

## Retention

| Data | Kept until |
| --- | --- |
| User project | Deleted by a person, or by retention when `platform.projects.retentionDays` is above 0. Default: `0`, no age-based deletion. |
| Admin project | Deleted by a content admin. Admin projects have no retention. |
| A document's text and original | The document is removed or replaced, or its project deleted |
| Audit entries about projects | `audit.retentionDays`, 365 days by default |
| Copies in chats | The chat retention (see above) |

**Retention of abandoned projects.** With `platform.projects.retentionDays` above 0, a daily sweep
(and one run at startup) deletes every user project without activity for that many days. Activity is
any change to the project or its documents, and any chat started in it or message sent in one of its
chats (counted at most once every five minutes). The project is checked again under its lock before
it is deleted, so activity during the sweep keeps it. Each deletion is audited with the actor
`system`. See [Retention](projects.md#retention).

## Audit events

Project events are written to the audit log (`contents/data/audit-log/`, see
[PII Data Handling](pii-data-handling.md#4-audit-log)) with the actor, time, request id and IP
address (subject to `audit.anonymizeIp`). The `resourceId` is the project id.

| Action | Resource | When |
| --- | --- | --- |
| `create` | `project` | A project is created; an iFinder smart collection is created or added to the projects |
| `update` | `project` | A project's settings change; admin projects are merged |
| `toggle` | `project` | Admin projects are switched on or off |
| `delete` | `project` | A project is deleted by its owner, by a full administrator, or by retention (actor `system`) |
| `create` | `projectItem` | A document is added, uploaded or imported (also a ZIP archive) |
| `update` | `projectItem` | A document is renamed, pinned or otherwise changed, refreshed by hand, or its text edited; documents are moved or copied between admin projects |
| `delete` | `projectItem` | A document is removed |
| `share` | `projectShare` | Members change; a project is published to or taken out of the catalog; an admin project is published or unpublished |
| `update` | `projectShare` | Ownership is transferred |
| `read` | `projectItem` | Only with `platform.audit.logReads: true`: a document's text is read (preview, download, a citation's preview), its original is downloaded, or it is copied into a chat |
| `execute` | `textRecognition` | Text recognition read the pages of a document |

The summary of an entry names the project and the document (for example `Uploaded "contract.pdf"
(52311 bytes) to project "Tender 2027"`). It never contains document text. iFinder items are named
by their kind, never by their name: a saved iFinder search (`ifinder-query`) as `iFinder search`,
because its name is its search terms by default, and an iFinder document (`ifinder-document`) as
`iFinder document`, because its name is its title or, when the adder gave none, its document id. Any
other item whose name is its document id is named by its kind too.

With `audit.verbosity` set to `request` or `full`, the summary of every other request also holds its
request body (redacted for secrets, at most 500 characters), so it can hold the search terms of an
iFinder picker request or a document id; keep the default `metadata` where that matters. A later
release (S5) leaves those fields out of the body too.

A user whose groups do not grant iFinder and who calls an iFinder picker of a project is refused and
audited (`read` of resource `integration`, result `failure`); the refusal is also counted as the
security event `integration_not_granted` (`ihub.security.events`, see [Telemetry](telemetry.md)), as
is a refused add, change or smart-collection write. Reading a project with iFinder items without the
grant is not counted: such a member sees the items as unavailable on every turn.

`platform.audit.logReads` is `false` by default, because every citation preview would be an event.

The following are **not** audited:

- a model reading a project during a chat, workflow or agent run (the chat evidence record keeps
  what the model read);
- documents written into a project by a workflow step (the document's `provenance.run` names the
  run);
- automatic refreshes of web pages and files from websites;
- the projects deleted as part of a user deletion (the user deletion itself is audited; the server
  log has the counts);
- a full administrator viewing a user project's settings and document list.

## GDPR notes

- **Metadata can be personal data.** File names, titles, descriptions, instructions, project names,
  member lists, source URLs and the record of who added a document often identify people. They are
  stored unencrypted in the project document, and project and document names also appear in audit
  summaries, which are kept for `audit.retentionDays`.
- **Access is restricted to the project's audience.** Who can read a user project is set by its
  owner within the sharing audiences the administrator allows (`platform.projects.sharing`). Full
  administrators have a compliance read.
- **Requests of data subjects.** A full administrator can list user projects with
  `GET /api/admin/projects?ownership=user` and read or delete any of them. Deleting a user deletes
  their projects, with the exceptions in [Deletion](#deletion). Copies in chats, change history and
  backups need their own handling.
- **Processors.** The model provider, the OCR engine and iFinder receive project data as described
  in [Where project text goes](#where-project-text-goes). Their contracts and data location are
  yours to check.

## Planned, not available yet

The following are not part of this version. None of them is a property of an installation today.

- **External key service.** A key provider that wraps data keys in a key management service
  (OpenBao or HashiCorp Vault Transit, a cloud KMS) or a hardware security module. The provider
  interface exists; `local-file` is its only implementation.
- **Rewrapping after a key rotation.** Existing files stay wrapped under the previous key, which must
  remain configured.
- **Uploading into iFinder smart collections.** Storing originals in iFinder and serving them from
  there (design: `concepts/projects/2026-10-26 iFinder tier - upload into smart collections
  (design).md`, iteration 3).
- **Tenants.** iHub has no tenants, so there are no per-tenant master keys and no deletion of a
  tenant by destroying its key. The associated data of every file carries the fixed tenant
  `default`.
- **Object storage for project files.** An S3-compatible backend for `project-files`. The
  filesystem provider is the only one shipped.
- **Encryption of chats.** Chat messages, chat evidence records and chat files are not encrypted by
  iHub.
