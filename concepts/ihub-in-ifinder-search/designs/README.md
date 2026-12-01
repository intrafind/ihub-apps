# Visual mockups: iHub content in iFinder search (2026-12-01)

Static mockups for the screens S1 to S6 of the concept in `../README.md`. They show the visual
design: layout, colours, type, icons and component choices. Flows, states and wording are worked out
in parallel by UX. Where the two differ, the UX copy wins and these files get updated.

Every screen is one standalone HTML file with a PNG of it next to it. The magenta numbered pins are
annotations. They are not product UI, and each file explains them in an "Annotations" box at the
bottom.

## Screens

### S1 · "Already in iFinder?" dialog

Upload or file picker in a project. Left: an exact match (a picked SharePoint file, matched by
`url`), where "Link" is recommended. Right: an ambiguous match (name and size only), where "Upload"
is the default.

[s1-already-in-ifinder.html](s1-already-in-ifinder.html)

![S1](s1-already-in-ifinder.png)

### S2 · Ctrl/Cmd+K global search

Results grouped into Apps, Projects, Documents and My chats, with filter pills. One document row is
still processing. Below it, the dark theme with iFinder unreachable.

[s2-global-search.html](s2-global-search.html)

![S2](s2-global-search.png)

### S3 · iFinder result list with iHub cards

A SharePoint card next to iHub document, project, chat and app cards. Below it, the result list
after "Open beside".

[s3-ifinder-results.html](s3-ifinder-results.html)

![S3](s3-ifinder-results.png)

### S4 · Project opened at an item (deep link)

The item row is marked and its preview opens in a side panel. Two more states: the item is gone,
and access to the project was lost.

[s4-project-deep-link.html](s4-project-deep-link.html)

![S4](s4-project-deep-link.png)

### S5 · Admin "Search index" page

The main switch, health tiles, the switch per kind (with the chat privacy warning), the "Global"
audience, the connection, the handover for the iFinder admin and the danger zone. Light theme
first, dark theme below.

[s5-admin-search-index.html](s5-admin-search-index.html)

![S5](s5-admin-search-index.png)

### S6 · Sharing dialog with the iFinder note

Left: the teal note for people and groups. Right: the amber note for "everyone", with an optional
confirmation checkbox.

[s6-sharing-note.html](s6-sharing-note.html)

![S6](s6-sharing-note.png)

## Design tokens used

### iHub screens (S1, S2, S4, S5, S6)

These tokens come from `client/tailwind.css`, `Badge.jsx`, `Switch.jsx`, `Modal.jsx` and the admin
pages.

| Use | Token |
|---|---|
| Font | Inter (`--font-sans`). Mono is used for ids and DNs. |
| Accent, primary button, selection | `indigo-600` (hover `indigo-700`). Selected row: `indigo-50` with an `indigo-200` ring. Dark: `indigo-900/50` with an `indigo-700` ring. |
| "iFinder" meaning inside iHub | **teal**: `teal-50` fill, `teal-200` border, `teal-900` text, `teal-800` link. The same hue as `ProjectTierBadge` and `IFinderBanner`. |
| Warning (privacy, everyone, degraded) | `amber-50` fill, `amber-200` border, `amber-800`/`900` text. Dark: `amber-900/20`, `amber-800`, `amber-200`. |
| Success / neutral / danger | `Badge` tones `green-100`/`800`, `gray-100`/`700`, `red-*` (outline for destructive actions) |
| Surfaces | Page `gray-50` (admin dark `gray-950`), cards `white` / dark `gray-800`, borders `gray-200` / dark `gray-700` |
| Form control borders | `gray-500` light / `gray-400` dark (`admin-control-border`, WCAG 1.4.11). Read-only fields: `gray-50` fill and `gray-300` border. |
| Radii | Dialog `rounded-lg`, radio cards and panels `rounded-xl`, buttons `rounded-lg` (app) or `rounded-md` (admin), badges `rounded-full` |
| Type scale | Dialog title `text-lg` semibold. Page title `text-2xl` (bold in admin). Body `text-sm`. Meta `text-xs`. Group header `0.6875rem` uppercase with wide tracking. |
| Spacing | 4 px grid. Dialog header `px-6 py-4`, body `px-6 py-5`, rows `px-3 py-2`, admin cards `p-5`. |
| Icons | Heroicons v2 outline at 1.5 stroke (iHub's set). 16 px inline, 20 px in headers. |
| Search highlight | `<mark>` in bold, no fill, in lists. In the preview: current match `yellow-200` with a ring, other matches `yellow-100`. |

### iFinder screen (S3)

These tokens come from `searchbar/app/styles/properties/*.css` and `ResultCard/_result-card.scss`.

| Use | Token |
|---|---|
| Font | Lato (`--ifs-font__standard`), 14 px body, 18 px title |
| Title link | `--ifs-hit-title` `hsl(220 86% 33%)` |
| Primary (actions) | `--ifs-primary-color` `hsl(130 48% 35%)`, light `hsl(127 29% 94%)` |
| Text / meta | `--ifs-grey-700` / `--ifs-grey-600`, dot separators in the meta line |
| Card | 16 px padding (`--ifs-space-l`), white, `--ifs-grey-100` divider, no radius, list background `--ifs-grey-50` |
| Language chip | `--ifs-semantic-info__light` fill, `--ifs-semantic-info__dark` text |
| iHub inside iFinder | Only a 14 px glyph in the application badge (placeholder "iH"; the real one becomes an `ifs-icon-svg` icon named `ihub`) |

## Editing and rendering

- Edit an HTML file directly. Tailwind v3 (play CDN, pinned with an SRI hash) builds the styles in the
  browser. Dark mode is shown with a `.dark` wrapper. The product itself uses `data-theme="dark"`.
- Dialogs are `<dialog open>`. A static mockup cannot call `showModal()`. Labels wrap their control or
  point at it with `for`. Keep both rules when you add markup: SonarCloud checks them.
- Re-render the PNGs: `node concepts/ihub-in-ifinder-search/designs/render-png.cjs [s3]`. Without
  network, add `TAILWIND_JS=/path/to/tailwind-3.4.16.js` (see the script header).
- Icons are inlined from Heroicons v2 (MIT). The `ICONS` map at the end of each file lists them.
  Write `<i data-i="name" class="w-4 h-4"></i>`.
