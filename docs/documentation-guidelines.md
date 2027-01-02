---
description: "How we write iHub's documentation and release notes: readers, plain English, formatting, templates and screenshots."
audience: developer
type: reference
---

# Documentation Guidelines

These rules apply to everything iHub ships as text: the pages in `docs/`, the release notes in
`docs/releases/`, and the help texts in the product. They apply to people and to coding agents
alike. The agent rules in `CLAUDE.md` and the `/document-feature` skill are short forms of this
page.

The rules come from two sources. The first is a review of the 5.7 release notes by four readers:
an iHub admin, an end user, a technical writer and a business reader who is not technical. The
second is current practice in public style guides (Google, Microsoft, GitLab, Kubernetes, Grafana,
Stripe, Keep a Changelog, Diátaxis, ISO 24495-1 plain language). The sources are listed at the
end.

## What the review found

The 5.7 release notes were accurate, but readers could not use them:

- **Too long.** 5.7.1 had 257 entries and 54,000 words, about four hours of reading. One entry
  had 358 lines.
- **No order of importance.** The most important change could be entry 23. Nothing summarised a
  release, and nothing said "you must do this before you upgrade".
- **One stream for every reader.** Telemetry, API response shapes and chat improvements stood side
  by side. End users could follow about 13% of the entries. A business reader needed 90 minutes to
  write five bullets for management, and still had to guess.
- **Written from the code, not for the reader.** Entries described how something works inside
  ("worker threads, off the event loop", "run ledger", "SHA-256") instead of what changes for the
  reader. Configuration keys sat in the middle of sentences.
