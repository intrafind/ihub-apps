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
3. Under **What to measure**, tick one or more guardrails. Tick **All built-in patterns** to
   compare them with every pattern iHub ships.
4. Select **Start evaluation**. The result page opens and shows the progress. A run of the shipped
   sets takes a few seconds.

![New evaluation: the German and English sample texts on the left, the guardrails to measure on the right](assets/screenshots/guardrails-evaluation-new.png)

Only the word lists, built-in patterns and your own patterns of a guardrail are measured. Keys and
passwords of this installation are never measured: a sample text cannot hold them.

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

## Who can see what

Only full admins can open the evaluation. Reading sample texts or the texts behind a number writes
an entry to the audit log with the set or run and the number of texts, never the texts. Runs keep
only positions and kinds, not text. iHub keeps the newest 50 runs.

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

The kinds a set can mark are: `email`, `phone`, `iban`, `creditCard`, `deTaxId`, `providerKey`,
`privateKey`, `word`, `name`, `address`, `organisation`, `dateOfBirth`, and `custom:<label>` for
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
