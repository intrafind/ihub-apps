# Scheduled task tools selection: client implementation notes

Status: implemented (client side), December 2026. Server side: commit `feat(scheduled-tasks): own web search and integration selection per task`.

## What changed for users

- The task form shows one row per integration (web search first), not one checkbox per tool action. Each row has a switch; its actions sit behind an "N actions" disclosure.
- A task always saves an explicit selection: `enabledTools` (tool ids) and `websearchEnabled`. The old "Use the app's defaults" checkbox is gone.
- A new task starts from the user's own defaults for the app ("Use as default for new chats"), else the app's. "Reset to my defaults" / "Reset to app defaults" re-applies them, with Undo.
- "Schedule this…" copies the chat's tools and web search switch. The form opens with a "Copied from your chat" banner and the tools collapsed to chips.
- The chat confirmation card shows a "Web search" row and every integration as a chip; a change card shows "Adds", "Removes", "Web search" and "Unchanged".
- The task page shows a summary line and chips instead of raw tool ids.
- The off state of the shared `Switch` has a 1px inset ring for 3:1 contrast.

## Where the code is

| File | Role |
| --- | --- |
| `client/src/features/tasks/utils/taskTools.js` | Pure state helpers: normalise the server answer, start selection (`initialToolSelection`), row on/off, action on/off, what is saved (`selectionToTask`), summary counts. No React. |
| `client/src/features/tasks/components/TaskToolsSection.jsx` | The form section: rows, switches, action disclosure, filter, reset/undo, collapsed chip mode, legacy note. |
| `client/src/features/tasks/components/TaskToolChips.jsx` | Shared chips, the summary line text (`toolSummaryText`), the Connect link and the amber "not connected" panels. |
| `client/src/features/tasks/components/TaskToolsSummary.jsx` | The tools cell of the task page; loads the app's tool options itself. |
| `client/src/features/tasks/pages/TaskEditorPage.jsx` | Loads the options per app and decides where the selection starts (`toolSourceRef`). |
| `client/src/features/tasks/components/ScheduledTaskProposalCard.jsx` | `ProposalToolRows`: the tool rows of the chat cards. |
| `client/src/features/tasks/components/ScheduleThisAction.jsx` | Passes `websearchEnabled` into the draft (from `AppChat` → `ChatMessageList` → `ChatMessage`). |

Server contract: `GET /api/scheduled-tasks/_apps/:appId/tools` returns `items`, `integrations`, `alwaysIncluded`, `webSearch`, `defaults`, `appDefaults`. See `server/services/scheduler/tasks/taskTools.js`.

## Rules the client follows

1. **Where the selection starts** (`initialToolSelection`):
   - saved task with arrays → its own values;
   - saved task with `null` (legacy) → `appDefaults` for the `null` part, plus the legacy note;
   - draft from a chat → the server-resolved `selected` items; no list in the chat → `appDefaults`;
   - new task, or another app picked in the form → `defaults`.
2. **Row on** = at least one of its tools is in `enabledTools`.
3. **Actions**: unticking the last action switches the row off. Switching a row on restores the subset it had when it was switched off in this form; with none, all actions. Ticking an action of an off row switches the row on with that action only.
4. **Saving** always sends `enabledTools` (only ids the app still offers) and `websearchEnabled` (when `webSearch.available`). If the options could not be loaded, the form sends neither, so the server keeps what the task has.
5. Actions an integration gains later are not added: they show unticked ("2 of 3 actions").
6. Announcements (reset, filter count) go through `useAnnounce()`; no new `role="status"` regions (the live-region ratchet test enforces this).
7. **Always-included tools** (`alwaysIncluded`) have no switch. A new task, a task from the app's defaults and Reset start with the ones the server puts in `defaults` / `appDefaults`: every unbound one, and a bound one (`iassistant__ask`) only when those defaults switch it on. A task from a chat (`selected`) and a saved task keep their own list, omissions included; `selectionToTask` adds none. They are never counted as integrations.
8. **Older tasks and web search**: with no saved `websearchEnabled`, a list that names one of `webSearch.toolIds` starts with web search on (as the run does). Those ids never show as "no longer offered" and are dropped on save.
9. **A task is not saved without its tool options when it needs them**: Create, and Save for a task moved to another app, are disabled while they load; after a failure the form shows the error with Retry. Editing a saved task in its own app without options sends neither field, so the task keeps its tools.
10. **Task page**: `TaskToolsSummary` only shows options loaded for the task's current app, and reloads them when the browser tab becomes visible again (after "Connect" in another tab).
11. **Change cards**: `toolChanges.changed` lists integrations that stay on but gain or lose actions; the card shows them under "Changes" with the action names, so an added writing action is visible before Save.

## Tests

- `tests/unit/client/task-editor-chat-tools.test.jsx`: form start values, "Schedule this…", legacy, app change, save bodies.
- `tests/unit/client/task-tools-section.test.jsx`: rows, accessibility names, actions rules, reset/undo, filter, collapsed mode, helper functions.
- `tests/unit/client/task-tools-summary.test.jsx`: task page.
- `tests/unit/client/scheduled-task-proposal-card.test.jsx`: chat cards.
- `tests/unit/client/scheduled-task-tools-i18n.test.jsx`: every `scheduledTasks.tools.*` string exists in English and German.

Run: `npx jest --config tests/config/jest.config.js tests/unit/client/task- tests/unit/client/scheduled`

## Open points

- The task page and the form cannot name a tool the app no longer offers (the endpoint only returns offered tools), so they show its id.
- The design's "Off by default" text in the meta line is not shown: the server sends no per-row default flag.
- The "Remove … and resume" action on a paused task page (design artboard 4) is not built.