- **Actions in the wrong place.** Removals and changed defaults were filed as features. A fix
  asked admins to back up `contents\`. Entries said "Before upgrading: nothing to do" and then
  described a change in behaviour.
- **Hard English for non-native readers.** Sentences of 35 words and more, stacked
  parentheses, German word order ("the path answers 404", "also after a reload").
- **No pictures.** No release had a single screenshot, although the user guide shows how much they
  help.

What worked, and what these rules keep: titles that say what is true now, fixes that start with
the symptom, concrete numbers and examples ("5 files plus 2 more gave 12 attachments instead of
7"), and breaking changes that say who is affected and give a command to check it.

## Who we write for

Every page and every release note entry has **one main reader**. Decide who it is before you
write.

| Reader        | Who they are                                                          | What they want to know                                                               | Words they know                                  |
| ------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| **Users**     | People who chat with apps, use projects, files and scheduled tasks    | What is new for me, where do I click, is my problem fixed, does anything look different | The words on the screen and in the [Glossary](glossary.md) |
| **Admins**    | IT staff who configure iHub in the Admin UI and in `contents/`       | What must I do, what changes for my users, what can I switch on, is it on by default | Admin UI, JSON, groups, sign-in, Docker          |
| **Operators** | IT staff who run the servers: containers, proxies, monitoring, backups | Sizing, restarts, ports, logs, metrics, rollback                                     | Docker, Kubernetes, reverse proxies, Prometheus  |
| **Developers** | People who call iHub's API or build integrations                     | Which endpoint, request and response changed, with an example                         | HTTP, JSON, OAuth, OpenAPI                       |

A fifth reader takes no action but decides: **the business reader** (a head of department, a
product owner, IntraFind sales and customer success). They read the highlights of a release and
the first sentence of an entry. Write those so that they work without technical knowledge.

Most of our readers read English as a second language, and many use the German Admin UI.

## Principles

1. **The reader's outcome first.** Start with what the reader can now do, what they must do, or
   what they saw that is now fixed. How it works inside comes last, or not at all.
2. **One reader per entry and per page.** When a change matters to users and admins in different
   ways, write it for the reader who notices it first and give the other reader one clearly
   labelled line or a link.
3. **Details live in the docs.** A release note says what changed and links to the page that
   explains it. If a release note needs more than four bullets, the details belong in a page in
   `docs/`.
4. **Nothing hidden.** A change of a default, of access, of approvals or of security behaviour is
   never only a bullet inside a feature. It gets its own entry, and when admins must act it is a
   breaking change.
5. **Text is complete without the picture.** A screenshot shows where something is; the text still
   says it.
6. **Say "nothing to do" only when it is true.** When behaviour changes without action, say
   that it changes and how to keep the old behaviour.

## Plain English for readers around the world

- **Sentences:** about 15–20 words on average, **25 at most**. One idea per sentence. Subject,
  verb, object.
- **Paragraphs:** five sentences at most.
- **You and now:** address the reader as "you", use the active voice and the present tense. In a
  procedure, use the imperative ("Open …", "Select …").
- **Who does what:** name the actor. "iHub deletes the file" instead of "the file is deleted".
  "Admins can …" instead of "it is possible to …".
- **Simple words:** use, not leverage. Return, not answer (for an API). Show, not surface.
- **One term for one thing:** use the words of the UI and of the [Glossary](glossary.md). Do not
  switch between "connected systems", "integrations" and "MCP servers" for the same thing.
- **No internal names:** no class names, module names, SDK versions or code words such as *run
  ledger*, *steer*, *turn*, *worker thread*, *event loop*, *binding*. Say what the reader sees:
  *the record of an answer*, *send a message while iHub is answering*, *server process*.
- **At most two nouns in front of a noun.** "The size limit for chat uploads", not "the chat
  upload size limit setting".
- **Few parentheses.** Never two in one sentence, never one inside another. Make a second
  sentence instead.
- **Spell out abbreviations** the first time on a page: "single sign-on (SSO)". Common ones need no
  explanation for their reader: URL, PDF, API for developers, OIDC for admins.
- **No idioms, no jokes, no "above" or "below".** Link to the section instead.
- **Watch for German habits:**

  | Instead of                          | Write                                    |
  | ----------------------------------- | ---------------------------------------- |
  | The endpoint answers 404.           | The endpoint returns 404.                |
  | The answer of `POST /api/…`         | The response from `POST /api/…`          |
  | Also after a reload, …              | Even after a reload, … / … after a reload, too. |
  | Also people who …                   | People who … can too.                    |
  | an install                          | an installation                          |
  | It is checked whether …             | iHub checks whether …                    |
  | Since 5.7, … (meaning "because")    | Because …                                |
  | actual (meaning "current")          | current                                  |
  | eventually (meaning "possibly")     | possibly / if needed                     |

## Words and formatting

### UI labels and navigation

- **Bold the label exactly as it appears** on the screen, without "button", ellipsis or colon:
  select **Save**, turn on **Personal apps**.
- **Verbs:** select (buttons, list entries, tabs, checkboxes), turn on / turn off (switches),
  enter (text), clear (a checkbox).
- **Navigation paths** use `→` and are bold as a whole: **Admin → Groups → Users → Members**. Start
  with **Admin** for the Admin UI. Leave out the sidebar section headings (*AI Workspace*,
  *Platform*): they are not clickable.
- **Use the page names from the admin sidebar**, as in this table. For the German Admin UI, add
  the German path in brackets when an entry is for admins and the path is the main instruction.

| Admin page (English) | German                    | URL                       |
| -------------------- | ------------------------- | ------------------------- |
| Overview             | Übersicht                 | `/admin`                  |
| What's New           | Neuigkeiten               | `/admin/changelog`        |
| Documentation        | Dokumentation             | `/admin/docs`             |
| Apps                 | Apps                      | `/admin/apps`             |
| Models               | Modelle                   | `/admin/models`           |
| Prompts              | Prompts                   | `/admin/prompts`          |
| Skills               | Skills                    | `/admin/skills`           |
| Projects             | Projekte                  | `/admin/projects`         |
| Workflows            | Workflows                 | `/admin/workflows`        |
| Agents               | Agenten                   | `/admin/agents`           |
| Marketplace          | Marktplatz                | `/admin/marketplace`      |
| Switch-over          | Umzug                     | `/admin/switch-over`      |
| Users                | Benutzer                  | `/admin/users`            |
| Groups               | Gruppen                   | `/admin/groups`           |
| Authentication       | Authentifizierung         | `/admin/auth`             |
| OAuth                | OAuth                     | `/admin/oauth`            |
| Integrations         | Integrationen             | `/admin/integrations`     |
| MCP gateway          | MCP-Gateway               | `/admin/mcp/gateway`      |
| Credentials          | Zugangsdaten              | `/admin/credentials`      |
| UI Customization     | UI-Anpassung              | `/admin/ui`               |
| Disclaimer           | Haftungsausschluss        | `/admin/disclaimer`       |
| Localization         | Lokalisierung             | `/admin/localization`     |
| Pages                | Seiten                    | `/admin/pages`            |
| Document templates   | Dokumentvorlagen          | `/admin/document-templates` |
| Short Links          | Kurzlinks                 | `/admin/shortlinks`       |
| Usage Reports        | Nutzungsberichte          | `/admin/usage`            |
| Feedback             | Feedback                  | `/admin/feedback`         |
| Logging              | Logging                   | `/admin/logging`          |
| Telemetry            | Telemetrie                | `/admin/telemetry`        |
| System Resources     | Systemressourcen          | `/admin/system-resources` |
| Chat History         | Chatverlauf               | `/admin/chat-history`     |
| Scheduled Tasks      | Geplante Aufgaben         | `/admin/scheduled-tasks`  |
| Audit Log            | Audit-Log                 | `/admin/audit-log`        |
| Features             | Funktionen                | `/admin/features`         |
| Voice Input          | Spracheingabe             | `/admin/voice-input`      |
| OpenSearch           | OpenSearch                | `/admin/opensearch`       |
| Artifacts            | Artefakte                 | `/admin/artifacts`        |
| Security             | Sicherheit                | `/admin/security`         |
| EU AI Act            | EU-KI-Verordnung          | `/admin/eu-ai-act`        |
| Backup & Restore     | Backup & Wiederherstellung | `/admin/backup`          |
| Updates              | Updates                   | `/admin/updates`          |
| Advanced             | Erweitert                 | `/admin/advanced`         |

The source of this table is `client/src/features/admin/components/AdminSidebarNavData.js` and
`shared/i18n/{en,de}.json`. When the sidebar changes, change the table.

### Code, settings and numbers

- **Code font** for file names, configuration keys, environment variables, values, commands,
  endpoints and error codes: `platform.json`, `features.userApps`, `WORKERS`, `true`,
  `POST /api/apps`, `EXTRACTION_TIMEOUT`.
- **The UI path comes first, the key second.** "Turn on **Admin → Features → Personal apps**
  (`features.userApps`)." Admins who use the UI do not need the key; admins who edit JSON find it.
  For users, leave keys out entirely.
- **Numbers:** numerals for 10 and above and for every measurement (3 GB, 5 minutes, 25 calls).
  Thousands with a comma (16,384). Percent without a space (70%). Dates as `2026-12-03` or
  "3 December 2026".
- **Error messages** the reader sees are quoted verbatim as a block quote:

  > Request failed with status code 413

### Headings and links

- **Sentence case:** "Chat: correct an answer while it is still being written". Capitalise only
  the first word, names and the word after a colon if it is a name.
- **Front-load:** put the important words first. Readers often see only the first two words.
- **Link text says where it goes:** "see [Projects → Knowledge modes](projects.md#knowledge-modes)",
  never "see here".

## Product documentation

Every page in `docs/` has front matter that says who it is for and what kind of page it is:

```yaml
---
description: "One sentence: what the page helps the reader do."
audience: user | admin | developer
type: tutorial | how-to | reference | concept | troubleshooting
adminPage: /admin/scheduled-tasks   # optional: the admin page it documents
---
```

The types follow [Diátaxis](https://diataxis.fr/): a **tutorial** teaches a beginner by doing, a
**how-to** guide solves a task for someone who knows the basics, a **reference** page lists facts
(every setting, its default, where to set it), a **concept** page explains why. Do not mix them on
one page; link instead.

### Pages for users

- Start from the screen: what the user sees, where they click. No configuration keys, no
  endpoints, no file paths.
- Say what depends on the admin: "If your administrator has turned on personal apps, …".
- One screenshot per main screen, as in the [User Guide](user-guide.md).

### Pages for admins

Every feature page starts with what an admin needs to turn the feature on or off:

- **Default:** on or off, and for whom.
- **Where:** the Admin UI path, then the configuration key.
- **Who may use it:** the group permission.
- **Restart:** whether a change needs a server restart (platform and authentication settings do;
  apps, models, UI, groups, projects and tools reload by themselves).
- **Impact:** storage, cost, privacy, what users see.
- **Undo:** how to turn it off again and what remains.

Then the tasks as numbered steps, one action per step, "where" before "what": "On the **Members**
tab, select **Add member**." End a procedure with the step that saves.

### Pages for developers

- Lead with a working example (`curl` or code), then the reference tables.
- Every endpoint: method and path, who may call it, request, response, error codes (see
  [Error Responses](error-responses.md)).

## Release notes

Release notes are the in-product changelog (**Admin → What's New**), a part of the documentation
website (one page per release, generated at build time), and the source the iHub Support Bot
answers from. Where they live and how a release is cut: [Release notes
README](releases/README.md). How an agent writes one: the `/document-feature` skill.

### Structure of a release

A release has three files. The page shows **Breaking changes**, then **New & improved**, then
**Fixes**. Within each file, entries are ordered by reader:

1. **Users**
2. **Admins**
3. **Operators**
4. **Developers**

Two special entries come first in their file when a release is large:

- **`## Upgrade checklist`** — the first entry of `breaking-changes.md` when the release has four
  or more breaking changes. A table with one row per breaking change: the change (linked to its
  entry), who is affected, the action, and whether it is before or after the upgrade.
