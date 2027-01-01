---
description: "A tour of the admin area: navigation, the main sections, keyboard shortcuts and the command palette."
audience: admin
type: reference
adminPage: /admin
---

# Admin UI

The iHub Apps admin UI is the primary interface for managing your platform. This guide covers navigation, all major sections, and productivity features like keyboard shortcuts and the command palette.

> [!TIP]
> Most settings can be changed in the admin UI at `/admin`. Some can only be set in the configuration files; this guide says so where it applies, and [Platform configuration](platform.md) lists them.

## Accessing the Admin UI

Navigate to `/admin` in your browser. You must be logged in as a user with admin permissions (member of the `admins` group, or of a group with `adminAccess: true`). On a fresh installation that is the demo account `admin`, with the password iHub generated on first start. The login page shows it under the demo accounts, and it is also in `contents/demo-credentials.txt`. Change it before you open iHub to other people. While `admin` or `user` still has the password that older versions shipped with, every admin page shows a warning.

---

## Navigation

The admin UI uses a **collapsible left-rail sidebar** with these sections. Click a section header to expand or collapse it.

| Section | What's inside |
|---------|--------------|
| **Overview** | Dashboard |
| **What's New & Docs** | Documentation, What's New |
| **AI Workspace** | Agents (provided agents, with the feature **Agents**), Apps, Models (tabs **Models** and **Providers**), Prompts, Skills, Projects, Workflows, Marketplace |
| **Access & Identity** | Users, Groups, [Governance](governance.md), Authentication, OAuth |
| **Integrations** | Integrations (tabs **Installed**, **Catalog**, **Requests** and **Inbound**, plus **Add manually** for the integration builder: iFinder, iAssistant, web search, people directories, storage providers, MCP servers, remote A2A agents, catalog integrations; Outlook add-in, browser extension, Microsoft 365 Copilot, Nextcloud embed, MCP gateway), MCP gateway, Credentials |
| **Customization** | UI Customization, Disclaimer, Localization, Pages, Document templates, Short Links |
| **Observability** | Usage Reports, Feedback, Logging, Telemetry, System Resources, Chat History, Runs, Scheduled Tasks, Audit Log |
| **Platform** | Features, Voice Input, Security, EU AI Act, Backup & Restore, Updates, Advanced |

