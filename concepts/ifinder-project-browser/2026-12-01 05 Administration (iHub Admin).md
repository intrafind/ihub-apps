# iFinder browser in projects: the admin's view

> This is one role's view, written before the merge. The product owner's decisions and the merged
> concept are in [README.md](README.md); where they differ from this document, the README wins.

Role: iHub administrator at a German enterprise customer. About 3,000 users, OIDC sign-in, iFinder 6.9
indexing SharePoint, Confluence, file shares and a DMS, a private CA in front of everything, a works
council (Betriebsrat) with a Betriebsvereinbarung for IT systems, and a data protection officer who
reads every release note that mentions "search", "log" or "share".

I run iHub and the iFinder integration day to day. I read the code and docs as they are today
(paths below are in `/home/user/ihub-apps` unless noted). Where I say "as far as I can read", an
engineer should confirm it.

---

## 1. What I can configure today and where it hurts

### 1.1 The iFinder installation (Admin → Integrations → iFinder)

Editor: `client/src/features/admin/components/integrations/editors/IFinderEditor.jsx`, model
`iFinderEditorModel.js`, token exchange part `IFinderTokenExchangeSettings.jsx`. Server side read by
`server/services/integrations/ifinderConfig.js`.

| Setting | What it does | Where it hurts |
| --- | --- | --- |
| Base URL, auth mode (`ihubSigned` / `oidcTokenExchange`), JWT subject, audience, scopes | How iHub becomes the user at iFinder | Fine. The **Test** button (`POST /api/admin/integrations/installed/ifinder/_test`) is good, including the TLS step that shows me when the private CA is not trusted. |
| `defaultSearchProfile` | Searched when nothing else names a profile | Global. Chat and projects share it. I cannot say "projects default to *Projektablage*, chats to *Standard*". |
| `allowedSearchProfiles` | Allow-list of profile **ids**, one per line in a textarea | I type ids by hand (`searchprofile-standard`, `dms_vertraege_v2`). No lookup, no display names, no check that the id exists. A typo silently narrows the list to the default. Same list for chat and projects. |
| `allowUserSearchProfileChange` | `false` pins every chat to the default | Global. Switching it off also kills the "Search in" select in the project picker. No per-surface or per-group setting. |
| `searchProfileApplication` | The iFinder application whose profile assignments are read (`ifinder` by default) | One per installation. If iFinder assigns profiles per application (`searchProfilesApplication.<app>`), projects get the same list as chat. I may want an `ihub-projects` application later and cannot. |
| `timeout` | 30 s for every iFinder call | One value for "the model searched" and "a user waits for a facet list". 30 s is far too long for an interactive browser. |
| **Test** | Walks DNS, TLS, JWT, JWKS, API request | Runs **as me only**, with the default profile and a fixed query (`docs/iFinder-Integration.md` "Testing the connection"). It cannot answer "why does user X see no profiles?". |

Scope logic: `server/services/integrations/scopes/iFinderScopes.js`.

- The user's profiles come from iFinder's `GET /internal-api/v2/search?action=getconfiguration`, read
  as the user (`server/services/integrations/iFinderSearchProfiles.js`), cached 5 minutes per user.
- That call needs the iFinder feature `fi_ifinder_allow` (iFinder 6.9). Without it iFinder answers
  403 and iHub **falls back to the configured default plus the allow-list, shown by id**
  (`listScopes`, `source: 'configured-default'`, `hint: 'forbidden'`). The user then sees a raw id
  like `searchprofile-standard` in the dropdown and gets empty results or an error. Nothing tells
  *me* this is happening.
- A user with none of the allowed profiles also gets the default (`hint: 'no-profiles'`).
- Per the comment in `iFinderSearchProfiles.js`, iFinder **searches the user's own first profile
  when a request names a profile the user does not have**. So an `ifinder-query` item stored with
  profile *Verträge* can be read in a completely different profile for a member who lacks
  *Verträge*, without an error. Same project, different answers, no hint why.

### 1.2 Projects (Admin → Projects → Project settings)

`client/src/features/admin/pages/AdminProjectsPage.jsx`, `AdminProjectEditPage.jsx`,
`components/ProjectSharingSettingsPanel.jsx`, server `server/services/projects/projectSettings.js`.

