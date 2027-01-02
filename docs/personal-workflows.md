---
description: "Build a workflow of your own from steps, share it with colleagues and run it."
audience: user
type: how-to
---

# Personal workflows

A **personal workflow** is a list of steps you write once and run whenever you need it, such as
"find the documents, summarise each one, write a report". It belongs to you. You can keep it to
yourself or share it with colleagues.

Personal workflows are a preview. You see them only when your administrator has switched them on
and your group may use them.

![The list of agents and workflows with a workflow under Yours](assets/screenshots/personal-workflows/my-workflows.png)

## Find your workflows

Open **Agents & workflows** in the sidebar (**Workflows** when agents are switched off). The
workflows you built are under **Yours**, the ones others shared with you under **Shared with you**.

Select a card to run the workflow. The pencil opens its steps. Each card says how many steps the workflow has, and who it is shared with or who shared it with
you.

## Build a workflow in a conversation

A new workflow opens with a conversation beside the step list. Tell the assistant what the
workflow should do, and it builds the steps for you.

1. Select **New → New workflow** on the page, or **+ → Workflow** in the sidebar.
2. Under **What should the workflow do?**, write what you need, for example "Find all documents
   about our supplier contracts, summarise each one and write me a report of the risks".
   Press Enter to send.
3. Check the steps in the list. Steps the assistant added or changed are marked.
4. Ask for changes in your own words, for example "Also list the contract end dates". You can
   also change the steps by hand between messages. The assistant keeps your changes.
5. Select **Create workflow**. Nothing is saved before that.

If an answer changed more than you wanted, select **Undo last change** to put the steps back as
they were before it. Undo takes back only the last answer, and only until you change a step by
hand.

If the assistant needs to know more, it asks you a question instead of changing the steps.

The assistant can build these things for you:

| Say, for example | What you get |
| --- | --- |
| "Ask me for the customer's name first" | An input in **Start** |
| "Let me approve the letter before you go on" | An **Ask a person** step |
| "If the risk is high, warn me, else write a note" | A **Branch** with steps for both ways |
| "Read the end date of each contract" | An **Extract data** step |
| "Check that the text names its sources" | A **Check** step |
| "Look it up on the web" | An **Agent step** with web search |
| "Create a ticket with the summary" | An **Action** of a connected system |
| "Use our house style skill" | An **Agent step** with that skill |

It offers only the web search, connected systems and skills that are set up and that you may use.

Two lines below an answer tell you what to look at:

- **Left out** names what you asked for and did not get, with the reason.
- **Still to fill in by you** names steps that cannot run yet, for example an action without a
  project. Open the step and fill in what it needs.

The assistant cannot make a workflow start by itself. Save the workflow, then use
**When it runs** on the same page.

### Let the assistant fix a failed test

When a test stops with an error, select **Fix it in the conversation** below the error. The
assistant gets the name of the step and the error, and changes the step or tells you what to do.
Then test again.

To build the steps yourself, select **Start with an empty list**.

### Change a workflow in a conversation

A saved workflow opens with the conversation too. It asks **What should change?**

1. Open the workflow with **Edit**.
2. Write what should be different, for example "Also list the contract end dates" or "Remove the
   summary". The assistant adds, changes or removes steps and leaves the others as they are.
3. Check the marked steps, then select **Save Changes**. Until then, **Undo last change** takes the last
   answer back.

**Close the conversation** gives the list the full width. **Build or change it in a conversation**
opens a new one.

## Keep the plan of an agent

