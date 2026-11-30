# Code Mode — Fewer Model Round Trips for MCP and Integration Tools

**Date:** 2026-11-29
**Status:** Research / recommendation. Nothing is implemented.
**Related:** `concepts/2026-08-26 One Agentic Loop — Unified Runtime for Chats, Workflows and Agents.md`,
`concepts/2026-10-20 Unified Integrations/2026-11-09 Tool search.md`,
`concepts/2026-10-20 Unified Integrations/2026-11-02 Tool approval.md`,
`concepts/2026-08-26 Agent Harness Comparison — DeepSeek Harness, Hermes, Deep Agents vs iHub.md` (§2.4, §3.1, §4.4),
`concepts/astron-comparison/00-roadmap.md` (decision D2, sandbox technology), issue #2663 (sandboxed code execution)

---

## 1. Summary

**Code mode** is a way to let a model use tools: instead of emitting one tool call per model turn,
the model writes a short script against a typed API of the tools. A sandbox runs the script. Each
tool call inside the script goes back to the host, which executes it. Only what the script returns
or prints enters the model's context.

Code mode saves two things:

- **Model round trips.** A chain or fan-out of N tool calls costs one model turn instead of N.
- **Context tokens.** Intermediate results stay in the sandbox. The model reads only the filtered
  output.

It does not save anything for a turn that makes one or two calls in sequence. Anthropic measured
roughly 8 % *higher* cost on such a benchmark (§3).

**Recommendation for iHub:**

1. **Now, without a sandbox:** measure rounds and tool-result tokens per turn, allow parallel calls
   of read-only tools in chat, and pass MCP `structuredContent` and `outputSchema` through. These
   changes are small and each one is useful on its own. Code mode needs the last two anyway.
2. **Then, behind a feature flag:** an iHub-hosted `run_code` tool inside `AgentLoop`, limited to
   read-only tools, opt-in per model. Every call from a script goes through the same per-call
   pipeline as a direct call: seams, approval check, span, run-log entry, activity event.
3. **Not now:** Anthropic's provider-native programmatic tool calling as the main mechanism. It
   works only with Claude models. It runs in Anthropic's container, which is not eligible for zero
   data retention. It does not reach the local and EU-hosted models many iHub customers use. It can
   come later as an adapter optimization.
4. **Not now:** code mode on iHub's own MCP gateway (`/mcp`). External clients increasingly do code
   mode on their side. We should revisit this when the gateway exposes a catalog large enough to
   hurt.

I am confident about the mechanism and about the risks in §4. The size of the gain in iHub is an
open question. Published numbers come mostly from vendors and from workloads unlike ours. Step 1
exists to answer that question with our own data before we build a sandbox.

---

## 2. What code mode is

### 2.1 The cost of direct tool calling

Today, iHub and most agents call tools like this:

1. The request carries every tool definition (name, description, JSON Schema).
2. The model answers with one or more tool calls and stops.
3. The host runs the calls and appends each full result to the conversation.
4. The host sends the whole conversation to the model again.

Each pass through steps 2 to 4 is a **round trip**: a full model call, paid for with the complete
prompt as input. Three costs follow from this:

- **Definitions.** A large catalog costs tokens on every request, before the model has read the
  question. Cloudflare's API has over 2,500 endpoints. As one tool per endpoint, the definitions
  would cost more than a million tokens.
- **Intermediate results.** A result the model only needs to pass on still enters the context.
  The model must copy it into the next call. Anthropic's example is a meeting transcript, about
  50,000 tokens, that is read from Google Drive and written to Salesforce. The transcript passes
  through the context twice.
- **Sequential latency.** Ten lookups that depend on each other cost ten model calls. Each call
  re-reads a context that grows with every result.

### 2.2 The code mode loop

1. The host turns the tool definitions into a typed API, usually TypeScript declarations with the
   tool descriptions as doc comments, or Python stubs.
2. The model gets one tool, for example `run_code(code)`, plus the API declarations (or a way to
   search them).
3. The model writes a script. The script can call tools, loop, branch, run calls in parallel, catch
   errors, and filter or aggregate results.
4. The sandbox runs the script. A tool call in the script is a function call into the host (an
   RPC). The host executes the real tool with its own credentials and returns the result to the
   script.
5. When the script ends, its return value and console output, capped in size, become the result of
   `run_code`. This is the only part the model sees.

The sandbox never holds credentials and has no network access. The only way out of the sandbox is
the tool functions the host provides.

