---
description: "Share a stored chat as a read-only link, and control who may share."
audience: admin
type: how-to
adminPage: /admin/chat-history
---

# Chat Sharing

A stored chat can be handed to other people as a **read-only link**. The
recipient sees the conversation as it was when it was shared — the messages
and the files it generated — and can view or download those artifacts, one
by one or together as a ZIP in the [workspace pane](artifacts.md#the-workspace-pane). They
cannot type into it, edit it, rate it or continue it.

Sharing rides on [Chat Persistence](chat-persistence.md): only a kept chat
can be shared — a temporary chat is refused with `409 CHAT_TEMPORARY`. It ships
**dark** behind its own feature flag, and an administrator decides which
audiences an installation offers.

## Three audiences

| Mode            | Who can open the link                                   | Sign-in    |
| --------------- | ------------------------------------------------------- | ---------- |
| `users`         | Only the users the owner picked from the user database  | required   |
| `authenticated` | Anyone who has the link and an account here             | required   |
| `public`        | Anyone who has the link                                 | none       |

- **Specific users** are picked by name or e-mail from the user database
  (`contents/config/users.json`, which holds local accounts and the external
  OIDC/LDAP/NTLM users that have signed in before). Someone who has never
  signed in is not in that database and cannot be picked; share with
  _anyone signed in_ instead. Recipients are **not notified** — they find the
  chat under **Shared with me** on the `/chats` page, or get the link from the
  owner.
- **Public** links open without a sign-in, also on an installation that has
  anonymous access switched off. Creating one shows a warning the owner has to
  acknowledge: anyone with the link can read the conversation and download
  its generated files until the link is revoked or expires, the link can be
  forwarded, and it must not carry internal or personal data. Public pages
  are sent with `X-Robots-Tag: noindex, nofollow`.

The owner may always open their own link in every mode, to check what they
are about to send, and a member of the [Governance group](governance.md) may read
a link of a person they have opened an access to, as they may read the chat. Neither of those opens counts as a view. A delegated
principal — a personal API key, an Outlook add-in token — carries its owner's
groups but neither their admin rights nor the Governance right, here as everywhere else.

**Installations whose only sign-in is an upstream proxy** challenge every
page request before the application sees it, so a public link cannot reach a
visitor the proxy does not let through; document it as internal there, or add
a second sign-in method. Windows sign-in (NTLM) runs only on its login
endpoint, not on page requests, so it does not block public links.

**Pseudonymized identity mode** (`platform.runLog.identityMode`) records no
names against a chat, and a share written in that mode carries none either:
viewers see no "Shared by", the "show my name" option is not offered, the
admin list shows the pseudonym only, and the per-view log stores viewers as
the mode records people. Recipients of a `users` share are still matched by
their user id, which is what the picker hands out.

## What is shared — and what is not

A share is a **snapshot**. The messages are copied when the link is created,
and the link never shows anything newer: later turns, and an earlier message
that was edited and regenerated, stay in the live chat only. For a newer state
the owner creates another link.

| Included                                                        | Not included                                         |
| --------------------------------------------------------------- | ---------------------------------------------------- |
| User and assistant messages, as they were stored                | Messages sent after the share, edits made after it   |
| **Artifacts** the shared messages produced (generated images)   | Artifacts of later turns or edited-away exchanges    |
| The **public sources** of an answer (web pages) and its citations | Sources found with the owner's permissions: iFinder and iAssistant documents, MCP and tool results, pages only the page reader read |
| The name, type and size of an uploaded file                     | The uploaded file itself — unless the owner chose to share it (see below) |
| What an answer did: searches, tool calls, public web sources, workflow steps |                                                      |
|                                                                 | The documents the owner's searches found, in that activity |

Uploads deserve the explicit note: a stored message carries an attachment
only as a descriptor (`{ id, type, name, bytes }`, see
[Chat Persistence](chat-persistence.md#the-data-model)); the file itself is
stored separately as a [chat file](chat-files.md). By default a share does not
include it, and the viewer shows _Attachment not included: plan.pdf_ where the
owner saw the file.

When creating a share, the owner can choose what viewers may open of the
attached files (`uploadedFilesAccess`): **none** (the default), the
**extracted text** the assistant read, or the **original** file. The owner
ticks the files to include (`sharedFileIds`); viewers see only those, never
where a file came from (mailbox, connector path). They are served through
`GET /api/shares/:shareId/files[/:fileId]`, and the chat's **Files** drawer
shows them in the shared chat.

A stored message holds what the transcript holds: the text, the failure that
cut an answer short, the attachment descriptors, the artifact descriptors, the
sources the answer found (`sources`, see [Answer Sources](answer-sources.md)),
and what the answer did (see
[What a turn did](chat-persistence.md#what-a-turn-did)). A share keeps the
public sources — the pages a web search returned — so the viewer sees them in
the sources panel with their citation badges. It carries the activity without anything a call found or read with the
owner's permissions, for the reason below. In the activity, only the public
web searches (Brave, Staan and a model's own web search) keep their
hits, arguments and errors; every other call — iFinder and configured sources,
MCP and intranet tools, metadata lookups, and pages read by the page reader,
which can reach intranet hosts on the SSL whitelist — keeps its name, query and
status. The iAssistant search summary keeps its queries and counts and loses
the application and source names of its hits, and a workflow result loses the
link to an execution a viewer cannot open.

The private sources of an answer are stored, so the owner's reopened chat
shows them again, but a share leaves them out: every source marked `private`,
and every source with a `ref` (one its provider fetches with the owner's
permissions), whatever it says. They are what the owner's searches found with
their own permissions — titles, file names, locations and passages — and the
answer text is what the owner chose to share, not the list of hits behind it.
A viewer, and on a public link anyone with the link, would otherwise see
documents iFinder may not let them see. The same goes for a page only the
page reader read: it can reach intranet hosts on the SSL whitelist. A page
that both a web search and a private tool returned is shared with only what
the web search said about it. Answers
stored before the sources contract kept their documents in `citations`,
which a share never carries either.

Artifacts are **not copied**. The artifact store is write-once and keyed per
chat ([Artifacts](artifacts.md)), so the snapshot records the artifact ids its
messages carry, and the share routes serve exactly those ids out of the
chat's scope. Everything else in the scope answers 404 through the share. An
edit or regenerate that drops a message from the live chat normally deletes
that message's artifacts — but never one an active share still hands out:
the chat repository asks the share store first, and such a payload stays
until the chat (and with it the share) is deleted.

## Limits, tracking and revocation

Every link can carry an **expiry** and a **maximum number of opens**. A link
past either behaves exactly like a revoked one. The open that uses the last
allowed view is served in full: for ten minutes after it, the artifacts that
transcript names can still be fetched, because the page loads them in
separate requests right after the transcript. Nothing else opens in that
window, and revoked or expired links get no such window.

**Views are tracked.** Every successful open by someone other than the owner
or an admin increments the link's counter, records when it happened and — for
a signed-in viewer — who opened it. For a `users` share the owner sees per
recipient whether and when they opened it. Artifact views and downloads do
not count.

**Revoking** is immediate: `DELETE /api/shares/:shareId` by the owner (or an
administrator from Admin → Chat History) closes the link, and the record stays
in the owner's list marked _Revoked_. The call answers `204 No Content`, also
when the share was already revoked. Deleting the chat deletes its shares and
their snapshots, as does the retention sweep.

A viewer cannot tell the reasons apart. Unknown, revoked, expired and used-up
links all answer **404** and show one _This link is no longer available_
page. The single other answer is **401** for an anonymous visitor on a link
that needs a sign-in — the client then sends them to the login page and back.

Creating a share, creating a public share and revoking one are written to the
audit log (Admin → Audit Log, `resource: chatShare`).

## Enabling

![Admin → Chat History: the status of chat history and chat sharing, and the stored chats](assets/screenshots/admin-chat-history.png)

1. Turn on **Chat History** and **Chat Sharing** under Admin → Platform →
   Features (or `"chatPersistence": true, "chatSharing": true` in
   `contents/config/features.json`). No restart needed.
2. Check **Admin → Observability → Chat History → Chat sharing**. The section
   edits `platform.json → chats.sharing` with validation and shows whether
   links can currently be created. Migration V129 writes the defaults into an
   existing installation:

```json
{
  "chats": {
    "sharing": {
      "enabled": true,
      "allowUsers": true,
      "allowAuthenticated": true,
      "allowPublic": true,
      "defaultExpiryDays": 0,
      "maxExpiryDays": 0,
      "maxViewsCap": 0,
      "allowArtifacts": true,
      "embedEnabled": false,
      "embedAllowedOrigins": []
    }
  }
}
```

| Key                  | Default | Meaning                                                                                   |
| -------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `enabled`            | `true`  | Second switch under the feature flag; `false` stops new links and closes existing ones     |
| `allowUsers`         | `true`  | Offer links addressed to picked users                                                     |
| `allowAuthenticated` | `true`  | Offer links for anyone signed in                                                          |
| `allowPublic`        | `true`  | Offer public links; the usual switch to turn off on an installation that must not leak    |
| `defaultExpiryDays`  | `0`     | Expiry a new link gets when the owner picks none; `0` means none; never above the cap      |
| `maxExpiryDays`      | `0`     | Longest expiry an owner may pick; with a cap, _never_ is no longer offered; `0` = no cap  |
| `maxViewsCap`        | `0`     | Most opens an owner may allow; with a cap, _unlimited_ is no longer offered; `0` = no cap |
| `allowArtifacts`     | `true`  | Offer [links to a single file](#sharing-a-single-file); migration V212                    |
| `embedEnabled`       | `false` | Let a public file link be embedded in an iframe                                           |
| `embedAllowedOrigins`| `[]`    | Websites (`https://portal.example.com`) allowed to embed; other origins are dropped on save |

The caps are enforced server-side on create, whatever the form sent. The
client learns the effective settings from `GET /api/configs/platform`, which
reports `chats.sharing: { enabled, modes, defaultExpiryDays, maxExpiryDays,
maxViewsCap }` and hides what is not offered.

The same admin page shows how many shares exist, in which state and for which
audience, lists the newest ones, and lets an administrator revoke any of them.

## Using it

![The Share dialog of a chat: who may open the link, expiry and maximum opens](assets/screenshots/chat-share-dialog.png)

- **Share** in the chat header opens one dialog for everything a chat page
  can share. **This conversation** is the read-only link described here;
  **Link to the app** is a short link (`/s/<code>`, feature `shortLinks`)
  that opens the app for a new chat, optionally with the current settings, and
  never carries the conversation. It is offered to signed-in users, who own the
  links they create (see `shortLinks` in [Platform](platform.md)). With both on offer they are two tabs, and
  the conversation is preselected once the chat has a message; with one, the
  dialog shows only that one. The conversation needs a kept chat
  (`/apps/:appId/c/:chatId`) with at least one message.
- In **This conversation**: pick the audience, the recipients for a `users`
  share, an expiry and an open limit, acknowledge the warning for a public
  link, and copy the URL. Below the form every link of this chat is listed
  with its state, its opens and — per recipient — whether it was opened, each
  with a **Revoke** button.
- The link is `/share/<id>`. The page renders outside the application shell,
  so it works for a visitor who has no account, and carries the app's name and
  icon, the chat title, a _Read-only_ badge and, for a public link, a banner
  saying so.
- **The title** of a link — the browser tab, the link preview and the lists —
  is the chat's title, or the first question when the chat was never titled.
  A single shared file is titled `<chat title> – <file name>`. The title is
  copied when the link is created; renaming the chat later does not change it.
- **Shared with me** on `/chats` lists the `users` shares addressed to the
  signed-in viewer, with a _New_ badge until they open one.

## Sharing a single file

A generated file (a web page, image, document, code file — see
[Artifacts](artifacts.md)) can be shared **on its own**, without the
conversation it came from. It is the same system: same audiences, expiry,
open limit, revoke, admin list and `/share/<id>` URL; the share document just
has `target: "artifact"` (a missing `target` means `chat`) and carries one
artifact id and no transcript.

- **Share** on a file or image card in the chat, or in the header of a file in
  the workspace pane, opens the dialog. It is the
  conversation form minus the uploaded-file options; below it, the links of
  that file. Offered when chat sharing and `allowArtifacts` are on and the chat
  is kept and has a message.
- The link page shows the file with the same preview the chat uses — HTML runs
  in a sandboxed frame with a locked-down CSP, SVG is sanitized — plus a
  Download button. Only that one artifact can be fetched through the link; any
  other artifact of the chat answers 404.
- **Lifecycle:** artifact shares belong to their chat. Deleting the chat (or
  the retention sweep) deletes its artifact shares **and** the files. Editing an
  earlier message keeps a shared file, like a chat share does.
- Shared with specific users, a file shows in **Shared with me** with a _File_
  badge; the admin list marks it _Single file_.

### Embedding

With `embedEnabled`, an owner can tick **Allow embedding on other websites**
for a **public** file link that has **no open limit** (every reload would use
one up). The dialog then gives an `<iframe>` embed code pointing at
`/share/<id>/embed`.

- The embed page is rendered by the server, not the SPA. Its
  `Content-Security-Policy: frame-ancestors` names `'self'` and the
  `embedAllowedOrigins` only; any other site sees the frame blocked.
- The file itself is shown in an inner `sandbox="allow-scripts"` frame with
  the same CSP as the in-app preview (no network access), so it never runs on
  the iHub origin. Images and PDFs are shown directly; other kinds show a
  download link.
- A link that is not embeddable, not public, revoked, expired, or while
  `embedEnabled` is off answers 404 and never relaxes the framing policy.
  Opening the embed page counts as a view.

## API

| Method & path                                    | Who        | Purpose                                                   |
| ------------------------------------------------ | ---------- | --------------------------------------------------------- |
| `POST /api/chats/:chatId/shares`                 | owner      | Create: `{ mode, recipients?, expiresAt?, maxViews?, showOwnerName? }` |
| `POST /api/chats/:chatId/artifacts/:artifactId/shares` | owner | Share one artifact: same body plus `embeddable?`, without the file options; `403 ARTIFACT_SHARING_DISABLED` / `EMBED_DISABLED` |
| `GET /share/:shareId/embed`                      | public     | Embeddable page of a public, embeddable file link         |
| `GET /api/chats/:chatId/shares`                  | owner      | This chat's shares with their state and view counts; `?artifactId=` narrows to one file |
| `GET /api/shares/with-me`                        | signed in  | `users` shares addressed to the caller that still open    |
| `GET /api/shares/:shareId`                       | per mode   | The snapshot and the display fields; counts as a view     |
| `GET /api/shares/:shareId/artifacts`             | per mode   | Descriptors of the artifacts the snapshot references      |
| `GET /api/shares/:shareId/artifacts/:artifactId` | per mode   | The bytes; `?download=1` sets `Content-Disposition: attachment` |
| `GET /api/shares/:shareId/artifacts/:artifactId/provenance` | per mode   | What the provider embedded in a shared image (its Content Credentials); `404` when no record was kept |
| `POST /api/shares/:shareId/artifacts/zip`        | per mode   | Several (`{ artifactIds }`) or all of them as one ZIP     |
| `DELETE /api/shares/:shareId`                    | owner/admin| Revoke                                                    |
| `GET /api/users/lookup?q=`                       | signed in  | Recipient picker: at most ten `{ id, name, email }`, never the caller; empty unless user links are on offer, and for machine or agent tokens |
| `GET /api/admin/chat-history/shares`             | admin      | The newest shares across the installation                 |
| `DELETE /api/admin/chat-history/shares/:shareId` | admin      | Revoke any share                                          |

The owner routes answer `503 CHAT_SHARING_UNAVAILABLE` while sharing is off or
storage is down; the viewer routes answer 404. Errors use the shared shape
`{ error, code, details? }` (see [Error Responses](error-responses.md)); the share
codes are `CHAT_SHARING_UNAVAILABLE`, `SHARE_MODE_DISABLED`, `ARTIFACT_SHARING_DISABLED`,
`EMBED_DISABLED`, `CHAT_TEMPORARY`, `FILES_NOT_SHARED`, `ORIGINAL_NOT_SHARED` and
`ORIGINAL_DISCARDED`. Creating a share authorizes the
chat with **write** intent, so an administrator reading a chat for support
cannot publish it.

A viewer's response carries only what the page renders: never the chat id,
the owner's id or e-mail, the other recipients or the per-view log.

## Storage

Three documents per share, in the [storage provider](storage.md):

```
chat-shares/<shareId>               mode, recipients, limits, counters, revokedAt
chat-share-messages/<shareId>       the frozen transcript
chat-share-recipients/<shareId>.<h> one marker per recipient of a `users` share
```

The share document is filed under the **chat id** as its document owner, so
the owner's list and the delete cascade are index reads; the recipient
markers are filed under the recipient's user id, so _Shared with me_ is one
too. The share id is `shr_` plus 24 random bytes (192 bits) in base64url — a
capability in `public` mode, and never derived from the chat id, which is
client-minted and enumerable.

## Code map

| File                                                | What it holds                                               |
| --------------------------------------------------- | ----------------------------------------------------------- |
| `server/services/chat/chatSharing.js`               | Policy: settings, allowed modes, caps, share state          |
| `server/services/chat/ChatShareRepository.js`       | The three documents, views, revoke, cascade                 |
| `server/services/chat/chatShareAccess.js`           | Who may open a link                                         |
| `server/routes/chatShares.js`                       | The routes above                                            |
| `server/routes/shareEmbedPage.js`                   | The embeddable page of a public file link                   |
| `server/utils/frameAncestors.js`                    | `frame-ancestors` policy shared with the Nextcloud embed    |
| `server/routes/admin/chatHistory.js`                | Settings, stats, admin list and revoke                      |
| `client/src/features/chat/components/ShareDialog.jsx` | The share dialog: conversation and app link |
| `client/src/features/chat/components/ChatSharePanel.jsx` | Its "This conversation" form and link list |
| `client/src/features/chat/pages/SharedChatPage.jsx` | The read-only page at `/share/:shareId`                     |
| `client/src/auth-gate/auth-gate.js`                 | Lets `/share/*` load without a sign-in; the server decides  |
| `server/tests/chat-persistence-shares.test.js`      | Access matrix, snapshot, allow-list, limits, cascade        |
