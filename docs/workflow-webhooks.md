---
description: "Start an iHub workflow from another system, follow its run and read the result."
audience: developer
type: how-to
---

# Start a workflow from another system

> [!NOTE]
> **Preview:** workflows can still change before they leave the Preview.

Another system, such as a ticket system or a script, starts a workflow with one signed HTTP call.
iHub returns the run it started. With a key you can then ask for the state of the run and its result.

## Before you start

You need:

- a workflow with a webhook: in the workflow editor, under **When it runs**, select
  **Add a webhook** and save
- the address of the webhook, shown there
- its secret: select **Create secret**. iHub shows it once. Keep it like a password.

## 1. Send the call

Send a `POST` with a JSON body of at most 1 MB and three headers:

| Header | Value |
| --- | --- |
| `X-iHub-Timestamp` | The time of the call in Unix seconds. iHub takes calls up to 5 minutes old and up to 30 seconds ahead of its clock. |
| `X-iHub-Nonce` | 32 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `_` and `-`, new for each call. |
| `X-iHub-Signature` | `sha256=` and the hex HMAC-SHA256, with the secret, of `<timestamp>.<nonce>.<raw body>`. |

```bash
body='{"topic":"Offices"}'
ts=$(date +%s); nonce=$(openssl rand -hex 16)
sig=$(printf '%s.%s.%s' "$ts" "$nonce" "$body" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -i -X POST "$ADDRESS" -H "X-iHub-Timestamp: $ts" -H "X-iHub-Nonce: $nonce" \
  -H "X-iHub-Signature: sha256=$sig" -H 'Content-Type: application/json' --data "$body"
```

iHub returns `202` with the run, and its address in the `Location` header:

```json
{
  "executionId": "wf-exec-0b6f2c1e-93a4-4d07-8f15-2f6f0f3f7f52",
  "workflowId": "weekly-digest",
  "status": "running",
  "startedAt": "2026-12-28T20:00:01.000Z"
}
```

### Senders that sign only the body

Some systems, such as GitHub, can sign only the body. Send the header `X-Hub-Signature-256` with
`sha256=` and the hex HMAC-SHA256 of the raw body, and none of the three headers above.

Nothing but the body tells such calls apart. The same body starts one run in 30 days. If your system
sends equal bodies on purpose, add a field that changes, or use the three headers.

## 2. Use what the call sends

- **Fields.** A field of the body fills the Start input of the same name.
- **The whole body.** Give the Start step one input of the type **Structured data (JSON)**. If the
  body has no field of that name, the input gets the whole body. Paste an example of what the other
  system sends into the input, and **Insert a value** offers its fields in the steps.

Fields that start with `_` are left out. The body is text from outside: in an **Agent** step, allow
only the tools it needs, and put an **Ask a person** step before an action that changes something.

## 3. Follow the run and read the result

The run belongs to the [owner of the webhook](workflows.md#whom-a-run-acts-as). The owner creates a
[personal API key](personal-api-keys.md), and your system asks with it:

```bash
curl -H "Authorization: Bearer $KEY" "https://ihub.example.com$LOCATION"
```

| Field | Meaning |
| --- | --- |
| `status` | `pending`, `running`, `paused` (a question waits for a person), `completed`, `failed` or `cancelled` |
| `results` | The results of the workflow by name, once it is `completed` |
| `failure` | The step a failed run stopped at, with a `code` and a `category` |

Ask every few seconds at most. Without a key, the owner finds the run under
**Agents & workflows → Workflow runs**.

## When a call starts no run

Errors have the form described in [Error responses](error-responses.md). Branch on `code`.

| Status and `code` | Meaning | What to do |
| --- | --- | --- |
| `400 BAD_REQUEST` | The body is not JSON. | Correct the body. |
| `401 WEBHOOK_SIGNATURE_INVALID` | A header is missing or malformed, the call is too old, or the signature is wrong. | Sign the exact bytes you send, and check the clock. |
| `401 AUTH_REQUIRED` | The webhook has no secret. | Create one in the editor. |
| `404 NOT_FOUND` | The workflow or its webhook does not exist or is switched off. | Check the address. |
| `409 WEBHOOK_REPLAYED` | iHub already took this call. `details.executionId` names its run. | Nothing: treat it as a success. |
| `409 RUN_IN_PROGRESS` | Another delivery of the same call is under way. | Send the same call again. |
| `409 WORKFLOW_TRIGGER_PAUSED` | The webhook is paused. | Ask its owner or an admin. |
| `413 PAYLOAD_TOO_LARGE` | The body is larger than 1 MB. | Send a link or an id instead. |
| `429 RATE_LIMITED` | More than 60 calls in a minute, or the hourly limit of a personal workflow. | Wait for `Retry-After`. |
| `503 UNATTENDED_RUNS_PAUSED` | An admin paused all unattended runs. | Send it again later. |

**Send again safely.** After a timeout, send the same call with the same three headers. It starts no
second run. After 5 minutes, sign it again with a new time; it is then a new call.
