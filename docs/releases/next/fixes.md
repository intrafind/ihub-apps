# Fixes — Unreleased

## Chat: Use in App Attaches the File in the Other App

**For:** users

**Use in app…** on a generated file in a chat opened the other app without the file. The new chat
now starts with the file attached, as it does from a project.

## Apps: the global prompt context reaches apps that show the date

**For:** admins

An app whose system prompt used `{{date}}`, `{{year}}` or `{{day_of_week}}` did not get the global
context from **Admin → Prompts → Variables** (`globalPromptVariables.context`), only the date it
wrote itself. Rules you put there, such as answering in the user's language, were missing in these
apps. Every app now gets the global context, unless its prompt places `{{platform_context}}`
itself. This includes the shipped **iFinder Search** and **Outlook Reply** apps.

## Presentations: a deck recreated from a PDF keeps one slide per page

**For:** users

A deck the assistant rebuilt from a designed PDF could have far more slides than the PDF had pages. The label above each heading became a slide of its own, and the real headings were missing. Now each page gives one slide with its heading as title, and the label stays a small label on that slide.

## Apps: the app editor no longer scrolls the whole page away

**For:** admins

When you chose a section in the list beside the app editor, such as **What users can change**, the
whole admin page moved up. The navigation left the screen and the lower part of the window stayed
empty. Now only the editor scrolls.