| Setting | Where it hurts for iFinder |
| --- | --- |
| `tierPolicy` (`ihub` / `both` / `ifinder`) | Only decides whether smart collections appear as projects. Nothing about the iFinder picker. |
| `sharing.allowUsers/allowGroups/allowEveryone/allowCatalog` | Global. No rule like "projects that contain iFinder items may not go to *everyone* or the catalog". |
| `limits.maxFiles` (100, ceiling 200) | Counts **items**. One `ifinder-query` item counts as 1 but brings up to 100 hits (`maxResults` ≤ 100 in `server/services/projects/kinds/linkKinds.js`), each up to 10,000 characters by default and up to 1,000,000 with `maxLength`. The limit says nothing about what a project really weighs. |
| `kinds` (`{ "ifinder-query": false }`) | All-or-nothing for the whole installation, platform.json. No per-group switch, no admin UI. |
| `knowledgeModes`, `refresh*`, `loadAllMaxTokens` | Generic; fine. |

Group permissions (`groups.json` → `permissions.integrations`, `server/services/integrations/integrationAccess.js`)
decide who may use the iFinder installation in apps. **As far as I can read, the project picker
routes do not check that grant**: `registerProjectPickerRoutes` in `server/routes/projectItemRoutes.js`
gates `/ifinder/profiles`, `/ifinder/search` and `/ifinder/metadata` only with the `projects` feature
and "signed in", while the cloud picker on the same page filters by the user's integration grant
(`listCloudStorageProvidersFor(req.user)`). The `ifinder-document` / `ifinder-query` kinds are
`enabled` whenever iFinder is configured. So if I restrict iFinder to a pilot group in chat, every
project user can still search iFinder from the project dialog. iFinder's own ACLs still apply, so
this is not a data leak, but it breaks my rollout and licensing story.

### 1.3 What I can see when something goes wrong

- Telemetry (`docs/telemetry.md`): outbound dependency duration with `ihub.dependency.kind=ifinder`,
  and a `retrieval ifinder` CLIENT span. Nothing tells me whether a call came from the project
  picker, a project being read in a chat, or a chat tool. No counter for "profile list 403".
- Server log: `IFinderService` logs `Searching for query in profile` **at info level with `userId`
  and the `query` text** (`server/services/integrations/iFinderService.js` line ~215). Every search
  term of every user ends up in our log shipping. With an autocomplete in a browser that becomes
  keystroke-level search logs per person. My works council agreement does not allow that.
- Audit (`docs/projects-data-protection.md` "Audit events"): adding a document is audited
  (`create projectItem`, the summary names the document). Picker searches are not audited, which I
  think is right. Reads only with `platform.audit.logReads`.
- Titles: an iFinder document's title is recorded the first time it is read
  (`docs/projects.md` "What the model knows about a searched project") and listed to everyone who
  may read the project. As far as I can read, a member who may not open the document still sees its
  title in the list. A title like "Abmahnung Müller 2026-03.docx" is personal data on its own.

### 1.4 Support tickets I expect from the current picker (and get today in other forms)

1. "I have to add 40 contracts one by one." (one document per dialog submit)
2. "Search finds 10 results, my document is number 14." (no paging, limit 10)
3. "Which of the three `Angebot_final.docx` is the right one?" (title + mime + URL only, no path,
   date, author, source)
4. "The dropdown shows `searchprofile-standard` and finds nothing." (403 fallback, missing
   `fi_ifinder_allow`)
5. "Search in is gone." (only one allowed profile, or `allowUserSearchProfileChange` off)
6. "My colleague asks the same project and gets a different answer." (read-time ACL, or silent
   profile substitution)
7. "I added an iFinder search and the project says 1 document but the AI quotes 60." (query item
   counted as one)
8. "The document is in the project but the chat says it is unavailable." (ACL changed in SharePoint,
   or member lacks rights; the message does not say which)
9. "I added the same document twice." (no "already in project" marker)
10. "Picker spins for 30 seconds then errors." (iFinder slow, 30 s timeout)
11. "I see a document in my colleague's project I cannot open; why can I see its name?" (title
    leak, the ticket the data protection officer will forward to me)

---

## 2. What I need from the new iFinder browser in projects

### 2.1 Settings

One new block, `platform.projects.ifinder` (or on the iFinder installation; I do not care where, as
long as there is one screen). Config migration plus the same values in `server/defaults/`.

