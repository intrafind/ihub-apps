---
description: "The words iHub uses for its building blocks, in English and German, and the words it does not use."
audience: admin
type: reference
---

# Glossary

iHub uses one word for one thing: the same word in the UI, in this documentation and in the release notes. This page lists those words in English and German, and the words iHub does not use.

Use it when you name apps, write descriptions and announcements for your users, or change UI texts under **Admin → Localization**. Text that follows it reads like the product around it.

The page lists only what you can find in the product today. A feature that is added later brings its words with it.

## Terms

| English                     | German                                | What it is                                                                                                                                                                                                   | Where you find it                                                                                                                                                  |
| --------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| chat                        | Chat                                  | One conversation between a person and an app: the messages, the answers and the files that belong to them.                                                                                                   | Every app opens a chat: `/apps`. All stored chats: **Admin → Chat History**, `/admin/chat-history`                                                                 |
| run                         | Lauf                                  | One piece of work iHub carries out from start to end: one answer in a chat, a scheduled task carried out once, a workflow carried out once.                                                                  | **Admin → Runs**, `/admin/runs` (also the **Runs** link of a task under **Admin → Scheduled Tasks**). **Recorded runs** under **Admin → Chat History**, `/admin/chat-history` |
| app                         | App                                   | A fixed use case: instructions for the model, input fields, and the models, tools and knowledge it may use. People work with an app by chatting with it.                                                     | The **Apps** page, `/apps`. **Admin → Apps**, `/admin/apps`                                                                                                        |
| workflow                    | Workflow                              | A sequence of steps that an admin defines once and that iHub then follows step by step. A preview feature, off until an admin switches it on.                                                                | The **Workflows** page, `/workflows`. **Admin → Workflows**, `/admin/workflows`                                                                                    |
| step | Schritt | One part of a workflow, for example **Find documents** or **Agent step**. The personal editor and **Admin → Workflows** use the same names. | The editor of a workflow and **Steps** on the page of a run, `/workflows` |
| item | Element | One member of the list a **For each** step goes through, for example one document. | **Steps** on the page of a workflow run, `/workflows` |
| Waiting for an answer | Wartet auf Antwort | A run or a step that asked a person a question and goes on once it is answered. | The badge of a run, `/workflows/runs`. **Admin → Runs**, `/admin/runs` |
| Partly done | Teilweise erledigt | A workflow run that finished, but whose result leaves out items: they failed, or there were more than the workflow's limit. | The badge of a run, `/workflows/runs` |
| scheduled task              | Geplante Aufgabe                      | A saved prompt that runs by itself at the times its owner set, as its owner, with one app. Every run leaves a chat with the result.                                                                          | The **Scheduled** page, `/scheduled`. **Admin → Scheduled Tasks**, `/admin/scheduled-tasks`                                                                      |
| Scheduled | Geplant | The page that lists a person's scheduled tasks. Not used for the planned mode of an agent, which is **Mit Plan** in German. | The **Scheduled** entry of the sidebar, `/scheduled` |
| Notes | Notizen | What a scheduled task keeps between runs so the next run knows what was already reported. Not called memory in the UI. | The **Notes** card of a task, `/scheduled/{id}` |
| Plan | Plan | The steps an agent with a plan writes for a task and what "done" means. The answer shows it in one card. | The **Plan** card of an answer of an agent that works **With a plan**, `/agents` |
| History of the plan | Verlauf des Plans | The changes the agent made to its plan while it worked: for each, the steps it added, changed or took out, and why. | The **Plan** card of an answer, `/agents` |
| follow-up                   | Wiedervorlage                         | A chat that comes back to itself once, at a later time, without the person: iHub answers in the same chat then. A preview feature, off until an admin switches it on.                                        | A chip above the message field in a chat, `/apps`. The **Scheduled** section of the **Notifications** page, `/notifications`. **Admin → Features → Follow-ups in a chat**, `/admin/features` |
| Sent while iHub was working | Gesendet, während iHub gearbeitet hat | A message a person sent into the answer iHub was writing for them, shown inside that answer once iHub read it. Part of messages while iHub is working, a preview feature, off until an admin switches it on. | Inside an answer in a chat, `/apps`. **Admin → Features → Messages while iHub is working**, `/admin/features`                                                      |
| Stop answer                 | Antwort stoppen                       | The button that stops the answer iHub is writing. Enter never stops an answer.                                                                                                                               | The chat input while an answer is written, `/apps`                                                                                                                 |
| Send after this answer      | Nach dieser Antwort senden            | Sends a message as the next message once the answer that is written is done, instead of into it.                                                                                                             | **More ways to send** next to **Send** in a chat while an answer is written, `/apps`                                                                               |
| Needs attention             | Aktion erforderlich                   | A run that ended because the person has to decide something: today, the server stopped while an action that may change something was running, and nothing was repeated.                                      | A card under the answer in a chat, `/apps`, and on a run of a scheduled task, `/scheduled`                                                                             |
| Leave as is                 | So belassen                           | The choice on a **Needs attention** card that repeats nothing. It comes first.                                                                                                                               | The **Needs attention** card under an answer in a chat, `/apps`, and on a run of a scheduled task, `/scheduled`                                                     |
| Run again                   | Erneut ausführen                      | The choice on a **Needs attention** card that runs the action once more, after a confirmation, in a new answer of the same chat.                                                                             | The **Needs attention** card under an answer in a chat, `/apps`, and on a run of a scheduled task, `/scheduled`                                                     |
| Notifications | Benachrichtigungen | The bell in the sidebar and its page: what waits for the person, what runs, what is scheduled, and what happened while they were away. | The bell in the sidebar, `/notifications`. **Admin → Features → Notifications**, `/admin/features` |
| Waiting for you | Wartet auf Sie | The section of **Notifications** with the runs that wait for the person: an approval, a question, a run that **Needs attention**. The number on the bell counts these and the questions under **Waiting for your group**. | **Notifications**, `/notifications` |
| Waiting for your group | Wartet auf Ihre Gruppe | The section of **Notifications** with the questions a workflow asks a group the person is in. One answer from any member continues the run. | **Notifications**, `/notifications` |
| Running | Läuft | The section of **Notifications** with the person's runs that are running now. A running run can be stopped there. | **Notifications**, `/notifications` |
| sub-agent | Sub-Agent | Does part of a task for a chat on its own, with read-only tools, and reports back to the chat. It works in a hidden chat that is not listed. A preview feature, off until an admin switches it on. | **Admin → Features → Sub-agents**, `/admin/features`. **Delegation to sub-agents** in an app's settings, **Admin → Apps**, `/admin/apps` |
| delegation | Delegation | A chat handing parts of a task to sub-agents. An app, an agent and a workflow each set how much: **Off**, **Normal** or **Extensive**. A model can lower the level for its chats. | **Delegation to sub-agents** in an app's settings, **Admin → Apps**, `/admin/apps`. **Sub-agents** in a model, **Admin → Models**, `/admin/models` |
| Normal (delegation) | Normal | The delegation level with up to 3 sub-agents per answer, each with half of the tokens a sub-agent may use. | **Delegation to sub-agents** in an app's settings, `/admin/apps` |
| Extensive (delegation) | Umfangreich | The delegation level with as many sub-agents per answer as the limits allow, 10 when no limit is set, each with all the tokens a sub-agent may use. | **Delegation to sub-agents** in an app's settings, `/admin/apps` |
| Report (sub-agent) | Bericht | What a sub-agent hands back to the chat: **Findings**, **Evidence**, **Open questions** and **Not done**. It is kept as a file of the chat. | **Report** in the row of a sub-agent, above an answer |
| sample texts | Beispieltexte | Made-up texts with the passages a guardrail should find marked, used to measure a guardrail before it warns or blocks. | **Admin → Platform → Guardrails → Evaluation**, `/admin/guardrails/evaluation` |
| precision | Genauigkeit | How often a find of a guardrail is right: right finds divided by all finds. | The result of an evaluation, `/admin/guardrails/evaluation` |
| recall | Trefferquote | How much of what is there a guardrail finds: right finds divided by everything it should have found. | The result of an evaluation, `/admin/guardrails/evaluation` |
| redact | Schwärzen | To black out personal data in a copy of a document, or replace it with labels such as NAME_1, before the copy is shared. A preview feature, off until an admin switches it on. | The app **Redact a document**, `/apps/redact-document`. **Admin → Features → Redaction**, `/admin/features` |
| agent | Agent | Works on a goal its owner gave it, in chats that start from that goal, its instructions and its memory. It belongs to the person who created it and nobody else sees it. A preview feature, off until an admin switches it on. | **Agents** in the sidebar, `/agents`. **Admin → Features → Agents**, `/admin/features` |
| provided agent | Bereitgestellter Agent | An agent an administrator provides to groups. Everyone in them finds it in their list of agents and runs it as themselves, with their own chats and memory. Only an administrator changes it. | **Provided for you** on `/agents`. **Admin → Agents**, `/admin/agents` |
| runs as its own identity | Läuft als eigene Identität | A provided agent whose scheduled tasks act as the agent itself, with groups and usage limits an administrator gives it, and never with a person's rights. Only the people named under **Who reads its chats** read those chats. | **Runs as** in **Admin → Agents**, `/admin/agents` |
| Runs as you | Läuft als Sie | Whose rights and connections an agent uses: those of the person who created it. It can do what that person can do, and no more. | An agent's card and page, `/agents`. The line above a chat with an agent |
| Work until done | Bis zum Ergebnis arbeiten | A message to an agent sent as a goal: the agent keeps working, and a check after each answer decides whether the goal is met. **Done when** (Erledigt, wenn) says how to tell. A preview feature, off until an admin switches it on. | Above the message box in a chat with an agent, and under **Give the agent a task**, `/agents`. **Admin → Features → Work Until Done**, `/admin/features` |
| memory | Gedächtnis | The text every chat of an agent starts from. The agent adds to it as it works; its owner can change it. A scheduled task keeps **Notes** instead, which are not called memory. | The **Memory** tab of an agent, `/agents/{id}` |
| Done | Erledigt | How a chat with an agent ended: the agent did what was asked. | The **Chats** tab of an agent, `/agents/{id}` |
| Nothing to do | Nichts zu tun | How a chat with an agent ended: the agent found nothing new to do. | The **Chats** tab of an agent, `/agents/{id}` |
| Blocked | Blockiert | How a chat with an agent ended: the agent could not go on without something it lacks, such as access. A chat that waits for an answer or a decision shows **Needs attention** instead. | The **Chats** tab of an agent, `/agents/{id}` |
| access | Zugriff | What a member of Governance opens, with a reason, to read the chats of one person. It ends by itself. | **Read chats of a person** in **Admin → Governance**, `/admin/governance` |

