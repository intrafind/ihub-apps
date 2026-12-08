# Features — Unreleased

## Admin: find users without a group and keep your place in the user list

**For:** admins · **Available:** on by default

You can now list the users who have no group yet, for example new single sign-on users who still
need the **users** group. Choose **Group → No groups** in **Admin → Users**.

- After you view or edit a user, the list comes back with the same filters, sort and page.
- The admin lists remember your **Rows per page** in this browser, also after a reload.

**Where:** **Admin → Users** (**Admin → Benutzer**).
**Learn more:** [Admin UI](../../admin-ui.md#managing-users)

## Admin: let a trusted MCP server's reads run without asking

**For:** admins · **Available:** off by default

With **Ask unless it only reads**, every read of an MCP server used to ask, because iHub does not
trust what a server says about its own tools. You can now trust one server's read-only hints:
turn on **Trust this server's read-only hints** in **Admin → Integrations → the MCP server →
Overview** (`approval.trustReadOnlyHints`).

Tools the server marks as read-only then run without asking. For example, GitHub's view no longer
asks for `ui_get` each time it loads. **Always ask**, a mode for one action, and new or changed
actions still ask. If the server marks a tool that changes data as read-only, that tool also runs
without asking, so use it only for servers you trust.

**Where:** **Admin → Integrations → the MCP server → Overview** (**Admin → Integrationen**).
**Learn more:** [Tool Approval](../../tool-approval.md#trust-a-servers-read-only-hints)
