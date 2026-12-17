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

## Content admins also manage skills, workflows and marketplace content

**For:** admins · **Action:** check who is a content admin

**Affects you if:** a group has the permission **Content Admin**, such as the shipped
**Content Admins** group.

Content admins could manage apps, prompts and projects. They now also manage skills and workflows,
and install, update and remove apps, prompts, skills and workflows from the **Marketplace**.
Models, integrations, registries and workflow executions stay with administrators. Content
admins manage only the skills and workflows their groups grant, and what they install or create is
added to their content-admin groups. On a fresh install every signed-in user gets every skill, but no
group grants workflows, so content admins start with no workflows to manage.

**What to do:** in **Admin → Groups**, check which groups have **Content Admin**. Remove the
permission from a group whose members should not get the new pages. Give a content-admin group the
skills and workflows its members should manage, or `*`.

**If you do nothing:** members of these groups see **Skills**, **Workflows** and **Marketplace** in
the admin area after the update.
**Learn more:** [Admin UI → Content admins](../../admin-ui.md)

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

## EU AI Act: the AI-use notice now uses iFinder's wording

**For:** admins · **Action:** recommended, only if you kept the shipped notice text

**Affects you if:** the text under **Admin → EU AI Act → AI acknowledgement** is still the text iHub
shipped, in English or German.

The AI-use notice users confirm before their first message now says the same as iFinder's notice.
The dialog is titled **Notice: This platform uses AI**, lists four short rules, and ends with the
confirmation sentence and an **Accept** button. The upgrade replaces the shipped text in each
language you did not change. A text you wrote yourself is kept.

**What to do:** read the new text under **Admin → EU AI Act → AI acknowledgement**, and adapt it if
your organisation needs other wording.

**If you do nothing:** users see the new wording. Confirmations already given stay valid, so nobody
is asked again.
**Learn more:** [EU AI Act → AI-use acknowledgement](../../ai-act.md#ai-use-acknowledgement)

