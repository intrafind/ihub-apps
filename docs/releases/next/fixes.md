# Fixes — Unreleased

## Apps: the test chat no longer takes the focus from the form

**For:** users · admins

After **Create and test**, the test chat took the keyboard focus once it had loaded. Text you had
started to type into the form, such as **Short description**, ended up in the test chat. The focus
now stays in the field you moved to. Opening the test with **Test** or **Restart** still moves the
focus into the test chat.

## Admin: the search keeps the keys typed right after Cmd+K

**For:** admins

The admin search (Cmd+K or Ctrl+K) lost the first keys you typed right after the shortcut. Typing
"New app" and Enter could then open another page. Everything you type after the shortcut now lands
in the search.
