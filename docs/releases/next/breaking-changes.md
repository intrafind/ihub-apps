# Breaking Changes — Unreleased

## Content admins also manage skills, workflows and marketplace content

**For:** admins · **Action:** check who is a content admin

**Affects you if:** a group has the permission **Content Admin**, such as the shipped
**Content Admins** group.

Content admins could manage apps, prompts and projects. They now also manage skills and workflows,
and install, update and remove apps, prompts, skills and workflows from the **Marketplace**.
Models, integrations, registries and workflow executions stay with administrators.

**What to do:** in **Admin → Groups**, check which groups have **Content Admin**. Remove the
permission from a group whose members should not get the new pages.

**If you do nothing:** members of these groups see **Skills**, **Workflows** and **Marketplace** in
the admin area after the update.
**Learn more:** [Admin UI → Content admins](../../admin-ui.md)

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
