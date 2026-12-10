# Breaking Changes — Unreleased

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

## Server: iHub needs Node.js 26 or later

**For:** operators · **Action:** required before upgrading, only if you run iHub from source

**Affects you if:** you start iHub with `npm start`, a systemd unit or another process manager on
a machine where you installed Node.js yourself. Check with `node --version`. The Docker image and
the standalone binaries bring their own Node.js, so nothing changes for you if you use them.

iHub now requires Node.js 26, the current long-term support line. Node.js 24 gets fixes later
than Node.js 26 and is no longer supported by iHub. There is no transition period.

**What to do:**

1. Install Node.js 26, for example with `nvm install 26`.
2. Point your service at it: a systemd unit or process manager may call a fixed path such as
   `/usr/bin/node`, which `nvm` does not replace. Run that path with `--version` and check that
   it prints v26.
3. Run `npm run install:all` again, then restart iHub.

**If you do nothing:** `npm install` warns with `EBADENGINE`, and building a standalone binary
stops with an error. iHub is no longer tested on Node.js 24, so it may fail at any later update.
**Learn more:** [Installation](../../INSTALLATION.md#prerequisites-installation)

## Server: workers in a container get a larger heap

**For:** operators · **Action:** none — behaviour changes

**Affects you if:** you run several workers in a container with a memory limit and do not set
`--max-old-space-size`, `--max-heap-size` or `--max-semi-space-size` yourself.

Node.js 26 reserves less memory for short-lived objects than Node.js 24. iHub now gives that
memory to each worker's heap instead: with a memory limit above 2 GiB, each worker gets 96 MB
more heap. The total memory a worker is planned with stays the same.

**Learn more:** [Scaling](../../scaling.md)
