# Breaking Changes — Unreleased

## Content admins manage only the apps and prompts their groups grant

**For:** admins · **Action:** check, only if a content-admin group lists single apps or prompts

**Affects you if:** a group with **Content Admin** lists single apps or prompts instead of `*`.
The shipped **Content Admins** group grants `*`, so its members see no change.

Content admins now see and manage only the apps and prompts their groups grant, by the same rules
as the app catalog. Others are hidden from their lists, and opening, editing, publishing,
unpublishing or deleting them returns 403. An app or prompt a content admin creates is added to
their content-admin groups, so they keep it. Full administrators keep access to everything.

**What to do:** give each content-admin group the apps and prompts its members should manage, or `*`.

**If you do nothing:** content admins lose access to the apps and prompts their groups do not list.
**Learn more:** [Access control → Who can change access](../../access-control.md#who-can-change-access)

## Apps: app and workflow IDs with uppercase letters become lowercase

**For:** admins · **Action:** recommended after upgrading

**Affects you if:** an app or workflow ID has an uppercase letter, such as `MyApp`. You can check
with `grep -l '"id": *"[^"]*[A-Z]' contents/apps/*.json contents/workflows/*.json`.

Since 5.5.2 you could not save these apps and workflows in the admin pages, and they ran without
newer default settings. The upgrade now changes their IDs to lowercase, renames their files and
updates the configuration that names them. Links, chats and favorites that use the old case still
open the item. MCP tool names and A2A skill IDs follow the new case, such as `app__myapp`.

**What to do:**

1. Back up `contents/` before upgrading: the upgrade rewrites and renames files.
2. After upgrading, look for `Left the apps in` or `Left the workflows in` in the startup log.
   Such a warning names two items whose IDs differ only in case. Rename or delete one of them.

**If you do nothing:** a pair of such items stays unchanged and still cannot be saved.
**Learn more:** [Apps](../../apps.md#ids-with-uppercase-letters)

## Scheduled tasks: a task keeps its own tools when you save it

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** your users have scheduled tasks and you change the default integrations or web
search of their apps. Check under **Admin → Scheduled Tasks**.

A task that is saved in the form now keeps the integrations and web search it shows. Later changes
to the app's defaults no longer change what it uses. A task that was set to use the app's
defaults keeps following them until its owner saves it again.

Web search is now its own setting of a task. Older tasks that list web search tools run with web
search on, as before.

**What to do:** nothing. To give saved tasks a new default, ask their owners to switch it on in the
task form.

**If you do nothing:** saved tasks keep running with the tools they were saved with.
**Learn more:** [Scheduled tasks](../../scheduled-tasks.md#tools-and-web-search)
