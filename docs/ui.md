---
description: "Every setting in ui.json: title, header, footer, start page, disclaimer and more."
audience: admin
type: reference
adminPage: /admin/ui
---

# UI Configuration

The UI configuration defines the appearance and behavior of the iHub Apps user interface. These settings are managed through the `config/ui.json` file.

## Basic Structure

The UI configuration contains the following top-level sections:

```json
{
  "title": {
    "en": "iHub Apps",
    "de": "KI-Hub Apps"
  },
  "header": {
    /* Header configuration */
  },
  "footer": {
    "enabled": true
    /* Footer configuration */
  },
  "disclaimer": {
    "enabled": true
    /* Disclaimer text */
  },
  "icons": {
    /* Icon overrides */
  },
  "appsList": {
    /* Apps list configuration */
  },
  "startPage": {
    /* Start page configuration */
  },
  "pages": {
    /* Static page content */
  }
}
```

## Title Configuration

The `title` property is the localized site title: the browser tab, chat exports and the sign-in screen.
The shipped value refers to the product name, so renaming the product once changes every place that
shows it:

```json
"title": {
  "en": "$t(product.name)",
  "de": "$t(product.name)"
}
```

`$t(product.name)` is the translation key `product.name`, which you change under **Admin →
Localization** (see [Localization](localization.md#the-product-name-and-tagline)). Write plain text per
language instead (`"de": "KI-Hub Apps"`) to give the site title its own wording. Edit it under **Admin →
UI Customization → Branding → Product name**. The PWA name (`pwa.name`) works the same way.

## Header Configuration

The `header` section controls the appearance and content of the application header:

```json
"header": {
  "defaultColor": "rgb(0, 53, 87)",
  "favicon": "/favicon.ico",
  "logo": {
    "url": "/logo-custom-2.png",
    "alt": {
      "en": "$t(product.name)",
      "de": "$t(product.name)"
    },
    "containerStyle": {
      "backgroundColor": "#fff",
      "borderBottomRightRadius": "8px",
      "justifyContent": "center",
      "padding": "0 8px"
    },
    "imageStyle": {
      "maxHeight": "80%"
    }
  },
  "links": [
    {
      "name": {
        "en": "Home",
        "de": "Startseite"
      },
      "url": "/"
    },
    // More navigation links...
  ],
  "languageSelector": {
    "enabled": true
  }
}
```

| Property                   | Type    | Description                                  |
| -------------------------- | ------- | -------------------------------------------- |
| `titleLight`               | Object  | Localized text for the light-weight part of the header title. Shipped as `"$t(product.nameShort)"` ("iHub") |
| `titleBold`                | Object  | Localized text for the bold part of the header title. Shipped as `" $t(product.nameAdditive)"` (" Apps") |
| `tagline`                  | Object  | Localized tagline displayed beneath the title (e.g., `"by IntraFind"`) |
| `defaultColor`             | String  | Background color of the classic top header (embedded contexts and `?sidebar=false`, see below) |
| `favicon`                  | String  | Path to the browser tab icon (favicon). Leave empty to use the built-in default. Configurable from the admin **UI Customization > Branding** tab |
| `logo.url`                 | String  | Path to the logo image                       |
| `logo.alt`                 | Object  | Localized alt text for the logo              |
| `logo.containerStyle`      | Object  | Optional inline style for the logo container |
| `logo.imageStyle`          | Object  | Optional inline style for the logo image     |
| `links`                    | Array   | Navigation links: external URLs in the rail, internal ones in the Chat panel (and all in the classic header where that is used). Optional `icon` per link |
| `languageSelector.enabled` | Boolean | Show the language selector (default: true)   |

The `titleLight` and `titleBold` fields split the application name into two typographic weights. `titleLight` renders in a lighter font weight while `titleBold` renders in a heavier weight, together forming the full brand name shown in the header. Example:

```json
"header": {
  "titleLight": { "en": "iHub", "de": "iHub" },
  "titleBold": { "en": " Apps", "de": " Apps" },
  "tagline": { "en": "by IntraFind", "de": "von IntraFind" }
}
```

## Navigation Sidebar

Every regular page, and the admin, uses the same frame: a 72 px **rail** on the left, then a
280 px **area panel** for the area you are in, then the page.

![The rail and the Chat panel on the home page](assets/screenshots/shell-home.png)

**The rail** shows, from top to bottom:

- the brand mark from `header.logo` (it leads to the home page),
- **Home**, **Chat**, **Projects**, **Scheduled tasks** and **Library**. Projects, scheduled tasks
  and the library appear only where their feature is on for the user. **Chat** returns to the
  last app or chat opened in this browser tab, else to **All chats**,
- the **family links**: every entry of `header.links` with an absolute URL (`https://…` or
  `mailto:`), such as a link to iFinder Search. They open in a new tab. An optional `icon` on a
  link sets its icon (default: a globe),
- at the bottom **Administration** (admins and content admins) and **Help** (full admins; it
  opens **Admin → Documentation**), **Notifications** (scheduled-task runs that finished while the user
  was away), the dark-mode switch, the language selector (`header.languageSelector.enabled`) and
  the account menu. **Enhanced contrast** stays in the account menu.

**The area panel** shows the content of the current area:

- **Chat** (also on Home, Projects, Library and the other pages): **New chat**, which leads to the
  [start page](#start-page-configuration), the **Create** button (+), a search over the user's apps
  and chats, the apps (favorites first, `startPage.sidebarAppsCount`), with
  [chat history](chat-persistence.md) on the recent chats grouped by **Today**, **Yesterday**,
  **Last 7 days** and **Older** (`startPage.sidebarChatsCount`, default 5) and **All chats**, and
  at the bottom the internal entries of `header.links` (FAQ, prompts, CMS pages). `/pages/*`
  links honour the page's `authRequired` / `allowedGroups`, and links to feature-gated routes
  disappear with the feature.
- **Administration**: the admin navigation with the admin search (Cmd+K / Ctrl+K).
- **Scheduled tasks** has no panel.

The **Create** button (+) lists what the user may create: **App** (a
[personal app](personal-apps.md), `/apps/new`), **Project**, **Skill** and **Prompt**, and
**Scheduled task** (`/tasks/new`). Each entry follows the rules of its own page, and the button is
hidden when no entry is left, for example for anonymous visitors.

The panel button (top right of the panel) hides the panel; **Show panel** at the top of the page
brings it back. The choice is remembered per panel (Chat, Administration) in the browser. Between
768 and 1089 px the panel is hidden by default and opens over the page; Escape or a click beside
it closes it. Below 768 px a top bar with a menu button opens the rail and the panel as a drawer.

Keyboard: the first Tab stop is **Skip to main content**. F6 and Shift+F6 move between the rail,
the panel and the page (on a chat page: the messages, the input and the workspace pane).

The classic top header (with `header.defaultColor`) is still used where the sidebar is not: in
Microsoft Teams, Office add-ins and Nextcloud, in iframes opened with `?header=false`, and when
the sidebar is switched off. These URL parameters are remembered in the browser (`localStorage`)
until they are passed again with another value:

| Parameter        | Effect                                                                 |
| ---------------- | ---------------------------------------------------------------------- |
| `?sidebar=false` | Use the classic top header instead of the sidebar (`?sidebar=true` resets) |
| `?header=false`  | Hide the header and the sidebar entirely — for embedding (`?header=true` resets) |
| `?footer=false`  | Hide the footer (`?footer=true` resets)                                |

A page that embeds iHub in an iframe should add `embed=true`: the parameters then apply to that tab
only and are not remembered, so people who open iHub directly are not affected. `embed=true` also
accepts `mode=light|dark|auto` and `language=en|de`. See
[Embedding iHub in Another Product](embed-mode.md).

## Footer Configuration

The `footer` section controls the appearance and content of the application footer:

```json
"footer": {
  "enabled": true,
  "text": {
    "en": "© 2025 iHub Apps. All rights reserved.",
    "de": "© 2025 KI-Hub Apps. Alle Rechte vorbehalten."
  },
  "links": [
    {
      "name": {
        "en": "Privacy Policy",
        "de": "Datenschutzerklärung"
      },
      "url": "/pages/privacy"
    },
    // More footer links...
  ]
}
```

| Property  | Type    | Description                                   |
| --------- | ------- | --------------------------------------------- |
| `enabled` | Boolean | Whether to display the footer (default: true) |
| `text`    | Object  | Localized copyright text for the footer       |
| `links`   | Array   | Navigation links for the footer               |

Setting `enabled` to `false` will completely remove the footer from all pages.

## Disclaimer Configuration

Edit the disclaimer under **Admin → Customization → Disclaimer**. The page has the welcome popup (title,
text, preview), the chat hint (text, link, preview) and the version. It saves on its own, so it never
overwrites the rest of `ui.json`.

The AI notice in the empty chat (`aiDisclosure.firstTurnNotice` in `platform.json`, see
[EU AI Act](ai-act.md)) is separate from this disclaimer: it is shown before the first message and then
disappears, while the disclaimer stays under the message box.

The `disclaimer` section defines the legal disclaimer shown to users:

```json
"disclaimer": {
  "enabled": true,
  "text": {
    "en": "Disclaimer text in English...",
    "de": "Disclaimer text in German..."
  },
  "version": "1.0",
  "updated": "2023-01-01",
  "hint": {
    "en": "Short hint text displayed below chat input...",
    "de": "Kurzer Hinweistext unter der Chat-Eingabe..."
  },
  "link": "/pages/disclaimer"
}
```

| Property  | Type    | Description                                                                      |
| --------- | ------- | -------------------------------------------------------------------------------- |
| `enabled` | Boolean | Whether to display the disclaimer (default: true)                                |
| `text`    | Object  | Localized disclaimer text shown in the disclaimer modal                          |
| `version` | String  | Version of the disclaimer                                                        |
| `updated` | String  | Date the disclaimer was last updated                                             |
| `hint`    | Object  | (Optional) Localized hint text shown below the chat input with info icon        |
| `link`    | String  | (Optional) URL or page path to open when the hint is clicked (e.g., /pages/disclaimer, https://example.com/disclaimer) |

Setting `enabled` to `false` will completely remove the disclaimer from the application.

**Version.** A browser remembers the `version` it confirmed. Raising the version (the **Show again to
everyone** button on the Disclaimer page) shows the popup to every visitor again at their next visit.
Browsers that confirmed before versions were remembered count as having seen the version configured
when they next load a page. `updated` is set when the wording or the version changes in the admin UI.

**Note:** If `link` is not provided, the hint will be displayed as non-clickable text. If `hint` is not provided, a default hint text will be shown.

## Error & Empty-State Messages

The `errorPages` section lets administrators customize the localized text shown on the
application's error and empty-state screens. This covers the generic error boundary, the HTTP
error pages (404 / 500 / 403 / 401), and the "no apps available" state on the apps list.

Every field is a localized object (`{ "en": "…", "de": "…", … }`) and is **optional**. When a
field is left empty or omitted, the screen falls back to the built-in translation — so behavior is
unchanged until you fill something in.

```json
"errorPages": {
  "generic": {
    "title": { "en": "Something went wrong", "de": "Etwas ist schiefgelaufen" },
    "description": {
      "en": "An unexpected error occurred in the application. The development team has been notified.",
      "de": "Ein unerwarteter Fehler ist in der Anwendung aufgetreten. Das Entwicklungsteam wurde benachrichtigt."
    }
  },
  "notFound": {
    "title": { "en": "Page Not Found", "de": "Seite nicht gefunden" },
    "message": { "en": "We couldn't find the page you're looking for.", "de": "Die gesuchte Seite konnte nicht gefunden werden." }
  },
  "serverError": {
    "title": { "en": "Server Error", "de": "Serverfehler" },
    "message": { "en": "Something went wrong on our end.", "de": "Auf unserer Seite ist etwas schiefgelaufen." },
    "subtitle": { "en": "Please try again later.", "de": "Bitte versuchen Sie es später erneut." }
  },
  "forbidden": {
    "title": { "en": "Forbidden", "de": "Zugriff verweigert" },
    "message": { "en": "Access to this resource is forbidden.", "de": "Der Zugriff auf diese Ressource ist nicht erlaubt." }
  },
  "unauthorized": {
    "title": { "en": "Unauthorized", "de": "Nicht autorisiert" },
    "message": { "en": "You don't have permission to access this page.", "de": "Sie haben keine Berechtigung, auf diese Seite zuzugreifen." }
  },
  "noApps": {
    "title": { "en": "No apps available from server", "de": "Keine Apps vom Server verfügbar" },
    "message": { "en": "Check if the server is running and returning data correctly.", "de": "Prüfen Sie, ob der Server läuft und Daten korrekt zurückgibt." }
  }
}
```

| Screen         | Fields                       | Where it appears                                                    |
| -------------- | ---------------------------- | ------------------------------------------------------------------ |
| `generic`      | `title`, `description`       | Application error boundary — shown when an unexpected error occurs  |
| `notFound`     | `title`, `message`           | 404 page                                                           |
| `serverError`  | `title`, `message`, `subtitle` | 500 page                                                         |
| `forbidden`    | `title`, `message`           | 403 page                                                           |
| `unauthorized` | `title`, `message`           | 401 page                                                           |
| `noApps`       | `title`, `message`           | Apps list, when the server returns no applications                 |

**Editing in the admin panel:** Go to **Admin → UI Customization → Error Pages**. Each screen has
its own group of fields, and every field uses the multi-language editor (add/remove languages,
auto-translate). Click **Save Changes** to apply — no restart is needed.

**Action buttons** (e.g. "Return Home", "Retry", "Go Back") are not part of `errorPages`; they
remain controlled by the application's bundled translations.

> [!NOTE]
> **Note on the generic error boundary:** because it renders above the UI-config provider (the
> provider itself may be what failed), the generic screen reads its text from a snapshot cached in
> the browser after the last successful config load. The first time a user visits after a config
> change, the generic screen may briefly use the bundled defaults until the new config is cached.

## Icons Configuration

The `icons` section allows overriding which icon is used for certain UI elements. Icon names can
be any built-in name from the `Icon` component or a custom SVG placed under `public/icons` (or the
directory specified by `VITE_ICON_BASE_URL`). See [Icons](icons.md) for the complete list of
built-in icons and instructions for adding custom SVGs.

```json
"icons": {
  "appsListLogo": "/uploads/assets/my-custom-logo.svg"
}
```

| Property       | Type   | Description                                                       |
| -------------- | ------ | ----------------------------------------------------------------- |
| `appsListLogo` | String | Icon identifier for the logo displayed on the apps list/home page |

> [!NOTE]
> Since 5.7 the chat shows no icon next to a message. `icons.assistantMessage` and
> `icons.userMessage` are still accepted in `ui.json`, but they have no effect. You can remove them.

Icon values accept two formats:

- **Short name** (e.g., `"apps-svg-logo"`) — resolves to `/icons/{name}.svg` via the `Icon` component. Custom SVGs can be placed under `public/icons/`.
- **Direct path or URL** (e.g., `"/uploads/assets/my-logo.svg"`) — used as-is. Upload icons via the Assets tab in the admin panel and paste the URL directly.

The `appsListLogo` can also be configured from the admin panel under **UI Customization > Start & apps page > Apps List Page**.

## Apps List Configuration

The `appsList` section controls the behavior and appearance of the apps browser at `/apps` — the full list with search, categories and sorting. The home page `/` is the [start page](#start-page-configuration), which links to the apps browser.

```json
"appsList": {
  "title": {
    "en": "AI Apps",
    "de": "KI-Anwendungen"
  },
  "subtitle": {
    "en": "Choose an application to start a conversation",
    "de": "Wählen Sie eine Anwendung, um ein Gespräch zu beginnen"
  },
  "search": {
    "enabled": true,
    "placeholder": {
      "en": "Search apps...",
      "de": "Apps suchen..."
    },
    "width": "w-full sm:w-2/3 lg:w-1/3"
  },
  "sort": {
    "enabled": true,
    "default": "relevance"
  }
}
```

| Property             | Type    | Description                                                                 |
| -------------------- | ------- | --------------------------------------------------------------------------- |
| `title`              | Object  | Localized title for the apps list page (overrides the translation value)    |
| `subtitle`           | Object  | Localized subtitle for the apps list page (overrides the translation value) |
| `search.enabled`     | Boolean | Enable or disable the search functionality (default: true)                  |
| `search.placeholder` | Object  | Localized placeholder text for the search input                             |
| `search.width`       | String  | CSS width classes for the search container (using Tailwind format)          |
| `sort.enabled`       | Boolean | Enable or disable client-side sorting (default: true)                       |
| `sort.default`       | String  | Default sorting mode: `relevance`, `nameAsc`, or `nameDesc`                 |

Setting `search.enabled` to `false` will completely remove the search functionality from the apps list page.

## App Categories

The `appsList.categories` section enables a category filter bar on the apps list page. Users can click a category to filter the visible apps. The `category` field in each app's JSON configuration must match one of the `id` values defined here.

```json
"appsList": {
  "categories": {
    "enabled": true,
    "showAll": true,
    "list": [
      {
        "id": "all",
        "name": { "en": "All", "de": "Alle" },
        "color": "#6B7280"
      },
      {
        "id": "coding",
        "name": { "en": "Coding", "de": "Programmierung" },
        "color": "#10B981"
      },
      {
        "id": "writing",
        "name": { "en": "Creative Writing", "de": "Kreatives Schreiben" },
        "color": "#F59E0B"
      },
      {
        "id": "business",
        "name": { "en": "Business", "de": "Geschäft" },
        "color": "#3B82F6"
      },
      {
        "id": "analysis",
        "name": { "en": "Analysis", "de": "Analyse" },
        "color": "#8B5CF6"
      },
      {
        "id": "communication",
        "name": { "en": "Communication", "de": "Kommunikation" },
        "color": "#EF4444"
      },
      {
        "id": "utility",
        "name": { "en": "Utility", "de": "Hilfsmittel" },
        "color": "#06B6D4"
      }
    ]
  }
}
```

| Property           | Type    | Description |
| ------------------ | ------- | ----------- |
| `enabled`          | Boolean | Show or hide the category filter bar (default: `true`). |
| `showAll`          | Boolean | Prepend an "All" button that shows every app regardless of category (default: `true`). |
| `list`             | Array   | Ordered list of category objects. |
| `list[].id`        | String  | Unique category identifier. Must match the `category` field in app configs. |
| `list[].name`      | Object  | Localized display name for the category button. |
| `list[].color`     | String  | Hex color used for the category badge and button accent. |

The same `categories` structure is also available under `promptsList.categories` for the prompts library. There the categories are offered as a "Category" dropdown in the library's filter bar: it always starts with "All categories" (so `showAll` has no effect), lists only categories that contain a prompt, and shows the selected category's `color` as a dot.

## Start Page Configuration

The start page at `/start` is a personalized landing view: a time-based greeting, the chat input
of a default app so users can start a conversation immediately, then starter cards: **Apps** (the
app shortcuts and **Browse all apps**), **Recent chats** (the five newest chats and **All chats**,
shown with [chat history](chat-persistence.md) on) and, when configured, **Search with iFinder**.
It is where `/` sends users by default, and where the Chat panel's **New chat** button always goes. Messages
typed on the start page open the app at `/apps/{appId}` and are sent right away; attachments
added on the start page are carried into the chat. The input follows the default app's model settings: the
model selector appears unless the app disables it, lists the models the current user may use
with that app, and shows the same "No models available" notice as the chat when the user's
groups permit none.

The input is the default app's real chat input, so its **+** menu offers the same per-chat
features the app itself offers — web search, the app's tools, the
image-generation settings and Magic Prompt — each shown only when the app (and the platform
feature flag) enables it. The toggles open in the state already chosen for that app in the
current session, and whatever is picked applies to the first message when it is sent in the app.
Where projects are on, its **Project** button picks projects for the new chat (see
[Projects](projects.md#using-a-project-in-any-chat)); they are attached when the chat opens.

![The start page: greeting, the default app's chat input, featured apps and recent chats](assets/screenshots/start-page.png)

The `startPage` section configures it. It can be edited under **Admin → UI Customization →
Start Page**; existing installations receive the defaults through a configuration migration.

![Admin → UI Customization → Start Page](assets/screenshots/admin-ui-start-page.png)

```json
"startPage": {
  "defaultPage": "start",
  "showDefaultApp": true,
  "showUserName": true,
  "defaultAppId": "chat",
  "title": {
    "en": "{{greeting}}, {{name}}!",
    "de": "{{greeting}}, {{name}}!"
  },
  "subtitle": {
    "en": "How can I help you today?",
    "de": "Wie kann ich Ihnen heute helfen?"
  },
  "appsMode": "order",
  "appsCount": 4,
  "sidebarAppsCount": 5,
  "sidebarChatsCount": 5,
  "featuredAppIds": ["chat", "translator"]
}
```

| Property           | Type    | Description                                                                                                                                                            |
| ------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defaultPage`      | String  | Which view `/` opens: `start` (default), `apps`, `page` or `app`. See [Choosing the home page](#choosing-the-home-page).                                                |
| `defaultPageId`    | String  | ID of the content page shown when `defaultPage` is `page`. Must be a key of the `pages` section.                                                                        |
| `defaultPageAppId` | String  | ID of the app opened when `defaultPage` is `app`.                                                                                                                       |
| `showDefaultApp`   | Boolean | Show the default app's chat input on the start page (default: `true`). When `false`, the page shows the greeting and the featured apps only.                            |
| `defaultAppId`     | String  | ID of the app whose chat input is shown. When unset — or when the current user cannot access that app — the first app the user can access is used instead.              |
| `showUserName`     | Boolean | Greet the user by name (default: `true`). When `false`, the heading is the time-based greeting alone. See [The heading](#the-heading).                                  |
| `title`            | Object  | Localized heading that replaces the built-in greeting. Supports the `{{greeting}}` and `{{name}}` placeholders. See [The heading](#the-heading).                        |
| `subtitle`         | Object  | Localized line shown under the greeting (overrides the translation value).                                                                                             |
| `appsMode`         | String  | How apps that are neither favorites nor default apps rank in both app-shortcut lists: `order` (default) or `recent`. See [App shortcuts](#app-shortcuts).               |
| `appsCount`        | Number  | How many apps the start-page grid shows (0–12, default `4`). `0` hides the grid.                                                                                        |
| `sidebarAppsCount` | Number  | How many apps the Chat panel's Apps section shows (0–12, default `5`). `0` hides the list.                                                                                 |
| `sidebarChatsCount` | Number | How many chats the Chat panel's Recents section shows (0–12, default `5`). `0` leaves only the **All chats** link. Applies when [chat history](chat-persistence.md) is on. |
| `featuredAppIds`   | Array   | Ids of the default apps, shown in this order right after each user's favorites. Empty by default.                                                                       |
| `searchCard`       | Object  | Optional. Shows the **Search with iFinder** card: `url` (an absolute `https://` URL, opened in a new tab) and an optional localized `description`. Without it there is no card. |

```json
"searchCard": {
  "url": "https://search.example.com/ifinder/",
  "description": { "en": "Find documents in iFinder.", "de": "Dokumente in iFinder finden." }
}
```

### App shortcuts

The start page's **Apps** card and the Chat panel's **Apps** section are the same list of shortcuts in two
places, so they share one ranking and one set of settings. The ranking is always:

1. **The user's favorites** — the apps they starred, which no configuration can push off the list.
2. **The default apps** — `featuredAppIds`, in exactly the order the array holds them.
3. **Everything else** — by `appsMode`: `order` uses each app's `order` field (see
   [Apps](apps.md)), `recent` puts each user's most recently used apps first, the same way the
   apps browser's *Relevance* sorting does.

Ties fall back to the app's localized name, so the lists never reshuffle between renders. Apps a
user may not access are filtered out before ranking, so a default app that is disabled or outside
the user's groups is simply skipped.

`appsCount` and `sidebarAppsCount` then cut the ranked list to length; because they are separate,
the start page can show a long list while the Chat panel stays short. Setting either to `0` hides
that list.

Two related settings live elsewhere:

- **The order of the apps themselves** is edited in **Admin → Apps → Reorder** — drag a row or use
  the up/down arrows, then **Save order**. That writes each app's `order` field, so it also
  changes the apps browser. All apps are always listed there, so search and filters do not apply
  while reordering.
- **The default chat app** (`defaultAppId`, the chat input on the start page) is separate from the
  default apps above. When it is unset, the top-ranked chat app is used — favorites first, then
  the default apps, then `order`. `appsMode` deliberately does not apply here: with `recent`, the
  chat input would change app every time the user opened a different one.
- **Project chats use it too.** A chat in a project starts in the project's own default app, else
  in **Admin → Projects → Project settings → Default app for project chats**
  (`platform.projects.defaultAppId`), else in this `defaultAppId`, if the app allows projects and
  the user may use it. Set it here once, leave the project-chat default empty, and the start page
  and every project without a default of its own start in the same app. Only an explicitly
  set `defaultAppId` carries over; the automatic ranking does not. It applies even when
  `showDefaultApp` is `false`.

### The heading

By default the heading is the greeting for the time of day plus the user's name — "Good morning,
Ada!". The name comes from the identity provider: `user.name`, or the local part of the email
address when there is no name. Anonymous visitors are always greeted without one.

Not every directory delivers a presentable name — some hand over an id, a login or an empty
field. Two settings cover that:

- **`showUserName: false`** drops the name, leaving "Good morning!". Nothing else changes, and
  the greeting stays translated for every UI language.
- **`title`** replaces the heading with your own text, per language. Two placeholders are
  available: `{{greeting}}` for the greeting of the time of day ("Good morning") and `{{name}}`
  for the user's name. Anything else in the field is shown verbatim, so a fixed message such as
  `"Welcome to the AI Hub"` works as well.

When there is no name to show — an anonymous visitor, a missing name, or `showUserName: false` —
a `{{name}}` placeholder is dropped together with the separator in front of it, so
`"{{greeting}}, {{name}}!"` reads "Good morning!" rather than "Good morning, !". A `title` that
renders empty (a blank field, or only a `{{name}}` the user does not have) falls back to the
built-in greeting, so the page is never left without a heading.

Leave `title` unset to use the bundled greeting translations, which cover every UI language; a
configured `title` only covers the languages you write into it (other languages fall back to
`en`, as everywhere else).

### Choosing the home page

`/` is a pointer, not a page of its own: it redirects to one of the views below — after signing
in, and whenever a user clicks the logo. `defaultPage` picks which. Every view keeps its own
route either way, so the URL bar, the rail's active item, the document title and bookmarks
always agree with what is on screen.

| Value   | `/` opens                           | Route         |
| ------- | ----------------------------------- | ------------- |
| `start` | The personalized start page         | `/start`      |
| `apps`  | The apps browser                    | `/apps`       |
| `page`  | The content page in `defaultPageId` | `/pages/{id}` |
| `app`   | The app in `defaultPageAppId`       | `/apps/{id}`  |

```json
"startPage": {
  "defaultPage": "page",
  "defaultPageId": "welcome"
}
```

Notes:

- **The start page stays reachable.** `/start` renders it whatever `defaultPage` is set to, and
  the Chat panel's *New chat* button always links there.
- **Access still applies.** A content page with `authRequired` or `allowedGroups`, or an app a
  user's groups do not permit, shows the usual access-denied screen. Pick a target everyone who
  reaches `/` can open.
- **A missing target is not a dead end.** When `defaultPage` is `page` or `app` but the matching
  id is unset, `/` falls back to `/start`.

## Prompts List Configuration

The `promptsList` section controls sorting behavior of the prompts library:

```json
"promptsList": {
  "sort": {
    "enabled": true,
    "default": "relevance"
  }
}
```

| Property       | Type    | Description                                                 |
| -------------- | ------- | ----------------------------------------------------------- |
| `sort.enabled` | Boolean | Enable or disable client-side sorting (default: true)       |
| `sort.default` | String  | Default sorting mode: `relevance`, `nameAsc`, or `nameDesc` |

## Static Pages

The `pages` section contains content for static pages that can be accessed through the application:

```json
"pages": {
  "privacy": {
    "title": {
      "en": "Privacy Policy",
      "de": "Datenschutzerklärung"
    },
    "content": {
      "en": "# Privacy Policy\n\n**Last Updated: April 9, 2025**\n\n...",
      "de": "# Datenschutzerklärung\n\n**Zuletzt aktualisiert: 9. April 2025**\n\n..."
    }
  },
  // More static pages...
}
```

Each page has:

- A localized `title`
- Localized `content` in Markdown format
- `authRequired` (optional): Require authentication to view the page
- `allowedGroups` (optional): Array of group IDs allowed to view the page. Use `'*'` to allow all groups (default if omitted). Groups are defined in `contents/config/groups.json`.

## URL Routing

Static pages can be accessed through URL routes using the pattern `/pages/{pageId}`, where `{pageId}` corresponds to the key in the `pages` object (e.g., `/pages/privacy` for the privacy policy).

Navigation links pointing to pages are automatically hidden if the current user does not meet the `authRequired` or `allowedGroups` restrictions.
These settings can also be managed via the admin interface at `/admin/pages`.

The main user-facing routes are:

| Route           | Page                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------- |
| `/`             | [Start page](#start-page-configuration)                                                     |
| `/apps`         | Apps browser ([`appsList`](#apps-list-configuration))                                       |
| `/apps/{appId}` | Chat with an app                                                                            |
| `/apps/{appId}/c/{chatId}` | Reopen a stored chat with an app — kept, or a temporary one of the viewer's       |
| `/prompts`      | Prompts library (`promptsList`, feature flag `promptsLibrary`)                              |
| `/pages/{id}`   | Static pages                                                                                |
| `/chats`        | Chat history — requires the Chat History feature (`chatPersistence`, off by default); see [Chat Persistence](chat-persistence.md) |

## Theme Configuration

The `theme` section sets the colours of the whole interface: buttons, links, selected items, page and text. You edit it under **Admin → UI Customization → Theme & styles**. Changes apply on the next page load, in the web app, the Outlook add-in, the browser extension and the Nextcloud embed.

```json
"theme": {
  "primaryColor": "#4f46e5",
  "primaryDark": "#4338ca",
  "accentColor": "#10b981",
  "backgroundColor": "#f5f7f8",
  "surfaceColor": "#ffffff",
  "textColor": "#1a1a2e",
  "textMutedColor": "#6b7280",
  "darkMode": {
    "primaryColor": "#4f46e5",
    "backgroundColor": "#1a1a2e",
    "surfaceColor": "#16213e",
    "textColor": "#f5f5f5",
    "textMutedColor": "#a0a0a0"
  }
}
```

The values above are the values iHub ships with. **A shipped value means "not customised"**: iHub then shows its standard look, which is not exactly these values (the standard page is white, for example). Only a value you change takes effect. To go back to the standard look, set the value back to the shipped one or remove the key.

| Property | Changes |
| -------- | ------- |
| `primaryColor` | Buttons, links, selected items, focus rings and every lighter or darker shade of them. iHub derives the shades from this one colour. |
| `primaryDark` | The hover colour of buttons. Without it, iHub darkens `primaryColor`. |
| `accentColor` | The secondary colour (`--if-secondary`). Few screens use it today. |
| `backgroundColor` | The page background. |
| `surfaceColor` | Menus, dialogs, search and notifications. iHub derives the fills, input fields and borders on them from this colour and `textColor`. |
| `textColor` | Body text on the page and on the surfaces. Set it together with `backgroundColor` and `surfaceColor`, so text stays readable. |
| `textMutedColor` | Secondary text, such as descriptions and hints. |
| `darkMode` | The same keys for dark mode. |

In dark mode, a key you do not set in `darkMode` works like this:

- `primaryColor`, `primaryDark` and `accentColor` use the light value.
- `backgroundColor`, `surfaceColor`, `textColor` and `textMutedColor` use the standard dark look, so a light page colour never appears in dark mode.

Enter CSS colours, such as `#e30613`, `rgb(227 6 19)` or `oklch(58% 0.23 28)`. iHub refuses to save a value that is not a colour, such as `e30613` without `#`.

### Look

At the top of **Theme & styles**, **Look** chooses how iHub looks:

- **IntraFind**: the colours, font (Lato) and shapes of iFinder.
- **Classic**: the colours and font of earlier versions.

The chat page is the same in both looks: answers have a header and a toolbar, `+` and `/` open one menu, and the chat has the same header.

Each choice shows a light and a dark strip with its colours. Your own colours (`primaryColor` and the others) apply to both looks. Save the page to apply the choice.

```json
"theme": {
  "look": "intrafind"
}
```

`theme.look` is `intrafind` or `classic`. Without the key, iHub uses IntraFind; the shipped `ui.json` has no key.

Since iHub 6, IntraFind is the standard look. An install that had custom CSS (`customStyles.css`) and no chosen look before the upgrade starts on **Classic**, because its CSS was written for it (`theme.lookSetBy: "migration"`). CSS that holds only comments does not count. **Look** then shows a note with **Show custom CSS**, until you pick a look. Check your CSS in both looks, because the chat page changed in Classic too. Then choose **IntraFind** and save, or keep **Classic**. What to check is listed in the [iHub 6 release note](releases/next/breaking-changes.md).

The upgrade reads custom CSS only from `ui.json`. If you set it only in the environment variable `IHUB_UI__CUSTOM_STYLES__CSS`, your install starts on IntraFind. To keep the earlier look, choose **Look → Classic** and save. The same applies if you used `IHUB_FEATURES__INTRAFIND_LOOK=false` to stay on Classic: that variable has no effect any more, and iHub logs a warning at startup while it is set.

In the IntraFind look, a colour field you have not changed shows the look's own colour, marked **From the IntraFind look**. A dark Primary, Primary dark or Accent without its own value shows your light colour, marked **From the light mode colour**. The shipped Classic values (such as `#4f46e5`) count as "not changed": installs before iHub 6 stored them, so the IntraFind look shows its own colour for them. If you type one of them, the field says so. To use that colour in the IntraFind look, pick a slightly different value, or choose the Classic look.

With the IntraFind look, every user also finds **Enhanced contrast** in the account menu and next to the light/dark switch at the bottom of the sidebar. It makes text and borders darker, the focus ring wider and links underlined. The choice is kept in the browser.

### Import your iFinder theme

If you changed iFinder's colours, you can take them into iHub, so both products look the same. You need your iFinder theme file: `custom-overrides.scss` from the theme project, or the compiled `custom.css`.

1. Open **Admin → UI Customization → Theme & styles** and select **Import iFinder theme**.
2. Paste the content of the file, or select **Upload file** (`.scss` or `.css`, at most 512 KB). Select **Check values**.
3. Check the result:
   - **Values iHub takes** lists each colour with a swatch, the iHub token it sets and the iFinder token it comes from.
   - **Skipped values** lists the iFinder values iHub refuses, with the reason. iHub refuses `url()`, braces, semicolons and anything that is not a colour, a length or an allowed font.
   - A warning lists colours that would make text, links, status messages, the focus ring or field borders hard to read. iHub keeps its own value for them, and the list marks them as not imported.
   - The **Preview** shows the result in light mode.
4. Select **Apply**, then **Save** the page.

iHub reads only the `--ifs-*` values in the `:root` block of the file and ignores everything else. A value such as `var(--ifs-grey-700)` is resolved from the file. iFinder has no dark mode, so dark mode keeps iHub's dark colours, derived from your primary colour.

Fonts: iHub accepts Lato, Inter, Arial, Helvetica and the generic families (`sans-serif`, …). iFinder's `LatoLatinWeb` counts as Lato.

To undo the import, select **Remove import** and save. To import a newer file, select **Import another iFinder theme**; it replaces the earlier import.

iHub stores the import as `theme.imported`:

```json
"theme": {
  "imported": {
    "source": "ifinder-file",
    "importedAt": "2026-12-11T10:00:00.000Z",
    "tokens": { "--if-primary": "hsla(205, 100%, 30%, 1)", "--if-fg": "hsla(214, 10%, 27%, 1)" }
  }
}
```

The server checks every token and its contrast again when you save. A refused token makes the save fail with an error that names it. The import applies in both looks. The iFinder tokens iHub reads, and the iHub tokens they set, are listed in [Design tokens](design-tokens.md#imported-ifinder-theme).

### Sync your colours from iFinder

**Sync from iFinder** appears only when the iFinder integration is set up (**Admin → Integrations**).

**For:** admins. With iFinder 6.10 or later, iHub can take your colours straight from iFinder and keep them current. You brand iFinder once, and iHub follows.

1. Open **Admin → UI Customization → Theme & styles**.
2. Under **Sync from iFinder**, turn on **Sync colours from iFinder**, then **Save** the page. iHub syncs right after saving.
3. To sync at once without changing anything, select **Sync now**.

iHub then syncs once a day. The box shows **Synced from iFinder on** with the time, and how many values are in use. If a sync fails, the box says why, and iHub keeps the colours of the last good sync. After a failed daily sync, iHub tries again after one hour. After three failures in a row for the same reason, it waits for the next daily sync instead, until a sync works or you select **Sync now**.

Good to know:

- iHub checks and maps the values exactly like an [imported theme file](#import-your-ifinder-theme). Your own `theme.*` colours still win.
- iFinder only gives its colours to a signed-in user. With the sync on, iHub signs in as the last admin whose **Sync now** or save worked, the same way as for iFinder search. A sync that iFinder refuses does not change who that is. The box names that admin. If that account is deleted, deactivated or no longer an admin, the daily sync stops until another admin syncs. Turning the sync off and saving removes the stored admin.
- The sync uses the SSL and proxy settings (**Admin → System → SSL**). For an iFinder with its own certificate authority, add its host to the SSL whitelist.
- Importing a theme file switches the sync off, so the sync does not replace the file's colours. To remove synced colours, turn the sync off, select **Remove synced colours** and save. Saving the page for any other change keeps the synced colours, even when another admin synced after you opened the page.

iHub stores the result as `theme.imported` with `"source": "ifinder-sync"` and the status in `theme.sync` (`enabled`, `lastSyncedAt`, `lastAttemptAt`, `lastStatus`, `lastReason`). Only `enabled` is yours to set; the server writes the rest. The API is `GET /api/admin/ui/theme/ifinder-sync` and `POST /api/admin/ui/theme/_sync-from-ifinder`. A full save (`POST /api/admin/ui/config`) removes a stored import only when it sends `"imported": null` in `theme`; a save without `theme.imported` keeps synced colours.

### Check the contrast

Under the colours, **Theme & styles** shows the text contrast in light and dark mode: white text on the primary colour, primary-coloured text on the page, and your text colour on your surface colour. In dark mode, iHub uses a lighter shade of the primary colour for text. A pair below 4.5:1 gets a warning, because people cannot read it well (WCAG 2.2 AA). If the dark-mode text is too dark, set a lighter `darkMode.primaryColor`. If you set a dark `surfaceColor`, set a light `textColor` too. A pair with a `color()` value, such as `color(display-p3 1 0 0)`, is listed as **Not checked**. The check uses your `cssVariables` overrides of the theme colours, such as `ih-primary`. An override that points to another variable, such as `var(--brand)`, is listed as **Not checked**, because only the browser knows its value.

### CSS variables and custom CSS

**Theme & styles → CSS Variables** (`theme.cssVariables`, `theme.darkMode.cssVariables`) sets any design token directly, for example `if-focus` for the focus ring or `if-link` for links. These values always win over `theme.*` colours. `theme.cssVariables` applies in light mode only and `theme.darkMode.cssVariables` in dark mode only, so set a variable in both when it should apply in both. The token names are listed in [Design tokens](design-tokens.md). To change the primary colour, use **Primary Color**: it moves every shade, in both modes.

Custom CSS that reads `var(--ih-primary)` or another `--ih-*` variable gets nothing while the colour has its shipped value. Read the `--if-*` tokens instead, such as `var(--if-primary)`: they always exist.

**Theme & styles → Custom CSS** (`customStyles.css`) is added as the last stylesheet of every page, including the Outlook add-in, the browser extension and the Nextcloud embed. To limit a rule to one of them, start the selector with `[data-surface='office']`, `[data-surface='extension']` or `[data-surface='nextcloud']`.

Which value wins, from weakest to strongest:

1. iHub's standard look.
2. An imported iFinder theme (`theme.imported`).
3. The `theme.*` colours you changed. If you set your own primary colour, the imported primary colour and its hover and pressed colours do not apply.
4. `theme.cssVariables` and `theme.darkMode.cssVariables`.

## Diagram Colors

Diagrams in chat responses are drawn with [Mermaid](https://mermaid.js.org/) in its default theme. The `theme` colors above do not apply to them. There are two ways to give diagrams your own palette.

| Approach | Scope | Covers | Depends on the model |
| -------- | ----- | ------ | -------------------- |
| [Theme settings in the diagram](#theme-settings-in-the-diagram) | One app | Every diagram type | Yes |
| [Custom CSS](#custom-css-for-diagrams) | All apps | Flowcharts, sequence diagrams, pie charts | No |

### Theme settings in the diagram

Mermaid reads theme settings from a front-matter block at the top of a diagram. Tell the model in the app's system prompt to start every diagram with it, for example:

````text
Begin every ```mermaid code block with exactly this header, then the diagram:
---
config:
  theme: base
  themeVariables:
    primaryColor: "#E30613"
    primaryTextColor: "#FFFFFF"
    primaryBorderColor: "#B0050F"
    lineColor: "#003366"
    secondaryColor: "#F2F2F2"
    tertiaryColor: "#FFFFFF"
    fontFamily: "Arial, sans-serif"
    pie1: "#E30613"
    pie2: "#003366"
    pie3: "#7F7F7F"
---
````

- `theme: base` is required. It is the only Mermaid theme whose colors can be changed.
- `primaryColor`, `primaryTextColor` and `primaryBorderColor` style nodes, `lineColor` styles connections, and `pie1` to `pie12` set the pie chart slices in order. The full list of variables is in the [Mermaid theming guide](https://mermaid.js.org/config/theming.html).
- The older directive form, `%%{init: {'theme': 'base', 'themeVariables': {...}}}%%` on the first line, works as well.
- The palette only appears when the model copies the header, so keep the instruction explicit.

### Custom CSS for diagrams

CSS entered under **Admin → UI Customization → Theme & styles → Custom CSS** (stored as `customStyles.css` in `ui.json`) is loaded on every page, so it recolors diagrams in all apps regardless of what the model writes. Mermaid embeds its own styles in each diagram, so every rule needs `!important`:

```css
/* Flowcharts: nodes, labels, connections, arrowheads */
.mermaid-svg-container .node rect,
.mermaid-svg-container .node circle,
.mermaid-svg-container .node ellipse,
.mermaid-svg-container .node polygon,
.mermaid-svg-container .node path {
  fill: #E30613 !important;
  stroke: #B0050F !important;
}
.mermaid-svg-container .nodeLabel {
  color: #FFFFFF !important;
}
.mermaid-svg-container .flowchart-link {
  stroke: #003366 !important;
}
.mermaid-svg-container .marker {
  fill: #003366 !important;
  stroke: #003366 !important;
}

/* Sequence diagrams: participants */
.mermaid-svg-container rect.actor {
  fill: #E30613 !important;
  stroke: #B0050F !important;
}
.mermaid-svg-container text.actor,
.mermaid-svg-container text.actor > tspan {
  fill: #FFFFFF !important;
  stroke: none !important;
}

/* Pie charts: slice n and legend entry n+1 share a color */
.mermaid-svg-container .legend rect {
  stroke: none !important;
}
.mermaid-svg-container .pieCircle:nth-of-type(1),
.mermaid-svg-container .legend:nth-of-type(2) rect {
  fill: #E30613 !important;
}
.mermaid-svg-container .pieCircle:nth-of-type(2),
.mermaid-svg-container .legend:nth-of-type(3) rect {
  fill: #003366 !important;
}
.mermaid-svg-container .pieCircle:nth-of-type(3),
.mermaid-svg-container .legend:nth-of-type(4) rect {
  fill: #7F7F7F !important;
}
```

- Pie chart colors are assigned by position. For more slices, add a rule pairing `.pieCircle:nth-of-type(4)` with `.legend:nth-of-type(5) rect`, and so on.
- The selectors cover flowcharts, sequence diagrams and pie charts. Other diagram types keep their default colors unless you add rules for them; theme settings in the diagram are simpler there.
- The selectors follow Mermaid's generated markup, which can change between Mermaid versions. Check your diagrams after upgrading iHub.
- Where both approaches are used, the CSS wins for the elements it targets.

## PWA Configuration

The `pwa` section controls Progressive Web App metadata. When `enabled` is `true`, the application can be installed as a standalone desktop or mobile app through the browser's "Add to Home Screen" / "Install" prompt.

```json
"pwa": {
  "enabled": false,
  "name": "iHub Apps",
  "shortName": "iHub",
  "description": "AI-powered applications platform",
  "themeColor": "#003557",
  "backgroundColor": "#ffffff",
  "display": "standalone",
  "icons": {
    "icon192": "/icons/icon-192.png",
    "icon512": "/icons/icon-512.png",
    "iconApple": "/icons/icon-192.png"
  }
}
```

| Property | Type | Description |
| -------- | ---- | ----------- |
| `enabled` | Boolean | Enable PWA support and the web app manifest. Defaults to `false`. |
| `name` | String | Full application name shown during installation. |
| `shortName` | String | Short name shown on the home screen icon label (max ~12 characters recommended). |
| `description` | String | Brief description of the application. |
| `themeColor` | String | Browser chrome color shown on mobile (address bar, status bar). |
| `backgroundColor` | String | Splash screen background color shown before the app loads. |
| `display` | String | Display mode: `standalone` (no browser UI), `fullscreen`, `minimal-ui`, or `browser`. |
| `icons.icon192` | String | Path to the 192×192 PNG icon. |
| `icons.icon512` | String | Path to the 512×512 PNG icon. |
| `icons.iconApple` | String | Path to the Apple Touch icon (180×180 recommended). |

To enable PWA support:

1. Set `pwa.enabled` to `true`.
2. Place your icon files in the `public/icons/` directory.
3. Update the icon paths to match your files.
4. Save the configuration. The web app manifest is served automatically at `/manifest.json`.