- **`## Highlights`** — the first entry of `features.md` when the release has eight or more
  features. Three to five bullets for the business reader: the benefit in plain words, who
  benefits, a link to the entry. No settings, no code. **What's New** shows it as a panel above
  the breaking changes and does not count it as a feature, so its links work as in `features.md`:
  `#entry` for a feature, `breaking-changes.md#entry` for a breaking change.

### Choosing the file

| The change …                                                                          | File                  |
| ------------------------------------------------------------------------------------- | --------------------- |
| lets someone do something they could not do before, or makes it faster or easier     | `features.md`         |
| makes something work that was supposed to work already, or closes a security hole     | `fixes.md`            |
| needs an admin, operator or developer to act before or after the upgrade              | `breaking-changes.md` |
| removes something, or changes a default, access, approvals or what users must confirm | `breaking-changes.md` |
| resets data users will notice (counters, settings)                                    | `breaking-changes.md` |

A change goes into one file only. A breaking change is always a breaking change, even when it is
also a feature or a fix.

### Every entry

- **Title:** sentence case, at most 70 characters, no code. An area prefix when the title does not
  place it by itself: `Chat:`, `Apps:`, `Personal apps:`, `Projects:`, `Models:`,
  `Integrations:`, `Web search:`, `Scheduled tasks:`, `Workflows:`, `Admin:`, `Sign-in:`,
  `Groups:`, `EU AI Act:`, `Documents:`, `Telemetry:`, `Server:`, `API:`, `Outlook add-in:`,
  `Embed mode:`. Titles say what is true now: "Long answers no longer end in a false timeout".
