---
description: "Export OpenTelemetry traces, metrics and logs of LLM operations."
audience: admin
type: how-to
adminPage: /admin/telemetry
---

# Telemetry and Observability

iHub Apps emits OpenTelemetry signals for every LLM operation following the official
[Generative AI semantic conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/).
Administrators can wire iHub into any standard observability backend - Jaeger, Tempo,
Grafana, Prometheus, or a generic OTLP collector - to monitor app usage, track token
consumption, identify errors, and analyze performance.

Developers adding spans or metrics: follow the [Observability Guidelines](observability-guidelines.md).

## At a glance

| Signal type | Examples | Where it ends up |
| --- | --- | --- |
| **Spans** | `chat gpt-4o`, `generate_content gemini-2.5-pro` | Jaeger, Tempo, OTLP collector |
| **Metrics** | `gen_ai.client.inference.usage.input_tokens`, `gen_ai.client.inference.duration`, `ihub.app.usage`, `ihub.active.users`, `ihub.runs.active` | Prometheus, OTLP collector |
| **Captured content** (opt-in) | `gen_ai.input.messages`, `gen_ai.output.messages` | Attributes of the LLM span |
| **Logs**    | Activity summary, structured server logs | Stdout, file, OTLP log collector |

Telemetry is **disabled by default**. No PII (prompts, completions) is captured unless
admins explicitly opt in. Activating telemetry only emits structural data (model name,
provider, token counts, durations, error type) and the iHub-specific dimensions
described below.

## Quick start

1. **Enable in the admin UI**
   - Navigate to `Admin → More → Telemetry`
   - Tick "Enable telemetry"
   - Pick a provider (`Console`, `OTLP`, `Prometheus`)
   - Save and **restart the server** (provider/exporter changes need a restart)

2. **Or wire via env vars** (no admin UI required):

   ```bash
   export OTEL_EXPORTER_OTLP_ENDPOINT="http://otel-collector:4318"
   export OTEL_SERVICE_NAME=ihub-apps
   export OTEL_RESOURCE_ATTRIBUTES="deployment.environment=production"
   ```

   Setting `OTEL_EXPORTER_OTLP_ENDPOINT` automatically switches the provider to `otlp`
   on startup if the admin hasn't configured a different exporter.

3. **Start the server through the telemetry bootstrap.** The Docker image, `npm start`,
   `npm run dev` and the binary do this already. A custom start command needs
   `--import ./server/instrumentation.mjs` (path relative to the working directory) before the
   script:

   ```bash
   node --import ./server/instrumentation.mjs server/server.js
   ```

   The bootstrap starts telemetry before the application loads, which is what lets
   `autoInstrumentation` patch HTTP and Express (inbound spans with `http.route`, an incoming
   `traceparent` honoured, outbound calls carrying the trace). Without it the server still exports
   its own spans and metrics, logs a warning when `autoInstrumentation` is on, and creates no
   HTTP spans.

4. **Verify** Prometheus is being scraped:

   ```bash
   curl http://localhost:9464/metrics | grep gen_ai
   ```

## Configuration

The `telemetry` block in `contents/config/platform.json` (and the matching admin UI):

```json
{
  "telemetry": {
    "enabled": false,
    "provider": "console",
    "exporters": {
      "otlp": {
        "endpoint": "http://localhost:4318",
        "protocol": "http/protobuf",
        "headers": {}
      },
      "prometheus": {
        "port": 9464,
        "host": "127.0.0.1"
      }
    },
    "spans": {
      "enabled": true,
      "sampleRate": 1.0,
      "includeOptInAttributes": false,
      "userIdMode": "pseudonymised"
    },
    "events": {
      "enabled": true,
      "includePrompts": false,
      "includeCompletions": false,
      "maxEventSize": 1024
    },
    "metrics": {
      "enabled": true,
      "exportInterval": 60000
    },
    "logs": {
      "enabled": false,
      "level": "info"
    },
    "activitySummary": {
      "enabled": false,
      "intervalSeconds": 300,
      "windowMinutes": 5
    },
    "resource": {
      "service.name": "ihub-apps",
      "service.version": "auto",
      "deployment.environment.name": "production"
    }
  }
}
```

The OTLP exporters connect like every other outbound call: a collector whose host is on
`ssl.domainWhitelist` (with `ssl.ignoreInvalidCertificates` on) may use a certificate from a
private CA, and the outbound proxy settings apply. A CA, client certificate and key set through
`OTEL_EXPORTER_OTLP_CERTIFICATE`, `OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE` and
`OTEL_EXPORTER_OTLP_CLIENT_KEY` (or their `_TRACES_` / `_METRICS_` variants) still apply, so a
collector that requires mutual TLS keeps working. Exports that run before the configuration has
finished loading at startup are dropped rather than sent without these settings. See
[SSL certificates](ssl-certificates.md) and [Proxy configuration](proxy-configuration.md).

`exporters.otlp.headers` usually carries a bearer token or an API key. Every header value is a
secret: it is stored encrypted in `platform.json` (`ENC[...]`, the key in
`contents/.encryption-key`), shown as `***REDACTED***` by the admin API and in the change history,
and kept when a page sends the redacted value back. A value written as an `${ENV_VAR}` placeholder
stays a placeholder. Plain-text headers in an existing `platform.json` are encrypted on the next
save.

A signal that is off exports nothing: no span processor, no log processor and no metric reader
is registered for it, so the SDK never falls back to its own `OTEL_*` defaults (OTLP to
`localhost:4318`). With `provider: "prometheus"` no traces are exported; run an OTLP collector to
get traces as well.

### Is telemetry on and exporting?

- At startup the server logs `Telemetry disabled (telemetry.enabled is false)` or
  `Initializing telemetry` followed by `Telemetry initialization complete` with the exporter per
  signal.
- When exports to the collector start failing the server logs `Telemetry export failing` (WARN,
  with the signal and a reason such as `tls`, `connection_refused` or `http_5xx`), once, and
  `Telemetry export recovered` when they succeed again. Errors of the OpenTelemetry SDK itself go
  to the application log at WARN (`component: OpenTelemetry`).
- `GET /api/health` has a `telemetry` block: `enabled` and per signal (`traces`, `metrics`,
  `logs`) its `status` (`off`, `pending`, `ok`, `failing`) and `lastSuccessAt`.
- **Admin → System resources** shows the same per signal, with the last failure reason and the
  failure count, as the answering worker sees it.
