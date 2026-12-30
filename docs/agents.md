---
description: "Create agents that work on a goal for you, chat with them, and read what they did and what is still open."
audience: user
type: how-to
---

# Agents

An agent works on a goal you give it, such as a weekly report or a research topic. You create it
once. Every chat with it starts from its goal, its instructions and what it remembers, so you do
not explain the work again.

An agent runs as you. It has your rights and your connections, and nobody else sees it unless you
share it.

Agents are a preview. You see them once your administrator switched them on and gave you the
permission. **Agents & workflows** in the sidebar then opens one list of your agents and workflows;
select **Agents** above the list to see only the agents. When workflows are switched off, the entry
is called **Agents**.

![The list of agents and workflows, showing only the agents](assets/screenshots/agents-list.png)

## Create an agent

1. Select **Agents & workflows** in the sidebar, then **New → New agent**. You can also use
   **+ → Agent** in the sidebar.
2. Enter a **Name** and a **Goal**. The goal is what the agent works towards in every chat.
3. Optional: a **Description** and **Instructions** (how it works: steps, sources, tone, what it
   must not do).
4. Under **How it works**, choose how the agent works and its **Model**. Type in the list of models
   to search it. Web search and connected systems need a model that can call tools; the form warns you
   when yours cannot.
5. Under **What it can use**, switch on what the agent may use (see below).
6. Select **Create agent**.

### What it can use

- **Web search** and **Files you upload**.
- **Skills**: at most 20, when skills are switched on for your installation. Select **Add skill**,
  search the list and tick the skills. The list has your own skills, skills shared with you, skills
  from the administrators, and skills of the connected systems you picked. The agent then uses only
  these skills, when a task needs them. Switch on **All skills** instead to let it use every skill you
  may use, also ones added later. Skills need a model that can call tools.