A concrete example in iHub terms. The question is "Which of our five product areas have open
critical Jira bugs that are older than 30 days, and who owns them?" With direct calls and chat's
sequential execution, this takes one model call for each Jira search plus one for each owner
lookup, about ten round trips. The full search results end up in the context. In code mode the
model writes one script: five searches with `Promise.all`, a filter by age, the owner lookups, and
a printed table. That takes two model calls: one that writes the script and one that answers.
This example is illustrative, not measured.

---

## 3. The state of the field

### 3.1 Implementations

| Who | Since | Where the code runs | How tools are found | Notes |
| --- | --- | --- | --- | --- |
| Cloudflare Agents SDK, `@cloudflare/codemode` | 2025-09 | V8 isolate per script (Worker Loader) | Full TypeScript API in the tool description | Coined the name. `fetch()` and `connect()` throw. Output capped at about 6,000 tokens. Marked experimental. |
| Cloudflare API MCP server | 2026-02 | V8 isolate on the server | `search(code)` runs model code over the OpenAPI spec | Two tools, about 1,000 tokens, for 2,500+ endpoints. Code mode on the **server** side: the client needs no changes. |
| Anthropic, "Code execution with MCP" | 2025-11 | Any sandbox (pattern, no code) | One file per tool in a directory tree; `search_tools` with detail levels | 150,000 → 2,000 tokens in its example. Also proposes PII tokenization: the harness replaces e-mail addresses and phone numbers with placeholders before the model sees them. |
| Anthropic API, programmatic tool calling | 2025-11, GA 2026 | Anthropic's code execution container (Python) | `allowed_callers: ["code_execution_20260120"]` on the tool | The API pauses the container and returns a `tool_use` block with a `caller` field. The client runs the tool and continues the request. Not eligible for zero data retention. Not usable with MCP connector tools or `strict: true` tools. |
| FastMCP `CodeMode` transform | 2026 | Python sandbox (Monty) | BM25 `Search` + `GetSchemas` | Defaults: 30 s, 100 MB, 50 tool calls per `execute`. Has a client-side variant for servers without code mode. |
| StackOne, goose, pctx, TanStack AI | 2025-12 to 2026 | Various | `search_tools` + `execute_code` | Vendor products. StackOne: 30 s kill, every call traced. |
| DeepSeek Harness `run_code` | 2026 | Worker thread | Generated TypeScript SDK section in the prompt | Every call from the script re-enters the full guarded pipeline (pre-execute, guards, approval, post-execute) and is logged. |
| Deep Agents `js_eval` | 2026 | Persistent QuickJS REPL | — | Calls from the script **bypass** human approval. The default allowlist therefore contains only tools that need no approval. |

The MCP specification itself has no code mode. The closest related change is SEP-2106 (final): tool
`inputSchema` and `outputSchema` follow JSON Schema 2020-12. Typed output matters for code mode,
because the script must know the shape of a result to process it.

### 3.2 What the evidence says

The evidence is uneven. The numbers below are ordered from most to least trustworthy, in my
judgement.

- **Anthropic's documentation (first-party, but specific about losses):**
  - 75-tool project-management benchmark: about 38 % fewer billed input tokens, same accuracy.
  - Production traffic with 10 to 49 tool definitions: typically 20 to 40 % fewer tokens.
  - τ²-bench (one or two sequential calls per turn): same score, about **8 % more** cost.
  - Agentic search (BrowseComp, DeepSearchQA): on average 11 % better results with 24 % fewer input
    tokens.
- **Independent tests (small, mixed):** one Claude Code test against a Google Docs MCP server
  measured 13 model requests in code mode versus 5 with direct calls, but 170K instead of 256K
  input tokens. A Towards Data Science comparison found code mode *worse* at small tool counts and
  put the break-even point at about 16 tools. Round trips are the most consistent saving across
  these reports. Token savings depend strongly on catalog size and result size.
- **Vendor claims (one workflow each):** StackOne 96 %, Bifrost 58 to 93 % (growing with tool
  count), Cloudflare 81 %, Anthropic's blog example 98.7 %. These numbers show what is possible in a
  favourable case, not what a typical iHub chat turn will see.

From this I conclude the following. Code mode pays off for fan-out (many similar calls), for chains
of three or more dependent calls, and for large results that can be filtered. It costs a little for
the common case of one search and one answer. So it must be a tool the model can choose, not a mode
that replaces direct calls.

---

## 4. Risks and what each one requires

