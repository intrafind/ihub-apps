---
description: "Configure the language models iHub offers, their providers, parameters and capabilities."
audience: admin
type: reference
adminPage: /admin/models
---

# Models

A model is an entry users and apps choose to chat with, such as GPT-5, Claude or a model on your
own vLLM server. A provider is the connection a model uses: its API key and, for your own
endpoints, its address. You manage both under **Admin → Models**, on the tabs **Models** and
**Providers**.

The first part of this page shows how to set up models in the admin UI. The rest is the reference
for every setting. Each model is stored as a JSON file in `contents/models/`, so the reference uses
the JSON field names.

## Set up models in the admin UI

Users can chat once three things are in place:

1. A provider has an API key, or needs none.
2. At least one chat model is enabled.
3. One model is the default model.

Until all three are done, the strip **Set up your models** at the top of **Admin → Models** shows
which step is still open and links to it. On a new installation the setup wizard does the first
step for the large cloud providers (see [Getting Started](GETTING_STARTED.md#2-run-the-setup-wizard)).
This section covers the same steps for any provider, at any time.

The quickest way in is the guided flow: **Admin → Models → Providers → Add provider**, or
**Connect a model provider** in the **Set up your models** strip. It asks where your models run,
takes the address and the key, tests the connection, lets you pick the models and the default
model, and asks who may use them. At the end a one-prompt test shows that the models answer. The
sections below describe the same steps one by one, for when you prefer to do them by hand.

### Before you start

- **The API key** of the provider. A local server without authentication needs none.
- **For your own endpoint, its address**, for example `https://llm.example.com/v1`.
- **Network access.** The iHub server, not your browser, connects to the endpoint. If the server
  reaches the internet through a proxy, set it up first (see [Proxy Configuration](proxy-configuration.md)).
- **Certificates from a private certificate authority.** If the endpoint uses a certificate your
  company issued itself, iHub refuses the connection with "unable to verify the first
  certificate". Add the certificate authority to the server's certificate store (see
  [Self-Signed SSL Certificates](ssl-certificates.md)), or add the endpoint's host to
  **Domain Whitelist** under **Admin → Platform → Security → SSL Certificate Configuration**.

### Connect a provider

iHub ships providers for OpenAI, Anthropic, Google, Mistral, OpenRouter, AWS Bedrock and a local
server. To use one of them, give it your key:

1. Open **Admin → Models** and select the tab **Providers**.
2. Click **Configure** in the provider's row.
3. Enter the key under **API Key** and click **Save Changes**.

The key is stored encrypted. If you leave the field empty, iHub uses the provider's environment
variable, for example `OPENAI_API_KEY` (see [Environment Variables](environment-variables.md)).

For an endpoint of your own, such as a company gateway, Azure OpenAI or a vLLM server, add a
provider:

1. On the tab **Providers**, click **Add provider**.
2. Enter a **Name** and an **ID**. The ID cannot be changed later.
3. Choose the **API type**. Most gateways, LM Studio and Ollama are **OpenAI-compatible**. For a
   vLLM server, choose **vLLM / self-hosted (local)**.
4. Enter the **Base URL**, for example `https://llm.example.com/v1`. iHub reads the list of
   models from this address when you import them.
5. Enter the **API Key**, if the endpoint needs one.
6. Click **Create Provider**.

You can also create the provider while you import its models: choose **+ New provider** in the
import dialog. [Custom LLM Providers](#custom-llm-providers) describes the fields in detail.

### Add the models

The quickest way is to import the models the endpoint offers:

1. On the tab **Models**, click **Import models**. On a provider's page, **Import models** opens
   the same dialog with that provider chosen.
2. Choose the **Provider**. For a built-in provider, the **Endpoint URL** is filled in.
3. Click **Load models**.
4. Select the models you want. Keep **Enable imported models** ticked so that users can choose
   them at once.
5. Click **Import** (the button names how many models you selected).

The import fills in each model's **API URL**, its limits and what the endpoint reports about
tools and images. [Importing Models from an Endpoint](#importing-models-from-an-endpoint) has the
details, including Azure OpenAI.

To add a single model by hand, click **Add New Model** instead. Enter the **API Model ID** (the
name the endpoint knows the model by, for example `gpt-5`), the full **API URL** of the chat
endpoint, for example `https://api.openai.com/v1/chat/completions`, and choose the **Provider**.

### Test a model

On the tab **Models**, click **Test** in the model's row. iHub sends a short message and shows
the answer or the error. On the tab **Providers**, **Test** checks all enabled models of one
provider, and **Test All** checks every provider. If a test fails, see
[When a test fails](#when-a-test-fails).

### Choose the default model

Apps without a preferred model use the default model. The first chat model you enable becomes the
default automatically, and the Models page says so. To choose another one, click **Make default**
in the model's row, or open the model and tick **Default Model**. Only one
model can be the default, so ticking it removes the mark from the previous default.

### Decide who can use the models

On a new installation every signed-in user may use every model, and anonymous visitors may use
only the default model: the group **Anonymous** grants **Default model (whichever is set as
default)** (`"@default"` in `groups.json`), which follows when you make another model the default.
To limit a model to some groups, see
[Who can use apps, models and prompts](access-control.md#limit-a-model-to-some-groups).

The model editor shows **Who can use this model**: every group that may use the model, and why
(listed by name, or through "all models", and from which group it inherits that). **Restrict
access…** there takes the model out of the groups that grant all models, and **Why can't someone
see this?** checks a group or a user.

### Common endpoints

| What you connect | Provider | Endpoint URL for the import |
| --- | --- | --- |
| OpenAI, Anthropic, Google, Mistral, OpenRouter | The built-in provider | Filled in |
| AWS Bedrock | The built-in provider | See [AWS Bedrock](#aws-bedrock) |
| Azure OpenAI | Add provider, API type **OpenAI-compatible** | The URL you copied in Azure. The dialog then asks for a **Deployment name** per model |
| Company gateway, for example T-Systems LLM Hub | Add provider, API type **OpenAI-compatible** | The gateway's API base, for example `https://llm-server.llmhub.t-systems.net/v2` |
| vLLM | The built-in **Local LLM** provider, or Add provider with API type **vLLM / self-hosted (local)** | `http://<host>:8000/v1` |
| LM Studio | Add provider, API type **OpenAI-compatible** | `http://<host>:1234/v1` |
| Ollama | Add provider, API type **OpenAI-compatible** | `http://<host>:11434/v1` |

[Local LLM Providers](local-llm-providers.md) describes how to run LM Studio, Jan.ai and vLLM.

### When a test fails

The test result names the problem in its first line. The following table lists the causes.

Under the first line the result names the HTTP status the endpoint answered, its host and, for a
network or certificate problem, the error code, followed by a line on what to check.

| The test says | Likely cause | What to do |
| --- | --- | --- |
| API key not configured | Neither the model nor its provider has a key, and the environment variable is not set. | Enter the key on the provider (see [Connect a provider](#connect-a-provider)). |
| Authentication failed | The key is wrong or has expired. | Enter the key again. Check it in the provider's console. |
| Access denied | The key is valid but may not use this model. | Check the key's permissions or project at the provider. |
| Model not found | The endpoint does not know the **API Model ID**. For Azure OpenAI, the deployment name is wrong. | Correct the **API Model ID**, or import the model again. |
| Connection refused, Service not found, Connection timeout | The **API URL** is wrong, the server is not running, or a firewall blocks the iHub server. | Check the URL. Check that the iHub server can reach the host. |
| Certificate not trusted | The endpoint uses a certificate from a private certificate authority, or a self-signed one. | Add the host to the SSL domain whitelist under **Security** (the result links there). See [Before you start](#before-you-start). |
| The endpoint requires an API key | A provider set up without a key answered that it needs one. | Enter the key on the provider. |
| Network error | Often a missing proxy setting. | See [Before you start](#before-you-start). |
| Rate limit exceeded | The provider throttles your key, or its quota is used up. | Wait, or raise the quota at the provider. |
| Server error | The endpoint itself failed (HTTP 5xx); the configuration in iHub is probably right. | Check the status and logs of the service, or of a proxy in front of it, and try again. |
| Stored API key cannot be decrypted | The encryption key of the installation changed since the key was saved. | Enter the API key again (see [Encryption Key Management](encryption-key-management.md)). |

## Basic Model Structure

Each model is defined with the following properties:

```json
{
  "id": "gpt-3.5-turbo",
  "modelId": "gpt-3.5-turbo",
  "name": { "en": "GPT-3.5 Turbo" },
  "description": { "en": "Fast and efficient model for most everyday tasks and conversations" },
  "url": "https://api.openai.com/v1/chat/completions",
  "provider": "openai",
  "contextWindow": 16385,
  "maxOutputTokens": 4096
}
```

### IDs with uppercase letters

A model ID may only hold lowercase letters, digits, dots, underscores and hyphens. A model with an
uppercase ID, such as `GPT-Custom`, created through the admin API or by editing its file, ran
without newer default settings. When it starts after an upgrade, the server changes the ID to
`gpt-custom` and renames `GPT-Custom.json` to `gpt-custom.json`. The provider's model name
(`modelId`) stays as it is. The server also updates the places in the configuration that name the
model: apps, workflows, agent profiles, group permissions, platform settings and marketplace
installations. Links and API calls that use the old case still work.

The server leaves an ID unchanged when another model has the same ID in a different case, such
as `GPT` and `gpt`. The startup log then shows a warning like
`Left the models in models/GPT.json, models/gpt.json unchanged`. Rename or delete one of the two
files, then restart the server.

## Property Details

| Property                       | Type    | Default  | Description                                                                                    |
| ------------------------------ | ------- | -------- | ---------------------------------------------------------------------------------------------- |
| `id`                           | String  | -        | **Required.** Unique identifier for referencing the model within the application               |
| `modelId`                      | String  | -        | **Required.** The actual model identifier used when calling the provider's API                 |
| `name`                         | Object  | -        | **Required.** Localized display name (e.g., `{"en": "GPT-4"}`) shown in the user interface    |
| `description`                  | Object  | -        | **Required.** Localized short description (e.g., `{"en": "..."}`) of the model's capabilities |
| `provider`                     | String  | -        | **Required.** Provider identifier. See [Providers](#providers) for valid values                |
| `providerId`                   | String  | -        | Provider entry (Admin → Models → Providers) the model takes its API key from, when it is not the one named after `provider`. Set for models of a [custom LLM provider](#custom-llm-providers); `provider` is then kept equal to that provider's API type |
| `modelType`                    | String  | `chat`   | `chat` (routed through the LLM adapter pipeline), `transcription` (speech-to-text, routed through the transcription provider registry) `tts` (text-to-speech for read aloud) or `entities` (an entity model that content guardrails use to find names and addresses; provider `onnx`, `ner-service` or `presidio`, settings under `entities`). See [Transcription Models](#transcription-models), [Text-to-Speech Models](#text-to-speech-models) and [Content Guardrails](guardrails.md#find-names-and-addresses-with-an-entity-model) |
| `url`                          | String  | -        | API endpoint URL for the model. Supports environment variable references like `${MY_URL}`. Transcription models use a `ws://` / `wss://` realtime URL |
| `endpoints`                    | Array   | -        | The servers of a chat model that runs on several, instead of `url`: 1 to 64 entries with `url` and, optional, `modelId`, `concurrency` and `apiKey`. See [Run One Model on Several Servers](#run-one-model-on-several-servers) |
| `contextWindow`                | Number  | -        | Total input+output token capacity of the model's context window (nullable). Used for fitting documents, the [project](projects.md) load-all budget and showing the user how much capacity is left |
| `maxOutputTokens`              | Number  | -        | Maximum tokens the model may generate in a response, sent to the provider as `max_tokens` / `maxOutputTokens` (nullable). Defaults to 16384 at runtime if unset (never more than half the context window). Reasoning models spend their thinking tokens from this limit, so keep it well above the longest answer you expect |
| `default`                      | Boolean | `false`  | Mark this model as the system-wide default. Only one model should have this set to `true`. See [Model Selection in Apps](#model-selection-in-apps) |
| `enabled`                      | Boolean | `true`   | Whether the model is visible and selectable. Set to `false` to hide without deleting           |
| `supportsTools` | String | `none` | What the model can do with tools: `none` (no tools), `auto` (tools; the model decides whether to call one) or `required` (tools, and the provider accepts a forced tool call, so an app's `toolChoice: "required"` can be enforced). Use `auto` for models that reject a forced tool choice — Claude Opus 5.5, Sonnet 5.5 and Fable 5.1 return a `400` — and for local servers such as vLLM, whose support depends on the installation; an app that requires a tool call then asks the model in words instead. An older boolean value is converted by migration V163. See [Requiring a tool call](tool-calling.md#requiring-a-tool-call) |
| `supportsImages`               | Boolean | -        | Whether the model can process image inputs (deprecated alias for `supportsVision`)             |
| `supportsVision`               | Boolean | -        | Whether the model supports image input (vision capabilities)                                   |
| `supportsAudio`                | Boolean | -        | Whether the model can process audio input                                                      |
| `supportsStructuredOutput`     | Boolean | -        | Whether the model natively supports structured JSON output schemas                             |
| `supportsUsageTracking`        | Boolean | -        | Whether the model reports token usage in its responses                                         |
| `shortPromptsFirst` | Boolean | `false` | vLLM (`provider: "local"`) only: short questions overtake very long prompts while the server is busy. See [Local LLM providers](local-llm-providers.md#let-short-questions-overtake-long-files) |
| `oneLongPromptAtATime` | Boolean | `false` | For your own model server: prompts of 40,000 tokens or more run one after the other on each server. See [Local LLM providers](local-llm-providers.md#answer-very-long-files-one-at-a-time) |
| `maxFileTokens` | Number | - | The longest uploaded file the model gets as a whole, in tokens (at least 20,000). Of a longer file iHub sends the beginning, the outline and the paragraphs that match the question; the model reads the rest with a tool. Empty: no limit. See [Local LLM providers](local-llm-providers.md#limit-the-length-of-files) |
| `sampling`                     | Object  | -        | Optional sampling overrides for this model: `temperature` (0–2), `topP` (0–1) and `topK` (integer ≥ 1). The only way a sampling parameter is ever sent to the provider; a key that is not set is left out of the request. See [Sampling Parameters](#sampling-parameters) |
| `supportsTemperature`          | Boolean | `true`   | Whether the provider accepts sampling parameters for this model. Set `false` for models that reject them — Claude Opus 5, Sonnet 5 and Fable 5.x return a `400` for `temperature`, so the adapter ignores `sampling` instead of failing every request. See [Sampling Parameters](#sampling-parameters) |
| `parallelToolCalls`            | Boolean | `true`   | Only read while the feature **Read-only tool calls side by side** is on (**Admin → Features**). `false` takes this model out: a chat on it runs every tool call alone, in the order the model asked for them. Unset or `true` follows the feature; the field never turns the feature on. In the model's settings it is the checkbox **Read-only tool calls side by side**. See [Tool Calling](tool-calling.md#read-only-tool-calls-side-by-side-preview) |
| `decideSearchFirst`            | Boolean | `true` for provider `local`, otherwise `false` | In a chat with web search, iHub asks the model before each answer whether a search is needed. In the model's settings it is the checkbox **Decide first whether to search**. See [Decide first whether to search](#decide-first-whether-to-search) |
| `subAgents`                    | String  | `allowed` | Only read while the feature **Sub-agents** is on (**Admin → Features**). `normal` caps chats on this model at the level **Normal**, `off` allows no sub-agents. The lower of the app's level and this setting applies; the field never raises the level of an app. In the model's settings it is the field **Sub-agents**. See [Sub-agents](sub-agents.md#turn-it-on) |
| `supportsImageGeneration`      | Boolean | `false`  | Whether the model can generate images                                                          |
| `imageGeneration`              | Object  | -        | Default image generation parameters for this model. See [Image Generation Defaults](#image-generation-defaults) below |
| `apiKey`                       | String  | -        | Per-model API key stored encrypted on the server. Overrides the environment-level API key for this model only |
| `config`                       | Object  | -        | Provider-specific configuration options passed directly to the adapter (record of any key-value pairs) |
| `concurrency`                  | Number  | -        | Maximum number of concurrent in-flight requests to this model (1-100). Use to prevent rate-limit errors on low-quota plans |
| `requestDelayMs`               | Number  | -        | Optional delay in milliseconds between API requests for this model (0-10000)                  |
| `connectTimeoutMs`             | Number  | -        | Override the connect ceiling for this model (0-300000, `0` disables); empty uses the provider's value, else the installation default of `30000`. It bounds establishing the connection (DNS, TCP, TLS) only, not the time the model takes to its first chunk; raise it for an endpoint that is slow to accept connections — see [Stream deadlines](llm-client.md#stream-deadlines) |
| `streamIdleTimeoutMs`          | Number  | -        | Override the maximum gap between two chunks of a live stream for this model (0-300000, `0` disables). Empty: the provider's value, else the installation's — see [Stream deadlines](llm-client.md#tuning-the-ceilings)                     |
| `thinking`                     | Object  | -        | Extended thinking configuration for models that support it. See [Thinking Configuration](#model-thinking-configuration) below |
| `nativeWebSearch`              | Object  | -        | Native (provider-run) web search settings for this model. See [Native Web Search](#native-web-search) below |
| `promptCaching`                | Object  | provider default | `{ "enabled": true \| false }` — whether iHub marks prompts for the provider's prompt cache. See [Prompt Caching](#prompt-caching) below |
| `contentMarking`               | Object  | `{ "text": { "by": "none" } }` | How the model's output (text, image, audio) is marked as AI generated. See [Output Marking](#output-marking-contentmarking) below |
| `hint`                         | Object  | -        | Message displayed when this model is selected. See [Model Hints](#model-hints) for full documentation |

## Run One Model on Several Servers

When one graphics card cannot serve all your users, run the same model on several servers. iHub
spreads the chats over them. You need no load balancer in between.

1. Open the model in **Admin → Models**.
2. Below **API URL**, select **Add another server**. The API URL becomes **Server 1**.
3. Enter the address of the second server. Add more servers the same way.
4. Set **Concurrency** to the number of answers one server can write at the same time. Without a
   value, iHub uses the limit of the installation (`requestConcurrency`, 25 by default). A server can have its own value.
5. Save, then select **Test**. The test asks every server and reports the first one that fails.

If a server serves the model under another name, enter that name as **API Model ID** of the server
(`modelId`). Without it, iHub uses the name of the model.

```json
{
  "id": "qwen3-6-35b",
  "provider": "openai",
  "modelId": "Qwen3.6-35B-A3B",
  "concurrency": 30,
  "endpoints": [
    { "url": "https://gpu-01.example.com/v1/chat/completions" },
    {
      "url": "https://gpu-02.example.com/v1/chat/completions",
      "modelId": "qwen3.6-35b-fp8",
      "concurrency": 20
    }
  ]
}
```

What iHub does with the servers:

- **A chat stays on one server.** The server keeps the chat's history in its cache, so the next
  answer starts sooner. Tool calls and sub-agents of the chat use the same server.
- **A full server passes new calls on.** The chat then stays on the server it moved to, because its
  history is now there.
- **A server that fails is skipped** for 30 seconds, and for up to 5 minutes while it keeps failing.
  This applies to connection errors, timeouts, server errors (5xx) and rate limits (429).
- **The person notices no failure before the first word.** iHub sends the call to the next server.
  An answer that breaks off later fails as with one server.

Good to know:

- **Two different models side by side** also work, for example the same model in two sizes of its
  weights during a change. Each chat stays on one of them, but the person does not see which one
  answered. All servers share the other settings of the model, such as tools and context window.
- **Keys:** a server without its own API key gets the key of the model. iHub stores the keys
  encrypted and never shows them. When you add a server that uses the model's key, enter that key
  again.
- **A server that cannot be reached** delays a call by the connect timeout, 30 seconds by default.
  Lower **Connect Timeout (ms)** (`connectTimeoutMs`) for servers in your own network. A server that
  accepts the connection and then sends nothing is a different case: see
  [Stream deadlines](llm-client.md#stream-deadlines).
- **Set the context window** (`contextWindow`). Without it, iHub uses the smallest window the servers
  report, and shortens long chats early until every server has reported one.
- **Several iHub pods** count their calls separately. Divide **Concurrency** by the number of pods.
- **Not available** for AWS Bedrock and for models that are not chat models. They keep one address.

To see which server answered, open the [evidence record](chat-evidence.md) (`calls[].endpoint`). The
metrics `ihub.model.endpoint.calls` and `ihub.model.endpoint.down_marks` show the load and the
failures of each server ([Telemetry](telemetry.md)).

## Output Marking (`contentMarking`)

Declares what the provider (or iHub) does to mark this model's generated text as AI generated, for the
provenance object every output carries (see [Provenance Records](provenance.md)). Chat models only.

```json
{ "contentMarking": { "text": { "by": "provider", "scheme": "synthid", "statementRef": "Provider DPA, annex 3" } } }
```

| Field | Notes |
| --- | --- |
| `text.by` | `none` (default): no marking. `provider`: the provider marks the output; set it only on the provider's written statement, because iHub cannot check it and reports `applied: true` on your word. `ihub`: the vLLM text watermark for self-hosted models (`provider` `local`, or `openai` pointed at vLLM; any other provider is rejected); the vLLM server holds the key, iHub holds none. Requires `scheme: "vllm-gumbel"`; reported as applied only for requests that are not greedy and not structured output. See [Text Watermarking](ai-act-text-watermarking.md). |
| `text.scheme` | Free label, at most 64 characters (`synthid`). |
| `text.keyId` | Not used with `ihub` (rejected): the vLLM server holds the key. |
| `text.detectorUrl` | `ihub` only, optional: another detection endpoint, such as a standalone `if-vllm-detector`. Without it, the watermark is detected at the if-vllm image next to the model URL (`/watermark/v1/detect`), or, for a model whose chat goes through an iFinder Model Gateway, by that gateway. The model's API key goes with it only on the model URL's own host. Left out of the public model list. |
| `text.statementRef` | A document name or URL of the written statement. Kept as a reference only, never opened, and left out of the public model list. |

Image-generating models declare what the provider embeds under `image`, the same way:

```json
{ "contentMarking": { "image": { "by": "provider", "scheme": "synthid", "statementRef": "Provider DPA, annex 3" } } }
```

| Field | Notes |
| --- | --- |
| `image.by` | `none` (default) or `provider`. iHub applies no image mark of its own, so `ihub` is rejected here. Set `provider` only on the provider's written statement: iHub cannot detect SynthID and reports `declared` on your word. |
| `image.scheme` | Free label, up to 100 characters (`synthid`, `c2pa`). |
| `image.statementRef` | Reference to the written statement. Kept as a reference only. |

`image` applies to a model with `supportsImageGeneration`; **Admin → Models** shows an *Image marking* section
for such a model, and choosing *Not marked* removes the member. The value appears as
`provider_marking.declared` in the record of each generated image; see
[Provenance Records](provenance.md#images-provider-marks-3328). A model you create by hand counts as `none` until
you declare it; models imported from Google and Anthropic are filled in, see [below](#filled-in-on-import). Read aloud
(text-to-speech) has no marking and no record.

A model without the block counts as `none`. **Admin → Models** shows "Not marked" in the *Output marking*
column as a hint and has an *Output marking* section in the editor. There is no gate: a model that is not
marked still works.

### Filled in on import

A model imported from a provider that says how it marks its output (**Import models**, or **Sync models** on the
provider's page) takes over that declaration, so it does not have to be entered model by model. iHub never infers it
from a provider's name: only the providers and models below get one.

| Provider | Model | Declared |
| --- | --- | --- |
| Google | Gemini chat model (`gemini-…`) | `contentMarking.text`: `{ "by": "provider", "scheme": "synthid", "statementRef": … }` |
| Google | Gemini image model (`gemini-…-image…`, Nano Banana) | The same under `text` and `image`, and `supportsImageGeneration: true` |
| Google | Gemma and other open models, embeddings, speech, Imagen | Nothing |
| Anthropic | The Claude models Anthropic's page marks for text: Fable 5.2, 5.1 and 5; Mythos 5.2, 5.1 and 5; Opus 5.5, 5, 4.8, 4.7, 4.6 and 4.5; Sonnet 5.5, 5, 4.6 and 4.5; Haiku 5.5 and 4.5 | `contentMarking.text`: `{ "by": "provider", "scheme": "synthid-text", "statementRef": … }` |
| Anthropic | Opus 4.6, Opus 4.5, Sonnet 4.5 and Haiku 4.5 | The same, but only when the provider's base URL is `api.anthropic.com`: the page lists these four for Anthropic's own API only, not for the cloud partners (AWS, Google Cloud, Microsoft Foundry) |
| Anthropic | Every other Claude model (for example Opus 4.1, Sonnet 4) | Nothing |
| Mistral | All | Nothing: Mistral signed Section 1 of the Code of Practice (marking and detection), but publishes no technical description of a mark for its API or Le Chat |
| Any other provider | All | Nothing |

`statementRef` is the provider's own page: Google's SynthID page (`Google DeepMind, SynthID: https://deepmind.google/technologies/synthid/`)
and Anthropic's "How Claude marks AI-generated content" (`https://support.claude.com/en/articles/16266773-how-claude-marks-ai-generated-content`).
You can change or remove a declaration under **Admin → Models → Output marking**. The import dialog shows a note
when a selected model carries one.

What iHub can and cannot do with it:

- **Text:** only the provider's statement is recorded. There is no public detector for SynthID-Text on Google's API
  output, and Anthropic's detection API is in private preview, so `_verify` reports the declared scheme and nothing it
  measured.
- **Anthropic's watermark** is always on (there is no setting to switch it off) and a version of the SynthID-Text
  approach. It is statistical: it is not applied where an exact output is required (code syntax, arithmetic), and
  heavily edited, paraphrased or translated text may lose it. Only the models named above are declared, which is the
  list of Anthropic's page; a Claude model Anthropic does not name there (for example Opus 4.1) is left without one,
  and you can declare it by hand once Anthropic names it. New models are added to the list as the page names them.
- **Claude Sonnet 4.6** may not carry the watermark when `temperature`, `top_p` or `top_k` is set to a non-default
  value. The import sets none of them, and **Sync models** does not offer the declaration to a Sonnet 4.6 that sets
  one under [Sampling Parameters](#sampling-parameters). If you set one later on a model that declares the
  watermark, remove the declaration or the sampling setting.
- **Images:** SynthID cannot be detected by iHub either, so the record says `declared`. If an image also carries a
  C2PA manifest (some Google and OpenAI image models), iHub reads it from the stored bytes and records issuer,
  `digitalSourceType` and whether one is present, see [Provenance Records](provenance.md#images-provider-marks-3328).
  The image bytes are never decoded or re-encoded between Google's answer and the download, so the marks survive.
- **Sync only fills in what is missing.** A member that is absent or `none` is offered the declaration; a marking you
  entered stays. A "Not marked" you chose on purpose looks the same as the default `none` and is offered again:
  untick it in the dialog.

## Sampling Parameters

iHub does not set a temperature. Apps, prompts, agents and workflows carry no sampling
setting, and neither does the chat: current models are tuned for specific sampling values
by their vendor, so the provider's (or the model's) own defaults apply. A `temperature` sent
by a client of the [OpenAI-compatible API](openai-compatible-api.md) is accepted but ignored.

When a model needs different values, set them on the model with `sampling`. It is the
only place a `temperature`, `top_p` or `top_k` is ever taken from, and it applies to
every request to that model:

```json
{
  "id": "qwen3-local",
  "modelId": "Qwen/Qwen3-32B",
  "provider": "local",
  "sampling": {
    "temperature": 0.6,
    "topP": 0.95,
    "topK": 20
  }
}
```

| Key           | Type    | Range     | Description                                 |
| ------------- | ------- | --------- | ------------------------------------------- |
| `temperature` | Number  | 0–2       | Randomness of the output                    |
| `topP`        | Number  | 0–1       | Nucleus sampling: the probability mass kept |
| `topK`        | Integer | 1 or more | Number of highest-ranked tokens considered  |

Every key is optional. A key that is not set is left out of the request, so the
provider's default applies. For a [vLLM](local-llm-providers.md) server that default is
the model's `generation_config.json`, that is, the values the model vendor recommends —
leave `sampling` unset and vLLM serves the model the way it was meant to run.

Which adapters send which parameter (the column is the `provider` of the model):

| Provider                  | `temperature` | `topP`        | `topK`        |
| ------------------------- | ------------- | ------------- | ------------- |
| `openai`                  | yes           | yes (`top_p`) | no            |
| `local` (vLLM)            | yes           | yes (`top_p`) | yes (`top_k`) |
| `mistral`                 | yes           | yes (`top_p`) | no            |
| `anthropic`               | yes           | yes (`top_p`) | yes (`top_k`) |
| `google`                  | yes           | yes (`topP`)  | yes (`topK`)  |
| `bedrock`                 | yes           | yes (`topP`)  | no            |
| `openai-responses`        | no            | no            | no            |
| `iassistant-conversation` | no            | no            | no            |

A value an adapter does not send is ignored without an error. `openai-responses` always
sends `reasoning`, and the reasoning models behind it (GPT-5 and newer) reject sampling
parameters, so it never sends them. The iAssistant adapter has no sampling parameters.

iHub does not check `sampling` against what a particular model accepts: it sends the keys
that are set. Some models take only one of `temperature` and `topP`. Claude Haiku 4.5 on
Anthropic or Bedrock, for example, rejects a request that sets both. For such a model set
just one of the two; the provider's error names the parameters when a request is refused.

### Models that reject sampling parameters

Anthropic removed sampling parameters from its newer reasoning models. On Claude
Opus 5, Claude Sonnet 5, Claude Fable 5.x and Claude Opus 4.7/4.8, sending
`temperature` returns a `400` and the request fails outright — there is no
graceful degradation. Set `supportsTemperature: false` on those model configs and
the whole `sampling` block is ignored for the model: the Anthropic adapter sends no
`temperature`, `top_p` or `top_k`.

```json
{
  "id": "claude-opus-5",
  "modelId": "claude-opus-5",
  "provider": "anthropic",
  "supportsTemperature": false
}
```

`supportsTemperature` therefore marks a model that rejects sampling parameters, while
`sampling` supplies the values for a model that accepts them. Older models
(Claude Haiku 4.5 and earlier, and every other provider) accept sampling parameters,
so leave the flag unset for them.

## Tools

Tools are the actions of installed integrations (Admin → Integrations). Apps, workflow nodes and agent
profiles get them by binding the installation under `integrations`; tool files are no longer used and there is no tool
list in a config. A model must support tool calling (`supportsTools`) when it runs with a bound
integration or with web search. See [Integrations](integrations.md).

### Decide first whether to search

Small models often answer from memory, even when the app has web search and the facts have changed.
With **Admin → Models → (model) → Decide first whether to search** (`decideSearchFirst`), iHub asks the
model before each answer whether a web search is needed. If it is, the search comes first. The setting
is on for models of the provider `local` and off for all others until you change it.

- It works only in a chat where one of the [search engines](web-tools.md) (such as Brave, Staan or
  SearXNG) is on. The model provider's own web search is not affected.
- The question is a short model call of its own, with the last messages of the chat and no reasoning.
  It adds about one second to an answer without a search.
- The model's server must accept a forced tool call (`tool_choice: "required"`). vLLM does. When a
  server refuses it or needs more than 30 seconds, the answer starts without the question.
- An app's own `toolChoice` has priority.

## Providers

The system currently supports the following providers:

1. **OpenAI** (`provider: "openai"`)
   - Compatible with the OpenAI Chat Completions API format
   - Examples: GPT-3.5 Turbo, GPT-4
   - Endpoint: `/v1/chat/completions`

2. **OpenAI Responses API** (`provider: "openai-responses"`)
   - Compatible with the new OpenAI Responses API format for GPT-5 and newer models
   - Provides enhanced reasoning capabilities, built-in tools, and improved performance
   - Endpoint: `/v1/responses`
   - Features:
     - Better performance with reasoning models like GPT-5
     - Agentic loop with built-in tools (web search, file search, code interpreter, etc.)
     - Lower costs due to improved cache utilization (40-80% improvement)
     - Stateful context with `store: true` by default
     - Flexible inputs (string or array of messages)
     - Structured outputs via `text.format`
   - Examples: GPT-5

3. **Anthropic** (`provider: "anthropic"`)
   - Compatible with the Anthropic Messages API format
   - Examples: Claude Opus 5, Claude Sonnet 5, Claude Haiku 4.5, Claude Fable 5.1
   - Models from Claude Opus 4.7 onwards reject sampling parameters; set `supportsTemperature: false` on those configs (see [Sampling Parameters](#sampling-parameters))

4. **Google** (`provider: "google"`)
   - Compatible with the Google Gemini API format
   - Examples: Gemini 3.8 Flash, Gemini 3.1 Pro, Nano Banana Pro
   - `thinking.budget` is rejected on every provider; reasoning effort is `thinking.level` (see [Thinking Configuration](#model-thinking-configuration))

5. **Mistral** (`provider: "mistral"`)
   - Compatible with Mistral's La Plateforme API format
   - Examples: Mistral Large 3, Mistral Medium 3.5, Mistral Small 4

6. **Local Models** (can use any provider format they're compatible with)
   - Self-hosted models accessible via localhost or network
   - Example: Local vLLM implementation

7. **iAssistant Conversation** (`provider: "iassistant-conversation"`)
   - Connects to an IntraFind iAssistant service for retrieval-augmented conversations
   - Requires `iAssistant.baseUrl` configured in `platform.json`
   - Uses the iAssistant profile and search settings defined at the platform or app level

8. **AWS Bedrock** (`provider: "bedrock"`)
   - Calls the unified [Bedrock Converse / ConverseStream API](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html)
   - Authentication uses a long-lived **Bedrock API key** as `Authorization: Bearer …` (no AWS SDK or SigV4 signing required)
   - Region is configured per-model via `config.region` (default `eu-central-1`); the value `global` selects the cross-region inference profile prefix
   - Model IDs accept either bare foundation IDs (`anthropic.claude-3-5-sonnet-20241022-v2:0`) or pre-prefixed inference profile IDs (`us.…`, `eu.…`, `apac.…`, `global.…`); the adapter auto-prepends the cluster prefix when the chosen region requires it
   - Supports text, vision (`png/jpeg/gif/webp`), tool calling, parallel tool use, streaming, and reasoning (extended thinking)
   - Bedrock service limits are enforced by the server-side adapter before each request: max 5 documents per request and a strict filename character allowlist (alphanumerics, single spaces, `-`, `()`, `[]`)
   - See [AWS Bedrock](#aws-bedrock) below for full setup instructions

## Custom LLM Providers

A gateway that serves many models behind one API key — T-Systems AI Foundation Services (LLM Hub),
a company LLM proxy, a shared vLLM server — is set up as its own provider under **Admin →
Models → Providers → Add provider**:

![Create a new LLM provider: name, ID, description, API type, base URL, model gateway and API key](assets/screenshots/admin-provider-new.png)

| Field | Description |
| ----- | ----------- |
| Name, ID, Description | Plain text. The ID cannot be changed later, and cannot be the name of an API type (`openai`, `openai-responses`, …) |
| API type | The API the endpoint speaks: `openai` (OpenAI-compatible — LLM Hub, LM Studio, …), `local` (vLLM, through the vLLM adapter), `mistral`, `openai-responses`, `anthropic` or `google` |
| Base URL | Optional. The API base the provider's models are listed from when you import them. Chat requests do not use it: they go to each model's own **API URL**, which is built from the base URL when the model is created. Changing the base URL moves the linked models along (see below) |
| API key | Stored encrypted on the provider and used by all of its models |

Models link to the provider with `providerId`; their `provider` is the provider's API type. The
model editor lists custom providers under **Provider**, and changing a provider's API type moves
all of its models with it. The provider page lists its linked models, and a provider that still
has models cannot be deleted.

```json
{
  "id": "llmhub-gpt-oss-120b",
  "modelId": "gpt-oss-120b",
  "url": "https://llm-server.llmhub.t-systems.net/v2/chat/completions",
  "provider": "openai",
  "providerId": "llmhub"
}
```

The API key of a linked model is the model's own `apiKey` if it has one, otherwise the key stored
on its provider. A linked model never uses the key of its API type, so an LLM Hub model speaking
the OpenAI API is never sent the OpenAI key.

## Importing Models from an Endpoint

**Admin → Models → Import models** reads the model list of an endpoint and creates the models
you pick, so they need not be typed in one by one.

![Import models from URL with the OpenRouter provider and its API key field](assets/screenshots/admin-models-import.png)

1. Choose the provider the models belong to, or **+ New provider** to create one with a name, ID,
   API type and API key. The key is stored on the provider, not on the models. Opening **Import
   models** on a provider's page preselects it and uses its stored key and base URL.
2. Enter the endpoint URL: the API base (`https://llm-server.llmhub.t-systems.net/v2`), its
   `/models` listing, or a chat completions URL. A bare host is read as `<host>/v1` (`<host>/v1beta`
   for Google). Choosing a provider fills in its stored base URL, which you can change for this
   import. Leave the API key empty for endpoints without authentication, such as a local vLLM
   server.
3. **Load models** calls `GET <base>/models` and lists what it returns. The endpoint's own
   metadata is used where it reports it: display name, context window and output limit (vLLM
   `max_model_len`, LLM Hub `meta_data`, Mistral `max_context_length`, Google token limits),
   image input, tool support and end-of-life date. Embedding, transcription, audio, image and
   moderation models are marked and not selected by **Select all**. Models already configured for
   the same endpoint show as **Already added**. Gemini models and the Claude models Anthropic names come with the output marking their provider declares
   for them ([EU AI Act](#filled-in-on-import)), shown in a note under the list.

   Speech models are imported for the backend that runs them, ready for voice input, recording
   and read aloud. With the provider they keep the provider's key.

   | Listed model                                                                   | Imported as                                                                                       |
   | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
   | Whisper on an OpenAI-compatible endpoint (LLM Hub reports `model_type: "STT"`) | [Transcription model](#transcription-models) on the endpoint's `/audio/transcriptions`            |
   | Gemini transcription (`gemini-…-transcribe`)                                   | Transcription model on the Gemini Files API (`google-transcribe`)                                 |
   | Gemini live transcription (`gemini-…-transcribe-live`)                         | Transcription model on the Gemini Live API WebSocket (`google-live`)                              |
   | Gemini text-to-speech (`gemini-…-tts`)                                         | [Text-to-speech model](#text-to-speech-models) on the model's `streamGenerateContent`            |
   | Voxtral realtime transcription (`voxtral-…-transcribe-realtime-…`)             | Transcription model on Mistral's realtime WebSocket (`…/audio/transcriptions/realtime`)           |
   | Voxtral text-to-speech (`voxtral-…-tts-…`)                                     | Text-to-speech model on Mistral's `/audio/speech`                                                 |

   A speech model iHub has no backend for, such as Mistral's batch transcription or OpenAI's
   text-to-speech, is listed but cannot be picked.
4. Adjust the iHub model IDs if needed (an ID prefix applies to all of them), and **Import**.
   With **+ New provider**, you can also pick no model and choose **Create provider without
   models**: the provider is created with the endpoint's normalized base URL and the key, for an
   endpoint that lists no models yet or to import its models later.

The built-in providers ship with their public API base, so importing from them needs no URL:

| Provider   | Base URL                                           |
| ---------- | -------------------------------------------------- |
| OpenAI     | `https://api.openai.com/v1`                        |
| Anthropic  | `https://api.anthropic.com/v1`                     |
| Google     | `https://generativelanguage.googleapis.com/v1beta` |
| Mistral AI | `https://api.mistral.ai/v1`                        |
| OpenRouter | `https://openrouter.ai/api/v1`                     |

To list models from a proxy or a regional endpoint, change the provider's base URL under
**Admin → Models → Providers**. Each model stores its own **API URL**, built from the base URL
when it was imported or connected. When you save a new base URL, every model linked to the
provider whose **API URL** starts with the old base URL is moved along: the old base is replaced
by the new one and the rest of the URL is kept (`https://old.example.com/v1/chat/completions`
becomes `https://new.example.com/v1/chat/completions`). Each moved model gets an entry in its
change history and in the audit log. The provider page then says how many linked models now use
the new address and lists any linked model it left alone because its **API URL** does not start
with the old base URL (an address set by hand); change those under **Admin → Models** if they
should move too. Models of other providers are never changed. **Local LLM** has no base URL:
enter your server's address, such as `http://localhost:8080/v1`.

[OpenRouter](https://openrouter.ai) ships as a provider (ID `openrouter`, OpenAI-compatible, base URL `https://openrouter.ai/api/v1`). Choose **OpenRouter** in the provider list, enter your OpenRouter key and load the models. When a provider has no key stored yet, the dialog asks for one: it is used for the listing and saved encrypted on the provider when you import. Leave it empty to use the provider's environment variable (`OPENROUTER_API_KEY`). The key and base URL can also be set under **Admin → Models → Providers**.

Supported listings: OpenAI and every OpenAI-compatible server (vLLM, LM Studio, Ollama, LLM Hub,
OpenRouter, Together, Groq), Mistral, Anthropic, Google and the iFinder Model Gateway. The call goes through the platform's
proxy and SSL settings; it does not follow redirects, so a key is never sent to a host other than
the one entered. The import fills in only what the endpoint reports — check tool support and test
each model before enabling it for users.

**Azure OpenAI.** Paste the URL copied from Azure, for example
`https://<resource>.openai.azure.com/openai/responses?api-version=…`. Hosts under
`.openai.azure.com`, `.cognitiveservices.azure.com` and `.services.ai.azure.com` are recognised, and
the list is read from `/openai/v1/models` whatever path was pasted. Azure lists the models a resource
offers, not its deployments, and calls a model by its deployment name, so the dialog shows a
**Deployment name** field for every selected model: fill it in for each. If the pasted URL carries an
`api-version` and the provider's API type is OpenAI Responses, the imported models keep the
`…/openai/responses?api-version=…` URL.

**iFinder Model Gateway.** The [iFinder Model Gateway](https://github.com/intrafind/ifinder) is an
OpenAI-compatible proxy in front of vLLM, Azure OpenAI and Mistral deployments. It has its own
listing and proxy routes, so it is a provider kind of its own: tick **This endpoint is an iFinder
Model Gateway** when creating the provider in the import dialog, or choose **iFinder Model Gateway**
under **Model gateway** on the provider's page. Enter the gateway root (`https://gateway:9614`) and
the gateway **project API key** as the provider's key. A gateway with no projects is open; leave the
key empty then.

iHub reads `GET /v1/gateway/models`, which lists the models the key's project may use, and calls
every model through the gateway's auto-select route `/v1/gateway/proxy/…`. The gateway picks a
healthy deployment from the model ID, so a model keeps working when a backend is replaced. What the
gateway reports decides how a model is imported; nothing is guessed from its name:

| Gateway reports                      | Imported as                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `CHAT`                               | Chat model on `/v1/gateway/proxy/chat/completions`; context window from `max_model_len`                       |
| `CHAT` with modality `VISION`        | Chat model with image input                                                                                   |
| `REALTIME`, dialect `OPENAI` (vLLM)  | Transcription model on the `vllm-realtime` backend, `wss://…/v1/gateway/proxy/realtime?model=<id>`            |
| `REALTIME`, dialect `MISTRAL`        | Transcription model on the `mistral` realtime backend, `wss://…/v1/gateway/proxy/realtime`                    |
| `EMBEDDING`, `NER`, Azure `REALTIME` | Listed but cannot be picked: iHub has no embedding model type, cannot run NER, and Azure realtime is unverified |

The adapter follows the gateway's `api_type`: `MISTRAL` models use the **Mistral** adapter,
`OPENAI` and `AZURE_OPENAI` models use the provider's API type (**OpenAI-compatible**, or **vLLM /
self-hosted** when most backends are vLLM). Unlike other providers, changing a gateway provider's
API type does not rewrite its models, because they speak different dialects, and the gateway
setting cannot be removed while a model still uses its own dialect (delete or relink those models
first). Models of a gateway provider run without a key when none is configured; a gateway that
requires one answers 401. The gateway does not
support tool calling yet, so imported chat models have **Tool support** set to none. Raise it for
a model once the gateway supports it. Realtime transcription needs `wss://` when a key is sent to the
Mistral backend.

**Keeping the models in line with the provider.** A provider's models change over time: on an iFinder
Model Gateway deployments are added and retired, a context window is corrected, a model moves to another
dialect; on Google, Gemini versions are retired and new ones appear; on Anthropic and AWS Bedrock, new models appear. On the provider's page
(**Admin → Models → Providers →** the gateway, **Google**, **Anthropic** or **AWS Bedrock → Linked models**), **Sync models** asks the provider what it
lists now and compares that with the models imported from it. Nothing changes until you apply your choice. The
dialog shows three groups. Changes and gone models start ticked, so a plain **Apply** brings the imported models in line. **New models start unticked**: importing one makes it available to users, so a model you left out on purpose is never imported by accident. Tick the ones you want.

| Group                       | What it means                                                                                     | When applied                                                                     |
| --------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Changed at the provider** | An imported model differs from the provider: URL, adapter, context window, image input (gateway only) or, for Google and Anthropic, the EU AI Act marking it does not declare yet | The model is updated to match; the old and new values are shown                  |
| **New at the provider**     | The provider lists a model nobody imported                                                        | The model is imported, as in **Import models**                                   |
| **No longer available**     | An enabled imported model the provider no longer lists, or now lists as something iHub cannot run | The model is **disabled**, not deleted: apps may still use it                    |

Models iHub cannot run (embedding, NER) are never offered, a model you disabled yourself is not
reported as gone, and a model you configured by hand for the same endpoint counts as imported. Using
the vLLM adapter instead of the OpenAI one for an OpenAI-dialect model is your choice and is not
reported. A context window the provider does not report is left as you set it, and so is image input: Google's
listing does not report it, so a Google model is never changed on that account. The marking is only ever
added to a member that does not declare one (see [Filled in on import](#filled-in-on-import)). Anthropic's listing names
the dated snapshot of a model before the 4.6 generation (`claude-haiku-4-5-20251001`), while a config often uses the
alias (`claude-haiku-4-5`): an alias is matched to its snapshot, so that model is compared like any other and the
snapshot is not offered again as a new model. A model that is missing from an Anthropic listing is never reported as
gone. AWS Bedrock lists its models per AWS region: the sync reads the listing of the provider's region (else
`AWS_REGION`, else `AWS_DEFAULT_REGION`, else eu-central-1) and compares only the models of that region, so a model you imported in another
region is neither changed nor reported as gone; a new model is imported with that region. A Bedrock model missing
from the listing is never reported as gone either, since a model can name an application inference profile or a
custom model the listing does not show. A region on the provider that is not an AWS region stops the sync with an
error instead of reading another region. Each applied item has its own result, so one failure does not stop the others.

### Syncing a single model

Every model that belongs to a gateway, **Google**, **Anthropic** or **AWS Bedrock** provider has a **Sync with provider** button in its
editor (**Admin → Models →** the model, under *Provider*). It opens the same dialog, limited to that model: what
changed at the provider (URL, adapter, context window, image input, the EU AI Act marking it does not declare yet) and,
if the provider dropped it, the offer to disable it. New models at the provider are not shown there; they belong to the
provider's **Sync models**. The sync writes the saved model, so the button waits while the form has unsaved changes;
after you apply, the form shows the updated model.

The **EU AI Act** page links to it: a model whose provider declares an output mark that the model does not carry shows
a hint with **Sync with provider**, which opens the model with this dialog already open. A provider that declares
nothing (Mistral, OpenAI, local servers) keeps the plain "not marked" hint.

Two iHub models can point at one gateway model (**Clone** keeps the model ID and the provider). Each is its own item and its own pick: a changed or gone model is named by its iHub model, in `modelId`, which a `changed` or `removed` pick must carry.

Applying is done by the server, not by chaining model calls from the browser: it asks the provider
again, applies only the picks that still match what the provider reports (anything else comes back
`skipped`: run the sync again), and reads and writes each model's stored file. Each item has its own
result and one failure does not stop the others. Every changed model is written to the audit log
and the model's change history.

| Endpoint                                                  | Purpose                                                                      |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /api/admin/providers/{providerId}/_model-drift`      | The comparison: `{ modelsUrl, items }`. Writes nothing                        |
| `POST /api/admin/providers/{providerId}/_sync-models`     | Apply a pick: body `{ items: [{ kind, remoteId, modelId? }] }`, answer `{ items: [{ kind, remoteId, modelId, status, detail }] }` with `status` one of `applied`, `skipped`, `failed` |

Both need an admin and answer `404` for an unknown provider, `400` for one that is not a gateway, Google or
Anthropic provider or has no base URL, and `502` (`UPSTREAM_ERROR`, with `details.reason`) when the provider
cannot be asked, in which case nothing is changed.

The import uses `POST /api/admin/models/_discover` (with `gateway: "ifinder-model-gateway"` for a gateway), which
returns the normalized list without storing anything, and then the regular `POST /api/admin/providers` and `POST /api/admin/models`.

## Models on a New Installation

A new installation ships only local models, all disabled: **Local vLLM** (chat,
`http://localhost:8080/v1`), **Voxtral Mini (Transcription)** (self-hosted Voxtral realtime on vLLM,
`ws://localhost:8080/v1/realtime`) and **iAssistant Conversation**. No cloud model is preconfigured.
Until a provider has a key, a chat model is enabled and one is the default, **Admin → Models**
shows the strip **Set up your models** with the next step (see
[Set up models in the admin UI](#set-up-models-in-the-admin-ui)). The setup wizard ends with a
shortcut to import the models of the provider it connected. The first chat model you enable becomes the default model.

The cloud model configurations earlier versions shipped (Gemini, Claude, GPT-5, Mistral, Voxtral
on Mistral's API, and the Gemini transcription and text-to-speech models) are in the **iHub
Official Marketplace** under **Admin → Marketplace**, with the settings they
shipped with, such as a preset voice. Existing installations keep the models they have.

## Models from the Marketplace

A model installed from **Admin → Marketplace** brings its own configuration, including the
endpoint `url`. The installer drops any `apiKey` from the item, but when the model has no key of
its own, iHub uses the provider's key (the provider configuration or its environment variable,
such as `OPENAI_API_KEY`) — so testing or using the model sends that key and the prompts to the
model's `url`.

Review such a model before you test or enable it: check the endpoint URL and the other settings
on its edit page. The marketplace detail panel and the model's edit page both show this reminder,
and a model is installed from its detail panel rather than straight from the browse grid.

## AWS Bedrock

### Authentication

The adapter uses Bedrock's long-lived API key feature. Mint a key in the AWS console (Bedrock → API keys → Create API key) and configure it via any of:

- **Per-model:** encrypted `apiKey` field on the model JSON (set via Admin → Models → Edit)
- **Per-provider:** encrypted `apiKey` field on the `bedrock` provider in `providers.json` (set via Admin → Models → Providers)
- **Environment:** `BEDROCK_API_KEY=<key>`

Resolution order matches every other provider: model.apiKey → providers.json → env. Keys configured via the admin UI are encrypted at rest using AES-256-GCM.

The adapter needs no AWS SDK and no access key pair: the API key is sent as `Authorization: Bearer <key>` to `bedrock-runtime.<region>.amazonaws.com`, through the same proxy and SSL whitelist (`ssl.domainWhitelist`) as every other model call.

### Region configuration

The region is set on the **AWS Bedrock provider** (Admin → Models → Providers → AWS Bedrock → **AWS region**, stored as `config.region` in `providers.json`) and can be overridden per model via `config.region` in the Admin Model Editor. Both accept an AWS region code or `global`; anything else is refused when saved (`400`). A value that is set but is not a region (a hand-edited file, the legacy placeholder `apac-northeast-1`, a typo such as `us-east1`, an invalid `AWS_REGION`) is never put into the host name and never replaced by the next source or the default: the model call fails with the error code `INVALID_REQUEST` (provider code `BEDROCK_REGION_INVALID`), and the message names the value and where it is set. Administrators see it in the model test and in the chat; other users see that the model call failed. Values:

| Value | Behavior |
| --- | --- |
| `eu-central-1`, `eu-west-1`, `eu-west-3`, … | Frankfurt / Ireland / Paris. Auto-prepends `eu.` for inference-profile-required models. |
| `us-east-1`, `us-west-2`, … | Auto-prepends `us.` for inference-profile-required models. |
| `ap-northeast-1`, `ap-…` | Auto-prepends `apac.`. |
| `global` | Auto-prepends `global.` and routes to the source region `eu-central-1`. Supported by the Anthropic Claude 4 family. |

If you write the modelId with an explicit profile prefix (`us.`, `eu.`, `apac.`, `jp.`, `au.`, `ca.`, `us-gov.`, `global.`, e.g. `us.anthropic.claude-sonnet-4-6`) the adapter sends it as-is. Such a model only works while the region belongs to that geography: after changing the provider region from `eu-central-1` to `us-east-1`, re-add models that carry `eu.` ids.

Fallback order: `model.config.region` → `providers.json` `bedrock.config.region` → env `AWS_REGION` / `AWS_DEFAULT_REGION` → default `eu-central-1`. Only an empty source is skipped; the first one that is set decides.

### Adding models with "Connect a model provider"

The **AWS Bedrock** tile of the guided flow (Admin → Models → Providers → Add provider) asks for the region (prefilled with the region the server uses today: the provider's, else `AWS_REGION`, which `GET /api/admin/providers` sends as the read-only `effectiveRegion` of the Bedrock entry) and the API key (a key already stored on the provider, or `BEDROCK_API_KEY`, is used when the field is left empty), then lists the region's models:

- `GET https://bedrock.<region>.amazonaws.com/foundation-models` (`ListFoundationModels`) and `GET …/inference-profiles?type=SYSTEM_DEFINED` (`ListInferenceProfiles`), with the same Bearer key. The key's IAM identity needs `bedrock:ListFoundationModels` and `bedrock:ListInferenceProfiles` (both in the `AmazonBedrockLimitedAccess` policy that Bedrock API keys get by default).
- A model Bedrock serves on demand is offered under its own id; a model it serves only through a cross-region inference profile under the profile id of the region's geography (`eu.anthropic.claude-sonnet-4-…` for `eu-central-1`). With `global`, only models with a `global.` profile can be picked. Embedding and image models, and models without a profile in the region, are listed but cannot be picked; provisioned-throughput-only variants are not listed.
- If the profile listing is refused, the models are still offered, with the region's prefix in front of models that need a profile.
- A rejected key, a key without permission and an unknown region are reported as such ("The endpoint rejected the key", "access denied", "host not found" with the region named).

The picked models are created as `provider: "bedrock"` configs without `url` and without a key of their own. Each model stores the region it was listed in as its own `config.region`, because its id is an inference profile of that region's geography. The provider's region is set to it only when the provider has none yet: a second run in another region adds models there and leaves the provider and the models imported before where they are. The **Import models** dialog of the Bedrock provider does the same.

### Supported models (Converse-compatible families)

| Model family | Vision | Documents | Tools | Notes |
| --- | --- | --- | --- | --- |
| Anthropic Claude 3 / 3.5 / 3.7 / 4.x (Sonnet, Haiku, Opus) | yes | yes | yes | PDF size cap waived on Claude 4+ |
| Amazon Nova Pro / Lite / Premier | yes | yes | yes | PDF/DOCX size cap waived |
| Amazon Nova Micro | no | yes | yes | text-only |
| Meta Llama 3.3 70B Instruct | no | yes | yes | requires inference profile |
| Meta Llama 4 Scout / Maverick | yes | yes | yes | requires inference profile |
| Mistral Large / Mistral Large 2 | no | yes | yes | text-only |
| Mistral Pixtral Large | yes | yes | yes | |
| Cohere Command R / R+ | no | yes | yes | RAG-optimized |
| AI21 Jamba 1.5 Mini / Large | no | yes | partial | |
| DeepSeek R1 / V3.x | no | yes | yes (V3.1+) | |

### Limits enforced by the adapter

- **Documents per request:** Bedrock caps at 5; the adapter rejects requests with more.
- **Document filename:** Bedrock requires `^[A-Za-z0-9\-()[\] ]{1,200}$` with no consecutive whitespace. The adapter sanitizes upstream filenames automatically (strips disallowed chars, removes extensions, collapses spaces).
- **Image format:** restricted to `png`, `jpeg`, `gif`, `webp`. Other formats are dropped with a warning.
- **Empty content blocks** (`{ text: '' }`) are stripped before sending — Bedrock rejects them.

### Ready-to-import example models

Besides the guided flow above, example configurations for the most common Bedrock models are in the **iHub Official Marketplace**. Open Admin → Marketplace and filter for "bedrock" to browse and one-click install. All examples ship `enabled: false` so you can opt-in selectively.

## Transcription Models

Models with `modelType: "transcription"` are **speech-to-text** models, not chat models. Users select them in the chat's model selector: an uploaded audio file, an uploaded video (audio track extracted client-side) or a recording is then answered with its transcript, which is stored in the chat as the answer — a chat model selected afterwards can work with it. The streaming ones (`vllm-realtime`, `mistral`, `google-live`) can also take **dictation**: the microphone button streams to the configured one and the text lands in the input field. See [Realtime Voice & Transcription](voice-transcription.md) for the full deployment guide (vLLM setup, reverse proxy, limits, security) and [Audio File Support](audio-file-support.md) for how apps use them.

Transcription models are **not** routed through the LLM adapter pipeline. They use a parallel transcription provider registry (`server/transcription/`) and are streamed over the same authenticated realtime WebSocket (`/api/voice/realtime`) that dictation uses.

Five transcription providers ship. All of them speak the same browser-facing protocol, so switching a model changes nothing in the app or the UI:

| Provider | Model | Shape | Use it for |
| --- | --- | --- | --- |
| `vllm-realtime` | `voxtral-mini-realtime` | Streaming (WebSocket) | Self-hosted, fully private transcription |
| `mistral` | `voxtral-mini-transcribe-realtime` | Streaming (Mistral realtime API) | The same Voxtral model, hosted by Mistral |
| `google-live` | `gemini-3.5-transcribe-live` | Streaming (Gemini Live API) | Hosted realtime transcription; Google ends a session after ~10 min, iHub continues in a fresh one, so recordings and files up to 1 h work |
| `google-transcribe` | `gemini-3.5-transcribe` | Batch (one request) | Hosted transcription of complete recordings, up to 1 h |
| `openai` / `local` | any Whisper-style model (`whisper-large-v3-turbo` on LLM Hub, `whisper-1`) | Batch (OpenAI `/audio/transcriptions`) | Whisper on T-Systems LLM Hub, OpenAI, vLLM or another OpenAI-compatible server |

- **vLLM Realtime** (`provider: "vllm-realtime"`) — a self-hosted vLLM `/v1/realtime` endpoint (e.g. Voxtral). The `url` is a `ws://` / `wss://` WebSocket URL and stays server-side.
- **Mistral** (`provider: "mistral"` with `modelType: "transcription"`) — Mistral's hosted `voxtral-mini-transcribe-realtime-2602` on `wss://api.mistral.ai/v1/audio/transcriptions/realtime`. Streams the transcript while the audio is still arriving and detects the language by itself. It takes the same credential as the Mistral chat models: a per-model `apiKey`, the `mistral` entry in `providers.json`, or `MISTRAL_API_KEY`. `config.targetStreamingDelayMs` (optional, milliseconds) trades latency for accuracy: Mistral waits that long before it transcribes.
- **Gemini Live** (`provider: "google-live"`) — Google's hosted realtime speech-to-text over the Gemini Live API (`wss://…BidiGenerateContent`). Streams a transcript while the audio is still arriving, auto-detects 85+ languages and handles code-switching. A Live API session lasts about 10 minutes; iHub continues in a fresh session, so files and recordings up to one hour work. Pin languages with `config.languageCodes` (BCP-47, empty means auto-detect).
- **Gemini Batch** (`provider: "google-transcribe"`) — Google's hosted transcription for complete recordings, up to one hour of audio. It transcribes in a single request rather than streaming, so the transcript appears at the end instead of word by word. The audio is uploaded to Google's Files API first and deleted again afterwards. `config` accepts `mode` (`"smart"`, the default, or `"verbatim"`), `languageCodes`, and `customVocabulary` (up to 1,000 phrases that bias recognition toward domain terms), and `timestamps` / `speakers` / `speakerLabel` for a transcript with the time of each line and who said it (see [Timestamps and speakers](voice-transcription.md#timestamps-and-speakers-in-a-transcript); Gemini then drops `customVocabulary`).

- **OpenAI-compatible** (`provider: "openai"` or `"local"` with `modelType: "transcription"`) — the OpenAI audio API: the recording goes up as a WAV file to `/audio/transcriptions`, the transcript comes back in one piece. `url` is that endpoint or the API base (`https://llm-server.llmhub.t-systems.net/v2`). A recording longer than `config.maxChunkSeconds` (default 600, under the usual 25 MB upload limit) is sent in parts cut at a pause. Optional `config.language` (ISO-639-1) and `config.prompt` (spelling of names and terms) are passed on, and `config.timestamps` puts the time in front of each line of a chat transcript (see [Timestamps and speakers](voice-transcription.md#timestamps-and-speakers-in-a-transcript)). The key comes from the model, else from its linked provider (`providerId`, e.g. `llmhub`) or the `openai` / `local` entry in `providers.json`, else from `<PROVIDER>_API_KEY`; a self-hosted server may need none.

Both Gemini providers reuse the same credential as the Google chat models: a per-model `apiKey`, the `google` entry in `providers.json`, or `GOOGLE_API_KEY`.

```json
{
  "id": "llmhub-whisper-large-v3-turbo",
  "modelId": "whisper-large-v3-turbo",
  "name": { "en": "Whisper Large v3 Turbo" },
  "description": { "en": "Whisper on T-Systems LLM Hub." },
  "url": "https://llm-server.llmhub.t-systems.net/v2/audio/transcriptions",
  "provider": "openai",
  "providerId": "llmhub",
  "modelType": "transcription",
  "enabled": true
}
```

```json
{
  "id": "voxtral-mini-realtime",
  "modelId": "mistralai/Voxtral-Mini-4B-Realtime-2602",
  "name": { "en": "Voxtral Mini (Transcription)" },
  "description": { "en": "Self-hosted Voxtral realtime speech-to-text." },
  "url": "ws://localhost:8080/v1/realtime",
  "provider": "vllm-realtime",
  "modelType": "transcription",
  "apiKey": "",
  "enabled": false
}
```

Key points:

- **Credentials stay server-side.** The public `GET /api/models` endpoint strips `apiKey` from every model and strips `url` from transcription models, so the vLLM URL and API key never reach the browser. `GET /api/models` returns chat models by default; `GET /api/models?type=transcription` returns permitted transcription models (sanitized). The admin pages (app editor, Voice Input) list models from `GET /api/admin/models` instead, since admin access does not imply model permissions: the app editor offers every chat model there, disabled ones marked "(disabled)" and the default marked "(default)", so an app can name a model before it is enabled. A content admin, who may not read the admin model list, sees the models they may use themselves.
- **Permissions** are enforced the same way as chat models — a user must be permitted to use the transcription model.
- **Selection.** Transcription models appear in the chat's model selector (an app's `allowedModels` must include them when it restricts models). With one selected, the text box is disabled and the user uploads audio/video or records; the transcript is the answer and is stored in the chat. They are hidden from magic prompt and compare mode.
- **Dictation.** The microphone button uses a transcription model when Admin → Voice Input → Voice input (`speech.defaultService: "model"`, `speech.dictation.modelId`) or the app (`settings.speechRecognition.service: "model"`, `modelId`) picks one. See [Microphone Feature](microphone-feature.md#transcription-models-server-proxied).
- **Testing.** The **Test** action in Admin → Models starts a session with the model's endpoint (a batch model is sent one second of silence), also for a disabled model.

```json
{
  "id": "gemini-3.5-transcribe-live",
  "modelId": "gemini-3.5-transcribe-live",
  "name": { "en": "Gemini 3.5 Transcribe Live" },
  "description": { "en": "Google's hosted realtime speech-to-text." },
  "url": "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
  "provider": "google-live",
  "modelType": "transcription",
  "config": { "languageCodes": [] },
  "enabled": false
}
```

Every transcription model file ships **disabled**. Enable the one you want:

- `voxtral-mini-realtime` — point its `url` at your vLLM realtime endpoint. Migration `V077` seeded it for existing installations; migration `V151` moves the former dictation endpoint (`platform.speech.realtime`) onto it, or onto a new `voxtral-mini-realtime-dictation` model when it points elsewhere.
- `voxtral-mini-transcribe-realtime` — set `MISTRAL_API_KEY` (or a per-model key) and enable. **Enabling it sends user audio to Mistral**, which is why it is off by default. Migration `V149` seeds it, disabled.
- `gemini-3.5-transcribe-live` / `gemini-3.5-transcribe` — set `GOOGLE_API_KEY` (or a per-model key) and enable. **Enabling either sends user audio to Google**, and the batch model additionally stores it in Google's Files API (48 h retention) for the duration of the request; that is why neither is on by default. Migration `V089` seeds both, disabled.

### Batch providers and memory

A batch provider has no upstream socket to stream into, so the server holds the
whole recording in memory until the client stops. Two caps bound that, both
under `platform.speech.realtime`:

| Setting | Default | Meaning |
| --- | --- | --- |
| `maxBufferedAudioBytes` | 134217728 (128 MiB, ≈70 min) | Per connection. Exceeding it fails the session with `audio-too-long`. |
| `maxBufferedAudioBytesTotal` | 536870912 (512 MiB) | Across the whole process. Exceeding it fails the session with `server-busy`. |

The default per-connection cap holds the hour of audio an app transcribes by default (one hour of 16 kHz PCM16 is ≈115 MB). Raise `maxBufferedAudioBytes` for recordings longer than ≈70 minutes (two hours ≈ 230 MB) and size `maxBufferedAudioBytesTotal` against the memory the instance can spare — `maxConnections` × `maxBufferedAudioBytes` is the theoretical worst case.

## Text-to-Speech Models

Models with `modelType: "tts"` read chat messages aloud: they power the play
button on every message (see [Read Aloud (Text-to-Speech)](text-to-speech.md)).
Like transcription models, they are not chat models. They run through the TTS
provider registry (`server/tts/`) behind `POST /api/voice/speech`. They never
appear in the chat model selector, and they can never be the default chat
model. `GET /api/models?type=tts` lists the ones a user may use, without `url`
or `apiKey`.

Two providers are supported: `mistral` (Voxtral TTS) and `google` (Gemini TTS,
`gemini-3.8-flash-tts` and `gemini-3.8-flash-lite-tts`, which use the Google key of
the Gemini chat models). The voice is set with `tts.voice`:

```json
{
  "id": "voxtral-mini-tts",
  "modelId": "voxtral-mini-tts-latest",
  "name": { "en": "Voxtral TTS (Read aloud)" },
  "description": { "en": "Mistral's Voxtral text-to-speech model." },
  "url": "https://api.mistral.ai/v1/audio/speech",
  "provider": "mistral",
  "modelType": "tts",
  "tts": { "voice": "en_paul_neutral" },
  "enabled": false
}
```

The models ship disabled. Enable one, give it an API key (or use the provider
key, `MISTRAL_API_KEY` or `GOOGLE_API_KEY`), and choose it under
**Admin → Voice Input → Read aloud**. **Admin → Models → Test** speaks a short
sentence and reports how much audio came back.

## Image Generation Defaults

For models with `supportsImageGeneration: true`, the `imageGeneration` object sets the default parameters:

```json
{
  "supportsImageGeneration": true,
  "imageGeneration": {
    "aspectRatio": "1:1",
    "quality": "Medium",
    "maxReferenceImages": 14
  }
}
```

| Property                          | Type   | Default  | Description                                                                                                                   |
| --------------------------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `imageGeneration.aspectRatio`     | String | `"1:1"`  | Default aspect ratio. Options: `"1:1"`, `"16:9"`, `"9:16"`, `"5:4"`, `"4:5"`, `"3:2"`, `"2:3"`, `"3:4"`, `"4:3"`, `"21:9"` |
| `imageGeneration.quality`         | String | `"Medium"` | Default quality level. Options: `"Low"`, `"Medium"`, `"High"`                                                              |
| `imageGeneration.maxReferenceImages` | Number | `14`  | Maximum number of reference images accepted (1-14)                                                                           |

App-level `imageGeneration` settings (see [Apps documentation](apps.md)) override these model defaults.

> [!IMPORTANT]
> **Upgrading from `imageGeneration.imageSize`.** Image size used to be
> configured in Google's own units (`"1K"`, `"2K"`, `"4K"`) and passed straight
> through. It is now `quality`, which the Google adapter translates into the
> provider's `imageConfig.imageSize`. The model schema is strict, so a config
> still carrying `imageSize` fails validation with *"Property imageSize is not
> allowed"*. Migration `V103` converts stored configs (`1K`→`Low`, `2K`→`Medium`,
> `4K`→`High`); update hand-written ones the same way.

### Connect ceiling and image models

The [connect ceiling](llm-client.md#stream-deadlines) bounds establishing the
connection to the provider, so an endpoint that never answers fails in seconds
instead of holding a browser connection for the whole five-minute request
deadline. It stops once the socket is connected.

It used to run until the provider's response headers arrived. Google's image
models (`gemini-3-pro-image`, the Nano Banana family), and Gemini text models
with a large prompt, send nothing — headers included — until their first chunk
is ready, so that wait was generation time and the error blamed a reachable
endpoint. Migration `V103` gave the shipped image models
`connectTimeoutMs: 60000` for that reason; the value is harmless now and can be
removed.

## Model Thinking Configuration

For models that support extended thinking (such as Claude claude-3-7-sonnet), the `thinking` object configures the reasoning mode:

```json
{
  "thinking": {
    "enabled": true,
    "level": "medium",
    "thoughts": true
  }
}
```

| Property           | Type    | Description                                                                                                                 |
| ------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| `thinking.enabled` | Boolean | Enable extended thinking mode for this model                                                                                |
| `thinking.thoughts`| Boolean | Whether the model's internal thinking steps are returned and shown in the response. Defaults to `true` when thinking is enabled; set `false` to keep the reasoning hidden. On Gemini it maps to `includeThoughts`, on vLLM (`provider: "local"`) to `include_reasoning`. This is the model default — an app's `thinking.thoughts` and the user's "Show thinking process" toggle override it |
| `thinking.level`   | String  | Reasoning effort: `minimal`, `low`, `medium`, `high`, or `xhigh`. Defaults to `medium`. `xhigh` is sent as `high` everywhere; only the vLLM token budget tells the two apart. Gemini sends it as `thinkingLevel`, OpenAI and vLLM as `reasoning_effort`; on vLLM with `thinking.tokenBudget` it also sets the reasoning token budget |
| `thinking.chatTemplateKwargs` | Object | vLLM only: per-request chat-template knobs to toggle reasoning, e.g. `{ "enable_thinking": false }` (Qwen3) or `{ "thinking": true }` (Granite). When omitted, the vLLM adapter defaults to `{ "enable_thinking": <toggle> }` |
| `thinking.tokenBudget` | Boolean | vLLM (`provider: "local"`) only: send a reasoning token cap, `thinking_token_budget`. The level sets it: `minimal` 512, `low` 1,024, `medium` 2,048, `high` 8,192, `xhigh` 16,384, the same for every model; no level: `medium`'s. Off by default: vLLM answers HTTP 400 unless the server has a reasoning config (a `--reasoning-parser` with start and end markers, such as `qwen3`, or `--reasoning-config`). See [Local LLM providers](local-llm-providers.md) |
| `thinking.preserveThinking` | Boolean | vLLM (`provider: "local"`) only, for Qwen3.6: when thinking is off, send `preserve_thinking: true`, so the prompt cache of the server covers earlier answers. Off by default. See [Local LLM providers](local-llm-providers.md#keep-the-prompt-cache-of-your-model-server) |
| `thinking.budgetTokens` | Integer | vLLM only: the budget as a number instead of the level's; setting it turns `tokenBudget` on. Always capped at half of the output limit so the answer keeps the other half |

App-level `thinking` settings override these model defaults for a specific app.

> [!IMPORTANT]
> **Reasoning effort is a level.** `thinking.budget` is gone
> from model, app and workflow-node configs alike, and from the API. It looked
> like a token allowance and was nothing of the kind: no adapter ever put the
> number on the wire — every one bucketed it into one of these four levels
> first — so a budget of `1024` and a budget of `32768` were the same request
> while looking like a considered choice. (`thinking.budgetTokens` is a
> different, vLLM-only field, and that number does go on the wire.)
>
> Migration `V105` converts everything stored, with the mapping the adapters
> already applied: `0`→`minimal`, `-1`→`medium`, `1-100`→`low`,
> `101-500`→`medium`, `>500`→`high`. A `thinking.level` you had already set is
> kept. Apps gain a level they never had — the app `thinking` block only ever
> accepted a number, which is how the confusion got in.
>
> **Gemini takes `thinking.level` only.** iHub speaks one Gemini
> `thinkingConfig` shape — Gemini 3's `thinkingLevel` plus `includeThoughts`.
> Gemini's two schemas were never interchangeable — each returns a bare
> `400 INVALID_ARGUMENT`, naming no field, when handed the other's — so
> supporting both meant every Gemini model config had to declare which
> generation it belonged to, and one left on the old shape broke the moment
> Google moved a `-latest` alias forward. Gemini 3 is the floor now, and
> `V104` moves stored Gemini configs across on its way to retiring 2.x.
>
> **Gemini 2.x models are retired.** A 2.x endpoint rejects the only
> `thinkingConfig` iHub now sends, so `V104` removes them, following the same
> rules V089 used: a model file still matching the Gemini 2.x example iHub
> shipped is **deleted**, while one you had edited — your own Vertex or proxy
> endpoint, whose url, headers and per-model key exist nowhere else — is
> **disabled** instead, with the reason in the migration log. Either way it
> leaves every model selector. Re-enable a disabled one in Admin → Models if you
> still need it.
>
> Apps are repointed onto the Gemini 3 equivalent (`gemini-2.5-pro` →
> `gemini-3.1-pro`, `gemini-2.5-flash` and `gemini-2.0-flash` →
> `gemini-3.8-flash`, `gemini-2.5-flash-lite` → `gemini-3.5-flash-lite`,
> `gemini-2.5-flash-image` → `gemini-3.1-flash-image`), so an app whose
> `preferredModel` just went away still has one. If a retired model was your
> system-wide default, the migration says so — pick a new one in Admin → Models.

### Provider-specific behavior

Each adapter keeps its own provider-specific request/response handling, but they all
surface reasoning the same way in the UI (a separate "thinking" stream):

- **Google (Gemini):** `thinkingConfig` (`thinkingLevel` + `includeThoughts`).
  Reasoning returned in dedicated `thought` parts.
  Function calls additionally carry a **thought signature** that Gemini 3 requires back in
  the conversation history; iHub preserves it automatically for in-product chats, workflows
  and agents. External callers of the
  [Inference API](openai-compatible-api.md#tool-calling-with-gemini--thought-signatures) must
  echo it back with the tool call.
- **OpenAI (`openai`) and OpenAI Responses (`openai-responses`):** map thinking to
  `reasoning_effort` (`minimal`/`low`/`medium`/`high`). True OpenAI reasoning models hide
  their reasoning text, but OpenAI-compatible endpoints (vLLM, DeepSeek, OpenRouter) reached
  via the `openai` provider return it in a `reasoning`/`reasoning_content` field, which iHub
  surfaces as thinking. The `openai` adapter is conservative — it adds `reasoning_effort`
  only and leaves `max_tokens` and the `sampling` parameters untouched so non-reasoning
  compatible endpoints keep working.
- **vLLM (`local`):** sends `chat_template_kwargs` to enable/disable reasoning and reads
  reasoning text from the response's `reasoning` (current) or `reasoning_content` (legacy)
  field. Requires the vLLM server to be started with a matching `--reasoning-parser`.
  See [Local LLM Providers](local-llm-providers.md#reasoning--thinking-output).

## Native Web Search

Apps with `websearch.useNativeSearch` (the default) use the provider's built-in search on models from the `anthropic`, `google` and `openai-responses` providers — see [Web Tools → Native Search Providers](web-tools.md#native-search-providers). The optional `nativeWebSearch` object tunes this per model:

| Property           | Type    | Default               | Description                                                                                                                                                                                                                       |
| ------------------ | ------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`          | Boolean | `true`                | Set to `false` to never request native search on this model (for example an Anthropic-compatible gateway without the server tool). Apps then use Brave Search on this model                                                        |
| `toolVersion`      | String  | `web_search_20250305` | Anthropic only. `web_search_20250305` (basic — every Claude model, Vertex AI, Foundry), `web_search_20260209` (dynamic filtering, Claude 4.6 and later), `web_search_20260318` (dynamic filtering plus response inclusion)          |
| `dynamicFiltering` | Boolean | `false`               | Anthropic only. Let Claude filter search results in code before they enter the context window (Claude 4.6 and later on the Claude API). When off, newer tool versions are called directly (`allowed_callers: ["direct"]`)             |
| `withTools`        | Boolean | by model name         | Google only. Whether the model takes the app's tools next to Google Search. Unset, Gemini 3 and later do; older Gemini models and Gemma do not. Set to `false` if your Google endpoint rejects the combination |

```json
{
  "id": "claude-sonnet",
  "modelId": "claude-sonnet-4-6",
  "provider": "anthropic",
  "url": "https://api.anthropic.com/v1/messages",
  "nativeWebSearch": { "toolVersion": "web_search_20260209", "dynamicFiltering": true }
}
```

The number of searches per call is capped by the app (`websearch.maxSearches`) or the workflow node (`maxWebSearches`), not by the model.

## Prompt Caching

Providers cache the start of prompts they have seen recently — tool definitions, the system
prompt, the conversation so far — and bill those input tokens at a discount. `promptCaching.enabled`
switches iHub's cache hints on or off for a model. In the admin model editor this is **Prompt
Caching → Use prompt caching**; the switch is shown only for providers where iHub sends hints.

| Provider                            | What iHub sends when on                                                                                                         | Default when unset                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `openai`, `openai-responses`        | `prompt_cache_key` = `ihub:{appId}:{modelId}` (hashed when longer than OpenAI's 64-character limit)                              | On for `api.openai.com`, off for any other host |
| `anthropic`                         | `cache_control` (5-minute cache) on the last tool, the system prompt and the latest user message                                | Off                                   |
| `bedrock`                           | Converse `cachePoint` after the tools (Claude models), the system prompt and the latest user message                            | Off                                   |
| `google`, `mistral`, `local`, …     | Nothing — these cache on their own, if at all                                                                                   | —                                     |

- **OpenAI** caches prompts of 1,024 tokens and more by itself; the key only routes requests that
  share a prefix to the same cache and raises the hit rate. It is off for other hosts because
  OpenAI-compatible servers (Azure, LM Studio, gateways) may reject the unknown parameter.
- **Anthropic and Bedrock** charge 25 % more for writing to the cache and about 10 % of the input
  price for reading from it, so caching pays off when prompts are reused within five minutes —
  follow-up turns of a conversation, or an app with a long system prompt used by many people.
  Prompts below the model's minimum cacheable length are simply not cached.
- **Bedrock** rejects cache points on models without explicit prompt caching. Enable it only for
  models that support it (Claude models; see the AWS model cards for Nova).
- Cache reads and writes show up under **Admin → Usage Reports → Prompt caching**.

```json
{
  "id": "claude-sonnet",
  "modelId": "claude-sonnet-4-6",
  "provider": "anthropic",
  "url": "https://api.anthropic.com/v1/messages",
  "promptCaching": { "enabled": true }
}
```

A prompt only hits the cache when it starts exactly like an earlier one. Keep per-user or
per-request variables (`{{user_name}}`, `{{time}}`, `{{timezone}}`) out of the start of system
prompts; the shipped defaults use `{{date}}` only, which changes once a day.

## Model Selection in Apps

![The model selector in the chat input](assets/screenshots/model-picker.png)

The iHub provides a flexible system for selecting which AI model an app uses. The model is determined based on the following order of precedence:

1.  **User Selection**: A user can manually select a model from the dropdown in the app's interface. This choice is saved for the session and overrides all other settings.

2.  **App-Specific Preferred Model**: In the app editor, the group **Model** has the field **AI model**. The model chosen there is the default model for that app. In the app's JSON it is the `preferredModel` property.

    ```json
    "preferredModel": "gpt-4"
    ```

3.  **System-Wide Default Model**: If an app does not have a `preferredModel` configured, the system uses the default model. To choose it, open the model under **Admin → Models** and tick **Default Model**. In the model's JSON file in `contents/models/` this is `"default": true`.

    ```json
    {
      "id": "gemini-3.8-flash",
      "modelId": "gemini-3.8-flash",
      "name": "Gemini 3.8 Flash",
      "description": "Google's versatile model optimized for text and code tasks",
      "url": "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent",
      "provider": "google",
      "contextWindow": 1000000,
      "maxOutputTokens": 8192,
      "default": true,
      "supportsTools": "required"
    }
    ```

    If a default model is set, the app's model dropdown in the user interface will pre-select this model if the app has no `preferredModel`. If an app's preferred model cannot be found, the default model is used instead. Only one model should be marked as the default.

4.  **First Available Model**: If none of the above are set, the app will simply use the first model from the list of available models.

## Restricting Available Models

An app can limit the models users may pick in it. In the app editor, open the group **Model** and
add the models under **Allowed Models**. Leave the list empty to allow all models. In the app's
JSON this is the `allowedModels` property:

```json
"allowedModels": ["local-vllm", "gemini-1.5-flash"]
```

To limit which models a group of users may use at all, change the group's **Models** list. See
[Who can use apps, models and prompts](access-control.md#limit-a-model-to-some-groups).

## Adding New Models

Add models in the admin UI: import them from the provider's endpoint, or click **Add New Model**
(see [Add the models](#add-the-models)).

A model can also be a file. Create a JSON file in `contents/models/`, for example
`contents/models/my-model.json`. iHub loads it without a restart. The model uses the API key of its
provider, or an `apiKey` of its own.

### Example: Adding GPT-5 with Responses API

```json
{
  "id": "gpt-5",
  "modelId": "gpt-5",
  "name": {
    "en": "GPT-5",
    "de": "GPT-5"
  },
  "description": {
    "en": "OpenAI's most advanced reasoning model with enhanced capabilities using the Responses API",
    "de": "OpenAIs fortschrittlichstes Reasoning-Modell mit erweiterten Funktionen über die Responses API"
  },
  "url": "https://api.openai.com/v1/responses",
  "provider": "openai-responses",
  "contextWindow": 400000,
  "maxOutputTokens": 32000,
  "supportsTools": "required",
  "enabled": true,
  "default": false
}
```

**Important Notes for OpenAI Responses API:**
- Use `provider: "openai-responses"` for GPT-5 and newer models
- The endpoint URL must be `https://api.openai.com/v1/responses`
- The model uses the key of the OpenAI provider (**Admin → Models → Providers**) or the `OPENAI_API_KEY` environment variable
- The adapter automatically handles the conversion between Chat Completions and Responses API formats
- Responses are stored by default (`store: true`) for stateful conversations
- For organizations with Zero Data Retention requirements, the adapter can be configured to use encrypted reasoning items

## Usage Limits

A model can carry a per-user token budget, `usageLimits: { "day": 50000, "week": 200000, "month": 500000 }`. It is the most one user may use of the model in each window. Groups and users can only set lower limits. See [Usage Limits](usage-limits.md).

## Model Hints

The Model Hints feature allows administrators to display important, internationalized messages when users select specific models. This is useful for guiding users to appropriate models, warning about deprecations, or enforcing acknowledgment for experimental models.

### Configuring a Hint in the Admin Interface

Open **Admin → Models**, edit the model and use the **User Hint** section:

- **Show a hint for this model** turns the hint on or off. Off removes `hint` from the model.
- **Level** picks one of the four levels below.
- **Users can dismiss it** is offered for `hint` and `info` only; warnings and alerts always stay.
- **Message** takes one text per language (**Add Language** for more). Languages left empty are not
  saved, and a hint without any text is not saved at all.

A preview shows the banner as users will see it. The same fields can be edited as JSON in the
editor's JSON mode, in the format below.

### Hint Severity Levels

Model hints support four severity levels with different visual styling and behaviors:

#### 1. Hint (Blue)
- **Purpose**: Subtle suggestions or best practices
- **Visual**: Blue background, information icon
- **Behavior**: Dismissible by user, input remains enabled
- **Example Use Case**: Cost optimization suggestions

```json
{
  "hint": {
    "message": {
      "en": "This model is optimized for quick responses. For complex reasoning tasks, consider using GPT-5.",
      "de": "Dieses Modell ist für schnelle Antworten optimiert. Für komplexe Denkaufgaben sollten Sie GPT-5 in Betracht ziehen."
    },
    "level": "hint",
    "dismissible": true
  }
}
```

#### 2. Info (Cyan)
- **Purpose**: Important information users should know
- **Visual**: Cyan background, information icon
- **Behavior**: Dismissible by user, input remains enabled
- **Example Use Case**: Model capability recommendations

```json
{
  "hint": {
    "message": {
      "en": "This model provides excellent reasoning capabilities. Recommended for complex analytical tasks.",
      "de": "Dieses Modell bietet hervorragende Reasoning-Fähigkeiten. Empfohlen für komplexe analytische Aufgaben."
    },
    "level": "info",
    "dismissible": true
  }
}
```

#### 3. Warning (Yellow)
- **Purpose**: Critical information that must be visible
- **Visual**: Yellow background, warning icon
- **Behavior**: Non-dismissible, always visible, input remains enabled
- **Example Use Case**: Model deprecation notices

```json
{
  "hint": {
    "message": {
      "en": "This model is being deprecated and will be removed in the next release. Please migrate to Gemini 2.0 Flash.",
      "de": "Dieses Modell wird eingestellt und in der nächsten Version entfernt. Bitte migrieren Sie zu Gemini 2.0 Flash."
    },
    "level": "warning",
    "dismissible": false
  }
}
```

#### 4. Alert (Red)
- **Purpose**: Critical warnings requiring explicit acknowledgment
- **Visual**: Red background, warning icon, "Important Notice" title
- **Behavior**: Blocks input until user clicks "I Understand" button
- **Example Use Case**: Experimental models, data classification warnings

```json
{
  "hint": {
    "message": {
      "en": "⚠️ EXPERIMENTAL MODEL ⚠️\n\nThis model is in early testing and may produce incorrect or unexpected results. Only use for testing purposes.",
      "de": "⚠️ EXPERIMENTELLES MODELL ⚠️\n\nDieses Modell befindet sich in der frühen Testphase und kann falsche oder unerwartete Ergebnisse liefern. Nur für Testzwecke verwenden."
    },
    "level": "alert",
    "dismissible": false
  }
}
```

### Configuration Schema

The hint configuration uses the following schema:

```json
{
  "hint": {
    "message": {
      "en": "English message",
      "de": "German message",
      // At least one language; add more as needed
    },
    "level": "hint" | "info" | "warning" | "alert",  // Required
    "dismissible": true | false  // Optional, defaults based on level
  }
}
```

**Required Fields:**
- `message`: Object with localized strings (at least one non-empty language)
- `level`: One of the four severity levels

**Optional Fields:**
- `dismissible`: Whether users can dismiss the hint (only applies to hint/info levels)

### Common Use Cases

#### Model Deprecation
```json
"hint": {
  "message": {
    "en": "This model will be removed on March 1st. Please migrate to the new version.",
    "de": "Dieses Modell wird am 1. März entfernt. Bitte migrieren Sie zur neuen Version."
  },
  "level": "warning"
}
```

#### Cost Optimization
```json
"hint": {
  "message": {
    "en": "For simple queries, use GPT-4 Mini for 10x cost savings.",
    "de": "Für einfache Anfragen verwenden Sie GPT-4 Mini für 10-fache Kosteneinsparungen."
  },
  "level": "hint",
  "dismissible": true
}
```

#### Data Classification
```json
"hint": {
  "message": {
    "en": "⚠️ This model uses external cloud services. Do not use for classified information.",
    "de": "⚠️ Dieses Modell verwendet externe Cloud-Dienste. Nicht für klassifizierte Informationen verwenden."
  },
  "level": "alert"
}
```

### Internationalization

All hint messages must be internationalized:
- **Minimum**: One language; provide one per language your users use (typically `en` and `de`)
- **Additional**: Add more language codes as needed (e.g., `fr`, `es`, `ja`)
- **Fallback**: System falls back to English if user's language is not available

#### UI Element Translations

The hint feature includes built-in UI elements that are automatically translated:
- **"Important Notice"** (Alert title) - Translated via `pages.appChat.modelSelector.hint.alertTitle`
- **"Dismiss"** (Dismiss button) - Translated via `pages.appChat.modelSelector.hint.dismiss`
- **"I Understand"** (Acknowledge button) - Translated via `pages.appChat.modelSelector.hint.acknowledge`

These translations are defined in `shared/i18n/en.json` and `shared/i18n/de.json` and do not need to be configured in your model configuration files. Only the hint `message` content needs to be provided in your model configuration.

### User Experience

**Hint and Info Levels:**
1. User selects model with hint
2. Banner appears below model selector
3. User can read and optionally dismiss
4. Input remains enabled throughout

**Warning Level:**
1. User selects model with warning
2. Yellow banner appears and stays visible
3. Cannot be dismissed
4. Input remains enabled

**Alert Level:**
1. User selects model with alert
2. Red banner appears with "I Understand" button
3. Input and sending are disabled (grayed out); the model selector stays usable, so the user can switch to another model instead
4. User must click "I Understand" to enable input
5. Acknowledgment must be repeated if user switches to another model and back

### Technical Implementation

**Files:**
- Schema: `server/validators/modelConfigSchema.js` - Validates hint configuration
- UI Component: `client/src/features/chat/components/ModelHintBanner.jsx` - Renders hints
- Integration: `client/src/features/chat/components/ChatInput.jsx` - Displays hints and manages state
- Translations: `shared/i18n/en.json` and `shared/i18n/de.json` - UI element translations

**Key Features:**
- Hot-reloadable (no server restart needed)
- Schema validation prevents configuration errors
- State management ensures proper acknowledgment flow
- Accessible with ARIA roles and keyboard navigation
- Dark mode support
