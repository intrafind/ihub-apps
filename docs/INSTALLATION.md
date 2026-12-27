---
description: "Install iHub Apps from a binary, with npm or as a container, and keep it up to date."
audience: admin
type: how-to
---

# Installation

**Complete installation guide for all deployment methods**

This guide provides comprehensive installation instructions for iHub Apps across all supported methods and platforms. Whether you're evaluating the application, deploying to production, or setting up a development environment, this guide will help you get started quickly.

## Table of Contents

- [Quick Start](#quick-start)
- [Installation Methods Overview](#installation-methods-overview)
- [System Requirements](#system-requirements)
- [Installation Instructions](#installation-instructions)
  - [Method 1: Binary Installation (Recommended for Evaluation)](#method-1-binary-installation-recommended-for-evaluation)
  - [Method 2: Docker Installation (Recommended for Production)](#method-2-docker-installation-recommended-for-production)
  - [Method 3: npm Installation (For Development)](#method-3-npm-installation-for-development)
- [Post-Installation Setup](#post-installation-setup)
- [Configuration](#configuration)
- [Update Procedures](#update-procedures)
- [Troubleshooting](#troubleshooting)
- [Security Considerations](#security-considerations)

## Quick Start

**Want to try iHub Apps in under 2 minutes?**

1. **Download the latest binary** from [GitHub Releases](https://github.com/intrafind/ihub-apps/releases)
2. **Extract and run** the platform-specific executable
3. **Open** http://localhost:3001 in your browser — the binary's port is set by `PORT` in the `config.env` next to the executable
4. **Follow the setup wizard**: sign in as `admin` with the password the login page shows under the demo accounts (generated on first start, also in `contents/demo-credentials.txt`), connect your first AI provider, and start using the pre-configured AI applications (see [Getting Started](GETTING_STARTED.md))

That's it! No dependencies, no complex setup required.

## Installation Methods Overview

iHub Apps offers three installation methods designed for different use cases:

### Method Comparison

| Method | Best For | Setup Time | Dependencies | Auto-Updates | Isolation | Customization |
|--------|----------|------------|--------------|--------------|-----------|---------------|
| **🚀 Binary** | Quick evaluation, demos | 2 minutes | None | Manual download | OS-level | Limited |
| **🐳 Docker** | Production, CI/CD | 3 minutes | Docker Engine | Container restart | Full isolation | Via volumes |
| **📦 npm** | Development, contributions | 5 minutes | Node.js, npm | Git pull | None | Full access |

### When to Choose Each Method

**Choose Binary if you:**
- Want to evaluate iHub Apps quickly
- Need a standalone application with no dependencies
- Are running in environments without Docker or Node.js
- Prefer simple update procedures
- Don't need extensive customization

**Choose Docker if you:**
- Are deploying to production environments
- Need containerized deployment for scaling
- Want easy rollback and update procedures
- Require process isolation and security
- Are using CI/CD pipelines

**Choose npm if you:**
- Are developing features or contributing code
- Need to customize the application extensively
- Want hot reloading during development
- Are comfortable with Node.js development
- Need access to the full source code

## System Requirements

### Minimum Hardware Requirements

- **Memory**: 2GB RAM (4GB recommended for Docker)
- **Storage**: 1GB free disk space (4GB for Docker with images)
- **CPU**: Modern x86_64 processor (ARM64 supported for Docker/npm)
- **Network**: Internet connection for LLM API access

### Software Requirements by Method

#### Binary Installation
- **Windows**: Windows 10 (1809) or higher
- **macOS**: macOS 10.15 (Catalina) or higher, Intel or Apple Silicon
- **Linux**: glibc 2.17 or higher (covers most distributions from 2014+)
- **Architecture**: x86_64 (amd64), ARM64 support planned
- **Additional**: No runtime dependencies required

#### Docker Installation  
- **Docker Engine**: 24.0 or higher
- **Docker Compose**: 2.0 or higher (optional, for development)
- **Platforms**: Linux, macOS, Windows with WSL2
- **Memory**: Docker Desktop allocated 2GB minimum
- **Storage**: 4GB for images and volumes

#### npm Installation
- **Node.js**: 26.0 or higher (LTS recommended)
- **npm**: 8.0 or higher (included with Node.js)
- **Python**: 3.8+ (for some native dependencies)
- **Build tools**: Platform-specific C++ compiler
- **Git**: For cloning repository and updates

### Network Requirements

- **Outbound HTTPS**: Port 443 for LLM API calls
- **Inbound HTTP**: Port 3000 (configurable) for web interface
- **Development**: Port 5173 for Vite dev server (npm method)
- **Firewalls**: Allow connections to OpenAI, Anthropic, Google, Mistral APIs

## Installation Instructions

### Method 1: Binary Installation (Recommended for Evaluation)

**Perfect for:** Quick trials, demos, environments without Docker/Node.js

#### Step 1: Download Binary

Visit [GitHub Releases](https://github.com/intrafind/ihub-apps/releases/latest) and download the appropriate package:

**Complete Packages (Recommended):**
- **Windows**: `ihub-apps-v{VERSION}-win.zip`
- **macOS**: `ihub-apps-v{VERSION}-macos.tar.gz`
- **Linux**: `ihub-apps-v{VERSION}-linux.tar.gz`

**Standalone Executables:**
- **Windows**: `ihub-apps-v{VERSION}-win.bat`
- **macOS**: `ihub-apps-v{VERSION}-macos`
- **Linux**: `ihub-apps-v{VERSION}-linux`

#### Step 2: Extract and Prepare

**Windows:**
```powershell
# Extract ZIP file to desired location
Expand-Archive -Path "ihub-apps-v*-win.zip" -DestinationPath "C:\ihub-apps"
cd "C:\ihub-apps"
```

**macOS:**
```bash
# Extract package
tar -xzf ihub-apps-v*-macos.tar.gz
cd ihub-apps-v*-macos

# Make executable (if needed)
chmod +x ihub-apps-v*-macos
```

**Linux:**
```bash
# Extract package
tar -xzf ihub-apps-v*-linux.tar.gz
cd ihub-apps-v*-linux

# Make executable
chmod +x ihub-apps-v*-linux
```

#### Step 3: Configure Environment (Optional)

API keys can be entered in the browser — in the setup wizard on first start, or later under **Admin → Providers** — where they are stored encrypted. Alternatively, set environment variables for API keys:

**Windows (PowerShell):**
```powershell
# JWT_SECRET is optional - auto-generated if not provided
# $env:JWT_SECRET="your-secure-secret-here"
$env:OPENAI_API_KEY="your-openai-key"
$env:ANTHROPIC_API_KEY="your-anthropic-key"
```

**macOS/Linux:**
```bash
# JWT_SECRET is optional - auto-generated if not provided
# export JWT_SECRET="your-secure-secret-here"
export OPENAI_API_KEY="your-openai-key" 
export ANTHROPIC_API_KEY="your-anthropic-key"
```

Or create a `.env` file in the application directory:
```bash
# .env file
# JWT_SECRET is optional - auto-generated if not provided
# JWT_SECRET=your-secure-secret-here
OPENAI_API_KEY=your-openai-key
ANTHROPIC_API_KEY=your-anthropic-key
PORT=3000
```

#### Step 4: Run Application

**Windows:**
```powershell
# Run the batch file
.\ihub-apps-v*-win.bat

# Or run the executable directly
.\ihub-apps-v*-win.exe
```

**macOS/Linux:**
```bash
# Run the application
./ihub-apps-v*-platform
```

#### Step 5: Verify Installation

1. **Check console output** for the port the server listens on (3001 with the shipped `config.env`)
2. **Open browser** to http://localhost:3001 (or the port you configured)
3. **Verify interface** loads with default applications available
4. **Test functionality** by trying a simple chat interaction

#### Binary Installation Features

✅ **Zero dependencies** - Complete standalone application  
✅ **Auto-configuration** - Creates default config on first run  
✅ **Cross-platform** - Native binaries for all major platforms  
✅ **Production-ready** - Optimized single executable  
✅ **Portable** - Can be moved between systems  
✅ **Quick updates** - Simple executable replacement  

### Method 2: Docker Installation (Recommended for Production)

**Perfect for:** Production deployments, containerized environments, easy scaling

#### Prerequisites Check

Verify Docker installation:
```bash
# Check Docker version (24.0+ required)
docker --version

# Check Docker Compose version (2.0+ required)  
docker compose version

# Test Docker functionality
docker run --rm hello-world
```

#### Option A: Pre-built Images (Fastest)

**Production deployment:**
```bash
# Create contents directory for configuration
mkdir -p ./contents

# Run latest version
docker run -d \
  --name ihub-apps \
  -p 3000:3000 \
  -v $(pwd)/contents:/app/contents \
  -e OPENAI_API_KEY=your-openai-key \
  -e ANTHROPIC_API_KEY=your-anthropic-key \
  --restart unless-stopped \
  ghcr.io/intrafind/ihub-apps:latest
```

**Development with automatic local contents:**
```bash
# Clone repository for development
git clone https://github.com/intrafind/ihub-apps.git
cd ihub-apps

# Copy environment template
cp .env.example .env
# Edit .env with your API keys

# Start development environment (auto-mounts contents/)
npm run docker:up
```

#### Option B: Build from Source

```bash
# Clone repository
git clone https://github.com/intrafind/ihub-apps.git
cd ihub-apps

# Build development image
npm run docker:build:dev

# Build production image  
npm run docker:build:prod

# Run your built image
docker run -d \
  --name ihub-apps-custom \
  -p 3000:3000 \
  -v $(pwd)/contents:/app/contents \
  ihub-apps:prod
```

#### Docker Development Workflow

```bash
# Start development environment
npm run docker:up

# View logs
npm run docker:logs

# Access container shell
npm run docker:shell

# Stop containers
npm run docker:down

# Clean up resources
npm run docker:clean
```

#### Docker Production Workflow

```bash
# Start production services
npm run docker:prod:up

# View production logs
npm run docker:prod:logs

# Access production container shell
npm run docker:prod:shell

# Stop production services
npm run docker:prod:down
```

#### Access URLs

- **Development**: 
  - Main app: http://localhost:3000
  - Vite dev server: http://localhost:5173
- **Production**: http://localhost:3000

#### Docker Installation Features

✅ **Automatic local contents mounting** - Changes appear instantly  
✅ **Auto-setup** - Creates default config if contents/ empty  
✅ **Persistent data** - Volumes for uploads and runtime data  
✅ **Multi-platform** - Supports AMD64 and ARM64  
✅ **Production-ready** - Optimized containers with security  
✅ **Easy updates** - Pull new image and restart  

For comprehensive Docker documentation, see [docker/DOCKER.md](../docker/DOCKER.md).

### Method 3: npm Installation (For Development)

**Perfect for:** Development, customization, contributing to the project

#### Prerequisites Installation

**Install Node.js and npm:**

**Windows (using Chocolatey):**
```powershell
# Install Chocolatey if not already installed
# Then install Node.js
choco install nodejs-lts

# Verify installation
node --version
npm --version
```

**macOS (using Homebrew):**
```bash
# Install Homebrew if not already installed
# Then install Node.js
brew install node

# Verify installation
node --version
npm --version
```

**Linux (Ubuntu/Debian):**
```bash
# Install Node.js 26.x
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
sudo apt-get install -y nodejs

# Verify installation
node --version
npm --version
```

**Additional dependencies:**
```bash
# Install build tools (if needed for native dependencies)
# Windows: Visual Studio Build Tools
# macOS: Xcode Command Line Tools
xcode-select --install

# Linux: build essentials
sudo apt-get install build-essential python3
```

#### Installation Steps

1. **Clone the repository:**
```bash
git clone https://github.com/intrafind/ihub-apps.git
cd ihub-apps
```

2. **Install dependencies:**
```bash
# Install all dependencies (client, server, shared)
npm run install:all

# Install Playwright for testing (optional)
npx playwright install
```

3. **Configure environment:**
```bash
# Copy environment template
cp .env.example .env

# Edit .env with your configuration
nano .env  # or use your preferred editor
```

4. **Start development server:**
```bash
# Start both server and client with hot reloading
npm run dev
```

This will:
- Start Node.js server on port 3000
- Launch Vite development server on port 5173  
- Enable hot reloading for both client and server
- Automatically open browser to development interface

#### Development Features

✅ **Hot reloading** - Instant updates during development  
✅ **Source code access** - Full customization capability  
✅ **Debugging tools** - Development server with source maps  
✅ **Testing integration** - Full test suite available  
✅ **Code quality tools** - ESLint, Prettier, pre-commit hooks  
✅ **Build tools** - Production builds and binary generation  

#### Development Commands

```bash
# Code quality
npm run lint          # Check linting issues
npm run lint:fix      # Auto-fix linting issues
npm run format        # Check formatting with Prettier
npm run format:fix    # Fix formatting with Prettier

# Testing
npm run test:unit        # Unit tests
npm run test:integration # Integration tests
npm run test:e2e         # End-to-end tests (requires Playwright)
npm run test:all         # Run all tests

# Building
npm run prod:build    # Complete production build
npm run build:binary  # Build standalone binary (Node.js 26+ required)
```

## Post-Installation Setup

### Initial Configuration

After installation, iHub Apps automatically creates default configuration on first startup. This includes:

- **Default applications** (chat, translation, summarization)
- **Model configurations** for supported providers
- **UI customization** settings
- **Authentication** configuration (anonymous by default)

### API Key Configuration

Configure LLM provider API keys for full functionality:

#### Environment Variables Method
```bash
export OPENAI_API_KEY="your-openai-key"
export ANTHROPIC_API_KEY="your-anthropic-key"
export GOOGLE_API_KEY="your-google-key"
export MISTRAL_API_KEY="your-mistral-key"
```

#### Configuration File Method
Edit `contents/config/platform.json`:
```json
{
  "llmProviders": {
    "openai": {
      "apiKey": "${OPENAI_API_KEY}",
      "baseURL": "https://api.openai.com"
    },
    "anthropic": {
      "apiKey": "${ANTHROPIC_API_KEY}",
      "baseURL": "https://api.anthropic.com"
    }
  }
}
```

### Security Configuration

#### Generate Secure Secrets
```bash
# Generate JWT secret
openssl rand -base64 32
```

#### Configure Authentication
Edit `contents/config/platform.json`:
```json
{
  "auth": {
    "mode": "anonymous",  // or "local", "oidc", "proxy"
    "jwtSecret": "your-generated-jwt-secret"
  },
  "anonymousAuth": {
    "enabled": true
  }
}
```

### Verify Installation

1. **Check application startup:**
   - Console shows "Server running on port 3000"
   - No error messages in logs
   - Process starts within 30 seconds

2. **Test web interface:**
   - Browser opens to http://localhost:3000
   - Applications are visible on main page
   - Chat interface loads without errors

3. **Verify API functionality:**
   ```bash
   # Test health endpoint
   curl http://localhost:3000/api/health
   
   # Test apps endpoint
   curl http://localhost:3000/api/apps
   ```

4. **Test LLM integration:**
   - Try a simple chat interaction
   - Verify responses are generated
   - Check different model options

## Configuration

### Directory Structure

```
contents/
├── apps/            # AI application definitions (individual .json files)
├── models/          # LLM model configurations (individual .json files)
├── config/          # Core configuration files
│   ├── platform.json # Server and auth configuration
│   ├── groups.json  # User groups and permissions
│   └── ui.json      # UI customization
├── data/            # Runtime data (created automatically)
├── uploads/         # User file uploads (created automatically)
├── locales/         # Custom localization overrides
└── pages/           # Custom page content
    ├── en/          # English pages
    └── de/          # German pages
```

### Key Configuration Files

#### apps/ - Application Definitions
Defines available AI applications as individual JSON files (one per app) with prompts, variables, and settings.

#### models/ - LLM Provider Configuration
Configures OpenAI, Anthropic, Google, and other LLM providers as individual JSON files (one per model).

#### platform.json - Server Configuration
Core server settings including authentication, CORS, and performance.

#### ui.json - User Interface Customization
Branding, navigation, footer content, and custom pages.

For detailed configuration documentation, see the main README.md Configuration section.

### Environment Variables

| Variable | Description | Default | Required |
|----------|-------------|---------|----------|
| `PORT` | Server port | 3000 | No |
| `HOST` | Bind address (use `0.0.0.0` to listen on all interfaces, then access via `localhost` or `127.0.0.1` in browser) | 0.0.0.0 | No |
| `JWT_SECRET` | JWT signing key (auto-generated if not set) | - | No* |
| `OPENAI_API_KEY` | OpenAI API key | - | No |
| `ANTHROPIC_API_KEY` | Anthropic API key | - | No |
| `GOOGLE_API_KEY` | Google AI key | - | No |
| `MISTRAL_API_KEY` | Mistral AI key | - | No |
| `CONTENTS_DIR` | Config directory | ./contents | No |
| `NODE_ENV` | Environment | development | No |

*Required for production or when using authentication

## Update Procedures

### Binary Installation Updates

Binary installations update in place, from **Admin → Updates** or the command
line. Every update — downloaded from GitHub or handed over as a file — goes
through the same steps:

1. **Verify.** The archive is extracted into `.update-staging/` (nothing of the
   installation is touched yet) and checked: every file against the signed
   `update-manifest.json` inside the archive, the published
   `checksums.sha256` when one is available, platform, CPU architecture and
   version. Archives containing links, device files, paths outside the archive,
   or names that only differ by case are refused. The admin sees a summary and
   confirms it.
2. **Snapshot.** `contents/config/` and the migration history are copied to
   `.update-backup/<version>/config-snapshot/` (private to the service user;
   `contents/.encryption-key` is not copied).
3. **Restart and swap.** The server restarts. The launcher moves the old
   `server/`, `shared/`, `public/`, `docs/`, `browser-extension/`, `node`
   (`node.exe`), `launcher.cjs`, `version.txt` and launcher script into
   `.update-backup/<version>/` and the new ones into place *before* it starts
   the server, so no file is in use (Windows refuses to rename a directory
   while a file below it is open).
4. **Confirm or roll back.** Once the new version answers requests, the
   update is confirmed. If it fails to start three times in a row, the
   launcher restores the previous version and its configuration snapshot and
   starts that instead; the Updates page shows why.

`config.env`, `contents/`, `logs/` and the Windows service definition are never
replaced. Updating *from* a release older than this mechanism, the running
server still swaps the files itself (the Updates page says so); from then on
the launcher does it.

#### Online (GitHub)

**Admin UI:** **Admin → Updates** → *Download and verify* in the "Update
available" banner → review the summary → *Install and restart*.

**CLI** (with the server stopped):

```bash
./ihub-apps-v*-<platform> --update            # check, download, verify, apply
./ihub-apps-v*-<platform> --update=check      # only check
./ihub-apps-v*-<platform> --update=download   # download and stage
./ihub-apps-v*-<platform> --update=apply      # apply what is staged
./ihub-apps-v*-<platform> --update --force    # no confirmation prompts
```

#### Air-gapped servers ("Install from file")

No outbound connection is needed; set `NO_VERSION_CHECK=true` so the server
does not try to reach GitHub at all.

1. **Find out which file this server needs.** *Admin → Updates → Install from
   file* shows it, e.g. `ihub-apps-v5.7.0-linux.tar.gz` (linux, x64). Archives
   are named `ihub-apps-v<version>-linux.tar.gz`, `…-macos.tar.gz` (Apple
   silicon) and `…-win.zip`. `--update=status` prints the same on the command
   line.
2. **Download it on a machine with internet access** from the
   [releases page](https://github.com/intrafind/ihub-apps/releases), together
   with `checksums.sha256` and `checksums.sha256.sig` if you want the
   published checksum checked as well (the archive's own signed manifest is
   enough). Where a download filter blocks archives, the
   `….tar.gz.base64.txt` / `….zip.base64.txt` variant is accepted too.
3. **Hand it to iHub**, either way:
   - **Upload** it on the *Upload* tab. Reverse proxies limit request bodies
     (nginx `client_max_body_size` defaults to 1 MB, IIS to about 30 MB) and
     Node.js gives up on a request after 5 minutes; if the upload fails, use
     the next option.
   - **Copy it to the server** and enter its absolute path on the *File on the
     server* tab, or drop it into the `updates/` folder of the installation,
     which the tab lists. `checksums.sha256` and `.sig` in the same folder are
     picked up. On Windows, mapped drive letters are not visible to the service
     account; use a UNC path (`\\server\share\…`).
4. **Review the summary and click *Install and restart*.** A downgrade or
   reinstall needs an extra tick; an unsigned archive (only if allowed, see
   below) needs its version typed.

**CLI** (with the server stopped):

```bash
./ihub-apps-v*-<platform> --update=install --file=/tmp/ihub-apps-v5.7.0-linux.tar.gz
# or in two steps
./ihub-apps-v*-<platform> --update=stage --file=/tmp/ihub-apps-v5.7.0-linux.tar.gz
./ihub-apps-v*-<platform> --update=apply
./ihub-apps-v*-<platform> --update=status     # staged update, backups, last result
./ihub-apps-v*-<platform> --update=discard    # throw away what is staged
```

#### Signatures

Release archives carry an Ed25519 signature (over `update-manifest.json`
inside the archive and over `checksums.sha256`). iHub ships the public keys
and refuses archives that are not signed by one of them. Settings in
`platform.json` (server restart required):

```json
"update": {
  "allowUnsigned": false,
  "trustedPublicKeys": [],
  "maxUploadSizeMB": 1024
}
```

- `trustedPublicKeys` — additional Ed25519 public keys (PEM) for installations
  that build and sign their own binaries (`node scripts/update-signing.js
  keygen` creates a pair; see [Update signing](update-signing.md)).
- `allowUnsigned` — lets an admin install an archive that no trusted key
  signed, after typing its version. Every such installation is recorded in the
  audit log.

> [!NOTE]
> **Updating from a release without signature support:** the update *into* the
> first release that verifies signatures is performed by the old updater,
> which cannot check them. Verify that one download yourself on a connected
> machine: `gh attestation verify ihub-apps-v<version>-<platform>.<ext> --repo
> intrafind/ihub-apps`. Every later update is signature-checked by iHub.

#### Rollback

The most recent backup is restored with **Admin → Updates → Rollback to
\<version>** or `--update=rollback`. Optionally (*Also restore the
configuration…* in the UI, `--update=rollback --restore-config` on the CLI) the
configuration snapshot taken before the update is put back: configuration
migrations only run forward, so an older version may not understand
configuration a newer one migrated. Configuration changes made after the
update are lost when you do that.

#### Recovery

If the server does not come back at all:

1. Stop the service / launcher.
2. `./ihub-apps-v*-<platform> --update=status` shows the last result and the
   backup; `--update=rollback --restore-config` restores it without the server.
3. By hand: the previous files are complete in `.update-backup/<version>/`;
   move them back over the installation directory (and
   `config-snapshot/config` over `contents/config`).
4. Logs: the launcher prints `[update] …` lines (the service log on Windows,
   `journalctl -u <service>` with systemd); `.update-result.json` in the
   installation directory holds the outcome of the last attempt.

**Requirements:**
- Write permissions on the installation directory (the service user's, not
  only the installer's)
- Free disk space for about five times the archive size (archive, extracted
  copy, configuration snapshot); the code backup is a rename and costs nothing
- Only available for binary installations (not Docker or npm)
- Disabled automatically when running in a container (Docker, Podman, Kubernetes)
- Not for several servers sharing one `contents/` directory: update them as a
  rolling infrastructure change instead

**Behaviour when GitHub is unreachable:**

The version check is bounded and never blocks the Admin UI. Where outbound
traffic to `api.github.com` is dropped rather than refused, the request would
otherwise hang until the operating system's TCP timeout and leave the admin
start page on its loading placeholders (issue #2150).

- The request aborts after 1 second. Override with `VERSION_CHECK_TIMEOUT_MS`
  (or `IHUB_VERSION_CHECK_TIMEOUT_MS`), in milliseconds, for slow links or
  strict proxies. Values are clamped to 500 ms – 60 s.
- Results and failures are both cached for 5 minutes, so opening the Admin UI
  does not trigger a fresh request to GitHub every time.
- `GET /api/admin/version/check-update` answers from that cache and refreshes in
  the background, so it never waits on the network. A cold cache responds with
  `checking: true` and no result yet; the Admin UI re-requests shortly after to
  pick up the outcome. A failed check is reported in the response's `error`
  field, and the rest of the page renders as usual.

```bash
# Allow 15 seconds for the release lookup (default: 1000)
export VERSION_CHECK_TIMEOUT_MS=15000
```

**Disabling the version check entirely:**

Set `NO_VERSION_CHECK=true` (or `IHUB_NO_VERSION_CHECK=true`) to prevent the
server from contacting `api.github.com` to look for newer releases. Useful
for air-gapped deployments or environments where outbound traffic is
blocked. The variable is not set by default; both the Admin UI banner and
the `--update=check` CLI command will report that version checks are
disabled when it is set. Accepted truthy values: `1`, `true`, `yes`, `on`.

```bash
# Disable the periodic check for newer releases
export NO_VERSION_CHECK=true
```

### Docker Installation Updates

> [!NOTE]
> In-place updates via the Admin UI or `--update` CLI flag are
> automatically disabled inside containers. Updates would write to the
> container's ephemeral filesystem and be lost on restart, while any
> migrated configuration on mounted volumes would persist — leaving the
> next container start running an older binary against migrated state.
> Always update containerised installs by pulling a new image. Detection
> uses the `IHUB_CONTAINER` environment variable (set by the official
> Dockerfile), `KUBERNETES_SERVICE_HOST`, `/.dockerenv`,
> `/run/.containerenv`, or `/proc/1/cgroup` membership.

**Update with data preservation:**

```bash
# Method 1: Using Docker Compose
npm run docker:down
docker compose pull  # or: docker-compose pull
npm run docker:up

# Method 2: Manual container update
docker stop ihub-apps
docker rm ihub-apps
docker pull ghcr.io/intrafind/ihub-apps:latest

# Start with same volume mounts (preserves data)
docker run -d \
  --name ihub-apps \
  -p 3000:3000 \
  -v $(pwd)/contents:/app/contents \
  --restart unless-stopped \
  ghcr.io/intrafind/ihub-apps:latest
```

### npm Installation Updates

```bash
# Pull latest changes from repository
git pull origin main

# Update all dependencies
npm run install:all

# Restart development server
npm run dev
```

### Version Management

**Check current version:**
```bash
# Binary installation
./ihub-apps --version

# Docker container
docker exec ihub-apps node -p "require('/app/package.json').version"

# npm installation
cat package.json | grep version

# Web interface
curl http://localhost:3000/api/health | jq '.version'
```

**Rollback procedures:**
- **Binary**: Use **Admin → Updates** or the `--update=rollback` CLI command (see [Rollback](#rollback))
- **Docker**: Use specific version tag: `ghcr.io/intrafind/ihub-apps:v3.2.0`
- **npm**: `git checkout v3.2.0` (or specific commit)

### Update Automation

**Docker with Watchtower (automatic updates):**
```bash
docker run -d \
  --name watchtower \
  -v /var/run/docker.sock:/var/run/docker.sock \
  containrrr/watchtower:latest \
  ihub-apps
```

**Binary automated updates via cron:**
```bash
# Install the latest release daily at 2am without prompts, and restart the service
# only when a new version was installed (version.txt changed). Unsigned archives
# are never installed this way: they need a typed confirmation.
0 2 * * * cd /opt/ihub-apps && before=$(cat version.txt) && ./ihub-apps-v*-linux --update --force && [ "$(cat version.txt)" != "$before" ] && systemctl restart ihub-apps
```

## Troubleshooting

### Common Installation Issues

#### Port Already in Use
**Error**: "EADDRINUSE: address already in use :::3000"

**Solutions:**
```bash
# Find process using port 3000
lsof -i :3000
# or
netstat -tulpn | grep :3000

# Kill process (replace PID)
kill -9 <PID>

# Or use different port
export PORT=3001
```

#### Permission Denied (Linux/macOS)
**Error**: "Permission denied" when running binary

**Solutions:**
```bash
# Make executable
chmod +x ihub-apps-v*-platform

# Check file permissions
ls -la ihub-apps-v*-platform

# Run with explicit shell
bash ./ihub-apps-v*-platform
```

#### Docker Image Pull Failed
**Error**: "pull access denied" or "image not found"

**Solutions:**
```bash
# Try different registry
docker pull ghcr.io/intrafind/ihub-apps:latest

# Check available tags
curl -s https://api.github.com/repos/intrafind/ihub-apps/releases

# Build image locally
npm run docker:build:prod
```

#### Node.js Version Incompatible
**Error**: "node: >=26.0.0 (current: v24.x.x or lower)"

**Solutions:**
```bash
# Update Node.js using nvm (recommended)
nvm install 26
nvm use 26

# Or download from nodejs.org
# Or use package manager
brew install node     # macOS (the node formula is Node.js 26)
choco install nodejs-lts  # Windows
```

### Runtime Issues

#### Application Won't Start
**Check these common causes:**

1. **Configuration issues:**
```bash
# Validate JSON configuration
cat contents/config/platform.json | jq '.'

# Check for syntax errors in logs
tail -f logs/server.log
```

2. **Missing dependencies:**
```bash
# Binary: Check OS compatibility
ldd ihub-apps-v*-linux  # Linux
otool -L ihub-apps-v*-macos  # macOS

# npm: Reinstall dependencies
rm -rf node_modules
npm run install:all
```

3. **File permissions:**
```bash
# Check contents directory permissions
ls -la contents/
chmod -R 755 contents/  # Fix if needed
```

#### LLM API Errors
**Error**: "API key not configured" or connection timeouts

**Solutions:**
```bash
# Verify API keys are set
env | grep API_KEY

# Test API connectivity
curl -H "Authorization: Bearer $OPENAI_API_KEY" \
  https://api.openai.com/v1/models

# Check firewall/proxy settings
curl -I https://api.openai.com
```

#### Memory or Performance Issues
**Symptoms**: Slow response, crashes, high CPU usage

**Solutions:**
```bash
# Check system resources
htop  # or top on macOS
df -h  # disk space

# Docker: Increase memory allocation
# Docker Desktop -> Settings -> Resources

# Node.js: Increase heap size
export NODE_OPTIONS="--max-old-space-size=4096"
```

### Debugging Steps

#### Enable Debug Logging
```bash
# Set debug environment
export DEBUG=*
export LOG_LEVEL=debug

# Start application with verbose output
npm run dev 2>&1 | tee debug.log
```

#### Collect System Information
```bash
# System info
uname -a
node --version
docker --version

# Application info
curl http://localhost:3000/api/health

# Process info
ps aux | grep ihub
netstat -tulpn | grep 3000
```

#### Common Log Locations
- **Binary**: `./logs/` directory
- **Docker**: `docker logs ihub-apps`
- **npm**: Console output
- **System logs**: `/var/log/` (Linux), `Console.app` (macOS)

### Getting Help

If you encounter issues not covered here:

1. **Check existing documentation:**
   - [docker/DOCKER.md](../docker/DOCKER.md) for Docker-specific issues
   - [docs/external-authentication.md](external-authentication.md) for auth problems
   - Project README.md for general configuration

2. **Search existing issues:**
   - GitHub Issues: https://github.com/intrafind/ihub-apps/issues

3. **Create detailed bug report:**
   - Include installation method and platform
   - Provide error messages and logs
   - Describe steps to reproduce
   - Include system information

4. **Community resources:**
   - GitHub Discussions for general questions
   - Check release notes for breaking changes

## Security Considerations

### General Security

#### API Key Protection
- **Never commit API keys** to version control
- **Use environment variables** or secure key management
- **Rotate keys regularly** and monitor usage
- **Limit API key permissions** where possible

#### Network Security
```bash
# Configure firewall (example for Ubuntu)
sudo ufw allow 3000/tcp
sudo ufw deny from <untrusted-ip>

# Use HTTPS in production
export SSL_CERT=/path/to/certificate.crt
export SSL_KEY=/path/to/private.key
```

#### File System Security
```bash
# Secure contents directory
chmod 755 contents/
chmod 644 contents/config/*.json
chmod 700 contents/data/  # User data should be more restricted
```

### Installation-Specific Security

#### Binary Installation
- **Verify checksums** of downloaded files
- **Check file signatures** if available
- **Download only from official releases**
- **Run with minimal privileges** (non-root user)

```bash
# Verify download (if checksums provided)
sha256sum ihub-apps-v*-linux
# Compare with published checksum
```

#### Docker Installation
- **Use official images** from ghcr.io/intrafind/ihub-apps
- **Pin image versions** in production: `:v3.3.0` not `:latest`
- **Scan images for vulnerabilities**:
```bash
docker scan ghcr.io/intrafind/ihub-apps:latest
# or use trivy
trivy image ghcr.io/intrafind/ihub-apps:latest
```

#### npm Installation  
- **Audit dependencies** regularly:
```bash
npm audit
npm audit fix
```
- **Use npm ci** instead of npm install in production
- **Keep Node.js updated** to latest LTS version

### Production Deployment Security

#### Authentication Configuration
```json
{
  "auth": {
    "mode": "oidc",  // Use proper auth in production
    "jwtSecret": "long-random-secret-from-secure-generator"
  },
  "anonymousAuth": {
    "enabled": false  // Disable anonymous access
  }
}
```

#### Rate Limiting and Monitoring
```json
{
  "rateLimiting": {
    "enabled": true,
    "windowMs": 900000,  // 15 minutes
    "max": 100           // requests per window
  },
  "monitoring": {
    "enabled": true,
    "logLevel": "info"
  }
}
```

#### Reverse Proxy (Recommended)
Use nginx or similar reverse proxy:
```nginx
server {
    listen 443 ssl;
    server_name your-domain.com;
    
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;
    
    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

### Security Checklist

**Before Production Deployment:**

- [ ] API keys stored securely (not in code)
- [ ] Strong JWT secret generated
- [ ] Authentication enabled (not anonymous)
- [ ] HTTPS configured with valid certificates
- [ ] Firewall rules configured
- [ ] Rate limiting enabled
- [ ] Logging and monitoring configured
- [ ] Regular backup strategy implemented
- [ ] Update procedure documented and tested
- [ ] Security scanning included in CI/CD
- [ ] Dependencies regularly audited
- [ ] Access logs reviewed regularly

---

## Conclusion

This installation guide provides comprehensive instructions for deploying iHub Apps using any of the four supported methods. Choose the method that best fits your use case:

- **Binary** for quick evaluation and simple deployments
- **Docker** for production environments and containerized deployments  
- **npm** for development and customization

For additional help, consult the method-specific documentation or create an issue on GitHub.

**Quick Links:**
- [GitHub Repository](https://github.com/intrafind/ihub-apps)
- [Release Downloads](https://github.com/intrafind/ihub-apps/releases)
- [Docker Documentation](../docker/DOCKER.md)
- [Authentication Guide](external-authentication.md)