| Risk | Why it matters | What the design must do |
| --- | --- | --- |
| **Sandbox escape** | Model-written code is untrusted. A prompt injection in a tool result can steer the code. Node's `node:vm` is explicitly not a security boundary. `isolated-vm` had a host memory-corruption flaw in 2026 (fixed in 7.0.1 and 6.2.0). | Use a real boundary (§6.3). No file system, no environment variables, no network. Limits on CPU time, memory, wall clock and number of tool calls. |
| **Approval bypass** | iHub gates write tools with human approval. A script that calls `jira.createIssue` in a loop must not skip that gate. Deep Agents has this bypass, and our tool-search design rejected a `call_tool` wrapper for exactly this reason. | Every call from a script goes through the same pipeline as a direct call. The first version excludes approval-gated tools (§6.2). |
| **Reviewability** | A reviewer sees a script, not one call with its arguments. The StackOne post calls this the main weakness for customer-facing agents. | Show each nested call in the activity panel as an ordinary tool call under its script. Store the script in the run log. |
| **Unintended side effects in loops** | A bug in a loop can repeat a write many times. | Read-only tools only in the first version. A per-script cap on tool calls. |
| **Model quality** | Code mode relies on the model writing correct code against our API. Small local models (vLLM, Ollama-class) are probably worse at this than at JSON tool calls. | Opt-in per model, off by default. Direct tools remain available in the same request. |
| **Error quality** | A failed sandbox run gives a generic error. The model needs to know which call failed and why, so that it can fix the script. | Report the failing tool, the error code and the script line in the result of `run_code`. |
| **Data residency** | Anthropic's container keeps data for up to 30 days and is not eligible for zero data retention. | Not an issue for an iHub-hosted sandbox. A reason not to rely on the provider-native feature. |
| **Privacy in telemetry** | Script source, arguments and results are content. | Never on spans, metrics or log lines (CLAUDE.md, Observability). Only through the opt-in content events. |

---

## 5. iHub today

The relevant facts, as of commit `10a5e41`:

- **One loop.** `server/services/loop/AgentLoop.js` is the only tool loop for chat, workflows and
  agents. Each tool call is dispatched through `ctx.request.executeTool(...)` (line 1438). In chat
  this closure calls `runTool` (`services/chat/ChatService.js:1166`), which applies the user's
  integration grants and OAuth scopes. Cross-cutting behaviour (approval, questions, activity
  events) is added as seams with `preTool` / `postTool` hooks (`AgentLoop.js:192`).
- **Round cap.** Chat allows 50 tool rounds (`CHAT_MAX_TOOL_ROUNDS`, `ChatService.js:110`),
  workflow nodes 10 by default.
- **Parallel calls exist but are off in chat.** The loop groups read-only calls and runs a batch
  with `Promise.all`, up to 4 at a time (`segmentPlanner.js`, `contracts/loop.js`). Chat passes
  `tools: { parallel: false }` (`ChatService.js:1142` and `:2162`), so every chat tool call runs
  alone.
- **Large results are already bounded.** Results over 64 KiB are spilled to the run log with a 16
  KiB preview (`_boundToolMessage`, `AgentLoop.js:1234`). Chat compacts old results into an
  LLM-written findings digest, with `recall_tool_result` to read one again.
- **Large catalogs are already handled.** The `toolSearch` feature (preview, off by default) leaves
  the biggest integrations out of the request when their definitions exceed 6,000 tokens or 10 % of
  the context window. The model loads them on demand with `search_tools`.
- **MCP results lose their structure.** `McpClientManager.normalizeToolResult` (line 954) returns
  text or a content array. `structuredContent` is read only for sources and does not reach the
  model. No MCP `outputSchema` is used.
- **No sandbox.** iHub has no isolated-vm, QuickJS, Pyodide or Deno dependency. `node:vm` is used
  only for workflow `while` conditions and regex timeouts. Issue #2663 (sandboxed code execution)
  is out of scope in the agent target model, and the workflow Code node (roadmap D2) is also still
  open.
- **Anthropic adapter.** `adapters/anthropic.js` already knows `allowed_callers`: it pins native
  web search to `['direct']` unless the model config sets `nativeWebSearch.dynamicFiltering`.
  Programmatic tool calling for our own tools is not used.
- **Distribution.** iHub also ships as a Node single executable (`build:binary`, `build-sea.sh`). A
  native addon such as `isolated-vm` would complicate that build. A WebAssembly sandbox would not.

What this means: iHub already addresses the **definition** cost (tool search) and part of the
**result-size** cost (spill and digest). It does not address the **round-trip** cost at all, and it
filters results only after they have entered the context. Code mode targets exactly these two
gaps. Parallel read-only calls in chat would close part of the round-trip gap without a sandbox.

---

## 6. Options and design

### 6.1 Step 1: the cheap wins, no sandbox

These steps are useful on their own and are prerequisites for step 2.

