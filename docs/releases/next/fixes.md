# Fixes — Unreleased

## iFinder: lookups iHub makes for you stay out of iFinder's query log

**For:** users

iFinder wrote lookups into its query log that no person or AI searched for: the titles of the
documents in a project, the checks that a document exists and that you may read it, reading a
document by its id, the connection test, and the probe that maps what a search profile holds
(`iFinder_discover`). These lookups now stay out of the log. Searches that people and the AI run
are still logged.
