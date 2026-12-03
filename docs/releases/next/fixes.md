# Fixes — Unreleased

## Sign-in: iHub opened directly signs you in again after iHub in a frame

**For:** users

After iHub in a frame of iFinder or a portal tried to open its sign-in window, iHub opened
directly in the same tab showed the login screen for five minutes. It now sends you to your sign-in
at once. When your browser blocked the window in the frame, it now opens after you allow pop-ups
and reload the page.

## iFinder: lookups iHub makes for you stay out of iFinder's query log

**For:** users

iFinder wrote some lookups into its query log that iHub had asked it to leave out: the titles of
the documents in an iFinder project, and the check of which documents you may read when you add
documents to one. iFinder no longer logs these lookups. Searches you run yourself are unchanged.
