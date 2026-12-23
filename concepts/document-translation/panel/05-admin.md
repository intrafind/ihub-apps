# Panel: the iHub admin

I run iHub for a mid-size company. I have about two hours a week for it. I do not read code, and I am the first person called when a translated contract is wrong. Paths below were read in the repository on 2026-12-23. "Proposed" is a new thing. "Guess" is a number I did not measure.

## 1. What I attack in the starting position

1. **The run log would keep the text of every translated document, and I could read it.** `LLMClient.complete()` opens a run of its own when a call has none and writes the messages and the answer to it (`server/services/loop/LLMClient.js:2069-2112`, `:2470-2490`). The run log is on by default and keeps runs for 90 days; an admin reads every run (`docs/run-ledger.md:423`). A promise such as "deleted after 3 days" would then be false. Translation calls must record no text, with a test.
2. **Glossaries per app are wrong.** A marketplace update overwrites local edits of the app (`docs/marketplace.md`, "Update replaces the installed item"), so the company's terms would be lost. Legal and marketing also share product names. A glossary is its own object; an app links to it.
3. **The renderer must be an integration, not a new key.** The OCR service is the pattern: definition of `type: "ocr"`, service URL, credential, **Test connection**, SSRF check, SSL whitelist (`server/defaults/integration-definitions/com.intrafind__ifinder-ocr/integration.json`, `docs/ocr-feature.md`). Do the same with `type: "renderer"`. I then know where to look when it fails.
4. **Turning on the feature must not publish the app to everyone.** `users` and `authenticated` have `apps: ["*"]` (`server/defaults/config/groups.json`). Ship the app with `enabled: false`: I turn the feature on, test, then publish.
5. **The feature flag alone does not protect a downgrade.** An app that fails the schema is only warned about and still loads (`server/utils/resourceLoader.js:277-298`), and an unknown app type opens as a chat (`AppRouterWrapper.jsx:102-111`). An unknown id in `requiredFeatures` hides the app (`server/featureRegistry.js:510-513`). So the flag protects the shipped app, and only that one. The app editor must add `requiredFeatures` to every translation app by itself.
6. **Do not reuse the OCR job page.** There admins see all users' jobs (`docs/ocr-feature.md:109`) and results go away after one hour (`server/routes/toolsService/jobStore.js:39`).
7. **"Admin picks a model" is not enough.** Nothing in iHub tells me if a model translates well. The model test sends one short message (`docs/models.md:99`). I need a self-test and a sample check (section 5).

## 2. From zero to a working translation app

Time: about 30 minutes without the renderer (guess).

1. **Admin → Models**: have one chat model with **structured output** and a large enough **Max output tokens**. Select **Test**.
2. **Admin → Features → Document translation** (preview): turn on. No restart.
3. **Admin → Integrations → Document renderer** (optional): install, enter the service address, select **Test connection**. Without it there is no picture review, only the fit check. The page says so.
4. **Admin → Customization → Glossaries** (proposed, optional): **New glossary**, import the CSV.
5. **Admin → Apps → Translate documents**. The app is there and **not published**. Set the model under **Model**, then languages, file types and glossaries under **Translation**.
6. Select **Test**. Today this panel says "Testing here works for chat apps" (`AppTestPanel.jsx:111-121`). For this type it must show the **self-test** (section 9) and **Translate a sample file**.
7. Translate three real files of your own. Let a native speaker read them (section 5).
8. **Admin → Groups → *group* → Usage limits**: check that the budget fits (section 7).
9. **Who can use this app** in the app editor: choose the groups. Then **Publish**.
10. After one week, read **Usage Reports → Limits & quotas → Near a limit** and the translation counts.

The app editor hides groups of settings by type (`editorGroups.js:18-35`). A translation app shows **Basics**, **Model**, **Translation** (new) and **Access**. No instructions, chat, input or knowledge.

**New app** must offer "Translate documents" as a template, so a second app needs no JSON.

## 3. Settings

### Per app: Admin → Apps → *app* → Translation (`translationConfig`, proposed)

