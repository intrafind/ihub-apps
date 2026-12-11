# Features — Unreleased

## Navigation: a new rail on the left and starter cards on the home page

**For:** users · **Available:** on by default

A new navigation shows the same frame on every page, also in the admin. A narrow bar on the left
takes you to Home, Chat, Projects, Scheduled tasks and Library. Next to it, a panel lists New chat,
your apps and your recent chats by day. The home page now shows cards for your apps and your recent
chats. Every app list uses the same card.

![The new navigation with the rail, the Chat panel and the starter cards](../../assets/screenshots/releases/navigation-rail-home.png)

- Hide the panel with its button and bring it back with **Show panel**; iHub remembers the choice.
- On a phone, the ☰ button opens the bar and the panel.
- **F6** moves between the bar, the panel and the page.

**Learn more:** [User guide](../../user-guide.md#finding-your-way-around)

## Embed: iHub inside iFinder follows iFinder's colours and keeps its chat panel

**For:** admins · **Available:** on by default, with iFinder 6.10 or later

iHub inside iFinder now looks like part of iFinder. It shows iFinder's colours, font and Enhanced
Accessibility setting, and follows every change of iFinder's styling without a reload. People also
keep iHub's chat panel there, so they reach New chat, their apps and their recent chats again.

- iHub takes colours only from the sites under **Admin → Integrations → iHub in another site**.
- If a colour would make text hard to read, iHub keeps its own colour for that part.
- To keep iHub's own colours, switch off **Take the colours of the site that shows iHub**
  (`embedAuth.hostTheme`).

**Learn more:** [iHub inside iFinder](../../embed-mode.md#ihub-inside-ifinder-hosted-mode-and-colours)

## Outlook add-in: the bundled Office.js copy now gets updates

**For:** admins · **Available:** on by default

If you set **Admin → Office Integration → Office.js Source** to **Bundled copy**, the Outlook add-in
now uses a current version of Microsoft's Office JavaScript library. Before, the bundled copy was
frozen at an old version and never received fixes.

- iHub now builds the Outlook part of Microsoft's library into the add-in. It still needs no
  network access, and it is updated with every iHub release.
- The iHub download is about 85 MB smaller, because the old full copy is no longer included.
- The other Office.js sources work as before.

**Learn more:** [Outlook add-in](../../outlook-add-in.md#networks-that-block-microsofts-cdn)

## Navigation: header links move to the rail and the Chat panel

**For:** admins · **Available:** on by default

The links you set under **Admin → UI Customization → Navigation** (`header.links`) now appear in
two places. Links to other sites, such as iFinder Search, sit in the bar on the left and open in a
new tab. Links inside iHub, such as the FAQ, sit at the bottom of the Chat panel. You do not have to
change anything.

- The admin navigation is now the panel of the **Administration** item in the bar.
- To show a **Search with iFinder** card on the home page, set `startPage.searchCard.url` in
  `ui.json` to the address of your iFinder Search.
- Language and dark mode now sit at the bottom of the bar.

**Learn more:** [UI Configuration → Navigation](../../ui.md#navigation-sidebar)

## UI: iHub takes its colours from iFinder and keeps them current

**For:** admins · **Available:** on by default, with iFinder 6.10 or later

You brand iFinder once, and iHub follows. iHub fetches your colours from iFinder when you select
**Sync now**, when you save with the sync on, and once a day. They apply at once, without a Save.

![Sync from iFinder in Theme & styles, with the time of the last sync](../../assets/screenshots/releases/ui-sync-colours-from-ifinder.png)

- The box shows when iHub last synced and how many values are in use.
- If iFinder cannot be reached, the box says why, and iHub keeps the colours of the last sync.
- The box appears only when the iFinder integration is set up under **Admin → Integrations**.

**Where:** **Admin → UI Customization → Theme & styles → Sync from iFinder** (**Admin →
UI-Anpassung → …**).
**Learn more:** [Sync your colours from iFinder](../../ui.md#sync-your-colours-from-ifinder)

## Deployment: switch features on or off with environment variables

**For:** operators · **Available:** on by default

You can now switch a feature on or off for a deployment with an environment variable, for example
`IHUB_FEATURES__TOOLS=false`. The variable wins over **Admin → Features**, so a Docker or
Kubernetes setup keeps the same features after every restart.

- Write the feature id in upper case with underscores. Use `true` or `false` (also `1`/`0`,
  `on`/`off`, `yes`/`no`); iHub ignores any other value and logs a warning.
- **Admin → Features** shows such a feature with the label **Set by the server**, and its switch
  cannot be changed there.

**Learn more:** [Environment variables](../../environment-variables.md#features)
