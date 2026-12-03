# Features — 5.7.3

## Chat: chats load faster and send less data to the browser

**For:** users · **Available:** on by default

Chats that create documents, run searches or condense earlier results now load faster. Your browser
receives only what the chat shows, not everything the model wrote into a tool call.

- A generated file shows its card at once and loads only when you open or download it.
- The details of a tool call show each value cut to 160 characters. Search queries, links and
  document IDs stay complete.
- The notes of a condensed search show the facts found and what was not found, up to 2,000
  characters.
- Sources that several searches found are sent only once.

**For developers:** the `/v1` APIs and the run log still receive the full data.
**Learn more:** [Streaming events → What the browser is sent](../../streaming-events.md#what-the-browser-is-sent)

## Models: reasoning effort Extra high

**For:** admins · **Available:** on by default

A new reasoning effort, **Extra high** (`xhigh`), gives a vLLM model with a reasoning budget
16,384 tokens for tasks that need more thinking. It reaches that budget only with an output limit
of 32,768 tokens or more. Every other provider treats **Extra high** as **High**.

**Learn more:** [Local LLM providers](../../local-llm-providers.md#limiting-reasoning-on-your-own-vllm-server)