| Setting | Key | Default | Bounds | Why it exists |
| --- | --- | --- | --- | --- |
| Model | `preferredModel` (exists) | the default model | one enabled chat model | One model, chosen by the admin. Users see its name and cannot change it |
| Target languages | `targetLanguages` | `en, de, fr, es, it, pl, nl, pt-PT` | 1–60 codes; the first is preselected | Offer only languages somebody has checked |
| File types | `formats` | `docx, pptx, xlsx` | those; `pdf` when that slice ships | Turn off what works badly for you |
| Largest file | `maxFileSizeMB` | 25 | 1–100 | Disk and memory. The platform's **largest file** (25 MB) also applies |
| Longest document | `maxWords` | 50,000 | 1,000–500,000 | Cost and time. People know words, not tokens |
| Glossaries | `glossaries` | none | up to 5 ids, in order | Company terms |
| People may add their own terms | `allowUserTerms` | on | on, off | Legal may want only approved terms |
| Style note | `styleNote` | empty | 2,000 characters | "Formal address. Swiss spelling." It is added to iHub's instructions, never replaces them |
| Model that looks at the pages | `visualCheckModel` | none (off) | a model with vision | Costs one call per page pair. Needs the renderer |

Notes:

- `system` stays unused. A changed system prompt would break the numbered answer iHub needs.
- Languages use the pattern of `shared/validationPatterns.js:45`: `zh-CN` and `pt-BR` pass, `zh-Hans` does not. Decide this before the first release. Names come from the browser, not from me.
- If a person's groups do not grant the app's model, say so: "Your account may not use the model of this app." Never fall back to another model in silence. The access check in the editor must warn me too.

### Whole installation (`platform.json → documentTranslation`, proposed)

| Setting | Where in the admin | Key | Default | Bounds | Why |
| --- | --- | --- | --- | --- | --- |
| Feature | **Features** | `features.documentTranslation` | off (preview) | on, off | The main switch |
| Delete translations after | **Limits & retention → Retention** | `retentionHours` | 72 | 1–336 | Work started on Friday must survive the weekend; 24 hours does not |
| Longest translation | **Limits & retention → Runs** | `maxJobMinutes` | 120 | 10–480 | An answer may take 60 minutes, at most 120 (`runLimitsSchema.js`); a long file on a local model needs its own limit |
| Translations at the same time | same | `maxConcurrentJobs` | 2 | 1–20 | One per person inside this. The others wait and see their place |
| Model calls at once per translation | same | `callsPerJob` | 3 | 1–10 | One 200-page file must not slow down everybody's chat |
| Document renderer | **Integrations** | installation `document-renderer` | not installed | on, off | Installed and on means used. No second switch |

The values belong in `server/services/limits/limitCatalog.js`, so the page, the API, the audit log and the checks come with it. They apply to the next job without a restart. Files count against **Files per person** and **All uploaded files**, which exist (`uploads.quotas.*`). No new storage setting.

### Settings I refuse

| Refused | Why |
| --- | --- |
| Batch size, segments per call, overlap, temperature, number of repair rounds | Nobody can judge them. iHub derives them from the model's context window |
| Smallest font size, shrink percent, tolerance of the fit check | Fix good values. The person sees and decides per slide |
| A free prompt | It breaks the output format, and each update of ours would miss that app |
| Users pick the model | Different results for the same file, and one more way to send text to the wrong place |
| Retention per app or group | "How long is my file kept?" needs one answer |
| "Skip the review" | Open findings are always shown before the download |
| A quality score with a threshold | It looks exact and is not |

## 4. Complete example configuration

`contents/apps/translate-documents.json` (shipped; `preferredModel` is added by the admin):

```json
{
  "id": "translate-documents",
  "type": "translation",
  "name": { "en": "Translate documents", "de": "Dokumente übersetzen" },
  "description": {
    "en": "Translate a Word, PowerPoint or Excel file and keep its layout.",
    "de": "Eine Word-, PowerPoint- oder Excel-Datei übersetzen und das Layout behalten."
  },
  "color": "#0369A1",
  "icon": "globe",
  "requiredFeatures": ["documentTranslation"],
  "enabled": false,
  "preferredModel": "company-llm-large",
  "translationConfig": {
    "targetLanguages": ["en", "de", "fr", "es", "it", "pl", "nl", "pt-PT"],
    "formats": ["docx", "pptx", "xlsx"],
    "maxFileSizeMB": 25,
    "maxWords": 50000,
    "glossaries": ["company-terms"],
    "allowUserTerms": true,
    "styleNote": "Use formal address. Keep product names in English."
  }
}
```

