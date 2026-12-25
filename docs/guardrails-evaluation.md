---
description: "Measure a content guardrail on sample texts before it warns or blocks: precision, recall and the texts behind each number."
audience: admin
type: how-to
---

# Evaluate a Guardrail

Before a guardrail warns or blocks real messages, measure it on sample texts. You see how much it
finds and how often it is right, and you can read every text it got wrong.

You find it under **Admin → Platform → Guardrails → Evaluation** (`/admin/guardrails/evaluation`).

## Run an evaluation

1. Open **Admin → Platform → Guardrails** and select **Evaluation**.
2. Under **Sample texts**, pick a set. iHub ships one in German and one in English, 100 texts each.
   You can also [use your own sample texts](#use-your-own-sample-texts).
3. Under **What to measure**, tick one or more guardrails. Tick **All built-in patterns** to
   compare them with every pattern iHub ships.
4. Select **Start evaluation**. The result page opens and shows the progress. A run of the shipped
   sets takes a few seconds.

![New evaluation: the German and English sample texts on the left, the guardrails to measure on the right](assets/screenshots/guardrails-evaluation-new.png)

The word lists, built-in patterns, your own patterns and the entity model of a guardrail are
measured, with the kinds and minimum confidence the guardrail sets. Check services are not
measured. Keys and passwords of this installation are never measured: a sample text cannot hold
them.

An evaluation is not a real check. It writes nothing to the **Safety** report and never counts as
a hit of the guardrail.

## Read the result

For each guardrail, a table shows per kind of content:

| Column | What it means |
| --- | --- |
| **Expected** | Passages the sample texts mark as this kind |
| **Right** | Passages the guardrail found as expected |
| **Missed** | Passages in the samples that the guardrail did not find. In a real chat, such text would leave unchecked |
| **Invented** | Passages the guardrail found where the samples have nothing of that kind. A person would be warned for nothing |
| **Precision** | How often a find is right: Right ÷ (Right + Invented) |
| **Recall** | How much of what is there is found: Right ÷ (Right + Missed) |

![Result of the guardrail Personal data on the German sample texts: per kind the expected, right, missed and invented passages, precision and recall](assets/screenshots/guardrails-evaluation-result.png)

Select a number to read the texts behind it. Underlined passages are expected, outlined passages
were found. The list under each text names each passage with its outcome.

Some things to know when you read the numbers:

- **Not covered** means the guardrail cannot find this kind, such as names. Such kinds are left out
  of the totals.
- **Few examples: treat as a rough guide** appears when a kind has fewer than 30 expected passages.
  A single miss then moves the numbers a lot.
- **n/a** means there was nothing to divide by, for example no find at all.
- **Characters hidden** is the share of expected characters inside a find. **Texts that would
  leak** counts texts where a passage was not hidden completely. Both matter if you mask.

## Measure an entity model or an NER service

Patterns cannot find names and addresses. An entity model can. Before a guardrail uses one, measure
it here on the same sample texts.

Add the model on **Admin → Models** with the type **Entity model (guardrails)** (see
[Content Guardrails](guardrails.md#find-names-and-addresses-with-an-entity-model)). The Docker image
holds no entity model. iHub offers one in its catalogue; you can also add another one, and its
licence is then your decision.

**A model file.** Choose **Model files in iHub (ONNX)** and put the model on the server in the
folder named after the model's id, for example `contents/data/entity-models/eu-pii/`:

| File | What it is |
| --- | --- |
| `model.onnx` | A token classifier in ONNX format. An int8 file is smaller and faster. |
| `tokenizer.json`, `tokenizer_config.json` | The model's tokenizer, as on the model's page. |
| `config.json` | The model's configuration with `id2label`. |

**An NER service.** If you already run an NER model as a service, choose **NER service** and enter
its address and the model it serves. iHub speaks the `/pooling` contract of the vLLM NER plugin, the
same one the iFinder NER client uses. The service gets the text in pieces of at most 2,000
characters (**Characters per request**). The SSL whitelist and the proxy of **Admin → Platform**
apply to the call; an API key is sent as a bearer token.

Under **Entity types**, write each of the model's types without `B-` or `I-` and the kind it counts
as: `name`, `address`, `organisation` or `dateOfBirth`. A type that is not listed is ignored.
**Minimum confidence** drops passages the model is unsure of. In the model's file
(`contents/models/<id>.json`) the settings are under `entities`:

```json
{
  "id": "eu-pii",
  "modelId": "bardsai/eu-pii-anonimization-multilang",
  "modelType": "entities",
  "provider": "ner-service",
  "url": "http://ner:8000",
  "name": { "en": "EU PII, multilingual" },
  "description": { "en": "Finds personal data in EU languages" },
  "entities": {
    "kinds": {
      "PERSON_NAME": "name",
      "POSTAL_ADDRESS": "address",
      "ORGANIZATION_NAME": "organisation",
      "DATE_OF_BIRTH": "dateOfBirth"
    },
    "minScore": 0.5,
    "licence": {
      "model": "Apache-2.0",
      "trainingData": ["ai4privacy openpii-1m (CC-BY-4.0)", "nvidia/Nemotron-PII (CC-BY-4.0)"]
    }
  }
}
```

**Where a model file runs.** iHub runs it on the native runtime when the server can load it, and
on WebAssembly otherwise. The native runtime is about five times faster. It needs a Linux with glibc
(such as Debian or Ubuntu), Windows or macOS. The iHub Docker image is built on Debian, so the
model runs on the native runtime there too. **Runs on** and **CPU cores** set `entities.runtime`:

```json
"runtime": { "engine": "auto", "device": "gpu", "threads": 2 }
```

- `engine`: `auto` (default), `native` or `wasm`.
- `device`: `cpu` (default) or `gpu`. A GPU needs the native runtime: DirectML on Windows (any
  DirectX 12 graphics card), CoreML on macOS, and NVIDIA CUDA 12 on Linux x64. Without it the model
  runs on the CPU. The packaged iHub download and the Docker image leave out the CUDA files to
  stay small; for CUDA, install iHub with npm or run the model as an NER service.
- `threads`: CPU threads for the model, 2 by default.

The native runtime can send usage data to Microsoft. iHub switches this off by setting
`ORT_DISABLE_TELEMETRY=1` for the server, unless you set the variable yourself.

The model then shows under **What to measure** with its licence. A model file runs in a thread of
its own on the server, so chats do not wait for it. Measuring a model does not use it in any
guardrail yet.

### Results by confidence

A model or NER service gives each find a confidence between 0 and 1. Its result page then shows
**By confidence**: the precision and recall you would get if only finds at or above 0.5, 0.6, 0.7,
0.8 or 0.9 counted. A higher minimum usually invents less and misses more. Patterns and word lists
have no confidence, so they get no such table.

The model passes on only finds at or above its own minimum, its **Minimum confidence** on the Models page. Lower
minimums are left out of the table, because they were not measured. To try a lower one, lower
`minScore` and evaluate again. To use a minimum you chose, set it as `minScore`.

![Precision and recall of an NER service for names at a minimum confidence from 0.5 to 0.9](assets/screenshots/guardrails-evaluation-thresholds.png)

## Model choice

We measured these models on the shipped sample texts. A model is good enough for the server when,
in German and in English, it finds at least 85 % of names and 75 % of addresses, at least 80 % of
what it finds is right, it checks 2,000 characters in at most 50 ms (95th percentile, 2 CPUs), and
the file is at most 120 MB. For the browser, recall may be 5 points lower and the download at most
15 MB.

Measured in December 2026 on a 4-core Intel Xeon (2.3 GHz). Recall is shown as German / English.
Speed is the 95th percentile for 2,000 characters, on 1 CPU thread in WebAssembly.

| Model | Size | Names | Addresses | Precision | Speed | Model licence | Training data |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [PrivAiTe PII MiniLM](https://huggingface.co/crp4222/privaite-pii-minilm) ¹ | 118 MB | 100 % / 98 % | 100 % / 100 % | 91 % / 96 % | 780 ms | BSD-3-Clause | Commercial use allowed (CC-BY-4.0, Apache-2.0, MIT, CC0) |
| [Ritual PII MiniLM](https://huggingface.co/Ritual-Net/ritual-pii-minilm) | 118 MB | 100 % / 100 % | 100 % / 12 % | 90 % / 69 % | 810 ms | BSD-3-Clause | Same as above |
| [bardsai EU PII](https://huggingface.co/bardsai/eu-pii-anonimization-multilang) ¹ | 279 MB | 100 % / 100 % | 100 % / 100 % | 79 % / 86 % | 2,410 ms | Apache-2.0 | CC-BY-4.0, MIT |
| [Davlan multilingual NER (DistilBERT)](https://huggingface.co/Davlan/distilbert-base-multilingual-cased-ner-hrl) | 135 MB | 100 % / 96 % | none | 94 % / 96 % | 1,380 ms | AFL-3.0 | Research-only news corpora |
| [openmasq NER multilingual](https://huggingface.co/openmasq/ner-multilingual) | 98 MB | 100 % / 98 % | none | 88 % / 96 % | 1,370 ms | Apache-2.0 | Learned from the Davlan model |
| [newmean PII small](https://huggingface.co/newmean-ai/pii-small), 4-bit | 7 MB | 100 % / 100 % | 100 % / 100 % | 96 % / 97 % | 930 ms | Apache-2.0 | Synthetic texts the publisher made with a language model |
| [newmean PII medium](https://huggingface.co/newmean-ai/pii-medium), 4-bit | 11 MB | 100 % / 100 % | 100 % / 100 % | 100 % / 97 % | 1,540 ms | Apache-2.0 | Same as above |
| [Mozilla Smart PII Redactor](https://huggingface.co/Mozilla/smart-pii-redactor-v1-onnx), 4-bit | 15 MB | 100 % / 100 % | 50 % / 24 % | 75 % / 67 % | not measured | Apache-2.0 | not checked |

¹ Its `LOCATION` type is counted as an address (`"LOCATION": "address"` under `kinds`).

The runtime changes speed, not what a model finds. PrivAiTe PII MiniLM, 95th percentile for 2,000
characters, on the same CPU:

| Runtime | 1 thread | 2 threads | 4 threads |
| --- | --- | --- | --- |
| Native | 132 ms | 90 ms | 78 ms |
| WebAssembly | 780 ms | 425 ms | about 300 ms |

**Result:** PrivAiTe PII MiniLM meets every bar except speed. With the native runtime it comes
close (90 ms on 2 threads of this slow CPU); a current server CPU or a GPU should reach 50 ms. If
you use it, name the training data sets as their licences ask (CC-BY-4.0 needs attribution); its
`NOTICE` file does. It is the model iHub offers to install. The Davlan models find no addresses, and
their training data allows research use only.

**In the browser:** newmean PII small meets the accuracy and size bars for browsers, but not
the speed bar: it reads 2,000 characters in about 930 ms on one thread. A typed sentence takes far
less, and sending never waits longer than half a second, so it is the model iHub offers for
[names and addresses in the browser](guardrails.md#names-and-addresses-in-the-browser). With its
tokenizer and the runtime, a browser loads about 11 MB. The numbers are the same when a text is
read paragraph by paragraph, as the browser does. The sample texts are few and partly synthetic, as
is the training data of this model, so measure it on [your own sample texts](#use-your-own-sample-texts)
before you rely on it.

iHub drops a single German noun that is also a common surname, such as Koch or Fischer, as a name
unless a title such as Herr or Frau comes before it. Evaluations and guardrails both apply this
rule. The numbers above were measured before it; no name in the shipped sample texts is such a
single word, so the rule can only raise precision there.

## Act on a result

- **Low recall:** the guardrail misses content. Add a built-in pattern, a word list or your own
  pattern, then evaluate again.
- **Low precision:** the guardrail warns for nothing. Read the **Invented** texts. A word list with
  **Whole words only** cleared, or a broad pattern, is the usual cause.
- **Good numbers on both:** switch the guardrail from observe to warn or block. The confirmation
  shows its last evaluation.

The guardrail list shows **Last evaluation** with precision and recall under each guardrail that
was evaluated. **Stale** means its word lists or patterns changed since: evaluate it again. When a
guardrail that was never evaluated is switched to warn or block, the confirmation offers
**Evaluate first**.

## Compare two evaluations

Compare two evaluations to see whether a change to a guardrail helped.

1. Open **Admin → Platform → Guardrails → Evaluation**.
2. Under **Evaluations**, tick **Compare** at two finished evaluations.
3. Select **Compare the two chosen**.

You can also select **Compare with another evaluation** on the page of a result, then tick a
second evaluation.

The older evaluation is **Before**, the newer one **After**. If an evaluation measured more than
one guardrail or model, choose under **What was measured** which one to compare. For each kind,
the table shows precision, recall, missed and invented of both, and the change:

- **+10 pts better** or **−18 pts worse**: precision and recall change in percentage points.
  Fewer missed or invented passages are better.
- **New** means only the newer evaluation covers this kind. **Dropped** means only the older one
  did.
- **Kinds both cover** adds up only the kinds that both evaluations cover. A guardrail that now
  finds more kinds is not judged on kinds the older one never had.
- Kinds that neither covers are listed under the table.

![Two evaluations of the guardrail Contact and bank details compared: IBANs and phone numbers are new, phone numbers invent 10 passages, and e-mail addresses, the kind both cover, stay the same](assets/screenshots/guardrails-evaluation-compare.png)

A warning appears when the two evaluations used different sample texts, or the same set after you
changed it. The numbers then do not show the change of the guardrail alone.

## Use your own sample texts

The shipped texts are general. To measure a guardrail on texts like the ones your users send, add
your own. They show up under **Sample texts** with the label **Own**.

**Write them in iHub:**

1. Under **Sample texts**, select **Write sample texts**.
2. Give the set a name and say which language the texts are in.
3. Paste or type a text. Select a passage a guardrail should find, choose what it is, such as
   **Names** or **IBANs**, and select **Mark**. Choose **Own label…** for a kind of your own.
4. Mark every such passage. A text with nothing marked says that a guardrail should find nothing
   in it, which is how you test for false alarms.
5. Add more texts with **Add a text**, then select **Save**.
6. Select **Evaluate with these texts** to start an evaluation with them.

A mark follows its passage when you change the text. When the passage is no longer in the text,
the mark is removed and the page says so. Two marks that end on the same passage become one.

While an evaluation of a set is waiting or running, you cannot save or delete the set. Wait until
the evaluation ends, or cancel it.

![Editor of own sample texts: a pasted support ticket with an IBAN and a name marked](assets/screenshots/guardrails-evaluation-own-texts.png)

**Upload a file:** select **Upload a file**, pick a JSONL or CSV file, and give the set a name and
a language. A file can hold up to 2,000 texts of up to 20,000 characters each, and is at most 5 MB.
Save the file as UTF-8; a file in another encoding, such as the Windows encoding of older Excel
versions, is refused. Sets you write in iHub have the same limits, so you can always upload a
download again.

- **JSONL:** one text per line, as the shipped sets are written:
  `{"id":"t-1","text":"Bitte auf DE89 3704 0044 0532 0130 00 überweisen.","expect":[{"start":9,"end":36,"kind":"iban"}]}`.
  `id` is optional. `value` in a passage is optional; when it is there, it must be the text at
  those positions. Positions count characters as JavaScript does (UTF-16 code units). iHub stores
  every text with Windows line breaks turned into plain ones and accents composed (NFC). When
  that changes a text, positions may refer to the text as written in the file or to the stored
  text; with `value`, iHub takes the one that matches.
- **CSV:** the columns `id`, `text`, `kind` and `value`, and optionally `start`, `end` and `tags`.
  Rows with the same `id` belong to one text; write the text on the first of them. A row with
  `start` and `end` marks that passage. Without them, every place the `value` occurs in the text
  is marked. A row with an empty `kind` and `value` is a text with nothing to find. Separate
  tags with spaces.

When a file has problems, nothing is added. The page lists each problem with its line and field,
such as "Line 3 (expect[0].kind): This kind is not known". It never shows the text of the file.

**Change, copy, download and delete:** under each set, **Edit** opens your own sets in the editor.
**Make a copy** turns any set, also a shipped one, into an own set you can change. **JSONL** and
**CSV** download a set. In a CSV download, a cell that starts with `=`, `+`, `-` or `@` gets a
leading `'`, so a spreadsheet does not run it as a formula; an upload reads it back as it was. A
CSV download has the `start` and `end` columns, so an upload marks exactly the same passages.
**Delete** removes an own set together with every evaluation of it. Shipped sets cannot be changed
or deleted.

You can keep up to 50 own sets.

## Who can see what

Only full admins can open the evaluation. Reading sample texts, downloading them or reading the
texts behind a number writes an entry to the audit log with the set or run and the number of
texts, never the texts. Adding, saving and deleting own sets is in the audit log too, again
without the texts. Runs keep only positions and kinds, not text. iHub keeps the newest 50 runs.

Your own sample texts are stored encrypted, with the same key provider as the texts of projects.
They record no person: who added or changed a set is only in the audit log. Use made-up or
anonymised texts where you can; a set is not deleted when a user is deleted.

## The shipped sample texts

The shipped sets are made up. Every value comes from a range kept free for fiction, documentation
or tests:

- E-mail addresses use `example.com`, `example.org` and `example.net`.
- German phone numbers are the numbers the Bundesnetzagentur keeps for films and TV. English
  phone numbers are the ones Ofcom keeps for drama, and the 555-01xx range.
- IBANs and credit card numbers are the published examples and test numbers.
- Names combine common first and last names of many origins, never a public person.
- Addresses are in towns that do not exist.

Each set also holds texts that only look like personal data, such as an order number that looks
like a phone number or an IBAN with wrong check digits. A good guardrail finds nothing there.

### Annotation rules

The sets mark passages by these rules. Follow them in your own sets too, or the numbers compare
different things.

- A title or a salutation is not part of a name: in "Frau Dr. Anna Kowalski" the name is "Anna
  Kowalski".
- A full address is one passage, from the street to the town, with the postcode.
- A date is a date of birth only when the text says so ("born on", "geboren am", "Geburtsdatum").
- A company named after a person is an organisation, not a name.
- An e-mail address is one passage. The name inside it is not marked again.
- Offsets count characters of the text after Unicode NFC normalisation; the end is exclusive.

The kinds a set can mark are: `email`, `phone`, `iban`, `creditCard`, `deTaxId`,
`deSocialSecurity`, `deHealthInsurance`, `deVatId`, `deIdCard`, `deTaxNumber`, `deLicensePlate`,
`deCommercialRegister`, `dePostalCode`, `ipAddress`, `macAddress`, `cryptoWallet`, `providerKey`, `privateKey`, `word`, `name`, `address`, `organisation`, `dateOfBirth`, and `custom:<label>` for
your own patterns.

### How a find counts

- A find matches an expected passage when both are of the same kind and they overlap by at least
  half of the longer one. A huge find over a whole sentence does not count for a short name inside
  it.
- Each expected passage and each find is used once; the largest overlaps are paired first.
- Finds of one kind that are separated only by spaces, commas, hyphens, full stops or one line
  break count as one find, so "Anna" and "Kowalski" found apart count as "Anna Kowalski".
- A find of the wrong kind, such as a tax ID found as a phone number, counts twice: the tax ID as
  missed and the phone number as invented.

## Related

- [Content Guardrails](guardrails.md)
- [Telemetry](telemetry.md): the metrics of evaluation runs
