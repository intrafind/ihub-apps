# Fixes — 5.7.8

## Personal apps: copying a company app no longer fails

**For:** users

**Copy an existing app** offered company apps that a personal app could not hold, and creating the
copy ended with this message:

> The app could not be created

A personal app now holds the company apps in use, for example 10 conversation starters and
instructions of up to 32,000 characters. Before you create a copy or a template, the screen lists
what the new app leaves out of its source.

**Learn more:** [Personal apps → What a personal app can contain](../../personal-apps.md#what-a-personal-app-can-contain)

## Personal apps: changing an app in the builder keeps its conversation starters

**For:** users

Changing an app in the builder's conversation could drop conversation starters from an app with
more than four. The builder now keeps the number of starters and input fields the app may have.

## Chat: the AI-generated badge shows in full under very short answers

**For:** users

Under a one- or two-word answer such as "OK", the badge that says what the answer is based on
shrank to its sparkle icon. The model and the other sources could not be seen. The badge now shows
in full, however short the answer is. In a narrow pane such as the Outlook add-in, it still
shortens to "AI".

## Copy buttons work over plain HTTP

**For:** users · admins

When iHub was opened over plain HTTP by a host name, such as `http://intranet-host:3000`, the Copy
buttons did nothing. Copying an answer, a code block or a share link left the clipboard unchanged,
and some buttons still showed "Copied".

Copy now works there too. A button shows "Copied" only when something was copied; if nothing was,
the text stays on screen for you to select.

**For admins:** the same applies to the Copy buttons in the Admin UI, such as for an API key, the
Office manifest URL, the Nextcloud embed URL and the client secret of the Copilot agent, which is
shown only once.

## Admin: adding a user works over plain HTTP

**For:** admins

When iHub was opened over plain HTTP by a host name, such as `http://intranet-host:3000`,
**Admin → Users → Add User** showed an error page instead of the form:

> TypeError: crypto.randomUUID is not a function

The form now opens, and iHub assigns the user's ID when you save. The settings of the browser
extension, the Nextcloud embed, the Office add-in and the Copilot agent had the same error and now
work over plain HTTP too.