`contents/config/platform.json` and `contents/config/features.json`, only the parts that change:

```json
{
  "documentTranslation": {
    "retentionHours": 168,
    "maxJobMinutes": 120,
    "maxConcurrentJobs": 4,
    "callsPerJob": 2
  },
  "ssl": { "ignoreInvalidCertificates": true, "domainWhitelist": ["renderer.example.internal"] }
}
```

```json
{ "documentTranslation": true }
```

The `ssl` block is needed only when the renderer has a certificate of a private CA. The renderer's address is an install value of the integration (`serviceUrl`, `authorizationRef`, `timeoutMs`), as for OCR. An address such as `localhost` also needs `ssrf.allowedHosts`.

## 5. Choosing a model and testing it

**Needs:** structured output, long output, good target languages. No tools, no thinking (it costs tokens and rarely helps here; guess). The editor lists only models with structured output and says why others are missing. Next to the model it shows where the text goes: **Internal**, **External** or **Not stated**, from `dataHandling.hosting` (`docs/model-routing.md:429-430`). It is a warning, not a lock.

**Two checks, for two questions:**

1. *Does it work?* The self-test (section 9): one minute, automatic.
2. *Is it good enough?* Only a person can say. Do it once per language pair you offer:
   - Take 20 sentences and 3 slides from your own files. Include numbers, dates, a negation, a product name, a table header and a long sentence.
   - Translate them with two models. iHub shows both results side by side **without the model names**.
   - A native speaker marks each: **good**, **small fix**, **wrong meaning**.
   - My rule (a judgement, not a standard): no wrong meaning, at most 4 small fixes in 20. Otherwise remove that language from the app.
   - Keep the set. Run it again when the model or its version changes.

First release: ship the sample files and a page that explains the check; run it by hand with two unpublished apps. A page in the style of **Guardrails → Evaluation** can follow. Do not ship automatic scores or translating back: both hide errors that matter.

## 6. Glossaries

- **Who:** admins and content admins create, import and link them. The owner of the words is a person in legal, marketing or documentation. They work in Excel, so import and export are the main path. An **Owner** text field says whom to ask. Editing by non-admins comes later.
- **Where:** `contents/glossaries/<id>.json`, one file each, reloaded without restart. Every save writes an audit entry.
- **Import:** CSV or Excel. One column per language, header = language code, plus optional `keep` (do not translate), `caseSensitive`, `note`. A separate do-not-translate list is not needed.

```csv
de;en;fr;keep;caseSensitive;note
Rahmenvertrag;framework agreement;contrat-cadre;;;legal
Hauptversammlung;annual general meeting;assemblée générale;;;not "main meeting"
iHub;;;yes;yes;product name
```

- **German Excel writes `;` and often Windows-1252.** Detect separator and encoding, show the first ten rows, then save. Otherwise "Übergabe" is broken in every translation and nobody knows why.
- **Import report:** new, changed, removed, duplicates, rows without a target, unknown columns. Choose **Add and update** or **Replace all**. Keep the last version for undo.
- **Size:** 5,000 entries and 30 languages per glossary, 200 characters per term, 2 MB per file. Only the terms found in the current text go to the model, so size does not cost tokens.
- **Conflicts:** the person's own terms win, then the app's glossaries in order. The job summary lists overruled terms, and says for each term used, how often it was kept and where it was not.
- **Limits to state openly:** a model may ignore a term or need another word form. The check reports "term not found in the translation"; it does not replace the word by force.
- A marketplace app never carries a customer's glossary. Glossaries belong in backups.

## 7. Groups, cost and usage limits

- **Access:** the existing app permission (`permissions.apps`). No new group permission. Guests are always refused: a job needs an owner who can come back. Anonymous groups in the shipped set have only `chat`.
- **Cost (guess, to be measured):** about 4 to 5 tokens per word in total, counted as input plus output, with repairs. A 10,000-word contract is about 45,000 tokens. The example budget in `docs/usage-limits.md` (50,000 a day for one model) is gone after one document.
- **Say it before the start:** words, estimated tokens, share of the person's budget. If the budget cannot carry it, refuse before the first call. Calls stop with `QUOTA_EXCEEDED` when a budget ends (`docs/usage-limits.md`), so a job must then **pause and keep what is done**, not fail.
- **A budget only for translations** does not exist. Workaround: add the same provider model under a second id with its own **Usage limits**. The price: people see it in chat, too. Document it, do not build more.
- **Report:** calls without a surface count as **System**, without a user (`server/services/usage/callRecord.js:36-47`). Add the surface **Translation**, with user and app, or I cannot see who spent the money and no budget applies.
- **Local model:** 50,000 words can take longer than an hour (guess). Show the queue and an estimate.

