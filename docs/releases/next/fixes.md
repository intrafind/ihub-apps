# Fixes — Unreleased

## Documents: files that could run scripts download instead of opening

**For:** users · admins

From a source card or a project, a document of type HTML, SVG, XML or JavaScript opened in the
browser tab. A script inside it could run on iHub's address.

- Such documents from iFinder or any other connected system now download as a file. A sandbox
  keeps a script from running even when the browser opens it.
- Images, PDF, plain text, audio and video still open in the tab.

## iFinder: a document id can no longer widen a search to other documents

**For:** admins

A hostile document id could widen an iFinder query to other documents. iHub now checks ids and saved
search filters before it asks iFinder.

- Document ids have at most 1,024 characters, without spaces, quotes, backslashes, parentheses,
  `|` or control characters. Ids with `/` or over 100 characters now fit a smart collection.
- Saved search filters refuse invisible and control characters, dates that do not exist or end
  before they start, and lists over 8 KiB.

Which search profile a document opens in is now checked too: see the breaking changes.

**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## iFinder: search terms, document ids and e-mail stay out of the log

**For:** operators · admins

The server log held what users searched for in iFinder, their e-mail address and the id of every
document read. It now holds the operation, the length of the search terms, the status and the user
id. A search profile is no longer logged either.

- Progress in a chat, error messages and audit summaries hold no search terms or e-mail either.
- Outgoing requests of every integration are logged by host only, without the URL's path or query.
- Authentication debug logging writes names and e-mail addresses as `[REDACTED]`, unless raw data
  logging is on too.
- Traces no longer hold document or search profile ids. The progress shown while a document is
  fetched no longer holds its id; it still names the search profile.

**Learn more:** [Logging](../../logging.md#what-the-server-logs-about-outgoing-requests-and-ifinder)

## iFinder: errors in projects name the cause

**For:** users

When iFinder failed, the iFinder pickers in a project often showed only this message:

> A server error occurred. Please try again later.

They now say what happened: iFinder cannot read the search, you may not use the search profile,
iFinder is busy (try again in a few seconds), or iFinder did not answer in time.

- A saved search that finds nothing now counts as "no matches now", not as a removed item.
- If you close the picker, pick another search profile or start a different search while one
  runs, iHub stops the iFinder request it no longer needs.
- A search that timed out is not sent a second time.

**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## Chat: placeholders, the message box and the rating dialog meet WCAG AA

**For:** users

Some parts of the chat were hard to see or to use with a screen reader:

- Placeholder text and the message box border now have enough contrast.
- Icon buttons under a message have names, and each message says who wrote it.
- The rating dialog works with the keyboard, has a dark style and shows errors inside it.
- Small labels and badges are now at least 12 pixels in size.

**Learn more:** [Accessibility](../../accessibility.md#chat-interface)

## Admin: a changed rating counts once in the feedback reports

**For:** admins

When a user rated an answer and then changed the rating, both ratings were listed and counted. Now
**Admin → Usage Reports** lists and counts only the latest rating of each answer. This holds for
star ratings and thumbs alike. Ratings stored before this release that cannot be matched to an
answer still count each.

**Learn more:** [Feedback](../../feedback-feature.md#thumbs-up-and-down)
