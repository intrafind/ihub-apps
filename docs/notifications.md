---
description: "Where you find what waits for you, what runs, and what finished, failed or was shared while you were away, how to mute a task, and how admins send announcements."
audience: user
type: how-to
---

# Notifications

The bell in the sidebar tells you what waits for you, what runs for you, and what happened while you
were doing something else: a scheduled task finished or failed, a workflow ended, a chat answered,
something was shared with you, or a project you use changed. Admins can also send announcements, for
example about maintenance.

Every signed-in person has the bell. An admin can switch it off under **Admin → Features →
Notifications**.

## The bell

- An amber number on the bell counts what **waits for you**, such as an approval, a question, or a
  question a workflow asks a group you belong to.
- A dot means you have **unread notifications**.
- Select the bell to open the panel. It shows what waits for you, what is running now, the
  announcements, and your notifications of today and earlier.
- Select a notification to open what it is about. It is then read.
- **Show all notifications** at the bottom opens the page with everything.

On a phone, the bell is in the top bar.

## The Notifications page

![The Notifications page: a running task, two scheduled tasks and what happened](assets/screenshots/notifications-page.png)

The page shows first what is going on now. A section without anything in it is left out.

- **Waiting for your group** appears when a workflow asks a group you belong to, for example to
  approve an offer. Each card names the workflow and shows the question. Answer it on the card: one
  answer from any member of the group continues the run. These runs belong to other people, so you
  cannot open them.
- **Waiting for you** lists an action to approve, a question to answer, or a run that stopped and
  needs your decision. Each row says why it waits. Its button (**Open the approval**, **Open the
  question**, **Open to choose**, …) takes you to the chat or task where you answer. When the chat
  is no longer available, the row says so and offers **Stop** instead.
- **Running** lists what runs right now. **Stop** stops a run, also one of a scheduled task. When
  the run started other runs that stop with it, iHub asks first. A run whose server process shows no
  progress says so: **Check again** asks once more, **Stop** ends it.
- **Scheduled** lists what has not started yet: the follow-ups that wait in your chats, and the next
  run of each of your scheduled tasks in the next 24 hours.

**What happened** comes below: your latest 200 notifications of up to 30 days. Filter for unread
notifications, failures or announcements.

The page updates itself every few seconds while it is open. Apart from the questions for your
groups, you only ever see your own runs.

## Read, remove and mute

Each notification has a menu (**⋮**):

- **Mark as unread** or **Mark as read**.
- **Remove** takes it out of your list.
- For a scheduled task, a chat or a project, choose what it still tells you: everything, only
  failures (tasks), or nothing.

**Mark all as read** marks everything in the list read, announcements included.

## When you get a notification

- A scheduled task finished or failed.
- A workflow you started from the workflow page finished or failed.
- A chat answered while you were not looking at it, if the answer took 30 seconds or more. The
  chat also shows a dot in **Recents**.
- A follow-up or a task sent you a message. It also shows as a toast.
- Someone shared a chat with you.
- An administrator approved or did not approve the model you asked for in a chat.
- Documents were added to or removed from a project you belong to (once a day), its default app
  changed, or you were added to it.

Failures and messages from a task also show as a toast while iHub is open.

## Announcements (for admins)

Under **Admin → Announcements**, write an announcement for everyone or for some groups:

- **Info** shows in everyone's notifications.
- **Maintenance** also shows as a banner above every page, until the person hides it.
- Write the text in English, German or both, and set when it ends.

The list shows how many people read or hid each announcement, from 5 people on. It never shows
who.

With iFinder connected, **Show iFinder's announcements in iHub** shows the announcements iFinder
admins write. Reading one in iHub reads it in iFinder too.

## Where notifications are kept (for admins)

Under **Admin → OpenSearch**, choose where iHub keeps notifications:

- **In iHub** is the default. Notifications stay in iHub's own storage.
- **In iFinder's notification center (OpenSearch)** is a preview. iHub writes its notifications
  into iFinder's notification indexes, so people also see them in the iFinder search bar.
- **Through the iFinder API** is not available yet. It needs an iFinder release that can send
  notifications to single people.

For OpenSearch, first enter the connection on the same page: the URL of the cluster, and a user
and password or an API key. **Test connection** shows the cluster's version and whether iFinder's
two notification indexes are there. iFinder creates them when its notification center starts.
The password and API key are stored encrypted and never shown again.

A change applies right away, without a restart. Notifications stored before stay where they are
and are not moved.

Operators can set the same with environment variables, which win over the page:
`NOTIFICATIONS_STORAGE` (`local` or `opensearch`), `IHUB_OPENSEARCH_URL`,
`IHUB_OPENSEARCH_USERNAME`, `IHUB_OPENSEARCH_PASSWORD` and `IHUB_OPENSEARCH_API_KEY`. The page
then marks the setting as **Set by the server**.
