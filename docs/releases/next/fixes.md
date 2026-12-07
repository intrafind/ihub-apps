# Fixes — Unreleased

## iFinder: the iFinder search skill loads again

**For:** users

Since 5.7.8, iHub skipped the shipped **ifinder-search** skill at startup, because its description
was a few characters over the 1024-character limit for skill descriptions. The iFinder search app
then answered without the skill's query syntax and retry rules. The description is shorter now and
the skill loads again; nothing to do after the upgrade.