| Setting | Default I want | Why |
| --- | --- | --- |
| `enabled` (browser on/off) | off on upgrade, on for fresh installs | I switch it on for a pilot first. |
| `allowedGroups` / group permission `projectIFinder` | `authenticated` on fresh installs; on upgrade the groups that already have the iFinder integration grant | Pilot group. Must also respect `permissions.integrations` (fix 1.2). |
| `offeredProfiles` | empty = same as chat allow-list | Some profiles (e.g. *Personalakte-HR*) are fine for one-off chat search but must not be put into a long-lived shared project. Must be a subset of the installation allow-list, never wider. |
| `defaultProfile` | empty = installation default | Projects often want the DMS profile, chat the broad one. |
| `allowProfileChange` | inherit | Separate from the chat switch. |
| `facets` | "as the profile defines" | The profile in iFinder already decides which facets the searchbar shows; I do not want to maintain a second list. Optional override: hide facets (e.g. `author` facet hidden for works council reasons). |
| `maxSelectionPerAdd` | 50 | One add = one ingest batch; protects the extraction queue. |
| `maxDocumentsPerProject` (iFinder items) | follows `limits.maxFiles` | But **counting live-search hits** (see next row). |
| `liveSearch.allowed` | on | Saved searches are the most useful and the most dangerous kind. |
| `liveSearch.maxHits` | 20 (hard max 100) | What one saved search may bring into a project; counted against the project limit as hits, not as one item. |
| `liveSearch.maxCharsPerHit` | 10,000 | Today's default; users should not raise it to 1,000,000 without me. |
| `liveSearch.allowedInSharedProjects` | on, warn | See governance. |
| `smartCollections.allowed` | follows `tierPolicy` | Adding to a smart collection writes into iFinder; separate switch. |
| `autocomplete` | on, no logging | Off if the works council says so. |
| `preview` | on | Uses the viewer's rights; no copy kept. |
| `requestTimeoutMs` (interactive) | 8,000 | Separate from the 30 s tool timeout. |
| `profileCacheTtl` | 5 min (today) | Plus an admin "clear for user" button. |

Per-group rules I actually need (not more): who may use the browser at all; who may create live
searches; who may share a project that contains iFinder items beyond named users. I do **not** want
per-group profile lists in iHub: profile assignment per user belongs in iFinder, and I will not
maintain it twice.

### 2.2 Governance: sharing a project with documents some members cannot see

Ground rules I need guaranteed:

1. **Read time, viewer's rights, always.** Every iFinder item (document, live search, collection
   member) is read with the reading member's own token, in chat, preview, download, details and
   estimate. Never with the adder's token, never from a cache filled by another user. This is what
   lets me say "iHub does not widen iFinder ACLs" to the works council.
2. **No metadata to people who may not read the document.** A member without access sees
   "1 document you cannot open" (count only), not the title, path, author or snippet. That includes
   the stored title (1.3), the item list, `knowledge_list`, citations and the estimate. The adder's
   own view may show it.
3. **A live search's query text is content.** "Kündigung Meier" as a saved query tells every member
   something. When an owner shares a project with a live search, the share dialog says so and shows
   the query. I want the option to require that live searches stay owner-only (visible to members as
   "a saved search by Anna", not its text).
4. **Share-time warning, no pre-check of others' rights.** iHub cannot know what member B may see
   without becoming B. In `ihubSigned` mode it technically could mint B's token; I do **not** want
   that (impersonation, works council). So the share dialog says plainly: "This project has 37
   iFinder documents. Each member sees only those iFinder allows them to see. Answers may differ
   between members." No fake precision.
5. **Profile substitution is visible.** When an item's stored profile is not one of the reader's,
   the item is reported as "not available in your search profiles" instead of silently being
   searched in another profile (1.1).
6. **Catalog / everyone.** With `sharing.allowEveryone` or `allowCatalog` on, I want a switch
   "projects with live iFinder searches may not be published to everyone or the catalog".

### 2.3 Audit and logging

- Audit `create projectItem` once per batch: count, kind (`document` / `liveSearch` / `collection`),
  profile id. The summary names the project, not 50 document titles.
- Live search created / changed / deleted: audited with the profile, **without the query text** by
  default (configurable for customers who need it; ours does not).
- Share of a project that contains iFinder items: the existing `share projectShare` event plus a flag
  "contains iFinder items / live searches".
- Picker searches, facet clicks, autocomplete, previews: **not audited, not logged with content**.
  Fix the info-level query log in `IFinderService` (debug at most, and never on by default in prod).
