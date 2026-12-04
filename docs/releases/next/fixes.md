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

## Sign-in: iHub opened directly signs you in again after iHub in a frame

**For:** users

After iHub in a frame of iFinder or a portal tried to open its sign-in window, iHub opened
directly in the same tab showed the login screen for five minutes. It now sends you to your sign-in
at once. When your browser blocked the window in the frame, it now opens after you allow pop-ups
and reload the page.

## Apps: The canvas hides the microphone when the app turns it off

**For:** admins

With **Enable Microphone** turned off for an app (**Admin → Apps → _app_ → Input and voice**), its
canvas still showed two microphone buttons. The canvas now follows the setting, like the chat.
While the microphone is on, text you dictate in the canvas chat panel now appears in the message
field instead of being lost.
