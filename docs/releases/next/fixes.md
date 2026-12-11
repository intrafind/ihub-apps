# Fixes — Unreleased

## Outlook add-in, browser extension and Nextcloud: your theme and custom CSS now load

**For:** admins

The Outlook add-in, the browser extension and the Nextcloud sign-in page ignored the colours and
the custom CSS set under **Admin → UI Customization → Theme & styles**. They now load both, like
the web app. To limit a custom CSS rule to one of them, start its selector with
`[data-surface='office']`, `[data-surface='extension']` or `[data-surface='nextcloud']`.

**Learn more:** [UI Configuration](../../ui.md#css-variables-and-custom-css)
