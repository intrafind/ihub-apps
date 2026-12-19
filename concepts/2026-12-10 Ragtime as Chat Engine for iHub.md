# Ragtime as the Chat Engine for iHub

Status: proposal · 2026-12-10, revised 2026-12-13 · nothing implemented
Decided 2026-12-13: an iHub app is not a Ragtime profile, and iHub sends the full turn spec with
the first message and with every later one; Ragtime calls iHub's tools over MCP.
Companion concept (Ragtime side): `intrafind/ifinder`,
`ifinder/rag/ragtime/service/docs/concepts/ihub-chat-engine/01_a_RagtimeAsChatEngineForIHub.md`

## Summary

We propose that Ragtime, the conversation service of iFinder that powers iAssistant, runs iHub's
chat turns and stores iHub's conversations. iHub keeps everything that makes an app an app: the
configuration, the prompt templates, skills, integrations, user OAuth tokens and the UI.

The split works like this:

- **Ragtime runs the turn.** It calls the model, decides when the turn is done, runs its own
  capabilities (retrieval, conversational search, document skills) and stores the conversation,
  including every tool call.
- **iHub hosts the tools.** When the model calls a tool that iHub owns (Jira, an MCP server, web
  search, `create_pdf`, a workflow), Ragtime calls iHub back through a **tool host** endpoint. iHub
  runs the tool with its existing code and returns the result. User credentials never leave iHub.
- **Skills need no engine support.** An iHub skill is a catalog entry in the system prompt plus the
  tools `activate_skill`, `read_skill_resource` and `find_skill`. iHub renders the catalog into the
  prompt and offers the three tools through the tool host, so every `SKILL.md` skill works as it
  does today.

Most of the work is in Ragtime. Today Ragtime has no native tool calling, no configurable system
prompt and no tool items in its message model. The companion concept lists that work. This
document covers the overall design, the iHub side, and the tool host protocol, which iHub owns.

