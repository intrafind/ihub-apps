---
description: "Find out how sensitive your users' chats are, and which models are cleared for that, before automatic model routing goes live."
audience: admin
type: reference
---

# Automatic Model Routing

Automatic model routing will pick, for each chat turn, a model that you cleared for how sensitive
the turn is. This release has the first part: **observe mode**. It counts how sensitive the
turns of your users are and what routing would do with them. It changes nothing: every chat keeps
the model it has today.

Use it to answer two questions before routing goes live:

- How many turns contain bank details, tax ids, secrets or the words you list?
- Would those turns have a model cleared for them, or would they be refused?

Observe mode is set in a file for now. The admin page follows with routing.

## Switch observe mode on

1. If `contents/config/modelRouting.json` does not exist (an updated installation does not get
   it), copy `server/defaults/config/modelRouting.json` there. The file needs its `levels`; a file
   with only a mode is refused.
2. Change `mode`, or add `appModes` for single apps, and keep the rest of the file. The file
   reloads without a restart.

   ```text
   "mode": "observe",
   "appModes": { "hr-assistant": "observe" },
   ```

- `mode` is `off` (the default) or `observe`, for every app.
- `appModes` sets a different mode for single apps.

A file that is not valid is refused. Routing then stays off, or keeps the last valid copy, and the
server log says why.

## Levels and rules

`levels` lists the sensitivity levels from lowest to highest. The shipped ones are Öffentlich,
Intern, Vertraulich and Streng vertraulich. You can rename, add or remove levels (2 to 8).

`levelRules` raise a turn's level. A rule counts findings of the guardrail detectors (`kinds`) or
words (`keywords`):

| Rule | Raises to | When |
| --- | --- | --- |
| `iban` | Vertraulich | an IBAN with a valid checksum |
| `credit-card` | Vertraulich | a card number with a valid check digit |
| `tax-id` | Vertraulich | two or more German tax ids |
| `secrets` | Streng vertraulich | an API key or a private key |
| `many-emails` | Intern | five or more different e-mail addresses |
| `marked-confidential` | Streng vertraulich | the words "streng vertraulich" (off: e-mail footers carry them) |

- `minCount` needs that many findings; `minDistinct` that many different values.
- `allowlist.values` never count: your own IBANs, known test numbers. Spaces and case do not
  matter.
- `allowlist.emailDomains`: addresses in these domains never count.
- `floors.apps` and `floors.groups` set a minimum level for every turn of an app, or of a member of
  a group.
- `unsure.startLevel` is the level every turn starts at. `unsure.detectorError` is the level of a
  turn whose check failed.

**What the rules find.** Payment data, tax ids, secrets and your words. They do not find names
with health data, salaries or HR files by themselves. Use minimum levels per app and group for
those.

## Clear a model

Add `dataHandling` to the model's configuration:

```json
"dataHandling": {
  "maxSensitivity": "confidential",
  "approvedBy": "Data protection officer",
  "approvedAt": "2026-12-01",
  "reference": "DPIA 2026-17"
}
```

`maxSensitivity` is the highest level the model may receive. A model without it, or with an
unknown level, counts as cleared for the lowest level only. iHub never sets it for you.

`approvedBy`, `approvedAt` and `reference` are your own record of who approved the clearance. They
stay on the server: the model list that users' browsers load carries only `maxSensitivity`.

## What you see

Observe mode counts in the telemetry metrics `ihub.routing.decisions` and
`ihub.routing.detector_errors` (see [Telemetry](telemetry.md)). Each sent turn of an app in observe
counts once, by outcome:

- `would_pass`: the turn's model is cleared for the turn's level.
- `would_reroute`: another model the user may use is cleared.
- `would_refuse`: no model the user may use is cleared.

The count holds the level's rank, never a text, a value or a person. The check runs after the turn
has started, so the answer does not wait for it. It still uses CPU on the same server, about 1 to
20 ms per 100,000 characters.

The count is an estimate made when the turn starts. It looks at the model the turn asks for, and at
the model the turn would fall back to when that one is not allowed. A turn that fails later is
still counted.

**Learn more:** the concept in `concepts/auto-model-routing-2026-12/`.
