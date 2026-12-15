# Features — Unreleased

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
