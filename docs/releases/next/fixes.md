# Fixes — Unreleased

## iFinder: the iFinder search skill loads again

**For:** users

Since 5.7.8, iHub skipped the shipped **ifinder-search** skill at startup, because its description
was a few characters over the 1024-character limit for skill descriptions. The iFinder search app
then answered without the skill's query syntax and retry rules. The description is shorter now and
the skill loads again; nothing to do after the upgrade.

## Presentations: a deck recreated from a PDF keeps one slide per page

**For:** users

A deck the assistant rebuilt from a designed PDF could have far more slides than the PDF had pages. The label above each heading became a slide of its own, and the real headings were missing. Now each page gives one slide with its heading as title, and the label stays a small label on that slide.
