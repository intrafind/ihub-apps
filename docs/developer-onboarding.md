---
description: "Set up a development environment and learn the project's structure and workflow."
audience: developer
type: tutorial
---

# Developer Onboarding

Welcome to the iHub Apps development team! This guide will help you get up and running quickly and understand the project architecture, development workflow, and best practices.

## Table of Contents

1. [Quick Start Guide](#quick-start-guide)
2. [Project Overview](#project-overview)
3. [Development Environment Setup](#development-environment-setup)
4. [Codebase Tour](#codebase-tour)
5. [Development Workflow](#development-workflow)
6. [Architecture Deep Dive](#architecture-deep-dive)
7. [Common Development Tasks](#common-development-tasks)
8. [Debugging and Troubleshooting](#debugging-and-troubleshooting)
9. [Testing Strategy](#testing-strategy)
10. [Best Practices and Conventions](#best-practices-and-conventions)
11. [Next Steps and Specialization Areas](#next-steps-and-specialization-areas)

## Quick Start Guide

### 30-Second Setup ⚡

```bash
# 1. Clone and install dependencies
git clone <repository>
cd ihub-apps
npm run install:all

# 2. Start development environment
npm run dev

# 3. Open browser to http://localhost:5173
```

**That's it!** The application works immediately with no configuration required.

### Verify Your Setup

```bash
# Test server startup
timeout 10s npm run server || echo "✅ Server startup test complete"

# Test client build
cd client && npm run build

# Run linting (ensure code quality)
npm run lint:fix

# Test LLM adapters (optional - requires API keys)
npm run test:all
```

### First Contribution Checklist

- [ ] Clone repository and run `npm run install:all`
- [ ] Start development with `npm run dev`
- [ ] Access http://localhost:5173 and explore the interface
- [ ] Make a small change (e.g., edit a label in the UI)
- [ ] Run `npm run lint:fix` before committing
- [ ] Test your change works in both development and production build

## Project Overview

### What is iHub Apps?

iHub Apps is an enterprise-grade platform for creating, managing, and deploying AI-powered applications. Think of it as a "Slack for AI" - it provides:

- **30+ Pre-built AI Applications**: Chat, translation, summarization, analysis, and more
- **Multi-LLM Support**: OpenAI, Anthropic, Google, Mistral, and local models
- **Enterprise Authentication**: Anonymous, Local, OIDC, Proxy, and Microsoft Teams
- **Flexible Configuration**: JSON-based configuration without database dependencies
- **Real-time Chat**: Streaming responses with tool calling support
- **Admin Interface**: Complete management UI for apps, models, users, and settings

### Core Value Proposition

1. **Zero Database**: Everything runs from JSON configuration files
2. **Instant Setup**: Works immediately without complex configuration
3. **Enterprise Ready**: Multi-tenant authentication and authorization
4. **Extensible**: Plugin architecture for custom tools and sources
5. **Scalable**: Node.js clustering and stateless design

### Technology Stack

```mermaid
graph TB
    subgraph "Frontend"
        React[React 18 + Vite]
        TailwindCSS[Tailwind CSS]
        Router[React Router]
    end
    
    subgraph "Backend" 
        Node[Node.js 26+]
        Express[Express.js]
        Clustering[Node.js Clustering]
    end
    
    subgraph "AI Integration"
        OpenAI[OpenAI API]
        Anthropic[Anthropic API]
        Google[Google AI API]
        Mistral[Mistral API]
        Local[Local Models]
    end
    
    React --> Express
    Express --> OpenAI
    Express --> Anthropic  
    Express --> Google
    Express --> Mistral
    Express --> Local
```

## Development Environment Setup

### Prerequisites

- **Node.js 26+**: Download from [nodejs.org](https://nodejs.org)
- **Git**: Version control
- **Code Editor**: VS Code recommended with these extensions:
  - ES7+ React/Redux/React-Native snippets
  - Prettier - Code formatter
  - ESLint
  - Tailwind CSS IntelliSense

### Step-by-Step Setup

#### 1. Clone and Install

```bash
git clone <repository-url>
cd ihub-apps

# Install dependencies for all components
npm run install:all

# This installs:
# - Root dependencies (build tools, linting)
# - Client dependencies (React, Vite, Tailwind)
# - Server dependencies (Express, LLM adapters)
```

#### 2. Configure Environment (Optional)

```bash
# Optional: create .env for process settings such as PORT
cp config.env .env
```

**Note**: Add provider API keys in the setup wizard or under **Admin → Providers** once the app is running. They are optional for UI development.

#### 3. Start Development Environment

```bash
# Start both server and client with hot reload
npm run dev

# Or start individually:
npm run server    # Start server only (port 3000)
npm run client    # Start client only (port 5173)
```

#### 4. Verification Steps

```bash
# ✅ Server Health Check
curl http://localhost:3000/api/health

# ✅ Client Access
open http://localhost:5173

# ✅ Admin Panel Access
open http://localhost:5173/admin

# ✅ API Documentation
open http://localhost:3000/api-docs
```

### Browser Developer Setup

Install these browser extensions for enhanced development:

- **React Developer Tools**: Debug React components
- **Redux DevTools**: State management debugging (if using Redux)
- **Tailwind CSS DevTools**: Inspect Tailwind classes

### Docker Development (Alternative)

```bash
# Build development container
npm run docker:build:dev

# Start with hot reload and volume mounting
npm run docker:run:dev

# Access at http://localhost:5173
```

## Codebase Tour

### High-Level Structure

```
ihub-apps/
├── 📁 client/          # React frontend application
├── 📁 server/          # Node.js Express backend
├── 📁 contents/        # JSON configuration files
├── 📁 shared/          # Code shared between client/server
├── 📁 docs/           # Documentation (mdBook format)
├── 📁 docker/         # Docker configuration
└── 📁 teams/          # Microsoft Teams integration
```

### 🎯 Key Entry Points

Start exploring from these important files:

#### Server Entry Points
- **`server/server.js`** - Entry point; `server/startup/` holds the primary, the worker, the ordered route table and shutdown
- **`server/routes/chat/dataRoutes.js`** - Primary API endpoints
- **`server/configCache.js`** - Configuration loading system
- **`server/services/chat/ChatService.js`** - Core chat functionality

#### Client Entry Points
- **`client/src/App.jsx`** - Main React application
- **`client/src/features/apps/pages/AppChat.jsx`** - Chat interface
- **`client/src/shared/contexts/AuthContext.jsx`** - Authentication
- **`client/src/pages/UnifiedPage.jsx`** - Dynamic page rendering

#### Configuration Files
- **`contents/config/platform.json`** - Core platform settings
- **`contents/apps/`** - AI application definitions (individual JSON files per app)
- **`contents/models/`** - LLM model configurations (individual JSON files per model)

### 📂 Feature-Based Architecture

The codebase uses feature-based organization:

```
features/
├── apps/           # AI application management
│   ├── components/ # App-specific UI components  
│   ├── pages/      # App pages (AppChat, AppsList)
│   └── hooks/      # Custom React hooks for app logic
├── auth/           # Authentication & authorization
├── admin/          # Administrative interface
├── chat/           # Chat messaging interface
├── canvas/         # Rich text editing canvas
└── upload/         # File upload functionality
```

### 🔧 Server Architecture Layers

```
server/
├── routes/         # API route handlers (by feature)
├── services/       # Business logic services
├── middleware/     # Express middleware (auth, CORS)
├── adapters/       # LLM provider integrations
├── sources/        # Content source handlers
├── tools/          # LLM tool implementations
├── validators/     # Zod schema validators
└── utils/          # Utility functions
```

### 🎨 Frontend Component Organization

```
src/
├── features/       # Feature modules (domain logic)
├── shared/         # Reusable components & contexts
│   ├── components/ # UI components (Layout, Icon, etc.)
│   ├── contexts/   # React Context providers
│   └── hooks/      # Shared custom hooks
├── pages/          # Page components and routing
├── api/            # API client and request handling
└── utils/          # Client-side utilities
```

### 📄 Configuration System

The app uses JSON configuration files instead of a database:

```
contents/
├── apps/          # AI app definitions (individual .json files)
├── models/        # LLM model configs (individual .json files)
├── config/        # Core configuration
│   ├── platform.json  # Server settings, auth config
│   ├── groups.json    # User groups & permissions
│   └── ui.json        # UI customization
├── pages/         # Static/dynamic page content
│   ├── en/        # English content
│   └── de/        # German content
└── sources/       # Content sources for AI apps
```

## Development Workflow

### Daily Development Cycle

```bash
# 1. Start development environment
npm run dev

# 2. Make changes to code
# - Edit files in client/src/ or server/
# - Hot reload automatically updates the app

# 3. Verify changes work
# - Test in browser at http://localhost:5173
# - Check console for errors

# 4. Run code quality checks
npm run lint:fix     # Fix linting issues
npm run format:fix   # Fix formatting

# 5. Test server startup (after server changes)
timeout 10s npm run server

# 6. Commit changes (pre-commit hooks run automatically)
git add .
git commit -m "feat: add new feature"
```

### Code Quality Tools

The project uses automated code quality tools:

```bash
# ESLint - JavaScript/React linting
npm run lint          # Check for issues
npm run lint:fix      # Auto-fix issues

# Prettier - Code formatting  
npm run format        # Check formatting
npm run format:fix    # Auto-format code

# Pre-commit hooks automatically run on git commit
# Uses husky + lint-staged for staged file checks
```

### Branch Strategy

```bash
# Create feature branch
git checkout -b feature/your-feature-name

# Make changes and commit
git add .
git commit -m "feat: describe your change"

# Push and create pull request
git push origin feature/your-feature-name
```

### Build and Deployment

```bash
# Development build (with hot reload)
npm run dev

# Production build
npm run prod:build

# Test production build locally
npm run start:prod

# Build standalone binary
npm run build:binary

# Docker builds
npm run docker:build         # Standard build
npm run docker:build:prod    # Production optimized
```

## Architecture Deep Dive

### Request Flow Overview

```mermaid
sequenceDiagram
    participant Client as React Client
    participant Server as Express Server
    participant Config as Config Cache
    participant LLM as LLM Provider
    
    Client->>Server: API Request
    Server->>Server: Authenticate & Authorize
    Server->>Config: Load Configuration
    Config->>Server: Return Config
    Server->>LLM: Process with AI
    LLM->>Server: AI Response
    Server->>Client: JSON/Stream Response
```

### Authentication Architecture

The system supports multiple authentication modes:

```mermaid
graph TB
    subgraph "Auth Modes"
        Anonymous[Anonymous Access]
        Local[Username/Password]
        OIDC[OpenID Connect/SSO]
        Proxy[Reverse Proxy Headers]
        Teams[Microsoft Teams]
    end
    
    subgraph "Authorization"
        Groups[User Groups]
        Permissions[Resource Permissions]
        Inheritance[Group Inheritance]
    end
    
    Anonymous --> Groups
    Local --> Groups
    OIDC --> Groups
    Proxy --> Groups
    Teams --> Groups
```

**Key Files**:
- `server/middleware/authRequired.js` - Authentication middleware
- `server/utils/authorization.js` - Permission system
- `client/src/shared/contexts/AuthContext.jsx` - Client auth state

### Configuration Management

```mermaid
graph LR
    JSON[JSON Files] --> Cache[Config Cache]
    ENV[Environment Variables] --> Cache
    Cache --> API[API Endpoints]
    Cache --> Services[Business Services]
    API --> Client[React Client]
```

**Configuration Flow**:
1. JSON files loaded from `contents/` directory
2. Environment variables override JSON values
3. Configurations cached in memory for performance
4. Hot-reloading for most config changes (no restart required)

### Chat Service Architecture

```mermaid
graph TB
    Routes[sessionRoutes, scheduler, /v1] --> ChatService[Chat Service]
    ChatService --> RequestBuilder[Request Builder]
    ChatService --> ChatHost[Chat Host]
    ChatHost --> RunService[Run Service]
    ChatHost --> Projection[chatChannel + chatSeams]
    RunService --> AgentLoop[Agent Loop]
    RunService --> ToolRunner[Tool Runner]

    RequestBuilder --> Templates[Process Templates]
    AgentLoop --> LLMClient[LLM Client]
    ToolRunner --> Tools[runTool]
    LLMClient --> LLMAdapter[LLM Adapter]
    Tools --> External[External APIs]

    Projection --> SSE[Server-Sent Events]
    SSE --> Client[Client Stream]
```

**Key Components**:
- `ChatService.js` - One chat turn: `prepareChatRequest()`, `runTurn()`
- `../run/hosts/ChatHost.js` - The turn itself: ledger, stored question and answer, frames; hands the
  model part to the run service
- `../run/RunService.js` - Every run on the agent loop: a chat turn, a scheduled run, an app turn of
  `/v1`, MCP, A2A: `run(spec, host)` with a frozen run context (`RunContext.js`)
  and the seams of `seamProfiles.js` (see [agent-loop.md](agent-loop.md#the-run-service))
- `../run/ToolRunner.js` - The one way a tool call reaches a tool; re-checks the run's grant
- `RequestBuilder.js` - Resolves app, model, messages, tools and options (template processing)
- `chatChannel.js` / `chatSeams.js` - Project loop chunks and tool events onto chat SSE events
- `chatErrors.js` / `chatTelemetry.js` - Localized error payloads, usage and metrics per model call
- `server/services/loop/AgentLoop.js` - The shared tool loop (see [agent-loop.md](agent-loop.md))
- `server/services/loop/LLMClient.js` - The one way to call a model (see [llm-client.md](llm-client.md))

**Rules the architecture tests enforce** (`server/tests/architecture/`): model work and tool
calls go through the run service and the tool runner (no `agentLoop.run(`, `new AgentLoop(` or
`runTool(` elsewhere, except the frozen legacy workflow executors); an outbound connection in
`server/tools` or `server/services/run` goes through `httpFetch()` / `createAgent()` /
`getWebSocketTlsOptions()` / `getTlsBypassOptions()`; no `node:vm`, `eval(` or `new Function(`
outside a reviewed list. The run-caller and dynamic-code guards take reviewed exceptions: an
entry with its reason in `runCallersAllowList.json` or `dynamicCodeAllowList.json`. The
outbound-connection guard has no allow-list: a flagged call is changed to use the
`server/utils/httpConfig.js` helpers.

For detailed architecture information, see [docs/architecture.md](architecture.md).

## Common Development Tasks

### Adding a New AI Application

The usual way is the admin UI: **Admin → Apps → New app** creates the app, opens its editor and
lets you test it in a chat beside the form (see [Build your first app](app-quickstart.md)). The
code of that page is in `client/src/features/admin/pages/AdminAppCreatePage.jsx` and
`client/src/features/admin/components/app-create/`; the draft endpoint is
`POST /api/admin/apps/_generate` (`server/routes/admin/appBuilder.js`).

To add an app as a file instead:

1. **Create App Configuration** (e.g., `contents/apps/my-new-app.json`):
```json
{
  "id": "my-new-app",
  "name": {
    "en": "My New App",
    "de": "Meine Neue App"
  },
  "description": {
    "en": "Describe what your app does",
    "de": "Beschreiben Sie, was Ihre App macht"
  },
  "system": {
    "en": "You are a helpful assistant that...",
    "de": "Du bist ein hilfreicher Assistent, der..."
  },
  "color": "#4F46E5",
  "icon": "lightbulb"
}
```

   The `id` allows lowercase letters, digits, dots, hyphens and underscores, at most 50
   characters. A file without `enabled` is a published app.

2. **Test the App**:
   - Apps reload by themselves; a restart is not needed
   - Navigate to http://localhost:5173
   - Find your new app in the list
   - Test chat functionality

### Adding a New LLM Model

1. **Create Model Configuration** (e.g., `contents/models/my-custom-model.json`):
```json
{
  "id": "my-custom-model",
  "name": { "en": "My Custom Model" },
  "provider": "openai",
  "apiEndpoint": "https://api.example.com/v1/chat/completions",
  "contextWindow": 8000,
  "maxTokens": 2000,
  "streaming": true,
  "toolCalling": true
}
```

2. **Update Server Adapter** (if needed):
   - Check existing adapters in `server/adapters/`
   - Create new adapter if provider is unsupported
   - Register adapter in `server/adapters/index.js`

### Customizing the UI

1. **Edit UI Configuration** (`contents/config/ui.json`):
```json
{
  "branding": {
    "title": "My AI Platform",
    "logo": "/path/to/logo.png",
    "favicon": "/path/to/favicon.ico"
  },
  "theme": {
    "primaryColor": "#3b82f6",
    "backgroundColor": "#ffffff"
  }
}
```

2. **Add Custom CSS** (if needed):
   - Edit `client/src/App.css`
   - Use Tailwind CSS classes for styling
   - Follow existing component patterns

3. **Change the Tailwind Theme** (colors, fonts, plugins, scanned paths):
   - Edit `client/tailwind.css` — Tailwind v4 is configured in CSS (`@theme`,
     `@plugin`, `@custom-variant`, `@source`), not in a `tailwind.config.js`
   - The client has four CSS entry points (`src/App.css`, `office/office.css`,
     `extension/extension.css`, `nextcloud/nextcloud.css`); each imports
     `client/tailwind.css`, so theme changes only need to be made once

### Adding User Groups and Permissions

1. **Configure Groups** (`contents/config/groups.json`):
```json
{
  "groups": {
    "developers": {
      "id": "developers",
      "name": "Developers",
      "inherits": ["users"],
      "permissions": {
        "apps": ["chat", "translator", "summarizer"],
        "models": ["gpt-4", "claude-3-sonnet"],
        "adminAccess": false
      }
    }
  }
}
```

2. **Test Permissions**:
   - Configure authentication mode in `platform.json`
   - Create test users and assign to groups
   - Verify access restrictions work correctly

### Creating Custom Tools for LLMs

1. **Implement Tool** (`server/tools/myCustomTool.js`):
```javascript
export const myCustomTool = {
  name: 'my_custom_tool',
  description: 'Describe what your tool does',
  parameters: {
    type: 'object',
    properties: {
      input: {
        type: 'string',
        description: 'Input parameter description'
      }
    },
    required: ['input']
  },
  execute: async (parameters) => {
    // Implement your tool logic
    return `Result for: ${parameters.input}`;
  }
};
```

2. **Register Tool** (`server/services/tools/catalog.js`):
```javascript
import { myCustomTool } from './tools/myCustomTool.js';

export const tools = [
  // ... existing tools
  myCustomTool
];
```

### Adding Content Sources

1. **Implement Source Handler** (`server/sources/MySourceHandler.js`):
```javascript
export class MySourceHandler extends SourceHandler {
  constructor() {
    super('my-source', 'My Custom Source');
  }

  async loadContent(sourceConfig) {
    // Implement content loading logic
    return {
      content: 'Loaded content...',
      metadata: { source: 'my-source' }
    };
  }
}
```

2. **Register Handler** (`server/sources/index.js`):
```javascript
import { MySourceHandler } from './MySourceHandler.js';

export const sourceHandlers = [
  // ... existing handlers
  new MySourceHandler()
];
```

## Debugging and Troubleshooting

### Dependencies Out of Date After a Pull

**Symptom**: after pulling, a page fails to open in the dev server, and Vite shows an overlay such
as:

```text
[plugin:vite:import-analysis] Failed to resolve import "highlight.js/lib/languages/bash"
from "src/features/admin/utils/docsHighlight.js". Does the file exist?
```

The admin Documentation and What's New pages, for example, need `highlight.js`. The rest of the
app still works, so the cause is easy to miss: a dependency was added to `client/package.json` (or
the root or server `package.json`) since your last install.

**Fix**: install the dependencies of all three packages again, then restart the dev server:

```bash
npm run install:all
npm run dev
```

`npm run dev` checks this before it starts (`scripts/check-installed-deps.js`, run as `predev`).
When a declared package is missing, or installed in a version outside its range, it lists the
packages per `package.json` and stops with the command above. The check is skipped when `CI` is
set or `NODE_ENV=production`; set `SKIP_DEPS_CHECK=1` to start anyway.

### Server Debugging

1. **Enable Debug Logging**:
```bash
# Set debug environment variable
export DEBUG=ihub:*
npm run server
```

2. **Common Server Issues**:
```bash
# Port already in use
lsof -ti:3000 | xargs kill -9

# Configuration errors
npm run server 2>&1 | grep -i error

# Check server health
curl http://localhost:3000/api/health
```

3. **Server Logs**:
   - Server logs to console in development
   - Check for import/export errors
   - Validate JSON configuration files

### Client Debugging

1. **Browser Developer Tools**:
   - Open DevTools (F12)
   - Check Console tab for errors
   - Network tab for API request failures
   - React DevTools for component debugging

2. **Common Client Issues**:
```bash
# Clear browser cache
# Hard refresh: Ctrl+Shift+R (Windows) or Cmd+Shift+R (Mac)

# Node modules issues
rm -rf client/node_modules
cd client && npm install

# Build errors
cd client && npm run build 2>&1 | head -20
```

3. **Hot Reload Issues**:
```bash
# Restart development server
npm run dev

# Check Vite configuration
cd client && cat vite.config.js
```

### Authentication Debugging

1. **Enable Auth Debug Mode**:
```json
// contents/config/platform.json
{
  "auth": {
    "debug": true
  }
}
```

2. **Test Authentication**:
```bash
# Test authentication endpoints
cd server && node tests/authentication-security.test.js
```

3. **Common Auth Issues**:
   - Check JWT token format and expiration
   - Verify group mappings and permissions
   - Test with different auth modes
   - Check CORS configuration for cross-origin issues

### Configuration Issues

1. **Validate Configuration**:
```bash
# Check JSON syntax
cd contents/config && for f in *.json; do echo "Checking $f"; node -e "JSON.parse(require('fs').readFileSync('$f', 'utf8'))"; done
```

2. **Configuration Loading**:
   - Check `server/configCache.js` for loading errors
   - Verify file paths and permissions
   - Test configuration hot-reloading

3. **Schema Validation**:
   - Check `server/validators/` for schema definitions
   - Run validation manually if needed
   - Verify required fields are present

### Performance Issues

1. **Profile Server Performance**:
```bash
# Start with profiling
node --prof server/server.js

# Analyze profile
node --prof-process isolate-*.log > profile.txt
```

2. **Client Performance**:
   - Use React DevTools Profiler
   - Check for unnecessary re-renders
   - Optimize large component trees
   - Profile bundle size with `npm run build`

3. **Memory Issues**:
   - Monitor memory usage in Node.js
   - Check for memory leaks in long-running processes
   - Optimize configuration caching

## Testing Strategy

### Automated Tests

The project includes comprehensive testing:

```bash
# Run all LLM adapter tests
npm run test:all

# Run every server test (node:test and jest files under server/tests)
npm run test:server

# Test specific adapters, or filter server tests by path substring
npm run test:adapters
node scripts/run-server-tests.js toolCalling
```

### CI Tiers

Tests run in tiers, so a pull request gets a fast answer and slow tests still run.

| Tier | Workflow | What runs | When |
|---|---|---|---|
| Pull request gate | `unit-tests.yml` | `npm run test:quick`: the client unit tests and every server test of the `pr` tier | every pull request; `npm run test:docs` when it changes no code (see below) |
| Required check | `pr.yml`, job **pr-tests** | waits for every check below that a pull request runs, and fails when one failed | every pull request |
| Docker image | `docker-check.yml` | builds `docker/Dockerfile`, starts the image and checks `/api/health`; nothing is pushed. A Trivy scan for critical findings is advisory here | pull requests that change the server, `shared/`, `docker/` or the lockfiles |
| Lint and format | `lint.yml` | `npm run lint` (fails on an ESLint error) and `npm run format` (Prettier check) and `npm run lint:lockfiles` (each `package-lock.json` matches its `package.json`); it changes nothing, fix locally with `npm run lint-format:fix` | every pull request |
| Integration | `integration-tests.yml` | the integration suite, a boot check of the real server, and an upgrade from the last stable release | every pull request |
| End-to-end gate | `e2e.yml`, jobs **Agents and chat (gate)** and **Golden difference list** | the `@gate` browser tests and the checks of the golden difference list | every pull request |
| Fault smoke | `e2e.yml`, job **Fault tests (smoke)** | the fault tests whose file name carries the tag `smoke` (`npm run test:faults:smoke`): a write in flight and a model answer that streams when the server dies (`durable-flush.smoke.fault.test.js`) | every pull request |
| Full end-to-end | `e2e.yml`, job **Agents (full suite and transport matrix)** | every browser test of the agents suite | every night, called by `nightly.yml`; also started by hand |
| Release gate | `release-gate.yml`, called by `build-binaries.yml` and `docker-ci.yml` | `npm run test:quick` and the boot check on the exact commit of the release; when it fails, no binary and no image is built or published | every published release; a rebuild by hand skips it |
| Nightly | `nightly.yml` | the fault tier (`npm run test:faults`), the quarantine check, the end-to-end suite on Chromium, Firefox and WebKit, the full end-to-end job above, and a load smoke on the fake LLM (`npm run loadtest:smoke`) | every night at 02:17 UTC; by hand; the fault tier alone on a pull request with the label `run-faults` |

A server test is in the `pr` tier unless its path puts it into the `nightly` tier. `node scripts/run-server-tests.js --list` shows how many files each tier has. Put a test into the nightly tier only when it starts real server processes or runs for minutes.

The runner tiers, the quarantine list and the test tools for runs (scripted model, fake clock, golden tests, difference list, fault harness) are described in [Testing Runs](run-testing.md).

#### What a pull request runs

Every check of a pull request starts from one workflow, **Pull request** (`.github/workflows/pr.yml`). Its first job, **Changed areas** (`.github/workflows/changed-areas.yml`), sorts the changed files into areas with `scripts/ci-changed-areas.js`. The workflows it calls get those areas, and each heavy job is skipped when its area is untouched.

**`pr-tests` is the one required status check.** It waits for every job of `pr.yml` and fails when one of them failed or was cancelled; a skipped job counts as passed. To make a new check block merges, call its workflow from `pr.yml` and add the job to the `needs` of `pr-tests`. Walkthrough, Migration Version Check, Labeler, the `run-faults` label and the path-filtered plugin builds keep their own triggers and do not block.

| Area | Changed by | Jobs that need it |
|---|---|---|
| `ui` | `client/`, `shared/`, `server/defaults/` | Accessibility **axe-core** |
| `app` | `client/`, `shared/`, `server/`, `docker/` | Route crawl, App builder (e2e), Agents and chat (gate), Prompt-injection blast radius |
| `server` | `server/`, `shared/`, `docker/` | test-integration, Server boots, Upgrade from the last release, Response shapes, Fault tests (smoke), Cross-user authorization |
| `code` | `client/`, `shared/`, `server/`, `docker/` | `npm run test:quick` in **test-quick**, Semgrep |
| `build` | the above, `docs/`, `browser-extension/` | Build Check |
| `ifinder` | the iFinder browser, projects and the iFinder integration in `client/`, `server/` and `shared/i18n/`, the server's startup, defaults and migrations (`IFINDER_BROWSER_PATHS` in the script) | iFinder browser (real server) |

Some files count for every area, because every job depends on them: the root `package.json` and `package-lock.json`, `tests/`, `scripts/`, the files under `.github/` that are not Markdown, and any path the script does not name. Some files count for none: `concepts/`, `.claude/`, Markdown outside `client/`, `server/` and `shared/`, and the configuration files of review bots.

A pull request that changes only `docs/` or `concepts/` therefore runs the linters, the REUSE and secret checks, the build (for `docs/`) and, in **test-quick**, `npm run test:docs` instead of `npm run test:quick`: the jest suite, which holds the checks of the documentation (SUMMARY entries, links, retired words, release notes, portable file names), and the server test that scans the docs for old API paths. A test that reads `docs/` or `concepts/` belongs in the jest suite (`tests/unit/`) or in that script, or a docs-only pull request does not run it.

Pushes to `main`, the nightly and runs started by hand run every job. When **Changed areas** fails, every job runs.

#### The nightly run

GitHub starts a schedule only from the workflow file on the default branch. "Run workflow" offers every branch that holds the workflow file; a run that is started by hand on another branch than the default one runs every job and reports nothing, because the issue below is about the default branch. A branch that is not merged gets its evidence from the fault tier this way: put the label `run-faults` on its pull request. The job **Fault tier** then runs on the head of the pull request. To run it again after a push, take the label off and put it on again. The other jobs of the nightly do not run on a pull request.

No job of the nightly continues on error. Do not make one do so.

#### When the nightly is red

A failed nightly opens an issue with the label `nightly-red` and the title "The nightly run is red". There is at most one: while it is open, every further red night adds a comment to it. The issue lists the failed jobs and links the run.

- **Who acts.** The person the product owner names. Their GitHub login is the repository variable `NIGHTLY_OWNER` (Settings, Secrets and variables, Actions, Variables), and the issue is assigned to that login. While the variable is empty, the issue is assigned to the author of the pull request that was merged last, because the newest change is the first suspect.
- **What to do.** Open the run, read the log of each failed job, and run the failed job on your machine with the command of the table below; the issue names it next to each failed job. Fix the cause. Do not skip the test, do not add it to the quarantine, do not set the job to continue on error.
- **When it is done.** Close the issue when a later nightly is green.
- **Release candidates.** No release candidate is tagged while an issue with the label `nightly-red` is open. Nothing enforces this yet: whoever cuts the release candidate checks for the issue.

| Job of the nightly | On your machine |
|---|---|
| Fault tier | `npm run test:faults` |
| Quarantine check | `node scripts/run-server-tests.js --check-quarantine` |
| End-to-end (chromium, firefox, webkit) | `npm run test:e2e -- --project=chromium`, or `firefox`, `webkit` |
| Agents suite and transport matrix | `npm run test:e2e:agents`, then `npm run test:e2e:agents:matrix` |
| Load smoke on the fake LLM | `npm run loadtest:smoke` |

Run one at a time: each starts servers of its own.

A pull request run with the label `run-faults` never opens the issue; its result is the check on the pull request. A run started by hand on another branch than the default one opens none either.

### Agents End-to-End Suite

The specs in `tests/e2e-agents/` drive the chat page in a real browser against the real server. Nothing of iHub is mocked: the only stand-in is the model, a local stub that does what a marker in the message tells it. The suite starts its own server, client and stub on its own ports and its own contents directory (`contents-e2e-agents/`, deleted and seeded again on every run), so it needs no model key and no network, and it does not touch your `contents/`.

```bash
# Node 26 is required (see .nvmrc)
npm run test:e2e:agents                      # every spec
npm run test:e2e:agents -- smoke.spec.js     # one spec
npm run test:e2e:agents:gate                 # what the pull request job runs
npm run test:e2e:agents:matrix               # the @matrix tests, once per overlay

# When the installed Chromium is not the one this Playwright version expects
# (a container with a pinned browser), name the executable:
PW_CHROMIUM_PATH=/path/to/chromium npm run test:e2e:agents
```

`PW_CHROMIUM_PATH` also works for the default suite: `PW_CHROMIUM_PATH=… npx playwright test --config tests/config/playwright.config.js tests/e2e/chat.spec.js --project=chromium`.

Do not run the suite at the same time as `npm run test:quick`: together they can exhaust the memory of a jest worker.

#### Telling the model what to do

A marker in the user message scripts the stub (`tests/config/e2e-llm-stub.mjs`). Without a marker it answers `E2E reply to: <message> (turn N)`.

| Marker | The model then |
|---|---|
| `e2e-slow:<ms>:<n>` | writes `slow-1` … `slow-<n>`, one word every `<ms>` milliseconds (at most 60 000 ms, 500 words, two minutes in all) |
| `e2e-hang:<key>` | starts the answer and waits until the spec calls `stub.release('<key>')`; a hang nobody releases ends after two minutes |
| `e2e-tool:<name>:<json-args>` | calls the tool once and then answers `E2E tool result seen: <start of the result>` |
| `e2e-tools-parallel:<a>,<b>` | calls the tools in one step (arguments: an optional JSON array, `:[{…},{…}]`) |
| `e2e-script:<name>` | follows the named script in `tests/config/e2e-scripts.mjs` (see below) |
| `e2e-fail` | fails with HTTP 400 (not when the word stands inside the JSON arguments of `e2e-tool:`) |

A script picks its turn by counting the assistant messages in the request, not the calls it has had: a request with no assistant message gets turn 1, one with two gets turn 3. Assistant messages from earlier in the chat therefore shift the turn (start `e2e-script:two-step` after two earlier answers and the first call gets "no turn 3"), so start a script in a new chat or build the history it expects. The same request sent again gets the same turn again.

Two models are seeded: `e2e-stub` (the default, without tools) and `e2e-stub-tools`, which is offered the tools of the app. The app `e2e-tools` prefers the second and offers iHub's own tools (`ask_user`, the scheduled-task tools) and the two counter tools below. The app `e2e-approval` is the same app with an approval before every tool call (`toolApproval.default: "always"`): send a tool call there with `toolApprovalCapable: true` in the request body, and the turn ends on a pending approval (`interaction/raised`).

#### A write that can be counted, and content from outside

The suite starts its server as a test server (`NODE_ENV=test` and `IHUB_TEST_TOOLS=1`). Such a server has two more tools, which no installation has:

| Tool | Does | Use it for |
|---|---|---|
| `e2e_counter_write` | adds one to a counter, by `key`; an optional `value` is stored with the write | a write whose effect you can count: "this ran once", "this did not run after the refusal" |
| `e2e_counter_read` | returns the count and the stored values of a `key`; a read | content that comes from outside iHub, without a network |

The counter lives in the helper process of the suite, not in the server, so a restarted server cannot lose or hide a write. A spec reads it with `counter.read()`, `counter.count(key)` and `counter.reset()` from `helpers.mjs` (`GET /__counter` and `POST /__counter/reset` on the helper's port):

```js
await sendMessage(page, `e2e-tool:e2e_counter_write:{"key":"${key}"}`);
await expect(shown(page, /E2E tool result seen/)).toBeVisible();
expect(await counter.count(key)).toBe(1);
```

`counter.hold()` makes every read of `e2e_counter_read` wait until `counter.release()`, and `counter.waiting()` lists the keys of the reads that wait. Two keys in the list were read at the same time, which is how a spec shows that two tool calls ran side by side without a timer (`parallel-tools.spec.js`). A spec that holds resets the counter in `afterEach`, which also ends the hold.

For content from outside, write it into the counter and let the model read it: `e2e-tool:e2e_counter_read:{"key":"…"}`. A page reader pointed at the test machine does not work: iHub refuses to fetch from a private address. Use these tools, not a fixture of your own.

A spec that needs a run in a given state of the run queue seeds it with `jobs.seed({ recipe, principal, state })`, where `state` is `queued`, `running`, `waiting`, `done`, `failed` or `cancelled` (`SEED_STATES` in `tests/config/agents-jobs.mjs`), from `helpers.mjs` (`POST /__seed-job` on the helper's port). The helper writes it through the server's own job store with the server's key: the stored record is sealed, so a hand-made fixture would not verify and the server would end the run.

The two tools are all that `NODE_ENV=test` switches on in the suite's server. Only two server files read that value: the module of the test tools, and `server/utils/killPoint.js`, which stays inert because the suite never sets `IHUB_TEST_KILLPOINT`. `server/tests/killPoint-inventory.test.js` fails when a third file starts to.

The suite's server is never started with a kill point. A test that kills a server at a chosen place is a fault test and starts its own server; see [Testing Runs](run-testing.md#the-fault-tier).

A spec reads what reached the model with `stub.requests('<text of its message>')` and how many calls the server cancelled with `stub.stats()`; both are in `tests/e2e-agents/helpers.mjs`, next to `signedIn`, `chatTurn` and `restartServer`.

#### Users, restarts and settings

- Sign in as the demo admin (`admin`, password from `tests/config/demo-credentials.mjs`) or as one of the two regular users the suite seeds, `e2e-user` and `e2e-other` (`tests/config/agents-scenario.mjs`). Use the second to show that one user cannot see or change what the other owns.
- `restartServer()` stops the server and starts it again on the same contents directory; `restartServer({ signal: 'SIGKILL' })` does it the hard way. The stub keeps running, with the requests it has seen.
- Platform settings are read once at startup. A spec that needs another setting restarts the server with an overlay: `restartServer({ overlay: { platform: { … }, features: { … } } })`. The overlay is laid over the seeded `platform.json` and `features.json`; `{ overlay: {} }` goes back to them.
- The request that sends a chat message waits five minutes for its reply. A spec that needs that reply to be lost sets `window.__ihubStreamTimeoutMs` (milliseconds) with `page.addInitScript` before the page loads, as `long-turn.spec.js` does. Only a development build reads the value (`client/src/api/endpoints/apps.js`), and it can only shorten the timeout; a production build does not contain the name.

#### Tags and the pull request gate

Every test carries a tag: `test('…', { tag: '@gate' }, async ({ page }) => { … })`.

| Tag | Runs |
|---|---|
| `@gate` | on every pull request |
| `@matrix` | in the full run, once per overlay in `tests/config/agents-spec-map.json` |
| `@slow` | in the full run; never in the pull request job |

The pull request job (`.github/workflows/e2e.yml`, 10 minutes) runs the `@gate` tests, the tests of every spec that `agents-spec-map.json` maps to a path the pull request touches (except those tagged `@slow`), and `tests/e2e/chat.spec.js`. When you add a spec for a feature, add a row that maps the feature's directories to it. A test in the gate should finish in well under a minute.

The full run is the `full` job of the same workflow: every test of the suite, then the `@matrix` tests once per overlay. The nightly workflow runs it every night. Start it by hand as well (Actions, **End-to-end**, **Run workflow**) before a slice of the agents epic is merged, and whenever you add or change a `@slow` test or a test that depends on an overlay: the pull request job runs no `@slow` test and starts no server with an overlay.

An overlay of the matrix may set only features that `server/featureRegistry.js` knows; `agents-run.mjs` stops on any other key. A `@matrix` test should also show that its overlay is in effect, as `smoke.spec.js` does for the chat connection with `watchChatRequests` (`helpers.mjs`): otherwise the run repeats the seeded one.

Two rules are checked by `server/tests/e2e-agents-suite.test.js`: every test has a tag, and no spec answers an `/api` request itself (`page.route` with `route.fulfill`). `route.abort()` and `route.continue()` are fine: they lose or delay a real response, they do not invent one.

### iFinder Browser End-to-End Suite (Real Server)

The specs in `tests/e2e-ifinder/` add iFinder documents to a project in a real browser against the real server: search, select, review, add, the outcome and Undo, on a user project page and in the admin project editor. Nothing in the browser is mocked. The only stand-in is iFinder: the stand-in of the golden tests (`server/tests/golden/surfaces/ifinderStandIn.js`), served over HTTP. It checks the token iHub signs and answers each user with the documents that user may read. The mocked spec `tests/e2e/ifinder-browser.spec.js` stays for layout and keyboard; this suite covers what only the server can show.

The suite starts its own stack on its own ports and contents directory (`contents-e2e-ifinder/`, deleted and seeded again on every start), so it needs no iFinder, no model key and no network. The server serves the production build of the client, at `/` on port 5601 and under `/ihub` on port 5602 (Playwright projects `root` and `subpath`; `E2E_IFINDER_PUBLIC_PORT`, `E2E_IFINDER_SUBPATH_PORT`), so build the client first. The `/ihub` port answers nothing outside the prefix, as a reverse proxy would not, so a request that drops the base path fails there.

```bash
# Node 24 is required (see .nvmrc)
(cd client && NODE_ENV=production npm run build)
npm run test:e2e:ifinder                         # both deployments
npm run test:e2e:ifinder -- --project=root       # only at /
PW_CHROMIUM_PATH=/path/to/chromium npm run test:e2e:ifinder
```

Outside CI, Playwright reuses a stack that is already running. Start one by hand with `node tests/config/ifinder-e2e-server.mjs` when you change only specs; every test resets the stand-in first. Stop it with Ctrl+C, and restart it after you change the harness or rebuild the client.

What the stack seeds (`tests/config/ifinder-e2e-server.mjs`, names in `tests/config/ifinder-e2e-scenario.mjs`):

- the features `projects` and `userProjects`, and a project quota of 6 items (`platform.projects.limits.maxFiles`);
- the users `ifinder-ada` and `ifinder-bob` (group `users`, which grants iFinder) next to the default admin. One document of the search, `ADA_ONLY`, can be read by Ada and the admin only, so Bob's search finds one result less;
- the iFinder installation, pointing at the stand-in, with its own key pair. The server signs with the private half (`IFINDER_PRIVATE_KEY`); the stand-in checks with the public half.

A spec changes iFinder through the helper's control port (`tests/e2e-ifinder/helpers/ifinderHarness.js`): `changeDocument(id, { title })` renames a document, `changeDocument(id, { readers })` changes who may read it, `standInRequests()` lists what iHub asked, with the token's claims, and `resetStandIn()` puts everything back.

The pull request job **iFinder browser (real server)** in `.github/workflows/e2e.yml` builds the client and runs the suite. It runs when a pull request changes a path of `IFINDER_BROWSER_PATHS` in `scripts/ci-changed-areas.js` (the browser, projects, the iFinder integration, the server's startup, defaults and migrations) or anything under `tests/`. When you move one of those files, update the list; `server/tests/ci-changed-areas.test.js` fails when a path names nothing.

**Screens and the how-to video.** `npm run test:e2e:ifinder:walkthrough` plays the user journey of the browser on the same stack (its own Playwright config and project `walkthrough`, root deployment, 1440×900; the suite's projects never run it) and writes `tests/e2e-ifinder/walkthrough-output/` (gitignored): clean screenshots at twice the pixel density in `screens/NN-slug.png`, listed with title, one-sentence description, viewport, theme and language in `manifest.json`; and in `video/` a captioned recording of steps 1–8 (`ifinder-browser-walkthrough.webm`, about 65 s), a short Undo clip, a clip of a kept search that is edited later (`ifinder-browser-saved-search.webm`, steps 12–15, about a minute), a short clip of browsing by folder (`ifinder-browser-folders.webm`, steps 16–19), and `chapters.json` with the start second of each step. With `ffmpeg` on the PATH each clip is also converted to `.mp4` (H.264, `yuv420p`, `+faststart`). The caption bar and the highlight ring exist only in the recorded browser context; a screenshot refuses a page that has them. The CI job above runs the walkthrough after the suite and uploads the folder as the artifact `ifinder-browser-walkthrough`. The screen list and how the walkthrough is built are in the concept document below.

`server/tests/e2e-ifinder-suite.test.js` checks that no file of the suite intercepts a request (`page.route`, `route.fulfill`, `routeFromHAR`), and that the stand-in's index is what the specs expect. The scenarios and how each maps to the plan are in `concepts/ifinder-project-browser/2026-12-10 13 S6c real-server e2e.md`.

### Manual Testing Checklist

#### Basic Functionality
- [ ] Server starts without errors
- [ ] Client loads at http://localhost:5173
- [ ] Can access different AI applications
- [ ] Chat functionality works (with mock responses)
- [ ] Admin panel loads at http://localhost:5173/admin

#### Authentication Testing
- [ ] Anonymous access works (default)
- [ ] Local authentication (if configured)
- [ ] OIDC authentication (if configured) 
- [ ] Group permissions are enforced
- [ ] Admin access restrictions work

#### Configuration Testing
- [ ] Add new app via admin panel
- [ ] Modify existing app configuration
- [ ] Test configuration hot-reloading
- [ ] Verify JSON schema validation

#### API Testing
- [ ] Test API endpoints with curl or Postman
- [ ] Verify streaming responses work
- [ ] Test error handling and validation
- [ ] Check API documentation at http://localhost:3000/api-docs

### Load Testing

A change to the chat path compares the time to first token of the base and the head commit back
to back against the fake LLM (`node tests/load/compare.mjs --base <ref>`, five repetitions each,
medians; the head may be at most 10 % slower). See [tests/load/README.md](../tests/load/README.md).

```bash
# Simple load test for API endpoints
curl -w "@curl-format.txt" -s -o /dev/null http://localhost:3000/api/health

# Use tools like Apache Bench for more comprehensive testing
ab -n 1000 -c 10 http://localhost:3000/api/health
```

### Integration Testing

```bash
# Test complete chat flow
cd server && node tests/real-llm-integration.test.js

# Test tool integration
cd server && node tests/toolCallingIntegration.test.js
```

## Best Practices and Conventions

### Code Style

1. **JavaScript/React Conventions**:
   - Use ES modules (`import`/`export`)
   - Prefer `const` over `let`, avoid `var`
   - Use destructuring for props and function parameters
   - Write meaningful variable and function names

2. **React Component Guidelines**:
   - Use functional components with hooks
   - Keep components small and focused
   - Extract custom hooks for reusable logic
   - Use proper prop types with destructuring

3. **File Naming**:
   - React components: `PascalCase.jsx`
   - Utility functions: `camelCase.js`
   - Constants: `UPPER_SNAKE_CASE.js`
   - Directories: `kebab-case`

### Project Structure Guidelines

1. **Feature-Based Organization**:
   - Group related components, hooks, and pages
   - Keep feature logic contained within feature directories
   - Use `index.js` files to define public APIs

2. **Separation of Concerns**:
   - Business logic in services (`server/services/`)
   - UI logic in components (`client/src/features/`)
   - Configuration in JSON files (`contents/`)
   - Utilities in dedicated util directories

3. **Import Organization**:
```javascript
// External libraries
import React, { useState, useEffect } from 'react';
import axios from 'axios';

// Internal imports (absolute paths preferred)
import { ChatService } from '../services/chat/ChatService.js';
import { useAuth } from '../shared/hooks/useAuth.js';

// Relative imports (same feature only)
import { ChatMessage } from './ChatMessage.jsx';
```

### API Design Patterns

1. **RESTful Endpoints**:
   - Use proper HTTP methods (GET, POST, PUT, DELETE)
   - Consistent URL patterns (`/api/resource/:id`)
   - Return appropriate HTTP status codes

2. **Error Handling**:
```javascript
// Consistent error response format
{
  "error": "Human-readable error message",
  "code": "SPECIFIC_ERROR_CODE",
  "details": {} // Additional context
}
```

3. **Response Formats**:
```javascript
// Success response
{
  "data": {...},
  "meta": {
    "timestamp": "2023-...",
    "requestId": "..."
  }
}
```

### Configuration Best Practices

1. **JSON Schema Validation**:
   - Use Zod schemas for all configuration
   - Validate on load and provide clear error messages
   - Document required vs optional fields

2. **Environment Variables**:
   - Use `.env` files for sensitive data
   - Provide reasonable defaults in code
   - Document all environment variables

3. **Hot Reloading**:
   - Design configs to reload without server restart
   - Cache configurations for performance
   - Implement change detection and validation

### Security Best Practices

1. **Input Validation**:
   - Validate all user inputs with Zod schemas
   - Sanitize output to prevent XSS
   - Use parameterized queries for database operations

2. **Authentication & Authorization**:
   - Never trust client-side validation alone
   - Implement proper session management
   - Use least-privilege principle for permissions

3. **API Security**:
   - Implement rate limiting
   - Use HTTPS in production
   - Validate API keys and tokens properly

### Performance Guidelines

1. **React Performance**:
   - Use React.memo for expensive components
   - Implement proper key props in lists
   - Avoid unnecessary re-renders with useCallback/useMemo

2. **Server Performance**:
   - Cache frequently accessed data
   - Use streaming for large responses
   - Implement request throttling

3. **Bundle Optimization**:
   - Code splitting for large features
   - Tree shaking to eliminate dead code
   - Optimize images and assets

### Documentation Standards

1. **Code Comments**:
   - Write JSDoc comments for public functions
   - Explain complex business logic
   - Document API endpoints and parameters

2. **README Files**:
   - Each major feature should have a README
   - Include examples and common use cases
   - Keep documentation up to date with code changes

3. **API Documentation**:
   - Use OpenAPI/Swagger for API documentation
   - Include request/response examples
   - Document authentication requirements

### License Headers

The project follows the [REUSE specification](https://reuse.software). Every source file starts with a two-line SPDX header (after the shebang, if any):

```js
// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
```

Files that cannot hold a comment (JSON, images, fonts, Markdown) are covered by `REUSE.toml`; third-party code keeps its own notice and SPDX identifier there. The license text lives in `LICENSES/`. CI runs `reuse lint` and fails when a file has neither. Install the tool with `pip install reuse` and add a header with `reuse annotate --copyright="IntraFind Software AG" --license=LicenseRef-iHub-Apps --exclude-year --single-line <file>`.

## Next Steps and Specialization Areas

### Immediate Next Steps (Week 1)

1. **Complete Local Setup**:
   - [ ] Get the development environment running
   - [ ] Make your first small change (UI text or styling)
   - [ ] Successfully run linting and tests
   - [ ] Explore the admin interface

2. **Understand the Architecture**:
   - [ ] Read [docs/architecture.md](architecture.md) thoroughly
   - [ ] Trace a chat request from frontend to LLM and back
   - [ ] Understand the configuration system
   - [ ] Review authentication modes

3. **Make Your First Contribution**:
   - [ ] Find a "good first issue" or small enhancement
   - [ ] Create a feature branch
   - [ ] Implement the change following best practices
   - [ ] Submit a pull request

### Specialization Areas

#### 🎨 Frontend Development Focus

**Key Skills**: React, Tailwind CSS, State Management, UX/UI Design

**Learning Path**:
1. Study the React component architecture in `client/src/features/`
2. Learn the Tailwind CSS patterns used throughout the app
3. Understand state management with React Context
4. Work on UI/UX improvements and new components

**First Projects**:
- Improve accessibility of existing components
- Create new chat interface features
- Implement dark/light mode improvements
- Add responsive design enhancements

**Advanced Projects**:
- Build complex admin interface features
- Implement real-time collaborative editing
- Create advanced data visualization components

#### ⚙️ Backend Development Focus  

**Key Skills**: Node.js, Express, API Design, LLM Integration

**Learning Path**:
1. Deep dive into server architecture in `server/`
2. Study LLM adapter patterns in `server/adapters/`
3. Understand the chat service architecture
4. Learn the configuration and caching systems

**First Projects**:
- Add support for a new LLM provider
- Implement new API endpoints
- Create custom tools for LLM integration
- Improve error handling and logging

**Advanced Projects**:
- Build advanced source handler integrations
- Implement real-time collaboration features
- Create sophisticated caching strategies
- Design monitoring and analytics systems

#### 🔐 DevOps & Infrastructure Focus

**Key Skills**: Docker, Kubernetes, CI/CD, Monitoring

**Learning Path**:
1. Study the Docker configuration in `docker/`
2. Learn the deployment patterns and scripts
3. Understand the clustering and scaling architecture
4. Review security and authentication systems

**First Projects**:
- Improve Docker build processes
- Create deployment documentation
- Set up monitoring and logging
- Implement backup and disaster recovery

**Advanced Projects**:
- Design Kubernetes deployment strategies
- Build CI/CD pipelines
- Implement advanced security measures
- Create performance monitoring systems

#### 🤖 AI/ML Integration Focus

**Key Skills**: LLM APIs, Prompt Engineering, Tool Development

**Learning Path**:
1. Study the LLM adapter architecture
2. Learn prompt engineering techniques
3. Understand tool calling and function execution
4. Explore different AI model capabilities

**First Projects**:
- Create new AI application templates
- Implement custom tools for LLMs
- Improve prompt engineering for existing apps
- Add support for new AI model features

**Advanced Projects**:
- Build sophisticated AI agent workflows
- Implement multimodal AI capabilities
- Create AI model comparison and routing
- Design intelligent content generation systems

#### 🏢 Enterprise Integration Focus

**Key Skills**: Authentication, Authorization, Enterprise APIs

**Learning Path**:
1. Study the multi-mode authentication system
2. Learn enterprise integration patterns, and build one with
   [Building an Integration](integration-development.md)
3. Understand group inheritance and permissions
4. Explore Microsoft Teams and OIDC integration

**First Projects**:
- Improve authentication documentation
- Add new OIDC provider support
- Implement group management features
- Create user management improvements

**Advanced Projects**:
- Build sophisticated RBAC systems
- Create enterprise directory integration
- Implement advanced audit and compliance features
- Design multi-tenant architecture

### Advanced Learning Resources

#### Internal Documentation
- [Architecture Deep Dive](architecture.md) - Complete system architecture
- [Authentication Guide](external-authentication.md) - Enterprise auth setup
- [API Documentation](http://localhost:3000/api-docs) - Complete API reference

#### External Learning Resources
- **React**: [React Official Documentation](https://react.dev/)
- **Node.js**: [Node.js Best Practices](https://github.com/goldbergyoni/nodebestpractices)
- **Express**: [Express.js Guide](https://expressjs.com/en/guide/routing.html)
- **LLM APIs**: Each provider's official documentation
- **Tailwind CSS**: [Tailwind CSS Documentation](https://tailwindcss.com/docs)

### Community and Support

#### Getting Help
1. **Internal**: Ask questions in team channels or code reviews
2. **Documentation**: Check existing docs before asking questions
3. **Code**: Read similar implementations in the codebase
4. **Testing**: Write tests to understand functionality

#### Contributing Back
1. **Documentation**: Improve documentation as you learn
2. **Code Reviews**: Participate in code review processes
3. **Mentoring**: Help other new developers as you gain experience
4. **Best Practices**: Share discoveries and improvements with the team

---

**Welcome to the team! 🚀**

This guide should get you started, but don't hesitate to ask questions and explore the codebase. The best way to learn is by doing, so start with small changes and gradually take on more complex tasks.

Remember: The codebase is designed to be approachable and well-documented. Every feature you see working in the UI has corresponding code that you can study and modify. Happy coding!