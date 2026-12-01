# Review: the iHub administrator (2026-12-01)

Reviewer role: I run iHub on-prem next to iFinder for 5,000 employees. Corporate proxy, private CA,
Entra ID through OIDC, groups mapped in `groups.json`, a few hundred projects, heavy chat use.

## 1. Setup plan

### iFinder side

1. Create a technical identity for the push worker. The concept does not say what it is: an Entra
   service principal, an iFinder local user, or an iHub-signed JWT with a technical `sub`.
2. Create an admin role with `fa_index_read` and `fa_index_write`. Assign it to a user group that
   holds only that identity. Make the role available in the app (security settings, per
   `Indexing-API.md`).
3. Set `intrafind.ifinder.activate-preview-feature.indexing-api`. Record that we run a preview API.
4. Enable the content extraction job with its own query `sourceName:ihub-<inst>`. Set its schedule
   and batch size apart from the connector crawls. Decide whether chats are embedded.
5. Configure the `ihub` access source: `DownloadHandlerHttp`, Bearer credential (static secret in
   the iFinder credential store), proxy settings, and the private CA bundle.
6. Add the `ihub` retriever (URL, credential, timeouts, proxy) and append a source check to
   `svsearch.permissionsearch.configuration.source-checks`. That key is one JSON array shared by all
   sources. A typo there breaks secure search for everyone.
7. Decide the Global token (D3) and, if a group, check that iFinder resolves it for every employee.
8. Add `sourceName:ihub-*` to the search profiles that should show iHub hits. Decide whether
   iAssistant / Ragtime profiles include them.
9. Install the result cards.

### iHub side

1. Store the push credential. I want it under **Admin → Credentials** and referenced, like
   `privateKeyRef`, not as a raw field in `platform.json`.
2. Create the two inbound principals (access service, retriever) and their secrets. Today iHub
   has OAuth client credentials (short-lived tokens) and personal API keys. Neither fits a static
   Bearer in iFinder. The concept names no mechanism.
3. Set the installation id. It does not exist in iHub today.
4. Turn on `searchIndex.enabled`, then each entity, one at a time: apps, projects, documents.
5. Run the test (section 3) and watch the first full push.

### Network, proxy and certificates

| Direction | Purpose | Needs |
|---|---|---|
| iHub → iFinder | Indexing API, search as user | `httpFetch()`, proxy bypass for internal host, CA in `NODE_EXTRA_CA_CERTS` (better than `ssl.domainWhitelist`) |
| iFinder → iHub | Content endpoint, principals endpoint, JWKS (exists) | Firewall rule from document processor, access service and search hosts to iHub; Java truststore with our CA; iFinder proxy exceptions |
| iFinder → iHub | Large originals | Reverse proxy body size and read timeout for 100 MB files |

The inbound direction is new. `docs/network-requirements.md` only lists outbound destinations and
browser traffic. I would expose `/api/search-index/*` on an internal listener or block it on the
public reverse proxy. The service callers must be exempt from iHub's per-user rate limits, or a
full re-index throttles itself.

### Several iHub instances

The push worker runs on the lock owner, the endpoints on every worker. That is fine with shared
storage. The admin UI must show which instance pushes.

## 2. Day-2 operations

**Monitoring and alerting.** Alert on: outbox oldest entry older than 30 minutes; push error rate;
reconcile run failed or not run for 2 intervals; principals endpoint errors (each failure costs a
user one hour, `secure.userinfo.default-retry-after-millis`); extraction failures for
`sourceName:ihub-*` on the iFinder side. The last one lives in iFinder's metrics, which my iHub
dashboards do not see. Without it, failed extraction shows titles with no content, silently.

**"A document is not found."** The order I would check:

1. Is the item a copy kind? Link kinds, `page` and smart-collection documents are not indexed.
2. Is the entity switch on? Is the project excluded?
3. Is the `docId` in the outbox, pushed, or failed? Last push time and error.
4. Does iFinder hold it (`GET /docs/{id}`)? What is `processing.contentExtraction.status`?
5. Did the access service fetch the content? Look in iHub's audit log.
6. Which tokens does the user get from the principals endpoint, and how old is their UserInfo
   entry?
7. Does the user's search profile include `sourceName:ihub-*`?
8. Does iFinder's user id (case, UPN versus e-mail, `idProcessor`) map to the right iHub user?

Only step 4 has a tool today, for iFinder admins only.

**Re-index.** I need a button that clears the push ledger and pushes everything again at the rate
limit, with progress and an estimated end. A few hundred projects of up to 50 items is about 15,000
documents, each extracted again. Warn the iFinder team first.

**Rotation.** Three secrets: push credential (iHub stores), access-service and retriever secrets
(iFinder stores, iHub checks). Rotation without downtime needs iHub to accept two secrets during an
overlap. 

**Upgrades.** iHub patches weekly, iFinder ships minors quarterly. I need a compatibility matrix
and a versioned principals contract. An iFinder upgrade that rebuilds or migrates the index re-crawls connectors.
Nothing re-crawls iHub. The push ledger then says "pushed" for documents that are gone.

**Backup and restore of iHub.** The ledger and outbox are in the backup. After a restore, iHub
forgets everything it created after the backup, but iFinder still has it. A project published after
the backup stays searchable for everyone under the Global token, with its content. The reconciler
cannot see it, because it compares against its own (restored) ledger. After every restore I would
purge and re-push.

**Disabling.** I need two actions: **Pause** (stop pushing, keep the index) and **Remove from
iFinder** (delete everything, with progress). The concept has only "off deletes". If iFinder is
down when I switch off, deletes must be queued, not dropped.

**Uninstall.** Delete all `ihub-<inst>` documents, then the source check, retriever, access source,
job query, role, technical user and cards. Undocumented today.

