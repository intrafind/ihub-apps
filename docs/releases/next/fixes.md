# Fixes — Unreleased

## Chat: A Finished Answer Is Stored Before the Chat Says It Is Done

Right after an answer finished, the chat could briefly have no answer stored: opening the chat
again at that moment, or a browser that had lost the reply to the message and caught up with the
answer, could show the question without its answer until the chat was opened once more.

- The server now stores the answer first and only then tells the browser that the answer is
  complete.

No action is needed after the upgrade.

## Sign-in: iHub opened directly signs you in again after iHub in a frame

**For:** users

After iHub in a frame of iFinder or a portal tried to open its sign-in window, iHub opened
directly in the same tab showed the login screen for five minutes. It now sends you to your sign-in
at once. When your browser blocked the window in the frame, it now opens after you allow pop-ups
and reload the page.
