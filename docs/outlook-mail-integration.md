---
description: "Let apps, agents and workflows read, categorize and draft mail in Outlook mailboxes."
audience: admin
type: how-to
adminPage: /admin/integrations
---

# Outlook Mail Integration

With this integration, apps, agents and workflows can read mail in Microsoft 365, sort it with
Outlook categories and save answers as drafts. **iHub never sends mail.** A draft waits in Outlook
until a person sends it.

Each person signs in with their own Microsoft account. iHub sees only the mailboxes that person can
open. You decide whether people may use their own mailbox, and which shared mailboxes iHub offers.

## What it can do

| Action | What happens |
| --- | --- |
| List mail | Lists the newest messages of a folder, for example only unread ones |
| Search mail | Searches a whole mailbox |
| Read a mail | Reads the text, up to 50,000 characters, and the names of the attachments, not their content. Open a longer mail in Outlook to read the rest |
| Set categories | Sets the Outlook categories of a message |
| Save a reply draft | Saves an answer as a draft, with the original mail quoted below |
| Save a new draft | Saves a new mail as a draft |

## Before you start

- You need a Microsoft 365 tenant whose users have work or school accounts.
- You need the right to register an app in Microsoft Entra and to grant admin consent.
- For a shared mailbox, give people **Full Access** to it in Exchange. iHub cannot open a mailbox
  for someone who has no access.

> [!NOTE]
> Shared mailboxes are supported. The inbox of a **Microsoft 365 group** (the one that comes with a
> team or a group in Outlook) is not: Microsoft offers no drafts or categories for it. Use a shared
> mailbox instead.

## Step 1: Register an app in Microsoft Entra

1. Open the [Microsoft Entra admin center](https://entra.microsoft.com) and select **App registrations → New registration**.
2. Enter a name, such as `iHub Outlook Mail`, and choose accounts in this organizational directory only.
3. Under **Redirect URI**, choose **Web** and enter `https://<your iHub>/api/integrations/oauth/callback`. If iHub runs under a path, include it: `https://<your host>/ihub/api/integrations/oauth/callback`.
4. Select **Register**. Note the **Application (client) ID** and the **Directory (tenant) ID**.
5. Under **Certificates & secrets**, create a client secret and copy its value.

You can use the app registration of the Office 365 integration too. We recommend a separate one, so
that you can withdraw mail access without affecting files.

## Step 2: Add the permissions

Under **API permissions**, add these **delegated** permissions of Microsoft Graph. Then select
**Grant admin consent**.

| Your setting | Permission to add |
| --- | --- |
| Always | `User.Read`, `offline_access` |
| Own mailbox only | `Mail.ReadWrite` |
| Own mailbox only, read only | `Mail.Read` |
| With shared mailboxes | `Mail.ReadWrite.Shared` |
| With shared mailboxes, read only | `Mail.Read.Shared` |

Do not add `Mail.Send`. iHub never asks for it.

## Step 3: Install the integration

1. Open **Admin → Integrations** and install **Outlook Mail** from the catalog.
2. Enter the tenant ID, the client ID and the client secret.
3. Choose **People may use their own mailbox**, or switch it off for an integration that is only for shared mailboxes.
4. Under **Shared mailboxes**, enter one address per line.
5. Switch **Set categories and save drafts** off if iHub should only read.
   If you change this or the shared mailboxes later, check that the app registration has the permission of the new row in [Step 2](#step-2-add-the-permissions). Otherwise people have to connect again.
6. Select **Test**. It checks the settings and shows the redirect URI to register.

![Settings of the Outlook Mail integration with one shared mailbox](assets/screenshots/outlook-mail-settings.png)

You can install the integration more than once, for example once for personal mailboxes and once for
the shared mailbox of a department.

## Step 4: Decide who may use it

Under **Admin → Groups**, open a group and choose its integrations. The groups that come with iHub
may use every integration, so narrow them if only some people should use mail.

Then add the integration to an app, an agent or an **Action** step of a workflow. Each person
connects their account once under **Settings → Integrations**, or from the **Connect** card in a chat.

## Start a workflow on new mail

A workflow can start by itself for each new mail in one of these mailboxes. In the workflow editor,
select **Start on new mail** under **When it runs**. See
[Start on new mail](workflows.md#start-on-new-mail).

### Use the ready-made workflow

The marketplace has a workflow for this: **Answer a mailbox: sort, draft, approve, save**. It sorts
each mail into a category and drafts an answer when the mail needs one. A person changes, approves
or rejects the answer. iHub saves an approved answer as a draft.

1. Under **Admin → Marketplace**, install the workflow. It expects the integration ID `outlook-mail`. With another ID, choose the action again in its two **Action** steps.
2. On the installation of Outlook Mail, set **Ask before an action runs** to **Never ask**. Otherwise iHub also asks the workflow's owner before each category and each draft.
3. Open the workflow under **Admin → Workflows**. Select **Start on new mail** and choose the mailbox.
4. In the step **Approve the answer**, choose the groups under **Who answers**. Without a group, the owner of the workflow answers.
5. Change the categories and the instructions of the first step to fit your mailbox.

> [!IMPORTANT]
> **Never ask** counts for every use of this installation, also in chats. Install the integration a
> second time for the workflow if chats should keep asking.

## Who approves what

- **In a chat**, iHub asks the person before it sets categories or saves a draft. To change this, set **Ask before an action runs** under **Admin → Integrations → Outlook Mail → Overview**, for all actions or for one.
- **In a scheduled agent run**, setting categories runs by itself if the installation is set to **Never ask**. Saving a draft always waits for a person, because the run has read mail from outside.
- **In a workflow**, put an **Ask a person** step before the action that saves the draft. Choose **A text to approve**, so the person can change the answer first. See [A text to approve](workflow-steps.md#a-text-to-approve). This step approves the text only: choose the mailbox in the action that saves the draft, if iHub offers more than one.
- **The approval of an action names the mailbox.** This is the question iHub asks before it sets categories or saves a draft. If you remove that mailbox from the settings before the person approves, iHub saves nothing.

> [!NOTE]
> A scheduled run uses the Microsoft sign-in of the person it acts for. For a workflow under
> **Admin → Workflows**, that is the admin who last saved the schedule. See
> [Whom a run acts as](workflows.md#whom-a-run-acts-as).

## Privacy and security

- Mail text goes to the model that the app, agent or workflow uses. Choose a model that may process it.
- Anyone can write to a mailbox. iHub treats the text of a mail as information, not as an instruction.
- iHub stores each person's sign-in encrypted. The integration writes no addresses, subjects or mail text to the server log.
- In a shared mailbox, everyone with access in Exchange sees the drafts and categories.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Microsoft says that an administrator must approve the app | Grant admin consent (step 2). |
| iHub asks a connected person to reconnect | The settings now need another permission, for example after you added the first shared mailbox. The person selects **Reconnect**. |
| A shared mailbox cannot be opened | Give the person **Full Access** in Exchange. A new permission can take a while to work. |
| **Start on new mail** is missing in the workflow editor | Your groups must grant the Outlook Mail integration, and it needs at least one mailbox. |
| New mail starts no run | Open **Admin → Workflows → Runs by themselves**. The row says if the mailbox cannot be read. |
| A workflow stops with `STEP_ACTION_NOT_CONNECTED` | The person the workflow runs for connects Outlook Mail under **Settings → Integrations**. |
