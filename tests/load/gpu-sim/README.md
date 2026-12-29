# Simulated GPU card for the load test

A model of one vLLM server with Qwen3.6-35B-A3B on one 48 GB card. Use it to compare iHub versions and
vLLM settings before you book time on a real card. **Its user numbers are estimates.** Only a run of
the load test on the card itself shows how many users it serves.

| File                          | Purpose                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `record.mjs`, `recorder.mjs`  | Start a real iHub server and record the exact prompts it sends for each load test scenario                                      |
| `prepare.py`, `qwen.py`       | Count the tokens with the real tokenizer and chat template                                                                      |
| `replay.mjs`                  | Replay the recording with any number of users in virtual time, in seconds; the columns are those of the load test               |
| `serve.mjs`                   | The same card as an OpenAI-compatible server in real time, for `LT_LLM_URL`                                                     |
| `engine.mjs`, `blockPool.mjs` | The card: batching, prefix cache, waiting, preemption, speculative decoding, cache in main memory                               |
| `calibrate.mjs`               | Step times fitted to the direct probe of the card                                                                               |
| `fit-metrics.mjs`             | Fits reading speed and step times to the card's `/metrics` before and after a real run, and checks them against its first words |
| `cards.mjs`                   | Named card configurations                                                                                                       |

## Use it

You need the files `tokenizer.json`, `tokenizer_config.json` and `chat_template.jinja` of
`Qwen/Qwen3.6-35B-A3B-FP8` in one directory, and a Python environment with `transformers` and `jinja2`.

```bash
# 1. Record a checkout (about 10 minutes). --platform merges settings into platform.json.
node tests/load/gpu-sim/record.mjs --repo /path/to/checkout --out /tmp/traces/mine

# 2. Count tokens. With --preserve-thinking once more for cards that use it (c2 to c5).
python tests/load/gpu-sim/prepare.py --qwen /path/to/qwen --traces /tmp/traces/mine

# 3. Simulate.
node tests/load/gpu-sim/replay.mjs --traces /tmp/traces/mine --mix capacity-gpu --card today --users 10,20,30

# Or run the real load test against the simulated card.
node tests/load/gpu-sim/serve.mjs --qwen /path/to/qwen --card today --port 8100
```

After a real run, fit the times the probe never measured. Save the card's `/metrics` before and after:

```bash
node tests/load/gpu-sim/fit-metrics.mjs --before before.txt --after after.txt --traces /tmp/traces/mine \
  --mix capacity-gpu --users 20,40,60 --card c3-slow --set poolBlocks=289 --results results/shard-0.json
```

It prints the `--set` values for `replay.mjs`. First words are only compared, never fitted.

## Where the numbers come from

- **Rules of the scheduler and the cache:** vLLM's source, and the cache size the card reports.
- **Step times:** fitted to the direct probe of the card in November 2026 only. The error is about 20 %.
- **User measurements are never used for fitting.** They only check the result.

How well it matches the measured first word (95 of 100 messages, thinking off, today's prompts):

| Workload       | Users | Measured (s) | Simulated (s), range of 15 runs |
| -------------- | ----: | -----------: | ------------------------------: |
| `projects`     |    20 |          2.9 |                   4.4 (3.8–6.0) |
| `projects`     |    30 |          5.1 |                  8.5 (6.4–10.5) |
| `projects`     |    40 |         11.5 |                13.3 (10.7–17.5) |
| `company`      |    30 |          2.4 |                  7.9 (2.0–14.5) |
| `company`      |    40 |         17.5 |                 11.6 (3.6–22.0) |
| `company`      |    60 |         28.2 |                22.3 (10.6–32.8) |
| `capacity-gpu` |    10 |          3.3 |                  3.6 (1.8–16.0) |
| `capacity-gpu` |    20 |         16.8 |                  7.2 (3.1–18.9) |

A few very long files decide the result of one five-minute level, so single runs differ a lot. Read
the simulated user limit as right within about 10 users at this size.

## Guesses and open points

The simulated limit of today's card is 16 users for `capacity-gpu` and 19 for `company` with today's
iHub. Changing one guess at a time moves it as follows (other random seeds alone move it by a few
users):

| Guess                                                | `capacity-gpu` | `company` |
| ---------------------------------------------------- | -------------: | --------: |
| Tokens per step 512 or 8,192, fitted again           |             20 |     20–30 |
| Reading 0.10 or 0.155 ms per token (standard 0.121)  |          15–20 |     15–30 |
| Extra time per reading step 3 or 20 ms (0)           |          15–16 |     17–19 |
| Time before the first token leaves 0 or 300 ms (100) |          15–17 |     17–19 |
| Cost of speculative decoding, low or high            |          14–17 |     20–25 |
| Saved states per running request 1 or 4 (3)          |          17–20 |        20 |

- In the probe, project and file requests used more of the cache than this model gives them (17 %
  against 12 %, 28 % against 19 %). The reason is not known, and the model is not adjusted to hide it.
- The questions of the load test repeat within a chat. This favours an iHub that sends a section only once.
- The recorder never calls a tool. A real model may call `knowledge_search` and read more.
- Reading speed with steps above 2,048 tokens has not been measured: every candidate card has a
  `-slow` and a `-fast` variant.