- What I need for the data protection record (Verzeichnis von Verarbeitungstätigkeiten): one page in
  `docs/projects-data-protection.md` saying exactly what the browser sends to iFinder, what iHub
  stores (document ids, profile id, title cache?, query text of live searches), for how long.

### 2.4 Monitoring

I need to know within an hour, not from tickets, that project searches fail or crawl:

- `ihub.ifinder.requests` counter by `operation` (`search`, `facets`, `autocomplete`, `profiles`,
  `metadata`, `content`, `preview`), `surface` (`projectBrowser`, `projectRead`, `chat`), `outcome`
  (`ok`, `unauthorized`, `forbidden`, `notFound`, `timeout`, `serverError`, `tlsError`). Closed sets.
- Duration histogram for the same labels. Alert on p95 > 3 s for `projectBrowser`.
- `ihub.ifinder.profiles.fallback` counter by reason (`forbidden`, `unavailable`, `noProfiles`). A
  spike after onboarding a department = they lack `fi_ifinder_allow` or the profile assignment.
- `ihub.projects.items.unreadable` by kind and reason (`acl`, `notFound`, `profile`), so I see when
  a SharePoint permission change made 300 items vanish.
- Live search size: histogram of hits and characters delivered per read.
- An admin status card: "iFinder from projects, last 24 h: 1,240 searches, 2.1 % errors, p95 1.4 s,
  37 users on fallback profiles". Telemetry is optional at our site; the card must work without an
  OTel collector.
- A scheduled health check (today there is none; the docs say so) or at least the `_test` endpoint
  documented for our Checkmk.

### 2.5 Rollout

- Feature flag plus group permission (2.1). Pilot: the legal department (30 users, DMS heavy).
- The old picker stays reachable while the flag is off. Whether that is a compat shim or simply the
  flag is a product decision; I only need "off = today's behaviour".
- A pre-flight check on the admin screen before I flip the flag: iFinder version, Smart Collections
  API available, `fi_ifinder_allow` for a sample of pilot users (via the diagnostics in 2.7, with
  their consent), offered profiles exist in iFinder.
- Release note in `docs/releases/next/` that tells me **what changes for users without the flag**
  (should be nothing) and what changes in logs/audit (works council needs 4 weeks notice for any
  change in what is logged per person).

### 2.6 Upgrade and migration of existing items

- Existing `ifinder-document` items (`documentId`, `searchProfile`, `maxLength`) and `ifinder-query`
  items (`query`, `searchProfile`, `maxResults`, `maxLength`) keep working unchanged. No item data
  migration unless a field is renamed; if one is, a versioned migration, not a read-time shim.
- New fields (filters/facets on a live search, sort) are optional and additive.
- Before the upgrade I want a report (admin API or CLI): how many iFinder items, how many with a
  profile no longer offered, how many live searches with `maxResults` or `maxLength` above the new
  limits. After the upgrade, items above a new limit keep working but are flagged; lowering a limit
  never deletes (as `limits` already behave).
