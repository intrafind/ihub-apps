# 09 Wide document id rule

**Date:** 2026-12-04 · **Branch:** `feat/ifinder-browser-id-rule` (on top of S1a, PR #4116) ·
**Decision by:** product owner

## What changed and why

Slice S1a introduced one rule for iFinder document ids (control C10, finding K10). It refused ids
with whitespace, `"`, `\`, `(`, `)` or `|`, because iHub spliced ids into iFinder queries
(`_id:"<id>"`), and such an id could close the quoted phrase and widen the query
(`a"||*:*||"b` → every document).

Real ids do hold these characters. iFinder's Indexing API takes custom ids, and Confluence Data
Center hands out ids with spaces and brackets. Users could not add those documents to projects.

The product owner decided: **accept such ids, safely, by quoting and escaping them exactly as
iFinder's own server does.**

## The rule now

`server/utils/ifinderDocumentId.js` → `isIFinderDocumentId(value)`. An id is accepted when it

| Condition | Why |
| --- | --- |
| is a string of 1 to 1024 UTF-16 code units | The bound S1a set. An OpenSearch `_id` holds at most 512 bytes of UTF-8, so it refuses no real id, and an escaped term stays below 2 KiB. |
| is not whitespace only (`value.trim() !== ''`) | An id of spaces names no document. The id itself is never trimmed. |
| has no control character: C0 U+0000-U+001F, DEL U+007F, C1 U+0080-U+009F (`\p{Cc}`) | Line breaks split log lines and headers. C1 holds U+0085 "next line", a line break for Java and many log viewers. |
| has no line or paragraph separator, U+2028 and U+2029 (`\p{Zl}`, `\p{Zp}`) | Line breaks for JavaScript and many log viewers. |
| has no format character (`\p{Cf}`): bidi controls U+202A-U+202E and U+2066-U+2069, zero-width characters U+200B-U+200D and U+2060, the byte order mark U+FEFF, the soft hyphen U+00AD and the rest of the class | Invisible: an id with one reads differently in a picker, a log or an error from what it is (U+202E turns `doc‮fdp.exe` around). Added after the security review of c81629abb. |
| has no lone surrogate (`\p{Cs}` with the `u` flag) | `encodeURIComponent` throws on one, and JSON would carry an invalid character to iFinder. |
| is not `.` or `..` | The id is a URL path segment of iFinder's document API (`…/docs/{docId}`). `encodeURIComponent` keeps dots, and a URL parser resolves `..` (also `%2e%2e`). |

Everything else passes: other spaces (U+0020, U+00A0, U+3000, …), quotes, `\`, brackets, `*`, `?`,
`:`, `OR`, emoji.

The id is **not trimmed** anywhere on the server: `ifinderBrowserSchema.js` → `ifinderDocumentIdSchema`
(which also refuses an id of spaces only), the client's `buildItemRequest`, and the picker's
metadata lookup (`GET /api/projects/pickers/ifinder/metadata?documentId=`, `projectItemRoutes.js`).
The lookup and the stored item therefore name the same id; an id with a space cut off names another
document. The client trims only the free-text search query of the picker, which is not an id.

## The one escaping function

`ifinderDocumentIdQuery(documentId)` in the same module returns `_id:"<escaped id>"`. Several ids
are joined with ` OR ` by the caller. It throws a `TypeError` for an id the rule refuses (callers
check first and answer 400; the throw guards a caller that forgot).

Escaping, copied from iFinder (repository at `/workspace/ifinder`, read-only):

- `ifinder/webapp/service/src/main/java/com/intrafind/ifinder/tools/ParameterHelper.java:53`:
  `LUCENE_SPECIAL_CHARS = "\\+-!():^[]\"{}~*?|&/\n\r"`. Each of these gets a `\` in front.
- `ParameterHelper.java:1104-1125` (`escapeSpecialChar`): escape, then always wrap in `"`.
- iFinder uses it for its own `_id` lookups: `ifinder/webapp/app/src/main/java/com/intrafind/ifinder/publicapi/DocumentController.java:57-59`
  and `publicapi/skills/DocumentSkillsController.java:124-125`, `:307-308` (main).
- Expected outputs: `ifinder/webapp/service/src/test/java/com/intrafind/ifinder/tools/ParameterHelperTest.java:141-166`.
  `ifinder-document-id-query.test.js` repeats them.

How iFinder reads the result:
`core/nlp/lucene-search/os/src/main/java/com/intrafind/queryparser/IntraFindQueryParser.jj:144`
(`_ESCAPED_CHAR: "\\" ~[]`), `:149` (`_QUOTED_CHAR`), `:179` (`QUOTED`). A phrase ends at the first
`"` that no `\` escapes; `\` escapes any one character, and `QueryParserController.java:2645-2688`
(`handleQuoted`) drops the escaping backslash. So the escaped id is one phrase whose text is the id.

**One deliberate difference:** `escapeSpecialChar` drops the outer pair of a value in two pairs of
quotes (`""x""` → matches `"x"`, `ParameterHelper.java:1113`, `:1131-1137`). That is a convention for
facet values a user types. For an id it would look up another document, so iHub keeps every
character.

### Versions of iFinder

| Branch | `escapeSpecialChar` | Document API (`DocumentController`) |
| --- | --- | --- |
| release-6.7, release-6.8 | `ParameterHelper.java:577-607`: same set without `{ } & /`, quotes only when needed | `:56` builds `_id:<docId>` **unescaped** |
| release-6.9 | as main (`:53`, `:1109`) | `:57` **unescaped** |
| main (6.10-SNAPSHOT) | `:53`, `:1109` | `:58-59` escaped |

Inside a quoted phrase a `\` before any character is dropped on every version (the grammar lines
are the same on 6.7-6.9: `IntraFindQueryParser.jj:131/136/166` there), so the extra escapes iHub
sends read the same everywhere.

The unescaped document API of 6.7-6.9 is iFinder's own bug. iHub reaches it in `getContent` (the id
goes URL-encoded into the path, and iFinder splices it raw). `getContent` takes the answer only when
it names exactly the requested id, as a value or a list of one (`answerIsDocument` in
`iFinderService.js`), and answers "Document not found" (status 404) otherwise, so another document's
text is never served. An answer that names **no** id is "not found" too: iFinder sets the id on every
answer (OpenAPI `Document` requires `id`; `DocumentController.convertDocumentToNewApi` builds the
model with `apiDocument.getId()` on 6.7, 6.8, 6.9 and main), so only a broken or foreign answer lacks
one. See **Residual risks**.

**Which ids `getContent` cannot read.** On iFinder 6.7-6.9 an id with spaces or query syntax goes
into the raw splice; it is found only when the spliced query happens to match it, and is otherwise
always "not found" (404). The same holds on every version wherever a server in front of iFinder
refuses `%2F`, `%5C` or `%25` in the path (Tomcat's default for an encoded `/` and `\`, Spring
Security's `StrictHttpFirewall` for `%2F`, `%5C`, `%25`): an id with `/`, `\` or `%` then always
answers 404 through `getContent`. Metadata, the title lookup and the download use iHub's own escaped
search and are not affected.

## Every place a document id meets iFinder

| Where | What the id becomes | File |
| --- | --- | --- |
| `getMetadata` (picker lookup, chat tool, project metadata) | `query: _id:"…"` | `server/services/integrations/iFinderService.js` |
| `resolveDocumentLink` (download) | `sSearchTerm=_id:"…"` via `URLSearchParams` | same file |
| Title lookup of a smart-collection project | `_id:"…" OR _id:"…"` (≤ 100 per call) | `server/services/projects/ifinder/IFinderTier.js` (`titlesFor`) |
| Readability check before adding to a smart collection | `_id:"…" OR …` | `server/services/projects/ifinder/IFinderCollectionWriter.js` (`unreadableDocuments`) |
| `getContent` | one URL path segment, `encodeURIComponent`; answer checked | `iFinderService.js` |
| Smart collection add/remove | JSON body `{ id }` (iFinder uses a `terms` query, `FilterBuilder.java:347-352`) | `SmartCollectionsService.js` |
| Fallback source link `ifinder://document/<id>` | `encodeURIComponent` | `server/sources/IFinderHandler.js` (3 places) |
| iHub's own route `GET /api/integrations/ifinder/files/:id` | the client encodes (`client/src/api/endpoints/integrationFiles.js`) | — |
| `Content-Disposition` | never raw: `safeContentDisposition.js`, or reduced to `[A-Za-z0-9._-]` | `routes/integrations/files.js`, `connectors/ifinder/files.js` |

No code splices a raw id into a query any more (`grep -rn '_id:' server --include=*.js`).

## How a failure gets its status (security review of c81629abb)

The status of a failure is set **where it is thrown**, never read from its message, because the
message names the document and an id such as `report not found` or `q3 timeout memo` would change
it:

- `iFinderService.js` → `documentError(message, status)` sets `status` and a registry `code`
  (`BAD_REQUEST` 400, `FORBIDDEN` 403, `NOT_FOUND` 404, `PAYLOAD_TOO_LARGE` 413) on every refusal of
  `getContent`, `getMetadata` and `resolveDocumentLink`. The "no download link" error keeps
  `noOriginal: true` and gets `status: 500` (the browser's attach falls back to the text on 500).
- `_handleError` decides "authentication failed" by origin (`authenticationFailed`, set by
  `authorizationHeaderFor` when the token step throws an error without a code of its own) and
  "timed out" by `networkErrorClass(error).type === 'timeout'` (`telemetry/networkErrors.js`). It
  keeps `status`, `code` and `noOriginal`.
- `connectors/ifinder/files.js` → `statusOf` returns `error.status`, else 500.
- The picker's metadata lookup turns a 4xx of `getMetadata` into a `ServiceError` with that status
  (a document iFinder does not find is now 404, was 500) and any other failure into a 5xx that names
  no document.

**Ids on log lines.** Log lines carry `errorFacts(error)` (`server/utils/errorFacts.js`: status,
code, kind), never the message: `routes/integrations/files.js` (`failureOf`, which also no longer
passes the error on as `cause` of a 5xx, since the error middleware logs it), the picker lookup, and
`getContent`'s own catch. Checked and left as they are, because their messages never hold an id: the
title lookup (`IFinderTier.titlesFor`) and the readability check (`IFinderCollectionWriter`) log the
message of a *search* failure, which names the operation and the status only (`upstreamError`), and
node-fetch's network errors name the host only (`withHostOnlyMessage` in `utils/httpConfig.js`).

## Tests

- `server/tests/ifinder-document-id-query.test.js` (new): iFinder's own expected outputs; an
  adversarial table (`"`, `\`, `\"`, trailing `\`, `*`, `?`, `:`, `(`, `)`, ` OR `, `AND`, `_id:x`,
  a second `_id` clause, emoji, 1024 characters of `\"`) with the exact term; every term parsed with
  iFinder's grammar (`server/tests/helpers/ifinderIdQuery.js`) to prove it is one phrase whose text
  is the id; the exact `query`, `sSearchTerm` and URL sent by getMetadata, the download link and
  getContent; the 6.7-6.9 document API answering another document; refused ids (newline, CR, tab,
  NUL, DEL, C1, lone surrogates, `.`, `..`, 1025 characters) send nothing.
- `server/tests/ifinder-document-id-routes.test.js`: the same ids through the routes, against the
  fake iFinder (`server/tests/helpers/mockIFinder.js`). The fake now reads id queries strictly, like
  iFinder; a query that does not parse is answered with every document (`entry.widened`), so a
  broken-out id would show. A control test proves the fake does widen a raw splice.
- Security review of c81629abb (P3s), in the same two files plus
  `server/tests/ifinder-privacy-sweep.test.js`: an answer without an id is "not found"; the ids
  `report not found`, `q3 timeout memo` and `JWT authentication memo` keep 404/403/413/500/502 and the
  `noOriginal` 500; a real timeout and a failed token step are still named as such; U+2028, U+2029,
  U+202E, U+200B, U+2066 and U+FEFF are refused (and every code point is checked against the new
  set); ids of spaces only are refused on every route; the picker sends a padded id as typed and
  answers 404 for an unknown one; no log line holds the id when iFinder offers no original, finds
  nothing, refuses or fails.
- Changed because the decision changed the expected behaviour: `ifinder-document-id.test.js`,
  `iFinderService.documentId.test.js`, `iFinderSourceHandler.test.js` (ids with query syntax are now
  sent escaped, not refused; a title passed as an id is looked up and answered "not found" with the
  hint), and the expected queries for ids with `-` (`_id:"doc\-a"`) in
  `ifinder-document-link-checks.test.js`.

## Residual risks and open points

1. **Reading the text with iFinder 6.9 or older.** Their document API splices the id raw. An id
   with spaces or query syntax may not be found there, or iFinder may answer another document; iHub
   then says "Document not found" (404). On 6.7-6.9, and on every version where Tomcat or Spring
   reject `%2F`, `%5C` or `%25` in the path, such ids cannot be read through `getContent` at all
   (always 404). Metadata and download work (iHub's escaped search). Fix options: an iFinder patch
   release that backports the `DocumentController` escaping, or iHub reading the text through the
   search API with its own escaped query. Not decided.
2. **A title passed by a model** is no longer refused by its shape (ids may hold spaces). It costs
   one iFinder round trip and comes back "not found" with the same hint.
3. **Ids with `\`, `%` or `/`** become `%5C`, `%25`, `%2F` in the document API path. A strict HTTP
   firewall in front of iFinder (Spring Security's `StrictHttpFirewall` rejects these by default)
   may refuse them. Untested against a real iFinder.
4. **Long ids.** 100 ids of 1024 characters of `\` or `"` make a 200 KiB query body (POST, fine);
   `sSearchTerm` is one id, up to about 6 KiB URL-encoded for non-ASCII ids, under the usual 8 KiB
   header limit.
5. **Format characters are refused, all of `\p{Cf}`.** That includes U+200D (zero-width joiner), so
   an id with a joined emoji sequence (👨‍👩‍👧) or with a soft hyphen (U+00AD) cannot be added. No
   such id is known; narrowing the class to the bidi controls and zero-width spaces is one line in
   `FORBIDDEN_CHARACTERS`.
6. **Product decision to confirm:** C1 controls (U+0080-U+009F) stay refused, beyond the C0 and DEL
   the brief named. One line in `FORBIDDEN_CHARACTERS` changes it.
7. **Behaviour changes of the status fix** (no caller depends on the old ones): the picker lookup
   answers 404 for an unknown id (was 500); a failure of the token step without a code (for example
   an iHub-signed JWT that cannot be built) always reads "iFinder authentication failed", also when
   its own message did not say "JWT"; the rethrown errors of the iFinder service now carry the
   `code` of the error they wrap.

## How to continue

- Adding a new place that looks a document up by id: call `ifinderDocumentIdQuery(id)` and join with
  ` OR `. Never build `_id:` by hand. Check the id with `isIFinderDocumentId` first and answer 400.
- Adding an id to a URL: `encodeURIComponent` for a path segment, `URLSearchParams` for a query.
- Testing: drive it against `mockIFinder.js` and assert `entry.ids` and `entry.widened === undefined`.
