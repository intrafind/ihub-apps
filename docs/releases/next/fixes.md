# Fixes — Unreleased

## Chat: placeholders, the message box and the rating dialog meet WCAG AA

**For:** users

Some parts of the chat were hard to see or to use with a screen reader:

- Placeholder text and the message box border now have enough contrast.
- Icon buttons under a message have names, and each message says who wrote it.
- The rating dialog works with the keyboard, has a dark style and shows errors inside it.
- Small labels, badges and chart labels are now at least 12 pixels in size.

**Learn more:** [Accessibility](../../accessibility.md#chat-interface)

## Outlook add-in, browser extension and Nextcloud: your theme and custom CSS now load

**For:** admins

The Outlook add-in, the browser extension and the Nextcloud sign-in page ignored the colours and
the custom CSS set under **Admin → UI Customization → Theme & styles**. They now load both, like
the web app. To limit a custom CSS rule to one of them, start its selector with
`[data-surface='office']`, `[data-surface='extension']` or `[data-surface='nextcloud']`.

**Learn more:** [UI Configuration](../../ui.md#css-variables-and-custom-css)
