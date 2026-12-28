---
description: "Read a chat of another person with a reason, decide who may do so, and see who did."
audience: admin
type: how-to
adminPage: /admin/governance
---

# Who may read other people's chats

Only members of the group **Governance** can read the chats and runs of other people. They choose the
person and give a reason first. Being an administrator is not enough. Administrators and members add
single people on the page **Admin → Governance**. The audit log records each change, each reason and
each read.

![The Governance page: what members can do, and the list of members](assets/screenshots/governance-page.png)

## Add or remove a person

1. Open **Admin → Governance**.
2. Under **Add users**, select the person. Administrators can select themselves.
3. Select **Add 1 selected**.

The change applies at once. To take the right away, select **Remove** next to the person.

A member who is no administrator can do the same. They open **Admin** from the user menu and see the
page **Governance** and no other page of the admin area. Whoever removes themselves cannot undo it:
an administrator or another member must add them again.

A person who signs in with single sign-on (SSO) and was signed in before the update to this version
must sign out and in again.

## Read the chats of a person

A member opens an **access** to one person. It lets this member read, and it ends by itself.

1. Open **Admin → Governance** and go to **Read chats of a person**.
2. Select the person and enter a reason, for example a ticket number. Every member can read it.
3. If you need a period only, fill in **From** and **To**.
4. Under **Ends after**, select 1, 7 or 30 days.
5. Select **Open access**. The page lists the chats of the person.
6. Select a chat. You see its messages, sources and files, and cannot change anything.

![A chat of another person, opened with a reason](assets/screenshots/governance-chat.png)

- With a period, you see each chat that began before its end and was last used after its start. The
  days are in UTC.
- Temporary chats and the chats of sub-agents are in the list too.
- You also see the person's runs, their open questions and the evidence of their answers through the
  API.
- If you also publish agents, the lessons of a provided agent show why a check found a run of the
  person better or worse. Runs of the agent's own identity belong to no person: you see their reasons
  without an access. Each reason you see is recorded as a read.
- Chats of visitors without an account belong to no person. You find them only in an
  [export](chat-export.md).
- iHub does not tell the person. Your works council or data protection officer may ask for a notice, so
  agree on the rules before you use this.

**Open accesses** lists the accesses of all members with their reasons. Only the member who opened an
access can read through it. Every member can select **End access**. An access also ends when the member
leaves the group.

If iHub cannot write to the audit log, it opens no access and shows no chat.

## Let people export their own chats