- Items whose profile was removed from the allow-list: listed, marked in the project ("search
  profile no longer offered"), not silently re-pointed to the default.
- The empty-query `ifinder-query` (dynamic search, `docs/projects.md` "Item kinds") must survive
  and keep its meaning.

### 2.7 Documentation and diagnostics

Docs I need (update existing files, not new islands):

- `docs/projects.md`: the browser, limits, how live searches count, what members see.
- `docs/iFinder-Integration.md`: an **iFinder-side checklist for projects**: `fi_ifinder_allow` for
  every user who should see profiles; profile assignment under the application named in
  `searchProfileApplication`; `fi_smartcollections` for collection writers; which profile settings
  drive the facets; private CA trust for preview/download URLs.
- `docs/projects-data-protection.md`: 2.2 and 2.3 in plain words, a section I can hand to the works
  council unchanged.
- Troubleshooting table: "user sees raw profile id", "user sees no Search in", "live search finds
  fewer for colleague", "document unavailable".

Diagnostics I want:

- **"Check a user"** (Admin → iFinder → Diagnostics): enter a user, get: their groups, whether the
  iFinder grant and the project browser permission reach them, the JWT subject iHub would send, the
  last profile-list result from cache (status, age, profiles before and after the allow-list, the
  default, fixed or not, hint), a "clear profile cache for this user" button. Read from cache and
  config only; **no live call as the user** unless the user triggers it.
- **User-side "Copy diagnostics"** in the browser's error state: profile hint, status codes,
  request id, no queries. Users paste it into the ticket; I find the request in the log by id.
- On a project item: "why can't I read this?" with the reason class (`acl`, `notFound`, `profile`,
  `iFinderDown`) shown to the viewer.

---

## 3. Admin-facing UX

### 3.1 Settings: Admin → Projects → Project settings → iFinder

```
+------------------------------------------------------------------------------+
| Project settings                                                            |
| [General] [Sharing] [Limits] [Refresh] [iFinder] [Advanced]                  |
+------------------------------------------------------------------------------+
| iFinder in projects                                       Status: (o) Pilot  |
|                                                                              |
| [x] Let users add iFinder documents to projects                              |
|     Who may use it:  [ legal-dept x ] [ ihub-pilot x ] [ + add group ]       |
|     (Users also need the iFinder integration grant: 412 of 438 pilot users   |
|      have it. Show the 26 >)                                                 |
|                                                                              |
| Search profiles                                                              |
|   Offered in projects  ( ) Same as chat   (o) Choose                         |
|     [x] Standard            searchprofile-standard     (chat: yes)           |
|     [x] DMS Verträge        dms_vertraege_v2           (chat: yes)           |
|     [ ] Personal HR         hr_personal                (chat: yes)           |
|     [!] dms_alt             not found in iFinder for you                     |
|   Default in projects  [ DMS Verträge          v]                            |
|   [x] Users may change the profile                                           |
|                                                                              |
| Facets                                                                       |
|   (o) As the search profile defines   ( ) Hide these: [ author ] [+]         |
|                                                                              |
| How documents enter a project                                                |
|   [x] Linked documents                 max per add [ 50 ]                    |
|   [x] Saved (live) searches            max hits    [ 20 ]  max chars/hit     |
|                                                     [ 10000 ]               |
|        [x] only owner sees the query text when shared                        |
|        [x] not in projects shared with everyone / the catalog                |
|   [x] Smart collections (writes into iFinder; needs tier policy "both")      |
|                                                                              |
| Live searches count as their hits against "Items per project" (100).         |
|                                                                              |
| Responsiveness                                                               |
|   Interactive timeout [ 8000 ] ms     Profile cache [ 5 ] min                |
|   [x] Autocomplete   (search terms are never logged or audited)              |
|                                                                              |
|                                   [ Run pre-flight check ]  [ Cancel ][Save] |
+------------------------------------------------------------------------------+
```

Notes: profile names come from iFinder (read as me), ids are shown beside them so I can match the
iFinder admin. A profile I cannot see myself is shown by id with a warning, not hidden. The "(chat:
yes)" column shows the installation allow-list so I see that projects can only narrow it.

### 3.2 Diagnostics: Admin → Integrations → iFinder → Diagnostics

```
+------------------------------------------------------------------------------+
| iFinder diagnostics                                                          |
| [Connection test] [Check a user] [Project usage]                             |
+------------------------------------------------------------------------------+
| Check a user   [ m.schulz@example.de           ] [Check]                     |
|                                                                              |
|  Signed in recently      yes, 2026-11-30 16:02 (OIDC)                        |
|  Groups                  users, legal-dept (via AD group GG-Legal)           |
|  iFinder grant           yes (permissions.integrations: "*" via users)       |
|  Project browser         yes (legal-dept)                                    |
|  JWT subject             m.schulz@example.de   (field: email)                |
|  Profile list            403 Forbidden  -- cached 3 min ago                  |
|    -> iFinder refused the configuration call. The user most likely lacks     |
|       the feature fi_ifinder_allow. Fix in iFinder: Users & Roles.           |
|  Offered to the user     searchprofile-standard (fallback, shown as id)      |
|  Projects with unreadable iFinder items for this user: 2  [show]             |
|                                                                              |
|  [ Clear cached profiles for this user ]   [ Copy for iFinder admin ]        |
|  This check reads iHub's cache and config only. It does not search as the    |
|  user. Logged in the audit log as "admin checked user".                      |
+------------------------------------------------------------------------------+
| Project usage, last 24 h                                                     |
|  Searches from projects   1,240     errors 2.1 %    p95 1.4 s               |
|  Profile fallbacks         37 users (forbidden 31, unavailable 6)            |
|  Unreadable items on read  112 (acl 98, notFound 14)                         |
|  Live searches             64, median 18 hits, max 100 (3 above new limit)   |
|  Errors by type           timeout 12  tls 0  401 3  403 9  5xx 2            |
+------------------------------------------------------------------------------+
```

