# Fixes — 5.7.7

## Chat: long answers no longer end in an error after one failed check

**For:** users

When an answer took longer than five minutes, or a proxy returned 502 or 504, the chat could show
an error although the server finished the answer:

> Request timed out. The operation may have taken longer than expected.

> A server error occurred. Please try again later.

The chat now checks several times, for up to 27 seconds, before it shows an error. Text already on
the screen stays, and the timeout message follows the interface language.

## Chat: question and approval cards no longer take the focus

**For:** users

A question or approval card took the keyboard focus even while you typed elsewhere, such as in the
app search (Ctrl+K). Your next keys landed in the card.

- New cards and the end of an answer no longer move the focus away from where you type. A screen
  reader announces a new card.
- Enter in the chat input never answers a card. Tab leaves a question card after its last control.
- A scheduled run's approval notice stays until you close it.

## Apps: typing in the builder no longer jumps into the test chat

**For:** users · admins

When an app opened under **Edit with → Conversation**, the test chat beside it took the keyboard
focus once it had loaded. Text typed into **Tell the builder what to change** in the first moments
ended up in the test chat. The focus now stays in the builder's message box. **Restart** in the
test chat still moves the focus there.

## Admin: importing a skill as a zip works again

**For:** admins

**Import Skill (.zip)** under **Admin → Skills** failed for every file, even a correctly built
skill:

> Failed to import skill: No skill file uploaded

Imports now install the skill.

- Zip files made with **Compress** in the macOS Finder are accepted.
- Importing a skill that is already installed asks whether to replace it. **Replace** also removes
  files that the zip does not carry.
- Each import is written to the audit log.
