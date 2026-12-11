# Breaking Changes — Unreleased

## iHub 6: the IntraFind look is the standard for every install

**For:** admins · **Action:** recommended after upgrading, required if you use custom CSS

**Affects you if:** you upgrade an existing iHub. If you set custom CSS under **Admin → UI
Customization → Theme & styles → Custom CSS** (`customStyles.css`), read the steps below.

![Theme & styles of an install with custom CSS: Classic is chosen, and a note explains how to switch](../../assets/screenshots/releases/ihub6-classic-custom-css.png)

iHub now looks like iFinder: its colours, the Lato font and its shapes, in light mode, dark mode
and with enhanced contrast. Answers name the app and say *AI-generated*, are rated with thumbs, and
`+` and `/` open one menu. The upgrade adjusts your theme once:

- Shipped colours are removed, so the IntraFind colours show. Colours you changed stay and apply.
- A changed header colour becomes your primary colour, so your brand carries over.
- An install with custom CSS stays on **Classic**, the earlier look, unless an admin already chose
  a look. **Theme & styles → Look** says so and offers **Show custom CSS**.
- **Import iFinder theme** takes your iFinder colours into iHub. Inside iFinder, iHub takes
  iFinder's colours on its own.

**What to do:**

1. Open iHub in light and dark mode and check your colours.
2. With custom CSS, check it in the IntraFind look on a test install. Look for these rules:
   - colours on `header`, `.bg-indigo-*` or `.text-indigo-*`
   - `font-family` on `body` or `*`
   - `border-radius` or `box-shadow` on cards, buttons and inputs
   - global rules for `input` and `select`

   Then choose **Look → IntraFind** and save.
3. To keep stars for an app, choose **Admin → Apps → (app) → Response Feedback → Rating → Five
   stars**.
4. Remove `IHUB_FEATURES__INTRAFIND_LOOK` from your deployment. It has no effect any more.

**If you do nothing:** iHub shows the IntraFind look and thumbs. An install with custom CSS keeps
the Classic look until you switch.

