# Features — 5.7.5

## Highlights

**For:** admins

5.7.5 makes the Admin UI easier for the people who run iHub every day:

- **Connect a model provider in one guided flow**, with a test that says what to fix.
  [Connect a provider](#models-connect-a-provider-in-one-guided-flow)
- **See who can use an app or a model, and why**, before users ask.
  [Access](#access-see-who-can-use-an-app-or-a-model-and-why)
- **Manage a group in one place**: members, usage limits and integrations.
  [Groups](#groups-manage-members-usage-limits-and-integrations-in-one-place)
- **Improve an app's instructions with AI**, and help links lead to the right page of the
  documentation. [Improve with AI](#apps-improve-the-instructions-with-ai)

## Apps: improve the instructions with AI

**For:** admins · users · **Available:** on by default

People who edit an app can let an AI model rewrite its instructions. They pick what they want:
shorter, more formal, clearer steps, or what to do when unsure. This works in the admin app editor
and in the editor of personal apps.

- Select **Improve with AI** at the **Instructions** field.
- **Use this text** changes the form only. Save to keep it.
- Each request counts against the usage limit of the person who asked, 60 per hour.

**Turn it off:** **Admin → Features → App Drafts with AI**.
**Learn more:** [Build your first app → Let the AI rewrite the instructions](../../app-quickstart.md#let-the-ai-rewrite-the-instructions)

## Apps: change an app in a conversation

**For:** admins · users · **Available:** preview, off by default

People who edit an app can tell an AI model in their own words what to change. A test chat runs
beside the conversation.

- Under **Edit with**, choose **Conversation**. The AI asks questions or proposes one change at a
  time. **Apply** saves it, **Undo** restores the earlier version.
- The AI changes texts, input fields, conversation starters and the look. It never changes who can
  use the app, the model, web search, connected systems or the status.
- Each request counts against your usage limit, 60 per hour. The AI has not been measured with
  real models yet, so read each change before you apply it.

**Turn it on:** **Admin → Features → Change apps in a conversation**. It needs **App Drafts with
AI**.
**Learn more:** [Build your first app → Change the app in a conversation](../../app-quickstart.md#change-the-app-in-a-conversation-preview)

## Groups: manage members, usage limits and integrations in one place

**For:** admins · **Available:** on by default

You can now add users to a group from the group page, instead of opening every user. The page
shows only what has been set.

![The Members section of a group page with one member, a search box and two users to add](../../assets/screenshots/releases/groups-members.png)

- **Members** lists the users of the group. Search by name, username or email, tick users and add
  them. Changes apply at once, without saving the group.
- **Add a limit** adds a usage limit as a card. A group without limits shows none. The user page
  works the same way.
- **Add an integration** offers the integrations the group does not have yet.
- **Clone** copies a group, without its external group mappings.

**Where:** **Admin → Groups** (**Admin → Gruppen**).
**Learn more:** [Usage limits](../../usage-limits.md)

## Models: connect a provider in one guided flow

**For:** admins · **Available:** on by default

Adding a model provider now takes one guided flow. Choose where your models run and enter the
address and key. Then test the connection and pick the models, the default and who can use them.

![The first step of Connect a model provider, with cards for OpenAI, Azure OpenAI, Anthropic, Google Gemini, AWS Bedrock, self-hosted and more](../../assets/screenshots/releases/models-connect-provider.png)

- The connection test shows the host and the number of models, or what to fix.
- A short test at the end shows that the models answer.
- **AWS Bedrock** asks for a region instead of an address and lists the models of that region.
- The Bedrock provider page has an **AWS region** field for all its models. Left empty, the
  server's `AWS_REGION` applies (default `eu-central-1`).

**Where:** **Admin → Models → Providers → Add provider**.
**Learn more:** [Models → Connect a provider](../../models.md#connect-a-provider)

## Models: see what still uses a model, and set the default in the list

**For:** admins · **Available:** on by default

Before you delete a model or an app, iHub now shows what still uses it: apps, prompts, workflows
and groups. For a model, it also says which model becomes the default.

![The Models list with an on/off switch in each row and the Default label on Company GPT](../../assets/screenshots/releases/models-list-default-switch.png)

- A deleted model or app can be brought back with **Restore from History**.
- **Make default** in a row sets the default model. A switch in each row turns a model on or off.
- When iHub picks a new default by itself, the Models page names it.
- The model editor has a **Test** button. The app editor also offers disabled models.

**Where:** **Admin → Models**.
**Learn more:** [Models → Choose the default model](../../models.md#choose-the-default-model)

## Access: see who can use an app or a model, and why

**For:** admins · **Available:** on by default

The pages of apps and models now show which groups can use the item and why. A check explains why a
group or a user does not see it.

![The Who can use this model card with each group and its reason, the Restrict access button and the access check](../../assets/screenshots/releases/models-who-can-use.png)

- Access through "all apps" or "all models" is explained in words, with the group it comes from.
- **Why can't someone see this?** names the reason, for example a disabled item or a feature that
  is off.
- **Restrict access** replaces "all" in the groups you pick with an explicit list without this
  item. Items you add later then no longer appear in those groups by themselves.
- Only full administrators can restrict access. Content admins can check their own groups on an
  app's page.

**Learn more:** [Access control](../../access-control.md#restrict-access-with-the-helper)

## Apps: choose the model that prepares app drafts

**For:** admins · **Available:** on by default

You can now choose the AI model that prepares app drafts, for admin apps and personal apps.

- **Automatic (recommended)** keeps the previous behaviour and names the model it picks.
- A chosen model is used only for authors whose groups may use it. Everyone else gets the automatic
  choice.
- If the chosen model is disabled or deleted, drafts use the automatic choice until you pick
  another model.

**Where:** **Admin → Features → Model for drafts**, below **App Drafts with AI**.

## Admin: the save bar shows only when something changed

**For:** admins · **Available:** on by default

When you change something on an admin edit or settings page, a bar at the bottom offers **Save
Changes** and **Discard**. With no changes, there is no bar. Before, most pages had a Save button
that was always there.

![The bottom of the prompt editor after a change, with the bar You have unsaved changes, Discard and Save Changes](../../assets/screenshots/releases/admin-save-bar.png)

- A new item shows **Create** instead of **Save Changes**.
- A page with several sections has one bar. If one section is refused, the sections before it stay
  saved, and a second save sends only the rest.
- A value that is out of range no longer greys out the button. The bar names the problem.
- Credentials and the translation overrides keep their own Save.

## Admin: help links to the documentation

**For:** admins · **Available:** on by default

The Models, Providers, Apps and Prompts pages have a **?** next to the title. It opens the matching
section of the documentation.

![The title of the Models page with the round question-mark link next to it](../../assets/screenshots/releases/admin-docs-help-link.png)

Two new guides explain the admin pages: **Set up models in the admin UI** and **Who can use apps,
models and prompts**.

**Learn more:** [Models → Set up models in the admin UI](../../models.md#set-up-models-in-the-admin-ui),
[Access control](../../access-control.md)

## Embed mode: sign in inside another site with Entra ID and other OIDC

**For:** admins · **Available:** off by default

iHub shown in a frame of another product, such as iFinder or a portal, can now sign people in with
OpenID Connect. Before, providers like Microsoft Entra ID refused the frame and showed an error
page. The sign-in now opens in a pop-up.

![The page iHub in another site with the switch for sign-in in a frame and the list of sites that may show iHub](../../assets/screenshots/releases/embed-mode-sign-in-settings.png)

- Add the address of each site that may show iHub, for example `https://ifinder.example.com`.
- While the list is set, only those sites can show iHub in a frame. List every site that does so.
- The frame's session is a cookie that scripts cannot read. It needs HTTPS and works in current
  Chrome, Edge and Firefox.
- People allow the pop-up and select **Sign in**.

**Turn it on:** **Admin → Integrations → iHub in another site** (`embedAuth` in `platform.json`).
**Learn more:** [Embed mode → Signing in inside a frame](../../embed-mode.md#signing-in-inside-a-frame)

## API: app and group saves can check for newer changes

**For:** developers · **Available:** on by default

Scripts can now avoid overwriting a change that another administrator saved in the meantime.

| Request | Returns or accepts |
| ------- | ------------------ |
| `GET /api/admin/apps/{appId}` | Returns an `ETag` |
| `PUT /api/admin/apps/{appId}` | Accepts `If-Match`; returns the new `ETag` |
| `POST /api/admin/apps/{appId}/_toggle` | Accepts `If-Match`; returns the new `ETag` |
| `GET /api/admin/groups` | Returns an `ETag` |
| `PUT /api/admin/groups/{groupId}` | Accepts `If-Match` |

When the stored version changed, the request returns `412` and saves nothing. Without `If-Match`,
requests work as before.

**Learn more:** [Access control → When two administrators edit groups at the same time](../../access-control.md#when-two-administrators-edit-groups-at-the-same-time)
