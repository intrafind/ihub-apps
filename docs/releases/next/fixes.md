# Fixes — Unreleased

## Sign-in: iHub opened directly signs you in again after iHub in a frame

**For:** users

After iHub in a frame of iFinder or a portal tried to open its sign-in window, iHub opened
directly in the same tab showed the login screen for five minutes. It now sends you to your sign-in
at once. When your browser blocked the window in the frame, it now opens after you allow pop-ups
and reload the page.

## iFinder: lookups iHub makes for you stay out of iFinder's query log

**For:** users

iFinder wrote lookups into its query log that no person or AI searched for: the titles of the
documents in a project, the checks that a document exists and that you may read it, reading a
document by its id, and the connection test. These lookups now stay out of the log. Searches that
people and the AI run are still logged.