1. **Measure first.** Add tool rounds per turn and tool-result bytes per turn to the existing
   telemetry. A histogram `ihub.loop.tool_rounds` (labels: `surface` ∈ chat | workflow | agent) and
   the existing `ihub.result.bytes` span attribute aggregated per turn are probably enough. After a
   few weeks we know how many turns have three or more rounds. That number decides whether step 2
   is worth building.
2. **Allow parallel read-only calls in chat.** The loop already groups only calls that are both
   `readOnly`, or whose arguments do not overlap. Chat turned parallelism off because tools have
   side effects. A narrower setting would keep that protection: parallel batches only when *every*
   call in the batch is `readOnly`. Five iFinder searches would then cost one round instead of
   five. This needs a check of which built-in tools declare `readOnly` correctly.
3. **Pass MCP structured results through.** Keep `structuredContent` next to the text, and keep
   `outputSchema` on the tool definition. Code mode needs both: the declarations need a result
   type, and the script needs JSON instead of prose.

### 6.2 Step 2: an iHub-hosted `run_code` tool (recommended)

**Shape.** A platform tool `run_code`, added to a request when the feature flag, the app and the
model all allow it. Its description contains TypeScript declarations for the *eligible* tools of
this turn, generated from the same definitions the request carries:

```ts
/** Search the iFinder index. Returns hits ordered by score. */
declare function ifinder_search(args: { query: string; maxResults?: number }): Promise<{
  hits: { id: string; title: string; url: string; snippet: string; score: number }[];
}>;
```

The script is an async function body. Its return value and its `console.log` output, capped at
about 16 KiB, become the tool result. Anything larger goes through `_boundToolMessage` as today.

**Eligible tools in the first version:** tools whose side effect is `read` (from
`shared/toolApproval.js`) and that need no approval under the current policy. `ask_user`,
approval-gated tools, passthrough tools and tools with interactive UI (MCP Apps) stay direct tools
only. Deep Agents made the same choice.

**The rule that matters most: every call from a script is an ordinary tool call.** The sandbox
does not call `runTool`. It calls a loop function, for example `ctx.dispatchNested(call, {
parentCallId })`, which runs the existing per-call chain: `preTool` seams → `executeTool` →
`liftResult` → `postTool`. This has the following consequences:

- The user's grants and scopes apply, because the call still goes through `runTool`.
- The approval seam sees every call. In version 1 it never has to pause one, because only tools
  that need no approval are eligible. If it would pause, the call fails and the script receives an
  error.
- Each call gets its own `execute_tool {tool}` span, as a child of `execute_tool run_code`.
- The run log records `tool/call` and `tool/result` with a `parentCallId`.
- The chat seam emits `tool/started` and `tool/completed` with a new server-sent field
  `parentToolCallId`. The client renders nested calls under the script and does not infer anything
  (CLAUDE.md, run activity rule).

