# Fixes — Unreleased

## Apps: the test chat no longer takes the focus from the form

**For:** users · admins

After **Create and test**, the test chat took the keyboard focus once it had loaded. Text typed into
the form, such as **Short description**, ended up in the chat. The focus now stays where you are: in
the field you moved to, or on **Your app is ready to test**, where **Test it with a real example**
leads to the test chat. **Test** and **Restart** still move the focus into the test chat.

## Admin: the search keeps the keys typed right after Cmd+K

**For:** admins

The admin search (Cmd+K or Ctrl+K) lost the first keys you typed right after the shortcut. Typing
"New app" and Enter could then open another page. Everything you type after the shortcut now lands
in the search.

## Presentations: a deck recreated from a PDF keeps one slide per page

**For:** users

A deck the assistant rebuilt from a designed PDF could have far more slides than the PDF had pages. The label above each heading became a slide of its own, and the real headings were missing. Now each page gives one slide with its heading as title, and the label stays a small label on that slide.