When an agent that works with a plan has finished, select **Save as workflow** on the plan card in
its answer. The plan becomes one of your workflows and opens here. See
[Keep a plan as a workflow](agents.md#keep-a-plan-as-a-workflow).

## Build a workflow by hand

1. Select **New → New workflow** on the page, or **+ → Workflow** in the sidebar, then **Start with an
   empty list**.
2. Give the workflow a name and, if you like, a description.
3. Open **Start** and add the inputs the workflow asks for when it starts, such as a list of
   topics.
4. Select **Add step** and pick what the step does. The steps run from top to bottom. The plus
   between two steps adds one there.
5. In each step, write in your own words what it should do.
6. Select **Create workflow**.

You build a workflow from four kinds of steps:

| Step | What it does |
| --- | --- |
| **Find documents** | Searches for documents with the words you give it: in iFinder, or in a [project](#work-through-a-project). |
| **For each** | Runs the steps inside it once for each item the step above found, for example once for each document. |
| **Agent step** | The assistant does what you write, for example "Summarise this contract in three bullets". |
| **Write a report** | The assistant writes a report from everything above it. The report is the result of the run. |

You never connect steps yourself. Each step sees the results of the steps above it, and under
its text it says what it uses. A **For each** step goes through the nearest list above
it: the documents found, or a Start input that is a list. The steps inside it see one entry at
a time, not the whole list. The steps below it see what it collected. If you move or remove a
step, the steps below it follow.

Where documents can be searched depends on your installation. Without iFinder, **Find documents**
searches in a project, and the workflow asks for the project at the start. Without iFinder and
projects, the step is not offered, and the assistant tells you that it cannot search.

A **Branch** decides which steps run, for example after an approval. Its steps stand indented under
it, marked **Yes** or **No**. Select **Add a step for No** to say what happens after a rejection. A
step below the Branch may say that it runs whichever way the Branch goes. Select **Run only for
Yes** when it must not run after a rejection. The steps below an approval use the text as it was approved.

A step that was connected by hand, for example in the full step editor, keeps its connections.

### Work through a project

A workflow can go through the documents of one of your projects:

1. In **Start**, add an input of the type **Project**.
2. In **Find documents**, choose the project under **Where should it look?**
3. Leave **What should it look for?** empty to go through every document of the project, or write
   search words to find only some of them.

When the workflow starts, you pick one of the projects you may use. Started from a chat in a
project, it takes the chat's project. The run checks that you may use the project before it
starts.

To search the same project in every run, choose it by its name under **Where should it look?**
instead. You need no input in **Start** then. Whoever runs the workflow needs access to the project.

![Find documents looks in the project picked at the start](assets/screenshots/personal-workflows/find-in-project.png)

With the conversation closed, you can also write what should happen next under
**Describe the next step**, for example
"Summarise each document in three bullets", and select **Add these steps**. The assistant adds the
steps for you, marked **Added from your description**. Check them before you save: nothing is saved
until you select **Create workflow** or **Save**. Something no step can do, such as sending an
email, is left out, and a note under the box says so.

### Let the assistant use tools

If your administrator allows it, an **Agent step** can search the web or use a connected
system. Open the step, select **Choose tools** and tick what it may use. The list
shows only what is allowed for personal workflows and what you may use yourself. Without
anything allowed, there is no list.

For other kinds of steps, open **Add step → More kinds of steps**. These show all their
settings. See [Building a workflow from steps](workflows.md#building-a-workflow-from-steps).

When you save, iHub checks the workflow. A problem shows under the step it belongs to. Your
administrator decides what personal workflows may use, for example which connected systems.

## Test a workflow

Select **Test** at the top of the editor to try the workflow before you save it. A panel opens.
Fill in what the workflow asks for and select **Start test**.

Each step shows what it read (**Input**) and what it returned (**Output**), so you see where an
answer went wrong. Change the step and select **Test again**.

A test is a real run with your own rights. Before an **Action** step changes something in a
connected system, the test asks you. An assistant step with tools of connected systems does not
ask; the panel names such steps before you start.

## Run a workflow

Select the card, fill in what the workflow asks for and select **Start**. The run
opens and shows each step as it works. You find it again under **Workflow runs**.

A workflow runs with your own rights. A step that needs something you may not use stops the
start and says what is missing.

### Run it from a chat

In a chat with an app that offers workflows, type **@** in the message field. The list shows your
own workflows and those shared with you under **My workflows** and **Shared with you**. Pick one
and write the rest of your message: it fills the workflow's first text field, or its first list,
one entry a line. Files you attach go to its first file field. The workflow runs as you, and its
result is the answer in the chat.

A file the workflow writes (a **Write result** step) comes with the answer. Open it next to the
chat, download it or copy it to a project. It stays with the chat, so later questions and
workflows in the chat can read it. When you delete the chat, the file goes with it.

![The file a workflow wrote, in the answer](assets/screenshots/personal-workflows/result-file.png)

The first **Agent step** also reads the chat above your message: the questions and
answers, the sources the answers found and the files the chat created. A workflow of one step,
"Summarise this conversation", sums up the chat it is started in.

![Typing @ in a chat lists your own workflows](assets/screenshots/personal-workflows/chat-mention.png)

## Let a workflow run by itself

Your workflow can run by itself, on a schedule or when another system calls it. Open the
workflow and go to **When it runs**, below the steps.

- **Add a schedule**: pick how often, the time and the time zone, then select **Save Changes**.
- **Add a webhook**: select **Save Changes**, then **Create secret**. Copy the secret: it is
  shown only once. Give the address and the secret to the system that calls the workflow.

The workflow then runs as you, with your rights, and its runs show under **Workflow runs**. Only
you, as the owner, see **When it runs**. If you may not let workflows run by themselves, the
section says so; ask your administrator.

A schedule runs at most as often as your administrator allows. If a trigger stops working, for
example because you lost a right the workflow needs, **When it runs** says that it is paused and
why. It starts again by itself once the reason is gone.

If someone you shared the workflow with changes its steps, its triggers pause, because they would
run those steps as you. Check the steps, then save the workflow or **When it runs** to let it run
again.

## Share a workflow

1. Open the card's menu and select **Share**.
2. Type a name and pick a person or a group.
3. Choose **Can use** or **Can edit**, then select **Save**.

- **Can use**: they can run the workflow, look at its steps and make a copy of it.
- **Can edit**: they can also change its steps.

If you lose the right to share workflows, the people you shared with can still see the
workflow but no longer run it. The card says it is paused.

## Copy or delete a workflow

- **Make a copy** puts a copy into your own workflows. You can change the copy.
- **Delete** removes the workflow and its saved versions. People it was shared with lose it too.
  Runs that already happened stay.

### When the owner leaves

When an admin deletes the account of a person, the workflows they kept to themselves are deleted.
A workflow they shared stays for 30 days:

- It does not run any more. Its card says **No owner** and names the day it is deleted.
- Select **Make a copy** to keep it. The copy belongs to you and runs as usual.

An admin can also give the workflow to a new owner with the API:
`PUT /api/user-workflows/{id}/owner`.