DeepSeek Harness follows the same rule ("policy and audit survive the switch from tool calls to
code"). Our tool-search concept reached the same conclusion for `call_tool`.

**Limits** (initial values, to be tuned): 10 s CPU, 30 s wall clock including tool calls, 64 MB
memory, 25 tool calls per script, at most 4 calls in flight at once (the loop's existing
`maxParallel`). The page-read cap (`pageReadLimit.js`) and the circuit breakers count nested calls
like direct ones.

**Prompting.** Short guidance in the `run_code` description: use `run_code` when a task needs
several calls or large results must be filtered; use direct tools for a single call. The
declarations list the result shape for each tool, as Anthropic's documentation recommends.

**Model opt-in.** A model config flag, for example `codeMode: true`, off by default. We should
enable it first for models that are known to write good code, and evaluate local models one by one.

**Workflows.** The agent node uses the same `AgentLoop`, so it gets `run_code` without extra work
once the node config allows it. The same sandbox can later serve the workflow Code node (roadmap
D2). Both would then share one sandbox decision.

### 6.3 Sandbox technology

| Option | Boundary | Fits the SEA binary | Async host calls | Speed | Judgement |
| --- | --- | --- | --- | --- | --- |
| `node:vm` | None (documented as not a security mechanism) | yes | yes | fast | Ruled out. |
| `isolated-vm` | Separate V8 isolate in the same process | Native addon; complicates the build | yes (references, transferable promises) | fastest | Roadmap D2 suggested it. The 2026 host memory-corruption flaw shows that the C++ glue is attack surface inside our process. |
| QuickJS compiled to WebAssembly (`quickjs-emscripten`), run in a `worker_thread` | WebAssembly memory isolation; no Node APIs inside | yes (pure JS + .wasm) | yes (asyncified variant) | slower, enough for glue code | **Probably the best default.** The interpreter cannot reach host memory, has built-in memory and interrupt limits, and the worker thread can be killed. |
| Subprocess (Deno with all permissions denied, or a container) | OS process | Needs an extra runtime | via stdio RPC | startup cost | Strongest boundary. Worth it if we later want Python or a persistent workspace. |

My recommendation is QuickJS in a worker thread, with a small prototype before the decision. The
prototype should measure cold start, a script with 20 async host calls, and the effect of a
runaway loop. It should also check that TypeScript type annotations can be stripped before
execution (QuickJS runs JavaScript only; a fast type-stripping step or "write JavaScript with JSDoc
types" in the prompt would both work).

### 6.4 Provider-native programmatic tool calling (later, optional)

The Anthropic adapter could add the code execution tool and mark eligible tools with
`allowed_callers: ["code_execution_20260120"]`. The loop would then have to handle paused
responses: a `tool_use` whose `caller` names the code execution run, answered with a continuation
that passes the `container` ID and contains only `tool_result` blocks. Each of those calls would
still go through `executeTool`, so approval and audit would hold.

Reasons not to start here:

- It works only with Claude models. Our MCP and integration tools are ordinary client tools to the
  API, so the "no MCP connector tools" restriction does not apply. The model restriction does.
- The data passes through Anthropic's container, which keeps it for up to 30 days and is not
  eligible for zero data retention.
- A pending call times out after about 4 minutes. A slow tool or a human approval would break the
  script.
- It changes the loop's message protocol for one provider only.

It is a reasonable later optimization for installations that use Claude and accept the retention
terms.

### 6.5 Code mode on iHub's MCP gateway (not now)

iHub's gateway (`/mcp`) exposes integration tools, apps and workflows to external MCP clients. A
`search` + `execute` pair, in the style of Cloudflare's API server, would give those clients a
fixed small catalog. Today the gateway catalog is filtered per user and is probably small enough.
Clients such as Claude Code and goose already do code mode or tool search on their side. We should
revisit this option if gateway catalogs grow into the hundreds of tools.

---

## 7. Open questions

- How many chat turns today make three or more tool rounds, and how large are their results? Step
  1.1 answers this. It decides whether step 2 is worth its cost.
- Which built-in tools declare `readOnly` and `sideEffect` correctly? Step 1.2 and the eligibility
  rule in 6.2 depend on it.
- Should a script be able to pause for approval in a later version? That requires either keeping
  the sandbox alive across a long wait or replaying the script deterministically up to the paused
  call. Both are hard. Excluding gated tools may remain the right answer.
- How well do the local models our customers run write scripts against a generated API? This needs
  an evaluation set: tasks with fan-out, with chains, and with single calls, run with and without
  `run_code` on at least one Claude model, one OpenAI model and one local model. Measure success
  rate, model calls, input tokens and latency.
- Should tool search return TypeScript declarations for `run_code` instead of adding tool
  definitions to the request? This would combine Anthropic's "progressive disclosure" with code
  mode. It only matters once both features are in use together.

---

## 8. Sources

- Cloudflare, "Code Mode: the better way to use MCP" (2025-09): https://blog.cloudflare.com/code-mode/
- Cloudflare, "Code Mode: give agents an entire API in 1,000 tokens" (2026-02-20): https://blog.cloudflare.com/code-mode-mcp/
- Cloudflare Agents docs, Code Mode: https://developers.cloudflare.com/agents/model-context-protocol/codemode/
- Anthropic Engineering, "Code execution with MCP: building more efficient agents" (2025-11): https://www.anthropic.com/engineering/code-execution-with-mcp
- Anthropic, Programmatic tool calling: https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling
- FastMCP, Code Mode: https://gofastmcp.com/servers/transforms/code-mode
- StackOne, "MCP Code Mode: Keeping Tool Responses Out of Agent Context" (2026-02-18): https://www.stackone.com/blog/mcp-code-mode-agent-context-architecture/
- Bifrost, Code Mode: https://docs.getbifrost.ai/mcp/code-mode
- Towards Data Science, "Code Mode vs. Tool Calling Benchmark for MCP Agents": https://towardsdatascience.com/code-mode-vs-tool-calling-benchmarks-find-a-16-tool-crossover/
- MCP SEP index (SEP-2106): https://modelcontextprotocol.io/seps/index
- Simon Willison, JavaScript sandboxing research (2026-03-22): https://simonwillison.net/2026/Mar/22/javascript-sandboxing-research
- Endor Labs on isolated-vm: https://www.endorlabs.com/learn/heaps-of-built-ins-how-javascript-sandboxes-work
- Node.js documentation, `node:vm` ("not a security mechanism"): https://nodejs.org/api/vm.html
