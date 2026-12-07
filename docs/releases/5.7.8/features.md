# Features — 5.7.8

## Personal apps: use them inside a project and share their projects

**For:** users · **Available:** on by default

A personal app that answers from projects can now also be used inside a project, like any other
app. An app never gives anyone access to a project.

![The What the app may use group of the personal app editor, with the list of models and one project ticked](../../assets/screenshots/releases/personal-apps-models-projects.png)

- Each person gets documents only from projects they may use themselves. The owner must be
  allowed to use them too.
- A linked project's instructions are added to the prompt, as in a company app.
- On a project page, a personal app is offered like any other app and can be the project's
  default app.
- **Share** lists the linked projects. The ones you may share are ticked and are shared with the
  same people first, with **Can use**.

**For admins:** projects for personal apps are now allowed by default. Turn them off under **Admin →
Apps → Personal apps → Settings → Projects**. See the
[breaking change](breaking-changes.md#personal-apps-projects-are-switched-on).
**Learn more:** [Personal apps → What the app may use](../../personal-apps.md#what-the-app-may-use)

## iFinder Search: finds a named document, even under another file name

**For:** users · admins · **Available:** on by default

Asked for "the supplier list", the **iFinder Search** app used to find only tickets that mention
the list. It then said the list did not exist, although it was filed as
`L02-Lieferanten-Bewertung.xlsx`. The model now searches the word stem in titles and file names.
It knows that archive folders hold older versions, and it reads a document once it has found it.

- The **iFinder Search** app now loads its search skill on every request, because smaller local
  models never loaded it on their own. Existing installations get this unless an admin already set
  it.
- **For admins:** other apps can do the same with **Load the selected skills on every turn** in the
  app's skill settings under **Admin → Apps**. It costs the skill's length in tokens on every
  request.

**Learn more:** [Apps → Skill settings](../../apps.md#skill-settings)

## Admin: a clearer AI acknowledgement column on the Users page

**For:** admins · **Available:** on by default

The AI acknowledgement parts of **Admin → Users** are easier to read and harder to confuse with
deleting a user.

![The Users page with the AI acknowledgement column and Remove AI acknowledgement in a row's menu](../../assets/screenshots/releases/admin-users-ai-acknowledgement.png)

- **Remove AI acknowledgement** is now in the **More actions** menu of a user's row. Before, it was
  a second red trash icon next to **Delete user**. The user is asked again at their next message.
- The menu entry shows while the user has an acknowledgement and the EU AI Act features are on.
- The column shows **Acknowledged**, **Outdated** or **Not acknowledged**, without version numbers.
- **Request again**, which asks every user again, is now only on the **Acknowledgements** card
  under **Admin → EU AI Act**.

**Learn more:** [EU AI Act → AI-use acknowledgement](../../ai-act.md#ai-use-acknowledgement)

## Sidebar: choose how many recent chats it shows

**For:** admins · **Available:** on by default

You can now set how many chats the sidebar's **Recents** section shows, from 0 to 12. Until now it
was always five.

![The App shortcuts settings with the new field Recent chats in the sidebar set to 5](../../assets/screenshots/releases/ui-sidebar-recent-chats.png)

- With 0, the section shows only the **All chats** link.
- Existing installations keep five.

**Where:** **Admin → UI Customization → Start & apps page → Recent chats in the sidebar**
(**Admin → UI-Anpassung → Start- & Apps-Seite → Letzte Chats in der Seitenleiste**).
**Configure:** `ui.json` → `startPage.sidebarChatsCount` (default 5).
**Learn more:** [UI → Navigation sidebar](../../ui.md#navigation-sidebar)

## Sign-in: inside a frame, iHub signs in on its own with auto-redirect

**For:** admins · **Available:** on by default

When iHub runs in a frame of iFinder or a portal and the identity provider uses **Auto-redirect**,
iHub now opens the sign-in window by itself. Users no longer have to click **Sign in** first.

- Most browsers block a window that opens without a click. Then the sign-in screen stays as before,
  without an error, and the button still works.
- To let the window open on its own, allow pop-ups for the site that shows iHub. Use a browser site
  setting, or the `PopupsAllowedForUrls` policy in Chrome and Edge.
- iHub tries this at most once every five minutes in each browser tab.

**Learn more:** [Embed mode → Signing in inside a frame](../../embed-mode.md#signing-in-inside-a-frame)

## What's New: a large release opens with its highlights

**For:** admins · **Available:** on by default

**Admin → What's New** now shows a release's highlights in a panel above the breaking changes. You
see the most important changes of a large release first, in plain words, and each one links to
its entry. **Highlights** is also the first link under **In this release**.

![The Highlights panel of release 5.7.1: five changes in plain words, each with a link](../../assets/screenshots/releases/admin-whats-new-highlights.png)

The summary is not counted as a feature, so **New & improved** shows one entry less than before.

**Learn more:** [Admin UI → What's New](../../admin-ui.md#whats-new)

## Documentation website: release notes for every version

**For:** admins · **Available:** on by default

The [documentation website](https://intrafind.github.io/ihub-apps/) now has a **Release notes**
part with one page for each release. You can read what a version changes before you install it,
and send a colleague a link to one entry. Each page opens with the highlights, then shows the
breaking changes, new and improved features, and fixes, as **Admin → What's New** does.

![The release notes of version 5.7.1 on the documentation website, with the list of releases on the left](../../assets/screenshots/releases/docs-site-release-notes.png)

Screenshots on the website now show once, and you can click one to enlarge it.
