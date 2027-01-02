---
description: "How end users work with iHub: the start page, apps, chats, files, prompts and settings."
audience: user
type: tutorial
---

# User Guide

This guide walks you through iHub Apps as an end user: the start page, apps and their start forms,
chatting with different models, transcription, the prompt library and scheduled tasks. What you
see depends on what your administrator has switched on and on the groups you belong to — a feature
described here may not be available on your installation.

## Signing in

Depending on the installation you are signed in automatically (single sign-on), see a sign-in page
for a local or LDAP account, or can use iHub anonymously with a limited set of apps. The first time
you open iHub you may be asked to acknowledge a disclaimer from your administrator. When you are signed in,
you are asked once, not again in every browser. Before your first
message you are also asked once to confirm a short notice about using AI. The same confirmation counts in the
web app, Teams, the Outlook add-in, the browser extension and Nextcloud; you can read it again later, in the
Outlook and extension panes under the menu entry **AI-use notice**.

### Changing your password

If you sign in with a local account and your administrator allows it, you can change your password
yourself. Open the user menu and choose **Change password**. Enter your current password, then the
new one twice. The new password needs at least 6 characters. You stay signed in on this device and
are signed out on all other devices. If you enter a wrong current password too often, your account
is locked for a while, as with a wrong password at sign-in. Accounts from single sign-on or LDAP
change their password where the organization manages it.

## The start page

After signing in you land on the start page.

![The start page with greeting, chat input, featured apps and recent chats](assets/screenshots/start-page.png)

- **Greeting and chat input** — type a question and press Enter. The message opens in the default
  app (shown above the input, here *Chat*) and is sent right away. Files you attach on the start
  page go along with it. **Open full app** opens the app without sending anything.
- **Jump into an app** — shortcuts to your favorite apps first, then the apps your administrator
  features. **Browse all apps** opens the full list.
- **Pick up where you left off** — your most recent chats.

### The sidebar

- **New chat** always brings you back to the start page. The magnifier next to it searches your
  chats and apps.
- **Scheduled** (your scheduled tasks, with the number of unread runs), **Prompts** and the pages
  your administrator added (FAQ, documentation, …). Several such pages are together under
  **More links**.
