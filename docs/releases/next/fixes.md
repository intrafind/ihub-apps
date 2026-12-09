# Fixes — Unreleased

## Outlook add-in: tools that need approval now ask you in the pane

**For:** users

In the Outlook add-in and the browser extension, tools that need your approval, such as the GitHub
tools, never ran. The assistant said the tool needs a person's approval and nobody can approve it
there. The chat now shows the approval card, as in the web app. Choose **Approve** or **Reject**,
and the assistant continues.

## Sources: the file size of iFinder documents shows correctly

**For:** users

The source details of some iFinder documents, such as Teams messages, showed the file size as:

> NaN undefined

They now show the size, for example `0 B` for a message without text.

## Presentations: text no longer lands in a template's subtitle line

**For:** users

On company templates with a thin subtitle line under the title, the assistant sometimes put a
slide's content into that line. The text became tiny or was cut. The subtitle line now holds only
a subtitle, and the content goes into the content area.

## Integrations: GitHub per-user sign-in asks for the client secret

**For:** admins, operators

You could save the GitHub integration with per-user sign-in but without the **OAuth client
secret**. Every user's sign-in then failed. The secret is now required for this mode, and the form
shows the error at the field. The server log also names GitHub's reason for a failed sign-in, for
example `incorrect_client_credentials`.
