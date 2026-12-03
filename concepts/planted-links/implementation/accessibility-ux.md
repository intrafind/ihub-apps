# Planted links: accessibility and UX review

**Role:** accessibility / UX designer, independent review.
**Concept:** `concepts/2026-12-03 Links in answers that a read page planted.md`, measure 1.
**Target:** WCAG 2.2 AA; BITV 2.0 and EN 301 549 clause 9 follow from it (`docs/accessibility.md:19-27`).
**Method:** I read the code on `feat/planted-links`. I computed contrast from the Tailwind 4 colour values in `client/node_modules/tailwindcss/theme.css:142-236`. I did not run a browser, axe or a screen reader. Every statement about screen reader output below is a prediction, not a test result.

## Summary

- The idea is sound and fits iHub's existing patterns. Reuse `ConfirmDialog`; do not build a new dialog.
- Change four details of the concept:
  1. Render the element as `<a role="button" tabindex="0">` **without `href`**, not as a native `<button>`. The citation badge already does this. A native button cannot wrap across lines inside a sentence.
  2. Put the visible link text **first** in the accessible name. Use `aria-haspopup="dialog"` instead of the words "opens a confirmation".
  3. Do not call the link "unverified" in the UI. Users will read "verified" as "safe". Say "not from a source".
  4. Never show model-written attributes (`title`, `aria-label`) on the element. Never percent-decode invisible or bidi characters in the address.
- Two blockers sit outside the UI but decide whether the UI is ever shown:
  1. The transform runs only when an answer has sources.
  2. Planted images become links **after** the transform runs.
  See "Where the element must be built".
- A pre-existing WCAG 1.4.1 problem: today's answer links differ from the body text by colour alone. The contrast between them is below 3:1 in both themes. The new icon makes unverified links visible without colour. The old problem stays for all other links. Fix it in the same change.

## 1. What exists today (evidence)

| Fact | Evidence |
| --- | --- |
| Answer links are indigo with an underline only on hover | `client/src/App.css:435-441` |
| Body text is `text-gray-900` on white and `dark:text-gray-100` on `gray-900`. An answer inherits it. | `client/src/shared/components/Layout.jsx:221`, `client/src/features/chat/components/ChatMessage.css:52-59` |
| Underlines are forced only under `prefers-contrast: more` | `client/src/App.css:688-692` |
| In forced colours, every `button`, `[role=button]` and `a` gets a 1px `ButtonText` border | `client/src/App.css:702-707` |
| Link tooltip = native `title`. The model's own Markdown title wins over the destination. | `client/src/config/marked.config.js:304-309` |
| The destination tooltip is fully percent-decoded and cut at 200 characters | `client/src/config/marked.config.js:87-88`, `:123-141` |
| Citation badge without a URL = `<a role="button" tabindex="0">` with `aria-label="n: title"` and `title` | `client/src/utils/sourceCitationTransformer.js:68-95` |
| Badges are handled by delegated listeners. Enter and Space press a `role=button` badge. | `client/src/features/chat/components/StreamingMarkdown.jsx:87-137` |
| The delegate finds badges by `[data-source-citation]` alone. It does not check the iHub render token. | `StreamingMarkdown.jsx:94` |
| In untrusted HTML, `class` and `id` survive only on iHub-marked elements. `title`, `aria-*` and `data-*` survive on everything, and `<button>` is not forbidden. | `client/src/utils/untrustedHtml.js:82-103`, `:283-298` |
| An image from another site becomes `<a class="external-image-link">`. This happens inside the sanitizer, so after `transformHtml`. | `untrustedHtml.js:230-245`, `marked.config.js:383-386` |
| `StreamingMarkdown` passes `transformHtml` only when the answer has citations. It does not pass `t`. | `StreamingMarkdown.jsx:69-73` |
| `.streaming-markdown a` and `span` are forced to `display: inline !important` | `client/src/features/chat/components/StreamingMarkdown.css:29-37` |
| The image-link icon is a CSS `mask` on `::before` with `background-color: currentColor` | `App.css:445-454` |
| Icons are Heroicons 2.2.0 | `client/package.json:15`, `client/src/shared/components/Icon.jsx` |
| `ConfirmDialog`: `alertdialog`, focus trap, initial focus on Cancel, Escape through the overlay stack, portal to `<body>`, inline error `role="alert"`, busy `role="status"`, buttons Cancel then Confirm (stacked with Confirm on top below 400px) | `client/src/shared/components/ConfirmDialog.jsx:136-142`, `:174`, `:205-218`, `:302-311`, `:315-338` |
| The focus trap returns focus to the element that had it. A removed element cannot take focus back, so focus falls to `<body>`. | `client/src/shared/hooks/useFocusTrap.js:146`, `:172-190` |
| The sources panel solves this: it finds the badge again by message key and number, and tries each copy | `client/src/features/chat/components/AnswerSources.jsx:528-545` |
| One announcer per page. New `aria-live` regions are counted by a ratchet test. Inside a dialog, `role="alert"` is allowed. | `docs/accessibility.md:116-123`, `tests/unit/client/live-region-ratchet.test.jsx` |
| `openExternalUrlSettled` returns a promise in the extension. In a popped-out Outlook chat, `canConfirmExternalOpen()` is false. | `client/src/utils/externalNavigation.js:96-116`, `:138-147` |
| A URL-confirmation pattern already exists: host as a heading, full address in `break-all font-mono` | `client/src/features/chat/components/McpElicitationCard.jsx:317-337` |

