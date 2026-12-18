# Kill points

A kill point is a place in the code where a fault test can end the process: `killPoint('<name>')` from `server/utils/killPoint.js`. This file lists every one. `server/tests/killPoint-inventory.test.js` compares the two tables with the call sites and fails when a kill point is in the code and not here, or here and not in the code.

How a kill point is armed, and what it does in an installation (nothing), is described in [Testing Runs](../../../docs/run-testing.md#the-fault-tier).

## In the server

Call sites under `server/`, outside `server/tests/`.

| Kill point                    | File                                                                    | The process dies                                                                                                                                                                   |
| ----------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e2e-counter-before-write`    | `server/services/integrations/protocols/native/connectors/testTools.js` | inside the tool `e2e_counter_write`, after the call started and before the counter was written                                                                                     |
| `e2e-counter-after-write`     | `server/services/integrations/protocols/native/connectors/testTools.js` | inside the tool `e2e_counter_write`, after the counter was written and before the tool returned its result                                                                         |
| `mid-model-stream`            | `server/services/loop/AgentLoop.js`                                     | while a model answer streams: after a chunk was handed to the client and before the next one is read                                                                               |
| `after-tool-start`            | `server/services/loop/AgentLoop.js`                                     | when a tool call is about to run: after its `tool/call` was recorded (on disk for a call that may change something) and the client was told it started                             |
| `after-result-stored`         | `server/services/loop/AgentLoop.js`                                     | after a call's `tool/result` was recorded (on disk for a call that may change something) and before its sources and its end reach the client                                       |
| `approval-pause`              | `server/services/run/hosts/ChatHost.js`                                 | when a chat turn paused for an approval: after the approval was kept with the chat and before the card was sent                                                                    |
| `workflow-write-step-started` | `server/services/workflow/v2/engine.js`                                 | when a workflow step that may change something is about to run: after its state `running` and its `tool/call` were on disk and the holder was checked                              |
| `workflow-write-step-done`    | `server/services/workflow/v2/engine.js`                                 | after a workflow step that may change something returned and before its result was stored                                                                                          |
| `workflow-item-step-started`  | `server/services/workflow/v2/engine.js`                                 | when a step inside a For each that may change something is about to run for one item: after the item's state `running` and its `tool/call` were on disk and the holder was checked |
| `workflow-item-step-done`     | `server/services/workflow/v2/engine.js`                                 | after a step inside a For each that may change something returned for one item and before its result was stored                                                                    |

The first two are in the test tool, which exists only in a server started with `NODE_ENV=test` and `IHUB_TEST_TOOLS=1`. They give a fault test a write that is in flight when the server dies, without a kill point in the code that runs a tool. The kill points of a feature are added with the feature: the four of the loop and the chat host come with the flush rule ([Run Ledger](../../../docs/run-ledger.md#the-flush-rule)), the two of the new workflow engine with its durable step start ([Workflows](../../../docs/workflows.md)). The kill point "parent waiting on a child" comes with its call site in `delegate`: since the chat's app called as a tool was removed (#4024), no run of the server waits on an app child (an `app__<appId>` call of MCP or A2A has its caller outside the server, with no transcript here to continue).

No kill point is placed in a file of the frozen legacy workflow path (`server/tests/workflow-legacy-frozen.test.js`).

## In the fixture server of the harness

Call sites under `server/tests/faults/fixtures/`. The fixture is a small server with a journal, which the self-test of the harness kills and restarts (`harness.fault.test.js`).

| Kill point             | File                                             | The process dies                                                                      |
| ---------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `fixture-before-write` | `server/tests/faults/fixtures/journalServer.mjs` | after the job wrote "write started" to its journal and before the counter was written |
| `fixture-after-write`  | `server/tests/faults/fixtures/journalServer.mjs` | after the counter was written and before the job wrote "write done" to its journal    |
