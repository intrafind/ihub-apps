# UI design review: iHub content in iFinder search (2026-12-01)

Reviewer: senior UI (visual) designer. This review covers the concept in `../README.md`, decisions
D1 to D8. The mockups are in `../designs/` (start with `../designs/README.md`).

## 1. Mockups in short

There are six standalone HTML files, each with a PNG next to it. They use each product's real
tokens: indigo and Inter in iHub; Lato, green and the hit-title blue in iFinder. Every screen has
numbered annotations.

- **S1:** an exact match recommends "Link". An ambiguous match defaults to "Upload" and shows a
  side-by-side comparison.
- **S2:** grouped results with filter pills that show counts, and a "Processing" row. In dark mode,
  iFinder is down and the apps still work.
- **S3:** the standard iFinder card with new footer actions. Project, chat ("Only you") and app
  cards, and the "Open beside" split.
- **S4:** the marked row with the preview in a side panel and the query highlighted. Two more
  states: the item is gone, and access was lost.
- **S5:** health tiles in plain words, the chat privacy text, the "Global" audience, the connection
  checks, the handover for the iFinder admin, and the danger zone. Light and dark.
- **S6:** a teal note for normal shares, an amber note for "everyone".

## 2. Pre-mortem: twelve months later it looks wrong or confuses. Why?

1. **"Processing" everywhere.** Extraction runs on a schedule and embedding follows it, so fresh
   uploads stay "not searchable" for many minutes. Ctrl/Cmd+K fills with gray badges, and users
   decide search is broken. *Mitigation:* show the row only for the user's own items from the last
   24 h, and set a target time for the admin tile "Oldest waiting".
2. **Ghost hits after unsharing.** The UserInfo cache lives up to a day. Users click a hit, get
   "can't open" and report a bug. *Mitigation:* the S4c state and the S6 note, and above all a
   refresh per user (open question 2). The visual design can explain the lag, but not hide it.
3. **One document, three hits.** The SharePoint original, its iHub copy and the project card all
   match. *Mitigation:* group the copy under the original with `contentHash` (iFinder's existing
   `ifs-duplicate-hits` component), and label copy cards "Copy in iHub project".
4. **Teal means too many things.** It already means "smart collection". Now it also means iFinder
   document and search visibility, and users can no longer tell "lives in iFinder" from "findable
   in iFinder". *Mitigation:* one semantic token (`--color-ifinder-*`) that means "relates to
   iFinder", always paired with a word.
5. **Two brands fight on one card.** "A little indigo" on iHub cards makes them read as ads.
   Rebranded iHub installations (`headerColor`, `BrandTitle`) clash even more. *Mitigation:* use
   iFinder tokens only, with one 14 px glyph that follows the installation's name and icon.
6. **Dialog fatigue in S1.** Common templates live in iFinder, so the dialog appears on many
   uploads. Users click through blindly, and later a colleague cannot see a linked document.
   *Mitigation:* the bulk choice, a remembered preference, and a lasting marker on linked items:
   "Linked · access as in SharePoint".
7. **Chats on a shared screen.** Owner-only chat cards still appear in the main list during a
   screen share in a meeting. *Mitigation:* a "My iHub chats" facet, left out of "All" by default.

## 3. Questions nobody has asked yet

1. Is **"Open beside" possible** at all? `AppIHub` is a full view, not a side panel. Do iHub's
   `frame-ancestors` / X-Frame-Options settings and its cookie auth work in a third-party iframe?
2. Should the **iHub glyph and name** on iFinder cards follow the customer's rebranded iHub (name,
   logo, colour)? Who ships the `ifs-icon-svg` icon?
3. What **thumbnail** does iFinder render for a chat (a transcript page on screen) or a project?
   Are app icons (`accessInfo.thumbnailContent`) sanitized SVG?
4. Who maintains the **iFinder i18n strings** for the iHub cards ("Project document", "Open
   beside"), in which language files, and in which release train?
5. How do iHub hits look in iFinder's **compact view**, in **iAssistant citations** and on the
   **detail page**? Only the standard card is designed so far.
6. Does the deep link carry the **query** (`q=`) for highlighting, and does "Search everything in
   iFinder" pass the Ctrl/Cmd+K query on?
7. **Theme handover:** iFinder has no dark theme. Should iHub in the "Open beside" panel follow
   iFinder's light theme?
8. What is the **user-facing name**? "Search index", "iFinder search" and "global search" are three
   names for one feature.

## 4. Decisions I took on my own

| Decision | Reason | If wrong |
|---|---|---|
| Teal = "iFinder" inside iHub, green inside iFinder, indigo only as a 14 px glyph | Reuses existing meanings and keeps each product coherent | Swap the token in one place (pre-mortem 4) |
| Deep-link preview as a non-modal side panel, not `ProjectItemTextDialog` | A modal hides the marked row and the neighbouring items | Keep the modal and drop the row marker; less client work |
| Ctrl/Cmd+K `max-w-2xl`, filter pills with counts, fixed group order, neutral tiles except apps | Rows now carry snippets and paths; apps stay scannable | Revert to `max-w-xl` with two-line rows |
| Exact match defaults to "Link", ambiguous match defaults to "Upload" | A wrong link silently replaces the user's content | Product may want "Link" always; then add a stronger comparison |
| "Processing" is neutral gray with a sentence, not amber | It is a normal state, not a problem | Use amber if processing ever fails often |
| "Only you" chip on iFinder chat cards; no lock on Ctrl/Cmd+K rows ("My chats" says it) | Privacy matters where chats sit among company documents | Add the chip in Ctrl/Cmd+K too |
| Labels: "Open in iHub", "Open beside", "Continue in iHub" (chat), "Start chat with 'q'" (app), "Ask about this" (preview) | A verb for each kind | Rename together with UX copy |
| Plain-word health tiles; colour only on the failure tile | Admins read words, not metric names | Show the metric names in a tooltip |
| `q=` parameter on the deep link | Highlighting in S4 | Drop the match bar |
| Optional confirmation checkbox when sharing with everyone | The audience grows from members to the whole company | Remove it; the amber note stays |

## 5. Disagreements with the concept

1. **The project card leaks linked document titles (D8 with D2).** `container.entries` lists
   `ifinder-document` items under the project token. A member who may not read the SharePoint
   file still sees its title. List only copy items, or list linked entries without titles.
2. **Too many actions per card.** The title already opens iHub, and S3 shows the crowded footer on
   purpose. Proposal: one iHub footer action ("Open beside", or "Start chat" for apps), and
   "Open in iHub" in the hit menu.
3. **`?item=` costs more than the concept says.** Opening "with that item's preview" means a
   non-modal preview panel. That is a new client component, not just a query parameter.
4. **Ctrl/Cmd+K merges two app sources** and shows duplicates. Proposal: apps come from the local
   list (instant, and they work while iFinder is down, as in S2b); the rest come from iFinder.
5. **A "processing" row cannot come from iFinder.** Section 9 queries iFinder only, so S2 needs a
   local name search over the user's recent items, or the state goes away.
6. **Chats in the main result list.** D4 says who sees chats, not where they appear. Owner-only is
   not enough: chats belong in their own facet.
