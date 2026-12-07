# Breaking Changes — Unreleased

## The Agent Factory Is Removed

The Agent Factory, a preview feature, is gone: its admin pages, its API and its switch. Nothing
replaces it in this release. Workflows keep running, also those with memory, inbox or planner
steps such as the shipped law consultation workflows.

- **Admin pages:** everything under **Admin → Agents** (profiles, memory, inboxes, runs, and
  **Pending Approvals & Questions**) shows the not-found page. The sidebar entry is gone.
- **No list of pending workflow approvals:** **Pending Approvals & Questions** also listed the
  open steps of workflow runs: **Ask a Person** steps, tool approvals routed to approver groups,
  and the steps of runs a trigger started. No page lists them across runs any more. They are
  answered on the run's page (**Workflows → Executions**) or in its chat; an admin reads the
  whole list through `GET /api/interactions/pending`.
- **API:** `/api/agents/{runs,profiles}` (start, list, read, stream, artifacts, cancel and resume
  of agent runs) and `/api/admin/agents/{profiles,inboxes,memory/shaper-prompt}` (profiles, their
  memory, inboxes) answer `404` with an `application/problem+json` body and the code
  `NOT_FOUND`, as every API path no route serves now does (it used to be an HTML page).
- **Switch:** **Agent Factory** is no longer in **Admin → Features**; the upgrade removes its
  value from `features.json` (migration V275).
- **Shipped profiles:** `claude-style-agent` and `claude-style-agent-phased` are no longer
  installed on a new installation.
- **Runs not finished at the upgrade** (running, waiting to start, or paused at an approval or a
  question) are cancelled when the server starts, with the reason `AGENT_FACTORY_REMOVED`, and are
  not resumed. Their open approvals and questions are withdrawn. Finished runs stay as they are.
  **Restart** on such a run's page, also on one that had failed, answers `409 CONFLICT`. Workflow
  runs that only wrote artifacts are no Agent Factory runs and are resumed as before.
- **Stored files stay on disk** and are neither moved nor deleted: agent profiles
  (`contents/agents/profiles/`), memory files (`contents/agents/memory/*.md`), inboxes
  (`contents/data/agent-inboxes/`), artifacts (`contents/data/agent-artifacts/`) and the agent runs
  in the `workflow-state` namespace (`contents/data/workflow-state/`).
- **App tools in workflows:** a prompt step with a list of `apps` offered them as tools only inside
  an Agent Factory run, so no workflow run offers them any more.

**Before upgrading:** Let running Agent Factory runs finish, or accept that they are cancelled.
Copy what you still need from the runs' artifacts and the memory files; afterwards no page shows
them. A workflow that reads a profile's memory file (the iFinder corpus map of
`stellungnahmen-review-ifinder`) keeps reading it; edit that file on disk from now on. The help
text of that workflow's **agentProfileId** start field still names the removed endpoint
`POST /api/admin/agents/profiles/<id>/memory/from-tool`; ignore it. See
[Agent Factory (Removed)](../../agents.md).

## Unattended Runs Never Use Admin Rights

A scheduled task now runs with the rights of its owner's groups and never with admin rights,
also when the owner is an admin. Admin rights are for a person who is there; nobody is there
while a scheduled run works. Runs started by a person (chats, the OpenAI-compatible API, MCP
and A2A requests) keep the rights they had.

What a scheduled run of an admin no longer gets:

- **Workflows** that no group of the owner grants. An admin may start every workflow; the run
  may start only the workflows the owner's groups list. The shipped `admins` group lists no
  workflows, so on a default installation a scheduled task of an admin is offered no workflow:
  the task form no longer lists them. A task saved earlier whose **Tools** setting names such a
  workflow pauses with `TOOL_NOT_AVAILABLE` ("The app does not offer these tools to a scheduled
  run: …").
- **Projects** the owner may read only as an admin (the compliance access to every project).
  The run reaches the projects the owner owns or is a member of.
- Anything else that checks the admin flag rather than a group permission. Apps, models and
  integrations come from the groups and are unchanged; a scheduled task still needs the
  **Scheduled tasks** permission of a group.

Every tool call of a scheduled run, a chat and an app turn of the OpenAI-compatible API is now
also checked against what the run may use when it is made: a call to an integration whose
installation was disabled or removed since the run started is refused. A grant
withdrawn from a group applies from the next run on, not to one that is already running. The
refusal is written to the audit log (**Admin → Audit Log**, resource `tool`, with the run's id; source
**Scheduled task** for a scheduled run, **API** for the OpenAI-compatible API, **Web** for a
chat).

**Before upgrading:** Check the scheduled tasks of admins (**Admin → Scheduled Tasks**, or
`GET /api/admin/scheduled-tasks`) for tasks that use workflows or projects. Grant the workflows
to a group of the owner (for example `workflows` in the `admins` group in **Admin → Groups**),
or add the owner to the projects. For one release, the internal switch
`"runs": { "chatOnRunService": false }` in `platform.json` (server restart) brings the old
behaviour back; it is removed in the next release.
