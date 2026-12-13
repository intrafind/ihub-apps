# Breaking Changes — 5.7.6

## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Before you upgrade

| Check                                                                                          | Affects you if                                                   |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [Back up `contents\` on Windows](#windows-installations-before-5-6-2-can-update-in-place-again) | iHub runs on Windows in a version older than 5.6.2               |
| [Check your document templates](#document-templates-the-design-now-comes-from-the-office-files) | **Admin → Document templates** lists a template                  |
| [Decide whether to keep original files](#projects-uploaded-files-are-now-kept-as-originals)     | your installation must not store original uploaded files         |

### After you upgrade

| Check                                                                                                                  | Affects you if                                                     |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [Install another web search engine](#web-search-qwant-is-removed)                                                       | an app or group uses Qwant                                         |
| [Update telemetry queries for the pseudonym](#telemetry-spans-show-a-pseudonym-instead-of-the-user)                     | dashboards or queries use the user or conversation fields          |
| [Check the start command and Prometheus address](#telemetry-start-command-prometheus-address-and-auto-instrumentation) | you start iHub with your own command, or scrape from another host  |

### Recommended

| Check                                                                                             | Affects you if                                  |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [Review MCP gateway approvals](#mcp-the-gateway-asks-for-approvals-and-sign-in-checks-the-issuer) | MCP clients use tools that need approval        |

### No action — users or admins may notice

[Fewer approvals for project knowledge searches](#tool-approval-project-knowledge-searches-count-as-reads)

## Tool approval: project knowledge searches count as reads

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you use **Ask unless it only reads** under **Admin → Security → Tool
approval**, and apps link projects. Otherwise nothing changes for you.

The project knowledge searches now declare that they only read and keep the data inside iHub.
Under **Ask unless it only reads**, users no longer confirm them in company apps that link a
project, or in shared personal apps. Web search, the page reader and connected systems still ask.

**What to do:** to keep confirming knowledge searches, set **Always ask** for the tool.

**If you do nothing:** users no longer confirm project knowledge searches.
**Learn more:** [Tool approval → Side effect and data flow](../../tool-approval.md#side-effect-and-data-flow)

## MCP: the gateway asks for approvals, and sign-in checks the issuer

**For:** admins · **Action:** recommended

**Affects you if:** MCP clients use the MCP gateway with tools that need approval, or users sign
in to an MCP server with per-user OAuth.

Until now, the MCP gateway refused every tool that needs a person's approval. It now asks the
person through their MCP client and runs the call once they approve. A client that cannot ask
still gets the refusal. What the person sees depends on the client, and a client can be set up to
approve on its own.

For per-user sign-in, iHub now refuses authorization server metadata whose `issuer` does not
match the address it was fetched from (RFC 8414). Users then cannot sign in to that server.

**What to do:**

1. If MCP clients must never run an approval-gated action, switch the action off on the
   installation. Or remove the integration from the grants of the groups and OAuth clients that
   use the gateway.
2. If users cannot sign in to a per-user OAuth MCP server after the upgrade, ask its operator to
   fix the `issuer` in its metadata.

**If you do nothing:** MCP clients that can ask run approval-gated tools once the person approves.
**Learn more:** [MCP Integration → Approval through the client](../../mcp-integration.md#approval-through-the-client-elicitation)

## Web search: Qwant is removed

**For:** admins · **Action:** required after upgrading, only if you use Qwant

**Affects you if:** an app or group uses the Qwant web search. Before the upgrade, you find it
under **Admin → Integrations**. Otherwise nothing changes for you.

Qwant blocks requests from most data centres, so it rarely returned results. On the first start,
the upgrade removes the Qwant installation and its grants from the groups. Apps that used Qwant
switch to **Auto**: the first engine the user may use, in the order Brave Search, Staan, others.
The grant for all web search engines stays.

**What to do:**

1. Install a replacement under **Admin → Integrations → Catalog → Web search**. **Brave Search**
   and **Staan** need an API key. Your own **SearXNG** instance needs none: see
   [Web tools → SearXNG](../../web-tools.md#searxng-your-own-search-gateway).
2. Test the connection.

**If you do nothing:** web search works only with models that search on their own (Google,
OpenAI, Anthropic).
**Also removed:** `QWANT_SEARCH_ENDPOINT`, `QWANT_SEARCH_USER_AGENT`, the tool `qwantSearch`, and
the `blocked` result with its `blockedBy` field in the web search connection test.
**Learn more:** [Web tools](../../web-tools.md)

## Document templates: the design now comes from the Office files

**For:** admins · **Action:** required before upgrading, only if you use document templates

**Affects you if:** **Admin → Document templates** lists at least one template.

A document template now holds a name, the company name, brand colours, PDF margins and Word
fields. The design lives in your Word and PowerPoint templates.

- **PDFs** follow the brand colours and the Word template's page and margins, without letterhead
  or logo.
- **PowerPoint** finds its layouts by itself. A text slot is a placeholder named like `Kicker`.
- **Chat export** keeps its built-in designs where no template is set.

The upgrade rewrites every `contents/document-templates/<id>/template.json` and cannot be undone.
Files with removed settings are refused.

**What to do:**

1. Back up the logo, font and letterhead files of your templates: the upgrade deletes them.
2. Put the logo and letterhead into the Word template (first-page header) and the PowerPoint
   template (master and layouts).
3. Check what the Word template's page setup gives your PDFs.

**If you do nothing:** your documents lose their logo and letterhead, and the files are gone.
**Also removed:** logo, fonts, font size and font files, page size, orientation, Word and
PowerPoint margins, header, footer, page numbers, logo position, PDF base design, letterhead PDFs,
PowerPoint layout choices, extra text slots, footer text, slide numbers and slide format.
**Learn more:** [Document templates](../../document-templates.md)

## Projects: uploaded files are now kept as originals

**For:** admins · **Action:** required before upgrading, only if you must not store original files

**Affects you if:** your installation must keep no original files, for example because your
compliance statement says so.

A file uploaded to a project is now kept next to its text, encrypted the same way. Users can
download it again and hand it to an app as the file it was. Until now a project kept only the
text.

- Projects follow the chat upload setting **Admin → Chat History → Uploaded files → What the
  server keeps**. Its default keeps the file and its text.
- Project storage grows by the size of the uploaded files. Documents uploaded before the upgrade
  stay text only.
- A project keeps an original as long as the document. Editing a document's text removes it.
- An app's own upload setting and the retention in days apply to chats only.

**What to do:** before upgrading, set **What the server keeps** to **Only the text (the server
extracts it and discards the file)**. This applies to chat uploads too.

**If you do nothing:** iHub stores the original of every new project upload. Plan for the storage.
**Configure:** `platform.uploads.storageMode`: `original_and_text` (default) or `server_text_only`.
**Learn more:** [Projects → Uploads](../../projects.md#uploads)

## Telemetry: spans show a pseudonym instead of the user

**For:** operators · **Action:** required after upgrading, only if queries use the old user or
content fields

**Affects you if:** dashboards, trace queries or collector rules use `user.id`, `user.groups`,
`gen_ai.conversation.id`, or the events `gen_ai.content.*` and `gen_ai.choice`.

Telemetry spans no longer name the user in clear text, and captured prompts and answers use the
current OpenTelemetry format.

![The User on spans setting set to Pseudonymised under Content & Privacy on the Telemetry page](../../assets/screenshots/releases/telemetry-user-on-spans.png)

- The LLM span carries `user.hash`, a keyed hash of the user, instead of `user.id`. Only **Clear
  text user id** under **Admin → Telemetry → User on spans** exports `user.id`.
- `user.groups` is no longer exported. `gen_ai.conversation.id` is hashed unless the mode is
  clear text.
- Captured content moves from the events `gen_ai.content.prompt` and `gen_ai.content.completion`
  to the span attributes `gen_ai.input.messages` and `gen_ai.output.messages`. `gen_ai.choice` is
  gone.
- Captured content is redacted (email addresses, phone numbers, IBANs, keys) and capped at 4,096
  characters. A larger `events.maxEventSize` is lowered to 4,096.

**What to do:**

1. Switch queries on `user.id` to `user.hash`. Or choose **Clear text user id** where your works
   agreement allows it.
2. Switch queries on the content events to `gen_ai.input.messages` and `gen_ai.output.messages`.
3. For analysis by group, use **Admin → Usage Reports** or **Admin → Audit Log**. Spans have no
   replacement for `user.groups`.

**If you do nothing:** queries on the old fields return no data.
**Configure:** `telemetry.spans.userIdMode`: `pseudonymised` (default), `off` or `clear`.
**Learn more:** [Telemetry → User identity on spans](../../telemetry.md#user-identity-on-spans)

## Telemetry: start command, Prometheus address and auto-instrumentation

**For:** operators · **Action:** required after upgrading, only if you start iHub with your own
command

**Affects you if:** you start the server with your own command instead of the Docker image,
`npm start` or the binary. Or a new installation's Prometheus endpoint is scraped from another
host.

- **Start command:** the server now starts through a small bootstrap. The Docker image, `npm start`
  and the binary do this already. A custom start command needs the flag for HTTP and Express spans.
- **Prometheus address:** a new installation binds the Prometheus endpoint to `127.0.0.1` instead
  of `0.0.0.0`. Existing configurations keep their value.
- **Auto-instrumentation** covers HTTP, `fetch` and Express only. DNS, network socket and
  file-system spans are gone, and winston no longer sends log records. URLs are exported without
  query string, inbound spans without the caller's IP address.
- **No provider:** a missing or unknown `telemetry.provider` now exports nothing and logs a
  warning. Before, it wrote spans and metrics to the container log.

**What to do:**

1. Start a custom command with `node --import ./server/instrumentation.mjs`, then restart.
2. On a new installation scraped from another host, set `telemetry.exporters.prometheus.host` in
   `platform.json` and restart.
3. For log export, turn on `telemetry.logs.enabled`.

**If you do nothing:** a custom start command produces no HTTP and Express spans, and Prometheus on
a new installation is reachable only from the same host.
**Learn more:** [Telemetry → Quick start](../../telemetry.md#quick-start)

## Windows: installations before 5.6.2 can update in place again

**For:** operators · **Action:** required before upgrading, only for Windows installations older
than 5.6.2

**Affects you if:** iHub runs on Windows in a version older than 5.6.2.

On these installations, `--update` and **Admin → Updates** reported these errors, although a
newer release existed:

> No binary available for platform: windows

> No download URL available for this platform

Their updater looks for a `-windows.tar.gz` archive, and releases only had `-win.zip`. Every
release now also carries `ihub-apps-v<version>-windows.tar.gz`, with the same files. It is listed
in the signed `checksums.sha256` like the other archives. From 5.6.2 on, iHub updates from
`-win.zip`.

**What to do:**

1. Back up `contents\` before you update. The updater of these versions takes no configuration
   snapshot and does not check signatures.
2. Update with `--update` or **Admin → Updates**.
3. Files added after the old updater was written, such as `browser-extension\`, stay missing until
   the next update, which runs with 5.6.2 or later.

**If you do nothing:** the update has no configuration snapshot to roll back to.
**Learn more:** [Installation → Binary installation updates](../../INSTALLATION.md#binary-installation-updates)
