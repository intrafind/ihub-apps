# S6b PR 1: dialog groundwork (handover)

**Date:** 2026-12-03 · **Branch:** `feat/ifinder-browser-s6b-groundwork` · **Plan:** section 5.2 S6b
"PR 1, groundwork"; [frontend.md](frontend.md) F1, 1.8, 1.9, 1.13.

This PR prepares the existing project dialogs for the iFinder browser. It adds no iFinder feature.
No existing tab uses the new hooks yet, so nothing changes on screen except keyboard behaviour and
the "Already linked / Already added" label. This note tells the next person (S6b PR 2, S6c) what is
there and how to use it.

## What is in place

| Piece | Where | How to use it |
| --- | --- | --- |
| Tab keyboard pattern | `AddProjectItemDialog.jsx`, rules in `utils/itemDialogLayout.js` (`nextItemDialogTab`) | Nothing to do. Only the selected tab has `tabIndex=0`; ←/→/Home/End select and focus; disabled tabs are skipped; one `role="tabpanel"` (`#add-project-item-tabpanel`) labelled by the selected tab. Clicking a disabled tab still selects it (its form explains why), as before. |
| `initialTab` | `AddProjectItemDialog` prop | Pass a tab id, e.g. `initialTab="ifinder"` for the empty-project tile in S6c. Unknown ids fall back to the first usable tab. |
| Wide sheet | `itemDialogModalSizing(tab)` in `utils/itemDialogLayout.js` | Give the tab `wide: true` where `buildItemDialogTabs` builds it. The Modal then gets `max-w-6xl`, `max-h-[88vh] h-[88vh]`, overlay `p-0 sm:p-4` and panel `max-sm:h-full max-sm:max-h-none max-sm:rounded-none`; the tab panel gets `flex-1` so the tab can scroll inside. The shared `Modal` already had all four class props; it is unchanged. |
| Compact header | `hooks/useItemDialogTabLayout.js`, prop `onCompactChange(boolean)` | Every tab component receives it. `true` turns the header into one 44 px row (`h-11`: title truncated, tabs in one row) and moves the usage bar to a strip at the foot of the dialog (`data-testid="add-item-footer-usage"`). Padding animates only under `motion-safe`. The browser should call it when its tab is active and `(max-height: 819px)` matches, or after the first search (frontend.md 1.13). |
| Unsaved input | same hook, prop `onDirtyChange(isDirty, dirtyTitle)` | `true` arms the `Modal` discard question: Escape asks "What you entered in "{dirtyTitle}" will be lost." and a backdrop click does nothing. Report `false` after the add succeeded or the selection was cleared. The custom text "Discard 12 selected documents?" is S6c. |
| Preview in the overlay stack | `DocumentPreviewModal.jsx` | Escape goes through `useOverlayStack`, so inside a `Modal` one Escape closes only the preview. It is `role="dialog"`, `aria-modal`, named by its title, traps Tab, takes focus on its panel (so Enter still steps through highlights) and gives focus back to the opener. A backdrop element replaces the click-through outer div. |
| Pending segment | `ProjectUsageBar` prop `pending`, math in `pendingQuotaState` (`utils/projectView.js`) | `pending={12}` with 14 of 50 shows "14 + 12 of 50" and a hatched indigo segment. Above the limit the segment turns red **and** the text reads "14 + 38 of 50 (over the limit)"; the progress bar gets an `aria-valuetext`. |
| Status badge | `CheckableList` row prop `status` | A text pill for rows that cannot be chosen ("Already linked", "Already added"); `opacity-60` is gone. `muted` now only drops the hover. |
| Focus target after an add | `ProjectItemsSection.jsx` `#project-items-title` has `tabIndex={-1}` | S6c focuses it after the dialog closes on success (frontend.md 1.9). |

## Decisions taken here (the plan left them open)

- **Layout API is props, not context.** Each tab gets `onCompactChange` and `onDirtyChange` (typedef
  `ItemDialogTabLayoutProps` in `AddProjectItemDialog.jsx`). All three existing tab components
  receive and ignore them. If the browser needs them deep in its tree, pass them down or wrap them
  in a context inside `features/ifinder-browser/`.
- **Reports belong to one tab.** Switching tabs forgets them; a late report from a tab that is no
  longer shown is ignored (`useItemDialogTabLayout`).
- **Where the usage goes when compact:** a strip under the tab panel, owned by the dialog. If the
  browser's own footer should hold the meter with `pending` (mockup s3), S6c can drop the strip for
  the iFinder tab and render `ProjectUsageBar pending={n}` in its footer instead.
- **The tabs' own Cancel buttons still call `onClose` directly**, not the dirty guard. S6c decides
  whether the browser's Cancel goes through the guard (the Modal offers `requestClose` through
  children-as-function).
- **New i18n keys** (en + de) under `projects.usage`: `itemsPending`, `itemsPendingOf`,
  `itemsPendingOfOver`, `pendingValueText`, `pendingValueTextOver`.

## Tests

`tests/unit/client/add-item-dialog-tabs.test.jsx`, `document-preview-escape.test.jsx`,
`project-usage-bar.test.jsx`, `project-checkable-list.test.jsx`. One existing test
(`admin-project-edit-page.test.jsx`) now asks for the text field by role, because the tab panel is
also labelled "Text".
