---
description: "Require a user's confirmation before a model runs a tool with side effects."
audience: admin
type: how-to
---

# Tool Approval

A model can decide on its own to call a tool: search your documents, then ask an external MCP
server with what it found, or comment on a Jira issue. **Tool approval** lets an administrator
decide which of those calls a person has to approve before anything is sent.

The risk is not only writes. A _read_ on an external system can carry internal information out
(search your own sources, then pass what you found to an external tool). So approval depends on
what a call does (**side effect**) and where its data goes (**data flow**).

Approval is **opt-in**: nothing is asked until an administrator sets a mode. An upgrade does not
change how existing tools behave.

## Modes

| Mode     | When a person is asked                                                                     |
| -------- | ------------------------------------------------------------------------------------------ |
| `never`  | Never (the default).                                                                       |
| `writes` | Unless the call only reads. `write`, `destructive` and `unknown` are asked for, and so is a `read` that only a remote server's own annotation claims. |
| `always` | For every call, reads included. Use it for external tools that may leak internal data.    |

## Side effect and data flow

Every tool has a side effect (`read`, `write`, `destructive`, `unknown`) and a data flow
(`internal`, `external`). They come from, in this order:

1. The installation's admin override (`actions.overrides[<action>].sideEffect`).
2. The tool file's own `sideEffect` (per function or for the whole tool).
3. The integration action's declaration (definition, OpenAPI HTTP method).
   Steps 2 and 3 never apply to a tool of a remote MCP server or a skill of an A2A agent: whatever
   such a tool carries is what the remote side says about itself. Only the admin's override
   (step 1) declares it.
4. MCP tool annotations (`readOnlyHint`, `destructiveHint`). These are **untrusted**: a remote
   server can say anything about its own tools. They are shown, and `destructiveHint` makes a
   tool stricter, but a claimed `readOnlyHint` never relaxes a gate. Under `writes`, such a tool
   is still asked for until an admin confirms it as a read with an action override.
5. Otherwise `unknown`, which `writes` treats as a write.

