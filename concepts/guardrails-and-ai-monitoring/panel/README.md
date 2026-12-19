# Panel reports

One review panel per story of epic #4438. Each report checks the concept against the code, collects
the views of ten roles, lists open questions, and gives a spec with tests and acceptance criteria.

| Report | Story |
| --- | --- |
| [01-chain-patterns-warn-safety-tab.md](01-chain-patterns-warn-safety-tab.md) | #4432 Guardrail chain, patterns, warn and block, browser check level 1, Safety tab |
| [02-evaluation-mode.md](02-evaluation-mode.md) | #4433 Evaluation mode and model choice |
| [03-entity-model-masking-tools.md](03-entity-model-masking-tools.md) | #4434 Server entity model, masking and tool guardrails |
| [04-parallel-model-check.md](04-parallel-model-check.md) | #4435 The parallel model check |
| [05-redaction-app.md](05-redaction-app.md) | #4436 The redaction app |
| [06-browser-model.md](06-browser-model.md) | #4437 PII model in the browser |

The panels wrote their reports independently, so they differ in places: file locations of the
entity models, the runtime on the server, model sizes, admin paths and the names of stream events.
The concept [README](../README.md), [engineering.md](../engineering.md) and
[ui-design.md](../ui-design.md) record the resolved choices. Where a report and the concept README
differ, the concept README wins.