## 8. Privacy, retention and guardrails

**What I must be able to answer to our data protection officer:**

| Question | Answer the product must give |
| --- | --- |
| Where does the text go? | To iHub, to the app's model, and as a file to the renderer if installed. Shown on the upload screen with the model's name |
| How long is it kept? | 72 hours from the end of the job, or until the person selects **Delete now**. This covers original, translation, page pictures, segments and own terms |
| What stays? | One usage record per call and job facts, without text, file name or terms |
| What can admins see? | Job id, person, app, model, file type, word count, times, state, error code, number of findings. **No text, no file name, no download** |
| Is it in the backup? | It must not be. The export walks through the `contents` directory (`server/routes/admin/backup.js:316-321`), so job files need an explicit exclusion, with a test |
| Can the renderer keep files? | No: no volume, delete after each call, no outside network |

An admin with access to the server disk can still read files. The docs must say that, not hide it. A chat's sensitivity level (`docs/model-routing.md`) applies: a model not cleared for the app's level must refuse the job before the upload is processed, not in the middle.

**Guardrails.** The redaction spec skips them (`05-redaction-app.md`, Q3). For translation I disagree: they must apply, because the text leaves for a model. But a job is not a chat:

| Action | Rule for a translation |
| --- | --- |
| Block | Check the whole document **before** the first model call. Name the page or slide and the kind. The person can leave these passages untranslated |
| Mask | Works when the real values are restored. iHub then checks that no placeholder such as `[EMAIL_1]` is left in the file. If a guardrail has **Show people the real values** off (`restore: false`), refuse the job and say which guardrail |
| Warn | Nobody can answer during a job, and `unattended` is `observe` by default. Ask once, before the start |
| Observe | Records once per document, not once per batch |
| Model check (prompt injection) | One extra call per batch: 100 batches are 100 calls. Check once per document text. A flag must not stop a security training deck in the middle |

- The scope **attachments** finds only `<content type="document">` blocks (`server/services/guardrails/messageParts.js:10-20`). A batch of plain segments counts as the person's message. Wrap it, or guardrails that read only attachments never see a document.
- The app editor lists **Guardrails that act on this app**, with a warning for `restore: false`.
- The answer check **Secrets of this installation** is on in new installations. A manual that contains a key can stop on it. The error must name the guardrail, not say "translation failed".

## 9. Several apps, marketplace, self-test and complaints

**Several apps.** *Translate contracts*: legal group, internal model, glossary `legal-terms`, own terms off, only `docx`. *Translate marketing*: marketing group, larger model, glossary `brand-terms`, page check on, `pptx` and `docx`. Same type, two entries on the start page, no code. Two apps are the way to have two policies; that is why settings per group are not needed.

**Marketplace.** An item holds the app only: no model, no glossary, no renderer. Give it `compatibility.ihub`, as integrations have; the card then disables **Install** on older servers. After **Install**, show what is missing: model, languages, glossary. The marketplace already has **Translator** and **Glossary Translator**, both chats that return text. Change their descriptions to "text only" and link to the new app, or users pick the wrong one. The shipped `translator` chat needs the same sentence.

**Self-test** (button **Check this app**, also callable by API). Green, amber or red with one next step:

1. Feature on, app published, groups that have the app but not its model.
2. The model answers in the required format; maximum output is long enough.
3. A small sample per file type: all segments back, bold and numbers kept, a glossary term kept, the file opens.
4. Glossaries exist, cover the target languages, no duplicates.
5. Renderer: reachable, version, **list of fonts**, and one page picture. Missing company fonts give wrong line breaks, so the pictures show errors that PowerPoint does not have, and hide real ones.
6. Free space, waiting jobs, guardrails that will act.

**A user complains.** The person selects **Report a problem** in the job and gets the job id and a support file without text. I search the id under **Admin → Runs**.