- **Agents & workflows** (when your administrator switched them on) — one list of the agents that
  work on a goal for you and the workflows you can run. See [Agents](#agents).
- **Apps** — your shortcut list. Star an app to make it a favorite; favorites always come first,
  here and on the start page. **All**, in the heading, opens the full list of apps.
- **Recents** — your latest chats, with a dot on chats that have news you have not read yet (for
  example a scheduled run). **All**, in the heading, opens the full chat history with search.
- At the bottom: your account, the interface language and the theme (system, light or dark). The
  arrow at the top collapses the sidebar to icons. Your account menu also has **Help**, which
  opens this guide.

iHub works on phones and tablets as well — the sidebar becomes a menu behind the ☰ button — and can
be installed as an app from the browser (PWA).

<p align="center">
  <img src="assets/screenshots/start-page-dark.png" alt="Start page in dark mode" width="72%">
  &nbsp;
  <img src="assets/screenshots/start-page-mobile.png" alt="Start page on a phone" width="22%">
</p>

## Finding an app

**All** beside **Apps** in the sidebar lists every app you may use, as cards in up to three columns. Each card shows
the app's icon, its name and up to two lines of description. Search by name or description, filter
by category and sort by relevance (your most recently used apps first) or by name. Click a card to
start a chat in the app; the star on the card makes the app a favorite.

![The apps browser with categories and search](assets/screenshots/apps-browser.png)

Each app is a ready-made use case: it comes with its own instructions for the AI, often with
starter prompts, sometimes with tools such as web search or a connection to your company's
documents. You do not need to write a prompt — describe what you need, or fill in the form.

## Apps that start with a form

Some apps open with a form instead of an empty chat input. The Email Composer, for example, asks for
the type of email, the recipient, the subject and the tone. Fill in the fields — required ones are
marked with a red asterisk — add your own text in **Message**, drop files onto the form if the app
accepts uploads, and press **Start**. When the app lets you choose the model, the model selector
sits next to the button.

![Email Composer start form](assets/screenshots/start-form.png)

The app builds its prompt from your answers and sends it as the first message. From then on the
chat continues as usual: type follow-up messages such as "shorter" or "more formal" without filling
in the form again. The values stay with the chat, so they are still there when you reopen it.
**New chat** (or clearing the chat) brings the form back.

Some forms start a [workflow](workflows.md#start-a-workflow-in-a-chat). The result appears as the
answer. You can then ask about it, for example why a step was skipped or which documents were
searched.

![The drafted email](assets/screenshots/start-form-answer.png)

## Chatting

![A chat with an answer](assets/screenshots/chat.png)

### The chat input

- **Enter** sends, **Shift+Enter** adds a line break. Type `/` to search the prompts and skills.
- **+** opens the per-chat options the app offers — for example **Web Search**, the app's tools
  or image settings. A switched-on option shows as a chip in the input. See
  **One menu for + and /** below.
- **Project** (where projects are on, also on the start page) attaches one of your projects, one
  shared with you or one from the catalog to the chat, so its answers can use the project's
  documents. A chip names each attached project; its **×** removes it. See
  [Projects](projects.md#using-a-project-in-any-chat).

  ![The chat input's options menu with web search](assets/screenshots/chat-input-menu.png)

- **✨ Magic Prompt** rewrites a short or vague request into a well-formed prompt. You can undo it.
- **📎** attaches files: documents, images, audio or video, depending on the app.
- **🎙️** dictates into the input field; the **red dot** records audio for the selected
  model (see [Transcription](#transcription-and-voice)).
- The **waveform button** next to **Send** starts a spoken conversation with the app, when your
  administrator enabled voice mode (see [Voice mode](#transcription-and-voice)).
- The **model selector** on the right chooses the model for this chat, when the app allows it.
  It also lists transcription models, which turn audio into text.
  Hover a model to read its description; some models carry a hint or a notice from the
  administrator, for example "do not use for confidential data".

  ![The model selector](assets/screenshots/model-picker.png)

- **Incognito mode** below the input starts a chat that is not saved and disappears when you leave
  or reload the page.
- The **ring** below the input, to the right of **Incognito mode**, shows roughly how full the model's
  context window is. Select it to see what fills the window: the app's **Instructions**, the **Tools** the assistant
  can use, the **Conversation** with your attached files, and, while an answer runs, its **Tool
  results**. It also shows the room kept free for the answer and what is still free. Once the
  answer is done, the panel shows what your next message sends: tool results are not sent again,
  so they no longer appear. If the conversation takes most of the room, a new chat helps.
- The same panel shows under **Used in this chat** how many tokens the whole chat has used: its
  answers, its sub-agents, and the titles, summaries and checks iHub writes. Every message sends the
  conversation again, so this total grows faster than the context. **Tool calls** counts the tools
  the chat and its sub-agents called.
- **AI-generated** under an answer shows the same total on one line.

#### One menu for + and /

**+** and `/` open the same menu. It has sections: **Attach** (upload a
file, cloud storage, Magic Prompt), **Tools and integrations** (switch web search and each
integration on or off for this chat), **Message context**, **Prompts** and **Skills**.

- Type to filter the list. **↑** and **↓** move, **Enter** uses the row.
- A row with an arrow opens a list of its own, for example **All prompts** or **Scopes and more
  settings**. **→** opens it, **←** or **Back** returns.
- **Esc** closes the menu. A `/` you typed after a word stays in the text.

#### While iHub is working

Where your administrator switched on **Messages while iHub is working** (a preview), the input
stays open while an answer is written, shows **Stop answer** and **Send** as two buttons, and you
can keep typing:

- **Enter** or **Send** hands your message to the running answer, for example "use the 2025
  numbers instead". iHub reads it at its next step: before it asks the model again, after a search
  or another tool. It does not stop or restart the answer. Enter never stops an answer; only
  **Stop answer** does.
- The arrow next to **Send** (**More ways to send**) offers **Send after this answer**, also
  **Alt+Enter**: the message is sent as your next message once the answer is done, and the running
  answer stays as it is.
- Above the input a list shows what waits: *Will be read at the next step* or *Will be sent as the
  next message*. **×** removes a message until iHub has read it; one that was read already stays,
  and a notice says *Already read by iHub*. At most 20 messages wait.
- A message iHub read appears inside the answer, among the steps of its activity at the step where
  iHub read it, captioned *Sent while iHub was working*, the same way after a reload.
- A message iHub could not take (the answer was stopped, ended with an error or asked you
  something first; in a temporary chat, where nothing is sent on its own) comes back as a notice
  with **Copy to input**. A message the answer ended before reading is sent as your next message.
- While the answer waits for your answer to a question or an approval, the input asks you to
  answer it first. Attaching files, the model selector and voice input wait until the answer is
  finished.
- A message that waits is kept when the server restarts: the answer goes on and reads it, and a
  message you sent after this answer is sent when the answer ends.

Without the feature, the input is closed while an answer is written and one button stops it.

### Answers

When the connection breaks while an answer is written, its text stays. In a chat that is kept, the
page says *Connection lost. Reconnecting…*. The answer then goes on by itself, or the page shows how
it ended; you do not need to reload. If your message was not saved, choose **Send again**. If the
page could not reconnect for two minutes, choose **Try again**. In a temporary chat the answer
cannot go on: the page says that the connection was lost, and you ask again.

Answers stream in as they are written. Under each answer a badge says what it is based on — *AI
knowledge*, *web search*, *iFinder*, *audio recording* and so on. When an answer used sources, it
ends with the sources it cites (**Cited in this answer**), and **N results**, next to the badge,
opens a panel with every web page and document it found, cited or not. Numbered badges in the text
mark which source supports which statement. Hovering a badge highlights the passage and its
source.

### Message actions

Hover a message to see its actions:

- Your messages: **Edit** (change and resend), **Resend**, **Delete**, **Save as prompt** and
  **Schedule this…** (turn the message into a [scheduled task](#scheduled)).
- Answers: **Copy** (as text, Markdown or HTML), **Download**, **Open in Canvas** (edit a long text
  together with the model), **Read aloud** when your administrator enabled it, and feedback.
- The newest answer always shows its toolbar, and on a touch screen every message does. The toolbar holds **Copy answer**, **Helpful** (thumbs up), **Not helpful** (thumbs
  down), **Read aloud** and **More actions** (download, use in app, open in canvas, insert,
  delete). With the keyboard the toolbar is one stop: **Tab** reaches it, **←** and **→** move
  inside it.
  - **Use in app…** hands the answer to another app. Pick the app: its new chat starts with the
    answer attached as a Markdown file. Under the file name you see where it comes from: the app,
    the chat and the time of the answer. The file repeats this at its top, so the other app's
    model knows it too. Nothing is sent until you write your message.
  - **Helpful** records your feedback at once.
  - **Not helpful** asks *What went wrong?*. Add a comment if you like and choose **Send**.
    **Cancel** or **Esc** sends nothing.
  - Some apps keep the star rating instead.
- Code blocks in an answer: **Copy** copies the code, **Download** saves it as a file. The file
  takes the name the block gives (` ```js title="src/index.js" ` or ` ```python:app/main.py `
  saves `index.js` or `main.py`), otherwise `code.<extension>` by its language.

### The chat header

The header shows the chat's title. The pencil renames the chat; **Enter**
saves, **Esc** cancels. The app's name under the title shows the app's description. **Share**
shares the chat, **Sources** opens and closes the side panel with the chat's sources and files,
and **More chat actions** (⋮) holds everything else: new chat, export, canvas, compare mode,
parameters, settings, edit app, artifacts, back to the apps list and **Delete chat**. On a phone
**Share** moves into that menu.

Once an answer produced a picture or a file, **Artifacts** lists every file of the chat: generated
pictures, PDF, Word, PowerPoint and Excel documents, code and data files, ZIP archives. In a stored
chat the panel is the **Files** drawer with an **Uploaded** tab (what you attached) and a
**Generated** tab. Select one to preview it (pictures, PDFs, rendered Markdown, formatted JSON,
code, CSV tables; HTML pages and SVG graphics from the assistant run live, with a **Preview | Code**
toggle), then **Download** or **Copy** it.
Tick several and choose **Download selected (.zip)**, or **Download all (.zip)** for everything.
A shared chat offers the same panel for the files it contains.

### Compare two models

**Compare mode** splits the chat into two panels with a model each. Every message goes to both, and
both answers stream side by side — useful to choose a model for a task or to get a second opinion.

![Compare mode with Gemini and Claude](assets/screenshots/compare-mode.png)

See [Compare Mode](compare-mode.md) for details.

## Chat history

Every conversation is stored on the server. With chat history enabled, it is kept: reopen it from
**Recents** or the full chat history, on any device, and continue where you left off. A reopened chat still
shows what each answer was based on — the searches it ran, the documents it read and the tools it
used. Chats can be renamed and deleted from the sidebar.

![Your chats: the full history grouped by date, with search and a Shared with me tab](assets/screenshots/chats-list.png)

A **temporary chat** is never listed or shared and is deleted a while after its last activity (24
hours by default), or as soon as you start a new chat. Switch on **Incognito mode** (the ghost icon
next to **Send**) for one; switching it off again keeps the chat. Without chat history, and for
visitors who are not signed in, every chat is temporary. See
[Chat Persistence](chat-persistence.md#temporary-chats-and-guests).

## Projects

Where your administrator switched on user projects, **Projects** in the sidebar collects documents,
instructions and chats on one topic, and you can share a project with colleagues. A chat started on
a project's page answers from its documents and follows its instructions; the **Project** button in
the chat input attaches a project to any other chat. Administrators also offer projects for
everyone in the catalog (**Projects → Browse catalog**). See [Projects](projects.md#user-projects).

![A project page with its chat input, chats and documents](assets/screenshots/project-page.png)

## Transcription and voice

Transcription models appear in the chat's model selector next to the chat models. With one
selected, the text box is disabled and the chat transcribes instead of answering:

- **Record**: press the red dot, speak, and press stop. With a live model the transcript appears
  while you speak; a whole-file model writes it after you press stop.
- **Upload**: attach an audio or video file. Long recordings such as meetings are supported.

The transcript is the answer and is stored in the chat like any other turn. Switch back to a chat
model to work with it — for example to turn it into meeting notes.

With a chat model that understands audio, **Record** sends the recording itself to that model as
audio, and it answers directly.

![A meeting recording transcribed and turned into meeting notes](assets/screenshots/transcription-chat.png)

A transcript is marked **Based on audio recording**. Typical uses: meeting notes from a recording,
an email from a voice memo, a summary of an interview.

Three more voice features may be available:

- **Dictation** — the microphone button types what you say into the input field, so you can check
  it before sending. It uses the dictation service the administrator configured, whichever model
  is selected.
- **Read aloud** — the play button on a message reads it to you. Click again to pause, the square
  stops.
- **Voice mode** (preview) — the waveform button next to Send starts a spoken conversation: you
  talk, the app answers out loud, and you can interrupt it by speaking. In *hands-free* mode the
  app answers when you pause; in *push-to-talk* mode you hold the button or the Space bar while you
  speak. Voice mode stays in the chat: the input field turns into a voice dock, your turns and the
  answers appear as messages while you talk, the answer is marked as far as it has been spoken,
  and you can type a message into the dock at any time, which is answered out loud too. **Esc**
  ends it. Headphones work best. Your voice is never stored. See
  [Voice mode](microphone-feature.md#voice-mode-spoken-conversation) for the details and the
  admin setup.

## Prompt library

**Prompts** in the sidebar opens the prompt library: prompts curated by your administrator
(**Global**), prompts you wrote (**My prompts**), prompts colleagues shared with you
(**Shared with me**) and your **Favorites**.

![The prompt library](assets/screenshots/prompt-library.png)

- **Use in chat** opens the prompt in its app (or the default app) with the text in the input —
  ready to edit and send. **Copy** puts it on the clipboard.
- Prompts can ask for details. A short form collects them and shows a preview of the finished text
  before it goes into the chat.

  ![Filling in a prompt's variables](assets/screenshots/prompt-variables.png)

- **New prompt** creates your own; you can also hover a message you sent and choose
  **Save as prompt**. Write `{{name}}` for every detail the prompt should ask for, and `{{content}}`
  where your own text goes.
- Share your prompts with colleagues, groups or everyone, either to use or to edit. Every save is
  kept as a version you can restore.
- In any chat, type `/` to search the library without leaving the conversation.

Details: [Prompts Library](prompts.md).

## Notifications

The bell at the top of the sidebar shows what waits for you, what runs for you, and what happened
while you were away. Its number counts what waits; a dot means unread notifications. **Show all
notifications** opens the page with everything, where you also stop a run or answer a question a
workflow asks your group. See [Notifications](notifications.md).

## Scheduled

The **Scheduled** page lists your scheduled tasks. A scheduled task is a prompt that runs by itself, as you, in one of your apps — for example a
morning digest every weekday at 08:00, a weekly status report on Friday afternoon, or a reminder
email on the last day of the month. Every run becomes its own chat, so the result is waiting for you
and can be continued like any conversation.

![The Scheduled page](assets/screenshots/scheduled-tasks.png)

**Create a task** with **New task** on the **Scheduled** page, with **Schedule this…** on a
message you sent, or — in apps that offer it — by asking: "every weekday at 8, summarize my open
tickets". The form asks for:

- **Name** and an optional description.
- **App** and **model**, plus the app's own fields when it has some.
- **Instructions** — the prompt sent on every run. Each run starts fresh, so write it as a complete
  request. Placeholders such as `{{run_time}}` or `{{last_successful_run_at}}` fill in when it runs
  (see **Variables you can use** under the field).
- **Schedule** — once, every few minutes/hours/days, every day, every weekday, on selected weekdays,
  monthly (including "on the last day"), by cron expression, or only when you press **Run now**.
  The preview lists the next runs in your time zone.
- **Notify me** — after every run, only when a run fails, or never.
- **Notes** — when on, the task keeps notes between runs, so the next run knows what it already
  reported.

![Creating a scheduled task](assets/screenshots/scheduled-task-new.png)

The task page shows the schedule, the next runs and the run history with a link to each run's chat.
From there you can **Run now**, **Pause**, **Edit**, **Duplicate** or **Delete** the task.

![A scheduled task with its run history](assets/screenshots/scheduled-task-detail.png)

The bell tells you about new runs, and the page marks their tasks as new. The run's chat shows a
banner with the task and the time of the run:

![The chat of a scheduled run](assets/screenshots/scheduled-task-run-chat.png)

A run uses your current permissions. If you lose access to the app, model or a tool the task needs,
the run is skipped and the task paused, with the reason on the task page. Some tools that change
things (for example creating a ticket) may wait for your **Approve** before they run.

Details: [Scheduled Tasks](scheduled-tasks.md).

### Follow-ups in a chat

A chat can come back to you once, later: ask "look again tomorrow at 9 whether the ticket was
closed", and iHub answers in the same chat at 9, without you. It is a preview feature: you see it
once your administrator switched it on, and only if you may use scheduled tasks.

- A chip above the message field shows each follow-up that waits, for example
  **Follow-up tomorrow 09:00**. Open it to see the exact time and the instruction iHub wrote for
  itself. **×** cancels the follow-up.
- Some follow-ups are cancelled when you write in the chat first. The chip says so.
- The answer of a follow-up starts with a line such as **Follow-up you asked for at 12:30**.
- The answer can send you a short notice, which you see once, with a link to the chat.

## Sub-agents

A sub-agent does one part of your task on its own and reports back to the chat. iHub decides when
a task needs sub-agents: for research that takes many searches or reads a lot, such as a comparison
of several documents. Most questions need none. Sub-agents are a preview; you see them once your
administrator has switched them on for the app.

A sub-agent works with the tools of your chat and with your rights: it searches the web, your projects
and the connected systems. Before it sends, changes or creates something in a connected system, it asks
you on a card under the answer, unless your administrator lets that tool run without asking.

![A chat with two finished sub-agents and the report of one beside it](assets/screenshots/user-guide-sub-agents.png)

**Read what the sub-agents did.** A line above the answer says what they came to, for example
**2 sub-agents · 2 done**. Select it to see one row per sub-agent:

- The row shows the task, the state and how long the sub-agent worked. The states are **Running**,
  **Waiting for an answer**, **Done**, **Stopped** and **Failed**.
- Select the arrow in front of a row to see its steps: the searches and reads it made.
- **Report** opens the report beside the chat. It has four parts: **Findings**, **Evidence**,
  **Open questions** and **Not done**. The row says how many open points the report lists.
- A sub-agent that ended early says why, for example "Ran out of time before it finished."
- A sub-agent that did not start says why in one line, for example "Not started: its task was too
  short." The answer then does that part itself.

The badge under the answer names **Sub-agents** when the answer used their reports. Check the
reports as you check any source: a sub-agent can miss something or be wrong.

**Answer a sub-agent.** A sub-agent can ask you a short question, or ask you to approve a search or
a read. Its card shows under the answer and says that it comes from a sub-agent. The card says what
the sub-agent may do and counts down how long it still waits. You have 15 minutes. After that the
card says **Not answered in time**, and the sub-agent goes on without your answer and says so in its
report. A sub-agent must not ask for a password or a code, and iHub hides such a question when it recognizes one.
Never type a password into a question from a sub-agent.

**Stop them.** While sub-agents work, the stop button says how many it stops with the answer, for
example **Stop answer and 2 sub-agents**.

**Switch them off for a chat.** Select **+** in the message box and turn off **Sub-agents**. From
your next message on, no sub-agent starts in this chat, and a chip under the message box says
**No sub-agents**. Select the chip to turn them on again. To ask for sub-agents, say so in your
message, for example "use sub-agents for this".

![The + menu of the message box with the switch Sub-agents turned on](assets/screenshots/user-guide-sub-agents-switch.png)

**Sub-agents that work on after the answer.** If your administrator allows it, a sub-agent can go
on after the answer ends. A chip above the message box shows it while it works, with **Stop**. When
it is done, its report comes back to the same chat and iHub answers with it. That answer has the
line **Started because a sub-agent finished** with the name of the sub-agent. Select the name to open
its report.

When more than one kind of work goes on in a chat, one line above the message box counts it, for
example **1 sub-agent working · 1 follow-up**. Select **Show** to see each item, stop a sub-agent or
cancel a follow-up.

**What it costs.** Each sub-agent uses tokens of its own, so an answer with sub-agents costs more
than one without. A finished row shows its tokens. The ring below the message box lists the
sub-agents of the whole chat on their own line under **Used in this chat**.

## Agents

An agent works on a goal you give it, such as a weekly report. Every chat with it starts from its
goal, its instructions and its memory, so you do not explain the work again. It runs as you, with
your rights and your connections. Agents are a preview; you find them under **Agents & workflows**
in the sidebar once your administrator switched them on.

Create one there with **New → New agent**: a **Name** and a **Goal** are required. On
the agent's page, type a task and select **Start** to open a chat with it. The page shows what
each chat ended with (**Done**, **Nothing to do**, **Blocked** or **Needs attention**), what is
still open, the chats that wait for you, and the agent's **Memory**, which you can read and change.

Details: [Agents](agents.md).

## Sharing

**Share** in the chat header creates a read-only link to the conversation (when chat sharing is
enabled) or a link to the app, optionally with the input prefilled. Shared chats leave out
documents and search results that only you may see.

## Using iHub elsewhere

Your administrator may also offer iHub inside other tools: the **Outlook add-in** (reply to or
summarize the open email), the **browser extension** (chat about the page you are reading),
**Microsoft Teams** and **Nextcloud**. They offer the same apps; the Outlook add-in and the browser
extension also list your chat history. Sending a message while iHub is working is offered in iHub's
own chat page only; the Outlook add-in and the browser extension keep one button that stops the
answer.

## Getting help

Choose **Help** in the account menu to open this guide and the FAQ. Use the search at the top to
find a topic. The list on the left (**Contents** on small screens) shows all Help pages. If you do
not see **Help**, your administrator has turned it off.

The **iHub Support Bot** app answers questions about iHub itself, including what changed in each
release. The **Documentation** link in the sidebar (it can be under **More links**) opens the online documentation, if your
administrator kept it. Administrators find the full documentation, including configuration, under
**Admin → Documentation**.

## Next steps

- [Prompt Library](prompts.md) — save and reuse prompts.
- [Projects](projects.md) — keep chats and files for one topic together.
- [Chat Sharing](chat-sharing.md) — share a conversation or an app link.
- [Scheduled Tasks](scheduled-tasks.md) — run an app on a schedule.
- [Troubleshooting](troubleshooting.md) — fix common problems.
