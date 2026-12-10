# Breaking Changes — Unreleased

## Scheduled tasks: a task keeps its own tools when you save it

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** your users have scheduled tasks and you change the default integrations or web
search of their apps. Check under **Admin → Scheduled Tasks**.

A task that is saved in the form now keeps the integrations and web search it shows. Later changes
to the app's defaults no longer change what it uses. A task that was set to use the app's
defaults keeps following them until its owner saves it again.

Web search is now its own setting of a task. Older tasks that list web search tools run with web
search on, as before.

**What to do:** nothing. To give saved tasks a new default, ask their owners to switch it on in the
task form.

**If you do nothing:** saved tasks keep running with the tools they were saved with.
**Learn more:** [Scheduled tasks](../../scheduled-tasks.md#tools-and-web-search)

## Chat: links not from a source ask before they open

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** users open links in answers. This is every installation.

A web page or document the assistant reads can ask it to add a link to an answer. Such a link can
lead to a fake website or send data from the chat. Now only links to a source of the chat, and
plain links to pages of iHub, open with one click. Every other link has a dotted underline and an
icon. A click shows the website and the full address, and the user chooses **Open link**, **Copy
address** or **Cancel**.

![The dialog "Open link to collect.example?" with the website, the full address, Copy address, Cancel and Open link](../../assets/screenshots/releases/chat-link-not-from-source-dialog.png)

Exported chats (HTML, PDF), Outlook mail actions, **Copy as HTML** and the canvas show these links
as text with their address, whatever the setting. A link to a source now opens the address stored
with the source.

**What to do:** nothing. To show these links as text, or to open them without asking, choose under
**Admin → Security → Links in answers**.

**If you do nothing:** users confirm before a link that is not from a source opens.
**Configure:** `platform.answers.unverifiedLinks` (`confirm`, `text` or `allow`; default `confirm`).
**Learn more:** [Answer sources → Links in answers](../../answer-sources.md#links-in-answers)