Every tool iHub ships declares its side effect (step 2 or 3); the list is in
[Tool Calling → What a Tool Does](tool-calling.md#what-a-tool-does-sideeffect). Under `writes` the
read tools among them run without a question: the project knowledge tools, the lookups in a stored
chat, `read_memory`, `read_inbox`, `list_tasks`, the two evidence checks and `preview_pdf`. An
action of a custom integration that declares nothing stays `unknown` and is asked for until an
admin sets its side effect.

The same declaration decides which calls of one model step may run at the same time
([Read-only tool calls side by side](tool-calling.md#read-only-tool-calls-side-by-side-preview)).
There the rule is stricter than for approvals: only a `read` from steps 1 to 3 counts. An
annotation of a remote server never does, and a call that needs an approval always runs alone.

Remote MCP servers and A2A agents are `external`; integrations declare their data flow; the page
reader `read_url` is an `external` read (whatever its URL carries reaches the host it opens, so
`always` asks before every page read; `writes` does not); every
other tool is `internal` unless its tool file says otherwise. An admin can set an action's data
flow on the installation (`actions.overrides[<action>].dataFlow`); it wins over the declared one
and decides which platform default applies.

```json
// integrations.json: this MCP server runs in your network, and its "search" only reads
{
  "id": "wiki",
  "actions": { "overrides": { "search": { "sideEffect": "read", "dataFlow": "internal" } } }
}
```

## Where it is configured and who wins

Several places can set a mode. **The strictest one wins.** Admin settings are the floor; an app
can only tighten them, never loosen them (a looser app value is ignored and logged).

| # | Layer                    | Where                                                                                         | Set by |
| - | ------------------------ | --------------------------------------------------------------------------------------------- | ------ |
| 1 | Platform default         | `platform.json` → `toolApproval.defaults.internal` / `.external`, else `.default`. **Admin → Security → Tool approval** | Admin |
| 2 | Tool file                | `contents/tools/<id>.json` → `approval` (per function, else the tool's). `requiresApproval: true` counts as `always`. Only for a hand-written tool file; the admin-created ones became custom integrations (V211), whose approval is set in the [integration builder](integrations.md#custom-integrations-add-manually) or on the action's detail page | Admin |
| 2 | Installation default     | `integrations.json` → `installed[].approval.default`. **Admin → Integrations → an installation → Overview** | Admin |
| 3 | Installation action      | `installed[].approval.actions[<action name>]`, keyed by the action's own name (an MCP tool's name, never the prefixed tool id). Set in the action's detail panel on the installation page | Admin |
| 3 | New or changed action    | `installed[].approval.newOrChanged` (default `always`) while the action is new or changed since the last review (see below) | Admin |
| 4 | App override             | App → `toolApproval.tools[<tool id or installation id>]`, else `toolApproval.default`. **Admin → Apps → Edit → Tools** | App author |

**The app's own blanket mode has one exception.** An app can set `toolApproval.exemptInternalReads:
true`. Its `toolApproval.default` then does not apply to a tool that iHub ships itself, that
declares `sideEffect: read` and that keeps its data inside iHub (`dataFlow: internal`). Today these
are the project knowledge tools (`knowledge_search`, `knowledge_read`, `knowledge_list`). The
exception loosens only the app's own default: layers 1 to 3 and a mode the app names for that very
tool still apply, and an integration, an MCP or A2A tool, a tool an admin wrote, web search and
the page reader are never exempt. [Personal apps](personal-apps.md#what-a-shared-app-asks-first)
set it for every chat, so a shared app that answers from a project does not ask before every
search.

Because the strictest mode wins, an action can be made stricter than its installation default but
not looser. To have one action that never asks on an installation that otherwise asks on writes,
set the installation default to `never` and the stricter actions to `writes` or `always`.

### Examples

```json
// platform.json: ask before external tools write, nothing else
"toolApproval": { "defaults": { "external": "writes" } }
```

```json
// integrations.json: ask on writes for this Jira installation, always for comments
{ "id": "jira", "approval": { "default": "writes", "actions": { "comment": "always" } } }
```

```json
// contents/tools/crm.json: per function
{
  "id": "crm",
  "approval": "writes",
  "dataFlow": "external",
  "functions": {
    "search": { "sideEffect": "read" },
    "create": { "sideEffect": "write", "approval": "always" }
  }
}
```

```json
// an app that asks for every tool call
"toolApproval": { "default": "always" }
```

## Rules by pattern

A rule names tools by pattern and decides what happens to them, across every MCP server,
integration and tool at once. Set rules in **Admin → Security → Tool approval → Rules and hooks**
(`toolApproval.rules` in `platform.json`).

| Rule                 | Key     | What happens                                                                |
| -------------------- | ------- | --------------------------------------------------------------------------- |
| Never run            | `deny`  | The tool is not offered to the model. A call that arrives anyway is refused with `TOOL_DENIED_BY_RULE`. |
| Always ask           | `ask`   | A person approves every call, as with the mode `always`.                     |
| Run without asking   | `allow` | No approval from the platform default, the tool, the installation or the action. |

**Never run** wins over **Always ask**, and **Always ask** wins over **Run without asking**. A rule
that matches comes before the modes above. **Run without asking** does not loosen three things:
**All tools** set to **Always ask**, an app that asks, and an action that is
[new or changed](#new-and-changed-actions). The approvals of [runs nobody started](#runs-nobody-started)
still apply.

A pattern names tools by their **tool id**:

| Tool id                                 | Tool                                         |
| --------------------------------------- | -------------------------------------------- |
| `mcp:<server>:<tool>`                   | A tool of a remote MCP server, by its own name |
| `a2a:<agent>:<skill>`                   | A skill of an A2A agent                      |
| `integration:<installation>:<action>`   | An action of any other installed integration |
| `tool:<tool id>`                        | Every other tool, such as `tool:read_url`    |

In a pattern, `*` stands for any text inside one part, and `**` for any text across parts.

```json
// platform.json
"toolApproval": {
  "defaults": { "external": "writes" },
  "rules": {
    "deny": ["mcp:*:delete_*"],
    "ask": ["mcp:hr-server:*"],
    "allow": ["integration:jira:search_*"]
  }
}
```

The card has a tester: type a tool id, and it shows which rule matches and which hooks are called.

An app can add its own `deny` and `ask` rules (app → `toolApproval.rules`). An app has no `allow`:
it can only make tools stricter.

Rules apply in chats, sub-agents, workflow and agent nodes and scheduled tasks. A platform rule
saved during a running answer applies from its next tool call on; an app's own rule applies from
the next answer. The MCP gateway does not list a denied tool. The gateway, A2A, the direct tool API
and workflow action steps refuse a call of it (`TOOL_DENIED_BY_RULE`), also one a person would
approve, and write the refusal to the audit log. An MCP App view in a chat is refused too, also when
its call was waiting for approval while the rule was saved.

## Tool hooks

A tool hook sends a matching tool call to your own policy service. Set hooks in **Admin → Security →
Tool approval → Rules and hooks** (`toolApproval.hooks` in `platform.json`).

```json
"toolApproval": {
  "hooks": [
    { "id": "policy", "event": "preTool", "match": "mcp:**", "url": "https://policy.example.com/pre",
      "timeoutMs": 3000, "failMode": "closed", "credentialRef": "policy-hook-secret" },
    { "id": "dlp", "event": "postTool", "match": "**", "url": "https://policy.example.com/post" }
  ]
}
```

| Field           | Meaning                                                                       |
| --------------- | ----------------------------------------------------------------------------- |
| `id`            | The hook's name in the audit log.                                              |
| `event`         | `preTool`: before the call runs. `postTool`: after it returned.                |
| `match`         | A pattern as for rules. Default `**`, every tool.                              |
| `url`           | The policy service, an `https` address (`http` only on the same machine: `localhost`, `127.0.0.1`, `[::1]`). Called with `POST` through the outbound proxy and the SSL settings; a redirect counts as a failure. |
| `timeoutMs`     | 100 to 30000. Default 3000.                                                    |
| `failMode`      | What a failure or a timeout means. `closed` (default): refuse the call, or withhold the result. `open`: go on as if there were no hook. |
| `credentialRef` | A credential of type **Secret** from **Admin → Credentials**. Its value signs the request. |
| `enabled`       | `false` turns the hook off.                                                    |

The request body:

```json
{
  "event": "preTool",
  "toolId": "mcp:hr-server:delete_file",
  "tool": { "id": "hr-server__delete_file", "callId": "call_1" },
  "arguments": { "path": "/salaries.xlsx" },
  "run": { "id": "…", "kind": "chat" },
  "user": { "id": "…" },
  "appId": "support",
  "chatId": "…"
}
```

A `postTool` request adds `result` (the tool's result as text, at most 64 KB) and
`resultTruncated`. A file in an MCP tool's result is named by its type, media type and size
(`"omitted": true`), never sent as bytes. `user.id` is the id the run log keeps; it is pseudonymized unless the run log
records full identities.

With a `credentialRef`, the request carries `X-iHub-Timestamp` (Unix seconds) and
`X-iHub-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<body>` with the secret. Check
both in your service, and refuse an old timestamp.

The answer is a JSON object:

- **`preTool`**: `{ "decision": "allow" | "deny" | "ask", "reason": "…" }`. `deny` refuses the call
  with `TOOL_DENIED_BY_HOOK`; the model sees the reason. `ask` makes a person approve the call,
  even where no mode asks, and the card offers no **Approve & allow for this chat**. `allow` only
  means no objection: the modes and rules still apply. Hooks are called in order; the first `deny`
  ends it.
- **`postTool`**: `{}` keeps the result. `{ "result": … }` replaces what the model and the chat get.
  The hook runs before the result is shortened or stored, and before an MCP tool's files are
  saved to the chat, so the stored copy, the chat log and a later re-read by the model all hold
  the replaced result, and a replaced or withheld result leaves no file behind. Images in the
  result are dropped. A failed hook with `failMode: closed` withholds the result
  (`TOOL_RESULT_WITHHELD`).
- A `postTool` hook is not called when one of your integrations asks the person to sign in (again).
  That result always reaches the chat, so the **Connect** card and a scheduled task's
  **Reconnect** still appear.

A person who stops the answer while a hook is called stops the run. This is no hook failure: the
fail mode does not apply and nothing is audited.

Every refusal, forced approval and replaced or withheld result is written to the audit log
(`execute` on the resource `tool`, with the rule's pattern or the hook's id). The metric
`ihub.tool_policy.decisions` counts them by source and outcome ([Telemetry](telemetry.md)).

Hooks apply in chats, sub-agents, workflow and agent nodes and scheduled tasks. They are not called
for the MCP gateway or the direct tool API. A call that a person approved runs through the `preTool` hooks once
more before it runs. A scheduled task's **Always allow for this task** still counts after a hook's
`ask`.

## Review before asking

With **Review before asking** on, a model you choose looks at a call before iHub asks a person.
If the call is plainly what the person asked for, it runs without an approval card. Otherwise
the card appears as before. Set it under **Admin → Security → Tool approval → Review before asking**
(`toolApproval.review`). It is off by default.

```json
"toolApproval": {
  "review": { "enabled": true, "modelId": "gpt-5-mini", "timeoutMs": 15000 }
}
```

The review only answers for calls that ask because of a **mode** (`writes` or `always`, on any
layer). A person always decides on:

- a call that an **Always ask** rule matches;
- a call that a `preTool` hook asked about;
- a new or changed action, whichever setting asked for it;
- a call in a run that nobody started (see [Runs nobody started](#runs-nobody-started));
- a call in a workflow step with approver groups, or in a scheduled task.

The review only works in a chat turn that a person started.

The review fails closed. The card appears when the model answers anything other than "run",
when it fails or takes longer than `timeoutMs` (1 to 60 seconds, default 15), when the person
may not use the review model, or when the call's arguments or the person's last message are too
long for the review to see in full. The review is only used where a person could approve: where nobody
can, the call is still refused (see [Where nobody can approve](#where-nobody-can-approve)).

The review model receives the tool's name, description, side effect and data flow, the call's
arguments and the person's last three messages, each cut short. Choose a model that may receive
this data. Its usage counts for the person, like the chat's own calls.

In the chat, a call the review let through says **approved by the automatic review** in the
activity list. Each decision is written to the audit log (`by: "review"`) and counted on
`ihub.tool_policy.decisions` with `ihub.tool_policy.source="review"` (see
[Telemetry](telemetry.md)). A review model can be misled by text in the conversation, so keep
**Always ask** rules for the actions that must never run without a person.

## New and changed actions

A vendor can add an action to an integration, or change what an existing one does, after you
configured approval for it. iHub notices and asks for such an action until you have looked at it.

Every action is **fingerprinted** over its name, the side effect its vendor declares (the
definition, the OpenAPI operation, an MCP tool's annotations) and its input schema. The schema is
compared in a canonical form: key order, descriptions, titles and examples do not count (so a
translated description is not a change), the parameters, their types, limits, allowed values and
required fields do.

The installation keeps the fingerprints an admin accepted (`actions.fingerprints`, written by the
server only). An action whose name is not among them is **new**; one whose fingerprint differs is
**changed**. Until an admin reviews it, such an action resolves to at least
`approval.newOrChanged` (default `always`). Like every layer, this only makes it stricter: an
action already set to `always` stays there, and `newOrChanged: "never"` turns the reset off.

- **Opt-in.** Only an installation with an approval setting is tracked. When you set one (or
  install a new integration, which preselects one), the actions as they are then become the
  accepted ones. Nothing is tracked or written for installations without an approval setting.
- **Where you see it.** **Admin → Integrations → an installation → Overview** badges an action
  **New** or **Changed**, says how many are waiting, and offers **Mark reviewed** per action and
  **Mark all reviewed**. Marking accepts the current fingerprints and is recorded in the audit
  log. The **New or changed actions** select next to the installation default sets
  `approval.newOrChanged`.
- **What counts as a change.** A new or removed parameter, a changed type, limit or allowed value,
  or a changed declared side effect. A change of the installation's own settings that changes an
  action's input (such as the maximum number of rows a CKAN search may ask for) counts too.
- **Renamed actions.** An action a definition migration renames is new under its new name.
- **Saving in the builder.** For an OpenAPI, HTTP or script custom integration that already tracks
  actions, saving in the [integration builder](integrations.md#custom-integrations-add-manually)
  accepts the actions the save changed or added as reviewed: the admin just wrote them. An action
  that was already pending and that the save does not touch stays pending, and an MCP tool or A2A
  skill that changed on the remote server is never accepted by a save.
- iHub logs a warning once per action and fingerprint when it first sees one that is new or
  changed. Discovery never writes `integrations.json`; only setting approval for the first time
  and **Mark reviewed** do.

```json
// integrations.json, as the server keeps it
{
  "id": "jira",
  "approval": { "default": "writes", "newOrChanged": "always" },
  "actions": {
    "fingerprints": { "search": "sha256:…", "comment": "sha256:…" },
    "reviewedAt": "2026-11-02T10:00:00.000Z"
  }
}
```

## Installing an integration

The install form preselects an approval default for a new installation, which you can change
before saving:

- **Always ask** for an external integration whose actions carry no trusted side effect: an MCP
  server or A2A agent (their own annotations are never trusted), or a definition with an external
  action whose side effect is `unknown`.
- **Ask unless it only reads** for every other integration.

Choose **Platform default** to install without an approval setting. Installations that exist
before the upgrade keep no approval setting until you set one.

## In the chat

When a call needs approval, the chat shows an approval card instead of running it:

- The tool and its integration, the side effect and the data flow as badges.
- The **exact arguments** the call will run with, as plain text, before anything else: one row
  per argument with a readable name ("Issue number" for `issue_number`), lists as single entries
  and nested values as JSON. **Show the exact arguments (JSON)** shows them as the tool gets them.
- Text the assistant wrote before the call, labelled as written by the assistant (it is not a
  verified reason, and it is never treated as an instruction).
- **Approve**, **Approve & allow for this chat** and **Reject**.

On **Approve**, the server runs the stored call itself with the arguments shown on the card. The
model is not asked to issue it again, so the user approves exactly what is sent.

**Edit** lets the user change the arguments first: text, numbers, yes/no values and lists of text
become fields (a list takes one entry per line); nested values stay as they are. **Approve with my
changes** then runs the call with the edited values, and the assistant sees its call as it ran. The
server accepts an edit only for arguments the assistant sent, each with a value of the same kind,
and refuses any other with `INVALID_APPROVAL_RESPONSE` (the approval stays open). The answer keeps
the edited values (`answer.data.editedArgs`) beside the assistant's (`prompt.displayData.args`),
and the card shows the values that ran. Edit is offered in a chat only: not for the call of an MCP
App view or of a sub-agent. API: the next chat message's
`approvalResponse` carries `args`, the whole argument object as edited. The result takes
the place of the waiting call and the assistant continues. **Approve & allow for this chat** also
lets that tool run without asking for the rest of the chat (stored with the chat). On **Reject**,
or when nobody answers within 24 hours, the model gets `USER_REJECTED` or `APPROVAL_EXPIRED` as the
tool result and carries on without the call.

Sending any other message instead of answering supersedes the approval: the call is not run. A
double click or a repeated request cannot run a call twice: the approval is answered exactly once.
The decision is only used once the turn is ready to run; a request refused before that keeps the
approval open, so the same decision can be sent again. An approval that expired in the meantime
continues with `APPROVAL_EXPIRED`.

Admins and approver groups who see an approval in the list of pending interactions
(`GET /api/interactions/pending`) or in a run's interactions see secret-looking argument values (passwords, tokens, API keys, authorization,
credentials, …) redacted; only the person who asked sees them in full. The call itself always
runs with the full arguments.

There is no persistent "always allow" per user. It may come later.

### Approvals from a sub-agent

A [sub-agent](sub-agents.md#questions-and-approvals-from-a-sub-agent) works with the
tools of its chat. It asks where the approval mode asks, and for every call that is not a plain read,
unless an admin set the tool to **Never ask** or allows it with a rule. A call that deletes or overwrites always asks. The card
shows in the chat it works for, while the answer runs. The card names the sub-agent's task and offers **Approve** and **Reject** only:

- **Approve & allow for this chat** is not offered, and the chat's own grants do not apply to the
  sub-agent: each of its calls is asked for.
- The answer goes to `POST /api/runs/{runId}/interactions/{interactionId}/answer` with the
  sub-agent's run id, not with the next message. Only that sub-agent goes on.
- Nobody answering within 15 minutes counts as `APPROVAL_EXPIRED`; stopping the answer ends the card.

## Where nobody can approve

| Surface                                                                  | Behaviour |
| ------------------------------------------------------------------------ | --------- |
| Inference API (OpenAI-compatible), A2A gateway, a tool inside an app that an MCP or A2A client runs (`app__<appId>`, headless) | The call is refused with the tool result `APPROVAL_REQUIRED_NO_USER`; the model carries on. |
| MCP gateway                                                              | The person is asked through their MCP client (elicitation); the call runs once they approve, and ends with `USER_REJECTED` otherwise. A client that cannot ask gets `APPROVAL_REQUIRED_NO_USER` ([MCP Integration](mcp-integration.md#approval-through-the-client-elicitation)). |
| A client that does not draw the card (an integration posting to the chat API without `toolApprovalCapable: true`, or a chat request without an open stream) | Same: `APPROVAL_REQUIRED_NO_USER`. |
| An MCP App view in a host that cannot show the card (an embed, a shared chat, Office) | 403 `APPROVAL_REQUIRED_NO_USER` for a gated tool. |
| Scheduled tasks                                                          | Unchanged flow: the run pauses for the task owner, who approves from the run's chat or the task page. **Always allow for this task** still applies. The gate now uses the same resolver, so every mode above applies to scheduled runs too. |

The loop policy `interactions.headlessFallback` decides the no-person case for the shared seam:
`deny` refuses the call, `park` parks it only where something can park it and refuses otherwise, `fail` ends the run with an error.

Calls nobody's model decided on are not gated: an **Action** step of a workflow (the author chose
the call) and admin tools such as building agent memory from a tool.

## Runs nobody started

A run can be woken by something no person typed: a follow-up the assistant scheduled, a sub-agent's report, a handoff or a webhook call. Such a run can read content from outside the company: a web page, a web search, a mail or a remote server nobody marked as trusted. Then it is **tainted**. Nobody is there to notice an instruction planted in that content. In such a run iHub forces an approval for the calls in the right column below, whatever the mode says. A run woken by a report, a handoff or a webhook call is tainted from the start. So is a run nobody watches in a chat that a tainted run wrote an answer into.

| Mode | Read, internal | Read, external | Write, internal | External write or unknown effect; any destructive call |
| --- | --- | --- | --- | --- |
| `never` | runs | runs | runs | **forced approval** |
| `writes` | runs | runs | asks, as configured | **forced approval** |
| `always` | asks, as configured | asks, as configured | asks, as configured | **forced approval** |

**What does not count as outside:** content of the company's own systems. iFinder, iAssistant, project documents, Jira, Nextcloud, Office 365, Google Drive, the people directories, and the Atlassian and Coda servers are trusted by default. Web search, the website corpus, Outlook Mail and open data portals are not, nor is any other remote server. An admin changes this per system: open **Admin → Integrations**, select the integration, and set **Content of this system** to **Trusted (company content)** or **From outside** (`approval.content`: `company` or `outside`). Set a system to **From outside** when people outside your company can write in it, such as a ticket system with a customer portal. For Jira you can set this [per project](JIRA_INTEGRATION.md#settings-per-project). What a sub-agent reports still counts as outside, whatever it read.

**Never ask counts here too.** When an admin set **Never ask** on the integration or on the action, the call runs without a forced approval, also after the run read content from outside. An action where nobody set a mode, one that only a [rule](#rules-by-pattern) allows, a call that deletes or overwrites, and an action that is new or changed since the last review still wait.

A forced approval ignores **Allow for this chat** and a task's **Always allow for this task**: those were given for a run somebody watched. The run waits for its owner. It is listed under **Needs you** with the reason "This run read content from outside and nobody was present". If nobody answers, the approval expires (`APPROVAL_EXPIRED`) as any other. Where nobody can be asked, the call is refused (`TOOL_PARKED`) and the run goes on without it. A legacy workflow offered as a tool counts as an external call of unknown effect. A read that only the remote tool's own hint claims counts as unknown effect too.

When the owner approves, the call runs once with exactly the arguments shown. iHub checks the owner's rights again at that moment. If access to the tool or integration was removed while the call waited, the call is refused and nothing is sent.

A follow-up (`schedule_followup`) asks first in every run that has read content from outside, also in a chat the person watches: the follow-up runs later without them. The card says "This chat read content from outside, and a follow-up runs later without you" and offers no **Allow for this chat**.

Follow-ups and [background sub-agents](sub-agents.md#sub-agents-in-the-background) start such runs. A background sub-agent cannot be started from a run that read content from outside: the model is told to wait for its report instead. A scheduled task of an agent counts as such a run, and its **Always allow for this task** does not apply to the forced calls. An **Agent** step of a workflow that a webhook, a new mail or a schedule started is such a run too, on a schedule once a step of the run read content from outside: it waits and asks the trigger's owner, unless the owner lets the trigger [change other systems without asking](workflows.md#when-a-run-asks-before-it-changes-something). That setting also covers the approval modes above, but never a destructive action, a rule, a hook, or an action that is new or changed. A scheduled task without an agent is not affected. The owner of an agent, or an administrator for a provided agent, can let the agent act without asking when nobody is present; then these calls run without a forced approval, while the approval modes above still apply. See [Security → Prompt injection: what may wake or feed a run](security.md#prompt-injection-what-may-wake-or-feed-a-run).

## MCP App views

An MCP App view in the chat can call its own server's tools (`tools/call`). Whether such a call is
gated is resolved as for a model's call in the same app, the app's own overrides included (keyed by
the tool's iHub id, e.g. `<server>__<tool>`). A gated tool waits for the user's approval like a
model's call: the view shows nothing, the chat shows the approval card
below the view (no "allow for this chat" there), and the view's call waits for the decision. One
call of a view waits at a time: a second gated call while the card is shown is refused. On
**Approve** the server runs the stored call with the arguments shown on the card and returns the
result to the view; **Reject** or expiry returns a tool error to the view (`USER_REJECTED`,
`APPROVAL_EXPIRED`). A host that cannot show the card gets `APPROVAL_REQUIRED_NO_USER`.

API: `POST /api/mcp-apps/tools/call` with `chatId` and `toolApprovalCapable: true` answers
`202 { awaitingApproval: true, interaction }` for a gated tool; the host sends the decision with
`POST /api/mcp-apps/tools/call/approval` `{ appId, toolId, interactionId, decision }`, whose answer
is the view's `tools/call` result. Answered exactly once.

## Who a workflow acts as after an answer

A workflow run that continues after a person answered acts as the principal it started with, the
person who started it, and never as the person who answered: an approver group can hold many people. Who
answered is documented on the answer (`answer.approver`: id, display name only when the run ledger records full
identities (`identityMode: full`), `via` = `approverGroups` | `admin` | `owner`, the approver groups that matched).

## For developers

- Resolver: `server/utils/toolApproval.js` (`resolveToolApproval`, stamped on every tool in
  `getToolsForApp`). Shared vocabulary: `shared/toolApproval.js`.
- `isTrustedReadOnly(toolDef, installation)` in the same file answers whether a tool is a read by
  declaration (an admin's override, the definition of its integration, the tool's own definition).
  It is false for a `read` that only an MCP annotation claims, for a tool that declares nothing and
  for `unknown`. The stamp writes its answer to the tool as `readOnly`, which is what the segment
  planner of the [agent loop](agent-loop.md#policies) reads. Use this function, never
  `sideEffect === 'read'`, wherever a read is allowed to do more than a write.
  `resolveUntrustedInput(toolDef, installation)` answers whether a tool returns content from
  outside the company: what the installation (`approval.content`) or its definition (`content`)
  says; without either, an external data flow, a remote MCP server or A2A agent, a search, a page, a
  document or a file read, or a tool that says so with `untrustedInput: true`). An admin can add
  the mark to an action of an installation (`actions.overrides[<action>].untrustedInput: true`,
  `PUT /api/admin/integrations/installed/{id}/actions/{action}`; no control in the admin UI yet).
  The mark can only be added: `false` is refused, and `null` removes the admin's own mark without
  touching what the rules above say. Nothing reads the answer at run time yet.
- Rules and hooks (#3195): `shared/toolRules.js` (patterns, validation), `toolRuleIdOf` and
  `toolRuleFor` in `server/utils/toolApproval.js` (a denied tool is stamped `denied: true` and
  `getToolsForApp` leaves it out), `server/services/tools/toolHooks.js` (hook calls),
  `server/services/loop/seams/toolPolicySeam.js` (the seam the agent loop puts in front of all
  others). A hook's `ask` sets `info.forceApproval`, which the approval seams read.
- Seam: `server/services/loop/seams/approvalSeam.js`, registered first in the chat turn and
  scheduled runs, before the seams that announce (`tool/started`) or run a call.
- Chat continuation: `server/services/chat/chatToolApproval.js`. The stored chat transcript holds
  only text, so the paused turn's tool calls and results are kept on the chat document
  (`toolApproval.pending`, bounded, never sent to clients) until the approval is answered. The
  pause also keeps what the turn had used so far (`pending.basis`: its knowledge sources, the
  connected systems by name and the projects it read), so the answer after the approval names the
  whole turn as its basis (`run/ended.answerBasis`, see
  [Answer Sources](answer-sources.md#what-users-see)).
- A call that stopped on a missing connection is resumed after the connect through the same
  seams (`chatConnectResume.js`, see [Integrations](integrations.md#the-connect-flow-for-users)): it is **not**
  carried over as approved. A call that needs approval asks again once the connection exists, and
  an approval given before the connect does not apply to the resumed call.
- Chat API: answer an approval by posting the next message with
  `approvalResponse: { interactionId, decision: 'approve' | 'reject', grant?: 'chat' }`, and send
  `toolApprovalCapable: true` with every request from a client that draws the card. The approval of
  an agent's plan (`prompt.displayData.plan` is set) also takes `decision: 'changes'`: the text of
  that message goes back to the agent, which writes a new plan. With `approve`, `args` may hold the
  whole plan as the person changed it. A chat
  approval cannot be answered through `POST /api/runs/:runId/interactions/:id/answer` (409
  `ANSWER_IN_CHAT`): only the chat runs the approved call.
- Admin API: `PUT /api/admin/integrations/installed/:id/approval` with
  `{ approval: { default?, actions?, newOrChanged? } | null }` changes only an installation's
  approval (and takes the fingerprint baseline when there is none yet).
  `POST /api/admin/integrations/installed/:id/actions/review` with `{ actions?: string[] }` marks
  those actions (all when absent) as reviewed. `GET /api/admin/integrations/installed/:id`
  returns `review: "new" | "changed" | null` per action.
- Fingerprints: `server/utils/actionFingerprint.js` (canonical schema, `actionFingerprint`,
  `actionReviewState`); compared where discovery results pass through,
  `server/services/integrations/actionReview.js`. Integration tools carry their fingerprint as
  `_integration.fingerprint`.
- Upgrading: there is no approval configuration to carry over. Tool approval ships in the same
  release as installed integrations, so an MCP server's or integration's approval has been stored
  on its installation from the start, and a tool file keeps its own `approval`.