---

## 4. Pre-mortem: six months after launch it failed (for me)

| # | Story | Likelihood | Impact | Early warning | Mitigation |
| --- | --- | --- | --- | --- | --- |
| 1 | **Works council stops it.** The browser shipped autocomplete and the server logged every query at info level with the user id. The Betriebsrat found it in a log export during a review, called it Leistungs- und Verhaltenskontrolle, and we had to switch iHub's project feature off company-wide until a new agreement. | High (the log line exists today) | Very high: whole feature off for months | Any log line containing `query` with a `userId`; release note silent on logging | No query text in logs, metrics, spans or audit by default. Data protection doc section written *before* rollout. Fix `IFinderService` info log. Release note lists every logging change. |
| 2 | **ACL leak via shared project.** HR shared a project "Reorganisation 2027" with a group. Members could not open the documents, but saw titles and the live query "Kündigung Vertrieb Süd". Screenshot went around. | Medium | Very high (DSB incident, trust) | Tickets "why can I see the name of…"; projects with live searches shared with groups > N | Guarantee 2.2: no metadata to non-readers; query text owner-only when shared; warning in share dialog; option to block live searches in widely shared projects. |
| 3 | **403 storm on profiles.** We onboarded 800 users of the plant sites; nobody gave them `fi_ifinder_allow`. Every browser open called `getconfiguration`, got 403, fell back to a raw id. Hundreds of tickets "search shows nothing", iFinder logs full of 403s, the iFinder team blamed iHub. | High | Medium-high (support load, reputation) | `ihub.ifinder.profiles.fallback{reason=forbidden}` rising; same user retrying | Fallback counter + alert; cache 403 results per user (they already go through the 5-min path? verify); a clear user message "Your iFinder account has no search profiles for iHub. Ask your administrator." instead of a raw id; iFinder-side checklist in docs; pre-flight check. |
| 4 | **Live searches eat the server.** Users saved broad searches ("Vertrag") with 100 hits × 1,000,000 chars. Every chat in those projects fetched and extracted megabytes from the DMS, the extraction queue backed up, chat answers for everyone else slowed to 40 s, and model token cost tripled in one month. | Medium | High (performance + cost) | `ihub.extraction.queue.duration` growing; live search hit histogram long tail; token spend per project | Admin caps on hits and chars per hit; live hits count against item limit; show estimate (hits, characters, tokens) before saving; refresh TTL for live searches; per-project token estimate visible in admin list. Note: project search is BM25 in-process, so there is no embedding cost today; if the concept adds embeddings, that cost must get its own cap. |
| 5 | **Private CA breaks preview and download.** Search worked (goes through `httpFetch`), but the new preview pane loaded iFinder thumbnails / PDF renditions through a different client or straight from the browser to an iFinder host with our internal CA, plus a new autocomplete endpoint call that bypassed the SSL whitelist. "Unable to verify the first certificate" for half the calls. | Medium | Medium | Connection test passes but preview fails; `tlsError` outcome | Every new call (autocomplete, while-you-type, facets, preview, recommendations) through `httpFetch` with the whitelist; tests with whitelisted and non-whitelisted host; the connection test adds a step for each new endpoint. Browser-side loads go through iHub, not directly to iFinder. |
| 6 | **Upgrade broke items.** The release renamed `query` to `searchText` with a read-time fallback; the fallback was dropped two releases later; 400 project live searches returned nothing and nobody noticed for weeks because "no hits" is not an error. | Low-medium | High | Items with zero hits after upgrade; unreadable-items counter | Versioned migration for any field change; pre-upgrade report; "0 hits" on a live search that had hits before is flagged on the item. |
| 7 | **Silent profile substitution.** We removed `dms_alt` from the allow-list. iFinder, asked with a profile the user lacked, quietly searched their default; projects kept "working" with wrong documents. A legal answer cited a draft from the wrong repository. | Medium | High (wrong answers in legal) | None today, that is the problem | Item marked "profile no longer offered/available"; never substitute silently; admin report of items per profile before removing one from the allow-list. |
| 8 | **Pilot gating did not gate.** We enabled the browser for `legal-dept`, but the picker endpoints only checked "signed in". 2,000 users found it via the existing project dialog and the iFinder team saw load they had not sized. | Medium (based on 1.2) | Medium | Requests from users outside the pilot group | Server-side check of group permission and `permissions.integrations` on every browser endpoint; test for it. |
| 9 | **Support load from "different answers".** Same project, two members, two answers, because of read-time ACLs. Users lose trust, call it a bug, open tickets weekly. | High | Medium | Tickets with "my colleague gets…" | Every answer from a project with unreadable items says "N documents of this project are not available to you". Docs and in-product explanation. |
| 10 | **Slow iFinder, frozen dialog.** iFinder p95 went to 6 s during the nightly SharePoint crawl; the browser had no per-request timeout, facets and results loaded serially, dialog unusable mornings. | Medium | Medium | p95 by surface; timeouts | Interactive timeout separate from tool timeout; cancel on new keystroke; facets loaded after results; clear "iFinder is slow right now" state. |