- **Label line:** the first line of the body says who the entry is for, and for features how it
  is switched on:

  ```markdown
  **For:** users · **Available:** on by default
  ```

  Values for **For:** users, admins, operators, developers (one or two, the main reader first).
  Values for **Available:** `on by default`, `off by default`, `preview, off by default`,
  `preview, on by default`. Breaking changes put **Action:** there instead (see the template).
  Fixes have only **For:**.
- **First sentence:** what the reader gets or must do, in plain words. Write it so that a business
  reader understands it. "Previously … Now …" works well.
- **Length:** a feature has at most about 120 words in its body, a fix about 60, a breaking change
  about 180 (a table of removed endpoints does not count). More than that goes into a page in
  `docs/` with a **Learn more** link.
- **Bullets:** at most four, one line each where possible.
- **Links:** relative to the release file: `[Projects](../../projects.md#knowledge-modes)`.
- **Never start a line with `#` or `##`** outside a code fence: it would begin a new entry. Use
  `###` for a sub-heading inside an entry, sparingly.

### Template: feature for users

```markdown
## Chat: correct an answer while it is still being written

**For:** users · **Available:** preview, off by default

While iHub is still writing an answer, you can now send a correction or an extra detail. iHub reads
it at its next step instead of starting over.

![The chat input while iHub is answering, with a queued correction above it](../../assets/screenshots/releases/chat-message-while-working.png)

- Your message appears in the answer as **Sent while iHub was working**.
- **Send after this answer** sends it as the next message instead.

**Turn it on:** **Admin → Features → Messages while iHub is working**.
**Learn more:** [User Guide](../../user-guide.md#chatting)
```