On **Admin → Governance**, the switch **People can export their own chats** decides whether everybody
may save their own chats as ZIP files. It is off at first. Administrators and members can change it.
[Export chats](chat-export.md#let-people-export-their-own-chats) says what such an export holds.

## What a member can do

| Member of Governance | Administrator who is no member |
| --- | --- |
| Reads the chats of a person, their files and shared links, after giving a reason | Gets the answer "not found" for these chats |
| Reads the runs of this person and what waits for their answer, through the API | Sees in **Admin → Runs** that a run exists, its status and its figures, and can stop it |
| Reads the [evidence record](chat-evidence.md) of this person's answers | Saves a [case file](case-files.md) without texts |
| [Exports the chats](chat-export.md) of everybody or of one person | Does not see the exports |
| With administrator rights: includes chats and files in a [backup](admin-ui.md#backup--restore) | Makes a backup without chats and files |

- Being a member opens no chat. It takes an open access to the person, also in the API.
- A member only reads. They cannot write into a chat, answer for the person or delete anything.
- A member opens **Admin → Governance** and decides who else is a member.
- The group gives no other administrator rights. A person can be in both groups.
- The list of workflow runs for administrators leaves out what the person entered.
- Administrators still read the runs that belong to no person, such as a workflow that a schedule
  started.

## The right belongs to people, not to groups

iHub keeps the right with single people, so that nobody gets it by accident:

- The permission `governance` works only on the group `chat-governance`. iHub refuses it on every
  other group.
- No group can inherit from Governance.
- You cannot connect Governance to a group of your identity provider.
- You add and remove members on **Admin → Governance** only. The group pages, the user pages and the
  change history cannot change the group or its members.
- A visitor, an agent, a personal API key and a connected program never have the right, even when
  they act for a member.

## What other pages show

Governance is a group like the others, so everything that checks groups can check it. Other pages only
show it:

- **Admin → Groups** lists the group. **Open Governance** leads to its page.
- **Admin → Users** says on the page of a member that the person belongs to Governance.
- The API returns the group and its members with the other groups. A change there returns
  `403`; use `/api/admin/governance/members`.

## After an update

An update from an earlier version adds every existing administrator to the group, so nobody loses
access. Review the members and remove everyone who does not need the right.

- iHub finds administrators by their groups on the **Users** page, and by the groups of their last
  sign-in.
- iHub cannot judge some SSO users yet, because it has not stored their groups. Their next sign-in
  decides once: who is an administrator then becomes a member.
- An administrator whom you appoint after the update does not become a member.
- When the user file is outside the `contents` folder, iHub adds nobody and writes a warning to the
  log. Add the members by hand.

A new installation starts with an empty group.

## See who read what

On **Admin → Governance**, the section **On record** shows the last year to administrators and members:

- **Changes:** who joined or left the group, and who switched the exports of the own chats on or off.
- **Accesses:** who opened or ended an access to the chats of whom, when and with which reason.
- **Who read what:** who read a chat or run of another person, or what a lesson check said about it.
- **Exports:** who exported whose chats, also the chats of their own, and who downloaded or deleted an export.

Administrators find more in **Admin → Audit Log**:

- **Resource `governance`:** who joined or left the group, who changed it and when. Also who switched the
  exports of the own chats on or off.
- **Resource `chatAccess`:** who opened or ended an access. The entry holds the person, the reason, the
  period and the end.
- **Action `read`:** who read a chat or run of another person. The entry names the reader, the id and
  the access, never the title, the text or the owner. One entry covers one hour per reader and chat.
  The resource `chatLessonCheck` marks the reason of a lesson check.
- **Resource `chatExport`:** who started, downloaded, stopped or deleted an export of chats.
- **Resource `backup`:** who made or restored a backup, and which parts it held.

## What this does not prevent

Administrators run the platform, so they can still reach a chat in other ways. Each of them leaves an
entry in the audit log:

- They can add themselves to Governance.
- They can set a new password for a local user and sign in as that person. For a member of
  Governance, only another member can change the password or the email address. A restored backup
  cannot change them either.
- They can export the part **Keys** of a backup. Whoever has the sign-in keys can create a sign-in
  for any person, also for a member.
- They can restore a backup that contains chats. It replaces the chats on the server.
- They can join a group that a chat or project is shared with.

Whoever can read the server's disk can read the `contents` folder. Turn on
[encryption of stored files](stored-files.md) and limit who has access to the server.

## Use the API

The routes need the sign-in of a member. A personal API key does not work.

| Request | Purpose |
| --- | --- |
| `POST /api/admin/governance/accesses` | Opens an access. The body holds `userId` and `reason` (5 to 500 characters), and can hold `from`, `to` (`2026-01-31`) and `days` (1 to 30, default 7) |
| `GET /api/admin/governance/accesses` | Lists the open accesses of all members |
| `GET /api/admin/governance/accesses/{accessId}/chats` | Lists the chats of your access |
| `DELETE /api/admin/governance/accesses/{accessId}` | Ends an access |

While the access is open, `GET /api/chats/{chatId}` returns the chats and `GET /api/runs/{runId}` the
runs of the person.

## Related pages

- [Export chats](chat-export.md)
- [Who can use apps, models and prompts](access-control.md)
- [Backup & Restore](admin-ui.md#backup--restore)
- [Who may do what with a run](run-ledger.md#who-may-do-what-with-a-run)
