# Features — Unreleased

## All Limits and Retention Periods on One Page

**For:** admins · **Available:** on by default

**Admin → Platform → Limits & retention** shows in one place what one person may use and store, and
how long chats, files and runs are kept. Before, these settings were spread over Usage Reports, Chat
History, Scheduled Tasks and `platform.json`.

- Three cards, **Usage**, **Storage** and **Retention**, show the values in force. **Edit** opens one
  group at a time.
- Fields offer choices such as **Keep forever** or **No limit** instead of `0` or `-1`.
- Workflow runs and projects now have a field too.
- When a daily cleanup is off, the card says **Cleanup off** instead of a period that does not apply.
- The page names the groups that change a value for their members.
- Your values stay as they are.

**Learn more:** [Limits and Retention](../../limits-and-retention.md)

## Keep Chats Longer, or Shorter, for a Group

**For:** admins · **Available:** on by default

A group can now keep its members' chats and files for a different time than the rest of the
installation. For example, a legal team keeps chats for a year while everyone else keeps them for
90 days.

- On **Admin → Groups**, the new **Retention** section sets kept chats, chats per person, temporary
  chats and original files. Each field starts on **Default**.
- If a person is in several groups, the group that keeps longest counts.
- **Admin → Platform → Limits & retention → Retention → Longest a group may keep** caps what groups
  set.
- The cleanup uses the groups a person had at their last sign-in.

**Learn more:** [Keep chats longer for a group](../../limits-and-retention.md#keep-chats-longer-for-a-group)

## See When a Chat Is Deleted

**For:** users · **Available:** on by default

You can now see how long your chats are kept, and get a warning before one is deleted.

- **Settings → Usage → Kept for** says how long your chats, temporary chats and original files are
  kept.
- A chat that is deleted within 14 days shows **Deleted on** and the date in your chat history and
  above the message field.
- Send a message to keep the chat longer: the date then moves.

**Learn more:** [What users see](../../usage-limits.md#what-users-see)

## draw.io: Use Your Own draw.io Server

**For:** admins · **Available:** on by default

The built-in **draw.io** integration can now use a draw.io MCP server in your own network. Before,
it always used the public server `mcp.draw.io`, and a private server needed a second integration.

- Open **Admin → Integrations → draw.io** and enter your server in **Server URL**. Empty means the
  public server, so nothing changes until you enter one.
- For a server started with a token, choose **Shared service account** under **Sign-in** and paste
  the token.
- The **draw.io Diagrams** app keeps working without a change.

**Learn more:** [Self-hosted draw.io diagrams](../../drawio-self-hosted.md)

## Set Up Scheduled Tasks for Users

**For:** admins · **Available:** where scheduled tasks are switched on

Admins can now set up a scheduled task for one user or for many, such as a daily summary for a team.
Open **Admin → Scheduled Tasks → Set up for users**.

- Each user gets a copy that runs as them, with their permissions. Its results appear on their
  **Scheduled tasks** page, not yours.
- The form offers everything a user's own task has: model, tools and integrations (starting from the
  app's defaults), where integrations search, attached files, notes and how long runs are kept.
- Everything is checked for each user. You cannot give a user an app or a tool their groups do not
  allow.
- **Change** updates every copy at once. You can also add or remove users later.
- Users see who set it up. They can run, pause or delete their copy, but not change it.
- The audit log records who created and changed each task.

**Learn more:** [Scheduled tasks → Tasks set up for users](../../scheduled-tasks.md#tasks-set-up-for-users)

## Use an Answer in Another App

**For:** users · **Available:** on by default

You can now hand a chat answer to another app and continue your work there. Under the answer, choose
**Use in app…**, then pick the app.

- The app's new chat starts with the answer attached as a Markdown file.
- Under the file name you see where it comes from: the app, the chat and the time of the answer.
  The message you send keeps this line.
- The file repeats its origin at the top, so the other app's model knows it too.
- It works for your own chats and for chats shared with you.

**Learn more:** [User guide → Messages](../../user-guide.md)

## Scheduled tasks: choose integrations and web search for each task

**For:** users · **Available:** on by default

A scheduled task can now use web search and every integration the app offers, also those that are
not on by default. Previously a task could not search the web unless the app had web search on by
default. The **Tools and integrations** section of the task form now shows one row per integration
with a switch, what it can do and whether you are connected, and a **Web search** switch.

![The Tools and integrations section of a task form with web search, Jira and iFinder switched on and Jira not connected](../../assets/screenshots/releases/scheduled-tasks-tools.png)

- A new task starts with your own default for the app (**Use as default for new chats**), else
  with the app's defaults.
- **Schedule this…** and the assistant's task card keep the integrations and web search of the chat.
- The assistant can add a tool to a task only if it is on in your chat. It never switches on a tool
  that is off.
- A run that needs an integration you are not connected to stops and says which one.

**Learn more:** [Scheduled tasks](../../scheduled-tasks.md#tools-and-web-search)

## Disclaimer: signed-in users confirm it once, not in every browser

**For:** users · **Available:** on by default

When you are signed in, iHub stores your confirmation of the disclaimer with your account. You are
no longer asked again in another browser, on another device, in a private window or after clearing
your browser data. When your administrator publishes a new version of the disclaimer, you are asked
once more.

- If you already confirmed it in your browser, your next visit there stores it for you.
- Anonymous visitors are still asked once per browser.

**Learn more:** [UI → Disclaimer](../../ui.md#disclaimer-configuration)


## Authentication: local users can change their own password

**For:** admins · **Available:** off by default

Users with a local account can now change their password themselves, so they no longer need an
admin for it. Turn on **Users can change their own password** under **Admin → Authentication →
Local Authentication** (`localAuth.allowPasswordChange`). Users who signed in with a local account
then find **Change password** in the user menu.

- Users must enter their current password. Wrong entries count towards the account lockout.
- After a change, the user stays signed in on that device and is signed out on all other devices.
- Accounts from single sign-on, LDAP, Windows or proxy sign-in are not affected.

**Learn more:** [Local authentication](../../platform.md#localauth)