**Learn more:** [Look](../../ui.md#look) · [iHub inside iFinder](../../embed-mode.md#ihub-inside-ifinder-hosted-mode-and-colours)

## Theme: the colours under Theme & styles now take effect

**For:** admins · **Action:** recommended after upgrading, only if you changed theme colours

**Affects you if:** a colour under **Admin → UI Customization → Theme & styles** differs from its
placeholder value, or **CSS Variables** lists an entry (`theme` in `ui.json`). If all colours still
have their shipped values, nothing changes for you.

Until now these colours had no visible effect, except in the theme preview. iHub now applies them
to buttons, links, selected items, the page, menus, dialogs and the text, in light and dark mode. Shipped values
still mean "not customised", so iHub keeps its standard look for them. The editor now warns when
text on your colours is hard to read.

**What to do:**

1. Open iHub in light and in dark mode and check your colours.
2. Fix any pair the editor marks as too low, for example with a lighter dark-mode primary colour.

3. If your custom CSS reads `var(--ih-primary)` or another `--ih-*` variable, change it to the
   matching `--if-*` token, such as `var(--if-primary)`. iHub now sends an `--ih-*` variable only
   for a colour you changed.
4. If **Theme & styles** marks a colour as invalid, such as `e30613` without `#`, correct it or
   clear it. iHub no longer saves the UI settings while a colour is invalid, even when you change
   something else, such as the site title.
5. If custom CSS uses one of your **CSS Variables** in dark mode, add the variable under the
   dark mode CSS variables as well. A variable now applies only in the mode you set it for. Keep
   the dark values you already have.

**If you do nothing:** your colours apply as you set them. Custom CSS that reads an `--ih-*`
variable for a colour with its shipped value gets no colour. You cannot save the UI settings until
you correct an invalid colour. A CSS variable you set only for light mode has no value in dark
mode.
**Learn more:** [UI Configuration](../../ui.md#theme-configuration)

## Theme: custom CSS now applies in the Outlook add-in, browser extension and Nextcloud

**For:** admins · **Action:** recommended after upgrading, only if you use custom CSS

**Affects you if:** **Admin → UI Customization → Theme & styles → Custom CSS** is not empty
(`customStyles.css` in `ui.json`) and you use the Outlook add-in, the browser extension or the
Nextcloud integration.

Until now only the web app loaded your custom CSS and theme colours. The Outlook add-in, the
browser extension and the Nextcloud sign-in page now load them too, so a rule written for the web
app can change them.

**What to do:**

1. Open the Outlook add-in, the browser extension and Nextcloud and check how they look.
2. Limit a rule with the surface marker: `html[data-surface='office'] .my-rule` applies only in
   the Outlook add-in, `html:not([data-surface='office']) .my-rule` everywhere else. The markers
   are `office`, `extension` and `nextcloud`.
3. If your custom CSS has a relative `url()`, such as `url(../uploads/assets/logo.png)`, write
   the path from the site root instead, with your path prefix if iHub runs under one:
   `url(/ihub/uploads/assets/logo.png)`. A relative path now starts at the page, not at
   `/api/theme.css`.

**If you do nothing:** your custom CSS applies on all these surfaces as written. An image with a
relative `url()` may not load.
**Learn more:** [UI Configuration](../../ui.md#css-variables-and-custom-css)

## Apps: app and workflow IDs with uppercase letters become lowercase

**For:** admins · **Action:** recommended after upgrading

**Affects you if:** an app or workflow ID has an uppercase letter, such as `MyApp`. You can check
with `grep -l '"id": *"[^"]*[A-Z]' contents/apps/*.json contents/workflows/*.json`.

Since 5.5.2 you could not save these apps and workflows in the admin pages, and they ran without
newer default settings. The upgrade now changes their IDs to lowercase, renames their files and
updates the configuration that names them. Links, chats and favorites that use the old case still
open the item. MCP tool names and A2A skill IDs follow the new case, such as `app__myapp`.

**What to do:**

1. Back up `contents/` before upgrading: the upgrade rewrites and renames files.
2. After upgrading, look for `Left the apps in` or `Left the workflows in` in the startup log.
   Such a warning names two items whose IDs differ only in case. Rename or delete one of them.

**If you do nothing:** a pair of such items stays unchanged and still cannot be saved.
**Learn more:** [Apps](../../apps.md#ids-with-uppercase-letters)

## Server: iHub needs Node.js 26 or later

**For:** operators · **Action:** required before upgrading, only if you run iHub from source

**Affects you if:** you start iHub with `npm start`, a systemd unit or another process manager on
a machine where you installed Node.js yourself. Check with `node --version`. The Docker image and
the standalone binaries bring their own Node.js, so nothing changes for you if you use them.

iHub now requires Node.js 26, the current long-term support line. Node.js 24 gets fixes later
than Node.js 26 and is no longer supported by iHub. There is no transition period.

**What to do:**

1. Install Node.js 26, for example with `nvm install 26`.
2. Point your service at it: a systemd unit or process manager may call a fixed path such as
   `/usr/bin/node`, which `nvm` does not replace. Run that path with `--version` and check that
   it prints v26.
3. Run `npm run install:all` again, then restart iHub.

**If you do nothing:** `npm install` warns with `EBADENGINE`, and building a standalone binary
stops with an error. iHub is no longer tested on Node.js 24, so it may fail at any later update.
**Learn more:** [Installation](../../INSTALLATION.md#prerequisites-installation)

## Server: workers in a container get a larger heap

**For:** operators · **Action:** none — behaviour changes

**Affects you if:** you run several workers in a container with a memory limit and do not set
`--max-old-space-size`, `--max-heap-size` or `--max-semi-space-size` yourself.

Node.js 26 reserves less memory for short-lived objects than Node.js 24. iHub now gives that
memory to each worker's heap instead: with a memory limit above 2 GiB, each worker gets 96 MB
more heap. The total memory a worker is planned with stays the same.

**Learn more:** [Scaling](../../scaling.md)
