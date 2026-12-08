# Features — Unreleased

## Admin: find users without a group and keep your place in the user list

**For:** admins · **Available:** on by default

You can now list the users who have no group yet, for example new single sign-on users who still
need the **users** group. Choose **Group → No groups** in **Admin → Users**.

- After you view or edit a user, the list comes back with the same filters, sort and page.
- The admin lists remember your **Rows per page** in this browser, also after a reload.

**Where:** **Admin → Users** (**Admin → Benutzer**).
**Learn more:** [Admin UI](../../admin-ui.md#managing-users)

## Integrations: set up the approval of many actions at once

**For:** admins · **Available:** on by default

You can now let an integration's reads run without asking, and still ask before changes and
deletes. On the installation page, filter the actions by what they do, select them and set
**Treat as** and **Approval** for all of them. **Apply recommended** does it in one step: reads run
freely, changes ask, deletes always ask.

- A new approval mode, **Always ask, every call**, asks every time. The user cannot allow the
  action for the rest of the chat or for a scheduled task.
- The mode names now say what they do: **Never ask**, **Don't ask for reads**, **Ask (can be allowed
  for the chat)** and **Always ask, every call**. Existing settings keep working as before.

**Where:** **Admin → Integrations → an installation → Overview → Actions**.
**Learn more:** [Tool Approval](../../tool-approval.md#set-up-many-actions-at-once)
