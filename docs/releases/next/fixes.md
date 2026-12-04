# Fixes — Unreleased

## iFinder: the iFinder search skill loads again

**For:** users

Since 5.7.8, iHub skipped the shipped **ifinder-search** skill at startup, because its description
was a few characters over the 1024-character limit for skill descriptions. The iFinder search app
then answered without the skill's query syntax and retry rules. The description is shorter now and
the skill loads again; nothing to do after the upgrade.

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
