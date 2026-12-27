---
description: "Decide who may read and export other people's chats, and see who did."
audience: admin
type: how-to
adminPage: /admin/governance
---

# Who may read other people's chats

Only members of the group **Governance** can read the chats and runs of other people. Being an
administrator is not enough. Administrators and members add single people on the page
**Admin → Governance**. The audit log records each change and each read.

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

## What a member can do

| Member of Governance | Administrator who is no member |
| --- | --- |
| Reads the chats of other people, their files and shared links, through the API | Gets the answer "not found" for these chats |
| Reads the runs of other people and what waits for their answer, through the API | Sees in **Admin → Runs** that a run exists, its status and its figures, and can stop it |
| Reads the [evidence record](chat-evidence.md) of any answer | Saves a [case file](case-files.md) without texts |
| [Exports the chats](chat-export.md) of everybody or of one person | Does not see the exports |
| With administrator rights: includes chats and files in a [backup](admin-ui.md#backup--restore) | Makes a backup without chats and files |

- No page shows other people's chats. Members read them through the API or in an
  [export](chat-export.md).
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

- **Changes of the members:** who joined or left the group, who changed it and when.
- **Who read what:** who read a chat or run of another person.
- **Exports:** who exported whose chats, and who downloaded or deleted an export.

Administrators find more in **Admin → Audit Log**:

- **Resource `governance`:** who joined or left the group, who changed it and when.
- **Action `read`:** who read a chat or run of another person. The entry names the reader and the
  id, never the title, the text or the owner. One entry covers one hour per reader and chat.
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

## Related pages

- [Export chats](chat-export.md)
- [Who can use apps, models and prompts](access-control.md)
- [Backup & Restore](admin-ui.md#backup--restore)
- [Who may do what with a run](run-ledger.md#who-may-do-what-with-a-run)
