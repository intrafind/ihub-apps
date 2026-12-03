# Fixes — 5.7.3

## Models: thinking models no longer fail as unreachable

**For:** users · admins

Image models and Gemini models with a large prompt or high thinking level could fail with this
message, although the endpoint worked:

> could not be reached: it did not answer the connection attempt

The connect timeout now ends once the connection is open. Thinking time no longer counts.

**For admins:** you can remove a `connectTimeoutMs` you raised on a model only for this reason.
**Learn more:** [LLM client → Stream deadlines](../../llm-client.md#stream-deadlines)
