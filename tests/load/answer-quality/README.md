# Answer quality of project prompts

Asks a model the same 242 questions about project documents with two versions of iHub's prompt. A blind comparison of the answers then shows whether the shorter excerpts are as good.

- `current`: the excerpt settings iHub ships.
- `passages`: `projects.excerpts` with placement `message`, unit `passage`, 24 sections and a minimum score of 0.4.

You need Node 22 or later, iHub's own dependencies (`npm run install:all`), internet access for the first run (12 MB of public data) and an OpenAI-compatible server.

```bash
node tests/load/answer-quality/collect.mjs --url http://localhost:8000/v1
```

The run stops after 10 minutes (`--minutes`) and sends at most 8 requests at once. The same command continues a stopped run. `--dry-run` builds the prompts and sends nothing. Set `LLM_API_KEY` for a server that needs a key.

All answers go to `tests/load/results/answer-quality/answers.jsonl`, one JSON object per line: `id`, `question`, `knownAnswer`, `version` and `text`. The script does not judge them. Hide `version` from whoever does.

The questions come from the training split of [GermanQuAD](https://huggingface.co/datasets/deepset/germanquad) and the validation dialogues of [MultiDoc2Dial](https://doc2dial.github.io/multidoc2dial/). They are for development; keep a test split you never tuned on for a final check.

## Judge the answers

The rules are in [judging.md](judging.md): two passes by separate readers, who do not know the versions, and a margin that was fixed before the first answer.

```bash
cd tests/load/answer-quality; R=../results/answer-quality
node pairs.mjs ../../.. $R/pairs.jsonl
node judge.mjs pack $R/packed.json $R/answers.jsonl
node judge.mjs sheets $R/packed.json $R/pairs.jsonl $R/sheets
# Give each sheet to one reader. Save the lines it writes as <sheet>.verdict.txt.
node judge.mjs score $R/packed.json $R/pairs.jsonl $R/sheets
```
