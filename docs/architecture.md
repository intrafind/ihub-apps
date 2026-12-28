---
description: "The technical architecture of iHub: components, data flow and design decisions."
audience: developer
type: concept
---

# Architecture

iHub Apps is an enterprise-grade platform for creating, managing, and deploying AI-powered applications. This document provides comprehensive technical details of the system architecture, components, and data flow patterns.

## Table of Contents

1. [High-Level Architecture Overview](#high-level-architecture-overview)
2. [Server Architecture](#server-architecture)
3. [Client Architecture](#client-architecture)
4. [Source Handlers System](#source-handlers-system)
5. [Workflow System](#workflow-system)
6. [Skills System](#skills-system)
7. [Authentication & Authorization](#authentication--authorization)
8. [Configuration Management](#configuration-management)
9. [Request/Response Flow](#requestresponse-flow)
10. [Component Interactions](#component-interactions)
11. [Security Architecture](#security-architecture)
12. [Performance & Scalability](#performance--scalability)

## High-Level Architecture Overview

The system follows a modern three-tier architecture with clear separation of concerns:

```mermaid
graph TB
    subgraph "Client Tier"
        UI[React Frontend]
        Router[React Router]
        State[State Management]
    end
    
    subgraph "Server Tier"
        API[Express API Server]
        Auth[Authentication Layer]
        Services[Business Services]
        Sources[Source Handlers]
    end
    
    subgraph "Data Tier"
        Config[JSON Configuration]
        FileSystem[File System]
        External[External APIs]
    end
    
    UI --> API
    Router --> UI
    State --> UI
    API --> Auth
    API --> Services
    Services --> Sources
    Sources --> Config
    Sources --> FileSystem
    Sources --> External
```

### Core Components

- **Frontend (`/client`)**: React SPA with Vite build system and Tailwind CSS
- **Backend (`/server`)**: Node.js Express server with clustering support
- **Configuration (`/contents`)**: JSON-based configuration files for apps, models, and settings
- **Shared (`/shared`)**: Common utilities and internationalization resources

## Client Architecture

The client is built as a modern React Single Page Application (SPA) using feature-based organization:

### Directory Structure

```
client/src/
├── features/           # Feature modules with domain-specific logic
│   ├── apps/          # AI application management
│   ├── auth/          # Authentication UI components
│   ├── chat/          # Chat interface and messaging
│   ├── admin/         # Administrative interfaces
│   ├── canvas/        # Rich text editing canvas
│   ├── prompts/       # Prompt management UI
│   ├── settings/      # User and app settings
│   ├── setup/         # First-run setup wizard
│   ├── teams/         # Microsoft Teams integration
│   ├── upload/        # File upload functionality
│   ├── voice/         # Voice input components
│   └── workflows/     # Workflow builder and execution UI
├── shared/            # Shared components and utilities
│   ├── components/    # Reusable UI components
│   ├── contexts/      # React Context providers
│   └── hooks/         # Custom React hooks
├── pages/             # Page components and routing
├── api/               # API client and request handling
└── utils/             # Client-side utilities
```

### Feature-Based Architecture

Each feature module follows a consistent structure:

- **`components/`**: UI components specific to the feature
- **`pages/`**: Top-level page components for routing
- **`hooks/`**: Feature-specific custom hooks
- **`index.js`**: Public API exports for the feature

### State Management

The application uses React Context API for global state management:

```mermaid
graph LR
    subgraph "Context Providers"
        Auth[AuthContext]
        Platform[PlatformConfigContext]
        UI[UIConfigContext]
    end
    
    subgraph "Component Tree"
        App[App Component]
        Routes[Route Components]
        Features[Feature Components]
    end
    
    Auth --> App
    Platform --> App
    UI --> App
    App --> Routes
    Routes --> Features
```

#### Key Contexts

- **`AuthContext`**: User authentication state, permissions, login/logout
- **`PlatformConfigContext`**: Server configuration, feature flags, system settings
- **`UIConfigContext`**: UI customization, themes, localization settings

### Dynamic Content Rendering

The system supports dynamic React component rendering through:

- **`UnifiedPage.jsx`**: Main page component handling both markdown and React content
- **`ReactComponentRenderer.jsx`**: JSX compilation and rendering using Babel Standalone
- **Auto-detection**: Identifies content type based on JSX patterns

```mermaid
sequenceDiagram
    participant Client as Client Browser
    participant UP as UnifiedPage
    participant RCR as ReactComponentRenderer
    participant Babel as Babel Standalone
    
    Client->>UP: Navigate to page
    UP->>UP: Fetch content from API
    UP->>UP: Detect content type (MD vs JSX)
    alt React Component
        UP->>RCR: Pass JSX content
        RCR->>Babel: Compile JSX to JavaScript
        Babel->>RCR: Return compiled code
        RCR->>RCR: Execute in controlled context
        RCR->>UP: Return rendered component
    else Markdown
        UP->>UP: Render with MarkdownRenderer
    end
    UP->>Client: Display rendered content
```

## Server Architecture

The server is built on Node.js with Express.js and follows a layered architecture pattern:

### Core Architecture Layers

```mermaid
graph TB
    subgraph "Presentation Layer"
        Routes[Route Handlers]
        Middleware[Middleware Stack]
        Validation[Request Validation]
    end

    subgraph "Business Logic Layer"
        Services[Business Services]
        ChatService[Chat Service]
        Loop[Agent Loop + LLM Client]
        SourceService[Source Resolution]
    end

    subgraph "Integration Layer"
        Adapters[LLM Adapters]
        Sources[Source Handlers]
        Tools[Tool Loader]
    end

    subgraph "Data Access Layer"
        ConfigCache[Configuration Cache]
        FileSystem[File System Access]
        External[External APIs]
    end

    Routes --> Services
    Routes --> ChatService
    Middleware --> Routes
    Validation --> Routes
    ChatService --> Loop
    Services --> Loop
    Loop --> Adapters
    Loop --> Tools
    Services --> Sources
    Adapters --> External
    Sources --> FileSystem
    Sources --> External
    ConfigCache --> FileSystem
```

### Directory Structure

```
server/
├── routes/             # Route handlers organized by feature
│   ├── chat/          # Chat and messaging endpoints
│   ├── admin/         # Administrative API endpoints
│   └── auth.js        # Authentication endpoints
├── services/          # Business logic services
│   ├── chat/          # Chat service components
│   ├── workflow/      # Workflow orchestration engine
│   ├── integrations/  # External service integrations
│   └── skillLoader.js # Agent Skills loader
├── adapters/          # LLM provider adapters
│   └── toolCalling/   # Tool calling converters
├── sources/           # Source handler system
├── middleware/        # Express middleware
│   ├── ldapAuth.js    # LDAP authentication middleware
│   └── ntlmAuth.js    # NTLM/Windows authentication middleware
├── migrations/        # Versioned configuration migration scripts
├── utils/             # Utility modules
│   ├── ErrorHandler.js  # Centralized error handling
│   └── ApiKeyVerifier.js # API key validation
├── validators/        # Zod schema validators
└── tools/            # LLM tool implementations
```

### Clustering and Process Management

The server scales across CPU cores with a sticky-session Node.js cluster
(default: 4 workers, or as many as the container's memory limit fits, each
with a V8 heap limit of its share — see
[Sizing from the container](scaling.md#sizing-from-the-container); dev scripts
pin `WORKERS=1`). The primary process owns
the public TCP socket, hashes each connection's source address to a worker,
and forwards the paused handle over IPC. This keeps every chat session
pinned to a single worker so the per-process SSE state in
`server/sse.js` and `server/actionTracker.js` stays consistent without any
cross-worker coordination.

```javascript
const workerCount = config.WORKERS; // WORKERS, else from the memory limit, else 4; 1 disables

if (cluster.isPrimary && workerCount > 1) {
  const workers = [];
  for (let i = 0; i < workerCount; i++) workers.push(cluster.fork());

  // Sticky router: sha256(remoteAddress) % workerCount
  startStickyPrimary({ getWorkers: () => workers, port, host });
} else if (cluster.isWorker) {
  attachStickyWorker(httpServer); // receives connections via IPC, no listen()
} else {
  httpServer.listen(port, host); // single-process mode
}
```

See [Scaling with Multiple Workers](scaling.md) for tuning guidance and the
limitations (NAT-pinning, session failover).

### Request Processing Pipeline

```mermaid
sequenceDiagram
    participant Client
    participant Middleware as Middleware Stack
    participant Auth as Authentication
    participant Route as Route Handler
    participant Service as Business Service
    participant Adapter as LLM Adapter
    
    Client->>Middleware: HTTP Request
    Middleware->>Auth: Authenticate
    Auth->>Route: Authorized Request
    Route->>Service: Process Business Logic
    Service->>Adapter: LLM Request
    Adapter->>Service: LLM Response
    Service->>Route: Processed Response
    Route->>Client: HTTP Response
```

### Chat Service Architecture

A chat turn is one invocation of the shared agent loop. `ChatService` prepares
the request and projects the loop's output onto the chat SSE dialect; the model
loop itself — rounds, tool execution, argument repair, compaction, budgets,
abort handling — lives in `AgentLoop` and is shared with workflow nodes and the
headless app runs of the MCP and A2A gateways. Every model call goes through
`LLMClient`. See [Agent Loop](agent-loop.md) and [LLM Client](llm-client.md).

```mermaid
graph TB
    subgraph "Chat Service (server/services/chat)"
        CS[ChatService]
        RB[RequestBuilder]
        CC[chatChannel]
        CSM[chatSeams]
        CE[chatErrors]
        CT[chatTelemetry]
    end

    subgraph "Run service (server/services/run)"
        CH[ChatHost]
        RS[RunService]
        TR[ToolRunner]
    end

    subgraph "Shared Loop (server/services/loop)"
        AL[AgentLoop]
        LC[LLMClient]
        BS[Built-in seams]
    end

    subgraph "Integration"
        Adapters[LLM Adapters]
        TL[runTool]
        AT[actionTracker / sse.js]
    end

    CS --> RB
    CS --> CH
    CH --> RS
    RS --> AL
    CH -.->|kill switch runs.chatOnRunService=false| AL
    CS --> CC
    CS --> CSM
    CS --> CE
    CSM --> CT
    AL --> LC
    AL --> BS
    AL --> TR
    TR --> TL
    LC --> Adapters
    CC --> AT
    CSM --> AT
    CS --> AT
```

#### Component Responsibilities

- **`chatTurnStart.js`**: The start of a chat turn from plain data: `prepareTurn()` checks and assembles a turn, `runPreparedTurn()` runs it (see [Chat Request Flow](#chat-request-flow))
- **`ChatService.js`**: One chat turn. `prepareChatRequest()` delegates to `RequestBuilder`; `runTurn()` hands the turn to the chat host (`run/hosts/ChatHost.js`): one run on the chat's SSE v2 stream (`run/started` … `run/ended`, see [Streaming Events](streaming-events.md)) whose model part runs on the run service with the chat seams and channel (directly on `AgentLoop` only with the kill switch `platform.runs.chatOnRunService: false`)
- **`RunService.js`** (`server/services/run/`): Runs every piece of model work from a run spec with a frozen run context: the model part of a chat turn, a scheduled run and an app turn of the OpenAI-compatible API (for the chat host, `hosts/ChatHost.js`), and an app without a client (MCP `tools/call`, A2A); see [Headless App Invocation](#headless-app-invocation) and [The run service](agent-loop.md#the-run-service)
- **`RequestBuilder.js`**: Resolves app, model, messages, tools and model options for the turn (templates, variables, uploads, skills, sources)
- **`chatChannel.js`**: Projects the loop's streamed chunks onto SSE v2 frames — `step/delta` (text, thinking, image), `tool/progress` (grounding, citations, search status) and `meta` (conversation title / ids)
- **`chatSeams.js`**: Everything the chat surface adds to the loop, as seams: `tool/started` / `tool/completed` frames and interaction logs, the `ask_user` clarification (`interaction/raised`), the passthrough (workflow tool) projection, upload/email knowledge sources and per-call usage telemetry
- **`chatErrors.js`**: Maps a failed turn (`LLMError`, network fault, timeout) onto the localized `{ message, code, details, isContextWindowError }` payload the client renders
- **`chatTelemetry.js`**: Usage tracking, user activity and per-app metrics per model call; the OpenTelemetry span itself is owned by `LLMClient`
- **`AgentLoop.js`** (`server/services/loop/`): The shared tool loop — rounds, tool matching and argument repair, circuit breakers, compaction, budgets, abort handling, and the built-in `question` / `passthrough` / `imageLift` / `knowledgeSource` seams
- **`LLMClient.js`** (`server/services/loop/`): The one way to call a model — API keys, throttling, retries, streaming normalization, `LLMError` taxonomy, telemetry span
- **`ErrorHandler.js`** (`server/utils/`): Centralized error handling with custom error classes
- **`ApiKeyVerifier.js`** (`server/utils/`): Validates API keys for different LLM providers

#### Chat Request Flow

The route (`server/routes/chat/sessionRoutes.js`) does the HTTP part of a chat turn and nothing else: it reads the `Accept` header, builds a `TurnRequest` from the request, and answers. A `TurnRequest` is plain data: the chat, the app, who sends the message, the message with its uploads, and what the sender chose for this turn (model, style, output format, integration scopes, language). The turn starts in `server/services/chat/chatTurnStart.js`, which reads no request and writes no response. `prepareTurn(turnRequest, { user, … })` does everything that can refuse the turn before anything is sent to the reader: it checks who may write to the chat, settles pending questions, reads the uploads into the chat's file store, and assembles the history and what the turn stores. It returns a prepared turn, a refusal (a status and a code of `shared/apiErrors.js`, which the route throws as a `ServiceError`), or the answer of a workflow that the message mentioned. `runPreparedTurn(turn, { sink, … })` runs the prepared turn: it opens the reader's stream, makes the two `ChatService` calls of the diagram below, and releases the chat however the turn ended. It can still refuse the turn just before it runs (an approval that was already answered, a connect that is no longer pending, a chat whose container changed: status `refused`), and it reports a model request that could not be built (status `failed`); on the `POST` stream both are frames, and without it the returned outcome carries them and the route answers the refusal as problem+json. The `sink` says where the turn is told. The route passes one that opens the stream of the `POST` when the client asked for `text/event-stream`, and otherwise one that answers the `POST` with JSON while the frames go to the chat's `GET` stream. Both functions run their steps in a fixed order, because the order decides which refusal a request gets. The second caller is the turn itself: messages the person sent into a running answer that the answer did not read become the next turn, which `runPreparedTurn` starts once the answer let go of the chat, with the host of the turn that left them (the same `ChatService`, localized errors, model timeout and clarification settling) and no stream of its own (see [Chat persistence, Messages for the running answer](chat-persistence.md#messages-for-the-running-answer)).

```mermaid
sequenceDiagram
    participant Client
    participant Routes as sessionRoutes / chatTurnStart
    participant ChatService
    participant ChatHost
    participant RunService
    participant RequestBuilder
    participant AL as AgentLoop
    participant LLMClient
    participant ToolRunner
    participant Tools as runTool
    participant Proj as chatChannel / chatSeams
    participant SSE as RunStream / sse.js

    Client->>Routes: POST /api/apps/:appId/chat/:chatId
    Routes->>ChatService: prepareChatRequest()
    ChatService->>RequestBuilder: Resolve app, model, messages, tools
    RequestBuilder->>ChatService: prep
    ChatService->>Routes: prep
    Routes->>ChatService: runTurn({ prep, streaming })
    ChatService->>ChatHost: runTurn()
    ChatHost->>RunService: run(spec, host) - frozen run context, grant
    RunService->>AL: run({ kind: 'chat', seams, channel })
    Note over ChatHost,AL: with platform.runs.chatOnRunService: false (restart), ChatHost calls AgentLoop directly

    loop Tool rounds (max 10, one tool at a time)
        AL->>LLMClient: execute() - one model call
        LLMClient-->>Proj: streamed chunks
        Proj->>SSE: step/delta, tool/progress, meta
        alt Tool call
            Proj->>SSE: tool/started
            AL->>ToolRunner: execute() - grant re-checked
            ToolRunner->>Tools: runTool(toolId, args)
            Tools->>ToolRunner: result
            ToolRunner->>AL: result
            Proj->>SSE: tool/completed
        else ask_user (interactive)
            Proj->>SSE: interaction/raised
            Note over AL: run pauses (run/paused)
        else Passthrough tool (workflow)
            AL->>ToolRunner: execute() - grant re-checked
            ToolRunner->>Tools: runTool(toolId, args + passthrough)
            Tools-->>Proj: streamed answer
            Proj->>SSE: step/delta, tool/completed
            Note over AL: turn ends (tool_passthrough_complete)
        end
    end

    AL->>RunService: LoopResult
    RunService->>ChatHost: LoopResult
    ChatHost->>SSE: stream/error?, run/ended
    SSE->>Client: SSE v2 envelopes
```

A turn always streams. Without the stream of the `POST`, `chatTurnStart` runs
the same turn and its frames go to the chat's `GET` stream, or nowhere when
the chat has none (the turn is still stored). The `POST` then answers with
`{ status: 'streaming', chatId }`, or with `{ status: 'error', message, code }`
when the model request could not be built.

#### Headless App Invocation

The run service (`server/services/run/RunService.js`) runs an app to
completion without a client: `run(spec, host)`. The MCP `tools/call` surface
and the A2A endpoint (`server/services/mcp/appInvoker.js`) build a run spec and
run it with a headless host (`server/services/run/hosts/HeadlessHost.js`).

| Part | File | What it does |
| --- | --- | --- |
| Run context | `server/services/run/RunContext.js` | A frozen record of who the run acts as and what it may use: `principal`, `principalType` (`user`, `client`, `service`), `actor`, `origin` (`person`, `schedule`), `unattended`, `runId` (set when the run starts), `parentRunId`, `depth`, `toolGrant`, `integrationGrant`, `approvalRoute`, `budget`, `taint`. A change is a new context, never an edit |
| Principal resolver | `server/services/run/principalResolver.js` | Resolves the principal from a request (`req.user`), the owner of a scheduled task or a service account an admin chose. A principal without resolved permissions is refused. Every origin other than `person`, and every service account, loses the admin flags |
| Seam profiles | `server/services/run/seamProfiles.js` | The ordered seams of a run, the approval seam first |
| Headless host | `server/services/run/hosts/HeadlessHost.js` | Collects the tool calls, files and pictures of the run and streams its text to a caller that wants it (A2A) |
| App assembly | `server/services/run/assemble/fromApp.js` | Prepares the run from the app as `RequestBuilder` prepares a chat turn |

Before the model is called the service refuses a spec without a run context
it built (no context can be built for a principal without resolved
permissions) and an app the principal may not open; each refusal is written to
the audit log, and so is the refusal of a caller that never reaches the service
(the MCP and A2A app invoker). The run is granted exactly the tools it offers its model, and
the tool runner re-checks that grant on every call (see
[Agent Loop, Tool runner](agent-loop.md#tool-runner)). The run is a `subagent`
segment on `AgentLoop` with a wall-clock deadline (180 s by default); nobody
can answer it, so a call that needs approval is refused with
`APPROVAL_REQUIRED_NO_USER`, never left pending, and `ask_user` is refused with
`NO_USER_AVAILABLE`. Inbound MCP and A2A requests run with the origin `person`
and keep the flags they have on the request. The host returns
`{ status, finalMessage, toolCalls, sources, usage, finishReason, model, generatedFiles, images }`.

## Source Handlers System

The Source Handlers system provides a unified interface for loading content from various sources:

### Architecture Overview

```mermaid
graph TB
    subgraph "Source Management"
        SM[SourceManager]
        SR[Source Registry]
        TC[Tool Cache]
    end
    
    subgraph "Handler Implementations"
        FS[FileSystemHandler]
        URL[URLHandler]
        IF[IFinderHandler]
        PH[PageHandler]
    end
    
    subgraph "External Integration"
        Files[File System]
        Web[Web APIs]
        iFinder[iFinder Service]
        Pages[Static Pages]
    end
    
    SM --> SR
    SM --> TC
    SR --> FS
    SR --> URL
    SR --> IF
    SR --> PH
    FS --> Files
    URL --> Web
    IF --> iFinder
    PH --> Pages
```

### Handler Implementations

#### FileSystemHandler
- **Purpose**: Load content from local file system
- **Supports**: Text files, JSON, Markdown
- **Caching**: File content caching with modification time tracking
- **Security**: Path traversal protection

#### URLHandler
- **Purpose**: Fetch content from web URLs
- **Features**: Web content extraction, source-handler cache with a per-item TTL
- **Integration**: Reads through the page reader (`services/pageReader/pageReader.js`), the same fetch, extraction and page cache as `read_url`; see [One Way to Read a Web Page](web-tools.md#one-way-to-read-a-web-page)
- **Error Handling**: A failed read is reported on the item; there is no second fetch path

#### IFinderHandler
- **Purpose**: Integration with iFinder document management system
- **Authentication**: JWT-based authentication
- **Features**: Document search, content retrieval, metadata extraction
- **Caching**: Response caching with configurable TTL

#### PageHandler
- **Purpose**: Load static pages and dynamic React components
- **Supports**: Markdown files, JSX components
- **Features**: Multi-language support, dynamic compilation

### Source Resolution Process

```mermaid
sequenceDiagram
    participant Client
    participant SourceManager as SourceManager
    participant Handler as Specific Handler
    participant Cache as Content Cache
    participant External as External Source
    
    Client->>SourceManager: Request Content
    SourceManager->>SourceManager: Parse Source URL
    SourceManager->>Handler: Route to Handler
    Handler->>Cache: Check Cache
    
    alt Cache Hit
        Cache->>Handler: Cached Content
    else Cache Miss
        Handler->>External: Fetch Content
        External->>Handler: Raw Content
        Handler->>Handler: Process Content
        Handler->>Cache: Store Content
    end
    
    Handler->>SourceManager: Processed Content
    SourceManager->>Client: Final Response
```

### Tool Integration

Source handlers generate LLM tools dynamically:

```javascript
// Example: URL Handler generates web search tool
const urlTool = {
  name: 'fetch_url_content',
  description: 'Fetch and extract content from a web URL',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'URL to fetch content from' }
    }
  }
};
```

## Workflow System

The Workflow System provides a DAG-based (Directed Acyclic Graph) agentic orchestration engine that allows chaining AI agents, tools, and human checkpoints into multi-step automated processes.

### Architecture

```mermaid
graph TB
    subgraph "Workflow Engine"
        WE[WorkflowEngine]
        DAG[DAGScheduler]
        SM[StateManager]
        ER[ExecutionRegistry]
    end

    subgraph "Node Executors"
        Agent[AgentNodeExecutor]
        Tool[ToolNodeExecutor]
        Decision[DecisionNodeExecutor]
        Human[HumanNodeExecutor]
        Transform[TransformNodeExecutor]
        Start[StartNodeExecutor]
        End[EndNodeExecutor]
    end

    subgraph "Client UI"
        Builder[Workflow Builder]
        Monitor[Execution Monitor]
    end

    WE --> DAG
    WE --> SM
    WE --> ER
    DAG --> Agent
    DAG --> Tool
    DAG --> Decision
    DAG --> Human
    DAG --> Transform
    DAG --> Start
    DAG --> End
    Builder --> WE
    WE --> Monitor
```

### Key Components

- **`WorkflowEngine.js`**: Main orchestrator that drives workflow execution through the DAG
- **`DAGScheduler.js`**: Determines which nodes are ready to execute based on edge conditions and dependency resolution
- **`StateManager.js`**: Tracks and persists workflow execution state across nodes
- **`ExecutionRegistry.js`**: Tracks active executions by user for monitoring and cancellation
- **`LLMClient.js`** (`server/services/loop/LLMClient.js`): The single LLM call path for every workflow/agent node (planner, prompt/agent tool loop, verifier, query-plan, quote-validator, context summarizer). It owns model and API-key resolution, transient retries, abort-signal threading, usage normalization and the per-call run-ledger events
- **`AgentLoop.js`** (`server/services/loop/AgentLoop.js`): The single tool loop, shared with chat (`ChatService`) and the headless app runs of MCP and A2A. Prompt/agent nodes and the tool-enabled verifier hand it the model, transcript, tools, policies (budgets, circuit breakers, compaction) and a tool executor; it returns the final content, usage and transcript. Workflow-specific bookkeeping (citations, hallucinated tools, withheld tools) is a seam the executor registers — see [Agent Loop](agent-loop.md)

### Node Types

A workflow on the new engine (`schemaVersion: 2`) is a list of the ten steps of `server/services/workflow/v2/steps/` (start, agent-step, find-documents, extract, for-each, check, ask-person, branch, action, write-result), edited in the step list editor (`client/src/features/workflows/editor/steps/`); see [Workflow steps](workflow-steps.md). The node types below belong to legacy workflows: these no longer start; their nodes can be changed and removed, but the admin save routes refuse a save that adds one (`WORKFLOW_LEGACY_NODE_ADD`).

| Type | Purpose |
|------|---------|
| `start` | Entry point; exactly one per workflow |
| `end` | Exit point; at least one per workflow |
| `agent` | LLM-powered step that processes input and produces output |
| `tool` | Calls an external tool or API |
| `decision` | Conditional branching based on data or LLM evaluation |
| `parallel` | Forks execution into multiple concurrent branches |
| `join` | Synchronizes parallel branches back to a single path |
| `human` | Pauses execution for human input or approval |
| `transform` | Maps and reshapes data between nodes |
| `memory` | Reads or writes persistent context across executions |

### Human-in-the-Loop Flow

When a `human` node is reached, the workflow pauses and raises the checkpoint as an interaction of the execution's run: the stream carries `interaction/raised` followed by `run/paused` (see [Streaming Events](streaming-events.md)). The user answers it through the one answer endpoint, `POST /api/runs/:executionId/interactions/:checkpointId/answer` with `{ value, data? }`; the server validates the answer, routes the workflow on the chosen branch and resumes it (`interaction/answered`, `run/resumed`). Workflow executions and agent runs are runs on the [run ledger](run-ledger.md) (run id = execution id), so the same endpoint serves chat-launched workflows, the workflow execution page and agent runs.

### Client UI

The workflow feature module lives at `client/src/features/workflows/` and provides:
- Step list editor for workflows on the new steps; the canvas of legacy workflows, without adding nodes
- Real-time execution monitoring via SSE
- Human checkpoint response UI

### Workflow Configuration

Workflows are defined as JSON files validated by `workflowConfigSchema.js` and stored in `contents/workflows/`. See [Configuration Validation](configuration-validation.md) for the full schema reference.

## Skills System

The Skills System allows administrators to load structured markdown-based skill definitions that provide LLM agents with reusable instructions, reference materials, and tool constraints.

### Architecture

Skills are stored as directories under `contents/skills/`. Each skill directory contains a `SKILL.md` file with YAML frontmatter describing the skill's metadata and a markdown body with the instructions.

```
contents/skills/
└── my-skill/
    ├── SKILL.md          # Required: frontmatter + instructions
    ├── references/       # Optional: supporting documents
    ├── scripts/          # Optional: helper scripts
    └── assets/           # Optional: supporting assets
```

### System skills

Skills shipped with iHub live in `server/systemSkills/<name>/`. They are read-only: never copied into `contents/`, and not editable or deletable in the admin UI. Their names are reserved; a same-named `contents/skills/<name>` is ignored. A system skill's `allowed-tools` names built-in tools from `server/services/systemSkillTools.js`, and those tools come with the skill when an app enables it. Installed skills cannot enable tools this way.

The first system skill is `pdf` (`create_pdf`, `preview_pdf`). See [PDF Generation & System Skills](pdf-generation.md).

### Key Components

- **`server/services/skillLoader.js`**: Loads, validates, and serves skill content: system skills first (`server/systemSkills/`), then `contents/skills/`. Enforces the Agent Skills specification (name pattern, description length, path traversal prevention).
- **`server/services/systemSkillTools.js`**: Registry of the built-in tools system skills provide (e.g. `create_pdf` for `pdf`).
- **`server/utils/frontMatter.js`**: `parseFrontMatter()` splits `SKILL.md` files and marketplace content previews into front matter and body. It accepts YAML front matter only: a block that names another language after the opening `---` (e.g. `---json`) is rejected, and the skill is skipped with a log entry. It is the only module allowed to import `gray-matter` (enforced by ESLint).
- **Authorization integration**: Skills are permission-controlled via group configuration using the `skills` permission key.

### Skill Metadata (SKILL.md frontmatter)

```yaml
---
name: my-skill           # Lowercase alphanumeric with hyphens, max 64 chars
description: "Brief description"  # Max 1024 chars
license: MIT
compatibility: ">=1.0.0"
allowed-tools: [webSearch, iFinder]
---

# Skill Instructions

The markdown body contains the actual instructions injected into the LLM system prompt.
```

### Authorization

Skills are integrated with the group permission system. The `skills` permission key in `groups.json` controls which groups can install or use specific skills:

```json
{
  "groups": {
    "admin": {
      "permissions": {
        "skills": ["*"]
      }
    }
  }
}
```

## Authentication & Authorization

The system implements a flexible multi-mode authentication architecture supporting various enterprise scenarios:

### Authentication Modes

```mermaid
graph TB
    subgraph "Authentication Modes"
        Anonymous[Anonymous Access]
        Local[Local Authentication]
        OIDC[OpenID Connect]
        Proxy[Proxy Authentication]
        JWT[JWT Authentication]
        LDAP[LDAP/NTLM]
        Teams[Microsoft Teams]
    end
    
    subgraph "Authorization Layer"
        Groups[Group System]
        Permissions[Permissions Engine]
        Inheritance[Group Inheritance]
    end
    
    Anonymous --> Groups
    Local --> Groups
    OIDC --> Groups
    Proxy --> Groups
    JWT --> Groups
    LDAP --> Groups
    Teams --> Groups
    Groups --> Permissions
    Groups --> Inheritance
```

### Group Inheritance System

The authorization system supports hierarchical group inheritance:

```mermaid
graph TD
    Admin[admin] --> Users[users]
    Users --> Authenticated[authenticated]
    Authenticated --> Anonymous[anonymous]
    
    Admin -.-> AdminPerms["• Full system access<br/>• All apps & models<br/>• Administrative functions"]
    Users -.-> UserPerms["• Extended permissions<br/>• Selected apps<br/>• Limited admin access"]
    Authenticated -.-> AuthPerms["• Basic access<br/>• Public apps<br/>• Chat functionality"]
    Anonymous -.-> AnonPerms["• Public resources<br/>• Read-only access<br/>• Limited features"]
```

#### Group Configuration Structure

```json
{
  "groups": {
    "admin": {
      "id": "admin",
      "name": "Administrators",
      "inherits": ["users"],
      "permissions": {
        "apps": ["*"],
        "models": ["*"],
        "adminAccess": true
      },
      "mappings": ["Admins", "IT-Team"]
    }
  }
}
```

### Authentication Flow

```mermaid
sequenceDiagram
    participant Client
    participant Middleware as Auth Middleware
    participant Provider as Auth Provider
    participant Authorization as Authorization Engine
    participant Groups as Group System
    
    Client->>Middleware: Request with Credentials
    Middleware->>Provider: Validate Credentials
    Provider->>Middleware: Authentication Result
    
    alt Authentication Success
        Middleware->>Groups: Load User Groups
        Groups->>Authorization: Resolve Permissions
        Authorization->>Authorization: Apply Inheritance
        Authorization->>Middleware: Enhanced User Object
        Middleware->>Client: Authorized Response
    else Authentication Failed
        Middleware->>Client: 401 Unauthorized
    end
```

### Permission Resolution Process

1. **Group Loading**: Load user's assigned groups from configuration
2. **Inheritance Resolution**: Resolve parent group permissions recursively
3. **Permission Merging**: Combine permissions from all inherited groups
4. **Resource Filtering**: Filter available resources based on merged permissions
5. **Caching**: Cache resolved permissions for performance

## Configuration Management

The system uses a sophisticated configuration management system with caching and validation:

### Configuration Architecture

```mermaid
graph TB
    subgraph "Configuration Sources"
        JSON[JSON Files]
        ENV[Environment Variables]
        Defaults[Default Values]
    end
    
    subgraph "Configuration Cache"
        Loader[Config Loader]
        Cache[Memory Cache]
        Validator[Schema Validator]
    end
    
    subgraph "Configuration Types"
        Platform[Platform Config]
        Apps[Apps Config]
        Models[Models Config]
        Groups[Groups Config]
        UI[UI Config]
    end
    
    JSON --> Loader
    ENV --> Loader
    Defaults --> Loader
    Loader --> Validator
    Validator --> Cache
    Cache --> Platform
    Cache --> Apps
    Cache --> Models
    Cache --> Groups
    Cache --> UI
```

### Configuration Loading Process

```javascript
// Configuration loading with validation and caching
class ConfigCache {
  async loadConfiguration(type) {
    // 1. Check memory cache
    if (this.cache.has(type)) {
      return this.cache.get(type);
    }
    
    // 2. Load from file system
    const config = await this.loadFromFile(type);
    
    // 3. Resolve environment variables
    const resolved = this.resolveEnvVars(config);
    
    // 4. Validate against schema
    const validated = await this.validateConfig(type, resolved);
    
    // 5. Apply post-processing (e.g., group inheritance)
    const processed = await this.postProcessConfig(type, validated);
    
    // 6. Cache result
    this.cache.set(type, processed);
    
    return processed;
  }
}
```

### Schema Validation

All configurations use Zod schemas for runtime validation:

```javascript
// Example: App configuration schema
const AppConfigSchema = z.object({
  id: z.string(),
  name: z.record(z.string(), z.string()),
  description: z.record(z.string(), z.string()),
  system: z.record(z.string(), z.string()),
  variables: z.array(VariableSchema).optional(),
  permissions: z.array(z.string()).optional()
});
```

## Request/Response Flow

### Complete Request Processing Pipeline

```mermaid
sequenceDiagram
    participant Client as React Client
    participant CORS as CORS Middleware
    participant Auth as Auth Middleware
    participant Route as Route Handler
    participant Service as Business Service
    participant Cache as Config Cache
    participant Adapter as LLM Adapter
    participant Stream as SSE Stream
    
    Client->>CORS: HTTP Request
    CORS->>Auth: CORS Validated
    Auth->>Auth: Authenticate User
    Auth->>Auth: Load Permissions
    Auth->>Route: Authorized Request
    Route->>Service: Business Logic
    Service->>Cache: Load Configuration
    Service->>Adapter: Prepare LLM Request
    Adapter->>Adapter: Call LLM API
    
    alt Streaming Response
        loop Stream Chunks
            Adapter->>Stream: Response Chunk
            Stream->>Client: SSE Event
        end
    else Non-Streaming
        Adapter->>Service: Complete Response
        Service->>Route: Processed Response
        Route->>Client: HTTP Response
    end
```

### Error Handling Flow

```mermaid
graph TB
    Request[Incoming Request] --> Validation{Validation}
    Validation -->|Valid| Processing[Request Processing]
    Validation -->|Invalid| ValidationError[400 Bad Request]
    
    Processing --> Authentication{Authentication}
    Authentication -->|Success| Authorization{Authorization}
    Authentication -->|Failed| AuthError[401 Unauthorized]
    
    Authorization -->|Authorized| BusinessLogic[Business Logic]
    Authorization -->|Forbidden| PermissionError[403 Forbidden]
    
    BusinessLogic --> LLMCall{LLM API Call}
    LLMCall -->|Success| Response[Successful Response]
    LLMCall -->|Error| LLMError[500 Internal Error]
    
    ValidationError --> ErrorHandler[Error Handler]
    AuthError --> ErrorHandler
    PermissionError --> ErrorHandler
    LLMError --> ErrorHandler
    
    ErrorHandler --> Client[Client Response]
    Response --> Client
```

## Component Interactions

### System Component Dependencies

```mermaid
graph TB
    subgraph "Frontend Layer"
        React[React Components]
        API[API Client]
        State[State Management]
    end
    
    subgraph "Backend Layer"
        Express[Express Server]
        Middleware[Middleware Stack]
        Services[Business Services]
    end
    
    subgraph "Data Layer"
        ConfigCache[Configuration Cache]
        Sources[Source Handlers]
        Adapters[LLM Adapters]
    end
    
    subgraph "External Layer"
        LLMs[LLM Providers]
        Files[File System]
        External[External APIs]
    end
    
    React --> API
    API --> Express
    Express --> Middleware
    Middleware --> Services
    Services --> ConfigCache
    Services --> Sources
    Services --> Adapters
    Sources --> Files
    Adapters --> LLMs
    Sources --> External
```

### Inter-Service Communication

```mermaid
sequenceDiagram
    participant ChatService
    participant RequestBuilder
    participant ConfigCache
    participant SourceService
    participant AgentLoop
    participant LLMClient
    participant ToolLoader as runTool

    ChatService->>RequestBuilder: prepareChatRequest()
    RequestBuilder->>ConfigCache: Load App / Model / Tool Config
    ConfigCache->>RequestBuilder: Configuration
    RequestBuilder->>SourceService: Resolve app sources (prompt templates)
    SourceService->>RequestBuilder: Enriched Context
    RequestBuilder->>ChatService: Prepared Request (messages, tools, options)
    ChatService->>AgentLoop: run({ kind: 'chat', seams, channel, executeTool })
    loop Each model round
        AgentLoop->>LLMClient: execute()
        LLMClient->>AgentLoop: Streamed chunks / tool calls
        AgentLoop->>ToolLoader: runTool(toolId, args)
        ToolLoader->>SourceService: source_* tools query sources
        SourceService->>ToolLoader: Tool Result
        ToolLoader->>AgentLoop: Tool Result
    end
    AgentLoop->>ChatService: LoopResult
```

## Security Architecture

### Security Layers

```mermaid
graph TB
    subgraph "Network Security"
        CORS[CORS Protection]
        HTTPS[HTTPS/TLS]
        Headers[Security Headers]
    end
    
    subgraph "Authentication Security"
        MultiAuth[Multi-Mode Auth]
        TokenValidation[Token Validation]
        SessionManagement[Session Management]
    end
    
    subgraph "Authorization Security"
        RBAC[Role-Based Access]
        ResourceFiltering[Resource Filtering]
        PermissionValidation[Permission Validation]
    end
    
    subgraph "Data Security"
        InputValidation[Input Validation]
        OutputSanitization[Output Sanitization]
        ConfigValidation[Config Validation]
    end
    
    CORS --> MultiAuth
    HTTPS --> MultiAuth
    Headers --> MultiAuth
    MultiAuth --> RBAC
    TokenValidation --> RBAC
    SessionManagement --> RBAC
    RBAC --> InputValidation
    ResourceFiltering --> InputValidation
    PermissionValidation --> InputValidation
```

### Security Best Practices Implemented

1. **Authentication**:
   - Multiple authentication modes for different deployment scenarios
   - JWT token validation with configurable expiration
   - Secure session management with httpOnly cookies

2. **Authorization**:
   - Group-based permissions with inheritance
   - Resource-level access control
   - Dynamic permission resolution

3. **Input Validation**:
   - Zod schema validation for all inputs
   - Request size limiting
   - Path traversal protection

4. **Output Security**:
   - Content sanitization for user-generated content
   - XSS protection in markdown rendering
   - Secure error messages without information leakage

5. **Network Security**:
   - Comprehensive CORS configuration
   - Security headers (HSTS, CSP, etc.)
   - API rate limiting

## Performance & Scalability

### Performance Optimizations

```mermaid
graph TB
    subgraph "Caching Strategy"
        ConfigCache[Configuration Cache]
        PermissionCache[Permission Cache]
        ContentCache[Content Cache]
    end
    
    subgraph "Scalability Features"
        Clustering[Node.js Clustering]
        LoadBalancing[Load Balancing]
        StatelessDesign[Stateless Design]
    end
    
    subgraph "Resource Optimization"
        LazyLoading[Lazy Loading]
        Streaming[Response Streaming]
        Compression[Response Compression]
    end
    
    ConfigCache --> Clustering
    PermissionCache --> Clustering
    ContentCache --> Clustering
    Clustering --> LazyLoading
    LoadBalancing --> LazyLoading
    StatelessDesign --> LazyLoading
```

### Scalability Considerations

1. **Horizontal Scaling**:
   - Stateless server design enables easy horizontal scaling
   - Node.js clustering for multi-core utilization
   - Load balancer support with session affinity

2. **Caching Strategy**:
   - In-memory configuration caching
   - Permission resolution caching
   - Source content caching with TTL

3. **Resource Management**:
   - Request throttling and rate limiting
   - Memory-efficient streaming responses
   - Garbage collection optimization

4. **Database-Free Design**:
   - JSON-based configuration eliminates database bottlenecks
   - File-system caching reduces I/O operations
   - Configuration hot-reloading without service interruption

## Shared Components

The `/shared` directory contains code used by both client and server:

- **`localize.js`**: Internationalization utilities and helpers
- **`unifiedEventSchema.js`**: Common event schema for telemetry
- **`i18n/`**: Translation files for multiple languages

This structure enables code reuse and maintains consistency across the full-stack application while helping new developers quickly locate features and shared utilities.

## Development Testing

### Server Startup Validation

After any architectural changes or refactoring, validate server startup:

```bash
# Quick server startup test
timeout 10s node server/server.js || echo "Server startup check completed"

# Full development environment test
timeout 15s npm run dev || echo "Development environment startup check completed"
```

This prevents deployment of code with import errors, missing dependencies, or runtime issues.

---

## Related Documentation

For deeper understanding of specific architectural components:

- [Architecture Diagrams](diagrams.md) - Visual system representations and data flows
- [Developer Onboarding](developer-onboarding.md) - Development environment and patterns
- [Projects](projects.md) - Knowledge architecture: projects, items, provider and tools
- [External Authentication](external-authentication.md) - Authentication system architecture
- [Security Guide](security.md) - Security architecture and implementation
- [Platform Configuration](platform.md) - Configuration system architecture
- [Server Configuration](server-config.md) - Production deployment considerations
- [Troubleshooting](troubleshooting.md) - Common architectural issues and solutions
- [Configuration Validation](configuration-validation.md) - Config system validation patterns
