# UI/UX Brief: Search screen polish (one usage meter, structured result list)

Product owner on walkthrough screens 03/05: "The two bars … could be one bar which shows if we
have reached one of the limits. Also the list of the documents shows too plain. No separation, no
structure." No server change, no new data; WCAG 2.2 AA / BITV apply.

## 1. One usage meter (`ProjectUsageBar`)

**Where:** in the component, so every use changes (one fact, one look): project page Documents
card (`ProjectItemsSection`), dialog header and compact header (`AddProjectItemDialog`), iFinder
footer (`IFinderSelectionBar` slot), review steps (`renderUsage`). **The project page changes
too.** A smart collection keeps its one "Documents" quota; it only gets the status line and role.

**What it fills to:** the *binding* quota, the one with the larger projected ratio:
`items = (used + pending) / maxFiles`, `bytes = usedBytes / maxProjectBytes`. Pending only ever
adds to items (a linked document weighs 0 bytes). A tie goes to items; a quota without a limit is
ignored; no limit at all draws no bar, as today. "3 + 3 of 6" and "a kept search counts as its best
N" stay.

**Segments:** as today, for the binding quota (used solid, pending hatched). If bytes bind there
is no pending segment; the items text still updates.

**Wireframe (desktop and phone; the value wraps under the label below ~360 px):**

```
Project limits                     3 + 3 of 6 items · 212 B of 500 MB
[██████████████████▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨▨]
⚠ No room left after these                       (only when not "ok")
```

Text: the items part first, then storage, always in this order. The binding part gets
`font-medium text-fg-secondary` once the state is not "ok"; the other part stays `text-fg-tertiary`.

**States** (projected ratio of the binding quota; `QUOTA_WARN_RATIO` 0.8 already exists):

| State | When | Status line (icon + words, never colour alone) | Tone |
|---|---|---|---|
| ok | < 80 % | none | — |
| near | 80–99 % | "Nearly full: 1 item left" / "Nearly full: 40 MB storage left" | `text-warning`, `exclamation-triangle` |
| full | exactly 100 % | items with pending: "No room left after these"; else "Item limit reached" / "Storage limit reached" | full without pending: `DANGER_TEXT`; with pending: `text-fg-secondary`, `information-circle` |
| over | > 100 % | "2 items over the limit" / "Storage limit exceeded" | `DANGER_TEXT` + `font-semibold`, `x-circle` |

In a context with pending (iFinder tab) and bytes binding at full, add "; linked iFinder documents
still fit", because the selection is not blocked.

**Colours:** keep `BAR_COLORS`, `PENDING_*`, `SEGMENT_DIVIDER`, `DANGER_TEXT` (indigo becomes
IntraFind green via the ramp remap; hatch contrast is proven). Track `bg-track` (same values),
height `h-2`. Every class already has its dark pair.

**ARIA:** one `role="meter"` (a quota is a level, not progress), `aria-label` = visible label
"Project limits", `aria-valuemin=0`, `aria-valuemax=100`, `aria-valuenow` = projected percent
of the binding quota (capped at 100), and **always** `aria-valuetext`: existing
`pendingValueText` (or `itemsOf`) + ", " + storage text + ". " + status, e.g.
"3 added, 3 selected, limit 6, 212 B of 500 MB. No room left after these." No live region on the
meter (it would chatter on every tick). Instead `IFinderBrowser.announceSelection` appends
"No room left in the project." to its debounced message when a change makes
`selection.remaining` 0 (one message, not two). Keep `data-testid="project-usage"`,
`data-segment`, `data-over`; add `data-binding="items|bytes"` and `data-state` for tests.

**Code:** `bindingQuota(usage, pending)` in `projectView.js` → `{ key, state, pending, level }`;
one `QuotaBar`; drop `sm:grid-cols-2`.

## 2. Result list (`IFinderResultList`, `IFinderResultRow`)

**Cards on a sunken list, no grouping** (it would break relevance order and "Load 20 more"; the
folder facet already groups).

- **List:** listbox gets `flex flex-col gap-2 bg-sunken p-2 sm:p-3` (options stay its direct
  children). Skeleton rows take the same card shell (`rounded-card h-24`); empty and error states
  are unchanged.
- **Card (option):** `rounded-card border border-line bg-surface shadow-xs p-3 sm:p-4`,
  `grid grid-cols-[auto_auto_minmax(0,1fr)_auto] gap-x-3`; drop `border-b`. The whole card stays
  the hit area (it is the option). Hover: `hover:shadow-md hover:border-gray-300
  dark:hover:border-gray-600` (palette-ok). Focus: keep `focus-visible:ring-2 ring-focus ring-inset`.
  Previewed: keep the 3 px inset edge.