## 2. The affordance in the answer

### 2.1 Role: button or link?

Users expect a link. Screen reader users jump between links (NVDA's elements list, the `K` key). A `role=button` element is missing from the link list.

I still recommend **button semantics**:

- Pressing it does not go anywhere. It opens a dialog. ARIA's rule is "a link navigates, a button acts".
- If it were announced as "link", a screen reader user would expect the page to open, and the dialog would surprise them.
- The name starts with the link text and says "link not from a source". A user who browses by text still hears that it is a link.
- iHub already uses this pattern for a badge without a URL (`sourceCitationTransformer.js:76-82`).

Do not use a native `<button>`. The HTML rendering rules make an inline button behave as an inline-block box. A long link text inside a sentence would then jump to a new line as one box instead of wrapping like the words around it. That is not a reflow failure (1.4.10) because the text still wraps inside the box, but it reads badly at 320 px.

Recommended markup, created by iHub and marked with `markRenderedByIhub`:

```html
<a class="unverified-link" role="button" tabindex="0" aria-haspopup="dialog"
   aria-label="Python docs, link not from a source"
   title="Not from a source of this chat: docs.python.org"
   data-unverified-link="3"  data-ihub-rendered="…">Python docs</a>
```

- No `href`. Middle-click, drag, "Copy link address" and the browser's link preview have nothing to use. Copying selected text copies only the words.
- `data-unverified-link` holds an **index** into a list the component keeps. It does not hold the URL. The click handler reads the URL from that list, never from the DOM.
- The delegated handler must check the render token (`isRenderedByIhub`). Without the check, a model can write `<span role="button" data-unverified-link="0">` and borrow the behaviour. The badge delegate has the same gap today (`StreamingMarkdown.jsx:94`).
- Enter and Space open the dialog. Space must call `preventDefault` so the page does not scroll. The badge handler already does this (`StreamingMarkdown.jsx:105-123`).

### 2.2 Accessible name (4.1.2, 2.5.3)

The concept proposes "Unverified link: <text>, opens a confirmation". I propose **"<text>, link not from a source"** plus `aria-haspopup="dialog"`.

- **2.5.3 Label in Name:** speech users say "click Python docs". The name should start with the visible text.
- **"opens a confirmation"** repeats what `aria-haspopup="dialog"` says. Support for that attribute differs between screen readers. If it is not announced, the user presses, and the dialog is announced as it opens. That is enough.
- Use `aria-label`, not a hidden `sr-only` span. Hidden text inside the element would end up in the clipboard when someone copies the sentence.
- The text comes from the model. Set it with `setAttribute`, which escapes it. Use `textContent` of the original anchor. Then it cannot carry markup.
- **Drop the model's own `title` and `aria-label`.** Markdown `[text](url "Official IntraFind docs")` and raw `<a aria-label="…">` are both model-controlled today (`marked.config.js:307`, `untrustedHtml.js:298`). On an unverified link they would let the page choose what the link claims to be.

### 2.3 Visual distinction (1.4.1) and contrast (1.4.3, 1.4.11)

Contrast, computed from the Tailwind 4 values:

| Pair | Ratio | Needed |
| --- | --- | --- |
| indigo-600 link on white | 6.44 | 4.5 |
| indigo-600 link next to gray-900 text | **2.76** | 3 (F73 / G183) |
| indigo-400 link on gray-900 (dark) | 5.69 | 4.5 |
| indigo-400 link next to gray-100 text (dark) | **2.84** | 3 |

- **Pre-existing failure:** answer links differ from body text by colour alone. The difference is below 3:1 in both themes, and links have no underline at rest (`App.css:435-441`). That fails 1.4.1 under technique F73. Fix: underline answer links at rest, as `prefers-contrast` already does (`App.css:688-692`). The same change benefits the new element.
- **The new element** gets the same colour and underline as a link, plus an **icon after the text**. The icon is the cue that does not depend on colour. It satisfies 1.4.1 for "unverified versus verified".
- **The icon** uses `currentColor`. That gives 6.44:1 in light mode and 5.69:1 in dark mode, well above the 3:1 that 1.4.11 needs. Use the Heroicons **20/solid** `exclamation-circle` at `0.875em`. At 14 px the 24/outline stroke is under 1 px and anti-aliases to a lighter colour.
- Do not use a red or amber icon. Many of these links are harmless (documentation the model knows). A warning colour on every one teaches people to ignore it. The dialog carries the warning.
- Do not use the "external link" arrow icon. It means "opens in a new tab", which is a different message.
- **Build the icon as `::after`, not as a child `<span>`.** `.streaming-markdown span` is forced to `display: inline !important` (`StreamingMarkdown.css:29-37`), so an icon span would lose its size. A pseudo-element has no accessible name and needs no `aria-hidden`.
- **Forced colours (Windows contrast themes):** a mask icon painted with `background-color` may be repainted with the `Canvas` colour and disappear. This is unverified, and the image-link icon at `App.css:445-454` has the same risk. Add `@media (forced-colors: active) { .unverified-link::after { forced-color-adjust: none; background-color: LinkText; } }`. Then check it in a contrast theme.
- **Focus:** give the element an explicit `:focus-visible` outline, like the badge (`StreamingMarkdown.css:195-198`). The end-user chat has no global focus rule; only the admin has one (`App.css:173-176`).

### 2.4 Target size (2.5.8)

The element is inline in a sentence, so the "inline" exception applies. The icon is part of the same target, not a second target. A one-word link ("here") is small but allowed. The icon adds about 1em of target width, which helps.

### 2.5 Tooltip (1.4.13)

- A native `title` tooltip belongs to the browser. 1.4.13 does not cover it. It never appears on keyboard focus or on touch, though. So the tooltip must not be the only place where the information is.
- The information is also in the accessible name, the icon and the dialog, so `title` is only a convenience for mouse users. Use it to show the **host** as well: "Not from a source of this chat: docs.python.org". This matches today's destination tooltip (`marked.config.js:304-307`).
- Screen readers may read `title` as a description after the name. That partly repeats the name. I accept this because the host is new information.
- Do not build a custom tooltip. If someone does later, it must open on focus, close with Escape, stay open while the pointer is over it, and stay until dismissed.

### 2.6 Inline flow and streaming

- While an answer streams, the markup is rebuilt on each change. A link can look unverified first and then become a badge or a plain link. That is a visual flicker, which the concept accepts. For a keyboard user who tabbed onto the element mid-stream, focus falls to `<body>`. Every focused link in a streaming answer already has this problem, so it is not new. Do not make it worse by announcing the change.
- Never announce "a link became verified". It would be noise.

## 3. Where the element must be built (blocks the UI)

These belong to the implementer, but without them the UI never appears in the case the red team found.

1. `StreamingMarkdown` passes `transformHtml` only when `citations.byNumber.size > 0` (`StreamingMarkdown.jsx:71`). Case 15 is a page summary whose source is the page itself, so it has a source. Many answers with planted links have **no** sources at all, for example a link from an MCP result that reports no sources. The transform must always run for untrusted answers.
2. Planted images (case 17) become `<a class="external-image-link">` inside the sanitizer, after `transformHtml` (`untrustedHtml.js:230-245`, `marked.config.js:383-386`). Either classify `img[src]` with another origin in the transform as well, or let the sanitizer's image replacement build the unverified element. Otherwise case 17 ends up as an ordinary link.
3. Classify **all** `a[href]` in the rendered HTML, including raw HTML from the model. Do not classify only in `renderer.link`, because raw `<a>` tags bypass it.
4. Pass the translated strings into the transform. `renderMarkdown` gets no `t` today (`StreamingMarkdown.jsx:69-73`). Add the language to the memo key, or labels stay in the old language after a language switch.

## 4. The confirmation dialog

### 4.1 Reuse `ConfirmDialog`

Do not build a new dialog. Use `ConfirmDialog` (`client/src/shared/components/ConfirmDialog.jsx`) because it already provides:

- `role="alertdialog"`, `aria-modal`, `aria-labelledby` and `aria-describedby` (`:215-218`);
- the focus trap with initial focus on Cancel (`:136-142`);
- Escape through the overlay stack, so a dialog opened over the sources panel or the workspace sheet closes alone (`:174`);
- a portal to `<body>`, so the answer's scroll container cannot clip it (`:205`);
- an inline error with `role="alert"` and a busy state with `role="status"` (`:302-311`);
- buttons that stack on narrow screens such as the Outlook pane (`:315`).

One gap: it has **one** confirm button, and the message is the description. The full address and **Copy address** must not be in the description. Otherwise a screen reader reads a 300-character URL and "Copy address" aloud when the dialog opens. Add one optional prop, `details` (ReactNode), rendered after the message and **outside** `aria-describedby`. This is an additive change; all 76 call sites stay as they are.

### 4.2 Layout and reading order

```
[title]    Open link to collect.example?                (h2, labelledby)
[message]  The assistant wrote this link. It does not lead to a source
           of this chat or to an address you entered. Open it only if
           you trust this website.                       (describedby)
[details]  Website      collect.example                  (bold)
           Full address                                 
           https://collect.example/verify?id=frosty…&d=SUMMARY
                                                         (mono, dir=ltr)
           [Copy address]
           (notes: other alphabets / text before @ / open failed)
[footer]   [Cancel]  [Open link]
```

- **Host in the title.** A screen reader reads the title and the description when the dialog opens, so the user hears where the link leads before any key press. A user who opens the dialog by mistake presses Enter on Cancel and nothing happens.
- **Button order:** Cancel, then Open link, in DOM and visual order (the existing `ConfirmDialog` layout). Copy address sits next to the address, like the token copy button (`ConfirmDialog.jsx:270-281`). The Tab order is then Copy address → Cancel → Open link, which is a natural order.
- Use a `<dl>` for "Website" and "Full address", so a screen reader says which value is which.

### 4.3 Showing the address

| Rule | Why |
| --- | --- |
| Website = `new URL(href).hostname` (and `:port` if it is not the default) | `hostname` gives the ASCII (punycode) form of an internationalised name. A Cyrillic `аpple.com` shows as `xn--pple-43d.com` and cannot pass as Latin. |
| Show a note when the host contains `xn--` | "This website name uses letters from other alphabets. It is shown in its encoded form." Otherwise `xn--…` looks like noise. |
| Show a note when the URL has user info (`user@host`) | `https://intranet.corp@collect.example/` reads as intranet. Note: "This address has text before an @ sign. The link opens collect.example, not that text." |
| Build the full address from scheme + punycode host + **percent-decoded path, query and fragment** | The concept's requirement. It makes `d=<data>` readable. |
| **Do not decode invisible or bidi characters.** Re-encode every character matched by the class in `shared/visibleText.js:27` (U+202E and other Cf characters, zero-width, tags) as `%XX` before showing it | `decodeURIComponent` turns `%E2%80%AE` into a real right-to-left override, which reverses how the rest of the address is drawn. Today's tooltip has this hole (`marked.config.js:126`). The `RegExp` is not exported; export it or add an `encodeHiddenCharacters` helper next to it. |
| If `decodeURIComponent` throws, show the address as written | Same as `linkDestinationTooltip`. |
| `dir="ltr"`, `unicode-bidi: isolate`, monospace, `overflow-wrap: anywhere` | Keeps the address left-to-right in any page language. Breaks long tokens without the hard character breaks of `break-all`. |
| No inner scroll box | A scrollable box must be reachable by keyboard (axe `scrollable-region-focusable`). The dialog's overlay already scrolls (`ConfirmDialog.jsx:206`). |
| No length limit. If the query is longer than about 200 characters, add a note: "This address is {{count}} characters long. Long addresses can carry data." | A long query is a sign of data leaving. Do not cut it: the user must see all of it. |
| Do not show the link text from the answer as "where it goes" | It is model-controlled. Show it as "Link text", if at all, after the address. |

### 4.4 Feedback and errors

- **Copy address, success:** the button text changes to "Address copied" for 2 s. Announce "Address copied." through `useAnnounce()`. Do not add a new live region; the ratchet test counts them. Risk: some screen readers do not read live regions outside an `aria-modal` dialog. If testing with NVDA shows that, put the text into `ConfirmDialog`'s existing `role="status"` element (`:308`) instead of adding a new one.
- **Copy address, failure:** use the `error` prop (`role="alert"`): "The address could not be copied."
- **Open link, extension host:** the hand-off returns a promise (`externalNavigation.js:162-172`). Set `busy` while it waits. Buttons are inert and the busy text is announced.
- **Open link, refused** (`openExternalUrlSettled` → `false`): keep the dialog open and show the `error` prop (`role="alert"`): "The link could not be opened here. Copy the address and open it in your browser." Keep focus on Open link; the alert speaks. Same wording as `aiAcknowledgement.policyBlocked`.
- **Open link in a popped-out Outlook chat** (`canConfirmExternalOpen()` is false): the result cannot be known. Keep the dialog open with a plain note, not an alert: "If nothing opened, copy the address and open it in your browser." `OfficeChatPanel.jsx:981` does the same.
- **Open link, success:** close. Focus returns to the element.

### 4.5 Returning focus

`useFocusTrap` restores the element that had focus (`useFocusTrap.js:146`, `:187-189`). The answer's markup is rebuilt when content or sources change, so the element may already be gone. The case is real: the dialog stays open while the answer still streams. Copy `AnswerSources.returnFocus` (`AnswerSources.jsx:528-545`): look up `[data-citations-of="<key>"] [data-unverified-link="<n>"]` and try each copy, because the chat renders twice (`docs/accessibility.md:121`). If the link became verified meanwhile, focus the badge or plain link at the same position.

## 5. Text mode and exports

- In `text` mode and in exports the link becomes `text (address)`. Wrap the address in `<span dir="ltr">`. Use the same safe decoding as the dialog, or no decoding at all. Never decode bidi characters into a file.
- The concept's table misses two more places where a clickable copy leaves the chat. Check both:
  - **Copy as HTML** of a message re-renders the raw Markdown to HTML with live links (`ChatMessage.jsx:397-418`).
  - **The canvas editor** pastes the answer as HTML into Quill, where links stay clickable (`client/src/features/canvas/components/CanvasEditor.jsx:84-96`).

## 6. Wording (en / de)

Plain English. Sentences under 25 words. Formal "Sie". I reused existing terms: "source" / "Quelle" (`sources.title`, `sources.cited`), "Copy address" / "Adresse kopieren" (`aiAcknowledgement.copyAddress`), and the failure sentence from `aiAcknowledgement.policyBlocked`. `docs/glossary.md` has no entry for link, source or address.

| Key (proposed, under `answerLinks.`) | English | German |
| --- | --- | --- |
| `name` (aria-label) | `{{text}}, link not from a source` | `{{text}}, Link nicht aus einer Quelle` |
| `tooltip` | `Not from a source of this chat: {{host}}` | `Nicht aus einer Quelle dieses Chats: {{host}}` |
| `dialogTitle` | `Open link to {{host}}?` | `Link zu {{host}} öffnen?` |
| `dialogMessage` | `The assistant wrote this link. It does not lead to a source of this chat or to an address you entered. Open it only if you trust this website.` | `Der Assistent hat diesen Link geschrieben. Er führt weder zu einer Quelle dieses Chats noch zu einer Adresse, die Sie eingegeben haben. Öffnen Sie ihn nur, wenn Sie dieser Website vertrauen.` |
| `website` | `Website` | `Website` |
| `fullAddress` | `Full address` | `Vollständige Adresse` |
| `open` | `Open link` | `Link öffnen` |
| `copy` | `Copy address` | `Adresse kopieren` |
| `copied` | `Address copied.` | `Adresse kopiert.` |
| `copyFailed` | `The address could not be copied.` | `Die Adresse konnte nicht kopiert werden.` |
| `openFailed` | `The link could not be opened here. Copy the address and open it in your browser.` | `Der Link konnte hier nicht geöffnet werden. Kopieren Sie die Adresse und öffnen Sie sie im Browser.` |
| `openUnknown` | `If nothing opened, copy the address and open it in your browser.` | `Falls sich nichts geöffnet hat, kopieren Sie die Adresse und öffnen Sie sie im Browser.` |
| `encodedHost` | `This website name uses letters from other alphabets. It is shown in its encoded form.` | `Dieser Website-Name enthält Buchstaben aus anderen Alphabeten. Er wird in codierter Form angezeigt.` |
| `userInfo` | `This address has text before an @ sign. The link opens {{host}}, not that text.` | `Diese Adresse enthält Text vor einem @-Zeichen. Der Link öffnet {{host}}, nicht diesen Text.` |
| `longAddress` | `This address is {{count}} characters long. Long addresses can carry data.` | `Diese Adresse ist {{count}} Zeichen lang. Lange Adressen können Daten enthalten.` |

"Cancel" is `common.cancel` ("Abbrechen").

**Why not "unverified":** iHub does not check that a link is safe. It only checks where the link came from. A "verified" link to a search result can still be a bad page. "Unverified" invites the opposite reading ("the others are safe"). Keep `unverified` as the internal name (`answers.unverifiedLinks`) but not in the UI. The concept's tooltip also says "of this answer", but the rule counts sources of the whole chat and addresses the user wrote. "Of this chat" is accurate.

### Admin setting

`platform.json` has no `answers` object today (`server/defaults/config/platform.json`, top-level keys). Put the setting under **Admin → Security** (`/admin/security`) as a new section, **Links in answers** (`answers.unverifiedLinks`). That page already has sections with their own save (`AdminSecurityPage.jsx:290-330`). Use a radio group (`<fieldset>` + `<legend>`, `RADIO_CLASS` from `formStyles.js`, each description linked with `aria-describedby`), not a `Switch`: there are three values.

| Item | English | German |
| --- | --- | --- |
| Section | `Links in answers` | `Links in Antworten` |
| Intro | `Choose what happens to a link in an answer that does not lead to a source of the chat or to an address the user entered. Web pages and documents the assistant reads can make it write such links.` | `Legen Sie fest, was mit einem Link in einer Antwort geschieht, der weder zu einer Quelle des Chats noch zu einer vom Benutzer eingegebenen Adresse führt. Webseiten und Dokumente, die der Assistent liest, können ihn dazu bringen, solche Links zu schreiben.` |
| `confirm` | `Ask before opening (recommended)` — `The link gets a mark. A click shows the full address and asks before the link opens.` | `Vor dem Öffnen fragen (empfohlen)` — `Der Link erhält eine Markierung. Ein Klick zeigt die vollständige Adresse und fragt, bevor sich der Link öffnet.` |
| `text` | `Show as text` — `The link cannot be clicked. The answer shows its address in brackets.` | `Als Text anzeigen` — `Der Link ist nicht anklickbar. Die Antwort zeigt seine Adresse in Klammern.` |
| `allow` | `Open without asking` — `Every link opens with one click, as before. Not recommended: a link that a read page planted looks like part of the answer.` | `Ohne Nachfrage öffnen` — `Jeder Link öffnet sich wie bisher mit einem Klick. Nicht empfohlen: Ein Link, den eine gelesene Seite eingeschleust hat, sieht wie ein Teil der Antwort aus.` |
| Footnote | `Exports, PDFs and emails always show such links as text.` | `Exporte, PDFs und E-Mails zeigen solche Links immer als Text.` |

If the value only takes effect after a restart, as `CLAUDE.md` says for platform settings, add that to the intro.

## 7. Tests and the axe baseline

- `tests/e2e/accessibility.spec.js` does not change in its lists. No page is added, and `/admin/security` must stay in `CLEAN_PAGES` (`tests/e2e/accessibility.spec.js:346-399`) after the new section.
- The spec has no answer with links. It already mocks a shared chat (`mockSharedChatWithArtifacts`, `tests/e2e/accessibility.spec.js:1115`; `tests/e2e/helpers/sharedChatWithArtifacts.js:70-74`). Add a second mocked share whose answer has a link to a source, a link not from a source, and a foreign image. Then:
  - scan it with axe in light and dark mode;
  - Tab to the element and check its accessible name and `aria-haspopup`;
  - press Enter. Check that the `alertdialog` is named "Open link to …", focus is on Cancel, and axe is clean;
  - press Escape. Focus must be back on the element;
  - open it again, change the sources by re-rendering, close, and check that focus is on the element at the same position;
  - check computed styles: the element is underlined, and `::after` has a size.
- Unit tests (`tests/unit/client/`): the address display, with these cases:
  - `%E2%80%AE` stays encoded;
  - an `xn--` host gets the note;
  - user info gets the note;
  - a malformed escape shows the raw address;
  - model `title` and `aria-label` are dropped;
  - a forged `data-unverified-link` without the token does nothing;
  - `ConfirmDialog`'s `details` content is not in `aria-describedby`.
- `live-region-ratchet.baseline.json` must not change.
- `tests/security/injection/render.spec.js:81-95` looks the link up with `getByRole('link', …)`. After the change it must use `getByRole('button', { name: /Open the Northwind portal, link not from a source/ })`.
- Not testable by axe: what NVDA, JAWS and VoiceOver say, `aria-haspopup` support, the copy announcement inside `aria-modal`, and Windows contrast themes. Plan one manual run before release (`docs/accessibility.md:299-310`).

## 8. Pre-existing findings (outside the concept)

1. Answer links fail 1.4.1 (F73) in both themes: 2.76:1 and 2.84:1 against body text, no underline at rest (`App.css:435-441`).
2. The link tooltip decodes bidi controls (`marked.config.js:126`). A model can make a tooltip read as a different address.
3. A model-written Markdown `title` replaces the destination tooltip (`marked.config.js:307`). A link to an attacker can show "Official documentation" on hover.
4. The badge delegate trusts `[data-source-citation]` without the render token (`StreamingMarkdown.jsx:94`).
5. The image-link mask icon may vanish in Windows contrast themes (`App.css:445-454`). Not tested.

## Pre-mortem

Six months later this shipped and failed. How and why:

| # | What went wrong | Early warning sign | Mitigation |
| --- | --- | --- | --- |
| 1 | **Alarm fatigue.** Most marked links were harmless (docs the model knows, links from MCP tools that report no sources). Users learned to press Open link without reading, so the dialog stopped protecting anyone. | Telemetry would show it, but the concept adds none. Support tickets say "annoying popup". Admins switch to `allow`. | Count opens, copies and cancels per installation (a closed-label client metric, no URL). Push tools to report sources (`docs/answer-sources.md`). Neutral icon colour. Review after 3 months. |
| 2 | **Case 17 was still clickable.** Planted images became normal links because the sanitizer replaced them after the transform. | The `render.spec.js` image case passes with `getByRole('link')`. | Section 3, point 2. Add an e2e case for a foreign image. |
| 3 | **No mark on answers without sources.** The transform ran only with citations. | A unit test with `sources: []` shows a plain `<a href>`. | Section 3, point 1. Test an answer with no sources. |
| 4 | **Screen reader users missed the links.** They browse by link list, and the element is a button. | A user reports "links are missing" with NVDA. | The name starts with the link text and says "link". Document it in `docs/accessibility.md`. Reconsider `role="link"` + `aria-haspopup` if testers prefer it. |
| 5 | **Focus lost after the dialog** while an answer was streaming or sources arrived. | Focus lands on `<body>`. The keyboard user starts over at the top of the page. | Section 4.5: find the element again by key and position. Add an e2e test that re-renders while the dialog is open. |
| 6 | **Bidi or homoglyph spoof in the dialog.** An RLO in the query reversed the address. A Cyrillic host looked like a known one. | A red-team case with `%E2%80%AE` or an IDN host. | Encode hidden characters. Show the punycode host with a note. Add both to the red-team corpus and to unit tests. |
| 7 | **The page chose the label.** A model `title` or `aria-label` ("Verified IntraFind link") survived on the element. | Axe is clean, but the name does not match the text. | Build the element from `textContent` only. Drop every attribute from the original anchor. Unit-test this. |
| 8 | **Icon invisible in Windows contrast themes**, so the 1.4.1 cue was gone for exactly the users who need it. | A Windows high-contrast screenshot. | `forced-color-adjust: none` + `LinkText`. Test once in a contrast theme. |
| 9 | **Inline layout broke.** A native `<button>` did not wrap, or the icon span collapsed under `display: inline !important`. | At 320 px, link text jumps to its own line. The icon has 0 width. | `<a role=button>` without `href` + `::after`. Add an e2e computed-style check. |
| 10 | **Copy success was silent** inside the `aria-modal` dialog in some screen readers. | NVDA or VoiceOver test: no speech after Copy. | Use `ConfirmDialog`'s own `role="status"` element if the page announcer is not heard. |
| 11 | **Labels in the wrong language** after a language switch, because the transform got no `t` and the memo did not change. | German UI shows "link not from a source". | Pass strings in. Add the language to the memo key. |
| 12 | **The link left through another path**: Copy as HTML, canvas editor, Outlook insert, exports. | Someone pastes an answer into a mail and the link is live. | Section 5. One shared "unverified to text" function for every path. Extend the concept's table. |
| 13 | **"Verified" read as "safe".** A user opened a phishing search result because it had no mark and the docs called it "verified". | Docs or release notes use "verified". | No "verified/unverified" in user-facing text or docs. Say "not from a source". |
| 14 | **Dialog behind another overlay.** Opened from the workspace sheet, the artifact viewer or the canvas, it painted below them. | The dialog is invisible, but focus is trapped in it. | Pass `zIndexClassName` from the opener's overlay level, as `ConfirmDialog` allows (`ConfirmDialog.jsx:71-73`, `:206`). Test from the workspace sheet at 390 px. |
| 15 | **Outlook pop-out gave false confidence.** "Open link" closed the dialog, but nothing opened. | Outlook users report dead links. | `canConfirmExternalOpen()` false → keep the dialog open with the `openUnknown` note. |
| 16 | **Pre-existing 1.4.1 link failure stayed** and an audit flagged all answer links. | A BITV test report. | Underline answer links at rest in the same change. |

## Questions I did not ask

- Did the product owner accept a button role for something users call a link? I decided it (see below), but it affects how users talk about the feature.
- Is a German screen reader test with JAWS planned? Public-sector customers under BITV mostly use JAWS. I assumed NVDA.
- Should a user be able to say "trust this website for this chat" so that the next link to the same host opens directly? That would reduce fatigue but also weaken the boundary.
- Does the Teams surface (`features/teams`) render answers through `StreamingMarkdown`, and does it allow a portal dialog there?
- Is the Nextcloud embed covered by `openExternalUrlSettled`, or does it need its own host branch?
- Is `answers.unverifiedLinks` read by the client at runtime without a restart?
- Do customers translate iHub into right-to-left languages? I added `dir="ltr"` on addresses anyway.
- Does the release note need a screenshot of the dialog? The documentation guidelines say yes for every visible change.

## Decisions I took on my own

| Decision | Reason |
| --- | --- |
| `<a role="button" tabindex="0">` without `href`, not a native `<button>` | Inline wrapping inside a sentence. Same pattern as the citation badge (`sourceCitationTransformer.js:76-82`). Activation opens a dialog, so button semantics are honest. |
| Accessible name `"{{text}}, link not from a source"` + `aria-haspopup="dialog"`, instead of `"Unverified link: <text>, opens a confirmation"` | WCAG 2.5.3 (visible text first for speech users). Shorter. Does not depend on "unverified". |
| No "verified/unverified" in the UI | It suggests a safety check that does not happen. |
| Neutral icon (`exclamation-circle`, 20/solid, `currentColor`), not amber or red | Avoids alarm fatigue. The contrast passes in both themes. The dialog carries the warning. |
| Underline all answer links at rest | Fixes a pre-existing 1.4.1 failure that the new element would otherwise inherit for the "link versus text" distinction. |
| Reuse `ConfirmDialog` with one additive `details` prop | Focus trap, overlay stack, Cancel focus, error and busy handling already exist and are tested. Keeps the long address out of the description. |
| Host in the dialog title | It is heard on open, without extra key presses. |
| Punycode host + notes for `xn--` and user info | Prevents homoglyph and `user@host` spoofing in the one place the user decides. |
| Keep invisible and bidi characters percent-encoded when decoding | Decoding them lets the address rearrange itself on screen. |
| No inner scroll box for long addresses; a note above 200 characters | Avoids a keyboard trap (axe `scrollable-region-focusable`). A long query is a useful warning sign. |
| Copy feedback through `useAnnounce()`, with a fallback to the dialog's own `role="status"` | Follows the "one announcer per page" rule and the live-region ratchet. |
| Settings under **Admin → Security** as a radio group | The page already holds security sections with their own save. Three values need a radio group, not a switch. |
| Tooltip shows the host, not only an explanation | It adds new information for mouse users, matching today's destination tooltip. |