| Complaint | First look | Usual cause |
| --- | --- | --- |
| "Text is still in German" | Findings: kept passages | Text inside a picture, a chart or a macro; a `keep` term; a skipped passage |
| "The slide looks broken" | Fit findings, renderer fonts | Longer language, missing font, text box without auto-fit |
| "Wrong word" | Terms used in this job | Not in the glossary, other word form, wrong encoding at import |
| "Half is missing" | Failed segments, error code | Output limit of the model, budget, guardrail |
| "It never ends" | Queue, model errors, provider timeout | Slow local model, too many calls at once |
| "The file is gone" | Deleted at | Retention. It cannot be brought back; say this at the download |
| "It was good last week" | Model id and version of both jobs | The provider changed the model |

To see the content, I ask the person to send me the file. There is no "open as admin".

## 10. Existing installations and upgrade

- **The app file appears by itself.** At every start iHub copies missing default files to `contents` (`server/utils/setupUtils.js:148-212`). No migration is needed. For the same reason a deleted file comes back at the next start: the docs must say "do not delete it, leave it unpublished".
- **Nothing else changes.** No entry in `features.json` means the registry default, off. No entry in `platform.json` means the defaults above. Users see nothing.
- **An own app with the id `translate-documents`** is kept, and the new one is not installed. Say so in the notes.
- **New keys later** need a migration *and* the same change in `server/defaults`.
- **Downgrade:** own translation apps can open as an empty chat (section 1, point 5). Unpublish them first.
- **Leaving preview:** the default of the flag may change, the published state of the app must not.
- Release note: feature entry, "Available: preview, off by default", and one line about the usage budget.

## 11. Docs pages needed

| Page | Reader | Content |
| --- | --- | --- |
| `document-translation.md` (new) | admin | Set up, settings, model check, second app, undo |
| `document-translation-user.md` (new) or the user guide | user | Upload, review, own terms, what is not translated. No keys |
| `glossaries.md` (new) | admin | Format, import from Excel, rules on conflict |
| `document-renderer.md` (new) | admin | Install the container, fonts, network, size, updates, what works without it |
| `apps.md`, `limits-and-retention.md`, `usage-limits.md` | admin | New type, new limits, cost of a document |
| `guardrails.md`, `pii-data-handling.md`, `network-requirements.md` | admin | What applies to jobs, where files are, new connection |
| `troubleshooting.md`, `glossary.md`, `SUMMARY.md` | admin | The complaint table, the words **segment**, **glossary**, **finding** |

## 12. Pre-mortem from the admin's chair

It is June 2027. We switched the feature off again. Why?

| # | What happened | Early sign | What prevents it |
| --- | --- | --- | --- |
| 1 | A works council found a translated dismissal letter in the run log, readable by three admins | Document text under **Admin → Runs** | No text in run log, server log, telemetry, backup. A test that searches all of them for a marker sentence |
| 2 | I turned on the flag; 900 people used it the same day with an untested cloud model | A usage peak on day one | App ships unpublished; the model's hosting is shown; guests refused |
| 3 | A contract said the opposite in French. The user thought iHub had "checked" it | First "wrong meaning" in the sample check | The words "machine translation, not checked by a person"; languages only after a sample check |
| 4 | People lost chat for the rest of the month because one manual used the budget | **Near a limit** fills up | Estimate and refusal before the start; pause instead of failure |
| 5 | The renderer had no company font. Users fixed 60 slides that were fine | Many fit findings in one template | Font list in the self-test; name a replaced font next to the picture |
| 6 | Chat became slow at month end when finance translated reports | Longer waiting time per model | `maxConcurrentJobs`, `callsPerJob`, own pool |
| 7 | The glossary import broke all umlauts; nobody noticed for weeks | "Term not found" rises | Preview, encoding check, undo |
| 8 | An update of the marketplace app removed our settings | Settings differ after an update | Glossaries outside the app; **Detach** explained on the installed app |
| 9 | A mask guardrail left `[NAME_3]` in a letter to a customer | First left-over placeholder | Check for left-over placeholders; refuse `restore: false` |
| 10 | The renderer got a security notice and nobody owned the container | Old version in the self-test | Optional, pinned, no outside network, version and age shown |

**I would not publish this app before** 1, 2, 4 and 9 are closed. The rest can improve during the preview.
