# Fixes — 5.7.1

## Chat: attaching more files no longer duplicates the first ones

**For:** users

When you selected files, confirmed, and then opened the file dialog again to add more, the first
files were attached twice. For example, 5 files plus 2 more gave 12 attachments instead of 7. Now
iHub adds only the newly selected files. Files picked from cloud storage stay attached next to
local files.

## Chat: uploaded pictures keep their original file

**For:** users

Every picture you attached was converted to JPEG in the browser. This removed the provenance data
in it (C2PA, XMP) and part of an invisible watermark such as SynthID. You noticed it, for example,
when you uploaded a generated image again to edit it. Now iHub sends a JPEG, PNG, WebP or GIF
unchanged when it is within the resize limit and smaller than 4 MB. Larger pictures are still
resized, and other types are still converted.

## Chat: rating an answer works again

**For:** users

When you sent a star rating or a comment under an answer, nothing was saved and you saw this
message:

> Some of the entered data is not valid

Ratings and comments are saved again. A rating of an iAssistant answer is still passed on to
iFinder, for the answer you rated. Ratings of iAssistant answers given before this update are
stored, but not passed on to iFinder.

**For developers:** `POST /api/feedback` ignores `conversationId` and `ifinderMessageId` in the
request body. The server works them out itself.

## Chat: Share is offered when you open a file from the answer

**For:** users

When you opened a generated picture or file from the answer that had just made it, the viewer had
no **Share**. It appeared only when you opened the same file from **Files**. Now the viewer offers
**Share** wherever sharing is allowed. If the file is still being saved to the chat, the viewer
says so, and **Share** works a moment later.

## Sharing: shared chats and files get a name people recognise

**For:** users

A shared link showed an empty or technical title in the browser tab, link preview, **Shared with
me** and your list of links. Now a shared chat is named after the chat, or after its first
question if it has no title. A shared file is named after the chat and the file, for example
"Bakery landing page – page.html". Links created before this version keep their title.

## Chat: your messages keep their line breaks

**For:** users

A long, structured message with headings, lists, indented code or blank lines appeared as one
run-on line in your message bubble. Now your messages keep their line breaks and indentation, even
when a file or image is attached. The model always received the text with its structure; only the
display was wrong.

![A chat message with a numbered list, indented sub-items and blank lines, shown as written](../../assets/screenshots/releases/chat-message-line-breaks.png)

## Chat: the paper clip shows for apps with web search

**For:** users

On a desktop, an app whose only quick action was file upload showed no paper clip when it also
offered web search. The paper clip appeared only when magic prompt was turned on. The browser
extension's side panel had the same problem when it was opened wide. Now the paper clip shows in
both cases.

## Chat: a skill used several times shows once above the answer

**For:** users

When a skill was activated more than once in an answer, its icon appeared once per activation
above the answer. This happened when you started it with `/name` and the model loaded it again, or
when the model loaded it in several rounds. Now each skill appears there once, in old answers too.
The answer's thought chain still lists every activation in order. It says whether you started the
skill or the model loaded it.

## Chat: skill files load when the assistant names only the file

**For:** users

Sometimes the assistant read a file of a skill and named only the file. The read then failed with
this message, and the assistant went on without the file:

> skill_name and file_path parameters are required

An example is the pattern guide of the **web_artifacts** skill. Now iHub finds the skill from the
file's path: first among the skills active in the chat, then among those the app offers. Only when
two skills have a file of that name must the assistant say which one it means.

## Chat: the Sources panel opens once

**For:** users

On phones, the backdrop behind the **Sources** panel was darker than intended, and screen readers
found two identical **Sources** dialogs. The panel had opened twice, once on top of the other. Now
it opens once.

## Chat: answers from connected systems get the right badge

**For:** users

Answers built from an MCP server, a remote agent or an integration such as a people directory were
badged "Based on AI knowledge". A Jira search was badged "Based on web search". Now these answers
show "Based on connected systems".

- Web search engines (Brave, Qwant, STAAN) keep "Based on web search". iFinder keeps "Based on
  iFinder documents".
- A call that only returned an error does not count. iHub's own tools, such as asking you a
  question or scheduled tasks, do not count either.

## Web search: answers no longer end with a second list of sources

**For:** users · admins

Some models ended web search answers with their own **Sources:** or **Quellen:** list, so sources
showed twice. Now iHub asks models to cite each source in the text. If a model still adds a list,
the answer hides it; **Copy** and exports keep it.