- **Checkbox:** `h-5 w-5` (was 16 px), `mt-0.5` so it centres on the first title line.
- **Tile:** `FileTypeTile` as is (`md`); `size="sm"` below 640 px.
- **Hierarchy:**
  1. Title: `text-sm sm:text-base font-semibold leading-snug text-fg-strong line-clamp-2`, badges
     after it.
  2. Path: `mt-0.5 flex min-w-0 items-center gap-1 text-xs text-fg-tertiary`, `folder` icon
     (xs, `aria-hidden`), levels joined by the literal " › ", last level `font-medium
     text-fg-secondary`, `truncate`.
  3. Snippet: `mt-2 border-l-2 border-line pl-2.5`, `SnippetText` as is (2 lines, `MATCH_CLASS`
     highlight unchanged; titles have no highlight data).
  4. Meta: `mt-2 text-xs text-fg-muted tabular-nums`, " · " stays as text (icons would need
     separators for the accessible name; not worth it).
  5. Reason lines (`noRoom`, `notSelectable`) unchanged, `mt-2`.
- **Selected:** `SELECTED_ROW_CLASS` + `border-indigo-300 dark:border-indigo-700` (palette-ok).
- **In project:** *no* selection tint, so the user's own picks stand out (screen 05); checkbox
  ticked in neutral `bg-subtle-strong border-line-control text-fg-secondary`; badge unchanged.
- **Phone:** list `p-2`, card `p-3`, tile `sm`, eye keeps the 44 px coarse-pointer target.

## 3. Files, keys, tests

**Change:** `ProjectUsageBar.jsx`, `projects/utils/projectView.js`, `IFinderResultRow.jsx`,
`IFinderResultList.jsx`, `IFinderBrowser.jsx` (announcement), `shared/i18n/en.json` + `de.json`.
Remove `itemsPendingOfOver`, `items`, `storage` if grep finds no other use.

| Key | en | de |
|---|---|---|
| `projects.usage.limits` | Project limits | Projektlimits |
| `projects.usage.itemsOfUnit_one/_other` | {{used}} of {{count}} item / items | {{used}} von {{count}} Element / Elementen |
| `projects.usage.itemsPendingOfUnit_one/_other` | {{used}} + {{pending}} of {{count}} item / items | {{used}} + {{pending}} von {{count}} Element / Elementen |
| `projects.usage.statusNearItems_one/_other` | Nearly full: {{count}} item left / items left | Fast voll: noch {{count}} Element / Elemente |
| `projects.usage.statusNearStorage` | Nearly full: {{free}} storage left | Fast voll: noch {{free}} Speicher frei |
| `projects.usage.statusFullPending` | No room left after these | Danach ist kein Platz mehr frei |
| `projects.usage.statusFullItems` | Item limit reached | Elementlimit erreicht |
| `projects.usage.statusFullStorage` | Storage limit reached | Speicherlimit erreicht |
| `projects.usage.statusLinksFit` | ; linked iFinder documents still fit | ; verknüpfte iFinder-Dokumente passen noch |
| `projects.usage.statusOverItems_one/_other` | {{count}} item / items over the limit | {{count}} Element / Elemente über dem Limit |
| `projects.usage.statusOverStorage` | Storage limit exceeded | Speicherlimit überschritten |
| `ifinderBrowser.selection.announceFull` | No room left in the project. | Im Projekt ist kein Platz mehr frei. |

**Tests to update:** `project-usage-bar.test.jsx` (role `meter`, name "Project limits",
`aria-valuenow` now used + pending, always-present value text, exact `getByText('14 + 12 of 50')`
now includes "items"); `project-usage-bar-regression.test.jsx` (the "classes of origin/main" and
both "Storage" bar cases become binding-quota cases); new cases for `bindingQuota` and each state
in en/de. Walkthrough screenshots regenerate.

**Must stay green untouched:** `ifinder-browser-listbox.test.jsx` (option named from content,
starts with the title, contains "›", exactly **one** element with `className === 'sr-only'` per
row, so add no second sr-only span); `ifinder-browser-unselectable.test.jsx`;
`add-item-dialog-tabs`/`-regression`, `project-ifinder-tier`, `ifinder-browser-review`,
`ifinder-saved-search` (substring `toHaveTextContent` on `project-usage` /
`ifinder-review-usage` still matches); `tests/e2e/accessibility.spec.js` (axe:
`aria-meter-name` is satisfied by the label); `tests/e2e/ifinder-browser.spec.js`.
