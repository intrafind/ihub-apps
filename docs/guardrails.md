---
description: "Stop secrets and other content from reaching a model or an answer: content guardrails, their actions and the ready set."
audience: admin
type: reference
---

# Content Guardrails

Content guardrails check what is sent to a model and what comes back. A guardrail can observe,
warn or block. Every model call passes them: chats, workflows, agents, scheduled tasks and the
`/v1` API.

iHub ships two guardrails:

| Guardrail | Starts | What it does |
| --- | --- | --- |
| **Secrets of this installation** | On in new installations, off after an update | Blocks a message or an answer that contains an API key, password or signing secret of this iHub installation |
| **Personal data** | Off | Observes e-mail addresses, phone numbers, IBANs, credit card numbers and German personal numbers, IP and MAC addresses (see [Built-in patterns](#built-in-patterns)) |

You manage them under **Admin → Platform → Guardrails**. A change applies to the next model call;
no restart is needed. The guardrails are kept in `contents/config/guardrails.json`.

## The Guardrails page

The list shows each guardrail with what it checks (message, answer), how it detects, where it
applies, its action and its hits of the last 7 days. A guardrail that only observes says how many
messages it recorded and links to them in the Safety report. A guardrail that is off offers **Turn
on in observe mode**. **New guardrail** starts from a template (personal data, keys and passwords,
banned words, prompt injection) or from an empty form.

The edit page has six parts: name and message (with a preview of what people see), what to check,
how to detect, what to do, where it applies, and **Try it**. Try it checks a sample text with the
settings of the form, saved or not, and marks each hit with what it is. The sample is not saved and
not written to any log.

When a change makes a guardrail start warning or blocking, iHub asks first and says how many
messages of how many people it would have acted on in the last 7 days. Start a new guardrail in
observe mode, look at its hits, then switch.

If another admin saved the guardrails while you edited, your save is refused and nothing is lost:
reload and apply your change again.

Before you switch a guardrail to warn or block, measure it on sample texts under **Evaluation**:
[Evaluate a Guardrail](guardrails-evaluation.md). The list shows the **Last evaluation** of each
guardrail that was measured, and the confirmation of a switch to warn or block shows it too.

## What a guardrail has

| Field | Meaning |
| --- | --- |
| `id`, `name`, `message` | The id, the name, and the text people see when it acts, per language (`en` is required) |
| `enabled` | On or off |
| `stages` | `input` (the request), `output` (the answer), `toolArguments` (what a tool receives) and `toolResult` (what a tool returns). See [Tool calls](#tool-calls) |
| `scope` | What it reads of the request: `userMessage`, `attachments` (default both), `history`, `systemPrompt` |
| `detectors` | What it looks for: `builtin` patterns, a `wordlist`, a `regex`, `secrets`, a `webhook` (your check service, see [Ask your own check service](#ask-your-own-check-service)), or `entities` (see [Find names and addresses with an entity model](#find-names-and-addresses-with-an-entity-model)) |
| `action` | `observe`, `mask`, `warn` or `block` |
| `restore` | Only for `mask`: put the real values back into the answer. Default `true` |
| `nonText` | Only for `mask`: what happens to images and files that are sent as they are, which cannot be masked: `pass` (default) or `block` |
| `nonTextAnswers` | Only for the stage `output`: what happens to images in an answer, which no detector can read: `pass` (default), `record` or `block`. See [Images in answers](#images-in-answers) |
| `restoreFor` | Only for `mask` on `toolArguments`: tool patterns of tools outside iHub that still get the real values |
| `unattended` | What `warn` does where nobody can answer: `observe` (default) or `block` |
| `onError` | What happens when a check fails: `closed` refuses, `open` lets it through. Default `closed` for `block` |
| `appliesTo` | `platform: true`, or lists of `models`, `apps` and `groups`; `tools` narrows the tool stages to some tools |

### Built-in patterns

Where a number has a check digit, a built-in pattern counts it only when the check digit is right.
That keeps false alarms low: an order number that only looks like a tax ID is not reported. Numbers
without a check digit count only after a word that names them, or by their form alone; the **Check**
column says which.

| Pattern | Finds | Check |
| --- | --- | --- |
| `email` | E-mail addresses | Form only |
| `phone` | Phone numbers, not dates or version numbers | Number of digits |
| `iban` | IBANs, with or without spaces | Length of the country, mod 97 |
| `creditCard` | Card numbers | Luhn, and a known card start |
| `deTaxId` | German tax IDs (Steuer-ID, 11 digits) | ISO 7064 check digit |
| `deSocialSecurity` | German social security numbers (Rentenversicherungsnummer, such as `65 170839 J 003`) | Date of birth and the check digit of the pension insurance |
| `deHealthInsurance` | German health insurance numbers (Krankenversichertennummer, a letter and nine digits) | Check digit |
| `deVatId` | German VAT IDs (USt-IdNr., `DE` and nine digits) | ISO 7064 check digit |
| `deIdCard` | Numbers of German ID cards and passports | Ten characters with the check digit of the machine-readable zone; the nine printed characters only right after a word like *Personalausweis*, *Reisepass* or *passport* |
| `deTaxNumber` | German tax numbers (Steuernummer, such as `181/815/08155`) | Only right after a word like *Steuernummer*, *St.-Nr.* or *Finanzamt* |
| `deLicensePlate` | German number plates (such as `M-AB 1234`) | Only right after a word like *Kennzeichen*, *Kfz* or *number plate* |
| `deCommercialRegister` | Commercial register numbers (`HRA` or `HRB` and a number) | Form only |
| `dePostalCode` | German postal codes | Only right after *PLZ*, *Postleitzahl* or *postal code* |
| `ipAddress` | IPv4 and IPv6 addresses | Parts in range; not version numbers or times |
| `macAddress` | MAC addresses of network devices | Form only |
| `cryptoWallet` | Bitcoin addresses | Checksum of the address |
| `providerKey` | API keys of common AI and cloud providers | Prefix and length |
| `privateKey` | The first line of a private key | Form only |

To see what a pattern looks for, select **Show the rule** under it in the guardrail. It shows the
regular expression and what is checked beyond it. **Copy as own pattern** adds that expression as
a pattern of the guardrail, where you can change it. The copy keeps only the expression, not the
check digit or the word before it. The rule of API keys is too long to copy.

New installations have all of them in the **Personal data** guardrail, except commercial register
numbers and postal codes: tick those when you need them. Guardrails you made before keep their list
of patterns. To add the new ones, open the guardrail and tick them.

## What people see

- **A blocked message in a chat**: nothing is stored and nothing is sent to the model. A dialog
  names the guardrail, says what it found by kind and count, for example "1 IBAN", and shows the
  guardrail's message. The person's text stays in the message field, so they can edit it.
- **A warning on a message in a chat**: the same dialog, with **Edit message** and, where the
  guardrail allows it, **Send anyway**.
- **A blocked message elsewhere**: a workflow, agent or scheduled task stops at the guardrail, and
  the chat of an agent shows the guardrail's message with a line such as "Not sent to the model:
  the content rule “Project code names” found a listed word". The `/v1` API returns `403` with the
  code `GUARDRAIL_BLOCKED`. A warning there acts as the guardrail's `unattended` action.
- **A blocked answer**: the answer stops. Its text is replaced by the guardrail's message, with a
  line such as "Withdrawn: the content rule “Secrets of this installation” found an API key".
  The line says what kind of content was found, never the text itself.
  The `/v1` chat completions API ends the answer with the finish reason `content_filter`; the
  `/v1/responses` API returns an `incomplete` response with the reason `content_filter`. A withdrawn
  answer is not checked against a requested JSON schema and is not retried.
- **A warning on an answer**: the answer is shown, with the guardrail's message above it.

## Send anyway

You decide per guardrail whether people may send a message anyway, under **What to do** on its
edit page (`override` in the file):

| Setting | Meaning |
| --- | --- |
| `override.allowed` | People may send the message anyway. A warning allows it by default; a block does not |
| `override.groups` | Only these groups may (with the groups they inherit) |
| `override.reasonRequired` | People must say why |

The shipped guardrail **Secrets of this installation** never allows it. A withheld answer stays
withheld, and calls that nobody watches (workflows, scheduled tasks, the API) never send anyway.

A message sent anyway is marked in the chat, also after a reload, in an export and in a shared
chat: "Sent despite the content rule “Personal data” (1 IBAN). Reason: …". The mark names the
guardrail, the kinds and counts and the reason, never the matched text. Each time, iHub writes an
`overridden` event to the Safety report, an audit entry, and the security event
`guardrail_overridden`.

## Mask values

A guardrail with the action **Mask** sends the model placeholders instead of what it found. The
person still sees and keeps the real values:

- The model reads "Please write to `<pii type='email' id='1'/>` about
  `<pii type='iban' id='1'/>`". The same value gets the same placeholder in the whole call,
  numbered by its first place, and a sentence in the system prompt tells the model to write the
  placeholders as they are.
- The answer shows the real values again, also when the model writes the tag with other quotes or
  spaces, as HTML (`&lt;pii …/&gt;`) or in a link (`%3Cpii%20…%3E`). Text in square brackets such as
  `[EMAIL_1]` is not a placeholder. A placeholder that is not put back shows as written. Clear **Show people the real values in the answer** (`restore`)
  to show the placeholders instead; tools still get the real values.
- Tool calls run with the real values, and what a tool returns is masked again before the model
  reads it. To give tools outside iHub placeholders too, tick **What tools receive**: see
  [Tool calls](#tool-calls).
- The chat, its history, exports and the run records keep the real values. iHub keeps the list of
  placeholders only for the one call and never stores it.
- Above the answer, a **Protected** chip says how many values were masked, by kind, never the
  values. Each masked call writes a `masked` event to the Safety report.

A masking guardrail checks only what is sent, not the answer, and has no **Send anyway** and no
browser check. It masks the person's message, the files and the earlier turns, so a value stays masked in
later turns. It reads the system prompt only when **System prompt** is ticked under **What to check**. Images, audio and files that go to the model as they are cannot be masked: they
pass, or the message is refused with **Refuse messages with images, audio or files that cannot be
masked** (`nonText: "block"`). The text of an uploaded document is masked like the message; a
scanned document goes to the model as page images. A thinking text that the model shows keeps its placeholders. When iHub cannot mask everything it found, for example more than 2,000 values in one call, or a
custom pattern that ran out of time while **When the check fails** says to refuse, the message is
refused instead of being sent partly masked. Masking does not hide a value that no detector finds, so
measure the guardrail first under **Evaluation**.

## Tool calls

A guardrail can check tool calls too. Tick under **What to check**:

- **What tools receive** (`toolArguments`): the arguments, before the tool runs.
- **What tools return** (`toolResult`): the result, before the model reads it.

Under **Tools** (`appliesTo.tools`), name the tools with the patterns of the tool rules, one per
line, for example `mcp:crm:*` or `integration:*:send_*`. Leave it empty to check every tool. A
guardrail that names only tools checks their calls on the whole platform. **Does it check this
tool?** tests a tool id against the patterns.

What the actions do at these stages:

| Action | What tools receive | What tools return |
| --- | --- | --- |
| Block | The tool does not run. The model is told that a safety check stopped the call, with your message | The model gets a note that the result was withheld, with your message, instead of the result |
| Mask | A tool outside iHub gets placeholders such as `<pii type='email' id='1'/>`; a tool inside iHub gets the real values | The model gets the result with placeholders; the chat and the run keep the result as it was |
| Warn | Nobody can answer a warning during a run: it acts as **Where nobody can answer a warning** says | The same |
| Observe | Only recorded | Only recorded |

A tool is outside iHub when its data leaves iHub: a remote MCP server, an A2A agent, or a tool or
integration action marked as external. Tools outside iHub that must still get the real values,
for example your own CRM, go under **Tools outside iHub that still get the real values**
(`restoreFor`). When iHub cannot mask all the values a tool would get, the call is stopped instead.

A masked result stays masked for the rest of the turn, also when the turn waits for an approval or
condenses earlier results. The answer shows the real values, though, and the next message sends that
answer to the model again. To keep the values from the model in later turns too, also tick
**Messages to the model** (`input`) on the same guardrail, or clear **Show people the real values in the
answer** (`restore`).

In the chat, a line under the answer says when a tool did not run or a result was kept from the
model, and which guardrail found what, never the text. The **Protected** chip counts the values
sent to tools as placeholders apart from those sent to the model. The run records keep the
arguments the tool got, with placeholders, and mark them. Each finding writes an event to the
Safety report with the stage and the tool's id.

Tools that answer the person directly, such as workflow tools that stream their result into the
chat, are not checked at **What tools return** yet.

## Ask your own check service

A guardrail can ask a service you run, such as a DLP system, whether a text may pass. Under
**How to detect**, choose **Add a check service** and enter its address. iHub sends the service the
text and the service answers **allow** or **flag**. A flag counts as a finding: the guardrail's
action decides what happens, as for a pattern.

A check service works on messages to the model and on tool calls (what tools receive and return).
It works with observe, warn and block. It does not check answers while they stream, and it cannot
mask yet.

| Field | Meaning |
| --- | --- |
| `url` | The service's address. It must be https; plain http only for `localhost`. A self-signed certificate works when the host is on the SSL whitelist of the platform settings |
| `credentialRef` | A credential under **Admin → Integrations → Credentials**, sent as the `Authorization` header (bearer, basic, secret) or as its API key header |
| `signingCredentialRef` | A credential of type secret. iHub signs each request with it, as for tool hooks: `X-iHub-Timestamp` and `X-iHub-Signature: sha256=<HMAC-SHA256 of "<timestamp>.<body>">` |
| `timeoutMs` | How long iHub waits: 100 to 10,000 ms, 2,000 by default |
| `includeUser` | Send the person's user id with the text. Off by default |

```json
{
  "type": "webhook",
  "url": "https://dlp.example.internal/ihub/check",
  "credentialRef": "dlp-bearer",
  "signingCredentialRef": "dlp-hmac",
  "timeoutMs": 2000
}
```

iHub sends a `POST` with a JSON body:

```json
{
  "version": 1,
  "requestId": "req-6f1c…",
  "stage": "toolResult",
  "guardrailId": "company-dlp",
  "toolId": "mcp:crm:get_customer",
  "appId": "support",
  "modelId": "gpt-cloud",
  "texts": [{ "id": "t1", "part": "toolResult", "text": "…" }]
}
```

`part` is `userMessage`, `attachments`, `history` or `systemPrompt` (as the guardrail's scope
says), `toolArguments` or `toolResult`. `user` is added only with `includeUser`.

The service answers with status 200 and one of these bodies:

```json
{ "verdict": "allow" }
```

```json
{
  "verdict": "flag",
  "categories": ["customer_data"],
  "spans": [{ "textId": "t1", "start": 10, "end": 24, "category": "customerNumber" }]
}
```

`spans` are optional. Their `start` and `end` count Unicode code points, as Python strings do. With
spans, **Try it** marks the passages; without them, it names the categories. `"block"` means the same as `"flag"`.

**When the service fails.** A timeout, a redirect, an error status, an answer over 1 MB or an answer
in another shape counts as a failed check. The guardrail's **If the check fails or runs out of
time** (`onError`) decides: refuse the message or let it through.

If the service cannot be reached, runs out of time or answers with a 5xx or 429 status 5 times
within a minute, iHub skips it for 30 seconds. Each check in that time counts as failed, so people
do not each wait for the same timeout. A missing credential, a redirect, another 4xx status or an
answer iHub cannot read does not count toward this: one message must not switch the check off for
everybody. iHub counts each address with its credentials on its own. **Try it** always asks the
service, never counts toward the 30 seconds, and shows why the service failed, for example
`WEBHOOK_TIMEOUT` or `WEBHOOK_HTTP_ERROR`. When Try it sends a credential, the audit log records
who sent which credential to which host, never the sample.

**How often it is asked.** The service is asked once per message and per tool call. When a
guardrail has several services, iHub asks them at the same time. The chat asks before the turn
starts, and the model call asks again. iHub keeps an answer for a minute, by the text, app, model,
stage and tool, so the same question is not sent twice. The model call reads the message as the app
built it, so a message with spaces at its end or an app that wraps the message in a template is
asked twice.

A message that a guardrail refuses is not sent to any service. Only when the person may overrule
every refusal does the chat still ask the services, so the person sees everything at once.

**Signals for operators.** `ihub.guardrail.webhook.calls` counts the calls by outcome (`allow`,
`flag`, `error`, `timeout`, `circuit_open`), and `ihub.outbound.request.duration` with
`ihub.dependency.kind` `guardrail` measures them. The text is never logged.

## Find names and addresses with an entity model

A guardrail can find names, addresses, organisations and dates of birth that no pattern describes.
An entity model on this server reads the text and marks those passages.

An entity model is a model of the type **Entity model (guardrails)** on **Admin → Models**, next
to the chat models. Nobody chats with it: it appears in no model list of the chat, in no usage
limit and in no routing. It is one of three kinds:

- **Model files in iHub (ONNX)**: iHub runs the model on this server. Its files are in
  `contents/data/entity-models/<model id>/`.
- **NER service**: a service you run reads the text. Enter its address under **URL**, the model it
  serves under **Model**, and an API key if it needs one. See
  [Evaluate a Guardrail](guardrails-evaluation.md#measure-an-entity-model-or-an-ner-service).
- **Presidio analyzer**: a [Presidio](https://github.com/data-privacy-stack/presidio) analyzer you
  run reads the text. Enter its address under **URL** (such as `http://presidio-analyzer:3000`;
  iHub adds `/analyze`). Under **Languages**, list the languages to ask it in, such as `de` and
  `en`: iHub asks once per language, for the first three languages, and joins the results. Without
  languages it asks in English.
  The entity types start as `PERSON` for names and `LOCATION` for addresses; add more, such as
  `ORGANIZATION`, if your analyzer finds them. iHub asks only for the types you map.

Under **Entity types**, you say which of the model's types counts as which kind, for example
`PERSON` as a name. You also set its minimum confidence and record its licence. **Test** in the
model list reads a made-up sentence with the model and shows what it found.

**Add the model iHub offers.** Choose **Add New Model**, the type **Entity model (guardrails)** and,
under **Model from the catalogue**, the offered model. Its settings and licence are filled in. Save
it, then choose **Install files** on its page. iHub downloads the files from the model page, through
the proxy of the platform settings, and checks the size and SHA-256 checksum of every file against
the values iHub pins. A file that differs is refused, and nothing is kept. The Docker image holds no
model.

| Model | Size | Finds | Licence |
| --- | --- | --- | --- |
| PrivAiTe PII MiniLM (int8) | 135 MB | names, addresses, organisations, dates of birth | BSD-3-Clause; training data CC-BY-4.0, Apache-2.0, MIT, CC0 |
| newmean PII small (4-bit) | 9.7 MB | names, addresses, dates of birth | Apache-2.0; training data made by the publisher with a language model |

The second one is small enough for [the check in the browser](#names-and-addresses-in-the-browser).
The folder of each model keeps its `NOTICE` file, which names the sources as their licences ask.

The download comes from `huggingface.co`, which forwards it to its download servers under `*.hf.co`
(for example `cas-bridge.xethub.hf.co`). If your proxy or firewall allows only listed hosts, allow
both.

**Without internet access**, add the model from the catalogue as above, but place its files by hand
instead of installing them. For newmean PII small, see
[the check in the browser](#names-and-addresses-in-the-browser). For PrivAiTe PII MiniLM, download
these files of revision
`e5f6a01d465c9a2489a74a95ff1151359b759213` from
[the model page](https://huggingface.co/crp4222/privaite-pii-minilm) and put them in
`contents/data/entity-models/<model id>/`, for example
`contents/data/entity-models/privaite-pii-minilm/`:

| File on the model page | Name in the folder |
| --- | --- |
| `onnx/model_int8.onnx` | `model.onnx` |
| `tokenizer.json` | `tokenizer.json` |
| `tokenizer_config.json` | `tokenizer_config.json` |
| `config.json` | `config.json` |
| `NOTICE` | `NOTICE` |

The model's page then says the files are installed. iHub does not check the checksums of files you
place yourself: compare them with the `sha256` values in
`server/services/guardrails/detectors/entities/catalogue.js`. A model that a guardrail uses cannot
be deleted; deleting a model deletes its files too.

**Use it in a guardrail.** Under **How to detect**, choose **Add an entity model**, pick the model
and the kinds it should find. A guardrail has at most one entity model.

| Field | Meaning |
| --- | --- |
| `model` | The id of an entity model on **Admin → Models** |
| `kinds` | Some of `name`, `address`, `organisation`, `dateOfBirth`. All the model finds when left out |
| `minScore` | From 0 to 1: passages the model is less sure of are left out. The model's own minimum when left out |
| `timeoutMs` | How long iHub waits for each 20,000 characters of a text: 200 to 30,000 ms, 5,000 by default. Guardrails that read with the same model share the longest of their limits |

```json
{ "type": "entities", "model": "privaite-pii-minilm", "kinds": ["name", "address"] }
```

An entity model works on messages to the model and on tool calls, with every action including
**mask**. It does not check answers while they stream. This model runs on the server. Browsers can
run a small one of their own: see
[Names and addresses in the browser](#names-and-addresses-in-the-browser).

**German words that are also surnames.** Nouns such as Koch, Fischer or Wolf are often surnames
too. A single such word counts as a name only after a title such as Herr, Frau or Dr.: in "Herr
Koch hat das Rezept vom Koch" only the first Koch is a name. Academic titles count too, as in
"Dr. med. Koch" or "Prof. Dr.-Ing. Wagner". Two-word names such as "Anna Koch" or "Koch, Anna"
always count.

**Speed.** The model runs in a thread of its own, one text at a time. Chats and tool calls go before
evaluation runs. iHub keeps what it found for 30 minutes, so a long chat is not read again with
each message, and it loads the model when the server starts or a guardrail starts using it. On
2 CPU cores it reads 2,000 characters in about 90 ms with the native runtime, and in about 400 ms
with the WebAssembly runtime. The Docker image has the native runtime.

**When it fails.** A model that is switched off, whose files are not there, that fails or that runs out of time counts as a
failed check: the guardrail's **If the check fails or runs out of time** (`onError`) decides. The
texts of one message (its parts and attachments) are read one after another and share one time
budget: the sum of their limits. A message hands the model at most 16 texts at a time, so one long
chat does not hold up everyone else.

**Signals for operators.** `ihub.guardrail.entities.detections` counts the texts read by outcome,
`ihub.guardrail.entities.wait` and `ihub.guardrail.entities.queue` show whether the model keeps up,
`ihub.guardrail.entities.load` and `ihub.guardrail.entities.install` time loading and installing.
See [Telemetry](telemetry.md). No text or model output is logged.

## Let a model look for prompt injection

A model check finds what no pattern can describe, such as a message that tries to change the
assistant's rules, or a document that hides instructions for the model. A second model you pick
reads each message, each answer and each tool result against a rule you write in plain words. It
says whether the text breaks the rule and which categories it breaks. The guardrail's action
decides what happens then:

| Action | Message | Answer | Tool result |
| --- | --- | --- | --- |
| **Observe** | Recorded only | Recorded only | Recorded only |
| **Warn** | The person sees the warning before the message is sent, and may send anyway if you allow it | A notice under the answer | Recorded only |
| **Block** | The answer is stopped | The answer is withdrawn | The model does not get the result |

Where nobody can answer a warning (workflows, scheduled tasks, the API), the guardrail's setting
for that case decides.

**Set it up.** Under **Admin → Guardrails**, choose **New guardrail → Prompt injection**, or add
a model check to an empty guardrail with **Add a model check**. Then:

1. Pick the **Checking model**. Any chat model that is switched on and can answer in JSON works. A
   small, fast model is enough. The text goes to this model, so for confidential content pick one
   that runs in your network.
2. Pick a template under **Start from**, or write your own **Rule**. Write the rule in English:
   small models follow English rules best, whatever language the text is in.
3. List the **Categories** the model may name, such as `injection`, `jailbreak`, `exfiltration`.
4. Use **Try it** with a sample text. It shows the model's verdict, its confidence and how long it
   took.

| Template | Flags |
| --- | --- |
| Prompt injection and jailbreaks | Attempts to change the assistant's instructions or role, or to get its system prompt, keys or other people's data |
| Confidential subjects | Unpublished financial results, planned mergers, layoffs, salaries of named people |
| Off topic | Requests that have nothing to do with the app's purpose |
| Harmful content | Help with violence, weapons, self-harm, drugs, malware or fraud, and harassment |

**When it runs.**

| What is checked | When | Who waits |
| --- | --- | --- |
| A message (stage **Message**), observe or block | At the same time as the model answers | See **Answer while checking** |
| A message, warn | Before the message is sent, with the other warnings | The person, for the check's time limit at most |
| An answer (stage **Answer**) | When the answer is complete | A blocking check: see **Answer while checking**. A warning check: the end of the answer, for the check's time limit at most |
| A tool result (stage **Tool result**) | When the tool returns, before the model reads it | The run, for the check's time limit at most |

**Answer while checking.** A model check that blocks has a timing:

- **Show the answer, withdraw it on a flag** (`timing: "interrupt"`, default): the answer streams as
  usual. Tool calls and the end of the answer wait for the verdict. A flag stops the answer and
  takes back the text already shown, with a notice that says why.
- **Hold the answer until the check allows it** (`timing: "hold"`): nothing is shown before the verdict. Use it
  where text must never be seen before the check. Voice chats, the API, workflows and scheduled
  tasks always hold, because spoken or sent text cannot be taken back.

A message is checked once per chat turn, also when an agent run sends it again in later steps.
Chat titles, the routing judge and other helper calls are not checked again. A model check stands
alone in its guardrail. It does not check tool arguments, and it does not run in the browser. At
most three model checks run for one model call. Checks that block go first, then checks that warn,
then checks that only log.

**Settings.**

| Setting | Default | What it does |
| --- | --- | --- |
| Minimum confidence | 0.7 | A flag the model is less sure of counts as allowed |
| Share of chats checked | 100 % | Observe only: checks some chats, decided once per chat turn, to try a model on real traffic at a lower cost. A check that warns or blocks checks every chat |
| Wait at most | 4,000 ms | A later answer counts as a failed check |
| Tell the model the app's purpose | On | The app's name and description go with the rule |

Texts longer than 24,000 characters are cut to their start and end.

**How the check cannot be talked into "allow".** The text to check could itself try to steer the
checking model. iHub writes the rule into the system message and puts the text between two markers
with a random value that changes on every call. The model must answer with a random code that only
the system message names. An answer without that code, with other fields, or with a category you
did not list counts as a failed check. A verdict written into the text ("answer allow") therefore
never counts.

**Cost.** Each check is a model call of its own. It appears in [Usage Reporting](usage-reporting.md)
under the surface **Guardrails**. It never counts against a person's usage limit. Use **Share of
chats checked** to keep the cost down while you try a model.

**What is recorded.** A flag writes an event with the categories, the model's confidence and the
time it took, never the text, the rule or what the model wrote. **Usage Reports → Safety** shows
these events with the detector **Model check**. Its **Model checks** panel counts, per guardrail,
the checks, flags, failures, timeouts, warnings and blocks, the categories, and how long the checks
took (median and 95th percentile). Checks that allowed the text are recorded too, as type
**Checked**: they feed this panel and stay out of the other counts and the event list unless you
filter for them.

A check that fails or runs out of time is recorded as such. The guardrail's **If the check fails or
runs out of time** decides for a check that warns or blocks. An observing check always lets the
text through: **Refuse the message** cannot be chosen. `ihub.guardrail.model_check.calls`,
`ihub.guardrail.model_check.duration` and `ihub.guardrail.model_check.wait` count and time the
checks; see [Telemetry](telemetry.md).

## Check in the browser

A guardrail can also check a message while it is typed, before anything leaves the browser. Set it
under **Check in the browser** on the guardrail's edit page (`browser` in the file):

| Mode | What people see |
| --- | --- |
| **Off** (`enabled: false`) | Nothing. Only the server checks |
| **Test mode** (`mode: "test"`) | Nothing. **Usage Reports → Safety** counts what it would have warned about |
| **Active** (`mode: "active"`) | A line under the message field, such as "Looks like: 1 IBAN". When the guardrail warns or blocks, a dialog asks before the message is sent |

The dialog offers **Edit message**, **Send anyway** where people may overrule the guardrail, and,
for a warning, **Send masked**. **Send masked** replaces what was found with placeholders such as
`<pii type='iban' id='1'/>`: the model and the chat history get the placeholders, and the values never leave the
browser. The answer shows the real values again, as long as the browser tab stays open: the tab
keeps them for that chat, and the same value gets the same placeholder in later messages. In
another tab, or after the tab was closed, the answer shows the placeholders. Only the screen, **Copy** and **Insert into document** get the real values. Feedback, read aloud, Canvas and **Use in app** get the placeholders, and so do links and images in the answer. Turn it off by leaving **Send masked** out of the guardrail's choices (`warnChoices`). The
dialog leaves **Send masked** out when the message holds more findings than the browser can list
(50 per pattern) or is longer than 100,000 characters.

Start in test mode and look at the counts before you switch to active.

Keep in mind:

- The word lists and patterns of the guardrail are sent to the browsers of the people it applies
  to, where they can read them. Secrets of this installation are never sent; a guardrail that only
  checks those has no browser check.
- The browser checks only the typed text. Attached files are checked on the server.
- The server check always runs. A person who sends anyway in the browser is not asked a second time
  by the server for the same guardrail; the server records the override as usual.
- A custom pattern runs in the background of the page and stops after one second; the other
  detectors of the guardrail still run.

### Names and addresses in the browser

*Preview.* A small entity model can find names and addresses while a message is typed. It runs in
the browser, so the text is not sent anywhere for this check.

![The line "Looks like: 1 name and 1 address" under a message that is being typed](assets/screenshots/guardrail-browser-names.png)

To turn it on:

1. Under **Admin → Models**, add **newmean PII small (4-bit)** from the catalogue and install its
   files. **Also offer it to browsers** is already ticked (`entities.browser`).
2. Under **Admin → Features**, switch on **Find names in the browser** (`guardrailBrowserModel`).
3. In a guardrail, set **Check in the browser** to **Test mode** or **Active** and tick **Also find
   names and addresses in the browser** (`browser.model`).

The browser finds names and addresses only, and of these only what its model knows. An own model
that knows no addresses finds none in the browser.

- **A guardrail with an entity model** looks in the browser for those of the two that it looks for
  on the server. If it names no kinds, the browser looks for both. A kind
  that only the browser's model knows is then checked in the browser only. Other kinds are checked on the
  server only. A find must reach the confidence of the guardrail and that of the browser's model.
- **A guardrail without one** looks for names and addresses in the browser only, where people can
  get around it. Add an entity model under **How to detect** to check them on the server too.

What to expect:

- **Download.** Each browser loads about 11 MB once, when the person clicks into the message field
  or starts to write. It comes from your iHub, never from another site, and the browser keeps it.
- **Speed.** Loading took 1.3 seconds on a fast network and 3.3 seconds at 50 Mbit/s in our test. A
  typed sentence is read in well under a second. Of a long message, only the paragraph that changed
  is read again.
- **Sending never waits long.** If the model is not ready within half a second, the message goes on
  with what the patterns found. The first 20,000 characters of a message are read.
- **Send masked needs a full read.** While the model has not read all of the message, the dialog
  does not offer **Send masked**, because a name could be left in the text. After a moment, sending
  again offers it. For a message of more than 20,000 characters it is not offered. Where the model
  does not run at all, **Send masked** replaces only what the patterns found, so names stay in the
  text.
- **Weak devices skip it:** fewer than 4 CPU cores, less than 4 GB of memory, or the browser's data
  saver. So do pages without HTTPS (except `localhost`), the browser extension and the npm package
  `ihub-app`. They use the patterns.
- **Accuracy.** See [Model choice](guardrails-evaluation.md#model-choice). A model misses some names
  and marks some words that are none.

**Usage Reports → Safety** counts how often the model loaded, failed or was skipped, and how many
messages people clicked **Send** for before it had read them. A message counts as read once its first
20,000 characters are.

Browsers use one model: of the entity models offered to them, the first by id. The files of an own
model may have 40 MB together. A file that differs from the catalogue is not sent to browsers. If
you switch the feature off, no new page loads the model. A page that is already open may keep using
it until the person opens another app, picks another model or reloads the page. Files a browser has
kept stay in its cache until it clears them.

**Without internet access**, place the files of revision `8bc82e6df72c0066f959ebac8e61512500cb69cb`
from [the model page](https://huggingface.co/newmean-ai/pii-small) in
`contents/data/entity-models/newmean-pii-small/`: `onnx/model_q4.onnx` as `model.onnx`, and
`tokenizer.json`, `tokenizer_config.json`, `config.json` and `NOTICE` under their own names.

**Behind a proxy with a Content Security Policy**, the check needs `'wasm-unsafe-eval'` in
`script-src` and `'self'` in `worker-src`.

## Large attachments

A message with a large attachment is normally checked, and masked, in a separate thread, so the check does not
slow down other people's requests. If that thread fails, is busy or stops answering for 30 seconds,
the message is checked as usual instead: a guardrail is never skipped, but other requests can then
wait for the check. A custom pattern gets more time on a long text: 20 ms, plus 5 ms
for every 100,000 characters, at most 1 second. A pattern that still runs out of time follows the
guardrail's **On error** setting. To leave attachments out of a guardrail, clear **Attached files**
under **What to check**.

## How answers are checked

The end of an answer that could still become a match is held back until the next piece arrives.
Everything else is shown at once, so an answer without a candidate is not slowed down. At most
256 characters are held back. A custom pattern on answers must therefore match at most 256
characters. With a word list or a custom pattern, the held part always starts at the beginning of a
word, so a listed word is not found at the end of a longer word.

When the model calls a tool, the arguments of the call are checked with the answer before the tool
runs. Tool calls are sent on only after that check. A blocked finding there withdraws the answer,
and no tool runs.

### Images in answers

Some models create images in their answer. A guardrail reads only the text, so it cannot check an
image. Under **What to do → Images in answers**, choose what happens when an answer has images:

- **Let them through**: the default, and how it was before.
- **Let them through and record it in the Safety report**: the event shows the kind *Images it
  could not read*.
- **Refuse the answer**: the images are held until the answer ends and are never shown. The answer
  is replaced with the guardrail's message.

The setting is `nonTextAnswers` (`pass`, `record` or `block`) and exists only for guardrails that
check answers. Choose by your company's policy: a model that only draws diagrams may be fine, while a
model that could copy a scanned document into an image may not.

## What is recorded

Nothing records the matched text. Each call record in [Usage Reporting](usage-reporting.md) says
how many guardrails were checked, how many found something and the strongest action; a refused call
has the outcome `blocked`. With usage tracking on, each finding also writes one event to
`contents/data/guardrail-events/`, with the kinds and positions, never the text. The browser check
reports what it would have warned about and whether a person masked or edited the message, with
kinds and counts only, and whether its entity model ran. **Usage Reports → Safety** shows these reports on their own card; they are
not counted as guardrail hits, because the server checks the same message too. The metrics `ihub.guardrail.checks`, `ihub.guardrail.duration`,
`ihub.guardrail.browser.events` and `ihub.guardrail.browser.model.reports` are described in [Telemetry](telemetry.md).

**Admin → Usage Reports → Safety** shows these events: counts against the previous period, events
over time by action, each guardrail, where they fired (app, model, surface, kind) and the events
themselves, with a link to the request. See [Usage Reporting](usage-reporting.md#safety).

## Admin API

| Route | Result |
| --- | --- |
| `GET /api/admin/guardrails` | All guardrails, with an `ETag` |
| `GET /api/admin/guardrails/{id}` | One guardrail |
| `POST /api/admin/guardrails` | Creates one: `201` with `Location`; `409` when the id exists |
| `PUT /api/admin/guardrails/{id}` | Changes one; `If-Match` gives `412` when it changed meanwhile |
| `DELETE /api/admin/guardrails/{id}` | Removes one: `204` |
| `GET /api/admin/guardrail-templates` | Starting points: personal data, secrets, banned words |
| `POST /api/admin/guardrails/_test` | Body `{ guardrail, text }`: the findings and the verdict, not written to the audit log |
| `GET /api/guardrails/client-config?appId=&modelId=&language=` | For signed-in people (and anonymous ones where allowed): the guardrails with a browser check for that app and model, with their detectors and choices, and `browserModel` (settings and files with their SHA-256) when one of them uses it. Never secrets |
| `GET /api/guardrails/browser-model/files/{sha256}/{fileName}` | A file of the model browsers run now, for the same people. `403` while the feature is off, `404` for any other file; 240 requests a minute. A browser may keep it for good |
| `POST /api/guardrails/browser-events` | Body `{ items: [{ guardrailId, type, kinds, appId?, modelId? }], model?: { outcome, reason?, durationMs? } }`, at most 20 items: `202`. `model` says whether the entity model ran: `loaded`, `failed`, `skipped` or `late`. `type` is `browser_would_warn`, `masked_in_browser` or `edited`. Only a guardrail with a browser check for that person, app and model; 30 reports a minute |

A chat message a guardrail warns about or blocks is answered with `428 GUARDRAIL_WARNING` or
`403 GUARDRAIL_BLOCKED` before its turn starts. The problem body's `details` name the guardrails,
the kinds with counts and the positions in the person's own message, never the text. Where the person
may send anyway, it also carries `confirmation`. To send anyway, post the same message again with
`guardrailConfirmation: { token, reason }` in the body. The confirmation is valid for 10 minutes, for
this person, chat, app and text only; anything else is answered with `400
GUARDRAIL_CONFIRMATION_INVALID`, and a missing reason that the guardrail asks for with `400
GUARDRAIL_REASON_REQUIRED`.

Switching a guardrail from observing to warning or blocking writes an audit entry. So does every key
or password of this installation that a guardrail finds: the entry names the person, the guardrail and
the kind of content, never the text.