Pages for features that are switched off (for example Marketplace, Workflows, Agents or Scheduled Tasks, see [Features](#features)) are not listed.

**Collapsing the sidebar:** Click the double chevron next to the logo at the top of the sidebar to collapse it to icon-only mode. Hover over any icon to see its label. The collapse state is remembered across sessions.

**Theme:** The admin has no theme switch of its own. It follows the light/dark choice made with the theme switch in the end-user sidebar, and opens in that theme straight away, including the "Checking authentication…" screen.

**Mobile:** On small screens the sidebar is hidden by default. Tap the hamburger menu (☰) in the top bar to open the sidebar as a drawer.

---

## Keyboard Shortcuts

The admin UI supports keyboard shortcuts so you can navigate without reaching for the mouse.

### Navigation shortcuts

Press `g` followed by a letter within 300ms:

| Shortcut | Destination |
|----------|-------------|
| `g` `a` | Apps |
| `g` `m` | Models |
| `g` `p` | Prompts |
| `g` `u` | Users |
| `g` `g` | Groups |
| `g` `j` | Projects |
| `g` `l` | Audit Log |

### Other shortcuts

| Shortcut | Action |
|----------|--------|
| `?` | Show the full shortcut cheatsheet |
| `Cmd+K` / `Ctrl+K` | Open the command palette |
| `Cmd+S` / `Ctrl+S` | Save the app you are editing and stay in the editor |

> [!NOTE]
> Shortcuts do not fire when focus is in a text input or textarea. `Cmd+S` / `Ctrl+S` is the
> exception: it saves from anywhere in the app editor.

---

## Command Palette (Cmd+K)

Press `Cmd+K` (Mac) or `Ctrl+K` (Windows/Linux) from anywhere in the admin UI to open the command palette.

The palette lets you:
- **Navigate** to any admin page by name
- **Search entities** — type an app name, model ID, user, prompt, or project to jump directly to its edit page
- **Run actions** — "New app", "Run Backup", "Check for Updates", "View Audit Log"
- **See recent pages** — the last 5 pages you visited appear at the top

Results update as you type. Press `Enter` to navigate to the highlighted result, `Esc` to close.

![Command palette](assets/screenshots/admin-command-palette.png)

---

## Overview Dashboard

The dashboard (`/admin`) gives a real-time snapshot of your platform.

![Admin dashboard with stat cards, quick actions, recent activity and platform status](assets/screenshots/admin-dashboard.png)

**Stat cards:**
- **Apps** — total configured apps
- **Users** — registered users (with active sessions in the last 30 days shown as subtitle)
- **Model calls** — model calls in the last 30 days
- **Version** — current iHub Apps version; shows an update badge if a newer version is available

**Platform status panel:** Shows enabled/total counts for providers, models and projects, the installed integrations (with a notice when newer definitions are available), plus active authentication methods, OAuth server status, and the free space on the fullest disk iHub writes to.

**Low-disk banner:** When that disk is 80 % full or more, a banner at the top of every admin page (not only the dashboard) says so and links to [System Resources](#system-resources). See [Low-disk warnings](#low-disk-warnings).

**Quick actions:** One-click shortcuts to the most common admin tasks.

**Getting started checklist:** Lists the first setup steps with links to their pages. A step is ticked only when the server confirms it:

- **Admin account ready** — the `admin` account no longer signs in with its shipped password (or local sign-in is off). While it still does, the step says so and links to **Users**.
- **Configure an LLM provider** — at least one enabled model has an API key the server can use, or needs none (a local server).
- **Create your first app** — listed only when there are no apps at all.
- **Connect identity provider (optional)** — an enabled OIDC or LDAP provider people can sign in with, or proxy sign-in, is set up. Optional steps do not keep the checklist on screen.

The checklist is shown while a required step is open, however many apps there are. **Hide** removes it in this browser. If the list of apps could not be loaded, the dashboard says so and offers **Retry** instead; it never takes a failed request for a fresh installation.

**First-run onboarding:** While the setup wizard has not been completed, a card says whether it is shown to users or hidden for everyone, shows the demo-account status and links to **Platform → Advanced → First-run onboarding**, where the wizard can be switched off (`setup.disabled`). The card disappears once onboarding is completed. See [Getting Started](GETTING_STARTED.md).

---

## What's New

**What's New** (`/admin/changelog`) is the in-product changelog. It lists every release that shipped something worth noting, newest first, and shows one release at a time.

![What's New: the release tree and the contents of a release](assets/screenshots/admin-whats-new.png)

The page is laid out like [Documentation](#documentation): a header with the breadcrumb and the documentation search, the release list on the left (behind **Releases** on small screens), the release in the same reading column and typography as a documentation page, **Newer release** / **Older release** at the bottom, and **In this release** on the right on wide screens. Each release has its own address (`/admin/changelog?version=5.6.4`), so Back, a bookmark or a reload return to it.

- **Release list** (left): a tree — `5.x` holds `5.5.x` holds the releases — because an installation that has been running a while has more releases than a flat list can show. Only the groups worth opening start open: the one holding the release on screen and the one holding the installed release. Every other group stays shut behind a header that carries how many releases it holds and how many of them are new, so an upgrade spanning two series does not unfold into the long list the tree replaces. A series longer than ten releases lists the newest ten and offers the rest behind **Show N older**. The release you are running is marked **Installed**. Builds from the main branch additionally list **Unreleased** — changes that are not part of a tagged release yet.
- **New since the upgrade**: iHub records which version it was running before the one it runs now, so every release an upgrade spanned is marked **New** — jump from 5.4.3 to 5.5.1 and all six releases in between are flagged, not just the one installed. A banner above the list names the jump. A fresh installation has nothing to compare against and shows no banner and no badges. The record lives in `contents/data/installed-version.json` and is written once per start.
- **Highlights**: a large release opens with a short summary above everything else — the most important changes in plain words, each linked to its entry. It is not counted as a feature.
- **In this release**: a table of contents linking to every entry, grouped into **Breaking changes**, **New & improved** and **Fixes** — in that order, so what needs action comes first. On wide screens it is the column on the right and marks the entry you are reading; on smaller screens it sits above the first entry.
- **Entries** are full Markdown, rendered like the documentation: nested and numbered lists, quoted error messages, callouts, framed tables, links and highlighted code blocks with a copy button.

The content comes from `docs/releases/` in the repository and ships with every build; see [Release Process](release-process.md) for how entries get from `next/` to a numbered release.

Links in an entry go where the reader can follow them: a link to a documentation page opens it in [Documentation](#documentation) at the linked heading, a link to another release's notes opens that release here (`/admin/changelog?version=5.6.4`).

---

## Documentation

**Documentation** (`/admin/docs`) shows the iHub Apps documentation that ships with the version you are running — the same Markdown pages as in `docs/` of the repository, so what you read matches what is installed. It is available to admins only.

- **Contents** (left): the documentation grouped into sections by task, such as getting started, apps, models, integrations and operations. The section of the page you are reading is open; **Expand all** opens every section. On a phone, **Contents** in the header opens the list as a drawer.
- **Search** (header): finds sections whose title or text match the words you type, best match first. Press `/` to jump to it, the arrow keys to move through the results and Enter to open one at that section.
- **Pages** open with their title and a one-line summary, a breadcrumb back to their section, and **Open in admin** where the page describes an admin screen. Tables, code with syntax highlighting, diagrams, screenshots and highlighted notes and warnings render as on the published site. Every heading has a link icon you can copy.
- **On this page** (right, on wide screens) lists the page's headings and marks the one you are reading; **Previous** and **Next** at the bottom follow the order of the contents.
- Links to other pages stay inside the admin UI; links to release notes open [What's New](#whats-new); links to files outside the documentation open on GitHub.
- Every page has its own address (`/admin/docs/integrations.md#migrations`), so a link, bookmark or reload lands on the same heading, and Back returns to where you were on the previous page.

The old documentation site at `/docs` redirects here. The documentation is also published as a website on GitHub Pages from the `main` branch.

---

## Managing Apps

Apps are the assistants your users open. Each app has its own instructions, input fields, model
preference and group access. For a first walk through the pages below, see
[Build your first app](app-quickstart.md).

![The app list with category, status, position and model](assets/screenshots/admin-apps.png)

Apps are managed by administrators and by content admins (see [Managing Groups](#managing-groups)).
Other users cannot create apps.

### The app list

**AI Workspace → Apps** lists every app with its status, **Published** or **Not published**
(`enabled` in the app's JSON). A published app is visible to the users whose groups may use it. An
app that is not published appears in no list of the chat, also not for administrators; it is
opened in the editor.

- **New app** opens the page described under [Creating an app](#creating-an-app).
- **Upload a config file** creates an app from a JSON file. The app keeps the `enabled` value of
  the file. A file without that value creates a published app.
- **Publish all** and **Unpublish all** change every app that is not yet in that state. An app
  that is not published may be unfinished or may have been switched off on purpose, so the
  confirmation lists every app that changes, by name, and only those apps are changed. While a
  search, a status filter or a category narrows the list, the buttons read **Publish shown** and
  **Unpublish shown** and cover the rows shown.
- **Reorder** changes the position of the apps by drag and drop.
- Row actions: open the app, edit, publish or unpublish (the eye icon), delete, and under **⋮**
  **Duplicate** and **Download Config**. The open icon is greyed out for an app that is not
  published; such an app is tried in the editor's test chat.

Apps can also be installed from the [Marketplace](#marketplace), which is a page for
administrators.

### Creating an app

**New app** opens a page with two steps (`/admin/apps/new`). The same page opens from the command
palette, from the last step of the setup wizard and from **Duplicate**.

![New app, step 1: the description box, the templates and "Start empty"](assets/screenshots/admin-app-new-start.png)

**Step 1, Start,** offers the following ways to begin:

- **Describe the app.** Write two or three sentences under **What should your app do?** and click
  **Prepare draft**. The AI model named beside the button prepares a draft: the one chosen under
  **Platform → Features → Model for drafts** if you may use it, otherwise the standard chat model
  among the models you may use. The box is missing
  when no AI model is available to you (a notice says so) or when the feature
  **App Drafts with AI** is switched off.
- **Templates.** Short starting points, such as **Text Summarizer** or **Email Composer**.
  The last card, **Copy an existing app**, lists the published apps to copy one.
- **Start empty.**
- **Other ways to start:** **Create a link app** (a link to a website, or a website shown inside
  iHub) and, for administrators with the Marketplace switched on, **More apps in the
  Marketplace**.

**Step 2, Essentials,** is one form for every start: **Name**, **Short description**
(`description`) and **Instructions** (`system`), plus icon and color. **More details** holds the
**App ID** and the **Category**. The ID follows the name until you edit it, and it cannot be
changed after the app is created. A link app asks for a **Website address** instead of
instructions.

![New app, step 2: the draft with its input fields and the unticked suggestions](assets/screenshots/admin-app-new-essentials.png)

**Create and test** creates the app as **Not published** and opens the editor with the test chat.
The app is written in one language, the language of your user interface; translations are added
in the editor. Unfinished entries survive a reload of the page in the same browser tab.

**What the AI draft can and cannot set.** A draft sets the name, the short description, the
instructions, icon, color and category, input fields with the message template, the hint in the
message box and up to four conversation starters. It never switches on web search or a connected
system: both appear as unticked suggestions under **The app could also use**, and only ticked
suggestions are stored. It never sets the model, uploads, tools, skills, workflows, projects or
group access, and the app is never published by the draft. The server builds the app from the
model's answer and refuses an answer it cannot use.

A person can prepare 30 drafts per hour; failed drafts count. Each draft is a model call that
counts against that person's [usage limit](usage-limits.md). Every draft request is written to
the [audit log](#audit-log) with the model and the token usage, without the description text.

### Editing an app

Click an app in the list, or use `Cmd+K` to search for it. The header shows the app's name, its
ID, the status, and the buttons **Publish** (while the app is not published), **Test** and
**More** (⋮): **Open app**, **History**, **Download**, **Duplicate** and, for a published app,
**Unpublish**. The App ID is shown but cannot be edited.

![The editor with the next steps, the groups and the test chat](assets/screenshots/admin-app-editor-test.png)

The settings are sorted into groups. **Basics** and **Instructions and inputs** are open; the
others are collapsed and show a one-line summary of their settings, with the marker **changed**
when they differ from the defaults. A group opens when you click it, when one of its fields has
an error, or with **Expand all**. The index on the left jumps to a group; on a narrow window it is
the **Jump to section** list: choose a group and press **Go**.

| Group | Settings (JSON name) |
| --- | --- |
| **Basics** | Name, short description (`description`), icon, color, category. **More details**: app type (`type`) and **Position in the app list** (`order`). |
| **Instructions and inputs** | **Instructions** (`system`), **Hint in the message box** (`messagePlaceholder`), **Message template** (`prompt`), **Input fields** (`variables`), **Conversation starters** (`starterPrompts`). |
| **Model** | **AI model** (`preferredModel`; empty means the standard model), **Allowed models**, **Answer format** (`preferredOutputFormat`). Token limits come from the model, not from the app. |
| **Knowledge and tools** | Web search, **Connected systems** (`integrations`), tools, workflows, skills and projects. The **Projects** card links admin projects and has the switches **Use projects in this app** and **Allow personal projects** (see [Projects](projects.md#switching-projects-off-for-an-app)). |
| **Chat features** | Upload, Magic Prompt, export, document template, compare mode, feedback, AI notice, usage guide, and **Chat behavior**: **Auto-start conversation** and **Ephemeral chat**. |
| **Input and voice** | Single-line or multi-line input and the microphone. |
| **What users can change** | The settings users may change in the chat (`settings`). |
| **Who can use this app** | The **Group access** card: the groups that may use the app, as chips, with a search box to grant more. Every change here saves immediately; see [Managing Groups](#managing-groups). |

**Texts in one language.** A text that exists in one language shows one input without a language
code. **Add a translation** adds a second language; the language list shows names such as
"German (de)". Emptying an optional text that has one language removes it.

**Input fields.** Each field has a **Field name** (what users see) and a **Placeholder**. The
placeholder of a new field follows the field name until you edit it or use it in a text. A field
whose placeholder appears in neither the instructions nor the message template shows
**This field is not used yet. The AI does not receive what users enter.** with the button
**Add to message template**, which adds a line such as `Tone: {{tone}}` to the message template.

**Start chats with a form:** In **Input fields**, tick **Start chats with a form** to open every
new chat with a form of the app's input fields, a message field and — when uploads are on — a
drop zone. **Send button label** sets the button text (default: **Start**). Sending the form
fills the message template once and sends it as the first message; the conversation then
continues without the template. See [App Configuration](apps.md).

![App editor: the end of the Input fields section with "Start chats with a form"](assets/screenshots/admin-app-editor-start-form.png)

**Saving:** **Save Changes** in the bar at the bottom (or `Cmd+S` / `Ctrl+S`) stores the app and
keeps you in the editor. With errors the bar reads, for example, "2 fields need your attention";
**Show** opens the group of the first one. **Discard** returns to the saved state. The **Form** /
**JSON** switch above the form edits the same app as JSON; the line beside it and **Reset** refer
to the saved state.

**Publishing:** **Publish** opens a confirmation that says who will see the app, for example
"Everyone who signs in can use this app." or "Members of these groups can use it: Sales."
A content admin sees only the groups they manage, and the dialog says so. Unsaved changes are
saved first; if that save fails, nothing is published. **More → Unpublish** hides the app from
users again. It changes only the status and does not save the form, so it also works while a
field has an error. Saving a published app changes it for users at once, and the save bar says
so.

**Opening an app:** **More → Open app** opens the app's chat page in a new tab. For an app that
is not published this works for the people who may test it (see below).

**Testing an app:** **Test** in the editor header opens the app's chat next to the editor (full
screen on small screens), so you can check the start screen, send messages and see how the
instructions, model, tools and projects behave without leaving the editor. It is the same chat
users get, not a separate preview.

- The test runs the **saved** version of the app. While you have unsaved changes the panel says so;
  every save restarts the test with the new version.
- Each start is a new chat that begins from the app's own defaults (model, settings, input
  fields), as a new user would see it. What you last chose on the app's own page is neither used
  nor changed. **Restart** (the circular arrow) starts over without saving.
- Test chats are ordinary chats of your own account, stored and counted like any other chat you
  have with the app, including against your usage limit.
- Changes to a published app are live for users as soon as you save, so test risky changes on a
  copy (**Duplicate** in the app list).
- The test is available for chat apps. For iframe and redirect apps, use **Open app**.
- Canvas and "open in app" links from the test open in a new tab, so the editor stays where it is.

**Testing an app that is not published:** Administrators and content admins can open and test an
app before it is published, provided one of their groups may use it. Everyone else gets the same
answer as for an app that does not exist.

- If the panel says **Your groups cannot use this app yet**, none of your groups may use the
  app. **Who can use this app** opens the group where you grant access. The panel shows the same
  message when a feature or a connected system the app requires is switched off.
- Only the chat runs the app. Scheduled tasks, workflows, the inference API, MCP and A2A treat it as not existing until it is published.
- A few parts of the chat behave differently than after publishing: read-aloud uses the voices
  of the model, not those set for the app; an export uses the default export settings; an
  `@workflow` mention is refused; and the view of an MCP App tool does not open.

**Change history:** Every edit page has a **History** button. Click it to see a before/after diff of every saved change, including who made the change and when.

---

## Managing Models

Models define which AI providers and specific model versions are available on your platform. **AI Workspace → Models** has two tabs: **Models** and **Providers** (see [Managing Providers](#managing-providers)). Models are the catalog your apps use; providers are the connections that serve them. Each tab links to the other: a model's provider name opens the provider, a provider's model count opens its models.

**Set up your models:** until a provider has a key, a model is enabled and one is the default, a strip at the top of the Models tab shows the three steps and the one action that moves you to the next. It reads what is configured and disappears when all three are done.

**Finding models:** search, and filter by **Provider**, **Type** (chat, transcription, text-to-speech) and **Status**. The filters are in the address, so `…/admin/models?provider=google` can be bookmarked or shared. **Add New Model** and **Import models** sit beside the title; **Upload Config**, **Install from Marketplace**, **Enable All** and **Disable All** are in the **⋮** menu.

![Model management list](assets/screenshots/admin-models.png)

**To add a model:** Go to **AI Workspace → Models** and click **Import models** or **Add New Model**, upload a JSON file, or install one from the [Marketplace](#marketplace). For a first model, follow [Set up models in the admin UI](models.md#set-up-models-in-the-admin-ui).

**Key fields:**
- **Model type** — **Chat** (the default), **Transcription** (speech-to-text for recordings and uploads) or **Text-to-Speech** (read aloud). Only chat models appear in the chat's model selector.
- **Provider** — the API the model speaks: OpenAI, OpenAI Responses, Anthropic, Google, Mistral, AWS Bedrock, local/vLLM, iAssistant, a transcription provider, or one of your [custom LLM providers](#managing-providers).
- **Model ID** — the provider's model identifier (e.g. `gpt-5`, `claude-sonnet-5`, `gemini-flash-latest`).
- **Context window / max output tokens** — the limits apps and chats work with.
- **Capabilities** — tools, vision, thinking/reasoning, native web search, prompt caching, image generation.
- **User Hint** — a hint, info, warning or alert shown to users who pick the model (see [Model Hints](models.md#model-hints)).

**Import models** reads an endpoint's model list — OpenAI, vLLM, LM Studio, LLM Hub and other OpenAI-compatible servers, Mistral, Anthropic or Google — and creates the models you pick. It asks which provider the models belong to and can create a new provider with its API key on the spot. See [Models → Importing Models from an Endpoint](models.md#importing-models-from-an-endpoint).

![Import models from URL with the OpenRouter provider and its API key field](assets/screenshots/admin-models-import.png)

**Testing a model:** Use the **Test** button on the model list page to verify connectivity and authentication.

**Cloning a model:** **Clone** in a model's row opens a new model with its settings and the ID `<id>-copy` already filled in, or `<id>-copy-2`, `<id>-copy-3`, … when that ID is taken. Change it before saving if you like. What the form says when something is missing is described in [Errors in a form](#errors-in-a-form).

---

## Managing Providers

**AI Workspace → Models → Providers** (the second tab of the Models page) holds the connections: API keys for the LLM providers (OpenAI, Anthropic, Google, Mistral, local, AWS Bedrock, OpenRouter). A model without a key of its own uses its provider's key, then the provider's environment variable (e.g. `GOOGLE_API_KEY`). Keys are stored encrypted and shown masked; **Test All** checks every configured key.

**Timeouts for all providers** (a summary line above the list; **Edit** opens it) sets the two transport ceilings for every model: the **connect timeout** (longest wait for the provider's response headers, 30 s) and the **stream idle timeout** (longest silence between two chunks of a running stream, 60 s). Raise the idle timeout for thinking models that reason silently for a while. A change applies to the next request, no restart. Open a provider to give all of its models their own values (empty = use the installation value); a model's own value in **Models → Edit** still wins. `0` turns a ceiling off. See [Stream deadlines](llm-client.md#tuning-the-ceilings).

The web search engines (Brave, Staan, SearXNG) are not providers: each is an integration of its own under **Integrations → Web search**, installed only when wanted. Brave and Staan reference their API key as a **secret** credential from **Integrations → Credentials** (the environment variables `BRAVE_SEARCH_API_KEY` / `STAAN_API_KEY` apply when no credential is referenced); the groups decide who may use an engine, and its **Test** runs one live search. Apps with web search on search natively on Google, OpenAI and Anthropic models without any engine. See [Web Tools](web-tools.md#api-key-setup).

![Provider credentials with status and linked models](assets/screenshots/admin-providers.png)

**Add provider** adds an **LLM provider** for an endpoint of your own — for example a gateway such as T-Systems LLM Hub, or a self-hosted vLLM server. It has a name, an ID, the **API type** the endpoint speaks (OpenAI-compatible, vLLM, Mistral, …), an optional base URL and its API key. The base URL is where the provider's models are listed from when you import them; chat requests go to each model's own API URL. Its page lists the linked models, adds a model with the provider already chosen and imports more; a provider that models still use cannot be deleted. In the list, each provider's **Models** count opens the Models tab filtered to that provider, and **Import models** opens the import for it. Entries of other categories left over from before web search and storage became integrations stay under a collapsed **Other credentials** group. See [Models → Custom LLM Providers](models.md#custom-llm-providers).

![Create a new LLM provider](assets/screenshots/admin-provider-new.png)

---

## Managing Prompts

Prompts are ready-made texts that users pick from the prompt library and insert into the chat
input, for example "Summarize this text". A prompt can ask for values, such as a language, before
it is inserted. It does not change an app's instructions. See [Prompt Library](prompts.md).

Go to **AI Workspace → Prompts**. The page has the following tabs:

- **Prompts**: the global prompts that administrators and content admins curate. **Create New
  Prompt** adds one.
- **User prompts**: prompts that users wrote and shared with a group or with everyone.
- **Variables**: the global prompt variables.

The tabs **Prompts** and **User prompts** appear while the feature **Prompts Library** is on.

Who sees a global prompt is decided by the groups, like for apps: each prompt editor has a
**Group access** card. See [Who can use apps, models and prompts](access-control.md).

**Global Variables** are key-value pairs injected into any system prompt that references `{{variableName}}`. They allow you to maintain shared values (company name, product names, URLs) in one place.

**Cloning a prompt:** **Clone** in a prompt's row opens a new prompt with its texts and the ID `<id>-copy` filled in (`<id>-copy-2`, … when taken). **Clone** of a workflow saves the copy at once under the same kind of ID.

The drafts of **New app** always follow iHub's own instructions; no prompt in the library changes them.

---

## Managing Users

Go to **Access & Identity → Users** to view, edit, and manage user accounts.

**Filtering:** Use the search box and filter dropdowns (auth method, group, status, last active) to find users. Filters are saved in the URL and persist across navigation. **Group → No groups** shows the users who have no assigned group yet, for example new users who signed in with single sign-on and still need a group.

**Coming back to the list:** When you view or edit a user and then save, go back or use the breadcrumb, the list opens with the filters, sort and page you left it with.

**Rows per page:** The admin lists (users, apps, models, prompts, groups and others) remember the number of rows per page you choose. It is saved in your browser, so it stays after a reload and applies again the next time you sign in on the same browser.

**Editing a user:** Click the user's name to open their profile. You can change their groups, disable their account, and view their authentication methods and last active date.

**Deleting a user:** Deleting a user ends their access immediately, whichever way they signed in, and then removes what they owned in the background:

- First, everything that could still act for them: personal API keys, OAuth connections, the credentials they stored for other systems (Office 365, Jira, Google Drive, Nextcloud, MCP servers), unfinished sign-ins, running A2A and MCP tasks, pending approvals and questions (a run waiting on one ends), running or paused workflows, and scheduled tasks.
- Then what they made: chats, run records, workflow runs, prompts, skills, projects, personal apps, Website Corpus crawls and requests, usage-limit counters and short links. Anything others reached through a shared prompt, skill or chat link goes with it, and shares others made with them no longer name them.
- Agents: those the person did not share are deleted. Those they shared are paused and kept for 30 days, so that you can [give them to a new owner](agents.md#when-an-owner-leaves).
- Kept: the audit log, usage statistics, provenance records (without the user's name) and admins' decisions (an approved or refused website, a hidden catalog integration).
- When the clean-up finishes, the audit log gets a `cleanup` entry for the user, listing any part that could not be removed. Such a part runs again at the next start of the server, which writes another `cleanup` entry, by `system`.

[PII Data Handling](pii-data-handling.md#what-deleting-a-user-removes) lists every store.

Deleting cannot be undone. To stop someone from signing in while keeping what they made, disable the account instead.

---

## Managing Groups

Groups control what users can access. Go to **Access & Identity → Groups**. For step-by-step
tasks, such as limiting an app to one department, see
[Who can use apps, models and prompts](access-control.md).

The group **Governance** is read-only here. You manage it on **Admin → Governance**, see
[Who may read other people's chats](governance.md).

**Group inheritance:** Groups can inherit permissions from parent groups. Pick the parents in the **Group Inheritance** card of the group form (**Inherits From**); inheritance is optional and a group can have several parents. A group cannot inherit itself, and a parent that does not exist or a circular chain is refused with an error when you save. For example, the built-in `users` group inherits from `authenticated`, which inherits from `anonymous`. A user's effective permissions are the union of their group's permissions and all inherited parent groups.

**Permissions:** Each group can be configured with:
- Which apps, prompts, and models are accessible
- Which integrations the members may use (**Integrations** section; `permissions.integrations`; see [Who may use an integration](integrations.md#who-may-use-an-integration))
- Whether admin access is granted (`adminAccess: true`)
- Feature permissions such as `scheduledTasks`, `projects` (create user projects), `projectSharing` (add members to a project) and **Personal workflows that run by themselves** (`userWorkflowTriggers`: owners may give their personal workflows a schedule or a webhook), **Use agents** (`agents`: create agents and chat with them), **Publish agents** (`publishAgents`: provide agents for other users; admin access includes it) and **Share agents** (`agentSharing`: share one's own agents with users and groups). The agent permissions have effect only while **Admin → Features → Agents** is on. An upgrade fills in these values for the built-in groups where they are missing: `admins`, `users` and `authenticated` get **Use agents**, `admins` gets **Publish agents**, and `anonymous` gets neither. **Share agents** goes to `admins`, `users` and `authenticated`. Values you already set and your own groups stay as they are, but inheritance still applies, so a group that inherits from `authenticated` may use agents. Nobody sees agents until the feature is switched on
- External group mappings (for OIDC/LDAP — maps an external group name to this internal group)

**Group access from the content side:** Every app, prompt, skill and workflow edit page has a **Group access** card showing the same permission lists per group, as a search-and-add list rather than a long list of every group: groups that already have access appear as chips, and a search box finds the rest by name — the same pattern used to add apps, models or prompts to a group elsewhere in the admin area. Picking a group in the search results adds the item to that group's list in `groups.json`; removing its chip takes it off. Each change is saved immediately and recorded in the change history and audit log like an edit of the group itself. A group that holds a wildcard (`"*"`) for the type is shown as a locked chip, because a single item cannot be withdrawn from a wildcard — replace the wildcard with an explicit list in the group editor instead.

**Content admins:** Members of a group with the permission **Content Admin (Apps, Prompts, Skills, Workflows, Projects)** (`contentAdmin: true`, as the shipped `content-admins` group has it) manage apps, prompts, skills, workflows and projects in the admin area, and install apps, prompts, skills and workflows from the **Marketplace**. They see and change only the content their groups grant (see [Who can change access](access-control.md#who-can-change-access)); what they create or install is added to their own content-admin groups. Registries, models, agents and integrations, the workflow executions of all users and every other admin page stay with full administrators. They can use the **Group access** card too, but only for the groups they belong to and for the groups that inherit from those. A content admin who is in `sales` can grant or withdraw content for `sales` and for every group with `sales` in its `inherits` chain, and sees no other groups. The `authenticated` and `anonymous` groups every user carries implicitly do not count as membership, so a content admin cannot publish to all users unless an administrator has explicitly made them a member of such a group. Everything else about a group — name, inheritance, models, external mappings, admin flags — stays with full administrators.

---

## Projects

**AI Workspace → Projects** (`/admin/projects`) manages the admin projects: knowledge — uploaded
files, text, web pages (also crawled from a site), iHub pages and iFinder documents — that apps,
workflows and agents link and the model reaches through its prompt or the knowledge tools. Create a
project, decide **Who can use this project?**, add items, check the token estimate against the
model budgets, and move, copy or merge projects. Projects replace the former **Sources** page.
The page needs the `projects` feature and the `admin.pages.projects` switch. User projects —
projects users create themselves — are a separate preview feature (**User Projects**).

![Admin → Projects](assets/screenshots/admin-projects.png)

See [Projects](projects.md).

---

## Marketplace

**AI Workspace → Marketplace** installs apps, models, prompts, skills, workflows, agents and integrations from registries with one click, and keeps track of what it installed so it can be updated, uninstalled or detached later. The **iHub Official Marketplace** registry is preconfigured; **Manage Registries** adds your own. The marketplace is on by default — switch it off under **Platform → Features**.

![Admin marketplace](assets/screenshots/admin-marketplace.png)

See [Marketplace](marketplace.md) for statuses, updates, private registries and the catalog format.

---

## Features

**Platform → Features** switches platform features on and off — among them the preview features Agent Skills, Workflows and Integrations, plus Marketplace, App Drafts with AI (the description box of **New app**; see [Creating an app](#creating-an-app)), Chat History (keeping chats in a history; every chat is stored either way), Scheduled Tasks, Prompt Library, Usage Tracking, Tools, Projects, User Projects (preview), Compare Mode, Chat Sharing, Short Links, Feedback and Export. The corresponding admin pages and user features appear or disappear with them.

Below the switch **App Drafts with AI**, **Model for drafts** chooses the AI model that prepares
app drafts, for admin apps and personal apps (`platform.appGenerator.modelId`). It lists the
enabled chat models; **Automatic (recommended)** names the model it currently picks for an
administrator: the standard chat model. A chosen model is used only for authors whose groups may
use it; everyone else gets the automatic choice among the models they may use. A chosen model that
was later disabled or deleted is marked **(not available)**, and drafts use the automatic choice
until you pick another one. The setting is saved with **Save Changes**.

Below the switch **Investigation workspace**, while it is on, are the settings for cases: how long
they are kept, how many runs work at the same time, and which models may read them. See
[Investigation workspace](investigations.md#settings).

The model for drafts also answers **Improve with AI** on the instructions and, with the preview switch
**Change apps in a conversation** on, the conversation view of the app editor (see
[Build your first app](app-quickstart.md#change-the-app-in-a-conversation-preview)). Each request is
a model call counted against the usage limit of the person who asked; a person can send 60 such
requests per hour, apart from the 30 drafts.

![Platform features with preview toggles](assets/screenshots/admin-features.png)

---

## Scheduled Tasks

**Observability → Scheduled Tasks** shows whether the feature is running (feature flag, chat history, platform switch), sets the limits — tasks per user, shortest interval, concurrent runs, catch-up window, approval timeout, retention — and lists every user's tasks with owner, schedule, status, last run and failures. Admins can pause, disable or delete a task; its **Runs** link opens [Runs](#runs) filtered to the runs of all scheduled tasks of the task's owner (the page has no filter for one task; skipped and missed runs are not listed). A run always acts as its owner. Who may create tasks is the **Scheduled tasks** permission of a group.

![Admin scheduled tasks: status, limits and all tasks](assets/screenshots/admin-scheduled-tasks.png)

See [Scheduled Tasks](scheduled-tasks.md).

## Workflows That Run by Themselves

**AI Workspace → Workflows** lists under **Runs by themselves** every schedule and webhook of every workflow, personal ones included: whom each runs as, its next run, its last outcome and whether it is paused and why. **Pause** stops a trigger until you select **Resume**. Schedules and webhooks are set under **When it runs** in the workflow editor. See [Workflows → When a workflow runs by itself](workflows.md#when-a-workflow-runs-by-itself).

## Runs

**Observability → Runs** (`/admin/runs`) lists every run on the server that waits to start, runs, waits for an answer or has ended: workflow runs, the runs of scheduled tasks, and the answers of stored chats while `platform.runs.chatJobs` is on (the default). Each row shows whom the run runs as, its chat or task, its kind, its state, when it started, how long it took or runs so far, and its last sign of life; never what was written. Each page of the list is sorted newest first, but the pages are not in time order: filter (kind, state, user ID, only runs that need attention, only runs that failed or are stuck) and go through every page to find a run. The filters are kept in the address.

**Show details** opens a panel that says, in plain words, which server process picked the run up, until when it is reserved for it, how often it was started, whom it runs as and its model. **Stop run…** stops a run after a confirmation. The **Unattended runs** card pauses the runs of scheduled tasks before an upgrade or during an incident, with a drain time for the runs that are running, and resumes them; both ask first, and the pause stays on after a restart. Every stop, pause and resume is in the audit log.

Workflow runs of the legacy engine have their own page, **Workflow runs (old engine)**, linked from the top of the Runs page.

See [Background Runs](background-runs.md#stopping-a-run-and-pausing-before-an-upgrade).

---

## Voice Input

**Platform → Voice Input** configures speech for the whole platform:

- **Voice input (microphone button)** — the speech recognition service (the browser, Azure Speech, or a streaming transcription model such as vLLM Realtime enabled under **Models**) and the transcription model for recordings and audio/video uploads. Apps follow the defaults unless they choose a service or model of their own.
- **Azure Speech** — endpoint and key, with **Test connection**.
- **Read aloud (text-to-speech)** — the play button on chat messages and its model, with a test field.
- **Voice mode (preview)** — the spoken conversation with an app: switch, default for apps, text-to-speech model, listening style, pause length, interrupting, reasoning effort, longest session, voice style instruction and a **Try it** button. Needs the **Voice Mode** preview feature under Features. See [Voice Mode](microphone-feature.md#voice-mode-spoken-conversation).
- **Test voice input** — microphone check, live dictation and a record-and-transcribe test, run in your own browser against the saved configuration.

<p align="center">
  <img src="assets/screenshots/admin-voice-input.png" alt="Voice input defaults and vLLM realtime settings" width="49%">
  <img src="assets/screenshots/admin-voice-input-test.png" alt="Read aloud settings and the voice input test panel" width="49%">
</p>

See [Realtime Voice & Transcription](voice-transcription.md) and [Read Aloud](text-to-speech.md).

---

## UI Customization

**Customization → UI Customization** has six tabs: **Branding** (the product name, tagline, logo, favicon and the PWA settings), **Navigation** (header links and color, footer), **Start & apps page**, **Theme & styles**, **Error pages** and **Assets** (uploads). A dot on a tab marks unsaved changes; one Save bar at the bottom saves them all. The first-visit disclaimer has its own page, **Customization → Disclaimer**. On **Start Page** you choose what `/` opens, whether users are greeted by name, the heading and subtitle, the default app whose chat input appears on the start page, the featured apps and how many app shortcuts the start page and the sidebar show. See [UI Configuration → Start Page](ui.md#start-page-configuration).

![UI customization: start page configuration](assets/screenshots/admin-ui-start-page.png)

---

## Short Links

**Customization → Short Links** lists every short link (`/s/<code>`): who created it, how often it was opened and when it expires. **Copy link** copies the full address and **Test link** opens it; both include the base path when iHub runs under one (`https://host/ihub/s/<code>`).

To create a link, click **Add New Link**:

1. **Code**: leave it empty for a random code, or type your own.
2. **App**: the app the link opens, or **Path** for another page on this server (`/pages/faq`).
3. **Params (JSON)**: settings passed to the app, for example `{ "prefill": "Summarize this", "send": "true" }` to prefill the chat input and send it. Keep **Include Params** ticked; untick it to keep the params on the link without adding them.
4. **Redirect URL**: leave it empty to open the app or path above. Fill it in only for a fixed target, such as a page on an allowed external host.
5. **Opens:** shows where the link leads before you save.

Editing a link works the same way: a new app, path or params change where the link leads, unless a fixed **Redirect URL** is set. Under a base path, opening `/ihub/s/<code>` redirects to `/ihub/apps/…`. Links to other websites need their host on the SSRF allowlist, see [Platform → shortLinks](platform.md#shortlinks).

---

## Usage Reports

**Observability → Usage Reports** (`/admin/usage`) shows requests, tokens, errors and latency of
every model call — chats, agents, workflows, scheduled tasks, the Inference API, magic prompts and
system work — over one time range (today, 24 hours, 7/30/90 days, 12 months or custom) shared by
every tab and kept in the URL:

- **Overview** — KPI cards with the change against the previous period, usage over time (tokens or
  requests), top models and apps.
- **Breakdown** — per user, group, app, model, provider or surface, sortable, with per-model
  sub-rows, table CSV and the raw records export.
- **Reliability** — error rate over time, errors by code and provider, latency per model.
- **Requests** — the request log of individual calls with a details drawer (metadata only).
- **Limits & quotas** — who is near a budget (see [Usage Limits](usage-limits.md)); the budgets are set under **Platform → Limits & retention**.

![Usage reports overview](assets/screenshots/admin-usage.png)

**How tokens are counted.** Input tokens are the whole input of a model call, including tokens the
provider served from its prompt cache; output tokens are the whole output, including reasoning
("thinking") tokens. This holds for every provider, so numbers compare across models. The provider's
own counts are used whenever it reports them; a call that failed or was stopped before the provider
answered is counted with a local estimate.

**Prompt caching.** Cached input is shown next to input everywhere: as a KPI card with the cache
hit rate, as its own layer of the token chart, and as a column of the breakdown. Whether iHub marks
prompts for the cache is a per-model switch (see [Models → Prompt Caching](models.md#prompt-caching)).
What each provider reports:

| Provider (adapter) | Cached input | Cache writes | Reasoning |
| --- | --- | --- | --- |
| Anthropic | yes | yes | — (included in output) |
| Bedrock (Converse) | yes | yes | — |
| OpenAI Chat Completions, OpenAI Responses | yes | — (automatic, no write charge) | yes |
| Google Gemini | yes | — | yes |
| vLLM / local OpenAI-compatible | when the server reports `prompt_tokens_details` | — | when reported |
| Mistral | when reported | — | — |
| iAssistant | no usage reported | — | — |

What is recorded, the tracking modes, storage, retention and the API are described in
[Usage Reporting](usage-reporting.md).

---

## System Resources

**Observability → System Resources** (`/admin/system-resources`) shows how much CPU, memory and disk space this installation uses. It is meant for single-host installations — one server or one container, with or without several workers. Deployments with several replicas should use [Telemetry & Observability](telemetry.md) instead, since each replica has its own disk.

The page refreshes every 15 seconds while it is open.

![System resources: disk space, host and server processes](assets/screenshots/admin-system-resources.png)

**Disk space.** One entry per filesystem that holds a directory iHub writes to: the contents directory, its `data` and `uploads` directories, the log directory (when file logging is on) and the operating system's temp directory. Directories on the same disk share one entry, which lists them. Each entry shows free and total space and a status:

| Status | When |
|--------|------|
| **OK** | less than 80 % used |
| **Running low** | 80 % used or more |
| **Critical** | 90 % used or more |

The percentage is computed like `df`: space reserved for the root user counts as neither used nor free.

**Host.** Memory used and total, CPU utilisation, core count, load average, uptime, operating system and Node.js version. Inside a container, memory is measured against the container's memory limit, and a container CPU limit (cgroup `cpu.max`) is shown next to the core count.

**Server processes.** One row per process:

- **Server** — the single process when `WORKERS=1`.
- **Primary** and **Worker 0 … N-1** — in cluster mode. The worker that answered the request is marked *served this page*; it asks the others over the cluster's internal message bus. A worker that does not answer within 1.5 seconds is shown as *did not respond* (restarting, stuck or overloaded).

For each process: CPU (percent of one core, averaged over the last five seconds), resident memory (RSS), V8 heap used and heap limit, event-loop delay (mean and maximum over the last five seconds) and uptime.

The page is hidden, together with the other system pages, when `admin.pages.system` is `false` in `platform.json`. The data comes from `GET /api/admin/system/resources` (admin only).

**Project knowledge.** Below the processes, the page shows the project working set (projects used by a chat turn or knowledge tool in the last 5, 15 and 60 minutes, counted once across all workers, with their text size and the index memory it needs) next to the search-index cache (hit rate, hits, misses, evictions, cached indexes). It warns when the projects of the last 15 minutes hold more text than one worker's cache, since every worker keeps its own cache. Use it to judge whether the cache is large enough.

The response also carries what the knowledge search-index cache has to hold, so operators can size it from data and load tests can report the hit rate: `workingSet.windows` (per 5, 15 and 60 minutes: `projects` used by a chat turn or knowledge tool, and their text `chars`, as a union over all workers), `knowledge.indexCache` (entries, characters, hits, misses, evictions, builds and `hitRate`, added up over the processes) and `processes[].indexCache` (the same for one process, with build time average and maximum and the cache limits). These fields are additive; the metrics are also exported as `ihub.projects.active*` and `ihub.knowledge.index.*` (see [Telemetry](telemetry.md#metrics)).

### Low-disk warnings

Nobody may open the admin UI for weeks on a small installation, so a full disk is reported in two more places:

- **Server log.** Every five minutes the server checks the same directories. When a disk crosses a threshold it logs one line from the `StorageMonitor` component: `warn` at 80 % used, `error` at 90 %. While the disk stays there, the line is repeated once an hour. When usage drops back below 80 %, an `info` line says so. Nothing is logged while disks are fine. In cluster mode only one process (worker 0) runs the check, so each event is logged once. Example:

  ```text
  [warn] [StorageMonitor] Disk space running low on the volume holding contents, data, uploads, temp: 3.1 GB free of 20.0 GB (84.5% used)
  ```

  JSON logs carry the numbers as fields (`status`, `usedPercent`, `availableBytes`, `totalBytes`, `paths`), so a log shipper can alert on `component = StorageMonitor` and `level >= warn`.

- **Admin banner.** Every admin page shows an amber (running low) or red (critical) banner above its content, re-checked every five minutes. **Dismiss** hides it for the browser session. A dismissed *running low* banner comes back if the disk turns critical. Content admins don't see it, and the System Resources page shows its own, more detailed alert instead. The banner reads `GET /api/admin/system/storage` (admin only).

---

## Audit Log

Go to **Observability → Audit Log** to see a complete record of all admin actions.

The date filter works in **whole days**: `from` and `to` select calendar days (UTC), and there is no
time-of-day cutoff. The default view covers today and yesterday — not a rolling 24 hours — so the
table is not near-empty just after midnight. Widen or narrow it with the date inputs or the
quick-filter chips.

### Retention and privacy

The chip next to the page title shows how long entries are kept. These settings live in
`platform.json` under `audit`:

| Key | Default | Where to change it |
|-----|---------|--------------------|
| `audit.retentionDays` | `365` | `platform.json` only |
| `audit.cleanupEnabled` | `true` | `platform.json` only |
| `audit.includeEmail` | `false` (email-shaped identifiers masked) | `platform.json` only |
| `audit.verbosity` | `metadata` | `platform.json` only |
| `audit.anonymizeIp` | `off` | **Observability → Logging → PII & Privacy** |

### Filtering

Actor, resource, action, result and source are **checkbox lists**. Open one and you get every value that actually occurs in the selected date range, each with the number of entries behind it — so when logins dominate the log you can see `login — 794` and untick exactly that. **Select all** and **Select none** are one click each, and lists longer than ten values get a type-ahead box.

The option lists come from the log itself, not from a fixed vocabulary, so resource types added by a new release (or derived from a request path) show up on their own. Counts and options are computed over the **date range only** — unticking a value never makes its checkbox disappear.

**Free-text search:** the search box matches the summary, resource ID, IP, request ID and actor name of every entry in the date range, plus the identity-provider group names a sign-in recorded (so an Entra group id finds who signed in with it). It is a plain substring match, case-insensitive.

**Quick filters:** one-click chips for **Today** / **Today & yesterday** / **Last 7 days** / **Last 30 days**, **Hide sign-ins** (drops `login` and `logout`), and **Failures only**. **Clear all filters** appears whenever any filter is active.

**Long summaries:** the summary cell has a show-more/show-less toggle. The CSV export always reflects the filters currently on screen.

### Entry details

Click a row, or its eye icon, to open the entry in a side panel: actor, action, result, resource, source, IP, request ID, the user's effective groups, and the raw JSON record.

**Groups at sign-in.** For a sign-in through OIDC (for example Entra ID), LDAP or NTLM, the panel also shows where the user's groups came from:

| Section | Content |
| --- | --- |
| **Groups from the identity provider** | Each group the provider sent (token claim, or the directory for LDAP/NTLM) and the iHub groups it maps to through the `mappings` in `groups.json` — or **Not mapped** |
| **Assigned manually** | The user's groups from **Users** (`internalGroups`) |
| **Added automatically** | Effective groups explained by neither, such as `authenticated` or the provider's default groups |

This is a snapshot of that sign-in; a change in the identity provider shows up with the next sign-in. Up to 200 provider groups are recorded per sign-in, with the total. It is display only: authorization keeps using the groups of the current session, and nothing is written to `users.json`. Proxy and Teams authentication record no sign-in entry and so show no breakdown.

### URL-persisted filters

All filter state lives in the URL, so a filtered view can be bookmarked or shared. Each field has two parameters: the include set and an `Exclude` set subtracted from it. `*` means "every value".

| URL | Result |
| --- | --- |
| *(no parameter)* | everything — the default |
| `?action=create,update` | only those two |
| `?actionExclude=login,logout` | everything except those two |
| `?actionExclude=*` | nothing — the "select none" state |
| `?action=*&actionExclude=login` | everything except login |
| `?resource=app&resourceExclude=app` | nothing — exclusion wins on a value in both sets |

The checkbox lists write the **exclusion** form for a partial selection, so a value introduced by a later release stays visible in a bookmarked view instead of being silently filtered out. The inclusion form keeps working for links you already have and for anyone pinning an exact set by hand.

`resource`, `action`, `result` and `source` accept comma-separated (`?action=a,b`) and repeated (`?action=a&action=b`) parameters alike. `actor` accepts repeated parameters only and is never split on commas, because a username can legitimately contain one (`Doe, John`).

---

## Change History

The app, model, prompt and project editors have a **History** button in the page header.

Opening the history drawer shows:
- A list of every saved change, with timestamp and the admin who made it
- A before/after diff for each change — only the fields that changed are shown
- Both form edits and raw JSON editor changes are recorded
- **Rollback** restores a saved version after a confirmation

The drawer keeps keyboard focus while it is open: Tab moves only between its controls, and Escape
or the close button closes it and returns focus to the **History** button.

---

## Saving Changes

On an edit page, the bar at the bottom of the screen shows only while you have unsaved changes. It says **You have unsaved changes** and offers **Save Changes** (**Create** on the page of a new item) and **Discard**. **Discard** puts the page back to what is saved. When there is nothing to save, there is no bar.

The bar is on the edit pages of apps, groups, users, models, prompts, agents, agent inboxes, workflows, document templates, providers, short links, OAuth clients, CIMD clients, custom pages and skills, and on **UI Customization**, **Disclaimer** and **Artifacts**. The settings pages **Authentication**, **Features**, **Feedback**, **Chat History**, **Localization**, **Telemetry**, **Voice Input**, **MCP Gateway**, **OAuth Server**, **Nextcloud Embed**, **Browser Extension**, **Copilot Agent** and **Office Integration** use it too.

Pages and cards with several independent sections have one bar for the whole page, not one Save per section: **Security** (SSL, cookies, CORS, proxy, rate limits, SSRF and tool approval), **Logging** (logging, authentication debugging and privacy), the EU AI Act cards (AI notice, acknowledgement, provenance), **Scheduled Tasks**, the **Integration Builder**, the **Installation** page of an integration (its **Settings** tab, the approval defaults and the instructions for the model on **Overview**), the visual workflow editor, a new project, and the cards embedded in a list page (usage limits, LLM timeouts, project sharing, personal apps, user prompts and skills). **Save** stores every section with changes, in the order of the page, and stops at the first one that fails; the sections already stored stay stored, and a second **Save** sends only the rest. **Discard** puts every section back to what is saved. A section with a refused value (for example a number out of range) is not blocked by a greyed-out button: **Save** says what is wrong in the bar.

- An item made from a template or a copy can be created at once; the bar is there as the page opens.
- A refused save (for example a missing field or a taken ID) keeps your changes and the bar, and says what is wrong.
- On a settings page, a refused save is also named in the bar itself, so you see it without scrolling to the top.
- After a refused save the bar stays even if you put the field back to its stored value: the save may have reached the server and only its answer been lost, so you can send the value again or **Discard**. An edit made while a save is running stays unsaved and keeps the bar.
- **Localization** saves the default language with the bar; the translation overrides below it keep their own **Save**, **Cancel** and **Reset** for each text.
- **Save** and the Enter key run the same checks as before; a page with invalid JSON in its JSON mode does not save it.

## Unsaved Changes

When you have changed something on an admin page and not saved it, leaving the page asks first. A **Leave without saving?** dialog offers **Stay**, which keeps you on the page with your changes, and **Discard changes**, which leaves and drops them. It appears when you:

- click a sidebar entry, a breadcrumb or any other link to another page,
- use a page's own Back button (for example in the visual workflow editor),
- use the browser's Back or Forward button.

Closing or reloading the browser tab shows the browser's own warning instead.

Some things never ask:

- Switching a tab or a filter that stays on the same page, such as the tabs of **UI Customization**.
- A page that is still loading, or whose settings could not be loaded: there is nothing of yours to lose.
- Saving and then leaving.

On pages with several sections, such as **Security**, every section with unsaved changes is marked with **Unsaved changes** next to its heading and a dot in the section list, and one dialog covers them all. On an integration's page, edits on the **Settings** tab are kept when you switch to another tab of the same page and come back; leaving the page asks first. The same holds for the settings of **Personal apps** (**Apps**), **User prompts** (**Prompts**) and **User skills** (**Skills**): the tab stays open in the background, and the bar at the bottom still shows the unsaved changes and can save them from the other tab. The settings cards on **Providers** (LLM timeouts) and **Projects** (sharing) ask before you leave the page too.

A few places do not ask: forms in dialogs (such as installing an integration or editing a credential, which keep their own **Save**), and the **Variables** tab on **Prompts**, which asks when you leave the page but not when you switch tabs.

### When someone else saved first

**Authentication**, **MCP gateway**, **UI Customization**, **Localization** and the global prompt
variables on **Prompts** remember which version of the settings they loaded. Each page checks its
save against its own loaded version only; another page or card that reads the same settings later
does not change it. If another administrator, another browser tab or a script saved the same
settings after you opened the page, your save is refused and a dialog says **This changed since
you opened it**. Nothing was saved, and your edits are still on the page:

- **Close** (also Escape or a click outside the dialog) only closes it. Your edits stay, nothing
  is overwritten, and your next save is refused again with the same dialog. Use it to copy your
  edits somewhere before you reload, or to check **History** first.
- **Reload and discard my changes** loads the current settings; make your changes again and save.
- **Keep my changes and overwrite on next save** closes the dialog and keeps your edits. Your next
  save goes through and replaces the newer version, including what the other person changed in
  the settings this page saves. Check **History** first if you are not sure what that was. Only
  this button overwrites; the dialog never chooses it for you.

Other settings pages (Telemetry, Voice Input, Feedback, Logging, the AI notice and
acknowledgement cards, OAuth) read the current settings right before they save, so they are not
protected this way: a change someone else made to the same settings while your page was open is
replaced by your save. Settings stored elsewhere are kept.

A few settings save only their own field and are never refused: the onboarding switch on
**Advanced**, the **Cookies** and **Tool approval** cards on **Security**, the **Provenance**
settings on **EU AI Act**, and **Save Privacy Settings** on **Logging**, which saves only the IP
anonymization and leaves other unsaved logging changes unsaved. Saving **UI Customization** never
removes content pages created under **Pages** in the meantime, and creating a page while UI
Customization is open does not make its save fail.

---

## Errors in a form

The forms for models, prompts, groups and users open without errors, also when they are blank.

- A field says what is missing or wrong once you leave it or change it, as a short instruction in the admin language ("Enter an ID.", "Enter a username.").
- The first click on save lists every open point in one summary at the top of the form. The summary takes the focus and lists the fields in the order they appear in the form; each entry jumps to its field.
- Screen readers announce only the summary. A field's own message is read with the field (it describes the input), so a failed save is not read out as several alerts at once.
- An ID that another model, prompt or group already uses is reported at the ID field while you type.
- If the server refuses a save for another reason, the message appears above the form and your edits stay.

## When a page can't load

If a settings page cannot load what it edits — the server is busy ("Too many requests"), restarting, or unreachable — the page keeps its title but shows **Couldn't load …** with the reason and **Nothing was changed.** instead of the form. There is no Save button until the settings have loaded, so a failed load can never save default values over your configuration.

- **Retry** loads again in place; the rest of the page and your browser tab stay as they are. After "Too many requests", Retry counts down (**Retry in 12 s**) until the server accepts requests again.
- **You can't view …** means your account has no access to that page; Retry is not offered.
- On pages with several independent sections, such as **Security**, only the section that failed shows the message; the others stay usable.
- On **Authentication**, the group list and the JSON schema are optional: if only they fail, the form still appears, with less help in the group picker and the JSON view.

Dialogs with a form, such as **Install integration** and **Add an existing key** (EU AI Act), ask **Discard changes?** when you press Escape, the ✕ or Cancel after typing something; **Keep editing** returns to the form. A click beside such a dialog does nothing while it holds input. When one dialog opens over another, Escape closes only the top one.

---

## Confirmations

Actions that remove something, change what every user sees or replace stored data ask first. The dialog names the item and what will happen, and its button names the action (**Delete**, **Disable All**, **Import and replace**), never just "OK". Cancel has the focus when the dialog opens, and Escape cancels. If the action fails, the error appears in the dialog, which stays open so you can try again or cancel.

| Action | What the dialog tells you |
| --- | --- |
| Delete an app, model, prompt, provider, skill, workflow, asset or TTS voice | The type and name of the item |
| Delete a credential | Which installed integrations use it and will stop working (tools, MCP servers and sign-in settings that reference it are not checked) |
| Delete a marketplace registry | Its name; a registry that ships with iHub (**iHub Official Marketplace**) also asks you to type its id, because it has no "restore default" |
| **Publish all** / **Unpublish all** on Apps (**Publish shown** / **Unpublish shown** while a search or filter narrows the list) | Every app that changes, by name. Only the listed apps are changed |
| **Enable All** / **Disable All** on Models and Prompts | How many items change and their names. **Disable All** on Models also clears the default model; when models are enabled again, the first chat model in the list becomes the default |
| Change the usage **Tracking mode** | What the new mode records; it applies to usage records written from then on |
| **Run cleanup now** (Audit Log) | The cut-off date; older audit log files are deleted for good |
| **Trigger Force Refresh** (Advanced) | Every browser clears its cached files and reloads the next time iHub is loaded in it |
| **Rotate Secret** (OAuth client) | The client's name; the new secret then appears once in a dialog with **Copy**. If you close it without copying, it asks once more |
| **Import Configuration** (Backup & Restore) | See [Backup & Restore](#backup--restore) |

Where you have to type a value to confirm, it is shown next to the field with a **Copy** button; pasting it is fine. The value must match exactly (capital letters count).

---

## Backup & Restore

Go to **Platform → Backup & Restore** to save the platform to a ZIP file and to restore it.

![The parts of a backup: configuration, user accounts, keys, usage and logs are selected; chats, files and other content are locked](assets/screenshots/backup-sections.png)

**Export:** Select what goes into the backup, then select **Export Configuration**. The filename includes the current timestamp.

| Part | `include` | What it holds |
| --- | --- | --- |
| **Configuration** | `configuration` | Settings, groups, apps, models, prompts, workflows, skills, pages, uploaded fonts and the look of the platform |
| **User accounts** | `users` | Names, groups, password hashes and last active days |
| **Keys** | `keys` | The encryption key and the sign-in keys. Another server needs them to read the stored passwords and API keys of the configuration |
| **Usage and logs** | `logs` | Usage figures, the audit log and the history of settings changes |
| **Chats, files and other content** | `content` | Everything people wrote or made: chats, runs, files, projects, personal apps and agents, ratings. Also every folder in `contents` that iHub does not know |

- Only members of the [Governance group](governance.md) can include **Chats, files and other content**.
- A restore by somebody outside the group is refused when it changes the password, email or account of a group member. Join the group first, or remove the person from it.
- A complete backup for disaster recovery needs all five parts. Without the keys, encrypted files and secrets cannot be read on a new server.
- A script calls `GET /api/admin/backup/export?include=configuration,users,keys,logs`. Without `include`, iHub exports everything, or returns `403` when the caller is not in the Governance group. It never leaves a part out silently.
- No part holds the files of [document translations](document-translation.md) or the earlier backups in `.backups`.
- The import page takes files up to 100 MB. For a large installation, back up the `contents` folder with the tools of your server.

> **Store the export like a key.** The ZIP is not encrypted. With the part **Keys** and **User accounts**, it contains the encryption key for stored secrets (`.encryption-key`), the JWT signing keys (`.jwt-private-key.pem`, `.jwt-secret`) and the users' password hashes (`config/users.json`). Anyone who has the file can decrypt every stored secret and create valid sign-in tokens. Keep it where only administrators can read it and delete copies you no longer need. The page shows the same warning.

**Import:**

1. Select **Import Configuration** and choose a previously exported ZIP. Choosing the file uploads nothing yet.
2. A dialog names the file and its size, says that what the file contains is replaced, and that the current contents are kept as a pre-import copy in `contents/.backups`.
3. Type the address of this server (shown in the dialog, for example `ihub.example.com`) and select **Import and replace**. Cancel or Escape leaves everything as it is.

The import replaces the parts the file holds and leaves the others as they are. After restoring only the configuration, for example, your users and chats are still there. A backup made by an earlier version holds everything and replaces everything.

If the import fails, the dialog stays open and its error says what happened to the current configuration. After an import, the server applies any pending configuration migrations automatically. Users, passwords and keys come from the file, so you may have to sign in again.

The replaced files are kept in `contents/.backups/<timestamp>/`; the three newest backups are kept and older ones are removed. `.backups` is never exported and never restored from an archive. Only one import runs at a time; a second one started meanwhile is refused and can be retried once the first has finished.

To roll back an import, the simplest way is to import a ZIP exported before it. To restore a backup folder by hand instead:

1. Stop every iHub server instance (all containers or pods), so nothing writes to `contents/` meanwhile.
2. Move the current entries of `contents/` aside, except `.backups`, so that nothing the import added stays behind. After an import of only some parts, move aside only the files of those parts. Copying the backup over them would merge the two configurations.
3. Move the entries of `contents/.backups/<timestamp>/` into `contents/`, including hidden files such as `.encryption-key` and `.migration-history.json`.
4. Start the servers again.

The import replaces the files *inside* `contents/` rather than the folder itself, so it works when `contents/` is a mounted volume (Docker, Kubernetes). It needs write access to `contents/` and room for a second copy of the configuration on the same volume. Do not mount separate volumes on folders *inside* `contents/` (such as `contents/data`): those cannot be replaced, and the import stops with an error naming the cause.

---

## Security Settings

Go to **Platform → Security** to manage:
- **SSL / TLS** — certificate checks you relax for listed hosts
- **Cookies** — the Secure flag
- **CORS** — allowed origins for cross-origin API requests
- **Rate Limits**
- **SSRF Allowlist**
- **Tool approval**
- **Outbound Proxy**
- **Value Encryption** — encrypt a plaintext secret for use in configuration files

---

## Updates

Go to **Platform → Updates** to:
- See the current installed version
- See whether a newer version is available (checked when the page opens)
- Apply an update (binary installations only)
- Roll back to the previous version if needed

---

## Keyboard Shortcut Reference

| Shortcut | Action |
|----------|--------|
| `g` `a` | Go to Apps |
| `g` `m` | Go to Models |
| `g` `p` | Go to Prompts |
| `g` `u` | Go to Users |
| `g` `g` | Go to Groups |
| `g` `j` | Go to Projects |
| `g` `l` | Go to Audit Log |
| `?` | Show shortcut cheatsheet |
| `Cmd+K` / `Ctrl+K` | Open command palette |
| `Cmd+S` / `Ctrl+S` | Save (in the app editor) |

## Next steps

- [Apps](apps.md) — what the app editor fields do.
- [Models](models.md) — connect and manage language models.
- [Authentication Quick Start](AUTHENTICATION_QUICK_START.md) — set up how users sign in.
- [Usage Reporting](usage-reporting.md) — read the usage reports.
- [Troubleshooting](troubleshooting.md) — fix common problems.