### Template: feature for admins or operators

```markdown
## Models: connect a provider in one guided flow

**For:** admins · **Available:** on by default

Adding a model provider now takes one page: choose the provider, enter the key, test the
connection, and pick the models to import.

![The guided provider flow with the connection test passed](../../assets/screenshots/releases/models-connect-provider.png)

- The connection test says what to fix: a wrong key, an unreachable address, a missing certificate.
- Existing providers are not changed.

**Where:** **Admin → Models → Connect a model provider** (**Admin → Modelle → …**).
**Learn more:** [Models](../../models.md)
```

A setting that admins set in JSON gets one line at the end: `**Configure:** `platform.json` →
`projects.extraction.timeoutMs` (default 60 seconds; restart needed).`

### Template: breaking change

```markdown
## Web search: Qwant is removed

**For:** admins · **Action:** required after upgrading, only if you use Qwant

**Affects you if:** an app or group uses the Qwant web search. Otherwise nothing changes for you.

Qwant blocked most requests from data centres, so it rarely returned results. The upgrade removes
it and switches apps that used it to **Auto**.

**What to do:**

1. Install **Brave Search**, **Staan** or your own **SearXNG** under **Admin → Integrations**.
2. Enter its API key and test it.

**If you do nothing:** web search works only with models that search on their own.
**Also removed:** `QWANT_SEARCH_ENDPOINT`, `QWANT_SEARCH_USER_AGENT`.
**Learn more:** [Web tools](../../web-tools.md)
```

- **Affects you if** is a condition the admin can check. Give the check when there is one: a page,
  a `grep`, a log line.
- **Action** says when: `required before upgrading`, `required after upgrading`, `recommended`, or
  `none — behaviour changes`. When nothing has to be done but users notice a change, say what they
  notice and how to keep the old behaviour.
- **Restart, backup and rollback:** say so when the change needs a restart, when the upgrade
  deletes or rewrites files (a migration that cannot be undone), and what to back up first.
- **For developers:** group changes to the API into one entry per area, with a table (before,
  now). Name every removed or renamed endpoint: a CI check (`scripts/check-route-changes.js`)
  looks for it.

### Template: fix

```markdown
## Chat: long answers no longer end in a false timeout

**For:** users

Answers that took longer than five minutes sometimes ended with this message, although iHub had
finished them:

> Request timed out. The operation may have taken longer than expected.

The chat now checks again before it shows an error, and text already on the screen stays.
```

Start with the symptom as the reader saw it, quote the message they saw, then say what happens
now. Leave the cause out unless the reader needs it to recognise the problem.

### Template: highlights

```markdown
## Highlights

**For:** users · admins

- **Meet the EU AI Act transparency duties.** Users are told they are talking to an AI, and
  generated text and images carry a mark that can be checked. [More](#eu-ai-act-page-…)
- **Build apps without IT.** …
```

## Screenshots

A screenshot shows **where** something is or **what it looks like**. Use one when a release note
or a page introduces or changes something on the screen. Do not use one for fixes that look the
same as before, for settings that are only in JSON, for APIs, logs, metrics or anything the reader
cannot see.

- **At most one per entry**, in features and in breaking changes that change the screen. The
  highlights may reuse them.
