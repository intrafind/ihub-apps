# Features — 5.7.4

## Sidebar: create projects, prompts and more from the + button

**For:** users · **Available:** on by default

A new project, prompt or scheduled task no longer starts with finding the right page. The sidebar
has a **Create** button (+) next to **New chat** that opens a short menu.

![The sidebar with the + button next to New chat and its menu open, offering Prompt and Scheduled task](../../assets/screenshots/releases/sidebar-create-menu.png)

- The menu can offer **App**, **Project**, **Skill**, **Prompt** and **Scheduled task**.
- You see only what you may create. With nothing to create, there is no button.
- **Project**, **Skill** and **Prompt** open their create dialog. **App** and **Scheduled task**
  open their create pages.
- Use the arrow keys to move through the menu and Escape to close it.

## Apps: create an app on one page and test it before publishing

**For:** admins · **Available:** on by default

**Admin → Apps → New app** replaces the creation wizard with one page of two steps. Describe the
app and an AI model prepares a draft, or start from a template, a copy or an empty app. The new app
opens in its editor with a test chat beside it.

![The New app page with an AI draft: the description, the suggested input field, an unticked web search option, and the name and short description](../../assets/screenshots/admin-app-new-essentials.png)

- The draft never turns on web search or connected systems. It lists them as suggestions to tick.
- The editor sorts settings into groups and uses plain names, such as **Instructions** and
  **Input fields**. **Save Changes** (`Ctrl+S`) keeps the editor open.
- **Clone** is now **Duplicate**. A copy takes over everything except group access.
- Each draft counts against the author's usage limit, 30 per hour, and goes to the audit log.

**Turn it off:** **Admin → Features → App Drafts with AI** removes the description box.
**Learn more:** [Build your first app](../../app-quickstart.md)

## Personal apps: users build, share and publish their own apps

**For:** admins · users · **Available:** preview, off by default

People without admin rights can now build apps of their own. They can share them with colleagues,
publish them as company apps and hand them over to another person.

![The apps page with the tabs All, My apps and Shared with me, the New app button and two personal apps marked Mine](../../assets/screenshots/personal-apps-list.png)

- The upgrade gives the permissions **Personal apps** and **Sharing personal apps** to the groups
  `admins`, `users` and `authenticated`. Your own groups get neither.
- Personal apps work only in the chat. Web search, skills, connected systems and publishing are
  off until you allow them under **Admin → Apps → Personal apps → Personal app settings**.
- A shared app asks before every tool call and names its owner.
- Deleting a user deletes their personal apps. Hand them over or take them over first.

**Turn it on:** **Admin → Features → Personal apps** (`features.userApps`).
**Learn more:** [Personal apps](../../personal-apps.md#for-administrators)

## API: app drafts, app templates and personal apps

**For:** developers · **Available:** on by default

New endpoints support the app builder and personal apps. All changes are additive.

| Endpoint | What it does |
| -------- | ------------ |
| `POST /api/admin/apps/_generate` | Prepares an app draft from a description |
| `GET /api/admin/app-templates` | Lists the templates of **New app** |
| `POST /api/admin/apps?origin=…` | Records where an app came from in the audit entry |
| `GET /api/admin/content-access/{type}/{id}` | Now also returns `audience` and `implicit` |
| `/api/apps`, `/api/admin/user-apps` | Personal apps for their owners and for admins |

`GET /api/apps` without the new parameter `scope` returns the same as before.

**Learn more:** [Personal apps → API](../../personal-apps.md#api)
