# Fixes — Unreleased

## Sign-in: iHub opened directly signs you in again after iHub in a frame

**For:** users

After iHub in a frame of iFinder or a portal tried to open its sign-in window, iHub opened
directly in the same tab showed the login screen for five minutes. It now sends you to your sign-in
at once. When your browser blocked the window in the frame, it now opens after you allow pop-ups
and reload the page.

## Embed mode: guests in a frame of another site can confirm AI use

**For:** users, admins

Without signing in, iHub shown inside another site could not keep the AI-use confirmation. After
**Confirm** the dialog said:

> Your browser blocks cookies in this frame, so the confirmation cannot be kept here.

The confirmation and the guest's chats now stay in the frame. This needs iHub on HTTPS.

**Learn more:** [Embed Mode](../../embed-mode.md#ai-use-acknowledgement)

## Apps: The canvas hides the microphone when the app turns it off

**For:** admins

With **Enable Microphone** turned off for an app (**Admin → Apps → _app_ → Input and voice**), its
canvas still showed two microphone buttons. The canvas now follows the setting, like the chat.
While the microphone is on, text you dictate in the canvas chat panel now appears in the message
field instead of being lost.
