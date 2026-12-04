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