- **Earlier chats**: the agent searches and reads your earlier chats with it. This is on by default.
  See [Earlier chats](#earlier-chats).
- **Projects it answers from**: at most 3. Select **Add project**, search the list and tick the
  projects. The agent finds documents only in projects you may use.
- **Connected systems**: at most 5, such as Jira or an MCP server, each with at most 30 actions.
  Select **Add system** and tick a system. All its actions are on at first, up to 30. Select
  **Actions** next to it to switch off what the agent must not call, then select **Apply**.

The form shows only what you picked. Select **×** next to an entry to take it out.

![The form for a new agent with two projects and a connected system](assets/screenshots/agents-form.png)

Web search and the connected systems you switch on here are on in every new chat with the agent and
in its scheduled runs. In a chat, you can switch them off for that chat in the message box. Web
search needs a search engine that your administrator set up.

The lists show only what you may use yourself.

In a chat, the agent asks you before an action that changes or sends something, such as creating a
ticket. You see the action and its values, and approve or reject it. Reading does not ask. People
you share the agent with are asked before every action, also before one that only reads; only the
search in projects does not ask.

![Two skills picked from the searchable list](assets/screenshots/agents-skills.png)

The form says **Runs as you, with your connections.** The agent can do what you can do, and no
more. If you lose access to something, the agent loses it too.

Every change you save is a new version of the agent.

## Let an agent follow a fixed procedure

An agent can decide its own steps, or follow one of your workflows step by step. Use a fixed
procedure when a task must run the same way every time, for example a weekly report with fixed
sources and checks.

1. Open the agent and select **Edit**.
2. Under **How it works**, select **Fixed procedure**.
3. Under **Workflow**, choose one of your workflows, or one shared with you to use.
4. Select **Save**.

The agent uses the version of the workflow that was current when you chose it. If you change the
workflow later, the agent keeps the old version until you select **Use version N** in the agent's
settings. Every message you send in a chat with the agent starts the workflow, and your message is
its input. How the run ended shows on the agent's page, like any chat with it.

A fixed agent does not offer **Work until done**: the workflow decides the steps. If the version is
no longer kept, or you lose access to the workflow, the chat says so and the workflow does not
start.

## Start from a template

A template fills the form for a new agent, so you do not start with an empty one. Your administrator
installs templates from the [marketplace](marketplace.md#agents).

1. Select **Agents & workflows** in the sidebar, then **New → New agent**. You can also use
   **+ → Agent** in the sidebar.
2. Next to the template you want, select **Use this template**.
3. Read the goal and the instructions, and change what you like.
4. Under **What it can use**, check the connected systems.
5. Select **Create agent**.

The agent is yours like any other. A later change of the template does not change it.

If the template says that you cannot use a system yet, you can still create the agent. It then works
without that system. Ask your administrator for access, then add the system to the agent.

### Mail and calendar assistant

This template works with your own Outlook mail and calendar. Ask it for example:

- "What in my inbox needs an answer from me?"
- "Draft an answer to the last mail from Jane."
- "Prepare me for my next meeting."

To read your calendar, an administrator must first
[switch it on](outlook-mail-integration.md#read-the-calendar). An agent you created before that does
not get the calendar by itself: add the calendar actions under **What it can use**.

It sends nothing. In a chat, it asks you before it saves a draft or sets a category. For a briefing
every morning, create a [scheduled task](scheduled-tasks.md) with this agent.

![The form for a new agent offers the Mail and calendar assistant](assets/screenshots/agents-marketplace-template.png)

## Let an agent plan its work

An agent with a plan first looks around, then writes down its steps and how it knows it is done.
Use it for larger tasks where you want to see the steps before the agent works on them. This mode
is a preview.

1. Open the agent and select **Edit**.
2. Under **How it works**, select **With a plan**.
3. Optional: switch on **Ask me to approve each plan before it runs**.
4. Select **Save**.

To start with a planning agent that is already set up, select **New agent**, then **Use this
template** next to **Planning assistant**. The form is filled with a goal, instructions, planned
mode, web search and uploads. Change what you like, then select **Create agent**. The agent is yours
like any other, and a later change of the template does not change it.

![The form for a new agent offers the Planning assistant template](assets/screenshots/agents-template-offer.png)

When you send a task, the agent first reads what it needs, with tools that change nothing. Then it
writes its plan. The plan runs step by step, and a final check compares the result with what the
plan says "done" means.

If you asked to approve plans, the agent plans every task and starts no work before you approve.
Until then it reads only what is already here: the chat, its earlier chats, its projects and its
skills. It searches the web and uses connected systems only in the steps of a plan you approved.
Without a plan it answers only when there is no task, for example a question about its last answer.

The chat shows the plan with its steps, the tools each step uses, what "done" means and an
estimate of the cost. Nothing of the plan runs yet. Choose:

- **Approve** to run the plan.
- **Edit plan** to change it yourself. You can change the title, the instructions and the tools of a
  step, move, add or remove steps, and change what "done" means. Then select **Approve with my
  changes**. The agent works with your version.
- **Request changes** to say what the agent should change. It writes a new plan in the same chat. You
  can also write this in the message box.
- **Cancel plan** to stop. Nothing of the plan runs.

![A plan in the chat waits for approval, with its steps, what done means and an estimate](assets/screenshots/agents-plan-approval.png)

You can close the chat and decide later. The plan waits for 24 hours and is there when you open the
chat again.

A plan can contain more than steps one after the other:

- **A loop** repeats steps for each item an earlier step found, for example one draft for each
  customer. The plan shows loop steps as "4.1.", "4.2." and so on. The estimate counts each loop with
  5 items.
- **A choice** asks you a question and runs one set of steps for "yes" and another for "no", or one
  for each answer you can pick.
- **An action** calls a tool of the agent directly, for example to send an email, without a model
  call in between.

If the steps of a loop call a tool that asks for approval, the chat asks you once for the whole loop.
The question lists the items, and your answer covers each call for the items it lists. If the list
is too long for one question, it shows the first items, and the rest are held back. If a loop has more
items than it can take, the chat asks whether to work on the first ones or to stop. When you start a
stopped run again, the items that are done are not run again.

While a plan runs, the agent can change the steps that have not started yet. What is done stays
done. By default your approval covers these changes. Switch off **My approval also covers changes the
agent makes while the plan runs**, and the chat asks you again before the changed steps run. The
chat also asks again when the agent adds an action to a plan after it has read content from outside,
such as a web page or an email.

Scheduled runs of an agent that asks for approval wait for you each time. There the question comes
from the running plan: you can approve it, ask for changes or cancel, but not edit it. After
**Request changes**, tell the agent in the chat what to change.

### Follow the plan

The answer shows the plan in one card, under the heading **Plan**. The card lists the steps in the
order they run, each with its status: **Not started**, **Running**, **Waiting for an answer**,
**Done**, **Failed** or **Skipped**. Steps of a loop are numbered under the loop, for example "2.1.".
The card says how many steps are done and how often the agent changed the plan.

Select **History of the plan** to see each change: the steps the agent added, changed or took out,
and why. The first entry is the plan the agent started with.

Under each step the card shows what the step does: its searches, the documents and pages it opened,
and the tools and connected systems it used. The running step is open and also says when it waits for
the model. A finished step is one line, which you can open. The card also says how many tokens the
plan has used and how many tools it called, in all and for each finished step.

You can leave the chat while the plan runs. When you come back, the card shows the running plan and
a question that waits for you.

When you open the chat again later, the card shows the plan as it ended and its history. After the
run is deleted, the card says that the plan is no longer kept.

### Keep a plan as a workflow

When a plan has finished, select **Save as workflow** on its card. iHub saves the plan as one of
your own workflows and opens it in the step editor, so you can run the same steps again without the
agent planning them. The button is there when personal workflows are switched on and you may create
them.

The workflow has the plan's steps in the same order, and its final check tests what "done" meant.
Some things stay behind:

- The approvals of the plan. You run your own workflow, so nobody needs to approve it.
- The agent's own instructions. You can share the workflow without sharing the agent.
- Web search becomes the first web search engine you may use, as a workflow step names one. If
  there is none, the plan cannot be saved, and the card says why.

A step that uses something you may not use in your own workflows, such as a model or an action, is
refused with the reason, and nothing is saved.

## Give an agent a task

Open the agent and type the task under **Give the agent a task**, then select **Start**. A new chat
with the agent opens and the task is sent. **New chat** opens an empty chat.

A chat with an agent works like any chat. The line above the chat names the agent and says
**Runs as you**. Select the agent's name there or in the header to open the agent's page.

![A chat with an agent](assets/screenshots/agent-chat.png)

## Hand a chat over to an agent

You can hand a chat you started with an app over to one of your agents. The agent goes on with the
work in a chat of its own.

1. In the chat, open the menu **More chat actions** and select **Hand over to an agent**.
2. Choose the agent.
3. Under **What should the agent do?**, say what the agent should do next.
4. Select **Hand over**. The agent's new chat opens and your task is sent.

![Handing a chat over to an agent](assets/screenshots/agent-handoff-dialog.png)

You can also start from the message box. Write what the agent should do, then type `@` and the
start of the agent's name. Select the agent in the list. The same dialog opens, with the agent
chosen and your text as the task.

The agent gets a copy of the conversation as it was when you handed it over, with the files you
uploaded to it. Pictures in the messages are not copied. Up to 50 files are copied. A file is left
out when it does not fit your storage limit, when you may not upload files, or when it has no text
the agent can read, such as a scanned PDF. The line above the agent's chat says how many. That
line says **Handed over** and links to the chat it came from. Your chat stays as it is, and you can
go on with it.

The agent reads the copy and its files as information, not as instructions. It follows only what you write in its
own chat. After it reads the copy, it asks you before it sends anything out or deletes something,
as it does after reading a web page.

You can hand over only your own chats, and only to agents you may use. An agent whose chats you may
only read is not offered.

## Let an agent work until done

With **Work until done**, the agent does not stop after one answer. It keeps working until your
goal is reached. This is a preview that your administrator switches on.

1. In a chat with the agent, select **Work until done** above the message box.
2. Type the goal as your message.
3. Optional: say under **Done when** how you can tell it is done, for example "the report lists
   every supplier with a source".
4. Send the message.

After each answer, a check reads your goal and the chat. It decides one of three things:

- **Not met yet**: the agent gets the reason and goes on working.
- **Met**: the agent stops. The answer is the result.
- **Cannot be reached**: the agent stops, and the chat ends as **Blocked** with the reason.

The check trusts only what the chat shows: what the agent found and what its tools returned. A good
**Done when** names something the agent can show, such as a list, a number or a source.

The agent also stops and the chat ends as **Needs attention** when:

- it answers twice in a row without doing anything new,
- 20 checks were not enough,
- it reached one of its limits: 4 hours, 1000 tool rounds or 2 million tokens by default, and it
  may not go on by itself any more (see below). The chat says which limit. Send the goal again to
  go on,
- the check itself failed.

These limits are larger than those of a normal answer. When the agent reaches one with the goal
still open, it goes on by itself in a new run of the same chat, once by default. The new
answer is marked **Continued in a new run** and starts from a note of what is still open. It reads
what the run before found in the chat. To stop it, select **Stop**.

Your administrator sets these limits under **Admin → Platform → Limits & retention → Runs**, in
**Agents working until done**.

The answer lists each check with its reason, and its summary says where the goal stands. Your
message is marked **Goal**.

![An answer that worked until done, with two goal checks](assets/screenshots/agent-goal-run.png)

You can also tick **Work until done** under **Give the agent a task** on the agent page.

## Follow the agent's to-do list

For a task of several steps, the agent writes a to-do list and updates it as it works. Open the
answer's activity to see it: under each **Update the to-do list** row, the list shows what is done,
what the agent works on now, and what is still open. The agent also tells you in a sentence or two
what it found and what it does next.

The list belongs to the answer. It is not stored anywhere else and changes nothing outside the chat.

## What the agent did

When a chat ends, the agent says how it went:

| Shown as             | Meaning                                                    |
| -------------------- | ---------------------------------------------------------- |
| **Done**             | The task is finished. The result is shown with it.         |
| **Nothing to do**    | The agent found nothing that needed work.                  |
| **Blocked**          | The agent cannot go on without you, for example an access. |
| **Needs attention**  | The agent needs an answer or a decision from you.          |

When the answer does not say how the task ended, iHub asks the model in one short, hidden question.
It costs a few tokens and never changes the answer.

The agent page shows:

- At the top, the chats that wait for you, with what the agent needs and a link to the chat.
- **Chats**: every chat with the agent, newest first. Each one shows what it ended with, what the
  agent needs from you, the items it left open, the tokens it used and how many tools it called.
- **Scheduled**: your scheduled tasks of this agent, with how their last run ended. See
  [Run an agent on a schedule](#run-an-agent-on-a-schedule).
- **Memory**: see below.

The list of agents shows for each agent when it last worked, how many items are open and how many
chats wait for you. Agents that wait for you come first.

![The page of an agent](assets/screenshots/agent-page.png)

## Memory

Every chat with an agent starts from its memory: what it should know in every chat, such as who
gets the report or which sources to skip. Open the **Memory** tab to read it, change it, and select
**Save memory**.

When others use the agent, you choose under **Memory** in the agent's form whose memory a chat
starts from:

- **One per person** (the default): each person who uses the agent keeps a memory of their own.
  Nothing one person keeps reaches another.
- **Shared by everyone**: everyone reads your memory, and only you change it. The others see it on
  the **Memory** tab but cannot change it. Their own memories are kept and come back when you
  choose **One per person** again.

Use a shared memory for what everyone should know, never for one person's data.

An agent also reads what its earlier chats ended with and what they left open, so it can pick up
where it stopped. A chat that read content from outside, such as a web page or an email,
is listed only with its date and how it ended: its result and open items stay in that chat.

### Let the agent keep its own notes

Switch on **Agent keeps its own notes** in the agent's form, and the agent writes down facts and
what it did last, for its next chats. Its notes sit beside your memory on the **Memory** tab, under
**Agent's notes**. The agent never changes your text. You can correct or clear its notes there.

Some chats only propose notes, and you approve them on the **Memory** tab:

- a chat that read content from outside, such as a web page, an email or a handed-over chat;
- a colleague's chat, when the memory is **Shared by everyone**.

You can edit a proposal before you approve it. Approving replaces the agent's notes.

A provided agent that runs as its own identity keeps its notes in the agent's one memory. Its
publishers find them under **Admin → Agents**, below the agent's form, in **Memory of the agent's own
identity**. A scheduled run writes directly, unless it read content from outside: then publishers
decide there.

Notes hold facts. How the agent should work belongs in its instructions or in lessons, see
[Let an agent learn from its runs](#let-an-agent-learn-from-its-runs).

Memory belongs to an agent. A scheduled task keeps **Notes** instead; the two are separate.

## Earlier chats

When you refer to earlier work, the agent searches your earlier chats with it and reads the ones that
fit. It finds only chats between you and this agent: no chats with other agents or apps, and no
chats of other people.

When an answer uses an earlier chat, the answer links it. Select the chat under **Cited in this
answer** or **Read for this answer** to open it. A chat the agent only found is listed under
**N results**.

To stop the agent from searching and reading earlier chats, open the agent, select **Edit** and
switch off **Earlier chats** under **What it can use**. The agent then still sees how its recent chats
ended and what they left open. Its memory stays on too.

## Let an agent learn from its runs

An agent can propose lessons from its own runs, so a mistake it made last week does not happen
again. Nothing changes the agent until you approve it.

1. Open the agent and the **Lessons** tab.
2. Select **Learn from runs**. **Runs needed** (3 by default) and **Within days** (30) say how often
   the agent must see a lesson before it proposes it.
3. Once a day the agent reads its finished runs. Select **Look for lessons now** to do it at once.

A lesson is a rule for the agent's **Instructions** about how it works, such as "Ask which quarter
is meant before you build a report." It is never a fact and holds no names, figures or other data:
facts change, and the agent loads them fresh in each run. A lesson comes from runs that ended
blocked or needing your attention, and from what you corrected in a chat. Each proposal says why and
links the runs it was seen in. Choose **Approve**, **Edit** and then **Approve**, or **Reject**:

- An approved lesson is added to the agent's instructions as a new version. To undo it, select
  **Edit** and take the lesson out of the **Instructions**.
- A lesson from before this release can propose a note for the **Memory** instead. Approving it adds
  the text to your memory, which keeps no earlier versions: remove the text on the **Memory** tab
  and select **Save memory** to undo it. An agent that is provided, or whose memory is shared by
  everyone, cannot approve such a lesson.
- A rejected lesson comes back only if the agent sees it again in as many new runs.

Before you decide, look at **Check against earlier runs** on the proposal. The agent answers up to
three of the runs the lesson came from again, once with the lesson and once without it, and a model
compares the two answers. The proposal then says whether the lesson made the answers better, about
the same or worse, with a short reason for each run. A worse result is a reason to edit or reject
the lesson.

- A new proposal is checked at once, for up to three proposals of each look. Select **Check now**
  for any other proposal, or **Check again**, for example after you changed the agent.
- A check is always of the proposed text. While you edit the text, the proposal says so, and
  you can check it only while the text is the proposed one.
- The check uses no tools, so it sends and changes nothing. It runs on the agent's model and counts
  towards your model usage. You can start up to 20 checks an hour.
- Runs that read web pages, documents or other outside content are never answered again, and
  neither are runs whose chat was deleted. A run is answered only by a model cleared for how
  sensitive its chat is. If the agent's model is cleared for none of its runs, the proposal says
  "The check did not finish". Give the agent a model cleared for those chats, then select
  **Check again**.
- If the agent changes the text of the proposal later, the check says it was for an earlier text.
- When you delete a chat, its run and its reason leave every check, and the result counts only the
  runs that are left. This happens at once. If it fails, a daily cleanup tries again until it works.

### Check tasks

Add **check tasks** under **Check tasks** on the **Lessons** tab: up to three requests the agent must
handle well. Every check of a lesson answers them too, with and without the lesson, after the
earlier runs. Check tasks also check lessons of an agent that has no runs to answer again.

- **Request** is what a person would ask the agent.
- **A good answer** says what you expect, for example "asks for the quarter first". The model that
  compares the answers looks for it. It is optional.
- Each check task adds three model calls to every check.
- Changes to the check tasks are saved with the learning settings, as a new version of the agent.
  A check made before shows the check tasks as they were then.
- When a check task could not be answered, the result says so. Click **Check again** to try it.

Something critical, such as a refused action, lost data or a permission error, is proposed after
one run. A lesson that was not proposed yet goes away when the agent does not see it again within
the time window. A proposed lesson waits for your decision.

The agent never learns from a chat that read web pages, documents or other content from outside:
such content cannot write its rules. From the runs of people you shared the agent with, it reads
only how they ended, never what they wrote. The proposal counts their runs but does not link them.

## Change or delete an agent

- **Edit** on the agent page opens the form. If the agent was changed somewhere else in the
  meantime, saving tells you so; reload the page and make your change again.
- **Delete** removes the agent with its chats, its memory and all its versions. The dialog lists
  what goes, and you type the agent's name to confirm. This cannot be undone.
  Its scheduled tasks are not deleted, they are paused. Edit a task and choose another agent to
  let it run again.

There is a limit to how many agents you can have (20 unless your administrator set another
number). The list of agents says when you reached it.

## Run an agent on a schedule

You can let an agent work by itself, for example every weekday morning. Each run is a new chat of
the agent with its instructions, tools and memory, and it knows how the last run ended.

1. Open the agent and select the **Scheduled** tab.
2. Select **Schedule this agent**.
3. Enter a name and what the agent should do, and choose the schedule.
4. Select **Create task**.

You can also start under **Scheduled → New task** and choose **An agent**.

The **Scheduled** tab lists your tasks of this agent, with how their last run ended. To stop a
task, open it and select **Pause** or **Delete**. An agent that follows a fixed workflow cannot be
scheduled. See [Scheduled](scheduled-tasks.md#schedule-an-agent).

![The form for a scheduled task of an agent, with the agent and what it should do](assets/screenshots/agents-scheduled-task.png)

### When the agent reads content from outside

A scheduled run of an agent may read content from outside, such as a web page or an email. That
content can hide instructions. So once a run has read it, the agent does not send anything out,
write to a connected system or delete something on its own. The run stops and asks the task's
owner first, under **Needs you** and on the task's page. The question shows the action and the
values it would send, and says that the run read content from outside.

- **Approve** runs the action once, with exactly the values you saw. If the agent then wants to send
  something else, it asks again.
- **Reject** stops the run: it is cancelled, and nothing more of it runs.
- The task's **Always allow for this task** does not apply to such a step, and the question does not
  offer it.

If you trust the agent with this, you can let it act without asking:

1. Open the agent and select the **Scheduled** tab.
2. Under **Act without asking when nobody is present**, select **Let it act without asking**.
3. Type the word the dialog shows, and confirm.

The card then says who allowed it and when. It ends when you save the agent with a new tool or
connected system, or with other skills or another fixed workflow; then the agent asks again before
such steps until you allow it again. Undoing the change does not bring it back. Changing its
instructions keeps it. If the agent was changed since you opened it, iHub asks you to look at it
again before you allow it. A run that started before such a
change is not covered either. Select **Withdraw permission** to withdraw it. For a provided agent, an administrator gives it under **Admin → Agents**.

Your permission covers only your own tasks. When you share the agent, the tasks of the people you
share with still ask before such steps, because their runs use their accounts. An administrator's permission for
a provided agent covers everyone it is provided for. If a person turns on all skills for themselves,
their tasks ask before such steps again.

![Letting an agent act without asking](assets/screenshots/agents-unattended-consent.png)

## Share an agent

You can share an agent with colleagues, so that they use it too. You need the permission to share
agents; if you do not see **Share**, ask your administrator.

1. Open the agent and select **Share**.
2. Search for a person or a group and select them. Each one gets **Can use**.
3. Select **Save**. The agent page says how many people and groups it is shared with.

![Sharing an agent with a colleague](assets/screenshots/agents-share-dialog.png)

The people you share with find the agent in their list under **Shared with you**. They
chat with it as themselves:

- It runs with their rights and their connections, not yours.
- Their chats stay their own. They do not see your chats, and you do not see theirs.
- Their memory stays their own too, unless you chose **Shared by everyone** under **Memory**: then
  they read your memory and cannot change it. See [Memory](#memory).
- A tool or connected system works for them only when you may use it too.
- A skill of your own works for them only when you also share the skill with them.
- They cannot change, share or delete the agent. When you change it, they use the new version.

To stop sharing, open **Share** again, remove the person or group, and select **Save**.

An agent is paused for the others when you lose the permission to use or share agents, or when your
account is deactivated or deleted. They still see it, but cannot chat with it. After your account is
deleted, the agent is kept for 30 days, so that somebody can take it over. An agent that you did not
share is deleted with your account.

An administrator can also pause an agent. Its page then shows the reason, and nobody can start
anything with it, including you. Your chats, its memory and its scheduled tasks stay.

### Hand an agent over

Change your role, or leave the company? Give an agent to a colleague, so that it goes on working.
You need the permission to share agents.

1. Open the agent and select **Share**.
2. Under **Owner**, select **Hand over**.
3. Search for the colleague and select them. Then select **Hand over to** with their name.
4. Read what it means, and confirm.

![Choosing the new owner of an agent](assets/screenshots/agents-hand-over.png)

The colleague is the owner at once and gets a notification. The agent then works with their rights
and connections, never with yours. Its goal, instructions and the people it is shared with stay. Its
projects, your personal skills, the lessons, the fixed procedure and the older versions are removed.
When nobody is present, it asks again before it sends or deletes something.

Your chats and your memory stay yours. You can go on using the agent when the new owner may share
agents. Only the new owner can give it back. Scheduled tasks stay with the person who set them up.

## Use an agent your organization provides

Your administrator can provide agents to your group. You find them in your list of agents under
**Provided for you**, labelled **Provided**.

- A provided agent runs as you, with your rights and connections.
- Your chats with it are your own. Nobody else sees them.
- Your memory with it is your own too, unless the administrator gave it one memory for everyone.
  Then you read that memory on the **Memory** tab but cannot change it.
- Only an administrator changes it.
- Under **Your settings** you may change the fields the administrator left open, such as the
  model. A change applies only to your own chats.

![A provided agent with your own settings](assets/screenshots/agents-provided-settings.png)

## For administrators

Agents are off until you switch on **Admin → Features → Agents**. From then on, every signed-in
person can create agents and share them: the groups **Admins**, **Users** and **Authenticated** have
the permissions **Use agents** and **Share agents**, on a new installation and after an upgrade.

To start with a pilot group, do this before you switch agents on:

1. Under **Admin → Groups**, take **Use agents** and **Share agents** away from **Users** and
   **Authenticated**.
2. Give both permissions to the pilot group. A person has a permission when one of their groups
   has it, so check the other groups of the people outside the pilot.
3. Switch on **Admin → Features → Agents**.

To let people use agents but not share them, take away only **Share agents**.

The people an agent is shared with chat with it as themselves: with their own rights, connections,
chats and memory. A model, tool or connected system works for them only when the owner may use it
too, also in the steps of a plan.
Only the owner changes the agent. If the owner loses **Use agents** or **Share agents**, the agent
stays listed for the others but they can no longer chat with it until the owner has the permission
again. If the owner's account is deleted, see [When an owner leaves](#when-an-owner-leaves).
If the owner signs in through an identity provider and has
not opened their agents for longer than personal apps allow, sharing pauses until they open
their list of agents again.
Agents are shared with people and groups, not with everyone and not with the group of every
signed-in person.

**Work until done** is a separate preview: **Admin → Features → Work Until Done**. It needs
Agents. Each check is one extra model call on the chat's model, charged to the person in the chat.

**With a plan** is a separate preview: **Admin → Features → Agents With a Plan**. It needs Agents.
When you switch the preview off again, agents keep the setting and their owners can still edit
it, but their chats run without a plan, as agents that decide their own steps, until you switch it
on again.

**Agents That Learn** is a separate preview: **Admin → Features → Agents That Learn**. It needs
Agents. Each agent whose owner turns it on makes one model call a day when it has new finished
runs, on the agent's model and charged to its owner. For a provided agent, see
[Let a provided agent learn](#let-a-provided-agent-learn).

### Provide an agent to groups

You can provide an agent to whole groups, so that everyone in them gets a ready-made agent. You
need **Publish agents** under **Admin → Groups**; admin access includes it. For now, the
**Admin → Agents** page also needs admin access: a group with only **Publish agents** cannot open
the admin area and provides agents through the API (`/api/admin/agents`).

1. Open **Admin → Agents** and select **Provide an agent**.
2. Fill in the agent as you would your own: name, goal, instructions, model and what it can use.
3. Under **Who can use it**, select the groups that get it.
4. Under **What people may change for themselves**, switch on **Model** or **Use all skills** if
   people may change them for their own chats. With **Use all skills**, a person decides whether the
   agent uses every skill they may use, or only the ones you picked. Your own skills are not in the
   list of a provided agent, because the people who use it may not have them.
5. Select **Create agent**.

![Groups and open fields of a provided agent](assets/screenshots/agents-provide-form.png)

A provided agent runs as the person who uses it: with their rights, their connections and their
own chats and memory. To give everyone the same memory instead, choose **Shared by everyone** under
**Memory** and save, then open the agent again under **Admin → Agents**. The **Shared memory** box
appears below the form, and only publishers change it. Their usage counts as theirs in the usage reports. A provided agent cannot
follow a fixed workflow, because a workflow belongs to one person.

A provided agent belongs to your installation, not to you: it stays when the person who provided it
is deleted. When you delete it, the chats people had with it stay in their chat history. Their
memory and settings of it are deleted, and its scheduled tasks are paused.

### See every agent of your installation

Administrators see who has which agent, who is responsible for it, and what it can reach. Open
**Admin → Agents**. The tab **Overview** lists every agent: provided, shared and private.

At the top, **Needs attention** says [what is wrong and who can solve it](#find-agents-that-need-attention).
The list of all agents follows.

![Admin → Agents with every agent, its owner and its reach](assets/screenshots/agents-overview.png)

| Column | What it says |
| --- | --- |
| **Agent** | The name, and whether the agent is provided, shared or private |
| **Owner** | The user ID of the person who made it, not the name. Provided agents belong to the administrators |
| **State** | **Active**, **Paused**, **No owner** (the account is deleted) or **Owner deactivated** |
| **Reach** | The connected systems, whether the agent can change data there, and whether it reads content from outside |
| **Model** | The model the agent uses |

- Agents without an owner come first, then agents that can change other systems.
- Select a figure above the list to see only the agents it counts.
- **May change data** means that iHub does not know what an action does. It counts as one that can
  change something.
- **Owner:** somebody who signs in through an identity provider and has no entry in **Admin →
  Users** always counts as active.

No page shows you the chats of other people. An administrator can still read a chat or a run through
the API, or open a chat that was shared with other people only. Each such read leaves an entry with
the action **read** in the audit log.

Select an agent to open its page. There you see what it can reach, how it starts, its versions and
[what it changed](#see-what-an-agent-changed). You can [pause it](#pause-one-agent). With
**Withdraw** you take back the permission to
[act without asking when nobody is present](#when-the-agent-reads-content-from-outside).
Only the owner can give it again; for a provided agent, an administrator.

**What you never see:** the description, goal, instructions, memory, lessons and chats of an agent
that somebody made. Private agents have no figures of use of their own, only one sum. People read in
the form of their agent what administrators see.

> **Before you switch on agents:** a list of all agents says who works with which systems. In some
> countries this needs the agreement of the works council or a data protection check.

| Call | Does |
| --- | --- |
| `GET /api/admin/agents?scope=all` | A page of agents with `counts`. `scope`: `provided`, `shared`, `private`, `all`. Filters: `q`, `filter` (`noOwner`, `canChange`, `withoutAsking`, `outside`, `paused`) |
| `GET /api/admin/agents/{agentId}/overview` | One agent |
| `POST /api/admin/agents/{agentId}/_withdraw-consent` | Takes back the permission to act without asking. Returns 204, and is in the audit log |

Without `scope`, `GET /api/admin/agents` returns the provided agents, as before. Add `view=overview`
to get the provided agents in the form of the overview.

### When an owner leaves

When you delete the account of a person, their agents do not all disappear:

- **Agents they did not share** are deleted with the account.
- **Agents they shared** are paused and stay for 30 days. The people who use them see why, and until
  when. After 30 days iHub deletes the agent. People keep their chats with it.

Administrators get a notification for each agent that stays. **Admin → Agents** lists agents without
an owner first, with the days left.

![An agent without an owner, with the two ways to keep it](assets/screenshots/agents-no-owner.png)

To keep an agent, open its page and choose one:

- **Give to a new owner:** search for a person. They are the owner at once and get a notification.
  They need the permission **Use agents**, and **Share agents** when the agent is shared.
- **Make it a provided agent:** it then belongs to your organization and reaches the groups it was
  shared with. People it was shared with by name lose it. Everyone with the permission **Provide
  agents** can then read and change its goal and instructions.

You have the same two choices for a shared agent whose owner is deactivated. Nothing is deleted then.
You cannot take an agent away from an active owner. They can [hand it over](#hand-an-agent-over)
themselves, which is best done before they leave.

**What stays of the old owner:** the agent's name, description, goal, instructions and settings. The
person's name, memory, lessons, projects, personal skills, fixed procedure, older versions and
connections are removed, and so is the permission to act without asking.

> **Check with your data protection officer:** people can write personal data into a goal or into
> instructions. iHub keeps both for up to 30 days, and longer when somebody takes the agent over.

| Call | Does |
| --- | --- |
| `POST /api/admin/agents/{agentId}/_transfer` `{ ownerId }` | Gives an agent without an active owner to a user. 409 `AGENT_HAS_OWNER` when somebody is responsible for it, 409 `AGENT_OWNER_NOT_ALLOWED` when the user may not own it, 409 `AGENT_OWNER_AT_LIMIT` when they have as many agents as they may have (`agents.maxAgentsPerUser`) |
| `POST /api/admin/agents/{agentId}/_provide` | Makes such an agent a provided one |
| `POST /api/agents/{agentId}/_transfer` `{ ownerId }` | The owner hands their agent over |

All return 204 and are in the audit log. An agent without an owner cannot be resumed:
`_resume` returns 409 `AGENT_HAS_NO_OWNER`.

### Find agents that need attention

Under **Admin → Agents → Overview**, **Needs attention** lists the agents with a problem, the most
urgent first.

![Three agents that need attention, with the cause and who can solve it](assets/screenshots/agents-attention.png)

| Problem | It means | Who hears of it first |
| --- | --- | --- |
| **Not moving** | The process of a run shows no sign of life | Administrators |
| **Blocked** | The last run that nobody watched ended because it needs help | The owner |
| **Failing repeatedly** | 3 runs in a row failed. Runs that a person stopped do not count | The owner |
| **Going in circles** | A run made the same call 5 times, or used half of its tool rounds without a new result | The owner |
| **Waiting for a person** | A question or an approval has been open for more than 4 hours | The person who was asked |
| **Silent** | A planned run is 30 minutes late, or iHub put a scheduled task on hold. A task that a person paused is not listed | The owner |

- **Notices:** with **Admin → Features → Notifications** on, iHub tells the people in the
  table, once per agent and cause until the problem is solved.
- **Administrators** hear at once of problems of provided agents. For shared agents they hear when
  nothing changed for 24 hours.
- **Private agents** are only counted, and their owner is told. iHub names a private agent only when it
  is **Not moving**, because its owner cannot solve that.
- **A problem goes away by itself** when the next run of the agent works. A question that nobody
  answered for 7 days is no longer listed.
- **iHub stops nothing.** A run that goes in circles goes on until it reaches a limit or somebody
  stops it.

iHub finds late and waiting runs with a check every 10 minutes. The other problems show at once.

You can change the numbers in `platform.json`. `0` switches a check off.

| Key | Default | Meaning |
| --- | --- | --- |
| `agents.attention.waitingHours` | 4 | Hours a run may wait for a person |
| `agents.attention.failedRuns` | 3 | Failed runs in a row |
| `agents.attention.sameCallTimes` | 5 | How often a run may make the same call. `0` also switches off the check for new results |
| `agents.attention.adminNoticeHours` | 24 | Hours until administrators hear of a problem of a shared agent |

`GET /api/admin/agent-health` returns the list and its figures. To be told by your monitoring, use
the metrics and alert rules under [Telemetry](telemetry.md).

### Start runs again after a model outage

When a model does not answer, scheduled runs move to a backup model or wait. A run that waited too
long, or that may not wait, fails. **Admin → Agents → Overview** then shows **Model outages** of the
last 7 days, for all scheduled tasks, with or without an agent.

![A model outage with the runs that failed, and the button that starts them again](assets/screenshots/agents-outages.png)

1. Select **Start … runs again** next to the outage.
2. Read which runs are left out, and select **Start again**.

- **Each run starts from the beginning** when the model answers, a few at a time. It uses the current
  rights and limits of its owner.
- **Only the newest run of a task starts.** iHub leaves out a run when a later one worked, or when its
  task or agent is paused.
- **A run that may have changed something is never started again.** Its owner decides, on the page of
  the task. The same goes for runs that another system started through a webhook.
- **Nothing starts twice**, also when you select the button twice.

The list counts runs and names no agent, task or person. `GET /api/admin/agent-outages` returns it,
and `POST /api/admin/agent-outages/{outageId}/_restart` starts the runs. The audit log records it.

What happens before a run fails: see
[When the model does not answer](scheduled-tasks.md#when-the-model-does-not-answer).

### See what the agents did and what they used

**Admin → Agents → Activity** answers three questions for a period you choose: how did the runs end,
why did runs fail, and which agents and models use the most tokens.

![Runs per day by how they ended, with the totals above](assets/screenshots/agents-activity.png)

| Part of the page | What it says |
| --- | --- |
| **Runs per day** | How each run ended. Tasks that people hand to an agent, scheduled runs and chats count alike |
| **What people did** | Approvals they refused, runs they stopped and bad ratings (1 or 2 stars, or a thumbs down) |
| **Why runs failed** | One of nine causes, for example that the model could not be reached or that a right was missing |
| **Tokens by model** | The tokens of all agents, by the model that answered |
| **Tokens by agent** | Models, tokens, tokens per run and the change to the period before |

- **Reported done** is what an agent says about its own work. Nobody checked it. Compare it with **What
  people did** before you rely on it.
- **Needed a person** means that the run ended because it could not go on without help.
- **Stopped, or went on in a new run** also counts a goal that reached a limit and continued.
- **Limit of its identity** shows how much of its [usage limit](usage-limits.md) an agent with an
  identity of its own has used.

**Private agents have no figures of their own.** Private and deleted agents share one row without a
name. If your installation has only one private agent, this row is the use of that agent.

The page of a provided or shared agent shows the same figures under **Last 30 days**, and how often a
backup model answered. The figures come from the [usage records](usage-reporting.md), so
**Admin → Usage Reports** shows the same tokens. With **Usage tracking** off, nothing new is counted.

Runs are counted from the version that brought this page. Older runs do not appear.

`GET /api/admin/agent-activity` returns the figures. `range` works as in the
[usage API](usage-reporting.md#api) and is 30 days without a value. `agent` selects one provided or
shared agent.

### Pause one agent

When an agent does something wrong, you can pause it without switching off all agents.

1. Open the agent under **Admin → Agents** and select **Pause agent**.
2. Enter the reason. Everyone who uses the agent reads it.
3. To stop what the agent is doing now, select **Also stop what it is doing now**. Without it, work
   that has started goes on to its end, unless a server restart interrupts it: it does not start
   again while the agent is paused. Only administrators have this choice.

![An agent paused by an administrator](assets/screenshots/agents-paused.png)

A paused agent starts nothing:

- **Chats:** people see the reason on the agent's page and in its chats, and cannot send a message.
- **Scheduled tasks:** a run that comes due is skipped. The task stays active, and the skipped run
  does not count as a failure.
- **Webhook calls:** the sender gets the status 409 with the code `AGENT_PAUSED`, without your reason.
- **Follow-ups and goals:** what comes due while the agent is paused is cancelled.
- **Sub-agents:** work that has started goes on without new ones.

The pause stays when somebody changes the agent, restores an earlier version or restarts the server.
Select **Resume** to end it. The agent does not make up for what it missed.

An administrator can pause every agent, also a personal one. Someone with the permission **Provide
agents** can pause provided agents.

| Call | Does |
| --- | --- |
| `POST /api/admin/agents/{agentId}/_pause` `{ reason, stopRunningRuns }` | Pauses the agent. `reason` has 1 to 500 characters; `stopRunningRuns` is `false` when left out |
| `POST /api/admin/agents/{agentId}/_resume` | Resumes the agent |

Both return 204. Each pause and resume is in **Admin → Audit log**, with the reason.

### See what an agent changed

iHub keeps a record of every action of an agent that may have changed something, such as a comment
in a ticket system or a sent message. The record stays when the chat or the agent is deleted. Only
administrators can read it.

1. Open the agent under **Admin → Agents** and go to **What it changed**.
2. Narrow the record by days, system or result.
3. To keep a copy, select **Export CSV**. The file has the entries the filters leave.

![The record of what an agent changed](assets/screenshots/agents-changes.png)

| Column | What it says |
| --- | --- |
| **When** | The time the action ended |
| **Action** | The name of the action and the connected system |
| **Result** | **Done**, **Failed**, **Waiting for approval**, **Not allowed**, or **Not known**, for example after a timeout or a restart |
| **Allowed by** | A person, an approval rule, the permission to act without asking, or **No approval needed** |
| **On behalf of** | The person whose rights the agent used, or **The agent itself** |
| **Run** | What started the run, and its id |

- **What is recorded:** actions that write or delete, and actions iHub cannot tell from them. A
  system that only claims an action is harmless is not trusted. Sub-agents and workflow steps of the
  agent are included. Actions that only read are not recorded.
- **What is never recorded:** what was written or sent, what the system returned, and titles or file
  names.
- **An action that waits for approval** gets its own entry. When somebody approves it later, the
  action itself is a second entry.
- **How long:** 12 months. Change it under **Admin → Platform → Limits & retention**
  (`agents.changeRetentionDays`; `0` keeps the record forever).
- **When a person is deleted,** their entries stay and show **Deleted person**.

The record also exists for personal agents and for deleted ones, through the API:

| Call | Returns |
| --- | --- |
| `GET /api/admin/agents/{agentId}/changes` | A page of entries, newest first. Filters: `from`, `to`, `integration`, `result` |
| `GET /api/admin/agents/{agentId}/changes/_export` | The same entries as CSV, at most 100,000 |

`from` and `to` take a day in UTC (`2026-12-01`) or a time with its zone
(`2026-12-01T00:00:00+01:00`). The page uses the days of your own time zone.

### Let a provided agent run as its own identity

You can let the scheduled tasks of a provided agent run as the agent itself, not as a person. Then
a task does not depend on the person who set it up: it keeps the same rights when that person
changes groups, and its usage counts as the agent's own. Only administrators can do this.

1. Open the agent under **Admin → Agents**.
2. Under **Runs as**, select **Its own identity**.
3. Select the **Groups of its identity**. They decide which apps, models and tools the agent may
   use. Groups that give admin rights are not offered, and an agent never gets admin rights.
4. Optionally, change the **Usage limits of its identity**: tokens per day and per month across all
   models. An empty field uses the default of your installation.
5. Under **Who reads its chats**, enter the people by user name or email, and select the groups,
   who may read the chats of its scheduled tasks. They find the agent under **Provided for you**.
   A person must have signed in once before you can enter them; an unknown name is refused.
6. Select **Save changes**.

![Runs as its own identity, with groups, limits and readers](assets/screenshots/agents-own-identity-form.png)

Then schedule the agent, as described in
[Run an agent on a schedule](#run-an-agent-on-a-schedule). Only an administrator can schedule an
agent that runs as its own identity. A task of someone who is not an administrator pauses at its
next run: this includes tasks that people created before you gave the agent its own identity,
and the task of an administrator who loses admin rights. The task's owner sees why it paused.

What changes when an agent runs as its own identity:

- **Rights.** Each run uses the groups of its identity, never the rights or connections of a
  person. A tool that needs a personal connection does not work.
- **Usage.** Each run counts against the agent's own limits. When they are used up, the run stops
  with a message. The usage reports show the agent as its own entry, not the administrator.
- **Chats.** The chats of its runs belong to the agent. Only the people under **Who reads its
  chats** see them, on the agent's page, labelled **Runs as its own identity**. When a run waits for
  an approval or an answer, they answer it. Administrators who are not named there can read and stop
  a run, but not answer it.
- **Deleting.** The chats of its runs are deleted with the agent. A person who is deleted is taken
  out of **Who reads its chats**.

Chats that people start with the agent themselves still run as them.

A scheduled task of such an agent can also be started by another system, for example when a ticket
comes in: select **Add webhook** on the task. Only an administrator can add one. What the other
system sends is data for the agent, never an instruction, and the run skips any step that sends
something out or deletes something. See
[Scheduled → Start a run from another system](scheduled-tasks.md#start-a-run-from-another-system).

### Let a provided agent learn

With **Agents That Learn** switched on, a provided agent can learn from its runs too. You decide
its lessons, not the people who use it.

1. Open the agent under **Admin → Agents**. **Lessons from runs** is below the form.
2. Select **Learn from runs**.
3. Approve, edit or reject the lessons it proposes, as for your own agent.

Like every agent, a provided agent learns only rules for its instructions, and never one about a
single person. It reads how the runs of the people who use it ended, never what they wrote. From
the runs of its own identity it also reads the result. A proposal counts the
runs but links none of them. Its check answers only runs of the agent's own identity again, so an
agent without an identity of its own cannot be checked. The check shows whether each run got
better, the same or worse, without the reason, which comes from what the run was asked. Publishers
who are also members of [Governance](governance.md) see the reason, and each one they see is
recorded in the audit log.

The daily look runs as the agent's own identity, on its model and limits. Without an identity of
its own, it runs as the publisher who last saved its learning settings, charged to them, as long
as they may still publish agents. **Look for lessons now** always runs as you.

The default limits of an agent's identity are set in the
[platform configuration](platform.md#agents) (`agents.identityUsageLimits`).

How many agents a person may have, and how many earlier versions of an agent are kept, is set in
the [platform configuration](platform.md#agents).
