# S6b PR 1: dialog groundwork (handover)

**Date:** 2026-12-03 · **Plan:** section 5.2 S6b "PR 1, groundwork", 6.6, 6.9;
[frontend.md](frontend.md) F1, 1.8, 1.9, 1.13; K14, K15.

This PR prepares the existing project dialogs for the iFinder browser. It adds no iFinder feature.
No existing tab uses the new layout hooks yet, so nothing changes on screen except keyboard
behaviour, focus rings, the preview's document text region, the pending segment of the usage bar
and the "Already linked / Already added" label. This note tells the next person (S6b PR 2, S6c)
what is there, how to use it, which test covers what, and how to run the tests.

## What is in place

| Piece | Where | How to use it |
| --- | --- | --- |
| Tab keyboard pattern | `AddProjectItemDialog.jsx`, rules in `utils/itemDialogLayout.js` (`nextItemDialogTab`) | Nothing to do. Only the selected tab has `tabIndex=0` and has focus when the dialog opens (`initialFocusRef`); ←/→/Home/End select and focus, starting from the tab the key was pressed on; **every tab is a stop, disabled ones included** (they keep `aria-disabled="true"` and show their `DisabledTabNotice`). One `role="tabpanel"` (`#add-project-item-tabpanel`) labelled by the selected tab; it gets `tabIndex=0` while it holds nothing focusable (a disabled tab, "nothing to add"). Tab buttons carry the `AdminTabs` focus ring. |
| `initialTab` | `AddProjectItemDialog` prop | Pass a tab id, e.g. `initialTab="ifinder"` for the empty-project tile in S6c. Read once at mount; while the kinds are still loading the first usable tab shows, and the dialog switches to `initialTab` when it appears (until the user picks another tab). Unknown ids leave the first usable tab open. |
| Wide sheet | `itemDialogModalSizing(tab)` in `utils/itemDialogLayout.js` | Give the tab `wide: true` in `ITEM_DIALOG_TABS` (`utils/projectItems.js`). While the tab is usable, the Modal gets `max-w-6xl`, `max-h-[88vh] h-[88vh]`, overlay `p-0 sm:p-4` and panel `max-sm:h-full max-sm:max-h-none max-sm:rounded-none`; the tab panel gets `flex-1` so the tab can scroll inside. A disabled wide tab keeps the ordinary size. The shared `Modal` already had all four class props. |
| Usage ownership | `itemDialogTabOwnsUsage(tab)` in `utils/itemDialogLayout.js` | Give the tab `ownsUsage: true` in `ITEM_DIALOG_TABS` next to `wide`. While that tab is usable the dialog shows **no** usage bar of its own; the browser renders `ProjectUsageBar pending={n}` in its own footer (mockups screens 2–4, 7). |
| Compact header | `hooks/useItemDialogTabLayout.js`, prop `onCompactChange(boolean)` | Every tab receives it. `true` turns the title and the tabs into one 44 px row (`h-11`, title truncated, tabs in one row). Compact touches only those two: for a tab without `ownsUsage` the dialog's usage bar sits in a strip right under the row (`data-testid="add-item-compact-usage"`). Padding animates only under `motion-safe`. The browser should call it when its tab is active and `(max-height: 819px)` matches, or after the first search (frontend.md 1.13). |
| Unsaved input | same hook, prop `onDirtyChange(isDirty, { title, message } = {})` | `true` arms the `Modal` discard question: Escape and `requestClose` ask first, a backdrop click does nothing. `title` gives "What you entered in "{title}" will be lost."; `message` replaces that sentence altogether (S6c: "Discard 12 selected documents?"; `Modal` prop `dirtyMessage`, rendered as plain text). Report `false` after the add succeeded or the selection was cleared. |
| Busy | prop `onBusyChange(boolean)` | Every tab receives it. While `true`, Escape, the backdrop and `requestClose` do nothing and no discard question is asked (`isDirty={layout.isDirty && !busy}`). |
| Close through the guard | prop `requestClose()` | Every tab receives it (from `Modal`'s children-as-function). The existing tabs' Cancel buttons call it; `onClose` stays for closing after a successful add. |
| Preview in the overlay stack | `DocumentPreviewModal.jsx` | Escape goes through `useOverlayStack`, so inside a `Modal` one Escape closes only the preview. It is `role="dialog"`, `aria-modal`, named by its `<h2>` title, traps Tab and gives focus back to the opener. A click inside the preview (panel or backdrop) does not bubble to the React parent. A backdrop element replaces the click-through outer div. |
| Document text region | `TextPassageViewer.jsx`, `PdfPassageViewer.jsx`, helpers in `documentPreview/utils/documentTextRegion.js` | The scroll container is `role="region"` "Document text", `tabIndex=0`, `aria-keyshortcuts="Enter Shift+Enter"`, inset focus ring. Viewers take a `regionRef` prop. The panel holds focus while loading; the region takes it once loaded. Enter / Shift+Enter (and the toolbar buttons, whose titles name the keys) step through highlights and announce "3 of 12" through `useAnnounce` (no new live region, K15). |
| Pending segment | `ProjectUsageBar` prop `pending`, math in `pendingQuotaState` and `quotaSegmentWidths` (`utils/projectView.js`) | `pending={12}` with 14 of 50 shows "14 + 12 of 50" and a hatched segment (stripes in `currentColor`, transparent gaps; `text-indigo-600 dark:text-indigo-300`, over the limit `text-red-600 dark:text-red-400`; `border-l-2` divider after a used segment). Over the limit the text also reads "(over the limit)" and the progress bar gets an `aria-valuetext` ("… limit 50 exceeded"). The two widths never sum above 100 %. |
| Status badge | `CheckableList` row prop `status` | A text pill for rows that cannot be chosen ("Already linked", "Already added"); `opacity-60` is gone. `muted` now only drops the hover. |
| Focus target after an add | `ProjectItemsSection.jsx` `#project-items-title` has `tabIndex={-1}` | S6c focuses it after the dialog closes on success (frontend.md 1.9). |
| Focus trap | `shared/hooks/useFocusTrap.js` `getFocusableElements` | Skips elements with a negative `tabIndex`, inside `[inert]` or `[hidden]`. Every `Modal`, `Drawer` and panel uses it; the trap wraps from the first / last *tabbable* element. |
| Chat source ⋮ menu | `AnswerSources.jsx` `ActionsMenu` | Choosing an entry focuses the ⋮ button first (as `DataTableKebabMenu`), so the preview returns focus there. On the phone sheet, when a dialog closes, the sheet's own trap returns focus to the control that opened the dialog, or to the sheet's Close button if that control has left the sheet meanwhile (`AnswerSources.jsx` `trapFocusRef`, since `fadb5b4`). |

## Decisions taken here

- **Decision (coordinator, 2026-12-03): APG tabs pattern — disabled tabs stay in the arrow-key
  walk; supersedes frontend.md F1's 'next enabled tab', which would remove keyboard access to the
  notice that mouse users get.**
- **Usage meter ownership (coordinator, 2026-12-03):** the dialog no longer keeps a usage strip at
  its foot. A tab that shows the usage itself declares `ownsUsage`; compact mode collapses only
  title and tabs.
- **Layout API is props, not context.** Each tab gets `onCompactChange`, `onDirtyChange`,
  `onBusyChange` and `requestClose` (typedef `ItemDialogTabLayoutProps` in
  `AddProjectItemDialog.jsx`). If the browser needs them deep in its tree, pass them down or wrap
  them in a context inside `features/ifinder-browser/`.
- **Reports belong to one tab.** Switching tabs forgets them; a late report from a tab that is no
  longer shown is ignored (`useItemDialogTabLayout`).
- **Preview initial focus:** the document text region, not the panel (axe
  `scrollable-region-focusable`); the panel only while loading or on an error.
- **New i18n keys** (en + de): `projects.usage.itemsPending`, `itemsPendingOf`,
  `itemsPendingOfOver`, `pendingValueText`, `pendingValueTextOver`;
  `documentPreview.documentText`, `previousMatchShortcut`, `nextMatchShortcut`.

## Criterion → test

| Criterion (F1 / plan 5.2 / coordinator decisions) | Test |
| --- | --- |
| → selects and focuses the next tab; one tab in the Tab order | `add-item-dialog-tabs.test.jsx`; e2e "the add dialog: kind tabs by keyboard…" |
| Home / End / wrap over every tab, disabled tab selected with `aria-disabled`, panel a Tab stop; modifier keys left alone; walk starts from the focused tab | `add-item-dialog-tabs.test.jsx` (incl. `nextItemDialogTab` table) |
| Disabled tab's notice reachable with Tab | `add-item-dialog-regression.test.jsx` "Given → onto a disabled tab…" |
| One `tabpanel` labelled by the selected tab, `aria-controls` | `add-item-dialog-tabs.test.jsx`; e2e |
| Tab from the tab list goes into the panel | `add-item-dialog-regression.test.jsx`; e2e |
| Shift+Tab stays inside the dialog (was D1) | `add-item-dialog-regression.test.jsx`; `use-focus-trap.test.jsx`; e2e "Shift+Tab from a tab other than the first…" |
| `initialTab` opens on the tab and focuses it (was D2); unknown id falls back | `add-item-dialog-tabs.test.jsx`; `add-item-dialog-regression.test.jsx` |
| Wide sheet only for usable `wide` tabs; ordinary tabs keep the classes of `origin/main` (tab buttons: plus the focus ring) | `add-item-dialog-tabs.test.jsx`; `add-item-dialog-regression.test.jsx`; e2e checks `max-w-3xl` |
| Compact header collapses title and tabs only; `ownsUsage` hides the dialog's bar; reduced motion | `add-item-dialog-tabs.test.jsx` |
| Dirty plumbing: Escape and `requestClose` ask, title or message, cleared on tab switch; busy suppresses both | `add-item-dialog-tabs.test.jsx` |
| Existing tabs: forms in the panel, Add, Cancel, Escape and backdrop close a clean dialog | `add-item-dialog-regression.test.jsx`; `project-page.test.jsx` (upload, link); `admin-project-edit-page.test.jsx` (text) |
| Preview inside a Modal: one Escape closes only the preview | `document-preview-escape.test.jsx` |
| Preview: `role="dialog"`, `aria-modal`, `<h2>` name, takes focus, gives it back | `document-preview-escape.test.jsx`; `document-preview-overlay-regression.test.jsx` |
| Preview: document text region, initial focus once loaded, Enter / Shift+Enter, announcement, key names in titles | `document-preview-overlay-regression.test.jsx`; `document-preview-text-region.test.jsx` (real `TextPassageViewer`) |
| Preview: backdrop click closes, click on the panel does not; neither bubbles to the parent | `document-preview-overlay-regression.test.jsx` |
| Two previews; preview over a dirty Modal, nested Modals, a Drawer | `document-preview-overlay-regression.test.jsx` |
| Preview traps Tab, also when opened inside a Modal | `document-preview-overlay-regression.test.jsx` |
| Preview callers: project items (`useProjectItemDocumentActions`), chat sources (`AnswerSources`, incl. focus back to ⋮) | `document-preview-overlay-regression.test.jsx`; `answer-sources.test.jsx` |
| Usage bar: "14 + 12 of 50", two segments, colours, divider, widths ≤ 100 %, red and words above the limit, German strings | `project-usage-bar.test.jsx` |
| Usage bar without `pending` unchanged; 0 / exactly the limit / above / already full / no limit / dark classes / storage bar untouched | `project-usage-bar-regression.test.jsx` |
| `CheckableList` text badge instead of `opacity-60`, part of the name | `project-checkable-list.test.jsx`; callers: `project-page.test.jsx` (Already linked), `project-item-pickers.test.jsx` (Already added, File) |
| `#project-items-title` focusable from script, not in the Tab order | `project-page.test.jsx` "the Documents heading as a focus target" |
| axe scan of the project pages unchanged; open add dialog has no blocking violation | e2e `accessibility.spec.js` (`/projects`, `/admin/projects`, `/admin/projects/ihub-documentation`, `/projects/:id`, the add dialog) |

Not covered automatically: the wide sheet and the compact header in a real browser (no tab uses
them before S6b PR 2); the full-screen sheet below 640 px. Add an e2e step when the iFinder tab
lands.

## How to run

```bash
npm run test:unit                       # all unit tests
npx jest --config tests/config/jest.config.js tests/unit/client/add-item-dialog-regression.test.jsx
# e2e (starts its own dev server on contents-e2e/ and stops it afterwards)
PW_CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome \
  npx playwright test --config tests/config/playwright.config.js tests/e2e/accessibility.spec.js \
  --project=chromium --trace off -g "user project page"
```

Notes for writing more of these tests:

- jsdom has no layout, so the focus trap sees no focusable element. Tests about focus stub
  `offsetWidth`, `offsetHeight` and `offsetParent` (see the top of
  `add-item-dialog-regression.test.jsx` or `use-focus-trap.test.jsx`) and use `userEvent.tab()`,
  which honours `tabindex`.
- React 19 drops `inert=""`: write `inert` (boolean) in test JSX.
- `PdfPassageViewer` pulls in the API client, which jest cannot load: mock it. A stub that writes
  to `controlRef` lets a test check the highlight navigation; one that puts `regionRef` on its
  root (with `documentTextRegionProps`) behaves like the real viewer for focus.
- `useAnnounce` is silent outside an `AnnouncerProvider`; wrap the tree in one and read
  `getByTestId('announcer')` to check what is said.
- The e2e project tests must click "I understand" on the first-run disclaimer
  (`acknowledgeDisclaimer`), or it takes every click.