- **Crop to the change** with enough context to find it: the panel, the dialog, the card — not the
  whole window, unless the change is the layout.
- **Light theme, English UI, demo data.** No real names, email addresses, hosts or keys. The seeded
  e2e installation has demo users, apps and projects.
- **The same frame every time:** a browser window of 1600 × 1000 pixels at scale 1, as the other
  screenshots in `docs/assets/screenshots/`. Keep files under 300 KB.
- **Alt text** is one sentence of at most 155 characters that says what the picture shows, not
  "Screenshot of …": `![The group page with the Members tab and two members](…)`.
- **No GIFs.** A still image, or two side by side.
- **Where they live:**
  - Pages in `docs/` use `docs/assets/screenshots/<page>-<what>.png`. These are replaced when the
    UI changes.
  - Release notes use `docs/assets/screenshots/releases/<area>-<what>.png`. These are **never
    replaced**: they show the release as it shipped. A later release gets a new file.

### Taking a screenshot

Use `scripts/docs-screenshot.mjs`. It signs in as the demo admin, uses the standard window and the
light theme, and hides the first-visit dialogs:

```bash
# Terminal 1: an installation with demo data and a local model stub, no model key needed
E2E_CONTENTS_DIR=contents-e2e-shots node tests/config/e2e-server.mjs

# Terminal 2
node scripts/docs-screenshot.mjs --url /admin/groups/users \
  --selector 'main' --out docs/assets/screenshots/releases/groups-group-page.png
```

`--selector` crops to an element, `--action` runs a small script first (open a menu, type into the
chat), `--user name:password` signs in as another user. Run the script without arguments for all
options. Look at the result before you commit it.

## Checklist before you commit

- [ ] The entry or page has one main reader, and the label line or front matter says who.
- [ ] The first sentence says what the reader gets or must do, without technical words.
- [ ] No sentence is longer than 25 words; no internal names; UI words match the screen and the
      [Glossary](glossary.md).
- [ ] UI paths use the admin page names and start with **Admin →**.
- [ ] Settings come after the UI path; users see no keys.
- [ ] A changed default, removal or required action is a breaking change with **Affects you if**,
      **What to do** and **If you do nothing**.
- [ ] Details that need more than four bullets are in `docs/`, linked with **Learn more**.
- [ ] A visible change has a screenshot with alt text.

## Sources

- Google developer documentation style guide: [highlights](https://developers.google.com/style/highlights),
  [writing for a global audience](https://developers.google.com/style/translation),
  [UI elements](https://developers.google.com/style/ui-elements),
  [images](https://developers.google.com/style/images)
- Microsoft Writing Style Guide: [top 10 tips](https://learn.microsoft.com/en-us/style-guide/top-10-tips-style-voice),
  [global communications](https://learn.microsoft.com/en-us/style-guide/global-communications/writing-tips),
  [step-by-step instructions](https://learn.microsoft.com/en-us/style-guide/procedures-instructions/writing-step-by-step-instructions)
- GitLab: [release notes](https://docs.gitlab.com/development/documentation/release_notes/),
  [images](https://docs.gitlab.com/development/documentation/styleguide/images_and_diagrams/),
  [deprecations](https://docs.gitlab.com/development/deprecation_guidelines/)
- Kubernetes: [release note guidelines](https://github.com/kubernetes/community/blob/master/contributors/guide/release-notes.md)
- Grafana: [What's new in v12.0](https://grafana.com/docs/grafana/latest/whatsnew/whats-new-in-v12-0/)
- Stripe: [upgrades](https://docs.stripe.com/upgrades)
- GitHub Docs: [creating screenshots](https://docs.github.com/en/contributing/writing-for-github-docs/creating-screenshots)
- [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), [Diátaxis](https://diataxis.fr/),
  [ISO 24495-1 plain language](https://www.iso.org/standard/78907.html),
  [plainlanguage.gov](https://plainlanguage.gov/resources/articles/elements-of-plain-language/),
  [Nielsen Norman Group: the first two words](https://www.nngroup.com/articles/first-2-words-a-signal-for-scanning/)