Several decisions are open and change the scope a lot, above all whether iHub must still run
without iFinder (see [Decisions needed](#decisions-needed)).

## Why

iHub and iAssistant are two chat products of the same company with two chat engines, two
conversation stores and two ways to configure an assistant. Customers who run both see two
transcripts of the same chat: iHub's iAssistant app stores the answer in iHub's chat store, and
Ragtime stores the same conversation in OpenSearch (`ConversationStateManager` only maps one to the
other).

Each engine has strengths the other lacks:

- **iHub** has a general agent loop (`server/services/loop/AgentLoop.js`) with native tool calling
  for every provider, `SKILL.md` skills, integrations with per-user OAuth, an MCP client, tool
  approval, questions to the user, steering, compaction, and an evidence record per answer.
- **Ragtime** has the retrieval pipeline, iFinder document permissions, long-running tasks with
  delivery and notifications, artifacts, guardrails, provenance marking for the EU AI Act, and
  conversation storage that scales with OpenSearch.

The goal is one engine and one store, without losing iHub's flexibility to build apps from
configuration.

## Today

### iHub

A chat turn enters at `POST /api/apps/:appId/chat/:chatId` (`server/routes/chat/sessionRoutes.js`).
`chatTurnStart.prepareTurn()` checks the request and assembles the history from the stored
transcript. `ChatService.runTurn()` builds the request through `RequestBuilder`: it renders the
system prompt with variables, adds the skill catalog and active skills, and collects the app's
tools from its integrations, workflows, projects and skills (`server/services/tools/appTools.js`).
`AgentLoop.run()` then calls the model through `LLMClient`, runs tool calls through `runTool()`, and
streams SSE v2 frames. `chatMaterializer` stores the answer, and `evidenceRecord.js` writes the
evidence record from the run journal.

### iHub's use of Ragtime

Ragtime is a model adapter today (`server/adapters/iassistant-conversation.js`, model file
`server/defaults/models/iassistant-conversation.json` with `supportsTools: "none"`):

- iHub sends only the last user message. Ragtime keeps the history itself, linked by `parent_id`.
- The app's system prompt, skills and tools do not reach Ragtime. Only a `system_prompt_preamble`,
  `extra_context` and a search profile do.
- Ragtime's SSE events (`ANSWER`, `REFERENCES`, `IFINDER_SEARCH_*`, `TASK_CREATED`, …) are turned
  into iHub chunks and sources.
- iHub signs a per-user token for every call (`iFinderTokenProvider`), so iFinder document
  permissions apply.

A second path, the `iassistant__ask` tool (`server/services/integrations/iAssistantAsk.js`), lets
another model run one Ragtime turn as a tool.

### Ragtime

The companion concept describes Ragtime in detail. The facts that shape this design:

- A turn runs a **workflow**, a Java state machine chosen by a **conversation profile**. The two
  workflows are `standard-workflow` and `skill-loop-workflow`.
- `skill-loop-workflow` already loops: an LLM decides between `RESPOND`, `RAG` and
  `CONVERSATIONAL_SEARCH`, a skill runs, the LLM decides again. The decision is a structured JSON
  answer, not a native tool call.
- Skills are Java classes. No skill, prompt or tool can be added by configuration.
- `core/llm-client` has no `tools` field, and its `Role` enum has only `USER` and `ASSISTANT`.
- The model gateway supports OpenAI, Azure OpenAI, Mistral and vLLM.
- Conversations, tasks and artifacts are stored in OpenSearch. A message is `USER`, `ASSISTANT` or
  `ERROR`, with text content.

## Proposal

### Who does what

| Concern | Owner | Notes |
|---|---|---|
| App configuration, admin UI, app access | iHub | Unchanged |
| Prompt templating, variables, user context | iHub | iHub renders the system prompt per turn |
| Skill catalog, skill access, skill files | iHub | Unchanged; offered as tools |
| Integrations, MCP connections, OAuth tokens | iHub | Unchanged; run behind the tool host, including MCP servers where each user signs in |
| Tool approval policy | iHub | Sent to Ragtime as a flag per tool |
| The model loop, budgets, stopping, guardrails | Ragtime | New native tool-calling workflow |
| Retrieval, conversational search, document skills | Ragtime | Offered to the model as native tools |
| Conversation and message storage | Ragtime | Including tool calls and results |
| Long-running tasks, artifacts, notifications | Ragtime | Unchanged |
| Chat list metadata (app, variables, sharing) | iHub | A thin index that points to the Ragtime conversation |
| SSE to the browser, tool labels | iHub | Translates Ragtime events into SSE v2 |

### A turn, step by step

1. The user sends a message to iHub, on the same route as today.
2. iHub resolves the app as it does today: model, rendered system prompt, skill catalog, active
   skills, and the tool list the app allows for this user.
3. iHub creates a **tool grant**: a short-lived token, signed by iHub, that names the user, the app,
   the chat and the tool ids this turn may call. Details are under [Tool grant](#tool-grant).
4. iHub sends the message to Ragtime (`POST …/conversations/{id}/messages`) with a **turn spec**: the
   rendered system prompt, the model and its parameters, and the tool definitions. Each tool is
   marked as **native** (Ragtime runs it) or **remote** (Ragtime calls an MCP server). A remote
   tool names its MCP server by an id that Ragtime knows from its configuration, so a request
   cannot point Ragtime at an arbitrary URL. The grant travels with the turn spec. Details are
   under [Turn spec](#turn-spec).
5. Ragtime runs the tool-loop workflow. It calls the model with all tool definitions. For a native
   tool call it runs its own skill. For a remote tool call it sends the call to iHub's tool host,
   with the grant.
6. iHub's tool host checks the grant and calls `runTool()`, the same function the agent loop uses
   today. It returns the result, or a structured error such as `INTEGRATION_AUTH_REQUIRED`.
7. Ragtime streams events to iHub: answer deltas, tool started and finished, references, questions
   to the user. iHub translates them into SSE v2 frames for the browser.
8. Ragtime stores the user message, the tool calls with arguments and results, and the answer. iHub
   updates its chat index (title, last activity, run state).

Ragtime decides the order of steps and stores the outcome. iHub decides what the model is told,
which tools exist and how they run.

### Turn spec

We decided that an iHub app is **not** a Ragtime conversation profile. iHub syncs no app into
Ragtime. Instead it sends the complete turn spec when it creates the conversation and again with
every message. The turn spec holds:

- the rendered system prompt, including the skill catalog and the active skills;
- the model and its parameters;
- the tool definitions, each native or remote;
- structured output settings, where the app has an `outputSchema`;
- the tool grant.

The reasons:

- iHub renders the prompt per turn anyway, with user data, the date and variables.
- An admin's change to an app takes effect on the next message, with no sync step and no state in
  Ragtime that can drift from iHub's configuration.
- The tool list depends on the user: their groups, their integration connections and the scope
  they picked. A shared profile could not hold it.
- Ragtime stays free of iHub's app model. A profile keeps its meaning in Ragtime: it selects the
  workflow and Ragtime's own defaults, such as the retrieval index. iHub uses one predefined
  profile for the tool-loop workflow and puts everything app-specific into the turn spec.

The cost is a larger request per message. A system prompt with a skill catalog and a few dozen tool
definitions is probably 10 to 40 KB. Compared with the model call this is small.

Ragtime stores the turn spec it received with the user message, or at least a content hash of it.
Without that, nobody could later tell which prompt and tools produced an answer. How much it
stores is part of the audit decision under [Decisions needed](#decisions-needed).

### Tool host

The tool host is the one endpoint through which Ragtime runs iHub tools. iHub owns its definition.

We decided on **MCP over streamable HTTP**. MCP (Model Context Protocol) is the open protocol for
offering tools to a model host: the client lists tools and calls them with JSON arguments. The
reasons:

- Ragtime gets one generic MCP client instead of an iHub-specific callback. The same client can call
  other MCP servers directly, without iHub in between, as long as they need no per-user sign-in
  (see [MCP servers: through iHub or direct](#mcp-servers-through-ihub-or-direct)). An operator
  registers such a server in Ragtime's configuration, and a turn spec offers its tools as remote
  tools.
- iHub already runs an inbound MCP server (`server/services/mcp/McpServerService.js`) for the MCP
  gateway, so most of the server side exists.
- MCP has a standard error result and progress notifications, which map to iHub's `tool/progress`.

Behaviour of the tool host:

- It accepts only tools named in the grant. A call to another tool is refused.
- It calls `runTool()` with the same trusted context that `ChatService.runTurn()` passes today, and
  it builds that context from iHub's own state, never from the call. The grant names the user, the
  app, the chat and the run. From these the tool host loads:
  - the app configuration and the user;
  - the integration scopes the user picked for the chat (`integrationScopes`). Without them a scoped
    integration would search without its filter, for example a catalog search without the chosen
    publisher;
  - one skill log for the whole turn (`turnSkills`), kept per run id and created at the start of the
    turn, even before any skill is loaded. Tools such as `create_dashboard` refuse to run until
    their skill is loaded, and they skip that check when the log is missing. A missing log would
    therefore bypass the check.

  Integration OAuth, the connector registry, chat files, chat sources and system-skill tools then
  work as today.
- It enforces the app's tool approval policy itself. Today the approval check is a seam of the agent
  loop (`server/services/loop/seams/approvalSeam.js`) and runs before `runTool()`, so calling
  `runTool()` alone would skip it. Until Ragtime can pause a turn for approval, the tool host
  refuses every call that needs approval with a structured error, and Ragtime tells the model the
  tool is not available. An alternative for the pilot is to hold the call open, see
  [Holding a call open](#holding-a-call-open).
- When a user connection is missing, it returns `INTEGRATION_AUTH_REQUIRED` with the connect URL.
  Ragtime passes this to iHub as an event, and iHub shows the Connect card as today. Today iHub then
  runs the stopped call again after the user signs in, and the chat continues as a new answer
  (`docs/integrations.md`). With Ragtime the turn must continue in Ragtime instead. Ragtime treats
  the error like an approval: it pauses the turn with an interaction of kind `connect`. After the
  sign-in iHub answers the interaction, and Ragtime calls the tool again through the tool host.
  Until Ragtime can pause, the model sees the error, and the user asks again after connecting.
- It limits the result size. Today `AgentLoop` stores a result above
  `policies.context.spillThresholdBytes` in the run's spill store and keeps a 16 KB preview in the
  transcript. The tool host needs the same limit, because Ragtime would otherwise send the whole
  result to the model.
- It writes the call into the run journal, so iHub's evidence record and the activity panel keep
  working during the migration.

#### Holding a call open

While Ragtime waits for a tool host call, iHub still holds the stream to the user's browser. The
tool host can therefore keep a call open and ask the user through iHub: an approval card, or a
question that an MCP server asks during the call (elicitation, `docs/mcp-integration.md`). It runs
the tool once the user answers. MCP progress notifications keep Ragtime's timeout from expiring.

This is quicker to build than a pause in Ragtime, and it covers questions from MCP servers without
any Ragtime support. But a call held open for minutes is fragile: if the user leaves, or either
service restarts, the call fails. The target therefore stays a pause in Ragtime. Holding a call
open could serve the pilot. See decision 8.

A missing user connection is never held open. Signing in takes the browser away from the chat to
the vendor's page (`client/src/features/integrations/connect/integrationInfo.js`), so the stream
that would carry the answer is gone, and the Connect resume in the client waits until no answer is
running (`useConnectResume.js`). The tool host therefore returns `INTEGRATION_AUTH_REQUIRED` at once,
and Connect continues the turn through the pause described under [Tool host](#tool-host).

### MCP servers: through iHub or direct

iHub is already an MCP client for outbound MCP servers, including servers where each user signs in
(`auth.type: "oauthUser"`, see `docs/mcp-integration.md`). For such a server iHub:

- runs the sign-in for each user and keeps an encrypted token per user and server, which it renews
  when it expires (`server/services/mcp/mcpUserTokens.js`, `McpUserOAuthProvider.js`);
- calls every tool over the user's own connection (`McpClientManager`), never over another user's;
- keeps one tool list per server, shared by all users, so it knows the tools before a given user
  has signed in. The list starts empty for a new server: the first successful tool listing of any
  user's connection fills it, and an admin's listing replaces it
  (`server/services/mcp/mcpToolCatalogStore.js`). Until someone has signed in once, iHub cannot
  offer the server's tools in a turn spec; for the pilot an admin signs in once after configuring
  the server;
- returns `INTEGRATION_AUTH_REQUIRED` when the user has no connection, lets admins see and
  disconnect connections, and deletes the tokens with the user's data;
- applies the approval policy, SSRF protection (`safeFetch`), the SSL whitelist, questions from the
  server and MCP Apps views.

Ragtime uses all of this by calling such a server through the tool host, not directly. The rule:
**whoever holds the user's credential calls the server.**

| MCP server | Who calls it |
|---|---|
| Each user signs in (`oauthUser`) | iHub, through the tool host |
| iHub's own tools and integrations | iHub, through the tool host |
| Shared technical account, or accepts the user's iFinder token | Ragtime, directly |

The approval policy also applies to the tools Ragtime calls directly, but no tool host sits in
between to enforce it. Until Ragtime can pause a turn, iHub leaves a directly called tool that needs
approval out of the turn spec, and Ragtime refuses a call to any tool flagged `requiresApproval`.
Once Ragtime can pause, it asks for the approval through iHub before the call.

In the turn spec, the tools of a per-user server are remote tools of iHub's tool host. The tool host
runs them through `runTool()` like any other iHub tool, so the user's token never leaves iHub.

Calling these servers directly would need the user's token in Ragtime. There are two ways, and we
reject both:

- iHub sends the token with the turn spec. A bearer token then leaves the encrypted store and can
  reach Ragtime's stored messages or logs. The refresh token stays in iHub, so a long turn can
  outlive the access token.
- Ragtime runs its own sign-in. Every user signs in twice, and Ragtime needs a consent screen, a
  second token store, and its own revoke and deletion handling.

The MCP gateway leaves outbound MCP servers out on purpose: iHub is their client, not a proxy that
hands their credentials to inbound callers. The tool host does not contradict this. It accepts
only grants that iHub signed for a turn of its own chat, it runs the call as iHub, and no credential
leaves iHub. The gateway keeps its rule for every other MCP client.

This also narrows the open question of how Ragtime authenticates to other MCP servers. Only servers
without a per-user sign-in remain, and for these a technical account or a token exchange of the
user's iFinder token is enough.

The cost is one more hop: a call to such a server goes from Ragtime to iHub and from there to the
server.

### Tool grant

Ragtime must call iHub on behalf of the user, but iHub must not trust a user id that Ragtime sends.
The grant solves both problems:

- iHub signs it with its own OIDC key pair (`useOidcKeyPair`), which iHub already publishes in
  `/.well-known/jwks.json`.
- Claims: `sub` (the user), `app`, `chat`, `run`, the allowed tool ids, and an expiry a little longer
  than the turn budget.
- Ragtime treats the grant as opaque and sends it back unchanged.
- A long-running Ragtime task that needs remote tools after the turn has ended needs a grant that
  lives longer, or a way to renew it. This is an open point.

### Skills

Skills stay entirely in iHub:

- The catalog of skill names and descriptions goes into the rendered system prompt, as today
  (`buildSkillCatalog`).
- `activate_skill`, `read_skill_resource` and `find_skill` are remote tools.
- Active skills are kept per chat by iHub and rendered into the system prompt as `<active_skill>`
  blocks on every turn.
- System skills that bring built-in tools (`create_pdf` and others) bring them as remote tools.

Ragtime sees only a longer system prompt and more tools. It needs no skill loader. Ragtime's own
Java skills (RAG, conversational search, document skills) appear in the same tool list as native
tools, so the model chooses between an iFinder search and a Jira lookup in one decision.

### Provider reasoning state

Several providers return an opaque piece of reasoning state with a tool call and refuse the next
request if the caller does not send it back. The caller cannot read or rebuild this state; it can
only store it and return it unchanged. Whoever runs the loop must therefore keep it. With this
proposal that is Ragtime.

| Provider | What it returns | What happens without it |
|---|---|---|
| Google Gemini 2.5 and 3 (thinking) | A `thoughtSignature` on the first `functionCall` part of a response. On Google's OpenAI-compatible endpoint it sits in each tool call as `extra_content.google.thought_signature` | Gemini 3 rejects the request with `400 … missing a thought_signature`. It checks every function call of the current turn, counted from the last user message with text |
| Anthropic Claude (extended thinking) | `thinking` blocks with a `signature`, and `redacted_thinking` blocks | With tools, the API rejects a request whose last assistant tool call comes without its thinking block |
| OpenAI Responses API (reasoning models) | `reasoning` items, with `encrypted_content` when the response is not stored | Probably a rejection when a `function_call` item comes back without its reasoning item; at least the model loses its reasoning |

iHub handles this today:

- `server/adapters/toolCalling/thoughtSignatures.js` reads a Gemini signature from every place a
  caller might put it and writes it back onto the `functionCall` part.
- `GoogleConverter` keeps the signature in the tool call's `metadata.thoughtSignature`.
- `AnthropicConverter` keeps the raw content blocks, including thinking blocks and their
  signature.
- When no signature exists, for example for history from another model, iHub sends Google's
  documented sentinel `skip_thought_signature_validator`. Gemini then skips the check instead of
  failing.

Ragtime has nothing of this today: `core/llm-client` has no tool calls, and its transports cover
OpenAI, Azure OpenAI, Mistral and vLLM. For the tool loop Ragtime needs the following:

- Every assistant tool call and assistant message in `llm-client` carries an opaque,
  provider-specific **reasoning state** field. The transport that received it is the only code
  that interprets it.
- Ragtime stores that field with the turn items of the message, unindexed, and sends it back on
  every later model call: within the turn, where the providers require it, and in later turns.
- The model gateway forwards the fields in both directions. For Gemini behind an OpenAI-compatible
  proxy, this is `extra_content.google.thought_signature`.
- When the model changes between turns, the stored state belongs to another model and cannot be
  replayed. Ragtime drops it and, for Gemini, sends the sentinel. The turn spec makes this case
  likely, because iHub sends the model with every message and the user can switch models.
- The state is never shown to the user, never rendered into a prompt, and never put on spans,
  metrics or logs.

### Events

Ragtime's events are translated into SSE v2 frames by iHub. The rule from `CLAUDE.md` stays: the
server decides what a tool call is and how it is labelled (`server/utils/toolDisplay.js`).

| Ragtime event (new ones marked) | SSE v2 frame |
|---|---|
| `REQUEST_MESSAGE_ID` | `run/started` |
| `ANSWER` | `step/delta` |
| `TOOL_CALL_STARTED` (new) | `tool/started` |
| `TOOL_CALL_FINISHED` (new) | `tool/completed` |
| `IFINDER_SEARCH_STARTED`, `IFINDER_SEARCH_FINISHED` | `tool/progress` of the search tool call |
| `REFERENCES`, `RESULT_ITEMS` | `sources/added` |
| `INTERACTION_RAISED` (new) | `interaction/raised` |
| `TASK_CREATED` | `meta` (as today) |
| `RESPONSE_MESSAGE_ID` | `meta` with the stored message id; the run goes on |
| `GENERATION_STOPPED`, `ERROR` | recorded as the outcome of the run |
| `DONE` | `run/ended`, with the recorded outcome |

Only `DONE` ends the run. Ragtime documents that `GENERATION_STOPPED` may still follow
`RESPONSE_MESSAGE_ID`, and the browser closes the stream on `run/ended`
(`client/src/shared/hooks/useEventSource.js`).

### Storage

With this proposal Ragtime is the only store of the transcript. iHub keeps a chat document for its
own purposes:

- `chats/<chatId>` keeps the metadata it has today (owner, app, model, variables, settings, title,
  sharing) and adds the Ragtime conversation id.
- `chat-messages/<chatId>` is no longer written for Ragtime-backed chats. The chat view reads
  messages from Ragtime through iHub, which maps them into the shape the client expects.

Deleting or expiring a chat must also delete its Ragtime conversation. Today the cascade in
`server/services/chat/chatDeletion.js` removes runs, workflow state and shares. It gets one more
step: delete the Ragtime conversation by its stored id. A failed remote delete must be retried, so
iHub keeps the conversation id until Ragtime confirms the deletion. The same applies to
`chatRetention.js` and to the deletion of a user's data.

Existing chats keep the engine they were created with. The read path decides per chat: a chat
with a Ragtime conversation id reads from Ragtime, a chat without one reads `chat-messages` as
today. Switching an app's engine therefore does not hide old history. Whether old transcripts are
ever imported into Ragtime is open; we do not plan it for the first phases.

How the evidence record moves is open. Options are listed under [Decisions needed](#decisions-needed).

## What changes in iHub

The following components are new or change:

- **`RagtimeEngine`** (new, `server/services/engine/`). `ChatService.runTurn()` calls it instead of
  `AgentLoop.run()` when the chat is a Ragtime chat. A new chat takes its engine from the app's
  setting and records it; every later turn uses the engine recorded on the chat, so switching the
  app does not move existing chats. It builds the turn spec, creates the grant,
  calls Ragtime and feeds the translated events into the existing `chatChannel`.
- **Tool host** (new route plus a scoped variant of `McpServerService`).
- **Chat read path.** `ChatRepository` reads messages of Ragtime-backed chats from Ragtime.
- **The iAssistant model adapter** (`server/adapters/iassistant-conversation.js`), its registration
  in `server/adapters/index.js`, its model file and `ConversationStateManager` are deleted once the
  iAssistant app runs on the new engine and no chat uses the model any more.
- **App configuration.** A per-app field selects the engine during the migration, for example
  `engine: "ragtime"`. This needs a config migration (`server/migrations/`) and the same change in
  `server/defaults/`. If iHub later uses Ragtime for every app, the field goes away again.

The following iHub features are built on the agent loop or the chat store. Each needs a home:

| Feature | Proposed home | Confidence |
|---|---|---|
| Tool approval | Ragtime pauses before a tool flagged `requiresApproval`, iHub shows the approval as today; for the pilot the tool host may hold the call open instead (decision 8) | Probably; needs the pause in Ragtime |
| `ask_user` questions | Same pause mechanism as approval | Probably |
| Connect and resume after sign-in | Ragtime pauses with a `connect` interaction; iHub answers it after the sign-in | Probably; needs the pause in Ragtime |
| Questions from MCP servers (elicitation) | iHub asks the user while the tool host holds the call open | Probably |
| Steering (messages into a running answer) | Ragtime, later; dropped in the first phase | Open |
| Context compaction | Ragtime (it already compresses short-term memory) | Probably |
| Chat files and image uploads | Files stay in iHub's chat file store; images go to Ragtime as message parts | Open |
| Evidence record | See decisions | Open |
| Temporary chats | Ragtime's `ephemeral` conversations | Likely; ephemeral conversations allow no tasks |
| Compare mode | Two Ragtime conversations | Likely |
| Structured output (`outputSchema`) | Ragtime turn spec | Open |
| Image generation | Stays on iHub's loop | Open |
| `/v1` OpenAI-compatible API, MCP gateway, A2A | Stay on iHub's loop at first | Decided for phase 1 only |
| Workflows, agents, scheduled tasks | Stay on iHub's loop at first | Decided for phase 1 only |
| Usage and quota accounting | iHub reads usage from Ragtime's `run/ended` equivalent | Open |
| Model providers outside the gateway (Anthropic, Google, Bedrock) | Model gateway or a Ragtime transport | Open, and large |

## Alternatives considered

**Port everything into Ragtime.** Ragtime would get an MCP client, the integration connectors, the
OAuth token store and a skill loader, and iHub would become a configuration UI. We reject this
for now. It duplicates large, working parts of iHub in Java, and it moves every user's OAuth tokens
into a second service.

**Ragtime as storage only.** iHub's agent loop keeps running and stores turns in Ragtime. This does
not meet the goal of one engine. It is also not possible with Ragtime's API today: a message can
only be stored by running a workflow.

**Tools executed by the caller.** Instead of calling the tool host, Ragtime ends the step with the
tool calls, iHub runs them and posts the results, and Ragtime continues. OpenAI's Assistants API
works this way. Advantages: Ragtime makes no outbound call and needs no grant, and the request
always goes through the iFinder webapp. Disadvantages: one turn becomes several HTTP requests, and
Ragtime must store a paused turn after every tool round. Not chosen: with MCP, Ragtime can also call
systems other than iHub, which caller-executed tools cannot do.

**One Ragtime profile per app.** iHub would sync every app into a Ragtime profile and send only the
per-turn parts. Rejected on 2026-12-13, for the reasons under [Turn spec](#turn-spec).

## Decisions needed

1. **Does iHub still run without iFinder?** If it does, iHub keeps `AgentLoop` as a second engine
   for every installation without Ragtime. That contradicts the decision of
   `2026-08-26 One Agentic Loop` that there is exactly one loop. If it does not, every iHub
   installation needs Ragtime, OpenSearch with the Insight Plugin license, and the model gateway.
2. ~~Turn spec per message or a synced profile?~~ Decided: per message, see [Turn spec](#turn-spec).
3. **Who may send a system prompt to Ragtime?** Today any user with iAssistant access can call the
   public API. If the API accepts a system prompt and tools, Ragtime must know that the caller is
   iHub. One option is a token exchange that gives iHub's token an `act` claim (RFC 8693, "acting
   party"), so the token names both the user and iHub.
4. ~~Callback or caller-executed tools?~~ Decided: Ragtime calls iHub's tool host over MCP.
5. **Where does the audit record live?** Options: Ragtime stores everything, including the model
   input per call; or Ragtime stores tool calls and answers and iHub keeps the evidence record of
   the prompts it sent.
6. **Anonymous users.** Ragtime stores an owner on every conversation and has no anonymous mode.
   Anonymous iHub apps either stay on iHub's loop or get a per-session pseudonym.
7. **Which surfaces move?** This concept moves interactive chat only. Workflows, agents, scheduled
   tasks, the `/v1` API and the MCP gateway are a second decision.
8. **Hold the call open or pause the turn?** For approvals and questions from MCP servers, either
   the tool host holds the call open while iHub asks the user, or Ragtime pauses the turn and
   continues after the answer. Proposal: the pause is the target; holding the call open is allowed
   for the pilot. See [Holding a call open](#holding-a-call-open). Connect always uses the pause.

## Phases

1. **Contract.** Both teams agree on the turn spec, the tool host protocol, the grant and the event
   list. Output: an OpenAPI change in Ragtime and an API description of the tool host.
2. **Ragtime milestone.** Native tool calling in `core/llm-client` and the model gateway, tool items
   in the message model, and a minimal tool-loop workflow with RAG as a native tool and one remote
   tool. Details in the companion concept.
3. **iHub milestone.** `RagtimeEngine` behind the per-app engine switch, the tool host, and event
   translation. Pilot: the iAssistant app with one integration (for example Jira), one MCP server
   where each user signs in, and one `SKILL.md` skill. The tool host refuses calls that need
   approval, as described under [Tool host](#tool-host), or holds them open while iHub asks the
   user (decision 8). Either way the pilot cannot run such a tool without the user's consent.
4. **Parity.** Approvals, questions and Connect with a pause in Ragtime (the tool host then stops
   refusing approval-required calls), files and images, the audit record, usage accounting, and
   then scheduled tasks.
5. **Decision on iHub's own loop** for chat, based on the answer to decision 1.

## Observability

- iHub propagates the W3C `traceparent` header to Ragtime, and Ragtime propagates it back on tool
  host calls. One trace then covers the browser request, the Ragtime turn and every remote tool.
- The tool host gets a SERVER span `execute_tool {tool.name}` and records into the existing tool
  metrics, so dashboards stay comparable across both engines.
- The call from iHub to Ragtime is an outbound dependency: a CLIENT span and a duration histogram
  with `error.type`, through `httpFetch()` so that `ssl.domainWhitelist` applies.
- No prompts, tool arguments or results on spans or metrics, as `docs/observability-guidelines.md`
  requires.

## Risks

- **Scope in Ragtime.** Native tool calling touches the LLM client, the model gateway, the message
  model and its OpenSearch schema, and the workflow layer. This is the largest part of the plan.
- **Provider coverage.** iHub customers use Anthropic, Google and Bedrock models. If the gateway
  does not support them with tool calling, those customers lose their models. Tool calling alone
  is not enough: the gateway and the transports must also carry each provider's reasoning state
  (see [Provider reasoning state](#provider-reasoning-state)), or thinking models fail on the
  second model call of a turn.
- **Latency.** Every remote tool call adds a round trip from Ragtime to iHub. For most tools the
  tool itself dominates. For fast local tools such as `read_skill_resource` the extra hop is
  visible. A call to an MCP server where each user signs in makes two hops, through iHub.
- **Two engines during the migration.** As long as the engine switch exists, features must be built
  twice or marked as engine-specific.
