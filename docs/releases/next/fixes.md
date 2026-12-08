# Fixes — Unreleased

## Integrations: the log names why a GitHub sign-in failed

**For:** admins, operators

When a user's sign-in to GitHub failed, the server log only said `Token response without an
access_token`. GitHub reports such errors as a normal answer. The log now names GitHub's reason, for
example `incorrect_client_credentials` when the OAuth client secret is missing or wrong.
