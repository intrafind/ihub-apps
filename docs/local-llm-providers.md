---
description: "Connect self-hosted models from LM Studio, Jan.ai or vLLM through their OpenAI-compatible APIs."
audience: admin
type: how-to
adminPage: /admin/providers
---

# Local LLM Providers

This comprehensive guide covers how to integrate local LLM providers (LM Studio, Jan.ai, and vLLM) with iHub Apps for privacy-focused, offline AI capabilities.

## Connect a local server in the admin UI

Once the local server runs, connect it under **Admin → Models**. You need no JSON file:

1. On the tab **Providers**, click **Add provider**. Choose the **API type**
   **OpenAI-compatible** for LM Studio, Jan.ai and Ollama, or **vLLM / self-hosted (local)** for
   vLLM. Enter the server's address as **Base URL**, for example `http://localhost:1234/v1`.
2. On the tab **Models**, click **Import models**, choose the provider, click **Load models** and
   import the models you want.
3. Click **Test** in a model's row.

[Set up models in the admin UI](models.md#set-up-models-in-the-admin-ui) describes each step,
including what to do when the test fails. The rest of this page covers how to run each server and
the JSON settings for the cases the admin UI does not cover.

## Overview

iHub Apps supports local LLM providers through OpenAI-compatible APIs, enabling:
- **Complete Privacy**: Models run entirely on your hardware
- **Offline Operation**: No internet connection required for inference
- **Cost-Free**: No API usage fees
- **Model Flexibility**: Use any GGUF/GGML compatible models
- **Hardware Control**: Optimize for your specific hardware setup

## Provider Comparison

| Feature | LM Studio | Jan.ai | vLLM |
|---------|-----------|---------|------|
| **Installation** | Desktop App | Desktop App | Python Package |
| **Default Port** | 1234 | 1337 | 8000 |
| **API Endpoint** | `/v1/chat/completions` | `/v1/chat/completions` | `/v1/chat/completions` |
| **Streaming Support** | ✅ | ✅ | ✅ |
| **Tool/Function Calling** | ✅ | ✅ (MCP Experimental) | ✅ (with --enable-auto-tool-choice) |
| **Structured Output** | ✅ | ❌ | ✅ |
| **Vision Models** | ✅ | ❌ | ✅ |
| **Embeddings** | ✅ | ✅ | ✅ |
| **Model Management** | GUI | GUI | CLI/API |
| **Performance Optimization** | Automatic | Automatic | Manual Configuration |
| **Multi-Model Support** | ✅ | Limited | ✅ |

---

## LM Studio Integration

### Desktop Application Setup

1. **Download and Install LM Studio**
   ```bash
   # Visit https://lmstudio.ai and download for your platform
   # Available for Windows, macOS, and Linux
   ```

2. **Download Models**
   - Open LM Studio
   - Go to "Search" tab
   - **Recommended models:**
     - **gpt-oss** (GPT-4 class performance, optimized for tool calling)
     - **mistralai/Mistral-Small-Instruct-2409** (Mistral Small 3.2, compact yet powerful)
     - **microsoft/Phi-3-medium-4k-instruct** (Efficient for most tasks)
   - Models are stored locally in GGUF format

3. **Start the Local Server**
   - Switch to "Developer" tab
   - Click "Start Server"
   - Default endpoint: `http://localhost:1234`
   - Server logs show loaded models and status

### CLI Setup (lms command)

1. **Install LM Studio CLI**
   ```bash
   # Download from GitHub releases or use LM Studio installer
   # The CLI tool 'lms' provides programmatic access
   ```

2. **Start Server via CLI**
   ```bash
   # Start server with recommended model
   lms server start --model "gpt-oss"
   
   # Start with Mistral Small for tool calling
   lms server start --model "mistralai/Mistral-Small-Instruct-2409" --port 8080
   
   # List available models
   lms ls
   ```

### iHub Apps Configuration

Create model configuration file `contents/models/lm-studio.json`:

```json
{
  "id": "lm-studio-gpt-oss",
  "modelId": "gpt-oss",
  "name": {
    "en": "GPT-OSS (LM Studio)",
    "de": "GPT-OSS (LM Studio)"
  },
  "description": {
    "en": "High-performance local LLM via LM Studio with excellent tool calling support",
    "de": "Hochleistungs-lokales LLM über LM Studio mit ausgezeichneter Tool-Calling-Unterstützung"
  },
  "url": "http://localhost:1234/v1/chat/completions",
  "provider": "openai",
  "contextWindow": 8192,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "supportsImages": true,
  "enabled": true,
  "default": false
}
```

### Environment Configuration

```bash
# Set API key (can be any value for LM Studio)
export OPENAI_API_KEY="lm-studio"

# Optional: Custom endpoint if using different port
export LM_STUDIO_ENDPOINT="http://localhost:1234"
```

### Advanced LM Studio Features

#### Multiple Model Configurations

```json
// contents/models/lm-studio-gpt-oss.json
{
  "id": "lm-studio-gpt-oss",
  "modelId": "gpt-oss",
  "name": { "en": "GPT-OSS (LM Studio)" },
  "url": "http://localhost:1234/v1/chat/completions",
  "provider": "openai",
  "contextWindow": 8192,
  "maxOutputTokens": 4096,
  "supportsTools": "auto"
}

// contents/models/lm-studio-mistral.json
{
  "id": "lm-studio-mistral",
  "modelId": "mistralai/Mistral-Small-Instruct-2409",
  "name": { "en": "Mistral Small 3.2 (LM Studio)" },
  "url": "http://localhost:1234/v1/chat/completions",
  "provider": "openai",
  "contextWindow": 32768,
  "maxOutputTokens": 4096,
  "supportsTools": "auto"
}
```

#### Performance Tuning

- **GPU Layers**: Configure GPU offloading in LM Studio settings
- **Context Length**: Adjust based on your hardware capabilities
- **Batch Size**: Optimize for your specific use case
- **Quantization**: Use 4-bit or 8-bit models for faster inference

---

## Jan.ai Integration

### Desktop Application Setup

1. **Download and Install Jan.ai**
   ```bash
   # Visit https://jan.ai and download for your platform
   # Open-source alternative with privacy focus
   ```

2. **Download Models**
   - Open Jan application
   - Browse model hub and download desired models
   - Models stored locally with automatic optimization

3. **Configure API Server**
   - Navigate to Settings → Local API Server
   - Set custom API key (e.g., `jan-local-key-123`)
   - Configure host (`127.0.0.1` for local only, `0.0.0.0` for network access)
   - Enable CORS if needed for web applications
   - Click "Start Server"

### Tool Calling with MCP (Experimental)

Jan.ai supports tool calling through the Model Context Protocol (MCP):

1. **Enable MCP Support**
   - Go to Settings → General → Advanced
   - Toggle "Allow All MCP Tool Permission" ON
   - Requires NodeJS and/or Python installed

2. **Configure MCP Servers**
   - Navigate to Settings → MCP Servers
   - Add MCP-compatible tool servers
   - Popular MCP tools: file system, web search, databases

3. **Recommended Models for Tool Calling**
   - **gpt-oss** (GPT-4 class performance with excellent tool calling)
   - **mistralai/Mistral-Small-Instruct-2409** (Mistral Small 3.2, optimized for function calling)
   - **microsoft/Phi-3-medium-4k-instruct** (Efficient model with good tool support)
   - Models specifically trained for function calling

### iHub Apps Configuration

Create model configuration `contents/models/jan-ai.json`:

```json
{
  "id": "jan-ai-mistral",
  "modelId": "mistralai/Mistral-Small-Instruct-2409",
  "name": {
    "en": "Mistral Small 3.2 (Jan.ai)",
    "de": "Mistral Small 3.2 (Jan.ai)"
  },
  "description": {
    "en": "Privacy-focused Mistral Small with MCP tool support",
    "de": "Datenschutzorientiertes Mistral Small mit MCP-Tool-Unterstützung"
  },
  "url": "http://localhost:1337/v1/chat/completions",
  "provider": "openai",
  "contextWindow": 32768,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "supportsImages": false,
  "enabled": true,
  "default": false
}
```

### Environment Configuration

```bash
# Set the API key you configured in Jan.ai
export OPENAI_API_KEY="jan-local-key-123"

# Optional: Custom endpoint
export JAN_API_ENDPOINT="http://localhost:1337"
```

### Network Configuration

For multi-device access:

```bash
# In Jan.ai settings, set host to 0.0.0.0
# Then access from other devices using your machine's IP:
# http://192.168.1.100:1337/v1/chat/completions
```

### Security Considerations

- **API Key**: Always use a secure API key in production
- **Network Access**: Limit to trusted networks when using 0.0.0.0
- **CORS**: Enable only for trusted domains
- **MCP Permissions**: Review each MCP tool before enabling

---

## vLLM Integration

vLLM is a high-performance inference server optimized for serving large language models at scale.

> [!TIP]
> **Tool calling, image, or audio not working with vLLM?** See the dedicated
> [vLLM Server Start Parameters](vllm-server-parameters.md) guide — these capabilities must be
> enabled with the correct vLLM start flags (`--enable-auto-tool-choice`, `--tool-call-parser`,
> `--limit-mm-per-prompt`), and the iHub model config flags must match.

> [!TIP]
> **EU AI Act text watermark?** vLLM can watermark generated text and iHub can detect it again. See
> [Text Watermarking](ai-act-text-watermarking.md).

### Installation

#### Docker Setup (Recommended)

```bash
# Pull vLLM Docker image
docker pull vllm/vllm-openai:latest

# Run with GPU support
docker run --gpus all \
    -v ~/.cache/huggingface:/root/.cache/huggingface \
    -p 8000:8000 \
    --ipc=host \
    vllm/vllm-openai:latest \
    --model mistralai/Mistral-Small-Instruct-2409 \
    --served-model-name mistral-small \
    --enable-auto-tool-choice
```

#### Python Installation

```bash
# Install vLLM
pip install vllm

# Start server with tool calling support
python -m vllm.entrypoints.openai.api_server \
    --model mistralai/Mistral-Small-Instruct-2409 \
    --host 0.0.0.0 \
    --port 8000 \
    --enable-auto-tool-choice
```

### Advanced vLLM Configuration

#### Performance Optimization

```bash
# GPU memory fraction
--gpu-memory-utilization 0.9

# Tensor parallelism for multi-GPU
--tensor-parallel-size 2

# Quantization
--quantization awq

# Custom context length
--max-model-len 32768

# Batch processing
--max-num-seqs 32

# REQUIRED: Enable tool calling support
--enable-auto-tool-choice
```

#### Multiple Model Serving

```bash
# Start server with multiple models and tool calling
python -m vllm.entrypoints.openai.api_server \
    --model mistralai/Mistral-Small-Instruct-2409 \
    --model microsoft/Phi-3-medium-4k-instruct \
    --served-model-name mistral-small,phi-3-medium \
    --host 0.0.0.0 \
    --port 8000 \
    --enable-auto-tool-choice
```

### iHub Apps Configuration

Create model configuration `contents/models/vllm-local.json`:

```json
{
  "id": "vllm-mistral-small",
  "modelId": "mistral-small",
  "name": {
    "en": "Mistral Small 3.2 (vLLM)",
    "de": "Mistral Small 3.2 (vLLM)"
  },
  "description": {
    "en": "High-performance Mistral Small with tool calling via vLLM",
    "de": "Hochleistungs Mistral Small mit Tool-Calling über vLLM"
  },
  "url": "http://localhost:8000/v1/chat/completions",
  "provider": "local",
  "contextWindow": 32768,
  "maxOutputTokens": 16000,
  "supportsTools": "auto",
  "supportsImages": false,
  "enabled": true,
  "default": false
}
```

### Environment Configuration

```bash
# API key (can be any value for local vLLM)
export OPENAI_API_KEY="vllm-local"

# Custom endpoint if needed
export VLLM_ENDPOINT="http://localhost:8000"
```

### Reasoning / Thinking Output

Reasoning models served by vLLM (DeepSeek-R1, Qwen3, gpt-oss, etc.) can return their
chain-of-thought in a field separate from the final answer. iHub surfaces this as a
dedicated "thinking" stream in the chat UI, just like Gemini's extended thinking.

**1. Start vLLM with a reasoning parser** so the reasoning is emitted separately:

```bash
python -m vllm.entrypoints.openai.api_server \
    --model Qwen/Qwen3-8B \
    --host 0.0.0.0 --port 8000 \
    --enable-auto-tool-choice \
    --reasoning-parser qwen3        # e.g. qwen3, deepseek_r1 — match your model
```

**2. Enable thinking in the model config.** Both the dedicated vLLM provider
(`"provider": "local"`) and the OpenAI-compatible provider (`"provider": "openai"`)
support reasoning — iHub reads `reasoning` (current vLLM) or `reasoning_content`
(legacy / DeepSeek) from the response either way.

```json
{
  "id": "qwen3-vllm",
  "modelId": "Qwen/Qwen3-8B",
  "name": { "en": "Qwen3 (vLLM, reasoning)" },
  "description": { "en": "Qwen3 served by vLLM with reasoning enabled" },
  "url": "http://localhost:8000/v1/chat/completions",
  "provider": "local",
  "contextWindow": 32768,
  "maxOutputTokens": 16384,
  "supportsTools": "auto",
  "thinking": {
    "enabled": true,
    "chatTemplateKwargs": { "enable_thinking": true }
  },
  "enabled": true
}
```

- `thinking.enabled` turns reasoning support on for the model.
- `thinking.chatTemplateKwargs` is the per-request knob vLLM passes into the chat
  template. It is **model-specific**: Qwen3 uses `enable_thinking`, Granite uses
  `thinking`. When omitted, iHub defaults to `{ "enable_thinking": <toggle> }`. When the
  override is a single boolean toggle, its value is the default and the app/user thinking
  setting still overrides it (so reasoning can be turned off even for a non-`enable_thinking`
  key). Multi-key overrides are passed through verbatim for advanced setups.
- `"level": "minimal"|"low"|"medium"|"high"` is sent as `reasoning_effort` (honored by
  e.g. gpt-oss). Qwen3's chat template ignores it; to limit Qwen3's thinking, turn on the
  token budget below.
- `"tokenBudget": true` sends a reasoning token cap, `thinking_token_budget`, taken from the
  level: `minimal` 512, `low` 1,024, `medium` 2,048, `high` 8,192, `xhigh` 16,384 (no level:
  `medium`'s). `xhigh` reaches its full budget only with `maxOutputTokens` of 32,768 or more. When
  the budget is spent, vLLM ends the reasoning and the model writes the answer.
  `"budgetTokens": 4000` sets the number directly and turns the budget on by itself. Either way
  the budget is capped at half of the output limit, so the answer always keeps the other half.
  Only the dedicated `"provider": "local"` sends it.
- The levels are the same for every model. Some models, such as Qwen3.6, almost always think
  until the budget is spent, so the level mostly decides how long the user waits for the first
  word of the answer. In measurements on Qwen3.6 and Gemma 4, short structured tasks gained
  nothing beyond about 256 reasoning tokens, answers that cite sources needed about 2,000, and
  the longest reasoning seen was about 4,700 tokens. Set `budgetTokens` where a model or app
  needs something else.
- The budget is **off by default** because vLLM refuses it with HTTP 400 ("thinking_token_budget
  is set but reasoning_config is not configured") unless the server is set up for it. Before you
  turn it on, set up the server as described in
  [Limiting Reasoning on Your Own vLLM Server](#limiting-reasoning-on-your-own-vllm-server),
  including the transition phrase.
- To let the model reason without showing the reasoning, set `"thoughts": false`. iHub then
  sends `include_reasoning: false`: vLLM still generates the reasoning tokens (answer quality
  is unchanged, and they still take time and count against `maxOutputTokens`) but leaves them
  out of the response. This is the model default; an app's `thinking.thoughts` and the user's
  "Show thinking process" toggle override it. Requires a vLLM version that supports
  `include_reasoning` and the dedicated `"provider": "local"` — the `openai` provider does
  not send it, because the OpenAI API rejects unknown fields.

- **Reasoning uses the output limit.** vLLM counts reasoning tokens against `max_tokens`
  (`maxOutputTokens`). The reasoning budget above keeps at least half of it for the answer. If a
  model still runs out while thinking (without the budget), the answer
  is empty and the message says the model used its whole output limit for thinking, with a
  **Retry** button. Turn on `tokenBudget`, lower `level` or `budgetTokens`, or raise `maxOutputTokens` (keep prompt +
  `maxOutputTokens` within the server's `max_model_len`). `"thoughts": false` only hides the
  text.

> [!NOTE]
> The `reasoning` field only appears when vLLM was started with a matching
> `--reasoning-parser`. Without it, vLLM inlines the chain-of-thought into the normal
> content and no separate thinking stream is shown.

### Keep the Prompt Cache of Your Model Server

vLLM keeps the prompts it has read and reads only what follows the first change. The more of a chat
stays the same from turn to turn, the more users one card serves. These settings keep the start of
the prompt the same. All of them are off by default:

| Setting | What it keeps the same |
| ------- | ---------------------- |
| **Admin → Projects → Project settings → Where the sections go: Next to the question** (`projects.excerpts.placement: "message"` in `platform.json`) | The system prompt of a chat with a large project. See [Projects](projects.md#excerpts-next-to-the-question). |
| `chats.contextTools.fromFirstTurn: true` in `platform.json` | The list of tools. By default the tools that look up earlier sources, files and created files appear once a chat has some, usually on the second turn. With the setting every chat has all six from the start (about 1,100 tokens, the same for every chat of an app). |
| **Admin → Models → Reuse earlier answers from the prompt cache** (`thinking.preserveThinking: true` in the model) | The last answer, when thinking is off. For Qwen3.6: its chat template writes an empty thinking block before a new answer and leaves it out of older ones. The setting sends `preserve_thinking: true` in `chat_template_kwargs`. Leave it off for models whose template does not know this argument. |

Some changes always make the server read a chat again: a new day (the prompt holds the date), another
language, model or tool selection, a skill that becomes active, and a file of an earlier turn that no
longer fits. An app prompt that uses `{{time}}` changes the prompt on every turn; use `{{date}}` instead.

To check the effect, compare `gen_ai.client.inference.usage.cache_read.input_tokens` with the input
tokens (see [Telemetry](telemetry.md)). vLLM reports cached tokens when it is started with
`--enable-prompt-tokens-details`.

### Let Short Questions Overtake Long Files

A question with a very long file can fill most of the card's memory. By default vLLM serves requests
in the order they arrive, so every short question behind the file waits until it is read.

1. Start vLLM with `--scheduling-policy priority`. Without it, vLLM rejects every request of the
   model with an error.
2. In iHub, turn on **Admin → Models → Short questions first** (`shortPromptsFirst: true` in the
   model). It is off by default.

A long prompt then waits up to about 2.5 seconds longer per 10,000 tokens while the server is full. It
is never held back for longer than that. Other programs that use the same server without a priority
go before iHub.

### Answer Very Long Files One at a Time

vLLM starts a request only when its whole prompt fits into the free memory of the card. When two very
long files arrive together, the second one waits, and every request behind it waits too.

Turn on **Admin → Models → One very long file at a time** (`oneLongPromptAtATime: true` in the
model). A prompt of 40,000 tokens or more then waits in iHub until the one before it is answered.
Short questions go past it. The setting is off by default and counts each server of a model on its own.
All workers of one iHub installation share the count; separate installations and other programs do not.

**The price:** a very long file can wait a minute or more when others are ahead of it. The wait
counts toward the time limit of the request (`REQUEST_TIMEOUT`, 5 minutes by default).
`ihub.llm.requests.queued` shows how many requests wait (see [Telemetry](telemetry.md)).

Use it together with **Short questions first**. While a long prompt is read, vLLM can also read
short ones beside it when it runs with a low `--long-prefill-token-threshold`.

### Limit the Length of Files

One file of 130,000 tokens, about 260 pages, can take half of the memory a 48 GB card has for all
chats. You decide how long a file may be before iHub stops sending it as a whole.

Enter a number in **Admin → Models → Longest file (tokens)** (`maxFileTokens` in the
model). 500 tokens are about one page. The lowest number is 20,000. Empty means no limit, which is
the default.

Of a longer file, iHub sends three things, about 10,000 tokens at most:

- its beginning
- its outline, or the start of its parts when it has no headings
- the paragraphs that match the question

Each later question adds the paragraphs that match it. The model reads more with its file tool when it
needs it. Users see a note under the message field when a file is over the limit.

> [!WARNING]
> An answer about a file over the limit can miss something, above all when the question is about the
> whole file, such as a summary or a comparison. Choose the limit so that the usual files of your
> users stay below it.

**iHub still sends the whole file** when the model cannot read on from a part:

- the model has no tools
- the chat is temporary or chats are not stored
- the app has a prompt template or an answer format, for example a translation app

The limit applies to files uploaded to a chat. Projects have a limit of their own, see
[Projects](projects.md). The metric `ihub.chat.long_files` shows how many files were over the limit
(see [Telemetry](telemetry.md)).

### Limiting Reasoning on Your Own vLLM Server

Reasoning models such as Qwen3 can think for thousands of tokens before they answer, which can
take 20–35 seconds on typical GPUs. iHub can cap that thinking per request, but only if the vLLM
server is started for it. This section is for anyone who runs vLLM themselves: it covers the two
server options, the iHub setting and how to check the result.

**How it works.** iHub sends a reasoning budget with every request (`thinking_token_budget`).
vLLM counts the model's reasoning tokens, and when the budget is spent it inserts a fixed text
that ends the reasoning. The model then writes its answer.

**Why the transition phrase matters.** The budget can run out in the middle of a sentence. If vLLM
inserts only the end-of-reasoning marker (`</think>` for Qwen3), the model often carries on with
the interrupted thought, now in the answer the user sees. A short **transition phrase** in front
of the marker, such as "I have to give the solution based on the reasoning directly now.", reads
to the model as its own last thought and makes it switch cleanly to the answer. In IntraFind's
measurements on Qwen3.6 and Gemma 4, reasoning leaked into up to 17% of answers without the
phrase and into 1 of 576 with it.

#### Step 1: Start vLLM with a Reasoning Parser and a Reasoning Config

Add two options to the command that starts vLLM:

```bash
vllm serve Qwen/Qwen3-8B \
    --host 0.0.0.0 --port 8000 \
    --enable-auto-tool-choice \
    --reasoning-parser qwen3 \
    --reasoning-config '{"reasoning_start_str": "<think>", "reasoning_end_str": "I have to give the solution based on the reasoning directly now.</think>"}'
```

- `--reasoning-parser` separates the reasoning from the answer, so iHub can show it as the thinking
  process. Use the parser for your model family, such as `qwen3` or `deepseek_r1`; the
  [vLLM reasoning outputs page](https://docs.vllm.ai/en/latest/features/reasoning_outputs.html)
  lists them.
- `--reasoning-config` is a JSON object with two keys:
  - `reasoning_start_str`: the marker the model writes when it starts reasoning. vLLM counts the
    budget from here.
  - `reasoning_end_str`: the text vLLM inserts when the budget is spent: the transition phrase,
    followed directly by the model's own end-of-reasoning marker. It must **end with that exact
    marker**, or the reasoning and the answer are not separated.
- **Markers per model.** Qwen3 and DeepSeek-R1 models use `<think>` and `</think>`. For other
  models, take the markers from the model's chat template (`chat_template` in its
  `tokenizer_config.json`) or from the vLLM reasoning parser for that model.
- Without `--reasoning-config`, vLLM takes the markers from the reasoning parser. The budget then
  works too, but the reasoning ends without a transition phrase and is more likely to leak into
  the answer.

In Docker Compose or Kubernetes, pass the same options as separate entries of the container's
command, with the JSON as one entry:

```yaml
command:
  - --model
  - Qwen/Qwen3-8B
  - --reasoning-parser
  - qwen3
  - --reasoning-config
  - '{"reasoning_start_str": "<think>", "reasoning_end_str": "I have to give the solution based on the reasoning directly now.</think>"}'
```

#### Step 2: Turn On the Budget in iHub

In **Admin → Models → Edit → Reasoning**, turn on **Limit reasoning in tokens** and pick a
**Reasoning effort**. In the model's JSON this is:

```json
{
  "provider": "local",
  "thinking": {
    "enabled": true,
    "tokenBudget": true,
    "level": "medium"
  }
}
```

The effort sets the budget: `minimal` 512, `low` 1,024, `medium` 2,048, `high` 8,192, `xhigh`
16,384 tokens, at most half of the model's output limit (`maxOutputTokens`). Only the dedicated
vLLM provider (`"provider": "local"`) sends the budget.

#### Step 3: Check the Result

Send a request with a very small budget straight to the vLLM server:

```bash
curl http://localhost:8000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "Qwen/Qwen3-8B",
    "messages": [{"role": "user", "content": "9.11 and 9.8, which is greater?"}],
    "thinking_token_budget": 20
  }'
```

In the response, the message's `reasoning` field ends after about 20 tokens, with the transition
phrase, and `content` holds the answer without leftover reasoning. Then ask a question in iHub
with the model: the thinking process appears separately above the answer.

#### Troubleshooting

| What you see                                                    | Cause and fix                                                                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The request fails with HTTP 400 that mentions `reasoning_config` | The server has no reasoning setup. Add the options from Step 1, or turn **Limit reasoning in tokens** off.                                                                                              |
| The answer starts with text that reads like reasoning           | `reasoning_end_str` has no transition phrase, or does not end with the model's exact end marker.                                                                                                        |
| The reasoning appears in the answer and no thinking is shown     | `--reasoning-parser` is missing or does not match the model.                                                                                                                                            |
| vLLM does not start and reports empty token IDs                  | `reasoning_start_str` or `reasoning_end_str` is empty or does not match anything in the model's vocabulary. Check the markers.                                                                          |
| `--reasoning-config` or `thinking_token_budget` is not accepted   | The vLLM version is too old for the reasoning budget. Update vLLM, or leave **Limit reasoning in tokens** off.                                                                                         |
| Answers are cut off                                             | Reasoning and answer share `maxOutputTokens`. Raise it, keeping prompt plus `maxOutputTokens` within the server's `max_model_len`.                                                                       |

---

### Tool Calls on vLLM

vLLM can hold a model to the exact form of a tool call (`strict`). It then takes the values of a call
only in the order in which the tool lists them. If the model writes them in another order, vLLM drops
the optional ones without an error. iHub therefore asks for `strict` only for tools that cannot lose a
value this way. This is the standard; a tool that sets `strict` itself keeps its own value. You do not
need to set anything.

## Language of the Answer

Small models sometimes answer in another language than the one of the question. For a model with the
provider `local`, iHub tells the model which language you write in, when this is clear from your
message. It knows English, German, French, Spanish, Italian, Dutch, Polish and Portuguese. You do not
need to set anything. Three cases stay as they are: an app with a prompt template of its own, an
answer in a fixed JSON form, and a message in two languages.

## Troubleshooting

### Common Connection Issues

#### LM Studio
```bash
# Check if server is running
curl -X GET http://localhost:1234/v1/models

# Test chat completion
curl -X POST http://localhost:1234/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-oss","messages":[{"role":"user","content":"Hello"}]}'
```

#### Jan.ai
```bash
# Verify server status
curl -X GET http://localhost:1337/v1/models \
  -H "Authorization: Bearer jan-local-key-123"

# Test with authentication
curl -X POST http://localhost:1337/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer jan-local-key-123" \
  -d '{"model":"mistralai/Mistral-Small-Instruct-2409","messages":[{"role":"user","content":"Test"}]}'
```

#### vLLM
```bash
# Check vLLM server health
curl http://localhost:8000/health

# List available models
curl http://localhost:8000/v1/models

# Test inference
curl -X POST http://localhost:8000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"mistral-small","messages":[{"role":"user","content":"Hello"}]}'
```

### Performance Issues

1. **Memory Issues**
   - Reduce model size or use quantized versions
   - Adjust GPU memory allocation
   - Monitor system resources

2. **Slow Response Times**
   - Use smaller models for faster responses
   - Enable GPU acceleration
   - Optimize batch sizes

3. **Connection Timeouts**
   - Increase timeout values in iHub Apps configuration
   - Check firewall and antivirus settings
   - Verify network connectivity

### Model Loading Issues

1. **Model Not Found**
   - Verify model is downloaded and available
   - Check model name matches configuration
   - Ensure sufficient disk space

2. **Incompatible Models**
   - Use GGUF format for LM Studio and Jan.ai
   - Verify model architecture compatibility
   - Check hardware requirements

### iHub Apps Integration Issues

1. **Authentication Errors**
   - Verify API key configuration
   - Check endpoint URLs
   - Ensure CORS is enabled (Jan.ai)

2. **Feature Limitations**
   - Tool calling: Verify model supports function calling
   - Images: Check vision model capabilities
   - Structured output: Confirm provider support

---

## Production Deployment

### Docker Compose Example

```yaml
version: '3.8'
services:
  ihub-apps:
    build: .
    environment:
      - OPENAI_API_KEY=local-key
    ports:
      - "3000:3000"
    depends_on:
      - vllm-server

  vllm-server:
    image: vllm/vllm-openai:latest
    command: >
      --model mistralai/Mistral-Small-Instruct-2409
      --served-model-name mistral-small
      --host 0.0.0.0
      --port 8000
      --gpu-memory-utilization 0.8
      --enable-auto-tool-choice
    ports:
      - "8000:8000"
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
```

### One Model on Several Servers

List every server in the model, and iHub spreads the chats over them. See
[Run One Model on Several Servers](models.md#run-one-model-on-several-servers).

### Load Balancing Multiple Providers

If you already run a load balancer in front of your model servers, keep it. Enter its address as the
only **API URL** of the model:

```json
// contents/models/load-balanced-local.json
{
  "id": "local-cluster",
  "modelId": "distributed-model",
  "name": { "en": "Load Balanced Local Models" },
  "description": { "en": "Multiple local providers for high availability" },
  "url": "http://localhost:8080/v1/chat/completions",
  "provider": "openai",
  "contextWindow": 8192,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}
```

A load balancer usually sends the next question of a chat to any server, which then reads the whole
chat again. The server list in iHub keeps each chat on one server.

### Monitoring and Logging

```bash
# Monitor vLLM performance
curl http://localhost:8000/metrics

# Check LM Studio logs
tail -f ~/.config/LMStudio/logs/server.log

# Jan.ai debugging
# Enable debug mode in Jan.ai settings
```

---

## Per-Model API Key Configuration

In some scenarios, you may need different API keys for different models, especially when using multiple providers or when models require specific authentication tokens.

### Method 1: Using apiKey Field in Model Configuration

Instead of using provider-level environment variables, you can specify API keys directly in model configurations:

```json
// contents/models/lm-studio-premium.json
{
  "id": "lm-studio-premium",
  "modelId": "gpt-oss",
  "name": { "en": "GPT-OSS Premium (LM Studio)" },
  "url": "http://localhost:1234/v1/chat/completions",
  "provider": "openai",
  "apiKey": "lm-studio-premium-key",
  "contextWindow": 8192,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}

// contents/models/jan-ai-enterprise.json
{
  "id": "jan-ai-enterprise", 
  "modelId": "mistralai/Mistral-Small-Instruct-2409",
  "name": { "en": "Mistral Small Enterprise (Jan.ai)" },
  "url": "http://localhost:1337/v1/chat/completions",
  "provider": "openai",
  "apiKey": "jan-enterprise-auth-token",
  "contextWindow": 32768,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}

// contents/models/vllm-production.json
{
  "id": "vllm-production",
  "modelId": "mistral-small",
  "name": { "en": "Mistral Small Production (vLLM)" },
  "url": "http://production-server:8000/v1/chat/completions", 
  "provider": "openai",
  "apiKey": "production-vllm-secure-key",
  "contextWindow": 32768,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}
```

### Method 2: Environment Variable Override per Model

You can use model-specific environment variables that override the default provider key:

```bash
# Default provider key (fallback)
export OPENAI_API_KEY="default-local-key"

# Model-specific keys
export LM_STUDIO_GPT_OSS_KEY="lm-studio-premium-key"
export JAN_MISTRAL_KEY="jan-enterprise-auth-token"
export VLLM_PRODUCTION_KEY="production-vllm-secure-key"
```

Then reference these in your model configurations:

```json
{
  "id": "lm-studio-gpt-oss",
  "modelId": "gpt-oss",
  "name": { "en": "GPT-OSS (LM Studio)" },
  "url": "http://localhost:1234/v1/chat/completions",
  "provider": "openai",
  "apiKey": "${LM_STUDIO_GPT_OSS_KEY}",
  "contextWindow": 8192,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}
```

### Method 3: Multiple Provider Instances

For completely separate provider instances with different authentication:

```json
// contents/models/local-dev-model.json
{
  "id": "local-dev-model",
  "modelId": "gpt-oss", 
  "name": { "en": "Development Model" },
  "url": "http://localhost:1234/v1/chat/completions",
  "provider": "openai",
  "apiKey": "dev-environment-key",
  "contextWindow": 4096,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}

// contents/models/local-staging-model.json  
{
  "id": "local-staging-model",
  "modelId": "mistralai/Mistral-Small-Instruct-2409",
  "name": { "en": "Staging Model" },
  "url": "http://staging-host:1337/v1/chat/completions", 
  "provider": "openai",
  "apiKey": "staging-environment-key",
  "contextWindow": 8192,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}

// contents/models/local-prod-model.json
{
  "id": "local-prod-model", 
  "modelId": "mistral-small",
  "name": { "en": "Production Model" },
  "url": "http://prod-cluster:8000/v1/chat/completions",
  "provider": "openai", 
  "apiKey": "production-secure-token",
  "contextWindow": 32768,
  "maxOutputTokens": 4096,
  "supportsTools": "auto",
  "enabled": true
}
```

### Security Best Practices for Per-Model Keys

1. **Environment Variables**: Store sensitive keys in environment variables, not directly in JSON files
2. **Key Rotation**: Implement regular key rotation for production environments
3. **Access Control**: Use different keys for different environments (dev/staging/prod)
4. **Monitoring**: Log authentication failures and monitor for unauthorized access
5. **Least Privilege**: Grant minimal required permissions for each API key

### Example Environment File (.env)

```bash
# Default fallback
OPENAI_API_KEY="default-local-key"

# LM Studio instances
LM_STUDIO_DEV_KEY="lms-dev-12345"
LM_STUDIO_PROD_KEY="lms-prod-67890"

# Jan.ai instances  
JAN_DEV_KEY="jan-dev-abcdef"
JAN_PROD_KEY="jan-prod-ghijkl"

# vLLM clusters
VLLM_DEV_KEY="vllm-dev-mnopqr"
VLLM_STAGING_KEY="vllm-staging-stuvwx"
VLLM_PROD_KEY="vllm-prod-yzabcd"
```

This approach provides fine-grained control over authentication while maintaining security and flexibility across different deployment scenarios.

---

## Best Practices

### Security

1. **Local Network Only**: Use `127.0.0.1` for single-machine setups
2. **API Keys**: Use strong, unique API keys for each deployment
3. **Firewall Rules**: Restrict access to trusted IP ranges
4. **Regular Updates**: Keep all providers updated to latest versions

### Performance

1. **Hardware Optimization**: Match model size to available hardware
2. **Model Selection**: Choose appropriate models for your use cases
3. **Caching**: Implement response caching for repeated queries
4. **Load Testing**: Test under expected concurrent user loads

### Monitoring

1. **Resource Usage**: Monitor CPU, GPU, and memory consumption
2. **Response Times**: Track inference latency and throughput
3. **Error Rates**: Monitor for failed requests and connection issues
4. **Model Performance**: Evaluate output quality regularly

### Maintenance

1. **Model Updates**: Regularly update to newer model versions
2. **Configuration Backups**: Backup model and app configurations
3. **Log Rotation**: Manage log file sizes and retention
4. **Health Checks**: Implement automated health monitoring

---

This comprehensive guide enables you to leverage the full power of local LLM providers with iHub Apps, ensuring privacy, performance, and flexibility for your AI applications.