## 3. Documentation and admin UI I need

- One how-to that covers both sides in order, with the exact iFinder keys. Today
  `docs/iFinder-Integration.md` covers reading only, and iFinder's `Configure-iHub-integration.md`
  covers embedding only.
- An admin page **Integrations → iFinder → Search index**: switches per entity, counters per state,
  last reconcile, failed documents with reason, Pause, Remove, Re-index.
- A **Test** like the existing connection diagnostics: push a canary document, wait for extraction,
  search for it with an admin JWT, check the principals call, delete it.
- An **Explain** tool: "user X, item Y": docId, push state, the user's tokens, and the verdict.
- A per-project switch "Do not index" for owners and admins.
- `docs/projects-data-protection.md`, `docs/chat-persistence.md` and `docs/network-requirements.md`
  updated before the feature ships, not after.

## 4. Pre-mortem: "12 months later I turned it off"

1. **IT admins saw everything.** `projectPermissions()` gives full admins a compliance view
   (`isAdmin`). If the retriever passed it, every admin found every private project in iFinder. The
   works council stopped the feature. Mitigation: the retriever never uses admin or compliance
   access, and a test proves it.
2. **Unsharing took a day.** An HR project was unshared and stayed searchable until the UserInfo
   entry expired. The DPO filed an incident. Mitigation: a per-user refresh call on unshare is a
   release blocker, not an open question.
3. **Global meant more in iFinder.** `S-1-1-0` in iFinder covered B2B guests and external partners
   that iHub's "everyone" never meant. Mitigation: a dedicated directory group, documented as the
   default.
4. **The staging clone wrote to production.** We copied production `contents/` to staging. It kept
   the installation id and pushed into the production iFinder, overwriting and deleting documents.
   Mitigation: bind the installation id to the public URL, and refuse to push when it changed.
5. **Silent failure.** The access-service secret was rotated on one side. For six weeks iHub hits
   had titles but no content. Nobody was alerted, because the failure was in iFinder.
   Mitigation: the canary test on a schedule, and iFinder extraction failures in iHub's status page.
6. **The iFinder team pulled the plug.** Chats and renames (full `PUT`, full re-extraction) doubled
   extraction and embedding load and delayed SharePoint crawls. Mitigation: own job, a daily volume
   cap, chats without embedding, a partial-update API.
7. **Identity mismatch tickets.** iFinder used the UPN, iHub the e-mail; renamed users and Entra
   group overage (more than 200 groups) broke matching. Helpdesk could not explain any case.
   Mitigation: the Explain tool, and a documented identity rule shared by JWT `sub` and retriever.
8. **Lost after an iFinder upgrade.** An index migration dropped all iHub documents. The ledger
   still said "pushed". Mitigation: the reconciler counts documents in iFinder, not only its ledger.
9. **Stale duplicates.** Office 365 snapshot copies showed up next to the live SharePoint file.
   Users stopped trusting results. Mitigation: do not index integration snapshots by default.

## 5. Questions nobody has asked yet

**Product**
- Do iHub documents count against the iFinder licence?
- Who supports the `ihub` retriever at night: the iHub or the iFinder support line (D6)?
- Do users see that their project is searchable in iFinder? Transparency is a GDPR duty.

**Engineering**
- How do the inbound callers authenticate to iHub with a static secret, and how is it rotated?
- Where does the installation id live, and does it survive backup, restore and cloning?
- Does the iHub iFinder tool also filter `excludedFromAi` and chat documents, not only Ragtime?

**iFinder team**
- Does iFinder honour the `scope` claim of iHub-signed JWTs? If so, iHub's signing key can already
  mint `fa_index_write` tokens.
- How is a user with no UserInfo entry treated when the retriever fails? Open or closed?
- What happens to Indexing API documents on an index migration or rebuild?

**DPO and works council**
- iFinder admins with `fa_index_read` can `GET` any document, ignoring permissions. That includes
  private project documents and chat transcripts. Is that acceptable?
- OpenSearch snapshots keep deleted chats. What is the deletion concept for them?
- iFinder search logs and UBI events now record what people search in their own chats. Is that
  behaviour monitoring under the works agreement?
- Item text loses iHub's per-item encryption in OpenSearch. Does our classification allow
  confidential projects there?

## 6. Decisions I took on my own

- Global is our all-employees Entra group, not `S-1-1-0`.
- The inbound endpoints are reachable only from the iFinder hosts, not from the public proxy.
- Our private CA goes into both truststores. I do not use the SSL whitelist bypass.
- Rollout: apps, then projects, then documents, two weeks apart. Chats stay off.
- Integration snapshot items (`office365`, `google-drive`, `nextcloud`) are not indexed.
- Secrets rotate every 90 days, with an overlap.
- After every iHub restore or iFinder index rebuild, I purge and re-push.
- I do not lower the global UserInfo expiry. It would load every retriever.

## 7. Disagreements with the concept

- **"Sharing touches no document" is not true for Global.** The Global token sits on the documents.
  Sharing a project with everyone, publishing it, or turning the catalog off pushes every item.
  Each `PUT` wipes content and starts extraction again. Deliver Global through the retriever too,
  and keep only the project token on documents.
- **The reconciler cannot see an iFinder rebuild or a restore.** It compares against its own
  ledger. It must enumerate `sourceName:ihub-<inst>` in iFinder.
- **"Off deletes everything" is too blunt.** Pause and Remove are separate actions.
- **Unsharing lag is a release blocker,** not open question 2.
- **The push credential belongs in Admin → Credentials,** with the other integration secrets.
- **Missing: a per-project opt-out,** and the admin-side Test and Explain tools. Without them I
  cannot run this for 5,000 users.
