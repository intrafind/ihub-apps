# Fixes — 5.7.4

## Chat: attached HTML and SVG files no longer run scripts

**For:** users

An HTML, XHTML or SVG file attached to a chat or a scheduled task run could run a script when
opened directly. The script ran with the rights of the signed-in user. These files now still
display, but cannot run scripts or reach your session. Other files are unchanged.

## Office add-in and browser extension: wrong iHub addresses fail at once

**For:** users

A wrong iHub address used to fail late in the sign-in from the Office add-in or the browser
extension. An address that is not a full `http` or `https` address now shows a clear error at
once. Links that are not `http` or `https` no longer open from sources, project documents or the
connect flow.

## Groups: the app picker works with apps that have no English name

**For:** admins

The app picker on a group page and on an OAuth client page failed for an app without an English
name. The picker now shows the name in the language of the admin
UI, or in another language of the app, or its ID. The app editor header shows the name too.

## Admin: prompt tests count against the admin rate limit

**For:** admins

Testing a prompt in the admin area called a model without any rate limit. These tests
(`POST /api/completions`) now share the admin rate limit with the other admin requests.

**Where:** **Admin → Security → Rate Limits**.