---

## 5. Questions I did not ask (and who should answer)

| Question | Who |
| --- | --- |
| Can iFinder tell iHub "which facets does this profile show" through the public API, or only through the internal `getconfiguration`? If only internal, does the browser also need `fi_ifinder_allow`, and what happens on iFinder 6.8? | Senior engineer, with the iFinder Search team |
| Does iFinder audit/log searches made with an iHub token on its side? Then the works council question is two systems, not one. | iFinder product / my iFinder admin colleague |
| Is "live search" a new item kind or `ifinder-query` with filters? Affects migration and my item counts. | Senior engineer, PM |
| Should titles of unreadable documents really be hidden from the adder's co-editors who later lose access? What about the owner who added it? | PM, data protection officer |
| Are we allowed to cache iFinder results/snippets in iHub at all (shared cache across users)? | Data protection officer, senior engineer |
| What happens to live searches in a project after the owner leaves the company (user deletion) and the project is transferred? Whose rights apply then? Today: the reader's. Confirm. | PM |
| Does adding into a smart collection give other collection viewers access in iFinder that they did not have before? | iFinder Smart Collections team |
| What is the expected request volume per user session (autocomplete, while-you-type, facets)? I need it to size iFinder. | Senior engineer |
| Is the browser also wanted in chat attachments, not only projects? Then settings must not be project-only. | PM |
| How do end users want "documents you cannot see" to look? Count, greyed rows, nothing? | UX designer, end user |
| Do we need per-department profile defaults (legal → DMS, sales → SharePoint)? I said no (2.1); end users may disagree. | End user, PM |
| Accessibility of the browser (keyboard multi-select, screen reader on result lists) for our BFSG obligations. | UI/UX designer |
| Licensing: does iFinder count iHub project users as iFinder users? | PM / sales |

---

## 6. Decisions I made on my own

| Decision | Rationale | Reversible? |
| --- | --- | --- |
| No per-group profile lists in iHub; profile assignment stays in iFinder. iHub only narrows. | One source of truth; I will not maintain profiles twice. | Yes, an override could be added later. |
| Projects may only narrow the installation allow-list, never widen it. | Chat and projects must not disagree about what is allowed. | Yes. |
| No diagnostics that search as another user. "Check a user" reads cache and config only. | Impersonation is a works council and data protection problem; in token exchange mode it is not even possible. | Yes, but only with a works council agreement. |
| Live search query text treated as content: owner-only when shared, not in audit by default. | A query can name a person. | Yes, configurable. |
| Live search hits count against the item limit. | The limit must mean what users and I think it means. | Yes; changes numbers users see, so announce it. |
| Default interactive timeout 8 s, separate from the 30 s tool timeout. | Users wait for the browser; the model does not mind 30 s. | Yes, a setting. |
| Ship off on upgrade, on for fresh installs. | No surprise for existing customers and their works councils. | Yes. |
| Old picker behaviour when the flag is off, without asking whether that is a "shim". | I need a way back during the pilot. Product/engineering decide whether it stays after GA. | Yes. |
| No query text in logs, metrics, spans or audit; request ids for support instead. | Works council, CLAUDE.md privacy rules agree. | Logging could be opt-in per customer; not for us. |
| Smart collection adds behind their own switch. | They write into iFinder; different risk from linking. | Yes. |
