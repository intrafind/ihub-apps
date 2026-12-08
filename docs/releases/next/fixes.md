# Fixes — Unreleased

## Chat: A Finished Answer Is Stored Before the Chat Says It Is Done

Right after an answer finished, the chat could briefly have no answer stored: opening the chat
again at that moment, or a browser that had lost the reply to the message and caught up with the
answer, could show the question without its answer until the chat was opened once more.

- The server now stores the answer first and only then tells the browser that the answer is
  complete.

No action is needed after the upgrade.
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