**For admins:** the upgrade updates the **Web Chat** prompt unless you changed it. In your own
prompt, do not ask for a list of sources.

**Learn more:** [Web tools → Sources and citations](../../web-tools.md#sources-and-citations)

## Workflows: a run that can never finish now fails

**For:** users

A workflow run whose remaining steps could never start stayed in **Running** forever, without a
message. An example is a step that depends on a step that is not part of the workflow. Now the run
ends as **Failed**, with a "Workflow deadlocked" error that names the blocked steps.

## Scheduled tasks: Schedule this keeps the chat's tools

**For:** users

**Schedule this** on a chat message opened the task form with the chat's iFinder and MCP server
tools turned off. Saving the task then failed with this message:

> The app does not offer: iFinder

Now the form turns on exactly the tools the chat had on, and saves them. If the chat had every tool
on, the task keeps the app's defaults.

## Documents: wide tables in generated PDFs fit the page

**For:** users

In generated PDFs, tables with many columns or a long word such as a URL ran off the page. The
last columns were cut off. Now every table fits the page. Columns share the width by the amount of
text. A wide table uses tighter padding first, then a smaller font, down to 6.5 pt. A word too
long for its column breaks inside it. Column widths that a model sets are kept.

## Projects: long HTML files keep their structure to the end

**For:** users

An HTML file in a project that was longer than 400,000 characters lost its links and structure
after that point. Now it keeps headings, lists, tables and links to its end. iHub cuts the text
only at the project's limit.

Project web pages and HTML files now use the same page reader as web search, so a page reads the
same wherever you open it. A host that blocks automated access is remembered for the chat that hit
it, not for every project web page at once.

## Projects: iFinder documents with several titles can be added

**For:** users

In a project's **Add item** dialog, selecting **Add** did nothing for an iFinder document with
more than one title. Now the dialog shows the document's first title, names the item after it, and
adds the document.

## iFinder search: a search with no hits is retried with fewer words

**For:** users · admins

When an iFinder search found nothing, the model often searched again with more words, which found
nothing either. Now the model widens the search: it drops words, tries synonyms or the other
language (German or English), or joins alternatives with OR. To narrow a result, it uses filters,
phrases or AND.

**For admins:** the upgrade updates the **iFinder Search** prompt if it is still the shipped one. A
changed prompt stays as it is, and the upgrade log names it.

## Sign-in: a failed single sign-on shows a message

**For:** users

When a sign-in at the identity provider failed, the browser came back to the login screen without
a word. The provider button seemed to do nothing. Now the login screen says:

> Sign-in did not complete. Please try again. If it keeps failing, contact your administrator.

It no longer sends you straight back to the provider, even with automatic redirect. The reason is
in the server log and the browser console.

## Base path installations: start page chats and the logo work

**For:** users · admins

On an installation under a base path, such as `/ihub`, two things failed:

- A message sent from the start page opened `/ihub/ihub/apps/<app>`, a page that does not exist.
  **Open in App** and links with app settings did the same. Now the chat opens and the message is
  sent.
- A logo address that already started with the base path did not load behind a reverse proxy that
  forwards the prefix. Now it does, and `data:image/…` logos show everywhere.

## Accessibility: keyboard and screen reader fixes in the admin and chat

**For:** users · admins

Drawers, panels, switches and buttons now work with the keyboard and screen readers:

- **Drawers and panels**, such as **History**, take focus, keep Tab inside and close with Escape.
- **Switches** are announced with name and state; many had no name, such as **Enable PWA**.
- The browser extension's "Include page" options are menu entries for the arrow keys.
- **Button names** start with their visible text.

In the workflow editor, **Enabled** now works on the first click for workflows without that
setting.

**Learn more:** [Accessibility](../../accessibility.md)

## Chat: long answers no longer end in a false timeout

**For:** users

Answers that took longer than five minutes, such as an analysis of a large website, stopped with
this message, although iHub went on and finished them:

> Request timed out. The operation may have taken longer than expected.

The chat now checks whether the answer is still running and keeps showing it until it is complete.
A request that really failed still shows the error.

## Chat: answering a question keeps the chat's tools and settings

**For:** users

After you answered a clarifying question, the chat went on with the app's default tools and
settings. An integration you had switched on, such as the website corpus, was gone, and the answer
used other tools. Each message now keeps the chat's tools, model, style, output format, thinking,
web search, image and integration settings. API and MCP callers that send only some settings get
the same.

## Chat: answers no longer go missing on busy servers

**For:** users

On installations that run several server processes, a message sent right after opening a chat
sometimes got no visible answer. The spinner kept turning, and the answer appeared only after a
reload. It happened more often under load: about 1 in 15 answers with 1,250 users and 8 server
processes in a load test. The answer now appears as usual.

## Chat: an empty answer says so and offers Retry

**For:** users

An answer could stay completely blank, so the chat looked stuck after your question. This happened
when a reasoning model stopped right after thinking and wrote no answer. The answer now reads "The
model returned no answer." with a **Retry** button that asks the question again.

## Chat: the context counter includes what the model read

**For:** users

While the model researched, the context counter under the message box did not move. It counted only
the messages in the browser, not the web pages and documents the model read. A long research answer
could reach the model's limit while the counter showed plenty of room. The counter now follows the
real usage while iHub writes. When the answer is done, it shows what the next message will send, and
a reopened chat shows the same figure.

## Chat: links to other sites always open in a new tab

**For:** users

A link to another site could replace iHub in the current tab. This happened in shared chats,
sources, project texts, uploaded files and artifact previews; only live chat answers were reliable.
Links to another host or port now always open in a new tab, also when an answer writes them as raw
HTML. Links within iHub, links to a section of the page and email links stay in the current tab.

## Chat: Mermaid diagrams show in full

**For:** users

Diagrams in chat answers and in the documentation were cut off after 150 pixels. Most of a
flowchart stayed hidden until you opened it in full screen. Diagrams now show at their own height,
up to 70% of the window. Zoom and the full-screen view still show the rest.

## Chat: large files no longer fail on one missing bracket

**For:** users

Asked for a large workbook, presentation, PDF or dashboard, a chat could end without a file. The
model had left out one closing bracket and retried until the chat ran out of room. Now iHub adds a
missing closing bracket and makes the file. Other broken data is refused with the place where it
breaks, so the model can fix that spot. Retries leave out the long data of the earlier attempt.

## Chat: you can switch models before you confirm a model's alert

**For:** users

When the selected model showed an alert, for example for an experimental model, the model selector
under the chat input was locked as well. You had to select **I Understand** before you could pick
another model. Now you can switch to another model right away. Sending stays blocked until you
confirm the alert.

## Chat: reopened chats keep the name of the search provider

**For:** users

After a web search, the activity line named the search provider, for example "Brave Search", only
while the answer was live. A reopened or shared chat lost the name. It now keeps it.

## Chat: an answer based on a page the model opened is marked Web

**For:** users

When the model's only step was to open a page, for example a link you pasted, the answer's footer
said **Model knowledge**. It now says **Web**. A page that could not be opened, or that returned no
text, does not count.

## Chat: skills an app turns on are no longer shown as started by you

**For:** users

A skill that an app turns on by itself was announced as started by you. A skill kept from an earlier
message of the chat was not announced at all. The chat now shows who brought in each skill once the
activity line updates.

## Chat: source cards show the search profile and the document origin

**For:** users

Source cards no longer showed the iFinder search profile a document was found in, such as "Found in
Contracts". They also lost whether a project document was uploaded, picked, linked or written. Both
show again.

## Sources panel: a refused download or email attachment says why

**For:** users

**Download** and **Add to email** in the sources panel showed only "The document could not be
attached to your email." or "…downloaded.", whatever went wrong. The message now adds the cause, for
example "You are not allowed to use this integration." or Outlook's own error. That message means
your groups do not have the iFinder integration, which documents in iAssistant answers need too.

## Projects: HTML files keep only the page's content, not its menus

**For:** users

An HTML file added to a project brought its menus, page trees, breadcrumbs and footers along. On a
saved Confluence page, that was about half of the text, and it ended up in answers. iHub now reads
HTML files like a web page added by URL: it keeps the main content with its headings, lists, tables
and links. This applies to uploads and to files from OneDrive, SharePoint and Google Drive.

## German interface uses the formal address everywhere

**For:** users

When a document could not be attached to a chat, the German messages said "Du hast keinen Zugriff".
Other German texts used *du* as well: the chat input, the empty chat, the feedback dialog, the app
picker, the integration catalog and the answer rating. They now use *Sie*, like the rest of the
German interface. For example, "Wähle eine App" now reads "Wählen Sie eine App".

## Sign-in: Windows sign-in happens once, not on every request

**For:** users · admins

With Windows sign-in (NTLM), every browser request signed in at the domain controller again. A
wrong password locked the Active Directory account within seconds, and a slow domain controller
signed users out. Now only the sign-in page asks for Windows credentials, and a failed sign-in
shows the reason. After the domain controller rejects an account, iHub refuses its attempts for 60
seconds, so they do not count as failed logons.

**Learn more:** [LDAP and NTLM Authentication → Sign-In Flow](../../ldap-ntlm-authentication.md#sign-in-flow)

## Marketplace: skills with reference files install from a registry

**For:** admins

Installing a skill whose catalog entry is a path on the registry, and that lists companion files,
failed with a server error. This affected private registries too. iHub now installs the skill
together with its reference files.

## Admin: saves reach every server process at once

**For:** admins

With several server processes (four by default), a page read right after an admin save often still
showed the old value. A new MCP server with per-user sign-in could show as not connectable; with
one server process, until the next restart. Now a save returns once every process has the change,
within one second.

Enabling, disabling or deleting a model no longer undoes an edit saved a moment earlier.
Integration icons, such as iFinder's, show in the chat picker and **Settings → Integrations**.

## Admin: saving two settings pages at once keeps both

**For:** admins

When two admins saved different settings pages within a fraction of a second, one save was
silently undone. This affected almost every page that stores platform settings, including the
security settings and the first-run setup. Now each page changes only its own section, in one
locked step, so every save is kept.

- The Office add-in, browser extension and Nextcloud embed pages no longer write the values of
  `${ENV}` placeholders into `platform.json`.
- The button that refreshes the client cache no longer loses clicks.

## OAuth: revoking a connection now sticks

**For:** admins

Disconnecting an OAuth client, deleting a user or revoking a client could be undone. A client
renewing its sign-in at that moment still got a new token, valid for 30 days. Now the revoke always
wins: the client gets `invalid_grant`. After a server crash during a renewal, the old token works
again after two minutes.

OAuth consents, agent memory, marketplace installs and stored user tokens no longer lose changes
made at the same moment. Workflow runs are no longer failed or resumed twice when another server
process restarts.

## Admin: the Azure Speech key stays encrypted

**For:** admins

iHub stores the Azure Speech subscription key encrypted in `platform.json`. Saving one of several
admin pages wrote it back as plain text, for example the Office add-in, CORS, SSL, logging, chat
history or usage pages. Now every save of `platform.json` encrypts the key again. A key that was
already written as plain text is encrypted the next time you save one of these pages.

## Admin: cookie settings can be saved again

**For:** admins

**Admin → Security → Cookies** (**Admin → Sicherheit → Cookies**) could not save: the server
refused the change, and would not have stored it either. Now the page saves its settings like
every other platform setting.

## Models: the Gemini API key no longer appears in server logs

**For:** admins

iHub sent the Google Gemini API key as part of the request address. When the provider returned an
error, for example for a used-up quota, the key could end up in the server logs. Now iHub sends the
key in a request header, for chat and for the API key check of the setup wizard. You do not need to
change any settings.

## Admin: the audit log shows each person under one name

**For:** admins

In **Admin → Audit Log**, the **Actor** column showed an internal id such as `user_3633d1e2_…` for
everything but sign-ins. The **Actor** filter listed people twice. Now every entry, old ones
too, shows the user's current display name. Hover over it to see the id; search still finds it.
Select an entry's resource or actor to open its admin page. The CSV export has a new `actorId`
column.

## Integrations: action details are readable and explain themselves

**For:** admins

The details panel of an integration action (**Details** on the integration's page) had no margin.
Its three settings sat side by side, and their labels were cut off. Now the panel has proper
spacing, and the settings are stacked with a one-line explanation each. An introduction says what
an action is and what you control here: what the model is told, how iHub treats the call, and a
test run.

## Admin: the sidebar is fully translated into German

**For:** admins

In the German interface, the admin sidebar showed most section and page names in English, for
example "AI Workspace", "Users" or "Backup & Restore". Now all sections and pages in
the sidebar are in German.

## Integrations: MCP servers over WebSocket follow the SSL whitelist

**For:** admins

Some MCP servers use WebSocket (`wss://`) and a certificate from a private certificate authority.
They failed with this message, even when their host was on the SSL whitelist:

> unable to verify the first certificate

Now WebSocket MCP servers follow **Admin → Security → SSL / TLS** like every other outbound
connection: the **Domain Whitelist**, with **Ignore Invalid SSL Certificates** turned on. Hosts
that are not on the whitelist are still verified.

## Integrations: OpenAPI tools send array parameters as described

**For:** admins · developers

Some APIs refused array query parameters from OpenAPI tools, because iHub always joined the values
with commas. Now iHub sends `form` style arrays as the API description says: repeated by default,
comma-joined with `explode: false`. `spaceDelimited` and `pipeDelimited` arrays are still sent
comma-joined.

**Configure:** a tool can set `openapi.arrayStyle` to `json-list`.

## Models: import from an Azure OpenAI address

**For:** admins

**Import from URL** under **Admin → Models** now accepts the address you copy from Azure, such as
`https://<resource>.openai.azure.com/openai/responses?api-version=…`. iHub reads the model list
from `/openai/v1/models`. Azure calls a model by its deployment name, so the dialog has a
**Deployment name** field for each selected model. If the address has an `api-version` and the API
type is OpenAI Responses, the imported models keep that address.

## Integrations: the iFinder key pair option says what iFinder needs

**For:** admins

The hint under **Sign with the iHub OIDC key pair** suggested that the option works on its own. It
does not: iFinder must first trust iHub as a token issuer, through iHub's JWKS endpoint
(`/.well-known/jwks.json`). Without that, the connection fails with a `401` error. The hint in the
iFinder integration editor and the keyless setup guide now say so.

**Learn more:** [iFinder with OIDC tokens](../../ifinder-oidc-jwt.md)

## Sign-in: the OIDC cookie is marked secure behind an HTTPS proxy

**For:** admins · operators

Behind a reverse proxy that ends HTTPS, the session cookie of an OIDC sign-in had no `Secure`
flag, unless `USE_HTTPS=true` was set. A browser could then send it over plain HTTP. Now the cookie
follows the request protocol (`X-Forwarded-Proto`), like the cookies of all other sign-in methods.

## Web sources: Test and Preview agree on internal hosts

**For:** admins

When you added a web page as a source, **Test** refused an internal host that **Preview** read:

> Access to private/internal addresses is not allowed (host did not resolve to any IP)

Now both follow the same rules. Hosts on the SSL **Domain Whitelist** or the **SSRF Allowlist**
under **Admin → Security** are trusted; redirects are still checked. Short internal names such as
`if-wiki` resolve but still follow the private-address rule. A name nothing can resolve is reported
as "could not be resolved".

## Web page reader: bot protection is reported as such

**For:** admins · users

When a bot-protection service blocked a website, the page reader reported **Authentication
required** and misled admins and the model. Now it reports **Blocked by bot protection** with the
service, such as Cloudflare. The model then stops trying that host and suggests uploading the page.
**Authentication required** appears only when the site asks for a sign-in, and **Access denied**
covers other refusals. The server log records the status, service and reference id. iHub never
gets around bot protection.

## Apps: the app generator creates apps with integrations

**For:** admins

Apps made with **Generate with AI** in the app creation wizard offered no tools: the generator
wrote a `tools` list, which apps no longer have. Now the generator knows the installed
integrations and connects the app to them; it keeps only integrations that exist. The upgrade
updates the stored `app-generator` prompt for this and leaves the rest of an edited prompt alone.

## Admin: OAuth connection counts show again

**For:** admins

**Admin → OAuth** showed no connection count, and a user's page under **Admin → Users** showed no
OAuth connections. Both show them again.

## Pages: the FAQ links to the privacy policy

**For:** admins

The privacy link on the default FAQ page pointed to `/page/privacy`, a page that does not exist.
New installations link to `/pages/privacy`, in English and German. An existing FAQ page keeps its
own text: if you use it, change the link under **Admin → Pages**.

## Admin: two saves at the same time no longer lose a change

**For:** admins

When two admins saved at the same moment, both saw success, but one change silently disappeared.
This affected users, groups, credentials, providers, integrations and configuration files such as
apps, models and prompts. A first sign-in or a bulk import could also lose an admin's edit. Now
each save waits its turn. Two creates with the same name or ID end with one success and one
conflict.

## Admin: admins can no longer lock themselves or everyone out

**For:** admins

Some changes left nobody able to administer iHub, such as turning off your own sign-in method or
demoting the last administrator. The next person to sign in through OIDC, proxy or NTLM then
became an administrator. iHub now refuses such changes and says why. Saving a user no longer
re-enables a deactivated account.

To switch sign-in methods, first give a user of the new method an administrator group under
**Admin → Users**. A group mapping alone does not count.

**Learn more:** [Switching sign-in methods safely](../../AUTHENTICATION_QUICK_START.md#switching-sign-in-methods-safely)

## Admin: saves no longer overwrite settings you did not see

**For:** admins

Some admin saves lost settings the page did not show. A page that failed to load showed built-in
defaults with **Save** on, so one click overwrote the real configuration. Now such a page shows
**Couldn't load …** and "Nothing was changed.", with **Retry** instead of **Save**.

Saving **Authentication**, **Advanced** or **EU AI Act** keeps the JWKS URL of proxy JWT providers.
JWT secrets and the Azure speech key are kept unless you clear them. The change history no longer
shows JWT secrets.

## Admin: pages ask before you lose edits or run a destructive action

**For:** admins

Many admin pages dropped unsaved edits without a word, and several actions ran on one click. Now
they ask first.

![The Leave without saving? dialog with the Stay and Discard changes buttons](../../assets/screenshots/releases/admin-leave-without-saving.png)

- Leaving a page with unsaved edits asks **Leave without saving?**, on browser Back too.
- **Enable All**, **Disable All**, **Force Client Refresh**, deletes, audit cleanup and the usage
  tracking mode name their effect first.
- A backup ZIP is imported only after you type this server's address. iHub keeps the current
  contents in `contents/.backups`.
- **Rotate Secret** warns before you close the new secret uncopied.

## Admin: form fields and labels are visible in light and dark mode

**For:** admins

Many admin fields had no visible border, so an empty field looked like plain background. In dark
mode, labels on **Authentication** were dark gray on a dark card. An admin page opened from a
bookmark or after a reload showed light mode even when you had chosen dark. Now fields have a
visible border, and the admin opens in your light or dark choice. Custom CSS for `input` under
**Admin → UI Customization → Theme & styles** still applies.

## Admin: warnings are readable on a phone

**For:** admins

The warnings at the top of the admin area, such as demo accounts with shipped passwords or low disk
space, showed one word per line on a narrow screen and filled it. The text now uses the full width,
and the links move below it.

## Admin Overview: Getting started shows what is really done

**For:** admins

**Getting started** on **Admin → Overview** ticked **Admin account ready** while the same page warned
that `admin` still had its shipped password. It also appeared only on an installation without apps.
Each tick now comes from the server, and the checklist shows while a required step is open.

![The Getting started checklist with Admin account ready still open because of the shipped password](../../assets/screenshots/releases/admin-overview-getting-started.png)

**Configure an LLM provider** is ticked once an enabled model has a usable API key or needs none.
**Platform status** no longer counts switched-off sign-in providers. **Hide** removes the checklist
in this browser.

## Admin: hints point to the right place

**For:** admins

Several admin hints sent you to the wrong place or described a field wrongly.

- **Prompts:** "Linked App" is now **Opens in app**. It never limited who sees the prompt.
- **Audit Log:** the retention hint names `audit.retentionDays` and `audit.cleanupEnabled` in
  `platform.json`.
- **Pages:** the **Allowed Groups** example reads `admins, users or *`. The old one named missing
  groups and hid the page.
- Certificate errors in integration tests point to **Admin → Security → SSL / TLS**.

## Admin: pages show their icons and the Edit label again

**For:** admins

Some admin pages showed an empty box instead of an icon, for example the rate-limit settings and the
workflow lists. The prompt lists showed "key 'admin.prompts.edit' returned an object instead of
string" instead of **Edit**. Both show correctly now. The **All (\*)** checkbox in the app, model and
prompt pickers now has a name for screen readers.

## Admin: Translate no longer undoes edits made while it runs

**For:** admins

In the admin editors, **Translate** next to a localized field wrote back the whole field as it was
when you clicked. Text typed into another language meanwhile was lost, and a removed language came
back. The translation now fills in only its target language and keeps everything else.

## Admin: language codes with a region can be added to localized fields

**For:** admins

**Add Language** turned a code such as `pt-BR` into `pt-br`, and saving then failed with:

> Invalid language code format (e.g., "en", "de", "en-US")

iHub now stores codes in the expected form: `pt-br`, `PT_br` and `pt-BR` all become `pt-BR`. A code
that cannot be saved, such as a three-letter one, can no longer be added, and the field says why.

## UI Customization: the site title saves again

**For:** admins

Changing the site title under **Admin → UI Customization** failed with an error (HTTP 400), and the
change was lost. Every tab now changes only its own settings, and the form no longer reloads over
your edits after a save. The page also refuses to send a configuration the server would reject.

## UI Customization: theme colours have names for screen readers

**For:** admins

On **Admin → UI Customization → Theme & styles**, a screen reader announced each colour's picker and
hex field without a name, and the preset swatches only by a tooltip. They now carry the colour's
name: the hex field its visible label, the picker "… (color picker)", each swatch its value.

## Apps: the app wizard works with regional browser languages

**For:** admins

On a browser set to a regional language such as `en-US` or `de-DE`, the app wizard lost the name,
description and system prompt you typed. Creating the app then failed with:

> name.en: Localized string cannot be empty

The wizard now stores the texts under the base language. The list of apps to copy from shows every
enabled app; it was always empty. The **Category** list matches the app editor.

## Agents: the editor keeps JSON edits and accepts commas in groups

**For:** admins

The agent editor lost text typed in JSON mode and joined two groups into one.

- In **JSON** mode, the editor keeps text that is not valid JSON yet, marks the error and waits with
  **Save** until the JSON is valid.
- **HITL approver groups** and **Service account groups** take a comma between groups. Before,
  `agent-operators,admins` became one group, and approvals reached nobody.
- The **Schedule** field is hidden because agent schedules do not run yet. A schedule already in the
  JSON is kept.

## Workflows: Ask a Person steps can always be answered

**For:** admins

An Ask a Person step without options could be saved, and its run then waited for an answer nobody
could give.

- Saving such a step is now refused with the step's name. A new step starts with one **Continue**
  option.
- The option labels of the shipped approval workflow showed `[object Object]`. You now edit labels
  per language.
- Cancelling a run removes its open approvals from **Admin → Agents → Pending Approvals**.

**Learn more:** [Workflows → Ask a Person steps](../../workflows.md#ask-a-person-steps)

## Workflows: the editor shows a clearer canvas, list and errors

**For:** admins

The workflow editor showed controls that did nothing and errors that named internal IDs.

- **Publish** and the draft or published label are gone, because both ran the same; **Save** is
  what counts. Steps no longer have a second box behind them.
- **Visible to** on **Admin → Workflows** shows the groups that may use a workflow, or **Admins
  only**.
- Every step can read `{{input}}`, the message the run started with.
- A failed run names the step instead of its internal ID.

## Short links lead where you set them, with their prompt and base path

**For:** admins

Short links under **Admin → Short Links** did not always open what the form said.

- Changing a link's app, path or parameters now changes its target, unless a fixed **Redirect URL**
  is set.
- **Include Parameters** is on by default, so a prefilled prompt reaches the app. **Opens:** shows
  the target. The API still leaves parameters off without `includeParams`.
- Under a base path such as `/ihub`, copied and tested links keep it.

**Learn more:** [Admin UI → Short Links](../../admin-ui.md#short-links)

## Logging: the component filter no longer hides errors

**For:** admins

With component filtering on under **Admin → Logging**, errors from all other components were
dropped, so the failure you traced could vanish from the log. Errors are now always written. The
list offers only components the server really logs with, including **Workflow Engine**.

**Learn more:** [Logging → Component Filtering](../../logging.md#component-filtering)

## Feedback: Store feedback is saved again

**For:** admins

Turning **Store feedback** off or on under **Admin → Feedback** showed "Feedback settings saved", but
after a reload the switch was back where it was. iHub now saves the setting, and keeps or drops
feedback as the switch says.

## Server: placeholders in user data are kept as written

**For:** admins · operators

Placeholders such as `${…}` in user names, emails, OAuth client names, user prompts and promoted
skills were replaced by values from the server configuration. iHub now keeps them as written in all
data that users provide. It resolves placeholders only in configuration that admins write, such as
platform, UI, models, providers, apps and groups.

**What to do:** check `users.json` for names or emails whose placeholders were replaced earlier. The
upgrade does not restore them.

## Server: refreshing an OAuth sign-in no longer holds up other requests

**For:** operators

Each time an OAuth or MCP client renewed its sign-in, the server process held up all its other
requests for about 100–150 ms. Now the renewal no longer blocks the server. Tokens issued before
the upgrade keep working.

- **Rollback:** an older version does not accept tokens issued or renewed after the upgrade. After
  a rollback, or while older and newer servers share one `contents/` folder, these OAuth and MCP
  clients must sign in again.

## Server: startup no longer reads the whole workflow history

**For:** operators

With a large workflow history, the server used over a gigabyte of memory within seconds of
starting. The container could be stopped before it served a request. Now it reads only
unfinished runs at startup. A run waiting for an approval can still be resumed, however old it is.

**First start after the upgrade:** migration V247 rewrites every document under `contents/data`
once, in a few seconds. The log shows "Document envelopes: upgraded N …". Documents from older
backups are upgraded when first read.

## Server: a failed artifact download no longer stops the server process

**For:** operators · developers

Downloading an agent artifact whose file could not be read, for example after a disk fault, could
stop the server process. Now the download returns `500`. Two smaller errors are fixed as well:

- Revoking an OAuth connection no longer decodes a literal `%` in a client or user id twice.
- The Teams sign-in recognises a deactivated account by its error code, not by the wording of the
  message.

## Server: file locks hold across server processes

**For:** operators

With several workers or replicas on one data volume, two workers could write one file, and one
change was lost. Now file locks hold, under load and after a crash. A lock that is not free in time
fails the request with `503` (`LOCK_TIMEOUT`) and writes nothing; retry it. Many sign-ins at once
no longer fail with `409` "Etag mismatch for document config/users". A damaged refresh token store
is copied to `*.corrupt-<time>` before it starts empty. The iFinder sign-in refresh gives up after
10 seconds.

**Learn more:** [Scaling](../../scaling.md)

## Server: the main process of a cluster uses a third of the memory

**For:** operators

With several workers (`WORKERS` greater than 1), the main process loaded the whole application and
used about 400 MB. It only starts and watches the workers, so it now loads only what it needs, about
120 MB. Workers also no longer build the API documentation (`/api/docs`) at startup; the production
build writes it. They accept requests about 1.5 seconds sooner.

## Server: in-memory caches scale with each worker's memory

**For:** operators

The caches for project texts, project search indexes and fetched web pages had fixed sizes: 96 MB,
about 165 MB, and no limit. On a worker with little memory, they could take 40% of it or more.
Together they now take about a quarter of the worker's memory limit, capped at the old sizes. The web
page cache keeps at most 256 pages per source type. On a small worker, iHub may read a project from
storage again more often.

## Server: a crashing worker no longer stops the whole server

**For:** operators

With several workers, a worker that crashed, for example out of memory, could take the whole server
down. The main process stopped with `ERR_IPC_CHANNEL_CLOSED`, and in Kubernetes the pod restarted
and dropped every user's open chats. The main process now logs the message it could not deliver and
starts a new worker.

## Server: token estimates use the real tokenizer

**For:** operators · admins

The server estimated one token per four characters instead of using the `o200k_base` tokenizer. It
now counts real tokens for context compaction, skills, project sizes, tool search and knowledge
retrieval. Figures move both ways: English prose about 5–14% lower, JSON about 11% higher, Chinese
and Japanese two to three times higher.

Token limits such as `skills.maxCatalogTokens` and `skills.maxSkillBodyTokens` now apply to real
counts. They fit more prose and less JSON.

## Server: secrets stay out of caches and logs

**For:** operators

Some responses and log lines could keep secrets.

- New OAuth client secrets, generated API keys and the configuration backup are sent with
  `Cache-Control: no-store`, so no browser or proxy keeps a copy.
- The startup log line for each `IHUB_PLATFORM__…` or `IHUB_UI__…` variable masks credentials:
  secret values, user and password in URLs, secret query parameters and header values.
- The backup export logs each file only at `debug` level.

**What to do:** earlier log files may still contain these values. Rotate or purge them.

## Server: chat logs no longer contain the text of attached files

**For:** operators

The `Chat request received` line (`CHAT_REQUEST`) logged the whole message at info level, including
the text of every attached file. One spreadsheet put several hundred KB into the log. The line now
names attached documents with their size and keeps at most the first 1,000 characters of the
message.

## Telemetry: OpenTelemetry export honours the SSL whitelist

**For:** operators · admins

Export to an OTLP collector with a certificate from a private CA failed with this message:

> unable to verify the first certificate

This happened even with its host on the whitelist and **Ignore Invalid SSL Certificates** on. Now
trace and metric export follow these settings. Other hosts are still verified, and
`OTEL_EXPORTER_OTLP_*` certificates still apply. Changes need a restart.

**Configure:** **Admin → Security → SSL / TLS → Domain Whitelist** (`ssl.domainWhitelist`).
**Learn more:** [Telemetry](../../telemetry.md)

## API: the API documentation lists endpoints on Windows

**For:** developers · operators

On a server running on Windows, the API documentation at `/api/docs` listed no endpoints. Now all
three documents (Chat & General, Admin, OpenAI compatible) list their endpoints on Windows too.

## API: chat requests with a wildcard language header work again

**For:** developers

A chat request whose `Accept-Language` header was not a language tag still failed with
`INTERNAL_ERROR`. Node's `fetch` sends `*` by default. iHub now formats the weekday in the prompt
variables with the platform's default language, as it already did for the date.
