# Fixes — 5.7.5

## Chat: a failed model call says what went wrong

**For:** users

When a model's endpoint failed, the chat only said "openai API service error" or showed a raw
network error. It now names the cause in your language, such as a rejected key or too many
requests. Where only an administrator can fix it, the chat asks you to tell one.

**For admins:** only administrators see the raw error, while the chat is open. The server log
keeps it.
The app editor's **Test** panel also shows what to check.

## Personal apps: Copy an existing app hides iAssistant apps

**For:** users

**Copy an existing app** on the personal **New app** page listed apps connected to the iAssistant.
A copy would lose that connection, so these apps are no longer offered.

## Admin: the admin area is fully translated into German

**For:** admins

With German as the admin language, many labels, hints, dialogs and messages still appeared in
English. Examples were the **History** button of the model editor and the user, group and sign-in
settings. They are now in German, with one term per concept, such as "Anbieter" for model
providers. You can change these texts under **Admin → Localization**.

**Learn more:** [Localization → German terms in the admin area](../../localization.md#german-terms-in-the-admin-area)

## Admin: new model, prompt, group and user forms open without errors

**For:** admins

The forms for a new model, prompt, group or user opened with red errors, even in German:

> id must be at least 1 characters

A blank form now shows no errors. A field says what is wrong once you leave it, and the first save
lists all open points. A used ID is reported while you type. **Clone** proposes `<id>-copy`.

## Admin: connection errors say what to fix

**For:** admins

The model test and **Import models** now show the HTTP status, the host and what to check. An
untrusted certificate links to the SSL whitelist under **Admin → Security**.

- Testing a disabled vLLM or LM Studio model no longer fails with "API key not found".
- A list that fails to load shows the error with **Retry**, not "No … yet, create your first".

## Admin: form fields are visible and pages fit on phones

**For:** admins

Some admin form fields had no visible border or background, in light and in dark mode. Every field
now has one, and every label belongs to its field. On phones, the model and prompt editor headers
no longer hide behind the form. The Providers list keeps its actions on screen, and all Prompts
tabs fit.

## Admin: lists show the right category, model and status

**For:** admins

- The Apps and Prompts lists show the real category instead of "N/A", and one **All
  Categories** chip. An app without a preferred model says **Default model**.
- A prompt linked to an app that no longer exists says so. A cloned workflow keeps its name.
- The provider form no longer has the **Provider Enabled** checkbox, which did nothing.
- When the server refuses a model save, the page scrolls to the error.

## Models: models follow a change of their provider's Base URL

**For:** admins

After you changed a provider's **Base URL**, its models kept sending chats to the old address. Now
saving a new **Base URL** moves every linked model whose **API URL** starts with the old one. The
change history and the audit log record each move. The provider page lists linked models it left
alone because their **API URL** points elsewhere.

**Where:** **Admin → Models → Providers**.

## Admin: saves no longer overwrite another admin's changes

**For:** admins

When two administrators saved the same app or group, the later save replaced the earlier one
without a word. The same happened when **Connect a model provider** granted models to a group while
someone edited it.

Now the editor says **Changed by someone else**, saves nothing and keeps your edits. Select
**Reload** to load the current version. **Publish** and **Unpublish** follow the same rule.

## Admin: unsaved edits survive a tab switch

**For:** admins

Switching tabs dropped unsaved settings on several admin pages, such as the personal apps settings
and the settings cards on Providers and Projects. These edits now stay.

- Leaving these pages, the CIMD client editor or the OAuth Server page now asks first.
- An integration's installation page keeps a pending approval edit when you press Enter.

## Admin: settings saves change only what you meant

**For:** admins

- Saving the privacy settings under **Admin → Logging** no longer writes the whole logging block.
- After a save conflict on the OAuth Server page, **Reload and discard my changes** shows the stored
  values. Before, it mixed them with your edits.
- On the Copilot Agent page, the reference ID and the agent settings now save together. An invalid
  agent field blocks both.

## Personal apps: a blocked owner can no longer change their apps

**For:** admins

When an administrator switched off all apps of one person, that person could still edit, share and
delete them. Now neither the owner nor the people with **Can edit** can change those apps. The
editor shows them read-only with the reason. Administrators keep every ability.

The owner's tool approval settings now apply to the app, whoever saved its current content.

## Personal apps: published apps stay linked to their personal app

**For:** admins

A company app published from a personal app now records where it came from (`sourceUserAppId`).
Only such an app counts as the published version. If another app replaces the file, the personal
app can be edited again. Apps published with 5.7.4 get the entry at the first start after the
update and stay published.
