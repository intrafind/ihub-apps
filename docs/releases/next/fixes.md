# Fixes — Unreleased

## Outlook add-in: tools that need approval now ask you in the pane

**For:** users

In the Outlook add-in and the browser extension, tools that need your approval, such as the GitHub
tools, never ran. The assistant said the tool needs a person's approval and nobody can approve it
there. The chat now shows the approval card, as in the web app. Choose **Approve** or **Reject**,
and the assistant continues.

## Integrations: GitHub per-user sign-in asks for the client secret

**For:** admins, operators

You could save the GitHub integration with per-user sign-in but without the **OAuth client
secret**. Every user's sign-in then failed. The secret is now required for this mode, and the form
shows the error at the field. The server log also names GitHub's reason for a failed sign-in, for
example `incorrect_client_credentials`.
