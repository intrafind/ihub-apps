# Fixes — Unreleased

## Projects: the add dialog and document preview work with the keyboard

**For:** users

In a project's **Add item** dialog, each kind of item was a separate Tab stop.

- The kinds are now one Tab stop, and the arrow keys open the previous or next kind.
- Already linked or added items have a readable label, no longer dimmed.
- A screen reader announces the document preview as a dialog with the document's name. Enter and
  Shift+Enter step through the highlights.
- Tab stays in the preview. Closing it returns the focus to the control that opened it. On a phone,
  this now also holds for a source's preview and details opened from the sources sheet.

## Presentations: a deck recreated from a PDF keeps one slide per page

**For:** users

A deck the assistant rebuilt from a designed PDF could have far more slides than the PDF had pages. The label above each heading became a slide of its own, and the real headings were missing. Now each page gives one slide with its heading as title, and the label stays a small label on that slide.
