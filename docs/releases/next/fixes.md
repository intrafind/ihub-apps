# Fixes — Unreleased

## Integrations: GitHub per-user sign-in asks for the client secret

**For:** admins, operators

You could save the GitHub integration with per-user sign-in but without the **OAuth client
secret**. Every user's sign-in then failed. The secret is now required for this mode, and the form
shows the error at the field. The server log also names GitHub's reason for a failed sign-in, for
example `incorrect_client_credentials`.
