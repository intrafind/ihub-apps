---
description: "Build an integration that connects iHub to another system."
audience: developer
type: how-to
---

# Building an Integration

This guide is for developers who connect iHub to another system: a wiki, a ticket tracker, a
document store, a CRM, a search engine. It walks through the path from the tool the model calls to
what the user sees under the answer. That covers the results in the **Sources** panel, the actions
on each result (open, preview, download, add to email, open in app, details), and what a shared
chat may show.

Every integration reports what it found through one contract, [Answer Sources](answer-sources.md).
The chat, the panel, citations, storage and sharing work from that contract. A new integration
needs no code in any of them.

## 1. Pick the kind of integration

| You have | Build | Code in iHub | Details |
|---|---|---|---|
| An HTTP API with an OpenAPI document | A custom integration with the **OpenAPI** source (**Admin → Integrations → Add manually**) | none | [Integrations → Custom integrations](integrations.md#custom-integrations-add-manually) |
| A few REST endpoints without a document | A custom integration with the **HTTP** source: one request template per action | none | [Integrations → HTTP request actions](integrations.md#http-request-actions-http) |
| An MCP server | An installation of the **MCP server** integration (or the builder's **MCP** source) | none | [MCP Integration](mcp-integration.md) |
| A remote A2A agent | An installation of the **A2A agent** integration (or the builder's **A2A** source) | none | [Remote A2A Agents](a2a-agents.md) |
| An SDK, several calls per answer, or a per-user sign-in | A **script** integration: a definition folder with a connector module (a tool file `contents/tools/<id>.json` with `server/tools/<script>.js` still loads for developers) | JavaScript | [Integrations](integrations.md#writing-a-definition), [Tool Calling](tool-calling.md), this guide |
| A service that answers like a model (iAssistant) | A model adapter | JavaScript | [LLM Client](llm-client.md) |
| A web search engine for apps with web search on | An integration definition of `"type": "web-search"` with one action `search` | none (`openapi`) or one connector file (`script`) | [Web search engines](#web-search-engines) below, [Integrations](integrations.md) |
| An OCR service to read uploaded images and scanned pages | An integration definition of `"type": "ocr"` with one action `recognize` | usually one connector file (`script`) | [OCR engines](#ocr-engines) below, [OCR](ocr-feature.md#ocr-engines) |
| A service that turns Office files into PDF for the preview | An integration definition of `"type": "pdf-conversion"` with one action `convert` | none when it has the endpoint of the access service, else usually one connector file (`script`) | [PDF conversion services](#pdf-conversion-services) below, [PDF Preview](pdf-preview.md) |

Whatever you build, the user's view of what it found is the same. The rest of this guide is about
that view.

## 2. Choose how it reports what it found

After every tool call, the loop asks for the call's sources (`server/services/sources/index.js`).
The first of these that applies wins:

1. **A `sources` declaration** (no code), in the integration definition's `sources` map (per
   action) or, for a tool file, in the tool definition. It maps fields of the result to source
   fields. Use it for an OpenAPI or HTTP action, or for any tool whose result you cannot change.
   See [Integrations → Writing a definition](integrations.md#writing-a-definition) and
   [Answer Sources → Declare a mapping](answer-sources.md#1-declare-a-mapping-in-the-tool-definition-no-code).
2. **A registered producer** (code). Use it when several tools share a result shape of their own,
   as the iFinder tools do, or when the mapping needs logic. See
   `server/services/sources/producers/ifinder.js`.
3. **The tool's own report** (the simplest code path). The tool puts a `sources` array next to its
   data. An MCP server returns `resource_link` blocks or `structuredContent.sources`. An app used
   as a tool and an A2A agent do the same.

A model adapter puts `chunk.sources` on the stream instead
(`server/adapters/iassistant-conversation.js`).

Sources are read from the tool's **full** result, before anything is shortened for the model or
the client. A long result loses none of its sources. The model does read a `sources` array that
is part of the result, so keep its entries short. If you would rather the model not read them,
use a producer.

## 3. Describe each result

A source is a plain object (`shared/sources/source.js`). Fill in what your system knows:

| Field | Shown as | Guidance |
|---|---|---|
| `id` | (identity) | Your system's key for the item (`ACME-12`, a page id). The same item found twice, in two calls or two turns, becomes one source. Without an `id`, the `url` identifies it. |
| `title` | the card title | Always give one. |
| `url` | the title link; *Open*, *Copy link* | The item's address in its own system, http(s) only. Leave it out rather than send a link the user cannot open. |
| `site` | the line above the title | Where the item lives, for example `Jira · ACME` or `HR Wiki`. |
| `snippet` | the excerpt | A sentence or two. Markup is removed. |
| `passages` | *Passages*, highlighted in Preview | `[{ text }]`, the parts the answer relies on (at most 10). |
| `publishedDate` | the date | Anything `Date.parse` reads. |
| `fileName`, `type` | under the title; *Details* | For files. |
| `kind` | the icon | `page`, `document` or `item` (a ticket, a person, a record). |
| `ref` | (enables content actions) | `{ id, scope? }`: your system's handle for the item's content. Only for a provider you register (step 6). |
| `private` | (sharing) | See step 4. |
| `cited` | *Cited in this answer* | Set it when your system knows the answer relies on the item. Otherwise the answer's links decide (step 5). |

`provider` names your system, for example `jira` or `acmewiki`. It defaults to the tool's id, or to
`mcp:<serverId>` for an MCP tool. Give it explicitly when several tools return items of one system.
It must match the provider you register in step 6.

## 4. Decide what a share may show

A shared chat, which on a public link anyone with the link can open, shows only sources that are
**not private and carry no `ref`**. What the owner found with their own permissions must never
reach a viewer who lacks those permissions.

- What a tool reports is **private unless a source says `"private": false`**. A declaration says
  `"public": true` for all its hits.
- Mark a source public only if anyone may see it: a page on the open web, or a public product page.
  Never mark public something that came through the user's sign-in or the company network.
- A source with a `ref` is always private. Its content is fetched with the user's permissions.
- When a public and a private sighting of the same item merge, the result is public but shows only
  what the public sighting reported. Your private excerpt never reaches a share because a web
  search also returned the same URL.
- A name never makes results public. Only the platform's own web search engines (Brave and
  Staan) report public hits; the hits of SearXNG (its instance may search an intranet) and of a
  third-party web search engine are private unless the definition declares them public.

## 5. Let the model cite it

The answer cites a source by linking to its `url`. A badge such as `[1](https://…)` or a worded
link `[ACME-12](https://…)` both become the numbered badge that opens the panel on that card. A
source with a `ref` also counts as cited when the answer names its `ref.id` (six characters or
more) as a whole token, for example a document id in a link title. Two things make this work:

- The result the model reads holds each item's `url`. With the envelope it does already. With a
  producer, make sure the data itself carries the link.
- The tool description, or the app's instructions, ask the model to cite. For example: *"Cite each
  item you use as a Markdown link to its url."*

Everything the answer does not cite is listed under *Also considered*.

## 6. Offer actions on the items (a source provider)

*Open* and *Copy link* need only a `url`. *Preview*, *Download*, *Add to email* (Outlook), *Open in
App* and *Details* fetch the item's content through the system that owns it. To offer them,
register a source provider. All providers share one route (`<provider>` is the id the source's
`provider` field carries; for an installed integration it is the installation id, and the route
applies the integration gate first):

```
GET /api/integrations/<provider>/files/<ref.id>/content[/<filename>][?scope=<ref.scope>&format=original|pdf|text]
GET /api/integrations/<provider>/files/<ref.id>[?scope=<ref.scope>]
```

`<ref.id>` is one URL-encoded path segment. The route checks the sign-in, the provider name and the
length of `id` (1024 characters at most) and `scope` (256 at most). It also handles a stream that fails: it answers 502 before the first
byte, and aborts the response after it. Your provider does the rest:

```js
// server/services/sources/providers/acmewiki.js
import acmeWiki from '../../integrations/AcmeWikiService.js';
import { sourceProviderError } from '../providers.js';

async function content({ ref, user, format = 'original' }) {
  // The signed-in user's own access to Acme Wiki, never a service account
  // that can see more than they can.
  const client = await acmeWiki.clientFor(user);
  if (!client) throw sourceProviderError(401, 'Connect your Acme Wiki account first');
  if (format === 'text') {
    const page = await client.getPage(ref.id);
    return { contentType: 'text/plain; charset=utf-8', fileName: `${ref.id}.txt`, body: page.text };
  }
  const file = await client.download(ref.id, { pdf: format === 'pdf' });
  if (!file) throw sourceProviderError(404, 'Page not found');
  return {
    contentType: file.contentType,
    fileName: file.name,
    stream: file.stream // a Node readable; or `body` with a string or Buffer
  };
}

async function metadata({ ref, user }) {
  const client = await acmeWiki.clientFor(user);
  if (!client) throw sourceProviderError(401, 'Connect your Acme Wiki account first');
  const page = await client.getPage(ref.id);
  return {
    title: page.title,
    author: page.author,
    modificationDate: page.updatedAt,
    sourceName: page.space,
    navigationTree: page.breadcrumbs,
    deepLink: page.url
  };
}

export default { id: 'acmewiki', content, metadata };
```

- **Formats.** `original` serves *Download*, *Add to email* and *Open in App*. `pdf` serves
  *Preview*, with the source's passages highlighted. Return the original if it already is a PDF,
  and throw `sourceProviderError(415, …)` if there is none. `text` is the fallback for *Open in
  App* when your system has no file.
- **Errors.** Throw `sourceProviderError(status, message)`. A plain error is logged and answered
  with 500. *Open in App* falls back to `text` after any server error except 401 and 403.
- **Open in App.** The link it opens is `/apps/<app>?documentId=<ref.id>&integration=<provider id>`
  (plus `searchProfile=<ref.scope>`); the chat fetches the original through
  `GET /api/integrations/<provider id>/files/<ref.id>/content` (the id URL-encoded, `?scope=<ref.scope>`),
  which serves a provider registered by code
  under its own access rules. A provider that is an **installed integration** whose definition
  declares the `files` capability (a native connector with `files: { content, metadata?, configured? }`)
  is served by its connector instead and passes a gate first: the installation must exist, be
  configured and be granted to the user's groups. See
  [Auto-Send and URL Parameters](auto-send-feature.md#document-attachment-from-an-integration).
- **Details.** The dialog shows `title`, `filename`, `application`, `sizeFormatted`, `author`,
  `sourceName`, `modificationDate`, `indexingDate`, `language`, `navigationTree` (breadcrumbs) and
  `deepLink`. Every field is optional, and `metadata` itself is too. Without it, *Details* says
  that no further details are available.
- **Permissions.** Everything runs with the requesting user's identity (`user`). Refuse an
  anonymous user if your system needs one. Use a per-user sign-in as `JiraService` does, never a
  shared key that sees more than that user.

A source keeps its `ref` only while its provider is registered. A `ref` that no provider serves
would offer actions that cannot work.

## 7. Register it

An integration that ships with iHub registers in two lists:

- **Provider:** add it to `BUILT_IN` in `server/services/sources/providers.js`. It is imported on
  first use:
  ```js
  const BUILT_IN = {
    ifinder: () => import('./providers/ifinder.js'),
    acmewiki: () => import('./providers/acmewiki.js')
  };
  ```
- **Producer** (only if you chose one in step 2): add it to `BUILT_IN_PRODUCERS` in
  `server/services/sources/index.js`.

`registerSourceProvider()` and `registerSourceProducer()` do the same at runtime, for code that
runs at server start. Do not call them from a tool script, because a tool script is imported on
its first call. After a restart, a stored answer's *Preview* would then find no provider until
someone called the tool again.

## 8. A complete example: Acme Wiki search

The tool definition, `contents/tools/acmeWiki.json` (or `server/defaults/tools/` for a tool that
ships with iHub):

```json
{
  "id": "acmeWiki",
  "name": { "en": "Acme Wiki", "de": "Acme Wiki" },
  "description": { "en": "Search the company wiki. Cite each page you use as a Markdown link to its url." },
  "script": "acmeWiki.js",
  "functions": {
    "search": {
      "description": { "en": "Search wiki pages" },
      "parameters": {
        "type": "object",
        "properties": { "query": { "type": "string", "description": { "en": "What to search for" } } },
        "required": ["query"]
      }
    }
  }
}
```

Each entry in `functions` becomes a tool of its own, here `acmeWiki_search`. The script,
`server/tools/acmeWiki.js`, exports one function per entry. Each receives the model's arguments
plus `user` and `chatId`:

```js
import acmeWiki from '../services/integrations/AcmeWikiService.js';

export async function search({ query, user }) {
  const client = await acmeWiki.clientFor(user);
  if (!client) return { error: 'ACME_AUTH_REQUIRED', message: 'Connect your Acme Wiki account' };
  const pages = await client.search(query, { limit: 10 });
  return {
    results: pages.map(page => ({ title: page.title, url: page.url, excerpt: page.excerpt })),
    // What the Sources panel lists: private (found with the user's own access),
    // with a ref so the Acme Wiki provider can preview and download each page.
    sources: pages.map(page => ({
      provider: 'acmewiki',
      kind: 'page',
      id: page.id,
      ref: { id: page.id, scope: page.space },
      title: page.title,
      url: page.url,
      site: `Acme Wiki · ${page.space}`,
      snippet: page.excerpt,
      publishedDate: page.updatedAt
    }))
  };
}
```

Then add the provider from step 6 and register it (step 7). The result:

- Every search lists its pages under the answer, numbered where the answer links them.
- Each card offers *Preview*, *Download*, *Details*, *Copy link* and, where the host allows it,
  *Add to email* and *Open in App*.
- The pages are stored with the answer, and a reopened chat shows them again.
- A share leaves them out.

When the tool's result is not yours to change, as with an OpenAPI tool, declare the mapping in
the tool definition instead. The paths point into that tool's result:

```json
"sources": {
  "provider": "acmewiki",
  "kind": "page",
  "list": "results",
  "fields": { "id": "id", "title": "title", "url": "url", "snippet": "excerpt", "publishedDate": "updatedAt" },
  "ref": { "id": "id", "scope": "space" },
  "query": "query"
}
```

## 9. Test it

- **What the tool reports.** Call `extractToolSources({ toolId, toolDef, args, result })` with a
  real result of your tool. Assert each source's `id`, `provider`, `private` and, for a provider,
  its `ref`. The template is `server/tests/loop/sourceProducers.test.js`.
- **The provider.** Register a stub with `registerSourceProvider` and request the route with
  `supertest`. The template is `server/tests/sources-route.test.js`.
- **Run it.** Put a new test file where a `test:*` script in `package.json` picks it up, so that
  `npm run test:quick` runs it. `server/tests/loop/*.test.js` (`test:server`) is picked up
  automatically.
- **Try it.** Start iHub with `npm run dev`, install the integration under **Admin →
  Integrations**, and run each action with **Test** on the installation page. The test result
  shows the request, the raw response and the **Answer Sources** the action produced. Then bind
  the installation to an app (or create the definition's **example app**) and use **Test in chat**
  to ask something that calls it. See [Integrations](integrations.md#the-integrations-page). Then
  check four things:
  - The **Sources** panel lists your results.
  - Each action works.
  - A cited result is numbered like its badge.
  - A share of the chat leaves the private results out.

## Web search engines

Web search is a feature of the app (`app.websearch`); an **engine** is an installed integration of
type `web-search` that the feature calls when the model has no native search. iHub ships Brave
Search, Staan and SearXNG as engines; yours sits next to them under **Admin → Integrations → Web
search**, in the app editor's engine list and in **All web search engines** (`type:web-search`)
on the group page. Apps on `websearch.provider: "auto"` take the first engine the user may use:
the shipped ones in the order Brave, Staan, SearXNG, then the others by installation id; an app may
also name your installation id.

The contract:

| Part | Rule |
|---|---|
| Definition | `"type": "web-search"`, a `script` or `openapi` protocol; any install fields you need (an API key as a `credential` field) |
| Action | exactly one action the feature calls, named **`search`** (`sideEffect: "read"`, `dataFlow: "external"`). The definition schema refuses a `web-search` definition without it. The tool id is `<installation id>__search` |
| Parameters | **`query`** (string, required). Optional, used when declared: **`maxResults`** (integer), **`extractContent`** (boolean), **`contentMaxLength`** (integer), **`maxPages`** (integer) — the app's `websearch` settings become their defaults, clamped to the schema's `minimum` / `maximum`. Anything else (`language`, `freshness`, `includeDomains`) is passed through as the model sends it |
| Result | the shape of the shipped engines: `{ results: [{ title, url, description, hostname, publishedDate?, favicon? }] }`, optionally `extractedContent: [{ url, contentExtracted, content }]` (see [Web Tools → Result Shape](web-tools.md#result-shape-and-filters)) |
| Sources | the web source producer lists the hits under the answer. They are **private** unless the definition's `sources` declaration for `search` says `"public": true` (only when the engine searches nothing but the open web) |
| Access | the engine runs only while its installation is enabled and the user's groups grant it; native search never needs it |
| Test | the connector's `test` (or the definition's `health` action) should run one search |

A `script` definition (`org.example__web-search/integration.json`, with `connector.js` next to
it):

```jsonc
{
  "id": "org.example/web-search",
  "version": "1.0.0",
  "name": { "en": "Example Search" },
  "type": "web-search",
  "protocol": { "type": "script", "module": "connector.js" },
  "auth": { "modes": ["none"] },
  "install": [
    { "key": "apiKeyRef", "type": "credential", "credentialTypes": ["secret"], "title": { "en": "API key" } }
  ],
  "actions": [
    {
      "name": "search",
      "title": { "en": "Search the web" },
      "description": { "en": "Search the web with Example Search." },
      "sideEffect": "read",
      "dataFlow": "external"
    }
  ]
}
```

The connector's `search.run(args, ctx)` gets the model's arguments (with the app's defaults
applied) and `ctx.values` (the install values); it returns the result shape above. A connector is
one bundled file and runs in the server process, so a registry may deliver it only when the admin
trusts the registry for code (see [Integrations → Code-based integrations](integrations.md#code-based-integrations-script)).
An outbound request from a connector must honour the platform's TLS and proxy settings as any
other. A full example connector is in [Web Tools → Writing your own engine](web-tools.md#writing-your-own-engine).

## OCR engines

Text recognition at upload ([Projects → Images and scanned PDFs](projects.md#images-and-scanned-pdfs))
reads with one engine for the installation: a vision model, or an installed integration of type
`ocr` that the admin picks under **Admin → Chat history → Uploaded files → Text recognition →
Engine** (`platform.ocr.engine`). iHub ships the iFinder OCR service as one
([OCR → OCR engines](ocr-feature.md#ocr-engines)); yours sits next to it under **Admin →
Integrations → Text recognition**.

The contract:

| Part | Rule |
|---|---|
| Definition | `"type": "ocr"`, a `native`, `script`, `openapi` or `http` protocol (not `mcp` or `a2a`); any install fields you need |
| Action | one action named **`recognize`**, which the definition schema requires. It is no tool: a model never sees it and no app binds it |
| Arguments | **`content`**: one image, base64-encoded; **`mimeType`**: its type (`image/png`, `image/jpeg`, `image/gif`, `image/webp`); **`name`**: the file name, when known. An engine that reads only some of these types declares them as the `enum` of `mimeType` in the action's `parameters`; iHub then accepts only those images while the engine is in use (the iFinder OCR service declares no WebP). A PDF page arrives as a PNG: iHub renders the pages it reads (those without a text layer, and per `platform.ocr.pages` those with large pictures or drawings, or all) and sends one image per call, up to three calls at once and at most `platform.ocr.maxPages` pages per document |
| Result | the text as a string, or `{ text }`, or `{ pages: [{ text }] }` (joined with blank lines). An empty text means "no text on this image" |
| Errors | throw, or return `{ error: true, status?, message }`. A 4xx `status` is a refusal of the request (a bad key, a type the service does not read): no further page is sent, and the document fails with `OCR_FAILED`. Any other failure fails that page only (`failedPages`); the document fails when no page was read. In a PDF that has text elsewhere, a failure never fails the document: it keeps its text and the "no extractable text" markers |
| Access | runs while the installation is enabled, for every user who uploads (the admin chose it for the installation), whatever the groups grant |
| Test | the connector's `test` (or the definition's `health` action) should send a small image |

The shape of a `script` connector (`protocol: { "type": "script", "module": "connector.js" }`):

```js
export default {
  id: 'example-ocr',
  actions: {
    recognize: {
      async run({ content, mimeType }, ctx) {
        const image = Buffer.from(content, 'base64');
        // Send `image` to your service; `ctx.values` holds the install values.
        const text = await recognizeWithYourService(image, mimeType, ctx.values);
        return { text };
      }
    }
  },
  async test({ values }) {
    // Send a small blank image; return the steps of the test.
    return [{ id: 'service', label: 'Service', status: 'ok', message: values.serviceUrl }];
  }
};
```

The connector is one bundled file that runs in the server process (see
[Integrations → Code-based integrations](integrations.md#code-based-integrations-script)), and an
outbound request from it must honour the platform's TLS, proxy and SSRF settings like any other.
The built-in iFinder connector (`server/services/integrations/protocols/native/connectors/ifinderOcr/`)
is a complete example: an SSRF-checked, pinned `httpFetch` with no redirects followed.

## PDF conversion services

Word files and presentations of a chat open as PDF when an integration of type `pdf-conversion` is
installed and enabled ([PDF Preview of Office Files](pdf-preview.md)). The first enabled one is used.
A service with the endpoint of iFinder's access service needs no integration of its own: install
**PDF conversion** and enter its URL.

| Part | Rule |
|---|---|
| Definition | `"type": "pdf-conversion"`, a `native`, `script`, `openapi` or `http` protocol (not `mcp` or `a2a`) |
| Action | one action named **`convert`**, which the definition schema requires. It is no tool: a model never sees it and no app binds it |
| Arguments | **`content`**: the file, base64-encoded; **`mimeType`**: its media type. The file name is not passed |
| Result | `{ content }`: the PDF, base64-encoded. Anything that is not a PDF counts as a failure |
| Errors | throw, or return `{ error: true, status?, message }`. iHub returns `413` as `PAYLOAD_TOO_LARGE`, `415` as `UNSUPPORTED_MEDIA_TYPE`, `429` and `503` as `SERVICE_UNAVAILABLE` (HTTP `503`), a timeout as `TIMEOUT` (HTTP `504`), and anything else as `PDF_CONVERSION_FAILED` (HTTP `502`). The message goes to the admin's test, not to users |
| Access | runs while the installation is enabled, for every user who may open the file, whatever the groups grant |
| Parallel calls | four at once for the whole iHub server; more wait up to 30 seconds. An install field **`maxParallel`** (a number) lets admins change the limit |

## Checklist

- [ ] Each result has a stable `id`, a `title`, and an http(s) `url` where the item has one.
- [ ] Privacy is decided: private by default, `"private": false` only for content anyone may see.
- [ ] The model reads each result's `url` and is asked to cite.
- [ ] A provider (if any) uses the requesting user's own access and throws `sourceProviderError`
      with a status.
- [ ] The provider and the producer are registered at server start, not from the tool script.
- [ ] Tests cover what the tool reports and, if you added one, the provider.
- [ ] The integration has its page in `docs/` (listed in `docs/SUMMARY.md`) and an entry in
      `docs/releases/next/`.

## Related

- [Answer Sources](answer-sources.md): the contract, the stored and shared forms, and privacy.
- [Integrations](integrations.md): the installed-integration model, the integration builder (**Add manually**), the action test runner and example apps.
- [Tool Calling](tool-calling.md): tool definitions, scripts and methods.
- [MCP Integration](mcp-integration.md): what an MCP tool's results contribute.
- [Agent Loop](agent-loop.md): where tool calls and their sources are collected.