Which of app, workflow and scheduled task fits a use case is the subject of [App, workflow or scheduled task: when to use which](concepts.md#app-workflow-or-scheduled-task-when-to-use-which). The pages behind the terms: [Apps](apps.md), [Workflows](workflows.md), [Scheduled Tasks](scheduled-tasks.md), [Chat Persistence](chat-persistence.md).

Two things to know about the words:

- German keeps **Chat**, **App** and **Workflow** as they are. **Lauf** has the plural **Läufe**.
- A message that waits for the running answer is never called *Queued* (German: *Wartet*) on its own: its label says what will happen to it, *Will be read at the next step* or *Will be sent as the next message*.

## Words iHub does not use

These words are in use for the things above, or for something close to them: in other products, in iHub's own code and interfaces, or in earlier texts. Each one also means something else to some readers, which is why the UI does not use them. Where the last column says so, the admin and user documentation does not use them either.

| Word              | Language           | Use instead                                                                           | Checked in       |
| ----------------- | ------------------ | ------------------------------------------------------------------------------------- | ---------------- |
| thread            | English and German | chat (German: Chat)                                                                   | UI text          |
| steer             | English and German | what the person does: send a message, stop the answer                                 | UI text          |
| helper            | English and German | the name of what does the work: the app, the workflow, the scheduled task             | UI text          |
| Helfer            | German             | der Name dessen, was die Arbeit erledigt: die App, der Workflow, die geplante Aufgabe | UI text          |
| sub-task          | English            | step (of a workflow), or run                                                          | UI text and docs |
| Teilaufgabe       | German             | Schritt (eines Workflows) oder Lauf                                                   | UI text          |
| job               | English and German | run (German: Lauf)                                                                    | UI text          |
| lease             | English and German | what happened, in plain words: another server process took over the run               | UI text          |
| worker            | English and German | server process (German: Serverprozess)                                                | UI text          |
| automation        | English            | workflow, or scheduled task                                                           | UI text          |
| Automatisierung   | German             | Workflow oder geplante Aufgabe                                                        | UI text          |
| workflow instance | English            | run (of a workflow)                                                                   | UI text and docs |
| Workflow-Instanz  | German             | Lauf (eines Workflows)                                                                | UI text          |
| Geplanter Agent   | German             | Geplante Aufgabe                                                                      | UI text and docs |
| execution | English | run | UI text about workflows and runs |
| Ausführung | German | Lauf | UI text about workflows and runs |
| node | English | step | UI text about workflows and runs |
| Knoten | German | Schritt | UI text about workflows and runs |

Why these words:

- **thread.** Mail and messaging tools use it for a chain of replies inside something larger. iHub has one level: the chat.
- **steer.** A word of the run interface for developers. A person does not steer; they send a message or stop the answer, and the UI says that.
- **helper, Helfer, sub-task, Teilaufgabe.** Names for work that is part of other work, which leave open what does it. Name the app, the workflow or the scheduled task; a part of a workflow is a step.
- **job, lease, worker.** Words from the inside of the server. What a person sees is a run. When one server process takes a run over from another, the text says exactly that. A few admin texts written before this list still say *worker*, for example on the System Resources page; they are on the record of older texts described below.
- **automation, Automatisierung.** As the name of a building block it can mean a workflow, a scheduled task or a connected system. Name the one you mean. The category **Automation** on the Integrations page keeps its name: it sorts connected systems and is not a building block of iHub.
- **workflow instance, Workflow-Instanz.** A workflow that is carried out once is a run.
- **Geplanter Agent.** In German, *geplant* is the word for *scheduled*, as in *Geplante Aufgabe*, so the phrase is read as "an agent on a schedule". Work that starts by itself at a set time is a *Geplante Aufgabe*.
- **execution, Ausführung, node, Knoten.** Words of the earlier workflow pages. One carrying out of a workflow is a *run* (*Lauf*), and what it consists of is a *step* (*Schritt*). Elsewhere the words keep their meaning, for example *Node.js*.

A word matches as a whole word, in any case and in its plural: "Jobs" and "job-id" count, "release" does not count as "lease".

Several of these words keep their ordinary meaning on the pages for developers and operators: a *worker thread*, a browser's *service worker*, the *workers* of a cluster, an *OCR job*. That is why only words with a single meaning are checked in the documentation.

## How the list is kept

The table above is a copy of `shared/retired-words.json`. A test, `tests/unit/client/retired-words.test.jsx`, reads every text in `shared/i18n/en.json` and `shared/i18n/de.json`, the names and descriptions of the features under **Admin → Features**, and the documentation, and fails when one of the words appears. It also fails when the table and the file differ, and when a row under [Terms](#terms) names a word the UI does not show or a page that does not exist.

Texts that are older than the list are recorded in `tests/unit/client/retired-words-baseline.json`. That record can only get shorter: a new text is reworded, not added to it. The test pins the number of recorded places, so the number goes down with every reworded text and a freed place is not filled again. A text in which a word has another meaning, such as "Job title", is exempted by its key in the list (`allowKeys`).

Your own texts under **Admin → Localization** are not checked.
