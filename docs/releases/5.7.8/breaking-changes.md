# Breaking Changes — 5.7.8

## Personal apps: projects are switched on

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** iHub runs 5.7.6 or 5.7.7, and **Projects** is off under **Admin → Apps →
Personal apps → Settings**. Off is the default of these versions.

The upgrade switches **Projects** on for personal apps. Their authors can then link up to three
projects, and personal apps are offered on project pages. An app never gives anyone access to a
project: each person gets documents only from projects they may use themselves.

**What to do:** to keep personal apps without projects, switch **Projects** off again after the
upgrade.

**If you do nothing:** authors of personal apps can link projects, and their apps can be used
inside projects.
**Configure:** `platform.userApps.capabilities.projects` (default `true`).
**Learn more:** [Personal apps → What the app may use](../../personal-apps.md#what-the-app-may-use)

## Projects: new chats start in the start page's default chat app

**For:** admins · **Action:** none — behaviour changes

**Affects you if:** you set a **Default chat app** for the start page but no **Default app for
project chats**.

The start page's default chat app is now also the default app of project chats. On such an
installation, new project chats start in that app instead of the first app in the list.

For a new project chat, iHub tries the project's own default app, then **Default app for project
chats**, then the start page's **Default chat app**, then the first app that allows projects. It
skips an app the user cannot use or that does not allow projects. The start page's **Default chat
app** can now be chosen even when the start page hides the chat input.

**What to do:** nothing. To keep project chats off the start page's app, choose an app under
**Admin → Projects → Project settings → Default app for project chats**.

**If you do nothing:** new project chats start in the start page's default chat app (**Admin → UI
Customization → Start & apps page → Default chat app**).
**Learn more:** [Projects → Chats in a project](../../projects.md#chats-in-a-project)
