---
description: 'Export the chats of everybody or of one person as encrypted ZIP files.'
audience: admin
type: how-to
adminPage: /admin/governance
---

# Export chats

Members of the [Governance group](governance.md) can save chats as encrypted ZIP files. An export
holds the chats of everybody or of one person, for example for a request for personal data. Being an
administrator is not enough.

![The export card on the Governance page, with a finished export](assets/screenshots/chat-export.png)

## Before you start

- You are a member of Governance.
- The server has enough free disk space. iHub checks this and always leaves 1 GB free.
- You have a program that opens ZIP files with AES encryption, such as 7-Zip. The File Explorer of
  Windows cannot open them.

## Export chats

1. Open **Admin → Governance** and go to **Export chats**.
2. Under **Whose chats**, select **Everybody** or **One person**.
3. If you need a period only, fill in **From** and **To**.
4. Select **Start export**.
5. Copy the password and keep it in a safe place. iHub shows it only once.
6. When the export is finished, download each file.

The export runs on the server, and you can leave the page. You get a notification when it ends. After
a restart of the server, it continues with the next chat.

Each member can run one export at a time. The server writes one export after the other.

## What an export holds

- The kept chats, the temporary chats and the chats of sub-agents. Chats of visitors without an account
  are included when you export everybody.
- Every message with its sources, its tool calls and the ratings.
- The files people uploaded and the files iHub made. If only the text of a file is left, the export
  holds the text.

With a period, the export holds each chat that began before the end of the period and was last used
after its start. The chat is always included as a whole. The days are in UTC.

An export holds what is on the server now. Chats and files that iHub or a person deleted before are not
in it. It holds no agents, projects, prompts or settings. Use a
[backup](admin-ui.md#backup--restore) for these. You cannot import an export into iHub.

## Read the files

An export has one or more ZIP files with about 500 MB of content each. Unpack all of them into the same
folder.

| File | Content |
| --- | --- |
| `overview.json` | Whose chats, the period, the counts and how long iHub keeps chats. In the last ZIP file |
| `people.json` | The people the chats belong to. In the last ZIP file |
| `README.md` | A short explanation of the files. In the last ZIP file |
| `chats/<date>_<id>/chat.md` | A chat to read |
| `chats/<date>_<id>/chat.json` | The same chat with all its data |
| `chats/<date>_<id>/files/` | The files of the chat |

`chat.json` also names each file that is no longer on the server.

## Who sees an export

- Only the person who started an export can download it.
- All members see each export and can stop or delete it.
- When a member exports the chats of everybody, the other members get a notification.
- The audit log records the start, the end, each download and the deletion. The section **On record** on
  the page shows them under **Exports**.
- iHub deletes the files 24 hours after the export ended. A backup never contains them.
- A person who is no longer a member cannot download the export. If it waits or continues after a
  restart, it fails.
- In a temporary chat, a note says that members of Governance can read and export it.

If you lose the password, delete the export and start a new one.

## When an export fails

| Message | What to do |
| --- | --- |
| The server has too little free disk space | Free some space, or export a shorter period |
| The person is no longer a member of Governance | Add the person again and start a new export |
| The export failed | Start it again. If it fails again, look at the server log for `ChatExportJob`. It names a chat that iHub could not read |

## Use the API

The routes need the sign-in of a member. A personal API key does not work.

| Request | Purpose |
| --- | --- |
| `POST /api/admin/governance/exports` | Starts an export. The body can hold `userId`, `from` and `to` (`2026-01-31`). Returns the export and its `password` |
| `GET /api/admin/governance/exports` | Lists the exports |
| `GET /api/admin/governance/exports/{exportId}` | Returns one export with its progress |
| `GET /api/admin/governance/exports/{exportId}/files/{number}` | Downloads one file, counted from 1 |
| `DELETE /api/admin/governance/exports/{exportId}` | Stops or deletes an export |

## Related pages

- [Who may read other people's chats](governance.md)
- [Chat history](chat-persistence.md)
- [Personal data in iHub](pii-data-handling.md)