- The metrics `ihub.telemetry.export.failures`, `ihub.telemetry.export.last_success` and
  `ihub.build.info` (see [Metrics](#telemetry-self-monitoring)) let an alert fire when exports stop.

### User identity on spans

`spans.userIdMode` decides how a span names the user:

| Value | On the span |
| --- | --- |
| `pseudonymised` (default) | `user.hash`: an HMAC-SHA256 of the user id under a key derived from the installation's encryption key. The same user gets the same value on every span and in every worker; the login is not exported |
| `off` | No user attribute |
| `clear` | `user.id` with the login in clear text. A per-employee activity profile in the trace backend; agree it with the works council first |

The same setting decides how the application log names the user. Every log line written while
iHub handles a request carries the user of that request:

| Value | On the log line |
| --- | --- |
| `pseudonymised` (default) | `user.hash`, the same value the user's spans carry, so a log line leads to the user's traces and back. No `userId` |
| `off` | No user field |
| `clear` | `userId` with the login in clear text, as before this setting covered log lines |

This applies whether telemetry is enabled or not, and a change applies to the next log line
without a restart. Log lines that name a user themselves (a background job, a sign-in, the account
an admin changed) follow the same mode: `user.hash`, or `target.user.hash` and the like for a second
person; see [Logging](logging.md#logging-a-user-yourself-userlogfields).

`gen_ai.conversation.id` is hashed with the same key unless the mode is `clear`. Groups are never
exported. Rotating the encryption key (`TOKEN_ENCRYPTION_KEY` or `contents/.encryption-key`)
changes every pseudonym, which unlinks older traces. Per-user reports belong in
[Usage reporting](usage-reporting.md), not in traces.

### Protocols and environment variables

`exporters.otlp.protocol` is `http/protobuf` (the default) or `http/json`. gRPC is not supported:
its client cannot use the platform's proxy and SSL whitelist. A `grpc` setting exports with
`http/protobuf` and logs a warning; point the endpoint at the collector's HTTP receiver (4318).
The endpoint is the collector's base URL; `/v1/traces`, `/v1/metrics` and `/v1/logs` are appended
(a trailing slash is fine).

The standard OpenTelemetry variables apply:

| Variable | Effect |
| --- | --- |
| `OTEL_SDK_DISABLED=true` | Telemetry stays off whatever `telemetry.enabled` says |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base endpoint when `exporters.otlp.endpoint` is not set; also switches a `console` provider to `otlp` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `…_METRICS_ENDPOINT`, `…_LOGS_ENDPOINT` | The full URL of one signal (no path appended) |
| `OTEL_EXPORTER_OTLP_PROTOCOL`, `…_TRACES_PROTOCOL`, … | `http/protobuf` or `http/json`, over the config |
| `OTEL_EXPORTER_OTLP_HEADERS` | Headers when the config has no endpoint (`key=value,key2=value2`) |
| `OTEL_EXPORTER_OTLP_CERTIFICATE`, `…_CLIENT_CERTIFICATE`, `…_CLIENT_KEY` | CA bundle and client certificate (mutual TLS), also per signal |
| `OTEL_RESOURCE_ATTRIBUTES`, `OTEL_SERVICE_NAME` | Extra resource attributes, the service name |
| `OTEL_METRIC_EXPORT_INTERVAL` | Metric export interval in ms, over `metrics.exportInterval` |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | Sampler, over `spans.sampleRate` |
| `OTEL_SEMCONV_STABILITY_OPT_IN` | Defaults to `http` (stable HTTP attribute names) |
| `K8S_POD_NAME`, `K8S_NAMESPACE_NAME`, `K8S_NODE_NAME` | `k8s.*` resource attributes (downward API) |

A `provider` other than `otlp`, `prometheus` or `console` exports nothing and logs a warning; it
no longer falls back to the console silently.

The Prometheus endpoint listens on `127.0.0.1` unless `exporters.prometheus.host` says otherwise.
It has no authentication: in Kubernetes set `0.0.0.0` and restrict who may scrape it with a
NetworkPolicy (or a `PodMonitor` in the same namespace). Configurations saved before keep their
value.

### Logs

Every log line written inside a span carries `trace_id` and `span_id`, so Loki (or any log store)
can link a line to its trace in Tempo.

With `logs.enabled: true`, log lines also go to the OpenTelemetry logs pipeline: over OTLP with
`provider: otlp`, to stdout with `provider: console`, nowhere with Prometheus. `logs.level` (default
`info`) is the lowest level sent. The full line stays in the container log; what is exported is
less:

- the message (already redacted by the logger) and the severity,
- the `component` and a short list of fields that carry no content or identity (codes, statuses,
  model and app ids, counts, durations), and `error.type` for an error,
- the user as `spans.userIdMode` says: `user.hash` with `pseudonymised` (the default), no user
  attribute with `off`, the clear-text login as `user.id` with `clear`; never the IP address. These
  are the exported attributes. The local log line has `user.hash` with `pseudonymised`, no user
  with `off`, and `userId` with `clear` (see [Logging](logging.md)),
- the trace and span id of the active span.

### Health and readiness

- `GET /api/health` is the **liveness** probe: 200 while the process answers. It also reports the
  storage and the telemetry state.
- `GET /api/ready` is the **readiness** probe: 200 when the platform configuration is loaded, the
  storage provider is up and the contents directory is writable; otherwise 503 with
  `details.checks` naming what is not ready (`config`, `storage`, `contents`).

```yaml
startupProbe:
  httpGet: { path: /api/health, port: 3000 }
  periodSeconds: 5
  failureThreshold: 24 # 120 s
livenessProbe:
  httpGet: { path: /api/health, port: 3000 }
readinessProbe:
  httpGet: { path: /api/ready, port: 3000 }
  periodSeconds: 10
```

The `startupProbe` matters: after an unclean stop the server can wait 30 seconds before it
listens (the check of its boot record, see [Kubernetes](scaling.md#kubernetes)), longer than the
default liveness probe allows.

On shutdown the server flushes telemetry first and in parallel with its other flushes, within
1.5 seconds, so the last export interval of a rollout is not lost.

### Hot-reload behaviour

| Setting | Restart required |
| --- | --- |
| `enabled` | Yes |
| `provider` (console / otlp / prometheus) | Yes |
| `exporters.*` (endpoint, port, headers, protocol) | Yes |
| `logs.enabled`, `logs.level` | Yes |
| `metrics.exportInterval` | Yes |
| `autoInstrumentation` | Yes |
| `events.includePrompts`, `events.includeCompletions`, `events.maxEventSize` | No - applied immediately |
| `spans.includeOptInAttributes`, `spans.userIdMode` | No - applied immediately |
| `spans.sampleRate` | Yes |
| `spans.enabled` | Turning spans **off**: no - applied immediately, auto-instrumentation spans included. Turning them **on** after a start with spans off: yes |
| `activitySummary.*` | No - re-armed on save |

## Spans

### Span tree

Every unit of work starts a span, and what it does becomes a child, so one chat turn is one
trace:

```text
POST /api/apps/{appId}/chat/{chatId}         SERVER  (autoInstrumentation, http.route)
└─ invoke_agent {app.id}                     the turn (ChatService.runTurn)
   ├─ chat {model}                           one per model call (CLIENT)
   │  └─ POST                                the provider request (autoInstrumentation)
   ├─ execute_tool {tool}                    one per tool call
   │  └─ retrieval {provider}                knowledge search, iFinder, iAssistant (CLIENT)
   │     └─ POST                             the outbound request
   └─ chat {model}                           the next round of the tool loop
```

| Span | Where it starts | Notable attributes |
| --- | --- | --- |
| `invoke_agent {app.id}` | a chat turn, an app run through the inference API, a scheduled task, MCP / A2A app calls | `app.id`, `ihub.turn.kind` (`turn`, `subagent`), `ihub.trigger.type`, `ihub.turn.status`, `user.hash`, `gen_ai.conversation.id` (hashed) |
| `inference {api}` | `/api/inference/v1/chat/completions` (`chat_completions`) and `/responses` | `ihub.inference.target` (`app`, `model`), `ihub.streaming` |
| `tools/call {tool}` (SERVER) | a tool call to iHub's MCP server | `mcp.method.name`, `gen_ai.tool.name` |
| `a2a.task {kind}` | an A2A task (`app`, `workflow`) | `ihub.a2a.skill.kind`, `ihub.a2a.skill.id` |
| `execute_tool {tool}` | a tool call in the agent loop. A tool an MCP server or A2A agent reports at runtime is named `mcp` / `a2a`; a tool the app does not offer `unknown` | `gen_ai.tool.name`, `gen_ai.tool.call.id`, `tool.origin`, `tool.outcome`, `ihub.result.count`, `ihub.result.bytes` |
| `workflow.run` | one segment of a workflow execution. A run that resumes (after a human decision, a checkpoint, a restart) starts a **new trace with a span link** to the segment before. For a step-based workflow the link also survives a restart and a change of server process | `ihub.workflow.id`, `ihub.workflow.execution_id`, `ihub.workflow.resumed`, `ihub.workflow.started_by`, `ihub.workflow.status` |
| `workflow.node {node.type}` | one node or step attempt; inside a **For each**, one per item and step | `ihub.workflow.node.type`, `ihub.workflow.node.id` (not for a plan an agent wrote itself), `ihub.retry.attempt`, `ihub.workflow.item` and `ihub.workflow.round` in a **For each** |
| `translate_document` | one run of a document translation, always a new trace; its model calls are children | `ihub.translation.format`, `ihub.translation.outcome` |
| `scheduled_task.run` | a scheduled task run, always a new trace | `app.id`, `ihub.trigger.type` |
| `retrieval {provider}` (CLIENT) | `project` (knowledge search), `ifinder`, `iassistant`. A call that does not search names what it asks for in `ihub.retrieval.operation`: `profile_config` (iFinder's searchbar configuration: the user's profiles and their facets), `fields` (iFinder's field catalog), `facet_values` (the values of one terms facet of the iFinder browser), `facet_entries` (the children of one folder of a folder facet, read from iFinder's internal searchbar API `getfacetentries`); `access_probe` is reserved for a later browser call; any other value is `other` | `source.provider`, `ihub.result.count`, `ihub.retrieval.operation` |
| `projects.items.add_batch` | a batch add of iFinder documents to a project (`POST …/items` with `{ items }`, user or admin route). Its existence checks are `retrieval ifinder` children; a refused batch sets `error.type` (for example `http_413`) | `ihub.item.origin` (`batch`, `admin`), `ihub.item.count` (entries sent), `ihub.item.added`, `ihub.item.already_member`, `ihub.item.skipped` |
| `s3 {method}` (CLIENT) | one request to the S3 blob storage (`GetObject`, `PutObject`, `HeadObject`, `DeleteObject`, `ListObjectsV2`, `HeadBucket`); no bucket, key or file name | `rpc.system` (`aws-api`), `rpc.service` (`S3`), `rpc.method`, `server.address` |
| `extraction {format}` | text extraction from a file; the extraction thread's work is timed from the calling thread | `ihub.extraction.format`, `ihub.input.bytes` |

A failure sets `error.type` and status `ERROR`; a user stop sets `ihub.aborted=true` and leaves
the status unset. No span carries prompts, queries, tool arguments or results unless content
capture is on, and then only the LLM span.

**Trace context** comes in through `traceparent` / `tracestate` (allowed through CORS for the
Office add-in, browser extension and API clients) and goes out with every outbound request. It is
carried across the cluster bus, so the spans a request causes on another worker join its trace.
Log lines written inside a span carry `trace_id` and `span_id` when `autoInstrumentation` is on
(winston instrumentation).

### Sampling

`spans.sampleRate` (0–1, default 1) is applied as `ParentBased(TraceIdRatioBased)`: that share of
new traces is recorded, and a request that arrives with a `traceparent` follows its caller's
decision. `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` override it. Head sampling decides
before anything is known about the trace; to keep every failed or slow trace at a low rate,
leave `sampleRate` at 1 and sample in the collector (tail sampling, see
[Backend integration](#backend-integration)).

### The LLM span

Each LLM call produces one span named `<operation> <model>` (e.g. `chat gpt-4o`). It is active
while the provider request runs, so the HTTP client span is its child. A retried attempt adds an
`ihub.llm.retry` event (`ihub.retry.attempt`, `error.type`), a provider `pause_turn` an
`ihub.llm.pause_turn` event. A call that moves to another
server of its model adds an `ihub.llm.endpoint_switch` event (`ihub.model.endpoint`), and
`server.address` names the last one. A stream that is dropped without being read ends its span with
`ihub.stream.abandoned=true`.
Required and conditionally required attributes follow the gen-ai conventions:

| Attribute | Notes |
| --- | --- |
| `gen_ai.operation.name` | `chat`, `generate_content`, `text_completion` |
| `gen_ai.provider.name`  | `openai`, `anthropic`, `gcp.gemini`, `mistral_ai`, `aws.bedrock`, `local`, `vllm`, `iassistant` |
| `gen_ai.request.model`  | Model id sent to the provider |
| `gen_ai.request.temperature` | Only when the model config sets `sampling.temperature` |
| `gen_ai.request.top_p`       | Only when the model config sets `sampling.topP` |
| `gen_ai.request.top_k`       | Only when the model config sets `sampling.topK` |
| `gen_ai.request.max_tokens`  | When set |
| `gen_ai.response.id`         | Provider response id |
| `gen_ai.response.model`      | Provider-reported model |
| `gen_ai.response.finish_reasons` | Array of finish reasons |
| `gen_ai.usage.input_tokens`  | Prompt tokens — the whole input, cached tokens included, for every provider |
| `gen_ai.usage.output_tokens` | Completion tokens — the whole output, reasoning included |
| `gen_ai.usage.cache_read.input_tokens` | Input tokens served from the provider's prompt cache (when reported) |
| `gen_ai.usage.cache_creation.input_tokens` | Input tokens written to the prompt cache (Anthropic, Bedrock; when reported) |
| `gen_ai.usage.reasoning.output_tokens` | Output tokens spent on reasoning (OpenAI, Gemini; when reported) |
| `error.type`                 | `rate_limit_exceeded`, `authentication_error`, `timeout`, `http_<code>`, or the call's error code (`CONTEXT_WINDOW_EXCEEDED`, `NETWORK`, …). Never the error message |
| `server.address`, `server.port` | Host and port of the model endpoint |

iHub-specific span attributes:

| Attribute | Description |
| --- | --- |
| `app.id` | iHub app receiving the request |
| `user.hash` | Pseudonymised user (default `spans.userIdMode`); `user.id` only with `userIdMode: clear` |
| `gen_ai.conversation.id` | Chat session id, hashed unless `userIdMode` is `clear` |
| `ihub.aborted` | `true` when the user stopped the answer or the client went away. Not an error: the status stays unset and no duration is recorded |
| `conversation.is_follow_up` | True when the chat already had >2 messages |
| `conversation.message_count` | Length of the message array |
| `ihub.run.id` | The run the call belongs to (a chat turn, a scheduled run, an app turn of the OpenAI-compatible API, an app called through MCP or A2A) |
| `ihub.run.parent_id` | The run or call that started it (an app called through MCP or A2A: the caller's id) |
| `ihub.run.kind` | `chat` or `subagent` |
| `ihub.principal.id` | Whom the run acts as; hashed like `user.hash` (the same value for the same user), in clear text only with `userIdMode: clear`, left out with `off` |
| `ihub.agent.id` | The agent the run belongs to (not set until agents exist) |

The `ihub.run.id` and `ihub.run.kind` attributes are set for every model call of a run on the
run service. The others are set when they have a value: a chat has no `ihub.run.parent_id`,
`ihub.agent.id` is not set until agents exist, and `ihub.principal.id` is left out with
`userIdMode: off`. The span names are unchanged. The server's own log lines
written for a run carry the same ids as fields (`runId`, `parentRunId`, `kind`, `principalId`,
`agentId`, `chatId`, `modelId`), so the lines and the spans of one run can be found together.
`principalId` on a log line follows `spans.userIdMode` like `ihub.principal.id`: pseudonymised
(the same value as on the spans) by default, in clear text only with `clear`, and left out with
`off`. Pseudonymising needs the installation key: until it is loaded, the default mode leaves
`principalId` out, while `clear` writes it without a key. The same rule applies to a `principalId`
that the code writing the line sets itself.

## Metrics

The GenAI client inference metrics follow the OpenTelemetry GenAI semantic conventions
(`semantic-conventions-genai` v0.1.0):

- `gen_ai.client.inference.duration` - histogram (seconds) of a model call, from the request to
  the end of the response or the failure, retries included
- `gen_ai.client.inference.time_to_first_chunk` - histogram (seconds) from the start of a
  streamed model call to its first output chunk, retries included. Streamed calls only
- `gen_ai.client.inference.usage.input_tokens`, `gen_ai.client.inference.usage.output_tokens` -
  counters of the tokens used: **sum these for totals and cost**. When the provider reports them,
  `gen_ai.client.inference.usage.cache_read.input_tokens`,
  `gen_ai.client.inference.usage.cache_write.input_tokens` (prompt cache) and
  `gen_ai.client.inference.usage.reasoning.output_tokens` count subsets of the input and output
  tokens. The providers do not say which modality a token was, so `gen_ai.token.modality` is
  `unknown` (the reasoning counter has no modality)
- `gen_ai.client.inference.operation.input_tokens`,
  `gen_ai.client.inference.operation.output_tokens` - histograms of the tokens per call, for
  percentiles and outliers, not for totals. Every call is recorded, a failed one with `0`

A failed call carries `error.type` on the duration and the token histograms. A call the user
stopped records no duration; once the answer had started, its tokens are still counted.

The GenAI metrics carry `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model`,
`app.id`, `ihub.surface` (`chat`, `agent`, `workflow`, `task`, `api`, `magic`, `guardrail`, `redaction`, `system`) and
`server.address` (the host of the model endpoint, from the model config: one of two vLLM nodes
degrading shows up). They are recorded whether or not spans are on or sampled. On these metrics
`ihub.surface` is what [Usage reporting](usage-reporting.md) calls the surface of a model call: an
app run through the inference API counts as `chat` there, while its turn (`ihub.turns`) is
`api`.

Turns and tools:

- `ihub.turn.duration` - histogram (seconds) of a whole turn: every model call and tool round
  until the answer, as the user waited for it
- `ihub.turns` - counter of turns by `ihub.turn.outcome`: `ok`, `error`, `quota` (usage limit),
  `rate_limited`, `aborted` (the user stopped it), `empty` (no answer, question or result to
  show), `tool_degraded` (it answered, but a tool call failed). Both carry `ihub.surface`,
  `ihub.client.channel` and `app.id`. An MCP or A2A app call is a turn with surface `api` (its
  `invoke_agent` span carries `ihub.turn.kind=subagent`)
- `ihub.client.channel` - which client a turn came through: `web`, `office` (the Office add-in in
  Outlook, Word, Excel or PowerPoint; the server cannot tell the host apart), `browser_extension`,
  `teams`, `nextcloud`, `mcp`, `a2a`, `openai_proxy`, or `system` outside a request. Decided from
  the route and the OAuth client, never from a header the client sends. Also on `ihub.app.usage`
  and `ihub.stream.outcome`
- `ihub.tool.duration` - histogram (seconds) per tool call, by `tool.name` (a configured tool id;
  `mcp` / `a2a` for tools a remote system reports at runtime, `unknown` for a tool the app does
  not offer), `tool.origin` and `tool.outcome`

Workflows:

- `ihub.workflow.executions` + `ihub.workflow.duration` - execution segments by
  `ihub.workflow.outcome` (`completed`, `failed`, `cancelled`, `paused` = waits for a human,
  `interrupted` = the server stopped or another process took over, and the run goes on) and
  `ihub.workflow.started_by` (`person`, `schedule`, `webhook`, `mail`, `mcp`, `a2a`, `api` = a
  program with its own credentials, `test` = a test from the workflow editor, `other`; only for
  step-based workflows). Every end of a run counts once. A run that ends while it waits counts
  without a duration. Per process: sum across workers
- `ihub.workflow.starts` - runs that started, by `ihub.workflow.started_by`. A run counts once,
  however often it pauses. Tests from the editor are `test`
- `ihub.workflow.saves` - workflows created or changed, by `ihub.workflow.scope` (`personal`,
  `admin`), `ihub.workflow.save` (`created`, `changed`) and `ihub.workflow.built_by`: `chat` (with
  the conversation in the editor), `list` (by hand), `converted` (from an old workflow), `plan`
  (from an agent's plan), `copy` (a duplicate) or `other` (an upload, a program). No workflow or
  person is a label
- `ihub.workflow.abandoned` - runs that ended while they waited for a person, by
  `ihub.workflow.started_by`. An answer that declines a plan is an answer, so it does not count.
  How long runs wait for an answer is `ihub.hitl.wait.duration`
- `ihub.workflow.node.duration` - per node or step attempt, by `ihub.workflow.node.type` (the step
  kind, such as `agent-step` or `for-each`) and `ihub.workflow.outcome` (`ok`, `error`,
  `cancelled` = the run was stopped while it ran). A step that asks a person ends as `ok` once it
  has asked
- `ihub.workflow.input_sources` - files a run reads from elsewhere when it starts (a project, a
  project document, an iFinder document, a connected storage), by `ihub.workflow.input_source`
  (`project`, `project-item`, `ifinder-document`, `nextcloud`, `office365`, `google-drive`,
  `other`) and `ihub.workflow.input_outcome` (`read`, `forbidden`, `gone`, `invalid`, `failed`)
- `ihub.workflow.trigger.fires` - schedules, webhooks and new mails that tried to start a run, by
  `ihub.workflow.trigger_kind` (`schedule`, `webhook`, `mail`, `other`) and `ihub.workflow.trigger_outcome`
  (`started`, `held` = unattended runs are paused, `paused` = the trigger is paused, `skipped`,
  `failed`). No workflow, trigger or owner is a label.
- `ihub.workflow.mail_check.duration` - looks into a mailbox for new mail that starts a workflow, by
  `ihub.workflow.mail_check_outcome` (`ok`, `skipped` = paused, `not_connected` = the owner has to
  connect Outlook mail again, `no_access`, `unavailable`). No mailbox, workflow or owner is a label.
- `ihub.workflow.webhook.rejections` - webhook calls that started nothing, by
  `ihub.workflow.webhook_rejection` (`not_found`, `no_secret`, `malformed`, `stale` = too old,
  `bad_signature`, `bad_body`, `too_large`, `replayed` = taken before, `busy`, `rate_limited`,
  `paused`, `other`)
- `ihub.task.webhook.calls` - calls of the webhook of a scheduled task that runs as an agent with
  its own identity, by `ihub.task_webhook.outcome`: `accepted` (a run was queued), `completed` (a
  delivery that stopped half-way was finished), or why nothing started (`malformed`,
  `bad_signature`, `stale`, `replayed`, `not_found`, `inactive`, `busy`, `too_large`,
  `rate_limited`, `other`). No task, webhook, agent or caller is a label.
- `ihub.agent.learning.passes` - passes of an agent's learning job (feature `agentLearning`), by
  `ihub.agent_learning.outcome` (`proposed`, `nothing_found`, `no_runs`, `failed`, `other`) and
  `ihub.agent_learning.trigger` (`schedule`, `owner`, `other`); `ihub.agent.learning.duration`
  (seconds) with the same labels. Each pass has the span `agent_learning.pass`, a root span for
  the daily job. No agent, person or lesson text is a label or attribute.
- `ihub.agent.learning.checks` - checks of a proposed lesson against earlier runs, by
  `ihub.agent_learning.check_outcome` (`better`, `same`, `worse`, `not_possible`, `failed`,
  `other`) and `ihub.agent_learning.check_trigger` (`proposal`, `owner`, `other`);
  `ihub.agent.learning.check_duration` (seconds) with the same labels. Each check has the span
  `agent_learning.check`. The answers and the grader's reasons are never on a span or metric.
- `ihub.agent.changes` - entries of the record of what agents changed, by
  `ihub.agent_change.outcome` (`recorded`, `failed` = the entry could not be written; the run goes
  on). Alert on `failed`: the record has a gap then. No agent, person, tool or system is a label.
- `ihub.agent.problems` - problems of agents that began, by `ihub.agent_problem.kind`
  (`not_moving`, `blocked`, `failing`, `circling`, `waiting`, `silent`). One count per agent and
  kind until the problem is solved. **Admin → Agents** names the agents; no agent is a label.
- `ihub.agent.owner_changes` - agents that lost or changed their owner, by
  `ihub.agent_owner.change` (`left` = the owner's account was deleted, `transferred` = given to a new
  owner by an administrator, `handed_over` = by the owner, `provided` = made a provided agent). The
  daily job that deletes agents without an owner after 30 days has the root span
  `agent_ownerless.sweep` with `ihub.agent_ownerless.count`, `.deleted` and `.failed`. It counts each
  deleted agent in `ihub.retention.deleted` as the kind `agent`. No agent or person is a label.
- The daily job that deletes personal workflows without an owner after 30 days has the root span
  `user_workflow_ownerless.sweep` with `ihub.user_workflow_ownerless.count`, `.deleted` and
  `.failed`. It counts each deleted workflow in `ihub.retention.deleted` as the kind
  `user_workflow`. No workflow or person is a label.
- `ihub.agent.runs.waiting` - runs of agents that wait for a person, by `ihub.agent_wait.state`
  (`within`, `overdue` = longer than `agents.attention.waitingHours`). Reported every 10 minutes by
  the one process that holds the scheduler lock: use the maximum across workers. The check that
  counts them has the root span `agent_health.check`.
- `ihub.scheduled_task.model_waits` - scheduled runs whose model does not answer, by
  `ihub.model_wait.outcome` (`waiting` = began to wait, `started` = the model answered,
  `expired` = it did not in time, `superseded` = a newer run took its place). Alert on `expired`:
  add a backup model, or wait longer. The short questions to a model that is down are LLM calls of
  their own, at most one per model and minute. No model, task or agent is a label.
- `ihub.scheduled_task.outage_restarts` - runs an administrator started again after an outage, by
  `ihub.outage_restart.outcome` (`started`, or why a run was left out: `may_have_changed`,
  `newer_run`, `later_success`, `already_restarted`, `not_active`, `busy`). The restart is in the
  audit log too.
- `ihub.agent.changes.cleanup.duration` - how long one daily cleanup of that record took (seconds),
  by `ihub.agent_change.cleanup_outcome` (`ok`, `failed`, `other`). Alert on `failed`: entries stay
  longer than `agents.changeRetentionDays` then. Each cleanup has the root span
  `agent_changes.cleanup`.
- `ihub.agent.chat_index.completions` - completions of the per-person copy of an agent's chat
  list, by `ihub.agent_chat_index.outcome` (`completed`, `incomplete`: a document was unreadable
  or a copy failed meanwhile, so lists keep reading the whole index; `failed`, `other`);
  `ihub.agent.chat_index.duration` (seconds) with the same label. Each completion runs in the
  background and has the root span `agent_chats.complete_person_index`. No agent, person or
  chat is a label or attribute.
- `ihub.hitl.wait.duration` - how long a workflow waited for a human decision before it resumed
  (for step-based workflows also across a restart; for the old format a restart in between loses
  the measurement)

Users:

- `ihub.user_cleanup.runs` + `ihub.user_cleanup.duration` - cleanups after a deleted user, by
  `ihub.user_cleanup.outcome` (`completed`, `failed` = a step failed and runs again at the next
  start, `skipped` = the user exists again) and `ihub.user_cleanup.trigger` (`delete`, `retry` at a
  start). Which step failed is in the audit log (resource `user`) and the server log, never a label

Runs that wait to start or to continue (the run executor: scheduled runs, and chat turns while
`platform.runs.chatJobs` is on, the default):

- `ihub.chat_events` - counter of the events that wait for a chat (a message sent into a running
  answer), by `ihub.chat_event.type` (`steer`, `followup`, `delegate.report`,
  `goal.continue`, `trigger`, `handoff`, `notice`) and `ihub.chat_event.outcome`: `created` (stored), `apply` (read at a step), `fire`
  (sent as the next turn), `cancel` (removed by its owner or by chat retention), `drop` (expired,
  stopped or not taken), `lost` (a decision that came after another one) and `integrity` (a
  stored record that does not verify; it is never applied). A steady `integrity` count means
  records were edited outside iHub or the installation key was replaced.
- `ihub.subagents.started` - counter of the sub-agents a `delegate` call started, by
  `ihub.subagent.mode`: `wait` (the answer waits for the report) or `background` (it goes on after
  the answer).
- `ihub.subagents.questions_refused` - counter of the questions of a sub-agent that iHub did not
  show, and of the answers it did not pass on, by `ihub.subagent.question_refusal`: `secret` (the
  question asked for a password, a key or a code) and `answer_secret` (the answer held a secret of
  the installation). The count says how often the checks matched, not why: a harmless question
  that names a password counts too. A steady count is a reason to look at the audit entries.
- `ihub.subagents.refused` - counter of the `delegate` calls that started no sub-agent, by
  `ihub.subagent.refusal`: `per_answer`, `per_answer_tokens`, `per_user`, `per_model` and `installation` (a limit was reached), `level_off` (the app
  may not delegate), `background_not_allowed`, `background_outside_content` (the answer had read
  content from outside iHub, so no sub-agent could continue in the background), `task_rejected`, `duplicate_task`,
  `file_not_allowed`, `agent_paused`, `depth` (a sub-agent asked for one of its own) and
  `unavailable`. A high share of `per_user` means the limit per user is too low for the load, or a
  model starts too many.
- `ihub.subagents.ended` - counter of the sub-agents that ended, by `ihub.subagent.state`
  (`completed`, `time`, `rounds`, `tokens`, `stopped`, `failed`) and `ihub.subagent.mode`. A rising
  share of `time` or `failed` needs a look at the model and the time limit.
- `ihub.subagents.duration` - histogram in seconds of how long a sub-agent ran, with the same two
  labels.
- `ihub.notifications` - counter of the notifications of the notification center, by
  `ihub.notification.kind` (`run.finished`, `run.failed`, `workflow.finished`, `workflow.failed`,
  `subagent.reported`, `followup.woke`, `notice`, `chat.answered`, `share.received`,
  `project.added`, `project.documents_changed`, `project.default_app_changed`, `review.requested`, `review.approved`,
  `review.rejected`, `agent.problem`) and
  `ihub.notification.outcome`: `created`, `duplicate` (another worker already told the person about
  the same event), `muted` (the person muted the task, chat or project), `disabled` (the feature is
  off), `invalid` (a producer sent a malformed notification: a bug) and `error` (storage failed; the
  run that caused it is not affected). A steady `error` or `invalid` count needs a look.
- `ihub.notifications.source.errors` - counter of failed reads of another system for the
  notification center, by `ihub.notification.source` (`ifinder`: its announcements) and
  `ihub.notification.reason` (`timeout`, `network`, `unauthorized`, `status`, `invalid_body`,
  `no_token`). The list is shown without that source. A steady count means iFinder's
  notification API is down or refuses iHub's tokens.
- `ihub.run_job.events` - counter by `ihub.run_job.event` (`admitted`, `refused` over the queue
  quota, `claimed`, `done`, `failed`, `cancelled`, `waiting`, `interrupted` = settled after the
  process that held the run ended, without continuing it, `recovered` = a claim that stopped
  before its create, put back in the queue by the sweep, `slot_freed` = a slot nobody held,
  `released` = put back in the queue at a shutdown, `picked_up` = continued after a restart from
  its journal, `taken_over` = continued by another process after its process showed no sign of
  life for `takeoverMs`, `lease_lost` = a process found at its next step that another one continued
  its run, and stopped, `stale_call` = such a process had a model call out since its last check,
  which may have run beside the new process's call, `parked` = still running when the drain time
  of a pause of unattended runs ended, put back in the queue) and `run.kind` (`scheduled`, `chat`,
  `workflow`).
  Which run and whose is in the server log, never a label
- `ihub.run_job.sweep.duration` - duration of one sweep over the admission records (every 30 s in
  every server process), by `ihub.run_job.sweep.outcome` (`ok`, `failed`)
- `ihub.run_job.queued.duration` - how long a run waited in the queue before a process claimed it
  (from its admission, from its wake after an approval, or from when it was put back at a shutdown
  or by the sweep; its earlier run time is not counted), by `run.kind`
- `ihub.run_job.stuck` - gauge: running runs of other processes whose sign of life stood still for
  `takeoverMs` at the last sweep of this process (they are taken over); above 0 for longer than a
  sweep means takeovers fail
- `ihub.run_job.unattended_paused` - gauge: 1 while an administrator has paused unattended runs
  (`POST /api/admin/runs/_pause-unattended`, see [Background runs](background-runs.md)), 0
  otherwise, as this process last read the pause. A 1 that stays after an upgrade means nothing
  scheduled runs. Who paused and resumed is in the audit log, never on a metric

Document translation (see [Document translation](document-translation.md)):

- `ihub.translation.duration` - histogram (seconds) of one run of a translation, by
  `ihub.translation.format` (`pptx`) and `ihub.translation.outcome` (`done`, `failed`,
  `cancelled`, `paused`: a usage limit stopped it and it can go on)
- `ihub.translation.segments` - counter of the texts in finished translations, by format
- `ihub.translation.findings` - counter of what the checks found in finished translations, by
  format and `ihub.translation.finding` (`numbersDiffer`, `untranslated`, `textOffSlide`, …). A
  sudden rise of `untranslated` means the model no longer follows the instructions

Each scheduled run keeps its own trace (`scheduled_task.run`); a run settled as interrupted logs a
warning with its run id.

Capacity and dependencies:

- `ihub.llm.requests.inflight` - up-down counter of model calls in progress, by
  `gen_ai.provider.name`
- `ihub.llm.requests.queued` - up-down counter of model calls waiting for a concurrency slot of
  their model (`concurrency` in the model config), by `gen_ai.request.model`. Rising before the
  provider answers 429 means saturation
- `ihub.outbound.request.duration` - histogram (seconds, until the response headers) of every
  outbound request through `httpFetch`, by `ihub.dependency.kind` (`llm`, `ifinder`, `iassistant`,
  `idp`, `search`, `web`, `integration`, `watermark` (text watermark detection at the model image
  or a Model Gateway), `tool_hook` (an admin's tool hook), `guardrail` (a guardrail's check service), `ocr` (an OCR service), `pdf_conversion` (the
  [PDF preview](pdf-preview.md)), …, `other`) and `error.type` (`http_<status>`, `tls`,
  `connection_refused`, `dns`, `timeout`, `network`). Requests to the S3 blob storage are kind
  `storage`. For an object read the measurement ends at the response headers: a body that stalls
  or breaks after them fails the blob call, not this measurement. A listing includes its XML body. Their `error.type` is the lower-case operator code of
  `npm run storage:check` (`s3_access_denied`, `s3_endpoint_unreachable`, …). An object that is
  asked for and absent is no failure
- `ihub.outbound.tls.errors` - counter of TLS handshake failures by dependency kind: a private CA
  that rotated, a proxy that intercepts
- `ihub.dependency.up` - gauge, 1 when the last outbound request of a dependency kind got a
  response below 500, 0 when it failed. Per process: `min` across workers
- `ihub.storage.filesystem.usage` / `.limit` - gauges (bytes) of the volume behind each storage
  location, by `ihub.storage.mount` (`contents`, `data`, `uploads`, `logs`, `temp`), measured
  every minute. Same on every worker: `max`
- `ihub.lock.wait.duration` - histogram (seconds) of waits for a file lock before a write
- `ihub.clusterbus.timeouts` - counter of cross-worker requests that got no answer in time, by
  `clusterbus.operation` (`request`, `gather`)

Security:

- `ihub.auth.events` - now also for OIDC, NTLM, Teams (`login_success`, `login_failure`) and
  proxy authentication (`token_validated`; `token_invalid` for a JWT no provider accepts,
  `login_failure` for a user the platform refuses), and the tokens the iFinder search page
  gets (`auth.provider` `ifinder`, `token_issued` / `token_issue_failed`, and `token_denied` when the user's groups do not
  grant iFinder), and a local user changing their own password (`password_change`, and
  `password_change_failure` for a wrong current password or a locked account). `auth.provider`
  and `auth.event` are closed sets; anything else is `other`
- `ihub.security.events` - counter by `security.event`: `login_failure`, `admin_config_change`,
  `content_capture_change`, `permission_change` (also an agent allowed to act without asking, or
  that withdrawn), `user_change`, `api_key_change`,
  `oauth_client_change`, `oauth_grant`, `oauth_revoke`, `tool_approval_denied`, `access_refused`
  (an app or tool call the run service, the tool runner or the MCP/A2A gateway refused, or a Jira
  action the settings of its project do not allow),
  `bulk_export`, `share_created`, `job_integrity` (a stored run record that does not verify),
  `integration_not_granted`, `cross_origin_refused`, `jira_attachment_address_refused`,
  `admin_content_read` (a member of the Governance group read another person's chat or run),
  `tool_parked` (a call of a tainted run nobody watches that the taint gate held: either waiting
  for a person's approval, or refused because nobody could be asked; both audited as a failed
  `execute` with the code `TOOL_PARKED`, the entry's `asked` saying which), `tool_denied` (a
  tool call an admin's rule or tool hook refused; audited as `execute` on the resource `tool`
  with the rule's pattern or the hook's id). Derived
  from the audit log entries (and the tool approval answer, and the refusal of a call);
  `integration_not_granted` counts a request of a user whose groups do not grant iFinder (the
  iFinder browser routes, adding or changing an iFinder project item, writing to a smart
  collection); `cross_origin_refused` counts a request to the iFinder browser routes
  (`/api/integrations/ifinder/profiles…`) or a batch add of project items (`POST …/items` with
  `{ items }`, user and admin route) from an origin that is neither iHub's own nor one the CORS
  allow-list names (a `*` names none). Reading a project that holds iFinder items
  is not counted: such a reader sees the items as unavailable on every turn.
  `jira_attachment_address_refused` counts a Jira attachment whose bytes Jira placed outside the
  user's Jira site: iHub did not send the user's token there (the attachment proxy and the
  `jira_getAttachment` tool; audited as a failed `read` of the integration `jira`, the server log
  names the host only). `guardrail_mode_change` counts an admin switching a content guardrail
  between observing and acting (warn or block, on or off); `guardrail_secret_hit` a key or
  password of this installation found in a message or an answer. Reserved for the warning dialog of
  a later version, not counted yet: `guardrail_confirmation_refused` a confirmation of a guardrail
  warning that was expired, forged or for other content, and `guardrail_overridden` a person
  sending a message despite a guardrail. Who and what is in the audit log, never on the metric

iHub product counters & gauges:

- `ihub.app.usage` - per app request counter
- `ihub.errors` - errors by type and context (`llm_call`, `inference_api`, ...)
- `ihub.conversations` - chat messages with the `conversation.is_follow_up` dimension
- `ihub.active.users` - **observable gauge**, distinct users active in the rolling
  window (default 5 min). In cluster mode this is the union across the workers of
  the pod (each user counted once), not one worker's share. Every worker reports the
  same pod-wide value, so aggregate with `max` per pod, never `sum`
- `ihub.active.chats` - **observable gauge**, distinct chats active in the rolling
  window, counted across workers the same way
- `ihub.projects.active` + `ihub.projects.active.chars` - **observable gauges**, the
  working set of projects: distinct projects used by a chat turn or a knowledge tool
  within the last 5, 15 or 60 minutes (`window.minutes` label), and the text
  characters they hold. The characters times about 4.5 bytes is the index memory the
  working set needs, which is what the knowledge index cache has to hold. In cluster
  mode both are the **union** over the workers (a project used on three workers is
  one project), refreshed about every 10 seconds
- `ihub.retention.deleted` - counter of what the retention sweeps deleted, by
  `ihub.retention.kind` (`chat`, `original_file`, `notification`, `announcement`, `agent`: an agent
  without an owner, `user_workflow`: a personal workflow without an owner, `agent_change`: a day of
  an agent's change record) and `ihub.retention.rule`
  (`age`, `count`, `temporary`). A chat counts once with everything it takes along; an original file counts
  when its original is discarded and its text kept. Per process: sum across workers
- `ihub.agents.end_questions` - counter of the questions how the task of an agent ended, asked when
  its answer did not say it or stood next to `finish_run`, by `ihub.agent.end_state` (`done`, `no_change`, `blocked`,
  `needs_attention`, `failed`: no usable reply; the end the agent named itself stays, and without one the task counts as done). Per process: sum across
  workers
- `ihub.case_files` - counter of the [case files](case-files.md) made of a run, by
  `ihub.case_file.content` (`none`, `masked`) and `ihub.case_file.reader` (`owner`, `admin`).
  A file counts when iHub builds it, also for the preview. Per process: sum across workers
- `ihub.chat_export.duration` - histogram (seconds) of the runs of an [export of chats](chat-export.md),
  by `ihub.chat_export.scope` (`all`, `person`, `own`: people's own chats) and `ihub.chat_export.outcome` (`done`, `failed`,
  `cancelled`: stopped by a person). An export that goes on after a restart is one run more. The span
  is `export_chats`, with the scope and, on a failure, `error.type`. Per process: sum across workers
- `ihub.chat_export.downloads` - counter of downloaded files of such exports, by
  `ihub.chat_export.scope`. Per process: sum across workers
- `ihub.governance.accesses` - counter of the [accesses](governance.md#read-the-chats-of-a-person) of
  members of Governance to a person's chats, by `ihub.governance.access.event` (`opened`, `ended`: by
  a member, `expired`: by itself). Per process: sum across workers
- `ihub.agents.goal.checks` - counter of the goal checks of agent runs that work until done
  (**Admin → Features → Work Until Done**, `goalRuns`), by `ihub.goal.verdict` (`not_met`, `met`,
  `impossible`, `failed`: the check got no usable verdict). Per process: sum across workers
- `ihub.agents.goal.runs` - counter of how the goal of such a run ended, by `ihub.goal.outcome`
  (`met`, `impossible`, `not_met`: the checks ran out, `no_progress`, `failed`, `handed_back`:
  the agent ended the run itself as blocked or needing attention, `budget_tokens`,
  `budget_time`, `budget_rounds`: the run reached a limit of `runs.autonomous`). A
  rising share of `no_progress` and `not_met` says the agents' goals are vague or their tools
  too weak. The check's own model call is recorded like every call of the model client.
  Per process: sum across workers
- `ihub.workflow.plan.amends` - counter of the changes of the plan of runs that write their own
  plan, by `ihub.plan.outcome` (`stored`: a new revision, `repeated`: the same call again,
  `unchanged`: the plan equals the last revision, or the refusal: `locked`, `limit`, `invalid`,
  `immutable`, `conflict`). A rising share of `invalid` and `immutable` says the model writes poor
  plans; `conflict` says two changes raced. Per process: sum across workers
- `ihub.projects.items.linked` - counter of items added to a project, by `ihub.item.kind`
  (`ifinder-document`, `ifinder-query`, `page`, `other`), `ihub.item.origin` (`single` for the
  user route, `admin` for the admin route and its batch, `batch` for the batch add of the user
  route; `empty_state` and `edit_search` come with the iFinder browser), `ihub.item.outcome` (`added`, `already_member`, `skipped_quota`,
  `skipped_scope`, `skipped_not_found`, `invalid`) and `ihub.item.count_bucket` (`1`, `2-5`,
  `6-20`, `21+`, the size of the request). A batch adds the number of its entries with each
  outcome, so the counter counts documents, not requests. A refusal that says nothing about the item (a lock timeout, a refused grant) is
  not counted. File uploads are counted by `ihub.upload.requests`
- `ihub.projects.items.unreadable` - counter of reads of project items that could not be
  served, by `ihub.item.kind` (`ifinder-document`, `ifinder-query`, `page`, `other` for a link)
  and `ihub.item.unreadable_reason`: `not_granted` (the reader's groups do not grant iFinder),
  `forbidden` (iFinder or the page refused, or no signed-in reader), `gone` (iFinder answered 404,
  the page or a link's original no longer exists), `scope` (a stored search profile the reader
  may not use), `timeout`, `failed` (any other failure). It counts the reads of a chat, of the
  project page and of an admin; a link whose original is gone or closed to the reader is counted
  too. It does not count the reads of a size estimate (each estimate reads every item again), an
  item that is not ready yet, a stored text that cannot be read, a link to a link, or an item of an
  unknown kind. A saved search that finds nothing is not unreadable
- `ihub.guardrail.checks` + `ihub.guardrail.duration` - counter and histogram (seconds) of the
  content guardrail checks (`contents/config/guardrails.json`), one per guardrail and request or answer, by
  `guardrail.stage` (`input`, `output`, `toolArguments`, `toolResult`), `guardrail.detector` (`builtin`, `regex`, `wordlist`,
  `secrets`, `webhook`, `entities`, `mixed` when several fired, `none` when nothing did), `guardrail.outcome` (`pass`,
  `hit`, `error`, `timeout`) and `guardrail.action` (`pass`, `observe`, `mask`, `warn`, `block`). The
  histogram carries the stage and, for a failed check, `error.type`. The guardrail id is not a
  label: admins name guardrails. What was found is in the guardrail events
  (`contents/data/guardrail-events/`) as kinds and counts, never the text. A request of 256 KB or
  more is checked in the guardrail check thread; its `guardrail input` span then has
  `ihub.guardrail.thread: true` and a child span `guardrail check_thread`, and a failed thread logs
  a warning and is checked on the event loop
- `ihub.guardrail.masked` - counter of the values that a guardrail with the action `mask`
  replaced by placeholders in a model call that was sent (the provider answered), by `guardrail.stage` (`input`), or in the
  arguments of a call to a tool outside iHub (`toolArguments`, counted when the call is masked). A value counts once
  per call however often it occurs. The metric carries neither values nor placeholders. The chat
  and, with run-log recording on, the run log keep the original messages, masked values included
- `ihub.guardrail.webhook.calls` - counter of the calls of a guardrail's check service (a
  detector of type `webhook`), by `guardrail.webhook_outcome`: `allow`, `flag`, `error`, `timeout`,
  or `circuit_open` when the service was skipped after 5 failures within a minute. Each call is a
  CLIENT span `guardrail_webhook` with `ihub.guardrail.stage`, and an
  `ihub.outbound.request.duration` entry with `ihub.dependency.kind` `guardrail`. The text, the
  address and the guardrail id are on none of them
- Each call of an NER service or analyzer that an entity model uses is a CLIENT span
  `guardrail_entity_service` with `ihub.guardrail.entity_protocol` (`pooling` or `presidio`) and,
  when it fails, `error.type`, and an `ihub.outbound.request.duration` entry with
  `ihub.dependency.kind` `other`. The text and the address are on neither
- `ihub.guardrail.model_check.calls` - counter of the model checks of a guardrail (a detector of
  type `modelCheck`, #4435), by `guardrail.stage` (`input`, `output`, `toolResult`) and
  `guardrail.model_check_outcome`: `allow`, `flag`, `timeout`, `unparseable` (the model gave no
  valid verdict), `unavailable` (the checking model is missing, off or cannot answer in JSON),
  `refused` (a guardrail of the checking model refused the call) or `error`. The checking model's
  own call is an ordinary model call with `ihub.surface` `guardrail`
- `ihub.guardrail.model_check.duration` - histogram (seconds) from the start of a model check to
  its verdict, with the same labels. On messages it runs beside the model call; a tool result waits
  for it. The text, the rule, the checking model's answer and the guardrail id are on no metric,
  span or log line
- `ihub.guardrail.model_check.wait` - histogram (seconds) of how long a model check that blocks
  held the answer back: from the moment the answer had to wait (a tool call, the end of the
  answer, or its start with `hold`) to the verdict. By `guardrail.stage` (`input`, `output`) and
  `guardrail.timing`: `interrupt` (the answer streamed while checked) or `hold` (nothing was shown
  before the verdict)
- `ihub.guardrail.entities.detections` - counter of the texts a guardrail had an entity model
  read (a detector of type `entities`), by `guardrail.entity_outcome`: `ok`, `cached` (read before,
  answered from the 30-minute cache), `error`, `timeout` (longer than the detector's time limit)
  or `unavailable` (the model is not installed). Each failure counts for the guardrail's
  `onError`
- `ihub.guardrail.entities.wait` - histogram (seconds) of the time a text waited for the entity
  model thread, by `guardrail.entity_priority`: `interactive` (chats and tools) or `batch`
  (evaluation runs and loading a model ahead of use). Chats and tools go first
- `ihub.guardrail.entities.load` - histogram (seconds) of loading an entity model into the model
  thread, with `error.type` (`MODEL_INVALID`, `MODEL_CHANGED`, `THREAD_TIMEOUT`, `THREAD_ERROR`,
  `THREAD_EXIT`, `DETECT_FAILED`, `other`) when it failed
- `ihub.guardrail.entities.queue` - gauge of the texts waiting for the entity model thread, per
  process. It stays near 0; a rising value means the model is too slow for the traffic
- `ihub.guardrail.entities.install` - histogram (seconds) of installing the files of an entity
  model from the catalogue (**Admin → Models**, **Install files**), with `error.type` (`CHECKSUM_MISMATCH`,
  `SIZE_MISMATCH`, `DOWNLOAD_FAILED`, `WRITE_FAILED`) when it failed. The download is an
  `ihub.outbound.request.duration` entry with `ihub.dependency.kind` `guardrail`. The audit log
  has who installed the files of a model (`entityModelFiles`, `create`); deleting the model is the
  `model` entry of the Models page. No text, model
  output or guardrail id is on any of these
- `ihub.guardrail.thread.jobs` + `ihub.guardrail.thread.duration` - counter and histogram
  (seconds, from hand-over until it settled, waiting included) of the requests checked in the guardrail
  check thread, by `guardrail.thread_outcome`: `ok`, `error` (the check failed in the thread),
  `thread_ended`, `timeout` (the thread answered no job for 30 s and is stopped), `queue_full` (32 waiting)
  or `cancelled` (the caller gave up). Every outcome but `ok` and `cancelled` was checked on the
  event loop instead, so a rising rate of them means checks hold up other requests again
- `ihub.guardrail.browser.events` - counter of the reports of the browser check of the content
  guardrails (`POST /api/guardrails/browser-events`), by `guardrail.browser_event`
  (`browser_would_warn`: a guardrail in test mode would have warned; `masked_in_browser`: the person
  chose **Send masked**; `edited`: the person chose **Edit message** after a warning; neither says
  that the message was then sent or changed) and `guardrail.action`
  (the guardrail's action; `observe` for test mode). Kinds and counts go to the guardrail events,
  never text
- `ihub.guardrail.browser.model.reports` - counter of what became of the entity model of the browser
  check, as browsers report it, by `guardrail.browser_model_outcome` (`loaded`, `failed`, `skipped`,
  or `late`: a message was sent before the model had read it) and `guardrail.browser_model_reason`
  (`none`, `unsupported`, `device`, `save_data`, `network`, `integrity`: a file with another
  SHA-256, `runtime`). A rising rate of `failed` means names are no longer found while typing; many
  `late` mean the model loads or reads too slowly for your devices
- `ihub.guardrail.browser.model.load_duration` - histogram (seconds) of the time a browser took to
  load that model, download included
- `ihub.guardrail_eval.runs` + `ihub.guardrail_eval.duration` - counter and histogram (seconds) of
  the guardrail evaluation runs an admin started (**Admin → Platform → Guardrails → Evaluation**), by
  `guardrail_eval.outcome` (`done`, `failed`, `cancelled`, `interrupted`: the worker stopped while
  it ran). Each run has a root span `guardrail_eval.run` with `guardrail_eval.entries`,
  `guardrail_eval.detectors` and `guardrail_eval.outcome`, and a child span
  `guardrail_eval.detect {detector}` per detector; an entity detector's span also has
  `guardrail_eval.runtime` (`native-gpu`, `native-cpu`, `wasm` or `service`). The buckets reach
  one hour, because a run over a large set takes minutes. No set id, guardrail id or text is a label or an
  attribute. An evaluation never counts in `ihub.guardrail.checks` and writes no guardrail event
- `ihub.guardrail_eval.detector.duration` - histogram (seconds) of the time one detector of an
  evaluation run took over the whole set, by `guardrail.detector` (`builtin`, `regex`, `wordlist`,
  `guardrail` for a whole guardrail, `entities`) and `error.type` when it failed on some texts
- `ihub.redaction.jobs` - counter of the jobs of the redaction app ([Redact a Document](redaction.md)),
  by `redaction.outcome` (`ready`, `failed`, `rejected`: refused at upload, `deleted`, `expired`) and
  `redaction.format` (`text`, `pdf`, `docx`, `other`). The upload itself counts in
  `ihub.upload.requests` with `upload.kind: redaction`
- `ihub.redaction.duration` - histogram (seconds) of a job's stages, by `redaction.stage`
  (`analyse`, `apply`), `redaction.format` and `error.type` (`verify_failed`: the check found a
  redacted value in the result; `error`). The stages have the spans `redaction.analyse`,
  `redaction.apply` and `redaction.verify`. No file name, value, user or job id is a label or an
  attribute
- `ihub.routing.decisions` + `ihub.routing.duration` - counter and histogram (seconds) of automatic
  model routing (`contents/config/modelRouting.json`, issue #2900). In observe mode each sent chat
  turn of an app in observe is counted once, after the turn moved on, by `routing.mode`
  (`observe`), `routing.outcome` (`would_pass`: the turn's model is cleared for the turn's level;
  `would_reroute`: another permitted model is; `would_refuse`: none is) and `routing.level_rank`
  (the level's position in the policy, `0` = lowest; never the admin's level name). In route mode
  each message sent with "Automatisch" is counted once with `routing.mode` `route` and
  `routing.outcome` `routed` (a model was picked), `kept` (the chat stayed on its model) or
  `refused` (no model is cleared; the message was refused). In enforce mode a message sent with a
  model picked by hand is counted with `routing.mode` `enforce` and `routing.outcome` `passed` (the
  model is cleared), `overridden` (an expert sent it anyway), `dismissed` (soft rules were set
  aside), `confirmed` (the person confirmed under `warn`), `rerouted` (a cleared model answered),
  `blocked` (the message was refused with its ways out), `approved` (an administrator approved the
  model for the chat) or `refused` (`reroute` found no cleared model). Each `overridden`,
  `dismissed` and `confirmed` message also writes an audit entry (resource `modelRouting`). The histogram
  carries `routing.stage` (`sensitivity`, or `judge` for the time the routing judge took). Each check has a span `assess_sensitivity` with
  `ihub.routing.outcome`, `ihub.routing.level_rank`, `ihub.routing.rules` (the ids of the rules that
  matched), `ihub.routing.eligible_count`, `ihub.routing.dropped_clearance`,
  `ihub.routing.detector_error` and `ihub.routing.truncated`. No text, value or person is a label
  or an attribute
- `ihub.routing.routes` - counter of the messages sent with "Automatisch" that got a model, by
  `routing.route_source`: `pattern` (a route's pattern matched), `judge` (the judge named a route)
  or `default` (the default route). The route's id is the admin's and never a label
- `ihub.routing.judge.calls` - counter of the calls of the routing judge, by
  `routing.judge_status`: `ok` (it named a route), `other` (no route fits), `timeout`, `error`, or
  `skipped` (the judge is on but its model is missing, switched off or not cleared for the highest
  level). Alert on a rising share of `timeout` and `error`: those messages take the default route.
  The call itself is a model call with purpose `routing-judge` and its own span
- `ihub.routing.reviews` - counter of the approval requests of enforce mode, by
  `routing.review_outcome`: `requested`, `approved`, `rejected` or `withdrawn`; decisions also carry
  `routing.decided_as`: `admin`, or `reviewer` for a member of a reviewer group. A growing gap
  between `requested` and the decisions means requests wait; many `approved` for one model suggest
  clearing it higher. Each step is also an audit entry (resource `modelRouting`), as is each time
  someone opens the shared chat or downloads a file; reads and decisions record `actingAs` (`admin` or `reviewer`)
- `ihub.routing.detector_errors` - counter of the turns whose sensitivity check failed; such a turn
  counts at least at the policy's `unsure.detectorError` level (an app or group minimum can raise
  it further). A rising count means the checks are broken
- `ihub.model.failovers` - counter of model calls that failed for load or an outage before
  anything was written (#4516), by `gen_ai.request.model` (the model that failed),
  `failover.reason` (`rate_limit`, `overloaded`, `unavailable`, `timeout`, `circuit`) and
  `failover.outcome` (`switched`: another model took over on its own; `offered`: the chat offered
  another model; `no_candidate`: no model may take over). Alert when one model fails over more than
  a few times an hour
- `ihub.model.lookup_decisions` - counter of the decisions whether to search the web before an answer
  ([Decide first whether to search](models.md#decide-first-whether-to-search)), by
  `gen_ai.request.model` and `lookup.decision` (`search`, `direct`: no search needed; `failed`: no
  decision, the answer went on without). The decision is a model call with purpose
  `search-decision` and its own span. Many `failed` mean that the model's server is overloaded or does
  not accept a forced tool call: turn the setting off for that model
- `ihub.model.circuit_open` - gauge, `1` per `gen_ai.request.model` while the model is skipped
  after failing `failover.circuit.failures` times within `failover.circuit.windowSeconds`. The
  worker processes share every failure over the cluster bus and so skip the same models: aggregate
  with max across workers per model, not sum. Alert rule `IHubModelFailingOver` and the panels
  beside the model metrics in `ihub-llm.json` show both signals
- `ihub.model.endpoint.calls` - counter of the calls to each server of a model that runs on several
  (`endpoints`), by `gen_ai.request.model`, `model.endpoint` (the server's position in the list,
  from `0`) and `endpoint.outcome`: `answered`, `failed` (the server is in trouble, and the call
  went on at another one if there was one) or `other` (stopped, or refused for a reason that is
  not the server's). Counted per process: aggregate with sum. A server with far fewer calls than
  the others is down or too small
- `ihub.model.endpoint.down_marks` - counter of the times a server of such a model was marked as down
  and skipped for a while, by `gen_ai.request.model`, `model.endpoint` and `failover.reason`
  (`rate_limit`, `overloaded`, `unavailable`, `timeout`). Each worker process marks for itself:
  aggregate with sum. Alert rule `IHubModelEndpointDown`
- `ihub.ifinder.browser.requests` + `ihub.ifinder.browser.duration` - counter and histogram
  (seconds) of the interactive iFinder requests of the iFinder browser
  (`/api/integrations/ifinder/profiles…`, `/api/integrations/ifinder/documents/_search`,
  `/api/integrations/ifinder/facets/{facetId}/_search`), by
  `ihub.ifinder.operation` (`profiles` for a profile list, `profile_config` for one profile's facets
  and sort orders, `fields` for the fields **+ Add filter** offers for one profile
  (`/api/integrations/ifinder/profiles/{profileId}/fields`), `search` for a search of the browser, `facet_values` for the values of one facet
  of the browser, `folder_children` for the children of one folder of a folder facet; a request to
  the facet route counts as `facet_values` until the facet is known to be a folder facet, so the
  refusals of the gate, the limiter, the profile check and an unknown facet stay `facet_values`) and
  `ihub.ifinder.outcome`: `ok`, `empty` (0 hits; for `fields`, no field to add), `fallback` (the
  user's profiles could not be read, the configured default is offered; or a profile's own facets
  could not be used, the fallback facets are answered; or iFinder's field list could not be read,
  so **+ Add filter** offers nothing), `invalid_query` (iFinder cannot parse the
  query), `invalid_request` (a body, filter or page cursor that is not valid, a project the
  browser search may not use, a facet the profile does not list and **+ Add filter** does not
  offer, or filters on more than five added fields), `forbidden`, `not_granted`, `not_configured` (no iFinder installed;
  answered 404), `scope_denied`, `rate_limited` (the browser's limit of 120 requests a minute per
  user), `timeout`, `upstream_error` (also a folder facet whose children this iFinder cannot list:
  its internal API answered 404 or "Invalid action", or the profile has no facet configuration of
  its own, 502 `IFINDER_FACET_UNAVAILABLE` with `reason: unsupported`; and a folder call answered
  with a redirect, a page that is no JSON or another 400, 502 `UPSTREAM_ERROR`), `unreadable`
  (iFinder's answer could not be read; for a folder facet 502 `IFINDER_FACET_UNAVAILABLE` with
  `reason: unreadable`; a 403 of the folder call is `forbidden`, with `reason: forbidden`), `aborted` (the client closed the connection; the iFinder
  request is cancelled too) and `other` (a failure inside iHub that is not iFinder's, answered
  500). The browser's search also carries `ihub.ifinder.search_kind`: `search` for a query or a
  browse, `restore` when it looks up a stored selection again (`documentIds`); the refusals of the browser's gate, limiter and JSON
  check (`forbidden`, `not_configured`, `not_granted`, `rate_limited`, and `invalid_request` for
  a body that is not JSON) carry none: they come before the body is read. The duration carries the operation, the search kind
  and, for a failure, `error.type` (the outcome); an aborted request records no duration. The
  iFinder calls themselves are `ihub.outbound.request.duration` with kind `ifinder`; the search
  call runs in a `retrieval ifinder` span without `ihub.retrieval.operation`, and a restore makes
  one such span per lookup of at most 50 ids, each with `ihub.result.count`; the values of a facet
  are one `retrieval ifinder` span with `ihub.retrieval.operation` `facet_values` and
  `ihub.result.count` (the values iFinder answered, before the prefix); for a folder facet a
  `retrieval ifinder` span with `ihub.retrieval.operation` `facet_entries`, counting the
  children iFinder answered, holds the outbound CLIENT span of the `getfacetentries` call, whose `url.full` keeps no query string (no path, facet or filter).
  Only an answer that tells about the installation (iFinder's 400 "Invalid action", or a JSON
  answer whose envelope iHub does not know) hides the folder view of that installation for 10
  minutes (`capabilities.tree: false`); a 403, a 404, a redirect, a page that is no JSON or a
  facet iFinder does not answer as a folder facet fails that request only. Nothing is counted
  for that beyond the request's own outcome. No label, span
  attribute or log line carries the query, a prefix, a filter or facet value, a facet (field),
  profile, document or project id, a title, or how many ids a restore named
- `ihub.ifinder.browser.added_filters` - counter of the filters on fields added with
  **+ Add filter** in the iFinder browser's searches (plan S14), one per such filter, by
  `ihub.ifinder.field_kind`: `terms` (values of a field) or `date` (a date range); anything else is
  `other`. Counted once per search, when its first page is answered: a further page, a restore
  and a refused search count nothing. A filter on one of the profile's own facets is not counted.
  Never the field, its values, the profile or the user. It tells whether people use the feature;
  the field list itself is read in the `retrieval ifinder` span with `ihub.retrieval.operation`
  `fields` (cached for 10 minutes per iFinder address, shared with the profile configuration)
- `ihub.ifinder.profile_config.fallbacks` - counter of the profile configurations of the iFinder
  browser (`GET /api/integrations/ifinder/profiles/{profileId}`) answered with the fallback facets
  instead of the profile's own, by `ihub.ifinder.fallback_reason`: `forbidden` (iFinder refused
  the configuration, a user without `fi_ifinder_allow`), `unavailable` (iFinder could not be asked,
  or did not describe the profile's facets), `unreadable` (it described them in a form iHub cannot
  read), `legacy_facets` (the profile uses the pre-6 `_facet.*` names, which the public API cannot
  filter on); anything else is `other`. Never the profile, the user or the language. A rising
  `legacy_facets` or `unreadable` count means profiles whose facet configuration an administrator
  should look at
- `ihub.knowledge.index.cache.hits` / `.misses` / `.evictions` - counters of the
  per-process knowledge search-index cache. A miss is an index build; an eviction is
  an index dropped to stay within the cache's entry or character limit (not one
  invalidated because a project changed). Sum over workers for the pod total, or
  keep the per-worker series
- `ihub.knowledge.index.cache.entries` / `.chars` - gauges of what the cache holds now
- `ihub.knowledge.excerpt.turns` - counter of the chat turns whose project excerpts stand
  [next to the questions](projects.md#excerpts-next-to-the-question), by `excerpt.outcome`: `new`
  (the question brought new sections), `repeated` (earlier excerpts cover it), `reset` (older
  excerpts were left out to make room, so a model server's prompt cache is lost once) or `none`.
  Many resets mean that the models' context windows are small for these chats
- `ihub.knowledge.excerpt.cache.lookups` - counter of the lookups of what an earlier question found,
  by `excerpt.outcome` `hit` or `miss` (a miss is one search)
- `ihub.knowledge.excerpt.cache.entries` / `.chars` - gauges of what this per-process cache holds now
- `ihub.chat.long_files` - counter of the uploaded files that are longer than the
  [limit of their model](local-llm-providers.md#limit-the-length-of-files) (`maxFileTokens`), by
  `long_file.outcome`: `part` (sent in part), `whole_app` (whole, because the app has a prompt template
  or an answer format) or `whole_unreadable` (whole, because the model could not read the rest: no
  tools, or a chat that is not stored)
- `ihub.workflow.step_activity.cache.hits` / `.misses` / `.evictions` - counters of the
  per-process cache behind the steps of a running plan, without labels. A miss reads the ledgers
  of the run. Many misses with few hits mean that open plan pages load the disk
- `ihub.workflow.step_activity.cache.entries` - gauge of the runs this cache holds now
- `ihub.knowledge.index.build.duration` - histogram (seconds) of index builds; a
  build blocks the event loop
- `ihub.extraction.duration` - histogram (seconds) of text extraction from a file,
  labelled by `format` (`pdf`, `docx`, `pptx`, `xlsx`, `odt`, `ods`, `odp`, `html`,
  `eml`, `msg`, `text`). It is the time of the extraction itself, failures included:
  measured in the extraction thread (not counting the wait for it). A file stopped at the time budget is
  recorded with the budget under `format="unknown"`
- `ihub.pdf_conversion.queued` - up-down counter of the [PDF conversions](pdf-preview.md) that wait
  for their turn, per process (sum across workers)
- `ihub.pdf_conversion.wait.duration` - histogram (seconds) of that wait, by
  `ihub.pdf_conversion.wait_outcome`: `started`, `refused` (no place in time, or too many files
  waited) or `cancelled` (the user left the file). Many `refused` mean that **Conversions at the
  same time** is too low for the demand
- `ihub.table_query.queued` - up-down counter of the queries over
  [uploaded tables](chat-files.md#calculate-with-uploaded-tables) that wait for their turn, per
  process (sum across workers)
- `ihub.table_query.wait.duration` - histogram (seconds) of that wait, by
  `ihub.table_query.wait_outcome`: `started`, `refused` (too many waited) or `cancelled` (the answer
  was stopped). A process runs two queries at the same time; if waits are long, add `WORKERS`
- `ihub.extraction.queue.duration` - histogram (seconds) of the time a file waited for a
  free extraction thread; rising values mean a server process gets more files than one thread reads; add `WORKERS`
- `ihub.stream.outcome` - streaming chat outcomes (`completed`, `aborted`, `error`)
- `ihub.ratelimit.hits` - throttler / rate-limit hits, labelled by `ratelimit.scope`
  (`http`, `llm`) and `ratelimit.route`
- `ihub.auth.events` - login / logout / token-validated / token-invalid /
  token-expired / token-issued / password-change counters labelled by `auth.provider`
- `ihub.upload.requests` + `ihub.upload.size` - file upload counter and size
  histogram, labelled by `upload.kind` and `upload.outcome`; `upload.kind: mcp_app_view`
  counts the files MCP App views save to a chat (`accepted`, or `rejected_mime`,
  `rejected_size`, `rejected_link`, `rejected_empty`, `rejected_quota`, `rejected_other`);
  `upload.kind: diagram_edit` counts the diagrams saved from **Edit in draw.io** (same outcomes,
  without `rejected_link`)
- `ihub.projects.site_crawls` - website searches of the project **Web page (URL)** tab, labelled by
  `crawl.outcome` (`complete`, `stopped_early`, `blocked`, `cancelled`, `expired`, `error`) and
  `crawl.continued` (`true` for **Find more**). Many `stopped_early` mean the sites are larger than
  one search reads; many `blocked` mean they refuse automated access
- `ihub.config.reload` + `ihub.config.reload.duration` - configuration cache
  reload counter and duration histogram, labelled by `config.file`
- `ihub.magicprompt.usage` - magic-prompt invocation counter
- `ihub.feedback` + `ihub.feedback.rating` - user feedback counter (per rating)
  and 1-5 rating histogram
- `ihub.watermark.detections` - text watermark detections (**Check an output**), labelled by
  `ihub.watermark.route` (the route whose verdict decided: `model`, `gateway`, or `none`
  when no route gave one) and `ihub.watermark.status` (`detected`, `not_detected`, `too_short`,
  `unavailable`, `not_configured`), every check of a text that reached detection, also one
  with no detector configured. A rise of `unavailable` with route `none` means every
  detector failed; the detector calls themselves are `ihub.outbound.request.duration` with kind
  `watermark`. The route is the one whose verdict was kept: when the image answered "not
  detected" and a gateway failed, the result is `unavailable` with route `model`. Never the
  text, a key or a model
- `ihub.tool_policy.decisions` - tool calls a rule, an admin's tool hook or the review model
  ([Review before asking](tool-approval.md#review-before-asking)) decided on, by
  `ihub.tool_policy.source` (`rule`, `pre_tool_hook`, `post_tool_hook`, `review`) and
  `ihub.tool_policy.outcome` (`deny`, `ask`, `allow`, `replace`, `pass`, `withheld`, `error`,
  `timeout`). For hooks, a rising `error` or `timeout` means the policy service is failing; with
  `failMode: closed` that refuses calls (`preTool`) or withholds results (`postTool`). For
  `review`, `error` also counts an unusable answer or a review model the person may not use;
  a failed review never refuses a call, the person gets the approval card instead. Each hook call is also a CLIENT span
  `tool_hook preTool` / `tool_hook postTool` and an `ihub.outbound.request.duration` entry with
  `ihub.dependency.kind` `tool_hook`. Which tool, user and hook is in the audit log, never here
- `ihub.tool.calls` - search and fetch calls, labelled by `tool.origin` (`web`, `project`,
  `ifinder`, `iassistant`, `documents`, `chats`, `integration`, or `none` for a call the server could
  not place) and `tool.outcome` (`results`, `empty`, `error`, `unknown`). `none` on a built-in
  tool is a classifier gap. `empty` needs the server to have declared a count of zero (or a
  page read that delivered no text); a result that does not say is `unknown`, never `empty`.
  The share of `empty` per origin shows which origin does not match how people ask
- `ihub.answer.basis` - answers, labelled by `answer.kinds_bucket` (`0`, `1`, `2`, `3+`): how
  many kinds of source the answer's basis names. `0` means no named source kind: the model's own
  knowledge, or a passthrough answer (a tool's own output) that used none. Everything but `0` is
  an answer that used a source, which is the denominator for mixed-origin shares
- `ihub.answer.origin.mismatch` - answers whose sources name an origin that the footer's basis
  leaves out, so the footer and the Sources panel would disagree. Expected to stay at 0
- `ihub.source.actions` - successful requests for a source document's content or details
  through its integration, labelled by `source.provider` and `source.action` (`content`,
  `details`). `source.provider` is the integration's catalog definition (for example
  `com.intrafind/ifinder`), `project` for the project provider, or `unknown`; two installations
  of one integration share a label. The server sees the request, not the button, so a preview
  and a download are both `content`, and opens of an external link are not counted
- `ihub.runs.active` - **observable gauge**, the runs on the run service in progress in this
  process (chat turns, scheduled runs and app turns of the OpenAI-compatible API as `chat`, apps
  called through MCP or A2A as `subagent`), labelled by `run.kind` and
  `gen_ai.request.model`, the model id sent to the provider as on the `gen_ai.client.*` metrics
  (the model's config id when it names none). A run is counted from when its tool grant is
  resolved to its end; a run still resolving its grant is not counted.
  Per process: sum over the workers for the pod
- `ihub.structured_output.validation` - server-side structured-output checks of
  the inference API, labelled by `structured_output.outcome` (`valid`,
  `valid_after_retry`, `invalid`, `skipped`, `not_reached`) and
  `structured_output.source` (`app` for an app's output schema, `request` for a
  caller's `response_format` / `text.format`)

Process / runtime gauges (registered automatically when telemetry is enabled):

- `process.cpu.utilization` - 0-1 CPU utilisation (user + system, summed)
- `process.memory.usage` - resident set size in bytes (heap detail: `v8js.memory.heap.*`)
- `process.open_file_descriptor.count` - open file descriptors (Linux)
- `nodejs.eventloop.delay.*` (`min`, `max`, `mean`, `stddev`, `p50`, `p90`, `p99`),
  `nodejs.eventloop.utilization`, `v8js.gc.duration`, `v8js.memory.heap.*` - from
  `@opentelemetry/instrumentation-runtime-node`. They replace
  `process.runtime.nodejs.event_loop.delay`, which reset its histogram on every read and so
  showed each of two scrapers only half
- `ihub.workers.count` - 1 per worker process (`cluster.role=worker`); `sum` across workers is
  the number of live workers

### Are workflows used?

**Admin → Workflows** shows four numbers for the last 30 days, without a metrics backend: the
workflows that ran, the people who ran one, the share of runs that finished, and the median wait
for an answer. The metrics add how workflows are built, how often they are tested, and how many
runs are abandoned at a question.

What good looks like three months after you switch workflows on:

| Question | Number | Good | Look closer |
| --- | --- | --- | --- |
| Are they found? | People who ran one in 30 days, of the people active in iHub | 1 in 10 or more | fewer than 1 in 30 |
| Are they built? | Workflows that ran in 30 days and that iHub does not ship | 5 or more | none |
| Does building by chat help? | Created workflows with `built_by` = `chat` | a third or more | fewer than 1 in 10 |
| Do they finish? | Share of ended runs that finished | 90 % or more | below 75 % |
| Do people answer? | Median wait for an answer | one working day or less | more than three days |
| Are runs given up? | Abandoned runs, of the pauses for a person | 1 in 10 or fewer | more than 1 in 4 |

These are starting values, not measurements. Replace them with your own numbers after the first
three months.

### Telemetry self-monitoring

- `ihub.telemetry.export.failures` - counter of failed exports, labelled by `telemetry.signal`
  (`traces`, `metrics`, `logs`) and `error.type` (`tls`, `connection_refused`, `dns`, `timeout`,
  `network`, `authentication`, `http_4xx`, `http_5xx`, `incomplete` (a Prometheus scrape that
  lacked a worker's answer), `unknown`). Per process: `sum`
  across workers
- `ihub.telemetry.export.last_success` - gauge, seconds since the epoch of the last successful
  export per `telemetry.signal`; for Prometheus the last served scrape. Per process: `max` across
  workers. `time() - max(ihub_telemetry_export_last_success) > 600` means exports stopped
- `ihub.build.info` - always 1, labelled by `service.version`, `telemetry.provider` and
  `telemetry.enabled`. `absent(ihub_build_info)` means nothing arrives at all

### UI theme

- `ihub.ui.theme` - gauge, always 1, labelled by `ui.look` (`intrafind`, `classic`: the look the
  UI shows, from `ui.json` `theme.look`) and `ui.theme_source`
  (`default`: the shipped colours; `custom`: an admin changed a colour or set CSS variables;
  `imported`: `ui.json` `theme.imported` holds tokens of an imported iFinder theme, even when an
  admin also changed a colour; `synced`: an iFinder theme is kept in sync; `host` is reserved, the
  server cannot see a host page's theme). Read from the configuration at every export, so an admin
  save shows up without a restart. No colour value or CSS is exported. Same on every worker: `max`.
  Every worker exports its own series, so collapse the workers before you count. With Prometheus,
  `count by (ui_look) (max without (cluster_worker_id) (ihub_ui_theme))` counts the pods that
  run each look. Over OTLP, aggregate away the label your backend makes from
  `service.instance.id` instead (see [Cluster mode](#cluster-mode))

### Cluster mode

With more than one worker (`WORKERS`, sized automatically by default) every worker is its own
process with its own metrics:

- **Resource.** `service.instance.id` is `<host>-w<slot>` (the pod name in Kubernetes plus the
  worker slot) instead of the SDK's random UUID, so the series stay the same across restarts and
  rollouts; `cluster.worker.id` names the slot. `k8s.pod.name`, `k8s.namespace.name` and
  `k8s.node.name` are set from `K8S_POD_NAME` (or `POD_NAME`), `K8S_NAMESPACE_NAME` (or
  `POD_NAMESPACE`) and `K8S_NODE_NAME` (or `NODE_NAME`); pass them through the downward API, or set
  `OTEL_RESOURCE_ATTRIBUTES`. The process id and command line are not detected.
- **Prometheus.** One endpoint answers for the whole pod. Whichever worker receives the scrape asks
  the others over the cluster bus and returns every worker's series, each labelled
  `cluster_worker_id`. A counter therefore only resets when its own worker restarts, and
  `rate()` handles that. A worker that does not answer within 2 seconds is missing from that one
  scrape.
- **OTLP.** Every worker exports its own series, told apart by `service.instance.id`.

How to aggregate across workers:

| Signal | Across workers |
| --- | --- |
| Counters and histograms (`ihub.*`, `gen_ai.*`) | `sum` |
| `ihub.active.users`, `ihub.active.chats`, `ihub.projects.active*` (cluster union) | `max` |
| `ihub.knowledge.index.cache.entries` / `.chars`, `ihub.workflow.step_activity.cache.entries`, process gauges | `sum` (or per worker) |
| `ihub.telemetry.export.last_success` | `max` |
| `ihub.workers.count` | `sum` |
| `ihub.llm.requests.inflight` / `.queued` | `sum` |
| `ihub.dependency.up` | `min` |
| `ihub.storage.filesystem.usage` / `.limit` | `max` (per mount) |
| `ihub.ui.theme` | `max` |

No metrics backend? **Admin → System Resources** shows the same process numbers, plus disk space
and host memory, without enabling telemetry. See the
[Admin UI Guide](admin-ui.md#system-resources).

Optional: enable `telemetry.autoInstrumentation: true` (admin UI / platform.json)
to also load these library instrumentations: HTTP (inbound requests and outbound calls through
`httpFetch`), undici (the global `fetch`), Express (route names) and winston (trace ids in log
records; it never sends logs). DNS, net and fs are not instrumented. Health probes
(`/api/health`, `/api/ready`) and static assets get no span. The stable HTTP semantic conventions
are used (`OTEL_SEMCONV_STABILITY_OPT_IN=http` unless set otherwise). URLs are exported without
query string and user info, and inbound spans without the caller's IP address (see
[Privacy & security](#privacy--security)). Every API request becomes a span - turn it on
intentionally.

### Useful PromQL examples

Names as the built-in Prometheus endpoint exposes them: dots become underscores, counters end in
`_total`, and no unit suffix is added. Through OTLP into Mimir or Prometheus, the collector's
translation usually appends the unit (`gen_ai_client_inference_duration_seconds_bucket`); adjust
the queries and the shipped dashboards' metric names if yours does.

```promql
# Token usage by model
sum by (gen_ai_request_model) (rate(gen_ai_client_inference_usage_input_tokens_total[5m]))
sum by (gen_ai_request_model) (rate(gen_ai_client_inference_usage_output_tokens_total[5m]))

# P95 latency per provider
histogram_quantile(0.95,
  sum by (le, gen_ai_provider_name) (rate(gen_ai_client_inference_duration_bucket[5m])))

# Error rate
rate(ihub_errors_total[1h])

# Turn p95 per surface and channel
histogram_quantile(0.95,
  sum by (le, ihub_surface, ihub_client_channel) (rate(ihub_turn_duration_bucket[5m])))

# Share of turns that ended badly for the user
sum(rate(ihub_turns_total{ihub_turn_outcome!~"ok|aborted"}[15m])) / sum(rate(ihub_turns_total[15m]))

# Time to first chunk p95 per endpoint
histogram_quantile(0.95,
  sum by (le, server_address) (rate(gen_ai_client_inference_time_to_first_chunk_bucket[5m])))

# Is the Outlook / Office add-in used?
sum by (ihub_client_channel) (increase(ihub_turns_total[7d]))

# Top 10 most used apps
topk(10, sum by (app_id) (rate(ihub_app_usage_total[1h])))

# Follow-up message ratio
sum(rate(ihub_conversations_total{conversation_is_follow_up="true"}[1h])) /
sum(rate(ihub_conversations_total[1h]))

# Workflows built in 30 days, by chat or by hand
sum by (ihub_workflow_scope, ihub_workflow_built_by) (
  increase(ihub_workflow_saves_total{ihub_workflow_save="created"}[30d]))

# Share of runs that waited for a person and were abandoned
sum(increase(ihub_workflow_abandoned_total[30d])) /
sum(increase(ihub_workflow_executions_total{ihub_workflow_outcome="paused"}[30d]))

# Concurrent user/chat count
ihub_active_users
ihub_active_chats
```

## Content capture

Off by default. When `telemetry.events.enabled` is true and `events.includePrompts` /
`events.includeCompletions` is set, the LLM span carries the content in the current GenAI
semantic conventions:

- `gen_ai.input.messages`: the messages sent, as a JSON array of `{ role, parts }`
- `gen_ai.output.messages`: the answer, with the names of the tools the model called (never their
  arguments)

The content is:

- **redacted**, best effort: e-mail addresses, phone numbers, IBANs, JWTs, bearer tokens, common
  API key formats and `key=value` secrets are replaced by `[REDACTED:<kind>]`. Names, addresses and
  other personal data in free text are not recognised;
- **capped** at `events.maxEventSize` characters per attribute, and never more than 4096 whatever
  the setting says. The newest messages are kept, older ones dropped first;
- free of file and image data: an attachment becomes `{ "type": "blob", "modality": "image" }`.

Turning capture on logs a WARN at startup and on save, and the save writes an audit entry
(`resource: telemetryContentCapture`). Keep it off in production.

## Activity summary log (bonus feature)

Independent of any backend, iHub can periodically log how many users and chats it has
seen recently. Configure via `telemetry.activitySummary` or the admin UI:

```json
{
  "activitySummary": {
    "enabled": true,
    "intervalSeconds": 300,
    "windowMinutes": 5
  }
}
```

Every `intervalSeconds` the server emits a structured log line:

```
[Telemetry/ActivityTracker] Activity summary
  activeUsers=12  activeChats=8  windowMinutes=5  deltaUsers=+2  deltaChats=+1
```

The same numbers are exposed as the `ihub.active.users` and `ihub.active.chats`
observable gauges, so Grafana panels and the log line stay in sync.

## Backend integration

### OpenTelemetry collector + Jaeger + Prometheus

```yaml
# docker-compose.yml
services:
  ihub:
    image: ihub-apps:latest
    environment:
      - OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
      - OTEL_SERVICE_NAME=ihub-apps
    ports:
      - "3000:3000"
      - "9464:9464"   # Prometheus exporter (only if provider=prometheus)

  otel-collector:
    image: otel/opentelemetry-collector-contrib:latest
    command: ["--config=/etc/otel-config.yaml"]
    volumes:
      - ./otel-config.yaml:/etc/otel-config.yaml
    ports:
      - "4318:4318"

  jaeger:
    image: jaegertracing/all-in-one:latest
    ports:
      - "16686:16686"

  prometheus:
    image: prom/prometheus:latest
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml
    ports:
      - "9090:9090"
```

### Prometheus scrape config

```yaml
scrape_configs:
  - job_name: ihub-apps
    static_configs:
      - targets: ["ihub:9464"]
```

`exporters.prometheus.host` must be `0.0.0.0` for a scrape from another host or pod.

### Dashboards and alert rules

Grafana dashboards, Prometheus alert rules, the collector settings that keep series counts stable
(dropping `process.pid` and `host.*` before `resource_to_telemetry_conversion`) and a tail-sampling
setup are in [Dashboards, Alerts and Collector Setup](observability/README.md).

## Privacy & security

- No prompts or completions are captured unless `events.includePrompts` /
  `events.includeCompletions` is explicitly enabled; then they are redacted and capped (see
  [Content capture](#content-capture)).
- Users are pseudonymised on spans by default and groups are never exported (see
  [User identity on spans](#user-identity-on-spans)).
- Every span passes a final redaction before export: `url.full` / `http.url` lose user info,
  query string and fragment, `url.query` is dropped, inbound (SERVER) spans lose the caller's IP
  address, and exception events lose message and stack trace. The OIDC callback `code` and
  `state`, signed URLs and `token` / `key` parameters therefore never reach the trace backend.
- The same redaction replaces document, search profile and facet ids in `url.full`, `http.url`,
  `http.target`, `url.path` and the span name: on inbound spans of the files routes
  (`/api/integrations/<x>/files/{id}`, `/files/{id}/content/{name}`) and of the iFinder browser
  (`/api/integrations/ifinder/profiles/{profile}`, `/api/integrations/ifinder/facets/{facet}/_search`),
  and on outbound iFinder calls (`…/search-profiles/{profile}/docs/{id}`,
  `…/search-profiles/{profile}/facets/{facet}/_search`, `…/search-profiles/{profile}/_search`), in any
  letter case (the routes match `/API/Integrations/IFINDER/…` too). The route family stays readable;
  which document, profile or field it was does not reach the trace backend.
- On inbound (SERVER) spans with a route, every value the route names is replaced by its
  placeholder in `url.path` and `http.target` (`/api/apps/{appId}/chat/{chatId}`), so the raw chat
  id cannot be joined with the hashed `gen_ai.conversation.id`. A base path in front stays. A path
  the route does not fit segment by segment (a wildcard route) is dropped.
- Outbound (CLIENT) spans started inside a tool call (`execute_tool …`, at any depth) keep only
  `scheme://host[:port]` of `url.full` and lose `url.path`: the path of a web search or a page read
  is what the user researched. `server.address` stays. Paths of the known iFinder API stay, with
  their ids replaced. With `events.includePrompts` on, the full URL (without query) stays.
- Exported log records (`logs.enabled`) carry the message cut to 2000 characters, with e-mail
  addresses, phone numbers, IBANs, JWTs, bearer tokens and key-like secrets replaced by
  `[REDACTED:…]` markers.
- `error.type` is always a generic classification (e.g. `rate_limit_exceeded`),
  never a raw error message. The exception object's `.message` and `.stack`
  are **not** attached to spans by default; set `spans.includeOptInAttributes:
  true` to opt into capturing them for debugging.
- Tool-call arguments are never captured.
- OTLP headers are secrets: encrypted at rest and redacted on admin reads.
- Resource attributes can include service version and deployment environment to
  correlate signals across deployments.
- The startup log line for telemetry redacts OTLP headers (which often contain
  bearer tokens) and only logs header counts plus non-sensitive routing
  metadata.

## Implementation notes

| File | Purpose |
| --- | --- |
| `server/telemetry.js` | SDK bootstrap, public API |
| `server/telemetry/spans.js` | **The** span helper: `startSpan`, `withSpan`, the attribute filter, `error.type`, abort handling |
| `server/telemetry/identity.js` | Pseudonymised user and conversation attributes (`userIdMode`) |
| `server/telemetry/contentCapture.js` | Opt-in prompt / completion capture: redaction, cap, semconv format |
| `server/telemetry/spanRedaction.js` | Last redaction of every span before export (URLs, caller address, exceptions) |
| `server/telemetry/autoInstrumentation.js` | The explicit list of library instrumentations |
| `server/telemetry/exportStatus.js` | Export success / failure per signal, health and admin status |
| `server/telemetry/prometheusCluster.js` | One Prometheus endpoint for all cluster workers |
| `server/telemetry/traces.js` | Spans (and their metrics) of turns, tools, workflows, jobs, retrieval, extraction |
| `server/telemetry/channel.js` | Which client a request came through (`ihub.client.channel`) |
| `server/telemetry/logBridge.js` | Log lines to the OpenTelemetry logs pipeline, filtered |
| `server/telemetry/filesystemSampler.js` | Disk usage for the filesystem gauges |
| `server/telemetry/securityEvents.js` | Which audit entries count as security events |
| `server/instrumentation.mjs` | The `--import` bootstrap |
| `server/telemetry/attributes.js` | Attribute builders for the gen-ai conventions |
| `server/telemetry/metrics.js` | Histograms, counters, observable gauges |
| `server/telemetry/exporters.js` | Console / OTLP / Prometheus exporter wiring |
| `server/telemetry/GenAIInstrumentation.js` | Span and metrics of one LLM call (`LLMCallTelemetry`) |
| `server/telemetry/ActivityTracker.js` | Rolling-window active users / chats tracker |
| `server/telemetry/ProjectActivityTracker.js` | Project working set (5 / 15 / 60 min windows) |
| `server/telemetry/clusterUnion.js` | Union of active ids across cluster workers (via the cluster bus) |
| `server/services/knowledge/indexCacheStats.js` | Index-cache counters behind the knowledge metrics |

The gen-ai span around a provider call is owned by `LLMClient`
(`server/services/loop/LLMClient.js`): one span per model call, whoever the
caller is (chat, workflow nodes, the OpenAI-compatible inference API, admin
utilities). Chat adds its own bookkeeping on top in
`server/services/chat/chatTelemetry.js`: `recordChatCallStart()` /
`recordChatCallEnd()` run from the chat turn seam once per model call — so every
round of a tool loop is counted — and record usage tracking, user activity,
per-app usage and conversation metrics, and the stream outcome. The inference
API (`server/routes/openaiProxy.js`) records activity and counters itself.
