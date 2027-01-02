# Simulated GPU card for the load test

A model of one vLLM server with Qwen3.6-35B-A3B on one 48 GB card. Use it to compare iHub versions and
vLLM settings before you book time on a real card. **Its user numbers are estimates. Do not use them
for sizing.** Only a run of the load test on the card itself shows how many users it serves.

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

# 2. Count tokens. With --preserve-thinking once more for an iHub that sends preserve_thinking.
python tests/load/gpu-sim/prepare.py --qwen /path/to/qwen --traces /tmp/traces/mine

# 3. Simulate.
node tests/load/gpu-sim/replay.mjs --traces /tmp/traces/mine --mix capacity-gpu --card today --users 10,20,30

# Or run the real load test against the simulated card.
node tests/load/gpu-sim/serve.mjs --qwen /path/to/qwen --card today --port 8100
```

After a real run, fit the times the probe never measured. Save the card's `/metrics` before and after:

```bash
node tests/load/gpu-sim/fit-metrics.mjs --before before.txt --after after.txt --traces /tmp/traces/mine \
  --mix capacity-gpu --users 20,40,60 --card a --set poolBlocks=214 --results results/shard-0.json
```

It prints the `--set` values for `replay.mjs`. It only compares the first words and
never fits them. It moves both reading times by the same factor, so it cannot find the slope.

## Cards

| Card                       | What it is                                                                                          | Measured?      |
| -------------------------- | --------------------------------------------------------------------------------------------------- | -------------- |
| `november`, `november-512` | The card of the first measurements in November 2026                                                 | Yes            |
| `today`                    | vLLM 0.34.0 in December 2026: 182 blocks, 2,048 tokens per step, speculative decoding               | Yes            |
| `a`                        | No LoRA slot, 214 blocks, 16,384 tokens per step, long prompts 4,352 per step, 64 GiB main memory   | Yes, one night |
| `c`                        | `a` without speculative decoding, 8,192 tokens per step; 305 blocks by arithmetic                   | **No**         |
| `d`                        | `c` with 4-bit weights; 970 blocks by arithmetic; reading speed assumed as `a`, answers not checked | **No**         |

`--set name=value,name=value` changes any parameter of `engine.mjs`. A list is written `0.85/0.7`.
These describe how iHub and vLLM treat long prompts:

| Parameter                  | Meaning                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `priority=aged`            | iHub's `shortPromptsFirst`, with vLLM's `--scheduling-policy priority`                         |
| `holdLongFrom=40000`       | iHub's `oneLongPromptAtATime`: such a prompt waits in iHub until the one before it is answered |
| `longPromptChunk`          | vLLM's `--long-prefill-token-threshold`                                                        |
| `prefillInterval`          | vLLM's `--prefill-schedule-interval`                                                           |
| `reserveFull=false`        | vLLM's `--no-scheduler-reserve-full-isl`                                                       |
| `prefillMsPerToken`        | Time to read one token at the start of a prompt                                                |
| `prefillMsPerTokenAt1k`    | How much longer one token takes for every 1,000 tokens before it                               |
| `draftAcceptance=0.85/0.7` | Share of the first and second guessed token that is right                                      |

## Where the numbers come from

- **Rules of the scheduler and the cache:** the source of vLLM 0.34.0, and the cache size the card reports.
- **Step times of `november`:** fitted to the direct probe of the card in November 2026. The error is
  about 20 %.
- **Reading time of `a` and `today`:** set by hand after real runs on 29 December 2026. Reading gets
  slower the longer the prompt is. This rests on two first words on `a`: 30,000 new tokens alone
  (1.9 s) and 134,000 new tokens while others were active (15.0 s). `today` takes the same slope and
  one prompt of 30,000 tokens (4.2 s). The slope is an assumption that fits, not a measured law.

### Compared with the real runs of 29 December

`capacity-gpu`, 2.5 minutes per level, first word of 95 of 100 messages in seconds. One very long
file decides such a short level. The simulated column therefore holds only runs with about as many
of them as the real one: the median, and in brackets where 80 % of the runs lie. "Old" is the prompt
without the new excerpts, "new" with them.

| Card    | iHub, option    | Users | Very long files | Measured |        Simulated |
| ------- | --------------- | ----: | --------------: | -------: | ---------------: |
| `today` | old             |    10 |               0 |      2.3 |    2.2 (1.6–4.0) |
| `today` | old             |    20 |               1 |     19.6 | 18.8 (10.7–28.1) |
| `today` | new             |    10 |               0 |      2.4 |    1.3 (1.0–3.3) |
| `today` | new             |    20 |               1 |     11.9 |  21.3 (6.3–30.9) |
| `a`     | old             |    20 |               0 |      1.5 |    1.3 (0.9–2.0) |
| `a`     | old             |    40 |               2 |     14.8 |   9.9 (6.1–17.6) |
| `a`     | new             |    20 |               2 |     11.1 |  11.5 (2.6–18.2) |
| `a`     | new, `priority` |    15 |               0 |      0.8 |    0.7 (0.6–1.0) |
| `a`     | new, `priority` |    20 |               1 |      6.5 |   3.0 (1.3–10.3) |
| `a`     | new, `priority` |    30 |               1 |     14.9 |   7.2 (1.3–12.5) |
| `a`     | new, `priority` |    40 |               1 |      9.8 |   7.4 (1.6–14.3) |

These runs are no independent proof: the 134,000-token prompt used for the fit comes from one of them.
In the real run `today`, new, 20 users, the very long file is not among the counted answers, but it held
up others. Its simulated runs count one, so that row is the weakest comparison.

### Compared with the November runs

Card `november`, five minutes per level, 15 simulated runs. These runs were not used for fitting.

| Workload       | Users | Measured (s) | Simulated (s), range of 15 runs |
| -------------- | ----: | -----------: | ------------------------------: |
| `projects`     |    20 |          2.9 |                   4.7 (3.9–6.3) |
| `projects`     |    30 |          5.1 |                  8.7 (5.1–10.6) |
| `projects`     |    40 |         11.5 |                13.5 (10.3–17.0) |
| `company`      |    30 |          2.4 |                  5.4 (3.2–14.5) |
| `company`      |    40 |         17.5 |                 13.9 (3.8–22.2) |
| `company`      |    60 |         28.2 |                 22.5 (7.3–46.6) |
| `capacity-gpu` |    10 |          3.3 |                  3.4 (1.8–12.2) |
| `capacity-gpu` |    20 |         16.8 |                  7.8 (3.8–20.3) |

## What is still wrong

- **Too optimistic with one very long file and `priority`.** At 20 to 40 users the measured first word
  was 1.3 to 2.2 times the simulated one. At 30 users it was slower than all 40 simulated runs.
- **The typical first word of the new prompt is too fast:** 0.37 s against 0.65 s at 20 users on `a`.
- **The times between the steps of an answer do not match.** On `a`, most pauses for reading lasted
  50 to 75 ms. The simulation has almost none of that length and too many above 0.5 s.
- **The share of very long files decides the user limit.** Three times as many of them can halve it.
  Say with every user limit how many there were.
- In the November probe, project and file requests used more of the cache than this model gives them
  (17 % against 11 %, 28 % against 19 %). The reason is not known.
- `c` and `d` never ran. Their block counts and speeds are assumptions.
- The questions of the load test repeat within a chat. This favours an iHub that sends a section only once.
- The recorder never calls a tool. A real model may call `knowledge_search` and read more.
- Requests of other people on the same card are not simulated.
