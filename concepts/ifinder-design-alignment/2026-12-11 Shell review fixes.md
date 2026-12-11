# Shell review fixes (PR #4242)

Follow-up to the app shell (rail, area panel, content) after the automated review of the draft PR.
Each rule below is now pinned by a unit test; keep it when changing the shell.

## Rules

| Rule | Code | Test |
| --- | --- | --- |
| Hosted mode (`embed=true&mode=family`, no rail): the Admin panel starts with **Home** and **Chat** rows, the way back out of the admin. | `shell/AdminPanel.jsx` (`withRailLinks`), `shell/AreaLinks.jsx` | `chat-panel-recents.test.jsx` ("the Admin panel without the rail") |
| Hosted mode, `/admin` without admin rights: the Chat panel instead of no panel. | `shell/areas.js` `shellPlan` | `shell-areas.test.jsx` |
| The home page ranks the Apps card and picks the chat input's app by the favourites read **once per visit**. A star changes only the star. `AppChatStarter` is keyed by the app id. | `features/apps/pages/StartPage.jsx` | `start-page-cards.test.jsx` |
| F6 does nothing while a modal dialog (`aria-modal="true"`) is open. The shell's own phone drawer (`data-shell-drawer`) is not such a dialog. | `hooks/useRegionCycle.js`, `utils/openModal.js` | `region-cycle.test.jsx` |
| The 768–1089 px overlay ignores Escape while a dialog is open (the dialog's Escape listener is on `window` and runs after the overlay's on `document`). | `shell/AppShell.jsx` | `app-shell.test.jsx` |
| Deleting a chat from the panel closes only the phone drawer (`onCloseDrawer`), never the overlay, so the dialog can return the focus into the panel. | `shell/ChatPanel.jsx`, `AppShell` `renderPanel(close, { closeDrawer })` | `app-shell.test.jsx`, `chat-panel-recents.test.jsx` |
| Every admin screen renders `<main id="admin-main-content">` (`AdminMain`): pages, loading, access screen, and "not found" (an `admin/*` catch-all inside `AdminLayout`). | `features/admin/components/AdminMain.jsx`, `AdminLayout.jsx`, `App.jsx` | `admin-main-landmark.test.jsx` |
| The workspace pane folds the panel only when it is docked (≥ 1090 px); in the overlay range it does nothing and keeps the once-per-tab flag. | `shell/AppShell.jsx` (`isWideRef`) | `app-shell.test.jsx` ("the workspace pane") |

## Notes for whoever continues

- With the workflows admin page switched off, `/admin/workflows/:id/edit` is not the standalone editor any more:
  `Layout.jsx` checks `platformConfig.admin.pages.workflows` so the URL lands in the admin's "not found".
- `findOpenModal()` is the one place that decides "a dialog has the keyboard". Use it for any new
  document-level key handler of the shell.
